import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createHandler } from '../server/api.js';
import { createLocalServer } from '../server/local-server.js';

const token = 'a'.repeat(64);
const roomCode = 'test-listening-room-secret';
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
  let now = Date.now();
  const searchCalls = [];
  const start = async () => {
    const handler = createHandler({
      now: () => now,
      searchTracks: async (query, options) => {
        searchCalls.push({ query, ...options });
        return { tracks: [track(1), track(2), track(3)], platforms: [{ platform: 'netease', state: 'ok', total: 3 }] };
      },
    });
    app = createLocalServer({
      dbPath, handler, eventInterval: 60_000,
      env: { PUBLIC_ORIGIN: 'https://listen.test', ROOM_ENTRY_CODE: roomCode, ALLOWED_USERNAMES: 'Alice,Bob', LISTEN_TOGETHER_XENO_TOKEN: configuredToken },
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
    const entry = await request('/api/room/access', { browser: true, data: { code: roomCode } });
    assert.equal(entry.status, 200);
    const access = entry.response.headers['set-cookie'][0].split(';')[0];
    const result = await request('/api/login', { browser: true, headers: { cookie: access }, data: { username } });
    assert.equal(result.status, 200);
    const sid = result.response.headers['set-cookie'].find(value => value.startsWith('tongpin_sid=')).split(';')[0];
    return `${access}; ${sid}`;
  };
  const browser = (path, cookie, data) => request(path, { browser: true, headers: { cookie }, data });
  return {
    request, bridge, login, browser, searchCalls, get base() { return base; },
    advanceTime(ms) { now += ms; },
    async restart() { await app.close(); await start(); },
  };
}

test('Xeno routes are disabled without a valid dedicated token', async t => {
  const f = await fixture(t, 'short');
  assert.equal((await f.bridge('events')).status, 404);
  assert.equal((await f.bridge('search', { query: '歌曲' })).status, 404);
  assert.deepEqual(f.searchCalls, []);
});

test('Xeno routes require direct loopback and bearer auth and do not unlock browser routes', async t => {
  const f = await fixture(t);
  assert.equal((await f.request('/api/xeno/events')).status, 401);
  assert.equal((await f.request('/api/xeno/events', { headers: { authorization: `Bearer ${'b'.repeat(64)}` } })).status, 401);
  for (const headers of [{ host: 'listen.test' }, { 'x-forwarded-for': '203.0.113.2' }, { origin: 'http://localhost' }, { cookie: 'browser=1' }]) {
    assert.equal((await f.request('/api/xeno/events', { headers: { authorization: `Bearer ${token}`, ...headers } })).status, 404);
  }
  assert.equal((await f.request('/api/room', { browser: true, headers: { authorization: `Bearer ${token}` } })).status, 401);
  assert.deepEqual((await f.bridge('events')).data, { cursor: 0, events: [] });
  assert.equal((await f.bridge('events?after=0&after=1')).status, 400);
  assert.equal((await f.bridge('events?after=9007199254740992')).status, 400);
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
  assert.deepEqual((await f.bridge(`events?after=${baseline.cursor}`)).data, { cursor: ids[1], events: ids.map(id => ({ id })) });
  assert.deepEqual((await f.bridge('events')).data, { cursor: ids[1], events: [] });
  await f.restart();
  assert.deepEqual((await f.bridge(`events?after=${ids[0]}`)).data, { cursor: ids[1], events: [{ id: ids[1] }] });
  f.advanceTime(120_001);
  assert.deepEqual((await f.bridge(`events?after=${baseline.cursor}`)).data, { cursor: ids[1], events: [] });
});
