const MAX_LISTS = 8;
const MAX_TRACKS = 100;

export const roomPlaylists = state => Array.isArray(state.savedRoomPlaylists) ? state.savedRoomPlaylists : [];

export function playlistSummary({ id, name, version, tracks }) {
  return { id, name, version, count: tracks.length };
}

export function roomPlaylist(state, id, bad) {
  const playlist = roomPlaylists(state).find(item => item.id === id);
  if (!playlist) bad('room-playlist-not-found', '房间歌单已移除。', 404);
  return playlist;
}

export function verifyPlaylistVersion(playlist, version, bad) {
  if (playlist.version !== version) bad('room-playlist-updated', '房间歌单已更新，请重新确认。', 409);
}

function validatedName(value, bad) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || [...name].length > 40 || /[\u0000-\u001f\u007f]/u.test(name)) {
    bad('invalid-playlist-name', '歌单名称需要 1 到 40 个字。');
  }
  return name;
}

export function editRoomPlaylist(state, data, track, bad) {
  const lists = roomPlaylists(state);
  if (data.operation === 'create') {
    if (lists.length >= MAX_LISTS) bad('room-playlist-limit', `房间最多可保存 ${MAX_LISTS} 份歌单。`, 409);
    if (data.source !== undefined && data.source !== 'recent') bad('invalid-playlist-source', '无法从此来源建立歌单。');
    const tracks = data.source === 'recent' ? (state.recent || []).filter(item => item.id !== state.current?.id).slice(0, 15).reverse() : [];
    if (data.source === 'recent' && !tracks.length) bad('room-history-empty', '房间还没有近期播过的歌曲。', 409);
    const playlist = { id: crypto.randomUUID(), name: validatedName(data.name, bad), version: 1, tracks };
    state.savedRoomPlaylists = [playlist, ...lists];
    return { playlist, changed: true };
  }

  const playlist = roomPlaylist(state, data.playlistId, bad);
  const tracks = playlist.tracks;
  const index = tracks.findIndex(item => item.id === data.trackId);
  switch (data.operation) {
    case 'append':
      if (index !== -1) return { playlist, changed: false };
      if (tracks.length >= MAX_TRACKS) bad('room-playlist-full', `一份房间歌单最多 ${MAX_TRACKS} 首。`, 409);
      tracks.push(track);
      break;
    case 'remove':
      if (index === -1) return { playlist, changed: false };
      tracks.splice(index, 1);
      break;
    case 'move': {
      verifyPlaylistVersion(playlist, data.playlistVersion, bad);
      if (![-1, 1].includes(data.direction)) bad('invalid-track-order', '无效的歌曲顺序。');
      const target = index + data.direction;
      if (index === -1 || target < 0 || target >= tracks.length) return { playlist, changed: false };
      [tracks[index], tracks[target]] = [tracks[target], tracks[index]];
      break;
    }
    case 'rename':
      verifyPlaylistVersion(playlist, data.playlistVersion, bad);
      playlist.name = validatedName(data.name, bad);
      break;
    case 'delete':
      verifyPlaylistVersion(playlist, data.playlistVersion, bad);
      state.savedRoomPlaylists = lists.filter(item => item !== playlist);
      if (state.lastRoomPlaylistId === playlist.id) delete state.lastRoomPlaylistId;
      return { playlist: null, changed: true };
    default:
      bad('invalid-room-playlist-operation', '未知的房间歌单操作。');
  }
  playlist.version++;
  return { playlist, changed: true };
}
