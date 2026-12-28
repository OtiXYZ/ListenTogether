import test from 'node:test';
import assert from 'node:assert/strict';
import { ABLoop, loopTime } from '../public/ab-loop.js';

function fixture(t, { duration = 10, seek } = {}) {
  const state = { currentId: 'solo-track', current: { duration }, scopeVersion: 1, connected: true,
    playing: true, playbackScope: 'solo', soloOutput: 'local' };
  const media = Object.assign(new EventTarget(), {
    duration, currentTime: 0, readyState: 4, paused: false, seeking: false, playbackRate: 1,
  });
  const status = { currentId: state.currentId, kind: 'full', state: 'playing' };
  const player = { audio: media, sourceGeneration: 1 };
  const calls = [];
  const client = {
    getPlaybackState: () => state,
    async seek(target) {
      calls.push(target);
      if (seek) return seek(media, target);
      media.currentTime = target;
      media.ended = false;
    },
  };
  const loop = new ABLoop({ client, player });
  function update(changes = {}) {
    Object.assign(state, changes);
    loop.update(state, status);
  }
  function mark(a = 1, b = 3) {
    media.currentTime = a;
    loop.mark('a');
    media.currentTime = b;
    loop.mark('b');
  }
  update();
  t.after(() => loop.destroy());
  return { state, status, media, player, calls, loop, mark, update };
}

test('decisecond readouts, short tracks, reverse and adjacent marks', t => {
  assert.equal(loopTime(null), '未标记');
  assert.equal(loopTime(59.99), '1:00.0');
  assert.equal(loopTime(3600.2), '60:00.2');
  const tiny = fixture(t, { duration: .95 });
  tiny.mark(0, .9);
  assert.equal(tiny.loop.a, null);
  const { loop, media, mark } = fixture(t, { duration: 3.2 });
  mark(1, .5);
  assert.equal(loop.b, null);
  media.currentTime = 1.9;
  loop.mark('b');
  assert.equal(loop.active, false);
  media.paused = true;
  mark(0, 1);
  loop.adjust('b', Infinity);
  loop.adjust('a', 2);
  assert.equal(loop.a, 0);
  loop.adjust('b', 12);
  assert.equal(loop.b, 3.2);
  loop.adjust('a', 3.2);
  assert.equal(loop.a, 2.2);
  loop.adjust('b', 0);
  assert.equal(loop.b, 3.2);
  assert.equal(loop.count, 0);
});

test('media clock gates buffering, pause, speed changes and finite playback', async t => {
  const { loop, media, calls, update, mark } = fixture(t);
  loop.setLimit(3);
  media.paused = true;
  mark();
  media.paused = false;
  media.readyState = 2;
  loop.tick();
  media.readyState = 4;
  media.seeking = true;
  loop.tick();
  media.seeking = false;
  update({ pausePending: true });
  assert.deepEqual(calls, []);
  media.playbackRate = 1.75;
  update({ pausePending: false });
  await loop.pending;
  assert.equal(loop.count, 1);
  media.currentTime = 2.99;
  media.dispatchEvent(new Event('timeupdate'));
  assert.deepEqual(calls, [1]);
  media.currentTime = 3.01;
  media.dispatchEvent(new Event('timeupdate'));
  await loop.pending;
  assert.deepEqual(calls, [1, 1]);
  media.currentTime = 3;
  loop.tick();
  assert.equal(loop.active, false);
  assert.equal(loop.count, 3);
  loop.start();
  await loop.pending;
  assert.equal(loop.count, 0);
  assert.deepEqual(calls, [1, 1, 1]);
});

test('native end shares an in-flight seek, final pass releases the natural end', async t => {
  let resolve;
  const { state, loop, calls, media, mark } = fixture(t, {
    seek: (audio, target) => new Promise(done => {
      resolve = () => { audio.currentTime = target; audio.ended = false; done(); };
    }),
  });
  loop.setLimit(2);
  mark(7, 10);
  media.ended = true;
  const first = loop.handleEnd(state);
  assert.equal(first, loop.handleEnd(state));
  assert.deepEqual(calls, [7]);
  resolve();
  assert.equal(await first, true);
  media.currentTime = 10;
  media.ended = true;
  assert.equal(loop.handleEnd(state), false);
  assert.equal(loop.active, false);
  assert.deepEqual(calls, [7]);
});

test('manual scrubbing inside preserves selection and outside wins over the loop', async t => {
  const { loop, media, calls, mark } = fixture(t);
  media.paused = true;
  mark();
  await loop.manualSeek(2);
  assert.equal(loop.active, true);
  await loop.manualSeek(3);
  assert.equal(loop.a, null);
  media.paused = false;
  media.dispatchEvent(new Event('timeupdate'));
  assert.deepEqual(calls, [2, 3]);
});

test('room, ownership, session, track, source and sleep changes release listeners and timers', t => {
  for (const change of [{ playbackScope: 'room' }, { soloOutput: 'remote' }, { scopeChanging: true },
    { connected: false }, { currentId: 'second' }, { scopeVersion: 2 }, { sleepAfterTrack: true },
    { soloFinishedNaturally: true }, { transition: {} }, { sourceChanged: true }, { preview: true }, { replaced: true }]) {
    const { loop, media, player, status, mark, update, calls } = fixture(t);
    media.paused = true;
    mark();
    if (change.sourceChanged) player.sourceGeneration++;
    if (change.preview) status.kind = 'preview';
    if (change.replaced) player.audio = new EventTarget();
    update(change);
    assert.equal(loop.a, null);
    media.paused = false;
    media.dispatchEvent(new Event('playing'));
    assert.deepEqual(calls, []);
  }
});

test('pending seek is single-flight, and clear or track switch invalidates its late result', async t => {
  let reject;
  const { loop, media, mark, update, calls } = fixture(t, { seek: () => new Promise((_, fail) => { reject = fail; }) });
  mark();
  for (let i = 0; i < 10; i++) {
    loop.mark('b');
    loop.tick();
    loop.start();
  }
  assert.deepEqual(calls, [1]);
  const pending = loop.pending;
  update({ currentId: 'other' });
  reject(Error('stale'));
  await pending;
  assert.equal(loop.a, null);
  assert.equal(loop.pending, null);
  media.dispatchEvent(new Event('timeupdate'));
  assert.deepEqual(calls, [1]);
});

test('failed or unlanded seek exits once and restores ordinary end handling', async t => {
  for (const seek of [async () => {}, async () => { throw Error('offline'); }]) {
    const { loop, media, calls, mark, state } = fixture(t, { seek });
    mark();
    assert.equal(await loop.pending, false);
    media.ended = true;
    assert.equal(loop.handleEnd(state), false);
    assert.equal(loop.active, false);
    assert.deepEqual(calls, [1]);
  }
});

test('destruction cancels the wakeup and removes the media listener', t => {
  const { loop, media, calls, mark } = fixture(t);
  media.paused = true;
  mark();
  media.currentTime = 1;
  media.paused = false;
  loop.tick();
  assert.ok(loop.timer);
  loop.destroy();
  media.currentTime = 3;
  media.dispatchEvent(new Event('timeupdate'));
  assert.deepEqual(calls, []);
})

test('drag covering native end gives a manual seek priority and cancel rechecks the boundary', async t => {
  for (const intent of ['inside', 'outside', 'cancel']) {
    const { state, media, loop, calls, mark } = fixture(t);
    media.paused = true;
    mark(7, 10);
    loop.beginDrag();
    loop.beginDrag();
    media.paused = false;
    media.readyState = 2;
    media.dispatchEvent(new Event('waiting'));
    media.ended = true;
    const decision = loop.handleEnd(state);
    assert.equal(loop.handleEnd(state), decision);
    assert.deepEqual(calls, []);
    if (intent === 'cancel') loop.cancelDrag();
    else await loop.manualSeek(intent === 'inside' ? 8 : 2);
    assert.equal(await decision, true);
    assert.deepEqual(calls, [intent === 'inside' ? 8 : intent === 'outside' ? 2 : 7]);
    assert.equal(loop.active, intent !== 'outside');
    assert.equal(loop.drag, null);
  }
});

test('near-tail buffered events, duplicate ends and seek completion cause just one rewind', async t => {
  let land;
  const { loop, state, media, mark, calls } = fixture(t, {
    seek: (audio, target) => new Promise(done => {
      land = () => { audio.currentTime = target; audio.ended = false; done(); };
    }),
  });
  media.paused = true;
  mark(8, 9.9);
  media.paused = false;
  media.readyState = 2;
  media.currentTime = 10;
  loop.tick();
  assert.deepEqual(calls, []);
  media.ended = true;
  const jump = loop.handleEnd(state);
  media.seeking = true;
  media.dispatchEvent(new Event('waiting'));
  media.dispatchEvent(new Event('timeupdate'));
  assert.equal(loop.handleEnd(state), jump);
  land();
  assert.equal(await jump, true);
  media.seeking = false;
  media.readyState = 4;
  media.dispatchEvent(new Event('seeked'));
  assert.deepEqual(calls, [8]);
  assert.equal(loop.count, 1);
  loop.stop();
  assert.equal(loop.active, false);
  assert.equal(loop.a, 8);
});
