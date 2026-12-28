import test from 'node:test';
import assert from 'node:assert/strict';
import { createLocalServer } from '../server/local-server.js';
import { resolve } from 'node:path';
import { RoomClient } from '../public/room-client.js';
import { appURL, isCatalogMediaURL, isBilibiliMediaURL } from '../public/app-path.js';
import { catalogSource } from '../public/catalog-sources.js';
import { fetchArtwork, fetchLyrics } from '../server/music-providers.js';
import { searchTracks } from '../server/music-search.js';

test('a saved track from a retired service is rejected before contacting an older backend', async () => {
  let calls = 0;
  const client = new RoomClient({
    storage: null, eventSourceFactory: null, eventTarget: null, visibilityTarget: null,
    fetchImpl: async () => { calls++; throw new Error('unexpected request'); },
  });
  await assert.rejects(client.resolveTrack('apple:42'), { code: 'INVALID_TRACK' });
  assert.equal(calls, 0);
});

const examples = [
  ['kugou', 'ABCDEF0123456789'.repeat(2), 'https://imge.kugou.com/stdmusic/400/20260602/134213141.jpg'],
  ['bodian', '12645', 'https://img3.kuwo.cn/star/albumcover/700/s3s94/93/211513640.jpg'],
];

test('the server refuses a public static root as its private catalog directory', () => {
  assert.throws(() => createLocalServer({ dbPath: ':memory:', env: { TONGPIN_CATALOG_AUDIO_DIR: resolve('public') } }), /静态资源/);
});

for (const [platform, sourceId, cover] of examples) {
  const id = platform + ':' + sourceId;
  const track = { platform, sourceId, id, title: '测试', artist: '甲', cover, duration: 25 };
  test(platform + ' explicit search dispatches only the selected provider, with no fallback on failure', async () => {
    const calls = [];
    if (platform === 'bodian') {
      await assert.rejects(searchTracks('测试', { platform }), { code: 'INVALID_SEARCH_PLATFORM' });
      assert.deepEqual(calls, []);
      return;
    }
    const data = await searchTracks('测试', { platform, fetchImpl: async (url, init) => {
      calls.push(new URL(url).hostname);
      assert.equal(init.headers.Cookie, undefined);
      return Response.json({ code: 402, status: 0 });
    } });
    assert.deepEqual(calls, ['songsearch.kugou.com']);
    assert.equal(data.platforms.length, 1);
    assert.equal(data.platforms[0].state, 'error');
    assert.deepEqual(data.tracks, []);
  });

  test(platform + ' cover proxy revalidates the provider on redirects and blank lyrics do not imply instrumental music', async () => {
    const fetchImpl = async (url, init) => {
      assert.equal(url, cover);
      assert.equal(init.redirect, 'manual');
      assert.equal(init.headers.Referer, catalogSource(platform).referer);
      return new Response('fixture', { headers: { 'Content-Type': 'image/jpeg' } });
    };
    assert.equal((await fetchArtwork(track, { fetchImpl })).contentType, 'image/jpeg');
    await assert.rejects(fetchArtwork(track, { fetchImpl: async () => Response.redirect('https://y.gtimg.cn/no.jpg') }), { code: 'INVALID_ARTWORK_URL' });
    await assert.rejects(fetchArtwork({ ...track, id: 'qq:other' }, { fetchImpl }), { code: 'INVALID_ARTWORK_URL' });
    assert.deepEqual(await fetchLyrics(track, { fetchImpl }), { lrc: '', translation: '', instrumental: false });
  });

  test(platform + ' client accepts canonical IDs only and rejects any non-library audio path', async t => {
    const mediaPath = '/api/catalog/media/' + 'c'.repeat(32);
    const grant = { source: 'catalog-media', mediaPath, kind: 'full' };
    let playback = grant;
    const client = new RoomClient({
      storage: null, pollInterval: 0, heartbeatInterval: 0, requestTimeout: 0,
      eventSourceFactory: null, eventTarget: null, visibilityTarget: null,
      fetchImpl: async path => {
        if (path.includes('/api/search?')) {
          assert.equal(new URL(path, 'https://listen.test').searchParams.get('platform'), platform === 'bodian' ? 'all' : platform);
          return Response.json({ platforms: [{ platform, state: 'ok' }], tracks: [
            { ...track, sourceUrl: 'javascript:invalid', catalogOnly: 0 },
            { ...track, id: platform + ':wrong' }, { ...track, sourceId: '0', id: platform + ':0' },
          ] });
        }
        if (path.includes('/api/resolve?')) return Response.json(playback);
        return Response.json({ user: { username: '甲' }, room: { revision: 1, playbackVersion: 1, current: track,
          queue: [], playing: false, position: 0, votes: [], members: [] }, playlists: [], favorites: [], history: [], serverTime: Date.now() });
      },
    });
    t.after(() => client.disconnect());
    await client.connect();
    if (platform === 'bodian') {
      await assert.rejects(client.searchTracks('测试', { platform }), { code: 'INVALID_SEARCH_PLATFORM' });
      const result = await client.searchTracks('测试');
      assert.deepEqual(result.tracks, []);
      assert.deepEqual(result.platforms, []);
    } else {
      const { tracks } = await client.searchTracks('测试', { platform });
      assert.deepEqual(tracks.map(t => t.id), [id]);
      assert.equal(tracks[0].catalogOnly, true);
      assert.equal(tracks[0].sourceUrl, catalogSource(platform).link(sourceId));
    }
    const result = await client.resolveTrack(id);
    assert.equal(result.url, appURL(mediaPath));
    assert.ok(isCatalogMediaURL(new URL(result.url)));
    assert.ok(!isBilibiliMediaURL(new URL(result.url)));
    for (playback of [{ kind: 'full', url: 'https://invalid.test/audio' }, { ...grant, kind: 'preview' },
      { ...grant, mediaPath: mediaPath.replace('catalog', 'bilibili') },
      { ...grant, mediaPath: 'https://example.invalid' + mediaPath }, { ...grant, mediaPath: mediaPath + '?secret' }]) {
      await assert.rejects(client.resolveTrack(id), { code: 'INVALID_AUDIO_URL' });
    }
    playback = grant;
    await assert.rejects(client.resolveTrack('qq:Test'), { code: 'INVALID_AUDIO_URL' });
  });
}
