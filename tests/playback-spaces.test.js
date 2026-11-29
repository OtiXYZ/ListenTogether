import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHandler } from '../server/api.js';
import { LocalDatabase } from '../server/local-db.js';
import { MemoryPresence } from '../server/memory-presence.js';
import { ROOM_ABSENCE_LIMIT } from '../server/playback-spaces.js';
import { STARTER_TRACKS } from '../server/recommendations.js';
import { sameRecording } from '../public/song-versions.js';
import { discoveryFeedback } from '../public/discovery-feedback.js';

const ownTrack = { id: 'netease:9001', platform: 'netease', sourceId: '9001', title: '私密房间歌曲', artist: '测试', duration: 180 };
const bilibili = { id: 'bilibili:BV1xK4y1C7V8', platform: 'bilibili', sourceId: 'BV1xK4y1C7V8', title: '私密 B 站歌曲', artist: '测试', duration: 180 };
const origin = 'http://localhost:4180';
const solo = '?space=solo';
const inRoom = room => '?space=room&roomId=' + room.id;
async function fixture(t, { usernames = '甲,乙,丙,旧端', playlist, searchTracks, resolveTrack, homeDaily, musicAccounts, random } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'tongpin-playback-spaces-'));
  const dbPath = join(directory, 'room.sqlite');
  let now = Date.UTC(2026, 10, 12, 0, 0, 0);
  let env;
  let handle;
  function start() {
    handle = createHandler({
      now: () => now,
      random,
      importPlaylist: async () => playlist || ({ platform: 'netease', id: '321', title: '私人歌单', tracks: [ownTrack], total: 1 }),
      ...(searchTracks ? { searchTracks } : {}),
      ...(homeDaily ? { homeDaily } : {}),
      loadBilibiliLink: async () => bilibili,
      fetchBilibiliAudio: async () => new Response('media'),
      fetchLyrics: async () => ({ lrc: '[00:01]歌词' }),
      fetchArtwork: async () => ({ bytes: Buffer.from('cover'), contentType: 'image/png' }),
      resolveTrack: resolveTrack ?? (async track => track.platform === 'bilibili'
        ? { url: 'https://a.bilivideo.com/audio.m4s', kind: 'full', expiresAt: now + 60_000 }
        : { url: 'https://m10.music.126.net/test.mp3', kind: 'full', expiresAt: now + 60_000 }),
    });
    env = { DB: new LocalDatabase({ dbPath }), ALLOWED_USERNAMES: usernames, PRESENCE: new MemoryPresence(), MUSIC_ACCOUNTS: musicAccounts };
  }
  start();
  t.after(async () => { env.DB.close(); await rm(directory, { recursive: true, force: true }); });
  async function request(path, cookie, data, options = {}) {
    const headers = new Headers(options.headers);
    if (cookie) headers.set('Cookie', cookie);
    if (data !== undefined) { headers.set('Origin', options.origin || origin); headers.set('Content-Type', 'application/json'); }
    const response = await handle(new Request(origin + path, {
      method: data === undefined ? 'GET' : 'POST', headers, ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    }), env, options);
    return { status: response.status, headers: response.headers, data: response.headers.get('content-type')?.includes('json') ? await response.json() : await response.text() };
  }
  async function login(username, query = solo) {
    const login = await request('/api/login' + query, null, { username });
    assert.equal(login.status, 200, JSON.stringify(login.data));
    return login.headers.get('set-cookie').split(';')[0];
  }
  return {
    request, login,
    advance(ms) { now += ms; },
    restart() { env.DB.close(); start(); },
    clean() { return handle.cleanupPlaybackSpaces(env); },
    get db() { return env.DB; },
  };
}

test('solo transport isolates accounts, legacy clients and private room state', async t => {
  const f = await fixture(t);
  const alice = await f.login('甲');
  const bob = await f.login('乙');
  const old = await f.login('旧端', '');
  const recommended = await f.request('/api/recommendations', alice);
  assert.deepEqual(recommended.data.tracks, STARTER_TRACKS);
  assert.equal((await f.request('/api/recommendations')).status, 401);
  const [first, second] = STARTER_TRACKS;
  assert.ok(first?.id && second?.id);
  const route = '/api/room' + solo;
  assert.equal((await f.request('/api/bootstrap' + solo, alice)).data.playbackScope, 'solo');
  const selected = await f.request(route, alice, { action: 'select', trackId: first.id });
  assert.equal(selected.status, 200, JSON.stringify(selected.data));
  assert.equal(selected.data.playbackScope, 'solo');
  assert.equal(selected.data.roomId, undefined);
  assert.equal(selected.data.room.current.id, first.id);
  assert.equal(selected.data.room.playing, false);
  assert.equal(selected.data.room.position, 0);
  assert.deepEqual(selected.data.room.members.map(member => member.name), ['甲']);
  assert.equal((await f.request(route, bob)).data.room.current, null);
  const legacy = (await f.request('/api/room', old)).data;
  assert.equal(legacy.room.current, null);
  assert.equal(legacy.playbackScope, undefined);
  await f.request('/api/playlists', alice);
  assert.deepEqual((await f.request('/api/room', old)).data.room.members.map(member => member.name), ['旧端']);
  const queued = await f.request(route, alice, { action: 'enqueue', trackId: second.id });
  const next = await f.request(route, alice, { action: 'next', currentId: first.id, playbackVersion: queued.data.room.playbackVersion });
  assert.equal(next.data.room.current.id, second.id);
  assert.equal(next.data.room.playing, false);
  assert.equal((await f.request(route, alice, { action: 'next' })).status, 409);
  const renamed = await f.request('/api/profile/name' + solo, alice, { username: '甲新' });
  assert.equal(renamed.status, 200, JSON.stringify(renamed.data));
  assert.equal((await f.request(route, alice)).data.room.current.id, second.id);
  assert.equal((await f.request('/api/login' + solo, null, { username: '甲' })).status, 403);
  assert.equal((await f.request('/api/register', null, { username: '甲' })).status, 409);
});

test('joining or creating pauses a sole solo listener while leaving an active second device alone', async t => {
  const f = await fixture(t);
  const alice = await f.login('甲');
  const secondDevice = await f.login('甲');
  const [track] = STARTER_TRACKS;
  const route = '/api/room' + solo;
  await f.request(route, alice, { action: 'select', trackId: track.id });
  await f.request(route, alice, { action: 'play' });
  f.advance(5_000);
  assert.equal((await f.request('/api/spaces', alice, { action: 'join', code: 'Wrong-code' })).status, 404);
  assert.equal((await f.request(route, secondDevice)).data.room.playing, true);
  const fields = { name: '一起听', code: 'First-room' };
  assert.equal((await f.request('/api/spaces', alice, { action: 'create', ...fields })).status, 201);
  assert.equal((await f.request(route, secondDevice)).data.room.playing, true);
  f.advance(3_000);
  assert.equal((await f.request('/api/spaces', secondDevice, { action: 'join', code: fields.code })).status, 200);
  f.advance(15_000);
  const resumed = (await f.request(route, alice)).data.room;
  assert.equal(resumed.current.id, track.id);
  assert.equal(resumed.playing, false);
  assert.equal(resumed.position, 8);
  await f.request(route, alice, { action: 'play' });
  f.advance(2_000);
  assert.equal((await f.request('/api/spaces', alice, { action: 'create', name: '另一个', code: 'Next-room' })).status, 201);
  f.advance(2_000);
  const pausedAfterCreate = (await f.request(route, alice)).data.room;
  assert.equal(pausedAfterCreate.playing, false);
  assert.equal(pausedAfterCreate.position, 10);
});

test('private room codes are unique and membership guards all playback entry points', async t => {
  const f = await fixture(t);
  const alice = await f.login('甲');
  const sameAccountOtherDevice = await f.login('甲');
  const bob = await f.login('乙');
  const carol = await f.login('丙');
  const mutation = { action: 'create', name: '朋友房间', code: '晚风A1' };
  assert.equal((await f.request('/api/spaces', null, mutation)).status, 401);
  assert.equal((await f.request('/api/spaces', alice, mutation, { origin: 'https://outside.invalid' })).status, 403);
  assert.equal((await f.request('/api/spaces', alice, { ...mutation, code: 'a' })).data.error.code, 'invalid-room-code');
  assert.equal((await f.request('/api/spaces', alice, { ...mutation, name: ' ' })).data.error.code, 'invalid-room-name');
  const created = await f.request('/api/spaces', alice, mutation);
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const { room } = created.data;
  assert.equal(room.name, mutation.name);
  assert.deepEqual(Object.keys(room).sort(), ['id', 'name']);
  const row = await f.db.prepare('SELECT code_hash FROM private_rooms WHERE id = ?').bind(room.id).first();
  assert.match(row.code_hash, /^[a-f0-9]{64}$/);
  assert.notDeepEqual(row.code_hash, mutation.code);
  assert.equal((await f.request('/api/spaces', bob, mutation)).data.error.code, 'room-code-taken');
  assert.equal((await f.request('/api/spaces', bob, { action: 'join', code: '晚风a1' })).status, 404);
  assert.equal((await f.request('/api/spaces', sameAccountOtherDevice)).data.room, null);
  assert.equal((await f.request('/api/room' + inRoom(room), sameAccountOtherDevice)).data.error.code, 'space-room-unavailable');
  assert.equal((await f.request('/api/room?space=room', alice)).data.error.code, 'invalid-space');
  const joined = await f.request('/api/spaces', bob, { action: 'join', code: ' 晚风A1 ' });
  assert.deepEqual(joined.data.room, room);
  const other = (await f.request('/api/spaces', carol, { ...mutation, name: '另一间', code: 'another-room' })).data.room;
  assert.ok(other.id);

  await f.request('/api/playlists/import', alice, { url: 'netease:321' });
  const state = await f.request('/api/room' + inRoom(room), alice, { action: 'enqueue', trackId: ownTrack.id });
  assert.equal(state.data.playbackScope, 'room');
  assert.equal(state.data.roomId, room.id);
  assert.equal(state.data.room.current.id, ownTrack.id);
  assert.deepEqual(state.data.room.members.map(member => member.name), ['乙', '甲']);
  for (const path of ['/api/resolve', '/api/lyrics', '/api/artwork']) {
    assert.equal((await f.request(path + inRoom(room) + '&trackId=' + ownTrack.id, bob)).status, 200);
    assert.equal((await f.request(path + inRoom(room) + '&trackId=' + ownTrack.id, carol)).status, 409);
    assert.equal((await f.request(path + inRoom(other) + '&trackId=' + ownTrack.id, carol)).status, 403);
  }
  assert.equal((await f.request('/api/room' + inRoom(room), bob, { action: 'rename', name: '新房间名' })).status, 200);
  assert.deepEqual((await f.request('/api/spaces', alice)).data.room, { ...room, name: '新房间名' });
  assert.equal((await f.request('/api/room' + solo, bob)).data.room.current, null);
  assert.equal((await f.request('/api/room' + inRoom(room), bob, undefined, { passivePresence: true })).data.error.code, 'space-active-elsewhere');
  assert.equal((await f.request('/api/room' + inRoom(room) + '&observe=1', bob)).data.error.code, 'space-active-elsewhere');
  assert.equal((await f.request('/api/room' + inRoom(room), bob, { action: 'play' })).data.error.code, 'space-active-elsewhere');
  assert.deepEqual((await f.request('/api/room' + inRoom(room), alice)).data.room.members.map(member => member.name), ['甲']);
  assert.equal((await f.request('/api/spaces', bob)).data.room.id, room.id);
  assert.equal((await f.request('/api/spaces', bob, { action: 'leave' })).data.room, null);
  assert.equal((await f.request('/api/resolve' + inRoom(room) + '&trackId=' + ownTrack.id, bob)).status, 409);
  assert.equal((await f.request('/api/room' + inRoom(other), carol)).data.room.current, null);
});

test('private Bilibili media handles require current owner, scope and room binding', async t => {
  const f = await fixture(t);
  const alice = await f.login('甲');
  const bob = await f.login('乙');
  const { room } = (await f.request('/api/spaces', alice, { action: 'create', name: '访客房间', code: 'share-2026' })).data;
  await f.request('/api/spaces', bob, { action: 'join', code: 'share-2026' });
  const favorite = await f.request('/api/favorites/bilibili' + inRoom(room), alice, { url: 'https://www.bilibili.com/video/' + bilibili.sourceId });
  assert.equal(favorite.status, 200, JSON.stringify(favorite.data));
  assert.equal((await f.request('/api/room' + inRoom(room), alice, { action: 'enqueue', trackId: bilibili.id })).status, 200);
  const resolved = await f.request('/api/resolve' + inRoom(room) + '&trackId=' + bilibili.id, bob);
  assert.equal(resolved.status, 200, JSON.stringify(resolved.data));
  const path = resolved.data.mediaPath;
  assert.match(path, /^\/api\/bilibili\/media\/[a-f0-9]{32}$/);
  assert.equal((await f.request(path, bob)).status, 200);
  assert.equal((await f.request(path, alice)).status, 404);
  await f.request('/api/room' + solo, bob);
  assert.equal((await f.request(path, bob)).status, 404);
  await f.request('/api/spaces', bob, { action: 'leave' });
  assert.equal((await f.request(path, bob)).status, 404);
});

test('fixed rooms survive inactivity and restart, then renew the expiry window when used again', async t => {
  const f = await fixture(t);
  const alice = await f.login('甲');
  const bob = await f.login('乙');
  const { room } = (await f.request('/api/spaces', alice, { action: 'create', name: '固定房间', code: 'Fixed-2026' })).data;
  const path = '/api/room' + inRoom(room);
  const [current, queued] = STARTER_TRACKS;
  for (const track of [current, queued]) {
    assert.equal((await f.request(path, alice, { action: 'enqueue', trackId: track.id })).status, 200);
  }
  const activityTime = async () => (await f.db.prepare('SELECT last_active_at FROM private_rooms WHERE id = ?').bind(room.id).first()).last_active_at;
  const createdAt = await activityTime();
  const longIdle = ROOM_ABSENCE_LIMIT + 1;
  await f.db.prepare("UPDATE room SET state_json = json_set(state_json, '$.fixedRoom', json('true')) WHERE id = ?").bind(room.id).run();
  f.advance(longIdle);
  f.restart();
  await f.clean();
  assert.equal((await f.request('/api/spaces', alice)).data.room.id, room.id);
  assert.equal(await activityTime(), createdAt, 'checking membership alone does not count as activity');
  assert.equal((await f.request('/api/spaces', bob, { action: 'join', code: 'Fixed-2026' })).status, 200);
  assert.equal(await activityTime(), createdAt + longIdle);

  f.advance(longIdle);
  const resumed = await f.request(path, bob);
  assert.equal(resumed.status, 200);
  assert.equal(resumed.data.room.current.id, current.id);
  assert.deepEqual(resumed.data.room.queue.map(track => track.id), [queued.id]);
  assert.equal(await activityTime(), createdAt + 2 * longIdle);

  await f.db.prepare("UPDATE room SET state_json = json_remove(state_json, '$.fixedRoom') WHERE id = ?").bind(room.id).run();
  f.advance(ROOM_ABSENCE_LIMIT - 1);
  await f.clean();
  assert.equal((await f.request('/api/spaces', bob)).data.room.id, room.id);
  f.advance(1);
  assert.equal((await f.request('/api/spaces', bob, { action: 'join', code: 'Fixed-2026' })).status, 404);
  assert.equal(await f.db.prepare('SELECT id FROM room WHERE id = ?').bind(room.id).first(), null);
});

test('leaving a fixed room updates activity even if its saved timestamp is stale', async t => {
  const f = await fixture(t);
  const alice = await f.login('甲');
  const { room } = (await f.request('/api/spaces', alice, { action: 'create', name: '固定房间', code: 'Fixed-stale' })).data;
  const activity = f.db.prepare('SELECT last_active_at FROM private_rooms WHERE id = ?').bind(room.id);
  const { last_active_at: createdAt } = await activity.first();
  await f.db.prepare("UPDATE room SET state_json = json_set(state_json, '$.fixedRoom', json('true')) WHERE id = ?").bind(room.id).run();
  // An existing fixed room may have active listeners with an expired timestamp from the old server.
  await f.db.prepare('UPDATE private_rooms SET last_active_at = ? WHERE id = ?').bind(createdAt - ROOM_ABSENCE_LIMIT, room.id).run();
  f.advance(1_000);
  assert.equal((await f.request('/api/spaces', alice, { action: 'leave' })).status, 200);
  assert.equal((await activity.first()).last_active_at, createdAt + 1_000);
});

test('private rooms renew only from scoped activity and expire durably after 72 hours', async t => {
  const f = await fixture(t);
  const alice = await f.login('甲');
  const bob = await f.login('乙');
  const create = { action: 'create', name: '缓存房间', code: 'Expire-2026' };
  const { room } = (await f.request('/api/spaces', alice, create)).data;
  f.advance(ROOM_ABSENCE_LIMIT - 80_000);
  const active = await f.request('/api/room' + inRoom(room), alice);
  assert.equal(active.status, 200);
  f.restart();
  f.advance(ROOM_ABSENCE_LIMIT - 1);
  assert.equal((await f.request('/api/spaces', alice)).data.room.id, room.id);
  await f.request('/api/room' + solo, alice);
  f.advance(1);
  assert.equal((await f.request('/api/spaces', alice)).data.room, null);
  assert.equal((await f.request('/api/room' + inRoom(room), alice)).data.error.code, 'space-room-unavailable');
  assert.equal((await f.request('/api/spaces', bob, { action: 'join', code: create.code })).status, 404);
  await f.clean();
  for (const [table, column] of [['room', 'id'], ['private_rooms', 'id'], ['private_room_sessions', 'room_id']]) {
    assert.equal(await f.db.prepare(`SELECT 1 FROM ${table} WHERE ${column} = ?`).bind(room.id).first(), null);
  }
  const replacement = await f.request('/api/spaces', bob, create);
  assert.equal(replacement.status, 201);
  assert.notEqual(replacement.data.room.id, room.id);
});

const queueIds = room => room.queue.map(track => track.id);
const intent = room => ({ currentId: room.current?.id ?? null, playbackVersion: room.playbackVersion });

async function transportFixture(t, count = 5) {
  const tracks = STARTER_TRACKS.slice(0, count);
  const f = await fixture(t, {
    random: () => 0,
    playlist: { platform: 'netease', id: '321', title: '独听顺序验收', tracks, total: tracks.length },
  });
  const alice = await f.login('甲');
  const { playlist } = (await f.request('/api/playlists/import', alice, { url: 'netease:321' })).data;
  const route = '/api/room' + solo;
  const send = (action, body, cookie = alice) => f.request(route, cookie, { ...body, action });
  async function read(cookie = alice) { return (await f.request(route, cookie)).data.room; }
  async function change(action, body, cookie = alice) {
    const result = await send(action, body, cookie);
    assert.equal(result.status, 200, JSON.stringify(result.data));
    return result.data.room;
  }
  return { tracks, f, alice, playlistId: playlist.id, send, read, change };
}

test('solo shuffle preserves explicit Play Next, restores linear order and persists independently', async t => {
  const { tracks: [a, b, c, d, e], f, alice, playlistId, send, change, read } = await transportFixture(t);
  let room = await read();
  assert.deepEqual(room.playbackOrder, { shuffle: false, repeat: 'off', canPrevious: false, canNext: false });
  assert.equal((await send('playback-order', { shuffle: true })).data.error.code, 'missing-playback-intent');
  assert.equal((await send('playback-order', { repeat: 'invalid', ...intent(room) })).data.error.code, 'invalid-playback-order');
  room = await change('play-list', { playlistId, ...intent(room) });
  assert.deepEqual(queueIds(room), [b, c, d, e].map(track => track.id));
  room = await change('play-next', { trackId: e.id, ...intent(room) });
  room = await change('playback-order', { shuffle: true, repeat: 'all', ...intent(room) });
  assert.equal(room.current.id, a.id);
  assert.deepEqual(queueIds(room), [e, c, d, b].map(track => track.id));
  assert.equal((await read()).revision, room.revision);
  f.restart();
  const reopened = await read();
  assert.deepEqual(queueIds(reopened), queueIds(room));
  assert.deepEqual(reopened.playbackOrder, room.playbackOrder);
  assert.equal((await read(await f.login('乙'))).playbackOrder.shuffle, false);

  room = await change('playback-order', { shuffle: false, ...intent(room) });
  assert.deepEqual(queueIds(room), [e, b, c, d].map(track => track.id));
  assert.equal(room.playbackOrder.repeat, 'all');
  room = await change('playback-order', { shuffle: true, ...intent(room) });
  room = await change('play-list', { playlistId, trackId: d.id, ...intent(room) });
  assert.equal(room.current.id, d.id);
  assert.deepEqual(new Set(queueIds(room)), new Set([a, b, c, e].map(track => track.id)));
  room = await change('play-list', { playlistId, ...intent(room) });
  assert.equal(room.current.id, b.id, 'play all begins with the shuffled permutation');
  assert.equal(room.queue.length, 4);

  const { room: shared } = (await f.request('/api/spaces', alice, { action: 'create', name: '模式隔离', code: 'order-isolated' })).data;
  const privateRoute = '/api/room' + inRoom(shared);
  const privateState = (await f.request(privateRoute, alice)).data.room;
  assert.equal(privateState.playbackOrder, undefined);
  assert.equal(privateState.sleepAfterTrack, undefined);
  for (const action of ['playback-order', 'previous', 'sleep-after-track', 'clear-queue']) {
    assert.equal((await f.request(privateRoute, alice, { action, ...intent(privateState) })).data.error.code, 'unknown-action');
  }
});

test('solo Previous restarts after three seconds and otherwise restores the actual preceding track', async t => {
  const { tracks: [a, b, c], f, change, playlistId, send, read } = await transportFixture(t, 3);
  let room = await change('play-list', { playlistId, ...intent(await read()) });
  room = await change('play', intent(room));
  room = await change('next', intent(room));
  assert.equal(room.current.id, b.id);
  f.advance(3_001);
  room = await change('previous', intent(room));
  assert.equal(room.current.id, b.id);
  assert.equal(room.position, 0);
  assert.equal(room.playing, true);
  const stale = intent(room);
  room = await change('previous', intent(room));
  assert.equal(room.current.id, a.id);
  assert.equal(room.position, 0);
  assert.deepEqual(queueIds(room), [b.id, c.id]);
  assert.ok(room.transition);
  assert.equal((await send('previous', stale)).data.error.code, 'stale-playback');
  room = await change('pause', intent(room));
  room = await change('next', intent(room));
  room = await change('previous', intent(room));
  assert.equal(room.current.id, a.id);
  assert.equal(room.playing, false);
  assert.equal(room.transition, null);
});

test('repeat-one applies to natural playback while manual next and repeat-all follow the active sequence', async t => {
  const { tracks: [a, b, c], f, change, playlistId, send, read } = await transportFixture(t, 3);
  let room = await change('play-list', { playlistId, ...intent(await read()) });
  room = await change('playback-order', { repeat: 'one', ...intent(room) });
  room = await change('play', intent(room));
  const beforeRepeat = intent(room);
  f.advance(a.duration * 1_000 + 1);
  room = await read();
  assert.equal(room.current.id, a.id);
  assert.deepEqual(queueIds(room), [b.id, c.id]);
  assert.equal(room.position, 0);
  assert.ok(room.transition);
  assert.equal((await send('ended', beforeRepeat)).data.error.code, 'stale-playback');
  room = await change('ready', intent(room));
  assert.ok(room.startAt);
  f.advance(1_000);
  room = await change('next', intent(room));
  assert.equal(room.current.id, b.id);
  assert.equal(room.playing, true);
  room = await change('next', intent(room));
  assert.equal(room.current.id, c.id);
  assert.equal(room.playbackOrder.canNext, false);
  room = await change('playback-order', { repeat: 'all', ...intent(room) });
  assert.equal(room.playbackOrder.canNext, true);
  f.advance(c.duration * 1_000 + 1);
  room = await read();
  assert.equal(room.current.id, a.id);
  assert.deepEqual(queueIds(room), [b.id, c.id]);
  room = await change('previous', intent(room));
  assert.equal(room.current.id, c.id, 'the last played track remains available across the wrap');
  assert.deepEqual(queueIds(room), [a.id, b.id]);
});

test('clear queue serializes against another device and keeps the playing song and progress', async t => {
  const { tracks: [a, b, c, d], f, change, playlistId, send, read } = await transportFixture(t, 4);
  const other = await f.login('甲');
  let room = await change('play-list', { playlistId, ...intent(await read()) });
  room = await change('playback-order', { repeat: 'all', ...intent(room) });
  room = await change('play', intent(room));
  room = await change('next', intent(room));
  assert.equal(room.current.id, b.id);
  const version = room.playbackVersion;
  const [clear, reorder] = await Promise.all([
    send('clear-queue', { revision: room.revision }),
    send('reorder', { revision: room.revision, trackId: d.id, beforeTrackId: c.id }, other),
  ]);
  assert.deepEqual([clear.status, reorder.status].sort(), [200, 409]);
  assert.equal((clear.status === 409 ? clear : reorder).data.error.code, 'stale-queue');
  room = await read();
  if (room.queue.length) room = await change('clear-queue', { revision: room.revision });
  assert.deepEqual(queueIds(room), []);
  assert.equal(room.playing, true);
  assert.equal(room.playbackVersion, version);
  assert.equal(room.playbackOrder.canNext, false);
  f.advance(12_000);
  room = await read();
  assert.equal(room.position, 0);
  assert.equal(room.current.id, b.id);
  const ended = await change('seek', { position: b.duration, ...intent(room) });
  assert.equal(ended.current.id, b.id);
  room = await read();
  assert.equal(room.current.id, b.id);
  assert.ok(room.transition);
  assert.deepEqual(queueIds(room), [], 'the cleared songs do not return through repeat-all');
  assert.notEqual(room.current.id, a.id);
});

test('end-of-track sleep wins over repeat, protects other devices and clears on room entry', async t => {
  const { tracks: [a, b], f, alice, change, playlistId, send, read } = await transportFixture(t, 2);
  let room = await change('play-list', { playlistId, ...intent(await read()) });
  room = await change('playback-order', { repeat: 'one', ...intent(room) });
  room = await change('play', intent(room));
  room = await change('seek', { ...intent(room), position: a.duration - 1 });
  room = await change('sleep-after-track', { enabled: true, ...intent(room) });
  assert.equal(room.sleepAfterTrack, true);
  assert.equal(room.soloPlayback, undefined);
  assert.equal(JSON.stringify(room).includes('sidHash'), false);
  f.advance(1_000);
  room = await read();
  assert.equal(room.current.id, a.id);
  assert.equal(room.playing, false);
  assert.equal(room.position, a.duration);
  assert.equal(room.sleepAfterTrack, false);
  assert.equal(room.transition, null);
  assert.deepEqual(queueIds(room), [b.id]);

  room = await change('play', intent(room));
  room = await change('sleep-after-track', { enabled: true, ...intent(room) });
  assert.equal(room.sleepAfterTrack, true);
  const other = await f.login('甲');
  assert.equal((await read(other)).sleepAfterTrack, false);
  const blocked = await send('sleep-after-track', { enabled: true, ...intent(await read()) });
  assert.equal(blocked.data.error.code, 'solo-sleep-multiple-listeners');
  f.advance(30_001);
  room = await change('sleep-after-track', { enabled: true, ...intent(await read()) });
  assert.equal(room.sleepAfterTrack, true);
  room = await change('pause', intent(room));
  assert.equal(room.sleepAfterTrack, true);
  await f.request('/api/spaces', alice, { action: 'create', name: '离开独听', code: 'sleep-room' });
  assert.equal((await read()).sleepAfterTrack, false);
});

test('playing a saved playlist in solo starts at the selected song and replaces the pending queue in order', async t => {
  const tracks = STARTER_TRACKS.slice(0, 5);
  const f = await fixture(t, { playlist: { platform: 'netease', id: '321', title: '顺序歌单', tracks, total: tracks.length } });
  const alice = await f.login('甲');
  const bob = await f.login('乙');
  const route = '/api/room' + solo;
  const imported = await f.request('/api/playlists/import', alice, { url: 'netease:321' });
  const playlistId = imported.data.playlist.id;
  assert.equal((await f.request(route, bob, { action: 'play-list', playlistId })).status, 404);
  assert.equal((await f.request(route, alice, { action: 'play-list', playlistId, trackId: 'netease:99999999999' })).data.error.code, 'playlist-track-not-found');
  const initial = (await f.request(route, alice, { action: 'select', trackId: tracks[0].id })).data.room;
  const staged = await f.request(route, alice, { action: 'play-list', playlistId, trackId: tracks[2].id, ...intent(initial) });
  assert.equal(staged.status, 200, JSON.stringify(staged.data));
  assert.equal(staged.data.room.current.id, tracks[2].id);
  assert.equal(staged.data.room.playing, false);
  assert.equal(staged.data.room.position, 0);
  assert.deepEqual(queueIds(staged.data.room), tracks.slice(3).map(track => track.id));
  assert.equal((await f.request(route, alice, { action: 'play-list', playlistId, ...intent(initial) })).data.error.code, 'stale-playback');
  const playing = (await f.request(route, alice, { action: 'play', ...intent(staged.data.room) })).data.room;
  assert.equal(playing.playing, true);
  const next = (await f.request(route, alice, { action: 'next', ...intent(playing) })).data.room;
  assert.equal(next.current.id, tracks[3].id);
  assert.deepEqual(queueIds(next), [tracks[4].id]);
  const saved = (await f.request('/api/playlists', alice)).data.playlists[0];
  assert.deepEqual(saved.tracks.map(track => track.id), tracks.map(track => track.id));
  const privateRoom = (await f.request('/api/spaces', alice, { action: 'create', name: '隔离', code: 'private-list' })).data.room;
  for (const action of [{ action: 'play-list', playlistId }, { action: 'play-next', trackId: tracks[0].id }, { action: 'reorder' }]) {
    assert.equal((await f.request('/api/room' + inRoom(privateRoom), alice, action)).data.error.code, 'unknown-action');
  }
  assert.equal((await f.request('/api/room' + inRoom(privateRoom), alice)).data.room.current, null);
});

test('personal shortcuts play favorites, history and the Bilibili saved collection in stored order', async t => {
  const f = await fixture(t);
  const alice = await f.login('甲');
  const [first, second, third] = STARTER_TRACKS;
  const route = '/api/room' + solo;
  assert.equal((await f.request(route, alice, { action: 'play-list', playlistId: 'favorites' })).data.error.code, 'empty-playlist');
  await f.request('/api/favorites' + solo, alice, { trackId: first.id });
  await f.request('/api/favorites' + solo, alice, { trackId: second.id });
  await f.request('/api/favorites/bilibili' + solo, alice, { url: 'https://www.bilibili.com/video/' + bilibili.sourceId });
  await f.request('/api/history' + solo, alice, { trackId: first.id });
  await f.request('/api/history' + solo, alice, { trackId: third.id });
  for (const [playlistId, selected, expected] of [
    ['favorites', second.id, [second.id, first.id]],
    ['history', undefined, [third.id, first.id]],
    ['bilibili-favorites', undefined, [bilibili.id]],
  ]) {
    const result = await f.request(route, alice, { action: 'play-list', playlistId, trackId: selected });
    assert.equal(result.status, 200, JSON.stringify(result.data));
    assert.deepEqual([result.data.room.current.id, ...queueIds(result.data.room)], expected);
  }
});

test('play next and reorder change only the solo pending queue and serialize stale reorder intents', async t => {
  const f = await fixture(t);
  const alice = await f.login('甲');
  const aliceSecond = await f.login('甲');
  const [first, second, third, fourth] = STARTER_TRACKS;
  const route = '/api/room' + solo;
  const staged = await f.request(route, alice, { action: 'play-next', trackId: first.id });
  assert.equal(staged.data.room.current.id, first.id);
  assert.equal(staged.data.room.playing, false);
  await f.request(route, alice, { action: 'play', ...intent(staged.data.room) });
  f.advance(2_000);
  await f.request(route, alice, { action: 'enqueue', trackId: second.id });
  await f.request(route, alice, { action: 'enqueue', trackId: third.id });
  const front = await f.request(route, alice, { action: 'play-next', trackId: third.id });
  assert.deepEqual(queueIds(front.data.room), [third.id, second.id]);
  assert.equal(front.data.room.updatedAt, staged.data.room.updatedAt);
  assert.ok(front.data.room.playing);
  const noDuplicate = await f.request(route, alice, { action: 'play-next', trackId: third.id });
  assert.equal(noDuplicate.data.room.revision, front.data.room.revision);
  assert.equal((await f.request(route, alice, { action: 'play-next', trackId: first.id })).data.error.code, 'already-current');
  const added = await f.request(route, alice, { action: 'play-next', trackId: fourth.id });
  assert.deepEqual(queueIds(added.data.room), [fourth.id, third.id, second.id]);
  const revision = added.data.room.revision;
  const outcomes = await Promise.all([
    f.request(route, alice, { action: 'reorder', trackId: fourth.id, beforeTrackId: null, revision }),
    f.request(route, aliceSecond, { action: 'reorder', trackId: second.id, beforeTrackId: fourth.id, revision }),
  ]);
  assert.deepEqual(outcomes.map(outcome => outcome.status).sort(), [200, 409]);
  assert.equal(outcomes.find(outcome => outcome.status === 409).data.error.code, 'stale-queue');
  const accepted = outcomes.find(outcome => outcome.status === 200).data.room;
  const reread = (await f.request(route, aliceSecond)).data.room;
  assert.deepEqual(queueIds(reread), queueIds(accepted));
  assert.equal(reread.current.id, first.id);
  assert.equal(reread.playbackVersion, added.data.room.playbackVersion);
  assert.equal(reread.updatedAt, added.data.room.updatedAt);
  const movedToFront = await f.request(route, alice, {
    action: 'reorder', trackId: reread.queue[2].id, beforeTrackId: reread.queue[0].id, revision: reread.revision,
  });
  assert.deepEqual(queueIds(movedToFront.data.room), [reread.queue[2].id, reread.queue[0].id, reread.queue[1].id]);
  assert.equal((await f.request(route, alice, { action: 'reorder', trackId: first.id, beforeTrackId: null, revision: movedToFront.data.room.revision })).data.error.code, 'stale-queue');
});

test('full-size QQ albums preserve all saved songs while the solo pending queue remains bounded', async t => {
  const tracks = Array.from({ length: 2_000 }, (_, i) => ({
    platform: 'qq', sourceId: `Q1431${i}`, title: `第 ${i} 首测试歌曲`, artist: '同频测试', album: '长歌单', duration: 120,
  }));
  const f = await fixture(t, {
    random: () => 0,
    playlist: { platform: 'qq', id: '321', title: '完整长歌单', tracks, total: tracks.length },
  });
  const alice = await f.login('甲');
  const route = '/api/room' + solo;
  const playlist = (await f.request('/api/playlists/import', alice, { url: 'qq:321' })).data.playlist;
  const staged = (await f.request(route, alice, { action: 'play-list', playlistId: playlist.id })).data.room;
  assert.equal(staged.current.id, 'qq:Q14310');
  assert.equal(staged.queue.length, 1_999);
  assert.equal(staged.queue.at(-1).id, 'qq:Q14311999');
  const [first, second] = STARTER_TRACKS;
  const extended = (await f.request(route, alice, { action: 'play-next', trackId: first.id })).data.room;
  assert.equal(extended.queue.length, 2_000);
  assert.equal((await f.request(route, alice, { action: 'play-next', trackId: second.id })).data.error.code, 'queue-full');
  assert.equal((await f.request(route, alice, { action: 'enqueue', trackId: second.id })).data.error.code, 'queue-full');
  const shuffle = await f.request(route, alice, { action: 'playback-order', shuffle: true, ...intent(extended) });
  assert.equal(shuffle.status, 200);
  assert.equal(shuffle.data.room.queue[0].id, first.id);
  assert.notDeepEqual(queueIds(shuffle.data.room), queueIds(extended));
  assert.deepEqual(new Set(queueIds(shuffle.data.room)), new Set(queueIds(extended)));
  const linear = await f.request(route, alice, { action: 'playback-order', shuffle: false, ...intent(shuffle.data.room) });
  assert.equal(linear.status, 200);
  assert.deepEqual(queueIds(linear.data.room), queueIds(extended));
});

test('artist discovery admits normalized tracks to the requesting session only', async t => {
  const artist = 'Stressed Artist';
  const matching = { ...ownTrack, id: 'untrusted-provider-id', artist };
  const unrelated = { ...ownTrack, sourceId: '9002', artist: 'Someone Else' };
  const unsupportedSource = { ...bilibili, artist };
  const calls = [];
  const f = await fixture(t, { searchTracks: async query => {
    calls.push(query);
    return { tracks: [matching, unrelated, unsupportedSource] };
  } });
  const alice = await f.login('甲');
  const bob = await f.login('乙');
  const query = '/api/recommendations?artist=' + encodeURIComponent(artist);
  const route = '/api/room' + solo;
  assert.equal((await f.request(query)).status, 401);
  assert.equal((await f.request(query + '&artist=extra', alice)).status, 400);
  assert.equal((await f.request('/api/recommendations?artist=%0Ahello', alice)).status, 400);
  const selected = { action: 'select', trackId: ownTrack.id };
  assert.equal((await f.request(route, alice, selected)).status, 403);
  const result = await f.request(query, alice);
  assert.equal(result.status, 200, JSON.stringify(result.data));
  assert.deepEqual(result.data.tracks.map(track => track.id), [ownTrack.id]);
  assert.equal((await f.request(route, bob, selected)).status, 403);
  assert.equal((await f.request(route, alice, selected)).data.room.current.id, ownTrack.id);
  assert.deepEqual(calls, [artist]);
});

test('homepage discovery improves authorized fixtures and lets each account hide or restore one recording', async t => {
  const song = (id, artist, title, extra) => ({
    id: `netease:${id}`, sourceId: String(id), platform: 'netease', artist, title, duration: 185, ...extra,
  });
  const lone = song(9301, '青岩', '收藏一');
  const extra = song(9302, '溪歌', '收藏二');
  const recent = song(9303, '远岸', '归途');
  const roomOnly = song(9304, '房间乐队', '一起听');
  const named = song(9310, '青岩', '归途', { vip: true });
  const free = song(9311, '青岩', '归途', { id: 'qq:QAtest0001', sourceId: 'QAtest0001', platform: 'qq', vip: false });
  const namesake = song(9312, '溪歌', '归途');
  const stations = new Map([
    ['青岩', [named, free, ...Array.from({ length: 10 }, (_, i) =>
      song(9400 + i, '青岩', `青岩曲${i}`, i === 1 ? { vip: true } : {}))]],
    ['溪歌', [namesake, ...Array.from({ length: 10 }, (_, i) => song(9500 + i, '溪歌', `溪歌曲${i}`))]],
    ['远岸', [song(9600, '远岸', '远岸曲')]],
    ['房间乐队', [song(9601, '房间乐队', '房间其他曲')]],
    [STARTER_TRACKS[0].artist, Array.from({ length: 8 }, (_, i) => song(9700 + i, STARTER_TRACKS[0].artist, `试听新歌${i}`))],
  ]);
  const f = await fixture(t, {
    usernames: '冷启动,单歌手,混合口味,房间听歌多,缺少授权,授权失效',
    musicAccounts: { cookie: (owner, platform) => owner.username === '授权失效' && platform === 'netease' ? 'expired-fixture' : '' },
    homeDaily: async () => ({ status: 'authorization-required', tracks: [] }),
    searchTracks: async artist => ({ tracks: stations.get(artist) || [] }),
    resolveTrack: async track => ({
      kind: track.vip || track.id === 'netease:9401' ? 'preview' : 'full',
      url: 'https://m10.music.126.net/test.mp3',
      quality: { level: 'standard', format: 'mp3', bitrate: 128000 },
    }),
  });
  const profiles = [
    ['冷启动', [], []],
    ['单歌手', [lone], []],
    ['混合口味', [lone, extra], [recent]],
    ['房间听歌多', [lone, extra], [roomOnly, recent]],
    ['缺少授权', [lone, extra], []],
    ['授权失效', [lone, extra], []],
  ];
  const legacyDiscovery = async (cookie, liked, history) => {
    const knownNames = new Set([...liked, ...history, ...STARTER_TRACKS].map(track => track.title.normalize('NFKC').toLowerCase()));
    const seed = [...history, ...liked, ...STARTER_TRACKS][0].artist;
    const { data } = await f.request('/api/recommendations?artist=' + encodeURIComponent(seed), cookie);
    return data.tracks.filter(track => {
      const name = track.title.normalize('NFKC').toLowerCase();
      if (knownNames.has(name)) return false;
      knownNames.add(name);
      return true;
    }).slice(0, 6);
  };
  async function measure(tracks, history, liked, cookie) {
    const actual = tracks.slice(0, 10);
    const resolved = await Promise.all(actual.map(track => f.request('/api/resolve?space=solo&trackId=' + encodeURIComponent(track.id), cookie)));
    return { returned: actual.length, full: resolved.filter(result => result.data.kind === 'full').length,
      artists: new Set(actual.map(track => track.artist)).size,
      new: actual.filter(track => ![...history, ...liked].some(item => item.id === track.id || sameRecording(item, track))).length,
      recent: actual.filter(track => history.some(item => sameRecording(item, track))).length,
      duplicates: actual.filter((track, index) => actual.slice(0, index).some(item => sameRecording(item, track))).length };
  }
  const memory = new Map();
  const storage = { getItem: key => memory.get(key), setItem: (key, value) => memory.set(key, value) };
  const evidence = {};
  for (const [username, liked, history] of profiles) {
    const cookie = await f.login(username);
    await f.db.prepare('UPDATE user_library SET favorites_json = ?, history_json = ? WHERE username = ?')
      .bind(JSON.stringify(liked), JSON.stringify(history), username).run();
    const startLegacy = performance.now();
    const before = await legacyDiscovery(cookie, liked, history);
    const beforeMs = performance.now() - startLegacy;
    const startCandidate = performance.now();
    const { status, data } = await f.request('/api/recommendations?view=discover', cookie);
    const afterMs = performance.now() - startCandidate;
    assert.equal(status, 200);
    assert.equal(data.view, 'discover');
    assert.equal(data.tracks.some(track => track.artist === roomOnly.artist), false);
    const feedback = discoveryFeedback(storage, username);
    const visible = feedback.visible(data.tracks);
    assert.equal(visible.length, liked.length ? 10 : 6);
    const next = await measure(visible, history, liked, cookie);
    const previous = await measure(before, history, liked, cookie);
    assert.equal(next.duplicates, 0);
    assert.ok(next.full / next.returned >= previous.full / previous.returned, JSON.stringify({ username, previous, next }));
    if (liked.length === 2) {
      assert.equal(visible.some(track => track.id === free.id), true);
      assert.equal(visible.some(track => track.id === named.id), false);
      assert.equal(visible.some(track => track.id === namesake.id), true);
    }
    if (username === '混合口味') {
      feedback.hide(free);
      const reopened = discoveryFeedback(storage, username);
      const hidden = reopened.visible(data.tracks);
      assert.equal(hidden.length, 10);
      assert.equal(hidden.some(track => track.id === free.id), false);
      assert.equal(hidden.some(track => track.id === namesake.id), true);
      assert.equal(reopened.visible([named]).length, 0);
      assert.equal(discoveryFeedback(storage, '另一帐号').visible([free]).length, 1);
      reopened.undo();
      assert.deepEqual(discoveryFeedback(storage, username).visible(data.tracks), visible);
      const selected = await f.request('/api/room' + solo, cookie, { action: 'select', trackId: free.id });
      assert.equal(selected.data.room.current.id, free.id);
      const stranger = await f.login('冷启动');
      assert.equal((await f.request('/api/room' + solo, stranger, { action: 'select', trackId: free.id })).status, 403);
      const room = await f.request('/api/spaces', cookie, { action: 'create', name: '推荐夹具', code: 'fixture-code-5' });
      const queued = await f.request('/api/room' + inRoom(room.data.room), cookie, { action: 'enqueue', trackId: namesake.id });
      assert.equal(queued.data.room.current.id, namesake.id);
    }
    if (username === '缺少授权' || username === '授权失效') {
      const daily = await f.request('/api/home-music?platform=netease&kind=daily', cookie);
      assert.equal(daily.data.status, 'authorization-required');
      assert.equal(daily.data.connected, username === '授权失效');
    }
    evidence[username] = { before: { ...previous, ms: Number(beforeMs.toFixed(1)) }, after: { ...next, ms: Number(afterMs.toFixed(1)) } };
  }
  if (process.env.TONGPIN_DISCOVERY_AUDIT === '1') t.diagnostic(JSON.stringify(evidence));
});

test('parallel private rooms and same-account second devices receive only their own transport mutations', async t => {
  const usernames = Array.from({ length: 16 }, (_, i) => `参与者${i}`);
  const f = await fixture(t, { usernames: usernames.join(',') });
  const ids = STARTER_TRACKS.slice(0, 4).map(track => track.id);
  const owners = await Promise.all(usernames.map(name => f.login(name)));
  const restored = await Promise.all(usernames.map(name => f.login(name)));
  const audit = [];
  const receipts = { onPlaybackChange: change => audit.push(change) };
  const rooms = await Promise.all(owners.slice(0, 8).map(async (cookie, i) => {
    const code = `test-room-${i}`;
    const made = await f.request('/api/spaces', cookie, { action: 'create', name: `隔离房间${i}`, code });
    assert.equal(made.status, 201);
    const joined = await f.request('/api/spaces', owners[8 + i], { action: 'join', code });
    assert.deepEqual(joined.data.room, made.data.room);
    return made.data.room;
  }));
  const operations = rooms.flatMap((room, i) => [
    f.request('/api/room' + inRoom(room), owners[i], { action: 'enqueue', trackId: ids[i % 4] }, receipts),
    f.request('/api/room' + solo, restored[i], { action: 'select', trackId: ids[(i + 1) % 4] }, receipts),
  ]);
  assert.ok((await Promise.all(operations)).every(result => result.status === 200));
  for (const [i, room] of rooms.entries()) {
    const response = await f.request('/api/room' + inRoom(room), owners[8 + i], undefined, { passivePresence: true });
    assert.equal(response.data.room.current.id, ids[i % 4]);
    assert.deepEqual(response.data.room.members.map(member => member.name).sort(), [usernames[i], usernames[8 + i]].sort());
    assert.equal((await f.request('/api/room' + inRoom(rooms[(i + 1) % 8]), owners[i])).status, 409);
    assert.equal((await f.request('/api/room' + solo, restored[i])).data.room.current.id, ids[(i + 1) % 4]);
    assert.ok(audit.some(event => event.kind === 'room' && event.id === room.id && event.username === usernames[i]));
    assert.ok(audit.some(event => event.kind === 'solo' && event.id === `solo:${usernames[i]}` && event.username === usernames[i]));
  }
  assert.equal(audit.length, 16);
});
