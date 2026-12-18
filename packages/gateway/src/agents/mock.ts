import type { ApprovalReply } from '@assistant/protocol';
import { AsyncQueue, type AgentAdapter, type TaskEvent, type TaskRequest, type TaskSnapshot } from '../contracts';
import type { Store, TaskRow } from '../store';

export class MockAgent implements AgentAdapter {
  private queue = new AsyncQueue<TaskEvent>();
  constructor(readonly id: string, private delay: number, private store: Store) {
    this.queue.push({ type: 'connected' });
  }

  async listAgents() { return [{ id: 'mock', name: 'Mock agent' }]; }
  async start({ task, attach }: TaskRequest) {
    attach(task.id, task.id);
    this.changed(task.id);
    return { id: task.id, remoteId: task.id };
  }
  async amend(task: TaskRow) { this.changed(task.id); }
  async cancel() {}
  async approvals(task: TaskRow) { return (await this.snapshot(task)).approvals; }
  async answer(task: TaskRow, _approvalId: string, reply: ApprovalReply) {
    const current = this.store.task(task.id);
    if (current) this.store.saveTask({ ...current, mockReply: reply });
    this.changed(task.id);
  }

  async snapshot(task: TaskRow): Promise<TaskSnapshot> {
    const reply = task.mockReply;
    if (/\bapproval\b/i.test(task.request) && !reply) {
      return { status: 'awaiting', approvals: [{ id: `approve:${task.id}`, taskId: task.id, text: 'Allow the mock agent to continue?' }] };
    }
    if (reply === 'no') return { status: 'cancelled', approvals: [] };
    if (Date.now() - task.createdAt < this.delay) return { status: 'running', approvals: [] };
    return {
      status: 'completed', approvals: [],
      output: `Mock agent completed: ${task.correction ?? task.request}\n\nExample issue: https://example.com/issues/1`
    };
  }

  private changed(id: string) {
    setTimeout(() => this.queue.push({ type: 'changed', remoteId: id }), this.delay + 5).unref();
  }
  events() { return this.queue; }
  close() { this.queue.close(); }
}
