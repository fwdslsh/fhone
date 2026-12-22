import { dirname, join, resolve, sep } from 'node:path';
import { z } from 'zod';
import {
  commandSchema, decodeAudio, decodeRoutedAudio, encodeAudio, encodeRoutedAudio, httpsLink, openCodeInstanceSchema, pairingLink, profileSchema, speechProviderSchema, stream,
  type AgentModel, type BuiltInSpeechStatus, type Command, type Envelope, type EventPayloads, type EventType, type OpenCodeInstance, type ProviderInfo, type SpeechProviderInput
} from '@assistant/protocol';
import type { ServerWebSocket } from 'bun';
import { configureGateway, defaultProfile, gatewayConfig, instanceConfig, modularDefaults, projectRoute, speechProviderConfig, type Config } from './config';
import { Store } from './store';
import { speechCatalog, projectAgents, validateProfile } from './catalog';
import { OpenCodeAgent } from './agents/opencode';
import { GuardianAgent } from './agents/guardian';
import { MockAgent } from './agents/mock';
import { MockProvider } from './providers/mock';
import { LiveProvider } from './providers/gpt-live';
import { ModularProvider } from './providers/modular';
import { hasSpeechRuntime, LocalSpeech, localVoices } from './speech/local-speech.mjs';
import { setupVoicePreview } from './setup-check.mjs';
import type { AgentAdapter, VoiceProvider } from './contracts';
import { Sessions } from './session';
import { publicTask, Tasks } from './tasks';

interface Peer {
  device?: string;
  origin?: string;
  closed: boolean;
  deadline?: ReturnType<typeof setTimeout>;
  commands?: Promise<void>;
  replaying: boolean;
  cursor: number;
  queued: number;
}
const pairSchema = z.strictObject({ code: z.string().max(32), name: z.string().trim().min(1).max(80) });
const headers = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'microphone=(self), camera=(), geolocation=()',
  'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self' ws: wss:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
};
const response = (body: unknown, status = 200) => Response.json(body, { status, headers: { ...headers, 'Cache-Control': 'no-store' } });
const problem = (message: string, status = 400) => response({ error: message }, status);
const freshEvent = <K extends EventType>(type: K, payload: EventPayloads[K]) => ({
  v: 1, seq: 0, id: crypto.randomUUID(), ts: Date.now(), type, payload
}) as Envelope<K>;
const apiId = /^[a-zA-Z0-9_-]{1,100}$/;
const builtInProviderId = 'builtin-speech';
const builtInVoice = z.strictObject({ voice: z.enum(['default', ...localVoices.map(({ id }) => id)]) });
type SpeechRuntime = Pick<LocalSpeech, 'prepare' | 'restore' | 'activate' | 'warmup' | 'close'>;

async function body(req: Request) {
  const reader = req.body?.getReader();
  if (!reader) throw new Error('JSON body is required');
  const decoder = new TextDecoder();
  let length = 0;
  let data = '';
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      length += part.value.length;
      if (length > 32_768) throw new Error('Request is too large');
      data += decoder.decode(part.value, { stream: true });
    }
    return JSON.parse(data + decoder.decode()) as unknown;
  } finally { await reader.cancel().catch(() => undefined); }
}

export function createGateway(initialConfig: Config, store: Store, options: {
  port: number; hostname: string; webRoot: string; publicOrigin?: string; desktop?: boolean;
  localSpeech?: SpeechRuntime;
}) {
  const config = { ...initialConfig, voice: { ...initialConfig.voice, providers: { ...initialConfig.voice.providers } } };
  const agents = new Map<string, AgentAdapter>(Object.entries(config.agents).map(([id, entry]) =>
    [id, entry.type === 'mock' ? new MockAgent(id, entry.delayMs, store) : entry.type === 'guardian' ? new GuardianAgent(id, entry) : new OpenCodeAgent(id, entry)]));
  const instances = new Map<string, OpenCodeInstance>();
  for (const [id, entry] of Object.entries(config.agents)) {
    if (entry.type !== 'opencode') continue;
    const url = new URL(entry.url);
    url.username = url.password = url.search = url.hash = '';
    instances.set(id, { id, name: id[0]?.toUpperCase() + id.slice(1), url: url.href });
  }
  for (const { id, connection } of store.connections()) {
    agents.set(id, new OpenCodeAgent(id, instanceConfig(connection)));
    instances.set(id, { id, name: connection.name, url: connection.url });
  }
  const providers = new Map<string, VoiceProvider>(Object.entries(config.voice.providers).map(([id, entry]) =>
    [id, entry.type === 'mock' ? new MockProvider(id) : entry.type === 'gpt-live' ? new LiveProvider(id, entry) : new ModularProvider(id, entry)]));
  const providerNames = new Map<string, string>();
  function registerSpeechConnection(id: string, connection: SpeechProviderInput, builtin = false) {
    const settings = speechProviderConfig(connection);
    if (builtin) settings.voices = localVoices.map(({ id }) => id);
    const provider = new ModularProvider(id, settings, builtin ? requireBuiltInSpeech : undefined);
    config.voice.providers[id] = settings;
    providers.set(id, provider);
    providerNames.set(id, connection.name);
    return provider;
  }
  const hasReservedId = providers.has(builtInProviderId);
  const speechRuntime = options.localSpeech ?? (!hasReservedId && store.db.filename !== ':memory:' && hasSpeechRuntime()
    ? new LocalSpeech(join(dirname(store.db.filename), 'built-in-speech')) : undefined);
  let installed = false;
  for (const { id, connection } of store.speechConnections()) {
    const builtin = id === builtInProviderId;
    installed ||= builtin;
    registerSpeechConnection(id, connection, builtin);
  }
  let speechState: 'idle' | 'preparing' | 'ready' | 'failed' = 'idle';
  let speechMessage: string | undefined;
  let speechOperation: Promise<void> | undefined;
  const speechLifetime = new AbortController();

  function prepareBuiltInSpeech(restore = false) {
    if (!speechRuntime || speechLifetime.signal.aborted || speechOperation || speechState === 'ready') return;
    const runtime = speechRuntime;
    speechState = 'preparing';
    speechMessage = undefined;
    speechOperation = (async () => {
      const result = restore ? await runtime.restore()
        : await runtime.prepare((message) => { speechMessage = message; }, true, speechLifetime.signal);
      if (!result?.stt) throw new Error('Built-in transcription is missing.');
      if (!restore) await runtime.warmup();
      if (speechLifetime.signal.aborted) return;
      const connection = { ...result, stt: result.stt, name: 'Built-in speech' };
      if (!restore) await runtime.activate();
      if (speechLifetime.signal.aborted) return;
      if (!installed) {
        store.saveSpeechConnection(builtInProviderId, connection);
        installed = true;
      }
      registerSpeechConnection(builtInProviderId, connection, true);
      speechState = 'ready';
    })().catch(() => {
      speechState = 'failed';
      speechMessage = restore
        ? 'Built-in speech could not start. Enable it again to check the models.'
        : 'Could not enable built-in speech. Check that the gateway can download and run the speech models, then try again.';
    }).finally(() => { speechOperation = undefined; if (speechLifetime.signal.aborted) runtime.close(); });
  }

  async function requireBuiltInSpeech() {
    await speechOperation;
    if (speechState !== 'ready') throw new Error('Enable built-in speech in Settings → Audio and try again.');
  }

  function providerInfo(entry: VoiceProvider): ProviderInfo {
    const settings = config.voice.providers[entry.id];
    const builtin = installed && entry.id === builtInProviderId;
    return { id: entry.id, name: providerNames.get(entry.id), available: !builtin || speechState === 'ready',
      ...(builtin ? { builtIn: true } : {}), ...entry.capabilities(),
      defaults: settings.type === 'modular' ? modularDefaults(settings) : undefined };
  }
  function builtInSpeechStatus(): BuiltInSpeechStatus {
    return speechState === 'ready' ? { state: 'ready', provider: providerInfo(providers.get(builtInProviderId)!) }
      : { state: speechState, message: speechMessage };
  }
  if (installed) {
    if (speechRuntime) prepareBuiltInSpeech(true);
    else {
      speechState = 'failed';
      speechMessage = 'This gateway is missing the built-in speech runtime.';
    }
  }
  const peers = new Map<string, ServerWebSocket<Peer>>();
  const attempts = new Map<string, { count: number; until: number }>();
  const actionTargets = new Map<string, { device: string; expires: number }>();
  const webRoot = resolve(options.webRoot);
  if (!store.profile('default')) store.saveProfile('default', defaultProfile(config));

  function firstSpeechProfile() {
    const profile = store.profile('default');
    return profile?.voice.provider === 'unconfigured' && !providers.has('unconfigured') ? profile : undefined;
  }

  function canSetUpSpeech(instanceId: string) {
    const profile = firstSpeechProfile();
    const route = profile && projectRoute(profile.delegation.defaultProject, config, profile.delegation);
    return route?.adapter === instanceId && agents.get(instanceId)?.openConversation !== undefined;
  }

  // The OpenCode setup tool uses this first-run operation in-process. Paired
  // devices continue to manage providers and profiles through their own API.
  function setUpSpeech(connection: SpeechProviderInput, instanceId: string, model?: AgentModel) {
    const id = crypto.randomUUID();
    const applied = store.db.transaction(() => {
      const profile = firstSpeechProfile();
      if (!profile || !canSetUpSpeech(instanceId)) return false;
      store.saveSpeechConnection(id, connection);
      const delegation = model ? { ...profile.delegation, models: {
        ...profile.delegation.models, [profile.delegation.defaultProject]: model
      } } : profile.delegation;
      store.saveProfile('default', { ...profile, delegation, voice: { provider: id, voice: connection.voice } });
      return true;
    }).immediate();
    if (applied) registerSpeechConnection(id, connection);
    return applied;
  }

  function send<K extends EventType>(ws: ServerWebSocket<Peer>, event: Envelope<K>) {
    if (ws.data.closed) return 0;
    return ws.send(JSON.stringify(event));
  }
  function publish(event: Envelope, audience?: string) {
    for (const [device, peer] of peers) {
      if ((!audience || device === audience) && !peer.data.replaying) send(peer, event);
    }
    sessions.taskChanged(event);
  }
  const tasks = new Tasks(store, config, agents, publish);
  const sessions = new Sessions(store, config, providers, tasks, agents,
    (type, payload, scope) => {
      const event = store.append(type, payload, scope);
      publish(event as Envelope, scope?.audience);
      return event;
    },
    (device, pcm, playbackId) => {
      const peer = peers.get(device);
      if (peer && !peer.data.replaying && !peer.data.closed) {
        peer.send(playbackId ? encodeRoutedAudio(stream.queuedOutput, playbackId, pcm) : encodeAudio(stream.output, pcm));
      }
    },
    (device, code, message, profileId) => {
      const peer = peers.get(device);
      if (peer) send(peer, freshEvent('error', { code, message, profileId }));
    }, openLink,
    (device, type, payload, conversationId) => {
      const peer = peers.get(device);
      if (peer && !peer.data.replaying) send(peer, { ...freshEvent(type, payload), conversationId });
    }
  );
  function presence(device: string) {
    const busyProfiles = sessions.busyProfiles(device);
    return { busyProfiles, activeElsewhere: busyProfiles.length > 0 };
  }

  function openLink(device: string, taskId: string, url: string, gesture: boolean) {
    const safe = httpsLink(url);
    if (!safe || !store.task(taskId)?.result?.links.includes(safe)) throw new Error('Choose a link from this task result');
    const peer = peers.get(device);
    if (!peer || peer.data.replaying) throw new Error('The chosen device is disconnected');
    for (const [id, action] of actionTargets) if (action.expires < Date.now()) actionTargets.delete(id);
    const event = store.append('action.requested', { deviceId: device, url: safe, label: 'Open issue', gesture }, { audience: device, taskId });
    actionTargets.set(event.id, { device, expires: Date.now() + 300_000 });
    publish(event, device);
  }

  async function handleCommand(ws: ServerWebSocket<Peer>, command: Exclude<Command, { type: 'hello' }>) {
    const device = ws.data.device!;
    if (ws.data.closed || peers.get(device) !== ws) return;
    const active = sessions.forDevice(device);
    switch (command.type) {
      case 'session.start':
        try {
          await sessions.start(device, command.profileId ?? 'default', command);
        } catch (error) {
          send(ws, freshEvent('error', { code: 'session.start_failed', message: error instanceof Error ? error.message : 'Could not start the conversation.' }));
        }
        break;
      case 'session.end': await sessions.end(device, 'ended', command.conversationId); break;
      case 'input.text': sessions.text(device, command.text, command.conversationId); break;
      case 'input.mute': sessions.mute(device, command.muted); break;
      case 'input.interrupt': sessions.interrupt(device); break;
      case 'audio.playback': sessions.playback(device, command.playing); break;
      case 'speech.play': sessions.playSpeech(device, command.responseId, command.playbackId); break;
      case 'speech.release': sessions.releaseSpeech(device, command.playbackId, command.retry === true); break;
      case 'task.delegate': {
        const profile = command.profileId ? store.profile(command.profileId) : active?.profile ?? store.profile('default');
        if (!profile) throw new Error('Unknown profile');
        const project = command.project ?? profile.delegation.defaultProject;
        tasks.create({ project, request: command.request, requestKey: `${device}/${command.requestId}`,
          conversationId: active?.id, delegation: profile.delegation });
        break;
      }
      case 'task.amend': tasks.amend(command.taskId, command.instruction); break;
      case 'task.cancel': tasks.cancel(command.taskId); break;
      case 'conversation.approval.answer': await sessions.answer(device, command.approvalId, command.reply, command.conversationId); break;
      case 'approval.answer': await tasks.answer(command.taskId, command.approvalId, command.reply); break;
      case 'action.open': openLink(command.deviceId ?? device, command.taskId, command.url, true); break;
      case 'action.result': {
        const record = actionTargets.get(command.actionId);
        if (!record) {
          sessions.resolveLinkConfirmation(device, command.actionId);
          return;
        }
        if (record.device !== device || record.expires < Date.now()) return;
        actionTargets.delete(command.actionId);
        publish(store.append('action.result', { actionId: command.actionId, outcome: command.outcome }, { audience: device }), device);
        break;
      }
    }
  }

  function replay(ws: ServerWebSocket<Peer>) {
    if (ws.data.closed || !ws.data.replaying || ws.readyState !== 1) return;
    const device = ws.data.device!;
    const batch = store.replay(ws.data.cursor, device);
    for (const entry of batch) {
      const sent = send(ws, entry);
      if (sent === 0) return;
      ws.data.cursor = entry.seq;
      // Bun accepted this frame into its buffer. Resume replay when the socket drains.
      if (sent < 0) return;
    }
    if (batch.length === 128) { setTimeout(() => replay(ws), 0); return; }
    ws.data.replaying = false;
    send(ws, freshEvent('replay.ready', presence(device)));
  }
  let phoneOrigin: URL | undefined;
  function setPhoneOrigin(origin: string | null) {
    const previous = phoneOrigin?.origin;
    phoneOrigin = origin ? new URL(origin) : undefined;
    if (previous && previous !== phoneOrigin?.origin) {
      for (const peer of peers.values()) {
        if (peer.data.origin === previous) peer.close(4003, 'Phone access changed');
      }
    }
  }

  const server = Bun.serve<Peer>({
    port: options.port, hostname: options.hostname, maxRequestBodySize: 33_000,
    async fetch(req, server) {
      const url = new URL(req.url);
      const path = url.pathname;
      const host = req.headers.get('host')?.toLowerCase();
      const localHost = `127.0.0.1:${server.port}`;
      const forwarded = req.headers.has('forwarded') || req.headers.has('x-forwarded-host') || req.headers.has('x-forwarded-proto');
      const expected = options.desktop
        ? host === localHost && !forwarded ? `http://${localHost}` : host === phoneOrigin?.host ? phoneOrigin?.origin : undefined
        : options.publicOrigin ?? url.origin;
      if (options.desktop && !expected && path !== '/readyz') return problem('Phone access is unavailable at this address', 403);
      const origin = req.headers.get('origin');
      if (path === '/ws') {
        if (!origin || origin !== expected) return problem('Origin is not allowed', 403);
        if (server.upgrade(req, { data: { origin, closed: false, replaying: true, cursor: 0, queued: 0 } })) return;
        return problem('WebSocket upgrade required', 426);
      }
      if (path === '/healthz' || path === '/readyz') {
        if (path === '/readyz' && !await Bun.file(resolve(webRoot, 'index.html')).exists()) return problem('Web build is missing', 503);
        const result = response({ ok: true });
        if (options.desktop && path === '/readyz') {
          result.headers.set('X-Fhone-Instance', store.instanceId);
          if (host) result.headers.set('X-Fhone-Host', host);
        }
        return result;
      }
      if (path.startsWith('/api/')) {
        if (origin && origin !== expected) return problem('Origin is not allowed', 403);
        try {
          if (path === '/api/pair' && req.method === 'POST') {
            const now = Date.now();
            for (const [address, attempt] of attempts) if (attempt.until <= now) attempts.delete(address);
            const address = server.requestIP(req)?.address ?? 'proxy';
            const attempt = attempts.get(address) ?? { count: 0, until: now + 60_000 };
            if (++attempt.count > 12) return problem('Too many attempts. Try again in a minute.', 429);
            attempts.set(address, attempt);
            const pair = pairSchema.parse(await body(req));
            const device = store.pair(pair.code, pair.name);
            return device ? response(device, 201) : problem('Pairing code is invalid or expired', 401);
          }
          const auth = req.headers.get('authorization')?.match(/^Bearer ([a-zA-Z0-9_-]{43})$/);
          const device = auth && store.authenticate(auth[1]);
          if (!device) return problem('Pair this device first', 401);
          if (path === '/api/bootstrap' && req.method === 'GET') {
            return response({
              instanceId: store.instanceId, deviceId: device.id, tasks: store.tasks().map(publicTask),
              profiles: store.profiles(), projects: Object.keys(config.projects), instances: [...instances.values()],
              projectInstances: Object.fromEntries(Object.entries(config.projects).map(([key, value]) => [key, value.adapter])),
              defaultAgents: Object.fromEntries(Object.entries(config.projects).map(([key, value]) => [key, value.agent])),
              defaultModels: Object.fromEntries(Object.entries(config.projects).filter(([, value]) => value.model)
                .map(([key, value]) => [key, value.model])),
              providers: [...providers.values()].map(providerInfo),
              builtInSpeech: Boolean(speechRuntime),
              devices: store.devices()
            });
          }
          if (path === '/api/opencode-instances' && req.method === 'POST') {
            const connection = openCodeInstanceSchema.parse(await body(req));
            const id = crypto.randomUUID();
            const agent = new OpenCodeAgent(id, instanceConfig(connection));
            try { await agent.ready(); }
            catch {
              agent.close();
              return problem('Could not connect to OpenCode 2.x. Check the URL and credentials.', 422);
            }
            store.saveConnection(id, connection);
            const instance = { id, name: connection.name, url: connection.url };
            instances.set(id, instance);
            tasks.addAgent(agent);
            return response(instance, 201);
          }
          const sessionPath = path.match(/^\/api\/opencode-instances\/([a-zA-Z0-9_-]{1,100})\/sessions(?:\/([a-zA-Z0-9_-]{1,100}))?$/);
          if (sessionPath && req.method === 'GET') {
            const [, instanceId, id] = sessionPath;
            if (!instances.has(instanceId)) return problem('Unknown OpenCode instance', 404);
            const cursor = url.searchParams.get('cursor') ?? undefined;
            if (cursor && cursor.length > 4096) return problem('Invalid session cursor');
            try {
              const result = id ? await sessions.openCodeHistory({ instanceId, id }) : await sessions.listOpenCodeSessions(instanceId, cursor);
              return result ? response(result) : problem('Unknown OpenCode instance', 404);
            } catch {
              return problem(id ? 'Could not load that OpenCode session.' : 'Could not load sessions from this OpenCode instance.', 502);
            }
          }
          if (path === '/api/project-agents' && req.method === 'GET') {
            const instanceId = url.searchParams.get('instanceId') || undefined;
            const directory = url.searchParams.get('directory') || undefined;
            if (directory && (!directory.startsWith('/') || directory.length > 500)) return problem('Enter an absolute working directory');
            const catalog = await projectAgents(url.searchParams.get('project') ?? '', config, agents, { instanceId, directory });
            return catalog ? response(catalog) : problem('Unknown project or OpenCode instance', 404);
          }
          if (path === '/api/voice-providers' && req.method === 'POST') {
            const connection = speechProviderSchema.parse(await body(req));
            const id = crypto.randomUUID();
            store.saveSpeechConnection(id, connection);
            return response(providerInfo(registerSpeechConnection(id, connection)), 201);
          }
          if (path === '/api/voice-providers/built-in') {
            if (req.method === 'GET') return response(builtInSpeechStatus());
            if (req.method === 'POST') {
              if (!speechRuntime) return problem('This gateway is missing the built-in speech runtime.', 503);
              prepareBuiltInSpeech();
              return response(builtInSpeechStatus(), speechState === 'preparing' ? 202 : 200);
            }
          }
          if (path === '/api/voice-providers/built-in/sample' && req.method === 'POST') {
            const { voice } = builtInVoice.parse(await body(req));
            const settings = config.voice.providers[builtInProviderId];
            if (speechState !== 'ready' || settings?.type !== 'modular') return problem('Enable built-in speech first.', 409);
            server.timeout(req, 35);
            return response(await setupVoicePreview({ tts: settings.tts, voice }, req.signal));
          }
          if ((path === '/api/speech-models' || path === '/api/lab-models') && req.method === 'GET') {
            const providerId = url.searchParams.get('provider') ?? '';
            const entry = Object.hasOwn(config.voice.providers, providerId) && config.voice.providers[providerId];
            if (installed && providerId === builtInProviderId) return response({
              transcription: ['moonshine'], speech: ['pocket'], voices: { pocket: localVoices.map(({ id }) => id) },
              voiceLabels: Object.fromEntries(localVoices.map(({ id, label }) => [id, label])), allowCustomVoices: false
            });
            return entry && entry.type === 'modular' ? response(await speechCatalog(entry)) : problem('Unknown modular provider', 404);
          }
          if (path === '/api/devices' && req.method === 'GET') return response(store.devices());
          if (path === '/api/devices/pairing' && req.method === 'POST') {
            return response({ ...store.issueCode(device.id), url: phoneOrigin?.origin }, 201);
          }
          const deviceId = path.match(/^\/api\/devices\/([^/]+)$/)?.[1];
          if (deviceId && apiId.test(deviceId) && req.method === 'DELETE') {
            if (!store.revoke(deviceId)) return problem('Device is unavailable', 404);
            peers.get(deviceId)?.close(4003, 'Device revoked');
            void sessions.end(deviceId, 'device revoked');
            return response({ ok: true });
          }
          if (path === '/api/profiles' && req.method === 'POST') {
            const profile = profileSchema.parse(await body(req));
            const issues = await validateProfile(profile, config, agents);
            if (issues.length) return response({ error: 'Profile references unavailable settings', issues }, 422);
            return response({ id: store.saveProfile(crypto.randomUUID(), profile), profile }, 201);
          }
          const profileId = path.match(/^\/api\/profiles\/([^/]+)$/)?.[1];
          if (profileId && apiId.test(profileId)) {
            if (!store.profile(profileId)) return problem('Unknown profile', 404);
            if (req.method === 'GET') return response(store.profile(profileId));
            if (req.method === 'PUT') {
              const profile = profileSchema.parse(await body(req));
              const issues = await validateProfile(profile, config, agents, store.profile(profileId) ?? undefined);
              if (issues.length) return response({ error: 'Profile references unavailable settings', issues }, 422);
              return response({ id: store.saveProfile(profileId, profile), profile });
            }
          }
          return problem('Unknown endpoint', 404);
        } catch (error) {
          if (error instanceof z.ZodError) return problem(error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join(' · '));
          return problem(error instanceof SyntaxError ? 'Malformed JSON' : 'The request could not be completed');
        }
      }
      if (!['GET', 'HEAD'].includes(req.method)) return problem('Method not allowed', 405);
      const requested = path === '/' ? '/index.html' : path;
      const filePath = resolve(webRoot, `.${requested}`);
      if (!filePath.startsWith(webRoot + sep)) return problem('Unknown path', 404);
      const file = Bun.file(filePath);
      if (!await file.exists()) return problem('Web asset not found', 404);
      const cache = /^\/assets\//.test(path) ? 'public, max-age=31536000, immutable' : 'no-cache';
      return new Response(req.method === 'HEAD' ? null : file, { headers: {
        ...headers, 'Content-Type': file.type, 'Cache-Control': cache
      } });
    },
    websocket: {
      maxPayloadLength: 32_768,
      idleTimeout: 60,
      sendPings: true,
      backpressureLimit: 1024 * 1024,
      closeOnBackpressureLimit: true,
      open(ws) {
        ws.data.deadline = setTimeout(() => ws.close(4001, 'Authentication required'), 5000);
        ws.data.deadline.unref();
      },
      message(ws, message) {
        if (options.desktop && ws.data.origin?.startsWith('https:') && ws.data.origin !== phoneOrigin?.origin) {
          ws.close(4003, 'Phone access changed');
          return;
        }
        if (typeof message !== 'string') {
          if (ws.data.device && !ws.data.replaying && peers.get(ws.data.device) === ws) {
            const routed = decodeRoutedAudio(message, stream.routedInput);
            if (routed) sessions.receive(ws.data.device, routed.pcm, routed.id);
            else {
              const audio = decodeAudio(message, stream.input);
              if (audio) sessions.receive(ws.data.device, audio);
            }
          } else if (!ws.data.device) ws.close(4001, 'Send hello first');
          return;
        }
        let decoded: unknown;
        try { decoded = JSON.parse(message); }
        catch { send(ws, freshEvent('error', { code: 'invalid.command', message: 'Malformed JSON' })); return; }
        const parsed = commandSchema.safeParse(decoded);
        if (!parsed.success) {
          if (!ws.data.device) ws.close(4001, 'Send hello first');
          else send(ws, freshEvent('error', { code: 'invalid.command', message: 'Invalid command' }));
          return;
        }
        const command = parsed.data;
        if (!ws.data.device) {
          if (command.type !== 'hello') { ws.close(4001, 'Send hello first'); return; }
          const device = store.authenticate(command.token);
          if (!device) { ws.close(4003, 'Pairing is required'); return; }
          clearTimeout(ws.data.deadline);
          const previous = peers.get(device.id);
          if (previous) {
            previous.close(4000, 'Connected from another tab');
            void sessions.end(device.id, 'device reconnected');
          }
          ws.data.device = device.id;
          peers.set(device.id, ws);
          const highWater = store.highWater();
          ws.data.cursor = command.instanceId === store.instanceId && command.lastSeq <= highWater ? command.lastSeq : 0;
          const accepted = freshEvent('hello.accepted', {
            deviceId: device.id,
            ...presence(device.id),
            highWater,
            instanceId: store.instanceId
          });
          if (send(ws, accepted) > 0) replay(ws);
          return;
        }
        if (command.type === 'hello' || ws.data.replaying) return;
        if (ws.data.queued >= 64) { ws.close(1013, 'Command queue overloaded'); return; }
        ws.data.queued++;
        ws.data.commands = (ws.data.commands ?? Promise.resolve()).then(() => handleCommand(ws, command))
          .catch((error: unknown) => {
            send(ws, freshEvent('error', { code: 'command.failed', message: error instanceof Error ? error.message : 'Command failed' }));
          })
          .finally(() => { ws.data.queued--; });
      },
      drain(ws) {
        if (ws.data.device) replay(ws);
      },
      close(ws) {
        ws.data.closed = true;
        clearTimeout(ws.data.deadline);
        if (ws.data.device && peers.get(ws.data.device) === ws) {
          peers.delete(ws.data.device);
          void sessions.end(ws.data.device, 'device disconnected');
        }
      }
    }
  });

  for (const conversation of store.staleConversations()) {
    store.endConversation(conversation.id);
    store.append('session.ended', { deviceId: conversation.device, reason: 'gateway restarted' }, { conversationId: conversation.id });
  }
  tasks.open();
  const revocations = setInterval(() => {
    for (const entry of store.devices()) if (entry.revoked) peers.get(entry.id)?.close(4003, 'Device revoked');
  }, 2000);
  revocations.unref();
  return {
    server, tasks, sessions, canSetUpSpeech, setUpSpeech, setPhoneOrigin,
    initialSpeechState() {
      if (firstSpeechProfile()) return 'unconfigured';
      const profile = store.profile('default');
      return profile && providers.has(profile.voice.provider) ? 'configured' : 'custom';
    },
    async close() {
      speechLifetime.abort();
      speechRuntime?.close();
      clearInterval(revocations);
      await sessions.close('gateway stopped');
      await server.stop(true);
      await tasks.close();
      store.db.close();
    }
  };
}

if (import.meta.main) {
  const path = Bun.env.ASSISTANT_DB ?? './data/assistant.sqlite';
  const [verb, second, argument, localUrl] = Bun.argv.slice(2);
  if (verb === 'configure') {
    try {
      await configureGateway(path, await Bun.stdin.text(), Bun.env.ASSISTANT_CONFIG);
    } catch (error) {
      console.error(error instanceof Error ? error.message : 'Could not save the gateway configuration');
      process.exitCode = 1;
    }
  } else if (verb === 'pair' && second === 'code') {
    const store = new Store(path);
    const pairing = store.issueCode();
    const url = Bun.env.ASSISTANT_ORIGIN || localUrl;
    if (argument === '--json') console.log(JSON.stringify({ ...pairing, url, pairUrl: url ? pairingLink(url, pairing.code) : undefined }));
    else if (argument === '--instructions' && url) {
      console.log(`Open fhone at ${url}\n\nPairing code: ${pairing.code}\nUse this code within five minutes. It works once.`);
    } else console.log(pairing.code);
    store.db.close();
  } else if (verb === 'device' && second === 'revoke' && argument) {
    const store = new Store(path);
    if (!store.revoke(argument)) { console.error('Device is unavailable'); process.exitCode = 1; }
    store.db.close();
  } else {
    const config = await gatewayConfig(path, Bun.env.ASSISTANT_CONFIG);
    const store = new Store(path);
    const gateway = createGateway(config, store, {
      port: Number(Bun.env.ASSISTANT_PORT ?? 4174),
      hostname: Bun.env.ASSISTANT_HOST ?? '127.0.0.1',
      webRoot: Bun.env.ASSISTANT_WEB ?? './packages/web/dist',
      publicOrigin: Bun.env.ASSISTANT_ORIGIN || undefined
    });
    console.log(`fhone listening at ${gateway.server.url}`);
    const stop = () => void gateway.close().then(() => process.exit(0));
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
  }
}
