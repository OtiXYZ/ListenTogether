const MINUTE = 60_000;
const DAY = 86_400_000;
const RETENTION = 30 * DAY;
const MAX_IMPORT_SECONDS = 10 * 365 * 86_400;

function merge(intervals) {
  const result = [];
  for (const [start, end] of intervals.sort((a, b) => a[0] - b[0])) {
    const last = result.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else result.push([start, end]);
  }
  return result;
}

export function normalizeListeningReport(input, now) {
  if (!input || typeof input !== 'object' || Array.isArray(input)
      || !Array.isArray(input.intervals) || input.intervals.length > 64
      || !Number.isFinite(input.legacySeconds ?? 0) || (input.legacySeconds ?? 0) < 0
      || (input.legacySeconds ?? 0) > MAX_IMPORT_SECONDS) return null;
  const cutoff = Math.floor((now - RETENTION) / DAY) * DAY;
  const intervals = [];
  let duration = 0;
  for (const row of input.intervals) {
    if (!Array.isArray(row) || row.length !== 2 || !row.every(Number.isSafeInteger)
        || row[0] < 0 || row[1] <= row[0] || row[1] > now + 5000 || row[1] - row[0] > 300_000) return null;
    duration += row[1] - row[0];
    if (duration > 300_000) return null;
    const start = Math.max(cutoff, row[0]), end = Math.min(now, row[1]);
    if (end > start) intervals.push([start, end]);
  }
  return { legacyMs: Math.round((input.legacySeconds || 0) * 1000), intervals: merge(intervals), cutoff };
}

export async function readAccountListening(db, username) {
  const row = await db.prepare(`SELECT
    COALESCE((SELECT legacy_ms + archived_ms FROM account_listening_stats WHERE username = ?), 0)
    + COALESCE((SELECT SUM(listened_ms) FROM account_listening_minutes WHERE username = ?), 0) AS total_ms`)
    .bind(username, username).first();
  return { username, totalSeconds: Number(row?.total_ms || 0) / 1000 };
}

/** Coverage is merged per wall-clock minute, so retries and simultaneous devices count once. */
export async function recordAccountListening(db, username, report) {
  let stats = await db.prepare('SELECT legacy_ms, retained_from FROM account_listening_stats WHERE username = ?').bind(username).first();
  if (!stats || report.legacyMs > stats.legacy_ms) {
    // Old versions retained only device totals. A maximum preserves the best known
    // baseline without multiplying an old total on every device or retry.
    await db.prepare(`INSERT INTO account_listening_stats (username, legacy_ms) VALUES (?, ?)
      ON CONFLICT(username) DO UPDATE SET legacy_ms = MAX(legacy_ms, excluded.legacy_ms)
      WHERE legacy_ms < excluded.legacy_ms`).bind(username, report.legacyMs).run();
  }
  if (!stats || stats.retained_from < report.cutoff) {
    await db.batch([
      db.prepare(`UPDATE account_listening_stats SET archived_ms = archived_ms +
        COALESCE((SELECT SUM(listened_ms) FROM account_listening_minutes WHERE username = ? AND minute < ?), 0),
        retained_from = MAX(retained_from, ?) WHERE username = ?`)
        .bind(username, report.cutoff, report.cutoff, username),
      db.prepare('DELETE FROM account_listening_minutes WHERE username = ? AND minute < ?').bind(username, report.cutoff),
    ]);
  }
  const buckets = new Map();
  for (const [start, end] of report.intervals) {
    for (let minute = Math.floor(start / MINUTE) * MINUTE; minute < end; minute += MINUTE) {
      const part = [Math.max(start, minute) - minute, Math.min(end, minute + MINUTE) - minute];
      if (!buckets.has(minute)) buckets.set(minute, []);
      buckets.get(minute).push(part);
    }
  }
  let pending = [...buckets];
  for (let attempt = 0; pending.length && attempt < 32; attempt++) {
    const plans = await Promise.all(pending.map(async ([minute, intervals]) => {
      const old = await db.prepare('SELECT intervals_json FROM account_listening_minutes WHERE username = ? AND minute = ?')
        .bind(username, minute).first();
      const combined = merge([...JSON.parse(old?.intervals_json || '[]'), ...intervals]);
      const json = JSON.stringify(combined);
      if (json === old?.intervals_json) return null;
      const milliseconds = combined.reduce((sum, [start, end]) => sum + end - start, 0);
      const statement = old
        ? db.prepare(`UPDATE account_listening_minutes SET intervals_json = ?, listened_ms = ?
            WHERE username = ? AND minute = ? AND intervals_json = ?`)
          .bind(json, milliseconds, username, minute, old.intervals_json)
        : db.prepare(`INSERT OR IGNORE INTO account_listening_minutes
            (username, minute, intervals_json, listened_ms) VALUES (?, ?, ?, ?)`)
          .bind(username, minute, json, milliseconds);
      return { minute, intervals, statement };
    }));
    const writes = plans.filter(Boolean);
    if (!writes.length) { pending = []; break; }
    // One durable commit per report, including a sparse offline backlog.
    const results = await db.batch(writes.map(plan => plan.statement));
    pending = writes.filter((_, index) => !results[index]?.meta?.changes).map(({ minute, intervals }) => [minute, intervals]);
  }
  if (pending.length) throw new Error('Listening coverage was concurrently updated; retry the same intervals');
  return readAccountListening(db, username);
}

export function renameAccountListening(db, previous, next) {
  return ['account_listening_stats', 'account_listening_minutes']
    .map(table => db.prepare(`UPDATE ${table} SET username = ? WHERE username = ?`).bind(next, previous));
}

export async function pruneAccountListening(db, now) {
  const cutoff = Math.floor((now - RETENTION) / DAY) * DAY;
  if (!await db.prepare('SELECT username FROM account_listening_minutes WHERE minute < ? LIMIT 1').bind(cutoff).first()) return;
  await db.batch([
    db.prepare(`UPDATE account_listening_stats SET archived_ms = archived_ms +
      COALESCE((SELECT SUM(listened_ms) FROM account_listening_minutes WHERE username = account_listening_stats.username AND minute < ?), 0),
      retained_from = MAX(retained_from, ?)
      WHERE username IN (SELECT username FROM account_listening_minutes WHERE minute < ?)`)
      .bind(cutoff, cutoff, cutoff),
    db.prepare('DELETE FROM account_listening_minutes WHERE minute < ?').bind(cutoff),
  ]);
}
