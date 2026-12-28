import { playlistDuplicateCandidates } from './playlist-organization.js';
import { sameRecording, compareSources } from './song-versions.js';

const empty = value => !value?.trim() || /^(未知专辑|unknown album|unknown)$/i.test(value.trim());
export const incomplete = track => !sameRecording(track, track) || empty(track.album) || !track.cover;

// The organizer's exact-ID rule also handles old entries with no duration.
// Across providers require a direct recording match, including any known ISRC.
function duplicateRecording(first, second) {
  if (first.isrc && second.isrc && first.isrc !== second.isrc) return false;
  if (first.id === second.id && (!sameRecording(first, first) || !sameRecording(second, second))) {
    return first.title === second.title && first.artist === second.artist && first.album === second.album;
  }
  return trustedVersion(first, second);
}

export function repairDuplicates(tracks) {
  return new Map(playlistDuplicateCandidates(tracks)
    .filter(({ index, keep }) => duplicateRecording(tracks[index], tracks[keep]))
    .map(({ index, keep }) => [index, keep]));
}

export function betterQuality(candidate, current) {
  const a = candidate.quality;
  const b = current?.quality;
  if (!a || !b || current.availability !== 'available') return false;
  if (!b.lossless && !b.bitrate) return false;
  if (a.lossless && b.lossless && a.level === b.level &&
    !(a.bitDepth && b.bitDepth && a.sampleRate && b.sampleRate)) return false;
  return compareSources(candidate, current) < 0;
}

export function trustedVersion(track, other) {
  if (track.isrc && other.isrc && track.isrc !== other.isrc) return false;
  return sameRecording(track, other) && !/\b(?:live|demo|remix|acoustic|instrumental|remastered|mix|session|dub|mono|stereo|extended|reissue|concert|speed|alternate|version)\b|现场|演唱会|慢速|降速|特别版|原声版|清唱|改编|国语版|粤语版/i
    .test(track.album === other.album ? '' : [track.album, other.album].join(' '));
}

// Older servers can attest to full playback but cannot distinguish a preview
// from a takedown or an expired login. Only use verified, matching editions.
export function versionReport(track, versions) {
  const current = versions.find(item => item.id === track.id);
  const status = current?.availability === 'available' ? 'available'
    : current?.availability === 'unavailable' ? 'unavailable' : 'unverified';
  const ttl = 120_000;
  const options = versions.filter(item => item.id && item.id !== track.id && !item.catalogOnly &&
    item.availability === 'available' && trustedVersion(track, item)).sort(compareSources)
    .map(item => ({
      key: item.id, platform: item.platform, album: item.album, duration: item.duration,
      quality: item.quality?.label, better: betterQuality(item, current), ttl,
    }));
  return { status, quality: current?.quality?.label, options, ttl };
}

export function changesFor(tracks, duplicates, results, selection) {
  const changes = [];
  for (const [index, action] of selection) {
    const before = tracks[index];
    const keep = duplicates.get(index);
    if (action === 'remove' && keep !== undefined) changes.push({ index, before, keep });
    else {
      const option = results.get(index)?.options.find(row => row.key === action);
      if (option) changes.push({ index, before, option });
    }
  }
  return changes.sort((a, b) => a.index - b.index);
}
