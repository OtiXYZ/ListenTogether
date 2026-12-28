import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createLocalServer } from '../server/local-server.js';
import { createLivePreview } from '../scripts/live-preview.mjs';

test('preview uses the upstream account, persists room writes there and relays logout', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'tongpin-preview-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const origin = 'https://music.otisuki.xyz';
  const backend = createLocalServer({
    host: '127.0.0.1', port: 0, dbPath: join(directory, 'test.sqlite'),
    env: { PUBLIC_ORIGIN: origin, SESSION_COOKIE_NAME: 'tongpin_music_sid' },
  });
  const address = await backend.listen();
  t.after(() => backend.close());
  const calls = [];
  const preview = createLivePreview(0, (url, options, done) => {
    calls.push({ origin: url.origin, path: options.path, method: options.method });
    // Only the test server receives the generated account and room.
    return httpRequest({ ...options, hostname: address.address, port: address.port,
      headers: { ...options.headers, host: url.host } }, done);
  });
  const root = 'http://localhost:' + (await preview.listen()).port;
  t.after(() => preview.close());
  const jar = new Map();
  async function post(path, data) {
    const result = await fetch(root + path, { method: 'POST', body: JSON.stringify(data), headers: {
      origin: root, 'content-type': 'application/json', cookie: [...jar.values()].join('; '),
    } });
    for (const line of result.headers.getSetCookie()) {
      assert.match(line, /Path=\/api\/; HttpOnly; SameSite=Strict/);
      assert.doesNotMatch(line, /=[a-f0-9]{64};/);
      const first = line.split(';')[0];
      const name = first.split('=')[0];
      if (line.includes('Max-Age=0')) jar.delete(name);
      else jar.set(name, first);
    }
    assert.ok(result.ok, path + ' ' + result.status);
    return result.json();
  }
  const password = randomUUID();
  const username = '联调账号';
  await post('/api/register', { username, password, confirmPassword: password });
  await post('/api/login', { username, password });
  assert.equal(jar.size, 2);
  const { room } = await post('/api/spaces', { action: 'create', name: '同步检查' });
  const headers = { cookie: [...jar.values()].join('; ') };
  const session = await fetch(root + '/api/session?space=solo', { headers });
  assert.equal((await session.json()).user.username, username);
  const stream = await fetch(root + '/api/room/events?space=room&roomId=' + room.id, {
    headers, signal: AbortSignal.timeout(5000),
  });
  assert.equal(stream.status, 200);
  assert.match(stream.headers.get('content-type'), /text\/event-stream/);
  const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
  let initial = '';
  while (!initial.includes('同步检查')) {
    const { done, value } = await reader.read();
    assert.equal(done, false);
    initial += value;
  }
  await reader.cancel();
  await post('/api/logout', {});
  const expired = await fetch(root + '/api/session', { headers });
  assert.equal((await expired.json()).user, null);
  assert.ok(calls.every(call => call.origin === origin));
  assert.equal(calls.filter(call => call.path === '/api/spaces').length, 1);
});

test('local pages and foreign requests never reach the account upstream', async t => {
  let requests = 0;
  const preview = createLivePreview(0, () => { requests++; throw new Error('Unexpected upstream request'); });
  const root = 'http://127.0.0.1:' + (await preview.listen()).port;
  t.after(() => preview.close());
  const response = await fetch(root + '/');
  assert.equal(response.status, 200);
  assert.match(await response.text(), /app\.js/);
  for (const origin of ['https://foreign.invalid', 'http://127.0.0.1:4000', undefined]) {
    const result = await fetch(root + '/api/login', { method: 'POST', headers: origin ? { origin } : {} });
    assert.equal(result.status, 403);
  }
  assert.equal((await fetch(root + '/api/session', {headers: {'sec-fetch-site':'cross-site'}})).status,403);
  assert.equal(requests, 0);
});
