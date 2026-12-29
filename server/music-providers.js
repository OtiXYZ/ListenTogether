/**
 * Public metadata and URL adapters for the platforms' own web endpoints.
 * These undocumented endpoints may change or limit anonymous access. We never
 * invent a playable CDN URL or relay audio bytes. A public outer route is only
 * a client-check candidate, never server-confirmed complete audio. An explicitly configured account
 * cookie is sent only to that platform's HTTPS metadata endpoints.
 * A returned URL is loaded directly by the user's HTMLAudioElement.
 */
import { catalogSource } from '../public/catalog-sources.js';
import { loudnessGain } from '../public/loudness.js';
import { MAX_IMPORT_TRACKS } from '../public/playlist-organization.js';
import { importKugouPlaylist, kugouPlaylistID, kugouPlaylistLink, KUGOU_PLAYLIST_HOSTS } from './kugou-playlist.js';

export { MAX_IMPORT_TRACKS };
export const MAX_QQ_IMPORT_TRACKS = MAX_IMPORT_TRACKS;
export const MAX_MUSIC_PAGE_TRACKS = 500;
const NETEASE_INITIAL_TRACKS = 500;
const NETEASE_DETAIL_BATCH_SIZE = 100;
const NETEASE_DETAIL_CONCURRENCY = 3;
const QQ_IMPORT_PAGE_SIZE = 100;
const QQ_IMPORT_PAGE_LIMIT = Math.ceil(MAX_QQ_IMPORT_TRACKS / (QQ_IMPORT_PAGE_SIZE - 1));
const QQ_IMPORT_PAGING_TIMEOUT_MS = 20000;
const MAX_BODY_BYTES = 8 * 1024 * 1024;
const MAX_REDIRECTS = 4;
const REQUEST_TIMEOUT_MS = 14000;
const NETEASE_PUBLIC_MEDIA_TIMEOUT_MS = 2500;
const MEMBERSHIP_TIMEOUT_MS = 5000;
const MEMBERSHIP_BODY_LIMIT = 64 * 1024;
const LINK_HOSTS = new Set([
  ...KUGOU_PLAYLIST_HOSTS,
  'music.163.com', 'y.music.163.com', 'm.music.163.com', '163cn.tv', 'www.163cn.tv',
  'y.qq.com', 'i.y.qq.com', 'i2.y.qq.com', 'c.y.qq.com', 'c6.y.qq.com', 'c7.y.qq.com', 'c8.y.qq.com',
]);
const SHORT_HOSTS = new Set(['163cn.tv', 'www.163cn.tv', 'c.y.qq.com', 'c6.y.qq.com', 'c7.y.qq.com', 'c8.y.qq.com']);
const BILIBILI_ARTWORK_HOSTS = new Set(['i0.hdslb.com', 'i1.hdslb.com', 'i2.hdslb.com']);
const numericId = value => typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value);
const qqAlbumCover = id => qqSongId(id) ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${id}.jpg` : '';
const qqSongId = value => typeof value === 'string' && /^[A-Za-z0-9]{10,24}$/.test(value);
const safeText = (value, max = 250) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, max).trim() : '';
const number = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;

export class ProviderError extends Error {
  constructor(code, message, status = 422) {
    super(message);
    this.name = 'ProviderError';
    this.code = code;
    this.status = status;
    this.publicMessage = message;
  }
}

const QUALITY_CHOICES = new Set(['auto', 'standard', 'high', 'lossless', 'hires']);
export function parseRequestedQuality(value = 'auto') {
  if (!QUALITY_CHOICES.has(value)) throw new ProviderError('INVALID_AUDIO_QUALITY', '请选择有效的音质。', 400);
  return value;
}
const audioRank = quality => quality.lossless
  ? quality.level === 'jymaster' ? 5 : quality.level === 'hires' ? 4 : 3
  : quality.bitrate >= 256_000 ? 2 : quality.bitrate >= 128_000 ? 1 : 0;
const targetRank = quality => ({ auto: 3, standard: 1, high: 2, lossless: 3, hires: 4 })[quality];
function requestedPlayback(playback, requestedQuality, desiredRank = targetRank(requestedQuality)) {
  const limited = audioRank(playback.quality) < desiredRank;
  return {
    ...playback, requestedQuality, qualityLimited: limited,
    fallbackReason: playback.kind !== 'full' ? '平台暂未提供这首歌的完整播放权限。'
      : limited ? '平台未提供所选音质的完整音源，已使用可用的完整音源。' : null,
  };
}
const sourceExpiry = value => {
  // An absent lifetime is unknown, not permission to invent a cache deadline.
  if (!['number', 'string'].includes(typeof value) || (typeof value === 'string' && !value.trim())) return null;
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds > 0 ? Date.now() + Math.min(3600, seconds) * 1000 : null;
};

function linkUrl(input) {
  if (typeof input !== 'string' || input.length > 4096) throw new ProviderError('INVALID_PLAYLIST_LINK', '请粘贴网易云、QQ 音乐或酷狗的歌单链接。', 400);
  const raw = input.trim();
  const match = raw.match(/https?:\/\/[^\s<>"'，。]+/i);
  let url;
  try { url = new URL(match?.[0].replace(/[。！、）】》」』)\]]+$/u, '') ?? raw); }
  catch { throw new ProviderError('INVALID_PLAYLIST_LINK', '无法识别链接，请复制完整的歌单分享链接。', 400); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || (url.port && url.port !== '443' && url.port !== '80') || !LINK_HOSTS.has(url.hostname)) {
    throw new ProviderError('UNSUPPORTED_PLAYLIST_HOST', '仅支持网易云音乐、QQ 音乐和酷狗官方歌单链接。', 400);
  }
  // Official historic links may be HTTP. Every request leaving this adapter is HTTPS.
  url.protocol = 'https:';
  url.port = '';
  return url;
}

/** Parse canonical links synchronously; short links are handled by resolvePlaylistInput. */
export function parsePlaylistLink(input) {
  const value = typeof input === 'string' ? input.trim() : '';
  if (value.startsWith('kugou:') && kugouPlaylistID(value.slice(6))) return { platform: 'kugou', id: value.slice(6) };
  const tagged = typeof input === 'string' ? input.trim().match(/^(netease|qq):([1-9]\d{0,19})$/) : null;
  if (tagged) return { platform: tagged[1], id: tagged[2] };
  const url = linkUrl(input);
  if (KUGOU_PLAYLIST_HOSTS.has(url.hostname)) return kugouPlaylistLink(url);
  if (url.hostname.endsWith('music.163.com')) {
    const hashRoute = url.hash.replace(/^#/, '');
    const route = hashRoute.startsWith('/') ? new URL(hashRoute, url.origin) : url;
    const id = route.searchParams.get('id');
    if (/\/(?:m\/)?playlist(?:\/|$)/i.test(route.pathname) && numericId(id)) return { platform: 'netease', id };
  } else if (['y.qq.com', 'i.y.qq.com', 'i2.y.qq.com'].includes(url.hostname)) {
    const routeId = url.pathname.match(/\/playlist\/(\d+)(?:\.html)?(?:\/|$)/i)?.[1];
    const queryId = url.searchParams.get('id') || url.searchParams.get('disstid');
    const id = routeId || (/taoge|playlist/i.test(url.pathname) ? queryId : null);
    if (numericId(id)) return { platform: 'qq', id };
  }
  if (SHORT_HOSTS.has(url.hostname)) throw new ProviderError('SHORT_PLAYLIST_LINK', '需要展开歌单分享短链接。', 400);
  throw new ProviderError('INVALID_PLAYLIST_LINK', '这是音乐平台链接，但不是可识别的歌单链接。', 400);
}

export function normalizePlaylistImportInput(input) {
  try {
    const { platform, id } = parsePlaylistLink(input);
    return `${platform}:${id}`;
  } catch (error) {
    if (error.code !== 'SHORT_PLAYLIST_LINK') throw error;
    const url = linkUrl(input);
    if (KUGOU_PLAYLIST_HOSTS.has(url.hostname)) return url.origin + url.pathname;
    return url.href;
  }
}

export async function timedFetch(url, { fetchImpl = fetch, signal, method = 'GET', headers = {}, body } = {}) {
  const controller = new AbortController();
  const aborted = () => controller.abort(signal?.reason);
  if (signal?.aborted) aborted(); else signal?.addEventListener('abort', aborted, { once: true });
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetchImpl(url, {
      method, redirect: 'manual', signal: controller.signal, ...(body === undefined ? {} : { body }),
      headers: { 'Accept': 'application/json, text/plain, */*', 'User-Agent': 'Mozilla/5.0', ...headers },
    });
  } catch (error) {
    if (signal?.aborted) throw new ProviderError('REQUEST_ABORTED', '请求已取消。', 499);
    throw new ProviderError('PROVIDER_UNREACHABLE', '音乐平台暂时无法连接，请稍后再试。', 502);
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', aborted);
  }
}

export async function responseText(response, { signal, maxBytes = MAX_BODY_BYTES } = {}) {
  if (Number(response.headers.get('content-length')) > maxBytes) {
    void response.body?.cancel().catch(() => {});
    throw new ProviderError('PROVIDER_RESPONSE_TOO_LARGE', '歌单响应过大，请换一个较小的歌单。', 502);
  }
  if (!response.body?.getReader) {
    const text = await response.text();
    if (text.length > maxBytes) throw new ProviderError('PROVIDER_RESPONSE_TOO_LARGE', '歌单响应过大。', 502);
    return text;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let expired = false;
  const timeout = setTimeout(() => {
    expired = true;
    reader.cancel().catch(() => {});
  }, REQUEST_TIMEOUT_MS);
  const abort = () => { reader.cancel().catch(() => {}); };
  if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, { once: true });
  let bytes = 0;
  let text = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (signal?.aborted) throw new ProviderError('REQUEST_ABORTED', '请求已取消。', 499);
      if (expired) throw new ProviderError('PROVIDER_UNREACHABLE', '音乐平台响应超时，请稍后再试。', 502);
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        throw new ProviderError('PROVIDER_RESPONSE_TOO_LARGE', '歌单响应过大。', 502);
      }
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
  }
}

export async function jsonRequest(url, options) {
  const response = await timedFetch(url, options);
  if (!response.ok) {
    response.body?.cancel?.().catch(() => {});
    throw new ProviderError('PROVIDER_HTTP_ERROR', '音乐平台拒绝了这次请求，请稍后再试。', 502);
  }
  try { return JSON.parse(await responseText(response, options)); }
  catch (error) {
    if (error instanceof ProviderError) throw error;
    throw new ProviderError('PROVIDER_INVALID_RESPONSE', '音乐平台返回了无法识别的数据。', 502);
  }
}

/** Only official, bounded redirect chains; never follows arbitrary destinations. */
export async function resolvePlaylistInput(input, options = {}) {
  try { return parsePlaylistLink(input); }
  catch (error) { if (error.code !== 'SHORT_PLAYLIST_LINK') throw error; }
  let current = linkUrl(input);
  const kugou = KUGOU_PLAYLIST_HOSTS.has(current.hostname);
  for (let hop = 0; hop < MAX_REDIRECTS; hop++) {
    const response = await timedFetch(kugou ? current.origin + current.pathname : current.href, {
      ...options, headers: { Referer: kugou ? 'https://www.kugou.com/' : current.hostname.includes('163') ? 'https://music.163.com/' : 'https://y.qq.com/' },
    });
    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location) {
      response.body?.cancel?.().catch(() => {});
      let next;
      try { next = new URL(location, current); }
      catch { throw new ProviderError('SHORT_LINK_UNRESOLVED', '分享地址无效，请重新复制歌单链接。'); }
      if (kugou !== KUGOU_PLAYLIST_HOSTS.has(next.hostname)) throw new ProviderError('UNSUPPORTED_PLAYLIST_HOST', '歌单链接跳转到了其他平台。', 400);
      current = linkUrl(next.href);
      try { return parsePlaylistLink(current.href); }
      catch (error) { if (error.code !== 'SHORT_PLAYLIST_LINK') throw error; }
      continue;
    }
    // Some official share links return a small page containing their canonical URL.
    if (response.ok && !kugou) {
      const html = await responseText(response, options);
      const matches = html.match(/https?:\/\/[^\s<>"']+(?:playlist|taoge)[^\s<>"']*/gi) || [];
      for (const match of matches.slice(0, 8)) {
        try { return parsePlaylistLink(match.replace(/&amp;/g, '&')); } catch { /* Ignore unrelated URLs. */ }
      }
    } else response.body?.cancel?.().catch(() => {});
    throw new ProviderError('SHORT_LINK_UNRESOLVED', '平台短链接无法展开，请在浏览器打开后复制完整歌单地址。', 422);
  }
  throw new ProviderError('TOO_MANY_REDIRECTS', '歌单短链接跳转过多，请复制完整歌单地址。', 422);
}

function imageUrl(value, platform) {
  if (typeof value !== 'string' || value.length > 2048) return '';
  try {
    const url = new URL(value);
    const allowed = platform === 'netease' ? url.hostname.endsWith('.music.126.net') : ['y.gtimg.cn', 'y.qq.com', 'qpic.y.qq.com'].includes(url.hostname);
    if (!allowed || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port) return '';
    url.protocol = 'https:';
    return url.href;
  } catch { return ''; }
}

// Only stable source IDs and display metadata can enter the catalog browser.
export function normalizeCatalogItem(row, platform, kind) {
  if (!row || !['artist', 'album'].includes(kind) || !['qq', 'netease'].includes(platform)) return null;
  const qq = platform === 'qq';
  const id = qq ? row.mid : String(row.id);
  const title = safeText(row.name);
  if (!title || !(qq ? qqSongId(id) : numericId(id))) return null;
  const album = kind === 'album';
  const artist = qq ? row.singer : row.artist?.name;
  const cover = qq ? imageUrl(row.pic, platform) || (album ? qqAlbumCover(id) : '')
    : imageUrl(row.picUrl || row.img1v1Url, platform);
  return { platform, id, title, subtitle: album ? safeText(artist) : '', cover };
}

function providerArtists(rows, platform) {
  const artists = rows.flatMap(row => {
    const id = String(platform === 'qq' ? row?.mid : row?.id);
    const name = safeText(row?.name);
    const valid = (platform === 'qq' ? qqSongId : numericId)(id);
    return name && valid ? [{ id, name }] : [];
  }).slice(0, 8);
  return artists.length ? { artists } : {};
}

function recordingCode(value) {
  const isrc = typeof value === 'string' ? value.toUpperCase().replaceAll('-', '') : '';
  return /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(isrc) ? { isrc } : {};
}

function releaseInfo(year, trackNumber) {
  return {
    ...(Number.isInteger(year) && year >= 1000 && year <= 9999 ? { releaseYear: year } : {}),
    ...(Number.isInteger(trackNumber) && trackNumber > 0 && trackNumber <= 9999 ? { trackNumber } : {}),
  };
}

export function normalizeNetEaseTrack(raw) {
  if (!numericId(String(raw?.id ?? ''))) return null;
  const sourceId = String(raw.id);
  const album = raw.al || raw.album || {};
  const singers = Array.isArray(raw.ar) ? raw.ar : Array.isArray(raw.artists) ? raw.artists : [];
  const vip = neteaseTrackVip(raw.fee ?? raw.privilege?.fee);
  const milliseconds = number(raw.dt) > 0 ? number(raw.dt) : number(raw.duration);
  return {
    id: `netease:${sourceId}`, platform: 'netease', sourceId,
    ...recordingCode(raw.isrc),
    // Release dates at midnight in China can fall on the previous UTC day.
    ...releaseInfo(Number.isSafeInteger(raw.publishTime) && raw.publishTime !== 0
      ? new Date(raw.publishTime + 8 * 3600000).getUTCFullYear() : null, raw.no),
    title: safeText(raw.name) || '未命名歌曲',
    artist: singers.map(singer => safeText(singer?.name)).filter(Boolean).join(' / ') || '未知艺术家',
    album: safeText(album.name),
    ...(numericId(String(album.id)) ? { albumId: String(album.id) } : {}),
    ...providerArtists(singers, 'netease'),
    duration: Math.max(0, milliseconds / 1000),
    cover: imageUrl(album.picUrl, 'netease') || imageUrl(raw.picUrl, 'netease'),
    sourceUrl: `https://music.163.com/#/song?id=${sourceId}`,
    ...(vip === undefined ? {} : { vip }),
  };
}

export function neteaseSongDetailsURL(ids) {
  const query = new URLSearchParams({ c: JSON.stringify(ids.map(id => ({ id }))) });
  return `https://music.163.com/api/v3/song/detail?${query}`;
}

function neteaseTrackVip(fee) {
  // Fee 4 is a separate album purchase and fee 8 allows free standard playback.
  return [0, 1, 4, 8].includes(fee) ? fee === 1 : undefined;
}

function qqTrackVip(pay) {
  // Some playlist payloads stringify the two flags. This is display metadata
  // only. Never coerce fields on a playback authorization.
  const flag = value => value === '1' ? 1 : value === '0' ? 0 : value;
  const playback = flag(pay?.pay_play ?? pay?.payplay);
  const subscription = flag(pay?.pay_month ?? pay?.paytrackmouth);
  if (playback === 0 || subscription === 0) return false;
  if (playback === 1 && subscription === 1) return true;
}

// Refresh an old playlist by exact recording ID. The public track-info call
// contains no account or playback material and never resolves an audio URL.
export async function qqTrackBadges(ids, { signal, fetchImpl } = {}) {
  const mids = ids.map(id => id.slice(3));
  const timeout = AbortSignal.timeout(4500);
  const result = await jsonRequest('https://u.y.qq.com/cgi-bin/musicu.fcg', {
    fetchImpl, signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    method: 'POST', maxBytes: 1024 * 1024,
    headers: { Referer: 'https://y.qq.com/', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      comm: { ct: 24, cv: 0 },
      req_0: { module: 'music.trackInfo.UniformRuleCtrl', method: 'CgiGetTrackInfo',
        param: { mids, types: mids.map(() => 0) } },
    }),
  });
  const rows = result?.req_0?.data?.tracks;
  const flags = new Map();
  if (result?.code !== 0 || result.req_0?.code !== 0 || !Array.isArray(rows)) return flags;
  for (const row of rows) {
    if (!mids.includes(row?.mid)) continue;
    const vip = qqTrackVip(row.pay);
    const id = `qq:${row.mid}`;
    if (typeof vip === 'boolean' && flags.get(id) !== true) flags.set(id, vip);
  }
  return flags;
}

export function normalizeQQTrack(raw) {
  const song = raw?.songInfo || raw;
  const sourceId = song?.songmid || song?.mid;
  if (!qqSongId(sourceId)) return null;
  const album = song.album || {};
  const outerMid = raw?.songmid || raw?.mid;
  const vip = qqTrackVip(song.pay) ?? (!outerMid || outerMid === sourceId ? qqTrackVip(raw?.pay) : undefined);
  const albumMid = song.albummid || album.mid;
  const cover = qqAlbumCover(albumMid);
  return {
    id: `qq:${sourceId}`, platform: 'qq', sourceId,
    ...recordingCode(song.isrc),
    ...releaseInfo(Number(/^(\d{4})-\d{2}-\d{2}$/.exec(song.time_public)?.[1]), song.index_album),
    title: safeText(song.songname || song.title || song.name) || '未命名歌曲',
    artist: (Array.isArray(song.singer) ? song.singer : []).map(singer => safeText(singer?.name)).filter(Boolean).join(' / ') || '未知艺术家',
    album: safeText(song.albumname || album.name),
    ...(qqSongId(albumMid) ? { albumId: albumMid } : {}),
    ...providerArtists(Array.isArray(song.singer) ? song.singer : [], 'qq'),
    duration: Math.max(0, Math.round(number(song.interval))),
    cover, sourceUrl: `https://y.qq.com/n/ryqq/songDetail/${sourceId}`,
    ...(vip === undefined ? {} : { vip }),
  };
}

function uniqueTracks(tracks) {
  const seen = new Map();
  for (const track of tracks) {
    if (!track) continue;
    const previous = seen.get(track.id);
    if (!previous) seen.set(track.id, track);
    else if (track.platform === 'qq' && track.vip === true) previous.vip = true;
  }
  return [...seen.values()];
}

async function fillNetEaseDetails(missing, byId, options) {
  // Fetch a few batches at a time to fit the open-time refresh deadline.
  for (let offset = 0; offset < missing.length;) {
    const requests = [];
    while (offset < missing.length && requests.length < NETEASE_DETAIL_CONCURRENCY) {
      const ids = missing.slice(offset, offset + NETEASE_DETAIL_BATCH_SIZE);
      offset += ids.length;
      requests.push(jsonRequest(neteaseSongDetailsURL(ids), options));
    }
    const results = await Promise.allSettled(requests);
    if (options.signal?.aborted) throw new ProviderError('REQUEST_ABORTED', '请求已取消。', 499);
    // Keep only the successful prefix when a batch fails, regardless of completion order.
    for (const result of results) {
      if (result.status === 'rejected' || !Array.isArray(result.value?.songs)) return;
      for (const track of result.value.songs) if (track?.id) byId.set(String(track.id), track);
    }
  }
}

async function importNetEase(id, options) {
  const headers = { Referer: 'https://music.163.com/' };
  // Keep the initial response small. trackIds gives the order even when only a few tracks are embedded.
  const data = await jsonRequest(`https://music.163.com/api/v6/playlist/detail?id=${id}&n=${NETEASE_INITIAL_TRACKS}&s=0`, { ...options, headers });
  const playlist = data.playlist || data.result;
  if (data.code !== 200 || !playlist || (playlist.id != null && String(playlist.id) !== id)
    || (playlist.privacy != null && Number(playlist.privacy) !== 0)) {
    throw new ProviderError('PLAYLIST_UNAVAILABLE', '网易云歌单不存在、未公开或暂时无法访问。');
  }
  const rawTracks = Array.isArray(playlist.tracks) ? playlist.tracks : [];
  const rawTrackIds = Array.isArray(playlist.trackIds) ? playlist.trackIds : [];
  const source = rawTrackIds.length ? rawTrackIds : rawTracks;
  const desired = source.map(track => String(track?.id ?? '')).filter(numericId).slice(0, MAX_IMPORT_TRACKS);
  const byId = new Map(rawTracks.filter(Boolean).map(track => [String(track.id), track]));
  const missing = desired.filter(trackId => !byId.has(trackId));
  await fillNetEaseDetails(missing, byId, { ...options, headers });
  const ordered = desired.length ? desired.map(trackId => byId.get(trackId)).filter(Boolean) : rawTracks.slice(0, MAX_IMPORT_TRACKS);
  const tracks = uniqueTracks(ordered.map(normalizeNetEaseTrack));
  const total = Math.max(number(playlist.trackCount), rawTrackIds.length, rawTracks.length);
  const partial = tracks.length < total;
  if (!tracks.length && total > 0) throw new ProviderError('PLAYLIST_TRACKS_UNAVAILABLE', '网易云未返回可导入的歌曲，歌单可能需要平台登录。');
  return {
    platform: 'netease', id, title: safeText(playlist.name) || '网易云歌单',
    ...(total === 0 && [0, '0'].includes(playlist.trackCount) && !rawTracks.length && !rawTrackIds.length
      && (Array.isArray(playlist.tracks) || Array.isArray(playlist.trackIds)) ? { emptyConfirmed: true } : {}),
    cover: imageUrl(playlist.coverImgUrl, 'netease'), tracks, total, partial,
    notes: partial ? [`已导入网易云的 ${tracks.length} / ${total} 首歌曲。${total > MAX_IMPORT_TRACKS ? `每张歌单最多导入 ${MAX_IMPORT_TRACKS} 首。` : '可稍后重新导入未读取的歌曲。'}`] : [],
  };
}

async function readQQPlaylistPages(id, prefix, total, options) {
  const tracks = [...prefix];
  const disstid = Number(id);
  if (!Number.isSafeInteger(disstid)) return { tracks, total };
  const seen = new Map(tracks.map(track => [track.id, track]));
  // Overlap each page by one track to detect a changed playlist or ignored offset.
  let anchor = tracks.at(-1);
  let offset = Math.max(0, tracks.length - 1);
  let detail;
  const deadline = AbortSignal.timeout(QQ_IMPORT_PAGING_TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
  for (let page = 0; page < QQ_IMPORT_PAGE_LIMIT && offset < MAX_QQ_IMPORT_TRACKS - 1; page++) {
    const length = Math.min(QQ_IMPORT_PAGE_SIZE, MAX_QQ_IMPORT_TRACKS - offset);
    const body = JSON.stringify({
      comm: { ct: 24, cv: 4747474, platform: 'yqq.json', uin: '0', g_tk: 5381, format: 'json' },
      req_0: {
        module: 'music.srfDissInfo.DissInfo', method: 'CgiGetDiss',
        param: { disstid, song_begin: offset, song_num: length, tag: true, userinfo: true, orderlist: true },
      },
    });
    let result;
    try {
      result = await jsonRequest('https://u.y.qq.com/cgi-bin/musicu.fcg', {
        ...options, signal, method: 'POST', body, headers: { Referer: 'https://y.qq.com/', 'Content-Type': 'application/json' },
      });
    } catch (error) {
      if (options.signal?.aborted) throw error;
      break;
    }
    const data = result?.req_0?.data;
    if (result?.code !== 0 || result.req_0?.code !== 0 || data?.code !== 0 || !Array.isArray(data.songlist)) break;
    if (data.dirinfo?.id !== undefined && String(data.dirinfo.id) !== id) break;
    detail ??= data.dirinfo;
    const songs = data.songlist.slice(0, length).map(normalizeQQTrack);
    if (anchor && songs[0]?.id !== anchor.id) break;
    const hasMore = data.hasmore === 1 || data.hasmore === true;
    const end = offset + songs.length;
    total = Math.max(total, number(data.total_song_num ?? data.dirinfo?.songnum), end + Number(hasMore));
    const previousLength = tracks.length;
    for (const track of songs) {
      if (!track) continue;
      const previous = seen.get(track.id);
      if (!previous) {
        seen.set(track.id, track);
        tracks.push(track);
      } else if (track.vip === true) previous.vip = true;
    }
    anchor = songs.at(-1);
    if (tracks.length === previousLength || !anchor || data.hasmore === 0 || data.hasmore === false || (!hasMore && end >= total)) break;
    offset = end - 1;
  }
  return { detail, tracks, total };
}

async function importQQ(id, options) {
  const query = new URLSearchParams({ type: '1', json: '1', utf8: '1', onlysong: '0', disstid: id, format: 'json', g_tk: '5381', loginUin: '0', hostUin: '0', inCharset: 'utf8', outCharset: 'utf-8', notice: '0', platform: 'yqq.json', needNewCode: '0' });
  let playlist, legacyError;
  try {
    const data = await jsonRequest(`https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg?${query}`, { ...options, headers: { Referer: 'https://y.qq.com/' } });
    if (data?.code !== 0 || !data.cdlist?.[0]) throw new ProviderError('PLAYLIST_UNAVAILABLE', 'QQ 音乐歌单不存在、未公开或暂时无法访问。');
    const detail = data.cdlist[0];
    if (detail.disstid != null && String(detail.disstid) !== id) {
      throw new ProviderError('PLAYLIST_UNAVAILABLE', 'QQ 音乐返回了其他歌单，请稍后再试。');
    }
    playlist = detail;
  } catch (error) {
    if (options.signal?.aborted || error.code === 'REQUEST_ABORTED') throw error;
    legacyError = error;
  }
  const rawTracks = Array.isArray(playlist?.songlist) ? playlist.songlist : [];
  let tracks = uniqueTracks(rawTracks.slice(0, MAX_QQ_IMPORT_TRACKS).map(normalizeQQTrack));
  let total = Math.max(number(playlist?.total_song_num ?? playlist?.songnum), rawTracks.length);
  let detail;
  if (!playlist || tracks.length < Math.min(total, MAX_QQ_IMPORT_TRACKS)) {
    const prefix = tracks.length === rawTracks.length ? tracks : [];
    const paged = await readQQPlaylistPages(id, prefix, total, options);
    if (!playlist && !paged.detail && !paged.tracks.length) throw legacyError;
    detail = paged.detail;
    total = paged.total;
    if (paged.tracks.length > tracks.length) tracks = paged.tracks;
  }
  const partial = tracks.length < total;
  if (!tracks.length && total > 0) throw new ProviderError('PLAYLIST_TRACKS_UNAVAILABLE', 'QQ 音乐未返回可导入的歌曲，歌单可能需要平台登录。');
  const notes = [];
  if (partial) notes.push(`已导入 QQ 音乐的 ${tracks.length} / ${total} 首歌曲。${total > MAX_QQ_IMPORT_TRACKS ? `单次最多 ${MAX_QQ_IMPORT_TRACKS} 首。` : '可稍后重新导入未读取的歌曲。'}`);
  return {
    platform: 'qq', id, title: safeText(playlist?.dissname || detail?.title) || 'QQ 音乐歌单',
    ...(total === 0 && Array.isArray(playlist?.songlist) && !rawTracks.length
      && [0, '0'].includes(playlist.total_song_num ?? playlist.songnum) ? { emptyConfirmed: true } : {}),
    cover: imageUrl(playlist?.logo || detail?.picurl, 'qq'), tracks, total, partial, notes,
  };
}

export async function importPlaylist(input, options = {}) {
  const { platform, id } = await resolvePlaylistInput(input, options);
  if (platform === 'kugou') return importKugouPlaylist(id, options);
  return platform === 'netease' ? importNetEase(id, options) : importQQ(id, options);
}

const yrcWordTag = /\(\d+,\d+,\d+\)/g;
const yrcTimedWord = /\(\d+,\d+,\d+\)[^\S\n]*[^\s(]/;

function yrcLineTimeline(source) {
  const lines = [];
  for (const line of source.split('\n')) {
    const match = line.match(/^\[(\d+),\d+\](.*)$/);
    if (!match || !yrcTimedWord.test(match[2])) continue;
    const milliseconds = Number(match[1]);
    if (!Number.isSafeInteger(milliseconds) || milliseconds >= 60_000_000) continue;
    const minutes = String(Math.floor(milliseconds / 60_000)).padStart(2, '0');
    const seconds = String(Math.floor(milliseconds / 1000) % 60).padStart(2, '0');
    const fraction = String(milliseconds % 1000).padStart(3, '0');
    lines.push('[' + minutes + ':' + seconds + '.' + fraction + ']' + match[2].replace(yrcWordTag, '').trim());
  }
  return lines.join('\n');
}

/** Public lyrics with optional native word timing. */
export async function fetchLyrics(track, options = {}) {
  if (track?.platform === 'kugou' && typeof options.callKugou === 'function') {
    const { fetchKugouLyrics } = await import('./kugou-lyrics.js');
    return fetchKugouLyrics(track, options);
  }
  if (catalogSource(track?.platform)) return { lrc: '', translation: '', instrumental: false };
  if (track?.platform === 'bilibili') return { lrc: '', translation: '', instrumental: true };
  if (!track || !['netease', 'qq'].includes(track.platform)) throw new ProviderError('INVALID_TRACK', '不支持的音乐平台。', 400);
  const sourceId = String(track.sourceId ?? '');
  let rawLrc, rawTranslation, rawYrc, noLyric;
  if (track.platform === 'netease') {
    if (!numericId(sourceId)) throw new ProviderError('INVALID_TRACK', '网易云歌曲标识无效。', 400);
    const query = new URLSearchParams({ id: sourceId, lv: '-1', kv: '-1', tv: '-1', yv: '-1' });
    const data = await jsonRequest(`https://music.163.com/api/song/lyric?${query}`, { ...options, headers: { Referer: 'https://music.163.com/' } });
    if (data.code !== 200) throw new ProviderError('LYRICS_UNAVAILABLE', '平台暂时未能提供这首歌的歌词，请稍后重试。');
    rawLrc = data.lrc?.lyric;
    rawTranslation = data.tlyric?.lyric;
    rawYrc = data.yrc?.lyric;
    noLyric = data.nolyric === true;
  } else {
    if (!qqSongId(sourceId)) throw new ProviderError('INVALID_TRACK', 'QQ 音乐歌曲标识无效。', 400);
    const query = new URLSearchParams({ songmid: sourceId, format: 'json', nobase64: '1' });
    const data = await jsonRequest(`https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?${query}`, { ...options, headers: { Referer: 'https://y.qq.com/' } });
    if (data.code !== 0) throw new ProviderError('LYRICS_UNAVAILABLE', '平台暂时未能提供这首歌的歌词，请稍后重试。');
    // QQ's plain-text response can still contain XML numeric/name entities.
    const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
    const decode = value => typeof value === 'string' ? value.slice(0, 256_000).replace(/&#(?:x([a-f\d]+)|(\d+));|&(amp|lt|gt|quot|apos);/gi, (match, hex, decimal, name) => {
      if (name) return entities[name.toLowerCase()];
      const point = parseInt(hex || decimal, hex ? 16 : 10);
      return point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : '\ufffd';
    }) : '';
    rawLrc = decode(data.lyric);
    rawTranslation = decode(data.trans);
  }
  // Preserve line breaks and timing tags; bound individual lyric fields as well as the HTTP response.
  const lyricText = value => typeof value === 'string' ? value.slice(0, 256_000).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '') : '';
  const lrc = lyricText(rawLrc);
  const instrumental = noLyric || /^\s*(?:\[[^\]\n]+\]\s*)*(?:纯音乐|此歌曲为没有填词的纯音乐)[，,]?\s*请(?:您)?欣赏\s*$/.test(lrc);
  if (instrumental) return { lrc: '', translation: '', instrumental: true };
  const yrc = lyricText(rawYrc).replace(/^\uFEFF/, '');
  const derivedLrc = yrcLineTimeline(yrc);
  const wordLyrics = derivedLrc ? { format: 'yrc', text: yrc } : undefined;
  return { lrc: lrc.trim() ? lrc : derivedLrc, translation: lyricText(rawTranslation), instrumental: false, ...(wordLyrics && { wordLyrics }) };
}

/** Small official-cover proxy for track displays and canvas sampling; never accepts a caller URL. */
export async function fetchArtwork(track, { fetchImpl = fetch, signal } = {}) {
  const limit = 2 * 1024 * 1024;
  const types = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif']);
  const bilibili = track?.platform === 'bilibili';
  const catalog = catalogSource(track?.platform);
  if (catalog && (!catalog.id.test(track.sourceId) || track.id !== `${track.platform}:${track.sourceId}`)) {
    throw new ProviderError('INVALID_ARTWORK_URL', '这首歌暂时没有可用的封面。');
  }
  const sourceId = track?.sourceId;
  if (bilibili) {
    const { BILIBILI_SOURCE_ID } = await import('./bilibili.js');
    if (typeof sourceId !== 'string' || !BILIBILI_SOURCE_ID.test(sourceId) || track.id !== `bilibili:${sourceId}`) {
      throw new ProviderError('INVALID_ARTWORK_URL', '这首歌暂时没有可用的封面。');
    }
  }
  const validURL = value => {
    let url;
    try { url = new URL(value); } catch { throw new ProviderError('INVALID_ARTWORK_URL', '这首歌暂时没有可用的封面。'); }
    const host = url.hostname;
    const allowedHost = catalog ? Boolean(catalog.cover(url.href)) : bilibili ? BILIBILI_ARTWORK_HOSTS.has(host)
      : host === 'music.126.net' || host.endsWith('.music.126.net') || host === 'y.gtimg.cn';
    if (url.protocol !== 'https:' || url.username || url.password || url.port || !allowedHost) {
      throw new ProviderError('INVALID_ARTWORK_URL', '这首歌暂时没有可用的封面。');
    }
    return url;
  };
  let cover = track?.cover;
  if (!cover && track?.platform === 'netease' && numericId(sourceId) && track.id === `netease:${sourceId}`) {
    // Older search results may be stored without a cover. Recover from official
    // song metadata without changing their saved track or asking for audio.
    const deadline = AbortSignal.timeout(1500);
    const detail = await jsonRequest(neteaseSongDetailsURL([sourceId]), {
      fetchImpl, signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      maxBytes: 64 * 1024, headers: { Referer: 'https://music.163.com/' },
    }).catch(error => { if (signal?.aborted) throw error; return null; });
    const song = detail?.code === 200 && Array.isArray(detail.songs) ? detail.songs.find(item => String(item?.id) === sourceId) : null;
    cover = normalizeNetEaseTrack(song)?.cover;
  }
  let url = validURL(cover);
  const controller = new AbortController();
  let reader, timedOut = false;
  const stop = () => { controller.abort(); reader?.cancel().catch(() => {}); };
  if (signal?.aborted) stop(); else signal?.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(() => { timedOut = true; stop(); }, REQUEST_TIMEOUT_MS);
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (signal?.aborted) throw new ProviderError('REQUEST_ABORTED', '请求已取消。', 499);
      const referer = catalog ? catalog.referer : bilibili ? 'https://www.bilibili.com/' : url.hostname === 'y.gtimg.cn' ? 'https://y.qq.com/' : 'https://music.163.com/';
      const response = await fetchImpl(url.href, {
        method: 'GET', redirect: 'manual', signal: controller.signal,
        headers: { Accept: [...types].join(', '), 'User-Agent': 'Mozilla/5.0', Referer: referer },
      });
      if (response.status >= 300 && response.status < 400 && response.headers.get('location')) {
        response.body?.cancel?.().catch(() => {});
        if (hop === MAX_REDIRECTS) throw new ProviderError('ARTWORK_REDIRECT_LIMIT', '平台封面地址暂时不可用。', 502);
        url = validURL(new URL(response.headers.get('location'), url).href);
        continue;
      }
      const upstreamType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
      // NetEase also serves JPEGs under this nonstandard type.
      const contentType = upstreamType === 'image/jpg' ? 'image/jpeg' : upstreamType;
      if (!response.ok || !types.has(contentType) || Number(response.headers.get('content-length')) > limit) {
        response.body?.cancel?.().catch(() => {});
        throw new ProviderError('ARTWORK_UNAVAILABLE', '平台暂时未能提供可用的封面。', 502);
      }
      reader = response.body?.getReader();
      let bytes;
      if (!reader) bytes = new Uint8Array(await response.arrayBuffer());
      else {
        const chunks = [];
        let size = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > limit) { await reader.cancel(); throw new ProviderError('ARTWORK_TOO_LARGE', '这张封面过大，暂时无法提取颜色。', 502); }
          chunks.push(value);
        }
        bytes = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
      }
      if (signal?.aborted) throw new ProviderError('REQUEST_ABORTED', '请求已取消。', 499);
      if (timedOut) throw new ProviderError('PROVIDER_UNREACHABLE', '平台封面响应超时。', 502);
      if (!bytes.byteLength || bytes.byteLength > limit) throw new ProviderError('ARTWORK_TOO_LARGE', '平台封面大小无效。', 502);
      return { bytes, contentType };
    }
  } catch (error) {
    if (signal?.aborted) throw new ProviderError('REQUEST_ABORTED', '请求已取消。', 499);
    if (error instanceof ProviderError) throw error;
    throw new ProviderError('PROVIDER_UNREACHABLE', '平台封面暂时无法连接，请稍后再试。', 502);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
    reader?.releaseLock();
  }
}

/** Validate a platform-issued CDN URL. Never accepts arbitrary media/proxy hosts. */
export function validateAudioUrl(value, platform) {
  if (typeof value !== 'string' || value.length > 8192) throw new ProviderError('INVALID_AUDIO_URL', '平台没有返回有效的播放地址。', 502);
  let url;
  try { url = new URL(value); }
  catch { throw new ProviderError('INVALID_AUDIO_URL', '平台没有返回有效的播放地址。', 502); }
  const host = url.hostname;
  const allowed = platform === 'netease'
    ? host.endsWith('.music.126.net')
    : platform === 'bilibili' ? /\.bilivideo\.(com|cn)$/.test(host) && /\.m4s$/.test(url.pathname)
      : host === 'aqqmusic.tc.qq.com' || host === 'stream.qqmusic.qq.com' || host.endsWith('.stream.qqmusic.qq.com');
  if (!allowed || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port) throw new ProviderError('INVALID_AUDIO_URL', '平台返回了无法使用的播放地址。', 502);
  url.protocol = 'https:';
  // SPlayer's Web compatibility mapping (SongManager.ts, commit
  // 40d9ec606cc1e323c964ffea7bf0ab02f137e93b). These two platform-issued
  // legacy hosts reject browser playback; keep the signed path/query intact.
  if (platform === 'netease') {
    const webHosts = { 'm704.music.126.net': 'm701.music.126.net', 'm804.music.126.net': 'm801.music.126.net' };
    url.hostname = webHosts[host] || host;
  }
  return url.href;
}

function neteaseQuality(song) {
  // `type` describes the issued file. Real authorized FLAC responses can
  // retain encodeType='mp3'; that field must not override the actual type.
  const rawFormat = song.type || song.encodeType;
  const format = typeof rawFormat === 'string' && /^[A-Za-z0-9]{1,16}$/.test(rawFormat) ? rawFormat.toLowerCase() : '';
  // A requested level or a high bitrate cannot turn MP3/AAC into lossless audio.
  const lossless = ['flac', 'alac', 'wav', 'aiff'].includes(format);
  const bitDepth = [16, 24, 32].includes(number(song.bitDepth)) ? number(song.bitDepth) : null;
  const rate = number(song.sr ?? song.sampleRate);
  const sampleRate = Number.isInteger(rate) && rate >= 32000 && rate <= 768000 ? rate : null;
  const confirmedHiRes = bitDepth && sampleRate && (bitDepth > 16 || sampleRate > 48000);
  const contradictory = (song.bitDepth != null && !bitDepth) || ((song.sr ?? song.sampleRate) != null && !sampleRate)
    || (bitDepth && sampleRate && !confirmedHiRes);
  const tier = song.level === 'hires' && contradictory ? 'lossless' : song.level;
  const names = { jymaster: '超清母带', hires: confirmedHiRes ? 'Hi-Res 无损' : '无损', lossless: '无损' };
  return {
    level: lossless ? safeText(tier, 40) || 'lossless' : number(song.br) >= 256000 ? 'exhigh' : number(song.br) > 0 ? 'standard' : 'unknown',
    label: lossless ? names[tier] || `${format.toUpperCase()} 无损` : format.toUpperCase() || '音质未知',
    format: format || 'unknown', lossless,
    bitrate: number(song.br) > 0 ? number(song.br) : null,
    bitDepth, sampleRate,
  };
}

async function neteasePublicMediaURL(outer, { fetchImpl, signal }) {
  const deadline = AbortSignal.timeout(NETEASE_PUBLIC_MEDIA_TIMEOUT_MS);
  const probeSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  let url = outer;
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    const response = await timedFetch(url.href, {
      fetchImpl, signal: probeSignal, headers: { Accept: 'audio/mpeg', Range: 'bytes=0-0' },
    });
    void response.body?.cancel().catch(() => {});
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      if (!location || location.length > 8192 || redirects === MAX_REDIRECTS) return null;
      const next = new URL(location, url);
      if (next.hash || !/\.mp3$/i.test(next.pathname)) return null;
      // The historic public route can send a cleartext Location. Validate the
      // provider CDN and upgrade the exact signed URL before requesting it.
      url = new URL(validateAudioUrl(next.href, 'netease'));
      continue;
    }
    const type = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
    if (!['audio/mpeg', 'audio/mp3'].includes(type)) return null;
    const contentLength = response.headers.get('content-length');
    const range = response.headers.get('content-range')?.match(/^bytes 0-0\/([1-9]\d*)$/i);
    if (response.status === 206 && range && (contentLength === null || contentLength === '1')) return url.href;
    const length = Number(contentLength);
    if (response.status === 200 && Number.isSafeInteger(length) && length > 0) return url.href;
    return null;
  }
  return null;
}

async function requestNetEaseSong(sourceId, level, { neteaseSongUrl, cookie, fetchImpl, signal }) {
  const path = '/api/song/enhance/player/url/v1';
  const headers = { Referer: 'https://music.163.com/', ...(cookie ? { Cookie: cookie } : {}) };
  const request = (requestedLevel, encodeType) => {
    const query = new URLSearchParams({
      ids: JSON.stringify([sourceId]), level: requestedLevel,
      encodeType: ['exhigh', 'standard'].includes(requestedLevel) ? 'mp3' : encodeType,
    });
    return jsonRequest(`https://music.163.com${path}?${query}`, { fetchImpl, signal, headers });
  };
  if (!neteaseSongUrl) return request(level, 'flac');

  // Use the upstream protocol handler with our fixed transport and per-session
  // authorization. An adapter-generated response is never a playback source.
  const invalidRequest = () => new ProviderError('PROVIDER_INVALID_RESPONSE', '网易云播放接口返回了无法识别的数据。', 502);
  let platformRequest;
  await neteaseSongUrl({ id: sourceId, level, cookie: {}, unblock: 'false', randomCNIP: false }, async (uri, data) => {
    if (platformRequest || uri !== path || data?.ids !== `[${sourceId}]` || data.level !== level || data.encodeType !== 'flac') {
      throw invalidRequest();
    }
    platformRequest = request(data.level, data.encodeType);
    return { status: 200, body: await platformRequest, cookie: [] };
  });
  if (!platformRequest) throw invalidRequest();
  return platformRequest;
}

const matchesNetEaseId = (id, sourceId) => id === sourceId || (Number.isSafeInteger(id) && String(id) === sourceId);

/** Confirm the public/free recording separately from a failed player's defaults. */
async function neteasePublicCandidate(track, sourceId, requestedQuality, options) {
  if (options.allowClientFallback === false || options.allowLossyFallback === false || requestedQuality === 'standard'
    || (track.id !== undefined && track.id !== `netease:${sourceId}`)
    || typeof track.duration !== 'number' || !Number.isFinite(track.duration) || track.duration <= 0 || track.duration > 86_400) return null;
  try {
    const query = new URLSearchParams({ c: JSON.stringify([{ id: sourceId, v: 0 }]) });
    // Public details use no music-account Cookie, even when the failed player
    // requests used one. Neither client-supplied fee nor player 404 is proof.
    const detail = await jsonRequest(`https://music.163.com/api/v3/song/detail?${query}`, {
      fetchImpl: options.fetchImpl, signal: options.signal, headers: { Referer: 'https://music.163.com/' },
    });
    const song = Array.isArray(detail.songs) && detail.songs.length === 1 ? detail.songs[0] : null;
    if (detail.code !== 200 || !matchesNetEaseId(song?.id, sourceId)) return null;
    options.onTrackVip?.(neteaseTrackVip(song.fee));
    // fee8 permits free low-quality playback; it is not proof of VIP audio.
    if (![0, 8].includes(song.fee)
      || typeof song.dt !== 'number' || !Number.isFinite(song.dt) || song.dt <= 0 || song.dt > 86_400_000
      || Math.abs(song.dt / 1000 - track.duration) > 3) return null;
    // This is a fixed official public route, not a guessed CDN file. The
    // browser must still reject an error/preview or a mismatched timeline.
    const url = new URL('https://music.163.com/song/media/outer/url');
    url.searchParams.set('id', `${sourceId}.mp3`);
    // An egress refusal cannot decide availability on the listener's network.
    // Keep only the fixed official route when we could not verify a CDN URL.
    const secureUrl = await neteasePublicMediaURL(url, options).catch(() => null);
    if (options.signal?.aborted) throw new ProviderError('REQUEST_ABORTED', '请求已取消。', 499);
    return {
      kind: 'client-check', source: 'netease-public-outer', url: url.href,
      ...(secureUrl && secureUrl !== url.href ? { secureUrl } : {}),
      quality: null, requestedQuality, qualityLimited: true, expiresAt: null,
      fallbackReason: '改由本机验证网易云公开外链；平台未提供可选音质和参数。',
    };
  } catch {
    if (options.signal?.aborted) throw new ProviderError('REQUEST_ABORTED', '请求已取消。', 499);
    // Missing/denied public metadata cannot turn an unavailable source into a
    // playable one, and does not replace the original source refusal.
    return null;
  }
}

// Do not coerce null, booleans or arrays into proof of payment.
const paid = value => (Number.isSafeInteger(value) && value > 0)
  || (typeof value === 'string' && /^[1-9]\d*$/.test(value));

/** Request the highest source; report the actual platform-issued format. */
export async function resolveTrack(track, options = {}) {
  const requestedQuality = parseRequestedQuality(options.quality);
  if (track?.platform === 'bilibili') return (await import('./bilibili.js')).resolveBilibiliTrack(track.sourceId, { ...options, quality: requestedQuality });
  if (!track || !['netease', 'qq'].includes(track.platform)) throw new ProviderError('INVALID_TRACK', '不支持的音乐平台。', 400);
  const sourceId = String(track.sourceId ?? '');
  if (track.platform === 'netease') {
    if (!numericId(sourceId)) throw new ProviderError('INVALID_TRACK', '网易云歌曲标识无效。', 400);
    if (options.cookie && (typeof options.cookie !== 'string' || options.cookie.length > 16384 || /[\r\n\0]/.test(options.cookie))) throw new ProviderError('INVALID_PLATFORM_AUTH', '网易云授权配置无效，请重新配置。', 500);
    const ranks = { jymaster: 3, hires: 2, lossless: 1 };
    let best, invalidUrl, bestScore = -Infinity;
    let publicCheckPossible = false, sawTrial = false;
    // Some accounts are entitled to SQ but not master/Hi-Res. A denied higher
    // request must not hide a lower lossless tier that the platform does permit.
    const choices = { auto: ['jymaster', 'hires', 'lossless', 'exhigh', 'standard'], hires: ['hires', 'lossless', 'exhigh', 'standard'], lossless: ['lossless', 'exhigh', 'standard'], high: ['exhigh', 'standard'], standard: ['standard'] };
    const levels = choices[requestedQuality].filter(level => options.allowLossyFallback !== false || !['exhigh', 'standard'].includes(level));
    for (const level of levels) {
      let data;
      try { data = await requestNetEaseSong(sourceId, level, options); }
      catch (error) {
        // A later quality probe is optional once this listener has an intact,
        // unexpired full grant. Never turn cancellation into successful playback.
        if (options.signal?.aborted || !(error instanceof ProviderError) || error.status !== 502
          || best?.kind !== 'full' || (best.expiresAt != null && best.expiresAt <= Date.now())) throw error;
        break;
      }
      if (data?.code !== 200 || !Array.isArray(data.data)) continue;
      const song = data.data.find(row => matchesNetEaseId(row?.id, sourceId));
      if (song) {
        // The player may report default fee 0 for unavailable recordings.
        if (song.fee === 1) options.onTrackVip?.(true);
        if (song.freeTrialInfo) sawTrial = true;
        if (song.code === 404 && song.fee === 0 && !song.freeTrialInfo
          && typeof song.payed === 'number' && Number.isFinite(song.payed) && song.payed >= 0) publicCheckPossible = true;
      }
      if (!song?.url || song.code !== 200) continue;
      const kind = song.freeTrialInfo ? 'preview' : [0, 8, '0', '8'].includes(song.fee) || paid(song.payed) ? 'full' : 'unknown';
      let url;
      try { url = validateAudioUrl(song.url, 'netease'); }
      catch (error) {
        if (error?.code !== 'INVALID_AUDIO_URL') throw error;
        invalidUrl = error;
        continue;
      }
      const quality = neteaseQuality(song);
      const candidate = {
        url, kind,
        quality,
        ...(loudnessGain(song.gain) === null ? {} : { loudnessGainDb: song.gain }),
        expiresAt: sourceExpiry(song.expi),
        ...(song.freeTrialInfo ? { preview: { start: number(song.freeTrialInfo.start), end: number(song.freeTrialInfo.end) } } : {}),
      };
      const score = (kind === 'full' ? 100 : kind === 'unknown' ? 0 : -100) + (quality.lossless ? 10 + (ranks[quality.level] || 0) : Math.min(1, (quality.bitrate || 0) / 1000000));
      if (score > bestScore) { best = candidate; bestScore = score; }
      if (kind === 'full' && ((quality.lossless && (ranks[quality.level] || 0) >= (ranks[level] || 1)) || (level === 'exhigh' && quality.bitrate >= 256000) || level === 'standard')) break;
    }
    if (!best) {
      if (invalidUrl) throw invalidUrl;
      if (!options.metadataOnly && publicCheckPossible && !sawTrial) {
        const candidate = await neteasePublicCandidate(track, sourceId, requestedQuality, options);
        if (candidate) return candidate;
      }
      throw new ProviderError('AUDIO_UNAVAILABLE', '网易云暂未提供这首歌的可用音源，可能需要会员、平台登录或受地区限制。');
    }
    if (!best.quality.lossless && options.allowLossyFallback === false) throw new ProviderError('LOSSLESS_UNAVAILABLE', '网易云未提供这首歌的无损音源，请检查会员账号授权或选择允许播放有损音源。');
    return requestedPlayback(best, requestedQuality);
  }
  return resolveQQTrack(sourceId, options);
}

function qqAuthorization(cookie) {
  if (cookie !== undefined && (typeof cookie !== 'string' || cookie.length > 16384 || /[\r\n\u0000]/.test(cookie))) {
    throw new ProviderError('INVALID_PLATFORM_COOKIE', 'QQ 音乐账号配置无效，请检查服务器端 Cookie。', 500);
  }
  const cookies = Object.fromEntries((cookie || '').split(';').flatMap(part => {
    const at = part.indexOf('=');
    if (at < 1) return [];
    const rawValue = part.slice(at + 1).trim();
    let value;
    try { value = decodeURIComponent(rawValue); } catch { value = rawValue; }
    return [[part.slice(0, at).trim(), value]];
  }));
  // Match the official web SDK's identity and CSRF derivation. Credentials are
  // sent only as a header to musicu.fcg and never returned to the browser.
  const rawUin = (cookies.wxopenid ? cookies.wxuin : cookies.uin) || cookies.p_uin || '';
  const strippedUin = rawUin.replace(/^o/, '');
  const uin = /^\d{1,13}$/.test(strippedUin) ? String(Number(strippedUin)) : '0';
  const token = key => {
    let hash = 5381;
    for (const character of key || '') hash = (hash + (hash << 5) + character.charCodeAt(0)) | 0;
    return hash & 0x7fffffff;
  };
  return {
    uin,
    hasMusicLogin: uin !== '0' && Boolean(cookies.qqmusic_key || cookies.qm_keyst),
    profileToken: !cookies.wxopenid && uin !== '0' && cookies.qqmusic_key ? token(cookies.qqmusic_key) : null,
    guid: /^\d{1,20}$/.test(cookies.qqmusic_guid || '') ? cookies.qqmusic_guid : '1000000000',
    comm: {
      uin: Number(uin), format: 'json', ct: 24, cv: 0,
      g_tk: token(cookies.skey || cookies.qqmusic_key),
      g_tk_new_20200303: token(cookies.qqmusic_key || cookies.p_skey || cookies.skey || cookies.p_lskey || cookies.lskey),
    },
    headers: { Referer: 'https://y.qq.com/', ...(cookie ? { Cookie: cookie } : {}) },
  };
}

function requestQQ(auth, module, method, param, options) {
  const payload = { comm: auth.comm, req_0: { module, method, param } };
  return jsonRequest(`https://u.y.qq.com/cgi-bin/musicu.fcg?data=${encodeURIComponent(JSON.stringify(payload))}`, { ...options, headers: auth.headers });
}

export async function readPublicMusicPage({ platform, view, id, seed }, options = {}) {
  const validId = platform === 'qq' ? qqSongId : numericId;
  const unavailable = () => new ProviderError('MUSIC_PAGE_UNAVAILABLE', '音乐平台暂时没有提供这部分资料。', 502);
  if (!['qq', 'netease'].includes(platform) || !['album', 'artist', 'radio'].includes(view)) throw unavailable();
  if ((!id || view === 'radio') && seed && !validId(seed.sourceId)) throw unavailable();
  const netease = path => jsonRequest('https://music.163.com' + path, {
    ...options, headers: { Referer: 'https://music.163.com/' },
  });
  const auth = qqAuthorization();
  const qq = async (module, method, param) => {
    const result = await requestQQ(auth, module, method, param, options);
    if (result?.code !== 0 || result.req_0?.code !== 0) throw unavailable();
    return result.req_0.data;
  };
  let anchor = seed;
  if (!id && !(view === 'album' ? anchor?.albumId : anchor?.artists?.length)) {
    const sourceId = seed?.sourceId;
    if (!validId(sourceId)) throw unavailable();
    if (platform === 'netease') {
      const url = new URL(neteaseSongDetailsURL([sourceId]));
      const found = await netease(url.pathname + url.search);
      anchor = normalizeNetEaseTrack(found?.songs?.find(song => String(song.id) === sourceId));
    } else {
      const found = await qq('music.pf_song_detail_svr', 'get_song_detail_yqq', { song_mid: sourceId, song_type: 0 });
      anchor = found?.track_info?.mid === sourceId ? normalizeQQTrack(found.track_info) : null;
    }
  }
  const catalogId = id || (view === 'album' ? anchor?.albumId : anchor?.artists?.[0]?.id);
  if (!validId(catalogId)) throw unavailable();

  if (platform === 'netease') {
    if (view === 'album') {
      const data = await netease('/api/v1/album/' + catalogId);
      if (data?.code !== 200 || String(data.album?.id) !== catalogId || !Array.isArray(data.songs)) throw unavailable();
      return { title: safeText(data.album.name), cover: imageUrl(data.album.picUrl, platform), tracks: data.songs.map(normalizeNetEaseTrack) };
    }
    const sourceId = seed?.sourceId;
    const [data, extras] = await Promise.all([
      netease('/api/v1/artist/' + catalogId),
      (view === 'radio' && numericId(sourceId)
        ? netease('/api/discovery/simiSong?' + new URLSearchParams({ songid: sourceId, limit: '15' }))
        : netease('/api/artist/albums/' + catalogId + '?offset=0&limit=16&total=true')).catch(() => null),
    ]);
    if (data?.code !== 200 || String(data.artist?.id) !== catalogId || !Array.isArray(data.hotSongs)) throw unavailable();
    const albums = Array.isArray(extras?.hotAlbums) ? extras.hotAlbums.flatMap(album => numericId(String(album.id))
      ? [{ id: String(album.id), title: safeText(album.name), cover: imageUrl(album.picUrl, platform) }] : []) : [];
    const similar = view === 'radio' && Array.isArray(extras?.songs) ? extras.songs : [];
    return { title: safeText(data.artist.name), cover: imageUrl(data.artist.picUrl, platform),
      tracks: [...similar, ...data.hotSongs].map(normalizeNetEaseTrack), albums };
  }

  if (view === 'album') {
    const limit = Number.isInteger(options.trackLimit) ? Math.max(1, Math.min(MAX_MUSIC_PAGE_TRACKS, options.trackLimit)) : MAX_MUSIC_PAGE_TRACKS;
    let songs = [];
    let begin = 0;
    let total = 0;
    do {
      const page = await qq('music.musichallAlbum.AlbumSongList', 'GetAlbumSongList', { albumMid: catalogId, begin, num: Math.min(100, limit - begin), order: 2 });
      if (page.albumMid !== catalogId || !Array.isArray(page.songList)) throw unavailable();
      songs = songs.concat(page.songList);
      begin += page.songList.length;
      total = Number(page.totalNum);
      if (!page.songList.length) break;
    } while (begin < total && begin < limit);
    const tracks = songs.slice(0, limit).map(normalizeQQTrack);
    return { title: tracks.find(Boolean)?.album || (anchor?.albumId === catalogId ? anchor.album : ''),
      cover: qqAlbumCover(catalogId), tracks, truncated: songs.length < total };
  }

  const [data, detail, albumData] = await Promise.all([
    qq('music.musichallSong.SongListInter', 'GetSingerSongList', { singerMid: catalogId, begin: 0, num: view === 'radio' ? 35 : 50, order: 1 }),
    view === 'artist' ? qq('music.musichallSinger.SingerInfoInter', 'GetSingerDetail', { singer_mids: [catalogId], pic: 1 }).catch(() => null) : null,
    view === 'artist' ? qq('music.musichallAlbum.AlbumListServer', 'GetAlbumList', { singerMid: catalogId, begin: 0, num: 16, order: 1 }).catch(() => null) : null,
  ]);
  if (data.singerMid !== catalogId || !Array.isArray(data.songList)) throw unavailable();
  const tracks = data.songList.map(normalizeQQTrack);
  const artist = tracks.find(track => track?.artists?.some(item => item.id === catalogId))?.artists.find(item => item.id === catalogId);
  const info = detail?.singer_list?.[0];
  const albums = (albumData?.albumList || []).flatMap(album => qqSongId(album.albumMid)
    ? [{ id: album.albumMid, title: safeText(album.albumName), cover: qqAlbumCover(album.albumMid) }] : []);
  return { title: safeText(info?.basic_info?.name) || artist?.name || anchor?.artists?.[0]?.name,
    cover: imageUrl(info?.pic?.pic, platform), tracks, albums };
}

async function qqPlaybackLoginRejected(auth, { fetchImpl, signal }) {
  if (auth.profileToken === null || signal?.aborted) return false;
  const query = new URLSearchParams({
    g_tk: String(auth.profileToken), format: 'json', inCharset: 'utf-8', outCharset: 'utf-8', notice: '0',
    cid: '205360838', needNewCode: '0', loginUin: auth.uin, hostUin: '0', userid: auth.uin, reqfrom: '1',
  });
  const timeout = AbortSignal.timeout(1500);
  try {
    const profile = await jsonRequest(`https://c6.y.qq.com/rsc/fcgi-bin/fcg_get_profile_homepage.fcg?${query}`, {
      fetchImpl, headers: auth.headers, signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      maxBytes: MEMBERSHIP_BODY_LIMIT,
    });
    return profile?.code === 1000;
  } catch {
    return false;
  }
}

async function requestNetEaseMembership(cookie, options) {
  if (!/(?:^|;\s*)MUSIC_U=[^;\s]+(?:;|$)/.test(cookie)) return null;
  const csrfToken = /(?:^|;\s*)__csrf=([^;\s]*)/.exec(cookie)?.[1] ?? '';
  const { vipInfo, neteaseWeapi } = await import('./netease-enhanced-protocol.js');
  const expected = '/api/music-vip-membership/front/vip/info';
  return vipInfo({ cookie: {}, randomCNIP: false }, (path, payload) => {
    if (options.signal.aborted || path !== expected || payload?.userId !== '') return null;
    return jsonRequest(`https://music.163.com/weapi/${expected.slice(5)}`, {
      ...options, method: 'POST', body: new URLSearchParams(neteaseWeapi({ userId: '', csrf_token: csrfToken })),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: 'https://music.163.com/', Cookie: cookie },
    });
  });
}

/** Check music membership on the supplied account. An unknown result stays null. */
export async function checkMusicMembership(platform, cookie, { signal, fetchImpl } = {}) {
  if (!['qq', 'netease', 'bilibili', 'kugou'].includes(platform) || typeof cookie !== 'string' || !/^[\x20-\x7e]{1,16384}$/.test(cookie) || signal?.aborted) return null;
  const timeout = AbortSignal.timeout(MEMBERSHIP_TIMEOUT_MS);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const options = { signal: requestSignal, fetchImpl, maxBytes: MEMBERSHIP_BODY_LIMIT };
  try {
    if (platform === 'kugou') return await (await import('./kugou-login.js')).checkKugouMembership(cookie, { signal: requestSignal });
    if (platform === 'netease') {
      const result = await requestNetEaseMembership(cookie, options);
      if (requestSignal.aborted || result?.code !== 200) return null;
      const now = Date.now();
      const entitlements = [[result.data?.associator, 100], [result.data?.redplus, 300]];
      const states = entitlements.map(([entry, code]) => {
        const expiry = entry?.expireTime;
        // Only the observed music membership products and millisecond dates
        // establish eligibility. A missing or conflicting entry stays unknown.
        if (entry?.vipCode !== code || entry.rights === false || !Number.isSafeInteger(expiry) || expiry < 1e12 || expiry >= 1e13) return null;
        return expiry > now;
      });
      if (states.includes(true)) return true;
      return states.every(state => state === false) ? false : null;
    }
    if (platform === 'bilibili') return await (await import('./bilibili.js')).checkBilibiliMembership(cookie, options);
    const auth = qqAuthorization(cookie);
    if (!auth.hasMusicLogin) return null;
    const result = await requestQQ(auth, 'VipLogin.VipLoginInter', 'vip_login_base', {}, options);
    if (requestSignal.aborted || result?.code !== 0 || result.req_0?.code !== 0) return null;
    const data = result.req_0.data;
    const flags = [data?.identity?.vip, data?.identity?.HugeVip, data?.svip];
    if (flags.some(flag => flag === 1)) return true;
    return flags.every(flag => flag === 0) ? false : null;
  } catch {
    return null;
  }
}

async function resolveQQTrack(sourceId, options) {
  if (!qqSongId(sourceId)) throw new ProviderError('INVALID_TRACK', 'QQ 音乐歌曲标识无效。', 400);
  const auth = qqAuthorization(options.cookie ?? undefined);
  const allowLossyFallback = options.allowLossyFallback !== false;
  const requestedQuality = parseRequestedQuality(options.quality);
  let platformLogin = auth.hasMusicLogin ? 'attached' : options.cookie ? 'incomplete' : 'missing';
  const playbackDetails = resolveStage => ({ resolveStage, platformLogin, requestedQuality });
  const request = async (stage, module, method, param) => {
    try {
      return await requestQQ(auth, module, method, param, options);
    } catch (error) {
      if (error instanceof ProviderError && error.code !== 'REQUEST_ABORTED') error.playback = playbackDetails(stage);
      throw error;
    }
  };
  const unavailable = (stage, message) => Object.assign(
    new ProviderError(allowLossyFallback ? 'AUDIO_UNAVAILABLE' : 'LOSSLESS_UNAVAILABLE', message),
    { playback: playbackDetails(stage) },
  );
  const metadata = await request('track-details', 'music.pf_song_detail_svr', 'get_song_detail_yqq', { song_mid: sourceId, song_type: 0 });
  const song = metadata?.req_0?.data?.track_info;
  if (metadata?.code !== 0 || metadata.req_0?.code !== 0 || song?.mid !== sourceId) {
    throw unavailable('track-details', 'QQ 音乐暂时没有返回这首歌的资料。请稍后重试。');
  }
  const vip = qqTrackVip(song.pay);
  options.onTrackVip?.(vip);
  const file = song.file ?? {};
  const membershipTrack = auth.hasMusicLogin && song.pay?.pay_play === 1 && song.pay?.pay_month === 1;
  const quality = (level, label, format, lossless, bitrate = null, bitDepth = null, sampleRate = null) => ({ level, label, format, lossless, bitrate, bitDepth, sampleRate });
  const candidates = [];
  const advertisedHiRes = number(file.size_hires) > 0;
  const hasHiRes = advertisedHiRes && [16, 24, 32].includes(number(file.hires_bitdepth)) && number(file.hires_sample) >= 32000 && number(file.hires_sample) <= 768000 && (number(file.hires_bitdepth) > 16 || number(file.hires_sample) > 48000);
  // RS01 is accepted only when this track advertises Hi-Res and the official
  // vkey response confirms that exact file. No private mflac/mgg decoder or
  // speculative CDN path is used with HTMLAudioElement.
  if (hasHiRes && ['auto', 'hires'].includes(requestedQuality)) candidates.push({ prefix: 'RS01', ext: 'flac', quality: quality('hires', 'Hi-Res 无损', 'flac', true, null, number(file.hires_bitdepth), number(file.hires_sample)) });
  if (number(file.size_flac) > 0 && ['auto', 'hires', 'lossless'].includes(requestedQuality)) candidates.push({ prefix: 'F000', ext: 'flac', quality: quality('lossless', '无损 FLAC', 'flac', true) });
  if (allowLossyFallback) {
    if (requestedQuality !== 'standard' && number(file.size_320mp3) > 0) candidates.push({ prefix: 'M800', ext: 'mp3', quality: quality('exhigh', 'MP3 320 kbps', 'mp3', false, 320000) });
    if (number(file.size_128mp3) > 0) candidates.push({ prefix: 'M500', ext: 'mp3', quality: quality('standard', 'MP3 128 kbps', 'mp3', false, 128000) });
    if (number(file.size_96aac) > 0) candidates.push({ prefix: 'C400', ext: 'm4a', quality: quality('low', 'AAC 96 kbps', 'm4a', false, 96000) });
  }
  if (!qqSongId(file.media_mid) || !candidates.length) {
    throw unavailable('audio-format', 'QQ 音乐没有提供当前音质设置下可用的音频格式。');
  }
  let limitedPlayback;
  let refusedAudio = false;
  for (const candidate of candidates) {
    const filename = `${candidate.prefix}${file.media_mid}.${candidate.ext}`;
    const data = await request('audio-url', 'vkey.GetVkeyServer', 'CgiGetVkey', {
      guid: auth.guid, songmid: [sourceId], songtype: [0], uin: auth.uin,
      loginflag: 1, platform: '20', filename: [filename],
    });
    const detail = data?.req_0?.data;
    // A successful API code is insufficient: empty purl is a common permission
    // refusal. testfile/preview may be a different song and are never fallbacks.
    // songmid is the explicit song identity; QQ may return a different mid
    // alongside it. Use mid only when songmid was not provided.
    if (data?.code !== 0 || data.req_0?.code !== 0 || !Array.isArray(detail?.midurlinfo)) continue;
    const exactFiles = detail.midurlinfo.filter(row =>
      row && (row.songmid === undefined ? row.mid : row.songmid) === sourceId && row.filename === filename,
    );
    refusedAudio ||= exactFiles.some(row => row.result === 104003 && row.purl === '');
    for (const info of exactFiles) {
      if (!info.purl || typeof info.purl !== 'string' || ![undefined, 0, '0'].includes(info.result)) continue;
      let direct;
      for (const sip of Array.isArray(detail.sip) ? detail.sip : []) {
        try {
          const proposed = new URL(info.purl, sip);
          if (proposed.pathname.split('/').pop() !== filename) continue;
          direct = validateAudioUrl(proposed.href, 'qq');
          break;
        } catch { /* Try only the next official CDN returned for this file. */ }
      }
      if (!direct) continue;
      const preview = info.freeTrialInfo || info.preview;
      const trial = Boolean(preview || number(info.is_preview) || number(info.isPreview) || number(info.try_play));
      const permissionUnclear = [info.pneedbuy, info.pneed, info.is_preview, info.isPreview, info.try_play]
        .some(flag => ![undefined, null, false, 0, '0'].includes(flag));
      // Subscribers may have no individual purchase flags. For ordinary audio,
      // require a signed grant for this exact file and both payment flags cleared.
      const membershipPlayback = membershipTrack && ['RS01', 'F000', 'M800', 'M500', 'C400'].includes(candidate.prefix)
        && info.result === 0 && info.pneed === 0 && info.pneedbuy === 0
        && Boolean(new URL(direct).searchParams.get('vkey'));
      const fullAllowed = membershipPlayback || song.pay?.pay_play === 0 || paid(song.pay?.pay_status)
        || paid(info.isbuy) || paid(info.hisbuy);
      const kind = trial ? 'preview' : !permissionUnclear && fullAllowed ? 'full' : 'unknown';
      const playback = {
        url: direct, kind,
        expiresAt: sourceExpiry(detail.expiration),
        quality: candidate.quality,
        ...(loudnessGain(song.volume?.gain) === null ? {} : { loudnessGainDb: song.volume.gain }),
        ...(preview ? { preview: { start: number(preview.start), end: number(preview.end) } } : {}),
      };
      const described = requestedPlayback(playback, requestedQuality, requestedQuality === 'auto' && advertisedHiRes ? 4 : targetRank(requestedQuality));
      if (kind === 'full') return described;
      // A higher-quality trial must not hide an authorized full lower-quality
      // stream. Keep the best honest refusal when no full resource is issued.
      limitedPlayback ||= described;
    }
  }
  if (limitedPlayback) return limitedPlayback;
  // File refusal also occurs for track-specific restrictions. Only the
  // platform's separate login check can establish rejection of the login.
  if (refusedAudio && await qqPlaybackLoginRejected(auth, options)) platformLogin = 'rejected';
  if (options.signal?.aborted) throw new ProviderError('REQUEST_ABORTED', '请求已取消。', 499);
  const sourceMessage = allowLossyFallback ? 'QQ 音乐未提供这首歌的可播放音源。' : 'QQ 音乐未提供这首歌的无损音源。';
  if (platformLogin === 'rejected') {
    throw unavailable('audio-url', 'QQ 音乐登录已失效。请在「音乐账号」重新扫码连接，再播放这首歌。');
  }
  const loginMessage = platformLogin === 'missing' ? '这次播放未使用 QQ 音乐账号，可连接后重试。'
    : platformLogin === 'incomplete' ? '这次播放缺少完整的 QQ 音乐登录信息，请检查账号连接。'
      : '这次请求已带上 QQ 音乐登录信息。';
  const vipMessage = allowLossyFallback && vip === true
    ? 'QQ 音乐将这首歌标为 VIP，本次未取得完整音源。' : sourceMessage;
  throw unavailable('audio-url', vipMessage + loginMessage);
}
