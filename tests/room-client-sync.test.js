import test from 'node:test';
import assert from 'node:assert/strict';
import { RoomClient, formatRoomActivityTime } from '../public/room-client.js';

const flush = () => new Promise(resolve => setImmediate(resolve));
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
const track = { id: 'netease:1', platform: 'netease', sourceId: '1', duration: 200 };
const room = (changes = {}) => ({ revision: 1, playbackVersion: 1, current: track, queue: [], playing: true,
  position: 10, updatedAt: 100_000, members: [{ id: '叶舟', name: '叶舟' }], votes: [], ...changes });
const envelope = (changes = {}) => ({ user: { username: '叶舟' }, room: room(), playlists: [], favorites: [], history: [], serverTime: 100_000, serverReceivedAt: 100_000, ...changes });
const clientOptions = { storage: null, clock: () => 100_000, pollInterval: 0, eventSourceFactory: null };

test('room activity uses elapsed time only for the current Beijing date', () => {
  const midnight = Date.parse('2026-11-14T00:00:00+08:00');
  const twoAM = Date.parse('2026-11-14T02:00:00+08:00');
  const minute = 60_000;

  assert.equal(formatRoomActivityTime(twoAM - minute, twoAM), '1分钟前');
  assert.equal(formatRoomActivityTime(twoAM - 30 * minute, twoAM), '30分钟前');
  assert.equal(formatRoomActivityTime(twoAM - 90 * minute, twoAM), '1小时30分钟前');
  assert.equal(formatRoomActivityTime(midnight, twoAM), '2小时前');
  assert.equal(formatRoomActivityTime(midnight - minute, twoAM), '2026年11月13日');

  assert.equal(formatRoomActivityTime(midnight - 1, midnight), '2026年11月13日');
  assert.equal(formatRoomActivityTime(midnight, midnight), '现在');
  assert.equal(formatRoomActivityTime(midnight, midnight + 23 * 60 * minute), '23小时前');
});

class Source extends EventTarget {
  constructor() { super(); this.closed = false; }
  close() { this.closed = true; }
  send(type, data) { this.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) })); }
}

test('background playlist import keeps its receipt through an older poll and refreshes the library without switching views', async () => {
  const playlist = { id: 'test-playlist', platform: 'qq', name: '导入测试', tracks: [track] };
  const queued = { id: 'test-job', status: 'queued' };
  const completed = { ...queued, status: 'succeeded', playlistId: playlist.id, name: playlist.name, imported: 1, total: 1 };
  let finishOldPoll;
  let libraryReads = 0;
  const client = new RoomClient({ ...clientOptions, fetchImpl: async (path, options) => {
    if (path === '/api/bootstrap') return json(envelope());
    if (path === '/api/playlists') { libraryReads++; return json({ playlists: [playlist] }); }
    assert.equal(path, '/api/playlists/import');
    if (options.method === 'POST') {
      assert.deepEqual(JSON.parse(options.body), { url: 'qq:123', background: true });
      return json({ job: queued }, 202);
    }
    if (!finishOldPoll) return new Promise(resolve => { finishOldPoll = resolve; });
    return json({ jobs: [completed] });
  } });
  try {
    await client.connect();
    client.setView('favorites');
    const oldPoll = client.watchPlaylistImports();
    assert.deepEqual(await client.submitPlaylistImport('qq:123'), { job: queued });
    finishOldPoll(json({ jobs: [] }));
    await oldPoll;
    assert.deepEqual(client.getState().playlistImports, [queued]);
    assert.equal(libraryReads, 0);
    await client.watchPlaylistImports();
    assert.equal(libraryReads, 1);
    assert.deepEqual(client.getState().playlistImports, [completed]);
    assert.deepEqual(client.getState().playlists, [playlist]);
    assert.equal(client.getState().view, 'favorites');
  } finally { client.disconnect(); }
});

test('provider favorites and discovery refresh together without replacing the playlist-only read', async () => {
  const paths = [];
  const client = new RoomClient({ ...clientOptions, fetchImpl: async path => {
    paths.push(path);
    if (path === '/api/playlists') return json({ playlists: [] });
    return json(envelope(paths.length === 1 ? {} : { kugouDiscovery: true, favorites: [track] }));
  } });
  try {
    await client.connect();
    await client.refreshAccountLibrary();
    assert.deepEqual(client.getState().liked, [track.id]);
    assert.equal(client.getState().kugouDiscovery, true);
    await client.refreshLibrary();
    assert.deepEqual(paths, ['/api/bootstrap', '/api/bootstrap', '/api/playlists']);
    assert.deepEqual(client.getState().liked, [track.id]);
  } finally { client.disconnect(); }
});

test('an in-flight library refresh cannot overwrite a newer custom playlist edit or lose an imported list', async () => {
  const original = { id: 'custom-playlist', platform: 'custom', name: '收藏', tracks: [], updatedAt: 10 };
  const edited = { ...original, tracks: [track], updatedAt: 11 };
  const imported = { id: 'imported-playlist', platform: 'netease', name: '导入测试', tracks: [track], updatedAt: 12 };
  let finishOldRead;
  let reads = 0;
  const client = new RoomClient({ ...clientOptions, fetchImpl: async (path, options) => {
    if (path === '/api/bootstrap') return json(envelope({ playlists: [original] }));
    if (path === '/api/playlists') {
      reads++;
      if (reads === 1) return new Promise(resolve => { finishOldRead = resolve; });
      return json({ playlists: [imported, edited] });
    }
    assert.equal(path, '/api/playlists/custom-playlist/tracks');
    assert.equal(options.method, 'POST');
    return json({ playlist: edited });
  } });
  try {
    await client.connect();
    const oldRead = client.refreshLibrary();
    await client.addPlaylistTrack(original.id, track.id);
    finishOldRead(json({ playlists: [imported, original] }));
    await oldRead;
    assert.equal(reads, 2);
    assert.deepEqual(client.getState().playlists, [imported, edited]);
  } finally { client.disconnect(); }
});

test('opening an opted-in playlist waits for the latest read and ignores a response after navigating away', async () => {
  const saved = { id: 'imported', platform: 'netease', name: '云歌单', tracks: [track], updatedAt: 1, refreshOnOpen: true };
  const snapshot = { ...saved, id: 'snapshot', refreshOnOpen: false };
  const clientRequests = [];
  const client = new RoomClient({ ...clientOptions, fetchImpl: async (path, options) => {
    if (path === '/api/bootstrap') return json(envelope({ playlists: [saved, snapshot] }));
    assert.equal(path, '/api/playlists/imported/refresh');
    return new Promise(resolve => clientRequests.push({ resolve, signal: options.signal }));
  } });
  try {
    await client.connect();
    client.setView('playlist:snapshot', { openPlaylist: true });
    assert.equal(client.getState().playlistOpening, false);
    assert.equal(clientRequests.length, 0);
    client.setView('playlist:imported', { openPlaylist: true });
    assert.equal(client.getState().playlistOpening, true);
    client.setView('playlist:imported', { openPlaylist: true });
    assert.equal(clientRequests.length, 1);
    client.setView('playlist:snapshot', { openPlaylist: true });
    assert.equal(clientRequests[0].signal.aborted, true);
    clientRequests[0].resolve(json({ playlist: { ...saved, updatedAt: 2, tracks: [] } }));
    await flush();
    assert.equal(client.getState().view, 'playlist:snapshot');
    assert.equal(client.getState().playlists[0].tracks.length, 1);
    client.setView('playlist:imported', { openPlaylist: true });
    assert.equal(clientRequests.length, 2);
    clientRequests[1].resolve(json({ playlist: saved, refreshFailed: true }));
    await flush();
    assert.equal(client.getState().playlistOpening, false);
    assert.equal(client.getState().playlistOpenFailed, true);
    client.setView('playlist:imported', { openPlaylist: true });
    assert.equal(client.getState().playlistOpenFailed, false);
    clientRequests[2].resolve(json({ playlist: { ...saved, updatedAt: 3, tracks: [] } }));
    await flush();
    assert.equal(client.getState().playlistOpening, false);
    assert.equal(client.getState().playlists[0].tracks.length, 0);
  } finally { client.disconnect(); }
});

test('initial room connection retries a network error without a competing bootstrap', async () => {
  const eventTarget = new EventTarget();
  const calls = [];
  let failFirst;
  const client = new RoomClient({ ...clientOptions, eventTarget, pollInterval: 5, fetchImpl: async (path, options) => {
    calls.push({ path, method: options.method });
    if (calls.length === 1) return new Promise((_, reject) => { failFirst = reject; });
    return json(envelope());
  } });
  try {
    const connecting = client.connect({ retry: true });
    eventTarget.dispatchEvent(new Event('online'));
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(calls.length, 1);
    failFirst(new TypeError('connection interrupted'));
    await connecting;
    assert.deepEqual(calls, [{ path: '/api/bootstrap', method: 'GET' }, { path: '/api/bootstrap', method: 'GET' }]);
    assert.equal(client.getState().connected, true);
  } finally { client.disconnect(); }
});

test('an explicit expired session is never retried during room startup', async () => {
  let calls = 0;
  const client = new RoomClient({ ...clientOptions, fetchImpl: async () => { calls++; return json({}, 401); } });
  try {
    await assert.rejects(client.connect({ retry: true }), error => error.status === 401);
    assert.equal(calls, 1);
  } finally { client.disconnect(); }
});

test('SSE updates the authoritative room immediately but never adjusts the clock from a one-way timestamp', async () => {
  const source = new Source();
  const client = new RoomClient({ ...clientOptions, fetchImpl: async () => json(envelope()), eventSourceFactory: () => source });
  try {
    await client.connect();
    source.send('room', envelope({ room: room({ revision: 4, playbackVersion: 3, position: 40 }), serverTime: 300_000 }));
    assert.equal(client.getState().revision, 4);
    assert.equal(client.getState().playbackVersion, 3);
    assert.equal(client.getExpectedPosition(), 40);
    source.send('room', envelope({ room: room({ revision: 3, position: 5 }), serverTime: 310_000 }));
    assert.equal(client.getState().revision, 4);
    source.send('room', envelope({ room: room({ revision: 4, playbackVersion: 3, position: 6 }), serverTime: 299_000 }));
    assert.equal(client.getExpectedPosition(), 40);
  } finally { client.disconnect(); }
});

test('a slow older HTTP snapshot cannot undo an SSE update or adjust its clock', async () => {
  const source = new Source();
  let finish;
  let requests = 0;
  const client = new RoomClient({ ...clientOptions, eventSourceFactory: () => source,
    fetchImpl: async () => ++requests === 1 ? json(envelope()) : new Promise(resolve => { finish = resolve; }) });
  try {
    await client.connect();
    const pending = client.refresh();
    source.send('room', envelope({ room: room({ revision: 5, playbackVersion: 4, position: 60 }) }));
    finish(json(envelope({ room: room({ revision: 2, playbackVersion: 2, position: 0 }), serverTime: 900_000, serverReceivedAt: 900_000 })));
    await pending;
    assert.equal(client.getState().revision, 5);
    assert.equal(client.getExpectedPosition(), 60);
  } finally { client.disconnect(); }
});

test('playback controls bind to current context while readiness preserves its captured track and version', async () => {
  const bodies = [];
  const client = new RoomClient({ ...clientOptions, fetchImpl: async (path, options) => {
    if (options.method === 'POST') bodies.push(JSON.parse(options.body));
    return json(envelope());
  } });
  try {
    await client.connect();
    await client.seek(30);
    await client.togglePlay();
    await client.voteSkip();
    await client.reportReady('qq:older', 0);
    assert.deepEqual(bodies[0], { currentId: track.id, playbackVersion: 1, action: 'seek', position: 30 });
    assert.deepEqual(bodies[1], { currentId: track.id, playbackVersion: 1, action: 'pause' });
    assert.deepEqual(bodies[2], { currentId: track.id, action: 'vote' });
    assert.deepEqual(bodies[3], { action: 'ready', currentId: 'qq:older', playbackVersion: 0 });
  } finally { client.disconnect(); }
});

test('slow seeks coalesce only unsent positions, carry the acknowledged version and preserve a pause', async t => {
  const bodies = [];
  let release;
  const client = new RoomClient({ ...clientOptions, fetchImpl: async (_path, options) => {
    if (options.method !== 'POST') return json(envelope());
    const body = JSON.parse(options.body);
    bodies.push(body);
    if (bodies.length === 1) await new Promise(resolve => { release = resolve; });
    const version = body.playbackVersion + 1;
    return json(envelope({ room: room({ revision: version, playbackVersion: version,
      position: body.position ?? 78, playing: body.action !== 'pause' }) }));
  } });
  t.after(() => client.disconnect());
  await client.connect();
  const first = client.seek(12);
  const second = client.seek(42);
  const last = client.seek(78);
  const pause = client.togglePlay();
  const repeated = client.togglePlay();
  await flush();
  assert.equal(client.getState().pausePending, true);
  assert.equal(client.getPlaybackState().localRoomPaused, true);
  assert.equal(bodies.length, 1);
  release();
  await Promise.all([first, second, last, pause, repeated]);
  assert.deepEqual(bodies.map(b => [b.action, b.position, b.playbackVersion]),
    [['seek', 12, 1], ['seek', 78, 2], ['pause', undefined, 3]]);
  assert.equal(client.getState().playing, false);
  assert.equal(client.getState().pausePending, false);
  assert.equal(client.getPlaybackState().localRoomPaused, false);
});

test('a seek queued behind an old request never moves a new song or a newer remote timeline', async () => {
  for (const song of [track, { ...track, id: 'qq:next' }]) {
    let release;
    const source = new Source();
    const bodies = [];
    const client = new RoomClient({ ...clientOptions, eventSourceFactory: () => source,
      fetchImpl: async (_path, options) => {
        if (options.method !== 'POST') return json(envelope());
        bodies.push(JSON.parse(options.body));
        await new Promise(resolve => { release = resolve; });
        return json(envelope({ room: room({ revision: 2, playbackVersion: 2, position: 44 }) }));
      } });
    try {
      await client.connect();
      const first = client.seek(44);
      const queued = client.seek(78);
      await flush();
      source.send('room', envelope({ room: room({ current: song, revision: 3, playbackVersion: 3, position: 5 }) }));
      release();
      await first;
      await assert.rejects(queued, error => error.code === 'stale-playback');
      assert.equal(bodies.length, 1);
      assert.equal(client.getState().currentId, song.id);
      assert.equal(client.getExpectedPosition(), 5);
    } finally { client.disconnect(); }
  }
});

test('a lost seek followed by pause holds only this listener through reconnection', async t => {
  let release;
  let time = 100_000;
  const roomId = 'cba0b410-ca69-45bf-949d-2d46ae95b3c4';
  const writes = [];
  const client = new RoomClient({ ...clientOptions, soloFirst: true, fetchImpl: async (path, options) => {
    const target = new URL(path, 'http://localhost');
    if (target.pathname === '/api/spaces') return json({ room: { id: roomId, name: '房间' } });
    const playbackScope = target.searchParams.get('space');
    if (options.method !== 'POST') return json(envelope({ serverTime: ++time, playbackScope,
      ...(playbackScope === 'room' ? { roomId } : {}) }));
    writes.push(JSON.parse(options.body));
    await new Promise(resolve => { release = resolve; });
    return json({}, 503);
  } });
  t.after(() => client.disconnect());
  await client.connect();
  await client.joinRoom('fixture-room');
  const seek = client.seek(20);
  const pause = client.togglePlay();
  await flush();
  release();
  await Promise.all([assert.rejects(seek), assert.rejects(pause)]);
  await client.refresh();
  assert.equal(writes.length, 1);
  assert.equal(client.getState().connected, true);
  assert.equal(client.getState().playing, true);
  assert.equal(client.getState().localRoomPaused, true);
});

test('room preparation and scheduled start retain a zero timeline until the estimated server deadline', async () => {
  const source = new Source();
  let wallTime = 80_000;
  let monotonicTime = 500;
  const transition = { deadlineAt: 104_000, ready: 1, total: 3, quorum: 2 };
  const initial = room({ playing: false, position: 0, transition });
  let posts = 0;
  const client = new RoomClient({ ...clientOptions, clock: () => wallTime, monotonicClock: () => monotonicTime,
    eventSourceFactory: () => source, fetchImpl: async (_path, options) => {
      if (options.method === 'POST') posts++;
      return json(envelope({ room: initial }));
    } });
  try {
    await client.connect();
    assert.deepEqual(client.getState().transition, transition);
    assert.equal(client.getState().startAt, null);
    client.setAudioPosition(13, { trackId: track.id });
    assert.equal(client.getState().elapsed, 0);
    await assert.rejects(client.togglePlay(), error => error.code === 'ROOM_PREPARING');
    await assert.rejects(client.seek(12), error => error.code === 'ROOM_PREPARING');

    source.send('room', envelope({ room: room({ revision: 2, playbackVersion: 2, transition: null,
      position: 0, startAt: 101_200, updatedAt: 101_200 }) }));
    assert.equal(client.getState().transition, null);
    assert.equal(client.getState().startAt, 101_200);
    assert.equal(client.getState().startInMs, 1200);
    assert.equal(client.getExpectedPosition(), 0);
    await assert.rejects(client.seek(12), error => error.code === 'ROOM_PREPARING');
    assert.equal(posts, 0);
    wallTime += 1_000_000;
    monotonicTime += 1199;
    assert.equal(client.getState().startInMs, 1);
    assert.equal(client.getExpectedPosition(), 0);
    monotonicTime += 251;
    assert.equal(client.getState().startInMs, 0);
    assert.equal(client.getExpectedPosition(), .25);
  } finally { client.disconnect(); }
});

test('a network failure disables controls and polling reconnects automatically without replaying a mutation', async () => {
  let offline = false;
  let posts = 0;
  let serverTime = 100_000;
  const client = new RoomClient({ ...clientOptions, pollInterval: 10, fetchImpl: async (path, options) => {
    if (options.method === 'POST') posts++;
    if (offline) throw new TypeError('network is down');
    return json(envelope({ serverTime: ++serverTime }));
  } });
  try {
    await client.connect();
    offline = true;
    await client.refresh();
    assert.equal(client.getState().connected, false);
    await assert.rejects(client.seek(20), error => error.code === 'ROOM_OFFLINE');
    assert.equal(posts, 0);
    offline = false;
    await new Promise(resolve => setTimeout(resolve, 35));
    assert.equal(client.getState().connected, true);
    assert.equal(posts, 0);
  } finally { client.disconnect(); }
});

test('stream failure falls back to HTTP and reconnects; messages from a closed stream are ignored', async () => {
  let now = 100_000;
  let offline = false;
  const sources = [];
  const client = new RoomClient({ ...clientOptions, clock: () => now,
    eventSourceFactory: () => { const source = new Source(); sources.push(source); return source; },
    fetchImpl: async () => { if (offline) throw new TypeError('down'); return json(envelope({ serverTime: now, serverReceivedAt: now })); } });
  try {
    await client.connect();
    offline = true;
    sources[0].dispatchEvent(new Event('error'));
    await flush();
    assert.equal(sources[0].closed, true);
    assert.equal(client.getState().connected, false);
    offline = false;
    now += 2000;
    await client.refresh();
    assert.equal(client.getState().connected, true);
    assert.equal(sources.length, 2);
    sources[0].send('room', envelope({ room: room({ revision: 99, position: 99 }) }));
    assert.equal(client.getState().revision, 1);
    sources[1].send('room', envelope({ room: room({ revision: 2, playbackVersion: 2, position: 15, updatedAt: now }), serverTime: now }));
    assert.equal(client.getExpectedPosition(), 15);
  } finally { client.disconnect(); }
});

test('visibility restoration, online and pageshow immediately fetch the latest room', async () => {
  let calls = 0;
  const target = new EventTarget();
  const visibility = new EventTarget();
  visibility.hidden = false;
  const client = new RoomClient({ ...clientOptions, eventTarget: target, visibilityTarget: visibility,
    fetchImpl: async () => { calls++; return json(envelope()); } });
  try {
    await client.connect();
    visibility.dispatchEvent(new Event('visibilitychange'));
    await flush();
    target.dispatchEvent(new Event('online'));
    await flush();
    target.dispatchEvent(new Event('pageshow'));
    await flush();
    assert.equal(calls, 4);
    visibility.hidden = true;
    visibility.dispatchEvent(new Event('visibilitychange'));
    await flush();
    assert.equal(calls, 4);
  } finally { client.disconnect(); }
  target.dispatchEvent(new Event('online'));
  await flush();
  assert.equal(calls, 4);
});

test('room network reports require sustained transport delay and stay within the current room', async t => {
  let now = 100_000;
  let delay = 50;
  let serverWork = 0;
  const requests = [];
  const roomId = 'cba0b410-ca69-45bf-949d-2d46ae95b3c4';
  const sources = [];
  const client = new RoomClient({ ...clientOptions, soloFirst: true, heartbeatInterval: 15_000, diagnostics: null,
    clock: () => now,
    eventSourceFactory: () => {
      const source = new Source();
      sources.push(source);
      return source;
    },
    fetchImpl: async (path, options) => {
      const target = new URL(path, 'http://localhost');
      const scope = target.searchParams.get('space');
      requests.push({ path: target.pathname, scope, method: options.method, report: options.headers['X-Tongpin-Room-Network'] });
      if (target.pathname === '/api/spaces') return json({ room: { id: roomId, name: '房间' } });
      const incoming = now + 10;
      now += delay + serverWork;
      return json(envelope({ playbackScope: scope, ...(scope === 'room' ? { roomId } : {}),
        serverReceivedAt: incoming, serverTime: incoming + serverWork }));
    } });
  t.after(() => client.disconnect());
  await client.connect();
  await client.joinRoom('fixture-room');
  sources.at(-1).dispatchEvent(new Event('open'));
  assert.equal(requests.at(-1).report, undefined);

  serverWork = 1_000;
  await client.refresh();
  assert.equal(requests.at(-1).report, undefined, 'one sample is insufficient');
  await client._poll();
  assert.equal(requests.at(-1).report, 'normal', 'server work is excluded and changes ride the next polling tick');
  serverWork = 0;
  delay = 490;
  await client.refresh();
  delay = 350;
  await client._poll();
  assert.equal(requests.at(-1).report, 'normal', 'one slow sample cannot label a listener');

  delay = 480;
  await client.refresh();
  delay = 470;
  await client._poll();
  assert.equal(requests.at(-1).report, 'normal', 'the confirming sample was sent with the previous status');
  delay = 350;
  await client._poll();
  assert.equal(requests.at(-1).report, 'weak');
  await client.setRoomPlaybackMode('random');
  assert.deepEqual(requests.at(-1), { path: '/api/room', scope: 'room', method: 'POST', report: undefined });

  delay = 100;
  await client.refresh();
  assert.equal(requests.at(-1).report, 'weak');
  await client._poll();
  assert.equal(requests.at(-1).report, 'weak', 'one fast response does not clear a weak label');
  await client._poll();
  assert.equal(requests.at(-1).report, 'normal');
  await client.goSolo();
  assert.deepEqual(requests.at(-1), { path: '/api/room', scope: 'solo', method: 'GET', report: undefined });
  await client.joinRoom('fixture-room');
  assert.equal(requests.at(-1).report, undefined, 're-entry samples the new visit before reporting');
});

test('a previous session response cannot replace a new user, library, or clock', async () => {
  let finishOld;
  let calls = 0;
  const client = new RoomClient({ ...clientOptions, fetchImpl: async () => {
    if (++calls === 1) return new Promise(resolve => { finishOld = resolve; });
    return json(envelope({ user: { username: '柠七' }, favorites: [track] }));
  } });
  try {
    const first = client.connect();
    const rejected = assert.rejects(first, error => error.code === 'SESSION_CHANGED');
    await client.connect();
    finishOld(json(envelope({ room: room({ revision: 99, position: 99 }), serverTime: 900_000 })));
    await rejected;
    assert.equal(client.getState().user.username, '柠七');
    assert.deepEqual(client.getState().liked, [track.id]);
    assert.equal(client.getState().revision, 1);
    assert.equal(client.getExpectedPosition(), 10);
  } finally { client.disconnect(); }
});

test('SSE session errors tear down the session and cannot be revived by late messages', async () => {
  const source = new Source();
  const errors = [];
  const client = new RoomClient({ ...clientOptions, eventSourceFactory: () => source,
    onError: error => errors.push(error), fetchImpl: async path => path === '/api/session?space=solo'
      ? json({ user: null }) : json(envelope()) });
  await client.connect();
  source.send('session-error', { error: { code: 'unauthorized', message: 'expired' } });
  await flush();
  assert.equal(client.getState().user, null);
  assert.equal(client.getState().connected, false);
  assert.equal(source.closed, true);
  assert.equal(errors[0].status, 401);
  source.send('room', envelope({ room: room({ revision: 99 }) }));
  assert.equal(client.getState().revision, 1);
  await assert.rejects(client.togglePlay(), error => error.code === 'ROOM_OFFLINE');
  client.disconnect();
});

test('solo ready needs recent low-latency responses and a local visible output to request a shorter lead', async t => {
  for (const signal of ['fast', 'one', 'hidden', 'expired', 'slow', 'network-error', 'remote', 'no-device']) {
    await t.test(signal, async t => {
      let time = 100_000, delay = 35, sent, failed = false;
      const visible = Object.assign(new EventTarget(), { hidden: false });
      const client = new RoomClient({ ...clientOptions, clock: () => time, soloFirst: true,
        deviceId: signal === 'no-device' ? null : 'a'.repeat(32), visibilityTarget: visible,
        fetchImpl: async (path, options) => {
          const body = options?.body && JSON.parse(options.body);
          if (body?.action === 'ready') sent = body;
          if (failed) return json({ error: { code: 'busy' } }, 503);
          time += delay;
          return json(envelope({ serverTime: time - delay / 2, playbackScope: 'solo',
            room: room({ soloOutput: signal === 'remote' ? 'remote' : 'local', playing: false, position: 0,
              transition: { deadlineAt: time + 8000, ready: 0, total: 1, quorum: 1 } }) }));
        } });
      t.after(() => client.disconnect());
      await client.connect();
      await client.refresh();
      if (signal !== 'one') await client.refresh();
      if (signal === 'slow') { delay = 240; await client.refresh(); }
      if (signal === 'hidden') visible.hidden = true;
      if (signal === 'expired') time += 12_001;
      if (signal === 'network-error') {
        failed = true;
        await client.refresh();
        failed = false;
        await client.refresh();
      }
      await client.reportReady(track.id, 1);
      assert.deepEqual(sent, { action: 'ready', currentId: track.id, playbackVersion: 1,
        ...(signal === 'fast' ? { fastSolo: true } : {}) });
    });
  }
});

test('a late room notice never rewinds the room and an optional failure leaves its transport alone', async t => {
  const calls = [];
  let complete;
  const roomId = '5661d25c-6159-4e97-bf0c-7cba4068358c';
  const reply = (n = 1) => json(envelope({ playbackScope: 'room', roomId, serverTime: 100_000 + n,
    room: room({ revision: n, playbackVersion: n, playing: n === 1 }) }));
  const client = new RoomClient({ ...clientOptions, soloFirst: true, fetchImpl: async (path, options) => {
    if (path.startsWith('/api/bootstrap')) return json(envelope({ playbackScope: 'solo' }));
    if (path === '/api/spaces') return json({ room: { id: roomId, name: '测试房间' } });
    if (path.startsWith('/api/room?') && options.method === 'POST') {
      const action = JSON.parse(options.body);
      calls.push(action);
      if (action.action === 'ready') {
        if (calls.length === 1) throw new Error('offline');
        return new Promise(done => { complete = () => done(reply()); });
      }
      return reply(2);
    }
    return reply();
  } });
  t.after(() => client.disconnect());
  await client.connect();
  client.reportRoomTail(track.id, 1, 420);
  await client.joinRoom('valid-code');
  client.reportRoomTail(track.id, 0, 420);
  client.reportRoomTail('other-id', 1, 420);
  client.reportRoomTail(track.id, 1, 420);
  await flush();
  assert.deepEqual(calls, [{ action: 'ready', currentId: track.id, playbackVersion: 1, tailMs: 420 }]);
  assert.equal(client.getPlaybackState().connected, true);
  assert.equal(client.getPlaybackState().recoveringSync, false);
  client.reportRoomTail(track.id, 1, 400);
  await client._roomAction({ action: 'pause' });
  complete();
  await flush();
  assert.deepEqual(calls.map(x => x.action), ['ready', 'ready', 'pause']);
  assert.equal(client.getPlaybackState().playbackVersion, 2);
  assert.equal(client.getPlaybackState().playing, false);
});

test('a finishing decoder permits one bounded read and never a second ended write', async t => {
  for (const mode of ['same', 'new-version', 'disconnected', 'invalid', 'leave']) await t.test(mode, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const roomId = '5661d25c-6159-4e97-bf0c-7cba4068358c';
    let reads = 0, writes = 0;
    const client = new RoomClient({ ...clientOptions, soloFirst: true, fetchImpl: async (path, options) => {
      if (path.startsWith('/api/bootstrap')) return json(envelope({ playbackScope: 'solo' }));
      if (path === '/api/spaces') return json({ room: JSON.parse(options.body).action === 'leave'
        ? null : { id: roomId, name: '测试房间' } });
      const route = new URL(path, 'http://localhost').searchParams;
      if (route.get('space') === 'solo') return json(envelope({ playbackScope: 'solo' }));
      const data = { playbackScope: 'room', roomId };
      if (options.method === 'POST') {
        assert.equal(JSON.parse(options.body).action, 'ended');
        writes++;
        return json(envelope({ ...data, tailWaitMs: mode === 'invalid' ? 501 : 240 }));
      }
      reads++;
      return json(envelope(data));
    } });
    t.after(() => client.disconnect());
    await client.connect();
    await client.joinRoom('valid-code');
    reads = 0;
    await client.onEnded(track.id, 1, 1);
    if (mode === 'new-version') client._applyRoom(room({ revision: 2, playbackVersion: 2 }), 100_002);
    if (mode === 'disconnected') client.disconnect();
    if (mode === 'leave') { await client.leaveRoom(); assert.equal(client.getState().roomJoined, false); }
    t.mock.timers.tick(239);
    await flush();
    assert.equal(reads, 0);
    t.mock.timers.tick(3000);
    await flush();
    assert.equal(reads, mode === 'same' ? 1 : 0);
    assert.equal(writes, 1);
  });
});

test('a new player hides the remote song and starts only an explicit local selection', async t => {
  for (const ended of [false, true]) {
    let sent;
    const client = new RoomClient({ ...clientOptions, soloFirst: true, deviceId: 'a'.repeat(32),
      fetchImpl: async (path, options) => {
        const body = options?.body && JSON.parse(options.body);
        if (body?.action) sent = body;
        return json(envelope({ playbackScope: 'solo', room: room({
          playing: false, position: ended ? 200 : 34, soloOutput: 'remote', soloFinishedNaturally: ended,
        }) }));
      } });
    t.after(() => client.disconnect());
    await client.connect();
    assert.equal(sent, undefined);
    const state = client.getState();
    assert.equal(state.currentId, null);
    assert.equal(state.current, null);
    assert.equal(state.elapsed, 0);
    assert.equal(state.playing, false);
    assert.deepEqual(state.queue, []);
    assert.equal(new URL(client.playbackPath('/api/room'), 'http://localhost').searchParams.get('independent'), '1');
    await client.selectSoloTrack(track.id);
    assert.equal(sent.action, 'select');
    assert.equal(sent.startFresh, true);
    assert.equal(sent.currentId, track.id);
    assert.equal(sent.playbackVersion, 1);
    client.disconnect();
  }
});

test('solo network handoff forwards the preload receipt only at decoder end', async t => {
  const ticket = 'b'.repeat(32);
  let body, lookups = 0;
  const client = new RoomClient({ ...clientOptions, soloFirst: true, deviceId: 'a'.repeat(32),
    fetchImpl: async (path, options) => {
      const url = new URL(path, 'http://localhost');
      if (url.pathname === '/api/resolve') {
        lookups++;
        assert.equal(url.searchParams.get('trackId'), 'qq:2');
        assert.equal(url.searchParams.get('onlinePreload'), '1');
        assert.ok(!url.searchParams.has('localPreload'));
        assert.equal(url.searchParams.get('space'), 'solo');
        assert.equal(url.searchParams.get('device'), 'a'.repeat(32));
        return json({ kind: 'full', url: 'https://fixture.invalid/2', gapless: true, gaplessTicket: ticket });
      }
      if (options.body) body = JSON.parse(options.body);
      return json(envelope({ playbackScope: 'solo', room: room({ soloOutput: 'local', queue: [{ id: 'qq:2', duration: 200 }] }) }));
    } });
  t.after(() => client.disconnect());
  await client.connect();
  const next = await client.resolveTrack('qq:2', { onlinePreload: true });
  await client.onEnded(track.id, 1, 1, undefined, 'qq:2', next.gaplessTicket);
  assert.equal(lookups, 1);
  assert.equal(body.gaplessNext, 'qq:2');
  assert.equal(body.gaplessTicket, ticket);
  assert.equal(body.decoderEnd, true);
  await client.onEnded(track.id, 1, 1);
  assert.equal(body.gaplessTicket, undefined);
  assert.equal(body.gaplessNext, undefined);
});
