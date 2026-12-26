import assert from 'node:assert/strict';
import test from 'node:test';
import { createHandler } from '../server/api.js';
import { LocalDatabase } from '../server/local-db.js';
import { MemoryPresence } from '../server/memory-presence.js';
import { checkedKugouURL, RoomClient } from '../public/room-client.js';
import { ProviderError } from '../server/music-providers.js';
import { sameRecording } from '../public/song-versions.js';

const song = { id: 'apple:42', sourceId: '42', platform: 'apple', title: '春日', artist: '甲 / 乙', album: '四季', duration: 210 };
const netease = { ...song, id: 'netease:13', platform: 'netease', sourceId: '13' };
const qq = { ...song, id: 'qq:Abc', platform: 'qq', sourceId: 'Abc', artist: '乙、甲', duration: 211 };
const full = (track, quality) => ({
  kind: 'full', quality, expiresAt: Date.now() + 180_000,
  url: track.platform === 'qq' ? 'https://aqqmusic.tc.qq.com/sample' : 'https://m10.music.126.net/sample',
});

async function fixture(t, { tracks = [netease, qq], resolveTrack, searchTracks, accounts = {}, callKugou, resolveKugou }) {
  const DB = new LocalDatabase({ dbPath: ':memory:' });
  t.after(() => DB.close());
  const env = {
    DB, PRESENCE: new MemoryPresence(), ALLOWED_USERNAMES: '一,二',
    MUSIC_ACCOUNTS: {
      cookie: (owner, platform) => accounts[owner.username]?.[platform],
      supports: key => key === 'kugou' && !!callKugou,
      expireKugou(owner, cookie) {
        if (!cookie || accounts[owner.username]?.kugou !== cookie) return false;
        delete accounts[owner.username].kugou;
        return true;
      },
    },
  };
  const searches = [];
  const handler = createHandler({
    checkMembership: async () => true, resolveTrack, callKugou, resolveKugou,
    parseKugouCookie: cookie => cookie && { token: cookie },
    searchTracks: async (query, options) => {
      searches.push([query, options.platform]);
      if (searchTracks) return searchTracks(query, options);
      return { tracks, platforms: [] };
    },
  });
  const origin = 'http://localhost:4180';
  async function request(path, cookie, data) {
    const headers = new Headers({ Origin: origin, 'Content-Type': 'application/json' });
    if (cookie) headers.set('Cookie', cookie);
    const response = await handler(new Request(origin + path, {
      headers, method: data ? 'POST' : 'GET', body: JSON.stringify(data),
    }), env);
    return { status: response.status, data: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] };
  }
  const alice = (await request('/api/login?space=solo', null, { username: '一' })).cookie;
  const bob = (await request('/api/login?space=solo', null, { username: '二' })).cookie;
  const code = 'Room123';
  const { room } = (await request('/api/spaces', alice, { action: 'create', name: '测试', code })).data;
  assert.equal((await request('/api/spaces', bob, { action: 'join', code })).status, 200);
  const query = `?space=room&roomId=${room.id}`;
  await DB.prepare("UPDATE room SET state_json = json_set(state_json, '$.current', json(?)) WHERE id = ?")
    .bind(JSON.stringify(song), room.id).run();
  const resolve = (cookie, extra = '') => request('/api/resolve' + query + '&trackId=apple:42' + extra, cookie);
  return { alice, bob, request, resolve, searches, accounts, env, query };
}

test('Apple matching handles comma-separated artists and rejects conflicting recording identifiers', () => {
  const apple = { ...song, artist: '乙, 甲', isrc: 'CNABC2600001' };
  assert.equal(sameRecording(apple, netease), true);
  assert.equal(sameRecording(apple, { ...qq, isrc: apple.isrc }), true);
  assert.equal(sameRecording(apple, { ...qq, isrc: 'CNABC2600002' }), false);
});

test('Apple room playback uses individual grants, compares actual quality and keeps the shared Apple timeline', async t => {
  const calls = [];
  const f = await fixture(t, {
    accounts: { 一: { netease: 'first-private' }, 二: { qq: 'second-private' } },
    resolveTrack: async (track, { cookie, quality }) => {
      calls.push([track.id, cookie, quality]);
      return full(track, cookie ? { lossless: true, level: 'lossless' } : { bitrate: 320000 });
    },
  });
  const before = (await f.request('/api/room' + f.query, f.alice)).data.room;
  const [first, second] = await Promise.all([f.resolve(f.alice), f.resolve(f.bob)]);
  assert.equal(first.data.resolvedTrackId, netease.id);
  assert.equal(second.data.resolvedTrackId, qq.id);
  assert.equal(second.data.quality.lossless, true);
  assert.doesNotMatch(JSON.stringify([first.data, second.data]), /private|cookie|sidHash/);
  assert.deepEqual(f.searches, [['春日 甲 / 乙', 'netease'], ['春日 甲 / 乙', 'qq']]);
  assert.equal(calls.length, 4);
  const manual = await f.resolve(f.alice, '&source=qq');
  assert.equal(manual.data.resolvedPlatform, 'qq');
  assert.equal(manual.data.quality.bitrate, 320000);
  assert.match(manual.data.sourceReason, /选择/);
  assert.equal(calls.length, 4);
  await f.resolve(f.alice, '&source=netease&refresh=1');
  assert.deepEqual(calls.at(-1), [netease.id, 'first-private', 'auto']);
  assert.equal(calls.length, 5);
  assert.equal((await f.resolve(f.alice, '&quality=standard')).status, 200);
  assert.equal(calls.at(-1)[2], 'standard');
  const after = (await f.request('/api/room' + f.query, f.alice)).data.room;
  assert.equal(after.current.id, song.id);
  assert.equal(after.playbackVersion, before.playbackVersion);
  assert.equal(after.revision, before.revision);
  assert.equal(after.position, before.position);
});

test('Apple source choices reject other recordings and trials, then try a complete reissue or the other service', async t => {
  const requested = [];
  const f = await fixture(t, {
    tracks: [
      { ...netease, sourceId: '1', artist: '丙' }, { ...qq, sourceId: 'Live', album: '现场' },
      { ...netease, sourceId: '2', duration: 241 }, { ...qq, sourceId: 'Dub', title: '春日 (Remix)' },
      netease, qq, { ...qq, sourceId: 'Reissue', album: '合集' },
    ],
    resolveTrack: async track => {
      requested.push(track.id);
      if (track.sourceId === 'Reissue') return full(track, { bitrate: 128000 });
      return { ...full(track, { lossless: true }), kind: track.platform === 'qq' ? 'unknown' : 'preview' };
    },
  });
  const result = await f.resolve(f.alice, '&source=netease');
  assert.equal(result.status, 200);
  assert.equal(result.data.resolvedTrackId, 'qq:Reissue');
  assert.match(result.data.sourceReason, /改用/);
  assert.deepEqual(requested, [netease.id, qq.id, 'qq:Reissue']);
});

test('Apple auto chooses the highest granted tier, then compares actual bitrate for lossy files', async t => {
  const f = await fixture(t, {
    resolveTrack: async (track, { quality }) => {
      if (quality === 'high') return full(track, { bitrate: track.platform === 'qq' ? 256000 : 320000 });
      return full(track, { lossless: true, level: track.platform === 'qq' ? 'hires' : 'lossless' });
    },
  });
  assert.equal((await f.resolve(f.alice)).data.resolvedPlatform, 'qq');
  assert.equal((await f.resolve(f.alice, '&quality=high')).data.resolvedPlatform, 'netease');
});

test('Apple matching keeps the available service when the other catalog fails', async t => {
  const f = await fixture(t, {
    searchTracks: async (query, { platform }) => {
      if (platform === 'qq') throw new Error('offline');
      return { tracks: [netease] };
    },
    resolveTrack: async track => full(track, { bitrate: 128000 }),
  });
  const result = await f.resolve(f.bob, '&source=qq');
  assert.equal(result.data.resolvedPlatform, 'netease');
  assert.match(result.data.sourceReason, /改用/);
});

test('Apple lookup does not send superseded credentials after catalog search', async t => {
  const accounts = { 一: { qq: 'first-account' } };
  const used = [];
  const f = await fixture(t, {
    accounts,
    searchTracks: async () => {
      accounts.一.qq = 'new-account';
      return { tracks: [qq] };
    },
    resolveTrack: async (track, { cookie }) => { used.push(cookie); return full(track); },
  });
  const result = await f.resolve(f.alice);
  assert.equal(result.data.error.code, 'RESOLVE_AUTH_CHANGED');
  assert.deepEqual(used, []);
});

test('Apple solo playback requires the local account and an unmatched room track is never substituted', async t => {
  const calls = [];
  const f = await fixture(t, {
    tracks: [{ ...qq, title: '春日 (Live)' }, { ...netease, artist: '丙' }],
    resolveTrack: async track => { calls.push(track); return full(track); },
  });
  const missing = await f.resolve(f.alice);
  assert.equal(missing.status, 422);
  assert.match(missing.data.error.message, /同一录音/);
  const saved = await f.request('/api/favorites' + f.query, f.alice, { trackId: song.id, liked: true });
  assert.equal(saved.status, 200);
  await f.request('/api/spaces', f.alice, { action: 'leave' });
  const solo = await f.request('/api/resolve?space=solo&trackId=apple:42&source=qq', f.alice);
  assert.equal(solo.status, 403);
  assert.equal(solo.data.error.code, 'APPLE_MUSIC_LOGIN_REQUIRED');
  assert.equal(f.searches.length, 2);
  assert.deepEqual(calls, []);
});

test('Apple room grants reject expired, invalid and unverified sources and never borrow global cookies', async t => {
  const cookies = [];
  const f = await fixture(t, {
    tracks: [netease, { ...netease, sourceId: '33' }, qq],
    resolveTrack: async (track, options) => {
      cookies.push(options.cookie);
      if (track.sourceId === '33') return { ...full(track), url: 'https://invalid.example/sample' };
      if (track.platform === 'netease') return { kind: 'client-check' };
      return { ...full(track), expiresAt: 10 };
    },
  });
  delete f.env.MUSIC_ACCOUNTS;
  f.env.NETEASE_MUSIC_COOKIE = 'global';
  f.env.QQ_MUSIC_COOKIE = 'global';
  assert.equal((await f.resolve(f.alice, '&source=apple')).status, 400);
  assert.equal((await f.resolve(f.alice, '&source=qq&source=netease')).status, 400);
  const result = await f.resolve(f.alice);
  assert.equal(result.status, 422);
  assert.equal(result.data.error.code, 'AUDIO_UNAVAILABLE');
  assert.deepEqual(cookies, [null, null, null]);
});

test('Apple source lookup drops late grants after account rotation or leaving the room', async t => {
  for (const action of ['rotate', 'leave']) {
    const entered = Promise.withResolvers();
    const blocked = Promise.withResolvers();
    const f = await fixture(t, {
      accounts: { 一: { qq: 'original-private' } },
      resolveTrack: async track => {
        entered.resolve();
        await blocked.promise;
        return full(track, { bitrate: 256000 });
      },
    });
    const pending = f.resolve(f.alice, '&source=qq');
    await entered.promise;
    if (action === 'rotate') f.accounts.一.qq = 'updated-private';
    else await f.request('/api/spaces', f.alice, { action: 'leave' });
    blocked.resolve();
    const result = await pending;
    assert.equal(result.status, 409);
    assert.equal(result.data.url, undefined);
  }
});

const hash = 'AD'.repeat(16);
const kg = { ...song, platform: 'kugou', sourceId: hash, id: 'kugou:' + hash, kugouMixId: '74', kugouFileSize: 3360000 };
const kgURL = 'https://sharefs.kugou.com/209912312359/' + 'a'.repeat(32) + '/v3/' + 'b'.repeat(32) + '/yp/full/test.mp3';
const kgGrant = { kind: 'full', source: 'kugou', trackId: kg.id, url: kgURL, quality: { bitrate: 128000 } };
const kgMember = { status: 1, hash: 'EF'.repeat(16), std_hash: hash, album_audio_id: 74, fileSize: 26250000,
  timeLength: 210, extName: 'flac', bitRate: 1000, url: [kgURL.replace('.mp3', '.flac')] };

test('Apple room matches Kugou for capable listeners only, honors their individual grants and preserves the Apple clock', async t => {
  const calls = [];
  const f = await fixture(t, {
    accounts: { 一: { kugou: 'alice-private' } },
    tracks: [netease, qq, { ...kg, kugouRestricted: true }],
    resolveTrack: async track => full(track, { bitrate: track.platform === 'qq' ? 320000 : 128000 }),
    resolveKugou: () => assert.fail('Cannot use anonymous playback for a restricted recording'),
    callKugou(method, params, { account }) {
      calls.push([method, params.quality, account.token]);
      return kgMember;
    },
  });
  f.env.CATALOG_LIBRARY = { has: () => assert.fail('No site or cloud library for Apple playback') };
  const before = (await f.request('/api/bootstrap' + f.query, f.alice)).data;
  assert.equal(before.appleRoomKugou, true);
  const legacy = await f.resolve(f.alice);
  assert.equal(legacy.data.resolvedPlatform, 'qq');
  assert.equal(f.searches.length, 2);
  const [a, b] = await Promise.all([f.resolve(f.alice, '&kugou=1'), f.resolve(f.bob, '&source=kugou')]);
  assert.deepEqual(calls, [['song_url', 'flac', 'alice-private']]);
  assert.equal(a.data.source, 'kugou');
  assert.equal(a.data.resolvedTrackId, kg.id);
  assert.equal(a.data.resolvedPlatform, 'kugou');
  assert.equal(a.data.accountSource, true);
  assert.equal(a.data.quality.lossless, true);
  assert.equal(checkedKugouURL(a.data, song.id), kgMember.url[0]);
  assert.equal(b.data.resolvedPlatform, 'qq');
  assert.match(b.data.sourceReason, /酷狗.*改用QQ/);
  assert.doesNotMatch(JSON.stringify([a.data,b.data]), /alice-private|kugouMixId|cookie|sidHash/);
  const after = (await f.request('/api/room' + f.query, f.bob)).data.room;
  assert.equal(after.current.id, song.id);
  assert.equal(after.playbackVersion, before.room.playbackVersion);
  assert.equal(after.position, before.room.position);
  assert.doesNotMatch(JSON.stringify(after), /sharefs|alice-private|kugou:/);
  delete f.accounts.一.kugou;
  assert.equal((await f.resolve(f.alice, '&kugou=1')).data.resolvedPlatform, 'qq');
});

test('manual Kugou starts without waiting for an unrelated catalog and skips all excluded decoders on retry', async t => {
  const delayed = Promise.withResolvers();
  const f = await fixture(t, {
    callKugou() {}, resolveKugou: async () => kgGrant,
    searchTracks: async (_, { platform }) => {
      if (platform !== 'kugou') await delayed.promise;
      return { tracks: [kg, qq, netease] };
    },
    resolveTrack: async track => full(track, { bitrate: track.platform === 'qq' ? 320000 : 192000 }),
  });
  const first = await f.resolve(f.alice, '&source=kugou');
  delayed.resolve();
  assert.equal(checkedKugouURL(first.data, song.id), kgURL);
  assert.equal(first.data.accountSource, false);
  assert.match(first.data.sourceReason, /选择.*酷狗/);
  assert.equal((await f.resolve(f.alice, '&kugou=1&exclude=kugou')).data.resolvedPlatform, 'qq');
  assert.equal((await f.resolve(f.alice, '&kugou=1&exclude=kugou,qq')).data.resolvedPlatform, 'netease');
  for (const extra of ['&source=kugou&exclude=kugou','&exclude=qq,netease,kugou','&exclude=qq,qq','&exclude=other',
    '&exclude=qq&exclude=netease', '&kugou=0']) {
    assert.equal((await f.resolve(f.alice, '&kugou=1' + extra)).status, 400);
  }
});

test('Kugou fallback rejects conflicting IDs, unverified media, short timelines and late grants from a replaced account', async t => {
  for (const invalid of [{ trackId: 'kugou:' + 'F'.repeat(32) }, { url: kgURL + '?x=1' }, { preview: true }, { kind: 'unknown' }]) {
    const f = await fixture(t, { callKugou() {}, tracks: [kg], resolveKugou: async () => ({ ...kgGrant, ...invalid }) });
    assert.equal((await f.resolve(f.alice, '&source=kugou')).status, 422);
  }
  let calls = 0;
  const f = await fixture(t, {
    callKugou() {}, tracks: [{ ...kg, duration: 206 }, { ...kg, artist: '甲' }, { ...kg, title: '春日 (Live)' }],
    resolveKugou: async () => { calls++; return kgGrant; },
  });
  assert.equal((await f.resolve(f.alice, '&source=kugou')).status, 422);
  assert.equal(calls, 0);
  const accounts = { 一: { kugou: 'before' } };
  const switched = await fixture(t, { accounts, tracks: [kg], callKugou() {
    accounts.一.kugou = 'after';
    return kgMember;
  } });
  const late = await switched.resolve(switched.alice, '&source=kugou');
  assert.equal(late.status, 409);
  assert.equal(late.data.url, undefined);
});

test('a rejected Kugou session never reuses an earlier grant when an alternate is still available', async t => {
  const other = { ...kg, sourceId: 'AA'.repeat(16), id: 'kugou:' + 'AA'.repeat(16) };
  const f = await fixture(t, {
    tracks: [kg, other, netease], accounts: { 一: { kugou: 'expired' } },
    callKugou(method, params) {
      if (params.hash === hash) return kgMember;
      throw new ProviderError('KUGOU_LOGIN_EXPIRED', '酷狗登录已失效。', 410);
    },
    resolveTrack: async track => full(track, { bitrate: 128000 }),
  });
  const result = await f.resolve(f.alice, '&source=kugou');
  assert.equal(result.status, 200);
  assert.equal(result.data.resolvedPlatform, 'netease');
  assert.equal(f.accounts.一.kugou, undefined);
});

test('RoomClient removes Apple tracking data and validates both identities before playing a Kugou alternative', async t => {
  let result;
  const calls = [];
  const client = new RoomClient({
    storage: null, pollInterval: 0, heartbeatInterval: 0, requestTimeout: 0,
    eventSourceFactory: null, eventTarget: null, visibilityTarget: null,
    fetchImpl: async path => {
      const url = new URL(path, 'https://listen.test');
      calls.push(url);
      if (url.pathname === '/api/search') return Response.json({ platforms: [], tracks: [song, { ...song, id: 'apple:99', sourceId: '99' }] });
      if (url.pathname === '/api/resolve') return Response.json(result);
      return Response.json({ user: { username: '听众' }, appleRoomKugou: true,
        room: { revision: 1, playbackVersion: 1, current: song, queue: [], playing: false, position: 0, votes: [], members: [] },
        playlists: [], favorites: [], history: [], serverTime: Date.now() });
    },
  });
  t.after(() => client.disconnect());
  await client.connect();
  const data = await client.searchTracks('私人分享\nhttps://music.apple.com/us/album/abc/15?i=42&at=' + 'tracking'.repeat(16), { storefront: 'hk' });
  assert.deepEqual(data.tracks, [song]);
  assert.deepEqual(Object.fromEntries(calls.at(-1).searchParams), { q: 'apple:42', platform: 'apple', storefront: 'hk' });
  const count = calls.length;
  await assert.rejects(client.searchTracks('https://music.apple.com/cn/album/123'), { code: 'INVALID_APPLE_MUSIC_LINK' });
  assert.equal(calls.length, count);
  const valid = { ...kgGrant, trackId: song.id, resolvedPlatform: 'kugou', resolvedTrackId: kg.id };
  result = valid;
  assert.equal((await client.resolveTrack(song.id, { exclude: ['qq', 'netease'] })).url, kgURL);
  assert.equal(calls.at(-1).searchParams.get('kugou'), '1');
  assert.equal(calls.at(-1).searchParams.get('exclude'), 'qq,netease');
  for (result of [{ ...valid, trackId: kg.id }, { ...valid, trackId: 'apple:512' }, { ...valid, resolvedPlatform: 'qq' },
    { ...valid, resolvedTrackId: 'kugou:ABC' }, { ...valid, source: undefined }, { ...valid, preview: true }]) {
    await assert.rejects(client.resolveTrack(song.id), { code: 'INVALID_AUDIO_URL' });
  }
});

test('Kugou verification stops further attempts for the listener and leaves other Apple matches available', async t => {
  for (const available of [true, false]) {
    let attempts = 0;
    const other = { ...kg, sourceId: 'AA'.repeat(16), id: 'kugou:' + 'AA'.repeat(16) };
    const f = await fixture(t, { tracks: [kg, other, ...(available ? [netease] : [])],
      accounts: { 一: { kugou: 'connected' } },
      callKugou() { attempts++; throw new ProviderError('KUGOU_VERIFICATION_REQUIRED', '请验证。', 409); },
      resolveTrack: async track => full(track, { bitrate: 128000 }),
    });
    const result = await f.resolve(f.alice, '&source=kugou');
    assert.equal(attempts, 1);
    assert.equal(result.status, available ? 200 : 409);
    if (available) assert.equal(result.data.resolvedPlatform, 'netease');
    else assert.equal(result.data.error.code, 'KUGOU_VERIFICATION_REQUIRED');
    assert.equal(f.accounts.一.kugou, 'connected');
  }
});
