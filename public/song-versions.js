const normalize = value => String(value ?? '').normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
const artists = value => [...new Set(normalize(value).split(/ +[/&] +|[,、;]/).map(normalize).filter(Boolean))].sort().join('\n');

// An album can name a special edition even when the track title is unqualified.
const edition = value => [...new Set(normalize(value).match(/\b(?:live|remaster(?:ed)?|acoustic|instrumental|karaoke|demo|remix|edit)\b|\b(?:piano version|re-recorded|unplugged|slowed|sped up|cover)\b|现场|演唱会|翻唱|重制|伴奏|纯音乐|混音|重录|不插电|钢琴版|加速版|降调版|升调版/g) || [])].sort().join('\n');

function recordingKey(track) {
  const title = normalize(track?.title);
  const artist = artists(track?.artist);
  const duration = Number(track?.duration);
  if (!title || title === '未命名歌曲' || !artist || artist === '未知艺术家' || !Number.isFinite(duration) || duration <= 0) return null;
  return JSON.stringify([title, artist, edition(`${track.title} ${track.album ?? ''}`)]);
}

export function sameRecording(first, second) {
  if (first?.isrc && second?.isrc && first.isrc !== second.isrc) return false;
  const key = recordingKey(first);
  const shorter = Math.min(Number(first?.duration), Number(second?.duration));
  return Boolean(key && key === recordingKey(second) &&
    Math.abs(Number(first.duration) - Number(second.duration)) <= Math.min(3, shorter * .02));
}

export function groupSongVersions(tracks) {
  const groups = [];
  const index = new Map();
  for (const track of tracks) {
    const key = recordingKey(track);
    const candidates = index.get(key) || [];
    const group = key ? candidates.find(group => group.every(item => sameRecording(item, track))) : null;
    if (group) group.push(track);
    else {
      const next = [track];
      groups.push(next);
      if (key) index.set(key, [...candidates, next]);
    }
  }
  return groups;
}

export function soloKugouLookup(track, state) {
  return state?.playbackScope === 'solo' && track?.platform === 'kugou' && track.catalogOnly === true;
}

// Looking up a metadata-only row must never turn that row into a play target.
export function availableAlternatives(track, options) {
  return options.filter(option => option?.id && option.id !== track.id && !option.catalogOnly
    && option.availability === 'available' && sameRecording(track, option));
}

// Compare issued audio, never the requested preference or a membership badge.
export function compareSources(a, b) {
  const first = a.quality || {};
  const second = b.quality || {};
  if (Boolean(first.lossless) !== Boolean(second.lossless)) return first.lossless ? -1 : 1;
  if (first.lossless) {
    const tiers = { jymaster: 3, hires: 2, lossless: 1 };
    return (tiers[second.level] || 1) - (tiers[first.level] || 1)
      || (second.bitDepth || 0) - (first.bitDepth || 0)
      || (second.sampleRate || 0) - (first.sampleRate || 0);
  }
  return (second.bitrate || 0) - (first.bitrate || 0);
}
