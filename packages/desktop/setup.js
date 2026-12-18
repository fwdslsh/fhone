const item = id => document.getElementById(id);
const form = document.querySelector('form');
const routes = {
  connect: ['Connect to fhone', 'Paste your pairing link, or enter the address of an existing fhone setup.'],
  opencode: ['Find your OpenCode installation', 'Fhone checks for OpenCode 2 on this computer.'],
  'opencode-remote': ['Connect to your OpenCode server', 'Enter the HTTPS address and password for OpenCode 2. The server needs the fhone plugin.'],
  managed: ['Start dedicated OpenCode', 'Fhone runs its bundled OpenCode 2 in a private workspace.'],
  docker: ['Connect Docker to OpenCode', 'Fhone checks Docker Compose, then asks for an OpenCode 2 server the container can reach.']
};
let step = 'start';
let mode = '';
let fromExisting = false;
let skipConnection = false;
let loaded = false;
let handoff = false;
let kde = false;
let busy = false;
let checking = false;
let ready = false;
let installed;
let needsAddress = false;
let manualConnection = false;
let verification;
let tested = false;
let previewUrl;
let requirementRequest = 0;
let savedKeys = [];
let rememberedKey;

function selectedKey() {
  return savedKeys.find(key => key.id === item('saved-key').value);
}

function customSpeech() {
  return selectedKey()?.console === false || item('custom-speech').checked;
}

function message(id, text) {
  item(id).textContent = text ?? '';
  item(id).hidden = !text;
  if (id === 'error' || id === 'status') updateActions();
}

function updateActions() {
  item('wizard-actions').hidden = ['error', 'status', 'back', 'test', 'submit'].every(id => item(id).hidden);
}

function active(id, visible, disabled = !visible) {
  const element = item(id);
  element.hidden = !visible;
  if (element instanceof HTMLFieldSetElement) element.disabled = disabled;
}

function steps() {
  const labels = handoff ? [] : fromExisting ? ['start', 'existing'] : ['start'];
  if (!skipConnection) labels.push('connection');
  if (mode !== 'connect') {
    if (installed !== 'ready') labels.push('voice');
    labels.push('finish');
  }
  return labels;
}

function updateFields() {
  const choosing = step === 'start' || step === 'existing';
  const connection = step === 'connection';
  const voice = step === 'voice';
  const finish = step === 'finish';
  const hosted = installed === 'ready';
  const saved = selectedKey();
  const custom = customSpeech();
  const showSpeech = voice && (mode !== 'managed' || custom);
  const separatePlayback = item('separate-playback').checked;
  const phone = finish && mode === 'managed';
  const auth = item('auth').value;

  const pages = steps();
  const number = pages.indexOf(step) + 1;
  item('step-count').textContent = choosing || checking ? `Step ${number}` : `Step ${number} of ${pages.length}`;
  const headings = {
    start: ['How will you use fhone?', 'Choose what will run your assistant.'],
    existing: ['What do you already have?', 'Choose the option that matches what you want to connect.'],
    connection: handoff
      ? ['Connect to your OpenCode server', 'Fhone will look for the server that opened this setup.']
      : routes[mode],
    voice: mode === 'managed'
      ? ['Set up your model and voice', 'An OpenCode Console key covers both. You can also connect your own speech services.']
      : ['Choose your voice services', 'Choose the services that transcribe your speech and read replies aloud.'],
    finish: [hosted ? 'Ready to connect' : 'Test and finish', hosted
      ? 'Fhone is already set up on this gateway. Open the app to start a conversation.'
      : 'Play a short sample and check that your speech services work before finishing.']
  };
  const [title, description] = headings[step];
  item('step-title').textContent = title;
  item('intro').textContent = description;

  active('start', step === 'start', step !== 'start' || !loaded);
  active('existing', step === 'existing');
  active('connection-step', connection);
  active('connect', connection && mode === 'connect', !connection || mode !== 'connect' || busy);
  active('requirements', connection && mode !== 'connect' && (checking || !needsAddress));
  active('remote-opencode', connection && needsAddress, !connection || !needsAddress || busy);
  active('docker', connection && mode === 'docker' && ready, !connection || mode !== 'docker' || !ready || busy);
  active('opencode', connection && mode === 'opencode' && ready && !installed);
  active('basic', connection && mode === 'docker' && auth === 'basic');
  active('bearer', connection && mode === 'docker' && auth === 'bearer');
  item('retry').hidden = checking || needsAddress || (ready && !manualConnection);
  item('retry').disabled = busy;
  item('retry').textContent = ready ? 'Use a different server' : 'Check again';
  for (const button of document.querySelectorAll('#requirements [data-help]')) {
    button.hidden = checking || ready || button.dataset.help !== mode;
  }

  active('voice-step', voice);
  active('managed', voice && mode === 'managed', !voice || mode !== 'managed' || busy);
  active('saved-keys', savedKeys.length > 0);
  active('manual-key', !saved);
  active('custom-speech-option', saved?.console !== false);
  active('saved-key-speech', saved?.console === false);
  active('console-help', !custom);
  active('custom-help', custom);
  item('model-key-label').textContent = custom ? 'OpenAI API key (optional)' : 'OpenCode Console API key';
  item('model-key').disabled = Boolean(saved);
  item('model-key').required = !custom && !saved;
  active('speech', showSpeech);
  for (const section of item('speech').querySelectorAll('fieldset')) section.disabled = !showSpeech || busy;
  active('playback-connection', showSpeech && separatePlayback, !showSpeech || !separatePlayback || busy);
  const service = separatePlayback ? 'Transcription' : 'Speech service';
  item('stt-legend').textContent = service;
  item('stt-url-label').textContent = `${service} base URL`;
  item('stt-token-label').textContent = `${service} API key`;
  active('finish-step', finish);
  active('phone-access', phone, !phone || busy);
  active('phone-settings', phone && item('allow-phone').checked);
  active('widget-options', kde && !handoff && (finish || (connection && mode === 'connect')));
  item('widget').disabled = busy;
  item('back').hidden = number === 1;
  item('back').disabled = busy;
  item('test').hidden = !finish || hosted;
  item('test').disabled = busy;
  item('test').classList.toggle('secondary', tested);
  item('submit').hidden = choosing || (finish && !hosted && !tested);
  item('submit').textContent = connection && mode === 'connect' ? 'Connect'
    : connection && needsAddress ? 'Connect to OpenCode'
      : finish ? hosted ? mode === 'managed' ? 'Save and open fhone' : 'Open fhone' : 'Finish'
        : 'Continue';
  item('submit').disabled = choosing || busy || checking ||
    (connection && mode !== 'connect' && !ready && !needsAddress) || (finish && !hosted && !tested);
  updateActions();
}

function go(next) {
  step = next;
  message('error', '');
  message('status', '');
  updateFields();
  item('step-body').scrollTop = 0;
  item('step-title').focus();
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
  checking = mode !== 'connect';
  ready = false;
  installed = undefined;
  needsAddress = false;
  manualConnection = false;
  resetTest();
  updateFields();
  if (mode === 'connect') return;
  message('requirement-status', mode === 'managed' ? 'Starting dedicated OpenCode…' : 'Checking the connection…');
  try {
    const result = await window.gatewaySetup.requirements(mode);
    if (request !== requirementRequest) return;
    showRequirements(result);
    if (result.ok && (mode === 'managed' || handoff || (mode === 'opencode' && result.installed))) {
      skipConnection = true;
      afterConnection();
    }
  } catch {
    if (request === requirementRequest) message('requirement-status', 'Could not check the connection. Try again.');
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
  savedKeys = result.savedKeys ?? [];
  item('saved-key').replaceChildren(new Option('Enter an API key', ''), ...savedKeys.map(key =>
    new Option(`Use saved ${key.provider} key (${key.source})`, key.id)));
  const consoleKeys = savedKeys.filter(key => key.console);
  const initial = rememberedKey === undefined && !item('model-key').value && consoleKeys.length === 1 ? consoleKeys[0] : undefined;
  const selected = savedKeys.find(key => key.provider === rememberedKey?.provider && key.source === rememberedKey?.source);
  item('saved-key').value = (selected ?? initial)?.id ?? '';
  item('proxy-target').value = result.proxyTarget ?? '';
  message('requirement-status', result.message);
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

function speechService(kind) {
  return kind === 'tts' && item('separate-playback').checked ? 'tts' : 'stt';
}

function endpoint(kind) {
  const service = speechService(kind);
  return {
    url: item(`${service}-url`).value,
    model: item(`${kind}-model`).value,
    token: item(`${service}-token`).value
  };
}

function draft(mode) {
  return {
    ...(mode === 'managed' ? {
      credentialId: selectedKey()?.id, modelKey: selectedKey() ? undefined : item('model-key').value, customSpeech: customSpeech()
    } : {}),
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
window.gatewaySetup.read().then(({ origin, managed, phoneOrigin, issue, kde: hasKde, handoff: fromOpenCode }) => {
  handoff = fromOpenCode;
  kde = hasKde;
  loaded = true;
  item('origin').value = origin;
  item('allow-phone').checked = Boolean(phoneOrigin);
  item('phone-origin').value = phoneOrigin ?? '';
  if (handoff) {
    mode = 'opencode';
    go('connection');
    void requirements();
  } else if (issue && origin) {
    mode = managed ? 'managed' : 'connect';
    fromExisting = !managed;
    go('connection');
  } else updateFields();
  message('error', issue);
}).catch(() => message('error', 'Setup is unavailable. Close and reopen this window.'));

item('connect-existing').addEventListener('click', () => {
  fromExisting = true;
  skipConnection = false;
  go('existing');
});
for (const button of document.querySelectorAll('[data-route]')) {
  button.addEventListener('click', () => {
    fromExisting = step === 'existing';
    mode = button.dataset.route;
    skipConnection = false;
    go('connection');
    void requirements();
  });
}

item('back').addEventListener('click', () => {
  const pages = steps();
  const previous = pages[pages.indexOf(step) - 1];
  if (checking) {
    ++requirementRequest;
    checking = false;
  }
  item('preview').pause();
  go(previous);
});
item('retry').addEventListener('click', () => void requirements());

form.addEventListener('input', event => {
  const id = event.target.id;
  if (id === 'saved-key') rememberedKey = selectedKey() ?? null;
  if (step === 'voice' || id === 'opencode-url' || id === 'username' || id === 'password' || id === 'opencode-token' || id === 'auth') {
    const transcriptionChanged = ['stt-url', 'stt-token'].includes(id);
    const playbackChanged = ['separate-playback', 'tts-url', 'tts-token'].includes(id) ||
      (transcriptionChanged && !item('separate-playback').checked);
    if (transcriptionChanged) item('stt-choices').replaceChildren();
    if (playbackChanged) item('tts-choices').replaceChildren();
    if (playbackChanged || id === 'tts-model') item('voices-choices').replaceChildren();
    if (transcriptionChanged || playbackChanged) message('catalog-status', '');
    resetTest();
  }
  message('error', '');
  updateFields();
});

for (const button of document.querySelectorAll('[data-help], #console, #phone-help')) {
  button.addEventListener('click', () => {
    window.gatewaySetup.installHelp(button.dataset.help ?? (button.id === 'console' ? 'console' : 'phone'))
      .catch(() => message('error', 'Could not open the instructions.'));
  });
}
const catalogButtons = Array.from(document.querySelectorAll('[data-catalog]'));
for (const button of catalogButtons) {
  button.addEventListener('click', () => {
    const target = button.dataset.catalog;
    const prefix = target === 'stt' ? 'stt' : 'tts';
    if (!item(`${speechService(prefix)}-url`).reportValidity()) return;
    const field = item(target === 'voices' ? 'voice' : `${prefix}-model`);
    void run(async () => {
      const { choices, recommended, issue } = await window.gatewaySetup.check({
        mode, action: 'catalog', input: { target, endpoint: endpoint(prefix) }
      });
      if (issue) return issue;
      item(`${target}-choices`).replaceChildren(...choices.map(value => new Option(value, value)));
      if (recommended && !field.value.trim()) {
        field.value = recommended;
        field.dispatchEvent(new Event('input', { bubbles: true }));
        message('catalog-status', 'Filled in the only choice returned by your provider.');
      } else {
        message('catalog-status', choices.length ? 'Choose a suggestion in the field or enter your own ID.'
          : 'This service did not list any choices. Enter the ID from your provider.');
      }
    }, 'Looking for provider choices…').then(() => field.focus());
  });
}

item('widget').addEventListener('click', () => {
  void run(window.gatewaySetup.installWidget, 'Installing the Plasma widget…', 'Widget installed. Add fhone from Plasma’s widget picker.');
});
item('test').addEventListener('click', () => {
  resetTest();
  void run(async () => {
    const result = await window.gatewaySetup.check({ mode, action: 'preview', input: draft(mode) });
    if (result.issue) return result.issue;
    showTest(result);
  }, 'Checking OpenCode and both speech services…');
});

function afterConnection() {
  go(installed === 'ready' ? 'finish' : 'voice');
}

function save() {
  const choice = mode === 'connect'
    ? { mode, origin: item('origin').value, code: item('code').value }
    : { mode, config: installed === 'ready' ? undefined : draft(mode), verification };
  if (mode === 'managed' && item('allow-phone').checked) choice.phoneOrigin = item('phone-origin').value;
  void run(() => window.gatewaySetup.save(choice), mode === 'connect' ? 'Connecting…' : 'Preparing the gateway…');
}

form.addEventListener('submit', event => {
  event.preventDefault();
  if (item('submit').disabled) return;
  if (step === 'connection' && needsAddress) {
    const remote = { url: item('remote-url').value, password: item('remote-password').value };
    void run(async () => {
      const result = await window.gatewaySetup.locate(remote);
      if (!result.ok) return result.message;
      showRequirements(result);
      manualConnection = true;
      item('remote-password').value = '';
      afterConnection();
    }, 'Connecting to OpenCode…');
  } else if (step === 'connection' && mode !== 'connect') {
    afterConnection();
  } else if (step === 'voice') {
    go('finish');
  } else {
    save();
  }
});

updateFields();
