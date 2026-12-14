import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createHandler } from '../server/api.js';
import { createLocalServer } from '../server/local-server.js';

const token = 'a'.repeat(64);
const track = sourceId => ({
  sourceId: String(sourceId), platform: 'netease', title: `歌曲 ${sourceId}`,
  artist: '测试歌手', duration: 180, requestedBy: '不得继承',
});
const summary = id => ({ id: `netease:${id}`, title: `歌曲 ${id}`, artist: '测试歌手' });

function http(url, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const request = httpRequest(url, { method, headers, signal: AbortSignal.timeout(5000) }, resolve);
    request.on('error', reject);
    request.end(body);
  });
}

async function fixture(t, configuredToken = token) {
  const directory = await mkdtemp(join(tmpdir(), 'tongpin-xeno-'));
  const dbPath = join(directory, 'room.sqlite');
  let app;
  let base;
  let xenoRoomId;
  let now = Date.now();
  const searchCalls = [];
  const start = async () => {
    const handler = createHandler({
      now: () => now,
      requireAccountDevice: false,
      searchTracks: async (query, options) => {
        searchCalls.push({ query, ...options });
        return { tracks: [track(1), track(2), track(3)], platforms: [{ platform: 'netease', state: 'ok', total: 3 }] };
      },
    });
    app = createLocalServer({
      dbPath, handler, eventInterval: 60_000,
      env: {
        PUBLIC_ORIGIN: 'https://listen.test', ALLOWED_USERNAMES: 'Alice,Bob',
        LISTEN_TOGETHER_XENO_TOKEN: configuredToken, LISTEN_TOGETHER_XENO_ROOM_ID: xenoRoomId,
      },
    });
    const { port } = await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${port}`;
  };
  t.after(async () => { await app?.close(); await rm(directory, { recursive: true, force: true }); });
  await start();
  const request = async (path, { data, browser = false, headers = {} } = {}) => {
    const response = await http(base + path, {
      method: data === undefined ? 'GET' : 'POST',
      headers: {
        ...(browser ? { host: 'listen.test', ...(data === undefined ? {} : { origin: 'https://listen.test' }) } : {}),
        ...(data === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    });
    const chunks = [];
    for await (const chunk of response) chunks.push(chunk);
    return { response, status: response.statusCode, data: JSON.parse(Buffer.concat(chunks)) };
  };
  const bridge = (path, data) => request(`/api/xeno/${path}`, { data, headers: { authorization: `Bearer ${token}` } });
  const login = async username => {
    const result = await request('/api/login', { browser: true, data: { username } });
    assert.equal(result.status, 200);
    return result.response.headers['set-cookie'].find(value => value.startsWith('tongpin_sid=')).split(';')[0];
  };
  const browser = (path, cookie, data) => request(path, { browser: true, headers: { cookie }, data });
  return {
    request, bridge, login, browser, searchCalls, get base() { return base; },
    advanceTime(ms) { now += ms; },
    storedRoom(id = 'shared') { return app.db.prepare('SELECT revision, state_json FROM room WHERE id = ?').bind(id).first(); },
    async restart(roomId = xenoRoomId) { xenoRoomId = roomId; await app.close(); await start(); },
  };
}

test('Xeno routes are disabled without a valid dedicated token', async t => {
  const f = await fixture(t, 'short');
  assert.equal((await f.bridge('events')).status, 404);
  assert.equal((await f.bridge('search', { query: '歌曲' })).status, 404);
  assert.equal((await f.bridge('playing')).status, 404);
  assert.deepEqual(f.searchCalls, []);
});

test('Xeno routes require direct loopback and bearer auth and do not unlock browser routes', async t => {
  const f = await fixture(t);
  assert.equal((await f.request('/api/xeno/events')).status, 401);
  assert.equal((await f.request('/api/xeno/playing')).status, 401);
  assert.equal((await f.request('/api/xeno/events', { headers: { authorization: `Bearer ${'b'.repeat(64)}` } })).status, 401);
  for (const headers of [{ host: 'listen.test' }, { 'x-forwarded-for': '203.0.113.2' }, { origin: 'http://localhost' }, { cookie: 'browser=1' }]) {
    assert.equal((await f.request('/api/xeno/events', { headers: { authorization: `Bearer ${token}`, ...headers } })).status, 404);
    assert.equal((await f.request('/api/xeno/playing', { headers: { authorization: `Bearer ${token}`, ...headers } })).status, 404);
  }
  assert.equal((await f.request('/api/room', { browser: true, headers: { authorization: `Bearer ${token}` } })).status, 401);
  assert.deepEqual((await f.bridge('events')).data, { cursor: 0, events: [] });
  assert.equal((await f.bridge('events?after=0&after=1')).status, 400);
  assert.equal((await f.bridge('events?after=9007199254740992')).status, 400);
});

test('Xeno playing shows server-time progress, preserves paused progress and projects natural ends without changing the room', async t => {
  const f = await fixture(t);
  const status = async () => {
    const result = await f.bridge('playing');
    assert.equal(result.status, 200);
    return result.data;
  };
  const empty = { current: null, positionSeconds: 0, durationSeconds: 0, playing: false, nextTitle: null };
  const song = id => ({ title: `歌曲 ${id}`, artist: '测试歌手', source: 'netease' });
  const initial = await f.storedRoom();
  assert.deepEqual(await status(), empty);
  assert.deepEqual(await f.storedRoom(), initial);

  const alice = await f.login('Alice');
  await f.browser('/api/search?q=歌曲', alice);
  const act = async data => {
    const result = await f.browser('/api/room', alice, data);
    assert.equal(result.status, 200);
    return result.data.room;
  };
  await act({ action: 'enqueue', trackId: 'netease:1' });
  await act({ action: 'enqueue', trackId: 'netease:2' });
  const first = { current: song(1), durationSeconds: 180, nextTitle: '歌曲 2' };
  assert.deepEqual(await status(), { ...first, positionSeconds: 0, playing: false });
  await act({ action: 'play' });
  f.advanceTime(3_250);
  assert.deepEqual(await status(), { ...first, positionSeconds: 3.25, playing: true });
  await act({ action: 'pause' });
  f.advanceTime(4_000);
  assert.deepEqual(await status(), { ...first, positionSeconds: 3.25, playing: false });

  await act({ action: 'seek', position: 179 });
  await act({ action: 'play' });
  f.advanceTime(2_000);
  const beforeNaturalEnd = await f.storedRoom();
  const second = { current: song(2), durationSeconds: 180, nextTitle: null };
  assert.deepEqual(await status(), { ...second, positionSeconds: 0, playing: false });
  assert.deepEqual(await f.storedRoom(), beforeNaturalEnd);

  const transitioned = (await f.browser('/api/room', alice)).data.room;
  assert.equal(transitioned.current.id, 'netease:2');
  await act({ action: 'ready', currentId: transitioned.current.id, playbackVersion: transitioned.playbackVersion });
  assert.deepEqual(await status(), { ...second, positionSeconds: 0, playing: false });
  f.advanceTime(1_000);
  assert.deepEqual(await status(), { ...second, positionSeconds: 0.25, playing: true });
  await act({ action: 'seek', position: 179 });
  f.advanceTime(2_000);
  const beforeFinish = await f.storedRoom();
  assert.deepEqual(await status(), empty);
  assert.deepEqual(await f.storedRoom(), beforeFinish);
});

test('Xeno can only request its own canonical results and refreshes the room immediately', async t => {
  const f = await fixture(t);
  const alice = await f.login('Alice');
  await f.browser('/api/search?q=browser', alice);
  assert.equal((await f.bridge('request', { trackId: 'netease:1', requestId: 'request-1' })).status, 403);
  assert.equal((await f.bridge('search', { query: 'x'.repeat(81) })).status, 400);
  const search = await f.bridge('search', { query: '歌曲' });
  assert.equal(search.status, 200);
  assert.deepEqual(search.data, { tracks: [summary(1), summary(2), summary(3)] });
  assert.equal(f.searchCalls.at(-1).cookie, undefined);

  const stream = await http(f.base + '/api/room/events', {
    headers: { host: 'listen.test', cookie: alice },
  });
  assert.equal(stream.statusCode, 200);
  const reader = stream[Symbol.asyncIterator]();
  try {
    const initial = new TextDecoder().decode((await reader.next()).value);
    assert.match(initial, /event: room/);
    const requested = await f.bridge('request', {
      trackId: 'netease:1', requestId: 'request-1', title: '伪造', requestedBy: 'Alice',
    });
    assert.equal(requested.status, 200);
    assert.deepEqual(requested.data, { track: summary(1) });
    const update = new TextDecoder().decode((await reader.next()).value);
    assert.match(update, /"requestedBy":"Xeno"/);
    assert.doesNotMatch(update, /xenoRequests|xenoSkipVotes|request-1|伪造/);
  } finally {
    stream.destroy();
  }
  const revision = (await f.browser('/api/room', alice)).data.room.revision;
  await f.restart();
  assert.deepEqual((await f.bridge('request', { trackId: 'netease:1', requestId: 'request-1' })).data, { track: summary(1) });
  assert.equal((await f.bridge('request', { trackId: 'netease:2', requestId: 'request-1' })).status, 409);
  const room = (await f.browser('/api/room', alice)).data.room;
  assert.equal(room.revision, revision);
  assert.equal(room.current.requestedBy, 'Xeno');
  assert.equal(room.current.title, '歌曲 1');
  assert.deepEqual((await f.bridge('events?after=0')).data.events, []);
});

test('only a successful first browser skip vote creates a durable, ordered notification', async t => {
  const f = await fixture(t);
  const alice = await f.login('Alice');
  const bob = await f.login('Bob');
  await f.browser('/api/search?q=歌曲', alice);
  const act = (cookie, data) => f.browser('/api/room', cookie, data);
  for (const id of [1, 2, 3]) assert.equal((await act(alice, { action: 'enqueue', trackId: `netease:${id}` })).status, 200);
  const baseline = (await f.bridge('events')).data;
  assert.deepEqual(baseline.events, []);
  assert.equal((await act(alice, { action: 'vote', currentId: 'netease:3' })).status, 409);
  const first = await act(alice, { action: 'vote', currentId: 'netease:1' });
  assert.equal(first.status, 200);
  assert.equal((await act(alice, { action: 'vote', currentId: 'netease:1' })).status, 409);
  assert.equal((await act(bob, { action: 'vote', currentId: 'netease:1' })).status, 200);
  const next = await act(bob, { action: 'vote', currentId: 'netease:2' });
  assert.equal(next.status, 200);
  const ids = [first.data.room.revision, next.data.room.revision];
  assert.equal('xenoSkipVotes' in next.data.room, false);
  assert.deepEqual((await f.bridge(`events?after=${baseline.cursor}`)).data, {
    cursor: ids[1], events: [{ id: ids[0], nextTitle: '歌曲 2' }, { id: ids[1], nextTitle: '歌曲 3' }],
  });
  assert.deepEqual((await f.bridge('events')).data, { cursor: ids[1], events: [] });
  await f.restart();
  assert.deepEqual((await f.bridge(`events?after=${ids[0]}`)).data, { cursor: ids[1], events: [{ id: ids[1], nextTitle: '歌曲 3' }] });
  f.advanceTime(120_001);
  assert.deepEqual((await f.bridge(`events?after=${baseline.cursor}`)).data, { cursor: ids[1], events: [] });
});

test('an immediate solo skip records the first queued song before advancing', async t => {
  const f = await fixture(t);
  const alice = await f.login('Alice');
  await f.browser('/api/search?q=歌曲', alice);
  const act = data => f.browser('/api/room', alice, data);
  for (const id of [1, 2, 3]) assert.equal((await act({ action: 'enqueue', trackId: `netease:${id}` })).status, 200);
  const { cursor } = (await f.bridge('events')).data;
  const result = await act({ action: 'vote', currentId: 'netease:1' });
  assert.equal(result.data.skipped, true);
  assert.equal((await f.bridge('playing')).data.nextTitle, '歌曲 3');
  assert.deepEqual((await f.bridge(`events?after=${cursor}`)).data.events, [{ id: result.data.room.revision, nextTitle: '歌曲 2' }]);
});

test('Xeno requests, playback and skip notices stay in the configured private room', async t => {
  const f = await fixture(t);
  const alice = await f.login('Alice');
  const bob = await f.login('Bob');
  const create = (cookie, name) => f.browser('/api/spaces', cookie, {
    action: 'create', name, code: name,
  });
  const target = (await create(alice, 'target-room')).data.room.id;
  const other = (await create(bob, 'another-room')).data.room.id;
  const inRoom = id => `?space=room&roomId=${id}`;
  const beforeLegacy = await f.storedRoom();
  const beforeOther = await f.storedRoom(other);
  await f.restart(target);
  assert.equal((await f.bridge('search', { query: '歌曲' })).status, 200);

  const stream = await http(f.base + '/api/room/events' + inRoom(target), {
    headers: { host: 'listen.test', cookie: alice },
  });
  assert.equal(stream.statusCode, 200);
  const reader = stream[Symbol.asyncIterator]();
  try {
    assert.match(new TextDecoder().decode((await reader.next()).value), /event: room/);
    const first = await f.bridge('request', {
      trackId: 'netease:1', requestId: 'target-1', roomId: other,
    });
    assert.deepEqual(first.data, { track: summary(1) });
    assert.match(new TextDecoder().decode((await reader.next()).value), /"requestedBy":"Xeno"/);
  } finally {
    stream.destroy();
  }
  const second = await f.bridge('request', { trackId: 'netease:2', requestId: 'target-2' });
  assert.equal(second.status, 200);
  assert.equal((await f.bridge('playing')).data.current.title, '歌曲 1');
  assert.equal((await f.bridge('playing')).data.nextTitle, '歌曲 2');
  assert.deepEqual(await f.storedRoom(), beforeLegacy);
  assert.deepEqual(await f.storedRoom(other), beforeOther);

  const { cursor } = (await f.bridge('events')).data;
  await f.browser('/api/search?q=歌曲' + '&' + inRoom(other).slice(1), bob);
  for (const id of [1, 3]) {
    const outside = await f.browser('/api/room' + inRoom(other), bob, {
      action: 'enqueue', trackId: `netease:${id}`,
    });
    assert.equal(outside.status, 200);
  }
  assert.equal((await f.browser('/api/room' + inRoom(other), bob, {
    action: 'vote', currentId: 'netease:1',
  })).status, 200);
  assert.deepEqual((await f.bridge(`events?after=${cursor}`)).data.events, []);
  assert.equal(JSON.parse((await f.storedRoom(other)).state_json).xenoSkipVotes, undefined);

  const firstVote = await f.browser('/api/room' + inRoom(target), alice, {
    action: 'vote', currentId: 'netease:1',
  });
  assert.equal(firstVote.status, 200);
  assert.deepEqual((await f.bridge(`events?after=${cursor}`)).data.events, [
    { id: firstVote.data.room.revision, nextTitle: '歌曲 2' },
  ]);
  assert.equal((await f.bridge('playing')).data.current.title, '歌曲 2');
});

test('Xeno reports an unavailable configured room without falling back to the shared one', async t => {
  const f = await fixture(t);
  const before = await f.storedRoom();
  await f.restart('00000000-0000-4000-8000-000000000000');
  for (const [path, body] of [
    ['playing', undefined],
    ['events', undefined],
    ['search', { query: '歌曲' }],
    ['request', { trackId: 'netease:1', requestId: 'unbound-room' }],
  ]) {
    const result = await f.bridge(path, body);
    assert.equal(result.status, 404);
    assert.equal(result.data.error.code, 'bridge-unavailable');
  }
  assert.deepEqual(await f.storedRoom(), before);
});

test('legacy room random pools accept idempotent bridge requests and report only committed next draws', async t => {
  const f = await fixture(t);
  const alice = await f.login('Alice');
  await f.bridge('search', { query: '歌曲' });
  for (const id of [1, 2]) {
    assert.equal((await f.bridge('request', { trackId: `netease:${id}`, requestId: `pool-request-${id}` })).status, 200);
  }
  let changed = await f.browser('/api/room', alice, { action: 'room-playback-mode', mode: 'random' });
  assert.equal(changed.status, 200);
  assert.deepEqual(changed.data.room.roomPlayback.pool.map(track => track.id), ['netease:1', 'netease:2']);
  assert.equal(changed.data.room.queue[0].id, 'netease:2');
  assert.equal((await f.bridge('request', { trackId: 'netease:3', requestId: 'pool-request-3' })).status, 200);
  const beforeReplay = await f.storedRoom();
  const next = JSON.parse(beforeReplay.state_json).queue[0];
  assert.ok(['netease:2', 'netease:3'].includes(next.id));
  assert.deepEqual((await f.bridge('request', { trackId: 'netease:3', requestId: 'pool-request-3' })).data, { track: summary(3) });
  assert.deepEqual(await f.storedRoom(), beforeReplay, 'a retried bridge request does not add or reroll');
  assert.equal((await f.bridge('playing')).data.nextTitle, next.title);
  changed = await f.browser('/api/room', alice, { action: 'play' });
  assert.equal(changed.status, 200);
  f.advanceTime(180_001);
  const beforeProjection = await f.storedRoom();
  const projected = await f.bridge('playing');
  assert.equal(projected.data.current.title, next.title);
  assert.equal(projected.data.nextTitle, null, 'a read-only projection cannot commit a second random draw');
  assert.deepEqual(await f.storedRoom(), beforeProjection);
  const settled = (await f.browser('/api/room', alice)).data.room;
  assert.equal(settled.current.id, next.id);
  assert.deepEqual(settled.roomPlayback.pool.map(track => track.id), ['netease:2', 'netease:3']);
  assert.notEqual(settled.queue[0].id, settled.current.id);
});

test('a named room and the read-only bridge agree while a buffered tail finishes', async t => {
  const f = await fixture(t);
  const alice = await f.login('Alice');
  const id = (await f.browser('/api/spaces', alice, {
    action: 'create', name: 'Ending', code: 'Ending-room',
  })).data.room.id;
  await f.restart(id);
  await f.bridge('search', { query: '歌曲' });
  for (const n of [1, 2]) {
    const res = await f.bridge('request', { trackId: 'netease:' + n, requestId: 'tail-track-' + n });
    assert.equal(res.status, 200);
  }
  const room = async data => (await f.browser('/api/room?space=room&roomId=' + id, alice, data)).data.room;
  const current = await room({ action: 'play' });
  f.advanceTime(178_500);
  await room({ action: 'ready', currentId: current.current.id, playbackVersion: current.playbackVersion, tailMs: 420 });
  const before = await f.storedRoom(id);
  f.advanceTime(1_800);
  assert.equal((await room()).current.id, 'netease:1');
  assert.equal((await f.bridge('playing')).data.current.title, '歌曲 1');
  f.advanceTime(200);
  assert.equal((await f.bridge('playing')).data.current.title, '歌曲 2');
  assert.deepEqual(await f.storedRoom(id), before);
  assert.equal((await room()).current.id, 'netease:2');
});
