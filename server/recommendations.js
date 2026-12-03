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

/** Cache only public catalogue rows. Per-account ranking and reasons never enter this cache. */
export function createPublicCandidateCache(now = Date.now) {
  const cache = new Map();
  const inFlight = new Map();
  return async (key, load) => {
    const saved = cache.get(key);
    if (saved && saved.expiresAt > now()) return saved.tracks;
    if (inFlight.has(key)) return inFlight.get(key);
    if (inFlight.size >= 2) return [];
    const request = (async () => {
      let tracks = [];
      try { tracks = await load(AbortSignal.timeout(5200)); }
      catch { /* A temporarily unavailable provider yields the other sources and local fallback. */ }
      if (!Array.isArray(tracks)) tracks = [];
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

export function createTrackDiscovery({ searchTracks, now = Date.now }) {
  const cached = createPublicCandidateCache(now);
  return artist => {
    const key = artist.normalize('NFKC').toLowerCase();
    return cached(key, async signal => {
      const result = await searchTracks(artist, { platform: 'all', limit: 20, signal });
      return (result?.tracks || []).filter(track => {
        const artists = String(track?.artist || '').normalize('NFKC').toLowerCase();
        return artists === key || artists.split(/\s+[&/·]\s+|[、]/u).includes(key);
      }).slice(0, 12);
    });
  };
}
