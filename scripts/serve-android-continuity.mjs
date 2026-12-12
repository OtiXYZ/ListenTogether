// Only for build-android-playback-fixture.sh. Usage:
// node scripts/serve-android-continuity.mjs <QA-directory> [song-seconds]
// Run verify-android-session.mjs to sign in, then verify-android-background.mjs.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { request } from 'node:http';
import { createServer } from 'node:https';
import { join } from 'node:path';
import { createLocalServer } from '../server/local-server.js';
import { createHandler } from '../server/api.js';

const [directory, seconds = '90'] = process.argv.slice(2);
assert.ok(directory);
assert.ok(Number.isInteger(+seconds) && +seconds >= 15 && +seconds <= 600);
const duration = +seconds;
const key = await readFile(join(directory, 'fixture.key'));
const cert = await readFile(join(directory, 'fixture.crt'));
const fixture = 'http://127.0.0.1:45201';
const android = 'https://127.0.0.1:4197';
const platforms = ['netease', 'qq', 'bilibili'];
const songs = platform => Array.from({ length: 12 }, (_, i) => {
  const sourceId = platform === 'qq' ? '003audit' + String(i).padStart(4, '0') : String(48101 + i);
  return { platform, sourceId, id: platform + ':' + sourceId, duration,
    title: '巡检曲目 ' + (i + 1), artist: '隔离试听', cover: '' };
});

function tone(hz) {
  const rate = 8000;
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
    if (i % rate < rate * .12) bytes.writeInt16LE(Math.round(650 * Math.sin(2 * Math.PI * hz * i / rate)), 44 + i * 2);
  }
  return bytes;
}

const waves = [tone(220), tone(262)];
const handler = createHandler({
  requireAccountPassword: true,
  searchTracks: async (_, { platform }) => {
    const selected = platform === 'all' ? platforms : [platform];
    return { tracks: selected.flatMap(songs), platforms: selected.map(name => ({ platform: name, state: 'ok', total: 12 })) };
  },
  homeCharts: async platform => songs(platform).slice(0, 10),
  homeDaily: async platform => ({ status: 'ready', tracks: songs(platform) }),
  similarTracks: async () => songs('netease'),
  fetchLyrics: async () => ({ lrc: '[00:00.00]隔离试听' }),
  resolveTrack: async track => ({
    kind: 'full', expiresAt: Date.now() + 900_000,
    url: android + '/music/tone-' + (parseInt(track.id.slice(-1), 10) % 2) + '.wav',
    quality: { level: 'standard', format: 'WAV', bitrate: 128000 },
  }),
});
const app = createLocalServer({
  dbPath: ':memory:', handler,
  env: { PUBLIC_ORIGIN: fixture, HOMEPAGE: 'music.html', CLIENT_DIAGNOSTICS: { write() {} } },
});
const [handleRequest] = app.server.listeners('request');
app.server.removeListener('request', handleRequest);
let offline = false;
app.server.on('request', (incoming, response) => {
  const url = new URL(incoming.url, fixture);
  if (incoming.method === 'POST' && url.pathname === '/audit-offline-server') {
    offline = url.searchParams.get('unavailable') === '1';
    return response.writeHead(204).end();
  }
  if (offline) return response.writeHead(503).end();
  if (url.pathname === '/api/audit-mobile-check') return response.writeHead(204).end();
  const index = /^\/tone-([01])\.wav$/.exec(url.pathname)?.[1];
  if (!index) return handleRequest(incoming, response);
  const wave = waves[index];
  const range = /^bytes=(\d+)-(\d*)$/.exec(incoming.headers.range || '');
  const start = Number(range?.[1] || 0);
  const end = range?.[2] ? Math.min(wave.length - 1, Number(range[2])) : wave.length - 1;
  if (start > end) return response.writeHead(416, { 'Content-Range': 'bytes */' + wave.length }).end();
  const headers = { 'Content-Type': 'audio/wav', 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1 };
  if (range) headers['Content-Range'] = `bytes ${start}-${end}/${wave.length}`;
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
await app.listen(45201, '127.0.0.1');
tls.listen(4197, '127.0.0.1', () => console.log('Isolated Android playback fixture ready'));
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
  tls.close();
  tls.closeAllConnections();
  void app.close();
});
