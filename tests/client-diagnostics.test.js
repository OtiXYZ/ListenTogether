import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClientDiagnostics } from '../server/client-diagnostics.js';
import { createDiagnosticLog } from '../server/diagnostic-log.js';

const time = 1_800_000_000_000;
const session = { username: '听众', sidHash: 'a'.repeat(64), expiresAt: time + 30 * 86_400_000 };
const payload = () => ({
  clientId: randomUUID(), batchId: randomUUID(), client: { surface: 'web' },
  events: [{ id: 0, time, type: 'media-playing', data: { currentTime: 42, paused: false, trackId: 'qq:abc-123' } }],
});

test('diagnostics strip unknown and sensitive fields at every level', async () => {
  const handler = createClientDiagnostics({ now: () => time });
  const batch = payload();
  Object.assign(batch, { cookie: 'secret', authorization: 'Bearer secret' });
  Object.assign(batch.client, { privateKey: 'secret' });
  Object.assign(batch.events[0], { message: 'secret' });
  Object.assign(batch.events[0].data, {
    token: 'secret', cookie: 'secret', url: 'https://cdn.example/a?vkey=secret', nested: { privateKey: 'secret' },
    sourceHost: 'cdn.example.com', status: 200, shared: true, code: 'AUDIO_TIMELINE_MISMATCH', action: 'retry',
    duration: 28, expectedDuration: 40,
  });
  let stored;
  const result = await handler(batch, { session, sink: { write: async entry => { stored = entry; } } });
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { accepted: 1 });
  assert.equal(stored.receivedAt, time);
  assert.equal(stored.user, '听众');
  assert.equal(stored.sessionTag, 'a'.repeat(16));
  assert.equal(stored.client.surface, 'web');
  assert.equal(stored.events[0].data.sourceHost, 'cdn.example.com');
  assert.equal(stored.events[0].data.expectedDuration, 40);
  assert.equal(JSON.stringify(stored).includes('secret'), false);
  assert.equal(JSON.stringify(stored).includes(session.sidHash), false);
  assert.deepEqual(Object.keys(stored), ['receivedAt', 'user', 'sessionTag', 'clientId', 'batchId', 'client', 'events']);
});

test('diagnostics validate schema, field formats, event count and UTF-8 byte budget', async () => {
  const handler = createClientDiagnostics({ now: () => time });
  const sink = { write: () => assert.fail('invalid input must not write') };
  const invalid = [
    batch => { batch.clientId = 'bad'; },
    batch => { batch.batchId = null; },
    batch => { batch.client.surface = 'ios'; },
    batch => { batch.events = []; },
    batch => { batch.events = Array.from({ length: 65 }, () => batch.events[0]); },
    batch => { batch.events[0].id = -1; },
    batch => { batch.events[0].time = 1.5; },
    batch => { batch.events[0].type = 'arbitrary-message'; },
    batch => { batch.events[0].data = []; },
    batch => { batch.events[0].data.currentTime = Infinity; },
    batch => { batch.events[0].data.paused = 'false'; },
    batch => { batch.events[0].data.trackId = 'qq:abc?token=secret'; },
    batch => { batch.events[0].data.code = 'Bearer secret'; },
    batch => { batch.events[0].data.action = 'x'.repeat(65); },
    batch => { batch.events[0].data.sourceHost = 'https://cdn.example/a?token=secret'; },
    batch => { batch.events[0].data.sourceHost = 'user@cdn.example'; },
    batch => { batch.events[0].data.sourceHost = 'cdn.example:443'; },
    batch => { batch.extra = '文'.repeat(12_000); },
  ];
  for (const change of invalid) {
    const batch = payload(); change(batch);
    assert.equal((await handler(batch, { session, sink })).status, 400);
  }
});

test('diagnostics coalesce concurrent writes, deduplicate successful retries and retry failed writes', async () => {
  const handler = createClientDiagnostics({ now: () => time });
  const batch = payload();
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  let writes = 0;
  const sink = { write: async () => { writes++; await pending; throw new Error('disk private path'); } };
  const first = handler(batch, { session, sink });
  const second = handler(batch, { session, sink });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(writes, 1);
  release();
  assert.deepEqual(await (await first).json(), { error: 'diagnostics_unavailable' });
  assert.equal((await second).status, 503);
  const workingSink = { write: async () => { writes++; } };
  assert.equal((await handler(batch, { session, sink: workingSink })).status, 200);
  assert.deepEqual(await (await handler(batch, { session, sink: workingSink })).json(), { accepted: 1, duplicate: true });
  assert.equal(writes, 2);
  const otherSession = { ...session, sidHash: 'b'.repeat(64) };
  await handler(batch, { session: otherSession, sink: workingSink });
  assert.equal(writes, 3);
});

test('diagnostics enforce session and global quotas without charging successful duplicates', async () => {
  let clock = time;
  const handler = createClientDiagnostics({ now: () => clock });
  const sink = { write: async () => {} };
  const first = payload();
  for (let i = 0; i < 6; i++) assert.equal((await handler(i ? payload() : first, { session, sink })).status, 200);
  assert.deepEqual(await (await handler(first, { session, sink })).json(), { accepted: 1, duplicate: true });
  const limited = await handler(payload(), { session, sink });
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('Retry-After'), '60');
  clock += 60_000;
  assert.equal((await handler(payload(), { session, sink })).status, 200);
  const global = createClientDiagnostics({ now: () => time });
  for (let i = 0; i < 600; i++) {
    assert.equal((await global(payload(), { session: { ...session, sidHash: `session-${Math.floor(i / 6)}` }, sink })).status, 200);
  }
  assert.equal((await global(payload(), { session: { ...session, sidHash: 'new-session' }, sink })).status, 429);
});

test('diagnostics expire dedupe records after 24h and report unavailable sinks', async () => {
  let clock = time;
  const handler = createClientDiagnostics({ now: () => clock });
  const batch = payload();
  assert.equal((await handler(batch, { session })).status, 503);
  let writes = 0;
  const sink = { write: async () => { writes++; } };
  await handler(batch, { session, sink });
  clock += 86_400_000;
  assert.deepEqual(await (await handler(batch, { session, sink })).json(), { accepted: 1 });
  assert.equal(writes, 2);
});

test('diagnostics retry a real full-file failure and persist only one sanitized batch', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'tongpin-client-diagnostics-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const handler = createClientDiagnostics({ now: () => time });
  const batch = payload();
  batch.events[0].data.url = 'https://cdn.example/song?token=private-secret';
  batch.events[0].data.cookie = 'private-secret';
  batch.token = 'private-secret';
  let calls = 0;
  const full = createDiagnosticLog({ directory, now: () => time, maxFileBytes: 1 });
  const fullSink = { write: entry => { calls++; return full.write(entry); } };
  const failed = await Promise.all([
    handler(batch, { session, sink: fullSink }), handler(batch, { session, sink: fullSink }),
  ]);
  assert.deepEqual(failed.map(result => result.status), [503, 503]);
  assert.equal(calls, 1);
  await full.close();
  const working = createDiagnosticLog({ directory, now: () => time });
  const retried = await Promise.all([
    handler(batch, { session, sink: working }), handler(batch, { session, sink: working }),
  ]);
  assert.deepEqual(await Promise.all(retried.map(result => result.json())), [{ accepted: 1 }, { accepted: 1, duplicate: true }]);
  await working.close();
  const day = new Date(time).toISOString().slice(0, 10);
  const stored = await readFile(join(directory, `playback-diagnostics-${day}.jsonl`), 'utf8');
  assert.equal(stored.trim().split('\n').length, 1);
  assert.equal(stored.includes('private-secret'), false);
  assert.equal(JSON.parse(stored).events.length, 1);
});
