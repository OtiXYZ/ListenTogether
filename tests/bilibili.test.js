import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createHandler } from '../server/api.js';
import { createLocalServer } from '../server/local-server.js';
import { LocalD1 } from '../server/local-db.js';
import { bilibiliAudioParameters, createBilibiliLogin, pollBilibiliLogin, readBilibiliVideo, resolveBilibiliTrack, searchBilibili, streamBilibiliAudio } from '../server/bilibili.js';
import { memberVipBadges } from '../public/vip-badges.js';

const bvid = 'BV1GJ411x7h7';
const id = 'bilibili:' + bvid;
const videoURL = 'https://www.bilibili.com/video/' + bvid + '/';
const cdn = 'https://upos-sz-mirrorcoso1.bilivideo.com/media/';
const now = 1_800_000_000_000;
const officialVideo = { bvid, title: '示例视频', owner: { name: '示例作者' }, pic: '//i0.hdslb.com/cover.jpg',
  pages: [{ page: 1, cid: 21, duration: 180, part: '第一段' }, { page: 2, cid: 22, duration: 120, part: '第二段' }] };
const videoResponse = () => Response.json({ code: 0, data: officialVideo });

test('Bilibili single-video links keep the selected part and never follow an off-platform short redirect', async () => {
  const calls = [];
  const fetchImpl = async (url, { headers }) => {
    calls.push({ url, cookie: headers.Cookie });
    if (url.startsWith('https://b23.tv/')) return new Response(null, { status: 302, headers: { location: videoURL + '?p=2' } });
    return videoResponse();
  };
  const track = await readBilibiliVideo('分享 https://b23.tv/AbCd ，试试', { fetchImpl, cookie: 'SESSDATA=fixture' });
  assert.equal(track.id, id + '-p2');
  assert.equal(track.duration, 120);
  assert.equal(track.sourceUrl, videoURL + '?p=2');
  assert.equal(track.cover, 'https://i0.hdslb.com/cover.jpg');
  assert.deepEqual(calls.map(call => call.cookie), [undefined, 'SESSDATA=fixture']);
  await assert.rejects(readBilibiliVideo(videoURL + ' ' + videoURL, { fetchImpl }), { code: 'INVALID_BILIBILI_LINK' });
  await assert.rejects(readBilibiliVideo(videoURL + '?p=3', { fetchImpl }), { code: 'BILIBILI_VIDEO_UNAVAILABLE' });
  let attempts = 0;
  await assert.rejects(readBilibiliVideo('https://b23.tv/AbCd', { fetchImpl: async url => {
    attempts++;
    assert.equal(new URL(url).hostname, 'b23.tv');
    return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/video/' + bvid } });
  } }), { code: 'INVALID_BILIBILI_LINK' });
  assert.equal(attempts, 1);
});

test('Bilibili search returns only normalized video rows and removes upstream highlighting', async () => {
  const search = await searchBilibili('同频', 10, { fetchImpl: async raw => {
    const url = new URL(raw);
    assert.equal(url.searchParams.get('keyword'), '同频');
    return Response.json({ code: 0, data: { numResults: 1, result: [
      { bvid, title: '<em class="keyword">同频</em> &amp; 音乐', duration: '3:00', author: '示例作者' },
      { bvid: 'invalid', title: '伪造', duration: '3:00' },
    ] } });
  } });
  assert.equal(search.tracks.length, 1);
  assert.equal(search.tracks[0].title, '同频 & 音乐');
  assert.equal(search.tracks[0].duration, 180);
});

test('Bilibili retries a 412 once with its official visitor context and preserves account scope', async () => {
  const attempts = [];
  const fetchImpl = async (raw, options) => {
    const path = new URL(raw).pathname;
    attempts.push([path, options.headers.Cookie]);
    if (path.endsWith('/finger/spi')) {
      assert.equal(options.headers.Cookie, undefined);
      return Response.json({ code: 0, data: { b_3: 'guest-three', b_4: 'guest-four' } });
    }
    if (attempts.length === 1) return Response.json({ code: -412 }, { status: 412 });
    assert.equal(options.headers.Cookie, 'SESSDATA=fixture; buvid3=guest-three; buvid4=guest-four');
    return videoResponse();
  };
  const opts = { fetchImpl, cookie: 'SESSDATA=fixture' };
  assert.equal((await readBilibiliVideo(videoURL, opts)).id, id);
  assert.equal((await readBilibiliVideo(videoURL, opts)).id, id);
  assert.deepEqual(attempts.map(([path]) => path), [
    '/x/web-interface/view', '/x/frontend/finger/spi', '/x/web-interface/view', '/x/web-interface/view',
  ]);
});

test('Bilibili QR states verify the returned session before committing credentials', async () => {
  const loginURL = 'https://account.bilibili.com/h5/account-h5/auth/scan-web?key=fixture';
  const qr = await createBilibiliLogin({ now: () => now, fetchImpl: async () => Response.json({
    code: 0, data: { url: loginURL, qrcode_key: 'abcdefghijklmnop' },
  }) });
  assert.equal(qr.public.qrUrl, loginURL);
  assert.equal(qr.public.expiresAt, now + 180_000);
  for (const [code, state] of [[86101, 'waiting'], [86090, 'scanned'], [86038, 'expired']]) {
    const result = await pollBilibiliLogin(qr.private, { fetchImpl: async () => Response.json({ code: 0, data: { code } }) });
    assert.deepEqual(result, { state });
  }
  let queries = 0;
  const result = await pollBilibiliLogin(qr.private, { fetchImpl: async (url, options) => {
    queries++;
    if (url.startsWith('https://passport.bilibili.com/')) {
      return Response.json({ code: 0, data: { code: 0 } }, { headers: { 'Set-Cookie': 'SESSDATA=private-fixture; Secure; HttpOnly' } });
    }
    assert.equal(options.headers.Cookie, 'SESSDATA=private-fixture');
    return Response.json({ code: 0, data: { isLogin: true, uname: '示例用户', vipStatus: 1 } });
  } });
  assert.equal(queries, 2);
  assert.deepEqual(result, { state: 'authorized', cookie: 'SESSDATA=private-fixture', profile: { nickname: '示例用户', member: true } });
});

function audioHeader(format, sampleRate, bitDepth) {
  if (format === 'aac') {
    const bytes = Buffer.alloc(36);
    bytes.writeUInt32BE(bytes.length);
    bytes.write('mp4a', 4);
    bytes.writeUInt32BE(sampleRate * 65536, 32);
    return bytes;
  }
  const box = Buffer.alloc(50);
  box.writeUInt32BE(box.length);
  box.write('dfLa', 4);
  box.writeUInt32BE(34, 12);
  box.writeUInt32BE(sampleRate * 4096 + (bitDepth - 1) * 16, 26);
  return box;
}

test('Bilibili audio reports measured sampling rates, prefers FLAC and rejects incomplete or foreign sources', async () => {
  const flac = audioHeader('flac', 96000, 24);
  const aac = audioHeader('aac', 48000);
  assert.deepEqual(bilibiliAudioParameters(flac), { sampleRate: 96000, bitDepth: 24 });
  assert.deepEqual(bilibiliAudioParameters(aac), { sampleRate: 48000 });
  const aacStream = { codecs: 'mp4a.40.2', bandwidth: 203786, baseUrl: cdn + 'audio.m4s', SegmentBase: { Initialization: '0-35' } };
  const flacStream = { codecs: 'fLaC', bandwidth: 800000, baseUrl: cdn + 'hires.m4s', SegmentBase: { Initialization: '0-49' } };
  const fetchImpl = (member, isPreview = false) => async (url, options) => {
    if (url.includes('/web-interface/view')) return videoResponse();
    if (url.includes('/player/playurl')) return Response.json({ code: 0, data: { is_preview: isPreview, dash: {
      duration: 180, audio: [{ ...aacStream, baseUrl: 'https://example.org/audio.m4s', backupUrl: [aacStream.baseUrl] }],
      ...(member ? { flac: { audio: flacStream } } : {}),
    } } });
    assert.equal(options.headers.Cookie, undefined);
    const bytes = url.endsWith('/hires.m4s') ? flac : aac;
    assert.equal(options.headers.Range, 'bytes=0-' + (bytes.length - 1));
    return new Response(bytes, { status: 206, headers: { 'Content-Length': bytes.length } });
  };
  const ordinary = await resolveBilibiliTrack(bvid, { quality: 'auto', fetchImpl: fetchImpl(false) });
  assert.equal(ordinary.url, aacStream.baseUrl);
  assert.equal(ordinary.quality.sampleRate, 48000);
  assert.equal(ordinary.qualityLimited, true);
  assert.match(ordinary.fallbackReason, /未达到/);
  const upgraded = await resolveBilibiliTrack(bvid, { quality: 'hires', cookie: 'SESSDATA=fixture', fetchImpl: fetchImpl(true) });
  assert.equal(upgraded.url, flacStream.baseUrl);
  assert.equal(upgraded.quality.level, 'hires');
  assert.equal(upgraded.quality.bitDepth, 24);
  assert.equal(upgraded.qualityLimited, false);
  const high = await resolveBilibiliTrack(bvid, { quality: 'high', fetchImpl: fetchImpl(true) });
  assert.equal(high.quality.bitrate, 203786);
  assert.equal(high.qualityLimited, false);
  await assert.rejects(resolveBilibiliTrack(bvid, { quality: 'auto', fetchImpl: fetchImpl(false, true) }), { code: 'AUDIO_UNAVAILABLE' });
});

test('Bilibili media forwards a byte range with only provider headers and never follows redirects', async () => {
  const source = { url: cdn + 'audio.m4s', referer: videoURL };
  const request = new Request('https://room.example/media', { headers: { Range: 'bytes=2-4', Cookie: 'receiver=fixture' } });
  const response = await streamBilibiliAudio(source, request, async (url, options) => {
    assert.equal(url, source.url);
    assert.equal(options.redirect, 'manual');
    assert.equal(options.headers.Referer, videoURL);
    assert.equal(options.headers.Range, 'bytes=2-4');
    assert.equal(options.headers.Cookie, undefined);
    return new Response('abc', { status: 206, headers: { 'content-range': 'bytes 2-4/100',
      'content-type': 'application/octet-stream', 'Set-Cookie': 'upstream=private' } });
  });
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('content-range'), 'bytes 2-4/100');
  assert.equal(response.headers.get('content-type'), 'audio/mp4');
  assert.equal(response.headers.has('set-cookie'), false);
  assert.equal(await response.text(), 'abc');
  await assert.rejects(streamBilibiliAudio(source, request, async () => new Response(null, {
    status: 302, headers: { Location: 'https://example.org/redirect' },
  })), { code: 'BILIBILI_AUDIO_UNAVAILABLE' });
});

test('Bilibili favorites survive bootstrap and only current room audio uses a verified online member upgrade', async t => {
  const db = new LocalD1({ dbPath: ':memory:' });
  const ownerTokens = new Set();
  const track = { platform: 'bilibili', id, sourceId: bvid, title: '示例视频', duration: 180 };
  const calls = [];
  const membershipCookie = 'SESSDATA=fixture-vip';
  const handler = createHandler({
    now: () => now,
    loadBilibiliLink: async url => { assert.equal(url, videoURL); return track; },
    loadBilibiliTrack: async source => { assert.equal(source, bvid); return track; },
    searchTracks: async (_, { platform }) => ({ tracks: [track], platforms: [{ platform, state: 'ok' }] }),
    fetchBilibiliAudio: async (source, request) => {
      assert.equal(source.referer, videoURL);
      assert.equal(request.headers.get('range'), 'bytes=0-4');
      return new Response('audio', { status: 206, headers: { 'content-type': 'audio/mp4', 'content-range': 'bytes 0-4/100' } });
    },
    checkMembership: async (platform, cookie) => platform === 'bilibili' && cookie === membershipCookie,
    resolveTrack: async (_, options) => {
      const member = options.cookie === membershipCookie;
      calls.push(member);
      return { kind: 'full', url: cdn + (member ? 'hires.m4s' : 'audio.m4s'), expiresAt: now + 100000,
        quality: { level: member ? 'hires' : 'aac', lossless: member, sampleRate: member ? 96000 : 48000 }, requestedQuality: options.quality };
    },
  });
  const app = createLocalServer({ database: db, handler, env: { LEGACY_ROOM_SHARING: '1', ALLOWED_USERNAMES: '甲,乙',
    MUSIC_ACCOUNTS: { supports: platform => platform === 'bilibili', cookie: (owner, platform) =>
      platform === 'bilibili' && ownerTokens.has(owner.sidHash) ? membershipCookie : undefined,
      disconnect: owner => ownerTokens.delete(owner.sidHash) } } });
  t.after(() => app.close());
  const { port } = await app.listen(0, '127.0.0.1');
  const origin = 'http://127.0.0.1:' + port;
  async function request(path, cookie, body, method = body ? 'POST' : 'GET') {
    const res = await fetch(origin + path, { method, headers: { ...(cookie ? { Cookie: cookie } : {}),
      ...(body ? { Origin: origin, 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, data: await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0] };
  }
  async function login(name) {
    const result = await request('/api/login', null, { username: name });
    assert.equal(result.status, 200);
    return result.cookie;
  }
  const a = await login('甲'), b = await login('乙');
  ownerTokens.add(createHash('sha256').update(a.split('=')[1]).digest('hex'));
  assert.equal((await request('/api/favorites/bilibili', null, { url: videoURL })).status, 401);
  assert.equal((await request('/api/favorites/bilibili', a, { trackId: id })).status, 403);
  const source = '/api/resolve?trackId=' + encodeURIComponent(id);
  const metadata = source + '&metadata=1';
  assert.equal((await request(metadata, null)).status, 401);
  assert.equal((await request(metadata, a)).status, 403);
  assert.equal((await request('/api/search?platform=bilibili&q=示例', b)).data.tracks[0].id, id);
  const beforePlayback = await request(metadata, b);
  assert.equal(beforePlayback.status, 200);
  assert.deepEqual(beforePlayback.data, {
    quality: { level: 'aac', lossless: false, sampleRate: 48000 }, serverReceivedAt: now, serverTime: now,
  });
  assert.equal((await request('/api/favorites/bilibili', b, { trackId: id })).status, 200);
  await request('/api/favorites/bilibili', a, { url: videoURL });
  await request('/api/favorites/bilibili', a, { url: videoURL });
  assert.deepEqual((await request('/api/bootstrap', a)).data.favorites.map(t => t.id), [id]);
  assert.equal((await request('/api/room/source-sharing', a, {
    roomId: 'shared', platform: 'bilibili', enabled: true, consent: 'sharing-v1',
  })).status, 200);
  for (let i = 0; i < 25; i++) {
    if ((await request('/api/room', a)).data.room.sourceSharing.bilibili.mine) break;
    await delay(10);
  }
  const room = (await request('/api/room', b)).data.room;
  assert.equal(room.sourceSharing.bilibili.active, true);
  assert.match(memberVipBadges(room.members.find(member => member.id === '甲')), /大会员/);
  assert.notEqual((await request(source, b)).data.shared, true);
  assert.equal((await request('/api/room', a, { action: 'enqueue', trackId: id })).status, 200);
  assert.equal((await request('/api/room', a, { action: 'play' })).status, 200);
  assert.notEqual((await request(source + '&preview=1', b)).data.shared, true);
  assert.notEqual((await request(source + '&quality=standard', b)).data.shared, true);
  assert.deepEqual((await request(metadata, b)).data.quality, { level: 'aac', lossless: false, sampleRate: 48000 });
  assert.deepEqual((await request(metadata, a)).data.quality, { level: 'hires', lossless: true, sampleRate: 96000 });
  const shared = (await request(source, b)).data;
  assert.equal(shared.shared, true);
  assert.equal(shared.quality.sampleRate, 96000);
  assert.doesNotMatch(JSON.stringify(shared), /fixture-vip|sidHash|donor|bilivideo/);
  assert.match(shared.mediaPath, /^\/api\/bilibili\/media\/[a-f0-9]{32}$/);
  const media = session => fetch(origin + shared.mediaPath, { headers: { cookie: session, range: 'bytes=0-4' } });
  assert.equal((await media(a)).status, 404);
  const played = await media(b);
  assert.equal(played.status, 206);
  assert.equal(await played.text(), 'audio');
  assert.ok(calls.includes(true));
  await request('/api/music-accounts/bilibili', a, {}, 'DELETE');
  assert.equal((await media(b)).status, 404);
  assert.notEqual((await request(source, b)).data.shared, true);
});
