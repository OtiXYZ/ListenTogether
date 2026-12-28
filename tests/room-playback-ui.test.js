import test from 'node:test';
import assert from 'node:assert/strict';
import { RoomClient, CATALOG } from '../public/room-client.js';
import { MobileShell } from '../public/mobile-shell.js';
import { roomTrackAdded, roomCanAdvance, roomPlaybackSettings } from '../public/room-playback.js';

const tracks = [1, 2, 3].map(n => ({ id: `netease:${n}`, sourceId: String(n), platform: 'netease', title: `歌曲${n}`, artist: '歌手', duration: 200, requestedBy: '听众' }));
const room = (changes = {}) => ({ revision: 1, playbackVersion: 1, current: tracks[0], queue: [tracks[1]], playing: true, position: 10, updatedAt: 100_000, votes: [], members: [], roomPlayback: { mode: 'random', pool: tracks, canNext: true }, ...changes });
const json = data => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } });
const options = { storage: null, clock: () => 100_000, pollInterval: 0, heartbeatInterval: 0, eventSourceFactory: null, eventTarget: null, visibilityTarget: null };

test('closing a foreground playback queue keeps the desktop queue rail open', async () => {
  const sheet = {
    open: true,
    classList: { contains: () => false, remove() {} },
    close() { this.open = false; },
    removeAttribute() {},
  };
  const ui = Object.assign(Object.create(MobileShell.prototype), {
    sheet, queueRailOpen: true,
    setQueueRail(open) { this.queueRailOpen = open; },
  });
  await ui.closeQueue();
  assert.equal(sheet.open, false);
  assert.equal(ui.queueRailOpen, true);
  await ui.closeQueue();
  assert.equal(ui.queueRailOpen, false);
});

test('room pool catalog and requester metadata refresh even when the next prepared track stays unchanged', async t => {
  let currentRoom = room();
  const client = new RoomClient({ ...options, fetchImpl: async () => json({ user: { username: '听众' }, room: currentRoom, playlists: [], favorites: [], history: [], serverTime: 100_000 }) });
  t.after(() => client.disconnect());
  await client.connect();
  assert.equal(client.getState().roomPlayback.pool.length, 3);
  assert.equal(client.getPlaybackState().queue.length, 1, 'audio should preload the prepared draw, not every pool item');
  assert.equal(CATALOG.find(track => track.id === tracks[2].id).requestedBy, '听众');
  currentRoom = room({ revision: 2, roomPlayback: { mode: 'random', pool: [tracks[0], tracks[1], { ...tracks[2], title: '更新后的歌曲', requestedBy: '朋友' }], canNext: true } });
  await client.refresh();
  assert.equal(CATALOG.find(track => track.id === tracks[2].id).title, '更新后的歌曲');
  assert.equal(client.getState().requestedBy[tracks[2].id], '朋友');
  const copy = client.getState();
  copy.roomPlayback.pool.splice(0);
  assert.equal(client.getState().roomPlayback.pool.length, 3, 'UI copies must not mutate room state');
});

test('room playback mode uses a room action and rejects an invalid mode before making a request', async t => {
  const posts = [];
  const client = new RoomClient({ ...options, fetchImpl: async (_path, init) => {
    if (init.method === 'POST') posts.push(JSON.parse(init.body));
    return json({ user: { username: '听众' }, room: room(), playlists: [], favorites: [], history: [], serverTime: 100_000 });
  } });
  t.after(() => client.disconnect());
  await client.connect();
  await client.setRoomPlaybackMode('random');
  await client.setRoomPlaybackMode('fair-random');
  await client.setRoomPlaybackMode('weighted-random');
  await client.setRoomPlaybackMode('balanced-random');
  assert.deepEqual(posts, [
    { action: 'room-playback-mode', mode: 'random' },
    { action: 'room-playback-mode', mode: 'fair-random' },
    { action: 'room-playback-mode', mode: 'weighted-random' },
    { action: 'room-playback-mode', mode: 'balanced-random' },
  ]);
  await assert.rejects(client.setRoomPlaybackMode('shuffle'), { code: 'INVALID_ROOM_MODE' });
  assert.equal(posts.length, 4);
});

function shell(changes = {}) {
  const state = { playbackScope: 'room', currentId: tracks[0].id, current: tracks[0], queue: [tracks[1].id], liked: [], user: { username: '听众' }, playlists: [], roomName: '测试房间', connected: true, roomPlayback: { mode: 'random', pool: tracks, canNext: true }, ...changes };
  return Object.assign(Object.create(MobileShell.prototype), {
    state, callbacks: {}, roomTabs: false, queuedIds: new Set(state.roomPlayback?.pool?.map(track => track.id) || state.queue), likedIds: new Set(),
    getTrack: id => tracks.find(track => track.id === id), getMembers: () => [], trackImage: () => '<img alt="">',
    renderRoomHeader: () => '', renderRoomHero: () => '', renderRoomMembers: () => '', renderRoomActivity: () => '',
  });
}

test('room member rows show the weak network badge only for current confirmed room state', () => {
  const ui = shell();
  const members = [{ id: '听众' }, { id: '普通成员' }, { id: '慢网成员', weakNetwork: true }];
  const render = () => MobileShell.prototype.renderRoomMembers.call(ui, members);
  assert.match(render(), /慢网成员<span class="ms-room-weak-network" title="房间连接较慢，缓冲后自动跟上">弱网<\/span>/);
  assert.equal((render().match(/ms-room-weak-network/g) || []).length, 1);
  ui.state.connected = false;
  ui.state.recoveringSync = true;
  assert.match(render(), /正在恢复同步/);
  assert.doesNotMatch(render(), /ms-room-weak-network/);
});

test('random room shows the editable entire pool, including current and unprepared songs', () => {
  const ui = shell({ queue: [tracks[2].id] });
  const html = ui.renderRoom();
  assert.match(html, /点歌池 <span>3<\/span>/);
  for (const track of tracks) assert.match(html, new RegExp(`data-ms-queued-id="${track.id}"`));
  assert.match(html, /随机下一首：<strong>歌曲3<\/strong>/);
  assert.match(html, /按点歌先后展示/);
  assert.match(ui.trackRow(tracks[0].id, 0, { queued: true }), /class="ms-room-pool-status">当前歌曲/);
  assert.match(ui.trackRow(tracks[2].id, 2, { queued: true }), /class="ms-room-pool-status">随机下一首/);
  assert.doesNotMatch(ui.trackRow(tracks[1].id, 1, { queued: true }), /class="ms-room-pool-status"/);
  assert.doesNotMatch(html, /class="ms-track-index">\d+/);
  assert.match(html, /aria-label="从点歌池移除：歌曲1"/);
  assert.match(html, /播完或投票切歌后自动移除/);
  assert.doesNotMatch(html, /歌曲保留在池中/);
  assert.doesNotMatch(html, /接下来播放 <span>1/);
});

test('only pool membership blocks additions; removed current songs can be added back', () => {
  const ui = shell({ roomPlayback: { mode: 'random', pool: [tracks[1]], canNext: true } });
  assert.equal(roomTrackAdded(ui.state, tracks[0].id), false);
  assert.equal(roomTrackAdded(ui.state, tracks[1].id), true);
  assert.match(ui.trackRow(tracks[0].id, 0), /data-ms-action="add"[^>]*aria-label="加入点歌池：歌曲1"/);
  assert.doesNotMatch(ui.trackRow(tracks[0].id, 0), /data-ms-action="add"[^>]*disabled/);
  assert.match(ui.trackRow(tracks[1].id, 1), /data-ms-action="add"[^>]*disabled[^>]*aria-label="已在点歌池/);
  const sequential = shell({ roomPlayback: { mode: 'sequential', pool: [], canNext: true } });
  assert.equal(roomTrackAdded(sequential.state, tracks[0].id), true);
  assert.match(sequential.renderRoom(), /接下来播放 <span>1<\/span>/);
  assert.match(sequential.renderRoom(), /class="ms-track-index">01<\/span>/);
  assert.doesNotMatch(sequential.renderRoom(), /data-ms-queued-id="netease:3"/);
});

test('room settings and next availability distinguish pool mode from solo playback', () => {
  assert.match(roomPlaybackSettings('random'), /name="roomPlaybackMode" value="random" checked/);
  assert.match(roomPlaybackSettings('random'), /播过自动移除/);
  assert.doesNotMatch(roomPlaybackSettings('random'), /池内歌曲会保留/);
  assert.match(roomPlaybackSettings(), /value="sequential" checked/);
  const fair = roomPlaybackSettings('fair-random');
  assert.match(fair, /value="fair-random" checked/);
  assert.equal(fair.match(/ checked/g).length, 1);
  assert.match(fair, /每首歌机会相同/);
  assert.match(fair, /每人每轮一首/);
  assert.deepEqual([...fair.matchAll(/<strong>([^<]+)<\/strong>/g)].map(match => match[1]),
    ['按点歌顺序播放', '随机播放', '公平随机', '加权随机', '均衡随机']);
  for (const mode of ['fair-random', 'weighted-random', 'balanced-random']) {
    const html = roomPlaybackSettings(mode);
    assert.equal(html.match(/ checked/g).length, 1);
    assert.ok(html.includes(`value="${mode}" checked`));
    const ui = shell({ roomPlayback: { mode, pool: tracks, canNext: true } });
    assert.match(ui.renderRoom(), /点歌池 <span>3<\/span>/);
    assert.equal(roomTrackAdded(ui.state, tracks[2].id), true);
  }
  assert.equal(roomCanAdvance({ queue: ['a'], roomPlayback: { canNext: false } }), false);
  assert.equal(roomCanAdvance({ queue: [], roomPlayback: { canNext: true } }), true);
  assert.equal(roomTrackAdded({ playbackScope: 'solo', currentId: 'a', queue: ['b'], roomPlayback: { mode: 'random', pool: [{ id: 'c' }] } }, 'c'), false);
});

test('consumed songs disappear from the pool and the last current song has no next draw', () => {
  const ui = shell({ currentId: tracks[1].id, current: tracks[1], queue: [tracks[2].id],
    roomPlayback: { mode: 'random', pool: [tracks[1], tracks[2]], canNext: true } });
  assert.doesNotMatch(ui.renderRoom(), /data-ms-queued-id="netease:1"/);
  assert.equal(roomTrackAdded(ui.state, tracks[0].id), false, 'a consumed song can be requested again');
  const last = shell({ queue: [], roomPlayback: { mode: 'random', pool: [tracks[0]], canNext: false } });
  assert.equal(roomCanAdvance(last.state), false);
  assert.doesNotMatch(last.renderRoomPoolNote(), /下一首：/);
  const empty = shell({ queue: [], playing: false, roomPlayback: { mode: 'random', pool: [], canNext: false } });
  assert.match(empty.renderRoom(), /点歌池还是空的/);
  assert.doesNotMatch(empty.renderRoom(), /data-ms-queued-id=/);
});

test('home discoveries follow pool membership while allowing a removed current song back in', () => {
  const ui = shell({ roomPlayback: { mode: 'random', pool: [tracks[2]], canNext: true } });
  ui.header = () => '';
  ui.recommendations = [];
  ui.discoveries = { tracks: [tracks[0], tracks[2]] };
  const html = ui.renderHome();
  assert.match(html, /data-ms-action="add" data-ms-id="netease:1"\s+aria-label="点歌：歌曲1"\s*>/);
  assert.match(html, /data-ms-action="add" data-ms-id="netease:3"\s+aria-label="点歌：歌曲3" disabled/);
});

test('a solo client cannot mutate room playback mode', async () => {
  let requests = 0;
  const client = new RoomClient({ ...options, soloFirst: true, fetchImpl: async () => { requests++; throw new Error('should not request'); } });
  await assert.rejects(client.setRoomPlaybackMode('random'), { code: 'ROOM_REQUIRED' });
  assert.equal(requests, 0);
  client.disconnect();
});

test('room suggestions hide stale loads, use the actual random pool and only add on click', async () => {
  const { RoomSuggestions } = await import('../public/room-suggestions.js');
  const pending = [];
  let refreshes = 0;
  const suggestions = new RoomSuggestions(signal => new Promise(resolve => pending.push({ signal, resolve })), () => refreshes++);
  const state = { playbackScope: 'room', joinedRoom: { id: 'first' }, scopeVersion: 1, connected: true,
    currentId: tracks[0].id, queue: [tracks[1].id], roomPlayback: { mode: 'random', pool: tracks } };
  suggestions.update(state, true);
  assert.equal(pending.length, 0, 'the prepared draw is one track even when the pool has two pending');
  state.roomPlayback.pool = tracks.slice(0, 2);
  suggestions.update(state, false);
  assert.equal(pending.length, 0, 'background tabs are quiet');
  suggestions.update(state, true);
  suggestions.update(state, true);
  assert.equal(pending.length, 1);
  suggestions.update({ ...state, joinedRoom: { id: 'second' } }, true);
  assert.ok(pending[0].signal.aborted);
  const result = { suggestionId: 'new', tracks: [{ ...tracks[2], reason: '同频精选' }] };
  pending[0].resolve({ ...result, suggestionId: 'old' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(suggestions.result, null);
  pending[1].resolve(result);
  await new Promise(resolve => setImmediate(resolve));
  const ui = shell();
  ui.roomSuggestions = suggestions;
  assert.match(ui.renderRoom(), /同频精选/);
  assert.match(ui.renderRoom(), /data-ms-action="add-room-suggestion" data-ms-id="netease:3" data-suggestion-id="new"/);
  suggestions.update({ ...state, playbackScope: 'solo', joinedRoom: null }, true);
  assert.doesNotMatch(ui.renderRoom(), /data-ms-action="add-room-suggestion"/);
  assert.equal(refreshes, 1);
});
