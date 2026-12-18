export async function providerRequest(endpoint, path, body, signal) {
  const headers = new Headers();
  if (endpoint.token) headers.set('Authorization', `Bearer ${endpoint.token}`);
  if (!(body instanceof FormData)) headers.set('Content-Type', 'application/json');
  const deadline = AbortSignal.timeout(90_000);
  const response = await fetch(`${endpoint.url.replace(/\/+$/, '')}/${path}`, {
    method: 'POST', headers, redirect: 'error',
    body: body instanceof FormData ? body : JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw Object.assign(new Error(`Provider ${path} returned HTTP ${response.status}`), { status: response.status });
  }
  return response;
}

export function waveFile(samples, rate) {
  const buffer = new ArrayBuffer(44 + samples.byteLength);
  const view = new DataView(buffer);
  const string = (offset, value) => [...value].forEach((char, index) => {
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

export function transcriptionRequest(endpoint, samples, rate, signal) {
  const body = new FormData();
  body.set('file', new File([waveFile(samples, rate)], 'utterance.wav', { type: 'audio/wav' }));
  body.set('model', endpoint.model);
  return providerRequest(endpoint, 'audio/transcriptions', body, signal);
}

export function speechRequest(endpoint, text, voice, signal) {
  return providerRequest(endpoint, 'audio/speech', {
    model: endpoint.model, input: text, voice, response_format: 'pcm'
  }, signal);
}
