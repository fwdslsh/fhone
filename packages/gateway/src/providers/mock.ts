import type { ToolCall } from '@assistant/protocol';
import { AsyncQueue, type ContextUpdate, type VoiceEvent, type VoiceProvider, type VoiceSessionConfig } from '../contracts';

export class MockProvider implements VoiceProvider {
  constructor(readonly id: string) {}
  capabilities() {
    return { duplex: false, toolCalls: true, voices: ['default'], inputRate: 16_000, outputRate: 24_000, location: 'lab' as const };
  }
  async open(config: VoiceSessionConfig) {
    const events = new AsyncQueue<VoiceEvent>();
    let closed = false;
    let hotFrames = 0;
    let silentFrames = 0;
    let audioUtterance = false;
    let playback = false;
    const speak = (text: string) => {
      if (closed) return;
      events.push({ type: 'transcript', speaker: 'assistant', text, final: true });
      if (!config.audio) return;
      events.push({ type: 'speaking', speaking: true });
      events.push({ type: 'audio', pcm: Int16Array.from({ length: 2880 }, (_, index) =>
        Math.round(Math.sin(index * Math.PI * 2 * 330 / 24_000) * 1350 * Math.sin(index / 2880 * Math.PI))) });
      events.push({ type: 'speaking', speaking: false });
    };
    const submit = (text: string, origin: 'text' | 'audio', capturedDuringPlayback: boolean) => {
      events.push({ type: 'transcript', speaker: 'user', text, final: true, capturedDuringPlayback });
      const command = text.match(/^\/(delegate|amend|cancel)\b\s*(.*)$/i);
      const args = command?.[2] ?? '';
      let call: ToolCall | undefined;
      if (command?.[1] === 'delegate' && args) call = { name: 'delegate', args: { request: args } };
      if (command?.[1] === 'amend' && args) call = { name: 'amend', args: { instruction: args } };
      if (command?.[1] === 'cancel') call = { name: 'cancel', args: {} };
      if (/^(yes|no)[.!]?$/i.test(text)) call = { name: 'answer', args: { decision: /^yes/i.test(text) ? 'yes' : 'no' } };
      if (call) events.push({ type: 'tool', call, text, origin, capturedDuringPlayback, respond: speak });
      else speak(`You said: ${text}`);
    };
    return {
      events,
      sendText: (text: string) => submit(text, 'text', false),
      sendAudio: (frame: Int16Array, playbackActive = false) => {
        const hot = frame.some((sample) => Math.abs(sample) > 2500);
        if (hot) { hotFrames++; silentFrames = 0; }
        else { silentFrames++; hotFrames = 0; }
        if (audioUtterance || hot) playback ||= playbackActive;
        if (!audioUtterance && hotFrames >= 3) {
          audioUtterance = true;
          events.push({ type: 'interrupted' });
          events.push({ type: 'speech', speaking: true });
        }
        if (audioUtterance && silentFrames >= 5) {
          audioUtterance = false;
          events.push({ type: 'speech', speaking: false });
          submit('/delegate Read an issue using the scripted microphone fixture', 'audio', playback);
          playback = false;
        } else if (!audioUtterance && silentFrames >= 5) playback = false;
      },
      inject: (update: ContextUpdate) => { if (update.announcement) speak(update.announcement); },
      interrupt: () => events.push({ type: 'interrupted' }),
      close: async () => { closed = true; events.close(); }
    };
  }
}
