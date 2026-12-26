import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import test from 'node:test';
import { appleMusicLinkId, isAppleMusicLink } from '../public/apple-music-link.js';
import { createHandler } from '../server/api.js';
import { LocalD1 } from '../server/local-db.js';
import { localMusicEnvironment } from '../server/local-server.js';
import { fetchArtwork } from '../server/music-providers.js';
import {
  appleArtworkURL, appleDeveloperToken, appleMusicConfigured, appleTokenExpiresAt, searchAppleMusic,
} from '../server/apple-music.js';

const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const env = {
  APPLE_MUSIC_TEAM_ID: 'TEAM123456', APPLE_MUSIC_KEY_ID: 'MUSIC12345',
  APPLE_MUSIC_PRIVATE_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }).replaceAll('\n', '\\n'),
  PUBLIC_ORIGIN: 'https://example.com/', PUBLIC_MUSIC_ORIGIN: 'https://music.example.com',
};
const parse = value => JSON.parse(Buffer.from(value, 'base64url').toString());
const song = (id, fields) => ({
  type: 'songs', id, attributes: {
    name: ' 例曲 ', artistName: '歌手', albumName: '专辑', durationInMillis: 215340,
    artwork: { url: 'https://is1-ssl.mzstatic.com/image/thumb/test/{w}x{h}bb.jpg' },
    isrc: 'CNABC2600001', playParams: { kind: 'song', id },
    previews: [{ url: 'https://private.example/preview' }], ...fields,
  },
});

test('MusicKit web token uses ES256, expires after 12 hours and binds configured web origins', async () => {
  const configured = localMusicEnvironment({ configPath: new URL('./missing-apple-config.env', import.meta.url), environment: env });
  assert.equal(appleMusicConfigured(configured), true);
  const token = await appleDeveloperToken(configured);
  const [header, payload, signature] = token.split('.');
  assert.deepEqual(parse(header), { alg: 'ES256', kid: env.APPLE_MUSIC_KEY_ID });
  const claims = parse(payload);
  assert.equal(claims.iss, env.APPLE_MUSIC_TEAM_ID);
  assert.deepEqual(claims.origin, ['https://example.com', 'https://music.example.com']);
  assert.equal(claims.exp - claims.iat, 12 * 60 * 60);
  assert.equal(appleTokenExpiresAt(token), claims.exp * 1000);
  assert.equal(verify('sha256', Buffer.from(header + '.' + payload), {
    key: publicKey, dsaEncoding: 'ieee-p1363',
  }, Buffer.from(signature, 'base64url')), true);
  assert.equal(await appleDeveloperToken({ APPLE_MUSIC_DEVELOPER_TOKEN: token }), token);
});

test('missing, invalid and expired credentials fail before contacting Apple and expose no secrets', async () => {
  assert.equal(appleMusicConfigured({}), false);
  await assert.rejects(appleDeveloperToken({}), { code: 'APPLE_MUSIC_NOT_CONFIGURED', status: 503 });
  const [header, payload, signature] = (await appleDeveloperToken(env)).split('.');
  const expired = Buffer.from(JSON.stringify({ ...parse(payload), exp: 1 })).toString('base64url');
  let requests = 0;
  for (const config of [
    { APPLE_MUSIC_PRIVATE_KEY: 'bad-key-secret' },
    { APPLE_MUSIC_DEVELOPER_TOKEN: 'mistaken-secret' },
    { APPLE_MUSIC_DEVELOPER_TOKEN: [header, expired, signature].join('.') },
  ]) {
    await assert.rejects(searchAppleMusic('歌', { env: { ...env, ...config }, fetchImpl: () => requests++ }), error => {
      assert.equal(error.code, 'APPLE_MUSIC_CONFIG_INVALID');
      assert.equal(error.status, 503);
      assert.doesNotMatch(JSON.stringify(error), /secret|PRIVATE KEY/);
      return true;
    });
  }
  assert.equal(requests, 0);
});

test('catalog search uses only a server token, respects the storefront and excludes previews and duplicates', async () => {
  const rows = [
    song('123'), song('123'), song('124', { playParams: undefined }), song('125', { durationInMillis: 0 }),
    song('126', { playParams: { kind: 'song', id: '127' } }), song('abc'), { ...song('128'), type: 'music-videos' },
  ];
  const result = await searchAppleMusic(' 例曲 & 歌手 ', { env, storefront: 'HK', limit: 30, fetchImpl: async (url, init) => {
    const request = new URL(url);
    assert.equal(request.origin + request.pathname, 'https://api.music.apple.com/v1/catalog/hk/search');
    assert.deepEqual(Object.fromEntries(request.searchParams), { term: '例曲 & 歌手', types: 'songs', limit: '25' });
    assert.equal(init.redirect, 'manual');
    assert.equal(init.headers.Cookie, undefined);
    assert.equal(init.headers['Music-User-Token'], undefined);
    assert.match(init.headers.Authorization, /^Bearer /);
    assert.equal(parse(init.headers.Authorization.split('.')[1]).origin, undefined);
    return Response.json({ results: { songs: { data: rows } } });
  } });
  assert.deepEqual(result.platforms, [{ platform: 'apple', state: 'ok', total: null }]);
  assert.deepEqual(result.tracks, [{
    id: 'apple:123', sourceId: '123', platform: 'apple', storefront: 'hk', isrc: 'CNABC2600001',
    title: '例曲', artist: '歌手', album: '专辑', duration: 215.34,
    cover: 'https://is1-ssl.mzstatic.com/image/thumb/test/600x600bb.jpg',
    sourceUrl: 'https://music.apple.com/hk/song/123',
  }]);
});

test('Apple Music shares distinguish song IDs from album IDs and reject ambiguous or malformed links locally', async () => {
  const root = 'https://music.apple.com/us/';
  const single = root + 'song/123';
  const album = root + 'album/456?i=123';
  for (const input of [
    'apple:123', ' APPLE:123 ', single, album, root + 'song/歌曲/123/?l=zh-Hans',
    '分享给你（' + single + '）', '听听这首：' + album + '。', '曲名\r\n歌手\r\n' + album,
    root + 'album/%E6%AD%8C/456?l=zh-Hans&i=123&at=abc#detail',
  ]) {
    assert.equal(isAppleMusicLink(input), true);
    assert.equal(appleMusicLinkId(input), '123');
  }
  assert.equal(appleMusicLinkId('apple:12345678912345678901'), '12345678912345678901');
  for (const input of [null, '123', 'Apple Music', 'An Apple']) {
    assert.equal(isAppleMusicLink(input), false);
    assert.equal(appleMusicLinkId(input), '');
  }
  let requests = 0;
  for (const input of [
    'apple:0', 'apple:0123', 'apple:123456789123456789012', 'apple:12a', 'apple:12\n3',
    single + ' ' + album, single + '\nhttps://example.com/', single + '\n45', single + 'x',
    single + '?i=789', album + '&i=456', album + '&%69=456', album + '\n&i=456',
    root + 'album/456', root + 'album/456?i=0', root + 'playlist/456?i=123', root + 'artist/123',
    root + 'song/../123', root + 'song/%2E%2e/123', root + 'song/12\\3', root + 'song/12\t3',
    single.replace('https:', 'http:'), single.replace('music.', 'user@music.'),
    single.replace('.com', '.com:8443'), single.replace('.com', '.com.evil.invalid'),
    single.replace('.com', '.com@evil.invalid'), single.replace('apple', 'ap\nple'), single + '?ref=' + 'x'.repeat(1000),
  ]) {
    assert.equal(isAppleMusicLink(input), true, input);
    assert.equal(appleMusicLinkId(input), '', input);
    await assert.rejects(searchAppleMusic(input, { env, fetchImpl: () => requests++ }), { code: 'INVALID_APPLE_MUSIC_LINK' });
  }
  assert.equal(requests, 0);
});

test('direct lookup uses only the exact song and listener storefront on the fixed catalog endpoint', async () => {
  const share = '私密分享文案\nhttps://music.apple.com/us/album/list/456?i=123&ref=' + 'tracking'.repeat(16);
  for (const input of [share, 'apple:123']) {
    const calls = [];
    const result = await searchAppleMusic(input, { env, storefront: 'HK', fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return Response.json({ data: [song('456'), song('123'), song('123')] });
    } });
    assert.equal(calls.length, 1);
    const [{ url, init }] = calls;
    assert.equal(url, 'https://api.music.apple.com/v1/catalog/hk/songs/123');
    assert.equal(init.redirect, 'manual');
    assert.match(init.headers.Authorization, /^Bearer /);
    assert.equal(init.headers.Cookie, undefined);
    assert.equal(init.headers['Music-User-Token'], undefined);
    assert.equal(result.query, 'apple:123');
    assert.equal(result.platforms[0].state, 'ok');
    assert.deepEqual(result.tracks.map(track => track.id), ['apple:123']);
    assert.equal(result.tracks[0].sourceUrl, 'https://music.apple.com/hk/song/123');
    assert.doesNotMatch(JSON.stringify(result), /tracking|私密|preview|Bearer/);
  }
});

test('Apple links never substitute a different recording or a preview, and distinguish missing songs from failures', async () => {
  const run = response => searchAppleMusic('apple:123', { env, fetchImpl: async () => response });
  for (const response of [
    new Response('sensitive', { status: 404 }), Response.json({ data: [] }), Response.json({ data: [song('456')] }),
    Response.json({ data: [song('123', { playParams: undefined })] }),
    Response.json({ data: [song('123', { playParams: { kind: 'song', id: '456' } })] }),
  ]) {
    const result = await run(response);
    assert.equal(result.platforms[0].state, 'ok');
    assert.deepEqual(result.tracks, []);
  }
  for (const response of [
    new Response('sensitive', { status: 401 }), Response.redirect('https://example.com/'),
    Response.json({ data: {} }), new Response('sensitive', { headers: { 'content-length': String(2 ** 21) } }),
  ]) {
    const result = await run(response);
    assert.equal(result.platforms[0].state, 'error');
    assert.deepEqual(result.tracks, []);
    assert.doesNotMatch(JSON.stringify(result), /sensitive|example\.com/);
  }
  await assert.rejects(searchAppleMusic('apple:123', { env: {} }), { code: 'APPLE_MUSIC_NOT_CONFIGURED' });
  await assert.rejects(searchAppleMusic('apple:123', { env, signal: AbortSignal.abort() }), { code: 'REQUEST_ABORTED' });
});

test('artwork accepts Apple image hosts only and checks redirects again', async () => {
  for (const origin of [
    'https://is1-ssl.mzstatic.com.example.com', 'http://is1-ssl.mzstatic.com',
    'https://foo@is1-ssl.mzstatic.com', 'https://is2.mzstatic.com:8080', 'https://other.mzstatic.com',
  ]) assert.equal(appleArtworkURL(origin + '/image/thumb/test.jpg'), '');
  assert.equal(appleArtworkURL('https://is1-ssl.mzstatic.com/files/test'), '');
  const cover = appleArtworkURL(song('123').attributes.artwork.url);
  const track = { id: 'apple:123', sourceId: '123', platform: 'apple', cover };
  const requests = [];
  await assert.rejects(fetchArtwork(track, {
    fetchImpl: async url => {
      requests.push(url);
      return Response.redirect('https://y.gtimg.cn/image/thumb/test.jpg');
    },
  }), { code: 'INVALID_ARTWORK_URL' });
  assert.deepEqual(requests, [cover]);
});

test('invalid and cancelled searches stop locally, unavailable upstream is distinct from no results', async () => {
  const offline = async () => { throw new Error('sensitive-detail'); };
  const run = options => searchAppleMusic('测试', { env, fetchImpl: offline, ...options });
  await assert.rejects(run({ storefront: '../' }), { code: 'INVALID_APPLE_STOREFRONT' });
  await assert.rejects(run({ signal: AbortSignal.abort() }), { code: 'REQUEST_ABORTED' });
  const empty = await run({ fetchImpl: async () => Response.json({ results: {} }) });
  assert.equal(empty.platforms[0].state, 'ok');
  assert.deepEqual(empty.tracks, []);
  for (const fetchImpl of [
    offline, async () => Response.json({ results: { songs: {} } }),
    async () => new Response('sensitive-detail', { status: 401 }),
    async () => Response.redirect('https://example.com/redirect'),
    async () => new Response('', { headers: { 'content-length': String(2 ** 21) } }),
  ]) {
    const result = await run({ fetchImpl });
    assert.equal(result.platforms[0].state, 'error');
    assert.deepEqual(result.tracks, []);
    assert.doesNotMatch(JSON.stringify(result), /sensitive-detail|redirect/);
  }
});

function apiFixture(t) {
  const DB = new LocalD1({ dbPath: ':memory:' });
  t.after(() => DB.close());
  const config = { ...env, DB, ALLOWED_USERNAMES: '木霖,小野' };
  const searchTracks = t.mock.fn(async () => ({
    tracks: ['netease', 'qq'].map(platform => ({ platform, sourceId: '456', title: '例曲', artist: '歌手', duration: 215 })),
    platforms: ['netease', 'qq'].map(platform => ({ platform, state: 'ok', total: 1 })),
  }));
  const handle = createHandler({ requireAccountDevice: false, searchTracks });
  const request = (path, cookie, data) => handle(new Request(env.PUBLIC_ORIGIN + 'api/' + path, {
    method: data ? 'POST' : 'GET',
    headers: { origin: 'https://example.com', 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: data ? JSON.stringify(data) : undefined,
  }), config);
  const login = async username => {
    const response = await request('login', null, { username });
    assert.equal(response.status, 200);
    return response.headers.get('set-cookie').split(';')[0];
  };
  return { request, login, searchTracks };
}

test('the authenticated API limits token disclosure to the requesting session and returns catalog metadata', async t => {
  const { request, login } = apiFixture(t);
  const path = 'apple-music/token';
  assert.equal((await request(path)).status, 401);
  const first = await login('木霖');
  const bootstrap = await (await request('bootstrap?space=solo', first)).json();
  assert.equal(bootstrap.appleMusicConfigured, true);
  assert.doesNotMatch(JSON.stringify(bootstrap), /developerToken|PRIVATE KEY|TEAM123456|MUSIC12345/);
  const response = await request(path, first);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const token = await response.json();
  assert.equal(token.expiresAt, appleTokenExpiresAt(token.developerToken));
  assert.doesNotMatch(JSON.stringify(token), /PRIVATE KEY/);
  const second = await login('小野');
  assert.notEqual((await (await request(path, second)).json()).connectionId, token.connectionId);

  const mock = t.mock.method(globalThis, 'fetch', async () => Response.json({ results: { songs: { data: [song('123')] } } }));
  const search = await request('search?q=test&platform=apple&storefront=hk', first);
  assert.equal(search.status, 200);
  const result = await search.json();
  assert.equal(mock.mock.callCount(), 1);
  assert.equal(result.tracks[0].id, 'apple:123');
  assert.equal(result.tracks[0].storefront, 'hk');
  assert.equal(result.tracks[0].isrc, 'CNABC2600001');
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE KEY|developerToken|preview|Bearer/);
});

test('all-platform search includes Apple only with a storefront and preserves other results on Apple failures', async t => {
  const { request, login, searchTracks } = apiFixture(t);
  const session = await login('木霖');
  const apple = t.mock.method(globalThis, 'fetch', async () => Response.json({ results: { songs: { data: [song('123')] } } }));
  const search = async suffix => {
    const response = await request('search?q=test&platform=all' + suffix, session);
    assert.equal(response.status, 200);
    return response.json();
  };
  const standard = await search('');
  assert.deepEqual(standard.tracks.map(track => track.id), ['netease:456', 'qq:456']);
  assert.equal(apple.mock.callCount(), 0);
  const combined = await search('&storefront=cn');
  assert.equal(apple.mock.callCount(), 1);
  assert.equal(new URL(apple.mock.calls[0].arguments[0]).pathname, '/v1/catalog/cn/search');
  assert.deepEqual(combined.tracks.map(track => track.id), ['apple:123', 'netease:456', 'qq:456']);
  assert.equal(combined.tracks[0].storefront, 'cn');
  assert.equal(combined.platforms.find(item => item.platform === 'apple').state, 'ok');
  apple.mock.mockImplementation(async () => new Response(null, { status: 503 }));
  const partial = await search('&storefront=cn');
  assert.deepEqual(partial.tracks, standard.tracks);
  assert.equal(partial.platforms.find(item => item.platform === 'apple').state, 'error');
  assert.equal(searchTracks.mock.callCount(), 3);
  assert.equal(searchTracks.mock.calls.every(call => call.arguments[1].platform === 'all'), true);
});

test('the search API routes Apple shares exclusively to the listener catalog and returns only a canonical query', async t => {
  const { request, login, searchTracks } = apiFixture(t);
  const first = await login('木霖');
  const second = await login('小野');
  const apple = t.mock.method(globalThis, 'fetch', async () => Response.json({
    data: [song('456'), song('123'), song('789', { playParams: undefined })],
  }));
  const share = '私人文案\r\nhttps://music.apple.com/us/album/private-title/456?i=123&at=' + 'tracking'.repeat(12);
  for (const [session, q, suffix, region] of [
    [first, share, '&platform=all&storefront=hk', 'hk'],
    [second, share, '&platform=all', 'cn'],
    [first, 'https://music.apple.com/us/song/private-title/123', '&platform=apple&storefront=jp', 'jp'],
    [second, 'apple:123', '', 'cn'],
  ]) {
    const response = await request('search?q=' + encodeURIComponent(q) + suffix, session);
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.platform, 'apple');
    assert.equal(result.query, 'apple:123');
    assert.deepEqual(result.platforms, [{ platform: 'apple', state: 'ok', total: null }]);
    assert.deepEqual(result.tracks.map(track => track.id), ['apple:123']);
    assert.equal(result.tracks[0].storefront, region);
    assert.equal(apple.mock.calls.at(-1).arguments[0], 'https://api.music.apple.com/v1/catalog/' + region + '/songs/123');
    assert.doesNotMatch(JSON.stringify(result), /私人文案|tracking|private-title|preview|Bearer|developerToken/);
  }
  assert.equal(apple.mock.callCount(), 4);
  apple.mock.mockImplementation(async () => new Response(null, { status: 503 }));
  const failed = await (await request('search?platform=all&storefront=hk&q=' + encodeURIComponent(share), first)).json();
  assert.deepEqual(failed.tracks, []);
  assert.equal(failed.platforms[0].state, 'error');
  assert.equal(searchTracks.mock.callCount(), 0);
});

test('the search API rejects unsupported Apple shares and invalid storefronts without contacting any platform', async t => {
  const { request, login, searchTracks } = apiFixture(t);
  const session = await login('木霖');
  const apple = t.mock.method(globalThis, 'fetch', async () => Response.json({}));
  const album = 'https://music.apple.com/us/album/private-title/456';
  const share = album + '?i=123&at=tracking';
  assert.equal((await request('search?q=' + encodeURIComponent(share))).status, 401);
  for (const [q, suffix, expected = 'INVALID_APPLE_MUSIC_LINK'] of [
    [album, '&platform=all'], [share + '&i=789', '&platform=apple'], [share + '\n' + share, ''],
    [share.replace('.com', '.com.invalid'), ''], [share, '&platform=kugou'], ['apple:0', '&platform=all'],
    [share, '&storefront=../', 'INVALID_STOREFRONT'], [share, '&storefront=cn&storefront=us', 'INVALID_SEARCH_QUERY'],
  ]) {
    const response = await request('search?q=' + encodeURIComponent(q) + suffix, session);
    assert.equal(response.status, 400);
    const result = await response.json();
    assert.equal(result.error.code, expected);
    assert.doesNotMatch(JSON.stringify(result), /tracking|private-title/);
  }
  assert.equal(apple.mock.callCount(), 0);
  assert.equal(searchTracks.mock.callCount(), 0);
});
