import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createHandler } from '../server/api.js';
import { LocalD1 } from '../server/local-db.js';
import { createLocalServer } from '../server/local-server.js';
import { ProviderError } from '../server/music-providers.js';

const DONOR = 'MUSIC_U=fixture-donor-cookie';
const SECOND_DONOR = 'MUSIC_U=fixture-second-cookie';
const QQ_DONOR = 'uin=123; qqmusic_key=fixture-donor-cookie';
const OWN = 'MUSIC_U=fixture-listener-cookie';
const TRACK = 'netease:1';
const NEXT_TRACK = 'netease:2';
const QQ_TRACK = 'qq:FixtureQQTrack01';
const donorUrl = 'https://m10.music.126.net/room-fixture/donor.flac?signature=fixture-donor-ticket';
const secondDonorUrl = 'https://m10.music.126.net/room-fixture/second.flac?signature=fixture-second-ticket';
const qqDonorUrl = 'https://aqqmusic.tc.qq.com/room-fixture/donor.flac?vkey=fixture-donor-ticket';
const ownUrl = 'https://m10.music.126.net/room-fixture/listener.mp3';
const publicCandidate = {
  kind: 'client-check', source: 'netease-public-outer',
  url: 'https://music.163.com/song/media/outer/url?id=1.mp3',
  quality: null, requestedQuality: 'lossless', qualityLimited: true, expiresAt: null,
};
const state = (active = false, mine = false, connected = false) => ({ active, mine, connected });
const tracks = [1, 2].map(sourceId => ({ platform: 'netease', sourceId: String(sourceId), title: `测试歌曲 ${sourceId}`, duration: 180 }));
const qqTrack = { platform: 'qq', sourceId: 'FixtureQQTrack01', title: 'QQ 测试歌曲', duration: 180 };

function full(url, now, lossless = true) {
  return { kind: 'full', url, expiresAt: now + 120_000, quality: { level: lossless ? 'lossless' : 'standard', format: lossless ? 'FLAC' : 'MP3', lossless } };
}

function assertNotShared(result) {
  assert.notEqual(result.data.shared, true);
  assert.notEqual(result.data.url, donorUrl);
  assert.notEqual(result.data.url, secondDonorUrl);
}

function assertPrivate(value) {
  assert.doesNotMatch(JSON.stringify(value), /fixture-(?:donor|second)-(?:cookie|ticket)|fixture-listener-cookie|\b(?:sidHash|donorId|donorName|donorSid)\b/);
}

function membership(platform, cookie) {
  if (platform === 'netease' && [DONOR, SECOND_DONOR].includes(cookie)) return true;
  if (platform === 'qq' && cookie === QQ_DONOR) return true;
  return cookie === OWN ? false : null;
}

async function fixture(t, { resolveDonor, checkMembership = async (platform, cookie) => membership(platform, cookie),
  random = () => 0.5, accountsEnabled = true, legacySharing = true, observedTrackVip, observeTrack } = {}) {
  const database = new LocalD1({ dbPath: ':memory:' });
  let time = 1_800_000_000_000;
  const accounts = new Map();
  const calls = [];
  const accountKey = (owner, platform) => `${owner.sidHash}:${platform}`;
  const cookie = (owner, platform) => accounts.get(accountKey(owner, platform));
  const disconnect = (owner, platform) => { accounts.delete(accountKey(owner, platform)); };
  const musicAccounts = {
    cookie,
    status: owner => ({ accounts: Object.fromEntries(['netease', 'qq'].map(platform => [platform, { connected: Boolean(cookie(owner, platform)) }])) }),
    disconnect,
    clearSession: owner => { disconnect(owner, 'netease'); disconnect(owner, 'qq'); },
  };
  const handler = createHandler({
    now: () => time,
    checkMembership,
    random,
    importPlaylist: async url => {
      if (url === 'qq:123') return { platform: 'qq', id: '123', title: 'QQ 测试歌单', tracks: [qqTrack] };
      const longerDuration = url === 'netease:456';
      return { platform: 'netease', id: longerDuration ? '456' : '123', title: '网易云测试歌单',
        tracks: longerDuration ? tracks.map(track => ({ ...track, duration: 240 })) : tracks };
    },
    resolveTrack: async (track, options) => {
      observeTrack?.(track);
      calls.push({ id: track.id, cookie: options.cookie });
      if (track.id === TRACK && observedTrackVip !== undefined) options.onTrackVip(observedTrackVip);
      if (track.platform === 'qq' && options.cookie === QQ_DONOR) return full(qqDonorUrl, time);
      if (track.platform === 'netease' && [DONOR, SECOND_DONOR].includes(options.cookie)) {
        return resolveDonor ? resolveDonor(track, options, time) : full(options.cookie === DONOR ? donorUrl : secondDonorUrl, time);
      }
      if (options.cookie === OWN) return full(ownUrl, time, false);
      if (['preview', 'unknown'].includes(options.cookie)) return { ...full(ownUrl, time, false), kind: options.cookie };
      if (options.cookie === 'client-check') return publicCandidate;
      throw new ProviderError('AUDIO_UNAVAILABLE', '模拟平台没有为本机提供完整音源。');
    },
  });
  const env = { ALLOWED_USERNAMES: '柠七,叶舟,丰年听雨,奶冻', ...(accountsEnabled ? { MUSIC_ACCOUNTS: musicAccounts } : {}), ...(legacySharing ? { LEGACY_ROOM_SHARING: '1' } : {}) };
  const app = createLocalServer({ database, handler, env, eventInterval: 35 });
  t.after(async () => { await app.close(); database.close(); });
  const { port } = await app.listen(0, '127.0.0.1');
  const origin = `http://127.0.0.1:${port}`;

  const request = async (path, session, { method = 'GET', body } = {}) => {
    const response = await fetch(`${origin}${path}`, {
      method, signal: AbortSignal.timeout(3000),
      headers: { ...(session ? { Cookie: session } : {}), ...(body ? { Origin: origin, 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, headers: response.headers, data: await response.json() };
  };
  const post = (path, session, body) => request(path, session, { method: 'POST', body });
  const login = async username => {
    const result = await post('/api/login', null, { username });
    assert.equal(result.status, 200);
    return result.headers.get('set-cookie').split(';')[0];
  };
  const bind = (session, credential, platform = 'netease') => {
    const token = session.split(';')[0].slice(session.indexOf('=') + 1);
    accounts.set(accountKey({ sidHash: createHash('sha256').update(token).digest('hex') }, platform), credential);
  };
  const action = (session, body) => post('/api/room', session, body);
  const room = async session => (await request('/api/room', session)).data.room;
  const waitForSharing = async (session, platform = 'netease', expectedMine = true) => {
    const deadline = Date.now() + 2000;
    do {
      const snapshot = await room(session);
      if (snapshot?.sourceSharing?.[platform]?.mine === expectedMine) return snapshot;
      await delay(15);
    } while (Date.now() < deadline);
    assert.fail(`The ${platform} sharing state did not become ${expectedMine ? 'active' : 'inactive'}`);
  };
  const resolve = (session, trackId = TRACK) => request(`/api/resolve?trackId=${encodeURIComponent(trackId)}&quality=lossless`, session);
  const consent = (session, platform = 'netease', enabled = true) => post('/api/room/source-sharing', session,
    { roomId: 'shared', platform, enabled, consent: 'sharing-v1' });
  const prepare = async ({ bindDonor = true, optIn = true } = {}) => {
    const a = await login('柠七');
    const b = await login('叶舟');
    if (accountsEnabled && bindDonor) bind(a, DONOR);
    assert.equal((await post('/api/playlists/import', a, { url: 'netease:123' })).status, 200);
    assert.equal((await post('/api/playlists/import', b, { url: 'qq:123' })).status, 200);
    assert.equal((await action(a, { action: 'enqueue', trackId: TRACK })).status, 200);
    assert.equal((await action(a, { action: 'enqueue', trackId: NEXT_TRACK })).status, 200);
    assert.equal((await action(a, { action: 'play' })).status, 200);
    if (accountsEnabled && legacySharing && bindDonor && optIn) assert.equal((await consent(a)).status, 200);
    return { a, b };
  };
  return { origin, request, post, login, bind, consent, action, room, waitForSharing, resolve, prepare, calls, advance: ms => { time += ms; } };
}

test('verified member sharing requires opt-in and only belongs to the bound session', async t => {
  const f = await fixture(t);
  const { a, b } = await f.prepare({ bindDonor: false });
  assert.deepEqual((await f.request('/api/room', b)).data.room.sourceSharing, { netease: state(), qq: state() });
  assert.equal((await f.resolve(b)).status, 422);
  assert.ok((await f.post('/api/room/source-sharing', b, { platform: 'netease', enabled: true })).status >= 400);

  f.bind(a, DONOR);
  f.bind(a, 'uin=123; qqmusic_key=fixture-unknown-cookie', 'qq');
  assert.equal((await f.request('/api/bootstrap', a)).status, 200);
  assert.deepEqual((await f.room(a)).sourceSharing.netease, state(false, false, true));
  assertNotShared(await f.resolve(b));
  assert.equal((await f.post('/api/room/source-sharing', a, { roomId: 'shared', platform: 'netease', enabled: true })).status, 400);
  assert.equal((await f.consent(a, 'qq')).status, 409);
  assert.equal((await f.consent(a)).status, 200);
  const ownRoom = await f.waitForSharing(a);
  assert.deepEqual(ownRoom.sourceSharing, { netease: state(true, true, true), qq: state(false, false, true) });
  assert.equal((await f.consent(b, 'netease', false)).status, 200);
  assert.deepEqual((await f.room(a)).sourceSharing.netease, state(true, true, true));

  const duplicate = await f.login('柠七');
  assert.notEqual(duplicate, a);
  assert.deepEqual((await f.request('/api/room', duplicate)).data.room.sourceSharing.netease, state(true));
  const listenerView = await f.room(b);
  assert.deepEqual(listenerView.members.find(member => member.name === '柠七').musicMembership, { netease: true });
  assert.equal(listenerView.members.find(member => member.name === '叶舟').musicMembership, undefined);
  f.bind(duplicate, QQ_DONOR, 'qq');
  assert.equal((await f.consent(duplicate, 'qq')).status, 200);
  await f.waitForSharing(duplicate, 'qq');
  const combined = await f.room(b);
  assert.equal(combined.members.length, 2);
  assert.deepEqual(combined.members.find(member => member.name === '柠七').musicMembership, { netease: true, qq: true });
  assertPrivate(combined);
  assert.equal((await f.request('/api/music-accounts/qq', duplicate, { method: 'DELETE', body: {} })).status, 200);
  assert.deepEqual((await f.room(b)).members.find(member => member.name === '柠七').musicMembership, { netease: true });
  const mutation = await f.action(a, { action: 'rename', name: '隔离测试房间' });
  assert.deepEqual(mutation.data.room.sourceSharing, { netease: state(true, true, true), qq: state(false, false, true) });
  assert.deepEqual((await f.request('/api/bootstrap', b)).data.room.sourceSharing, { netease: state(true), qq: state() });
  assertPrivate(mutation.data.room);
});

test('a legacy song picks up verified metadata on resolve without changing playback authorization', async t => {
  const f = await fixture(t, { observedTrackVip: true });
  const { a, b } = await f.prepare({ bindDonor: false });
  assert.equal((await f.room(a)).current.vip, undefined);
  assert.equal((await f.resolve(a)).status, 422);
  assert.equal((await f.room(b)).current.vip, true);
  const bootstrap = (await f.request('/api/bootstrap', a)).data;
  assert.deepEqual(bootstrap.playlists[0].tracks.map(track => track.vip), [true, undefined]);
  assert.equal(bootstrap.room.members.some(member => member.musicMembership), false);
});

test('a late positive membership check cannot enable a disconnected or replaced account', async t => {
  for (const reason of ['disconnect and reconnect', 'replace account']) {
    await t.test(reason, async t => {
      let started, finish, first = true;
      const entered = new Promise(resolve => { started = resolve; });
      const blocked = new Promise(resolve => { finish = resolve; });
      const f = await fixture(t, { checkMembership: async (_platform, cookie) => {
        if (cookie !== DONOR || !first) return false;
        first = false;
        started();
        return blocked;
      } });
      const { a, b } = await f.prepare({ bindDonor: false });
      f.bind(a, DONOR);
      const pending = f.consent(a);
      try {
        const bootstrap = await f.request('/api/bootstrap', a);
        assert.equal(bootstrap.status, 200, 'room startup does not wait for membership');
        assert.deepEqual(bootstrap.data.room.sourceSharing.netease, state(false, false, true));
        assert.equal(await Promise.race([entered.then(() => 'started'), delay(1500, 'timeout', { ref: false })]), 'started');
        if (reason === 'disconnect and reconnect') {
          assert.equal((await f.request('/api/music-accounts/netease', a, { method: 'DELETE', body: {} })).status, 200);
          f.bind(a, DONOR);
        } else f.bind(a, OWN);
      } finally { finish(true); }
      assert.equal((await pending).status, 409);
      for (let attempt = 0; attempt < 3; attempt++) {
        assert.deepEqual((await f.room(a)).sourceSharing.netease, state(false, false, true));
        await delay(15);
      }
      const result = await f.resolve(b);
      assert.equal(result.status, 422);
      assertNotShared(result);
    });
  }
});

test('sharing defaults off, requires the current room and stops on withdrawal', async t => {
  let checks = 0;
  const f = await fixture(t, { checkMembership: async () => { checks++; return true; } });
  const { a, b } = await f.prepare({ optIn: false });
  assert.deepEqual((await f.room(a)).sourceSharing.netease, state(false, false, true));
  assert.equal((await f.post('/api/room/source-sharing', a, {
    platform: 'netease', roomId: 'other', enabled: true, consent: 'sharing-v1',
  })).status, 400);
  assert.equal(checks, 0);
  assertNotShared(await f.resolve(b));
  assert.equal((await f.consent(a)).status, 200);
  assert.equal((await f.resolve(b)).data.shared, true);
  assert.equal((await f.post('/api/room/source-sharing', a, {
    roomId: 'shared', platform: 'netease', enabled: false,
  })).status, 200);
  assert.deepEqual((await f.room(a)).sourceSharing.netease, state(false, false, true));
  assertNotShared(await f.resolve(b));
});

test('a listener uses their own complete source before sharing and never shares queued or other-platform tracks', async t => {
  const f = await fixture(t);
  const { a, b } = await f.prepare();
  await f.waitForSharing(a);

  f.bind(b, OWN);
  const own = await f.resolve(b);
  assert.equal(own.status, 200);
  assert.equal(own.data.url, ownUrl);
  assertNotShared(own);
  assert.deepEqual(f.calls, [{ id: TRACK, cookie: OWN }]);

  const unbound = await f.login('丰年听雨');
  const denied = await f.resolve(unbound);
  assert.equal(denied.status, 200);
  assert.equal(denied.data.shared, true);
  assert.equal(denied.data.url, donorUrl);
  assert.equal(denied.data.kind, 'full');
  assert.equal(denied.data.quality.lossless, true);
  assert.doesNotMatch(JSON.stringify({ ...denied.data, url: undefined }), /fixture-donor|\b(?:sidHash|donor|owner|username|nickname|cookie)\b/);

  for (const kind of ['preview', 'unknown', 'client-check']) {
    f.bind(b, kind);
    const fallback = await f.resolve(b);
    assert.equal(fallback.status, 200);
    assert.equal(fallback.data.shared, true);
    assert.equal(fallback.data.url, donorUrl);
  }

  assert.equal((await f.resolve(unbound, NEXT_TRACK)).status, 422);
  assert.equal((await f.resolve(b, QQ_TRACK)).status, 422);
  assert.equal(f.calls.some(call => call.id !== TRACK && call.cookie === DONOR), false);
});

test('a public NetEase candidate still reaches the client when no donor has a complete source', async t => {
  const f = await fixture(t, { resolveDonor: (_track, _options, now) => ({ ...full(donorUrl, now), kind: 'preview' }) });
  const { a, b } = await f.prepare({ bindDonor: false });
  f.bind(b, 'client-check');

  const withoutDonor = await f.resolve(b);
  assert.equal(withoutDonor.status, 200);
  assert.equal(withoutDonor.data.kind, publicCandidate.kind);
  assert.equal(withoutDonor.data.url, publicCandidate.url);
  assertNotShared(withoutDonor);

  f.bind(a, DONOR);
  assert.equal((await f.consent(a)).status, 200);
  await f.waitForSharing(a);
  const withoutFullSource = await f.resolve(b);
  assert.equal(withoutFullSource.status, 200);
  assert.equal(withoutFullSource.data.kind, publicCandidate.kind);
  assert.equal(withoutFullSource.data.url, publicCandidate.url);
  assertNotShared(withoutFullSource);
  assert.deepEqual(f.calls.filter(call => call.cookie === DONOR), [{ id: TRACK, cookie: DONOR }]);
});

test('sharing only returns complete donor sources on the correct platform CDN', async t => {
  for (const [reason, badSource] of [['preview', { kind: 'preview' }], ['unknown', { kind: 'unknown' }], ['other CDN', { url: qqDonorUrl }]]) {
    await t.test(reason, async t => {
      const f = await fixture(t, { resolveDonor: (_track, _options, now) => ({ ...full(donorUrl, now), ...badSource }) });
      const { a, b } = await f.prepare();
      await f.waitForSharing(a);
      const result = await f.resolve(b);
      assert.ok(result.status >= 400);
      assertNotShared(result);
      assertPrivate(result.data);
    });
  }
});

test('QQ sharing uses the donor QQ binding independently of NetEase', async t => {
  const f = await fixture(t);
  const a = await f.login('柠七');
  const b = await f.login('叶舟');
  f.bind(a, QQ_DONOR, 'qq');
  assert.equal((await f.consent(a, 'qq')).status, 200);
  assert.equal((await f.post('/api/playlists/import', a, { url: 'qq:123' })).status, 200);
  assert.equal((await f.action(a, { action: 'enqueue', trackId: QQ_TRACK })).status, 200);
  assert.equal((await f.action(a, { action: 'play' })).status, 200);
  await f.waitForSharing(a, 'qq');
  const result = await f.resolve(b, QQ_TRACK);
  assert.equal(result.status, 200);
  assert.equal(result.data.shared, true);
  assert.equal(result.data.url, qqDonorUrl);
  assert.deepEqual((await f.request('/api/room', b)).data.room.sourceSharing, { netease: state(), qq: state(true) });
  assert.deepEqual(f.calls, [{ id: QQ_TRACK, cookie: undefined }, { id: QQ_TRACK, cookie: QQ_DONOR }]);
});

test('eligible donors are chosen randomly and another donor is tried after a refusal', async t => {
  async function prepareDonors(f) {
    const { a, b } = await f.prepare();
    const second = await f.login('丰年听雨');
    f.bind(second, SECOND_DONOR);
    assert.equal((await f.consent(second)).status, 200);
    await f.waitForSharing(a);
    await f.waitForSharing(second);
    return b;
  }

  const selected = new Set();
  for (const draw of [0, 0.999]) {
    const f = await fixture(t, { random: () => draw });
    const b = await prepareDonors(f);
    const result = await f.resolve(b);
    assert.equal(result.data.shared, true);
    selected.add(result.data.url);
  }
  assert.deepEqual(selected, new Set([donorUrl, secondDonorUrl]));

  const attempted = [];
  const f = await fixture(t, { random: () => 0, resolveDonor: (_track, options, now) => {
    attempted.push(options.cookie);
    if (attempted.length === 1) throw new ProviderError('AUDIO_UNAVAILABLE', '模拟第一个会员的曲目不可用。');
    return full(options.cookie === DONOR ? donorUrl : secondDonorUrl, now);
  } });
  const b = await prepareDonors(f);
  const result = await f.resolve(b);
  assert.equal(result.data.shared, true);
  assert.equal(result.data.url, attempted[1] === DONOR ? donorUrl : secondDonorUrl);
  assert.deepEqual(new Set(attempted), new Set([DONOR, SECOND_DONOR]));
});

test('the current song and preloaded next song resolve with room durations despite older library copies', async t => {
  const requested = [];
  const f = await fixture(t, { observeTrack: track => requested.push([track.id, track.duration]) });
  const { b } = await f.prepare({ bindDonor: false });
  f.bind(b, OWN);
  assert.equal((await f.post('/api/playlists/import', b, { url: 'netease:456' })).status, 200);
  const preview = await f.request('/api/resolve?trackId=' + encodeURIComponent(TRACK) + '&quality=lossless&preview=1', b);
  assert.equal(preview.status, 200);
  for (const id of [TRACK, NEXT_TRACK]) assert.equal((await f.resolve(b, id)).status, 200);
  assert.deepEqual(requested, [[TRACK, 240], [TRACK, 180], [NEXT_TRACK, 180]]);
  const { data } = await f.request('/api/bootstrap', b);
  assert.equal(data.playlists.flatMap(list => list.tracks).find(track => track.id === TRACK).duration, 240);
});

test('listener library metadata cannot extend the room track lifetime for sharing', async t => {
  const f = await fixture(t);
  const { a, b } = await f.prepare();
  assert.equal((await f.post('/api/playlists/import', b, { url: 'netease:456' })).status, 200);
  await f.waitForSharing(a);
  f.advance(181_000);
  // Refresh the donor session without a room read that would advance the track.
  assert.equal((await f.request('/api/music-accounts', a)).status, 200);
  const result = await f.resolve(b);
  assert.equal(result.status, 422);
  assertNotShared(result);
  assert.equal(f.calls.some(call => call.cookie === DONOR), false);
});

test('disconnect, logout and the donor going offline block subsequent shared resolution', async t => {
  const stop = {
    disconnect: (f, a) => f.request('/api/music-accounts/netease', a, { method: 'DELETE', body: {} }),
    logout: (f, a) => f.post('/api/logout', a, {}),
    offline: async f => { f.advance(31_000); await f.login('柠七'); },
  };
  for (const [reason, revoke] of Object.entries(stop)) {
    await t.test(reason, async t => {
      const f = await fixture(t);
      const { a, b } = await f.prepare();
      await f.waitForSharing(a);
      assert.equal((await f.resolve(b)).data.shared, true);
      const outcome = await revoke(f, a);
      if (outcome) assert.equal(outcome.status, 200);
      const room = (await f.request('/api/room', b)).data.room;
      assert.deepEqual(room.sourceSharing.netease, state());
      const result = await f.resolve(b);
      assert.equal(result.status, 422);
      assertNotShared(result);
      assertPrivate(result.data);
    });
  }
});

test('a donor result arriving after disconnect or a track change cannot be issued', async t => {
  for (const reason of ['disconnect', 'withdraw', 'change track']) {
    await t.test(reason, async t => {
      let started, finish;
      const entered = new Promise(resolve => { started = resolve; });
      const blocked = new Promise(resolve => { finish = resolve; });
      const f = await fixture(t, { resolveDonor: async (_track, _options, now) => {
        started();
        await blocked;
        return full(donorUrl, now);
      } });
      const { a, b } = await f.prepare();
      await f.waitForSharing(a);
      const pending = f.resolve(b);
      try {
        assert.equal(await Promise.race([entered.then(() => 'donor entered'), pending.then(() => 'resolve returned early')]), 'donor entered');
        if (reason === 'withdraw') {
          assert.equal((await f.consent(a, 'netease', false)).status, 200);
        } else if (reason === 'disconnect') {
          assert.equal((await f.request('/api/music-accounts/netease', a, { method: 'DELETE', body: {} })).status, 200);
        } else {
          assert.equal((await f.action(a, { action: 'vote', currentId: TRACK })).status, 200);
          const skipped = await f.action(b, { action: 'vote', currentId: TRACK });
          assert.equal(skipped.status, 200);
          assert.equal(skipped.data.room.current.id, NEXT_TRACK);
        }
      } finally { finish(); }
      const result = await pending;
      assertNotShared(result);
      assertPrivate(result.data);
    });
  }
});

test('scheduling a prepared song does not discard an in-flight donor lookup for that song', async t => {
  let started, finish;
  const entered = new Promise(resolve => { started = resolve; });
  const blocked = new Promise(resolve => { finish = resolve; });
  const f = await fixture(t, { resolveDonor: async (_track, _options, now) => {
    started();
    await blocked;
    return full(donorUrl, now);
  } });
  const { a, b } = await f.prepare();
  await f.waitForSharing(a);
  f.advance(180_000);
  await f.request('/api/session', b);
  const preparing = await f.room(a);
  assert.equal(preparing.current.id, NEXT_TRACK);
  assert.ok(preparing.transition);
  const pending = f.resolve(b, NEXT_TRACK);
  try {
    assert.equal(await Promise.race([entered.then(() => 'donor entered'), pending.then(() => 'resolve returned early')]), 'donor entered');
    f.advance(8000);
    const scheduled = await f.room(a);
    assert.ok(scheduled.startAt);
    assert.equal(scheduled.playbackVersion, preparing.playbackVersion);
  } finally { finish(); }
  const result = await pending;
  assert.equal(result.status, 200);
  assert.equal(result.data.shared, true);
  assert.equal(result.data.url, donorUrl);
});

test('a donor lookup cannot finish sharing after a membership refresh denies the donor', async t => {
  let started, finish, checked = false;
  const entered = new Promise(resolve => { started = resolve; });
  const blocked = new Promise(resolve => { finish = resolve; });
  const f = await fixture(t, {
    checkMembership: async (_platform, cookie) => {
      if (cookie !== DONOR || checked) return false;
      checked = true;
      return true;
    },
    resolveDonor: async (_track, _options, now) => {
      started();
      await blocked;
      return full(donorUrl, now);
    },
  });
  const { a, b } = await f.prepare();
  await f.waitForSharing(a);
  f.advance(299_000);
  assert.equal((await f.waitForSharing(a)).current.id, NEXT_TRACK);
  const pending = f.resolve(b, NEXT_TRACK);
  try {
    assert.equal(await Promise.race([entered.then(() => 'donor entered'), pending.then(() => 'resolve returned early')]), 'donor entered');
    f.advance(2_000);
    assert.deepEqual((await f.waitForSharing(a, 'netease', false)).sourceSharing.netease, state(false, false, true));
  } finally { finish(); }
  const result = await pending;
  assert.equal(result.status, 422);
  assertNotShared(result);
});

test('room SSE exposes sharing status without exposing the shared playback address', async t => {
  const f = await fixture(t);
  const { a, b } = await f.prepare();
  await f.waitForSharing(a);
  assert.equal((await f.resolve(b)).data.url, donorUrl);
  const unauthenticated = await f.request('/api/room/events', null);
  assert.equal(unauthenticated.status, 401);
  assert.equal(unauthenticated.data.error.code, 'unauthorized');
  const deniedSource = await f.resolve(null);
  assert.equal(deniedSource.status, 401);
  assert.equal(deniedSource.data.error.code, 'unauthorized');
  const response = await fetch(`${f.origin}/api/room/events`, { headers: { Cookie: b }, signal: AbortSignal.timeout(3000) });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^text\/event-stream/);
  const reader = response.body.getReader();
  try {
    const decoder = new TextDecoder();
    let frame = '';
    while (!frame.includes('\n\n')) {
      const { value, done } = await reader.read();
      assert.equal(done, false);
      frame += decoder.decode(value, { stream: true });
    }
    const data = JSON.parse(/^data: (.+)$/m.exec(frame)[1]);
    assert.deepEqual(data.room.sourceSharing.netease, state(true));
    assert.deepEqual(data.room.members.find(member => member.name === '柠七').musicMembership, { netease: true });
    assertPrivate(data.room);
    assert.doesNotMatch(frame, /room-fixture\/donor\.flac/);

    f.advance(30 * 24 * 60 * 60 * 1000);
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      frame += decoder.decode(value, { stream: true });
    }
    const denied = JSON.parse(/event: session-error\ndata: (.+)/.exec(frame)[1]);
    assert.equal(denied.error.code, 'unauthorized');
  } finally { await reader.cancel(); }
});

test('legacy room sharing requires operator opt-in and platform accounts', async t => {
  for (const [reason, options] of [['without platform accounts', { accountsEnabled: false }], ['without legacy sharing enabled', { legacySharing: false }]]) {
    await t.test(reason, async t => {
      let checks = 0;
      const f = await fixture(t, { ...options, checkMembership: async () => { checks++; return true; } });
      const { a, b } = await f.prepare({ optIn: false });
      assert.equal((await f.request('/api/bootstrap', a)).data.room.sourceSharing ?? null, null);
      assert.equal((await f.resolve(b)).status, 422);
      assert.equal(checks, 0);
    });
  }
});

test('replacing a verified account immediately removes the previous membership from room snapshots', async t => {
  const f = await fixture(t);
  const { a, b } = await f.prepare();
  await f.waitForSharing(a);
  f.bind(a, OWN);
  const room = await f.room(b);
  assert.equal(room.sourceSharing.netease.active, false);
  assert.ok(!room.members.some(member => member.musicMembership?.netease));
  assertNotShared(await f.resolve(b));
  f.bind(a, SECOND_DONOR);
  assert.equal((await f.consent(a)).status, 200);
  await f.waitForSharing(a);
  assert.equal((await f.resolve(b)).data.url, secondDonorUrl);
});

test('a shared source with conflicting full and trial information is never issued', async t => {
  const f = await fixture(t, { resolveDonor: (_track, _options, now) => ({ ...full(donorUrl, now), preview: { end: 30 } }) });
  const { a, b } = await f.prepare();
  await f.waitForSharing(a);
  assertNotShared(await f.resolve(b));
});

test('manual account checks in solo distinguish positive, negative and unknown without activating room sharing', async t => {
  const checks = [];
  const f = await fixture(t, { legacySharing: false, checkMembership: async (platform, cookie) => {
    checks.push(platform);
    return membership(platform, cookie);
  } });
  const { a, b } = await f.prepare();
  f.bind(a, 'unknown', 'qq');
  f.bind(b, OWN);
  const path = '/api/music-accounts?space=solo&membership=1';
  const first = (await f.request(path, a)).data;
  assert.equal(first.accounts.netease.member, true);
  assert.equal(first.accounts.qq.member, undefined);
  assertPrivate(first);
  await f.request(path, a);
  assert.equal(checks.length, 2);
  const second = (await f.request(path, b)).data;
  assert.equal(second.accounts.netease.member, false);
  assert.equal(checks.length, 3);
  assert.equal((await f.room(a)).sourceSharing, undefined);
  f.bind(a, OWN);
  assert.equal((await f.request(path, a)).data.accounts.netease.member, false);
  assert.equal(checks.length, 4);
});

test('a membership result for the previous binding cannot be displayed after replacement', async t => {
  const pending = Promise.withResolvers(), started = Promise.withResolvers();
  const f = await fixture(t, { legacySharing: false, checkMembership: () => { started.resolve(); return pending.promise; } });
  const { a } = await f.prepare();
  const result = f.request('/api/music-accounts?membership=1', a);
  await started.promise;
  f.bind(a, OWN);
  pending.resolve(true);
  assert.equal((await result).status, 409);
});
