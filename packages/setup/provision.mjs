import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const gatewayCommand = ['bun', 'packages/gateway/src/main.ts'];
const pairPattern = /^[0-9a-f]{10}$/i;

function toolEnvironment() {
  if (process.platform === 'win32') return process.env;
  const home = homedir();
  const paths = [join(home, '.opencode/bin'), join(home, '.bun/bin'), join(home, '.docker/bin'), '/usr/local/bin'];
  if (process.platform === 'darwin') paths.push('/opt/homebrew/bin', '/Applications/Docker.app/Contents/Resources/bin');
  return { ...process.env, PATH: [process.env.PATH, ...paths].filter(Boolean).join(delimiter) };
}

function run(file, args, { cwd, env = toolEnvironment(), input, timeout = 30_000, progress } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.setEncoding('utf8').on('data', chunk => {
      out = (out + chunk).slice(-65_536);
    });
    child.stderr.resume();
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`${file} timed out. Check the service and try again.`));
    }, timeout);
    child.once('error', error => {
      clearTimeout(timer);
      reject(error.code === 'ENOENT' ? new Error(`${file} was not found. Install it and reopen fhone.`) : error);
    });
    child.once('close', code => {
      clearTimeout(timer);
      if (code === 0) resolve(out.trim());
      else reject(new Error(progress ?? `${file} could not complete the requested operation.`));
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

function voiceEndpoint(input, name) {
  return {
    url: endpointUrl(input?.url, name),
    model: field(input?.model, `the ${name} model ID`).trim(),
    token: field(input?.token, `the ${name} API key`, true)
  };
}

function configuration(mode, input) {
  const route = {};
  const agents = {};
  if (mode === 'docker') {
    const server = input?.opencode;
    const entry = { type: 'opencode', url: endpointUrl(server?.url, 'OpenCode') };
    switch (server?.auth ?? 'none') {
      case 'none': break;
      case 'basic':
        entry.username = field(server.username, 'the OpenCode username').trim();
        entry.password = field(server.password, 'the OpenCode password');
        break;
      case 'bearer':
        entry.token = field(server.token, 'the OpenCode API key');
        break;
      default: throw new Error('Choose an OpenCode authentication method.');
    }
    agents.opencode = entry;
    route.adapter = 'opencode';
  }
  return JSON.stringify({
    agents, projects: { default: route },
    voice: { default: 'speech', providers: { speech: {
      type: 'modular',
      stt: voiceEndpoint(input?.stt, 'transcription'),
      tts: voiceEndpoint(input?.tts, 'speech'),
      voices: [field(input?.voice, 'the default voice ID').trim()]
    } } }
  });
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

async function docker(options, input, status) {
  const { root } = options;
  const env = { ...toolEnvironment() };
  if (!env.FHONE_IMAGE) {
    const bundled = await readFile(join(root, 'fhone-image'), 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (bundled) env.FHONE_IMAGE = bundled.trim();
  }
  const composeArgs = options.project ? ['-p', options.project] : [];
  const compose = (args, overrides) => run('docker', ['compose', ...composeArgs, ...args], { cwd: root, env, ...overrides });
  await compose(['version'], { progress: 'Docker Compose is unavailable. Install Docker with Compose and reopen fhone.' });
  const activeAddress = async () => {
    const port = (await compose(['port', 'fhone', '4174']).catch(() => '')).match(/:(\d+)\s*$/)?.[1];
    return port && `http://127.0.0.1:${port}/`;
  };
  let url = await activeAddress();
  if (!url && !options.pairOnly) {
    status('Starting the Docker gateway…');
    if (input) {
      const image = env.FHONE_IMAGE ? ['--pull', 'missing'] : ['--build'];
      await compose(['run', '--rm', '--no-deps', '-T', ...image, 'fhone', ...gatewayCommand, 'configure'], {
        input: configuration('docker', input), timeout: 600_000,
        progress: 'Docker could not prepare fhone. Make sure Docker is running and the image can be pulled or built.'
      });
    } else if (!env.FHONE_IMAGE) {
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
  const binary = options.openCodeBinary || 'opencode';
  const command = (args, overrides) => run(binary, args, { cwd: homedir(), ...overrides });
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
