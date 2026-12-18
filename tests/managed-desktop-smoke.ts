import { _electron, expect, type ElectronApplication } from '@playwright/test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const temporary = await mkdtemp(join(tmpdir(), 'fhone-managed-desktop-'));
const appData = join(temporary, 'fhone');
const managed = join(appData, 'managed');
const registration = join(managed, 'state', 'opencode', 'service.json');
const desktopRequire = createRequire(resolve('packages/desktop/package.json'));
const key = 'local-fixture-key';
const reply = 'The dedicated assistant is working.';
const speech: string[] = [];
const provider = Bun.serve({
  hostname: '127.0.0.1', port: 0,
  async fetch(request) {
    if (request.headers.get('authorization') !== `Bearer ${key}`) return new Response(null, { status: 401 });
    const path = new URL(request.url).pathname;
    if (path === '/audio/transcriptions') return Response.json({ text: 'The fixture heard the voice preview.' });
    if (path === '/audio/speech') {
      speech.push((await request.json() as { input: string }).input);
      return new Response(Int16Array.from({ length: 24_000 }, (_, index) => Math.round(900 * Math.sin(index / 11))));
    }
    if (path !== '/chat/completions') return new Response(null, { status: 404 });
    const input = await request.json() as { messages: { role: string; content: unknown }[] };
    const text = input.messages.some(message => message.role === 'user' && JSON.stringify(message.content).includes('Check the dedicated assistant'))
      ? `<reply>${reply}</reply>` : 'Dedicated conversation';
    const chunk = (delta: object, reason: string | null) => `data: ${JSON.stringify({
      id: 'managed-test', object: 'chat.completion.chunk', created: 1, model: 'test-model',
      choices: [{ index: 0, delta, finish_reason: reason }]
    })}\n\n`;
    return new Response(chunk({ role: 'assistant', content: text }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } });
  }
});

let application: ElectronApplication | undefined;
async function launch() {
  application = await _electron.launch({
    executablePath: process.env.FHONE_TEST_ELECTRON ?? desktopRequire('electron'),
    args: [resolve('packages/desktop'), '--use-fake-device-for-media-stream'],
    env: { ...process.env, XDG_CONFIG_HOME: temporary, PATH: '/usr/bin:/bin' }
  });
  return application.firstWindow();
}

async function service() {
  return JSON.parse(await readFile(registration, 'utf8')) as { pid: number; url: string; password: string };
}

async function expectStopped(origin: string) {
  await expect.poll(() => fetch(origin, { signal: AbortSignal.timeout(1000) }).then(() => false, () => true)).toBe(true);
}

try {
  const config = join(managed, 'config', 'opencode');
  await mkdir(config, { recursive: true });
  await writeFile(join(config, 'opencode.json'), JSON.stringify({
    model: 'test/test-model', providers: { test: {
      package: '@opencode/ai/providers/openai-compatible', settings: { baseURL: provider.url.origin, apiKey: key },
      models: { 'test-model': {} }
    } }
  }));
  const setup = await launch();
  await setup.getByRole('radio', { name: 'Run on this computer' }).check();
  await expect(setup.getByText('Dedicated OpenCode is ready', { exact: false })).toBeVisible({ timeout: 30_000 });
  await expect(setup.getByLabel('OpenCode Console API key')).toBeVisible();
  await expect(setup.getByLabel('Speech base URL', { exact: true })).toBeHidden();
  const first = await service();
  expect(new URL(first.url).hostname).toBe('127.0.0.1');
  expect((await fetch(new URL('/api/info', first.url))).status).toBe(401);
  await setup.getByLabel('Use my own speech services').check();
  await setup.getByLabel('Transcription base URL').fill(provider.url.origin);
  await setup.getByLabel('Transcription model ID').fill('test-model');
  await setup.getByLabel('Transcription API key').fill(key);
  await setup.getByLabel('Speech base URL', { exact: true }).fill(provider.url.origin);
  await setup.getByLabel('Speech model ID').fill('test-model');
  await setup.getByLabel('Speech API key').fill(key);
  await setup.getByLabel('Default voice ID').fill('test-voice');
  await setup.getByRole('button', { name: 'Test and preview' }).click();
  await expect(setup.getByText('Transcription verified.')).toBeVisible();
  await expect(setup.locator('audio')).toHaveAttribute('src', /^blob:/);
  const next = application!.waitForEvent('window');
  await setup.getByRole('button', { name: 'Finish', exact: true }).click();
  const voice = await next;
  await expect(voice.getByRole('button', { name: 'Start conversation' })).toBeEnabled();
  await expect(voice.getByLabel('Pairing code')).toHaveCount(0);
  const origin = new URL(voice.url()).origin;
  const token = await voice.evaluate(() => localStorage.getItem('assistant.device-token'));
  expect(token).toMatch(/^[\w-]{43}$/);
  await voice.getByRole('button', { name: 'Start conversation' }).click();
  await expect(voice.getByText('Mic live', { exact: true })).toBeVisible();
  await voice.getByRole('button', { name: 'Open transcript' }).click();
  await voice.getByLabel('Message', { exact: true }).fill('Check the dedicated assistant');
  await voice.getByRole('button', { name: 'Send message' }).click();
  await expect(voice.getByText(reply, { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => speech.some(text => text.includes(reply))).toBe(true);

  await application!.close();
  await Promise.all([expectStopped(origin), expectStopped(first.url)]);
  const reopened = await launch();
  await expect(reopened.getByRole('button', { name: 'Start conversation' })).toBeEnabled({ timeout: 30_000 });
  expect(new URL(reopened.url()).origin).toBe(origin);
  expect(await reopened.evaluate(() => localStorage.getItem('assistant.device-token'))).toBe(token);
  const restarted = await service();
  expect(restarted.pid).not.toBe(first.pid);
  const result = await fetch(new URL('/api/opencode-instances/local/sessions', origin), {
    headers: { Authorization: `Bearer ${token}` }
  });
  expect(result.status).toBe(200);
  expect((await result.json()).sessions).not.toHaveLength(0);

  const status = await fetch(new URL('/api/rpc/fhone/status', restarted.url), {
    method: 'POST', headers: { 'Content-Type': 'application/json',
      Authorization: `Basic ${Buffer.from(`opencode:${restarted.password}`).toString('base64')}` }, body: '{}'
  });
  const { output } = await status.json();
  const handoff = application!.waitForEvent('window');
  await application!.evaluate(({ app }, link) => app.emit('second-instance', {}, [link]),
    `fhone://setup?instance=${output.instanceId}`);
  const wizard = await handoff;
  await wizard.getByRole('button', { name: 'Open fhone' }).click();
  await expect(reopened.getByRole('button', { name: 'Start conversation' })).toBeEnabled();
  await expect.poll(() => application!.windows().length).toBe(1);
  expect((await fetch(origin)).ok).toBe(true);
  console.log('Verified dedicated startup, private OpenCode authentication, voice preview, automatic pairing, chat to speech, shutdown, and restart.');
} finally {
  await application?.close();
  await provider.stop(true);
  await rm(temporary, { recursive: true, force: true });
}
