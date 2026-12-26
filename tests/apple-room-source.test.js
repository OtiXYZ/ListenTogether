import assert from 'node:assert/strict';
import test from 'node:test';
import { createHandler } from '../server/api.js';
import { LocalDatabase } from '../server/local-db.js';
import { MemoryPresence } from '../server/memory-presence.js';
import { sameRecording } from '../public/song-versions.js';

const song = { id: 'apple:42', sourceId: '42', platform: 'apple', title: '春日', artist: '甲 / 乙', album: '四季', duration: 210 };
const netease = { ...song, id: 'netease:13', platform: 'netease', sourceId: '13' };
const qq = { ...song, id: 'qq:Abc', platform: 'qq', sourceId: 'Abc', artist: '乙、甲', duration: 211 };
const full = (track, quality) => ({
  kind: 'full', quality, expiresAt: Date.now() + 180_000,
  url: track.platform === 'qq' ? 'https://aqqmusic.tc.qq.com/sample' : 'https://m10.music.126.net/sample',
});

async function fixture(t, { tracks = [netease, qq], resolveTrack, searchTracks, accounts = {} }) {
  const DB = new LocalDatabase({ dbPath: ':memory:' });
  t.after(() => DB.close());
  const env = {
    DB, PRESENCE: new MemoryPresence(), ALLOWED_USERNAMES: '一,二',
    MUSIC_ACCOUNTS: { cookie: (owner, platform) => accounts[owner.username]?.[platform] },
  };
  const searches = [];
  const handler = createHandler({
    checkMembership: async () => true, resolveTrack,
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
