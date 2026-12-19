import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { OpenCode } from '@opencode/client';
import { gatewayInvitation, gatewayOrigin, matchesOrigin, phoneGatewayOrigin, readSettings, writeSettings } from './settings.mjs';
import { openCodeSetup, setupLink } from './opencode-setup.mjs';
import { checkManagedModel, managedSpeech } from './managed-opencode.mjs';
import { savedOpenCodeKeys } from './opencode-credentials.mjs';

test('accepts only a setup link containing the fhone instance identifier', () => {
  const id = '550e8400-e29b-41d4-a716-446655440000';
  assert.equal(setupLink(['electron', `fhone://setup?instance=${id}`]), id);
  for (const input of [
    'fhone://setup', `fhone://setup?instance=${id}&url=https://other.example.com`,
    `fhone://setup?instance=${id}&instance=${id}`, `fhone://setup?instance=${id}#pair=abcdef1234`,
    `fhone://user:password@setup?instance=${id}`, `fhone://other?instance=${id}`
  ]) assert.equal(setupLink([input]), undefined);
});

test('pins the manually connected OpenCode service to the instance in the setup link', async context => {
  const id = '550e8400-e29b-41d4-a716-446655440000';
  const password = 'local-fixture-key';
  const server = createServer((req, res) => {
    assert.equal(req.url, '/api/rpc/fhone/status');
    assert.equal(req.headers.authorization, `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ output: { url: 'https://fhone.example.com', instanceId: id, setup: 'configure' } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  context.after(() => server.close());
  const remote = { url: `http://127.0.0.1:${server.address().port}`, password };
  const result = await openCodeSetup(id, remote);
  assert.equal(result.instanceId, id);
  assert.equal(result.openCodeOrigin, remote.url);
  assert.equal(JSON.stringify(result).includes(password), false);
  await assert.rejects(openCodeSetup('6a30d921-2770-4109-ba68-4f9be7c8f926', remote), /different fhone instance/);
});

test('normalizes hosted HTTPS and loopback HTTP gateway origins', () => {
  for (const input of [' http://localhost:4174/ ', 'http://127.0.0.1:4174', 'http://[::1]:4174/', 'https://Fhone.Example.com:443/']) {
    assert.equal(gatewayOrigin(input), new URL(input).origin);
  }
  for (const input of ['fhone.example.com', 'http://fhone.example.com', 'file:///tmp/app', 'https://u:p@example.com',
    'https://example.com/other', 'https://example.com/?code=1', 'https://example.com/#pair=1234567890']) {
    assert.throws(() => gatewayOrigin(input));
  }
  assert.equal(matchesOrigin('https://fhone.example.com/settings', 'https://fhone.example.com'), true);
  assert.equal(matchesOrigin('https://fhone.example.com:8443', 'https://fhone.example.com'), false);
  assert.equal(matchesOrigin('blob:https://fhone.example.com/id', 'https://fhone.example.com'), false);
  assert.equal(matchesOrigin('not a URL', 'https://fhone.example.com'), false);
});

test('accepts a fhone pairing link without broadening the gateway address it trusts', () => {
  const code = 'abcdef1234';
  assert.deepEqual(gatewayInvitation(` https://fhone.example.com/#pair=${code} `), { origin: 'https://fhone.example.com', code });
  assert.deepEqual(gatewayInvitation('http://127.0.0.1:2222', code), { origin: 'http://127.0.0.1:2222', code });
  for (const value of [
    `http://fhone.example.com/#pair=${code}`, `https://user:pass@fhone.example.com/#pair=${code}`,
    `https://fhone.example.com/tray#pair=${code}`, `https://fhone.example.com/?a=b#pair=${code}`,
    `https://fhone.example.com/#pair=${code}&other=true`, `https://fhone.example.com/#pair=${code}#other`,
    'https://fhone.example.com/#pair=invalid'
  ]) assert.throws(() => gatewayInvitation(value));
  assert.throws(() => gatewayInvitation(`https://fhone.example.com/#pair=${code}`, '1234567890'));
});

test('recovers from missing or malformed settings and replaces valid preferences', (context) => {
  const dir = mkdtempSync(join(tmpdir(), 'fhone-desktop-settings-'));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'gateway.json');
  assert.deepEqual(readSettings(path), { origin: '', keepOnTop: false, issue: '' });
  writeFileSync(path, '{broken');
  assert.ok(readSettings(path).issue);
  const first = { origin: 'https://fhone.example.com', keepOnTop: false };
  const next = { origin: 'https://other.example.com', keepOnTop: true };
  writeSettings(path, first);
  assert.deepEqual(readSettings(path), first);
  writeSettings(path, next);
  assert.deepEqual(readSettings(path), next);
  const dedicated = { origin: 'http://127.0.0.1:12345', keepOnTop: true, managed: true };
  writeSettings(path, dedicated);
  assert.deepEqual(readSettings(path), dedicated);
  const sharing = { ...dedicated, phoneOrigin: 'https://fhone.example.com:8443' };
  writeSettings(path, sharing);
  assert.deepEqual(readSettings(path), sharing);
  writeSettings(path, { ...sharing, phoneOrigin: 'http://fhone.example.com' });
  assert.deepEqual(readSettings(path), dedicated);
  writeSettings(path, { ...next, managed: true });
  assert.deepEqual(readSettings(path), next);
  assert.equal(existsSync(`${path}.tmp`), false);
});

test('phone access uses a separate HTTPS origin', () => {
  assert.equal(phoneGatewayOrigin('https://Fhone.example.com:8443/'), 'https://fhone.example.com:8443');
  for (const address of ['http://192.168.1.100', 'https://127.0.0.1', 'https://localhost', 'https://fhone.example.com/voice']) {
    assert.throws(() => phoneGatewayOrigin(address), /private HTTPS address/);
  }
});

test('only uses the Console key at the built-in speech service', () => {
  assert.throws(() => managedSpeech({ modelKey: ' ' }), /OpenCode Console API key/);
  assert.equal(managedSpeech({ customSpeech: true }), undefined);
  const speech = managedSpeech({ modelKey: ' key ', stt: { url: 'https://another.example.com' } });
  assert.equal(speech.stt.url, 'https://opencode.ai/inference/openai/v1');
  assert.equal(speech.tts.url, speech.stt.url);
  assert.equal(speech.tts.token, 'key');
});

test('connects a newly entered key through the bundled OpenCode SDK', async () => {
  const calls = [];
  const models = [
    { providerID: 'opencode', id: 'console-model', enabled: true, status: 'active' },
    { providerID: 'openai', id: 'openai-model', enabled: true, status: 'active' }
  ];
  const runtime = { client: OpenCode.make({ baseUrl: 'http://127.0.0.1:4096', fetch: async (url, init) => {
    const request = new Request(url, init);
    const path = new URL(request.url).pathname;
    if (request.method === 'POST') {
      calls.push([path, await request.json()]);
      return new Response(null, { status: 204 });
    }
    if (path === '/api/credential') return Response.json({ data: [] });
    if (path === '/api/provider') return Response.json({ data: models.map(model => ({ id: model.providerID, integrationID: model.providerID })) });
    return Response.json({ data: path === '/api/model/default' ? models[0] : models });
  } }) };
  assert.deepEqual(await checkManagedModel(runtime, undefined, undefined), { model: { providerID: 'opencode', id: 'console-model' } });
  assert.deepEqual(await checkManagedModel(runtime, ' test-console-key ', 'opencode'), { model: { providerID: 'opencode', id: 'console-model' } });
  assert.deepEqual(await checkManagedModel(runtime, 'test-console-key', 'opencode'), { model: { providerID: 'opencode', id: 'console-model' } });
  assert.deepEqual(await checkManagedModel(runtime, 'test-openai-key', 'openai'), { model: { providerID: 'openai', id: 'openai-model' } });
  assert.deepEqual(calls, [
    ['/api/integration/opencode/connect/key', { key: 'test-console-key' }],
    ['/api/integration/openai/connect/key', { key: 'test-openai-key' }]
  ]);
});

test('waits for OpenCode to publish a usable default model', async () => {
  let reads = 0;
  const model = { providerID: 'opencode', id: 'test-default' };
  const runtime = { client: { model: {
    default: async () => ({ data: ++reads === 1 ? null : { ...model, enabled: true } })
  } } };
  assert.deepEqual(await checkManagedModel(runtime, undefined, undefined), { model });
  assert.equal(reads, 2);
});

test('reuses the Go credential and waits for the native catalog to publish its selectable model alias', async () => {
  const calls = [];
  let catalogReads = 0;
  const model = { providerID: 'opencode-go', id: 'model-alias', modelID: 'upstream-model', status: 'active', enabled: true };
  const runtime = { client: {
    integration: { connect: { key: async (input) => calls.push(input) } },
    credential: {
      list: async () => [{ id: 'existing', integrationID: 'opencode-go', active: false, value: { type: 'key', key: 'saved-key' } }],
      activate: async (input) => calls.push(input)
    },
    provider: { list: async () => ({ data: [{ id: model.providerID, integrationID: 'opencode-go' }] }) },
    model: {
      default: async () => ({ data: { providerID: 'opencode', id: 'free-model', enabled: true } }),
      list: async () => ({ data: ++catalogReads === 1 ? [] : [model] })
    }
  } };
  assert.deepEqual(await checkManagedModel(runtime, 'saved-key', 'opencode-go'), {
    model: { providerID: model.providerID, id: model.id }
  });
  assert.deepEqual(calls, [{ credentialID: 'existing' }]);
});

test('lists reusable OpenCode 1 and 2 keys without sending a secret or copying a sign-in', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'fhone-credentials-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const data = join(home, '.local', 'share', 'opencode');
  const state = join(home, '.local', 'state', 'opencode');
  mkdirSync(data, { recursive: true });
  mkdirSync(state, { recursive: true });
  const legacy = JSON.stringify({ opencode: { type: 'api', key: 'legacy-secret' }, openai: { type: 'oauth', access: 'oauth-secret' }, custom: { type: 'api', key: 'unsupported-secret' } });
  const auth = join(data, 'auth.json');
  writeFileSync(auth, legacy);
  const paths = [];
  const server = createServer((request, response) => {
    paths.push(request.url);
    if (request.method !== 'GET' || request.headers.authorization !== `Basic ${Buffer.from('opencode:fixture-password').toString('base64')}`) {
      return response.writeHead(401).end();
    }
    const routes = {
      '/api/info': { version: '2.2.6', pid: 1234 },
      '/api/integration': { data: [{ id: 'openai', connections: [
        { id: 'saved-key', type: 'credential', method: 'key' }, { id: 'oauth', type: 'credential', method: 'oauth' }
      ] }] },
      '/api/credential': { data: [
        { id: 'saved-key', integrationID: 'openai', value: { type: 'key', key: 'current-secret' } },
        { id: 'oauth', integrationID: 'openai', value: { type: 'oauth', access: 'oauth-secret' } }
      ] }
    };
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(routes[request.url]));
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  writeFileSync(join(state, 'service.json'), JSON.stringify({
    url: `http://127.0.0.1:${server.address().port}`, pid: 1234, version: '2.2.6', password: 'fixture-password'
  }));
  const destination = { integration: { list: async () => ({ data: [
    { id: 'opencode', name: 'OpenCode Console', methods: [{ type: 'key' }] },
    { id: 'openai', name: 'OpenAI', methods: [{ type: 'key' }] }
  ] }) } };
  const keys = await savedOpenCodeKeys(destination, { home, env: {} });
  assert.deepEqual(paths, ['/api/info', '/api/integration']);
  assert.deepEqual(keys.choices.map(({ provider, source, console }) => ({ provider, source, console })), [
    { provider: 'OpenCode Console', source: 'OpenCode 1', console: true },
    { provider: 'OpenAI', source: 'OpenCode 2', console: false }
  ]);
  assert.doesNotMatch(JSON.stringify(keys.choices), /secret/);
  assert.deepEqual(await keys.read(keys.choices[0].id), { provider: 'opencode', key: 'legacy-secret' });
  assert.deepEqual(await keys.read(keys.choices[1].id), { provider: 'openai', key: 'current-secret' });
  assert.equal(keys.read('arbitrary-id'), undefined);
  assert.deepEqual(paths, ['/api/info', '/api/integration', '/api/credential']);
  assert.equal(readFileSync(auth, 'utf8'), legacy);
});
