import assert from 'node:assert/strict';
import test from 'node:test';
import { createHandler } from '../server/api.js';
import { LocalD1 } from '../server/local-db.js';
import { ProviderError } from '../server/music-providers.js';

const collection = 'collection_3_123_2_0';
const input = 'kugou:' + collection;
const solo = '/api/room?space=solo';
const cover = 'https://imge.kugou.com/soft/collection/400/20250101/123.jpg';

function recording(n, catalogOnly) {
  const sourceId = String(n).repeat(32);
  return {
    platform: 'kugou', id: 'kugou:' + sourceId, sourceId,
    title: '测试录音 ' + n, artist: '甲', album: '测试专辑', duration: 200 + n, catalogOnly,
    ...(!catalogOnly && { kugouFileSize: 3994897 + n, kugouMixId: String(123 + n), catalogOrigin: 'kugou' }),
  };
}
const restricted = recording(1, true);
const first = recording(2, false);
const otherRestricted = recording(3, true);
const last = recording(4, false);
const mixed = [restricted, first, otherRestricted, last];

function assertTracks(playlist, expected) {
  const fields = ({ id, platform, catalogOnly, catalogOrigin, kugouFileSize, kugouMixId }) =>
    ({ id, platform, catalogOnly, catalogOrigin, kugouFileSize, kugouMixId });
  assert.deepEqual(playlist.tracks.map(fields), expected.map(fields));
}

async function fixture(t, tracks = mixed) {
  const DB = new LocalD1({ dbPath: ':memory:' });
  t.after(() => DB.close());
  const env = { DB, ALLOWED_USERNAMES: '甲,乙' };
  const network = t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected network request'); });
  t.after(() => assert.equal(network.mock.callCount(), 0));
  const imports = [], grants = [];
  const source = { platform: 'kugou', id: collection, title: '公开歌单', cover, tracks };
  const denied = new Set();
  const makeHandler = () => createHandler({
    async importPlaylist(value) {
      imports.push(value);
      return structuredClone({ ...source, total: source.tracks.length });
    },
    async resolveTrack() { throw new Error('unexpected fallback resolver'); },
    async resolveKugou(track) {
      grants.push(track);
      if (denied.has(track.id)) throw new ProviderError('AUDIO_UNAVAILABLE', '无完整播放权限。', 422);
      const url = 'https://sharefs.kugou.com/209912312359/' + 'a'.repeat(32) + '/v3/' + 'f'.repeat(32) + '/yp/full/test.mp3';
      return { kind: 'full', source: 'kugou', trackId: track.id, quality: { label: '酷狗音乐' }, url, expiresAt: Date.now() + 90_000 };
    },
  });
  let handle = makeHandler();
  async function request(path, data, method = data ? 'POST' : 'GET', cookie = owner) {
    const response = await handle(new Request('https://listen.test' + path, {
      method, headers: { ...(cookie && { cookie }), ...(data && { origin: 'https://listen.test', 'content-type': 'application/json' }) },
      body: data && JSON.stringify(data),
    }), env);
    const result = await response.json();
    assert.doesNotMatch(JSON.stringify(result), /sharefs\.kugou\.com/);
    return { status: response.status, response, data: result };
  }
  async function login(username) {
    const result = await request('/api/login', { username }, 'POST', null);
    assert.equal(result.status, 200);
    return result.response.headers.get('set-cookie').split(';')[0];
  }
  const owner = await login('甲');
  const saved = await request('/api/playlists/import', { url: input, refreshOnOpen: true });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  const playlist = saved.data.playlist;
  const play = (options = {}) => request(solo, { action: 'play-list', playlistId: playlist.id, ...options });
  return { request, login, play, source, playlist, imports, grants, denied, restart() { handle = makeHandler(); } };
}

test('Kugou imports keep the canonical collection ID, update on open and copy into independent editable playlists', async t => {
  const f = await fixture(t);
  const { playlist } = f;
  const path = '/api/playlists/' + playlist.id;
  assert.equal(playlist.platform, 'kugou');
  assert.equal(playlist.sourceId, collection);
  assert.equal(playlist.cover, cover);
  assert.equal(playlist.refreshOnOpen, true);
  assertTracks(playlist, mixed);
  f.restart();
  const [stored] = (await f.request('/api/playlists')).data.playlists;
  assert.equal(stored.refreshOnOpen, true);
  assertTracks(stored, mixed);
  assert.equal((await f.request(path + '/tracks', { trackId: first.id }, 'DELETE')).data.error.code, 'playlist-read-only');
  const copy = await f.request('/api/playlists', {
    name: '可编辑副本', requestId: 'a'.repeat(32), source: { kind: 'playlist', id: stored.id, updatedAt: stored.updatedAt },
  });
  assert.equal(copy.status, 201);
  assert.equal(copy.data.playlist.platform, 'custom');
  assert.notEqual(copy.data.playlist.id, stored.id);
  assert.equal(copy.data.playlist.refreshOnOpen, undefined);
  assertTracks(copy.data.playlist, mixed);

  f.source.title = '更新后的公开歌单';
  f.source.tracks = [last, restricted];
  const refresh = () => f.request(path + '/refresh', {});
  assert.equal((await f.request(path, { refreshOnOpen: false }, 'PATCH')).data.playlist.refreshOnOpen, false);
  assertTracks((await refresh()).data.playlist, mixed);
  assert.deepEqual(f.imports, [input]);
  assert.equal((await f.request(path, { refreshOnOpen: true }, 'PATCH')).data.playlist.refreshOnOpen, true);
  const updated = (await refresh()).data.playlist;
  assert.deepEqual(f.imports, [input, input]);
  assert.equal(updated.id, playlist.id);
  assert.equal(updated.name, f.source.title);
  assertTracks(updated, f.source.tracks);
  f.restart();
  const lists = (await f.request('/api/playlists')).data.playlists;
  assertTracks(lists.find(list => list.id === playlist.id), f.source.tracks);
  assertTracks(lists.find(list => list.id === copy.data.playlist.id), mixed);
  const edited = await f.request('/api/playlists/' + copy.data.playlist.id + '/tracks', { trackId: restricted.id }, 'DELETE');
  assert.equal(edited.status, 200);
  assertTracks(edited.data.playlist, mixed.slice(1));
  assert.deepEqual(f.grants, []);
});

test('solo play-list skips restricted rows, checks the first saved candidate and preserves the full playlist', async t => {
  const f = await fixture(t);
  f.restart();
  const guest = await f.login('乙');
  const foreign = await f.request(solo, { action: 'play-list', playlistId: f.playlist.id }, 'POST', guest);
  assert.equal(foreign.status, 404);
  assert.deepEqual(f.grants, []);
  const staged = await f.play({ track: { ...first, kugouFileSize: 42, kugouMixId: '999' } });
  assert.equal(staged.status, 200, JSON.stringify(staged.data));
  assert.equal(staged.data.room.current.id, first.id);
  assert.deepEqual(staged.data.room.queue.map(track => track.id), [last.id]);
  assert.deepEqual(f.grants.map(track => track.id), [first.id]);
  assert.equal(f.grants[0].kugouFileSize, first.kugouFileSize);
  assert.equal(f.grants[0].kugouMixId, first.kugouMixId);
  assertTracks((await f.request('/api/playlists')).data.playlists[0], mixed);
});

test('an explicitly selected Kugou row must have listening permission before solo playback changes', async t => {
  const f = await fixture(t);
  const forged = { ...first, id: restricted.id, sourceId: restricted.sourceId };
  const blocked = await f.play({ trackId: restricted.id, track: forged });
  assert.equal(blocked.status, 422);
  assert.equal(blocked.data.error.code, 'AUDIO_UNAVAILABLE');
  assert.deepEqual(f.grants, []);
  const staged = await f.play({ trackId: first.id });
  assert.equal(staged.status, 200);
  f.denied.add(last.id);
  const denied = await f.play({ trackId: last.id });
  assert.equal(denied.status, 422);
  assert.equal(denied.data.error.code, 'AUDIO_UNAVAILABLE');
  assert.deepEqual(f.grants.map(track => track.id), [first.id, last.id]);
  const { room } = (await f.request(solo)).data;
  assert.equal(room.current.id, first.id);
  assert.equal(room.playbackVersion, staged.data.room.playbackVersion);
  assert.deepEqual(room.queue.map(track => track.id), [last.id]);
});

test('a metadata-only Kugou playlist remains visible without staging a solo recording', async t => {
  const f = await fixture(t, [restricted, otherRestricted]);
  assertTracks(f.playlist, [restricted, otherRestricted]);
  const result = await f.play();
  assert.equal(result.status, 409);
  assert.equal(result.data.error.code, 'empty-playlist');
  assert.deepEqual(f.grants, []);
  assert.equal((await f.request(solo)).data.room.current, null);
});
