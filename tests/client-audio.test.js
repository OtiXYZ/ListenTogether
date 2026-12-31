import test from 'node:test';
import assert from 'node:assert/strict';
import { RoomClient, CATALOG, MEMBERS, ApiError, apiRequest, clearSessionVolume } from '../public/room-client.js';
import { AudioPlayer, formatAudioQuality, audioQualityExplanation, updateAudioQualitySelect, AUDIO_QUALITY_STORAGE_KEY } from '../public/audio-player.js';
import { LOUDNESS_STORAGE_KEY } from '../public/loudness.js';
import { MobileShell } from '../public/mobile-shell.js';

const track = { id: 'netease:1', platform: 'netease', sourceId: '1', title: 'Test', artist: 'Artist', duration: 100 };
const track2 = { ...track, id: 'qq:second', platform: 'qq', sourceId: 'second', title: 'Second' };
const room = (changes = {}) => ({ revision: 1, roomName: 'A room', current: track, queue: [track2], playing: false, position: 10, updatedAt: 100_000, votes: [], members: [{ id: '叶舟', name: '叶舟' }], threshold: 1, ...changes });
const bootstrap = (changes = {}) => ({ user: { username: '叶舟' }, room: room(), playlists: [{ id: 'pl1', tracks: [track, track2] }], favorites: [], history: [], serverTime: 100_000, ...changes });
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
const flush = async () => { await new Promise(resolve => setImmediate(resolve)); };
const scopedSnapshot = (data, roomId = null) => ({ ...data, playbackScope: roomId ? 'room' : 'solo', ...(roomId ? { roomId } : {}) });

test('a room join 401 does not sign out a session that still belongs to the same listener', async t => {
  for (const scenario of ['join-rejected', 'snapshot-rejected-once', 'snapshot-rejected-twice', 'session-expired']) {
    await t.test(scenario, async t => {
      const roomId = '5661d25c-6159-4e97-bf0c-7cba4068358c';
      const rejected = () => json({ error: { code: 'unauthorized' } }, 401);
      let joins = 0, snapshots = 0, sessionReads = 0;
      const client = new RoomClient({ soloFirst: true, storage: null, diagnostics: null, pollInterval: 0,
        fetchImpl: async path => {
          const url = new URL(path, 'https://listen.test');
          if (url.pathname === '/api/bootstrap') return json(scopedSnapshot(bootstrap()));
          if (url.pathname === '/api/spaces') {
            joins++;
            return ['join-rejected', 'session-expired'].includes(scenario)
              ? rejected() : json({ room: { id: roomId, name: '测试房间' } });
          }
          if (url.pathname === '/api/session') {
            sessionReads++;
            return json({ user: scenario === 'session-expired' ? null : bootstrap().user });
          }
          if (url.pathname === '/api/room') {
            if (url.searchParams.get('space') === 'solo') return json(scopedSnapshot(bootstrap()));
            snapshots++;
            return snapshots === 1 || scenario === 'snapshot-rejected-twice'
              ? rejected() : json(scopedSnapshot(bootstrap(), roomId));
          }
          assert.fail(`Unexpected request: ${path}`);
        },
      });
      t.after(() => client.disconnect());
      await client.connect();
      const attempt = client.joinRoom('test-room');
      if (scenario === 'snapshot-rejected-once') await attempt;
      else await assert.rejects(attempt, { status: scenario === 'session-expired' ? 401 : 409 });
      assert.equal(joins, 1, 'room join is never replayed');
      assert.equal(sessionReads, 1);
      const state = client.getState();
      assert.equal(state.user?.username, scenario === 'session-expired' ? undefined : '叶舟');
      assert.equal(state.connected, scenario !== 'session-expired');
      assert.equal(state.playbackScope, scenario === 'snapshot-rejected-once' ? 'room' : 'solo');
      assert.equal(snapshots, scenario.startsWith('snapshot-') ? 2 : 0);
    });
  }
});

test('opening a room may repeat a dropped snapshot once, never a membership change', async t => {
  for (const scenario of ['join', 'create', 'resume', 'manual', 'cancel', 'budget', 'slow', 'revoked', 'taken', 'auth', 'post']) {
    await t.test(scenario, async t => {
      const entry = { id: '5661d25c-6159-4e97-bf0c-7cba4068358c', name: '测试房间' };
      const operations = [], snapshots = [];
      let now = 0;
      const client = new RoomClient({
        soloFirst: true, storage: null, sessionStorage: null, diagnostics: null, pollInterval: 0,
        requestTimeout: 1000, monotonicClock: () => now,
        fetchImpl: async (path, { method, signal, body }) => {
          const u = new URL(path, 'https://listen.test');
          if (u.pathname === '/api/bootstrap' || u.searchParams.get('space') === 'solo') return json(scopedSnapshot(bootstrap()));
          if (u.pathname === '/api/session') return json({ user: bootstrap().user });
          if (u.pathname === '/api/spaces') {
            operations.push(method === 'POST' ? JSON.parse(body).action : 'resume');
            if (scenario === 'post') throw new TypeError('lost membership response');
            return json({ room: entry });
          }
          assert.equal(u.pathname, '/api/room');
          assert.equal(u.searchParams.get('roomId'), entry.id);
          assert.equal(method, 'GET');
          snapshots.push(u.searchParams.get('observe'));
          if (snapshots.length === 1) {
            if (scenario === 'budget') now = 900;
            throw new TypeError('connection reset');
          }
          if (snapshots.length === 2) {
            if (scenario === 'manual') throw new TypeError('still offline');
            if (scenario === 'taken') return json({ error: { code: 'space-active-elsewhere' } }, 409);
            if (scenario === 'revoked') return json({ error: { code: 'space-room-unavailable' } }, 409);
            if (scenario === 'auth') return json({ error: { code: 'unauthorized' } }, 401);
            if (scenario === 'slow') return new Promise((_, reject) => signal.addEventListener('abort',
              () => reject(new DOMException('expired', 'AbortError')), { once: true }));
          }
          return json(scopedSnapshot(bootstrap({ room: room({ current: track2 }) }), entry.id));
        },
      });
      t.after(() => client.disconnect());
      await client.connect();
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const pending = scenario === 'create' ? client.createRoom({ code: 'demo', name: entry.name })
        : scenario === 'resume' ? client.resumeRoom() : client.joinRoom('demo');
      const result = pending.then(state => ({ state }), error => ({ error }));
      await flush();
      assert.deepEqual(snapshots, scenario === 'post' ? [] : [null], 'no immediate replay');
      if (scenario === 'cancel') client.disconnect();
      now += 200;
      t.mock.timers.tick(200);
      await flush();
      if (scenario === 'slow') {
        now += 800;
        t.mock.timers.tick(800);
      }
      const { state, error } = await result;
      assert.deepEqual(operations, [scenario === 'create' || scenario === 'resume' ? scenario : 'join']);
      if (scenario === 'post' || scenario === 'cancel' || scenario === 'budget') {
        assert.equal(error.code, scenario === 'cancel' ? 'SESSION_CHANGED' : 'NETWORK_ERROR');
        assert.deepEqual(snapshots, scenario === 'post' ? [] : [null]);
        return;
      }
      assert.deepEqual(snapshots, [null, '1']);
      if (scenario === 'manual') {
        assert.equal(error.code, 'NETWORK_ERROR');
        assert.equal(client.getState().connected, false);
        const restored = await client.resumeRoom();
        assert.ok(restored.connected && restored.roomJoined);
        assert.equal(restored.currentId, track2.id);
        assert.deepEqual(operations, ['join', 'resume']);
        assert.deepEqual(snapshots, [null, '1', null]);
        return;
      }
      if (scenario === 'taken' || scenario === 'slow') {
        assert.equal(error.code, scenario === 'taken' ? 'space-active-elsewhere' : 'NETWORK_ERROR');
        assert.equal(client.getState().connected, false);
        return;
      }
      if (scenario === 'auth' || scenario === 'revoked') {
        assert.equal(error.code, scenario === 'auth' ? 'SPACE_AUTH_RETRY' : 'space-room-unavailable');
        assert.ok(client.getState().user);
        assert.equal(client.getState().roomJoined, false);
        return;
      }
      assert.ok(state.connected && state.roomJoined && !state.scopeChanging);
      assert.equal(state.currentId, track2.id);
    });
  }
});

test('an empty room is readable before connect and after an empty bootstrap', async () => {
  const client = new RoomClient({
    fetchImpl: async () => json(bootstrap({ room: room({ current: null, queue: [], position: 0 }), playlists: [] })),
    clock: () => 100_000, storage: null, pollInterval: 0,
  });
  assert.equal(client.getState().currentId, null);
  assert.equal(client.getState().elapsed, 0);
  assert.deepEqual(client.getState().queue, []);
  await client.connect();
  assert.equal(client.getState().currentId, null);
  assert.equal(client.getState().elapsed, 0);
  assert.deepEqual(CATALOG, []);
  client.tick();
  assert.equal(client.getExpectedPosition(), 0);
  client.disconnect();
});

test('unchanged room heartbeats preserve catalog entries while library and metadata changes rebuild them', async () => {
  const client = new RoomClient({ fetchImpl: async () => json(bootstrap()), clock: () => 100_000,
    storage: null, pollInterval: 0, eventSourceFactory: null });
  try {
    await client.connect();
    const first = CATALOG[0];
    client._applyRoom(room(), 100_001);
    assert.equal(CATALOG[0], first);
    client._applyRoom(room({ revision: 2, position: 20 }), 100_002);
    assert.equal(CATALOG[0], first, 'timeline-only updates keep song metadata');
    client._applyRoom(room({ revision: 3, current: { ...track, title: 'Updated' } }), 100_003);
    assert.equal(CATALOG.find(item => item.id === track.id).title, 'Updated');
    client._applyBootstrap(bootstrap({ room: room({ revision: 3, current: { ...track, title: 'Updated' } }),
      playlists: [{ id: 'new', tracks: [{ ...track2, id: 'qq:new', sourceId: 'new' }] }], serverTime: 100_004 }));
    assert.ok(CATALOG.some(item => item.id === 'qq:new'));
  } finally { client.disconnect(); }
});

test('client keeps server state separate from device preferences and observed media time', async () => {
  let now = 100_000;
  const saved = new Map();
  const storage = { getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value) };
  const client = new RoomClient({ fetchImpl: async () => json(bootstrap({ room: room({ playing: true }) })), clock: () => now, storage, pollInterval: 0 });
  await client.connect();
  assert.equal(CATALOG.length, 2);
  assert.equal(MEMBERS[0].id, '叶舟');
  assert.equal(client.getState().elapsed, 10);
  now += 3000;
  client.tick();
  assert.equal(client.getExpectedPosition(), 13);
  client.setAudioPosition(11.3, { trackId: track.id });
  assert.equal(client.getState().elapsed, 11.3);
  assert.equal(client.getState().expectedPosition, 13);
  client.setAudioPosition(0, { trackId: track.id, active: false });
  assert.equal(client.getState().outputElapsed, 11.3);
  assert.equal(client.getState().expectedPosition, 13);
  client.setVolume(0);
  client.toggleMute();
  assert.equal(client.getState().volume, .65);
  assert.equal(client.getState().muted, false);
  const preferences = JSON.parse([...saved.values()][0]);
  assert.deepEqual(Object.keys(preferences).sort(), ['muted', 'volume']);
  client.disconnect();
});

test('player settings preserve saved volume and restore temporary volume for the same session only', () => {
  let saved = JSON.stringify({ volume: .42, muted: true });
  const storage = { getItem: () => saved, setItem: (_key, value) => { saved = value; } };
  const values = new Map();
  const sessionStorage = {
    getItem: key => values.get(key),
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  };
  const makeClient = () => new RoomClient({ storage, sessionStorage, diagnostics: null });
  const client = makeClient();
  assert.equal(client.getState().defaultVolume, .42);
  assert.equal(client.getState().volume, .42);
  assert.equal(client.getState().muted, true);
  assert.equal(client.getState().showVolumeSlider, false);
  assert.equal(client.getState().showDockGradient, true);

  client.setVolumeSliderVisible(false);
  client.setDefaultVolume(.3);
  assert.equal(client.getState().volume, .3);
  assert.equal(client.getState().muted, true);
  client.setVolume(.75);
  assert.equal(client.getState().volume, .75);
  assert.equal(client.getState().defaultVolume, .3);

  const refreshed = makeClient();
  assert.equal(refreshed.getState().volume, .75);
  assert.equal(refreshed.getState().defaultVolume, .3);
  refreshed.setVolume(0);
  const silent = makeClient();
  assert.equal(silent.getState().volume, 0);
  silent.toggleMute();
  assert.equal(silent.getState().volume, .75);
  assert.equal(makeClient().getState().volume, .75);

  clearSessionVolume(sessionStorage);
  const reopened = makeClient();
  assert.equal(reopened.getState().volume, .3);
  assert.equal(reopened.getState().muted, false);
  assert.equal(reopened.getState().showVolumeSlider, false);
  reopened.setDefaultVolume(0);
  reopened.setVolumeSliderVisible(true);
  const quiet = makeClient();
  assert.equal(quiet.getState().volume, 0);
  assert.equal(quiet.getState().showVolumeSlider, true);
  assert.equal(quiet.setDefaultVolume(NaN).ok, false);
  assert.equal(quiet.getState().defaultVolume, 0);
});

test('stale room responses cannot undo a newer revision and mutation errors do not change state', async () => {
  let response = bootstrap();
  const client = new RoomClient({ fetchImpl: async () => json(response), clock: () => 100_000, storage: null, pollInterval: 0 });
  await client.connect();
  response = { room: room({ revision: 4, queue: [] }), serverTime: 100_000 };
  await client.removeTrack(track2.id);
  response = { room: room({ revision: 2 }), serverTime: 100_000 };
  await client.voteSkip();
  assert.equal(client.getState().revision, 4);
  assert.deepEqual(client.getState().queue, []);
  client._fetch = async () => json({ error: { code: 'ALREADY_VOTED', message: '已经投过票' } }, 409);
  await assert.rejects(client.voteSkip(), error => error.code === 'ALREADY_VOTED' && error.status === 409);
  assert.equal(client.getState().revision, 4);
  client.disconnect();
});

test('room metadata overrides imported copies and unauthorized polling hands auth teardown to the app', async () => {
  const states = [];
  const errors = [];
  const client = new RoomClient({
    fetchImpl: async () => json(bootstrap({ room: room({ current: { ...track, requestedBy: '柠七' } }) })),
    clock: () => 100_000, storage: null, pollInterval: 0, onError: error => errors.push(error),
  });
  client.subscribe(state => states.push(state));
  await client.connect();
  assert.equal(CATALOG.find(item => item.id === track.id).requestedBy, '柠七');
  states.length = 0;
  client._fetch = async () => json({ error: { code: 'unauthorized', message: '请重新登录' } }, 401);
  await client._poll();
  assert.equal(states.length, 0);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].status, 401);
  assert.equal(client.getState().user, null);
  assert.equal(client.getState().connected, false);
});

test('all body-less mutations send JSON and resolve API requests only JSON URL metadata', async () => {
  let observed;
  await apiRequest('/api/logout', { method: 'POST', fetchImpl: async (path, init) => { observed = { path, ...init }; return json({ ok: true }); } });
  assert.equal(observed.headers['Content-Type'], 'application/json');
  assert.equal(observed.body, '{}');
  assert.equal(observed.credentials, 'same-origin');
  await assert.rejects(apiRequest('https://somewhere.example/audio.mp3'), ApiError);
});

class FakeAudio extends EventTarget {
  constructor() { super(); this.preload = ''; this.readyState = 1; this.currentTime = 0; this.duration = 100; this.paused = true; this.ended = false; this.volume = 1; this.muted = false; this.src = ''; this.error = null; this.plays = 0; this.rejectPlay = null; }
  play() { ++this.plays; if (this.rejectPlay) return Promise.reject(this.rejectPlay); this.paused = false; return Promise.resolve(); }
  pause() { this.paused = true; }
  load() {}
  removeAttribute(name) { if (name === 'src') this.src = ''; }
}

test('solo-first playback resets the audio source across explicit room navigation, even for the same track', async () => {
  const roomId = '5661d25c-6159-4e97-bf0c-7cba4068358c';
  const streams = [];
  const paths = [];
  const actions = [];
  let membership = { id: roomId, name: '口令房间' };
  let pendingPoll;
  let pendingHistory;
  let staleRoomResolve;
  let soloRoom = room({ playbackVersion: 1, members: [], queue: [] });
  const roomSnapshot = () => room({ roomName: membership.name, playbackVersion: 1 });
  const client = new RoomClient({ soloFirst: true, storage: null, pollInterval: 0, clock: () => 100_000,
    fetchImpl: (path, options) => {
      paths.push(path);
      const url = new URL(path, 'http://localhost');
      const scope = url.searchParams.get('space');
      if (url.pathname === '/api/spaces') {
        const action = options.body && JSON.parse(options.body);
        if (action?.action === 'join' && action.code !== 'correct-code') return json({ error: { code: 'invalid-room-code' } }, 404);
        if (action?.action === 'leave') membership = null;
        return json({ room: membership });
      }
      assert.ok(['solo', 'room'].includes(scope));
      assert.equal(url.searchParams.get('roomId'), scope === 'room' ? roomId : null);
      if (url.pathname === '/api/bootstrap') return json(scopedSnapshot(bootstrap({ room: soloRoom })));
      if (url.pathname === '/api/resolve') return scope === 'room' && staleRoomResolve
        ? staleRoomResolve : json({ url: `https://m10.music.126.net/${scope}.mp3`, kind: 'full' });
      if (url.pathname === '/api/history') return pendingHistory;
      assert.equal(url.pathname, '/api/room');
      if (options.method === 'POST') {
        const action = JSON.parse(options.body);
        actions.push(action);
        soloRoom = action.action === 'select' ? room({ revision: 2, current: track2, members: [] }) : soloRoom;
      }
      if (scope === 'solo' && pendingPoll) return pendingPoll;
      return json(scopedSnapshot({ room: scope === 'solo' ? soloRoom : roomSnapshot(), serverTime: 100_000 }, url.searchParams.get('roomId')));
    },
    eventSourceFactory: url => {
      const source = new EventTarget();
      source.url = url;
      source.close = () => { source.closed = true; };
      streams.push(source);
      return source;
    },
  });
  const audio = new FakeAudio();
  const player = new AudioPlayer(client, { audio, syncInterval: 0 });
  const states = [];
  client.subscribe(state => states.push(state));
  try {
    const initial = await client.connect();
    await flush();
    assert.equal(initial.playbackScope, 'solo');
    assert.equal(initial.roomJoined, false);
    assert.deepEqual(paths, ['/api/bootstrap?space=solo', '/api/resolve?trackId=netease%3A1&quality=auto&space=solo']);
    assert.equal(streams[0].url, '/api/room/events?space=solo');
    assert.equal(audio.src, 'https://m10.music.126.net/solo.mp3');
    assert.equal(initial.user.username, '叶舟');
    client.setVolume(.27);
    await assert.rejects(client.joinRoom('wrong-code'), { code: 'invalid-room-code' });
    assert.equal(audio.src, 'https://m10.music.126.net/solo.mp3');

    let settlePoll;
    pendingPoll = new Promise(resolve => { settlePoll = resolve; });
    const stale = client.refresh();
    assert.equal(paths.at(-1), '/api/room?space=solo&observe=1');
    let settleHistory;
    pendingHistory = new Promise(resolve => { settleHistory = resolve; });
    audio.dispatchEvent(new Event('ended'));
    assert.ok(paths.some(path => path.startsWith('/api/history?space=solo')));
    const joined = await client.joinRoom('correct-code');
    assert.deepEqual(joined.joinedRoom, membership);
    assert.equal(joined.playbackScope, 'room');
    assert.equal(joined.roomJoined, true);
    assert.deepEqual(joined.playlists, initial.playlists);
    assert.equal(joined.volume, .27);
    assert.ok(states.some(state => state.scopeChanging && !state.currentId));
    assert.equal(streams[1].url, `/api/room/events?space=room&roomId=${roomId}`);
    assert.equal(streams[0].closed, true);
    await flush();
    assert.equal(audio.src, 'https://m10.music.126.net/room.mp3');

    // A delayed old HTTP response and an already queued callback from the old stream cannot repaint the room.
    pendingPoll = null;
    settlePoll(json({ room: room({ revision: 99, current: track2 }), serverTime: 900_000 }));
    settleHistory(json({ history: [track] }));
    await stale;
    streams[0].dispatchEvent(new MessageEvent('room', { data: JSON.stringify({ room: room({ revision: 97, current: track2 }) }) }));
    assert.equal(client.getState().currentId, track.id);
    assert.equal(audio.src, 'https://m10.music.126.net/room.mp3');

    const shell = Object.assign(Object.create(MobileShell.prototype), {
      tab: 'room', media: { matches: true }, state: client.getState(), pending: new Set(),
      root: { isConnected: true, querySelector: () => null },
      sheet: { contains: () => false },
      callbacks: {
        onSoloHome: () => client.goSolo(),
        onRoomResume: () => client.resumeRoom(),
        onRoomLeave: () => client.leaveRoom(),
        onError: assert.fail,
      },
      update(state) { this.state = state; },
      scrollTop() {}, animateHomePage() {}, ownsHomeFeedHistory: () => false,
    });
    client.subscribe(state => shell.update(state));
    const requestCount = paths.length;
    const assertRoomPlayback = () => {
      assert.equal(shell.state.playbackScope, 'room');
      assert.equal(shell.state.scopeVersion, joined.scopeVersion);
      assert.equal(shell.state.currentId, track.id);
      assert.deepEqual(shell.state.queue, [track2.id]);
      assert.equal(audio.src, 'https://m10.music.126.net/room.mp3');
      assert.equal(paths.length, requestCount, 'navigation must not open another playback scope');
      assert.equal(streams.length, 2, 'navigation must keep the room event stream');
      assert.notEqual(streams[1].closed, true);
    };
    for (const tab of ['home', 'library', 'me', 'room', 'home']) {
      await shell.selectTab(tab);
      assert.equal(shell.tab, tab);
      assertRoomPlayback();
    }
    shell.openHomeFeed('chart', false);
    assert.equal(shell.activeHomeFeed, 'chart');
    assertRoomPlayback();
    assert.equal(shell.goBack(), true);
    assert.equal(shell.activeHomeFeed, null);
    assertRoomPlayback();

    assert.equal((await client.goSolo()).playbackScope, 'solo');
    let settleResolve;
    staleRoomResolve = new Promise(resolve => { settleResolve = resolve; });
    assert.equal((await client.resumeRoom()).roomJoined, true);
    assert.equal(audio.src, '');
    await shell.selectTab('room');
    const leaveButton = { dataset: { msAction: 'room-leave' }, setAttribute() {}, removeAttribute() {} };
    await shell.handleClick({ target: { closest: () => leaveButton }, stopPropagation() {} });
    assert.equal(shell.state.roomJoined, false);
    assert.equal(shell.state.playbackScope, 'solo');
    assert.equal(shell.state.currentId, initial.currentId);
    assert.deepEqual(shell.state.queue, initial.queue, 'explicit leave restores the personal queue');
    assert.equal(shell.state.elapsed, initial.elapsed);
    settleResolve(json({ url: 'https://m10.music.126.net/stale-private-source.mp3', kind: 'full' }));
    await flush();
    assert.equal(audio.src, 'https://m10.music.126.net/solo.mp3');
    assert.equal((await client.resumeRoom()).roomJoined, false);
    await client.selectSoloTrack(track2.id);
    await client.skipSoloTrack();
    assert.deepEqual(actions, [
      { action: 'select', trackId: track2.id },
      { action: 'next', currentId: track2.id },
    ]);
    assert.equal(client.playbackPath('/api/lyrics?trackId=qq%3Asecond'), '/api/lyrics?trackId=qq%3Asecond&space=solo');
  } finally { player.destroy(); client.disconnect(); }
});

test('a revoked room stream returns to solo without clearing the account', async () => {
  const streams = [];
  const errors = [];
  const member = { id: '5661d25c-6159-4e97-bf0c-7cba4068358c', name: '私人房间' };
  const client = new RoomClient({ soloFirst: true, storage: null, pollInterval: 0, clock: () => 100_000, onError: error => errors.push(error),
    fetchImpl: async path => {
      if (path === '/api/spaces') return json({ room: member });
      if (path === '/api/bootstrap?space=solo') return json(scopedSnapshot(bootstrap()));
      const roomId = new URL(path, 'http://localhost').searchParams.get('roomId');
      return json(scopedSnapshot({ room: room({ roomName: roomId ? member.name : '独听' }), serverTime: 100_000 }, roomId));
    },
    eventSourceFactory: () => {
      const source = new EventTarget();
      source.close = () => { source.closed = true; };
      streams.push(source);
      return source;
    },
  });
  try {
    await client.connect();
    await client.resumeRoom();
    streams[1].dispatchEvent(new MessageEvent('session-error', { data: JSON.stringify({ error: { code: 'space-room-unavailable' } }) }));
    await flush();
    assert.equal(streams[1].closed, true);
    assert.equal(client.getState().playbackScope, 'solo');
    assert.equal(client.getState().user.username, '叶舟');
    assert.equal(client.getState().connected, true);
    assert.equal(errors[0].code, 'space-room-unavailable');
  } finally { client.disconnect(); }
});

test('a tab displaced by another tab does not compete for the same session through background polls', async () => {
  const visible = new EventTarget();
  const streams = [];
  const requests = [];
  const errors = [];
  const membership = { id: '5661d25c-6159-4e97-bf0c-7cba4068358c', name: '私人房间' };
  const client = new RoomClient({ soloFirst: true, storage: null, pollInterval: 0, visibilityTarget: visible, onError: error => errors.push(error),
    fetchImpl: async path => {
      requests.push(path);
      if (path === '/api/spaces') return json({ room: membership });
      return json(scopedSnapshot(bootstrap(), new URL(path, 'http://localhost').searchParams.get('roomId')));
    },
    eventSourceFactory: () => {
      const source = new EventTarget();
      source.close = () => { source.closed = true; };
      streams.push(source);
      return source;
    },
  });
  try {
    await client.connect();
    await client.resumeRoom();
    streams[1].dispatchEvent(new MessageEvent('session-error', { data: JSON.stringify({ error: { code: 'space-active-elsewhere' } }) }));
    assert.equal(streams[1].closed, true);
    assert.equal(client.getState().connected, false);
    assert.equal(client.getState().roomJoined, true);
    assert.deepEqual(errors, []);
    const count = requests.length;
    await client._poll();
    await client.refresh();
    assert.equal(requests.length, count);
    visible.dispatchEvent(new Event('visibilitychange'));
    await flush();
    assert.equal(requests[count], `/api/room?space=room&roomId=${membership.id}`);
    assert.equal(streams.length, 3);
    assert.equal(client.getState().connected, true);
    assert.equal(client.getState().roomJoined, true);
  } finally { client.disconnect(); }
});

test('a solo-first client refuses old-server and wrong-space snapshots before displaying playback', async () => {
  const streams = [];
  const joinedRoom = { id: '5661d25c-6159-4e97-bf0c-7cba4068358c', name: '当前房间' };
  const otherRoomId = '57d156ac-88d4-4f78-8355-e1eb92a7cbb5';
  let verified = false;
  const client = new RoomClient({ soloFirst: true, storage: null, pollInterval: 0,
    fetchImpl: async (path, options) => {
      if (path === '/api/spaces') return json({ room: joinedRoom });
      const roomId = new URL(path, 'http://localhost').searchParams.get('roomId');
      if (options.method === 'POST') return json(scopedSnapshot(bootstrap({ room: room({ current: track2 }) }), otherRoomId));
      return json(verified ? scopedSnapshot(bootstrap(), roomId) : bootstrap());
    },
    eventSourceFactory: () => {
      const source = new EventTarget();
      source.close = () => { source.closed = true; };
      streams.push(source);
      return source;
    },
  });
  try {
    await assert.rejects(client.connect(), { code: 'INVALID_RESPONSE' });
    assert.equal(client.getState().currentId, null);
    assert.equal(client.getState().user, null);
    assert.deepEqual(streams, []);
    verified = true;
    await client.connect();
    await client.joinRoom('valid-code');
    await assert.rejects(client.togglePlay(), { code: 'INVALID_RESPONSE' });
    assert.equal(client.getState().currentId, track.id);
    assert.equal(client.getState().connected, false);

    streams[1].dispatchEvent(new MessageEvent('room', { data: JSON.stringify(scopedSnapshot(bootstrap({ room: room({ revision: 99, current: track2 }) }), otherRoomId)) }));
    assert.equal(streams[1].closed, true);
    assert.equal(client.getState().currentId, track.id);
    assert.equal(client.getState().connected, false);
  } finally { client.disconnect(); }
});

class FakeClient {
  constructor(changes = {}) { this.state = { ...room(), currentId: track.id, elapsed: 10, expectedPosition: 10, volume: .4, muted: false, ...changes }; this.listeners = new Set(); this.calls = []; this.resolve = async () => ({ url: 'https://m10.music.126.net/song.mp3', kind: 'full' }); }
  getState() { return { ...this.state }; }
  subscribe(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  emit(changes) { this.state = { ...this.state, ...changes }; for (const listener of this.listeners) listener(this.getState()); }
  getExpectedPosition() { return this.state.expectedPosition; }
  setAudioPosition(seconds, options) { this.sample = { seconds, ...options }; }
  resolveTrack(id, options = {}) { this.calls.push(['resolve', id, options.quality]); return this.resolve(id, options); }
  async recordHistory(id) { this.calls.push(['history', id]); }
  async onEnded(id, revision) { this.calls.push(['ended', id, revision]); }
}

test('Android keeps the web decoder on disabled routes and does not forward untrusted URLs', async t => {
  const sent = [];
  const bridge = { postMessage(data) { sent.push(JSON.parse(data)); } };
  globalThis.TongpinSpatial = bridge;
  t.after(() => { delete globalThis.TongpinSpatial; });
  const client = new FakeClient();
  const web = new FakeAudio();
  const player = new AudioPlayer(client, { audio: web, syncInterval: 0, storage: null });
  t.after(() => player.destroy());
  bridge.onmessage({ data: 'disabled' });
  await flush();
  assert.equal(player.audio, web);
  assert.equal(web.src, 'https://m10.music.126.net/song.mp3');
  bridge.onmessage({ data: 'enabled' });
  client.resolve = async () => ({ url: 'https://m10.music.126.net.example.org/test.mp3', kind: 'full' });
  client.emit({ currentId: track2.id, current: track2 });
  await flush();
  assert.equal(web.src, 'https://m10.music.126.net.example.org/test.mp3');
  assert.deepEqual(sent, [{ action: 'watch' }]);
});

test('Android spatial route shares the transport clock and releases stale decoders on track changes', async t => {
  const commands = [];
  const bridge = { postMessage(data) {
    const message = JSON.parse(data);
    if (message.action === 'watch') this.onmessage({ data: 'enabled' });
    else commands.push(message);
  } };
  globalThis.TongpinSpatial = bridge;
  t.after(() => { delete globalThis.TongpinSpatial; });
  const client = new FakeClient({ playbackScope: 'solo', connected: true, expectedPosition: 0 });
  const web = new FakeAudio();
  const player = new AudioPlayer(client, { audio: web, syncInterval: 0, storage: null });
  t.after(() => player.destroy());
  await flush();
  assert.equal(commands[0].action, 'load');
  assert.equal(web.src, '');
  const id = commands[0].id;
  const receive = (event, ms = 0, serial = 0) => bridge.onmessage({ data: JSON.stringify({ id, event, ms, serial }) });
  receive('ready', 100000);
  assert.equal(player.audio.duration, 100);
  assert.equal(player.audio.paused, true);
  const decoder = player.audio;
  const playing = decoder.play();
  receive('playing');
  await playing;
  assert.equal(decoder.paused, false);
  decoder.currentTime = 30;
  decoder.currentTime = 60;
  receive('seeked', 30000, 1);
  assert.equal(decoder.seeking, true);
  receive('seeked', 60000, 2);
  assert.equal(decoder.seeking, false);
  assert.ok(Math.abs(decoder.currentTime - 60) < .1);
  decoder.muted = true;
  assert.equal(commands.at(-1).value, 0);
  decoder.pause();
  assert.equal(commands.at(-1).action, 'pause');
  const stale = bridge.onmessage;
  client.emit({ currentId: track2.id, current: track2 });
  await flush();
  assert.ok(commands.some(command => command.id === id && command.action === 'release'));
  const next = commands.find(command => command.action === 'load' && command.id !== id);
  assert.ok(next);
  stale({ data: JSON.stringify({ id, event: 'fallback' }) });
  assert.notEqual(player.audio, web);
  bridge.onmessage({ data: JSON.stringify({ id: next.id, event: 'fallback' }) });
  assert.equal(player.audio, web);
  assert.equal(web.src, next.url);
  assert.equal(player._spatial.active, null);
  assert.equal(client.calls.filter(([name]) => name === 'resolve').length, 2);
});

async function crossfadePair(t, changes = {}, reserve = 10) {
  const client = new FakeClient({ playbackScope: 'solo', soloOutput: 'local', scopeVersion: 1,
    playbackVersion: 4, connected: true, playing: true, queue: [track2.id], nextDuration: 100,
    expectedPosition: 95, ...changes });
  function decoder(time) {
    return Object.assign(new FakeAudio(), { readyState: 4, currentTime: time, playbackRate: 1,
      buffered: { length: 1, start: () => 0, end: () => time ? 100 : reserve } });
  }
  const audio = decoder(95);
  const incoming = decoder(0);
  const player = new AudioPlayer(client, { audio, syncInterval: 0, storage: null, createPreloadAudio: () => incoming });
  t.after(() => player.destroy());
  player.setCrossfade('4');
  await flush();
  audio.currentSrc = audio.src;
  audio.dispatchEvent(new Event('playing'));
  client.emit({});
  await flush();
  incoming.currentSrc = incoming.src;
  audio.currentTime = 96.2;
  client.emit({ expectedPosition: 96.2 });
  await flush();
  const move = delta => {
    audio.currentTime = 96.2 + delta;
    incoming.currentTime = delta;
    player._crossfade.tick();
  };
  return { player, client, audio, incoming, move };
}

test('A-B replay cancels an active crossfade and keeps the next decoder silent until released', async t => {
  const { player, audio, incoming } = await crossfadePair(t);
  assert.equal(player._crossfade.active, true);
  player.setSegmentLoop(true);
  assert.equal(incoming.paused, true);
  assert.equal(player._crossfade.active, false);
  assert.equal(audio.volume, .4);
  assert.equal(player._canCrossfade(player._readPlaybackState()), false);
  player.setSegmentLoop(false);
  assert.equal(player._canCrossfade(player._readPlaybackState()), true);
});

test('smart crossfade cancels both decoder ownership and gain on interruptions', async t => {
  for (const [reason, action] of Object.entries({
    pause: ({ client }) => client.emit({ playing: false }),
    seek: ({ audio }) => audio.dispatchEvent(new Event('seeking')),
    waiting: ({ incoming }) => incoming.dispatchEvent(new Event('waiting')),
    scope: ({ client }) => client.emit({ scopeChanging: true }),
    room: ({ client }) => client.emit({ playbackScope: 'room', joinedRoomId: 'test', scopeVersion: 2 }),
    queue: ({ client }) => client.emit({ queue: [] }),
    next: ({ client }) => client.emit({ currentId: track2.id, current: track2, queue: [], playbackVersion: 5, expectedPosition: 0 }),
    settings: ({ player }) => { for (const mode of ['off', '2', 'auto', 'off']) player.setCrossfade(mode); },
  })) await t.test(reason, async t => {
    const pair = await crossfadePair(t);
    const { audio, incoming, player, move, client } = pair;
    assert.equal(incoming.plays, 1);
    for (let sample = 1; sample <= 40; sample++) move(sample / 20);
    assert.ok(audio.volume > .2 && audio.volume < .34 && incoming.volume > .2 && incoming.volume < .34);
    action(pair);
    await flush();
    assert.equal(incoming.paused, true);
    assert.equal(player._crossfade.active, false);
    assert.equal(audio.volume, .4);
    assert.ok(!client.calls.some(([name]) => name === 'ended' || name === 'history'));
  });
});

test('a seek buffer wait can re-arm the same authorized source once without another resolve', async t => {
  const { player, client, audio, incoming } = await crossfadePair(t);
  const fresh = Object.assign(new FakeAudio(), { readyState: 4, playbackRate: 1, buffered: incoming.buffered });
  player._createPreloadAudio = () => fresh;
  assert.equal(player._crossfade.active, true);
  audio.dispatchEvent(new Event('waiting'));
  assert.equal(incoming.paused, true);
  assert.equal(player._crossfade.active, false);
  audio.dispatchEvent(new Event('playing'));
  client.emit({});
  fresh.currentSrc = fresh.src;
  client.emit({});
  await flush();
  assert.equal(fresh.plays, 1);
  assert.equal(player._crossfade.active, true);
  audio.dispatchEvent(new Event('waiting'));
  audio.dispatchEvent(new Event('playing'));
  client.emit({});
  assert.equal(fresh.paused, true);
  assert.equal(player._crossfade.active, false);
  assert.equal(client.calls.filter(([name]) => name === 'resolve').length, 2);
});

test('a manual Next while the natural end is in flight cannot consume the decoder or history twice', async t => {
  const { player, client, audio, incoming, move } = await crossfadePair(t);
  for (let sample = 1; sample <= 76; sample++) move(sample / 20);
  let rejectEnd;
  client.onEnded = () => new Promise((_, reject) => { rejectEnd = reject; });
  audio.ended = audio.paused = true;
  audio.dispatchEvent(new Event('ended'));
  await flush();
  assert.equal(player._crossfade.active, true);
  client.emit({ currentId: track2.id, current: track2, playbackVersion: 5, initialPosition: 0,
    expectedPosition: 0, queue: [], playing: false, transition: { pending: true } });
  rejectEnd(Object.assign(new Error('superseded'), { code: 'STALE_TRACK' }));
  await flush();
  assert.equal(player._crossfade.active, false);
  assert.equal(incoming.paused, true);
  assert.notEqual(player.audio, incoming);
  assert.equal(client.calls.filter(([name]) => name === 'history').length, 1);
  assert.equal(client.calls.filter(([name]) => name === 'resolve').length, 2);
});

test('smart crossfade declines short, unbuffered, repeated, sleeping and remote playback', async t => {
  for (const changes of [{ nextDuration: 4 }, { sleepAfterTrack: true }, { repeatOne: true },
    { playbackScope: 'room' }, { soloOutput: 'remote' }, { muted: true }, { nextDuration: 105 }, {}]) {
    const { incoming, audio } = await crossfadePair(t, changes, Object.keys(changes).length ? 10 : .4);
    assert.equal(incoming.plays, 0);
    assert.equal(audio.volume, .4);
  }
});

test('smart crossfade adopts once at the acknowledged position without a second history or replay', async t => {
  const { player, client, audio, incoming, move } = await crossfadePair(t);
  for (let sample = 1; sample <= 76; sample++) move(sample / 20);
  assert.equal(incoming.plays, 1);
  client.onEnded = async (...args) => client.calls.push(['ended', ...args]);
  audio.ended = audio.paused = true;
  audio.dispatchEvent(new Event('ended'));
  audio.dispatchEvent(new Event('ended'));
  await flush();
  const end = client.calls.filter(([name]) => name === 'ended');
  assert.equal(end.length, 1);
  assert.deepEqual(end[0].at(-1), { trackId: track2.id, positionMs: 3800 });
  client.emit({ currentId: track2.id, current: track2, queue: [], playbackVersion: 5, initialPosition: 3.8, expectedPosition: 3.8 });
  await flush();
  assert.equal(player.audio, incoming);
  assert.equal(incoming.currentTime, 3.8);
  assert.equal(incoming.plays, 1);
  assert.equal(client.calls.filter(([name]) => name === 'history').length, 1);
  assert.equal(client.calls.filter(([name]) => name === 'resolve').length, 2);
  assert.equal(player._crossfade.active, false);
});

test('mobile zero metadata waits for the active full source without consuming the solo start or the source retry', async t => {
  for (const event of ['durationchange', 'loadedmetadata', 'canplay']) await t.test(event, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const client = new FakeClient({ playbackScope: 'solo', connected: true, expectedPosition: 0 });
    const audio = Object.assign(new FakeAudio(), { duration: 0, readyState: 4 });
    const states = [];
    const player = new AudioPlayer(client, { audio, syncInterval: 0, storage: null, onStatus: s => states.push(s.state) });
    t.after(() => player.destroy());
    await flush();
    audio.currentSrc = audio.src;
    audio.dispatchEvent(new Event('loadedmetadata'));
    audio.dispatchEvent(new Event('canplay'));
    client.emit({});
    assert.deepEqual([...new Set(states)], ['loading']);
    assert.equal(client.sample.active, false);
    assert.equal(audio.plays, 0);
    assert.equal(audio.preload, 'auto');
    audio.duration = 100;
    audio.currentSrc = 'https://test.invalid/old.mp3';
    audio.dispatchEvent(new Event(event));
    assert.equal(player.getStatus().state, 'loading');
    audio.currentSrc = audio.src;
    audio.dispatchEvent(new Event(event));
    assert.equal(player.getStatus().state, 'paused');
    client.emit({ playing: true });
    await flush();
    t.mock.timers.tick(12000);
    assert.equal(audio.plays, 1);
    assert.equal(audio.muted, false);
    assert.equal(player.getStatus().state, 'playing');
    assert.deepEqual(client.calls, [['resolve', track.id, 'auto']]);
  });
});

test('a zero duration has a fixed grace period on both media loads, then recovers or fails with actual zero diagnostics', async t => {
  for (const outcome of ['corrected', 'zero', 'short']) await t.test(outcome, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const client = new FakeClient({ connected: true, playing: true, joinedRoomId: 'room', playbackScope: 'room' });
    const audio = Object.assign(new FakeAudio(), { readyState: 4, duration: 0 });
    const diagnostics = [];
    client.reportDiagnostic = (type, data) => {
      if (data.code === 'AUDIO_TIMELINE_MISMATCH') diagnostics.push([type, data.duration, data.expectedDuration]);
    };
    const player = new AudioPlayer(client, { audio, storage: null, syncInterval: 0 });
    t.after(() => player.destroy());
    await flush();
    t.mock.timers.tick(2400);
    for (const name of ['loadedmetadata', 'durationchange', 'canplay', 'ended']) audio.dispatchEvent(new Event(name));
    assert.equal(audio.plays, 0);
    assert.equal(client.calls.length, 1);
    t.mock.timers.tick(100);
    await flush();
    assert.deepEqual(client.calls, [['resolve', track.id, 'auto'], ['resolve', track.id, 'standard']]);
    assert.equal(player.getStatus().state, 'recovering-source');
    assert.deepEqual(diagnostics, [['source-recovery', 0, 100]]);
    client.emit({ expectedPosition: 34 });
    audio.duration = outcome === 'corrected' ? 100.1 : outcome === 'zero' ? 0 : 30;
    audio.dispatchEvent(new Event('durationchange'));
    await flush();
    if (outcome === 'short') assert.equal(player.getStatus().state, 'error');
    t.mock.timers.tick(12000);
    if (outcome === 'corrected') {
      assert.equal(player.getStatus().state, 'playing');
      assert.equal(audio.currentTime, 34);
      assert.equal(audio.plays, 1);
    } else {
      assert.equal(player.getStatus().code, 'AUDIO_TIMELINE_MISMATCH');
      assert.deepEqual(diagnostics.at(-1), ['media-error', outcome === 'zero' ? 0 : 30, 100]);
      audio.duration = 100;
      audio.dispatchEvent(new Event('canplay'));
      assert.equal(audio.plays, 0);
    }
    assert.equal(client.calls.length, 2);
  });
});

test('late zero metadata keeps a live gesture silent until validation and respects cancellation', async t => {
  for (const action of ['valid', 'cancel', 'change', 'destroy']) await t.test(action, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const client = new FakeClient({ user: { username: 'test' }, connected: true, playbackScope: 'solo', expectedPosition: 0 });
    const audio = Object.assign(new FakeAudio(), { readyState: 0, duration: NaN });
    const player = new AudioPlayer(client, { audio, syncInterval: 0, storage: null });
    await flush();
    const start = player.beginRoomStart();
    const started = player.unlock(start);
    assert.equal(audio.plays, 1, 'play is still called inside the gesture');
    Object.assign(audio, { readyState: 4, duration: 0, currentSrc: audio.src });
    audio.dispatchEvent(new Event('loadedmetadata'));
    audio.dispatchEvent(new Event('playing'));
    client.emit({});
    await flush();
    assert.ok(audio.muted);
    assert.equal(player.getStatus().state, 'loading');
    if (action === 'cancel') player.cancelRoomStart();
    if (action === 'change') client.emit({ currentId: track2.id, current: track2 });
    if (action === 'destroy') player.destroy();
    audio.duration = 100;
    audio.dispatchEvent(new Event('durationchange'));
    assert.equal(await started, action === 'valid');
    if (action === 'valid') client.emit({ playing: true });
    await flush();
    t.mock.timers.tick(12000);
    assert.equal(audio.muted, false);
    assert.equal(audio.paused, action !== 'valid');
    assert.equal(audio.plays, 1);
    assert.equal(client.calls.length, action === 'change' ? 2 : 1);
    if (action !== 'destroy') player.destroy();
  });
});

test('the mini player accepts cancel while the start is still in flight, but ignores a duplicate play', async () => {
  const attrs = new Map();
  const button = {
    dataset: { msAction: 'play' }, setAttribute: (k, v) => attrs.set(k, v), removeAttribute: k => attrs.delete(k),
    closest: selector => selector === '[data-ms-action]' ? button : null,
  };
  const event = { target: button, stopPropagation() {} };
  let calls = 0, finish;
  const opening = new Promise(resolve => { finish = resolve; });
  const shell = Object.assign(Object.create(MobileShell.prototype), {
    state: { currentId: track.id, playing: false, connected: true },
    status: { currentId: track.id, state: 'paused' }, pending: new Set(),
    sheet: { contains: () => false },
    callbacks: { onPlay: () => { if (++calls === 1) return opening; }, onError: assert.fail },
  });
  const first = shell.handleClick(event);
  await shell.handleClick(event);
  assert.equal(calls, 1);
  shell.status = { currentId: track.id, state: 'recovering-source', pendingStart: true };
  await shell.handleClick(event);
  assert.equal(calls, 2);
  assert.equal(attrs.get('aria-busy'), 'true');
  finish();
  await first;
  assert.equal(attrs.has('aria-busy'), false);
});

test('a new start is cancellable even if the media status did not change after the last cancel', async t => {
  const client = new FakeClient({ user: { username: 'test' }, connected: true, playbackScope: 'solo' });
  const audio = Object.assign(new FakeAudio(), { duration: 0, readyState: 4 });
  let rendered;
  const player = new AudioPlayer(client, { audio, syncInterval: 0, onStatus: status => { rendered = status; } });
  t.after(() => player.destroy());
  await flush();
  for (let i = 0; i < 2; ++i) {
    const attempt = player.unlock(player.beginRoomStart());
    assert.equal(rendered.pendingStart, true);
    assert.equal(rendered.state, 'loading');
    assert.equal(player.cancelRoomStart(), true);
    assert.equal(await attempt, false);
    assert.equal(rendered.pendingStart, false);
  }
  audio.duration = 100;
  audio.dispatchEvent(new Event('durationchange'));
  await flush();
  assert.equal(audio.paused, true);
  assert.equal(audio.muted, false);
});

test('an explicit start survives one zero-duration recovery only on the same live intent', async t => {
  for (const mode of ['solo', 'room', 'old-rejection', 'cancel', 'change', 'seek', 'offline', 'expire', 'blocked', 'short']) {
    await t.test(mode, async t => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const client = new FakeClient({ user: { username: 'test' }, connected: true, playbackVersion: 4, scopeVersion: 3,
        playbackScope: mode === 'room' ? 'room' : 'solo', expectedPosition: 0 });
      const audio = Object.assign(new FakeAudio(), { duration: NaN, readyState: 0 });
      let rejectOld;
      if (mode === 'old-rejection') audio.play = () => {
        audio.paused = false;
        return ++audio.plays === 1 ? new Promise((_, reject) => { rejectOld = reject; }) : Promise.resolve();
      };
      const player = new AudioPlayer(client, { audio, syncInterval: 0, storage: null });
      t.after(() => player.destroy());
      await flush();
      const start = player.beginRoomStart();
      const ready = player.unlock(start);
      Object.assign(audio, { duration: 0, currentSrc: audio.src, readyState: 4 });
      audio.dispatchEvent(new Event('loadedmetadata'));
      await flush();
      t.mock.timers.tick(2500);
      await flush();
      assert.equal(client.calls.length, 2);
      assert.equal(audio.paused, true);
      assert.equal(client.state.playing, false);
      rejectOld?.(new DOMException('old decoder', 'NotAllowedError'));
      if (mode === 'cancel') player.cancelRoomStart();
      if (mode === 'change') client.emit({ current: track2, currentId: track2.id });
      if (mode === 'seek') client.emit({ playbackVersion: 5, expectedPosition: 31 });
      if (mode === 'offline') client.emit({ connected: false });
      if (mode === 'expire') {
        Object.assign(audio, { duration: 100, readyState: 1 });
        audio.dispatchEvent(new Event('durationchange'));
        t.mock.timers.tick(8000);
        audio.readyState = 4;
      }
      if (mode === 'blocked') audio.rejectPlay = new DOMException('gesture required', 'NotAllowedError');
      audio.duration = mode === 'short' ? 30 : 100;
      audio.dispatchEvent(new Event('durationchange'));
      audio.dispatchEvent(new Event('canplay'));
      await flush();
      const ok = ['solo', 'room', 'old-rejection'].includes(mode);
      assert.equal(await ready, ok);
      assert.equal(audio.plays, ok || mode === 'blocked' ? 2 : 1);
      assert.equal(audio.paused, !ok);
      assert.equal(audio.muted, false);
      if (ok) {
        assert.equal(player.isRoomStartPending(start), true);
        client.emit({ playing: true, playbackVersion: 5 });
        assert.equal(player.getStatus().state, 'playing');
      }
      if (mode === 'blocked') assert.equal(player.getStatus().state, 'blocked');
      if (mode === 'short') assert.equal(player.getStatus().code, 'AUDIO_TIMELINE_MISMATCH');
    });
  }
});

test('a download or codec failure before the first play can recover without a second click', async t => {
  for (const type of ['download', 'codec']) await t.test(type, async t => {
    const client = new FakeClient({ user: { username: 'test' }, connected: true, playbackScope: 'solo' });
    const audio = Object.assign(new FakeAudio(), { readyState: 4 });
    audio.play = () => {
      if (++audio.plays === 1) return type === 'codec'
        ? Promise.reject(new DOMException('unsupported', 'NotSupportedError')) : new Promise(() => {});
      audio.paused = false;
      return Promise.resolve();
    };
    const player = new AudioPlayer(client, { audio, syncInterval: 0 });
    t.after(() => player.destroy());
    await flush();
    const start = player.beginRoomStart();
    const ready = player.unlock(start);
    if (type === 'download') {
      audio.error = { code: 2 };
      audio.dispatchEvent(new Event('error'));
      audio.error = null;
    }
    await flush();
    assert.equal(client.calls.length, 2);
    assert.equal(audio.plays, 2);
    assert.equal(await ready, true);
    assert.equal(player.isRoomStartPending(start), true);
  });
});

test('room transition readiness waits for a real duration and playable data', async t => {
  const client = new FakeClient({ joinedRoomId: 'room', playbackScope: 'room', connected: true,
    transition: { total: 2 }, expectedPosition: 0, playbackVersion: 4 });
  client.reportReady = async () => client.calls.push(['ready']);
  const audio = Object.assign(new FakeAudio(), { readyState: 1, duration: 0 });
  const player = new AudioPlayer(client, { audio, storage: null, syncInterval: 0 });
  t.after(() => player.destroy());
  await flush();
  client.emit({});
  audio.duration = 100;
  audio.dispatchEvent(new Event('durationchange'));
  assert.equal(client.calls.length, 1);
  audio.readyState = 4;
  audio.dispatchEvent(new Event('canplay'));
  client.emit({});
  assert.deepEqual(client.calls, [['resolve', track.id, 'auto'], ['ready']]);
  assert.equal(audio.plays, 0);
});

test('a mismatched full source gets one fresh same-song resolution and follows the latest room seek', async t => {
  for (const song of [track, track2]) await t.test(song.platform, async t => {
    const client = new FakeClient({ currentId: song.id, current: song, connected: true, playing: true,
      joinedRoomId: 'room', playbackScope: 'room', playbackVersion: 1 });
    const audio = new FakeAudio();
    audio.readyState = 4;
    audio.duration = 30;
    const requests = [];
    let finish;
    client.resolve = async (id, options) => {
      requests.push({ id, fresh: options.fresh, quality: options.quality });
      if (!options.fresh) return { kind: 'full', url: 'https://test.invalid/short.flac', quality: { lossless: true } };
      return new Promise(resolve => { finish = resolve; });
    };
    const errors = [];
    const player = new AudioPlayer(client, { audio, syncInterval: 0, storage: null, onError: e => errors.push(e) });
    t.after(() => player.destroy());
    await flush();
    assert.equal(player.getStatus().state, 'recovering-source');
    assert.equal(audio.plays, 0);
    assert.deepEqual(requests, [{ id: song.id, fresh: undefined, quality: 'auto' },
      { id: song.id, fresh: true, quality: 'high' }]);
    audio.dispatchEvent(new Event('ended'));
    client.emit({ playbackVersion: 2, expectedPosition: 42.5 });
    audio.duration = 100.2;
    finish({ kind: 'full', url: 'https://test.invalid/full.mp3', quality: { format: 'mp3' } });
    await flush();
    assert.equal(audio.currentTime, 42.5);
    assert.equal(audio.plays, 1);
    assert.equal(player.getStatus().state, 'playing');
    assert.equal(player.getQualityPreference(), 'auto');
    assert.equal(errors.length, 0);
    assert.deepEqual(client.calls.map(([name]) => name), ['resolve', 'resolve']);
  });
});

test('bad timelines cannot report ready, replay, or advance, even on cached recovery and late events', async t => {
  for (const duration of [30, 105]) await t.test(String(duration), async t => {
    const client = new FakeClient({ joinedRoomId: 'room', playbackScope: 'room', connected: true,
      transition: { total: 2 }, expectedPosition: 0, playbackVersion: 4 });
    client.reportReady = async () => client.calls.push(['ready']);
    const diagnostics = [];
    client.reportDiagnostic = (type, data) => {
      if (data.code === 'AUDIO_TIMELINE_MISMATCH') diagnostics.push([type, data.duration, data.expectedDuration]);
    };
    const audio = new FakeAudio();
    Object.assign(audio, { duration, readyState: 4 });
    const player = new AudioPlayer(client, { audio, storage: null, syncInterval: 0 });
    t.after(() => player.destroy());
    await flush();
    const status = player.getStatus();
    assert.equal(status.code, 'AUDIO_TIMELINE_MISMATCH');
    assert.match(status.message, /1:40/);
    assert.deepEqual(diagnostics, [['source-recovery', duration, 100], ['media-error', duration, 100]]);
    assert.match(status.message, duration === 30 ? /0:30/ : /1:45/);
    client.emit({ playing: true, transition: null });
    audio.duration = 100;
    for (const event of ['durationchange', 'loadedmetadata', 'canplay', 'playing', 'ended']) audio.dispatchEvent(new Event(event));
    await flush();
    assert.equal(player.getStatus().state, 'error');
    assert.equal(audio.plays, 0);
    assert.deepEqual(client.calls.map(([action]) => action), ['resolve', 'resolve']);
  });
});

test('duration changes ignore stale decoder metadata, tolerate rounding and revalidate the active media', async t => {
  const client = new FakeClient({ joinedRoomId: 'room', playbackScope: 'room', playing: true, connected: true });
  const audio = new FakeAudio();
  audio.readyState = 4;
  const player = new AudioPlayer(client, { audio, storage: null, syncInterval: 0 });
  t.after(() => player.destroy());
  await flush();
  audio.currentSrc = 'https://test.invalid/previous.mp3';
  audio.duration = 10;
  audio.dispatchEvent(new Event('loadedmetadata'));
  audio.dispatchEvent(new Event('durationchange'));
  assert.equal(player.getStatus().state, 'playing');
  audio.currentSrc = audio.src;
  // Queued events from a previous load may fire before the new metadata.
  Object.assign(audio, { duration: 0, readyState: 0 });
  audio.dispatchEvent(new Event('loadedmetadata'));
  audio.dispatchEvent(new Event('canplay'));
  assert.equal(player.getStatus().state, 'playing');
  audio.readyState = 4;
  for (const duration of [Infinity, 97, 103]) {
    audio.duration = duration;
    audio.dispatchEvent(new Event('durationchange'));
    assert.equal(player.getStatus().state, 'playing');
  }
  audio.duration = 20;
  audio.dispatchEvent(new Event('durationchange'));
  await flush();
  assert.equal(player.getStatus().code, 'AUDIO_TIMELINE_MISMATCH');
  assert.ok(audio.paused);
  assert.equal(client.calls.length, 2);
});

test('a timeline retry cannot override a track change, a local pause or a shared pause', async t => {
  for (const change of ['track', 'local', 'room']) await t.test(change, async t => {
    const client = new FakeClient({ joinedRoomId: 'room', playbackScope: 'room', playing: true,
      connected: true, playbackVersion: 1 });
    const audio = new FakeAudio();
    Object.assign(audio, { readyState: 4, duration: 28 });
    let finish;
    client.resolve = async (id, options) => {
      if (options.fresh) return new Promise(resolve => { finish = resolve; });
      return { kind: 'full', url: 'https://test.invalid/' + (id === track.id ? 'short' : 'next') };
    };
    const player = new AudioPlayer(client, { audio, storage: null, syncInterval: 0 });
    t.after(() => player.destroy());
    await flush();
    assert.equal(player.getStatus().state, 'recovering-source');
    audio.duration = 100;
    if (change === 'track') client.emit({ current: track2, currentId: track2.id, playbackVersion: 2, expectedPosition: 4 });
    else if (change === 'local') client.emit({ localRoomPaused: true });
    else client.emit({ playing: false, playbackVersion: 2 });
    finish({ kind: 'full', url: 'https://test.invalid/retry' });
    await flush();
    if (change === 'track') {
      assert.equal(audio.src, 'https://test.invalid/next');
      assert.equal(audio.currentTime, 4);
      assert.equal(player.getStatus().currentId, track2.id);
    } else {
      assert.ok(audio.paused);
      assert.equal(audio.plays, 0);
      client.emit({ playing: true, localRoomPaused: false, playbackVersion: 3, expectedPosition: 21 });
      await flush();
      assert.equal(audio.currentTime, 21);
    }
    assert.equal(player.getStatus().state, 'playing');
    assert.ok(client.calls.every(([action]) => action === 'resolve'));
  });
});

test('returning to a buffered background restart does not seek for the restart cost itself', async t => {
  // The 45 s clock sample can expire long after returning to the foreground.
  const cases = [[.42], [.72], [1.123], [1.127, 13.5], [.72, 2], [1.1, 0]];
  for (const [delay, expires = Infinity] of cases) await t.test(`${delay}s restart, trust until ${expires}s`, async t => {
    const client = new FakeClient({ playing: true, connected: true, playbackVersion: 7, clockTrusted: true });
    const audio = new FakeAudio();
    audio.readyState = 4;
    audio.buffered = { length: 1, start: () => 0, end: () => 90 };
    const corrections = [];
    client.reportDiagnostic = (type, data) => { if (type === 'drift-correction') corrections.push(data); };
    const visibilityTarget = new EventTarget();
    let now = 0;
    const player = new AudioPlayer(client, { audio, syncInterval: 0, visibilityTarget, monotonicNow: () => now });
    t.after(() => player.destroy());
    await flush();
    visibilityTarget.hidden = true;
    visibilityTarget.dispatchEvent(new Event('visibilitychange'));
    client.emit({ connected: false });
    assert.ok(audio.paused);
    now += 8000;
    client.emit({ connected: true, expectedPosition: 18, clockTrusted: expires > 0 });
    await flush();
    assert.equal(audio.currentTime, 18);
    assert.equal(audio.paused, false);
    corrections.length = 0;
    for (let step = 1; step <= 152; ++step) {
      now = 8000 + step * 250;
      const expectedPosition = 18 + step / 4;
      audio.currentTime = Math.max(18, expectedPosition - delay);
      client.emit({ expectedPosition, clockTrusted: step / 4 < expires || step / 4 >= 33.5 });
      if (step === 6) {
        visibilityTarget.hidden = false;
        visibilityTarget.dispatchEvent(new Event('visibilitychange'));
      }
    }
    assert.deepEqual(corrections.map(d => d.action), []);
    assert.equal(audio.playbackRate, 1);
    client.emit({ playbackVersion: 8, expectedPosition: 2 });
    assert.equal(audio.currentTime, 2);
  });
});

test('a second room seek keeps the original drain window after a stalled range returns', async t => {
  for (const scenario of ['follow', 'delayed', 'pause', 'cancel']) {
    await t.test(scenario, async t => {
      const client = new FakeClient({ playing: true, connected: true, playbackVersion: 2, clockTrusted: true,
        joinedRoomId: 'room', expectedPosition: 10 });
      const audio = new FakeAudio();
      const ranges = end => ({ length: 1, start: () => 0, end: () => end });
      audio.networkState = 2;
      audio.readyState = 4;
      audio.buffered = ranges(12);
      let now = 0;
      const player = new AudioPlayer(client, { audio, syncInterval: 0, storage: null, monotonicNow: () => now });
      t.after(() => player.destroy());
      await flush();
      audio.dispatchEvent(new Event('stalled'));
      // Control grace expires while the old position is still playable.
      now = 5000;
      audio.currentTime = 11.34;
      audio.dispatchEvent(new Event('timeupdate'));
      client.emit({ connected: false });
      assert.equal(audio.paused, true);
      now = 9000;
      client.emit({ connected: true, expectedPosition: 38, playbackVersion: 3 });
      await flush();
      assert.equal(audio.currentTime, 38);
      audio.seeking = true;
      audio.dispatchEvent(new Event('playing'));
      audio.dispatchEvent(new Event('seeking'));
      now += 2700;
      client.state.expectedPosition = 40.7;
      audio.networkState = 1;
      audio.buffered = ranges(54);
      audio.dispatchEvent(new Event('progress'));
      audio.seeking = false;
      audio.dispatchEvent(new Event('seeked'));
      assert.equal(audio.currentTime, 40.7, 'catch up to the moving target');
      audio.seeking = true;
      audio.dispatchEvent(new Event('seeking'));
      const delay = scenario === 'delayed' ? 730 : 50;
      now += delay;
      audio.seeking = false;
      audio.dispatchEvent(new Event('seeked'));
      now += 850;
      audio.currentTime = 41.35;
      client.emit({ expectedPosition: 41.55 + delay / 1000, volume: .6 });
      assert.equal(audio.volume, 0, 'a correction must not unmute the pre-disconnect samples');
      assert.equal(player.getStatus().resumingRoom, true);
      if (scenario === 'pause') {
        client.emit({ localRoomPaused: true });
        now += 2500;
        player._checkStall();
        assert.equal(audio.paused, true);
        assert.equal(audio.volume, 0);
      } else if (scenario === 'cancel') {
        client.emit({ playing: false, playbackVersion: 4 });
        assert.equal(audio.paused, true);
        assert.equal(audio.volume, .6);
      } else {
        // More than 1.65 s from the first landing, even if the second was slow.
        now += 950 - delay;
        audio.currentTime += (950 - delay) / 1000;
        client.emit({ expectedPosition: 42.5 });
        assert.equal(player.getStatus().state, 'playing');
        assert.equal(audio.volume, .6);
        assert.equal(audio.paused, false);
      }
      assert.deepEqual(client.calls.map(([kind]) => kind), ['resolve']);
    });
  }
});

test('an exhausted room decoder can report seeked before receiving the new range', async t => {
  for (const scenario of ['empty', 'timestamp', 'filled', 'unknown', 'volume', 'mute', 'pause', 'skip', 'solo',
    'no-wait', 'no-wait-stamp', 'no-wait-filled', 'no-wait-missing', 'no-wait-pause', 'no-wait-skip',
    'no-wait-solo', 'no-wait-active']) {
    await t.test(scenario, async t => {
      const nearEdge = scenario.startsWith('no-wait');
      const client = new FakeClient({ playing: true, connected: true, playbackVersion: 2, clockTrusted: true,
        joinedRoomId: scenario.endsWith('solo') ? null : 'room', expectedPosition: 10 });
      const audio = new FakeAudio();
      let now = 0;
      const ranges = (start, end) => ({ length: 1, start: () => start, end: () => end });
      audio.buffered = ranges(0, 12);
      audio.readyState = 4;
      const player = new AudioPlayer(client, { audio, syncInterval: 0, storage: null, monotonicNow: () => now });
      t.after(() => player.destroy());
      await flush();
      audio.currentTime = 11.91;
      audio.dispatchEvent(new Event('timeupdate'));
      if (nearEdge) {
        // A disconnected listener can run out of safe headroom before the
        // native waiting event. Only the last 90 ms are still buffered.
        client.emit({ connected: false, recoveringSync: true });
        assert.equal(audio.paused, true);
        audio.readyState = scenario === 'no-wait-active' ? 4 : 2;
      } else {
        audio.readyState = 2;
        audio.dispatchEvent(new Event('waiting'));
      }
      client.emit({ connected: false, recoveringSync: false });
      assert.equal(audio.paused, true);
      now = 9000;
      client.emit({ connected: true, expectedPosition: 38, playbackVersion: 3 });
      await flush();
      assert.equal(audio.currentTime, 38);
      assert.equal(audio.paused, false);
      audio.seeking = true;
      if (nearEdge) {
        // The first waiting event now belongs to the jump, not the old position.
        audio.readyState = 2;
        audio.dispatchEvent(new Event('waiting'));
      }
      audio.dispatchEvent(new Event('seeking'));
      audio.seeking = false;
      if (['timestamp', 'no-wait-stamp'].includes(scenario)) {
        audio.readyState = 3;
        audio.buffered = ranges(38, 38.000012);
      } else if (scenario.endsWith('filled')) {
        audio.readyState = 4;
        audio.buffered = ranges(38, 90);
      } else if (['unknown', 'no-wait-missing'].includes(scenario)) audio.buffered = { length: 0 };
      audio.dispatchEvent(new Event('seeked'));
      if (['filled', 'unknown', 'solo', 'no-wait-filled', 'no-wait-missing', 'no-wait-solo'].includes(scenario)) {
        assert.equal(audio.volume, .4);
        return;
      }
      assert.equal(audio.volume, 0);
      assert.equal(player.getStatus().resumingRoom, true);
      if (scenario.endsWith('pause')) {
        client.emit({ localRoomPaused: true });
        assert.equal(audio.paused, true);
        audio.dispatchEvent(new Event('seeked'));
        assert.equal(audio.volume, 0);
        client.emit({ playing: false, playbackVersion: 4 });
        assert.equal(audio.volume, .4);
        return;
      }
      if (scenario.endsWith('skip')) {
        audio.readyState = 4;
        client.emit({ current: track2, currentId: track2.id, expectedPosition: 0, playbackVersion: 4 });
        await flush();
        assert.equal(audio.volume, .4);
        return;
      }
      audio.readyState = 4;
      audio.buffered = ranges(38, 90);
      audio.dispatchEvent(new Event('canplay'));
      audio.dispatchEvent(new Event('playing'));
      now += 370;
      audio.currentTime = 38.36;
      client.emit({ volume: nearEdge || scenario === 'volume' ? .75 : .4, muted: scenario === 'mute', expectedPosition: 38.37 });
      assert.equal(audio.volume, 0);
      assert.equal(player.getStatus().state, 'loading');
      now += 1500;
      audio.currentTime += 1.5;
      client.emit({ expectedPosition: 39.87 });
      assert.equal(audio.volume, client.state.volume);
      assert.equal(audio.muted, scenario === 'mute');
      assert.equal(audio.paused, false);
      assert.equal(player.getStatus().state, 'playing');
      assert.equal(client.calls.filter(([k]) => k === 'resolve').length, 1);
    });
  }
});

test('a paused, empty decoder cannot wait for the old position to fill after reconnect', async t => {
  for (const scenario of ['solo', 'room', 'local-pause', 'remote-pause', 'pending-seek', 'no-metadata', 'blocked']) {
    await t.test(scenario, async t => {
      const client = new FakeClient({ playing: true, connected: true, playbackVersion: 2, clockTrusted: true,
        expectedPosition: 34, joinedRoomId: scenario === 'solo' ? null : 'room' });
      const audio = new FakeAudio();
      let now = 0, through = 38.68;
      audio.readyState = 4;
      audio.buffered = { length: 1, start: () => 0, end: () => through };
      const player = new AudioPlayer(client, { audio, syncInterval: 0, storage: null, monotonicNow: () => now });
      t.after(() => player.destroy());
      await flush();
      const plays = audio.plays;
      // The first reconnect succeeded with less than five seconds left.
      client.emit({ connected: false, recoveringSync: true });
      assert.equal(audio.paused, false);
      audio.currentTime = 38.62;
      audio.readyState = 2;
      audio.dispatchEvent(new Event('waiting'));
      client.emit({ recoveringSync: false });
      assert.ok(audio.paused);
      assert.equal(player.getStatus().state, 'disconnected');
      now = 30000;
      player._checkStall();
      assert.equal(audio.plays, plays);
      if (scenario === 'no-metadata') audio.readyState = 0;
      if (scenario === 'pending-seek') audio.seeking = true;
      if (scenario === 'blocked') audio.rejectPlay = Object.assign(new Error(), { name: 'NotAllowedError' });
      const local = scenario === 'local-pause', remote = scenario === 'remote-pause';
      client.emit({ connected: true, expectedPosition: 65.4, localRoomPaused: local, playing: !remote });
      await flush();
      if (local || remote) {
        now += 8000;
        player._checkStall();
        client.emit({});
        assert.ok(audio.paused);
        assert.equal(audio.plays, plays);
        assert.equal(client.calls.filter(([k]) => k === 'resolve').length, 1);
        client.emit({ localRoomPaused: false, playing: true, playbackVersion: 3, expectedPosition: 66 });
      }
      if (scenario === 'no-metadata' || scenario === 'pending-seek') {
        assert.equal(player.getStatus().state, 'loading');
        assert.equal(audio.plays, plays);
        player._checkStall();
        now += 5001;
        player._checkStall();
        await flush();
        assert.equal(client.calls.filter(([k]) => k === 'resolve').length, 2);
        return;
      }
      // No canplay event, no data beyond the old position. The new
      // position must initiate a range read without reloading the source.
      client.emit({});
      assert.equal(audio.currentTime, local || remote ? 66 : 65.4);
      assert.equal(audio.plays, plays + 1);
      if (scenario === 'blocked') {
        assert.ok(audio.paused);
        assert.equal(player.getStatus().state, 'blocked');
        return;
      }
      assert.equal(audio.paused, false);
      assert.equal(player.getStatus().state, 'loading');
      through = 90;
      audio.currentTime += .3;
      audio.readyState = 4;
      audio.dispatchEvent(new Event('playing'));
      await flush();
      assert.equal(audio.volume, .4);
      assert.equal(player.getStatus().state, 'playing');
      assert.equal(client.calls.filter(([k]) => k === 'resolve').length, 1);
      assert.equal(client.calls.some(([k]) => k === 'ended'), false);
    });
  }
});

test('a silent stream with no media error recovers locally once, including a stalled initial load', async t => {
  for (const kind of ['waiting', 'initial', 'frozen', 'seek', 'paused-seek']) await t.test(kind, async t => {
    let now = 0;
    const client = new FakeClient({ playing: true, connected: true, playbackVersion: 2 });
    const audio = new FakeAudio();
    const requests = [];
    client.resolve = async (id, options) => {
      requests.push({ id, fresh: options.fresh });
      return { url: 'https://m10.music.126.net/song' + requests.length + '.mp3', kind: 'full' };
    };
    const player = new AudioPlayer(client, { audio, syncInterval: 0, storage: null, monotonicNow: () => now });
    t.after(() => player.destroy());
    await flush();
    if (kind === 'initial') audio.currentTime = 0;
    audio.readyState = kind === 'frozen' ? 4 : kind === 'initial' ? 0 : 2;
    audio.seeking = kind === 'seek' || kind === 'paused-seek';
    if (kind !== 'frozen') audio.dispatchEvent(new Event('waiting'));
    if (kind === 'paused-seek') audio.pause();
    player._checkStall();
    now += 4999;
    player._checkStall();
    assert.equal(requests.length, 1);
    now += 1;
    client.state.expectedPosition = 17;
    player._checkStall();
    await flush();
    assert.equal(requests.length, 2);
    assert.equal(requests[1].fresh, true);
    audio.seeking = false;
    audio.readyState = 4;
    audio.dispatchEvent(new Event('canplay'));
    await flush();
    assert.equal(player.getStatus().state, 'playing');
    assert.equal(audio.paused, false);
    assert.equal(audio.currentTime, 17);
    assert.match(audio.src, /song2/);
    player._checkStall();
    now += 5100;
    player._checkStall();
    await flush();
    assert.equal(player.getStatus().state, 'error');
    assert.equal(player.getStatus().code, 'MEDIA_STALLED');
    assert.deepEqual(client.calls.map(([action]) => action), ['resolve', 'resolve']);
    assert.equal(audio.paused, true);
  });
});

test('an expired background connection waits for foreground or user control and respects newer state', async t => {
  for (const end of ['unlock', 'open', 'pause', 'local-pause', 'next']) await t.test(end, async t => {
    const client = new FakeClient({ playing: true, connected: true, playbackVersion: 2, queue: [] });
    const audio = new FakeAudio();
    const visibilityTarget = new EventTarget();
    visibilityTarget.hidden = true;
    const player = new AudioPlayer(client, { audio, visibilityTarget, syncInterval: 0 });
    t.after(() => player.destroy());
    await flush();
    assert.equal(audio.plays, 1);
    client.emit({ connected: false });
    assert.equal(audio.paused, true);
    player.deferBackgroundResume();
    assert.equal(player.getStatus().code, 'AWAITING_FOREGROUND');
    client.emit({ connected: true, expectedPosition: 51, playbackVersion: 3,
      playing: end !== 'pause', localRoomPaused: end === 'local-pause',
      ...(end === 'next' ? { current: track2, currentId: track2.id } : {}) });
    await flush();
    assert.equal(audio.paused, true);
    assert.equal(audio.plays, 1);
    if (end === 'unlock') assert.equal(await player.unlock(), true);
    else {
      visibilityTarget.hidden = false;
      visibilityTarget.dispatchEvent(new Event('visibilitychange'));
    }
    await flush();
    const remainsPaused = end === 'pause' || end === 'local-pause';
    assert.equal(audio.paused, remainsPaused);
    assert.equal(audio.plays, remainsPaused ? 1 : 2);
    if (!remainsPaused) assert.equal(audio.currentTime, 51);
    assert.equal(player.getStatus().currentId, end === 'next' ? track2.id : track.id);
    assert.ok(client.calls.every(([action]) => action === 'resolve'));
  });
});

test('initial stream progress buys a bounded wait for metadata', async t => {
  for (const kind of ['metadata-arrives', 'stops-receiving', 'unusable', 'already-loaded']) await t.test(kind, async t => {
    let now = 0;
    const client = new FakeClient({ playing: true, connected: true });
    const audio = new FakeAudio();
    const player = new AudioPlayer(client, { audio, syncInterval: 0, storage: null, monotonicNow: () => now });
    t.after(() => player.destroy());
    await flush();
    audio.readyState = kind === 'already-loaded' ? 2 : 0;
    audio.currentTime = 0;
    audio.dispatchEvent(new Event('waiting'));
    player._checkStall();
    for (now = 1000; now <= 16000; now += 1000) {
      if (kind !== 'stops-receiving' || now <= 3000) audio.dispatchEvent(new Event('progress'));
      if (kind === 'metadata-arrives' && now >= 13000) {
        audio.readyState = 4;
        audio.currentTime += 1;
      }
      player._checkStall();
      if (client.calls.length > 1) break;
    }
    const trigger = { 'metadata-arrives': 17000, 'stops-receiving': 8000, unusable: 15000, 'already-loaded': 5000 };
    assert.equal(now, trigger[kind]);
    assert.equal(client.calls.length, kind === 'metadata-arrives' ? 1 : 2);
  });
});

test('opaque initial downloads receive the metadata window only while still loading', async t => {
  for (const kind of ['first-load', 'unusable', 'stalled', 'same-origin', 'wrong-source', 'idle', 'cors', 'mid-song', 'lost-progress']) {
    await t.test(kind, async t => {
      let now = 0;
      const client = new FakeClient({ playing: true, connected: true });
      const audio = new FakeAudio();
      const player = new AudioPlayer(client, { audio, syncInterval: 0, storage: null, monotonicNow: () => now });
      t.after(() => player.destroy());
      await flush();
      audio.readyState = kind === 'mid-song' ? 2 : 0;
      audio.networkState = kind === 'idle' ? 1 : 2;
      audio.crossOrigin = kind === 'cors' ? 'anonymous' : null;
      audio.currentSrc = kind === 'wrong-source' ? '' : audio.src;
      audio.ownerDocument = { location: { origin: kind === 'same-origin' ? new URL(audio.src).origin : 'https://local.test' } };
      audio.dispatchEvent(new Event('waiting'));
      for (; now <= 16000; now += 1000) {
        if (now === 3000 && kind === 'stalled') audio.dispatchEvent(new Event('stalled'));
        if (now === 3000 && kind === 'lost-progress') audio.dispatchEvent(new Event('progress'));
        if (now >= 13000 && kind === 'first-load') {
          audio.readyState = 4;
          audio.currentTime++;
        }
        player._checkStall();
        if (client.calls.length > 1) break;
      }
      assert.equal(now, { 'first-load': 17000, unusable: 15000, 'lost-progress': 8000 }[kind] ?? 5000);
      assert.equal(client.calls.length, kind === 'first-load' ? 1 : 2);
    });
  }
});

test('a waiting notification alone never refreshes a progressing, paused or superseded stream', async t => {
  let now = 0;
  const client = new FakeClient({ playing: true, connected: true, playbackVersion: 1 });
  const audio = new FakeAudio();
  const player = new AudioPlayer(client, { audio, syncInterval: 0, storage: null, monotonicNow: () => now });
  t.after(() => player.destroy());
  await flush();
  audio.readyState = 2;
  audio.dispatchEvent(new Event('waiting'));
  player._checkStall();
  for (const change of [{}, { playbackVersion: 2 }, { localRoomPaused: true }, { localRoomPaused: false, playing: false },
    { playing: true, connected: false }, { connected: true, transition: {} }, { transition: null, startInMs: 200 }]) {
    now += 6000;
    if (!Object.keys(change).length) audio.currentTime += 3;
    client.emit(change);
    player._checkStall();
    assert.equal(client.calls.length, 1);
  }
});

test('progressing slow downloads keep their bytes and an ordinary seek resets the stall window', async t => {
  let now = 0, end = 10;
  const client = new FakeClient({ playing: true, connected: true });
  const audio = new FakeAudio();
  const player = new AudioPlayer(client, { audio, syncInterval: 0, storage: null, monotonicNow: () => now });
  t.after(() => player.destroy());
  await flush();
  audio.readyState = 2;
  audio.buffered = { length: 1, start: () => 0, end: () => end };
  audio.dispatchEvent(new Event('waiting'));
  player._checkStall();
  end += 1;
  now += 5200;
  player._checkStall();
  assert.equal(client.calls.length, 1);
  now += 4000;
  audio.dispatchEvent(new Event('seeking'));
  player._checkStall();
  now += 2000;
  player._checkStall();
  assert.equal(client.calls.length, 1);
  now += 3000;
  player._checkStall();
  assert.equal(client.calls.length, 2);
});

test('audio uses a direct CDN src, observed media time and drift correction', async () => {
  const client = new FakeClient();
  const audio = new FakeAudio();
  const player = new AudioPlayer(client, { audio });
  await flush();
  assert.equal(audio.src, 'https://m10.music.126.net/song.mp3');
  assert.equal(audio.crossOrigin, undefined);
  assert.equal(audio.currentTime, 10);
  assert.equal(player.getStatus().state, 'paused');
  client.emit({ playing: true });
  await flush();
  assert.equal(player.getStatus().state, 'playing');
  audio.currentTime = 12.4;
  audio.dispatchEvent(new Event('timeupdate'));
  assert.equal(client.sample.seconds, 12.4);
  client.emit({ playing: false, expectedPosition: 15 });
  assert.equal(audio.currentTime, 15);
  assert.equal(audio.paused, true);
  player.destroy();
});

async function checkEarlySeeked(t, decoding) {
  // WebKit can fire seeking/seeked at HAVE_FUTURE_DATA and never signal waiting.
  const client = new FakeClient({ playing: true, playbackVersion: 1, connected: true });
  const audio = new FakeAudio();
  audio.readyState = 4;
  let through = 28;
  let now = 0;
  audio.buffered = { length: 1, start: () => 0, end: () => through };
  const player = new AudioPlayer(client, { audio, syncInterval: 0, monotonicNow: () => now });
  t.after(() => player.destroy());
  await flush();
  client.emit({ playbackVersion: 2, expectedPosition: 53 });
  assert.equal(audio.currentTime, 53);
  audio.readyState = 3;
  if (decoding) audio.seeking = true;
  audio.dispatchEvent(new Event('seeking'));
  if (decoding) audio.seeking = false;
  audio.dispatchEvent(new Event('seeked'));
  audio.dispatchEvent(new Event('playing'));
  assert.equal(player.getStatus().state, 'loading');
  assert.equal(audio.paused, false, 'the room may keep playing while the device waits');
  for (now = 250; now < 2500; now += 250) {
    client.emit({ expectedPosition: 53 + now / 1000 });
    assert.equal(audio.currentTime, 53);
    assert.equal(player.getStatus().state, 'loading');
  }
  through = 90;
  client.state.expectedPosition = 55.5;
  audio.dispatchEvent(new Event('progress'));
  assert.equal(audio.currentTime, 55.5, 'the updated target is now buffered');
  audio.dispatchEvent(new Event('seeked'));
  audio.dispatchEvent(new Event('playing'));
  assert.equal(player.getStatus().state, 'loading');
  audio.currentTime += .15;
  now += 150;
  client.emit({ expectedPosition: 55.65 });
  assert.equal(audio.currentTime, 55.65);
  if (decoding) {
    assert.equal(player.getStatus().state, 'loading');
    assert.equal(audio.volume, 0);
    now += 320;
    audio.currentTime = 55.97;
    client.emit({ expectedPosition: 55.97 });
  }
  assert.equal(player.getStatus().state, 'playing');
  assert.equal(audio.volume, .4);
  assert.equal(client.calls.filter(([type]) => type === 'resolve').length, 1);
}

test('a seek outside known data stays a local wait until the media clock advances',
  t => checkEarlySeeked(t, false));
test('an early seeked event cannot expire a stationary seek before its first target bytes arrive',
  t => checkEarlySeeked(t, true));

test('a native seek that keeps decoding old data is quiet until its timeline advances', async t => {
  for (const scenario of ['advance', 'follow', 'pause', 'mute', 'supersede', 'replace', 'fail', 'native-wait', 'buffered']) {
    await t.test(scenario, async t => {
      const client = new FakeClient({ playing: true, playbackVersion: 1, connected: true });
      const audio = new FakeAudio();
      audio.readyState = 4;
      let through = scenario === 'buffered' ? 90 : 28;
      let now = 0;
      audio.buffered = { length: 1, start: () => 0, end: () => through };
      const player = new AudioPlayer(client, { audio, syncInterval: 0, monotonicNow: () => now });
      t.after(() => player.destroy());
      await flush();
      const plays = audio.plays;
      assert.equal(audio.volume, .4);
      client.emit({ playbackVersion: 2, expectedPosition: 53 });
      audio.seeking = true;
      if (scenario === 'native-wait') audio.readyState = 1;
      audio.dispatchEvent(new Event('seeking'));
      if (scenario === 'native-wait') {
        assert.equal(audio.volume, 0, 'the decoder may output a stale frame before seeked');
        audio.readyState = 4;
        through = 90;
        audio.seeking = false;
        audio.dispatchEvent(new Event('seeked'));
        assert.equal(audio.volume, .4, 'a stopped decoder has no old block to drain');
        return;
      }
      if (scenario === 'buffered') {
        assert.equal(audio.volume, .4, 'do not attenuate buffered seeks');
        return;
      }
      assert.equal(audio.volume, 0);
      assert.equal(audio.muted, false);
      assert.equal(client.state.volume, .4);
      client.emit({ volume: .7, muted: scenario === 'mute' });
      assert.equal(audio.volume, 0);
      assert.equal(player.getStatus().state, 'loading');
      assert.equal(audio.paused, false);
      if (scenario === 'pause') {
        client.emit({ localRoomPaused: true });
        assert.ok(audio.paused);
        assert.equal(audio.volume, 0);
        client.emit({ volume: .55 });
        through = 90;
        audio.seeking = false;
        now = 2600;
        audio.dispatchEvent(new Event('seeked'));
        assert.ok(audio.paused);
        assert.equal(audio.volume, 0);
        assert.equal(audio.currentTime, 53);
        now = 3300;
        client.emit({ localRoomPaused: false, expectedPosition: 56.3 });
        await flush();
        assert.equal(audio.currentTime, 56.3);
        assert.equal(audio.volume, 0);
        audio.dispatchEvent(new Event('seeked'));
        now += 570;
        audio.currentTime += .51;
        audio.dispatchEvent(new Event('timeupdate'));
        assert.equal(audio.volume, .55);
        assert.equal(client.state.volume, .55);
        assert.equal(audio.plays, plays + 1);
        return;
      }
      if (scenario === 'replace') {
        client.emit({ currentId: 'netease:20', current: { ...track, id: 'netease:20' }, playbackVersion: 3, expectedPosition: 0 });
        await flush();
        assert.equal(audio.volume, .7);
        return;
      }
      if (scenario === 'fail') {
        audio.error = { code: 4 };
        audio.dispatchEvent(new Event('error'));
        await flush();
        assert.equal(audio.volume, .7);
        return;
      }
      if (scenario === 'supersede') {
        client.emit({ playbackVersion: 3, expectedPosition: 20 });
        assert.equal(audio.volume, .7);
        return;
      }
      through = 90;
      if (scenario === 'follow') {
        now = 2550;
        client.state.expectedPosition = 55.55;
      }
      audio.seeking = false;
      audio.dispatchEvent(new Event('seeked'));
      if (scenario === 'follow') {
        assert.equal(audio.currentTime, 55.55);
        audio.dispatchEvent(new Event('seeked'));
      }
      assert.equal(audio.volume, 0);
      now += 465;
      audio.currentTime += .465;
      audio.dispatchEvent(new Event('timeupdate'));
      assert.equal(audio.volume, .7);
      assert.equal(audio.muted, scenario === 'mute');
      assert.equal(audio.plays, plays);
    });
  }
});

test('a seek across missing bytes can drain output from an already playing decoder', async t => {
  for (const kind of ['short', 'follow', 'cancel', 'level', 'native-wait', 'buffered', 'other-range', 'detached', 'lost-event']) {
    await t.test(kind, async t => {
      const client = new FakeClient({ playing: true, connected: true, playbackVersion: 2 });
      const audio = new FakeAudio();
      audio.readyState = 4;
      let now = 0, through = kind === 'buffered' ? 90 : 28;
      audio.buffered = { length: 1, start: () => 0, end: () => through };
      const player = new AudioPlayer(client, { audio, syncInterval: 0, monotonicNow: () => now });
      t.after(() => player.destroy());
      await flush();
      const plays = audio.plays;
      audio.currentTime = 12;
      client.state.expectedPosition = 12;
      audio.dispatchEvent(new Event('timeupdate'));
      let sourceEnd = 12;
      audio.played = { length: 2, start: i => i ? 10 : 0, end: i => {
        if (kind === 'detached') throw new Error('range invalidated');
        return i && kind !== 'other-range' ? sourceEnd : i ? 11 : 4;
      } };
      client.emit({ playbackVersion: 3, expectedPosition: 53 });
      // As soon as seeking starts, played may already include the new time.
      sourceEnd = 11;
      audio.seeking = true;
      if (kind === 'native-wait') audio.readyState = 1;
      audio.dispatchEvent(new Event('seeking'));
      if (kind === 'buffered') {
        assert.equal(audio.volume, .4, 'buffered scrubbing stays responsive');
        return;
      }
      assert.equal(audio.volume, 0);
      now = kind === 'follow' ? 2560 : 250;
      client.state.expectedPosition = 53 + now / 1000;
      audio.readyState = 4;
      through = 90;
      audio.seeking = false;
      if (kind !== 'lost-event') audio.dispatchEvent(new Event('seeked'));
      if (kind === 'native-wait') {
        assert.equal(audio.volume, .4);
        return;
      }
      if (kind === 'follow') {
        assert.equal(audio.currentTime, 55.56);
        audio.dispatchEvent(new Event('seeked'));
      }
      const at = now;
      const landing = audio.currentTime;
      const advance = ms => {
        now = at + ms;
        audio.currentTime = landing + ms / 1000;
        client.state.expectedPosition = 53 + now / 1000;
        audio.dispatchEvent(new Event('timeupdate'));
      };
      advance(600);
      if (kind === 'other-range' || kind === 'detached') {
        assert.equal(audio.volume, .4);
        return;
      }
      assert.equal(player.getStatus().state, 'loading');
      assert.equal(audio.volume, 0);
      if (kind === 'cancel') {
        client.emit({ playing: false, playbackVersion: 4 });
        assert.ok(audio.paused);
        assert.equal(audio.volume, .4);
        return;
      }
      if (kind === 'level') client.emit({ volume: .62, muted: true });
      if (kind !== 'lost-event') {
        advance(1580);
        assert.equal(audio.volume, 0, 'the clock advances before the old segment leaves the output');
      }
      advance(1680);
      assert.equal(audio.volume, kind === 'level' ? .62 : .4);
      assert.equal(audio.muted, kind === 'level');
      assert.equal(audio.plays, plays);
      assert.equal(audio.paused, false);
      assert.equal(client.calls.filter(([k]) => k === 'resolve').length, 1);
    });
  }
});

test('late buffered ranges must match both the original seek and the new position', async t => {
  for (const scenario of ['match', 'jump', 'mismatch', 'expired', 'hidden', 'clock', 'unsupported', 'short']) {
    await t.test(scenario, async t => {
      const client = new FakeClient({ playing: true, playbackVersion: 1, connected: true });
      const audio = new FakeAudio();
      const visibilityTarget = new EventTarget();
      audio.readyState = 4;
      let through = 28;
      let now = 0;
      audio.buffered = { length: 1, start: () => 0, end: () => through };
      const player = new AudioPlayer(client, { audio, syncInterval: 0, visibilityTarget, monotonicNow: () => now });
      t.after(() => player.destroy());
      await flush();
      client.emit({ playbackVersion: 2, expectedPosition: 53 });
      audio.seeking = true;
      audio.dispatchEvent(new Event('seeking'));
      now = scenario === 'short' ? 250 : 2550;
      audio.seeking = false;
      if (scenario === 'mismatch') audio.currentTime += 1;
      client.state.expectedPosition += now / 1000;
      audio.dispatchEvent(new Event('seeked'));
      audio.currentTime += .31;
      now += 350;
      client.emit({ expectedPosition: 53 + now / 1000 });
      assert.equal(audio.volume, 0);
      assert.equal(player.getStatus().state, 'loading');
      if (scenario !== 'unsupported') through = 90;
      now += scenario === 'expired' ? 520 : 190;
      visibilityTarget.hidden = scenario === 'hidden';
      client.state.expectedPosition = 53 + now / 1000;
      client.state.clockTrusted = scenario !== 'clock';
      audio.currentTime += scenario === 'jump' ? 1.5 : .15;
      const landed = audio.currentTime;
      audio.dispatchEvent(new Event('timeupdate'));
      if (scenario === 'match') {
        assert.equal(audio.currentTime, client.state.expectedPosition);
        assert.equal(audio.volume, 0, 'skip stale samples while the second seek settles');
        audio.dispatchEvent(new Event('seeked'));
        now += 540;
        audio.currentTime += .45;
        audio.dispatchEvent(new Event('timeupdate'));
      } else {
        assert.equal(audio.currentTime, landed);
        if (scenario === 'unsupported') {
          now += 320;
          audio.dispatchEvent(new Event('timeupdate'));
        }
      }
      assert.equal(audio.volume, .4);
      assert.equal(audio.paused, false);
    });
  }
});

test('an interrupted native seek cannot strand the active source at zero volume', async t => {
  for (const scenario of ['no-seeked', 'offline', 'offline-buffered', 'remote-pause', 'stall', 'paused-stall']) {
    await t.test(scenario, async t => {
      const client = new FakeClient({ playing: true, connected: true, playbackVersion: 2 });
      const audio = new FakeAudio();
      audio.readyState = 4;
      let now = 0, through = 28;
      audio.buffered = { length: 1, start: () => 0, end: () => through };
      const player = new AudioPlayer(client, { audio, syncInterval: 0, storage: null, monotonicNow: () => now });
      t.after(() => player.destroy());
      await flush();
      client.emit({ playbackVersion: 3, expectedPosition: 53 });
      audio.seeking = true;
      audio.dispatchEvent(new Event('seeking'));
      assert.equal(audio.volume, 0);
      if (scenario === 'remote-pause') {
        client.emit({ playing: false, playbackVersion: 4 });
        assert.ok(audio.paused);
        assert.equal(audio.volume, .4);
        return;
      }
      if (scenario.endsWith('stall')) {
        if (scenario === 'paused-stall') audio.pause();
        player._checkStall();
        now = 5100;
        client.state.expectedPosition = 58.1;
        player._checkStall();
        await flush();
        assert.equal(client.calls.filter(([k]) => k === 'resolve').length, 2);
        through = 90;
        audio.seeking = false;
        audio.dispatchEvent(new Event('canplay'));
        await flush();
        assert.equal(audio.volume, .4);
        assert.equal(audio.paused, false);
        return;
      }
      if (scenario === 'offline') {
        client.emit({ connected: false, recoveringSync: true });
        assert.ok(audio.paused, 'a gap has no buffered output to hold');
        assert.equal(audio.volume, .4);
        return;
      }
      through = 90;
      if (scenario === 'offline-buffered') {
        client.emit({ connected: false, recoveringSync: true });
        assert.equal(audio.paused, false);
        assert.equal(audio.volume, 0);
      }
      audio.seeking = false;
      now = 1000;
      client.state.expectedPosition = 54;
      audio.currentTime = 53.9;
      audio.dispatchEvent(new Event('timeupdate'));
      assert.equal(audio.volume, .4, 'a time update alone can establish progress');
      assert.equal(client.calls.filter(([k]) => k === 'resolve').length, 1);
    });
  }
});

test('a known gap that fills promptly avoids a needless decoder restart after seeking', async t => {
  const client = new FakeClient({ playing: true, playbackVersion: 1 });
  const audio = new FakeAudio();
  audio.readyState = 4;
  let now = 0, through = 28;
  audio.buffered = { length: 1, start: () => 0, end: () => through };
  const player = new AudioPlayer(client, { audio, syncInterval: 0, monotonicNow: () => now });
  t.after(() => player.destroy());
  await flush();
  client.emit({ playbackVersion: 2, expectedPosition: 53 });
  audio.dispatchEvent(new Event('seeked'));
  now = 330;
  through = 90;
  client.state.expectedPosition = 53.33;
  audio.dispatchEvent(new Event('progress'));
  for (now = 500; now <= 6200; now += 250) {
    const t = 53 + Math.max(0, now / 1000 - .62);
    audio.currentTime = t;
    client.emit({ expectedPosition: 53 + now / 1000 });
    assert.equal(audio.currentTime, t);
    assert.equal(audio.playbackRate, 1);
  }
  assert.equal(player.getStatus().state, 'playing');
});

test('a slow native seek can catch up once before replaying stale audio, and only on the original timeline', async t => {
  for (const cause of ['slow', 'timeout-clock', 'hidden', 'new-target', 'insufficient', 'local-pause', 'disconnected', 'new-version']) {
    await t.test(cause, async t => {
      const client = new FakeClient({ playing: true, playbackVersion: 1, connected: true });
      const audio = new FakeAudio();
      audio.readyState = 4;
      let now = 0;
      const visibilityTarget = new EventTarget();
      audio.buffered = { length: 1, start: () => 0, end: () => cause === 'insufficient' ? 54 : 90 };
      const diagnostics = [];
      client.reportDiagnostic = (type, value) => {
        if (type === 'drift-correction') diagnostics.push(value.code);
      };
      const player = new AudioPlayer(client, { audio, syncInterval: 0, visibilityTarget, monotonicNow: () => now });
      t.after(() => player.destroy());
      await flush();
      client.emit({ playbackVersion: 2, expectedPosition: 53 });
      audio.seeking = true;
      audio.readyState = 1;
      audio.dispatchEvent(new Event('waiting'));
      now = 2560;
      visibilityTarget.hidden = cause === 'hidden';
      client.emit({ playbackVersion: cause === 'new-version' ? 3 : 2, expectedPosition: cause === 'new-target' ? 64 : 55.56,
        clockTrusted: cause !== 'timeout-clock', localRoomPaused: cause === 'local-pause', connected: cause !== 'disconnected' });
      audio.seeking = false;
      audio.readyState = 4;
      audio.dispatchEvent(new Event('seeked'));
      if (cause === 'slow') {
        assert.equal(audio.currentTime, 55.56);
        // A second delayed seeked must not recursively schedule corrections.
        now += 2560;
        client.state.expectedPosition += 2.56;
        audio.dispatchEvent(new Event('waiting'));
        audio.dispatchEvent(new Event('seeked'));
        assert.equal(audio.currentTime, 55.56);
      } else if (cause === 'new-version') {
        assert.equal(audio.currentTime, 55.56, 'the newer request replaces the late one');
      } else {
        assert.equal(audio.currentTime, 53);
      }
      assert.equal(diagnostics.filter(code => code === 'delayed-seek').length, cause === 'slow' ? 1 : 0);
    });
  }
});


test('a slow seek resumes buffered audio before catching up to the moving room clock', async t => {
  const client = new FakeClient({ playing: true, playbackVersion: 1 });
  const audio = new FakeAudio();
  audio.readyState = 4;
  let bufferedEnd = 42;
  audio.buffered = { length: 1, start: () => 40, end: () => bufferedEnd };
  let now = 0;
  const player = new AudioPlayer(client, { audio, syncInterval: 0, monotonicNow: () => now });
  t.after(() => player.destroy());
  await flush();

  client.emit({ playbackVersion: 2, expectedPosition: 40 });
  assert.equal(audio.currentTime, 40);
  audio.seeking = true;
  audio.readyState = 1;
  audio.dispatchEvent(new Event('waiting'));
  client.emit({ expectedPosition: 45 });
  assert.equal(player.getStatus().state, 'loading');

  audio.seeking = false;
  audio.readyState = 4;
  audio.dispatchEvent(new Event('canplay'));
  audio.dispatchEvent(new Event('playing'));
  client.emit({ expectedPosition: 46 });
  assert.equal(player.getStatus().state, 'playing');
  assert.equal(audio.currentTime, 40, 'an unbuffered automatic correction cannot restart the wait');
  assert.equal(audio.playbackRate, 1, 'keep the current buffered source at its original rate');

  now = 1000;
  bufferedEnd = 50;
  client.emit({ expectedPosition: 47 });
  assert.equal(audio.currentTime, 47, 'the room clock wins once buffered locally');
  assert.equal(audio.playbackRate, 1);

  audio.seeking = true;
  audio.dispatchEvent(new Event('waiting'));
  audio.seeking = false;
  client.emit({ playbackVersion: 3, expectedPosition: 81 });
  assert.equal(audio.currentTime, 81, 'a new explicit seek is never delayed by recovery');
});

test('autoplay rejection is blocked, never playing, until an explicit unlock succeeds', async () => {
  const client = new FakeClient({ playing: true });
  const audio = new FakeAudio();
  audio.rejectPlay = Object.assign(new Error('gesture needed'), { name: 'NotAllowedError' });
  let blocked = 0;
  const player = new AudioPlayer(client, { audio, onBlocked: () => ++blocked });
  await flush();
  assert.equal(player.getStatus().state, 'blocked');
  assert.equal(blocked, 1);
  client.emit({ volume: .7 });
  assert.equal(audio.plays, 1);
  audio.rejectPlay = null;
  await player.unlock();
  assert.equal(player.getStatus().state, 'playing');
  player.destroy();
});

test('resolved play followed by a system pause backs off and stops locally until a gesture', async t => {
  for (const timing of ['before-resolution', 'after-resolution']) await t.test(timing, async t => {
    const client = new FakeClient({ playing: true, connected: true, playbackVersion: 2, queue: [] });
    const audio = new FakeAudio();
    const blocks = [], diagnostics = [];
    let now = 0;
    client.reportDiagnostic = (type, data) => diagnostics.push([type, data]);
    const play = audio.play.bind(audio);
    audio.play = () => {
      const promise = play();
      if (timing === 'before-resolution') audio.pause();
      return promise;
    };
    const player = new AudioPlayer(client, { audio, syncInterval: 0, monotonicNow: () => now,
      onBlocked: error => blocks.push(error.code) });
    t.after(() => player.destroy());
    await flush();
    if (timing === 'before-resolution') assert.notEqual(player.getStatus().state, 'playing');
    const attempts = [];
    for (let i = 1; i <= 40; ++i) {
      audio.pause();
      audio.dispatchEvent(new Event('pause'));
      now += 100;
      client.emit({ revision: i + 1, expectedPosition: 10 + now / 1000 });
      await flush();
      if (i <= 9) attempts.push(audio.plays);
    }
    assert.deepEqual(attempts, [1, 1, 2, 2, 2, 2, 2, 2, 3]);
    assert.equal(audio.plays, 3);
    assert.equal(player.getStatus().state, 'blocked');
    assert.deepEqual(blocks, ['OUTPUT_INTERRUPTED']);
    assert.equal(diagnostics.filter(([type, data]) => type === 'playback-stall' && data.code === blocks[0]).length, 1);
    assert.deepEqual(client.calls.map(([method]) => method), ['resolve']);
    audio.play = play;
    assert.equal(await player.unlock(), true);
    assert.equal(player.getStatus().state, 'playing');
    assert.equal(audio.plays, 4);
    assert.equal(audio.paused, false);
  });
});

test('real progress and voluntary pauses restore the automatic start budget', async t => {
  const client = new FakeClient({ playing: true, connected: true, playbackVersion: 2, queue: [] });
  const audio = new FakeAudio();
  let now = 0;
  const player = new AudioPlayer(client, { audio, syncInterval: 0, monotonicNow: () => now });
  t.after(() => player.destroy());
  await flush();
  for (let i = 0; i < 8; i++) {
    if (i < 4) {
      now += 600;
      audio.currentTime += .6;
      audio.dispatchEvent(new Event('timeupdate'));
      audio.pause();
    } else client.emit({ playing: false });
    client.emit({ playing: true, expectedPosition: audio.currentTime });
    await flush();
    assert.equal(player.getStatus().state, 'playing');
    assert.equal(audio.paused, false);
  }
  assert.equal(audio.plays, 9);
});

test('a slower old resolve cannot replace the current song', async () => {
  const client = new FakeClient();
  let resolveFirst;
  client.resolve = id => id === track.id ? new Promise(resolve => { resolveFirst = resolve; }) : Promise.resolve({ url: 'https://aqqmusic.tc.qq.com/second.m4a', kind: 'full' });
  const audio = new FakeAudio();
  const player = new AudioPlayer(client, { audio });
  client.emit({ currentId: track2.id, current: track2 });
  await flush();
  resolveFirst({ url: 'https://m10.music.126.net/old.mp3', kind: 'full' });
  await flush();
  assert.equal(audio.src, 'https://aqqmusic.tc.qq.com/second.m4a');
  assert.equal(player.getStatus().currentId, track2.id);
  player.destroy();
});

test('previews are refused without changing the room; a full end notifies the room', async () => {
  const previewClient = new FakeClient({ playing: true });
  previewClient.resolve = async () => ({ url: 'https://m10.music.126.net/preview.mp3', kind: 'preview' });
  const previewAudio = new FakeAudio();
  previewAudio.duration = 30;
  const preview = new AudioPlayer(previewClient, { audio: previewAudio });
  await flush();
  previewAudio.currentTime = 30;
  previewAudio.dispatchEvent(new Event('ended'));
  await flush();
  assert.equal(preview.getStatus().previewEnded, true);
  assert.equal(preview.getStatus().code, 'FULL_AUDIO_REQUIRED');
  assert.equal(previewAudio.src, '');
  assert.equal(previewAudio.plays, 0);
  assert.equal(previewClient.calls.some(([action]) => action === 'ended'), false);
  previewClient.emit({ expectedPosition: 2, playing: false });
  assert.equal(previewAudio.currentTime, 30, 'a room seek must not turn a refused trial into full-song playback');
  assert.equal(preview.getStatus().state, 'error');
  preview.destroy();

  const fullClient = new FakeClient({ playing: true, expectedPosition: 100 });
  const fullAudio = new FakeAudio();
  const full = new AudioPlayer(fullClient, { audio: fullAudio });
  await flush();
  fullAudio.currentTime = 100;
  fullAudio.dispatchEvent(new Event('ended'));
  await flush();
  assert.ok(fullClient.calls.some(([action]) => action === 'history'));
  assert.ok(fullClient.calls.some(([action]) => action === 'ended'));
  full.destroy();
});

test('a final solo seek records only locally rendered, ended media, without issuing another advance', async t => {
  for (const mode of ['seeked-only', 'duplicate-ended', 'fresh-load', 'not-ended', 'new-scope', 'local-pause', 'explicit-pause']) {
    await t.test(mode, async t => {
      const client = new FakeClient({ playing: mode !== 'fresh-load', connected: true, scopeVersion: 1, playbackVersion: 2 });
      const audio = new FakeAudio();
      const player = new AudioPlayer(client, { audio, syncInterval: 0 });
      t.after(() => player.destroy());
      await flush();
      client.emit({ playing: false, expectedPosition: 100, playbackVersion: 4,
        soloFinishedNaturally: mode !== 'explicit-pause', scopeVersion: mode === 'new-scope' ? 2 : 1,
        localRoomPaused: mode === 'local-pause' });
      audio.currentTime = 100;
      audio.ended = mode !== 'not-ended';
      audio.dispatchEvent(new Event('seeked'));
      if (mode === 'duplicate-ended') audio.dispatchEvent(new Event('ended'));
      await flush();
      const writes = client.calls.filter(([action]) => action === 'history' || action === 'ended');
      assert.deepEqual(writes, ['seeked-only', 'duplicate-ended'].includes(mode) ? [['history', track.id]] : []);
    });
  }
});

test('unavailable media refreshes metadata once and never advances the queue', async () => {
  const client = new FakeClient({ playing: true });
  const audio = new FakeAudio();
  const errors = [];
  const player = new AudioPlayer(client, { audio, onError: error => errors.push(error) });
  await flush();
  audio.error = { code: 2 };
  audio.dispatchEvent(new Event('error'));
  await flush();
  audio.dispatchEvent(new Event('error'));
  await flush();
  assert.equal(client.calls.filter(([action]) => action === 'resolve').length, 2);
  assert.equal(client.calls.some(([action]) => action === 'ended'), false);
  assert.equal(player.getStatus().state, 'error');
  assert.equal(errors.length, 1);
  player.destroy();
});

test('a sync tick between the physical end and its queued event never restarts the finished audio', async t => {
  const client = new FakeClient({ playing: true, connected: true, playbackVersion: 2 });
  const audio = new FakeAudio();
  audio.readyState = 4;
  const player = new AudioPlayer(client, { audio, syncInterval: 0 });
  t.after(() => player.destroy());
  await flush();
  const starts = audio.plays;
  audio.currentTime = audio.duration;
  audio.ended = audio.paused = true;
  client.emit({ expectedPosition: audio.duration });
  audio.dispatchEvent(new Event('canplay'));
  await flush();
  assert.equal(audio.plays, starts);
  assert.equal(audio.paused, true);
  audio.dispatchEvent(new Event('ended'));
  audio.dispatchEvent(new Event('ended'));
  await flush();
  assert.equal(client.calls.filter(([key]) => key === 'ended').length, 1);
  assert.equal(client.calls.filter(([key]) => key === 'history').length, 1);
  // A new timeline can legitimately seek back before the ended flag clears.
  client.emit({ expectedPosition: 0, playbackVersion: 3 });
  await flush();
  assert.equal(audio.currentTime, 0);
  assert.equal(audio.plays, starts + 1);
});

test('expected concurrent playback-end conflicts do not surface as media errors', async () => {
  for (const code of ['stale-playback', 'not-ended', 'room-busy']) {
    const client = new FakeClient({ playing: true, expectedPosition: 100 });
    client.onEnded = async () => { throw new ApiError('A newer room operation won', { code, status: 409 }); };
    const audio = new FakeAudio();
    const errors = [];
    const player = new AudioPlayer(client, { audio, onError: error => errors.push(error) });
    await flush();
    audio.currentTime = 100;
    audio.dispatchEvent(new Event('ended'));
    await flush();
    assert.equal(errors.length, 0, code);
    player.destroy();
  }
});

const losslessQuality = { level: 'lossless', label: '无损', format: 'flac', lossless: true, bitrate: 892000, bitDepth: 16, sampleRate: 44100 };
const lossyQuality = { level: 'exhigh', label: '极高', format: 'mp3', lossless: false, bitrate: 320000, bitDepth: null, sampleRate: 44100 };

test('account changes reload only the device source and preserve shared song, progress and playback intent', async () => {
  const client = new FakeClient();
  const audio = new FakeAudio();
  const player = new AudioPlayer(client, { audio, syncInterval: 0 });
  await flush();
  const before = JSON.stringify(client.state);
  client.resolve = async () => ({ url: 'https://m10.music.126.net/member.flac', kind: 'full', quality: losslessQuality });
  await player.reloadSource();
  assert.equal(audio.src, 'https://m10.music.126.net/member.flac');
  assert.equal(player.getStatus().quality.lossless, true);
  assert.equal(JSON.stringify(client.state), before);
  assert.equal(client.calls.filter(([action]) => action === 'resolve').length, 2);
  assert.equal(client.calls.filter(([action]) => action !== 'resolve').length, 0);
  client.resolve = async () => ({ url: 'https://m10.music.126.net/anonymous.mp3', kind: 'full', quality: lossyQuality });
  await player.reloadSource();
  assert.equal(audio.src, 'https://m10.music.126.net/anonymous.mp3');
  assert.equal(player.getStatus().quality.lossless, false);
  assert.equal(JSON.stringify(client.state), before);
  player.destroy();
});

test('master and Hi-Res labels remain distinct without inventing bit depth or sample rate', () => {
  const status = { state: 'paused', quality: { ...losslessQuality, level: 'jymaster', label: '超清母带', bitDepth: null, sampleRate: null } };
  assert.equal(formatAudioQuality(status, { compact: true }), 'FLAC 母带');
  assert.doesNotMatch(formatAudioQuality(status), /Hi-Res|bit|kHz/);
  status.quality.level = 'hires';
  assert.equal(formatAudioQuality(status, { compact: true }), 'FLAC 无损');
  assert.doesNotMatch(formatAudioQuality(status), /bit|kHz/);
  assert.match(audioQualityExplanation(status), /位深或采样率尚未确认/);
  status.quality.bitDepth = 24;
  status.quality.sampleRate = 96000;
  assert.equal(formatAudioQuality(status, { compact: true }), 'FLAC Hi-Res');
  status.quality.level = 'lossless';
  assert.equal(formatAudioQuality(status, { compact: true }), 'FLAC 无损');
});

test('Hi-Res labels follow confirmed depth or sample-rate elevation within supported metadata bounds', () => {
  const status = (bitDepth, sampleRate) => ({ state: 'paused', quality: { ...losslessQuality, level: 'hires', bitDepth, sampleRate } });
  for (const [bitDepth, sampleRate] of [[24, 44100], [24, 48000], [16, 96000], [24, 96000]]) {
    assert.equal(formatAudioQuality(status(bitDepth, sampleRate), { compact: true }), 'FLAC Hi-Res');
  }
  for (const [bitDepth, sampleRate] of [[16, 44100], [16, 48000], [null, 96000], [24, null], [64, 96000], [24, 96], [24, 800000]]) {
    assert.equal(formatAudioQuality(status(bitDepth, sampleRate), { compact: true }), 'FLAC 无损');
  }
  for (const [bitDepth, sampleRate] of [[null, 96000], [24, null], [64, 96000], [24, 96], [24, 800000]]) {
    assert.match(audioQualityExplanation(status(bitDepth, sampleRate)), /位深或采样率尚未确认/);
  }
});

test('a limited lossless source describes unavailable higher tiers without denying its actual lossless quality', () => {
  const status = { state: 'paused', quality: losslessQuality, requestedQuality: 'highest-lossless', qualityLimited: true };
  assert.equal(formatAudioQuality(status, { compact: true }), 'FLAC 无损');
  assert.match(formatAudioQuality(status), /更高档位未获平台提供/);
  assert.doesNotMatch(formatAudioQuality(status), /无损不可用/);
});

test('actual resolved quality is retained as an isolated snapshot and cleared on source failure', async () => {
  const client = new FakeClient();
  const resolved = { url: 'https://m10.music.126.net/song.flac', kind: 'full', quality: { ...losslessQuality }, requestedQuality: 'highest-lossless', qualityLimited: false };
  client.resolve = async () => resolved;
  const audio = new FakeAudio();
  const emitted = [];
  const player = new AudioPlayer(client, { audio, syncInterval: 0, onStatus: status => emitted.push(status) });
  await flush();
  assert.deepEqual(player.getStatus().quality, losslessQuality);
  assert.equal(player.getStatus().requestedQuality, 'highest-lossless');
  assert.equal(player.getStatus().qualityLimited, false);
  assert.equal(formatAudioQuality(player.getStatus(), { compact: true }), 'FLAC 无损');
  assert.match(formatAudioQuality(player.getStatus()), /16 bit.*44\.1 kHz/);
  const snapshot = player.getStatus();
  snapshot.quality.lossless = false;
  emitted.at(-1).quality.label = 'Changed';
  resolved.quality.bitrate = 1;
  assert.deepEqual(player.getStatus().quality, losslessQuality, 'UI and resolver objects cannot mutate the retained quality');
  audio.error = { code: 1 };
  audio.dispatchEvent(new Event('error'));
  assert.equal(player.getStatus().quality, null);
  assert.equal(player.getStatus().requestedQuality, null);
  assert.equal(player.getStatus().qualityLimited, false);
  assert.equal(formatAudioQuality(player.getStatus()), '');
  player.destroy();
});

test('requesting highest lossless cannot fabricate a lossless badge and fallback is labeled from actual audio', async () => {
  assert.equal(formatAudioQuality({ state: 'loading', requestedQuality: 'highest-lossless' }), '');
  const client = new FakeClient();
  client.resolve = async () => ({ url: 'https://m10.music.126.net/fallback.mp3', kind: 'full', quality: lossyQuality, requestedQuality: 'highest-lossless', qualityLimited: true });
  const audio = new FakeAudio();
  const player = new AudioPlayer(client, { audio, syncInterval: 0 });
  await flush();
  assert.equal(player.getStatus().quality.lossless, false);
  assert.equal(formatAudioQuality(player.getStatus(), { compact: true }), 'MP3 320k');
  assert.match(formatAudioQuality(player.getStatus()), /^MP3 320kbps/);
  assert.match(formatAudioQuality(player.getStatus()), /当前授权可用音质，无损不可用/);
  assert.doesNotMatch(formatAudioQuality(player.getStatus(), { compact: true }), /无损|Hi-Res/);
  player.destroy();
});

test('switching tracks clears the prior quality until the new source resolves', async () => {
  const client = new FakeClient();
  let finishSecond;
  client.resolve = id => id === track.id
    ? Promise.resolve({ url: 'https://m10.music.126.net/song.flac', kind: 'full', quality: losslessQuality, requestedQuality: 'highest-lossless' })
    : new Promise(resolve => { finishSecond = resolve; });
  const audio = new FakeAudio();
  const player = new AudioPlayer(client, { audio, syncInterval: 0 });
  await flush();
  assert.equal(player.getStatus().quality.lossless, true);
  client.emit({ currentId: track2.id, current: track2 });
  assert.equal(player.getStatus().state, 'loading');
  assert.equal(player.getStatus().quality, null);
  assert.equal(formatAudioQuality(player.getStatus(), { compact: true }), '');
  finishSecond({ url: 'https://aqqmusic.tc.qq.com/song.m4a', kind: 'full', requestedQuality: 'highest-lossless' });
  await flush();
  assert.equal(player.getStatus().quality, null);
  assert.equal(player.getStatus().requestedQuality, 'highest-lossless');
  assert.equal(formatAudioQuality(player.getStatus()), '');
  player.destroy();
});

test('resolve forwards device quality as URL metadata without changing the shared room', async () => {
  const paths = [];
  const client = new RoomClient({
    fetchImpl: async path => { paths.push(path); return json(String(path).includes('/api/resolve?') ? { url: 'https://aqqmusic.tc.qq.com/song.flac', kind: 'full' } : bootstrap()); },
    clock: () => 100_000, storage: null, pollInterval: 0,
  });
  await client.connect();
  const before = client.getState();
  await client.resolveTrack('qq:a+b', { quality: 'hires' });
  const query = new URL(paths.at(-1), 'http://localhost').searchParams;
  assert.equal(query.get('trackId'), 'qq:a+b');
  assert.equal(query.get('quality'), 'hires');
  assert.equal(client.getState().revision, before.revision);
  assert.equal(client.getState().currentId, before.currentId);
  client.disconnect();
});

test('device quality persists and reuses the same audio at the latest shared position and playback intent', async () => {
  for (const playing of [false, true]) {
    const saved = new Map([[AUDIO_QUALITY_STORAGE_KEY, 'standard']]);
    const storage = { getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value) };
    const client = new FakeClient({ playing, expectedPosition: 42.25 });
    client.resolve = async (_id, { quality }) => ({ url: `https://aqqmusic.tc.qq.com/${quality}.mp3`, kind: 'full', quality: lossyQuality, requestedQuality: quality });
    const audio = new FakeAudio();
    const player = new AudioPlayer(client, { audio, storage, syncInterval: 0 });
    await flush();
    assert.equal(client.calls[0][2], 'standard');
    const roomBefore = JSON.stringify(client.state);
    await player.setQualityPreference('high');
    await flush();
    assert.equal(player.audio, audio);
    assert.equal(audio.currentTime, 42.25);
    assert.equal(audio.paused, !playing);
    assert.equal(JSON.stringify(client.state), roomBefore);
    assert.equal(client.calls.filter(([action]) => action !== 'resolve').length, 0);
    assert.equal(saved.get(AUDIO_QUALITY_STORAGE_KEY), 'high');
    const resolves = client.calls.length;
    assert.equal(await player.setQualityPreference('high'), false);
    assert.equal(client.calls.length, resolves);
    player.destroy();
  }
});

test('device loudness adjusts actual media volume without reloading or writing shared playback', async t => {
  const saved = new Map();
  const storage = { getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value) };
  const client = new FakeClient({ playing: true, volume: 0.8 });
  client.resolve = async id => ({ url: 'https://m10.music.126.net/test.mp3', kind: 'full',
    ...(id === client.state.currentId && id !== track2.id ? { loudnessGainDb: -6 } : {}) });
  const audio = new FakeAudio();
  const player = new AudioPlayer(client, { audio, storage, syncInterval: 0 });
  t.after(() => player.destroy());
  await flush();
  assert.equal(audio.volume, 0.8);
  const calls = client.calls.length;
  player.setLoudnessNormalization(true);
  assert.equal(saved.get(LOUDNESS_STORAGE_KEY), '1');
  assert.ok(Math.abs(audio.volume - 0.8 * 10 ** (-6 / 20)) < 0.001);
  assert.equal(client.calls.length, calls);
  assert.equal(audio.paused, false);
  client.emit({ currentId: track2.id, current: track2 });
  await flush();
  assert.equal(player.getStatus().loudnessGainDb, null);
  assert.equal(audio.volume, 0.8);
});

test('empty rooms and unavailable device storage still allow a valid local preference', async () => {
  const client = new FakeClient({ currentId: null, current: null });
  const storage = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  const player = new AudioPlayer(client, { audio: new FakeAudio(), storage, syncInterval: 0 });
  assert.equal(player.getStatus().qualityPreference, 'auto');
  await player.setQualityPreference('lossless');
  assert.equal(player.getStatus().qualityPreference, 'lossless');
  assert.equal(player.getStatus().quality, null);
  assert.equal(client.calls.length, 0);
  await assert.rejects(player.setQualityPreference('invented'), /无效/);
  player.destroy();
  const invalid = new AudioPlayer(client, { audio: new FakeAudio(), storage: { getItem: () => 'invented' }, syncInterval: 0 });
  assert.equal(invalid.getStatus().qualityPreference, 'auto');
  invalid.destroy();
});

test('a pending quality source cannot publish media zero as the shared timeline before metadata', async () => {
  const client = new FakeClient({ expectedPosition: 42.25 });
  const audio = new FakeAudio();
  audio.readyState = 0;
  const player = new AudioPlayer(client, { audio, storage: null, syncInterval: 0 });
  await flush();
  client.emit({ volume: .5 });
  assert.equal(client.sample.active, false);
  assert.equal(client.state.expectedPosition, 42.25);
  audio.readyState = 1;
  audio.dispatchEvent(new Event('loadedmetadata'));
  assert.equal(audio.currentTime, 42.25);
  assert.equal(client.sample.active, true);
  player.destroy();
});

test('a browser with no FLAC decoder disables lossless options and combines real fallback reasons', async () => {
  const client = new FakeClient();
  client.resolve = async (_id, { quality }) => ({ url: 'https://aqqmusic.tc.qq.com/song.mp3', kind: 'full', quality: lossyQuality, requestedQuality: quality, fallbackReason: '此曲目仅提供 320 kbps 完整音源。', qualityLimited: true });
  const audio = new FakeAudio();
  audio.canPlayType = () => '';
  const player = new AudioPlayer(client, { audio, storage: { getItem: () => 'hires' }, syncInterval: 0 });
  await flush();
  assert.equal(player.getStatus().qualityPreference, 'hires');
  assert.equal(client.calls[0][2], 'high');
  assert.equal(player.getQualityOptions().find(option => option.value === 'lossless').disabled, true);
  assert.equal(player.getQualityOptions().find(option => option.value === 'hires').disabled, true);
  assert.match(player.getStatus().fallbackReason, /浏览器不支持 FLAC/);
  assert.match(player.getStatus().fallbackReason, /此曲目仅提供/);
  assert.match(audioQualityExplanation(player.getStatus()), /MP3 320kbps/);
  assert.doesNotMatch(formatAudioQuality(player.getStatus(), { compact: true }), /Hi-Res|无损/);
  await assert.rejects(player.setQualityPreference('lossless'), /浏览器不支持/);
  assert.equal(client.calls.length, 1);
  player.destroy();

  const maybeAudio = new FakeAudio();
  maybeAudio.canPlayType = () => 'maybe';
  const maybe = new AudioPlayer(new FakeClient(), { audio: maybeAudio, storage: null, syncInterval: 0 });
  assert.equal(maybe.getQualityOptions().some(option => option.disabled), false);
  maybe.destroy();
});

test('an older quality request cannot overwrite a later source, preference or fallback reason', async () => {
  const client = new FakeClient();
  let finishLossless;
  client.resolve = async (_id, { quality }) => quality === 'lossless'
    ? new Promise(resolve => { finishLossless = resolve; })
    : { url: 'https://aqqmusic.tc.qq.com/high.mp3', kind: 'full', quality: lossyQuality, requestedQuality: quality, fallbackReason: quality === 'high' ? '高品质完整音源。' : null };
  const audio = new FakeAudio();
  const player = new AudioPlayer(client, { audio, storage: null, syncInterval: 0 });
  await flush();
  const pending = player.setQualityPreference('lossless');
  await player.setQualityPreference('high');
  finishLossless({ url: 'https://aqqmusic.tc.qq.com/old.flac', kind: 'full', quality: losslessQuality, fallbackReason: '旧请求。' });
  await pending;
  assert.equal(audio.src, 'https://aqqmusic.tc.qq.com/high.mp3');
  assert.equal(player.getStatus().qualityPreference, 'high');
  assert.equal(player.getStatus().quality.lossless, false);
  assert.equal(player.getStatus().fallbackReason, '高品质完整音源。');
  player.destroy();
});

// A real WebView reported code 3 at 99 ms on a fully buffered MP3.
// Its renderer had stopped. Other code 3 failures can still be bad data.
const outputStopped = (audio, message = 'AUDIO_RENDERER_ERROR: audio render error') => {
  audio.error = { code: 3, message };
  audio.dispatchEvent(new Event('error'));
};

test('an explicit renderer failure reopens the output once at the current position, preserving quality', async t => {
  for (const quality of [lossyQuality, losslessQuality]) await t.test(quality.format, async t => {
    const client = new FakeClient({ playing: true, connected: true, playbackVersion: 7, expectedPosition: 1 });
    const events = [];
    client.reportDiagnostic = (name, fields) => events.push({ name, ...fields });
    const audio = new FakeAudio();
    audio.readyState = 4;
    audio.buffered = { length: 1, start: () => 0, end: () => 18 };
    const source = { url: 'https://m10.music.126.net/song.' + quality.format, kind: 'full', quality };
    client.resolve = async () => source;
    const player = new AudioPlayer(client, { audio, storage: null, syncInterval: 0 });
    t.after(() => player.destroy());
    await flush();
    audio.currentTime = .099;
    assert.equal(audio.paused, false);
    const before = audio.plays;
    let finish;
    client.resolve = () => new Promise(resolve => { finish = resolve; });
    outputStopped(audio, 'AUDIO_RENDERER_ERROR: audio render error (private device details)');
    assert.equal(player.getStatus().state, 'recovering-source');
    assert.equal(player.getStatus().code, 'MEDIA_OUTPUT_FAILED');
    assert.match(player.getStatus().message, /本机.*输出/);
    assert.equal(audio.paused, true);
    client.emit({ expectedPosition: 1.85 });
    audio.error = null;
    audio.currentTime = 0;
    finish(source);
    await flush();
    assert.equal(audio.plays, before + 1);
    assert.equal(audio.currentTime, 1.85);
    assert.equal(audio.paused, false);
    assert.equal(player.getStatus().quality.lossless, quality.lossless);
    assert.deepEqual(client.calls, [['resolve', track.id, 'auto'], ['resolve', track.id, 'auto']]);
    assert.deepEqual(events.filter(e => e.name === 'source-recovery').map(e => e.action), ['output', 'restored']);
    assert.equal(JSON.stringify(events).includes('private device'), false);
    outputStopped(audio);
    client.emit({});
    assert.equal(player.getStatus().state, 'error');
    assert.equal(player.getStatus().code, 'MEDIA_OUTPUT_FAILED');
    assert.match(player.getStatus().message, /本机.*重试/);
    assert.equal(audio.paused, true);
    assert.equal(client.calls.length, 2);
  });
});

test('output recovery defers to the last intent and cannot move stale audio into another scope', async t => {
  for (const end of ['pause', 'local', 'leave', 'destroy', 'unauthorized', 'timeout']) await t.test(end, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const client = new FakeClient({ playing: true, connected: true, scopeVersion: 2, playbackVersion: 7 });
    const audio = new FakeAudio();
    audio.readyState = 4;
    const player = new AudioPlayer(client, { audio, storage: null, syncInterval: 0 });
    t.after(() => player.destroy());
    await flush();
    const before = audio.plays;
    let finish, reject, signal;
    client.resolve = (id, options) => new Promise((resolve, fail) => {
      finish = resolve; reject = fail; signal = options.signal;
    });
    outputStopped(audio);
    assert.equal(player.getStatus().state, 'recovering-source');
    if (end === 'pause') client.emit({ playing: false, playbackVersion: 8 });
    if (end === 'local') client.emit({ localRoomPaused: true });
    if (end === 'leave') client.emit({ scopeVersion: 3, scopeChanging: true, connected: false, current: null, currentId: null, playing: false });
    if (end === 'destroy') player.destroy();
    if (end === 'timeout') t.mock.timers.tick(9001);
    if (end === 'unauthorized') reject(Object.assign(new Error('未授权'), { status: 403, code: 'ACCESS_DENIED' }));
    else finish({ url: 'https://m10.music.126.net/late.mp3', kind: 'full' });
    await flush();
    assert.equal(audio.plays, before);
    assert.equal(audio.paused, true);
    assert.equal(client.calls.length, 2);
    if (['destroy', 'leave', 'timeout'].includes(end)) {
      assert.equal(signal.aborted, true);
      assert.equal(audio.src, '');
    }
    if (end === 'unauthorized') assert.equal(player.getStatus().code, 'ACCESS_DENIED');
    if (end === 'timeout') assert.equal(player.getStatus().code, 'OUTPUT_RECOVERY_TIMEOUT');
  });
});

test('ordinary code 3 errors, inactive playback and stale media do not trigger output retries', async t => {
  for (const reason of ['decode', 'similar', 'empty', 'paused', 'local', 'offline', 'stale']) await t.test(reason, async t => {
    const client = new FakeClient({ playing: true, connected: true });
    const audio = new FakeAudio();
    const player = new AudioPlayer(client, { audio, storage: null, syncInterval: 0 });
    t.after(() => player.destroy());
    await flush();
    if (reason === 'paused') client.emit({ playing: false });
    if (reason === 'local') client.emit({ localRoomPaused: true });
    if (reason === 'offline') client.emit({ connected: false });
    if (reason === 'stale') audio.currentSrc = 'https://m10.music.126.net/other.mp3';
    const cases = { decode: 'PIPELINE_ERROR_DECODE: audio decode error', similar: 'AUDIO_RENDERER_ERROR_OTHER', empty: '' };
    outputStopped(audio, cases[reason]);
    await flush();
    assert.equal(client.calls.length, 1);
    if (Object.hasOwn(cases, reason)) assert.equal(player.getStatus().code, 'MEDIA_DECODE_FAILED');
    if (reason === 'stale') assert.notEqual(player.getStatus().state, 'error');
  });
});

test('a real lossless decoding failure tries high once without advancing or mutating the room', async () => {
  const client = new FakeClient({ playing: true });
  client.resolve = async (_id, { quality }) => ({ url: `https://aqqmusic.tc.qq.com/song.${quality === 'high' ? 'mp3' : 'flac'}`, kind: 'full', quality: quality === 'high' ? lossyQuality : losslessQuality, requestedQuality: quality });
  const audio = new FakeAudio();
  const player = new AudioPlayer(client, { audio, storage: null, syncInterval: 0 });
  await flush();
  const roomBefore = JSON.stringify(client.state);
  audio.error = { code: 3 };
  audio.dispatchEvent(new Event('error'));
  await flush();
  assert.deepEqual(client.calls.map(call => call[2]), ['auto', 'high']);
  assert.equal(player.getStatus().state, 'recovering-source');
  assert.equal(player.getStatus().quality, null);
  audio.error = null;
  audio.readyState = 4;
  audio.dispatchEvent(new Event('canplay'));
  await flush();
  assert.match(player.getStatus().fallbackReason, /未能解码/);
  assert.equal(player.getStatus().quality.lossless, false);
  assert.equal(audio.currentTime, client.getExpectedPosition());
  assert.equal(JSON.stringify(client.state), roomBefore);
  audio.error = { code: 3 };
  audio.dispatchEvent(new Event('error'));
  await flush();
  assert.equal(client.calls.length, 2);
  assert.equal(player.getStatus().state, 'error');
  assert.equal(player.getStatus().quality, null);
  player.destroy();
});

const publicCandidate = (changes = {}) => ({
  kind: 'client-check', source: 'netease-public-outer',
  url: 'https://music.163.com/song/media/outer/url?id=1.mp3',
  quality: null, requestedQuality: 'auto', qualityLimited: true,
  fallbackReason: '改由本机验证网易云公开外链；平台未提供可选音质和参数。', ...changes,
});

test('a missing public metadata event cannot leave selection spinning or start an unchecked source', async t => {
  for (const playing of [false, true]) await t.test(playing ? 'room' : 'solo', async t => {
    let now = 0;
    const client = new FakeClient({ playing, connected: true, playbackScope: playing ? 'room' : 'solo' });
    client.resolve = async () => publicCandidate();
    const audio = Object.assign(new FakeAudio(), { readyState: 0, duration: NaN, networkState: 2 });
    const player = new AudioPlayer(client, { audio, syncInterval: 0, monotonicNow: () => now });
    t.after(() => player.destroy());
    await flush();
    now = 14000;
    audio.dispatchEvent(new Event('progress'));
    player._checkStall();
    assert.equal(player.getStatus().state, 'loading');
    now = 16000;
    player._checkStall();
    assert.equal(player.getStatus().code, 'PUBLIC_AUDIO_UNAVAILABLE');
    Object.assign(audio, { readyState: 4, duration: 100, currentSrc: audio.src });
    audio.dispatchEvent(new Event('loadedmetadata'));
    assert.equal(player.getStatus().state, 'error');
    assert.equal(audio.plays, 0);
    assert.equal(client.calls.length, 1);
    await player.unlock();
    audio.dispatchEvent(new Event('loadedmetadata'));
    await flush();
    assert.equal(audio.plays, playing ? 1 : 0);
    assert.equal(client.calls.length, 2);
  });
});

test('public zero metadata while loading needs a matching fresh event and verified duration before playing', async t => {
  for (const outcome of ['full', 'cached', 'short', 'missing', 'wrong-source', 'switch']) await t.test(outcome, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const client = new FakeClient({ playing: true, connected: true });
    client.resolve = async id => id === track.id ? publicCandidate() : { kind: 'full', url: 'https://test.invalid/next.mp3' };
    const audio = Object.assign(new FakeAudio(), { readyState: 0, duration: NaN, networkState: 2 });
    const player = new AudioPlayer(client, { audio, syncInterval: 0 });
    t.after(() => player.destroy());
    await flush();
    Object.assign(audio, { currentSrc: audio.src, readyState: 1, duration: 0 });
    if (outcome === 'cached') audio.networkState = 1;
    audio.dispatchEvent(new Event('loadedmetadata'));
    assert.equal(player.getStatus().state, 'loading');
    assert.equal(player.getStatus().kind, 'client-check');
    assert.equal(client.sample.active, false);
    assert.equal(audio.plays, 0);
    t.mock.timers.tick(2400);
    if (outcome === 'wrong-source') audio.currentSrc = '';
    if (outcome === 'switch') {
      audio.currentSrc = '';
      audio.duration = 100;
      client.emit({ currentId: track2.id, current: track2 });
      await flush();
    }
    audio.duration = outcome === 'short' ? 30 : outcome === 'missing' ? 0 : 100;
    audio.dispatchEvent(new Event('durationchange'));
    t.mock.timers.tick(100);
    await flush();
    const ok = ['full', 'cached', 'switch'].includes(outcome);
    assert.equal(audio.plays, ok ? 1 : 0);
    assert.equal(player.getStatus().state, ok ? 'playing' : 'error');
    assert.equal(player.getStatus().currentId, outcome === 'switch' ? track2.id : track.id);
    assert.equal(client.calls.length, outcome === 'switch' ? 2 : 1);
  });
});

test('an abandoned native play promise cannot block resume or reject a newer play', async t => {
  for (const mode of ['pause', 'local', 'disconnect']) await t.test(mode, async t => {
    const client = new FakeClient({ connected: true, playing: true, joinedRoomId: 'some-room' });
    const audio = new FakeAudio();
    let reject;
    const first = new Promise((_, fail) => { reject = fail; });
    audio.play = () => { audio.paused = false; return ++audio.plays === 1 ? first : Promise.resolve(); };
    const player = new AudioPlayer(client, { audio, syncInterval: 0 });
    t.after(() => player.destroy());
    await flush();
    client.emit(mode === 'pause' ? { playing: false } : mode === 'local' ? { localRoomPaused: true } : { connected: false });
    assert.equal(audio.paused, true);
    client.emit({ playing: true, connected: true, localRoomPaused: false });
    await flush();
    reject(new DOMException('obsolete', 'NotAllowedError'));
    await flush();
    assert.equal(audio.plays, 2);
    assert.equal(player.getStatus().state, 'playing');
    assert.equal(audio.paused, false);
    assert.equal(client.calls.length, 1);
  });
});

test('a late automatic start cannot pause a newer gesture waiting for its room acknowledgement', async t => {
  const client = new FakeClient({ user: { username: 'test' }, connected: true, playing: true, playbackScope: 'room' });
  const audio = new FakeAudio();
  let release;
  const first = new Promise(resolve => { release = resolve; });
  audio.play = () => { audio.paused = false; return ++audio.plays === 1 ? first : Promise.resolve(); };
  const player = new AudioPlayer(client, { audio, syncInterval: 0 });
  t.after(() => player.destroy());
  await flush();
  client.emit({ playing: false });
  const second = player.beginRoomStart();
  assert.equal(await player.unlock(second), true);
  release();
  await flush();
  assert.equal(player.isRoomStartPending(second), true);
  assert.equal(audio.paused, false);
  assert.equal(audio.plays, 2);
});

test('a native public-source lookup resolves on the device and still holds for complete duration', async () => {
  for (const destination of ['https://m801.music.126.net/track.mp3', null, 'http://m801.music.126.net/track.mp3']) {
    const client = new FakeClient({ playing: true });
    client.resolve = async () => publicCandidate();
    const audio = new FakeAudio();
    let lookup;
    const player = new AudioPlayer(client, {
      audio, storage: null, syncInterval: 0,
      resolvePublicAudioURL: async (id, signal) => { lookup = { id, signal }; return destination; },
    });
    await flush();
    assert.equal(lookup.id, '1');
    assert.equal(audio.plays, 0);
    if (destination?.startsWith('https:')) {
      assert.equal(audio.src, destination);
      assert.equal(player.getStatus().kind, 'client-check');
    } else {
      assert.equal(player.getStatus().state, 'error');
      assert.ok(!audio.src);
    }
    player.destroy();
    assert.equal(lookup.signal.aborted, true);
  }
});

test('a public candidate stays paused and inactive until a fresh complete metadata event', async () => {
  const client = new FakeClient({ playing: true });
  // A bogus quality claim in a candidate must never become an actual badge.
  const secureUrl = 'https://m801.music.126.net/signed/song.mp3?token=a%2Fb&x=x%2By';
  client.resolve = async () => publicCandidate({ quality: losslessQuality, secureUrl });
  const audio = new FakeAudio();
  let loads = 0;
  audio.load = () => { ++loads; };
  const player = new AudioPlayer(client, { audio, storage: null, syncInterval: 0 });
  await flush();
  assert.equal(audio.src, secureUrl, 'load the checked TLS endpoint rather than the legacy outer redirect');
  assert.equal(player.getStatus().kind, 'client-check');
  assert.equal(player.getStatus().state, 'loading');
  assert.equal(audio.plays, 0, 'a cached readyState cannot stand in for the new resource metadata');
  assert.equal(audio.paused, true);
  assert.equal(client.sample.active, false);
  assert.equal(player.getStatus().quality, null);
  assert.equal(formatAudioQuality(player.getStatus()), '');
  client.emit({ expectedPosition: 42.25, volume: .6 });
  audio.dispatchEvent(new Event('canplay'));
  audio.dispatchEvent(new Event('playing'));
  const loadsBeforeGesture = loads;
  assert.equal(await player.unlock(), false);
  assert.equal(loads, loadsBeforeGesture + 1, 'a user gesture can request metadata without attempting playback');
  assert.equal(audio.plays, 0);
  assert.equal(audio.paused, true);
  assert.equal(client.sample.active, false);
  const roomBefore = JSON.stringify(client.state);
  audio.duration = 100.05;
  audio.currentSrc = audio.src;
  audio.dispatchEvent(new Event('loadedmetadata'));
  await flush();
  assert.equal(player.getStatus().kind, 'full');
  assert.equal(player.getStatus().source, 'netease-public-outer');
  assert.equal(player.getStatus().state, 'playing');
  assert.equal(player.audio, audio);
  assert.equal(audio.plays, 1);
  assert.equal(audio.currentTime, 42.25);
  assert.equal(client.sample.active, true);
  assert.equal(JSON.stringify(client.state), roomBefore);
  assert.deepEqual(client.calls.map(call => call[0]), ['resolve']);
  assert.equal(player.getStatus().quality, null);
  assert.equal(formatAudioQuality(player.getStatus(), { compact: true }), '音质未确认');
  assert.doesNotMatch(formatAudioQuality(player.getStatus()), /FLAC|无损|Hi-Res|128|320/);
  assert.match(audioQualityExplanation(player.getStatus()), /公开外链.*音质参数未提供/);
  player.destroy();
});

test('short, longer, empty and unbounded public media never become full or retry themselves', async () => {
  for (const duration of [30, 96.9, 103.1, 0, NaN, Infinity]) {
    const client = new FakeClient({ playing: true });
    client.resolve = async () => publicCandidate();
    const audio = new FakeAudio();
    const player = new AudioPlayer(client, { audio, storage: null, syncInterval: 0 });
    await flush();
    audio.duration = duration;
    audio.currentSrc = audio.src;
    audio.dispatchEvent(new Event('loadedmetadata'));
    await flush();
    assert.equal(player.getStatus().state, 'error', String(duration));
    assert.equal(player.getStatus().code, 'AUDIO_TIMELINE_MISMATCH');
    assert.equal(audio.plays, 0);
    assert.equal(client.sample.active, false);
    audio.duration = 100;
    audio.dispatchEvent(new Event('loadedmetadata'));
    audio.dispatchEvent(new Event('canplay'));
    audio.dispatchEvent(new Event('playing'));
    client.emit({ expectedPosition: 20 });
    assert.equal(player.getStatus().state, 'error', 'a late successful event cannot resurrect a rejected candidate');
    assert.equal(client.calls.length, 1);
    assert.equal(audio.plays, 0);
    player.destroy();
  }
});

test('public validation requires the same known track and a strictly fixed HTTPS route', async () => {
  const invalid = [
    { source: 'another-source' },
    { url: 'https://music.163.com/song/media/outer/url?id=2.mp3' },
    { url: 'http://music.163.com/song/media/outer/url?id=1.mp3' },
    { url: 'https://music.163.com:443/song/media/outer/url?id=1.mp3' },
    { url: 'https://music.163.com:8443/song/media/outer/url?id=1.mp3' },
    { url: 'https://user:private@music.163.com/song/media/outer/url?id=1.mp3' },
    { url: 'https://music.163.com/song/media/outer/url?id=1.mp3#fragment' },
    { url: 'https://music.163.com/song/media/outer/url?id=1.mp3&extra=1' },
    { url: 'https://music.163.com/song/media/outer/url?id=1.mp3&id=1.mp3' },
    { url: 'https://music.163.com/song/media/outer/url?id=%31.mp3' },
    { url: 'https://other.example/song/media/outer/url?id=1.mp3' },
    { secureUrl: 'http://m801.music.126.net/song.mp3' },
    { secureUrl: 'https://m801.music.126.net.outside.invalid/song.mp3' },
    { secureUrl: 'https://m801.music.126.net:8443/song.mp3' },
    { secureUrl: 'https://user:secret@m801.music.126.net/song.mp3' },
    { secureUrl: 'https://m801.music.126.net/song.mp3#frag' },
    { secureUrl: 'https://m801.music.126.net/not-music.html' },
    { secureUrl: null },
    { kind: 'full' },
  ];
  for (const change of invalid) {
    const client = new FakeClient({ playing: true });
    client.resolve = async () => publicCandidate(change);
    const audio = new FakeAudio();
    const player = new AudioPlayer(client, { audio, storage: null, syncInterval: 0 });
    await flush();
    assert.equal(player.getStatus().state, 'error', JSON.stringify(change));
    assert.equal(player.getStatus().code, 'PUBLIC_AUDIO_CANDIDATE_INVALID');
    assert.equal(audio.src, '');
    assert.equal(audio.plays, 0);
    player.destroy();
  }
  for (const changedTrack of [{ ...track, platform: 'qq' }, { ...track, id: 'netease:2' }, { ...track, sourceId: '2' }, ...[0, NaN, Infinity, undefined, '100'].map(duration => ({ ...track, duration }))]) {
    const client = new FakeClient({ playing: true, current: changedTrack });
    client.resolve = async () => publicCandidate();
    const audio = new FakeAudio();
    const player = new AudioPlayer(client, { audio, storage: null, syncInterval: 0 });
    await flush();
    assert.equal(player.getStatus().code, 'PUBLIC_AUDIO_CANDIDATE_INVALID');
    assert.equal(audio.src, '');
    assert.equal(audio.plays, 0);
    player.destroy();
  }
});

test('public metadata cannot validate from an old source or before metadata is actually ready', async () => {
  const client = new FakeClient({ playing: true });
  client.resolve = async () => publicCandidate();
  const audio = new FakeAudio();
  audio.readyState = 0;
  const player = new AudioPlayer(client, { audio, storage: null, syncInterval: 0 });
  await flush();
  audio.dispatchEvent(new Event('loadedmetadata'));
  assert.equal(player.getStatus().kind, 'client-check');
  audio.readyState = 1;
  audio.currentSrc = '';
  audio.dispatchEvent(new Event('loadedmetadata'));
  assert.equal(player.getStatus().kind, 'client-check', 'empty currentSrc cannot confirm which resource supplied old metadata');
  assert.equal(client.sample.active, false);
  assert.equal(audio.plays, 0);
  audio.currentSrc = 'https://m10.music.126.net/an-old-track.mp3';
  audio.dispatchEvent(new Event('loadedmetadata'));
  assert.equal(player.getStatus().kind, 'client-check');
  assert.equal(audio.plays, 0);
  audio.currentSrc = audio.src;
  audio.dispatchEvent(new Event('loadedmetadata'));
  await flush();
  assert.equal(player.getStatus().kind, 'full');
  assert.equal(audio.plays, 1);
  player.destroy();
});

test('a public media error is terminal both before and after validation', async () => {
  for (const validated of [false, true]) {
    const client = new FakeClient({ playing: true });
    client.resolve = async () => publicCandidate();
    const audio = new FakeAudio(), errors = [];
    const player = new AudioPlayer(client, { audio, storage: null, syncInterval: 0, onError: error => errors.push(error) });
    await flush();
    if (validated) { audio.currentSrc = audio.src; audio.dispatchEvent(new Event('loadedmetadata')); await flush(); }
    audio.error = { code: 4 };
    audio.dispatchEvent(new Event('error'));
    audio.dispatchEvent(new Event('error'));
    await flush();
    assert.equal(player.getStatus().code, 'PUBLIC_AUDIO_UNAVAILABLE');
    assert.equal(player.getStatus().state, 'error');
    assert.equal(client.calls.length, 1);
    assert.equal(errors.length, 1);
    assert.equal(audio.paused, true);
    assert.equal(client.sample.active, false);
    assert.equal(formatAudioQuality(player.getStatus()), '');
    player.destroy();
  }
});

test('a newly available room member replaces an unverified or failed public NetEase link', async () => {
  for (const stage of ['waiting', 'error', 'complete']) {
    const client = new FakeClient({ playing: true, sourceSharing: { netease: { active: false } } });
    const audio = new FakeAudio();
    client.resolve = async () => publicCandidate();
    const player = new AudioPlayer(client, { audio, storage: null, syncInterval: 0 });
    try {
      await flush();
      if (stage === 'error') {
        audio.error = { code: 4 };
        audio.dispatchEvent(new Event('error'));
        assert.equal(player.getStatus().code, 'PUBLIC_AUDIO_UNAVAILABLE');
        audio.error = null;
      } else if (stage === 'complete') {
        audio.currentSrc = audio.src;
        audio.dispatchEvent(new Event('loadedmetadata'));
        await flush();
        assert.equal(player.getStatus().state, 'playing');
      }
      const sharedUrl = 'https://m10.music.126.net/shared-fixture.mp3';
      client.resolve = async () => ({ url: sharedUrl, kind: 'full', shared: true });
      client.emit({ sourceSharing: { netease: { active: true } } });
      await flush();
      if (stage === 'complete') {
        assert.equal(client.calls.length, 1);
        assert.equal(audio.src, publicCandidate().url);
      } else {
        assert.equal(client.calls.length, 2);
        assert.equal(audio.src, sharedUrl);
        assert.equal(player.getStatus().shared, true);
      }
    } finally { player.destroy(); }
  }
});

test('public sources preserve saved preference and describe unavailable source controls accurately', async () => {
  const saved = new Map([[AUDIO_QUALITY_STORAGE_KEY, 'hires']]);
  const storage = { getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value) };
  const client = new FakeClient(); client.resolve = async () => publicCandidate();
  const audio = new FakeAudio();
  const player = new AudioPlayer(client, { audio, storage, syncInterval: 0 });
  await flush();
  assert.equal(player.getQualityPreference(), 'hires');
  assert.equal(saved.get(AUDIO_QUALITY_STORAGE_KEY), 'hires');
  assert.equal(player.getQualityOptions().find(option => option.value === 'auto').disabled, false);
  assert.ok(player.getQualityOptions().filter(option => option.value !== 'auto').every(option => option.disabled && option.disabledReason === 'public-source'));
  const select = { dataset: {}, innerHTML: '', value: '', title: '' };
  updateAudioQualitySelect(select, player.getStatus());
  assert.equal(select.value, 'hires');
  assert.match(select.innerHTML, /当前音源不可指定/);
  assert.doesNotMatch(select.innerHTML, /浏览器不支持/);
  await assert.rejects(player.setQualityPreference('lossless'), /公开外链不支持指定音质/);
  assert.equal(client.calls.length, 1);
  client.resolve = async () => ({ kind: 'full', url: 'https://m10.music.126.net/member.flac', quality: losslessQuality });
  await player.reloadSource();
  assert.equal(player.getStatus().source, null);
  assert.equal(player.getQualityOptions().some(option => option.disabled), false);
  assert.equal(player.getQualityPreference(), 'hires');
  assert.equal(saved.get(AUDIO_QUALITY_STORAGE_KEY), 'hires');
  assert.equal(player.getStatus().quality.lossless, true);
  player.destroy();
});

test('a public candidate cannot silently override the standard preference bandwidth limit', async () => {
  const client = new FakeClient(); client.resolve = async () => publicCandidate();
  const audio = new FakeAudio();
  const player = new AudioPlayer(client, { audio, storage: { getItem: () => 'standard' }, syncInterval: 0 });
  await flush();
  assert.equal(player.getStatus().code, 'PUBLIC_AUDIO_CANDIDATE_INVALID');
  assert.equal(audio.src, '');
  assert.equal(audio.plays, 0);
  player.destroy();
});

test('public metadata can validate offline without playing and reconnect uses the latest room intent', async () => {
  const client = new FakeClient({ playing: true }); client.resolve = async () => publicCandidate();
  const audio = new FakeAudio();
  const player = new AudioPlayer(client, { audio, storage: null, syncInterval: 0 });
  await flush();
  client.emit({ connected: false, expectedPosition: 22 });
  audio.currentSrc = audio.src;
  audio.dispatchEvent(new Event('loadedmetadata'));
  await flush();
  assert.equal(player.getStatus().kind, 'full');
  assert.equal(player.getStatus().state, 'disconnected');
  assert.equal(audio.plays, 0);
  assert.equal(client.sample.active, false);
  client.emit({ connected: true, expectedPosition: 31.75 });
  await flush();
  assert.equal(audio.plays, 1);
  assert.equal(audio.currentTime, 31.75);
  assert.equal(player.getStatus().state, 'playing');
  player.destroy();
});

test('a completed solo queue stays at the decoded end until an explicit backward seek or restart', async t => {
  const client = new FakeClient({ playing: true, connected: true, soloOutput: 'local', playbackVersion: 4 });
  const audio = new FakeAudio();
  const player = new AudioPlayer(client, { audio, syncInterval: 0 });
  t.after(() => player.destroy());
  await flush();
  Object.assign(audio, { duration: 100.46, currentTime: 100.46, paused: true, ended: true });
  audio.dispatchEvent(new Event('ended'));
  await flush();
  client.emit({ soloFinishedNaturally: true, expectedPosition: 100, playing: false, playbackVersion: 5 });
  client.emit({ volume: .3 });
  assert.equal(audio.currentTime, 100.46);
  assert.equal(audio.paused, true);
  assert.equal(client.calls.filter(([event]) => event === 'ended').length, 1);
  client.emit({ soloFinishedNaturally: false, expectedPosition: 35, playbackVersion: 6 });
  assert.equal(audio.currentTime, 35);
  assert.equal(audio.paused, true);
  client.emit({ playing: true, expectedPosition: 0, playbackVersion: 7 });
  await flush();
  assert.equal(audio.currentTime, 0);
  assert.equal(audio.paused, false);
});

test('measured duration only accompanies the actual end of a local rounded-up solo track', async t => {
  for (const [soloOutput, duration, position, expected] of [
    ['local', 99.54, 99.54, 99540], ['local', 99.5, 99.5, 99500],
    ['local', 99.49, 99.49, undefined], ['local', 100, 100, undefined],
    ['local', 99.54, 60, undefined], [undefined, 99.54, 99.54, undefined],
  ]) {
    const client = new FakeClient({ playing: true, connected: true, soloOutput, playbackVersion: 4 });
    const audio = new FakeAudio();
    const events = [];
    client.recordHistory = async (id, version, measured) => events.push(['history', measured]);
    client.onEnded = async (id, revision, version, measured) => events.push(['ended', measured]);
    const player = new AudioPlayer(client, { audio, syncInterval: 0 });
    t.after(() => player.destroy());
    await flush();
    Object.assign(audio, { currentTime: position, duration, ended: true, paused: true });
    audio.dispatchEvent(new Event('ended'));
    await flush();
    assert.deepEqual(events, [['history', expected], ['ended', expected]]);
  }
});

test('a local solo decoder advances immediately even if the history response is slow', async t => {
  const client = new FakeClient({ playing: true, connected: true, soloOutput: 'local', playbackVersion: 4 });
  const audio = new FakeAudio();
  let finish;
  client.recordHistory = (id, version) => {
    client.calls.push(['history', id, version]);
    return new Promise(resolve => { finish = resolve; });
  };
  const player = new AudioPlayer(client, { audio, syncInterval: 0 });
  t.after(() => player.destroy());
  await flush();
  audio.currentTime = 100;
  audio.ended = true;
  audio.dispatchEvent(new Event('ended'));
  audio.dispatchEvent(new Event('ended'));
  assert.deepEqual(client.calls.filter(([k]) => k === 'history'), [['history', track.id, 4]]);
  assert.equal(client.calls.filter(([k]) => k === 'ended').length, 1);
  finish();
  await flush();
  assert.equal(client.calls.filter(([k]) => k === 'ended').length, 1);
});

test('history writes keep completion order, recover from a rejected predecessor and stop on disconnect', async t => {
  for (const mode of ['normal', 'failure', 'disconnect']) await t.test(mode, async t => {
    let finish;
    const sent = [];
    const client = new RoomClient({ soloFirst: true, storage: null, pollInterval: 0, eventSourceFactory: null,
      fetchImpl: async (path, options) => {
        const api = new URL(path, 'http://localhost').pathname;
        if (api === '/api/bootstrap') return json(scopedSnapshot(bootstrap()));
        assert.equal(api, '/api/history');
        const body = JSON.parse(options.body);
        sent.push(body.trackId);
        if (sent.length === 1) return new Promise(resolve => { finish = resolve; });
        return json({ history: [track2, track], soloListenVersion: 9 });
      },
    });
    t.after(() => client.disconnect());
    await client.connect();
    const a = client.recordHistory(track.id, 8);
    const b = client.recordHistory(track2.id, 9);
    const settled = Promise.allSettled([a, b]);
    assert.deepEqual(sent, [track.id]);
    if (mode === 'disconnect') client.disconnect();
    finish(mode === 'failure' ? json({ error: { code: 'temporary' } }, 503) : json({ history: [track], soloListenVersion: 8 }));
    const [one, two] = await settled;
    assert.equal(one.status, mode === 'normal' ? 'fulfilled' : 'rejected');
    if (mode === 'disconnect') {
      assert.deepEqual(sent, [track.id]);
      assert.equal(two.status, 'rejected');
    } else {
      assert.deepEqual(sent, [track.id, track2.id]);
      assert.equal(two.status, 'fulfilled');
      assert.deepEqual(client.getState().history, [track2.id, track.id]);
      assert.equal(client.getState().soloListenVersion, 9);
    }
  });
});

test('following a room after a real pause must not replay the queued excerpt', async t => {
  for (const scenario of ['network', 'manual', 'seeked-first', 'repause', 'mute', 'replace', 'cancel', 'scope',
    'same-position', 'solo', 'missing-event', 'throw']) {
    await t.test(scenario, async t => {
      const client = new FakeClient({ playing: true, connected: true, playbackVersion: 7, clockTrusted: true,
        scopeVersion: 4, joinedRoomId: scenario === 'solo' ? null : 'room' });
      const audio = new FakeAudio();
      audio.readyState = 4;
      audio.buffered = { length: 1, start: () => 0, end: () => 90 };
      let now = 0;
      const player = new AudioPlayer(client, { audio, syncInterval: 0, monotonicNow: () => now });
      t.after(() => player.destroy());
      await flush();
      now = 5000;
      audio.currentTime = 15;
      client.emit({ expectedPosition: 15 });
      audio.dispatchEvent(new Event('timeupdate'));
      assert.equal(player.getStatus().state, 'playing');
      const starts = audio.plays;
      const manual = scenario === 'manual' || scenario === 'repause';
      client.emit(manual ? { localRoomPaused: true } : { connected: false });
      assert.ok(audio.paused);
      if (scenario === 'throw') Object.defineProperty(audio, 'currentTime', {
        get: () => 15, set: () => { throw new Error('not seekable yet'); },
      });
      now += 4000;
      client.emit({ localRoomPaused: false, connected: true, scopeVersion: scenario === 'scope' ? 5 : 4,
        expectedPosition: scenario === 'same-position' ? 15.23 : 19 });
      if (['scope', 'same-position', 'solo', 'throw'].includes(scenario)) {
        await flush();
        assert.equal(audio.volume, .4);
        assert.ok(!player.getStatus().resumingRoom);
        return;
      }
      assert.equal(audio.currentTime, 19);
      assert.equal(audio.volume, 0, 'volume must be held before the first native event');
      assert.equal(client.state.volume, .4);
      assert.equal(player.getStatus().state, 'loading');
      assert.equal(player.getStatus().resumingRoom, true);
      assert.equal(audio.plays, starts + 1);
      if (scenario === 'seeked-first') {
        audio.dispatchEvent(new Event('seeked'));
        assert.equal(audio.volume, .4, 'no drain for a decoder that first finishes its seek');
        audio.dispatchEvent(new Event('playing'));
        return;
      }
      audio.seeking = true;
      audio.dispatchEvent(new Event('playing'));
      audio.dispatchEvent(new Event('seeking'));
      await flush();
      audio.seeking = false;
      now += 40;
      if (scenario !== 'missing-event') audio.dispatchEvent(new Event('seeked'));
      client.emit({ volume: .6, muted: scenario === 'mute' });
      assert.equal(audio.volume, 0);
      if (scenario === 'replace' || scenario === 'cancel') {
        client.emit(scenario === 'cancel' ? { playing: false, playbackVersion: 8 } : {
          currentId: track2.id, current: track2, playbackVersion: 8, expectedPosition: 0,
        });
        await flush();
        assert.equal(audio.volume, .6);
        assert.ok(!player.getStatus().resumingRoom);
        if (scenario === 'cancel') assert.ok(audio.paused);
        return;
      }
      now += 1540;
      audio.currentTime = 20.1;
      client.emit({ expectedPosition: 20.58 });
      assert.equal(audio.volume, 0, 'WebKit may still be delivering pre-pause samples');
      assert.equal(player.getStatus().state, 'loading');
      assert.equal(client.sample.active, false);
      if (scenario === 'repause') client.emit({ localRoomPaused: true });
      now += 240;
      audio.currentTime = 20.34;
      audio.dispatchEvent(new Event('timeupdate'));
      client.emit({ expectedPosition: 20.82 });
      if (scenario === 'repause') {
        assert.ok(audio.paused);
        assert.equal(player.getStatus().state, 'local-paused');
      } else {
        assert.equal(audio.volume, .6);
        assert.equal(audio.muted, scenario === 'mute');
        assert.equal(player.getStatus().state, 'playing');
        assert.ok(!player.getStatus().resumingRoom);
      }
      assert.equal(audio.plays, starts + 1);
      assert.equal(client.calls.filter(([k]) => k === 'resolve').length, 1);
    });
  }
});

test('room tail reports require a live, advancing buffered decoder on the current generation', async t => {
  const scenarios = ['stable', 'bounded', 'solo', 'paused', 'offline', 'partial', 'clock', 'invalid', 'stalled', 'scope',
    'missing', 'muted', 'hidden', 'close', 'far', 'noQueue', 'rate', 'jump', 'seeking', 'changed'];
  for (const mode of scenarios) await t.test(mode, async t => {
    const client = new FakeClient({ joinedRoomId: mode === 'solo' ? null : 'listening', playing: true, connected: true,
      playbackVersion: 5, scopeVersion: 2, clockTrusted: true, current: track, queue: [track2.id] });
    const calls = [];
    client.reportRoomTail = (...args) => calls.push(args);
    let now = 0;
    const audio = new FakeAudio();
    audio.readyState = 4;
    audio.playbackRate = 1;
    audio.buffered = { length: 1, start: () => 0, end: () => mode === 'partial' ? 99 : 100 };
    const visibilityTarget = new EventTarget();
    const player = new AudioPlayer(client, { audio, visibilityTarget, syncInterval: 0, monotonicNow: () => now });
    t.after(() => player.destroy());
    await flush();
    assert.equal(audio.paused, false);
    assert.equal(player.getStatus().state, 'playing');
    if (mode === 'missing') audio.duration = NaN;
    if (mode === 'muted') audio.muted = true;
    if (mode === 'rate') audio.playbackRate = .98;
    if (mode === 'seeking') audio.seeking = true;
    if (mode === 'hidden') visibilityTarget.hidden = true;
    if (mode === 'paused') audio.paused = true;
    if (mode === 'offline') client.state.connected = false;
    if (mode === 'clock') client.state.clockTrusted = false;
    if (mode === 'scope') client.state.scopeChanging = true;
    if (mode === 'noQueue') client.state.queue = [];
    for (let n = 0; n < 6; n++) {
      now = 1000 + n * 250;
      if (mode === 'changed' && n === 1) client.state.playbackVersion++;
      client.state.expectedPosition = mode === 'invalid' ? NaN : 97.8 + .25 * n;
      const lag = mode === 'bounded' ? .55 : mode === 'close' ? .09 : mode === 'far' ? .75 : mode === 'jump' && n % 2 ? .24 : .4;
      audio.currentTime = mode === 'stalled' ? 97.4 : client.state.expectedPosition - lag;
      audio.dispatchEvent(new Event('timeupdate'));
    }
    assert.deepEqual(calls, mode === 'stable' || mode === 'noQueue' ? [[track.id, 5, 400]] : mode === 'bounded' ? [[track.id, 5, 480]] : []);
  });
});

test('a second snapshot with only metadata preserves a trusted zero start on the local output', async t => {
  const cases = ['same', 'growing', 'seek', 'pause', 'slow', 'untrusted', 'other-device'];
  for (const scope of ['room', 'solo']) for (const testCase of cases) await t.test(scope + ' ' + testCase, async t => {
    const output = scope === 'room' ? { joinedRoomId: 'named-room' } : { joinedRoomId: null, soloOutput: 'local' };
    const client = new FakeClient({ playing: false, connected: true, ...output, playbackVersion: 1,
      expectedPosition: 0, position: 0, clockTrusted: true });
    const audio = new FakeAudio();
    audio.playbackRate = 1;
    audio.buffered = { length: 0 };
    const corrections = [];
    client.reportDiagnostic = (type, data) => { if (type === 'drift-correction') corrections.push(data); };
    let now = 0;
    const player = new AudioPlayer(client, { audio, syncInterval: 0, monotonicNow: () => now });
    t.after(() => player.destroy());
    await flush();
    client.emit({ playing: true, playbackVersion: 2, expectedPosition: .006 });
    now = 2;
    client.emit({ revision: 3, expectedPosition: .008, clockTrusted: testCase !== 'untrusted' });
    now = 56;
    client.emit({ expectedPosition: .062 });
    if (testCase === 'seek') {
      client.emit({ playbackVersion: 3, expectedPosition: 2.4 });
      assert.equal(audio.currentTime, 2.4);
      return;
    }
    if (testCase === 'other-device') {
      client.emit({ currentId: null, current: null, playing: false, playbackVersion: 3, scopeVersion: 2,
        joinedRoomId: null, soloOutput: 'remote' });
      await flush();
      audio.dispatchEvent(new Event('canplay'));
      await flush();
      assert.ok(audio.paused);
      assert.deepEqual(corrections, []);
      return;
    }
    if (testCase === 'pause') {
      client.emit({ playing: false, playbackVersion: 3 });
      await flush();
      assert.ok(audio.paused);
      return;
    }
    if (testCase === 'slow') {
      now = 480;
      client.emit({ expectedPosition: .486 });
    }
    await flush();
    audio.readyState = 4;
    audio.buffered = { length: 1, start: () => 0, end: () => 100 };
    now = testCase === 'slow' ? 520 : 160;
    client.state.expectedPosition = now / 1000 + .006;
    client.state.clockTrusted = true;
    audio.dispatchEvent(new Event('canplay'));
    for (now += 240; now < 6000; now += 240) {
      const target = now / 1000 + .006;
      audio.currentTime = Math.max(0, target - (testCase === 'growing' && now >= 4000 ? 1.1 : .36));
      client.emit({ expectedPosition: target });
    }
    if (testCase === 'same') assert.deepEqual(corrections, []);
    else if (testCase === 'growing') assert.deepEqual(corrections.map(r => r.action), ['seek']);
    else assert.ok(corrections.length > 0);
  });
});

test('brief solo startup latency does not cut off a recording requested from zero', async t => {
  for (const mode of ['metadata', 'buffered', 'at-limit', 'intent', 'unknown', 'late', 'other', 'room', 'hidden', 'untrusted']) {
    await t.test(mode, async t => {
      const target = mode === 'late' ? .48 : mode === 'at-limit' ? .35 : .168;
      const client = new FakeClient({ playing: true, connected: true, playbackVersion: 4,
        joinedRoomId: mode === 'room' ? 'named-room' : null,
        soloOutput: mode === 'room' || mode === 'other' ? undefined : 'local',
        initialPosition: mode === 'intent' ? .15 : mode === 'unknown' ? null : 0,
        expectedPosition: target, clockTrusted: mode !== 'untrusted' });
      const audio = new FakeAudio();
      audio.playbackRate = 1;
      audio.readyState = mode === 'metadata' ? 1 : 4;
      const full = { length: 1, start: () => 0, end: () => 100 };
      audio.buffered = mode === 'metadata' ? { length: 0 } : full;
      const visibilityTarget = new EventTarget();
      visibilityTarget.hidden = mode === 'hidden';
      const corrections = [];
      client.reportDiagnostic = (type, data) => { if (type === 'drift-correction') corrections.push(data); };
      let now = 0;
      const player = new AudioPlayer(client, { audio, visibilityTarget, syncInterval: 0, monotonicNow: () => now });
      t.after(() => player.destroy());
      await flush();
      const preserve = ['metadata', 'buffered', 'at-limit'].includes(mode);
      assert.equal(audio.currentTime, preserve ? 0 : target);
      if (!preserve) return;
      audio.readyState = 4;
      audio.buffered = full;
      now = 65;
      client.state.expectedPosition = target + .065;
      audio.dispatchEvent(new Event('canplay'));
      for (now = 250; now < 6000; now += 250) {
        audio.currentTime = Math.max(0, now / 1000 - .27);
        client.emit({ expectedPosition: now / 1000 + target });
      }
      assert.deepEqual(corrections, []);
      client.emit({ playbackVersion: 5, initialPosition: .15, expectedPosition: .15 });
      assert.equal(audio.currentTime, .15);
      client.emit({ playbackVersion: 6, playing: false });
      assert.ok(audio.paused);
    });
  }
});

test('a short decoder lead over loadedmetadata preserves the start of a local solo song', async t => {
  // Chromium can decode before a busy main thread receives the first media events.
  const cases = ['metadata', 'status', 'early', 'boundary', 'paused', 'explicit', 'takeover', 'untrusted', 'room', 'stale'];
  for (const mode of cases) await t.test(mode, async t => {
    const client = new FakeClient({ playing: true, connected: true, playbackVersion: 4, soloOutput: 'local',
      joinedRoomId: null, initialPosition: 0, expectedPosition: .238, clockTrusted: true });
    const audio = new FakeAudio();
    audio.readyState = 0;
    audio.playbackRate = 1;
    const player = new AudioPlayer(client, { audio, syncInterval: 0 });
    t.after(() => player.destroy());
    await flush();
    const position = mode === 'boundary' ? .1 : mode === 'early' ? .099 : .02322;
    audio.currentTime = position;
    audio.readyState = 4;
    audio.buffered = { length: 1, start: () => 0, end: () => 100 };
    if (mode === 'paused') audio.pause();
    if (mode === 'untrusted') client.state.clockTrusted = false;
    if (mode === 'explicit') client.state.initialPosition = .2;
    if (mode === 'takeover') client.state.soloOutput = 'remote';
    if (mode === 'room') Object.assign(client.state, { soloOutput: undefined, joinedRoomId: 'room' });
    if (mode === 'stale') client.state.expectedPosition = .351;
    if (mode === 'status') client.emit({});
    audio.dispatchEvent(new Event('loadedmetadata'));
    if (!['metadata', 'status', 'early'].includes(mode)) {
      assert.equal(audio.currentTime, client.state.expectedPosition);
      return;
    }
    assert.equal(audio.currentTime, position);
    audio.dispatchEvent(new Event('canplay'));
    assert.equal(audio.currentTime, position);
    client.emit({ initialPosition: 18, expectedPosition: 18, playbackVersion: 5 });
    assert.equal(audio.currentTime, 18);
    client.emit({ playing: false, playbackVersion: 6 });
    assert.ok(audio.paused);
  });
});

test('a buffered clock needs real progress between automatic corrections', async t => {
  const blocked = ['frozen', 'rounded', 'events-missing', 'rejected', 'ignored', 'late-stuck', 'same-tick', 'timer-jitter'];
  for (const mode of [...blocked, 'recovered', 'moving', 'late-moving', 'seek', 'pause', 'offline', 'changed']) {
    await t.test(mode, async t => {
      const client = new FakeClient({ playing: true, connected: true, clockTrusted: true,
        playbackVersion: 4, joinedRoomId: 'room', scopeVersion: 1, queue: [] });
      const audio = new FakeAudio();
      audio.readyState = 4;
      let bufferedTo = mode === 'same-tick' ? 20 : 95;
      audio.buffered = { length: 1, start: () => 0, end: () => bufferedTo };
      const corrections = [], stalls = [], loads = [];
      let refuse = false;
      let now = 0;
      client.reportDiagnostic = (type, { code }) => {
        if (type === 'drift-correction' && code === 'buffered-convergence') {
          corrections.push(now);
          refuse = true;
        }
        if (type === 'playback-stall') stalls.push([now, code]);
        if (type === 'source-load') loads.push(now);
      };
      if (['ignored', 'rejected'].includes(mode)) {
        let position = 0;
        Object.defineProperty(audio, 'currentTime', {
          get: () => position,
          set: value => {
            if (!refuse) position = value;
            else if (mode === 'rejected') throw new Error('temporary seek failure');
            refuse = false;
          },
        });
      }
      const player = new AudioPlayer(client, { audio, monotonicNow: () => now, storage: null, syncInterval: 0 });
      t.after(() => player.destroy());
      await flush();
      const jitter = mode === 'timer-jitter';
      if (!jitter) player._checkStall();
      for (now = 250; now <= 25000; now += 250) {
        refuse = false;
        const action = now === 4750;
        const changed = mode === 'changed' && now >= 4750;
        const resumed = mode === 'moving' && corrections.length && (now < 9000 || corrections.length >= 2);
        if (resumed || (mode === 'late-moving' && now > 5000) || (mode === 'recovered' && loads.length === 2)
          || (['seek', 'changed'].includes(mode) && now > 4750)) {
          audio.currentTime += .25;
        }
        const before = audio.currentTime;
        client.emit({
          // Late clock trust permits a first correction at 4.75 seconds.
          clockTrusted: !mode.startsWith('late-') || now >= 3750,
          expectedPosition: 10 + now / 1000 + (mode === 'seek' && now >= 4750 ? 35 : 0),
          ...(action && mode === 'pause' ? { localRoomPaused: true } : {}),
          ...(action && mode === 'offline' ? { connected: false, recoveringSync: true } : {}),
          ...(action && mode === 'seek' ? { playbackVersion: 5 } : {}),
          ...(changed ? { currentId: track2.id, current: track2, playbackVersion: 5 } : {}),
        });
        if (before !== audio.currentTime && mode !== 'events-missing') {
          audio.seeking = true;
          if (mode === 'same-tick') {
            // A timer can run after the seek but before its queued events.
            audio.readyState = 1;
            bufferedTo = 95;
            player._checkStall();
          }
          audio.dispatchEvent(new Event('seeking'));
          audio.readyState = 4;
          if (mode === 'rounded') audio.currentTime -= .18;
          audio.seeking = false;
          audio.dispatchEvent(new Event('seeked'));
        }
        if (action && mode === 'seek') assert.equal(audio.currentTime, 49.75);
        if (jitter) {
          // One late tick at 1251 makes 6250 just short of five seconds.
          // A second automatic jump at 7250 must not buy another delay.
          if (now === 1250) {
            now++;
            player._checkStall();
            now--;
          } else if (now > 1250 && now % 1000 === 250) player._checkStall();
        } else if (now % 1000 === 0) player._checkStall();
        await flush();
      }
      const frozen = blocked.includes(mode);
      const shouldRetry = frozen || mode === 'recovered';
      assert.equal(loads.length, shouldRetry || mode === 'changed' ? 2 : 1, JSON.stringify({ loads, stalls, corrections }));
      assert.equal(corrections.length, frozen || mode === 'moving' ? 2 : 1);
      assert.deepEqual(stalls.map(([, code]) => code), Array(frozen ? 2 : Number(shouldRetry)).fill('CLOCK_STOPPED'));
      if (mode.startsWith('late-')) assert.equal(corrections[0], 4750);
      if (shouldRetry) assert.equal(loads[1], jitter ? 7250 : mode === 'late-stuck' ? 6000 : 5000);
      if (frozen) {
        assert.equal(player.getStatus().code, 'MEDIA_STALLED');
        assert.match(player.getStatus().message, /点播放重试/);
      } else if (!['pause', 'offline'].includes(mode)) assert.equal(player.getStatus().state, 'playing');
      assert.equal(audio.paused, frozen || mode === 'pause');
      assert.ok(client.calls.every(([op]) => op === 'resolve'));
    });
  }
});

test('a buffered background recovery can play before WebView acknowledges its seek', async t => {
  // WebView can defer a paused seek until the activity is visible again,
  // even with the full track buffered. Reproduce the event order at 10.502s.
  for (const mode of ['hidden', 'room', 'stall', 'remote-pause', 'local-pause', 'offline',
    'stale', 'short', 'no-data', 'foreground', 'blocked']) {
    await t.test(mode, async t => {
      const client = new FakeClient({ playing: true, connected: true, playbackVersion: 7,
        expectedPosition: 5.178, clockTrusted: true,
        ...(mode === 'room' || mode === 'local-pause' ? { joinedRoomId: 'current' } : { soloOutput: 'local' }) });
      const audio = new FakeAudio();
      const visibilityTarget = new EventTarget();
      let now = 0;
      const player = new AudioPlayer(client, { audio, visibilityTarget, storage: null, syncInterval: 0, monotonicNow: () => now });
      t.after(() => player.destroy());
      await flush();
      audio.readyState = 4;
      audio.buffered = { length: 1, start: () => 0, end: () => 100 };
      const start = audio.plays;
      assert.ok(start && !audio.paused);
      visibilityTarget.hidden = mode !== 'foreground';
      audio.load = () => { audio.error = null; audio.readyState = 0; };
      if (mode === 'stall') {
        player._checkStall();
        now += 5500;
        player._checkStall();
      } else outputStopped(audio);
      await flush();
      assert.equal(player.getStatus().state, 'recovering-source');
      assert.equal(audio.paused, true);
      client.emit({ expectedPosition: 10.502, ...(mode === 'remote-pause' ? { playing: false, playbackVersion: 8 }
        : mode === 'local-pause' ? { localRoomPaused: true } : mode === 'offline' ? { connected: false } : {}) });
      if (mode === 'blocked') audio.rejectPlay = Object.assign(new Error('user action required'), { name: 'NotAllowedError' });
      audio.currentSrc = mode === 'stale' ? 'https://example.invalid/old.mp3' : audio.src;
      if (mode === 'short') audio.duration = 40;
      let position = 0;
      Object.defineProperty(audio, 'currentTime', {
        get: () => position,
        set: value => { position = value; audio.readyState = 1; audio.seeking = true; },
      });
      audio.readyState = mode === 'no-data' ? 1 : 4;
      audio.dispatchEvent(new Event('loadedmetadata'));
      audio.dispatchEvent(new Event('canplay'));
      await flush();
      if (mode === 'short') assert.equal(player.getStatus().code, 'AUDIO_TIMELINE_MISMATCH');
      if (mode === 'blocked') assert.equal(player.getStatus().state, 'blocked');
      if (['hidden', 'room', 'stall'].includes(mode)) {
        assert.equal(position, 10.502);
        assert.equal(audio.paused, false);
        audio.seeking = false;
        audio.readyState = 4;
        audio.dispatchEvent(new Event('seeked'));
        audio.dispatchEvent(new Event('canplay'));
        await flush();
        assert.equal(audio.plays, start + 1);
      } else {
        assert.ok(audio.paused);
        assert.equal(audio.plays, start + Number(mode === 'blocked'));
      }
      assert.equal(client.calls.length, 2);
    });
  }
});

test('a full sample without progress protects the room before the recovery deadline', async t => {
  for (const action of ['advance', 'jump', 'seek', 'pause', 'resume', 'scope', 'changed', 'slow', 'offline']) {
    await t.test(action, async t => {
      const client = new FakeClient({ playing: true, connected: true, clockTrusted: true, playbackVersion: 7,
        scopeVersion: 2, joinedRoomId: 'room', queue: [] });
      const audio = new FakeAudio();
      audio.readyState = 4;
      audio.buffered = { length: 1, start: () => 0, end: () => 95 };
      const statuses = [];
      let now = 0;
      const player = new AudioPlayer(client, { audio, monotonicNow: () => now, storage: null, syncInterval: 0,
        onStatus: status => statuses.push([now, status.state, status.code]) });
      t.after(() => player.destroy());
      await flush();
      player._checkStall();
      for (now = 250; now <= 4000; now += 250) {
        if (action === 'slow') audio.currentTime += .08;
        if (action === 'resume' && now > 1500) audio.currentTime += .25;
        if (now === 1250 && action === 'advance') audio.currentTime += .05;
        const change = now === 1250;
        client.emit({
          expectedPosition: action === 'seek' && now >= 1250 ? 52 : 10 + now / 1000,
          ...(change && action === 'seek' ? { playbackVersion: 8 } : {}),
          ...(change && ['pause', 'resume'].includes(action) ? { localRoomPaused: true } : {}),
          ...(now === 1500 && action === 'resume' ? { localRoomPaused: false } : {}),
          ...(change && action === 'changed' ? { currentId: track2.id, current: track2, playbackVersion: 8 } : {}),
          ...(change && action === 'scope' ? { scopeVersion: 3 } : {}),
          ...(change && action === 'offline' ? { connected: false, recoveringSync: true } : {}),
          ...(now === 1750 && action === 'offline' ? { recoveringSync: false } : {}),
        });
        if (!(now % 1000)) player._checkStall();
        await flush();
        const status = player.getStatus();
        if (now < 1000 || action === 'slow') assert.equal(status.state, 'playing');
        if (action === 'slow') continue;
        if (now === 1000 || action === 'jump' && now > 1000) {
          assert.equal(status.state, 'loading');
          assert.equal(status.code, 'CLOCK_STOPPED');
          assert.equal(audio.paused, false);
        }
        if (change && ['advance', 'scope', 'seek', 'changed'].includes(action)
          || now >= 1750 && action === 'resume') {
          assert.equal(status.state, 'playing');
          assert.equal(status.code, undefined);
        }
        if (now >= 1250 && action === 'pause') assert.equal(status.state, 'local-paused');
        if (now === 1500 && action === 'resume') {
          assert.equal(status.resumingRoom, true);
          assert.equal(status.code, undefined);
          audio.dispatchEvent(new Event('seeked'));
        }
        if (now >= 1250 && action === 'offline') {
          assert.equal(status.state, now < 1750 ? 'loading' : 'disconnected');
          assert.equal(audio.paused, now >= 1750);
        }
      }
      if (action === 'jump') {
        assert.ok(audio.currentTime > 11);
        assert.equal(statuses.filter(([, , code]) => code === 'CLOCK_STOPPED').length, 1);
        audio.currentTime += .12;
        client.emit({});
        assert.equal(player.getStatus().state, 'playing');
      }
      assert.equal(client.calls.length, action === 'changed' ? 2 : 1);
      assert.ok(client.calls.every(([name]) => name === 'resolve'));
    });
  }
});

test('a source request lost during a room outage can resume once on a confirmed, unchanged timeline', async t => {
  for (const mode of ['restored', 'network', 'repeat', 'local-pause', 'pause', 'seek', 'leave', 'auth', 'online', 'manual', 'destroy']) {
    await t.test(mode, async t => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const client = new FakeClient({ playing: true, connected: true, playbackVersion: 2, scopeVersion: 7, queue: [] });
      const audio = new FakeAudio();
      const requests = [];
      let complete, reject, now = 0;
      client.resolve = async (id, options) => {
        requests.push({ id, ...options });
        if (requests.length === 2) return new Promise((resolve, fail) => { complete = resolve; reject = fail; });
        if (requests.length === 3 && mode === 'repeat') throw Object.assign(new Error('network'), { code: 'NETWORK_ERROR' });
        return { url: 'https://m10.music.126.net/load-' + requests.length + '.mp3', kind: 'full' };
      };
      const player = new AudioPlayer(client, { audio, storage: null, syncInterval: 0, monotonicNow: () => now });
      t.after(() => player.destroy());
      await flush();
      audio.readyState = 0;
      audio.currentTime = 0;
      audio.dispatchEvent(new Event('waiting'));
      player._checkStall();
      now += 5100;
      player._checkStall();
      await flush();
      assert.equal(requests.length, 2);
      assert.equal(player.getStatus().state, 'recovering-source');
      if (mode !== 'online') client.emit({ connected: false, recoveringSync: true });
      if (mode === 'local-pause') {
        client.emit({ localRoomPaused: true });
        client.emit({ localRoomPaused: false });
      }
      if (mode === 'auth') reject(Object.assign(new Error('denied'), { code: 'ACCESS_DENIED', status: 403 }));
      else if (mode === 'network') reject(Object.assign(new Error('lost'), { code: 'NETWORK_ERROR' }));
      else t.mock.timers.tick(9001);
      await flush();
      if (mode === 'online') client.emit({ connected: false });
      if (mode === 'destroy') player.destroy();
      client.emit({ recoveringSync: false });
      assert.equal(requests.length, 2, 'no fresh attempt while offline');
      const change = mode === 'pause' ? { playing: false, playbackVersion: 3 }
        : mode === 'seek' ? { playbackVersion: 3 }
        : mode === 'leave' ? { scopeVersion: 8, currentId: null, current: null, playing: false } : {};
      audio.readyState = 4;
      if (mode === 'manual') await player.reloadSource();
      client.emit({ connected: true, expectedPosition: 35, ...change });
      await flush();
      complete({ url: 'https://m10.music.126.net/stale.mp3', kind: 'full' });
      await flush();
      assert.doesNotMatch(audio.src, /stale/);
      const resume = ['restored', 'network', 'repeat'].includes(mode);
      const count = resume || mode === 'manual' ? 3 : 2;
      assert.equal(requests.length, count);
      if (resume) {
        assert.equal(requests[2].fresh, true);
        if (mode === 'repeat') assert.equal(player.getStatus().state, 'error');
        else {
          assert.equal(audio.paused, false);
          assert.match(audio.src, /load-3/);
          assert.equal(audio.currentTime, 35);
        }
      }
      if (!resume && mode !== 'manual') assert.equal(audio.paused, true);
      for (let i = 0; i < 3; i++) {
        client.emit({ connected: false });
        client.emit({ connected: true });
        t.mock.timers.tick(10000);
        await flush();
      }
      assert.equal(requests.length, count);
      assert.ok(client.calls.every(([name]) => name === 'resolve'));
    });
  }
});

test('a lost source checks the live room once if the next heartbeat has not detected the outage', async t => {
  for (const mode of ['late-outage', 'network', 'healthy', 'access-lost', 'paused', 'new-version', 'failed-read', 'destroy']) {
    await t.test(mode, async t => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const client = new FakeClient({ playing: true, connected: true, awaitingSync: false, playbackVersion: 2, scopeVersion: 7, queue: [] });
      const audio = new FakeAudio();
      let reads = 0, now = 0, finishRead, rejectSource;
      const requests = [];
      client.refresh = async () => {
        ++reads;
        if (mode === 'failed-read') throw new Error('read cancelled');
        await new Promise(resolve => { finishRead = resolve; });
        return client.getState();
      };
      client.resolve = async (_, options) => {
        requests.push(options);
        if (requests.length === 2) return new Promise((_, reject) => { rejectSource = reject; });
        return { url: 'https://m10.music.126.net/after-check-' + requests.length + '.mp3', kind: 'full' };
      };
      const player = new AudioPlayer(client, { audio, storage: null, syncInterval: 0, monotonicNow: () => now });
      t.after(() => player.destroy());
      await flush();
      audio.readyState = 0;
      audio.currentTime = 0;
      audio.dispatchEvent(new Event('waiting'));
      player._checkStall();
      now += 5100;
      player._checkStall();
      await flush();
      if (mode === 'network') rejectSource(Object.assign(new Error('unavailable'), { code: 'NETWORK_ERROR' }));
      else t.mock.timers.tick(9001);
      await flush();
      assert.equal(reads, 1);
      assert.equal(requests.length, 2);
      if (mode === 'destroy') player.destroy();
      if (mode === 'paused') {
        client.emit({ localRoomPaused: true });
        client.emit({ localRoomPaused: false });
      }
      if (mode === 'new-version') client.emit({ playbackVersion: 3 });
      if (mode !== 'healthy' && mode !== 'failed-read') {
        client.emit({ connected: false, awaitingSync: mode !== 'access-lost' });
      }
      finishRead?.();
      await flush();
      assert.equal(requests.length, 2);
      // A later unrelated outage cannot revive a rejected or obsolete attempt.
      client.emit({ connected: false, awaitingSync: true });
      audio.readyState = 4;
      client.emit({ connected: true, awaitingSync: false, expectedPosition: 36 });
      await flush();
      const resumed = mode === 'late-outage' || mode === 'network';
      assert.equal(requests.length, resumed ? 3 : 2);
      if (resumed) {
        assert.equal(requests[2].fresh, true);
        assert.equal(audio.currentTime, 36);
        assert.equal(audio.paused, false);
      } else assert.equal(audio.paused, true);
      client.emit({ connected: false, awaitingSync: true });
      client.emit({ connected: true, awaitingSync: false });
      await flush();
      assert.equal(reads, 1);
      assert.equal(requests.length, resumed ? 3 : 2);
      assert.ok(client.calls.every(([name]) => name === 'resolve'));
    });
  }
});

test('a room seek can learn the target range after normal playback has already resumed', async t => {
  for (const cause of ['progress', 'timeupdate', 'expired', 'clock', 'hidden', 'new-intent', 'wrong-landing', 'local-pause', 'unbuffered']) {
    await t.test(cause, async t => {
      const client = new FakeClient({ playing: true, connected: true, clockTrusted: true, joinedRoomId: 'room', playbackVersion: 1 });
      const audio = new FakeAudio();
      const visibilityTarget = new EventTarget();
      let end = 28, now = 0;
      audio.buffered = { length: 1, start: () => 0, end: () => end };
      audio.readyState = 4;
      const player = new AudioPlayer(client, { audio, storage: null, syncInterval: 0, visibilityTarget, monotonicNow: () => now });
      t.after(() => player.destroy());
      await flush();
      client.emit({ playbackVersion: 2, expectedPosition: 53 });
      audio.seeking = true;
      audio.readyState = 1;
      audio.dispatchEvent(new Event('seeking'));
      audio.dispatchEvent(new Event('waiting'));
      now = 2680;
      client.state.expectedPosition = 55.68;
      audio.seeking = false;
      audio.readyState = 4;
      end = 54.8;
      if (cause === 'wrong-landing') audio.currentTime += .8;
      for (const event of ['seeked', 'canplay', 'playing']) audio.dispatchEvent(new Event(event));
      now += 110;
      audio.currentTime += .11;
      client.emit({ expectedPosition: 55.79 });
      assert.equal(player.getStatus().state, 'playing');
      assert.equal(audio.volume, .4);
      now += cause === 'expired' ? 780 : 240;
      audio.currentTime += .24;
      client.state.expectedPosition = 53 + now / 1000;
      if (cause !== 'unbuffered') end = 90;
      if (cause === 'clock') client.state.clockTrusted = false;
      if (cause === 'hidden') visibilityTarget.hidden = true;
      if (cause === 'new-intent') client.emit({ playbackVersion: 3, expectedPosition: 18 });
      if (cause === 'local-pause') client.emit({ localRoomPaused: true });
      const previous = audio.currentTime;
      audio.dispatchEvent(new Event(cause === 'timeupdate' ? 'timeupdate' : 'progress'));
      const expected = ['progress', 'timeupdate'].includes(cause) ? client.state.expectedPosition : previous;
      assert.equal(audio.currentTime, expected);
      now += 100;
      client.state.expectedPosition += .1;
      audio.dispatchEvent(new Event('progress'));
      assert.equal(audio.currentTime, expected, 'do not chase every progress event');
    });
  }
});

test('a failed source waiting on room confirmation can be cancelled and followed explicitly', async t => {
  for (const mode of ['stay', 'follow', 'offline-release', 'new-version', 'pause-room', 'leave', 'denied', 'healthy']) {
    await t.test(mode, async t => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const client = new FakeClient({ playing: true, connected: true, playbackVersion: 2, scopeVersion: 7, queue: [] });
      const audio = new FakeAudio();
      const requests = [];
      let reject, now = 0, shown;
      if (mode === 'healthy') client.refresh = async () => client.getState();
      client.resolve = async (id, options) => {
        requests.push({ id, ...options });
        if (requests.length === 2) return new Promise((_, fail) => { reject = fail; });
        return { url: 'https://m10.music.126.net/load-' + requests.length + '.mp3', kind: 'full' };
      };
      const player = new AudioPlayer(client, { audio, storage: null, syncInterval: 0, monotonicNow: () => now,
        onStatus: info => { shown = info; } });
      t.after(() => player.destroy());
      await flush();
      audio.readyState = 0;
      audio.currentTime = 0;
      audio.dispatchEvent(new Event('waiting'));
      player._checkStall();
      now += 5100;
      player._checkStall();
      await flush();
      if (mode !== 'healthy') client.emit({ connected: false, recoveringSync: true, awaitingSync: true });
      if (mode === 'denied') reject(Object.assign(new Error('denied'), { status: 403, code: 'NETWORK_ERROR' }));
      else t.mock.timers.tick(9001);
      await flush();
      assert.equal(requests.length, 2);
      assert.equal(shown.state, 'error');
      const eligible = mode !== 'denied' && mode !== 'healthy';
      assert.equal(Boolean(shown.pendingSourceResume), eligible);
      if (mode === 'healthy') client.emit({ connected: false, awaitingSync: true });
      client.emit({ localRoomPaused: true });
      assert.equal(Boolean(shown.pendingSourceResume), false);
      if (mode === 'offline-release') client.emit({ localRoomPaused: false });
      audio.readyState = 4;
      const change = mode === 'pause-room' ? { playing: false, playbackVersion: 3 }
        : mode === 'new-version' ? { playbackVersion: 3 }
        : mode === 'leave' ? { current: null, currentId: null, scopeVersion: 8, playing: false } : {};
      client.emit({ connected: true, recoveringSync: false, awaitingSync: false, expectedPosition: 35, ...change });
      await flush();
      assert.equal(requests.length, 2, 'reconnecting cannot undo a local pause');
      assert.ok(audio.paused);
      client.emit({ connected: false, awaitingSync: true });
      client.emit({ connected: true, awaitingSync: false });
      assert.equal(requests.length, 2);
      if (mode !== 'stay') client.emit({ localRoomPaused: false, expectedPosition: 43 });
      await flush();
      assert.equal(requests.length, mode === 'follow' ? 3 : 2);
      if (mode === 'follow') {
        assert.equal(requests[2].fresh, true);
        assert.equal(audio.currentTime, 43);
        assert.equal(audio.paused, false);
      } else assert.ok(audio.paused);
      assert.ok(client.calls.every(([action]) => action === 'resolve'));
    });
  }
});

test('a membership change during resolution is handled without waiting for another room event', async t => {
  for (const active of [true, false]) await t.test(active ? 'join' : 'leave', async t => {
    const sharing = active => ({ netease: { active } });
    const client = new FakeClient({ connected: true, playing: true, playbackScope: 'room', sourceSharing: sharing(!active) });
    const pending = Promise.withResolvers();
    const url = 'https://m10.music.126.net/test.mp3';
    client.resolve = () => pending.promise;
    const player = new AudioPlayer(client, { audio: new FakeAudio(), syncInterval: 0, storage: null });
    t.after(() => player.destroy());
    client.emit({ sourceSharing: sharing(active) });
    client.resolve = async () => ({ kind: 'full', url, shared: active });
    pending.resolve(active ? { kind: 'preview', url } : { kind: 'full', url, shared: true });
    await flush();
    assert.equal(client.calls.filter(([action]) => action === 'resolve').length, 2);
    assert.equal(Boolean(player.getStatus().shared), active);
    assert.equal(player.getStatus().state, 'playing');
  });
});

test('same-recording fallback uses the best complete personal grant and keeps the original clock across quality changes', async t => {
  for (const playbackScope of ['solo', 'room']) await t.test(playbackScope, async t => {
    const client = new FakeClient({ connected: true, recordingSources: true, playbackScope, queue: [] });
    const match = { ...track, availability: 'available', platform: 'qq', sourceId: 'better', id: 'qq:better',
      quality: { format: 'flac', lossless: true, level: 'lossless' } };
    client.songVersions = async (id, options) => {
      assert.equal(id, track.id);
      assert.equal(options.alternativesOnly, true);
      return [
        { ...match, sourceId: 'limited', id: 'qq:limited', quality: { bitrate: 128000 } },
        { ...match, sourceId: 'live', id: 'qq:live', album: '现场' },
        { ...match, sourceId: 'short', id: 'qq:short', duration: 65 },
        { ...match, sourceId: 'trial', id: 'qq:trial', availability: 'unavailable' }, match,
      ];
    };
    client.resolve = async (id, options) => {
      if (id === track.id) return { kind: 'preview' };
      assert.equal(id, 'qq:better');
      assert.equal(options.match, track.id);
      return { url: 'https://aqqmusic.tc.qq.com/test.mp3', kind: 'full', quality: { bitrate: 320000 } };
    };
    const audio = new FakeAudio();
    const player = new AudioPlayer(client, { audio, syncInterval: 0, storage: null });
    t.after(() => player.destroy());
    await flush();
    assert.equal(player.getStatus().currentId, track.id);
    assert.equal(player.getStatus().resolvedPlatform, 'qq');
    assert.match(player.getStatus().sourceReason, /QQ/);
    assert.equal(player.getStatus().shared, undefined);
    assert.equal(player.getStatus().quality.bitrate, 320000);
    await player.setQualityPreference('high');
    assert.deepEqual(client.calls.filter(row => row[0] === 'resolve').map(row => row[1]), [track.id, match.id, match.id]);
    assert.equal(client.state.currentId, track.id);
    assert.equal(client.state.playing, false);
  });
});

test('a late local source cannot follow the same song to another room, and failed matches keep the original refusal', async t => {
  const client = new FakeClient({ connected: true, playbackScope: 'room', recordingSources: true, scopeVersion: 3 });
  const pending = Promise.withResolvers();
  client.songVersions = () => pending.promise;
  client.resolve = async () => { throw Object.assign(new Error('原曲授权不可用'), { code: 'AUDIO_UNAVAILABLE', status: 422 }); };
  const audio = new FakeAudio();
  const player = new AudioPlayer(client, { audio, syncInterval: 0, storage: null });
  t.after(() => player.destroy());
  await flush();
  client.songVersions = async () => [];
  client.emit({ scopeVersion: 4 });
  pending.resolve([{ ...track2, title: track.title, availability: 'available' }]);
  await flush();
  assert.equal(audio.src, '');
  assert.equal(player.getStatus().code, 'AUDIO_UNAVAILABLE');
  assert.equal(player.getStatus().message, '原曲授权不可用');
  assert.deepEqual(client.calls.map(row => row[1]), [track.id, track.id]);
});

test('changing room source does not write a queue command, reuse another listener grant, or play a mismatched recording', async t => {
  const client = new FakeClient({ connected: true, playbackScope: 'room', playing: true, recordingSources: true, queue: [] });
  const audio = new FakeAudio();
  const player = new AudioPlayer(client, { audio, syncInterval: 0, storage: null });
  t.after(() => player.destroy());
  await flush();
  const option = { ...track2, title: track.title, availability: 'available' };
  assert.equal(await player.chooseLocalVersion({ ...option, album: '混音' }), false);
  assert.equal(audio.plays, 1);
  client.resolve = async id => ({ kind: 'full', url: 'https://aqqmusic.tc.qq.com/test.mp3', shared: id === option.id });
  assert.equal(await player.chooseLocalVersion(option), false);
  assert.equal(audio.src, 'https://m10.music.126.net/song.mp3');
  assert.equal(audio.paused, false);
  client.resolve = async () => ({ kind: 'full', url: 'https://aqqmusic.tc.qq.com/test.mp3' });
  assert.equal(await player.chooseLocalVersion(option), true);
  assert.equal(player.getStatus().resolvedTrackId, option.id);
  assert.equal(client.state.currentId, track.id);
  assert.ok(client.calls.every(row => ['resolve', 'history'].includes(row[0])));
});

test('a new account retries the original after automatic fallback but preserves explicit choices', async t => {
  const client = new FakeClient({ connected: true, playbackScope: 'room', recordingSources: true, serverNow: 100_000 });
  const option = { ...track2, title: track.title, availability: 'available' };
  let granted = false;
  client.songVersions = async () => [option];
  client.resolve = async id => id === option.id ? { kind: 'full', url: 'https://aqqmusic.tc.qq.com/test.mp3', expiresAt: 130_000 }
    : { kind: 'full', url: 'https://m10.music.126.net/test.mp3', preview: !granted };
  const audio = new FakeAudio();
  const player = new AudioPlayer(client, { audio, syncInterval: 0, storage: null });
  t.after(() => player.destroy());
  await flush();
  assert.equal(player.getStatus().resolvedPlatform, 'qq');
  assert.equal(await player.chooseLocalVersion(track), false);
  assert.equal(audio.src, 'https://aqqmusic.tc.qq.com/test.mp3');
  granted = true;
  await player.refreshAccountSource('netease', true);
  assert.equal(audio.src, 'https://m10.music.126.net/test.mp3');
  assert.equal(await player.chooseLocalVersion(option), true);
  await player.refreshAccountSource('netease', true);
  assert.equal(audio.src, 'https://aqqmusic.tc.qq.com/test.mp3');
  assert.equal(player.getStatus().resolvedTrackId, option.id);
});

test('a fallback decoder must expose the right duration before the first play', async t => {
  const client = new FakeClient({ connected: true, playbackScope: 'room', recordingSources: true, playing: true });
  const option = { ...track2, title: track.title, availability: 'available' };
  client.songVersions = async () => [option];
  client.resolve = async id => id === option.id ? { kind: 'full', url: 'https://aqqmusic.tc.qq.com/test.mp3' } : { kind: 'preview' };
  const audio = Object.assign(new FakeAudio(), { readyState: 0, duration: NaN });
  const player = new AudioPlayer(client, { audio, syncInterval: 0, storage: null });
  t.after(() => player.destroy());
  await flush();
  client.emit({});
  assert.equal(audio.plays, 0);
  assert.equal(player.getStatus().state, 'loading');
  Object.assign(audio, { currentSrc: audio.src, readyState: 1, duration: track.duration });
  audio.dispatchEvent(new Event('loadedmetadata'));
  await flush();
  assert.equal(audio.plays, 1);
  assert.equal(player.getStatus().state, 'playing');
});

function preferenceFixture(t, mode, { playbackScope = 'room', pins = {}, order = ['qq'], sourceCoverage } = {}) {
  const current = { ...track, sourceId: '1' };
  const alternative = { ...track2, title: track.title, availability: 'available', quality: { bitrate: 320000 } };
  const client = new FakeClient({ user: { username: 'local' }, current, connected: true, recordingSources: true,
    playbackScope, queue: [], playbackVersion: 2, scopeVersion: 8, expectedPosition: 37, sourceCoverage,
    members: [{ id: 'x' }, { id: 'y' }] });
  const storage = { getItem: key => key.includes('source-preferences') && key.endsWith('.local') ? JSON.stringify({ mode, order, pins }) : null };
  client.songVersions = async () => [alternative];
  client.resolve = async id => id === current.id
    ? { kind: 'full', url: 'https://m10.music.126.net/test.mp3', quality: { bitrate: 128000 } }
    : { kind: 'full', url: 'https://aqqmusic.tc.qq.com/test.mp3', quality: { bitrate: 320000 } };
  const audio = new FakeAudio();
  const player = new AudioPlayer(client, { audio, syncInterval: 0, storage });
  t.after(() => player.destroy());
  return { player, client, audio, alternative, current };
}

test('source preferences preserve the room timeline and manual selection overrides automatic quality', async t => {
  const { player, client, audio, current } = preferenceFixture(t, 'quality');
  await flush();
  assert.equal(player.getStatus().resolvedPlatform, 'qq');
  assert.equal(client.state.currentId, track.id);
  assert.equal(audio.currentTime, 37);
  assert.equal(await player.chooseLocalVersion(current), true);
  await player.reloadSource();
  assert.equal(player.getStatus().resolvedTrackId, undefined);
  assert.equal(audio.currentTime, 37);
  assert.ok(client.calls.every(([action]) => action === 'resolve' || action === 'history'));
});

test('remembered full source outranks quality, expired or unlinked grant falls back locally', async t => {
  const { player, client } = preferenceFixture(t, 'quality', { pins: { [track.id]: track.id } });
  await flush();
  assert.equal(player.getStatus().resolvedTrackId, undefined);
  player.sourcePreferences.pin(track.id, track2.id);
  await player.reloadSource();
  assert.equal(player.getStatus().resolvedTrackId, track2.id);
  const grant = client.resolve;
  client.resolve = async id => id === track2.id ? { ...await grant(id), expiresAt: 1 } : grant(id);
  await player.refreshAccountSource('qq', false);
  assert.equal(player.getStatus().resolvedTrackId, undefined);
  assert.equal(player.getStatus().currentId, track.id);
  assert.match(player.getStatus().sourceReason, /回退/);
});

test('media failure excludes the failed decoder, preserves solo progress and avoids a queue command', async t => {
  const { player, client, audio } = preferenceFixture(t, 'order', { playbackScope: 'solo' });
  await flush();
  assert.equal(player.getStatus().resolvedTrackId, track2.id);
  audio.error = { code: 4 };
  audio.dispatchEvent(new Event('error'));
  await flush();
  assert.equal(player.getStatus().resolvedTrackId, undefined);
  assert.equal(player.getStatus().currentId, track.id);
  assert.equal(audio.currentTime, 37);
  assert.deepEqual(client.state.queue, []);
  assert.match(player.getStatus().sourceReason, /回退/);
});

test('source preferences reject revoked, trial and shared versions, then use a personal grant', async t => {
  for (const invalid of [{ kind: 'preview' }, { shared: true }, { preview: true }]) {
    const { player, client } = preferenceFixture(t, 'data');
    await flush();
    const grant = client.resolve;
    client.resolve = async id => id === track2.id ? { ...await grant(id), ...invalid } : grant(id);
    player.sourcePreferences.pin(track.id, track2.id);
    await player.reloadSource();
    assert.equal(player.getStatus().resolvedTrackId, undefined);
    assert.equal(player.getStatus().kind, 'full');
    assert.ok(client.calls.every(([, , quality]) => quality === 'standard'));
  }
});

test('room source preference uses explicit complete counts and explains a missing aggregate', async t => {
  const sourceCoverage = { [track.id]: { confirmed: 2, unknown: 0, unavailable: 0, total: 2 } };
  const { player, client } = preferenceFixture(t, 'room', { sourceCoverage });
  await flush();
  assert.equal(player.getStatus().resolvedTrackId, undefined);
  assert.match(player.getStatus().sourceReason, /全员已确认/);
  client.emit({ sourceCoverage: null });
  await player.reloadSource();
  assert.equal(player.getStatus().resolvedTrackId, track2.id);
  assert.match(player.getStatus().sourceReason, /缺少全员/);
});

test('source preference ignores a previous user on the same device even at the same track and scope', async t => {
  const { player, client } = preferenceFixture(t, 'quality');
  await flush();
  assert.equal(player.getStatus().resolvedTrackId, track2.id);
  client.emit({ user: { username: 'another' } });
  await flush();
  assert.equal(player.getStatus().resolvedTrackId, undefined);
  assert.equal(player.sourcePreferences.value.mode, 'default');
});

test('source preference cannot apply an old same-track grant after changing scope', async t => {
  const { player, client, alternative } = preferenceFixture(t, 'quality');
  await flush();
  const late = Promise.withResolvers();
  client.songVersions = () => late.promise;
  const load = player.refreshAccountSource('qq', true);
  await flush();
  client.songVersions = async () => [];
  client.emit({ scopeVersion: 9 });
  late.resolve([alternative]);
  await load;
  await flush();
  assert.equal(player.getStatus().resolvedTrackId, undefined);
  assert.equal(client.calls.filter(call => call[1] === track2.id).length, 1);
});

test('source preference handles sign-out and a premium stream that becomes a trial on the second grant', async t => {
  const { client, player, alternative } = preferenceFixture(t, 'order');
  await flush();
  client.songVersions = async () => [{ ...alternative, availability: 'unavailable' }];
  await player.refreshAccountSource(alternative.platform, false);
  assert.equal(player.getStatus().resolvedTrackId, undefined);
  client.songVersions = async () => [alternative];
  await player.refreshAccountSource(alternative.platform, true);
  assert.equal(player.getStatus().resolvedTrackId, alternative.id);
  const issue = client.resolve;
  client.resolve = async (id, options) => id === alternative.id ? { kind: 'preview' } : issue(id, options);
  await player.reloadSource();
  assert.equal(player.getStatus().kind, 'full');
  assert.equal(player.getStatus().resolvedTrackId, undefined);
});

test('solo segment interception suppresses duplicate history and advance, then releases the final end once', async t => {
  const client = new FakeClient({ playing: true, connected: true, playbackScope: 'solo',
    soloOutput: 'local', scopeVersion: 1, playbackVersion: 2 });
  const audio = new FakeAudio();
  let complete;
  const pending = new Promise(resolve => { complete = resolve; });
  let intercept = true;
  const player = new AudioPlayer(client, { audio, syncInterval: 0, onSegmentEnd: () => intercept && pending });
  t.after(() => player.destroy());
  await flush();
  const writes = () => client.calls.map(([name]) => name).filter(name => ['history', 'ended'].includes(name));
  audio.currentTime = 100;
  audio.ended = true;
  audio.dispatchEvent(new Event('ended'));
  audio.dispatchEvent(new Event('ended'));
  assert.deepEqual(writes(), []);
  audio.currentTime = 91;
  audio.ended = false;
  complete(true);
  await flush();
  audio.dispatchEvent(new Event('ended'));
  await flush();
  assert.deepEqual(writes(), []);
  intercept = false;
  audio.currentTime = 100;
  audio.ended = true;
  audio.dispatchEvent(new Event('ended'));
  audio.dispatchEvent(new Event('ended'));
  await flush();
  assert.deepEqual(writes(), ['history', 'ended']);
});
