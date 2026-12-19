import test from 'node:test';
import assert from 'node:assert/strict';
import { RoomClient } from '../public/room-client.js';

const flush = () => new Promise(resolve => setImmediate(resolve));
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
const first = { id: 'netease:1', title: '甲', duration: 200, sourceId: '1', platform: 'netease' };
const next = { ...first, id: 'netease:2', title: '乙', sourceId: '2' };
const clip = { ...first, id: 'bilibili:3', title: '丙', sourceId: '3', platform: 'bilibili' };
const snapshot = (username = '云台') => ({
  user: { username }, favorites: [], playlists: [], history: [], serverTime: 100_000, serverReceivedAt: 100_000,
  room: { revision: 1, playbackVersion: 1, current: first, queue: [], playing: true, position: 15,
    updatedAt: 100_000, members: [{ id: username, name: username }], votes: [] },
});

async function connect(t, respond, { eventTarget = new EventTarget(), user = () => '云台' } = {}) {
  const client = new RoomClient({
    storage: null, sessionStorage: null, diagnostics: null, clock: () => 100_000, pollInterval: 0,
    eventSourceFactory: null, eventTarget,
    fetchImpl: async (path, options) => path === '/api/bootstrap' ? json(snapshot(user()))
      : respond({ path, method: options.method, body: options.body && JSON.parse(options.body) }),
  });
  t.after(() => client.disconnect());
  await client.connect();
  return client;
}

test('favorites list writes wait for each other, not for or against room control', async t => {
  const held = Promise.withResolvers();
  const requests = [];
  const c = await connect(t, async r => {
    requests.push(r);
    if (r.path === '/api/room') {
      const data = snapshot();
      return json({ ...data, room: { ...data.room, revision: 2, playbackVersion: 2, playing: false } });
    }
    if (r.path === '/api/favorites/bilibili') return json({ track: clip, favorites: [clip, next, first] });
    if (r.body.trackId === first.id) return held.promise;
    return json({ favorites: [next, first] });
  });
  const one = c.toggleLike();
  const two = c.toggleLike(next.id);
  const three = c.saveBilibiliVideo({ trackId: clip.id });
  await c.togglePlay();
  assert.equal(c.getState().playing, false);
  assert.deepEqual(requests.map(r => r.path), ['/api/favorites', '/api/room']);
  held.resolve(json({ favorites: [first] }));
  const result = await Promise.all([one, two, three]);
  assert.equal(result[2].id, clip.id);
  assert.deepEqual(requests.map(r => r.path), ['/api/favorites', '/api/room', '/api/favorites', '/api/favorites/bilibili']);
  assert.deepEqual(c.getState().liked, [clip.id, next.id, first.id]);
});

test('lost acknowledgement makes one personal read, never another toggle', async t => {
  const calls = [];
  const c = await connect(t, async r => {
    calls.push(r);
    if (r.method === 'POST') throw new TypeError('offline');
    return json({ username: '云台', favorites: [first] });
  });
  await c.toggleLike();
  assert.deepEqual(c.getState().liked, [first.id]);
  await assert.rejects(c.toggleLike(), e => e.code === 'NETWORK_ERROR');
  assert.deepEqual(calls.map(r => r.method), ['POST', 'GET', 'POST', 'GET']);
  assert.deepEqual(calls.filter(r => r.body).map(r => r.body.liked), [true, false]);
  assert.deepEqual(c.getState().liked, [first.id]);
});

test('permission failure does not read or retry, and the next independent choice is saved', async t => {
  const calls = [];
  const c = await connect(t, async r => {
    calls.push(r);
    if (r.body.trackId === first.id) return json({ error: { code: 'forbidden' } }, 403);
    return json({ favorites: [next] });
  });
  await Promise.all([assert.rejects(c.toggleLike(), e => e.status === 403), c.toggleLike(next.id)]);
  assert.deepEqual(calls.map(r => r.method), ['POST', 'POST']);
  assert.deepEqual(c.getState().liked, [next.id]);
});

test('an expired account cannot finish a queued favorite on a new login', async t => {
  const held = Promise.withResolvers();
  const requests = [];
  let username = '云台';
  const c = await connect(t, async r => {
    requests.push(r.body);
    return r.body.owner === '云台' ? held.promise : json({ favorites: [next] });
  }, { user: () => username });
  const jobs = [c.toggleLike(), c.toggleLike(next.id)].map(job => assert.rejects(job, e => e.code === 'SESSION_CHANGED'));
  username = '柠檬';
  await c.connect();
  await c.toggleLike(next.id);
  held.resolve(json({ favorites: [first] }));
  await Promise.all(jobs);
  assert.deepEqual(requests.map(r => r.owner), ['云台', '柠檬']);
  assert.deepEqual(c.getState().liked, [next.id]);
});

function channelTarget() {
  const target = new EventTarget();
  target.BroadcastChannel = class {
    sent = [];
    constructor() { target.channel = this; }
    postMessage(data) { this.sent.push(data); }
    close() { this.closed = true; }
    signal(data = 'changed') { this.onmessage({ data }); }
  };
  return target;
}

test('another tab only invalidates its own account and an older read cannot undo a newer write', async t => {
  const held = Promise.withResolvers();
  const target = channelTarget();
  let reads = 0;
  const c = await connect(t, async r => {
    if (r.method === 'POST') return json({ favorites: [first] });
    reads++;
    if (reads === 1) return held.promise;
    return json({ username: '柠檬', favorites: [next] });
  }, { eventTarget: target });
  const { channel } = target;
  channel.signal('wrong');
  assert.equal(reads, 0);
  channel.signal();
  await c.toggleLike();
  held.resolve(json({ username: '云台', favorites: [] }));
  await flush();
  channel.signal();
  await flush();
  assert.equal(reads, 2);
  assert.deepEqual(channel.sent, ['changed']);
  assert.deepEqual(c.getState().liked, [first.id]);
  c.disconnect();
  assert.ok(channel.closed);
  channel.signal();
  assert.equal(reads, 2);
});

test('several invalidations during a save result in one read once the write completes', async t => {
  const held = Promise.withResolvers();
  const target = channelTarget();
  let reads = 0;
  const c = await connect(t, async r => {
    if (r.method === 'POST') return held.promise;
    reads++;
    return json({ username: '云台', favorites: [next, first] });
  }, { eventTarget: target });
  const job = c.toggleLike();
  target.channel.signal();
  target.channel.signal();
  assert.equal(reads, 0);
  held.resolve(json({ favorites: [first] }));
  await job;
  await flush();
  assert.equal(reads, 1);
  assert.deepEqual(c.getState().liked, [next.id, first.id]);
});

test('disabled or unavailable cross-tab messages do not break login, saving or disconnect', async t => {
  const fail = () => { throw new DOMException('disabled', 'SecurityError'); };
  for (const mode of ['read', 'open', 'send']) {
    const target = new EventTarget();
    if (mode === 'read') Object.defineProperty(target, 'BroadcastChannel', { get: fail });
    if (mode === 'open') target.BroadcastChannel = class { constructor() { fail(); } };
    if (mode === 'send') target.BroadcastChannel = class { postMessage() { fail(); } close() {} };
    const c = await connect(t, () => json({ favorites: [first] }), { eventTarget: target });
    await c.toggleLike();
    assert.deepEqual(c.getState().liked, [first.id]);
    assert.equal(c.getState().playing, true);
    c.disconnect();
  }
});
