import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { OpenCode } from '@opencode/client';
import { Service } from '@opencode/client/service';
import { openCodeSetup } from './opencode-setup.mjs';
import { savedOpenCodeKeys } from './opencode-credentials.mjs';
import { gatewayOrigin } from './settings.mjs';

const localhost = '127.0.0.1';

export function managedSpeech(input) {
  if (input?.customSpeech === true) return;
  const token = typeof input?.modelKey === 'string' ? input.modelKey.trim() : '';
  if (!token || token.length > 4000) throw new Error('Enter your OpenCode Console API key.');
  const url = 'https://opencode.ai/inference/openai/v1';
  return { stt: { url, model: 'gpt-transcribe', token }, tts: { url, model: 'kokoro-82m', token }, voice: 'af_heart' };
}

export async function checkManagedModel(running, input, provider) {
  const key = typeof input === 'string' ? input.trim() : '';
  if (provider && !key) return { issue: 'Enter the API key for the selected provider.' };
  if (key.length > 4000) return { issue: 'Enter a valid API key.' };
  const options = { signal: AbortSignal.timeout(15_000) };
  if (provider) {
    const digest = createHash('sha256').update(`${provider}:${key}`).digest('hex');
    if (running.key !== digest) {
      try {
        const existing = (await running.client.credential.list(options)).find(entry =>
          entry.integrationID === provider && entry.value.type === 'key' && entry.value.key === key);
        if (!existing) await running.client.integration.connect.key({ integrationID: provider, key }, options);
        else if (!existing.active) await running.client.credential.activate({ credentialID: existing.id }, options);
        running.key = digest;
      } catch {
        return { issue: 'OpenCode could not connect this provider. Check the key or choose a different model source.' };
      }
    }
  }
  try {
    // Both startup and credential changes can publish the model catalog after the service is ready.
    for (const wait of [0, 500, 1000, 1500]) {
      if (wait) await delay(wait, undefined, options);
      const { data: current } = await running.client.model.default(undefined, options);
      if (!provider) {
        if (current?.enabled) return { model: { providerID: current.providerID, id: current.id } };
        continue;
      }
      const [{ data: providers }, { data: models }] = await Promise.all([
        running.client.provider.list(undefined, options),
        running.client.model.list({ types: ['chat'] }, options)
      ]);
      const matches = (model) => model?.enabled && providers.some(entry =>
        entry.id === model.providerID && (entry.integrationID ?? entry.id) === provider);
      const model = matches(current) ? current : models.find(entry => entry.status === 'active' && matches(entry)) ?? models.find(matches);
      if (model) return { model: { providerID: model.providerID, id: model.id } };
    }
    return { issue: provider
      ? 'OpenCode found no chat models for this account. Check its model access or choose a different chat model source.'
      : 'OpenCode has no default chat model. Choose a saved key or enter a key under Chat model source.' };
  } catch {
    return { issue: 'Dedicated OpenCode could not load its chat model. Try again.' };
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, localhost, () => {
      const { port } = server.address();
      server.close(error => error ? reject(error) : resolve(port));
    });
  });
}

export class ManagedOpenCode {
  #current;
  #starting;
  #stopping;
  #process;

  constructor({ directory, binary, plugin, policy, onExit }) {
    this.directory = directory;
    this.binary = binary;
    this.plugin = plugin;
    this.policy = policy;
    this.onExit = onExit;
  }

  get origin() { return this.#current?.origin; }
  get connection() { return this.#current?.connection; }
  get phoneOrigin() { return this.#current?.phoneOrigin; }
  get active() { return Boolean(this.#starting || this.#process || this.#stopping); }

  async start(phoneOrigin) {
    if (this.#stopping) await this.#stopping;
    if (this.#current) return this.#current.connection;
    if (this.#starting) return this.#starting.promise;
    const controller = new AbortController();
    const promise = this.#launch(controller.signal, phoneOrigin).catch(async error => {
      await this.#stopChild();
      throw error;
    }).finally(() => { this.#starting = undefined; });
    this.#starting = { controller, promise };
    return promise;
  }

  async #launch(signal, phoneOrigin) {
    const { directory, binary, plugin, policy } = this;
    try {
      await Promise.all([access(binary), access(join(plugin, 'package.json')), access(policy)]);
    } catch {
      throw new Error('This build is missing dedicated OpenCode files. Install the desktop release for your system.');
    }
    const workspace = join(directory, 'workspace');
    const config = join(directory, 'config');
    const state = join(directory, 'state');
    const data = join(directory, 'data');
    const home = join(directory, 'home');
    const portFile = join(directory, 'gateway-port');
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await Promise.all([mkdir(workspace, { recursive: true }), mkdir(home, { recursive: true })]);
    const previous = await readFile(portFile, 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    const port = previous === undefined ? await freePort() : Number(previous);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('The dedicated gateway address could not be read.');
    const origin = `http://${localhost}:${port}`;
    const file = join(state, 'opencode', 'service.json');
    // A forced exit may have left our private service running. Its registration lives outside the regular OpenCode state.
    if (await Service.discover({ file, version: version => /^2\./.test(version) })) await Service.stop({ file });
    signal.throwIfAborted();
    const env = Object.fromEntries(Object.entries(process.env)
      .filter(([key]) => !/^(OPENCODE_|ASSISTANT_|XDG_(CONFIG|STATE|DATA|CACHE)_HOME$|HOME$|USERPROFILE$|(?:LOCAL)?APPDATA$)/i.test(key)));
    Object.assign(env, {
      HOME: home,
      USERPROFILE: home,
      XDG_CONFIG_HOME: config,
      XDG_STATE_HOME: state,
      XDG_DATA_HOME: data,
      XDG_CACHE_HOME: join(directory, 'cache'),
      LOCALAPPDATA: data,
      APPDATA: config,
      OPENCODE_CONFIG: policy,
      OPENCODE_CONFIG_DIR: join(config, 'opencode'),
      OPENCODE_DISABLE_AUTOUPDATE: 'true',
      OPENCODE_CONFIG_CONTENT: JSON.stringify({ plugins: [{ package: plugin, options: {
        hostname: localhost, port, desktop: true, dataDir: join(directory, 'gateway')
      } }] })
    });
    const child = spawn(binary, ['serve', '--service', '--hostname', localhost, '--port', '0'], {
      cwd: workspace, env, windowsHide: true, stdio: 'ignore'
    });
    const closed = new Promise(resolve => child.once('close', resolve));
    const abort = new AbortController();
    child.once('error', () => abort.abort());
    child.once('exit', () => {
      abort.abort();
      if (!this.#current || this.#process?.child !== child) return;
      this.#current = undefined;
      this.#process = undefined;
      this.onExit?.();
    });
    this.#process = { child, closed };
    const startup = AbortSignal.any([signal, abort.signal, AbortSignal.timeout(30_000)]);

    try {
      for (;;) {
        startup.throwIfAborted();
        const registration = await readFile(file, 'utf8').then(JSON.parse).catch(() => undefined);
        if (registration?.pid === child.pid && registration.password) {
          const url = new URL(registration.url);
          if (url.hostname !== localhost || url.protocol !== 'http:') throw new Error('OpenCode must listen only on this computer.');
          const connection = await openCodeSetup(undefined, { url: url.origin, password: registration.password }, startup).catch(() => undefined);
          if (connection && connection.setup !== 'unavailable' && gatewayOrigin(connection.url) === origin) {
            if (previous === undefined) await writeFile(portFile, `${port}\n`, { mode: 0o600 });
            if (phoneOrigin) {
              const result = await connection.phone(phoneOrigin, startup);
              if (!result.ok) throw new Error('Could not restore phone access.');
            }
            startup.throwIfAborted();
            const client = OpenCode.make({ baseUrl: url.origin, headers: Service.headers({ url: url.origin, auth: {
              type: 'basic', username: 'opencode', password: registration.password
            } }) });
            this.#current = { connection, client, origin, phoneOrigin };
            return connection;
          }
        }
        await delay(250, undefined, { signal: startup });
      }
    } catch {
      throw new Error('Dedicated OpenCode could not start. Try again and check that its local gateway port is available.');
    }
  }

  async checkPhoneAddress(origin, fetchAddress) {
    if (!origin || origin === this.phoneOrigin) return;
    const address = new URL('/readyz', origin);
    try {
      const result = await fetchAddress(address.href, {
        credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(6000)
      });
      await result.body?.cancel();
      if (result.ok && result.headers.get('X-Fhone-Instance') === this.connection?.instanceId &&
          result.headers.get('X-Fhone-Host') === address.host) return;
    } catch { /* Report transport, certificate, and proxy failures together. */ }
    throw new Error('Could not verify the private HTTPS address. Check the certificate and proxy target, and preserve the original Host header.');
  }

  async setPhoneOrigin(origin) {
    const running = this.#current;
    if (!running) throw new Error('Start dedicated OpenCode first.');
    if (running.phoneOrigin === origin) return;
    const result = await running.connection.phone(origin);
    if (!result.ok) throw new Error('Could not update phone access.');
    running.phoneOrigin = origin;
  }

  async savedKeys() {
    if (this.#current) return savedOpenCodeKeys(this.#current.client);
  }

  async checkModel(input, provider) {
    const running = this.#current;
    if (!running) return { issue: 'Start dedicated OpenCode first.' };
    return checkManagedModel(running, input, provider);
  }

  stop() {
    return this.#stopping ??= this.#stop().finally(() => { this.#stopping = undefined; });
  }

  async #stop() {
    const starting = this.#starting;
    starting?.controller.abort();
    if (starting) await starting.promise.catch(() => {});
    await this.#stopChild();
  }

  async #stopChild() {
    const running = this.#process;
    this.#current = undefined;
    this.#process = undefined;
    if (!running) return;
    running.child.kill();
    const force = setTimeout(() => running.child.kill('SIGKILL'), 3000);
    try {
      await running.closed;
    } finally {
      clearTimeout(force);
    }
  }
}
