import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalD1 } from '../server/local-db.js';
import { createHandler } from '../server/api.js';
import { normalizeListeningReport, readAccountListening, recordAccountListening, pruneAccountListening } from '../server/listening-stats.js';
import { AccountListeningTime } from '../public/listening-stats.js';

const TIME = 1_800_000_000_000;
class Storage {
  map = new Map();
  get length() { return this.map.size; }
  key(index) { return [...this.map.keys()][index] ?? null; }
  getItem(key) { return this.map.get(key) ?? null; }
  setItem(key, value) { this.map.set(key, value); }
  removeItem(key) { this.map.delete(key); }
}
function fixture(t) {
  const DB = new LocalD1({ dbPath: ':memory:' });
  t.after(() => DB.close());
  let time = TIME;
  const handler = createHandler({ now: () => time });
  const env = { DB, ALLOWED_USERNAMES: '时长甲,时长乙' };
  async function request(path, cookie, data, origin = 'https://listen.test') {
    const response = await handler(new Request('https://listen.test' + path, {
      method: data ? 'POST' : 'GET', headers: { ...(cookie ? { Cookie: cookie } : {}),
        ...(data ? { 'Content-Type': 'application/json', Origin: origin } : {}) },
      ...(data ? { body: JSON.stringify(data) } : {}),
    }), env);
    return { status: response.status, data: await response.json(), cookie: response.headers.getSetCookie().map(s => s.split(';')[0]).join('; ') };
  }
  const login = async (username = '时长甲') => (await request('/api/login', null, { username })).cookie;
  return { DB, request, login, advance: ms => { time += ms; } };
}

test('account listening merges overlapping devices, retries, old totals and session-independent reads', async t => {
  const f = fixture(t), a = await f.login(), b = await f.login(), other = await f.login('时长乙');
  const post = (cookie, legacySeconds, intervals) => f.request('/api/listening-stats', cookie, { username: '时长甲', legacySeconds, intervals });
  assert.equal((await f.request('/api/listening-stats', a)).data.totalSeconds, 0);
  const first = [TIME - 15000, TIME - 5000], second = [TIME - 10000, TIME];
  assert.equal((await post(a, 3600, [first])).data.totalSeconds, 3610);
  assert.equal((await post(b, 1800, [second])).data.totalSeconds, 3615);
  assert.equal((await post(a, 3600, [first])).data.totalSeconds, 3615);
  assert.equal((await f.request('/api/listening-stats?space=solo', b)).data.totalSeconds, 3615);
  assert.equal((await f.request('/api/listening-stats?username=时长甲', other)).data.totalSeconds, 0);
  assert.equal((await f.request('/api/listening-stats', other, { username: '时长甲', intervals: [] })).status, 409);
  assert.equal((await f.request('/api/listening-stats')).status, 401);
  assert.equal((await f.request('/api/listening-stats', a, { username: '时长甲', intervals: [] }, 'https://foreign.test')).status, 403);
});

test('listening report rejects malformed, future and excessive time and preserves totals on rename', async t => {
  const f = fixture(t), cookie = await f.login();
  for (const intervals of [[[TIME, TIME + 6000]], [[TIME - 1, TIME - 2]], [[0, TIME]], [[TIME - 1.1, TIME]], [[TIME - 1, TIME], null]]) {
    const result = await f.request('/api/listening-stats', cookie, { username: '时长甲', intervals });
    assert.equal(result.status, 400);
  }
  await f.request('/api/listening-stats', cookie, { username: '时长甲', legacySeconds: 90, intervals: [[TIME - 2000, TIME]] });
  const renamed = await f.request('/api/profile/name', cookie, { username: '云端时长' });
  assert.equal(renamed.status, 200);
  assert.equal((await f.request('/api/listening-stats', cookie)).data.totalSeconds, 92);
  assert.equal((await f.request('/api/listening-stats', cookie, { username: '时长甲', intervals: [] })).status, 409);
  assert.equal((await readAccountListening(f.DB, '时长甲')).totalSeconds, 0);
});

test('concurrent independent SQLite connections do not lose coverage, and archival cannot double count a replay', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'tongpin-account-listening-'));
  const path = join(directory, 'room.sqlite');
  const a = new LocalD1({ dbPath: path }), b = new LocalD1({ dbPath: path });
  t.after(async () => { a.close(); b.close(); await rm(directory, { recursive: true, force: true }); });
  await Promise.all(Array.from({ length: 12 }, (_, index) => recordAccountListening(index % 2 ? a : b, '甲',
    normalizeListeningReport({ intervals: [[TIME - 20000 + index * 1000, TIME - 5000 + index * 400]], legacySeconds: 10 }, TIME))));
  assert.equal((await readAccountListening(a, '甲')).totalSeconds, 29.4);
  const later = TIME + 31 * 86_400_000;
  await recordAccountListening(a, '甲', normalizeListeningReport({ intervals: [], legacySeconds: 10 }, later));
  assert.equal((await a.prepare('SELECT COUNT(*) AS count FROM account_listening_minutes').first()).count, 0);
  await recordAccountListening(b, '甲', normalizeListeningReport({ intervals: [[TIME - 20000, TIME - 1000]], legacySeconds: 10 }, later));
  assert.equal((await readAccountListening(a, '甲')).totalSeconds, 29.4);
});

test('client retries an acknowledged-but-lost response after reopening without importing its own new time twice', async t => {
  const f = fixture(t), storage = new Storage();
  let time = TIME, drop = false;
  const request = async (_path, options) => {
    const result = options?.body
      ? await recordAccountListening(f.DB, options.body.username, normalizeListeningReport(options.body, time))
      : await readAccountListening(f.DB, '甲');
    if (drop) { drop = false; throw new Error('Response lost after commit'); }
    return result;
  };
  const client = new AccountListeningTime({ storage, request, now: () => time, clock: () => time });
  client.setUser('甲', 10); await client.sync({ force: true });
  for (let index = 0; index < 5; index++) { time += 1000; client.record(1); }
  drop = true; await client.sync({ force: true });
  assert.equal(client.totalSeconds, 15);
  const reopened = new AccountListeningTime({ storage, request, now: () => time, clock: () => time });
  reopened.setUser('甲', 15); await reopened.sync({ force: true });
  assert.equal(reopened.totalSeconds, 15);
  assert.equal((await readAccountListening(f.DB, '甲')).totalSeconds, 15);
});

test('client batches survive unavailable storage and late replies cannot change a different account', async () => {
  let time = TIME, resolve;
  const responses = [];
  const client = new AccountListeningTime({ storage: null, now: () => time, clock: () => time,
    request: (_path, options) => new Promise(done => { responses.push(options); resolve = done; }) });
  client.setUser('甲', 10);
  const pending = client.sync({ force: true });
  await Promise.resolve();
  client.setUser('乙', 20);
  resolve({ username: '甲', totalSeconds: 999 }); await pending;
  assert.equal(client.totalSeconds, 20);
  time += 1000; client.record(1); client.persist();
  client.rename('乙的新名字');
  assert.equal(client.totalSeconds, 21);
  const changed = client.sync({ force: true, keepalive: true });
  await Promise.resolve();
  assert.equal(responses.at(-1).body.username, '乙的新名字');
  assert.equal(responses.at(-1).keepalive, true);
  resolve({ username: '乙的新名字', totalSeconds: 21 }); await changed;
  assert.equal(client.totalSeconds, 21);
});

test('LAN WebViews without randomUUID still persist and synchronize listening batches', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  const fill = globalThis.crypto.getRandomValues.bind(globalThis.crypto);
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: { getRandomValues: fill } });
  try {
    let time = TIME;
    const client = new AccountListeningTime({ storage: new Storage(), now: () => time, clock: () => time,
      request: async () => ({ username: '甲', totalSeconds: 5 }) });
    client.setUser('甲');
    for (let i = 0; i < 5; i++) { time += 1000; client.record(1); }
    assert.equal(client.totalSeconds, 5);
    await client.sync({ force: true });
    assert.equal(client.totalSeconds, 5);
  } finally { Object.defineProperty(globalThis, 'crypto', descriptor); }
});

test('a page leaving skips reading listening stats but still uploads queued playback', async () => {
  const requests = [];
  const client = new AccountListeningTime({ storage: new Storage(), now: () => TIME,
    request: async (_path, options) => {
      requests.push(options);
      return { username: '甲', totalSeconds: options.method === 'POST' && options.body.intervals.length ? 1 : 0 };
    },
  });
  client.setUser('甲');
  await client.sync({ force: true });
  await client.sync({ force: true, keepalive: true });
  assert.equal(requests.length, 1);

  await client.sync({ force: true });
  assert.equal(requests[1].method, undefined);

  client.record(1);
  await client.sync({ force: true, keepalive: true });
  assert.equal(requests[2].method, 'POST');
  assert.equal(requests[2].keepalive, true);
  assert.equal(client.totalSeconds, 1);
});

test('idle account intervals are compacted without a new playback report and sparse reports commit once', async t => {
  const f = fixture(t);
  await recordAccountListening(f.DB, '甲', normalizeListeningReport({ intervals: [] }, TIME));
  let commits = 0;
  const original = f.DB.batch.bind(f.DB);
  f.DB.batch = rows => { commits++; return original(rows); };
  const intervals = Array.from({ length: 64 }, (_, index) => [TIME - (index + 1) * 60000, TIME - (index + 1) * 60000 + 1000]);
  await recordAccountListening(f.DB, '甲', normalizeListeningReport({ intervals }, TIME));
  assert.equal(commits, 1);
  assert.equal((await readAccountListening(f.DB, '甲')).totalSeconds, 64);
  await pruneAccountListening(f.DB, TIME + 31 * 86_400_000);
  assert.equal((await f.DB.prepare('SELECT COUNT(*) AS count FROM account_listening_minutes').first()).count, 0);
  assert.equal((await readAccountListening(f.DB, '甲')).totalSeconds, 64);
});

test('a long background playback observation drains in bounded immutable batches', async () => {
  let time = TIME;
  const requests = [];
  let total = 0;
  const client = new AccountListeningTime({ storage: new Storage(), now: () => time, clock: () => time,
    request: async (_path, options) => {
      const body = options.body; requests.push(body);
      const amount = body.intervals.reduce((sum, [start, end]) => sum + end - start, 0) / 1000;
      assert.ok(amount <= 300); total += amount;
      return { username: '甲', totalSeconds: total };
    } });
  client.setUser('甲'); await client.sync({ force: true });
  time += 700_000; client.record(700);
  assert.equal(client.totalSeconds, 700);
  for (let count = 0; count < 3; count++) await client.sync({ force: true });
  assert.equal(total, 700);
  assert.equal(client.totalSeconds, 700);
  assert.equal(requests.length, 4);
});

test('a stalled statistics transport times out without stopping collection and can synchronize later', async () => {
  let time = TIME, stalled = true;
  const client = new AccountListeningTime({ storage: new Storage(), now: () => time, clock: () => time, requestTimeout: 3,
    request: async () => stalled ? new Promise(() => {}) : { username: '甲', totalSeconds: 5 } });
  client.setUser('甲');
  for (let i = 0; i < 5; i++) { time += 1000; client.record(1); }
  await client.sync({ force: true });
  assert.equal(client.pending, null);
  assert.equal(client.totalSeconds, 5);
  stalled = false; await client.sync({ force: true });
  assert.equal(client.totalSeconds, 5);
});
