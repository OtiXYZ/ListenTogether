import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { STARTER_TRACKS } from '../server/recommendations.js';
import { fixture } from '../scripts/qa/listening-fixture.mjs';

test('an isolated listening session serves editorial covers and queues search results without contacting a music provider', async t => {
  const localFetch = globalThis.fetch;
  const blocked = [];
  t.mock.method(globalThis, 'fetch', (input, options) => {
    const url = new URL(input?.url ?? input);
    if (url.hostname === '127.0.0.1') return localFetch(input, options);
    blocked.push(url.protocol);
    throw new Error('Unexpected non-local request from the playback fixture');
  });
  const { app, origin } = await fixture({ duration: 6, count: 2 });
  t.after(() => app.close());
  const password = randomUUID();
  const credentials = { username: '本地封面测试', password, confirmPassword: password };
  const post = path => fetch(origin + path, {
    method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(credentials),
  });
  const registration = await post('/api/register?space=solo');
  assert.equal(registration.status, 200);
  await registration.arrayBuffer();
  const login = await post('/api/login?space=solo');
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  await login.arrayBuffer();
  assert.ok(STARTER_TRACKS.length > 0);
  for (const track of STARTER_TRACKS) {
    const response = await fetch(origin + '/api/artwork?space=solo&trackId=' + encodeURIComponent(track.id),
      { headers: { cookie } });
    assert.deepEqual(blocked, []);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/webp');
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(bytes.toString('ascii', 8, 12), 'WEBP');
  }
  const search = await fetch(origin + '/api/search?platform=bilibili&q=fixture', { headers: { cookie } });
  const { tracks } = await search.json();
  const queued = await fetch(origin + '/api/room?space=solo', {
    method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'enqueue', trackId: tracks[0].id }),
  });
  assert.deepEqual(blocked, []);
  assert.equal((await queued.json()).room.current.duration, 6);
});
