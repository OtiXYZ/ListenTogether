import { createHash } from 'node:crypto';
import { sameRecording } from '../public/song-versions.js';
import { validateAudioUrl } from './music-providers.js';

const lifetime = 60_000;
const grantVersion = grant => grant ? createHash('sha256').update(grant).digest('base64url') : null;
const formats = new Set(['mp3', 'flac', 'aac', 'm4a', 'wav']);
const supported = track => ['netease', 'qq', 'bilibili'].includes(track.platform);
const targets = state => state.queue.slice(0, 2).filter(track => track.id !== state.current?.id);

// This is a metadata check only. Never create a player, media handle or shared offer.
export function classifySource(track, source, codecs, time) {
  if (source?.shared || source?.trackId && source.trackId !== track.id) return 'unknown';
  if (source?.kind === 'preview' || source?.preview) return 'unavailable';
  if (source?.kind !== 'full'
    || !Number.isFinite(track.duration) || track.duration <= 0
    || source.expiresAt != null && !(Number.isFinite(source.expiresAt) && source.expiresAt > time + 5000)) return 'unknown';
  if (source.duration != null && (!Number.isFinite(source.duration) || Math.abs(source.duration - track.duration) > 3)) return 'unknown';
  try { validateAudioUrl(source.url, track.platform); } catch { return 'unknown'; }
  const format = String(source.quality?.format || '').toLowerCase();
  if (!formats.has(format) || typeof codecs[format] !== 'boolean') return 'unknown';
  return codecs[format] ? 'confirmed' : 'unavailable';
}

// Reports live only in the handler. Room presence and revocation are checked again on every read.
export function createRoomReadiness({ now, searchTracks, normalizeTrack, resolveTrack }) {
  // A revoked or unavailable account store must never break a room snapshot.
  function grantChanged(space, owner, [platform, version]) {
    try { return grantVersion(space.env.MUSIC_ACCOUNTS?.cookie(owner, platform)) !== version; }
    catch { return true; }
  }
  const reports = new Map();
  const running = new Map();
  const cooldown = new Map();

  function forget(sid) {
    reports.delete(sid);
    running.get(sid)?.abort();
  }

  function summary(space, room, online) {
    const time = now();
    const tracks = targets(room);
    const totals = Object.create(null);
    const votes = new Map();
    let until = Infinity;
    for (const [sid, report] of reports) {
      for (const [id, entry] of report.results) if (entry.until <= time) report.results.delete(id);
      if (!report.results.size) { reports.delete(sid); continue; }
      if (report.key !== space.key) continue;
      if (report.revision !== room.revision || !online.sessions.has(sid)
        || report.visit !== space.env.PRESENCE.visit(sid) || online.sessionNames.get(sid) !== report.name) {
        reports.delete(sid);
        continue;
      }
      const owner = { sidHash: sid, username: report.name };
      for (const [id, { result, until: expiry, grants }] of report.results) {
        if (grants.some(binding => grantChanged(space, owner, binding))) {
          report.results.delete(id);
          continue;
        }
        until = Math.min(until, expiry);
        if (!votes.has(id)) votes.set(id, new Map());
        const members = votes.get(id);
        // Conflicting live devices cannot certify a single outcome for the account.
        const previous = members.get(report.name);
        members.set(report.name, previous && previous !== result ? 'unknown' : result);
      }
    }
    for (const { id } of tracks) {
      const total = online.members.length;
      const counts = { confirmed: 0, unknown: total, unavailable: 0, total };
      for (const result of votes.get(id)?.values() || []) {
        if (result === 'unknown') continue;
        counts[result]++;
        counts.unknown--;
      }
      totals[id] = counts;
    }
    return { totals, expiresAt: Number.isFinite(until) ? until : null };
  }

  async function check({ space, session, data, signal, snapshot }) {
    const { sidHash, username } = session;
    if (data.disabled === true) {
      forget(sidHash);
      return {};
    }
    const { revision, trackId, codecs, quality } = data;
    if (Array.isArray(codecs) || !Number.isSafeInteger(revision) || typeof trackId !== 'string' || !codecs || typeof codecs !== 'object'
      || !Object.keys(codecs).every(key => formats.has(key) && typeof codecs[key] === 'boolean')) return null;
    if (signal.aborted) return null;
    const row = await snapshot();
    const track = targets(row.state).find(item => item.id === trackId);
    if (revision !== row.revision || !track || signal.aborted) return null;
    const time = now();
    for (const [sid, until] of cooldown) if (until <= time) cooldown.delete(sid);
    if (running.has(sidHash) || running.size >= 4 || cooldown.has(sidHash) || cooldown.size >= 4096) return { retry: true };
    cooldown.set(sidHash, time + 3000);
    const controller = new AbortController();
    running.set(sidHash, controller);
    const budget = AbortSignal.any([controller.signal, signal, AbortSignal.timeout(7500)]);
    const visit = space.env.PRESENCE.visit(sidHash);
    const checked = new Map();
    let until = Math.min(time + lifetime, session.expiresAt);
    const cookie = platform => space.env.MUSIC_ACCOUNTS?.cookie(session, platform) || null;
    async function probe(item) {
      if (!supported(item) || budget.aborted || !Object.values(codecs).some(Boolean)) return 'unknown';
      try {
        const grant = cookie(item.platform);
        checked.set(item.platform, grant);
        const source = await resolveTrack(item, { cookie: grant, signal: budget, quality, allowLossyFallback: true, metadataOnly: true });
        const status = classifySource(item, source, codecs, now());
        if (status === 'confirmed' && source.expiresAt != null) until = Math.min(until, source.expiresAt - 5000);
        return status;
      } catch (error) {
        return ['AUDIO_UNAVAILABLE', 'AUDIO_FORBIDDEN'].includes(error?.code) && [403, 422].includes(error.status)
          ? 'unavailable' : 'unknown';
      }
    }
    try {
      const result = await probe(track);
      let alternative = false;
      if ((result === 'unavailable' || !supported(track)) && !budget.aborted) {
        // One metadata search and at most one additional grant. No playback receipt.
        try {
          const query = [...`${track.title} ${track.artist}`].slice(0, 80).join('');
          const response = await searchTracks(query, { platform: track.platform === 'netease' ? 'qq' : 'netease',
            limit: 8, signal: budget });
          const candidate = response.tracks.slice(0, 8).map(normalizeTrack)
            .find(item => item && item.id !== track.id && supported(item) && Math.abs(item.duration - track.duration) <= 3 && sameRecording(track, item));
          alternative = Boolean(candidate && await probe(candidate) === 'confirmed');
        } catch { /* A failed lookup cannot change the original grant. */ }
      }
      if (budget.aborted || until <= now()) return null;
      const latest = await snapshot();
      if (budget.aborted || latest.revision !== revision || latest.state.queue[0]?.id !== row.state.queue[0]?.id
        || !targets(latest.state).some(item => item.id === trackId) || visit !== space.env.PRESENCE.visit(sidHash)
        || [...checked].some(([platform, grant]) => grant !== cookie(platform))) return null;
      const old = reports.get(sidHash);
      const same = old?.key === space.key && old.revision === revision && old.visit === visit && old.name === username;
      const results = same ? old.results : new Map();
      const grants = [...checked].map(([platform, value]) => [platform, grantVersion(value)]);
      results.set(trackId, { result, until, grants });
      reports.set(sidHash, { key: space.key, revision, visit, name: username, results });
      while (reports.size > 4096) reports.delete(reports.keys().next().value);
      // Only the requesting device sees that its own check was inconclusive.
      return { alternative, inconclusive: result === 'unknown', validMs: Math.max(0, until - now()) };
    } finally {
      running.delete(sidHash);
    }
  }

  return { check, summary, forget };
}
