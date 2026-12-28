import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHandler } from '../server/api.js';
import { LocalDatabase } from '../server/local-db.js';
import { MemoryPresence } from '../server/memory-presence.js';
import { resolveTrack } from '../server/music-providers.js';
import { classifySource } from '../server/room-readiness.js';
import { RoomReadiness, audioCapabilities, readinessFor } from '../public/room-readiness.js';

const songs = Array.from({ length: 4 }, (_, index) => ({
  id: 'netease:' + (100 + index), sourceId: String(100 + index), platform: 'netease',
  title: '检测样本' + index, artist: '测试', duration: 165,
}));
const source = { kind: 'full', quality: { format: 'mp3' }, url: 'https://m10.music.126.net/sample.mp3' };
const codecs = { mp3: true, flac: false };
const origin = 'http://127.0.0.1';

test('only a full, current grant on a known timeline and supported device counts', () => {
  const check = (changes, formats = codecs) => classifySource(songs[0], { ...source, ...changes }, formats, 100);
  assert.equal(check({}), 'confirmed');
  for (const change of [{ shared: true }, { kind: 'client-check' }, { kind: 'unknown' }, { expiresAt: 90 },
    { trackId: songs[1].id }, { duration: 100 }, { quality: {} }, { url: '' }]) assert.equal(check(change), 'unknown');
  assert.equal(check({ kind: 'preview' }), 'unavailable');
  assert.equal(check({ preview: true }), 'unavailable');
  assert.equal(check({ quality: { format: 'flac' } }), 'unavailable');
  assert.equal(check({}, {}), 'unknown');
  assert.deepEqual(audioCapabilities({ canPlayType: type => type === 'audio/mpeg' ? 'probably' : 'maybe' }), { mp3: true });
});

test('provider checks do not fetch public candidates or media initialization segments', async () => {
  const calls = [];
  const fetchImpl = async url => {
    calls.push(new URL(url).pathname);
    if (url.includes('/player/url/v1')) {
      return Response.json({ code: 200, data: [{ id: 100, code: 404, fee: 0, payed: 0 }] });
    }
    if (url.includes('/web-interface/view')) return Response.json({ code: 0, data: {
      bvid: 'BV1FAKE00001', title: '片段测试', owner: { name: '测试' }, pages: [{ page: 1, cid: 21, duration: 165 }] } });
    if (url.includes('/player/playurl')) return Response.json({ code: 0, data: { dash: { duration: 165, audio: [{
      codecs: 'mp4a.40.2', bandwidth: 203786, baseUrl: 'https://upos-sz-mirrorcoso1.bilivideo.com/test.m4s',
      SegmentBase: { Initialization: '0-35' },
    }] } } });
    throw Error('unexpected media access');
  };
  const options = { metadataOnly: true, quality: 'standard', fetchImpl };
  await assert.rejects(resolveTrack(songs[0], options), { code: 'AUDIO_UNAVAILABLE' });
  const response = await resolveTrack({ platform: 'bilibili', sourceId: 'BV1FAKE00001' }, options);
  assert.equal(response.kind, 'full');
  assert.equal(calls.length, 3);
  assert.ok(calls.every(path => !path.endsWith('.m4s')));
});

async function fixture(t) {
  const db = new LocalDatabase({ dbPath: ':memory:' });
  t.after(() => db.close());
  let time = Date.now();
  const calls = [];
  let resolve = () => source;
  let grant = 'private-fixture';
  const env = { DB: db, PRESENCE: new MemoryPresence(), ALLOWED_USERNAMES: '甲,乙,丙',
    MUSIC_ACCOUNTS: { clearSession() {}, cookie: session => session.username === '甲' ? grant : undefined } };
  const handle = createHandler({ now: () => time,
    importPlaylist: async () => ({ platform: 'netease', id: '123', title: '测试', tracks: songs, total: songs.length }),
    searchTracks: async () => ({ tracks: [
      { ...songs[1], platform: 'qq', sourceId: 'FakeLive01', album: 'Live' },
      { ...songs[1], platform: 'qq', sourceId: 'FakeSong01' },
    ] }),
    resolveTrack: async (track, options) => { calls.push([track.id, options.cookie]); return resolve(track, options); },
  });
  async function send(path, sid, data) {
    const reply = await handle(new Request(origin + path, { method: data ? 'POST' : 'GET',
      headers: { Origin: origin, 'Content-Type': 'application/json', ...(sid ? { Cookie: sid } : {}) },
      ...(data ? { body: JSON.stringify(data) } : {}) }), env);
    const value = await reply.json();
    return { status: reply.status, value, sid: reply.headers.get('set-cookie')?.split(';')[0] };
  }
  const login = async username => (await send('/api/login?space=solo', null, { username })).sid;
  const host = await login('甲');
  const created = await send('/api/spaces', host, { action: 'create', name: '检测' });
  assert.equal(created.status, 201, JSON.stringify(created.value));
  const id = created.value.room.id;
  const query = '?space=room&roomId=' + id;
  const room = async (sid = host) => (await send('/api/room' + query, sid)).value.room;
  const mutate = data => send('/api/room' + query, host, data);
  const join = async username => {
    const sid = await login(username);
    const joined = await send('/api/spaces', sid, { action: 'join', expectedRoomId: id });
    assert.equal(joined.status, 200);
    return sid;
  };
  const load = await send('/api/playlists/import', host, { url: 'netease:123' });
  assert.equal(load.status, 200, JSON.stringify(load.value));
  for (const song of songs) assert.equal((await mutate({ action: 'enqueue', trackId: song.id })).status, 200);
  const state = await room();
  const check = (sid = host, username = '甲', data = {}) => send('/api/room-readiness' + query, sid,
    { username, trackId: songs[1].id, revision: state.revision, codecs, ...data });
  return { calls, host, room, join, check, send, query, state, mutate, tick: ms => { time += ms; }, grant: fn => { resolve = fn; }, revoke: () => { grant = undefined; } };
}

test('scoped room validates grants, deduplicates online accounts and expires reports without changing playback', async t => {
  const f = await fixture(t);
  const bob = await f.join('乙');
  const other = await f.join('甲');
  const counts = async () => (await f.room()).readiness.totals[songs[1].id];
  const tally = (confirmed, unknown, unavailable) => ({ confirmed, unknown, unavailable, total: confirmed + unknown + unavailable });
  assert.deepEqual(await counts(), tally(0, 2, 0));
  assert.equal((await f.check()).status, 200);
  assert.equal((await f.check()).value.retry, true);
  assert.equal((await f.check(other)).status, 200);
  assert.deepEqual(await counts(), tally(1, 1, 0));
  f.grant(track => track.platform === 'netease' ? { ...source, kind: 'preview' }
    : { ...source, url: 'https://stream.qqmusic.qq.com/test.mp3' });
  const result = await f.check(bob, '乙');
  assert.equal(result.value.alternative, true);
  assert.deepEqual(f.calls, [[songs[1].id, 'private-fixture'], [songs[1].id, 'private-fixture'], [songs[1].id, null], ['qq:FakeSong01', null]]);
  assert.deepEqual(await counts(), tally(1, 0, 1));
  const room = await f.room();
  assert.equal(room.readiness.alternative, undefined);
  const outsider = await f.join('丙');
  const second = (await f.send('/api/spaces', outsider, { action: 'create', name: '隔离测试' })).value.room;
  const foreign = await f.send('/api/room-readiness?space=room&roomId=' + second.id, f.host, {
    username: '甲', revision: f.state.revision, trackId: songs[1].id, codecs,
  });
  assert.notEqual(foreign.status, 200);
  assert.deepEqual(await counts(), tally(1, 0, 1));
  assert.deepEqual(Object.keys(room.readiness.totals), songs.slice(1, 3).map(track => track.id));
  assert.doesNotMatch(JSON.stringify([room.readiness, result.value]), /private-fixture|cookie|url|sidHash|platform|FakeSong|member|music\.qq/i);
  assert.deepEqual(room.queue, f.state.queue);
  assert.equal(room.revision, f.state.revision);
  assert.equal(room.playbackVersion, f.state.playbackVersion);
  await f.check(other, '甲', { disabled: true });
  assert.deepEqual(await counts(), tally(1, 0, 1));
  await f.send('/api/spaces', bob, { action: 'leave' });
  assert.deepEqual(await counts(), tally(1, 0, 0));
  assert.equal((await f.check(bob, '乙')).status, 409);
  f.tick(24_000);
  await f.room();
  f.tick(24_000);
  await f.room();
  f.tick(13_000);
  assert.deepEqual(await counts(), tally(0, 1, 0));
});

test('opt-out during a provider request cancels work and cannot repopulate the summary', async t => {
  const f = await fixture(t);
  const started = Promise.withResolvers();
  const pending = Promise.withResolvers();
  f.grant((track, options) => {
    assert.equal(options.metadataOnly, true);
    started.resolve(options.signal);
    return pending.promise;
  });
  const old = f.check();
  const signal = await started.promise;
  assert.equal((await f.check()).value.retry, true);
  assert.equal((await f.check(f.host, '甲', { disabled: true })).status, 200);
  assert.equal(signal.aborted, true);
  pending.resolve(source);
  assert.equal((await old).status, 409);
  assert.equal((await f.room()).readiness.totals[songs[1].id].unknown, 1);
  assert.equal(f.calls.length, 1);
});

test('late results, non-target songs, old scopes, forged counts and changed accounts cannot vote', async t => {
  const f = await fixture(t);
  for (const track of [songs[0], songs[3]]) assert.equal((await f.check(f.host, '甲', { trackId: track.id })).status, 409);
  assert.equal((await f.check(f.host, '乙')).status, 409);
  assert.equal((await f.send('/api/room-readiness?space=solo', f.host, { username: '甲' })).status, 409);
  assert.equal(f.calls.length, 0);
  const called = Promise.withResolvers();
  const pending = Promise.withResolvers();
  f.grant(() => { called.resolve(); return pending.promise; });
  const checking = f.check();
  await called.promise;
  const changed = await f.mutate({ action: 'vote', currentId: f.state.current.id, playbackVersion: f.state.playbackVersion });
  assert.equal(changed.status, 200);
  pending.resolve(source);
  assert.equal((await checking).status, 409);
  assert.equal((await f.check()).status, 409);
  const room = await f.room();
  assert.equal(room.current.id, songs[1].id);
  assert.equal(room.readiness.totals[songs[1].id], undefined);
  f.tick(5000);
  f.grant(() => { throw Object.assign(new Error(), { status: 503 }); });
  const failed = await f.check(f.host, '甲', { revision: room.revision, trackId: room.queue[0].id, confirmed: 80 });
  assert.equal(failed.value.inconclusive, true);
  assert.equal((await f.room()).readiness.totals[room.queue[0].id].unknown, 1);
});

test('queue removal discards both results and a new grant is required for real playback', async t => {
  const f = await fixture(t);
  await f.check();
  assert.equal((await f.room()).readiness.totals[songs[1].id].confirmed, 1);
  assert.equal((await f.mutate({ action: 'remove', trackId: songs[2].id })).status, 200);
  const moved = await f.room();
  assert.equal(moved.readiness.totals[songs[1].id].unknown, 1);
  assert.equal(moved.queue[1].id, songs[3].id);
  f.grant(() => ({ ...source, kind: 'preview' }));
  await f.mutate({ action: 'vote', currentId: moved.current.id, playbackVersion: moved.playbackVersion });
  const playback = await f.send('/api/resolve' + f.query + '&trackId=' + songs[1].id, f.host);
  assert.equal(playback.value.kind, 'preview');
  assert.equal(f.calls.length, 2);
});

test('disabled and ended sessions withdraw while a second account remains present', async t => {
  const f = await fixture(t);
  const guest = await f.join('乙');
  const count = async () => (await f.room()).readiness.totals[songs[1].id];
  await f.check(guest, '乙');
  assert.equal((await count()).confirmed, 1);
  await f.check(guest, '乙', { disabled: true });
  assert.equal((await count()).unknown, 2);
  f.tick(4500);
  await f.check(guest, '乙');
  assert.equal((await count()).confirmed, 1);
  f.tick(31_000);
  assert.equal((await count()).total, 1);
  await f.room(guest);
  assert.equal((await count()).confirmed, 0);
  f.tick(4500);
  await f.check(guest, '乙');
  assert.equal((await count()).confirmed, 1);
  await f.send('/api/logout', guest, {});
  assert.equal((await count()).confirmed, 0);
  assert.equal((await f.check(guest, '乙')).status, 401);
});

test('a short-lived grant expires before its link, and revocation withdraws already confirmed results', async t => {
  const f = await fixture(t);
  f.grant(() => ({ ...source, expiresAt: Date.now() + 10_000 }));
  const result = await f.check();
  assert.ok(result.value.validMs > 0 && result.value.validMs <= 5200);
  const counts = async () => (await f.room()).readiness.totals[songs[1].id];
  assert.equal((await counts()).confirmed, 1);
  f.tick(6000);
  assert.equal((await counts()).unknown, 1);
  f.grant(() => source);
  await f.check();
  assert.equal((await counts()).confirmed, 1);
  f.revoke();
  assert.equal((await counts()).unknown, 1);
});

test('two devices with conflicting grants count once and stay unknown until the conflict ends', async t => {
  const f = await fixture(t);
  const second = await f.join('甲');
  await f.check();
  await f.check(second, '甲', { codecs: { mp3: false } });
  const counts = async () => (await f.room()).readiness.totals[songs[1].id];
  assert.deepEqual(await counts(), { confirmed: 0, unknown: 1, unavailable: 0, total: 1 });
  await f.check(second, '甲', { disabled: true });
  assert.equal((await counts()).confirmed, 1);
});

test('opt-in serializes work, aborts stale requests and hides offline or expired summaries', async t => {
  const real = { document: globalThis.document, navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator') };
  globalThis.document = { hidden: false };
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true });
  t.after(() => { delete globalThis.document; Object.defineProperty(globalThis, 'navigator', real.navigator); });
  const pending = Promise.withResolvers();
  const calls = [];
  const ui = new RoomReadiness((body, signal) => { calls.push({ body, signal }); return pending.promise; }, () => {}, () => null);
  t.after(() => ui.clear());
  const state = { user: { username: '甲' }, joinedRoom: { id: 'x' }, connected: true, playbackScope: 'room',
    scopeVersion: 1, revision: 1, queue: ['a', 'b', 'c'], members: [{}], serverNow: 5,
    readiness: { expiresAt: 10, totals: { a: { confirmed: 1, unknown: 0, unavailable: 0, total: 1 } } } };
  ui.update(state);
  assert.equal(calls.length, 0);
  ui.toggle();
  for (let i = 0; i < 100; i++) ui.update(state);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.trackId, 'a');
  assert.equal(readinessFor(state, 'a').confirmed, 1);
  assert.equal(readinessFor({ ...state, serverNow: 10 }, 'a'), null);
  ui.update({ ...state, connected: false });
  assert.equal(calls[0].signal.aborted, true);
  assert.match(ui.label('a'), /重新连接/);
  ui.update({ ...state, revision: 2, queue: ['c', 'a', 'b'], readiness: null });
  pending.resolve({ alternative: true, validMs: 60000 });
  await pending.promise;
  assert.doesNotMatch(ui.label('a'), /同版/);
  ui.toggle();
  assert.equal(calls.at(-1).body.disabled, true);
  assert.equal(ui.label('a'), '');
  ui.toggle();
  ui.update({ ...state, user: { username: '乙' } });
  assert.equal(ui.enabled, false);
});

test('a missing detection endpoint does not invent pending members or keep polling', async t => {
  const previous = globalThis.document;
  globalThis.document = { hidden: false };
  t.after(() => { globalThis.document = previous; });
  let requests = 0;
  const ui = new RoomReadiness(async () => {
    requests++;
    throw Object.assign(new Error(), { status: 404, code: 'not-found' });
  }, () => {}, () => null);
  t.after(() => ui.clear());
  const state = { user: { username: '甲' }, joinedRoom: { id: 'x' }, connected: true, playbackScope: 'room',
    revision: 1, queue: ['a', 'b'], members: [{}], readiness: null };
  ui.update(state);
  ui.toggle();
  assert.equal(ui.label('a'), '正在检测');
  assert.equal(ui.label('b'), '排队检测中');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ui.timer, null);
  for (const id of state.queue) assert.match(ui.label(id), /当前服务器未开放/);
  ui.update({ ...state, revision: 2, queue: ['b', 'c'] });
  ui.toggle();
  assert.equal(requests, 1);
  assert.equal(ui.label('b'), '');
});

test('deferred, failed and inconclusive checks are distinct from real room results', async t => {
  const previous = globalThis.document;
  globalThis.document = { hidden: false };
  t.after(() => { globalThis.document = previous; });
  const state = { user: { username: '甲' }, joinedRoom: { id: 'x' }, connected: true, playbackScope: 'room',
    revision: 1, queue: ['a'], members: [{}], readiness: null };
  const ui = new RoomReadiness(async () => { throw new Error('offline'); }, () => {}, () => null);
  t.after(() => ui.clear());
  ui.update(state, 'auto', '弱网模式已暂停检测');
  ui.toggle();
  assert.equal(ui.label('a'), '弱网模式已暂停检测');
  ui.update(state);
  await new Promise(resolve => setImmediate(resolve));
  assert.match(ui.label('a'), /检测失败.*重试/);
  ui.check = async () => ({ validMs: 60_000, inconclusive: true });
  ui.next = 0;
  ui.update({ ...state, revision: 2 });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(ui.label('a'), /无法预判/);
  ui.update({ ...state, revision: 2, readiness: { totals: { a: { confirmed: 1, unknown: 0, unavailable: 0, total: 1 } } } });
  assert.match(ui.label('a'), /^可播 1/);
});
