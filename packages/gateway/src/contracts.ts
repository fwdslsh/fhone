import type { AgentModel, Approval, ApprovalReply, Profile, ToolCall, VoiceCapabilities } from '@assistant/protocol';
import type { TaskRow } from './store';

export interface VoiceSessionConfig {
  profile: Profile;
  currentProfile?: () => Profile;
  audio: boolean;
  conversation?: AgentConversation;
  queuedPlayback?: boolean;
}
export interface SpeechResponse {
  id: string;
  play(signal: AbortSignal, output: (pcm: Int16Array) => Promise<void>): Promise<void>;
}
export interface ContextUpdate {
  summary?: string;
  tasks?: string;
  announcement?: string;
}
export type VoiceEvent =
  | { type: 'audio'; pcm: Int16Array }
  | { type: 'speech'; speaking: boolean; utteranceId?: string }
  | { type: 'speaking'; speaking: boolean }
  | { type: 'speech.response'; response: SpeechResponse }
  | { type: 'speech.input.transcribed'; utteranceId: string; text: string }
  | { type: 'interrupted' }
  | { type: 'working'; working: boolean }
  | { type: 'conversation.approvals'; approvals: Approval[] }
  | { type: 'transcript'; speaker: 'user' | 'assistant'; text: string; final: boolean; capturedDuringPlayback?: boolean }
  | { type: 'tool'; call: ToolCall; origin: 'text' | 'audio'; capturedDuringPlayback: boolean; text: string; respond: (result: string) => void }
  | { type: 'status'; available: boolean; message?: string };

export interface VoiceProvider {
  id: string;
  capabilities(): VoiceCapabilities;
  open(config: VoiceSessionConfig): Promise<VoiceSession>;
}
export interface VoiceSession {
  setAudio?(enabled: boolean): Promise<void>;
  setQueuedPlayback?(enabled: boolean): void;
  resetInput?(discardPending?: boolean): void;
  sendAudio(frame: Int16Array, playbackActive?: boolean): void;
  sendText(text: string): void;
  inject?(update: ContextUpdate): void;
  interrupt(): void;
  events: AsyncIterable<VoiceEvent>;
  close(): Promise<void>;
}

export interface AgentInfo { id: string; name: string; model?: string }
export interface TaskRequest {
  task: TaskRow;
  attach: (remoteId: string, promptId: string) => void;
}
export interface TaskHandle { id: string; remoteId: string }
export interface TaskSnapshot {
  status: 'starting' | 'running' | 'awaiting' | 'completed' | 'failed' | 'cancelled';
  approvals: Approval[];
  output?: string;
  progress?: string;
}
export type TaskEvent = { type: 'connected' } | { type: 'changed'; remoteId: string };
export interface AgentConversation {
  id: string;
  reply(text: string, signal: AbortSignal, updates: {
    approvals(items: Approval[]): void;
    workStarted(): void;
    text(text: string, endOfPart: boolean): void;
  }): Promise<string | undefined>;
  answer(approval: Approval, reply: ApprovalReply): Promise<void>;
  close(): Promise<void>;
}
export interface ConversationTarget {
  id: string;
  persona: () => Profile['persona'];
  resumeId?: string;
  directory?: string;
  agent?: string;
  model?: AgentModel;
}

export interface AgentAdapter {
  id: string;
  openConversation?(target: ConversationTarget): Promise<AgentConversation>;
  listAgents(directory?: string): Promise<AgentInfo[]>;
  listModels?(directory?: string): Promise<(AgentModel & { name: string })[]>;
  start(request: TaskRequest): Promise<TaskHandle>;
  amend(task: TaskRow, instruction: string, attach: TaskRequest['attach']): Promise<void>;
  cancel(task: TaskRow): Promise<void>;
  approvals(task: TaskRow): Promise<Approval[]>;
  answer(task: TaskRow, approvalId: string, reply: ApprovalReply): Promise<void>;
  snapshot(task: TaskRow): Promise<TaskSnapshot>;
  events(): AsyncIterable<TaskEvent>;
  close(): void;
}

export class AgentRejected extends Error {}

export class AsyncQueue<T> implements AsyncIterable<T> {
  private pending: T[] = [];
  private waiter?: (event: IteratorResult<T>) => void;
  private closed = false;
  push(value: T) {
    if (this.closed) return;
    if (this.waiter) {
      const waiter = this.waiter;
      this.waiter = undefined;
      waiter({ done: false, value });
    } else this.pending.push(value);
  }
  close() {
    this.closed = true;
    this.waiter?.({ done: true, value: undefined });
    this.waiter = undefined;
  }
  async *[Symbol.asyncIterator]() {
    while (this.pending.length || !this.closed) {
      if (this.pending.length) yield this.pending.shift()!;
      else {
        const next = await new Promise<IteratorResult<T>>((resolve) => { this.waiter = resolve; });
        if (next.done) return;
        yield next.value;
      }
    }
  }
}
