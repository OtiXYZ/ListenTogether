import assert from 'node:assert/strict';
import test from 'node:test';
import { CATALOG, RoomClient } from '../public/room-client.js';

const json = (data, status = 200) => new Response(JSON.stringify(data), { status });
const baseTrack = { id: 'netease:1', platform: 'netease', sourceId: '1', title: '当前歌曲', duration: 120 };
const track = (id = '901', platform = 'netease') => ({ id: `${platform}:${id}`, sourceId: id, platform, title: `搜索${id}`, duration: 180, artist: '艺术家' });
const bootstrap = (user = '柠七') => ({ user: { username: user }, room: { revision: 1, playbackVersion: 1, current: baseTrack, queue: [], playing: false, position: 12, updatedAt: 100_000, votes: [], members: [] }, playlists: [], favorites: [], history: [], serverTime: 100_000, serverReceivedAt: 100_000 });
const search = (tracks = [track()]) => ({ query: '歌', platform: 'all', tracks, platforms: [{ platform: 'netease', state: 'ok', total: 10 }, { platform: 'qq', state: 'error', total: null }], serverTime: 100_000, serverReceivedAt: 100_000 });
const options = { storage: null, pollInterval: 0, heartbeatInterval: 0, requestTimeout: 0, eventSourceFactory: null, eventTarget: null, visibilityTarget: null, clock: () => 100_000 };
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };

test('full-platform search sends only query/platform, registers metadata, and leaves room and library unchanged', async t => {
  const calls = [];
  const client = new RoomClient({ ...options, fetchImpl: async (path, init) => {
    calls.push([path, init]);
    return json(path.includes('/api/search?') ? search() : bootstrap());
  } });
  t.after(() => client.disconnect());
  await client.connect();
  const before = client.getState();
  const data = await client.searchTracks('  歌 & name  ', { platform: 'all' });
  const request = calls.at(-1);
  const query = new URL(request[0], 'https://listen.test').searchParams;
  assert.equal(query.get('q'), '歌 & name');
  assert.equal(query.get('platform'), 'all');
  assert.equal(request[1].method, 'GET');
  assert.equal(request[1].body, undefined);
  assert.equal(calls.length, 2);
  assert.deepEqual(client.getState(), before);
  assert.equal(CATALOG.find(t => t.id === 'netease:901').title, '搜索901');
  assert.equal(data.platforms[1].state, 'error');
  data.tracks[0].title = '外部修改';
  assert.equal(CATALOG.find(t => t.id === 'netease:901').title, '搜索901');
  await client.refresh();
  assert.ok(CATALOG.some(t => t.id === 'netease:901'), 'room refresh must not erase still-visible search metadata');
});

test('adding a search hit uses the existing enqueue by ID without trusting browser metadata', async t => {
  const posts = [];
  const hit = track();
  const client = new RoomClient({ ...options, fetchImpl: async (path, init) => {
    if (path.includes('/api/search?')) return json(search([hit]));
    const data = bootstrap();
    if (init.method === 'POST') { posts.push(JSON.parse(init.body)); data.room.revision++; data.room.queue = [{ ...hit, requestedBy: '柠七' }]; }
    return json(data);
  } });
  t.after(() => client.disconnect());
  await client.connect();
  await client.searchTracks('歌');
  await client.addTrack(hit.id);
  assert.deepEqual(posts, [{ action: 'enqueue', trackId: hit.id }]);
  assert.deepEqual(client.getState().queue, [hit.id]);
  assert.equal(CATALOG.find(t => t.id === hit.id).requestedBy, '柠七');
});

test('newer searches cancel the old request even if transport ignores abort', async t => {
  const jobs = [];
  const client = new RoomClient({ ...options, fetchImpl: async (path, init) => {
    if (!path.includes('/api/search?')) return json(bootstrap());
    const job = deferred(); jobs.push({ ...job, signal: init.signal }); return job.promise;
  } });
  t.after(() => client.disconnect());
  await client.connect();
  const old = client.searchTracks('old');
  const oldRejection = assert.rejects(old, e => e.name === 'AbortError');
  const current = client.searchTracks('new');
  assert.equal(jobs[0].signal.aborted, true);
  jobs[1].resolve(json(search([track('902')])));
  await current;
  jobs[0].resolve(json(search([track('901')])));
  await oldRejection;
  assert.equal(CATALOG.some(t => t.id === 'netease:901'), false);
  assert.equal(CATALOG.some(t => t.id === 'netease:902'), true);
  assert.equal(client.getState().connected, true);
});

test('closing a search aborts it and a late result never enters the catalog', async t => {
  const pending = deferred();
  const client = new RoomClient({ ...options, fetchImpl: async path => path.includes('/api/search?') ? pending.promise : json(bootstrap()) });
  t.after(() => client.disconnect());
  await client.connect();
  const controller = new AbortController();
  const operation = client.searchTracks('歌', { signal: controller.signal });
  const rejected = assert.rejects(operation, e => e.name === 'AbortError');
  controller.abort();
  pending.resolve(json(search()));
  await rejected;
  assert.equal(CATALOG.some(t => t.id === 'netease:901'), false);
  assert.equal(client.getState().connected, true);
});

test('disconnect and a new user clear search hits and reject responses from the former session', async t => {
  const pending = deferred();
  let user = '柠七';
  let slow = false;
  const client = new RoomClient({ ...options, fetchImpl: async path => path.includes('/api/search?') ? slow ? pending.promise : json(search()) : json(bootstrap(user)) });
  t.after(() => client.disconnect());
  await client.connect();
  await client.searchTracks('歌');
  slow = true;
  const operation = client.searchTracks('旧请求');
  const rejected = assert.rejects(operation, e => e.code === 'SESSION_CHANGED');
  client.disconnect();
  assert.equal(CATALOG.some(t => t.id === 'netease:901'), false);
  user = '叶舟';
  await client.connect();
  pending.resolve(json(search([track('902')])));
  await rejected;
  assert.equal(client.getState().user.username, '叶舟');
  assert.equal(CATALOG.some(t => ['netease:901', 'netease:902'].includes(t.id)), false);
});

test('search errors remain local to search; unauthorized search expires the room session', async t => {
  let status = 502;
  const errors = [];
  const client = new RoomClient({ ...options, onError: e => errors.push(e), fetchImpl: async path => path.includes('/api/search?') ? json({ error: { code: 'SEARCH_FAILED', message: '搜索暂时失败' } }, status) : json(bootstrap()) });
  t.after(() => client.disconnect());
  await client.connect();
  await assert.rejects(client.searchTracks('歌'), e => e.status === 502);
  assert.equal(client.getState().connected, true);
  assert.equal(errors.length, 0);
  status = 401;
  await assert.rejects(client.searchTracks('歌'), e => e.status === 401);
  assert.equal(client.getState().connected, false);
  assert.equal(client.getState().user, null);
  assert.equal(errors.length, 1);
});

test('invalid queries never call upstream and invalid results cannot pollute the catalog', async t => {
  let searchCalls = 0;
  const client = new RoomClient({ ...options, fetchImpl: async path => {
    if (!path.includes('/api/search?')) return json(bootstrap());
    searchCalls++;
    return json(search([track('1', 'qq'), track('x', 'netease'), { ...track('902'), id: 'qq:902' }, track('903')]));
  } });
  t.after(() => client.disconnect());
  await client.connect();
  for (const query of ['', '   ', '字'.repeat(81), 'a\0b']) await assert.rejects(client.searchTracks(query), e => e.code === 'INVALID_SEARCH_QUERY');
  await assert.rejects(client.searchTracks('歌', { platform: 'playlist' }), e => e.code === 'INVALID_SEARCH_PLATFORM');
  assert.equal(searchCalls, 0);
  const data = await client.searchTracks('歌', { platform: 'netease' });
  assert.deepEqual(data.tracks.map(t => t.id), ['netease:903']);
  assert.equal(CATALOG.some(t => ['qq:1', 'netease:x', 'qq:902'].includes(t.id)), false);
});

test('catalog items use a separate result shape and do not enter the playable song cache', async t => {
  const items = [{ platform:'netease', title:'测试歌手', id:'881767' }];
  const client = new RoomClient({ ...options, fetchImpl: async path => {
    if (!path.includes('/api/search?')) return json(bootstrap());
    const params = new URL(path, 'https://listen.test').searchParams;
    assert.equal(params.get('kind'),'artist');
    return json({ items, platforms:[{platform:'netease',state:'ok'}] });
  } });
  t.after(() => client.disconnect());
  await client.connect();
  const data = await client.searchTracks('测试歌手', { kind:'artist', platform:'netease' });
  assert.deepEqual(data.items, items.map(item => ({ ...item, platforms:['netease'] })));
  assert.ok(!CATALOG.some(track => track.id === 'netease:881767'));
  await assert.rejects(client.searchTracks('测试', { kind:'account' }), { code:'INVALID_SEARCH_KIND' });
});
