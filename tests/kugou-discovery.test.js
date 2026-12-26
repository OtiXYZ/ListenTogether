import assert from 'node:assert/strict';
import test from 'node:test';
import { searchTracks } from '../server/music-search.js';
import { kugouCandidate, searchKugou } from '../server/kugou.js';
import { kugouDiscovery, kugouLinkHash, readKugouPage, searchKugouLink } from '../server/kugou-discovery.js';
import { RoomClient } from '../public/room-client.js';
import { kugouDiscoveryRows } from '../public/music-page-ui.js';

const hash = '0123456789ABCDEF'.repeat(2);
const linked = 'https://www.kugou.com/song/#hash=' + hash.toLowerCase();
const cover = 'https://imge.kugou.com/stdmusic/400/20250101/123.jpg';
const song = {
  FileHash: hash, MixSongID: '123', FileSize: 3000000, Duration: 201,
  SongName: '测试', SingerName: '甲', Singers: [{ name: '甲', id: 67, private: 'private' }],
  AlbumID: '45', AlbumName: '专辑', Image: cover, Privilege: 0, Publish: 1,
};
const result = (...lists) => Response.json({ status: 1, data: { lists, total: lists.length } });
const metadata = { hash, req_hash: hash, songName: '测试', singerName: '甲', album_audio_id: 123,
  timeLength: 201, fileSize: 3000000, url: 'https://private.invalid/media', token: 'private' };

test('only an opted-in aggregate search interleaves Kugou and preserves partial results', async () => {
  const calls = [];
  const catalogProviders = Object.fromEntries(['netease', 'qq', 'kugou'].map(name => [name, async () => {
    calls.push(name);
    return { tracks: [name + '1', name + '2'], total: 2 };
  }]));
  const search = options => searchTracks('测试', { catalogProviders, ...options });
  assert.deepEqual((await search()).tracks, ['netease1', 'qq1', 'netease2', 'qq2']);
  assert.deepEqual(calls, ['netease', 'qq']);
  const all = await search({ kugouDiscovery: true, limit: 5 });
  assert.deepEqual(all.tracks, ['netease1', 'qq1', 'kugou1', 'netease2', 'qq2']);
  catalogProviders.kugou = async () => { throw new Error('private'); };
  const failed = await search({ kugouDiscovery: true });
  assert.deepEqual(failed.tracks, ['netease1', 'qq1', 'netease2', 'qq2']);
  assert.equal(failed.platforms[2].state, 'error');
  assert.doesNotMatch(JSON.stringify(failed), /private/);
});

test('Kugou search preserves artist/album navigation and keeps restricted candidates out of anonymous resolution', async () => {
  const search = async changes => (await searchKugou('测试', 1, { fetchImpl: () => result({ ...song, ...changes }) })).tracks[0];
  const restricted = await search({ Privilege: 10 });
  assert.deepEqual(restricted.artists, [{ id: '67', name: '甲' }]);
  assert.equal(restricted.albumId, '45');
  assert.equal(restricted.kugouRestricted, true);
  assert.equal(kugouCandidate(restricted), false);
  assert.equal(kugouCandidate(restricted, { account: true }), true);
  assert.equal(kugouCandidate(restricted, { account: 'yes' }), false);
  for (const patch of [{ Publish: 0 }, { Publish: undefined }, { FileSize: 0 }, { MixSongID: null }, { Privilege: undefined }, { isPrepublish: 1 }]) {
    const track = await search({ Privilege: 10, ...patch });
    assert.equal(kugouCandidate(track, { account: true }), false);
    assert.equal(track.kugouMixId, undefined);
  }
});

test('song links extract only canonical IDs and exact recordings from fixed metadata origins', async () => {
  const share = '我分享了一首歌 ' + linked + '&ref=' + 'private'.repeat(12);
  for (const input of [linked, 'kugou:' + hash, share, 'https://m.kugou.com/share/song.html?hash=' + hash]) {
    assert.equal(kugouLinkHash(input), hash);
  }
  for (const input of [null, 'kugou:12', linked.replace('www.', 'x.'), linked.replace('www.', 'x@www.'),
    linked.replace('/song/', '/songlist/'), linked + '&hash=' + hash, linked + ' ' + linked, linked + 'x']) {
    assert.equal(kugouLinkHash(input), '');
  }
  const calls = [];
  const data = await searchTracks(share, { kugouDiscovery: true, fetchImpl: async url => {
    calls.push(new URL(url).hostname);
    assert.doesNotMatch(url, /private/);
    if (calls.length === 1) return Response.json({ ...metadata, timeLength: 0, fileSize: 0 });
    return result({ ...song, FileHash: 'F'.repeat(32) }, { ...song, Privilege: 10 });
  } });
  assert.deepEqual(calls, ['m.kugou.com', 'songsearch.kugou.com']);
  assert.equal(data.tracks.length, 1);
  assert.equal(data.tracks[0].id, 'kugou:' + hash);
  assert.equal(data.tracks[0].kugouRestricted, true);
  assert.doesNotMatch(JSON.stringify(data.tracks), /private/);
  await assert.rejects(searchKugouLink(hash, { fetchImpl: () => Response.json({ ...metadata, hash: 'F'.repeat(32) }) }), { code: 'KUGOU_PAGE_UNAVAILABLE' });
  const missing = await searchKugouLink(hash, { fetchImpl: url => url.includes('songsearch')
    ? result({ ...song, FileHash: 'F'.repeat(32) }) : Response.json(metadata) });
  assert.equal(missing.tracks[0].sourceId, hash);
  assert.equal(kugouCandidate(missing.tracks[0], { account: true }), false);
});

test('public discovery projects only bounded safe catalog fields, keywords and canonical playlist IDs', async () => {
  const entries = {
    author: { AuthorName: '<em>甲</em>', AuthorId: 67, Avatar: 'https://bad.invalid/private', AudioCount: 10 },
    album: { albumid: 45, albumname: '测试专辑', singer: '甲', img: cover },
    special: { specialid: 12, gid: 'collection_3_123_2_0', specialname: '公开歌单', song_count: 2, nickname: 'private' },
  };
  const callKugou = async (method, params) => {
    if (method === 'search') {
      assert.equal(params.keywords, '甲');
      const row = entries[params.type];
      return { lists: [row, row, null, {}] };
    }
    if (method === 'search_hot') return { list: [{ keywords: [{ keyword: '热词', jumpurl: 'private' }] }] };
    if (method === 'search_suggest') return [{ RecordDatas: [{ HintInfo: '提示' }, { HintInfo: '提示' }] }];
    if (method === 'rank_list') return { info: [{ id: 2, rankid: 8888, rankname: '榜单', album_img_9: cover }] };
    throw new Error('unexpected method');
  };
  for (const [type, id, title] of [['artist', '67', '甲'], ['album', '45', '测试专辑'], ['playlist', 'collection_3_123_2_0', '公开歌单'],
    ['hot', '热词', '热词'], ['suggest', '提示', '提示'], ['charts', '8888', '榜单']]) {
    const { items } = await kugouDiscovery({ type, q: ' 甲 ' }, { callKugou });
    assert.equal(items.length, 1);
    assert.equal(items[0].id, id);
    assert.equal(items[0].title, title);
    assert.doesNotMatch(JSON.stringify(items), /private/);
    const markup = kugouDiscoveryRows(type, items, value => value);
    assert.match(markup, /data-action="kugou-(open|keyword)"/);
    if (type === 'playlist') assert.match(markup, /导入歌单/);
    if (type === 'album') assert.ok(markup.includes(cover));
  }
  for (const query of [{ type: 'constructor' }, { type: 'artist' }, { type: 'playlist', q: '字'.repeat(81) }]) {
    await assert.rejects(kugouDiscovery(query, { callKugou }), { code: 'INVALID_KUGOU_DISCOVERY' });
  }
  await assert.rejects(kugouDiscovery({ type: 'hot' }, { callKugou, signal: AbortSignal.abort() }), { code: 'REQUEST_ABORTED' });
});

const info = { hash, filesize: 3000000, timelength: 201000, extname: 'mp3' };
const artistTrack = {
  audio_name: '测试', author_name: '甲', publish: 1, authors: [{ base: { author_name: '甲', author_id: 67 } }],
  album_id: 45, album_audio_id: 123, album_info: { cover, album_name: '专辑' }, audio_info: info,
  goods_info: { audio_pay_type: 0 }, privilege_download: { privilege_128: 0 },
};
const albumTrack = {
  base: { audio_name: '测试', author_name: '甲', album_id: 45, album_audio_id: 123, is_publish: 1 },
  audio_info: { ...info, duration: 201000 }, copyright: { privilege_128: 0 }, deprecated: { pay_type: 0 },
};

test('artist details use a saved singer ID, validate exact seeds and do not promote previews or unpaid claims', async () => {
  const callKugou = async (method, params) => {
    assert.equal(params.id, '67');
    if (method === 'artist_detail') return { author_name: '甲', author_id: '67', sizable_avatar: cover };
    if (method === 'artist_albums') return [{ album_id: 45, album_name: '专辑', sizable_cover: cover }];
    if (method === 'artist_audios_new') return { total: 20, songs: [
      artistTrack, { ...artistTrack, audio_info: { ...info, hash: 'B'.repeat(32) }, copyright: { trans_param_departed: { hash_offset: {} } } },
      { ...artistTrack, audio_info: { ...info, hash: 'C'.repeat(32) }, goods_info: null },
    ] };
    throw new Error('unexpected method');
  };
  const seed = { platform: 'kugou', title: '测试', artist: '甲', sourceId: hash };
  const page = await readKugouPage({ view: 'artist', seed }, { callKugou, fetchImpl: () => result(song) });
  assert.equal(page.title, '甲');
  assert.equal(page.truncated, true);
  assert.deepEqual(page.albums, [{ id: '45', title: '专辑', cover }]);
  assert.deepEqual(page.tracks.map(track => track.catalogOnly), [false, true, true]);
  assert.deepEqual(page.tracks.map(track => kugouCandidate(track)), [true, false, false]);
  assert.deepEqual(page.tracks.map(track => kugouCandidate(track, { account: true })), [true, true, false]);
  assert.equal(page.tracks[0].duration, 201);
  assert.equal(page.tracks[0].albumId, '45');
  await assert.rejects(readKugouPage({ view: 'artist', seed }, { callKugou, fetchImpl: () => result({ ...song, FileHash: 'E'.repeat(32) }) }), { code: 'KUGOU_PAGE_UNAVAILABLE' });
});

test('album detail paginates in order and rejects other album IDs or missing durations', async () => {
  const pages = [];
  const callKugou = async (method, params) => {
    assert.equal(method, 'album_audios');
    assert.equal(params.pagesize, 50);
    pages.push(params.page);
    const rows = params.page === 1 ? Array.from({ length: 50 }, (_, index) => ({
      ...albumTrack, audio_info: { ...albumTrack.audio_info, hash: String(index).padStart(32, '0') },
    })) : [albumTrack, { ...albumTrack, base: { ...albumTrack.base, album_id: 46 } }, { ...albumTrack, audio_info: {} }];
    return { album_info: { album_id: 45, album_name: '专辑' }, song_data: { song_list: rows, total: 53 } };
  };
  const page = await readKugouPage({ view: 'album', id: '45' }, { callKugou });
  assert.deepEqual(pages, [1, 2]);
  assert.equal(page.tracks.length, 51);
  assert.equal(page.tracks.at(-1).sourceId, hash);
  assert.equal(page.tracks[0].catalogOnly, false);
  assert.equal(page.truncated, true);
  await assert.rejects(readKugouPage({ view: 'album', id: '123' }, { callKugou }), { code: 'KUGOU_PAGE_UNAVAILABLE' });
});

test('chart detail selects the public rankid and refuses an unknown chart', async () => {
  const callKugou = async (method, params) => {
    if (method === 'rank_list') return { info: [{ rankid: 8888, rankname: '热榜' }] };
    assert.equal(method, 'rank_audio');
    assert.equal(params.rankid, '8888');
    return { total: 500, songlist: [{ ...artistTrack, songname: '测试', is_publish: 1,
      deprecated: { pay_type_128: 3 }, audio_info: { hash_128: hash, filesize_128: 3000000, duration_128: 201000, extname: 'mp3' } }] };
  };
  const page = await readKugouPage({ view: 'chart', id: '8888' }, { callKugou });
  assert.equal(page.title, '热榜');
  assert.equal(page.tracks[0].sourceId, hash);
  assert.equal(page.tracks[0].catalogOnly, true);
  assert.equal(page.truncated, true);
  await assert.rejects(readKugouPage({ view: 'chart', id: '2' }, { callKugou }), { code: 'KUGOU_PAGE_UNAVAILABLE' });
});

test('RoomClient drops share parameters and unrelated recordings before adding a song link to search', async t => {
  const client = new RoomClient({
    storage: null, pollInterval: 0, heartbeatInterval: 0, requestTimeout: 0,
    eventSourceFactory: null, eventTarget: null, visibilityTarget: null,
    fetchImpl: async path => {
      const url = new URL(path, 'https://listen.test');
      if (url.pathname === '/api/kugou-discovery') {
        assert.equal(url.searchParams.get('type'), 'hot');
        assert.equal(url.searchParams.has('q'), false);
        return Response.json({ items: [{ id: '甲', title: '甲' }, null] });
      }
      if (url.pathname === '/api/search') {
        assert.equal(url.searchParams.get('q'), 'kugou:' + hash);
        assert.equal(url.searchParams.get('platform'), 'kugou');
        assert.equal(url.searchParams.has('storefront'), false);
        return Response.json({ platforms: [], tracks: [hash, 'F'.repeat(32)].map(sourceId => ({
          sourceId, id: 'kugou:' + sourceId, platform: 'kugou', title: '测试', catalogOnly: true,
        })) });
      }
      return Response.json({ user: { username: '甲' }, kugouDiscovery: true,
        room: { revision: 1, playbackVersion: 1, current: null, queue: [], playing: false, position: 0, votes: [], members: [] },
        playlists: [], favorites: [], history: [], serverTime: Date.now() });
    },
  });
  t.after(() => client.disconnect());
  await client.connect();
  assert.equal(client.getState().kugouDiscovery, true);
  const found = await client.searchTracks('分享 ' + linked + '&from=' + 'private'.repeat(15), { storefront: 'cn' });
  assert.deepEqual(found.tracks.map(track => track.id), ['kugou:' + hash]);
  assert.deepEqual(await client.kugouDiscovery({ type: 'hot', q: 'private' }), { items: [{ id: '甲', title: '甲' }] });
});

test('the authenticated discovery API keeps a restricted album track visible but out of the solo receipt', async t => {
  const { createHandler } = await import('../server/api.js');
  const { LocalD1 } = await import('../server/local-db.js');
  const DB = new LocalD1({ dbPath: ':memory:' });
  t.after(() => DB.close());
  const network = t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected network request'); });
  t.after(() => assert.equal(network.mock.callCount(), 0));
  const env = { DB, ALLOWED_USERNAMES: '甲' };
  const grants = [];
  const handle = createHandler({
    async callKugou(method) {
      if (method === 'search') return { lists: [{ albumid: 45, albumname: '专辑' }] };
      if (method !== 'album_audios') throw new Error('unexpected method');
      return { album_info: { album_name: '专辑', album_id: 45 }, song_data: { total: 2, song_list: [
        { ...albumTrack, audio_info: { ...albumTrack.audio_info, hash: 'A'.repeat(32) }, copyright: { privilege_128: 10 } },
        albumTrack,
      ] } };
    },
    async searchTracks(query, options) {
      assert.equal(options.kugouDiscovery, true);
      const { tracks } = await searchKugou(query, 1, { fetchImpl: () => result(song) });
      return { tracks, platforms: [{ platform: 'kugou', state: 'ok', total: 1 }] };
    },
    async resolveKugou(track) {
      grants.push(track.id);
      const url = 'https://sharefs.kugou.com/209912312359/' + 'a'.repeat(32) + '/v3/' + 'e'.repeat(32) + '/yp/full/test.mp3';
      return { source: 'kugou', kind: 'full', trackId: track.id, url, quality: { label: '酷狗音乐' }, expiresAt: Date.now() + 90_000 };
    },
  });
  let cookie;
  async function request(path, body) {
    const response = await handle(new Request('https://listen.test/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { ...(cookie && { cookie }), ...(body && { origin: 'https://listen.test', 'content-type': 'application/json' }) },
      body: body && JSON.stringify(body),
    }), env);
    if (path === 'login') cookie = response.headers.get('set-cookie').split(';')[0];
    const data = await response.json();
    assert.equal(response.status, 200, JSON.stringify(data));
    assert.doesNotMatch(JSON.stringify(data), /sharefs\.kugou\.com/);
    return data;
  }
  await request('login', { username: '甲' });
  const initial = await request('bootstrap?space=solo');
  assert.equal(initial.kugouDiscovery, true);
  const [found] = (await request('search?platform=all&q=测试')).tracks;
  assert.equal(found.albumId, '45');
  assert.equal(found.catalogOnly, false);
  const { items } = await request('kugou-discovery?type=album&q=测试');
  assert.equal(items[0].id, '45');
  const page = await request('music-page?space=solo&view=album&platform=kugou&catalogId=' + items[0].id);
  assert.deepEqual(page.tracks.map(track => track.catalogOnly), [true, false]);
  assert.deepEqual(grants, []);
  const { room } = await request('room?space=solo', { action: 'play-catalog', pageId: page.pageId,
    currentId: initial.room.current?.id ?? null, playbackVersion: initial.room.playbackVersion });
  assert.deepEqual(grants, ['kugou:' + hash]);
  assert.equal(room.current.id, 'kugou:' + hash);
  assert.deepEqual(room.queue, []);
});
