#!/usr/bin/env node
// Isolated paused-room benchmark. Creates its own temporary database, sessions,
// and local SSE clients; never opens production data or requests music sources.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const options = { seconds: 20, clients: 12 };
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  if (!['--baseline', '--seconds', '--clients', '--out'].includes(args[i]) || !args[i + 1]) throw new Error('Usage: benchmark-local-io.mjs [--baseline runtime-directory] [--seconds 20] [--clients 12] [--out report.json]');
  options[args[i].slice(2)] = args[++i];
}
const seconds = Number(options.seconds), clients = Number(options.clients);
assert.ok(Number.isInteger(seconds) && seconds >= 1 && seconds <= 300);
assert.ok(Number.isInteger(clients) && clients >= 1 && clients <= 30);
const identities = Array.from({ length: clients }, (_, i) => `听众${String(i + 1).padStart(2, '0')}`);
const cases = [...(options.baseline ? [{ name: 'before', directory: resolve(options.baseline) }] : []), { name: 'after', directory: root }];

async function measure({ name, directory }) {
  const { createLocalServer } = await import(pathToFileURL(join(directory, 'server/local-server.js')));
  const { createHandler } = await import(pathToFileURL(join(directory, 'server/api.js')));
  const temporary = await mkdtemp(join(tmpdir(), 'tongpin-io-benchmark-'));
  const publicRoot = join(temporary, 'public');
  await mkdir(publicRoot);
  await writeFile(join(publicRoot, 'local.html'), '<!doctype html><title>I/O fixture</title>');
  const dbPath = join(temporary, 'state.sqlite');
  const app = createLocalServer({ dbPath, publicRoot, handler: createHandler(), env: { ALLOWED_USERNAMES: identities.join(',') }, eventInterval: 1000 });
  const streams = [], heartbeatRequests = [], errors = [];
  let heartbeat;
  try {
    const address = await app.listen(0, '127.0.0.1');
    const origin = `http://127.0.0.1:${address.port}`;
    const cookies = await Promise.all(identities.map(async username => {
      const response = await fetch(`${origin}/api/login`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ username }) });
      assert.equal(response.status, 200);
      await response.arrayBuffer();
      return response.headers.get('set-cookie').split(';')[0];
    }));
    for (const cookie of cookies) {
      const bootstrap = await fetch(`${origin}/api/bootstrap`, { headers: { cookie } });
      assert.equal(bootstrap.status, 200);
      assert.equal((await bootstrap.json()).room.members.length, clients);
      const controller = new AbortController();
      const response = await fetch(`${origin}/api/room/events`, { headers: { cookie }, signal: controller.signal });
      assert.equal(response.status, 200);
      const reader = response.body.getReader();
      const pump = (async () => {
        try { while (!(await reader.read()).done) { /* Drain SSE. */ } }
        catch (error) { if (!controller.signal.aborted) errors.push(error.name); }
      })();
      streams.push({ controller, pump });
    }
    // Let connection-triggered refresh passes drain before comparing idle work.
    await new Promise(resolveWarmup => setTimeout(resolveWarmup, 1200));
    // Checkpoint only the disposable fixture, outside the measured interval.
    await app.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    const count = () => app.db.prepare('SELECT total_changes() AS count').first('count');
    const walSize = async () => (await stat(`${dbPath}-wal`).catch(error => { if (error.code === 'ENOENT') return { size: 0 }; throw error; })).size;
    const before = { changes: await count(), walBytes: await walSize(), cpu: process.cpuUsage(), start: performance.now() };
    heartbeat = setInterval(() => {
      for (const cookie of cookies) heartbeatRequests.push((async () => {
        const response = await fetch(`${origin}/api/room`, { headers: { cookie } });
        assert.equal(response.status, 200);
        const data = await response.json();
        assert.equal(data.room.members.length, clients);
      })());
    }, 15_000);
    await new Promise(resolveWait => setTimeout(resolveWait, seconds * 1000));
    clearInterval(heartbeat);
    await Promise.all(heartbeatRequests);
    const elapsed = (performance.now() - before.start) / 1000;
    const rowChanges = await count() - before.changes;
    const cpu = process.cpuUsage(before.cpu);
    assert.deepEqual(errors, []);
    const result = {
      name, clients, sseIntervalMs: 1000, clientHeartbeatMs: 15_000, durationSeconds: Number(elapsed.toFixed(3)),
      durableRowChanges: rowChanges, durableRowChangesPerSecond: Number((rowChanges / elapsed).toFixed(3)),
      walGrowthBytes: await walSize() - before.walBytes,
      sqliteSynchronous: await app.db.prepare('PRAGMA synchronous').first('synchronous'),
      journalMode: await app.db.prepare('PRAGMA journal_mode').first('journal_mode'),
      processCpuMs: Number(((cpu.user + cpu.system) / 1000).toFixed(3)), processRssBytes: process.memoryUsage().rss,
      sourceHashes: Object.fromEntries(await Promise.all(['server/api.js', 'server/local-db.js', 'server/local-server.js'].map(async path => [path, createHash('sha256').update(await readFile(join(directory, path))).digest('hex')]))),
    };
    console.log(JSON.stringify(result));
    return result;
  } finally {
    clearInterval(heartbeat);
    for (const stream of streams) stream.controller.abort();
    await Promise.allSettled(streams.map(stream => stream.pump));
    await app.close();
    await rm(temporary, { recursive: true, force: true });
  }
}

const measurements = [];
// Sequential runs prevent the two cases from competing for the same disk.
for (const item of cases) measurements.push(await measure(item));
const report = {
  measuredAt: new Date().toISOString(), node: process.version, platform: process.platform,
  workload: 'Paused room with independent authenticated SSE listeners and 15-second HTTP heartbeats. No song changes during the measured interval.',
  scope: 'Application SQLite row changes and WAL file growth on disposable local databases. Not fsync counts, physical-device write bytes, production load, or host-wide I/O pressure.',
  measurements,
};
if (options.out) await writeFile(resolve(options.out), `${JSON.stringify(report, null, 2)}\n`);
