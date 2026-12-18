import { chromium } from '@playwright/test';

const browser = await chromium.connectOverCDP('http://127.0.0.1:9322', { noDefaults: true });
try {
  const context = browser.contexts()[0];
  const page = context.pages().find((entry) => entry.url().includes(':4184'));
  if (!page) throw new Error('Qt WebEngine did not load the mock gateway');
  await page.getByRole('heading', { name: 'Pair your device' }).waitFor();
  await page.waitForFunction(() => document.documentElement.dataset.host === 'widget');
  const { code } = await (await fetch('http://127.0.0.1:4185/test-pair', { method: 'POST' })).json() as { code: string };
  await page.getByLabel('Pairing code').fill(code);
  await page.getByRole('button', { name: 'Pair device' }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByLabel('Name', { exact: true }).fill('Widget test profile');
  await page.getByRole('button', { name: 'Save as new' }).click();
  const picker = page.getByRole('combobox', { name: 'Active profile' });
  await picker.getByText('Widget test profile').waitFor();
  await picker.click();
  const menu = page.getByRole('listbox', { name: 'Active profile' });
  await menu.getByRole('option', { name: 'Personal Assistant' }).waitFor();
  const anchor = await picker.boundingBox();
  const options = await menu.boundingBox();
  if (!anchor || !options || options.x > anchor.x || options.x + options.width < anchor.x ||
      Math.min(Math.abs(options.y - anchor.y - anchor.height), Math.abs(options.y + options.height - anchor.y)) > 6) {
    throw new Error('The profile menu is detached from its control');
  }
  await picker.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await picker.click();
  await menu.getByRole('option', { name: 'Personal Assistant' }).click();
  await picker.getByText('Personal Assistant').waitFor();

  const settingsSections = page.getByRole('navigation', { name: 'Settings sections' });
  await settingsSections.getByRole('button', { name: 'Audio', exact: true }).click();
  const provider = page.getByRole('combobox', { name: 'Voice provider' });
  await provider.click();
  await page.getByRole('option', { name: 'lab-fixture · lab' }).click();
  const model = page.getByRole('combobox', { name: 'Transcription model' });
  await model.click();
  await page.getByRole('option', { name: 'audio/stt-alternate', exact: true }).click();
  if (await model.inputValue() !== 'audio/stt-alternate') throw new Error('Selecting a model suggestion did not update the input');

  await settingsSections.getByRole('button', { name: 'Devices', exact: true }).click();
  await Promise.all([
    page.waitForEvent('domcontentloaded'),
    page.getByRole('button', { name: 'Reload Assistant' }).click()
  ]);
  await page.waitForFunction(() => document.documentElement.dataset.host === 'widget');
  await page.getByRole('button', { name: 'Open transcript', exact: true }).click();
  await page.getByLabel('Message', { exact: true }).fill('/delegate Read a KDE fixture issue');
  await page.getByRole('button', { name: 'Send message' }).click();
  await page.getByRole('button', { name: 'Task history', exact: true }).click();
  await page.getByRole('article').filter({ hasText: 'Read a KDE fixture issue' }).getByText('Completed', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Back to transcript', exact: true }).click();
  await page.getByRole('button', { name: 'Back to voice', exact: true }).click();
  const overflow = await page.evaluate(() => ({
    width: document.documentElement.scrollWidth > innerWidth,
    height: document.documentElement.scrollHeight > innerHeight
  }));
  if (overflow.width || overflow.height) throw new Error('Qt WebEngine widget overflows the document');
  await page.getByRole('button', { name: 'End conversation' }).click();
  await page.getByRole('button', { name: 'Start conversation' }).click();
  try {
    await page.getByText('Mic live', { exact: false }).waitFor({ timeout: 14_000 });
  } catch (error) {
    console.error(await page.locator('main').innerText());
    throw error;
  }
  await page.getByRole('button', { name: 'End conversation' }).click();
  const { url } = await (await fetch('http://127.0.0.1:4185/test-opencode-url')).json() as { url: string };
  await page.evaluate(async (url) => {
    const headers = {
      authorization: `Bearer ${localStorage.getItem('assistant.device-token')}`, 'content-type': 'application/json'
    };
    const register = async (name: string) => {
      const result = await fetch('/api/opencode-instances', {
        method: 'POST', headers, body: JSON.stringify({ name, url, auth: { type: 'none' } })
      });
      if (!result.ok) throw new Error('Could not register the test instance');
      return result.json();
    };
    const instance = await register('Qt fixture');
    await register('Qt alternate');
    const profile = await (await fetch('/api/profiles/default', { headers })).json();
    const saved = await fetch('/api/profiles', { method: 'POST', headers, body: JSON.stringify({
      ...profile, name: 'Qt session profile', voice: { provider: 'lab-fixture', voice: 'default' },
      delegation: { ...profile.delegation, instanceId: instance.id }
    }) });
    if (!saved.ok) throw new Error('Could not save the test profile');
  }, url);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await settingsSections.getByRole('button', { name: 'Devices', exact: true }).click();
  await Promise.all([page.waitForEvent('domcontentloaded'), page.getByRole('button', { name: 'Reload Assistant' }).click()]);
  await page.waitForFunction(() => document.documentElement.dataset.host === 'widget');
  const deck = page.getByRole('region', { name: 'Voice controls' });
  const voiceActions = deck.locator('.deck-actions');
  const voiceStart = voiceActions.getByRole('button', { name: 'Start conversation' });
  const controls = await Promise.all([
    voiceActions.getByRole('button', { name: 'Settings' }).boundingBox(),
    voiceActions.getByRole('button', { name: 'Open transcript' }).boundingBox(),
    voiceActions.getByRole('button', { name: 'Browse OpenCode sessions' }).boundingBox(),
    voiceActions.getByRole('combobox', { name: 'Assistant' }).boundingBox(),
    voiceStart.boundingBox()
  ]);
  const caption = await deck.locator('.scope').getByText('Start conversation', { exact: true }).boundingBox();
  const row = controls[0];
  if (!caption || !row || row.y < caption.y + caption.height || (await voiceStart.textContent())?.trim() !== '' ||
      controls.some((control, index) => !control || Math.abs(control.y + control.height / 2 - row.y - row.height / 2) > 1 ||
        (index > 0 && control.x <= controls[index - 1]!.x + controls[index - 1]!.width))) {
    throw new Error('The KDE voice buttons and caption are not in their expected positions');
  }
  await page.getByRole('button', { name: 'Open transcript', exact: true }).click();
  const assistant = page.getByRole('combobox', { name: 'Assistant', exact: true });
  await assistant.click();
  await page.getByRole('option', { name: 'Qt session profile' }).click();
  await page.getByLabel('Message', { exact: true }).fill('Remember this KDE message');
  await page.getByRole('button', { name: 'Send message' }).click();
  await page.getByText('other: Remember this KDE message', { exact: true }).waitFor();
  await assistant.click();
  await page.getByRole('option', { name: 'Personal Assistant' }).click();
  await page.getByRole('button', { name: 'Browse OpenCode sessions' }).click();
  const sessions = page.getByRole('dialog', { name: 'OpenCode sessions' });
  const instance = sessions.getByRole('combobox', { name: 'OpenCode instance' });
  await instance.click();
  await page.getByRole('option', { name: 'Qt alternate' }).click();
  await instance.getByText('Qt alternate').waitFor();
  await instance.click();
  await page.getByRole('option', { name: 'Qt fixture' }).click();
  await sessions.getByRole('button', { name: /Remember this KDE message Qt session profile/ }).click();
  await sessions.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.activeElement?.id === 'voice-controls');
  await assistant.getByText('Qt session profile').waitFor();
  await page.getByRole('button', { name: 'Open transcript', exact: true }).click();
  await page.getByText('other: Remember this KDE message', { exact: true }).waitFor();
  console.log('Qt WebEngine verified anchored menus, reload, task delegation, microphone permission, and session switching with profile and history restoration.');
} finally {
  await browser.close();
}
