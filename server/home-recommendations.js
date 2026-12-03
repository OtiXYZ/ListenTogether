import { sameRecording } from '../public/song-versions.js';
import { jsonRequest, normalizeNetEaseTrack, readPublicMusicPage } from './music-providers.js';
import { STARTER_TRACKS, createPublicCandidateCache } from './recommendations.js';

const normalize = value => String(value || '').normalize('NFKC').trim().toLowerCase();
const isMusic = track => ['qq', 'netease'].includes(track?.platform) && track.duration > 0;
const namesOf = track => String(track?.artist || '').split(/\s+[&/·]\s+|、/u)
  .map(name => name.trim()).filter(name => name && name !== '未知艺术家' && [...name].length <= 80 && !/\p{Cc}/u.test(name));
const artistKey = track => normalize(namesOf(track)[0]);
const dayNumber = now => Math.floor((now + 8 * 3600_000) / 86_400_000);

function rotated(items, offset) {
  if (!items.length) return [];
  const start = offset % items.length;
  return [...items.slice(start), ...items.slice(0, start)];
}

// The title bucket is only an index. Duration, edition and full artist credits still
// have to match before a different platform's recording counts as the same song.
function recordingIndex(tracks) {
  const ids = new Set();
  const byTitle = new Map();
  for (const track of tracks) {
    if (!track?.id || ids.has(track.id)) continue;
    ids.add(track.id);
    const title = normalize(track.title);
    if (!byTitle.has(title)) byTitle.set(title, []);
    byTitle.get(title).push(track);
  }
  return track => ids.has(track.id) || (byTitle.get(normalize(track.title)) || []).some(row => sameRecording(track, row));
}

function tasteProfile({ favorites, playlists, solo }, day) {
  const artists = new Map();
  const familiar = [];
  const favored = favorites.filter(isMusic);
  const played = solo.filter(isMusic);
  const personal = recordingIndex([...favored, ...played]);
  function note(track, reason, detail, weight, listKey = '') {
    const contribution = { track, reason, detail, score: weight + 6 };
    familiar.push(contribution);
    for (const [index, name] of namesOf(track).entries()) {
      const key = normalize(name);
      const profile = artists.get(key) || { name, favorite: 0, solo: 0, lists: new Map(), anchors: [] };
      artists.set(key, profile);
      const points = index === 0 ? weight : weight / 2;
      if (reason === 'favorite-track') profile.favorite = Math.min(32, profile.favorite + points);
      else if (reason === 'solo-track') profile.solo = Math.min(12, profile.solo + points);
      else profile.lists.set(listKey, Math.max(points, profile.lists.get(listKey) || 0));
      profile.anchors.push(contribution);
    }
  }

  // A second platform copy or a replay is one vote for the same recording.
  const unique = rows => candidates(rows.map(track => ({ track, score: 1 }))).map(row => row.track);
  unique(favored.slice(0, 48)).forEach((track, i) => note(track, 'favorite-track', '', 10 / (1 + i / 24)));
  unique(played.slice(0, 12)).forEach((track, i) => note(track, 'solo-track', '', 4 / (1 + i / 8)));
  for (const list of playlists.slice(0, 20)) {
    const rows = (list.tracks || []).filter(isMusic);
    const listKey = list.sourceId ? list.platform + ':' + list.sourceId : list.id;
    const listName = list.name || list.title || '';
    const overlaps = [];
    for (let i = 0; i < rows.length; i++) if (personal(rows[i])) overlaps.push(i);
    // Whole-list co-occurrence is informative for short playlists. For long imports use
    // nearby entries around at most four personal recordings, plus a lightly weighted broad sample.
    const nearby = new Set();
    if (overlaps.length && rows.length > 30) {
      const stride = Math.max(1, Math.floor(overlaps.length / 4));
      for (let i = day % stride; i < overlaps.length && i < stride * 4; i += stride) {
        for (const offset of [-2, -1, 1, 2]) {
          const j = overlaps[i] + offset;
          if (j >= 0 && j < rows.length && !personal(rows[j])) nearby.add(j);
        }
      }
    }
    for (const i of nearby) note(rows[i], 'playlist-neighbor', listName, 4.5, listKey);
    const linked = overlaps.length > 0 && rows.length <= 30;
    const step = Math.max(1, Math.floor(rows.length / 14));
    for (let i = day % step; i < rows.length && i < step * 14; i += step) {
      if (!nearby.has(i)) note(rows[i], linked ? 'playlist-neighbor' : 'playlist-track', listName,
        linked ? 4.5 : rows.length > 120 ? 1.25 : 2.5, listKey);
    }
  }
  for (const profile of artists.values()) {
    const playlistScore = [...profile.lists.values()].sort((a, b) => b - a).slice(0, 3).reduce((sum, points) => sum + points, 0);
    profile.weight = profile.favorite + profile.solo + playlistScore;
    profile.linkedLists = [...profile.lists.values()].filter(points => points > 2.5).length;
    profile.anchors.sort((a, b) => b.score - a.score);
  }
  const ranked = [...artists.values()].sort((a, b) => b.weight - a.weight);
  const anchors = [];
  for (const artist of ranked) {
    const distinct = unique(artist.anchors.map(row => row.track)).slice(0, 3);
    const seed = rotated(distinct, day).find(track => !anchors.some(prior => sameRecording(prior, track)));
    if (seed) anchors.push(seed);
    if (anchors.length === 2) break;
  }
  // A listener who saves several recordings by one artist can still supply two independent seeds.
  if (anchors.length === 1) {
    const other = ranked[0].anchors.find(row => !sameRecording(row.track, anchors[0]));
    if (other) anchors.push(other.track);
  }
  const catalogArtist = ranked[1 + day % Math.min(2, Math.max(1, ranked.length - 1))] || ranked[0];
  return { anchors, artists, catalogArtist, familiar };
}

/** A QQ seed must match the exact NetEase recording before its public neighbours can be used. */
export async function readSimilarTracks(seed, { searchTracks, signal, fetchImpl = globalThis.fetch }) {
  let recording = seed;
  if (seed.platform === 'qq') {
    const query = (seed.title + ' ' + (namesOf(seed)[0] || '')).slice(0, 80);
    const found = await searchTracks(query, { platform: 'netease', limit: 12, signal });
    recording = found.tracks?.find(track => track?.platform === 'netease' && sameRecording(seed, track));
  }
  if (recording?.platform !== 'netease' || !/^\d{1,24}$/.test(recording.sourceId)) return [];
  const url = new URL('https://music.163.com/api/discovery/simiSong');
  url.search = new URLSearchParams({ songid: recording.sourceId, limit: '16' });
  const data = await jsonRequest(url, { fetchImpl, signal, maxBytes: 512 * 1024, headers: { Referer: 'https://music.163.com/' } });
  return data?.code === 200 && Array.isArray(data.songs) ? data.songs.map(normalizeNetEaseTrack).filter(isMusic) : [];
}

function candidates(rows) {
  const groups = [];
  const ids = new Map();
  const titles = new Map();
  for (const row of rows) {
    if (!isMusic(row.track)) continue;
    const title = normalize(row.track.title);
    const bucket = titles.get(title) || [];
    let match = ids.get(row.track.id) || bucket.find(group => group.versions.every(track => sameRecording(track, row.track)));
    if (!match) {
      match = { ...row, versions: [row.track], seeds: new Map(), reasons: new Set() };
      groups.push(match);
      bucket.push(match);
      titles.set(title, bucket);
    } else {
      if (!ids.has(row.track.id)) match.versions.push(row.track);
      const recording = row.track.vip === false && match.track.vip === true ? row.track : match.track;
      if (row.score > match.score) Object.assign(match, row);
      match.track = recording;
    }
    ids.set(row.track.id, match);
    if (row.seed) match.seeds.set(row.seed.id, row.seed.title);
    if (row.reason) match.reasons.add(row.reason);
  }
  return groups;
}

function personalize(candidate, artists) {
  const supported = namesOf(candidate.track).map(name => artists.get(normalize(name))).filter(Boolean)
    .sort((a, b) => b.weight - a.weight)[0];
  const seedTitles = [...candidate.seeds.values()];
  const independentSeeds = Math.min(2, seedTitles.length);
  const favorite = Math.min(7, (supported?.favorite || 0) / 3);
  const solo = Math.min(3, (supported?.solo || 0) / 3);
  const playlistSupport = Math.min(3, supported?.linkedLists || 0);
  // Each kind of evidence is bounded. A duplicated provider row, even repeated many
  // times, cannot masquerade as two different seeds or as another personal playlist.
  candidate.score += Math.max(0, independentSeeds - 1) * 15 + Math.min(2, candidate.reasons.size - 1) * 2
    + favorite + solo + playlistSupport * 2;
  if (independentSeeds > 1) {
    candidate.reason = 'shared-seeds';
    candidate.detail = seedTitles.slice(0, 2).join('》、《');
  }
  if (independentSeeds && supported?.favorite) candidate.alsoReason = '也是你收藏过的歌手';
  else if (independentSeeds && playlistSupport) candidate.alsoReason = '这位歌手也在你的相关歌单里';
}

function diverseRanking(rows, limit, artists = null) {
  const pending = candidates(rows);
  if (artists) for (const row of pending) personalize(row, artists);
  const result = [];
  const seenArtists = new Map();
  const reasons = new Map();
  while (pending.length && result.length < limit) {
    let bestIndex = 0;
    let bestScore = -Infinity;
    pending.forEach(({ track, score, reason }, index) => {
      const artist = artistKey(track);
      const sameLast = result.length && artistKey(result.at(-1)) === artist;
      const adjusted = score - 11 * (seenArtists.get(artist) || 0) - 1.5 * (reasons.get(reason) || 0)
        - (sameLast ? 7 : 0) - (track.vip === true ? 16 : 0);
      if (adjusted > bestScore) { bestIndex = index; bestScore = adjusted; }
    });
    const [{ track, reason, detail, alsoReason }] = pending.splice(bestIndex, 1);
    const artist = artistKey(track);
    seenArtists.set(artist, (seenArtists.get(artist) || 0) + 1);
    reasons.set(reason, (reasons.get(reason) || 0) + 1);
    result.push({ ...track, discoveryReason: reason, reasonDetail: detail || '', ...(alsoReason ? { alsoReason } : {}) });
  }
  return result;
}

function sourceRows(tracks, reason, detail, score) {
  return tracks.map((track, index) => ({ track, reason, detail, score: score - index * .6 }));
}

function sameAlbum(track, other) {
  if (!track || !other || artistKey(track) !== artistKey(other)) return false;
  if (track.platform === other.platform && track.albumId && other.albumId) return track.albumId === other.albumId;
  return Boolean(track.album && normalize(track.album) === normalize(other.album));
}

function recentListening(solo) {
  const history = solo.filter(isMusic).slice(0, 80);
  const latest = history[0];
  const activeArtist = latest && artistKey(latest);
  // Replaying only one recording doesn't imply an intention to listen to its whole album.
  const different = history.slice(1, 5).some(track => track.id !== latest?.id && !sameRecording(track, latest));
  const artistCount = history.slice(0, 5).filter(track => artistKey(track) === activeArtist).length;
  const albumRun = different && sameAlbum(latest, history[1]) && !sameRecording(latest, history[1]);
  const artistRun = different && artistCount >= 3 && artistKey(history[1]) === activeArtist;
  const albumSeed = (albumRun || artistRun) && (latest.albumId || latest.album) ? latest : null;
  const rows = [];
  // History is newest first. The row before an old occurrence is the song that followed it.
  for (const [i, track] of history.entries()) {
    let row = rows.find(item => item.track.id === track.id || sameRecording(item.track, track));
    if (!row) {
      row = { track, first: i, count: 0, transitions: 0, artistTransitions: 0 };
      rows.push(row);
    }
    row.count++;
    const previous = history[i + 1];
    if (!previous || sameRecording(latest, track)) continue;
    if (previous.id === latest.id || sameRecording(previous, latest)) row.transitions++;
    if (artistKey(previous) === activeArtist) row.artistTransitions++;
  }
  for (const row of rows) {
    row.score = 20 / (1 + row.first / 9) + 4.5 * Math.min(3, Math.log2(row.count))
      + 9 * Math.min(2, row.transitions) + Math.min(4, row.artistTransitions)
      + (artistRun && artistKey(row.track) === activeArtist ? 5 : 0);
    row.reason = row.transitions ? 'solo-transition' : row.count > 1 ? 'solo-repeat' : 'solo-track';
  }
  rows.sort((a, b) => b.score - a.score);
  return { replays: rows.map(row => ({ ...row.track, discoveryReason: row.reason,
    reasonDetail: row.transitions ? latest.title : '' })), albumSeed, activeArtist: artistRun ? activeArtist : '' };
}

function personalShelf({ replays, library, tracks, albumNext, activeArtist }) {
  const fam = [...replays];
  // Preserve session recency; add an explicit library choice once among the first few replays.
  if (library.length) fam.splice(3, 0, library[0]);
  fam.push(...library);
  const related = activeArtist ? tracks.filter(track => artistKey(track) === activeArtist) : [];
  const fresh = [...albumNext, ...related, ...tracks];
  const result = [];
  const recorded = track => result.some(row => row.id === track.id || sameRecording(row, track));
  function take(queue) {
    while (queue.length) {
      const track = queue.shift();
      if (!recorded(track)) { result.push(track); return true; }
    }
    return false;
  }
  // A long solo session supports more re-listens. With a sparse library, explore earlier.
  const exploreAt = replays.length >= 5 ? new Set([1, 5]) : new Set([0, 2, 4, 6, 8]);
  if (albumNext.length) { exploreAt.delete(1); exploreAt.add(0); }
  while (result.length < 24 && (fam.length || fresh.length)) {
    const explore = result.length < 10 ? exploreAt.has(result.length) : result.length % 2 === 0;
    if (explore) { if (!take(fresh)) take(fam); }
    else if (!take(fam)) take(fresh);
  }
  return result;
}

export function createHomeRecommendations({ discoverTracks, similarTracks, searchTracks, homeCharts, readMusicPage = readPublicMusicPage, normalizeTrack, now }) {
  const cached = createPublicCandidateCache(now);
  const rows = (tracks, ...args) => sourceRows(tracks.map(normalizeTrack).filter(isMusic), ...args);
  return async ({ favorites, history, playlists, solo }) => {
    const day = dayNumber(now());
    const { anchors, artists, catalogArtist, familiar } = tasteProfile({ favorites, playlists, solo }, day);
    const { replays, albumSeed, activeArtist } = recentListening(solo);
    let sources;
    let albumNext = [];
    let chartLeaders = [];
    if (anchors.length) {
      const artist = artists.get(activeArtist) || catalogArtist;
      // In album context use the second public lookup for the ordered album instead of a second radio.
      const seeds = albumSeed ? anchors.slice(0, 1) : anchors;
      const [neighbours, catalog, album] = await Promise.all([
        Promise.all(seeds.map(seed => cached('radio:' + seed.id, signal => similarTracks(seed, { searchTracks, signal })))),
        discoverTracks(artist.name),
        albumSeed ? cached('album:' + albumSeed.platform + ':' + (albumSeed.albumId || albumSeed.id), async signal => {
          const page = await readMusicPage({ platform: albumSeed.platform, view: 'album', id: albumSeed.albumId, seed: albumSeed },
            { signal, trackLimit: 100 });
          return page.tracks || [];
        }) : [],
      ]);
      const artistReason = { 'favorite-track': 'favorite', 'solo-track': 'solo-artist', 'playlist-neighbor': 'playlist-neighbor-artist' };
      sources = neighbours.flatMap((tracks, i) => rows(tracks, 'similar-track', seeds[i].title, 40 - i)
        .map(row => ({ ...row, seed: seeds[i] })));
      sources.push(...rows(catalog, artistReason[artist.anchors[0].reason] || 'playlist', artist.name, 33));
      if (albumSeed) {
        const i = album.findIndex(track => track?.id === albumSeed.id || sameRecording(track, albumSeed));
        if (i >= 0) {
          const next = rows(album.slice(i + 1, i + 4), 'album-next', albumSeed.album || album[i].album, 45);
          albumNext = next.map(row => ({ ...row.track, discoveryReason: row.reason, reasonDetail: row.detail }));
          sources.push(...next);
        }
      }
    } else {
      const charts = await Promise.all(['netease', 'qq'].map(platform =>
        cached('chart:' + platform, () => homeCharts(platform))));
      const names = ['网易云热歌榜', 'QQ 音乐热歌榜'];
      chartLeaders = charts.flatMap((tracks, i) => rows(tracks.slice(0, 16), 'chart', names[i], 33));
      sources = charts.flatMap((tracks, i) =>
        rows(rotated(tracks.slice(0, 24), 3 + day % 7), 'chart', names[i], 30));
    }
    const known = recordingIndex([...favorites, ...history, ...solo, ...playlists.flatMap(list => list.tracks || [])]);
    const editorial = rows(rotated(STARTER_TRACKS, day), 'editorial', '', 19);
    const fresh = [...sources, ...editorial].filter(row => !known(row.track));
    const tracks = diverseRanking(fresh, 24, artists);

    const library = diverseRanking(rotated(familiar.filter(row => row.reason !== 'solo-track'), day), 12, artists);
    const forYou = anchors.length
      ? personalShelf({ replays, library, tracks, albumNext, activeArtist })
      : diverseRanking([...chartLeaders, ...rows(STARTER_TRACKS, 'editorial', '', 18)].filter(row => !known(row.track)), 24);
    return { tracks, forYou };
  };
}
