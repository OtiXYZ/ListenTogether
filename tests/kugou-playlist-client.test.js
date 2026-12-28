import test from 'node:test';
import assert from 'node:assert/strict';
import { RoomClient, canRefreshPlaylist } from '../public/room-client.js';
import { MobileShell } from '../public/mobile-shell.js';
import { MusicPagePanel } from '../public/music-page-ui.js';
import { availableAlternatives, soloKugouLookup } from '../public/song-versions.js';

const song = (digit, fields = {}) => ({
  platform: 'kugou', sourceId: digit.repeat(32), id: 'kugou:' + digit.repeat(32),
  artist: '测试歌手', title: '曲目 ' + digit, album: '专辑', duration: 180,
  catalogOnly: false, catalogOrigin: 'kugou', ...fields,
});
const restricted = song('A', { catalogOnly: true, sourceUrl: 'javascript:untrusted' });
const playable = song('B');
const list = { id: 'imported', platform: 'kugou', name: '导入测试', sourceId: 'collection_3_111_1_0',
  tracks: [restricted, playable], updatedAt: 1, refreshOnOpen: true };

function shell(playbackScope = 'solo') {
  return Object.assign(Object.create(MobileShell.prototype), {
    libraryMode: 'playlist', state: { user: { username: '甲' }, connected: true, playbackScope, queue: [] },
    likedIds: new Set(), queuedIds: new Set(),
    callbacks: { onCopyImportedPlaylist() {}, getCatalog: () => [song('A')] },
  });
}

test('Kugou share text and platform IDs round trip through the import and open-refresh flows', async t => {
  const imports = [], changes = [];
  let refreshes = 0;
  const client = new RoomClient({
    storage: null, pollInterval: 0, heartbeatInterval: 0, requestTimeout: 0,
    eventSourceFactory: null, eventTarget: null, visibilityTarget: null,
    fetchImpl: async (path, options) => {
      if (path === '/api/bootstrap') return Response.json({ user: { username: '甲' },
        room: { revision: 1, playbackVersion: 1, current: null, queue: [], playing: false, position: 0,
          votes: [], members: [] }, playlists: [], favorites: [], history: [], serverTime: Date.now() });
      if (path === '/api/playlists/import') {
        assert.equal(options.method, 'POST');
        imports.push(JSON.parse(options.body));
        return Response.json({ playlist: list });
      }
      if (path === '/api/playlists') return Response.json({ playlists: [list] });
      if (path === '/api/playlists/imported/refresh') {
        refreshes++;
        return Response.json({ playlist: { ...list, tracks: [playable], updatedAt: 2 } });
      }
      assert.equal(path, '/api/playlists/imported');
      assert.equal(options.method, 'PATCH');
      const patch = JSON.parse(options.body);
      changes.push(patch);
      return Response.json({ playlist: { ...list, ...patch, updatedAt: 3 } });
    },
  });
  t.after(() => client.disconnect());
  await client.connect();
  for (const url of ['kugou:123', 'kugou:gcid_ABC123', 'kugou:collection_3_111_1_0',
    '分享一张酷狗歌单 https://t1.kugou.com/test ，打开酷狗音乐查看']) {
    await client.submitPlaylistImport(url, { refreshOnOpen: true });
    assert.deepEqual(imports.at(-1), { url, background: true, refreshOnOpen: true });
  }
  assert.deepEqual(client.getState().playlists[0].tracks, list.tracks);
  assert.equal(canRefreshPlaylist(client.getState().playlists[0]), true);
  client.setView('playlist:imported', { openPlaylist: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(client.getState().playlists[0].tracks, [playable]);
  await client.setPlaylistRefresh(list.id, false);
  assert.deepEqual(changes, [{ refreshOnOpen: false }]);
  client.setView('playlist:imported', { openPlaylist: true });
  assert.equal(refreshes, 1);
  for (const platform of ['custom', 'bilibili', 'bodian']) assert.equal(canRefreshPlaylist({ platform }), false);
});

test('Kugou imports stay read-only and restricted rows cannot enter the queue via solo or room actions', () => {
  for (const scope of ['solo', 'room']) {
    const view = shell(scope);
    assert.match(view.playlistCard(list), /ms-source-kugou/);
    const { frame, rows } = view.renderCollection(list);
    assert.match(frame, /只读/);
    assert.match(frame, /复制为自建/);
    assert.match(frame, /aria-pressed="true"[^>]*>打开时更新/);
    assert.match(frame, /1 首仅保留曲目信息/);
    assert.match(rows[0], /data-ms-action="catalog-versions"/);
    if (scope === 'solo') {
      assert.match(rows[0], /<button[^>]*class="ms-track-main"[^>]+data-ms-action="catalog-versions"/);
      assert.match(rows[0], /原曲页 ↗/);
      assert.equal(rows[0].match(/data-ms-action="catalog-versions"/g).length, 1);
    } else assert.match(rows[0], /<a class="ms-track-main" href=/);
    assert.match(rows[0], /href="https:\/\/www\.kugou\.com\/song\/#hash=A{32}"/);
    assert.doesNotMatch(rows[0], /javascript:|data-ms-action="(add|play-next|play-collection|solo-play|solo-add)"/);
    assert.match(rows[0], /data-ms-search-text="曲目 a 测试歌手 专辑"/);
    assert.match(rows[1], /酷狗点播/);
    assert.match(rows[1], scope === 'solo' ? /data-ms-action="play-collection"/ : /data-ms-action="add"/);
    if (scope === 'solo') assert.match(frame, /播放可用歌曲/);
    else assert.doesNotMatch(frame, /播放可用歌曲/);
  }
});

test('only a restricted solo Kugou selection can look up playable matches without changing the list', () => {
  const before = structuredClone(list);
  assert.equal(soloKugouLookup(restricted, { playbackScope: 'solo' }), true);
  assert.equal(soloKugouLookup(restricted, { playbackScope: 'room' }), false);
  assert.equal(soloKugouLookup(playable, { playbackScope: 'solo' }), false);
  assert.equal(soloKugouLookup({ ...restricted, platform: 'bodian' }, { playbackScope: 'solo' }), false);
  const match = { ...restricted, platform: 'qq', id: 'qq:test1', sourceId: 'test1', duration: 181, catalogOnly: false, availability: 'available' };
  const options = [
    match, { ...match, id: restricted.id }, { ...match, id: 'qq:test2', album: '演唱会' },
    { ...match, id: 'qq:test3', duration: 189 }, { ...match, id: 'qq:test4', artist: '其他歌手' },
    { ...match, id: 'qq:test5', availability: 'unverified' }, { ...match, id: 'qq:test6', availability: 'unavailable' },
    { ...match, id: 'qq:test7', catalogOnly: true }, { ...match, id: 'qq:test8', isrc: 'AA111' },
  ];
  assert.deepEqual(availableAlternatives({ ...restricted, isrc: 'AA222' }, options), [match]);
  assert.deepEqual(list, before);
});

test('Kugou artist and album rows offer one explicit versions action, never bulk play or queue the blocked song', async () => {
  const calls = [], body = {};
  let state = { playbackScope: 'solo', connected: true };
  const view = Object.assign(Object.create(MusicPagePanel.prototype), {
    dialog: { querySelector: () => body }, client: { getState: () => state, addTrack: () => assert.fail('queued') },
    page: { platform: 'kugou', view: 'album', tracks: [restricted] }, stack: [], escape: String,
    onCatalogVersions: track => calls.push(track), playPage: () => assert.fail('played'),
  });
  const click = id => view.click({ target: { closest: () => ({ dataset: { musicPage: 'versions', id } }) } });
  view.render();
  assert.deepEqual(calls, []);
  assert.match(body.innerHTML, /data-music-page="versions"/);
  assert.match(body.innerHTML, /原曲页 ↗/);
  assert.doesNotMatch(body.innerHTML, /data-music-page="(play|queue)"/);
  await click(playable.id);
  await click(restricted.id);
  assert.deepEqual(calls, [restricted]);
  state = { ...state, playbackScope: 'room' };
  view.render();
  assert.doesNotMatch(body.innerHTML, /data-music-page="versions"/);
  await click(restricted.id);
  assert.deepEqual(calls, [restricted]);
});

test('Kugou room requests follow membership changes without enabling solo or metadata-only rows', () => {
  const track = { ...restricted, kugouRestricted: true };
  const album = { ...list, tracks: [track, restricted] };
  const view = shell('room');
  const state = view.state;
  const body = {};
  const panel = Object.assign(Object.create(MusicPagePanel.prototype), {
    dialog: { querySelector: () => body }, client: { getState: () => state },
    page: { platform: 'kugou', view: 'album', tracks: album.tracks }, stack: [], escape: String,
  });
  for (const active of [false, true, false]) {
    state.sourceSharing = { kugou: { active } };
    const { rows } = view.renderCollection(album);
    assert.equal(rows[0].includes('data-ms-action="add"'), active);
    assert.doesNotMatch(rows[1], /data-ms-action="add"/);
    panel.render();
    assert.equal((body.innerHTML.match(/data-music-page="queue"/g) || []).length, active ? 1 : 0);
  }
  const solo = shell('solo');
  solo.state.sourceSharing = { kugou: { active: true } };
  assert.doesNotMatch(solo.renderCollection(album).rows[0], /data-ms-action="(solo-add|play-collection)"/);
  assert.equal(track.catalogOnly, true);
});

test('a restricted-only collection has no bulk play and copies retain removal and source labels', () => {
  const view = shell();
  const { frame } = view.renderCollection({ ...list, tracks: [restricted] });
  assert.doesNotMatch(frame, /data-ms-action="play-collection"/);
  const copy = view.renderCollection({ ...list, platform: 'custom', tracks: [
    restricted, song('C', { catalogOrigin: 'kugou-cloud' }), song('D', { catalogOrigin: null }),
  ] });
  assert.doesNotMatch(copy.frame, /打开时更新|复制为自建/);
  assert.match(copy.rows[0], /data-ms-action="playlist-remove-track"/);
  assert.match(copy.rows[1], /酷狗云盘/);
  assert.match(copy.rows[2], /授权曲库/);
});
