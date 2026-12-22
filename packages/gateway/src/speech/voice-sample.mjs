import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

const maxBytes = 12 * 1024 * 1024;
const waveTypeSuffix = Buffer.from('000000001000800000aa00389b71', 'hex');

export async function readVoiceSample(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > maxBytes) throw new Error('Choose a WAV file smaller than 12 MB.');
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw new Error('The WAV changed while it was being read. Choose it again.');
      offset += bytesRead;
    }
    return bytes;
  } finally {
    await file.close();
  }
}

export function decodeVoiceSample(bytes) {
  const badWave = 'Choose an uncompressed PCM or floating-point WAV with one or two channels.';
  if (bytes.length < 44 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error(badWave);
  }
  const end = bytes.readUInt32LE(4) + 8;
  if (end > bytes.length) throw new Error('The WAV is incomplete. Export it again and retry.');
  let fmt;
  let data;
  for (let offset = 12; offset + 8 <= end;) {
    const chunk = bytes.toString('ascii', offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (start + size > end) throw new Error(badWave);
    if (chunk === 'fmt ' && !fmt) fmt = bytes.subarray(start, start + size);
    if (chunk === 'data' && !data) data = bytes.subarray(start, start + size);
    offset = start + size + (size % 2);
  }
  if (!fmt || fmt.length < 16 || !data) throw new Error(badWave);
  const tag = fmt.readUInt16LE(0);
  const format = tag === 0xfffe && fmt.length >= 40 && fmt.subarray(26, 40).equals(waveTypeSuffix) ? fmt.readUInt16LE(24) : tag;
  const channels = fmt.readUInt16LE(2);
  const sampleRate = fmt.readUInt32LE(4);
  const width = fmt.readUInt16LE(14) / 8;
  const stride = width * channels;
  const pcm = format === 1 && [1, 2, 3, 4].includes(width);
  const float = format === 3 && width === 4;
  if ((!pcm && !float) || ![1, 2].includes(channels) || fmt.readUInt16LE(12) !== stride || data.length % stride !== 0) {
    throw new Error(badWave);
  }
  if (sampleRate < 8000 || sampleRate > 48000) throw new Error('Choose a WAV with an 8–48 kHz sample rate.');
  const frames = data.length / stride;
  if (frames < sampleRate || frames > sampleRate * 30) throw new Error('Choose a recording between 1 and 30 seconds long.');
  const scale = 2 ** (width * 8 - 1);
  const sample = float ? (offset) => data.readFloatLE(offset)
    : width === 1 ? (offset) => (data[offset] - 128) / 128
      : (offset) => data.readIntLE(offset, width) / scale;
  let audible = false;
  const samples = new Float32Array(frames);
  for (let i = 0, offset = 0; i < frames; i++, offset += stride) {
    const value = channels === 2 ? (sample(offset) + sample(offset + width)) / 2 : sample(offset);
    if (!Number.isFinite(value)) throw new Error(badWave);
    samples[i] = Math.max(-1, Math.min(1, value));
    audible ||= Math.abs(samples[i]) > .001;
  }
  if (!audible) throw new Error('The recording is silent. Choose a clip with audible speech.');
  return { samples, sampleRate };
}
