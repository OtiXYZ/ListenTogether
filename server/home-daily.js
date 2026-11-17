import { jsonRequest, normalizeNetEaseTrack, normalizeQQTrack, responseText, timedFetch } from './music-providers.js';

export const QQ_DAILY_KEY_URL = 'https://y.qq.com/n/ryqq_v2/qqmusic_skills';
export const validQQDailyKey = key => typeof key === 'string' && /^qmk-[A-Za-z0-9_-]{1,252}$/.test(key);
const QQ_LIMIT = 30;
const QQ_AUTH_ERROR = 11534343;
const SHANGHAI_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });

const needsAuthorization = () => ({ status: 'authorization-required', tracks: [] });
const unavailable = () => ({ status: 'unavailable', tracks: [] });

async function loadQQDaily(key, fetchImpl, signal) {
  const response = await timedFetch('https://a.y.qq.com/discover/daily-mix', {
    fetchImpl, signal, method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ params: {}, comm: { skill_version: '0.0.3' } }),
  });
  if ([401, 403].includes(response.status) || !response.ok) {
    void response.body?.cancel().catch(() => {});
    return [401, 403].includes(response.status) ? needsAuthorization() : unavailable();
  }
  const result = JSON.parse(await responseText(response, { signal, maxBytes: 256 * 1024 }));
  if ([401, 403, QQ_AUTH_ERROR].includes(Number(result?.ret)) || [401, 403, QQ_AUTH_ERROR].includes(Number(result?.sub_ret))) {
    return needsAuthorization();
  }
  if ((result.ret && Number(result.ret) !== 0) || (result.sub_ret && Number(result.sub_ret) !== 0) || !Array.isArray(result.songlist)) return unavailable();
  const mids = [...new Set(result.songlist.map(song => song?.songMid).filter(mid => typeof mid === 'string' && /^[A-Za-z0-9]{10,24}$/.test(mid)))].slice(0, QQ_LIMIT);
  if (!mids.length) return result.songlist.length ? unavailable() : { status: 'ready', tracks: [] };

  // The recommendation gateway supplies IDs and links. The player needs the actual duration and album metadata.
  const batch = Object.fromEntries(mids.map((mid, index) => [`req_${index}`, {
    module: 'music.pf_song_detail_svr', method: 'get_song_detail_yqq', param: { song_mid: mid, song_type: 0 },
  }]));
  const details = await jsonRequest('https://u.y.qq.com/cgi-bin/musicu.fcg', {
    fetchImpl, signal, method: 'POST', maxBytes: 3 * 1024 * 1024,
    headers: { Referer: 'https://y.qq.com/', 'Content-Type': 'application/json' },
    body: JSON.stringify({ comm: { ct: 24, cv: 0 }, ...batch }),
  });
  const tracks = mids.map((mid, index) => {
    const entry = details[`req_${index}`];
    const track = entry?.code === 0 ? normalizeQQTrack(entry.data?.track_info) : null;
    return track?.sourceId === mid && track.duration > 0 ? track : null;
  }).filter(Boolean);
  return tracks.length ? { status: 'ready', tracks } : unavailable();
}

async function loadNetEaseDaily(cookie, fetchImpl, signal) {
  if (!/^[\x20-\x7e]{1,16384}$/.test(cookie) || !/(?:^|;\s*)MUSIC_U=[^;\s]+(?:;|$)/.test(cookie)) return needsAuthorization();
  const csrfToken = /(?:^|;\s*)__csrf=([^;\s]*)/.exec(cookie)?.[1] ?? '';
  const { neteaseWeapi } = await import('./netease-enhanced-protocol.js');
  const response = await timedFetch('https://music.163.com/weapi/v3/discovery/recommend/songs', {
    fetchImpl, signal, method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'https://music.163.com', Referer: 'https://music.163.com/', Cookie: cookie },
    body: new URLSearchParams(neteaseWeapi({ afresh: false, csrf_token: csrfToken })),
  });
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    return [401, 403].includes(response.status) ? needsAuthorization() : unavailable();
  }
  const result = JSON.parse(await responseText(response, { signal, maxBytes: 1024 * 1024 }));
  if ([301, 401, 403].includes(Number(result?.code))) return needsAuthorization();
  const rows = result?.data?.dailySongs ?? result?.recommend;
  if (Number(result?.code) !== 200 || !Array.isArray(rows)) return unavailable();
  const tracks = rows.map(normalizeNetEaseTrack).filter(track => track?.duration > 0).slice(0, 50);
  return tracks.length || !rows.length ? { status: 'ready', tracks } : unavailable();
}

/** Cache each platform result only for the requesting session and exact current authorization. */
export function createHomeDaily({ fetchImpl = globalThis.fetch, now = Date.now } = {}) {
  const cache = new Map();
  const pending = new Map();
  return async function homeDaily(platform, sessionId, credential) {
    if (platform === 'qq' ? !validQQDailyKey(credential) : !credential) return needsAuthorization();
    const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(credential)));
    const fingerprint = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    const day = SHANGHAI_DAY.format(now());
    const key = `${sessionId}:${platform}:${fingerprint}:${day}`;
    const saved = cache.get(key);
    if (saved?.expiresAt > now()) return saved.result;
    if (pending.has(key)) return pending.get(key);
    if (pending.size >= 16) return unavailable();
    const work = (async () => {
      const signal = AbortSignal.timeout(8500);
      const read = platform === 'qq' ? loadQQDaily : loadNetEaseDaily;
      const result = await read(credential, fetchImpl, signal).catch(unavailable);
      const updatedAt = now();
      if (result.status === 'ready') result.updatedAt = updatedAt;
      cache.delete(key);
      cache.set(key, { result, expiresAt: updatedAt + (result.status === 'ready' ? 30 * 60_000 : 30_000) });
      while (cache.size > 128) cache.delete(cache.keys().next().value);
      return result;
    })();
    pending.set(key, work);
    try { return await work; }
    finally { pending.delete(key); }
  };
}
