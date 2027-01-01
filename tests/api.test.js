import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHandler } from '../server/api.js';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AccountVault } from '../server/account-vault.js';
import { MusicAccountService } from '../server/music-account-service.js';
import { LocalD1 } from '../server/local-db.js';

const sampleTrack = (id, platform = 'netease') => ({ id: `${platform}:${id}`, platform, sourceId: String(id), title: `歌曲 ${id}`, artist: '测试艺术家', album: '测试专辑', duration: 120, cover: '', sourceUrl: '' });
function fixture(environment = {}, handlerOptions = {}, requestOrigin = 'https://listen.test') {
  let time = 1_800_000_000_000;
  let resolveCalls = 0;
  let importCalls = 0;
  let resolveOptions;
  const DB = new LocalD1({ dbPath: ':memory:' });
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
  return { DB, request, login, importOwn, action, cleanup: () => handle.cleanupPlaybackSpaces({ DB }), advance: milliseconds => { time += milliseconds; }, calls: () => ({ importCalls, resolveCalls }), resolveOptions: () => resolveOptions };
}

test('only a polling-only host opts out of event streams during bootstrap', async t => {
  for (const options of [{}, { roomEvents: false }]) {
    const f = fixture({}, options);
    t.after(() => f.DB.close());
    const cookie = await f.login('柠七');
    const result = await f.request('/api/bootstrap', { cookie });
    assert.equal(result.status, 200);
    assert.equal(result.data.roomEvents, options.roomEvents);
    assert.ok(Number.isFinite(result.data.room.revision));
  }
});

test('independent solo players share the library but never resume or interrupt another login', async () => {
  const f = fixture();
  const first = await f.login('柠七');
  const second = await f.login('柠七');
  const pathA = `/api/room?space=solo&independent=1&device=${'a'.repeat(32)}`;
  const pathB = `/api/room?space=solo&independent=1&device=${'b'.repeat(32)}`;
  await f.importOwn(first);
  const action = (path, cookie, data) => f.request(path, { method: 'POST', cookie, data });
  const selected = await action(pathA, first, { action: 'select', trackId: 'netease:1' });
  assert.equal(selected.data.room.soloOutput, 'local');
  assert.equal((await action(pathA, first, { action: 'enqueue', trackId: 'netease:2' })).status, 200);
  assert.equal((await action(pathA, first, { action: 'seek', position: 40 })).status, 200);
  assert.equal((await action(pathA, first, { action: 'play' })).status, 200);
  f.advance(1200);
  const phone = await f.request(pathB, { cookie: second });
  assert.equal(phone.status, 200);
  assert.equal(phone.data.room.current, null);
  assert.deepEqual(phone.data.room.queue, []);
  assert.equal(phone.data.room.playing, false);
  assert.equal(phone.data.room.position, 0);
  const pick = await action(pathB, second, { action: 'select', trackId: 'netease:2' });
  assert.equal(pick.status, 200);
  assert.equal(pick.data.room.position, 0);
  assert.equal(pick.data.room.soloOutput, 'local');
  const computer = await f.request(pathA, { cookie: first });
  assert.equal(computer.data.room.current.id, 'netease:1');
  assert.equal(computer.data.room.playing, true);
  assert.equal(computer.data.room.soloOutput, 'local');
  assert.deepEqual(computer.data.room.queue.map(song => song.id), ['netease:2']);
  const saved = await f.request('/api/playlists', { cookie: first, method: 'POST',
    data: { name: '本机待播', source: { kind: 'queue', revision: computer.data.room.revision } } });
  assert.equal(saved.status, 201);
  assert.deepEqual(saved.data.playlist.tracks.map(song => song.id), ['netease:2']);
  const library = await f.request(pathB.replace('/room?', '/bootstrap?'), { cookie: second });
  assert.ok(library.data.playlists.some(list => list.id === saved.data.playlist.id));
  const reopened = await f.request(pathB, { cookie: first });
  const room = reopened.data.room;
  assert.equal(room.soloOutput, 'remote');
  const blocked = await action(pathB, first, { action: 'takeover', currentId: room.current.id, playbackVersion: room.playbackVersion });
  assert.equal(blocked.data.error.code, 'solo-transfer-disabled');
  const fresh = await action(pathB, first, { action: 'select', startFresh: true, trackId: room.current.id,
    currentId: room.current.id, playbackVersion: room.playbackVersion });
  assert.equal(fresh.status, 200);
  assert.equal(fresh.data.room.position, 0);
  assert.equal(fresh.data.room.playing, false);
  await f.request('/api/logout', { method: 'POST', cookie: first });
  await f.cleanup();
  const remaining = await f.DB.prepare("SELECT count(*) AS count FROM room WHERE id GLOB 'solo:session:*'").first();
  assert.equal(remaining.count, 1);
  assert.equal((await f.request(pathB, { cookie: second })).data.room.current.id, 'netease:2');
});

test('personal playback transfer fences old commands and preserves the playhead and queue', async () => {
  const f = fixture();
  const first = await f.login('柠七');
  const second = await f.login('柠七');
  const pathA = `/api/room?space=solo&device=${'a'.repeat(32)}`;
  const pathB = `/api/room?space=solo&device=${'b'.repeat(32)}`;
  await f.importOwn(first);
  const action = (path, cookie, data) => f.request(path, { method: 'POST', cookie, data });
  const selected = await action(pathA, first, { action: 'select', trackId: 'netease:1' });
  assert.equal(selected.data.room.soloOutput, 'local');
  assert.equal((await action(pathA, first, { action: 'enqueue', trackId: 'netease:2' })).status, 200);
  assert.equal((await action(pathA, first, { action: 'seek', position: 40 })).status, 200);
  assert.equal((await action(pathA, first, { action: 'play' })).status, 200);
  f.advance(1200);
  const observer = await f.request(pathB, { cookie: second });
  assert.equal(observer.data.room.soloOutput, 'remote');
  assert.equal(Object.hasOwn(observer.data.room, 'soloDevice'), false);
  const intent = { currentId: observer.data.room.current.id, playbackVersion: observer.data.room.playbackVersion };
  const transfer = await action(pathB, second, { action: 'takeover', ...intent });
  assert.equal(transfer.status, 200);
  assert.equal(transfer.data.room.soloOutput, 'local');
  assert.equal(transfer.data.room.position, 41.2);
  assert.ok(transfer.data.room.startAt > transfer.data.serverTime);
  assert.deepEqual(transfer.data.room.queue.map(track => track.id), ['netease:2']);
  const replay = await action(pathA, first, { action: 'takeover', ...intent });
  assert.equal(replay.data.error.code, 'stale-playback');
  const old = await f.request(pathA, { cookie: first });
  assert.equal(old.data.room.soloOutput, 'remote');
  assert.equal((await action(pathA, first, { action: 'pause', currentId: 'netease:1', playbackVersion: old.data.room.playbackVersion })).data.error.code, 'solo-output-remote');
  assert.equal((await action(pathA, first, { action: 'ready' })).data.error.code, 'solo-output-remote');
  assert.equal((await f.request('/api/room?space=solo&device=invalid', { cookie: first })).status, 400);
  assert.equal((await f.request('/api/room', { cookie: first })).data.room.soloOutput, undefined);
});

test('recording switch filters distinct takes and verifies the new source before replacing it', async () => {
  const alternate = sampleTrack('alt', 'qq');
  alternate.title = '歌曲 1';
  alternate.duration = 121;
  const live = { ...sampleTrack('live', 'qq'), title: '歌曲 1', album: '测试现场', duration: 121 };
  const unavailable = { ...sampleTrack('nope', 'qq'), title: '歌曲 1', duration: 121 };
  const f = fixture({}, {
    searchTracks: async (_query, { platform }) => ({ tracks: platform === 'bilibili' ? [] : [live, alternate, unavailable], platforms: [] }),
    resolveTrack: async track => ({ kind: track.id === unavailable.id ? 'preview' : 'full', url: 'https://test.invalid/a.mp3', quality: { format: 'mp3', bitrate: 320000 } }),
  });
  const cookie = await f.login('柠七');
  await f.importOwn(cookie);
  const path = `/api/room?space=solo&device=${'c'.repeat(32)}`;
  const act = data => f.request(path, { method: 'POST', cookie, data });
  await act({ action: 'select', trackId: 'netease:1' });
  await act({ action: 'enqueue', trackId: 'netease:2' });
  const current = await act({ action: 'seek', position: 25 });
  const intent = { currentId: current.data.room.current.id, playbackVersion: current.data.room.playbackVersion };
  const choices = await f.request('/api/versions?space=solo&trackId=netease%3A1', { cookie });
  assert.deepEqual(choices.data.tracks.map(track => [track.id, track.availability, track.quality.bitrate]), [
    ['netease:1', 'available', 320000], ['qq:alt', 'available', 320000],
  ]);
  assert.equal(choices.data.tracks.some(track => track.url), false);
  await f.request('/api/search?platform=all&q=歌曲', { cookie });
  const queued = await act({ action: 'play-next', trackId: alternate.id });
  assert.equal(queued.status, 200, JSON.stringify(queued.data));
  assert.deepEqual(queued.data.room.queue.map(track => track.id), [alternate.id, 'netease:2']);
  assert.equal((await act({ action: 'replace-source', trackId: live.id, ...intent })).status, 409);
  assert.equal((await act({ action: 'replace-source', trackId: unavailable.id, ...intent })).status, 422);
  assert.deepEqual((await f.request(path, { cookie })).data.room.queue.map(track => track.id), [alternate.id, 'netease:2']);
  const switched = await act({ action: 'replace-source', trackId: alternate.id, ...intent });
  assert.equal(switched.status, 200, JSON.stringify(switched.data));
  assert.equal(switched.data.room.current.id, alternate.id);
  assert.equal(switched.data.room.position, 25);
  assert.equal(switched.data.room.playing, false);
  assert.deepEqual(switched.data.room.queue.map(track => track.id), ['netease:2']);
});

test('QQ playback and daily recommendation can be disconnected independently', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'tongpin-qq-independent-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const vault = new AccountVault({ directory });
  const accounts = new MusicAccountService({ vault });
  const f = fixture({ MUSIC_ACCOUNTS: accounts }, { homeDaily: async () => ({ status: 'ready', tracks: [] }) });
  const cookie = await f.login('柠七');
  const row = await f.DB.prepare('SELECT sid_hash, username, expires_at FROM sessions').first();
  const owner = { sidHash: row.sid_hash, username: row.username, expiresAt: row.expires_at };
  vault.set(owner, 'qq', 'uin=123; qqmusic_key=playback-fixture');
  accounts.setQQDailyKey(owner, 'qmk-daily-fixture');
  const playback = await f.request('/api/music-accounts/qq', { method: 'DELETE', cookie });
  assert.equal(playback.status, 200);
  assert.equal(accounts.cookie(owner, 'qq'), undefined);
  assert.equal((await f.request('/api/home-music?platform=qq&kind=daily', { cookie })).data.authorized, true);

  vault.set(owner, 'qq', 'uin=123; qqmusic_key=playback-fixture');
  const daily = await f.request('/api/home-music/qq/credential', { method: 'DELETE', cookie });
  assert.equal(daily.status, 200);
  assert.equal(accounts.qqDailyKey(owner), undefined);
  assert.match(accounts.cookie(owner, 'qq'), /playback-fixture/);
});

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

test('playlist organization snapshots read-only imports and a personal queue without changing the sources', async () => {
  const f = fixture();
  const cookie = await f.login('柠七');
  const guest = await f.login('叶舟');
  const imported = await f.importOwn(cookie);
  const trackIds = list => list.tracks.map(track => track.id);
  const create = (data, owner = cookie) => f.request('/api/playlists', { method: 'POST', cookie: owner, data });
  const organize = (list, data) => f.request(`/api/playlists/${list.id}/organize`, {
    method: 'POST', cookie, data: { updatedAt: list.updatedAt, ...data },
  });
  const copyRequest = { name: 'Editable copy', requestId: 'f'.repeat(32), source: { kind: 'playlist', id: imported.id, updatedAt: imported.updatedAt } };
  assert.equal((await create(copyRequest, guest)).status, 404);
  assert.equal((await organize(imported, { action: 'reorder', order: [2, 1, 0] })).data.error.code, 'playlist-read-only');
  const { status, data: { playlist: copied } } = await create(copyRequest);
  assert.equal(status, 201);
  assert.equal(copied.platform, 'custom');
  assert.notEqual(copied.id, imported.id);
  assert.equal(copied.refreshOnOpen, undefined);
  assert.deepEqual(trackIds(copied), trackIds(imported));
  assert.equal((await organize(copied, { action: 'reorder', order: [0, 0, 2] })).status, 400);
  const reordered = await organize(copied, { action: 'reorder', order: [2, 0, 1] });
  assert.deepEqual(trackIds(reordered.data.playlist), ['netease:3', 'netease:1', 'netease:2']);
  assert.equal((await organize(copied, { action: 'reorder', order: [1, 0, 2] })).data.error.code, 'playlist-stale');
  const original = (await f.request('/api/playlists', { cookie })).data.playlists.find(list => list.id === imported.id);
  assert.deepEqual(trackIds(original), trackIds(imported));

  const solo = data => f.request('/api/room?space=solo', { method: 'POST', cookie, data });
  assert.equal((await solo({ action: 'select', trackId: 'netease:1' })).status, 200);
  assert.equal((await solo({ action: 'enqueue', trackId: 'netease:3' })).status, 200);
  const pending = await solo({ action: 'enqueue', trackId: 'netease:2' });
  assert.equal(pending.status, 200);
  const revision = pending.data.room.revision;
  const queueRequest = { name: 'Pending playlist', requestId: 'a'.repeat(32), source: { kind: 'queue', revision } };
  assert.equal((await create({ ...queueRequest, source: { kind: 'queue', revision: revision - 1 } })).data.error.code, 'playlist-queue-changed');
  const queueCopy = await create(queueRequest);
  assert.equal(queueCopy.status, 201);
  assert.deepEqual(trackIds(queueCopy.data.playlist), ['netease:3', 'netease:2']);
  assert.equal((await solo({ action: 'remove', trackId: 'netease:3' })).status, 200);
  const retry = await create(queueRequest);
  assert.equal(retry.status, 200);
  assert.equal(retry.data.playlist.id, queueCopy.data.playlist.id);
  assert.deepEqual(trackIds(retry.data.playlist), ['netease:3', 'netease:2']);
});

test('playlist organization moves both lists atomically and dedupes only compatible selected versions', async () => {
  const exact = { ...sampleTrack('sameQQ', 'qq'), title: '歌曲 1' };
  const different = { ...sampleTrack('liveQQ', 'qq'), title: '歌曲 1', duration: 121 };
  const f = fixture({}, { importPlaylist: async input => input.includes('qq')
    ? { platform: 'qq', id: '123', title: 'QQ', tracks: [exact, different], total: 2 }
    : { platform: 'netease', id: '123', title: 'NetEase', tracks: [sampleTrack(1), sampleTrack(2), sampleTrack(3)], total: 3 } });
  const cookie = await f.login('柠七');
  const imported = await f.importOwn(cookie);
  const qq = await f.importOwn(cookie, 'qq:123');
  const create = data => f.request('/api/playlists', { method: 'POST', cookie, data });
  const add = (list, trackId) => f.request(`/api/playlists/${list.id}/tracks`, { method: 'POST', cookie, data: { trackId } });
  const organize = (list, data) => f.request(`/api/playlists/${list.id}/organize`, {
    method: 'POST', cookie, data: { updatedAt: list.updatedAt, ...data },
  });
  const ids = list => list.tracks.map(track => track.id);
  let source = (await create({ name: 'Source', source: { kind: 'playlist', id: imported.id } })).data.playlist;
  const target = (await create({ name: 'Target', source: { kind: 'playlist', id: qq.id } })).data.playlist;
  source = (await add(source, exact.id)).data.playlist;
  source = (await add(source, different.id)).data.playlist;
  assert.equal((await organize(source, { action: 'dedupe', indices: [3, 4] })).data.error.code, 'invalid-playlist-duplicates');
  assert.equal((await organize(source, { action: 'dedupe', indices: [0, 3] })).data.error.code, 'invalid-playlist-duplicates');
  const removed = await organize(source, { action: 'dedupe', indices: [3] });
  assert.equal(removed.status, 200);
  source = removed.data.playlist;
  assert.deepEqual(ids(source), ['netease:1', 'netease:2', 'netease:3', different.id]);
  const move = (list, destination, indices) => organize(list, {
    action: 'move', indices, targetId: destination.id, targetUpdatedAt: destination.updatedAt,
  });
  const editedTarget = (await add(target, 'netease:2')).data.playlist;
  assert.equal((await move(source, target, [2, 0])).data.error.code, 'playlist-stale');
  const batch = await move(source, editedTarget, [3, 2, 0]);
  assert.equal(batch.status, 200, JSON.stringify(batch.data));
  assert.equal(batch.data.skipped, 1);
  assert.equal(batch.data.moved, 2);
  assert.deepEqual(ids(batch.data.playlist), ['netease:2', different.id]);
  assert.deepEqual(ids(batch.data.targetPlaylist), [exact.id, different.id, 'netease:2', 'netease:1', 'netease:3']);
  const current = (await f.request('/api/playlists', { cookie })).data.playlists;
  assert.deepEqual(ids(current.find(list => list.id === source.id)), ids(batch.data.playlist));
  assert.deepEqual(ids(current.find(list => list.id === target.id)), ids(batch.data.targetPlaylist));

  const race = await Promise.all([
    move(batch.data.targetPlaylist, batch.data.playlist, [3]),
    move(batch.data.targetPlaylist, batch.data.playlist, [4]),
  ]);
  assert.deepEqual(race.map(result => result.status).sort(), [200, 409]);
  const winner = race.find(result => result.status === 200).data;
  assert.equal(winner.playlist.tracks.length, 4);
  assert.equal(winner.targetPlaylist.tracks.length, 3);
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

test('homepage charts are available before platform login and daily authorization belongs to the current session', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'tongpin-home-music-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const now = () => 1_800_000_000_000;
  const vault = new AccountVault({ directory, now });
  const provider = (qrUrl, cookie) => ({
    create: async () => ({ public: { qrUrl, expiresAt: now() + 120_000 }, private: {} }),
    poll: async () => ({ state: 'authorized', cookie }),
  });
  const MUSIC_ACCOUNTS = new MusicAccountService({ vault, now, providers: {
    netease: provider('https://music.163.com/login', 'MUSIC_U=home-test'),
    qq: provider('https://y.qq.com/', 'qqmusic_key=home-test'),
  } });
  const apiKey = 'qmk-home-test-private';
  const radarStarted = Promise.withResolvers();
  const radarRelease = Promise.withResolvers();
  let pauseRadar = false;
  const f = fixture({ MUSIC_ACCOUNTS, NETEASE_MUSIC_COOKIE: 'MUSIC_U=not-for-personal-lists' }, {
    homeCharts: async platform => [sampleTrack(platform === 'qq' ? 'QQChart01' : '119', platform)],
    homeDaily: async (platform, _owner, credential, kind) => {
      if (kind === 'radar' && credential === 'MUSIC_U=home-test') {
        if (pauseRadar) {
          radarStarted.resolve();
          await radarRelease.promise;
        }
        return { status: 'ready', tracks: [sampleTrack('321', 'netease')], updatedAt: now() };
      }
      if (platform === 'qq' && credential === apiKey) return { status: 'ready', tracks: [sampleTrack('QQDaily01', 'qq')], updatedAt: now() };
      return { status: 'authorization-required', tracks: [] };
    },
  });
  const alice = await f.login('柠七');
  const otherSession = await f.login('柠七');
  const feed = (platform, kind, cookie = alice) => f.request(`/api/home-music?platform=${platform}&kind=${kind}`, { cookie });
  const credentialPath = '/api/home-music/qq/credential';
  const connect = async platform => {
    const base = `/api/music-accounts/${platform}`;
    const login = await f.request(`${base}/login`, { method: 'POST', cookie: alice });
    assert.equal(login.status, 200, JSON.stringify(login.data));
    const poll = await f.request(`${base}/poll`, { method: 'POST', cookie: alice, data: { flowId: login.data.flowId } });
    assert.equal(poll.data.state, 'authorized');
  };

  assert.equal((await feed('qq', 'chart', '')).status, 401);
  assert.equal((await feed('qq', 'chart')).data.tracks[0].id, 'qq:QQChart01');
  assert.equal((await feed('netease', 'chart')).data.tracks[0].id, 'netease:119');
  assert.equal((await f.request('/api/resolve?trackId=netease:119', { cookie: alice })).status, 200);
  for (const platform of ['qq', 'netease']) {
    const { data } = await feed(platform, 'daily');
    assert.equal(data.status, 'authorization-required');
    assert.equal(data.authorized, false);
    assert.equal(data.connected, false);
  }
  assert.equal((await feed('qq', 'radar')).status, 400);
  assert.equal((await feed('netease', 'radar')).data.status, 'authorization-required');
  await connect('netease');
  const radar = (await feed('netease', 'radar')).data;
  assert.deepEqual(radar.tracks.map(track => track.id), ['netease:321']);
  assert.doesNotMatch(JSON.stringify(radar), /MUSIC_U|home-test/);
  assert.equal((await feed('netease', 'radar', otherSession)).data.connected, false);
  const neteaseOnly = (await feed('netease', 'daily')).data;
  assert.equal(neteaseOnly.connected, true);
  assert.equal(neteaseOnly.authorized, false, 'a connected platform stays visible even if its feed needs reauthorization');
  assert.equal((await feed('qq', 'daily')).data.connected, false);
  assert.equal((await feed('netease', 'daily', otherSession)).data.connected, false);

  assert.equal((await f.request(credentialPath, { method: 'POST', cookie: alice, data: { apiKey }, origin: 'https://example.test' })).status, 403);
  assert.equal((await f.request(credentialPath, { method: 'POST', cookie: alice, data: { apiKey: 'qmk-rejected-test-key' } })).status, 422);
  const saved = await f.request(credentialPath, { method: 'POST', cookie: alice, data: { apiKey } });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.data.tracks.map(track => track.id), ['qq:QQDaily01']);
  assert.equal(saved.data.authorized, true);
  assert.equal(saved.data.connected, false);
  assert.equal((await feed('qq', 'daily')).data.connected, false);
  assert.equal((await feed('qq', 'daily', otherSession)).data.credentialStored, false);
  assert.doesNotMatch(JSON.stringify(saved.data), /qmk-/);
  assert.doesNotMatch(await readFile(join(directory, 'accounts.enc'), 'utf8'), /qmk-/);
  assert.equal((await f.request('/api/resolve?trackId=qq:QQDaily01', { cookie: otherSession })).status, 403);

  await connect('qq');
  assert.equal((await feed('qq', 'daily')).data.connected, true);
  assert.equal((await feed('netease', 'daily')).data.connected, true);
  pauseRadar = true;
  const inFlight = feed('netease', 'radar');
  await radarStarted.promise;
  assert.equal((await f.request('/api/music-accounts/netease', { method: 'DELETE', cookie: alice })).status, 200);
  radarRelease.resolve();
  const stale = (await inFlight).data;
  assert.equal(stale.status, 'authorization-required');
  assert.deepEqual(stale.tracks, []);
  assert.deepEqual((await feed('netease', 'radar')).data.tracks, []);
  assert.equal((await feed('netease', 'daily')).data.connected, false);
  assert.equal((await feed('qq', 'daily')).data.connected, true);
  assert.equal((await f.request(credentialPath, { method: 'DELETE', cookie: alice })).status, 200);
  const qqWithoutKey = (await feed('qq', 'daily')).data;
  assert.equal(qqWithoutKey.credentialStored, false);
  assert.equal(qqWithoutKey.status, 'authorization-required');
  assert.equal(qqWithoutKey.connected, true);
  assert.equal((await f.request('/api/music-accounts/qq', { method: 'DELETE', cookie: alice })).status, 200);
  assert.equal((await feed('qq', 'daily')).data.connected, false);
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
  t.after(() => f.DB.close());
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

test('resolve and playback feedback keep failure stage and login presence without a credential', async () => {
  const playback = { resolveStage: 'audio-url', platformLogin: 'attached', requestedQuality: 'high' };
  let stored;
  const f = fixture({
    QQ_MUSIC_COOKIE: 'uin=123; qqmusic_key=fixture-secret',
    CLIENT_DIAGNOSTICS: { writeFeedback: async (_user, feedback) => { stored = feedback; return 0; } },
  }, { resolveTrack: async () => {
    throw Object.assign(new Error('QQ 音乐未提供可播放音源。'), {
      name: 'ProviderError', code: 'AUDIO_UNAVAILABLE', status: 422, playback,
    });
  } });
  const cookie = await f.login('柠七');
  await f.importOwn(cookie, 'https://y.qq.com/n/ryqq/playlist/123');
  const resolution = await f.request('/api/resolve?trackId=qq:1&quality=high', { cookie });
  assert.equal(resolution.status, 422);
  assert.equal(resolution.data.error.code, 'AUDIO_UNAVAILABLE');
  assert.deepEqual(resolution.data.error.playback, playback);
  assert.doesNotMatch(JSON.stringify(resolution.data), /fixture-secret/);
  const failure = { trackId: 'qq:1', status: 422, code: resolution.data.error.code, ...resolution.data.error.playback };
  const feedback = await f.request('/api/client-diagnostics/feedback', {
    method: 'POST', cookie, data: {
      context: { surface: 'web', trackId: 'qq:1' }, events: [],
      failure: { ...failure, cookie: 'fixture-secret', url: 'https://example.com/audio?sign=fixture-secret' },
    },
  });
  assert.equal(feedback.status, 200);
  assert.deepEqual(stored.failure, failure);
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

test('favorite intent is idempotent per account and the legacy request still toggles', async () => {
  const f = fixture();
  const a = await f.login('柠七');
  const b = await f.login('叶舟');
  await f.importOwn(a);
  const read = cookie => f.request('/api/favorites', { cookie });
  const write = (cookie, data) => f.request('/api/favorites', { cookie, method: 'POST', data });
  const ids = r => r.data.favorites.map(t => t.id);
  const first = { trackId: 'netease:1', liked: true, owner: '柠七' };
  const second = { trackId: 'netease:2', liked: true, owner: '柠七' };
  assert.equal((await read()).status, 401);
  assert.equal((await write(a, { ...first, liked: 'true' })).status, 400);
  assert.equal((await write(a, { ...first, trackId: '' })).status, 400);
  assert.equal((await write(a, { ...first, owner: '叶舟' })).status, 409);
  assert.deepEqual(ids(await read(a)), []);
  assert.equal((await write(b, { ...first, owner: '叶舟' })).status, 403);
  assert.deepEqual(ids(await write(a, first)), [first.trackId]);
  assert.deepEqual(ids(await write(a, second)), [second.trackId, first.trackId]);
  assert.deepEqual(ids(await write(a, first)), [second.trackId, first.trackId]);
  const saved = await read(a);
  assert.equal(saved.data.username, '柠七');
  assert.deepEqual(ids(saved), [second.trackId, first.trackId]);
  assert.deepEqual(ids(await read(b)), []);
  for (let n = 0; n < 2; n++) {
    assert.deepEqual(ids(await write(a, { ...first, liked: false })), [second.trackId]);
  }
  assert.deepEqual(ids(await write(a, { trackId: 'netease:404404', liked: false })), [second.trackId]);
  assert.deepEqual(ids(await write(a, { trackId: second.trackId })), []);
  assert.deepEqual(ids(await write(a, { trackId: second.trackId })), [second.trackId]);
});

test('a finished solo output replays only on an explicit transfer of the same ending', async t => {
  for (const mode of ['replay', 'legacy', 'unversioned', 'changed', 'sleep', 'paused', 'near-end']) {
    await t.test(mode, async () => {
      const f = fixture();
      const first = await f.login('柠七');
      const second = await f.login('柠七');
      const a = '/api/room?space=solo&device=' + 'a'.repeat(32);
      const b = '/api/room?space=solo&device=' + 'b'.repeat(32);
      const act = (data, old = true) => f.request(old ? a : b, { method: 'POST', cookie: old ? first : second, data });
      const peek = async () => (await f.request(b, { cookie: second })).data.room;
      const intent = s => ({ currentId: s.current.id, playbackVersion: s.playbackVersion });
      await f.importOwn(first);
      assert.equal((await act({ action: 'select', trackId: 'netease:1' })).status, 200);
      assert.equal((await act({ action: 'play' })).status, 200);
      if (mode === 'sleep') {
        assert.equal((await act({ action: 'seek', position: 119 })).status, 200);
        const timer = await act({ action: 'sleep-after-track', ...intent(await peek()), enabled: true });
        assert.equal(timer.data.room.sleepAfterTrack, true);
      }
      if (mode === 'paused') {
        f.advance(30000);
        assert.equal((await act({ action: 'pause' })).status, 200);
      }
      f.advance(mode === 'near-end' ? 119800 : mode === 'sleep' ? 1100 : 120100);
      const seen = await peek();
      assert.equal(seen.soloOutput, 'remote');
      assert.equal(seen.soloFinishedNaturally, !['sleep', 'paused', 'near-end'].includes(mode));
      if (mode === 'replay') {
        const sameDevice = await act({ action: 'takeover', replayFinished: true, ...intent(seen) });
        assert.equal(sameDevice.data.error.code, 'stale-playback');
        const add = await act({ action: 'enqueue', trackId: 'netease:2' }, false);
        assert.equal(add.data.error.code, 'solo-output-remote');
        assert.doesNotMatch(add.data.error.message, /在这台重播|在这台继续听/);
      }
      if (mode === 'changed') assert.equal((await act({ action: 'play' })).status, 200);
      if (mode === 'near-end') f.advance(300);
      const result = await act({ action: 'takeover', ...(mode === 'unversioned' ? {} : intent(seen)),
        ...(mode === 'legacy' ? {} : { replayFinished: true }) }, false);
      const next = await peek();
      if (mode !== 'replay' && mode !== 'legacy') {
        assert.equal(result.status, mode === 'unversioned' ? 400 : 409);
        assert.equal(result.data.error.code, mode === 'unversioned' ? 'missing-playback-intent' : 'stale-playback');
        assert.equal(next.soloOutput, 'remote');
        if (mode === 'changed') assert.equal(next.playing, true);
        else assert.equal(next.playing, false);
        return;
      }
      assert.equal(result.status, 200);
      assert.equal(next.soloOutput, 'local');
      assert.equal(next.current.id, seen.current.id);
      assert.equal(next.playbackVersion, seen.playbackVersion + 1);
      assert.deepEqual(next.queue, []);
      assert.equal(next.playing, mode === 'replay');
      assert.equal(next.soloFinishedNaturally, mode === 'legacy');
      assert.equal(next.position, mode === 'replay' ? 0 : 120);
      if (mode === 'replay') {
        assert.ok(next.startAt > result.data.serverTime);
        f.advance(next.startAt - result.data.serverTime + 750);
        assert.equal((await peek()).playing, true);
        assert.equal((await act({ action: 'takeover', replayFinished: true, ...intent(seen) })).status, 409);
        assert.equal((await act({ action: 'pause', ...intent(next) })).data.error.code, 'solo-output-remote');
      }
    });
  }
});

test('web QR is an explicit NetEase-only login choice and the server owns the device context and poll route', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'tongpin-webqr-api-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const now = () => 1_800_000_000_000;
  const vault = new AccountVault({ directory, now });
  const contexts = [];
  const accounts = new MusicAccountService({ vault, now, providers: { netease: {
    requiresBrowserContext: false,
    create: async () => assert.fail('unexpected PC request'),
    poll: async () => assert.fail('unexpected PC poll'),
    webQR: {
      requiresBrowserContext: true,
      create: async ({ loginContext }) => {
        contexts.push(loginContext);
        return { public: { qrUrl: 'https://music.163.com/login?codekey=web-test' }, private: { state: 'test' } };
      },
      poll: async (state, { loginContext }) => {
        contexts.push(loginContext);
        assert.deepEqual(state, { state: 'test' });
        return { state: 'authorized', cookie: 'MUSIC_U=only-server-fixture' };
      },
    },
  } } });
  const f = fixture({ MUSIC_ACCOUNTS: accounts });
  const cookie = await f.login('柠七');
  const post = (route, data) => f.request('/api/music-accounts/' + route, {
    method: 'POST', cookie, data, headers: { 'user-agent': 'BrowserFixture' },
  });
  assert.equal((await f.request('/api/music-accounts', { cookie })).data.neteaseWebQR, true);
  assert.equal((await post('qq/login', { webQR: true })).status, 400);
  assert.equal((await post('netease/login', { webQR: 'false' })).status, 400);
  assert.equal((await post('netease/login', { webQR: true })).status, 422);
  const ydDeviceToken = 'fixture-context-from-sdk';
  const created = await post('netease/login', { webQR: true, ydDeviceToken, userAgent: 'ignore' });
  assert.equal(created.status, 200);
  const { flowId } = created.data;
  assert.equal((await post('netease/poll', { flowId })).status, 422);
  const authorized = await post('netease/poll', { flowId, webQR: false, ydDeviceToken });
  assert.equal(authorized.data.state, 'authorized');
  assert.deepEqual(contexts, Array(2).fill({ ydDeviceToken, userAgent: 'BrowserFixture' }));
  assert.doesNotMatch(JSON.stringify([created.data, authorized.data]), /MUSIC_U|only-server-fixture|fixture-context-from-sdk/);
});

test('QQ badge repair updates old playlists from exact public IDs, with no music account or playback request', async t => {
  const ids = ['0008rnAh3oSbcW', '003qMC8008jjsf', '001JDpFf3n8gui', '003kQ9MH3qpikS'];
  const old = ids.map((id, i) => ({ ...sampleTrack(id, 'qq'), vip: i === 2 }));
  const calls = [];
  const f = fixture({}, {
    importPlaylist: async () => ({ platform: 'qq', id: '123', title: '历史歌单', tracks: old, total: 4, partial: false, notes: [] }),
    readQQBadges: async (requested, opts) => {
      calls.push(requested);
      assert.deepEqual(Object.keys(opts), ['signal']);
      return new Map([...requested.map(id => [id, id !== old[3].id]), ['qq:unrequested01', true]]);
    },
  });
  t.after(() => f.DB.close());
  const cookie = await f.login('柠七');
  const check = (auth, ids) => f.request('/api/qq/track-vip', { method: 'POST', cookie: auth, data: { ids } });
  const all = old.map(row => row.id);
  assert.equal((await check(undefined, all)).status, 401);
  for (const input of [[], ['qq:short'], [null], ['netease:1'], Array(51).fill(all[0])]) {
    assert.equal((await check(cookie, input)).status, 400);
  }
  assert.equal(calls.length, 0);
  const saved = await f.importOwn(cookie, 'qq:123');
  assert.deepEqual(saved.tracks.map(row => row.vip), [false, false, true, false]);
  const result = await check(cookie, [...all, all[0]]);
  assert.equal(result.status, 200);
  assert.deepEqual(result.data.tracks, all.map((id, i) => ({ id, vip: i !== 3 })));
  await check(cookie, all);
  assert.deepEqual(calls, [all]);
  await f.importOwn(cookie, 'qq:123');
  const { data } = await f.request('/api/playlists', { cookie });
  assert.deepEqual(data.playlists[0].tracks.map(row => row.vip), [true, true, true, false]);
  f.advance(31 * 60 * 1000);
  await check(cookie, [all[1]]);
  assert.equal(calls.length, 2);
  assert.equal(f.calls().resolveCalls, 0);
});

test('versions keep the best complete reissue and register only verified catalog matches for the listener', async t => {
  const seed = sampleTrack(1);
  const make = (platform, sourceId, more = {}) => ({ ...seed, ...more, id: platform + ':' + sourceId, platform, sourceId });
  const kg = make('kugou', 'AB'.repeat(16), { kugouFileSize: 1920000, kugouMixId: '456' });
  const library = make('bodian', '992');
  const matches = [make('qq', 'trial'), make('qq', 'reissue'), kg, library, make('bilibili', 'BV0123456789')];
  const f = fixture({ CATALOG_LIBRARY: { has: async track => track.id === library.id } }, {
    searchTracks: async (_, opts) => ({
      tracks: opts.platform === 'bilibili' ? [matches.at(-1)] : opts.includeCatalogs ? matches : matches.slice(0, 2), platforms: [],
    }),
    resolveKugou: async track => ({ kind: 'full', source: 'kugou', trackId: track.id, quality: { bitrate: 128000 },
      url: 'https://sharefs.kugou.com/209912312359/' + 'a'.repeat(32) + '/v3/' + 'b'.repeat(32) + '/yp/full/test.mp3' }),
    resolveTrack: async track => ({ kind: track.sourceId === 'trial' ? 'preview' : 'full', quality: { bitrate: 320000 },
      url: 'https://test.invalid/private', ...(track.platform === 'bilibili' && { expiresAt: 1 }) }),
  });
  t.after(() => f.DB.close());
  const cookie = await f.login('柠七'), other = await f.login('叶舟');
  await f.importOwn(cookie);
  const response = await f.request('/api/versions?space=solo&trackId=netease:1', { cookie });
  assert.equal(response.status, 200);
  const ids = response.data.tracks.filter(track => track.availability === 'available').map(track => track.id);
  assert.deepEqual(new Set(ids), new Set([seed.id, 'qq:reissue', kg.id]));
  assert.doesNotMatch(JSON.stringify(response.data), /test.invalid|sharefs|mediaPath/);
  assert.ok(!response.data.tracks.some(track => track.id === library.id));
  assert.equal((await f.request('/api/resolve?space=solo&trackId=' + library.id, { cookie })).status, 403);
  const path = '/api/resolve?space=solo&trackId=' + kg.id;
  assert.equal((await f.request(path, { cookie: other })).status, 403);
  assert.equal((await f.request(path, { cookie })).status, 200);
});

test('local media checks the current recording twice and rejects other versions and late grants', async t => {
  const pending = Promise.withResolvers(), started = Promise.withResolvers();
  const alt = { ...sampleTrack('alt', 'qq'), title: '歌曲 1' };
  const live = { ...alt, sourceId: 'live', album: '现场' };
  const f = fixture({}, {
    searchTracks: async () => ({ tracks: [alt, live], platforms: [] }),
    resolveTrack: async () => {
      started.resolve();
      await pending.promise;
      return { kind: 'full', url: 'https://aqqmusic.tc.qq.com/private.mp3' };
    },
  });
  t.after(() => f.DB.close());
  const cookie = await f.login('柠七');
  await f.importOwn(cookie);
  await f.action(cookie, { action: 'enqueue', trackId: 'netease:1' });
  await f.action(cookie, { action: 'enqueue', trackId: 'netease:2' });
  await f.request('/api/search?q=test', { cookie });
  const resolve = (id, match) => f.request('/api/resolve?trackId=qq:' + id + '&match=' + match, { cookie });
  assert.equal((await resolve('live','netease:1')).status, 409);
  assert.equal((await resolve('alt','netease:2')).status, 409);
  const response = resolve('alt','netease:1');
  await started.promise;
  try {
    const next = await f.action(cookie, { action: 'vote' });
    assert.equal(next.data.room?.current?.id, 'netease:2', JSON.stringify(next.data.error));
  } finally { pending.resolve(); }
  const result = await response;
  assert.equal(result.status, 409);
  assert.doesNotMatch(JSON.stringify(result.data), /private.mp3/);
});
