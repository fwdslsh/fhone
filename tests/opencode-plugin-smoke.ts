import { expect } from '@playwright/test';
import { OpenCode } from '@opencode/client';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Profile } from '../packages/protocol/src/index';
import pluginPackage from '../packages/opencode-plugin/package.json';
import { openCodeFixture } from './opencode-fixture';

const binary = process.env.FHONE_TEST_OPENCODE ?? 'opencode';
const archive = resolve(process.env.FHONE_TEST_PLUGIN ?? `packages/opencode-plugin/dist/${pluginPackage.name}-${pluginPackage.version}.tgz`);
const temporary = await mkdtemp(join(tmpdir(), 'fhone-opencode-test-'));
const config = join(temporary, 'config');
const state = join(temporary, 'state');
const workspace = join(temporary, 'workspace');
const alternate = join(temporary, 'alternate');
const env = {
  ...process.env,
  XDG_CONFIG_HOME: config, XDG_DATA_HOME: join(temporary, 'data'), XDG_STATE_HOME: state,
  LOCALAPPDATA: join(temporary, 'data'),
  XDG_CACHE_HOME: join(temporary, 'cache'), OPENCODE_CONFIG_DIR: join(config, 'opencode'),
  OPENCODE_DISABLE_MODELS_FETCH: 'true', OPENCODE_DISABLE_AUTOUPDATE: 'true'
};
let authorization = '';
const fixture = openCodeFixture('plugin-fixture');
const draftPath = join(env.XDG_DATA_HOME, 'fhone', 'speech-setup.json');
const testKey = 'fixture-private-voice-key';
const toolResults: string[] = [];
const setupRequests: string[] = [];
const speechCalls: string[] = [];
let setupAction = 'apply';
const setupFixture = Bun.serve({
  hostname: '127.0.0.1', port: 0,
  async fetch(request) {
    const path = new URL(request.url).pathname;
    setupRequests.push(path);
    if (path === '/audio/speech' || path === '/audio/transcriptions') {
      speechCalls.push(path);
      if (request.headers.get('authorization') !== `Bearer ${testKey}`) return new Response(null, { status: 401 });
      if (path === '/audio/transcriptions') return Response.json({ text: `Synthetic test. ${testKey}` });
      return new Response(Int16Array.from({ length: 24_000 }, (_, index) => Math.round(800 * Math.sin(index / 8))));
    }
    if (path !== '/chat/completions') return new Response(null, { status: 404 });
    const input = await request.json() as {
      messages: { role: string; content?: unknown; tool_calls?: unknown[] }[];
      tools?: { function?: { name: string } }[];
    };
    const completed = input.messages.at(-1)?.role === 'tool';
    let delta: object;
    let finish: string;
    if (completed) {
      toolResults.push(JSON.stringify(input.messages.at(-1)!.content));
      delta = { content: 'The setup tool has replied.' };
      finish = 'stop';
    } else {
      const tool = input.tools?.find(entry => entry.function?.name === 'fhone_setup');
      if (!tool) {
        if (!input.tools?.length) {
          delta = { content: 'fhone setup' };
          finish = 'stop';
        } else {
          const names = input.tools.map(entry => entry.function?.name).join(', ');
          return Response.json({ error: { message: `Missing fhone_setup tool among ${names}` } }, { status: 422 });
        }
      } else {
        delta = { tool_calls: [{
          index: 0, id: 'fhone-setup-call', type: 'function',
          function: { name: tool.function!.name, arguments: JSON.stringify({ action: setupAction }) }
        }] };
        finish = 'tool_calls';
      }
    }
    const chunk = (value: object, reason: string | null) => `data: ${JSON.stringify({
      id: 'fhone-setup-fixture', object: 'chat.completion.chunk', created: 1, model: 'setup-fixture',
      choices: [{ index: 0, delta: value, finish_reason: reason }]
    })}\n\n`;
    return new Response(chunk({ role: 'assistant', ...delta }, null) + chunk({}, finish) + 'data: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } });
  }
});
const log: string[] = [];
let server: Bun.Subprocess<'ignore', 'ignore', 'pipe'> | undefined;
let audio: WebSocket | undefined;

async function install(path: string) {
  const unpack = Bun.spawnSync(['tar', '-xzf', path, '-C', temporary]);
  if (unpack.exitCode !== 0) throw new Error(unpack.stderr.toString());
  await writeFile(join(config, 'opencode', 'opencode.json'), JSON.stringify({
    plugins: [{ package: join(temporary, 'package'), options: { port: 0 } }],
    providers: { fixture: {
      package: '@opencode/ai/providers/openai-compatible',
      settings: { baseURL: setupFixture.url.href, apiKey: 'fixture-chat-key' },
      models: { 'setup-fixture': {} }
    } }
  }));
}

async function launch() {
  log.length = 0;
  const child = Bun.spawn([binary, 'serve', '--service', '--hostname', '127.0.0.1', '--port', '0'], {
    cwd: workspace, env, stdin: 'ignore', stdout: 'ignore', stderr: 'pipe'
  });
  server = child;
  const decoder = new TextDecoder();
  void child.stderr.pipeTo(new WritableStream({ write(chunk) {
    log.push(decoder.decode(chunk));
    if (log.length > 40) log.shift();
  } })).catch(() => {});
  let url = '';
  await expect.poll(async () => {
    try {
      const entry = await Bun.file(join(state, 'opencode', 'service.json')).json() as { url: string; pid: number; password: string };
      if (entry.pid !== child.pid) return false;
      url = entry.url;
      authorization = `Basic ${Buffer.from(`opencode:${entry.password}`).toString('base64')}`;
      return (await fetch(new URL('/api/info', url), { headers: { authorization } })).ok;
    } catch {
      return false;
    }
  }, { timeout: 12000 }).toBe(true);
  return url;
}

async function cli<T>(args: string[]) {
  const command = Bun.spawn([binary, ...args], { cwd: workspace, env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
  const [exit, stdout, stderr] = await Promise.all([
    command.exited, new Response(command.stdout).text(), new Response(command.stderr).text()
  ]);
  expect(exit, stderr).toBe(0);
  return JSON.parse(stdout) as T;
}

async function stop() {
  if (!server) return;
  const child = server;
  server = undefined;
  child.kill('SIGTERM');
  const deadline = setTimeout(() => child.kill('SIGKILL'), 10000);
  try {
    await child.exited;
  } finally {
    clearTimeout(deadline);
  }
}

async function rpc<T>(upstream: string, method: string, directory?: string) {
  const target = new URL(`/api/rpc/fhone/${method}`, upstream);
  if (directory) target.searchParams.set('location[directory]', directory);
  let parsed: { output?: T } | undefined;
  await expect.poll(async () => {
    const result = await fetch(target, {
      method: 'POST', headers: { authorization, 'content-type': 'application/json' },
      body: '{}'
    });
    parsed = await result.json() as typeof parsed;
    return result.ok ? 'ready' : `${result.status} ${JSON.stringify(parsed)}`;
  }, { timeout: 12_000 }).toBe('ready');
  if (!parsed?.output) throw new Error('OpenCode RPC returned no result.');
  return parsed.output;
}

type Bootstrap = {
  projectInstances: Record<string, string>;
  instances: { id: string; url: string }[];
  profiles: { id: string; profile: Profile }[];
};

async function agentSetup(upstream: string) {
  const client = OpenCode.make({ baseUrl: upstream, headers: { authorization } });
  const run = async (action: string) => {
    setupAction = action;
    const session = await client.session.create({
      location: { directory: workspace }, model: { providerID: 'fixture', id: 'setup-fixture' }
    });
    const before = toolResults.length;
    await client.session.prompt({ sessionID: session.id, text: 'Set up fhone using its tool.' });
    return {
      sessionID: session.id,
      result: async (pattern: RegExp) => {
        await expect.poll(() => toolResults[before] ?? '', { timeout: 12_000 }).toMatch(pattern).catch(async error => {
          const messages = await client.message.list({ sessionID: session.id });
          console.error('Setup model requests:', setupRequests, messages.data.map(message =>
            message.type === 'assistant' ? { finish: message.finish, error: message.error } : message.type));
          throw error;
        });
        expect(toolResults[before]).not.toContain(testKey);
        expect(toolResults[before]).not.toContain('#pair=');
        expect(toolResults[before]).not.toContain('UklGR');
      }
    };
  };
  const created = await run('apply');
  await created.result(/private setup template/);
  if (process.platform !== 'win32') expect((await stat(draftPath)).mode & 0o777).toBe(0o600);
  expect(speechCalls).toHaveLength(0);
  const draft = {
    stt: { url: setupFixture.url.href, model: 'fixture-model', token: testKey },
    tts: { url: setupFixture.url.href, model: 'fixture-model', token: testKey },
    voice: 'setup-voice'
  };
  await writeFile(draftPath, JSON.stringify({ ...draft, stt: { ...draft.stt, token: 'bad-key' } }));
  await (await run('check')).result(/Transcription rejected the credentials/);
  await writeFile(draftPath, JSON.stringify(draft));
  const beforeApproval = speechCalls.length;
  const decide = async (sessionID: string, decision: 'reject' | 'once') => {
    await expect.poll(async () => (await client.permission.list({ sessionID })).length, { timeout: 12_000 }).toBe(1);
    expect(speechCalls).toHaveLength(beforeApproval);
    const [permission] = await client.permission.list({ sessionID });
    expect(permission.action).toBe('fhone_setup_apply');
    await client.permission.reply({ sessionID, requestID: permission.id, decision });
  };
  await decide((await run('apply')).sessionID, 'reject');
  const applied = await run('apply');
  await decide(applied.sessionID, 'once');
  await applied.result(/default profile is configured/);
  await (await run('apply')).result(/default profile is configured/);
  expect(speechCalls).toHaveLength(beforeApproval + 2);
}

try {
  await Promise.all([mkdir(join(config, 'opencode'), { recursive: true }), mkdir(workspace), mkdir(alternate)]);
  await install(archive);
  let upstream = await launch();
  const rejected = await fetch(new URL('/api/rpc/fhone/pair', upstream), {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}'
  });
  expect(rejected.status).toBe(401);
  await cli(['api', 'GET', '/api/plugin']);
  await rpc<{ url: string }>(upstream, 'status');
  await agentSetup(upstream);
  const { output: { code, url, pairUrl } } = await cli<{ output: { code: string; url: string; pairUrl: string } }>([
    'api', 'POST', '/api/rpc/fhone/pair', '--data', '{}'
  ]);
  expect(new URL(pairUrl).hash).toBe(`#pair=${code}`);
  expect(new URL(pairUrl).origin).toBe(new URL(url).origin);
  const secondLocation = await rpc<{ url: string }>(upstream, 'status', alternate);
  expect(secondLocation.url).toBe(url);
  expect((await fetch(new URL('/readyz', url))).status).toBe(200);
  const html = await (await fetch(url)).text();
  const script = html.match(/src="([^"]+\.js)"/)?.[1];
  expect(script).toBeTruthy();
  expect((await fetch(new URL(script!, url))).status).toBe(200);

  function pair() {
    return fetch(new URL('/api/pair', url), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code, name: 'Plugin test device' })
    });
  }
  const device = await pair();
  expect(device.status).toBe(201);
  const { token } = await device.json() as { token: string };
  expect((await pair()).status).toBe(401);
  async function get<T>(path: string, gateway = url): Promise<T> {
    const result = await fetch(new URL(path, gateway), { headers: { authorization: `Bearer ${token}` } });
    expect(result.status).toBe(200);
    return result.json() as Promise<T>;
  }
  async function save<T>(path: string, input: object, method = 'POST'): Promise<T> {
    const result = await fetch(new URL(path, url), {
      method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(input)
    });
    const json = await result.json();
    expect(result.ok, JSON.stringify(json)).toBe(true);
    return json as T;
  }
  const initial = await get<Bootstrap>('/api/bootstrap');
  expect(initial.profiles.find(({ id }) => id === 'default')?.profile.voice.voice).toBe('setup-voice');
  expect(initial.projectInstances.default).toBe('local');
  expect(initial.instances.find(({ id }) => id === 'local')?.url).toBe(new URL(upstream).href);
  const instance = await save<{ id: string }>('/api/opencode-instances', {
    name: 'Fixture', url: fixture.server.url.href, auth: { type: 'none' }
  });
  const endpoint = { url: fixture.server.url.href, model: 'fixture-model' };
  const voice = await save<{ id: string }>('/api/voice-providers', {
    name: 'Fixture voice', stt: endpoint, tts: endpoint, voice: 'fixture-voice'
  });
  const profile = initial.profiles.find(({ id }) => id === 'default')!.profile;
  await save('/api/profiles/default', {
    ...profile, voice: { provider: voice.id, voice: 'fixture-voice' },
    delegation: { ...profile.delegation, instanceId: instance.id }
  }, 'PUT');

  const socketUrl = new URL('/ws', url);
  socketUrl.protocol = 'ws:';
  audio = new WebSocket(socketUrl, { headers: { origin: new URL(url).origin } } as never);
  audio.binaryType = 'arraybuffer';
  const events: { type: string; payload?: Record<string, unknown> }[] = [];
  let pcm = false;
  const socket = audio;
  socket.addEventListener('open', () => socket.send(JSON.stringify({ v: 1, type: 'hello', token, lastSeq: 0 })));
  socket.addEventListener('message', ({ data }) => {
    if (typeof data === 'string') events.push(JSON.parse(data));
    else pcm ||= data instanceof ArrayBuffer && data.byteLength > 1;
  });
  const send = (type: string, body = {}) => socket.send(JSON.stringify({ v: 1, type, ...body }));
  const wait = (type: string) => expect.poll(
    () => [...events].reverse().find((event) => event.type === type || event.type === 'error'),
    { timeout: 12_000 }
  ).toMatchObject({ type });
  await wait('replay.ready');
  send('session.start', { audio: true });
  await wait('session.started');
  send('input.text', { text: 'Check the installed plugin' });
  await expect.poll(() => fixture.speech.at(-1)?.voice, { timeout: 12_000 }).toBe('fixture-voice');
  await expect.poll(() => pcm).toBe(true);
  socket.close();

  await stop();
  upstream = await launch();
  const restarted = await rpc<{ url: string }>(upstream, 'status');
  expect(await (await fetch(restarted.url)).text()).toContain('<title>fhone by fwdslsh</title>');
  const after = await get<Bootstrap>('/api/bootstrap', restarted.url);
  expect(after.instances.some(({ id }) => id === instance.id)).toBe(true);
  expect(after.profiles.find(({ id }) => id === 'default')?.profile.voice.voice).toBe('fixture-voice');
  console.log('Verified packaged OpenCode agent setup, approval and rejection, private credentials, pairing, WASM audio, and persistence after restart.');
} catch (error) {
  console.error(log.join('').slice(-7000));
  throw error;
} finally {
  audio?.close();
  await stop();
  await fixture.server.stop(true);
  await setupFixture.stop(true);
  await rm(temporary, { recursive: true, force: true });
}
