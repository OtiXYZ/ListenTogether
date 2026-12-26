import test from 'node:test';
import assert from 'node:assert/strict';
import { AudioPlayer, WEAK_NETWORK_STORAGE_KEY } from '../public/audio-player.js';

const flush = () => new Promise(resolve => setImmediate(resolve));
// The switch is queued only after play() resolves. A wall-clock sleep can
// expire before that task is queued when other test workers are busy.
async function waitForHandoff(complete) {
  const deadline = performance.now() + 1500;
  while (!complete() && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(complete(), 'the replacement decoder did not complete its handoff');
}
const standard = { format: 'mp3', bitrate: 128000, level: 'standard' };
const lossless = { format: 'flac', bitrate: 1024000, level: 'lossless', lossless: true };
const track = { id: 'qq:first', platform: 'qq', duration: 90 };

class Media extends EventTarget {
  readyState = 3;
  duration = 90;
  currentTime = 0;
  playbackRate = 1;
  paused = true;
  src = '';
  end = null;
  volume = 1;
  muted = false;
  get buffered() {
    return { length: this.end === null ? 0 : 1, start: () => 0, end: () => this.end };
  }
  async play() { this.paused = false; }
  pause() { this.paused = true; }
  load() {}
  removeAttribute(name) { if (name === 'src') this.src = ''; }
}

function setup(enabled = true) {
  const active = new Media();
  const spare = new Media();
  const storage = new Map([[WEAK_NETWORK_STORAGE_KEY, enabled ? '1' : '0']]);
  const requests = [];
  const positions = [];
  const events = [];
  let listener;
  let state = { currentId: track.id, current: track, playing: true, connected: true, playbackVersion: 1,
    revision: 1, queue: [], volume: .65 };
  const client = {
    getState: () => state,
    getExpectedPosition: () => active.currentTime,
    subscribe(fn) { listener = fn; return () => { listener = null; }; },
    async resolveTrack(id, { quality, signal }) {
      requests.push({ id, quality, signal });
      const available = quality === 'standard' ? standard : lossless;
      return { url: `https://dl.stream.qqmusic.qq.com/${id.split(':')[1]}.${available.format}`,
        kind: 'full', quality: available, requestedQuality: quality };
    },
    setAudioPosition(seconds, { trackId }) { positions.push({ seconds, trackId }); },
    reportDiagnostic(type) { events.push(type); },
  };
  const player = new AudioPlayer(client, { audio: active, storage: {
    getItem: key => storage.get(key), setItem: (key, value) => storage.set(key,value),
  }, syncInterval: 0, createPreloadAudio: () => spare });
  const update = (change = {}) => {
    state = { ...state, ...change };
    listener(state);
  };
  return { player, active, spare, requests, positions, events, storage, update, client };
}

test('normal playback resolves FLAC directly and the new switch is persisted without changing the room', async () => {
  const { player, active, requests, spare, storage, client } = setup(false);
  try {
    await flush();
    const startingState = client.getState();
    assert.deepEqual(requests.map(request => request.quality), ['auto']);
    assert.match(active.src, /\.flac$/);
    assert.equal(spare.src, '');
    player.setWeakNetwork(true);
    assert.equal(storage.get(WEAK_NETWORK_STORAGE_KEY), '1');
    assert.equal(player.getStatus().weakNetwork, true);
    assert.equal(client.getState(), startingState);
    assert.match(player.audio.src, /\.flac$/);
  } finally { player.destroy(); }
});

test('FLAC upgrades only after it is buffered and playing at the standard track position', async () => {
  const { player, active, spare, requests, update, client, events } = setup();
  try {
    await flush();
    assert.match(player.audio.src, /\.mp3$/);
    active.currentTime = 12;
    active.end = 16;
    update();
    assert.deepEqual(requests.map(request => request.quality), ['standard']);
    active.end = 24;
    update();
    await flush();
    assert.match(spare.src, /\.flac$/);
    assert.equal(spare.muted, true);
    assert.equal(player.audio, active);
    spare.currentTime = 12;
    spare.end = 16;
    update();
    await flush();
    assert.equal(player.audio, active);
    spare.end = 25;
    let start;
    spare.play = () => new Promise(resolve => { start = () => { spare.paused = false; resolve(); }; });
    update();
    await flush();
    assert.equal(player.audio, active);
    assert.equal(active.paused, false);
    assert.equal(player.getStatus().quality.format, 'mp3');
    start();
    await waitForHandoff(() => player.audio === spare);
    assert.equal(client.getState().playbackVersion, 1);
    assert.equal(player.audio, spare);
    assert.equal(player.currentTime, 12);
    assert.equal(player.getStatus().quality.format, 'flac');
    assert.equal(events.filter(type => type === 'quality-handoff').length, 1);
    await waitForHandoff(() => active.paused);
    assert.equal(active.paused, true);
    assert.equal(active.src, '');
    assert.equal(spare.volume, .65);
  } finally { player.destroy(); }
});

test('the alternate stops on buffering and late candidate completion cannot affect a different track', async () => {
  const { player, active, spare, requests, update } = setup();
  try {
    await flush();
    active.end = 30;
    active.currentTime = 10;
    update();
    await flush();
    assert.match(spare.src, /\.flac$/);
    active.dispatchEvent(new Event('waiting'));
    assert.equal(spare.src, '');
    assert.equal(requests.at(-1).signal.aborted, true);
    assert.match(active.src, /\.mp3$/);
    update({ playing: false });
    const next = { ...track, id: 'qq:second' };
    update({ current: next, currentId: next.id, playbackVersion: 2, playing: true });
    await flush();
    assert.match(player.audio.src, /second\.mp3$/);
    assert.equal(player.getStatus().currentId, next.id);
  } finally { player.destroy(); }
});

test('a preview or a rejected second element leaves the complete standard source playing', async () => {
  for (const rejectPlayback of [false, true]) {
    const { player, active, spare, update, client } = setup();
    try {
      await flush();
      active.currentTime = 5;
      active.end = 18;
      const resolve = client.resolveTrack;
      if (!rejectPlayback) client.resolveTrack = async (...args) => ({ ...await resolve(...args), kind: 'preview' });
      update();
      await flush();
      if (rejectPlayback) {
        spare.currentTime = 5;
        spare.end = 22;
        spare.play = () => Promise.reject(Object.assign(new Error('Blocked'), { name:'NotAllowedError' }));
        update();
        await flush();
      }
      assert.equal(player.audio, active);
      assert.equal(player.getStatus().state, 'playing');
      assert.equal(player.getStatus().quality.format, 'mp3');
      assert.equal(spare.src, '');
    } finally { player.destroy(); }
  }
});

test('when the standard tier is unavailable, the verified FLAC path can start', async () => {
  const { player, active, requests, client } = setup();
  const resolve = client.resolveTrack;
  client.resolveTrack = async (...args) => {
    const result = await resolve(...args);
    return args[1].quality === 'standard' ? { ...result, kind: 'preview' } : result;
  };
  try {
    // Reload cancels the constructor's in-flight lookup, exercising the same path as a track change.
    await player.reloadSource();
    await flush();
    assert.deepEqual(requests.slice(-2).map(request => request.quality), ['standard','auto']);
    assert.match(active.src, /\.flac$/);
    assert.equal(player.getStatus().kind, 'full');
  } finally { player.destroy(); }
});

test('manual quality is silent until a buffered, aligned replacement is actually playing', async () => {
  const { player, active, spare, update, requests, client, events } = setup(false);
  try {
    await flush();
    active.currentTime = 25;
    active.end = 70;
    await player.setQualityPreference('standard');
    await flush();
    assert.equal(player.getStatus().qualityChange, 'pending');
    assert.deepEqual(requests.map(request => request.quality), ['auto', 'standard']);
    assert.equal(player.audio, active);
    assert.equal(active.paused, false);
    assert.equal(spare.muted, true);
    spare.currentTime = 25;
    spare.end = 45;
    update();
    await waitForHandoff(() => player.audio === spare && active.paused);
    assert.equal(player.audio, spare);
    assert.equal(player.getStatus().qualityChange, undefined);
    assert.equal(player.getStatus().quality.level, 'standard');
    assert.equal(spare.paused, false);
    assert.equal(active.paused, true);
    assert.equal(spare.volume, .65);
    assert.equal(client.getState().playbackVersion, 1);
    assert.equal(events.filter(type => type === 'quality-handoff').length, 1);
  } finally { player.destroy(); }
});

test('failed or superseded manual quality never interrupts the good decoder', async () => {
  for (const fault of ['resolver', 'preview', 'media', 'autoplay', 'differentDuration', 'late']) {
    const { player, active, spare, update, client } = setup(false);
    try {
      await flush();
      active.currentTime = 11;
      active.end = 60;
      const prior = active.src;
      const resolve = client.resolveTrack.bind(client);
      let release;
      client.resolveTrack = async (...args) => {
        if (fault === 'resolver') throw Object.assign(new Error(), { status: 503 });
        if (fault === 'late') await new Promise(done => { release = done; });
        const candidate = await resolve(...args);
        if (fault === 'preview') candidate.kind = 'preview';
        return candidate;
      };
      await player.setQualityPreference('standard');
      await flush();
      if (fault === 'late') {
        await player.setQualityPreference('auto');
        release();
      }
      if (fault === 'media') spare.dispatchEvent(new Event('error'));
      if (fault === 'autoplay') spare.play = () => Promise.reject(new DOMException('Blocked', 'NotAllowedError'));
      if (fault === 'differentDuration') spare.duration -= 20;
      spare.currentTime = 11;
      spare.end = 60;
      update();
      await flush();
      assert.equal(player.audio, active, fault);
      assert.equal(active.paused, false, fault);
      assert.equal(active.src, prior);
      assert.equal(spare.paused, true);
      assert.equal(player.getStatus().state, 'playing');
      assert.equal(player.getStatus().qualityChange, fault === 'late' ? undefined : 'deferred', fault);
    } finally { player.destroy(); }
  }
});

test('quality changes during disconnection or a local pause never wake or discard the local decoder', async () => {
  for (const paused of [{ connected: false }, { localRoomPaused: true }]) {
    const { player, active, requests, update } = setup(false);
    try {
      await flush();
      const prior = active.src;
      active.currentTime = 11;
      active.end = 60;
      update(paused);
      assert.equal(active.paused, true);
      await player.setQualityPreference('standard');
      await flush();
      assert.equal(active.paused, true);
      assert.equal(active.src, prior);
      assert.equal(requests.length, 1);
      assert.equal(player.getStatus().qualityChange, 'deferred');
      update({ currentId: null, current: null, playing: false, connected: true, localRoomPaused: false });
      assert.equal(player.getStatus().qualityChange, undefined);
      assert.equal(player.getStatus().qualityPreference, 'standard');
    } finally { player.destroy(); }
  }
});

test('starting weak-network playback gets its own head start before an automatic upgrade', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  const { player, active, requests, update } = setup();
  t.after(() => player.destroy());
  await flush();
  active.currentTime = 30;
  active.end = 60;
  active.dispatchEvent(new Event('playing'));
  t.mock.timers.tick(1999);
  update();
  assert.equal(requests.length, 1);
  t.mock.timers.tick(1);
  update();
  assert.deepEqual(requests.map(r => r.quality), ['standard', 'auto']);
});

test('another tab preparing lossless never blocks requested audio or queues a stale upgrade', async t => {
  for (const outcome of ['busy', 'cancel', 'changed', 'unavailable', 'denied', 'destroy', 'handoff']) await t.test(outcome, async t => {
    const { player, active, spare, requests, update } = setup();
    await flush();
    t.after(() => player.destroy());
    let held = false, calls = 0, fulfill;
    const locks = { async request(name, options, action) {
      calls++;
      assert.equal(name, 'tongpin-auto-lossless');
      assert.deepEqual(options, { ifAvailable: true });
      if (outcome === 'denied') throw new Error('restricted');
      if (outcome === 'busy') return action(null);
      if (outcome === 'changed') await new Promise(resolve => { fulfill = resolve; });
      held = true;
      try { await action({ name }); } finally { held = false; }
    } };
    active.ownerDocument = { defaultView: { navigator: { get locks() {
      if (outcome === 'unavailable') throw new Error('storage disabled');
      return locks;
    } } } };
    active.currentTime = 15;
    active.end = 40;
    update();
    await flush();
    assert.equal(active.paused, false);
    if (outcome === 'busy' || outcome === 'denied') {
      update();
      assert.deepEqual(requests.map(r => r.quality), ['standard']);
      assert.equal(calls, 1);
      await player.setQualityPreference('high');
      assert.deepEqual(requests.map(r => r.quality), ['standard', 'high']);
      assert.equal(calls, 1);
    } else if (outcome === 'changed') {
      update({ playing: false, playbackVersion: 2 });
      fulfill();
      await flush();
      assert.equal(requests.length, 1);
      assert.equal(active.paused, true);
    } else if (outcome === 'unavailable') {
      assert.equal(requests.length, 2);
      assert.equal(calls, 0);
    } else {
      assert.equal(held, true);
      assert.equal(requests.length, 2);
      if (outcome === 'handoff') {
        spare.currentTime = 15;
        spare.end = 40;
        update();
        await waitForHandoff(() => player.audio === spare);
        assert.equal(player.audio, spare);
      } else if (outcome === 'cancel') update({ playing: false, playbackVersion: 2 });
      else player.destroy();
      await flush();
    }
    assert.equal(held, false);
  });
});
