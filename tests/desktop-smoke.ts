import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron, expect, type ElectronApplication, type Page } from '@playwright/test';
import { createGateway } from '../packages/gateway/src/main';
import { defaultProfile, standaloneConfig } from '../packages/gateway/src/config';
import { Store } from '../packages/gateway/src/store';
import { openCodeFixture } from './opencode-fixture';

const temporary = await mkdtemp(join(tmpdir(), 'fhone-desktop-test-'));
const commandPath = join(temporary, 'bin');
const dockerReady = join(temporary, 'docker-ready');
const dockerFixtures = join(temporary, 'docker-fixtures');
const enableCalls = join(dockerFixtures, 'enable-calls');
await mkdir(commandPath);
await mkdir(dockerFixtures);
await writeFile(join(commandPath, 'docker'), `#!/bin/sh
if test "$1" = context; then
  if test "$2" = show; then echo default; exit 0; fi
  if test "$2" = inspect; then echo unix:///var/run/docker.sock; exit 0; fi
fi
if test "$1" = --context; then
  shift 2
  case "$1" in
    ps) cat "$FHONE_TEST_DOCKER_FIXTURES/list"; exit $? ;;
    inspect)
      shift 5
      for id in "$@"; do cat "$FHONE_TEST_DOCKER_FIXTURES/$id" || exit 1; done
      exit 0 ;;
    exec)
      if test "$3" = fhold-fhone-pair; then cat "$FHONE_TEST_DOCKER_FIXTURES/pair"; exit $?; fi ;;
  esac
  exit 1
fi
case "$1" in
  --version|compose) exit 0 ;;
  info)
    if test -f "$FHONE_TEST_DOCKER_READY"; then echo linux; exit 0; fi
    echo "permission denied" >&2
    exit 1 ;;
esac
exit 1
`, { mode: 0o755 });
await writeFile(join(commandPath, 'opencode'), `#!/bin/sh
case "$*" in
  --version) echo 'opencode v2.2.6' ;;
  'service status') echo stopped ;;
  'service start') exit 0 ;;
  'api GET /api/info') echo '{"version":"2.2.6"}' ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
await writeFile(join(commandPath, 'fhold'), `#!/bin/sh
if test "$1" = --name && test "$2" = "$FHONE_TEST_DOCKER_FIXTURES/enable-home" &&
  test "$3" = config && test "$4" = fhone; then
  if test "$#" = 4; then echo '{"port":null}'; exit 0; fi
  echo called > "$FHONE_TEST_DOCKER_FIXTURES/enable-calls"
fi
exit 1
`, { mode: 0o755 });
const executablePath = process.env.FHONE_TEST_ELECTRON ?? resolve('packages/desktop/node_modules/electron/dist/electron');
const appArgs = [resolve('packages/desktop')];
const fixture = openCodeFixture('desktop-fixture');
const transcription = Bun.serve({
  hostname: '127.0.0.1', port: 0,
  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === '/setup/models') return Response.json({ data: [{ id: 'whisper-1', task: 'automatic-speech-recognition' }] });
    if (path === '/setup/audio/voices') return Response.json({ voices: [{ voice_id: 'isabella' }] });
    if (path === '/setup/audio/speech') {
      const body = await request.json();
      expect(body).toMatchObject({ model: 'tts-1', voice: 'isabella', response_format: 'pcm' });
      return new Response(Int16Array.from({ length: 24_000 }, (_, index) => Math.round(2500 * Math.sin(index / 10))));
    }
    if (path === '/setup/audio/transcriptions') {
      if (request.headers.get('authorization') !== 'Bearer fixture-key') return new Response(null, { status: 401 });
      const input = await request.formData();
      const wave = new DataView(await (input.get('file') as File).arrayBuffer());
      expect(wave.getUint32(24, true)).toBe(16_000);
      return Response.json({ text: 'Hello from the fixture.' });
    }
    return Response.json({ text: '' });
  }
});
const config = standaloneConfig();
config.voice = { default: 'voice', providers: { voice: {
  type: 'modular', stt: { url: transcription.url.href, model: 'test' },
  tts: { url: fixture.server.url.href, model: 'test' }, voices: ['default'], endSilenceMs: 480, minSpeechMs: 160
} } };
config.agents.fixture = { type: 'opencode', url: fixture.server.url.href, username: 'opencode' };
config.projects.default = { adapter: 'fixture' };
const store = new Store(':memory:');
const profile = defaultProfile(config);
store.saveProfile('default', profile);
store.saveProfile('alternate', { ...profile, name: 'Alternate assistant' });
const gateway = createGateway(config, store, { hostname: '127.0.0.1', port: 0, webRoot: 'packages/web/dist' });
const otherOrigin = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('Another origin') });
const missingGateway = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('Unavailable', { status: 503 }) });
let instance: ElectronApplication | undefined;

async function launch(profileDirectory = temporary) {
  const result = await _electron.launch({
    executablePath,
    args: [...appArgs, '--use-fake-device-for-media-stream'],
    env: { ...process.env, XDG_CONFIG_HOME: profileDirectory, PATH: `${commandPath}:${process.env.PATH}`,
      DOCKER_HOST: '', DOCKER_CONTEXT: '', FHONE_TEST_DOCKER_READY: dockerReady, FHONE_TEST_DOCKER_FIXTURES: dockerFixtures }
  });
  instance = result;
  expect(await result.evaluate(({ app }) => app.getPath('userData'))).toBe(join(profileDirectory, 'fhone'));
  return result;
}

async function submitSetup(app: ElectronApplication, setup: Page, label: string, predicate?: (page: Page) => Promise<boolean>) {
  const [opened] = await Promise.all([
    app.waitForEvent('window', { predicate }),
    setup.getByRole('button', { name: label, exact: true }).click().catch(error => {
      // Successful submission closes the setup window while Electron opens the gateway.
      if (!setup.isClosed() || !String(error).includes('has been closed')) throw error;
    })
  ]);
  return opened;
}

try {
  let app = await launch();
  const setup = await app.firstWindow();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(360, 400));
  const nextStep = setup.getByRole('button', { name: 'Continue', exact: true });
  const back = setup.getByRole('button', { name: 'Back', exact: true });
  const docker = setup.getByRole('button', { name: 'Host fhone with Docker', exact: true });
  const existing = setup.getByRole('button', { name: 'Connect to an existing setup', exact: true });
  await expect(docker).toBeVisible();
  await expect(setup.locator('details')).toHaveCount(0);
  await docker.click();
  await expect(setup.getByText('Docker denied access.', { exact: false })).toBeVisible();
  await expect(setup.getByLabel('OpenCode URL')).toBeHidden();
  await writeFile(dockerReady, '');
  await setup.getByRole('button', { name: 'Check again' }).click();
  await expect(setup.getByLabel('OpenCode URL')).toBeVisible();
  await setup.getByLabel('OpenCode URL').fill('https://example.com');
  await expect(setup.getByLabel('Speech service base URL')).toBeHidden();
  await back.click();
  await existing.focus();
  await existing.press('Enter');
  await expect(setup.getByRole('heading', { name: 'What do you already have?' })).toBeFocused();
  await setup.getByRole('button', { name: 'OpenCode on this computer' }).click();
  await expect(setup.getByLabel('OpenCode URL')).toBeHidden();
  await expect(setup.getByText('OpenCode 2 is installed.', { exact: false })).toBeVisible();
  await nextStep.click();
  const endpoint = new URL('/setup', transcription.url).href;
  await setup.getByRole('radio', { name: 'Use my own speech services' }).check();
  await setup.getByLabel('Speech service base URL').fill(endpoint);
  await expect(setup.getByLabel('Playback base URL')).toBeHidden();
  await setup.getByRole('button', { name: 'Find transcription models' }).click();
  await expect(setup.locator('#stt-choices option')).toHaveAttribute('value', 'whisper-1');
  await expect(setup.getByLabel('Transcription model ID')).toHaveValue('whisper-1');
  await setup.getByLabel('Speech model ID').fill('tts-1');
  await setup.getByRole('button', { name: 'Find voices' }).click();
  await expect(setup.locator('#voices-choices option')).toHaveAttribute('value', 'isabella');
  await expect(setup.getByLabel('Default voice ID')).toHaveValue('isabella');
  await expect(nextStep).toBeInViewport();
  await nextStep.click();
  const preview = setup.getByRole('button', { name: 'Test and preview' });
  await preview.click();
  await expect(setup.getByText('Transcription rejected the credentials (HTTP 401).')).toBeVisible();
  const player = setup.getByLabel('Voice preview', { exact: true });
  await expect(player).toHaveAttribute('src', /^blob:/);
  const submit = setup.getByRole('button', { name: 'Finish', exact: true });
  await expect(submit).toBeHidden();
  await back.click();
  await expect(setup.getByLabel('Default voice ID')).toHaveValue('isabella');
  await setup.getByLabel('Speech service API key').fill('fixture-key');
  await nextStep.click();
  await preview.click();
  await expect(setup.getByText('Transcription heard “Hello from the fixture.”')).toBeVisible();
  await expect.poll(() => player.evaluate((audio: HTMLAudioElement) => audio.duration)).toBe(1);
  await expect(submit).toBeEnabled();
  for (let index = 0; index < 4; index++) await back.click();
  await docker.click();
  await expect(setup.getByLabel('OpenCode URL')).toHaveValue('https://example.com');
  await back.click();
  await existing.click();
  await setup.getByRole('button', { name: 'Pairing link or fhone address', exact: true }).click();
  const address = setup.getByRole('textbox', { name: 'Pairing link or fhone address', exact: true });
  const connect = setup.getByRole('button', { name: 'Connect', exact: true });
  await address.fill('http://fhone.example.com');
  await connect.click();
  await expect(setup.getByRole('alert')).toContainText('Use HTTPS for remote gateways');
  await address.fill(missingGateway.url.origin);
  const recovery = await submitSetup(app, setup, 'Connect', async (page) => {
    await page.waitForLoadState('domcontentloaded').catch(() => {});
    return page.url().startsWith('file:');
  });
  await expect(recovery.getByRole('alert')).toContainText('HTTP 503');
  const code = store.issueCode().code;
  await expect(recovery.getByLabel('Separate pairing code')).toBeVisible();
  await recovery.getByRole('textbox', { name: 'Pairing link or fhone address', exact: true }).fill(gateway.server.url.origin);
  await recovery.getByLabel('Separate pairing code').fill(code);
  const page = await submitSetup(app, recovery, 'Connect');
  await expect(page.getByRole('heading', { name: 'Pair your device' })).toBeVisible();
  await expect(page.getByLabel('Device name')).toHaveValue('fhone desktop');
  expect(await page.evaluate(() => [typeof Reflect.get(window, 'require'), typeof Reflect.get(window, 'gatewaySetup')])).toEqual(['undefined', 'undefined']);
  await expect(page.getByLabel('Pairing code')).toHaveValue(code);
  await page.getByRole('button', { name: 'Pair device' }).click();

  const voice = page.getByRole('region', { name: 'Voice controls' });
  const pick = voice.getByRole('combobox', { name: 'Assistant', exact: true });
  const start = voice.getByRole('button', { name: 'Start conversation', exact: true });
  await expect(start).toBeEnabled();
  await expect(voice.locator('.deck-footer').getByRole('button', { name: 'Start conversation' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-host', 'widget');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth || document.documentElement.scrollHeight > innerHeight);
  expect(overflow).toBe(false);
  const camera = await page.evaluate(() => navigator.mediaDevices.getUserMedia({ video: true }).then((stream) => {
    stream.getTracks().forEach((track) => track.stop());
    return 'unexpected access';
  }, (error: Error) => error.name));
  expect(camera).toBe('NotAllowedError');
  await start.click();
  await expect(voice.getByText('Mic live', { exact: true })).toBeVisible({ timeout: 10000 });

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible())).toBe(false);
  await app.evaluate(({ app }) => { app.emit('second-instance'); });
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible())).toBe(true);
  await expect(voice.getByText('Mic live', { exact: true })).toBeVisible();
  await voice.getByRole('button', { name: 'Open transcript' }).click();
  const message = 'Remember the tray conversation';
  await page.getByLabel('Message', { exact: true }).fill(message);
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect(page.getByText(`desktop-fixture: ${message}`, { exact: true })).toBeVisible();
  await expect.poll(() => fixture.speech.some(({ input }) => input.includes(message))).toBe(true);

  await page.getByRole('button', { name: 'Back to voice' }).click();
  await pick.selectOption('alternate');
  await expect(pick).toHaveValue('alternate');
  await voice.getByRole('button', { name: 'Browse OpenCode sessions' }).click();
  const history = page.getByRole('dialog', { name: 'OpenCode sessions' });
  await history.getByRole('button', { name: new RegExp(`${message} Personal Assistant`) }).click();
  await expect(history).toBeHidden();
  await expect(voice).toBeVisible();
  await expect(pick).toHaveValue('default');

  const originalToken = await page.evaluate(() => localStorage.getItem('assistant.device-token'));
  expect(originalToken).toBeTruthy();
  await app.close();
  app = await launch();
  const reopened = await app.firstWindow();
  await expect(reopened.getByRole('button', { name: 'Start conversation', exact: true })).toBeEnabled();
  await expect(reopened.getByRole('heading', { name: 'Pair your device' })).toHaveCount(0);
  expect(await reopened.evaluate(() => localStorage.getItem('assistant.device-token'))).toBe(originalToken);
  expect(await app.evaluate(({ app }) => app.getName())).toBe('fhone');
  const navigation = await app.evaluate(async ({ BrowserWindow }, target) => {
    const contents = BrowserWindow.getAllWindows()[0]!.webContents;
    const observed = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Navigation guard did not run')), 3000);
      contents.once('will-frame-navigate', (event: { defaultPrevented: boolean }) => {
        clearTimeout(timeout);
        resolve({ blocked: event.defaultPrevented, url: contents.getURL() });
      });
    });
    void contents.executeJavaScript(`location.assign(${JSON.stringify(target)})`);
    return observed;
  }, otherOrigin.url.origin);
  expect(navigation).toEqual({ blocked: true, url: gateway.server.url.href });
  await app.close();

  const fholdProfile = join(temporary, 'fhold-profile');
  const assistantId = 'a'.repeat(64);
  const disabledId = 'b'.repeat(64);
  const unrelatedId = 'c'.repeat(64);
  const editableId = 'd'.repeat(64);
  const networkId = 'e'.repeat(64);
  const source = 'https://github.com/fwdslsh/fhold';
  const binding = [{ HostIp: '127.0.0.1', HostPort: gateway.server.url.port }];
  const managedStack = join(dockerFixtures, 'enable-home/system/stack');
  await writeFile(join(dockerFixtures, 'list'), [assistantId, disabledId, unrelatedId, editableId, networkId].join('\n'));
  await Promise.all([
    [assistantId, true, source, 'assistant', 'Local Assistant', binding],
    [disabledId, true, source, 'assistant', 'Gateway disabled', null],
    [unrelatedId, true, 'https://example.com/other', 'assistant', 'Unrelated container', binding],
    [editableId, true, source, 'assistant', 'Managed Assistant', null, managedStack],
    [networkId, true, source, 'assistant', 'Network Assistant', [{ HostIp: '192.0.2.7', HostPort: '4188' }], managedStack]
  ].map(row => writeFile(join(dockerFixtures, String(row[0])), JSON.stringify(row) + '\n')));
  app = await launch(fholdProfile);
  const fhold = await app.firstWindow();
  await fhold.getByRole('button', { name: 'Connect to an existing setup', exact: true }).click();
  await fhold.getByRole('button', { name: 'Use an existing fHold Assistant', exact: true }).click();
  const assistants = fhold.getByRole('combobox', { name: 'fHold Assistant', exact: true });
  await expect(assistants).toHaveValue(assistantId);
  await expect(fhold.getByRole('list', { name: 'Unavailable fHold Assistants' }).getByRole('listitem')).toHaveText([
    /Gateway disabled · Voice gateway off.*System → Remote workers/,
    /Network Assistant · Voice gateway uses a network address.*HTTPS pairing link/
  ]);
  await expect(assistants.locator('option')).toHaveCount(2);
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false });
  });
  await assistants.selectOption(editableId);
  const enable = fhold.getByRole('button', { name: 'Enable and connect', exact: true });
  await expect(enable).toBeEnabled();
  await enable.click();
  await expect(enable).toBeEnabled();
  expect(await Bun.file(enableCalls).exists()).toBe(false);
  await fhold.getByRole('button', { name: 'Use a pairing link or saved address' }).click();
  await expect(fhold.getByRole('textbox', { name: 'Pairing link or fhone address' })).toBeVisible();
  await fhold.getByRole('button', { name: 'Back', exact: true }).click();
  await fhold.getByRole('button', { name: 'Use an existing fHold Assistant', exact: true }).click();
  await assistants.selectOption(assistantId);
  const invitation = store.issueCode();
  await writeFile(join(dockerFixtures, 'pair'), JSON.stringify({ ...invitation, url: gateway.server.url.href,
    pairUrl: new URL(`/#pair=${invitation.code}`, gateway.server.url).href }));
  const fholdVoice = await submitSetup(app, fhold, 'Open fhone');
  await expect(fholdVoice.getByRole('button', { name: 'Start conversation', exact: true })).toBeEnabled();
  await expect(fholdVoice.getByRole('heading', { name: 'Pair your device' })).toHaveCount(0);
  expect(store.devices().filter(device => !device.revoked)).toHaveLength(2);
  await app.close();
  app = await launch(fholdProfile);
  await expect((await app.firstWindow()).getByRole('button', { name: 'Start conversation', exact: true })).toBeEnabled();
  expect(store.devices().filter(device => !device.revoked)).toHaveLength(2);
  console.log('Verified gateway validation and recovery, origin and camera restrictions, browser pairing, microphone, hide/reopen, history, and local fHold discovery and automatic pairing.');
} finally {
  await instance?.close();
  await gateway.close();
  await fixture.server.stop(true);
  await transcription.stop(true);
  await otherOrigin.stop(true);
  await missingGateway.stop(true);
  await rm(temporary, { recursive: true, force: true });
}
