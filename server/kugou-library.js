// Convert private account responses to the same narrow metadata as public
// playlists. An account list identifier is never accepted as a public link.
import { ProviderError, MAX_IMPORT_TRACKS } from './music-providers.js';
import { playlistCover, playlistTrack } from './kugou-playlist.js';
import { kugouCandidate, openForListening } from './kugou.js';

const positive = value => (typeof value === 'string' || Number.isSafeInteger(value))
  && /^[1-9]\d{0,15}$/.test(String(value)) && Number.isSafeInteger(Number(value)) ? String(value) : '';
const clean = value => typeof value === 'string' ? value.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 200) : '';
const invalid = () => new ProviderError('KUGOU_LIBRARY_INVALID', '请重新选择酷狗歌单或歌曲。', 400);
const unavailable = () => new ProviderError('KUGOU_LIBRARY_UNAVAILABLE', '无法读取完整的酷狗歌单，请刷新或重新连接账号。', 502);
const readonly = () => new ProviderError('KUGOU_LIST_READONLY', '这张酷狗歌单不支持修改。', 403);
const personal = { daily: '酷狗每日推荐', history: '酷狗最近播放' };
const firstArray = (...values) => values.find(Array.isArray);
function rows(data) {
  const list = firstArray(data, data?.info, data?.lists, data?.list, data?.songs, data?.songlist, data?.song_list, data?.playlists, data?.filelist,
    data?.files, data?.data, data?.data?.list, data?.data?.songs, data?.recommend, data?.history, data?.listinfo, data?.items);
  if (!list) throw unavailable();
  return list;
}

const hasMore = value => [1, '1', true].includes(value) ? true : [0, '0', false].includes(value) ? false : null;

async function pages(read, max, list) {
  const items = [], seen = new Set();
  let total = null, version, more, continuation;
  for (let page = 1; page <= Math.ceil(max / 100); page++) {
    const data = await read({ page, pagesize: 100 });
    const batch = rows(data);
    const count = Number(data.total ?? data.total_count ?? data.total_num ?? data.count ?? data.list_info?.count);
    if (Number.isSafeInteger(count) && count >= 0) {
      if (total != null && count !== total) throw unavailable();
      total = count;
    }
    // Do not assemble a snapshot from two revisions or act on a file id
    // returned for another playlist.
    if (list) {
      const id = data.list_info?.listid ?? data.list_info?.list_id ?? data.listid;
      const rev = data.list_info?.list_ver ?? data.list_ver;
      if ((id != null && positive(id) !== list.id) || (data.begin_idx != null && Number(data.begin_idx) !== items.length)
        || (rev != null && version != null && String(rev) !== version)) throw unavailable();
      if (rev != null) version = String(rev);
    }
    if (!batch.length) {
      more = continuation === true || hasMore(data.has_more) === true;
      break;
    }
    continuation = hasMore(data.has_more);
    const first = batch[0];
    const marker = first?.fileid ?? first?.file_id ?? first?.hash ?? first?.audio_info?.hash ?? first?.listid ?? first?.list_id;
    if (marker && seen.has(marker)) break;
    if (marker) seen.add(marker);
    items.push(...batch);
    // Some endpoints return fewer rows than requested. Follow an explicit
    // continuation or a larger advertised count even on short pages.
    more = continuation ?? (total != null ? items.length < total : items.length < list?.count || batch.length >= 100);
    if (!more || items.length >= max) break;
  }
  return { items: items.slice(0, max), total: Math.max(total || 0, items.length),
    partial: Boolean(more) || (total != null && items.length !== total) };
}

function listInfo(row, account) {
  const id = positive(row?.listid ?? row?.list_id);
  const name = clean(row?.name || row?.listname || row?.list_name);
  if (!id || !name) return null;
  const type = String(row.type ?? row.list_type ?? '');
  if (!['0', '1', '2', ''].includes(type)) return null;
  const owners = [row.userid, row.create_userid, row.user_id, row.creator?.userid].filter(v => v != null);
  const flags = [row.is_edit, row.editable, row.can_edit].filter(v => v != null);
  const editable = type === '0' && owners.length > 0 && owners.every(v => positive(v) === String(account.userid))
    && flags.every(v => [true, 1, '1'].includes(v));
  const count = Number(row.count ?? row.songcount ?? row.total ?? row.file_count);
  return { id, type: Number(type), name, count: Number.isSafeInteger(count) && count >= 0 ? count : null,
    cover: playlistCover(row.pic || row.cover || row.img), editable, private: Number(row.is_pri ?? row.is_private) === 1,
    favorite: Number(row.is_def ?? row.is_default) === 1 || ['我喜欢','我喜欢的音乐','默认收藏'].includes(name) };
}

function entry(raw) {
  const row = raw?.songinfo ?? raw?.song_info ?? raw;
  if (!row) return null;
  const meta = row.base || raw.base || row;
  const audio = row.audio_info ?? raw.audio_info ?? row.audio ?? row.extra?.audio_info ?? row;
  const singerinfo = meta.singerinfo || meta.singer_info || meta.authors || row.authors || row.singers || raw.authors;
  const album = meta.albuminfo || meta.album_info || row.album_info || raw.album_info;
  const song = clean(meta.songname || meta.song_name || meta.audio_name);
  const artist = clean(meta.singername || meta.singer_name || meta.author_name);
  const name = clean(meta.name || meta.filename || meta.file_name || (artist && song ? artist + ' - ' + song : song));
  // Personal playlists, history and recommendations use both flat file rows
  // and the nested 128 kbps metadata also used by catalogue pages.
  const millis = meta.timelen ?? audio.timelen ?? audio.time_length ?? audio.timelength ?? audio.timelength_128 ?? audio.duration_128;
  const duration = Number(millis ?? meta.duration ?? audio.duration ?? row.duration);
  const trans = meta.trans_param || row.trans_param || audio.trans_param;
  const preview = [meta, row, audio].some(info => info.trans_param?.hash_offset);
  const rights = [meta.privilege, row.privilege, audio.privilege, audio.privilege_128].filter(flag => flag != null);
  const restricted = [meta.feetype, meta.fee_type, audio.pay_type, audio.pay_type_128].some(flag => flag && flag !== '0');
  const unpublished = [album, meta, row].some(info => [info?.publish, info?.is_publish].some(flag => [0, '0', false].includes(flag)));
  const track = playlistTrack({
    name, hash: audio.hash || audio.hash_128 || meta.hash || meta.file_hash || row.hash,
    timelen: millis == null && duration < 10000 ? duration * 1000 : duration,
    singerinfo: Array.isArray(singerinfo) ? singerinfo.map(singer => {
      const s = singer?.base || singer;
      return { id: s?.id ?? s?.author_id, name: s?.name || s?.author_name };
    }) : [],
    albuminfo: { name: album?.name || album?.album_name || meta.album_name || meta.albumname,
      id: album?.id ?? album?.album_id ?? meta.album_id ?? meta.albumid, publish: unpublished ? 0 : undefined },
    mixsongid: meta.mixsongid ?? meta.mix_song_id ?? meta.album_audio_id ?? row.mixsongid ?? row.album_audio_id,
    size: Number(audio.size ?? audio.filesize ?? audio.file_size ?? audio.filesize_128),
    privilege: rights.every(openForListening) ? rights[0] : undefined, feetype: restricted || preview, trans_param: trans,
    cover: meta.cover || meta.img || meta.album_img || album?.sizable_cover || album?.cover,
  });
  return track && { track, fileid: positive(raw.fileid ?? raw.file_id ?? row.fileid) };
}

const choice = ({ id, title, artist }) => ({ id, title, artist });
const canAdd = t => kugouCandidate(t, { account: true }) && positive(t.kugouMixId)
  && (!t.albumId || positive(t.albumId)) && !/[,|\p{Cc}]/u.test(t.artist + t.title);

export async function kugouLibrary({ action, listId, trackId, favorites = [] }, { callKugou, account, signal, recheck }) {
  const call = (method, params) => callKugou(method, params, { account, signal });
  const loading = action === 'lists';
  const writing = ['add', 'remove'].includes(action);
  const special = typeof listId === 'string' && Object.hasOwn(personal, listId);
  if (!loading && (!['view','favorites','import','add','remove'].includes(action) ||
    typeof listId !== 'string' || (!special && !positive(listId)))) throw invalid();
  if (writing && (special || typeof trackId !== 'string' || !/^kugou:[0-9A-F]{32}$/.test(trackId))) throw invalid();
  let list;
  if (special && !loading) list = { name: personal[listId], cover: '' };
  else {
    const { items, partial } = await pages(page => call('user_playlist', page), 1000);
    const lists = items.map(row => listInfo(row, account)).filter(Boolean);
    if (partial) for (const info of lists) info.editable = false;
    if (loading) return { connected: true, lists: lists.map(({ type, ...info }) => info), choices: favorites.filter(canAdd).map(choice) };
    const match = lists.filter(item => item.id === listId);
    if (match.length !== 1) throw invalid();
    list = match[0];
    if (writing && !list.editable) throw readonly();
  }
  if (action === 'favorites' && !list.favorite) throw invalid();
  const listid = Number(listId);
  let source;
  if (special) {
    const items = [], seen = new Set();
    let bp, total = 0;
    const history = listId === 'history';
    do {
      const page = await call(history ? 'user_history' : 'everyday_recommend', bp ? { bp } : {});
      const batch = rows(page);
      items.push(...batch);
      const count = Number(page.total ?? page.total_count);
      if (Number.isSafeInteger(count) && count > total) total = count;
      bp = history && batch.length && hasMore(page.has_more) !== false && page.bp;
      if (!bp || bp === '0' || (total && items.length >= total)) break;
      if (!['string','number'].includes(typeof bp) || String(bp).length > 1024 || seen.has(String(bp))
          || seen.size >= 19 || items.length >= MAX_IMPORT_TRACKS) {
        total = Math.max(total, items.length + 1);
        break;
      }
      seen.add(String(bp));
    } while (bp);
    source = { items: items.slice(0, MAX_IMPORT_TRACKS), total: Math.max(total, items.length) };
  } else {
    source = await pages(page => call('playlist_track_all_new', { ...page, listid, type: list.type }), MAX_IMPORT_TRACKS, list);
  }
  const entries = source.items.map(entry).filter(Boolean);
  const tracks = [...new Map(entries.map(({ track }) => [track.id, track])).values()];
  if (source.items.length && !tracks.length) throw unavailable();
  const incomplete = Boolean(source.partial) || tracks.length !== source.total || (list.count != null && source.total !== list.count);
  if (writing) {
    const matches = entries.filter(item => item.track.id === trackId);
    const adding = action === 'add';
    const track = adding && favorites.find(t => t.id === trackId && canAdd(t));
    if (incomplete || entries.length !== source.total || (adding ? !track || matches.length
        : matches.length !== 1 || !matches[0].fileid || entries.filter(e => e.fileid === matches[0].fileid).length !== 1)) throw invalid();
    const params = adding ? { listid, data: [track.artist + ' - ' + track.title, track.sourceId, track.albumId || 0, track.kugouMixId].join('|') }
      : { listid, fileids: matches[0].fileid };
    // Check again after the network reads. Never replay a mutation on failure.
    await recheck();
    const result = await call(adding ? 'playlist_tracks_add' : 'playlist_tracks_del', params);
    if (Number(result?.status) !== 1 || Number(result?.error_code ?? 0) !== 0 || result?.data?.fail_count > 0) throw unavailable();
    return { ok: true };
  }
  const summary = { total: Math.max(source.total, list.count || 0), partial: incomplete };
  if (action === 'view') return { tracks, ...summary };
  return { name: list.name, cover: list.cover || tracks[0]?.cover || '', tracks, ...summary };
}
