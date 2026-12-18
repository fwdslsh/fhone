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

export function gatewayInvitation(value, separateCode) {
  const address = typeof value === 'string' ? value.trim() : '';
  const fragment = address.indexOf('#');
  const origin = gatewayOrigin(fragment < 0 ? address : address.slice(0, fragment));
  const code = typeof separateCode === 'string' ? separateCode.trim() : '';
  if (fragment < 0) {
    if (code && !/^[0-9a-f]{10}$/i.test(code)) throw new Error('Enter the 10-character pairing code.');
    return { origin, code };
  }
  const invitation = /^#pair=([0-9a-f]{10})$/i.exec(address.slice(fragment))?.[1];
  if (!invitation) throw new Error('Paste the complete fhone pairing link, or enter the fhone address by itself.');
  if (code && code.toUpperCase() !== invitation.toUpperCase()) throw new Error('Use the pairing link or a separate code for the address.');
  return { origin, code: invitation };
}

export function matchesOrigin(value, origin) {
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === origin;
  } catch {
    return false;
  }
}

export function phoneGatewayOrigin(value) {
  try {
    const origin = gatewayOrigin(value);
    const { protocol, hostname } = new URL(origin);
    if (protocol === 'https:' && !/^(?:localhost$|.+\.localhost$|127\.|0\.0\.0\.0$|\[::1\]$)/i.test(hostname)) return origin;
  } catch { /* Use the same explanation for missing addresses and invalid origins. */ }
  throw new Error('Enter the private HTTPS address your phone will open, without a path or credentials.');
}

export function readSettings(path) {
  try {
    const saved = JSON.parse(readFileSync(path, 'utf8'));
    const origin = gatewayOrigin(saved.origin);
    const settings = { origin, keepOnTop: saved.keepOnTop === true };
    if (saved.managed !== true || !origin.startsWith('http://127.0.0.1:')) return settings;
    let phoneOrigin;
    if (saved.phoneOrigin) {
      try { phoneOrigin = phoneGatewayOrigin(saved.phoneOrigin); } catch { /* Keep the local pairing. */ }
    }
    return { ...settings, managed: true, ...(phoneOrigin ? { phoneOrigin } : {}) };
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
