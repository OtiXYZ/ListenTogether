import assert from 'node:assert/strict';
import test from 'node:test';
import { SessionCache, SESSION_CACHE_TTL } from '../server/session-cache.js';
import { createWorkerDatabase } from '../server/local-db.js';
import { createHandler } from '../server/api.js';
import { MemoryPresence } from '../server/memory-presence.js';

test('auth cache reuses metadata for 48 hours and caps validity at durable session expiry', async () => {
  let now = 1000;
  let loads = 0;
  const cache = new SessionCache({ now: () => now });
  const load = async () => { loads++; return { expires_at: Infinity }; };
  await cache.get('roster', load);
  now += SESSION_CACHE_TTL - 1;
  await cache.get('roster', load);
  assert.equal(loads, 1);
  now++;
  await cache.get('roster', load);
  assert.equal(loads, 2);
  const expires = now + 10;
  const session = async () => { loads++; return { expires_at: expires }; };
  await cache.get('session', session, { expiresAt: value => value.expires_at });
  now += 10;
  await cache.get('session', session, { expiresAt: value => value.expires_at });
  assert.equal(loads, 4);
});

test('database changes invalidate warm and in-flight auth without reviving stale sessions', async () => {
  let revision = 0;
  let release;
  let reads = 0;
  const cache = new SessionCache({ revision: () => revision });
  const pending = cache.get('session', async () => {
    reads++;
    if (reads === 1) return new Promise(resolve => { release = resolve; });
    return null;
  });
  await new Promise(resolve => setImmediate(resolve));
  revision++;
  release({ username: 'old' });
  assert.equal(await pending, null);
  assert.equal(reads, 2);
  assert.equal(cache.entries.size, 0);
  assert.equal(await cache.get('session', async () => ({ username: 'new' })).then(value => value.username), 'new');
  revision++;
  assert.equal(await cache.get('session', async () => null), null);
});

test('auth cache coalesces reads, retries errors, and bounds retained entries', async () => {
  const cache = new SessionCache({ maxEntries: 2 });
  let reads = 0;
  const load = async () => { reads++; return []; };
  await Promise.all([cache.get('a', load), cache.get('a', load)]);
  assert.equal(reads, 1);
  await assert.rejects(cache.get('failure', async () => { throw new Error('database down'); }));
  assert.deepEqual(await cache.get('failure', async () => []), []);
  await cache.get('c', load);
  assert.equal(cache.entries.size, 2);
  assert.equal(cache.entries.has('a'), false);
});

test('warm local room reads use three database calls including the external revision check', async t => {
  let now = 1_800_000_000_000;
  const DB = createWorkerDatabase({ dbPath: ':memory:' });
  await DB.ready;
  t.after(() => DB.close());
  const cache = new SessionCache({ now: () => now, revision: () => DB.authRevision });
  const env = { DB, PRESENCE: new MemoryPresence(), SESSION_CACHE: cache };
  const handle = createHandler({ now: () => now });
  const request = async (path, cookie, data) => {
    const response = await handle(new Request(`http://listen.test${path}`, {
      method: data ? 'POST' : 'GET',
      headers: { ...(cookie ? { cookie } : {}), ...(data ? { origin: 'http://listen.test', 'content-type': 'application/json' } : {}) },
      ...(data ? { body: JSON.stringify(data) } : {}),
    }), env);
    return { status: response.status, cookie: response.headers.get('set-cookie')?.split(';')[0], data: await response.json() };
  };
  const login = await request('/api/login', null, { username: '听众' });
  assert.equal(login.status, 200);
  for (let index = 0; index < 3; index++) await request('/api/room', login.cookie);
  let calls = 0;
  const call = DB.call.bind(DB);
  DB.call = (...args) => { calls++; return call(...args); };
  assert.equal((await request('/api/room', login.cookie)).status, 200);
  assert.equal(calls, 3);
  assert.equal((await request('/api/logout', login.cookie, {})).status, 200);
  assert.equal((await request('/api/room', login.cookie)).status, 401);

  const another = await request('/api/login', null, { username: '听众' });
  for (let index = 0; index < 2; index++) await request('/api/room', another.cookie);
  await DB.prepare('UPDATE sessions SET expires_at = ?').bind(now - 1).run();
  assert.equal((await request('/api/room', another.cookie)).status, 401);
  const renamed = await request('/api/login', null, { username: '听众' });
  await request('/api/room', renamed.cookie);
  const get = cache.get.bind(cache);
  const ready = Promise.withResolvers();
  const held = Promise.withResolvers();
  let paused = false;
  cache.get = async (...args) => {
    const value = await get(...args);
    if (args[0].startsWith('session:') && !paused) {
      paused = true;
      ready.resolve();
      await held.promise;
    }
    return value;
  };
  const concurrent = request('/api/session', renamed.cookie);
  await ready.promise;
  assert.equal((await request('/api/profile/name', renamed.cookie, { username: '新名字' })).status, 200);
  held.resolve();
  const concurrentSession = await concurrent;
  assert.equal(concurrentSession.status, 200);
  assert.equal(concurrentSession.data.user.username, '新名字');
  assert.deepEqual(concurrentSession.data.whitelist, ['新名字']);
  cache.get = get;
  const session = await request('/api/session', renamed.cookie);
  assert.equal(session.data.user.username, '新名字');
  assert.deepEqual(session.data.whitelist, ['新名字']);
  env.ALLOWED_USERNAMES = '其他名字';
  await DB.prepare('DELETE FROM user_accounts WHERE username = ?').bind('新名字').run();
  assert.equal((await request('/api/room', renamed.cookie)).status, 401);
  now += SESSION_CACHE_TTL;
});

test('RETURNING writes through first and all revoke a hot cached token', async t => {
  const now = 1_800_000_000_000;
  const DB = createWorkerDatabase({ dbPath: ':memory:' });
  await DB.ready;
  t.after(() => DB.close());
  const env = { DB, PRESENCE: new MemoryPresence(),
    SESSION_CACHE: new SessionCache({ now: () => now, revision: () => DB.authRevision }) };
  const handle = createHandler({ now: () => now });
  const login = async () => {
    const response = await handle(new Request('http://returning.test/api/login', { method: 'POST',
      headers: { origin: 'http://returning.test', 'content-type': 'application/json' },
      body: JSON.stringify({ username: '听众' }),
    }), env);
    assert.equal(response.status, 200);
    return response.headers.get('set-cookie').split(';')[0];
  };
  const protectedRead = cookie => handle(new Request('http://returning.test/api/playlists', { headers: { cookie } }), env);
  const writes = [
    ['first', 'DELETE FROM sessions WHERE username = ? RETURNING username', ['听众']],
    ['all', 'DELETE FROM sessions WHERE username = ? RETURNING username', ['听众']],
    ['first', 'WITH target AS (SELECT sid_hash FROM sessions WHERE username = ?) DELETE FROM sessions WHERE sid_hash IN (SELECT sid_hash FROM target) RETURNING username', ['听众']],
    ['all', 'UPDATE sessions SET expires_at = ? WHERE username = ? RETURNING username', [now - 1, '听众']],
  ];
  for (const [method, sql, parameters] of writes) {
    const cookie = await login();
    assert.equal((await protectedRead(cookie)).status, 200);
    assert.equal((await protectedRead(cookie)).status, 200);
    const revision = DB.authRevision;
    await DB.prepare('SELECT 1 AS value').first();
    assert.equal(DB.authRevision, revision, 'ordinary reads preserve the auth cache');
    const result = await DB.prepare(sql).bind(...parameters)[method]();
    assert.equal((method === 'all' ? result.results[0] : result).username, '听众');
    assert.equal((await protectedRead(cookie)).status, 401, `${method}: ${sql}`);
    assert.ok(DB.authRevision > revision);
  }
});
