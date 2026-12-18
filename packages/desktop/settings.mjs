import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';

export function gatewayOrigin(value) {
  const message = 'Enter a fhone HTTPS address, such as https://fhone.example.com. HTTP is available for localhost.';
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value.trim())) throw new Error(message);
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error(message);
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
      (url.protocol === 'http:' && !local)) {
    throw new Error('Use the gateway origin only. Remove any path, credentials, query, or fragment. Use HTTPS for remote gateways.');
  }
  return url.origin;
}

export function matchesOrigin(value, origin) {
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === origin;
  } catch {
    return false;
  }
}

export function readSettings(path) {
  try {
    const saved = JSON.parse(readFileSync(path, 'utf8'));
    const origin = gatewayOrigin(saved.origin);
    return { origin, keepOnTop: saved.keepOnTop === true,
      ...(saved.managed === true && new URL(origin).hostname === '127.0.0.1' ? { managed: true } : {}) };
  } catch (error) {
    return {
      origin: '',
      keepOnTop: false,
      issue: error.code === 'ENOENT' ? '' : 'The saved gateway settings could not be read. Enter the address to reconnect.'
    };
  }
}

export function writeSettings(path, settings) {
  const temporary = `${path}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}
