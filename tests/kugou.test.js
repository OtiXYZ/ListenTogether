import test from 'node:test';
import assert from 'node:assert/strict';
import { kugouCover, kugouSongURL, normalizeKugouTrack, resolveKugou, searchKugou } from '../server/kugou.js';

const hash = '0123456789ABCDEF0123456789ABCDEF';
const image = 'http://imge.kugou.com/stdmusic/{size}/20261221/20261221200110123456.jpg';
const cover = 'https://imge.kugou.com/stdmusic/400/20261221/20261221200110123456.jpg';
const song = {
  FileHash: hash.toLowerCase(), SongName: ' <em>测试</em> (Live) ', Duration: 222,
  SingerName: '歌手甲、歌手乙', AlbumName: '专辑', Image: image,
  MixSongID: '123', Audioid: 456, HQFileHash: 'F'.repeat(32), Privilege: 8,
  play_url: 'https://private.invalid/', Cookie: 'secret',
};
const success = (lists, total = lists.length) => Response.json({ status: 1, error_code: 0, data: { lists, total } });

test('Kugou uses the anonymous fixed HTTPS song search and returns only canonical metadata', async () => {
  const query = '一首歌 & keyword=其他 #测试';
  const calls = [];
  const result = await searchKugou(query, 3, { fetchImpl: async (url, options) => {
    calls.push({ url: new URL(url), options });
    return success([song], 50);
  } });
  assert.equal(calls.length, 1);
  const { url, options } = calls[0];
  assert.equal(url.origin + url.pathname, 'https://songsearch.kugou.com/song_search_v2');
  assert.deepEqual(Object.fromEntries(url.searchParams), { keyword: query, page: '1', pagesize: '3', platform: 'WebFilter',
    iscorrection: '1', privilege_filter: '0', filter: '10', area_code: '1' });
  assert.equal(options.method, 'GET');
  assert.equal(options.redirect, 'manual');
  assert.deepEqual(options.headers, { Accept: 'application/json' });
  assert.deepEqual(result, { total: 50, tracks: [{
    id: 'kugou:' + hash, platform: 'kugou', sourceId: hash, title: '测试 (Live)',
    artist: '歌手甲、歌手乙', album: '专辑', duration: 222, cover,
    sourceUrl: 'https://www.kugou.com/song/#hash=' + hash,
  }] });
});

test('Kugou deduplicates recording IDs, rejects malformed rows and respects the result limit', async () => {
  const bad = [null, { ...song, SongName: '  ' }, { ...song, FileHash: null }, { ...song, FileHash: [hash] },
    { ...song, FileHash: 'Z'.repeat(32) }, { ...song, FileHash: '123' },
    ...[0, -1, 1.2, 86401, '200', undefined].map(Duration => ({ ...song, Duration }))];
  for (const row of bad) assert.equal(normalizeKugouTrack(row), null);
  const rows = [...bad, song, { ...song, FileHash: hash }, ...['B', 'C'].map(c => ({ ...song, FileHash: c.repeat(32) }))];
  const result = await searchKugou('测试', 2, { fetchImpl: () => success(rows, 0) });
  assert.deepEqual(result.tracks.map(row => row.sourceId), [hash, 'B'.repeat(32)]);
  assert.equal(result.total, null);
  assert.equal(kugouSongURL(hash + '&x=1'), '');
  assert.equal(kugouSongURL([hash]), '');
});

test('Kugou artwork only accepts the known album image origin and path', () => {
  assert.equal(kugouCover(image), cover);
  assert.equal(kugouCover(image.replace('.jpg', '.png')), cover.replace('.jpg', '.png'));
  assert.equal(kugouCover(cover), cover);
  assert.equal(normalizeKugouTrack({ ...song, Image: '', trans_param: { union_cover: image } }).cover, cover);
  for (const value of [null, [cover], cover + '?token=ignored', cover.replace('imge.', 'user@imge.'),
    cover.replace('.com', '.com.invalid'), cover.replace('stdmusic', 'other'), cover.replace('.jpg', '.mp3')]) {
    assert.equal(kugouCover(value), '');
  }
});

test('Kugou distinguishes empty searches from rejection, bad JSON, redirects and oversized responses', async () => {
  assert.deepEqual(await searchKugou('测试', 1, { fetchImpl: () => success([]) }), { tracks: [], total: 0 });
  for (const response of [Response.json({ status: 0, data: { lists: [] } }),
    Response.json({ status: 1, error_code: 401, data: { lists: [] } }),
    Response.json({ status: 1, data: { total: 1 } }), new Response('<html>blocked</html>'),
    Response.redirect('https://private.invalid'), new Response('{}', { headers: { 'content-length': 1024 * 1024 + 1 } })]) {
    await assert.rejects(searchKugou('测试', 2, { fetchImpl: () => response }), { code: 'SEARCH_PROVIDER_UNAVAILABLE' });
  }
});

test('Music-Api cleans entities and falls back to allowed artwork without exposing vendor fields', async () => {
  const row = {
    ...song, SongName: '<b>甲</b> &amp; 乙&nbsp;  (Live)', AlbumName: '&quot;专辑&quot;',
    AlbumImage: 'https://private.invalid/cover.png', Image: image + '?private',
    trans_param: { union_cover: image.replace('.jpg', '.png') }, available: true,
  };
  const result = await searchKugou('测试', 2, { fetchImpl: () => Response.json({ status: 1, data: {
    lists: [{ ...row, Duration: '222', FileHash: 'B'.repeat(32) }, { ...row, FileHash: ['C'.repeat(32)] }, row],
  } }) });
  assert.deepEqual(result, { total: null, tracks: [{
    id: 'kugou:' + hash, platform: 'kugou', sourceId: hash, title: '甲 & 乙 (Live)',
    artist: '歌手甲、歌手乙', album: '"专辑"', duration: 222, cover: cover.replace('.jpg', '.png'),
    sourceUrl: 'https://www.kugou.com/song/#hash=' + hash,
  }] });
});

test('caller cancellation stops a stalled Kugou search', async () => {
  const controller = new AbortController();
  let upstream;
  const search = searchKugou('查找', 2, { signal: controller.signal, fetchImpl: (_, { signal }) => {
    upstream = signal;
    return new Promise(() => {});
  } });
  controller.abort();
  await assert.rejects(search, { code: 'REQUEST_ABORTED' });
  assert.equal(upstream.aborted, true);
});

// Synthetic metadata only. Every resolver call injects its own transport.
const candidate = { ...normalizeKugouTrack(song), kugouFileSize: 3_552_000, kugouMixId: '123' };
const stream = `https://sharefs.kugou.com/209912312359/${'a'.repeat(32)}/v3/${'b'.repeat(32)}/yp/full/test.mp3`;
const grant = {
  url: stream, status: 1, errcode: 0, error_code: 0, pay_type: 0, fail_process: 0,
  privilege: 8, '128privilege': 0, extName: 'mp3', hash: hash.toLowerCase(), req_hash: hash,
  album_audio_id: 123, timeLength: 222, fileSize: 3_552_000, bitRate: 128,
};
const resolveFixture = changes => resolveKugou(candidate, {
  now: () => 1_800_000_000_000, fetchImpl: () => Response.json({ ...grant, ...changes }),
});
const denied = { code: 'AUDIO_UNAVAILABLE', status: 422 };

test('Kugou confirms the complete recording with a single anonymous JSON request', async () => {
  const calls = [];
  const result = await resolveKugou(candidate, {
    now: () => 1_800_000_000_000,
    fetchImpl(url, init) {
      calls.push({ url: new URL(url), init });
      return Response.json({ ...grant, token: 'private', backupUrl: 'https://untrusted.invalid/' });
    },
  });
  assert.equal(calls.length, 1);
  const [{ url, init }] = calls;
  assert.equal(url.origin, 'https://m.kugou.com');
  assert.deepEqual(Object.fromEntries(url.searchParams), { cmd: 'playInfo', hash });
  assert.equal(init.method, 'GET');
  assert.equal(init.redirect, 'manual');
  assert.deepEqual(init.headers, { Accept: 'application/json', Referer: 'https://www.kugou.com/' });
  assert.deepEqual(result, {
    kind: 'full', source: 'kugou', trackId: candidate.id, url: stream,
    quality: { label: '酷狗音乐', format: 'mp3', bitrate: 128_000 }, expiresAt: 1_800_000_060_000,
  });
  const uncertain = await resolveFixture({ album_audio_id: '123', timeLength: 225, bitRate: 320 });
  assert.equal(uncertain.quality.bitrate, undefined);
});

test('Kugou refuses incomplete candidates before transport and treats search rights as provisional', async () => {
  let calls = 0;
  const fetchImpl = () => { calls++; return Response.json(grant); };
  for (const changes of [{ platform: 'qq' }, { id: 'kugou:other' }, { kugouMixId: undefined },
    { kugouMixId: '0123' }, { kugouFileSize: 0 }, { kugouFileSize: '3552000' }, { duration: -1 }]) {
    await assert.rejects(resolveKugou({ ...candidate, ...changes }, { fetchImpl }), denied);
  }
  for (const changes of [{ Privilege: 1 }, { Privilege: 10 }, { Privilege: undefined },
    { PrivilegeType: 2 }, { isPrepublish: 1 }, { Publish: 0 }]) {
    const { tracks } = await searchKugou('测试', 1, { fetchImpl: () => success([{ ...song, FileSize: grant.fileSize, ...changes }]) });
    assert.equal(tracks[0].id, candidate.id);
    await assert.rejects(resolveKugou(tracks[0], { fetchImpl }), denied);
  }
  assert.equal(calls, 0);
});

test('Kugou denies payment, errors, previews, encryption and mismatched recording metadata', async () => {
  for (const changes of [
    { status: 0 }, { status: 2 }, { status: 3 }, { status: 5 }, { errcode: 20028 }, { error_code: 31205 },
    { pay_type: 1 }, { fail_process: 1 }, { privilege: 10 }, { '128privilege': 1 }, { '128privilege': undefined },
    { preview: true }, { is_trial: 1 }, { is_free_part: 1 }, { free_part: 1 }, { is_preview: 1 }, { trial: 1 },
    { en_url: 'unsupported' }, { extName: 'flac' }, { hash: 'A'.repeat(32) }, { req_hash: 'B'.repeat(32) },
    { album_audio_id: 321 }, { album_audio_id: ['123'] }, { hash_offset: { start: 0, end: 30 } },
    { en_hash: hash }, { en_ekey: 'unsupported' }, { fileSize: grant.fileSize - 1 }, { timeLength: 60 }, { timeLength: 226 },
    { timeLength: 0 }, { timeLength: '222' },
  ]) await assert.rejects(resolveFixture(changes), denied, JSON.stringify(changes));
});

test('Kugou rejects unsafe links, unexpected formats and partial-file paths', async () => {
  for (const url of [null, [stream], stream.replace('https:', 'http:'), stream.replace('sharefs', 'user@sharefs'),
    stream.replace('.com/', '.com.invalid/'), stream.replace('.com/', '.com:8443/'), stream + '?extra=1',
    stream + '#part', stream.replace('/full/', '/preview/'), stream.replace('.mp3', '.aac')]) {
    await assert.rejects(resolveFixture({ url }), denied);
  }
});

test('Kugou distinguishes failed metadata transport from caller cancellation and does not retry', async () => {
  for (const response of [Response.redirect('https://untrusted.invalid/'), new Response('not JSON'), new Response(null, { status: 403 })]) {
    let calls = 0;
    await assert.rejects(resolveKugou(candidate, { fetchImpl: () => { calls++; return response; } }),
      { code: 'PROVIDER_UNREACHABLE', status: 502 });
    assert.equal(calls, 1);
  }
  const controller = new AbortController();
  const pending = resolveKugou(candidate, { signal: controller.signal, fetchImpl: () => new Promise(() => {}) });
  controller.abort();
  await assert.rejects(pending, { code: 'REQUEST_ABORTED', status: 499 });
});
