import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createHandler } from '../server/api.js';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AccountVault } from '../server/account-vault.js';
import { MusicAccountService } from '../server/music-account-service.js';

class D1Statement {
  constructor(database, query, values = []) { this.database = database; this.query = query; this.values = values; }
  bind(...values) { return new D1Statement(this.database, this.query, values); }
  execute() { const result = this.database.prepare(this.query).run(...this.values); return { success: true, meta: { changes: Number(result.changes) } }; }
  async run() { return this.execute(); }
  async first(column) { const result = this.database.prepare(this.query).get(...this.values); return column ? result?.[column] ?? null : result ? { ...result } : null; }
  async all() { return { results: this.database.prepare(this.query).all(...this.values).map(row => ({ ...row })) }; }
}
class LocalD1 {
  constructor() {
    this.database = new DatabaseSync(':memory:');
    this.database.exec(`
      CREATE TABLE sessions(sid_hash TEXT PRIMARY KEY, username TEXT NOT NULL, expires_at INTEGER NOT NULL, last_seen INTEGER NOT NULL);
      CREATE TABLE user_playlists(id TEXT PRIMARY KEY, username TEXT NOT NULL, platform TEXT NOT NULL, source_id TEXT NOT NULL, name TEXT NOT NULL, data_json TEXT NOT NULL, updated_at INTEGER NOT NULL, refresh_on_open INTEGER NOT NULL DEFAULT 0, UNIQUE(username, platform, source_id));
      CREATE TABLE user_library(username TEXT PRIMARY KEY, favorites_json TEXT NOT NULL DEFAULT '[]', history_json TEXT NOT NULL DEFAULT '[]');
      CREATE TABLE user_profiles(username TEXT PRIMARY KEY, avatar_json TEXT NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE user_accounts(username TEXT PRIMARY KEY, created_at INTEGER NOT NULL, last_renamed_at INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE retired_names(username TEXT PRIMARY KEY, retired_at INTEGER NOT NULL);
    CREATE TABLE registration_throttle(client_hash TEXT PRIMARY KEY, last_registered_at INTEGER NOT NULL);
      CREATE TABLE room(id TEXT PRIMARY KEY, revision INTEGER NOT NULL, state_json TEXT NOT NULL);
    `);
  }
  prepare(query) { return new D1Statement(this.database, query); }
  async batch(statements) {
    this.database.exec('BEGIN');
    try { const results = statements.map(statement => statement.execute()); this.database.exec('COMMIT'); return results; }
    catch (error) { this.database.exec('ROLLBACK'); throw error; }
  }
}

const sampleTrack = (id, platform = 'netease') => ({ id: `${platform}:${id}`, platform, sourceId: String(id), title: `歌曲 ${id}`, artist: '测试艺术家', album: '测试专辑', duration: 120, cover: '', sourceUrl: '' });
function fixture(environment = {}, handlerOptions = {}, requestOrigin = 'https://listen.test') {
  let time = 1_800_000_000_000;
  let resolveCalls = 0;
  let importCalls = 0;
  let resolveOptions;
  const DB = new LocalD1();
  const handle = createHandler({
    now: () => time,
    importPlaylist: async input => {
      importCalls++;
      const platform = input.includes('qq') ? 'qq' : 'netease';
      return { platform, id: '123', title: `${platform} 的歌单`, cover: '', tracks: [1, 2, 3].map(id => sampleTrack(id, platform)), total: 3, partial: false, notes: [] };
    },
    resolveTrack: async (track, options) => { resolveCalls++; resolveOptions = options; return { url: `https://m10.music.126.net/example/${track.sourceId}.mp3`, kind: 'full' }; },
    ...handlerOptions,
  });
  const request = async (path, { method = 'GET', data, cookie, urlOrigin = requestOrigin, origin = urlOrigin, headers = {} } = {}) => {
    const response = await handle(new Request(`${urlOrigin}${path}`, {
      method,
      headers: { ...(method !== 'GET' ? { 'content-type': 'application/json', origin } : {}), ...(cookie ? { cookie } : {}), ...headers },
      ...(method !== 'GET' ? { body: JSON.stringify(data || {}) } : {}),
    }), { ALLOWED_USERNAMES: '柠七,叶舟,丰年听雨,奶冻', ...environment, DB });
    return { response, status: response.status, data: await response.json() };
  };
  const login = async username => {
    const result = await request('/api/login', { method: 'POST', data: { username } });
    assert.equal(result.status, 200, JSON.stringify(result.data));
    return result.response.headers.get('set-cookie').split(';')[0];
  };
  const importOwn = async (cookie, url = 'https://music.163.com/playlist?id=123') => {
    const result = await request('/api/playlists/import', { method: 'POST', cookie, data: { url } });
    assert.equal(result.status, 200, JSON.stringify(result.data));
    return result.data.playlist;
  };
  const action = (cookie, data) => request('/api/room', { method: 'POST', cookie, data });
  return { DB, request, login, importOwn, action, advance: milliseconds => { time += milliseconds; }, calls: () => ({ importCalls, resolveCalls }), resolveOptions: () => resolveOptions };
}

test('platform authorization stays server-side and is selected only for the matching source', async () => {
  const f = fixture({ NETEASE_MUSIC_COOKIE: 'MUSIC_U=net-private', QQ_MUSIC_COOKIE: 'uin=123; qqmusic_key=qq-private' });
  const cookie = await f.login('柠七');
  await f.importOwn(cookie);
  const net = await f.request('/api/resolve?trackId=netease:1', { cookie });
  assert.equal(net.status, 200);
  assert.equal(f.resolveOptions().cookie, 'MUSIC_U=net-private');
  assert.equal(f.resolveOptions().allowLossyFallback, true);
  assert.ok(f.resolveOptions().signal instanceof AbortSignal);
  await f.importOwn(cookie, 'https://y.qq.com/n/ryqq/playlist/123');
  const qq = await f.request('/api/resolve?trackId=qq:1', { cookie });
  assert.equal(qq.status, 200);
  assert.equal(f.resolveOptions().cookie, 'uin=123; qqmusic_key=qq-private');
  for (const data of [net.data, qq.data, (await f.request('/api/bootstrap', { cookie })).data, (await f.request('/api/session', { cookie })).data]) {
    assert.doesNotMatch(JSON.stringify(data), /net-private|qq-private|MUSIC_U|qqmusic_key/);
  }
});

test('imported playlists update by saved source ID and preserve their last complete copy when the source fails', async () => {
  const inputs = [];
  const f = fixture({}, { importPlaylist: async (input, options) => {
    inputs.push([input, options]);
    if (failure) throw Object.assign(new Error('Private provider error'), { name: 'ProviderError', status: 422 });
    return { platform: 'netease', id: '123', title: '公开歌单', tracks, total, partial, emptyConfirmed };
  } });
  let tracks = [sampleTrack(1), sampleTrack(2)];
  let total = 2;
  let partial = false;
  let failure = false;
  let emptyConfirmed = false;
  const cookie = await f.login('柠七');
  const guest = await f.login('叶舟');
  const playlist = await f.importOwn(cookie, 'https://163cn.tv/example');
  assert.equal(playlist.refreshOnOpen, false);
  const url = `/api/playlists/${playlist.id}`;
  const refresh = (as = cookie) => f.request(`${url}/refresh`, { method: 'POST', cookie: as });
  assert.equal((await refresh()).data.playlist.id, playlist.id);
  assert.equal(inputs.length, 1);
  assert.equal((await refresh(guest)).status, 404);
  assert.equal((await f.request(url, { method: 'PATCH', cookie: guest, data: { refreshOnOpen: true } })).status, 404);
  assert.equal((await f.request(url, { method: 'PATCH', cookie, origin: 'https://elsewhere.test', data: { refreshOnOpen: true } })).status, 403);
  assert.equal((await f.request(url, { method: 'PATCH', cookie, data: { refreshOnOpen: true } })).data.playlist.refreshOnOpen, true);
  assert.equal((await f.importOwn(cookie)).refreshOnOpen, true, 'an older client reimport preserves the preference');
  assert.equal((await f.request(`${url}/tracks`, { method: 'POST', cookie, data: { trackId: 'netease:1' } })).data.error.code, 'playlist-read-only');
  assert.equal((await f.request(`${url}/tracks`, { method: 'DELETE', cookie, data: { trackId: 'netease:1' } })).data.error.code, 'playlist-read-only');
  await f.action(cookie, { action: 'enqueue', trackId: 'netease:1' });
  tracks = [sampleTrack(3), sampleTrack(2)];
  const updated = await refresh();
  assert.equal(updated.status, 200);
  assert.equal(updated.data.playlist.id, playlist.id);
  assert.deepEqual(updated.data.playlist.tracks.map(t => t.id), ['netease:3', 'netease:2']);
  assert.equal(inputs.at(-1)[0], 'netease:123');
  assert.deepEqual(Object.keys(inputs.at(-1)[1]), ['signal']);
  assert.equal((await f.request('/api/room', { cookie })).data.room.current.id, 'netease:1', 'refresh does not change the room');
  partial = true;
  tracks = [sampleTrack(4), sampleTrack(5)];
  total = 4;
  const incomplete = await refresh();
  assert.equal(incomplete.data.refreshFailed, true);
  assert.deepEqual(incomplete.data.playlist, updated.data.playlist);
  failure = true;
  const inaccessible = await refresh();
  assert.equal(inaccessible.data.refreshFailed, true);
  assert.deepEqual(inaccessible.data.playlist, updated.data.playlist);
  assert.doesNotMatch(JSON.stringify(inaccessible.data), /Private provider error/);
  failure = false;
  partial = false;
  tracks = [];
  total = 0;
  assert.equal((await refresh()).data.refreshFailed, true, 'an unexplained empty response does not erase the saved list');
  emptyConfirmed = true;
  const empty = await refresh();
  assert.equal(empty.data.refreshFailed, undefined);
  assert.deepEqual(empty.data.playlist.tracks, []);
});

test('a refresh in flight respects disabling and deleting the imported playlist', async () => {
  let startRead;
  let finishRead;
  const f = fixture({}, { importPlaylist: async (_input, options) => {
    if (options.signal === undefined) assert.fail('Expected a request signal');
    if (startRead) await new Promise(resolve => { finishRead = resolve; startRead(); });
    return { platform: 'qq', id: '123', title: 'QQ 歌单', tracks: [sampleTrack('00abc123', 'qq')], total: 1 };
  } });
  const cookie = await f.login('柠七');
  const add = () => f.request('/api/playlists/import', { method: 'POST', cookie, data: { url: 'qq:123', refreshOnOpen: true } });
  const imported = (await add()).data.playlist;
  assert.equal(imported.refreshOnOpen, true);
  let path = `/api/playlists/${imported.id}`;
  let started = new Promise(resolve => { startRead = resolve; });
  const slow = f.request(`${path}/refresh`, { method: 'POST', cookie });
  await started;
  const disabled = await f.request(path, { method: 'PATCH', cookie, data: { refreshOnOpen: false } });
  finishRead();
  assert.deepEqual((await slow).data.playlist, disabled.data.playlist);

  startRead = null;
  await add();
  started = new Promise(resolve => { startRead = resolve; });
  const deleting = f.request(`${path}/refresh`, { method: 'POST', cookie });
  await started;
  assert.equal((await f.request(path, { method: 'DELETE', cookie })).status, 200);
  finishRead();
  assert.equal((await deleting).status, 404);
  assert.deepEqual((await f.request('/api/playlists', { cookie })).data.playlists, []);
});

test('music login API enforces CSRF and private session ownership, uses account cookies only server-side, and clears on logout', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'tongpin-account-api-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const now = () => 1_800_000_000_000;
  const vault = new AccountVault({ directory, now });
  const MUSIC_ACCOUNTS = new MusicAccountService({ vault, now, providers: { netease: {
    create: async () => ({ public: { qrUrl: 'https://music.163.com/login?codekey=public-qr', expiresAt: now() + 120_000 }, private: { key: 'server-poll-secret' } }),
    poll: async () => ({ state: 'authorized', cookie: 'MUSIC_U=member-private', profile: { nickname: '我的账号' } }),
  } } });
  const f = fixture({ MUSIC_ACCOUNTS, NETEASE_MUSIC_COOKIE: 'MUSIC_U=legacy-operator' });
  assert.equal((await f.request('/api/music-accounts')).status, 401);
  const alice = await f.login('柠七');
  await f.importOwn(alice);
  assert.equal((await f.request('/api/music-accounts/netease/login', { method: 'POST', cookie: alice, origin: 'https://evil.test' })).status, 403);
  const created = await f.request('/api/music-accounts/netease/login', { method: 'POST', cookie: alice });
  assert.equal(created.status, 200);
  assert.doesNotMatch(JSON.stringify(created.data), /server-poll-secret|MUSIC_U|private/);
  const bob = await f.login('柠七');
  assert.equal((await f.request('/api/music-accounts/netease/poll', { method: 'POST', cookie: bob, data: { flowId: created.data.flowId } })).status, 404);
  const authorized = await f.request('/api/music-accounts/netease/poll', { method: 'POST', cookie: alice, data: { flowId: created.data.flowId } });
  assert.equal(authorized.data.state, 'authorized');
  const accountStatus = await f.request('/api/music-accounts', { cookie: alice });
  assert.deepEqual(accountStatus.data.accounts.netease, { connected: true, nickname: '我的账号' });
  assert.equal((await f.request('/api/music-accounts', { cookie: bob })).data.accounts.netease.connected, false);
  await f.request('/api/resolve?trackId=netease:1', { cookie: alice });
  assert.equal(f.resolveOptions().cookie, 'MUSIC_U=member-private');
  await f.request('/api/resolve?trackId=netease:1', { cookie: bob });
  assert.equal(f.resolveOptions().cookie, undefined, 'same-name or legacy operator credentials are not inherited');
  for (const data of [authorized.data, accountStatus.data, (await f.request('/api/bootstrap', { cookie: alice })).data]) assert.doesNotMatch(JSON.stringify(data), /member-private|MUSIC_U|server-poll-secret/);
  await f.request('/api/logout', { method: 'POST', cookie: alice });
  assert.equal(Object.keys(vault.entries).length, 0);
  assert.equal((await f.request('/api/music-accounts', { cookie: alice })).status, 401);
});

test('PC QR starts with the browser header and cancelling a new scan keeps the previous authorization', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'tongpin-pc-login-api-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let time = 1_800_000_000_000;
  const now = () => time;
  const seen = [];
  const vault = new AccountVault({ directory, now });
  const MUSIC_ACCOUNTS = new MusicAccountService({ vault, now, providers: { netease: {
    requiresBrowserContext: false,
    create: async options => {
      seen.push(options.userAgent);
      return { public: { qrUrl: 'https://music.163.com/login?codekey=pc-qr' }, private: {} };
    },
    poll: async () => ({ state: 'authorized', cookie: 'MUSIC_U=existing-authorization', profile: { nickname: '我的账号' } }),
  } } });
  const f = fixture({ MUSIC_ACCOUNTS });
  const cookie = await f.login('柠七');
  const base = '/api/music-accounts/netease/';
  const headers = { 'user-agent': 'ActualBrowser/123' };
  const first = await f.request(base + 'login', { method: 'POST', cookie, headers });
  assert.equal(first.status, 200);
  const authorized = await f.request(base + 'poll', { method: 'POST', cookie, data: { flowId: first.data.flowId } });
  assert.equal(authorized.data.state, 'authorized');
  const saved = await readFile(join(directory, 'accounts.enc'), 'utf8');
  time += 3000;
  f.advance(3000);
  const second = await f.request(base + 'login', { method: 'POST', cookie, headers: { 'user-agent': 'x'.repeat(513) }, data: { userAgent: 'must-not-use-body' } });
  assert.equal(second.status, 200);
  assert.deepEqual(seen, ['ActualBrowser/123', undefined]);
  const cancelled = await f.request(base + 'cancel', { method: 'POST', cookie, data: { flowId: second.data.flowId } });
  assert.equal(cancelled.status, 200);
  assert.equal(await readFile(join(directory, 'accounts.enc'), 'utf8'), saved);
  assert.equal((await f.request('/api/music-accounts', { cookie })).data.accounts.netease.connected, true);
});

test('music login forwards only bounded browser proofs and the actual request user-agent', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'tongpin-browser-login-api-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const now = () => 1_800_000_000_000;
  const calls = [];
  const MUSIC_ACCOUNTS = new MusicAccountService({ vault: new AccountVault({ directory, now }), now, providers: { netease: {
    requiresBrowserContext: true,
    create: async options => { calls.push(options.loginContext); return { public: { qrUrl: 'https://music.163.com/st/platform/scanlogin?codekey=public-qr', expiresAt: now() + 120_000 }, private: { key: 'provider-private-key' } }; },
    poll: async (state, options) => { calls.push(options.loginContext); return { state: 'verification_required', captchaId: 'b'.repeat(32) }; },
  } } });
  const f = fixture({ MUSIC_ACCOUNTS });
  const cookie = await f.login('柠七');
  const endpoint = '/api/music-accounts/netease/';
  assert.equal((await f.request(endpoint + 'login', { method: 'POST', cookie })).status, 422);
  const created = await f.request(endpoint + 'login', { method: 'POST', cookie, headers: { 'user-agent': 'Real Browser/2.0' }, data: { ydDeviceToken: 'real-device-proof', userAgent: 'fake-body-UA', cookie: 'must-not-forward', key: 'must-not-forward' } });
  assert.equal(created.status, 200);
  assert.deepEqual(calls[0], { ydDeviceToken: 'real-device-proof', userAgent: 'Real Browser/2.0' });
  const poll = await f.request(endpoint + 'poll', { method: 'POST', cookie, headers: { 'user-agent': 'Real Browser/2.0' }, data: { flowId: created.data.flowId, ydDeviceToken: 'fresh-device-proof' } });
  assert.equal(poll.data.state, 'verification_required');
  assert.equal(poll.data.captchaId, 'b'.repeat(32));
  const submitted = await f.request(endpoint + 'poll', { method: 'POST', cookie, data: { flowId: created.data.flowId, ydDeviceToken: 'new-device-proof', secureCaptcha: 'human-verification-proof' } });
  assert.equal(submitted.status, 200);
  assert.equal(calls[2].secureCaptcha, 'human-verification-proof');
  assert.doesNotMatch(JSON.stringify(submitted.data), /human-verification-proof|device-proof|provider-private-key|must-not-forward/);
  assert.equal((await f.request(endpoint + 'poll', { method: 'POST', cookie, data: { flowId: created.data.flowId, ydDeviceToken: 'new-device-proof', secureCaptcha: 'a'.repeat(2049) } })).status, 400);
});

test('an unconfigured installation offers a neutral default identity and honors an explicit whitelist', async () => {
  const defaults = fixture({ ALLOWED_USERNAMES: '' });
  assert.deepEqual((await defaults.request('/api/session')).data.whitelist, ['听众']);
  const cookie = await defaults.login('听众');
  assert.equal((await defaults.request('/api/bootstrap', { cookie })).data.user.username, '听众');
  assert.equal((await defaults.request('/api/login', { method: 'POST', data: { username: '柠七' } })).status, 403);

  const configured = fixture({ ALLOWED_USERNAMES: '甲,乙' });
  assert.deepEqual((await configured.request('/api/session')).data.whitelist, ['甲', '乙']);
  assert.equal((await configured.request('/api/login', { method: 'POST', data: { username: '听众' } })).status, 403);
});

test('username whitelist, secure opaque sessions, and server-side authorization', async () => {
  const f = fixture();
  assert.equal((await f.request('/api/bootstrap')).status, 401);
  const session = await f.request('/api/session');
  assert.equal(session.data.user, null);
  assert.deepEqual(session.data.whitelist, ['柠七', '叶舟', '丰年听雨', '奶冻']);
  for (const username of ['音乐漫游者', '阿澈', '小岛', '晚风', 'Momo']) {
    const removed = await f.request('/api/login', { method: 'POST', data: { username } });
    assert.equal(removed.status, 403, `removed default identity ${username} must not log in`);
    assert.equal(removed.data.error.code, 'not-whitelisted');
  }
  assert.equal((await f.request('/api/login', { method: 'POST', data: { username: '陌生人' } })).status, 403);
  const cookie = await f.login('柠七');
  assert.match(cookie, /^tongpin_sid=[a-f0-9]{64}$/);
  assert.equal((await f.request('/api/session', { cookie })).data.user.username, '柠七');
  const raw = f.DB.database.prepare('SELECT sid_hash FROM sessions').get();
  assert.notEqual(raw.sid_hash, cookie.split('=')[1], 'database stores a hash, not the bearer cookie');
  assert.equal((await f.request('/api/room', { cookie: 'tongpin_sid=bad' })).status, 401);
  const logout = await f.request('/api/logout', { method: 'POST', cookie });
  assert.equal(logout.status, 200);
  assert.match(logout.response.headers.get('set-cookie'), /HttpOnly; SameSite=Lax; Max-Age=0; Secure/);
  assert.equal((await f.request('/api/room', { cookie })).status, 401);
});

test('all four default identities can enter and a whitelist change revokes only removed sessions', async t => {
  const names = ['柠七', '叶舟', '丰年听雨', '奶冻'];
  const environment = { ALLOWED_USERNAMES: ['阿澈', ...names].join(',') };
  const f = fixture(environment);
  t.after(() => f.DB.database.close());
  const oldCookie = await f.login('阿澈');
  await f.importOwn(oldCookie);
  const retained = [];
  for (const username of names) retained.push([username, await f.login(username)]);
  assert.equal((await f.request('/api/bootstrap', { cookie: oldCookie })).status, 200);
  environment.ALLOWED_USERNAMES = names.join(',');
  assert.deepEqual((await f.request('/api/session')).data.whitelist, names);
  assert.equal((await f.request('/api/bootstrap', { cookie: oldCookie })).status, 401);
  assert.equal((await f.request('/api/session', { cookie: oldCookie })).data.user, null);
  assert.equal((await f.request('/api/login', { method: 'POST', data: { username: '阿澈' } })).status, 403);
  for (const [username, cookie] of retained) {
    const bootstrap = await f.request('/api/bootstrap', { cookie });
    assert.equal(bootstrap.status, 200, `retained identity ${username} stays signed in`);
    assert.equal(bootstrap.data.user.username, username);
    assert.deepEqual(bootstrap.data.room.members.map(member => member.name).sort(), [...names].sort());
  }
  assert.equal(f.DB.database.prepare('SELECT COUNT(*) AS count FROM sessions WHERE username = ?').get('阿澈').count, 0);
  assert.equal(f.DB.database.prepare('SELECT COUNT(*) AS count FROM user_playlists WHERE username = ?').get('阿澈').count, 1, 'removing access preserves the old identity\'s saved library');
});

test('mutations require same-origin JSON, reject invalid bodies and foreign origin', async () => {
  const f = fixture();
  const cookie = await f.login('柠七');
  assert.equal((await f.request('/api/room', { method: 'POST', cookie, origin: 'https://evil.test', data: { action: 'pause' } })).status, 403);
  assert.equal((await f.request('/api/room', { method: 'POST', cookie, headers: { 'content-type': 'text/plain' }, data: { action: 'pause' } })).status, 415);
  assert.equal((await f.request('/api/room', { method: 'POST', cookie, data: { action: 'rename', name: 'a'.repeat(13_000) } })).status, 413);
  assert.equal((await f.action(cookie, { action: 'rename', name: ' ' })).status, 400);
});

test('imported playlists, favorites, and history are isolated by signed-in username', async () => {
  const f = fixture();
  const alice = await f.login('柠七');
  const bob = await f.login('叶舟');
  const playlist = await f.importOwn(alice);
  assert.equal(playlist.tracks.length, 3);
  assert.equal((await f.request('/api/playlists', { cookie: bob })).data.playlists.length, 0);
  assert.equal((await f.request('/api/playlists/' + playlist.id, { method: 'DELETE', cookie: bob })).status, 404);
  assert.equal((await f.action(bob, { action: 'enqueue', trackId: 'netease:1' })).status, 403);
  const favorite = await f.request('/api/favorites', { method: 'POST', cookie: alice, data: { trackId: 'netease:1' } });
  assert.equal(favorite.data.favorites.length, 1);
  const otherBootstrap = await f.request('/api/bootstrap', { cookie: bob });
  assert.deepEqual(otherBootstrap.data.favorites, []);
  assert.deepEqual(otherBootstrap.data.history, []);
  const history = await f.request('/api/history', { method: 'POST', cookie: alice, data: { trackId: 'netease:2' } });
  assert.equal(history.data.history[0].id, 'netease:2');
  const again = await f.importOwn(alice);
  assert.equal(again.id, playlist.id, 'reimport updates rather than duplicating');
  assert.equal((await f.request('/api/playlists', { cookie: alice })).data.playlists.length, 1);
});

test('single shared room deduplicates usernames, uses strict majority, and rejects duplicate votes', async () => {
  const f = fixture();
  const alice = await f.login('柠七');
  const bob = await f.login('叶舟');
  await f.login('柠七');
  await f.importOwn(alice);
  const first = await f.action(alice, { action: 'enqueue', trackId: 'netease:1' });
  assert.equal(first.data.room.current.id, 'netease:1');
  assert.equal(first.data.room.playing, false);
  assert.equal(first.data.room.members.length, 2, 'two sessions of a username count once');
  assert.equal(first.data.room.threshold, 2);
  assert.equal((await f.action(alice, { action: 'enqueue', trackId: 'netease:1' })).status, 409);
  await f.action(alice, { action: 'enqueue', trackId: 'netease:2' });
  const vote = await f.action(alice, { action: 'vote' });
  assert.equal(vote.data.room.votes.length, 1);
  assert.equal(vote.data.skipped, false);
  assert.equal((await f.action(alice, { action: 'vote' })).data.error.code, 'already-voted');
  const passed = await f.action(bob, { action: 'vote' });
  assert.equal(passed.data.skipped, true);
  assert.equal(passed.data.room.current.id, 'netease:2');
  assert.deepEqual(passed.data.room.votes, []);
  const completion = { revision: passed.data.room.revision, fromTrackId: 'netease:1', toTrackId: 'netease:2', threshold: 2 };
  assert.deepEqual(passed.data.room.lastVoteSkip, completion);
  assert.deepEqual((await f.request('/api/room', { cookie: alice })).data.room.lastVoteSkip, completion);
  const recorded = await f.request('/api/history', { method: 'POST', cookie: bob, data: { trackId: 'netease:1' } });
  assert.equal(recorded.status, 200, 'room recent allows listener to record an advanced track');
});

test('concurrent enqueues survive optimistic revision conflicts', async () => {
  const f = fixture();
  const alice = await f.login('柠七');
  await f.importOwn(alice);
  await f.action(alice, { action: 'enqueue', trackId: 'netease:1' });
  const results = await Promise.all([2, 3].map(id => f.action(alice, { action: 'enqueue', trackId: `netease:${id}` })));
  results.forEach(result => assert.equal(result.status, 200, JSON.stringify(result.data)));
  const room = (await f.request('/api/room', { cookie: alice })).data.room;
  assert.deepEqual(room.queue.map(track => track.id).sort(), ['netease:2', 'netease:3']);
  assert.equal(room.revision, 3);
});

test('playback uses server-clock position, rejects stale/early ended events, and pauses at final end', async () => {
  const f = fixture();
  const alice = await f.login('柠七');
  await f.importOwn(alice);
  await f.action(alice, { action: 'enqueue', trackId: 'netease:1' });
  let room = (await f.action(alice, { action: 'play' })).data.room;
  assert.equal((await f.action(alice, { action: 'ended', currentId: 'netease:1', revision: room.revision })).data.error.code, 'not-ended');
  f.advance(10_000);
  room = (await f.action(alice, { action: 'pause' })).data.room;
  assert.equal(room.position, 10);
  assert.equal(room.playing, false);
  room = (await f.action(alice, { action: 'seek', position: 119 })).data.room;
  room = (await f.action(alice, { action: 'play' })).data.room;
  f.advance(2_000);
  assert.equal((await f.action(alice, { action: 'ended', currentId: 'netease:1', revision: room.revision - 1 })).data.error.code, 'stale-playback');
  const end = await f.action(alice, { action: 'ended', currentId: 'netease:1', revision: room.revision });
  assert.equal(end.status, 200);
  assert.equal(end.data.room.position, 120);
  assert.equal(end.data.room.playing, false);
});

test('offline presence expires, votes are pruned, and lowered majority can advance', async () => {
  const f = fixture();
  const alice = await f.login('柠七');
  const bob = await f.login('叶舟');
  await f.importOwn(alice);
  await f.action(alice, { action: 'enqueue', trackId: 'netease:1' });
  await f.action(alice, { action: 'enqueue', trackId: 'netease:2' });
  await f.action(alice, { action: 'vote' });
  f.advance(31_000);
  const room = (await f.request('/api/room', { cookie: alice })).data.room;
  assert.equal(room.members.length, 1);
  assert.equal(room.threshold, 1);
  assert.equal(room.current.id, 'netease:2');
  assert.deepEqual(room.votes, []);
  assert.deepEqual(room.lastVoteSkip, { revision: room.revision, fromTrackId: 'netease:1', toTrackId: 'netease:2', threshold: 1 });
  assert.equal((await f.request('/api/session', { cookie: bob })).data.user.username, '叶舟', 'offline identity remains a valid session');
});

test('resolver only accepts imported or shared tracks and never transfers audio', async () => {
  const f = fixture();
  const alice = await f.login('柠七');
  const bob = await f.login('叶舟');
  await f.importOwn(alice);
  assert.equal((await f.request('/api/resolve?trackId=netease%3A1', { cookie: bob })).status, 403);
  assert.equal(f.calls().resolveCalls, 0);
  await f.action(alice, { action: 'enqueue', trackId: 'netease:1' });
  const result = await f.request('/api/resolve?trackId=netease%3A1', { cookie: bob });
  assert.equal(result.status, 200);
  assert.equal(result.response.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.match(result.data.url, /^https:\/\/m10\.music\.126\.net\//);
  assert.equal(result.data.kind, 'full');
  assert.equal(f.calls().resolveCalls, 1);
});

test('resolve validates the canonical quality and isolates cached resources by session and target', async () => {
  let calls = 0;
  const f = fixture({}, { resolveTrack: async (track, options) => {
    calls++;
    return { url: `https://m10.music.126.net/${track.sourceId}.flac`, kind: 'full', requestedQuality: options.quality, fallbackReason: null, expiresAt: 1_800_000_120_000 };
  } });
  const alice = await f.login('柠七'), bob = await f.login('叶舟');
  await f.importOwn(alice); await f.action(alice, { action: 'enqueue', trackId: 'netease:1' });
  for (const query of ['quality=unknown', 'quality=', 'quality=auto&quality=standard']) assert.equal((await f.request(`/api/resolve?trackId=netease:1&${query}`, { cookie: alice })).status, 400);
  assert.equal(calls, 0);
  for (const quality of ['auto', 'standard', 'high', 'lossless', 'hires']) {
    const result = await f.request(`/api/resolve?trackId=netease:1&quality=${quality}`, { cookie: alice });
    assert.equal(result.status, 200); assert.equal(result.data.requestedQuality, quality);
    await f.request(`/api/resolve?trackId=netease:1&quality=${quality}`, { cookie: alice });
  }
  assert.equal(calls, 5);
  await f.request('/api/resolve?trackId=netease:1', { cookie: bob }); assert.equal(calls, 6);
});

test('resolve cache follows actual authorization changes and only authorized polling invalidates', async () => {
  let cookie = 'MUSIC_U=fixture-one', state = 'waiting', calls = 0;
  const MUSIC_ACCOUNTS = { cookie: () => cookie, poll: () => ({ state }), disconnect: () => { cookie = undefined; return { ok: true }; } };
  const f = fixture({ MUSIC_ACCOUNTS }, { resolveTrack: async (track, options) => {
    calls++; return { url: 'https://m10.music.126.net/fixture.flac', kind: 'full', requestedQuality: options.quality, expiresAt: 1_800_000_120_000 };
  } });
  const owner = await f.login('柠七'); await f.importOwn(owner);
  const resolve = () => f.request('/api/resolve?trackId=netease:1', { cookie: owner });
  await resolve(); await resolve(); assert.equal(calls, 1);
  const poll = () => f.request('/api/music-accounts/netease/poll', { method: 'POST', cookie: owner, data: { flowId: '12345678-1234-1234-1234-123456789012' } });
  await poll(); await resolve(); assert.equal(calls, 1);
  state = 'scanned'; await poll(); await resolve(); assert.equal(calls, 1);
  state = 'authorized'; await poll(); await resolve(); assert.equal(calls, 2);
  cookie = 'MUSIC_U=fixture-two'; await resolve(); assert.equal(calls, 3);
  await f.request('/api/music-accounts/netease', { method: 'DELETE', cookie: owner });
  await resolve(); assert.equal(calls, 4);
  cookie = 'MUSIC_U=fixture-one'; await resolve(); assert.equal(calls, 5, 'disconnect removes even a previously used identical credential cache');
});

test('disconnect rejects an inflight authorized resolve instead of returning a stale signed resource', async () => {
  let credential = 'MUSIC_U=fixture', release, entered;
  const started = new Promise(resolve => { entered = resolve; });
  const pending = new Promise(resolve => { release = resolve; });
  const MUSIC_ACCOUNTS = { cookie: () => credential, disconnect: () => { credential = undefined; return { ok: true }; } };
  const f = fixture({ MUSIC_ACCOUNTS }, { resolveTrack: async () => {
    entered(); await pending; return { url: 'https://m10.music.126.net/fixture.flac', kind: 'full', expiresAt: 1_800_000_120_000 };
  } });
  const owner = await f.login('柠七'); await f.importOwn(owner);
  const resolving = f.request('/api/resolve?trackId=netease:1', { cookie: owner }); await started;
  assert.equal((await f.request('/api/music-accounts/netease', { method: 'DELETE', cookie: owner })).status, 200);
  const result = await resolving; release();
  assert.equal(result.status, 409); assert.equal(result.data.error.code, 'RESOLVE_AUTH_CHANGED');
  assert.equal(result.data.url, undefined);
});

test('a deleted server session cannot receive an inflight resource with static platform configuration', async () => {
  let release, entered;
  const pending = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  const f = fixture({ NETEASE_MUSIC_COOKIE: 'MUSIC_U=fixture' }, { resolveTrack: async () => {
    entered();
    await pending; return { url: 'https://m10.music.126.net/fixture.flac', kind: 'full', expiresAt: 1_800_000_120_000 };
  } });
  const owner = await f.login('柠七'); await f.importOwn(owner);
  const resolving = f.request('/api/resolve?trackId=netease:1', { cookie: owner }); await started;
  await f.DB.prepare('DELETE FROM sessions').run(); release();
  const result = await resolving;
  assert.equal(result.status, 401); assert.equal(result.data.url, undefined);
});

test('encrypted browser login stays bound to same-origin current session and cannot replay', async t => {
 const {generateKeyPairSync,randomBytes,publicEncrypt,createCipheriv,constants}=await import('node:crypto');
 const {NetEaseBrowserBridge}=await import('../server/netease-browser-bridge.js');
 const dir=await mkdtemp(join(tmpdir(),'lt-bridge-api-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const now=()=>1_800_000_000_000;const keys=generateKeyPairSync('rsa',{modulusLength:2048});const vault=new AccountVault({directory:dir,now});let verified=0;
 const canonicalOrigin = 'https://otisuki.xyz';
 const directOrigin = 'https://music-direct.otisuki.xyz';
 const bridge=new NetEaseBrowserBridge({privateKey:keys.privateKey,now,directOrigin,verifyCookie:async cookie=>{verified++;assert.equal(cookie,'MUSIC_U=browser-member-test');return {nickname:'Official member'};}});
 const accounts=new MusicAccountService({vault,now,browserBridge:bridge});t.after(()=>accounts.close());const f=fixture({MUSIC_ACCOUNTS:accounts},{},canonicalOrigin);const start='/api/music-accounts/netease/browser-bridge/start',complete='/api/music-accounts/netease/browser-bridge/complete';
 const encrypt=(ticket,origin=canonicalOrigin)=>{const key=randomBytes(32),iv=randomBytes(12);const c=createCipheriv('aes-256-gcm',key,iv);c.setAAD(Buffer.from(JSON.stringify({version:1,origin,path:'/music/',platform:'netease',flowId:ticket.flowId})));const data=Buffer.concat([c.update(JSON.stringify({flowId:ticket.flowId,nonce:ticket.nonce,cookieValue:'browser-member-test'}),'utf8'),c.final(),c.getAuthTag()]);return {version:1,keyId:ticket.keyId,wrappedKey:publicEncrypt({key:keys.publicKey,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'},key).toString('base64'),iv:iv.toString('base64'),ciphertext:data.toString('base64')};};
 assert.equal((await f.request(start,{method:'POST'})).status,401);const alice=await f.login('柠七');const bob=await f.login('柠七');await f.importOwn(alice);
 assert.equal((await f.request(start,{method:'POST',cookie:alice,origin:'https://evil.test'})).status,403);
 const ticket=(await f.request(start,{method:'POST',cookie:alice})).data;assert.equal(ticket.extensionId,bridge.extensionId);const payload={flowId:ticket.flowId,envelope:encrypt(ticket)};
 assert.notEqual((await f.request(complete,{method:'POST',cookie:bob,data:payload})).status,200);assert.equal(verified,0);
 assert.equal((await f.request(complete,{method:'POST',cookie:alice,origin:'https://evil.test',data:payload})).status,403);assert.equal(verified,0);
 assert.equal((await f.request(complete,{method:'POST',cookie:alice,urlOrigin:directOrigin,data:payload})).status,400);assert.equal(verified,0);
 const result=await f.request(complete,{method:'POST',cookie:alice,data:payload});assert.equal(result.status,200,JSON.stringify(result.data));assert.equal(result.data.state,'authorized');assert.doesNotMatch(JSON.stringify(result.data),/MUSIC_U|browser-member-test|ciphertext|nonce/);assert.equal(verified,1);
 assert.equal((await f.request('/api/music-accounts',{cookie:alice})).data.accounts.netease.connected,true);assert.equal((await f.request('/api/music-accounts',{cookie:bob})).data.accounts.netease.connected,false);
 await f.request('/api/resolve?trackId=netease:1',{cookie:alice});assert.equal(f.resolveOptions().cookie,'MUSIC_U=browser-member-test');
 assert.notEqual((await f.request(complete,{method:'POST',cookie:alice,data:payload})).status,200);assert.equal(verified,1);
 const directTicket = (await f.request(start, { method: 'POST', cookie: bob, urlOrigin: directOrigin })).data;
 const directResult = await f.request(complete, { method: 'POST', cookie: bob, urlOrigin: directOrigin,
   data: { flowId: directTicket.flowId, envelope: encrypt(directTicket, directOrigin) } });
 assert.equal(directResult.status, 200, JSON.stringify(directResult.data));
 assert.equal(directResult.data.state, 'authorized');
 assert.equal(verified, 2);
});

test('logout while encrypted browser credential is verified prevents a late vault write', async t=>{
 const {NetEaseBrowserBridge}=await import('../server/netease-browser-bridge.js');const {generateKeyPairSync,randomBytes,createCipheriv,publicEncrypt}=await import('node:crypto');
 const d=await mkdtemp(join(tmpdir(),'lt-bridge-logout-'));t.after(()=>rm(d,{recursive:true,force:true}));const now=()=>1_800_000_000_000;const keys=generateKeyPairSync('rsa',{modulusLength:2048});let finish,started;const ready=new Promise(r=>{started=r;});
 const vault=new AccountVault({directory:d,now});const bridge=new NetEaseBrowserBridge({privateKey:keys.privateKey,now,verifyCookie:async()=>{started();return new Promise(r=>{finish=r;});}});const accounts=new MusicAccountService({vault,browserBridge:bridge,now});t.after(()=>accounts.close());const f=fixture({MUSIC_ACCOUNTS:accounts},{},'https://otisuki.xyz');const alice=await f.login('柠七');
 const p=(await f.request('/api/music-accounts/netease/browser-bridge/start',{method:'POST',cookie:alice})).data;const key=randomBytes(32),iv=randomBytes(12),c=createCipheriv('aes-256-gcm',key,iv);c.setAAD(Buffer.from(JSON.stringify({version:1,origin:'https://otisuki.xyz',path:'/music/',platform:'netease',flowId:p.flowId})));const ct=Buffer.concat([c.update(JSON.stringify({flowId:p.flowId,nonce:p.nonce,cookieValue:'private-fake-cookie'})),c.final(),c.getAuthTag()]);
 const op=f.request('/api/music-accounts/netease/browser-bridge/complete',{method:'POST',cookie:alice,data:{flowId:p.flowId,envelope:{version:1,keyId:p.keyId,wrappedKey:publicEncrypt({key:keys.publicKey,oaepHash:'sha256'},key).toString('base64'),iv:iv.toString('base64'),ciphertext:ct.toString('base64')}}});
 await ready;await f.request('/api/logout',{method:'POST',cookie:alice});finish({nickname:'Late'});assert.notEqual((await op).status,200);assert.equal(Object.keys(vault.entries).length,0);
});
