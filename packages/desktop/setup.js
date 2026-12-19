const item = id => document.getElementById(id);
const form = document.querySelector('form');
const routes = {
  connect: ['Connect to fhone', 'Paste your pairing link, or enter the address of an existing fhone setup.'],
  fhold: ['Connect to fHold', 'Choose a running Assistant to pair with its voice gateway.'],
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
let requirementRequest = 0;
let savedKeys = [];
let rememberedKey;
let localAvailable = false;
let detectedRoute = false;
let savedOrigin = '';
let recording;
const speechChoices = new Map();
const manualKeys = new Map();
const manualProviders = new Map([
  ['opencode', 'OpenCode Console'], ['opencode-go', 'OpenCode Go'], ['openai', 'OpenAI']
]);

function selectedKey() {
  return savedKeys.find(key => key.id === item('saved-key').value);
}

function allowsConsoleSpeech() {
  const source = item('saved-key').value;
  return mode === 'managed' && (source === 'default' || source === 'opencode' || selectedKey()?.console === true);
}

function speechMode() {
  const options = ['custom'];
  if (localAvailable) options.unshift('local');
  if (allowsConsoleSpeech()) options.splice(localAvailable ? 1 : 0, 0, 'console');
  const preference = speechChoices.get(mode);
  return options.includes(preference) ? preference : options[0];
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
  if (mode !== 'connect' && mode !== 'fhold') {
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
  const fhold = connection && mode === 'fhold';
  const hosted = installed === 'ready';
  const saved = selectedKey();
  const provider = item('saved-key').value;
  const manual = manualProviders.get(provider);
  const speech = speechMode();
  const custom = speech === 'custom';
  const showSpeech = voice && custom;
  const separatePlayback = item('separate-playback').checked;
  const phone = finish && mode === 'managed' && (hosted || tested);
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
      ? ['Set up your model and voice', 'Choose how you want to talk to the OpenCode included with fhone.']
      : ['Choose your voice services', localAvailable
        ? 'Use local speech or connect a speech service you already use.'
        : 'Choose the services that transcribe your speech and read replies aloud.'],
    finish: [hosted ? 'Ready to connect' : 'Test and finish', hosted
      ? 'Fhone is already set up on this gateway. Open the app to start a conversation.'
      : localAvailable ? 'Try your microphone and hear a short reply before pairing.'
        : 'Play a short sample and check that your speech services work before finishing.']
  };
  const [title, description] = headings[step];
  item('step-title').textContent = title;
  item('intro').textContent = description;

  active('start', step === 'start', step !== 'start' || !loaded);
  active('existing', step === 'existing');
  active('connection-step', connection);
  active('connect', connection && mode === 'connect', !connection || mode !== 'connect' || busy);
  const fholdPicker = item('fhold-assistant');
  active('fhold', fhold && !checking && fholdPicker.options.length > 0, !fhold || !ready || busy);
  active('requirements', connection && mode !== 'connect' && (checking || !needsAddress));
  active('remote-opencode', connection && needsAddress, !connection || !needsAddress || busy);
  active('docker', connection && mode === 'docker' && ready, !connection || mode !== 'docker' || !ready || busy);
  active('opencode', connection && mode === 'opencode' && ready && !installed);
  active('basic', connection && mode === 'docker' && auth === 'basic');
  active('bearer', connection && mode === 'docker' && auth === 'bearer');
  item('retry').hidden = checking || needsAddress || (ready && !manualConnection && !fhold);
  item('retry').disabled = busy;
  item('retry').textContent = ready && !fhold ? 'Use a different server' : 'Check again';
  item('fhold-link').hidden = !fhold;
  item('fhold-link').disabled = busy;
  item('fhold-unavailable').hidden = !fhold || checking || !item('fhold-unavailable').childElementCount;
  for (const button of document.querySelectorAll('#requirements [data-help]')) {
    button.hidden = checking || ready || button.dataset.help !== mode;
  }

  active('voice-step', voice);
  active('managed', voice && mode === 'managed', !voice || mode !== 'managed' || busy);
  active('saved-key-help', Boolean(saved));
  active('manual-key', Boolean(manual));
  active('console-help', provider === 'opencode');
  item('model-key-label').textContent = manual ? `${manual} API key` : 'API key';
  item('model-key').disabled = !manual;
  item('model-key').required = Boolean(manual);
  active('speech-choice', voice && localAvailable, !voice || !localAvailable || busy);
  active('local-voice-options', voice && speech === 'local');
  active('console-speech-option', allowsConsoleSpeech());
  for (const choice of document.querySelectorAll('input[name="speech"]')) choice.checked = choice.value === speech;
  active('speech', showSpeech);
  for (const section of item('speech').querySelectorAll('fieldset')) section.disabled = !showSpeech || busy;
  active('playback-connection', showSpeech && separatePlayback, !showSpeech || !separatePlayback || busy);
  const service = separatePlayback ? 'Transcription' : 'Speech service';
  item('stt-legend').textContent = service;
  item('stt-url-label').textContent = `${service} base URL`;
  item('stt-token-label').textContent = `${service} API key`;
  active('finish-step', finish);
  active('spoken-test', finish && !hosted && localAvailable, busy);
  item('record').textContent = recording ? 'Send recording' : 'Try speaking';
  item('record').classList.toggle('secondary', tested);
  active('install-plugin-note', finish && mode === 'opencode' && !installed && localAvailable);
  active('phone-access', phone, !phone || busy);
  active('phone-settings', phone && item('allow-phone').checked);
  active('widget-options', kde && !handoff && ((finish && (hosted || tested)) || (connection && mode === 'connect')));
  item('widget').disabled = busy || Boolean(recording);
  item('back').hidden = number === 1;
  item('back').disabled = busy || Boolean(recording);
  item('test').hidden = !finish || hosted;
  item('test').disabled = busy || Boolean(recording);
  item('test').classList.toggle('secondary', tested || localAvailable);
  item('submit').hidden = choosing || (finish && !hosted && !tested);
  item('submit').textContent = connection && mode === 'connect' ? 'Connect'
    : fhold ? fholdPicker.selectedOptions[0]?.dataset.enable ? 'Enable and connect' : 'Open fhone'
      : connection && needsAddress ? 'Connect to OpenCode'
      : finish ? hosted ? mode === 'managed' ? 'Save and open fhone' : 'Open fhone' : 'Finish'
        : 'Continue';
  item('submit').disabled = choosing || busy || Boolean(recording) || checking ||
    (fhold && !fholdPicker.value) ||
    (connection && mode !== 'connect' && !ready && !needsAddress) || (finish && !hosted && !tested);
  updateActions();
}

function go(next) {
  if (step === 'voice' && next !== step) clearAudio('voice-sample');
  step = next;
  message('error', '');
  message('status', '');
  updateFields();
  item('step-body').scrollTop = 0;
  item('step-title').focus();
}

function clearAudio(id) {
  const player = item(id);
  const url = player.getAttribute('src');
  if (!url) return;
  player.removeAttribute('src');
  player.load();
  player.hidden = true;
  URL.revokeObjectURL(url);
}

function playAudio(id, audio) {
  const player = item(id);
  const bytes = Uint8Array.from(atob(audio), byte => byte.charCodeAt(0));
  player.src = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
  player.hidden = false;
  void player.play().catch(() => {});
}

function resetTest() {
  tested = false;
  verification = undefined;
  active('test-result', false);
  clearAudio('preview');
}

async function requirements() {
  const request = ++requirementRequest;
  checking = mode !== 'connect';
  localAvailable = false;
  ready = false;
  installed = undefined;
  needsAddress = false;
  manualConnection = false;
  resetTest();
  updateFields();
  if (mode === 'connect') return;
  message('requirement-status', mode === 'managed' ? 'Starting dedicated OpenCode…'
    : mode === 'fhold' ? 'Looking for running fHold Assistants…' : 'Checking the connection…');
  try {
    const result = await window.gatewaySetup.requirements(mode);
    if (request !== requirementRequest) return;
    showRequirements(result);
    if (result.ok && (mode === 'managed' || handoff || (mode === 'opencode' && (result.installed || detectedRoute)))) {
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
  localAvailable = result.localSpeech === true;
  if (mode === 'fhold') {
    const picker = item('fhold-assistant');
    const previous = picker.value;
    const assistants = result.assistants ?? [];
    const available = assistants.filter(({ state, canEnable }) => state === 'ready' || canEnable);
    picker.replaceChildren(...available.map(({ id, name, canEnable }) => {
      const option = new Option(canEnable ? `${name} · voice gateway off` : name, id);
      if (canEnable) option.dataset.enable = 'true';
      return option;
    }));
    picker.value = (available.find(({ id }) => id === previous)
      ?? available.find(({ origin }) => origin === savedOrigin)
      ?? available.find(({ state }) => state === 'ready') ?? available[0])?.id ?? '';
    item('fhold-unavailable').replaceChildren(...assistants.filter(({ state, canEnable }) => state !== 'ready' && !canEnable).map(({ name, state }) => {
      const entry = document.createElement('li');
      entry.textContent = `${name} · ${state === 'disabled' ? 'voice gateway off' : 'voice gateway unavailable'}`;
      return entry;
    }));
    if (assistants.some(({ state, canEnable }) => state === 'disabled' && !canEnable)) {
      message('requirement-status', 'To connect an Assistant with its gateway off, enable fhone under System → Remote workers in fHold Admin.');
    } else {
      message('requirement-status', result.message || (ready ? '' : 'Check that the fhone gateway is running in fHold Admin.'));
    }
    return;
  }
  if (mode === 'managed') {
    savedKeys = result.savedKeys ?? [];
    item('saved-key').replaceChildren(new Option('Use OpenCode’s default model', 'default'), ...savedKeys.map(key =>
      new Option(`Use saved ${key.provider} key (${key.source})`, key.id)), ...Array.from(manualProviders, ([id, name]) =>
      new Option(`Enter an ${name} key`, id)));
    const selected = savedKeys.find(key => key.provider === rememberedKey?.provider && key.source === rememberedKey?.source);
    chooseModelSource(selected?.id ?? (manualProviders.has(rememberedKey) ? rememberedKey : 'default'));
  }
  item('proxy-target').value = result.proxyTarget ?? '';
  message('requirement-status', result.message);
}

function chooseModelSource(source) {
  item('saved-key').value = source;
  rememberedKey = selectedKey() ?? source;
  item('model-key').value = manualKeys.get(source) ?? '';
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
  const localSpeech = speechMode() === 'local';
  return {
    localSpeech,
    ...(mode === 'managed' ? {
      credentialId: selectedKey()?.id,
      modelProvider: manualProviders.has(item('saved-key').value) ? item('saved-key').value : undefined,
      modelKey: item('model-key').disabled ? undefined : item('model-key').value, customSpeech: speechMode() === 'custom'
    } : {}),
    opencode: mode === 'docker' ? {
      url: item('opencode-url').value, auth: item('auth').value, username: item('username').value,
      password: item('password').value, token: item('opencode-token').value
    } : undefined,
    stt: endpoint('stt'), tts: endpoint('tts'), voice: item(localSpeech ? 'local-voice' : 'voice').value
  };
}

function showTest(result) {
  const checks = [];
  if (result.openCodeIssue) checks.push(result.openCodeIssue);
  else if (result.audio || result.reply) checks.push('OpenCode connection verified.');
  if (result.speechIssue) checks.push(result.speechIssue);
  else if (result.audio) checks.push('Speech preview generated.');
  if (result.transcriptionIssue) checks.push(result.transcriptionIssue);
  else if (result.transcript) checks.push(result.reply ? `Heard “${result.transcript}”`
    : installed ? 'Transcription verified.' : `Transcription heard “${result.transcript}”`);
  if (result.reply) checks.push(`OpenCode replied “${result.reply}”`);
  item('test-details').replaceChildren(...checks.map(text => {
    const entry = document.createElement('li');
    entry.textContent = text;
    return entry;
  }));
  if (result.audio) playAudio('preview', result.audio);
  active('test-result', true);
  tested = Boolean(result.audio && result.transcript && !result.openCodeIssue && !result.speechIssue && !result.transcriptionIssue);
  verification = result.verification;
}

window.gatewaySetup.onProgress(text => message('status', text));
window.gatewaySetup.read().then(({ origin, managed, phoneOrigin, issue, kde: hasKde, handoff: fromOpenCode, localVoices }) => {
  handoff = fromOpenCode;
  kde = hasKde;
  loaded = true;
  savedOrigin = origin;
  item('origin').value = origin;
  item('allow-phone').checked = Boolean(phoneOrigin);
  item('phone-origin').value = phoneOrigin ?? '';
  item('local-voice').replaceChildren(...localVoices.map(({ id, label }) => new Option(label, id)));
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
  if (!handoff && !origin) {
    void window.gatewaySetup.detect().then(detected => { item('detected-opencode').hidden = !detected; }).catch(() => {});
  }
}).catch(() => message('error', 'Setup is unavailable. Close and reopen this window.'));

item('connect-existing').addEventListener('click', () => {
  fromExisting = true;
  skipConnection = false;
  go('existing');
});
for (const button of document.querySelectorAll('[data-route]')) {
  button.addEventListener('click', () => {
    fromExisting = step === 'existing';
    detectedRoute = button.id === 'detected-opencode';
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
item('fhold-link').addEventListener('click', () => {
  ++requirementRequest;
  checking = false;
  mode = 'connect';
  go('connection');
});

form.addEventListener('input', event => {
  const id = event.target.id;
  if (id === 'local-voice' || event.target.name === 'speech') clearAudio('voice-sample');
  if (id === 'model-key') manualKeys.set(item('saved-key').value, event.target.value);
  if (id === 'saved-key') {
    chooseModelSource(event.target.value);
    if (event.target.value === 'default' && speechChoices.get(mode) === 'console') speechChoices.set(mode, 'local');
  }
  if (event.target.name === 'speech') {
    speechChoices.set(mode, event.target.value);
    if (event.target.value === 'console' && item('saved-key').value === 'default') {
      const consoleKeys = savedKeys.filter(key => key.console);
      chooseModelSource(consoleKeys.length === 1 ? consoleKeys[0].id : 'opencode');
    }
  }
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
function sampleLocalVoice(action, status) {
  clearAudio('voice-sample');
  void run(async () => {
    const picker = item('local-voice');
    const result = await window.gatewaySetup.check({ mode, action, input: { voice: picker.value } });
    if (result.voice) {
      picker.add(new Option(result.voice.label, result.voice.id, false, true));
      resetTest();
    }
    if (result.audio) playAudio('voice-sample', result.audio);
    return result.issue;
  }, status);
}
item('play-voice').addEventListener('click', () => sampleLocalVoice('voice-preview', 'Preparing your voice sample…'));
item('import-voice').addEventListener('click', () => sampleLocalVoice('voice-import', 'Importing a WAV on this computer…'));

async function preview(utterance) {
  const result = await window.gatewaySetup.check({ mode, action: 'preview', input: { ...draft(mode), utterance } });
  if (result.issue) {
    if (result.modelIssue) {
      go('voice');
      item('saved-key').focus();
    }
    return result.issue;
  }
  showTest(result);
}

item('test').addEventListener('click', () => {
  resetTest();
  void run(() => preview(), 'Checking OpenCode and both speech services…');
});
item('record').addEventListener('click', () => {
  if (recording) return recording.stop();
  resetTest();
  void run(async () => {
    if (speechMode() === 'local') {
      const issue = await window.gatewaySetup.prepareLocalSpeech(mode);
      if (issue) return issue;
    }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true } });
      const capture = new MediaRecorder(stream);
      const chunks = [];
      capture.ondataavailable = ({ data }) => chunks.push(data);
      const finish = () => {
        clearTimeout(timer);
        stream.getTracks().forEach(track => track.stop());
        recording = undefined;
        message('record-status', '');
        updateFields();
      };
      const timer = setTimeout(() => capture.stop(), 8000);
      capture.onerror = () => {
        finish();
        message('error', 'Could not record from the microphone. Try again.');
      };
      capture.onstop = () => {
        if (!recording) return;
        finish();
        void run(async () => {
          let mono;
          try {
            const encoded = await new Blob(chunks).arrayBuffer();
            mono = (await new OfflineAudioContext(1, 1, 16_000).decodeAudioData(encoded)).getChannelData(0);
          } catch {
            return 'Could not read the microphone recording. Try again.';
          }
          const pcm = new Uint8Array(Math.min(mono.length, 128_000) * 2);
          const view = new DataView(pcm.buffer);
          for (let i = 0; i < pcm.length / 2; i++) view.setInt16(i * 2, Math.max(-32768, Math.min(32767, mono[i] * 32768)), true);
          let bytes = '';
          for (let offset = 0; offset < pcm.length; offset += 8192) bytes += String.fromCharCode(...pcm.subarray(offset, offset + 8192));
          return preview(btoa(bytes));
        }, 'Waiting for OpenCode to reply…');
      };
      capture.start();
      recording = capture;
      message('record-status', 'Listening for up to eight seconds. Select Send recording when you are done.');
    } catch {
      stream?.getTracks().forEach(track => track.stop());
      return 'Microphone unavailable. Check the system permission for fhone and try again.';
    }
  }, 'Getting the microphone ready…');
});

function afterConnection() {
  go(installed === 'ready' ? 'finish' : 'voice');
}

function save() {
  const choice = mode === 'connect'
    ? { mode, origin: item('origin').value, code: item('code').value }
    : mode === 'fhold' ? { mode, assistant: item('fhold-assistant').value, enable: item('fhold-assistant').selectedOptions[0]?.dataset.enable === 'true' }
      : { mode, config: installed === 'ready' ? undefined : draft(mode), verification };
  if (mode === 'managed' && item('allow-phone').checked) choice.phoneOrigin = item('phone-origin').value;
  void run(() => window.gatewaySetup.save(choice), mode === 'connect' || mode === 'fhold' ? 'Connecting…' : 'Preparing the gateway…');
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
  } else if (step === 'connection' && mode !== 'connect' && mode !== 'fhold') {
    afterConnection();
  } else if (step === 'voice' && mode === 'managed') {
    void run(async () => {
      const { issue } = await window.gatewaySetup.check({ mode, action: 'model', input: draft(mode) });
      if (issue) {
        item('saved-key').focus();
        return issue;
      }
      go('finish');
    }, 'Checking which chat model OpenCode can use…');
  } else if (step === 'voice') {
    go('finish');
  } else {
    save();
  }
});

updateFields();
