const HOUR = 3600000;
const DAY = 24 * HOUR;
const ZONE = 8 * HOUR;
const text = value => typeof value === 'string' && value.trim() && value.length <= 160
  && !/[\u0000-\u001f]|:\/\//u.test(value);
const same = (a, b) => a.track === b.track && a.source === b.source
  && a.quality === b.quality && a.mode === b.mode;

export function reportPeriod(period, now) {
  if (!/^20\d\d(?:-(?:0[1-9]|1[0-2]))?$/.test(period || '')) return null;
  const [year, month] = period.split('-').map(Number);
  const from = Date.UTC(year, (month || 1) - 1) - ZONE;
  const to = Date.UTC(year, month || 12) - ZONE;
  return from <= now ? { from, to } : null;
}

export async function preferences(db, username, now) {
  const read = () => db.prepare('SELECT revision, enabled_at FROM listening_reports_preferences WHERE username=?')
    .bind(username).first();
  let row = await read();
  if (!row && now !== undefined) {
    // Initialize once across devices. Paused and cleared accounts keep their explicit NULL.
    await db.prepare('INSERT OR IGNORE INTO listening_reports_preferences(username,revision,enabled_at) VALUES(?,?,?)')
      .bind(username, crypto.randomUUID(), now).run();
    row = await read();
  }
  return { revision: row?.revision ?? '', enabledAt: row?.enabled_at ?? null };
}

export function renameReports(db, oldName, newName) {
  return ['listening_reports_preferences', 'listening_reports_hours'].map(table =>
    db.prepare(`UPDATE ${table} SET username=? WHERE username=?`).bind(newName, oldName));
}

// Only accept recent wall-clock coverage from the current recording window. Playback position,
// requested bitrate, rooms, other listeners and media addresses never enter storage.
export function validatedSegments(rows, since, now) {
  if (!Array.isArray(rows) || !rows.length || rows.length > 48 || since === null) return null;
  const result = [];
  let previous = 0;
  for (const row of rows) {
    if (!row || !Number.isSafeInteger(row.start) || !Number.isSafeInteger(row.end)
      || row.start < Math.max(since, now - DAY, previous) || row.end > now + 2000
      || row.end <= row.start || row.end - row.start > 120000
      || !text(row.track) || !text(row.title) || typeof row.artist !== 'string' || typeof row.album !== 'string'
      || (row.artist && !text(row.artist)) || (row.album && !text(row.album))
      || !['solo', 'room'].includes(row.mode) || !['lossless', 'lossy', 'unknown'].includes(row.quality)
      || !/^[a-z0-9_-]{1,32}$/.test(row.source || '') || typeof row.source !== 'string') return null;
    previous = row.end;
    const { track, title, artist, album, source, mode, quality } = row;
    result.push({ start: row.start, end: row.end, restart: row.restart === true, track, title, artist, album, source, mode, quality });
  }
  return result;
}

// Existing coverage wins across devices, even if they report different tracks.
// Keep only the uncovered tails and coalesce adjacent batches of the same output.
export function mergeCoverage(existing, incoming) {
  const combined = [...existing];
  for (const row of incoming) {
    let cursor = row.start;
    for (const accepted of existing) {
      if (accepted.end <= cursor) continue;
      if (accepted.start >= row.end) break;
      if (cursor < accepted.start) combined.push({ ...row, start: cursor, end: accepted.start, restart: row.restart && cursor === row.start });
      cursor = Math.max(cursor, accepted.end);
      if (cursor >= row.end) break;
    }
    if (cursor < row.end) combined.push({ ...row, start: cursor, restart: row.restart && cursor === row.start });
  }
  const result = [];
  for (const row of combined.sort((a, b) => a.start - b.start)) {
    const last = result.at(-1);
    if (last?.end === row.start && !row.restart && same(last, row)) last.end = row.end;
    else result.push({ ...row });
  }
  return result;
}

async function save(db, user, revision, rows, bad) {
  const hours = new Map();
  for (const row of rows) {
    for (let hour = Math.floor(row.start / HOUR) * HOUR; hour < row.end; hour += HOUR) {
      if (!hours.has(hour)) hours.set(hour, []);
      hours.get(hour).push({ ...row, restart: row.restart && row.start >= hour, start: Math.max(row.start, hour), end: Math.min(row.end, hour + HOUR) });
    }
  }
  // The conditional write also closes the race with opt-out on another worker.
  for (const [hour, parts] of hours) {
    for (let attempt = 0; ; attempt++) {
      const old = await db.prepare('SELECT segments FROM listening_reports_hours WHERE username=? AND hour=?')
        .bind(user, hour).first();
      const json = JSON.stringify(mergeCoverage(JSON.parse(old?.segments || '[]'), parts));
      if (json === old?.segments) break;
      if (json.length > 200000) bad('report-capacity', '这一小时的明细过多。', 400);
      const result = await db.prepare(`INSERT INTO listening_reports_hours(username,hour,segments)
        SELECT username,?,? FROM listening_reports_preferences WHERE username=? AND revision=? AND enabled_at IS NOT NULL
        ON CONFLICT(username,hour) DO UPDATE SET segments=excluded.segments WHERE segments=?`)
        .bind(hour, json, user, revision, old?.segments ?? '').run();
      if (result.meta.changes) break;
      if (attempt >= 4 || (await preferences(db, user)).revision !== revision) bad('report-conflict', '报告设置已变化，请刷新。', 409);
    }
  }
}

export async function updateReports(db, user, data, now, bad) {
  const setting = await preferences(db, user);
  if (data?.username !== user || data.revision !== setting.revision) bad('report-conflict', '账号或报告设置已变化，请刷新。', 409);
  if (data.action === 'record') {
    const rows = validatedSegments(data.rows, setting.enabledAt, now);
    if (!rows) bad('invalid-report', '播放明细无效或已过期。', 400);
    await save(db, user, setting.revision, rows, bad);
    return setting;
  }
  if (!['enable', 'pause', 'clear'].includes(data.action)) bad('invalid-report', '请选择报告操作。', 400);
  const revision = crypto.randomUUID();
  const enabledAt = data.action === 'enable' ? setting.enabledAt ?? now : null;
  const writes = [db.prepare(`INSERT INTO listening_reports_preferences(username,revision,enabled_at)
    VALUES(?,?,?) ON CONFLICT(username) DO UPDATE SET revision=excluded.revision, enabled_at=excluded.enabled_at
    WHERE revision=?`).bind(user, revision, enabledAt, setting.revision)];
  if (data.action === 'clear') writes.push(db.prepare(`DELETE FROM listening_reports_hours WHERE username=?
    AND EXISTS(SELECT 1 FROM listening_reports_preferences WHERE username=? AND revision=?)`).bind(user, user, revision));
  const [result] = await db.batch(writes);
  if (!result.meta.changes) bad('report-conflict', '报告设置已变化，请刷新。', 409);
  return { revision, enabledAt };
}

function ranked(map) {
  return [...map.values()].sort((a, b) => b.ms - a.ms).slice(0, 5);
}

export async function readReport(db, user, { from, to }) {
  const totals = { ms: 0, room: 0, lossless: 0, unknown: 0, plays: 0, days: 0 };
  const tracks = new Map(), artists = new Map(), albums = new Map(), sources = new Map();
  const hours = Array(24).fill(0), months = Array(12).fill(0), days = new Map();
  const add = (map, key, label, ms) => {
    if (!map.has(key)) map.set(key, { label, ms: 0, plays: 0 });
    const item = map.get(key);
    item.ms += ms;
    return item;
  };
  let prev, cursor = from, first, last, roomStart, longestRoom = null;
  while (cursor < to) {
    const { results } = await db.prepare(`SELECT hour,segments FROM listening_reports_hours
      WHERE username=? AND hour>=? AND hour<? ORDER BY hour LIMIT 256`).bind(user, cursor, to).all();
    for (const { hour, segments } of results) {
      const local = hour + ZONE;
      const day = Math.floor(local / DAY);
      for (const row of JSON.parse(segments)) {
        const ms = row.end - row.start;
        first ??= row.start;
        last = row.end;
        totals.ms += ms;
        if (row.mode === 'room') {
          totals.room += ms;
          if (prev?.mode !== 'room' || row.start - prev.end > 2) roomStart = row.start;
          const duration = row.end - roomStart;
          if (duration > (longestRoom?.ms || 0)) longestRoom = { start: roomStart, ms: duration };
        }
        if (row.quality !== 'lossy') totals[row.quality] += ms;
        hours[new Date(local).getUTCHours()] += ms;
        months[new Date(local).getUTCMonth()] += ms;
        days.set(day, (days.get(day) || 0) + ms);
        const song = add(tracks, row.track, row.title, ms);
        song.artist = row.artist;
        if (!prev || row.restart || row.track !== prev.track || row.start - prev.end > 30000) {
          totals.plays++;
          song.plays++;
        }
        prev = row;
        if (row.artist && !/^未知(艺术家|艺人|歌手)$/.test(row.artist)) add(artists, row.artist, row.artist, ms);
        if (row.album && row.album !== '未知专辑') add(albums, row.album, row.album, ms);
        add(sources, row.source, row.source, ms);
      }
      cursor = hour + HOUR;
    }
    if (results.length < 256) break;
  }
  const best = [...days].sort((a, b) => b[1] - a[1])[0];
  totals.days = days.size;
  const prior = artists.size ? await db.prepare(`SELECT DISTINCT json_extract(item.value,'$.artist') AS artist
    FROM listening_reports_hours h, json_each(h.segments) item WHERE h.username=? AND h.hour<?`).bind(user, from).all() : { results: [] };
  const known = new Set(prior.results.map(row => row.artist));
  const discoveries = [...artists.keys()].filter(name => !known.has(name));
  return { ...totals, songs: tracks.size, artistCount: artists.size, albumCount: albums.size, hours, months,
    tracks: ranked(tracks), artists: ranked(artists), albums: ranked(albums), sources: ranked(sources),
    repeat: [...tracks.values()].filter(item => item.plays > 1).sort((a, b) => b.plays - a.plays || b.ms - a.ms)[0] ?? null,
    discoveryCount: discoveries.length, discoveries: discoveries.slice(0, 5),
    first, last, longestRoom, peak: best && { date: new Date(best[0] * DAY).toISOString().slice(0, 10), ms: best[1] } };
}
