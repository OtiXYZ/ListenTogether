import { sameRecording } from '../public/song-versions.js';

// Editorial fallback for listeners who have not saved or played any music yet.
export const STARTER_TRACKS = [
  ['1330348068', '起风了', '冯沁苑(买辣椒也用券)', '起风了', 325.868, 'diGAyEmpymX8G7JcnElncQ==/109951163699673355.jpg'],
  ['25638273', '梦想天空分外蓝', '陈奕迅', '梦想天空分外蓝', 198.613, 'y1hkRJZ5UpNj_K2NLO8AKg==/831230790638810.jpg'],
  ['27580696', 'A Beautiful Farewell', 'Soulostar', 'lovewell', 323, 'Qwdlx_359nJps2b1A8Mdpg==/5694370720322357.jpg'],
  ['2063946606', 'Breathing', 'Magnolia Park / nothing,nowhere.', 'MoonEater', 183.429, 'uEAJ4yIrvCyJBUqfO0_-cQ==/109951168738587649.jpg'],
  ['31877445', 'All Alone (On My Own)', 'Michael Rault', 'Living Daylight', 236.28, 'Ir2lGf9kOgWXMByDWtCGYg==/109951170976595335.jpg'],
  ['1397679984', 'Porque Tú Me Lo Pides (Remastered)', "Juan d'Arienzo", 'El Rey del Compás (Remastered)', 205.52, 'y8cLfpQpA7IEz4jhhID1kA==/109951164434100222.jpg'],
].map(([sourceId, title, artist, album, duration, cover]) => ({
  id: `netease:${sourceId}`,
  platform: 'netease',
  sourceId,
  title,
  artist,
  album,
  duration,
  cover: `https://p2.music.126.net/${cover}?param=256y256`,
  sourceUrl: `https://music.163.com/#/song?id=${sourceId}`,
}));

/** Share public provider lookups without delaying or canceling interactive search. */
export function createTrackDiscovery({ searchTracks, now = Date.now }) {
  const cache = new Map();
  const inFlight = new Map();
  return async artist => {
    const key = artist.normalize('NFKC').toLowerCase();
    const saved = cache.get(key);
    if (saved && saved.expiresAt > now()) return saved.tracks;
    if (inFlight.has(key)) return inFlight.get(key);
    if (inFlight.size >= 2) return [];
    const request = (async () => {
      let tracks = [];
      try {
        const result = await searchTracks(artist, {
          platform: 'all',
          limit: 20,
          signal: AbortSignal.timeout(5500),
        });
        tracks = (result?.tracks || []).filter(track => {
          const artists = String(track?.artist || '').normalize('NFKC').toLowerCase();
          return artists === key || artists.split(/\s+[&/·]\s+|[、]/u).includes(key);
        }).slice(0, 12);
      } catch { /* Discovery may be unavailable while regular search remains usable. */ }
      cache.delete(key);
      cache.set(key, { tracks, expiresAt: now() + (tracks.length ? 600_000 : 30_000) });
      if (cache.size > 96) cache.delete(cache.keys().next().value);
      return tracks;
    })();
    inFlight.set(key, request);
    try { return await request; }
    finally { inFlight.delete(key); }
  };
}

const artistKey = value => value.normalize('NFKC').trim().toLowerCase();

export function discoveryArtists(favorites, playlists) {
  const seeds = new Map();
  const add = (track, reason) => {
    const artist = String(track?.artist || '').split(/\s+[&/·]\s+|[、]/u)[0].trim();
    if (track?.platform === 'bilibili' || !artist || [...artist].length > 80
      || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(artist) || artist === '未知艺术家') return;
    const key = artistKey(artist);
    if (!seeds.has(key)) seeds.set(key, { artist, reason });
  };
  // The historical list includes shared rooms. Only explicit library choices
  // seed personal suggestions. Recent plays still help avoid repetitions.
  for (const track of favorites.slice(0, 20)) add(track, 'favorite');
  for (const list of playlists.slice(0, 12)) {
    for (const track of list.tracks?.slice(0, 3) || []) add(track, 'playlist');
  }
  return Array.from(seeds.values()).slice(0, 2);
}

export function rankDiscovery(sources, known, editorial = STARTER_TRACKS) {
  const groups = [...sources, { tracks: editorial, reason: 'editorial' }];
  const available = groups.map(({ tracks, reason }) => ({
    tracks: tracks.filter(track => !known.some(other => track.id === other.id || sameRecording(track, other))),
    reason,
  }));
  const tracks = [];
  for (let index = 0; index < 12; index++) {
    for (const group of available) {
      const candidate = group.tracks[index];
      if (!candidate) continue;
      const duplicate = tracks.findIndex(track => track.id === candidate.id || sameRecording(track, candidate));
      if (duplicate < 0) tracks.push({ ...candidate, discoveryReason: group.reason });
      else if (candidate.vip === false && tracks[duplicate].vip === true) {
        tracks[duplicate] = { ...candidate, discoveryReason: tracks[duplicate].discoveryReason };
      }
    }
  }
  // Keep membership-marked tracks as fallback without claiming others are playable.
  return tracks.sort((first, second) => Number(first.vip === true) - Number(second.vip === true)).slice(0, 24);
}
