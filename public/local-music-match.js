import { appPath } from './app-path.js';
import { cleanText, cover } from './local-music-tags.js';
import { sameRecording } from './song-versions.js';

const normalize = value => cleanText(value).normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');
export const artistName = value => /^(?:未知歌手|未知艺术家|unknown(?: artist)?)$/i.test(cleanText(value)) ? '' : cleanText(value);

export function localQuery({ title, artist }) {
  const name = cleanText(title).replace(/^.*[\\/]/, '');
  if (!name || name === '未命名音频' || name === '未命名歌曲') return '';
  const query = [name, artistName(artist)].filter(Boolean).join(' ').replace(/\s+/g, ' ');
  return [...query].slice(0,80).join('');
}

export function localMatches(row, tracks) {
  const artist = artistName(row.artist);
  const title = normalize(row.title);
  const album = normalize(row.album);
  const candidates = [];
  const seen = new Set();
  for (const track of tracks) {
    if (!track?.id || track.platform === 'bilibili' || !track.title || !artistName(track.artist)) continue;
    if (artist && normalize(artist) !== normalize(track.artist) &&
        !track.artists?.some(person => normalize(person.name) === normalize(artist))) continue;
    const key = JSON.stringify([normalize(track.title), normalize(track.artist), normalize(track.album), Math.round(track.duration)]);
    if (seen.has(key)) continue;
    seen.add(key);
    const exact = title === normalize(track.title);
    const sameAlbum = !album || album === normalize(track.album);
    const delta = Math.abs(row.duration - track.duration);
    const confident = exact && sameAlbum && sameRecording({...row, artist:artist || track.artist}, track);
    candidates.push({ track, confident, exact, sameAlbum, delta });
  }
  candidates.sort((a,b) => b.confident - a.confident || b.exact - a.exact ||
    b.sameAlbum - a.sameAlbum || a.delta - b.delta);
  const matches = candidates.filter(item => item.confident);
  return {
    automatic: matches.length === 1 ? matches[0].track : null,
    choices: candidates.slice(0, 8).map(item => item.track),
  };
}

export async function findLocalMatches(client, row, signal) {
  const query = localQuery(row);
  if (!query) return { automatic:null, choices:[] };
  const result = await client.searchTracks(query, { signal });
  signal.throwIfAborted();
  if (!result.tracks.length && result.platforms?.length && result.platforms.every(item => item.state === 'error')) {
    throw new Error('搜索暂时不可用，请稍后重试。');
  }
  return localMatches(row, result.tracks);
}

// Use only the scoped artwork endpoint and the same image limits as manual edits.
export async function missingInfo(client, row, track, signal) {
  const edits = {};
  if (!artistName(row.artist)) edits.artist = artistName(track.artist);
  if (!cleanText(row.album) && cleanText(track.album)) edits.album = cleanText(track.album);
  if (!row.album || normalize(row.album) === normalize(track.album)) {
    if (!row.year && track.releaseYear) edits.year = cleanText(track.releaseYear);
    if (!row.number && track.trackNumber) edits.number = cleanText(track.trackNumber);
  }
  if (!row.cover) {
    try {
      const path = client.playbackPath('/api/artwork?trackId=' + encodeURIComponent(track.id));
      const response = await fetch(appPath(path), {
        signal:AbortSignal.any([signal, AbortSignal.timeout(6000)]), cache:'no-store',
      });
      if (response.ok && Number(response.headers.get('content-length')) <= 2 * 1024 * 1024) {
        cover(edits, new Uint8Array(await response.arrayBuffer()));
      }
    } catch {
      // Missing artwork should not discard the matched text.
    }
  }
  signal.throwIfAborted();
  return edits;
}

export async function completeLocalInfo(client, store, ids, signal, progress) {
  const rows = (await store.list()).filter(row => ids.has(row.id) && localQuery(row) &&
    (!artistName(row.artist) || !row.album || !row.cover || !row.year || !row.number));
  let filled = 0, failed = 0;
  // The server accepts only the latest search in a session.
  for (const [index,row] of rows.entries()) {
    signal.throwIfAborted();
    progress(index + 1, rows.length);
    try {
      const { automatic } = await findLocalMatches(client, row, signal);
      if (!automatic) continue;
      const edits = await missingInfo(client, row, automatic, signal);
      if (!Object.keys(edits).length) continue;
      let changed = false;
      await store.update(row.id, saved => {
        if (saved.title !== row.title || saved.artist !== row.artist || saved.album !== row.album) return saved;
        // A second tab may have saved other fields during the lookup.
        for (const key of ['cover','year','number']) if (saved[key]) delete edits[key];
        if (!Object.keys(edits).length) return saved;
        changed = true;
        return { ...saved, ...edits, edits:{...saved.edits,...edits} };
      });
      if (changed) filled++;
    } catch (error) {
      signal.throwIfAborted();
      failed++;
      if (error.name === 'AbortError' || [401,403,429].includes(error.status)) break;
    }
  }
  return { filled, failed, pending:rows.length - filled - failed };
}
