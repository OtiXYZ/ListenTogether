/**
 * Anonymous song metadata search. Playlist-local filtering belongs to the
 * browser; this adapter only queries fixed platform metadata APIs.
 * Search results are not playback permissions or playable media URLs.
 * NetEase and QQ protocol references:
 * - api-enhanced/module/search.js, 984cc021b8598cf94c22134f32a8426887fb2de7
 * - QQMusicApi/modules/search.py, 27861e51432ea6b6e88dc35c4e8c8e239c0339e8
 */
import { catalogSource, searchPlatforms } from '../public/catalog-sources.js';
import { searchKugou } from './kugou.js';
import { kugouDiscovery as discoverKugou, kugouLinkHash, searchKugouLink } from './kugou-discovery.js';
import { searchBodian } from './bodian.js';
import { searchBilibili } from './bilibili.js';
import { neteaseSongDetailsURL, normalizeNetEaseTrack, normalizeQQTrack, normalizeCatalogItem, ProviderError } from './music-providers.js';
import { SEARCH_TIMEOUT_MS, aborted, unavailable, safeTotal, requestJson, tracksFrom } from './search-helpers.js';
export { SEARCH_TIMEOUT_MS };

// Broader interactive searches opt in. Recommendations and integrations retain their own catalogs.
const PLATFORMS = ['netease', 'qq'];
const providers = { netease: searchNetEase, qq: searchQQ, bilibili: searchBilibili, kugou: searchKugou, bodian: searchBodian };
const messages = {
  netease: '网易云搜索暂时不可用，请稍后重试。',
  qq: 'QQ 音乐搜索暂时不可用，请稍后重试。',
  kugou: '酷狗音乐搜索暂时不可用，请稍后重试。',
  bodian: '波点音乐搜索暂时不可用，请稍后重试。',
  bilibili: 'B 站视频搜索暂时不可用，请稍后重试。',
};

function neteaseMetadata(query, limit, type, options) {
  const body = new URLSearchParams({ s: query, type, limit: String(limit), offset: '0' }).toString();
  return requestJson('https://music.163.com/api/search/get', {
    ...options, method: 'POST', body,
    headers: { Referer: 'https://music.163.com/', 'Content-Type': 'application/x-www-form-urlencoded' },
  });
}

async function searchNetEase(query, limit, options) {
  const deadline = performance.now() + SEARCH_TIMEOUT_MS;
  const result = await neteaseMetadata(query, limit, '1', options);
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
        if (!track.releaseYear && metadata?.releaseYear) track.releaseYear = metadata.releaseYear;
        if (!track.trackNumber && metadata?.trackNumber) track.trackNumber = metadata.trackNumber;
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

async function searchCatalog(platform, query, kind, limit, { fetchImpl, signal, callKugou }) {
  if (platform === 'kugou') {
    const { items } = await discoverKugou({ type: kind, q: query }, { callKugou, signal });
    return items.map(item => ({ ...item, platform }));
  }
  const artist = kind === 'artist';
  let rows;
  if (platform === 'netease') {
    const data = await neteaseMetadata(query, limit, artist ? '100' : '10', { fetchImpl, signal });
    if (data.code !== 200 || !data.result) throw unavailable();
    rows = artist ? data.result.artists : data.result.albums;
    if (rows === undefined && data.result[kind + 'Count'] === 0) return [];
  } else {
    // QQ's public suggestions carry the singer/album MID accepted by the detail API.
    const params = new URLSearchParams({ key: query, format: 'json', platform: 'yqq.json', inCharset: 'utf8', outCharset: 'utf-8' });
    const data = await requestJson('https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg?' + params, {
      fetchImpl, signal, headers: { Referer: 'https://y.qq.com/' },
    });
    if (data.code !== 0) throw unavailable();
    rows = data.data?.[artist ? 'singer' : 'album']?.itemlist;
  }
  if (!Array.isArray(rows)) throw unavailable();
  const items = new Map();
  for (const row of rows.slice(0, 100)) {
    const item = normalizeCatalogItem(row, platform, kind);
    if (item) items.set(item.id, item);
    if (items.size === limit) break;
  }
  return [...items.values()];
}

/** Returns at most `limit` songs, alternating the selected providers. */
export async function searchTracks(input, { platform = 'all', limit = 20, signal, fetchImpl = fetch, catalogProviders,
  kind = 'song', callKugou,
  kugouDiscovery = false, includeCatalogs = false, includeVideos = false, providerDeadline } = {}) {
  if (typeof input !== 'string' || /[\u0000-\u001f\u007f]/.test(input)) throw new ProviderError('INVALID_SEARCH_QUERY', '请输入歌名或歌手。', 400);
  const query = input.trim();
  const catalog = kind !== 'song';
  const metadataSources = callKugou ? [...PLATFORMS, 'kugou'] : PLATFORMS;
  if (catalog && (!['artist', 'album'].includes(kind) || (platform !== 'all' && !metadataSources.includes(platform)))) {
    throw new ProviderError('INVALID_SEARCH_KIND', '请选择有效的音乐分类和平台。', 400);
  }
  const hash = !catalog && kugouDiscovery && ['all', 'kugou'].includes(platform) && kugouLinkHash(query);
  if (!query || (!hash && [...query].length > 80)) throw new ProviderError('INVALID_SEARCH_QUERY', '搜索词需要 1 到 80 个字。', 400);
  if (platform !== 'all' && !searchPlatforms.includes(platform)) throw new ProviderError('INVALID_SEARCH_PLATFORM', '请选择有效的搜索平台。', 400);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 30) throw new ProviderError('INVALID_SEARCH_LIMIT', '搜索数量需要在 1 到 30 首之间。', 400);
  if (signal?.aborted) throw aborted();
  if (hash) {
    const { tracks, total } = await searchKugouLink(hash, { signal, fetchImpl });
    return { query, platform, tracks, platforms: [{ platform: 'kugou', state: 'ok', total }] };
  }
  const selected = platform !== 'all' ? [platform] : catalog ? metadataSources : [
    ...PLATFORMS,
    ...(includeCatalogs ? searchPlatforms.filter(catalogSource) : kugouDiscovery ? ['kugou'] : []),
    ...(includeVideos ? ['bilibili'] : []),
  ];
  // A slow catalog must leave time for checking the returned playback grants.
  const probe = signal && providerDeadline ? AbortSignal.any([signal, providerDeadline]) : providerDeadline || signal;
  const results = await Promise.all(selected.map(async name => {
    try {
      if (catalog) {
        const items = await searchCatalog(name, query, kind, limit, { signal: probe, fetchImpl, callKugou });
        return { name, items, total: items.length, state: 'ok' };
      }
      const search = catalogProviders?.[name] ?? providers[name];
      const result = await search(query, limit, { signal: probe, fetchImpl });
      return { name, ...result, state: 'ok' };
    } catch (error) {
      if (signal?.aborted || (!providerDeadline?.aborted && error?.code === 'REQUEST_ABORTED')) throw aborted();
      return { name, [catalog ? 'items' : 'tracks']: [], total: null, state: 'error', message: messages[name] };
    }
  }));
  if (signal?.aborted) throw aborted();
  const key = catalog ? 'items' : 'tracks';
  const rows = [];
  for (let index = 0; rows.length < limit && results.some(result => index < result[key].length); index++) {
    for (const result of results) {
      if (result[key][index] && rows.length < limit) rows.push(result[key][index]);
    }
  }
  return {
    query, platform, [key]: rows,
    platforms: results.map(result => ({ platform: result.name, state: result.state, total: result.total, ...(result.message ? { message: result.message } : {}) })),
  };
}
