import { sameRecording } from './song-versions.js';

const STORAGE_PREFIX = 'tongpin-discovery-hidden-tracks:';
const MAX_HIDDEN = 40;

export function discoveryFeedback(storage, username) {
  const key = STORAGE_PREFIX + username;
  let hidden = [];
  try {
    const stored = JSON.parse(storage?.getItem(key) || '[]');
    if (Array.isArray(stored)) hidden = stored.filter(track => typeof track?.id === 'string').slice(-MAX_HIDDEN);
  } catch { /* Storage can be disabled. Feedback still works during the session. */ }

  const matches = (first, second) => first.id === second.id || sameRecording(first, second);
  const persist = () => {
    try { storage?.setItem(key, JSON.stringify(hidden)); }
    catch { /* Keep local feedback active for this session. */ }
  };
  return {
    get lastHidden() { return hidden.at(-1)?.title || ''; },
    get lastHiddenShelf() { return hidden.at(-1)?.shelf === 'for-you' ? 'for-you' : 'discovery'; },
    visible(tracks, limit = 10) {
      return tracks.filter(track => !hidden.some(item => matches(item, track))).slice(0, limit);
    },
    hide(track, shelf = 'discovery') {
      if (!track?.id || hidden.some(item => matches(item, track))) return;
      const { id, title, artist, duration, album } = track;
      hidden = [...hidden, { id, title, artist, duration, album, shelf }].slice(-MAX_HIDDEN);
      persist();
    },
    undo() { hidden.pop(); persist(); },
  };
}
