// Only curated public metadata crosses this boundary. No supplied URL is fetched.
import { ProviderError, MAX_MUSIC_PAGE_TRACKS } from './music-providers.js';
import { normalizeKugouTrack, searchKugou, kugouCandidate, openForListening, KUGOU_SOURCE_ID } from './kugou.js';
import { kugouDiscoveryCover as cover } from '../public/catalog-sources.js';
import { kugouPlaylistID } from './kugou-playlist.js';
import { unavailable, aborted, tracksFrom, requestJson } from './search-helpers.js';
import { playInfo } from './vendor/kugou-search.js';
export { kugouLinkHash } from '../public/catalog-sources.js';

const clean = value => typeof value === 'string'
  ? value.slice(0, 1024).replace(/<[^>]*>|[\x00-\x1f\x7f-\x9f]/g, '').trim().slice(0, 200) : '';
const positive = value => Number.isSafeInteger(value) && value > 0;
const catalogId = value => positive(value) ? String(value) : typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value) ? value : '';
const list = value => Array.isArray(value) ? value : [];
const invalid = () => new ProviderError('INVALID_KUGOU_DISCOVERY', '请选择有效的酷狗搜索内容。', 400);
const missing = () => new ProviderError('KUGOU_PAGE_UNAVAILABLE', '暂时没有找到对应的酷狗资料。');
const count = total => positive(total) ? total + ' 首' : '';
const searchTypes = { artist: 'author', album: 'album', playlist: 'special' };

function discoveryItem(type, row) {
  if (!row) return null;
  switch (type) {
    case 'artist':
      return { id: catalogId(row.AuthorId), title: clean(row.AuthorName), subtitle: count(row.AudioCount), cover: cover(row.Avatar) };
    case 'album':
      return { id: catalogId(row.albumid), title: clean(row.albumname), cover: cover(row.img),
        subtitle: [clean(row.singer), clean(row.publish_time), count(row.songcount)].filter(Boolean).join(' · ') };
    case 'playlist': {
      if (row.ispublish === 0) return null;
      const id = kugouPlaylistID(row.gid) ? row.gid : catalogId(row.specialid);
      return { id, title: clean(row.specialname), subtitle: count(row.song_count), cover: cover(row.img) };
    }
    case 'charts':
      return row.haschildren ? null : { id: catalogId(row.rankid), title: clean(row.rankname), cover: cover(row.album_img_9),
        subtitle: list(row.songinfo).slice(0, 2).map(track => clean(track?.songname)).filter(Boolean).join(' · ') };
    default: {
      const title = clean(type === 'hot' ? row.keyword : row.HintInfo);
      return [...title].length <= 80 ? { id: title, title, cover: '', subtitle: '' } : null;
    }
  }
}

export async function kugouDiscovery({ type, q = '' }, { callKugou, signal } = {}) {
  if (signal?.aborted) throw aborted();
  if (typeof callKugou !== 'function') throw unavailable();
  if (typeof type !== 'string' || typeof q !== 'string' || /[\x00-\x1f\x7f-\x9f]/.test(q) || [...q.trim()].length > 80) throw invalid();
  const keywords = q.trim();
  let rows;
  if (type === 'hot') {
    const data = await callKugou('search_hot', {}, { signal });
    rows = data?.list?.[0]?.keywords;
  } else if (type === 'charts') {
    const data = await callKugou('rank_list', {}, { signal });
    rows = data?.info;
  } else if (keywords && type === 'suggest') {
    const data = await callKugou('search_suggest', { keywords }, { signal });
    rows = data?.[0]?.RecordDatas;
  } else if (keywords && Object.hasOwn(searchTypes, type)) {
    const data = await callKugou('search', { type: searchTypes[type], keywords, page: 1, pagesize: 20 }, { signal });
    rows = data?.lists;
  } else throw invalid();
  if (signal?.aborted) throw aborted();
  if (!Array.isArray(rows)) throw unavailable();
  const items = new Map();
  const limit = type === 'suggest' ? 6 : type === 'hot' ? 12 : type === 'charts' ? 60 : 20;
  for (const row of rows.slice(0, 100)) {
    const item = discoveryItem(type, row);
    if (item?.id && item.title && !items.has(item.id)) items.set(item.id, item);
    if (items.size === limit) break;
  }
  return { items: [...items.values()] };
}

// Read only recording identity here. Restricted editions often report zero
// duration, so look up the exact hash again in the regular public catalogue.
export async function searchKugouLink(hash, { signal, fetchImpl = fetch } = {}) {
  if (typeof hash !== 'string' || !KUGOU_SOURCE_ID.test(hash)) throw invalid();
  if (signal?.aborted) throw aborted();
  const { hash: actual, req_hash, singerName, songName, fileName, album_audio_id, timeLength, fileSize } =
    await playInfo(hash, (url, options) => requestJson(url, { ...options, signal, fetchImpl, timeoutMs: 4500 }));
  if (signal?.aborted) throw aborted();
  if (![actual, req_hash].every(value => typeof value === 'string' && value.toUpperCase() === hash)) throw missing();
  const parts = clean(fileName).split(' - ');
  const artist = clean(singerName) || (parts.length > 1 ? parts[0] : '');
  const title = clean(songName) || (parts.length > 1 ? parts.slice(1).join(' - ') : parts[0]);
  if (!title) throw missing();
  const query = [...[artist, title].filter(Boolean).join(' ')].slice(0, 80).join('');
  const results = await searchKugou(query, 30, { signal, fetchImpl }).catch(() => null);
  if (signal?.aborted) throw aborted();
  const exact = results?.tracks.find(item => item.sourceId === hash && (!positive(timeLength) || Math.abs(item.duration - timeLength) <= 3)
    && (!item.kugouFileSize || !positive(fileSize) || item.kugouFileSize === fileSize)
    && (!item.kugouMixId || !catalogId(album_audio_id) || item.kugouMixId === catalogId(album_audio_id)));
  const track = exact || normalizeKugouTrack({ FileHash: hash, SongName: title, SingerName: artist, Duration: timeLength });
  if (!track) throw missing();
  return { tracks: [track], total: 1 };
}

// Three SDK views expose different base metadata and duration fields. Keep
// the hash, size, mix ID and duration together for the original MP3 only.
function recording(row, view, pageId) {
  const info = row?.audio_info;
  if (!info) return null;
  const base = view === 'album' ? row.base : row;
  if (!base || (view === 'album' && catalogId(base.album_id) !== pageId)) return null;
  const chart = view === 'chart';
  const duration = chart ? info.duration_128 : view === 'artist' ? info.timelength : info.duration;
  if (!positive(duration)) return null;
  const track = normalizeKugouTrack({
    FileHash: chart ? info.hash_128 : info.hash, SongName: chart ? base.songname : base.audio_name, Duration: Math.round(duration / 1000),
    SingerName: base.author_name, AlbumName: row.album_info?.album_name, AlbumID: base.album_id,
    AlbumImage: row.album_info?.cover || row.album_info?.sizable_cover,
    Singers: list(row.authors).slice(0, 8).map(author => {
      const entry = author?.base || author;
      return { id: entry?.author_id, name: entry?.author_name };
    }),
  });
  if (!track) return null;
  const candidate = { ...track, kugouMixId: catalogId(base.album_audio_id), kugouFileSize: chart ? info.filesize_128 : info.filesize };
  const published = view === 'artist' ? base.publish : base.is_publish;
  const pricing = view === 'artist' ? row.goods_info?.audio_pay_type : chart ? row.deprecated?.pay_type_128 : row.deprecated?.pay_type;
  const rights = view === 'album' ? row.copyright?.privilege_128 : row.privilege_download?.privilege_128;
  const preview = row.copyright?.audition || row.trans_param?.hash_offset || row.copyright?.trans_param_departed?.hash_offset;
  // A download flag by itself grants nothing. The real listening check still
  // happens for the selected song, outside discovery.
  if (published !== 1 || info.extname !== 'mp3' || !Number.isSafeInteger(rights) || rights < 0 || rights > 15
    || !Number.isSafeInteger(pricing) || pricing < 0 || !kugouCandidate(candidate)) return { ...track, catalogOnly: true };
  if (!openForListening(rights) || pricing !== 0 || preview) return { ...candidate, kugouRestricted: true, catalogOnly: true };
  return { ...candidate, catalogOnly: false, catalogOrigin: 'kugou' };
}

async function pageIdForSeed(view, seed, options) {
  if (!seed || seed.platform !== 'kugou' || !KUGOU_SOURCE_ID.test(seed.sourceId)) return '';
  const key = track => catalogId(view === 'album' ? track?.albumId : track?.artists?.[0]?.id);
  if (key(seed)) return key(seed);
  // Older saved playlists only have artist and title. Require the same hash.
  const query = [...[clean(seed.artist), clean(seed.title)].filter(Boolean).join(' ')].slice(0, 80).join('');
  if (!query) return '';
  const data = await searchKugou(query, 30, options);
  return key(data.tracks.find(track => track.sourceId === seed.sourceId));
}

export async function readKugouPage({ view, id, seed }, { callKugou, signal, fetchImpl } = {}) {
  if (signal?.aborted) throw aborted();
  if (!['artist', 'album', 'chart'].includes(view) || (id && !catalogId(id))) throw invalid();
  if (typeof callKugou !== 'function') throw unavailable();
  id = catalogId(id) || (view !== 'chart' && await pageIdForSeed(view, seed, { signal, fetchImpl }));
  if (!id) throw missing();
  const call = (method, params) => callKugou(method, params, { signal });
  const params = { id, page: 1, pagesize: view === 'album' ? 50 : 100 };
  let title, image, rows, total;
  let albums = [];
  if (view === 'artist') {
    const [artist, songs, releases] = await Promise.all([
      call('artist_detail', { id }), call('artist_audios_new', { ...params, sort: 'hot' }),
      call('artist_albums', { id, page: 1, pagesize: 16 }).catch(() => []),
    ]);
    if (catalogId(artist?.author_id) !== id || artist.is_publish === 0) throw missing();
    title = clean(artist.author_name);
    image = cover(artist.sizable_avatar);
    rows = songs?.songs;
    total = songs?.total;
    albums = list(releases).filter(album => album?.is_publish !== 0).slice(0, 16)
      .map(album => ({ id: catalogId(album?.album_id), title: clean(album?.album_name), cover: cover(album?.sizable_cover) }))
      .filter(album => album.id && album.title);
  } else if (view === 'album') {
    const data = await call('album_audios', params);
    const album = data?.album_info;
    if (catalogId(album?.album_id) !== id || album.is_publish === 0) throw missing();
    title = clean(album.album_name);
    image = cover(album.sizable_cover);
    rows = data?.song_data?.song_list;
    total = data?.song_data?.total;
    if (Array.isArray(rows)) {
      rows = rows.slice(0, params.pagesize);
      for (let page = 2; rows.length < Math.min(total, MAX_MUSIC_PAGE_TRACKS) && rows.length === (page - 1) * params.pagesize; page++) {
        if (signal?.aborted) throw aborted();
        const more = await call('album_audios', { ...params, page }).catch(() => null);
        if (catalogId(more?.album_info?.album_id) !== id || more.song_data?.total !== total) break;
        rows.push(...list(more.song_data.song_list).slice(0, params.pagesize));
      }
    }
  } else {
    const charts = await kugouDiscovery({ type: 'charts' }, { callKugou, signal });
    const chart = charts.items.find(item => item.id === id);
    if (!chart) throw missing();
    const data = await call('rank_audio', { rankid: id, page: 1, pagesize: 100 });
    title = chart.title;
    image = chart.cover;
    rows = data?.songlist;
    total = data?.total;
  }
  if (signal?.aborted) throw aborted();
  if (!title || !Array.isArray(rows)) throw unavailable();
  const unique = new Map();
  for (let start = 0; start < Math.min(rows.length, MAX_MUSIC_PAGE_TRACKS); start += 100) {
    for (const track of tracksFrom(rows.slice(start, start + 100), row => recording(row, view, id), 100)) unique.set(track.id, track);
  }
  const tracks = [...unique.values()];
  return { title, cover: image, albums, tracks, truncated: tracks.length < Math.max(rows.length, Number(total) || 0) };
}
