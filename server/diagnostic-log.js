import { constants } from 'node:fs';
import { mkdir, chmod, readdir, unlink, open, rename } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { PLAYBACK_FEEDBACK_INTERVAL } from './client-diagnostics.js';

const DAY = 24 * 60 * 60 * 1000;
const RETENTION = 2 * DAY;
const FILE_PATTERN = /^playback-diagnostics-(\d{4}-\d{2}-\d{2})\.jsonl$/;
const TEMP_PATTERN = /^playback-diagnostics-(\d{4}-\d{2}-\d{2})\.jsonl\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/i;
const date = time => new Date(time).toISOString().slice(0, 10);
const failure = code => Object.assign(new Error(code), { code });
const FEEDBACK_KIND = 'playback-feedback';

/** One local process owns this bounded, serialized JSONL sink. */
export function createDiagnosticLog({
  directory, now = Date.now, maxFileBytes = 10 * 1024 * 1024,
  maxPending = 128, cleanupIntervalMs = 60 * 60 * 1000,
} = {}) {
  if (typeof directory !== 'string' || !directory) throw new TypeError('A diagnostics directory is required');
  if (!Number.isSafeInteger(maxFileBytes) || maxFileBytes < 1
    || !Number.isSafeInteger(maxPending) || maxPending < 1
    || !Number.isSafeInteger(cleanupIntervalMs) || cleanupIntervalMs < 1) throw new TypeError('Invalid diagnostics limits');
  let tail = Promise.resolve();
  let pending = 0;
  let closed = false;
  let lastFullCleanup = -Infinity;
  let lastFeedbackByUser;

  const logPath = time => join(directory, `playback-diagnostics-${date(time)}.jsonl`);

  async function loadFeedbackTimes(time) {
    const cutoff = time - PLAYBACK_FEEDBACK_INTERVAL;
    const days = new Set([logPath(cutoff), logPath(time)]);
    const feedback = new Map();
    for (const filename of days) {
      let file;
      try { file = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW); }
      catch (error) { if (error.code === 'ENOENT') continue; throw error; }
      try {
        const info = await file.stat();
        if (!info.isFile() || info.size > maxFileBytes) throw failure('DIAGNOSTICS_INVALID_FILE');
        for (const line of (await file.readFile('utf8')).trimEnd().split('\n')) {
          let entry;
          try { entry = JSON.parse(line); } catch { continue; }
          if (entry?.kind !== FEEDBACK_KIND || typeof entry.user !== 'string'
            || !Number.isFinite(entry.receivedAt) || entry.receivedAt <= cutoff || entry.receivedAt > time) continue;
          feedback.set(entry.user, Math.max(entry.receivedAt, feedback.get(entry.user) ?? -Infinity));
        }
      } finally { await file.close(); }
    }
    return feedback;
  }

  function encode(entry, receivedAt) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw failure('DIAGNOSTICS_INVALID_ENTRY');
    const line = Buffer.from(`${JSON.stringify({ ...entry, receivedAt })}\n`);
    if (line.length > 65_536) throw failure('DIAGNOSTICS_ENTRY_TOO_LARGE');
    return line;
  }

  async function append(line, receivedAt, durable = false) {
    const file = await open(logPath(receivedAt), constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
    try {
      await file.chmod(0o600);
      const { size } = await file.stat();
      if (size + line.length > maxFileBytes) throw failure('DIAGNOSTICS_FILE_FULL');
      try {
        await file.writeFile(line);
        if (durable) await file.sync();
      } catch (error) {
        await file.truncate(size);
        throw error;
      }
    } finally { await file.close(); }
  }

  async function compact(filename, cutoff, time) {
    const source = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW);
    let original;
    try {
      const info = await source.stat();
      if (!info.isFile() || info.size > maxFileBytes) throw failure('DIAGNOSTICS_FILE_FULL');
      await source.chmod(0o600);
      original = await source.readFile('utf8');
    } finally { await source.close(); }
    const retained = [];
    for (const line of original.split('\n')) {
      if (!line) continue;
      try {
        const entry = JSON.parse(line);
        if (Number.isFinite(entry?.receivedAt) && entry.receivedAt > cutoff && entry.receivedAt <= time) retained.push(line);
      } catch { /* Invalid records have no trustworthy retention timestamp. */ }
    }
    if (!retained.length) { await unlink(filename); return; }
    const replacement = `${retained.join('\n')}\n`;
    if (replacement === original) return;
    const temporary = `${filename}.${randomUUID()}.tmp`;
    const target = await open(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
    try {
      try { await target.chmod(0o600); await target.writeFile(replacement); await target.sync(); }
      finally { await target.close(); }
      await rename(temporary, filename);
    } finally {
      await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
    }
  }

  async function cleanup(time) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await chmod(directory, 0o700);
    const today = date(time);
    const cutoff = time - RETENTION;
    const boundary = date(cutoff);
    const full = time < lastFullCleanup || time - lastFullCleanup >= cleanupIntervalMs;
    for (const file of await readdir(directory, { withFileTypes: true })) {
      if (!file.isFile()) continue;
      const temporary = TEMP_PATTERN.exec(file.name);
      const match = FILE_PATTERN.exec(file.name) || temporary;
      if (!match) continue;
      const day = match[1];
      const parsed = Date.parse(`${day}T00:00:00.000Z`);
      if (!Number.isFinite(parsed) || date(parsed) !== day) continue;
      const filename = join(directory, file.name);
      if (temporary || parsed + DAY <= cutoff || day > today) await unlink(filename);
      else if (full && day === boundary) await compact(filename, cutoff, time);
    }
    if (full) lastFullCleanup = time;
  }

  function enqueue(work) {
    if (closed) return Promise.reject(failure('DIAGNOSTICS_CLOSED'));
    if (pending >= maxPending) return Promise.reject(failure('DIAGNOSTICS_BUSY'));
    pending++;
    const result = tail.then(work).finally(() => { pending--; });
    tail = result.catch(() => {});
    return result;
  }

  // Startup and timer cleanup use the same queue as writes.
  tail = cleanup(now()).catch(() => {});
  const timer = setInterval(() => { enqueue(() => cleanup(now())).catch(() => {}); }, cleanupIntervalMs);
  timer.unref?.();

  return {
    write(entry) {
      let line;
      const receivedAt = now();
      try { line = encode(entry, receivedAt); }
      catch (error) { return Promise.reject(error.code ? error : failure('DIAGNOSTICS_INVALID_ENTRY')); }
      return enqueue(async () => {
        await cleanup(now());
        await append(line, receivedAt);
      });
    },
    writeFeedback(user, entry) {
      return enqueue(async () => {
        const time = now();
        const cutoff = time - PLAYBACK_FEEDBACK_INTERVAL;
        lastFeedbackByUser ??= await loadFeedbackTimes(time);
        for (const [name, receivedAt] of lastFeedbackByUser) {
          if (receivedAt <= cutoff) lastFeedbackByUser.delete(name);
        }
        const last = lastFeedbackByUser.get(user);
        if (last !== undefined) return Math.ceil((last - cutoff) / 1000);
        const line = encode({ ...entry, kind: FEEDBACK_KIND, user }, time);
        await cleanup(time);
        await append(line, time, true);
        lastFeedbackByUser.set(user, time);
        return 0;
      });
    },
    async close() {
      closed = true;
      clearInterval(timer);
      await tail;
    },
  };
}
