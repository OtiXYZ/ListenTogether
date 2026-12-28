import { test } from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { LocalDatabase } from '../server/local-db.js';
import { createHandler } from '../server/api.js';
import { STARTER_TRACKS } from '../server/recommendations.js';
import { evaluateSmart } from '../server/smart-playlists.js';

const now = 1_800_000_000_000;
const day = 86_400_000;
const track = (id, platform = 'netease') => ({
  id: platform + ':' + id, sourceId: String(id), platform, title: '测试曲 ' + id,
  artist: '雾 蓝', album: '专辑', duration: 123,
});
const a = track(1), b = track(2), c = track(3);
const rule = { name: '测试', conditions: [{ field: 'liked', value: true }], mode: 'all', limit: 50, sort: 'liked', dedupe: false };
const library = { favorites: [{ ...a, likedAt: now - day }, b], history: [b, c],
  events: [{ track: a, at: now - day }, { track: a, at: now - 2 * day }, { track: b }, { track: c, at: now - day - 1 }],
  collections: [{ origin: 'custom', tracks: [a, c] }] };
const ids = (conditions, extras, facts = library) => evaluateSmart({ ...rule, ...extras, conditions }, facts, now).items.map(row => row.track.id);
const where = (field, value) => ({ field, value });

test('rolling days include the exact cutoff in recent, exclude unknowns and use only confirmed plays', () => {
  assert.deepEqual(ids([where('likedWithin', 1)]), [a.id]);
  assert.deepEqual(ids([where('unheard', 1)]), [c.id]);
  assert.deepEqual(ids([where('plays', 2)]), [a.id]);
  assert.deepEqual(ids([where('liked', false), where('source', 'history')]), [c.id]);
  assert.deepEqual(ids([where('plays', 2), where('unheard', 1)], { mode: 'any' }), [a.id, c.id]);
  assert.deepEqual(ids([where('artist', '雾'), where('platform', 'qq')]), []);
  assert.deepEqual(ids([where('artist', '蓝'), where('source', 'custom')], { sort: 'last' }), [a.id, c.id]);
  assert.deepEqual(ids([where('plays', 1)], { sort: 'oldest' }), [c.id, a.id, b.id]);
});

test('exact ID union, optional same-version collapse before limit, stable ties and distinct editions', () => {
  const qq = { ...a, id: 'qq:q', sourceId: 'q', platform: 'qq' };
  const live = { ...qq, id: 'qq:x', sourceId: 'x', album: '现场' };
  const sources = tracks => ({ favorites: [], events: [], history: [], collections: [{ origin: 'imported', tracks }] });
  const testRows = [a, qq, live, b, a];
  const rows = [where('source', 'imported')];
  assert.deepEqual(ids(rows, { sort: 'title' }, sources(testRows)), [a.id, qq.id, live.id, b.id]);
  assert.deepEqual(ids(rows, { sort: 'title', limit: 2, dedupe: true }, sources(testRows.reverse())), [a.id, live.id]);
  assert.deepEqual(ids(rows, { sort: 'title', dedupe: true }, sources([{ ...a, album: '' }, qq])), [a.id, qq.id]);
});

test('20 × 2000 personal entries evaluated once with stable bounded output', t => {
  const collections = Array.from({ length: 20 }, (_, i) => ({
    origin: 'imported', tracks: Array.from({ length: 2000 }, (_, j) => track(i * 2000 + j)),
  }));
  const start = performance.now();
  const result = evaluateSmart({ ...rule, conditions: [where('source', 'imported')], sort: 'title', dedupe: true, limit: 2000 },
    { ...library, collections }, now);
  t.diagnostic('40000 首筛选、排序和去重耗时 ' + (performance.now() - start).toFixed(1) + ' ms');
  assert.equal(result.total, 40000);
  assert.equal(result.items.length, 2000);
  assert.equal(result.items.at(-1).track.id, 'netease:1999');
});

async function fixture(t) {
  const DB = new LocalDatabase({ dbPath: ':memory:' });
  t.after(() => DB.close());
  let time = now;
  const handler = createHandler({ now: () => time, roomEvents: false });
  const origin = 'http://127.0.0.1';
  async function request(path, data, cookie, expected = 200) {
    const response = await handler(new Request(origin + '/api/' + path, {
      headers: { 'content-type': 'application/json', origin, ...(cookie ? { cookie } : {}) },
      ...(data ? { method: 'POST', body: JSON.stringify(data) } : {}),
    }), { DB, ALLOWED_USERNAMES: '甲,乙' });
    const result = await response.json();
    assert.equal(response.status, expected, path + ' ' + JSON.stringify(result.error));
    return path === 'login?space=solo' ? response.headers.get('set-cookie').split(';')[0] : result;
  }
  const login = username => request('login?space=solo', { username });
  const alice = await login('甲'), bob = await login('乙');
  const smart = (action, data = {}, status, cookie = alice, owner = '甲') =>
    request('smart-playlists', { action, ...data, owner }, cookie, status);
  const like = (track, liked = true) => request('favorites?space=solo', { trackId: track.id, liked }, alice);
  return { smart, like, alice, bob, login, request, DB, advance: ms => { time += ms; } };
}

test('private CRUD, concurrent stale updates, validation and owner binding', async t => {
  const { smart, bob, login, request } = await fixture(t);
  await request('smart-playlists', { owner: '甲', action: 'list' }, null, 401);
  await smart('preview', { rule: { ...rule, limit: 2001 } }, 400);
  await smart('save', { rule: { ...rule, conditions: [where('artist', '')] } }, 400);
  await smart('save', { rule: { ...rule, conditions: [where('__proto__', '')] } }, 400);
  const { list } = await smart('save', { rule });
  assert.deepEqual((await smart('list', {}, 200, await login('甲'))).lists, [list]);
  await smart('list', {}, 409, bob);
  assert.deepEqual((await smart('list', {}, 200, bob, '乙')).lists, []);
  await smart('delete', list, 409, bob, '乙');
  await smart('save', list, 409, bob, '乙');
  const edit = (await smart('save', { ...list, rule: { ...rule, name: '修改' } })).list;
  await smart('save', list, 409);
  await smart('delete', list, 409);
  assert.equal((await smart('list')).lists[0].rule.name, '修改');
  await smart('delete', edit);
  assert.deepEqual((await smart('list')).lists, []);
});

test('library updates, solo order, stale result checks, retry and independent editable custom snapshot', async t => {
  const { smart, like, request, alice, bob, advance } = await fixture(t);
  const [first, second] = STARTER_TRACKS;
  assert.equal((await smart('preview', { rule })).items.length, 0);
  const saved = await smart('save', { rule });
  const { favorites } = await like(first);
  assert.equal(favorites[0].likedAt, undefined);
  advance(100);
  await like(second);
  const preview = await smart('preview', { rule: saved.list.rule });
  assert.deepEqual(preview.items.map(t => t.id), [second.id, first.id]);
  assert.equal(preview.items[0].likedAt, now + 100);
  const source = { kind: 'smart', owner: '甲', id: preview.id, rule };
  const data = { name: '普通副本', requestId: 'a'.repeat(32), source };
  await request('playlists', data, bob, 409);
  const play = { action: 'play-list', playlistId: 'smart', smart: source };
  await request('room?space=solo', play, bob, 409);
  const { room } = await request('room?space=solo', play, alice);
  assert.deepEqual([room.current.id, ...room.queue.map(t => t.id)], [second.id, first.id]);
  const { playlist } = await request('playlists', data, alice, 201);
  assert.equal(playlist.platform, 'custom');
  assert.equal(playlist.tracks[0].likedAt, undefined);
  await like(first, false);
  assert.deepEqual((await smart('preview', { rule })).items.map(t => t.id), [second.id]);
  await request('room?space=solo', play, alice, 409);
  await request('playlists', { ...data, requestId: 'b'.repeat(32) }, alice, 409);
  await smart('delete', saved.list);
  assert.equal((await request('playlists', data, alice)).playlist.id, playlist.id);
  assert.deepEqual((await request('playlists', undefined, alice)).playlists[0].tracks.map(t => t.id), [second.id, first.id]);
  assert.deepEqual((await smart('preview', { rule }, 200, bob, '乙')).items, []);
  advance(day + 101);
  assert.deepEqual((await smart('preview', { rule: { ...rule, conditions: [where('likedWithin', 1)] } })).items, []);
});

test('renaming an account carries rule ownership with it and a stale page cannot write', async t => {
  const { smart, alice, request } = await fixture(t);
  const { list } = await smart('save', { rule });
  await request('profile/name?space=solo', { username: '新昵称' }, alice);
  await smart('list', {}, 409);
  assert.deepEqual((await smart('list', {}, 200, alice, '新昵称')).lists, [list]);
  await smart('delete', list, 200, alice, '新昵称');
});

test('confirmed solo end is version-idempotent and updates time rules while a skip supplies no count', async t => {
  const { smart, request, alice, advance } = await fixture(t);
  const [track, skipped] = STARTER_TRACKS;
  const playback = (action, args) => request('room?space=solo', { action, ...args }, alice).then(result => result.room);
  const count = n => smart('preview', { rule: { ...rule, conditions: [where('plays', n)] } });
  const start = await playback('select', { trackId: track.id });
  const playing = await playback('play', { currentId: start.current.id, playbackVersion: start.playbackVersion });
  const report = () => request('history?space=solo', { trackId: track.id, playbackVersion: playing.playbackVersion }, alice);
  await request('history?space=solo', { trackId: skipped.id }, alice);
  assert.equal((await count(1)).total, 0);
  const duration = Math.ceil(track.duration * 1000) + 1000;
  advance(duration);
  await report();
  await report();
  assert.equal((await count(2)).total, 0);
  const result = await count(1);
  assert.equal(result.items[0].id, track.id);
  assert.equal(result.items[0].last, now + duration);
  const old = { ...rule, conditions: [where('unheard', 1)] };
  assert.equal((await smart('preview', { rule: old })).total, 0);
  advance(day + 1);
  assert.equal((await smart('preview', { rule: old })).total, 1);
});

test('legacy likes retain unknown dates, server dates survive idempotent saves and reset on re-like', async t => {
  const { DB, like, smart, advance } = await fixture(t);
  const [old, fresh] = STARTER_TRACKS;
  await DB.prepare('UPDATE user_library SET favorites_json = ? WHERE username = ?').bind(JSON.stringify([old]), '甲').run();
  await like(old);
  const recent = () => smart('preview', { rule: { ...rule, conditions: [where('likedWithin', 1)] } });
  assert.equal((await recent()).total, 0);
  assert.equal((await smart('preview', { rule })).total, 1);
  await like(fresh);
  advance(20);
  await like(fresh);
  assert.equal((await recent()).items[0].likedAt, now);
  await like(fresh, false);
  await like(fresh);
  assert.equal((await recent()).items[0].likedAt, now + 20);
});

test('a catalog-only entry cannot be upgraded by preview, snapshot or a forged solo action', async t => {
  const { smart, DB, request, alice } = await fixture(t);
  const restricted = { ...track('A'.repeat(32), 'kugou'), catalogOnly: true };
  await DB.prepare('UPDATE user_library SET favorites_json = ? WHERE username = ?').bind(JSON.stringify([restricted]), '甲').run();
  const result = await smart('preview', { rule });
  assert.equal(result.items[0].unavailable, true);
  const source = { kind: 'smart', owner: '甲', rule, id: result.id };
  const { playlist } = await request('playlists', { name: '副本', source }, alice, 201);
  assert.equal(playlist.tracks[0].catalogOnly, true);
  const play = { action: 'play-list', playlistId: 'smart', smart: source, trackId: restricted.id, track: { ...restricted, catalogOnly: false } };
  await request('room?space=solo', play, alice, 422);
  const { room } = await request('spaces', { action: 'create', name: '测试', code: 'test-playlist-17' }, alice, 201);
  const path = 'room?space=room&roomId=' + room.id;
  const before = (await request(path, undefined, alice)).room;
  await request(path, play, alice, 400);
  const after = (await request(path, undefined, alice)).room;
  assert.deepEqual(after.queue, before.queue);
  assert.equal(after.playbackVersion, before.playbackVersion);
});

test('missing metadata, future dates and incomplete listens stay unknown under all/any conditions', () => {
  const incomplete = { id: 'local:missing', title: '旧数据' };
  const future = { ...b, likedAt: now + 1 };
  const data = {
    favorites: [incomplete, future, { ...a, likedAt: now - day }],
    history: [c], events: [{ track: incomplete }, { track: future, at: now + 1 }, { track: a, at: now - day }],
    collections: [],
  };
  assert.deepEqual(ids([where('likedWithin', 1), where('plays', 1)], { mode: 'all' }, data), [a.id]);
  assert.deepEqual(ids([where('likedWithin', 1), where('unheard', 1)], { mode: 'any' }, data), [a.id]);
  assert.deepEqual(ids([where('platform', a.platform), where('liked', false)], { mode: 'all' }, data), [c.id]);
  assert.deepEqual(ids([where('artist', '不存在'), where('liked', false)], { mode: 'any' }, data), [c.id]);
  assert.deepEqual(ids([where('plays', 1), where('liked', true)], { limit: 1 }, data), [a.id]);
});

test('freshly listed saved rules reevaluate after library writes and changed conditions across sessions', async t => {
  const { smart, like, login } = await fixture(t);
  const { list } = await smart('save', { rule });
  const other = await login('甲');
  const reopen = async () => {
    const [saved] = (await smart('list', {}, 200, other)).lists;
    assert.equal(saved.id, list.id);
    return (await smart('preview', { rule: saved.rule }, 200, other)).items.map(item => item.id);
  };
  const [first, second] = STARTER_TRACKS;
  assert.deepEqual(await reopen(), []);
  await like(first);
  await like(second);
  assert.deepEqual((await reopen()).sort(), [first.id, second.id].sort());
  await smart('save', { ...list, rule: { ...rule, limit: 1 } });
  assert.equal((await reopen()).length, 1);
  await like(first, false);
  assert.deepEqual(await reopen(), [second.id]);
  await like(second, false);
  assert.deepEqual(await reopen(), []);
});
