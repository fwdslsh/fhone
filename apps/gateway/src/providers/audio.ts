import { env, InferenceSession, Tensor } from 'onnxruntime-web/wasm';

export const sampleRate = 16_000;
export const samplesPerFrame = 512;
env.wasm.numThreads = 1;
env.wasm.proxy = false;
let model: Promise<InferenceSession> | undefined;
export async function openVad() {
  model ??= Bun.file(new URL('../../models/silero_vad.onnx', import.meta.url)).arrayBuffer()
    .then((bytes) => InferenceSession.create(new Uint8Array(bytes), { executionProviders: ['wasm'] }))
    .catch((error) => { model = undefined; throw error; });
  const session = await model;
  let state = new Float32Array(2 * 128);
  let context = new Float32Array(64);
  const sr = new Tensor('int64', BigInt64Array.of(16_000n), []);
  return async (pcm: Int16Array) => {
    const samples = new Float32Array(64 + samplesPerFrame);
    samples.set(context);
    pcm.forEach((sample, index) => { samples[64 + index] = sample / 32768; });
    const result = await session.run({
      input: new Tensor('float32', samples, [1, samples.length]),
      state: new Tensor('float32', state, [2, 1, 128]),
      sr
    });
    state = new Float32Array(result.stateN.data as Float32Array);
    context = samples.slice(-64);
    return Number(result.output.data[0]);
  };
}

export function waveFile(samples: Int16Array, rate: number) {
  const buffer = new ArrayBuffer(44 + samples.byteLength);
  const view = new DataView(buffer);
  const string = (offset: number, value: string) => [...value].forEach((char, index) => {
    view.setUint8(offset + index, char.charCodeAt(0));
  });
  string(0, 'RIFF'); view.setUint32(4, buffer.byteLength - 8, true);
  string(8, 'WAVE'); string(12, 'fmt '); view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  string(36, 'data'); view.setUint32(40, samples.byteLength, true);
  samples.forEach((sample, index) => view.setInt16(44 + index * 2, sample, true));
  return buffer;
}
