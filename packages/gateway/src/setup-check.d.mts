import type { Endpoint, OpenCodeConfig } from './config';
import type { AgentModel } from '@assistant/protocol';

export function setupCatalog(input: {
  target: 'stt' | 'tts' | 'voices';
  endpoint: Omit<Endpoint, 'model'> & { model?: string };
}): Promise<{ choices: string[]; recommended?: string; allowCustomVoices?: boolean; voiceLabels?: Record<string, string>; issue?: string }>;

export function setupVoicePreview(input: { tts: Endpoint; voice: string }, signal?: AbortSignal): Promise<{ audio?: string; issue?: string }>;

export function setupPreview(input: {
  stt: Endpoint;
  tts: Endpoint;
  voice: string;
  opencode?: OpenCodeConfig;
  model?: AgentModel;
  utterance?: string;
}, signal?: AbortSignal): Promise<{
  audio?: string;
  transcript?: string;
  reply?: string;
  openCodeIssue?: string;
  speechIssue?: string;
  transcriptionIssue?: string;
}>;
