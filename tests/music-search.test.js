import test from 'node:test';
import assert from 'node:assert/strict';
import { SEARCH_TIMEOUT_MS, searchTracks } from '../server/music-search.js';

const net = (id = 123) => ({ id, name: '测试歌曲', duration: 237000, artists: [{ name: '作者' }], album: { name: '专辑', picUrl: 'https://p1.music.126.net/search-cover.jpg' } });
const qq = (mid = '000v8ubl4VVuEb') => ({ mid, title: '测试歌曲', interval: 160, singer: [{ name: '歌手' }], album: { name: '专辑', mid: '000CP9uT2Atfeu' } });
const json = value => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
const netResult = (songs, count = songs.length) => ({ code: 200, result: { songs, songCount: count } });
const qqResult = (songs, count = songs.length) => ({ code: 0, req_0: { code: 0, data: { body: { item_song: { items: songs, total_num: count } }, meta: { ret: 0 } } } });

test('provider release dates and track positions survive search when supplied', async () => {
  const result = await searchTracks('测试', { fetchImpl: async url => url.includes('163.com')
    ? json(netResult([{ ...net(), publishTime:Date.parse('2024-01-01T00:00:00+08:00'), no:7 }]))
    : json(qqResult([{ ...qq(), time_public:'2025-08-09', index_album:4 }])) });
  assert.deepEqual(result.tracks.map(t => [t.releaseYear,t.trackNumber]), [[2024,7],[2025,4]]);
});

test('real song routes use anonymous fixed official Web requests and canonical namespaced metadata', async () => {
  const calls = [];
  const result = await searchTracks('  歌名 & 歌手  ', { limit: 10, fetchImpl: async (url, init) => {
    calls.push([url, init]);
    assert.equal(init.redirect, 'manual');
    assert.equal(Object.hasOwn(init.headers, 'Cookie'), false);
    assert.equal(Object.hasOwn(init.headers, 'X-Real-IP'), false);
    if (url === 'https://music.163.com/api/search/get') {
      assert.equal(init.method, 'POST');
      const form = new URLSearchParams(init.body);
      assert.equal(form.get('s'), '歌名 & 歌手');
      assert.equal(form.get('type'), '1');
      return json(netResult([{ ...net(), fee: 1 }], 100));
    }
    const parsed = new URL(url);
    assert.equal(parsed.origin + parsed.pathname, 'https://u.y.qq.com/cgi-bin/musicu.fcg');
    const payload = JSON.parse(parsed.searchParams.get('data'));
    assert.deepEqual(payload.comm, { uin: 0, format: 'json', ct: 24, cv: 0, g_tk: 5381 });
    assert.equal(payload.req_0.module, 'music.adaptor.SearchAdaptor');
    assert.equal(payload.req_0.method, 'do_search_v2');
    assert.equal(payload.req_0.param.query, '歌名 & 歌手');
    assert.equal(payload.req_0.param.highlight, false);
    return json(qqResult([{ ...qq(), pay: { pay_play: 1, pay_month: 1 } }], 50));
  } });
  assert.equal(calls.length, 2);
  assert.equal(result.query, '歌名 & 歌手');
  assert.deepEqual(result.tracks.map(t => t.id), ['netease:123', 'qq:000v8ubl4VVuEb']);
  assert.deepEqual(result.tracks.map(t => t.vip), [true, true]);
  assert.equal(result.tracks[1].duration, 160);
  assert.equal(result.tracks[0].sourceUrl, 'https://music.163.com/#/song?id=123');
  assert.deepEqual(result.platforms, [{ platform: 'netease', state: 'ok', total: 100 }, { platform: 'qq', state: 'ok', total: 50 }]);
  assert.equal(JSON.stringify(result).includes('musicu.fcg'), false);
});

test('only song regions are accepted; playlists and same-name records on another platform are not merged', async () => {
  const result = await searchTracks('测试', { limit: 3, fetchImpl: async url => {
    if (url.includes('163.com')) return json(netResult([net(1), net(2), net(3)]));
    const body = qqResult([qq(), qq('002uh0ah45GWof')]);
    body.req_0.data.body.item_songlist = { items: [{ id: 'some-playlist', name: '测试歌曲' }] };
    return json(body);
  } });
  assert.deepEqual(result.tracks.map(x => x.id), ['netease:1', 'qq:000v8ubl4VVuEb', 'netease:2']);
  assert.equal(result.tracks.length, 3);
});

test('deduplicates each source and drops malformed IDs, missing durations and non-song suggestions', async () => {
  const result = await searchTracks('歌', { platform: 'netease', fetchImpl: async () => json(netResult([net(), net(), { ...net(0) }, { ...net(124), duration: 0 }, { id: 125, duration: 200000 }, { ...net(126), duration: 100000000 }])) });
  assert.deepEqual(result.tracks.map(x => x.id), ['netease:123']);
});

test('fills missing NetEase search covers in one batch without replacing available metadata', async () => {
  const requests = [];
  const songs = [net(123), { ...net(124), album: { id: 12, name: '无封面字段' } }, { ...net(125), album: { id: 13 } }];
  const result = await searchTracks('歌', { platform: 'netease', fetchImpl: async (url, request) => {
    requests.push(url);
    if (requests.length === 1) return json(netResult(songs));
    const detail = new URL(url);
    assert.equal(detail.origin + detail.pathname, 'https://music.163.com/api/v3/song/detail');
    assert.deepEqual(JSON.parse(detail.searchParams.get('c')), [{ id: '124' }, { id: '125' }]);
    assert.equal(request.method, 'GET');
    assert.equal(Object.hasOwn(request.headers, 'Cookie'), false);
    return json({ code: 200, songs: [
      { id: 125, al: { picUrl: 'https://other.example/ignored.jpg' } },
      { id: 124, name: '不覆盖歌名', fee: 1, al: { picUrl: 'http://p2.music.126.net/detail-cover.jpg' } },
    ] });
  } });
  assert.equal(requests.length, 2);
  assert.deepEqual(result.tracks.map(track => track.cover), ['https://p1.music.126.net/search-cover.jpg', 'https://p2.music.126.net/detail-cover.jpg', '']);
  assert.equal(result.tracks[1].title, songs[1].name);
  assert.equal(result.tracks[1].vip, true);
  const unavailableDetail = await searchTracks('歌', { platform: 'netease', fetchImpl: async url => {
    if (url.includes('/search/')) return json(netResult(songs));
    throw new Error('detail unavailable');
  } });
  assert.equal(unavailableDetail.platforms[0].state, 'ok');
  assert.equal(unavailableDetail.tracks.length, songs.length);
});

test('one unavailable platform preserves the other platform songs and reports a separate honest failure', async () => {
  const result = await searchTracks('歌曲', { fetchImpl: async url => {
    if (url.includes('163.com')) throw new Error('sensitive-upstream-detail');
    return json(qqResult([qq()], 0));
  } });
  assert.equal(result.tracks.length, 1);
  assert.equal(result.tracks[0].platform, 'qq');
  assert.equal(result.platforms[0].state, 'error');
  assert.equal(result.platforms[1].total, null);
  assert.equal(JSON.stringify(result).includes('sensitive-upstream-detail'), false);
});

test('zero songs can be a successful empty result; absent or refused provider response is an error', async () => {
  const empty = await searchTracks('不存在', { platform: 'netease', fetchImpl: async () => json({ code: 200, result: { songCount: 0 } }) });
  assert.deepEqual(empty.tracks, []);
  assert.equal(empty.platforms[0].state, 'ok');
  const emptyQq = await searchTracks('不存在', { platform: 'qq', fetchImpl: async () => json({ code: 0, req_0: { code: 0, data: { body: { item_song: { total_num: 0 } }, meta: { ret: 0 } } } }) });
  assert.deepEqual(emptyQq.platforms, [{ platform: 'qq', state: 'ok', total: 0 }]);
  for (const response of [{}, { code: 301 }, { code: 200, result: { songCount: 20 } }]) {
    const result = await searchTracks('歌', { platform: 'netease', fetchImpl: async () => json(response) });
    assert.equal(result.platforms[0].state, 'error');
  }
  const malformedQq = await searchTracks('歌', { platform: 'qq', fetchImpl: async () => json({ code: 0, req_0: { code: 0, data: { body: {} } } }) });
  assert.equal(malformedQq.platforms[0].state, 'error');
});

test('rejects invalid queries/options before any upstream access and counts Unicode code points', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls++; return json(netResult([])); };
  for (const query of ['', '  ', null, 42, '词\n句', 'x'.repeat(81)]) await assert.rejects(() => searchTracks(query, { fetchImpl }), e => e.code === 'INVALID_SEARCH_QUERY');
  for (const opts of [{ platform: 'playlist' }, { limit: 0 }, { limit: 31 }, { limit: 1.2 }, { limit: '10' }]) await assert.rejects(() => searchTracks('歌', { fetchImpl, ...opts }), e => e.status === 400);
  assert.equal(calls, 0);
  await searchTracks('🎵'.repeat(80), { platform: 'netease', fetchImpl });
  assert.equal(calls, 1);
});

test('refuses redirects, invalid JSON and oversized declared or streamed responses without retry', async () => {
  const responses = [
    () => new Response(null, { status: 302, headers: { location: 'https://private.invalid/' } }),
    () => new Response('<html>blocked</html>'),
    () => new Response('{}', { headers: { 'content-length': String(1024 * 1024 + 1) } }),
    () => new Response(new Uint8Array(1024 * 1024 + 1)),
  ];
  for (const response of responses) {
    let calls = 0;
    const result = await searchTracks('歌', { platform: 'netease', fetchImpl: async () => { calls++; return response(); } });
    assert.equal(calls, 1);
    assert.equal(result.platforms[0].state, 'error');
  }
});

test('caller cancellation stops both providers, including a fetch that ignores cancellation', async () => {
  const controller = new AbortController();
  const signals = [];
  const pending = searchTracks('歌', { signal: controller.signal, fetchImpl: async (_url, init) => { signals.push(init.signal); return new Promise(() => {}); } });
  controller.abort();
  await assert.rejects(pending, e => e.code === 'REQUEST_ABORTED');
  assert.equal(signals.length, 2);
  assert.ok(signals.every(signal => signal.aborted));
});

test('timeout bounds even an uncooperative fetch and a response body stalled after headers', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = searchTracks('歌', { fetchImpl: async url => url.includes('163.com') ? new Promise(() => {}) : new Response(new ReadableStream({ start() {} })) });
  await Promise.resolve();
  await Promise.resolve();
  t.mock.timers.tick(SEARCH_TIMEOUT_MS);
  const result = await pending;
  assert.ok(result.platforms.every(p => p.state === 'error'));
  assert.deepEqual(result.tracks, []);
});

test('a later exact QQ duplicate supplies the missing VIP badge without changing rank or title', async () => {
  const result = await searchTracks('样例', { platform: 'qq', limit: 1, fetchImpl: async () => json(qqResult([
    qq(), { ...qq(), title: 'later', pay: { pay_month: 1, pay_play: 1 } },
  ])) });
  assert.deepEqual(result.tracks.map(t => [t.title, t.vip]), [['测试歌曲', true]]);
});

test('interactive aggregate search interleaves all enabled catalogs and isolates provider failures', async () => {
  const names = ['netease', 'qq', 'kugou', 'bilibili'];
  const catalogProviders = Object.fromEntries(names.map(platform => [platform, async () => {
    if (platform === 'qq') throw new Error('down');
    return { tracks: [1, 2].map(id => ({ platform, id })), total: 2 };
  }]));
  let bodianCalls = 0;
  catalogProviders.bodian = async () => { bodianCalls++; return { tracks: [], total: 0 }; };
  await assert.rejects(searchTracks('测试', { platform: 'bodian', catalogProviders }), { code: 'INVALID_SEARCH_PLATFORM' });
  const result = await searchTracks('测试', { platform: 'all', includeCatalogs: true, includeVideos: true, catalogProviders, limit: 5 });
  assert.equal(bodianCalls, 0);
  assert.deepEqual(result.platforms.map(item => item.platform), names);
  assert.equal(result.platforms[1].state, 'error');
  assert.deepEqual(result.tracks.map(item => item.platform), ['netease', 'kugou', 'bilibili', 'netease', 'kugou']);
  assert.deepEqual((await searchTracks('测试', { catalogProviders })).platforms.map(item => item.platform), ['netease','qq']);
});

test('a slow catalog timing out leaves the other services usable for matching', async () => {
  const deadline = new AbortController();
  const pending = searchTracks('测试', { providerDeadline: deadline.signal, catalogProviders: {
    netease: async () => ({ tracks: [{ id: 'netease:1' }], total: 1 }),
    qq: async (query, limit, { signal }) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(Object.assign(new Error(), { code: 'REQUEST_ABORTED' })), { once: true });
    }),
  } });
  deadline.abort();
  const result = await pending;
  assert.deepEqual(result.tracks, [{ id: 'netease:1' }]);
  assert.deepEqual(result.platforms.map(item => item.state), ['ok', 'error']);
});

test('artist discovery interleaves provider IDs, deduplicates, and only returns public metadata', async () => {
  const result = await searchTracks('歌手', { kind: 'artist', fetchImpl: async (url, init) => {
    if (url.includes('163.com')) {
      assert.equal(new URLSearchParams(init.body).get('type'), '100');
      return json({ code: 200, result: { artists: [
        { name: '甲', id: 42, picUrl: 'http://p1.music.126.net/a.jpg', ignored: 'private' },
        { name: '甲', id: 42 }, { name: '乙', id: 69 }, { name: '无效', id: '0' },
      ] } });
    }
    assert.equal(new URL(url).searchParams.get('key'), '歌手');
    return json({ code:0, data:{ singer:{ itemlist:[
      { name:'甲', mid:'000v8ubl4VVuEb', id:42, pic:'https://outside.invalid/image.jpg' },
      { name:'无效', mid:'../wrong' },
    ] } } });
  } });
  assert.deepEqual(result.items.map(item => [item.platform,item.id,item.title]), [
    ['netease','42','甲'], ['qq','000v8ubl4VVuEb','甲'], ['netease','69','乙'],
  ]);
  assert.equal(result.items[1].cover, '');
  assert.doesNotMatch(JSON.stringify(result), /private|outside\.invalid/);
  assert.equal(result.tracks, undefined);
});

test('album discovery preserves artist credits and can survive an unavailable source', async () => {
  const result = await searchTracks('测试专辑', { kind:'album', fetchImpl: async (url, init) => {
    if (!url.includes('163.com')) throw new Error('offline');
    assert.equal(new URLSearchParams(init.body).get('type'), '10');
    return json({ code:200, result:{ albums:[{ id:123, name:'测试专辑', artist:{ name:'甲' } }] } });
  } });
  assert.equal(result.items[0].subtitle, '甲');
  assert.deepEqual(result.platforms.map(row=>row.state), ['ok','error']);
  const qq = await searchTracks('测试专辑', { platform:'qq', kind:'album', fetchImpl:async () =>
    json({code:0,data:{album:{itemlist:[{name:'首张专辑',mid:'000CP9uT2Atfeu',singer:'乙'}]}}}) });
  assert.equal(qq.items[0].id,'000CP9uT2Atfeu');
  assert.equal(qq.items[0].subtitle,'乙');
});
