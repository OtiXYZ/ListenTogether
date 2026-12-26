// The vendored provider parses public metadata. Canonical recording IDs,
// artwork policy and playback authorization remain with Tongpin.
import { search as searchMusicApi, playInfo } from './vendor/kugou-search.js';
import { requestJson, safeTotal, tracksFrom, unavailable } from './search-helpers.js';

import { ProviderError } from './music-providers.js';
import { KUGOU_SOURCE_ID, kugouSongURL, kugouCover, kugouStreamURL } from '../public/catalog-sources.js';
export { KUGOU_SOURCE_ID, kugouSongURL, kugouCover };

const clean = value => typeof value === 'string'
  ? value.replace(/<\/?em>/gi, '').replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 250) : '';

// The low two bits govern listening. Download price and download-only
// restrictions do not decide whether the platform allows ordinary listening.
// https://open.kugou.com/docs/open-player/android-sdk.md
export const openForListening = value => [0, 4, 8, 12].includes(value);
const validSize = size => Number.isSafeInteger(size) && size > 0 && size < 2 ** 31;
const validMix = id => typeof id === 'string' && /^[1-9]\d{0,19}$/.test(id);

export const kugouPartial = row => row.trans_param?.hash_offset || ['preview','trial','is_trial','free_part','is_free_part','is_preview',
  'hash_offset','en_url','en_hash','en_ekey','en_extname','en_filesize','is_encrypted','fail_process']
  .some(key => row[key] && row[key] !== '0' && !(key === 'fail_process' && Array.isArray(row[key]) && !row[key].length));

// Different provider endpoints use different names. Do not trust a matching
// first field when another field identifies a different recording.
export function matchesKugouMix(data, expected, required) {
  const ids = [data.album_audio_id, data.mixsongid, data.mixsong_id].filter(id => id != null && id !== '');
  return (!required || ids.length > 0)
    && ids.every(id => (Number.isSafeInteger(id) ? String(id) : id) === expected);
}

export function kugouCandidate(track, { account = false } = {}) {
  return track?.platform === 'kugou' && (!track.kugouRestricted || (account === true && track.kugouRestricted === true))
    && typeof track.sourceId === 'string' && KUGOU_SOURCE_ID.test(track.sourceId)
    && track.id === 'kugou:' + track.sourceId && validSize(track.kugouFileSize) && validMix(track.kugouMixId)
    && Number.isSafeInteger(track.duration) && track.duration > 0 && track.duration <= 86400;
}

export function normalizeKugouTrack(row) {
  // FileHash identifies the recording on the public song page. MixSongID,
  // Audioid and the alternate bitrate hashes belong to other ID spaces.
  const sourceId = typeof row?.FileHash === 'string' ? row.FileHash.toUpperCase() : '';
  const title = clean(row?.SongName);
  const duration = row?.Duration;
  if (!KUGOU_SOURCE_ID.test(sourceId) || !title || !Number.isSafeInteger(duration) || duration < 1 || duration > 86400) return null;
  const catalogId = id => Number.isSafeInteger(id) && id > 0 ? String(id) : validMix(id) ? id : '';
  const albumId = catalogId(row.AlbumID);
  const artists = (Array.isArray(row.Singers) ? row.Singers.slice(0, 8) : [])
    .map(singer => ({ id: catalogId(singer?.id), name: clean(singer?.name) })).filter(singer => singer.id && singer.name);
  return {
    id: `kugou:${sourceId}`, platform: 'kugou', sourceId,
    title, artist: clean(row.SingerName) || '未知艺术家', album: clean(row.AlbumName), duration,
    ...(albumId && { albumId }), ...(artists.length && { artists }),
    cover: kugouCover(row.AlbumImage) || kugouCover(row.Image) || kugouCover(row.trans_param?.union_cover),
    sourceUrl: kugouSongURL(sourceId),
  };
}

export async function searchKugou(query, limit, { signal, fetchImpl = fetch } = {}) {
  // The upstream search adapter emits rows in source order, without the
  // singer IDs and publish flag needed for navigating a specific recording.
  let rows;
  const result = await searchMusicApi(query, 1, limit, async (url, options) => {
    const response = await requestJson(url, { ...options, signal, fetchImpl });
    if (response.status !== 1 || (response.error_code !== undefined && response.error_code !== 0)
      || !Array.isArray(response.data?.lists)) throw unavailable();
    rows = response.data.lists;
    return response;
  });
  let index = 0;
  const tracks = tracksFrom(result.list, song => {
    const raw = rows[index++];
    const row = raw?.FileHash === song.id ? raw : undefined;
    const track = normalizeKugouTrack({
      FileHash: song.id, SongName: song.name, SingerName: clean(song.artistText) || song.artist.join(' / '),
      AlbumID: row?.AlbumID, Singers: row?.Singers,
      AlbumName: song.album, Duration: song.duration, AlbumImage: song.coverCandidates.map(kugouCover).find(Boolean),
    });
    // Only a later check for this listener can grant playback.
    const open = openForListening(song.privilege) && (song.privilegeType == null || song.privilegeType === 1);
    const restricted = row?.Publish === 1 && Number.isSafeInteger(song.privilege) && song.privilege >= 0 && song.privilege <= 15 && !open;
    if (track && !song.unpublished && (open || restricted) && validSize(song.fileSize) && validMix(song.mixSongId)) {
      track.kugouFileSize = song.fileSize;
      track.kugouMixId = song.mixSongId;
      if (restricted) track.kugouRestricted = true;
    }
    return track;
  }, limit);
  return { tracks, total: safeTotal(result.total, result.list.length) };
}

const unavailableRecording = () => new ProviderError('AUDIO_UNAVAILABLE',
  '酷狗未提供这版歌曲的完整播放权限，请选择其他版本。', 422);

// Anonymous, ordinary listening only. The server checks metadata but never
// downloads or redistributes audio. The listener opens the authorized CDN URL.
export async function resolveKugou(track, { signal, fetchImpl = fetch, now = Date.now } = {}) {
  if (!kugouCandidate(track)) throw unavailableRecording();
  let data;
  try {
    data = await playInfo(track.sourceId, (url, options) => requestJson(url, {
      ...options, signal, fetchImpl, timeoutMs: 5500,
    }));
  } catch (error) {
    if (error?.code === 'REQUEST_ABORTED') throw error;
    throw new ProviderError('PROVIDER_UNREACHABLE', '酷狗暂时无法连接，请稍后重试。', 502);
  }
  const sameHash = value => typeof value === 'string' && value.toUpperCase() === track.sourceId;
  const url = kugouStreamURL(data.url);
  if (!url || data.status !== 1 || data.errcode !== 0 || (data.error_code ?? 0) !== 0
    || data.pay_type !== 0 || data.fail_process !== 0 || !openForListening(data.privilege)
    || !openForListening(data['128privilege']) || kugouPartial(data) || data.extName !== 'mp3'
    || !sameHash(data.hash) || !sameHash(data.req_hash)
    || !data.album_audio_id || !matchesKugouMix(data, track.kugouMixId, true)
    || data.fileSize !== track.kugouFileSize || !Number.isSafeInteger(data.timeLength)
    || data.timeLength < 1 || Math.abs(data.timeLength - track.duration) > 3) throw unavailableRecording();

  const average = data.fileSize * 8 / data.timeLength / 1000;
  const bitrate = Number.isSafeInteger(data.bitRate) && data.bitRate > 0 && Math.abs(average - data.bitRate) < 5
    ? data.bitRate * 1000 : null;
  return {
    source: 'kugou', trackId: track.id, kind: 'full', url,
    quality: { label: '酷狗音乐', format: 'mp3', ...(bitrate && { bitrate }) },
    // Local refresh deadline, not a claim about the CDN's expiration time.
    expiresAt: now() + 60_000,
  };
}
