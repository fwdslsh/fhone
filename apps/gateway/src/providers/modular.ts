import type { Endpoint, ModularConfig } from '../config';
import { AgentRejected, AsyncQueue, type VoiceEvent, type VoiceProvider, type VoiceSession, type VoiceSessionConfig } from '../contracts';
import { openVad, sampleRate, samplesPerFrame, waveFile } from './audio';
import { providerRequest } from './http';

const outputRate = 24_000;
const frameMs = samplesPerFrame * 1000 / sampleRate;
type Packet = { pcm: Int16Array; playback: boolean };

function speechText(text: string) {
  return text.replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+|[*#\x60]/g, '').trimStart();
}

function speechBoundary(text: string, flush: boolean, first: boolean) {
  const sentence = /[.!?](?=\s)|[。！？]|\n\s*\n/.exec(text);
  const limit = first ? 60 : 1600;
  if (sentence && sentence.index < limit) return sentence.index + sentence[0].length;
  if (text.length > limit) {
    const space = text.lastIndexOf(' ', limit);
    if (space > 0) return space;
    if (limit > 60) return limit;
  }
  return flush ? text.length : 0;
}

export class ModularProvider implements VoiceProvider {
  constructor(readonly id: string, private config: ModularConfig) {}
  capabilities() {
    return { duplex: false, toolCalls: false, voices: this.config.voices, inputRate: sampleRate, outputRate, location: 'lab' as const };
  }
  async open(config: VoiceSessionConfig) {
    if (!config.conversation) throw new Error('Select an OpenCode instance for this profile.');
    const models = config.profile.voice.models;
    const effective = {
      ...this.config,
      endSilenceMs: models?.endSilenceMs ?? this.config.endSilenceMs,
      minSpeechMs: models?.minSpeechMs ?? this.config.minSpeechMs
    };
    return new ModularSession(effective, config, config.audio ? await openVad() : undefined);
  }
}

export class ModularSession implements VoiceSession {
  events = new AsyncQueue<VoiceEvent>();
  private controller?: AbortController;
  private closed = false;
  private speaking = false;
  private packets: Packet[] = [];
  private pending = new Int16Array(0);
  private pendingPlayback = false;
  private processing = false;
  private inputGeneration = 0;
  private voiced = 0;
  private silence = 0;
  private utterance: Packet[] = [];
  private userSpeaking = false;
  private preRoll: Packet[] = [];

  constructor(
    private config: ModularConfig, private session: VoiceSessionConfig,
    private detect?: Awaited<ReturnType<typeof openVad>>
  ) {}

  async setAudio(enabled: boolean) {
    if (enabled) this.detect ??= await openVad();
    this.session.audio = enabled;
  }

  resetInput() {
    this.inputGeneration++;
    this.packets = [];
    this.pending = new Int16Array(0);
    this.pendingPlayback = false;
    this.preRoll = this.utterance = [];
    this.voiced = this.silence = 0;
    this.userSpeaking = false;
  }

  sendAudio(pcm: Int16Array, playback = false) {
    if (!this.detect || this.closed) return;
    const combined = new Int16Array(this.pending.length + pcm.length);
    combined.set(this.pending);
    combined.set(pcm, this.pending.length);
    let offset = 0;
    while (offset + samplesPerFrame <= combined.length) {
      if (this.packets.length >= 150) this.packets.shift();
      this.packets.push({ pcm: combined.slice(offset, offset + samplesPerFrame), playback: playback || (offset === 0 && this.pendingPlayback) });
      offset += samplesPerFrame;
    }
    this.pending = combined.slice(offset);
    this.pendingPlayback = playback || (!offset && this.pendingPlayback);
    if (!this.processing) void this.processAudio();
  }

  private async processAudio() {
    this.processing = true;
    try {
      while (!this.closed && this.packets.length) {
        const packet = this.packets.shift()!;
        const generation = this.inputGeneration;
        const speech = await this.detect!(packet.pcm) >= (this.userSpeaking ? 0.35 : 0.55);
        if (this.closed) return;
        if (generation !== this.inputGeneration) continue;
        if (!this.userSpeaking) {
          this.preRoll.push(packet);
          if (this.preRoll.length > Math.ceil(this.config.minSpeechMs / frameMs) + 12) this.preRoll.shift();
          this.voiced = speech ? this.voiced + frameMs : Math.max(0, this.voiced - 2 * frameMs);
          if (this.voiced < this.config.minSpeechMs) continue;
          this.userSpeaking = true;
          this.utterance = this.preRoll;
          this.preRoll = [];
          this.stopTurn(this.utterance.some((frame) => frame.playback));
          this.events.push({ type: 'speech', speaking: true });
          continue;
        }
        this.utterance.push(packet);
        this.silence = speech ? 0 : this.silence + frameMs;
        if (this.silence < this.config.endSilenceMs && this.utterance.length * frameMs < 25_000) continue;
        const utterance = this.utterance.slice(0, Math.max(1, this.utterance.length - Math.floor(this.silence / frameMs) + 2));
        this.utterance = [];
        this.voiced = this.silence = 0;
        this.userSpeaking = false;
        this.events.push({ type: 'speech', speaking: false });
        this.turn({ utterance });
      }
    } catch {
      this.events.push({ type: 'status', available: false, message: 'Local speech detection failed.' });
    } finally { this.processing = false; }
  }

  sendText(text: string) { this.turn({ text }); }

  interrupt() { this.stopTurn(true); }

  private stopTurn(force = false) {
    const notify = force || Boolean(this.controller || this.speaking);
    this.controller?.abort();
    this.controller = undefined;
    if (notify) {
      this.events.push({ type: 'interrupted' });
      this.events.push({ type: 'working', working: false });
      this.events.push({ type: 'conversation.approvals', approvals: [] });
    }
    this.speakState(false);
  }
  async close() {
    this.closed = true;
    this.stopTurn();
    this.packets = [];
    this.events.close();
  }

  private turn(input: { text: string } | { utterance: Packet[] }) {
    this.stopTurn();
    if (this.closed) return;
    const controller = new AbortController();
    this.controller = controller;
    this.events.push({ type: 'working', working: true });
    void this.respond(input, controller.signal).then(() => {
      if (!controller.signal.aborted) this.events.push({ type: 'status', available: true });
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) {
        this.stopTurn();
        this.events.push({
          type: 'status', available: error instanceof AgentRejected,
          message: error instanceof Error ? error.message : 'Speech provider unavailable'
        });
      }
    }).finally(() => {
      if (this.controller !== controller) return;
      this.controller = undefined;
      this.speakState(false);
      this.events.push({ type: 'working', working: false });
    });
  }

  private speakState(speaking: boolean) {
    if (this.speaking === speaking) return;
    this.speaking = speaking;
    this.events.push({ type: 'speaking', speaking });
  }

  private async respond(input: { text: string } | { utterance: Packet[] }, signal: AbortSignal) {
    const { voice, models } = (this.session.currentProfile?.() ?? this.session.profile).voice;
    const stt = { ...this.config.stt, model: models?.transcriptionModel ?? this.config.stt.model };
    const tts = { ...this.config.tts, model: models?.speechModel ?? this.config.tts.model };
    const voicesByModel = this.config.voicesByModel;
    const modelVoices = voicesByModel && Object.hasOwn(voicesByModel, tts.model) ? voicesByModel[tts.model] : this.config.voices;
    const speaker = voice === 'default' ? modelVoices[0] : voice;
    const text = 'utterance' in input ? await this.transcribe(input.utterance, stt, signal) : input.text;
    signal.throwIfAborted();
    if (!text) return;
    this.events.push({ type: 'transcript', speaker: 'user', text, final: true });

    let queued = '';
    let playback = Promise.resolve();
    const queueSpeech = (part: string) => {
      if (!this.session.audio || signal.aborted) return;
      playback = playback.then(async () => {
        try { if (this.session.audio) await this.speak(part, tts, speaker, signal); }
        finally { if (!signal.aborted) this.speakState(false); }
      });
      void playback.catch(() => undefined);
    };
    const readAloud = (text: string, flush: boolean) => {
      if (!this.session.audio || signal.aborted) return;
      const speakable = speechText(text);
      // The final transcript can repair a dropped delta. Never replay the part already queued.
      if (!speakable.startsWith(queued)) return;
      let pending = speakable.slice(queued.length);
      for (let length = speechBoundary(pending, flush, !queued); length; length = speechBoundary(pending, flush, !queued)) {
        const part = pending.slice(0, length);
        queued += part;
        pending = pending.slice(length);
        queueSpeech(part);
      }
    };
    const reply = await this.session.conversation!.reply(text, signal, {
      approvals: (approvals) => this.events.push({ type: 'conversation.approvals', approvals }),
      workStarted: () => {
        if (signal.aborted) return;
        const acknowledgment = 'I’m on it.';
        this.events.push({ type: 'transcript', speaker: 'assistant', text: acknowledgment, final: true });
        queueSpeech(acknowledgment);
      },
      text: (text, endOfPart) => {
        this.events.push({ type: 'transcript', speaker: 'assistant', text, final: false });
        readAloud(text, endOfPart);
      }
    });
    signal.throwIfAborted();
    if (reply) {
      this.events.push({ type: 'transcript', speaker: 'assistant', text: reply, final: true });
      readAloud(reply, true);
    }
    await playback;
  }

  private async transcribe(utterance: Packet[], stt: Endpoint, signal: AbortSignal) {
    const samples = new Int16Array(utterance.length * samplesPerFrame);
    utterance.forEach((packet, index) => samples.set(packet.pcm, index * samplesPerFrame));
    const body = new FormData();
    body.set('file', new File([waveFile(samples, sampleRate)], 'utterance.wav', { type: 'audio/wav' }));
    body.set('model', stt.model);
    const response = await providerRequest(stt, 'audio/transcriptions', body, signal);
    const result = await response.json() as { text?: unknown };
    return typeof result.text === 'string' ? result.text.trim() : '';
  }

  private async speak(text: string, tts: Endpoint, voice: string, signal: AbortSignal) {
    if (!this.session.audio || !text.trim()) return;
    signal.throwIfAborted();
    const utterance = text.trim();
    const response = await providerRequest(tts, 'audio/speech', {
      model: tts.model, input: utterance, voice, response_format: 'pcm'
    }, signal);
    let remainder: number | undefined;
    for await (const bytes of response.body!) {
      signal.throwIfAborted();
      const view = new Uint8Array(bytes.length + (remainder === undefined ? 0 : 1));
      if (remainder === undefined) view.set(bytes);
      else { view[0] = remainder; view.set(bytes, 1); }
      remainder = view.length % 2 ? view[view.length - 1] : undefined;
      const data = new DataView(view.buffer);
      this.speakState(true);
      for (let start = 0; start < Math.floor(view.length / 2); start += 2048) {
        const count = Math.min(2048, Math.floor(view.length / 2) - start);
        this.events.push({ type: 'audio', pcm: Int16Array.from({ length: count }, (_, index) => data.getInt16((start + index) * 2, true)) });
      }
    }
  }
}
