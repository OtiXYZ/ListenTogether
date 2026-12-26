/**
 * H5 search for Workers and Node <24. Node 24+ uses bodian-music-api.
 * The search fields, H5 platform header and
 * share-link format were checked against live metadata and these references:
 * - CharlesPikachu/musicdl, e204b2e2c3592d577b8e8443a407a2819dc07882
 * - lyswhut/lx-music-desktop, 84b463818107c13933505d937519f3554225f537
 * - huxint/lyren, e7b5ffd867dcb6d50bc8d92801d640a1080db9b5
 */
import { requestJson, safeTotal, tracksFrom, unavailable } from './search-helpers.js';

import { BODIAN_SOURCE_ID, bodianSongURL, bodianCover } from '../public/catalog-sources.js';
export { BODIAN_SOURCE_ID, bodianSongURL, bodianCover };

const text = value => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 250) : '';

export function normalizeBodianTrack(row) {
  const sourceId = Number.isSafeInteger(row?.id) ? String(row.id) : row?.id;
  const sourceUrl = bodianSongURL(sourceId);
  // songName distinguishes a live performance or remix from the studio version.
  const title = text(row?.songName) || text(row?.name);
  const duration = row?.duration;
  if (!sourceUrl || !title || !Number.isSafeInteger(duration) || duration < 1 || duration > 86400) return null;
  const artists = Array.isArray(row.artists) ? row.artists.map(artist => text(artist?.name)).filter(Boolean).slice(0, 8) : [];
  return {
    id: `bodian:${sourceId}`, platform: 'bodian', sourceId, title,
    artist: artists.join(' / ').slice(0, 250) || text(row.artist) || '未知艺术家',
    album: text(row.album), duration,
    cover: bodianCover(row.albumPic) || bodianCover(row.albumPic120),
    sourceUrl,
  };
}

export async function searchBodian(query, limit, { fetchImpl = fetch, signal } = {}) {
  const params = new URLSearchParams({ keyword: query, pn: '0', rn: String(limit) });
  const result = await requestJson(`https://bd-api.kuwo.cn/api/search/music/list?${params}`, {
    fetchImpl, signal, headers: { plat: 'h5' },
  });
  if (result.code !== 200) throw unavailable();
  return bodianResults(result.data, limit);
}

export function bodianResults(data, limit) {
  const rows = data?.resultList;
  if (!Array.isArray(rows)) throw unavailable();
  return { tracks: tracksFrom(rows, normalizeBodianTrack, limit), total: safeTotal(data.total, rows.length) };
}
