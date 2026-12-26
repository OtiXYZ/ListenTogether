import test from 'node:test';
import assert from 'node:assert/strict';
import { bodianCover, bodianSongURL, normalizeBodianTrack, searchBodian } from '../server/bodian.js';

const cover = 'https://img4.kuwo.cn/star/albumcover/700/s3s94/93/211513640.jpg';
const song = { id: 123, songName: '测试曲 (Live)', name: '测试曲', duration: 251,
  artists: [{ name: '甲' }, { name: '乙' }], artist: '甲&乙', album: '测试专辑', albumPic: cover };
const response = rows => Response.json({ code: 200, data: { resultList: rows, total: rows.length } });

test('Bodian searches only the public catalogue and preserves distinct versions without exposing upstream fields', async () => {
  const requests = [];
  const result = await searchBodian('歌手 & 歌名', 3, { fetchImpl: async (url, init) => {
    requests.push({ url: new URL(url), init });
    return response([{ ...song, payInfo: {}, audios: ['untrusted'], sourceUrl: 'https://invalid.example/' },
      { ...song, id: '124', songName: '', artists: [], artist: '甲' }]);
  } });
  assert.equal(requests.length, 1);
  const [{ url, init }] = requests;
  assert.equal(url.origin + url.pathname, 'https://bd-api.kuwo.cn/api/search/music/list');
  assert.deepEqual(Object.fromEntries(url.searchParams), { keyword: '歌手 & 歌名', pn: '0', rn: '3' });
  assert.deepEqual(init.headers, { Accept: 'application/json', plat: 'h5' });
  assert.equal(init.redirect, 'manual');
  assert.equal(result.total, 2);
  assert.deepEqual(result.tracks[0], {
    id: 'bodian:123', platform: 'bodian', sourceId: '123', title: '测试曲 (Live)',
    artist: '甲 / 乙', album: '测试专辑', duration: 251, cover,
    sourceUrl: 'https://h5app.kuwo.cn/m/bodian/playMusic.html?uid=-1&musicId=123&opusId=',
  });
  assert.equal(result.tracks[1].title, '测试曲');
  assert.equal(result.tracks[1].artist, '甲');
});

test('Bodian deduplicates IDs, rejects malformed rows and limits results', async () => {
  const rows = [null, ...[0, '01', ['123'], '12&x=1', -1, '9'.repeat(21), 2 ** 54].map(id => ({ ...song, id })),
    ...[0, 86401, -5, '1', 0.3].map(duration => ({ ...song, id: 126, duration })),
    { ...song, id: 127, songName: '', name: ' ' }, song, { ...song, id: '123' }, { ...song, id: 124 }, { ...song, id: 125 }];
  const result = await searchBodian('测试', 2, { fetchImpl: async () => response(rows) });
  assert.deepEqual(result.tracks.map(track => track.id), ['bodian:123', 'bodian:124']);
  assert.equal(bodianSongURL('12&x=1'), '');
});

test('Bodian artwork only accepts the observed static CDN paths', () => {
  const hashed = 'https://wimg1.kuwo.cn/b2a1b08d30058f853f99cec5b6471d5d';
  const portrait = 'https://img3.kuwo.cn/star/starheads/700/s4s69/95/3660045463.png';
  assert.equal(bodianCover(cover.replace('https:', 'http:')), cover);
  assert.equal(bodianCover(portrait), portrait);
  assert.equal(bodianCover(hashed), hashed);
  assert.equal(normalizeBodianTrack({ ...song, albumPic: '', albumPic120: cover }).cover, cover);
  for (const bad of [null, cover.replace('img4', 'img4.kuwo.cn@evil'), cover.replace('cn/', 'cn:444/'),
    cover.replace('/star/', '/other/'), cover.replace('.jpg', '.mp3'), cover + '?redirect=abc', hashed + '/other']) {
    assert.equal(bodianCover(bad), '');
  }
});

test('Bodian distinguishes an empty catalogue page from refusal, redirect and caller cancellation', async () => {
  assert.deepEqual(await searchBodian('空', 2, { fetchImpl: async () => response([]) }), { total: 0, tracks: [] });
  for (const res of [Response.json({ code: 402 }), Response.json({ code: 200, data: { resultList: {} } }),
    Response.redirect('https://example.invalid/')]) {
    await assert.rejects(searchBodian('测试', 1, { fetchImpl: async () => res }), { code: 'SEARCH_PROVIDER_UNAVAILABLE' });
  }
  const controller = new AbortController();
  const pending = searchBodian('测试', 1, { fetchImpl: () => new Promise(() => {}), signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { code: 'REQUEST_ABORTED' });
});
