import test from 'node:test';
import assert from 'node:assert/strict';
import { RoomClient } from '../public/room-client.js';
import { AudioPlayer } from '../public/audio-player.js';
import { toggleRoomPlayback } from '../public/playback-actions.js';

const song = { id: 'qq:ordinary', platform: 'qq', sourceId: 'ordinary', title: 'Full ordinary song', artist: 'Artist', duration: 180 };
const otherSong = { ...song, id: 'netease:2', platform: 'netease', sourceId: '2' };
const flush = () => new Promise(resolve => setImmediate(resolve));
const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const json = data => Response.json(data);

/**
 * Media play is intentionally not immediate: a real browser may wait for enough
 * data before resolving play(). Calling pause() during that wait rejects it with
 * AbortError. This fake models that public media lifecycle, not player internals.
 */
class BufferingAudio extends EventTarget {
  get currentSrc() { return this.src; }
  constructor({ immediate = false } = {}) {
    super();
    Object.assign(this, { immediate, readyState: immediate ? 4 : 1, currentTime: 0, duration: 180, paused: true, ended: false, volume: 1, muted: false, src: '', error: null, playCalls: 0, interruptedStarts: 0, pending: null });
  }
  play() {
    this.playCalls++;
    this.paused = false;
    if (this.immediate) { this.dispatchEvent(new Event('playing')); return Promise.resolve(); }
    if (this.pending) return this.pending.promise;
    const pending = {};
    pending.promise = new Promise((resolve, reject) => { pending.resolve = resolve; pending.reject = reject; });
    this.pending = pending;
    return pending.promise;
  }
  pause() {
    this.paused = true;
    if (!this.pending) return;
    const pending = this.pending;
    this.pending = null;
    this.interruptedStarts++;
    pending.reject(new DOMException('The play request was interrupted by pause()', 'AbortError'));
  }
  completePlay() {
    assert.ok(this.pending, 'a native play request should still be pending');
    const pending = this.pending;
    this.pending = null;
    this.paused = false;
    this.readyState = 4;
    this.dispatchEvent(new Event('playing'));
    pending.resolve();
  }
  rejectPlay(error) {
    const pending = this.pending;
    this.pending = null;
    this.paused = true;
    pending.reject(error);
  }
  load() {}
  removeAttribute(name) { if (name === 'src') this.src = ''; }
}

async function fixture(t, { holdRoomResponse = false, failRoom = false, immediate = false, playing = false, sourceKind = 'full', source = null, track = song, startTimeout = 10_000 } = {}) {
  let serverRoom = { revision: 1, playbackVersion: 1, roomName: 'Start test', current: track, queue: [], playing, position: 10, updatedAt: 100_000, votes: [], members: [{ id: 'tester', name: 'tester' }], threshold: 1 };
  const actions = [];
  let releaseRoomResponse;
  const client = new RoomClient({
    clock: () => 100_000,
    storage: null,
    pollInterval: 0,
    eventSourceFactory: null,
    eventTarget: null,
    visibilityTarget: null,
    fetchImpl: async (path, options) => {
      const url = new URL(path, 'https://listen.test');
      if (url.pathname === '/api/bootstrap') return json({ user: { username: 'tester' }, room: serverRoom, playlists: [], favorites: [], history: [], serverTime: 100_000 });
      if (url.pathname === '/api/resolve') return json(source || { kind: sourceKind, url: 'https://aqqmusic.tc.qq.com/ordinary.mp3', quality: { format: 'mp3', bitrate: 128000, lossless: false } });
      if (url.pathname === '/api/history') return json({ history: [] });
      if (url.pathname === '/api/room' && options.method === 'POST') {
        const action = JSON.parse(options.body);
        actions.push(action);
        if (failRoom) return Response.json({ error: 'Room busy', code: 'CONFLICT' }, { status: 409 });
        serverRoom = { ...serverRoom, revision: serverRoom.revision + 1, playbackVersion: serverRoom.playbackVersion + 1, playing: action.action === 'play' };
        if (holdRoomResponse) await new Promise(resolve => { releaseRoomResponse = resolve; });
        return json({ room: serverRoom, serverTime: 100_000 });
      }
      if (url.pathname === '/api/room') return json({ room: serverRoom, serverTime: 100_000 });
      throw new Error(`Unexpected test route: ${url.pathname}`);
    },
  });
  await client.connect();
  const audio = new BufferingAudio({ immediate });
  const player = new AudioPlayer(client, { audio, startTimeout, storage: null, syncInterval: 0, eventTarget: null, visibilityTarget: null });
  t.after(() => { releaseRoomResponse?.(); player.destroy(); client.disconnect(); });
  await flush();
  assert.equal(client.getState().playing, playing);
  const updateRoom = async (changes = {}, { playbackChanged = true } = {}) => {
    serverRoom = { ...serverRoom, ...changes, revision: serverRoom.revision + 1, playbackVersion: serverRoom.playbackVersion + Number(playbackChanged) };
    await client.refresh();
  };
  return { client, player, audio, actions, releaseRoom: () => releaseRoomResponse?.(), updateRoom, changeTrack: () => updateRoom({ current: otherSong }) };
}

test('a click remains valid while native playback buffers across room synchronization ticks', async t => {
  const f = await fixture(t);
  const start = toggleRoomPlayback(f.client, f.player);
  start.catch(() => {});
  assert.equal(f.audio.playCalls, 1, 'native play must receive the original click immediately');
  assert.equal(f.actions.length, 0, 'buffering is not a successful room start');

  // RoomClient.tick emits the same paused snapshot that polling/heartbeats and
  // the player's own 250ms sync timer normally observe during media startup.
  f.client.tick();
  f.audio.currentTime = 12;
  f.audio.dispatchEvent(new Event('loadedmetadata'));
  f.audio.dispatchEvent(new Event('canplay'));
  assert.equal(f.audio.currentTime, 12, 'startup events must not seek back to a paused room clock');
  await delay(275);
  f.client.tick();
  assert.equal(f.audio.interruptedStarts, 0, 'sync must not cancel the user-initiated start');
  f.audio.completePlay();
  const result = await start;
  assert.equal(result.action, 'play');
  assert.equal(f.actions.length, 1);
  assert.equal(f.actions[0].action, 'play');
  assert.equal(f.client.getState().playing, true);
  assert.equal(f.audio.paused, false);
  assert.equal(f.player.getStatus().pendingStart, false);
});

test('a successful native start stays playing while the matching room request is in flight', async t => {
  const f = await fixture(t, { holdRoomResponse: true });
  const start = toggleRoomPlayback(f.client, f.player);
  start.catch(() => {});
  f.audio.completePlay();
  await flush();
  assert.equal(f.actions.length, 1);
  assert.equal(f.client.getState().playing, false, 'shared play is not acknowledged yet');
  await delay(275);
  f.client.tick();
  assert.equal(f.audio.paused, false, 'a slow room acknowledgement must not pause the audible start');
  assert.equal(f.audio.playCalls, 1, 'no second non-gesture play request should be needed');
  f.releaseRoom();
  const result = await start;
  assert.equal(result.action, 'play');
  assert.equal(f.client.getState().playing, true);
  assert.equal(f.player.getStatus().pendingStart, false);
});

test('system pause before the native play promise resolves never starts the room', async t => {
  const f = await fixture(t);
  const request = toggleRoomPlayback(f.client, f.player);
  assert.equal(f.player.cancelRoomStart(), true);
  assert.equal((await request).ready, false);
  assert.equal(f.player.cancelRoomStart(), false);
  assert.equal(f.audio.paused, true);
  assert.deepEqual(f.actions, []);
});

test('pause during an unconfirmed play stops local audio now and commits once after acknowledgement', async t => {
  const f = await fixture(t, { holdRoomResponse: true, immediate: true });
  const start = toggleRoomPlayback(f.client, f.player);
  await flush();
  assert.equal(f.client.getState().playPending, true);
  const pause = toggleRoomPlayback(f.client, f.player);
  assert.equal(f.audio.paused, true);
  assert.equal(f.actions.length, 1);
  f.releaseRoom();
  await start;
  await flush();
  assert.equal(f.audio.paused, true);
  assert.equal(f.audio.playCalls, 1);
  f.releaseRoom();
  assert.equal((await pause).action, 'pause');
  assert.deepEqual(f.actions.map(x => [x.action, x.playbackVersion]), [['play', 1], ['pause', 2]]);
  assert.equal(f.client.getState().playing, false);
  assert.equal(f.audio.paused, true);
});

test('a track change during native startup cancels it without sending an old room play action', async t => {
  const f = await fixture(t);
  const start = toggleRoomPlayback(f.client, f.player);
  await f.changeTrack();
  const result = await start;
  assert.equal(result.ready, false);
  assert.equal(f.audio.paused, true);
  assert.equal(f.actions.length, 0);
  assert.equal(f.client.getState().currentId, otherSong.id);
});

test('disconnect during native startup cancels it without sending a room play action', async t => {
  const f = await fixture(t);
  const start = toggleRoomPlayback(f.client, f.player);
  f.client.disconnect();
  f.client.tick();
  const result = await start;
  assert.equal(result.ready, false);
  assert.equal(f.audio.paused, true);
  assert.equal(f.actions.length, 0);
});

test('cached readyState 4 audio starts during the gesture and commits once without a second play', async t => {
  const f = await fixture(t, { immediate: true });
  const start = toggleRoomPlayback(f.client, f.player);
  assert.equal(f.audio.readyState, 4);
  assert.equal(f.audio.playCalls, 1);
  assert.equal(f.actions.length, 0, 'the native promise must succeed before committing');
  assert.equal((await start).action, 'play');
  f.client.tick();
  assert.equal(f.audio.playCalls, 1);
  assert.equal(f.audio.paused, false);
  assert.equal(f.player.getStatus().pendingStart, false);
});

test('native rejection releases the start and leaves the room paused', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const name of ['NotAllowedError', 'NotSupportedError']) {
    const f = await fixture(t);
    const start = toggleRoomPlayback(f.client, f.player);
    f.audio.rejectPlay(new DOMException('Native start failed', name));
    await flush();
    if (name === 'NotSupportedError') {
      assert.equal(f.player.getStatus().state, 'recovering-source');
      t.mock.timers.tick(9000);
      assert.equal(f.player.getStatus().code, 'SOURCE_RECOVERY_TIMEOUT');
    }
    assert.equal((await start).ready, false);
    assert.equal(f.actions.length, 0);
    assert.equal(f.audio.paused, true);
    assert.equal(f.player.getStatus().pendingStart, false);
    assert.equal(f.client.getState().playing, false);
  }
});

test('a thrown native play error releases the start without a room mutation', async t => {
  const f = await fixture(t);
  f.audio.play = () => { throw new DOMException('Cannot start', 'NotAllowedError'); };
  assert.equal((await toggleRoomPlayback(f.client, f.player)).ready, false);
  assert.equal(f.player.getStatus().pendingStart, false);
  assert.equal(f.actions.length, 0);
});

test('a failed room mutation releases the already-started native audio', async t => {
  const f = await fixture(t, { immediate: true, failRoom: true });
  await assert.rejects(toggleRoomPlayback(f.client, f.player), error => error.status === 409);
  assert.equal(f.actions.length, 1);
  assert.equal(f.client.getState().playing, false);
  assert.equal(f.audio.paused, true);
  assert.equal(f.player.getStatus().pendingStart, false);
});

test('the bounded start expires even if native play never settles', async t => {
  const f = await fixture(t, { startTimeout: 20 });
  const start = toggleRoomPlayback(f.client, f.player);
  await delay(35);
  assert.equal((await start).ready, false);
  assert.equal(f.actions.length, 0);
  assert.equal(f.audio.paused, true);
  assert.equal(f.player.getStatus().pendingStart, false);
});

test('a native completion arriving after cancellation cannot revive a paused room', async t => {
  const f = await fixture(t, { startTimeout: 20 });
  const start = toggleRoomPlayback(f.client, f.player);
  // Model a delayed browser callback even after cancellation. It cannot become
  // a new successful user intent or publish a shared play action.
  f.audio.pause = () => { f.audio.paused = true; };
  await delay(35);
  assert.equal((await start).ready, false);
  f.audio.completePlay();
  await flush();
  assert.equal(f.audio.paused, true);
  assert.equal(f.actions.length, 0);
  assert.equal(f.player.getStatus().pendingStart, false);
});

test('a newer playback version cancels a pending start but a queue-only revision does not', async t => {
  const f = await fixture(t);
  const start = toggleRoomPlayback(f.client, f.player);
  await f.updateRoom({ queue: [otherSong] }, { playbackChanged: false });
  assert.equal(f.audio.paused, false);
  assert.equal(f.player.getStatus().pendingStart, true);
  await f.updateRoom({ position: 40 });
  assert.equal((await start).ready, false);
  assert.equal(f.actions.length, 0);
  assert.equal(f.audio.paused, true);
  assert.equal(f.player.getStatus().pendingStart, false);
});

test('source reload and player destruction cancel pending starts', async t => {
  for (const cancel of [player => player.reloadSource(), player => player.destroy()]) {
    const f = await fixture(t);
    const start = toggleRoomPlayback(f.client, f.player);
    await cancel(f.player);
    assert.equal((await start).ready, false);
    assert.equal(f.actions.length, 0);
    assert.equal(f.audio.paused, true);
    assert.equal(f.player.getStatus().pendingStart, false);
  }
});

test('a second gesture supersedes only its older pending start and commits once', async t => {
  const f = await fixture(t);
  const old = toggleRoomPlayback(f.client, f.player);
  const latest = toggleRoomPlayback(f.client, f.player);
  assert.equal((await old).reason, 'superseded');
  assert.equal(f.player.getStatus().pendingStart, true);
  assert.equal(f.audio.paused, false);
  assert.equal(f.audio.playCalls, 2);
  f.audio.completePlay();
  assert.equal((await latest).action, 'play');
  assert.equal(f.actions.length, 1);
  assert.equal(f.player.getStatus().pendingStart, false);
});

test('a second tap on the visible cancel button stops buffering before a room write', async t => {
  const f = await fixture(t);
  const first = toggleRoomPlayback(f.client, f.player, { fromControl: true });
  const second = await toggleRoomPlayback(f.client, f.player, { fromControl: true });
  assert.equal(second.action, 'cancel-start');
  assert.equal((await first).reason, 'superseded');
  assert.equal(f.player.getStatus().pendingStart, false);
  assert.equal(f.audio.paused, true);
  assert.equal(f.audio.playCalls, 1);
  assert.equal(f.actions.length, 0);
});

test('a different listener starting the room does not get paused by local cancellation', async t => {
  const f = await fixture(t);
  const start = toggleRoomPlayback(f.client, f.player);
  await f.updateRoom({ playing: true });
  assert.equal((await start).ready, false);
  assert.equal(f.actions.length, 0);
  assert.equal(f.client.getState().playing, true);
  assert.equal(f.audio.paused, false);
  assert.equal(f.player.getStatus().pendingStart, false);
  f.audio.completePlay();
  await flush();
  assert.equal(f.audio.paused, false);
});

test('retrying a blocked device in an already-playing room remains local', async t => {
  const f = await fixture(t, { playing: true });
  f.audio.rejectPlay(new DOMException('Click required', 'NotAllowedError'));
  await flush();
  assert.equal(f.player.getStatus().state, 'blocked');
  const retry = toggleRoomPlayback(f.client, f.player);
  f.audio.rejectPlay(new DOMException('Still blocked', 'NotAllowedError'));
  assert.equal((await retry).action, 'local-retry');
  assert.equal(f.client.getState().playing, true);
  assert.equal(f.actions.length, 0);
  assert.equal(f.player.getStatus().pendingStart, false);
});

test('preview and unknown permissions cannot acquire a start or mutate the room', async t => {
  for (const sourceKind of ['preview', 'unknown']) {
    const f = await fixture(t, { sourceKind });
    assert.equal(f.player.beginRoomStart(), null);
    assert.equal((await toggleRoomPlayback(f.client, f.player)).ready, false);
    assert.equal(f.audio.playCalls, 0);
    assert.equal(f.actions.length, 0);
    assert.equal(f.client.getState().playing, false);
  }
});

test('a public candidate cannot acquire a start before complete metadata validation', async t => {
  const track = { ...otherSong, id: 'netease:1', sourceId: '1' };
  const f = await fixture(t, { track, source: { kind: 'client-check', source: 'netease-public-outer', url: 'https://music.163.com/song/media/outer/url?id=1.mp3' } });
  assert.equal(f.player.getStatus().kind, 'client-check');
  assert.equal(f.player.beginRoomStart(), null);
  assert.equal((await toggleRoomPlayback(f.client, f.player)).ready, false);
  assert.equal(f.audio.playCalls, 0);
  assert.equal(f.actions.length, 0);
  f.audio.duration = 30;
  f.audio.dispatchEvent(new Event('loadedmetadata'));
  assert.equal(f.player.getStatus().state, 'error');
  assert.equal(f.player.getStatus().pendingStart, false);
  assert.equal(f.client.getState().playing, false);
});
