const item = id => document.getElementById(id);
const form = document.querySelector('form');
const catalogButtons = Array.from(document.querySelectorAll('[data-catalog]'));
const helpButtons = Array.from(document.querySelectorAll('[data-help]'));
let busy = false;
let checking = false;
let ready = false;
let tested = false;
let installed;
let handoff = false;
let needsAddress = false;
let verification;
let previewUrl;
let requirementRequest = 0;

function message(id, text) {
  item(id).textContent = text;
  item(id).hidden = !text;
}

function active(id, visible, disabled = !visible) {
  const element = item(id);
  element.hidden = !visible;
  if (element instanceof HTMLFieldSetElement) element.disabled = disabled;
}

function currentMode() {
  return form.elements.mode.value;
}

function updateFields() {
  const mode = currentMode();
  const ownGateway = mode !== 'connect';
  const showForm = ownGateway && ready && installed !== 'ready';
  const customSpeech = item('custom-speech').checked;
  const showSpeech = showForm && (mode !== 'managed' || customSpeech);
  const showAdvanced = mode === 'managed' && ready;
  const auth = item('auth').value;
  active('requirements', ownGateway);
  active('remote-opencode', mode === 'opencode' && needsAddress, busy || mode !== 'opencode' || !needsAddress);
  active('connect', !ownGateway, busy || ownGateway);
  active('docker', showForm && mode === 'docker', busy || !showForm || mode !== 'docker');
  active('managed', showForm && mode === 'managed', busy || !showForm || mode !== 'managed');
  active('console-help', !customSpeech);
  active('custom-help', customSpeech);
  item('model-key-label').textContent = customSpeech ? 'OpenAI API key (optional)' : 'OpenCode Console API key';
  item('model-key').required = !customSpeech;
  active('opencode', showForm && mode === 'opencode' && !installed);
  active('basic', mode === 'docker' && auth === 'basic');
  active('bearer', mode === 'docker' && auth === 'bearer');
  active('speech', showSpeech);
  for (const section of item('speech').querySelectorAll('fieldset')) section.disabled = !showSpeech || busy;
  active('advanced', showAdvanced);
  active('phone-access', showAdvanced, !showAdvanced || busy);
  active('phone-settings', showAdvanced && item('allow-phone').checked);
  for (const button of helpButtons) button.hidden = checking || ready || button.dataset.help !== mode;
  item('retry').hidden = needsAddress;
  item('retry').disabled = checking || busy;
  item('modes').hidden = handoff;
  item('modes').disabled = busy;
  item('widget').disabled = busy;
  item('test').hidden = !showForm;
  item('test').disabled = busy;
  item('test').textContent = installed && mode === 'opencode' ? 'Test voice' : 'Test and preview';
  item('submit').textContent = installed === 'ready' ? mode === 'managed' ? 'Save and open fhone' : 'Open fhone'
    : installed ? 'Finish' : ownGateway ? 'Set up and connect' : 'Connect';
  item('submit').disabled = busy || (ownGateway && (!ready || (installed !== 'ready' && !tested)));
}

function resetTest() {
  tested = false;
  verification = undefined;
  active('test-result', false);
  const player = item('preview');
  player.removeAttribute('src');
  player.load();
  player.hidden = true;
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = undefined;
}

async function requirements() {
  const request = ++requirementRequest;
  const mode = currentMode();
  checking = mode !== 'connect';
  ready = false;
  installed = undefined;
  needsAddress = false;
  resetTest();
  updateFields();
  if (mode === 'connect') return;
  message('requirement-status', mode === 'managed' ? 'Starting dedicated OpenCode…' : 'Checking this computer…');
  try {
    const result = await window.gatewaySetup.requirements(mode);
    if (request !== requirementRequest) return;
    showRequirements(result);
  } catch {
    if (request === requirementRequest) message('requirement-status', 'Could not check this computer. Try again.');
  } finally {
    if (request === requirementRequest) {
      checking = false;
      updateFields();
    }
  }
}

function showRequirements(result) {
  ready = result.ok;
  installed = result.installed;
  needsAddress = result.remote === true;
  item('proxy-target').value = result.proxyTarget ?? '';
  message('requirement-status', result.message);
  updateFields();
}

async function run(action, start, success = '') {
  busy = true;
  updateFields();
  message('error', '');
  message('status', start);
  try {
    const issue = await action();
    message('error', issue);
    message('status', issue ? '' : success);
  } catch {
    message('error', 'Setup could not complete. Try again.');
    message('status', '');
  } finally {
    busy = false;
    updateFields();
  }
}

function endpoint(prefix) {
  return {
    url: item(`${prefix}-url`).value,
    model: item(`${prefix}-model`).value,
    token: item(`${prefix}-token`).value
  };
}

function draft(mode) {
  return {
    ...(mode === 'managed' ? { modelKey: item('model-key').value, customSpeech: item('custom-speech').checked } : {}),
    opencode: mode === 'docker' ? {
      url: item('opencode-url').value, auth: item('auth').value, username: item('username').value,
      password: item('password').value, token: item('opencode-token').value
    } : undefined,
    stt: endpoint('stt'), tts: endpoint('tts'), voice: item('voice').value
  };
}

function showTest(result) {
  const checks = [
    result.openCodeIssue ?? 'OpenCode connection verified.',
    result.speechIssue ?? 'Speech preview generated.',
    result.transcriptionIssue ?? (result.transcript
      ? installed ? 'Transcription verified.' : `Transcription heard “${result.transcript}”`
      : 'Transcription will run once speech can generate a sample.')
  ];
  item('test-details').replaceChildren(...checks.map(text => {
    const entry = document.createElement('li');
    entry.textContent = text;
    return entry;
  }));
  if (result.audio) {
    const bytes = Uint8Array.from(atob(result.audio), byte => byte.charCodeAt(0));
    previewUrl = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
    const player = item('preview');
    player.src = previewUrl;
    player.hidden = false;
    void player.play().catch(() => {});
  }
  active('test-result', true);
  tested = Boolean(result.audio && result.transcript && !result.openCodeIssue && !result.speechIssue && !result.transcriptionIssue);
  verification = result.verification;
}

window.gatewaySetup.onProgress(text => message('status', text));
window.gatewaySetup.read().then(({ origin, managed, phoneOrigin, issue, kde, handoff: fromOpenCode }) => {
  handoff = fromOpenCode;
  if (handoff) {
    form.elements.mode.value = 'opencode';
    item('intro').textContent = 'Set up fhone for your OpenCode instance.';
  } else if (managed) form.elements.mode.value = 'managed';
  item('origin').value = origin;
  item('allow-phone').checked = Boolean(phoneOrigin);
  item('phone-origin').value = phoneOrigin ?? '';
  item('advanced').open = Boolean(phoneOrigin);
  item('widget').hidden = handoff || !kde;
  message('error', issue);
  updateFields();
  if (handoff || managed) void requirements();
}).catch(() => message('error', 'Gateway settings are unavailable. Close and reopen this window.'));

item('retry').addEventListener('click', () => void requirements());
item('remote-connect').addEventListener('click', () => {
  if (!item('remote-url').reportValidity() || !item('remote-password').reportValidity()) return;
  const remote = { url: item('remote-url').value, password: item('remote-password').value };
  void run(async () => {
    const result = await window.gatewaySetup.locate(remote);
    showRequirements(result);
    if (result.ok) item('remote-password').value = '';
  }, 'Connecting to OpenCode…');
});
item('modes').addEventListener('change', () => {
  message('error', '');
  message('status', '');
  message('catalog-status', '');
  for (const target of ['stt', 'tts', 'voices']) item(`${target}-choices`).replaceChildren();
  void requirements();
});

form.addEventListener('input', event => {
  if (event.target.name === 'mode' || currentMode() === 'connect') return;
  const id = event.target.id;
  if (id === 'allow-phone' || id === 'phone-origin') {
    updateFields();
    return;
  }
  if (['stt-url', 'stt-token'].includes(id)) item('stt-choices').replaceChildren();
  if (['tts-url', 'tts-token'].includes(id)) item('tts-choices').replaceChildren();
  if (['tts-url', 'tts-token', 'tts-model'].includes(id)) item('voices-choices').replaceChildren();
  if (id.endsWith('-url') || id.endsWith('-token')) message('catalog-status', '');
  resetTest();
  updateFields();
});

for (const button of helpButtons) {
  button.addEventListener('click', () => {
    window.gatewaySetup.installHelp(button.dataset.help).catch(() => message('error', 'Could not open the instructions.'));
  });
}
item('console').addEventListener('click', () => {
  window.gatewaySetup.installHelp('console').catch(() => message('error', 'Could not open OpenCode Console.'));
});
item('phone-help').addEventListener('click', () => {
  window.gatewaySetup.installHelp('phone').catch(() => message('error', 'Could not open the HTTPS setup guide.'));
});
for (const button of catalogButtons) {
  button.addEventListener('click', () => {
    const target = button.dataset.catalog;
    const mode = currentMode();
    const prefix = target === 'stt' ? 'stt' : 'tts';
    if (!item(`${prefix}-url`).reportValidity()) return;
    const field = item(target === 'voices' ? 'voice' : `${prefix}-model`);
    void run(async () => {
      const { choices, issue } = await window.gatewaySetup.check({
        mode, action: 'catalog', input: { target, endpoint: endpoint(prefix) }
      });
      if (issue) return issue;
      item(`${target}-choices`).replaceChildren(...choices.map(value => new Option(value, value)));
      message('catalog-status', choices.length
        ? 'Choose a suggestion in the field or enter your own ID.'
        : 'This service did not list any choices. Enter the ID from your provider.');
    }, 'Looking for provider choices…').then(() => field.focus());
  });
}

item('widget').addEventListener('click', () => {
  void run(window.gatewaySetup.installWidget, 'Installing the Plasma widget…', 'Add fhone from Plasma’s widget picker and enter your gateway address.');
});
item('test').addEventListener('click', () => {
  if (!ready || !form.reportValidity()) return;
  const mode = currentMode();
  resetTest();
  void run(async () => {
    const result = await window.gatewaySetup.check({ mode, action: 'preview', input: draft(mode) });
    if (result.issue) return result.issue;
    showTest(result);
  }, 'Checking OpenCode and both speech services…');
});

form.addEventListener('submit', event => {
  event.preventDefault();
  if (needsAddress) { item('remote-connect').click(); return; }
  const mode = currentMode();
  if (mode !== 'connect' && (!ready || (installed !== 'ready' && !tested))) return;
  const choice = mode === 'connect'
    ? { mode, origin: item('origin').value, code: item('code').value }
    : { mode, config: installed === 'ready' ? undefined : draft(mode), verification };
  if (mode === 'managed' && item('allow-phone').checked) choice.phoneOrigin = item('phone-origin').value;
  void run(() => window.gatewaySetup.save(choice), mode === 'connect' ? 'Connecting…' : 'Preparing the gateway…');
});
