import { jsonRequest, normalizeNetEaseTrack, normalizeQQTrack, ProviderError } from './music-providers.js';

const TRACK_LIMIT = 30;
const CACHE_MS = 30 * 60_000;
const NETEASE_HOT_CHART = '3778678';
const QQ_HOT_CHART = 26;

function unavailable() {
  return new ProviderError('HOME_CHART_UNAVAILABLE', '平台暂未返回热歌榜，请稍后再试。', 502);
}

function inChartOrder(rows, metadata, rowId, trackId) {
  const tracksById = new Map(metadata.map(track => [String(trackId(track)), track]));
  return rows.slice(0, TRACK_LIMIT).map(row => tracksById.get(String(rowId(row)))).filter(Boolean);
}

async function neteaseChart(options) {
  const url = `https://music.163.com/api/v6/playlist/detail?id=${NETEASE_HOT_CHART}&n=${TRACK_LIMIT}&s=0`;
  const result = await jsonRequest(url, { ...options, headers: { Referer: 'https://music.163.com/' } });
  const playlist = result?.playlist;
  if (result?.code !== 200 || String(playlist?.id) !== NETEASE_HOT_CHART || !Array.isArray(playlist.tracks)) throw unavailable();
  const tracks = Array.isArray(playlist.trackIds) && playlist.trackIds.length
    ? inChartOrder(playlist.trackIds, playlist.tracks, row => row?.id, track => track?.id)
    : playlist.tracks.slice(0, TRACK_LIMIT);
  return tracks.map(normalizeNetEaseTrack);
}

async function qqChart(options) {
  const result = await jsonRequest('https://u.y.qq.com/cgi-bin/musicu.fcg', {
    ...options,
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Referer: 'https://y.qq.com/' },
    body: JSON.stringify({
      comm: { ct: 24, cv: 0, format: 'json' },
      chart: {
        module: 'musicToplist.ToplistInfoServer',
        method: 'GetDetail',
        param: { topid: QQ_HOT_CHART, num: TRACK_LIMIT, offset: 0 },
      },
    }),
  });
  const chart = result?.chart?.data;
  if (result?.code !== 0 || result.chart?.code !== 0 || Number(chart?.data?.topId) !== QQ_HOT_CHART
    || !Array.isArray(chart.songInfoList)) throw unavailable();
  const ranks = chart.data.song;
  const tracks = Array.isArray(ranks) && ranks.length
    ? inChartOrder(ranks.slice().sort((a, b) => a?.rank - b?.rank), chart.songInfoList, row => row?.songId, track => track?.id)
    : chart.songInfoList.slice(0, TRACK_LIMIT);
  return tracks.map(normalizeQQTrack);
}

const chartLoaders = { netease: neteaseChart, qq: qqChart };

/** Read the providers' public web charts without user credentials or cross-account data. */
export function createHomeCharts({ fetch: fetchImpl = globalThis.fetch, now = Date.now } = {}) {
  const cache = new Map();
  const pending = new Map();
  return async platform => {
    if (!Object.hasOwn(chartLoaders, platform)) throw new ProviderError('INVALID_CHART_PLATFORM', '请选择支持的榜单平台。', 400);
    const cached = cache.get(platform);
    if (cached?.expiresAt > now()) return cached.tracks;
    if (pending.has(platform)) return pending.get(platform);

    const load = (async () => {
      const rows = await chartLoaders[platform]({ fetchImpl, signal: AbortSignal.timeout(5_000), maxBytes: 512 * 1024 });
      const seen = new Set();
      const tracks = rows.filter(track => track && !seen.has(track.id) && seen.add(track.id));
      if (!tracks.length) throw unavailable();
      cache.set(platform, { tracks, expiresAt: now() + CACHE_MS });
      return tracks;
    })();
    pending.set(platform, load);
    try { return await load; }
    finally { pending.delete(platform); }
  };
}
