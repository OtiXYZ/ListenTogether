import { canRemovePlaylistDuplicates, MAX_IMPORT_TRACKS } from '../public/playlist-organization.js';
import { compareSources } from '../public/song-versions.js';
import { betterQuality, repairDuplicates, trustedVersion } from '../public/playlist-repair-model.js';

export function repairStatus(source, error, full) {
  const code = error?.code;
  if (/(?:LOGIN_EXPIRED|AUTH_EXPIRED|LOGIN_REQUIRED|AUTH_REQUIRED|INVALID_PLATFORM_AUTH)$/.test(code) ||
      error?.status === 401) return 'auth';
  if (['TRACK_REMOVED', 'SONG_REMOVED', 'TRACK_OFFLINE', 'SONG_OFFLINE', 'TRACK_NOT_FOUND', 'SONG_NOT_FOUND'].includes(code)) return 'removed';
  if (source?.kind === 'preview' || source?.preview || code === 'PREVIEW_ONLY') return 'preview';
  if (full) return 'available';
  return 'unverified';
}

const summary = track => ({
  title: track.title, artist: track.artist, platform: track.platform, album: track.album,
  duration: track.duration, quality: String(track.quality?.label || '').slice(0, 40),
});
// Album and artwork belong to a specific release. Only backfill missing
// fields from a fresh hit for the exact platform ID.
function metadataPatch(track, hit) {
  if (!hit || hit.id !== track.id || (track.isrc && hit.isrc && track.isrc !== hit.isrc)) return;
  const patch = {};
  const missing = value => !value || ['未命名歌曲', '未知艺术家', '未知专辑', 'unknown'].includes(value);
  for (const field of ['title', 'artist', 'duration']) {
    if (!missing(track[field]) && track[field] !== hit[field]) return;
  }
  for (const field of ['title', 'artist', 'duration', 'album', 'cover']) {
    if (missing(track[field]) && !missing(hit[field]) &&
      (field !== 'cover' || /^https:[/][/][^?#]+$/i.test(hit.cover))) patch[field] = hit[field];
  }
  if (Object.keys(patch).length) return { ...track, ...patch };
}

const evidenceTime = 120_000;

function report(track, rows, normalizeTrack, time) {
  const [current, ...others] = rows;
  const options = [];
  const filled = metadataPatch(track, current?.metadata);
  if (filled) options.push({ key: 'metadata', track: filled, validUntil: time + 3600000, better: false,
    fields: ['title', 'artist', 'duration', 'album', 'cover'].filter(field => filled[field] !== track[field]) });
  const candidates = others.filter(item => item.availability === 'available' && !item.catalogOnly &&
    item.id !== track.id && trustedVersion(track, item)).sort(compareSources);
  for (const item of candidates) {
    const replacement = normalizeTrack(item);
    if (!replacement || !trustedVersion(track, replacement)) continue;
    if (item.catalogOrigin) {
      replacement.catalogOnly = false;
      replacement.catalogOrigin = item.catalogOrigin;
    }
    options.push({ key: item.id, track: replacement, quality: summary(item).quality, better: betterQuality(item, current),
      validUntil: Math.min(item.validUntil ?? Infinity, time + evidenceTime) });
  }
  return {
    status: current?.repairStatus || 'unverified', quality: summary(current || track).quality,
    validUntil: Math.min(current?.validUntil ?? Infinity, time + evidenceTime), options,
  };
}

function publicReport(result, time) {
  return {
    status: result.status, quality: result.quality, ttl: Math.max(0, result.validUntil - time),
    options: result.options.map(({ track, key, quality, better, fields, validUntil }) =>
      ({ ...summary(track), key, quality, better, fields, ttl: Math.max(0, validUntil - time) })),
  };
}

// A scan is short-lived and belongs to one login. Only normalized catalog
// metadata and the listener binding digest survive a request.
export function createPlaylistRepair({ now, bad, hash, lookup, normalizeTrack, binding, maxLists, maxName }) {
  const scans = new Map();
  // One provider fan-out per login, even when a tab starts another scan.
  const active = new Set();
  const stale = () => bad('playlist-stale', '歌单或账号已更新，请重新打开歌单可用性查询。', 409);
  const expired = () => bad('repair-expired', '查询结果已过期，请重新查询。', 409);
  async function source(db, session, id, version) {
    const row = await db.prepare('SELECT id, data_json, updated_at FROM user_playlists WHERE id = ? AND username = ?')
      .bind(id, session.username).first();
    if (!row || row.updated_at !== version) stale();
    return row;
  }

  async function undo(db, session, id, version) {
    const row = await source(db, session, id, version);
    const copy = JSON.parse(row.data_json);
    if (copy.repairCreatedAt !== version || copy.platform !== 'custom') stale();
    const removed = await db.prepare(`DELETE FROM user_playlists WHERE id = ? AND username = ? AND platform = 'custom'
      AND updated_at = ? AND data_json = ?
      AND EXISTS (SELECT 1 FROM sessions WHERE sid_hash = ? AND username = ? AND expires_at > ?) RETURNING id`)
      .bind(id, session.username, version, row.data_json, session.sidHash, session.username, now()).first();
    if (!removed) stale();
    scans.delete(copy.sourceId);
    return { removed: id };
  }

  async function save(db, session, scan, row, tracks, actions) {
    if (!Array.isArray(actions) || !actions.length || actions.length > tracks.length) bad('repair-empty', '请选择要修复的歌曲。');
    const changes = new Map();
    const removing = [];
    const time = now();
    for (const action of actions) {
      const [index, key] = Array.isArray(action) ? action : [];
      if (!Number.isInteger(index) || !tracks[index] || changes.has(index)) bad('invalid-repair', '请检查所选歌曲。');
      if (key === 'remove' && scan.duplicates.has(index)) {
        removing.push(index);
        changes.set(index, null);
      } else {
        const option = scan.results.get(index)?.options.find(item => item.key === key);
        if (!option) bad('invalid-repair', '请重新选择已验证的候选。');
        if (option.validUntil <= time) bad('repair-recheck', '候选已过期，请复查后重新预览。', 409);
        changes.set(index, option.track);
      }
    }
    const next = tracks.map((track, index) => changes.get(index) || track);
    if (!canRemovePlaylistDuplicates(tracks, removing) || removing.some(index => {
      const keep = scan.duplicates.get(index);
      return next[index].id !== next[keep].id && !trustedVersion(next[index], next[keep]);
    })) bad('invalid-repair', '保留项已换版，请重新检查重复歌曲。', 409);
    const repaired = next.filter((_, index) => changes.get(index) !== null);
    const suffix = ' · 修复版';
    const name = [...JSON.parse(row.data_json).name].slice(0, maxName - suffix.length).join('') + suffix;
    const playlist = { id: crypto.randomUUID(), platform: 'custom', sourceId: scan.id, name,
      tracks: repaired, total: repaired.length, updatedAt: time, repairCreatedAt: time };
    const saved = await db.prepare(`
      INSERT INTO user_playlists (id, username, platform, source_id, name, data_json, updated_at)
      SELECT ?, username, 'custom', ?, ?, ?, ? FROM sessions
      WHERE sid_hash = ? AND username = ? AND expires_at > ?
        AND (SELECT COUNT(*) FROM user_playlists WHERE username = ?) < ?
        AND EXISTS (SELECT 1 FROM user_playlists WHERE username = ? AND id = ? AND updated_at = ? AND data_json = ?)
      ON CONFLICT(username, platform, source_id) DO NOTHING RETURNING id
    `).bind(playlist.id, scan.id, name, JSON.stringify(playlist), time, session.sidHash, session.username, time,
      session.username, maxLists, session.username, row.id, row.updated_at, row.data_json).first();
    if (!saved) {
      const existing = await db.prepare("SELECT data_json FROM user_playlists WHERE username = ? AND platform = 'custom' AND source_id = ?")
        .bind(session.username, scan.id).first();
      if (existing && JSON.stringify(JSON.parse(existing.data_json).tracks) === JSON.stringify(repaired)) {
        return { playlist: JSON.parse(existing.data_json) };
      }
      await source(db, session, row.id, row.updated_at);
      bad('repair-conflict', '保存失败，请检查登录状态、歌单数量或其他窗口的修改。', 409);
    }
    return { playlist };
  }

  return async function repair(env, session, id, data, signal) {
    const db = env.DB;
    if (!data || data.owner !== session.username || !Number.isSafeInteger(data.updatedAt)) stale();
    if (data.action === 'undo') return undo(db, session, id, data.updatedAt);
    const checking = data.action === 'check';
    if (checking && (!Number.isInteger(data.index) || data.index < 0 || data.index >= MAX_IMPORT_TRACKS)) bad('invalid-repair', '歌曲序号无效。');
    const row = checking ? await db.prepare("SELECT updated_at, json_extract(data_json, ?) AS track FROM user_playlists WHERE id = ? AND username = ?")
      .bind(`$.tracks[${data.index}]`, id, session.username).first() : await source(db, session, id, data.updatedAt);
    if (!row || row.updated_at !== data.updatedAt) stale();
    const tracks = checking ? null : JSON.parse(row.data_json).tracks;
    if (!checking && (!tracks?.length || tracks.length > MAX_IMPORT_TRACKS)) bad('repair-size', '请选择有效的非空歌单。');
    const auth = await binding(env, session);
    for (const [key, value] of scans) if (value.expires <= now()) scans.delete(key);
    if (data.action === 'start') {
      if (active.has(session.sidHash)) bad('repair-busy', '请稍后继续查询。', 429);
      for (const [key, value] of scans) if (value.sid === session.sidHash) scans.delete(key);
      while (scans.size >= 24) scans.delete(scans.keys().next().value);
      const scan = { id: crypto.randomUUID().replaceAll('-', ''), sid: session.sidHash, auth,
        playlistId: id, version: row.updated_at, expires: now() + 3600000, results: new Map(),
        duplicates: repairDuplicates(tracks), digest: await hash(row.data_json) };
      scans.set(scan.id, scan);
      return { scan: scan.id };
    }
    const scan = scans.get(data.scan);
    if (!scan || scan.sid !== session.sidHash || scan.playlistId !== id || scan.version !== row.updated_at) expired();
    if (scan.auth !== auth || (!checking && scan.digest !== await hash(row.data_json))) stale();
    if (active.has(session.sidHash)) bad('repair-busy', '请稍后继续查询。', 429);
    active.add(session.sidHash);
    try {
      if (data.action === 'save') {
        if (signal.aborted) bad('request-cancelled', '已取消保存。', 499);
        return await save(db, session, scan, row, tracks, data.actions);
      }
      if (!checking || !row.track) bad('invalid-repair', '请选择要检查的歌曲。');
      const track = JSON.parse(row.track);
      if (!track?.id) bad('invalid-repair', '歌曲信息已损坏，请重新导入。');
      const rows = await lookup(env, session, track, signal);
      if (signal.aborted) bad('request-cancelled', '已取消查询。', 499);
      if (scans.get(scan.id) !== scan || await binding(env, session) !== auth) stale();
      const valid = await db.prepare(`SELECT 1 FROM user_playlists WHERE id = ? AND username = ? AND updated_at = ?
        AND EXISTS (SELECT 1 FROM sessions WHERE sid_hash = ? AND username = ? AND expires_at > ?)`)
        .bind(id, session.username, row.updated_at, session.sidHash, session.username, now()).first();
      if (!valid) stale();
      const result = report(track, rows, normalizeTrack, now());
      // An updated check supersedes all previous choices for this index.
      scan.results.set(data.index, result);
      return publicReport(result, now());
    } finally { active.delete(session.sidHash); }
  };
}
