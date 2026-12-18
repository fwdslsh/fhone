import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const manifest = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const arch = process.argv[2] ?? process.arch;
const platform = { win32: 'windows', darwin: 'darwin', linux: 'linux' }[process.platform];
if (!platform || !['x64', 'arm64'].includes(arch)) throw new Error('No OpenCode build for this platform and architecture.');
const variant = arch === 'x64' ? '-baseline' : '';
const version = manifest.dependencies['@opencode/client'];
const binary = process.platform === 'win32' ? 'opencode.exe' : 'opencode';
const destination = fileURLToPath(new URL('./build-resources/opencode/', import.meta.url));
const stage = mkdtempSync(join(tmpdir(), 'fhone-bundle-opencode-'));

try {
  const spec = `@opencode/cli-${platform}-${arch}${variant}@${version}`;
  console.log(`Bundling ${spec}`);
  const packed = execFileSync(process.execPath, [process.env.npm_execpath, 'pack', spec, '--json', '--ignore-scripts',
    '--registry=https://registry.npmjs.org', '--pack-destination', stage], { encoding: 'utf8' });
  const [{ filename }] = JSON.parse(packed);
  execFileSync('tar', ['-xzf', join(stage, filename), '-C', stage, `package/bin/${binary}`]);
  mkdirSync(destination, { recursive: true });
  const installed = join(destination, binary);
  copyFileSync(join(stage, 'package', 'bin', binary), installed);
  if (process.platform !== 'win32') chmodSync(installed, 0o755);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
