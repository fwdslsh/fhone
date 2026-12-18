import { isTerminal, type Profile, type ApprovalReply, type Envelope, type EventType, type Task } from '@assistant/protocol';
import { projectRoute, type Config } from './config';
import { AgentRejected, type AgentAdapter, type TaskSnapshot } from './contracts';
import { normalizeResult } from './providers/http';
import type { Store, TaskRow } from './store';

export function publicTask(row: TaskRow): Task {
  const { id, conversationId, project, agent, model, request, status, progress, correction, result, approvals, createdAt, updatedAt } = row;
  return { id, conversationId, project, agent, model, request, status, progress, correction, result, approvals, createdAt, updatedAt };
}
type TaskEventType = Extract<EventType, `task.${string}`>;
const statusEvent = {
  starting: 'task.progress', running: 'task.progress', awaiting: 'task.approval',
  completed: 'task.completed', failed: 'task.failed', cancelled: 'task.cancelled'
} as const;

export class Tasks {
  private busy = new Map<string, Promise<void>>();
  private pending = new Set<string>();
  private poll?: ReturnType<typeof setInterval>;
  private closed = false;

  constructor(
    private store: Store, private config: Config, readonly agents: Map<string, AgentAdapter>,
    private publish: (event: Envelope) => void
  ) {}

  open() {
    for (const agent of this.agents.values()) void this.watch(agent);
    this.poll = setInterval(() => this.reconcile(), 4000);
    this.poll.unref();
    this.reconcile();
  }
  addAgent(agent: AgentAdapter) {
    this.agents.set(agent.id, agent);
    void this.watch(agent);
  }

  async close() {
    this.closed = true;
    clearInterval(this.poll);
    for (const agent of this.agents.values()) agent.close();
    await Promise.allSettled(this.busy.values());
  }
  private async watch(agent: AgentAdapter) {
    try {
      for await (const event of agent.events()) {
        if (this.closed) return;
        if (event.type === 'connected') this.reconcile(agent.id);
        else {
          for (const task of this.store.tasks(true)) {
            if (task.adapter === agent.id && task.remoteId === event.remoteId) this.schedule(task.id);
          }
        }
      }
    } catch (error) {
      if (!this.closed) console.warn(`Agent events ended for ${agent.id}:`, error);
    }
  }
  private reconcile(agentId?: string) {
    for (const task of this.store.tasks(true)) {
      if (!agentId || task.adapter === agentId) this.schedule(task.id);
    }
  }

  create(input: { request: string; project: string; requestKey: string; conversationId?: string; delegation?: Profile['delegation'] }) {
    const existing = this.store.findRequest(input.requestKey);
    if (existing) return publicTask(existing);
    const normalized = (value: string) => value.toLowerCase().replace(/[\s_.-]+/g, '');
    const matches = Object.keys(this.config.projects).filter((name) => normalized(name) === normalized(input.project));
    const projectName = Object.hasOwn(this.config.projects, input.project) ? input.project : matches.length === 1 ? matches[0] : undefined;
    if (!projectName) throw new Error(`Unknown or ambiguous project: ${input.project}`);
    const target = projectRoute(projectName, this.config, input.delegation);
    if (!target || !this.agents.has(target.adapter)) throw new Error('The selected OpenCode instance is unavailable');
    const now = Date.now();
    const task: TaskRow = {
      id: crypto.randomUUID(), conversationId: input.conversationId, request: input.request, requestKey: input.requestKey,
      project: projectName, agent: target.agent ?? 'Instance default', nativeDefaultAgent: !target.agent,
      model: target.model, adapter: target.adapter, directory: target.directory, repository: target.repository,
      operation: 'start', status: 'starting', progress: 'Waiting for the agent to start.',
      approvals: [], createdAt: now, updatedAt: now
    };
    this.commit(task, 'task.created');
    this.schedule(task.id);
    return publicTask(task);
  }

  amend(id: string, correction: string) {
    const task = this.requireActive(id);
    if (task.operation === 'start') throw new Error('Wait for the agent to start before amending');
    if (task.operation === 'cancel') throw new Error('This task is being cancelled');
    if (task.operation === 'amend') throw new Error('A correction is still being delivered');
    this.commit({
      ...task, correction, operation: 'amend', previousPromptId: task.promptId, promptId: `msg_${crypto.randomUUID().replaceAll('-', '')}`,
      progress: 'Delivering correction.'
    }, 'task.amended');
    this.schedule(id);
  }
  cancel(id: string) {
    const task = this.requireActive(id);
    this.commit({ ...task, operation: 'cancel', progress: 'Cancelling task.' }, 'task.progress');
    this.schedule(id);
  }

  async answer(taskId: string, approvalId: string, reply: ApprovalReply) {
    await this.busy.get(taskId);
    const task = this.requireActive(taskId);
    if (task.operation === 'cancel') throw new Error('This task is being cancelled');
    if (!task.approvals.some((approval) => approval.id === approvalId)) throw new Error('This approval is no longer pending');
    const agent = this.agents.get(task.adapter)!;
    const current = await agent.approvals(task);
    const selected = current.find((approval) => approval.id === approvalId);
    if (!selected) {
      this.schedule(taskId);
      throw new Error('This approval is no longer pending');
    }
    if (typeof reply === 'string' && selected.decisions && !selected.decisions.includes(reply)) {
      throw new Error('The agent credential does not allow that decision');
    }
    await agent.answer(task, approvalId, reply);
    this.schedule(taskId);
  }

  private requireActive(id: string) {
    const task = this.store.task(id);
    if (!task || isTerminal(task.status)) throw new Error('Task is no longer active');
    return task;
  }

  private commit(row: TaskRow, type: TaskEventType) {
    row.updatedAt = Date.now();
    const event = this.store.db.transaction(() => {
      this.store.saveTask(row);
      return this.store.append(type, publicTask(row), { conversationId: row.conversationId, taskId: row.id });
    })();
    this.publish(event);
  }

  private schedule(id: string) {
    if (this.closed) return;
    if (this.busy.has(id)) { this.pending.add(id); return; }
    const run = this.advance(id).catch((error: unknown) => {
      const task = this.store.task(id);
      if (!task || isTerminal(task.status) || this.closed) return;
      const reason = error instanceof Error ? error.message : 'Unknown error';
      const progress = error instanceof AgentRejected || reason.startsWith('OpenCode 2.x required')
        ? reason : 'Agent unavailable. Retrying and checking the task state.';
      if (error instanceof AgentRejected || (reason.startsWith('OpenCode 2.x required') && task.operation === 'start')) {
        this.commit({ ...task, operation: undefined, status: 'failed', progress, approvals: [] }, 'task.failed');
      } else if (task.progress !== progress) this.commit({ ...task, progress }, 'task.progress');
    }).finally(() => {
      this.busy.delete(id);
      if (this.pending.delete(id)) this.schedule(id);
    });
    this.busy.set(id, run);
  }

  private async advance(id: string) {
    let task = this.store.task(id);
    if (!task || isTerminal(task.status)) return;
    const agent = this.agents.get(task.adapter);
    if (!agent) throw new Error('Configured agent is unavailable');
    const operation = task.operation;
    const attach = (remoteId: string, promptId: string) => {
      const latest = this.store.task(id)!;
      this.store.saveTask({ ...latest, remoteId, promptId });
    };
    if (operation === 'start') await agent.start({ task, attach });
    else if (operation === 'amend') await agent.amend(task, task.correction!, attach);
    else if (operation === 'cancel') await agent.cancel(task);

    const latest = this.store.task(id)!;
    if (latest.operation !== operation) return;
    task = latest;
    if (operation === 'cancel') {
      this.commit({ ...task, operation: undefined, status: 'cancelled', approvals: [], progress: undefined }, 'task.cancelled');
      return;
    }
    if (operation) {
      task = { ...task, operation: undefined, previousPromptId: undefined, status: 'running', progress: 'Agent is working.' };
      this.commit(task, 'task.progress');
    }
    const snapshot = await agent.snapshot(task);
    if (this.store.task(id)?.operation) return;
    await this.applySnapshot(task, snapshot);
  }

  private async applySnapshot(task: TaskRow, snapshot: TaskSnapshot) {
    const { status, approvals } = snapshot;
    const progress = snapshot.progress ?? (status === 'running' ? 'Agent is working.' : undefined);
    if (status === task.status && progress === task.progress && JSON.stringify(approvals) === JSON.stringify(task.approvals)) return;
    const result = status === 'completed' ? await normalizeResult(snapshot.output ?? '', this.config.resultModel) : undefined;
    const current = this.store.task(task.id);
    if (!current || current.operation || current.promptId !== task.promptId || isTerminal(current.status)) return;
    this.commit({ ...current, status, approvals, result, progress }, statusEvent[status]);
  }
}
