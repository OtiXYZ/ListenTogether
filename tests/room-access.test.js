import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { createHandler } from '../server/api.js';
import { LocalD1 } from '../server/local-db.js';
import { MemoryPresence } from '../server/memory-presence.js';

const SITE = 'https://listen.test';
const DIRECT = 'https://direct.listen.test';
const CODE = 'fixture-room-code-0123456789';
const ROTATED_CODE = 'fixture-rotated-code-0123456789';
const SHORT_CODE = 'fixtureword';
const SIGNING_KEY = 'f0'.repeat(32);
const DAY = 24 * 60 * 60 * 1000;

function fixture(t) {
  const DB = new LocalD1({ dbPath: ':memory:' });
  t.after(() => DB.close());
  const connected = new Set();
  let time = 1_800_000_000_000;
  let handle = createHandler({ now: () => time });
  const env = {
    DB, PRESENCE: new MemoryPresence(), COOKIE_PATH: '/music/', SESSION_COOKIE_NAME: 'tongpin_music_sid',
    ALLOWED_USERNAMES: '叶原',
    MUSIC_ACCOUNTS: {
      status: session => ({ accounts: { netease: { connected: connected.has(session.sidHash) } } }),
    },
  };

  async function request(path, { method = 'GET', cookie, data, host = SITE, origin = host } = {}) {
    const headers = { ...(cookie ? { Cookie: cookie } : {}), ...(data ? { Origin: origin, 'Content-Type': 'application/json' } : {}) };
    const response = await handle(new Request(host + path, { method, headers, body: data ? JSON.stringify(data) : undefined }), env);
    return { status: response.status, data: await response.json(), setCookie: response.headers.get('set-cookie') };
  }

  const unlock = (code = CODE, options = {}) => request('/api/room/access', { ...options, method: 'POST', data: { code } });
  const bind = sid => connected.add(createHash('sha256').update(sid.split('=')[1]).digest('hex'));
  const protect = (code = CODE, signingKey) => {
    env.ROOM_ENTRY_CODE = code;
    env.ROOM_ACCESS_SIGNING_KEY = signingKey;
    handle = createHandler({ now: () => time });
  };
  return { request, unlock, bind, protect, advance: ms => { time += ms; } };
}

const tokenOf = result => result.setCookie.split(';')[0];

test('room entry locks every private API, and unlock preserves an existing SID and music account', async t => {
  const f = fixture(t);
  const prior = await f.request('/api/login', { method: 'POST', data: { username: '叶原' } });
  assert.equal(prior.status, 200);
  const sid = tokenOf(prior);
  f.bind(sid);
  f.protect();

  const locked = await f.request('/api/session', { cookie: sid });
  assert.equal(locked.status, 200);
  assert.deepEqual(locked.data.whitelist, []);
  assert.equal(locked.data.user, null);
  assert.equal(locked.data.roomAccessRequired, true);
  assert.equal(locked.setCookie, null);
  for (const path of ['/api/bootstrap', '/api/room', '/api/resolve?trackId=netease:1', '/api/music-accounts']) {
    const result = await f.request(path, { cookie: sid });
    assert.equal(result.status, 401, path);
    assert.equal(result.data.error.code, 'room-access-required');
  }
  for (const path of ['/api/login', '/api/register']) {
    const result = await f.request(path, { method: 'POST', data: { username: '新朋友' } });
    assert.equal(result.status, 401, path);
    assert.equal(result.data.error.code, 'room-access-required');
  }

  const invalid = await f.unlock(ROTATED_CODE);
  assert.equal(invalid.status, 403);
  assert.equal(invalid.data.error.code, 'invalid-room-entry-code');
  assert.equal(invalid.setCookie, null);
  const crossSite = await f.unlock(CODE, { origin: 'https://other.test' });
  assert.equal(crossSite.status, 403);
  assert.equal(crossSite.data.error.code, 'origin-mismatch');

  const unlocked = await f.unlock(CODE, { cookie: sid });
  assert.equal(unlocked.status, 200);
  assert.equal(unlocked.data.unlocked, true);
  assert.match(unlocked.setCookie, /^tongpin_room_access=[0-9]+\.[a-f0-9]{64}\.[a-f0-9]{64}; Path=\/music\/; HttpOnly; SameSite=Lax; Max-Age=2592000; Secure$/);
  assert.doesNotMatch(unlocked.setCookie, /Domain|tongpin_music_sid/);
  const cookie = `${sid}; ${tokenOf(unlocked)}`;
  assert.equal((await f.request('/api/session', { cookie })).data.user.username, '叶原');
  assert.equal((await f.request('/api/music-accounts', { cookie })).data.accounts.netease.connected, true);
  assert.equal((await f.request('/api/register', { method: 'POST', cookie, data: { username: '新朋友' } })).status, 200);
});

test('room access cookie is host-bound, tamper resistant, expiring and rotated with the entry code', async t => {
  const f = fixture(t);
  f.protect();
  const cookie = tokenOf(await f.unlock());
  assert.notEqual(tokenOf(await f.unlock()), cookie, 'each admission receives a fresh nonce');
  const altered = `${cookie.slice(0, -1)}${cookie.endsWith('0') ? '1' : '0'}`;
  assert.equal((await f.request('/api/session', { cookie: altered })).data.roomAccessRequired, true);
  assert.equal((await f.request('/api/session', { cookie, host: DIRECT })).data.roomAccessRequired, true);
  const direct = tokenOf(await f.unlock(CODE, { host: DIRECT }));
  assert.equal((await f.request('/api/session', { cookie: direct, host: DIRECT })).data.roomAccessRequired, undefined);

  f.advance(30 * DAY);
  assert.equal((await f.request('/api/session', { cookie })).data.roomAccessRequired, true);
  const refreshed = tokenOf(await f.unlock());
  f.protect(SHORT_CODE);
  assert.equal((await f.unlock(SHORT_CODE)).status, 503);
  f.protect(SHORT_CODE, SIGNING_KEY);
  assert.equal((await f.request('/api/session', { cookie: refreshed })).data.roomAccessRequired, true);
  assert.equal((await f.unlock(CODE)).status, 403);
  const shortCodeCookie = tokenOf(await f.unlock(SHORT_CODE));
  assert.equal((await f.request('/api/session', { cookie: shortCodeCookie })).data.roomAccessRequired, undefined);
  f.protect(ROTATED_CODE, SIGNING_KEY);
  assert.equal((await f.request('/api/session', { cookie: shortCodeCookie })).data.roomAccessRequired, true);
  for (const invalid of ['', 'weak']) {
    f.protect(invalid);
    assert.equal((await f.request('/api/session')).status, 503);
    assert.equal((await f.unlock()).status, 503);
  }
  f.protect(CODE, '');
  assert.equal((await f.request('/api/session')).status, 503);
});
