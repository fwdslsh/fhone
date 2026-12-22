import { execFile } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { access, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { basename, extname, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { decodeVoiceSample, readVoiceSample } from './voice-sample.mjs';

const exec = promisify(execFile);
const require = createRequire(import.meta.url);
const host = '127.0.0.1';
const maxBody = 2 * 1024 * 1024;
const assets = [
  { kind: 'asr', name: 'sherpa-onnx-moonshine-tiny-en-quantized-2026-02-27', bytes: 29858559,
    sha256: '9ec31b342d8fa3240c3b81b8f82e1cf7e3ac467c93ca5a999b741d5887164f8d', label: 'transcription' },
  { kind: 'tts', name: 'sherpa-onnx-pocket-tts-int8-2026-01-26', bytes: 98337865,
    sha256: 'f4da7c7bd465f7b91e89191487fe90504396a51d6f0bcf94d0787633e2657293', label: 'playback' }
];
export const localVoices = [
  { id: 'loona', label: 'Loona' },
  { id: 'alba', label: 'Alba' },
  { id: 'javert', label: 'Javert' },
  { id: 'marius', label: 'Marius' }
];
const defaultVoice = localVoices[0].id;
const importedVoice = /^imported-[a-f0-9-]{36}$/;

export function hasSpeechRuntime() {
  const platform = process.platform === 'win32' ? 'win' : process.platform;
  try {
    const resolveAddon = createRequire(require.resolve('sherpa-onnx-node'));
    resolveAddon.resolve(`sherpa-onnx-${platform}-${process.arch}`);
    return true;
  }
  catch { return false; }
}

async function downloadModel(directory, asset, progress, signal) {
  const installed = join(directory, asset.name);
  if (await access(installed).then(() => true, () => false)) return;
  const stage = await mkdtemp(join(directory, '.download-'));
  const archive = join(stage, 'model.tar.bz2');
  try {
    progress(`Downloading the local ${asset.label} model…`);
    const url = `https://github.com/k2-fsa/sherpa-onnx/releases/download/${asset.kind}-models/${asset.name}.tar.bz2`;
    const timeout = AbortSignal.timeout(300_000);
    const response = await fetch(url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    if (!response.ok || !response.body) throw new Error('Could not download speech models. Check your internet connection and try again.');
    const hash = createHash('sha256');
    let bytes = 0;
    const verify = new Transform({ transform(chunk, _encoding, done) {
      bytes += chunk.length;
      if (bytes > asset.bytes) return done(new Error('The speech model download was larger than expected.'));
      hash.update(chunk);
      done(null, chunk);
    } });
    await pipeline(Readable.fromWeb(response.body), verify, createWriteStream(archive, { mode: 0o600 }), { signal });
    if (bytes !== asset.bytes || hash.digest('hex') !== asset.sha256) throw new Error('The speech model download could not be verified. Try again.');
    await exec('tar', ['-xf', archive, '-C', stage], { timeout: 60_000, windowsHide: true, signal });
    await rename(join(stage, asset.name), installed);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

async function body(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBody) throw new Error('Audio request is too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

// The fhone gateway sends 16-bit mono WAV in this fixed layout.
function waveform(bytes) {
  if (bytes.length <= 44 || bytes.length % 2 || bytes.toString('ascii', 0, 4) !== 'RIFF' ||
      bytes.toString('ascii', 8, 16) !== 'WAVEfmt ' || bytes.readUInt16LE(20) !== 1 ||
      bytes.readUInt16LE(22) !== 1 || bytes.readUInt16LE(34) !== 16 ||
      bytes.toString('ascii', 36, 40) !== 'data' || bytes.readUInt32LE(40) !== bytes.length - 44) {
    throw new Error('Use uncompressed mono WAV audio.');
  }
  const sampleRate = bytes.readUInt32LE(24);
  if (sampleRate < 8000 || sampleRate > 48000) throw new Error('Unsupported audio sample rate.');
  const samples = Float32Array.from({ length: (bytes.length - 44) / 2 }, (_, index) => bytes.readInt16LE(44 + 2 * index) / 32768);
  return { samples, sampleRate };
}

export class LocalSpeech {
  #ready;
  #server;
  #saved;
  #engine;
  #pending = 0;
  #queues = { stt: Promise.resolve(), tts: Promise.resolve() };

  constructor(directory, { playbackOnly = false, loadRuntime = () => require('sherpa-onnx-node') } = {}) {
    this.directory = directory;
    this.playbackOnly = playbackOnly;
    this.loadRuntime = loadRuntime;
    this.settings = join(directory, 'connection.json');
    this.voiceDirectory = join(directory, 'imported-voices');
  }

  get active() { return Boolean(this.#server?.listening); }

  async voices() {
    const entries = await readdir(this.voiceDirectory).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return [];
    });
    const voices = await Promise.all(entries.filter(id => importedVoice.test(id)).map(async id => {
      const label = await readFile(join(this.voiceDirectory, id, 'name'), 'utf8').catch(() => '');
      return { id, label };
    }));
    return [...localVoices, ...voices.filter(voice => voice.label).sort((a, b) => a.label.localeCompare(b.label))];
  }

  async importVoice(file) {
    const bytes = await readVoiceSample(file);
    decodeVoiceSample(bytes);
    const label = basename(file, extname(file)).trim().slice(0, 80) || 'Imported voice';
    const id = `imported-${randomUUID()}`;
    await mkdir(this.voiceDirectory, { recursive: true, mode: 0o700 });
    const stage = await mkdtemp(join(this.voiceDirectory, '.import-'));
    try {
      await writeFile(join(stage, 'reference.wav'), bytes, { mode: 0o600 });
      await writeFile(join(stage, 'name'), label, { mode: 0o600 });
      await rename(stage, join(this.voiceDirectory, id));
      return { id, label };
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
  }

  async restore() {
    if (await access(this.settings).then(() => true, () => false)) return this.prepare(undefined, false);
  }

  prepare(progress = () => {}, download = true, signal) {
    return this.#ready ??= this.#start(progress, download, signal).catch(error => {
      this.#ready = undefined;
      throw error;
    });
  }

  async connection(voice = defaultVoice, progress) {
    if (!(await this.voices()).some(({ id }) => id === voice)) throw new Error('Choose a local voice.');
    return { ...await this.prepare(progress), voice };
  }

  async #start(progress, download, signal) {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const requiredAssets = this.playbackOnly ? assets.filter(asset => asset.kind === 'tts') : assets;
    if (download) for (const asset of requiredAssets) await downloadModel(this.directory, asset, progress, signal);
    for (const asset of requiredAssets) await access(join(this.directory, asset.name));
    const saved = await readFile(this.settings, 'utf8').then(JSON.parse, error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (saved && (!Number.isInteger(saved.port) || saved.port < 1024 || saved.port > 65535 || !/^[a-f0-9]{64}$/.test(saved.token))) {
      throw new Error('Local speech settings could not be read.');
    }
    signal?.throwIfAborted();
    const token = saved?.token ?? randomBytes(32).toString('hex');
    const server = createServer({ requestTimeout: 20_000 }, (request, response) => {
      void this.#serve(request, response, token);
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(saved?.port ?? 0, host, () => { server.off('error', reject); resolve(); });
    });
    this.#server = server;
    const port = server.address().port;
    this.#saved = { port, token };
    const endpoint = { url: `http://${host}:${port}/v1`, token };
    return {
      ...(!this.playbackOnly && { stt: { ...endpoint, model: 'moonshine' } }),
      tts: { ...endpoint, model: 'pocket' }, voice: 'default'
    };
  }

  async activate() {
    const temporary = `${this.settings}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(this.#saved), { mode: 0o600 });
      await rename(temporary, this.settings);
    } finally {
      await rm(temporary, { force: true });
    }
  }

  close() {
    this.#server?.close();
    this.#server?.closeAllConnections();
    this.#ready = undefined;
    this.#server = undefined;
  }

  // Load the models before advertising a new provider as ready.
  async warmup() { await this.#getEngine(); }

  async #serve(request, response, token) {
    const send = (status, value, type = 'application/json') => response.writeHead(status, { 'Content-Type': type }).end(value);
    if (request.headers.origin || request.headers.authorization !== `Bearer ${token}`) return send(401);
    const route = request.url.split('?', 1)[0];
    if (request.method === 'GET') {
      if (route === '/v1/models') return send(200, JSON.stringify({ data: [
        ...(this.playbackOnly ? [] : [{ id: 'moonshine', task: 'automatic-speech-recognition' }]),
        { id: 'pocket', task: 'text-to-speech' }
      ] }));
      if (route === '/v1/audio/voices') {
        try {
          return send(200, JSON.stringify({
            voices: (await this.voices()).map(({ id, label }) => ({ id, name: label })), allow_custom_voices: false
          }));
        } catch {
          return send(500);
        }
      }
    }
    if (request.method !== 'POST' || !['/v1/audio/transcriptions', '/v1/audio/speech'].includes(route)) return send(404);
    if (this.playbackOnly && route === '/v1/audio/transcriptions') return send(404);
    if (this.#pending >= 6) return send(503);
    this.#pending++;
    try {
      const payload = await body(request);
      if (route === '/v1/audio/transcriptions') {
        const form = await new Response(payload, { headers: { 'Content-Type': request.headers['content-type'] ?? '' } }).formData();
        const wave = waveform(Buffer.from(await form.get('file').arrayBuffer()));
        return await this.#enqueue('stt', async () => {
          if (response.destroyed) return;
          const { recognizer } = await this.#getEngine();
          const stream = recognizer.createStream();
          stream.acceptWaveform(wave);
          const { text } = await recognizer.decodeAsync(stream);
          send(200, JSON.stringify({ text }));
        });
      }
      const { input, voice, response_format: format } = JSON.parse(payload.toString('utf8'));
      if (typeof input !== 'string' || !input.trim() || input.length > 4000 || format !== 'pcm') return send(400);
      await this.#enqueue('tts', async () => {
        if (response.destroyed) return;
        const { synthesize } = await this.#getEngine();
        await synthesize(input, voice, (pcm) => {
          if (response.destroyed) return false;
          if (!response.headersSent) response.writeHead(200, { 'Content-Type': 'application/octet-stream' });
          response.write(pcm);
          return true;
        });
        response.end();
      });
    } catch {
      if (response.headersSent) response.destroy();
      else if (!response.destroyed) send(500);
    } finally {
      this.#pending--;
    }
  }

  #enqueue(kind, operation) {
    const pending = this.#queues[kind].then(operation);
    this.#queues[kind] = pending.catch(() => {});
    return pending;
  }

  #getEngine() {
    return this.#engine ??= this.#loadEngine().catch(error => {
      this.#engine = undefined;
      throw error;
    });
  }

  async #loadEngine() {
    const sherpa = await this.loadRuntime();
    const model = (index, file) => join(this.directory, assets[index].name, file);
    const recognizer = this.playbackOnly ? undefined : await sherpa.OfflineRecognizer.createAsync({ modelConfig: {
      moonshine: { encoder: model(0, 'encoder_model.ort'), mergedDecoder: model(0, 'decoder_model_merged.ort') },
      tokens: model(0, 'tokens.txt'), numThreads: 2
    } });
    const tts = await sherpa.OfflineTts.createAsync({ model: { pocket: {
      lmFlow: model(1, 'lm_flow.int8.onnx'), lmMain: model(1, 'lm_main.int8.onnx'),
      encoder: model(1, 'encoder.onnx'), decoder: model(1, 'decoder.int8.onnx'),
      textConditioner: model(1, 'text_conditioner.onnx'), vocabJson: model(1, 'vocab.json'),
      tokenScoresJson: model(1, 'token_scores.json')
    }, numThreads: 2 } });
    if (tts.sampleRate !== 24_000) throw new Error('Local speech model could not be loaded.');
    const references = new Map();
    const synthesize = async (text, voice, write) => {
      // Older profiles could save any voice ID while local speech always used Loona.
      const isImported = typeof voice === 'string' && importedVoice.test(voice);
      const id = isImported || localVoices.some((entry) => entry.id === voice) ? voice : defaultVoice;
      if (!references.has(id)) {
        const reference = isImported ? decodeVoiceSample(await readVoiceSample(join(this.voiceDirectory, id, 'reference.wav')))
          : id === defaultVoice ? sherpa.readWave(model(1, 'test_wavs/loona.wav'), false)
            : waveform(await readFile(new URL(`voices/${id}.wav`, import.meta.url)));
        if (!reference?.samples?.length) throw new Error('Could not load the built-in voice.');
        references.set(id, reference);
      }
      const reference = references.get(id);
      let streamed = false;
      const output = (samples) => {
        const pcm = Buffer.alloc(samples.length * 2);
        samples.forEach((sample, index) => pcm.writeInt16LE(Math.max(-32768, Math.min(32767, sample * 32768)), index * 2));
        return write(pcm);
      };
      const { samples } = await tts.generateAsync({ text, enableExternalBuffer: false, generationConfig: {
        referenceAudio: reference.samples, referenceSampleRate: reference.sampleRate
      }, onProgress: ({ samples }) => {
        if (samples.length) { streamed = true; return output(samples); }
      } });
      if (!streamed && samples.length) output(samples);
      else if (!streamed) throw new Error('Speech returned no playable audio.');
    };
    return { recognizer, synthesize };
  }
}
