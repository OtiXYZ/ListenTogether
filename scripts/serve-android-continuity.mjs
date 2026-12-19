// Only for build-android-playback-fixture.sh. Usage:
// node scripts/serve-android-continuity.mjs <QA-directory> [song-seconds]
// Run verify-android-session.mjs to sign in, then verify-android-background.mjs.
// TONGPIN_QA_STARTUP_OUTAGE=1 with verify-android-room.mjs holds media and
// the second resolve on just the phone until room reads become available.
// Optional TONGPIN_QA_AUDIO=wav44 or aac selects 44.1 kHz WAV or AAC (macOS afconvert).
// TONGPIN_QA_DRAIN=open|hung with wav44 and one double outage per server:
// stop the original stream near 38.7 s. After the second reconnect, the
// original connection either resumes or remains silent. Fresh reads work.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLocalServer } from '../server/local-server.js';
import { createHandler } from '../server/api.js';
import { observeTransitions } from './qa/android-transitions.mjs';

const [directory, seconds = '90'] = process.argv.slice(2);
assert.ok(directory);
assert.ok(Number.isInteger(+seconds) && +seconds >= 15 && +seconds <= 600);
const duration = +seconds;
const aac = process.env.TONGPIN_QA_AUDIO === 'aac';
const rate = aac || process.env.TONGPIN_QA_AUDIO === 'wav44' ? 44100 : 8000;
const extension = aac ? 'm4a' : 'wav';
const key = await readFile(join(directory, 'fixture.key'));
const cert = await readFile(join(directory, 'fixture.crt'));
const fixture = 'http://127.0.0.1:45201';
const android = 'https://127.0.0.1:4197';
const platforms = ['netease', 'qq', 'bilibili'];
const trackList = (platform, length) => Array.from({ length }, (_, i) => {
  const sourceId = platform === 'qq' ? '003audit' + String(i).padStart(4, '0') : String(48101 + i);
  return { platform, sourceId, id: platform + ':' + sourceId, duration,
    title: '巡检曲目 ' + (i + 1), artist: '隔离试听', cover: '' };
});
const songs = platform => trackList(platform, 12);

function tone(hz) {
  const continuous = process.env.TONGPIN_QA_CONTINUOUS === '1';
  const bytes = Buffer.alloc(44 + rate * 2 * duration);
  bytes.write('RIFF');
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(bytes.length - 44, 40);
  for (let i = 0; i < rate * duration; i++) {
    if (continuous || i % rate < rate * .12) bytes.writeInt16LE(Math.round(650 * Math.sin(2 * Math.PI * hz * i / rate)), 44 + i * 2);
  }
  return bytes;
}

async function encode(hz) {
  const samples = tone(hz);
  if (!aac) return samples;
  const work = await mkdtemp(join(tmpdir(), 'tongpin-android-tone-'));
  try {
    const input = join(work, 'samples.wav'), output = join(work, 'samples.m4a');
    await writeFile(input, samples);
    execFileSync('/usr/bin/afconvert', ['-f', 'm4af', '-d', 'aac', input, output]);
    return await readFile(output);
  } finally { await rm(work, { recursive: true, force: true }); }
}
const waves = [await encode(220), await encode(262)];
const handler = createHandler({
  requireAccountPassword: true,
  searchTracks: async (_, { platform }) => {
    const selected = platform === 'all' ? platforms : [platform];
    return { tracks: selected.flatMap(songs), platforms: selected.map(name => ({ platform: name, state: 'ok', total: 12 })) };
  },
  homeCharts: async platform => songs(platform).slice(0, 10),
  homeDaily: async platform => ({ status: 'ready', tracks: songs(platform) }),
  similarTracks: async () => songs('netease'),
  importPlaylist: async input => {
    assert.ok(input.endsWith('48101'));
    const tracks = trackList('netease', 45);
    return { platform: 'netease', id: '48101', title: '含 45 首的验收歌单', tracks, total: tracks.length, partial: false };
  },
  fetchLyrics: async () => ({ lrc: '[00:00.00]隔离试听' }),
  resolveTrack: async track => {
    const index = Number(track.id.at(-1)) % 2;
    return {
      kind: 'full', expiresAt: Date.now() + 900_000,
      url: android + '/music/tone-' + index + '.' + extension,
      quality: { level: 'standard', format: aac ? 'AAC' : 'WAV', bitrate: aac ? Math.round(waves[index].length * 8 / duration) : rate * 16 },
    };
  },
});
const app = createLocalServer({
  dbPath: ':memory:', handler,
  env: { PUBLIC_ORIGIN: fixture, HOMEPAGE: 'music.html', CLIENT_DIAGNOSTICS: { write() {} } },
});
const transitions = process.env.TONGPIN_QA_CONTINUOUS === '1' && await observeTransitions(app.db);
const [handleRequest] = app.server.listeners('request');
app.server.removeListener('request', handleRequest);
let offline = false;
let deviceOnly = false;
const deviceStreams = new Set();
const drain = process.env.TONGPIN_QA_DRAIN;
const startup = process.env.TONGPIN_QA_STARTUP_OUTAGE === '1';
if (startup) assert.ok(!drain && !transitions && duration >= 60);
const blocked = new Set();
const startupTrace = { resolves: [], media: [] };
let blockSource = false;
function untilRelease(response, finish) {
  blocked.add(finish);
  response.once('close', () => blocked.delete(finish));
}
if (drain) assert.ok(['open', 'hung'].includes(drain) && !aac && rate === 44100 && duration >= 120);
const edge = 44 + Math.round(38.68 * rate) * 2;
const waiting = new Set();
let reconnected = 0;
app.server.on('request', (incoming, response) => {
  const url = new URL(incoming.url, fixture);
  if (startup && url.pathname === '/audit-startup') {
    if (incoming.method === 'POST') {
      blockSource = url.searchParams.get('hold') === '1';
      if (!blockSource) {
        offline = false;
        startupTrace.released = Date.now();
        for (const finish of blocked) finish();
        blocked.clear();
      }
    }
    return response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      .end(JSON.stringify(startupTrace));
  }
  if (transitions && incoming.method === 'GET' && url.pathname === '/audit-advances') {
    return transitions().then(rows => response.writeHead(200, {
      'content-type': 'application/json', 'cache-control': 'no-store',
    }).end(JSON.stringify(rows)), () => response.writeHead(500).end());
  }
  if (incoming.method === 'POST' && url.pathname === '/audit-offline-server') {
    if (drain && offline && url.searchParams.get('unavailable') === '0' && ++reconnected === 2) {
      console.log('Available', Date.now(), drain, waiting.size);
      if (drain === 'open') for (const finish of waiting) finish();
    }
    offline = url.searchParams.get('unavailable') === '1';
    deviceOnly = url.searchParams.get('target') === 'device';
    if (offline && deviceOnly) for (const stream of deviceStreams) stream.destroy();
    return response.writeHead(204).end();
  }
  // The optional desktop witness in verify-android-room.mjs stays online.
  const device = incoming.headers['x-tongpin-qa-peer'] !== 'desktop';
  if (startup && device && url.pathname === '/api/resolve' && incoming.method === 'GET') {
    startupTrace.resolves.push({ at: Date.now(), held: blockSource && startupTrace.resolves.length > 0 });
    if (startupTrace.resolves.at(-1).held) {
      return untilRelease(response, () => { if (!response.destroyed) handleRequest(incoming, response); });
    }
  }
  if (offline && (!deviceOnly || device)) return response.writeHead(503).end();
  if (device && url.pathname === '/api/room/events') {
    deviceStreams.add(response);
    response.once('close', () => deviceStreams.delete(response));
  }
  if (url.pathname === '/api/audit-mobile-check') return response.writeHead(204).end();
  const index = /^\/tone-([01])\.(?:wav|m4a)$/.exec(url.pathname)?.[1];
  if (!index || !url.pathname.endsWith('.' + extension)) return handleRequest(incoming, response);
  const wave = waves[index];
  const range = /^bytes=(\d+)-(\d*)$/.exec(incoming.headers.range || '');
  const start = Number(range?.[1] || 0);
  const end = range?.[2] ? Math.min(wave.length - 1, Number(range[2])) : wave.length - 1;
  if (start > end) return response.writeHead(416, { 'Content-Range': 'bytes */' + wave.length }).end();
  const headers = { 'Content-Type': aac ? 'audio/mp4' : 'audio/wav', 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1 };
  if (range) headers['Content-Range'] = `bytes ${start}-${end}/${wave.length}`;
  if (startup && device && incoming.method === 'GET') {
    startupTrace.media.push({ at: Date.now(), held: blockSource });
    if (blockSource) {
      response.writeHead(range ? 206 : 200, headers);
      response.flushHeaders();
      return untilRelease(response, () => {
        if (!response.destroyed) response.end(wave.subarray(start, end + 1));
      });
    }
  }
  if (drain && incoming.method === 'GET') {
    const hold = reconnected < 2 && end >= edge;
    console.log('Audio', Date.now(), index, start, end, hold ? 'partial' : 'full');
    if (hold) {
      response.writeHead(range ? 206 : 200, headers);
      if (start < edge) response.write(wave.subarray(start, edge));
      else response.flushHeaders();
      const finish = () => {
        if (!response.destroyed) response.end(wave.subarray(Math.max(start, edge), end + 1));
      };
      waiting.add(finish);
      response.once('close', () => waiting.delete(finish));
      return;
    }
  }
  response.writeHead(range ? 206 : 200, headers).end(incoming.method === 'HEAD' ? undefined : wave.subarray(start, end + 1));
});

// Same /music/ path and trust root as the test WebView. Only loopback hosts.
const tls = createServer({ key, cert }, (incoming, outgoing) => {
  if (incoming.headers.host !== '127.0.0.1:4197' || !incoming.url.startsWith('/music/')) return outgoing.writeHead(404).end();
  const headers = { ...incoming.headers, host: '127.0.0.1:45201' };
  if (headers.origin === android) headers.origin = fixture;
  if (headers.referer?.startsWith(android + '/music/')) headers.referer = headers.referer.replace(android + '/music', fixture);
  const exchange = request({ hostname: '127.0.0.1', port: 45201, path: incoming.url.slice(6),
    method: incoming.method, headers }, response => {
    const pass = { ...response.headers };
    if (pass['set-cookie']) pass['set-cookie'] = pass['set-cookie'].map(c => c.replace(' Path=/;', ' Path=/music/;') + '; Secure');
    if (pass['access-control-allow-origin'] === fixture) pass['access-control-allow-origin'] = android;
    outgoing.writeHead(response.statusCode, pass);
    response.pipe(outgoing);
  });
  exchange.on('error', () => {
    if (!outgoing.headersSent) outgoing.writeHead(502);
    outgoing.end();
  });
  outgoing.on('close', () => exchange.destroy());
  incoming.pipe(exchange);
});
// A backgrounded WebView can keep a half-open TLS handshake alive after
// disconnecting the last response. Close only this fixture's sockets.
const sockets = new Set();
tls.on('connection', socket => {
  sockets.add(socket);
  socket.once('close', () => sockets.delete(socket));
});
await app.listen(45201, '127.0.0.1');
tls.listen(4197, '127.0.0.1', () => console.log('Isolated Android playback fixture ready'));
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
  tls.close();
  tls.closeAllConnections();
  for (const socket of sockets) socket.destroy();
  void app.close();
});
