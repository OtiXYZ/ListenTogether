import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { RoomClient, clearSessionVolume } from '../public/room-client.js';
import { AudioPlayer } from '../public/audio-player.js';

const flush = () => new Promise(resolve => setImmediate(resolve));
const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const track = { id: 'netease:1', platform: 'netease', sourceId: '1', title: 'SSE test', duration: 180 };

class Source extends EventTarget {
  constructor() { super(); this.closed = false; }
  close() { this.closed = true; }
  send(type, data) { this.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) })); }
}

class Media extends EventTarget {
  constructor() {
    super();
    Object.assign(this, { readyState: 4, duration: 180, paused: true, ended: false, seeking: false,
      volume: 1, muted: false, src: '', error: null, playbackRate: 1, plays: 0, pauses: 0, seeks: [],
      buffered: { length: 1, start: () => 0, end: () => 150 } });
    this._time = 0;
  }
  get currentTime() { return this._time; }
  set currentTime(value) { this.seeks.push(value); this._time = value; }
  advance(seconds) { this._time += seconds; }
  play() { this.plays++; this.paused = false; return Promise.resolve(); }
  pause() { this.pauses++; this.paused = true; }
  load() {}
  removeAttribute(name) { if (name === 'src') this.src = ''; }
}

async function fixture(t, { requestTimeout = 10_000, currentSession = null, solo = false, missPause = false, firstSeek, bootstrap = {} } = {}) {
  let now = 100_000;
  let room = { revision: 1, playbackVersion: 1, current: track, queue: [], playing: true,
    position: 10, updatedAt: now, members: [], votes: [] };
  let pending = null;
  const sources = [];
  const reads = [];
  const errors = [];
  const snapshot = () => ({ user: { username: 'tester' }, room, playlists: [], favorites: [], history: [],
    ...(solo ? { playbackScope: 'solo', room: { soloOutput: 'local', ...room } } : {}),
    serverTime: now, serverReceivedAt: now });
  const client = new RoomClient({ storage: null, clock: () => now, monotonicClock: () => now,
    pollInterval: 0, requestTimeout, eventTarget: null, visibilityTarget: null, soloFirst: solo,
    onError: error => errors.push(error),
    eventSourceFactory: () => { const source = new Source(); sources.push(source); return source; },
    fetchImpl: async (path, options) => {
      if (solo && path.startsWith('/api/')) path = path.replace(/\?(?:space=solo.*)$/, '');
      if (path === '/api/bootstrap') return Response.json({ ...snapshot(), ...bootstrap });
      if (path === '/api/session?space=solo') return Response.json({ user: currentSession });
      if (path === '/api/room' && options.method === 'GET') {
        reads.push(path);
        if (pending) {
          const response = pending;
          pending = null;
          options.signal.addEventListener('abort', () => response.reject(new DOMException('Aborted', 'AbortError')), { once: true });
          return response.promise;
        }
        return Response.json(snapshot());
      }
      if (path === '/api/room' && options.method === 'POST') {
        assert.equal(JSON.parse(options.body).action, 'pause');
        if (missPause) throw new TypeError('HTTP offline');
        room = { ...room, revision: room.revision + 1, playbackVersion: room.playbackVersion + 1, playing: false };
        return Response.json(snapshot());
      }
      if (path.startsWith('/api/resolve?')) return Response.json({ kind: 'full', url: 'https://m10.music.126.net/test.mp3' });
      if (path === '/api/history') return Response.json({ history: [] });
      throw new Error(`Unexpected route ${path}`);
    },
  });
  await client.connect();
  const audio = new Media();
  if (firstSeek) {
    audio.play = function () {
      this.plays++;
      this.paused = false;
      this.seeking = true;
      this.dispatchEvent(new Event('waiting'));
      return firstSeek;
    };
  }
  const player = new AudioPlayer(client, { audio, storage: null, syncInterval: 0, eventTarget: null, visibilityTarget: null });
  t.after(() => { player.destroy(); client.disconnect(); });
  await flush();
  assert.equal(audio.paused, false);
  if (!firstSeek) assert.equal(player.getStatus().state, 'playing');
  return { client, player, audio, sources, reads, errors, snapshot,
    advance(milliseconds) { now += milliseconds; audio.advance(milliseconds / 1000); },
    updateRoom(changes) { room = { ...room, revision: room.revision + 1, playbackVersion: room.playbackVersion + 1, ...changes }; },
    holdPoll() {
      assert.equal(pending, null);
      const response = {};
      response.promise = new Promise((resolve, reject) => { response.resolve = resolve; response.reject = reject; });
      pending = response;
      return { release: (data = snapshot(), status = 200) => response.resolve(Response.json(data, { status })),
        fail: () => response.reject(new TypeError('HTTP offline')) };
    },
  };
}

test('a polling-only bootstrap skips every stream attempt while honoring room updates and later reconnects', async t => {
  const bootstrap = { roomEvents: false };
  const f = await fixture(t, { bootstrap });
  const { src, pauses } = f.audio;
  for (let i = 0; i < 3; i++) {
    f.advance(2000);
    await f.client.refresh();
  }
  assert.equal(f.reads.length, 3);
  assert.equal(f.sources.length, 0);
  assert.equal(f.audio.src, src);
  assert.equal(f.audio.pauses, pauses);
  f.updateRoom({ playing: false, position: 16 });
  await f.client.refresh();
  assert.equal(f.audio.paused, true);
  assert.equal(f.sources.length, 0);
  delete bootstrap.roomEvents;
  await f.client.connect();
  assert.equal(f.sources.length, 1, 'a new bootstrap can enable streams again');
});

test('a rejected old SSE cookie does not end playback when the current cookie is valid', async t => {
  const f = await fixture(t, { currentSession: { username: 'tester' } });
  const oldAudio = f.audio.src;
  f.sources[0].send('session-error', { error: { code: 'unauthorized' } });
  await flush();
  assert.equal(f.sources[0].closed, true);
  assert.equal(f.sources.length, 2);
  assert.equal(f.client.getState().user.username, 'tester');
  assert.equal(f.client.getState().connected, true);
  assert.equal(f.audio.src, oldAudio);
  assert.equal(f.audio.paused, false);
  assert.deepEqual(f.errors, []);
});

test('a missed solo heartbeat preserves buffered local playback but cannot outlive a takeover', async t => {
  const f = await fixture(t, { solo: true });
  const read = f.holdPoll();
  const refresh = f.client.refresh();
  read.fail();
  await refresh;
  assert.equal(f.client.getState().connected, false);
  assert.equal(f.client.getState().recoveringSync, true);
  assert.equal(f.client.getState().awaitingSync, true);
  assert.equal(f.audio.paused, false);
  f.advance(400);
  f.updateRoom({ soloOutput: 'remote' });
  f.sources[0].send('room', f.snapshot());
  assert.equal(f.client.getState().soloNeedsTakeover, true);
  assert.equal(f.client.getState().awaitingSync, false);
  assert.equal(f.audio.paused, true);
  f.client._offline();
  assert.equal(f.client.getState().recoveringSync, false);
});

test('offline during a buffered seek lets the same output finish without issuing a second play', async t => {
  for (const solo of [false, true]) {
    const f = await fixture(t, { solo });
    f.audio.dispatchEvent(new Event('timeupdate'));
    const plays = f.audio.plays;
    f.audio.currentTime = 46;
    f.audio.readyState = 1;
    f.audio.seeking = true;
    f.audio.dispatchEvent(new Event('seeking'));
    f.client._offline();
    assert.equal(f.audio.paused, false);
    f.audio.dispatchEvent(new Event('waiting'));
    f.client.tick();
    assert.equal(f.audio.paused, false);
    f.audio.seeking = false;
    f.audio.readyState = 4;
    for (const name of ['seeked', 'canplay', 'playing']) f.audio.dispatchEvent(new Event(name));
    f.advance(1200);
    f.client.tick();
    assert.equal(f.audio.plays, plays);
    assert.equal(f.audio.paused, false);
    assert.equal(f.player.getStatus().state, 'playing');
    f.advance(4100);
    f.client.tick();
    assert.equal(f.audio.paused, true);
  }
});

test('a missed heartbeat during the very first buffered alignment preserves an existing play request', async t => {
  for (const settled of [false, true]) {
    const start = Promise.withResolvers();
    if (settled) start.resolve();
    const f = await fixture(t, { solo: true, firstSeek: start.promise });
    assert.equal(f.audio.seeking, true);
    assert.equal(f.player.getStatus().state, settled ? 'playing' : 'loading');
    assert.equal(f.player._renderedOutput, null);
    f.client._offline();
    assert.equal(f.audio.paused, false);
    start.resolve();
    await flush();
    assert.equal(f.audio.paused, false);
    assert.equal(f.player._renderedOutput, null);
    f.audio.seeking = false;
    for (const name of ['seeked', 'playing', 'timeupdate']) f.audio.dispatchEvent(new Event(name));
    assert.equal(f.audio.plays, 1);
    assert.equal(f.player.getStatus().state, 'playing');
    f.advance(5100);
    f.client.tick();
    assert.equal(f.audio.paused, true);
  }
});

test('a pending first play cannot override takeover or an unbuffered first alignment', async t => {
  for (const takeover of [true, false]) {
    const start = Promise.withResolvers();
    const f = await fixture(t, { solo: true, firstSeek: start.promise });
    if (takeover) {
      // A failed poll leaves the stream open for the takeover notice.
      const read = f.holdPoll();
      const refresh = f.client.refresh();
      read.fail();
      await refresh;
      assert.equal(f.audio.paused, false);
      f.updateRoom({ soloOutput: 'remote' });
      f.sources[0].send('room', f.snapshot());
      assert.equal(f.client.getState().soloNeedsTakeover, true);
    } else {
      f.audio.buffered = { length: 0 };
      f.client._offline();
    }
    start.resolve();
    await flush();
    assert.equal(f.audio.paused, true);
    assert.equal(f.audio.plays, 1);
    assert.equal(f.player._renderedOutput, null);
  }
});

test('the buffered-seek exception cannot keep an empty range or failed decoder active', async t => {
  for (const error of [null, { code: 3 }]) {
    const f = await fixture(t);
    f.audio.dispatchEvent(new Event('timeupdate'));
    f.audio.currentTime = error ? 42 : 156;
    f.audio.seeking = true;
    f.audio.error = error;
    f.client._offline();
    assert.equal(f.audio.paused, true);
    assert.equal(f.player.getStatus().state, 'disconnected');
  }
});

test('changing network replaces only the stale read and confirms a newer timeline immediately', async t => {
  for (const solo of [false, true]) {
    const f = await fixture(t, { solo });
    const held = f.holdPoll();
    const oldRead = f.client.refresh();
    const original = f.snapshot();
    f.client._offline();
    f.advance(300);
    f.updateRoom({ playing: false });
    f.client._resume({ type: 'online' });
    assert.equal(f.reads.length, 2);
    held.release(original);
    await oldRead;
    await flush();
    assert.equal(f.client.getState().connected, true);
    assert.equal(f.client.getState().playing, false);
    assert.equal(f.audio.paused, true);
    assert.deepEqual(f.errors, []);
  }
});

test('solo recovery respects the original deadline, permission revocation and a newer pause', async t => {
  for (const end of ['expire', 'revoked', 'pause']) {
    const f = await fixture(t, { solo: true });
    f.client._offline();
    f.advance(4800);
    f.client._offline();
    f.client.tick();
    assert.equal(f.audio.paused, false);
    if (end === 'expire') {
      f.advance(201);
      f.client.tick();
    } else if (end === 'revoked') {
      const held = f.holdPoll();
      const refresh = f.client.refresh();
      held.release({ error: { code: 'forbidden' } }, 403);
      await refresh;
    } else {
      f.updateRoom({ playing: false });
      await f.client.refresh();
    }
    assert.equal(f.client.getState().recoveringSync, false);
    assert.equal(f.client.getState().awaitingSync, end === 'expire');
    assert.equal(f.audio.paused, true);
  }
});

test('a stale failed poll must not undo a more recent confirmed stream snapshot', async t => {
  const f = await fixture(t);
  const pending = f.holdPoll();
  const refresh = f.client.refresh();
  f.advance(100);
  f.updateRoom({ position: 12 });
  f.sources[0].send('room', f.snapshot());
  pending.fail();
  await refresh;
  assert.equal(f.client.getState().connected, true);
  assert.equal(f.client.getState().revision, 2);
  assert.equal(f.audio.paused, false);
});

test('a local stop outlives a reconnect and cannot write stale state or resume a remote output', async t => {
  const f = await fixture(t, { solo: true });
  assert.equal(f.client.pauseDuringSync(), false);
  f.client._offline();
  assert.equal(f.client.pauseDuringSync(), true);
  assert.equal(f.client.resumeLocalSolo(), false);
  assert.equal(f.audio.paused, true);
  f.advance(400);
  await f.client.refresh();
  assert.equal(f.client.getState().localSoloPaused, true);
  assert.equal(f.client.getState().playing, true);
  assert.equal(f.audio.paused, true);
  assert.equal(f.client.resumeLocalSolo(), true);
  await flush();
  assert.equal(f.audio.paused, false);
  f.client._offline();
  assert.equal(f.client.pauseDuringSync(), true);
  f.updateRoom({ soloOutput: 'remote' });
  await f.client.refresh();
  assert.equal(f.audio.paused, true);
  assert.equal(f.client.resumeLocalSolo(), false);
  assert.equal(f.client.getState().localSoloPaused, false);
});

test('releasing a local pause after the response still holds just this solo output', async t => {
  const f = await fixture(t, { solo: true });
  f.client._offline();
  f.advance(5600);
  assert.equal(f.client.getState().recoveringSync, false);
  assert.equal(f.client.getState().awaitingSync, true);
  await f.client.refresh();
  assert.equal(f.client.pauseLocalOutput(), true);
  assert.equal(f.client.getState().localSoloPaused, true);
  assert.equal(f.client.getState().playing, true);
  assert.equal(f.audio.paused, true);
  assert.equal(f.client.pauseLocalOutput(), false);
  f.updateRoom({ soloOutput: 'remote' });
  await f.client.refresh();
  assert.equal(f.client.pauseLocalOutput(), false);
  assert.equal(f.client.resumeLocalSolo(), false);
  assert.equal(f.audio.paused, true);
});

test('a lost pause request stops this device without replaying the write after reconnect', async t => {
  const f = await fixture(t, { solo: true, missPause: true });
  await assert.rejects(f.client.togglePlay(), { code: 'NETWORK_ERROR' });
  assert.equal(f.audio.paused, true);
  f.advance(400);
  await f.client.refresh();
  assert.equal(f.client.getState().localSoloPaused, true);
  assert.equal(f.client.getState().connected, true);
  assert.equal(f.audio.paused, true);
});

test('an SSE-only failure keeps audible playback while HTTP is pending and returning a healthy snapshot', async t => {
  const f = await fixture(t);
  const pending = f.holdPoll();
  const before = { pauses: f.audio.pauses, seeks: f.audio.seeks.length, plays: f.audio.plays };
  // A small natural drift exposes forced reconnect alignment without requiring a large normal correction.
  f.audio.advance(.1);
  f.sources[0].dispatchEvent(new Event('error'));
  assert.equal(f.sources[0].closed, true);
  assert.equal(f.reads.length, 1, 'fallback immediately checks HTTP');
  assert.equal(f.client.getState().connected, true);
  f.advance(300);
  f.client.tick();
  assert.equal(f.audio.paused, false);
  assert.equal(f.audio.pauses, before.pauses);
  pending.release();
  await f.client.refresh();
  assert.equal(f.client.getState().connected, true);
  assert.equal(f.audio.pauses, before.pauses);
  assert.equal(f.audio.seeks.length, before.seeks, 'healthy fallback must not force a seek');
  assert.equal(f.audio.plays, before.plays, 'healthy fallback must not restart native playback');
  assert.equal(f.sources.length, 1, 'SSE retry waits for its backoff');

  f.sources[0].send('room', { room: { ...f.snapshot().room, revision: 99, playing: false } });
  f.sources[0].send('session-expired', {});
  f.sources[0].dispatchEvent(new Event('error'));
  assert.equal(f.client.getState().revision, 1);
  assert.equal(f.client.getState().user.username, 'tester');
  assert.equal(f.reads.length, 1, 'closed stream callbacks cannot start another poll');
  f.advance(700);
  await f.client.refresh();
  assert.equal(f.sources.length, 2);
  f.updateRoom({ playing: false });
  f.sources[1].send('room', f.snapshot());
  assert.equal(f.audio.paused, true, 'a real room pause still takes effect on the replacement stream');
});

test('a failed HTTP fallback preserves buffered media, rejects duplicate snapshots and blocks stale writes', async t => {
  const f = await fixture(t);
  const original = f.snapshot();
  const pending = f.holdPoll();
  const polling = f.client.refresh();
  f.sources[0].dispatchEvent(new Event('error'));
  assert.equal(f.reads.length, 1);
  pending.fail();
  await polling;
  assert.equal(f.client.getState().connected, false);
  assert.equal(f.client.getState().recoveringSync, true);
  assert.equal(f.audio.paused, false);
  await assert.rejects(f.client.togglePlay(), { code: 'ROOM_OFFLINE' });
  const duplicateRead = f.holdPoll();
  const duplicate = f.client.refresh();
  duplicateRead.release(original);
  await duplicate;
  assert.equal(f.client.getState().recoveringSync, true);
  assert.equal(f.client.getState().connected, false);
  assert.deepEqual(f.errors, []);
  f.advance(1200);
  await f.client.refresh();
  await flush();
  assert.equal(f.client.getState().connected, true);
  assert.equal(f.audio.paused, false);
  assert.equal(f.sources.length, 2);
});

test('a timed-out fallback stops after five seconds without fresh state', async t => {
  const f = await fixture(t, { requestTimeout: 20 });
  f.holdPoll();
  f.sources[0].dispatchEvent(new Event('error'));
  await delay(40);
  assert.equal(f.client.getState().connected, false);
  assert.equal(f.audio.paused, false);
  f.advance(4999);
  f.client.tick();
  assert.equal(f.audio.paused, false);
  f.advance(1);
  f.client.tick();
  assert.equal(f.audio.paused, true);
  assert.equal(f.player.getStatus().state, 'disconnected');
  await f.client.refresh();
  await flush();
  assert.equal(f.audio.paused, false);
  assert.equal(f.reads.length, 2);
});

test('repeated SSE transport failures retain exponential retry backoff while HTTP remains usable', async t => {
  const f = await fixture(t);
  const pauses = f.audio.pauses;
  for (const backoff of [1000, 2000, 4000]) {
    f.sources.at(-1).dispatchEvent(new Event('error'));
    await f.client.refresh();
    const count = f.sources.length;
    f.advance(backoff - 1);
    await f.client.refresh();
    assert.equal(f.sources.length, count);
    f.advance(1);
    await f.client.refresh();
    assert.equal(f.sources.length, count + 1);
    assert.equal(f.audio.paused, false);
    assert.equal(f.audio.pauses, pauses);
  }
  f.advance(1);
  f.sources.at(-1).send('room', f.snapshot());
  f.sources.at(-1).dispatchEvent(new Event('error'));
  await f.client.refresh();
  const count = f.sources.length;
  f.advance(1000);
  await f.client.refresh();
  assert.equal(f.sources.length, count + 1, 'a valid stream snapshot resets the failure backoff');
});

test('room and user pauses remain authoritative during SSE fallback', async t => {
  for (const pause of ['room', 'user']) {
    await t.test(pause, async t => {
      const f = await fixture(t);
      const pending = f.holdPoll();
      f.sources[0].dispatchEvent(new Event('error'));
      if (pause === 'user') await f.client.togglePlay();
      else f.updateRoom({ playing: false });
      pending.release();
      await f.client.refresh();
      assert.equal(f.client.getState().connected, true);
      assert.equal(f.client.getState().playing, false);
      assert.equal(f.audio.paused, true);
    });
  }
});

// Execute the app's actual expiry listener and login teardown with UI-only dependencies stubbed.
// This keeps RoomClient/AudioPlayer real without requiring a browser DOM or a production session.
async function installAppExpiryHandler(client, player) {
  const source = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const cleanup = source.slice(source.indexOf('function clearPlaylistRepair()'), source.indexOf('function openPlaylistRepair('));
  const teardown = source.slice(source.indexOf('async function returnToLogin()'), source.indexOf('async function startSession()'));
  const listener = source.split('\n').find(line => line.startsWith("window.addEventListener('tongpin:session-expired'"));
  assert.ok(cleanup && teardown && listener, 'the app expiry entry points must be available');
  const target = new EventTarget();
  const noop = () => {};
  let timerDestroyed = false;
  let discoveryCleared = false;
  let noticesStopped = false;
  const context = vm.createContext({ window: target,
    repairTask: { panel: { closest: () => null }, job: { dispose: noop } }, renderRepairProgress: noop,
    siteNotices: { stop: () => { noticesStopped = true; } },
    returningToLogin: false, cancelSearch: noop, rememberRoomInvite: noop,
    desktopWidget: { close: noop }, duoSpace: { reset: noop }, localMusic: null,
    desktopLyrics: { stop: noop }, listeningReportsPanel: { close: noop }, updateReactions: noop,
    platformAuth: null, mobileShell: null, bilibiliLibrary: null, lyricsPage: { close: noop, update: noop },
    abLoop: null, sleepTimer: { destroy: () => { timerDestroyed = true; } },
    desktopVoteProgress: { destroy: noop },
    clearSessionVolume,
    document: { body: { classList: { remove: noop } }, querySelectorAll: () => [] },
    unsubscribe: null, audio: player, clearAndroidMediaState: noop, clearWebMediaState: noop,
    store: client, state: client.getState(), androidShell: false, $: () => ({ close: noop }),
    resetDiscovery: () => { discoveryCleared = true; },
    readSession: async () => ({}), renderLogin: noop, renderBrowserConnectionError: noop });
  vm.runInContext(`${cleanup}\n${teardown}\n${listener}`, context);
  return { dispatch: event => target.dispatchEvent(event), context, timerDestroyed: () => timerDestroyed,
    discoveryCleared: () => discoveryCleared, noticesStopped: () => noticesStopped };
}

test('explicit SSE and HTTP authentication failures invoke app teardown and stop native audio', async t => {
  for (const failure of ['session-expired', 'session-error', 'HTTP 401']) {
    await t.test(failure, async t => {
      const f = await fixture(t);
      const app = await installAppExpiryHandler(f.client, f.player);
      const previousDispatch = Object.getOwnPropertyDescriptor(globalThis, 'dispatchEvent');
      Object.defineProperty(globalThis, 'dispatchEvent', { configurable: true, value: app.dispatch });
      t.after(() => {
        if (previousDispatch) Object.defineProperty(globalThis, 'dispatchEvent', previousDispatch);
        else delete globalThis.dispatchEvent;
      });
      if (failure === 'HTTP 401') {
        const pending = f.holdPoll();
        // The HTTP route can reject authentication even when the event stream only reported a transport error.
        f.sources[0].dispatchEvent(new Event('error'));
        pending.release({ error: { code: 'unauthorized' } }, 401);
        await f.client.refresh();
      } else {
        f.sources[0].send(failure, { error: { code: 'unauthorized', message: 'expired' } });
      }
      await flush();
      assert.equal(f.client.getState().user, null);
      assert.equal(f.client.getState().connected, false);
      assert.equal(f.sources[0].closed, true);
      assert.equal(app.context.repairTask, null);
      assert.equal(app.noticesStopped(), true);
      assert.equal(app.context.siteNotices, null);
      assert.equal(app.context.store, null);
      assert.equal(app.context.audio, null);
      assert.equal(app.timerDestroyed(), true);
      assert.equal(app.discoveryCleared(), true);
      assert.equal(f.audio.paused, true);
      assert.equal(f.audio.src, '');
      f.sources[0].send('room', { room: { ...f.snapshot().room, revision: 99 } });
      assert.equal(f.client.getState().revision, 1);
      assert.equal(f.audio.paused, true);
    });
  }
});
