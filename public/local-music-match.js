import { appPath } from './app-path.js';
import { cleanText, cover } from './local-music-tags.js';
import { parseLrc } from './lyrics-page.js';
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
  // Untagged files commonly use “artist - title” as the file stem.
  const pair = !artistName(row.artist) && row.title?.match(/^([^/\\]+?)\s+-\s+(.+)$/);
  const info = pair ? { ...row, artist:pair[1], title:pair[2] } : row;
  const query = localQuery(info);
  if (!query) return { automatic:null, choices:[] };
  const result = await client.searchTracks(query, { signal });
  signal.throwIfAborted();
  if (!result.tracks.length && result.platforms?.length && result.platforms.every(item => item.state === 'error')) {
    throw new Error('搜索暂时不可用，请稍后重试。');
  }
  return localMatches(info, result.tracks);
}

// Request only the selected catalog ID, never a file URL or a device ID.
export async function findLocalLrc(client, track, signal) {
  signal.throwIfAborted();
  if (!/^(netease|qq|kugou):/.test(track?.id)) return '';
  const path = client.playbackPath('/api/lyrics?trackId=' + encodeURIComponent(track.id));
  const response = await fetch(appPath(path), {
    signal:AbortSignal.any([signal, AbortSignal.timeout(8000)]), cache:'no-store',
  });
  if (!response.ok) throw Object.assign(new Error('歌词查询失败'), { status:response.status });
  const data = await response.json();
  signal.throwIfAborted();
  if (data.instrumental || typeof data.lrc !== 'string' || data.lrc.length > 64000) return '';
  const lrc = cleanText(data.lrc.replace(/\r\n?/g, '\n'), 64000);
  const lines = parseLrc(lrc);
  return lines.some(line => Number.isFinite(line.time) && line.time < track.duration) ? lrc : '';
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

// A later import with an explicit sidecar takes priority over an automatic match.
function mergeMatch(saved, row, edits, lrc) {
  if (saved.title !== row.title || saved.artist !== row.artist || saved.album !== row.album || saved.duration !== row.duration) return saved;
  for (const key of ['cover','year','number']) if (saved[key]) delete edits[key];
  if (saved.lyrics) lrc = '';
  if (!lrc && !Object.keys(edits).length) return saved;
  const manual = { ...saved.edits, ...edits };
  if (lrc) delete manual.lyrics;
  return { ...saved, ...edits, ...(lrc && {lyrics:lrc}), edits:manual };
}

// Playback must never wait on a search, or scan the entire library for a single song.
export async function matchPlayingLrc(client, store, row, signal) {
  if (row.lyrics) return '';
  const { automatic } = await findLocalMatches(client, row, signal);
  if (!automatic) return '';
  const lrc = await findLocalLrc(client, automatic, signal);
  if (!lrc) return '';
  let applied = false;
  await store.update(row.id, saved => {
    if (signal.aborted) return saved;
    const result = mergeMatch(saved, row, {}, lrc);
    applied = result !== saved;
    return result;
  });
  return applied && !signal.aborted ? lrc : '';
}

export async function completeLocalInfo(client, store, ids, signal, progress, { info = true, lyrics = false } = {}) {
  const missingTags = row => info && (!artistName(row.artist) || !row.album || !row.cover || !row.year || !row.number);
  const rows = (await store.list()).filter(row => ids.has(row.id) && localQuery(row) &&
    (missingTags(row) || (lyrics && !row.lyrics)));
  let filled = 0, failed = 0, lrcCount = 0, lrcFailures = 0;
  // The server accepts only the latest search in a session.
  for (const [index,row] of rows.entries()) {
    signal.throwIfAborted();
    progress(index + 1, rows.length);
    try {
      const { automatic } = await findLocalMatches(client, row, signal);
      if (!automatic) continue;
      const edits = missingTags(row) ? await missingInfo(client, row, automatic, signal) : {};
      let lrc = '', lookupError;
      if (lyrics && !row.lyrics) {
        try { lrc = await findLocalLrc(client, automatic, signal); }
        catch (error) { signal.throwIfAborted(); lookupError = error; }
      }
      signal.throwIfAborted();
      if (lookupError && !Object.keys(edits).length) throw lookupError;
      if (!lrc && !Object.keys(edits).length) continue;
      let changed = false, addedLrc = false;
      await store.update(row.id, saved => {
        if (signal.aborted) return saved;
        const result = mergeMatch(saved, row, edits, lrc);
        changed = result !== saved;
        addedLrc = changed && Boolean(lrc) && !saved.lyrics;
        return result;
      });
      if (changed) filled++;
      if (addedLrc) lrcCount++;
      if (lookupError) {
        lrcFailures++;
        if ([401,403,429].includes(lookupError.status)) break;
      }
    } catch (error) {
      signal.throwIfAborted();
      failed++;
      if (error.name === 'AbortError' || [401,403,429].includes(error.status)) break;
    }
  }
  return { filled, failed, pending:rows.length - filled - failed, ...(lyrics && { lrcCount, lrcFailures }) };
}
