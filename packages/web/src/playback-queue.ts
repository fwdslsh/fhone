import type { CommandInput, EventPayloads } from '@assistant/protocol';

type Offer = EventPayloads['speech.queued'];
type Entry = Offer & { order: number };
const replyWindow = 1000;
const followUpWindow = 3000;
const onsetHold = 260;
const clock = {
  now: () => performance.now(),
  after(ms: number, callback: () => void) {
    const timer = setTimeout(callback, Math.ceil(ms));
    return () => clearTimeout(timer);
  }
};

export class PlaybackQueue {
  private pending: Entry[] = [];
  private order = 0;
  private output?: { entry: Entry; id: string; started: boolean; drained: boolean; ended: boolean };
  private cancelTimer?: () => void;
  private lastSpeaker?: string;
  private waitUntil = 0;
  private candidateUntil = 0;
  private inputs = new Map<string, string>();
  private recording?: string;
  private target?: string;
  private priority?: { conversationId: string; until: number; after: number };

  constructor(private hooks: {
    send(command: CommandInput): boolean;
    play(pcm: Int16Array, rate: number): void;
    stop(): void;
    changed(target: string | undefined, waiting: number): void;
    started(conversationId: string): void;
  }, private time = clock) {}
  get active() { return this.output?.started === true; }
  get listening() { return Boolean(this.recording); }

  focus(conversationId?: string) {
    this.target = conversationId;
    this.report();
  }

  inputFrame(pcm: Int16Array) {
    // Hold the handoff as soon as the local mic has a plausible onset. The
    // gateway detector still decides which audio becomes an utterance.
    if (!this.output?.started && !this.inputs.size && this.target && this.hasVoiceEnergy(pcm)) {
      this.candidateUntil = this.time.now() + onsetHold;
      if (this.output) this.release(true);
    }
    return this.recording ? this.inputs.get(this.recording) : this.target;
  }

  private hasVoiceEnergy(pcm: Int16Array) {
    let energy = 0;
    for (const sample of pcm) energy += sample * sample;
    return energy > pcm.length * 650 ** 2;
  }

  speechStarted(conversationId: string, utteranceId: string) {
    this.inputs.set(utteranceId, conversationId);
    this.recording = utteranceId;
    this.priority = undefined;
    if (this.output) this.release(!this.output.started);
    this.report();
    this.pump();
  }

  speechStopped(utteranceId: string) {
    if (this.recording === utteranceId) this.recording = undefined;
    this.report();
  }

  inputResolved(utteranceId: string, accepted: boolean, target?: string) {
    const conversationId = this.inputs.get(utteranceId);
    if (!conversationId) return;
    this.inputs.delete(utteranceId);
    if (this.recording === utteranceId) this.recording = undefined;
    if (target) this.target = target;
    if (accepted) this.priority = { conversationId: target ?? conversationId, until: this.time.now() + followUpWindow, after: this.order };
    else if (target) this.candidateUntil = Math.max(this.candidateUntil, this.time.now() + replyWindow);
    this.report();
    this.pump();
  }

  add(offer: Offer) {
    if (this.pending.some((item) => item.responseId === offer.responseId)) return;
    this.pending.push({ ...offer, order: ++this.order });
    this.report();
    this.pump();
  }

  remove(id: string) {
    if (this.output?.entry.responseId === id) this.release(false, false);
    this.pending = this.pending.filter((item) => item.responseId !== id);
    this.report();
    this.pump();
  }

  removeConversation(id: string) {
    for (const [utterance, conversation] of this.inputs) {
      if (conversation !== id) continue;
      this.inputs.delete(utterance);
      if (this.recording === utterance) this.recording = undefined;
    }
    if (this.target === id) this.target = undefined;
    if (this.priority?.conversationId === id) this.priority = undefined;
    this.pending = this.pending.filter((item) => item.conversationId !== id || item === this.output?.entry);
    if (this.output?.entry.conversationId === id) this.release(false);
    this.report();
    this.pump();
  }

  audio(id: string, pcm: Int16Array) {
    const output = this.output;
    if (!output || output.id !== id) return;
    if (!output.started && (this.inputs.size || this.candidateUntil > this.time.now())) {
      this.release(true);
      return;
    }
    if (!output.started) {
      output.started = true;
      this.focus(output.entry.conversationId);
      this.hooks.started(output.entry.conversationId);
    }
    output.drained = false;
    this.hooks.play(pcm, output.entry.rate);
  }

  drained() {
    if (!this.output) return;
    this.output.drained = true;
    if (this.output.ended) this.release(false);
  }

  ended(id: string) {
    if (this.output?.id !== id) return;
    this.output.ended = true;
    if (this.output.drained) this.release(false);
  }

  interrupt() { if (this.output) this.release(false); }

  reset() {
    this.cancelTimer?.();
    this.output = this.recording = this.target = this.lastSpeaker = this.priority = undefined;
    this.inputs.clear();
    this.pending = [];
    this.waitUntil = this.candidateUntil = 0;
    this.report();
  }

  private release(retry: boolean, send = true) {
    const output = this.output;
    if (!output) return;
    this.output = undefined;
    if (output.started) {
      this.lastSpeaker = output.entry.conversationId;
      this.waitUntil = this.time.now() + replyWindow;
      if (!output.drained) this.hooks.stop();
    }
    if (send) this.hooks.send({ type: 'speech.release', playbackId: output.id, retry });
    if (!retry) this.pending = this.pending.filter((item) => item !== output.entry);
    this.report();
    this.pump();
  }

  private report() {
    const conversation = this.recording ? this.inputs.get(this.recording) : this.target;
    this.hooks.changed(conversation, this.pending.length - (this.output ? 1 : 0));
  }

  private pump() {
    this.cancelTimer?.();
    if (this.output || this.inputs.size || !this.pending.length) return;
    const now = this.time.now();
    if (this.priority && this.priority.until <= now) this.priority = undefined;
    const preferred = this.priority && this.pending.find((entry) =>
      entry.conversationId === this.priority?.conversationId && entry.order > this.priority.after);
    const next = preferred ?? this.pending[0];
    const deadline = Math.max(this.candidateUntil, next.conversationId === this.lastSpeaker ? 0 : this.waitUntil,
      this.priority && !preferred ? this.priority.until : 0);
    if (deadline > now) {
      this.cancelTimer = this.time.after(deadline - now, () => this.pump());
      return;
    }
    const id = crypto.randomUUID();
    if (!this.hooks.send({ type: 'speech.play', responseId: next.responseId, playbackId: id })) return;
    this.priority = undefined;
    this.output = { entry: next, id, started: false, drained: true, ended: false };
    this.report();
  }
}
