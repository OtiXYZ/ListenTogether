import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { createLocalDatabase } from '../server/local-db.js';
import { createPlaylistImportJobs, MAX_SAVED_PLAYLISTS } from '../server/playlist-import-jobs.js';

function playlist(input) {
  const [platform, sourceId] = input.split(':');
  return {
    platform, sourceId, name: input, cover: '', tracks: [{ id: `${platform}:track` }],
    total: 3, partial: true, notes: [],
  };
}

async function until(check) {
  const deadline = Date.now() + 1_500;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await sleep(5);
  }
  assert.fail('Timed out waiting for playlist import job');
}

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'tongpin-playlist-jobs-'));
  const dbPath = join(directory, 'room.sqlite');
  const databases = [];
  const runners = [];
  const open = () => {
    const db = createLocalDatabase({ dbPath });
    databases.push(db);
    return db;
  };
  const make = (db, options = {}) => {
    const jobs = createPlaylistImportJobs({ readPlaylist: async input => playlist(input), ...options });
    runners.push([jobs, db]);
    return jobs;
  };
  t.after(async () => {
    for (const [jobs, db] of runners) await jobs.stop(db);
    for (const db of databases) db.close();
    await rm(directory, { recursive: true, force: true });
  });
  return { open, make };
}

test('recovers a queued job and an expired running lease after reopening SQLite', async t => {
  const { open, make } = await fixture(t);
  const db = open();
  const jobs = make(db);
  const abandoned = await jobs.enqueue(db, 'Alice', 'qq:1');
  const pending = await jobs.enqueue(db, 'Alice', 'netease:2');
  await db.prepare("UPDATE playlist_import_jobs SET status = 'running', lease_token = ?, lease_until = ? WHERE id = ?")
    .bind('expired-worker', Date.now() - 100, abandoned.id).run();
  db.close();
  const reopened = open();
  const recovered = make(reopened);
  recovered.start(reopened);
  const history = await until(async () => {
    const current = await recovered.list(reopened, 'Alice');
    return current.length === 2 && current.every(job => job.status === 'succeeded') && current;
  });
  assert.deepEqual(new Set(history.map(job => job.id)), new Set([abandoned.id, pending.id]));
  assert.ok(history.every(job => job.playlistId && job.imported === 1 && job.total === 3 && job.partial));
  assert.deepEqual(await recovered.list(reopened, 'Bob'), []);
  const saved = await reopened.prepare('SELECT id, username, source_id FROM user_playlists ORDER BY source_id').all();
  assert.deepEqual(saved.results.map(row => [row.username, row.source_id]), [['Alice', '1'], ['Alice', '2']]);
  assert.deepEqual(new Set(saved.results.map(row => row.id)), new Set(history.map(job => job.playlistId)));
  const persisted = await reopened.prepare('SELECT input, lease_token, lease_until FROM playlist_import_jobs').all();
  assert.ok(persisted.results.every(row => row.input === '' && row.lease_token === null && row.lease_until === null));
});

test('graceful stop releases work immediately and ignores a late provider result', async t => {
  const { open, make } = await fixture(t);
  const db = open();
  let started;
  let finishRead;
  const jobs = make(db, { readPlaylist: (_input, { signal }) => {
    started = signal;
    return new Promise(resolve => { finishRead = resolve; });
  } });
  const job = await jobs.enqueue(db, 'Alice', 'qq:10');
  jobs.start(db);
  await until(() => started);
  await jobs.stop(db);
  assert.equal(started.aborted, true);
  assert.equal((await jobs.list(db, 'Alice'))[0].status, 'queued');
  const replacement = make(db);
  replacement.start(db);
  await until(async () => (await replacement.list(db, 'Alice'))[0].status === 'succeeded');
  finishRead({ ...playlist('qq:10'), name: 'stale' });
  await Promise.resolve();
  assert.equal(await db.prepare('SELECT name FROM user_playlists WHERE source_id = ?').bind('10').first('name'), 'qq:10');
  assert.equal((await replacement.list(db, 'Alice'))[0].id, job.id);
});

test('an expired runner cannot commit after another process claims its job', async t => {
  const { open, make } = await fixture(t);
  const left = open();
  const right = open();
  let time = 100_000;
  let finishStale;
  let finishFresh;
  const oldRunner = make(left, { now: () => time, readPlaylist: () => new Promise(resolve => { finishStale = resolve; }) });
  const newRunner = make(right, { now: () => time, readPlaylist: () => new Promise(resolve => { finishFresh = resolve; }) });
  await oldRunner.enqueue(left, 'Alice', 'qq:1');
  oldRunner.start(left);
  await until(() => finishStale);
  time += 30_001;
  newRunner.start(right);
  await until(() => finishFresh);
  finishStale({ ...playlist('qq:1'), name: 'stale' });
  await sleep(10);
  assert.equal(await right.prepare('SELECT COUNT(*) AS count FROM user_playlists').first('count'), 0);
  assert.equal((await newRunner.list(right, 'Alice'))[0].status, 'running');
  finishFresh(playlist('qq:1'));
  await until(async () => (await newRunner.list(right, 'Alice'))[0].status === 'succeeded');
  assert.equal(await right.prepare('SELECT name FROM user_playlists').first('name'), 'qq:1');
});

test('deduplicates active owner input and serializes imports across two SQLite connections', async t => {
  const { open, make } = await fixture(t);
  const left = open();
  const right = open();
  const calls = [];
  let releaseFirst;
  const readPlaylist = async input => {
    calls.push(input);
    if (calls.length === 1) await new Promise(resolve => { releaseFirst = resolve; });
    return playlist(input);
  };
  const first = make(left, { readPlaylist });
  const second = make(right, { readPlaylist });
  const a = await first.enqueue(left, 'Alice', 'qq:1');
  const duplicate = await second.enqueue(right, 'Alice', 'qq:1');
  assert.equal(duplicate.id, a.id);
  await second.enqueue(right, 'Alice', 'qq:2');
  await second.enqueue(right, 'Alice', 'qq:3');
  assert.equal(await first.enqueue(left, 'Alice', 'qq:4'), null);
  assert.equal((await first.enqueue(left, 'Alice', 'qq:1')).id, a.id);
  await second.enqueue(right, 'Bob', 'qq:1');
  first.start(left);
  second.start(right);
  await until(() => releaseFirst);
  const alice = await first.list(left, 'Alice');
  assert.equal(alice.filter(job => job.status === 'running').length, 1);
  assert.equal((await second.list(right, 'Bob'))[0].status, 'queued');
  assert.deepEqual(calls, ['qq:1']);
  releaseFirst();
  await until(async () => (await second.list(right, 'Bob'))[0].status === 'succeeded');
  assert.deepEqual(calls, ['qq:1', 'qq:2', 'qq:3', 'qq:1']);
});

test('commits to the renamed owner and declines enqueues using a retired owner name', async t => {
  const { open, make } = await fixture(t);
  const db = open();
  let finishRead;
  const jobs = make(db, { readPlaylist: () => new Promise(resolve => { finishRead = resolve; }) });
  const job = await jobs.enqueue(db, 'Before', 'qq:1');
  jobs.start(db);
  await until(() => finishRead);
  await db.batch([
    db.prepare('INSERT INTO retired_names (username, retired_at) VALUES (?, ?)').bind('Before', Date.now()),
    db.prepare('UPDATE playlist_import_jobs SET username = ? WHERE username = ?').bind('After', 'Before'),
  ]);
  assert.equal(await jobs.enqueue(db, 'Before', 'qq:2'), null);
  finishRead(playlist('qq:1'));
  const result = await until(async () => {
    const [current] = await jobs.list(db, 'After');
    return current.status === 'succeeded' && current;
  });
  assert.equal(result.id, job.id);
  assert.deepEqual(await jobs.list(db, 'Before'), []);
  assert.equal(await db.prepare('SELECT username FROM user_playlists WHERE id = ?').bind(result.playlistId).first('username'), 'After');
});

test('enforces the playlist count in the completion transaction and preserves an existing playlist ID on reimport', async t => {
  const { open, make } = await fixture(t);
  const db = open();
  await db.batch(Array.from({ length: MAX_SAVED_PLAYLISTS }, (_, index) =>
    db.prepare('INSERT INTO user_playlists (id, username, platform, source_id, name, data_json, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(`seed-${index}`, 'Alice', 'qq', String(index), 'Old playlist', '{}', 0)));
  const jobs = make(db);
  const update = await jobs.enqueue(db, 'Alice', 'qq:1');
  const overflow = await jobs.enqueue(db, 'Alice', 'qq:999');
  jobs.start(db);
  const history = await until(async () => {
    const current = await jobs.list(db, 'Alice');
    return current.every(job => ['succeeded', 'failed'].includes(job.status)) && current;
  });
  assert.equal(history.find(job => job.id === update.id).playlistId, 'seed-1');
  assert.match(history.find(job => job.id === overflow.id).error, /20/);
  assert.equal(history.find(job => job.id === overflow.id).imported, 0);
  assert.equal(await db.prepare('SELECT name FROM user_playlists WHERE id = ?').bind('seed-1').first('name'), 'qq:1');
  assert.equal(await db.prepare('SELECT COUNT(*) AS count FROM user_playlists').first('count'), MAX_SAVED_PLAYLISTS);
});

test('keeps an existing longer playlist after a partial read and accepts a later complete shorter playlist', async t => {
  const { open, make } = await fixture(t);
  const db = open();
  const previous = { ...playlist('qq:1'), name: 'Prior playlist', tracks: [{ id: 'qq:first' }, { id: 'qq:second' }] };
  await db.prepare('INSERT INTO user_playlists (id, username, platform, source_id, name, data_json, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind('saved', 'Alice', 'qq', '1', previous.name, JSON.stringify(previous), 0).run();
  let partial = true;
  const jobs = make(db, { readPlaylist: async input => ({ ...playlist(input), partial }) });
  const partialJob = await jobs.enqueue(db, 'Alice', 'qq:1');
  jobs.start(db);
  const failure = await until(async () => {
    const job = (await jobs.list(db, 'Alice')).find(job => job.id === partialJob.id);
    return job.status === 'failed' && job;
  });
  assert.match(failure.error, /保留之前保存的歌单/);
  assert.equal(failure.imported, 0);
  assert.equal(await db.prepare('SELECT data_json FROM user_playlists WHERE id = ?').bind('saved').first('data_json'), JSON.stringify(previous));

  partial = false;
  const completeJob = await jobs.enqueue(db, 'Alice', 'qq:1');
  const success = await until(async () => {
    const job = (await jobs.list(db, 'Alice')).find(job => job.id === completeJob.id);
    return job.status === 'succeeded' && job;
  });
  assert.equal(success.playlistId, 'saved');
  assert.equal(success.imported, 1);
  assert.equal(await db.prepare('SELECT name FROM user_playlists WHERE id = ?').bind('saved').first('name'), 'qq:1');
});

test('times out an unresponsive provider and continues to the next job', async t => {
  const { open, make } = await fixture(t);
  const db = open();
  const jobs = make(db, { timeoutMs: 30, readPlaylist: async input => input === 'qq:1' ? new Promise(() => {}) : playlist(input) });
  const hung = await jobs.enqueue(db, 'Alice', 'qq:1');
  const next = await jobs.enqueue(db, 'Alice', 'qq:2');
  jobs.start(db);
  const history = await until(async () => {
    const current = await jobs.list(db, 'Alice');
    return current.every(job => ['succeeded', 'failed'].includes(job.status)) && current;
  });
  assert.match(history.find(job => job.id === hung.id).error, /超时/);
  assert.equal(history.find(job => job.id === next.id).status, 'succeeded');
});

test('a queued import keeps the chosen refresh setting across restart and a legacy reimport', async t => {
  const { open, make } = await fixture(t);
  const db = open();
  const jobs = make(db);
  const queued = await jobs.enqueue(db, 'Alice', 'qq:18', true);
  assert.equal((await jobs.enqueue(db, 'Alice', 'qq:18')).id, queued.id);
  db.close();
  const reopened = open();
  const runner = make(reopened);
  runner.start(reopened);
  const completed = await until(async () => (await runner.list(reopened, 'Alice')).find(job => job.status === 'succeeded'));
  assert.equal(completed.id, queued.id);
  const saved = () => reopened.prepare('SELECT refresh_on_open FROM user_playlists WHERE id = ?').bind(completed.playlistId).first('refresh_on_open');
  assert.equal(await saved(), 1);
  const legacy = await runner.enqueue(reopened, 'Alice', 'qq:18');
  await until(async () => (await runner.list(reopened, 'Alice')).some(job => job.id === legacy.id && job.status === 'succeeded'));
  assert.equal(await saved(), 1);
  const disabled = await runner.enqueue(reopened, 'Alice', 'qq:18', false);
  await until(async () => (await runner.list(reopened, 'Alice')).some(job => job.id === disabled.id && job.status === 'succeeded'));
  assert.equal(await saved(), 0);
});
