import { z } from 'zod';

export type PairingCode = { code: string; expires: number; url?: string };
export const pairingCodePattern = /^[0-9a-f]{10}$/i;

export function pairingLink(base: string, code: string) {
  const url = new URL(base);
  url.hash = new URLSearchParams({ pair: code }).toString();
  return url.href;
}

export const id = z.string().min(1).max(256);
export const text = z.string().trim().min(1).max(12_000);
const alias = z.string().trim().min(1).max(120).regex(/^[a-zA-Z0-9_./:@-]+$/);
export const modularSettingsSchema = z.strictObject({
  chatModel: alias.optional(),
  transcriptionModel: alias.optional(),
  speechModel: alias.optional(),
  endSilenceMs: z.int().min(200).max(3000).optional(),
  minSpeechMs: z.int().min(64).max(1000).optional()
});
export type ModularSettings = z.infer<typeof modularSettingsSchema>;
export const agentModelSchema = z.strictObject({ providerID: id, id });
export type AgentModel = z.infer<typeof agentModelSchema>;
const color = z.string().regex(/^#[0-9a-f]{6}$/i);
export const profileSchema = z.strictObject({
  schemaVersion: z.literal(1),
  name: z.string().trim().min(1).max(80),
  spokenName: z.string().trim().min(1).max(240).optional(),
  persona: z.strictObject({ style: z.string().max(2000), language: z.string().max(40) }),
  voice: z.strictObject({ provider: id, voice: alias, models: modularSettingsSchema.optional() }),
  appearance: z.strictObject({
    visualization: z.enum(['dual-waveform', 'minimal', 'portrait']),
    inputColor: color, outputColor: color
  }),
  delegation: z.strictObject({
    defaultProject: id, progressUpdates: z.enum(['meaningful', 'results']), agents: z.record(id, id).optional(), models: z.record(id, agentModelSchema).optional(),
    instanceId: id.optional(), directory: z.string().trim().startsWith('/').max(500).optional()
  })
});
export type Profile = z.infer<typeof profileSchema>;
export interface VoiceCapabilities {
  duplex: boolean; toolCalls: boolean; voices: string[]; inputRate: number; outputRate: number;
  maxContextSeconds?: number; location: 'lab' | 'cloud';
}
export interface ProviderInfo extends VoiceCapabilities {
  id: string; name?: string; available: boolean; defaults?: ModularSettings; builtIn?: boolean;
}
export type BuiltInSpeechStatus =
  | { state: 'idle' | 'preparing' | 'failed'; message?: string }
  | { state: 'ready'; provider: ProviderInfo };
const serviceUrl = z.url().max(600).refine((value) => {
  const url = new URL(value);
  return /^https?:$/.test(url.protocol) && !url.username && !url.password && !url.search && !url.hash;
}, 'Enter an HTTP or HTTPS base URL without credentials, query, or fragment');
const speechEndpoint = z.strictObject({
  url: serviceUrl, model: alias, token: z.string().trim().min(1).max(4000).optional()
});
export const speechProviderSchema = z.strictObject({
  name: z.string().trim().min(1).max(80),
  stt: speechEndpoint, tts: speechEndpoint, voice: alias
});
export type SpeechProviderInput = z.infer<typeof speechProviderSchema>;
export interface OpenCodeInstance { id: string; name: string; url: string }
const openCodeSessionRefSchema = z.object({
  instanceId: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/),
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/)
});
export type OpenCodeSessionRef = z.infer<typeof openCodeSessionRefSchema>;
export interface OpenCodeSession extends OpenCodeSessionRef {
  title?: string; updatedAt: number; profileId?: string; agent?: string; model?: AgentModel;
}
export interface OpenCodeSessionPage { sessions: OpenCodeSession[]; next?: string }
export interface OpenCodeSessionHistory {
  session: OpenCodeSession;
  lines: { id: string; speaker: 'assistant' | 'user'; text: string }[];
}
export const openCodeInstanceSchema = z.strictObject({
  name: z.string().trim().min(1).max(80),
  url: serviceUrl,
  auth: z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('none') }),
    z.strictObject({ type: z.literal('basic'), username: z.string().trim().min(1).max(100), password: z.string().min(1).max(500) }),
    z.strictObject({ type: z.literal('bearer'), token: z.string().trim().min(1).max(2000) })
  ])
});
export type OpenCodeInstanceInput = z.infer<typeof openCodeInstanceSchema>;
export interface ProjectAgents {
  project: string; defaultAgent?: string; defaultModel?: AgentModel; adapter: string; type: 'guardian' | 'mock' | 'opencode';
  agents: { id: string; name: string; model?: string }[]; available: boolean; instanceId: string; directory?: string;
  models: (AgentModel & { name: string })[];
}
export interface SpeechCatalog {
  transcription: string[]; speech: string[]; voices: Record<string, string[]>; allowCustomVoices?: boolean;
  voiceLabels?: Record<string, string>;
}
export const replySchema = z.union([
  z.enum(['yes', 'no', 'always']),
  z.record(id, z.union([z.string(), z.boolean(), z.array(z.string())]))
]);
export type ApprovalReply = z.infer<typeof replySchema>;
export interface ApprovalField {
  key: string; label: string; description?: string; kind: 'text' | 'select' | 'multiselect' | 'boolean';
  options?: { value: string; label: string; description?: string }[]; required?: boolean;
}
export interface Approval {
  id: string; taskId: string; text: string; fields?: ApprovalField[]; decisions?: ('yes' | 'no' | 'always')[];
}
export interface Result { spoken: string; detail: string; links: string[] }
export type TaskStatus = 'starting' | 'running' | 'awaiting' | 'completed' | 'failed' | 'cancelled';
export interface Task {
  id: string; conversationId?: string; project: string; agent: string; model?: AgentModel; request: string;
  status: TaskStatus; progress?: string; correction?: string; result?: Result; approvals: Approval[];
  createdAt: number; updatedAt: number;
}
export const isTerminal = (status: TaskStatus) => ['completed', 'failed', 'cancelled'].includes(status);
export const toolSchemas = {
  delegate: z.strictObject({ request: text, project: id.optional() }),
  amend: z.strictObject({ instruction: text, task: id.optional() }),
  cancel: z.strictObject({ task: id.optional() }),
  answer: z.strictObject({ decision: z.enum(['yes', 'no']) })
};
export const toolCallSchema = z.discriminatedUnion('name', [
  z.object({ name: z.literal('delegate'), args: toolSchemas.delegate }),
  z.object({ name: z.literal('amend'), args: toolSchemas.amend }),
  z.object({ name: z.literal('cancel'), args: toolSchemas.cancel }),
  z.object({ name: z.literal('answer'), args: toolSchemas.answer })
]);
export type ToolCall = z.infer<typeof toolCallSchema>;
const base = { v: z.literal(1) };
export const commandSchema = z.discriminatedUnion('type', [
  z.object({ ...base, type: z.literal('hello'), token: z.string().min(32).max(120), lastSeq: z.int().nonnegative(), instanceId: id.optional() }),
  z.object({ ...base, type: z.literal('session.start'), audio: z.boolean().default(false), takeover: z.boolean().optional(), profileId: id.optional(), cloud: z.boolean().optional(), resume: openCodeSessionRefSchema.optional(), queuedPlayback: z.boolean().optional() }),
  z.object({ ...base, type: z.literal('session.end'), conversationId: z.uuid().optional() }),
  z.object({ ...base, type: z.literal('input.text'), text, conversationId: z.uuid().optional() }),
  z.object({ ...base, type: z.literal('input.mute'), muted: z.boolean() }),
  z.object({ ...base, type: z.literal('input.interrupt') }),
  z.object({ ...base, type: z.literal('task.delegate'), ...toolSchemas.delegate.shape, requestId: id, profileId: id.optional() }),
  z.object({ ...base, type: z.literal('task.amend'), taskId: id, instruction: text }),
  z.object({ ...base, type: z.literal('task.cancel'), taskId: id }),
  z.object({ ...base, type: z.literal('conversation.approval.answer'), approvalId: id, reply: replySchema, conversationId: z.uuid().optional() }),
  z.object({ ...base, type: z.literal('approval.answer'), taskId: id, approvalId: id, reply: replySchema }),
  z.object({ ...base, type: z.literal('action.open'), taskId: id, url: z.url().max(2048), deviceId: id.optional() }),
  z.object({ ...base, type: z.literal('action.result'), actionId: id, outcome: z.enum(['opened', 'blocked', 'dismissed']) }),
  z.object({ ...base, type: z.literal('audio.playback'), playing: z.boolean() }),
  z.object({ ...base, type: z.literal('speech.play'), responseId: z.uuid(), playbackId: z.uuid() }),
  z.object({ ...base, type: z.literal('speech.release'), playbackId: z.uuid(), retry: z.boolean().optional() })
]);
export type Command = z.infer<typeof commandSchema>;
export type CommandInput = Command extends infer C ? C extends Command ? Omit<C, 'v'> : never : never;
export interface EventPayloads {
  'hello.accepted': { deviceId: string; activeElsewhere: boolean; busyProfiles?: string[]; highWater: number; instanceId: string };
  'replay.ready': { activeElsewhere: boolean; busyProfiles?: string[] };
  'session.started': { deviceId: string; provider: ProviderInfo; audio: boolean; nativeSessionId?: string; nativeSession?: OpenCodeSession; profileId?: string; handoff?: boolean; resumed?: boolean; queuedPlayback?: boolean };
  'session.ended': { deviceId: string; reason: string; profileId?: string };
  'speech.started': { speaker: 'user'; utteranceId?: string };
  'speech.stopped': { speaker: 'user'; utteranceId?: string };
  'speech.input.resolved': { utteranceId: string; accepted: boolean; targetConversationId?: string };
  'speech.queued': { responseId: string; conversationId: string; profileId: string; rate: number };
  'speech.removed': { responseId: string };
  'speech.output.ended': { playbackId: string };
  'transcript.partial': { speaker: 'user' | 'assistant'; text: string };
  'transcript.final': { speaker: 'user' | 'assistant'; text: string };
  'assistant.speaking': { speaking: boolean };
  'assistant.interrupted': Record<string, never>;
  'conversation.approvals': { approvals: Approval[] };
  'conversation.working': { working: boolean };
  'task.created': Task; 'task.progress': Task; 'task.amended': Task; 'task.approval': Task;
  'task.completed': Task; 'task.failed': Task; 'task.cancelled': Task;
  'action.confirmation': { deviceId: string; taskId: string; url: string };
  'action.requested': { deviceId: string; url: string; label: string; gesture: boolean };
  'action.result': { actionId: string; outcome: 'opened' | 'blocked' | 'dismissed' };
  'provider.status': { deviceId: string; provider: string; available: boolean; message?: string };
  'error': { code: string; message: string; profileId?: string };
}
export type EventType = keyof EventPayloads;
export type Envelope<T extends EventType = EventType> = {
  [K in T]: { v: 1; seq: number; id: string; type: K; conversationId?: string; taskId?: string; ts: number; payload: EventPayloads[K] }
}[T];

export const stream = { input: 1, output: 2, routedInput: 3, queuedOutput: 4 } as const;
export function encodeAudio(tag: number, pcm: Int16Array) {
  const frame = new ArrayBuffer(1 + pcm.length * 2);
  const view = new DataView(frame);
  view.setUint8(0, tag);
  pcm.forEach((sample, index) => view.setInt16(1 + index * 2, sample, true));
  return frame;
}
export function decodeAudio(buffer: ArrayBufferView | ArrayBuffer, tag: number, maxSamples = 8192) {
  const view = ArrayBuffer.isView(buffer)
    ? new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength)
    : new DataView(buffer);
  if (view.byteLength && view.getUint8(0) === tag) return readPcm(view, 1, maxSamples);
}
function readPcm(view: DataView, offset: number, maxSamples: number) {
  const length = (view.byteLength - offset) / 2;
  if (!Number.isInteger(length) || length < 1 || length > maxSamples) return;
  return Int16Array.from({ length }, (_, index) => view.getInt16(offset + index * 2, true));
}
const routedHeader = 37;
export function encodeRoutedAudio(tag: number, id: string, pcm: Int16Array) {
  const packet = new Uint8Array(routedHeader + pcm.byteLength);
  packet[0] = tag;
  packet.set(new TextEncoder().encode(id), 1);
  const view = new DataView(packet.buffer);
  pcm.forEach((sample, index) => view.setInt16(routedHeader + index * 2, sample, true));
  return packet;
}
export function decodeRoutedAudio(buffer: ArrayBufferView | ArrayBuffer, tag: number) {
  const bytes = ArrayBuffer.isView(buffer) ? new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength) : new Uint8Array(buffer);
  if (bytes[0] !== tag) return;
  const pcm = readPcm(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), routedHeader, 8192);
  if (pcm) return { id: new TextDecoder().decode(bytes.subarray(1, routedHeader)), pcm };
}
export function httpsLink(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : undefined;
  } catch { return undefined; }
}
