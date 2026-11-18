import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchLyrics, fetchArtwork, ProviderError } from '../server/music-providers.js';
import { createHandler } from '../server/api.js';
import { createLocalDatabase } from '../server/local-db.js';

const json = value => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
const track = { id: 'netease:123', platform: 'netease', sourceId: '123', title: '测试歌曲', artist: '测试', duration: 180 };

test('lyric adapter keeps LRC timestamps, translations and line breaks and fetches only official metadata', async () => {
  const calls = [];
  const result = await fetchLyrics(track, { fetchImpl: async (input, init) => {
    calls.push({ input, init });
    return json({ code: 200, lrc: { lyric: '[00:01.20]原创测试一\r\n[00:03.00]原创测试二\u0000' }, tlyric: { lyric: '[00:01.20]Test one' } });
  } });
  assert.deepEqual(result, { lrc: '[00:01.20]原创测试一\n[00:03.00]原创测试二', translation: '[00:01.20]Test one', instrumental: false });
  assert.equal(calls.length, 1);
  const url = new URL(calls[0].input);
  assert.equal(url.origin + url.pathname, 'https://music.163.com/api/song/lyric');
  assert.equal(url.searchParams.get('id'), '123');
  assert.equal(url.searchParams.get('yv'), '-1');
  assert.equal(calls[0].init.redirect, 'manual');
  assert.equal(calls[0].init.headers.Cookie, undefined);
});

test('NetEase returns native word timing alongside the existing line and translation tracks', async () => {
  const lrc = '[00:01.20]今晚风很轻';
  const translation = '[00:01.20]A soft breeze tonight';
  const yrc = '[1200,2120](1200,900,0)今晚(2100,450,0)风(2550,770,0)很轻\n[4080,1120](4080,1120,0)慢慢听';
  const result = await fetchLyrics(track, { fetchImpl: async () => json({
    code: 200,
    lrc: { lyric: lrc },
    tlyric: { lyric: translation },
    yrc: { lyric: '\uFEFF' + yrc.replace('\n', '\r\n') + '\u0000' },
  }) });
  assert.deepEqual(result, { lrc, translation, instrumental: false, wordLyrics: { format: 'yrc', text: yrc } });
});

test('unusable word timing leaves the line display available', async () => {
  const lrc = '[00:01.20]今晚风很轻';
  for (const lyric of ['', 'parse error', '[1200,2120](1200,900,0)(2100,450,0)', '[1200,2120]没有逐词标签']) {
    const result = await fetchLyrics(track, { fetchImpl: async () => json({ code: 200, lrc: { lyric: lrc }, yrc: { lyric } }) });
    assert.deepEqual(result, { lrc, translation: '', instrumental: false });
  }
});

test('NetEase uses native line starts and complete lyric text when plain LRC is missing or blank', async () => {
  const yrc = [
    '{"t":0,"c":[{"tx":"平台元数据"}]}',
    '[61203,2000](61220,310,0)Your (61530,570,0)whole line (62100,1103,0)stays (here)',
    '[65504,400](65504,400,0)',
    '[66501,1000](66501,1000,0)听见',
  ].join('\n');
  const translation = '[01:01.203]保留整句';
  for (const lrc of [undefined, { lyric: ' \r\n\t' }]) {
    const result = await fetchLyrics(track, { fetchImpl: async () => json({
      code: 200, lrc, tlyric: { lyric: translation }, yrc: { lyric: yrc },
    }) });
    assert.deepEqual(result, {
      lrc: '[01:01.203]Your whole line stays (here)\n[01:06.501]听见',
      translation, instrumental: false, wordLyrics: { format: 'yrc', text: yrc },
    });
  }
});

test('lyric adapter distinguishes missing lyrics and instrumental tracks', async () => {
  assert.deepEqual(await fetchLyrics(track, { fetchImpl: async () => json({ code: 200, uncollected: true }) }), { lrc: '', translation: '', instrumental: false });
  for (const body of [{ code: 200, nolyric: true, yrc: { lyric: '[1200,900](1200,900,0)平台占位' } }, { code: 200, lrc: { lyric: '[99:00.00]纯音乐，请欣赏' } }]) {
    assert.deepEqual(await fetchLyrics(track, { fetchImpl: async () => json(body) }), { lrc: '', translation: '', instrumental: true });
  }
});

test('QQ lyrics use the official plain-text endpoint with validated songmid and decoded entities', async () => {
  const result = await fetchLyrics({ platform: 'qq', sourceId: '000v8ubl4VVuEb' }, { fetchImpl: async (input, init) => {
    const url = new URL(input);
    assert.equal(url.origin + url.pathname, 'https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg');
    assert.equal(url.searchParams.get('songmid'), '000v8ubl4VVuEb');
    assert.equal(url.searchParams.get('nobase64'), '1');
    assert.equal(init.headers.Referer, 'https://y.qq.com/');
    assert.equal(init.headers.Cookie, undefined);
    return json({ code: 0, lyric: '[00:01.00]原创 &amp; 测试&#10;[00:02.00]&#x6B4C;词', trans: '[00:01.00]&quot;Translation&quot;' });
  } });
  assert.deepEqual(result, { lrc: '[00:01.00]原创 & 测试\n[00:02.00]歌词', translation: '[00:01.00]"Translation"', instrumental: false });
  for (const sourceId of ['', '123', 'https://evil.test', '000v8ubl4VVuEb&x=1']) {
    await assert.rejects(fetchLyrics({ platform: 'qq', sourceId }, { fetchImpl: () => { throw new Error('must not fetch'); } }), error => error.code === 'INVALID_TRACK');
  }
  await assert.rejects(fetchLyrics({ platform: 'qq', sourceId: '000v8ubl4VVuEb' }, { fetchImpl: async () => json({ code: -1901 }) }), error => error.code === 'LYRICS_UNAVAILABLE');
  assert.deepEqual(await fetchLyrics({ platform: 'qq', sourceId: '000v8ubl4VVuEb' }, { fetchImpl: async () => json({ code: 0, lyric: '[00:00.00]此歌曲为没有填词的纯音乐，请您欣赏' }) }), { lrc: '', translation: '', instrumental: true });
});

test('lyric adapter rejects invalid IDs, provider denial and malformed responses', async () => {
  for (const sourceId of ['0', 'https://evil.test', '1&id=2', '../123']) {
    await assert.rejects(fetchLyrics({ ...track, sourceId }, { fetchImpl: () => { throw new Error('must not fetch'); } }), error => error.code === 'INVALID_TRACK');
  }
  await assert.rejects(fetchLyrics(track, { fetchImpl: async () => json({ code: 403 }) }), error => error.code === 'LYRICS_UNAVAILABLE');
  await assert.rejects(fetchLyrics(track, { fetchImpl: async () => new Response('not json') }), error => error.code === 'PROVIDER_INVALID_RESPONSE');
  await assert.rejects(fetchLyrics(track, { fetchImpl: async () => new Response(null, { status: 503 }) }), error => error.code === 'PROVIDER_HTTP_ERROR');
});

test('lyric fields are bounded and caller cancellation reaches the platform fetch', async () => {
  const result = await fetchLyrics(track, { fetchImpl: async () => json({ code: 200, lrc: { lyric: 'a'.repeat(300_000) } }) });
  assert.equal(result.lrc.length, 256_000);
  const controller = new AbortController();
  const pending = fetchLyrics(track, { signal: controller.signal, fetchImpl: (url, init) => new Promise((resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
  }) });
  controller.abort();
  await assert.rejects(pending, error => error.code === 'REQUEST_ABORTED');
});

function fixture(t, lyricImpl = async () => ({ lrc: '[00:01.00]原创测试', translation: '', instrumental: false }), artworkImpl = async () => ({ bytes: new Uint8Array([137, 80, 78, 71]), contentType: 'image/png' })) {
  const DB = createLocalDatabase({ dbPath: ':memory:' });
  t.after(() => DB.close());
  const calls = [];
  const artworkCalls = [];
  const handle = createHandler({
    fetchLyrics: async (...args) => { calls.push(args); return lyricImpl(...args); },
    fetchArtwork: async (...args) => { artworkCalls.push(args); return artworkImpl(...args); },
    importPlaylist: async () => ({ id: '1', platform: 'netease', title: '测试歌单', tracks: [track], total: 1 }),
  });
  const request = async (path, { cookie, data } = {}) => {
    const response = await handle(new Request(`http://listen.test${path}`, {
      method: data ? 'POST' : 'GET',
      headers: { ...(cookie ? { cookie } : {}), ...(data ? { 'content-type': 'application/json', origin: 'http://listen.test' } : {}) },
      ...(data ? { body: JSON.stringify(data) } : {}),
    }), { DB, ALLOWED_USERNAMES: '柠七,叶舟' });
    return { response, data: response.headers.get('content-type')?.includes('application/json') ? await response.json() : new Uint8Array(await response.arrayBuffer()) };
  };
  const login = async username => (await request('/api/login', { data: { username } })).response.headers.get('set-cookie').split(';')[0];
  const importOwn = cookie => request('/api/playlists/import', { cookie, data: { url: 'netease:1' } });
  return { request, login, importOwn, calls, artworkCalls };
}

test('lyrics require a session and a track known to the listener; arbitrary IDs never fetch', async t => {
  const wordLyrics = { format: 'yrc', text: '[1000,600](1000,600,0)原创测试' };
  const f = fixture(t, async () => ({ lrc: '[00:01.00]原创测试', translation: '', instrumental: false, wordLyrics }));
  assert.equal((await f.request('/api/lyrics?trackId=netease:123')).response.status, 401);
  const alice = await f.login('柠七');
  const bob = await f.login('叶舟');
  await f.importOwn(alice);
  assert.equal((await f.request('/api/lyrics?trackId=netease:123', { cookie: bob })).response.status, 403);
  assert.equal((await f.request('/api/lyrics?trackId=netease:999', { cookie: alice })).response.status, 403);
  assert.equal((await f.request('/api/lyrics', { cookie: alice })).response.status, 400);
  assert.equal(f.calls.length, 0);
  const result = await f.request('/api/lyrics?trackId=netease:123', { cookie: alice });
  assert.equal(result.response.status, 200);
  assert.equal(result.data.lrc, '[00:01.00]原创测试');
  assert.deepEqual(result.data.wordLyrics, wordLyrics);
  assert.equal(result.data.instrumental, false);
  assert.equal(result.response.headers.get('cache-control'), 'no-store');
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0][0].id, 'netease:123');
  assert.ok(f.calls[0][1].signal instanceof AbortSignal);
});

test('current room lyrics are available to another listener and provider errors remain structured', async t => {
  const f = fixture(t, async () => { throw new ProviderError('LYRICS_UNAVAILABLE', '歌词暂不可用。'); });
  const alice = await f.login('柠七');
  const bob = await f.login('叶舟');
  await f.importOwn(alice);
  await f.request('/api/room', { cookie: alice, data: { action: 'enqueue', trackId: track.id } });
  const result = await f.request('/api/lyrics?trackId=netease:123', { cookie: bob });
  assert.equal(result.response.status, 422);
  assert.deepEqual(result.data.error, { code: 'LYRICS_UNAVAILABLE', message: '歌词暂不可用。' });
  assert.equal(f.calls.length, 1);
});

test('artwork proxy only fetches HTTPS official cover hosts and validates every redirect', async () => {
  let calls = 0;
  const fetchImpl = async input => {
    calls++;
    assert.match(input, /^https:\/\/p[12]\.music\.126\.net\//);
    return calls === 1 ? new Response(null, { status: 302, headers: { location: 'https://p2.music.126.net/next.jpg' } }) : new Response(new Uint8Array([255, 216, 255]), { headers: { 'content-type': 'image/jpeg' } });
  };
  const result = await fetchArtwork({ cover: 'https://p1.music.126.net/cover.jpg' }, { fetchImpl });
  assert.equal(result.contentType, 'image/jpeg');
  assert.deepEqual(result.bytes, new Uint8Array([255, 216, 255]));
  assert.equal(calls, 2);
  for (const cover of ['', 'http://p1.music.126.net/cover.jpg', 'https://music.126.net.evil.test/x', 'https://user:pass@y.gtimg.cn/x', 'https://127.0.0.1/x', 'file:///etc/passwd', 'https://y.gtimg.cn:444/x']) {
    await assert.rejects(fetchArtwork({ cover }, { fetchImpl: () => { throw new Error('must not fetch'); } }), error => error.code === 'INVALID_ARTWORK_URL');
  }
  calls = 0;
  await assert.rejects(fetchArtwork({ cover: 'https://y.gtimg.cn/cover.jpg' }, { fetchImpl: async () => {
    calls++;
    return new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/private' } });
  } }), error => error.code === 'INVALID_ARTWORK_URL');
  assert.equal(calls, 1, 'forbidden redirect destination is not fetched');
});

test('artwork proxy fetches a known Bilibili track cover from the official image CDN', async () => {
  const artwork = {
    id: 'bilibili:BV1xx411c7mD-p2', platform: 'bilibili', sourceId: 'BV1xx411c7mD-p2',
    cover: 'https://i0.hdslb.com/bfs/archive/cover.jpg',
  };
  const redirectedCover = 'https://i2.hdslb.com/bfs/archive/cover.webp';
  const fetched = [];
  const result = await fetchArtwork(artwork, { fetchImpl: async (url, request) => {
    fetched.push(url);
    assert.equal(request.redirect, 'manual');
    assert.equal(request.headers.Referer, 'https://www.bilibili.com/');
    assert.equal(request.headers.Cookie, undefined);
    if (fetched.length === 1) {
      return new Response(null, { status: 302, headers: { location: redirectedCover } });
    }
    return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/webp' } });
  } });
  assert.deepEqual(fetched, [artwork.cover, redirectedCover]);
  assert.equal(result.contentType, 'image/webp');
  assert.deepEqual(result.bytes, new Uint8Array([1, 2, 3]));
});

test('Bilibili artwork requires a matching track ID and never follows links outside the HTTPS image CDN', async () => {
  const artwork = {
    id: 'bilibili:BV1xx411c7mD', platform: 'bilibili', sourceId: 'BV1xx411c7mD',
    cover: 'https://i0.hdslb.com/bfs/archive/cover.jpg',
  };
  const invalidCovers = ['http://i1.hdslb.com/cover.jpg', 'https://user@i1.hdslb.com/cover.jpg',
    'https://i1.hdslb.com:444/cover.jpg', 'https://i1.hdslb.com.example.test/cover.jpg',
    'https://api.hdslb.com/cover.jpg', 'https://y.gtimg.cn/cover.jpg'];
  const invalid = [
    { platform: 'qq' }, { id: 'bilibili:BV1xx411c7mD-p3' }, { id: 'bilibili:invalid', sourceId: 'invalid' },
    ...invalidCovers.map(cover => ({ cover })),
  ];
  for (const overrides of invalid) {
    await assert.rejects(fetchArtwork({ ...artwork, ...overrides }, { fetchImpl: () => {
      assert.fail('must not make an outbound request');
    } }), { code: 'INVALID_ARTWORK_URL' });
  }
  const fetched = [];
  await assert.rejects(fetchArtwork(artwork, { fetchImpl: async url => {
    fetched.push(url);
    return new Response(null, { status: 302, headers: { location: 'https://y.gtimg.cn/cover.jpg' } });
  } }), { code: 'INVALID_ARTWORK_URL' });
  assert.deepEqual(fetched, [artwork.cover]);
});

test('artwork proxy rejects SVG/HTML, oversized headers and oversized streams', async () => {
  const artwork = { cover: 'https://y.gtimg.cn/cover.jpg' };
  for (const type of ['image/svg+xml', 'text/html', 'application/octet-stream']) {
    await assert.rejects(fetchArtwork(artwork, { fetchImpl: async () => new Response('<svg/>', { headers: { 'content-type': type } }) }), error => error.code === 'ARTWORK_UNAVAILABLE');
  }
  await assert.rejects(fetchArtwork(artwork, { fetchImpl: async () => new Response(new Uint8Array([1]), { headers: { 'content-type': 'image/jpeg', 'content-length': String(3 * 1024 * 1024) } }) }), error => error.code === 'ARTWORK_UNAVAILABLE');
  let cancelled = false;
  await assert.rejects(fetchArtwork(artwork, { fetchImpl: async () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(2 * 1024 * 1024)); controller.enqueue(new Uint8Array([1])); },
    cancel() { cancelled = true; },
  }), { headers: { 'content-type': 'image/png' } }) }), error => error.code === 'ARTWORK_TOO_LARGE');
  assert.equal(cancelled, true);
});

test('artwork proxy resolves a saved NetEase song with missing search cover from its own official detail', async () => {
  const calls = [];
  const image = new Uint8Array([255, 216, 255]);
  const result = await fetchArtwork({ id: 'netease:123', platform: 'netease', sourceId: '123', cover: '' }, {
    fetchImpl: async (input, request) => {
      calls.push(input);
      assert.equal(Object.hasOwn(request.headers, 'Cookie'), false);
      if (calls.length === 1) {
        const url = new URL(input);
        assert.equal(url.origin + url.pathname, 'https://music.163.com/api/v3/song/detail');
        assert.deepEqual(JSON.parse(url.searchParams.get('c')), [{ id: '123' }]);
        return Response.json({ code: 200, songs: [
          { id: 999, al: { picUrl: 'https://p1.music.126.net/unrelated.jpg' } },
          { id: 123, al: { picUrl: 'http://p1.music.126.net/cover.jpg' } },
        ] });
      }
      assert.equal(input, 'https://p1.music.126.net/cover.jpg');
      return new Response(image, { headers: { 'content-type': 'image/jpg' } });
    },
  });
  assert.equal(calls.length, 2);
  assert.equal(result.contentType, 'image/jpeg');
  assert.deepEqual(result.bytes, image);
});

test('artwork caller cancellation also stops a pending response body', async () => {
  const controller = new AbortController();
  let cancelled = false;
  const pending = fetchArtwork({ cover: 'https://y.gtimg.cn/cover.jpg' }, { signal: controller.signal, fetchImpl: async () => new Response(new ReadableStream({ cancel() { cancelled = true; } }), { headers: { 'content-type': 'image/jpeg' } }) });
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  await assert.rejects(pending, error => error.code === 'REQUEST_ABORTED');
  assert.equal(cancelled, true);
});

test('artwork API requires known track authorization and returns a hardened raw image response', async t => {
  const f = fixture(t);
  assert.equal((await f.request('/api/artwork?trackId=netease:123')).response.status, 401);
  const alice = await f.login('柠七');
  await f.importOwn(alice);
  assert.equal((await f.request('/api/artwork?url=https://y.gtimg.cn/arbitrary.jpg', { cookie: alice })).response.status, 400);
  assert.equal((await f.request('/api/artwork?trackId=netease:999', { cookie: alice })).response.status, 403);
  assert.equal(f.artworkCalls.length, 0);
  const result = await f.request('/api/artwork?trackId=netease:123', { cookie: alice });
  assert.equal(result.response.status, 200);
  assert.equal(result.response.headers.get('content-type'), 'image/png');
  assert.equal(result.response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(result.response.headers.get('cache-control'), 'no-store');
  assert.match(result.response.headers.get('content-security-policy'), /sandbox/);
  assert.deepEqual(result.data, new Uint8Array([137, 80, 78, 71]));
  assert.equal(f.artworkCalls[0][0].id, track.id);
});
