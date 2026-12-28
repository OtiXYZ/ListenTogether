import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, symlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { request as httpRequest, createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createHandler } from '../server/api.js';
import { PLAYBACK_FEEDBACK_PATH } from '../server/client-diagnostics.js';
import { createLocalServer } from '../server/local-server.js';
import { RoomClient } from '../public/room-client.js';
import { PlaybackDiagnostics, DIAGNOSTICS_INTERVAL } from '../public/playback-diagnostics.js';

const track = sourceId => ({ id: `netease:${sourceId}`, platform: 'netease', sourceId: String(sourceId), title: `测试歌曲 ${sourceId}`, artist: '测试歌手', album: '测试专辑', duration: 180, cover: '' });
const testHandler = now => createHandler({
  now,
  importPlaylist: async () => ({ platform: 'netease', id: '123', title: '本地测试歌单', tracks: [track(1), track(2)], total: 2, partial: false }),
  resolveTrack: async song => ({ url: `https://m10.music.126.net/local-test/${song.sourceId}.mp3`, kind: 'full', expiresAt: Date.now() + 60_000 }),
});

async function fixture(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'tongpin-local-'));
  const publicRoot = join(directory, 'public');
  await mkdir(publicRoot);
  await writeFile(join(publicRoot, 'index.html'), '<!doctype html><title>fallback</title>');
  await writeFile(join(publicRoot, 'local.html'), '<!doctype html><title>local listening</title>');
  await writeFile(join(publicRoot, 'sample.wav'), Buffer.from('RIFF-local-range-fixture'));
  await writeFile(join(directory, 'private.txt'), 'private server data');
  await symlink(join(directory, 'private.txt'), join(publicRoot, 'outside.txt'));
  const dbPath = join(directory, 'state', 'room.sqlite');
  let app;
  let origin;
  async function start() {
    app = createLocalServer({ dbPath, publicRoot, handler: testHandler(), eventInterval: 40, keepaliveInterval: 60, ...options, env: { ALLOWED_USERNAMES: '柠七,叶舟,丰年听雨,奶冻', ...options.env } });
    const address = await app.listen(0, '127.0.0.1');
    origin = `http://127.0.0.1:${address.port}`;
  }
  await start();
  t.after(async () => { await app.close(); await rm(directory, { recursive: true, force: true }); });
  const request = async (path, { method = 'GET', cookie, data, headers = {} } = {}) => {
    const response = await fetch(`${origin}${path}`, {
      method,
      headers: { ...(cookie ? { Cookie: cookie } : {}), ...(data === undefined ? {} : { 'Content-Type': 'application/json', Origin: origin }), ...headers },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    });
    return { response, status: response.status, data: await response.json() };
  };
  const login = async username => {
    const result = await request('/api/login', { method: 'POST', data: { username } });
    assert.equal(result.status, 200, JSON.stringify(result.data));
    return result.response.headers.get('set-cookie').split(';')[0];
  };
  const action = (cookie, data) => request('/api/room', { method: 'POST', cookie, data });
  return {
    request, login, action, publicRoot,
    get origin() { return origin; },
    get app() { return app; },
    async restart() { await app.close(); await start(); },
  };
}

async function events(t, url, cookie, headers = {}) {
  const controller = new AbortController();
  const response = await fetch(url, { headers: { Cookie: cookie, Accept: 'text/event-stream', ...headers }, signal: controller.signal });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^text\/event-stream/);
  assert.equal(response.headers.get('access-control-allow-origin'), null);
  const reader = response.body.getReader();
  const received = [];
  const pending = new Set();
  let ended = false;
  const pump = (async () => {
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      while (true) {
        const result = await reader.read();
        if (result.done) break;
        buffer += decoder.decode(result.value, { stream: true });
        let boundary;
        while ((boundary = buffer.indexOf('\n\n')) >= 0) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          const type = /^event: (.+)$/m.exec(frame)?.[1];
          const data = /^data: (.+)$/m.exec(frame)?.[1];
          if (!type || !data) continue;
          const event = { type, data: JSON.parse(data) };
          received.push(event);
          for (const waiter of pending) {
            if (waiter.predicate(event)) { pending.delete(waiter); clearTimeout(waiter.timer); waiter.resolve(event); }
          }
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    } finally { ended = true; }
  })();
  const close = async () => {
    controller.abort();
    await reader.cancel().catch(() => {});
    await pump;
    for (const waiter of pending) { clearTimeout(waiter.timer); waiter.reject(new Error('Event stream closed')); }
    pending.clear();
  };
  t.after(close);
  return {
    received, close, finished: pump,
    get ended() { return ended; },
    next(predicate, timeout = 3000) {
      const existing = received.find(predicate);
      if (existing) return Promise.resolve(existing);
      return new Promise((resolve, reject) => {
        const waiter = { predicate, resolve, reject };
        waiter.timer = setTimeout(() => { pending.delete(waiter); reject(new Error('Timed out waiting for room event')); }, timeout);
        pending.add(waiter);
      });
    },
  };
}

test('authenticated diagnostics use the HTTP size budget, private files and no SQLite writes', async t => {
  const f = await fixture(t);
  const payload = {
    clientId: randomUUID(), batchId: randomUUID(), client: { surface: 'android' },
    events: Array.from({ length: 64 }, (_, id) => ({ id, time: Date.now(), type: 'media-waiting',
      data: { currentTime: id, expectedPosition: id + .1, bufferedAhead: 0, drift: .1,
        readyState: 2, networkState: 2, playbackRate: 1, revision: 1, playbackVersion: 1,
        trackId: 'netease:123', sourceHost: 'm10.music.126.net', paused: false, connected: true } })),
    cookie: 'must-not-be-logged',
  };
  assert.ok(Buffer.byteLength(JSON.stringify(payload)) > 12_000);
  assert.equal((await f.request('/api/diagnostics', { method: 'POST', data: payload })).status, 401);
  const cookie = await f.login('柠七');
  const before = await f.app.db.prepare('SELECT total_changes() AS count').first('count');
  assert.equal((await f.request('/api/diagnostics', { method: 'POST', cookie, data: payload, headers: { Origin: 'https://foreign.test' } })).status, 403);
  const accepted = await f.request('/api/diagnostics', { method: 'POST', cookie, data: payload });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.data));
  assert.equal(accepted.data.accepted, 64);
  const duplicate = await f.request('/api/diagnostics', { method: 'POST', cookie, data: payload });
  assert.equal(duplicate.data.duplicate, true);
  assert.equal((await f.request('/api/diagnostics', { method: 'POST', cookie, data: { ...payload, extra: 'x'.repeat(32_768) } })).status, 413);
  assert.equal(await f.app.db.prepare('SELECT total_changes() AS count').first('count'), before);
  const directory = join(dirname(f.app.db.path), 'diagnostics');
  const files = await readdir(directory);
  assert.equal(files.length, 1);
  const contents = await readFile(join(directory, files[0]), 'utf8');
  assert.equal(contents.trim().split('\n').length, 1);
  assert.equal(JSON.parse(contents).client.surface, 'android');
  assert.doesNotMatch(contents, /must-not-be-logged/);
  assert.equal((await fetch(`${f.origin}/diagnostics/${files[0]}`)).status, 404);
});

test('explicit playback feedback is private, sanitized and enforces a durable two-minute account interval', async t => {
  const f = await fixture(t);
  const payload = {
    context: { surface: 'web', trackId: 'qq:123', connected: false, token: 'context-secret' },
    failure: { mediaErrorCode: 3, code: 'media-error', time: 123, url: 'failure-secret' },
    events: [{ id: 1, time: 123, type: 'media-error', data: { trackId: 'qq:123', hidden: true, token: 'event-secret' } }],
    user: 'body-user', password: 'payload-secret',
  };
  const report = (cookie, data, headers) => f.request(PLAYBACK_FEEDBACK_PATH, { method: 'POST', cookie, data, headers });
  assert.equal((await report(null, payload)).status, 401);
  const web = await f.login('柠七');
  const android = await f.login('柠七');
  const other = await f.login('叶舟');
  assert.notEqual(web, android);
  assert.equal((await report(web, payload, { Origin: 'https://foreign.test' })).status, 403);
  assert.equal((await report(web, { ...payload, extra: '界'.repeat(11_000) })).status, 413);
  assert.deepEqual((await report(web, { ...payload, failure: { time: -1 } })).data, { error: 'invalid_feedback' });
  assert.deepEqual((await report(web, { ...payload, context: { surface: 'web', trackId: 'https://music.test' } })).data, { error: 'invalid_feedback' });
  assert.deepEqual((await report(web, { ...payload, events: Array(65).fill(payload.events[0]) })).data, { error: 'invalid_feedback' });

  const sent = [
    report(web, payload),
    report(android, { ...payload, context: { ...payload.context, surface: 'android' } }),
  ];
  const results = await Promise.all(sent);
  assert.deepEqual(results.map(result => result.status).sort(), [200, 429]);
  assert.deepEqual(results.find(result => result.status === 200).data, { accepted: true, retryAfter: 120 });
  const limited = results.find(result => result.status === 429);
  assert.equal(limited.data.error, 'feedback_rate_limited');
  assert.equal(Number(limited.response.headers.get('Retry-After')), limited.data.retryAfter);
  assert.ok(limited.data.retryAfter > 0 && limited.data.retryAfter <= 120);
  assert.deepEqual((await report(other, { context: { surface: 'ios' }, events: [] })).data, { accepted: true, retryAfter: 120 });
  await f.restart();
  assert.equal((await report(android, payload)).status, 429);
  const directory = join(dirname(f.app.db.path), 'diagnostics');
  const [file] = await readdir(directory);
  const contents = await readFile(join(directory, file), 'utf8');
  const lines = contents.trim().split('\n').map(JSON.parse);
  assert.equal(lines.length, 2);
  const [first, second] = lines;
  assert.equal(first.kind, 'playback-feedback');
  assert.equal(first.user, '柠七');
  assert.ok(['web', 'android'].includes(first.context.surface));
  assert.deepEqual(first.context, { surface: first.context.surface, trackId: 'qq:123', connected: false });
  assert.deepEqual(first.failure, { mediaErrorCode: 3, code: 'media-error', time: 123 });
  assert.deepEqual(first.events, [{ id: 1, time: 123, type: 'media-error', data: { trackId: 'qq:123', hidden: true } }]);
  assert.equal(second.user, '叶舟');
  assert.deepEqual(second.context, { surface: 'ios' });
  assert.deepEqual(second.events, []);
  assert.doesNotMatch(contents, /secret|body-user|sessionTag/);
  assert.equal((await fetch(`${f.origin}/diagnostics/${file}`)).status, 404);
});

test('web and Android reporters upload through the real diagnostics API at their fifteen-minute boundary', async t => {
  const f = await fixture(t);
  const cookie = await f.login('柠七');
  const directory = join(dirname(f.app.db.path), 'diagnostics');
  const ids = new Set();
  for (const surface of ['web', 'android']) {
    let elapsed = 0;
    let uploads = 0;
    const fetchImpl = (path, options) => {
      if (path === '/api/diagnostics') uploads++;
      return fetch(`${f.origin}${path}`, { ...options, headers: { ...options.headers, Cookie: cookie, Origin: f.origin } });
    };
    const diagnostics = new PlaybackDiagnostics({ enabled: true, consent: () => true, fetchImpl,
      monotonicClock: () => elapsed, surface, eventTarget: null, visibilityTarget: null });
    const client = new RoomClient({ fetchImpl, diagnostics, storage: null, pollInterval: 0,
      eventSourceFactory: null, eventTarget: null, visibilityTarget: null });
    try {
      await client.connect();
      client.reportDiagnostic('media-waiting', { currentTime: 12, bufferedAhead: 0, connected: true });
      elapsed = DIAGNOSTICS_INTERVAL - 1;
      await diagnostics.flush();
      assert.equal(uploads, 0);
      elapsed++;
      assert.equal(await diagnostics.flush(), true);
      assert.equal(uploads, 1);
      ids.add(diagnostics._clientId);
    } finally { client.disconnect(); }
  }
  assert.equal(ids.size, 2);
  const records = [];
  for (const name of await readdir(directory)) {
    const contents = await readFile(join(directory, name), 'utf8');
    records.push(...contents.trim().split('\n').map(line => JSON.parse(line)));
  }
  assert.deepEqual(records.map(record => record.client.surface).sort(), ['android', 'web']);
  assert.ok(records.every(record => record.events.some(event => event.type === 'media-waiting')));
});

test('a hot auth cache observes revocations committed by another SQLite connection', async t => {
  const f = await fixture(t);
  const cookie = await f.login('柠七');
  await f.request('/api/bootstrap', { cookie });
  await f.request('/api/room', { cookie });
  const maintenance = new DatabaseSync(f.app.db.path);
  try { maintenance.prepare('DELETE FROM sessions WHERE username = ?').run('柠七'); }
  finally { maintenance.close(); }
  for (const path of ['/api/playlists', '/api/bootstrap', '/api/room']) {
    assert.equal((await f.request(path, { cookie })).status, 401, path);
  }
});

test('a mounted HTTPS proxy preserves CSRF, Secure scoped cookies, the main UI and authenticated SSE', async t => {
  const origin = 'https://listen.example';
  const headers = { Origin: origin };
  const f = await fixture(t, {
    handler: createHandler({ requireAccountDevice: false }),
    env: { PUBLIC_ORIGIN: origin, COOKIE_PATH: '/music/', SESSION_COOKIE_NAME: 'tongpin_music_sid', HOMEPAGE: 'music.html' },
  });
  // Exercise a real HTTP reverse proxy: browser fetch cannot set the Host header.
  const proxy = createServer((incoming, outgoing) => {
    const upstream = httpRequest(`${f.origin}${incoming.url}`, { method: incoming.method, headers: { ...incoming.headers, host: 'listen.example' } }, response => {
      outgoing.writeHead(response.statusCode, response.headers); response.pipe(outgoing);
    });
    upstream.on('error', () => outgoing.destroy());
    outgoing.on('close', () => upstream.destroy());
    incoming.pipe(upstream);
  });
  await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { proxy.closeAllConnections(); proxy.close(resolve); }));
  const proxyOrigin = `http://127.0.0.1:${proxy.address().port}`;
  const send = async (path, { method = 'GET', cookie, data, headers: extraHeaders = {} } = {}) => {
    const response = await fetch(`${proxyOrigin}${path}`, { method, headers: { ...headers, ...(cookie ? { Cookie: cookie } : {}), ...(data === undefined ? {} : { 'Content-Type': 'application/json' }), ...extraHeaders }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
    return { status: response.status, response, data: await response.json() };
  };
  await writeFile(join(f.publicRoot, 'music.html'), '<!doctype html><title>main music UI</title>');
  assert.match(await (await fetch(proxyOrigin, { headers })).text(), /main music UI/);
  const login = await send('/api/login', { method: 'POST', data: { username: '柠七' }, headers: { 'X-Forwarded-Proto': 'http' } });
  assert.equal(login.status, 200, 'fixed public origin, not a forwarded header, defines HTTPS');
  const setCookie = login.response.headers.get('set-cookie');
  assert.match(setCookie, /^tongpin_music_sid=[a-f0-9]{64}; Path=\/music\/; HttpOnly; SameSite=Lax; Max-Age=\d+; Secure$/);
  const cookie = setCookie.split(';')[0];
  assert.equal((await send('/api/bootstrap', { cookie })).status, 200);
  assert.equal((await send('/api/bootstrap', { cookie: cookie.replace('tongpin_music_sid=', 'tongpin_sid=') })).status, 401);
  const stream = await events(t, `${proxyOrigin}/api/room/events`, cookie, headers);
  assert.equal((await stream.next(event => event.data?.room)).data.room.playing, false);
  const foreign = await send('/api/login', { method: 'POST', data: { username: '柠七' }, headers: { Origin: 'http://listen.example', 'X-Forwarded-Proto': 'https' } });
  assert.equal(foreign.status, 403);
  assert.equal((await fetch(f.origin)).status, 400);
  await stream.close();
  const logout = await send('/api/logout', { method: 'POST', cookie, data: {} });
  assert.match(logout.response.headers.get('set-cookie'), /^tongpin_music_sid=; Path=\/music\/; HttpOnly; SameSite=Lax; Max-Age=0; Secure$/);
});

test('dedicated and legacy hosts use one room with separate login cookies and exact origins', async t => {
  const canonicalOrigin = 'https://otisuki.xyz';
  const directOrigin = 'https://music-direct.otisuki.xyz';
  const f = await fixture(t, {
    handler: createHandler({ requireAccountDevice: false }),
    env: { PUBLIC_ORIGIN: canonicalOrigin, PUBLIC_DIRECT_ORIGIN: directOrigin, PUBLIC_MUSIC_ORIGIN: 'https://music.otisuki.xyz', COOKIE_PATH: '/music/', SESSION_COOKIE_NAME: 'tongpin_music_sid' },
  });
  const proxy = createServer((incoming, outgoing) => {
    const { 'x-test-host': host, ...headers } = incoming.headers;
    const upstream = httpRequest(`${f.origin}${incoming.url}`, { method: incoming.method, headers: { ...headers, host } }, response => {
      outgoing.writeHead(response.statusCode, response.headers);
      response.pipe(outgoing);
    });
    upstream.on('error', () => outgoing.destroy());
    outgoing.on('close', () => upstream.destroy());
    incoming.pipe(upstream);
  });
  await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { proxy.closeAllConnections(); proxy.close(resolve); }));
  const proxyOrigin = `http://127.0.0.1:${proxy.address().port}`;
  const headersFor = origin => ({ 'X-Test-Host': new URL(origin).host, Origin: origin });
  const send = (origin, path, { data, cookie, headers = {} } = {}) => fetch(`${proxyOrigin}${path}`, {
    method: data === undefined ? 'GET' : 'POST',
    headers: { ...headersFor(origin), ...(cookie ? { Cookie: cookie } : {}), ...(data === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  });
  const login = async origin => {
    const response = await send(origin, '/api/login', { data: { username: '柠七' } });
    assert.equal(response.status, 200);
    const cookie = response.headers.get('set-cookie');
    assert.match(cookie, /^tongpin_music_sid=[a-f0-9]{64}; Path=\/music\/; HttpOnly; SameSite=Lax; Max-Age=\d+; Secure$/);
    return cookie.split(';')[0];
  };
  const musicOrigin = 'https://music.otisuki.xyz';
  const newLogin = await send(musicOrigin, '/api/login', { data: { username: '柠七' } });
  assert.equal(newLogin.status, 200);
  assert.match(newLogin.headers.get('set-cookie'), /^tongpin_music_sid=[a-f0-9]{64}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+; Secure$/);
  const musicCookie = newLogin.headers.get('set-cookie').split(';')[0];
  const canonicalCookie = await login(canonicalOrigin);
  assert.notEqual(musicCookie, canonicalCookie);
  assert.equal((await (await send(directOrigin, '/api/session')).json()).user, null);
  const directCookie = await login(directOrigin);
  assert.notEqual(canonicalCookie, directCookie);
  const stream = await events(t, `${proxyOrigin}/api/room/events`, directCookie, headersFor(directOrigin));
  const name = '不同入口的同一个房间';
  const update = await send(canonicalOrigin, '/api/room', { cookie: canonicalCookie, data: { action: 'rename', name } });
  assert.equal(update.status, 200);
  const updatedRoom = (await update.json()).room;
  assert.equal((await stream.next(event => event.data.room?.roomName === name)).data.room.revision, updatedRoom.revision);
  assert.equal((await (await send(directOrigin, '/api/bootstrap', { cookie: directCookie })).json()).room.revision, updatedRoom.revision);

  assert.equal((await (await send(musicOrigin, '/api/bootstrap', { cookie: musicCookie })).json()).room.revision, updatedRoom.revision);
  const musicLogout = await send(musicOrigin, '/api/logout', { cookie: musicCookie, data: {} });
  assert.match(musicLogout.headers.get('set-cookie'), /^tongpin_music_sid=; Path=\/; HttpOnly; SameSite=Lax; Max-Age=0; Secure$/);
  const crossOrigin = { Origin: canonicalOrigin, 'X-Forwarded-Host': new URL(canonicalOrigin).host };
  const rejectedMutation = await send(directOrigin, '/api/room', { cookie: directCookie, data: { action: 'rename', name: '拒绝' }, headers: crossOrigin });
  assert.equal(rejectedMutation.status, 403);
  assert.equal((await send(directOrigin, '/api/room/events', { cookie: directCookie, headers: crossOrigin })).status, 403);
  const spoofedHost = await send(directOrigin, '/api/session', { headers: { 'X-Test-Host': 'unconfigured.example', 'X-Forwarded-Host': new URL(directOrigin).host } });
  assert.equal(spoofedHost.status, 400);
  await stream.close();
});

test('direct host configuration requires a canonical host and an exact, distinct HTTPS origin', () => {
  assert.throws(() => createLocalServer({ env: { PUBLIC_DIRECT_ORIGIN: 'https://music-direct.otisuki.xyz' } }), /Invalid PUBLIC_DIRECT_ORIGIN/);
  for (const directOrigin of ['http://music-direct.otisuki.xyz', 'https://otisuki.xyz', 'https://music-direct.otisuki.xyz/music/', 'https://music-direct.otisuki.xyz?', 'https://user@music-direct.otisuki.xyz']) {
    assert.throws(() => createLocalServer({ env: { PUBLIC_ORIGIN: 'https://otisuki.xyz', PUBLIC_DIRECT_ORIGIN: directOrigin } }), /Invalid PUBLIC_DIRECT_ORIGIN/);
  }
});

test('a saved 500-track NetEase playlist expands in place on refresh and background reimport', async t => {
  const tracks = Array.from({ length: 2_001 }, (_, index) => track(index + 1));
  let count = 500;
  const handler = createHandler({ importPlaylist: async () => ({
    platform: 'netease', id: '123', title: '长歌单', tracks: tracks.slice(0, count), total: tracks.length,
  }) });
  const f = await fixture(t, { handler });
  const cookie = await f.login('柠七');
  const post = (path, data = {}) => f.request(path, { cookie, method: 'POST', data });
  const path = '/api/playlists/import';
  const url = 'netease:123';
  const saved = (await post(path, { url, refreshOnOpen: true })).data.playlist;
  assert.equal(saved.tracks.length, 500);
  const refresh = () => post(`/api/playlists/${saved.id}/refresh`);
  count = 600;
  const short = await refresh();
  assert.equal(short.data.refreshFailed, true);
  assert.equal(short.data.playlist.tracks.length, 500);
  count = tracks.length;
  const updated = await refresh();
  assert.equal(updated.data.refreshFailed, undefined);
  assert.equal(updated.data.playlist.id, saved.id);
  assert.equal(updated.data.playlist.total, 2_001);
  assert.equal(updated.data.playlist.partial, true);
  assert.equal(updated.data.playlist.tracks.length, 2_000);
  assert.equal(updated.data.playlist.tracks[500].id, 'netease:501');
  assert.equal(updated.data.playlist.tracks.at(-1).id, 'netease:2000');

  tracks.pop();
  const submit = await post(path, { url, background: true });
  assert.equal(submit.status, 202);
  let job;
  for (let i = 0; i < 50; i++) {
    [job] = (await f.request(path, { cookie })).data.jobs;
    if (['succeeded', 'failed'].includes(job?.status)) break;
    await delay(20);
  }
  assert.equal(job?.status, 'succeeded');
  assert.equal(job.playlistId, saved.id);
  assert.equal(job.imported, 2_000);
  assert.equal(job.partial, false);
  await f.restart();
  count = 500;
  assert.equal((await post(path, { url })).data.error.code, 'playlist-partial-reimport');
  const { playlists } = (await f.request('/api/playlists', { cookie })).data;
  assert.equal(playlists.length, 1);
  assert.equal(playlists[0].id, saved.id);
  assert.equal(playlists[0].refreshOnOpen, true);
  assert.deepEqual(playlists[0].tracks.map(row => row.id), tracks.map(row => row.id));
});

test('link-only QQ import survives a restart and keeps all tracks under the renamed owner', { timeout: 8000 }, async t => {
  const started = Promise.withResolvers();
  const resumed = Promise.withResolvers();
  const tracks = Array.from({ length: 856 }, (_, index) => ({ ...track(index + 1), platform: 'qq', sourceId: `0000000000${index + 1}` }));
  let attempts = 0;
  let truncated = false;
  const handler = createHandler({ importPlaylist: async (input, { signal }) => {
    assert.equal(input, 'qq:9803720491');
    if (++attempts === 1) {
      const stopped = new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
      started.resolve();
      return stopped;
    }
    resumed.resolve();
    return { platform: 'qq', id: '9803720491', title: '长歌单', tracks: truncated ? tracks.slice(0, 500) : tracks, total: tracks.length };
  } });
  const f = await fixture(t, { handler });
  const alice = await f.login('柠七');
  const bob = await f.login('叶舟');
  const path = '/api/playlists/import';
  const submit = url => f.request(path, { method: 'POST', cookie: alice, data: { url, background: true } });
  const accepted = await submit('https://y.qq.com/n/ryqq_v2/playlist/9803720491?ADTAG=h5_share_playlist');
  assert.equal(accepted.status, 202);
  const id = accepted.data.job.id;
  await started.promise;
  assert.equal((await submit('qq:9803720491')).data.job.id, id);
  assert.deepEqual((await f.request(path, { cookie: bob })).data.jobs, []);
  assert.equal((await f.request('/api/profile/name', { method: 'POST', cookie: alice, data: { username: '大歌单测试' } })).status, 200);

  await f.restart();
  await resumed.promise;
  let job;
  for (let i = 0; i < 50; i++) {
    [job] = (await f.request(path, { cookie: alice })).data.jobs;
    if (job?.status === 'succeeded' || job?.status === 'failed') break;
    await delay(20);
  }
  assert.equal(job?.status, 'succeeded', JSON.stringify(job));
  assert.equal(job.id, id);
  assert.equal(job.imported, 856);
  assert.equal(job.partial, false);
  const { playlists } = (await f.request('/api/playlists', { cookie: alice })).data;
  assert.equal(playlists.length, 1);
  assert.equal(playlists[0].id, job.playlistId);
  assert.deepEqual(playlists[0].tracks.map(song => song.sourceId), tracks.map(song => song.sourceId));
  assert.equal((await f.request('/api/playlists', { cookie: bob })).data.playlists.length, 0);
  assert.equal(attempts, 2);

  truncated = true;
  const retry = await f.request(path, { method: 'POST', cookie: alice, data: { url: 'qq:9803720491' } });
  assert.equal(retry.data.error.code, 'playlist-partial-reimport');
  assert.equal((await f.request('/api/playlists', { cookie: alice })).data.playlists[0].tracks.length, 856);
});

test('two accounts share one authoritative room over HTTP and survive a server restart', async t => {
  const f = await fixture(t);
  const alice = await f.login('柠七');
  const bob = await f.login('叶舟');
  const imported = await f.request('/api/playlists/import', { method: 'POST', cookie: alice, data: { url: 'https://music.163.com/playlist?id=123' } });
  assert.equal(imported.status, 200);
  assert.equal((await f.request('/api/playlists', { cookie: bob })).data.playlists.length, 0);
  assert.equal((await f.action(alice, { action: 'enqueue', trackId: 'netease:1' })).status, 200);
  assert.equal((await f.action(bob, { action: 'play' })).status, 200);
  const seek = await f.action(alice, { action: 'seek', position: 42 });
  assert.equal(seek.status, 200);
  assert.equal((await f.action(bob, { action: 'pause' })).status, 200);
  const before = (await f.request('/api/room', { cookie: bob })).data.room;
  assert.equal(before.current.id, 'netease:1');
  assert.ok(before.position >= 42 && before.position < 44);
  assert.equal(before.playing, false);
  assert.equal(before.members.length, 2);
  await f.restart();
  const restored = await f.request('/api/bootstrap', { cookie: alice });
  assert.equal(restored.status, 200, 'persistent sessions remain valid after restart');
  assert.equal(restored.data.room.current.id, before.current.id);
  assert.equal(restored.data.room.position, before.position);
  assert.equal(restored.data.room.playing, false);
  assert.equal(restored.data.playlists.length, 1);
  assert.equal((await f.request('/api/playlists', { cookie: bob })).data.playlists.length, 0);
});

test('authenticated SSE receives full snapshots and broadcasts seek and pause across accounts', async t => {
  // A long tick interval makes this prove mutations broadcast immediately, without waiting for polling.
  const f = await fixture(t, { eventInterval: 10_000 });
  const alice = await f.login('柠七');
  const bob = await f.login('叶舟');
  await f.request('/api/playlists/import', { method: 'POST', cookie: alice, data: { url: 'netease:123' } });
  await f.action(alice, { action: 'enqueue', trackId: 'netease:1' });
  const stream = await events(t, `${f.origin}/api/room/events`, bob);
  const initial = await stream.next(event => event.type === 'room');
  assert.equal(initial.data.room.current.id, 'netease:1');
  assert.equal(typeof initial.data.serverTime, 'number');
  assert.ok(Array.isArray(initial.data.room.queue));
  assert.equal(JSON.stringify(initial.data).includes(bob.split('=')[1]), false, 'snapshots never expose bearer credentials');
  const played = await f.action(alice, { action: 'play' });
  assert.equal(played.status, 200);
  await stream.next(event => event.type === 'room' && event.data.room.revision >= played.data.room.revision && event.data.room.playing);
  const sought = await f.action(alice, { action: 'seek', position: 67 });
  assert.equal(sought.status, 200);
  await stream.next(event => event.type === 'room' && event.data.room.revision >= sought.data.room.revision && event.data.room.position >= 67);
  const paused = await f.action(alice, { action: 'pause' });
  await stream.next(event => event.type === 'room' && event.data.room.revision >= paused.data.room.revision && !event.data.room.playing);
  await f.request('/api/logout', { method: 'POST', cookie: bob, data: {} });
  const expired = await stream.next(event => event.type === 'session-error');
  assert.equal(expired.data.error.code, 'unauthorized');
});

test('recent room activities agree across accounts, replace cleanly on reconnect, and preserve requests and skips on restart', async t => {
  let now = 1_800_000_000_000;
  const f = await fixture(t, { handler: testHandler(() => now), eventInterval: 10_000 });
  const eventURL = `${f.origin}/api/room/events`;
  assert.equal((await f.request('/api/room')).status, 401);
  const alice = await f.login('柠七');
  const streamA = await events(t, eventURL, alice);
  const getRoom = async cookie => (await f.request('/api/room', { cookie })).data.room;
  const initial = (await streamA.next(event => event.type === 'room')).data.room;
  assert.deepEqual(initial.activities, [{ type: 'join', memberId: '柠七', time: now }]);

  // Old production rooms did not have an activity array in their saved state.
  const row = await f.app.db.prepare('SELECT state_json FROM room WHERE id = ?').bind('shared').first();
  const legacyRoom = JSON.parse(row.state_json);
  delete legacyRoom.activities;
  await f.app.db.prepare('UPDATE room SET state_json = ? WHERE id = ?').bind(JSON.stringify(legacyRoom), 'shared').run();

  now += 1;
  const bob = await f.login('叶舟');
  const joined = (await streamA.next(event => event.data.room?.activities[0]?.memberId === '叶舟')).data.room;
  assert.deepEqual(joined.activities[0], { type: 'join', memberId: '叶舟', time: now });
  assert.equal(joined.revision, initial.revision);
  const anotherBob = await f.login('叶舟');
  const streamB = await events(t, eventURL, anotherBob);
  assert.deepEqual((await streamB.next(event => event.type === 'room')).data.room.activities, joined.activities);
  await streamB.close();
  const reconnect = await events(t, eventURL, anotherBob);
  assert.deepEqual((await reconnect.next(event => event.type === 'room')).data.room.activities, joined.activities);

  for (const cookie of [alice, bob]) {
    assert.equal((await f.request('/api/playlists/import', { method: 'POST', cookie, data: { url: 'netease:123' } })).status, 200);
  }
  now += 1;
  assert.equal((await f.action(bob, { action: 'enqueue', trackId: 'netease:1', memberId: '伪造', time: 0 })).status, 200);
  const requested = (await streamA.next(event => event.data.room?.activities[0]?.type === 'request')).data.room;
  assert.deepEqual(requested.activities[0], { type: 'request', memberId: '叶舟', trackTitle: '测试歌曲 1', time: now });
  assert.equal((await f.action(bob, { action: 'enqueue', trackId: 'netease:1' })).status, 409);

  now += 1;
  assert.equal((await f.action(alice, { action: 'enqueue', trackId: 'netease:2' })).status, 200);
  now += 1;
  const firstVote = (await f.action(alice, { action: 'vote', currentId: 'netease:1' })).data;
  assert.deepEqual(firstVote.room.activities[0], { type: 'skip', time: now });
  assert.equal(firstVote.skipped, false);
  assert.equal((await f.action(alice, { action: 'vote', currentId: 'netease:1' })).status, 409);
  const nextTrack = (await f.action(bob, { action: 'vote', currentId: 'netease:1' })).data;
  assert.equal(nextTrack.skipped, true);
  assert.equal(nextTrack.room.current.id, 'netease:2');
  const feeds = await Promise.all([streamA, reconnect].map(stream => stream.next(event => event.data.room?.current?.id === 'netease:2')));
  assert.deepEqual(feeds.map(event => event.data.room.lastVoteSkip), [nextTrack.room.lastVoteSkip, nextTrack.room.lastVoteSkip]);
  assert.ok(feeds.every(event => event.data.room.activities.length === 5));
  assert.deepEqual(feeds[0].data.room.activities, feeds[1].data.room.activities);
  assert.deepEqual((await getRoom(bob)).activities, feeds[0].data.room.activities);

  now += 1;
  await f.restart();
  assert.deepEqual((await getRoom(alice)).activities, [
    { type: 'join', memberId: '柠七', time: now },
    ...nextTrack.room.activities.filter(entry => entry.type !== 'join'),
  ]);
});

test('SSE broadcasts readiness and one scheduled start time to both listeners', async t => {
  let now = 1_800_000_000_000;
  const f = await fixture(t, { handler: testHandler(() => now), eventInterval: 10_000 });
  const alice = await f.login('柠七');
  const bob = await f.login('叶舟');
  await f.request('/api/playlists/import', { method: 'POST', cookie: alice, data: { url: 'netease:123' } });
  await f.action(alice, { action: 'enqueue', trackId: 'netease:1' });
  await f.action(alice, { action: 'enqueue', trackId: 'netease:2' });
  await f.action(alice, { action: 'play' });
  const streams = await Promise.all([alice, bob].map(cookie => events(t, `${f.origin}/api/room/events`, cookie)));
  // Advance the song clock while keeping both sessions alive as clients do.
  for (let step = 0; step < 8; step++) {
    now += 22_000;
    await Promise.all([alice, bob].map(cookie => f.request('/api/session', { cookie })));
  }
  now += 4000;
  const preparing = (await f.request('/api/room', { cookie: alice })).data.room;
  assert.equal(preparing.transition.total, 2);

  const report = { action: 'ready', currentId: preparing.current.id, playbackVersion: preparing.playbackVersion };
  await f.action(alice, report);
  await Promise.all(streams.map(stream => stream.next(event => event.data.room?.transition?.ready === 1)));
  const scheduled = (await f.action(bob, report)).data.room;
  const observed = await Promise.all(streams.map(stream => stream.next(event => event.data.room?.startAt === scheduled.startAt)));
  assert.equal(scheduled.startAt, now + 750);
  assert.ok(observed.every(event => event.data.room.updatedAt === scheduled.startAt && event.data.room.transition === null));
});

test('SSE detects persisted changes and revoked sessions on its tick, and reconnects with a full snapshot', async t => {
  const f = await fixture(t);
  const cookie = await f.login('柠七');
  const first = await events(t, `${f.origin}/api/room/events`, cookie);
  const initial = await first.next(event => event.type === 'room');
  await first.close();
  assert.equal((await f.action(cookie, { action: 'rename', name: '重连后的房间' })).status, 200);
  const reconnect = await events(t, `${f.origin}/api/room/events`, cookie);
  const current = await reconnect.next(event => event.type === 'room');
  assert.equal(current.data.room.roomName, '重连后的房间');
  assert.ok(current.data.room.revision > initial.data.room.revision);
  const row = await f.app.db.prepare('SELECT state_json FROM room WHERE id = ?').bind('shared').first();
  const room = JSON.parse(row.state_json);
  room.roomName = '由周期读取发现';
  await f.app.db.prepare('UPDATE room SET state_json = ?, revision = revision + 1 WHERE id = ?').bind(JSON.stringify(room), 'shared').run();
  await reconnect.next(event => event.type === 'room' && event.data.room.roomName === '由周期读取发现');
  await f.app.db.prepare('UPDATE sessions SET expires_at = ?').bind(Date.now() - 1).run();
  await reconnect.next(event => event.type === 'session-error' && event.data.error.code === 'unauthorized');
  await reconnect.finished;
  assert.equal(reconnect.ended, true);
});

test('SSE rejects unsigned and cross-origin clients before opening a stream', async t => {
  const f = await fixture(t);
  const unsigned = await fetch(`${f.origin}/api/room/events`);
  assert.equal(unsigned.status, 401);
  assert.match(unsigned.headers.get('content-type'), /^application\/json/);
  const cookie = await f.login('柠七');
  const foreign = await fetch(`${f.origin}/api/room/events`, { headers: { Cookie: cookie, Origin: 'https://foreign.test' } });
  assert.equal(foreign.status, 403);
  assert.equal(foreign.headers.get('access-control-allow-origin'), null);
});

test('scoped SSE sees only the selected playback space and closes when its binding is no longer active', async t => {
  const f = await fixture(t, { eventInterval: 10_000 });
  const alice = await f.login('柠七');
  const bob = await f.login('叶舟');
  const other = await f.login('奶冻');
  const post = (path, cookie, data) => f.request(path, { method: 'POST', cookie, data });
  await post('/api/playlists/import', alice, { url: 'netease:123' });
  const solo = '?space=solo';
  const first = await post(`/api/room${solo}`, alice, { action: 'select', trackId: 'netease:1' });
  assert.equal(first.status, 200, JSON.stringify(first.data));
  const aSolo = await events(t, `${f.origin}/api/room/events${solo}`, alice);
  const bSolo = await events(t, `${f.origin}/api/room/events${solo}`, bob);
  assert.equal((await aSolo.next(event => event.type === 'room')).data.room.current.id, 'netease:1');
  assert.equal((await bSolo.next(event => event.type === 'room')).data.room.current, null);

  const created = await post('/api/spaces', alice, { action: 'create', name: '私密一起听', code: 'jointest42' });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const privateRoom = `?space=room&roomId=${created.data.room.id}`;
  assert.equal((await fetch(`${f.origin}/api/room/events${privateRoom}`, { headers: { Cookie: other } })).status, 409);
  assert.equal((await fetch(`${f.origin}/api/room/events?space=room`, { headers: { Cookie: alice } })).status, 400);
  await aSolo.next(event => event.type === 'session-error' && event.data.error.code === 'space-active-elsewhere');
  await aSolo.finished;
  const aShared = await events(t, `${f.origin}/api/room/events${privateRoom}`, alice);
  assert.equal((await aShared.next(event => event.type === 'room')).data.room.roomName, '私密一起听');
  assert.equal((await post('/api/spaces', bob, { action: 'join', code: 'jointest42' })).status, 200);
  await bSolo.next(event => event.type === 'session-error' && event.data.error.code === 'space-active-elsewhere');
  const bShared = await events(t, `${f.origin}/api/room/events${privateRoom}`, bob);

  const song = await post(`/api/room${privateRoom}`, alice, { action: 'enqueue', trackId: 'netease:2' });
  assert.equal(song.status, 200, JSON.stringify(song.data));
  await Promise.all([aShared, bShared].map(stream => stream.next(event => event.data.room?.current?.id === 'netease:2')));
  assert.equal((await post('/api/spaces', alice, { action: 'leave' })).status, 200);
  await aShared.next(event => event.type === 'session-error' && event.data.error.code === 'space-room-unavailable');
  const returned = await events(t, `${f.origin}/api/room/events${solo}`, alice);
  assert.equal((await returned.next(event => event.type === 'room')).data.room.current.id, 'netease:1');
  assert.equal(bShared.ended, false);
  assert.ok(bSolo.received.every(event => event.data.room?.current == null));
});

test('an immediate SSE update reads only that playback space and shares work only for identical credentials', async t => {
  const backend = testHandler();
  const checks = [];
  // Each new stream queues a post-registration snapshot. The last one
  // (solo) runs after the room subscriptions on the same refresh queue.
  const registered = Promise.withResolvers();
  let soloReads = 0;
  const handler = async (request, env, options) => {
    if (options?.passivePresence) checks.push({ cookie: request.headers.get('cookie'), url: request.url });
    const response = await backend(request, env, options);
    if (options?.passivePresence && request.url.endsWith('/api/room?space=solo') && ++soloReads === 2) registered.resolve();
    return response;
  };
  const f = await fixture(t, { handler, eventInterval: 10_000 });
  const alice = await f.login('柠七');
  const secondSession = await f.login('柠七');
  const otherRoom = await f.login('叶舟');
  const solo = await f.login('奶冻');
  const post = (path, cookie, data) => f.request(path, { method: 'POST', cookie, data });
  const room = (await post('/api/spaces', alice, { action: 'create', name: '房间一', code: 'fixture-room-1' })).data.room;
  const other = (await post('/api/spaces', otherRoom, { action: 'create', name: '房间二', code: 'fixture-room-2' })).data.room;
  await post('/api/spaces', secondSession, { action: 'join', code: 'fixture-room-1' });
  const scope = `?space=room&roomId=${room.id}`;
  const url = `${f.origin}/api/room/events${scope}`;
  const identical = await events(t, url, alice);
  const duplicate = await events(t, url, alice);
  const sameAccount = await events(t, url, secondSession);
  const outside = await events(t, `${f.origin}/api/room/events?space=room&roomId=${other.id}`, otherRoom);
  const personal = await events(t, `${f.origin}/api/room/events?space=solo`, solo);
  await Promise.all([identical, duplicate, sameAccount, outside, personal].map(stream => stream.next(event => event.type === 'room')));
  const timeout = setTimeout(() => registered.reject(new Error('Missing post-registration snapshot')), 3000);
  try { await registered.promise; } finally { clearTimeout(timeout); }
  checks.length = 0;
  const updated = await post(`/api/room${scope}`, alice, { action: 'rename', name: '验证分流' });
  assert.equal(updated.status, 200, JSON.stringify(updated.data));
  await Promise.all([identical, duplicate, sameAccount].map(stream => stream.next(event => event.data.room?.roomName === '验证分流')));
  const bindings = new Map([[alice, 'first'], [secondSession, 'second'], [otherRoom, 'outside'], [solo, 'solo']]);
  assert.deepEqual(checks.map(item => bindings.get(item.cookie)).sort(), ['first', 'second']);
  assert.ok(checks.every(item => item.url.endsWith(`/api/room${scope}`)));
  assert.ok([...outside.received, ...personal.received].every(event => event.data.room?.roomName !== '验证分流'));

  await post('/api/logout', alice, {});
  await Promise.all([identical, duplicate].map(stream => stream.next(event => event.data.error?.code === 'unauthorized')));
  assert.equal(sameAccount.ended, false);
});

test('a healthy client receives repeated solo SSE frames larger than the old backlog limit', async t => {
  const upload = Array.from({ length: 2000 }, (_, index) => ({ ...track(index + 1), title: `大歌单歌曲 ${index} ${'字'.repeat(45)}` }));
  let revision = 0;
  const handler = async (request, _env, options) => {
    if (request.method === 'POST') {
      revision++;
      options.onPlaybackChange({ kind: 'solo', id: 'solo:fixture', username: 'fixture' });
      return Response.json({ ok: true });
    }
    return Response.json({ playbackScope: 'solo', user: { username: 'fixture' }, room: { revision, queue: upload } });
  };
  const f = await fixture(t, { handler, eventInterval: 40 });
  const path = '/api/room?space=solo';
  const stream = await events(t, `${f.origin}/api/room/events?space=solo`, 'fixture=1');
  const initial = await stream.next(event => event.data.room?.revision === 0);
  assert.ok(Buffer.byteLength(JSON.stringify(initial.data)) > 256 * 1024);
  for (let next = 1; next <= 2; next++) {
    assert.equal((await f.request(path, { method: 'POST', cookie: 'fixture=1', data: {} })).status, 200);
    const event = await stream.next(message => message.data.room?.revision === next);
    assert.equal(event.data.room.queue.length, 2000);
  }
  assert.equal(stream.ended, false);
});

test('serves only public assets, uses local homepage, supports HEAD/ranges, and bounds JSON requests', async t => {
  const f = await fixture(t);
  const home = await fetch(f.origin);
  assert.equal(home.headers.get('cache-control'), 'no-store', 'a newly deployed HTML entry must not pin an old module graph');
  assert.match(await home.text(), /local listening/);
  await rm(join(f.publicRoot, 'local.html'));
  assert.match(await (await fetch(f.origin)).text(), /fallback/);
  for (const path of ['/server/api.js', '/db/schema.ts', '/package.json', '/.local/room.sqlite', '/.git/config', '/outside.txt']) {
    assert.equal((await fetch(`${f.origin}${path}`)).status, 404, path);
  }
  const rawTraversal = await new Promise((resolveRequest, reject) => {
    const request = httpRequest(`${f.origin}/`, { path: '/%2e%2e/private.txt' }, response => {
      response.resume(); response.on('end', () => resolveRequest(response.statusCode));
    });
    request.on('error', reject); request.end();
  });
  assert.equal(rawTraversal, 404);
  const head = await fetch(`${f.origin}/sample.wav`, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-type'), 'audio/wav');
  assert.equal((await head.arrayBuffer()).byteLength, 0);
  const range = await fetch(`${f.origin}/sample.wav`, { headers: { Range: 'bytes=0-3' } });
  assert.equal(range.status, 206);
  assert.equal(await range.text(), 'RIFF');
  assert.match(range.headers.get('content-range'), /^bytes 0-3\//);
  assert.equal((await fetch(`${f.origin}/sample.wav`, { headers: { Range: 'bytes=1000-' } })).status, 416);
  const foreign = await f.request('/api/login', { method: 'POST', data: { username: '柠七' }, headers: { Origin: 'https://foreign.test' } });
  assert.equal(foreign.status, 403);
  const tooLarge = await f.request('/api/login', { method: 'POST', data: { username: 'x'.repeat(13_000) } });
  assert.equal(tooLarge.status, 413);
});

test('disconnecting an HTTP search request aborts the upstream handler signal', { timeout: 2500 }, async t => {
  let entered;
  let observed;
  const started = new Promise(resolve => { entered = resolve; });
  const aborted = new Promise(resolve => { observed = resolve; });
  const f = await fixture(t, { handler: async request => {
    assert.equal(request.signal.aborted, false);
    entered();
    await new Promise(resolve => request.signal.addEventListener('abort', resolve, { once: true }));
    observed();
    return Response.json({ cancelled: true });
  } });
  const controller = new AbortController();
  const pending = fetch(`${f.origin}/api/search?q=test`, { signal: controller.signal });
  await started;
  controller.abort();
  await assert.rejects(pending, error => error.name === 'AbortError');
  await aborted;
});

test('server shutdown drains accepted API work even after both clients have disconnected', { timeout: 4000 }, async t => {
  const calls = new Map(['read', 'stream'].map(id => [id, {
    entered: Promise.withResolvers(), release: Promise.withResolvers(), closed: Promise.withResolvers(),
  }]));
  const completed = [];
  const f = await fixture(t, { handler: async (_request, env, options) => {
    const id = options.passivePresence ? 'stream' : 'read';
    const call = calls.get(id);
    call.entered.resolve();
    await call.release.promise;
    await env.DB.prepare('INSERT INTO final_writes(id) VALUES(?)').bind(id).run();
    completed.push(id);
    return Response.json({ ok: true });
  } });
  await f.app.db.exec('CREATE TABLE final_writes(id TEXT PRIMARY KEY)');
  f.app.server.on('request', (req, res) => {
    const call = calls.get(req.url.endsWith('events') ? 'stream' : 'read');
    res.once('close', call.closed.resolve);
  });
  for (const [id, call] of calls) {
    const req = httpRequest(f.origin + '/api/room' + (id === 'stream' ? '/events' : ''));
    req.on('error', () => {}); // The client deliberately closes without a response.
    req.end();
    await call.entered.promise;
    req.destroy();
    await call.closed.promise;
  }
  const listenerClosed = new Promise(resolve => f.app.server.once('close', resolve));
  const closing = f.app.close();
  await listenerClosed;
  await new Promise(resolve => setImmediate(resolve));
  calls.get('read').release.resolve();
  await new Promise(resolve => setImmediate(resolve));
  calls.get('stream').release.resolve();
  await closing;
  assert.deepEqual(completed.sort(), ['read', 'stream']);
  const saved = new DatabaseSync(f.app.db.path, { readOnly: true });
  try { assert.equal(saved.prepare('SELECT count(*) AS n FROM final_writes').get().n, 2); }
  finally { saved.close(); }
});

test('reading a complete JSON request does not cancel a connected API handler', async t => {
  const f = await fixture(t, { handler: async request => {
    const value = await request.json();
    return Response.json({ value, aborted: request.signal.aborted });
  } });
  const result = await f.request('/api/search-check', { method: 'POST', data: { query: '歌曲' } });
  assert.equal(result.status, 200);
  assert.deepEqual(result.data, { value: { query: '歌曲' }, aborted: false });
});

test('static pages remain responsive while a durable SQLite write is blocked', async t => {
  const f = await fixture(t);
  const cookie = await f.login('柠七');
  await f.request('/api/bootstrap', { cookie });
  const locker = new DatabaseSync(f.app.db.path);
  locker.exec('BEGIN IMMEDIATE');
  let settled = false;
  const pending = f.app.db.prepare('UPDATE room SET revision = revision + 1').run().then(() => { settled = true; });
  try {
    const response = await fetch(f.origin, { signal: AbortSignal.timeout(1000) });
    assert.match(await response.text(), /local listening/);
    assert.equal(settled, false, 'serving a page does not wait for the database commit');
  } finally { locker.exec('ROLLBACK'); locker.close(); }
  await pending;
});
