const form = document.querySelector('form');
const input = document.querySelector('#origin');
const submit = document.querySelector('button');
const error = document.querySelector('#error');

function showError(message) {
  error.textContent = message;
  error.hidden = !message;
}

window.gatewaySetup.read().then(({ origin, issue }) => {
  input.value = origin;
  showError(issue);
  submit.disabled = false;
  input.focus();
}).catch(() => showError('Gateway settings are unavailable. Close and reopen this window.'));

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  submit.disabled = true;
  showError('');
  try {
    const issue = await window.gatewaySetup.save(input.value);
    if (issue) showError(issue);
  } catch {
    showError('The gateway address could not be saved.');
  } finally {
    submit.disabled = false;
  }
});
