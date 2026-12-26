import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const checkout = resolve(process.argv[2] || '.');
const chromePath = process.env.TONGPIN_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const scratch = await mkdtemp(join(tmpdir(), 'tongpin-stability-'));
const { createHandler } = await import(pathToFileURL(join(checkout, 'server/api.js')));
const { createLocalServer } = await import(pathToFileURL(join(checkout, 'server/local-server.js')));
const tracks = Array.from({ length: 11 }, (_, index) => {
  const sourceId = 'BV19test' + String(index).padStart(4, '0');
  return { id: 'bilibili:' + sourceId, platform: 'bilibili', sourceId, title: '测试曲 ' + index, artist: '测试音轨', duration: 210 };
});
const wav = Buffer.alloc(44 + 16_000 * 210);
wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4);
wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16);
wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28);
wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40);
for (let index = 44; index < wav.length; index += 2) wav.writeInt16LE(Math.round(512 * Math.sin((index - 44) * Math.PI * 440 / 8000)), index);
const resolveAttempts = new Map();
// Optional extra timing samples keep the original replay schedule available
// for comparison. Record fixture milestones only, never the resolved URLs.
const measureAdvance = process.env.TONGPIN_MEASURE_ADVANCE === '1';
const confirmSourceClock = process.env.TONGPIN_CONFIRM_SOURCE_CLOCK === '1';
// A never-visible Chrome target may defer *all* media requests. Make this
// explicit in foreground timing comparisons. Default keeps the old scenario.
const foreground = process.env.TONGPIN_FOREGROUND_QA === '1';
const streamRequests = new Map();
const mediaAvailable = new Map();
const handler = createHandler({
  requireAccountDevice: false, homeCharts: async () => tracks, homeDaily: async () => [],
  searchTracks: async () => ({ tracks, platforms: [{ platform: 'bilibili', state: 'ok', total: tracks.length }] }),
  loadBilibiliTrack: async sourceId => tracks.find(track => track.sourceId === sourceId),
  fetchLyrics: async () => ({ lrc: '[00:00]测试歌词' }),
  resolveTrack: async (track, { quality }) => {
    const index = tracks.findIndex(item => item.id === track.id);
    const count = (resolveAttempts.get(index) || 0) + 1;
    resolveAttempts.set(index, count);
    const refused = index === 10;
    if ((index >= 3 && index <= 6 && count === 1) || index === 9 || refused) {
      throw Object.assign(new Error(refused ? '夹具授权已拒绝' : '夹具平台暂不可用'), {
        name: 'ProviderError', status: refused ? 422 : index === 9 ? 503 : [503, 502, 504, 429][index - 3],
        code: refused ? 'AUDIO_UNAVAILABLE' : 'PROVIDER_UNREACHABLE',
        playback: { resolveStage: 'audio-url', platformLogin: refused ? 'rejected' : 'attached', requestedQuality: 'auto' },
      });
    }
    return { kind: 'full', url: 'https://audio.example.invalid/' + index + '/' + count,
      expiresAt: Date.now() + 120_000,
      quality: { level: quality === 'standard' ? 'standard' : 'high', format: 'WAV', bitrate: 128000, lossless: false } };
  },
  fetchBilibiliAudio: async (source, request) => {
    const index = Number(new URL(source.url).pathname.split('/')[1]);
    streamRequests.set(index, (streamRequests.get(index) || 0) + 1);
    if (new URL(source.url).pathname === '/7/1') return new Response('expired', { status: 404 });
    if (!mediaAvailable.has(index)) mediaAvailable.set(index, performance.now());
    const match = /^bytes=(\d+)-(\d*)$/.exec(request.headers.get('range') || '');
    const start = match ? Number(match[1]) : 0;
    const end = match?.[2] ? Math.min(wav.length - 1, Number(match[2])) : wav.length - 1;
    return new Response(wav.subarray(start, end + 1), {
      status: match ? 206 : 200,
      headers: { 'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'content-length': String(end - start + 1),
        ...(match ? { 'content-range': 'bytes ' + start + '-' + end + '/' + wav.length } : {}) },
    });
  },
});
const servePort = Number(process.env.TONGPIN_QA_PORT || 0);
const app = createLocalServer({ dbPath: join(scratch, 'fixture.sqlite'), host: '127.0.0.1', port: servePort, handler,
  publicRoot: join(checkout, 'public'), eventInterval: 150,
  env: { HOMEPAGE: 'music.html', COOKIE_PATH: '/', ALLOWED_USERNAMES: 'QA-A,QA-B,QA-C' } });
const [serve] = app.server.listeners('request');
app.server.removeListener('request', serve);
app.server.on('request', (request, response) => {
  const fault = request.headers['x-tongpin-fixture'];
  if (!request.url.startsWith('/api/room?') || request.method !== 'GET' || !fault) {
    void serve(request, response);
  } else if (fault === 'weak') {
    setTimeout(() => { if (!response.destroyed) void serve(request, response); }, 800);
  } else if (fault === 'network') {
    response.destroy();
  } else {
    const invalid = fault === 'invalid';
    const unauthorized = fault === '401';
    response.writeHead(invalid ? 200 : unauthorized ? 401 : 503,
      { 'content-type': invalid ? 'text/plain' : 'application/json' });
    response.end(invalid ? 'fixture' : JSON.stringify({ error: {
      code: unauthorized ? 'unauthorized' : 'fixture-unavailable', message: 'fixture',
    } }));
  }
});
let socket;
let chrome;
const pending = new Map();
let sequence = 0;
function send(method, params = {}, sessionId) {
  const id = ++sequence;
  const response = new Promise((accept, reject) => pending.set(id, { accept, reject }));
  socket.send(JSON.stringify({ id, method, params, sessionId }));
  return response;
}
async function browser(sessionId, code) {
  const result = await send('Runtime.evaluate', { expression: code, awaitPromise: true, returnByValue: true, userGesture: true }, sessionId);
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result.value;
}
async function waitFor(fn, label, timeout = 9500) {
  const end = performance.now() + timeout;
  do {
    const result = await fn();
    if (result) return result;
    await delay(80);
  } while (performance.now() < end);
  throw new Error(label);
}
const receipt = { session: [], faults: [], sources: [], controls: {} };
const pageCode = String.raw`(async (user, login = true) => {
  const { RoomClient } = await import('/room-client.js');
  const { AudioPlayer } = await import('/audio-player.js');
  const api = async (url, body) => {
    const response = await fetch(url, body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    const value = await response.json();
    if (!response.ok) throw Error(url.split('?')[0] + ' status ' + response.status + ' ' + value.error?.code);
    return value;
  };
  if (login) await api('/api/login?space=solo', { username: user });
  const failures = [];
  const events = [];
  const counters = { reads: 0, push: 0, posted: 0, pauses: 0, resolves: 0 };
  let latestEvent, audio;
  const client = new RoomClient({ soloFirst: true, diagnostics: {
    start() {}, stop() {},
    record(type, entry) {
      if (['room-state', 'media-pause', 'media-playing', 'source-recovery', 'room-sync', 'media-error'].includes(type)) {
        const { code, action, bufferedAhead, currentTime, revision, playbackVersion, resolveStage } = entry;
        events.push({ at: Date.now(), atMs: Math.round(performance.now()), type, code, action, bufferedAhead, currentTime, revision, playbackVersion, resolveStage });
      }
    },
  }, fetchImpl: async (url, options) => {
    const path = new URL(url, location.href).pathname;
    if (path === '/api/room' && options.method === 'GET') {
      counters.reads++;
      const fault = fixture.fault;
      if (fault && (fault.until > performance.now() || fault.once)) {
        if (fault.once) fixture.fault = null;
        if (fault.type === 'duplicate' && latestEvent) return Response.json(JSON.parse(latestEvent.data));
        return fetch(url, { ...options, headers: { ...options.headers, 'X-Tongpin-Fixture': fault.type } });
      }
    }
    if (path === '/api/room' && options.method === 'POST') counters.posted++;
    if (path === '/api/resolve') counters.resolves++;
    return fetch(url, options);
  }, eventSourceFactory(url) {
    const source = new EventSource(url);
    const proxy = new EventTarget();
    proxy.close = () => source.close();
    for (const type of ['open', 'room', 'error', 'session-error']) source.addEventListener(type, event => {
      if (type === 'room') {
        counters.push++;
        latestEvent = event;
        fixture.stream = proxy;
        if (fixture.dropPush) return;
      }
      proxy.dispatchEvent(type === 'room' || type === 'session-error'
        ? new MessageEvent(type, { data: event.data }) : new Event(type));
    });
    return proxy;
  } });
  const fixture = window.fixture = { client, api, counters, events, failures, fault: null, dropPush: false,
    pauseCapable: () => typeof client.pauseLocalRoom === 'function',
    visibility(hidden) {
      Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
      document.dispatchEvent(new Event('visibilitychange'));
    },
    captureDuplicate: () => { fixture.duplicate = latestEvent?.data; },
    sendDuplicate: () => fixture.stream.dispatchEvent(new MessageEvent('room', { data: fixture.duplicate })),
    replayDuplicate: () => fixture.stream.dispatchEvent(new MessageEvent('room', { data: latestEvent.data })),
    snapshot: () => {
      const media = audio.audio;
      const state = client.getState();
      return { track: state.currentId, position: media.currentTime, paused: media.paused, ready: media.readyState, seeking: media.seeking,
        visibility: document.visibilityState, networkState: media.networkState, wanted: state.playing,
        buffer: media.buffered.length ? media.buffered.end(media.buffered.length - 1) - media.currentTime : 0,
        sync: state.recoveringSync === true, connected: state.connected, status: audio.getStatus().state,
        localPause: state.localRoomPaused === true, errors: failures.length,
        code: audio.getStatus().code, revision: state.revision, version: state.playbackVersion,
        at: performance.timeOrigin + performance.now(), counters: { ...counters } };
    },
  };
  await client.connect();
  audio = fixture.audio = new AudioPlayer(client, { onError: error => failures.push(error.code), storage: null });
  audio.audio.addEventListener('pause', () => counters.pauses++);
  return true;
})`;
if (servePort) {
  console.log(JSON.stringify({ port: (await app.listen()).port }));
  await new Promise(done => { process.once('SIGTERM', done); process.once('SIGINT', done); });
  await app.close();
  await rm(scratch, { recursive: true, force: true });
} else try {
  const origin = 'http://127.0.0.1:' + (await app.listen()).port;
  chrome = spawn(chromePath, ['--headless=new', '--mute-audio', '--autoplay-policy=no-user-gesture-required',
    '--disable-background-networking', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    '--no-first-run', '--remote-debugging-port=0', '--user-data-dir=' + join(scratch, 'chrome'), 'about:blank'], { stdio: 'ignore' });
  const active = await waitFor(() => readFile(join(scratch, 'chrome', 'DevToolsActivePort'), 'utf8').catch(() => null), 'Chrome debug port');
  const [port, path] = active.trim().split('\n');
  socket = new WebSocket('ws://127.0.0.1:' + port + path);
  await once(socket, 'open');
  socket.addEventListener('message', event => {
    const { id, result, error } = JSON.parse(event.data);
    const request = pending.get(id);
    if (!request) return;
    pending.delete(id);
    if (error) request.reject(new Error(error.message)); else request.accept(result);
  });
  async function newPage(user) {
    const { browserContextId } = await send('Target.createBrowserContext');
    const { targetId } = await send('Target.createTarget', { url: origin + '/bilibili.svg', browserContextId });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    if (foreground) await send('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId);
    await waitFor(() => browser(sessionId, 'location.origin === ' + JSON.stringify(origin)).catch(() => false), 'fixture page');
    await browser(sessionId, pageCode + '(' + JSON.stringify(user) + ')');
    const evaluate = code => browser(sessionId, code);
    evaluate.reopen = async () => {
      await send('Page.enable', {}, sessionId);
      await send('Page.reload', { ignoreCache: true }, sessionId);
      await waitFor(() => browser(sessionId, 'document.readyState === "complete" && !window.fixture').catch(() => false), 'fresh fixture page');
      await browser(sessionId, pageCode + '(' + JSON.stringify(user) + ',false)');
    };
    return evaluate;
  }
  const [a, b, c] = await Promise.all(['QA-A', 'QA-B', 'QA-C'].map(newPage));
  const call = (page, expr) => page('fixture.' + expr);
  const snapshot = page => call(page, 'snapshot()');
  const pair = () => Promise.all([snapshot(a), snapshot(b)]);
  const track = index => JSON.stringify(tracks[index].id);
  const play = page => call(page, 'client.togglePlay()').then(() => snapshot(page));
  await call(a, 'client.createRoom({ name: "QA Room A", code: "fixture-a-code" })');
  await call(b, 'client.joinRoom("fixture-a-code")');
  await call(c, 'client.createRoom({ name: "QA Room B", code: "fixture-b-code" })');
  for (const page of [a, c]) await call(page, 'client.searchTracks("fixture", {platform:"bilibili"})');
  await call(a, 'client.addTrack(' + track(0) + ')');
  await call(c, 'client.addTrack(' + track(8) + ')');
  await play(c);
  if (foreground) await waitFor(async () => {
    const row = await snapshot(c);
    return row.ready >= 3 && row.position > .2 && !row.paused;
  }, 'other room first decoded sample');
  const start = performance.now();
  await play(a);
  const started = await Promise.all([a, b].map(page => waitFor(async () => {
    const state = await snapshot(page);
    return !state.paused && state.position > .1 && state;
  }, 'initial decoded playback')));
  receipt.startupMs = started.map(state => Math.round(state.at - (performance.timeOrigin + start)));
  const samples = [];
  const sampling = (async () => {
    const until = start + (process.env.TONGPIN_SMOKE ? 22_000 : 181_000);
    while (performance.now() < until) {
      const [left, right] = await pair();
      if (left.track === right.track && !left.paused && !right.paused && left.position > .5 && right.position > .5
        && left.connected && right.connected) {
        const common = Math.max(left.at, right.at);
        samples.push(Math.abs(left.position + (common - left.at) / 1000 - right.position - (common - right.at) / 1000));
      }
      await delay(500);
    }
  })();
  for (const type of ['network', 'invalid', '503', 'weak', 'short', 'long']) {
    const before = await snapshot(a);
    const peerBefore = await snapshot(b);
    const timed = ['short', 'long'].includes(type);
    const duration = type === 'short' ? 4850 : type === 'long' ? 7200 : 0;
    await a(`fixture.fault = {type:${JSON.stringify(type)},once:${!timed},until:performance.now()+${duration}}; fixture.dropPush = ${timed}; true`);
    const faultAt = performance.now();
    await call(a, 'client.refresh()');
    const after = await snapshot(a);
    let stoppedMs = after.paused ? Math.round(performance.now() - faultAt) : null;
    while (performance.now() - faultAt < duration) {
      const sample = await snapshot(a);
      if (sample.paused && stoppedMs === null) stoppedMs = Math.round(performance.now() - faultAt);
      await delay(100);
    }
    if (!timed) await delay(650);
    const beforeReconnect = await snapshot(a);
    await a('fixture.dropPush = false; fixture.fault = null; true');
    const reconnectAt = performance.now();
    await call(a, 'client.refresh()');
    const freshAt = performance.now();
    const aligned = await waitFor(async () => {
      const [left, right] = await pair();
      return !left.paused && !right.paused && Math.abs(left.position - right.position) < .5 && [left, right];
    }, 'resynchronize after ' + type, 7000);
    const peerAfter = await snapshot(b);
    const resumedWithinMs = Math.round(performance.now() - freshAt);
    let advanceMs;
    if (measureAdvance) {
      let prior = aligned[0];
      const ready = row => row.ready >= 3 && !row.paused && !row.seeking && row.connected;
      await waitFor(async () => {
        const row = await snapshot(a);
        const moved = ready(row) && ready(prior) && row.track === prior.track && row.version === prior.version
          && row.position - prior.position > .015 && row.position - prior.position < (row.at - prior.at) / 1000 + .1;
        prior = row;
        return moved;
      }, 'advancing media clock after ' + type, 7000);
      advanceMs = Math.round(performance.now() - reconnectAt);
    }
    receipt.faults.push({ type, inputMs: duration, bufferBeforeSec: +before.buffer.toFixed(2), stoppedMs,
      recoveringImmediately: after.sync, readRequests: aligned[0].counters.reads - before.counters.reads,
      newPauses: aligned[0].counters.pauses - before.counters.pauses,
      peerPauses: peerAfter.counters.pauses - peerBefore.counters.pauses,
      roomWritesDuringOutage: beforeReconnect.counters.posted - before.counters.posted,
      freshSnapshotMs: Math.round(freshAt - reconnectAt),
      resumedWithinMs, advanceMs, resumedGapMs: Math.round(Math.abs(aligned[0].position - aligned[1].position) * 1000),
      revision: aligned[0].revision, playbackVersion: aligned[0].version });
    // On failure the final receipt is never printed. Keep the shared and
    // local state plus both timelines before throwing. These snapshots use
    // fixture track numbers, never a room code, URL or authentication data.
    if (peerAfter.counters.pauses !== peerBefore.counters.pauses) {
      const recent = page => page('fixture.events.slice(-60)').catch(() => []);
      const [affectedEvents, peerEvents] = await Promise.all([recent(a), recent(b)]);
      console.error(JSON.stringify({
        failure: 'unexpected-peer-pause', at: Date.now(), fault: receipt.faults.at(-1),
        before, after: aligned[0], peerBefore, peerAfter, affectedEvents, peerEvents,
      }));
    }
    assert.equal(peerAfter.counters.pauses, peerBefore.counters.pauses);
  }
  const other = await snapshot(c);
  receipt.session.push({ otherRoom: other.track === tracks[8].id, otherRoomPlaying: !other.paused,
    otherTime: other.position, otherReady: other.ready, otherVisibility: other.visibility, foreground });
  if (foreground) assert.ok(other.track === tracks[8].id && !other.paused && other.ready >= 3 && other.position > 5);
  await call(c, 'client.goSolo()');
  await call(c, 'client.searchTracks("fixture", {platform:"bilibili"})');
  for (const index of [3, 4, 5, 6, 7, 9, 10]) {
    const before = await snapshot(c);
    const attempt = performance.now();
    await call(c, 'client.selectSoloTrack(' + track(index) + ')');
    await play(c);
    const result = await waitFor(async () => {
      const state = await snapshot(c);
      return state.track === tracks[index].id && (state.status === 'error' || !state.paused && state.position > .2) && state;
    }, 'source case ' + index, 13_000).catch(async error => {
      // This fixture has no provider credentials. Keep a bounded diagnostic
      // record of the decoder and control timeline, without request URLs.
      console.error(JSON.stringify({ sourceCase: index, attempt: resolveAttempts.get(index), streams: streamRequests.get(index) || 0,
        last: await snapshot(c), timeline: await call(c, 'events.slice(-12)') }));
      throw error;
    });
    const firstAt = performance.now();
    let sourceClock;
    if (confirmSourceClock && result.status !== 'error') {
      const ready = row => !row.paused && !row.seeking && row.ready >= 3 && row.status === 'playing';
      let prior = result;
      const pair = await waitFor(async () => {
        const next = await snapshot(c);
        const previous = prior;
        prior = next;
        if (!ready(previous) || !ready(next) || next.track !== tracks[index].id || previous.version !== next.version) return;
        const elapsed = next.at - previous.at;
        const moved = (next.position - previous.position) * 1000;
        if (moved > 15 && moved < elapsed + 100) return { sampleMs: Math.round(elapsed), movedMs: Math.round(moved) };
      }, 'confirmed decoder advancement ' + index, 5000);
      const confirmed = performance.now();
      assert.ok(mediaAvailable.has(index));
      sourceClock = { ...pair, elapsedMs: Math.round(confirmed - attempt),
        afterResponseMs: Math.round(confirmed - mediaAvailable.get(index)) };
    }
    receipt.sources.push({ scenario: ['503', '502', '504', '429', 'expired HTTP 404'][index - 3]
      || (index === 9 ? 'persistent HTTP 503' : 'explicit authorization rejection'),
      result: result.status, code: result.code, resolveRequests: result.counters.resolves - before.counters.resolves,
      finalErrors: result.errors - before.errors, firstOutcomeMs: Math.round(firstAt - attempt), sourceClock,
      ...(measureAdvance && mediaAvailable.has(index) && result.position > .2
        ? { availableToDecodedMs: Math.round(firstAt - mediaAvailable.get(index)) } : {}),
      streams: streamRequests.get(index) || 0, visibility: result.visibility,
      providerAttempts: resolveAttempts.get(index), actualWavSeconds: result.position, playbackVersion: result.version });
  }
  await sampling;
  const ordered = samples.toSorted((left, right) => left - right);
  receipt.drift = { samples: ordered.length, p95Ms: Math.round(1000 * ordered[Math.max(0, Math.ceil(ordered.length * .95) - 1)]),
    maxMs: Math.round(1000 * ordered.at(-1)), seconds: Math.round((performance.now() - start) / 1000) };
  const beforeBackground = await snapshot(a);
  await call(a, 'visibility(true)');
  await delay(450);
  const hidden = await snapshot(a);
  await call(a, 'visibility(false)');
  await delay(450);
  const visible = await snapshot(a);
  receipt.controls.visibility = { pauseEvents: visible.counters.pauses - beforeBackground.counters.pauses,
    hiddenAdvanceMs: Math.round((hidden.position - beforeBackground.position) * 1000), tookNewRead: visible.counters.reads > hidden.counters.reads };
  await call(a, 'captureDuplicate()');
  await a('fixture.fault = {type:"503",once:true}; true');
  await call(a, 'client.refresh()');
  await call(a, 'sendDuplicate()');
  const replay = await snapshot(a);
  await play(b);
  await waitFor(async () => (await snapshot(a)).paused && !(await call(a, 'client.getState()')).playing, 'new shared pause');
  await play(b);
  await waitFor(async () => !(await snapshot(a)).paused, 'new shared play');
  receipt.controls.replay = { remainedUnconfirmed: !replay.connected, roomPauseTookEffect: true };
  await call(a, 'client.addTrack(' + track(1) + ')');
  await call(a, 'client.addTrack(' + track(2) + ')');
  const supportsPause = await call(a, 'pauseCapable()');
  if (supportsPause) {
    const peers = await pair();
    await call(a, 'client.pauseLocalRoom()');
    const pause = await snapshot(a);
    assert.equal(pause.paused, true);
    const peer = await snapshot(b);
    assert.equal(peer.paused, false);
    assert.equal(peer.version, peers[1].version);
    assert.equal(pause.counters.posted, peers[0].counters.posted);
    await a.reopen();
    await call(a, 'client.resumeRoom()');
    const reopened = await snapshot(a);
    assert.equal(reopened.localPause, true);
    assert.equal(reopened.paused, true);
    receipt.controls.localPause = { persistedOnReload: true, peerStillPlaying: true, writesForPause: 0 };
  }
  await call(b, 'client.seek(209.2)');
  for (const page of [a, b]) {
    await waitFor(async () => (await snapshot(page)).track === tracks[1].id, 'natural cut');
  }
  if (supportsPause) {
    assert.equal((await snapshot(a)).paused, true);
    await call(a, 'client.followRoom()');
  }
  await waitFor(async () => {
    const [left, right] = await pair();
    return !left.paused && !right.paused && Math.abs(left.position - right.position) <= .5;
  }, 'new track aligned');
  await call(a, 'client.voteSkip()');
  await call(b, 'client.voteSkip()');
  await waitFor(async () => (await snapshot(a)).track === tracks[2].id, 'voted cut');
  receipt.controls.transitions = { natural: (await snapshot(b)).track !== tracks[0].id, vote: true };
  if (supportsPause) {
    await waitFor(async () => !(await snapshot(a)).paused && !(await snapshot(b)).paused, 'voted track decoded');
    const state = await call(a, 'client.getState()');
    assert.deepEqual(state.recentPlayed.map(x => x.id), [tracks[1].id, tracks[0].id]);
    const attempts = await Promise.allSettled([a, b].map(page => call(page, 'client.addTrack(' + track(0) + ')')));
    assert.deepEqual(attempts.map(value => value.status).sort(), ['fulfilled', 'rejected']);
    await call(a, 'client.setRoomPlaybackMode("random")');
    await call(a, 'client.addTrack(' + track(1) + ')');
    assert.equal((await call(a, 'client.getState()')).roomPlayback.pool.filter(x => x.id === tracks[1].id).length, 1);
    assert.deepEqual((await call(c, 'client.getState()')).recentPlayed, []);
    Object.assign(receipt.controls.localPause, { followedNewTrack: true, alignedWithinMs: 500 });
    receipt.controls.history = { naturalAndVote: 2, concurrentQueueEntries: 1, poolEntries: 1, soloIsolated: true };
  }
  const peerBeforeLogout = await snapshot(b);
  await a('fixture.fault = {type:"401",once:true}; true');
  await call(a, 'client.refresh()');
  const expired = await snapshot(a);
  assert.equal(expired.connected, false);
  receipt.controls.authorization = { localStopped: expired.paused, peerStillPlaying: !(await snapshot(b)).paused, peerVersion: peerBeforeLogout.version };
  receipt.timeline = await a('fixture.events.slice(-40)');
  console.log(JSON.stringify(receipt, null, 2));
} finally {
  if (socket?.readyState === WebSocket.OPEN) socket.close();
  if (chrome && chrome.exitCode === null) {
    chrome.kill();
    await Promise.race([once(chrome, 'exit'), delay(1500)]);
  }
  await app.close();
  await rm(scratch, { recursive: true, force: true, maxRetries: 3 });
}
