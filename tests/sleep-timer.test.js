import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SleepTimer } from '../public/sleep-timer.js';

const INITIAL = {
  playbackScope: 'solo', scopeVersion: 1, scopeChanging: false, user: { username: 'alice' },
  connected: true, playing: true, currentId: 'netease:101', current: { duration: 180 }, playbackVersion: 5,
  sleepAfterTrack: false,
};
const flush = () => new Promise(resolve => setImmediate(resolve));

function fixture(options = {}) {
  let state = { ...INITIAL, ...options.initial };
  let time = 1;
  let nextId = 0;
  const timers = new Map();
  const pauses = [];
  const arms = [];
  const changes = [];
  const errors = [];
  const eventTarget = new EventTarget();
  const visibilityTarget = new EventTarget();
  const timer = new SleepTimer({
    getState: () => state,
    pause: async intent => {
      pauses.push(intent);
      if (options.pause) await options.pause(intent);
      state = { ...state, playing: false, transition: null };
    },
    armEnd: async (enabled, intent) => {
      arms.push({ enabled, intent });
      if (options.armEnd) await options.armEnd(enabled, intent);
      state = { ...state, sleepAfterTrack: enabled };
    },
    onChange: value => changes.push(value),
    onError: error => errors.push(error),
    now: () => time,
    schedule: (callback, delay) => {
      timers.set(++nextId, { at: time + delay, callback });
      return nextId;
    },
    cancel: id => timers.delete(id),
    eventTarget, visibilityTarget,
  });
  return {
    timer, timers, pauses, arms, changes, errors, eventTarget, visibilityTarget,
    setTime: value => { time = value; },
    fireCallbacks() {
      for (const [id, { at, callback }] of [...timers]) {
        if (at <= time) { timers.delete(id); callback(); }
      }
    },
    update(next) {
      state = { ...state, ...next };
      timer.update(state);
    },
  };
}

test('a sleep deadline uses wall time when a hidden page resumes and pauses with the latest solo intent', async () => {
  const f = fixture();
  assert.equal((await f.timer.set(15)).remainingMs, 900_000);
  f.update({ currentId: 'qq:changed', playbackVersion: 6 });
  f.setTime(901_002);
  f.visibilityTarget.dispatchEvent(new Event('visibilitychange'));
  await flush();
  assert.deepEqual(f.pauses, [{ username: 'alice', scopeVersion: 1, currentId: 'qq:changed', playbackVersion: 6 }]);
  assert.equal(f.timer.getState().mode, 'off');
  f.fireCallbacks();
  f.eventTarget.dispatchEvent(new Event('online'));
  assert.equal(f.pauses.length, 1);
  assert.equal(f.timers.size, 0);
});

test('an expired timer waits for connectivity and never pauses during a room switch', async () => {
  const f = fixture();
  await f.timer.set(30);
  f.update({ connected: false });
  f.setTime(1_800_001);
  f.fireCallbacks();
  assert.equal(f.timer.getState().waitingForConnection, true);
  assert.equal(f.pauses.length, 0);
  assert.equal(f.timers.size, 1);
  assert.equal([...f.timers.values()][0].at, 1_801_001);
  f.update({ connected: true });
  await flush();
  assert.equal(f.pauses.length, 1);
  assert.equal(f.timer.getState().mode, 'off');

  await f.timer.set(15);
  f.update({ scopeChanging: true, scopeVersion: 2 });
  f.setTime(2_701_002);
  f.update({ scopeChanging: false, playbackScope: 'room', connected: true, playing: true });
  f.eventTarget.dispatchEvent(new Event('pageshow'));
  assert.equal(f.pauses.length, 1);
  assert.equal(f.timer.getState().mode, 'off');
  assert.equal(f.timers.size, 0);
  await assert.rejects(f.timer.set(60), /独听/);
});

test('a stale pause retries against the newer solo track, once per retry interval', async () => {
  let tries = 0;
  const f = fixture({ pause: async () => {
    if (++tries === 1) throw Object.assign(new Error('changed'), { code: 'stale-playback' });
  } });
  await f.timer.set(45);
  f.setTime(2_700_001);
  f.fireCallbacks();
  await flush();
  f.update({ currentId: 'qq:new', playbackVersion: 12 });
  assert.equal(f.pauses.length, 1);
  f.setTime(2_701_002);
  f.fireCallbacks();
  await flush();
  assert.equal(f.pauses.length, 2);
  assert.equal(f.pauses[1].currentId, 'qq:new');
  assert.equal(f.pauses[1].playbackVersion, 12);
  assert.deepEqual(f.errors, []);
  assert.equal(f.timer.getState().mode, 'off');
});

test('track stopping follows confirmation and clearing in the solo server snapshot', async () => {
  const f = fixture();
  assert.equal((await f.timer.set('track')).trackId, INITIAL.currentId);
  assert.deepEqual(f.arms, [{
    enabled: true,
    intent: { username: 'alice', scopeVersion: 1, currentId: INITIAL.currentId, playbackVersion: 5 },
  }]);
  f.update({ playbackVersion: 6 });
  assert.equal(f.timer.getState().mode, 'track');
  f.update({ sleepAfterTrack: false, playing: false, playbackVersion: 7 });
  assert.equal(f.timer.getState().mode, 'off');
  assert.equal(f.pauses.length, 0);

  await f.timer.set('track');
  assert.equal((await f.timer.set(15)).mode, 'minutes');
  assert.deepEqual(f.arms.slice(1).map(arm => arm.enabled), [true, false]);
  assert.equal((await f.timer.set(null)).mode, 'off');
  assert.equal(f.timers.size, 0);
});

test('reload restores an active server-side track timer, which the same session can cancel', async () => {
  const f = fixture({ initial: { sleepAfterTrack: true } });
  assert.equal(f.timer.getState().mode, 'track');
  assert.equal((await f.timer.set(null)).mode, 'off');
  assert.deepEqual(f.arms.map(arm => arm.enabled), [false]);

  f.update({ sleepAfterTrack: true });
  assert.equal(f.timer.getState().mode, 'track');
  f.update({ playbackScope: 'room', scopeChanging: false, scopeVersion: 2 });
  assert.equal(f.timer.getState().mode, 'off');
  f.timer.destroy();
  f.update({ playbackScope: 'solo', scopeVersion: 3 });
  assert.equal(f.timer.getState().mode, 'off');
});

test('a late timer arm cannot survive a logout, account change or re-created playback scope', async () => {
  let finishArm;
  const held = new Promise(resolve => { finishArm = resolve; });
  const f = fixture({ armEnd: () => held });
  const arming = f.timer.set('track');
  assert.equal(f.timer.getState().pending, true);
  f.update({ user: { username: 'bob' }, scopeVersion: 2 });
  finishArm();
  assert.equal((await arming).mode, 'off');
  assert.equal(f.timer.getState().pending, false);
  await f.timer.set(15);
  f.timer.destroy();
  f.setTime(1_000_000);
  f.eventTarget.dispatchEvent(new Event('focus'));
  assert.deepEqual(f.pauses, []);
  assert.equal(f.timers.size, 0);
});
