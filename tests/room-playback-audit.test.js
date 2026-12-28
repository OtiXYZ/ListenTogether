import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { RoomClient } from '../public/room-client.js';
import { AudioPlayer } from '../public/audio-player.js';
import { roomPreparationLabel } from '../public/playback-actions.js';
import { androidTransportStatus } from '../public/media-session.js';
import { initialSoloPlayback, rememberSoloTrack, queueSoloTrack, updatePlaybackOrder } from '../server/solo-playback.js';

const track = id => ({ id: 'netease:' + id, platform: 'netease', sourceId: String(id), duration: 180 });
const roomId = 'cba0b410-ca69-45bf-949d-2d46ae95b3c4';
class Source extends EventTarget { close() {} }

// Deliberately use a coarse client clock. Two distinct HTTP/SSE responses
// can land in the same tick even though their server timestamps advance.
async function fixture(t, { solo = false, playing = true } = {}) {
  let serverTime = 100_000;
  let source, read;
  const write = Promise.withResolvers();
  const writes = [];
  const current = { revision: 1, playbackVersion: 1, current: track(1), playing,
    position: 10, updatedAt: serverTime, members: [], queue: [], votes: [] };
  const packet = space => ({
    user: { username: '甲' }, serverTime: ++serverTime, serverReceivedAt: serverTime,
    playbackScope: space, ...(space === 'room' ? { roomId } : {}),
    room: { ...(space === 'solo' ? { soloOutput: 'local' } : {}), ...current },
  });
  const client = new RoomClient({
    storage: null, sessionStorage: null, clock: () => 100_000, monotonicClock: () => 100_000,
    pollInterval: 0, requestTimeout: 0, eventTarget: null, visibilityTarget: null,
    soloFirst: true, deviceId: 'a'.repeat(32),
    eventSourceFactory: () => { source = new Source(); return source; },
    fetchImpl: async (path, options) => {
      const url = new URL(path, 'http://localhost');
      if (url.pathname === '/api/spaces') return Response.json({ room: { id: roomId, name: '房间' } });
      assert.ok(['/api/bootstrap', '/api/room'].includes(url.pathname));
      if (options.method === 'POST') {
        writes.push(JSON.parse(options.body));
        return write.promise;
      }
      if (read) return read.promise;
      return Response.json(packet(url.searchParams.get('space')));
    },
  });
  t.after(() => client.disconnect());
  await client.connect();
  if (!solo) await client.joinRoom('test');
  return {
    client, writes,
    push(changes) {
      Object.assign(current, { revision: current.revision + 1 }, changes);
      source.dispatchEvent(new MessageEvent('room', { data: JSON.stringify(packet(solo ? 'solo' : 'room')) }));
    },
    replay() {
      const last = serverTime;
      const data = packet(solo ? 'solo' : 'room');
      data.serverTime = data.serverReceivedAt = last;
      source.dispatchEvent(new MessageEvent('room', { data: JSON.stringify(data) }));
    },
    failWrite(status = 503) { write.resolve(Response.json({}, { status })); },
    confirmWrite(changes) {
      Object.assign(current, { revision: current.revision + 1 }, changes);
      write.resolve(Response.json(packet(solo ? 'solo' : 'room')));
    },
    deferRead() {
      read = Promise.withResolvers();
      return () => read.resolve(Response.json({}, { status: 503 }));
    },
  };
}

for (const solo of [false, true]) {
  for (const action of ['seek', 'play']) {
    test(`${solo ? 'solo' : 'room'} keeps local pause if SSE confirms ${action} and its HTTP response is lost`, async t => {
      const { client, writes, push, failWrite } = await fixture(t, { solo, playing: action === 'seek' });
      const first = action === 'seek' ? client.seek(20) : client.togglePlay();
      const pause = client.togglePlay();
      assert.equal(client.getState().pausePending, true);
      push({ playbackVersion: 2, position: 20, playing: true });
      failWrite();
      await Promise.all([assert.rejects(first, { status: 503 }), assert.rejects(pause, { status: 503 })]);
      assert.deepEqual(writes.map(body => body.action), [action]);
      assert.equal(client.getState().connected, true);
      assert.equal(client.getState().pausePending, false);
      assert.equal(client.getPlaybackState().localRoomPaused, true);
      await client.refresh();
      assert.equal(client.getPlaybackState().localRoomPaused, true);
      assert.equal(solo ? client.resumeLocalSolo() : await client.followRoom(), true);
      assert.equal(client.getPlaybackState().localRoomPaused, false);
      assert.equal(writes.length, 1);
    });
  }
}

test('an overtaken end failure cannot interrupt the new song', async t => {
  const { client, push, writes, failWrite } = await fixture(t);
  const ended = client.onEnded(track(1).id, 1, 1);
  push({ current: track(2), playbackVersion: 2, position: 0 });
  failWrite();
  await assert.rejects(ended, { status: 503 });
  assert.equal(client.getState().currentId, track(2).id);
  assert.equal(client.getState().connected, true);
  assert.equal(client.getPlaybackState().localRoomPaused, false);
  assert.deepEqual(writes.map(body => body.action), ['ended']);
});

test('a lost seek and queued pause cannot follow the listener onto a remote timeline', async t => {
  const { client, push, writes, failWrite } = await fixture(t);
  const seek = client.seek(20);
  const pause = client.togglePlay();
  push({ playbackVersion: 3, position: 4 });
  failWrite();
  await Promise.all([assert.rejects(seek), assert.rejects(pause)]);
  assert.equal(client.getPlaybackState().localRoomPaused, false);
  assert.equal(client.getState().connected, true);
  assert.deepEqual(writes.map(body => body.action), ['seek']);
});

test('a room queue change does not cancel a local hold on a lost pause', async t => {
  const { client, push, failWrite } = await fixture(t);
  const pause = client.togglePlay();
  push({ queue: [track(2)] });
  failWrite();
  await assert.rejects(pause, { status: 503 });
  assert.equal(client.getState().connected, true);
  assert.equal(client.getPlaybackState().localRoomPaused, true);
  assert.deepEqual(client.getPlaybackState().queue, [track(2).id]);
});

test('a lost HTTP response to a confirmed shared pause does not prevent a later shared resume', async t => {
  const { client, push, failWrite } = await fixture(t);
  const pause = client.togglePlay();
  push({ playing: false, playbackVersion: 2 });
  failWrite();
  await assert.rejects(pause, { status: 503 });
  assert.equal(client.getState().connected, true);
  push({ playing: true, playbackVersion: 3 });
  assert.equal(client.getPlaybackState().localRoomPaused, false);
  assert.equal(client.getPlaybackState().playing, true);
});

test('solo ownership transfer discards an in-flight seek and pause on the old output', async t => {
  const { client, push, writes, failWrite } = await fixture(t, { solo: true });
  const seek = client.seek(20);
  const pause = client.togglePlay();
  push({ soloOutput: 'remote', playbackVersion: 2 });
  failWrite();
  await Promise.all([assert.rejects(seek), assert.rejects(pause)]);
  assert.equal(client.getPlaybackState().currentId, null);
  assert.equal(client.getPlaybackState().playing, false);
  assert.equal(client.getState().connected, true);
  assert.equal(client.getPlaybackState().localRoomPaused, false);
  assert.deepEqual(writes.map(body => body.action), ['seek']);
});

test('leaving a room during a seek cannot stop solo playback of the same track and version', async t => {
  const { client, writes, failWrite } = await fixture(t);
  const seek = client.seek(20);
  const pause = client.togglePlay();
  const failures = Promise.all([assert.rejects(seek, { code: 'SESSION_CHANGED' }), assert.rejects(pause, { code: 'SESSION_CHANGED' })]);
  await client.goSolo();
  failWrite();
  await failures;
  assert.equal(client.getPlaybackState().playbackScope, 'solo');
  assert.equal(client.getPlaybackState().currentId, track(1).id);
  assert.equal(client.getState().connected, true);
  assert.equal(client.getPlaybackState().localRoomPaused, false);
  assert.deepEqual(writes.map(body => body.action), ['seek']);
});

test('a failed poll cannot undo a newer snapshot within one local clock tick', async t => {
  const { client, push, deferRead } = await fixture(t);
  const fail = deferRead();
  const poll = client.refresh();
  push({ playbackVersion: 2, playing: false });
  fail();
  await poll;
  assert.equal(client.getState().playing, false);
  assert.equal(client.getState().connected, true);
});

test('returning to the room accepts a fresh read within one local clock tick', async t => {
  const { client } = await fixture(t);
  assert.equal(client.pauseLocalRoom(), true);
  assert.equal(await client.followRoom(), true);
});

test('fresh SSE does not override an explicit authorization failure', async t => {
  const { client, push, failWrite } = await fixture(t);
  const pause = client.togglePlay();
  push({ playbackVersion: 2, playing: false });
  failWrite(401);
  await assert.rejects(pause, { status: 401 });
  assert.equal(client.getState().connected, false);
});

test('a replayed snapshot does not mask a real disconnect or release a pending pause', async t => {
  const { client, replay, failWrite } = await fixture(t);
  const pause = client.togglePlay();
  replay();
  failWrite();
  await assert.rejects(pause, { status: 503 });
  assert.equal(client.getState().connected, false);
  assert.equal(client.getPlaybackState().localRoomPaused, true);
  await client.refresh();
  assert.equal(client.getState().connected, true);
  assert.equal(client.getPlaybackState().localRoomPaused, true);
});

test('disabling shuffle restores the actual queue, including a replay added at the end', () => {
  const soloPlayback = initialSoloPlayback();
  rememberSoloTrack(soloPlayback, track(1), 100);
  const state = { current: track(2), queue: [track(3), track(4), track(1)], soloPlayback };
  queueSoloTrack(soloPlayback, track(1).id);
  const expected = [...state.queue];
  updatePlaybackOrder(state, { shuffle: true }, () => 0);
  assert.notDeepEqual(state.queue, expected);
  updatePlaybackOrder(state, { shuffle: false });
  assert.deepEqual(state.queue, expected);
});

// Exercise the real WebView entry point with a RoomClient and no DOM,
// native device, network or audio. Also check the pre-existing command guard.
function androidControls(client, pending = false) {
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const context = {
    window: {}, store: client, localMusic: null, androidMediaState: {}, androidMediaCommandPending: pending,
    androidShell: true, soloPlayIntent: {}, roomPreparationLabel,
    get state() { return client.getState(); },
    inSharedRoom: () => client.getState().playbackScope === 'room',
    audio: { cancelRoomStart() {}, getStatus: () => ({ state: 'playing', currentId: client.getState().currentId }) },
    report: error => { throw error; },
  };
  const section = (start, end) => {
    const from = app.indexOf(start);
    const to = app.indexOf(end, from);
    assert.ok(from >= 0 && to > from);
    return app.slice(from, to);
  };
  runInNewContext(section('async function playRoom(', 'async function addRoomHistoryTrack(')
    + section('function recordMediaCommand(', 'const webMedia =')
    + section('window.TongpinMediaCommand=', "window.addEventListener('pagehide'"), context);
  return context;
}

for (const solo of [false, true]) {
  for (const stage of ['transition', 'countdown']) {
    test(`Android pause holds only this ${solo ? 'solo' : 'room'} output during ${stage}`, async t => {
      const { client, push, writes } = await fixture(t, { solo });
      push({ current: track(2), playbackVersion: 2, playing: stage === 'countdown',
        ...(stage === 'transition' ? { transition: { ready: 0, total: 1 } } : { startAt: 101_000 }) });
      const controls = androidControls(client);
      const status = () => androidTransportStatus(client.getState(), 'ready', { paused: true }, { preparing: true });
      assert.equal(status(), 'buffering');
      await controls.window.TongpinMediaCommand('pause', 0);
      assert.equal(status(), 'paused');
      push({ playing: true, transition: null, startAt: null, playbackVersion: 3 });
      assert.equal(client.getPlaybackState().localRoomPaused, true);
      assert.equal(client.getState().playing, true);
      assert.deepEqual(writes, []);
    });
  }
  test(`Android noisy output loss holds only this ${solo ? 'solo' : 'room'} output through reconnect`, async t => {
    const { client, writes } = await fixture(t, { solo });
    const controls = androidControls(client, 'next');
    client._offline();
    await controls.window.TongpinMediaCommand('pause-local', 0);
    assert.equal(controls.soloPlayIntent, null);
    assert.equal(client.getPlaybackState().localRoomPaused, true);
    await client.refresh();
    assert.equal(client.getPlaybackState().localRoomPaused, true);
    assert.equal(solo ? client.resumeLocalSolo() : await client.followRoom(), true);
    assert.equal(client.getPlaybackState().localRoomPaused, false);
    assert.deepEqual(writes, []);
  });
  test(`Android ${solo ? 'solo' : 'room'} output stays silent after route loss until an explicit system play`, async t => {
    const { client, writes } = await fixture(t, { solo });
    const controls = androidControls(client);
    const visibility = Object.assign(new EventTarget(), { hidden: true });
    const media = Object.assign(new EventTarget(), {
      duration: 180, readyState: 4, paused: true, currentTime: 0, plays: 0, playbackRate: 1,
      buffered: { length: 1, start: () => 0, end: () => 180 },
      async play() { this.plays++; this.paused = false; },
      pause() { this.paused = true; },
      load() {}, removeAttribute() {},
    });
    client.resolveTrack = async () => ({ kind: 'full', url: 'https://test.invalid/inert' });
    const player = controls.audio = new AudioPlayer(client, {
      audio: media, storage: null, eventTarget: null, visibilityTarget: visibility, syncInterval: 0,
    });
    t.after(() => player.destroy());
    const flush = () => new Promise(resolve => setImmediate(resolve));
    await flush();
    assert.equal(media.paused, false);
    const plays = media.plays;
    await controls.window.TongpinMediaCommand('pause-local', 0);
    assert.equal(media.paused, true);
    visibility.hidden = false;
    visibility.dispatchEvent(new Event('visibilitychange'));
    await client.refresh();
    await flush();
    assert.equal(media.paused, true);
    assert.equal(media.plays, plays);
    await controls.window.TongpinMediaCommand('play', 0);
    await flush();
    assert.equal(media.paused, false);
    assert.equal(media.plays, plays + 1);
    assert.deepEqual(writes, []);
  });
}

test('a pending solo next cannot undo an Android interruption when its response arrives', async t => {
  const { client, writes, confirmWrite } = await fixture(t, { solo: true });
  const controls = androidControls(client, 'next');
  const next = client.skipSoloTrack();
  await controls.window.TongpinMediaCommand('pause', 0);
  assert.equal(client.getPlaybackState().localRoomPaused, true);
  confirmWrite({ current: track(2), playbackVersion: 2, playing: false, transition: { ready: 0, total: 1 } });
  await next;
  assert.equal(client.getPlaybackState().localRoomPaused, true);
  assert.deepEqual(writes.map(body => body.action), ['next']);
});

test('a noisy output loss during an outstanding play survives an unrelated paused snapshot', async t => {
  const { client, writes, push, confirmWrite } = await fixture(t, { solo: true, playing: false });
  const controls = androidControls(client, 'play');
  const play = client.togglePlay();
  await controls.window.TongpinMediaCommand('pause-local', 0);
  assert.equal(client.getPlaybackState().localRoomPaused, true);
  push({ queue: [track(2)] });
  confirmWrite({ playing: true, playbackVersion: 2 });
  await play;
  assert.equal(client.getPlaybackState().localRoomPaused, true);
  assert.deepEqual(writes.map(body => body.action), ['play']);
});

test('Android media service listens for route loss and dispatches a local interruption', () => {
  const service = readFileSync(new URL('../mobile/android/app/src/main/java/xyz/otisuki/tongpin/RoomMediaService.java', import.meta.url), 'utf8');
  assert.ok(service.includes('AudioManager.ACTION_AUDIO_BECOMING_NOISY'));
  assert.ok(service.includes('dispatch("pause-local"'));
  assert.ok(service.includes('registerReceiver(') && service.includes('unregisterReceiver('));
});
