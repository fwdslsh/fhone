import { speechRequest, transcriptionRequest, waveFile } from './providers/media.mjs';

const previewText = 'Hello. This is how your assistant will sound in fhone.';
const playbackRate = 24_000;
const inputRate = 16_000;
const maxAudioBytes = playbackRate * 2 * 8;

function failure(service, error) {
  const status = error?.status;
  if (status === 401 || status === 403) return `${service} rejected the credentials (HTTP ${status}).`;
  if (status) return `${service} returned HTTP ${status}. Check the service address and selected IDs.`;
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return `${service} timed out. Check that it is running.`;
  return `${service} could not be reached or sent an unexpected response.`;
}

async function readBytes(response, limit) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Empty response');
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return Buffer.concat(chunks, size);
      size += value.length;
      if (size > limit) throw new Error('Response too large');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function readJson(response) {
  if (!response.ok) {
    await response.body?.cancel();
    throw Object.assign(new Error('HTTP request failed'), { status: response.status });
  }
  return JSON.parse((await readBytes(response, 512 * 1024)).toString('utf8'));
}

export async function setupCatalog({ target, endpoint }) {
  const route = target === 'voices' ? 'audio/voices' : 'models';
  const url = new URL(`${endpoint.url.replace(/\/+$/, '')}/${route}`);
  if (target === 'voices' && endpoint.model) url.searchParams.set('model_id', endpoint.model);
  try {
    const data = await readJson(await fetch(url, {
      headers: endpoint.token ? { Authorization: `Bearer ${endpoint.token}` } : {},
      redirect: 'error', signal: AbortSignal.timeout(5000)
    }));
    const entries = data?.data ?? data?.voices ?? data;
    const confirmed = new Set();
    const task = target === 'stt' ? 'automatic-speech-recognition' : 'text-to-speech';
    const values = (Array.isArray(entries) ? entries : []).flatMap(entry => {
      if ((target === 'stt' && entry?.task === 'text-to-speech') ||
          (target === 'tts' && entry?.task === 'automatic-speech-recognition')) return [];
      const id = typeof entry === 'string' ? entry : entry?.id ?? (target === 'voices' && (entry?.voice_id ?? entry?.name));
      if (typeof id !== 'string' || !id.trim() || id.length > 256) return [];
      if (target === 'voices' || entry?.task === task) confirmed.add(id);
      return [id];
    });
    const choices = [...new Set(values)].slice(0, 150);
    const recommended = choices.length === 1 && confirmed.has(choices[0]) ? choices[0] : undefined;
    return { choices, recommended };
  } catch (error) {
    if ([404, 405, 501].includes(error?.status)) return { choices: [] };
    return { choices: [], issue: failure(target === 'stt' ? 'Transcription catalog' : 'Speech catalog', error) };
  }
}

function deadline(ms, signal) {
  return signal ? AbortSignal.any([AbortSignal.timeout(ms), signal]) : AbortSignal.timeout(ms);
}

async function checkOpenCode(config, signal) {
  try {
    const headers = {};
    if (config.password !== undefined) headers.Authorization = `Basic ${Buffer.from(`${config.username}:${config.password}`).toString('base64')}`;
    else if (config.token) headers.Authorization = `Bearer ${config.token}`;
    const info = await readJson(await fetch(`${config.url.replace(/\/+$/, '')}/api/info`, {
      headers, redirect: 'error', signal: deadline(10_000, signal)
    }));
    return /^2\./.test(info?.version) ? undefined : 'The gateway needs an OpenCode 2 server.';
  } catch (error) {
    return failure('OpenCode', error);
  }
}

async function checkSpeech({ stt, tts, voice }, signal) {
  let samples;
  try {
    const response = await speechRequest(tts, previewText, voice, deadline(25_000, signal));
    const bytes = await readBytes(response, maxAudioBytes);
    const type = response.headers.get('Content-Type') ?? '';
    if (/json|text|wav|mpeg/i.test(type) || bytes.length < playbackRate / 5 || bytes.length % 2 ||
        ['RIFF', 'OggS', 'fLaC'].includes(bytes.toString('ascii', 0, 4))) {
      return { speechIssue: 'Speech must return 24 kHz mono PCM for the selected voice.' };
    }
    samples = Int16Array.from({ length: bytes.length / 2 }, (_, index) => bytes.readInt16LE(index * 2));
    if (!samples.some(sample => Math.abs(sample) > 64)) return { speechIssue: 'The speech service returned silent audio.' };
  } catch (error) {
    return { speechIssue: failure('Speech', error) };
  }

  const audio = Buffer.from(waveFile(samples, playbackRate)).toString('base64');
  // Resample the fixed preview to the same WAV format that conversation input uses.
  const ratio = playbackRate / inputRate;
  const input = Int16Array.from({ length: Math.floor(samples.length / ratio) }, (_, index) => {
    const position = index * ratio;
    const left = Math.floor(position);
    return samples[left] + (samples[left + 1] - samples[left]) * (position - left);
  });
  try {
    const result = await readJson(await transcriptionRequest(stt, input, inputRate, deadline(25_000, signal)));
    return typeof result?.text === 'string' && result.text.trim()
      ? { audio, transcript: result.text.trim().slice(0, 300) }
      : { audio, transcriptionIssue: 'Transcription returned no text for the voice sample.' };
  } catch (error) {
    return { audio, transcriptionIssue: failure('Transcription', error) };
  }
}

export async function setupPreview(input, signal) {
  const [openCodeIssue, speech] = await Promise.all([
    input.opencode ? checkOpenCode(input.opencode, signal) : undefined,
    checkSpeech(input, signal)
  ]);
  return openCodeIssue ? { ...speech, openCodeIssue } : speech;
}

if (import.meta.main) {
  try {
    const input = JSON.parse(await Bun.stdin.text());
    const action = Bun.argv[2];
    if (action !== 'catalog' && action !== 'preview') throw new Error('Unknown setup check');
    console.log(JSON.stringify(await (action === 'catalog' ? setupCatalog(input) : setupPreview(input))));
  } catch {
    console.error('Could not run the setup check.');
    process.exitCode = 1;
  }
}
