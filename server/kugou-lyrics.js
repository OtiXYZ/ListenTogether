import { KUGOU_SOURCE_ID } from '../public/catalog-sources.js';
import { kugouLrc, matchesKugouLyrics } from '../public/kugou-lrc.js';
import { ProviderError } from './music-providers.js';

const empty = () => ({ lrc: '', translation: '', instrumental: false });
const validResponse = body => body && (body.status == null || Number(body.status) === 200 || Number(body.status) === 1)
  && (body.error_code == null || Number(body.error_code) === 0);

// Lyrics IDs are separate from track IDs. Prefer the exact recording, and
// require matching credits, version and duration even on a hash lookup.
function selectCandidate(track, candidates, duration) {
  if (!Array.isArray(candidates)) return null;
  let best = null;
  for (const candidate of candidates.slice(0, 30)) {
    if (!candidate || !matchesKugouLyrics(track, candidate.song, candidate.singer)) continue;
    const hash = candidate.hash || candidate.filehash;
    if (hash && (typeof hash !== 'string' || hash.toUpperCase() !== track.sourceId)) continue;
    const difference = Math.abs(Number(candidate.duration) - duration);
    if (!Number.isFinite(difference) || difference > 3000 || !(Number(candidate.duration) > 0)) continue;
    const id = String(candidate.id);
    const { accesskey } = candidate;
    if (!/^[1-9]\d{0,19}$/.test(id) || typeof accesskey !== 'string' || !/^[a-z0-9_-]{1,256}$/i.test(accesskey)) continue;
    const score = difference + (hash ? 0 : 3001);
    if (!best || score < best.score) best = { id, accesskey, score };
  }
  return best;
}

export async function fetchKugouLyrics(track, { signal, callKugou }) {
  const hash = track?.sourceId;
  if (track?.platform !== 'kugou' || typeof hash !== 'string' || !KUGOU_SOURCE_ID.test(hash) || track.id !== 'kugou:' + hash
    || !Number.isFinite(track.duration) || track.duration < 1 || track.duration > 86400
    || !matchesKugouLyrics(track, track.title, track.artist) || track.title.length > 250 || track.artist.length > 250) return empty();
  const duration = Math.round(track.duration * 1000);
  try {
    signal?.throwIfAborted();
    const found = await callKugou('search_lyric', {
      hash, keywords: track.artist + ' - ' + track.title, duration, man: 'yes',
    }, { signal });
    signal?.throwIfAborted();
    const match = validResponse(found) && selectCandidate(track, found.candidates, duration);
    if (!match) return empty();
    // The SDK defaults to KRC. Explicitly request only its UTF-8 LRC branch.
    const result = await callKugou('lyric', {
      id: match.id, accesskey: match.accesskey, fmt: 'lrc', decode: true,
    }, { signal });
    signal?.throwIfAborted();
    if (!validResponse(result) || (result.id != null && String(result.id) !== match.id)
      || (result.fmt != null && result.fmt !== 'lrc')) return empty();
    return kugouLrc(result.decodeContent, track) || empty();
  } catch {
    signal?.throwIfAborted();
    // The SDK's errors may include request URLs and transient access keys.
    throw new ProviderError('LYRICS_UNAVAILABLE', '酷狗音乐暂时无法提供歌词，请稍后重试。', 502);
  }
}
