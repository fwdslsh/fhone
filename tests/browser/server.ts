import { createGateway } from '../../packages/gateway/src/main';
import { defaultProfile, loadConfig } from '../../packages/gateway/src/config';
import { openCodeFixture } from '../opencode-fixture';
import { Store } from '../../packages/gateway/src/store';

const store = new Store(':memory:');
const config = await loadConfig('tests/config.mock.yaml');
const fixtureEndpoint = { url: 'http://127.0.0.1:4185/v1', model: 'audio/stt' };
const openCode = openCodeFixture('other');
config.voice.providers['lab-fixture'] = {
  type: 'modular', stt: fixtureEndpoint,
  tts: { ...fixtureEndpoint, model: 'audio/tts' }, voices: ['af_heart'], endSilenceMs: 480, minSpeechMs: 160
};
const gateway = createGateway(config, store, {
  hostname: '127.0.0.1', port: 4184, webRoot: 'packages/web/dist'
});
// Keep invite tests independent of the shared gateway's loopback pairing rate limit.
const inviteStore = new Store(':memory:');
const inviteGateway = createGateway(config, inviteStore, {
  hostname: '127.0.0.1', port: 0, webRoot: 'packages/web/dist'
});
const queueStore = new Store(':memory:');
const queueConfig = structuredClone(config);
queueConfig.agents.native = { type: 'opencode', url: openCode.server.url.href, username: 'opencode' };
const april = defaultProfile(queueConfig);
queueConfig.projects[april.delegation.defaultProject] = { adapter: 'native' };
queueStore.saveProfile('default', { ...april, name: 'April', voice: { provider: 'lab-fixture', voice: 'april' } });
queueStore.saveProfile('rhiza', { ...april, name: 'Rhiza', voice: { provider: 'lab-fixture', voice: 'rhiza' } });
const queueGateway = createGateway(queueConfig, queueStore, { hostname: '127.0.0.1', port: 0, webRoot: 'packages/web/dist' });
let nextUtterance = '';
const pairing = Bun.serve({
  hostname: '127.0.0.1', port: 4185,
  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (request.method === 'POST' && path === '/test-pair') return Response.json(store.issueCode());
    if (request.method === 'POST' && path === '/test-invite') {
      return Response.json({ ...inviteStore.issueCode(), url: inviteGateway.server.url.href });
    }
    if (request.method === 'POST' && path === '/test-queue') {
      return Response.json({ ...queueStore.issueCode(), url: queueGateway.server.url.href });
    }
    if (request.method === 'POST' && path === '/test-finish-queued-reply') {
      const pending = openCode.prompts.findLast(({ text }) => text === 'Check the fixture');
      if (!pending || !openCode.sessions.get(pending.sessionID)?.pending) return new Response(null, { status: 409 });
      openCode.finishReply(pending.sessionID, 'April finished the background work.');
      return new Response(null, { status: 204 });
    }
    if (request.method === 'POST' && path === '/test-utterance') {
      nextUtterance = await request.text();
      return new Response(null, { status: 204 });
    }
    if (request.method === 'POST' && path === '/v1/audio/transcriptions') {
      const text = nextUtterance;
      nextUtterance = '';
      return Response.json({ text });
    }
    if (request.method === 'GET' && path === '/test-opencode-url') return Response.json({ url: openCode.server.url.href });
    if (request.method === 'GET' && path === '/v1/models') return Response.json({
      data: ['audio/stt', 'audio/stt-alternate', 'audio/tts'].map((id) => ({ id }))
    });
    if (request.method === 'POST' && path === '/v1/audio/speech') return new Response(new Uint8Array(16_800));
    return new Response('Not found', { status: 404 });
  }
});
async function stop() {
  await pairing.stop(true);
  await inviteGateway.close();
  await queueGateway.close();
  await gateway.close();
  await openCode.server.stop(true);
}
process.once('SIGINT', () => void stop());
process.once('SIGTERM', () => void stop());
