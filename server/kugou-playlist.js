// Public playlist metadata only. No account session, playback links or media requests.
import { ProviderError, timedFetch, responseText, MAX_IMPORT_TRACKS } from './music-providers.js';
import { normalizeKugouTrack, kugouCandidate, openForListening, kugouCover } from './kugou.js';

const shortHosts = ['t.kugou.com', 't1.kugou.com', 't2.kugou.com'];
export const KUGOU_PLAYLIST_HOSTS = new Set([
  ...shortHosts, 'kugou.com', 'www.kugou.com', 'm.kugou.com', 'wwwapi.kugou.com', 'activity.kugou.com',
]);
const numeric = /^[1-9]\d{0,19}$/;
const collection = /^collection_\d{1,3}_\d{1,20}_\d{1,20}_\d{1,20}$/;
const encoded = /^gcid_[a-zA-Z0-9]{4,64}$/;
export const kugouPlaylistID = id => typeof id === 'string' && (numeric.test(id) || collection.test(id) || encoded.test(id));
const unavailable = () => new ProviderError('PLAYLIST_UNAVAILABLE', '酷狗歌单不存在、未公开或已失效，请确认分享链接。');
const incomplete = () => new ProviderError('PLAYLIST_TRACKS_UNAVAILABLE', '酷狗歌单内容有变化或未能完整读取，请稍后重新导入。');
const cancelled = () => new ProviderError('REQUEST_ABORTED', '导入已取消。', 499);
const validCount = n => Number.isSafeInteger(n) && n >= 0;
const text = value => typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 300) : '';

export function kugouPlaylistLink({ hostname, pathname, searchParams }) {
  const invalid = () => new ProviderError('INVALID_PLAYLIST_LINK', '请粘贴酷狗公开歌单的分享链接，单曲和专辑链接无法导入。', 400);
  if (shortHosts.includes(hostname) && /^\/[A-Za-z0-9_-]{3,64}\/?$/.test(pathname)) {
    throw new ProviderError('SHORT_PLAYLIST_LINK', '需要展开酷狗歌单分享短链接。', 400);
  }
  let id;
  if (['kugou.com', 'www.kugou.com', 'm.kugou.com'].includes(hostname)) {
    id = /^\/(?:yy\/special\/single|plist\/list)\/(\d+)(?:\.html)?\/?$/.exec(pathname)?.[1]
      || /^\/songlist\/(gcid_[A-Za-z0-9]+)\/?$/.exec(pathname)?.[1];
  }
  if ((hostname === 'activity.kugou.com' && /^\/share\/v-[a-zA-Z0-9_-]+\/index\.html$/.test(pathname))
      || (['wwwapi.kugou.com', 'm.kugou.com', 'www.kugou.com'].includes(hostname) && pathname === '/share/zlist.html')) {
    const get = key => {
      if (searchParams.getAll(key).length > 1) throw invalid();
      return searchParams.get(key);
    };
    const global = get('global_collection_id'), special = get('global_specialid');
    if (global && special && global !== special) throw invalid();
    id = global || special || get('specialid');
    // Older public user-list shares contain an owner and a per-owner list
    // number. A bare listid is never a public specialid.
    if (!id && pathname === '/share/zlist.html' && get('type') === '0' && numeric.test(get('uid')) && numeric.test(get('listid'))) {
      id = 'collection_3_' + get('uid') + '_' + get('listid') + '_0';
    }
  }
  if (!kugouPlaylistID(id)) throw invalid();
  return { platform: 'kugou', id };
}

async function publicPage(url, { signal, fetchImpl }, mobile = false) {
  const headers = { Referer: 'https://www.kugou.com/', Accept: 'text/html' };
  if (mobile) headers['User-Agent'] = 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148';
  const response = await timedFetch(url, { signal, fetchImpl, headers });
  if (!response.ok || response.redirected) {
    void response.body?.cancel().catch(() => {});
    throw unavailable();
  }
  return responseText(response, { signal, maxBytes: 3 * 1024 * 1024 });
}

// Only parse the data assignments. Never run scripts from a shared page.
function pageData(value) {
  try { return JSON.parse(value); } catch { throw unavailable(); }
}

async function collectionId(id, options) {
  if (!kugouPlaylistID(id)) throw unavailable();
  if (collection.test(id)) return id;
  let special = id;
  if (encoded.test(id)) {
    const html = await publicPage('https://m.kugou.com/songlist/' + id + '/', options, true);
    const match = /window\.\$output\s*=\s*/.exec(html);
    if (!match) throw unavailable();
    const start = match.index + match[0].length;
    const end = html.indexOf('</script>', start);
    if (end < 0) throw unavailable();
    const data = pageData(html.slice(start, end).trim().replace(/;$/, ''));
    const info = data?.info?.listinfo;
    if (data?.encode_gic !== id || info?.is_pri !== 0 || info.is_publish !== 1) throw unavailable();
    if (typeof info.global_collection_id === 'string' && collection.test(info.global_collection_id)) return info.global_collection_id;
    if (!Number.isSafeInteger(info.specialid) && typeof info.specialid !== 'string') throw unavailable();
    special = String(info.specialid);
  }
  if (!numeric.test(special)) throw unavailable();
  const html = await publicPage('https://www.kugou.com/yy/special/single/' + special + '.html', options);
  const data = pageData(/\bvar specialInfo\s*=\s*(\{[^\r\n]+\})\s*;/.exec(html)?.[1]);
  if ((data?.id !== special && (!Number.isSafeInteger(data?.id) || String(data.id) !== special)) || (encoded.test(id) && data.encode_gcid !== id)
    || typeof data.global_collection_id !== 'string' || !collection.test(data.global_collection_id)) throw unavailable();
  return data.global_collection_id;
}

export function playlistCover(pic) {
  const valid = /^https?:\/\/(?:imge\.kugou\.com\/soft\/collection|c[1-4]\.kgimg\.com\/custom)\/(?:\{size\}|\d{1,4})\/\d{8}\/\d{1,40}\.(?:jpg|png)$/;
  return typeof pic === 'string' && valid.test(pic) ? pic.replace(/^http:/, 'https:').replace('{size}', '400') : kugouCover(pic);
}

export function playlistTrack(row) {
  const name = text(row?.name);
  const split = name.indexOf(' - ');
  if (!name || !Number.isSafeInteger(row.timelen) || row.timelen < 1) return null;
  const artist = Array.isArray(row.singerinfo) ? row.singerinfo.slice(0, 12).map(s => text(s?.name)).filter(Boolean).join('、') : '';
  const track = normalizeKugouTrack({
    FileHash: row.hash, SongName: split > 0 ? name.slice(split + 3) : name,
    SingerName: artist || (split > 0 ? name.slice(0, split) : ''), AlbumName: row.albuminfo?.name,
    AlbumID: row.albuminfo?.id || row.album_id, Singers: row.singerinfo,
    Duration: Math.round(row.timelen / 1000), Image: row.cover, trans_param: row.trans_param,
  });
  if (!track) return null;
  const mix = Number.isSafeInteger(row.mixsongid) ? String(row.mixsongid) : row.mixsongid;
  const candidate = { ...track, kugouFileSize: row.size, kugouMixId: mix };
  if (openForListening(row.privilege) && !row.trans_param?.hash_offset && !row.feetype
      && row.albuminfo?.publish !== 0 && kugouCandidate(candidate)) {
    return { ...candidate, catalogOnly: false, catalogOrigin: 'kugou' };
  }
  if (kugouCandidate(candidate) && row.albuminfo?.publish !== 0) {
    return { ...candidate, kugouRestricted: true, catalogOnly: true };
  }
  return { ...track, catalogOnly: true };
}

export async function importKugouPlaylist(input, options = {}) {
  const { signal, readKugouPlaylistPage } = options;
  const missing = () => new ProviderError('KUGOU_SDK_MISSING', '这个站点尚未安装酷狗歌单组件，请联系站点管理员。', 503);
  if (!readKugouPlaylistPage) throw missing();
  if (signal?.aborted) throw cancelled();
  const id = await collectionId(input, options);
  const tracks = [], seen = new Set();
  const pagesize = 100;
  let info, total;
  for (let offset = 0; offset < MAX_IMPORT_TRACKS; offset += pagesize) {
    let data;
    try {
      if (signal?.aborted) throw cancelled();
      data = await readKugouPlaylistPage({ id, page: offset / pagesize + 1, pagesize, signal });
    } catch (error) {
      if (signal?.aborted || error?.code === 'REQUEST_ABORTED') throw cancelled();
      if (error?.code === 'KUGOU_SDK_MISSING') throw missing();
      throw new ProviderError('PROVIDER_UNREACHABLE', '酷狗暂时未返回歌单，请稍后重试。', 502);
    }
    if (signal?.aborted) throw cancelled();
    if (offset === 0) {
      info = data?.list_info;
      total = data?.count;
      if (info?.global_collection_id !== id || info.status !== 1 || info.is_pri !== 0 || info.is_publish !== 1
          || info.deleted || info.is_drop || !validCount(total) || info.count !== total || !text(info.name)) throw unavailable();
    } else if (data?.list_info?.global_collection_id && (data.list_info.global_collection_id !== id
        || data.list_info.list_ver !== info.list_ver || data.list_info.is_pri !== 0 || data.list_info.is_publish !== 1)) throw incomplete();
    if (data?.begin_idx !== offset || data.count !== total || !Array.isArray(data.songs)
        || data.songs.length !== Math.min(pagesize, total - offset)) throw incomplete();
    for (const row of data.songs) {
      const track = playlistTrack(row);
      if (!track || seen.has(track.id)) continue;
      seen.add(track.id);
      tracks.push(track);
    }
    if (offset + pagesize >= total) break;
  }
  if (!tracks.length) throw new ProviderError('PLAYLIST_TRACKS_UNAVAILABLE', '酷狗没有返回可导入的歌曲，请检查歌单是否为空或已设为私密。');
  const notes = [];
  if (tracks.length < total) notes.push('已导入酷狗音乐的 ' + tracks.length + ' / ' + total + ' 首歌曲。'
    + (total > MAX_IMPORT_TRACKS ? '单次最多 ' + MAX_IMPORT_TRACKS + ' 首。' : '已跳过重复或资料不完整的歌曲。'));
  return {
    platform: 'kugou', id, title: text(info.name), cover: playlistCover(info.pic) || tracks[0].cover,
    tracks, total, partial: tracks.length < total, notes,
  };
}
