import type { SpeechResponse } from '../contracts';

// Retain text until playback finishes so a request canceled before its first
// sample can be retried without buffering or replaying raw audio.
export class SpokenResponse implements SpeechResponse {
  readonly id = crypto.randomUUID();
  private parts: string[] = [];
  private length = 0;
  private closed = false;
  private listeners = new Set<() => void>();

  constructor(private synthesize: (text: string, signal: AbortSignal, output: (pcm: Int16Array) => Promise<void>) => Promise<void>) {}

  append(text: string) {
    if (this.closed) return;
    this.parts.push(text);
    this.length += text.length;
    if (this.length >= 32_000) this.close();
    else this.notify();
  }

  close() { this.closed = true; this.notify(); }

  private notify() { for (const listener of this.listeners) listener(); }

  async play(signal: AbortSignal, output: (pcm: Int16Array) => Promise<void>) {
    for (let index = 0;;) {
      signal.throwIfAborted();
      if (index < this.parts.length) await this.synthesize(this.parts[index++], signal, output);
      else if (this.closed) return;
      else await new Promise<void>((resolve) => {
        const wake = () => {
          this.listeners.delete(wake);
          signal.removeEventListener('abort', wake);
          resolve();
        };
        this.listeners.add(wake);
        signal.addEventListener('abort', wake, { once: true });
      });
    }
  }
}
