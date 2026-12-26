export const MAX_IMPORT_TRACKS = 2_000;

function matchingMetadata(track) {
  if (!['qq', 'netease'].includes(track?.platform) || !Number.isFinite(track.duration) || track.duration <= 0) return null;
  const fields = [track.title, track.artist, track.album].map(value => typeof value === 'string'
    ? value.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase() : '');
  if (fields.some(value => !value || ['未命名歌曲', '未知艺术家', '未知专辑', 'unknown', 'unknown artist', 'unknown album'].includes(value))) return null;
  return JSON.stringify([...fields, track.duration]);
}

function matchIndex(tracks, indices) {
  const ids = new Map();
  const titles = { qq: new Map(), netease: new Map() };
  const find = track => {
    const exact = ids.get(track?.id);
    if (exact !== undefined) return exact;
    const key = matchingMetadata(track);
    return key && titles[track.platform === 'qq' ? 'netease' : 'qq'].get(key);
  };
  const add = (track, index) => {
    if (track?.id && !ids.has(track.id)) ids.set(track.id, index);
    const key = matchingMetadata(track);
    if (key && !titles[track.platform].has(key)) titles[track.platform].set(key, index);
  };
  for (const index of indices) add(tracks[index], index);
  return { find, add };
}

// Keep the first compatible occurrence. Require a direct match to a kept
// row so a chain of differing versions does not become a duplicate group.
export function playlistDuplicateCandidates(tracks) {
  const kept = matchIndex(tracks, []);
  return tracks.flatMap((track, index) => {
    const keep = kept.find(track);
    if (typeof keep === 'number') return [{ index, keep }];
    kept.add(track, index);
    return [];
  });
}

export function canRemovePlaylistDuplicates(tracks, indices) {
  const removing = new Set(indices);
  const kept = matchIndex(tracks, tracks.flatMap((_, index) => removing.has(index) ? [] : [index]));
  return indices.every(index => typeof kept.find(tracks[index]) === 'number');
}
