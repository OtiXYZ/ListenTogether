import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { createHandler } from '../server/api.js';
import { LocalD1 } from '../server/local-db.js';
import { MemoryPresence } from '../server/memory-presence.js';

const SITE = 'https://listen.test';
const DIRECT = 'https://direct.listen.test';
const LEGACY_NAME = '叶原';
const TIME = 1_800_000_000_000;
const DAY = 24 * 60 * 60 * 1000;

function fixture(t, providers = {}) {
  const DB = new LocalD1({ dbPath: ':memory:' });
  t.after(() => DB.close());
  const connected = new Set();
  const handle = createHandler({ ...providers, now: () => TIME, requireAccountDevice: true, requireAccountPassword: false });
  const env = {
    DB, PRESENCE: new MemoryPresence(), COOKIE_PATH: '/music/', SESSION_COOKIE_NAME: 'tongpin_music_sid',
    ALLOWED_USERNAMES: LEGACY_NAME,
    ROOM_ENTRY_CODE: 'stale',
    MUSIC_ACCOUNTS: {
      cookie: () => undefined,
      clearSession: () => {},
      status: session => ({ accounts: { netease: { connected: connected.has(session.sidHash) } } }),
    },
  };

  async function request(path, { method = 'GET', cookie, data, host = SITE, origin = host } = {}) {
    const headers = new Headers();
    if (cookie) headers.set('Cookie', cookie);
    if (data) {
      headers.set('Origin', origin);
      headers.set('Content-Type', 'application/json');
    }
    const response = await handle(new Request(host + path, { method, headers, body: data ? JSON.stringify(data) : undefined }), env);
    return { status: response.status, data: await response.json(), setCookies: response.headers.getSetCookie() };
  }

  async function legacySession({ musicConnected = false } = {}) {
    const token = randomBytes(32).toString('hex');
    const hash = createHash('sha256').update(token).digest('hex');
    await DB.prepare('INSERT INTO sessions (sid_hash, username, expires_at, last_seen) VALUES (?, ?, ?, ?)')
      .bind(hash, LEGACY_NAME, TIME + DAY, TIME).run();
    if (musicConnected) connected.add(hash);
    return `tongpin_music_sid=${token}`;
  }

  const post = (path, data, cookie, options) => request(path, { ...options, method: 'POST', data, cookie });
  return { request, post, legacySession };
}

function responseCookie(result, name) {
  const header = result.setCookies.find(value => value.startsWith(`${name}=`));
  assert.ok(header, `expected ${name} cookie in the response`);
  assert.match(header, /; Path=\/music\/; HttpOnly; SameSite=Lax; Max-Age=\d+; Secure$/);
  assert.doesNotMatch(header, /; Domain=/);
  return header.split(';')[0];
}

test('old site prompt accepts any value without authorizing accounts or private APIs', async t => {
  const { request, post } = fixture(t);

  for (const host of [SITE, DIRECT]) {
    for (const scope of ['', '?space=solo']) {
      const anonymous = await request('/api/session' + scope, { host });
      assert.equal(anonymous.status, 200);
      assert.equal(anonymous.data.user, null);
      assert.deepEqual(anonymous.data.whitelist, []);
      assert.notEqual(anonymous.data.roomAccessRequired, true);
    }
    for (const code of ['x', '任意文字 ✅', 'a completely different code']) {
      const unlocked = await post('/api/room/access', { code }, undefined, { host });
      assert.equal(unlocked.status, 200);
      assert.equal(unlocked.data.unlocked, true);
      assert.deepEqual(unlocked.setCookies, []);
    }
  }
  const crossSite = await post('/api/room/access', { code: 'anything' }, undefined, { origin: 'https://other.test' });
  assert.equal(crossSite.status, 403);
  assert.equal(crossSite.data.error.code, 'origin-mismatch');
  assert.equal((await post('/api/room/access', { code: 'x'.repeat(2048) })).status, 413);

  for (const path of ['/api/bootstrap', '/api/room', '/api/resolve?trackId=netease:1', '/api/music-accounts']) {
    assert.equal((await request(path)).status, 401, path);
  }
  const login = await post('/api/login', { username: LEGACY_NAME });
  assert.equal(login.status, 403);
  assert.equal(login.data.error.code, 'account-device-required');
  assert.deepEqual(login.setCookies, []);
  assert.equal((await post('/api/register', { username: LEGACY_NAME })).data.error.code, 'username-taken');
});

test('old and new App registrations use device credentials and remain outside the legacy shared room', async t => {
  const { request, post, legacySession } = fixture(t);

  for (const [scope, username] of [['', '旧版新用户'], ['?space=solo', '新版新用户']]) {
    const created = await post('/api/register' + scope, { username });
    assert.equal(created.status, 200);
    const device = responseCookie(created, 'tongpin_client');
    assert.equal((await post('/api/login' + scope, { username })).status, 403);
    assert.equal((await post('/api/register' + scope, { username: '另一个昵称' }, device)).status, 429);

    const loggedIn = await post('/api/login' + scope, { username }, device);
    assert.equal(loggedIn.status, 200);
    const cookie = `${responseCookie(loggedIn, 'tongpin_music_sid')}; ${device}`;
    const bootstrap = await request('/api/bootstrap' + scope, { cookie });
    assert.equal(bootstrap.status, 200);
    assert.equal(bootstrap.data.user.username, username);
    assert.equal(bootstrap.data.playbackScope, 'solo');

    if (!scope) {
      const owner = await legacySession();
      const room = await post('/api/spaces', { action: 'create', name: '私密听歌', code: 'private-list' }, owner);
      assert.equal(room.status, 201);
      const privateRoom = `?space=room&roomId=${room.data.room.id}`;
      assert.equal((await request('/api/room' + privateRoom, { cookie })).status, 409);
      assert.equal((await post('/api/spaces', { action: 'join', code: 'wrong-code' }, cookie)).status, 404);
      assert.equal((await post('/api/spaces', { action: 'join', code: 'private-list' }, cookie)).status, 200);
      assert.equal((await request('/api/room', { cookie })).data.roomId, room.data.room.id);
      assert.equal((await post('/api/spaces', { action: 'leave' }, cookie)).status, 200);
    }

    const nextName = username + '改';
    assert.equal((await post('/api/profile/name' + scope, { username: nextName }, cookie)).status, 200);
    assert.equal((await post('/api/logout' + scope, {}, cookie)).status, 200);
    assert.equal((await post('/api/login' + scope, { username: nextName })).status, 403);
    assert.equal((await post('/api/login' + scope, { username: nextName }, device)).status, 200);
  }
});

test('both existing account sessions enroll their own devices without dropping music account state', async t => {
  const { request, post, legacySession } = fixture(t);
  const first = await legacySession({ musicConnected: true });
  const second = await legacySession();

  const session = await request('/api/session?space=solo', { cookie: first });
  assert.equal(session.status, 200);
  assert.equal(session.data.user.username, LEGACY_NAME);
  const firstDevice = responseCookie(session, 'tongpin_client');
  const accounts = await request('/api/music-accounts', { cookie: first });
  assert.equal(accounts.status, 200);
  assert.equal(accounts.data.accounts.netease.connected, true);

  const bootstrap = await request('/api/bootstrap', { cookie: second });
  assert.equal(bootstrap.status, 200);
  assert.equal(bootstrap.data.user.username, LEGACY_NAME);
  const secondDevice = responseCookie(bootstrap, 'tongpin_client');
  assert.notEqual(firstDevice, secondDevice);

  for (const [sid, device] of [[first, firstDevice], [second, secondDevice]]) {
    assert.equal((await post('/api/logout', {}, `${sid}; ${device}`)).status, 200);
    assert.equal((await post('/api/login', { username: LEGACY_NAME }, device)).status, 200);
  }
  assert.equal((await post('/api/login', { username: LEGACY_NAME })).data.error.code, 'account-device-required');
});

test('a registered listener can search and import in solo while retaining private room membership', async t => {
  const roomOnly = { id: 'netease:90100', platform: 'netease', sourceId: '90100', title: '房间曲目', artist: '测试', duration: 180 };
  const soloTrack = { ...roomOnly, id: 'netease:90101', sourceId: '90101', title: '独自听曲目' };
  const artworkRequested = Promise.withResolvers();
  const artworkResponse = Promise.withResolvers();
  const { request, post, legacySession } = fixture(t, {
    searchTracks: async query => ({ tracks: [query === 'room-only' ? roomOnly : soloTrack], platforms: [] }),
    resolveTrack: async () => ({ url: 'https://m10.music.126.net/test.mp3', kind: 'full', expiresAt: TIME + 60_000 }),
    fetchArtwork: () => {
      artworkRequested.resolve();
      return artworkResponse.promise;
    },
  });
  const username = '切换试听';
  const registration = await post('/api/register', { username }, undefined, { host: DIRECT });
  const device = responseCookie(registration, 'tongpin_client');
  const login = await post('/api/login', { username }, device, { host: DIRECT });
  const cookie = `${responseCookie(login, 'tongpin_music_sid')}; ${device}`;
  const own = { cookie, host: DIRECT };
  const owner = await legacySession();
  const code = 'return-to-listening';
  const created = await post('/api/spaces', { action: 'create', name: '来回切换', code }, owner);
  assert.equal(created.status, 201);
  const room = created.data.room;
  const roomScope = `?space=room&roomId=${room.id}`;
  assert.equal((await request('/api/search' + roomScope + '&q=room-only', { cookie: owner })).status, 200);
  assert.equal((await post('/api/room' + roomScope, { action: 'enqueue', trackId: roomOnly.id }, owner)).status, 200);
  assert.equal((await post('/api/spaces', { action: 'join', code }, cookie, { host: DIRECT })).status, 200);
  assert.equal((await request('/api/room', own)).data.roomId, room.id);
  assert.equal((await request('/api/resolve?trackId=' + roomOnly.id, own)).status, 200);

  const pendingRoomArtwork = request('/api/artwork?trackId=' + roomOnly.id, own);
  await artworkRequested.promise;
  const home = await request('/api/room?space=solo', own);
  artworkResponse.resolve({ bytes: Buffer.from('cover'), contentType: 'image/png' });
  assert.equal((await pendingRoomArtwork).data.error.code, 'space-active-elsewhere');
  assert.equal(home.data.playbackScope, 'solo');
  assert.equal(home.data.room.current, null);
  const search = await request('/api/search?q=personal', own);
  assert.equal(search.status, 200);
  assert.deepEqual(search.data.tracks.map(track => track.id), [soloTrack.id]);
  assert.equal((await request('/api/playlists/import', own)).status, 200);
  assert.equal((await request('/api/resolve?trackId=' + soloTrack.id, own)).status, 200);
  assert.equal((await request('/api/resolve?trackId=' + roomOnly.id, own)).status, 403);
  assert.equal((await request('/api/room' + roomScope + '&observe=1', own)).data.error.code, 'space-active-elsewhere');
  const staleControl = await post('/api/room', { action: 'pause' }, cookie, { host: DIRECT });
  assert.equal(staleControl.data.error.code, 'space-active-elsewhere');
  assert.deepEqual((await request('/api/spaces', own)).data.room, room);

  const resumed = await request('/api/room' + roomScope, own);
  assert.equal(resumed.data.roomId, room.id);
  assert.equal(resumed.data.room.current.id, roomOnly.id);
  assert.equal((await request('/api/resolve?trackId=' + roomOnly.id, own)).status, 200);
});
