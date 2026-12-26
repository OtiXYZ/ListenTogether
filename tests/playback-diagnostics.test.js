import test from 'node:test';
import assert from 'node:assert/strict';
import { PlaybackDiagnostics, DIAGNOSTICS_INTERVAL } from '../public/playback-diagnostics.js';
import { RoomClient } from '../public/room-client.js';
import { AudioPlayer } from '../public/audio-player.js';

function fixture(options = {}) {
  let now = 0;
  let ids = 0;
  const calls = [];
  const visibilityTarget = new EventTarget();
  const reporter = new PlaybackDiagnostics({
    enabled: true, consent: () => true, clock: () => 1_000_000 + now,
    monotonicClock: () => now, visibilityTarget, eventTarget: null,
    randomUUID: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
    fetchImpl: async (path, init) => { calls.push({ path, init, body: JSON.parse(init.body) }); return { ok: true }; },
    ...options,
  });
  return { reporter, calls, visibilityTarget, advance: ms => { now += ms; } };
}

test('each session waits its own full fifteen minutes, including visibility restoration', async () => {
  const first = fixture();
  const second = fixture();
  first.reporter.start();
  second.reporter.start();
  try {
    first.advance(DIAGNOSTICS_INTERVAL - 1);
    first.visibilityTarget.dispatchEvent(new Event('visibilitychange'));
    await first.reporter.flush();
    assert.equal(first.calls.length, 0);
    first.advance(1);
    await first.reporter.flush();
    await first.reporter.flush();
    await second.reporter.flush();
    assert.equal(first.calls.length, 1);
    assert.equal(second.calls.length, 0);
    assert.equal(first.calls[0].path, '/api/diagnostics');
    assert.equal(first.calls[0].init.credentials, 'same-origin');
    assert.equal(first.calls[0].body.events[0].type, 'session-start');
  } finally { first.reporter.stop(); second.reporter.stop(); }
});

test('diagnostics invoke browser fetch without the reporter as its receiver', async () => {
  let requests = 0;
  const f = fixture({
    fetchImpl: function () {
      if (this !== undefined && this !== globalThis) throw new TypeError('Illegal invocation');
      requests++;
      return Promise.resolve({ ok: true });
    },
  });
  f.reporter.start();
  try {
    f.advance(DIAGNOSTICS_INTERVAL);
    assert.equal(await f.reporter.flush(), true);
    assert.equal(requests, 1);
    assert.equal(f.reporter._batch, null);
  } finally { f.reporter.stop(); }
});

test('only whitelisted finite fields leave memory and batches remain bounded', async () => {
  const f = fixture();
  f.reporter.start();
  try {
    f.reporter.record('media-error', { code: 'MEDIA_BAD', currentTime: 12, drift: Infinity, sourceHost: 'cdn.example', message: 'secret', url: 'https://secret', token: 'secret', trackId: 'netease:42' });
    f.reporter.record('unknown-event', { code: 'ignored' });
    for (let index = 0; index < 1000; index++) f.reporter.record('room-state', { revision: index });
    assert.equal(f.reporter._queue.length, 256);
    f.advance(DIAGNOSTICS_INTERVAL);
    await f.reporter.flush();
    const body = f.calls[0].body;
    assert.ok(body.events.length <= 64);
    assert.ok(new TextEncoder().encode(f.calls[0].init.body).byteLength <= 32_768);
    assert.deepEqual(body.events.find(event => event.type === 'media-error').data, { code: 'MEDIA_BAD', currentTime: 12, sourceHost: 'cdn.example', trackId: 'netease:42' });
    assert.ok(body.events.at(-1).data.revision > 950);
  } finally { f.reporter.stop(); }
});

test('failed batches retry with identical IDs and content on the next interval only', async () => {
  const calls = [];
  const f = fixture({ fetchImpl: async (_, init) => { calls.push(init.body); return { ok: calls.length > 1 }; } });
  f.reporter.start();
  try {
    f.advance(DIAGNOSTICS_INTERVAL);
    assert.equal(await f.reporter.flush(), false);
    f.reporter.record('media-waiting', { currentTime: 42 });
    await f.reporter.flush();
    assert.equal(calls.length, 1);
    f.advance(DIAGNOSTICS_INTERVAL);
    assert.equal(await f.reporter.flush(), true);
    assert.equal(calls[0], calls[1]);
    f.advance(DIAGNOSTICS_INTERVAL);
    await f.reporter.flush();
    assert.equal(JSON.parse(calls[2]).events[0].type, 'media-waiting');
    assert.notEqual(JSON.parse(calls[0]).batchId, JSON.parse(calls[2]).batchId);
  } finally { f.reporter.stop(); }
});

test('uploads are single flight and stopping aborts and discards a previous user batch', async () => {
  let complete;
  let init;
  const f = fixture({ fetchImpl: async (_, options) => { init = options; return new Promise(resolve => { complete = resolve; }); } });
  f.reporter.start();
  f.advance(DIAGNOSTICS_INTERVAL);
  const pending = f.reporter.flush();
  await Promise.resolve();
  assert.equal(f.reporter.flush(), pending);
  f.reporter.stop();
  assert.equal(init.signal.aborted, true);
  assert.deepEqual(f.reporter._queue, []);
  f.reporter.start();
  const newClientId = f.reporter._clientId;
  complete({ ok: true });
  await pending;
  assert.equal(f.reporter._clientId, newClientId);
  assert.equal(f.reporter._queue[0].type, 'session-start');
  assert.equal(f.reporter._batch, null);
  f.reporter.stop();
});

test('consent withdrawal clears pending diagnostics and node defaults never start networking', async () => {
  let accepted = false;
  const f = fixture({ consent: () => accepted });
  f.reporter.start();
  assert.equal(f.reporter._active, false);
  accepted = true;
  f.reporter.start();
  accepted = false;
  f.advance(DIAGNOSTICS_INTERVAL);
  await f.reporter.flush();
  assert.equal(f.calls.length, 0);
  assert.equal(f.reporter._active, false);
  assert.deepEqual(f.reporter._queue, []);
  const nodeReporter = new PlaybackDiagnostics({ consent: () => true, fetchImpl: () => assert.fail('unexpected network') });
  nodeReporter.start();
  assert.equal(nodeReporter._active, false);
});

test('request timeout releases an upload for the next periodic retry without room errors', async () => {
  let signal;
  const f = fixture({ requestTimeout: 5, fetchImpl: (_, init) => { signal = init.signal; return new Promise(() => {}); } });
  const keepAlive = setTimeout(() => {}, 50);
  f.reporter.start();
  try {
    f.advance(DIAGNOSTICS_INTERVAL);
    assert.equal(await f.reporter.flush(), false);
    assert.equal(signal.aborted, true);
    assert.equal(f.reporter._inflight, null);
    assert.ok(f.reporter._batch);
  } finally { clearTimeout(keepAlive); f.reporter.stop(); }
});

test('stopping settles an upload even when the transport ignores abort', async () => {
  const f = fixture({ fetchImpl: () => new Promise(() => {}) });
  f.reporter.start();
  f.advance(DIAGNOSTICS_INTERVAL);
  const upload = f.reporter.flush();
  await Promise.resolve();
  f.reporter.stop();
  assert.equal(await upload, false);
});

test('manual feedback carries the original failure after a periodic upload and track change', async () => {
  const calls = [];
  const f = fixture({ fetchImpl: async (path, init) => {
    calls.push({ path, body: JSON.parse(init.body), credentials: init.credentials });
    return Response.json({ accepted: true, retryAfter: 120 });
  } });
  f.reporter.start();
  try {
    f.advance(DIAGNOSTICS_INTERVAL - 1);
    f.reporter.record('source-load', { trackId: 'qq:42', sourceHost: 'cdn.example', url: 'https://cdn.example/audio?token=secret' });
    f.reporter.record('media-error', {
      trackId: 'qq:42', code: 'AUDIO_UNAVAILABLE', status: 422, currentTime: 0,
      resolveStage: 'audio-url', platformLogin: 'attached', requestedQuality: 'auto', message: 'secret',
    });
    f.advance(1);
    await f.reporter.flush();
    assert.equal(calls.length, 1);
    for (let index = 0; index < 80; index++) f.reporter.record('room-state', { trackId: 'netease:12', revision: index });
    const pending = f.reporter.submitFeedback({ surface: 'ignored', trackId: 'netease:12', cookie: 'secret' });
    assert.equal(f.reporter.submitFeedback(), pending);
    assert.deepEqual(await pending, { accepted: true, retryAfter: 120 });
    const request = calls[1];
    assert.equal(request.path, '/api/client-diagnostics/feedback');
    assert.equal(request.credentials, 'same-origin');
    assert.deepEqual(request.body.context, { trackId: 'netease:12', surface: 'web' });
    assert.deepEqual(request.body.failure, {
      action: 'media-error', trackId: 'qq:42', code: 'AUDIO_UNAVAILABLE', status: 422, currentTime: 0,
      resolveStage: 'audio-url', platformLogin: 'attached', requestedQuality: 'auto',
      time: 1_000_000 + DIAGNOSTICS_INTERVAL - 1,
    });
    assert.equal(request.body.events.length, 64);
    assert.deepEqual(request.body.events.find(event => event.type === 'source-load').data, { trackId: 'qq:42', sourceHost: 'cdn.example' });
    assert.ok(!JSON.stringify(request.body).includes('secret'));
    await f.reporter.flush();
    assert.equal(calls.length, 2);
  } finally { f.reporter.stop(); }
});

test('the recent failure survives reload for the same user and is cleared on owner change', async () => {
  const stored = new Map();
  const storage = { getItem: key => stored.get(key), setItem: (key, value) => stored.set(key, value), removeItem: key => stored.delete(key) };
  const calls = [];
  const options = { sessionStorage: storage, fetchImpl: async (_, init) => {
    calls.push(JSON.parse(init.body));
    return Response.json({ error: 'feedback_rate_limited', retryAfter: 8 }, { status: 429 });
  } };
  const first = fixture(options);
  first.reporter.start();
  first.reporter.setFeedbackOwner('same user');
  first.reporter.record('media-error', { trackId: 'bilibili:BV1234567890', mediaErrorCode: 3 });
  first.reporter.stop();
  const reopened = fixture(options);
  reopened.reporter.start();
  try {
    reopened.reporter.setFeedbackOwner('same user');
    assert.deepEqual(await reopened.reporter.submitFeedback(), { accepted: false, retryAfter: 8 });
    assert.equal(calls[0].failure.mediaErrorCode, 3);
    assert.ok(calls[0].events.some(event => event.type === 'media-error'));
    reopened.advance(DIAGNOSTICS_INTERVAL + 1);
    await reopened.reporter.submitFeedback();
    assert.equal(calls[1].failure, undefined);
    reopened.reporter.captureFeedbackFailure({ trackId: 'netease:4', code: 'FULL_AUDIO_REQUIRED' });
    assert.equal(stored.size, 1);
    reopened.reporter.setFeedbackOwner('different user');
    await reopened.reporter.submitFeedback();
    assert.equal(calls[2].failure, undefined);
    assert.deepEqual(calls[2].events, []);
    assert.equal(stored.size, 0);
  } finally { reopened.reporter.stop(); }
});

test('manual feedback rejects unavailable uploads and cancellation releases it', async () => {
  let signal;
  let canRespond = false;
  const f = fixture({ fetchImpl: (_, init) => {
    signal = init.signal;
    return canRespond ? Promise.resolve(Response.json({ error: 'diagnostics_unavailable' }, { status: 503 })) : new Promise(() => {});
  } });
  f.reporter.start();
  try {
    const pending = f.reporter.submitFeedback();
    await Promise.resolve();
    f.reporter.clearFeedback();
    await assert.rejects(pending, /canceled/);
    assert.equal(signal.aborted, true);
    canRespond = true;
    await assert.rejects(f.reporter.submitFeedback(), /could not be saved/);
  } finally { f.reporter.stop(); }
  await assert.rejects(f.reporter.submitFeedback(), /unavailable/);
});

test('local HTTP browsers can generate an identifier without randomUUID', () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: {
    getRandomValues: bytes => { bytes.fill(0); return bytes; },
  } });
  const reporter = new PlaybackDiagnostics({ enabled: true, consent: () => true, eventTarget: null, visibilityTarget: null });
  try {
    reporter.start();
    assert.equal(reporter._clientId, '00000000-0000-4000-8000-000000000000');
  } finally {
    reporter.stop();
    Object.defineProperty(globalThis, 'crypto', descriptor);
  }
});

test('diagnostics lifecycle failures do not interrupt room connect or disconnect', async () => {
  const client = new RoomClient({ pollInterval: 0, eventSourceFactory: null, storage: null,
    diagnostics: { start() { throw new Error('unavailable'); }, stop() { throw new Error('unavailable'); }, record() {} },
    fetchImpl: async () => Response.json({ user: { username: 'tester' }, room: {
      revision: 1, current: null, queue: [], playing: false, position: 0, updatedAt: 0, members: [], votes: [],
    } }),
  });
  await client.connect();
  assert.equal(client.getState().connected, true);
  client.disconnect();
  assert.equal(client.getState().connected, false);
});

test('RoomClient injects telemetry without logging healthy room heartbeat requests', async () => {
  const events = [];
  const diagnostics = { start() {}, stop() {}, record: (type, data) => events.push({ type, data }) };
  const room = { revision: 1, current: null, queue: [], playing: false, position: 0, updatedAt: 1000, members: [], votes: [] };
  const client = new RoomClient({ diagnostics, storage: null, eventSourceFactory: null, pollInterval: 0,
    clock: () => 1000, fetchImpl: async () => Response.json({ user: { username: 'tester' }, room, serverTime: 1000 }) });
  try {
    await client.connect();
    assert.ok(events.some(event => event.type === 'http-result' && event.data.action === 'bootstrap' && event.data.rtt === 0));
    events.length = 0;
    await client.refresh();
    assert.deepEqual(events, []);
  } finally { client.disconnect(); }
});

test('late HTTP results retain the starting version and never record request parameters', async () => {
  const events = [];
  const diagnostics = { record: (type, data) => events.push({ type, data }) };
  let finish;
  const client = new RoomClient({ diagnostics, storage: null, eventSourceFactory: null, pollInterval: 0,
    visibilityTarget: null, fetchImpl: () => new Promise(resolve => { finish = resolve; }) });
  Object.assign(client._room, { revision: 22, playbackVersion: 6 });
  client.reportDiagnostic('user-action', { action: 'play' });
  const pending = client._request('/api/resolve?trackId=netease:9&private=redacted');
  Object.assign(client._room, { revision: 24, playbackVersion: 8 });
  finish(Response.json({ ok: true }));
  await pending;
  client.reportDiagnostic('sse-error', {});
  assert.deepEqual(events.map(({ type, data }) => [type, data.revision, data.playbackVersion, data.hidden]),
    [['user-action', 22, 6, false], ['http-result', 22, 6, false], ['sse-error', 24, 8, false]]);
  assert.ok(!JSON.stringify(events).includes('redacted'));
});

test('AudioPlayer records native media snapshots, pause reasons and one stall per episode', async () => {
  const events = [];
  let now = 0;
  const audio = new EventTarget();
  Object.assign(audio, { readyState: 4, networkState: 2, currentTime: 10, duration: 120, paused: true, playbackRate: 1,
    buffered: { length: 1, start: () => 0, end: () => 20 }, load() {}, removeAttribute() {},
    pause() { this.paused = true; }, play() { this.paused = false; return Promise.resolve(); } });
  const state = { currentId: 'netease:1', current: { id: 'netease:1', duration: 120 }, playing: true, connected: true, volume: .5, queue: [], expectedPosition: 10 };
  Object.assign(state, { revision: 41, playbackVersion: 14 });
  const client = { getState: () => state, getExpectedPosition: () => 10, subscribe: () => () => {},
    reportDiagnostic: (type, data) => events.push({ type, data }), resolveTrack: async () => ({ kind: 'full', url: 'https://cdn.example/private?token=secret' }) };
  const player = new AudioPlayer(client, { audio, syncInterval: 0, storage: null, eventTarget: null, visibilityTarget: null, monotonicNow: () => now });
  try {
    await new Promise(resolve => setImmediate(resolve));
    audio.dispatchEvent(new Event('waiting'));
    audio.dispatchEvent(new Event('stalled'));
    player._checkStall();
    now += 5000;
    player._checkStall(); player._checkStall();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(events.filter(event => event.type === 'playback-stall').length, 1);
    assert.equal(events.find(event => event.type === 'playback-stall').data.duration, 5);
    const stall = events.find(event => event.type === 'playback-stall').data;
    assert.equal(stall.revision, 41);
    assert.equal(stall.playbackVersion, 14);
    assert.equal(stall.hidden, false);
    assert.ok(events.some(event => event.type === 'source-recovery' && event.data.action === 'stall'));
    assert.equal(events.find(event => event.type === 'media-waiting').data.bufferedAhead, 10);
    assert.equal(events.find(event => event.type === 'source-load').data.sourceHost, 'cdn.example');
    assert.ok(!JSON.stringify(events).includes('secret'));
    state.playing = false;
    player._sync(state);
    assert.ok(events.some(event => event.type === 'media-pause' && event.data.action === 'room-paused'));
    audio.currentTime = 11;
    state.playing = true;
    player._sync(state);
    await new Promise(resolve => setImmediate(resolve));
    player._checkStall();
    now += 5000;
    player._checkStall();
    assert.equal(events.filter(event => event.type === 'playback-stall').length, 2);
  } finally { player.destroy(); }
});

test('automatic uploads keep the next fifteen-minute deadline after a callback arrives 250ms late', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const f = fixture();
  f.reporter.start();
  try {
    f.advance(DIAGNOSTICS_INTERVAL + 250);
    t.mock.timers.tick(DIAGNOSTICS_INTERVAL + 250);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.calls.length, 1);
    f.reporter.record('media-playing', { currentTime: 30 });
    f.advance(DIAGNOSTICS_INTERVAL - 250);
    t.mock.timers.tick(DIAGNOSTICS_INTERVAL - 250);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.calls.length, 1);
    f.advance(250);
    t.mock.timers.tick(250);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.calls.length, 2);
  } finally { f.reporter.stop(); }
});

test('an early automatic callback waits only the remaining deadline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture();
  f.reporter.start();
  try {
    f.advance(DIAGNOSTICS_INTERVAL - 250);
    t.mock.timers.tick(DIAGNOSTICS_INTERVAL);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.calls.length, 0);
    f.advance(249);
    t.mock.timers.tick(249);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.calls.length, 0);
    f.advance(1);
    t.mock.timers.tick(1);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.calls.length, 1);
  } finally { f.reporter.stop(); }
});

test('an upload settling past its next deadline resumes automatic scheduling without concurrent uploads', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let finish;
  let calls = 0;
  const f = fixture({ requestTimeout: DIAGNOSTICS_INTERVAL * 3, fetchImpl: () => {
    calls++;
    return calls === 1 ? new Promise(resolve => { finish = resolve; }) : Promise.resolve({ ok: true });
  } });
  f.reporter.start();
  try {
    f.advance(DIAGNOSTICS_INTERVAL);
    t.mock.timers.tick(DIAGNOSTICS_INTERVAL);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, 1);
    f.reporter.record('media-waiting', { currentTime: 40 });
    f.advance(DIAGNOSTICS_INTERVAL + 250);
    t.mock.timers.tick(DIAGNOSTICS_INTERVAL + 250);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, 1);
    finish({ ok: true });
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(0);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, 2);
    t.mock.timers.tick(0);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, 2);
  } finally { f.reporter.stop(); }
});

test('failed Kugou requests before resolve identify the platform without the private page or recording', async () => {
  const events = [];
  const client = new RoomClient({ diagnostics: { record: (type, data) => events.push({ type, data }) },
    storage: null, visibilityTarget: null, pollInterval: 0, eventSourceFactory: null,
    fetchImpl: async () => Response.json({ error: { code: 'KUGOU_VERIFICATION_REQUIRED', message: '请验证。' } }, { status: 409 }) });
  const body = { action: 'play-catalog', trackId: 'kugou:' + 'AB'.repeat(16), pageId: 'private-page' };
  await assert.rejects(client._request('/api/room', { method: 'POST', body }), { code: 'KUGOU_VERIFICATION_REQUIRED' });
  const { data } = events.find(e => e.type === 'http-result');
  assert.equal(data.action, 'kugou-play');
  assert.equal(data.code, 'KUGOU_VERIFICATION_REQUIRED');
  assert.equal(data.status, 409);
  assert.doesNotMatch(JSON.stringify(events), /private-page|ABAB|trackId/);
});
