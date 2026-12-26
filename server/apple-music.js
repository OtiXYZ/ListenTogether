import { appleMusicLinkId, isAppleMusicLink } from '../public/apple-music-link.js';
import { jsonRequest, ProviderError, responseText, timedFetch } from './music-providers.js';
import { SEARCH_TIMEOUT_MS } from './music-search.js';

const encoder = new TextEncoder();
const appleId = value => typeof value === 'string' && /^[A-Z0-9]{10}$/.test(value);
const invalidConfig = () => new ProviderError('APPLE_MUSIC_CONFIG_INVALID', 'Apple Music 开发者配置无效或已过期，请联系站点管理员。', 503);
const cancelled = () => new ProviderError('REQUEST_ABORTED', '搜索已取消。', 499);

export function appleMusicConfigured(env = {}) {
  return Boolean(env.APPLE_MUSIC_DEVELOPER_TOKEN ||
    (env.APPLE_MUSIC_TEAM_ID && env.APPLE_MUSIC_KEY_ID && env.APPLE_MUSIC_PRIVATE_KEY));
}

function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function decodePart(value) {
  return JSON.parse(atob(value.replaceAll('-', '+').replaceAll('_', '/')));
}

export function appleTokenExpiresAt(developerToken) {
  return decodePart(developerToken.split('.')[1]).exp * 1000;
}

// Only accept a developer JWT here. Never publish the value of an arbitrary
// server secret or an accidentally pasted private key to MusicKit JS.
function configuredToken(value) {
  const token = value.trim();
  if (token.length > 8192 || !/^[\w-]+\.[\w-]+\.[\w-]{86}$/.test(token)) throw invalidConfig();
  const [header, payload] = token.split('.', 2).map(decodePart);
  const now = Math.floor(Date.now() / 1000);
  if (header.alg !== 'ES256' || !appleId(header.kid) || !appleId(payload.iss)
    || !Number.isSafeInteger(payload.iat) || !Number.isSafeInteger(payload.exp)
    || payload.iat > now || payload.exp <= now || payload.exp > now + 15_777_000) throw invalidConfig();
  return token;
}

function webOrigins(env) {
  const entries = [env.PUBLIC_ORIGIN, env.PUBLIC_DIRECT_ORIGIN, env.PUBLIC_MUSIC_ORIGIN];
  return entries.filter(Boolean).map(value => {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password ||
        url.pathname !== '/' || url.search || url.hash) throw invalidConfig();
    return url.origin;
  });
}

// Apple recommends binding browser tokens to the site's allowed origins.
// Catalog requests originate on the server and use a separate signed JWT.
async function developerToken(env, browser) {
  if (!appleMusicConfigured(env)) {
    throw new ProviderError('APPLE_MUSIC_NOT_CONFIGURED', '此站点尚未配置 Apple Music。', 503);
  }
  try {
    if (env.APPLE_MUSIC_DEVELOPER_TOKEN) return configuredToken(env.APPLE_MUSIC_DEVELOPER_TOKEN);
    const { APPLE_MUSIC_KEY_ID: kid, APPLE_MUSIC_TEAM_ID: iss } = env;
    if (!appleId(kid) || !appleId(iss)) throw invalidConfig();
    const pem = env.APPLE_MUSIC_PRIVATE_KEY.replaceAll('\\n', '\n').trim();
    const encoded = pem.match(/^-----BEGIN\s+PRIVATE KEY-----\r?\n([A-Za-z0-9+/=\r\n]+)\r?\n-----END\s+PRIVATE KEY-----$/)?.[1];
    if (!encoded) throw invalidConfig();
    const der = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
    const key = await crypto.subtle.importKey('pkcs8', der, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    const iat = Math.floor(Date.now() / 1000);
    const payload = { iss, iat, exp: iat + 12 * 60 * 60 };
    const origins = browser ? webOrigins(env) : [];
    if (origins.length) payload.origin = origins;
    const input = [{ alg: 'ES256', kid }, payload].map(part => base64url(encoder.encode(JSON.stringify(part)))).join('.');
    const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, encoder.encode(input));
    return input + '.' + base64url(new Uint8Array(signature));
  } catch {
    throw invalidConfig();
  }
}

export async function appleDeveloperToken(env) {
  return developerToken(env, true);
}

export function appleArtworkURL(value) {
  if (typeof value !== 'string' || value.length > 2000) return '';
  try {
    const url = new URL(value.replaceAll('{w}', '600').replaceAll('{h}', '600'));
    if (url.protocol !== 'https:' || url.port || url.username || url.password ||
        !/^is\d+(?:-ssl)?\.mzstatic\.com$/.test(url.hostname) || !url.pathname.startsWith('/image/')) return '';
    return url.href;
  } catch {
    return '';
  }
}

const safeText = value => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f-\u009f]/gu, '').trim().slice(0, 300) : '';

function catalogTrack(row, storefront) {
  const sourceId = row?.id;
  const data = row?.attributes;
  // An entry may offer only an audio preview. Only playParams identifies
  // catalog content available to subscribers in this storefront.
  if (row?.type !== 'songs' || typeof sourceId !== 'string' || !/^[1-9]\d{0,19}$/.test(sourceId)
    || data?.playParams?.kind !== 'song' || data.playParams.id !== sourceId) return null;
  const title = safeText(data.name);
  const artist = safeText(data.artistName);
  const millis = data.durationInMillis;
  if (!title || !artist || !Number.isSafeInteger(millis) || millis <= 0 || millis > 86_400_000) return null;
  const isrc = safeText(data.isrc).toUpperCase();
  return {
    id: 'apple:' + sourceId, platform: 'apple', sourceId, storefront,
    title, artist, album: safeText(data.albumName), duration: millis / 1000,
    ...(/^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(isrc) ? { isrc } : {}),
    cover: appleArtworkURL(data.artwork?.url),
    sourceUrl: `https://music.apple.com/${storefront}/song/${sourceId}`,
  };
}

async function catalogSongs(base, songId, query, count, options) {
  if (songId) {
    const response = await timedFetch(`${base}/songs/${songId}`, options);
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      // A valid link can be unavailable in the listener's storefront.
      if (response.status === 404) return [];
      throw new Error();
    }
    const rows = JSON.parse(await responseText(response, options))?.data;
    if (!Array.isArray(rows)) throw new Error();
    return rows.filter(row => row?.id === songId);
  }
  const params = new URLSearchParams({ term: query, types: 'songs', limit: String(count) });
  const { results } = await jsonRequest(`${base}/search?${params}`, options);
  if (!results || typeof results !== 'object' || Array.isArray(results) ||
      (results.songs !== undefined && !Array.isArray(results.songs?.data))) throw new Error();
  return results.songs?.data ?? [];
}

export async function searchAppleMusic(input, { env, storefront = 'cn', limit = 20, signal, fetchImpl = fetch } = {}) {
  const songId = appleMusicLinkId(input);
  if (!songId && isAppleMusicLink(input)) {
    throw new ProviderError('INVALID_APPLE_MUSIC_LINK', '请粘贴 Apple Music 单曲链接，或输入 apple:歌曲编号。', 400);
  }
  const query = songId ? 'apple:' + songId : typeof input === 'string' ? input.trim() : '';
  if (!query || [...query].length > 80 || (!songId && /[\u0000-\u001f\u007f-\u009f]/u.test(input))) {
    throw new ProviderError('INVALID_SEARCH_QUERY', '请输入 1 到 80 个字的歌名、歌手或专辑。', 400);
  }
  if (typeof storefront !== 'string' || !/^[A-Za-z]{2}$/.test(storefront)) {
    throw new ProviderError('INVALID_APPLE_STOREFRONT', 'Apple Music 商店地区无效。', 400);
  }
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 30) {
    throw new ProviderError('INVALID_SEARCH_LIMIT', '每次搜索最多返回 30 首歌曲。', 400);
  }
  if (signal?.aborted) throw cancelled();
  const token = await developerToken(env, false);
  if (signal?.aborted) throw cancelled();
  const region = storefront.toLowerCase();
  const count = Math.min(limit, 25);
  const base = `https://api.music.apple.com/v1/catalog/${region}`;
  const deadline = AbortSignal.timeout(SEARCH_TIMEOUT_MS);
  const platform = 'apple';
  try {
    const rows = await catalogSongs(base, songId, query, count, {
      headers: { Authorization: 'Bearer ' + token }, maxBytes: 1024 * 1024, fetchImpl,
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    });
    if (signal?.aborted) throw cancelled();
    const tracks = new Map();
    for (const row of rows.slice(0, count)) {
      const track = catalogTrack(row, region);
      if (track && !tracks.has(track.id)) tracks.set(track.id, track);
    }
    return { query, platform, tracks: [...tracks.values()], platforms: [{ platform, state: 'ok', total: null }] };
  } catch {
    if (signal?.aborted) throw cancelled();
    return { query, platform, tracks: [], platforms: [{ platform, state: 'error', total: null, message: 'Apple Music 搜索暂时不可用，请稍后重试。' }] };
  }
}
