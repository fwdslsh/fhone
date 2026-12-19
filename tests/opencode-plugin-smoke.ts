import { _electron, expect } from '@playwright/test';
import { OpenCode } from '@opencode/client';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { Profile } from '../packages/protocol/src/index';
import pluginPackage from '../packages/opencode-plugin/package.json';
import { openCodeFixture } from './opencode-fixture';

const binary = process.env.FHONE_TEST_OPENCODE ?? 'opencode';
const manual = process.env.FHONE_TEST_MANUAL === '1';
const speechModels = process.env.FHONE_TEST_SPEECH_MODELS;
const archive = resolve(process.env.FHONE_TEST_PLUGIN ?? `packages/opencode-plugin/dist/${pluginPackage.name}-${pluginPackage.version}.tgz`);
const temporary = await mkdtemp(join(process.env.FHONE_TEST_TMP ?? tmpdir(), 'fhone-opencode-test-'));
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
const testKey = 'fixture-private-voice-key';
const sample = manual && Bun.which('ffmpeg') ? Bun.spawnSync([
  'ffmpeg', '-nostdin', '-hide_banner', '-loglevel', 'error',
  '-f', 'lavfi', '-i', 'flite=text=Hello. This is the fhone setup test.',
  '-ac', '1', '-ar', '24000', '-f', 's16le', 'pipe:1'
], { stdout: 'pipe', stderr: 'ignore' }).stdout : undefined;
const toolResults: string[] = [];
const setupRequests: string[] = [];
const speechCalls: string[] = [];
const setupFixture = Bun.serve({
  hostname: '127.0.0.1', port: 0,
  async fetch(request) {
    const path = new URL(request.url).pathname;
    setupRequests.push(path);
    if (path === '/audio/speech' || path === '/audio/transcriptions') {
      speechCalls.push(path);
      if (request.headers.get('authorization') !== `Bearer ${testKey}`) return new Response(null, { status: 401 });
      if (path === '/audio/transcriptions') return Response.json({
        text: manual ? 'Hello from the setup test.' : `Synthetic test. ${testKey}`
      });
      return new Response(sample?.length ? Uint8Array.from(sample) :
        Int16Array.from({ length: 24_000 }, (_, index) => Math.round(800 * Math.sin(index / 8))));
    }
    if (path !== '/chat/completions') return new Response(null, { status: 404 });
    const input = await request.json() as {
      messages: { role: string; content?: unknown; tool_calls?: unknown[] }[];
      tools?: { function?: { name: string } }[];
      stream?: boolean;
    };
    const completed = input.messages.at(-1)?.role === 'tool';
    let delta: object;
    let finish: string;
    if (input.messages.some(entry => entry.role === 'user' && JSON.stringify(entry.content).includes('This is a microphone test'))) {
      if (!input.stream) return Response.json({
        id: 'fhone-voice-preview', object: 'chat.completion', created: 1, model: 'setup-fixture',
        choices: [{ index: 0, message: { role: 'assistant', content: 'I can hear you clearly.' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 30, completion_tokens: 6, total_tokens: 36 }
      });
      delta = { content: 'I can hear you clearly.' };
      finish = 'stop';
    } else if (completed) {
      toolResults.push(JSON.stringify(input.messages.at(-1)!.content));
      delta = { content: 'The setup tool has replied.' };
      finish = 'stop';
    } else if (manual && !input.messages.some(entry => entry.role === 'user' &&
        JSON.stringify(entry.content).includes('Set up fhone using its tool.'))) {
      delta = { content: '<reply>Hello from the clean fhone test.</reply>' };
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
          function: { name: tool.function!.name, arguments: '{}' }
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
    model: 'fixture/setup-fixture',
    ...(speechModels ? {} : { plugins: [{ package: join(temporary, 'package'), options: { port: 0 } }] }),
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

async function agentSetup(upstream: string, instanceId: string) {
  const client = OpenCode.make({ baseUrl: upstream, headers: { authorization } });
  const session = await client.session.create({
    location: { directory: workspace }, model: { providerID: 'fixture', id: 'setup-fixture' }
  });
  await client.session.prompt({ sessionID: session.id, text: 'Set up fhone using its tool.' });
  const link = `fhone://setup?instance=${instanceId}`;
  await expect.poll(() => toolResults[0] ?? '', { timeout: 12_000 }).toContain(link);
  for (const forbidden of [testKey, '#pair=', 'speech-setup.json']) expect(toolResults[0]).not.toContain(forbidden);
  expect(speechCalls).toHaveLength(0);
  expect(await Bun.file(join(env.XDG_DATA_HOME, 'fhone', 'speech-setup.json')).exists()).toBe(false);
  return link;
}

const sendSetup = async (upstream: string, input: object, auth = authorization) => {
  return fetch(new URL('/api/rpc/fhone/setup', upstream), {
    method: 'POST', headers: { authorization: auth, 'content-type': 'application/json' },
    body: JSON.stringify({ input })
  });
};

async function finishSetup(upstream: string, instanceId: string, link: string) {
  const call = async (input: object) => {
    const response = await sendSetup(upstream, { instanceId, ...input });
    const body = await response.json();
    expect(response.ok, JSON.stringify(body)).toBe(true);
    expect(body.output).toBeTruthy();
    return body.output;
  };
  const endpoint = { url: setupFixture.url.href, model: 'fixture-model', token: testKey };
  const draft = { stt: endpoint, tts: endpoint, voice: 'setup-voice' };
  expect((await sendSetup(upstream, { action: 'finish', instanceId }, '')).status).toBe(401);
  expect((await call({ action: 'finish' })).issue).toContain('Test');
  expect((await call({ action: 'finish', instanceId: crypto.randomUUID() })).issue).toContain('different');
  const failed = await call({ action: 'preview', connection: { ...draft, stt: { ...endpoint, token: 'bad-key' } } });
  expect(failed.transcriptionIssue).toMatch(/rejected the credentials/);
  expect(failed.verification).toBeUndefined();

  const electron = process.env.FHONE_TEST_ELECTRON;
  if (!electron) {
    const model = { providerID: 'fixture', id: 'setup-fixture' };
    const checked = await call({ action: 'preview', connection: draft, model });
    expect(checked.verification).toBeTruthy();
    expect((await call({ action: 'finish', connection: { ...draft, voice: 'changed' }, verification: checked.verification, model })).issue).toContain('Test');
    expect((await call({ action: 'finish', connection: draft, verification: checked.verification })).issue).toContain('Test');
    expect((await call({ action: 'finish', connection: draft, verification: checked.verification, model })).code).toMatch(/^[0-9A-F]{10}$/);
    return;
  }

  const app = await _electron.launch({ executablePath: electron, args: [resolve('packages/desktop'), link], env });
  try {
    const setup = await app.firstWindow();
    await expect(setup.getByRole('heading', { name: 'Choose your voice services' })).toBeVisible();
    await expect(setup.getByRole('button', { name: 'Host fhone with Docker' })).toBeHidden();
    await expect(setup.getByLabel('OpenCode address')).toBeHidden();
    const nextStep = setup.getByRole('button', { name: 'Continue', exact: true });
    await setup.getByRole('radio', { name: 'Use my own speech services' }).check();
    await setup.getByLabel('Speech service base URL').fill(endpoint.url);
    await setup.getByLabel('Transcription model ID').fill(endpoint.model);
    await setup.getByLabel('Speech service API key').fill(testKey);
    await setup.getByLabel('Speech model ID').fill(endpoint.model);
    await setup.getByLabel('Default voice ID').fill(draft.voice);
    await nextStep.click();
    const finish = setup.getByRole('button', { name: 'Finish', exact: true });
    await expect(finish).toBeHidden();
    await setup.getByRole('button', { name: 'Test and preview' }).click();
    await expect(setup.getByText('Transcription verified.')).toBeVisible();
    await expect(setup.getByLabel('Voice preview', { exact: true })).toHaveAttribute('src', /^blob:/);
    await expect(setup.getByText(testKey, { exact: false })).toHaveCount(0);
    await expect(finish).toBeEnabled();
    const next = app.waitForEvent('window');
    await finish.click();
    const voice = await next;
    await expect(voice.getByRole('button', { name: 'Start conversation' })).toBeEnabled();
    await expect(voice.getByLabel('Pairing code')).toHaveCount(0);
    const pairedDevices = () => voice.evaluate(async () => {
      const token = localStorage.getItem('assistant.device-token');
      const result = await fetch('/api/devices', { headers: { authorization: `Bearer ${token}` } });
      return (await result.json()).length;
    });
    expect(await pairedDevices()).toBe(1);
    await voice.evaluate(() => { location.hash = 'devices'; });
    await expect(voice.getByRole('heading', { name: 'Paired devices' })).toBeVisible();
    const reopened = app.waitForEvent('window');
    await app.evaluate(({ app }, launch) => app.emit('second-instance', {}, [launch]), link);
    const wizard = await reopened;
    await wizard.getByRole('button', { name: 'Open fhone', exact: true }).click();
    await expect(voice.getByRole('button', { name: 'Start conversation' })).toBeEnabled();
    expect(await pairedDevices()).toBe(1);
  } finally {
    await app.close();
  }

  const remote = await _electron.launch({ executablePath: electron, args: [resolve('packages/desktop')],
    env: { ...env, XDG_CONFIG_HOME: join(temporary, 'remote-desktop') } });
  try {
    const wizard = await remote.firstWindow();
    await wizard.getByRole('button', { name: 'Connect to an existing setup' }).click();
    await wizard.getByRole('button', { name: 'OpenCode on another computer' }).click();
    await wizard.getByLabel('OpenCode address').fill(upstream);
    await wizard.getByLabel('OpenCode password').fill('incorrect-password');
    const connect = wizard.getByRole('button', { name: 'Connect to OpenCode' });
    await connect.click();
    await expect(wizard.getByRole('alert')).toContainText('OpenCode rejected the connection');
    await expect(wizard.getByLabel('OpenCode address')).toHaveValue(upstream);
    const registration = await Bun.file(join(state, 'opencode', 'service.json')).json() as { password: string };
    await wizard.getByLabel('OpenCode password').fill(registration.password);
    await connect.click();
    await expect(wizard.getByRole('heading', { name: 'Ready to connect' })).toBeVisible();
    await expect(wizard.getByRole('button', { name: 'Test and preview' })).toBeHidden();
    const opened = remote.waitForEvent('window');
    await wizard.getByRole('button', { name: 'Open fhone', exact: true }).click();
    await expect((await opened).getByRole('button', { name: 'Start conversation' })).toBeEnabled();
  } finally {
    await remote.close();
  }
}


async function manualSetup(link: string) {
  const executablePath = process.env.FHONE_TEST_ELECTRON;
  if (!executablePath) throw new Error('The manual test needs the packaged desktop executable.');
  const app = await _electron.launch({ executablePath, args: [link], env });
  const quit = () => void app.close().catch(() => {});
  process.once('SIGINT', quit);
  process.once('SIGTERM', quit);
  try {
    await expect((await app.firstWindow()).getByRole('heading', { name: 'Choose your voice services' })).toBeVisible();
    console.log(`
The agent’s link opened the fhone setup window for the disposable OpenCode instance.

  Speech service base URL            ${setupFixture.url.href}
  Speech service API key             ${testKey}
  Transcription and speech model ID  fixture-model
  Default voice ID                   setup-voice

Select Use my own speech services and enter those values. Then select Continue, Test and preview, and Finish.
Fhone should open Voice already paired.
${sample?.length ? 'The preview uses a local synthesized test phrase.' : 'The preview uses a brief tone.'}
You can also type a message in Transcript or try your microphone. The fixture
returns canned text so you can verify the flow without connecting a real provider.

Quit fhone from its tray icon or press Ctrl+C here to remove the test instance.
`);
    await app.waitForEvent('close', { timeout: 0 });
  } finally {
    process.removeListener('SIGINT', quit);
    process.removeListener('SIGTERM', quit);
    await app.close().catch(() => {});
  }
}

async function firstRunWithLocalSpeech(upstream: string, models: string) {
  const electron = process.env.FHONE_TEST_ELECTRON;
  if (!electron) throw new Error('Provide the desktop executable in FHONE_TEST_ELECTRON.');
  const moonshine = 'sherpa-onnx-moonshine-tiny-en-quantized-2026-02-27';
  const pocket = 'sherpa-onnx-pocket-tts-int8-2026-01-26';
  const data = join(config, 'fhone');
  const speech = join(data, 'speech');
  await mkdir(speech, { recursive: true });
  await symlink(join(models, moonshine), join(speech, moonshine));
  await symlink(join(models, pocket), join(speech, pocket));
  const client = OpenCode.make({ baseUrl: upstream, headers: { authorization } });
  const sessionCount = () => client.session.list({ limit: 25 }).then(result => result.data.length);
  const before = await sessionCount();
  const args = [resolve('packages/desktop'), '--use-fake-device-for-media-stream',
    `--use-file-for-fake-audio-capture=${join(models, moonshine, 'test_wavs', '0.wav')}`];
  const launchDesktop = () => _electron.launch({ executablePath: electron, args, env: {
    ...env, HOME: temporary, PATH: `${dirname(binary)}:${process.env.PATH ?? ''}`
  } });
  const app = await launchDesktop();
  let reopened;
  try {
    const wizard = await app.firstWindow();
    await wizard.getByRole('button', { name: 'Use your OpenCode', exact: true }).click();
    await expect(wizard.getByRole('radio', { name: 'On this computer' })).toBeChecked();
    await expect(wizard.getByLabel('Speech service API key')).toBeHidden();
    await wizard.getByRole('button', { name: 'Continue', exact: true }).click();
    await wizard.getByRole('button', { name: 'Try speaking' }).click();
    await expect(wizard.getByText('Listening for up to eight seconds.', { exact: false })).toBeVisible();
    const checks = wizard.getByRole('region', { name: 'Connection test results' });
    await expect(checks).toBeVisible({ timeout: 35_000 });
    await expect(checks).toContainText('OpenCode replied “I can hear you clearly.”');
    await expect(wizard.getByText(/Heard .*your country/)).toBeVisible();
    await expect.poll(() => wizard.getByLabel('Voice preview', { exact: true }).evaluate((audio: HTMLAudioElement) => audio.duration)).toBeGreaterThan(.5);
    expect(await sessionCount()).toBe(before);
    expect(await Bun.file(join(data, 'gateway.json')).exists()).toBe(false);
    expect(speechCalls).toHaveLength(0);
    const opened = app.waitForEvent('window');
    await wizard.getByRole('button', { name: 'Finish', exact: true }).click();
    const paired = await opened;
    await paired.getByRole('button', { name: 'Pair device' }).click();
    await expect(paired.getByRole('button', { name: 'Start conversation' })).toBeEnabled();
    const { port, token } = await Bun.file(join(speech, 'connection.json')).json();
    const modelsUrl = `http://127.0.0.1:${port}/v1/models`;
    expect((await fetch(modelsUrl)).status).toBe(401);
    await app.close();
    reopened = await launchDesktop();
    await expect((await reopened.firstWindow()).getByRole('button', { name: 'Start conversation' })).toBeEnabled();
    expect((await fetch(modelsUrl, { headers: { authorization: `Bearer ${token}` } })).ok).toBe(true);
    console.log('Verified automatic OpenCode detection, real local speech and microphone round trip before pairing, plugin installation, pairing, and local speech after restart.');
  } finally {
    await reopened?.close();
    await app.close().catch(() => {});
    await Bun.spawn([binary, 'service', 'stop'], { cwd: workspace, env, stdout: 'ignore', stderr: 'ignore' }).exited;
  }
}

async function main() {
  await Promise.all([mkdir(join(config, 'opencode'), { recursive: true }), mkdir(workspace), mkdir(alternate)]);
  await install(archive);
  let upstream = await launch();
  if (speechModels) return firstRunWithLocalSpeech(upstream, speechModels);
  const rejected = await fetch(new URL('/api/rpc/fhone/pair', upstream), {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}'
  });
  expect(rejected.status).toBe(401);
  await cli(['api', 'GET', '/api/plugin']);
  const status = await rpc<{ url: string; instanceId: string; setup: string }>(upstream, 'status');
  expect(status.setup).toBe('configure');
  const link = await agentSetup(upstream, status.instanceId);
  if (manual) {
    await manualSetup(link);
    return;
  }
  await finishSetup(upstream, status.instanceId, link);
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
    delegation: { ...profile.delegation, instanceId: instance.id, models: undefined }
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
  console.log('Verified the agent setup handoff, protected RPC, private credentials, pairing, WASM audio, and persistence after restart.');
}

try {
  await main();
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
