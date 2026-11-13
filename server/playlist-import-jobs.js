const MAX_OWNER_PENDING = 3;
const MAX_PENDING = 32;
const KEEP_OWNER_RESULTS = 10;
const DEFAULT_LEASE_MS = 30_000;
const DEFAULT_TIMEOUT_MS = 180_000;
const DB_RETRY_MS = 5_000;
export const MAX_SAVED_PLAYLISTS = 20;

const LEASE = "id = ? AND status = 'running' AND lease_token = ?";
const PENDING = "status IN ('queued', 'running')";
const FINISHED = "status IN ('succeeded', 'failed')";
const FINISH = "input = '', lease_token = NULL, lease_until = NULL, updated_at = ?";
const changed = result => Number(result.meta?.changes ?? result.changes ?? 0) > 0;

function publicJob(row) {
  return {
    id: row.id, status: row.status, playlistId: row.playlist_id, name: row.playlist_name,
    imported: row.imported_count, total: row.total, partial: Boolean(row.partial), error: row.error,
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

function trimResults(db, jobId) {
  const owner = 'username = (SELECT username FROM playlist_import_jobs WHERE id = ?)';
  return db.prepare(`DELETE FROM playlist_import_jobs WHERE ${owner} AND ${FINISHED} AND id NOT IN (
    SELECT id FROM playlist_import_jobs WHERE ${owner} AND ${FINISHED}
    ORDER BY updated_at DESC, rowid DESC LIMIT ?
  )`).bind(jobId, jobId, KEEP_OWNER_RESULTS);
}

function saveResult(db, job, playlist, time) {
  // Read the owner at commit time so a rename during the platform fetch moves
  // the in-flight job as well. A lease from an older process cannot save over it.
  const sameSource = 'username = playlist_import_jobs.username AND platform = ?1 AND source_id = ?2';
  const findPlaylist = `(SELECT id FROM user_playlists WHERE ${sameSource})`;
  const preserveLonger = (partial, count) => `(${partial} = 1 AND EXISTS (
    SELECT 1 FROM user_playlists WHERE ${sameSource}
      AND CASE WHEN json_valid(data_json) THEN json_array_length(data_json, '$.tracks') END > ${count}
  ))`;
  const save = db.prepare(`INSERT INTO user_playlists (id, username, platform, source_id, name, data_json, updated_at, refresh_on_open)
    SELECT ?3, username, ?1, ?2, ?4, ?5, ?6, COALESCE(refresh_on_open, 0) FROM playlist_import_jobs
    WHERE id = ?7 AND status = 'running' AND lease_token = ?8 AND lease_until > ?6
      AND (${findPlaylist} IS NOT NULL OR
        (SELECT COUNT(*) FROM user_playlists WHERE username = playlist_import_jobs.username) < ?9)
      AND NOT ${preserveLonger('?10', '?11')}
    ON CONFLICT(username, platform, source_id) DO UPDATE SET
      name = excluded.name, data_json = excluded.data_json,
      updated_at = MAX(user_playlists.updated_at + 1, excluded.updated_at),
      refresh_on_open = COALESCE((SELECT refresh_on_open FROM playlist_import_jobs WHERE id = ?7), user_playlists.refresh_on_open)
  `).bind(playlist.platform, playlist.sourceId, crypto.randomUUID(), playlist.name,
    JSON.stringify({ ...playlist, updatedAt: time }), time, job.id, job.lease_token,
    MAX_SAVED_PLAYLISTS, Number(playlist.partial), playlist.tracks.length);
  const kept = preserveLonger('?6', '?4');
  const failed = `(${kept} OR ${findPlaylist} IS NULL)`;
  const finish = db.prepare(`UPDATE playlist_import_jobs SET
    playlist_id = CASE WHEN ${failed} THEN NULL ELSE ${findPlaylist} END,
    status = CASE WHEN ${failed} THEN 'failed' ELSE 'succeeded' END,
    error = CASE
      WHEN ${kept} THEN '这次读到的歌曲较少，已保留之前保存的歌单。'
      WHEN ${findPlaylist} IS NULL THEN '每位用户最多保存 20 个歌单。'
    END,
    playlist_name = ?3, imported_count = CASE WHEN ${failed} THEN 0 ELSE ?4 END,
    total = ?5, partial = CASE WHEN ${failed} THEN 0 ELSE ?6 END, ${FINISH}
    WHERE ${LEASE} AND lease_until > ?
  `).bind(playlist.platform, playlist.sourceId, playlist.name, playlist.tracks.length, playlist.total,
    Number(playlist.partial), time, job.id, job.lease_token, time);
  return db.batch([save, finish, trimResults(db, job.id)]);
}

function failJob(db, job, error, time) {
  const finish = db.prepare(`UPDATE playlist_import_jobs SET status = 'failed', error = ?, ${FINISH}
    WHERE ${LEASE} AND lease_until > ?`).bind(error, time, job.id, job.lease_token, time);
  return db.batch([finish, trimResults(db, job.id)]);
}

function publicError(error) {
  if (error?.name === 'ProviderError' && error.publicMessage) return error.publicMessage;
  if (error?.name === 'ApiError' && error.message) return error.message;
  return '暂时无法导入歌单，请稍后重试。';
}

export function createPlaylistImportJobs({
  readPlaylist, now = Date.now, leaseMs = DEFAULT_LEASE_MS, timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const workers = new WeakMap();

  function claim(db) {
    const time = now();
    // The single UPDATE is also the global concurrency gate if two process
    // instances briefly share the database during a restart.
    return db.prepare(`UPDATE playlist_import_jobs SET
      status = 'running', lease_token = ?, lease_until = ?, updated_at = ?
      WHERE id = (
        SELECT id FROM playlist_import_jobs WHERE status = 'queued' OR (status = 'running' AND lease_until <= ?)
        ORDER BY created_at, rowid LIMIT 1
      ) AND NOT EXISTS (SELECT 1 FROM playlist_import_jobs WHERE status = 'running' AND lease_until > ?)
      RETURNING id, input, lease_token
    `).bind(crypto.randomUUID(), time + leaseMs, time, time, time).first();
  }

  function release(db, job) {
    return db.prepare(`UPDATE playlist_import_jobs
      SET status = 'queued', lease_token = NULL, lease_until = NULL, updated_at = ? WHERE ${LEASE}
    `).bind(now(), job.id, job.lease_token).run();
  }

  async function run(db, job, shutdown) {
    if (shutdown.aborted) { await release(db, job); return; }
    const controller = new AbortController();
    const stop = () => controller.abort('shutdown');
    const timeout = setTimeout(() => controller.abort('timeout'), timeoutMs);
    shutdown.addEventListener('abort', stop, { once: true });
    let heartbeat;
    let renewal;
    const renew = () => {
      const time = now();
      renewal = db.prepare(`UPDATE playlist_import_jobs SET lease_until = ?
        WHERE ${LEASE} AND lease_until > ?`).bind(time + leaseMs, job.id, job.lease_token, time).run()
        .then(result => {
          if (!changed(result)) controller.abort('lease');
          else if (!controller.signal.aborted) scheduleHeartbeat();
        }, () => controller.abort('lease'));
    };
    const scheduleHeartbeat = () => { heartbeat = setTimeout(renew, Math.max(1, Math.floor(leaseMs / 3))); };
    scheduleHeartbeat();
    let playlist;
    let error;
    try {
      const cancelled = new Promise((_, reject) => {
        controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true });
      });
      playlist = await Promise.race([
        Promise.resolve().then(() => readPlaylist(job.input, { signal: controller.signal })),
        cancelled,
      ]);
    } catch (failure) { error = publicError(failure); }
    finally {
      clearTimeout(heartbeat);
      clearTimeout(timeout);
      await renewal;
      clearTimeout(heartbeat);
      shutdown.removeEventListener('abort', stop);
    }
    if (shutdown.aborted || controller.signal.reason === 'lease') { await release(db, job); return; }
    if (controller.signal.reason === 'timeout') error = '导入歌单超时，请稍后重试。';
    const time = now();
    if (error) await failJob(db, job, error, time);
    else await saveResult(db, job, playlist, time);
  }

  async function drain(db, shutdown) {
    while (!shutdown.aborted) {
      const job = await claim(db);
      if (job) await run(db, job, shutdown);
      else {
        const lease = await db.prepare("SELECT MIN(lease_until) AS expiry FROM playlist_import_jobs WHERE status = 'running'").first('expiry');
        return lease === null ? null : Math.max(1, lease - now());
      }
    }
    return null;
  }

  function wake(db, worker, delay = 0) {
    if (!worker || worker.shutdown.signal.aborted) return;
    if (worker.task) { worker.wake = true; return; }
    clearTimeout(worker.timer);
    if (delay > 0) {
      worker.timer = setTimeout(() => wake(db, worker), delay);
      worker.timer.unref?.();
      return;
    }
    worker.wake = false;
    worker.task = drain(db, worker.shutdown.signal).catch(() => DB_RETRY_MS).then(next => {
      worker.task = null;
      if (worker.wake) wake(db, worker);
      else if (next !== null) wake(db, worker, next);
    });
  }

  return {
    async enqueue(db, username, input, refreshOnOpen = null) {
      const time = now();
      const row = await db.prepare(`INSERT INTO playlist_import_jobs (id, username, input, status, created_at, updated_at, refresh_on_open)
        SELECT ?1, ?2, ?3, 'queued', ?4, ?4, ?7
        WHERE NOT EXISTS (SELECT 1 FROM retired_names WHERE username = ?2)
          AND (EXISTS (SELECT 1 FROM playlist_import_jobs WHERE username = ?2 AND input = ?3 AND ${PENDING})
            OR ((SELECT COUNT(*) FROM playlist_import_jobs WHERE username = ?2 AND ${PENDING}) < ?5
              AND (SELECT COUNT(*) FROM playlist_import_jobs WHERE ${PENDING}) < ?6))
        ON CONFLICT(username, input) WHERE ${PENDING} DO UPDATE SET
          refresh_on_open = COALESCE(excluded.refresh_on_open, playlist_import_jobs.refresh_on_open)
        RETURNING *
      `).bind(crypto.randomUUID(), username, input, time, MAX_OWNER_PENDING, MAX_PENDING,
        refreshOnOpen === null ? null : Number(refreshOnOpen)).first();
      if (row) wake(db, workers.get(db));
      return row ? publicJob(row) : null;
    },

    async list(db, username) {
      const rows = await db.prepare(`SELECT * FROM playlist_import_jobs WHERE username = ?
        ORDER BY ${PENDING} DESC, created_at DESC, rowid DESC`).bind(username).all();
      return rows.results.map(publicJob);
    },

    start(db) {
      if (workers.has(db)) return;
      const worker = { shutdown: new AbortController(), task: null, timer: null, wake: false };
      workers.set(db, worker);
      wake(db, worker);
    },

    async stop(db) {
      const worker = workers.get(db);
      if (!worker) return;
      clearTimeout(worker.timer);
      worker.shutdown.abort();
      await worker.task;
      if (workers.get(db) === worker) workers.delete(db);
    },
  };
}
