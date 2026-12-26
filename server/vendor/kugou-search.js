/**
 * SPDX-License-Identifier: Apache-2.0
 * Adapted from MoTeam-cn/Music-Api 0.2.0, src/provider/kugou.ts and
 * src/core/normalize.ts, at the following revision:
 * https://github.com/MoTeam-cn/Music-Api/tree/73878b9068c2026d7a039706f8f75dc375e90f18
 * See kugou-search.LICENSE.txt and kugou-search.NOTICE.txt.
 *
 * ListenTogether changes: extract song search and required helpers as JS,
 * inject the caller's bounded JSON transport, remove client identifiers,
 * cookies and availability guesses, bound text processing and keep alternate
 * artwork candidates at 400px for the caller's allowlist. Preserve original
 * IDs, durations, singer text and totals for strict validation.
 */
const SEARCH = 'https://songsearch.kugou.com/song_search_v2';

const ENTITIES = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
  '&nbsp;': ' ',
};

function str(value, fallback = '') {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  return fallback;
}

function list(value) {
  return Array.isArray(value) ? value : [];
}

function cleanText(value) {
  let out = str(value).slice(0, 2048).replace(/<[^>]*>/g, '');
  for (const [entity, char] of Object.entries(ENTITIES)) {
    out = out.split(entity).join(char);
  }
  return out.replace(/\s+/g, ' ').trim();
}

function splitArtists(value) {
  const raw = cleanText(value);
  if (raw === '') return [];
  return raw.split(/[、,，/&]/).map((s) => s.trim()).filter((s) => s.length > 0);
}

function splitFilename(value) {
  const raw = cleanText(value);
  const index = raw.indexOf(' - ');
  if (index < 0) return { artist: [], name: raw };
  return { artist: splitArtists(raw.slice(0, index)), name: raw.slice(index + 3) };
}

function imageUrl(value) {
  const raw = str(value);
  if (raw === '') return undefined;
  return raw.replace('{size}', '400');
}

function toSong(raw) {
  const filename = str(raw?.filename ?? raw?.FileName);
  const parsed = filename === '' ? { artist: [], name: '' } : splitFilename(filename);
  const coverCandidates = [
    raw?.AlbumImage, raw?.Image, raw?.trans_param?.union_cover, raw?.imgurl, raw?.img, raw?.album_img,
  ].map(imageUrl).filter(Boolean);
  return {
    source: 'kugou',
    id: raw?.FileHash,
    mixSongId: raw?.MixSongID,
    fileSize: raw?.FileSize,
    privilege: raw?.Privilege,
    privilegeType: raw?.PrivilegeType,
    unpublished: raw?.Publish === 0 || raw?.isPrepublish === 1,
    name: cleanText(raw?.SongName ?? raw?.songname ?? parsed.name),
    artistText: raw?.SingerName,
    artist: parsed.artist.length > 0 ? parsed.artist : splitArtists(raw?.SingerName ?? raw?.singername),
    album: cleanText(raw?.AlbumName ?? raw?.album_name),
    albumId: str(raw?.AlbumID ?? raw?.album_id) || undefined,
    duration: raw?.Duration,
    cover: coverCandidates[0],
    coverCandidates,
  };
}

export async function search(q, page, size, requestJson) {
  const params = new URLSearchParams({
    keyword: q,
    page: String(page),
    pagesize: String(size),
    platform: 'WebFilter',
    iscorrection: '1',
    privilege_filter: '0',
    filter: '10',
    area_code: '1',
  });
  const data = await requestJson(SEARCH + '?' + params.toString(), { headers: {} });
  const songs = list(data?.data?.lists).slice(0, 100).map(toSong);
  return { page, size, total: data?.data?.total ?? null, failed: [], list: songs };
}

// Adapted from the same provider's song() and url(). Use one HTTPS metadata
// request and pass the original rights and recording fields to the caller.
export async function playInfo(id, requestJson) {
  const endpoint = 'https://m.kugou.com/app/i/getSongInfo.php?cmd=playInfo&hash=';
  return requestJson(endpoint + encodeURIComponent(id), { headers: { Referer: 'https://www.kugou.com/' } });
}
