import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createHandler } from '../server/api.js';
import { MemoryPresence } from '../server/memory-presence.js';
import { LocalD1 } from '../server/local-db.js';
import { ProviderError } from '../server/music-providers.js';
import { parseKugouCookie } from '../server/kugou-login.js';
import { kugouStreamURL } from '../public/catalog-sources.js';
import { checkedKugouURL } from '../public/room-client.js';

const sourceId = 'AC'.repeat(16);
const id = 'kugou:' + sourceId;
const song = {
  id, sourceId, platform: 'kugou', title: '共享测试录音', artist: '甲', album: '测试专辑', duration: 180,
  albumId: '19', kugouMixId: '123', kugouFileSize: 2880000, kugouRestricted: true,
};
const account = { userid: '321', token: 'private-donor-token', KUGOU_API_MID: '99999', KUGOU_API_DEV: 'D'.repeat(10) };
const donorCookie = JSON.stringify(account);
const donorDevice = 'donor-device-01';
const guestAccount = { userid: '654', token: 'private-guest-token', KUGOU_API_MID: '88888', KUGOU_API_DEV: 'E'.repeat(10) };
const guestCookie = JSON.stringify(guestAccount);
const guestDevice = 'guest-device-02';
const searchPath = '/api/search?q=测试&platform=kugou';
const noLinks = value => assert.doesNotMatch(JSON.stringify(value), /sharefs|fsandroid|fsmobile|shared-\d|untrusted\.invalid|\/yp\/full\//);
const noPrivate = value => assert.doesNotMatch(JSON.stringify(value), /private-donor-token|private-guest-token|KUGOU_API|donor-device-01|guest-device-02/);

function fixture(t, { member = true, guestLinked = false, publicTrack = false, losslessGrant = false } = {}) {
  const DB = new LocalD1({ dbPath: ':memory:' });
  t.after(() => DB.close());
  t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network request'));
  let clock = 1_800_000_000_000;
  const cookies = new Map([['甲', donorCookie]]);
  if (guestLinked) cookies.set('乙', guestCookie);
  const domains = new Map([['甲', donorDevice], ['乙', guestDevice]]);
  const grants = [];
  const deviceRequests = [];
  let beforeGrant;
  const service = {
    supports: platform => platform === 'kugou',
    cookie: (owner, platform) => platform === 'kugou' ? cookies.get(owner.username) : undefined,
    async kugouPlaybackDevice(owner, cookie) {
      deviceRequests.push(owner.username);
      assert.equal(cookie, cookies.get(owner.username));
      return domains.get(owner.username);
    },
    expireKugou(owner, cookie) {
      if (cookies.get(owner.username) !== cookie || !cookie) return false;
      cookies.delete(owner.username);
      return true;
    },
    status: () => ({ support: { kugou: true } }),
  };
  const row = publicTrack ? { ...song, kugouRestricted: false } : song;
  const handle = createHandler({
    now: () => clock,
    parseKugouCookie,
    checkMembership: async (platform, cookie) => {
      if (platform !== 'kugou') return null;
      if (cookie === donorCookie) return member;
      return cookie === guestCookie ? false : null;
    },
    searchTracks: async (_, { platform }) => ({
      tracks: platform === 'kugou' ? [row] : [],
      platforms: [{ platform: 'kugou', state: 'ok', total: platform === 'kugou' ? 1 : 0 }],
    }),
    resolveKugou: publicTrack ? async track => ({
      source: 'kugou', trackId: track.id, kind: 'full',
      url: 'https://sharefs.kugou.com/209912312359/' + 'c'.repeat(32) + '/v3/' + 'd'.repeat(32) + '/yp/full/public-1.mp3',
      quality: { label: '酷狗音乐', format: 'mp3', bitrate: 128000 }, expiresAt: clock + 90_000,
    }) : () => assert.fail('Restricted recording must not fall back to anonymous playback'),
    async callKugou(method, params, options) {
      if (method === 'album_audios') return {
        album_info: { album_name: '测试', album_id: 19 },
        song_data: { total: 1, song_list: [{
          base: { audio_name: song.title, author_name: song.artist, album_id: 19, album_audio_id: 123, is_publish: 1 },
          audio_info: { hash: sourceId, filesize: song.kugouFileSize, duration: 180000, extname: 'mp3' },
          copyright: { privilege_128: 10 }, deprecated: { pay_type: 0 },
        }] },
      };
      assert.equal(method, 'song_url');
      if (options.account.token === account.token) {
        assert.deepEqual(options.account, { ...account, dfid: donorDevice });
      } else if (options.account.token === guestAccount.token) {
        assert.deepEqual(options.account, { ...guestAccount, dfid: guestDevice });
      } else assert.fail('Unexpected Kugou account');
      const owner = options.account.token === account.token ? 'donor' : 'guest';
      if (beforeGrant && owner === 'donor') await beforeGrant();
      grants.push({ params, owner });
      if (owner === 'guest') throw new ProviderError('AUDIO_UNAVAILABLE', '模拟当前账号没有整曲权限。', 422);
      const segment = 'abcdef'[grants.length % 6].repeat(32);
      const lossless = losslessGrant && params.quality === 'flac';
      const url = 'https://fsandroid.kugou.com/209912312359/' + segment + '/v3/' + 'b'.repeat(32)
        + '/yp/full/shared-' + grants.length + (lossless ? '.flac' : '.mp3');
      return {
        status: 1, errcode: 0, hash: sourceId, req_hash: sourceId, album_audio_id: 123,
        fileSize: song.kugouFileSize, timeLength: song.duration, extName: lossless ? 'flac' : 'mp3',
        bitRate: lossless ? 1411 : 128, url: [url],
      };
    },
  });
  const env = { DB, ALLOWED_USERNAMES: '甲,乙', PRESENCE: new MemoryPresence(), MUSIC_ACCOUNTS: service };
  async function request(path, cookie, data) {
    const response = await handle(new Request('https://listen.test' + path, {
      method: data ? 'POST' : 'GET',
      headers: { ...(cookie && { cookie }), ...(data && { origin: 'https://listen.test', 'content-type': 'application/json' }) },
      body: data && JSON.stringify(data),
    }), env);
    return { status: response.status, response, data: await response.json() };
  }
  async function login(username) {
    const result = await request('/api/login', null, { username });
    assert.equal(result.status, 200, JSON.stringify(result.data.error));
    return result.response.headers.get('set-cookie').split(';')[0];
  }
  const persisted = () => ['room', 'user_playlists', 'user_library'].map(table => DB.database.prepare(`SELECT * FROM ${table}`).all());
  return {
    request, login, persisted, grants, deviceRequests,
    advance(ms) { clock += ms; }, delayGrant(fn) { beforeGrant = fn; }, disconnect(username = '甲') { cookies.delete(username); },
  };
}

async function joinRoom(t, options = {}) {
  const f = fixture(t, options);
  const owner = await f.login('甲'), guest = await f.login('乙');
  const created = await f.request('/api/spaces', owner, { action: 'create', name: '晚风' });
  assert.equal(created.status, 201, JSON.stringify(created.data.error));
  const roomId = created.data.room.id;
  const joined = await f.request('/api/spaces', guest, { action: 'join', expectedRoomId: roomId });
  assert.equal(joined.status, 200, JSON.stringify(joined.data.error));
  const scope = 'space=room&roomId=' + roomId;
  const route = '/api/room?' + scope;
  const consent = await f.request('/api/room/source-sharing?' + scope, owner,
    { roomId, platform: 'kugou', enabled: true, consent: 'sharing-v1' });
  assert.equal(consent.status, options.member === false ? 409 : 200, JSON.stringify(consent.data));
  return { ...f, owner, guest, roomId, route, scope, resolvePath: '/api/resolve?trackId=' + encodeURIComponent(id) + '&' + scope };
}

async function startRoom(t, options = {}) {
  const f = await joinRoom(t, options);
  const { owner, route, scope } = f;
  const found = await f.request(searchPath + '&' + scope, owner);
  assert.equal(found.status, 200, JSON.stringify(found.data.error));
  const added = await f.request(route, owner, { action: 'enqueue', trackId: id });
  assert.equal(added.status, 200, JSON.stringify(added.data.error));
  assert.equal(added.data.room.current.id, id);
  return f;
}

async function waitForSharing(f, session, active = true) {
  const deadline = Date.now() + 2000;
  let room;
  do {
    const snapshot = await f.request(f.route, session);
    assert.equal(snapshot.status, 200, JSON.stringify(snapshot.data.error));
    room = snapshot.data.room;
    if (room.sourceSharing?.kugou?.active === active) return room;
    await delay(10);
  } while (Date.now() < deadline);
  assert.fail('Kugou sharing did not become ' + active + ': ' + JSON.stringify(room?.sourceSharing));
}

function sharedPlayback(result) {
  assert.equal(result.status, 200, JSON.stringify(result.data.error));
  assert.equal(result.data.source, 'kugou');
  assert.equal(result.data.kind, 'full');
  assert.equal(result.data.trackId, id);
  assert.equal(result.data.shared, true);
  assert.equal(result.data.accountSource, true);
  const lossless = result.data.quality?.format === 'flac' && result.data.quality?.lossless === true;
  assert.ok(kugouStreamURL(result.data.url, { account: true, lossless }), 'shared URL must be a validated account URL');
  assert.equal(checkedKugouURL(result.data, id), result.data.url);
  assert.ok(result.data.expiresAt > Date.now() - 1000);
  noPrivate(result.data);
}

for (const guestLinked of [false, true]) {
  test('guest can request the first restricted Kugou recording without prefetching audio, linked=' + guestLinked, async t => {
    const f = await joinRoom(t, { guestLinked });
    await waitForSharing(f, f.owner);
    const result = await f.request(searchPath + '&' + f.scope, f.guest);
    assert.equal(result.data.tracks[0].catalogOnly, !guestLinked);
    assert.equal(result.data.tracks[0].kugouRestricted, true);
    const added = await f.request(f.route, f.guest, { action: 'enqueue', trackId: id });
    assert.equal(added.status, 200, JSON.stringify(added.data.error));
    assert.equal(added.data.room.current.id, id);
    assert.equal(added.data.room.current.requestedBy, '乙');
    assert.equal(f.grants.length, 0);
    assert.equal(f.deviceRequests.length, 0);
    noPrivate(added.data);
    noLinks(added.data);
    const playback = await f.request(f.resolvePath + '&quality=standard', f.guest);
    sharedPlayback(playback);
    assert.deepEqual(f.grants.map(item => item.owner), guestLinked ? ['guest', 'donor'] : ['donor']);
    noPrivate(f.persisted());
    noLinks(f.persisted());
  });
}

test('a request in the random pool does not reserve access if the member leaves before playback', async t => {
  const f = await joinRoom(t);
  await waitForSharing(f, f.owner);
  await f.request(searchPath + '&' + f.scope, f.guest);
  const mode = await f.request(f.route, f.owner, { action: 'room-playback-mode', mode: 'random' });
  assert.equal(mode.status, 200);
  const result = await f.request(f.route, f.guest, { action: 'enqueue', trackId: id });
  assert.equal(result.status, 200, JSON.stringify(result.data.error));
  assert.deepEqual(result.data.room.roomPlayback.pool.map(item => item.id), [id]);
  assert.equal((await f.request('/api/spaces', f.owner, { action: 'leave' })).status, 200);
  const playback = await f.request(f.resolvePath, f.guest);
  assert.equal(playback.status, 422);
  assert.equal(playback.data.error.code, 'AUDIO_UNAVAILABLE');
  assert.equal(f.grants.length, 0);
  noLinks(f.persisted());
});

test('a music page can supply a room request but not a personal playback grant', async t => {
  const f = await joinRoom(t);
  await waitForSharing(f, f.owner);
  const page = await f.request('/api/music-page?' + f.scope + '&view=album&platform=kugou&catalogId=19', f.guest);
  assert.equal(page.status, 200, JSON.stringify(page.data.error));
  assert.equal(page.data.tracks[0].catalogOnly, true);
  const result = await f.request(f.route, f.guest, { action: 'enqueue', trackId: id, pageId: page.data.pageId });
  assert.equal(result.status, 200, JSON.stringify(result.data.error));
  assert.equal(result.data.room.current.id, id);
  assert.equal(result.data.room.current.catalogOnly, undefined);
  assert.equal(f.grants.length, 0);
});

test('a guest can add a restricted recording to a room playlist but a departed member cannot support starting it', async t => {
  const f = await joinRoom(t);
  await waitForSharing(f, f.owner);
  await f.request(searchPath + '&' + f.scope, f.guest);
  const created = await f.request(f.route, f.guest, { action: 'room-playlist-edit', operation: 'create', name: '点歌' });
  const playlistId = created.data.playlist.id;
  const added = await f.request(f.route, f.guest, { action: 'room-playlist-edit', operation: 'append', playlistId, trackId: id });
  assert.equal(added.status, 200, JSON.stringify(added.data.error));
  const playlist = (await f.request('/api/room-playlists?' + f.scope + '&id=' + playlistId, f.guest)).data.playlist;
  assert.equal(playlist.tracks[0].requestedBy, '乙');
  await f.request('/api/spaces', f.owner, { action: 'leave' });
  const start = await f.request(f.route, f.guest, {
    action: 'room-playlist-start', playlistId, playlistVersion: playlist.version,
    currentId: null, playbackVersion: added.data.room.playbackVersion,
  });
  assert.equal(start.status, 422, JSON.stringify(start.data.error));
  assert.equal((await f.request(f.route, f.guest)).data.room.current, null);
  assert.equal(f.grants.length, 0);
});

test('a search result gives no room request rights after disconnect or in solo', async t => {
  const f = await joinRoom(t);
  await waitForSharing(f, f.owner);
  await f.request(searchPath + '&' + f.scope, f.guest);
  const data = { action: 'enqueue', trackId: id };
  const soloGuest = await f.login('乙');
  assert.equal((await f.request('/api/bootstrap?space=solo', soloGuest)).status, 200);
  assert.equal((await f.request(searchPath + '&space=solo', soloGuest)).status, 200);
  const solo = await f.request('/api/room?space=solo', soloGuest, data);
  assert.equal(solo.status, 422, JSON.stringify(solo.data.error));
  assert.equal(solo.data.error.code, 'AUDIO_UNAVAILABLE');
  const other = await f.request('/api/spaces', soloGuest, { action: 'create', name: '另一个房间' });
  assert.equal(other.status, 201);
  const anotherRoom = 'space=room&roomId=' + other.data.room.id;
  await f.request(searchPath + '&' + anotherRoom, soloGuest);
  const separate = await f.request('/api/room?' + anotherRoom, soloGuest, data);
  assert.equal(separate.status, 422, JSON.stringify(separate.data.error));
  f.disconnect();
  const refused = await f.request(f.route, f.guest, data);
  assert.equal(refused.status, 422, JSON.stringify(refused.data.error));
  assert.equal((await f.request(f.route, f.guest)).data.room.current, null);
  assert.equal(f.grants.length, 0);
});

test('leaving and rejoining a room clears the prior account consent', async t => {
  const f = await joinRoom(t);
  assert.equal((await f.request(f.route, f.owner)).data.room.sourceSharing.kugou.mine, true);
  assert.equal((await f.request('/api/spaces', f.owner, { action: 'leave' })).status, 200);
  assert.equal((await f.request('/api/spaces', f.owner, { action: 'join', expectedRoomId: f.roomId })).status, 200);
  const room = (await f.request(f.route, f.owner)).data.room;
  assert.deepEqual(room.sourceSharing.kugou, { active: false, mine: false, connected: true });
  assert.equal((await f.request(f.route, f.guest)).data.room.sourceSharing.kugou.active, false);
});

test('an online verified Kugou member shares the current room recording until they leave', async t => {
  const f = await startRoom(t);
  const room = await waitForSharing(f, f.owner);
  assert.deepEqual(room.sourceSharing.kugou, { active: true, mine: true, connected: true });
  const guestRoom = (await f.request(f.route, f.guest)).data.room;
  assert.deepEqual(guestRoom.sourceSharing.kugou, { active: true, mine: false, connected: false });

  const before = f.grants.length;
  const shared = await f.request(f.resolvePath + '&quality=standard', f.guest);
  sharedPlayback(shared);
  assert.equal(f.grants.length, before + 1);
  assert.equal(f.grants.at(-1).owner, 'donor');
  assert.ok(f.deviceRequests.includes('甲'));
  noLinks(guestRoom);
  noLinks(f.persisted());

  const own = await f.request(f.resolvePath + '&quality=standard', f.owner);
  assert.equal(own.status, 200, JSON.stringify(own.data.error));
  assert.equal(own.data.shared, undefined);
  assert.equal(own.data.accountSource, true);

  assert.equal((await f.request('/api/spaces', f.owner, { action: 'leave' })).status, 200);
  const denied = await f.request(f.resolvePath + '&quality=standard', f.guest);
  assert.equal(denied.status, 422);
  assert.equal(denied.data.error.code, 'AUDIO_UNAVAILABLE');
  assert.equal(denied.data.shared, undefined);
  noLinks(denied.data);
});

test('a Kugou account without a verified membership is never offered for room sharing', async t => {
  const f = await startRoom(t, { member: false });
  const first = await waitForSharing(f, f.owner, false);
  assert.deepEqual(first.sourceSharing.kugou, { active: false, mine: false, connected: true });
  await delay(30);
  const before = f.grants.length;
  const denied = await f.request(f.resolvePath + '&quality=standard', f.guest);
  assert.equal(denied.status, 422);
  assert.equal(denied.data.error.code, 'AUDIO_UNAVAILABLE');
  assert.equal(denied.data.shared, undefined);
  noLinks(denied.data);
  assert.equal(f.grants.length, before);
  const own = await f.request(f.resolvePath + '&quality=standard', f.owner);
  assert.equal(own.status, 200, JSON.stringify(own.data.error));
  assert.equal(own.data.accountSource, true);
  assert.equal(own.data.shared, undefined);
});

test('a late Kugou shared grant cannot enter a new playback version', async t => {
  const f = await startRoom(t);
  await waitForSharing(f, f.owner);
  const version = (await f.request(f.route, f.guest)).data.room.playbackVersion;
  const started = Promise.withResolvers(), resume = Promise.withResolvers();
  f.delayGrant(() => { started.resolve(); return resume.promise; });
  const pending = f.request(f.resolvePath + '&quality=standard', f.guest);
  await started.promise;
  const seek = await f.request(f.route, f.owner, { action: 'seek', currentId: id, position: 12, playbackVersion: version });
  assert.equal(seek.status, 200, JSON.stringify(seek.data.error));
  resume.resolve();
  const stale = await pending;
  assert.equal(stale.status, 409);
  assert.equal(stale.data.error.code, 'INVALID_AUDIO_SOURCE');
  assert.equal(stale.data.url, undefined);
  noLinks(stale.data);

  f.delayGrant(null);
  const fresh = await f.request(f.resolvePath + '&quality=standard', f.guest);
  sharedPlayback(fresh);
  assert.ok(f.grants.length >= 3);
  assert.notEqual(fresh.data.url, undefined);
});

test('a listener whose own Kugou account is refused can use another member\'s verified grant', async t => {
  const f = await startRoom(t, { guestLinked: true });
  await waitForSharing(f, f.owner);
  const before = f.grants.length;
  const guestRoom = (await f.request(f.route, f.guest)).data.room;
  assert.deepEqual(guestRoom.sourceSharing.kugou, { active: true, mine: false, connected: true });
  const shared = await f.request(f.resolvePath + '&quality=standard', f.guest);
  sharedPlayback(shared);
  assert.equal(f.grants.length, before + 2);
  assert.deepEqual(f.grants.slice(-2).map(grant => grant.owner), ['guest', 'donor']);
  noLinks(f.persisted());
});

test('disconnecting the Kugou member stops new shared playback', async t => {
  const f = await startRoom(t);
  await waitForSharing(f, f.owner);
  sharedPlayback(await f.request(f.resolvePath + '&quality=standard', f.guest));
  f.disconnect('甲');
  const room = (await f.request(f.route, f.guest)).data.room;
  assert.equal(room.sourceSharing.kugou.active, false);
  assert.equal(room.sourceSharing.kugou.connected, false);
  const denied = await f.request(f.resolvePath + '&quality=standard', f.guest);
  assert.equal(denied.status, 422);
  assert.equal(denied.data.shared, undefined);
  noLinks(denied.data);
});

test('a lossless Kugou member grant upgrades a guest over the public standard room source', async t => {
  const f = await startRoom(t, { publicTrack: true, losslessGrant: true });
  await waitForSharing(f, f.owner);
  const shared = await f.request(f.resolvePath + '&quality=lossless', f.guest);
  sharedPlayback(shared);
  assert.equal(shared.data.quality.lossless, true);
  assert.equal(shared.data.quality.format, 'flac');
  assert.equal(shared.data.qualityLimited, false);
  assert.match(shared.data.url, /\.flac$/);
  assert.equal(f.grants.at(-1).owner, 'donor');
});
