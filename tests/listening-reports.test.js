import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LocalD1 } from '../server/local-db.js';
import { createHandler } from '../server/api.js';
import { reportPeriod } from '../server/listening-reports.js';
import { ListeningReportsRecorder, outputQuality } from '../public/listening-reports-recorder.js';
import { AudioPlayer } from '../public/audio-player.js';
import { drawReportCard } from '../public/listening-reports.js';

const boundary = Date.UTC(2026, 11, 31, 16);
const endpoint = '/api/listening-reports';
const event = (start, end, extra = {}) => ({ start: boundary + start, end: boundary + end,
  track: 'mock:a', title: '测试甲', artist: '作者甲', album: '专辑甲', source: 'qq',
  mode: 'solo', quality: 'lossless', ...extra });

async function fixture(t, start = boundary) {
  const DB = new LocalD1({ dbPath: ':memory:' });
  t.after(() => DB.close());
  let now = start - 60000;
  const handler = createHandler({ now: () => now });
  async function request(path, cookie, data, origin = 'https://listen.test') {
    const response = await handler(new Request('https://listen.test' + path, {
      method: data ? 'POST' : 'GET', headers: { ...(cookie ? { Cookie: cookie } : {}),
        ...(data ? { 'Content-Type': 'application/json', Origin: origin } : {}) },
      ...(data ? { body: JSON.stringify(data) } : {}),
    }), { DB, ALLOWED_USERNAMES: '甲一,乙二' });
    return { status: response.status, data: await response.json(),
      cookie: response.headers.getSetCookie().map(s => s.split(';')[0]).join('; ') };
  }
  const login = async (username = '甲一') => (await request('/api/login', null, { username })).cookie;
  const a = await login(), b = await login(), other = await login('乙二');
  const post = (body, cookie = a) => request(endpoint, cookie, { username: '甲一', ...body });
  const enable = async () => {
    const result = await request(endpoint + '?settings=1', a);
    assert.equal(result.status, 200);
    assert.equal(result.data.enabledAt, now);
    assert.ok(result.data.revision);
    now += 120000;
    return result.data.revision;
  };
  const get = async (period, cookie = a) => (await request(endpoint + '?period=' + period, cookie)).data.report;
  return { enable, a, b, other, post, request, get, advance: ms => { now += ms; } };
}

test('only the session owner can read, enable or upload, missing and invalid parameters fail closed', async t => {
  const f = await fixture(t);
  assert.equal((await f.request(endpoint + '?period=2026')).status, 401);
  for (const suffix of ['', '?period=2026-13', '?period=2028', '?period=2026-00']) {
    assert.equal((await f.request(endpoint + suffix, f.a)).status, 400);
  }
  assert.equal((await f.request(endpoint, f.a, { action: 'enable', revision: '', username: '甲一' }, 'https://foreign.test')).status, 403);
  assert.equal((await f.post({ action: 'enable', revision: '' }, f.other)).status, 409);
  const revision = await f.enable();
  assert.equal((await f.post({ action: 'record', revision, rows: [event(-100000, -60000)] })).status, 400);
  for (const rows of [null, [], [null], [event(-90000000, -89999000)], [event(12000, 13000, { mode: null })],
    [event(12000, 13000, { quality: 'auto' })], [event(12000, 90000)], [event(200, 100)], [event(0, 400), event(200, 500)]]) {
    assert.equal((await f.post({ action: 'record', revision, rows })).status, 400);
  }
  assert.equal((await f.get('2026')).ms, 0);
});

test('Beijing year split, simultaneous clients, replays, actual quality, missing metadata and room duration', async t => {
  const f = await fixture(t), revision = await f.enable();
  const write = (rows, cookie) => f.post({ action: 'record', revision, rows }, cookie);
  const original = event(-5000, 5000, { mode: 'room' });
  assert.equal((await write([original])).status, 200);
  await write([original], f.b);
  await write([event(0, 8000, { track: 'mock:b', title: '测试乙', album: '', artist: '', quality: 'unknown', mode: 'room' })], f.b);
  await write([event(8000, 14000, { quality: 'lossy', source: 'netease' }), event(14000, 17000, { restart: true })]);
  assert.equal((await f.get('2026-12')).ms, 5000);
  const r = await f.get('2027');
  assert.equal(r.ms, 17000);
  assert.equal(r.room, 8000);
  assert.equal(r.longestRoom.ms, 8000);
  assert.equal(r.lossless, 8000);
  assert.equal(r.unknown, 3000);
  assert.equal(r.repeat.plays, 3);
  assert.equal(r.songs, 2);
  assert.equal(r.artistCount, 1);
  assert.equal(r.albumCount, 1);
  assert.equal(r.discoveryCount, 0);
  assert.equal(r.hours[0], r.ms);
  assert.equal(r.months[0], r.ms);
  assert.equal(r.sources.length, 2);
  assert.equal((await f.get('2027-01')).ms, r.ms);
  assert.equal((await f.get('2027&username=甲一', f.other)).ms, 0);
  assert.equal(reportPeriod('2027', boundary).from, boundary);
  assert.equal(reportPeriod('2024-02', boundary).to - reportPeriod('2024-02', boundary).from, 29 * 86400000);
});

test('pause invalidates in-flight writes, rename follows account, clear removes history', async t => {
  const f = await fixture(t), revision = await f.enable();
  const batch = { action: 'record', revision, rows: [event(0, 5000)] };
  assert.equal((await f.post(batch)).status, 200);
  const pause = await f.post({ action: 'pause', revision });
  assert.equal(pause.data.enabledAt, null);
  assert.equal((await f.post(batch, f.b)).status, 409);
  assert.equal((await f.request('/api/profile/name', f.a, { username: '改名甲' })).status, 200);
  assert.equal((await f.get('2027')).ms, 5000);
  assert.equal((await f.post({ action: 'clear', username: '改名甲', revision: pause.data.revision })).status, 200);
  assert.equal((await f.get('2027')).ms, 0);
});

test('real player observation excludes seek, stalled output, mute, pause and queued-only playback', () => {
  const state = { currentId: 'test', current: { id: 'test', title: '声音', platform: 'qq' }, connected: true,
    volume: 1, serverNow: boundary, playing: true, playbackScope: 'solo' };
  const events = [];
  const player = Object.assign(Object.create(AudioPlayer.prototype), {
    _currentId: 'test', _url: 'local', _kind: 'full', _status: { state: 'playing' },
    _monotonicNow: () => 1000, _readPlaybackState: () => state, _observeRoomTail() {},
    audio: { readyState: 4, currentTime: 0, playbackRate: 1, volume: 1 },
    client: { addListeningTime() {}, listeningReports: { record: (seconds, data) => events.push({ seconds, data }) } },
  });
  const tick = seconds => {
    player.audio.currentTime += seconds;
    player._observeTime();
    if (player._listeningSample) player._listeningSample.observedAt -= 1000;
  };
  tick(0);
  tick(0);
  tick(50);
  for (const key of ['seeking', 'muted', 'paused']) {
    player.audio[key] = true;
    tick(1);
    player.audio[key] = false;
    tick(1);
  }
  for (const key of ['muted', 'localRoomPaused', 'scopeChanging']) {
    state[key] = true;
    tick(1);
    state[key] = false;
    tick(1);
  }
  player.audio.volume = 0;
  tick(1);
  player.audio.volume = 1;
  tick(1);
  assert.equal(events.length, 0);
  player._resolvedPlatform = 'netease';
  player._quality = { lossless: true };
  tick(1);
  tick(1);
  assert.equal(events.length, 1);
  assert.equal(events[0].seconds, 1);
  assert.equal(events[0].data.source, 'netease');
  assert.equal(events[0].data.quality, 'lossless');
  assert.equal(outputQuality(null), 'unknown');
});

test('recorder batches, retries and drops pending details on user switch', async () => {
  const calls = [];
  let retry = true;
  const recorder = new ListeningReportsRecorder(async (_, { body }) => {
    if (body) {
      calls.push(body);
      if (retry) { retry = false; throw Error('offline'); }
    }
    return { username: '甲', revision: 'one', enabledAt: boundary };
  }, () => boundary + 5000);
  recorder.reset('甲');
  await recorder.settings();
  const sample = { track: { id: 'test', title: '测试', url: 'private' }, mode: 'solo', quality: 'unknown', source: 'qq' };
  for (const i of [1, 2, 3]) recorder.record(1, { ...sample, end: boundary + i * 1000 });
  recorder.finishTrack('test');
  recorder.record(1, { ...sample, end: boundary + 4000 });
  await recorder.flush();
  await recorder.flush(true);
  assert.deepEqual(calls[0], calls[1]);
  assert.equal(calls[0].rows.length, 2);
  assert.equal(calls[0].rows[0].end, boundary + 3000);
  assert.equal(JSON.stringify(calls).includes('private'), false);
  recorder.record(1, { ...sample, end: boundary + 5000 });
  recorder.reset('乙');
  assert.equal(recorder.rows.length, 0);
});

test('local card renders aggregates without names, track titles, artists, sessions or room identifiers', () => {
  const lines = [];
  const ctx = new Proxy({ fillText: text => lines.push(text), createLinearGradient: () => ({ addColorStop() {} }) },
    { get: (obj, key) => obj[key] || (() => {}) });
  const canvas = { getContext: () => ctx };
  drawReportCard(canvas, '2026-12', { ms: 123000, days: 2, songs: 3,
    username: 'PRIVATE', tracks: [{ label: 'PRIVATE', artist: 'PRIVATE' }], room: 'PRIVATE', session: 'PRIVATE' });
  assert.equal(canvas.width, 1080);
  assert.ok(lines.length >= 4);
  assert.doesNotMatch(lines.join(''), /PRIVATE/);
});

test('network batch order, partial overlaps, stale backlog, calendar cuts and revision changes', async t => {
  const f = await fixture(t), revision = await f.enable();
  const post = rows => f.post({ action: 'record', revision, rows });
  await Promise.all([
    post([event(5000, 12000, { source: 'unsupported' })]),
    post([event(0, 15000, { mode: 'room' })]),
    post([event(12000, 20000, { source: 'qq' })]),
  ]);
  const report = await f.get('2027');
  assert.equal(report.ms, 20000);
  assert.equal(report.plays, 1);
  assert.equal(report.tracks[0].ms, 20000);
  assert.equal(report.sources.reduce((sum, row) => sum + row.ms, 0), report.ms);
  assert.equal((await post([event(0, 1000, { track: 'https://example.invalid/private' })])).status, 400);
  f.advance(86400000);
  assert.equal((await post([event(0, 1000)])).status, 400);
  assert.equal((await f.get('2027')).ms, 20000);
  const updated = await f.post({ action: 'clear', revision });
  assert.equal(updated.status, 200);
  assert.equal((await post([event(86400000, 86401000)])).status, 409);
  assert.equal((await f.get('2027')).ms, 0);
});

test('loaded and in-flight account reports never reach a different session', async () => {
  let release;
  const recorder = new ListeningReportsRecorder(async path => {
    if (path.includes('settings')) return { username: 'A', revision: 'v1', enabledAt: boundary };
    return new Promise(resolve => { release = resolve; });
  }, () => boundary);
  recorder.reset('A');
  await recorder.settings();
  const read = recorder.read('2026');
  await new Promise(resolve => setImmediate(resolve));
  recorder.reset('B');
  release({ username: 'A', revision: 'v1', report: { personal: true } });
  await assert.rejects(read);
  assert.equal(recorder.enabledAt, null);
  await assert.rejects(recorder.settings());
});

test('UTF-8 payload fits local gateway, metadata allowlist excludes playback and room secrets', async () => {
  let size = 0;
  const recorder = new ListeningReportsRecorder(async (_, { body }) => {
    if (body) {
      size = Buffer.byteLength(JSON.stringify(body));
      assert.ok(size < 12000);
      assert.doesNotMatch(JSON.stringify(body), /PRIVATE/);
    }
    return { username: 'A', revision: '01', enabledAt: boundary };
  }, () => boundary + 35000);
  recorder.reset('A');
  await recorder.settings();
  const long = '甲'.repeat(180);
  for (let i = 0; i < 31; i++) {
    recorder.record(1, { track: { id: String(i), title: long, album: long, artist: long, cover: 'PRIVATE' },
      mode: 'room', quality: 'unknown', source: 'qq', end: boundary + 1000 + i * 1000, room: 'PRIVATE' });
  }
  while (recorder.rows.length) await recorder.flush(true);
  assert.ok(size > 0);
});

test('ordinary midnight splits Beijing day and month regardless of host zone, deduplicates retries', async t => {
  const midnight = Date.UTC(2027, 1, 28, 16);
  const f = await fixture(t, midnight), revision = await f.enable();
  const rows = [event(midnight - boundary - 4000, midnight - boundary + 6000, { mode: 'room' })];
  for (const cookie of [f.b, f.a]) {
    assert.equal((await f.post({ action: 'record', revision, rows }, cookie)).status, 200);
  }
  const feb = await f.get('2027-02'), mar = await f.get('2027-03'), year = await f.get('2027');
  assert.equal(feb.hours[23], 4000);
  assert.equal(mar.hours[0], 6000);
  assert.equal(feb.peak.date, '2027-02-28');
  assert.equal(mar.peak.date, '2027-03-01');
  assert.equal(mar.ms + feb.ms, year.ms);
  assert.equal(year.ms, 10000);
  assert.equal(year.days, 2);
  assert.equal(year.plays, 1);
  assert.equal(year.longestRoom.ms, 10000);
  assert.equal(year.months[1], feb.ms);
  assert.equal(year.months[2], mar.ms);
  assert.equal(mar.discoveryCount, 0);
});

test('default recording starts at first sync and never reactivates explicit pause or clear', async t => {
  const f = await fixture(t);
  const revision = await f.enable();
  const settings = async () => (await f.request(endpoint + '?settings=1', f.b)).data;
  assert.equal((await settings()).revision, revision);
  assert.equal((await f.post({ action: 'record', revision, rows: [event(0, 2000)] })).status, 200);
  const paused = await f.post({ action: 'pause', revision });
  assert.equal((await settings()).enabledAt, null);
  assert.equal((await f.get('2027')).ms, 2000);
  const resumed = await f.post({ action: 'enable', revision: paused.data.revision });
  assert.ok(resumed.data.enabledAt);
  const cleared = await f.post({ action: 'clear', revision: resumed.data.revision });
  assert.equal(cleared.status, 200);
  assert.equal((await settings()).enabledAt, null);
  assert.equal((await f.get('2027')).ms, 0);
  assert.equal((await settings()).enabledAt, null);
  assert.ok((await f.request(endpoint + '?settings=1', f.other)).data.enabledAt);
});
