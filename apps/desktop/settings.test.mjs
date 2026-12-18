import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { gatewayOrigin, matchesOrigin, readSettings, writeSettings } from './settings.mjs';

test('normalizes hosted HTTPS and loopback HTTP gateway origins', () => {
  for (const input of [' http://localhost:4174/ ', 'http://127.0.0.1:4174', 'http://[::1]:4174/', 'https://Converse.Example.com:443/']) {
    assert.equal(gatewayOrigin(input), new URL(input).origin);
  }
  for (const input of ['converse.example.com', 'http://converse.example.com', 'file:///tmp/app', 'https://u:p@example.com',
    'https://example.com/other', 'https://example.com/?code=1', 'https://example.com/#setup']) {
    assert.throws(() => gatewayOrigin(input));
  }
  assert.equal(matchesOrigin('https://converse.example.com/settings', 'https://converse.example.com'), true);
  assert.equal(matchesOrigin('https://converse.example.com:8443', 'https://converse.example.com'), false);
  assert.equal(matchesOrigin('blob:https://converse.example.com/id', 'https://converse.example.com'), false);
  assert.equal(matchesOrigin('not a URL', 'https://converse.example.com'), false);
});

test('recovers from missing or malformed settings and replaces valid preferences', (context) => {
  const dir = mkdtempSync(join(tmpdir(), 'converse-desktop-settings-'));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'gateway.json');
  assert.deepEqual(readSettings(path), { origin: '', keepOnTop: false, issue: '' });
  writeFileSync(path, '{broken');
  assert.ok(readSettings(path).issue);
  const first = { origin: 'https://converse.example.com', keepOnTop: false };
  const next = { origin: 'https://other.example.com', keepOnTop: true };
  writeSettings(path, first);
  assert.deepEqual(readSettings(path), first);
  writeSettings(path, next);
  assert.deepEqual(readSettings(path), next);
  assert.equal(existsSync(`${path}.tmp`), false);
});
