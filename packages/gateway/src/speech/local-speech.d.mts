import type { SpeechProviderInput } from '@assistant/protocol';

type Connection = Pick<SpeechProviderInput, 'tts' | 'voice'> & Partial<Pick<SpeechProviderInput, 'stt'>>;
export function hasSpeechRuntime(): boolean;
export const localVoices: { id: string; label: string }[];
export class LocalSpeech {
  constructor(directory: string);
  prepare(progress?: (message: string) => void, download?: boolean, signal?: AbortSignal): Promise<Connection>;
  restore(): Promise<Connection | undefined>;
  activate(): Promise<void>;
  warmup(): Promise<void>;
  close(): void;
}
