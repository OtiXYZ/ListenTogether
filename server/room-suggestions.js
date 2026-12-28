import { STARTER_TRACKS } from './recommendations.js';
import { randomRoom, roomPool } from './room-playback.js';
import { sameRecording } from '../public/song-versions.js';

function requestedTracks(state) {
  return randomRoom(state) ? roomPool(state) : state.queue;
}

export function roomNeedsSuggestions(state) {
  return requestedTracks(state).filter(track => track.id !== state.current?.id).length <= 1;
}

function knownRecordings(state) {
  return [state.current, ...requestedTracks(state), ...(state.recent || [])].filter(Boolean);
}

export function roomKnowsRecording(state, track) {
  return knownRecordings(state).some(item => item.id === track.id || sameRecording(item, track));
}

export async function roomSuggestionSources(state, discoverTracks, normalizeTrack) {
  const history = [state.current, ...(state.recent || [])].filter(Boolean).slice(0, 3);
  const artists = new Map();
  for (const track of history) {
    const artist = String(track.artist || '').split(/\s+[&/·]\s+|[、]/u)[0].trim();
    if (!artist || track.platform === 'bilibili' || artist === '未知艺术家' || [...artist].length > 80
      || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(artist)) continue;
    artists.set(artist.normalize('NFKC').toLowerCase(), artist);
    if (artists.size === 2) break;
  }
  return Promise.all(Array.from(artists.values(), async artist => ({
    reason: `房间最近点过 ${artist} 的歌`,
    tracks: (await discoverTracks(artist)).map(normalizeTrack)
      .filter(track => track?.duration > 0 && ['qq', 'netease'].includes(track.platform)),
  })));
}

export function chooseRoomSuggestions(state, sources, availability = {}) {
  if (!roomNeedsSuggestions(state)) return [];
  const known = knownRecordings(state);
  const candidates = [];
  const add = (track, reason) => {
    const summary = availability?.[track?.id];
    if (summary?.checked > 0 && summary.playable === 0 && !summary.unknown) return;
    if (!track || known.some(item => item.id === track.id || sameRecording(item, track))) return;
    const duplicate = candidates.findIndex(item => item.id === track.id || sameRecording(item, track));
    if (duplicate < 0) candidates.push({ ...track, reason });
    else if (track.vip === false && candidates[duplicate].vip === true) candidates[duplicate] = { ...track, reason };
  };
  const count = Math.max(0, ...sources.map(source => source.tracks.length));
  for (let index = 0; index < count; index++) {
    for (const { tracks, reason } of sources) add(tracks[index], reason);
  }
  if (candidates.length < 3) for (const track of STARTER_TRACKS) add(track, '同频精选');
  return candidates.slice(0, 3);
}
