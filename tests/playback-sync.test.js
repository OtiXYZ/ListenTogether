import test from 'node:test';
import assert from 'node:assert/strict';
import { ServerClock, driftCorrection } from '../public/playback-sync.js';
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

test('drift uses separate start and stop thresholds, steady rates, and hard correction for explicit changes', () => {
  assert.deepEqual(driftCorrection(10, 10.05), { playbackRate: 1, seek: null });
  assert.deepEqual(driftCorrection(10, 10.15), { playbackRate: 1, seek: null });
  assert.deepEqual(driftCorrection(10, 10.15, { playbackRate: 1.02 }), { playbackRate: 1.02, seek: null });
  assert.deepEqual(driftCorrection(10, 10.05, { playbackRate: 1.02 }), { playbackRate: 1, seek: null });
  assert.deepEqual(driftCorrection(10, 10.5), { playbackRate: 1.02, seek: null });
  assert.deepEqual(driftCorrection(10.5, 10), { playbackRate: .98, seek: null });
  assert.deepEqual(driftCorrection(10, 10.8), { playbackRate: 1, seek: 10.8 });
  assert.deepEqual(driftCorrection(10, 10.2, { playing: false }), { playbackRate: 1, seek: 10.2 });
  assert.deepEqual(driftCorrection(10, 10.2, { force: true }), { playbackRate: 1, seek: 10.2 });
});

class Audio extends EventTarget {
  constructor() {
    super();
    Object.assign(this, { readyState: 1, currentTime: 0, duration: 100, paused: true, ended: false,
      src: '', volume: 1, muted: false, playbackRate: 1, plays: 0 });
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
    audio.readyState = 3;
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

test('the periodic controller corrects drift even without another room update', async () => {
  const client = new Client();
  const audio = new Audio();
  const player = new AudioPlayer(client, { audio, syncInterval: 5 });
  try {
    await flush();
    audio.currentTime = 9.5;
    await new Promise(resolve => setTimeout(resolve, 15));
    assert.equal(audio.currentTime, 9.5);
    assert.equal(audio.playbackRate, 1.02);
    audio.currentTime = 5;
    await new Promise(resolve => setTimeout(resolve, 15));
    assert.equal(audio.currentTime, 10);
    assert.equal(audio.playbackRate, 1);
  } finally { player.destroy(); }
});

test('pause, large drift after buffering or visibility changes, and reconnection align the media', async () => {
  const client = new Client();
  const audio = new Audio();
  const visibility = new EventTarget();
  visibility.hidden = false;
  const player = new AudioPlayer(client, { audio, syncInterval: 0, visibilityTarget: visibility });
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
    assert.equal(audio.currentTime, 20);
    client.state.expectedPosition = 25;
    visibility.dispatchEvent(new Event('visibilitychange'));
    assert.equal(audio.currentTime, 25);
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
    rejectOwn(Object.assign(new Error('本机没有完整音源'), { code: 'AUDIO_UNAVAILABLE' }));
    await flush();
    assert.equal(player.getStatus().state, 'error');

    const url = 'https://m10.music.126.net/shared-fixture.flac';
    client.resolve = async () => ({ url, kind: 'full', shared: true });
    client.emit({ expectedPosition: 42 });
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
