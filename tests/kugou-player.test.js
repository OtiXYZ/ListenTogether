import test from 'node:test';
import assert from 'node:assert/strict';
import { RoomClient } from '../public/room-client.js';
import { AudioPlayer, WEAK_NETWORK_STORAGE_KEY } from '../public/audio-player.js';
import { appURL } from '../public/app-path.js';

const sourceId = 'ABCD0123456789EF'.repeat(2);
const id = 'kugou:' + sourceId;
const nextId = 'kugou:' + 'F'.repeat(32);
const track = { id, sourceId, platform: 'kugou', title: '测试', duration: 100 };
const url = 'https://sharefs.kugou.com/123456789012/' + 'a'.repeat(32) + '/v3/' + 'b'.repeat(32) + '/yp/full/test.mp3';
const grant = { source: 'kugou', kind: 'full', trackId: id, url, quality: { label: '酷狗音乐' },
  serverReceivedAt: 100_000, serverTime: 100_001 };
const mediaPath = '/api/catalog/media/' + 'a'.repeat(32);
const flush = () => new Promise(resolve => setImmediate(resolve));

test('Kugou responses match the requested recording, including the next queued song', async t => {
  let playback = grant;
  const client = new RoomClient({
    storage: null, pollInterval: 0, heartbeatInterval: 0, requestTimeout: 0, clock: () => 100_000,
    eventSourceFactory: null, eventTarget: null, visibilityTarget: null,
    fetchImpl: async path => path.includes('/api/resolve?') ? Response.json(playback) : Response.json({
      user: { username: '甲' }, room: { revision: 1, playbackVersion: 1, current: track,
        queue: [{ ...track, id: nextId, sourceId: nextId.slice(6) }], playing: false, position: 0, votes: [], members: [] },
      playlists: [], favorites: [], history: [], serverTime: 100_000,
    }),
  });
  t.after(() => client.disconnect());
  await client.connect();
  assert.deepEqual(await client.resolveTrack(id), grant);
  playback = { ...grant, trackId: nextId };
  assert.equal((await client.resolveTrack(nextId)).trackId, nextId);
  for (playback of [
    { ...grant, source: 'qq' }, { ...grant, trackId: nextId }, { ...grant, trackId: undefined },
    { ...grant, kind: 'preview' }, { ...grant, preview: { start: 0 } }, { ...grant, mediaPath },
    { ...grant, mediaPath: null }, { ...grant, url: url.replace('https:', 'http:') },
    { ...grant, url: url.replace('/full/', '/preview/') }, { ...grant, url: url + '?secret' },
    { ...grant, url: url.replace('kugou.com', 'kugou.com.invalid') },
  ]) await assert.rejects(client.resolveTrack(id), { code: 'INVALID_AUDIO_URL' });
  for (const trackId of ['bodian:11', 'qq:abc', id.toLowerCase(), id + 'A']) {
    playback = { ...grant, trackId };
    await assert.rejects(client.resolveTrack(trackId), { code: 'INVALID_AUDIO_URL' });
  }
  playback = { source: 'catalog-media', mediaPath, kind: 'full' };
  assert.equal((await client.resolveTrack(id)).url, appURL(mediaPath));
});

class FakeMedia extends EventTarget {
  constructor(duration, readyState) {
    super();
    Object.assign(this, { duration, readyState, src: '', currentTime: 0, paused: true, ended: false, plays: 0 });
  }
  load() {}
  play() { this.plays++; this.paused = false; return Promise.resolve(); }
  pause() { this.paused = true; }
  removeAttribute(key) { if (key === 'src') this.src = ''; }
}

async function fixture(t, { duration = 100, readyState = 4, weak = false, playback = grant, rejectPlay = false,
  solo = false, networkState, monotonicNow } = {}) {
  const audio = new FakeMedia(duration, readyState);
  audio.networkState = networkState;
  if (rejectPlay) audio.play = async () => { throw new Error('Media unavailable ' + audio.src); };
  const next = new FakeMedia(100, 4);
  const calls = [], diagnostics = [];
  const state = { current: track, currentId: id, revision: 1, playbackVersion: 1, playing: true, queue: [],
    volume: .37, muted: false, connected: true, playbackScope: 'room',
    ...(solo && { playing: false, playbackScope: 'solo', user: { username: '甲' } }) };
  let update;
  const client = {
    getState: () => state, subscribe(fn) { update = fn; return () => {}; },
    getExpectedPosition: () => audio.currentTime, setAudioPosition() {}, async recordHistory() {},
    async resolveTrack(trackId, options) {
      calls.push([trackId, options.quality]);
      return trackId === nextId ? { ...grant, trackId } : playback;
    },
    reportDiagnostic(...data) { diagnostics.push(data); },
  };
  const storage = { getItem: key => weak && key === WEAK_NETWORK_STORAGE_KEY ? '1' : null, setItem() {} };
  const player = new AudioPlayer(client, { audio, storage, syncInterval: 0, monotonicNow, createPreloadAudio: () => next });
  t.after(() => player.destroy());
  await flush();
  return { audio, next, player, calls, diagnostics, emit: changes => update(Object.assign(state, changes)) };
}

test('Kugou retains volume, skips weak network tier switches and does not log temporary URLs', async t => {
  const { player, audio, calls, diagnostics, emit } = await fixture(t, { weak: true, duration: 97 });
  assert.equal(audio.plays, 1);
  assert.equal(audio.volume, .37);
  assert.equal(player.getStatus().source, 'kugou');
  assert.equal(player.getStatus().fallbackReason, null);
  assert.equal(player.getStatus().quality.label, '酷狗音乐');
  await player.setQualityPreference('high');
  emit({ volume: .61 });
  assert.equal(audio.volume, .61);
  assert.deepEqual(calls, [[id, 'auto']]);
  assert.doesNotMatch(JSON.stringify([diagnostics, player.getStatus()]), /123456789012|test\.mp3|\/yp\/full/);
  const rejected = await fixture(t, { rejectPlay: true });
  assert.equal(rejected.player.getStatus().code, 'MEDIA_UNAVAILABLE');
  assert.doesNotMatch(JSON.stringify([rejected.diagnostics, rejected.player.getStatus()]), /123456789012|test\.mp3|\/yp\/full/);
});

test('Kugou waits for metadata before first play and rejects short, long or unknown timelines', async t => {
  for (const duration of [30, 96.9, 103.1, NaN, Infinity]) {
    const { player, audio, calls } = await fixture(t, { duration });
    assert.equal(player.getStatus().code, 'AUDIO_TIMELINE_MISMATCH');
    assert.equal(audio.plays, 0);
    assert.equal(calls.length, 1);
  }
  const { player, audio } = await fixture(t, { duration: 103, readyState: 0 });
  assert.equal(player.getStatus().state, 'loading');
  assert.equal(await player.unlock(), false);
  assert.equal(audio.plays, 0);
  audio.readyState = 1;
  audio.dispatchEvent(new Event('loadedmetadata'));
  await flush();
  assert.equal(audio.plays, 1);
});

test('a paused solo selection stays loading across snapshots until the first verified metadata event', async t => {
  const { player, audio, emit } = await fixture(t, { readyState: 0, solo: true });
  assert.equal(player.getStatus().state, 'loading');
  emit({ volume: .5 });
  assert.equal(player.getStatus().state, 'loading');
  assert.equal(audio.plays, 0);
  audio.readyState = 1;
  audio.dispatchEvent(new Event('loadedmetadata'));
  assert.equal(player.getStatus().state, 'paused');
  const start = player.beginRoomStart();
  assert.ok(start);
  assert.equal(await player.unlock(start), true);
  assert.equal(audio.plays, 1);
  player.finishRoomStart(start);
});

test('Kugou metadata cannot spin indefinitely or let a gesture start unchecked audio', async t => {
  for (const scenario of ['no-event', 'cached', 'loading', 'short', 'persistent']) await t.test(scenario, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let now = 0;
    const noEvent = scenario === 'no-event';
    const { player, audio, calls } = await fixture(t, { duration: 0, readyState: noEvent ? 0 : 4,
      networkState: scenario === 'cached' ? 1 : 2, monotonicNow: () => now });
    assert.equal(player.getStatus().state, 'loading');
    assert.equal(await player.unlock(), false);
    assert.equal(audio.plays, 0);
    if (noEvent) {
      now = 16000;
      player._checkStall();
      assert.equal(player.getStatus().code, 'MEDIA_STALLED');
    } else {
      t.mock.timers.tick(2400);
      audio.duration = scenario === 'persistent' ? 0 : scenario === 'short' ? 30 : 100;
      audio.dispatchEvent(new Event('durationchange'));
      t.mock.timers.tick(100);
    }
    await flush();
    const valid = ['cached', 'loading'].includes(scenario);
    assert.equal(player.getStatus().state, valid ? 'playing' : 'error');
    assert.equal(audio.plays, valid ? 1 : 0);
    assert.equal(calls.length, 1);
  });
});

test('a solo Kugou click during verification waits for the matching full recording and remains cancellable', async t => {
  for (const mode of ['fresh', 'zero', 'cancel', 'short']) await t.test(mode, async t => {
    const { player, audio, calls } = await fixture(t, {
      readyState: mode === 'zero' ? 4 : 0, duration: 0, networkState: 2, solo: true,
    });
    const start = player.beginRoomStart();
    const pending = player.unlock(start);
    assert.equal(player.getStatus().state, 'loading');
    assert.equal(audio.plays, 0);
    if (mode === 'cancel') player.cancelRoomStart();
    Object.assign(audio, { readyState: 4, duration: mode === 'short' ? 30 : 100, currentSrc: audio.src });
    audio.dispatchEvent(new Event(mode === 'zero' ? 'durationchange' : 'loadedmetadata'));
    audio.dispatchEvent(new Event('canplay'));
    const ok = mode === 'zero' || mode === 'fresh';
    assert.equal(await pending, ok);
    assert.equal(audio.plays, ok ? 1 : 0);
    assert.equal(audio.paused, !ok);
    assert.equal(calls.length, 1);
  });
});

test('player validates queued Kugou media again before use and rejects wrong IDs', async t => {
  const invalid = await fixture(t, { playback: { ...grant, trackId: nextId } });
  assert.equal(invalid.audio.plays, 0);
  assert.equal(invalid.player.getStatus().code, 'INVALID_AUDIO_URL');
  const { audio, next, player, calls, emit } = await fixture(t);
  audio.currentTime = 96;
  emit({ queue: [nextId] });
  await flush();
  assert.equal(next.src, url);
  assert.equal(next.plays, 0);
  emit({ currentId: nextId, current: { ...track, id: nextId, sourceId: nextId.slice(6) }, playbackVersion: 2, queue: [] });
  await flush();
  assert.equal(player.getStatus().currentId, nextId);
  assert.deepEqual(calls, [[id, 'auto'], [nextId, 'auto']]);
});

test('Apple room rejects a short Kugou stream before playback, makes bounded local retries and clears exclusions on manual choice', async t => {
  const shared = { id: 'apple:21', sourceId: '21', platform: 'apple', duration: 100 };
  const state = { current: shared, currentId: shared.id, scopeVersion: 1, playbackVersion: 5, playing: true,
    playbackScope: 'room', appleRoomKugou: true, volume: .5, connected: true };
  const audio = new FakeMedia(100, 4);
  const calls = [];
  const client = {
    getState: () => state, getExpectedPosition: () => 37, subscribe() {},
    async resolveTrack(trackId, { source, exclude = [] }) {
      calls.push([source, exclude]);
      if (calls.length === 1 || source === 'kugou') {
        audio.duration = calls.length === 1 ? 30 : 100;
        return { ...grant, trackId, resolvedPlatform: 'kugou', resolvedTrackId: id };
      }
      audio.duration = 100;
      const platform = exclude.includes('qq') ? 'netease' : 'qq';
      return { kind: 'full', url: 'https://test.invalid/' + platform, resolvedPlatform: platform };
    },
  };
  const player = new AudioPlayer(client, { audio, syncInterval: 0 });
  t.after(() => player.destroy());
  await flush();
  assert.equal(audio.plays, 1);
  assert.equal(player.getStatus().resolvedPlatform, 'qq');
  audio.error = { code: 2 };
  audio.dispatchEvent(new Event('error'));
  await flush();
  assert.equal(player.getStatus().resolvedPlatform, 'netease');
  assert.equal(audio.currentTime, 37);
  assert.equal(await player.chooseAppleRoomSource('kugou'), true);
  await flush();
  assert.equal(player.getStatus().resolvedPlatform, 'kugou');
  assert.equal(player.getStatus().sourceChoice, 'kugou');
  assert.equal(player.getStatus().currentId, shared.id);
  assert.equal(state.playbackVersion, 5);
  assert.deepEqual(calls, [['auto', []], ['auto', ['kugou']], ['auto', ['kugou', 'qq']], ['kugou', []]]);
});
