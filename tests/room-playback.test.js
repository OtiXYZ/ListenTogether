import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHandler } from '../server/api.js';
import { LocalDatabase } from '../server/local-db.js';
import { MemoryPresence } from '../server/memory-presence.js';
import { prepareRoomDraw } from '../server/room-playback.js';

const origin = 'http://localhost:4180';
const tracks = Array.from({ length: 103 }, (_, index) => ({
  id: `netease:${9100 + index}`, platform: 'netease', sourceId: String(9100 + index),
  title: `池中歌曲 ${index + 1}`, artist: '测试', duration: 10, cover: '',
}));
const ids = rows => rows.map(track => track.id);
const intent = room => ({ currentId: room.current?.id ?? null, playbackVersion: room.playbackVersion });

async function fixture(t, { random = () => 0, availableTracks = tracks, readMusicPage, searchTracks } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'tongpin-room-pool-'));
  const dbPath = join(directory, 'room.sqlite');
  let time = Date.UTC(2026, 10, 23, 0, 0, 0);
  let env, handle;
  function start() {
    env = { DB: new LocalDatabase({ dbPath }), PRESENCE: new MemoryPresence(), ALLOWED_USERNAMES: '甲,乙,丙' };
    handle = createHandler({ now: () => time, random,
      ...(readMusicPage ? { readMusicPage, searchTracks: async () => ({ tracks: [] }) } : {}),
      ...(searchTracks ? { searchTracks } : {}),
      importPlaylist: async () => ({ platform: 'netease', id: '123', title: '测试池歌单', tracks: availableTracks, total: availableTracks.length }),
      resolveTrack: async () => ({ url: 'https://m10.music.126.net/test.mp3', kind: 'full' }),
      fetchLyrics: async () => ({ lrc: '[00:01]测试歌词' }),
    });
  }
  start();
  t.after(async () => { env.DB.close(); await rm(directory, { recursive: true, force: true }); });
  async function request(path, cookie, data, headers = {}) {
    const response = await handle(new Request(origin + path, { method: data === undefined ? 'GET' : 'POST',
      headers: { ...(cookie ? { Cookie: cookie } : {}), ...(data === undefined ? {} : { Origin: origin, 'Content-Type': 'application/json' }), ...headers },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    }), env);
    return { status: response.status, headers: response.headers, data: await response.json() };
  }
  async function login(username = '甲') {
    const response = await request('/api/login?space=solo', null, { username });
    assert.equal(response.status, 200, JSON.stringify(response.data));
    return response.headers.get('set-cookie').split(';')[0];
  }
  async function create(cookie, code = 'Pool-room') {
    const response = await request('/api/spaces', cookie, { action: 'create', name: '随机点歌池', code });
    assert.equal(response.status, 201, JSON.stringify(response.data));
    return '/api/room?space=room&roomId=' + response.data.room.id;
  }
  async function load(cookie) {
    const response = await request('/api/playlists/import', cookie, { url: 'https://music.163.com/playlist?id=123' });
    assert.equal(response.status, 200, JSON.stringify(response.data));
  }
  async function mutate(path, cookie, data) {
    const response = await request(path, cookie, data);
    assert.equal(response.status, 200, JSON.stringify(response.data));
    return response.data.room;
  }
  return { request, login, create, load, mutate,
    advance(ms) { time += ms; },
    restart() { env.DB.close(); start(); },
    get db() { return env.DB; },
  };
}

test('a zero-duration import cannot strand a shared queue, and a valid track advances at its exact end', async t => {
  const songs = [{ ...tracks[0], duration: 0 }, { ...tracks[1], duration: 10.868 }, tracks[2]];
  const f = await fixture(t, { availableTracks: songs, searchTracks: async () => ({
    tracks: [tracks[0]], platforms: [{ platform: 'netease', state: 'ok' }],
  }) });
  const host = await f.login();
  await f.load(host);
  const path = await f.create(host);
  const enqueue = song => ({ action: 'enqueue', trackId: song.id });
  assert.equal((await f.request(path, host, enqueue(songs[0]))).data.error?.code, 'missing-duration');
  assert.equal((await f.request(path, host)).data.room.current, null);
  await f.mutate(path, host, enqueue(songs[1]));
  await f.mutate(path, host, enqueue(songs[2]));
  await f.mutate(path, host, { action: 'play' });
  f.advance(10867);
  assert.equal((await f.request(path, host)).data.room.current.id, songs[1].id);
  f.advance(1);
  assert.equal((await f.request(path, host)).data.room.current.id, songs[2].id);
  const search = await f.request('/api/search?q=missing&platform=netease', host);
  assert.equal(search.status, 200);
  const repaired = await f.mutate(path, host, enqueue(songs[0]));
  assert.equal(repaired.queue[0].duration, tracks[0].duration);
  assert.equal((await f.request('/api/playlists', host)).data.playlists[0].tracks[0].duration, 0);
});

test('the first ready room listener starts the next track while an unready listener catches up to the same anchor', async t => {
  const f = await fixture(t);
  const host = await f.login();
  const slow = await f.login('乙');
  const late = await f.login('丙');
  await f.load(host);
  const path = await f.create(host);
  assert.equal((await f.request('/api/spaces', slow, { action: 'join', code: 'Pool-room' })).status, 200);
  await f.request(path, slow);
  for (const track of tracks.slice(0, 3)) await f.mutate(path, host, { action: 'enqueue', trackId: track.id });
  const first = await f.mutate(path, host, { action: 'play' });
  f.advance(10_000);
  const next = (await f.request(path, host)).data.room;
  assert.equal(next.transition.total, 2);
  assert.equal(next.transition.quorum, 1);
  assert.equal((await f.mutate(path, slow, { action: 'ready', ...intent(first) })).transition.ready, 0);
  // A solo latency hint, even if sent by the host, must not shorten room sync.
  const startResponse = await f.request(path, host, { action: 'ready', fastSolo: true, ...intent(next) });
  const started = startResponse.data.room;
  assert.equal(started.transition, null);
  assert.equal(started.playing, true);
  assert.equal(started.startAt, startResponse.data.serverTime + 750);
  assert.equal(started.playbackVersion, next.playbackVersion);
  f.advance(3_000);
  const caughtUp = await f.mutate(path, slow, { action: 'ready', ...intent(next) });
  assert.equal(caughtUp.current.id, started.current.id);
  assert.equal(caughtUp.revision, started.revision);
  assert.equal(caughtUp.updatedAt, started.updatedAt);
  f.advance(7_750);
  const third = (await f.request(path, host)).data.room;
  assert.equal(third.transition.total, 2);
  assert.equal((await f.request('/api/spaces', late, { action: 'join', code: 'Pool-room' })).status, 200);
  const lateRoom = (await f.request(path, late)).data.room;
  assert.equal(lateRoom.transition.total, 2, 'joining does not increase the waiting roster');
  const startedByLate = await f.mutate(path, late, { action: 'ready', ...intent(third) });
  assert.equal(startedByLate.playing, true);
  assert.equal(startedByLate.playbackVersion, third.playbackVersion);
});

test('a weak network badge is ephemeral, scoped to current room sessions and clears when a second device is normal', async t => {
  const f = await fixture(t);
  const host = await f.login();
  const guest = await f.login('乙');
  const second = await f.login('乙');
  const outsider = await f.login('丙');
  const path = await f.create(host);
  const otherRoom = await f.create(outsider, 'Other-room');
  const join = cookie => f.request('/api/spaces', cookie, { action: 'join', code: 'Pool-room' });
  const report = (cookie, status, extra = {}) => f.request(path, cookie, undefined, { 'X-Tongpin-Room-Network': status, ...extra });
  const guestBadge = room => room.members.find(member => member.id === '乙')?.weakNetwork;
  assert.equal((await join(guest)).status, 200);
  const original = (await f.request(path, host)).data.room;
  assert.notEqual((await report(outsider, 'weak')).status, 200);
  await report(guest, 'weak', { 'Sec-Fetch-Site': 'cross-site' });
  assert.equal(guestBadge((await f.request(path, host)).data.room), undefined);
  await report(guest, 'weak');
  const flagged = (await f.request(path, host)).data.room;
  assert.equal(guestBadge(flagged), true);
  assert.equal(flagged.revision, original.revision, 'presence must not write playback state');
  assert.equal(guestBadge((await f.request(otherRoom, outsider)).data.room), undefined);

  assert.equal((await join(second)).status, 200);
  await report(second, 'normal');
  assert.equal(guestBadge((await f.request(path, host)).data.room), undefined);
  assert.equal((await f.request('/api/spaces', second, { action: 'leave' })).status, 200);
  assert.equal(guestBadge((await f.request(path, host)).data.room), true);
  await report(guest, 'normal');
  assert.equal(guestBadge((await f.request(path, host)).data.room), undefined);

  await report(guest, 'weak');
  f.advance(20_000);
  await f.request(path, guest);
  f.advance(25_000);
  const expired = (await f.request(path, host)).data.room;
  assert.ok(expired.members.some(member => member.id === '乙'), 'the member is still online when the older badge expires');
  assert.equal(guestBadge(expired), undefined);
});

test('room imports copy only the caller’s saved list, without interrupting playback or sharing library identifiers', async t => {
  const f = await fixture(t, { availableTracks: [tracks[1], { ...tracks[2], duration: 0 }, tracks[3]] });
  const host = await f.login();
  const guest = await f.login('乙');
  const source = (await f.request('/api/playlists/import', host, { url: 'https://music.163.com/playlist?id=123' })).data.playlist;
  const path = await f.create(host);
  await f.request('/api/spaces', guest, { action: 'join', code: 'Pool-room' });
  const action = { action: 'room-playlist-edit', operation: 'import', source: 'saved', sourceId: source.id, tracks: [tracks[4]] };
  assert.equal((await f.request(path, guest, action)).status, 404);
  await f.mutate(path, host, { action: 'enqueue', trackId: tracks[1].id });
  const before = await f.mutate(path, host, { action: 'play' });
  const { status, data } = await f.request(path, host, action);
  assert.equal(status, 200, JSON.stringify(data));
  assert.equal(data.importTotal, 3);
  assert.equal(data.room.playbackVersion, before.playbackVersion);
  assert.equal(data.room.current.id, before.current.id);
  assert.deepEqual(data.room.queue, before.queue);
  assert.equal(data.playlist.name, source.name);
  assert.deepEqual(ids(data.playlist.tracks), [tracks[1].id, tracks[3].id]);
  const shared = await f.request('/api/room-playlists' + path.slice(path.indexOf('?')) + '&id=' + data.playlist.id, guest);
  assert.deepEqual(shared.data.playlist, data.playlist);
  assert.ok(!JSON.stringify(shared.data).includes(source.id));
  assert.equal((await f.request(path, host, { ...action, source: 'favorites' })).status, 422);
  assert.equal((await f.request(path, host)).data.room.roomPlaylists.length, 1);
});

test('public room import caps a separate ordered copy at 100 and starts for both listeners only on request', async t => {
  const f = await fixture(t);
  const host = await f.login();
  const guest = await f.login('乙');
  const path = await f.create(host);
  await f.request('/api/spaces', guest, { action: 'join', code: 'Pool-room' });
  const action = { action: 'room-playlist-edit', operation: 'import', source: 'link', url: 'https://music.163.com/playlist?id=123' };
  const { status, data } = await f.request(path, guest, action);
  assert.equal(status, 200, JSON.stringify(data));
  assert.equal(data.room.current, null);
  assert.equal(data.importTotal, 103);
  assert.deepEqual(ids(data.playlist.tracks), ids(tracks.slice(0, 100)));
  assert.equal((await f.request('/api/playlists', guest)).data.playlists.length, 0);
  const started = await f.mutate(path, host, { action: 'room-playlist-start', ...intent(data.room),
    playlistId: data.playlist.id, playlistVersion: data.playlist.version });
  const other = (await f.request(path, guest)).data.room;
  assert.equal(other.current.id, tracks[0].id);
  assert.equal(other.playbackVersion, started.playbackVersion);
  assert.deepEqual(ids(other.queue), ids(tracks.slice(1, 100)));
});

test('room playlists persist, await a manual start and keep the same timeline for a listener arriving ten minutes later', async t => {
  const songs = tracks.slice(0, 3).map(track => ({ ...track, duration: 1200 }));
  const f = await fixture(t, { availableTracks: songs });
  const host = await f.login();
  const guest = await f.login('乙');
  const outsider = await f.login('丙');
  await f.load(host);
  const path = await f.create(host);
  const query = path.slice(path.indexOf('?'));
  const created = await f.request(path, host, { action: 'room-playlist-edit', operation: 'create', name: '今晚一起听' });
  assert.equal(created.status, 200);
  const playlistId = created.data.playlist.id;
  const playlistPath = '/api/room-playlists' + query + '&id=' + playlistId;
  assert.notEqual((await f.request(playlistPath, outsider)).status, 200);
  for (const track of songs.slice(0, 2)) {
    const data = { action: 'room-playlist-edit', operation: 'append', playlistId, trackId: track.id };
    const first = await f.mutate(path, host, data);
    assert.equal((await f.mutate(path, host, data)).revision, first.revision);
    assert.equal(first.current, null);
    assert.equal(first.playing, false);
  }
  assert.equal((await f.request('/api/spaces', guest, { action: 'join', code: 'Pool-room' })).status, 200);
  await f.load(guest);
  const edit = { action: 'room-playlist-edit', operation: 'append', playlistId, trackId: songs[2].id };
  const idle = await f.mutate(path, guest, edit);
  assert.equal(idle.roomPlaylists[0].count, 3);
  assert.equal(idle.current, null);
  assert.equal(idle.transition, null);
  assert.equal((await f.request('/api/spaces', guest, { action: 'leave' })).status, 200);
  f.restart();
  const restored = (await f.request(playlistPath, host)).data.playlist;
  assert.equal(restored.name, '今晚一起听');
  assert.deepEqual(ids(restored.tracks), ids(songs));
  assert.equal(restored.tracks[2].requestedBy, '乙');
  const start = { action: 'room-playlist-start', playlistId, ...intent(idle), playlistVersion: restored.version };
  assert.equal((await f.request(path, host, { ...start, playlistVersion: restored.version - 1 })).data.error.code, 'room-playlist-updated');
  const preparing = await f.mutate(path, host, start);
  assert.equal(preparing.current.id, songs[0].id);
  assert.ok(preparing.transition);
  assert.deepEqual(ids(preparing.queue), ids(songs.slice(1)));
  const started = await f.mutate(path, host, { action: 'ready', ...intent(preparing) });
  assert.equal(started.playing, true);
  f.advance(600_750);
  assert.equal((await f.request('/api/spaces', guest, { action: 'join', code: 'Pool-room' })).status, 200);
  const joined = (await f.request(path, guest)).data.room;
  assert.equal(joined.current.id, started.current.id);
  assert.equal(joined.updatedAt, started.updatedAt);
  assert.equal(joined.playbackVersion, started.playbackVersion);
  assert.equal(joined.transition, null);
  assert.equal(joined.playing, true);
  assert.equal((await f.request(path, host, { ...start, ...intent(joined) })).data.error.code, 'room-playing');
  assert.deepEqual(ids((await f.request(playlistPath, guest)).data.playlist.tracks), ids(songs));
});

test('catalog playback and radio are scoped, and opted-in radio starts only after natural solo completion', async t => {
  const songs = tracks.slice(0, 4);
  const f = await fixture(t, {
    availableTracks: songs,
    readMusicPage: async ({ view, seed }) => ({
      title: '整张专辑', tracks: view === 'radio' ? [seed, ...songs.slice(1)] : songs,
    }),
  });
  const owner = await f.login();
  const other = await f.login('乙');
  await f.load(owner);
  const path = '/api/room?space=solo';
  const musicPage = view => '/api/music-page?space=solo&view=' + view + '&trackId=' + songs[0].id;
  const album = (await f.request(musicPage('album'), owner)).data;
  assert.deepEqual(ids(album.tracks), ids(songs));
  const otherRoom = (await f.request(path, other)).data.room;
  assert.equal((await f.request(path, other, { action: 'play-catalog', pageId: album.pageId, ...intent(otherRoom) })).data.error.code, 'music-page-expired');
  let room = (await f.request(path, owner)).data.room;
  assert.notEqual(room.playbackOrder.autoContinue, true);
  room = await f.mutate(path, owner, { action: 'play-catalog', pageId: album.pageId, ...intent(room) });
  assert.equal(room.current.id, songs[0].id);
  assert.deepEqual(ids(room.queue), ids(songs.slice(1)));
  room = await f.mutate(path, owner, { action: 'clear-queue', revision: room.revision });
  room = await f.mutate(path, owner, { action: 'solo-autoplay', enabled: true, ...intent(room) });
  const radio = (await f.request(musicPage('radio'), owner)).data;
  assert.ok(!radio.tracks.some(track => track.id === songs[0].id));
  const continueRadio = { action: 'radio-continue', pageId: radio.pageId };
  assert.equal((await f.request(path, owner, { ...continueRadio, ...intent(room) })).data.error.code, 'radio-intent-changed');
  room = await f.mutate(path, owner, { action: 'play', ...intent(room) });
  f.advance(11_000);
  room = (await f.request(path, owner)).data.room;
  assert.equal(room.soloFinishedNaturally, true);
  const continued = await f.mutate(path, owner, { ...continueRadio, ...intent(room) });
  assert.equal(continued.current.id, songs[1].id);
  assert.ok(continued.transition, 'auto-continued output schedules an audible start');
  assert.equal((await f.request(path, owner, { ...continueRadio, ...intent(room) })).data.error.code, 'stale-playback');
  f.restart();
  assert.equal((await f.request(path, owner)).data.room.playbackOrder.autoContinue, true);
});

test('shared random mode persists its pool and one stable server-selected next track', async t => {
  let draws = 0;
  const f = await fixture(t, { random: () => { draws++; return 0.75; } });
  const cookie = await f.login();
  await f.load(cookie);
  const path = await f.create(cookie);
  let room = (await f.request(path, cookie)).data.room;
  assert.deepEqual(room.roomPlayback, { mode: 'sequential', pool: [], canNext: false });
  for (const track of tracks.slice(0, 4)) room = await f.mutate(path, cookie, { action: 'enqueue', trackId: track.id });
  assert.deepEqual(ids(room.queue), ids(tracks.slice(1, 4)));
  room = await f.mutate(path, cookie, { action: 'seek', position: 3 });
  const generation = room.playbackVersion;
  room = await f.mutate(path, cookie, { action: 'room-playback-mode', mode: 'random' });
  assert.equal(room.current.id, tracks[0].id);
  assert.equal(room.position, 3);
  assert.equal(room.playbackVersion, generation, 'mode changes do not interrupt current playback');
  assert.equal(room.roomPlayback.mode, 'random');
  assert.deepEqual(ids(room.roomPlayback.pool), ids(tracks.slice(0, 4)));
  assert.equal(room.roomPlayback.pool.every(track => track.requestedBy === '甲'), true);
  assert.deepEqual(ids(room.queue), [tracks[3].id]);
  const chosen = room.queue[0].id;
  const alreadyDrawn = draws;
  const snapshots = await Promise.all(Array.from({ length: 8 }, () => f.request(path, cookie)));
  assert.equal(snapshots.every(result => result.data.room.queue[0].id === chosen), true);
  assert.equal(draws, alreadyDrawn, 'polling cannot reroll the shared next track');
  const same = await f.mutate(path, cookie, { action: 'room-playback-mode', mode: 'random' });
  assert.equal(same.revision, room.revision);
  room = await f.mutate(path, cookie, { action: 'enqueue', trackId: tracks[4].id });
  assert.equal(room.queue[0].id, tracks[4].id, 'adding a track before playback can redraw the next selection');
  const duplicate = await f.request(path, cookie, { action: 'enqueue', trackId: tracks[4].id });
  assert.equal(duplicate.data.error.code, 'already-queued');
  f.restart();
  room = (await f.request(path, cookie)).data.room;
  assert.equal(room.queue[0].id, tracks[4].id, 'restart preserves the latest draw');
  assert.deepEqual(ids(room.roomPlayback.pool), ids(tracks.slice(0, 5)));
  room = await f.mutate(path, cookie, { action: 'room-playback-mode', mode: 'sequential' });
  assert.deepEqual(ids(room.queue), ids(tracks.slice(1, 5)), 'pool insertion order is restored when leaving random mode');
  assert.deepEqual(room.roomPlayback, { mode: 'sequential', pool: [], canNext: true });
});

test('ordinary random still draws uniformly by song even when the current requester dominates', () => {
  const pool = ['甲', '甲', '甲', '甲', '甲', '乙'].map((requestedBy, i) => ({ ...tracks[i], requestedBy }));
  const state = { current: pool[0], queue: [], roomPlayback: { mode: 'random', pool } };
  for (let i = 0; i < 5; i++) {
    prepareRoomDraw(state, () => (i + 0.5) / 5, { redraw: true });
    assert.equal(state.queue[0].id, pool[i + 1].id);
  }
});

test('fair random room gives equal intervals to requesters, then to their own songs', () => {
  const pool = ['甲', '乙', '乙', '乙', '乙', '丙'].map((requestedBy, i) => ({ ...tracks[i], requestedBy }));
  const state = { current: pool[0], queue: [], roomPlayback: { mode: 'fair-random', pool } };
  // Exactly half of the person draws go to each remaining requester despite a 4:1 split.
  const counts = new Map();
  for (let i = 0; i < 8; i++) {
    for (let j = 0; j < 4; j++) {
      const draws = [(i + 0.5) / 8, (j + 0.5) / 4];
      prepareRoomDraw(state, () => draws.shift(), { redraw: true });
      const id = state.queue[0].id;
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  assert.deepEqual(pool.map(song => counts.get(song.id) ?? 0), [0, 4, 4, 4, 4, 16]);
});

test('weighted and balanced draws differ by person and give each of their songs equal chances', () => {
  const pool = ['甲', '甲', '甲', '甲', '甲', '甲', '甲', '乙', '乙', '乙', '丙']
    .map((requestedBy, i) => ({ ...tracks[i], requestedBy }));
  // Sample evenly spaced midpoints on both axes to avoid flaky probability tests.
  for (const [mode, intervals] of [['weighted-random', [473, 334, 193]], ['balanced-random', [1000, 1000, 1000]]]) {
    const state = { current: pool[0], queue: [], roomPlayback: { mode, pool } };
    const counts = new Map();
    const steps = intervals.reduce((sum, n) => sum + n, 0);
    for (let i = 0; i < steps; i++) {
      for (let j = 0; j < 6; j++) {
        const draws = [(i + 0.5) / steps, (j + 0.5) / 6];
        prepareRoomDraw(state, () => draws.shift(), { redraw: true });
        const id = state.queue[0].id;
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }
    const [alice, bob, carol] = intervals;
    assert.deepEqual(pool.map(track => counts.get(track.id) ?? 0),
      [0, ...Array(6).fill(alice), ...Array(3).fill(bob * 2), carol * 6], mode);
  }
});

test('weighted draws recalculate from the remaining songs, while a retained draw stays stable', () => {
  const pool = ['甲', '甲', '甲', '甲', '甲', '乙'].map((requestedBy, i) => ({ ...tracks[i], requestedBy }));
  const state = { current: pool[0], queue: [], roomPlayback: { mode: 'weighted-random', pool } };
  prepareRoomDraw(state, () => 0.6);
  assert.equal(state.queue[0].requestedBy, '甲', 'four remaining songs have twice the weight of one');
  state.roomPlayback.pool = [pool[0], state.queue[0], pool[5]];
  prepareRoomDraw(state, () => assert.fail('preloaded selection should not be redrawn'));
  prepareRoomDraw(state, () => 0.6, { redraw: true });
  assert.equal(state.queue[0].requestedBy, '乙', 'the remaining songs now have equal weight');
});

async function threeMemberRoom(f) {
  const members = [];
  for (const name of ['甲', '乙', '丙']) members.push(await f.login(name));
  const path = await f.create(members[0]);
  for (const cookie of members.slice(1)) {
    assert.equal((await f.request('/api/spaces', cookie, { action: 'join', code: 'Pool-room' })).status, 200);
  }
  for (const cookie of members) await f.load(cookie);
  const add = (cookie, index) => f.mutate(path, cookie, { action: 'enqueue', trackId: tracks[index].id });
  return { members, path, add };
}

test('switching between random modes redraws by the selected rule without losing pool edits or progress', async t => {
  const f = await fixture(t, { random: () => 0 });
  const { members: [alice, bob, carol], path, add } = await threeMemberRoom(f);
  const switchTo = mode => f.mutate(path, alice, { action: 'room-playback-mode', mode });
  await add(alice, 0);
  await add(alice, 1);
  await add(bob, 2);
  await add(carol, 3);
  const before = await f.mutate(path, alice, { action: 'seek', position: 3 });
  let room = await switchTo('random');
  assert.equal(room.queue[0].id, tracks[1].id, 'ordinary random permits the same requester twice');
  room = await switchTo('fair-random');
  assert.equal(room.roomPlayback.mode, 'fair-random');
  assert.equal(room.queue[0].id, tracks[2].id, 'fair random counts the current requester');
  assert.deepEqual(ids(room.roomPlayback.pool), ids(tracks.slice(0, 4)));
  await f.mutate(path, alice, { action: 'remove', trackId: tracks[0].id });
  await add(bob, 4);
  for (const mode of ['weighted-random', 'balanced-random', 'random', 'fair-random', 'sequential']) {
    room = await switchTo(mode);
    assert.equal(room.roomPlayback.mode, mode);
    assert.deepEqual(intent(room), intent(before));
    assert.equal(room.position, 3);
    assert.deepEqual(ids(mode === 'sequential' ? room.queue : room.roomPlayback.pool), ids(tracks.slice(1, 5)));
  }
});

for (const mode of ['weighted-random', 'balanced-random']) {
  test(`${mode} can repeat a requester, survives restart and shares the committed preview`, async t => {
    const f = await fixture(t, { random: () => 0 });
    const { members: [alice, bob, carol], path, add } = await threeMemberRoom(f);
    await add(alice, 0);
    await add(alice, 1);
    await add(bob, 2);
    await add(carol, 3);
    let room = await f.mutate(path, alice, { action: 'room-playback-mode', mode });
    assert.equal(room.queue[0].id, tracks[1].id);
    f.restart();
    room = (await f.request(path, bob)).data.room;
    assert.equal(room.roomPlayback.mode, mode);
    assert.equal(room.queue[0].id, tracks[1].id);
    room = await f.mutate(path, bob, { action: 'vote', currentId: room.current.id });
    if (room.votes.length) room = await f.mutate(path, alice, { action: 'vote', currentId: room.current.id });
    assert.equal(room.current.id, tracks[1].id);
    assert.deepEqual(ids(room.roomPlayback.pool), ids(tracks.slice(1, 4)));
    assert.equal(room.queue[0].id, tracks[2].id);
    assert.deepEqual((await f.request(path, carol)).data.room.queue, room.queue);
  });
}

test('fair random rounds survive restart and skip exhausted requesters as the pool shrinks', async t => {
  const f = await fixture(t);
  const { members, path, add } = await threeMemberRoom(f);
  for (const [i, owner] of [0, 0, 0, 0, 1, 1, 2].entries()) {
    await add(members[owner], i);
  }
  let room = await f.mutate(path, members[0], { action: 'room-playback-mode', mode: 'fair-random' });
  room = await f.mutate(path, members[0], { action: 'play', ...intent(room) });
  const order = [room.current.requestedBy];
  for (let i = 1; i < 7; i++) {
    if (order.length === 2) f.restart();
    f.advance(12_000);
    room = await f.mutate(path, members[0], { action: 'ended', ...intent(room) });
    order.push(room.current.requestedBy);
    for (const cookie of members) {
      if (room.transition) room = await f.mutate(path, cookie, { action: 'ready', ...intent(room) });
    }
    assert.equal(room.playing, true);
  }
  assert.deepEqual(order, ['甲', '乙', '丙', '甲', '乙', '甲', '甲']);
  assert.deepEqual(room.queue, []);
  assert.equal('playedRequesters' in room.roomPlayback, false);
});

test('redraws and removal do not spend turns and a late request cannot repeat a served member', async t => {
  const f = await fixture(t);
  const { members: [alice, bob, carol], path, add } = await threeMemberRoom(f);
  await f.mutate(path, alice, { action: 'room-playback-mode', mode: 'fair-random' });
  await add(alice, 0);
  await add(alice, 1);
  let room = await add(bob, 2);
  assert.equal(room.queue[0].id, tracks[2].id);
  room = await add(alice, 3);
  assert.equal(room.queue[0].id, tracks[2].id);
  await add(carol, 4);
  room = await f.mutate(path, bob, { action: 'remove', trackId: tracks[2].id });
  assert.equal(room.queue[0].id, tracks[4].id);
  room = await add(bob, 5);
  assert.equal(room.queue[0].id, tracks[4].id, 'first eligible requester in pool order wins with random=0');
  room = await f.mutate(path, carol, { action: 'remove', trackId: tracks[4].id });
  assert.equal(room.queue[0].id, tracks[5].id, 'deleting a preview did not consume the turn');
});

test('a new requester can join the round until the first draw of the next round is committed', async t => {
  const f = await fixture(t);
  const { members: [alice, bob, carol], path, add } = await threeMemberRoom(f);
  await add(alice, 0);
  await add(alice, 1);
  await add(bob, 2);
  await add(bob, 3);
  let room = await f.mutate(path, alice, { action: 'room-playback-mode', mode: 'fair-random' });
  room = await f.mutate(path, alice, { action: 'vote', currentId: room.current.id });
  room = await f.mutate(path, bob, { action: 'vote', currentId: room.current.id });
  assert.equal(room.current.requestedBy, '乙');
  assert.equal(room.queue[0].requestedBy, '甲');
  room = await add(carol, 4);
  assert.equal(room.queue[0].requestedBy, '丙', 'previewing the next round did not reset this one');
  room = await add(alice, 5);
  assert.equal(room.queue[0].requestedBy, '丙');
});

test('pool edits are shared, preserve current playback, invalidate removed next tracks and authorize pool metadata', async t => {
  const f = await fixture(t);
  const alice = await f.login();
  const bob = await f.login('乙');
  await f.load(alice);
  const path = await f.create(alice);
  assert.equal((await f.request('/api/spaces', bob, { action: 'join', code: 'Pool-room' })).status, 200);
  await f.mutate(path, alice, { action: 'room-playback-mode', mode: 'random' });
  let room;
  for (const track of tracks.slice(0, 3)) room = await f.mutate(path, alice, { action: 'enqueue', trackId: track.id });
  assert.deepEqual(ids(room.queue), [tracks[1].id]);
  room = await f.mutate(path, alice, { action: 'play', ...intent(room) });
  room = await f.mutate(path, alice, { action: 'vote', currentId: room.current.id });
  assert.deepEqual(room.votes, ['甲']);
  const generation = room.playbackVersion;
  room = await f.mutate(path, bob, { action: 'remove', trackId: tracks[1].id });
  assert.deepEqual(ids(room.queue), [tracks[2].id]);
  assert.deepEqual(room.votes, [], 'changing the selected candidate resets the vote');
  assert.equal(room.current.id, tracks[0].id);
  assert.equal(room.playing, true);
  assert.equal(room.playbackVersion, generation);
  room = await f.mutate(path, bob, { action: 'remove', trackId: tracks[0].id });
  assert.deepEqual(ids(room.roomPlayback.pool), [tracks[2].id]);
  assert.equal(room.current.id, tracks[0].id, 'removing current from the future pool does not stop it');
  await f.mutate(path, alice, { action: 'enqueue', trackId: tracks[3].id });
  const query = path.slice(path.indexOf('?'));
  const resolve = await f.request('/api/resolve' + query + '&trackId=' + tracks[3].id, bob);
  assert.equal(resolve.status, 200, JSON.stringify(resolve.data));
  const lyrics = await f.request('/api/lyrics' + query + '&trackId=' + tracks[3].id, bob);
  assert.equal(lyrics.status, 200, JSON.stringify(lyrics.data));
  assert.deepEqual(ids((await f.request(path, bob)).data.room.roomPlayback.pool), ids(tracks.slice(2, 4)));
});

test('early additions participate in the next draw while the final preload keeps a stable selection', async t => {
  let draws = 0;
  const availableTracks = tracks.slice(0, 5).map(track => ({ ...track, duration: 120 }));
  const f = await fixture(t, { availableTracks, random: () => { draws++; return 0.99; } });
  const alice = await f.login();
  const bob = await f.login('乙');
  await f.load(alice);
  const path = await f.create(alice);
  assert.equal((await f.request('/api/spaces', bob, { action: 'join', code: 'Pool-room' })).status, 200);
  await f.mutate(path, alice, { action: 'room-playback-mode', mode: 'random' });
  let room = await f.mutate(path, alice, { action: 'enqueue', trackId: tracks[0].id });
  room = await f.mutate(path, alice, { action: 'play', ...intent(room) });
  const playing = intent(room);
  room = await f.mutate(path, alice, { action: 'enqueue', trackId: tracks[1].id });
  assert.equal(room.queue[0].id, tracks[1].id);
  f.advance(10_000);
  room = await f.mutate(path, alice, { action: 'enqueue', trackId: tracks[2].id });
  assert.equal(room.queue[0].id, tracks[2].id, 'the only earlier request must not monopolize the draw');
  room = await f.mutate(path, alice, { action: 'enqueue', trackId: tracks[3].id });
  assert.equal(room.queue[0].id, tracks[3].id);
  assert.deepEqual(intent(room), playing, 'adding songs must not change the current playback generation');
  const beforePolls = draws;
  const snapshots = await Promise.all([alice, bob, alice, bob].map(cookie => f.request(path, cookie)));
  assert.ok(snapshots.every(result => result.data.room.queue[0].id === tracks[3].id));
  assert.equal(draws, beforePolls);

  f.advance(85_000);
  room = await f.mutate(path, alice, { action: 'enqueue', trackId: tracks[4].id });
  assert.equal(room.queue[0].id, tracks[3].id, 'keep the already preloaded selection in the final 25 seconds');
  assert.equal(draws, beforePolls);
  assert.deepEqual(ids(room.roomPlayback.pool), ids(tracks.slice(0, 5)));
  f.advance(25_001);
  room = await f.mutate(path, alice, { action: 'ended', ...playing });
  assert.equal(room.current.id, tracks[3].id);
  assert.equal(room.queue[0].id, tracks[4].id, 'the late request participates in the following draw');
  assert.deepEqual(ids(room.roomPlayback.pool), ids([tracks[1], tracks[2], tracks[3], tracks[4]]));
  assert.ok(room.transition, 'the selected track still uses the shared readiness barrier');
});

test('adding songs during a vote keeps the same next track and votes', async t => {
  const f = await fixture(t, { random: () => 0.99 });
  const alice = await f.login();
  const bob = await f.login('乙');
  await f.load(alice);
  const path = await f.create(alice);
  assert.equal((await f.request('/api/spaces', bob, { action: 'join', code: 'Pool-room' })).status, 200);
  await f.mutate(path, alice, { action: 'room-playback-mode', mode: 'random' });
  for (const track of tracks.slice(0, 2)) await f.mutate(path, alice, { action: 'enqueue', trackId: track.id });
  let room = await f.mutate(path, alice, { action: 'vote', currentId: tracks[0].id });
  assert.deepEqual(room.votes, ['甲']);
  room = await f.mutate(path, alice, { action: 'enqueue', trackId: tracks[2].id });
  assert.deepEqual(room.votes, ['甲']);
  assert.equal(room.queue[0].id, tracks[1].id);
  room = await f.mutate(path, bob, { action: 'vote', currentId: tracks[0].id });
  assert.equal(room.current.id, tracks[1].id);
  assert.equal(room.queue[0].id, tracks[2].id);
});

test('natural end and multi-listener votes consume only the outgoing song exactly once', async t => {
  const f = await fixture(t);
  const alice = await f.login();
  const bob = await f.login('乙');
  await f.load(alice);
  const path = await f.create(alice);
  await f.request('/api/spaces', bob, { action: 'join', code: 'Pool-room' });
  let room;
  for (const track of tracks.slice(0, 3)) room = await f.mutate(path, alice, { action: 'enqueue', trackId: track.id });
  room = await f.mutate(path, alice, { action: 'room-playback-mode', mode: 'random' });
  room = await f.mutate(path, alice, { action: 'play', ...intent(room) });
  const previous = intent(room);
  f.advance(10_001);
  const ended = await Promise.all([alice, bob].map(cookie => f.request(path, cookie, { action: 'ended', ...previous })));
  assert.deepEqual(ended.map(result => result.status).sort(), [200, 409]);
  room = ended.find(result => result.status === 200).data.room;
  assert.equal(room.current.id, tracks[1].id);
  assert.deepEqual(ids(room.roomPlayback.pool), ids(tracks.slice(1, 3)));
  assert.equal(room.playbackVersion, previous.playbackVersion + 1);
  assert.equal(room.playing, false);
  assert.ok(room.transition, 'new track retains the shared readiness barrier');
  for (const cookie of [alice, bob]) room = await f.mutate(path, cookie, { action: 'ready', ...intent(room) });
  assert.equal(room.playing, true);
  f.advance(2_000);
  room = await f.mutate(path, alice, { action: 'vote', currentId: room.current.id });
  assert.equal(room.current.id, tracks[1].id);
  room = await f.mutate(path, bob, { action: 'vote', currentId: room.current.id });
  assert.equal(room.current.id, tracks[2].id);
  assert.equal(room.lastVoteSkip.threshold, 2);
  assert.deepEqual(ids(room.roomPlayback.pool), [tracks[2].id], 'the newly staged song must remain until it finishes');
  assert.deepEqual(room.queue, []);
  assert.equal(room.roomPlayback.canNext, false);
  for (const cookie of [alice, bob]) room = await f.mutate(path, cookie, { action: 'ready', ...intent(room) });
  f.advance(12_000);
  const lastIntent = intent(room);
  const finished = await Promise.all([alice, bob].map(cookie => f.request(path, cookie, { action: 'ended', ...lastIntent })));
  assert.deepEqual(finished.map(result => result.status).sort(), [200, 409]);
  room = finished.find(result => result.status === 200).data.room;
  assert.equal(room.current.id, tracks[2].id);
  assert.equal(room.playing, false);
  assert.deepEqual(room.roomPlayback.pool, []);
  assert.deepEqual(room.queue, []);
});

test('a one-track pool exhausts once and deliberately readding the same ended song resumes it', async t => {
  const f = await fixture(t);
  const cookie = await f.login();
  await f.load(cookie);
  const path = await f.create(cookie);
  let room = await f.mutate(path, cookie, { action: 'room-playback-mode', mode: 'random' });
  assert.equal(room.roomPlayback.canNext, false);
  room = await f.mutate(path, cookie, { action: 'enqueue', trackId: tracks[0].id });
  assert.deepEqual(room.queue, [], 'the active song is never its own next track');
  assert.equal(room.roomPlayback.canNext, false);
  room = await f.mutate(path, cookie, { action: 'play', ...intent(room) });
  const generation = room.playbackVersion;
  f.advance(10_001);
  room = (await f.request(path, cookie)).data.room;
  assert.equal(room.current.id, tracks[0].id);
  assert.equal(room.playbackVersion, generation + 1);
  assert.equal(room.playing, false);
  assert.deepEqual(room.roomPlayback.pool, []);
  assert.deepEqual(room.queue, []);
  assert.equal(room.roomPlayback.canNext, false);
  f.advance(20_000);
  const exhausted = (await f.request(path, cookie)).data.room;
  assert.equal(exhausted.playbackVersion, room.playbackVersion, 'an exhausted pool does not loop');
  assert.equal((await f.request(path, cookie, { action: 'vote', currentId: room.current.id })).data.error.code, 'empty-queue');
  room = await f.mutate(path, cookie, { action: 'enqueue', trackId: tracks[0].id });
  assert.equal(room.current.id, tracks[0].id);
  assert.equal(room.playbackVersion, exhausted.playbackVersion + 1);
  assert.equal(room.position, 0);
  assert.ok(room.transition, 'readding the same ended song resumes through the readiness barrier');
  assert.deepEqual(ids(room.roomPlayback.pool), [tracks[0].id], 'the new request is not consumed as the old playback');
  assert.deepEqual(room.queue, []);
  room = await f.mutate(path, cookie, { action: 'ready', ...intent(room) });
  room = await f.mutate(path, cookie, { action: 'enqueue', trackId: tracks[1].id });
  assert.equal(room.queue[0].id, tracks[1].id);
  room = await f.mutate(path, cookie, { action: 'remove', trackId: tracks[1].id });
  assert.deepEqual(room.queue, []);
  room = await f.mutate(path, cookie, { action: 'remove', trackId: tracks[0].id });
  assert.deepEqual(room.queue, []);
  assert.equal(room.current.id, tracks[0].id, 'manually removing the current song only removes its pool entry');
  f.advance(12_000);
  room = (await f.request(path, cookie)).data.room;
  assert.equal(room.playing, false);
  assert.equal(room.roomPlayback.canNext, false);
  room = await f.mutate(path, cookie, { action: 'enqueue', trackId: tracks[2].id });
  assert.equal(room.current.id, tracks[2].id);
  assert.ok(room.transition, 'adding to an exhausted pool resumes through the readiness barrier');
  assert.deepEqual(ids(room.roomPlayback.pool), [tracks[2].id]);
});

test('switching modes cannot resurrect naturally completed songs', async t => {
  const f = await fixture(t);
  const cookie = await f.login();
  await f.load(cookie);
  const path = await f.create(cookie);
  let room = await f.mutate(path, cookie, { action: 'enqueue', trackId: tracks[0].id });
  room = await f.mutate(path, cookie, { action: 'play', ...intent(room) });
  f.advance(10_001);
  room = (await f.request(path, cookie)).data.room;
  assert.equal(room.playing, false);
  const generation = room.playbackVersion;
  for (const mode of ['random', 'sequential', 'random']) {
    room = await f.mutate(path, cookie, { action: 'room-playback-mode', mode });
    assert.deepEqual(room.roomPlayback.pool, []);
    assert.deepEqual(room.queue, []);
    assert.equal(room.playing, false);
    assert.equal(room.playbackVersion, generation);
  }
  room = await f.mutate(path, cookie, { action: 'enqueue', trackId: tracks[1].id });
  assert.equal(room.current.id, tracks[1].id);
  room = await f.mutate(path, cookie, { action: 'ready', ...intent(room) });
  f.advance(12_000);
  room = (await f.request(path, cookie)).data.room;
  assert.deepEqual(room.roomPlayback.pool, []);
  for (const mode of ['sequential', 'random']) {
    room = await f.mutate(path, cookie, { action: 'room-playback-mode', mode });
    assert.deepEqual(room.roomPlayback.pool, []);
    assert.deepEqual(room.queue, []);
    assert.equal(room.playing, false);
  }
});

test('mode and pool mutations isolate private rooms, solo playback and unauthorized listeners', async t => {
  const f = await fixture(t);
  const alice = await f.login();
  const bob = await f.login('乙');
  await f.load(alice);
  const path = await f.create(alice);
  const second = await f.create(bob, 'Other-room');
  assert.equal((await f.request(path, bob, { action: 'room-playback-mode', mode: 'random' })).status, 409);
  assert.equal((await f.request('/api/room?space=solo', alice, { action: 'room-playback-mode', mode: 'random' })).status, 409);
  assert.equal((await f.request(path, alice, { action: 'room-playback-mode', mode: 'invalid' })).status, 400);
  await f.mutate(path, alice, { action: 'room-playback-mode', mode: 'random' });
  await f.mutate(path, alice, { action: 'enqueue', trackId: tracks[0].id });
  assert.deepEqual((await f.request(second, bob)).data.room.roomPlayback, { mode: 'sequential', pool: [], canNext: false });
  assert.equal((await f.request('/api/spaces', alice, { action: 'leave' })).status, 200);
  assert.equal((await f.request('/api/room?space=solo', alice, { action: 'room-playback-mode', mode: 'random' })).status, 400);
  const solo = (await f.request('/api/room?space=solo', alice)).data.room;
  assert.equal(solo.roomPlayback, undefined);
  assert.equal(solo.playbackOrder.shuffle, false);
});

test('pool capacity and concurrent edits preserve all songs across sequential/random switches', async t => {
  const f = await fixture(t);
  const cookie = await f.login();
  await f.load(cookie);
  const path = await f.create(cookie);
  for (const track of tracks.slice(0, 101)) await f.mutate(path, cookie, { action: 'enqueue', trackId: track.id });
  let room = await f.mutate(path, cookie, { action: 'room-playback-mode', mode: 'random' });
  assert.equal(room.roomPlayback.pool.length, 101, '100 pending plus the current track must survive enabling random');
  assert.equal((await f.request(path, cookie, { action: 'enqueue', trackId: tracks[101].id })).data.error.code, 'queue-full');
  await f.mutate(path, cookie, { action: 'remove', trackId: tracks[0].id });
  const contenders = [101, 101, 102];
  const edits = await Promise.all(contenders.map(index => f.request(path, cookie, { action: 'enqueue', trackId: tracks[index].id })));
  assert.deepEqual(edits.map(result => result.status).sort(), [200, 409, 409]);
  const admitted = tracks[contenders[edits.findIndex(result => result.status === 200)]];
  room = await f.mutate(path, cookie, { action: 'room-playback-mode', mode: 'sequential' });
  assert.equal(room.queue.length, 101);
  assert.equal(new Set(ids(room.queue)).size, 101);
  assert.deepEqual(ids(room.queue), ids([...tracks.slice(1, 101), admitted]));
  room = await f.mutate(path, cookie, { action: 'room-playback-mode', mode: 'random' });
  assert.equal(room.roomPlayback.pool.length, 101, 'switching mode preserves a full restored queue without reviving a removed current track');
});

test('a pool-mode CAS retry includes an external writer instead of losing their requested song', async t => {
  const f = await fixture(t);
  const cookie = await f.login();
  await f.load(cookie);
  const path = await f.create(cookie);
  for (const track of tracks.slice(0, 2)) await f.mutate(path, cookie, { action: 'enqueue', trackId: track.id });
  const prepare = f.db.prepare.bind(f.db);
  let injected = false;
  f.db.prepare = sql => {
    const statement = prepare(sql);
    if (!sql.startsWith('UPDATE room SET state_json = ?, revision = revision + 1 WHERE id = ? AND revision = ?')) return statement;
    return { bind(...values) {
      const bound = statement.bind(...values);
      const run = bound.run.bind(bound);
      bound.run = async () => {
        if (!injected) {
          injected = true;
          const row = await prepare('SELECT state_json FROM room WHERE id = ?').bind(values[1]).first();
          const state = JSON.parse(row.state_json);
          state.queue.push({ ...tracks[2], requestedBy: '乙' });
          state.roomName = '另一位成员更新了房间';
          await prepare('UPDATE room SET state_json = ?, revision = revision + 1 WHERE id = ?')
            .bind(JSON.stringify(state), values[1]).run();
        }
        return run();
      };
      return bound;
    } };
  };
  const room = await f.mutate(path, cookie, { action: 'room-playback-mode', mode: 'random' });
  assert.equal(injected, true);
  assert.equal(room.roomName, '另一位成员更新了房间');
  assert.deepEqual(ids(room.roomPlayback.pool), ids(tracks.slice(0, 3)));
  assert.equal(room.roomPlayback.pool[2].requestedBy, '乙');
  assert.equal((await f.request(path, cookie)).data.room.queue[0].id, room.queue[0].id);
});

test('only room members can read up to 15 saved track records without fabricated activity metadata', async t => {
  const f = await fixture(t);
  const alice = await f.login('甲');
  const bob = await f.login('乙');
  const path = await f.create(alice);
  const secondRoom = await f.create(bob, 'Another-pool-room');
  const id = new URL(path, origin).searchParams.get('roomId');
  const row = await f.db.prepare('SELECT state_json FROM room WHERE id = ?').bind(id).first();
  const saved = JSON.parse(row.state_json);
  saved.current = tracks[18];
  saved.recent = [tracks[18], ...tracks.slice(0, 18).toReversed().map(track => ({ ...track, requestedBy: '甲' }))];
  await f.db.prepare('UPDATE room SET state_json = ?, revision = revision + 1 WHERE id = ?').bind(JSON.stringify(saved), id).run();
  const result = (await f.request(path, alice)).data.room;
  assert.deepEqual(ids(result.recentPlayed), ids(tracks.slice(3, 18).toReversed()));
  assert.ok(result.recentPlayed.every(track => Object.keys(track).sort().join(',') === 'artist,id,title'));
  assert.ok((await f.request(path, bob)).status >= 400);
  assert.deepEqual((await f.request(secondRoom, bob)).data.room.recentPlayed, []);
  assert.equal((await f.request('/api/room?space=solo', alice)).data.room.recentPlayed, undefined);
  assert.equal((await f.request('/api/room', alice)).data.room?.recentPlayed, undefined);
});

async function roomAtTail(t, count = 3) {
  const f = await fixture(t);
  const host = await f.login();
  const guest = await f.login('乙');
  await f.load(host);
  const path = await f.create(host);
  assert.equal((await f.request('/api/spaces', guest, { action: 'join', code: 'Pool-room' })).status, 200);
  await f.request(path, guest);
  for (const track of tracks.slice(0, count)) await f.mutate(path, host, { action: 'enqueue', trackId: track.id });
  const first = await f.mutate(path, host, { action: 'play' });
  const now = (await f.request(path, host)).data.serverTime;
  const end = first.updatedAt + 10_000;
  f.advance(end - now - 1400);
  const tail = (tailMs, extra = {}) => f.mutate(path, guest, { action: 'ready', ...intent(first), tailMs, ...extra });
  const read = async () => (await f.request(path, host)).data.room;
  return { ...f, host, guest, path, first, end, read, tail };
}

test('a buffered room tail defers the earlier ended without spending any of the next track’s start lead', async t => {
  const f = await roomAtTail(t);
  const { first, path, host, guest, end } = f;
  const prior = await f.tail(400);
  assert.equal(prior.revision, first.revision);
  assert.equal(prior.playbackVersion, first.playbackVersion);
  assert.ok(!Object.hasOwn(prior, 'tailMs'));
  f.advance(1400);
  const pending = (await f.request(path, host, { action: 'ended', ...intent(first) })).data;
  assert.equal(pending.tailWaitMs, 470);
  assert.equal(pending.skipped, false);
  assert.equal(pending.room.revision, first.revision);
  f.advance(408);
  assert.equal((await f.read()).current.id, first.current.id);
  const next = await f.mutate(path, guest, { action: 'ended', ...intent(first) });
  assert.equal(next.current.id, tracks[1].id);
  assert.equal(next.playbackVersion, first.playbackVersion + 1);
  assert.equal(next.transition.ready, 0);
  const late = await f.mutate(path, guest, { action: 'ready', tailMs: 300, ...intent(next) });
  assert.equal(late.transition.ready, 0, 'a tail report cannot join the readiness barrier');
  const scheduled = await f.mutate(path, host, { action: 'ready', ...intent(next) });
  assert.equal(scheduled.startAt, end + 408 + 750);
  assert.equal(scheduled.transition, null);
  const old = await f.request(path, guest, { action: 'ended', ...intent(first) });
  assert.equal(old.status, 409);
  f.advance(10_750);
  const third = await f.read();
  assert.equal(third.current.id, tracks[2].id);
  const ready = await f.request(path, host, { action: 'ready', ...intent(third) });
  assert.equal(ready.data.room.startAt, ready.data.serverTime + 750);
});

test('room tail deadline is fixed even after a duplicate notice, a lost decoder or a late read', async t => {
  for (const delay of [0, 4000]) await t.test(String(delay), async t => {
    const f = await roomAtTail(t);
    await f.tail(200);
    f.advance(950);
    await f.tail(480);
    f.advance(719);
    assert.equal((await f.read()).current.id, f.first.current.id);
    f.advance(1 + delay);
    const next = await f.read();
    assert.equal(next.current.id, tracks[1].id);
    const ready = await f.request(f.path, f.host, { action: 'ready', ...intent(next) });
    assert.equal(ready.data.room.startAt, ready.data.serverTime + 750);
  });
});

test('manual room controls override a pending natural end', async t => {
  for (const action of ['pause', 'seek', 'vote']) await t.test(action, async t => {
    const f = await roomAtTail(t);
    await f.tail(450);
    f.advance(1450);
    const event = { action, ...intent(f.first), ...(action === 'seek' ? { position: 1 } : {}) };
    const changed = await f.mutate(f.path, f.host, event);
    if (action === 'vote') {
      const next = changed.current.id === tracks[1].id ? changed : await f.mutate(f.path, f.guest, event);
      assert.equal(next.current.id, tracks[1].id);
      const ready = await f.request(f.path, f.guest, { action: 'ready', ...intent(next) });
      assert.equal(ready.data.room.startAt, ready.data.serverTime + 750);
    } else {
      f.advance(1200);
      const same = await f.read();
      assert.equal(same.playing, action === 'seek');
      assert.equal(same.current.id, f.first.current.id);
      assert.equal(same.playbackVersion, changed.playbackVersion);
    }
  });
});

test('out-of-window, stale and unbounded hints leave the ordinary room schedule alone', async t => {
  const f = await roomAtTail(t);
  for (const value of [0, -1, 139, 481, 10_000, 400.5, '400', null]) await f.tail(value);
  await f.tail(400, { currentId: tracks[2].id });
  await f.tail(400, { playbackVersion: f.first.playbackVersion - 1 });
  f.advance(1200);
  await f.tail(400);
  f.advance(200);
  const next = await f.read();
  assert.equal(next.current.id, tracks[1].id);
  const ready = await f.request(f.path, f.host, { action: 'ready', ...intent(next) });
  assert.equal(ready.data.room.startAt, ready.data.serverTime + 750);
});

test('two outputs can report distinct buffered room tails without adding their delays', async t => {
  const f = await roomAtTail(t);
  const { path, first, host, guest, end } = f;
  await f.mutate(path, host, { action: 'ready', ...intent(first), tailMs: 215 });
  await f.tail(408);
  f.advance(1600);
  const wait = (await f.request(path, host, { action: 'ended', ...intent(first) })).data;
  assert.equal(wait.tailWaitMs, 278);
  assert.equal(wait.room.revision, first.revision);
  f.advance(210);
  assert.equal((await f.read()).current.id, first.current.id);
  const next = await f.mutate(path, guest, { action: 'ended', ...intent(first) });
  assert.equal(next.current.id, tracks[1].id);
  const scheduled = await f.mutate(path, host, { action: 'ready', ...intent(next) });
  assert.equal(scheduled.startAt, end + 410 + 750);
});

test('a member leaving before its room tail cancels that wait', async t => {
  const f = await roomAtTail(t);
  await f.tail(470);
  assert.equal((await f.request('/api/spaces', f.guest, { action: 'leave' })).status, 200);
  f.advance(1400);
  const next = await f.read();
  assert.equal(next.current.id, tracks[1].id);
  const response = await f.request(f.path, f.host, { action: 'ready', ...intent(next) });
  assert.equal(response.data.room.startAt, f.end + 750);
});

test('the last buffered room tail ends exactly once and the next enqueue still starts', async t => {
  const f = await roomAtTail(t, 1);
  await f.tail(400);
  f.advance(1400);
  const earlier = await f.request(f.path, f.host, { action: 'ended', ...intent(f.first) });
  assert.equal(earlier.data.tailWaitMs, 470);
  assert.equal(earlier.data.room.playing, true);
  f.advance(406);
  const stopped = await f.mutate(f.path, f.guest, { action: 'ended', ...intent(f.first) });
  assert.equal(stopped.playing, false);
  assert.equal(stopped.position, 10);
  assert.equal(stopped.transition, null);
  assert.equal((await f.request(f.path, f.guest, { action: 'ended', ...intent(f.first) })).status, 409);
  f.advance(1000);
  assert.equal((await f.read()).revision, stopped.revision);
  const next = await f.mutate(f.path, f.host, { action: 'enqueue', trackId: tracks[1].id });
  assert.equal(next.current.id, tracks[1].id);
  assert.equal(next.transition.ready, 0);
});

test('a room tail cannot survive a restart or cross room membership', async t => {
  const f = await roomAtTail(t);
  const other = await f.login('丙');
  await f.load(other);
  const path = await f.create(other, 'Other-room');
  for (const track of tracks.slice(0, 2)) await f.mutate(path, other, { action: 'enqueue', trackId: track.id });
  await f.mutate(path, other, { action: 'play' });
  await f.mutate(path, other, { action: 'seek', position: 8.6 });
  await f.tail(470);
  f.advance(1450);
  assert.equal((await f.read()).current.id, f.first.current.id);
  assert.equal((await f.request(path, other)).data.room.current.id, tracks[1].id);
  f.restart();
  assert.equal((await f.read()).current.id, tracks[1].id);
});

test('retired room actions cannot start a round or alter the queue', async t => {
  const f = await fixture(t);
  const user = await f.login();
  await f.load(user);
  const path = await f.create(user);
  const read = async () => (await f.request(path, user)).data.room;
  for (const action of ['scheduled-room', 'ballot-open', 'ballot-vote', 'ballot-nominate']) {
    const result = await f.request(path, user, { action });
    assert.equal(result.status, 400, action);
  }
  const mode = await f.request(path, user, { action: 'room-playback-mode', mode: 'turns' });
  assert.equal(mode.status, 400);
  const { suggestionId, tracks: choices } = (await f.request(path.replace('/room?', '/room-suggestions?'), user)).data;
  assert.ok(choices.length);
  await f.mutate(path, user, { action: 'enqueue', suggestionId, trackId: choices[0].id });
  const add = n => f.mutate(path, user, { action: 'enqueue', trackId: tracks[n].id });
  await add(8);
  await add(9);
  const room = await read();
  assert.equal(room.roomPlayback.mode, 'sequential');
  assert.deepEqual(ids(room.queue), ids(tracks.slice(8, 10)));
  assert.equal(room.roomBallot, undefined);
  assert.equal(room.schedule, undefined);
  assert.equal(room.manageSchedule, undefined);
});

test('pre-removal rooms retain their queue and stop enforcing old rounds after restart', async t => {
  const f = await fixture(t);
  const user = await f.login();
  await f.load(user);
  const path = await f.create(user);
  const id = new URL(path, origin).searchParams.get('roomId');
  const add = n => f.mutate(path, user, { action: 'enqueue', trackId: tracks[n].id });
  await add(0);
  await add(1);
  const row = await f.db.prepare('SELECT state_json FROM room WHERE id = ?').bind(id).first();
  const saved = JSON.parse(row.state_json);
  saved.roomTurns = true;
  saved.scheduleOwner = '甲';
  saved.scheduledRoom = { status: 'pending', due: 1 };
  saved.ballot = { round: { id: 'obsolete', endsAt: 1 } };
  await f.db.prepare('UPDATE room SET state_json = ?, revision = revision + 1 WHERE id = ?')
    .bind(JSON.stringify(saved), id).run();
  f.restart();
  const restored = (await f.request(path, user)).data.room;
  assert.equal(restored.roomPlayback.mode, 'sequential');
  assert.equal(restored.current.id, tracks[0].id);
  assert.deepEqual(ids(restored.queue), [tracks[1].id]);
  for (const field of ['roomTurns', 'scheduledRoom', 'scheduleOwner', 'ballot']) assert.ok(!(field in restored));
  assert.deepEqual(ids((await add(2)).queue), ids(tracks.slice(1, 3)));
});

test('room recommendations keep unknown availability and fill gaps using recent room playback', async () => {
  const { chooseRoomSuggestions, roomSuggestionSources } = await import('../server/room-suggestions.js');
  const state = { current: tracks[0], queue: [], recent: [{ artist: '另一位歌手' }] };
  const sources = await roomSuggestionSources(state, async artist =>
    artist === '另一位歌手' ? [tracks[3], tracks[4]] : [tracks[0], tracks[1], tracks[2], tracks[5]], item => item);
  assert.equal(sources.length, 2);
  const summary = Object.freeze({
    [tracks[1].id]: Object.freeze({ checked: 3, playable: 0 }),
    [tracks[3].id]: Object.freeze({ checked: 1, playable: 0, unknown: 1 }),
  });
  const result = chooseRoomSuggestions(state, sources, summary);
  assert.equal(result.length, 3);
  assert.ok(!ids(result).includes(tracks[1].id));
  assert.ok(ids(result).includes(tracks[3].id));
  assert.ok(ids(result).includes(tracks[2].id));
});

test('artist entry from a player seed issues one queue receipt including matched secondary sources', async t => {
  const lead = { ...tracks[0], artist:'甲', title:'共同作品', duration:201 };
  const duet = { ...lead, platform:'qq', id:'qq:0123456789ABCD', sourceId:'0123456789ABCD', title:'另一首' };
  const f = await fixture(t, {
    availableTracks:[lead],
    searchTracks:async (query, options) => {
      assert.equal(query, '甲');
      assert.equal(options.kind, 'artist');
      assert.equal(options.platform, 'qq');
      return { items:[{platform:'qq', title:'甲', id:'000qqABC123456'}] };
    },
    readMusicPage:async ({ view, platform, id, seed }) => {
      assert.equal(view, 'artist');
      if (platform === 'netease') {
        assert.equal(seed.id, lead.id);
        return {title:'甲',tracks:[lead],albums:[{title:'唱片一',id:'92'}]};
      }
      assert.equal(id, '000qqABC123456');
      return {title:'甲',tracks:[duet],albums:[{title:'唱片一',id:'002defghABCD01'},{title:'唱片二',id:'003defghABCD02'}]};
    },
  });
  const cookie = await f.login();
  await f.load(cookie);
  const response = await f.request('/api/music-page?space=solo&view=artist&trackId=' + lead.id, cookie);
  assert.equal(response.status, 200);
  const page = response.data;
  assert.deepEqual(page.platforms,['netease','qq']);
  assert.deepEqual(ids(page.tracks),[lead.id,duet.id]);
  assert.deepEqual(page.albums.map(row=>row.platform),['netease','qq']);
  const path = '/api/room?space=solo';
  const room = (await f.request(path, cookie)).data.room;
  const changed = await f.mutate(path,cookie,{ action:'play-catalog',pageId:page.pageId,trackId:duet.id,...intent(room) });
  assert.equal(changed.current.id,duet.id);
});
