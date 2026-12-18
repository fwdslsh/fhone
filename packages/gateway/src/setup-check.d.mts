import type { Endpoint, OpenCodeConfig } from './config';

export function setupCatalog(input: {
  target: 'stt' | 'tts' | 'voices';
  endpoint: Omit<Endpoint, 'model'> & { model?: string };
}): Promise<{ choices: string[]; recommended?: string; issue?: string }>;

export function setupPreview(input: {
  stt: Endpoint;
  tts: Endpoint;
  voice: string;
  opencode?: OpenCodeConfig;
}, signal?: AbortSignal): Promise<{
  audio?: string;
  transcript?: string;
  openCodeIssue?: string;
  speechIssue?: string;
  transcriptionIssue?: string;
}>;
