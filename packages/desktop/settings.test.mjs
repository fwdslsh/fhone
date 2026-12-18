import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { OpenCode } from '@opencode/client';
import { gatewayInvitation, gatewayOrigin, matchesOrigin, phoneGatewayOrigin, readSettings, writeSettings } from './settings.mjs';
import { openCodeSetup, setupLink } from './opencode-setup.mjs';
import { checkManagedModel, managedSpeech } from './managed-opencode.mjs';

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
  const runtime = { client: OpenCode.make({ baseUrl: 'http://127.0.0.1:4096', fetch: async (url, init) => {
    const request = new Request(url, init);
    const path = new URL(request.url).pathname;
    calls.push([request.method, path, request.body ? await request.json() : null]);
    return request.method === 'POST' ? new Response(null, { status: 204 }) : Response.json({ data: { modelID: 'test-model' } });
  } }) };
  assert.equal(await checkManagedModel(runtime, ' test-console-key ', false), undefined);
  assert.equal(await checkManagedModel(runtime, 'test-console-key', false), undefined);
  assert.equal(await checkManagedModel(runtime, 'test-openai-key', true), undefined);
  assert.deepEqual(calls, [
    ['POST', '/api/integration/opencode/connect/key', { key: 'test-console-key' }],
    ['GET', '/api/model/default', null],
    ['GET', '/api/model/default', null],
    ['POST', '/api/integration/openai/connect/key', { key: 'test-openai-key' }],
    ['GET', '/api/model/default', null]
  ]);
});
