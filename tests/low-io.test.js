import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHandler } from '../server/api.js';
import { createWorkerDatabase } from '../server/local-db.js';
import { MemoryPresence } from '../server/memory-presence.js';

const identities = ['柠檬', '叶原', '丰川祥子', '奶龙'];

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'tongpin-io-'));
  const DB = createWorkerDatabase({ dbPath: join(directory, 'state.sqlite') });
  t.after(async () => { await DB.close(); await rm(directory, { recursive: true, force: true }); });
  await DB.ready;
  let now = 1_800_000_000_000;
  const env = { DB, ALLOWED_USERNAMES: identities.join(','), PRESENCE: new MemoryPresence() };
  const handle = createHandler({ now: () => now, importPlaylist: async () => ({ platform: 'netease', id: '1', title: 'test', tracks: [1, 2].map(id => ({ platform: 'netease', sourceId: String(id), title: `test ${id}`, duration: 180 })) }) });
  const request = async (path, cookie, data) => {
    const response = await handle(new Request(`http://room.test${path}`, {
      method: data ? 'POST' : 'GET',
      headers: { ...(cookie ? { cookie } : {}), ...(data ? { origin: 'http://room.test', 'content-type': 'application/json' } : {}) },
      ...(data ? { body: JSON.stringify(data) } : {}),
    }), env);
    return { status: response.status, cookie: response.headers.get('set-cookie')?.split(';')[0], ...await response.json() };
  };
  const login = async username => { const result = await request('/api/login', null, { username }); assert.equal(result.status, 200); return result.cookie; };
  const changes = () => DB.prepare('SELECT total_changes() AS count').first('count');
  return { DB, env, request, login, changes, advance: ms => { now += ms; } };
}

test('four listeners can read and heartbeat for two simulated minutes without writing SQLite', async t => {
  const f = await fixture(t);
  const cookies = await Promise.all(identities.map(f.login));
  for (const cookie of cookies) assert.equal((await f.request('/api/bootstrap', cookie)).status, 200);
  const before = await f.changes();
  const persistedPresence = (await f.DB.prepare('SELECT last_seen FROM sessions ORDER BY sid_hash').all()).results;
  for (let tick = 0; tick < 120; tick++) {
    f.advance(1000);
    const rooms = await Promise.all(cookies.map(cookie => f.request('/api/room', cookie)));
    assert.ok(rooms.every(result => result.status === 200 && result.room.members.length === 4));
    if (tick % 15 === 0) for (const cookie of cookies) assert.equal((await f.request('/api/session', cookie)).status, 200);
  }
  assert.equal(await f.changes(), before, 'online presence and room reads have no durable row changes');
  assert.deepEqual((await f.DB.prepare('SELECT last_seen FROM sessions ORDER BY sid_hash').all()).results, persistedPresence);
});

test('room snapshots load live sessions and avatars together with four database calls', async t => {
  const f = await fixture(t);
  const alice = await f.login(identities[0]);
  await f.login(identities[0]);
  await f.login(identities[1]);
  const avatar = { text: 'A', color: '#123456' };
  await f.DB.prepare('INSERT INTO user_profiles (username, avatar_json, updated_at) VALUES (?, ?, ?)')
    .bind(identities[0], JSON.stringify(avatar), 1_800_000_000_000).run();
  await f.request('/api/bootstrap', alice);
  let calls = 0;
  let avatarCopies = 0;
  const call = f.DB.call.bind(f.DB);
  f.DB.call = async (...args) => {
    calls++;
    const result = await call(...args);
    avatarCopies += (result?.results || []).filter(row => row.avatar_json === JSON.stringify(avatar)).length;
    return result;
  };
  const result = await f.request('/api/room', alice);
  assert.equal(result.status, 200);
  assert.equal(calls, 4);
  assert.equal(avatarCopies, 1, 'multiple devices transfer their shared avatar only once');
  assert.equal(result.room.members.length, 2);
  assert.deepEqual(result.room.members.find(member => member.id === identities[0]).avatar, avatar);
  assert.equal(result.room.members.find(member => member.id === identities[1]).avatar, null);
});

test('offline unexpired sessions do not transfer avatar data in room snapshots', async t => {
  const f = await fixture(t);
  const cookies = await Promise.all(identities.map(f.login));
  const avatar = JSON.stringify({ image: `data:image/jpeg;base64,${Buffer.alloc(15_000, 1).toString('base64')}` });
  await f.DB.batch(identities.map(name => f.DB.prepare('INSERT INTO user_profiles (username, avatar_json, updated_at) VALUES (?, ?, ?)')
    .bind(name, avatar, 1_800_000_000_000)));
  f.advance(31_000);
  await f.request('/api/room', cookies[0]);
  let transferred = 0;
  const call = f.DB.call.bind(f.DB);
  f.DB.call = async (...args) => {
    const result = await call(...args);
    transferred += (result?.results || []).filter(row => row.avatar_json === avatar).length;
    return result;
  };
  const result = await f.request('/api/room', cookies[0]);
  assert.deepEqual(result.room.members.map(member => member.id), [identities[0]]);
  assert.equal(transferred, 1);
  assert.equal(await f.DB.prepare('SELECT COUNT(*) AS count FROM sessions').first('count'), 4);
  f.env.PRESENCE.activeSessionIds = undefined;
  transferred = 0;
  const fallback = await f.request('/api/room', cookies[0]);
  assert.deepEqual(fallback.room.members.map(member => member.id), [identities[0]]);
  assert.equal(transferred, 1, 'other presence adapters filter online users before loading profiles');
});

test('a delayed heartbeat cannot overwrite newer in-memory presence', () => {
  const presence = new MemoryPresence();
  const listener = { sidHash: 'fixture', username: identities[0], expiresAt: 360_000 };
  presence.touch(listener, 1000);
  presence.touch(listener, 179_000);
  presence.touch(listener, 2000);
  assert.equal(presence.isOnline(listener.sidHash, 180_000), true);
  assert.equal(presence.visit(listener.sidHash).time, 179_000);
});

test('memory presence expires, deduplicates devices, and forgets only the logged-out session', async t => {
  const f = await fixture(t);
  const a = await f.login(identities[0]);
  const secondDevice = await f.login(identities[0]);
  const b = await f.login(identities[1]);
  await f.request('/api/playlists/import', a, { url: 'netease:1' });
  await f.request('/api/room', a, { action: 'enqueue', trackId: 'netease:1' });
  await f.request('/api/room', a, { action: 'enqueue', trackId: 'netease:2' });
  const voted = await f.request('/api/room', a, { action: 'vote' });
  assert.equal(voted.room.members.length, 2);
  assert.equal(voted.room.current.id, 'netease:1');
  assert.equal((await f.request('/api/logout', secondDevice, {})).status, 200);
  assert.equal((await f.request('/api/room', b)).room.members.length, 2);
  assert.equal((await f.request('/api/room', secondDevice)).status, 401);
  f.advance(31_000);
  const remaining = await f.request('/api/room', a);
  assert.deepEqual(remaining.room.members.map(member => member.id), [identities[0]]);
  assert.equal(remaining.room.current.id, 'netease:2', 'expired listeners lower the majority exactly as before');
  assert.equal((await f.request('/api/session', b)).status, 200, 'offline presence does not revoke a durable login');
});

test('a new online visit records one room join without a durable write', async t => {
  const f = await fixture(t);
  const cookie = await f.login(identities[0]);
  const first = (await f.request('/api/bootstrap', cookie)).room;
  const writes = await f.changes();
  f.advance(15_000);
  assert.deepEqual((await f.request('/api/room', cookie)).room.activities, first.activities);
  f.advance(31_000);
  const returned = (await f.request('/api/room', cookie)).room;
  assert.equal(returned.revision, first.revision);
  assert.deepEqual(returned.activities, [
    { ...first.activities[0], time: first.activities[0].time + 46_000 },
    first.activities[0],
  ]);
  assert.equal(await f.changes(), writes);
});

test('the recent room feed and its saved requests keep only the latest twenty entries', async t => {
  const f = await fixture(t);
  const cookie = await f.login(identities[0]);
  await f.request('/api/playlists/import', cookie, { url: 'netease:1' });
  const action = (action, trackId) => f.request('/api/room', cookie, { action, trackId });
  assert.equal((await action('enqueue', 'netease:1')).status, 200);
  for (let request = 0; request < 21; request++) {
    f.advance(1);
    assert.equal((await action('enqueue', 'netease:2')).status, 200);
    assert.equal((await action('remove', 'netease:2')).status, 200);
  }
  const recent = (await f.request('/api/room', cookie)).room.activities;
  assert.equal(recent.length, 20);
  assert.ok(recent.every(entry => entry.type === 'request' && entry.trackTitle === 'test 2'));
  assert.equal(recent[0].time - recent.at(-1).time, 19);
  const savedRoom = await f.DB.prepare('SELECT state_json FROM room WHERE id = ?').bind('shared').first('state_json');
  assert.deepEqual(JSON.parse(savedRoom).activities, recent);
});

test('persisted expiry and whitelist changes revoke a session even if it is present in memory', async t => {
  const f = await fixture(t);
  const a = await f.login(identities[0]);
  assert.equal(f.env.PRESENCE.members(1_800_000_000_000).length, 1);
  await f.DB.prepare('UPDATE sessions SET expires_at = ?').bind(1).run();
  assert.equal((await f.request('/api/room', a)).status, 401);
  assert.equal(f.env.PRESENCE.members(1_800_000_000_000).length, 0);
  const b = await f.login(identities[1]);
  f.env.ALLOWED_USERNAMES = identities[0];
  assert.equal((await f.request('/api/room', b)).status, 401);
});

test('recording the same history twice writes once while favorites still toggle durably', async t => {
  const f = await fixture(t);
  const a = await f.login(identities[0]);
  await f.request('/api/playlists/import', a, { url: 'netease:1' });
  await f.request('/api/history', a, { trackId: 'netease:1' });
  const before = await f.changes();
  assert.equal((await f.request('/api/history', a, { trackId: 'netease:1' })).status, 200);
  assert.equal(await f.changes(), before);
  assert.equal((await f.request('/api/favorites', a, { trackId: 'netease:1' })).favorites.length, 1);
  assert.equal((await f.request('/api/favorites', a, { trackId: 'netease:1' })).favorites.length, 0);
  assert.equal(await f.changes(), before + 2);
});

test('worker transactions roll back on error and retain WAL FULL durability', async t => {
  const f = await fixture(t);
  assert.equal(await f.DB.prepare('PRAGMA synchronous').first('synchronous'), 2);
  assert.equal(await f.DB.prepare('PRAGMA journal_mode').first('journal_mode'), 'wal');
  await f.DB.exec('CREATE TABLE check_atomic(id INTEGER PRIMARY KEY)');
  await assert.rejects(f.DB.batch([f.DB.prepare('INSERT INTO check_atomic VALUES (1)'), f.DB.prepare('INSERT INTO check_atomic VALUES (1)')]));
  assert.equal(await f.DB.prepare('SELECT COUNT(*) AS count FROM check_atomic').first('count'), 0);
  await f.DB.prepare('INSERT INTO check_atomic VALUES (?)').bind(2).run();
  assert.equal(await f.DB.prepare('SELECT id FROM check_atomic').first('id'), 2, 'a failed operation does not terminate the worker');
});

test('twelve listeners stay synchronized and seven concurrent votes advance exactly once', async t => {
  const f = await fixture(t);
  const names = Array.from({ length: 12 }, (_, i) => `听众${String(i + 1).padStart(2, '0')}`);
  f.env.ALLOWED_USERNAMES = names.join(',');
  const cookies = await Promise.all(names.map(f.login));
  await f.request('/api/playlists/import', cookies[0], { url: 'netease:1' });
  await f.request('/api/room', cookies[0], { action: 'enqueue', trackId: 'netease:1' });
  await f.request('/api/room', cookies[0], { action: 'enqueue', trackId: 'netease:2' });
  const before = (await f.request('/api/room', cookies[0])).room;
  assert.equal(before.members.length, 12);
  assert.equal(before.threshold, 7);
  const results = await Promise.all(cookies.slice(0, 7).map(cookie => f.request('/api/room', cookie, { action: 'vote', currentId: 'netease:1' })));
  assert.ok(results.every(result => result.status === 200), JSON.stringify(results));
  const rooms = await Promise.all(cookies.map(cookie => f.request('/api/room', cookie)));
  assert.ok(rooms.every(result => result.room.current.id === 'netease:2' && result.room.revision === before.revision + 7));
  assert.ok(rooms.every(result => result.room.members.length === 12 && result.room.votes.length === 0));
  const writes = await f.changes();
  f.advance(16_000);
  await Promise.all(cookies.map(cookie => f.request('/api/room', cookie)));
  assert.equal(await f.changes(), writes, 'twelve idle listeners produce no presence writes');
});

test('a database write waiting on a lock leaves the main event loop free', async t => {
  const f = await fixture(t);
  await f.DB.exec('CREATE TABLE check_lock(id INTEGER PRIMARY KEY)');
  const locker = new DatabaseSync(f.DB.path);
  locker.exec('BEGIN IMMEDIATE');
  let settled = false;
  const pending = f.DB.prepare('INSERT INTO check_lock VALUES (1)').run().then(() => { settled = true; });
  try {
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(settled, false, 'SQLite is still waiting while main-thread timers run');
  } finally { locker.exec('ROLLBACK'); locker.close(); }
  await pending;
});
