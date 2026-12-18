import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OpenCode } from '@opencode/client';
import { Service } from '@opencode/client/service';
import { Plugin, Rpc } from '@opencode/plugin';
import { env } from 'onnxruntime-web/wasm';
import { z } from 'zod';
import { pairingLink } from '../../protocol/src/index';
import { gatewayConfig, type OpenCodeConfig } from '../../gateway/src/config';
import { createGateway } from '../../gateway/src/main';
import { Store } from '../../gateway/src/store';
import { createSetup, registerSetupTool, setupInput } from './setup-tool';

const id = 'fhone';
const webRoot = fileURLToPath(new URL('../../web/', import.meta.url));
const setupConfig = fileURLToPath(new URL('../../setup.json', import.meta.url));
const registryKey = Symbol.for('dev.fwdslsh.fhone.opencode.gateway');

const absolutePath = z.string().refine(isAbsolute, 'Use an absolute path');
const origin = z.url().transform((value, context) => {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash) {
    context.addIssue({ code: 'custom', message: 'Use a public HTTP or HTTPS origin without a path or credentials' });
    return z.NEVER;
  }
  return url.origin;
});
const optionsSchema = z.strictObject({
  hostname: z.string().min(1).default('127.0.0.1'),
  port: z.int().min(0).max(65_535).default(4174),
  desktop: z.boolean().default(false),
  publicOrigin: origin.optional(),
  dataDir: absolutePath.optional(),
  configPath: absolutePath.optional()
}).refine(value => !value.desktop || (value.hostname === '127.0.0.1' && !value.publicOrigin),
  'The desktop gateway must listen on 127.0.0.1 and configure phone access separately');

const emptyInput = z.void();
const rpc = Rpc.define({
  id,
  events: {},
  methods: {
    status: {
      input: emptyInput,
      output: { type: 'object', required: ['url', 'instanceId', 'setup'], properties: {
        url: { type: 'string' }, instanceId: { type: 'string' }, setup: { type: 'string' }
      } }
    },
    setup: {
      input: setupInput,
      output: { type: 'object', additionalProperties: true }
    },
    phone: {
      input: z.strictObject({ origin: origin.refine(value => value.startsWith('https://'), 'Use HTTPS').nullable() }),
      output: { type: 'object', additionalProperties: true }
    },
    pair: {
      input: emptyInput,
      output: {
        type: 'object',
        required: ['code', 'expires', 'url', 'pairUrl'],
        properties: {
          code: { type: 'string' }, expires: { type: 'integer' },
          url: { type: 'string' }, pairUrl: { type: 'string' }
        }
      }
    }
  }
});

function defaultDataDir() {
  const base = process.platform === 'win32'
    ? process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local')
    : process.env.XDG_DATA_HOME ?? join(homedir(), '.local', 'share');
  return join(base, id);
}

async function hostConnection(): Promise<OpenCodeConfig | undefined> {
  // Discover never starts a service. Confirm it is this process before using its credentials.
  try {
    const endpoint = await Service.discover();
    if (!endpoint) return;
    const client = OpenCode.make({ baseUrl: endpoint.url, headers: Service.headers(endpoint) });
    const { pid } = await client.server.info({ signal: AbortSignal.timeout(2500) });
    if (pid !== process.pid) return;
    return {
      type: 'opencode', url: endpoint.url, username: endpoint.auth?.username ?? 'opencode',
      password: endpoint.auth?.password
    };
  } catch {
    return;
  }
}

async function start(options: z.output<typeof optionsSchema>, db: string) {
  if (!await Bun.file(join(webRoot, 'index.html')).exists()) {
    throw new Error('fhone web assets are missing. Install the built plugin package.');
  }
  env.wasm.wasmPaths = new URL('./', import.meta.url).href;
  const config = await gatewayConfig(db, options.configPath, setupConfig);
  const openCode = await hostConnection();
  if (!options.configPath && config.projects.default && !config.projects.default.adapter && !config.agents.local) {
    if (openCode) {
      config.agents.local = openCode;
      config.projects.default.adapter = 'local';
    }
  }
  const store = new Store(db);
  try {
    const gateway = createGateway(config, store, { ...options, webRoot });
    const url = new URL(options.publicOrigin ?? gateway.server.url.href);
    if (url.hostname === '0.0.0.0') url.hostname = '127.0.0.1';
    if (url.hostname === '[::]') url.hostname = '[::1]';
    const host = { gateway, store, openCode, url: url.href };
    return { ...host, setup: createSetup(host) };
  } catch (error) {
    store.db.close();
    throw error;
  }
}

type Running = Awaited<ReturnType<typeof start>> & { key: string; users: number };
type Registry = { queue: Promise<void>; running?: Running };

// OpenCode can activate the same plugin from more than one workspace.
const globals = globalThis as typeof globalThis & { [registryKey]?: Registry };
const registry = globals[registryKey] ??= { queue: Promise.resolve() };

function serialize<T>(operation: () => Promise<T>): Promise<T> {
  const result = registry.queue.then(operation);
  registry.queue = result.then(() => {}, () => {});
  return result;
}

async function acquire(options: z.output<typeof optionsSchema>) {
  const db = join(options.dataDir ?? defaultDataDir(), 'assistant.sqlite');
  const key = JSON.stringify([options.hostname, options.port, options.publicOrigin, options.configPath, options.desktop, db]);
  return serialize(async () => {
    if (registry.running && registry.running.key !== key) {
      throw new Error('fhone is already running with different options. Configure it once for the OpenCode server.');
    }
    const running = registry.running ??= { ...await start(options, db), key, users: 0 };
    running.users++;
    let released = false;
    return {
      running,
      release: () => serialize(async () => {
        if (released) return;
        released = true;
        if (--running.users) return;
        registry.running = undefined;
        await running.gateway.close();
      })
    };
  });
}

export default Plugin.define({
  id,
  async setup(ctx) {
    if (typeof Bun === 'undefined') throw new Error('fhone requires an OpenCode server running on Bun.');
    const options = ctx.options ?? {};
    const installed = await Bun.file(setupConfig).exists();
    const config = optionsSchema.parse(installed ? { port: 4175, ...options } : options);
    const { running, release } = await acquire(config);
    const registrations: { dispose: () => Promise<void> }[] = [];
    async function cleanup() {
      await Promise.allSettled(registrations.map(registration => registration.dispose()));
      await release();
    }
    try {
      registrations.push(await ctx.rpc.register(rpc, {
        status: async () => running.setup.status(),
        setup: async (input, context) => running.setup.handle(input, context.signal),
        phone: async ({ origin }) => {
          if (!config.desktop) return { issue: 'Phone access is configured by the gateway host.' };
          running.gateway.setPhoneOrigin(origin);
          return { ok: true };
        },
        pair: async () => {
          const pairing = running.store.issueCode();
          return {
            ...pairing,
            url: running.url,
            pairUrl: pairingLink(running.url, pairing.code)
          };
        }
      }));
      registrations.push(await registerSetupTool(ctx, running));
      return cleanup;
    } catch (error) {
      await cleanup();
      throw error;
    }
  }
});
