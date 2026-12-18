import { loadConfig } from '../packages/gateway/src/config';
import { createGateway } from '../packages/gateway/src/main';
import { providerRequest } from '../packages/gateway/src/providers/http';
import { Store } from '../packages/gateway/src/store';
import { decodeAudio, encodeAudio, stream } from '../packages/protocol/src/index';
import { TestSocket } from './socket';

if (!Bun.env.ASSISTANT_CONFIG || Bun.argv[2] !== '--run') {
  throw new Error('Set ASSISTANT_CONFIG and pass --run to send synthetic speech to the configured providers and OpenCode.');
}
const config = await loadConfig(Bun.env.ASSISTANT_CONFIG);
const entry = config.voice.providers[config.voice.default];
if (entry.type !== 'modular') throw new Error('Select the modular provider for this check.');
const store = new Store(':memory:');
const gateway = createGateway(config, store, { hostname: '127.0.0.1', port: 0, webRoot: 'packages/web/dist' });
const pair = store.pair(store.issueCode().code, 'Synthetic audio check')!;
const socket = new TestSocket(gateway.server.url, pair.token);

try {
  await socket.wait('replay.ready');
  socket.send({ type: 'session.start', audio: false });
  const typed = await socket.wait('session.started', (event) => !event.payload.audio, 30_000);
  const nativeSessionId = typed.payload.nativeSessionId;
  if (!nativeSessionId) throw new Error('The gateway did not open a native OpenCode session.');

  const marker = 'copper lantern';
  socket.send({ type: 'input.text', text: `When I say start the voice check, reply with these four short sentences: The ${marker} is on the table. It gives off a warm light. The room feels quiet. This ends the check. For this message, reply only with Ready. Answer in text without tools.` });
  const ready = await socket.wait('transcript.final', (event) => event.payload.speaker === 'assistant', 45_000);
  socket.send({ type: 'session.start', audio: true });
  const voice = await socket.wait('session.started', (event) => event.payload.audio, 30_000);
  if (voice.payload.nativeSessionId !== nativeSessionId || voice.conversationId !== typed.conversationId) {
    throw new Error('Enabling the microphone replaced the OpenCode session.');
  }

  const phrase = 'Please start the voice check.';
  const input = await providerRequest(entry.tts, 'audio/speech', {
    model: entry.tts.model, input: phrase, voice: (entry.voicesByModel?.[entry.tts.model] ?? entry.voices)[0], response_format: 'pcm'
  });
  const pcm = new Int16Array(await input.arrayBuffer());
  const source = Int16Array.from({ length: Math.floor(pcm.length * 2 / 3) }, (_, index) => pcm[Math.floor(index * 3 / 2)]);
  const firstFrame = Promise.withResolvers<number>();
  let end = 0;
  socket.onAudio = (frame) => {
    const decoded = decodeAudio(frame, stream.output);
    if (end && decoded?.some((sample) => Math.abs(sample) > 80)) firstFrame.resolve(Date.now());
  };
  for (let offset = 0; offset < source.length; offset += 320) {
    socket.socket.send(encodeAudio(stream.input, source.slice(offset, offset + 320)));
    await Bun.sleep(20);
  }
  end = Date.now();
  for (let index = 0; index < 65; index++) {
    socket.socket.send(encodeAudio(stream.input, new Int16Array(320)));
    await Bun.sleep(20);
  }
  const timer = setTimeout(() => firstFrame.reject(new Error('No audible reply reached the gateway client.')), 45_000);
  let firstPcm;
  try { firstPcm = await firstFrame.promise; } finally { clearTimeout(timer); socket.onAudio = undefined; }
  const recognized = await socket.wait('transcript.final', (event) => event.seq > ready.seq && event.payload.speaker === 'user');
  const reply = await socket.wait('transcript.final', (event) => event.seq > recognized.seq && event.payload.speaker === 'assistant');
  if (reply.conversationId !== typed.conversationId || !reply.payload.text.toLowerCase().includes(marker) || store.tasks().length) {
    throw new Error('The spoken reply did not retain the typed conversation context.');
  }
  const stopped = socket.events.find((event) => event.type === 'speech.stopped' && event.seq > voice.seq);
  const partial = socket.events.find((event) => event.type === 'transcript.partial' && event.ts >= recognized.ts);
  socket.send({ type: 'input.interrupt' });
  await socket.wait('assistant.interrupted', (event) => event.seq > reply.seq);
  console.log(JSON.stringify({
    nativeSessionId, recognized: recognized.payload.text, spokenReply: reply.payload.text,
    silenceDetectionMs: stopped && stopped.ts - end, transcriptionMs: stopped && recognized.ts - stopped.ts,
    firstTextMs: partial && partial.ts - end, firstPcmMs: firstPcm - end, finalTextMs: reply.ts - end, interrupted: true
  }));
} catch (error) {
  console.error(socket.events.filter((event) => event.type === 'provider.status' || event.type === 'error' || event.type === 'conversation.approvals').map((event) => event.payload));
  throw error;
} finally {
  socket.close();
  await gateway.close();
}
