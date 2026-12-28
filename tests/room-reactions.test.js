import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activeReactions } from '../public/room-reactions.js';
import { RoomClient } from '../public/room-client.js';
import { createHandler } from '../server/api.js';
import { LocalDatabase } from '../server/local-db.js';
import { MemoryPresence } from '../server/memory-presence.js';

async function setup(t) {
  const DB = new LocalDatabase({ dbPath: ':memory:' });
  t.after(() => DB.close());
  const env = { DB, PRESENCE: new MemoryPresence(), ALLOWED_USERNAMES: '甲,乙,丙,丁' };
  let now = Date.now();
  const tracks = ['1', '2'].map(sourceId => ({ platform: 'netease', sourceId, title: '合成信号', artist: '测试', duration: 180 }));
  const handler = createHandler({ now: () => now, importPlaylist: async () =>
    ({ platform: 'netease', id: '123', title: '测试', tracks, total: 2 }) });
  async function request(path, cookie, data, expected = 200) {
    const origin = 'http://127.0.0.1';
    const response = await handler(new Request(origin + path, {
      method: data ? 'POST' : 'GET',
      headers: { origin, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      body: data ? JSON.stringify(data) : undefined,
    }), env);
    const result = await response.json();
    assert.equal(response.status, expected, JSON.stringify(result.error));
    return path.startsWith('/api/login') ? response.headers.get('set-cookie').split(';')[0] : result;
  }
  const login = username => request('/api/login?space=solo', null, { username });
  const a = await login('甲');
  const b = await login('乙');
  const c = await login('丙');
  await request('/api/playlists/import', a, { url: 'netease:123' });
  const { room: { id } } = await request('/api/spaces', a, { action: 'create', name: '测试房' }, 201);
  const path = '/api/room?space=room&roomId=' + id;
  const join = who => request('/api/spaces', who, { action: 'join', expectedRoomId: id });
  await join(b);
  const act = async (who, data, status) => (await request(path, who,
    data ? { requestId: crypto.randomUUID().replaceAll('-', ''), sentAt: now, ...data } : undefined, status)).room;
  const intent = room => ({ currentId: room.current.id, playbackVersion: room.playbackVersion, roomId: id });
  await act(a, { action: 'enqueue', trackId: 'netease:1' });
  const room = await act(a, { action: 'enqueue', trackId: 'netease:2' });
  const pulse = { action: 'room-reaction', label: '好听', ...intent(room) };
  const replay = { action: 'room-replay', proposalId: null, ...intent(room) };
  return { a, b, c, login, request, act, join, room, pulse, replay, intent, DB, advance(ms) { now += ms; } };
}

test('room feed is live, ephemeral, scoped and rate limited independently of playback', async t => {
  const { a, b, c, act, request, room, pulse, DB, advance } = await setup(t);
  await act(a, pulse);
  await act(b, { ...pulse, label: '鼓掌' });
  const peer = await act(b);
  assert.equal(peer.revision, room.revision);
  assert.equal(peer.playbackVersion, room.playbackVersion);
  assert.deepEqual(peer.reactions.events.map(e => e.name), ['甲', '乙']);
  assert.deepEqual(peer.reactions.events.map(e => e.label), [pulse.label, '鼓掌']);
  assert.ok(peer.reactions.events.every(e => !('text' in e) && !('position' in e)));
  assert.deepEqual((await act(a)).reactions, peer.reactions);
  assert.equal(JSON.stringify(await DB.prepare('SELECT state_json FROM room').all()).includes(peer.reactions.events[0].id), false);
  await act(a, pulse, 429);
  await act(b, pulse, 429);
  await act(a, { ...pulse, label: '无效' }, 400);
  await act(a, { ...pulse, roomId: 'elsewhere' }, 403);
  await act(c, pulse, 409);
  await request('/api/room?space=solo', c, pulse, 403);
  advance(6001);
  assert.deepEqual((await act(a)).reactions.events, []);
});

test('legacy timed messages are rejected without changing playback or the room feed', async t => {
  const { a, b, act, room, intent } = await setup(t);
  await act(a, { action: 'room-note', text: '旧版客户端', position: 14, ...intent(room) }, 400);
  const peer = await act(b);
  assert.equal(peer.playbackVersion, room.playbackVersion);
  assert.equal(peer.revision, room.revision);
  assert.deepEqual(peer.reactions.events, []);
});

test('same performance survives transport, old intents and prior songs cannot leak', async t => {
  const { a, b, act, room, pulse, intent } = await setup(t);
  await act(a, pulse);
  let next = room;
  for (const action of ['play', 'seek', 'pause']) {
    next = await act(a, { action, position: 14, ...intent(next) });
    assert.equal(next.reactions.events.length, 1);
  }
  await act(b, pulse, 409);
  await act(a, { action: 'vote' });
  const changed = await act(b, { action: 'vote' });
  assert.notEqual(changed.current.id, room.current.id);
  assert.deepEqual(changed.reactions.events, []);
  await act(a, pulse, 409);
});

test('strict replay majority is independent of skip and concurrent confirmations commit once', async t => {
  const { a, b, act, replay, pulse, room } = await setup(t);
  await act(a, pulse);
  await act(a, { action: 'vote' });
  const proposal = await act(a, replay);
  assert.deepEqual(proposal.reactions.replay.yes, ['甲']);
  assert.equal(proposal.playbackVersion, room.playbackVersion);
  assert.equal(proposal.threshold, 2);
  const accept = { ...replay, proposalId: proposal.reactions.replay.id };
  await act(a, accept, 409);
  const pair = await Promise.allSettled([act(b, accept), act(b, accept)]);
  assert.equal(pair.filter(r => r.status === 'fulfilled').length, 1);
  const result = await act(b);
  assert.equal(result.playbackVersion, room.playbackVersion + 1);
  assert.equal(result.position, 0);
  assert.ok(result.transition);
  assert.deepEqual(result.votes, ['甲']);
  assert.deepEqual(result.queue, room.queue);
  assert.deepEqual(result.reactions.events, []);
  assert.equal(result.reactions.replay, null);
  await act(b, accept, 409);
});

test('expiry, departure and reconnect discard stale consent', async t => {
  const { a, b, request, act, join, replay, advance } = await setup(t);
  const poll = (await act(a, replay)).reactions.replay;
  advance(16000);
  await act(a);
  await act(b);
  advance(14001);
  assert.equal((await act(a)).reactions.replay, null);
  await act(b, { ...replay, proposalId: poll.id }, 409);
  const second = await act(b, replay);
  assert.ok(second.reactions.replay);
  await request('/api/spaces', b, { action: 'leave' });
  assert.equal((await act(a)).reactions.replay, null);
  await act(b, replay, 409);
  await join(b);
  assert.equal((await act(b)).reactions.replay, null);
});

test('strict ties, simultaneous starts and duplicate sessions cannot manufacture consent', async t => {
  const { a, b, c, login, act, join, replay, room } = await setup(t);
  const d = await login('丁');
  const another = await login('甲');
  for (const member of [another, c, d]) await join(member);
  const first = await act(a, replay);
  assert.equal(first.members.length, 4);
  assert.equal(first.threshold, 3);
  const agree = { ...replay, proposalId: first.reactions.replay.id };
  await act(another, agree, 409);
  await act(b, replay, 409);
  const tied = await act(b, agree);
  assert.equal(tied.playbackVersion, room.playbackVersion);
  assert.equal(tied.reactions.replay.yes.length, 2);
  assert.equal((await act(c, agree)).playbackVersion, room.playbackVersion + 1);
  await act(d, agree, 409);
});

test('leaving removes the account’s reactions and does not deliver to the next room', async t => {
  const { a, b, request, act, join, pulse } = await setup(t);
  await act(a, pulse);
  const other = await request('/api/spaces', a, { action: 'create', name: '第二个房间' }, 201);
  const path = '/api/room?space=room&roomId=' + other.room.id;
  await request(path, a, { action: 'enqueue', trackId: 'netease:1' });
  await request(path, a, pulse, 403);
  assert.deepEqual((await request(path, a)).room.reactions.events, []);
  assert.deepEqual((await act(b)).reactions.events, []);
  await join(a);
  assert.deepEqual((await act(a)).reactions.events, []);
});

test('same millisecond packets are ordered and reconnect snapshots never duplicate the feed', async () => {
  const client = new RoomClient({ storage: null, pollInterval: 0, eventSourceFactory: null });
  const event = { id: 'pulse', name: '甲', label: '好听', expires: 20000 };
  const envelope = (sequence, time) => ({
    room: { revision: 3, playbackVersion: 2, current: { id: 'test', duration: 60 }, members: [], queue: [],
      reactions: { run: 2, sequence, events: sequence ? [event] : [] } },
    serverTime: time,
  });
  assert.ok(client._acceptRoomSnapshot(envelope(0, 10000)));
  assert.ok(client._acceptRoomSnapshot(envelope(1, 10000), { stream: true }));
  assert.equal(client._acceptRoomSnapshot(envelope(0, 10000), { stream: true }), false);
  assert.ok(client._acceptRoomSnapshot(envelope(1, 10050)));
  assert.deepEqual(client.getState().reactions.events, [event]);
  assert.deepEqual(activeReactions([event], 10000), [event]);
  assert.deepEqual(activeReactions([event], 20000), []);
  // An older server may still send a timed message during a rolling update.
  const legacy = { id: 'old', text: '旧版消息', position: 12, expires: 20000 };
  assert.deepEqual(activeReactions([legacy, event], 12000), [event]);
  assert.deepEqual(activeReactions([event], 10000, 12), [event]);
});

test('late retries cannot duplicate a reaction after cooldown or revive it after expiry', async t => {
  const { a, b, act, pulse, advance } = await setup(t);
  const sentAt = (await act(a, pulse)).reactions.events[0].expires - 6000;
  const message = { ...pulse, sentAt, requestId: '1'.repeat(32) };
  const once = await act(b, message);
  assert.equal(once.reactions.events.length, 2);
  advance(2000);
  await act(b, message, 409);
  assert.equal((await act(a)).reactions.events.length, 2);
  advance(13000);
  await act(a, { ...pulse, sentAt }, 409);
  assert.equal((await act(a)).reactions.events.length, 0);
});

test('expiry boundaries apply even when both accounts stay online and playback remains paused', async t => {
  const { a, b, act, pulse, replay, advance, room } = await setup(t);
  await act(a, pulse);
  const proposal = (await act(b, replay)).reactions.replay;
  advance(5999);
  assert.equal((await act(b)).reactions.events.length, 1);
  advance(1);
  assert.equal((await act(a)).reactions.events.length, 0);
  advance(23999);
  assert.equal((await act(b)).reactions.replay.id, proposal.id);
  advance(1);
  await act(a, { ...replay, proposalId: proposal.id }, 409);
  assert.equal((await act(a)).reactions.replay, null);
  const end = await act(a);
  assert.equal(end.members.length, 2);
  assert.equal(end.playbackVersion, room.playbackVersion);
  assert.deepEqual(end.reactions.events, []);
});
