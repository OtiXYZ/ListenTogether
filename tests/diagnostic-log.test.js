import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, stat, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDiagnosticLog } from '../server/diagnostic-log.js';

const date = '2026-11-09';
const now = () => Date.parse(`${date}T12:00:00Z`);
const filename = day => `playback-diagnostics-${day}.jsonl`;
async function temporary(t) {
  const directory = await mkdtemp(join(tmpdir(), 'tongpin-diagnostics-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('diagnostic log serializes concurrent JSONL writes with private permissions and drains close', async t => {
  const directory = await temporary(t);
  const sink = createDiagnosticLog({ directory, now });
  const writes = Array.from({ length: 20 }, (_, id) => sink.write({ id, value: '中文' }));
  await sink.close();
  await Promise.all(writes);
  const path = join(directory, filename(date));
  const lines = (await readFile(path, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(lines.map(entry => entry.id), Array.from({ length: 20 }, (_, id) => id));
  assert.equal(lines.every(entry => entry.receivedAt === now()), true);
  assert.equal((await stat(directory)).mode & 0o777, 0o700);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  await assert.rejects(sink.write({ id: 21 }), error => error.code === 'DIAGNOSTICS_CLOSED');
});

test('feedback cooldown survives restart across midnight and expires at the exact two-minute boundary', async t => {
  const directory = await temporary(t);
  let clock = Date.parse(`${date}T23:59:30.000Z`);
  const options = { directory, now: () => clock };
  let sink = createDiagnosticLog(options);
  const entry = { context: { surface: 'web' }, events: [] };
  assert.equal(await sink.writeFeedback('听众', entry), 0);
  await sink.close();
  clock += 119_999;
  sink = createDiagnosticLog(options);
  try {
    assert.equal(await sink.writeFeedback('听众', entry), 1);
    clock++;
    assert.equal(await sink.writeFeedback('听众', entry), 0);
    assert.equal(await sink.writeFeedback('听众', entry), 120);
  } finally { await sink.close(); }
  assert.equal((await readdir(directory)).length, 2);
});

test('an unsuccessful private write leaves the account eligible to submit feedback again', async t => {
  const directory = await temporary(t);
  const destination = join(directory, filename(date));
  const blocking = 'y'.repeat(190);
  const sink = createDiagnosticLog({ directory, now, maxFileBytes: 200 });
  try {
    await writeFile(destination, blocking);
    const entry = { context: { surface: 'web' }, events: [] };
    await assert.rejects(sink.writeFeedback('听众', entry), { code: 'DIAGNOSTICS_FILE_FULL' });
    await writeFile(destination, '');
    assert.equal(await sink.writeFeedback('听众', entry), 0);
    assert.equal(await sink.writeFeedback('听众', entry), 120);
    assert.equal((await readFile(destination, 'utf8')).trim().split('\n').length, 1);
  } finally { await sink.close(); }
});

test('startup removes abandoned compaction files while preserving unrelated temporary files', async t => {
  const directory = await temporary(t);
  const abandoned = `${filename('2026-11-06')}.00000000-0000-4000-8000-000000000001.tmp`;
  const recent = `${filename(date)}.00000000-0000-4000-8000-000000000002.tmp`;
  const contents = JSON.stringify({ receivedAt: now() - 73 * 60 * 60 * 1000, user: 'old' });
  await writeFile(join(directory, abandoned), contents);
  await writeFile(join(directory, recent), contents);
  await writeFile(join(directory, 'other.tmp'), 'keep');
  const sink = createDiagnosticLog({ directory, now });
  await sink.close();
  assert.deepEqual(await readdir(directory), ['other.tmp']);
});

test('diagnostic log enforces exact byte capacity and bounded pending writes', async t => {
  const directory = await temporary(t);
  const entry = { value: '中文' };
  const bytes = Buffer.byteLength(`${JSON.stringify({ ...entry, receivedAt: now() })}\n`);
  const sink = createDiagnosticLog({ directory, now, maxFileBytes: bytes * 2, maxPending: 1 });
  const first = sink.write(entry);
  await assert.rejects(sink.write(entry), error => error.code === 'DIAGNOSTICS_BUSY');
  await first;
  await sink.write(entry);
  await assert.rejects(sink.write(entry), error => error.code === 'DIAGNOSTICS_FILE_FULL');
  assert.equal((await stat(join(directory, filename(date)))).size, bytes * 2);
  await sink.close();
});

test('diagnostic log removes records at the rolling 48h cutoff and only deletes owned files', async t => {
  const directory = await temporary(t);
  for (let day = 1; day <= 10; day++) {
    const dayName = `2026-11-${String(day).padStart(2, '0')}`;
    await writeFile(join(directory, filename(dayName)), `${JSON.stringify({ receivedAt: Date.parse(`${dayName}T12:00:00.001Z`) })}\n`);
  }
  const boundary = join(directory, filename('2026-11-07'));
  const cutoff = now() - 48 * 60 * 60 * 1000;
  await writeFile(boundary, [
    { id: 'expired', receivedAt: cutoff - 1 },
    { id: 'at-cutoff', receivedAt: cutoff },
    { id: 'keep', receivedAt: cutoff + 1, events: [{ time: 0 }] },
    { id: 'unverifiable', events: [{ time: now() }] },
  ].map(entry => JSON.stringify(entry)).join('\n') + '\n');
  for (const name of ['notes.jsonl', 'playback-diagnostics-2026-02-30.jsonl', 'playback-diagnostics-2026-11-01.jsonl.backup']) {
    await writeFile(join(directory, name), 'keep');
  }
  const sink = createDiagnosticLog({ directory, now });
  await sink.close();
  const files = await readdir(directory);
  assert.deepEqual(files.filter(name => /^playback-diagnostics-2026-11-\d\d\.jsonl$/.test(name)).sort(),
    ['2026-11-07', '2026-11-08', '2026-11-09'].map(filename));
  assert.deepEqual((await readFile(boundary, 'utf8')).trim().split('\n').map(JSON.parse).map(entry => entry.id), ['keep']);
  assert.equal((await stat(boundary)).mode & 0o777, 0o600);
  assert.equal(files.some(name => name.endsWith('.tmp')), false);
  assert.equal(files.includes('notes.jsonl'), true);
  assert.equal(files.includes('playback-diagnostics-2026-02-30.jsonl'), true);
  assert.equal(files.includes('playback-diagnostics-2026-11-01.jsonl.backup'), true);
});

test('diagnostic log compacts the 48h boundary on hourly write cleanup and idle timer', async t => {
  const directory = await temporary(t);
  let clock = now();
  const sink = createDiagnosticLog({ directory, now: () => clock, cleanupIntervalMs: 10 });
  await sink.write({ id: 'noon', receivedAt: 0, events: [{ time: 0 }] });
  clock = Date.parse('2026-11-09T13:00:00Z');
  await sink.write({ id: 'one-pm', receivedAt: Number.MAX_SAFE_INTEGER });
  clock = Date.parse('2026-11-11T12:00:00Z');
  await sink.write({ id: 'today' });
  const oldPath = join(directory, filename('2026-11-09'));
  const retained = (await readFile(oldPath, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(retained.map(entry => entry.id), ['one-pm']);
  assert.equal(retained[0].receivedAt, Date.parse('2026-11-09T13:00:00Z'));
  clock = Date.parse('2026-11-11T13:00:00Z');
  for (let tries = 0; tries < 100 && (await readdir(directory)).includes(filename('2026-11-09')); tries++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.deepEqual(await readdir(directory), [filename('2026-11-11')]);
  clock = Date.parse('2026-11-14T00:00:00Z');
  await sink.write({ id: 'later' });
  assert.deepEqual(await readdir(directory), [filename('2026-11-14')]);
  await sink.close();
});

test('diagnostic log avoids repeatedly compacting boundary files on 15-minute uploads', async t => {
  const directory = await temporary(t);
  let clock = now();
  const boundary = join(directory, filename('2026-11-07'));
  const cutoff = clock - 48 * 60 * 60 * 1000;
  await writeFile(boundary, [
    { id: 'short', receivedAt: cutoff + 10 * 60_000 },
    { id: 'long', receivedAt: cutoff + 90 * 60_000 },
  ].map(entry => JSON.stringify(entry)).join('\n') + '\n');
  const sink = createDiagnosticLog({ directory, now: () => clock });
  await sink.write({ id: 'startup' });
  clock += 15 * 60_000;
  await sink.write({ id: 'quarter-hour' });
  assert.deepEqual((await readFile(boundary, 'utf8')).trim().split('\n').map(JSON.parse).map(entry => entry.id), ['short', 'long']);
  clock += 45 * 60_000;
  await sink.write({ id: 'hour' });
  assert.deepEqual((await readFile(boundary, 'utf8')).trim().split('\n').map(JSON.parse).map(entry => entry.id), ['long']);
  await sink.close();
});

test('diagnostic log rejects symlink destinations and recovers after a filesystem failure', async t => {
  const directory = await temporary(t);
  const outside = join(directory, 'other.log');
  await writeFile(outside, 'keep');
  const destination = join(directory, filename(date));
  await symlink(outside, destination);
  const sink = createDiagnosticLog({ directory, now });
  await assert.rejects(sink.write({ id: 1 }));
  assert.equal(await readFile(outside, 'utf8'), 'keep');
  await rm(destination);
  await sink.write({ id: 2 });
  assert.deepEqual(JSON.parse(await readFile(destination, 'utf8')), { id: 2, receivedAt: now() });
  await sink.close();
});
