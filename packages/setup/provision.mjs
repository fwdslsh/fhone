import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const gatewayCommand = ['bun', 'packages/gateway/src/main.ts'];
const checkCommand = ['bun', 'packages/gateway/src/setup-check.mjs'];
const pairPattern = /^[0-9a-f]{10}$/i;

function toolEnvironment() {
  if (process.platform === 'win32') return process.env;
  const home = homedir();
  const paths = [join(home, '.opencode/bin'), join(home, '.bun/bin'), join(home, '.docker/bin'), '/usr/local/bin'];
  if (process.platform === 'darwin') paths.push('/opt/homebrew/bin', '/Applications/Docker.app/Contents/Resources/bin');
  return { ...process.env, PATH: [process.env.PATH, ...paths].filter(Boolean).join(delimiter) };
}

function run(file, args, { cwd, env = toolEnvironment(), input, timeout = 30_000, progress, diagnose, outputLimit = 65_536 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => {
      out = (out + chunk).slice(-outputLimit);
    });
    child.stderr.setEncoding('utf8').on('data', chunk => {
      if (diagnose) stderr = (stderr + chunk).slice(-4096);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`${file} timed out. Check the service and try again.`));
    }, timeout);
    child.once('error', error => {
      clearTimeout(timer);
      reject(error.code === 'ENOENT' ? Object.assign(new Error(`${file} was not found. Install it and reopen fhone.`), { code: error.code }) : error);
    });
    child.once('close', code => {
      clearTimeout(timer);
      if (code === 0) resolve(out.trim());
      else reject(new Error(diagnose?.(stderr) ?? progress ?? `${file} could not complete the requested operation.`));
    });
  });
}

function field(value, name, optional = false) {
  if (optional && (value === undefined || value === '')) return;
  if (typeof value !== 'string' || !value.trim() || value.length > 2048) throw new Error(`Enter ${name}.`);
  return value;
}

function endpointUrl(value, name) {
  try {
    const url = new URL(field(value, name));
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.hash && !url.search) return url.href;
  } catch {
    // Report the field name without echoing any credentials.
  }
  throw new Error(`Enter an HTTP or HTTPS address for ${name} without credentials, a query, or a fragment.`);
}

function voiceEndpoint(input, name, optionalModel = false) {
  return {
    url: endpointUrl(input?.url, name),
    model: field(input?.model, `the ${name} model ID`, optionalModel)?.trim(),
    token: field(input?.token, `the ${name} API key`, true)
  };
}

function openCodeConnection(server) {
  const entry = { type: 'opencode', url: endpointUrl(server?.url, 'OpenCode') };
  switch (server?.auth ?? 'none') {
    case 'none': return entry;
    case 'basic': return {
      ...entry, username: field(server.username, 'the OpenCode username').trim(),
      password: field(server.password, 'the OpenCode password')
    };
    case 'bearer': return { ...entry, token: field(server.token, 'the OpenCode API key') };
    default: throw new Error('Choose an OpenCode authentication method.');
  }
}

function voiceSettings(input) {
  return {
    stt: voiceEndpoint(input?.stt, 'transcription'),
    tts: voiceEndpoint(input?.tts, 'speech'),
    voice: field(input?.voice, 'the default voice ID').trim()
  };
}

function configuration(mode, input) {
  const opencode = mode === 'docker' ? openCodeConnection(input?.opencode) : undefined;
  const { stt, tts, voice } = voiceSettings(input);
  return JSON.stringify({
    agents: opencode ? { opencode } : {},
    projects: { default: opencode ? { adapter: 'opencode' } : {} },
    voice: { default: 'speech', providers: { speech: { type: 'modular', stt, tts, voices: [voice] } } }
  });
}

function openCodeCommand(options) {
  return (args, overrides) => run(options.openCodeBinary || 'opencode', args, { cwd: homedir(), ...overrides });
}

const permissionIssue = /permission denied|access (?:is )?denied|requires? elevation|eacces/i;

export async function checkRequirements(mode, options) {
  if (mode === 'docker') {
    try {
      await run('docker', ['--version'], { timeout: 5000 });
    } catch (error) {
      return {
        ok: false, message: error.code === 'ENOENT' ? 'Install Docker with Docker Compose, then run the check again.' : error.message
      };
    }
    try {
      await run('docker', ['compose', 'version'], { timeout: 5000, progress: 'Install the Docker Compose plugin, then run the check again.' });
      const engine = await run('docker', ['info', '--format', '{{.OSType}}'], {
        timeout: 6000,
        diagnose: stderr => permissionIssue.test(stderr)
          ? 'Docker denied access. Give this account access to the Docker engine, then run the check again.'
          : 'Start your Docker engine, then run the check again.'
      });
      if (engine !== 'linux') return { ok: false, message: 'Switch Docker to Linux containers, then run the check again.' };
      return { ok: true, message: 'Docker and Compose are ready.' };
    } catch (error) {
      return { ok: false, message: error.message };
    }
  }
  if (mode === 'opencode') {
    const command = openCodeCommand(options);
    try {
      const version = await command(['--version'], { timeout: 5000 });
      if (!/^opencode v2\./m.test(version)) return { ok: false, message: 'Install OpenCode 2, then run the check again.' };
      const status = await command(['service', 'status'], {
        timeout: 5000,
        diagnose: stderr => permissionIssue.test(stderr)
          ? 'OpenCode denied access. Check that this account can access its config and state directories.'
          : 'OpenCode could not check its background service. Try running opencode service status.'
      });
      return { ok: true, message: status === 'stopped'
        ? 'OpenCode 2 is installed. The connection test will start its background service.'
        : 'The OpenCode 2 background service is ready.' };
    } catch (error) {
      return { ok: false, message: error.code === 'ENOENT' ? 'Install OpenCode 2 and make its command available to fhone.' : error.message };
    }
  }
  throw new Error('Choose Docker or OpenCode.');
}

function pairing(input) {
  const { code, url, expires, pairUrl } = input;
  if (!pairPattern.test(code ?? '') || !Number.isFinite(expires)) throw new Error('The gateway returned an invalid pairing code.');
  const address = new URL(endpointUrl(url, 'the gateway'));
  const link = new URL(pairUrl);
  if (link.origin !== address.origin || link.hash !== `#pair=${code}`) throw new Error('The gateway returned an invalid pairing link.');
  return { code, expires, url: address.href, pairUrl: link.href };
}

async function ready(url) {
  try {
    return (await fetch(new URL('/readyz', url), { signal: AbortSignal.timeout(1500), redirect: 'error' })).ok;
  } catch {
    return false;
  }
}

async function dockerCompose(options) {
  const { root } = options;
  const env = { ...toolEnvironment() };
  if (!env.FHONE_IMAGE) {
    const bundled = await readFile(join(root, 'fhone-image'), 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (bundled) env.FHONE_IMAGE = bundled.trim();
  }
  const composeArgs = options.project ? ['-p', options.project] : [];
  return {
    compose: (args, overrides) => run('docker', ['compose', ...composeArgs, ...args], { cwd: root, env, ...overrides }),
    image: env.FHONE_IMAGE
  };
}

export async function checkServices(mode, options, action, draft, status = () => {}) {
  let input;
  if (action === 'catalog' && ['stt', 'tts', 'voices'].includes(draft?.target)) {
    input = {
      target: draft.target,
      endpoint: voiceEndpoint(draft.endpoint, draft.target === 'stt' ? 'transcription' : 'speech', true)
    };
  } else if (action === 'preview') {
    input = voiceSettings(draft);
    if (mode === 'docker') input.opencode = openCodeConnection(draft?.opencode);
  } else {
    throw new Error('Choose a setup check.');
  }
  if (mode === 'opencode') {
    const check = await import(pathToFileURL(join(options.root, 'packages/gateway/src/setup-check.mjs')).href);
    if (action === 'catalog') return check.setupCatalog(input);
    const openCode = async () => {
      const command = openCodeCommand(options);
      await startLocalOpenCode(options);
      const info = JSON.parse(await command(['api', 'GET', '/api/info'], { timeout: 8000 }));
      if (!/^2\./.test(info.version)) return 'The gateway needs an OpenCode 2 server.';
    };
    const [result, openCodeIssue] = await Promise.all([
      check.setupPreview(input),
      openCode().catch(() => 'Could not reach the local OpenCode service. Check that OpenCode can start.')
    ]);
    return { ...result, openCodeIssue };
  }
  if (mode !== 'docker') throw new Error('Choose Docker or OpenCode.');
  const { compose, image } = await dockerCompose(options);
  status(image ? 'Checking from the Docker gateway image…' : 'Preparing the Docker gateway image. The first check may take a few minutes…');
  const output = await compose(['run', '--rm', '--no-deps', '-T', ...(image ? ['--pull', 'missing'] : ['--build']),
    'fhone', ...checkCommand, action], {
    input: JSON.stringify(input), timeout: 600_000, outputLimit: 600_000,
    progress: 'Could not run the check in Docker. Check the Docker engine and use a matching fhone image.'
  });
  return JSON.parse(output.split(/\r?\n/).at(-1));
}

export function startLocalOpenCode(options) {
  return openCodeCommand(options)(['service', 'start'], { timeout: 30_000 });
}

async function docker(options, input, status) {
  const { compose, image } = await dockerCompose(options);
  await compose(['version'], { progress: 'Docker Compose is unavailable. Install Docker with Compose and reopen fhone.' });
  const activeAddress = async () => {
    const port = (await compose(['port', 'fhone', '4174']).catch(() => '')).match(/:(\d+)\s*$/)?.[1];
    return port && `http://127.0.0.1:${port}/`;
  };
  let url = await activeAddress();
  if (!url && !options.pairOnly) {
    status('Starting the Docker gateway…');
    if (input) {
      await compose(['run', '--rm', '--no-deps', '-T', ...(image ? ['--pull', 'missing'] : ['--build']), 'fhone', ...gatewayCommand, 'configure'], {
        input: configuration('docker', input), timeout: 600_000,
        progress: 'Docker could not prepare fhone. Make sure Docker is running and the image can be pulled or built.'
      });
    } else if (!image) {
      await compose(['build', 'fhone'], { timeout: 600_000, progress: 'Docker could not build fhone. Make sure Docker is running.' });
    }
    await compose(['up', '-d', '--wait', '--wait-timeout', '90', '--no-build'], {
      timeout: 105_000, progress: 'The fhone container did not become ready. Check Docker and whether the gateway port is in use.'
    });
    url = await activeAddress();
  }
  if (!url || !await ready(url)) throw new Error('Start the Docker gateway before requesting a pairing code.');
  const output = await compose(['exec', '-T', 'fhone', ...gatewayCommand, 'pair', 'code', '--json', url]);
  return pairing(JSON.parse(output));
}

async function installOpenCodePlugin(source, plugins, input) {
  if (!source || !await access(join(source, 'runtime', 'gateway', 'index.js'), constants.R_OK).then(() => true, () => false)) {
    throw new Error('The built fhone OpenCode plugin is missing. Use the desktop release or build the plugin from source.');
  }
  const config = configuration('opencode', input);
  await mkdir(plugins, { recursive: true });
  const destination = join(plugins, 'fhone');
  if (await access(destination).then(() => true, () => false)) return;
  const stage = await mkdtemp(join(plugins, '..', '.fhone-'));
  try {
    await cp(source, stage, { recursive: true });
    await writeFile(join(stage, 'setup.json'), config, { mode: 0o600, flag: 'wx' });
    await rename(stage, destination).catch(error => {
      if (error.code !== 'EEXIST' && error.code !== 'ENOTEMPTY') throw error;
    });
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

async function openCode(options, input, status) {
  const dir = process.env.OPENCODE_CONFIG_DIR ||
    join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'opencode');
  if (!isAbsolute(dir)) throw new Error('Set the OpenCode configuration directory to an absolute path.');
  const command = openCodeCommand(options);
  const rpc = async (method) => {
    const result = JSON.parse(await command(['api', 'POST', `/api/rpc/fhone/${method}`, '--data', '{}'], { timeout: 6000 }));
    if (!result.output?.url) throw new Error('OpenCode did not return the fhone gateway address.');
    return result.output;
  };
  if (options.pairOnly) {
    if (await command(['service', 'status']) === 'stopped') throw new Error('Start the OpenCode service before requesting a pairing code.');
    return pairing(await rpc('pair'));
  }
  status('Checking local OpenCode…');
  const version = await command(['--version']);
  if (!/^opencode v2\./m.test(version)) throw new Error('Install OpenCode 2 before setting up fhone.');
  await command(['service', 'start'], { timeout: 60_000, progress: 'OpenCode could not start its background service.' });
  const existing = await rpc('status').catch(() => undefined);
  if (existing && await ready(existing.url)) return pairing(await rpc('pair'));
  status('Installing the fhone plugin and restarting OpenCode…');
  await installOpenCodePlugin(options.plugin, join(dir, 'plugins'), input);
  await command(['service', 'restart'], { timeout: 60_000, progress: 'OpenCode could not restart its background service.' });
  const deadline = Date.now() + 25_000;
  do {
    const current = await rpc('status').catch(() => undefined);
    if (current && await ready(current.url)) return pairing(await rpc('pair'));
    await delay(500);
  } while (Date.now() < deadline);
  throw new Error('The fhone OpenCode plugin did not become ready. Check OpenCode and whether the gateway port is in use.');
}

export async function provision(mode, options, input, status = () => {}) {
  if (mode === 'docker') return docker(options, input, status);
  if (mode === 'opencode') return openCode(options, input, status);
  throw new Error('Choose Docker or OpenCode.');
}

export async function installWidget(packageDirectory) {
  if (process.platform !== 'linux') throw new Error('The KDE widget requires Plasma on Linux.');
  const args = ['--type', 'Plasma/Applet'];
  const installed = await run('kpackagetool6', [...args, '--show', 'dev.fwdslsh.fhone']).then(() => true, () => false);
  await run('kpackagetool6', [...args, installed ? '--upgrade' : '--install', packageDirectory], {
    progress: 'Could not install the fhone widget. Use KDE Plasma 6 and check that the widget package is available.'
  });
}
