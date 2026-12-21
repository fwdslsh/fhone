import { _electron, chromium, expect, type Browser, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { OpenCode } from '@opencode/client';
import { Service } from '@opencode/client/service';
import { execFileSync } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { request as proxyRequest } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, extname, join, resolve } from 'node:path';

const temporary = await mkdtemp(join(tmpdir(), 'fhone-managed-desktop-'));
const appData = join(temporary, 'fhone');
const managed = join(appData, 'managed');
const registration = join(managed, 'state', 'opencode', 'service.json');
const desktopRequire = createRequire(resolve('packages/desktop/package.json'));
const key = 'local-fixture-key';
const playbackKey = 'fixture-playback-key';
const externalKey = 'saved-fixture-key';
const localModels = process.env.FHONE_TEST_SPEECH_MODELS;
const voiceSample = localModels && process.env.FHONE_TEST_VOICE_SAMPLE;
const moonshine = 'sherpa-onnx-moonshine-tiny-en-quantized-2026-02-27';
const reply = 'The dedicated assistant is working.';
const speech: string[] = [];
let rejectChat = false;
let setupPrompts = 0;
const provider = Bun.serve({
  hostname: '127.0.0.1', port: 0,
  async fetch(request) {
    const path = new URL(request.url).pathname;
    const expectedKey = path === '/chat/completions' ? externalKey : path.startsWith('/playback/') ? playbackKey : key;
    if (request.headers.get('authorization') !== `Bearer ${expectedKey}`) return new Response(null, { status: 401 });
    if (path === '/models') return Response.json({ data: [{ id: 'first' }, { id: 'second' }] });
    if (path === '/audio/transcriptions') return Response.json({ text: 'The fixture heard the voice preview.' });
    if (path === '/playback/audio/speech') {
      speech.push((await request.json() as { input: string }).input);
      return new Response(Int16Array.from({ length: 24_000 }, (_, index) => Math.round(900 * Math.sin(index / 11))));
    }
    if (path !== '/chat/completions') return new Response(null, { status: 404 });
    const input = await request.json() as { stream?: boolean; messages: { role: string; content: unknown }[] };
    const preview = input.messages.some(message => JSON.stringify(message.content).includes('This is a microphone test'));
    const setupCheck = input.messages.some(message => JSON.stringify(message.content).includes('This is a setup check'));
    if (setupCheck) setupPrompts++;
    if (rejectChat) return Response.json({ error: { message: 'Invalid API key', type: 'invalid_request_error' } }, { status: 401 });
    if ((preview || setupCheck) && !input.stream) {
      return Response.json({
        id: 'managed-preview', object: 'chat.completion', created: 1, model: 'test-model',
        choices: [{ index: 0, message: { role: 'assistant', content: 'I can hear you clearly.' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 20, completion_tokens: 6, total_tokens: 26 }
      });
    }
    const text = preview || setupCheck ? 'I can hear you clearly.' : input.messages.some(message => message.role === 'user' && JSON.stringify(message.content).includes('Check the dedicated assistant'))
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
let phone: Browser | undefined;
let proxy: ReturnType<typeof createHttpsServer> | undefined;
let proxyTarget: string;
let httpsArgs: string[] = [];

async function startProxy() {
  const keyPath = join(temporary, 'proxy.key');
  const certPath = join(temporary, 'proxy.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
    '-days', '1', '-subj', '/CN=fhone.test', '-addext', 'subjectAltName=DNS:fhone.test', '-keyout', keyPath, '-out', certPath], { stdio: 'ignore' });
  const cert = await readFile(certPath);
  const publicKey = new X509Certificate(cert).publicKey.export({ type: 'spki', format: 'der' });
  const fingerprint = createHash('sha256').update(publicKey).digest('base64');
  httpsArgs = ['--host-resolver-rules=MAP fhone.test 127.0.0.1', `--ignore-certificate-errors-spki-list=${fingerprint}`];
  const forward = (incoming: import('node:http').IncomingMessage) => proxyRequest(new URL(incoming.url!, proxyTarget), {
    method: incoming.method, headers: { ...incoming.headers, 'x-forwarded-proto': 'https' }
  });
  const server = createHttpsServer({ cert, key: await readFile(keyPath) }, (incoming, response) => {
    const upstream = forward(incoming);
    upstream.on('response', result => {
      response.writeHead(result.statusCode!, result.headers);
      result.pipe(response);
    });
    upstream.on('error', () => response.writeHead(502).end());
    incoming.pipe(upstream);
  });
  server.on('upgrade', (incoming, client, first) => {
    const upstream = forward(incoming);
    upstream.on('upgrade', (result, socket, remainder) => {
      client.write(`HTTP/1.1 101 Switching Protocols\r\n${Object.entries(result.headers).map(([name, value]) => `${name}: ${value}`).join('\r\n')}\r\n\r\n`);
      if (remainder.length) client.write(remainder);
      if (first.length) socket.write(first);
      client.on('close', () => socket.destroy());
      socket.on('close', () => client.destroy());
      client.pipe(socket).pipe(client);
    });
    upstream.on('response', () => client.destroy());
    upstream.on('error', () => client.destroy());
    upstream.end();
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  proxy = server;
  return `https://fhone.test:${(server.address() as import('node:net').AddressInfo).port}`;
}

async function launch() {
  const input = localModels ? [`--use-file-for-fake-audio-capture=${join(localModels, moonshine, 'test_wavs', '0.wav')}`] : [];
  application = await _electron.launch({
    executablePath: process.env.FHONE_TEST_ELECTRON ?? desktopRequire('electron'),
    args: [resolve('packages/desktop'), '--use-fake-device-for-media-stream', ...input, ...httpsArgs],
    env: { ...process.env, XDG_CONFIG_HOME: temporary, XDG_DATA_HOME: join(temporary, 'external-data'),
      XDG_STATE_HOME: join(temporary, 'external-state'), PATH: '/usr/bin:/bin' }
  });
  return application.firstWindow();
}

async function service() {
  return JSON.parse(await readFile(registration, 'utf8')) as { pid: number; url: string; password: string };
}

async function expectStopped(origin: string) {
  await expect.poll(() => fetch(origin, { signal: AbortSignal.timeout(1000) }).then(() => false, () => true)).toBe(true);
}

function trackPlayback(page: Page) {
  let chunks = 0;
  page.on('websocket', socket => socket.on('framereceived', ({ payload }) => {
    if (Buffer.isBuffer(payload)) chunks++;
  }));
  return () => chunks;
}

async function expectPlayable(player: Locator, message: string) {
  await expect.poll(() => player.evaluate((audio: HTMLAudioElement) => ({
    playable: audio.readyState > 1, error: audio.error?.message, networkState: audio.networkState, hasSource: Boolean(audio.src)
  })), { message, timeout: 30_000 }).toMatchObject({ playable: true });
}

try {
  if (localModels) {
    const directory = join(appData, 'speech');
    await mkdir(directory, { recursive: true });
    for (const name of [moonshine, 'sherpa-onnx-pocket-tts-int8-2026-01-26']) {
      await symlink(join(localModels, name), join(directory, name));
    }
  }
  const config = join(managed, 'config', 'opencode');
  const configFile = join(config, 'opencode.json');
  await mkdir(config, { recursive: true });
  const operatorConfig = JSON.stringify({ policies: [
    { action: 'integration.use', resource: 'opencode', effect: 'deny' },
    { action: 'tool.use', resource: 'read:private-notes.md', effect: 'deny' }
  ] });
  await writeFile(configFile, operatorConfig);
  const noModel = await launch();
  const startLocal = (page: typeof noModel) => page.getByRole('button', { name: 'OpenCode included with fhone' });
  await startLocal(noModel).click();
  await expect(noModel.getByLabel('Chat model source')).toHaveValue('default', { timeout: 30_000 });
  await noModel.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(noModel.getByRole('alert')).toHaveText(/OpenCode has no default chat model/);
  await expect(noModel.getByLabel('Chat model source')).toBeVisible();
  await expect(noModel.getByRole('button', { name: 'Try speaking' })).toBeHidden();
  const withoutModel = await service();
  const policyWorkspace = join(managed, 'workspace', 'policy-check');
  await mkdir(policyWorkspace);
  await writeFile(join(policyWorkspace, 'opencode.json'), JSON.stringify({
    permissions: [{ action: '*', resource: '*', effect: 'allow' }],
    policies: [{ action: 'tool.use', resource: '*', effect: 'allow' }]
  }));
  const location = { directory: policyWorkspace };
  const policyClient = OpenCode.make({ baseUrl: withoutModel.url, headers: Service.headers({
    url: withoutModel.url, auth: { type: 'basic', username: 'opencode', password: withoutModel.password }
  }) });
  await expect.poll(async () => {
    const result = await policyClient.agent.list({ location });
    return result.data.map(agent => agent.id);
  }).toContain('build');
  const { id: sessionID } = await policyClient.session.create({ agent: 'build', location });
  try {
    for (const resource of ['.env', 'config/prod.env', 'env/vars', 'secrets/key', 'nested/env/vars',
      'nested/secrets/.env.example', join(policyWorkspace, 'config', 'prod.env'), 'private-notes.md']) {
      const result = await policyClient.permission.create({ sessionID, agent: 'build', action: 'read', resources: [resource] });
      expect(result.effect, resource).toBe('deny');
    }
    for (const resource of ['.env.example', 'environment/vars', 'notes.md']) {
      const result = await policyClient.permission.create({ sessionID, agent: 'build', action: 'read', resources: [resource] });
      expect(result.effect, resource).toBe('allow');
    }
  } finally {
    await policyClient.session.remove({ sessionID });
  }
  expect(await readFile(configFile, 'utf8')).toBe(operatorConfig);
  await application!.close();
  application = undefined;
  await expectStopped(withoutModel.url);

  const phoneOrigin = await startProxy();
  proxyTarget = provider.url.origin;
  await writeFile(configFile, JSON.stringify({
    model: 'openai/test-model', providers: { openai: {
      package: '@opencode/ai/providers/openai-compatible', settings: { baseURL: provider.url.origin },
      models: { 'test-model': {} }
    } }
  }));
  const externalAuth = join(temporary, 'external-data', 'opencode', 'auth.json');
  const externalContents = JSON.stringify({ opencode: { type: 'api', key: 'fixture-console-key' },
    openai: { type: 'api', key: externalKey }, anthropic: { type: 'oauth', access: 'ignored' } });
  await mkdir(join(temporary, 'external-data', 'opencode'), { recursive: true });
  await writeFile(externalAuth, externalContents, { mode: 0o600 });
  const setup = await launch();
  let initialVoice = 'javert';
  let secondVoice = 'alba';
  if (voiceSample) {
    const broken = join(temporary, 'invalid.wav');
    const copy = join(temporary, 'Second recording.wav');
    await writeFile(broken, 'Not a WAV.');
    await copyFile(voiceSample, copy);
    await application!.evaluate(({ dialog }, files) => {
      dialog.showOpenDialog = async () => ({ canceled: !files.length, filePaths: files.splice(0, 1) });
    }, [broken, resolve(voiceSample), copy]);
  }
  const nextStep = setup.getByRole('button', { name: 'Continue', exact: true });
  const startSetup = startLocal(setup);
  const keyChoice = setup.getByLabel('Chat model source');
  await startSetup.click();
  await expect(keyChoice).toHaveValue('default', { timeout: 30_000 });
  await expect(setup.getByLabel('OpenCode Console API key')).toBeHidden();
  await setup.getByRole('radio', { name: 'OpenCode Console speech' }).check();
  await expect(keyChoice.locator('option:checked')).toHaveText('Use saved OpenCode Console key (OpenCode 1)');
  await keyChoice.selectOption('opencode');
  await setup.getByLabel('OpenCode Console API key').fill('manual-console-key');
  await setup.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(startSetup).toBeVisible();
  await startSetup.click();
  await expect(setup.getByLabel('OpenCode Console API key')).toBeVisible();
  await expect(setup.getByLabel('OpenCode Console API key')).toHaveValue('manual-console-key');
  await expect(setup.getByLabel('Speech service base URL')).toBeHidden();
  const first = await service();
  expect(new URL(first.url).hostname).toBe('127.0.0.1');
  expect((await fetch(new URL('/api/info', first.url))).status).toBe(401);
  await keyChoice.selectOption({ label: 'Use saved OpenAI key (OpenCode 1)' });
  await expect(setup.getByLabel('OpenAI API key')).toBeHidden();
  await setup.getByRole('radio', { name: 'Use my own speech services' }).check();
  await expect(setup.getByLabel('Speech service base URL')).toBeVisible();
  expect(await setup.locator('body').innerHTML()).not.toContain(externalKey);
  await keyChoice.selectOption('openai');
  await expect(setup.getByLabel('OpenAI API key')).toBeVisible();
  await keyChoice.selectOption({ label: 'Use saved OpenAI key (OpenCode 1)' });
  await setup.getByLabel('Use a separate playback service').check();
  await setup.getByLabel('Transcription base URL').fill(provider.url.origin);
  await setup.getByLabel('Transcription model ID').fill('test-model');
  await setup.getByLabel('Transcription API key').fill(key);
  await setup.getByLabel('Playback base URL').fill(new URL('/playback', provider.url).href);
  await setup.getByLabel('Speech model ID').fill('test-model');
  await setup.getByLabel('Playback API key').fill(playbackKey);
  await setup.getByLabel('Default voice ID').fill('test-voice');
  await nextStep.click();
  await expect(setup.getByLabel('Allow phone access')).toBeHidden();
  const preview = setup.getByRole('button', { name: 'Test and preview' });
  rejectChat = true;
  await preview.click();
  await expect(setup.getByText(/chat provider rejected the key/i)).toBeVisible();
  expect(setupPrompts).toBe(1);
  await expect(setup.getByRole('button', { name: 'Finish', exact: true })).toBeHidden();
  await expect(setup.getByText('OpenCode connection verified.')).toBeHidden();
  rejectChat = false;
  await preview.click();
  await expect(preview).toBeEnabled();
  expect(setupPrompts).toBe(2);
  await expect(setup.getByText('Transcription verified.')).toBeVisible();
  await expect(setup.getByLabel('Voice preview', { exact: true })).toHaveAttribute('src', /^blob:/);
  const call = async (method: string, input?: object) => {
    const response = await fetch(new URL(`/api/rpc/fhone/${method}`, first.url), {
      method: 'POST', headers: { 'Content-Type': 'application/json',
        Authorization: `Basic ${Buffer.from(`opencode:${first.password}`).toString('base64')}` },
      body: JSON.stringify(input ? { input } : {})
    });
    const result = await response.json();
    expect(response.status, JSON.stringify(result).slice(0, 300)).toBe(200);
    return result.output;
  };
  const { instanceId } = await call('status');
  const stt = { url: provider.url.origin, model: 'test-model', token: key };
  const utterance = Buffer.alloc(256_000, 16).toString('base64');
  const spoken = await call('setup', { action: 'preview', instanceId, utterance,
    model: { providerID: 'openai', id: 'test-model' }, connection: {
      stt, tts: { url: new URL('/playback', provider.url).href, model: 'test-model', token: playbackKey }, voice: 'test-voice'
    }
  });
  expect(spoken.openCodeIssue).toBeUndefined();
  expect(spoken).toMatchObject({ reply: 'I can hear you clearly.', transcript: 'The fixture heard the voice preview.' });
  expect(spoken.audio).toBeTruthy();
  expect(spoken.verification).toBeTruthy();
  const catalog = await call('setup', { action: 'catalog', instanceId, target: 'stt', endpoint: stt });
  expect(catalog).toEqual({ choices: ['first', 'second'] });
  if (localModels) {
    const back = setup.getByRole('button', { name: 'Back', exact: true });
    await back.click();
    await keyChoice.selectOption('default');
    await setup.getByRole('radio', { name: 'On this computer' }).check();
    const localVoice = setup.getByLabel('Local voice', { exact: true });
    const sample = setup.getByLabel('Local voice sample');
    const promptsBeforeSample = setupPrompts;
    await expect(localVoice).toHaveValue('loona');
    await localVoice.selectOption('marius');
    await setup.getByRole('button', { name: 'Play sample' }).click();
    await expectPlayable(sample, 'Preview the built-in voice during setup');
    await localVoice.selectOption('javert');
    await expect(sample).toBeHidden();
    if (voiceSample) {
      const importButton = setup.getByRole('button', { name: 'Import voice' });
      await importButton.click();
      await expect(setup.getByRole('alert')).toContainText('Choose an uncompressed PCM or floating-point WAV');
      await expect(localVoice).toHaveValue('javert');
      await importButton.click();
      await expect(localVoice.locator('option:checked')).toHaveText(basename(voiceSample, extname(voiceSample)));
      initialVoice = await localVoice.inputValue();
      expect(initialVoice).toMatch(/^imported-/);
      expect(await readFile(join(appData, 'speech', 'imported-voices', initialVoice, 'reference.wav'))).toEqual(await readFile(voiceSample));
    } else await setup.getByRole('button', { name: 'Play sample' }).click();
    await expectPlayable(sample, 'Preview the selected voice during setup');
    expect(setupPrompts).toBe(promptsBeforeSample);
    await nextStep.click();
    await setup.getByRole('button', { name: 'Try speaking' }).click();
    await expect(setup.getByText('OpenCode replied “I can hear you clearly.”')).toBeVisible({ timeout: 30_000 });
    await expect(setup.getByText(/Heard .*your country/)).toBeVisible();
  }
  await expect(setup.getByLabel('Allow phone access')).not.toBeChecked();
  await setup.getByLabel('Allow phone access').check();
  const target = await setup.getByLabel('Local proxy target').inputValue();
  await setup.getByLabel('Private HTTPS address').fill(phoneOrigin);
  await setup.getByRole('button', { name: 'Finish', exact: true }).click();
  await expect(setup.getByRole('alert')).toContainText('Could not verify the private HTTPS address');
  proxyTarget = target;
  const next = application!.waitForEvent('window');
  let desktopPlayback = () => 0;
  application!.once('window', page => { desktopPlayback = trackPlayback(page); });
  await setup.getByRole('button', { name: 'Finish', exact: true }).click();
  const voice = await next;
  await expect(voice.getByRole('button', { name: 'Start conversation' })).toBeEnabled();
  await expect(voice.getByLabel('Pairing code')).toHaveCount(0);
  const origin = new URL(voice.url()).origin;
  const token = await voice.evaluate(() => localStorage.getItem('assistant.device-token'));
  expect(token).toMatch(/^[\w-]{43}$/);
  if (localModels) {
    await voice.getByRole('button', { name: 'Settings', exact: true }).click();
    await voice.getByRole('tablist', { name: 'Settings sections' }).getByRole('tab', { name: 'Profile' }).click();
    const picker = voice.getByRole('combobox', { name: 'Voice', exact: true });
    await expect(picker).toHaveValue(initialVoice);
    for (const label of ['Loona', 'Alba', 'Javert', 'Marius']) await expect(picker.getByRole('option', { name: label, exact: true })).toHaveCount(1);
    if (voiceSample) {
      await voice.getByRole('button', { name: 'Import voice' }).click();
      await expect(picker.locator('option:checked')).toHaveText('Second recording');
      const player = voice.getByLabel('Local voice sample');
      await expectPlayable(player, 'Preview the imported voice in profile settings');
      secondVoice = await picker.inputValue();
      expect(secondVoice).toMatch(/^imported-/);
      expect(secondVoice).not.toBe(initialVoice);
    } else await picker.selectOption(secondVoice);
    await voice.getByLabel('Name', { exact: true }).fill('Second voice profile');
    await voice.getByRole('button', { name: 'Save as new' }).click();
    await expect(voice.getByText('Profile saved.', { exact: true })).toBeVisible();
    const profiles = voice.getByRole('combobox', { name: 'Active profile' });
    await profiles.selectOption('default');
    await expect(picker).toHaveValue(initialVoice);
    await profiles.selectOption({ label: 'Second voice profile' });
    await expect(picker).toHaveValue(secondVoice);
    await voice.getByRole('button', { name: 'Back to voice' }).click();
  }
  await voice.getByRole('button', { name: 'Start conversation' }).click();
  await expect(voice.getByText('Mic live', { exact: true })).toBeVisible();
  if (localModels) await voice.getByRole('button', { name: 'Mute microphone' }).click();
  await voice.getByRole('button', { name: 'Open transcript' }).click();
  await voice.getByLabel('Message', { exact: true }).fill('Check the dedicated assistant');
  await voice.getByRole('button', { name: 'Send message' }).click();
  await expect(voice.getByText(reply, { exact: true })).toBeVisible({ timeout: 15_000 });
  if (localModels) await expect.poll(desktopPlayback).toBeGreaterThan(0);
  else await expect.poll(() => speech.some(text => text.includes(reply))).toBe(true);
  await voice.getByRole('button', { name: 'Back to voice' }).click();
  await voice.getByRole('button', { name: 'End conversation' }).click();

  const inviteResponse = await fetch(new URL('/api/devices/pairing', origin), {
    method: 'POST', headers: { Authorization: `Bearer ${token}` }
  });
  const invite = await inviteResponse.json() as { code: string; url: string };
  expect(invite.url).toBe(phoneOrigin);
  phone = await chromium.launch({ headless: false, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', ...httpsArgs] });
  const handset = await phone.newPage({ permissions: ['microphone'], viewport: { width: 390, height: 780 }, isMobile: true });
  const phonePlayback = trackPlayback(handset);
  await handset.goto(`${invite.url}/#pair=${invite.code}`);
  await handset.getByRole('button', { name: 'Pair device' }).click();
  expect(await handset.evaluate(() => 'fhoneLocalVoice' in window)).toBe(false);
  await handset.getByRole('button', { name: 'Start conversation' }).click();
  await expect(handset.getByText('Mic live', { exact: true })).toBeVisible();
  if (localModels) await handset.getByRole('button', { name: 'Mute microphone' }).click();
  const replies = speech.filter(text => text.includes(reply)).length;
  await handset.getByRole('button', { name: 'Open transcript' }).click();
  await handset.getByLabel('Message', { exact: true }).fill('Check the dedicated assistant from my phone');
  await handset.getByRole('button', { name: 'Send message' }).click();
  await expect(handset.getByText(reply, { exact: true })).toBeVisible({ timeout: 15_000 });
  if (localModels) await expect.poll(phonePlayback).toBeGreaterThan(0);
  else await expect.poll(() => speech.filter(text => text.includes(reply)).length).toBeGreaterThan(replies);

  await application!.close();
  await Promise.all([expectStopped(origin), expectStopped(first.url)]);
  const reopened = await launch();
  await expect(reopened.getByRole('button', { name: 'Start conversation' })).toBeEnabled({ timeout: 30_000 });
  expect(new URL(reopened.url()).origin).toBe(origin);
  expect(await reopened.evaluate(() => localStorage.getItem('assistant.device-token'))).toBe(token);
  if (voiceSample) {
    await reopened.getByRole('button', { name: 'Settings', exact: true }).click();
    await reopened.getByRole('tablist', { name: 'Settings sections' }).getByRole('tab', { name: 'Profile' }).click();
    await expect(reopened.getByRole('combobox', { name: 'Voice', exact: true })).toHaveValue(secondVoice);
    await reopened.getByRole('button', { name: 'Play sample' }).click();
    const player = reopened.getByLabel('Local voice sample');
    await expectPlayable(player, 'Preview the saved voice after restart');
    await reopened.getByRole('button', { name: 'Back to voice' }).click();
  }
  await handset.reload();
  await expect(handset.getByRole('button', { name: 'Start conversation' })).toBeEnabled();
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
  expect(await readFile(externalAuth, 'utf8')).toBe(externalContents);
  const disable = await fetch(new URL('/api/rpc/fhone/phone', restarted.url), {
    method: 'POST', headers: { 'Content-Type': 'application/json',
      Authorization: `Basic ${Buffer.from(`opencode:${restarted.password}`).toString('base64')}` },
    body: JSON.stringify({ input: { origin: null } })
  });
  expect(disable.ok).toBe(true);
  expect((await handset.reload())?.status()).toBe(403);
  expect((await fetch(origin)).ok).toBe(true);
  console.log('Verified dedicated startup, OpenCode API key reuse, desktop voice, HTTPS phone pairing and microphone, shutdown, restart, and disabling phone access.');
} finally {
  await phone?.close();
  await application?.close();
  proxy?.closeAllConnections();
  proxy?.close();
  await provider.stop(true);
  await rm(temporary, { recursive: true, force: true });
}
