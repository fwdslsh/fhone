import { conversationReplyFormat } from '../packages/gateway/src/agents/opencode';

type Prompt = { id: string; text: string; delivery: string };
type Session = {
  id: string; metadata?: Record<string, string>; agent?: string; model?: { providerID: string; id: string };
  title?: string; time: { created: number; updated: number };
  location?: { directory?: string }; messages: object[]; pending?: Prompt; approval?: Prompt;
};

export function openCodeFixture(serverName: string, authorization?: string) {
  const sessions = new Map<string, Session>();
  const prompts: (Prompt & { sessionID: string })[] = [];
  const decisions: string[] = [];
  const speech: { input: string; voice: string; model: string }[] = [];
  const instructions = new Map<string, string>();
  const streams = new Set<ReadableStreamDefaultController<Uint8Array>>();
  const encoder = new TextEncoder();
  const event = (type: string, data: object) => encoder.encode(`data: ${JSON.stringify({ type, data })}\n\n`);
  function publish(type: string, data: object) {
    for (const stream of streams) stream.enqueue(event(type, data));
  }
  const firstSentence = 'Here is the first sentence.';
  const fullReply = `${firstSentence} Here is the last sentence.`;
  const workSummary = 'I checked the fixture and found two items.';
  const notes = 'The user is asking about a fixture. Here are the private implementation notes.';
  const frame = (reply: string) => `${notes}\n\n<reply>\n${reply}\n</reply>`;
  const interruptions: string[] = [];
  const catalogLocations: string[] = [];
  const data = (value: unknown) => Response.json({ data: value });
  function complete(session: Session, prompt: Prompt, reply = `${serverName}: ${prompt.text}`) {
    const portable = instructions.has(session.id);
    session.messages.unshift({ type: 'user', id: prompt.id, text: portable ? `${prompt.text}\n\n${conversationReplyFormat}` : prompt.text });
    const response = prompt.text === 'Reply with a misplaced marker' ? `${notes}.<reply>The usable answer survived.`
      : portable && prompt.text !== 'Only internal notes' ? frame(reply) : reply;
    session.messages.unshift({ type: 'assistant', id: `assistant-${prompt.id}`, content: [{ type: 'text', text: response }] });
    session.messages.unshift({ type: 'idle', outcome: 'completed' });
    session.time.updated = Date.now();
    publish('session.execution.succeeded', { sessionID: session.id });
  }

  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (authorization && req.headers.get('authorization') !== authorization) return new Response(null, { status: 401 });
      if (url.pathname === '/api/info') return Response.json({ version: '2.2.6', pid: 1, urls: [], paths: { tmp: '/tmp' } });
      if (url.pathname === '/api/agent') {
        catalogLocations.push(url.searchParams.get('location') ?? '');
        return data([{ id: serverName, name: serverName, mode: 'primary' }]);
      }
      if (url.pathname === '/api/model') return data([{ providerID: 'lab', modelID: 'fixture', name: 'Lab Fixture' }]);
      if (url.pathname === '/api/event') {
        let listener: ReadableStreamDefaultController<Uint8Array>;
        return new Response(new ReadableStream<Uint8Array>({
          start(controller) {
            listener = controller;
            streams.add(controller);
            controller.enqueue(event('server.connected', {}));
          },
          cancel() { streams.delete(listener); }
        }), { headers: { 'Content-Type': 'text/event-stream' } });
      }
      if (url.pathname === '/audio/speech') {
        speech.push(await req.json() as typeof speech[number]);
        return new Response(new Uint8Array([64, 16, 64, 16]));
      }
      if (url.pathname === '/api/session/active') return data(Object.fromEntries(
        [...sessions.values()].filter((session) => session.pending || session.approval).map((session) => [session.id, true])
      ));
      if (url.pathname === '/api/session' && req.method === 'POST') {
        const input = await req.json() as Omit<Session, 'messages' | 'time'>;
        const session = { ...input, messages: [], time: { created: Date.now(), updated: Date.now() } };
        sessions.set(session.id, session);
        return data(session);
      }
      if (url.pathname === '/api/session' && req.method === 'GET') {
        const offset = Number(url.searchParams.get('cursor') ?? 0);
        const limit = Number(url.searchParams.get('limit') ?? 25);
        const ordered = [...sessions.values()].sort((a, b) => b.time.updated - a.time.updated);
        return Response.json({ data: ordered.slice(offset, offset + limit),
          cursor: { next: offset + limit < ordered.length ? String(offset + limit) : null } });
      }
      const instructionPath = url.pathname.match(/^\/api\/experimental\/session\/([^/]+)\/instructions\/entries\/fhone-conversation$/);
      if (req.method === 'PUT' && instructionPath && sessions.has(instructionPath[1])) {
        instructions.set(instructionPath[1], (await req.json() as { value: string }).value);
        return new Response(null, { status: 204 });
      }
      const [, id, action, detail] = url.pathname.match(/^\/api\/session\/([^/]+)(?:\/([^/]+))?(?:\/(.*))?$/) ?? [];
      const session = sessions.get(id);
      if (!session) return new Response(null, { status: 404 });
      if (!action && req.method === 'PATCH') {
        const { title } = await req.json() as { title: string };
        session.title = title;
        return new Response(null, { status: 204 });
      }
      if (!action) return data(session);
      if (action === 'prompt') {
        const incoming = await req.json() as Prompt;
        const suffix = `\n\n${conversationReplyFormat}`;
        const prompt = instructions.has(id) && incoming.text.endsWith(suffix)
          ? { ...incoming, text: incoming.text.slice(0, -suffix.length) } : incoming;
        prompts.push({ sessionID: id, ...prompt });
        publish('session.inbox.delivered', { sessionID: id, inboxID: prompt.id });
        if (prompt.text === 'Wait until interrupted') session.pending = prompt;
        else if (prompt.text === 'Check the fixture') {
          session.pending = prompt;
          for (const id of ['read-first', 'read-second']) {
            publish('session.tool.called', { sessionID: session.id, assistantMessageID: 'work', id, input: {}, executed: false });
          }
        } else if (prompt.text === 'Stream a reply') {
          session.pending = prompt;
          const part = { sessionID: id, assistantMessageID: 'reply', ordinal: 0 };
          publish('session.text.delta', { ...part, delta: notes + '\n\n<rep' });
          publish('session.text.delta', { ...part, delta: 'ly>\n' + firstSentence + ' ' });
          publish('session.tool.called', { sessionID: id, assistantMessageID: 'reply', id: 'fixture-tool', input: {}, executed: false });
        } else if (prompt.text === 'Which persona is active?') {
          const persona = instructions.get(id)?.split('Conversation persona prompt:\n').at(-1);
          complete(session, prompt, `${serverName}: ${persona}`);
        } else if (prompt.text === 'Ask for permission') {
          session.approval = prompt;
          publish('permission.asked', { sessionID: id });
        }
        else complete(session, prompt, prompt.text === 'Only internal notes' ? notes + ' The literal marker is `<reply>`.' : undefined);
        return data(prompt);
      }
      if (action === 'interrupt') {
        interruptions.push(id);
        session.pending = session.approval = undefined;
        return data({});
      }
      if (action === 'permission') {
        if (detail?.endsWith('/reply') && session.approval) {
          const { decision } = await req.json() as { decision: string };
          decisions.push(decision);
          complete(session, session.approval, `${serverName}: ${decision}`);
          session.approval = undefined;
          return new Response(null, { status: 204 });
        }
        return data(session.approval ? [{ id: 'fixture-approval', message: 'Read fixture?', action: 'read', resources: [] }] : []);
      }
      if (action === 'form' || action === 'inbox') return data([]);
      if (action === 'message') return Response.json({ data: session.messages, cursor: {} });
      return new Response(null, { status: 404 });
    }
  });
  function finishReply(id: string, reply = fullReply) {
    const session = sessions.get(id)!;
    const prompt = session.pending!;
    session.pending = undefined;
    publish('session.text.ended', { sessionID: id, assistantMessageID: 'reply', ordinal: 0, text: frame(reply) });
    complete(session, prompt, reply);
  }
  return { server, sessions, prompts, decisions, interruptions, catalogLocations, speech, instructions, notes, firstSentence, fullReply, workSummary, finishReply };
}
