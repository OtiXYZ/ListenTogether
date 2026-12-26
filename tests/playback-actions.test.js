import test from 'node:test';
import assert from 'node:assert/strict';
import { playbackControl, playbackNotice, protectPlaybackToggle, roomPreparationLabel, toggleRoomPlayback } from '../public/playback-actions.js';

test('renderer recovery explains the local output failure without claiming the song is unavailable', () => {
  const state = { playing: true, playbackScope: 'room', currentId: 'a' };
  const status = { currentId: 'a', state: 'recovering-source', code: 'MEDIA_OUTPUT_FAILED' };
  assert.equal(playbackControl(state, status).label, '仅暂停本机');
  assert.equal(playbackNotice(state, status, true), '恢复本机输出');
  assert.match(playbackNotice(state, status), /本机.*输出.*暂停/);
  assert.match(playbackNotice({ ...state, playbackScope: 'solo' }, status), /本机.*输出/);
  assert.equal(playbackNotice({ ...state, currentId: 'b' }, status), '');
});

test('interrupted device output offers a local retry, never a room pause', () => {
  const state = { playing: true, playbackScope: 'room', currentId: 'a' };
  const status = { currentId: 'a', state: 'blocked', code: 'OUTPUT_INTERRUPTED' };
  assert.equal(playbackControl(state, status).label, '开始本机收听');
  assert.equal(playbackNotice(state, status, true), '本机中断 · 点播放');
  assert.match(playbackNotice(state, status), /反复中断/);
  assert.equal(playbackNotice({ ...state, currentId: 'b' }, status), '');
});

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};

function fixture(changes = {}, status = {}) {
  const state = { user: { username: '验收甲' }, currentId: 'netease:1', playbackVersion: 4, revision: 10, playing: false, connected: true, ...changes };
  const calls = [];
  let unlock = () => true;
  const client = {
    getState: () => structuredClone(state),
    togglePlay: async () => { calls.push(state.playing ? 'pause' : 'play'); return { ok: true }; },
  };
  const player = {
    getStatus: () => ({ state: 'paused', currentId: state.currentId, ...status }),
    unlock: () => { calls.push('unlock'); return unlock(); },
  };
  return { state, calls, client, player, setUnlock: operation => { unlock = operation; } };
}

test('the listener can cancel automatic resumption after sync grace only for a known output', () => {
  for (const playbackScope of ['solo', 'room']) {
    const { state, player } = fixture({ playbackScope, playing: true, connected: false, awaitingSync: true }, { state: 'disconnected' });
    const status = player.getStatus();
    assert.deepEqual(playbackControl(state, status), { label: '取消自动接续', showPause: true, disabled: false });
    assert.match(playbackNotice(state, status), /自动接续/);
    for (const changes of [{ awaitingSync: false }, { scopeChanging: true }, { soloNeedsTakeover: true }, { playing: false },
      { localRoomPaused: true }, { localSoloPaused: true }, { currentId: 'netease:2' }]) {
      const blocked = { ...state, ...changes };
      assert.equal(playbackControl(blocked, status).disabled, true);
      assert.doesNotMatch(playbackNotice(blocked, status), /自动接续/);
    }
  }
});

test('a local press cannot become a shared command on reconnect or act on a replacement output', () => {
  for (const mode of ['pointer', 'keyboard', 'version', 'song', 'client', 'room', 'takeover', 'cancel', 'ordinary']) {
    const f = fixture({ playbackScope: 'room', playing: true, connected: false, recoveringSync: true, scopeVersion: 2 },
      { state: 'playing' });
    const state = f.state;
    const button = new EventTarget();
    let client = { pauseLocalOutput: () => f.calls.push('local') };
    const fire = (type, changes) => {
      const event = Object.assign(new Event(type), changes);
      let consumed = false;
      event.stopPropagation = () => { consumed = true; };
      button.dispatchEvent(event);
      return consumed;
    };
    protectPlaybackToggle(button, () => ({ client, state, status: f.player.getStatus() }));
    if (mode === 'ordinary') state.connected = true;
    if (mode === 'keyboard') fire('keydown', { key: ' ' });
    else fire('pointerdown', { button: 0 });
    state.connected = true;
    state.recoveringSync = false;
    if (mode === 'version') ++state.playbackVersion;
    if (mode === 'song') state.currentId = 'netease:2';
    if (mode === 'client') client = { ...client };
    if (mode === 'room') ++state.scopeVersion;
    if (mode === 'takeover') state.soloNeedsTakeover = true;
    if (mode === 'cancel') fire('pointercancel');
    assert.equal(fire('click', { detail: mode === 'keyboard' ? 0 : 1 }), !['cancel', 'ordinary'].includes(mode), mode);
    assert.deepEqual(f.calls, ['pointer', 'keyboard'].includes(mode) ? ['local'] : [], mode);
    assert.equal(fire('click', { detail: 1 }), false, 'one activation only');
  }
});

test('a simultaneous peer toggle cannot reverse a pause or start a second playback', () => {
  for (const playing of [true, false]) for (const key of [false, true]) {
    const state = { currentId: 'n', playing, playbackScope: 'room', scopeVersion: 1 };
    const client = {};
    const button = new EventTarget();
    const status = { currentId: 'n', state: playing ? 'playing' : 'paused' };
    protectPlaybackToggle(button, () => ({ client, state, status }));
    const down = () => button.dispatchEvent(key
      ? Object.assign(new Event('keydown'), { key: ' ' })
      : Object.assign(new Event('pointerdown'), { button: 0, isPrimary: true }));
    const click = () => {
      const event = Object.assign(new Event('click'), { detail: key ? 0 : 1 });
      let ignored = false;
      event.stopPropagation = () => { ignored = true; };
      button.dispatchEvent(event);
      return ignored;
    };
    down();
    state.playing = !playing;
    status.state = state.playing ? 'playing' : 'paused';
    assert.ok(click());
    down();
    assert.equal(click(), false);
  }
});

test('losing the room during a shared pause press only silences this device', () => {
  const f = fixture({ playing: true, playbackScope: 'room', connected: true }, { state: 'playing' });
  const client = { pauseLocalOutput: () => f.calls.push('local') };
  const button = new EventTarget();
  protectPlaybackToggle(button, () => ({ client, state: f.state, status: f.player.getStatus() }));
  button.dispatchEvent(Object.assign(new Event('pointerdown'), { button: 0 }));
  Object.assign(f.state, { connected: false, recoveringSync: true });
  let consumed = false;
  button.dispatchEvent(Object.assign(new Event('click'), { detail: 1, stopPropagation() { consumed = true; } }));
  assert.ok(consumed);
  assert.deepEqual(f.calls, ['local']);
});

test('a failed native start leaves the shared room paused', async () => {
  const f = fixture();
  f.setUnlock(() => false);
  const result = await toggleRoomPlayback(f.client, f.player);
  assert.equal(result.ready, false);
  assert.equal(result.reason, 'source-not-ready');
  assert.deepEqual(f.calls, ['unlock']);
  assert.equal(f.state.playing, false);
});

test('a rejected native start does not send a room action', async () => {
  const f = fixture();
  f.setUnlock(() => Promise.reject(new Error('decoder failed')));
  await assert.rejects(toggleRoomPlayback(f.client, f.player), /decoder failed/);
  assert.deepEqual(f.calls, ['unlock']);
});

test('gesture starts audio immediately but the shared clock waits for successful playback', async () => {
  const f = fixture();
  const start = deferred();
  f.setUnlock(() => start.promise);
  const pending = toggleRoomPlayback(f.client, f.player);
  assert.deepEqual(f.calls, ['unlock'], 'unlock is called during the original gesture');
  start.resolve(true);
  const result = await pending;
  assert.equal(result.action, 'play');
  assert.deepEqual(f.calls, ['unlock', 'play']);
});

test('cancel a pending decoder retry without sending a playback command to peers', async () => {
  for (const state of ['ready', 'loading', 'recovering-source']) {
    const f = fixture({ playbackScope: 'room' });
    const pending = deferred();
    f.setUnlock(() => pending.promise);
    const first = toggleRoomPlayback(f.client, f.player);
    const status = { state, currentId: f.state.currentId, pendingStart: true };
    f.player.getStatus = () => status;
    f.player.cancelRoomStart = () => { pending.resolve(false); return true; };
    assert.deepEqual(playbackControl(f.state, status), { label: '取消播放', showPause: true, disabled: false });
    assert.equal((await toggleRoomPlayback(f.client, f.player, { fromControl: true })).action, 'cancel-start');
    assert.equal((await first).reason, 'superseded');
    assert.deepEqual(f.calls, ['unlock']);
  }
});

test('a healthy playing room can still be paused without another audio start', async () => {
  const f = fixture({ playing: true }, { state: 'playing' });
  const result = await toggleRoomPlayback(f.client, f.player);
  assert.equal(result.action, 'pause');
  assert.deepEqual(f.calls, ['pause']);
});

test('both players stop only the waiting output, and a paused listener must follow before sharing playback', async () => {
  for (const state of ['loading', 'recovering-source']) {
    const f = fixture({ playbackScope: 'room', playing: true }, { state, kind: 'full' });
    const status = f.player.getStatus();
    f.client.pauseLocalRoom = () => { f.calls.push('local'); f.state.localRoomPaused = true; return true; };
    assert.deepEqual(playbackControl(f.state, status), { label: '仅暂停本机', showPause: true, disabled: false });
    assert.deepEqual(playbackControl({ track: { id: f.state.currentId }, solo: false, playing: true }, status),
      playbackControl(f.state, status));
    assert.match(playbackNotice(f.state, status), /只影响这台设备/);
    assert.equal((await toggleRoomPlayback(f.client, f.player)).action, 'local-pause');
    assert.equal(playbackControl(f.state, status).label, '跟回房间');
    assert.equal((await toggleRoomPlayback(f.client, f.player)).reason, 'locally-paused');
    assert.deepEqual(f.calls, ['local']);
  }
});

test('solo recovery distinguishes retry, reconnect, and manual pause without room wording', async () => {
  const f = fixture({ playbackScope: 'solo', playing: true }, { state: 'recovering-source', retryPending: true });
  const status = f.player.getStatus();
  assert.match(playbackNotice(f.state, status), /即将自动重试/);
  assert.equal(playbackControl(f.state, status).label, '暂停');
  assert.equal((await toggleRoomPlayback(f.client, f.player)).action, 'pause');
  assert.deepEqual(f.calls, ['pause']);
  f.state.connected = false;
  assert.equal(playbackControl(f.state, status).disabled, true);
  assert.doesNotMatch(playbackNotice(f.state, status), /房间/);
});

test('playback controls leave preparation and scheduled start on the shared timeline', async () => {
  for (const [changes, label] of [
    [{ transition: { ready: 2, total: 3 } }, '正在准备下一首 · 已就绪 2/3'],
    [{ playing: true, startInMs: 400 }, '即将同步播放'],
  ]) {
    const f = fixture(changes);
    assert.equal(roomPreparationLabel(f.state), label);
    assert.equal((await toggleRoomPlayback(f.client, f.player)).reason, 'room-preparing');
    assert.deepEqual(f.calls, []);
  }
  assert.equal(roomPreparationLabel({ connected: false, startInMs: 400 }), '');
  assert.equal(roomPreparationLabel({ connected: true, startInMs: 0 }), '');
});

test('a failed or browser-blocked device retries locally without pausing other listeners', async () => {
  for (const state of ['error', 'blocked']) {
    const f = fixture({ playing: true }, { state });
    f.setUnlock(() => false);
    const result = await toggleRoomPlayback(f.client, f.player);
    assert.equal(result.action, 'local-retry');
    assert.equal(result.ready, false);
    assert.deepEqual(f.calls, ['unlock']);
    assert.equal(f.state.playing, true);
  }
});

test('a delayed successful unlock cannot restart a changed track, seek, session, space or disconnected room', async () => {
  for (const change of [
    state => { state.currentId = 'qq:2'; },
    state => { state.playbackVersion++; },
    state => { state.scopeVersion = 2; },
    state => { state.user = { username: '验收乙' }; },
    state => { state.connected = false; },
    state => { state.playing = true; },
  ]) {
    const f = fixture();
    const start = deferred();
    f.setUnlock(() => start.promise);
    const pending = toggleRoomPlayback(f.client, f.player);
    change(f.state);
    start.resolve(true);
    const result = await pending;
    assert.equal(result.reason, 'stale');
    assert.deepEqual(f.calls, ['unlock']);
  }
});

test('new playback intent supersedes an older pending unlock and sends only one shared action', async () => {
  const f = fixture();
  const first = deferred();
  const second = deferred();
  const pendingStarts = [first, second];
  f.setUnlock(() => pendingStarts.shift().promise);
  const old = toggleRoomPlayback(f.client, f.player);
  const latest = toggleRoomPlayback(f.client, f.player);
  first.resolve(true);
  assert.equal((await old).reason, 'superseded');
  assert.deepEqual(f.calls, ['unlock', 'unlock']);
  second.resolve(true);
  assert.equal((await latest).action, 'play');
  assert.deepEqual(f.calls, ['unlock', 'unlock', 'play']);
});

test('queue-only updates do not discard a valid native start', async () => {
  const f = fixture();
  const start = deferred();
  f.setUnlock(() => start.promise);
  const pending = toggleRoomPlayback(f.client, f.player);
  f.state.revision++;
  start.resolve(true);
  assert.equal((await pending).action, 'play');
  assert.deepEqual(f.calls, ['unlock', 'play']);
});

test('resuming the same decoder explains how to cancel locally in both players', async () => {
  const f = fixture({ playbackScope: 'room', playing: true }, { state: 'loading', kind: 'full', resumingRoom: true });
  const status = f.player.getStatus();
  assert.equal(playbackNotice(f.state, status, true), '正在跟回房间');
  assert.equal(playbackNotice(f.state, status), '正在跟回房间，点暂停只影响这台设备');
  assert.equal(playbackControl(f.state, status).label, '仅暂停本机');
  assert.doesNotMatch(playbackNotice({ ...f.state, playbackScope: 'solo' }, status), /房间/);
  f.client.pauseLocalRoom = () => { f.calls.push('local'); return true; };
  assert.equal((await toggleRoomPlayback(f.client, f.player)).action, 'local-pause');
  assert.deepEqual(f.calls, ['local']);
});

test('stationary audio offers a local pause on both players without changing room playback', async () => {
  const state = { connected: true, playing: true, currentId: 'a', playbackScope: 'room', user: { username: 'A' } };
  const status = { currentId: 'a', state: 'loading', kind: 'full', code: 'CLOCK_STOPPED' };
  assert.equal(playbackControl(state, status).label, '仅暂停本机');
  assert.equal(playbackNotice(state, status, true), '本机播放停滞');
  assert.match(playbackNotice(state, status), /停滞.*暂停.*这台/);
  assert.match(playbackNotice({ ...state, playbackScope: 'solo' }, status), /停滞.*检查/);
  assert.equal(playbackNotice({ ...state, currentId: 'b' }, status), '');
  const commands = [];
  const client = {
    getState: () => state, pauseLocalRoom: () => { commands.push('local'); return true; },
    togglePlay: () => commands.push('shared'),
  };
  const player = { getStatus: () => status };
  await toggleRoomPlayback(client, player);
  status.state = 'playing';
  delete status.code;
  await toggleRoomPlayback(client, player);
  assert.deepEqual(commands, ['local', 'shared']);
});

test('remote playback never enables the local play button', () => {
  const remote = { connected: true, soloNeedsTakeover: true, playing: true };
  for (const soloFinishedNaturally of [false, true]) {
    assert.deepEqual(playbackControl({ ...remote, soloFinishedNaturally }), { label: '播放', disabled: true, showPause: false });
  }
});

test('a pending source retry has one local cancel action even after the sync grace ends', () => {
  const state = { playbackScope: 'room', playing: true, currentId: 'a', connected: false, awaitingSync: true };
  const status = { state: 'error', code: 'SOURCE_RECOVERY_TIMEOUT', currentId: 'a', pendingSourceResume: true };
  for (const recoveringSync of [true, false]) {
    const offline = { ...state, recoveringSync };
    assert.deepEqual(playbackControl(offline, status), { label: '取消自动接续', showPause: true, disabled: false });
    assert.match(playbackNotice(offline, status), /点暂停取消/);
    assert.equal(playbackNotice(offline, status, true), '待自动接续');
  }
  for (const canceled of [{ awaitingSync: false }, { localRoomPaused: true }, { currentId: 'b' }, { playing: false }]) {
    assert.equal(playbackControl({ ...state, ...canceled }, status).disabled, true);
  }
  assert.equal(playbackControl(state, { ...status, pendingSourceResume: false }).disabled, true);
  assert.equal(playbackControl({ ...state, connected: true, awaitingSync: false }, status).label, '重试播放');
});
