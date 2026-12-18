import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron, expect, type ElectronApplication } from '@playwright/test';
import { createGateway } from '../packages/gateway/src/main';
import { defaultProfile, standaloneConfig } from '../packages/gateway/src/config';
import { Store } from '../packages/gateway/src/store';
import { openCodeFixture } from './opencode-fixture';

const temporary = await mkdtemp(join(tmpdir(), 'fhone-desktop-test-'));
const data = join(temporary, 'fhone');
const executablePath = process.env.FHONE_TEST_ELECTRON ?? resolve('packages/desktop/node_modules/electron/dist/electron');
const appArgs = [resolve('packages/desktop')];
const fixture = openCodeFixture('desktop-fixture');
const transcription = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => Response.json({ text: '' }) });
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

async function launch() {
  const result = await _electron.launch({
    executablePath,
    args: [...appArgs, '--use-fake-device-for-media-stream'],
    env: { ...process.env, XDG_CONFIG_HOME: temporary }
  });
  instance = result;
  expect(await result.evaluate(({ app }) => app.getPath('userData'))).toBe(data);
  return result;
}

try {
  let app = await launch();
  const setup = await app.firstWindow();
  await setup.getByRole('radio', { name: 'Set up Docker' }).check();
  await expect(setup.getByLabel('OpenCode URL')).toBeVisible();
  await expect(setup.getByLabel('Transcription base URL')).toBeVisible();
  await setup.getByRole('radio', { name: 'Use local OpenCode' }).check();
  await expect(setup.getByLabel('OpenCode URL')).toBeHidden();
  await expect(setup.getByRole('button', { name: 'OpenCode install instructions' })).toBeVisible();
  await setup.getByRole('radio', { name: 'Connect existing' }).check();
  const address = setup.getByLabel('Gateway address');
  const connect = setup.getByRole('button', { name: 'Connect', exact: true });
  await address.fill('http://fhone.example.com');
  await connect.click();
  await expect(setup.getByRole('alert')).toContainText('Use HTTPS for remote gateways');
  const recovered = app.waitForEvent('window', { predicate: async (page) => {
    await page.waitForLoadState('domcontentloaded').catch(() => {});
    return page.url().startsWith('file:');
  } });
  await address.fill(missingGateway.url.origin);
  await connect.click();
  const recovery = await recovered;
  await expect(recovery.getByRole('alert')).toContainText('HTTP 503');
  await recovery.getByLabel('Gateway address').fill(gateway.server.url.origin);
  const code = store.issueCode().code;
  await recovery.getByLabel('Pairing code').fill(code);
  const next = app.waitForEvent('window');
  await recovery.getByRole('button', { name: 'Connect', exact: true }).click();
  const page = await next;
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
  console.log('Verified gateway validation and recovery, origin and camera restrictions, pairing, microphone, hide/reopen, assistant and history, and pairing after restart.');
} finally {
  await instance?.close();
  await gateway.close();
  await fixture.server.stop(true);
  await transcription.stop(true);
  await otherOrigin.stop(true);
  await missingGateway.stop(true);
  await rm(temporary, { recursive: true, force: true });
}
