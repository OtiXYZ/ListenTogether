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
async function fixture(t, { usernames = '甲,乙,丙,旧端', playlist, searchTracks, loadBilibiliTrack, resolveTrack, homeDaily, homeCharts, similarTracks, musicAccounts, random } = {}) {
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
      ...(homeCharts ? { homeCharts } : {}),
      ...(similarTracks ? { similarTracks } : {}),
      loadBilibiliLink: async () => bilibili,
      loadBilibiliTrack,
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
      method: data === undefined ? 'GET' : 'POST', headers, signal: options.signal,
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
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

const lobbyPath = '/api/spaces?lobby=1';

test('open rooms use distinct IDs, require an explicit join, and survive a restart without a code', async t => {
  const f = await fixture(t);
  const alice = await f.login('甲'), bob = await f.login('乙');
  const create = { action: 'create', name: '晚风' };
  assert.equal((await f.request(lobbyPath)).status, 401);
  assert.deepEqual((await f.request(lobbyPath, bob)).data.rooms, []);
  for (const code of [null, 42, [], 'ab', 'bad code']) {
    assert.equal((await f.request('/api/spaces', alice, { ...create, code })).data.error.code, 'invalid-room-code');
  }
  const first = await f.request('/api/spaces', alice, create);
  assert.equal(first.status, 201);
  const { room } = first.data;
  assert.deepEqual(room, { id: room.id, name: '晚风', requiresCode: false });
  const second = (await f.request('/api/spaces', alice, { ...create, code: '  ' })).data.room;
  assert.notEqual(second.id, room.id);
  assert.equal(second.requiresCode, false);
  const lobby = await f.request(lobbyPath, bob);
  assert.equal(lobby.headers.get('cache-control'), 'no-store');
  assert.deepEqual(lobby.data.rooms, [{ ...second, onlineCount: 1 }, { ...room, onlineCount: 0 }]);
  assert.equal((await f.request('/api/spaces', bob)).data.room, null);
  assert.equal((await f.request('/api/room' + inRoom(room), bob)).status, 409);
  const join = { action: 'join', expectedRoomId: room.id };
  for (const expectedRoomId of [undefined, '', [room.id], 'shared', 'solo:甲']) {
    assert.equal((await f.request('/api/spaces', bob, { ...join, expectedRoomId })).status, 400);
  }
  assert.equal((await f.request('/api/spaces', bob, { ...join, code: 'open:' + room.id })).status, 404);
  assert.equal((await f.request('/api/spaces', bob, join, { origin: 'https://outside.invalid' })).status, 403);
  const verify = { ...join, action: 'verify-invite' };
  assert.equal((await f.request('/api/spaces', bob, verify)).status, 404);
  assert.deepEqual((await f.request('/api/spaces', bob, join)).data.room, room);
  assert.deepEqual((await f.request('/api/spaces', bob, verify)).data.room, room);
  assert.deepEqual((await f.request('/api/spaces', alice, { ...join, code: '' })).data.room, room);
  const path = '/api/room' + inRoom(room);
  assert.equal((await f.request(path, bob, { action: 'rename', name: '清晨' })).status, 200);
  assert.equal((await f.request(path, bob, { action: 'enqueue', trackId: STARTER_TRACKS[0].id })).status, 200);
  f.restart();
  const renamed = { ...room, name: '清晨' };
  assert.deepEqual((await f.request('/api/spaces', alice)).data.room, renamed);
  assert.equal((await f.request(path, alice)).data.room.current.id, STARTER_TRACKS[0].id);
  assert.deepEqual((await f.request(lobbyPath, bob)).data.rooms[0], { ...renamed, onlineCount: 1 });
  await f.request('/api/spaces', alice, { action: 'leave' });
  assert.equal((await f.request(path, alice)).status, 409);
});

test('only explicitly listed coded rooms appear, with code, invite and rate checks intact', async t => {
  const f = await fixture(t);
  const alice = await f.login('甲'), bob = await f.login('乙'), carol = await f.login('丙');
  const legacyCode = '旧的口令', code = '新的口令';
  const hidden = (await f.request('/api/spaces', alice, { action: 'create', name: '旧房间', code: legacyCode })).data.room;
  const listed = (await f.request('/api/spaces', bob, { action: 'create', name: '有锁', code, listed: true })).data.room;
  assert.deepEqual(listed, { id: listed.id, name: '有锁' });
  const renamed = { ...listed, name: '朋友聚会' };
  await f.request('/api/room' + inRoom(listed), bob, { action: 'rename', name: renamed.name });
  f.restart();
  const lobby = await f.request(lobbyPath, carol);
  assert.deepEqual(lobby.data.rooms, [{ ...renamed, requiresCode: true, onlineCount: 0 }]);
  assert.equal((await f.request('/api/room' + inRoom(listed), carol)).status, 409);
  const join = { action: 'join', expectedRoomId: listed.id };
  for (const input of [undefined, '', '   ', legacyCode, '错误口令']) {
    const result = await f.request('/api/spaces', alice, { ...join, code: input });
    assert.equal(result.data.error.code, 'room-code-not-found');
    assert.deepEqual((await f.request('/api/spaces', alice)).data.room, hidden);
  }
  assert.deepEqual((await f.request('/api/spaces', alice, { ...join, code })).data.room, renamed);
  assert.deepEqual((await f.request('/api/spaces', alice, { action: 'join', code: legacyCode })).data.room, hidden);
  assert.equal((await f.request('/api/spaces', carol, { action: 'create', name: '重名', code })).status, 409);
  for (let i = 0; i < 7; i++) {
    assert.equal((await f.request('/api/spaces', carol, { ...join, code: '猜错口令' })).status, 404);
  }
  assert.equal((await f.request('/api/spaces', carol, { ...join, code })).status, 429);
  const open = (await f.request('/api/spaces', carol, { action: 'create', name: '随便听听' })).data.room;
  await f.request('/api/spaces', carol, { action: 'leave' });
  assert.deepEqual((await f.request('/api/spaces', carol, { action: 'join', expectedRoomId: open.id })).data.room, open);
  assert.equal((await f.request('/api/spaces', carol, { ...join, code })).status, 429);
  f.advance(60_000);
  assert.deepEqual((await f.request('/api/spaces', carol, { ...join, code })).data.room, renamed);
});

test('lobby counts active accounts once, excludes revoked sessions and never activates a viewer', async t => {
  const f = await fixture(t);
  const alice = await f.login('甲'), otherDevice = await f.login('甲'), bob = await f.login('乙'), visitor = await f.login('丙');
  const room = (await f.request('/api/spaces', alice, { action: 'create', name: '大家一起听' })).data.room;
  const join = { action: 'join', expectedRoomId: room.id };
  const count = async () => (await f.request(lobbyPath, visitor)).data.rooms[0].onlineCount;
  await f.request('/api/spaces', otherDevice, join);
  assert.equal(await count(), 1);
  await f.request('/api/spaces', bob, join);
  assert.equal(await count(), 2);
  await f.request('/api/room' + solo, alice);
  assert.equal(await count(), 2);
  await f.request('/api/spaces', otherDevice, { action: 'leave' });
  assert.equal(await count(), 1);
  await f.db.prepare('DELETE FROM sessions WHERE username = ?').bind('乙').run();
  assert.equal(await count(), 0);
  await f.request('/api/spaces', alice, join);
  assert.equal(await count(), 1);
  f.advance(30_001);
  assert.equal(await count(), 0);
  assert.equal((await f.request('/api/spaces', visitor)).data.room, null);
});

test('lobby reads do not renew empty rooms or expose expired entries before the cleanup job runs', async t => {
  const f = await fixture(t);
  const alice = await f.login('甲'), bob = await f.login('乙'), visitor = await f.login('丙');
  const open = (await f.request('/api/spaces', alice, { action: 'create', name: '临时房间' })).data.room;
  const locked = (await f.request('/api/spaces', bob, { action: 'create', name: '口令房间', code: '临时口令', listed: true })).data.room;
  const fixed = (await f.request('/api/spaces', visitor, { action: 'create', name: '固定房间' })).data.room;
  await f.db.prepare("UPDATE room SET state_json = json_set(state_json, '$.fixedRoom', 1) WHERE id = ?").bind(fixed.id).run();
  f.advance(1_000);
  await f.request('/api/spaces', alice, { action: 'leave' });
  f.restart();
  const rooms = async () => (await f.request(lobbyPath, visitor)).data.rooms;
  f.advance(ROOM_ABSENCE_LIMIT - 1_001);
  assert.equal((await rooms()).length, 3);
  f.advance(1);
  assert.deepEqual(await rooms(), [{ ...open, onlineCount: 0 }, { ...fixed, onlineCount: 0 }]);
  f.advance(1_000);
  assert.deepEqual(await rooms(), [{ ...fixed, onlineCount: 0 }]);
  assert.equal((await f.db.prepare('SELECT count(*) AS total FROM private_rooms').first()).total, 3);
  await f.clean();
  for (const [table, column] of [['room', 'id'], ['private_rooms', 'id'], ['private_room_sessions', 'room_id']]) {
    assert.equal(await f.db.prepare(`SELECT 1 FROM ${table} WHERE ${column} IN (?, ?)`).bind(open.id, locked.id).first(), null);
  }
  const join = expectedRoomId => f.request('/api/spaces', alice, { action: 'join', expectedRoomId });
  assert.equal((await join(open.id)).status, 404);
  assert.deepEqual((await join(fixed.id)).data.room, fixed);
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

const videoSearch = async () => ({ tracks: [{ ...bilibili, title: '合集', duration: 300 }],
  platforms: [{ platform: 'bilibili', state: 'ok' }] });
const searchVideo = '/api/search?platform=bilibili&q=合集';

test('Bilibili search uses the selected part duration for the whole room and advances at its end', async t => {
  let calls = 0;
  const f = await fixture(t, { searchTracks: videoSearch, loadBilibiliTrack: async source => {
    calls++;
    assert.equal(source, bilibili.sourceId);
    return bilibili;
  } });
  const alice = await f.login('甲');
  const bob = await f.login('乙');
  const { room } = (await f.request('/api/spaces', alice, { action: 'create', name: '分 P 房间', code: 'part-2026' })).data;
  await f.request('/api/spaces', bob, { action: 'join', code: 'part-2026' });
  const route = '/api/room' + inRoom(room);
  const add = { action: 'enqueue', trackId: bilibili.id };
  assert.equal((await f.request(searchVideo, alice)).data.tracks[0].duration, 300);
  assert.equal((await f.request(route, bob, add)).status, 403);
  assert.equal(calls, 0);
  const first = (await f.request(route, alice, add)).data.room.current;
  assert.equal(first.duration, 180);
  assert.equal(first.title, bilibili.title);
  assert.deepEqual((await f.request(route, bob)).data.room.current, first);
  assert.equal((await f.request(route, alice, add)).data.error.code, 'already-queued');
  assert.equal(calls, 1);
  const next = STARTER_TRACKS[0];
  await f.request(route, alice, { action: 'enqueue', trackId: next.id });
  const active = (await f.request(route, alice, { action: 'play' })).data.room;
  f.advance(180_000);
  const ended = await f.request(route, bob, { action: 'ended', ...intent(active) });
  assert.equal(ended.status, 200, JSON.stringify(ended.data));
  assert.equal(ended.data.room.current.id, next.id);
});

test('Bilibili search validates the part before solo playback and reuses a saved part offline', async t => {
  let details = { ...bilibili, sourceId: bilibili.sourceId + '-p2' };
  let calls = 0;
  const f = await fixture(t, { searchTracks: videoSearch, loadBilibiliTrack: async () => { calls++; return details; } });
  const alice = await f.login('甲');
  const route = '/api/room' + solo;
  const send = action => f.request(route, alice, { action, trackId: bilibili.id });
  await f.request(searchVideo, alice);
  assert.equal((await send('select')).status, 502);
  details = { ...bilibili, duration: 0 };
  assert.equal((await send('play-next')).status, 502);
  assert.equal((await f.request(route, alice)).data.room.current, null);
  details = bilibili;
  assert.equal((await send('play-next')).data.room.current.duration, 180);
  const bob = await f.login('乙');
  await f.request(searchVideo, bob);
  await f.request('/api/favorites/bilibili' + solo, bob, { url: 'https://www.bilibili.com/video/' + bilibili.sourceId });
  details = null;
  const saved = await f.request(route, bob, { action: 'select', trackId: bilibili.id });
  assert.equal(saved.data.room.current.duration, 180);
  assert.equal(calls, 3);
});

test('appending a Bilibili part to a room playlist honors cancellation and stores only its verified duration', async t => {
  const controller = new AbortController();
  const f = await fixture(t, { searchTracks: videoSearch, loadBilibiliTrack: async () => {
    controller.abort();
    return bilibili;
  } });
  const alice = await f.login('甲');
  const { room } = (await f.request('/api/spaces', alice, { action: 'create', name: '分 P 房间', code: 'part-2026' })).data;
  const route = '/api/room' + inRoom(room);
  await f.request(searchVideo, alice);
  const create = { action: 'room-playlist-edit', operation: 'create', name: '一起听' };
  const { playlist } = (await f.request(route, alice, create)).data;
  const append = { action: 'room-playlist-edit', operation: 'append', playlistId: playlist.id, trackId: bilibili.id };
  assert.equal((await f.request(route, alice, append, { signal: controller.signal })).status, 499);
  const saved = (await f.request(route, alice, append)).data.playlist;
  assert.equal(saved.version, playlist.version + 1);
  assert.equal(saved.tracks[0].duration, 180);
});

test('pending Bilibili details do not block the room writer or outlive the search grant', { timeout: 4000 }, async t => {
  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  const f = await fixture(t, { searchTracks: videoSearch, loadBilibiliTrack: async () => {
    started.resolve();
    return pending.promise;
  } });
  const alice = await f.login('甲');
  const { room } = (await f.request('/api/spaces', alice, { action: 'create', name: '分 P 房间', code: 'part-2026' })).data;
  const route = '/api/room' + inRoom(room);
  const search = await f.request(searchVideo, alice);
  const result = f.request(route, alice, { action: 'enqueue', trackId: bilibili.id });
  await Promise.race([started.promise, result.then(() => assert.fail('expected a detail lookup'))]);
  assert.equal((await f.request(route, alice, { action: 'rename', name: '继续点歌' })).status, 200);
  f.advance(search.data.searchExpiresAt - search.data.serverTime + 1);
  pending.resolve(bilibili);
  assert.equal((await result).status, 403);
  assert.equal((await f.request(route, alice)).data.room.current, null);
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
    homeCharts: async () => [],
    similarTracks: async seed => stations.get(seed.artist) || [],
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

for (const [mode, fixed] of [['sequential', false], ['random', true]]) {
  test(`room suggestions for a ${fixed ? 'fixed' : 'private'} ${mode} room are scoped, manual and recording-aware`, async t => {
    const artist = '房间歌手';
    const makeTrack = (platform, sourceId, title, extra) => ({
      platform, sourceId, id: `${platform}:${sourceId}`, title, artist, album: '录音室', duration: 180, ...extra,
    });
    const seed = makeTrack('qq', 'Seed', '第一首');
    const pending = makeTrack('qq', 'Queued', '现有待播');
    const candidate = makeTrack('netease', '10012', '晚风');
    const counterpart = makeTrack('qq', 'Breeze', '晚风', { duration: 181 });
    const live = makeTrack('qq', 'Live', '晚风', { album: 'Live' });
    const provider = [makeTrack('netease', '10010', seed.title), makeTrack('netease', '10011', pending.title),
      candidate, counterpart, live, makeTrack('qq', 'New', '白昼')];
    const lookedUp = [];
    const f = await fixture(t, { random: () => 0, searchTracks: async query => {
      lookedUp.push(query);
      return { tracks: provider, platforms: [] };
    }, playlist: { platform: 'qq', id: '321', title: '我的', tracks: [seed, pending, counterpart], total: 3 } });
    const alice = await f.login('甲'), bob = await f.login('乙'), outside = await f.login('丙');
    const { room } = (await f.request('/api/spaces', alice, { action: 'create', name: '建议房间', code: 'SuggestionRoom' })).data;
    if (fixed) await f.db.prepare("UPDATE room SET state_json = json_set(state_json, '$.fixedRoom', json('true')) WHERE id = ?").bind(room.id).run();
    const route = '/api/room' + inRoom(room), url = '/api/room-suggestions' + inRoom(room);
    if (mode === 'random') await f.request(route, alice, { action: 'room-playback-mode', mode });
    await f.request('/api/spaces', bob, { action: 'join', code: 'SuggestionRoom' });
    assert.equal((await f.request(url)).status, 401);
    assert.equal((await f.request(url, outside)).status, 409);
    assert.equal((await f.request('/api/room-suggestions' + solo, outside)).status, 409);
    const empty = await f.request(url, alice);
    assert.deepEqual(empty.data.tracks.map(track => track.reason), Array(3).fill('同频精选'));
    assert.equal((await f.request(route, alice)).data.room.current, null);

    await f.request('/api/playlists/import', alice, { url: 'qq:321' });
    for (const track of [seed, pending]) assert.equal((await f.request(route, alice, { action: 'enqueue', trackId: track.id })).status, 200);
    const before = (await f.request(route, alice)).data.room;
    const { tracks, suggestionId } = (await f.request(url, alice)).data;
    assert.deepEqual(lookedUp, [artist]);
    assert.equal(tracks.length, 3);
    assert.ok(tracks.some(track => track.id === candidate.id && track.reason.includes(artist)));
    assert.ok(tracks.some(track => track.id === live.id));
    assert.ok(tracks.every(track => ![seed.title, pending.title].includes(track.title)));
    assert.equal(tracks.filter(track => sameRecording(track, candidate)).length, 1);
    const after = (await f.request(route, alice)).data.room;
    assert.equal(after.revision, before.revision);
    assert.equal(after.playing, false);
    const request = { action: 'enqueue', suggestionId, trackId: candidate.id };
    assert.equal((await f.request(route, bob, request)).data.error.code, 'room-suggestions-stale');
    assert.equal((await f.request('/api/room' + solo, alice, request)).status, 409);
    await f.request(route, alice); // Restore this session to the room.
    assert.equal((await f.request(route, alice, { ...request, trackId: pending.id })).data.error.code, 'room-suggestions-stale');
    assert.equal((await f.request(route, alice, { action: 'enqueue', trackId: counterpart.id })).status, 200);
    assert.equal((await f.request(route, alice, request)).data.error.code, 'already-queued');
    assert.deepEqual((await f.request(url, alice)).data.tracks, []);
    const other = { ...request, trackId: live.id };
    assert.equal((await f.request(route, alice, other)).data.error.code, 'room-suggestions-stale');
    assert.equal((await f.request(route, alice, { action: 'remove', trackId: counterpart.id })).status, 200);
    const attempts = await Promise.all([f.request(route, alice, request), f.request(route, alice, request)]);
    assert.deepEqual(attempts.map(item => item.status).sort(), [200, 409]);
    const latest = (await f.request(route, bob)).data.room;
    const list = mode === 'random' ? latest.roomPlayback.pool : latest.queue;
    assert.equal(list.filter(track => sameRecording(track, candidate)).length, 1);
    assert.equal(latest.current.id, seed.id);
    assert.equal(latest.playing, false);
    assert.equal((await f.request('/api/spaces', alice, { action: 'leave' })).status, 200);
    assert.equal((await f.request(url, alice)).status, 409);
  });
}

test('fixed room recaps record starts by session, survive restart and enqueue without moving the playing song', async t => {
  const f = await fixture(t);
  const alice = await f.login('甲');
  const bob = await f.login('乙');
  const outsider = await f.login('丙');
  const { room } = (await f.request('/api/spaces', alice, { action: 'create', name: '共听回顾', code: 'recap-room' })).data;
  const path = '/api/room' + inRoom(room);
  const recaps = '/api/room-recaps' + inRoom(room);
  const [a, b] = STARTER_TRACKS;
  const action = async (cookie, body) => {
    const result = await f.request(path, cookie, body);
    assert.equal(result.status, 200, JSON.stringify(result.data));
    return result.data.room;
  };
  const read = async cookie => {
    const result = await f.request(recaps, cookie);
    assert.equal(result.status, 200, JSON.stringify(result.data));
    return result.data.entries;
  };
  assert.equal((await f.request(recaps, alice)).status, 409, 'ordinary rooms do not expose recaps');
  await f.db.prepare("UPDATE room SET state_json = json_set(state_json, '$.fixedRoom', 1, '$.recent', json(?)) WHERE id = ?")
    .bind(JSON.stringify([b]), room.id).run();
  assert.equal((await f.request('/api/spaces', bob, { action: 'join', code: 'recap-room' })).status, 200);
  await action(alice, { action: 'enqueue', trackId: a.id });
  await action(bob, { action: 'enqueue', trackId: b.id });
  assert.deepEqual(await read(alice), [], 'queued songs and legacy recent rows cannot become dated play events');
  const initial = await action(alice, { action: 'play' });
  assert.ok(initial.recapRevision > 0);
  assert.equal(initial.recapMarker, undefined);
  f.advance(1_000);
  await action(alice, { action: 'pause' });
  f.advance(10_000);
  await action(alice, { action: 'play' });
  await action(alice, { action: 'seek', position: a.duration - 1 });
  f.advance(1_500);
  const next = await action(alice);
  assert.equal(next.current.id, b.id);
  assert.equal(next.playing, false);
  assert.equal((await read(bob)).length, 1, 'preparing alone is not a start');
  await Promise.all([alice, bob].map(cookie => action(cookie, { action: 'ready', currentId: b.id, playbackVersion: next.playbackVersion })));
  const [latest, first] = await read(alice);
  assert.deepEqual([first.track.requestedBy, latest.track.requestedBy], ['甲', '乙']);
  assert.deepEqual([first.ordinal, latest.ordinal], [1, 2]);
  assert.equal(first.sessionId, latest.sessionId);
  assert.ok(latest.startedAt > first.startedAt);
  assert.equal((await f.request(recaps, outsider)).status, 409);
  assert.equal((await f.request('/api/room-recaps' + solo, alice)).status, 409);
  const unauthorized = await f.request(recaps, null);
  assert.equal(unauthorized.status, 401);
  f.restart();
  assert.deepEqual(await read(bob), [latest, first]);
  const playing = await action(bob);
  const replay = { action: 'enqueue', trackId: first.track.id, recapSequence: first.sequence };
  const updated = await action(bob, replay);
  assert.equal(updated.current.id, playing.current.id);
  assert.equal(updated.updatedAt, playing.updatedAt);
  assert.equal(updated.playbackVersion, playing.playbackVersion);
  assert.equal(updated.queue[0].requestedBy, '乙');
  assert.equal((await f.request(path, bob, replay)).status, 409);
  assert.equal((await f.request(path, bob, { ...replay, trackId: b.id })).status, 404);
  const more = await f.request(recaps + '&before=' + latest.sequence, alice);
  assert.deepEqual(more.data.entries, [first]);
  await action(bob, { action: 'pause' });
  f.advance(30 * 60 * 1_000);
  await action(bob, { action: 'play' });
  const newSession = (await read(bob))[0];
  assert.equal(newSession.ordinal, 1);
  assert.notEqual(newSession.sessionId, latest.sessionId);
  assert.equal(newSession.track.requestedBy, '乙');
  assert.equal((await f.request('/api/spaces', alice, { action: 'leave' })).status, 200);
  assert.equal((await f.request(recaps, alice)).status, 409);
  assert.equal((await f.request(path, alice, replay)).status, 409);
  const other = (await f.request('/api/spaces', alice, { action: 'create', name: '另一个固定房间', code: 'another-recap' })).data.room;
  await f.db.prepare("UPDATE room SET state_json = json_set(state_json, '$.fixedRoom', json('true')) WHERE id = ?").bind(other.id).run();
  assert.deepEqual((await f.request('/api/room-recaps' + inRoom(other), alice)).data.entries, []);
  assert.equal((await f.request('/api/room' + inRoom(other), alice, replay)).status, 404);
});

test('recap paging includes complete orders across midnight and replays an archived song into a random pool', async t => {
  const f = await fixture(t);
  const alice = await f.login('甲');
  const { room } = (await f.request('/api/spaces', alice, { action: 'create', name: '跨天听', code: 'recap-midnight' })).data;
  const path = '/api/room' + inRoom(room);
  const recaps = '/api/room-recaps' + inRoom(room);
  const first = { ...ownTrack, id: 'netease:98765000', sourceId: '98765000', requestedBy: '旧昵称' };
  await f.db.prepare("UPDATE room SET state_json = json_set(state_json, '$.fixedRoom', json('true'), '$.current', json(?)) WHERE id = ?")
    .bind(JSON.stringify(first), room.id).run();
  f.advance((16 * 60 * 60 - 5) * 1000); // 23:59:55 in Shanghai
  const action = async body => {
    const result = await f.request(path, alice, body);
    assert.equal(result.status, 200, JSON.stringify(result.data));
    return result.data.room;
  };
  await action({ action: 'play' });
  const tracks = STARTER_TRACKS.slice(0, 2);
  for (let index = 0; index < 51; index++) {
    const selected = tracks[index % tracks.length];
    await action({ action: 'enqueue', trackId: selected.id });
    const next = await action({ action: 'vote' });
    f.advance(6000);
    await action({ action: 'ready', currentId: selected.id, playbackVersion: next.playbackVersion });
  }
  const page = (await f.request(recaps, alice)).data;
  assert.equal(page.entries.length, 50);
  assert.deepEqual(page.entries.map(entry => entry.ordinal), Array.from({ length: 50 }, (_, i) => 52 - i));
  const older = (await f.request(recaps + '&before=' + page.before, alice)).data;
  assert.deepEqual(older.entries.map(entry => entry.ordinal), [2, 1]);
  assert.equal(older.before, null);
  const archived = older.entries.at(-1);
  assert.equal(archived.track.id, first.id);
  assert.equal(archived.track.requestedBy, '旧昵称');
  assert.equal(archived.sessionId, page.entries[0].sessionId, 'midnight does not split continuous playback');
  const dayInShanghai = at => new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai' }).format(at);
  assert.notEqual(dayInShanghai(archived.startedAt), dayInShanghai(page.entries[0].startedAt));
  await f.db.prepare("UPDATE room SET state_json = json_remove(state_json, '$.recent') WHERE id = ?").bind(room.id).run();
  const playing = await action({ action: 'room-playback-mode', mode: 'random' });
  const result = await action({ action: 'enqueue', trackId: archived.track.id, recapSequence: archived.sequence });
  assert.equal(result.playbackVersion, playing.playbackVersion);
  assert.equal(result.current.id, playing.current.id);
  assert.equal(result.updatedAt, playing.updatedAt);
  assert.equal(result.roomPlayback.pool.at(-1).requestedBy, '甲');
  assert.equal(result.roomPlayback.pool.at(-1).id, archived.track.id);
});

test('a copied invitation cannot join an unrelated room that later reused its code', async t => {
  const f = await fixture(t);
  const owner = await f.login('甲'), visitor = await f.login('乙'), replacementOwner = await f.login('丙');
  const code = '中文#&+旧口令';
  const create = (cookie, name, code) => f.request('/api/spaces', cookie, { action: 'create', name, code });
  const original = (await create(owner, '早先房间', code)).data.room;
  const present = (await create(visitor, '另一个房间', '保持当前房间')).data.room;
  await f.db.prepare('UPDATE private_rooms SET last_active_at = last_active_at - ? WHERE id = ?').bind(ROOM_ABSENCE_LIMIT + 1, original.id).run();
  const replacement = (await create(replacementOwner, '后来房间', code)).data.room;
  assert.notEqual(original.id, replacement.id);
  const join = expectedRoomId => f.request('/api/spaces', visitor, { action: 'join', code, expectedRoomId });
  const expired = await join(original.id);
  assert.equal(expired.status, 404);
  assert.equal(expired.data.error.code, 'room-code-not-found');
  assert.equal((await f.request('/api/spaces', visitor)).data.room.id, present.id);
  assert.equal((await join(replacement.id)).data.room.id, replacement.id);
});

test('leaving while room suggestion lookups are pending invalidates the response', async t => {
  let notify, finish;
  const started = new Promise(resolve => { notify = resolve; });
  const f = await fixture(t, { searchTracks: () => new Promise(resolve => { finish = resolve; notify(); }) });
  const cookie = await f.login('甲');
  const { room } = (await f.request('/api/spaces', cookie, { action: 'create', code: 'Suggestion-pending', name: '请求中的房间' })).data;
  await f.request('/api/room' + inRoom(room), cookie, { action: 'enqueue', trackId: STARTER_TRACKS[0].id });
  const late = f.request('/api/room-suggestions' + inRoom(room), cookie);
  await started;
  await f.request('/api/spaces', cookie, { action: 'leave' });
  finish({ tracks: [], platforms: [] });
  const response = await late;
  assert.equal(response.status, 409);
  assert.equal(response.data.suggestionId, undefined);
});

test('confirmed solo completions survive playlist changes, process restart and rename, retaining repeated recordings in play order', async t => {
  const { tracks: [a, b, c], f, alice, playlistId, read, change } = await transportFixture(t, 3);
  const secondDevice = await f.login('甲');
  const report = (track, version, cookie = alice, query = solo) => f.request('/api/history' + query, cookie,
    { trackId: track.id, ...(version === undefined ? {} : { playbackVersion: version }) });
  const saved = async (name = '甲') => JSON.parse((await f.db.prepare('SELECT solo_listens_json FROM user_library WHERE username = ?').bind(name).first()).solo_listens_json);
  const play = async track => {
    const staged = await change('play-list', { playlistId, trackId: track.id, ...intent(await read()) });
    return change('play', intent(staged));
  };
  const end = async (track, version, reconcileFirst = false) => {
    f.advance(Math.ceil(track.duration * 1000) + 1000);
    if (reconcileFirst) await read();
    const attempts = await Promise.all([report(track, version), report(track, version, secondDevice)]);
    for (const result of attempts) assert.equal(result.data.soloListenVersion, version, JSON.stringify(result.data));
  };

  let active = await play(a);
  await report(a); // Pre-upgrade clients and native clients may report history before an audio end.
  await report(a, active.playbackVersion);
  assert.deepEqual(await saved(), []);
  const skipped = active.playbackVersion;
  await change('next', intent(active));
  await report(a, skipped);
  assert.deepEqual(await saved(), []);

  const room = (await f.request('/api/spaces', alice, { action: 'create', name: '共听', code: 'PrivateSoloHistory' })).data.room;
  await f.request('/api/room' + inRoom(room), alice, { action: 'enqueue', trackId: c.id });
  await report(c, 10, alice, inRoom(room));
  assert.deepEqual(await saved(), []);
  await f.request('/api/spaces', alice, { action: 'leave' });
  active = await play(a);
  await end(a, active.playbackVersion, true); // SSE has already transitioned to the next track.
  active = await play(b); await end(b, active.playbackVersion);
  active = await play(a); await end(a, active.playbackVersion, true);
  const events = await saved();
  assert.deepEqual(events.map(e => e.track.id), [a.id, b.id, a.id]);
  assert.deepEqual(events.map(e => e.version), [...new Set(events.map(e => e.version))].sort((x, y) => y - x));
  await change('play-list', { playlistId, trackId: c.id, ...intent(await read()) });
  f.restart();
  assert.deepEqual(await saved(), events);
  const renamed = await f.request('/api/profile/name' + solo, alice, { username: '新昵称' });
  assert.equal(renamed.status, 200, JSON.stringify(renamed.data));
  assert.deepEqual(await saved('新昵称'), events);
});

test('a device without the solo output cannot confirm a playback generation for the listening profile', async t => {
  const f = await fixture(t);
  const owner = await f.login('甲'), peer = await f.login('甲');
  const track = STARTER_TRACKS[0];
  const first = solo + '&device=' + 'a'.repeat(32), second = solo + '&device=' + 'b'.repeat(32);
  const start = await f.request('/api/room' + first, owner, { action: 'select', trackId: track.id });
  const active = await f.request('/api/room' + first, owner, { action: 'play', ...intent(start.data.room) });
  f.advance(Math.ceil(track.duration * 1000) + 1000);
  const data = { trackId: track.id, playbackVersion: active.data.room.playbackVersion };
  const wrong = await f.request('/api/history' + second, peer, data);
  assert.equal(wrong.status, 200);
  assert.equal(wrong.data.soloListenVersion, undefined);
  const right = await f.request('/api/history' + first, owner, data);
  assert.equal(right.data.soloListenVersion, data.playbackVersion);
  const report = await f.request('/api/history' + first, owner, data);
  assert.deepEqual(report.data, right.data);
});

test('solo listen history caps at fifty distinct playback generations and a retry does not write to SQLite', async t => {
  const { tracks: [track], f, alice, read, change } = await transportFixture(t, 1);
  const stored = async () => JSON.parse((await f.db.prepare('SELECT solo_listens_json FROM user_library WHERE username = ?').bind('甲').first()).solo_listens_json);
  let current = await change('select', { trackId: track.id });
  current = await change('playback-order', { repeat: 'one', ...intent(current) });
  current = await change('play', intent(current));
  const versions = [];
  const send = version => f.request('/api/history' + solo, alice, { trackId: track.id, playbackVersion: version });
  for (let i = 0; i < 52; i++) {
    versions.unshift(current.playbackVersion);
    f.advance(Math.ceil(track.duration * 1000) + 1000);
    assert.equal((await send(current.playbackVersion)).data.soloListenVersion, current.playbackVersion);
    if (i < 51) { current = await read(); current = await change('ready', intent(current)); }
  }
  assert.deepEqual((await stored()).map(entry => entry.version), versions.slice(0, 50));
  const changes = async () => (await f.db.prepare('SELECT total_changes() AS total').first()).total;
  const before = await changes();
  assert.equal((await send(current.playbackVersion)).data.soloListenVersion, current.playbackVersion);
  assert.equal(await changes(), before);
});

test('homepage candidates use a verified solo listen after restart and never use a room listen followed by a solo skip', async t => {
  const [a, b] = STARTER_TRACKS;
  const queries = [];
  const f = await fixture(t, { homeCharts: async () => [], searchTracks: async () => ({ tracks: [] }),
    similarTracks: async track => { queries.push(track.id); return [ownTrack]; } });
  const who = await f.login('甲');
  const privateRoom = (await f.request('/api/spaces', who, { action: 'create', name: '已听过', code: 'Room-history-only' })).data.room;
  await f.request('/api/room' + inRoom(privateRoom), who, { action: 'enqueue', trackId: a.id });
  assert.equal((await f.request('/api/history' + inRoom(privateRoom), who, { trackId: a.id })).status, 200);
  await f.request('/api/spaces', who, { action: 'leave' });
  const transport = async (action, data) => {
    const response = await f.request('/api/room' + solo, who, { action, ...data });
    assert.equal(response.status, 200, JSON.stringify(response.data));
    return response.data.room;
  };
  let active = await transport('select', { trackId: a.id });
  active = await transport('enqueue', { trackId: b.id });
  active = await transport('play', intent(active));
  f.advance(1000);
  active = await transport('next', intent(active));
  assert.equal(active.current.id, b.id);
  if (active.transition) active = await transport('ready', intent(active));
  assert.equal((await f.request('/api/recommendations?view=discover', who)).status, 200);
  assert.deepEqual(queries, []);
  f.advance(Math.ceil(b.duration*1000) + 1000);
  const record = await f.request('/api/history' + solo, who, { trackId: b.id, playbackVersion: active.playbackVersion });
  assert.equal(record.data.soloListenVersion, active.playbackVersion);
  active = (await f.request('/api/room' + solo, who)).data.room;
  await transport('play-list', { playlistId: 'history', trackId: a.id, ...intent(active) });
  f.restart();
  const home = await f.request('/api/recommendations?view=discover', who);
  assert.equal(home.status, 200, JSON.stringify(home.data));
  assert.deepEqual(queries, [b.id]);
  assert.ok(home.data.tracks.some(track => track.id === ownTrack.id && track.reasonDetail === b.title));
});

test('verifying room invites after reopening preserves membership, playback and storage', async t => {
  const f = await fixture(t);
  const owner = await f.login('甲'), other = await f.login('乙');
  const code = '当前#&+房间', otherCode = '另一#&+房间';
  const create = async (cookie, name, code) => (await f.request('/api/spaces', cookie, { action: 'create', name, code })).data.room;
  const room = await create(owner, '在播房间', code);
  const second = await create(other, '另一个房间', otherCode);
  const route = '/api/room' + inRoom(room);
  const staged = (await f.request(route, owner, { action: 'enqueue', trackId: STARTER_TRACKS[0].id })).data.room;
  const playing = (await f.request(route, owner, { action: 'play', ...intent(staged) })).data.room;
  assert.ok(playing.playing);
  const verify = (cookie, id, input) => f.request('/api/spaces', cookie, { action: 'verify-invite', expectedRoomId: id, code: input });
  const writes = () => f.db.prepare('SELECT total_changes() AS writes').first();
  const before = await writes();
  for (const [cookie, id, input] of [[owner, room.id, otherCode], [owner, second.id, otherCode], [other, room.id, code]]) {
    const result = await verify(cookie, id, input);
    assert.equal(result.status, 404);
    assert.equal(result.data.error.code, 'room-invite-mismatch');
  }
  assert.equal((await verify(null, room.id, code)).status, 401);
  assert.deepEqual((await verify(owner, room.id, code)).data.room, room);
  assert.deepEqual(await writes(), before);
  assert.deepEqual((await f.request('/api/spaces', owner)).data.room, room);
  const active = (await f.request(route, owner)).data.room;
  assert.ok(active.playing);
  assert.deepEqual(intent(active), intent(playing));
  assert.equal(active.updatedAt, playing.updatedAt);
  assert.equal((await f.request('/api/spaces', owner, { action: 'join', code: otherCode })).status, 200);
  assert.equal((await verify(owner, room.id, code)).status, 404);
  assert.deepEqual((await f.request('/api/spaces', owner)).data.room, second);
});

test('only a ready, current solo output can opt into the shorter start lead', async t => {
  for (const kind of ['local', 'legacy', 'no-device', 'invalid', 'expired']) await t.test(kind, async t => {
    const f = await fixture(t);
    const owner = await f.login('甲');
    const [first, second] = STARTER_TRACKS;
    const path = '/api/room' + solo + (kind === 'no-device' ? '' : '&device=' + 'a'.repeat(32));
    const send = body => f.request(path, owner, body);
    const start = await send({ action: 'select', trackId: first.id });
    await send({ action: 'enqueue', trackId: second.id });
    const active = await send({ action: 'play', ...intent(start.data.room) });
    f.advance(first.duration * 1000 + 1);
    const waiting = (await send()).data.room;
    assert.equal(waiting.current.id, second.id);
    assert.ok(waiting.transition);
    const action = { action: 'ready', ...intent(waiting), ...(kind === 'legacy' ? {} : { fastSolo: kind === 'invalid' ? 'true' : true }) };
    if (kind === 'local') {
      const stale = await send({ ...action, ...intent(active.data.room) });
      assert.equal(stale.data.room.transition.ready, 0);
      const other = await f.request('/api/room' + solo + '&device=' + 'b'.repeat(32), owner, action);
      assert.equal(other.status, 409);
      assert.equal(other.data.error.code, 'solo-output-remote');
    }
    if (kind === 'expired') f.advance(8001);
    const scheduled = (await send(kind === 'expired' ? undefined : action)).data;
    assert.equal(scheduled.room.startAt - scheduled.serverTime, kind === 'local' ? 200 : 750);
    f.advance(50);
    const again = await send(action);
    assert.equal(again.data.room.startAt, scheduled.room.startAt);
    assert.equal(again.data.room.playbackVersion, waiting.playbackVersion);
    const paused = await send({ action: 'pause', ...intent(scheduled.room) });
    assert.equal(paused.data.room.startAt, null);
    f.advance(1000);
    assert.equal((await send()).data.room.playing, false);
  });
});

test('only an opted-in active solo decoder can finish its tail before a read advances the queue', async t => {
  for (const mode of ['ended', 'deadline', 'second-device', 'seek-to-end', 'invalid', 'transfer']) await t.test(mode, async t => {
    const f = await fixture(t);
    const owner = await f.login('甲');
    const [first, second] = STARTER_TRACKS;
    const endpoint = '/api/room' + solo + '&device=';
    const send = body => f.request(endpoint + 'a'.repeat(32), owner, body);
    const other = body => f.request(endpoint + 'b'.repeat(32), owner, body);
    const staged = (await send({ action: 'select', trackId: first.id })).data.room;
    await send({ action: 'enqueue', trackId: second.id });
    const active = (await send({ action: 'play', ...intent(staged), decoderEnd: mode === 'invalid' ? 'true' : true })).data.room;
    if (mode === 'seek-to-end') {
      await send({ action: 'seek', ...intent(active), position: first.duration, decoderEnd: true });
    } else {
      if (mode === 'transfer') {
        // A takeover by an older client must not inherit the first device's option.
        const moved = await other({ action: 'takeover', ...intent(active) });
        assert.equal(moved.status, 200);
        f.advance(moved.data.room.startAt - moved.data.serverTime);
      }
      f.advance(first.duration * 1000 + 1);
    }
    let snapshot = (await (mode === 'second-device' ? other() : send())).data.room;
    assert.ok(!Object.hasOwn(snapshot, 'soloDevice'));
    if (['ended', 'deadline', 'second-device'].includes(mode)) {
      assert.equal(snapshot.current.id, first.id);
      assert.equal(snapshot.playbackVersion, active.playbackVersion);
      assert.equal(snapshot.playing, true);
      f.advance(1600);
      assert.equal((await send()).data.room.current.id, first.id);
      if (mode === 'ended') {
        snapshot = (await send({ action: 'ended', ...intent(active), decoderEnd: true })).data.room;
      } else {
        f.advance(200);
        snapshot = (await send()).data.room;
      }
    }
    assert.equal(snapshot.current.id, second.id);
    assert.equal(snapshot.playbackVersion, active.playbackVersion + (mode === 'seek-to-end' || mode === 'transfer' ? 2 : 1));
    assert.ok(snapshot.transition);
    const fresh = (await f.request('/api/bootstrap' + solo, owner)).data;
    assert.deepEqual(fresh.history, [], 'clock and end notifications alone cannot count a listen');
  });
});

test('A-B return at decoder end can seek only on the live solo intent inside its tail', async t => {
  for (const mode of ['loop', 'expired', 'stale', 'other-device']) await t.test(mode, async t => {
    const { f, owner, active, scope, second, send } = await roundedSoloEnd(t);
    const seek = { action: 'seek', ...intent(active), decoderEnd: true, position: 1 };
    f.advance(active.current.duration * 1000 + (mode === 'expired' ? 1801 : 120));
    if (mode === 'stale') seek.playbackVersion--;
    const result = mode === 'other-device'
      ? await f.request('/api/room' + scope.replace('a'.repeat(32), 'b'.repeat(32)), owner, seek)
      : await send(seek);
    if (mode === 'loop') {
      assert.equal(result.status, 200);
      const { room } = result.data;
      assert.equal(room.current.id, active.current.id);
      assert.equal(room.playbackVersion, active.playbackVersion + 1);
      assert.equal(room.position, 1);
      assert.deepEqual(room.queue, active.queue);
      assert.equal(room.playing, true);
      assert.equal((await send({ action: 'ended', ...intent(active), decoderEnd: true })).status, 409);
      f.advance((room.current.duration - 1) * 1000 + 1);
      const finished = await send({ action: 'ended', ...intent(room), decoderEnd: true });
      assert.equal(finished.data.room.current.id, second.id);
    } else {
      assert.equal(result.status, 409);
    }
    assert.deepEqual((await f.request('/api/bootstrap' + solo, owner)).data.history, []);
  });
});

async function roundedSoloEnd(t, duration = 5540) {
  const first = { ...ownTrack, duration: 6 };
  const second = STARTER_TRACKS[0];
  const f = await fixture(t, { playlist: { platform: 'netease', id: '321', title: '取整', tracks: [first, second], total: 2 } });
  const owner = await f.login('甲');
  await f.request('/api/playlists/import', owner, { url: 'netease:321' });
  const scope = solo + '&device=' + 'a'.repeat(32);
  const send = data => f.request('/api/room' + scope, owner, data);
  const staged = (await send({ action: 'select', trackId: first.id })).data.room;
  await send({ action: 'enqueue', trackId: second.id });
  const active = (await send({ action: 'play', ...intent(staged), decoderEnd: true })).data.room;
  const decodedDurationMs = duration ?? undefined;
  const event = { action: 'ended', ...intent(active), decoderEnd: true, decodedDurationMs };
  const history = { trackId: first.id, playbackVersion: active.playbackVersion, decodedDurationMs };
  const record = () => f.request('/api/history' + scope, owner, history);
  return { f, owner, second, scope, send, active, event, record };
}

test('crossfade credits only a bounded, matching solo opening at a natural end', async t => {
  for (const variant of ['valid', 'wrong-id', 'oversized', 'fractional', 'wrong-version']) await t.test(variant, async t => {
    const { f, send, event, second, record } = await roundedSoloEnd(t);
    const overlap = { trackId: second.id, positionMs: 1250 };
    if (variant === 'wrong-id') overlap.trackId = event.currentId;
    if (variant === 'oversized') overlap.positionMs = 1501;
    if (variant === 'fractional') overlap.positionMs = 999.5;
    if (variant === 'wrong-version') event.playbackVersion--;
    f.advance(5539);
    assert.equal((await send({ ...event, overlap })).status, 409);
    f.advance(1);
    const result = await send({ ...event, overlap });
    if (variant === 'wrong-version') return assert.equal(result.status, 409);
    assert.equal(result.status, 200);
    const { room } = result.data;
    assert.equal(room.current.id, second.id);
    assert.equal(room.playing, variant === 'valid');
    assert.equal(room.position, variant === 'valid' ? 1.25 : 0);
    assert.equal(Boolean(room.transition), variant !== 'valid');
    assert.equal((await send({ ...event, overlap })).status, 409);
    assert.equal((await record()).status, 200);
  });
});

test('only the current solo output may finish within the exact rounded catalogue second', async t => {
  const { f, owner, second, send, active, event, record } = await roundedSoloEnd(t);
  f.advance(5539);
  assert.equal((await send(event)).status, 409);
  assert.equal((await record()).data.soloListenVersion, undefined);
  f.advance(1);
  const other = '/api/room' + solo + '&device=' + 'b'.repeat(32);
  assert.equal((await f.request(other, owner, event)).status, 409);
  for (const decodedDurationMs of [undefined, -1, 5499, 5540.1, '5540', 5541, 6000]) {
    assert.equal((await send({ ...event, decodedDurationMs })).status, 409);
  }
  assert.equal((await send({ ...event, decoderEnd: false })).status, 409);
  assert.equal((await record()).data.soloListenVersion, active.playbackVersion);
  const result = await send(event);
  assert.equal(result.status, 200);
  assert.equal(result.data.room.current.id, second.id);
  assert.equal(result.data.room.playbackVersion, active.playbackVersion + 1);
  assert.equal((await send(event)).status, 409);
  assert.equal((await record()).data.soloListenVersion, active.playbackVersion);
});

test('a short solo listen is confirmed whichever end request completes first', async t => {
  const cases = [
    { name: 'rounded', duration: 5540, lead: 6 },
    { name: 'exact', duration: null, lead: 232 },
    { name: 'rounded to the same millisecond', duration: 6000, lead: 147 },
    { name: 'too late for a gradual correction', duration: null, lead: 413 },
    { name: 'rounded with a moving clock', duration: 5540, lead: 274 },
  ];
  for (const { name, duration, lead } of cases) for (const order of ['history', 'ended']) {
    await t.test(name + ' / ' + order, { timeout: 5000 }, async t => {
      const { f, second, scope, owner, send, active, event, record } = await roundedSoloEnd(t, duration);
      const finish = () => send(event);
      f.advance((duration ?? 6000) - lead);
      const timers = [Promise.withResolvers(), Promise.withResolvers()];
      let count = 0;
      t.mock.method(globalThis, 'setTimeout', (resume, ms) => timers[count++].resolve({ resume, ms }));
      const pending = {};
      for (const [key, submit] of [['history', record], ['ended', finish]]) {
        const timer = timers[count];
        const job = submit();
        const { resume, ms } = await Promise.race([timer.promise, job]);
        assert.ok(ms >= lead && ms <= lead + 2);
        pending[key] = { resume, job };
      }
      assert.equal((await f.request('/api/bootstrap' + scope, owner)).data.history.length, 0);
      f.advance(lead + 2);
      for (const key of order === 'history' ? ['history', 'ended'] : ['ended', 'history']) {
        pending[key].resume();
        const result = await pending[key].job;
        assert.equal(result.status, 200);
        if (key === 'history') assert.equal(result.data.soloListenVersion, active.playbackVersion);
        else assert.equal(result.data.room.current.id, second.id);
      }
      assert.equal((await record()).data.soloListenVersion, active.playbackVersion);
      assert.equal((await f.request('/api/bootstrap' + scope, owner)).data.history.length, 1);
      assert.equal(count, 2);
    });
  }
});

test('two simultaneous solo decoder ends only advance one generation', { timeout: 5000 }, async t => {
  const { f, second, send, active, event } = await roundedSoloEnd(t);
  f.advance(5534);
  const ready = Promise.withResolvers();
  const timers = [];
  t.mock.method(globalThis, 'setTimeout', resume => {
    timers.push(resume);
    if (timers.length === 2) ready.resolve();
  });
  const pair = [send(event), send(event)];
  await Promise.race([ready.promise, ...pair]);
  assert.equal(timers.length, 2);
  f.advance(8);
  timers.forEach(resume => resume());
  const results = await Promise.all(pair);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  const after = (await send()).data.room;
  assert.equal(after.current.id, second.id);
  assert.equal(after.playbackVersion, active.playbackVersion + 1);
  assert.ok(after.transition);
});

test('a solo decoder a few milliseconds ahead waits outside the writer and honors newer actions', async t => {
  for (const mode of ['ordinary', 'limit', 'rounded', 'frozen-clock', 'pause', 'seek', 'next', 'takeover', 'sleep', 'leave', 'logout', 'abort']) {
    await t.test(mode, { timeout: 5000 }, async t => {
      const f = await fixture(t);
      const owner = await f.login('甲');
      const first = STARTER_TRACKS.find(track => Number.isInteger(track.duration));
      const second = STARTER_TRACKS.find(track => track.id !== first.id);
      const route = '/api/room' + solo + '&device=';
      const send = (body, device = 'a') => f.request(route + device.repeat(32), owner, body);
      const staged = (await send({ action: 'select', trackId: first.id })).data.room;
      await send({ action: 'enqueue', trackId: second.id });
      const active = (await send({ action: 'play', ...intent(staged), decoderEnd: true })).data.room;
      const event = { action: 'ended', ...intent(active), decoderEnd: true };
      const duration = first.duration * 1000;
      if (mode === 'rounded') event.decodedDurationMs = duration - 460;
      const lead = mode === 'limit' ? 550 : 6;
      f.advance((event.decodedDurationMs ?? duration) - lead);
      const timer = Promise.withResolvers();
      const schedule = t.mock.method(globalThis, 'setTimeout', (resume, ms) => timer.resolve({ resume, ms }));
      const controller = new AbortController();
      const pending = f.request(route + 'a'.repeat(32), owner, event, { signal: controller.signal });
      const { resume, ms } = await Promise.race([timer.promise, pending]);
      assert.ok(ms >= lead && ms <= lead + 2, 'one bounded wait for the real server deadline');
      // An independent read and any newer write must complete while this end is parked.
      const before = (await send()).data.room;
      assert.deepEqual(intent(before), intent(active));
      assert.equal(before.playing, true);
      if (['pause', 'seek', 'next', 'takeover', 'sleep'].includes(mode)) {
        const action = mode === 'sleep' ? { action: 'sleep-after-track', enabled: true }
          : mode === 'seek' ? { action: mode, position: 2 } : { action: mode };
        const update = await send({ ...action, ...intent(active), decoderEnd: true }, mode === 'takeover' ? 'b' : 'a');
        assert.equal(update.status, 200);
      } else if (mode === 'leave') {
        assert.equal((await f.request('/api/spaces', owner, { action: 'create', name: '离开独听', code: 'EdgeSolo' })).status, 201);
      } else if (mode === 'abort') {
        controller.abort();
      } else if (mode === 'logout') {
        assert.equal((await f.request('/api/logout', owner, {})).status, 200);
      }
      if (mode !== 'frozen-clock') f.advance(ms);
      resume();
      const result = await pending;
      assert.equal(schedule.mock.callCount(), 1);
      if (mode === 'logout') return assert.equal(result.status, 401);
      if (mode === 'leave') return assert.equal(result.data.error.code, 'space-active-elsewhere');
      const after = (await send()).data.room;
      if (mode === 'frozen-clock' || mode === 'abort') {
        assert.equal(result.data.error.code, mode === 'abort' ? 'request-cancelled' : 'not-ended');
        assert.deepEqual(intent(after), intent(active));
      } else if (['pause', 'seek', 'next', 'takeover'].includes(mode)) {
        assert.equal(result.status, 409);
        assert.equal(after.playbackVersion, active.playbackVersion + 1);
        assert.equal(after.current.id, mode === 'next' ? second.id : first.id);
        if (mode === 'pause') assert.equal(after.playing, false);
        if (mode === 'seek') assert.ok(after.position >= 2 && after.position < 3);
      } else {
        assert.equal(result.status, 200);
        assert.equal(after.playbackVersion, active.playbackVersion + 1);
        assert.equal(after.current.id, mode === 'sleep' ? first.id : second.id);
        assert.equal(after.playing, false);
        assert.equal(Boolean(after.transition), mode !== 'sleep');
        assert.equal((await send(event)).status, 409);
        assert.deepEqual(intent((await send()).data.room), intent(after));
        if (mode !== 'sleep') {
          const ready = await send({ action: 'ready', ...intent(after), fastSolo: true });
          assert.equal(ready.data.room.playing, true);
          assert.equal(ready.data.room.current.id, second.id);
        }
      }
    });
  }
});

test('long leads, incomplete intents and other devices cannot park a solo end', async t => {
  const f = await fixture(t);
  const owner = await f.login('甲');
  const first = STARTER_TRACKS.find(track => Number.isInteger(track.duration));
  const route = '/api/room' + solo + '&device=';
  const send = (body, device = 'a') => f.request(route + device.repeat(32), owner, body);
  const staged = (await send({ action: 'select', trackId: first.id })).data.room;
  const active = (await send({ action: 'play', ...intent(staged), decoderEnd: true })).data.room;
  const end = { action: 'ended', ...intent(active), decoderEnd: true };
  const timer = t.mock.method(globalThis, 'setTimeout', resume => resume());
  f.advance(first.duration * 1000 - 551);
  assert.equal((await send(end)).data.error.code, 'not-ended');
  f.advance(550);
  for (const change of [
    { currentId: undefined }, { playbackVersion: undefined, revision: active.revision },
    { decoderEnd: 'true' }, { decoderEnd: false }, { decodedDurationMs: 1 }, { decodedDurationMs: '123' },
  ]) assert.equal((await send({ ...end, ...change })).status, 409);
  assert.equal((await send(end, 'b')).status, 409);
  assert.equal(timer.mock.callCount(), 0);
  assert.deepEqual(intent((await send()).data.room), intent(active));
  const legacy = (await send({ action: 'seek', ...intent(active), position: first.duration - .006 })).data.room;
  assert.equal((await send({ ...end, ...intent(legacy) })).data.error.code, 'not-ended');
  assert.equal(timer.mock.callCount(), 0);
});

test('a single decoder cannot advance a shared room before its catalogue time', async t => {
  const f = await fixture(t);
  const owner = await f.login('甲');
  const { room } = (await f.request('/api/spaces', owner, { action: 'create', name: '时钟', code: 'ClockRoom' })).data;
  const route = '/api/room' + inRoom(room) + '&device=' + 'a'.repeat(32);
  const send = data => f.request(route, owner, data);
  const first = STARTER_TRACKS.find(track => Number.isInteger(track.duration));
  await send({ action: 'enqueue', trackId: first.id });
  await send({ action: 'enqueue', trackId: STARTER_TRACKS[0].id });
  const active = (await send({ action: 'play', decoderEnd: true })).data.room;
  f.advance(first.duration * 1000 - 460);
  const end = { action: 'ended', ...intent(active), decoderEnd: true, decodedDurationMs: first.duration * 1000 - 460 };
  assert.equal((await send(end)).data.error.code, 'not-ended');
  assert.equal((await send()).data.room.current.id, first.id);
  f.advance(454);
  const timer = t.mock.method(globalThis, 'setTimeout', resume => resume());
  assert.equal((await send({ ...end, decodedDurationMs: undefined })).data.error.code, 'not-ended');
  assert.equal(timer.mock.callCount(), 0);
  f.advance(6);
  assert.equal((await send(end)).data.room.current.id, STARTER_TRACKS[0].id);
});

test('a late solo history report needs a recent end acknowledged by the same device', async t => {
  for (const mode of ['same', 'observer', 'takeover', 'expired', 'skip']) await t.test(mode, async t => {
    const f = await fixture(t);
    const owner = await f.login('甲');
    const [first, second] = STARTER_TRACKS;
    const a = solo + '&device=' + 'a'.repeat(32), b = solo + '&device=' + 'b'.repeat(32);
    const act = async (data, scope = a) => {
      const result = await f.request('/api/room' + scope, owner, { ...data, decoderEnd: true });
      assert.equal(result.status, 200, JSON.stringify(result.data));
      return result.data.room;
    };
    const staged = await act({ action: 'select', trackId: first.id });
    await act({ action: 'enqueue', trackId: second.id });
    const active = await act({ action: 'play', ...intent(staged) });
    if (mode !== 'skip') f.advance(first.duration * 1000 + 5);
    let room = await act({ action: mode === 'skip' ? 'next' : 'ended', ...intent(active) });
    if (room.transition) {
      room = await act({ action: 'ready', ...intent(room) });
      f.advance(900);
    }
    room = await act({ action: 'seek', ...intent(room), position: second.duration - 2 });
    f.advance(2100);
    room = await act({ action: 'ended', ...intent(room) });
    assert.ok(!Object.hasOwn(room, 'decoderEnds'));
    if (mode === 'takeover') await act({ action: 'takeover', ...intent(room) }, b);
    if (mode === 'expired') f.advance(10001);
    const report = () => f.request('/api/history' + (mode === 'observer' ? b : a), owner,
      { trackId: first.id, playbackVersion: active.playbackVersion });
    const answer = await report();
    assert.equal(answer.status, 200);
    assert.equal(answer.data.soloListenVersion, mode === 'same' ? active.playbackVersion : undefined);
    await report();
    const saved = await f.db.prepare('SELECT solo_listens_json FROM user_library WHERE username = ?').bind('甲').first();
    assert.equal(JSON.parse(saved.solo_listens_json || '[]').length, mode === 'same' ? 1 : 0);
  });
});
