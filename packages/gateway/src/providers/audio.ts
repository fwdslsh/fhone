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
