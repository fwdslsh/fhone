const item = id => document.getElementById(id);
const form = document.querySelector('form');

function message(id, text) {
  item(id).textContent = text;
  item(id).hidden = !text;
}

function active(id, enabled) {
  const element = item(id);
  element.hidden = !enabled;
  if (element instanceof HTMLFieldSetElement) element.disabled = !enabled;
}

function currentMode() {
  return form.elements.mode.value;
}

function updateFields() {
  const mode = currentMode();
  const auth = item('auth').value;
  active('connect', mode === 'connect');
  active('docker', mode === 'docker');
  active('opencode', mode === 'opencode');
  active('basic', mode === 'docker' && auth === 'basic');
  active('bearer', mode === 'docker' && auth === 'bearer');
  active('speech', mode !== 'connect');
  for (const section of item('speech').querySelectorAll('fieldset')) section.disabled = mode === 'connect';
  item('submit').textContent = mode === 'connect' ? 'Connect' : 'Set up and connect';
}

async function run(action, start, success = '') {
  item('submit').disabled = item('widget').disabled = item('modes').disabled = true;
  message('error', '');
  message('status', start);
  try {
    const issue = await action();
    message('error', issue);
    message('status', issue ? '' : success);
  } catch {
    message('error', 'Setup could not complete. Close and reopen fhone, then try again.');
    message('status', '');
  } finally {
    item('submit').disabled = item('widget').disabled = item('modes').disabled = false;
  }
}

function endpoint(prefix) {
  return {
    url: item(`${prefix}-url`).value, model: item(`${prefix}-model`).value,
    token: item(`${prefix}-token`).value
  };
}

window.gatewaySetup.onProgress(text => message('status', text));
window.gatewaySetup.read().then(({ origin, issue, kde }) => {
  item('origin').value = origin;
  item('widget').hidden = !kde;
  message('error', issue);
  item('submit').disabled = false;
}).catch(() => message('error', 'Gateway settings are unavailable. Close and reopen this window.'));

item('modes').addEventListener('change', () => { updateFields(); message('error', ''); message('status', ''); });
item('auth').addEventListener('change', updateFields);
for (const button of document.querySelectorAll('[data-help]')) {
  button.addEventListener('click', () => {
    window.gatewaySetup.installHelp(button.dataset.help).catch(() => message('error', 'Could not open the instructions.'));
  });
}
item('widget').addEventListener('click', () => {
  void run(window.gatewaySetup.installWidget, 'Installing the Plasma widget…', 'Add fhone from Plasma’s widget picker and enter your gateway address.');
});

form.addEventListener('submit', event => {
  event.preventDefault();
  const mode = currentMode();
  const choice = mode === 'connect'
    ? { mode, origin: item('origin').value, code: item('code').value }
    : { mode, config: {
      opencode: mode === 'docker' ? {
        url: item('opencode-url').value, auth: item('auth').value, username: item('username').value,
        password: item('password').value, token: item('opencode-token').value
      } : undefined,
      stt: endpoint('stt'), tts: endpoint('tts'), voice: item('voice').value
    } };
  void run(() => window.gatewaySetup.save(choice), mode === 'connect' ? 'Connecting…' : 'Preparing the gateway…');
});
