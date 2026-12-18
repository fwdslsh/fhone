import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { installWidget, provision } from './provision.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const help = `Usage:
  setup docker --config FILE [--json]
  setup docker --preconfigured [--json]
  setup opencode --config FILE [--plugin DIRECTORY] [--json]
  setup pair [docker|opencode] [--json]
  setup widget

Run without arguments to choose a host interactively.
FILE is a JSON file with your OpenCode and speech connections. See docs/setup.md.
`;

async function interactive() {
  if (!process.stdin.isTTY) throw new Error('Choose docker or opencode and pass --config FILE.');
  const prompt = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const mode = (await prompt.question('Host fhone with docker or opencode? ')).trim().toLowerCase();
    if (!['docker', 'opencode'].includes(mode)) throw new Error('Choose docker or opencode.');
    const path = (await prompt.question('Path to your setup JSON (see docs/setup.md): ')).trim();
    if (!path) throw new Error('Enter a path to your setup JSON.');
    return [mode, '--config', path];
  } finally {
    prompt.close();
  }
}

async function main(args) {
  if (args.includes('--help') || args.includes('-h')) {
    process.stdout.write(help);
    return;
  }
  const [action, ...rest] = args.length ? args : await interactive();
  if (action === 'widget' && !rest.length) {
    await installWidget(join(root, 'packages', 'kde', 'package'));
    console.log('Add fhone from Plasma’s widget picker and enter your gateway address.');
    return;
  }
  const pairOnly = action === 'pair';
  const mode = pairOnly ? (rest[0] && !rest[0].startsWith('-') ? rest.shift() : 'docker') : action;
  if (!['docker', 'opencode'].includes(mode)) throw new Error(help);
  let json = false;
  let preconfigured = false;
  let config;
  let plugin = join(root, 'packages', 'opencode-plugin', 'dist', 'fhone-opencode-plugin');
  while (rest.length) {
    const flag = rest.shift();
    if (flag === '--json') json = true;
    else if (flag === '--preconfigured' && mode === 'docker' && !pairOnly) preconfigured = true;
    else if (flag === '--config' && !pairOnly && rest[0] && !rest[0].startsWith('-')) config = rest.shift();
    else if (flag === '--plugin' && mode === 'opencode' && !pairOnly && rest[0] && !rest[0].startsWith('-')) plugin = resolve(rest.shift());
    else throw new Error(help);
  }
  if (preconfigured && config) throw new Error('Choose either --config FILE or --preconfigured.');
  if (!pairOnly && !config && !preconfigured) throw new Error('Pass --config FILE with your service settings.');
  let input;
  if (config) {
    try { input = JSON.parse(await readFile(config, 'utf8')); }
    catch { throw new Error('Could not read the setup configuration as JSON.'); }
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('The setup configuration must be a JSON object.');
  }
  const pairing = await provision(mode, { root, plugin, pairOnly }, input, message => console.error(message));
  if (json) console.log(JSON.stringify(pairing));
  else console.log(`Gateway: ${pairing.url}\nPairing code: ${pairing.code}\nOpen: ${pairing.pairUrl}\nThis code works once and expires in five minutes.`);
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
