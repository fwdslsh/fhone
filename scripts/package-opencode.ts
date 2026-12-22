import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

const source = resolve(import.meta.dir, '../packages/opencode-plugin');
const gateway = resolve(import.meta.dir, '../packages/gateway');
const output = join(source, 'dist');
const manifest = JSON.parse(await readFile(join(source, 'package.json'), 'utf8')) as { name: string; version: string };
const requireFromGateway = createRequire(join(gateway, 'package.json'));
const ort = dirname(requireFromGateway.resolve('onnxruntime-web/wasm'));

async function writeBundledLicenses(build: Bun.BuildOutput, destination: string) {
  if (!build.metafile) throw new Error('Missing OpenCode plugin build metadata');
  const dependencyDirs = new Set<string>();
  for (const output of Object.values(build.metafile.outputs)) {
    for (const [file, input] of Object.entries(output.inputs)) {
      if (!input.bytesInOutput) continue;
      const path = file.replaceAll('\\', '/');
      const dependency = [...path.matchAll(/(?:^|\/)node_modules\/(?:@[^/]+\/)?[^/]+/g)].at(-1);
      if (dependency) dependencyDirs.add(path.slice(0, dependency.index + dependency[0].length));
    }
  }
  const bundledLicenses = await Promise.all([...dependencyDirs].sort().map(async (directory) => {
    const pkg = await Bun.file(join(directory, 'package.json')).json() as { name: string; version: string };
    const files = (await readdir(directory)).filter(file => /^(licen[cs]e|copying|notice)([.-]|$)/i.test(file)).sort();
    if (!files.length && ['@opencode/client', '@opencode/plugin', '@opencode/schema', 'onnxruntime-web'].includes(pkg.name)) {
      return `${pkg.name} ${pkg.version}\nSee the accompanying notices directory.`;
    }
    if (!files.length) throw new Error(`No license files found for bundled dependency ${pkg.name}`);
    const notices = await Promise.all(files.map(file => readFile(join(directory, file), 'utf8')));
    return `${pkg.name} ${pkg.version}\n\n${notices.join('\n\n')}`;
  }));
  await Bun.write(destination, bundledLicenses.join('\n\n---\n\n') + '\n');
}

await mkdir(output, { recursive: true });
const staging = await mkdtemp(join(output, '.package-'));
try {
  const bundle = join(staging, manifest.name);
  const runtime = join(bundle, 'runtime/gateway');
  const build = await Bun.build({
    entrypoints: [join(source, 'src/index.ts')],
    outdir: runtime,
    target: 'bun',
    format: 'esm',
    minify: true,
    metafile: true,
    conditions: ['onnxruntime-web-use-extern-wasm']
  });
  if (!build.success) throw new AggregateError(build.logs, 'fhone OpenCode plugin build failed');
  await Promise.all([
    cp(resolve(source, '../../LICENSE'), join(bundle, 'LICENSE')),
    cp(resolve(source, '../../docs/licenses.md'), join(bundle, 'docs/licenses.md')),
    cp(join(source, 'package.json'), join(bundle, 'package.json')),
    cp(join(source, 'README.md'), join(bundle, 'README.md')),
    cp(join(source, 'notices'), join(bundle, 'notices'), { recursive: true }),
    cp(resolve(import.meta.dir, '../packages/web/dist'), join(bundle, 'web'), { recursive: true }),
    cp(join(gateway, 'models'), join(bundle, 'models'), { recursive: true }),
    cp(join(gateway, 'src/speech/voices'), join(runtime, 'voices'), { recursive: true }),
    ...['ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm'].map(file => cp(join(ort, file), join(runtime, file)))
  ]);
  await cp(join(gateway, 'src/speech/LICENSE.sherpa-onnx'), join(bundle, 'notices/sherpa-onnx-LICENSE'));
  await writeBundledLicenses(build, join(bundle, 'notices', 'BUNDLED-LICENSES.txt'));
  const archive = `${manifest.name}-${manifest.version}.tgz`;
  const packing = Bun.spawn(['npm', 'pack', '--offline', '--ignore-scripts', '--quiet',
    '--cache', join(staging, 'npm-cache'), '--pack-destination', staging], {
    cwd: bundle, stdout: 'inherit', stderr: 'inherit'
  });
  if (await packing.exited !== 0) throw new Error('npm pack failed');
  const directory = join(output, manifest.name);
  await rm(directory, { recursive: true, force: true });
  await rename(bundle, directory);
  await rename(join(staging, archive), join(output, archive));
  console.log(`Plugin folder: ${directory}\nInstall archive: ${join(output, archive)}`);
} finally {
  await rm(staging, { recursive: true, force: true });
}
