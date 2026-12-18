import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { OpenCode } from '@opencode/client';
import { Service } from '@opencode/client/service';

const options = () => ({ signal: AbortSignal.timeout(3000) });
const json = (file) => readFile(file, 'utf8').then(JSON.parse).catch(() => undefined);
const validKey = (key) => typeof key === 'string' && key.length <= 4000 && Boolean(key.trim());

async function localService(file) {
  try {
    const entry = await json(file);
    if (!entry?.password || typeof entry.password !== 'string' || !/^2\./.test(entry.version)) return;
    const url = new URL(entry.url);
    if (!['127.0.0.1', '[::1]'].includes(url.hostname) || !['http:', 'https:'].includes(url.protocol) ||
        url.href !== `${url.origin}/`) return;
    const headers = Service.headers({ url: url.origin, auth: { type: 'basic', username: 'opencode', password: entry.password } });
    const response = await fetch(new URL('/api/info', url), { headers, redirect: 'error', ...options() });
    if (!response.ok) {
      await response.body?.cancel();
      return;
    }
    const info = await response.json();
    if (!Number.isInteger(entry.pid) || entry.pid !== info.pid || entry.version !== info.version) return;
    return OpenCode.make({ baseUrl: url.origin, headers, fetch: (input, init) => fetch(input, { ...init, redirect: 'error' }) });
  } catch { /* There is no authenticated local OpenCode service to read. */ }
}

// Only return provider names and opaque choices to the wizard. Source keys stay in the main process.
export async function savedOpenCodeKeys(destination, { home = homedir(), env = process.env } = {}) {
  const xdg = (name, ...parts) => env[name] && isAbsolute(env[name]) ? env[name] : join(home, ...parts);
  const authFile = join(xdg('XDG_DATA_HOME', '.local', 'share'), 'opencode', 'auth.json');
  const serviceFile = join(xdg('XDG_STATE_HOME', '.local', 'state'), 'opencode', 'service.json');
  const [available, legacy, source] = await Promise.all([
    destination.integration.list(undefined, options()).catch(() => undefined), json(authFile), localService(serviceFile)
  ]);
  const readers = new Map();
  const choices = [];
  const add = (provider, source, read) => {
    const id = randomUUID();
    readers.set(id, async () => {
      const key = await read();
      if (!validKey(key)) throw new Error('That saved key could not be read. Go back and select OpenCode included with fhone again, or enter a key.');
      return { provider: provider.id, key: key.trim() };
    });
    const console = provider.id === 'opencode';
    choices.push({ id, provider: console ? 'OpenCode Console' : provider.name, source, console });
  };
  const current = await source?.integration.list(undefined, options()).catch(() => undefined);
  for (const provider of available?.data ?? []) {
    if (!provider.methods.some(method => method.type === 'key' && !method.form?.length)) continue;
    const accounts = current?.data.find(entry => entry.id === provider.id)?.connections
      .filter(connection => connection.type === 'credential' && connection.method === 'key') ?? [];
    for (const [index, account] of accounts.entries()) {
      const label = accounts.length > 1 ? `OpenCode 2, key ${index + 1}` : 'OpenCode 2';
      add(provider, label, async () => {
        const entries = await source.credential.list(options()).catch(() => []);
        const selected = entries.find(entry => entry.id === account.id && entry.integrationID === provider.id);
        return selected?.value.type === 'key' ? selected.value.key : undefined;
      });
    }
    const previous = legacy && Object.hasOwn(legacy, provider.id) && legacy[provider.id];
    if (previous?.type === 'api' && validKey(previous.key)) {
      add(provider, 'OpenCode 1', async () => {
        const data = await json(authFile);
        const entry = data && Object.hasOwn(data, provider.id) && data[provider.id];
        return entry?.type === 'api' ? entry.key : undefined;
      });
    }
  }
  return { choices, read: (id) => readers.get(id)?.() };
}
