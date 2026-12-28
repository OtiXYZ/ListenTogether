import assert from 'node:assert/strict';
import test from 'node:test';
import { createHandler } from '../server/api.js';
import { LocalD1 } from '../server/local-db.js';

const sources = [
  ['kugou', '0123456789ABCDEF0123456789ABCDEF', 'https://www.kugou.com/song/#hash=0123456789ABCDEF0123456789ABCDEF'],
  ['bodian', '12345678', 'https://h5app.kuwo.cn/m/bodian/playMusic.html?uid=-1&musicId=12345678&opusId='],
];

function fixture(t, platform, sourceId, configured = false) {
  const DB = new LocalD1({ dbPath: ':memory:' });
  t.after(() => DB.close());
  const network = t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected network call'); });
  t.after(() => assert.equal(network.mock.callCount(), 0));
  let now = 1_800_000_000_000;
  const id = platform + ':' + sourceId;
  const track = {
    platform, sourceId, id: 'qq:forged', title: '测试录音', artist: '作者', album: '测试专辑', duration: 96,
    cover: 'https://untrusted.invalid/cover.jpg', sourceUrl: 'https://untrusted.invalid/song',
    requestedBy: '伪造', url: 'https://untrusted.invalid/audio', catalogOnly: false, vip: true,
  };
  const searches = [], streams = [], files = new Set([id]);
  const env = { DB, ALLOWED_USERNAMES: '柠七,叶舟' };
  if (configured) env.CATALOG_LIBRARY = {
    async has(row) { return files.has(row.id); },
    async stream(row, request) {
      streams.push([row.id, request.method, request.headers.get('range')]);
      return new Response(request.method === 'HEAD' ? null : 'demo', { status: request.headers.has('range') ? 206 : 200 });
    },
  };
  const handle = createHandler({
    now: () => now,
    async searchTracks(_, options) {
      searches.push(options.platform);
      const tracks = options.platform === platform
        ? [track, { ...track, sourceId: sourceId + '?x' }, { ...track, duration: 0 }, { ...track, platform: 'qq' }]
        : options.platform === 'all' && platform === 'bodian' ? [track] : [];
      return { tracks, platforms: [{ platform, state: 'ok', total: tracks.length }] };
    },
    async resolveTrack() { throw new Error('catalog must not use the external resolver'); },
    async fetchBilibiliAudio() { throw new Error('catalog must not reach Bilibili'); },
  });
  const request = (path, cookie, { data, method = data ? 'POST' : 'GET', headers } = {}) =>
    handle(new Request('https://listen.test' + path, {
      method, headers: { ...headers, ...(cookie && { cookie }), ...(data && { origin: 'https://listen.test', 'content-type': 'application/json' }) },
      body: data && JSON.stringify(data),
    }), env);
  async function login(username = '柠七') {
    const response = await request('/api/login', null, { data: { username } });
    assert.equal(response.status, 200);
    return response.headers.get('set-cookie').split(';')[0];
  }
  const search = cookie => request('/api/search?q=测试&platform=' + platform, cookie);
  const add = cookie => request('/api/room', cookie, { data: { action: 'enqueue', trackId: id, track, catalogOnly: false } });
  async function saveLegacyFavorite(sourceUrl) {
    const saved = { platform, sourceId, id, title: track.title, artist: track.artist, album: track.album,
      duration: track.duration, sourceUrl, cover: '' };
    await DB.prepare('UPDATE user_library SET favorites_json = ? WHERE username = ?')
      .bind(JSON.stringify([saved]), '柠七').run();
  }
  return { id, request, search, saveLegacyFavorite, searches, login, add, streams, files, advance: ms => { now += ms; } };
}

async function unavailable(response) {
  assert.equal(response.status, 422);
  assert.equal((await response.json()).error.code, 'AUDIO_UNAVAILABLE');
}

for (const [platform, sourceId, sourceUrl] of sources) {
  test(`${platform} search sanitizes metadata and versions cannot promote an unlicensed result`, async t => {
    const f = fixture(t, platform, sourceId);
    assert.equal((await f.search()).status, 401);
    const cookie = await f.login();
    const found = await f.search(cookie);
    if (platform === 'bodian') {
      assert.equal(found.status, 400);
      assert.equal((await found.json()).error.code, 'INVALID_SEARCH_PLATFORM');
      assert.deepEqual(f.searches, []);
      const mixed = await (await f.request('/api/search?q=测试', cookie)).json();
      assert.deepEqual(mixed.tracks, []);
      assert.deepEqual(mixed.platforms, []);
      await f.saveLegacyFavorite(sourceUrl);
    } else {
      assert.equal(found.status, 200);
      const data = await found.json();
      assert.equal(data.platform, platform);
      assert.deepEqual(data.tracks, [{
        id: f.id, platform, sourceId, title: '测试录音', artist: '作者', album: '测试专辑', duration: 96,
        sourceUrl, cover: '', catalogOnly: true,
      }]);
    }
    await unavailable(await f.add(cookie));
    const versions = await f.request('/api/versions?trackId=' + f.id, cookie);
    assert.equal(versions.status, 200);
    const alternatives = (await versions.json()).tracks;
    assert.deepEqual(alternatives.map(row => [row.id, row.availability]), [[f.id, 'unavailable']]);
    assert.deepEqual(f.searches, [platform === 'bodian' ? 'all' : platform, 'all', 'bilibili']);
    await unavailable(await f.add(cookie));
    await unavailable(await f.request('/api/resolve?trackId=' + f.id, cookie));
    const { room } = await (await f.request('/api/room', cookie)).json();
    assert.equal(room.current, null);
    assert.deepEqual(room.queue, []);
  });

  test(`${platform} checks individual files again after a recording leaves the library`, async t => {
    const f = fixture(t, platform, sourceId, true);
    const cookie = await f.login();
    if (platform === 'bodian') await f.saveLegacyFavorite(sourceUrl);
    else assert.equal((await f.search(cookie)).status, 200);
    f.files.delete(f.id);
    await unavailable(await f.add(cookie));
    f.files.add(f.id);
    assert.equal((await f.add(cookie)).status, 200);
    f.files.delete(f.id);
    await unavailable(await f.request('/api/resolve?trackId=' + f.id, cookie));
    if (platform === 'kugou') assert.equal((await (await f.search(cookie)).json()).tracks[0].catalogOnly, true);
    assert.deepEqual(f.streams, []);
  });

  test(`${platform} library playback binds each media handle to its session, route and lifetime`, async t => {
    const f = fixture(t, platform, sourceId, true);
    const cookie = await f.login(), sameName = await f.login(), guest = await f.login('叶舟');
    assert.equal((await f.add(sameName)).status, 403);
    if (platform === 'bodian') {
      await f.saveLegacyFavorite(sourceUrl);
    } else {
      const found = await (await f.search(cookie)).json();
      assert.equal(found.tracks[0].catalogOnly, false);
    }
    const queued = await f.add(cookie);
    assert.equal(queued.status, 200);
    const { room } = await queued.json();
    assert.equal(room.current.id, f.id);
    assert.equal(room.current.sourceUrl, sourceUrl);
    assert.equal(room.current.requestedBy, '柠七');
    assert.doesNotMatch(JSON.stringify(room.current), /untrusted|伪造|forged/);
    const route = '/api/resolve?trackId=' + f.id;
    const response = await f.request(route, cookie);
    assert.equal(response.status, 200);
    const playback = await response.json();
    assert.equal(playback.kind, 'full');
    assert.equal(playback.source, 'catalog-media');
    assert.equal(playback.url, undefined);
    assert.match(playback.mediaPath, /^\/api\/catalog\/media\/[a-f0-9]{32}$/);
    const path = playback.mediaPath;
    assert.equal((await f.request(path)).status, 401);
    assert.equal((await f.request(path, sameName)).status, 404);
    assert.equal((await f.request(path, guest)).status, 404);
    assert.equal((await f.request(path.replace('/catalog/', '/bilibili/'), cookie)).status, 404);
    assert.deepEqual(f.streams, []);
    const ranged = await f.request(path, cookie, { headers: { range: 'bytes=0-3' } });
    assert.equal(ranged.status, 206);
    assert.equal(await ranged.text(), 'demo');
    const other = await (await f.request(route, guest)).json();
    assert.notEqual(other.mediaPath, path);
    assert.equal((await f.request(other.mediaPath, guest, { method: 'HEAD' })).status, 200);
    f.advance(playback.expiresAt - playback.serverTime + 1);
    assert.equal((await f.request(path, cookie)).status, 404);
    assert.deepEqual(f.streams, [[f.id, 'GET', 'bytes=0-3'], [f.id, 'HEAD', null]]);
  });
}
