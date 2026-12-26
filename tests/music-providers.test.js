import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parsePlaylistLink, resolvePlaylistInput, importPlaylist, resolveTrack, qqTrackBadges,
  normalizeNetEaseTrack, normalizeQQTrack, validateAudioUrl, ProviderError, MAX_QQ_IMPORT_TRACKS,
} from '../server/music-providers.js';

const json = body => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
const qqMid = '000v8ubl4VVuEb';

test('parses platform-specific desktop, mobile, hash and copied-share links', () => {
  for (const url of ['https://music.163.com/#/playlist?id=3778678', 'http://music.163.com/playlist?id=3778678', 'https://y.music.163.com/m/playlist?id=3778678', '听听这个歌单 https://music.163.com/playlist?id=3778678']) {
    assert.deepEqual(parsePlaylistLink(url), { platform: 'netease', id: '3778678' });
  }
  for (const url of ['https://y.qq.com/n/ryqq/playlist/9026021335', 'https://y.qq.com/n/ryqq_v2/playlist/9026021335', 'https://y.qq.com/n/yqq/playlist/9026021335.html', 'https://i.y.qq.com/n2/m/share/details/taoge.html?id=9026021335', 'https://i2.y.qq.com/n3/other/pages/details/playlist.html?id=9026021335']) {
    assert.deepEqual(parsePlaylistLink(url), { platform: 'qq', id: '9026021335' });
  }
  assert.deepEqual(parsePlaylistLink('netease:3778678'), { platform: 'netease', id: '3778678' });
});

test('rejects unknown hosts, credentials, non-web schemes, non-playlist URLs and ambiguous IDs', () => {
  for (const url of ['http://127.0.0.1/playlist?id=3', 'file:///etc/passwd', 'https://music.163.com.evil.test/playlist?id=3', 'https://music.163.com@evil.test/playlist?id=3', 'https://user:pass@music.163.com/playlist?id=3', 'https://music.163.com:8080/playlist?id=3', 'https://music.163.com/song?id=3', '3778678']) {
    assert.throws(() => parsePlaylistLink(url), ProviderError);
  }
});

test('expands official short links but refuses a redirect to another host before fetching it', async () => {
  const calls = [];
  const fetchImpl = async url => {
    calls.push(url);
    return new Response(null, { status: 302, headers: { location: 'https://y.qq.com/n/ryqq/playlist/9026021335' } });
  };
  assert.deepEqual(await resolvePlaylistInput('https://c6.y.qq.com/base/fcgi-bin/u?__=sample', { fetchImpl }), { platform: 'qq', id: '9026021335' });
  assert.equal(calls.length, 1);
  await assert.rejects(() => resolvePlaylistInput('https://c.y.qq.com/base/fcgi-bin/u?__=sample', { fetchImpl: async () => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data/' } }) }), error => error.code === 'UNSUPPORTED_PLAYLIST_HOST');
});

test('normalizes both NetEase schemas and QQ schemas into namespaced tracks', () => {
  const net = normalizeNetEaseTrack({ id: 123, name: '歌', dt: 226000, ar: [{ name: '甲' }], al: { name: '专辑', picUrl: 'http://p1.music.126.net/cover.jpg' } });
  assert.equal(net.id, 'netease:123');
  assert.equal(net.duration, 226);
  assert.equal(normalizeNetEaseTrack({ id: 1330348068, dt: 325868 }).duration, 325.868);
  assert.equal(normalizeNetEaseTrack({ id: 1330348068, dt: 0, duration: 325868 }).duration, 325.868);
  assert.equal(net.cover, 'https://p1.music.126.net/cover.jpg');
  assert.equal(normalizeNetEaseTrack({ id: 124, duration: 210000, artists: [{ name: '乙' }], album: { name: '旧版专辑' } }).artist, '乙');
  const qq = normalizeQQTrack({ songmid: qqMid, songname: '歌曲', interval: 160, singer: [{ name: '丙' }], albummid: '000CP9uT2Atfeu' });
  assert.equal(qq.id, `qq:${qqMid}`);
  assert.equal(qq.duration, 160);
  assert.match(qq.cover, /^https:\/\/y\.gtimg\.cn\//);
  assert.equal(normalizeQQTrack({ mid: qqMid, title: '新格式', interval: 1, singer: [], album: { mid: '000CP9uT2Atfeu' } }).title, '新格式');
});

test('only explicit membership playback payment classes mark songs as VIP', () => {
  for (const [fee, vip] of [[1, true], [0, false], [4, false], [8, false], [undefined, undefined], ['1', undefined]]) {
    assert.equal(normalizeNetEaseTrack({ id: 123, fee }).vip, vip);
  }
  for (const [pay, vip] of [
    [{ pay_play: 1, pay_month: 1 }, true],
    [{ payplay: 1, paytrackmouth: 1 }, true],
    [{ pay_play: 0, pay_month: 1, pay_down: 1 }, false],
    [{ pay_play: 1, pay_month: 0, price_album: 200 }, false],
    [{ pay_month: 1, pay_down: 1 }, undefined],
    [{}, undefined],
  ]) {
    assert.equal(normalizeQQTrack({ songInfo: { mid: qqMid, pay, file: { size_flac: 5000 } } }).vip, vip);
  }
});

test('official QQ song detail can report a VIP classification even when no source is issued', async () => {
  const observed = [];
  await assert.rejects(() => resolveTrack({ platform: 'qq', sourceId: qqMid }, {
    onTrackVip: vip => observed.push(vip),
    fetchImpl: async () => json({ code: 0, req_0: { code: 0, data: {
      track_info: { mid: qqMid, pay: { pay_play: 1, pay_month: 1 } },
    } } }),
  }), error => {
    assert.equal(error.code, 'AUDIO_UNAVAILABLE');
    assert.deepEqual(error.playback, { resolveStage: 'audio-format', platformLogin: 'missing', requestedQuality: 'auto' });
    return true;
  });
  assert.deepEqual(observed, [true]);
});

test('imports NetEase public metadata and reports an honestly incomplete result', async () => {
  const result = await importPlaylist('netease:3778678', { fetchImpl: async url => {
    assert.match(url, /^https:\/\/music\.163\.com\/api\//);
    return url.includes('playlist') ? json({ code: 200, playlist: { name: '歌单', trackCount: 3, trackIds: [{id:1},{id:2},{id:3}], tracks: [{id:1,name:'一',fee:1}] } }) : json({ code: 200, songs: [{id:2,name:'二',fee:8}] });
  } });
  assert.equal(result.tracks.length, 2);
  assert.equal(result.total, 3);
  assert.equal(result.partial, true);
  assert.equal(result.tracks[1].id, 'netease:2');
  assert.deepEqual(result.tracks.map(track => track.vip), [true, false]);
  assert.ok(result.notes.length);
});

const neteaseIds = count => Array.from({ length: count }, (_, index) => ({ id: 9000000 - index }));
const detailIds = url => JSON.parse(new URL(url).searchParams.get('c')).map(row => Number(row.id));

test('imports 2,000 NetEase tracks in playlist order when only ten are embedded', async () => {
  const trackIds = neteaseIds(2_000);
  const requested = [];
  let active = 0, peak = 0;
  const playlist = { trackIds, tracks: trackIds.slice(0, 10), trackCount: trackIds.length };
  const result = await importPlaylist('netease:123', { fetchImpl: async url => {
    if (url.includes('/playlist/')) return json({ code: 200, playlist });
    const ids = detailIds(url);
    requested.push(ids);
    peak = Math.max(peak, ++active);
    await Promise.resolve();
    active--;
    return json({ code: 200, songs: ids.map(id => ({ id })).reverse() });
  } });
  assert.ok(peak > 1 && peak <= 3);
  assert.ok(requested.every(batch => batch.length <= 100));
  assert.deepEqual(requested.flat(), trackIds.slice(10).map(track => track.id));
  assert.deepEqual(result.tracks.map(track => track.sourceId), trackIds.map(track => String(track.id)));
  assert.equal(result.total, 2_000);
  assert.equal(result.partial, false);
  assert.deepEqual(result.notes, []);
});

test('bounds NetEase detail requests and reports the full total even without a track count', async () => {
  const trackIds = neteaseIds(2_001);
  for (const playlist of [{ trackIds, tracks: trackIds.slice(0, 500) }, { tracks: trackIds }]) {
    const requested = [];
    const result = await importPlaylist('netease:123', { fetchImpl: async url => {
      if (url.includes('/playlist/')) return json({ code: 200, playlist });
      const ids = detailIds(url);
      requested.push(...ids);
      return json({ code: 200, songs: ids.map(id => ({ id })) });
    } });
    assert.deepEqual(requested, trackIds.slice(playlist.tracks.length, 2_000).map(track => track.id));
    assert.equal(result.tracks.length, 2_000);
    assert.equal(result.tracks.at(-1).sourceId, String(trackIds[1_999].id));
    assert.equal(result.total, 2_001);
    assert.equal(result.partial, true);
    assert.match(result.notes[0], /2000.*2001.*最多导入 2000/);
  }
});

test('a failed NetEase batch retains the ordered prefix and cancellation never saves a partial import', async () => {
  const trackIds = neteaseIds(1_000);
  const playlist = { trackIds, tracks: trackIds.slice(0, 500) };
  const controller = new AbortController();
  const fetchImpl = async url => {
    if (url.includes('/playlist/')) return json({ code: 200, playlist });
    const ids = detailIds(url);
    if (ids[0] === trackIds[600].id) {
      if (cancel) controller.abort();
      return new Response(null, { status: 503 });
    }
    return json({ code: 200, songs: ids.map(id => ({ id })) });
  };
  let cancel = false;
  const options = { signal: controller.signal, fetchImpl };
  const result = await importPlaylist('netease:123', options);
  assert.deepEqual(result.tracks.map(track => track.sourceId), trackIds.slice(0, 600).map(track => String(track.id)));
  assert.equal(result.total, 1_000);
  assert.equal(result.partial, true);
  cancel = true;
  await assert.rejects(() => importPlaylist('netease:123', options), error => error.code === 'REQUEST_ABORTED');
});

const qqSongs = count => Array.from({ length: count }, (_, index) => ({
  songmid: `0000000000${String(index).padStart(4, '0')}`, songname: String(index),
}));
const qqLegacyPlaylist = (songlist, total_song_num) => json({ code: 0, cdlist: [{ dissname: 'QQ歌单', songlist, total_song_num }] });
const qqPlaylistPage = (songlist, total_song_num, hasmore) => json({
  code: 0, req_0: { code: 0, data: { code: 0, dirinfo: { id: 9026021335, title: 'QQ歌单' }, songlist, total_song_num, hasmore } },
});

test('imports all 856 QQ songs in source order with one call when the response is complete', async () => {
  const songs = qqSongs(856);
  let calls = 0;
  const result = await importPlaylist('qq:9026021335', { fetchImpl: async () => {
    calls++;
    return qqLegacyPlaylist(songs, songs.length);
  } });
  assert.equal(calls, 1);
  assert.deepEqual(result.tracks.map(track => track.sourceId), songs.map(track => track.songmid));
  assert.equal(result.partial, false);
  assert.equal(result.total, 856);
});

test('fills a truncated QQ response with ordered pages and no overlap duplicates', async () => {
  const songs = qqSongs(701);
  const offsets = [];
  const result = await importPlaylist('qq:9026021335', { fetchImpl: async (url, options) => {
    if (url.startsWith('https://c.y.qq.com/')) return qqLegacyPlaylist(songs.slice(0, 500), songs.length);
    assert.equal(url, 'https://u.y.qq.com/cgi-bin/musicu.fcg');
    assert.equal(options.method, 'POST');
    const { disstid, song_begin, song_num } = JSON.parse(options.body).req_0.param;
    assert.equal(disstid, 9026021335);
    offsets.push(song_begin);
    const end = song_begin + song_num;
    return qqPlaylistPage(songs.slice(song_begin, end), songs.length, Number(end < songs.length));
  } });
  assert.deepEqual(offsets, [499, 598, 697]);
  assert.deepEqual(result.tracks.map(track => track.sourceId), songs.map(track => track.songmid));
  assert.equal(result.partial, false);
  assert.equal(result.total, 701);
});

test('keeps a QQ prefix and reports missing songs when a later page repeats', async () => {
  const songs = qqSongs(700);
  let pageCount = 0;
  const result = await importPlaylist('qq:9026021335', { fetchImpl: async url => {
    if (url.startsWith('https://c.y.qq.com/')) return qqLegacyPlaylist(songs.slice(0, 500), songs.length);
    pageCount++;
    return qqPlaylistPage(songs.slice(499, 599), songs.length, 1);
  } });
  assert.equal(pageCount, 2);
  assert.deepEqual(result.tracks.map(track => track.sourceId), songs.slice(0, 599).map(track => track.songmid));
  assert.equal(result.partial, true);
  assert.equal(result.total, 700);
});

test('recovers a QQ playlist from the page endpoint when the legacy endpoint fails', async () => {
  const songs = qqSongs(3);
  const result = await importPlaylist('qq:9026021335', { fetchImpl: async url =>
    url.startsWith('https://c.y.qq.com/') ? new Response(null, { status: 502 }) : qqPlaylistPage(songs, songs.length, 0),
  });
  assert.equal(result.title, 'QQ歌单');
  assert.deepEqual(result.tracks.map(track => track.sourceId), songs.map(track => track.songmid));
  assert.equal(result.partial, false);
});

test('bounds a complete upstream QQ response to the local cap', async () => {
  const songs = qqSongs(MAX_QQ_IMPORT_TRACKS + 10);
  const result = await importPlaylist('qq:9026021335', { fetchImpl: async url => {
    assert.match(url, /^https:\/\/c\.y\.qq\.com\//);
    return qqLegacyPlaylist(songs, songs.length);
  } });
  assert.equal(result.tracks.length, MAX_QQ_IMPORT_TRACKS);
  assert.equal(result.partial, true);
  assert.equal(result.total, songs.length);
});

test('audio URLs only allow the platforms CDN hosts and always use HTTPS', () => {
  assert.equal(validateAudioUrl('http://m10.music.126.net/track.mp3?x=y','netease'), 'https://m10.music.126.net/track.mp3?x=y');
  assert.equal(validateAudioUrl('http://aqqmusic.tc.qq.com/a.m4a','qq'), 'https://aqqmusic.tc.qq.com/a.m4a');
  for (const url of ['https://evil.test/track.mp3','https://m10.music.126.net.evil.test/track.mp3','https://user:pass@m10.music.126.net/track.mp3','https://127.0.0.1/file','data:audio/mpeg,test']) assert.throws(() => validateAudioUrl(url,'netease'), ProviderError);
});

test('NetEase resolver exposes preview status and never fetches audio', async () => {
  const calls = [];
  const result = await resolveTrack({platform:'netease',sourceId:'123'}, { fetchImpl: async url => {
    calls.push(url);
    return json({code:200,data:[{id:123,url:'http://m10.music.126.net/a.mp3',code:200,fee:1,expi:1200,freeTrialInfo:{start:30000,end:60000}}]});
  } });
  assert.equal(result.kind, 'preview');
  assert.equal(result.preview.start, 30000);
  assert.match(result.url, /^https:/);
  assert.equal(calls.length, 5);
  assert.ok(calls.every(url => /^https:\/\/music\.163\.com\/api\/song\/enhance\/player\/url\/v1\?/.test(url)));
});

test('QQ resolver refuses test-file fallback when requested song has no purl', async () => {
  await assert.rejects(() => resolveTrack({platform:'qq',sourceId:qqMid}, { fetchImpl: async url => {
    const req = JSON.parse(new URL(url).searchParams.get('data')).req_0;
    if (req.module === 'music.pf_song_detail_svr') return json({code:0,req_0:{code:0,data:{track_info:{mid:qqMid,pay:{pay_play:0},file:{media_mid:qqMid,size_96aac:1000}}}}});
    return json({code:0,req_0:{code:0,data:{sip:['http://aqqmusic.tc.qq.com/'],testfilewifi:'a-real-but-different-song.m4a',midurlinfo:[{songmid:qqMid,filename:req.param.filename[0],purl:''}]}}});
  } }), error => {
    assert.equal(error.code, 'AUDIO_UNAVAILABLE');
    assert.deepEqual(error.playback, { resolveStage: 'audio-url', platformLogin: 'missing', requestedQuality: 'auto' });
    assert.match(error.publicMessage, /未使用 QQ 音乐账号/);
    return true;
  });
});

test('QQ source refusal distinguishes attached login and unavailable metadata from missing authorization data', async () => {
  const song = { mid: qqMid, pay: { pay_play: 1, pay_month: 1 }, file: { media_mid: qqMid, size_128mp3: 1000 } };
  for (const [cookie, playback, message] of [
    ['uin=123; qqmusic_key=fixture-secret', { resolveStage: 'audio-url', platformLogin: 'attached' }, /已带上 QQ 音乐登录信息/],
    ['uin=123', { resolveStage: 'audio-url', platformLogin: 'incomplete' }, /缺少完整的 QQ 音乐登录信息/],
    [undefined, { resolveStage: 'track-details', platformLogin: 'missing' }, /没有返回这首歌的资料/],
  ]) {
    const fetchImpl = async url => {
      const { req_0: request } = JSON.parse(new URL(url).searchParams.get('data'));
      const metadata = request.method === 'get_song_detail_yqq';
      return json({ code: 0, req_0: { code: 0, data: metadata && cookie ? { track_info: song } : {} } });
    };
    await assert.rejects(resolveTrack({ platform: 'qq', sourceId: qqMid }, { cookie, fetchImpl, quality: 'standard' }), error => {
      assert.equal(error.status, 422);
      assert.equal(error.code, 'AUDIO_UNAVAILABLE');
      assert.deepEqual(error.playback, { ...playback, requestedQuality: 'standard' });
      assert.equal(error.publicMessage.includes('VIP'), playback.resolveStage === 'audio-url');
      assert.match(error.publicMessage, message);
      assert.doesNotMatch(JSON.stringify(error), /fixture-secret|会员|地区/);
      return true;
    });
  }
});

test('QQ resolver uses only the requested song and trusted CDN, never fetching its bytes', async () => {
  const calls = [];
  const result = await resolveTrack({platform:'qq',sourceId:qqMid}, { fetchImpl: async url => {
    calls.push(url);
    const req = JSON.parse(new URL(url).searchParams.get('data')).req_0;
    if (req.module === 'music.pf_song_detail_svr') return json({code:0,req_0:{code:0,data:{track_info:{mid:qqMid,pay:{pay_play:0},file:{media_mid:qqMid,size_96aac:1000}}}}});
    const filename = req.param.filename[0];
    return json({code:0,req_0:{code:0,data:{sip:['http://aqqmusic.tc.qq.com/'],expiration:1200,midurlinfo:[{songmid:'wrong-song',filename,purl:filename+'?wrong=1'},{songmid:qqMid,filename,purl:filename+'?key=public',pneedbuy:0}]}}});
  } });
  assert.equal(result.url, `https://aqqmusic.tc.qq.com/C400${qqMid}.m4a?key=public`);
  assert.equal(result.kind, 'full');
  assert.equal(calls.length, 2);
  assert.match(calls[0], /^https:\/\/u\.y\.qq\.com\/cgi-bin\//);
});

test('platform restriction or malformed metadata returns a structured failure', async () => {
  await assert.rejects(() => resolveTrack({platform:'netease',sourceId:'123'}, {fetchImpl:async()=>json({data:[{id:123,url:null,code:404}]})}), error => error.code === 'AUDIO_UNAVAILABLE' && error.status === 422);
  await assert.rejects(() => importPlaylist('netease:3778678', {fetchImpl:async()=>new Response('<html>blocked</html>')}), error => error.code === 'PROVIDER_INVALID_RESPONSE');
  await assert.rejects(() => importPlaylist('qq:9026021335', {fetchImpl:async()=>json({code:1000})}), error => error.code === 'PLAYLIST_UNAVAILABLE');
});

test('QQ legacy pages merge only explicit same-recording VIP flags, including the overlap', async () => {
  const songs = qqSongs(3);
  const pay = { payplay: '1', paytrackmouth: '1' };
  const result = await importPlaylist('qq:9026021335', { fetchImpl: async url => url.startsWith('https://c.y.qq.com/')
    ? qqLegacyPlaylist([{ ...songs[0], pay }, songs[1]], 3)
    : qqPlaylistPage([{ songInfo: songs[1], pay }, { ...songs[2], pay: { ...pay, payplay: '0' } }], 3, 0) });
  assert.deepEqual(result.tracks.map(t => t.vip), [true, true, false]);
  assert.equal(normalizeQQTrack({ songInfo: songs[0], mid: songs[1].songmid, pay }).vip, undefined);
  assert.equal(normalizeQQTrack({ ...songs[2], pay: { payplay: true, paytrackmouth: 1 } }).vip, undefined);
});

test('public QQ badge lookup never associates a returned row by position or treats a paid download as VIP playback', async () => {
  const mids = ['0008rnAh3oSbcW', '003qMC8008jjsf', '001JDpFf3n8gui', '003kQ9MH3qpikS', 'missing000001'];
  const ids = mids.map(id => 'qq:' + id);
  const flags = await qqTrackBadges(ids, { fetchImpl: async (url, init) => {
    assert.equal(url, 'https://u.y.qq.com/cgi-bin/musicu.fcg');
    const request = JSON.parse(init.body).req_0;
    assert.equal(request.method, 'CgiGetTrackInfo');
    assert.deepEqual(request.param.mids, mids);
    assert.equal(new Headers(init.headers).has('cookie'), false);
    const pay = { pay_play: 1, pay_month: 1, pay_down: 1 };
    return json({ code: 0, req_0: { code: 0, data: { tracks: [
      { mid: mids[3], pay: { ...pay, pay_play: 0 } }, { mid: 'other0000000', pay },
      { mid: mids[4], pay: { pay_down: 1 } }, ...mids.slice(0, 3).toReversed().map(mid => ({ mid, pay })),
    ] } } });
  } });
  assert.deepEqual(ids.map(id => flags.get(id)), [true, true, true, false, undefined]);
  assert.equal(flags.size, 4);
});
