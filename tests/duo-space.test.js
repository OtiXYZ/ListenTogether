import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, createHash } from 'node:crypto';
import { createHandler } from '../server/api.js';
import { LocalD1 } from '../server/local-db.js';

const track = n => ({ id: 'netease:' + n, platform: 'netease', sourceId: String(n),
  title: '测试曲目 ' + n, artist: '测试作者', duration: 300, privateField: 'hidden' });

function setup(t, dbPath = ':memory:') {
  const db = new LocalD1({ dbPath });
  t.after(() => db.close());
  const names = ['甲', '乙', '丙', '丁'];
  const env = { DB: db, ALLOWED_USERNAMES: names.join(',') };
  let time = Date.parse('2026-12-27T15:59:49Z');
  const handler = createHandler({ now: () => time });
  async function login(name) {
    const key = randomBytes(32).toString('hex');
    const hash = createHash('sha256').update(key).digest('hex');
    await db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)').bind(hash, name, time + 7 * 86400000, time).run();
    if (name !== '丁') await db.prepare('INSERT OR IGNORE INTO account_passwords VALUES (?, ?)').bind(name, 'fixture-only').run();
    return async function api(data, path = '/api/duo-space', status = 200) {
      const headers = { cookie: 'tongpin_sid=' + key, origin: 'http://127.0.0.1', 'content-type': 'application/json' };
      const response = await handler(new Request(headers.origin + path, { headers,
        method: data ? 'POST' : 'GET', body: data ? JSON.stringify({ owner: name, ...data }) : undefined }), env);
      const result = await response.json();
      if (Array.isArray(status)) {
        assert.ok(status.includes(response.status), result.error?.code || path);
        return response.status;
      }
      assert.equal(response.status, status, result.error?.code || path);
      return result;
    };
  }
  async function pair(a, b) {
    const { invites: [invite] } = await a({ action: 'invite', target: '乙' });
    return (await b({ action: 'accept', id: invite.id })).pair;
  }
  return { db, login, pair, advance: ms => { time += ms; }, now: () => time };
}

test('verified membership, role checks, expiry, revocation, invite settings and concurrent acceptance', async t => {
  const { login, advance, db } = setup(t);
  const a = await login('甲'), b = await login('乙'), c = await login('丙'), legacy = await login('丁');
  await legacy(null, undefined, 403);
  await a({ action: 'invite', target: '甲' }, undefined, 400);
  await a({ action: 'invite', target: '丁' }, undefined, 409);
  const invite = () => a({ action: 'invite', target: '乙' }).then(r => r.invites[0].id);
  let id = await invite();
  await a({ action: 'accept', id }, undefined, 409);
  await a({ action: 'invite', target: '乙' }, undefined, 409);
  await c({ action: 'accept', id }, undefined, 409);
  assert.equal((await b()).pair, undefined);
  await c({ action: 'accept', owner: '乙', id }, undefined, 409);
  assert.equal((await a({ action: 'pulse', id })).active, false);
  await a({ action: 'add', id, trackId: track(1).id, version: 0 }, undefined, 409);
  await b({ action: 'reject', id });
  id = await invite();
  await a({ action: 'cancel', id });
  await b({ action: 'accept', id }, undefined, 409);
  id = await invite();
  advance(86400000);
  await b({ action: 'accept', id }, undefined, 409);
  await b({ action: 'privacy', blocked: true });
  await a({ action: 'invite', target: '乙' }, undefined, 409);
  await b({ action: 'privacy', blocked: false });
  id = await invite();
  const second = (await c({ action: 'invite', target: '乙' })).invites[0].id;
  const statuses = await Promise.all([id, second].map(key =>
    b({ action: 'accept', id: key }, undefined, [200,409])));
  assert.deepEqual(statuses.sort(), [200,409]);
  const active = (await b()).pair;
  const [partner, outsider] = active.id === id ? [a, c] : [c, a];
  assert.equal((await partner()).pair.id, active.id);
  assert.deepEqual((await outsider()).invites, []);
  await b({ action: 'accept', id: active.id }, undefined, 409);
  await outsider({ action: 'unlink', id: active.id }, undefined, 409);
  await a({ action: 'invite', target: '丙' }, undefined, 409);
  assert.equal(await db.prepare('SELECT count(*) AS n FROM duo_space').first('n'), 1);
  await partner({ action: 'unlink', id: active.id });
  await b({ action: 'record', id, enabled: true }, undefined, 409);
});

test('only selected metadata, explicit likes, versioned joint edits, own notes and scoped playback', async t => {
  const { db, login, pair } = setup(t);
  const a = await login('甲'), b = await login('乙'), c = await login('丙');
  const { id } = await pair(a, b);
  await db.prepare("INSERT OR REPLACE INTO user_library(username,favorites_json,history_json) VALUES (?, ?, ?)").bind('甲',
    JSON.stringify([1,2,3,4].map(track)), JSON.stringify([track(5)])).run();
  const add = { action: 'add', trackId: track(1).id, id, version: 0 };
  await b(add, undefined, 403);
  await c(add, undefined, 409);
  await a({ ...add, trackId: track(5).id }, undefined, 403);
  const result = await a(add);
  assert.deepEqual(result.pair.playlist, [track(1).id]);
  assert.equal(result.pair.score, null);
  assert.doesNotMatch(JSON.stringify(await b()), /hidden|netease:[2-5]/);
  await a(add, undefined, 409);
  let version = 1;
  const change = async (who, action, n, note = '') => (await who({ action, id, version: version++, trackId: track(n).id, note })).pair;
  await change(a, 'gift', 2, '<script>私信</script>');
  await change(b, 'add', 2);
  await change(a, 'add', 3);
  await change(a, 'like', 1);
  await change(b, 'like', 1);
  await change(a, 'like', 2);
  const match = await change(b, 'like', 3);
  assert.equal(match.score, 33);
  assert.deepEqual(match.common, [track(1).id]);
  assert.equal(match.received.note, '<script>私信</script>');
  assert.equal((await change(b, 'withdraw')).received.id, track(2).id);
  assert.equal((await change(a, 'withdraw')).sent, null);
  await change(b, 'remove', 2);
  const select = { action: 'select', duoId: id, trackId: track(1).id };
  await c(select, '/api/room?space=solo', 403);
  assert.equal((await b(select, '/api/room?space=solo')).room.current.id, track(1).id);
  await a({ action: 'unlink', id });
  assert.equal((await b()).pair, undefined);
  assert.equal((await b({ action: 'status' })).active, false);
  await b({ action: 'gift', id, version, trackId: track(1).id, note: '' }, undefined, 409);
  await b(select, '/api/room?space=solo', 403);
  const fresh = await pair(a, b);
  assert.notEqual(fresh.id, id);
  assert.deepEqual(fresh.playlist, []);
  assert.deepEqual(fresh.mine, []);
  assert.equal(fresh.received, null);
  await b(select, '/api/room?space=solo', 403);
  await b({ ...select, duoId: fresh.id }, '/api/room?space=solo', 403);
});

test('two authenticated progressing room outputs, overlap watermark, UTC calendar, privacy and deletion', async t => {
  const { login, db, pair, advance, now } = setup(t);
  const a = await login('甲'), b = await login('乙'), c = await login('丙');
  const { room } = await a({ action: 'create', name: '测试房间' }, '/api/spaces', 201);
  const join = { action: 'join', expectedRoomId: room.id };
  await c(join, '/api/spaces');
  const invite = (await a({ action: 'invite', target: '乙' })).invites[0];
  const id = invite.id;
  const report = (who, position) => who({ action: 'pulse', id, roomId: room.id, playbackVersion: 5, trackId: track(1).id, position });
  const set = (playing = true) => db.prepare('UPDATE room SET state_json = ? WHERE id = ?')
    .bind(JSON.stringify({ current: track(1), position: 0, playing, updatedAt: now(), fixedRoom: true, playbackVersion: 5 }), room.id).run();
  await set();
  await report(a, 0);
  await report(b, 0);
  advance(5000);
  assert.equal((await report(a, 5)).active, false);
  assert.equal((await report(b, 5)).active, false);
  assert.equal(await db.prepare('SELECT count(*) AS n FROM duo_runs').first('n'), 0);
  const { songs, first, score } = (await b({ action: 'accept', id })).pair;
  // The fixed room already has two authenticated listeners, but only one
  // is a participant in this space. No pending room or song can be retained.
  await report(a, 5);
  assert.equal(await db.prepare('SELECT samples FROM duo_space WHERE id = ?').bind(id).first('samples'), '{}');
  await b(join, '/api/spaces');
  assert.deepEqual(songs, []);
  assert.equal(first, undefined);
  assert.equal(score, null);
  await set();
  await report(a, 0);
  assert.equal((await report(c, 0)).active, false);
  advance(2000);
  await report(a, 2);
  await report(b, 2);
  advance(5000);
  await report(a, 7);
  await report(a, 7);
  await report(b, 7);
  advance(5000);
  await report(b, 12);
  await report(a, 12);
  const stats = (await a(null, '/api/duo-space?zone=Asia%2FShanghai')).pair;
  assert.equal(stats.duration, 10000);
  assert.equal(stats.first.at, now() - 10000);
  assert.equal(stats.songs[0].count, 1);
  assert.deepEqual(stats.days.map(x => x.ms), [4000, 6000]);
  assert.equal((await b()).pair.days.length, 1);
  assert.ok(!JSON.stringify(stats).includes(room.id));
  await set(false);
  advance(3000);
  await report(a, 15);
  await report(b, 15);
  assert.equal((await a()).pair.duration, 10000);
  await set();
  await report(a, 0);
  await report(b, 0);
  advance(20000);
  await report(a, 20);
  await report(b, 20);
  assert.equal((await a()).pair.duration, 10000);
  await b({ action: 'record', id, version: 0, enabled: false });
  assert.equal((await report(a, 20)).active, false);
  await a({ action: 'clear', id, version: 0 }, undefined, 409);
  assert.equal((await b()).pair.duration, 10000);
  await a({ action: 'clear', id, version: 1 });
  assert.equal((await b()).pair.duration, 0);
  await b({ action: 'record', id, version: 2, enabled: true });
  // Re-establish room presence after the simulated network gap.
  await a(join, '/api/spaces');
  await b(join, '/api/spaces');
  await set();
  await report(a, 0);
  await report(b, 0);
  advance(2000);
  await b({ action: 'leave' }, '/api/spaces');
  advance(2000);
  await report(a, 4);
  assert.equal(await db.prepare('SELECT samples FROM duo_space WHERE id = ?').bind(id).first('samples'), '{}');
  await report(b, 4);
  advance(1000);
  await b(join, '/api/spaces');
  await report(b, 5);
  await report(a, 5);
  assert.equal((await a()).pair.duration, 0);
  advance(4000);
  await report(a, 9);
  await report(b, 9);
  assert.equal((await a()).pair.duration, 4000);
  await b({ action: 'unlink', id });
  assert.equal((await report(a, 21)).active, false);
  assert.equal(await db.prepare('SELECT count(*) AS n FROM duo_runs').first('n'), 0);
});

test('sender and recipient decisions cannot be replayed across a cancelled or replaced invitation', async t => {
  const { login, db } = setup(t);
  const a = await login('甲'), b = await login('乙'), c = await login('丙');
  const invite = async () => (await a({ action: 'invite', target: '乙' })).invites[0].id;
  const first = await invite();
  const race = id => Promise.all([
    a({ action: 'cancel', id }, undefined, [200,409]),
    b({ action: 'accept', id }, undefined, [200,409]),
  ]);
  const firstRace = await race(first);
  assert.deepEqual([...firstRace].sort(), [200,409]);
  const initial = await a();
  assert.equal(Boolean(initial.pair), firstRace[1] === 200);
  if (initial.pair) await b({ action: 'unlink', id: first });
  const id = await invite();
  assert.notEqual(first, id);
  await b({ action: 'accept', id: first }, undefined, 409);
  await a({ action: 'cancel', id: first }, undefined, 409);
  await c({ action: 'reject', id }, undefined, 409);
  assert.equal((await b()).invites[0].id, id);
  assert.equal((await b({ action: 'accept', id })).pair.id, id);
  await a({ action: 'cancel', id }, undefined, 409);
  assert.equal((await a()).pair.id, id);
  assert.deepEqual((await c()).invites, []);
  const [unlinked, write] = await Promise.all([
    b({ action: 'unlink', id }),
    a({ action: 'record', id, enabled: true, version: 0 }, undefined, [200,409]),
  ]);
  assert.equal(unlinked.pair, undefined);
  assert.ok([200,409].includes(write));
  assert.equal((await a()).pair, undefined);
  assert.equal(await db.prepare('SELECT count(*) AS n FROM duo_space').first('n'), 0);
});

test('rename keeps accepted membership, restarts preserve privacy and stale owners cannot act', async t => {
  const folder = mkdtempSync(join(process.cwd(), '.duo-test-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const path = join(folder, 'test.sqlite');
  const { login, db, pair } = setup(t, path);
  const a = await login('甲'), b = await login('乙');
  const { id } = await pair(a, b);
  await a({ action: 'privacy', blocked: true });
  await b({ action: 'record', id, version: 0, enabled: false });
  await a({ username: '新甲' }, '/api/profile/name?space=solo');
  await a({ action: 'unlink', id }, undefined, 409);
  assert.equal((await b()).pair.partner, '新甲');
  db.close();
  const reopened = setup(t, path);
  const next = await reopened.login('新甲');
  const state = await next();
  assert.equal(state.pair.id, id);
  assert.equal(state.blocked, true);
  assert.equal(state.pair.together, false);
  await next({ action: 'unlink', id });
  assert.equal((await next()).blocked, true);
});
