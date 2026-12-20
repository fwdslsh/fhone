import type { SessionInfo } from '@opencode/client';
import { setTimeout as delay } from 'node:timers/promises';
import { isTerminal, toolCallSchema, type Approval, type ApprovalReply, type Envelope, type EventPayloads, type EventType, type OpenCodeSession, type OpenCodeSessionHistory, type OpenCodeSessionPage, type OpenCodeSessionRef, type Profile, type ProviderInfo } from '@assistant/protocol';
import { OpenCodeAgent } from './agents/opencode';
import { assistantAddress } from './assistant-address';
import { projectRoute, type Config } from './config';
import type { AgentAdapter, AgentConversation, SpeechResponse, VoiceEvent, VoiceProvider, VoiceSession } from './contracts';
import type { Store } from './store';
import { Tasks } from './tasks';

interface Active {
  id: string; device: string; profileId: string; profile: Profile; provider: ProviderInfo; voice?: VoiceSession;
  conversation?: AgentConversation; nativeSession?: OpenCodeSession; approvals: Approval[]; working: boolean;
  audio: boolean; muted: boolean; speaking: boolean; listening: boolean; playback: boolean; playbackThrough: number;
  queuedPlayback: boolean; lastActivityAt: number;
  utteranceId?: string;
  inputs: Map<string, string | undefined>;
  routeKey?: string;
  transferring?: boolean;
  timer?: ReturnType<typeof setTimeout>; turns: string[]; notices: string[]; announcedApprovals: Set<string>;
  link?: { taskId: string; url: string; id: string };
}
type Emit = <K extends EventType>(type: K, payload: EventPayloads[K], scope?: {
  audience?: string; conversationId?: string; taskId?: string
}) => Envelope<K>;
type StartOptions = {
  audio: boolean; takeover?: boolean; cloud?: boolean; resume?: OpenCodeSessionRef; queuedPlayback?: boolean;
  stillRequested?: () => boolean;
};

const voiceRouteKey = (route: NonNullable<ReturnType<typeof projectRoute>>) =>
  JSON.stringify([route.adapter, route.directory, route.agent, route.model?.providerID, route.model?.id]);

export class Sessions {
  private byDevice = new Map<string, Active>();
  private conversations = new Map<string, Active>();
  private capturing = new Map<string, Active>();
  private responses = new Map<string, { active: Active; response: SpeechResponse }>();
  private outputs = new Map<string, { responseId: string; playbackId: string; controller: AbortController }>();
  private voiceInputs = new Map<string, Promise<void>>();

  constructor(
    private store: Store, private config: Config, readonly providers: Map<string, VoiceProvider>,
    private tasks: Tasks, private agents: ReadonlyMap<string, AgentAdapter>, private emit: Emit,
    private audio: (device: string, pcm: Int16Array, playbackId?: string) => void,
    private status: (device: string, code: string, message: string, profileId: string) => void,
    private openLink: (device: string, taskId: string, url: string, gesture: boolean) => void,
    private meter: <K extends 'transcript.partial' | 'speech.queued' | 'speech.removed' | 'speech.output.ended' | 'speech.input.resolved'>(
      device: string, type: K, payload: EventPayloads[K], conversationId?: string) => void
  ) {}

  forDevice(device: string) { return this.byDevice.get(device); }

  busyProfiles(device: string) {
    return [...this.conversations.values()].filter((active) => active.device !== device).map((active) => active.profileId);
  }

  private isActive(active: Active) { return this.conversations.get(active.id) === active; }

  private owned(device: string, id?: string) {
    const active = id ? this.conversations.get(id) : this.forDevice(device);
    return active?.device === device ? active : undefined;
  }

  async close(reason: string) {
    await Promise.all([...this.byDevice.keys()].map((device) => this.end(device, reason)));
  }

  private describeSession(instanceId: string, session: SessionInfo): OpenCodeSession {
    const conversationId = session.metadata?.fhoneConversation;
    const conversationProfile = typeof conversationId === 'string' && session.id === `ses_${conversationId.replaceAll('-', '')}`
      ? this.store.conversationProfile(conversationId) : undefined;
    return {
      instanceId, id: session.id, title: session.title, updatedAt: session.time.updated,
      profileId: this.store.sessionProfile(instanceId, session.id) ?? conversationProfile,
      agent: session.agent, model: session.model && { providerID: session.model.providerID, id: session.model.id }
    };
  }

  async listOpenCodeSessions(instanceId: string, cursor?: string): Promise<OpenCodeSessionPage | undefined> {
    const native = this.agents.get(instanceId);
    if (!(native instanceof OpenCodeAgent)) return;
    const page = await native.listSessions(cursor);
    return { sessions: page.data.map((session) => this.describeSession(instanceId, session)), next: page.cursor.next ?? undefined };
  }

  async openCodeHistory({ instanceId, id }: OpenCodeSessionRef): Promise<OpenCodeSessionHistory | undefined> {
    const native = this.agents.get(instanceId);
    if (!(native instanceof OpenCodeAgent)) return;
    const session = this.describeSession(instanceId, await native.getSession(id));
    return { session, lines: await native.sessionHistory(id, Boolean(session.profileId)) };
  }

  async start(device: string, profileId: string, { audio, takeover = false, cloud = false,
    resume: requestedSession, queuedPlayback: queueRequested = false, stillRequested }: StartOptions): Promise<Active | undefined> {
    if (stillRequested && !stillRequested()) return;
    const resume = takeover ? undefined : requestedSession;
    const existing = resume ? [...this.conversations.values()].find((active) => active.device === device &&
      active.nativeSession?.instanceId === resume.instanceId && active.nativeSession.id === resume.id) : this.forDevice(device);
    const sameNative = resume && existing?.nativeSession?.instanceId === resume.instanceId && existing.nativeSession.id === resume.id;
    let nativeSession = sameNative ? existing?.nativeSession : undefined;
    if (resume && !nativeSession) {
      const native = this.agents.get(resume.instanceId);
      if (!(native instanceof OpenCodeAgent)) throw new Error('Unknown OpenCode instance.');
      nativeSession = this.describeSession(resume.instanceId, await native.getSession(resume.id));
      if (stillRequested && !stillRequested()) return;
    }
    if (nativeSession?.profileId) profileId = nativeSession.profileId;
    const open = [...this.conversations.values()];
    const owner = open.find((active) => active.device !== device && active.profileId === profileId);
    if (takeover && !owner) throw new Error('This assistant’s conversation on the other device has already ended.');
    if (owner && !takeover) {
      this.status(device, 'session.busy', 'This assistant is in a conversation on another device.', profileId);
      return;
    }
    if (owner && this.config.voice.providers[owner.provider.id].type === 'modular') {
      if (!owner.nativeSession || !owner.voice) throw new Error('The other device is still opening its conversation. Try again when it is ready.');
      await this.transfer(owner, device, audio, queueRequested);
      return owner;
    }
    if (resume && open.some((active) => active.device !== device &&
      active.nativeSession?.instanceId === resume.instanceId && active.nativeSession.id === resume.id)) {
      throw new Error('This OpenCode session is still opening on another device.');
    }
    const profile = this.store.profile(profileId);
    if (!profile) throw new Error('Unknown profile');
    const adapter = this.providers.get(profile.voice.provider);
    if (!adapter) throw new Error('The profile references an unavailable provider');
    const capabilities = adapter.capabilities();
    if (capabilities.location === 'cloud' && !cloud) throw new Error('Select cloud explicitly before starting this profile');
    const direct = this.config.voice.providers[adapter.id].type === 'modular';
    const queuedPlayback = direct && queueRequested;
    const previous = queuedPlayback ? open.find((active) => active.device === device && active.profileId === profileId) : this.forDevice(device);
    const sameProfile = previous?.profileId === profileId && (!resume || (sameNative && previous === existing));
    if (sameProfile && previous.queuedPlayback === queuedPlayback && previous.audio === audio) {
      if (queuedPlayback && previous.voice) {
        this.byDevice.set(device, previous);
        this.refresh(previous);
        this.started(previous);
      }
      return previous;
    }
    if (sameProfile && audio && previous.voice?.setAudio) {
      await previous.voice.setAudio(audio);
      if (!this.isActive(previous) || (stillRequested && !stillRequested())) return;
      this.byDevice.set(device, previous);
      previous.audio = audio;
      previous.queuedPlayback = queuedPlayback;
      previous.voice.setQueuedPlayback?.(queuedPlayback);
      this.refresh(previous);
      this.started(previous);
      return previous;
    }
    const route = direct ? projectRoute(profile.delegation.defaultProject, this.config, profile.delegation) : undefined;
    const instanceId = nativeSession?.instanceId ?? route?.adapter;
    const native = instanceId ? this.agents.get(instanceId) : undefined;
    if (resume && (!direct || (!nativeSession?.profileId && route?.adapter !== resume.instanceId))) {
      throw new Error('Choose an assistant profile configured for this OpenCode instance.');
    }
    if (direct && !native?.openConversation) throw new Error('Select an OpenCode instance for this profile.');
    const id = crypto.randomUUID();
    const active: Active = {
      id, device, profileId, profile, nativeSession, approvals: [], working: false, provider: { ...capabilities, id: adapter.id, available: true }, audio,
      queuedPlayback, muted: queuedPlayback && this.forDevice(device)?.muted === true,
      speaking: false, listening: false, playback: false, playbackThrough: 0, lastActivityAt: performance.now(),
      routeKey: route && route.adapter === instanceId ? voiceRouteKey(route) : undefined,
      inputs: new Map(), turns: [], notices: [], announcedApprovals: new Set()
    };
    this.store.startConversation(id, device, profileId);
    this.conversations.set(id, active);
    this.byDevice.set(device, active);
    this.refresh(active);
    const currentProfile = () => {
      const saved = this.store.profile(profileId);
      return saved?.voice.provider === profile.voice.provider ? saved : profile;
    };
    try {
      if (owner) void this.finish(owner, 'takeover');
      for (const replaced of open.filter((item) => item.device === device && (!queuedPlayback || !item.queuedPlayback || item === previous))) {
        const finished = this.finish(replaced, 'replaced');
        if (resume && replaced.nativeSession?.instanceId === resume.instanceId && replaced.nativeSession.id === resume.id) await finished;
        else void finished;
      }
      if (!this.isActive(active)) return;
      if (instanceId && native?.openConversation) {
        const conversation = await native.openConversation({
          ...route, id, resumeId: resume?.id, persona: () => currentProfile().persona
        });
        if (!this.isActive(active)) { await conversation.close(); return; }
        active.conversation = conversation;
        if (this.store.linkSessionProfile(instanceId, conversation.id, profileId) !== profileId) {
          throw new Error('The session is already linked to another profile.');
        }
        active.nativeSession = {
          ...(nativeSession ?? { instanceId, id: conversation.id, updatedAt: Date.now(), agent: route?.agent, model: route?.model }),
          profileId
        };
      }
      const voice = await adapter.open({ profile, currentProfile, audio, conversation: active.conversation, queuedPlayback });
      if (!this.isActive(active)) { await voice.close(); return; }
      active.voice = voice;
      if (stillRequested && !stillRequested()) {
        await this.finish(active, 'voice input cancelled');
        return;
      }
      this.rememberVoiceSession(active);
      this.started(active, undefined, resume ? true : undefined);
      this.context(active);
      void this.consume(active);
      this.maybeAnnounce(active);
      return active;
    } catch {
      if (!this.isActive(active)) return;
      this.emit('provider.status', { deviceId: device, provider: adapter.id, available: false, message: direct ? 'Could not open the selected OpenCode conversation or audio provider.' : 'The voice provider could not open.' }, { audience: device, conversationId: id });
      await this.finish(active, 'provider unavailable');
    }
  }

  private async transfer(active: Active, device: string, audio: boolean, queuedPlayback: boolean) {
    if (active.transferring) throw new Error('The conversation is already moving to another device.');
    const previousDevice = active.device;
    if (active.audio !== audio) {
      active.transferring = true;
      try { await active.voice?.setAudio?.(audio); }
      finally { active.transferring = false; }
    }
    if (!this.isActive(active) || active.device !== previousDevice) throw new Error('The active conversation changed. Try again.');

    this.store.transferConversation(active.id, device);
    for (const replaced of this.conversations.values()) {
      if (replaced.device === device && (!queuedPlayback || !replaced.queuedPlayback || replaced.profileId === active.profileId)) {
        void this.finish(replaced, 'replaced');
      }
    }
    this.detach(active);
    active.voice?.resetInput?.(true);
    active.voice?.setQueuedPlayback?.(queuedPlayback);
    active.device = device;
    active.audio = audio;
    active.queuedPlayback = queuedPlayback;
    this.byDevice.set(device, active);
    active.muted = active.listening = active.playback = false;
    active.utteranceId = undefined;
    active.playbackThrough = 0;
    this.refresh(active);
    this.rememberVoiceSession(active);

    const scope = { audience: device, conversationId: active.id };
    this.emit('session.ended', { deviceId: previousDevice, profileId: active.profileId, reason: 'takeover' }, { audience: previousDevice, conversationId: active.id });
    this.started(active, true);
    if (active.working) this.emit('conversation.working', { working: true }, scope);
    if (active.speaking && audio) this.emit('assistant.speaking', { speaking: true }, scope);
    if (active.approvals.length) this.emit('conversation.approvals', { approvals: active.approvals }, scope);
  }

  private started(active: Active, handoff?: boolean, resumed?: boolean) {
    this.emit('session.started', {
      deviceId: active.device, provider: active.provider, audio: active.audio, nativeSessionId: active.conversation?.id,
      nativeSession: active.nativeSession, profileId: active.profileId, handoff, resumed, queuedPlayback: active.queuedPlayback
    }, { conversationId: active.id });
  }

  async answer(device: string, approvalId: string, reply: ApprovalReply, conversationId?: string) {
    const active = this.owned(device, conversationId);
    const approval = active?.approvals.find((item) => item.id === approvalId);
    if (!active?.conversation || !approval) throw new Error('The OpenCode request is no longer pending');
    await active.conversation.answer(approval, reply);
    if (this.isActive(active)) this.conversationApprovals(active, active.approvals.filter((item) => item.id !== approvalId));
  }

  private conversationApprovals(active: Active, approvals: Approval[]) {
    if (!approvals.length && !active.approvals.length) return;
    active.approvals = approvals;
    this.emit('conversation.approvals', { approvals }, { audience: active.device, conversationId: active.id });
  }

  async end(device: string, reason: string, conversationId?: string) {
    if (conversationId) {
      const active = this.owned(device, conversationId);
      if (active) await this.finish(active, reason);
      return;
    }
    await Promise.all([...this.conversations.values()].filter((active) => active.device === device).map((active) => this.finish(active, reason)));
  }
  private async finish(active: Active, reason: string) {
    if (!this.conversations.delete(active.id)) return;
    this.detach(active);
    clearTimeout(active.timer);
    this.store.endConversation(active.id);
    this.emit('session.ended', { deviceId: active.device, profileId: active.profileId, reason }, { conversationId: active.id });
    await active.voice?.close();
    if (active.conversation) {
      try { await active.conversation.close(); }
      catch { console.warn(`Unable to close OpenCode conversation ${active.conversation.id}`); }
    }
  }

  private detach(active: Active) {
    active.inputs.clear();
    if (this.capturing.get(active.device) === active) this.capturing.delete(active.device);
    if (this.forDevice(active.device) === active) {
      const fallback = [...this.conversations.values()].find((other) => other !== active && other.device === active.device);
      if (fallback) this.byDevice.set(active.device, fallback);
      else this.byDevice.delete(active.device);
    }
    for (const [id, entry] of this.responses) if (entry.active === active) this.removeSpeech(id);
  }
  private refresh(active: Active) {
    active.lastActivityAt = performance.now();
    this.scheduleIdleCheck(active, this.config.session.silenceTimeoutSeconds * 1000);
  }
  private scheduleIdleCheck(active: Active, delayMs: number) {
    clearTimeout(active.timer);
    active.timer = setTimeout(() => {
      if (!this.isActive(active)) return;
      // All queued conversations on this device share the microphone and speaker.
      const group = active.queuedPlayback ? [...this.conversations.values()].filter((other) =>
        other.device === active.device && other.queuedPlayback) : [active];
      const lastActivity = Math.max(...group.map((other) => other.lastActivityAt));
      const remaining = this.config.session.silenceTimeoutSeconds * 1000 - (performance.now() - lastActivity);
      if (remaining > 0) {
        this.scheduleIdleCheck(active, remaining);
      } else if (group.some((other) => other.working || other.playback || other.listening || other.inputs.size > 0) ||
        [...this.responses.values()].some((entry) => group.includes(entry.active))) {
        this.refresh(active);
      } else {
        for (const other of group) void this.finish(other, 'silence timeout');
      }
    }, Math.ceil(delayMs));
    active.timer.unref();
  }
  receive(device: string, pcm: Int16Array, conversationId?: string) {
    const previous = this.capturing.get(device);
    const active = previous?.listening ? previous : this.owned(device, conversationId);
    if (active?.audio && !active.muted) {
      if (active.queuedPlayback && previous !== active) {
        previous?.voice?.resetInput?.();
        this.capturing.set(device, active);
      }
      active.voice?.sendAudio(pcm, active.playback || active.speaking || this.outputs.has(device) || Date.now() < active.playbackThrough);
    }
  }
  playback(device: string, playing: boolean) {
    const active = this.forDevice(device);
    if (!active) return;
    active.playback = playing;
    if (playing) this.refresh(active);
    else this.maybeAnnounce(active);
  }

  playSpeech(device: string, responseId: string, playbackId: string) {
    const entry = this.responses.get(responseId);
    if (entry?.active.device !== device || this.outputs.has(device)) {
      this.meter(device, 'speech.output.ended', { playbackId });
      return;
    }
    const output = { responseId, playbackId, controller: new AbortController() };
    this.outputs.set(device, output);
    this.refresh(entry.active);
    let sentThrough = performance.now();
    const signal = output.controller.signal;
    void entry.response.play(signal, async (pcm) => {
      const ahead = sentThrough - performance.now() - 1200;
      if (ahead > 0) await delay(ahead, undefined, { signal });
      signal.throwIfAborted();
      this.audio(device, pcm, playbackId);
      sentThrough = Math.max(sentThrough, performance.now()) + 1000 * pcm.length / entry.active.provider.outputRate;
    }).catch((error: unknown) => {
      if (this.outputs.get(device) === output) this.status(device, 'speech.failed',
        error instanceof Error ? error.message : 'The reply could not be played.', entry.active.profileId);
    }).finally(() => {
      if (this.outputs.get(device) === output) this.meter(device, 'speech.output.ended', { playbackId });
    });
  }

  releaseSpeech(device: string, playbackId: string, retry: boolean) {
    const output = this.outputs.get(device);
    if (output?.playbackId !== playbackId) return;
    this.outputs.delete(device);
    output.controller.abort();
    if (!retry) {
      const active = this.responses.get(output.responseId)?.active;
      if (active) this.refresh(active);
      this.removeSpeech(output.responseId);
    }
  }

  private removeSpeech(responseId: string) {
    const entry = this.responses.get(responseId);
    if (!entry) return;
    this.responses.delete(responseId);
    const { device } = entry.active;
    const output = this.outputs.get(device);
    if (output?.responseId === responseId) this.releaseSpeech(device, output.playbackId, true);
    this.meter(device, 'speech.removed', { responseId });
  }
  interrupt(device: string) {
    this.forDevice(device)?.voice?.interrupt();
  }

  mute(device: string, muted: boolean) {
    for (const active of this.conversations.values()) {
      if (active.device !== device) continue;
      active.muted = muted;
      if (muted && active.inputs.size) {
        active.voice?.resetInput?.(true);
        active.listening = false;
        for (const utteranceId of active.inputs.keys()) {
          this.meter(device, 'speech.input.resolved', { utteranceId, accepted: false }, active.id);
        }
        active.inputs.clear();
        active.utteranceId = undefined;
      }
    }
  }

  private rememberVoiceSession(active: Active) {
    if (active.routeKey && active.nativeSession) {
      this.store.rememberVoiceSession(active.device, active.profileId, active.routeKey, active.nativeSession);
    }
  }

  private async spokenTarget(device: string, profileId: string, stillRequested: () => boolean) {
    const profile = this.store.profile(profileId);
    const provider = profile && this.providers.get(profile.voice.provider);
    const route = profile && projectRoute(profile.delegation.defaultProject, this.config, profile.delegation);
    if (!profile || !provider || !route || this.config.voice.providers[provider.id].type !== 'modular' ||
        provider.capabilities().location === 'cloud') {
      this.status(device, 'speech.address', 'This assistant needs a compatible speech setup. Choose it in the assistant selector.', profileId);
      return;
    }
    const existing = [...this.conversations.values()].find((item) => item.device === device && item.profileId === profileId);
    if (existing) {
      if (!existing.voice) {
        this.status(device, 'speech.address', 'This assistant is still connecting. Try again in a moment.', profileId);
        return;
      }
      this.byDevice.set(device, existing);
      this.refresh(existing);
      return existing;
    }
    let previous = this.store.voiceSession(device, profileId, voiceRouteKey(route));
    if (!previous) {
      const legacy = this.store.previousVoiceSession(device, profileId, route.adapter);
      const native = legacy && this.agents.get(legacy.instanceId);
      if (legacy && native instanceof OpenCodeAgent) {
        const original = await native.getSession(legacy.id);
        if (!original.time.archived && (!route.directory || original.location?.directory === route.directory)) previous = legacy;
      }
    }
    return this.start(device, profileId, { audio: true, resume: previous, queuedPlayback: true, stillRequested });
  }

  private routeSpeech(active: Active, utteranceId: string, transcript: string) {
    const { device } = active;
    const valid = () => this.isActive(active) && active.device === device && !active.muted && active.inputs.has(utteranceId);
    const previous = this.voiceInputs.get(device) ?? Promise.resolve();
    const task = previous.then(async () => {
      if (!valid()) return;
      let accepted = false;
      let targetConversationId: string | undefined;
      try {
        if (!transcript.trim()) return;
        const address = assistantAddress(transcript, this.store.profiles());
        if (address?.kind === 'ambiguous' || address?.kind === 'unknown') {
          this.status(device, 'speech.address', address.kind === 'ambiguous'
            ? 'Say one unique assistant name, or use the assistant selector.'
            : 'That assistant name was not found. Try its profile name.', active.profileId);
          return;
        }
        const carry = active.inputs.get(utteranceId);
        const target = address?.kind === 'addressed'
          ? address.id === active.profileId ? active : await this.spokenTarget(device, address.id, valid)
          : carry ? this.owned(device, carry) : active;
        if (!valid() || !target?.voice || !this.isActive(target) || target.device !== device || target.muted) return;
        if (target !== active) {
          targetConversationId = target.id;
          // A follow-up may have started before this utterance finished transcribing.
          if (address?.kind === 'addressed') {
            for (const next of active.inputs.keys()) if (next !== utteranceId) active.inputs.set(next, target.id);
          }
        }
        const text = address?.kind === 'addressed' ? address.text : transcript;
        if (text) {
          this.text(device, text, target.id);
          accepted = true;
          targetConversationId = target.id;
        }
      } catch {
        if (valid()) this.status(device, 'speech.address', 'Could not open that assistant’s conversation. Try again or choose a session from History.', active.profileId);
      } finally {
        if (active.device === device && active.inputs.delete(utteranceId)) {
          this.meter(device, 'speech.input.resolved', { utteranceId, accepted, targetConversationId }, active.id);
        }
      }
    }).finally(() => {
      if (this.voiceInputs.get(device) === task) this.voiceInputs.delete(device);
    });
    this.voiceInputs.set(device, task);
  }
  text(device: string, text: string, conversationId?: string) {
    const active = this.owned(device, conversationId);
    if (!active?.voice) throw new Error('Start a conversation first');
    this.refresh(active);
    this.context(active);
    if (active.conversation && (active.playback || Date.now() < active.playbackThrough)) active.voice.interrupt();
    active.voice.sendText(text);
  }

  resolveLinkConfirmation(device: string, id: string) {
    const active = this.forDevice(device);
    if (active?.link?.id !== id) return false;
    active.link = undefined;
    this.context(active);
    return true;
  }

  taskChanged(event: Envelope) {
    if (!event.type.startsWith('task.')) return;
    for (const active of this.byDevice.values()) {
      if (active.conversation) continue;
      if (active.profile.delegation.progressUpdates === 'meaningful' &&
          (event.type === 'task.cancelled' || event.type === 'task.failed')) {
        const outcome = event.type === 'task.cancelled' ? 'was cancelled' : 'failed';
        active.notices.push(`The task for ${event.payload.project} ${outcome}.`);
      }
      this.context(active);
      this.maybeAnnounce(active);
    }
  }
  private approvals() { return this.store.tasks(true).flatMap((task) => task.approvals); }
  private context(active: Active) {
    if (active.conversation) return;
    const ongoing = this.store.tasks(true).map(({ id, project, status, request, approvals }) =>
      ({ id, project, status, request: request.slice(0, 300), approvals: approvals.map((item) => item.text.slice(0, 300)) }));
    const recent = this.store.tasks().filter((task) => isTerminal(task.status)).slice(0, 8)
      .map(({ id, project, status, result }) => ({ id, project, status, result: result?.spoken }));
    active.voice?.inject?.({ summary: active.turns.join('\n'), tasks: `Task registry: ${JSON.stringify({ projects: Object.keys(this.config.projects), ongoing, recent, linkConfirmation: active.link })}` });
  }
  private maybeAnnounce(active: Active) {
    if (!this.isActive(active) || active.conversation || !active.voice || active.speaking || active.listening || active.playback) return;
    const approval = this.approvals().find((item) => !active.announcedApprovals.has(item.id));
    if (approval) {
      active.announcedApprovals.add(approval.id);
      active.voice.inject?.({ announcement: `A task needs your response. ${approval.text.replace(/\s+/g, ' ').slice(0, 180)}` });
      return;
    }
    const task = this.store.tasks().filter((item) => item.result && !item.announced).at(-1);
    if (!task) {
      const notice = active.notices.shift();
      if (notice) active.voice.inject?.({ announcement: notice });
      return;
    }
    this.store.saveTask({ ...task, announced: true });
    active.voice.inject?.({ announcement: task.result!.spoken });
  }

  private async consume(active: Active) {
    try {
      for await (const event of active.voice!.events) {
        if (!this.isActive(active)) return;
        this.handleEvent(active, event);
      }
      if (this.isActive(active)) await this.finish(active, 'provider disconnected');
    } catch {
      if (this.isActive(active)) await this.finish(active, 'provider disconnected');
    }
  }

  private handleEvent(active: Active, event: VoiceEvent) {
    const scope = { audience: active.device, conversationId: active.id };
    switch (event.type) {
      case 'speech.response': {
        if (!active.queuedPlayback || !active.audio) break;
        const waiting = [...this.responses.values()].filter((entry) => entry.active.device === active.device);
        if (waiting.length >= 24) break;
        const responseId = event.response.id;
        this.responses.set(responseId, { active, response: event.response });
        this.meter(active.device, 'speech.queued', { responseId, conversationId: active.id, profileId: active.profileId, rate: active.provider.outputRate });
        break;
      }
      case 'speech.input.transcribed':
        if (active.utteranceId === event.utteranceId) {
          active.listening = false;
          active.utteranceId = undefined;
        }
        this.routeSpeech(active, event.utteranceId, event.text);
        break;
      case 'audio':
        if (active.audio && !active.queuedPlayback) {
          this.refresh(active);
          active.playbackThrough = Math.max(Date.now() + 40, active.playbackThrough) + event.pcm.length * 1000 / active.provider.outputRate;
          this.audio(active.device, event.pcm);
        }
        break;
      case 'speech':
        active.listening = event.speaking;
        active.utteranceId = event.speaking ? event.utteranceId : undefined;
        if (event.speaking && event.utteranceId) active.inputs.set(event.utteranceId, undefined);
        this.refresh(active);
        this.emit(event.speaking ? 'speech.started' : 'speech.stopped', { speaker: 'user', utteranceId: event.utteranceId }, scope);
        break;
      case 'speaking':
        active.speaking = event.speaking;
        this.emit('assistant.speaking', { speaking: event.speaking }, scope);
        if (!event.speaking && !active.audio) this.maybeAnnounce(active);
        break;
      case 'conversation.approvals':
        this.conversationApprovals(active, event.approvals);
        break;
      case 'working':
        active.working = event.working;
        this.refresh(active);
        this.emit('conversation.working', { working: event.working }, scope);
        break;
      case 'interrupted':
        active.speaking = false;
        active.playbackThrough = Date.now() + 120;
        this.emit('assistant.interrupted', {}, scope);
        break;
      case 'status': {
        if (active.provider.available !== event.available || event.message) {
          active.provider.available = event.available;
          this.emit('provider.status', { deviceId: active.device, provider: active.provider.id, available: event.available, message: event.message }, scope);
        }
        if (event.available && !active.playback && !active.speaking) this.maybeAnnounce(active);
        break;
      }
      case 'transcript':
        this.refresh(active);
        if (event.final) {
          this.emit('transcript.final', { speaker: event.speaker, text: event.text }, scope);
          if (active.conversation) break;
          active.turns.push(`${event.speaker}: ${event.text.slice(0, 500)}`);
          if (active.turns.length > 16) active.turns.shift();
          this.store.saveSummary(active.id, active.turns.join('\n'));
          if (event.speaker === 'user' && !event.capturedDuringPlayback) this.maybeOfferLink(active, event.text);
          this.context(active);
          if (event.speaker === 'assistant' && !active.audio) this.maybeAnnounce(active);
        } else this.meter(active.device, 'transcript.partial', { speaker: event.speaker, text: event.text }, active.id);
        break;
      case 'tool':
        void this.tool(active, event).then(event.respond, (error: unknown) =>
          event.respond(error instanceof Error ? error.message : 'The task action failed.'));
        break;
    }
  }

  private maybeOfferLink(active: Active, text: string) {
    if (!/^open (?:the )?(?:(?:latest|last) )?(?:issue|link|result)[.!]?$/i.test(text.trim())) return;
    const task = this.store.tasks().find((item) => item.result?.links.length === 1);
    const url = task?.result?.links[0];
    if (!task || !url) return;
    const confirmation = this.emit('action.confirmation', { deviceId: active.device, taskId: task.id, url }, {
      audience: active.device, conversationId: active.id, taskId: task.id
    });
    active.link = { taskId: task.id, url, id: confirmation.id };
    active.voice?.inject?.({ announcement: 'Open the link from the latest task result?' });
  }

  private async tool(active: Active, event: Extract<VoiceEvent, { type: 'tool' }>) {
    if (!this.isActive(active)) return 'The conversation has ended.';
    const { name, args } = toolCallSchema.parse(event.call);
    if (name === 'delegate') {
      if (/^open (?:the )?(?:(?:latest|last) )?(?:issue|link|result)[.!]?$/i.test(event.text.trim())) {
        return 'Use the link confirmation or the task card.';
      }
      const task = this.tasks.create({ request: args.request, project: args.project ?? active.profile.delegation.defaultProject,
        requestKey: crypto.randomUUID(), conversationId: active.id, delegation: active.profile.delegation });
      return `Asked ${task.agent} in ${task.project} to: ${task.request}`;
    }
    if (name === 'answer') {
      const literal = event.text.trim().toLowerCase().replace(/[.!]+$/, '');
      if (literal !== args.decision || (event.origin === 'audio' && event.capturedDuringPlayback)) {
        return 'Approval is still pending. Use an unambiguous yes or no, or the on-screen controls.';
      }
      const approvals = this.approvals();
      if (approvals.length + Number(Boolean(active.link)) !== 1) return 'Choose the request using the on-screen controls.';
      if (active.link) {
        const link = active.link;
        active.link = undefined;
        if (literal === 'yes') this.openLink(active.device, link.taskId, link.url, false);
        this.context(active);
        return literal === 'yes' ? 'The link is ready.' : 'Link dismissed.';
      }
      const approval: Approval = approvals[0];
      await this.tasks.answer(approval.taskId, approval.id, args.decision);
      return 'Response delivered to the agent.';
    }
    const task = args.task
      ? this.store.task(args.task)
      : this.store.tasks(true).filter((item) => item.conversationId === active.id)
        .sort((left, right) => right.createdAt - left.createdAt)[0] ?? this.store.tasks(true)[0];
    if (!task) return 'There is no active task to change.';
    if (name === 'cancel') this.tasks.cancel(task.id);
    else this.tasks.amend(task.id, args.instruction);
    return `${name === 'cancel' ? 'Cancellation' : 'Correction'} sent for ${task.project}.`;
  }
}
