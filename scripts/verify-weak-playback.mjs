/**
 * Isolated playback replay. Node 24+ on macOS with Chrome and afconvert.
 * node scripts/verify-weak-playback.mjs <checkout> <result.json> [<WebView CDP port>]
 * TONGPIN_REPLAY_LANES picks a pair such as mixed-on,mixed-off. Run each pair
 * in its own Chrome process to avoid exceeding a single renderer's media budget.
 * TONGPIN_REPLAY_SPLIT_MEDIA=1 serves provider audio on a second loopback
 * origin. Leave unset to retain the original single-connection stress test.
 * Set TONGPIN_REPLAY_STARTUP_OUTAGE=1 with media-on,media-off to block the
 * first decoder and its reload while the room connection also drops.
 * This shorter reproduction has no jitter phases. Inspect checks and cases
 * directly, separately from the full network matrix.
 * For WebView, use an isolated package that trusts only the test loopback origin.
 * Set TONGPIN_REPLAY_PORT, TONGPIN_REPLAY_CERT and TONGPIN_REPLAY_KEY and reverse the port with ADB.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { createSecureServer } from 'node:http2';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { pairedPlayback } from './qa/replay-motion.mjs';

const [source, output, androidPort] = process.argv.slice(2);
assert.ok(source && output, 'Usage: <checkout> <result.json> [<WebView CDP port>]');
const startupOutage = process.env.TONGPIN_REPLAY_STARTUP_OUTAGE === '1';
let resumeTraffic;
const transportRestored = new Promise(resolve => { resumeTraffic = resolve; });
const seconds = Number(process.env.TONGPIN_REPLAY_SECONDS || 181);
assert.ok(Number.isFinite(seconds) && seconds >= 12 && seconds <= 200);
const work = await mkdtemp(join(tmpdir(), 'tongpin-replay-'));
const run = (command, args) => {
  const result = spawnSync(command, args, { stdio: 'ignore' });
  assert.equal(result.status, 0, command);
};
const android = Boolean(androidPort);
const rawClockOffsets = process.env.TONGPIN_REPLAY_RAW_CLOCK === '1';
const localPort = Number(process.env.TONGPIN_REPLAY_PORT || 0);
assert.ok(!android || (localPort > 0 && process.env.TONGPIN_REPLAY_KEY && process.env.TONGPIN_REPLAY_CERT), 'WebView requires its isolated HTTPS fixture');
const audioTime = 302;
const track = (index) => ({ id: 'netease:' + (99613000 + index), sourceId: String(99613000 + index), platform: 'netease',
  title: 'Replay ' + index, artist: 'Local fixture', duration: audioTime });
const roomIds = { A: '10000000-0000-0000-0000-000000000001', B: '10000000-0000-0000-0000-000000000002' };
const allowedLanes = ['control-on','control-off','media-on','media-off','mixed-on','mixed-off'];
const lanes = (process.env.TONGPIN_REPLAY_LANES || (startupOutage ? 'media-on,media-off' : 'control-on,control-off')).split(',');
assert.ok(lanes.every(lane => allowedLanes.includes(lane)));
const state = new Map(lanes.flatMap(lane => ['A','B'].map(name =>
  [lane + name, { revision: 1, playbackVersion: 1, roomName: name, current: track(name === 'A' ? 0 : 2),
    queue: [], playing: false, position: 0, updatedAt: Date.now(), votes: [], members: [], threshold: 1 } ])));
const sessions = new Set();
const counters = {};
const measure = new Map();
let step = 'startup';
const append = (key, row) => {
  if (!measure.has(key)) measure.set(key, []);
  if (measure.get(key).length < 3000) measure.get(key).push(row);
};
const buffer = (sampleRate, note) => {
  const bytes = Buffer.alloc(44 + sampleRate * audioTime * 2);
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(sampleRate, 24); bytes.writeUInt32LE(sampleRate * 2, 28); bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34); bytes.write('data', 36); bytes.writeUInt32LE(bytes.length - 44, 40);
  let noise = 123456;
  for (let frame = 0; frame < sampleRate * audioTime; frame++) {
    const t = frame / sampleRate;
    const hz = note * [1, 1.26, 1.5, 2][Math.floor(t) % 4];
    noise = (Math.imul(noise, 1664525) + 1013904223) | 0;
    // Four artificial notes with a half-second attack. No source music or loud continuous tone.
    const value = (Math.sin(2*Math.PI*t*hz) + .3*Math.sin(4*Math.PI*t*hz)) * (1300*Math.exp(-9*(2*t%1)))
      + (noise >>> 24) - 128;
    bytes.writeInt16LE(Math.round(value), 44 + frame * 2);
  }
  return bytes;
};
const media = new Map();
for (const [index, note] of [261.63, 293.66, 329.63].entries()) {
  media.set(index + ':standard', buffer(8000, note));
  const wav = join(work, index + '.wav');
  const flac = join(work, index + '.flac');
  await writeFile(wav, buffer(24000, note));
  run('/usr/bin/afconvert', ['-f', 'flac', '-d', 'flac', wav, flac]);
  media.set(index + ':lossless', await readFile(flac));
}
if (!localPort) run('openssl', ['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(work,'key'), '-x509', '-days', '1', '-out', join(work,'crt'), '-subj', '/CN=127.0.0.1']);
const keyPath = localPort ? process.env.TONGPIN_REPLAY_KEY : join(work, 'key');
const certPath = localPort ? process.env.TONGPIN_REPLAY_CERT : join(work, 'crt');
function snapshot(clientKey, url, received = Date.now()) {
  const lane = clientKey.split(':')[0];
  const scope = url.searchParams.get('space');
  const roomId = url.searchParams.get('roomId');
  const room = scope === 'room' && state.get(lane + (roomId === roomIds.B ? 'B' : 'A')) ||
    { revision: 1, playbackVersion: 1, current: null, playing: false, position: 0, updatedAt: received, members: [], queue: [], votes: [] };
  return { room, playbackScope: scope || 'solo', ...(roomId ? { roomId } : {}), user: { username: clientKey },
    favorites: [], history: [], playlists: [], serverTime: Date.now(), serverReceivedAt: received };
}
function json(response, data, status = 200) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(data));
}
let base;
const splitMedia = process.env.TONGPIN_REPLAY_SPLIT_MEDIA === '1';
assert.ok(!splitMedia || !android, 'WebView only trusts its own isolated fixture origin');
const tls = { allowHTTP1:true, key: await readFile(keyPath), cert: await readFile(certPath) };
const server = createSecureServer(tls, (request, response) => {
  void handle(request, response).catch(() => {
    if (!response.headersSent) json(response, { error: { code: 'fixture-failure' } }, 500);
    else response.destroy();
  });
});
async function handle(request, response) {
  const url = new URL(request.url, base);
  const path = url.pathname.replace(/^\/music\//, '/');
  const clientKey = url.searchParams.get('qa') || '';
  const count = counters[clientKey] ??= { roomReads: 0, writes: 0, mediaRequests: 0, mediaBytes: 0, standards: 0, lossless: 0, faultReads: 0 };
  const isTest = clientKey.endsWith(':test');
  if (path === '/qa') {
    response.writeHead(200, { 'Content-Type': 'text/html' });
    response.end('<!doctype html><title>Local playback replay</title><body><button>Start replay</button></body>');
    return;
  }
  if (path.startsWith('/api/fixture-audio/')) {
    const [, , , index, quality] = path.split('/');
    const bytes = media.get(index + ':' + quality);
    if (!bytes) return json(response, {}, 404);
    count.mediaRequests++;
    const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range || '');
    const begin = range ? Number(range[1]) : 0;
    const end = range?.[2] ? Math.min(Number(range[2]), bytes.length - 1) : bytes.length - 1;
    if (begin > end) { response.writeHead(416, { 'Content-Range': 'bytes */' + bytes.length }); return response.end(); }
    response.writeHead(range ? 206 : 200, { 'Content-Type': quality === 'standard' ? 'audio/wav' : 'audio/flac',
      'Accept-Ranges': 'bytes', 'Content-Length': end - begin + 1,
      ...(range ? { 'Content-Range': `bytes ${begin}-${end}/${bytes.length}` } : {}), 'Cache-Control': 'no-store' });
    if (request.method === 'HEAD') return response.end();
    // One chunk every 100ms at 144 kb/s under media impairment, with a burst gap.
    const weakMedia = /^(media|mixed)-/.test(clientKey) && isTest;
    if (startupOutage && isTest) {
      // Starve the first decoder without failing the connection. Let a
      // subsequent source request overlap the interruption of room reads.
      response.flushHeaders();
      await transportRestored;
      if (response.destroyed) return;
    }
    let offset = begin;
    while (!response.destroyed && offset <= end) {
      const constrained = weakMedia && !['media-restored','restored','explicit-shared-pause','explicit-new-track'].includes(step);
      const chunk = Math.min(end + 1, offset + (constrained ? 1800 : 32_768));
      count.mediaBytes += chunk - offset;
      if (!response.write(bytes.subarray(offset, chunk))) {
        await new Promise(resolve => {
          const finish = () => {
            response.off('drain', finish);
            response.off('close', finish);
            resolve();
          };
          response.once('drain', finish);
          response.once('close', finish);
        });
      }
      offset = chunk;
      if (offset <= end) await wait(constrained ? (step === 'media-gap' ? 1300 : 100) : 0);
    }
    response.end();
    return;
  }
  if (path === '/api/room/events') {
    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    const session = { response, clientKey, url };
    sessions.add(session);
    response.on('close', () => sessions.delete(session));
    response.write(': connected\n\n');
    return;
  }
  if (path === '/api/spaces') return json(response, { room: { id: clientKey.endsWith(':other') ? roomIds.B : roomIds.A, name: 'Fixture room' } });
  if (path === '/api/resolve') {
    const quality = url.searchParams.get('quality') === 'standard' ? 'standard' : 'lossless';
    count[quality === 'standard' ? 'standards' : quality]++;
    if (startupOutage && isTest && count.standards + count.lossless > 1) {
      await transportRestored;
      if (response.destroyed) return;
    }
    const durationIndex = Number(url.searchParams.get('trackId')?.slice(-1) || 0);
    const ext = quality === 'standard' ? 'wav' : 'flac';
    const bytes = media.get(durationIndex + ':' + quality);
    return json(response, { kind: 'full', resolvedTrackId: track(durationIndex).id, source: 'fixture',
      url: `${android ? base + '/music' : mediaBase}/api/fixture-audio/${durationIndex}/${quality}?qa=${clientKey}`,
      quality: { format: ext, level: quality, lossless: quality !== 'standard', bitrate: Math.round(bytes.length * 8 / audioTime) } });
  }
  if (path === '/api/bootstrap' || path === '/api/room') {
    if (request.method === 'POST') {
      count.writes++;
      request.resume();
      return json(response, snapshot(clientKey, url));
    }
    count.roomReads++;
    const jitter = /^(control|mixed)-/.test(clientKey) && isTest && step === 'wire-jitter';
    const phase = Math.floor(count.roomReads / 2) % 2;
    const start = Date.now();
    if (jitter && phase === 0) await wait(480);
    const received = Date.now();
    if (isTest && (step === 'long-disconnect' || step === 'one-failure' && count.faultReads === 0)) {
      count.faultReads++;
      return json(response, { error: { code: 'fixture-503' } }, 503);
    }
    const payload = snapshot(clientKey, url, received);
    if (jitter && phase === 1) await wait(480);
    if (jitter) append(clientKey, { at: start, outboundMs: phase === 0 ? received - start : 0,
      inboundMs: phase === 1 ? Date.now() - received : 0, serverMs: payload.serverTime - received });
    return json(response, payload);
  }
  if (path.endsWith('.js') && /^\/[a-z0-9-]+\.js$/i.test(path) && !android) {
    response.writeHead(200, { 'Content-Type': 'text/javascript' });
    return response.end(await readFile(join(source, 'public', basename(path))));
  }
  json(response, {}, 404);
}
function publish({ lo = false, duplicate = false } = {}) {
  for (const { response, clientKey, url } of sessions) {
    if (step === 'long-disconnect' && clientKey.endsWith(':test')) continue;
    const payload = snapshot(clientKey, url);
    if (lo) {
      payload.room = { ...payload.room, revision: payload.room.revision - 1, position: 0, updatedAt: Date.now() - 900 };
      payload.serverTime -= 900;
    }
    const frame = 'event: room\ndata: ' + JSON.stringify(payload) + '\n\n';
    response.write(duplicate ? frame + frame : frame);
  }
}
const sockets = new Set();
const provider = splitMedia ? createSecureServer(tls, (req, res) => {
  if (!req.url.startsWith('/api/fixture-audio/')) return json(res, {}, 404);
  void handle(req, res).catch(() => res.destroy());
}) : null;
const windows = [];
const connections = new Map();
for (const endpoint of [server, provider].filter(Boolean)) {
  endpoint.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  endpoint.on('session', session => {
    const trace = { origin: endpoint === provider ? 'provider' : 'app', zeroWindow: [] };
    connections.set(session, trace);
    windows.push(trace);
    session.on('close', () => connections.delete(session));
  });
}
// A blocked HTTP/2 receive window can stall unrelated room reads sharing
// this connection. Record the zero-window intervals without request URLs.
const sampling = setInterval(() => {
  for (const [session, trace] of connections) {
    if (session.closed || session.destroyed || session.state.remoteWindowSize !== 0) continue;
    const now = Date.now();
    const last = trace.zeroWindow.at(-1);
    if (last && now - last.end < 450) last.end = now;
    else trace.zeroWindow.push({ start: now, end: now });
  }
}, 250);
sampling.unref();
const listener = server.listen(localPort, '127.0.0.1');
await once(listener, 'listening');
base = 'https://127.0.0.1:' + listener.address().port;
if (provider) await once(provider.listen(0, '127.0.0.1'), 'listening');
const mediaBase = provider ? 'https://127.0.0.1:' + provider.address().port : base;

let processHandle, socket, sequence = 0;
const pending = new Map();
function send(method, params = {}) {
  const id = ++sequence;
  const promise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(Error('CDP timeout: ' + method)); }, 18000);
    pending.set(id, { resolve: value => { clearTimeout(timer); resolve(value); }, reject: error => { clearTimeout(timer); reject(error); } });
  });
  socket.send(JSON.stringify({ id, method, params }));
  return promise;
}
async function evaluate(expression, userGesture = false) {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture });
  if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result.value;
}
async function until(operation, label, max = 14000) {
  const stop = Date.now() + max;
  while (Date.now() < stop) {
    const result = await operation().catch(() => null);
    if (result) return result;
    await wait(100);
  }
  throw Error('Timed out: ' + label);
}

async function setup(allLanes, isAndroid, rawClockOffsets) {
  const { RoomClient } = await import(isAndroid ? '/music/room-client.js' : '/room-client.js');
  const { AudioPlayer } = await import(isAndroid ? '/music/audio-player.js' : '/audio-player.js');
  const data = {};
  const start = performance.now();
  const listeners = [];
  const phaseHistory = [];
  const readers = new Set();
  const metrics = [];
  const clockEvents = [];
  const appActive = !isAndroid || document.documentElement.hasAttribute('data-tongpin-android');
  window.qaReplay = {
    samples: metrics,
    implementation: { userAgent: navigator.userAgent, appActive, noSpeaker: true },
    phase: name => phaseHistory.push({name, at: Date.now()}),
    refresh: async () => Promise.allSettled([...readers].map(client => client.refresh())),
    inject: (elapsed, error) => listeners.filter(row => /^(control|mixed)-.*:test$/.test(row.key))
      .forEach(row => {
        row.offset = 0;
        if (error) row.offset = rawClockOffsets ? error : error + (row.player.audio.currentTime - row.client.getExpectedPosition()) * 1000;
        clockEvents.push({ at: Date.now(), key: row.key, offsetMs: row.offset, requestedErrorMs: error, elapsed });
      }),
    data: () => ({ samples: metrics, cases: data, events: phaseHistory, clockStimulus: clockEvents, implementation: window.qaReplay.implementation }),
    snapshot: () => listeners.map(row => row.read()),
  };
  const suffix = isAndroid ? '/music' : '';
  function startClient(lane, role) {
    const key = lane + ':' + role;
    const events = data[key] = { media: [], diagnostic: [], errors: [], qualities: [] };
    const add = (array, event) => { if (array.length < 1500) array.push(event); };
    const stream = input => new EventSource(input + (input.includes('?') ? '&' : '?') + 'qa=' + encodeURIComponent(key));
    const taggedFetch = (input, options) => fetch(input + (input.includes('?') ? '&' : '?') + 'qa=' + encodeURIComponent(key), options);
    const client = new RoomClient({ soloFirst: true, fetchImpl: taggedFetch, eventSourceFactory: stream,
      storage: null, sessionStorage: null, eventTarget: null, visibilityTarget: document,
      diagnostics: { start() {}, stop() {}, setFeedbackOwner() {}, record(event, details) {
        if (!['clock-sample','drift-correction','room-state','http-result','room-sync','source-load','source-recovery','playback-stall','media-error','alternate-source-load'].includes(event)) return;
        add(events.diagnostic, { t: Date.now(), event, action: details?.action, code: details?.code, drift: details?.drift, rtt: details?.rtt,
          rate: details?.playbackRate, status: details?.status, scope: details?.scope, requestedQuality: details?.requestedQuality,
          clockOffset:details?.clockOffset, clockTrusted:details?.clockTrusted, serverWorkMs:details?.serverWorkMs });
      } }, onError: err => add(events.errors, {t:Date.now(), code:err.code, status:err.status}) });
    const audio = new Audio();
    document.body.append(audio);
    const memory = { getItem: name => name === 'tongpin.weak-network.v1' && lane.endsWith('-on') ? '1' : null };
    const player = new AudioPlayer(client, { audio, storage: memory, eventTarget: null, visibilityTarget: document,
      onError: err => add(events.errors, {t:Date.now(), code:err.code}),
      onStatus: values => {
        const format = values.quality?.format;
        const last = events.qualities.at(-1);
        if (format && format !== last?.format) add(events.qualities, { t:Date.now(), format, label:values.quality?.level });
      },
    });
    const row = {
      key, client, player, offset:0,
      read: () => {
        const active = player.audio;
        const time = active.currentTime;
        let ahead=0;
        for (let index=0;index<active.buffered.length;index++) {
          if (active.buffered.start(index) <= time && active.buffered.end(index) >= time) ahead = active.buffered.end(index) - time;
        }
        return { key, t:Date.now(), p:time, r:active.playbackRate, ready:active.readyState, paused:active.paused, seeking:active.seeking,
          ahead, version:client.getPlaybackState().playbackVersion, expected:client.getExpectedPosition(), track:client.getPlaybackState().currentId,
          state:player.getStatus().state, quality:player.getStatus().quality?.format };
      },
    };
    listeners.push(row);
    const realNow = client._serverClock.now.bind(client._serverClock);
    // Replay accepted clock movements separately from the independent real HTTP-delay rows.
    client._serverClock.now = () => realNow() + row.offset;
    const monitor = event => {
      if (event.target !== player.audio) return;
      add(events.media, { ...row.read(), kind:event.type });
    };
    for (const name of ['playing','pause','waiting','stalled','seeking','seeked','ratechange','error','ended']) {
      document.addEventListener(name, monitor, true);
    }
    return (async () => {
      await client.connect();
      client.toggleMute();
      if (role !== 'solo') await client.joinRoom('fixture-room');
      readers.add(client);
    })();
  }
  await Promise.all(allLanes.flatMap(lane => (isAndroid ? ['test','peer'] : ['test','peer','other','solo']).map(role => startClient(lane, role))));
  setInterval(() => {
    if (metrics.length < 1600) metrics.push({ mono:performance.now() - start, rows:listeners.map(row => row.read()) });
  },200);
  return { transport: suffix, clients: listeners.length, appActive };
}

function setRoom(room, { playing = room.playing, position, current = room.current } = {}) {
  const time = Date.now();
  const expected = room.position + (room.playing ? (time - room.updatedAt) / 1000 : 0);
  Object.assign(room, { playing, position: position ?? expected, current, revision: room.revision + 1, playbackVersion: room.playbackVersion + 1, updatedAt: time });
}
async function stage(name, elapsed) {
  step = name;
  await evaluate('qaReplay.phase(' + JSON.stringify(name) + ')');
  publish();
  const ends = Date.now() + elapsed;
  while (Date.now() < ends) {
    publish();
    // Explicit refreshes ensure precisely measured alternating one-way delay even with SSE connected.
    void evaluate('qaReplay.refresh()').catch(() => {});
    await wait(650);
  }
}

try {
  let port = Number(androidPort);
  if (!android) {
    processHandle = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      ['--headless=new','--ignore-certificate-errors','--no-first-run','--mute-audio','--disable-background-networking',
        '--autoplay-policy=no-user-gesture-required','--remote-debugging-port=0','--user-data-dir='+join(work,'browser'),'about:blank'],
      {stdio:'ignore'});
    port = Number((await until(() => readFile(join(work,'browser','DevToolsActivePort'),'utf8'), 'Chrome debug port')).split('\n')[0]);
  }
  const list = await fetch('http://127.0.0.1:' + port + '/json/list').then(value => value.json());
  const page = list.find(value => value.type === 'page');
  assert.ok(page, 'CDP page');
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await once(socket,'open');
  socket.addEventListener('message', event => {
    const {id, result, error} = JSON.parse(event.data);
    const request = pending.get(id);
    if (request) {
      pending.delete(id);
      if (error) request.reject(Error(error.message)); else request.resolve(result);
    }
  });
  await send('Runtime.enable');
  await send('Page.enable');
  if (!android) {
    await send('Page.navigate', {url:base + '/qa'});
    await until(() => evaluate('location.pathname === "/qa" && document.readyState === "complete"'), 'fixture page');
  }

  const config = await evaluate('(' + setup.toString() + ')(' + JSON.stringify(lanes) + ',' + android + ',' + rawClockOffsets + ')', true);
  console.error('Ready ' + config.clients + ' real media elements');
  assert.equal(config.appActive, true);
  const started = Date.now();
  for (const room of state.values()) setRoom(room, { playing:true, position:0 });
  if (startupOutage) {
    await stage('normal', 10000);
    await stage('long-disconnect', 20400);
    resumeTraffic();
    await stage('restored', 10000);
  } else {
    await stage('normal', Math.min(8500, seconds * 300));
    const shouldDecode = sample => sample.filter(row => /^(control|mixed)-.*:(test|peer)$/.test(row.key));
    const playback = await until(async () => {
      void evaluate('qaReplay.refresh()').catch(() => {});
      const sample = await evaluate('qaReplay.snapshot()');
      return (shouldDecode(sample).length === 0 || shouldDecode(sample).some(row => !row.paused && row.p > .2 && row.ready >= 3 && row.ahead > .2)) && sample;
    }, 'same-song media decoded');
    assert.ok(playback.some(row => row.ready >= 3 && row.ahead > .2));
    await stage('wire-jitter', Math.min(16000, seconds * 550));
    step = 'clock-replay';
    await evaluate('qaReplay.phase("clock-replay")');
    for (let index=0;index<12;index++) {
      const offset = (index % 2 === 0 ? 1 : -1) * (index < 6 ? 240 : 950);
      await evaluate(`qaReplay.inject(${index}, ${offset});`);
      await wait(500);
    }
    await evaluate('qaReplay.inject(12, 0)');
    await stage('clock-recovery', 5500);
    await stage('one-failure', 1400);
    await stage('media-gap', 4200);
    if (rawClockOffsets) await stage('normal', 1500);
    else await stage('media-restored', 5500);
    publish({lo:true, duplicate:true});
    const remaining = started + seconds * 1000 - Date.now();
    if (remaining > 9000) await stage('normal-steady', remaining - 9000);
    await stage('long-disconnect', 6200);
    await stage('restored', 5200);
  }
  for (const room of state.values()) {
    if (room.roomName === 'A') setRoom(room, { playing:false });
  }
  await stage('explicit-shared-pause', 1200);
  const sharedPauseObserved = (await evaluate('qaReplay.snapshot()')).filter(row => /:(test|peer)$/.test(row.key)).every(row => row.paused);
  for (const room of state.values()) {
    if (room.roomName === 'A') setRoom(room, { position:0, current:track(1), playing:true });
  }
  await stage('explicit-new-track', 3300);
  const result = await evaluate('qaReplay.data()');
  const checks = lanes.map(lane => pairedPlayback(result, lane));
  await writeFile(output, JSON.stringify({ sources: ['WAV 128 kb/s', 'FLAC'], seconds: (Date.now()-started)/1000,
    android, ...(startupOutage ? { startupOutage: true } : {}), sharedPauseObserved, checks, server: {counts:counters, wireSamples:Object.fromEntries(measure), splitMedia, windows}, ...result }, null, 2) + '\n');
  assert.ok(checks.every(check => check.valid), 'No paired playback before explicit controls: ' + JSON.stringify(checks));
  console.error('Completed ' + (android ? 'WebView' : 'Chrome') + ' replay');
} catch (error) {
  if (socket?.readyState === 1) {
    const states = await Promise.race([evaluate('window.qaReplay?.snapshot()').catch(() => null), wait(1200)]);
    if (states) console.error(JSON.stringify(states));
    const clientErrors = await Promise.race([evaluate('Object.entries(qaReplay.data().cases).map(([k,v])=>[k,v.errors.slice(-3)])').catch(() => null), wait(1200)]);
    if (clientErrors) console.error(JSON.stringify(clientErrors));
  }
  throw error;
} finally {
  resumeTraffic();
  clearInterval(sampling);
  socket?.close();
  processHandle?.kill();
  for (const session of sessions) session.response.end();
  for (const socket of sockets) socket.destroy();
  if (provider) await new Promise(resolve => provider.close(resolve));
  await new Promise(resolve => server.close(resolve));
  if (processHandle?.exitCode === null) await Promise.race([once(processHandle, 'exit'), wait(2000)]);
  await rm(work, {force:true,recursive:true,maxRetries:3}).catch(() => {});
}
