import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LocalD1 } from '../server/local-db.js';
import { createHandler } from '../server/api.js';
import { MemoryPresence } from '../server/memory-presence.js';

function setup(t, { memoryPresence = false } = {}) {
  const DB = new LocalD1({ dbPath: ':memory:' });
  const env = { DB, ALLOWED_USERNAMES: '柠檬,叶原,丰川祥子,奶龙', ...(memoryPresence ? { PRESENCE: new MemoryPresence() } : {}) };
  t.after(() => DB.close());
  let time = 1_800_000_000_000;
  let providerDelay = 0;
  const tracks = [1, 2, 3].map(id => ({ platform: 'netease', sourceId: String(id), title: `Track ${id}`, artist: 'Test', duration: 10 }));
  const handler = createHandler({ now: () => time, importPlaylist: async () => {
    time += providerDelay;
    return { platform: 'netease', id: '123', title: 'Test', tracks };
  } });
  const request = async (path, cookie, data) => {
    const response = await handler(new Request(`http://listen.test${path}`, {
      method: data ? 'POST' : 'GET',
      headers: { ...(cookie ? { cookie } : {}), ...(data ? { origin: 'http://listen.test', 'content-type': 'application/json' } : {}) },
      ...(data ? { body: JSON.stringify(data) } : {}),
    }), env);
    return { status: response.status, headers: response.headers, ...await response.json() };
  };
  const login = async name => (await request('/api/login', null, { username: name })).headers.get('set-cookie').split(';')[0];
  const read = cookie => request('/api/room', cookie);
  const act = (cookie, data) => request('/api/room', cookie, data);
  const prepare = async cookie => {
    await request('/api/playlists/import', cookie, { url: 'netease:123' });
    for (let id = 1; id <= 3; id++) await act(cookie, { action: 'enqueue', trackId: `netease:${id}` });
    return (await read(cookie)).room;
  };
  const intent = room => ({ currentId: room.current?.id, playbackVersion: room.playbackVersion });
  const ready = (cookie, room) => act(cookie, { action: 'ready', ...intent(room) });
  const changes = () => DB.database.prepare('SELECT total_changes() AS count').get().count;
  return { DB, request, read, act, login, prepare, intent, ready, changes, advance: ms => { time += ms; }, delayProvider: ms => { providerDelay = ms; } };
}

test('late listeners receive the same server clock anchor and generation', async t => {
  const f = setup(t);
  const a = await f.login('柠檬');
  let room = await f.prepare(a);
  room = (await f.act(a, { action: 'play', ...f.intent(room) })).room;
  f.advance(4200);
  const b = await f.login('叶原');
  const late = await f.request('/api/bootstrap', b);
  assert.equal(late.room.current.id, room.current.id);
  assert.equal(late.room.playbackVersion, room.playbackVersion);
  assert.equal(late.room.position + (late.serverTime - late.room.updatedAt) / 1000, 4.2);
  assert.equal(late.room.members.length, 2);
});

test('old seeks cannot move a newly selected song or overwrite newer playback', async t => {
  const f = setup(t);
  const a = await f.login('柠檬');
  const old = await f.prepare(a);
  const next = (await f.act(a, { action: 'vote' })).room;
  assert.equal(next.current.id, 'netease:2');
  const stale = await f.act(a, { action: 'seek', position: 8, ...f.intent(old) });
  assert.equal(stale.status, 409);
  assert.equal(stale.error.code, 'stale-playback');
  const seek = (await f.act(a, { action: 'seek', position: 5, ...f.intent(next) })).room;
  assert.ok(seek.playbackVersion > next.playbackVersion);
  assert.equal((await f.act(a, { action: 'pause', ...f.intent(next) })).status, 409);
  assert.equal((await f.read(a)).room.position, 5);
});

test('unrelated room updates do not invalidate playback intent', async t => {
  const f = setup(t);
  const a = await f.login('柠檬');
  let room = await f.prepare(a);
  const renamed = (await f.act(a, { action: 'rename', name: '一起听' })).room;
  assert.equal(renamed.playbackVersion, room.playbackVersion);
  assert.ok(renamed.revision > room.revision);
  room = (await f.act(a, { action: 'play', ...f.intent(room) })).room;
  assert.equal(room.playing, true);
  await f.act(a, { action: 'rename', name: '继续听' });
  f.advance(10_000);
  const ended = await f.act(a, { action: 'ended', ...f.intent(room) });
  assert.equal(ended.status, 200);
  assert.equal(ended.room.current.id, 'netease:2');
});

test('server advances without browser ended and does not carry a long delay into the next song', async t => {
  const f = setup(t);
  const a = await f.login('柠檬');
  let room = await f.prepare(a);
  room = (await f.act(a, { action: 'play', ...f.intent(room) })).room;
  f.advance(25_500);
  const current = (await f.read(a)).room;
  assert.equal(current.current.id, 'netease:2');
  assert.equal(current.position, 0);
  assert.equal(current.playing, false);
  assert.ok(current.transition);
  assert.deepEqual(current.queue.map(track => track.id), ['netease:3']);
  assert.equal((await f.read(a)).room.revision, current.revision, 'reading a preparing room does not keep changing its generation');
});

test('the first request after the last song ends starts the next song', async t => {
  for (const trigger of ['clock refresh', 'media ended', 'enqueue reaches the boundary first']) {
    await t.test(trigger, async t => {
      const f = setup(t);
      const a = await f.login('柠檬');
      await f.request('/api/playlists/import', a, { url: 'netease:123' });
      await f.act(a, { action: 'enqueue', trackId: 'netease:1' });
      const playing = (await f.act(a, { action: 'play' })).room;
      f.advance(10_500);
      const stopped = trigger === 'clock refresh' ? await f.read(a)
        : trigger === 'media ended' ? await f.act(a, { action: 'ended', ...f.intent(playing) }) : null;
      if (stopped) {
        assert.equal(stopped.status, 200);
        assert.equal(stopped.room.position, 10);
        assert.equal(stopped.room.playing, false);
      }
      const next = await f.act(a, { action: 'enqueue', trackId: 'netease:2' });
      assert.equal(next.status, 200);
      assert.equal(next.room.current.id, 'netease:2');
      assert.equal(next.room.position, 0);
      assert.deepEqual(next.room.queue, []);
      const started = next.room.transition
        ? await f.act(a, { action: 'ready', ...f.intent(next.room) }) : next;
      assert.equal(started.room.playing, true);
      const queued = await f.act(a, { action: 'enqueue', trackId: 'netease:3' });
      assert.equal(queued.room.current.id, 'netease:2');
      assert.deepEqual(queued.room.queue.map(track => track.id), ['netease:3']);
      assert.equal((await f.act(a, { action: 'ended', ...f.intent(playing) })).status, 409);
    });
  }
});

test('a legacy room stuck at the end resumes its queued songs in order', async t => {
  const f = setup(t);
  const a = await f.login('柠檬');
  const imported = await f.request('/api/playlists/import', a, { url: 'netease:123' });
  await f.act(a, { action: 'enqueue', trackId: 'netease:1' });
  await f.act(a, { action: 'play' });
  f.advance(10_500);
  await f.read(a);
  const stored = JSON.parse(f.DB.database.prepare('SELECT state_json FROM room').get().state_json);
  delete stored.queueFinished;
  stored.queue = imported.playlist.tracks.slice(1);
  f.DB.database.prepare('UPDATE room SET state_json = ?').run(JSON.stringify(stored));
  const recovered = (await f.read(a)).room;
  assert.equal(recovered.current.id, 'netease:2');
  assert.equal(recovered.position, 0);
  assert.deepEqual(recovered.queue.map(track => track.id), ['netease:3']);
  const started = recovered.transition
    ? (await f.act(a, { action: 'ready', ...f.intent(recovered) })).room : recovered;
  assert.equal(started.playing, true);
  assert.equal((await f.read(a)).room.revision, started.revision);
});

test('adding a song after a manual seek to the end keeps the room paused', async t => {
  const f = setup(t);
  const a = await f.login('柠檬');
  await f.request('/api/playlists/import', a, { url: 'netease:123' });
  await f.act(a, { action: 'enqueue', trackId: 'netease:1' });
  await f.act(a, { action: 'seek', position: 10 });
  await f.act(a, { action: 'enqueue', trackId: 'netease:2' });
  const room = (await f.read(a)).room;
  assert.equal(room.playing, false);
  assert.equal(room.current.id, 'netease:1');
  assert.deepEqual(room.queue.map(track => track.id), ['netease:2']);
});

test('simultaneous ended notifications advance once', async t => {
  const f = setup(t);
  const a = await f.login('柠檬');
  const b = await f.login('叶原');
  let room = await f.prepare(a);
  room = (await f.act(a, { action: 'play', ...f.intent(room) })).room;
  f.advance(10_000);
  const result = await Promise.all([a, b].map(cookie => f.act(cookie, { action: 'ended', ...f.intent(room) })));
  assert.equal(result.filter(r => r.status === 200).length, 1);
  assert.equal(result.filter(r => r.status === 409).length, 1);
  assert.equal((await f.read(a)).room.current.id, 'netease:2');
});

test('timing separates provider processing from network round trip', async t => {
  const f = setup(t);
  const a = await f.login('柠檬');
  f.delayProvider(2300);
  const result = await f.request('/api/playlists/import', a, { url: 'netease:123' });
  assert.equal(result.status, 200);
  assert.equal(result.serverTime - result.serverReceivedAt, 2300);
});

test('votes belonging to an expired song cannot skip the following song', async t => {
  const f = setup(t);
  const a = await f.login('柠檬');
  await f.login('叶原');
  await f.login('丰川祥子');
  let room = await f.prepare(a);
  room = (await f.act(a, { action: 'play', ...f.intent(room) })).room;
  await f.act(a, { action: 'vote' });
  f.advance(31_000);
  // Make the song long enough that only the first boundary has passed.
  const row = f.DB.database.prepare('SELECT state_json FROM room').get();
  const state = JSON.parse(row.state_json);
  state.current.duration = 30;
  state.queue.forEach(track => { track.duration = 30; });
  f.DB.database.prepare('UPDATE room SET state_json = ?').run(JSON.stringify(state));
  const next = (await f.read(a)).room;
  assert.equal(next.members.length, 1);
  assert.equal(next.current.id, 'netease:2');
  assert.equal(next.position, 0);
  assert.equal(next.transition.total, 1);
  assert.equal(next.queue.length, 1);
  assert.deepEqual(next.votes, []);
});

test('a late ended notification also starts the next song at zero', async t => {
  const f = setup(t);
  const a = await f.login('柠檬');
  let room = await f.prepare(a);
  room = (await f.act(a, { action: 'play', ...f.intent(room) })).room;
  f.advance(25_500);
  const ended = await f.act(a, { action: 'ended', ...f.intent(room) });
  assert.equal(ended.status, 200);
  assert.equal(ended.room.current.id, 'netease:2');
  assert.equal(ended.room.position, 0);
  assert.ok(ended.room.transition);
});

test('a delayed vote for the previous song cannot skip the next song', async t => {
  const f = setup(t);
  const a = await f.login('柠檬');
  const old = await f.prepare(a);
  await f.act(a, { action: 'vote', currentId: old.current.id });
  const result = await f.act(a, { action: 'vote', currentId: old.current.id });
  assert.equal(result.status, 409);
  assert.equal(result.error.code, 'stale-playback');
  assert.equal((await f.read(a)).room.current.id, 'netease:2');
});

test('automatic advance freezes at zero until all distinct sessions are ready', async t => {
  const f = setup(t, { memoryPresence: true });
  const a = await f.login('柠檬');
  const sameName = await f.login('柠檬');
  const b = await f.login('叶原');
  const first = await f.prepare(a);
  const playing = (await f.act(a, { action: 'play', ...f.intent(first) })).room;
  f.advance(10_000);
  const ended = await f.act(a, { action: 'ended', ...f.intent(playing) });
  const next = ended.room;
  assert.equal(ended.status, 200);
  assert.equal(next.current.id, 'netease:2');
  assert.equal(next.playing, false);
  assert.equal(next.position, 0);
  assert.equal(next.startAt, null);
  assert.equal(next.members.length, 2);
  assert.deepEqual(next.transition, { deadlineAt: ended.serverTime + 8000, ready: 0, total: 3, quorum: 2 });

  const before = f.changes();
  assert.equal((await f.ready(a, playing)).room.transition.ready, 0, 'stale report is ignored');
  assert.equal((await f.ready(a, next)).room.transition.ready, 1);
  assert.equal((await f.ready(a, next)).room.transition.ready, 1, 'same session reports once');
  assert.equal((await f.ready(sameName, next)).room.transition.ready, 2, 'second device is distinct');
  assert.equal((await f.read(a)).room.revision, next.revision);
  assert.equal(f.changes(), before, 'room snapshots and ready reports leave SQLite unchanged while waiting');
  const scheduled = await f.ready(b, next);
  assert.equal(scheduled.room.transition, null);
  assert.equal(scheduled.room.playing, true);
  assert.equal(scheduled.room.position, 0);
  assert.equal(scheduled.room.startAt, scheduled.serverTime + 750);
  assert.equal(scheduled.room.updatedAt, scheduled.room.startAt);
  assert.equal(scheduled.room.playbackVersion, next.playbackVersion);
  assert.equal(scheduled.room.revision, next.revision + 1);
  assert.equal(f.changes(), before + 1);
  const late = await f.ready(a, next);
  assert.equal(late.room.revision, scheduled.room.revision);
  assert.equal(late.room.startAt, scheduled.room.startAt);
});

test('two-thirds quorum releases after the grace period and a legacy room releases by deadline', async t => {
  const f = setup(t, { memoryPresence: true });
  const a = await f.login('柠檬');
  const b = await f.login('叶原');
  await f.login('丰川祥子');
  const first = await f.prepare(a);
  await f.act(a, { action: 'play', ...f.intent(first) });
  f.advance(10_000);
  const second = (await f.read(a)).room;
  await Promise.all([f.ready(a, second), f.ready(b, second)]);
  f.advance(1249);
  assert.equal((await f.read(a)).room.transition.ready, 2);
  f.advance(1);
  const scheduled = await f.read(a);
  assert.equal(scheduled.room.transition, null);
  assert.equal(scheduled.room.startAt, scheduled.serverTime + 750);

  f.advance(10_750);
  const third = (await f.read(a)).room;
  assert.equal(third.current.id, 'netease:3');
  assert.equal(third.transition.ready, 0);
  f.advance(7999);
  assert.equal((await f.read(a)).room.playing, false);
  f.advance(1);
  const fallback = await f.read(a);
  assert.equal(fallback.room.playing, true);
  assert.equal(fallback.room.startAt, fallback.serverTime + 750);
  assert.equal(fallback.room.transition, null);
  f.advance(750);
  assert.equal((await f.read(a)).room.startAt, null);
  f.advance(10_000);
  const final = (await f.read(a)).room;
  assert.equal(final.current.id, 'netease:3');
  assert.equal(final.playing, false);
  assert.equal(final.position, 10);
  assert.equal(final.transition, null);
});

test('slow room reads do not consume the scheduled start lead', async t => {
  const f = setup(t, { memoryPresence: true });
  const a = await f.login('柠檬');
  const first = await f.prepare(a);
  await f.act(a, { action: 'play', ...f.intent(first) });
  f.advance(10_000);
  const pending = (await f.read(a)).room;
  const prepare = f.DB.prepare.bind(f.DB);
  f.DB.prepare = sql => {
    if (sql.startsWith('SELECT revision, state_json FROM room')) f.advance(1500);
    return prepare(sql);
  };
  const scheduled = await f.ready(a, pending);
  assert.equal(scheduled.serverTime - scheduled.serverReceivedAt, 1500);
  assert.equal(scheduled.room.startAt, scheduled.serverTime + 750);
});

test('a vote while playing waits on the original roster, drops exits and never counts newcomers', async t => {
  const f = setup(t, { memoryPresence: true });
  const a = await f.login('柠檬');
  const b = await f.login('叶原');
  const first = await f.prepare(a);
  const playing = (await f.act(a, { action: 'play', ...f.intent(first) })).room;
  await f.act(a, { action: 'vote', currentId: playing.current.id });
  const pending = (await f.act(b, { action: 'vote', currentId: playing.current.id })).room;
  assert.equal(pending.current.id, 'netease:2');
  assert.equal(pending.transition.total, 2);
  const newcomer = await f.login('奶龙');
  assert.equal((await f.ready(newcomer, pending)).room.transition.ready, 0);
  assert.equal((await f.ready(a, pending)).room.transition.ready, 1);
  assert.equal((await f.request('/api/logout', b, {})).status, 200);
  const scheduled = await f.read(a);
  assert.equal(scheduled.room.transition, null);
  assert.equal(scheduled.room.startAt, scheduled.serverTime + 750);
  assert.equal((await f.read(newcomer)).room.startAt, scheduled.room.startAt);

  const paused = (await f.act(a, { action: 'pause', ...f.intent(scheduled.room) })).room;
  assert.equal(paused.playing, false);
  assert.equal(paused.startAt, null, 'manual pause cancels the scheduled start');
  f.advance(8000);
  assert.equal((await f.read(a)).room.playing, false);
});
