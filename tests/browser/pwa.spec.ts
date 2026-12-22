import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import type { Profile, ProviderInfo } from '../../packages/protocol/src/index';

test('enables built-in gateway speech and saves a selected voice in the profile', async ({ page, request }) => {
  const provider: ProviderInfo = { id: 'builtin-speech', name: 'Built-in speech', builtIn: true, available: true,
    location: 'lab', duplex: false, toolCalls: false, inputRate: 16_000, outputRate: 24_000,
    voices: ['loona', 'alba', 'javert', 'marius'], defaults: { transcriptionModel: 'moonshine', speechModel: 'pocket' } };
  let enabling = false;
  await page.route('**/api/bootstrap', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), builtInSpeech: true } });
  });
  await page.route('**/api/voice-providers/built-in', async (route) => {
    if (route.request().method() === 'POST') {
      enabling = true;
      await route.fulfill({ status: 202, json: { state: 'preparing', message: 'Downloading the local playback model…' } });
    } else await route.fulfill({ json: enabling ? { state: 'ready', provider } : { state: 'idle' } });
  });
  await page.route('**/api/speech-models?provider=builtin-speech', (route) => route.fulfill({ json: {
    transcription: ['moonshine'], speech: ['pocket'], voices: { pocket: provider.voices }, voiceLabels: { alba: 'Alba' }, allowCustomVoices: false
  } }));
  await page.route('**/api/voice-providers/built-in/sample', async (route) => {
    expect(route.request().postDataJSON()).toEqual({ voice: 'alba' });
    const sample = await readFile('packages/gateway/src/speech/voices/alba.wav');
    await route.fulfill({ json: { audio: sample.toString('base64') } });
  });
  await page.route('**/api/profiles/default', async (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    const draft = route.request().postDataJSON() as Profile;
    expect(draft.voice).toEqual({ provider: provider.id, voice: 'alba' });
    await route.fulfill({ json: { id: 'default', profile: draft } });
  });

  const pair = await request.post('http://localhost:4185/test-invite');
  const { code, url } = await pair.json();
  await page.goto(new URL(`/#pair=${code}`, url).href);
  await page.getByRole('button', { name: 'Pair device' }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('tab', { name: 'Audio' }).click();
  await page.getByRole('button', { name: 'Enable built-in speech' }).click();
  await expect(page.getByText('Downloading the local playback model…')).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Voice provider' })).toHaveValue(provider.id);
  await page.getByRole('button', { name: 'Choose a voice' }).click();
  await page.getByRole('combobox', { name: 'Voice', exact: true }).selectOption({ label: 'Alba' });
  await page.getByRole('button', { name: 'Play sample' }).click();
  await expect(page.locator('audio[aria-label="Local voice sample"]')).toHaveAttribute('src', /^blob:/);
  await page.getByRole('button', { name: 'Save profile', exact: true }).click();
  await expect(page.getByText('Profile saved.', { exact: true })).toBeVisible();
});

test('pairs, delegates with text and retains its result on reload', async ({ page, request }, testInfo) => {
  const task = `Summarize the ${testInfo.project.name} fixture issue`;
  const issueCode = await request.post('http://localhost:4185/test-pair');
  const { code } = await issueCode.json() as { code: string };
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Pair your device' })).toBeVisible();
  await page.getByLabel('Device name').fill('PWA test');
  await page.getByLabel('Pairing code').fill(code);
  await page.getByRole('button', { name: 'Pair device' }).click();
  await expect(page.getByRole('button', { name: 'Start conversation' })).toBeEnabled();
  await expect(page.getByRole('heading', { name: 'Ready', exact: true })).toHaveCount(0);
  const voiceDeck = page.getByRole('region', { name: 'Voice controls' });
  await expect(voiceDeck.getByRole('heading')).toHaveCount(0);
  if (testInfo.project.name === 'phone') {
    await expect(voiceDeck.locator('.deck-heading').getByText('Conversation', { exact: true })).toBeVisible();
    const actions = voiceDeck.locator('.deck-actions');
    const start = actions.getByRole('button', { name: 'Start conversation' });
    const history = actions.getByRole('button', { name: 'Browse OpenCode sessions' });
    const controls = await Promise.all([
      actions.getByRole('button', { name: 'Settings' }).boundingBox(),
      actions.getByRole('button', { name: 'Open transcript' }).boundingBox(),
      ...(await history.count() ? [history.boundingBox()] : []),
      actions.getByRole('combobox', { name: 'Assistant' }).boundingBox(),
      start.boundingBox()
    ]);
    await expect(start).toHaveText('');
    const caption = voiceDeck.locator('.scope').getByText('Start conversation', { exact: true });
    await expect(caption).toBeVisible();
    expect(await caption.evaluate((element) => element.tagName)).toBe('P');
    const label = (await caption.boundingBox())!;
    const deck = await voiceDeck.boundingBox();
    for (const [index, control] of controls.entries()) {
      expect(control!.y + control!.height / 2).toBeCloseTo(controls[0]!.y + controls[0]!.height / 2, 0);
      if (index) expect(control!.x).toBeGreaterThan(controls[index - 1]!.x + controls[index - 1]!.width);
    }
    expect(controls[0]!.y).toBeGreaterThan(label.y + label.height);
    expect(await page.evaluate(() => innerHeight) - deck!.y - deck!.height).toBeGreaterThanOrEqual(16);
    await expect(voiceDeck.locator('.scope-labels')).toHaveCount(0);
  } else {
    await expect(voiceDeck.locator('.deck-heading').getByRole('button', { name: 'Settings' })).toBeVisible();
    await expect(voiceDeck.locator('.scope-labels')).toBeVisible();
  }
  await page.getByRole('button', { name: 'Open transcript', exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Assistant', exact: true })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Message mode' })).toHaveCount(0);
  await page.getByLabel('Message', { exact: true }).fill(`/delegate ${task}`);
  await page.getByRole('button', { name: 'Send message' }).click();
  await page.getByRole('button', { name: 'Task history' }).click();
  const card = page.getByRole('article').filter({ hasText: task });
  await expect(card.getByText('Completed', { exact: true })).toBeVisible({ timeout: 15000 });
  await expect(card.getByRole('button', { name: 'Open issue' })).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: 'Open transcript', exact: true }).click();
  await page.getByRole('button', { name: 'Task history' }).click();
  await expect(card).toHaveCount(1);
  await expect(page.getByRole('heading', { name: 'Task history' })).toBeVisible();
  await expect(card.getByText('Completed', { exact: true })).toBeVisible();
  await expectNoOuterOverflow(page);
  for (const action of ['Back to transcript', 'Back to voice', 'Settings']) {
    await page.getByRole('button', { name: action, exact: true }).click();
    await expectNoOuterOverflow(page);
  }
  const sections = page.getByRole('tablist', { name: 'Settings sections' });
  const profileTab = sections.getByRole('tab', { name: 'Profile' });
  const audioTab = sections.getByRole('tab', { name: 'Audio' });
  const devicesTab = sections.getByRole('tab', { name: 'Devices' });
  const isDesktop = testInfo.project.name === 'desktop';
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeFocused();
  await expect(sections).toHaveAttribute('aria-orientation', isDesktop ? 'vertical' : 'horizontal');
  await profileTab.focus();
  await page.keyboard.press(isDesktop ? 'ArrowDown' : 'ArrowRight');
  await expect(audioTab).toBeFocused();
  await expect(audioTab).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tabpanel')).toHaveCount(1);
  const audioPanel = page.getByRole('tabpanel', { name: 'Audio' });
  await expect(audioPanel.getByRole('heading', { name: 'Microphone & speakers' })).toBeVisible();
  await page.keyboard.press('Tab');
  const audioContent = audioPanel.getByRole('region', { name: 'Settings content' });
  await expect(audioContent).toBeFocused();
  await audioTab.focus();
  await page.keyboard.press('End');
  await expect(devicesTab).toBeFocused();
  await expect(page.getByRole('combobox', { name: 'Active profile' })).toHaveCount(0);
  await page.keyboard.press('Home');
  await expect(profileTab).toBeFocused();
  const spokenNames = page.getByRole('textbox', { name: /Spoken names/ });
  await spokenNames.fill('Desk, Main assistant');
  await page.getByRole('button', { name: 'Save profile', exact: true }).click();
  await expect(page.getByText('Profile saved.', { exact: true })).toBeVisible();
  await expect(spokenNames).toHaveValue('Desk, Main assistant');
  await profileTab.focus();

  for (const viewport of [{ width: 320, height: 600 }, { width: 245, height: 220 }]) {
    await page.setViewportSize(viewport);
    await expect(sections).toHaveAttribute('aria-orientation', 'horizontal');
    for (const tab of await sections.getByRole('tab').all()) {
      await expect(tab).toBeInViewport({ ratio: 1 });
      const target = await tab.boundingBox();
      expect(target!.height).toBeGreaterThanOrEqual(24);
      expect(target!.width).toBeGreaterThanOrEqual(24);
    }
    await expectNoOuterOverflow(page);
  }
  await expect(page.getByLabel('Persona prompt')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Paired devices' })).toHaveCount(0);
  await page.keyboard.press('ArrowLeft');
  await expect(devicesTab).toBeFocused();
  await expect(page.getByRole('heading', { name: 'Paired devices' })).toBeVisible();
  const enterFullscreen = page.getByRole('button', { name: 'Full screen', exact: true });
  if (testInfo.project.name === 'phone') {
    await enterFullscreen.click();
    await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(true);
    await page.getByRole('button', { name: 'Exit full screen' }).click();
    await expect(enterFullscreen).toBeVisible();
  } else {
    await expect(enterFullscreen).toHaveCount(0);
  }
  await expect(page.getByRole('button', { name: 'Save profile', exact: true })).toHaveCount(0);
  await expectNoOuterOverflow(page);
  await expect(page.getByRole('navigation', { name: 'Assistant views' })).toHaveCount(0);
  await expect(page.getByRole('toolbar')).toHaveCount(0);
  await expect(page.getByRole('menu')).toHaveCount(0);
  await page.getByRole('button', { name: 'Back to voice', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Voice controls' })).toBeFocused();
  await page.getByRole('button', { name: 'Open transcript', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Transcript' })).toBeVisible();
  await expectNoOuterOverflow(page);
});

test('switches Android call audio without ending the voice session', async ({ page, request }, testInfo) => {
  test.skip(testInfo.project.name !== 'phone');
  await page.addInitScript(() => {
    const inputs = [
      { kind: 'audioinput', deviceId: 'default', label: 'Default - Speakerphone' },
      { kind: 'audioinput', deviceId: 'speaker-input', label: 'Speakerphone' },
      { kind: 'audioinput', deviceId: 'earpiece-input', label: 'Headset earpiece' }
    ];
    let context: AudioContext | undefined;
    const captures: { id?: string; track: MediaStreamTrack }[] = [];
    Reflect.set(window, 'testCaptures', captures);
    const AudioContextForFixture = window.AudioContext;
    const openedAfterCaptures: number[] = [];
    const gains: GainNode[] = [];
    Reflect.set(window, 'testOutputOrder', openedAfterCaptures);
    Reflect.set(window, 'testGains', gains);
    window.AudioContext = class extends AudioContextForFixture {
      constructor(options?: AudioContextOptions) {
        super(options);
        openedAfterCaptures.push(captures.length);
      }
      override createGain() {
        const gain = super.createGain();
        gains.push(gain);
        return gain;
      }
    };
    navigator.mediaDevices.enumerateDevices = async () => inputs as MediaDeviceInfo[];
    navigator.mediaDevices.getUserMedia = async ({ audio } = {}) => {
      const device = typeof audio === 'object' ? audio.deviceId : undefined;
      const id = typeof device === 'object' && !Array.isArray(device) && typeof device.exact === 'string' ? device.exact : undefined;
      if (id === 'earpiece-input' && Reflect.get(window, 'testRejectEarpiece')) throw Error('Earpiece unavailable');
      context ??= new AudioContextForFixture();
      const { stream } = context.createMediaStreamDestination();
      captures.push({ id, track: stream.getAudioTracks()[0] });
      return stream;
    };
  });
  const sessionCommands: string[] = [];
  page.on('websocket', (socket) => socket.on('framesent', ({ payload }) => {
    if (typeof payload === 'string') sessionCommands.push(JSON.parse(payload).type);
  }));
  const { code } = await (await request.post('http://localhost:4185/test-pair')).json();
  await page.goto('/');
  await page.getByLabel('Pairing code').fill(code);
  await page.getByRole('button', { name: 'Pair device' }).click();
  await page.getByRole('button', { name: 'Start conversation' }).click();
  await page.getByRole('button', { name: 'Mute microphone' }).click();

  const phoneAudio = page.getByRole('group', { name: 'Phone audio', exact: true });
  const mode = (name: string) => phoneAudio.getByRole('button', { name, exact: true });
  const outputLevel = () => page.evaluate(() => Reflect.get(window, 'testGains').at(-1)?.gain.value);
  await expect(mode('Auto')).toHaveCount(0);
  for (const name of ['Speaker', 'Earpiece']) {
    await expect(mode(name)).toHaveAttribute('aria-pressed', 'false');
    await expect(mode(name)).toHaveText('');
    await expect(mode(name).locator('svg')).toBeVisible();
  }
  await expect.poll(outputLevel).toBe(1);
  await mode('Speaker').click();
  await expect(mode('Speaker')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(outputLevel).toBeCloseTo(0.7, 2);
  const settings = page.getByRole('button', { name: 'Settings', exact: true });
  const audioSettings = page.getByRole('tablist', { name: 'Settings sections' }).getByRole('tab', { name: 'Audio', exact: true });
  const backToVoice = page.getByRole('button', { name: 'Back to voice', exact: true });
  await settings.click();
  await audioSettings.click();
  const volume = page.getByRole('slider', { name: 'Speaker volume' });
  await expect(volume).toHaveValue('70');
  await volume.press('ArrowLeft');
  await expect(volume).toHaveValue('69');
  await expect.poll(outputLevel).toBeCloseTo(0.69, 2);
  expect(await page.evaluate(() => localStorage.getItem('assistant.speaker-volume'))).toBe('69');
  await backToVoice.click();
  await page.evaluate(() => Reflect.set(window, 'testRejectEarpiece', true));
  await mode('Earpiece').click();
  await expect(page.getByRole('alert')).toContainText('Could not switch phone audio');
  await expect(mode('Speaker')).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Dismiss error' }).click();
  await page.evaluate(() => Reflect.set(window, 'testRejectEarpiece', false));
  await mode('Earpiece').click();
  await expect(mode('Earpiece')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(outputLevel).toBeCloseTo(1, 2);

  const captures = await page.evaluate(() => (Reflect.get(window, 'testCaptures') as { id?: string; track: MediaStreamTrack }[])
    .map(({ id, track }) => ({ id, state: track.readyState, enabled: track.enabled })));
  expect(captures).toEqual([
    { id: undefined, state: 'ended', enabled: false },
    { id: 'speaker-input', state: 'ended', enabled: false },
    { id: 'earpiece-input', state: 'live', enabled: false }
  ]);
  expect(await page.evaluate(() => Reflect.get(window, 'testOutputOrder'))).toEqual([1]);
  expect(sessionCommands.filter((type) => type.startsWith('session.'))).toEqual(['session.start']);
  for (const width of [320, 245]) {
    await page.setViewportSize({ width, height: 640 });
    await expectNoOuterOverflow(page);
    await expect(mode('Earpiece')).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('combobox', { name: 'Assistant', exact: true })).toBeInViewport({ ratio: 1 });
    await expect(page.locator('.deck-footer .deck-actions').getByRole('button', { name: 'End conversation' })).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('button', { name: 'Unmute microphone', exact: true })).toBeInViewport({ ratio: 1 });
  }
  await settings.click();
  await audioSettings.click();
  await expect(page.getByRole('combobox', { name: 'Phone audio route' })).toHaveValue('earpiece-input');
  await expect(volume).toHaveValue('69');
  await backToVoice.click();
  await page.getByRole('button', { name: 'End conversation', exact: true }).click();
});

test('serves installable PWA assets and only caches static resources', async ({ page, request }) => {
  await page.goto('/');
  const manifest = await (await request.get('/manifest.webmanifest')).json();
  await expect(page).toHaveTitle('fhone by fwdslsh');
  expect(manifest).toMatchObject({ id: '/', start_url: '/', name: 'fhone by fwdslsh', short_name: 'fhone' });
  expect(manifest.display).toBe('fullscreen');
  expect(manifest.theme_color).toBe('#1d261f');
  expect(manifest.background_color).toBe(manifest.theme_color);
  await expect(page.locator('meta[name="theme-color"][media="(prefers-color-scheme: dark)"]'))
    .toHaveAttribute('content', manifest.theme_color);
  expect(manifest.icons.map((icon: { sizes: string }) => icon.sizes)).toEqual(['192x192', '512x512']);
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await page.reload();
  const { paths, display } = await page.evaluate(async () => {
    await fetch('/icon-192.png');
    await fetch('/api/bootstrap');
    const paths = (await Promise.all((await caches.keys()).map(async (key) =>
      (await (await caches.open(key)).keys()).map((request) => new URL(request.url).pathname)
    ))).flat();
    const cache = await caches.open('assistant-static-v2');
    await cache.put('/manifest.webmanifest', new Response('{"display":"standalone"}'));
    const { display } = await (await fetch('/manifest.webmanifest')).json();
    await cache.delete('/manifest.webmanifest');
    return { paths, display };
  });
  expect(display).toBe('fullscreen');
  expect(paths).toContain('/icon-192.png');
  expect(paths.every((path) => !path.startsWith('/api/'))).toBe(true);
});

async function expectNoOuterOverflow(page: Page) {
  const overflow = await page.evaluate(() => ({
    horizontal: document.documentElement.scrollWidth > innerWidth,
    vertical: document.documentElement.scrollHeight > innerHeight
  }));
  expect(overflow).toEqual({ horizontal: false, vertical: false });
}

test('uses OpenCode profiles across reload, handoff, and session history at widget width', async ({ browser, page, request }, testInfo) => {
  const compactProfile = `Compact check ${testInfo.project.name}`;
  await page.setViewportSize({ width: 290, height: 300 });
  const { code } = await (await request.post('http://localhost:4185/test-pair')).json() as { code: string };
  await page.goto('/');
  await page.getByLabel('Pairing code').fill(code);
  await page.getByRole('button', { name: 'Pair device' }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const sections = page.getByRole('tablist', { name: 'Settings sections' });
  const openSettings = (name: string) => sections.getByRole('tab', { name, exact: true }).click();
  await openSettings('Audio');
  await page.getByRole('combobox', { name: 'Voice provider', exact: true }).selectOption('lab-fixture');
  await expect(page.locator('#transcriptionModel option[value="audio/stt-alternate"]')).toHaveCount(1);
  await page.getByLabel('Transcription model', { exact: true }).fill('audio/stt-alternate');
  await openSettings('OpenCode');
  await page.getByRole('button', { name: 'Add OpenCode instance' }).click();
  await page.getByLabel('Instance name', { exact: true }).fill('Other OpenCode');
  const { url } = await (await request.get('http://localhost:4185/test-opencode-url')).json() as { url: string };
  await page.getByLabel('OpenCode URL').fill(url);
  await page.getByRole('button', { name: 'Connect instance' }).click();
  await expect(page.getByLabel('OpenCode instance', { exact: false }).locator('option:checked')).toHaveText('Other OpenCode');
  await page.getByLabel('Working directory', { exact: true }).fill('/srv/other');
  await page.getByLabel('Agent ID', { exact: true }).fill('other');
  await openSettings('Profile');
  const profile = page.getByRole('tabpanel', { name: 'Profile' });
  const voice = profile.getByLabel('Voice ID', { exact: true });
  await voice.fill('af_custom');
  await page.getByLabel('Name', { exact: true }).fill(compactProfile);
  await page.getByLabel('Persona prompt').fill('Use a conversational tone.');
  await page.getByRole('button', { name: 'Save as new', exact: true }).click();
  await expect(page.getByText('Profile saved.', { exact: true })).toBeVisible();
  await page.getByLabel('Name', { exact: true }).fill('Shared instance');
  await page.getByLabel('Persona prompt').fill('Give short, plain answers.');
  await voice.fill('af_shared');
  await page.getByRole('button', { name: 'Save as new', exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Active profile' }).locator('option:checked')).toHaveText('Shared instance');
  await expect(voice).toHaveValue('af_shared');
  await voice.fill('  af_updated  ');
  await voice.press('Enter');
  await expect(voice).toHaveValue('af_updated');
  await expectNoOuterOverflow(page);
  await page.reload();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(voice).toHaveValue('af_updated');
  await expect(profile.getByLabel('Persona prompt')).toHaveValue('Give short, plain answers.');
  await page.getByRole('combobox', { name: 'Active profile' }).selectOption({ label: compactProfile });
  await expect(voice).toHaveValue('af_custom');
  await expect(profile.getByLabel('Persona prompt')).toHaveValue('Use a conversational tone.');
  await openSettings('OpenCode');
  await expect(page.getByLabel('Agent ID', { exact: true })).toHaveValue('other');
  await expect(page.getByLabel('Working directory', { exact: true })).toHaveValue('/srv/other');
  await expect(page.getByLabel('OpenCode instance', { exact: false }).locator('option:checked')).toHaveText('Other OpenCode');
  await openSettings('Audio');
  await expect(page.getByLabel('Transcription model', { exact: true })).toHaveValue('audio/stt-alternate');
  await page.getByRole('button', { name: 'Back to voice', exact: true }).click();
  const assistant = page.getByRole('combobox', { name: 'Assistant', exact: true });
  await expect(assistant.locator('option:checked')).toHaveText(compactProfile);
  await assistant.selectOption('default');
  await page.getByRole('button', { name: 'Open transcript', exact: true }).click();
  await expect(assistant).toHaveValue('default');
  await page.getByLabel('Message', { exact: true }).fill('Check the default assistant');
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect(page.getByText('You said: Check the default assistant', { exact: true })).toBeVisible();
  await assistant.selectOption({ label: compactProfile });
  await page.getByLabel('Message', { exact: true }).fill('Ask for permission');
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect(page.getByRole('button', { name: 'Allow once' })).toBeVisible();
  await page.getByRole('button', { name: 'Allow once' }).click();
  await expect(page.getByText('other: once', { exact: true })).toBeVisible();
  await assistant.selectOption({ label: 'Shared instance' });
  await page.getByLabel('Message', { exact: true }).fill('Which persona is active?');
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect(page.getByText('other: Give short, plain answers.', { exact: true })).toBeVisible();

  const receivingDevice = await browser.newPage({ viewport: { width: 340, height: 330 } });
  try {
    await receivingDevice.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = async () => new AudioContext().createMediaStreamDestination().stream;
    });
    const pairing = await (await request.post('http://localhost:4185/test-pair')).json();
    await receivingDevice.goto('http://localhost:4184/');
    await receivingDevice.getByLabel('Pairing code').fill(pairing.code);
    await receivingDevice.getByRole('button', { name: 'Pair device' }).click();
    const receivingAssistant = receivingDevice.getByRole('combobox', { name: 'Assistant', exact: true });
    await expect(receivingDevice.getByRole('button', { name: 'Start conversation', exact: true })).toBeVisible();
    await receivingAssistant.selectOption({ label: compactProfile });
    await receivingDevice.getByRole('button', { name: 'Open transcript', exact: true }).click();
    await receivingDevice.getByLabel('Message', { exact: true }).fill('Say this on the second device');
    await receivingDevice.getByRole('button', { name: 'Send message' }).click();
    await expect(receivingDevice.getByText('other: Say this on the second device', { exact: true })).toBeVisible();
    await expect(page.getByText('other: Say this on the second device', { exact: true })).toHaveCount(0);
    await receivingAssistant.selectOption({ label: 'Shared instance' });
    await receivingDevice.getByRole('button', { name: 'Back to voice' }).click();
    await receivingDevice.getByRole('button', { name: 'Take over' }).click();
    await expect(receivingDevice.getByRole('button', { name: 'End conversation', exact: true })).toBeVisible();
    await expect(receivingAssistant.locator('option:checked')).toHaveText('Shared instance');
    await receivingDevice.getByRole('button', { name: 'Open transcript', exact: true }).click();
    await expect(receivingDevice.getByText('other: Give short, plain answers.', { exact: true })).toBeVisible();
  } finally { await receivingDevice.close(); }

  await page.getByRole('button', { name: 'Browse OpenCode sessions' }).click();
  const sessions = page.getByRole('dialog', { name: 'OpenCode sessions' });
  await expect(sessions.getByRole('combobox', { name: 'OpenCode instance' }).locator('option:checked')).toHaveText('Other OpenCode');
  await sessions.getByRole('button', { name: new RegExp(`Ask for permission ${compactProfile}`) }).click();
  await expect(sessions).toBeHidden();
  await expect(page.getByRole('region', { name: 'Voice controls' })).toBeFocused();
  await page.getByRole('button', { name: 'Open transcript', exact: true }).click();
  await expect(assistant.locator('option:checked')).toHaveText(compactProfile);
  await expect(page.getByText('other: once', { exact: true })).toBeVisible();
  await expect(page.getByText('other: Give short, plain answers.', { exact: true })).toHaveCount(0);
  await page.getByLabel('Message', { exact: true }).fill('Which persona is active?');
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect(page.getByText('other: Use a conversational tone.', { exact: true })).toBeVisible();
  await expect(page.getByText('other: once', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Browse OpenCode sessions' }).click();
  await sessions.getByRole('button', { name: 'New conversation' }).click();
  await expect(page.getByText('other: once', { exact: true })).toHaveCount(0);
  await expectNoOuterOverflow(page);
});

test('keeps two voice conversations open and pauses between their speakers', async ({ page, request }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop');
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => new AudioContext().createMediaStreamDestination().stream;
  });
  const plays: number[] = [];
  const ended: string[] = [];
  page.on('websocket', (socket) => socket.on('framesent', ({ payload }) => {
    if (typeof payload !== 'string') return;
    const command = JSON.parse(payload);
    if (command.type === 'speech.play') plays.push(performance.now());
    if (command.type === 'session.end') ended.push(command.conversationId);
  }));
  const { code, url } = await (await request.post('http://localhost:4185/test-queue')).json();
  await page.goto(url);
  await page.getByLabel('Pairing code').fill(code);
  await page.getByRole('button', { name: 'Pair device' }).click();
  await page.getByRole('button', { name: 'Start conversation' }).click();
  await expect(page.getByText('Replying to April')).toBeVisible();
  await page.getByRole('button', { name: 'Open transcript', exact: true }).click();
  const send = async (text: string) => {
    await page.getByLabel('Message', { exact: true }).fill(text);
    await page.getByRole('button', { name: 'Send message' }).click();
  };
  await send('Check the fixture');
  await expect.poll(() => plays.length).toBe(1);
  const assistant = page.getByRole('region', { name: 'Voice controls' }).getByRole('combobox', { name: 'Assistant' });
  await assistant.selectOption('rhiza');
  await expect(page.getByText('Replying to Rhiza')).toBeVisible();
  await send('Rhiza, reply while April works');
  await expect(page.getByText('other: Rhiza, reply while April works', { exact: true })).toBeVisible();
  await expect.poll(() => plays.length).toBe(2);
  expect(plays[1] - plays[0]).toBeGreaterThanOrEqual(1000);
  expect(ended).toHaveLength(0);
  await expect(assistant).toHaveValue('rhiza');
  const completed = await request.post('http://localhost:4185/test-finish-queued-reply');
  expect(completed.status()).toBe(204);
  await expect(page.getByText('Replying to April')).toBeVisible();
  await expect(assistant).toHaveValue('default');
  await expect(page.getByText('April finished the background work.', { exact: true })).toBeVisible();
  await expect(page.getByText('I’m on it.', { exact: true })).toBeVisible();
  expect(ended).toHaveLength(0);
  await page.getByRole('button', { name: 'End conversation', exact: true }).click();
  await expect(page.getByText('Replying to Rhiza')).toBeVisible();
  await expect(assistant).toHaveValue('rhiza');
  expect(ended).toHaveLength(1);
  expect(ended[0]).toMatch(/^[a-f0-9-]{36}$/);
});

test('switches the assistant and restores its transcript from spoken input without touching the picker', async ({ page, request }) => {
  type TestWindow = Window & { injectSpeech?: (pcm: string) => void };
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const context = new AudioContext();
      await context.resume();
      const destination = context.createMediaStreamDestination();
      (window as TestWindow).injectSpeech = (pcm) => {
        const bytes = Uint8Array.from(atob(pcm), (byte) => byte.charCodeAt(0));
        const samples = new Int16Array(bytes.buffer);
        const buffer = context.createBuffer(1, samples.length, 24_000);
        buffer.copyToChannel(Float32Array.from(samples, (sample) => sample / 32768), 0);
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.connect(destination);
        source.start();
      };
      return destination.stream;
    };
  });
  const { code, url } = await (await request.post('http://localhost:4185/test-queue')).json();
  await page.goto(url);
  await page.getByLabel('Pairing code').fill(code);
  await page.getByRole('button', { name: 'Pair device' }).click();
  await page.getByRole('button', { name: 'Start conversation' }).click();
  await expect(page.getByText('Replying to April')).toBeVisible();
  const wave = await readFile('packages/gateway/src/speech/voices/alba.wav');
  const audio = wave.subarray(44, 44 + 72_000).toString('base64');
  const speak = async (text: string) => {
    const stt = await request.post('http://localhost:4185/test-utterance', { data: text });
    expect(stt.status()).toBe(204);
    await page.evaluate((pcm) => {
      const inject = (window as TestWindow).injectSpeech;
      if (!inject) throw new Error('The fixture microphone is not ready');
      inject(pcm);
    }, audio);
  };
  await speak('Rhiza, what is next?');
  await expect(page.getByText('Replying to Rhiza')).toBeVisible();
  const voice = page.getByRole('region', { name: 'Voice controls' });
  await expect(voice.getByRole('combobox', { name: 'Assistant' })).toHaveValue('rhiza');
  await page.getByRole('button', { name: 'Open transcript', exact: true }).click();
  await expect(page.getByText('other: what is next?', { exact: true })).toBeVisible();
  await speak('Switch to April.');
  await expect(page.getByRole('combobox', { name: 'Assistant', exact: true })).toHaveValue('default');
  await expect(page.getByText('Switch to April.', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Back to voice', exact: true }).click();
  await speak('Switch to Rhiza.');
  await expect(voice.getByRole('combobox', { name: 'Assistant' })).toHaveValue('rhiza');
  await page.getByRole('button', { name: 'End conversation', exact: true }).click();
  await expect(voice.getByRole('combobox', { name: 'Assistant' })).toHaveValue('default');
  await speak('Switch to Rhiza.');
  await expect(voice.getByRole('combobox', { name: 'Assistant' })).toHaveValue('rhiza');
  await page.getByRole('button', { name: 'Open transcript', exact: true }).click();
  await expect(page.getByText('other: what is next?', { exact: true })).toBeVisible();
});

test('a pairing link enrolls a browser without exposing gateway settings', async ({ page, request }) => {
  const { code } = await (await request.post('http://localhost:4185/test-pair')).json();
  await page.goto(`/#pair=${code}`);
  await expect(page.getByRole('heading', { name: 'Pair your device' })).toBeVisible();
  await expect(page.getByLabel('Pairing code')).toHaveValue(code);
  await expect(page).toHaveURL(/\/$/);
  expect((await request.get('/api/profiles/default')).status()).toBe(401);
  await page.getByRole('button', { name: 'Pair device' }).click();
  await expect(page.getByRole('button', { name: 'Settings', exact: true })).toBeVisible();
  expect((await request.post('/api/pair', { data: { code, name: 'Second use' } })).status()).toBe(401);
});

test('shares a one-time pairing link without signing out an already paired browser', async ({ page, browser, request }, testInfo) => {
  const { code, url } = await (await request.post('http://localhost:4185/test-invite')).json();
  const pairEndpoint = new URL('/api/pair', url).href;
  const paired = await request.post(pairEndpoint, { data: { code, name: 'Inviting device' } });
  expect(paired.status()).toBe(201);
  const { token } = await paired.json() as { token: string };
  await page.addInitScript((deviceToken) => {
    if (!localStorage.getItem('assistant.device-token')) localStorage.setItem('assistant.device-token', deviceToken);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (value: string) => sessionStorage.setItem('test.pairing-link', value) }
    });
  }, token);
  await page.goto(url);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('tablist', { name: 'Settings sections' }).getByRole('tab', { name: 'Devices' }).click();
  await page.getByRole('button', { name: 'Generate pairing code' }).click();
  await page.getByRole('button', { name: 'Copy pairing link' }).click();
  await expect(page.getByRole('button', { name: 'Link copied' })).toBeVisible();
  const invite = (await page.locator('.pairing-invite code').innerText()).trim();
  const link = new URL((await page.evaluate(() => sessionStorage.getItem('test.pairing-link')))!);
  expect(link.hash).toBe(`#pair=${invite}`);

  await page.goto(link.href);
  await expect(page).toHaveURL(`${link.origin}/`);
  expect(await page.evaluate(() => localStorage.getItem('assistant.device-token'))).toBe(token);
  await expect(page.getByRole('heading', { name: 'Pair your device' })).toHaveCount(0);

  const receiver = await browser.newPage({ viewport: testInfo.project.use.viewport, isMobile: testInfo.project.use.isMobile });
  try {
    await receiver.goto(link.href);
    await expect(receiver).toHaveURL(`${link.origin}/`);
    await expect(receiver.getByLabel('Pairing code')).toHaveValue(invite);
    expect(await receiver.evaluate(() => localStorage.getItem('assistant.device-token'))).toBeNull();
    await receiver.getByRole('button', { name: 'Pair device' }).click();
    await expect(receiver.getByRole('button', { name: 'Start conversation' })).toBeEnabled();
    const repeated = await request.post(pairEndpoint, { data: { code: invite, name: 'Used link' } });
    expect(repeated.status()).toBe(401);
  } finally {
    await receiver.close();
  }
});
