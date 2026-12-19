import { Service } from '@opencode/client/service';
import { gatewayOrigin } from './settings.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const deviceToken = /^[A-Za-z0-9_-]{43}$/;
const tokenKey = 'assistant.device-token';

export function setupLink(args = []) {
  for (const value of args) {
    if (typeof value !== 'string' || !value.startsWith('fhone://')) continue;
    try {
      const url = new URL(value);
      const entries = [...url.searchParams];
      if (url.host === 'setup' && !url.username && !url.password && !url.hash &&
          ['', '/'].includes(url.pathname) && entries.length === 1 &&
          entries[0][0] === 'instance' && uuid.test(entries[0][1])) return entries[0][1];
    } catch { /* Ignore invalid launcher arguments. */ }
  }
}

export async function openCodeSetup(instanceId, remote, signal) {
  const service = remote ? { url: gatewayOrigin(remote.url), username: 'opencode', password: remote.password } : await localOpenCode();
  if (!service) return;
  const origin = service.url;
  const authorization = `Basic ${Buffer.from(`${service.username}:${service.password}`).toString('base64')}`;
  const request = async (method, input, timeout, abort) => {
    let response;
    try {
      response = await fetch(new URL(`/api/rpc/fhone/${method}`, origin), {
        method: 'POST', headers: { Authorization: authorization, 'Content-Type': 'application/json' },
        body: JSON.stringify(input === undefined ? {} : { input }), redirect: 'error',
        signal: abort ? AbortSignal.any([AbortSignal.timeout(timeout), abort]) : AbortSignal.timeout(timeout)
      });
    } catch {
      throw new Error('Could not reach OpenCode at this address.');
    }
    if (response.status === 401 || response.status === 403) throw new Error('OpenCode rejected the connection. Check the address and password.');
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 404) throw new Error('This OpenCode instance does not have the fhone setup plugin. Update the plugin and try again.');
      if (response.status === 400 || response.status === 413) {
        if (input?.utterance) throw new Error('OpenCode could not accept the recording. Try a shorter phrase or use Test and preview.');
        throw new Error('OpenCode rejected these setup settings. Go back and check them, or update the fhone plugin if this is an existing server.');
      }
      throw new Error(`OpenCode returned HTTP ${response.status} during setup. Try again. If the problem continues, reopen fhone.`);
    }
    const data = await response.json();
    if (!data?.output) throw new Error('OpenCode returned an invalid fhone setup response.');
    return data.output;
  };
  const status = await request('status', undefined, 8500, signal);
  if (!uuid.test(status.instanceId ?? '')) return;
  if (instanceId && instanceId !== status.instanceId) {
    throw new Error('This OpenCode server belongs to a different fhone instance. Use the address for the server that opened setup.');
  }
  return {
    ...status, openCodeOrigin: origin,
    status: () => request('status', undefined, 8500),
    phone: (origin, abort) => request('phone', { origin: origin ?? null }, 5000, abort),
    check: (input) => request('setup', { ...input, instanceId: status.instanceId }, input.utterance ? 85_000 : 60_000)
  };
}

export async function localOpenCode() {
  const service = await Service.discover({ version: version => /^2\./.test(version) });
  if (!service?.auth?.password) return;
  const url = new URL(gatewayOrigin(service.url));
  if (!['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)) return;
  return { url: url.origin, username: service.auth.username, password: service.auth.password };
}

export function speechConnection(input) {
  const endpoint = (entry) => ({
    url: entry?.url?.trim(),
    model: entry?.model?.trim(),
    token: entry?.token?.trim() || undefined
  });
  return { stt: endpoint(input?.stt), tts: endpoint(input?.tts), voice: input?.voice?.trim() };
}

export async function enrollDesktop(contents, origin, code) {
  if (!/^[0-9a-f]{10}$/i.test(code ?? '')) throw new Error('OpenCode returned an invalid pairing code.');
  const stored = await contents.executeJavaScript(
    `location.origin === ${JSON.stringify(origin)} ? localStorage.getItem(${JSON.stringify(tokenKey)}) : null`
  );
  if (deviceToken.test(stored ?? '')) {
    const verified = await fetch(new URL('/api/bootstrap', origin), {
      headers: { Authorization: `Bearer ${stored}` }, redirect: 'error', signal: AbortSignal.timeout(5000)
    });
    await verified.body?.cancel();
    if (verified.ok) return false;
  }
  const response = await fetch(new URL('/api/pair', origin), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, name: 'fhone desktop' }), redirect: 'error', signal: AbortSignal.timeout(5000)
  });
  if (!response.ok) throw new Error('Fhone could not pair this desktop.');
  const { token } = await response.json();
  if (!deviceToken.test(token ?? '')) throw new Error('Fhone returned an invalid device credential.');
  const saved = await contents.executeJavaScript(
    `location.origin === ${JSON.stringify(origin)} && (localStorage.setItem(${JSON.stringify(tokenKey)}, ${JSON.stringify(token)}), true)`
  );
  if (!saved) throw new Error('Fhone could not save the desktop pairing.');
  return true;
}
