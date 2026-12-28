// Server and Web clients agree on recording identities and on every external
// link. None of these metadata URLs is an audio playback grant.
export const KUGOU_SOURCE_ID = /^[A-F0-9]{32}$/;
// Extract an identity only. A shared address is never a fetch destination.
export function kugouLinkHash(input) {
  if (typeof input !== 'string' || input.length > 1000 || /[\x00-\x1f\x7f-\x9f\\]/.test(input)) return '';
  const value = input.trim();
  const direct = /^kugou:([a-f0-9]{32})$/i.exec(value);
  if (direct) return direct[1].toUpperCase();
  const links = value.match(/https?:\/\/[^\s<>"'，。！？）】]+/gi);
  if (links?.length !== 1) return '';
  let url;
  try { url = new URL(links[0]); } catch { return ''; }
  if (url.username || url.password || url.port || !['www.kugou.com', 'm.kugou.com', 'kugou.com', 'wwwapi.kugou.com'].includes(url.hostname)
    || !/^\/(?:song(?:\/[\w-]+(?:\.html)?)?|share\/song\.html|yy\/song\/[\w-]+\.html)\/?$/.test(url.pathname)) return '';
  const hashes = [...url.searchParams.getAll('hash'), ...new URLSearchParams(url.hash.slice(1)).getAll('hash')];
  const hash = hashes.length === 1 ? hashes[0].toUpperCase() : '';
  return KUGOU_SOURCE_ID.test(hash) ? hash : '';
}

export function kugouSongURL(sourceId) {
  return typeof sourceId === 'string' && KUGOU_SOURCE_ID.test(sourceId)
    ? `https://www.kugou.com/song/#hash=${sourceId}` : '';
}

export function kugouCover(value) {
  // Restrict artwork to the observed album CDN and its static image paths.
  if (typeof value !== 'string' || !/^https?:\/\/imge\.kugou\.com\/stdmusic\/(?:\{size\}|\d{1,4})\/\d{8}\/\d{1,40}\.(?:jpg|png)$/.test(value)) return '';
  return value.replace(/^http:/, 'https:').replace('{size}', '400');
}

// Artist portraits and playlist artwork are for navigation only. Keep the
// audio player's album artwork proxy restricted to kugouCover.
export function kugouDiscoveryCover(value) {
  if (typeof value === 'string' && /^https?:\/\/(?:singerimg\.kugou\.com\/uploadpic\/softhead|c[1-4]\.kgimg\.com\/custom|imge\.kugou\.com\/soft\/collection)\/(?:\{size\}|\d{1,4})\/\d{8}\/\d{1,40}\.(?:jpg|png)$/.test(value)) {
    return value.replace(/^http:/, 'https:').replace('{size}', '400');
  }
  return kugouCover(value);
}

export const BODIAN_SOURCE_ID = /^[1-9]\d{0,19}$/;
export function bodianSongURL(sourceId) {
  if (typeof sourceId !== 'string' || !BODIAN_SOURCE_ID.test(sourceId)) return '';
  return `https://h5app.kuwo.cn/m/bodian/playMusic.html?uid=-1&musicId=${sourceId}&opusId=`;
}

export function bodianCover(value) {
  if (typeof value !== 'string' || value.length > 2000) return '';
  const artwork = /^https?:\/\/img[1-4]\.kuwo\.cn\/star\/(?:albumcover|starheads)\/(?:[\w-]+\/)+[\w-]+\.(?:jpg|png)$/;
  const hashed = /^https?:\/\/wimg1\.kuwo\.cn\/[a-f0-9]{32}$/;
  return artwork.test(value) || hashed.test(value) ? value.replace(/^http:/, 'https:') : '';
}

// Discovery is narrower than playback. Keep saved Bodian IDs and licensed files usable.
export const searchPlatforms = Object.freeze(['netease', 'qq', 'kugou', 'bilibili']);

const catalogs = {
  kugou: { id: KUGOU_SOURCE_ID, cover: kugouCover, link: kugouSongURL, name: '酷狗音乐', referer: 'https://www.kugou.com/' },
  bodian: { id: BODIAN_SOURCE_ID, cover: bodianCover, link: bodianSongURL, name: '波点音乐', referer: 'https://h5app.kuwo.cn/' },
};

export const catalogSource = platform => typeof platform === 'string' && Object.hasOwn(catalogs, platform) ? catalogs[platform] : null;

// Room requests change the queue action only. Keep catalogOnly intact for
// personal playback, version matching and saved library metadata.
export function roomKugouRequest(track, state) {
  return state?.playbackScope === 'room' && state.sourceSharing?.kugou?.active === true
    && track?.platform === 'kugou' && track.kugouRestricted === true && track.catalogOnly === true;
}

export function catalogTrackLabel(track, state) {
  if (roomKugouRequest(track, state)) return '房间会员增益';
  if (!catalogSource(track?.platform)) return '';
  if (track.catalogOnly === true) return '仅曲目信息';
  if (track.catalogOrigin === 'kugou') return '酷狗点播';
  if (track.catalogOrigin === 'kugou-cloud') return '酷狗云盘';
  return track.catalogOnly === false ? '授权曲库' : '';
}

// Only complete tracks on observed Kugou playback hosts. Never accept
// preview paths, non-HTTPS links, credentials, arbitrary ports or query data.
export function kugouStreamURL(value, { lossless = false, account = false } = {}) {
  if (lossless && typeof value === 'string' && value.endsWith('.flac') && value.length < 512) {
    return kugouStreamURL(value.slice(0, -5) + '.mp3', { account }) ? value : '';
  }
  if (typeof value !== 'string' || value.length >= 512) return '';
  const match = /^https:\/\/(sharefs(?:\.tx)?|fsandroid|fsmobile\.tx)\.kugou\.com\/[A-Za-z0-9_-]{12}\/[A-Za-z0-9_-]{32}\/v3\/[A-Za-z0-9_-]{32}\/yp\/full\/[A-Za-z0-9_-]{1,180}\.mp3$/.exec(value);
  return match && (account || match[1].startsWith('sharefs')) ? value : '';
}
