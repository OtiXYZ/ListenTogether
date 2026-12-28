import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveTrack, validateAudioUrl } from '../server/music-providers.js';
import { songUrlV1 } from '../server/netease-enhanced-protocol.js';
import { ResolverCache } from '../server/resolver-cache.js';

const track = { platform: 'netease', sourceId: '123' };
const json = song => new Response(JSON.stringify({ code: 200, data: [{ id: 123, code: 200, fee: 0, url: 'https://m10.music.126.net/song.flac', ...song }] }));

test('NetEase issued file type takes precedence over conflicting encodeType', async () => {
  for (const [type, encodeType, lossless] of [['flac', 'mp3', true], ['mp3', 'flac', false]]) {
    const result = await resolveTrack(track, { quality: 'lossless', fetchImpl: async () => json({
      fee: 1, payed: 1, type, encodeType, level: 'lossless', br: 901303, sr: 44100,
    }) });
    assert.equal(result.kind, 'full');
    assert.equal(result.quality.format, type);
    assert.equal(result.quality.lossless, lossless);
    assert.equal(result.qualityLimited, !lossless);
  }
});

test('NetEase legacy Web CDN compatibility preserves the exact signed resource', () => {
  for (const [from, to] of [['m704', 'm701'], ['m804', 'm801'], ['m10', 'm10']]) {
    const path = '/20261107000100/token/ymusic/song.flac?x=one%2Btwo&auth=a%2Fb';
    assert.equal(validateAudioUrl(`http://${from}.music.126.net${path}`, 'netease'), `https://${to}.music.126.net${path}`);
  }
  assert.throws(() => validateAudioUrl('https://m704.music.126.net.evil.test/song.flac', 'netease'));
  assert.throws(() => validateAudioUrl('https://m704.music.126.net:8443/song.flac', 'netease'));
});

test('NetEase requests master first and preserves actual authorized FLAC parameters', async () => {
  const result = await resolveTrack(track, { cookie: 'MUSIC_U=test-account', fetchImpl: async (url, options) => {
    assert.equal(new URL(url).searchParams.get('level'), 'jymaster');
    assert.equal(new URL(url).searchParams.get('encodeType'), 'flac');
    assert.equal(options.headers.Cookie, 'MUSIC_U=test-account');
    assert.ok(!url.includes('test-account'));
    return json({ fee: 1, payed: 1, type: 'flac', encodeType: 'flac', level: 'jymaster', br: 4000000, sr: 192000, bitDepth: 24 });
  } });
  assert.equal(result.kind, 'full');
  assert.equal(result.quality.lossless, true);
  assert.equal(result.quality.level, 'jymaster');
  assert.equal(result.quality.sampleRate, 192000);
  assert.equal(result.quality.bitDepth, 24);
  assert.equal(result.qualityLimited, false);
  assert.ok(!JSON.stringify(result).includes('test-account'));
});

test('NetEase denied higher tiers still tries an authorized lower FLAC tier', async () => {
  const levels = [];
  const result = await resolveTrack(track, { fetchImpl: async url => {
    const level = new URL(url).searchParams.get('level'); levels.push(level);
    if (level === 'lossless') return json({ type: 'flac', level, br: 900000 });
    return json({ url: null, code: 403 });
  } });
  assert.deepEqual(levels, ['jymaster', 'hires', 'lossless']);
  assert.equal(result.quality.label, '无损');
  assert.equal(result.quality.bitDepth, null);
  assert.equal(result.quality.sampleRate, null);
});

test('NetEase fallback chooses the best actual lossy bitrate and never trusts a requested lossless label', async () => {
  const levels = [];
  const result = await resolveTrack(track, { fetchImpl: async url => {
    const level = new URL(url).searchParams.get('level'); levels.push(level);
    return json({ url: 'https://m10.music.126.net/song.mp3', type: 'mp3', level: 'jymaster', br: level === 'exhigh' ? 320002 : 128000 });
  } });
  assert.deepEqual(levels, ['jymaster', 'hires', 'lossless', 'exhigh']);
  assert.equal(result.quality.lossless, false);
  assert.equal(result.quality.bitrate, 320002);
  assert.equal(result.quality.label, 'MP3');
  assert.equal(result.qualityLimited, true);
});

test('NetEase prefers a complete lower tier over a lossless preview, and Cookie alone grants no rights', async () => {
  const result = await resolveTrack(track, { cookie: 'MUSIC_U=not-proof', fetchImpl: async url => {
    const level = new URL(url).searchParams.get('level');
    return level === 'exhigh'
      ? json({ type: 'mp3', br: 320000 })
      : json({ type: 'flac', level: 'jymaster', freeTrialInfo: { start: 10000, end: 30000 } });
  } });
  assert.equal(result.kind, 'full');
  assert.equal(result.quality.lossless, false);
  const unknown = await resolveTrack(track, { cookie: 'MUSIC_U=not-proof', fetchImpl: async () => json({ fee: 1, payed: 0, type: 'flac', level: 'jymaster' }) });
  assert.equal(unknown.kind, 'unknown');
});

test('the upstream NetEase handler uses the fixed official request and existing source checks', async () => {
  const cookie = 'MUSIC_U=adapter-test-account';
  const levels = [];
  const result = await resolveTrack(track, {
    quality: 'lossless', cookie,
    neteaseSongUrl: (query, request) => {
      assert.equal(query.unblock, 'false');
      assert.equal(query.randomCNIP, false);
      assert.deepEqual(query.cookie, {});
      return songUrlV1(query, request);
    },
    fetchImpl: async (input, options) => {
      const url = new URL(input);
      assert.equal(url.origin + url.pathname, 'https://music.163.com/api/song/enhance/player/url/v1');
      assert.equal(url.searchParams.get('ids'), '["123"]');
      assert.equal(options.headers.Cookie, cookie);
      assert.equal(options.redirect, 'manual');
      const level = url.searchParams.get('level');
      levels.push(level);
      assert.equal(url.searchParams.get('encodeType'), level === 'lossless' ? 'flac' : 'mp3');
      return level === 'lossless'
        ? json({ type: 'flac', level, freeTrialInfo: { start: 0, end: 30_000 } })
        : json({ type: 'mp3', level, br: 320000, url: 'https://m10.music.126.net/song.mp3' });
    },
  });
  assert.deepEqual(levels, ['lossless', 'exhigh']);
  assert.equal(result.kind, 'full');
  assert.equal(result.quality.lossless, false);
  assert.equal(result.qualityLimited, true);
  assert.ok(!JSON.stringify(result).includes(cookie));
});

test('NetEase can refuse lossy fallback, and rejects malformed authentication before a request', async () => {
  await assert.rejects(resolveTrack(track, { allowLossyFallback: false, fetchImpl: async () => json({ type: 'mp3', br: 320000 }) }), error => error.code === 'LOSSLESS_UNAVAILABLE');
  await assert.rejects(resolveTrack(track, { cookie: 'MUSIC_U=x\r\nOther: y', fetchImpl: async () => { assert.fail('must not fetch'); } }), error => error.code === 'INVALID_PLATFORM_AUTH');
});

test('NetEase selected quality requests only that tier or lower and preserves actual encoding', async () => {
  for (const [quality, expectedLevel, br] of [['standard', 'standard', 128000], ['high', 'exhigh', 320000], ['lossless', 'lossless', 900000], ['hires', 'hires', 2000000]]) {
    const levels = [];
    const result = await resolveTrack(track, { quality, fetchImpl: async url => {
      const params = new URL(url).searchParams; levels.push(params.get('level'));
      assert.equal(params.get('encodeType'), ['standard', 'high'].includes(quality) ? 'mp3' : 'flac');
      return json({ level: expectedLevel, type: ['standard', 'high'].includes(quality) ? 'mp3' : 'flac', br });
    } });
    assert.deepEqual(levels, [expectedLevel]);
    assert.equal(result.requestedQuality, quality);
    assert.equal(result.fallbackReason, null);
    if (quality === 'hires') assert.equal(result.quality.label, '无损', 'unreported depth/rate cannot confirm Hi-Res');
  }
});

test('NetEase continues to a complete standard source when higher tiers are denied', async () => {
  const levels = [];
  const result = await resolveTrack(track, { quality: 'lossless', fetchImpl: async url => {
    const level = new URL(url).searchParams.get('level'); levels.push(level);
    return level === 'standard' ? json({ type: 'mp3', level: 'jymaster', br: 128000 }) : json({ url: null });
  } });
  assert.deepEqual(levels, ['lossless', 'exhigh', 'standard']);
  assert.equal(result.kind, 'full');
  assert.equal(result.quality.level, 'standard');
  assert.equal(result.quality.lossless, false);
  assert.equal(typeof result.fallbackReason, 'string');
});

test('quality validation happens before contacting either platform', async () => {
  for (const platform of ['netease', 'qq']) await assert.rejects(resolveTrack({ platform, sourceId: '123' }, { quality: 'ultra', fetchImpl: () => assert.fail('must not fetch') }), error => error.code === 'INVALID_AUDIO_QUALITY' && error.status === 400);
});

test('NetEase preserves only explicit valid source lifetimes instead of inventing a cache expiry', async () => {
  for (const expi of [undefined, null, 0, -1, '', 'invalid', true]) {
    const result = await resolveTrack(track, { quality: 'standard', fetchImpl: async () => json({ type: 'mp3', br: 128000, expi }) });
    assert.equal(result.expiresAt, null);
  }
  const before = Date.now();
  const result = await resolveTrack(track, { quality: 'standard', fetchImpl: async () => json({ type: 'mp3', br: 128000, expi: 45 }) });
  assert.ok(result.expiresAt >= before + 45_000 && result.expiresAt <= Date.now() + 45_000);
});

const publicTrack = { ...track, id: 'netease:123', duration: 100 };
const unavailableSong = changes => json({ code: 404, url: null, payed: 0, ...changes });
const detailResponse = changes => new Response(JSON.stringify({ code: 200, songs: [{ id: 123, fee: 0, dt: 100_000 }], ...changes }));
const publicPath = '/signed/ymusic/song.mp3?token=a%2Fb&x=x%2By';
const securePublicUrl = `https://m801.music.126.net${publicPath}`;
const redirectTo = location => new Response(null, { status: 302, headers: { location } });
const rangeResponse = () => new Response(new Uint8Array([0x49]), { status: 206, headers: {
  'content-type': 'audio/mpeg', 'content-range': 'bytes 0-0/3700000', 'content-length': '1',
} });
function publicFixture({
  player = () => unavailableSong(), detail = () => detailResponse(),
  outer = () => redirectTo(`http://m804.music.126.net${publicPath}`), media = () => rangeResponse(),
} = {}) {
  const calls = [];
  return { calls, fetchImpl: async (input, options) => {
    const url = new URL(input); calls.push({ url, options });
    if (url.origin === 'https://music.163.com') {
      if (url.pathname === '/api/v3/song/detail') return detail(url, options);
      if (url.pathname === '/song/media/outer/url') return outer(url, options);
      assert.equal(url.pathname, '/api/song/enhance/player/url/v1');
      return player(url, options);
    }
    return media(url, options);
  } };
}
const detailCalls = fixture => fixture.calls.filter(call => call.url.pathname === '/api/v3/song/detail');
const playerCalls = fixture => fixture.calls.filter(call => call.url.pathname === '/api/song/enhance/player/url/v1');

test('independently verified free recording keeps its client-check proof and chooses a checked HTTPS CDN destination', async () => {
  for (const quality of ['auto', 'high', 'lossless', 'hires']) {
    const fixture = publicFixture();
    const result = await resolveTrack(publicTrack, { quality, cookie: 'MUSIC_U=private-fixture', fetchImpl: fixture.fetchImpl });
    assert.deepEqual(result, {
      kind: 'client-check', source: 'netease-public-outer', url: 'https://music.163.com/song/media/outer/url?id=123.mp3', secureUrl: securePublicUrl,
      quality: null, requestedQuality: quality, qualityLimited: true, expiresAt: null,
      fallbackReason: '改由本机验证网易云公开外链；平台未提供可选音质和参数。',
    });
    const details = detailCalls(fixture);
    assert.equal(details.length, 1);
    assert.deepEqual(JSON.parse(details[0].url.searchParams.get('c')), [{ id: '123', v: 0 }]);
    assert.equal(details[0].options.headers.Cookie, undefined, 'public metadata never receives the music grant');
    const players = playerCalls(fixture);
    assert.ok(players.every(call => call.options.headers.Cookie === 'MUSIC_U=private-fixture'));
    const media = fixture.calls.slice(-2);
    assert.deepEqual(media.map(call => call.url.href), [result.url, securePublicUrl]);
    assert.ok(media.every(call => call.options.redirect === 'manual' && call.options.headers.Range === 'bytes=0-0' && call.options.headers.Cookie === undefined));
    assert.ok(!JSON.stringify(result).includes('private-fixture'));
    assert.throws(() => validateAudioUrl(result.url, 'netease'), error => error.code === 'INVALID_AUDIO_URL', 'normal CDN whitelist is not widened');
  }
});

test('independently confirmed fee8 detail permits a client-check candidate without sharing the music grant', async () => {
  const sourceId = '1991191322';
  const track = { platform: 'netease', sourceId, id: `netease:${sourceId}`, duration: 240 };
  const fixture = publicFixture({
    player: () => unavailableSong({ id: Number(sourceId) }),
    detail: () => detailResponse({ songs: [{ id: Number(sourceId), fee: 8, dt: 240_000 }] }),
  });
  const result = await resolveTrack(track, { cookie: 'MUSIC_U=private-fixture', fetchImpl: fixture.fetchImpl });
  assert.equal(result.kind, 'client-check');
  assert.equal(result.source, 'netease-public-outer');
  assert.equal(result.url, `https://music.163.com/song/media/outer/url?id=${sourceId}.mp3`);
  assert.equal(result.quality, null);
  assert.equal(result.qualityLimited, true);
  assert.equal(result.expiresAt, null);
  const details = detailCalls(fixture);
  assert.equal(details.length, 1);
  assert.deepEqual(JSON.parse(details[0].url.searchParams.get('c')), [{ id: sourceId, v: 0 }]);
  assert.equal(details[0].options.headers.Cookie, undefined);
  assert.ok(playerCalls(fixture).every(call => call.options.headers.Cookie === 'MUSIC_U=private-fixture'));
  assert.ok(fixture.calls.slice(-2).every(call => call.options.headers.Cookie === undefined));
  assert.ok(!JSON.stringify(result).includes('private-fixture'));
});

test('the public route can still serve audio directly and a redirect response body is canceled', async () => {
  let cancelled = false;
  const direct = publicFixture({ outer: () => rangeResponse() });
  const result = await resolveTrack(publicTrack, { fetchImpl: direct.fetchImpl });
  assert.equal(result.kind, 'client-check');
  assert.equal(result.secureUrl, undefined);
  const fixture = publicFixture({ outer: () => new Response(new ReadableStream({
    cancel() { cancelled = true; },
  }), { status: 302, headers: { location: securePublicUrl } }) });
  await resolveTrack(publicTrack, { fetchImpl: fixture.fetchImpl });
  assert.equal(cancelled, true);
});

test('public media never follows untrusted redirects or advertises non-audio or incomplete range responses', async () => {
  for (const target of [
    'http://music.163.com/404',
    'https://outside.invalid/song.mp3',
    'http://169.254.169.254/song.mp3',
    'https://m801.music.126.net.outside.invalid/song.mp3',
    'https://user:password@m801.music.126.net/song.mp3',
    'https://m801.music.126.net:8443/song.mp3',
    'https://m801.music.126.net/song.mp3#other',
    'https://m801.music.126.net/not-a-song.html',
  ]) {
    const fixture = publicFixture({ outer: () => redirectTo(target), media: () => assert.fail('unsafe redirect must never be fetched') });
    const result = await resolveTrack(publicTrack, { fetchImpl: fixture.fetchImpl });
    assert.equal(result.kind, 'client-check');
    assert.equal(result.url, 'https://music.163.com/song/media/outer/url?id=123.mp3');
    assert.equal(result.secureUrl, undefined);
    assert.equal(fixture.calls.at(-1).url.pathname, '/song/media/outer/url');
  }
  for (const headers of [
    { 'content-type': 'text/html', 'content-range': 'bytes 0-0/3000' },
    { 'content-type': 'audio/mpeg' },
    { 'content-type': 'audio/mpeg', 'content-range': 'bytes 0-31/3000', 'content-length': '32' },
    { 'content-type': 'audio/mpeg', 'content-range': 'bytes 0-0/3000', 'content-length': '0' },
  ]) {
    const fixture = publicFixture({ media: () => new Response(null, { status: 206, headers }) });
    const result = await resolveTrack(publicTrack, { fetchImpl: fixture.fetchImpl });
    assert.equal(result.kind, 'client-check');
    assert.equal(result.secureUrl, undefined);
  }
  const loop = publicFixture({ media: () => redirectTo(securePublicUrl) });
  const result = await resolveTrack(publicTrack, { fetchImpl: loop.fetchImpl });
  assert.equal(result.kind, 'client-check');
  assert.equal(result.secureUrl, undefined);
  assert.equal(loop.calls.filter(call => call.url.hostname === 'm801.music.126.net').length, 4);
});

test('an unavailable server probe preserves listener validation while a canceled request returns no candidate', async () => {
  const blocked = publicFixture({ outer: () => { throw Error('egress unavailable'); } });
  const result = await resolveTrack(publicTrack, { fetchImpl: blocked.fetchImpl });
  assert.equal(result.kind, 'client-check');
  assert.equal(result.url, 'https://music.163.com/song/media/outer/url?id=123.mp3');
  assert.equal(result.secureUrl, undefined);
  assert.equal(result.expiresAt, null);
  const controller = new AbortController();
  const canceled = publicFixture({ outer: () => { controller.abort(); throw new DOMException('canceled', 'AbortError'); } });
  await assert.rejects(resolveTrack(publicTrack, { signal: controller.signal, fetchImpl: canceled.fetchImpl }), error => error.code === 'REQUEST_ABORTED');
});

test('unverified client-check candidates are not cached with an invented lifetime', async () => {
  const fixture = publicFixture(), candidate = await resolveTrack(publicTrack, { fetchImpl: fixture.fetchImpl });
  const cache = new ResolverCache(); let calls = 0;
  const load = () => { calls++; return candidate; };
  const identity = { sidHash: 'owner', platform: 'netease', trackId: publicTrack.id, quality: 'auto', authFingerprint: 'anonymous' };
  await cache.resolve(identity, load); await cache.resolve(identity, load);
  assert.equal(calls, 2);
  assert.equal(cache.entries.size, 0);
});

test('failed player defaults cannot establish free rights without independent public detail confirmation', async () => {
  const details = [
    { code: 200, songs: [{ id: 123, fee: 1, dt: 100_000 }] },
    { code: 200, songs: [{ id: 123, fee: 4, dt: 100_000 }] },
    ...[2, 16, -1, null, false, '0', '8'].map(fee => ({ code: 200, songs: [{ id: 123, fee, dt: 100_000 }] })),
    { code: 200, songs: [{ id: 123, dt: 100_000 }] },
    { code: 200, songs: [{ id: 999, fee: 0, dt: 100_000 }] },
    { code: 200, songs: [{ id: 123, fee: 0, dt: 104_000 }] },
    { code: 200, songs: [{ id: 123, fee: 0, dt: 0 }] },
    { code: 200, songs: [{ id: 123, fee: 0 }] },
    { code: 200, songs: [{ id: 123, fee: 0, dt: '100000' }] },
    { code: 200, songs: [{ id: 123, fee: 0, dt: 100_000 }, { id: 999, fee: 0, dt: 100_000 }] },
    { code: 403, songs: [{ id: 123, fee: 0, dt: 100_000 }] },
    { code: 200, songs: [] },
  ];
  for (const payload of details) {
    const fixture = publicFixture({ detail: () => detailResponse(payload) });
    await assert.rejects(resolveTrack(publicTrack, { fetchImpl: fixture.fetchImpl }), error => error.code === 'AUDIO_UNAVAILABLE');
    assert.equal(detailCalls(fixture).length, 1);
  }
  const failedDetails = publicFixture({ detail: () => { throw new Error('private upstream response'); } });
  await assert.rejects(resolveTrack(publicTrack, { fetchImpl: failedDetails.fetchImpl }), error => error.code === 'AUDIO_UNAVAILABLE' && !error.message.includes('private'));
});

test('paid, unknown, trial and mismatched player rows never trigger an outer candidate lookup', async () => {
  for (const row of [
    { fee: 1 }, { fee: 4 }, { fee: 8 }, { fee: undefined },
    { payed: undefined }, { payed: null }, { payed: '0' }, { payed: -1 },
    { code: 403 }, { id: 999 }, { freeTrialInfo: { start: 0, end: 30_000 } }, { freeTrialInfo: 'null' },
  ]) {
    const fixture = publicFixture({ player: () => unavailableSong(row), detail: () => assert.fail('must not query detail for an ineligible player row') });
    await assert.rejects(resolveTrack(publicTrack, { fetchImpl: fixture.fetchImpl }), error => error.code === 'AUDIO_UNAVAILABLE');
    assert.equal(detailCalls(fixture).length, 0);
  }
});

test('a trial at any queried tier prevents public fallback even after later free-looking 404 defaults', async () => {
  const fixture = publicFixture({ player: url => unavailableSong(url.searchParams.get('level') === 'jymaster' ? { freeTrialInfo: { start: 0, end: 30_000 } } : {}), detail: () => assert.fail('explicit trial cannot be upgraded') });
  await assert.rejects(resolveTrack(publicTrack, { fetchImpl: fixture.fetchImpl }), error => error.code === 'AUDIO_UNAVAILABLE');
  assert.equal(detailCalls(fixture).length, 0);
});

test('existing complete, preview or unknown sources retain their normal result rather than being upgraded', async () => {
  for (const [song, expected] of [
    [{ type: 'mp3', br: 320000 }, 'full'],
    [{ type: 'mp3', br: 320000, freeTrialInfo: { start: 0, end: 30_000 } }, 'preview'],
    [{ type: 'mp3', br: 320000, fee: 1, payed: 0 }, 'unknown'],
  ]) {
    const fixture = publicFixture({ player: url => url.searchParams.get('level') === 'exhigh' ? json(song) : unavailableSong(), detail: () => assert.fail('an existing source must not be replaced') });
    const result = await resolveTrack(publicTrack, { fetchImpl: fixture.fetchImpl });
    assert.equal(result.kind, expected);
    assert.equal(result.source, undefined);
    assert.equal(detailCalls(fixture).length, 0);
  }
});

test('precision, no-lossy, operator opt-out and unknown timelines preserve the original source refusal', async () => {
  for (const options of [{ quality: 'standard' }, { allowLossyFallback: false }, { allowClientFallback: false }]) {
    const fixture = publicFixture({ detail: () => assert.fail('fallback is disabled') });
    await assert.rejects(resolveTrack(publicTrack, { ...options, fetchImpl: fixture.fetchImpl }), error => error.code === 'AUDIO_UNAVAILABLE');
    assert.equal(detailCalls(fixture).length, 0);
  }
  for (const duration of [undefined, null, 0, -1, Infinity, '100', 86_401]) {
    const fixture = publicFixture({ detail: () => assert.fail('timeline must be trusted before looking up a candidate') });
    await assert.rejects(resolveTrack({ ...publicTrack, duration }, { fetchImpl: fixture.fetchImpl }), error => error.code === 'AUDIO_UNAVAILABLE');
  }
  const fixture = publicFixture({ detail: () => assert.fail('room ID and source ID must agree') });
  await assert.rejects(resolveTrack({ ...publicTrack, id: 'netease:999' }, { fetchImpl: fixture.fetchImpl }), error => error.code === 'AUDIO_UNAVAILABLE');
});

test('public candidate details respect cancellation and malformed IDs never reach a platform', async () => {
  const controller = new AbortController();
  const fixture = publicFixture({ detail: () => { controller.abort(); throw new DOMException('cancelled', 'AbortError'); } });
  await assert.rejects(resolveTrack(publicTrack, { fetchImpl: fixture.fetchImpl, signal: controller.signal }), error => error.code === 'REQUEST_ABORTED');
  for (const sourceId of ['0123', '123.mp3', '123&x=other', '123/other', '-123']) {
    await assert.rejects(resolveTrack({ ...publicTrack, sourceId }, { fetchImpl: () => assert.fail('invalid ID cannot reach the network') }), error => error.code === 'INVALID_TRACK');
  }
});

test('NetEase does not report substandard audio or invalid Hi-Res parameters as meeting the target', async () => {
  const low = await resolveTrack(track, { quality: 'standard', fetchImpl: async () => json({ type: 'aac', br: 96000 }) });
  assert.equal(low.qualityLimited, true);
  const invalid = await resolveTrack(track, { quality: 'hires', fetchImpl: async () => json({
    type: 'flac', br: 900000, level: 'hires', bitDepth: 99, sr: 96,
  }) });
  assert.equal(invalid.quality.bitDepth, null);
  assert.equal(invalid.quality.sampleRate, null);
  assert.equal(invalid.quality.label, '无损');
  assert.equal(invalid.qualityLimited, true);
});
