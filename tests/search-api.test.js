import assert from 'node:assert/strict';
import test from 'node:test';
import { createHandler } from '../server/api.js';
import { LocalD1 } from '../server/local-db.js';
const track = (id, platform = 'netease') => ({ id: `${platform}:${id}`, sourceId: String(id), platform, title: `搜索歌曲${id}`, artist: '艺术家', album: '专辑', duration: 120, cover: '', sourceUrl: 'https://untrusted.invalid/', requestedBy: '不得继承' });
const result = (tracks = [track('901')]) => ({ tracks, platforms: [{ platform: 'netease', state: 'ok', total: 12 }], query: 'unused', platform: 'all' });
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };

function fixture(t, search = async () => result()) {
  let now = 1_800_000_000_000;
  const DB = new LocalD1({ dbPath: ':memory:' });
  const sqlite = DB.database;
  t.after(() => DB.close());
  const calls = [];
  const callWaiters = [];
  const env = { DB, ALLOWED_USERNAMES: '柠七,叶舟' };
  const makeHandler = () => createHandler({ now: () => now, searchTracks: async (...args) => { calls.push(args); for (const waiter of callWaiters) if (calls.length >= waiter.count) waiter.resolve(); return search(...args); }, resolveTrack: async t => ({ kind: 'full', url: `https://m10.music.126.net/${t.sourceId}.mp3` }) });
  let handle = makeHandler();
  const request = async (path, { cookie, method = 'GET', data, signal } = {}) => {
    const response = await handle(new Request(`https://listen.test${path}`, { method, signal,
      headers: { ...(cookie ? { cookie } : {}), ...(method === 'GET' ? {} : { 'content-type': 'application/json', origin: 'https://listen.test' }) },
      ...(method === 'GET' ? {} : { body: JSON.stringify(data || {}) }),
    }), env);
    return { status: response.status, data: await response.json(), response };
  };
  const login = async (username = '柠七') => {
    const r = await request('/api/login', { method: 'POST', data: { username } });
    assert.equal(r.status, 200); return r.response.headers.get('set-cookie').split(';')[0];
  };
  const add = (cookie, id, extra) => request('/api/room', { cookie, method: 'POST', data: { action: 'enqueue', trackId: id, ...extra } });
  const persistent = () => JSON.stringify(['room', 'user_library', 'user_playlists'].map(name => sqlite.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all()));
  return { request, login, add, calls, env, sqlite, persistent, waitCalls: count => calls.length >= count ? Promise.resolve() : new Promise(resolve => callWaiters.push({ count, resolve })), advance: delta => { now += delta; }, restart: () => { handle = makeHandler(); } };
}

test('search passes only bounded numeric release years and track positions', async t => {
  const f = fixture(t, async () => result([
    {...track('101'),releaseYear:2024,trackNumber:7},
    {...track('102'),releaseYear:'2025',trackNumber:-1},
  ]));
  const cookie = await f.login();
  const { data } = await f.request('/api/search?q=test', { cookie });
  assert.deepEqual(data.tracks.map(t => [t.releaseYear,t.trackNumber]), [[2024,7],[undefined,undefined]]);
});

test('retired sources cannot issue tokens, run platform searches or enter mixed results', async t => {
  const f = fixture(t, async () => result([track('42', 'apple'), track('901')]));
  const cookie = await f.login();
  assert.equal((await f.request('/api/apple-music/token', { cookie })).status, 404);
  assert.equal((await f.request('/api/search?q=test&platform=apple', { cookie })).status, 400);
  assert.equal(f.calls.length, 0);
  const { data } = await f.request('/api/search?q=test', { cookie });
  assert.deepEqual(data.tracks.map(row => row.id), ['netease:901']);
});

test('song search is authenticated, validates bounded unambiguous parameters, and never forwards cookies', async t => {
  const f = fixture(t);
  assert.equal((await f.request('/api/search?q=test')).status, 401);
  const cookie = await f.login();
  for (const qs of ['q=', `q=${'字'.repeat(81)}`, 'q=a%00b', 'q=a&q=b', 'q=a&platform=playlist', 'q=a&platform=qq&platform=all', 'q=a&limit=0', 'q=a&limit=31', 'q=a&limit=2.5']) assert.equal((await f.request(`/api/search?${qs}`, { cookie })).status, 400, qs);
  assert.equal(f.calls.length, 0);
  const r = await f.request('/api/search?q=%20%E6%AD%8C%20&platform=netease&limit=2', { cookie });
  assert.equal(r.status, 200);
  assert.equal(r.data.query, '歌');
  assert.equal(r.data.platform, 'netease');
  assert.deepEqual(Object.keys(f.calls[0][1]).sort(), ['limit', 'platform', 'signal']);
  assert.equal(f.calls[0][1].limit, 2);
  assert.ok(f.calls[0][1].signal instanceof AbortSignal);
});

test('search alone never queues, imports, favorites or records history and sanitizes platform failure metadata', async t => {
  const f = fixture(t, async () => ({ ...result(), platforms: [{ platform: 'netease', state: 'ok', total: 12 }, { platform: 'qq', state: 'error', total: null, message: 'Cookie=private-error' }] }));
  const cookie = await f.login();
  await f.request('/api/bootstrap', { cookie });
  const before = f.persistent();
  const r = await f.request('/api/search?q=歌', { cookie });
  assert.equal(r.status, 200);
  assert.equal(f.persistent(), before);
  assert.equal(r.data.tracks[0].sourceUrl, 'https://music.163.com/#/song?id=901');
  assert.equal(r.data.tracks[0].requestedBy, undefined);
  assert.equal(r.data.searchExpiresAt - r.data.serverTime, 600_000);
  assert.equal(r.data.platforms[1].state, 'error');
  assert.doesNotMatch(JSON.stringify(r.data), /private-error|untrusted/);
});

test('a custom playlist persists mixed search results across concurrent edits and server restart', async t => {
  const first = track('901');
  const second = track('004abc', 'qq');
  const f = fixture(t, async () => ({ ...result([first, second]),
    platforms: ['netease', 'qq'].map(platform => ({ platform, state: 'ok', total: 1 })),
  }));
  const owner = await f.login();
  const guest = await f.login('叶舟');
  const sameName = await f.login();
  const create = (cookie, data) => f.request('/api/playlists', { method: 'POST', cookie, data });
  const requestId = '0'.repeat(32);
  assert.equal((await create(undefined, { name: '夜晚', requestId })).status, 401);
  assert.equal((await create(owner, { name: '  ' })).status, 400);
  assert.equal((await create(owner, { name: '坏\n名字' })).status, 400);
  assert.equal((await create(owner, { name: '歌'.repeat(41) })).status, 400);
  await f.request('/api/bootstrap', { cookie: owner });
  const before = f.sqlite.prepare('SELECT revision, state_json FROM room').get();
  const created = await create(owner, { name: '  夜晚  ', requestId });
  assert.equal(created.status, 201);
  const { id } = created.data.playlist;
  assert.equal(created.data.playlist.platform, 'custom');
  assert.equal(created.data.playlist.name, '夜晚');
  assert.deepEqual(created.data.playlist.tracks, []);
  assert.equal((await create(owner, { name: '夜晚', requestId })).data.playlist.id, id);
  assert.equal((await create(owner, { name: '另一个名字', requestId })).status, 409);
  const endpoint = `/api/playlists/${id}/tracks`;
  const edit = (cookie, trackId, method = 'POST') => f.request(endpoint, { method, cookie, data: { trackId, title: '前端伪造' } });
  await f.request('/api/search?q=歌', { cookie: owner });
  assert.equal((await edit(guest, first.id)).status, 404);
  assert.equal((await edit(guest, first.id, 'DELETE')).status, 404);
  assert.equal((await edit(sameName, first.id)).status, 403);
  const edited = await Promise.all([edit(owner, first.id), edit(owner, second.id), edit(owner, first.id)]);
  assert.deepEqual(edited.map(response => response.status), [200, 200, 200]);
  f.advance(601_000);
  f.restart();
  const saved = (await f.request('/api/playlists', { cookie: owner })).data.playlists[0];
  assert.deepEqual(new Set(saved.tracks.map(item => item.id)), new Set([first.id, second.id]));
  assert.equal(saved.total, 2);
  assert.equal(saved.tracks.find(item => item.id === first.id).title, first.title);
  assert.equal(saved.tracks.find(item => item.id === first.id).requestedBy, undefined);
  assert.equal((await edit(owner, first.id)).data.playlist.updatedAt, saved.updatedAt, 'retry after restart does not write a duplicate');
  assert.deepEqual(f.sqlite.prepare('SELECT revision, state_json FROM room').get(), before);
  assert.deepEqual((await f.request('/api/playlists', { cookie: guest })).data.playlists, []);
  assert.equal((await f.add(owner, second.id)).status, 200, 'saved search result is usable after the search cache expired');
  const removed = await edit(owner, first.id, 'DELETE');
  assert.deepEqual(removed.data.playlist.tracks.map(item => item.id), [second.id]);
  assert.equal((await edit(owner, first.id, 'DELETE')).data.playlist.updatedAt, removed.data.playlist.updatedAt);
  assert.equal((await f.request(`/api/playlists/${id}`, { method: 'DELETE', cookie: owner, data: {} })).status, 200);
  assert.equal((await edit(owner, second.id)).status, 404);
});

test('only the searching room session can admit a result; queue persists canonical metadata across handler restart', async t => {
  const f = fixture(t, async () => result([{ ...track('901'), vip: true }]));
  const alice = await f.login();
  const sameName = await f.login();
  await f.request('/api/search?q=歌', { cookie: alice });
  assert.equal((await f.add(sameName, 'netease:901')).status, 403, 'same username cannot inherit another browser search');
  const r = await f.add(alice, 'netease:901', { track: { ...track('901'), title: '浏览器伪造', vip: false }, vip: false, title: '浏览器伪造' });
  assert.equal(r.status, 200);
  assert.equal(r.data.room.current.title, '搜索歌曲901');
  assert.equal(r.data.room.current.vip, true);
  assert.equal(r.data.room.current.requestedBy, '柠七');
  assert.equal(r.data.room.playing, false);
  f.restart();
  assert.equal((await f.request('/api/room', { cookie: sameName })).data.room.current.vip, true);
  const shared = await f.request('/api/resolve?trackId=netease:901', { cookie: sameName });
  assert.equal(shared.status, 200, 'explicitly admitted room metadata survives cache loss and is shared');
});

test('temporary result expiry requests a new search while explicitly saved favorites remain usable', async t => {
  const f = fixture(t, async () => result([track('901'), track('902')]));
  const cookie = await f.login();
  await f.request('/api/search?q=歌', { cookie });
  const saved = await f.request('/api/favorites', { method: 'POST', cookie, data: { trackId: 'netease:901' } });
  assert.equal(saved.status, 200);
  f.advance(600_001);
  const expired = await f.add(cookie, 'netease:902');
  assert.equal(expired.status, 403);
  assert.match(expired.data.error.message, /重新搜索/);
  assert.equal((await f.add(cookie, 'netease:901')).status, 200);
});

test('logout cancels pending search, clears its directory and cannot repopulate a replacement session', async t => {
  const pending = deferred();
  const f = fixture(t, () => pending.promise);
  const cookie = await f.login();
  const operation = f.request('/api/search?q=歌', { cookie });
  await f.waitCalls(1);
  assert.equal(f.calls.length, 1);
  assert.equal((await f.request('/api/logout', { method: 'POST', cookie })).status, 200);
  assert.equal(f.calls[0][1].signal.aborted, true);
  pending.resolve(result());
  assert.equal((await operation).status, 499);
  const replacement = await f.login();
  assert.equal((await f.add(replacement, 'netease:901')).status, 403);
});

test('a newer query cancels older transport and ignored cancellation never admits the older result', async t => {
  const jobs = [];
  const f = fixture(t, () => { const job = deferred(); jobs.push(job); return job.promise; });
  const cookie = await f.login();
  const first = f.request('/api/search?q=old', { cookie });
  await f.waitCalls(1);
  const second = f.request('/api/search?q=new', { cookie });
  await f.waitCalls(2);
  assert.equal(f.calls[0][1].signal.aborted, true);
  jobs[1].resolve(result([track('902')]));
  assert.equal((await second).status, 200);
  jobs[0].resolve(result([track('901')]));
  assert.equal((await first).status, 499);
  assert.equal((await f.add(cookie, 'netease:901')).status, 403);
  assert.equal((await f.add(cookie, 'netease:902')).status, 200);
});

test('ignoring abort does not release global slots early or allow unbounded upstream requests', async t => {
  const jobs = [];
  const f = fixture(t, () => { const job = deferred(); jobs.push(job); return job.promise; });
  const cookie = await f.login();
  const operations = [];
  for (let i = 0; i < 4; i++) { operations.push(f.request(`/api/search?q=${i}`, { cookie })); await f.waitCalls(i + 1); }
  assert.equal((await f.request('/api/search?q=busy', { cookie })).status, 429);
  assert.equal(f.calls.length, 4);
  assert.ok(f.calls.every(([, options]) => options.signal.aborted));
  for (const job of jobs) job.resolve(result());
  assert.deepEqual((await Promise.all(operations)).map(x => x.status), [499, 499, 499, 499]);
  const after = f.request('/api/search?q=after', { cookie });
  await f.waitCalls(5);
  jobs[4].resolve(result());
  assert.equal((await after).status, 200);
});

test('whitelist revocation during upstream search rejects results and leaves no admitted track', async t => {
  const pending = deferred();
  const f = fixture(t, () => pending.promise);
  const cookie = await f.login();
  const operation = f.request('/api/search?q=歌', { cookie });
  await f.waitCalls(1);
  f.env.ALLOWED_USERNAMES = '叶舟';
  pending.resolve(result());
  assert.equal((await operation).status, 401);
  f.env.ALLOWED_USERNAMES = '柠七,叶舟';
  const replacement = await f.login();
  assert.equal((await f.add(replacement, 'netease:901')).status, 403);
});

test('session result metadata is capped and invalid provider rows cannot introduce another platform', async t => {
  let batch = 0;
  const f = fixture(t, async () => result(Array.from({ length: 60 }, (_, i) => track(String(++batch * 100 + i)))));
  const cookie = await f.login();
  const first = await f.request('/api/search?q=one&limit=30', { cookie });
  await f.request('/api/search?q=two&limit=30', { cookie });
  const last = await f.request('/api/search?q=three&limit=30', { cookie });
  assert.equal((await f.add(cookie, first.data.tracks[0].id)).status, 403);
  assert.equal((await f.add(cookie, last.data.tracks.at(-1).id)).status, 200);
  const invalid = fixture(t, async () => result([track('1', 'qq'), track('1', 'other'), { platform: 'netease', sourceId: 'not-a-number' }]));
  const own = await invalid.login();
  const filtered = await invalid.request('/api/search?q=歌&platform=netease', { cookie: own });
  assert.deepEqual(filtered.data.tracks, []);
});

test('artist and album results stay separate from the track admission cache', async t => {
  const f = fixture(t, async (_q, options) => ({
    items: [
      { id:'71', platform:'netease', title:'甲', subtitle:'年份', cover:'', token:'private' },
      { id:'../../id', platform:'netease', title:'错误资料' },
      { id:'123', platform:'kugou', title:'未启用的平台' },
    ],
    platforms:[{platform:'netease',state:'ok',total:1}],
  }));
  const cookie = await f.login();
  for (const extra of ['kind=user', 'kind=artist&kind=album', 'kind=album&platform=bilibili', 'kind=artist&platform=kugou']) {
    assert.equal((await f.request('/api/search?q=abc&' + extra, { cookie })).status,400);
  }
  assert.equal(f.calls.length,0);
  for (const kind of ['artist','album']) {
    const {status,data}=await f.request('/api/search?q=abc&kind=' + kind, { cookie });
    assert.equal(status,200);
    assert.deepEqual(data.items,[{ id:'71',platform:'netease',title:'甲',subtitle:'年份',cover:'', ...(kind === 'artist' && { platforms:['netease'] }) }]);
    assert.equal(data.kind,kind);
    assert.equal(data.tracks,undefined);
  }
  assert.equal((await f.add(cookie, 'netease:71')).status, 403);
});
