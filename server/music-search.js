/**
 * Anonymous song metadata search. Playlist-local filtering belongs to the
 * browser; this adapter only queries the two fixed, official song APIs.
 * Search results are not playback permissions or playable media URLs.
 * Protocol references (read only; no third-party runtime copied):
 * - api-enhanced/module/search.js, 984cc021b8598cf94c22134f32a8426887fb2de7
 * - QQMusicApi/modules/search.py, 27861e51432ea6b6e88dc35c4e8c8e239c0339e8
 */
import { searchBilibili } from './bilibili.js';
import { neteaseSongDetailsURL, normalizeNetEaseTrack, normalizeQQTrack, ProviderError } from './music-providers.js';

export const SEARCH_TIMEOUT_MS = 8000;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const PLATFORMS = ['netease', 'qq'];
const messages = {
  netease: '网易云搜索暂时不可用，请稍后重试。',
  qq: 'QQ 音乐搜索暂时不可用，请稍后重试。',
  bilibili: 'B 站视频搜索暂时不可用，请稍后重试。',
};
const aborted = () => new ProviderError('REQUEST_ABORTED', '搜索已取消。', 499);
const unavailable = () => new ProviderError('SEARCH_PROVIDER_UNAVAILABLE', '音乐平台搜索暂时不可用。', 502);
const safeTotal = (value, minimum = 0) => Number.isSafeInteger(value) && value >= minimum ? value : null;

async function requestJson(url, { fetchImpl, signal, method = 'GET', headers, body, timeoutMs = SEARCH_TIMEOUT_MS }) {
  if (signal?.aborted) throw aborted();
  const controller = new AbortController();
  let reader;
  let timer;
  let rejectDeadline;
  const deadline = new Promise((_, reject) => { rejectDeadline = reject; });
  const stop = error => {
    controller.abort();
    void reader?.cancel().catch(() => {});
    rejectDeadline(error);
  };
  const abort = () => stop(aborted());
  signal?.addEventListener('abort', abort, { once: true });
  timer = setTimeout(() => stop(new ProviderError('SEARCH_TIMEOUT', '音乐平台搜索响应超时。', 502)), timeoutMs);
  const operation = (async () => {
    const response = await fetchImpl(url, {
      method, body, headers: { Accept: 'application/json', ...headers },
      redirect: 'manual', signal: controller.signal,
    });
    if (controller.signal.aborted) { void response.body?.cancel().catch(() => {}); throw unavailable(); }
    if (!response.ok || response.redirected || Number(response.headers.get('content-length')) > MAX_RESPONSE_BYTES) {
      void response.body?.cancel().catch(() => {});
      throw unavailable();
    }
    if (!response.body?.getReader) throw unavailable();
    reader = response.body.getReader();
    const parts = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (controller.signal.aborted) throw unavailable();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_RESPONSE_BYTES) { void reader.cancel().catch(() => {}); throw unavailable(); }
        parts.push(value);
      }
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const part of parts) { bytes.set(part, offset); offset += part.byteLength; }
      const parsed = JSON.parse(new TextDecoder().decode(bytes));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw unavailable();
      return parsed;
    } finally { reader.releaseLock(); }
  })();
  try { return await Promise.race([operation, deadline]); }
  catch { if (signal?.aborted) throw aborted(); throw unavailable(); }
  finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    controller.abort();
  }
}

function tracksFrom(rows, normalize, limit) {
  const byId = new Map();
  for (const row of rows.slice(0, 100)) {
    const track = normalize(row);
    // Without a real title and duration, a result cannot safely join the room's
    // shared timeline. Never turn a suggestion or malformed row into a song.
    if (track && track.duration > 0 && track.duration <= 86400 && track.title !== '未命名歌曲' && !byId.has(track.id)) byId.set(track.id, track);
    if (byId.size >= limit) break;
  }
  return [...byId.values()];
}

async function searchNetEase(query, limit, options) {
  const deadline = performance.now() + SEARCH_TIMEOUT_MS;
  const body = new URLSearchParams({ s: query, type: '1', limit: String(limit), offset: '0' }).toString();
  const result = await requestJson('https://music.163.com/api/search/get', {
    ...options, method: 'POST', body,
    headers: { Referer: 'https://music.163.com/', 'Content-Type': 'application/x-www-form-urlencoded' },
  });
  const songs = result.result?.songs;
  if (result.code !== 200 || !result.result || (!Array.isArray(songs) && !(songs === undefined && result.result.songCount === 0))) throw unavailable();
  const rows = songs || [];
  const tracks = tracksFrom(rows, normalizeNetEaseTrack, limit);
  const missing = new Map(tracks.filter(track => !track.cover).map(track => [track.sourceId, track]));
  const timeoutMs = Math.min(1500, deadline - performance.now());
  if (missing.size && timeoutMs > 0) {
    // Batch missing artwork within the original deadline and reuse any
    // payment metadata the same response provides.
    const detail = await requestJson(neteaseSongDetailsURL([...missing.keys()]), {
      ...options, timeoutMs, headers: { Referer: 'https://music.163.com/' },
    }).catch(error => { if (options.signal?.aborted) throw error; return null; });
    if (detail?.code === 200 && Array.isArray(detail.songs)) {
      for (const song of detail.songs) {
        const track = missing.get(String(song?.id));
        if (!track) continue;
        const metadata = normalizeNetEaseTrack(song);
        if (!track.cover) track.cover = metadata?.cover || '';
        if (track.vip === undefined && typeof metadata?.vip === 'boolean') track.vip = metadata.vip;
      }
    }
  }
  return { tracks, total: safeTotal(result.result.songCount, rows.length) };
}

async function searchQQ(query, limit, options) {
  // This normal public Web adaptor currently returns metadata where the older
  // DoSearchForQQMusicDesktop/legacy endpoints can return anomalous empty lists.
  // search_type 100 is aggregated upstream; only item_song is accepted below.
  const payload = {
    comm: { uin: 0, format: 'json', ct: 24, cv: 0, g_tk: 5381 },
    req_0: {
      module: 'music.adaptor.SearchAdaptor', method: 'do_search_v2',
      param: { searchid: '', search_type: 100, page_num: limit, query, page_id: 1, highlight: false, grp: true },
    },
  };
  const url = `https://u.y.qq.com/cgi-bin/musicu.fcg?data=${encodeURIComponent(JSON.stringify(payload))}`;
  const result = await requestJson(url, { ...options, headers: { Referer: 'https://y.qq.com/' } });
  const data = result.req_0?.data;
  const songs = data?.body?.item_song;
  if (result.code !== 0 || result.req_0?.code !== 0 || !songs || typeof songs !== 'object'
    || (!Array.isArray(songs.items) && !(songs.items === undefined && songs.total_num === 0))
    || (data.meta?.ret !== undefined && data.meta.ret !== 0)) throw unavailable();
  const rows = songs.items || [];
  return { tracks: tracksFrom(rows, normalizeQQTrack, limit), total: safeTotal(songs.total_num, rows.length) };
}

/** Returns at most `limit` songs, alternating platforms when both respond. */
export async function searchTracks(input, { platform = 'all', limit = 20, signal, fetchImpl = fetch } = {}) {
  if (typeof input !== 'string' || /[\u0000-\u001f\u007f]/.test(input)) throw new ProviderError('INVALID_SEARCH_QUERY', '请输入歌名或歌手。', 400);
  const query = input.trim();
  if (!query || [...query].length > 80) throw new ProviderError('INVALID_SEARCH_QUERY', '搜索词需要 1 到 80 个字。', 400);
  if (!['all', ...PLATFORMS, 'bilibili'].includes(platform)) throw new ProviderError('INVALID_SEARCH_PLATFORM', '请选择全部平台、网易云或 QQ 音乐。', 400);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 30) throw new ProviderError('INVALID_SEARCH_LIMIT', '搜索数量需要在 1 到 30 首之间。', 400);
  if (signal?.aborted) throw aborted();
  const selected = platform === 'all' ? PLATFORMS : [platform];
  const results = await Promise.all(selected.map(async name => {
    try {
      const result = await ({ netease: searchNetEase, qq: searchQQ, bilibili: searchBilibili })[name](query, limit, { signal, fetchImpl });
      return { name, ...result, state: 'ok' };
    } catch (error) {
      if (signal?.aborted || error?.code === 'REQUEST_ABORTED') throw aborted();
      return { name, tracks: [], total: null, state: 'error', message: messages[name] };
    }
  }));
  if (signal?.aborted) throw aborted();
  const tracks = [];
  for (let index = 0; tracks.length < limit && results.some(result => index < result.tracks.length); index++) {
    for (const result of results) {
      if (result.tracks[index] && tracks.length < limit) tracks.push(result.tracks[index]);
    }
  }
  return {
    query, platform, tracks,
    platforms: results.map(result => ({ platform: result.name, state: result.state, total: result.total, ...(result.message ? { message: result.message } : {}) })),
  };
}
