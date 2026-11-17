import { appPath } from './app-path.js';

/** Use the authenticated track lookup rather than accepting a proxy URL. */
export function neteaseArtworkPath(trackId, playbackPath = path => path) {
  return typeof trackId === 'string' && /^netease:[1-9]\d{0,19}$/.test(trackId)
    ? appPath(playbackPath(`/api/artwork?trackId=${encodeURIComponent(trackId)}`)) : '';
}
