import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createGateway } from '../packages/gateway/src/main';
import { assistantAddress } from '../packages/gateway/src/assistant-address';
import { configureGateway, gatewayConfig, loadConfig, standaloneConfig, type Config } from '../packages/gateway/src/config';
import { Store } from '../packages/gateway/src/store';
import { openVad } from '../packages/gateway/src/providers/audio';
import { decodeRoutedAudio, encodeAudio, encodeRoutedAudio, stream, type BuiltInSpeechStatus, type OpenCodeSessionHistory, type OpenCodeSessionPage } from '../packages/protocol/src/index';
import { TestSocket } from './socket';
import { openCodeFixture } from './opencode-fixture';

let directory: string;
let dbPath: string;
let store: Store;
let gateway: ReturnType<typeof createGateway>;
let config: Config;
const webRoot = 'packages/web/dist';
const sockets: TestSocket[] = [];
const connect = (token: string, lastSeq = 0, instanceId?: string) => {
  const socket = new TestSocket(gateway.server.url, token, lastSeq, instanceId);
  sockets.push(socket);
  return socket;
};
const pair = (name = 'Browser') => store.pair(store.issueCode().code, name)!;
const post = (path: string, json: unknown, token?: string) => fetch(new URL(path, gateway.server.url), {
  method: 'POST', body: JSON.stringify(json),
  headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }
});

test('validates and saves local host setup once before the first device pairs', async () => {
  const path = join(directory, 'managed', 'assistant.sqlite');
  await expect(configureGateway(path, '{"voice":{}}')).rejects.toThrow('Invalid gateway configuration');
  expect(await Bun.file(join(directory, 'managed', 'setup.json')).exists()).toBe(false);

  const speech = {
    type: 'modular', voices: ['isabella'],
    stt: { url: 'https://stt.example.com/v1', model: 'whisper', token: 'literal-${SERVICE_KEY}' },
    tts: { url: 'https://tts.example.com/v1', model: 'tts' }
  };
  const initial = {
    voice: { default: 'speech', providers: { speech } }, projects: { default: { adapter: 'lab' } },
    agents: { lab: { type: 'opencode', url: 'https://opencode.example.com' } }
  };
  await configureGateway(path, JSON.stringify(initial));
  await configureGateway(path, JSON.stringify({ ...initial, agents: {} }));
  const loaded = await gatewayConfig(path);
  expect(loaded.voice.providers.speech).toMatchObject(speech);
  expect(loaded.projects.default.adapter).toBe('lab');
  if (process.platform !== 'win32') expect(statSync(join(directory, 'managed', 'setup.json')).mode & 0o777).toBe(0o600);
});

test('configures a fresh gateway with OpenCode and separate speech endpoints and restores them after restart', async () => {
  const native = openCodeFixture('standalone');
  const providerCalls: string[] = [];
  const speech = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname;
      const transcription = path.startsWith('/listen/');
      const key = transcription ? 'fixture-listen-key' : 'fixture-speak-key';
      if (req.headers.get('authorization') !== `Bearer ${key}`) return new Response(null, { status: 401 });
      providerCalls.push(path);
      if (path.endsWith('/models')) return Response.json({ data: [{ id: transcription ? 'fixture-stt' : 'audio/tts-hq' }] });
      if (path === '/speak/audio/speech') {
        const body = await req.json() as { model: string; voice: string };
        expect(body).toMatchObject({ model: 'audio/tts-hq', voice: 'fixture-voice' });
        return new Response(new Uint8Array([80, 10, 80, 10]));
      }
      return new Response(null, { status: 404 });
    }
  });
  const restart = async () => {
    await gateway.close();
    store = new Store(dbPath);
    gateway = createGateway(standaloneConfig(), store, { hostname: '127.0.0.1', port: 0, webRoot });
  };
  try {
    // Start with the schema and state a new container would have.
    await gateway.close();
    dbPath = join(directory, 'fresh.sqlite');
    store = new Store(dbPath);
    gateway = createGateway(standaloneConfig(), store, { hostname: '127.0.0.1', port: 0, webRoot });
    const { token } = pair();
    const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    const bootstrap = () => fetch(new URL('/api/bootstrap', gateway.server.url), { headers }).then((entry) => entry.json());
    expect(await bootstrap()).toMatchObject({ providers: [], instances: [], projects: ['default'] });
    const registration = await post('/api/opencode-instances', { name: 'Native', url: native.server.url.href, auth: { type: 'none' } }, token);
    expect(registration.status).toBe(201);
    const instance = await registration.json() as { id: string };
    const credentials = {
      name: 'Office speech',
      stt: { url: new URL('/listen', speech.url).href, model: 'fixture-stt', token: 'fixture-listen-key' },
      tts: { url: new URL('/speak', speech.url).href, model: 'audio/tts-hq', token: 'fixture-speak-key' },
      voice: 'fixture-voice'
    };
    expect((await post('/api/voice-providers', credentials)).status).toBe(401);
    const response = await post('/api/voice-providers', credentials, token);
    expect(response.status).toBe(201);
    const provider = await response.json() as { id: string; name: string };
    expect(provider.name).toBe('Office speech');
    expect(JSON.stringify(provider)).not.toContain('fixture-speak-key');
    const profile = store.profile('default')!;
    const saved = await fetch(new URL('/api/profiles/default', gateway.server.url), { method: 'PUT', headers, body: JSON.stringify({
      ...profile, voice: { ...profile.voice, provider: provider.id },
      delegation: { ...profile.delegation, instanceId: instance.id }
    }) });
    expect(saved.status).toBe(200);
    await restart();
    const current = await bootstrap();
    expect(current).toMatchObject({ providers: [{ id: provider.id, name: 'Office speech' }], instances: [{ id: instance.id }] });
    expect(JSON.stringify(current)).not.toContain('fixture-listen-key');
    const catalog = await fetch(new URL(`/api/speech-models?provider=${provider.id}`, gateway.server.url), { headers });
    expect(catalog.ok).toBe(true);
    expect(providerCalls).toContain('/listen/models');
    expect(providerCalls).toContain('/speak/models');
    const client = connect(token);
    await client.wait('replay.ready');
    client.send({ type: 'session.start', audio: true });
    await client.wait('session.started');
    const pcm = Promise.withResolvers<ArrayBuffer>();
    client.onAudio = pcm.resolve;
    client.send({ type: 'input.text', text: 'Hello fhone' });
    await client.wait('transcript.final', (entry) => entry.payload.text === 'standalone: Hello fhone');
    expect((await pcm.promise).byteLength).toBeGreaterThan(0);
    expect(providerCalls).toContain('/speak/audio/speech');
  } finally {
    await gateway.sessions.close('test ended');
    await Promise.all([native.server.stop(true), speech.stop(true)]);
  }
});

beforeEach(async () => {
  config = await loadConfig('tests/config.mock.yaml');
  directory = mkdtempSync(join(tmpdir(), 'assistant-tests-'));
  dbPath = join(directory, 'assistant.sqlite');
  store = new Store(dbPath);
  gateway = createGateway(config, store, { hostname: '127.0.0.1', port: 0, webRoot });
});
afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.close();
  await gateway.close();
  rmSync(directory, { force: true, recursive: true });
});

test('enables built-in speech once, keeps existing providers and restores it after restart', async () => {
  const privateToken = 'fixture-speech-token';
  const samples = new Int16Array(4800).fill(800);
  const spoken: string[] = [];
  const speech = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req) {
    if (req.headers.get('authorization') !== `Bearer ${privateToken}`) return new Response(null, { status: 401 });
    const { voice } = await req.json() as { voice: string };
    spoken.push(voice);
    return new Response(samples);
  } });
  const endpoint = { url: speech.url.href, token: privateToken };
  const connection = { stt: { ...endpoint, model: 'moonshine' }, tts: { ...endpoint, model: 'pocket' }, voice: 'default' };
  const download = Promise.withResolvers<typeof connection>();
  let prepares = 0;
  let restores = 0;
  const localSpeech = {
    prepare: () => { prepares++; return download.promise; },
    restore: async () => { restores++; return connection; },
    activate: async () => {}, warmup: async () => {}, close: () => {}
  };
  const restart = async () => {
    await gateway.close();
    store = new Store(dbPath);
    gateway = createGateway(config, store, { hostname: '127.0.0.1', port: 0, webRoot, localSpeech });
  };
  const path = '/api/voice-providers/built-in';
  try {
    await restart();
    const { token } = pair();
    const get = (path: string) => fetch(new URL(path, gateway.server.url), { headers: { authorization: `Bearer ${token}` } });
    const status = async () => await (await get(path)).json() as BuiltInSpeechStatus;
    const ready = async () => {
      for (let attempt = 0; attempt < 100; attempt++) {
        const result = await status();
        if (result.state === 'ready') return result.provider;
        expect(result.state).toBe('preparing');
        await Bun.sleep(5);
      }
      throw new Error('Built-in speech did not become ready');
    };
    expect((await post(path, {})).status).toBe(401);
    expect((await fetch(new URL(path, gateway.server.url))).status).toBe(401);
    expect((await status()).state).toBe('idle');
    const requests = await Promise.all([post(path, {}, token), post(path, {}, token)]);
    expect(requests.map(({ status }) => status)).toEqual([202, 202]);
    expect(prepares).toBe(1);
    download.resolve(connection);
    const provider = await ready();
    expect(provider).toMatchObject({ builtIn: true, voices: ['loona', 'alba', 'javert', 'marius'] });
    const bootstrap = await (await get('/api/bootstrap')).text();
    expect(bootstrap).not.toContain(privateToken);
    expect(JSON.parse(bootstrap)).toMatchObject({ builtInSpeech: true, providers: expect.arrayContaining([provider, expect.objectContaining({ id: config.voice.default })]) });
    expect(store.profile('default')?.voice.provider).toBe(config.voice.default);
    const catalog = await (await get(`/api/speech-models?provider=${provider.id}`)).json();
    expect(catalog).toMatchObject({ voiceLabels: { alba: 'Alba' }, allowCustomVoices: false });
    expect((await post(`${path}/sample`, { voice: 'unknown' }, token)).status).toBe(400);
    const sample = await (await post(`${path}/sample`, { voice: 'alba' }, token)).json() as { audio: string };
    expect(Buffer.from(sample.audio, 'base64').subarray(0, 4).toString()).toBe('RIFF');
    expect(spoken).toEqual(['alba']);
    await restart();
    expect(await ready()).toEqual(provider);
    expect((await post(path, {}, token)).status).toBe(200);
    expect(restores).toBe(1);
    expect(prepares).toBe(1);
  } finally { await speech.stop(true); }
});

test('pairs once, rejects a foreign origin, validates profile references, and revokes a device', async () => {
  const { code } = store.issueCode();
  const request = { code, name: 'Test device' };
  const first = await post('/api/pair', request);
  const { id, token } = await first.json() as { id: string; token: string };
  expect(first.status).toBe(201);
  expect((await post('/api/pair', request)).status).toBe(401);
  const cross = await fetch(new URL('/ws', gateway.server.url), { headers: { origin: 'https://invalid.example' } });
  expect(cross.status).toBe(403);
  const profile = store.profile('default')!;
  const invalid = { ...profile, voice: { provider: 'missing', voice: 'default' }, delegation: { ...profile.delegation, defaultProject: 'missing' } };
  const error = await post('/api/profiles', invalid, token);
  expect(error.status).toBe(422);
  expect((await error.json() as { issues: string[] }).issues).toHaveLength(2);
  expect((await post('/api/profiles', { ...profile, token: 'illegal' }, token)).status).toBe(400);
  const live = connect(token);
  await live.wait('replay.ready');
  const closed = Promise.withResolvers<number>();
  live.socket.onclose = (event) => closed.resolve(event.code);
  const revoked = await fetch(new URL(`/api/devices/${id}`, gateway.server.url), {
    method: 'DELETE', headers: { authorization: `Bearer ${token}` }
  });
  expect(revoked.ok).toBe(true);
  expect(await closed.promise).toBe(4003);
  const attempted = connect(token);
  const denied = Promise.withResolvers<number>();
  attempted.socket.onclose = (event) => denied.resolve(event.code);
  expect(await denied.promise).toBe(4003);
});

test('runs three tasks alongside typed conversation and replays results once after a restart', async () => {
  const device = pair();
  const socket = connect(device.token);
  await socket.wait('replay.ready');
  socket.send({ type: 'session.start', audio: false });
  await socket.wait('session.started');
  socket.send({ type: 'input.text', text: '/delegate First issue' });
  socket.send({ type: 'task.delegate', request: 'Second issue', requestId: 'b' });
  socket.send({ type: 'task.delegate', request: 'Third issue', requestId: 'c' });
  socket.send({ type: 'task.delegate', request: 'Third issue', requestId: 'c' });
  await socket.wait('task.created', (event) => event.payload.request === 'First issue');
  await socket.wait('task.created', (event) => event.payload.request === 'Third issue');
  socket.send({ type: 'input.text', text: 'Unrelated question' });
  await socket.wait('transcript.final', (event) => event.payload.text === 'You said: Unrelated question');
  expect(store.tasks()).toHaveLength(3);
  const cursor = Math.max(...socket.events.map((event) => event.seq));
  const instance = store.instanceId;
  socket.close();
  await gateway.close();
  store = new Store(dbPath);
  gateway = createGateway(config, store, { hostname: '127.0.0.1', port: 0, webRoot });
  const replayed = connect(device.token, cursor, instance);
  await replayed.wait('replay.ready');
  const results = await Promise.all(['First issue', 'Second issue', 'Third issue'].map((request) =>
    replayed.wait('task.completed', (event) => event.payload.request === request)));
  expect(new Set(results.map((entry) => entry.taskId)).size).toBe(3);
  expect(replayed.events.filter((entry) => entry.type === 'task.completed')).toHaveLength(3);
  expect(results.every((entry) => entry.seq > cursor)).toBe(true);
  const taskId = results[0].taskId!;
  replayed.send({ type: 'action.open', taskId, url: 'https://unrelated.example/' });
  await replayed.wait('error');
  const url = results[0].payload.result!.links[0];
  replayed.send({ type: 'action.open', taskId, url });
  expect((await replayed.wait('action.requested')).payload.url).toBe(url);
});

test('requires explicit takeover and keeps an approval pending after ambiguous input', async () => {
  const desktop = connect(pair('Desktop').token);
  await desktop.wait('replay.ready');
  desktop.send({ type: 'session.start', audio: false });
  await desktop.wait('session.started');
  desktop.send({ type: 'input.text', text: '/delegate Task with approval' });
  const pending = (await desktop.wait('task.approval')).payload;
  desktop.send({ type: 'input.text', text: 'Maybe yes' });
  await desktop.wait('transcript.final', (event) => event.payload.text === 'You said: Maybe yes');
  expect(store.task(pending.id)?.approvals).toEqual(pending.approvals);
  const phone = connect(pair('Phone').token);
  await phone.wait('replay.ready');
  phone.send({ type: 'session.start', audio: true });
  await phone.wait('error', (event) => event.payload.code === 'session.busy');
  phone.send({ type: 'session.start', audio: true, takeover: true });
  await desktop.wait('session.ended', (event) => event.payload.reason === 'takeover');
  await phone.wait('session.started', (event) => event.payload.audio);
  phone.send({ type: 'approval.answer', taskId: pending.id, approvalId: pending.approvals[0].id, reply: 'yes' });
  await phone.wait('task.completed', (event) => event.taskId === pending.id);
});

test('streams mock audio and delegates from the microphone PCM path', async () => {
  const socket = connect(pair().token);
  await socket.wait('replay.ready');
  socket.send({ type: 'session.start', audio: true });
  await socket.wait('session.started');
  const output = Promise.withResolvers<ArrayBuffer>();
  socket.onAudio = output.resolve;
  for (let index = 0; index < 3; index++) socket.socket.send(encodeAudio(stream.input, new Int16Array(320).fill(5000)));
  for (let index = 0; index < 5; index++) socket.socket.send(encodeAudio(stream.input, new Int16Array(320)));
  await socket.wait('speech.started');
  expect((await socket.wait('task.completed')).payload.request).toContain('scripted microphone');
  expect((await output.promise).byteLength).toBeGreaterThan(1);
});

test('keeps sending a voice reply when Bun queues an audio frame under backpressure', async () => {
  await gateway.close();
  store = new Store(dbPath);
  let queuedAudio = false;
  const serve = Bun.serve.bind(Bun);
  const instrument = spyOn(Bun, 'serve').mockImplementation((options) => {
    const websocket = 'websocket' in options ? options.websocket : undefined;
    if (websocket) {
      const open = websocket.open;
      websocket.open = (ws) => {
        const send = ws.send.bind(ws);
        ws.send = (data, compress) => {
          const sent = send(data, compress);
          if (!queuedAudio && sent > 0 && data instanceof ArrayBuffer) {
            queuedAudio = true;
            return -1;
          }
          return sent;
        };
        open?.(ws);
      };
    }
    return serve(options);
  });
  try {
    gateway = createGateway(config, store, { hostname: '127.0.0.1', port: 0, webRoot });
  } finally {
    instrument.mockRestore();
  }
  const socket = connect(pair().token);
  await socket.wait('replay.ready');
  socket.send({ type: 'session.start', audio: true });
  const session = await socket.wait('session.started');
  socket.send({ type: 'input.text', text: 'First voice reply' });
  await socket.wait('assistant.speaking', (event) => !event.payload.speaking);
  expect(queuedAudio).toBe(true);
  socket.send({ type: 'input.text', text: 'Another voice reply' });
  const reply = await socket.wait('transcript.final', (event) => event.payload.text === 'You said: Another voice reply');
  expect(reply.conversationId).toBe(session.conversationId);
});

test('runs the bundled Silero model under Bun', async () => {
  const detect = await openVad();
  expect(await detect(new Int16Array(512))).toBeLessThan(0.1);
}, 15_000);

test('rejects OpenCode 1.x before calling its session APIs', async () => {
  const seen: string[] = [];
  const remote = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      seen.push(path);
      return Response.json({ version: '1.18.25', pid: 1, urls: [], paths: { tmp: '/tmp' } });
    }
  });
  const { OpenCodeAgent } = await import('../packages/gateway/src/agents/opencode');
  const agent = new OpenCodeAgent('old', { type: 'opencode', url: remote.url.href, username: 'opencode' });
  try {
    await expect(agent.listAgents('/work')).rejects.toThrow('OpenCode 2.x required');
    expect(seen).toEqual(['/api/info']);
  } finally {
    agent.close();
    await remote.stop(true);
  }
});

test('preserves a Guardian credential’s available permission decisions', async () => {
  const { GuardianAgent } = await import('../packages/gateway/src/agents/guardian');
  const { server, calls } = await guardianFixture();
  const agent = new GuardianAgent('guardian', { type: 'guardian', url: new URL('/mcp', server.url).href, token: 'fixture-only' });
  const task = {
    id: 'guardian-fixture', project: 'fixture', agent: 'guardian', adapter: 'guardian', directory: '/work',
    request: 'Check an issue', requestKey: 'guardian-1', status: 'starting' as const, approvals: [],
    createdAt: Date.now(), updatedAt: Date.now(), remoteId: undefined as string | undefined, promptId: undefined as string | undefined
  };
  try {
    await agent.start({ task, attach(remoteId, promptId) { task.remoteId = remoteId; task.promptId = promptId; } });
    const result = await agent.snapshot(task);
    expect(result.status).toBe('awaiting');
    expect(result.approvals[0].decisions).toEqual(['no']);
    await expect(agent.answer(task, 'permission-1', 'yes')).rejects.toThrow('does not allow');
    await agent.answer(task, 'permission-1', 'no');
    expect(calls.filter(({ name }) => name === 'fhold.interaction.respond')).toEqual([{
      name: 'fhold.interaction.respond', args: { interaction: 'permission-1', decision: 'reject' }
    }]);
  } finally {
    agent.close();
    await server.stop(true);
  }
});

async function guardianFixture() {
  const calls: { name: string; args: unknown }[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(request) {
      if (request.headers.get('authorization') !== 'Bearer fixture-only') return new Response(null, { status: 401 });
      if (request.method !== 'POST') return new Response(null, { status: 405 });
      const rpc = await request.json() as { id?: string | number; method: string; params?: { name: string; arguments: unknown } };
      if (rpc.id === undefined) return new Response(null, { status: 202 });
      const run = { status: 'running', session: 'session-1', job: 'job-1' };
      const outputs: Record<string, object> = {
        'fhold.agent.run': run,
        'fhold.job.get': { ...run, status: 'input_required', interactions: [{ kind: 'permission', handle: 'permission-1', permission: 'test permission', patterns: ['resource'], allowedDecisions: ['reject'] }] },
        'fhold.interaction.respond': { accepted: true, kind: 'permission' }
      };
      const name = rpc.params?.name ?? '';
      if (rpc.method === 'tools/call') calls.push({ name, args: rpc.params?.arguments });
      const result = rpc.method === 'initialize' ? { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'Guardian fixture', version: '1' } }
        : rpc.method === 'tools/list' ? { tools: Object.keys(outputs).map((name) => ({ name, inputSchema: { type: 'object' } })) }
        : { content: [], structuredContent: outputs[name] };
      return Response.json({ jsonrpc: '2.0', id: rpc.id, result });
    }
  });
  return { server, calls };
}

test('keeps a lab outage visible and requires explicit opt-in to cloud', async () => {
  const native = openCodeFixture('april');
  const remote = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch: () => new Response('maintenance', { status: 503 })
  });
  await gateway.close();
  store = new Store(dbPath);
  const endpoint = { url: remote.url.href, model: 'voice' };
  config.agents.april = { type: 'opencode', url: native.server.url.href, username: 'opencode' };
  const profile = store.profile('default')!;
  config.projects[profile.delegation.defaultProject].adapter = 'april';
  config.voice.providers.lab = {
    type: 'modular', stt: endpoint, tts: endpoint, voices: ['local'], endSilenceMs: 480, minSpeechMs: 160
  };
  config.voice.providers.cloud = { type: 'gpt-live', model: 'unused', apiKey: 'unused', classifier: endpoint, voices: ['marin'] };
  store.saveProfile('default', { ...profile, voice: { provider: 'lab', voice: 'default' } });
  store.saveProfile('cloud', { ...profile, voice: { provider: 'cloud', voice: 'default' } });
  gateway = createGateway(config, store, { hostname: '127.0.0.1', port: 0, webRoot });
  try {
    const client = connect(pair().token);
    await client.wait('replay.ready');
    client.send({ type: 'session.start', audio: false, profileId: 'cloud' });
    expect((await client.wait('error')).payload.message).toInclude('explicitly');
    client.send({ type: 'session.start', audio: true });
    expect((await client.wait('session.started')).payload.provider.location).toBe('lab');
    client.send({ type: 'input.text', text: 'Synthetic test' });
    await client.wait('transcript.final', (event) => event.payload.text === 'april: Synthetic test');
    const unavailable = await client.wait('provider.status', (event) => !event.payload.available);
    expect(unavailable.payload.provider).toBe('lab');
    expect(unavailable.payload.message).toInclude('503');
    expect(client.events.filter((event) => event.type === 'session.started')).toHaveLength(1);
  } finally {
    await gateway.sessions.close('test ended');
    await Promise.all([remote.stop(true), native.server.stop(true)]);
  }
}, 15_000);

test('routes profiles to distinct OpenCode instances and keeps one native session for text and microphone', async () => {
  const april = openCodeFixture('april');
  const second = openCodeFixture('second', `Basic ${btoa('demo:fixture-secret')}`);
  await gateway.close();
  store = new Store(dbPath);
  const endpoint = { url: april.server.url.href, model: 'unused' };
  config.agents.april = { type: 'opencode', url: april.server.url.href, username: 'opencode' };
  const profile = store.profile('default')!;
  const project = profile.delegation.defaultProject;
  config.projects[project] = { adapter: 'april', agent: 'april', directory: '/april', model: { providerID: 'lab', id: 'fixture' } };
  config.voice.providers.lab = {
    type: 'modular', stt: endpoint, tts: endpoint, voices: ['local'],
    voicesByModel: { 'audio/tts-hq': ['bf_isabella'] }, endSilenceMs: 480, minSpeechMs: 160
  };
  const direct = { ...profile, voice: { provider: 'lab', voice: 'default' } };
  store.saveProfile('default', direct);
  gateway = createGateway(config, store, { hostname: '127.0.0.1', port: 0, webRoot });

  try {
    const { token } = pair();
    const registration = await post('/api/opencode-instances', {
      name: 'Second', url: second.server.url.href, auth: { type: 'basic', username: 'demo', password: 'fixture-secret' }
    }, token);
    expect(registration.status).toBe(201);
    const published = await registration.text();
    expect(published).not.toContain('fixture-secret');
    const { id } = JSON.parse(published);
    const invalid = await post('/api/profiles', { ...direct, delegation: { ...direct.delegation, instanceId: 'unknown' } }, token);
    expect(invalid.status).toBe(422);
    const other = await post('/api/profiles', { ...direct, name: 'Second Profile',
      voice: { ...direct.voice, voice: 'af_sarah' },
      persona: { ...direct.persona, style: 'Answer in plain language' }, delegation: {
      ...direct.delegation, instanceId: id, directory: '/other', agents: { [project]: 'second' }
    } }, token);
    expect(other.status).toBe(201);
    const secondProfile = (await other.json() as { id: string }).id;

    // Reload persistent registrations and profiles before making the first conversation.
    await gateway.close();
    store = new Store(dbPath);
    gateway = createGateway(config, store, { hostname: '127.0.0.1', port: 0, webRoot });
    const bootstrap = await fetch(new URL('/api/bootstrap', gateway.server.url), { headers: { authorization: `Bearer ${token}` } });
    expect(await bootstrap.text()).not.toContain('fixture-secret');
    const client = connect(token);
    await client.wait('replay.ready');
    client.send({ type: 'session.start', audio: false });
    const first = await client.wait('session.started');
    const instruction = april.instructions.get(first.payload.nativeSessionId!);
    expect(instruction).toContain('Speak directly to the person');
    expect(instruction).toContain('When asked who you can talk to, describe connected assistants');
    expect(instruction).toContain('Warm and concise');
    client.send({ type: 'input.text', text: 'Ask the fhold agent to explain something.' });
    await client.wait('transcript.final', (entry) => entry.payload.text === 'april: Ask the fhold agent to explain something.');
    client.send({ type: 'input.text', text: 'Wait until interrupted' });
    await client.wait('transcript.final', (entry) => entry.payload.text === 'Wait until interrupted');
    client.send({ type: 'input.interrupt' });
    await client.wait('assistant.interrupted');
    client.send({ type: 'input.text', text: 'Ask for permission' });
    const approval = await client.wait('conversation.approvals', (entry) => entry.payload.approvals.length > 0);
    expect(april.interruptions).toEqual([first.payload.nativeSessionId!]);
    client.send({ type: 'conversation.approval.answer', approvalId: approval.payload.approvals[0].id, reply: 'yes' });
    await client.wait('transcript.final', (entry) => entry.payload.text === 'april: once');
    expect(april.decisions).toEqual(['once']);
    store.saveProfile('default', { ...direct, delegation: { ...direct.delegation, instanceId: id } });
    client.send({ type: 'session.start', audio: true });
    const upgraded = await client.wait('session.started', (entry) => entry.payload.audio, 10_000);
    expect(upgraded.payload.nativeSessionId).toBe(first.payload.nativeSessionId);
    expect(april.sessions.size).toBe(1);
    expect(april.instructions.size).toBe(1);
    expect(april.prompts.every((item) => item.sessionID === first.payload.nativeSessionId && item.delivery === 'steer')).toBe(true);
    expect(second.prompts).toHaveLength(0);
    expect(store.tasks()).toHaveLength(0);

    const firstPcm = Promise.withResolvers<ArrayBuffer>();
    client.onAudio = firstPcm.resolve;
    client.send({ type: 'input.text', text: 'Stream a reply' });
    await client.wait('transcript.partial', (entry) => entry.payload.text.trim() === april.firstSentence);
    expect((await firstPcm.promise).byteLength).toBeGreaterThan(1);
    expect(april.speech.map(({ input }) => input)).toEqual([april.firstSentence]);
    expect(april.sessions.get(first.payload.nativeSessionId!)?.pending).toBeDefined();
    expect(client.events.some((entry) => entry.type === 'transcript.final' && entry.payload.text === april.fullReply)).toBe(false);
    const saved = await fetch(new URL('/api/profiles/default', gateway.server.url), {
      method: 'PUT', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ ...store.profile('default')!, voice: {
        provider: 'lab', voice: 'default', models: { speechModel: 'audio/tts-hq' }
      }, persona: { ...direct.persona, style: 'Friendly and matter-of-fact' } })
    });
    expect(saved.status).toBe(200);
    april.finishReply(first.payload.nativeSessionId!);
    await client.wait('transcript.final', (entry) => entry.payload.text === april.fullReply);
    await client.wait('conversation.working', (entry) =>
      !entry.payload.working && entry.seq > client.events.find((event) => event.type === 'transcript.final' && event.payload.text === april.fullReply)!.seq);
    expect(april.speech.map(({ input }) => input)).toEqual([april.firstSentence, 'Here is the last sentence.']);
    client.send({ type: 'input.text', text: 'Only internal notes' });
    const unusableReply = await client.wait('provider.status', (event) =>
      event.payload.message?.startsWith('OpenCode did not return a conversational reply.') ?? false);
    expect(unusableReply.payload.available).toBe(true);
    expect(april.speech.map(({ model, voice }) => [model, voice])).toEqual([['unused', 'local'], ['unused', 'local']]);
    client.send({ type: 'input.text', text: 'Reply with a misplaced marker' });
    const repaired = await client.wait('transcript.final', (entry) => entry.payload.text === 'The usable answer survived.', 1_500);
    await client.wait('conversation.working', (entry) => !entry.payload.working && entry.seq > repaired.seq);
    expect(april.speech.at(-1)?.input).toBe('The usable answer survived.');
    const restored = await fetch(new URL(`/api/opencode-instances/april/sessions/${first.payload.nativeSessionId}`, gateway.server.url), {
      headers: { authorization: `Bearer ${token}` }
    }).then((response) => response.json() as Promise<OpenCodeSessionHistory>);
    expect(restored.lines).toContainEqual(expect.objectContaining({ speaker: 'assistant', text: 'The usable answer survived.' }));
    expect(restored.lines.some((line) => line.text.includes(april.notes))).toBe(false);
    client.send({ type: 'input.text', text: 'What agents can you talk to?' });
    const next = await client.wait('transcript.final', (entry) => entry.payload.text === 'april: What agents can you talk to?');
    await client.wait('conversation.working', (entry) => !entry.payload.working && entry.seq > next.seq);
    expect(next.conversationId).toBe(first.conversationId);
    expect(april.speech.at(-1)).toMatchObject({ voice: 'bf_isabella', model: 'audio/tts-hq' });
    expect(april.instructions.get(first.payload.nativeSessionId!)).toContain('Friendly and matter-of-fact');
    expect(client.events.some((event) => (event.type === 'transcript.final' || event.type === 'transcript.partial') &&
      event.payload.text.includes(april.notes))).toBe(false);

    const confirmationPcm = Promise.withResolvers<ArrayBuffer>();
    client.onAudio = confirmationPcm.resolve;
    client.send({ type: 'input.text', text: 'Check the fixture' });
    const confirmation = await client.wait('transcript.final', (entry) => entry.payload.text === 'I’m on it.');
    expect((await confirmationPcm.promise).byteLength).toBeGreaterThan(1);
    expect(april.sessions.get(first.payload.nativeSessionId!)?.pending?.text).toBe('Check the fixture');
    expect(april.speech.at(-1)).toMatchObject({ input: 'I’m on it.', voice: 'bf_isabella', model: 'audio/tts-hq' });

    const secondDevice = pair('Other assistant');
    const parallel = connect(secondDevice.token);
    expect((await parallel.wait('replay.ready')).payload.busyProfiles).toEqual(['default']);
    parallel.send({ type: 'session.start', audio: false, takeover: true, profileId: secondProfile });
    await parallel.wait('error', (entry) => entry.payload.code === 'session.start_failed');
    parallel.send({ type: 'session.start', audio: false, profileId: secondProfile });
    const parallelStart = await parallel.wait('session.started', (entry) => entry.payload.deviceId === secondDevice.id);
    parallel.send({ type: 'input.text', text: 'Parallel conversation' });
    await parallel.wait('transcript.final', (entry) => entry.payload.text === 'second: Parallel conversation');

    const widgetDevice = pair('KDE widget');
    const widget = connect(widgetDevice.token);
    expect((await widget.wait('replay.ready')).payload.busyProfiles).toEqual(['default', secondProfile]);
    const handoffPcm = Promise.withResolvers<ArrayBuffer>();
    widget.onAudio = handoffPcm.resolve;
    widget.send({ type: 'session.start', audio: true, takeover: true, profileId: 'default' });
    const moved = await widget.wait('session.started', (entry) => entry.payload.handoff === true);
    await client.wait('session.ended', (entry) => entry.payload.reason === 'takeover' && entry.conversationId === confirmation.conversationId);
    expect(moved.conversationId).toBe(confirmation.conversationId);
    expect(moved.payload).toMatchObject({ deviceId: widgetDevice.id, profileId: 'default', nativeSession: { instanceId: 'april', id: first.payload.nativeSessionId } });
    expect(store.staleConversations()).toEqual([
      { id: moved.conversationId!, device: widgetDevice.id },
      { id: parallelStart.conversationId!, device: secondDevice.id }
    ]);
    await widget.wait('conversation.working', (entry) => entry.seq > moved.seq && entry.payload.working);
    april.finishReply(first.payload.nativeSessionId!, april.workSummary);
    const summary = await widget.wait('transcript.final', (entry) => entry.payload.text === april.workSummary);
    await widget.wait('conversation.working', (entry) => !entry.payload.working && entry.seq > summary.seq);
    expect((await handoffPcm.promise).byteLength).toBeGreaterThan(1);
    expect(summary.seq).toBeGreaterThan(confirmation.seq);
    expect(summary.conversationId).toBe(confirmation.conversationId);
    expect(april.speech.filter(({ input }) => input === 'I’m on it.')).toHaveLength(1);
    expect(april.speech.at(-1)?.input).toBe(april.workSummary);
    expect(april.interruptions).toEqual([first.payload.nativeSessionId!]);
    expect(april.sessions.size).toBe(1);
    expect(second.sessions.size).toBe(1);
    parallel.send({ type: 'input.text', text: 'Still connected' });
    const parallelReply = await parallel.wait('transcript.final', (entry) => entry.payload.text === 'second: Still connected');
    expect(parallelReply.conversationId).toBe(parallelStart.conversationId);
    parallel.send({ type: 'session.end' });
    await client.wait('session.ended', (entry) => entry.payload.profileId === secondProfile);
    parallel.close();

    client.send({ type: 'session.start', audio: true, takeover: true });
    await client.wait('session.started', (entry) => entry.seq > summary.seq && entry.payload.handoff === true);
    widget.close();
    client.send({ type: 'session.start', audio: false, profileId: secondProfile });
    const switched = await client.wait('session.started', (entry) => entry.conversationId !== first.conversationId);
    client.send({ type: 'input.text', text: 'Hello second server' });
    await client.wait('transcript.final', (entry) => entry.payload.text === 'second: Hello second server');
    const target = second.sessions.get(switched.payload.nativeSessionId!)!;
    expect(target).toMatchObject({ agent: 'second', location: { directory: '/other' } });
    expect(target.model).toBeUndefined();
    expect(april.prompts).toHaveLength(8);
    client.send({ type: 'task.delegate', profileId: secondProfile, request: 'Background read', requestId: 'background' });
    const background = await client.wait('task.completed', (entry) => entry.payload.request === 'Background read');
    expect(background.payload.result?.detail).toBe('second: Background read');
    expect(second.prompts.at(-1)).toMatchObject({ text: 'Background read', delivery: 'queue' });

    const nativeId = first.payload.nativeSessionId!;
    const sameIdOnSecond = { ...april.sessions.get(nativeId)!, title: 'External session', metadata: undefined, messages: [
      { type: 'assistant', id: 'msg_reply', content: [{ type: 'text', text: 'External reply' }] },
      { type: 'user', id: 'msg_external', text: 'External message' }
    ] };
    second.sessions.set(nativeId, sameIdOnSecond);
    for (let i = 0; i < 25; i++) second.sessions.set(`ses_page_${i}`, { ...sameIdOnSecond, id: `ses_page_${i}` });
    const list = (path: string) => fetch(new URL(path, gateway.server.url), { headers: { authorization: `Bearer ${token}` } });
    const aprilPath = '/api/opencode-instances/april/sessions';
    const secondPath = `/api/opencode-instances/${id}/sessions`;
    expect((await fetch(new URL(aprilPath, gateway.server.url))).status).toBe(401);
    const otherFirstPage = await (await list(secondPath)).json() as OpenCodeSessionPage;
    expect(otherFirstPage.sessions).toHaveLength(25);
    const otherNextPage = await (await list(`${secondPath}?cursor=${otherFirstPage.next}`)).json() as OpenCodeSessionPage;
    expect(otherNextPage.sessions).toHaveLength(4);

    // Earlier versions stored only the local conversation ID and the native metadata marker.
    store.db.run('DELETE FROM opencode_session_profiles WHERE instance = ? AND session = ?', ['april', nativeId]);
    client.close();
    await gateway.close();
    store = new Store(dbPath);
    gateway = createGateway(config, store, { hostname: '127.0.0.1', port: 0, webRoot });
    const aprilSessions = await (await list(aprilPath)).json() as OpenCodeSessionPage;
    expect(aprilSessions.sessions).toMatchObject([{ id: nativeId, profileId: 'default' }]);
    const history = await (await list(`${aprilPath}/${nativeId}`)).json() as OpenCodeSessionHistory;
    expect(history.lines).toContainEqual(expect.objectContaining({ speaker: 'assistant', text: april.workSummary }));
    expect(history.lines).toContainEqual(expect.objectContaining({ speaker: 'user', text: 'Check the fixture' }));
    expect(JSON.stringify(history)).not.toContain(april.notes);
    expect(JSON.stringify(history)).not.toContain('Start <reply>');
    const imported = await (await list(`${secondPath}/${nativeId}`)).json() as OpenCodeSessionHistory;
    expect(imported.session.profileId).toBeUndefined();
    expect(imported.lines.map((line) => line.text)).toEqual(['External message', 'External reply']);

    const resumed = connect(token);
    await resumed.wait('replay.ready');
    resumed.send({ type: 'session.start', audio: true, profileId: secondProfile, resume: { instanceId: 'april', id: nativeId } });
    const resumedApril = await resumed.wait('session.started', (entry) => entry.seq > background.seq);
    expect(resumedApril.payload).toMatchObject({ profileId: 'default', nativeSession: { id: nativeId, instanceId: 'april' } });
    resumed.send({ type: 'input.text', text: 'Which persona is active?' });
    const aprilReply = await resumed.wait('transcript.final', (entry) => entry.seq > resumedApril.seq &&
      entry.payload.text === 'april: Friendly and matter-of-fact');
    await resumed.wait('conversation.working', (entry) => entry.seq > aprilReply.seq && !entry.payload.working);
    expect(april.speech.at(-1)).toMatchObject({ voice: 'bf_isabella', model: 'audio/tts-hq' });
    expect(april.sessions.size).toBe(1);
    expect(april.prompts.at(-1)?.sessionID).toBe(nativeId);
    resumed.send({ type: 'session.start', audio: true, profileId: secondProfile, resume: { instanceId: id, id: nativeId } });
    const resumedSecond = await resumed.wait('session.started', (entry) => entry.seq > resumedApril.seq);
    expect(resumedSecond.payload).toMatchObject({ profileId: secondProfile, nativeSession: { id: nativeId, instanceId: id } });
    expect(store.sessionProfile(id, nativeId)).toBe(secondProfile);
    resumed.send({ type: 'input.text', text: 'Which persona is active?' });
    const otherReply = await resumed.wait('transcript.final', (entry) => entry.seq > resumedSecond.seq &&
      entry.payload.text === 'second: Answer in plain language');
    await resumed.wait('conversation.working', (entry) => entry.seq > otherReply.seq && !entry.payload.working);
    expect(april.speech.at(-1)).toMatchObject({ voice: 'af_sarah', model: 'unused' });
  } finally {
    await gateway.sessions.close('test ended');
    await Promise.all([april.server.stop(true), second.server.stop(true)]);
  }
}, 20_000);

test('recognizes direct address, aliases, and switch requests without routing mentions or group address', () => {
  const assistants = [
    { id: 'april', profile: { name: 'April' } },
    { id: 'support', profile: { name: 'April Support' } },
    { id: 'rhiza', profile: { name: 'Rhiza', spokenName: 'Ryza, Riza' } }
  ];
  expect(assistantAddress('Hey Riza, read the latest update.', assistants))
    .toEqual({ kind: 'addressed', id: 'rhiza', text: 'read the latest update.' });
  expect(assistantAddress('And Riza, check the next task.', assistants))
    .toEqual({ kind: 'addressed', id: 'rhiza', text: 'check the next task.' });
  expect(assistantAddress('Now Ryza, read the latest update.', assistants))
    .toEqual({ kind: 'addressed', id: 'rhiza', text: 'read the latest update.' });
  expect(assistantAddress('In Riza, look at the latest update.', assistants))
    .toEqual({ kind: 'addressed', id: 'rhiza', text: 'look at the latest update.' });
  expect(assistantAddress('In April, look at the latest update.', assistants)).toBeUndefined();
  expect(assistantAddress('In Riza, there is a new office.', assistants)).toBeUndefined();
  expect(assistantAddress('In Riza look at the latest update.', assistants)).toBeUndefined();
  expect(assistantAddress('Riza, check this.', [{ id: 'rhiza', profile: { name: 'Rhiza', spokenName: 'Riza' } }]))
    .toEqual({ kind: 'addressed', id: 'rhiza', text: 'check this.' });
  expect(assistantAddress('Riza, check this.', [...assistants, { id: 'other', profile: { name: 'Riza' } }]))
    .toEqual({ kind: 'ambiguous' });
  expect(assistantAddress('Okay, switch to Rhiza.', assistants))
    .toEqual({ kind: 'addressed', id: 'rhiza', text: '' });
  expect(assistantAddress('Now April, check this.', [...assistants, { id: 'now-april', profile: { name: 'Now April' } }]))
    .toEqual({ kind: 'addressed', id: 'now-april', text: 'check this.' });
  expect(assistantAddress('April Support can you help?', assistants))
    .toEqual({ kind: 'addressed', id: 'support', text: 'can you help?' });
  expect(assistantAddress('What changed, April?', assistants))
    .toEqual({ kind: 'addressed', id: 'april', text: 'What changed' });
  expect(assistantAddress('Switch to Rhiza.', assistants)).toEqual({ kind: 'addressed', id: 'rhiza', text: '' });
  expect(assistantAddress('Talk to Alex.', assistants)).toEqual({ kind: 'unknown' });
  expect(assistantAddress('April and Rhiza, check the build.', assistants)).toEqual({ kind: 'ambiguous' });
  expect(assistantAddress('April, can you check this, Rhiza?', assistants)).toEqual({ kind: 'ambiguous' });
  expect(assistantAddress('April is the deadline.', assistants)).toBeUndefined();
  expect(assistantAddress('And April is the deadline.', assistants)).toBeUndefined();
  expect(assistantAddress('So what did Rhiza say?', assistants)).toBeUndefined();
  expect(assistantAddress('Hey, April is the deadline.', assistants)).toBeUndefined();
  expect(assistantAddress('What did April say?', assistants)).toBeUndefined();
  expect(assistantAddress('April, check this.', [...assistants, { id: 'second-april', profile: { name: 'April' } }]))
    .toEqual({ kind: 'ambiguous' });
});

test('routes a spoken address to the named assistant, reuses its native session, and protects other devices', async () => {
  const native = openCodeFixture('native');
  const stt = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => {
    transcriptions++;
    return Response.json({ text: utterance });
  } });
  let transcriptions = 0;
  let utterance = '';
  await gateway.close();
  store = new Store(dbPath);
  const profile = store.profile('default')!;
  const tts = { url: native.server.url.href, model: 'speech' };
  config.agents.native = { type: 'opencode', url: tts.url, username: 'opencode' };
  config.projects[profile.delegation.defaultProject] = { adapter: 'native' };
  config.voice.providers.lab = { type: 'modular', stt: { ...tts, url: stt.url.href }, tts,
    voices: ['april', 'rhiza'], endSilenceMs: 480, minSpeechMs: 160 };
  config.voice.providers.other = { ...config.voice.providers.lab, voices: ['rhiza'] };
  store.saveProfile('default', { ...profile, name: 'April', voice: { provider: 'lab', voice: 'april' } });
  store.saveProfile('rhiza', { ...profile, name: 'Rhiza', spokenName: 'Ryza, Riza', voice: { provider: 'other', voice: 'rhiza' } });
  gateway = createGateway(config, store, { hostname: '127.0.0.1', port: 0, webRoot });
  try {
    const desktop = connect(pair('Desktop').token);
    await desktop.wait('replay.ready');
    const start = (profileId: string) => desktop.send({ type: 'session.start', audio: true, profileId, queuedPlayback: true });
    start('default');
    const april = await desktop.wait('session.started', (event) => event.payload.profileId === 'default');
    start('rhiza');
    const rhiza = await desktop.wait('session.started', (event) => event.payload.profileId === 'rhiza');
    desktop.send({ type: 'session.end', conversationId: rhiza.conversationId });
    await desktop.wait('session.ended', (event) => event.conversationId === rhiza.conversationId);
    // Simulate a session created before this version learned to remember the last voice route.
    store.db.run('DELETE FROM voice_sessions WHERE profile=?', ['rhiza']);
    const reference = new DataView(await Bun.file('packages/gateway/src/speech/voices/alba.wav').arrayBuffer());
    const speech = Array.from({ length: 75 }, (_, index) => Int16Array.from({ length: 320 }, (_, sample) =>
      reference.getInt16(44 + 2 * Math.floor((index * 320 + sample) * 1.5), true)));
    const silence = new Int16Array(320);
    let spoken = 0;
    const speak = async (conversationId: string, text: string) => {
      utterance = text;
      const sequence = spoken;
      for (const pcm of speech) desktop.socket.send(encodeRoutedAudio(stream.routedInput, conversationId, pcm));
      const onset = await desktop.wait('speech.started', (event) => event.seq > sequence && event.conversationId === conversationId);
      spoken = onset.seq;
      for (let count = 0; count < 30; count++) desktop.socket.send(encodeRoutedAudio(stream.routedInput, conversationId, silence));
      return desktop.wait('speech.input.resolved', (event) => event.payload.utteranceId === onset.payload.utteranceId);
    };
    const switched = await speak(april.conversationId!, 'In Ryza, check the latest update.');
    const resumed = await desktop.wait('session.started', (event) => event.payload.profileId === 'rhiza' && event.seq > rhiza.seq);
    expect(switched.payload).toMatchObject({ accepted: true, targetConversationId: resumed.conversationId });
    expect(resumed.payload.provider.id).toBe('other');
    expect(resumed.payload.nativeSessionId).toBe(rhiza.payload.nativeSessionId);
    await desktop.wait('transcript.final', (event) => event.conversationId === resumed.conversationId && event.payload.speaker === 'assistant');
    expect(native.prompts.at(-1)).toMatchObject({ text: 'check the latest update.', sessionID: rhiza.payload.nativeSessionId! });

    expect((await speak(resumed.conversationId!, 'What did April say?')).payload).toMatchObject({ accepted: true });
    await desktop.wait('transcript.final', (event) => event.payload.text === 'native: What did April say?');
    expect(native.prompts.at(-1)?.sessionID).toBe(rhiza.payload.nativeSessionId!);
    const before = native.prompts.length;
    expect((await speak(resumed.conversationId!, 'Switch to April.')).payload)
      .toMatchObject({ accepted: false, targetConversationId: april.conversationId });
    expect((await speak(april.conversationId!, 'Switch to Riza.')).payload)
      .toMatchObject({ accepted: false, targetConversationId: resumed.conversationId });
    expect(native.prompts).toHaveLength(before);

    desktop.send({ type: 'session.end', conversationId: resumed.conversationId });
    await desktop.wait('session.ended', (event) => event.conversationId === resumed.conversationId);
    const other = connect(pair('Phone').token);
    await other.wait('replay.ready');
    other.send({ type: 'session.start', profileId: 'rhiza', audio: true, queuedPlayback: true });
    await other.wait('session.started', (event) => event.payload.profileId === 'rhiza');
    expect((await speak(april.conversationId!, 'Rhiza, check again.')).payload.accepted).toBe(false);
    await desktop.wait('error', (event) => event.payload.code === 'session.busy' && event.payload.profileId === 'rhiza');
    expect(native.prompts).toHaveLength(before);
    expect(transcriptions).toBe(5);
  } finally {
    await gateway.sessions.close('test ended');
    await Promise.all([native.server.stop(true), stt.stop(true)]);
  }
}, 20_000);

test('queues speech on two native conversations and takes over only the selected profile', async () => {
  const native = openCodeFixture('native');
  const stt = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => Response.json({ text: 'Spoken follow-up for April' }) });
  await gateway.close();
  store = new Store(dbPath);
  const first = store.profile('default')!;
  const endpoint = { url: native.server.url.href, model: 'speech' };
  config.agents.native = { type: 'opencode', url: native.server.url.href, username: 'opencode' };
  config.projects[first.delegation.defaultProject] = { adapter: 'native' };
  config.voice.providers.lab = { type: 'modular', stt: { ...endpoint, url: stt.url.href }, tts: endpoint,
    voices: ['april', 'rhiza'], endSilenceMs: 480, minSpeechMs: 160 };
  store.saveProfile('default', { ...first, name: 'April', voice: { provider: 'lab', voice: 'april' } });
  store.saveProfile('rhiza', { ...first, name: 'Rhiza', voice: { provider: 'lab', voice: 'rhiza' } });
  gateway = createGateway(config, store, { hostname: '127.0.0.1', port: 0, webRoot });
  try {
    const desktop = connect(pair('Desktop').token);
    await desktop.wait('replay.ready');
    desktop.send({ type: 'session.start', audio: true, queuedPlayback: true });
    const april = await desktop.wait('session.started', (event) => event.payload.profileId === 'default');
    desktop.send({ type: 'input.text', conversationId: april.conversationId, text: 'Check the fixture' });
    const acknowledgment = await desktop.wait('speech.queued', (event) => event.payload.conversationId === april.conversationId);
    desktop.send({ type: 'session.start', audio: true, profileId: 'rhiza', queuedPlayback: true });
    const rhiza = await desktop.wait('session.started', (event) => event.payload.profileId === 'rhiza');
    desktop.send({ type: 'input.text', conversationId: rhiza.conversationId, text: 'Rhiza reply' });
    const rhizaSpeech = await desktop.wait('speech.queued', (event) => event.payload.conversationId === rhiza.conversationId);
    expect(native.speech).toHaveLength(0);
    expect(native.sessions.get(april.payload.nativeSessionId!)?.pending?.text).toBe('Check the fixture');

    const frames: string[] = [];
    desktop.onAudio = (buffer) => { frames.push(decodeRoutedAudio(buffer, stream.queuedOutput)?.id ?? 'legacy'); };
    const firstPlayback = crypto.randomUUID();
    const blockedPlayback = crypto.randomUUID();
    desktop.send({ type: 'speech.play', responseId: acknowledgment.payload.responseId, playbackId: firstPlayback });
    desktop.send({ type: 'speech.play', responseId: rhizaSpeech.payload.responseId, playbackId: blockedPlayback });
    await desktop.wait('speech.output.ended', (event) => event.payload.playbackId === blockedPlayback);
    await desktop.wait('speech.output.ended', (event) => event.payload.playbackId === firstPlayback);
    expect(frames).toEqual([firstPlayback]);
    expect(native.speech.map(({ voice }) => voice)).toEqual(['april']);
    desktop.send({ type: 'speech.release', playbackId: firstPlayback });
    const nextPlayback = crypto.randomUUID();
    desktop.send({ type: 'speech.play', responseId: rhizaSpeech.payload.responseId, playbackId: nextPlayback });
    await desktop.wait('speech.output.ended', (event) => event.payload.playbackId === nextPlayback);
    expect(frames).toEqual([firstPlayback, nextPlayback]);
    expect(native.speech.map(({ voice }) => voice)).toEqual(['april', 'rhiza']);

    native.finishReply(april.payload.nativeSessionId!, 'The background work is complete.');
    const summary = await desktop.wait('speech.queued', (event) => event.payload.conversationId === april.conversationId &&
      event.payload.responseId !== acknowledgment.payload.responseId);

    // Feed the beginning of the bundled 24 kHz reference through the real
    // voice detector at 16 kHz. Even if the next packets select Rhiza, the
    // already-started utterance belongs to April.
    const reference = new DataView(await Bun.file('packages/gateway/src/speech/voices/alba.wav').arrayBuffer());
    for (let offset = 0; offset < 24_000; offset += 320) {
      const pcm = Int16Array.from({ length: 320 }, (_, index) => reference.getInt16(44 + 2 * Math.floor((offset + index) * 1.5), true));
      desktop.socket.send(encodeRoutedAudio(stream.routedInput, april.conversationId!, pcm));
    }
    await desktop.wait('speech.started', (event) => event.conversationId === april.conversationId);
    for (let sent = 0; sent < 30; sent++) desktop.socket.send(encodeRoutedAudio(stream.routedInput, rhiza.conversationId!, new Int16Array(320)));
    await desktop.wait('speech.input.resolved', (event) => event.conversationId === april.conversationId && event.payload.accepted);
    await desktop.wait('transcript.final', (event) => event.conversationId === april.conversationId && event.payload.text === 'native: Spoken follow-up for April');
    expect(native.prompts.at(-1)?.sessionID).toBe(april.payload.nativeSessionId!);

    const other = connect(pair('Phone').token);
    expect((await other.wait('replay.ready')).payload.busyProfiles).toEqual(['default', 'rhiza']);
    other.send({ type: 'session.start', takeover: true, audio: true, queuedPlayback: true });
    const takeover = await other.wait('session.started', (event) => event.payload.handoff === true);
    expect(takeover.payload.nativeSessionId).toBe(april.payload.nativeSessionId);
    await desktop.wait('speech.removed', (event) => event.payload.responseId === summary.payload.responseId);
    desktop.send({ type: 'speech.release', playbackId: nextPlayback });
    desktop.send({ type: 'input.text', conversationId: rhiza.conversationId, text: 'Continue with Rhiza' });
    await desktop.wait('transcript.final', (event) => event.conversationId === rhiza.conversationId && event.payload.text === 'native: Continue with Rhiza');
    expect(native.prompts.at(-1)?.sessionID).toBe(rhiza.payload.nativeSessionId!);
    expect(native.interruptions).toHaveLength(0);
  } finally {
    await gateway.sessions.close('test ended');
    await Promise.all([native.server.stop(true), stt.stop(true)]);
  }
}, 15_000);

test('keeps the device’s queued conversations together until the whole voice session is idle', async () => {
  const native = openCodeFixture('native');
  await gateway.close();
  store = new Store(dbPath);
  const first = store.profile('default')!;
  const endpoint = { url: native.server.url.href, model: 'speech' };
  config.agents.native = { type: 'opencode', url: endpoint.url, username: 'opencode' };
  config.projects[first.delegation.defaultProject] = { adapter: 'native' };
  config.voice.providers.lab = { type: 'modular', stt: endpoint, tts: endpoint, voices: ['local'], endSilenceMs: 480, minSpeechMs: 160 };
  config.session.silenceTimeoutSeconds = 2;
  const profile = { ...first, voice: { provider: 'lab', voice: 'local' } };
  store.saveProfile('default', profile);
  store.saveProfile('second', { ...profile, name: 'Second' });
  gateway = createGateway(config, store, { hostname: '127.0.0.1', port: 0, webRoot });
  try {
    const client = connect(pair().token);
    await client.wait('replay.ready');
    client.send({ type: 'session.start', audio: true, queuedPlayback: true });
    const first = await client.wait('session.started', (event) => event.payload.profileId === 'default');
    client.send({ type: 'session.start', audio: true, queuedPlayback: true, profileId: 'second' });
    const second = await client.wait('session.started', (event) => event.payload.profileId === 'second');
    client.send({ type: 'input.text', text: 'Wait until interrupted', conversationId: second.conversationId });
    await client.wait('transcript.final', (event) => event.payload.speaker === 'user');
    await Bun.sleep(2_150);
    expect(client.events.some((event) => event.type === 'session.ended')).toBe(false);
    client.send({ type: 'input.interrupt' });
    await client.wait('assistant.interrupted', (event) => event.conversationId === second.conversationId);
    client.send({ type: 'session.start', audio: true, queuedPlayback: true });
    const returned = await client.wait('session.started', (event) => event.seq > second.seq && event.payload.profileId === 'default');
    expect(returned.payload.nativeSessionId).toBe(first.payload.nativeSessionId);
    expect(returned.conversationId).toBe(first.conversationId);
    await Promise.all([first, second].map(({ conversationId }) => client.wait('session.ended',
      (event) => event.conversationId === conversationId && event.payload.reason === 'silence timeout', 4_000)));
  } finally {
    await gateway.sessions.close('test ended');
    await native.server.stop(true);
  }
}, 12_000);

test('barge-in clears buffered playback and sends transcribed corrections to the same conversation', async () => {
  const { ModularSession } = await import('../packages/gateway/src/providers/modular');
  const { defaultProfile } = await import('../packages/gateway/src/config');
  const events: import('../packages/gateway/src/contracts').VoiceEvent[] = [];
  const requests: { path: string; model: string; voice?: string; input?: string }[] = [];
  const prompts: string[] = [];
  const secondPrompt = Promise.withResolvers<void>();
  const fixture = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === '/audio/transcriptions') {
        requests.push({ path, model: String((await request.formData()).get('model')) });
        return Response.json({ text: 'Actually amend my task to use the new report.' });
      }
      const body = await request.json() as { model: string; voice?: string; input?: string };
      requests.push({ path, ...body });
      if (path === '/audio/speech') return new Response(new Uint8Array(24_000 * 2));
      return new Response(null, { status: 404 });
    }
  });
  const voiceConfig = {
    type: 'modular' as const, stt: { model: 'whisper-test', url: fixture.url.href },
    tts: { model: 'kokoro-test', url: fixture.url.href },
    endSilenceMs: 256, minSpeechMs: 96, voices: ['af_bella']
  };
  const profile = defaultProfile(config);
  profile.voice.voice = 'af_bella';
  const conversation = {
    id: 'native', async reply(text: string) {
      prompts.push(text);
      if (prompts.length === 2) secondPrompt.resolve();
      return prompts.length === 1 ? 'Here is a long enough answer for playback.' : undefined;
    },
    async answer() {}, async close() {}
  };
  const session = new ModularSession(voiceConfig, { profile, audio: true, conversation }, async (frame) =>
    frame.some((value) => value > 4000) ? 0.98 : 0.04);
  const firstReply = Promise.withResolvers<void>();
  const consumer = (async () => {
    for await (const event of session.events) {
      events.push(event);
      if (event.type === 'speaking' && !event.speaking) firstReply.resolve();
    }
  })();
  try {
    session.sendText('Read the report');
    await firstReply.promise;
    const buffered = events.length;
    for (let index = 0; index < 4; index++) session.sendAudio(new Int16Array(512).fill(5000), true);
    for (let index = 0; index < 10; index++) session.sendAudio(new Int16Array(512));
    await secondPrompt.promise;
    const during = events.slice(buffered).map((event) => event.type).filter((type) => type === 'interrupted' || type === 'speech');
    expect(during).toEqual(['interrupted', 'speech', 'speech']);
    expect(prompts).toEqual(['Read the report', 'Actually amend my task to use the new report.']);
    expect(requests).toContainEqual({ path: '/audio/transcriptions', model: 'whisper-test' });
    expect(requests.find((entry) => entry.path === '/audio/speech')).toMatchObject({
      model: 'kokoro-test', voice: 'af_bella', input: 'Here is a long enough answer for playback.'
    });
    expect(requests.every((entry) => entry.path.startsWith('/audio/'))).toBe(true);
  } finally {
    await session.close();
    await consumer;
    await fixture.stop(true);
  }
});
