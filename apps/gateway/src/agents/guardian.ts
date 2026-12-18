import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { z } from 'zod';
import type { ApprovalReply } from '@assistant/protocol';
import type { GuardianConfig } from '../config';
import { AgentRejected, AsyncQueue, type AgentAdapter, type TaskEvent, type TaskRequest, type TaskSnapshot } from '../contracts';
import type { TaskRow } from '../store';

const unfinished = '__guardian_submission_pending__';
const decision = { once: 'yes', always: 'always', reject: 'no' } as const;
const resultSchema = z.object({
  status: z.enum(['completed', 'running', 'input_required', 'failed']),
  session: z.string(), job: z.string(), text: z.string().optional(), error: z.string().optional(),
  interactions: z.array(z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('permission'), handle: z.string(), permission: z.string(), patterns: z.array(z.string()),
      allowedDecisions: z.array(z.enum(['once', 'always', 'reject'])) }),
    z.object({ kind: z.literal('question'), handle: z.string(), questions: z.array(z.object({
      header: z.string(), question: z.string(), options: z.array(z.object({ label: z.string(), description: z.string() })),
      multiple: z.boolean().optional(), custom: z.boolean().optional()
    })) })
  ])).optional()
});

export class GuardianAgent implements AgentAdapter {
  private client?: Promise<Client>;
  private queue = new AsyncQueue<TaskEvent>();
  constructor(readonly id: string, private config: GuardianConfig) {}
  private getClient() {
    this.client ??= (async () => {
      const client = new Client({ name: 'fhone', version: '0.1.0' });
      client.onclose = () => { this.client = undefined; };
      try {
        await client.connect(new StreamableHTTPClientTransport(new URL(this.config.url), {
          requestInit: { headers: { Authorization: `Bearer ${this.config.token}` }, redirect: 'error' }
        }), { timeout: 10_000 });
        this.queue.push({ type: 'connected' });
        return client;
      } catch (error) {
        await client.close().catch(() => undefined);
        this.client = undefined;
        throw error;
      }
    })();
    return this.client;
  }
  private async call(name: string, args: Record<string, unknown>) {
    const client = await this.getClient();
    const reply = await client.callTool({ name, arguments: args }, { timeout: 15_000 });
    if (reply.isError) {
      const content = reply.content.find((part) => part.type === 'text');
      throw new AgentRejected(content?.type === 'text' ? content.text.slice(0, 500) : 'Guardian declined the request');
    }
    return reply.structuredContent;
  }
  async listAgents() { return [{ id: 'guardian', name: 'Guardian credential agent' }]; }

  async start({ task, attach }: TaskRequest) {
    if (task.promptId === unfinished) throw new AgentRejected('Guardian did not confirm submission. Check its session list before starting the task again.');
    if (task.remoteId && task.promptId) return { id: task.id, remoteId: task.remoteId };
    await this.getClient();
    attach('', unfinished);
    const result = resultSchema.parse(await this.call('fhold.agent.run', {
      title: `fhone · ${task.id}`,
      message: task.repository ? `Project repository: ${task.repository}\n\n${task.request}` : task.request, waitMs: 0
    }));
    attach(result.session, result.job);
    return { id: task.id, remoteId: result.session };
  }

  async amend(task: TaskRow, instruction: string, attach: TaskRequest['attach']) {
    if (task.promptId === unfinished) throw new AgentRejected('Guardian did not confirm the correction. Check its session before trying again.');
    if (task.promptId && !task.promptId.startsWith('msg_')) return;
    if (!task.remoteId || !task.previousPromptId) throw new AgentRejected('Guardian task has no session or job handle');
    await this.call('fhold.job.cancel', { job: task.previousPromptId });
    attach(task.remoteId, unfinished);
    const result = resultSchema.parse(await this.call('fhold.agent.run', {
      session: task.remoteId, message: `Original request:\n${task.request}\n\nCorrection:\n${instruction}`, waitMs: 0
    }));
    attach(result.session, result.job);
  }

  async cancel(task: TaskRow) {
    if (task.promptId === unfinished) throw new AgentRejected('Guardian did not confirm a job handle. Cancel the task from its session if present.');
    const job = task.previousPromptId ?? task.promptId;
    if (job) await this.call('fhold.job.cancel', { job });
  }

  async snapshot(task: TaskRow): Promise<TaskSnapshot> {
    if (!task.promptId) return { status: 'starting', approvals: [] };
    const result = resultSchema.parse(await this.call('fhold.job.get', { job: task.promptId, waitMs: 0 }));
    const approvals = (result.interactions ?? []).map((item) => {
      if (item.kind === 'permission') return {
        id: item.handle, taskId: task.id, text: [item.permission, ...item.patterns].join('\n'),
        decisions: item.allowedDecisions.map((option) => decision[option])
      };
      return {
        id: item.handle, taskId: task.id, text: item.questions.map((question) => question.question).join('\n'),
        fields: item.questions.map((question, index) => ({
          key: String(index), label: question.header || question.question,
          description: question.question,
          kind: question.custom ? 'text' as const : question.multiple ? 'multiselect' as const : 'select' as const,
          options: question.options.map(({ label, description }) => ({ value: label, label, description })),
          required: true
        }))
      };
    });
    return {
      status: result.status === 'input_required' ? 'awaiting' : result.status,
      approvals, output: result.text, progress: result.error
    };
  }

  async approvals(task: TaskRow) { return (await this.snapshot(task)).approvals; }
  async answer(task: TaskRow, approvalId: string, reply: ApprovalReply) {
    const existing = (await this.approvals(task)).find((approval) => approval.id === approvalId);
    if (!existing) throw new Error('Guardian interaction is no longer pending');
    if (existing.decisions) {
      if (typeof reply !== 'string' || !existing.decisions.includes(reply)) throw new Error('Guardian does not allow that decision');
      await this.call('fhold.interaction.respond', {
        interaction: approvalId, decision: { yes: 'once', no: 'reject', always: 'always' }[reply]
      });
      return;
    }
    if (typeof reply === 'string') {
      if (reply !== 'no') throw new Error('Use the form to respond to Guardian');
      await this.call('fhold.interaction.respond', { interaction: approvalId, decision: 'reject' });
      return;
    }
    const answers = existing.fields!.map(({ key }) => {
      const value = reply[key];
      return Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
    });
    await this.call('fhold.interaction.respond', { interaction: approvalId, answers });
  }
  events() { return this.queue; }
  close() {
    this.queue.close();
    void this.client?.then((client) => client.close()).catch(() => undefined);
  }
}
