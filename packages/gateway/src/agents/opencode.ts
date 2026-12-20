import { OpenCode } from '@opencode/client';
import type { FormField, OpenCodeEvent } from '@opencode/client';
import type { Approval, ApprovalField, ApprovalReply, OpenCodeSessionHistory } from '@assistant/protocol';
import type { OpenCodeConfig } from '../config';
import { AgentRejected, type AgentAdapter, type AgentConversation, type ConversationTarget, type TaskEvent, type TaskRequest, type TaskSnapshot } from '../contracts';
import type { TaskRow } from '../store';

function fieldInfo(field: FormField): ApprovalField {
  const shared = { key: field.key, label: field.title ?? field.key, description: field.description };
  if (field.type === 'external') return { ...shared, kind: 'text', description: [field.description, field.url].filter(Boolean).join('\n') };
  const options = 'options' in field && !field.custom ? field.options : undefined;
  return {
    ...shared, options, required: field.required,
    kind: field.type === 'boolean' ? 'boolean'
      : field.type === 'multiselect' ? 'multiselect' : options ? 'select' : 'text'
  };
}
const timeout = () => ({ signal: AbortSignal.timeout(15_000) });
type Turn = Pick<TaskRow, 'id' | 'remoteId' | 'promptId' | 'model'>;
const statusEvents = [
  'session.execution.succeeded', 'session.execution.failed', 'session.execution.interrupted', 'session.idle',
  'permission.asked', 'permission.replied', 'form.created', 'form.replied', 'form.cancelled'
] as const;
const streamEvents = ['session.inbox.delivered', 'session.text.delta', 'session.text.ended', 'session.tool.called'] as const;
export const conversationReplyFormat = [
  'Use the conversation persona. Answer only the question asked, in one or two sentences unless the person requested detail.',
  'For questions about other agents, name only the agents you can verify. When asked who you can talk to, describe connected assistants. When asked who can do work for you, describe callable subagents. Say if you cannot verify access.',
  'Keep setup, commands, model names, tool or skill inventories, and follow-up offers out of the answer unless asked for them.',
  'Before doing work with tools, give a brief acknowledgment in its own reply block when possible. Afterward, give a separate reply summarizing the result or explaining what remains. For a question you can answer directly, just answer it.',
  'Start <reply> on a new line, write the answer, then close with </reply>.'
].join(' ');
const replySuffix = `\n\n${conversationReplyFormat}`;
type ConversationEvent = Extract<OpenCodeEvent, { type: typeof statusEvents[number] | typeof streamEvents[number] }>;

// Keep live output line-framed. A completed turn can recover an inline opener
// without exposing any planning text that came before it.
function conversationalReply(text: string, completed = false) {
  const endTag = '</reply>';
  const framed = [...text.matchAll(/(?:^|\n)[ \t]*<reply>([\s\S]*?)(<\/reply>|$)/gi)];
  const blocks = completed && !framed.length
    ? [...text.matchAll(/(?<!`)<reply>(?!`)([\s\S]*?)(<\/reply>|(?=<reply>)|$)/gi)]
    : framed;
  return blocks
    .map(([, body, closed]) => {
      const tail = body.lastIndexOf('<');
      if (!closed && tail >= 0 && endTag.startsWith(body.slice(tail).toLowerCase())) body = body.slice(0, tail);
      return body.trimStart();
    })
    .filter((body) => body.trim())
    .join('\n\n');
}

export class OpenCodeAgent implements AgentAdapter {
  private client;
  private controller = new AbortController();
  private versionCheck?: Promise<void>;
  private conversations = new Map<string, (event?: ConversationEvent) => void>();
  constructor(readonly id: string, config: OpenCodeConfig) {
    const authenticatedFetch: typeof globalThis.fetch = Object.assign(async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      if (config.passwordFile || config.password !== undefined) {
        const password = config.passwordFile ? (await Bun.file(config.passwordFile).text()).trim() : config.password;
        if (!password) throw new Error('OpenCode password is empty');
        headers.set('Authorization', `Basic ${Buffer.from(`${config.username}:${password}`).toString('base64')}`);
      } else if (config.token) headers.set('Authorization', `Bearer ${config.token}`);
      return fetch(url, { ...init, headers, redirect: 'error' });
    }, { preconnect: fetch.preconnect });
    this.client = OpenCode.make({ baseUrl: config.url.replace(/\/+$/, ''), fetch: authenticatedFetch });
  }

  ready() {
    this.versionCheck ??= this.client.server.info(timeout()).then(({ version }) => {
      if (!/^2\./.test(version)) throw new Error(`OpenCode 2.x required. Server reported ${version}`);
    }).catch((error) => {
      this.versionCheck = undefined;
      throw error;
    });
    return this.versionCheck;
  }

  async listAgents(directory?: string) {
    await this.ready();
    const response = await this.client.agent.list({ location: { directory } }, timeout());
    return response.data.filter((entry) => !entry.hidden && entry.mode !== 'subagent')
      .map((entry) => ({ id: entry.id, name: entry.name, model: entry.model && `${entry.model.providerID}/${entry.model.id}` }));
  }

  async listModels(directory?: string) {
    await this.ready();
    const { data } = await this.client.model.list({ location: { directory }, types: ['chat'] }, timeout());
    return data.map((item) => ({ providerID: item.providerID, id: item.id ?? item.modelID, name: item.name }));
  }

  async listSessions(cursor?: string) {
    await this.ready();
    return this.client.session.list({ cursor, limit: 25, order: 'desc', parentID: null, archived: false }, timeout());
  }

  async getSession(id: string) {
    await this.ready();
    return this.client.session.get({ sessionID: id }, timeout());
  }

  async sessionHistory(sessionID: string, portable: boolean): Promise<OpenCodeSessionHistory['lines']> {
    const { data } = await this.client.message.list({ sessionID, limit: 100, order: 'desc' }, timeout());
    const lines: OpenCodeSessionHistory['lines'] = [];
    let framedTurn = portable;
    for (const message of data.reverse()) {
      if (message.type === 'user') {
        framedTurn = message.text.endsWith(replySuffix);
        const text = framedTurn ? message.text.slice(0, -replySuffix.length) : message.text;
        if (text.trim()) lines.push({ id: message.id, speaker: 'user', text });
      } else if (message.type === 'assistant') {
        const raw = message.content.flatMap((part) => part.type === 'text' ? [part.text] : []).join('\n\n');
        const framed = conversationalReply(raw, framedTurn).trim();
        const text = framedTurn ? framed : framed || raw.trim();
        if (text) lines.push({ id: message.id, speaker: 'assistant', text: text.slice(0, 12_000) });
      }
    }
    return lines;
  }

  async openConversation(target: ConversationTarget): Promise<AgentConversation> {
    await this.ready();
    const sessionID = target.resumeId ?? `ses_${target.id.replaceAll('-', '')}`;
    if (!target.resumeId) await this.client.session.create({
      id: sessionID, title: 'fhone', agent: target.agent, model: target.model,
      location: target.directory ? { directory: target.directory } : undefined,
      metadata: { fhoneConversation: target.id }
    }, timeout());

    let instructions: string | undefined;
    const applyPersona = async () => {
      const preferences = target.persona();
      const value = [
        'Speak directly to the person in this conversation. Keep private planning and tool narration out of the reply.',
        conversationReplyFormat,
        preferences.language.trim() && `Preferred language: ${preferences.language.trim()}.`,
        preferences.style.trim() && `Conversation persona prompt:\n${preferences.style.trim()}`
      ].filter(Boolean).join('\n');
      if (value === instructions) return;
      await this.client.experimental.session.instructions.entry.put({
        sessionID, key: 'fhone-conversation', value
      }, timeout());
      instructions = value;
    };
    if (!target.resumeId) await applyPersona();

    let mutations = Promise.resolve();
    let current: Turn | undefined;
    let waiting: Approval[] = [];
    let closed = false;
    let attached = !target.resumeId;
    let initialTitle = !target.resumeId;
    // Finish canceling the old prompt before admitting a new one to the same session.
    const serialize = (operation: () => Promise<void>) => {
      const pending = mutations.then(operation);
      mutations = pending.catch(() => undefined);
      return pending;
    };
    const cancel = (turn: Turn) => serialize(async () => {
      if (current !== turn) return;
      await this.cancel(turn);
      current = undefined;
      waiting = [];
    });

    return {
      id: sessionID,
      reply: async (text, signal, updates) => {
        const turn: Turn = {
          id: target.id, remoteId: sessionID, model: target.model,
          promptId: `msg_${crypto.randomUUID().replaceAll('-', '')}`
        };
        let wake = Promise.withResolvers<void>();
        let delivered = false;
        let replyBeforeLastTool: string | undefined;
        const parts = new Map<string, string>();
        const observe = (event?: ConversationEvent) => {
          if (signal.aborted || closed) return;
          if (!event) {
            // A reconnected stream can resume mid-word. The history read recovers the full reply.
            delivered = false;
            return;
          }
          if (event.type === 'session.inbox.delivered') {
            delivered = event.data.inboxID === turn.promptId;
          } else if (event.type === 'session.tool.called') {
            if (!delivered) return;
            const output = [...parts.values()].join('\n\n');
            const acknowledgment = conversationalReply(output);
            if (replyBeforeLastTool === undefined) {
              if (acknowledgment) updates.text(acknowledgment, true);
              else updates.workStarted();
            }
            replyBeforeLastTool = conversationalReply(output, true).trim();
          } else if (event.type === 'session.text.delta' || event.type === 'session.text.ended') {
            if (!delivered) return;
            const key = `${event.data.assistantMessageID}/${event.data.ordinal}`;
            if (event.type === 'session.text.delta') parts.set(key, (parts.get(key) ?? '') + event.data.delta);
            else parts.set(key, event.data.text);
            const reply = conversationalReply([...parts.values()].join('\n\n'));
            if (reply) updates.text(reply, event.type === 'session.text.ended');
          } else {
            wake.resolve();
          }
        };
        const abort = () => {
          wake.resolve();
          void cancel(turn).catch(() => undefined);
        };
        signal.addEventListener('abort', abort, { once: true });
        try {
          await serialize(async () => {
            signal.throwIfAborted();
            if (closed) throw new Error('The conversation has ended');
            if (current) { // A prior cancellation may have failed on a transient connection error.
              await this.cancel(current);
              current = undefined;
              waiting = [];
            }
            if (!attached && (await this.client.session.active(timeout()))[sessionID]) {
              throw new AgentRejected('This OpenCode session is already working. Try again when it finishes.');
            }
            await applyPersona();
            signal.throwIfAborted();
            current = turn;
            this.conversations.set(sessionID, observe);
            await this.client.session.prompt({
              sessionID, id: turn.promptId!, text: text + replySuffix, delivery: 'steer'
            }, timeout());
            attached = true;
            if (initialTitle) {
              initialTitle = false;
              const words = Array.from(text.trim().replace(/\s+/g, ' '));
              const title = words.length > 72 ? words.slice(0, 71).join('') + '…' : words.join('');
              if (title) void this.client.session.update({ sessionID, title }, timeout()).catch(() => undefined);
            }
          });
          let projection = '';
          while (!signal.aborted && !closed) {
            // Refresh on native events, with polling for reconnects or missed events.
            const timer = setTimeout(wake.resolve, 2000);
            await wake.promise;
            clearTimeout(timer);
            wake = Promise.withResolvers<void>();
            signal.throwIfAborted();
            const snapshot = await this.snapshot(turn);
            signal.throwIfAborted();
            if (closed) break;
            const next = JSON.stringify(snapshot.approvals);
            if (next !== projection) {
              projection = next;
              waiting = snapshot.approvals;
              updates.approvals(waiting);
            }
            if (snapshot.status === 'completed' || snapshot.status === 'cancelled' || snapshot.status === 'failed') {
              current = undefined;
              if (snapshot.status === 'failed') throw new Error(snapshot.progress ?? 'OpenCode could not complete the turn.');
              if (snapshot.status === 'cancelled') return;
              const reply = conversationalReply(snapshot.output ?? '', true).trim();
              if (replyBeforeLastTool !== undefined && reply === replyBeforeLastTool) {
                throw new AgentRejected('OpenCode did not return a summary of the work.');
              }
              if (!snapshot.output) return;
              if (!reply) throw new AgentRejected('OpenCode did not return a conversational reply. Try asking again.');
              return reply;
            }
          }
        } catch (error) {
          if (current === turn) abort();
          throw error;
        } finally {
          if (this.conversations.get(sessionID) === observe) this.conversations.delete(sessionID);
          signal.removeEventListener('abort', abort);
        }
      },
      answer: async (approval, reply) => {
        const turn = current;
        if (!turn || !waiting.some((item) => item.id === approval.id)) throw new Error('The OpenCode request is no longer pending');
        await serialize(async () => {
          if (current !== turn) throw new Error('The OpenCode request is no longer pending');
          await this.answer(turn, approval.id, reply);
          waiting = waiting.filter((item) => item.id !== approval.id);
        });
      },
      close: async () => {
        closed = true;
        await mutations;
        if (current) await cancel(current);
      }
    };
  }

  async start({ task, attach }: TaskRequest) {
    await this.ready();
    // Both identifiers are durable before remote writes so retries address the same session and inbox item.
    const remoteId = task.remoteId ?? `ses_${task.id.replaceAll('-', '')}`;
    const promptId = task.promptId ?? `msg_${task.id.replaceAll('-', '')}`;
    attach(remoteId, promptId);
    let session;
    try {
      session = await this.client.session.get({ sessionID: remoteId }, timeout());
    } catch {
      session = await this.client.session.create({
        id: remoteId, title: `fhone · ${task.project}`, agent: task.nativeDefaultAgent ? undefined : task.agent, model: task.model,
        location: task.directory ? { directory: task.directory } : undefined, metadata: { fhoneTask: task.id }
      }, timeout());
    }
    if (session.metadata?.fhoneTask !== task.id) throw new Error('OpenCode session identity mismatch');
    if (!await this.hasPrompt(remoteId, promptId)) {
      const text = task.repository ? `Project repository: ${task.repository}\n\n${task.request}` : task.request;
      await this.client.session.prompt({ sessionID: remoteId, id: promptId, text, delivery: 'queue' }, timeout());
    }
    return { id: task.id, remoteId };
  }

  private async hasPrompt(sessionID: string, id: string) {
    const pending = await this.client.session.inbox.list({ sessionID }, timeout());
    if (pending.some((entry) => entry.id === id)) return true;
    const messages = await this.client.message.list({ sessionID, type: 'user', order: 'desc', limit: 30 }, timeout());
    return messages.data.some((message) => message.id === id);
  }

  async amend(task: TaskRow, instruction: string) {
    await this.ready();
    if (!task.remoteId || !task.promptId) throw new Error('Task has no OpenCode session');
    if (await this.hasPrompt(task.remoteId, task.promptId)) return;
    await this.client.session.prompt({
      sessionID: task.remoteId, id: task.promptId, text: instruction, delivery: 'steer'
    }, timeout());
  }

  async cancel(task: Turn & Pick<Partial<TaskRow>, 'previousPromptId'>) {
    if (!task.remoteId) return;
    await this.ready();
    const sessionID = task.remoteId;
    const owned = new Set([task.promptId, task.previousPromptId]);
    const queued = await this.client.session.inbox.list({ sessionID }, timeout());
    for (const entry of queued) {
      if (!owned.has(entry.id)) continue;
      try {
        await this.client.session.inbox.cancel({ sessionID, inboxID: entry.id }, timeout());
      } catch (error) {
        if ((await this.client.session.inbox.list({ sessionID }, timeout())).some((pending) => pending.id === entry.id)) throw error;
      }
    }
    await this.client.session.interrupt({ sessionID }, timeout());
  }

  async approvals(task: Turn) {
    if (!task.remoteId) return [];
    const sessionID = task.remoteId;
    const [permissions, forms] = await Promise.all([
      this.client.permission.list({ sessionID }, timeout()),
      this.client.session.form.list({ sessionID }, timeout())
    ]);
    return [
      ...permissions.map((item) => ({
        id: `permission:${item.id}`, taskId: task.id,
        text: [item.message, item.action, ...item.resources].filter(Boolean).join('\n')
      })),
      ...forms.map((form) => ({
        id: `form:${form.id}`, taskId: task.id, text: form.title,
        fields: form.fields.filter((field) => !('hidden' in field && field.hidden)).map(fieldInfo)
      }))
    ];
  }

  async answer(task: Turn, approvalId: string, reply: ApprovalReply) {
    await this.ready();
    const sessionID = task.remoteId!;
    const [kind, ...parts] = approvalId.split(':');
    const id = parts.join(':');
    if (kind === 'permission' && typeof reply === 'string') {
      const decision = { yes: 'once', no: 'reject', always: 'always' } as const;
      await this.client.permission.reply({ sessionID, requestID: id, decision: decision[reply] }, timeout());
      return;
    }
    if (kind !== 'form') throw new Error('Unsupported approval response');
    const form = await this.client.session.form.get({ sessionID, formID: id }, timeout());
    if (typeof reply === 'string') {
      if (form.fields.length === 1 && form.fields[0].type === 'boolean' && reply !== 'always') {
        reply = { [form.fields[0].key]: reply === 'yes' };
      } else if (reply === 'no') {
        await this.client.session.form.cancel({ sessionID, formID: id }, timeout());
        return;
      } else throw new Error('Use the form to answer this question');
    }
    const values = reply;
    const answer = Object.fromEntries(form.fields.flatMap<[string, string | number | boolean | string[]]>((field) => {
      if (!Object.hasOwn(values, field.key)) return [];
      const value = values[field.key];
      if (field.type === 'number' || field.type === 'integer') {
        const number = typeof value === 'string' && value.trim() ? Number(value) : NaN;
        if (!Number.isFinite(number) || (field.type === 'integer' && !Number.isInteger(number))) throw new Error(`Enter a valid value for ${field.title ?? field.key}`);
        return [[field.key, number]];
      }
      return [[field.key, value]];
    }));
    await this.client.session.form.reply({ sessionID, formID: id, answer }, timeout());
  }

  async snapshot(task: Turn): Promise<TaskSnapshot> {
    if (!task.remoteId || !task.promptId) return { status: 'starting', approvals: [] };
    await this.ready();
    const sessionID = task.remoteId;
    const [approvals, pending, active] = await Promise.all([
      this.approvals(task),
      this.client.session.inbox.list({ sessionID }, timeout()),
      this.client.session.active(timeout())
    ]);
    if (approvals.length) return { status: 'awaiting', approvals };
    if (pending.some((entry) => entry.id === task.promptId) || active[sessionID]) return { status: 'running', approvals };
    const latestTurn = await this.turnMessages(sessionID, task.promptId);
    if (!latestTurn) return { status: 'running', approvals };
    const idle = latestTurn.find((message) => message.type === 'idle');
    if (!idle) return { status: 'running', approvals };
    if (idle.outcome === 'interrupted') return { status: 'cancelled', approvals };
    if (idle.outcome === 'failed') {
      const failure = idle.error as { type?: string; name?: string } | undefined;
      const failedModel = latestTurn.find((message) => message.type === 'assistant')?.model ?? task.model;
      const progress = (failure?.type === 'provider.auth' || failure?.name === 'provider.auth') && failedModel
        ? `OpenCode could not authenticate to ${failedModel.providerID} for ${failedModel.id}. Check that provider's credential on the OpenCode server.`
        : 'OpenCode reported that the request failed.';
      return { status: 'failed', approvals, progress };
    }
    const output = latestTurn
      .filter((message) => message.type === 'assistant')
      .reverse()
      .flatMap((message) => message.content.filter((part) => part.type === 'text').map((part) => part.text))
      .join('\n\n').trim();
    return { status: 'completed', approvals, output };
  }

  private async turnMessages(sessionID: string, promptId: string) {
    let page = await this.client.message.list({ sessionID, order: 'desc', limit: 100 }, timeout());
    const messages = [...page.data];
    let prompt = messages.findIndex((message) => message.id === promptId);
    while (prompt < 0 && page.cursor.next) {
      page = await this.client.message.list({ sessionID, cursor: page.cursor.next, limit: 100 }, timeout());
      const next = page.data.findIndex((message) => message.id === promptId);
      if (next >= 0) prompt = messages.length + next;
      messages.push(...page.data);
    }
    return prompt < 0 ? undefined : messages.slice(0, prompt);
  }

  async *events(): AsyncIterable<TaskEvent> {
    const signal = this.controller.signal;
    let delay = 500;
    while (!signal.aborted) {
      try {
        this.versionCheck = undefined;
        await this.ready();
        for await (const event of this.client.event.subscribe({ signal, types: [...statusEvents, ...streamEvents] })) {
          if (event.type === 'server.connected') {
            delay = 500;
            yield { type: 'connected' };
          } else if ('sessionID' in event.data) {
            const sessionID = String(event.data.sessionID);
            this.conversations.get(sessionID)?.(event as ConversationEvent);
            if ((statusEvents as readonly string[]).includes(event.type)) yield { type: 'changed', remoteId: sessionID };
          }
        }
      } catch (error) {
        if (!signal.aborted) console.warn(`OpenCode ${this.id} event stream unavailable:`, error instanceof Error ? error.message : 'unknown error');
      }
      for (const observe of this.conversations.values()) observe();
      if (!signal.aborted) await Bun.sleep(delay);
      delay = Math.min(15_000, delay * 2);
    }
  }

  close() { this.controller.abort(); }
}
