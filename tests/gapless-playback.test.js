import assert from 'node:assert/strict';
import test from 'node:test';
import { AudioPlayer } from '../public/audio-player.js';
import { appURL } from '../public/app-path.js';
import { createHandler } from '../server/api.js';
import { LocalD1 } from '../server/local-db.js';

const flush = () => new Promise(resolve => setImmediate(resolve));
const queueIds = platform => [1, 2, 3].map(i => platform + ':' + (10000 + i));
const ids = queueIds('bodian');
const track = id => ({ id, duration: 100, platform: id.split(':')[0], sourceId: id.split(':')[1] });
class Decoder extends EventTarget {
  constructor() {
    super();
    Object.assign(this, { readyState: 4, currentTime: 0, duration: 100, paused: true, ended: false,
      src: '', volume: 1, muted: false, playbackRate: 1, plays: 0, loads: 0,
      buffered: { length: 1, start: () => 0, end: () => 100 } });
  }
  get currentSrc() { return this.src; }
  play() {
    this.plays++;
    if (this.denied) return Promise.reject(new DOMException('gesture', 'NotAllowedError'));
    this.paused = false;
    this.ended = false;
    return Promise.resolve();
  }
  pause() { this.paused = true; }
  load() { this.loads++; }
  removeAttribute(name) { if (name === 'src') this.src = ''; }
}

async function fixture(t, options = {}) {
  const ids = options.ids ?? queueIds('bodian');
  const audio = new Decoder();
  const warm = new Decoder();
  const calls = [];
  const state = { playbackScope: 'solo', soloOutput: 'local', scopeVersion: 2, playing: true, connected: true,
    currentId: ids[0], current: track(ids[0]), volume: .42, initialPosition: 0, revision: 5,
    playbackVersion: 7, queue: ids.slice(1), nextDuration: 100, ...options.state };
  let notify, expected = 0;
  function emit(changes) { Object.assign(state, changes); notify({ ...state }); }
  const client = {
    getState: () => ({ ...state }), getExpectedPosition: () => expected,
    subscribe(fn) { notify = fn; return () => {}; },
    async resolveTrack(id, request) {
      if (id === ids[1] && !calls.some(([op]) => op === 'ended') && calls.length === 1) {
        assert.equal(options.online ? request.onlinePreload : request.localPreload, true);
        assert.ok(!request.onlinePreload || !request.localPreload);
      }
      calls.push(['resolve', id]);
      if (/^(qq|netease):/.test(id)) return {
        url: 'https://fixture.invalid/' + id, kind: 'full', expiresAt: Date.now() + 60000,
        ...(request.onlinePreload && { gapless: true, gaplessTicket: 'a'.repeat(32) }),
        ...(id === ids[1] ? options.grant : options.current),
      };
      return { url: appURL('/api/catalog/media/' + String(ids.indexOf(id) + 1).repeat(32)),
        kind: 'full', source: 'catalog-media', gapless: true, expiresAt: Date.now() + 60000,
        ...(id === ids[1] ? options.grant : {}) };
    },
    setAudioPosition() {},
    async recordHistory(id) { calls.push(['history', id]); },
    async onEnded(...args) { calls.push(['ended', ...args]); },
  };
  const values = new Map();
  const player = new AudioPlayer(client, { audio, syncInterval: 0, createPreloadAudio: () => warm,
    storage: { getItem: key => values.get(key), setItem: (key, v) => values.set(key, v) } });
  t.after(() => player.destroy());
  assert.equal(player.getStatus().gapless, false);
  player.setGapless(true);
  assert.equal(player.getStatus().gapless, true);
  assert.ok([...values.values()].includes('1'));
  await flush();
  audio.readyState = 4;
  expected = audio.currentTime = 88;
  emit({});
  await flush();
  function end() {
    expected = audio.currentTime = 100;
    audio.paused = audio.ended = true;
    audio.dispatchEvent(new Event('ended'));
  }
  async function advance(extra = {}) {
    expected = 0;
    emit({ currentId: ids[1], current: track(ids[1]), queue: [ids[2]], playbackVersion: 8,
      gaplessFrom: 7, ...extra });
    await flush();
  }
  return { audio, warm, state, player, calls, emit, end, advance };
}

test('one native end, one history and one decoder, no reload or overlap', async t => {
  const { player, warm, calls, end, advance } = await fixture(t);
  assert.equal(warm.loads, 1);
  end();
  end();
  assert.equal(warm.plays, 0);
  assert.deepEqual(calls.filter(([op]) => op !== 'resolve'),
    [['ended', ids[0], 5, 7, undefined, ids[1]], ['history', ids[0]]]);
  await advance();
  assert.equal(player.audio, warm);
  assert.equal(warm.loads, 1);
  assert.equal(warm.plays, 1);
  assert.equal(warm.currentTime, 0);
  assert.equal(warm.volume, .42);
  assert.equal(calls.filter(([op]) => op === 'resolve').length, 2);
});

for (const [reason, change] of Object.entries({
  pause: { playing: false }, localPause: { localRoomPaused: true }, room: { joinedRoomId: 'x', playbackScope: 'room' },
  repeat: { repeatOne: true }, sleep: { sleepAfterTrack: true }, reorder: { queue: [ids[2], ids[1]] },
  seek: { playbackVersion: 8 }, disconnect: { connected: false }, takeover: { soloOutput: 'remote' },
})) test('release pending handoff on ' + reason, async t => {
  const { emit, warm, player } = await fixture(t);
  emit(change);
  assert.equal(warm.plays, 0);
  assert.equal(player.claimSoloPreload(), null);
  assert.equal(warm.src, '');
});

for (const grant of [{ drm: true }, { shared: true }, { preview: true }, { kind: 'unknown' },
  { gapless: false }, { accountSource: true }, { expiresAt: 1 }, { url: 'https://example.invalid/audio' }]) {
  test('no speculative decoder for ' + Object.keys(grant)[0], async t => {
    const { warm, end, calls } = await fixture(t, { grant });
    assert.equal(warm.loads, 0);
    end();
    assert.equal(calls.find(([op]) => op === 'ended')?.length, 4);
  });
}

for (const reason of ['slow', 'failed', 'denied', 'disabled', 'revoked', 'manual', 'stale']) {
  test('ordinary playback fallback: ' + reason, async t => {
    const { audio, player, warm, calls, end, advance } = await fixture(t);
    if (reason === 'slow') warm.readyState = 1;
    if (reason === 'failed') warm.error = { code: 4 };
    if (reason === 'denied') warm.denied = true;
    if (reason === 'disabled') player.setGapless(false);
    if (reason !== 'manual') end();
    await advance(reason === 'revoked' ? { gaplessFrom: undefined, playing: false, transition: {} }
      : reason === 'stale' ? { gaplessFrom: 6 } : {});
    assert.equal(player.audio, audio);
    assert.equal(player.getStatus().currentId, ids[1]);
    assert.equal(calls.filter(([op]) => op === 'ended').length, reason === 'manual' ? 0 : 1);
    assert.equal(warm.src, '');
    assert.equal(audio.paused, reason === 'revoked');
  });
}

test('rapid manual next while the natural advance is pending supersedes both decoders', async t => {
  const { player, emit, end, warm, calls } = await fixture(t);
  end();
  emit({ currentId: ids[1], current: track(ids[1]), queue: [ids[2]], playbackVersion: 8, playing: false });
  emit({ currentId: ids[2], current: track(ids[2]), queue: [], playbackVersion: 9, playing: true });
  await flush();
  assert.equal(warm.plays, 0);
  assert.equal(player.getStatus().currentId, ids[2]);
  assert.equal(calls.filter(([op]) => op === 'ended').length, 1);
});

test('one stalled decoder never gets a speculative start after a queue edit', async t => {
  const { player, emit, warm, end, calls } = await fixture(t);
  warm.readyState = 1;
  emit({ queue: [ids[2]] });
  end();
  assert.equal(calls.find(([op]) => op === 'ended').length, 4);
  assert.equal(player.audio.ended, true);
  assert.equal(warm.plays, 0);
});

test('crossfade ownership is exclusive', async t => {
  const { player, warm, calls, end } = await fixture(t);
  const slot = player.claimSoloPreload();
  assert.equal(slot.media, warm);
  assert.equal(player.claimSoloPreload(), null);
  end();
  assert.equal(calls.find(([op]) => op === 'ended').length, 4);
  warm.removeAttribute('src');
  warm.load();
});

for (const pair of [['netease','qq'], ['qq','netease'], ['qq','qq'], ['netease','netease'],
  ['bodian','qq'], ['netease','bodian']]) {
  test('solo online decoder reuse: ' + pair.join(' to '), async t => {
    const ids = [pair[0]+':10001',pair[1]+':10002',pair[1]+':10003'];
    const online = pair[1] !== 'bodian';
    const { player, warm, calls, end, advance } = await fixture(t, { ids, online });
    assert.equal(warm.loads, 1);
    assert.equal(warm.plays, 0);
    end();
    const ended = calls.find(([op]) => op === 'ended');
    assert.equal(ended[5], ids[1]);
    assert.equal(ended[6], online ? 'a'.repeat(32) : undefined);
    await advance();
    assert.equal(player.audio, warm);
    assert.equal(warm.loads, 1);
    assert.equal(warm.plays, 1);
    assert.equal(calls.filter(([op]) => op === 'resolve').length, 2);
  });
}

for (const grant of [{ gaplessTicket: null }, { expiresAt: null }, { preview: true },
  { drm: true }, { shared: true }, { kind: 'unknown' }, { resolvedPlatform: 'qq' }]) {
  test('online ordinary transition: ' + Object.keys(grant)[0], async t => {
    const { warm, calls, end } = await fixture(t, { online: true, ids: ['qq:1','netease:2','qq:3'], grant });
    assert.equal(warm.loads, 0);
    end();
    assert.equal(calls.find(([op]) => op === 'ended').length, 4);
  });
}

// Exercise the same handler used by the Web and local server, with a
// per-test clock, in-memory login and operator file library.
for (const mode of ['confirmed', 'revoke', 'changed', 'expired', 'unverified', 'simultaneous', 'sleep', 'repeat',
  'netease', 'qq', 'online-expired', 'online-revoke', 'online-mismatch', 'online-ordinary', 'online-drm', 'online-preview', 'online-unknown']) {
  test('solo decoder end is atomic: ' + mode, async t => {
    const db = new LocalD1({ dbPath: ':memory:' });
    t.after(() => db.close());
    const online = mode.startsWith('online-') || mode === 'qq' || mode === 'netease';
    // Stage local library rows through a searchable provider. Bodian discovery is retired.
    const platform = !online ? 'kugou' : mode === 'qq' ? 'qq' : 'netease';
    const ids = online ? queueIds(platform) : [1, 2, 3].map(i => platform + ':' + String(i).repeat(32));
    const tracks = ids.map(id => ({ ...track(id), title: id, artist: '本地验证', album: '测试', duration: 6 }));
    const available = new Set(ids);
    const env = { DB: db, ALLOWED_USERNAMES: '测试', CATALOG_LIBRARY: {
      localFiles: true, async has(item) { return available.has(item.id); },
    } };
    let now = 1800000000000, cookie;
    const handler = createHandler({ now: () => now,
      resolveTrack: async () => ({ kind: 'full', url: 'https://fixture.invalid/next',
        expiresAt: mode === 'online-unknown' ? null : now + 60000,
        drm: mode === 'online-drm', ...(mode === 'online-preview' && { kind: 'preview' }) }),
      searchTracks: async () => ({ tracks, platforms: [{ platform, state: 'ok', total: 3 }] }) });
    const scope = '?space=solo&device=' + 'd'.repeat(32) + '&independent=1';
    async function send(path, body, status = 200) {
      const response = await handler(new Request('http://127.0.0.1' + path, {
        method: body ? 'POST' : 'GET', headers: { ...(cookie && { cookie }),
          ...(body && { origin: 'http://127.0.0.1', 'content-type': 'application/json' }) },
        body: body && JSON.stringify(body),
      }), env);
      if (!cookie) cookie = response.headers.get('set-cookie')?.split(';')[0];
      const result = await response.json();
      assert.equal(response.status, status, path.split('?')[0] + ' ' + (result.error?.code || response.status));
      return result;
    }
    const action = body => send('/api/room' + scope, body);
    await send('/api/login', { username: '测试' });
    await send('/api/search?q=fixture&platform=' + platform);
    const { room: staged } = await action({ action: 'select', trackId: ids[0] });
    for (const trackId of ids.slice(1)) await action({ action: 'enqueue', trackId });
    const { room } = await action({ action: 'play', currentId: ids[0], playbackVersion: staged.playbackVersion, decoderEnd: true });
    let gaplessTicket;
    if (mode === 'online-ordinary') {
      const direct = await send('/api/resolve' + scope + '&trackId=' + ids[1]);
      assert.equal(direct.gaplessTicket, undefined);
    } else if (online) {
      const path = '/api/resolve' + scope + '&onlinePreload=1&trackId=';
      await send(path + ids[2], null, 409);
      await send(path.replace('d'.repeat(32), 'e'.repeat(32)) + ids[1], null, 409);
      await send(path + ids[1] + '&preview=1', null, 422);
      const playback = await send(path + ids[1]);
      gaplessTicket = playback.gaplessTicket;
      if (['online-drm','online-preview','online-unknown'].includes(mode)) {
        assert.equal(gaplessTicket, undefined);
      } else {
        assert.match(gaplessTicket, /^[0-9a-f]{32}$/);
        assert.equal(playback.gapless, true);
      }
      if (mode === 'online-expired') now += 42000;
      if (mode === 'online-revoke') env.NETEASE_MUSIC_COOKIE = 'offline-replacement';
      if (mode === 'online-mismatch') gaplessTicket = 'f'.repeat(32);
    } else if (mode !== 'unverified') {
      const resolve = '/api/resolve' + scope + '&localPreload=1&trackId=' + ids[1];
      if (mode === 'confirmed') {
        let cloudLookups = 0;
        const files = env.CATALOG_LIBRARY;
        env.CATALOG_LIBRARY = { async has() { cloudLookups++; return true; } };
        await send(resolve, null, 422);
        assert.equal(cloudLookups, 0);
        env.CATALOG_LIBRARY = files;
      }
      const grant = await send(resolve);
      assert.equal(grant.gapless, true);
    }
    const intent = { currentId: ids[0], playbackVersion: room.playbackVersion };
    if (mode === 'repeat') await action({ action: 'playback-order', repeat: 'one', ...intent });
    if (mode === 'sleep') await action({ action: 'sleep-after-track', enabled: true, ...intent });
    if (mode === 'revoke') available.delete(ids[1]);
    now += 6000;
    if (mode === 'expired') now += 1900000;
    const end = () => action({ action: 'ended', decoderEnd: true, currentId: ids[0],
      playbackVersion: room.playbackVersion, gaplessTicket, gaplessNext: mode === 'changed' ? ids[2] : ids[1] });
    const responses = mode === 'simultaneous' ? await Promise.allSettled([end(), end()]) : null;
    if (responses) {
      assert.equal(responses.filter(r => r.status === 'fulfilled').length, 1);
      assert.match(responses.find(r => r.status === 'rejected').reason.message, /stale-playback/);
    }
    const result = responses ? responses.find(r => r.status === 'fulfilled').value : await end();
    if (mode === 'repeat' || mode === 'sleep') {
      assert.equal(result.gaplessFrom, undefined);
      assert.equal(result.room.current.id, ids[0]);
      assert.equal(result.room.playing, false);
      assert.equal(Boolean(result.room.transition), mode === 'repeat');
      assert.deepEqual(result.room.queue.map(item => item.id), ids.slice(1));
      return;
    }
    const fast = ['confirmed', 'simultaneous', 'netease', 'qq'].includes(mode);
    assert.equal(result.gaplessFrom, fast ? room.playbackVersion : undefined);
    assert.equal(result.room.current.id, ids[1]);
    assert.equal(result.room.playbackVersion, room.playbackVersion + 1);
    assert.equal(result.room.playing, fast);
    assert.equal(Boolean(result.room.transition), !fast);
    assert.deepEqual(result.room.queue.map(item => item.id), [ids[2]]);
    if (mode === 'simultaneous') {
      assert.equal((await send('/api/room' + scope)).room.current.id, ids[1]);
    }
  });
}
