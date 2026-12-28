import test from 'node:test';
import assert from 'node:assert/strict';
import { ServerClock, PlaybackDrift } from '../public/playback-sync.js';
import { AudioPlayer } from '../public/audio-player.js';

const flush = () => new Promise(resolve => setImmediate(resolve));
const track = { id: 'netease:1', duration: 100 };

test('four timestamps remove server processing time and monotonic time survives a wall-clock jump', () => {
  let wall = 100_000;
  let mono = 0;
  const clock = new ServerClock({ wallNow: () => wall, monotonicNow: () => mono });
  const sent = clock.begin();
  mono = 2020;
  assert.equal(clock.observe(sent, { serverReceivedAt: 105_010, serverTime: 107_010 }, 1), true);
  assert.equal(clock.offset, 5000);
  assert.equal(clock.now(), 107_020);
  wall += 3_600_000;
  mono += 1000;
  assert.equal(clock.now(), 108_020);
});

test('a slow response and an older response cannot replace a recent low-delay clock sample', () => {
  let mono = 0;
  const clock = new ServerClock({ wallNow: () => 100_000, monotonicNow: () => mono });
  const first = clock.begin();
  mono = 20;
  clock.observe(first, { serverReceivedAt: 105_010, serverTime: 105_010 }, 2);
  const slow = clock.begin();
  mono += 2000;
  assert.equal(clock.observe(slow, { serverReceivedAt: 105_025, serverTime: 105_025 }, 3), false);
  assert.equal(clock.offset, 5000);
  assert.equal(clock.observe(first, { serverReceivedAt: 500_000, serverTime: 500_000 }, 1), false);
  assert.equal(clock.offset, 5000);
});

test('an asymmetric high-delay sample or one contradictory offset leaves the trusted time base in place', () => {
  let mono = 0;
  const clock = new ServerClock({ wallNow: () => 100_000, monotonicNow: () => mono });
  let sequence = 0;
  const sample = (offset, delay) => {
    const sent = clock.begin();
    mono += delay;
    const serverTime = sent.localTime + offset + delay / 2;
    return clock.observe(sent, { serverReceivedAt: serverTime, serverTime }, ++sequence);
  };
  assert.equal(sample(5000, 20), true);
  assert.equal(clock.trusted, true);
  assert.equal(sample(5240, 480), false);
  assert.equal(clock.offset, 5000);
  assert.equal(clock.trusted, false);
  assert.equal(sample(5240, 20), false);
  assert.equal(sample(4760, 20), false);
  assert.equal(clock.offset, 5000);
  assert.equal(sample(5000, 20), true);
  assert.equal(clock.trusted, true);
  assert.equal(sample(5240, 20), false);
  assert.equal(sample(5250, 20), true);
  assert.equal(clock.offset, 5245);
  assert.equal(clock.trusted, true);
});

test('room corrections hold through alternating errors and apply a new explicit intent immediately', () => {
  const drift = new PlaybackDrift();
  const sample = (target, now, extra = {}) => drift.observe(10, target, {
    now, playing: true, trusted: true, targetBuffered: true, ...extra,
  });
  for (let index = 0; index < 12; index++) {
    assert.deepEqual(sample(index % 2 ? 9.76 : 10.24, index * 250), { playbackRate: 1, seek: null });
  }
  assert.equal(sample(10.45, 3000).playbackRate, 1);
  assert.equal(sample(10.45, 4000).playbackRate, 1.02);
  assert.equal(sample(8.9, 4250, { trusted: false }).playbackRate, 1);
  assert.equal(sample(8.9, 5500).seek, null, 'no immediate reverse correction');
  assert.equal(sample(8.9, 7300).seek, null, 'new stable evidence starts after the cooldown');
  assert.equal(sample(8.9, 8300, { targetBuffered: false }).seek, null, 'never discard usable audio for an unbuffered target');
  assert.equal(sample(8.9, 8550).seek, 8.9);
  assert.equal(sample(12.6, 8600).seek, null);
  assert.equal(sample(15, 8750, { force: true, trusted: false }).seek, 15);
});

class Audio extends EventTarget {
  constructor() {
    super();
    Object.assign(this, { readyState: 1, currentTime: 0, duration: 100, paused: true, ended: false,
      src: '', volume: 1, muted: false, playbackRate: 1, plays: 0,
      buffered: { length: 1, start: () => 0, end: () => 100 } });
  }
  play() { this.plays++; this.paused = false; this.ended = false; return Promise.resolve(); }
  pause() { this.paused = true; }
  load() {}
  removeAttribute(name) { if (name === 'src') this.src = ''; }
}

class Client {
  constructor() {
    this.state = { currentId: track.id, current: track, playing: true, volume: .5, muted: false,
      revision: 1, playbackVersion: 1, connected: true, expectedPosition: 10 };
    this.listeners = new Set();
    this.calls = [];
    this.resolve = async () => ({ url: 'https://m10.music.126.net/test.mp3', kind: 'full' });
  }
  getState() { return { ...this.state }; }
  getExpectedPosition() { return this.state.expectedPosition; }
  subscribe(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  emit(changes) { Object.assign(this.state, changes); for (const listener of this.listeners) listener(this.getState()); }
  resolveTrack(id) { this.calls.push(['resolve', id]); return this.resolve(id); }
  setAudioPosition() {}
  async recordHistory(id) { this.calls.push(['history', id]); }
  async onEnded(...args) { this.calls.push(['ended', ...args]); }
  async refresh() { this.calls.push(['refresh']); }
}

test('an activated listener reports actual preparation once and waits for the shared start at zero', async () => {
  const client = new Client();
  const audio = new Audio();
  const next = { id: 'netease:2', duration: 100 };
  client.reportReady = async (...args) => client.calls.push(['ready', ...args]);
  const player = new AudioPlayer(client, { audio, syncInterval: 0 });
  try {
    await flush();
    assert.equal(audio.plays, 1);
    audio.currentTime = 0;
    audio.readyState = 1;
    client.emit({ currentId: next.id, current: next, playing: false, expectedPosition: 0,
      playbackVersion: 2, transition: { deadlineAt: 8_000, ready: 0, total: 2, quorum: 2 } });
    await flush();
    assert.equal(audio.preload, 'auto');
    assert.deepEqual(client.calls.filter(([action]) => action === 'ready'), []);
    client.emit({ localRoomPaused: true });
    audio.readyState = 3;
    audio.dispatchEvent(new Event('canplay'));
    assert.deepEqual(client.calls.filter(([action]) => action === 'ready'), [], 'a locally paused listener cannot start the room');
    client.emit({ localRoomPaused: false });
    audio.dispatchEvent(new Event('canplay'));
    audio.dispatchEvent(new Event('canplay'));
    assert.deepEqual(client.calls.filter(([action]) => action === 'ready'), [['ready', next.id, 2]]);

    client.emit({ transition: null, playing: true, startAt: 9_000, startInMs: 500 });
    audio.dispatchEvent(new Event('canplay'));
    assert.equal(audio.plays, 1, 'no early play from either room updates or media events');
    assert.equal(audio.paused, true);
    assert.equal(await player.unlock(), false, 'a click cannot make a scheduled start early');
    client.emit({ startInMs: 0, expectedPosition: .18 });
    await flush();
    assert.equal(audio.plays, 2);
    assert.equal(audio.currentTime, 0);
    assert.equal(audio.paused, false);
  } finally { player.destroy(); }
});

test('a freshly loaded listener reports buffered audio for a joined room before its first play', async () => {
  const client = new Client();
  const audio = new Audio();
  Object.assign(client.state, { playing: false, expectedPosition: 0,
    transition: { deadlineAt: 8_000, ready: 0, total: 2, quorum: 1 } });
  client.reportReady = async (...args) => client.calls.push(['ready', ...args]);
  const player = new AudioPlayer(client, { audio, syncInterval: 0 });
  try {
    await flush();
    audio.readyState = 3;
    audio.dispatchEvent(new Event('canplay'));
    assert.deepEqual(client.calls.filter(([action]) => action === 'ready'), []);
    client.emit({ joinedRoomId: 'room-1' });
    audio.dispatchEvent(new Event('canplay'));
    audio.dispatchEvent(new Event('canplay'));
    assert.deepEqual(client.calls.filter(([action]) => action === 'ready'), [['ready', track.id, 1]]);
    assert.equal(audio.plays, 0);

    client.emit({ transition: null, playing: true, startAt: 9_000, startInMs: 500 });
    assert.equal(audio.plays, 0);
    client.emit({ startInMs: 0, expectedPosition: .18 });
    await flush();
    assert.equal(audio.plays, 1);
  } finally { player.destroy(); }
});

test('the queue head preloads silently and its resolved URL is reused at the next transition', async () => {
  const client = new Client();
  const audio = new Audio();
  const warm = new Audio();
  const next = { id: 'netease:2', duration: 100 };
  const url = id => `https://m10.music.126.net/${id}.mp3`;
  client.resolve = async id => ({ url: url(id), kind: 'full' });
  const player = new AudioPlayer(client, { audio, syncInterval: 0, createPreloadAudio: () => warm });
  try {
    await flush();
    audio.readyState = 3;
    audio.currentTime = 80;
    client.emit({ expectedPosition: 80, queue: [next.id, 'qq:third'] });
    await flush();
    assert.equal(warm.preload, 'auto');
    assert.equal(warm.src, url(next.id));
    assert.equal(warm.plays, 0);
    assert.deepEqual(client.calls.filter(([action]) => action === 'resolve'), [['resolve', track.id], ['resolve', next.id]]);

    audio.currentTime = 0;
    client.emit({ currentId: next.id, current: next, queue: [], expectedPosition: 0, playing: false,
      playbackVersion: 2, transition: { deadlineAt: 8_000, ready: 0, total: 2, quorum: 2 } });
    await flush();
    assert.equal(audio.src, url(next.id));
    assert.equal(warm.src, '');
    assert.deepEqual(client.calls.filter(([action]) => action === 'resolve'), [['resolve', track.id], ['resolve', next.id]]);
    assert.equal(audio.plays, 1);
  } finally { player.destroy(); }
});

test('the periodic controller corrects drift even without another room update', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const client = new Client();
  const audio = new Audio();
  let now = 0;
  const player = new AudioPlayer(client, { audio, syncInterval: 5, monotonicNow: () => now += 250 });
  try {
    await flush();
    audio.currentTime = 9.5;
    for (let tick = 0; tick < 6; tick++) t.mock.timers.tick(5);
    assert.equal(audio.currentTime, 9.5);
    assert.equal(audio.playbackRate, 1.02);
    audio.currentTime = 5;
    for (let tick = 0; tick < 6; tick++) t.mock.timers.tick(5);
    assert.equal(audio.currentTime, 10);
    assert.equal(audio.playbackRate, 1);
  } finally { player.destroy(); }
});

test('pause, large drift after buffering or visibility changes, and reconnection align the media', async () => {
  const client = new Client();
  const audio = new Audio();
  const visibility = new EventTarget();
  visibility.hidden = false;
  let now = 0;
  const player = new AudioPlayer(client, { audio, syncInterval: 0, visibilityTarget: visibility, monotonicNow: () => now });
  try {
    await flush();
    audio.currentTime = 9.5;
    client.emit({ playing: false, expectedPosition: 10.2, playbackVersion: 2 });
    assert.equal(audio.currentTime, 10.2);
    assert.equal(audio.paused, true);
    client.emit({ playing: true, playbackVersion: 3 });
    await flush();
    audio.dispatchEvent(new Event('waiting'));
    client.state.expectedPosition = 20;
    audio.dispatchEvent(new Event('canplay'));
    assert.equal(audio.currentTime, 10.2, 'confirmation survives multiple media events at the same time');
    now = 1000;
    client.emit({});
    assert.equal(audio.currentTime, 20);
    client.state.expectedPosition = 25;
    visibility.dispatchEvent(new Event('visibilitychange'));
    assert.equal(audio.currentTime, 20, 'a second automatic seek waits for the cooldown');
    client.emit({ connected: false });
    assert.equal(audio.paused, true);
    client.emit({ connected: true, expectedPosition: 40 });
    await flush();
    assert.equal(audio.currentTime, 40);
    assert.equal(audio.paused, false);
  } finally { player.destroy(); }
});

test('periodic sync recovers ready media after a missing canplay event', async () => {
  const client = new Client();
  const audio = new Audio();
  const player = new AudioPlayer(client, { audio, syncInterval: 0 });
  try {
    await flush();
    audio.readyState = 2;
    audio.dispatchEvent(new Event('waiting'));
    audio.pause();
    const plays = audio.plays;
    player._sync(client.getState());
    assert.equal(audio.plays, plays, 'an actual buffer shortage keeps waiting');
    audio.readyState = 4;
    audio.seeking = true;
    player._sync(client.getState());
    assert.equal(audio.plays, plays, 'an in-progress seek still owns recovery');
    audio.seeking = false;
    player._sync(client.getState());
    await flush();
    assert.equal(audio.paused, false);
    assert.equal(audio.plays, plays + 1);
  } finally { player.destroy(); }
});

test('buffer recovery does not hard seek small drift and the newest room seek survives an in-progress seek', async () => {
  const client = new Client();
  const audio = new Audio();
  const player = new AudioPlayer(client, { audio, syncInterval: 0 });
  try {
    await flush();
    audio.currentTime = 10;
    client.state.expectedPosition = 10.15;
    audio.dispatchEvent(new Event('waiting'));
    audio.dispatchEvent(new Event('canplay'));
    audio.dispatchEvent(new Event('playing'));
    assert.equal(audio.currentTime, 10);
    assert.equal(audio.playbackRate, 1);

    audio.seeking = true;
    audio.dispatchEvent(new Event('waiting'));
    client.emit({ expectedPosition: 10.5, playbackVersion: 2 });
    client.emit({ expectedPosition: 10.6, playbackVersion: 3 });
    audio.dispatchEvent(new Event('canplay'));
    assert.equal(audio.currentTime, 10);
    audio.seeking = false;
    audio.dispatchEvent(new Event('seeked'));
    assert.equal(audio.currentTime, 10.6);
  } finally { player.destroy(); }
});

test('preview and unknown permissions never load a differently positioned audio clip or advance the room', async () => {
  for (const kind of ['preview', 'unknown']) {
    const client = new Client();
    client.resolve = async () => ({ url: 'https://m10.music.126.net/trial.mp3', kind, preview: { start: 30_000, end: 60_000 } });
    const audio = new Audio();
    const player = new AudioPlayer(client, { audio, syncInterval: 0 });
    try {
      await flush();
      assert.equal(player.getStatus().code, 'FULL_AUDIO_REQUIRED');
      assert.equal(audio.src, '');
      assert.equal(audio.plays, 0);
      audio.dispatchEvent(new Event('ended'));
      client.emit({ expectedPosition: 40, playbackVersion: 2 });
      await flush();
      assert.equal(client.calls.some(([action]) => action === 'ended'), false);
      assert.equal(audio.plays, 0);
    } finally { player.destroy(); }
  }
});

test('a listener retries the current song when sharing appears during an unavailable request', async () => {
  const client = new Client();
  client.state.current = { ...track, platform: 'netease' };
  client.state.sourceSharing = { netease: { active: false } };
  let rejectOwn;
  client.resolve = () => new Promise((_, reject) => { rejectOwn = reject; });
  const audio = new Audio();
  const player = new AudioPlayer(client, { audio, syncInterval: 0 });
  try {
    client.emit({ sourceSharing: { netease: { active: true } } });
    const url = 'https://m10.music.126.net/shared-fixture.flac';
    client.resolve = async () => ({ url, kind: 'full', shared: true });
    client.emit({ expectedPosition: 42 });
    rejectOwn(Object.assign(new Error('本机没有完整音源'), { code: 'AUDIO_UNAVAILABLE' }));
    // The in-flight membership update is consumed without a third snapshot.
    await flush();
    assert.equal(client.calls.filter(([action]) => action === 'resolve').length, 2);
    assert.equal(audio.src, url);
    assert.equal(audio.currentTime, 42);
    assert.equal(player.getStatus().shared, true);

    client.resolve = async () => { throw Object.assign(new Error('共享音源已离线'), { code: 'AUDIO_UNAVAILABLE' }); };
    client.emit({ sourceSharing: { netease: { active: false } } });
    await flush();
    assert.equal(audio.src, '');
    assert.equal(audio.paused, true);
  } finally { player.destroy(); }
});

test('an unexpectedly short full-labelled resource is rejected without changing the room', async () => {
  const client = new Client();
  const audio = new Audio();
  audio.duration = 30;
  const player = new AudioPlayer(client, { audio, syncInterval: 0 });
  try {
    await flush();
    assert.equal(player.getStatus().code, 'AUDIO_TIMELINE_MISMATCH');
    assert.equal(audio.plays, 0);
    audio.dispatchEvent(new Event('ended'));
    await flush();
    assert.equal(client.calls.some(([action]) => action === 'ended'), false);
  } finally { player.destroy(); }
});

test('an ended failure does not loop or retry mutations, and a newer seek restarts the same track', async () => {
  const client = new Client();
  client.state.expectedPosition = 100;
  client.onEnded = async (...args) => {
    client.calls.push(['ended', ...args]);
    throw Object.assign(new Error('superseded'), { code: 'stale-playback' });
  };
  const audio = new Audio();
  const errors = [];
  const player = new AudioPlayer(client, { audio, syncInterval: 0, onError: error => errors.push(error) });
  try {
    await flush();
    audio.currentTime = 100;
    audio.ended = true;
    audio.dispatchEvent(new Event('ended'));
    await flush();
    audio.dispatchEvent(new Event('ended'));
    await flush();
    assert.equal(client.calls.filter(([action]) => action === 'ended').length, 1);
    assert.deepEqual(client.calls.find(([action]) => action === 'ended'), ['ended', track.id, 1, 1]);
    assert.equal(errors.length, 0);
    assert.equal(client.calls.some(([action]) => action === 'refresh'), true);
    client.emit({ expectedPosition: 15, playbackVersion: 2, revision: 2 });
    await flush();
    assert.equal(audio.currentTime, 15);
    assert.equal(player.getStatus().state, 'playing');
  } finally { player.destroy(); }
});

test('buffered decoder restart cost does not trigger a repeating correction cycle', () => {
  for (const startup of [true, false]) for (const lag of [.39, .65, 1.42]) {
    const drift = new PlaybackDrift();
    const base = startup ? 0 : 31;
    const input = { playing: true, trusted: true, targetBuffered: true };
    assert.equal(drift.observe(startup ? 0 : 10, base, { ...input, now: 0, force: true }).seek, startup ? null : 31);
    for (let now = 250; now <= 20_000; now += 250) {
      const actual = base + Math.max(0, now / 1000 - lag);
      assert.deepEqual(drift.observe(actual, base + now / 1000, { ...input, now }), { playbackRate: 1, seek: null });
    }
    assert.equal(drift.observe(50, 16, { ...input, now: 20_001, force: true }).seek, 16);
  }
});

test('hidden samples cannot start a correction or mask a later clock step or media stall', () => {
  const input = { playing: true, trusted: true, targetBuffered: true };
  const steady = { playbackRate: 1, seek: null };
  for (const lag of [.36, .8, 3]) {
    const drift = new PlaybackDrift();
    for (let now = 0; now <= 5000; now += 500) {
      assert.deepEqual(drift.observe(10 + now / 1000 - lag, 10 + now / 1000, { ...input, now, hidden: true }), steady);
    }
    assert.deepEqual(drift.observe(15 - lag, 15, { ...input, now: 5001 }), steady);
    const next = drift.observe(16 - lag, 16, { ...input, now: 6001 });
    if (lag < .55) assert.equal(next.playbackRate, 1.02);
    else assert.equal(next.seek, 16);
  }
  for (const cause of ['clock', 'loss', 'hidden gap', 'stall']) {
    const drift = new PlaybackDrift();
    assert.equal(drift.observe(0, 12, { ...input, hidden: true, now: 0, force: true }).seek, 12);
    for (let now = 500; now <= 4000; now += 500) {
      const target = 12 + now / 1000;
      const actual = cause === 'stall' ? 12 : Math.max(12, target - .7);
      assert.deepEqual(drift.observe(actual, target, {
        ...input, now, hidden: true, trusted: cause !== 'loss' || now !== 2000,
      }), steady);
    }
    const now = cause === 'hidden gap' ? 6000 : 4500;
    const target = 12 + now / 1000 + (cause === 'clock' ? .35 : 0);
    const observed = cause === 'stall' ? 12 : 12 + now / 1000 - .7;
    assert.deepEqual(drift.observe(observed, target, { ...input, now }), steady);
    assert.equal(drift.observe(observed + 1, target + 1, { ...input, now: now + 1000 }).seek, target + 1, cause);
  }
});

test('fresh drift, a stalled decoder, clock steps and intent changes override post-seek observations', () => {
  for (const signal of ['stopped', 'clock', 'untrusted', 'paused', 'gap', 'unbuffered', 'creep', 'settled']) {
    const drift = new PlaybackDrift();
    const input = { playing: true, trusted: true, targetBuffered: true };
    const observe = (now, lag, options) => drift.observe(10 + now / 1000 - lag, 10 + now / 1000, { ...input, now, ...options });
    assert.equal(observe(0, 5, { force: true }).seek, 10);
    for (let now = 250; now <= 5000; now += 250) {
      assert.equal(observe(now, Math.min(now / 1000, .7)).seek, null);
    }
    if (signal === 'paused') {
      assert.equal(observe(5250, .7, { playing: false }).seek, 15.25);
      continue;
    }
    if (signal === 'clock') {
      assert.equal(drift.observe(14.55, 21, { ...input, now: 5250 }).seek, null);
      assert.equal(drift.observe(15.55, 22, { ...input, now: 6250 }).seek, 22);
      continue;
    }
    let at = 5250;
    if (signal === 'untrusted') observe(at, .7, { trusted: false });
    if (signal === 'unbuffered') observe(at, .7, { targetBuffered: false });
    if (signal === 'settled') observe(at, .04);
    if (signal === 'gap') at = 7000;
    if (signal === 'creep') {
      for (let n = 1; n < 6; n++) {
        assert.equal(observe(at, .7 + .03 * n).seek, null);
        at += 250;
      }
    }
    const lag = signal === 'creep' || signal === 'stopped' ? .95 : .7;
    assert.equal(observe(at, lag).seek, null);
    assert.equal(observe(at + 1000, signal === 'stopped' ? lag + 1 : lag).seek, 11 + at / 1000, signal);
  }
});

test('a restart across clock sampling loss does not hide later clock changes, stalls or missing evidence', () => {
  for (const issue of ['target', 'stall', 'gap', 'buffer', 'settled', 'not buffered at restart']) {
    const drift = new PlaybackDrift();
    const input = { playing: true, targetBuffered: true, trusted: true };
    const steady = { playbackRate: 1, seek: null };
    assert.equal(drift.observe(0, 12, { ...input, force: true, paused: true, now: 0, hidden: true,
      targetBuffered: issue !== 'not buffered at restart' }).seek, 12);
    for (let now = 250; now <= 10000; now += 250) {
      if (issue === 'gap' && now >= 6000 && now < 7500) continue;
      const target = 12 + now / 1000;
      const lag = issue === 'settled' && now === 6000 ? .01 : issue === 'stall' && now >= 6000 ? 1.25 : .75;
      const observation = drift.observe(Math.max(12, target - lag), target, {
        ...input, now, hidden: now < 1800, trusted: now < 500, targetBuffered: issue !== 'buffer' || now !== 6000,
      });
      assert.deepEqual(observation, steady);
    }
    const next = 22.25 + (issue === 'target' ? .35 : 0);
    const actual = 22.25 - (issue === 'stall' ? 1.25 : .75);
    assert.deepEqual(drift.observe(actual, next, { ...input, now: 10250 }), steady);
    assert.equal(drift.observe(actual + 1, next + 1, { ...input, now: 11250 }).seek, next + 1, issue);
  }
});

test('an automatic alignment can still recover from a second real stall during decoder startup', () => {
  const drift = new PlaybackDrift();
  const input = { playing: true, trusted: true, targetBuffered: true };
  assert.equal(drift.observe(0, 5, { ...input, now: 0 }).seek, null);
  assert.equal(drift.observe(1, 6, { ...input, now: 1000 }).seek, 6);
  let retried;
  for (let now = 1250; now <= 5200; now += 250) {
    const correction = drift.observe(6, 5 + now / 1000, { ...input, now });
    if (correction.seek !== null) retried = now;
  }
  assert.equal(retried, 5000);
});

test('a moving buffered decoder keeps its measured startup cost across brief control outages', async () => {
  for (const lag of [.38, .78, 1.27]) for (const firstLoss of [1000, 4500]) {
    let now = 0;
    const client = new Client();
    const audio = new Audio();
    audio.readyState = 4;
    const player = new AudioPlayer(client, { audio, syncInterval: 0, monotonicNow: () => now });
    try {
      await flush();
      audio.dispatchEvent(new Event('playing'));
      for (now = 250; now <= 13_000; now += 250) {
        const elapsed = now - firstLoss;
        const offline = elapsed >= 0 && (elapsed < 2000 || (elapsed >= 3000 && elapsed < 3750));
        const goal = 10 + now / 1000;
        const actual = Math.max(10, goal - lag);
        audio.currentTime = actual;
        client.emit({ expectedPosition: goal, connected: !offline, recoveringSync: offline });
        assert.equal(audio.paused, false);
        assert.equal(audio.playbackRate, 1, 'fixed latency should not change the decoder rate');
        assert.equal(audio.currentTime, actual, 'reconnecting must not skip buffered music');
      }
      client.emit({ expectedPosition: 48, playbackVersion: 2 });
      assert.equal(audio.currentTime, 48, 'the next explicit seek still wins immediately');
    } finally { player.destroy(); }
  }
});

test('grace does not conceal a new stall, unavailable buffer, clock change or missing samples', async () => {
  for (const issue of ['stall', 'buffer', 'clock', 'samples', 'expiry']) {
    let now = 0;
    const client = new Client();
    const audio = new Audio();
    audio.readyState = 4;
    const player = new AudioPlayer(client, { audio, syncInterval: 0, monotonicNow: () => now });
    try {
      await flush();
      audio.dispatchEvent(new Event('playing'));
      const sample = (t, held) => {
        now = t;
        const target = 10 + t / 1000;
        audio.currentTime = Math.max(10, target - .7 - (issue === 'stall' && t >= 5000 ? .55 : 0));
        audio.buffered = { length: 1, start: () => 0, end: () => issue === 'buffer' && held ? target : 100 };
        client.emit({ expectedPosition: target + (issue === 'clock' && t >= 5000 ? .4 : 0),
          connected: !held, recoveringSync: held && issue !== 'expiry' });
      };
      for (let t = 250; t <= 4250; t += 250) sample(t, false);
      for (let t = 4500; t <= 6250; t += 250) {
        if (issue === 'samples' && t > 4500) continue;
        sample(t, true);
        assert.equal(audio.paused, issue === 'expiry');
        assert.equal(audio.playbackRate, 1);
        assert.ok(audio.currentTime < 10 + t / 1000, 'no correction without a fresh timeline');
      }
      sample(6500, false);
      if (issue !== 'expiry') sample(7500, false);
      assert.equal(audio.currentTime, client.state.expectedPosition, issue);
    } finally { player.destroy(); }
  }
});


test('a sync interruption cancels pending and active corrections before trusting the next room sample', () => {
  const input = { playing: true, trusted: true, targetBuffered: true };
  const steady = { playbackRate: 1, seek: null };
  for (const lag of [.36, .72]) {
    const drift = new PlaybackDrift();
    const observe = now => drift.observe(10 + now / 1000 - lag, 10 + now / 1000, { ...input, now });
    const hold = now => drift.hold(10 + now / 1000 - lag, 10 + now / 1000, { ...input, now });
    assert.deepEqual(observe(0), steady);
    hold(650);
    assert.deepEqual(observe(960), steady, 'ignore a correction started before the outage');
    assert.deepEqual(observe(1200), steady);
    const correction = observe(1900);
    if (lag < .55) {
      assert.equal(correction.playbackRate, 1.02);
      hold(2100);
      assert.deepEqual(observe(2300), steady, 'an old speed adjustment cannot resume after the gap');
    } else {
      assert.equal(correction.seek, 11.9);
    }
  }
});

test('a zero start can retain stable decoder lag when only the first clock sample is uncertain', () => {
  for (const loss of [false, true]) for (const lag of [.344, .7, 1.4]) {
    const drift = new PlaybackDrift();
    const none = { playbackRate: 1, seek: null };
    assert.deepEqual(drift.observe(0, .032, {
      now: 0, force: true, playing: true, trusted: false, targetBuffered: false,
    }), none);
    for (let now = 200; now <= 12_000; now += 200) {
      const target = now / 1000 + .032;
      const input = { now, playing: true, targetBuffered: true, trusted: now >= 1800 };
      const actual = Math.max(0, target - lag);
      if (loss && [1000, 2600, 4200].some(t => now >= t && now < t + 800)) {
        drift.hold(actual, target, input);
      } else {
        assert.deepEqual(drift.observe(actual, target, input), none, String(now));
      }
    }
    // A subsequent stall still invalidates the observed offset.
    drift.observe(11.5 - lag, 12.232, { now: 12200, playing: true, targetBuffered: true, trusted: true });
    assert.equal(drift.observe(12.5 - lag, 13.232, {
      now: 13200, playing: true, targetBuffered: true, trusted: true,
    }).seek, 13.232);
  }
});

test('a provisional zero start cannot conceal a late, lost, shifted or unsupported clock', () => {
  for (const cause of ['late', 'loss', 'buffer', 'clock', 'gap', 'mid-track']) {
    const drift = new PlaybackDrift();
    const start = cause === 'mid-track' ? 18 : 0;
    const base = { playing: true, targetBuffered: true };
    drift.observe(start, start, { ...base, now: 0, force: true, trusted: false });
    let seen = false;
    for (let now = 250; now <= 7000; now += 250) {
      if (cause === 'gap' && now < 1600) continue;
      const trusted = now >= (cause === 'late' ? 3250 : 1750) && !(cause === 'loss' && now === 2000);
      const pos = start + now / 1000;
      const target = pos + (cause === 'clock' && now >= 1750 ? .3 : 0);
      const result = drift.observe(Math.max(0, pos - .7), target, {
        ...base, now, trusted, targetBuffered: !(cause === 'buffer' && now === 1000),
      });
      if (!trusted) assert.deepEqual(result, { playbackRate: 1, seek: null });
      if (result.seek !== null) {
        assert.equal(result.seek, target);
        seen = true;
        break;
      }
    }
    assert.equal(seen, true, cause);
  }
});

test('fixed decoder delay straddling the rate boundary does not start a rate cycle after reconnect', () => {
  const drift = new PlaybackDrift();
  const input = { playing: true, trusted: true, targetBuffered: true };
  const read = (now, lag) => drift.observe(31 + now / 1000 - lag, 31 + now / 1000, { ...input, now });
  drift.aligned(0, 31);
  const steady = { playbackRate: 1, seek: null };
  for (let now = 250; now <= 11500; now += 250) {
    const lag = now < 3000 ? Math.min(.27, now / 1000)
      : now < 6500 ? (now % 500 === 0 ? .2698 : .2704) : .271;
    if (now > 4250 && now < 6500) {
      drift.hold(31 + now / 1000 - lag, 31 + now / 1000, { ...input, now });
    } else assert.deepEqual(read(now, lag), steady, String(now));
  }
  // Do not move the learned boundary along with a later slowdown.
  assert.deepEqual(read(11750, .281), steady);
  assert.deepEqual(read(12000, .3), steady);
  assert.equal(read(13000, .301).playbackRate, 1.02);
  assert.equal(drift.observe(43.7, 48, { ...input, now: 13100, force: true }).seek, 48);
});

test('a near-threshold alignment never suppresses new drift, an uncertain clock or a different target', () => {
  for (const cause of ['stall', 'clock', 'gap', 'target', 'network']) {
    const drift = new PlaybackDrift();
    const input = { playing: true, trusted: true, targetBuffered: true };
    drift.aligned(0, 10);
    for (let now = 250; now <= 3500; now += 250) {
      drift.observe(10 + now / 1000 - .269, 10 + now / 1000, { ...input, now });
    }
    const at = cause === 'gap' ? 5000 : 3750;
    if (cause === 'clock') drift.observe(13.4, 13.6, { ...input, now: 3600, trusted: false });
    if (cause === 'network') drift.hold(13.4, 13.6, { ...input, now: 3600, targetBuffered: false });
    const shift = cause === 'target' ? .4 : 0;
    const lag = cause === 'stall' ? .81 : .275;
    const read = now => drift.observe(10 + now / 1000 - lag, 10 + now / 1000 + shift, { ...input, now });
    assert.equal(read(at).seek, null);
    const result = read(at + 1000);
    if (lag + shift > .55) assert.notEqual(result.seek, null, cause);
    else assert.equal(result.playbackRate, 1.02, cause);
  }
});

test('clock sample expiry differs from startup, high latency and an unconfirmed offset change', () => {
  let mono = 0;
  const clock = new ServerClock({ wallNow: () => 100_000, monotonicNow: () => mono });
  const measure = (delay, step = 0) => {
    const sent = clock.begin();
    const t = sent.localTime + delay / 2 + step;
    mono += delay;
    return clock.observe(sent, { serverReceivedAt: t, serverTime: t }, mono);
  };
  assert.equal(clock.sampleExpired, false);
  assert.equal(measure(2), true);
  mono = 44_980;
  assert.equal(measure(60), false);
  assert.equal(clock.trusted, false);
  assert.equal(clock.sampleExpired, true);
  assert.equal(measure(4), true);
  assert.equal(clock.trusted, true);
  assert.equal(clock.sampleExpired, false);
  for (const problem of ['delay', 'step']) {
    mono += 46_000;
    assert.equal(clock.sampleExpired, true);
    assert.equal(problem === 'step' ? measure(2, 500) : measure(400), false);
    assert.equal(clock.trusted, false);
    assert.equal(clock.sampleExpired, false);
    assert.equal(measure(2), true);
  }
  clock.reset();
  assert.equal(clock.sampleExpired, false);
});

test('only a measured, unchanged decoder offset survives expiry of the last precise room sample', () => {
  const steady = { playbackRate: 1, seek: null };
  for (const cause of ['same', 'hold', 'late', 'fresh', 'stalled', 'jump', 'gap', 'missing', 'uncertain']) {
    const drift = new PlaybackDrift();
    const start = cause === 'late' ? 44_000 : 0;
    const observe = now => {
      const trusted = now < 45_000 || now >= 65_000;
      const lag = .504 + (cause === 'stalled' && now >= 48_000 ? .32 : 0);
      const target = now / 1000 + (cause === 'jump' && trusted && now >= 65_000 ? .07 : 0);
      const input = { now, trusted, playing: true, targetBuffered: !(cause === 'missing' && now === 52_000),
        clockSampleExpired: !trusted && !(cause === 'uncertain' && now === 52_000) };
      if (cause === 'hold' && now >= 49_000 && now < 51_000) {
        drift.hold(now / 1000 - lag, target, input);
        return steady;
      }
      return drift.observe(now / 1000 - lag, target, input);
    };
    if (cause !== 'fresh') drift.aligned(start, start / 1000);
    for (let now = cause === 'fresh' ? 45_000 : start + 250; now < 65_000; now += 250) {
      if (cause === 'gap' && now > 50_000 && now < 51_500) continue;
      assert.deepEqual(observe(now), steady, cause);
    }
    assert.deepEqual(observe(65_000), steady);
    const result = observe(66_000);
    if (cause === 'same' || cause === 'hold') {
      assert.deepEqual(result, steady, cause);
      assert.equal(drift.observe(65.6, 93, { now: 66_100, trusted: true, force: true, playing: true, targetBuffered: true }).seek, 93);
    } else if (cause === 'stalled' || cause === 'jump') assert.notEqual(result.seek, null, cause);
    else assert.equal(result.playbackRate, 1.02, cause);
  }
});

test('a room first loaded beyond zero can verify its startup seek after metadata arrives before the buffer', async t => {
  for (const scenario of ['early', 'canplay-first', 'longer-delay', 'late', 'wrong-landing', 'untrusted', 'solo', 'missing-range',
    'hidden-start', 'hidden-late', 'hidden-untrusted', 'hidden-wrong-landing']) {
    await t.test(scenario, async t => {
      const client = new Client();
      const audio = new Audio();
      const target = 1.44;
      Object.assign(client.state, { expectedPosition: target, joinedRoomId: scenario === 'solo' ? null : 'room',
        clockTrusted: true });
      const changes = [];
      client.reportDiagnostic = (event, details) => {
        if (event === 'drift-correction') changes.push(details);
      };
      let now = 0;
      const ranges = audio.buffered;
      audio.readyState = 0;
      audio.buffered = { length: 0 };
      const visibilityTarget = new EventTarget();
      visibilityTarget.hidden = scenario.startsWith('hidden-');
      const player = new AudioPlayer(client, { audio, syncInterval: 0, monotonicNow: () => now, visibilityTarget });
      t.after(() => player.destroy());
      await flush();
      audio.readyState = 1;
      audio.dispatchEvent(new Event('loadedmetadata'));
      assert.equal(audio.currentTime, target);
      assert.equal(changes.pop()?.action, 'seek');
      now = scenario.endsWith('late') ? 710 : 26;
      audio.readyState = 4;
      if (scenario !== 'missing-range') audio.buffered = ranges;
      if (scenario.endsWith('wrong-landing')) audio.currentTime += .25;
      client.state.expectedPosition = target + now / 1000;
      if (scenario.endsWith('untrusted')) client.state.clockTrusted = false;
      if (scenario === 'canplay-first') audio.dispatchEvent(new Event('canplay'));
      audio.dispatchEvent(new Event('seeked'));
      audio.buffered = ranges;
      audio.dispatchEvent(new Event('playing'));
      await flush();
      assert.equal(audio.paused, false);
      const startup = scenario === 'longer-delay' ? .942 : .41;
      for (let step = 4; step <= 24; step++) {
        now = step * 250;
        const expectedPosition = target + step / 4;
        audio.currentTime = expectedPosition - startup;
        client.emit({ expectedPosition, clockTrusted: true });
        if (step === 5 && visibilityTarget.hidden) {
          visibilityTarget.hidden = false;
          visibilityTarget.dispatchEvent(new Event('visibilitychange'));
        }
      }
      if (['early', 'canplay-first', 'longer-delay', 'hidden-start'].includes(scenario)) {
        assert.deepEqual(changes, []);
        assert.equal(audio.playbackRate, 1);
        // A later real stall and an explicit intent still override this observation.
        for (let step = 25; step <= 32; step++) {
          now = step * 250;
          client.emit({ expectedPosition: target + step / 4 });
        }
        assert.ok(changes.some(c => c.action === 'seek'));
        client.emit({ playbackVersion: 2, expectedPosition: 42 });
        assert.equal(audio.currentTime, 42);
      } else {
        assert.ok(changes.some(c => c.action === 'rate'), 'unconfirmed landings must not conceal drift');
      }
      assert.equal(client.calls.filter(([kind]) => kind === 'resolve').length, 1);
    });
  }
});

test('a late first seek cannot undo the most recent room decision', async t => {
  const actions = {
    local: { localRoomPaused: true },
    pause: { playing: false, playbackVersion: 2 },
    disconnected: { connected: false },
    leave: { currentId: null, current: null, joinedRoomId: null, scopeVersion: 2, playing: false },
    move: { expectedPosition: 42, playbackVersion: 2 },
  };
  for (const [action, change] of Object.entries(actions)) await t.test(action, async t => {
    const client = new Client();
    Object.assign(client.state, { expectedPosition: 1.44, joinedRoomId: 'room', scopeVersion: 1, clockTrusted: true });
    const audio = new Audio();
    const ranges = audio.buffered;
    audio.buffered = { length: 0 };
    audio.readyState = 0;
    let now = 0;
    const player = new AudioPlayer(client, { audio, syncInterval: 0, monotonicNow: () => now });
    t.after(() => player.destroy());
    await flush();
    audio.readyState = 1;
    audio.dispatchEvent(new Event('loadedmetadata'));
    assert.equal(audio.currentTime, 1.44);
    audio.seeking = true;
    client.emit(change);
    const prior = audio.plays;
    now = 150;
    audio.buffered = ranges;
    audio.readyState = 4;
    audio.seeking = false;
    audio.dispatchEvent(new Event('seeked'));
    audio.dispatchEvent(new Event('canplay'));
    await flush();
    if (action === 'move') {
      assert.equal(audio.currentTime, 42);
      assert.equal(audio.paused, false);
    } else {
      assert.equal(audio.paused, true);
      assert.equal(audio.plays, prior);
    }
    assert.equal(client.calls.filter(([kind]) => kind === 'resolve').length, 1);
  });
});

test('a busy foreground tab keeps its measured offset only when one played range spans the missing samples', async t => {
  for (const issue of ['stable', 'short jitter', 'extra range', 'large lag', 'creep', 'jump', 'stall', 'new command',
    'past grace', 'lost trust', 'buffer', 'playing slowly', 'hidden', 'no history', 'detached', 'hole', 'future only', 'unplayed tail']) {
    await t.test(issue, async () => {
      let now = 0, reads = 0;
      const client = new Client();
      const audio = new Audio();
      const tab = new EventTarget();
      tab.hidden = false;
      audio.readyState = 4;
      const lag = issue === 'large lag' ? .85 : .43;
      const player = new AudioPlayer(client, { audio, syncInterval: 0, visibilityTarget: tab, monotonicNow: () => now });
      try {
        await flush();
        audio.dispatchEvent(new Event('playing'));
        const ranges = issue === 'hole' ? [[0, 15.2], [15.6, 100]] : issue === 'future only' ? [[16, 100]]
          : issue === 'unplayed tail' ? [[0, 15.4]] : issue === 'extra range' ? [[0, 2], [10, 100]] : [[10, 100]];
        if (issue !== 'no history') Object.defineProperty(audio, 'played', { get() {
          reads++;
          if (issue === 'detached') throw new Error('detached decoder');
          return { length: ranges.length, start: i => ranges[i][0], end: i => Math.min(audio.currentTime, ranges[i][1]) };
        } });
        function tick(shift = 0, delayed = 0, changes = {}) {
          const target = 10 + now / 1000;
          const actual = Math.max(10, target - lag - delayed);
          audio.currentTime = actual;
          client.emit({ expectedPosition: target + shift, ...changes });
          return actual;
        }
        for (now = 250; now <= 5000; now += 250) tick();
        assert.equal(reads, 0);
        now = issue === 'past grace' ? 11_000 : 6850;
        const shift = issue === 'jump' ? .04 : 0;
        const delayed = issue === 'creep' ? .032 : issue === 'stall' ? 1.1 : issue === 'short jitter' ? .009 : 0;
        if (issue === 'buffer') audio.buffered = { length: 0 };
        if (issue === 'hidden') tab.hidden = true;
        if (issue === 'playing slowly') audio.playbackRate = .98;
        tick(shift, delayed, { clockTrusted: issue !== 'lost trust', playbackVersion: issue === 'new command' ? 2 : 1 });
        if (issue === 'new command') {
          assert.equal(audio.currentTime, client.getExpectedPosition());
          return;
        }
        audio.buffered = { length: 1, start: () => 0, end: () => 100 };
        tab.hidden = false;
        now += 250;
        tick(shift, delayed, { clockTrusted: true });
        now += 1000;
        const actual = tick(shift, delayed);
        if (['stable', 'short jitter', 'extra range', 'large lag'].includes(issue)) {
          assert.equal(audio.playbackRate, 1);
          assert.equal(audio.currentTime, actual);
          assert.equal(reads, 1);
          now += 100;
          client.emit({ playbackVersion: 2, expectedPosition: 32 });
          assert.equal(audio.currentTime, 32);
        } else if (issue === 'stall') assert.equal(audio.currentTime, client.getExpectedPosition());
        else assert.equal(audio.playbackRate, 1.02);
      } finally { player.destroy(); }
    });
  }
});

test('visibility changes preserve verified playback but cannot hide a stall, seek or interrupted decoder', async t => {
  for (const scenario of ['running', 'frozen page', 'continued', 'paused locally', 'media loss', 'missing range', 'generation', 'clock', 'new seek',
    'offline then visible', 'visible while offline', 'offline seek', 'offline pause']) {
    await t.test(scenario, async () => {
      let now = 0;
      const client = new Client();
      const audio = new Audio();
      const visibility = new EventTarget();
      visibility.hidden = false;
      audio.readyState = 4;
      audio.played = { length: 1, start: () => 10, end: () => audio.currentTime };
      const player = new AudioPlayer(client, { audio, syncInterval: 0, visibilityTarget: visibility, monotonicNow: () => now });
      try {
        await flush();
        audio.dispatchEvent(new Event('playing'));
        function advance(nowMs, delay = 0, extra = {}) {
          now = nowMs;
          const expectedPosition = 10 + now / 1000;
          audio.currentTime = Math.max(10, expectedPosition - .38 - delay);
          client.emit({ expectedPosition, ...extra });
        }
        function background(value) {
          visibility.hidden = value;
          visibility.dispatchEvent(new Event('visibilitychange'));
        }
        for (let at = 250; at <= 5000; at += 250) advance(at);
        background(true);
        const frozen = scenario === 'frozen page';
        const last = scenario === 'continued' ? 18_500 : 6700;
        const offline = scenario.includes('offline');
        if (!frozen) for (let at = 5250; at < last; at += 250) {
          const held = offline && (at < 6500 || scenario === 'visible while offline');
          advance(at, 0, { connected: !held, recoveringSync: held });
        }
        if (scenario === 'offline pause') {
          client.emit({ connected: true, recoveringSync: false, playing: false, playbackVersion: 2 });
          background(false);
          assert.equal(audio.paused, true);
          return;
        }
        if (scenario === 'paused locally') {
          client.emit({ localRoomPaused: true });
          background(false);
          assert.equal(audio.paused, true);
          assert.equal(audio.playbackRate, 1);
          return;
        }
        if (scenario === 'new seek' || scenario === 'offline seek') {
          client.emit({ connected: true, recoveringSync: false, playbackVersion: 2, expectedPosition: 42 });
          background(false);
          assert.equal(audio.currentTime, 42);
          return;
        }
        if (scenario === 'generation') player._generation++;
        if (scenario === 'missing range') audio.played = { length: 0 };
        const delay = scenario === 'media loss' ? .6 : 0;
        now = last;
        audio.currentTime = 10 + now / 1000 - .38 - delay;
        Object.assign(client.state, { expectedPosition: 10 + now / 1000, clockTrusted: scenario !== 'clock' });
        background(false);
        advance(last + 100, delay, { clockTrusted: true, connected: true, recoveringSync: false });
        advance(last + 1100, delay);
        if (scenario === 'media loss') assert.equal(audio.currentTime, client.getExpectedPosition());
        else if (['running', 'frozen page', 'continued', 'offline then visible', 'visible while offline'].includes(scenario)) {
          assert.equal(audio.currentTime, client.getExpectedPosition() - .38);
          assert.equal(audio.playbackRate, 1);
        } else assert.equal(audio.playbackRate, 1.02);
      } finally { player.destroy(); }
    });
  }
});

test('a hidden seek cannot correct late playback or arm an observation for an ordinary position change', () => {
  for (const metadataStart of [true, false]) {
    for (const now of [180, 3000]) {
      const drift = new PlaybackDrift();
      const completedSeek = { now: 0, target: .55, metadataStart };
      const input = { playing: true, now, completedSeek, hidden: true, targetBuffered: true, trusted: true };
      const correction = drift.observe(.55, .55 + now / 1000, input);
      assert.deepEqual(correction, { seek: null, playbackRate: 1 });
      assert.equal(!!drift.alignment, metadataStart && now === 180);
    }
  }
});

test('clock sample expiring as a buffered seek settles preserves only verified playback on that decoder', async t => {
  const steady = { playbackRate: 1, seek: null };
  for (const cause of ['steady', 'no-proof', 'no-range', 'wrong-source', 'new-decoder', 'missing-target', 'delay',
    'paused', 'hidden', 'stall', 'growing', 'new-clock', 'uncertain', 'late-start', 'new-command',
    'small clock adjustment', 'negative adjustment', 'decoder fell behind', 'both changed', 'range evicted']) {
    await t.test(cause, () => {
      const drift = new PlaybackDrift();
      // The host seeks at 42.4s. The guest's most recent precise sample
      // expires 2.6s later, before the usual three-second settling window.
      const base = 70;
      const ranges = { length: 1, start: () => base, end: () => cause === 'no-range' ? base + 1 : base + 50 };
      const media = { played: ranges };
      const second = { played: ranges };
      const tick = ms => {
        const trusted = ms < 2600 || ms >= 23000;
        const lag = Math.min(ms / 1000, .524) + (cause === 'stall' && ms >= 2300 ? .4 : 0)
          + (cause === 'growing' && ms >= 11000 ? .15 : 0)
          + (['decoder fell behind', 'both changed'].includes(cause) && ms >= 23000 ? .024 : 0);
        const target = base + ms / 1000;
        const position = target - lag;
        const decoder = {
          media: cause === 'wrong-source' && ms >= 2600 ? second : media,
          position, generation: cause === 'new-decoder' && ms >= 9000 ? 2 : 1,
        };
        const adjust = { 'new-clock': .1, 'small clock adjustment': .024, 'negative adjustment': -.024,
          'both changed': .024, 'range evicted': .024 };
        if (cause === 'range evicted' && ms === 23000) ranges.length = 0;
        return drift.observe(position, target + (ms >= 23000 ? adjust[cause] || 0 : 0), {
          now: ms, trusted, clockSampleExpired: !trusted && cause !== 'uncertain',
          playing: true, paused: cause === 'paused' && ms === 2700,
          hidden: cause === 'hidden' && ms === 7000,
          targetBuffered: !(cause === 'missing-target' && ms === 5200),
          decoder: cause === 'no-proof' || (cause === 'late-start' && ms < 2100) ? null : decoder,
        });
      };
      assert.equal(drift.observe(40, base, { now: 0, playing: true, trusted: true, targetBuffered: true, force: true }).seek, base);
      for (let ms = 100; ms <= 23000; ms += 100) {
        if (cause === 'delay' && ms > 2200 && ms < 3800) continue;
        assert.deepEqual(tick(ms), steady);
      }
      if (cause === 'new-command') {
        const result = drift.observe(92.5, 18, { now: 23100, playing: true, trusted: true, targetBuffered: true, force: true });
        assert.equal(result.seek, 18);
      } else if (['steady', 'small clock adjustment', 'negative adjustment'].includes(cause)) {
        assert.deepEqual(tick(24000), steady);
        assert.deepEqual(tick(24100), steady);
      } else if (['stall', 'growing', 'new-clock', 'both changed'].includes(cause)) {
        assert.notEqual(tick(24000).seek, null);
      } else {
        assert.equal(tick(24000).playbackRate, 1.02);
      }
    });
  }
});
