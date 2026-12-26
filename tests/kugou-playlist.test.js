import test from 'node:test';
import assert from 'node:assert/strict';
import { importPlaylist, normalizePlaylistImportInput, parsePlaylistLink, resolvePlaylistInput } from '../server/music-providers.js';

const id = 'collection_3_123_2_0';
const globalKey = 'kugou:' + id;
const share = '分享歌单【测试】 https://t1.kugou.com/abc123V2?tracking=abc，打开酷狗音乐';
const encoded = 'gcid_3zabcdz02f';
const direct = 'https://www.kugou.com/yy/special/single/456.html';
const song = (index, fields = {}) => ({
  hash: index.toString(16).padStart(32, '0'), name: '歌手 - 歌曲 ' + index + ' - 录音室版', singerinfo: [{ name: '歌手' }],
  albuminfo: { name: '专辑', publish: 1 }, timelen: 123650, size: 2000000, mixsongid: 345 + index, privilege: 8,
  cover: 'http://imge.kugou.com/stdmusic/{size}/20241113/12345.jpg', url: 'https://untrusted.invalid',
  ...fields,
});
function page(number = 1, count = 101) {
  const begin_idx = (number - 1) * 100;
  const list_info = { name: '歌单甲', status: 1, is_pri: 0, is_publish: 1, global_collection_id: id, count, list_ver: 3,
    pic: 'http://c1.kgimg.com/custom/{size}/20250212/1234.jpg', intro: 'not for storage' };
  return { count, begin_idx, ...(number === 1 && { list_info }),
    songs: Array.from({ length: Math.min(count - begin_idx, 100) }, (_, i) => song(begin_idx + i + 1)) };
}

test('Kugou canonical links, public ID formats and app shares resolve without saving extra query data', async () => {
  assert.deepEqual(parsePlaylistLink(direct), { platform: 'kugou', id: '456' });
  assert.equal(normalizePlaylistImportInput('https://m.kugou.com/plist/list/456/?foo=1'), 'kugou:456');
  assert.equal(normalizePlaylistImportInput('https://www.kugou.com/songlist/' + encoded + '/'), 'kugou:' + encoded);
  assert.equal(normalizePlaylistImportInput('https://wwwapi.kugou.com/share/zlist.html?uid=123&listid=2&type=0'), globalKey);
  assert.equal(normalizePlaylistImportInput('https://m.kugou.com/share/zlist.html?global_collection_id=' + id), globalKey);
  assert.equal(normalizePlaylistImportInput(share), 'https://t1.kugou.com/abc123V2');
  assert.equal(normalizePlaylistImportInput(globalKey), globalKey);
  let calls = 0;
  const result = await resolvePlaylistInput(share, { fetchImpl: (url, init) => {
    calls++;
    assert.equal(url, 'https://t1.kugou.com/abc123V2');
    assert.equal(init.redirect, 'manual');
    assert.equal(init.headers.Cookie, undefined);
    return Response.redirect('http://activity.kugou.com/share/v-a00a45b0/index.html?specialid=-2147483648&global_specialid=' + id);
  } });
  assert.equal(calls, 1);
  assert.deepEqual(result, { platform: 'kugou', id });
});

test('Kugou rejects non-playlist paths, conflicting IDs and off-platform redirects before following them', async () => {
  for (const input of ['https://www.kugou.com/song/#hash=abcdef', 'https://wwwapi.kugou.com/share/zlist.html?listid=3',
    'https://wwwapi.kugou.com/share/zlist.html?specialid=9&specialid=8',
    'https://wwwapi.kugou.com/share/zlist.html?global_collection_id=' + id + '&global_specialid=999',
    'https://t1.kugou.com.evil.invalid/123456', 'https://user@t1.kugou.com/123456', 'https://t1.kugou.com:8443/123456',
    'https://t1.kugou.com/a/b', 'kugou:0', 'kugou:collection_3_1', 'kugou:gcid_abc/other']) {
    assert.throws(() => parsePlaylistLink(input));
  }
  for (const url of ['https://127.0.0.1/', 'https://music.163.com/playlist?id=4', 'https://www.kugou.com/song/']) {
    let calls = 0;
    await assert.rejects(resolvePlaylistInput(share, { fetchImpl() { calls++; return Response.redirect(url); } }));
    assert.equal(calls, 1);
  }
});

test('Kugou resolves the public mobile and desktop identities and imports the complete ordered list', async () => {
  const requests = [];
  const mobile = { encode_gic: encoded, info: { listinfo: { specialid: 456, is_pri: 0, is_publish: 1 }, comments: ['<3'] } };
  const data = { id: 456, encode_gcid: encoded, global_collection_id: id };
  const result = await importPlaylist('kugou:' + encoded, {
    fetchImpl(url, init) {
      requests.push(url);
      assert.equal(init.redirect, 'manual');
      return new Response(url === direct ? 'var specialInfo = ' + JSON.stringify(data) + ';'
        : '<script> window.$output = ' + JSON.stringify(mobile) + '; </script>');
    },
    async readKugouPlaylistPage(params) {
      requests.push(params.page);
      assert.equal(params.id, id);
      assert.equal(params.pagesize, 100);
      const data = page(params.page);
      if (params.page === 1) {
        data.songs[0].privilege = 10;
        data.songs[1].trans_param = { hash_offset: { start: 0 } };
      }
      return data;
    },
  });
  assert.deepEqual(requests, ['https://m.kugou.com/songlist/' + encoded + '/', direct, 1, 2]);
  assert.equal(result.id, id);
  assert.equal(result.title, '歌单甲');
  assert.equal(result.cover, 'https://c1.kgimg.com/custom/400/20250212/1234.jpg');
  assert.equal(result.total, 101);
  assert.equal(result.partial, false);
  assert.deepEqual(result.tracks.map(t => t.sourceId), Array.from({ length: 101 }, (_, i) => song(i + 1).hash.toUpperCase()));
  for (const track of result.tracks.slice(0, 2)) {
    assert.equal(track.catalogOnly, true);
    assert.equal(track.kugouRestricted, true);
    assert.equal(track.catalogOrigin, undefined);
  }
  const third = result.tracks[2];
  assert.equal(third.title, '歌曲 3 - 录音室版');
  assert.equal(third.album, '专辑');
  assert.equal(third.duration, 124);
  assert.equal(third.kugouMixId, '348');
  assert.equal(third.catalogOrigin, 'kugou');
  assert.equal(third.catalogOnly, false);
  assert.doesNotMatch(JSON.stringify(result), /untrusted|not for storage|hash_offset/);
});

test('Kugou accepts only a matching, published and public list and rejects interrupted or inconsistent pages', async () => {
  for (const fix of [{ global_collection_id: 'collection_3_123_3_0' }, { is_pri: 1 }, { is_publish: 0 },
    { status: 0 }, { deleted: 1 }, { count: 1000 }, { is_drop: 1 }]) {
    const data = page();
    Object.assign(data.list_info, fix);
    await assert.rejects(importPlaylist(globalKey, { readKugouPlaylistPage: () => data }), { code: 'PLAYLIST_UNAVAILABLE' });
  }
  for (const second of [page(), { ...page(2), count: 102 }, { ...page(2), songs: [] }, { ...page(2), list_info: { global_collection_id: 'bad' } }]) {
    await assert.rejects(importPlaylist(globalKey, { readKugouPlaylistPage: o => o.page === 1 ? page() : second }),
      { code: 'PLAYLIST_TRACKS_UNAVAILABLE' });
  }
  await assert.rejects(importPlaylist('kugou:456', {
    fetchImpl: () => new Response('var specialInfo = {"id":455,"global_collection_id":"' + id + '"};'),
    readKugouPlaylistPage: () => assert.fail('wrong playlist'),
  }), { code: 'PLAYLIST_UNAVAILABLE' });
  await assert.rejects(importPlaylist(globalKey, { readKugouPlaylistPage: () => page(1, 0) }), { code: 'PLAYLIST_TRACKS_UNAVAILABLE' });
  await assert.rejects(importPlaylist(globalKey), { code: 'KUGOU_SDK_MISSING' });
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(importPlaylist(globalKey, {
    signal: controller.signal, readKugouPlaylistPage() { calls++; controller.abort(); return page(); },
  }), { code: 'REQUEST_ABORTED' });
  assert.equal(calls, 1);
});

test('Kugou retains the first duplicate and reports missing metadata and the 2000-track cap', async () => {
  const data = page(1, 4);
  data.songs[2] = { ...data.songs[0], name: '重复' };
  data.songs[3].hash = '';
  const short = await importPlaylist(globalKey, { readKugouPlaylistPage: () => data });
  assert.equal(short.tracks.length, 2);
  assert.equal(short.partial, true);
  assert.equal(short.tracks[0].title, '歌曲 1 - 录音室版');
  let calls = 0;
  const long = await importPlaylist(globalKey, { readKugouPlaylistPage(o) { calls++; return page(o.page, 2022); } });
  assert.equal(calls, 20);
  assert.equal(long.tracks.length, 2000);
  assert.equal(long.total, 2022);
  assert.equal(long.partial, true);
  assert.match(long.notes[0], /2000/);
});
