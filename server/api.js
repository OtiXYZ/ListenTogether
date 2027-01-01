import { createPlaylistRepair, repairStatus } from './playlist-repair.js';
/**
 * Small, single-room listening API. Music sources normally use direct CDN URLs.
 * Bilibili uses an authenticated stream for its required referrer.
 * Hosted accounts use device credentials. Loopback development can use test names.
 */
import { artistCatalog, groupArtistHits, prepareArtist, validCatalogId } from './artist-catalog.js';
import { attachReactions, carryReactions, react } from './room-reactions.js';
import { operations, noticeFeed } from './operations.js';
import { timingSafeEqual } from 'node:crypto';
import {
  clearPasswordAttempts, hashAccountPassword, matchesAccountPassword, MAX_ACCOUNT_PASSWORD,
  MIN_ACCOUNT_PASSWORD, readAccountPassword, recordPasswordAttempt, setFirstAccountPassword, validAccountPassword,
} from './account-passwords.js';
import { kugouDiscovery, readKugouPage } from './kugou-discovery.js';
import { kugouLibrary } from './kugou-library.js';
import { resolveKugouMember } from './kugou-member.js';
import { songRecognition } from './song-recognition.js';
import { catalogSource, searchPlatforms, kugouLinkHash, kugouStreamURL } from '../public/catalog-sources.js';
import { kugouCandidate, resolveKugou as providerKugou } from './kugou.js';
import { ResolverCache } from './resolver-cache.js';
import { MAX_IMPORT_TRACKS, MAX_MUSIC_PAGE_TRACKS, ProviderError, normalizePlaylistImportInput, parseRequestedQuality, qqTrackBadges, validateAudioUrl } from './music-providers.js';
import { smartResults, smartRules } from './smart-playlists.js';
import { canRemovePlaylistDuplicates } from '../public/playlist-organization.js';
import { MAX_SAVED_PLAYLISTS, createPlaylistImportJobs } from './playlist-import-jobs.js';
import { createClientDiagnostics, MAX_BATCH_BYTES, PLAYBACK_FEEDBACK_PATH, playbackFeedback } from './client-diagnostics.js';
import { BILIBILI_SOURCE_ID, bilibiliVideoURL, readBilibiliTrack, readBilibiliVideo, streamBilibiliAudio } from './bilibili.js';

import { createPlaybackSpaces, sessionSoloId, LEGACY_ROOM_ID } from './playback-spaces.js';
import { changeRoomMode, commitRoomDraw, prepareRoomDraw, randomRoom, roomPlayback, roomPool, ROOM_POOL_LIMIT, usesRoomPool } from './room-playback.js';
import { createTrackDiscovery, STARTER_TRACKS } from './recommendations.js';
import { createHomeRecommendations, readSimilarTracks } from './home-recommendations.js';
import { chooseRoomSuggestions, roomKnowsRecording, roomNeedsSuggestions, roomSuggestionSources } from './room-suggestions.js';
import { duoSpace, duoSelection, renameDuo } from './duo-space.js';
import { fixedRecapRoom, prepareRecapEntry, readRoomRecaps, recapPlayback, recapTrack } from './room-recaps.js';
import { prepareRoomPlaylist, editRoomPlaylist, playlistSummary, roomPlaylist, roomPlaylists, verifyPlaylistVersion } from './room-playlists.js';
import { createHomeCharts } from './home-charts.js';
import { createHomeDaily, QQ_DAILY_KEY_URL, validQQDailyKey } from './home-daily.js';
import { createRoomReadiness } from './room-readiness.js';
import { compareSources, sameRecording } from '../public/song-versions.js';
import { NEXT_PRELOAD_WINDOW } from '../public/playback-sync.js';
import { preferences, readReport, renameReports, reportPeriod, updateReports } from './listening-reports.js';
import { normalizeListeningReport, readAccountListening, recordAccountListening, renameAccountListening, pruneAccountListening } from './listening-stats.js';
import {
  beginSoloPlaylist, boundSoloOrder, clearSoloQueue, forgetSoloQueueTrack, initialSoloPlayback,
  playbackOrder, queueSoloTrack, rememberSoloTrack, reopenSoloLoop, updatePlaybackOrder,
} from './solo-playback.js';

const DEFAULT_WHITELIST = ['听众'];
const COOKIE = 'tongpin_sid';
const SESSION_AGE = 30 * 24 * 60 * 60 * 1000;
const PRESENCE_AGE = 30_000;
const BODY_LIMIT = 12_000;
const PROFILE_BODY_LIMIT = 25_000;
const AVATAR_IMAGE_LIMIT = 24_000;
const ROOM_ID = LEGACY_ROOM_ID;
const ROOM_ACTIVITY_LIMIT = 20;
const DEFAULT_AVATAR_COLORS = [
  '#a34836', '#356d56', '#35649a', '#8d4a83', '#89651f', '#28737a', '#6755a0', '#934966', '#5f6731', '#4f6172', '#8a562d', '#497144',
  '#8c3435', '#1f665e', '#465389', '#79526b', '#785d2a', '#336878', '#62477c', '#a44260', '#546024', '#415b66', '#955136', '#3f6543',
  '#b04b43', '#387a63', '#30628d', '#965284', '#82681b', '#2d7779', '#6d60a0', '#914357', '#606e3b', '#536b80', '#9c6634', '#3b7055',
  '#823e32', '#285e4f', '#31537b', '#763862', '#73521f', '#206568', '#5d498e', '#83444d', '#526238', '#485567', '#754829', '#4e663d',
  '#9c4749', '#296a65', '#3d569d', '#85456e', '#79642f', '#416974', '#70598a', '#9d466f', '#596337', '#465d82', '#85533f', '#3f6a40',
];
const clone = value => JSON.parse(JSON.stringify(value));
const majority = count => Math.floor(Math.max(1, count) / 2) + 1;
const providerImport = async (...args) => (await import('./music-providers.js')).importPlaylist(...args);
const providerResolve = async (...args) => (await import('./music-providers.js')).resolveTrack(...args);
const providerMembership = async (...args) => (await import('./music-providers.js')).checkMusicMembership(...args);
const providerLyrics = async (...args) => (await import('./music-providers.js')).fetchLyrics(...args);
const providerArtwork = async (...args) => (await import('./music-providers.js')).fetchArtwork(...args);
const providerMusicPage = async (...args) => (await import('./music-providers.js')).readPublicMusicPage(...args);
const providerSearch = async (...args) => (await import('./music-search.js')).searchTracks(...args);
const SEARCH_TTL = 10 * 60 * 1000;
const SEARCH_SESSIONS = 64;
const SEARCH_TRACKS = 160;
const TRACK_VIP_CACHE_LIMIT = 4096;
const MAX_CUSTOM_PLAYLIST_TRACKS = MAX_IMPORT_TRACKS;
const SHARED_QUEUE_LIMIT = 100;
const SOLO_QUEUE_LIMIT = MAX_IMPORT_TRACKS;
const SOLO_ACTIONS = new Set(['play-list', 'play-catalog', 'radio-continue', 'solo-autoplay', 'play-next', 'reorder', 'clear-queue', 'previous', 'playback-order', 'sleep-after-track', 'replace-source', 'takeover']);
const PLAYBACK_INTENT_ACTIONS = new Set(['play', 'pause', 'seek', 'ended', 'next', 'play-list', 'play-next', 'previous', 'playback-order', 'sleep-after-track', 'replace-source', 'takeover', 'room-playlist-start', 'play-catalog', 'radio-continue', 'solo-autoplay']);
// Native clients poll every three seconds. Let the old output see its loss of ownership first.
const SOLO_TRANSFER_LEAD_MS = 3500;
const PLAYLIST_NAME_MAX = 40;
const PLAYLIST_REFRESH_TIMEOUT_MS = 12_000;
const MAX_OPEN_PLAYLIST_REFRESHES = 8;
const MUSIC_PLATFORMS = ['netease', 'qq'];
const IMPORT_PLATFORMS = [...MUSIC_PLATFORMS, 'kugou'];
const SEARCH_PLATFORMS = [...MUSIC_PLATFORMS, 'bilibili'];
const XENO_PATHS = new Set(['/api/xeno/search', '/api/xeno/request', '/api/xeno/events', '/api/xeno/playing']);
const XENO_TOKEN = /^[a-f0-9]{64}$/;
const XENO_REQUEST_ID = /^[A-Za-z0-9_-]{1,80}$/;
const XENO_RECORD_LIMIT = 128;
const XENO_SEARCH_LIMIT = 8;
const XENO_EVENT_AGE = 120_000;
const membershipPlatforms = env => {
  const platforms = [...MUSIC_PLATFORMS];
  if (env.MUSIC_ACCOUNTS?.supports?.('bilibili')) platforms.push('bilibili');
  if (env.MUSIC_ACCOUNTS?.supports?.('kugou')) platforms.push('kugou');
  return platforms;
};
// Admission is tied to the exact recording. Playback always checks its own grant.
async function requireCatalogAudio(env, track, selection) {
  if (selection?.id === track.id && kugouCandidate(track, { account: true })
    && Boolean(selection.kugouRestricted) === Boolean(track.kugouRestricted)
    && selection.duration === track.duration && selection.kugouFileSize === track.kugouFileSize
    && selection.kugouMixId === track.kugouMixId) return;
  if (!await env?.CATALOG_LIBRARY?.has(track)) {
    bad('AUDIO_UNAVAILABLE', '授权曲库中没有这首歌，可打开原曲页或查找同版本。', 422);
  }
}
const searchPlatformNames = { kugou: '酷狗音乐', bodian: '波点音乐', netease: '网易云', qq: 'QQ音乐', bilibili: 'B 站' };

const completeSource = (source, time) => source?.kind === 'full' && !source.preview
  && (source.expiresAt == null || (Number.isFinite(source.expiresAt) && source.expiresAt > time));

function betterBilibiliAudio(candidate, own) {
  if (!candidate || !own) return Boolean(candidate);
  if (candidate.lossless !== own.lossless) return candidate.lossless === true;
  if (candidate.sampleRate && own.sampleRate && candidate.sampleRate !== own.sampleRate) return candidate.sampleRate > own.sampleRate;
  if (candidate.bitDepth && own.bitDepth && candidate.bitDepth !== own.bitDepth) return candidate.bitDepth > own.bitDepth;
  return (candidate.bitrate || 0) > (own.bitrate || 0);
}
function betterKugouAudio(candidate, own) {
  if (!candidate || !own) return Boolean(candidate);
  const candidateLossless = candidate.lossless === true, ownLossless = own.lossless === true;
  if (candidateLossless !== ownLossless) return candidateLossless;
  const candidateHigh = candidate.level === 'high' || (candidate.bitrate || 0) >= 256000;
  const ownHigh = own.level === 'high' || (own.bitrate || 0) >= 256000;
  if (candidateHigh !== ownHigh) return candidateHigh;
  return candidateHigh && (candidate.bitrate || 0) > (own.bitrate || 0);
}
const MAX_SHARING_SESSIONS = 64;
const MEMBERSHIP_CHECK_LIMIT = 4;
const MEMBER_RECHECK_MS = 5 * 60_000;
const UNKNOWN_RECHECK_MS = 60_000;
const TRANSITION_GRACE_MS = 1_250;
const TRANSITION_TIMEOUT_MS = 8_000;
const TRANSITION_LEAD_MS = 750;
const SOLO_READY_LEAD_MS = 200;
const SOLO_DECODER_TAIL_MS = 1800;
// PlaybackDrift only seeks a buffered decoder above .55 s. Below that
// threshold a 2% rate correction may not catch up before the last frame.
// Bound how long to hold a valid end request, never how early to accept it.
const SOLO_DECODER_LEAD_MS = 550;
const HISTORY_REQUEST_MS = 10_000;
const ROOM_NETWORK_HEADER = 'X-Tongpin-Room-Network';

function stopSharing(offers, sidHash, platform) {
  if (!platform) { offers?.delete(sidHash); return; }
  const entry = offers?.get(sidHash);
  entry?.delete(platform);
  if (entry && !entry.size) offers.delete(sidHash);
}

async function onlineOffers(env, offers, names, time) {
  const checks = [];
  for (const [sidHash, entry] of offers) {
    for (const [platform, offer] of entry) {
      const { owner } = offer;
      const cookie = owner.expiresAt > time && names.includes(owner.username) && env.MUSIC_ACCOUNTS.cookie(owner, platform);
      if (!cookie) {
        stopSharing(offers, sidHash, platform);
      } else if (offer.fingerprint && env.PRESENCE.isOnline(sidHash, time)) {
        // Account replacement can happen outside this room. Do not retain the
        // old badge or wait for the five-minute renewal to notice the change.
        checks.push(tokenHash(cookie).then(fingerprint => {
          if (offers.get(sidHash)?.get(platform) !== offer) return;
          if (fingerprint !== offer.fingerprint || cookie !== env.MUSIC_ACCOUNTS.cookie(owner, platform)) {
            stopSharing(offers, sidHash, platform);
          } else if (offer.member && offer.checkAfter > time) return offer;
        }));
      }
    }
  }
  return (await Promise.all(checks)).filter(Boolean);
}

async function roomWithSharing(room, env, offers, names, session, time) {
  if (!offers) return room;
  const online = await onlineOffers(env, offers, names, time);
  const memberships = new Map();
  for (const { owner, platform } of online) {
    if (!memberships.has(owner.username)) memberships.set(owner.username, {});
    memberships.get(owner.username)[platform] = true;
  }
  const members = room.members.map(member => memberships.has(member.id)
    ? { ...member, musicMembership: memberships.get(member.id) } : member);
  return { ...room, members, sourceSharing: Object.fromEntries(membershipPlatforms(env).map(platform => [platform, {
    active: online.some(offer => offer.platform === platform),
    mine: online.some(offer => offer.platform === platform && offer.owner.sidHash === session.sidHash),
    connected: Boolean(env.MUSIC_ACCOUNTS.cookie(session, platform)),
  }])) };
}

/** Metadata only, private to the room session that obtained the search result. */
class SearchCatalog {
  constructor() { this.sessions = new Map(); }
  clear(sidHash) { this.sessions.delete(sidHash); }
  prune(now) {
    for (const [sid, tracks] of this.sessions) {
      for (const [id, entry] of tracks) if (entry.expiresAt <= now) tracks.delete(id);
      if (!tracks.size) this.sessions.delete(sid);
    }
  }
  add(sidHash, tracks, now) {
    this.prune(now);
    const own = this.sessions.get(sidHash) || new Map();
    for (const track of tracks) { own.delete(track.id); own.set(track.id, { track: clone(track), expiresAt: now + SEARCH_TTL }); }
    while (own.size > SEARCH_TRACKS) own.delete(own.keys().next().value);
    this.sessions.delete(sidHash);
    if (own.size) this.sessions.set(sidHash, own);
    while (this.sessions.size > SEARCH_SESSIONS) this.sessions.delete(this.sessions.keys().next().value);
  }
  get(sidHash, id, now) {
    this.prune(now);
    return this.sessions.get(sidHash)?.get(id)?.track;
  }
}

export class ApiError extends Error {
  constructor(status, code, message) { super(message); this.name = 'ApiError'; this.status = status; this.code = code; }
}
const bad = (code, message, status = 400) => { throw new ApiError(status, code, message); };
const json = (value, status = 200, headers = {}) => new Response(JSON.stringify(value), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers },
});
const parseJSON = (text, fallback) => { try { return JSON.parse(text); } catch { return fallback; } };
const whitelist = env => {
  const configured = typeof env.ALLOWED_USERNAMES === 'string' ? env.ALLOWED_USERNAMES.split(',').map(name => name.trim()).filter(Boolean) : [];
  return [...new Set(configured.length ? configured : DEFAULT_WHITELIST)].slice(0, 30);
};
const CLIENT_COOKIE = 'tongpin_client';
const NAME_MAX = 16;
const NAME_WINDOW = 24 * 60 * 60 * 1000;
const cleanName = value => {
  if (typeof value !== 'string') return '';
  const name = value.trim();
  const length = [...name].length;
  if (length < 1 || length > NAME_MAX || /[\u0000-\u001f\u007f]/.test(name)) return '';
  return name;
};
const clientCookieToken = request => {
  const token = namedCookie(request, CLIENT_COOKIE);
  return /^[a-f0-9]{64}$/.test(token) ? token : null;
};
const clientCookieValue = (request, value, env) => `${CLIENT_COOKIE}=${value}; Path=${sessionCookiePath(env)}; HttpOnly; SameSite=Lax; Max-Age=31536000${new URL(request.url).protocol === 'https:' ? '; Secure' : ''}`;
const hoursUntil = (now, since) => Math.max(1, Math.ceil((NAME_WINDOW - (now - since)) / 3_600_000));
const UPDATE_FOR_PASSWORDS = '请升级同频。已有账号请先设置密码，再继续登录。';
const ACCOUNT_DEVICE_REQUIRED = '请在注册或已登录过此账号的设备上设置密码。';
const INVALID_ACCOUNT_LOGIN = '用户名或密码不正确。老账号可先在原设备设置密码。';

function confirmedAccountPassword(data) {
  if (data.password === undefined) bad('account-password-required', UPDATE_FOR_PASSWORDS, 403);
  if (!validAccountPassword(data.password)) {
    bad('invalid-account-password', `密码需要 ${MIN_ACCOUNT_PASSWORD} 到 ${MAX_ACCOUNT_PASSWORD} 个字符。`);
  }
  if (data.password !== data.confirmPassword) bad('account-password-mismatch', '两次输入的密码不一致。');
  return data.password;
}

async function signupClientHash(env, username) {
  const account = await env.DB.prepare('SELECT signup_client_hash FROM user_accounts WHERE username = ?').bind(username).first();
  return account?.signup_client_hash;
}

function isAccountDevice(db, username, ownerHash, clientHash) {
  if (!clientHash) return false;
  return ownerHash ? ownerHash === clientHash : db.prepare('SELECT 1 FROM account_devices WHERE username = ? AND client_hash = ?')
    .bind(username, clientHash).first();
}

/** Configured names plus self-registered names, minus names a user has renamed away from. */
async function nameRegistry(db) {
  const rows = await db.prepare('SELECT username, 0 AS retired, rowid AS slot FROM user_accounts UNION ALL SELECT username, 1 AS retired, rowid AS slot FROM retired_names ORDER BY retired, slot').all();
  const registered = new Set();
  const retired = new Set();
  for (const row of rows.results || []) (row.retired ? retired : registered).add(String(row.username));
  return { registered, retired };
}

async function allowedNames(env) {
  const configured = whitelist(env);
  const load = async () => {
    const { registered, retired } = await nameRegistry(env.DB);
    return [...new Set([...configured.filter(name => !retired.has(name)), ...registered])];
  };
  return env.SESSION_CACHE ? env.SESSION_CACHE.get(`names:${JSON.stringify(configured)}`, load) : load();
}
const utf8 = new TextEncoder();
const hex = bytes => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
const tokenHash = async value => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', utf8.encode(value))));
const randomToken = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const sessionCookieName = env => {
  const name = env.SESSION_COOKIE_NAME ?? COOKIE;
  if (typeof name !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(name)) bad('invalid-cookie-config', '会话设置无效。', 500);
  return name;
};
const sessionCookiePath = env => {
  const path = env.COOKIE_PATH ?? '/';
  if (typeof path !== 'string' || !/^\/(?:[A-Za-z0-9_-]+\/)*$/.test(path)) bad('invalid-cookie-config', '会话设置无效。', 500);
  return path;
};
const namedCookie = (request, name) => request.headers.get('cookie')?.split(';').map(part => part.trim()).find(part => part.startsWith(`${name}=`))?.slice(name.length + 1) || '';
const cookieToken = (request, env) => namedCookie(request, sessionCookieName(env));
const privateCookie = (request, name, value, maxAge, env) => `${name}=${value}; Path=${sessionCookiePath(env)}; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${new URL(request.url).protocol === 'https:' ? '; Secure' : ''}`;
const cookieValue = (request, value, maxAge, env) => privateCookie(request, sessionCookieName(env), value, maxAge, env);

function deviceHash(token) {
  return tokenHash(`client:${token}`);
}

async function enrollAccountDevice(request, env, session, time) {
  const existing = clientCookieToken(request);
  const token = existing || randomToken();
  await env.DB.prepare(`INSERT OR IGNORE INTO account_devices (username, client_hash)
    SELECT username, ? FROM sessions WHERE sid_hash = ? AND username = ? AND expires_at > ?`)
    .bind(await deviceHash(token), session.sidHash, session.username, time).run();
  return existing ? {} : { 'set-cookie': clientCookieValue(request, token, env) };
}

async function recordPresence(env, session, time) {
  if (env.PRESENCE) env.PRESENCE.touch(session, time);
  else await env.DB.prepare('UPDATE sessions SET last_seen = ? WHERE sid_hash = ?').bind(time, session.sidHash).run();
}

async function body(request, limit = BODY_LIMIT, { checkOrigin = true } = {}) {
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('content-type') || '')) bad('json-required', '请求必须使用 JSON。', 415);
  const origin = request.headers.get('origin');
  if (checkOrigin && (!origin || origin !== new URL(request.url).origin || request.headers.get('sec-fetch-site') === 'cross-site')) bad('origin-mismatch', '请从同频网页发起操作。', 403);
  if (Number(request.headers.get('content-length') || 0) > limit) bad('body-too-large', '请求内容过长。', 413);
  const reader = request.body?.getReader();
  let length = 0;
  const chunks = [];
  if (reader) {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) { await reader.cancel(); bad('body-too-large', '请求内容过长。', 413); }
      chunks.push(value);
    }
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  const result = parseJSON(new TextDecoder().decode(bytes), null);
  if (!result || typeof result !== 'object' || Array.isArray(result)) bad('invalid-json', '请求内容无效。');
  return result;
}

async function authenticate(request, env, now, { required = true, names = null, revisionChecked = false, touchPresence = true } = {}) {
  if (env.SESSION_CACHE && !revisionChecked) await env.DB.refreshAuthRevision?.();
  const token = cookieToken(request, env);
  const sidHash = /^[a-f0-9]{64}$/.test(token) ? await tokenHash(token) : '';
  const load = () => env.DB.prepare('SELECT username, expires_at FROM sessions WHERE sid_hash = ?').bind(sidHash).first();
  const cache = env.SESSION_CACHE;
  let session;
  let allowed;
  for (let attempt = 0; attempt < 4; attempt++) {
    cache?.sync();
    const generation = cache?.generation;
    session = sidHash ? await (cache
      ? cache.get(`session:${sidHash}`, load, { expiresAt: value => value?.expires_at ?? 0 })
      : load()) : null;
    allowed = session && (cache || !names) ? await allowedNames(env) : names || [];
    cache?.sync();
    if (!cache || generation === cache.generation) break;
    if (attempt === 3) bad('authentication-busy', '登录状态正在更新，请稍后重试。', 503);
  }
  if (!session || session.expires_at <= now || !allowed.includes(session.username)) {
    env.PRESENCE?.forget(sidHash);
    if (session) await env.DB.prepare('DELETE FROM sessions WHERE sid_hash = ? AND username = ? AND expires_at = ?')
      .bind(sidHash, session.username, session.expires_at).run();
    if (required) bad('unauthorized', '请先输入名字登录。', 401);
    return null;
  }
  const authenticated = { username: session.username, sidHash, expiresAt: session.expires_at, allowedNames: allowed };
  if (typeof touchPresence === 'function' ? touchPresence(sidHash) : touchPresence) {
    await recordPresence(env, authenticated, now);
  }
  return authenticated;
}

function validAvatarImage(value) {
  const match = /^data:image\/(jpeg);base64,([A-Za-z0-9+/]+=*)$/.exec(value);
  if (!match || value.length > AVATAR_IMAGE_LIMIT || match[2].length % 4 !== 0) return false;
  let bytes;
  try { bytes = Uint8Array.from(atob(match[2]), char => char.charCodeAt(0)); } catch { return false; }
  if (match[1] === 'png') return bytes.length > 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[12] === 0x49 && bytes[13] === 0x48 && bytes[14] === 0x44 && bytes[15] === 0x52 && bytes[16] === 0 && bytes[17] === 0 && bytes[18] === 1 && bytes[19] === 0 && bytes[20] === 0 && bytes[21] === 0 && bytes[22] === 1 && bytes[23] === 0;
  if (match[1] === 'jpeg') return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  return bytes.length > 30 && String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP' && String.fromCharCode(...bytes.slice(12, 16)) === 'VP8X' && bytes[24] === 0 && bytes[25] === 0 && bytes[26] === 0 && bytes[27] === 0;
}

function validAvatar(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (Object.hasOwn(value, 'image')) return typeof value.image === 'string' && validAvatarImage(value.image) ? { image: value.image } : null;
  const text = typeof value.text === 'string' ? [...value.text.trim()].slice(0, 2).join('') : '';
  const color = typeof value.color === 'string' && /^#[a-f0-9]{6}$/i.test(value.color) ? value.color : '';
  return text && color ? { text, color } : null;
}

async function members(env, names, now, roomId) {
  const activeIds = env.PRESENCE?.activeSessionIds?.(now);
  let onlineRows;
  let profiles;
  let usernames;
  if (env.PRESENCE && !Array.isArray(activeIds)) {
    // Presence adapters without a session snapshot keep the two-step read.
    const valid = await env.DB.prepare('SELECT sid_hash, username FROM sessions WHERE expires_at > ?').bind(now).all();
    onlineRows = (valid.results || []).filter(row => names.includes(row.username) && env.PRESENCE.isOnline(row.sid_hash, now));
    usernames = [...new Set(onlineRows.map(row => row.username))].sort();
    const result = usernames.length ? await env.DB.prepare('SELECT username, avatar_json FROM user_profiles WHERE username IN (SELECT value FROM json_each(?))').bind(JSON.stringify(usernames)).all() : { results: [] };
    profiles = result.results || [];
  } else {
    // Only online candidate sessions reach the avatar join. SQLite still checks expiry/revocation.
    const query = `SELECT live.username, live.sid_hashes, user_profiles.avatar_json
      FROM (
        SELECT username, json_group_array(sid_hash) AS sid_hashes FROM sessions
        WHERE expires_at > ? AND ${env.PRESENCE ? 'sid_hash IN (SELECT value FROM json_each(?))' : 'last_seen >= ?'}
          AND username IN (SELECT value FROM json_each(?))
          ${roomId ? 'AND EXISTS (SELECT 1 FROM private_room_sessions WHERE sid_hash = sessions.sid_hash AND room_id = ?)' : ''}
        GROUP BY username
      ) AS live LEFT JOIN user_profiles ON user_profiles.username = live.username`;
    const candidates = env.PRESENCE ? JSON.stringify(activeIds) : now - PRESENCE_AGE;
    const valid = await env.DB.prepare(query).bind(now, candidates, JSON.stringify(names), ...(roomId ? [roomId] : [])).all();
    profiles = valid.results || [];
    onlineRows = profiles.flatMap(row => JSON.parse(row.sid_hashes)
      .filter(sidHash => !env.PRESENCE || env.PRESENCE.isOnline(sidHash, now))
      .map(sidHash => ({ sid_hash: sidHash, username: row.username })));
    usernames = [...new Set(onlineRows.map(row => row.username))].sort();
  }
  const avatars = new Map(profiles.map(row => [row.username, parseJSON(row.avatar_json, null)]));
  // Use the full account roster so a listener arriving or leaving never reassigns colors.
  const colors = new Map(names.map((name, index) => [name, DEFAULT_AVATAR_COLORS[index] || `#${index.toString(16).padStart(6, '0')}`]));
  // An active unclassified or normal device keeps its account from being marked weak.
  const notWeak = roomId && new Set(onlineRows.filter(row => !env.PRESENCE?.hasWeakNetwork?.(row.sid_hash, now))
    .map(row => row.username));
  return {
    members: usernames.map(name => ({ id: name, name, color: colors.get(name), initials: [...name][0], avatar: avatars.get(name) || null,
      ...(notWeak && !notWeak.has(name) ? { weakNetwork: true } : {}),
    })),
    sessionNames: new Map(onlineRows.map(row => [row.sid_hash, row.username])),
    sessions: new Set(onlineRows.map(row => row.sid_hash)),
    visits: new Map(onlineRows.map(row => [row.username, env.PRESENCE?.visit?.(row.sid_hash)])),
  };
}

function initialRoom(now) {
  return { roomName: '把日子慢慢听', playbackVersion: 0, current: null, queue: [], playing: false, queueFinished: false, position: 0, updatedAt: now, votes: [], recent: [], activities: [] };
}

async function roomRow(db, now, { initialize = true, id = ROOM_ID } = {}) {
  let row = await db.prepare('SELECT revision, state_json FROM room WHERE id = ?').bind(id).first();
  if (!row && !initialize) return { revision: 0, state: initialRoom(now) };
  if (!row) {
    if (id !== ROOM_ID && !id.startsWith('solo:')) bad('space-room-unavailable', '这个房间已离开或已过期，请重新加入。', 409);
    const state = initialRoom(now);
    if (id.startsWith('solo:')) state.roomName = '独自听';
    await db.prepare('INSERT OR IGNORE INTO room (id, revision, state_json) VALUES (?, ?, ?)').bind(id, 0, JSON.stringify(state)).run();
    row = await db.prepare('SELECT revision, state_json FROM room WHERE id = ?').bind(id).first();
  }
  if (!row) bad('room-unavailable', '房间暂时不可用，请刷新重试。', 503);
  const state = parseJSON(row.state_json, initialRoom(now));
  // Legacy snapshots keep the existing queue, but retired features must not
  // affect playback or expose private details to other listeners.
  delete state.scheduledRoom;
  delete state.scheduleOwner;
  delete state.ballot;
  delete state.roomTurns;
  state.playbackVersion = Number.isSafeInteger(state.playbackVersion) ? state.playbackVersion : 0;
  state.activities = Array.isArray(state.activities) ? state.activities : [];
  // Older rooms recorded natural completion as paused at the track's duration.
  state.queueFinished ??= !state.playing && state.current?.duration > 0 && state.position === state.current.duration;
  if (id.startsWith('solo:')) state.soloPlayback ??= initialSoloPlayback();
  return { revision: row.revision, state,
    recapPlayback: id !== ROOM_ID && !id.startsWith('solo:') && fixedRecapRoom(state) ? recapPlayback(state) : null };
}

function elapsed(state, now) {
  if (!state.current) return 0;
  return Math.min(state.current.duration || 24 * 60 * 60, Math.max(0, state.position + (state.playing ? Math.max(0, now - state.updatedAt) / 1000 : 0)));
}

function rememberCurrent(state, next) {
  if (!state.current || state.current.id === next?.id) return;
  state.recent = [state.current, ...(state.recent || []).filter(track => track.id !== state.current.id)].slice(0, 50);
}

function restartTrack(state, now, prepare = false) {
  state.position = 0;
  state.updatedAt = now;
  state.queueFinished = false;
  state.votes = [];
  state.playbackVersion++;
  delete state.transitionStartedAt;
  if (prepare) {
    state.playing = false;
    state.transitionStartedAt = now;
  }
}

function advance(state, now, prepare = false, natural = false, random = Math.random) {
  const preparing = state.transitionStartedAt != null;
  const solo = state.soloPlayback;
  let reopened = false;
  if (solo && state.current) {
    delete solo.sleepAfter;
    if (natural && solo.repeat === 'one') {
      restartTrack(state, now, true);
      return true;
    }
    if (!state.queue.length && solo.repeat === 'all') {
      reopenSoloLoop(state);
      reopened = true;
      if (natural && !state.queue.length) {
        restartTrack(state, now, true);
        return true;
      }
    }
  }
  if (randomRoom(state) && !state.queueFinished && state.current) {
    state.roomPlayback.pool = roomPool(state).filter(track => track.id !== state.current.id);
  }
  prepareRoomDraw(state, random);
  delete state.transitionStartedAt;
  state.playbackVersion++;
  commitRoomDraw(state);
  state.queueFinished = !state.queue.length;
  if (solo) solo.finishedNaturally = state.queueFinished && natural;
  if (!state.queue.length) {
    state.position = elapsed(state, now);
    state.playing = false;
    state.updatedAt = now;
    return false;
  }
  rememberCurrent(state, state.queue[0]);
  if (solo && !reopened) rememberSoloTrack(solo, state.current, SOLO_QUEUE_LIMIT);
  state.current = state.queue.shift();
  if (solo) forgetSoloQueueTrack(solo, state.current.id);
  prepareRoomDraw(state, random);
  state.position = 0;
  state.updatedAt = now;
  state.votes = [];
  if (prepare && (state.playing || preparing)) {
    state.playing = false;
    state.transitionStartedAt = now;
  }
  return true;
}

function advanceFromVote({ state, revision }, now, threshold, random = Math.random) {
  const fromTrackId = state.current?.id ?? null;
  if (!advance(state, now, true, false, random)) return false;
  state.lastVoteSkip = { revision: revision + 1, fromTrackId, toTrackId: state.current.id, threshold };
  return true;
}

// Only defer a natural end for live room outputs with a buffered tail.
// Keep the next track's entire startup lead for listeners still resolving it.
// The optional notice is scoped to the live room, never in snapshots or SQL.
const roomTails = new WeakMap();
function roomTail(space, state, online, now, report) {
  if (space.id === ROOM_ID || state.soloPlayback || !state.playing
    || !(state.current?.duration > state.position)) return null;
  const endAt = state.updatedAt + Math.round(1000 * (state.current.duration - state.position));
  let tail = roomTails.get(space.key);
  if (tail && (tail.version !== state.playbackVersion || tail.id !== state.current.id || tail.endAt !== endAt)) {
    if (online) roomTails.delete(space.key);
    tail = null;
  }
  if (report?.currentId === state.current.id && report.playbackVersion === state.playbackVersion
    && Number.isInteger(report.tailMs) && report.tailMs >= 140 && report.tailMs <= 480
    && endAt - now >= 300 && endAt - now <= 2500 && online.sessions.has(report.sidHash)) {
    if (!tail) {
      tail = { id: state.current.id, version: state.playbackVersion, endAt, deadlines: new Map() };
      roomTails.set(space.key, tail);
    }
    if (!tail.deadlines.has(report.sidHash)) {
      tail.deadlines.set(report.sidHash, endAt + Math.min(500, report.tailMs + 70));
    }
  }
  if (!tail) return null;
  if (online) {
    for (const id of tail.deadlines.keys()) if (!online.sessions.has(id)) tail.deadlines.delete(id);
  }
  if (now < Math.max(...tail.deadlines.values())) return tail.deadlines;
  if (online) roomTails.delete(space.key);
  return null;
}

// Reconcile even when no browser reports ended. The next track gets its own
// clock anchor rather than inheriting time lost to a delayed room update.
function reconcilePlayback(state, now, random = Math.random) {
  if (!state.playing) {
    if (!state.queueFinished || !state.queue.length) return false;
    state.playing = true;
    return advance(state, now, true, false, random);
  }
  if (!state.current?.duration || elapsed(state, now) < state.current.duration) return false;
  if (state.soloPlayback) {
    // An SSE read can advance the server just before the media element reports its end.
    // This marker corroborates that report. The server clock alone never counts a listen.
    state.soloPlayback.lastNaturalEnd = { track: state.current, version: state.playbackVersion, output: state.soloDevice || null };
  }
  if (state.soloPlayback?.sleepAfter?.trackId === state.current.id) {
    delete state.soloPlayback.sleepAfter;
    state.position = state.current.duration;
    state.updatedAt = now;
    state.playing = false;
    state.queueFinished = false;
    state.playbackVersion++;
    return true;
  }
  advance(state, now, true, true, random);
  return true;
}

function clearInactiveSleepTimer(state, online) {
  online = playbackListeners(state, online);
  const sleep = state.soloPlayback?.sleepAfter;
  if (!sleep) return false;
  if (sleep.trackId === state.current?.id && online.sessions.size === 1 && online.sessions.has(sleep.sidHash)) return false;
  delete state.soloPlayback.sleepAfter;
  return true;
}

function assertPlaybackIntent(data, state) {
  // Old clients may omit the generation; current clients always send both.
  if ((Object.hasOwn(data, 'currentId') && data.currentId !== (state.current?.id ?? null)) ||
      (Object.hasOwn(data, 'playbackVersion') && data.playbackVersion !== state.playbackVersion)) {
    bad('stale-playback', '播放状态已更新，正在重新同步。', 409);
  }
}

function playbackDevice(params) {
  const values = params.getAll('device');
  if (!values.length) return null;
  if (values.length !== 1 || !/^[a-f0-9]{32}$/.test(values[0])) bad('invalid-device', '播放设备标识无效。');
  return values[0];
}

function soloDecoderPending(state, online, now) {
  const { playing, current, position, updatedAt, soloDevice, soloPlayback } = state;
  return playing && soloPlayback && soloDevice?.decoderEnd === true && online.sessions.has(soloDevice.sidHash)
    && current?.duration > position && now < updatedAt + (current.duration - position) * 1000 + SOLO_DECODER_TAIL_MS;
}

function ownsSoloOutput(output, sidHash, device) {
  return Boolean(device && output?.sidHash === sidHash && output.device === device);
}

function finishedSolo(state) {
  return state.queueFinished === true && state.soloPlayback?.finishedNaturally === true;
}

function assertSoloOutput(state, sidHash, device) {
  if (state.soloDevice && !ownsSoloOutput(state.soloDevice, sidHash, device)) {
    bad('solo-output-remote', '请先在本机选择歌曲。', 409);
  }
}

function playbackListeners(state, online) {
  const owner = state.soloDevice?.sidHash;
  return owner ? { ...online, sessions: new Set(online.sessions.has(owner) ? [owner] : []) } : online;
}

function transitionStatus({ id, key }, state, online, readiness, report) {
  online = playbackListeners(state, online);
  const firstReadyStarts = id !== ROOM_ID && !state.soloPlayback;
  const startedAt = state.transitionStartedAt;
  if (!Number.isSafeInteger(startedAt) || !state.current?.id) {
    readiness.delete(key);
    return null;
  }
  let barrier = readiness.get(key);
  if (barrier?.playbackVersion !== state.playbackVersion || barrier.currentId !== state.current.id || barrier.startedAt !== startedAt) {
    barrier = { playbackVersion: state.playbackVersion, currentId: state.current.id, startedAt, participants: new Set(online.sessions), ready: new Set() };
    readiness.set(key, barrier);
  }
  // Freeze the initial roster. A new or returning session can catch the shared
  // start without keeping the original listeners waiting for another report.
  for (const sidHash of barrier.participants) {
    if (!online.sessions.has(sidHash)) {
      barrier.participants.delete(sidHash);
      barrier.ready.delete(sidHash);
    }
  }
  if (report?.currentId === barrier.currentId && report.playbackVersion === barrier.playbackVersion) {
    // A late entrant can start a scoped room if it is ready; an unready
    // entrant never enlarges the waiting roster.
    if (firstReadyStarts && online.sessions.has(report.sidHash)) barrier.participants.add(report.sidHash);
    if (barrier.participants.has(report.sidHash)) barrier.ready.add(report.sidHash);
  }
  const total = barrier.participants.size;
  const quorum = firstReadyStarts && total > 0 ? 1 : Math.ceil(total * 2 / 3);
  return { deadlineAt: startedAt + TRANSITION_TIMEOUT_MS, ready: barrier.ready.size, total, quorum };
}

function settleTransition(state, transition, now, report) {
  if (!transition) return false;
  const { deadlineAt, ready, total, quorum } = transition;
  const allReady = total > 0 && ready === total;
  const quorumReady = total > 0 && ready >= quorum && (quorum === 1 || now >= state.transitionStartedAt + TRANSITION_GRACE_MS);
  if (!allReady && !quorumReady && now < deadlineAt) return false;
  delete state.transitionStartedAt;
  state.playing = true;
  // Only the current output may shorten its own scheduled start after
  // decoding. Keep room, timeout, takeover and older client timings intact.
  const fastSolo = state.soloPlayback && total === 1 && ready === 1 && report?.fastSolo
    && report.currentId === state.current?.id && report.playbackVersion === state.playbackVersion
    && ownsSoloOutput(state.soloDevice, report.sidHash, report.device);
  state.updatedAt = now + (fastSolo ? SOLO_READY_LEAD_MS : TRANSITION_LEAD_MS);
  // Publishing the start time keeps this track's playback intent intact so
  // clients still resolving its audio can use the same generation.
  return true;
}

function snapshot(row, online, now, transition, roomId) {
  const { recent, transitionStartedAt, queueFinished, activities, xenoRequests, xenoSkipVotes, soloPlayback, roomPlayback: _roomPlayback, savedRoomPlaylists, recapMarker, lobbyListed, ...publicState } = row.state;
  return {
    ...clone(publicState), revision: row.revision, members: online.members, threshold: majority(online.members.length),
    activities: [...activities, ...online.joins].sort((a, b) => b.time - a.time).slice(0, ROOM_ACTIVITY_LIMIT),
    transition,
    startAt: row.state.playing && row.state.updatedAt > now ? row.state.updatedAt : null,
    ...(soloPlayback ? { playbackOrder: playbackOrder(row.state), sleepAfterTrack: Boolean(soloPlayback.sleepAfter),
      soloFinishedNaturally: finishedSolo(row.state) }
      : { roomPlayback: clone(roomPlayback(row.state)) }),
    ...(!soloPlayback && roomId !== ROOM_ID ? {
      roomPlaylists: roomPlaylists(row.state).map(playlistSummary),
      ...(fixedRecapRoom(row.state) ? { recapRevision: recapMarker?.sequence || 0 } : {}),
      recentPlayed: (Array.isArray(recent) ? recent : []).filter(track => track?.id && track.id !== row.state.current?.id)
        .slice(0, 15).map(({ id, title, artist, platform, vip }) => ({ id, title, artist,
          ...(vip === true && MUSIC_PLATFORMS.includes(platform) ? { platform, vip } : {}) })),
    } : {}),
  };
}

function addRoomActivity(activities, entry) {
  activities.unshift(entry);
  activities.splice(ROOM_ACTIVITY_LIMIT);
}

const playbackScopeReceipt = space => space.kind === 'legacy' ? {}
  : space.kind === 'room' ? { playbackScope: 'room', roomId: space.id } : { playbackScope: 'solo' };

async function saveCAS(db, row, id, now) {
  const entry = prepareRecapEntry(db, id, row, now);
  const update = db.prepare('UPDATE room SET state_json = ?, revision = revision + 1 WHERE id = ? AND revision = ?')
    .bind(JSON.stringify(row.state), id, row.revision);
  const result = entry ? (await db.batch([entry, update]))[1] : await update.run();
  return Number(result.meta?.changes ?? result.changes ?? 0) > 0;
}

async function readRoom(db, online, clock, readiness, report, { id = ROOM_ID, key = db, random = Math.random } = {}) {
  const space = { id, key };
  for (let attempt = 0; attempt < 4; attempt++) {
    const row = await roomRow(db, clock(), { id });
    // Choose a future start after the SQL reads so slow storage cannot eat
    // the entire lead time before the scheduling CAS even begins.
    const now = clock();
    const active = new Set(online.members.map(member => member.id));
    const previousNext = row.state.queue[0]?.id;
    prepareRoomDraw(row.state, random);
    const votes = row.state.votes.filter(name => active.has(name));
    let changed = previousNext !== row.state.queue[0]?.id || JSON.stringify(votes) !== JSON.stringify(row.state.votes);
    row.state.votes = votes;
    const tail = roomTail(space, row.state, online, now, report);
    if (report && Object.hasOwn(report, 'tailMs')) report = undefined;
    const transition = transitionStatus(space, row.state, online, readiness, report);
    changed = clearInactiveSleepTimer(row.state, online) || changed;
    changed = settleTransition(row.state, transition, now, report) || changed;
    // A read (including an SSE poll) can hit the catalogue duration before
    // the decoder. Replacing the audio here truncates its tail and cancels
    // the real ended event. Only an online, device-owned solo output gets
    // this bounded window. Its ended command advances immediately. A missing
    // report still falls back to the room clock, without counting a listen.
    if (!soloDecoderPending(row.state, online, now) && !tail) changed = reconcilePlayback(row.state, now, random) || changed;
    const threshold = majority(online.members.length);
    const qualified = row.state.queue.length && row.state.votes.length >= threshold;
    if (!changed && !qualified) return snapshot(row, online, now, transition, id);
    if (qualified) advanceFromVote(row, now, threshold, random);
    if (await saveCAS(db, row, id, now)) {
      return snapshot({ revision: row.revision + 1, state: row.state }, online, now, transitionStatus(space, row.state, online, readiness), id);
    }
  }
  bad('room-busy', '房间正在更新，请稍后再试。', 409);
}

function normalizeTrack(track) {
  const platform = track?.platform;
  const sourceId = String(track?.sourceId ?? '');
  const catalog = catalogSource(platform);
  if (catalog) {
    if (!catalog.id.test(sourceId) || !Number.isSafeInteger(track.duration) || track.duration < 1 || track.duration > 86400
      || typeof track.title !== 'string' || !track.title.trim()) return null;
    const kgId = id => platform === 'kugou' && typeof id === 'string' && /^[1-9]\d{0,19}$/.test(id);
    const artists = Array.isArray(track.artists) ? track.artists.slice(0, 8)
      .filter(a => kgId(a?.id) && typeof a.name === 'string' && a.name.trim())
      .map(a => ({ id: a.id, name: a.name.trim().slice(0, 150) })) : [];
    return {
      id: `${platform}:${sourceId}`, platform, sourceId,
      ...(kgId(track.albumId) && { albumId: track.albumId }), ...(artists.length && { artists }),
      title: track.title.trim().slice(0, 300), artist: String(track.artist || '未知艺术家').slice(0, 300),
      album: String(track.album || '').slice(0, 300), duration: track.duration,
      cover: catalog.cover(track.cover), sourceUrl: catalog.link(sourceId),
      ...(kugouCandidate(track, { account: true }) && { kugouFileSize: track.kugouFileSize, kugouMixId: track.kugouMixId,
        ...(track.kugouRestricted && { kugouRestricted: true }) }),
    };
  }
  const idPattern = { netease: /^\d{1,24}$/, qq: /^[a-zA-Z0-9]{1,40}$/, bilibili: BILIBILI_SOURCE_ID };
  if (!Object.hasOwn(idPattern, platform) || !idPattern[platform].test(sourceId)) return null;
  const catalogId = value => typeof value === 'string' && platform !== 'bilibili' && idPattern[platform].test(value);
  const artists = Array.isArray(track.artists) ? track.artists.flatMap(artist =>
    catalogId(artist?.id) && typeof artist.name === 'string' && artist.name.trim()
      ? [{ id: artist.id, name: artist.name.trim().slice(0, 150) }] : []).slice(0, 8) : [];
  return {
    id: `${platform}:${sourceId}`, platform, sourceId,
    title: String(track.title || '未命名歌曲').slice(0, 300),
    artist: String(track.artist || '未知艺术家').slice(0, 300),
    album: String(track.album || '').slice(0, 300),
    ...(Number.isInteger(track.releaseYear) && track.releaseYear >= 1000 && track.releaseYear <= 9999 ? { releaseYear: track.releaseYear } : {}),
    ...(Number.isInteger(track.trackNumber) && track.trackNumber > 0 && track.trackNumber <= 9999 ? { trackNumber: track.trackNumber } : {}),
    ...(catalogId(track.albumId) ? { albumId: track.albumId } : {}),
    ...(artists.length ? { artists } : {}),
    duration: Math.max(0, Math.min(24 * 60 * 60, Number(track.duration) || 0)),
    cover: String(track.cover || '').slice(0, 2000),
    ...(typeof track.isrc === 'string' && /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(track.isrc) ? { isrc: track.isrc } : {}),
    ...(typeof track.vip === 'boolean' ? { vip: track.vip } : {}),
    sourceUrl: platform === 'netease' ? `https://music.163.com/#/song?id=${sourceId}`
      : platform === 'bilibili' ? bilibiliVideoURL(sourceId) : `https://y.qq.com/n/ryqq/songDetail/${sourceId}`,
  };
}

function normalizePlaylistTrack(row) {
  const track = normalizeTrack(row);
  // Keep unavailable recordings visible when copying a public playlist. The
  // metadata marker never grants access to a stream or to a local file.
  if (track?.platform === 'kugou' && typeof row.catalogOnly === 'boolean') {
    track.catalogOnly = row.catalogOnly || !kugouCandidate(track);
    if (!track.catalogOnly) track.catalogOrigin = 'kugou';
  }
  return track;
}

function normalizeImportedPlaylist(imported, { allowEmpty = false } = {}) {
  if (!IMPORT_PLATFORMS.includes(imported?.platform) || !imported.id || !Array.isArray(imported.tracks)) {
    bad('invalid-provider-response', '平台返回的歌单内容无效。', 502);
  }
  const { platform } = imported;
  const tracks = [...new Map(imported.tracks.map(normalizePlaylistTrack).filter(track => track?.platform === platform)
    .map(track => [track.id, track])).values()].slice(0, MAX_IMPORT_TRACKS);
  const total = Math.max(imported.tracks.length, Number(imported.total) || 0);
  if (!tracks.length && !(allowEmpty && imported.emptyConfirmed === true && total === 0 && !imported.partial)) {
    bad('empty-playlist', '没有读取到可导入歌曲，请确认这是公开歌单。', 422);
  }
  return {
    name: String(imported.title || '导入的歌单').slice(0, 200), platform, sourceId: String(imported.id),
    cover: String(imported.cover || '').slice(0, 2000), tracks, total,
    partial: Boolean(imported.partial || tracks.length < total), notes: imported.notes || [],
  };
}

async function saveImportedPlaylist(db, username, imported, time, refreshOnOpen) {
  const { platform, sourceId, name } = imported;
  const playlist = { ...imported, updatedAt: time };
  const saved = await db.prepare(`
    INSERT INTO user_playlists (id, username, platform, source_id, name, data_json, updated_at, refresh_on_open)
    SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, COALESCE(?8, 0)
    WHERE (SELECT COUNT(*) FROM user_playlists WHERE username = ?2) < ?9
       OR EXISTS (SELECT 1 FROM user_playlists WHERE username = ?2 AND platform = ?3 AND source_id = ?4)
    ON CONFLICT(username, platform, source_id) DO UPDATE SET
      name = excluded.name, data_json = excluded.data_json,
      updated_at = MAX(user_playlists.updated_at + 1, excluded.updated_at),
      refresh_on_open = COALESCE(?8, user_playlists.refresh_on_open)
    WHERE ?10 = 0 OR CASE WHEN json_valid(user_playlists.data_json) THEN COALESCE(json_array_length(user_playlists.data_json, '$.tracks'), 0) ELSE 0 END <= ?11
    RETURNING id, updated_at, refresh_on_open
  `).bind(crypto.randomUUID(), username, platform, sourceId, name, JSON.stringify(playlist), time,
    refreshOnOpen === null ? null : Number(refreshOnOpen), MAX_SAVED_PLAYLISTS, Number(imported.partial), imported.tracks.length).first();
  if (!saved) {
    const existing = imported.partial && await db.prepare('SELECT id FROM user_playlists WHERE username = ? AND platform = ? AND source_id = ?').bind(username, platform, sourceId).first();
    if (existing) bad('playlist-partial-reimport', '这次读到的歌曲较少，已保留之前保存的歌单。', 409);
    bad('playlist-limit', '每位用户最多保存 20 个歌单。', 409);
  }
  return { ...playlist, id: saved.id, updatedAt: saved.updated_at, refreshOnOpen: Boolean(saved.refresh_on_open) };
}

function savedPlaylist(row) {
  const playlist = { ...parseJSON(row.data_json, {}), id: row.id, updatedAt: row.updated_at };
  if (IMPORT_PLATFORMS.includes(row.platform)) playlist.refreshOnOpen = Boolean(row.refresh_on_open);
  return playlist;
}

async function listPlaylists(db, username) {
  const rows = await db.prepare('SELECT id, platform, data_json, updated_at, refresh_on_open FROM user_playlists WHERE username = ? ORDER BY updated_at DESC').bind(username).all();
  return (rows.results || []).map(savedPlaylist);
}

async function readImportedPlaylist(db, username, id) {
  const row = await db.prepare('SELECT id, platform, source_id, data_json, updated_at, refresh_on_open FROM user_playlists WHERE id = ? AND username = ?')
    .bind(id, username).first();
  if (!row) bad('playlist-not-found', '找不到这个歌单。', 404);
  if (!IMPORT_PLATFORMS.includes(row.platform)) bad('playlist-not-imported', '只有网易云、QQ 音乐和酷狗的导入歌单支持打开时更新。', 409);
  return row;
}

async function setPlaylistRefresh(db, session, id, refreshOnOpen, time) {
  const { username, sidHash } = session;
  const row = await db.prepare(`
    UPDATE user_playlists SET refresh_on_open = ?,
      updated_at = CASE WHEN refresh_on_open = ? THEN updated_at ELSE MAX(updated_at + 1, ?) END
    WHERE id = ? AND username = ? AND platform IN ('netease', 'qq', 'kugou')
      AND EXISTS (SELECT 1 FROM sessions WHERE sid_hash = ? AND username = ? AND expires_at > ?)
    RETURNING id, platform, data_json, updated_at, refresh_on_open
  `).bind(Number(refreshOnOpen), Number(refreshOnOpen), time, id, username, sidHash, username, time).first();
  if (row) return savedPlaylist(row);
  await readImportedPlaylist(db, username, id);
  bad('unauthorized', '登录状态已更新，请重新登录。', 401);
}

function playlistVersion(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function playlistCreationSource(source) {
  if (source === undefined) return undefined;
  if (source?.kind === 'smart' && typeof source.id === 'string' && /^[a-f0-9]{64}$/.test(source.id)) {
    return { kind: 'smart', id: source.id };
  }
  if (source?.kind === 'queue' && (source.revision === undefined || playlistVersion(source.revision))) {
    return { kind: 'queue' };
  }
  if (source?.kind === 'playlist' && typeof source.id === 'string' && source.id && source.id.length <= 100 &&
    (source.updatedAt === undefined || playlistVersion(source.updatedAt))) {
    return { kind: 'playlist', id: source.id };
  }
  bad('invalid-playlist-source', '请选择一张导入歌单或个人待播列表。');
}

async function smartSelection(db, username, source, time) {
  if (source?.owner !== username) bad('account-changed', '当前账号已更换，请重新打开智能歌单。', 409);
  const result = await smartResults(db, username, source.rule, time, bad);
  const id = await tokenHash(JSON.stringify([username, result.items.map(item => item.track.id)]));
  if (source.kind === 'smart' && id !== source.id) bad('smart-changed', '匹配结果已变化，请刷新预览后重试。', 409);
  return { ...result, id };
}

async function snapshotPlaylistTracks(db, username, source, time, soloId) {
  if (!source) return [];
  let rows;
  if (source.kind === 'smart') {
    rows = (await smartSelection(db, username, source, time)).items.map(item => item.track);
    if (!rows.length) bad('empty-playlist', '没有可保存的歌曲。', 409);
  } else if (source.kind === 'queue') {
    const row = await roomRow(db, time, { id: soloId, initialize: false });
    if (source.revision !== undefined && source.revision !== row.revision) {
      bad('playlist-queue-changed', '个人待播列表已更新，请重新打开保存窗口。', 409);
    }
    rows = row.state.queue;
    if (!rows?.length) bad('empty-playlist', '个人待播列表没有待保存的歌曲。', 409);
  } else {
    const row = await readImportedPlaylist(db, username, source.id);
    if (source.updatedAt !== undefined && source.updatedAt !== row.updated_at) {
      bad('playlist-stale', '原歌单已更新，请刷新后重新复制。', 409);
    }
    rows = savedPlaylist(row).tracks;
  }
  if (!Array.isArray(rows) || rows.length > MAX_CUSTOM_PLAYLIST_TRACKS) {
    bad('playlist-track-limit', `自建歌单最多保存 ${MAX_CUSTOM_PLAYLIST_TRACKS} 首。`, 409);
  }
  const tracks = rows.map(normalizePlaylistTrack);
  if (tracks.some(track => !track)) bad('invalid-playlist-tracks', '这张列表有无法保存的歌曲，请刷新后重试。', 409);
  return tracks;
}

async function createCustomPlaylist(db, session, data, time, soloId) {
  const name = typeof data.name === 'string' ? data.name.trim() : '';
  if (!name || [...name].length > PLAYLIST_NAME_MAX || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(name)) {
    bad('invalid-playlist-name', `歌单名称需要 1 到 ${PLAYLIST_NAME_MAX} 个字。`);
  }
  const sourceId = data.requestId === undefined ? randomToken().slice(0, 32) : data.requestId;
  if (typeof sourceId !== 'string' || !/^[a-f0-9]{32}$/.test(sourceId)) bad('invalid-request-id', '新建歌单的请求编号无效。');
  const { username, sidHash } = session;
  const creationSource = playlistCreationSource(data.source);
  if (creationSource?.kind === 'smart' && data.source.owner !== username) bad('account-changed', '当前账号已更换。', 409);
  const savedCreation = async () => {
    const row = await db.prepare(`SELECT id, data_json, updated_at FROM user_playlists
      WHERE username = ? AND platform = 'custom' AND source_id = ?
        AND EXISTS (SELECT 1 FROM sessions WHERE sid_hash = ? AND username = ? AND expires_at > ?)`)
      .bind(username, sourceId, sidHash, username, time).first();
    if (!row) return null;
    const previous = savedPlaylist(row);
    if (previous.name !== name || previous.creationSource?.kind !== creationSource?.kind || previous.creationSource?.id !== creationSource?.id) {
      bad('playlist-request-conflict', '这个请求编号已用于新建另一张歌单。', 409);
    }
    return { playlist: previous, created: false };
  };
  // A retry of an acknowledged snapshot must return the original creation
  // even if the source queue or imported playlist has changed meanwhile.
  const existing = await savedCreation();
  if (existing) return existing;
  const tracks = await snapshotPlaylistTracks(db, username, data.source, time, soloId);
  const playlist = { id: crypto.randomUUID(), platform: 'custom', sourceId, name, tracks, total: tracks.length, updatedAt: time,
    ...(creationSource ? { creationSource } : {}) };
  const saved = await db.prepare(`
    INSERT INTO user_playlists (id, username, platform, source_id, name, data_json, updated_at)
    SELECT ?, username, 'custom', ?, ?, ?, ? FROM sessions
    WHERE sid_hash = ? AND username = ? AND expires_at > ?
      AND (SELECT COUNT(*) FROM user_playlists WHERE username = ?) < ?
    ON CONFLICT(username, platform, source_id) DO NOTHING
    RETURNING id
  `).bind(playlist.id, sourceId, name, JSON.stringify(playlist), time, sidHash, username, time, username, MAX_SAVED_PLAYLISTS).first();
  if (saved) return { playlist, created: true };

  const concurrent = await savedCreation();
  if (concurrent) return concurrent;
  const active = await db.prepare('SELECT 1 FROM sessions WHERE sid_hash = ? AND username = ? AND expires_at > ?').bind(sidHash, username, time).first();
  if (!active) bad('unauthorized', '登录状态已更新，请重新登录。', 401);
  bad('playlist-limit', '每位用户最多保存 20 个歌单。', 409);
}

async function editCustomPlaylist(db, session, id, trackId, { remove, readTrack, now }) {
  if (typeof trackId !== 'string' || !trackId || trackId.length > 70) bad('invalid-track', '歌曲编号无效。');
  const { username, sidHash } = session;
  let track;
  for (let attempt = 0; attempt < 5; attempt++) {
    const row = await db.prepare('SELECT platform, data_json, updated_at FROM user_playlists WHERE id = ? AND username = ?').bind(id, username).first();
    if (!row) bad('playlist-not-found', '找不到这个歌单。', 404);
    if (row.platform !== 'custom') bad('playlist-read-only', '只能编辑自建歌单。', 409);
    const playlist = { ...JSON.parse(row.data_json), id, updatedAt: row.updated_at };
    const containsTrack = playlist.tracks.some(item => item.id === trackId);
    if (containsTrack !== remove) return playlist;
    if (!remove && playlist.tracks.length >= MAX_CUSTOM_PLAYLIST_TRACKS) {
      bad('playlist-track-limit', `自建歌单最多保存 ${MAX_CUSTOM_PLAYLIST_TRACKS} 首。`, 409);
    }
    if (!remove) track ??= await readTrack(trackId);
    const tracks = remove ? playlist.tracks.filter(item => item.id !== trackId) : [...playlist.tracks, track];
    const time = now();
    const updated = { ...playlist, tracks, total: tracks.length, updatedAt: Math.max(time, playlist.updatedAt + 1) };
    // Re-read on conflict so concurrent edits preserve each other's changes.
    const saved = await db.prepare(`
      UPDATE user_playlists SET data_json = ?, updated_at = ?
      WHERE id = ? AND username = ? AND platform = 'custom' AND data_json = ?
        AND EXISTS (SELECT 1 FROM sessions WHERE sid_hash = ? AND username = ? AND expires_at > ?)
      RETURNING id
    `).bind(JSON.stringify(updated), updated.updatedAt, id, username, row.data_json, sidHash, username, time).first();
    if (saved) return updated;
    const active = await db.prepare('SELECT 1 FROM sessions WHERE sid_hash = ? AND username = ? AND expires_at > ?').bind(sidHash, username, time).first();
    if (!active) bad('unauthorized', '登录状态已更新，请重新登录。', 401);
  }
  bad('playlist-busy', '歌单正在更新，请稍后再试。', 409);
}

async function editablePlaylistRow(db, username, id, updatedAt) {
  if (typeof id !== 'string' || !id || id.length > 100 || !playlistVersion(updatedAt)) {
    bad('invalid-playlist-edit', '请选择要整理的歌单。');
  }
  const row = await db.prepare('SELECT id, platform, data_json, updated_at FROM user_playlists WHERE id = ? AND username = ?')
    .bind(id, username).first();
  if (!row) bad('playlist-not-found', '找不到这个歌单。', 404);
  if (row.platform !== 'custom') bad('playlist-read-only', '只能整理自建歌单。', 409);
  if (row.updated_at !== updatedAt) bad('playlist-stale', '歌单已更新，请重新打开整理窗口。', 409);
  return row;
}

function playlistIndices(indices, length) {
  if (!Array.isArray(indices) || !indices.length || indices.length > length || new Set(indices).size !== indices.length ||
    indices.some(index => !Number.isSafeInteger(index) || index < 0 || index >= length)) {
    bad('invalid-playlist-selection', '选中的歌曲无效，请重新选择。');
  }
  return indices;
}

function organizedPlaylist(row, tracks, time) {
  return { ...savedPlaylist(row), tracks, total: tracks.length, updatedAt: Math.max(time, row.updated_at + 1) };
}

async function organizeCustomPlaylist(db, session, id, data, now) {
  const { username, sidHash } = session;
  const row = await editablePlaylistRow(db, username, id, data.updatedAt);
  const source = savedPlaylist(row);
  const tracks = source.tracks;

  if (data.action === 'move') {
    if (data.targetId === id) bad('same-playlist-destination', '请选择另一张自建歌单。');
    const indices = new Set(playlistIndices(data.indices, tracks.length));
    const targetRow = await editablePlaylistRow(db, username, data.targetId, data.targetUpdatedAt);
    const target = savedPlaylist(targetRow);
    const present = new Set(target.tracks.map(track => track.id));
    const moved = [];
    const remaining = tracks.filter((track, index) => {
      if (!indices.has(index) || present.has(track.id)) return true;
      present.add(track.id);
      moved.push(track);
      return false;
    });
    const skipped = indices.size - moved.length;
    if (!moved.length) return { playlist: source, targetPlaylist: target, moved: 0, skipped };
    if (target.tracks.length + moved.length > MAX_CUSTOM_PLAYLIST_TRACKS) {
      bad('playlist-track-limit', `目标歌单最多保存 ${MAX_CUSTOM_PLAYLIST_TRACKS} 首。`, 409);
    }
    const time = now();
    const playlist = organizedPlaylist(row, remaining, time);
    const targetPlaylist = organizedPlaylist(targetRow, [...target.tracks, ...moved], time);
    // Materialize both version guards before updating either row. A single
    // statement commits both changes or neither, including across workers.
    const changed = await db.prepare(`
      WITH ready AS MATERIALIZED (
        SELECT COUNT(*) AS count FROM user_playlists
        WHERE username = ?1 AND platform = 'custom' AND
          ((id = ?2 AND updated_at = ?3 AND data_json = ?4) OR (id = ?5 AND updated_at = ?6 AND data_json = ?7))
      )
      UPDATE user_playlists SET
        data_json = CASE id WHEN ?2 THEN ?8 ELSE ?9 END,
        updated_at = CASE id WHEN ?2 THEN ?10 ELSE ?11 END
      WHERE username = ?1 AND platform = 'custom' AND id IN (?2, ?5)
        AND (SELECT count FROM ready) = 2
        AND EXISTS (SELECT 1 FROM sessions WHERE sid_hash = ?12 AND username = ?1 AND expires_at > ?13)
      RETURNING id
    `).bind(username, id, row.updated_at, row.data_json, targetRow.id, targetRow.updated_at, targetRow.data_json,
      JSON.stringify(playlist), JSON.stringify(targetPlaylist), playlist.updatedAt, targetPlaylist.updatedAt, sidHash, time).all();
    if (changed.results?.length !== 2) await playlistEditConflict(db, session, time);
    return { playlist, targetPlaylist, moved: moved.length, skipped };
  }

  let next;
  if (data.action === 'reorder') {
    if (Array.isArray(data.order) && !tracks.length && !data.order.length) return { playlist: source };
    const order = playlistIndices(data.order, tracks.length);
    if (order.length !== tracks.length) bad('invalid-playlist-order', '请保留歌单中的全部歌曲。');
    if (order.every((index, position) => index === position)) return { playlist: source };
    next = order.map(index => tracks[index]);
  } else if (data.action === 'dedupe') {
    const indices = playlistIndices(data.indices, tracks.length);
    if (!canRemovePlaylistDuplicates(tracks, indices)) {
      bad('invalid-playlist-duplicates', '只可移除有另一首完全匹配且会保留的重复歌曲。', 409);
    }
    const removed = new Set(indices);
    next = tracks.filter((_, index) => !removed.has(index));
  } else bad('invalid-playlist-edit', '未知的歌单整理操作。');

  const time = now();
  const playlist = organizedPlaylist(row, next, time);
  const saved = await db.prepare(`
    UPDATE user_playlists SET data_json = ?, updated_at = ?
    WHERE id = ? AND username = ? AND platform = 'custom' AND updated_at = ? AND data_json = ?
      AND EXISTS (SELECT 1 FROM sessions WHERE sid_hash = ? AND username = ? AND expires_at > ?)
    RETURNING id
  `).bind(JSON.stringify(playlist), playlist.updatedAt, id, username, row.updated_at, row.data_json, sidHash, username, time).first();
  if (!saved) await playlistEditConflict(db, session, time);
  return { playlist };
}

async function playlistEditConflict(db, { username, sidHash }, time) {
  const valid = await db.prepare('SELECT 1 FROM sessions WHERE sid_hash = ? AND username = ? AND expires_at > ?')
    .bind(sidHash, username, time).first();
  if (!valid) bad('unauthorized', '登录状态已更新，请重新登录。', 401);
  bad('playlist-stale', '歌单已更新，请重新打开整理窗口。', 409);
}

// Personal dates stay in the library even when a saved track enters a room.
function publicFavorite({ likedAt, ...track }) { return track; }

async function library(db, username, { includeSoloListens = false } = {}) {
  const columns = includeSoloListens ? 'favorites_json, history_json, solo_listens_json' : 'favorites_json, history_json';
  const read = db.prepare(`SELECT ${columns} FROM user_library WHERE username = ?`).bind(username);
  let row = await read.first();
  if (!row) {
    await db.prepare('INSERT OR IGNORE INTO user_library (username, favorites_json, history_json) VALUES (?, ?, ?)').bind(username, '[]', '[]').run();
    row = await read.first();
  }
  return { favorites: parseJSON(row?.favorites_json, []).map(publicFavorite), history: parseJSON(row?.history_json, []),
    ...(includeSoloListens ? { solo: parseJSON(row?.solo_listens_json, []).map(event => event.track) } : {}) };
}

async function knownTrack(db, username, trackId, now, searchedTrack, id = ROOM_ID, { forPlayback = false } = {}) {
  if (typeof trackId !== 'string' || trackId.length > 70) bad('invalid-track', '歌曲编号无效。');
  // Playback and preloading must use the same timeline as the room snapshot.
  // Library operations still prefer the listener's own saved copy.
  const playback = forPlayback ? await roomRow(db, now, { id }) : null;
  if (playback) {
    const state = playback.state;
    const active = [state.current, ...state.queue, ...roomPool(state)].find(track => track?.id === trackId);
    if (active) return active;
  }
  const playlists = await listPlaylists(db, username);
  for (const playlist of playlists) {
    const track = playlist.tracks?.find(track => track.id === trackId);
    if (track) return track;
  }
  const row = playback ?? await roomRow(db, now, { id });
  const shared = [row.state.current, ...row.state.queue, ...roomPool(row.state), ...(row.state.recent || []), ...roomPlaylists(row.state).flatMap(playlist => playlist.tracks)].find(track => track?.id === trackId);
  if (shared) return shared;
  const own = await library(db, username);
  const saved = [...own.favorites, ...own.history].find(track => track.id === trackId);
  if (saved) return saved;
  const searched = await searchedTrack?.(trackId);
  if (searched) return clone(searched);
  const starter = STARTER_TRACKS.find(track => track.id === trackId);
  if (starter) return clone(starter);
  bad('unknown-track', '歌曲尚未载入或搜索结果已过期，请重新搜索，或从自己的歌单点歌。', 403);
}

async function soloPlaylistTracks(db, username, { playlistId, trackId, smart }, account, time) {
  if (typeof playlistId !== 'string' || !playlistId || playlistId.length > 100 ||
      (trackId !== undefined && (typeof trackId !== 'string' || !trackId || trackId.length > 70))) {
    bad('invalid-playlist', '请选择要播放的歌单或歌曲。');
  }
  let rows;
  if (playlistId === 'smart') {
    if (smart?.kind !== 'smart') bad('smart-preview', '请先预览智能歌单。');
    rows = (await smartSelection(db, username, smart, time)).items.map(item => item.track);
  } else if (['favorites', 'history', 'bilibili', 'bilibili-favorites'].includes(playlistId)) {
    const own = await library(db, username);
    if (playlistId === 'history') rows = own.history;
    else if (playlistId === 'favorites') rows = own.favorites;
    else rows = Array.isArray(own.favorites) ? own.favorites.filter(track => track?.platform === 'bilibili') : [];
  } else {
    const row = await db.prepare('SELECT data_json FROM user_playlists WHERE id = ? AND username = ?')
      .bind(playlistId, username).first();
    if (!row) bad('playlist-not-found', '找不到这个歌单。', 404);
    rows = parseJSON(row.data_json, {})?.tracks;
  }
  const seen = new Set();
  const tracks = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row?.platform === 'kugou' && (row.catalogOnly === true || row.kugouRestricted)
        && !(row.kugouRestricted && kugouCandidate(row, { account }))) {
      if (trackId === row.id) bad('AUDIO_UNAVAILABLE', '酷狗未提供这版歌曲的完整播放权限，请选择其他版本。', 422);
      continue;
    }
    const track = normalizeTrack(row);
    if (!track || seen.has(track.id)) continue;
    seen.add(track.id);
    tracks.push(track);
  }
  if (!tracks.length) bad('empty-playlist', '歌单还没有可以播放的歌曲。', 409);
  const offset = trackId === undefined ? undefined : tracks.findIndex(track => track.id === trackId);
  if (offset === -1) bad('playlist-track-not-found', '这首歌已不在歌单中，请刷新重试。', 404);
  return { tracks, offset };
}

function stageSoloTrack(state, track, queue, time) {
  rememberCurrent(state, track);
  delete state.soloPlayback.sleepAfter;
  Object.assign(state, {
    current: track, queue, position: 0, updatedAt: time, playing: false, queueFinished: false,
    votes: [], playbackVersion: state.playbackVersion + 1,
  });
  delete state.transitionStartedAt;
  delete state.lastVoteSkip;
}

function assertQueueRevision(data, revision) {
  if (!Number.isSafeInteger(data.revision) || data.revision !== revision) {
    bad('stale-queue', '待播列表已更新，请刷新后重试。', 409);
  }
}

function previousSoloTrack(state, time) {
  if (!state.current) bad('empty-room', '先添加一首歌吧。', 409);
  const solo = state.soloPlayback;
  const previous = solo.played.at(-1);
  const preparing = state.transitionStartedAt != null || (state.playing && state.updatedAt > time);
  if (elapsed(state, time) > 3 || !previous) {
    delete solo.sleepAfter;
    restartTrack(state, time, preparing);
    return true;
  }
  const pending = state.queue.filter(track => track.id !== previous.id);
  if (pending.length >= SOLO_QUEUE_LIMIT) bad('queue-full', '待播列表已满，请移除一首歌曲后再切回上一首。', 409);
  solo.played.pop();
  solo.loopStart = Math.min(solo.loopStart, solo.played.length);
  delete solo.sleepAfter;
  rememberCurrent(state, previous);
  forgetSoloQueueTrack(solo, previous.id);
  queueSoloTrack(solo, state.current.id, { before: pending[0]?.id ?? null, priority: true });
  state.queue = [state.current, ...pending];
  state.current = previous;
  restartTrack(state, time, state.playing || preparing);
  return true;
}

function changeSoloPlayback(state, data, revision, time, { track, playlist, random, sidHash, online }) {
  const solo = state.soloPlayback;
  if (data.action === 'previous') return previousSoloTrack(state, time);
  if (data.action === 'solo-autoplay') {
    if (typeof data.enabled !== 'boolean') bad('invalid-autoplay', '请选择是否自动续播。');
    if (Boolean(solo.autoContinue) === data.enabled) return false;
    solo.autoContinue = data.enabled;
    return true;
  }
  if (data.action === 'radio-continue') {
    if (!solo.autoContinue || solo.repeat !== 'off' || !state.queueFinished || !solo.finishedNaturally || state.playing
      || state.transitionStartedAt != null || state.queue.length || playlist.seedId !== state.current?.id) {
      bad('radio-intent-changed', '播放已更新，已取消本次自动续播。', 409);
    }
    const recent = [state.current, ...(state.recent || []).slice(0, 8)].filter(Boolean);
    const next = playlist.tracks.filter(track => !recent.some(previous => previous.id === track.id || sameRecording(previous, track))).slice(0, 12);
    if (!next.length) bad('radio-empty', '暂时没有新的相似歌曲。', 409);
    state.queue = next;
    for (const item of next) queueSoloTrack(solo, item.id);
    state.playing = true;
    return advance(state, time, true, false, random);
  }
  if (data.action === 'playback-order') {
    if ((!Object.hasOwn(data, 'shuffle') && !Object.hasOwn(data, 'repeat')) ||
      (Object.hasOwn(data, 'shuffle') && typeof data.shuffle !== 'boolean') ||
      (Object.hasOwn(data, 'repeat') && !['off', 'one', 'all'].includes(data.repeat))) {
      bad('invalid-playback-order', '请选择有效的播放顺序。');
    }
    return updatePlaybackOrder(state, data, random);
  }
  if (data.action === 'sleep-after-track') {
    if (typeof data.enabled !== 'boolean') bad('invalid-sleep-timer', '请选择是否在本曲结束时停止。');
    if (!data.enabled) {
      if (!solo.sleepAfter) return false;
      if (solo.sleepAfter.sidHash !== sidHash) bad('solo-sleep-other-device', '请在设置定时的设备上取消。', 409);
      delete solo.sleepAfter;
      return true;
    }
    if (!state.current?.duration || state.queueFinished || !sidHash) {
      bad('solo-sleep-no-track', '这首歌没有可用的结束时间。', 409);
    }
    if (online.sessions.size !== 1 || !online.sessions.has(sidHash)) {
      bad('solo-sleep-multiple-listeners', '检测到其他设备正在听，请先停止其他设备的播放。', 409);
    }
    if (solo.sleepAfter?.sidHash === sidHash && solo.sleepAfter.trackId === state.current.id) return false;
    solo.sleepAfter = { sidHash, trackId: state.current.id };
    return true;
  }
  if (['play-list', 'play-catalog'].includes(data.action)) {
    const [current, ...pending] = beginSoloPlaylist(solo, playlist, random);
    if (pending.length > SOLO_QUEUE_LIMIT) bad('queue-full', `待播列表最多容纳 ${SOLO_QUEUE_LIMIT} 首歌曲。`, 409);
    stageSoloTrack(state, current, pending, time);
    return true;
  }
  if (data.action === 'play-next') {
    if (!state.current || state.queueFinished) {
      if (state.current?.id !== track.id) rememberSoloTrack(solo, state.current, SOLO_QUEUE_LIMIT);
      forgetSoloQueueTrack(solo, track.id);
      stageSoloTrack(state, track, state.queue.filter(item => item.id !== track.id), time);
      return true;
    }
    if (state.current.id === track.id) bad('already-current', '这首歌已是当前歌曲。', 409);
    const index = state.queue.findIndex(item => item.id === track.id);
    if (index === 0 && solo.priority[0] === track.id) return false;
    if (index < 0 && state.queue.length >= SOLO_QUEUE_LIMIT) bad('queue-full', `待播列表最多容纳 ${SOLO_QUEUE_LIMIT} 首歌曲。`, 409);
    queueSoloTrack(solo, track.id, { before: state.queue.find(item => item.id !== track.id)?.id ?? null, priority: true });
    state.queue.unshift(index < 0 ? track : state.queue.splice(index, 1)[0]);
    return true;
  }
  if (data.action === 'clear-queue') {
    assertQueueRevision(data, revision);
    if (!state.queue.length && solo.played.length === solo.loopStart) return false;
    clearSoloQueue(state);
    return true;
  }
  if (typeof data.trackId !== 'string' || !data.trackId || data.trackId.length > 70 ||
      (data.beforeTrackId !== null && (typeof data.beforeTrackId !== 'string' || !data.beforeTrackId || data.beforeTrackId.length > 70))) {
    bad('invalid-queue-order', '待播排序参数无效。');
  }
  assertQueueRevision(data, revision);
  const before = data.beforeTrackId;
  const sourceIndex = state.queue.findIndex(track => track.id === data.trackId);
  const targetIndex = before === null ? state.queue.length : state.queue.findIndex(track => track.id === before);
  if (sourceIndex === -1 || targetIndex === -1) bad('stale-queue', '待播列表已更新，请刷新后重新排序。', 409);
  const insertionIndex = targetIndex > sourceIndex ? targetIndex - 1 : targetIndex;
  if (sourceIndex === insertionIndex) return false;
  const [moved] = state.queue.splice(sourceIndex, 1);
  state.queue.splice(insertionIndex, 0, moved);
  queueSoloTrack(solo, moved.id, { before });
  return true;
}

async function mutateLibrary(db, username, key, transform) {
  await library(db, username);
  const column = key === 'favorites' ? 'favorites_json' : 'history_json';
  for (let attempt = 0; attempt < 4; attempt++) {
    const row = await db.prepare(`SELECT ${column} AS value FROM user_library WHERE username = ?`).bind(username).first();
    const result = transform(parseJSON(row.value, []));
    const serialized = JSON.stringify(result);
    if (serialized === row.value) return result;
    const updated = await db.prepare(`UPDATE user_library SET ${column} = ? WHERE username = ? AND ${column} = ?`).bind(serialized, username, row.value).run();
    if (Number(updated.meta?.changes ?? updated.changes ?? 0)) return result;
  }
  bad('library-busy', '音乐库正在更新，请稍后再试。', 409);
}

// Providers round their duration to whole seconds. A genuine decoder end
// may precede that value by up to half a second. Do not spend the tail
// allowance waiting for data the active solo output has already rendered.
function soloDecoderDuration(state, data, sidHash, device) {
  if (!state.current || !state.playing || !state.soloPlayback
      || state.soloDevice?.decoderEnd !== true || !ownsSoloOutput(state.soloDevice, sidHash, device)
      || data.playbackVersion !== state.playbackVersion) return null;
  if (!Object.hasOwn(data, 'decodedDurationMs')) return state.current.duration;
  if (!Number.isSafeInteger(data.decodedDurationMs)) return null;
  const seconds = data.decodedDurationMs / 1000;
  // Rounding a slightly shorter media duration to milliseconds can also
  // produce the exact catalogue value. It must still wait for that value.
  return seconds > 0 && seconds <= state.current.duration && Math.round(seconds) === state.current.duration ? seconds : null;
}

function reachedRoundedEnd(state, data, sidHash, device, now) {
  if (!Object.hasOwn(data, 'decodedDurationMs')) return false;
  const seconds = soloDecoderDuration(state, data, sidHash, device);
  return seconds !== null && elapsed(state, now) >= seconds;
}

// The media clock can finish slightly ahead of the server.
// A rejected end is never resent. It would otherwise cost the decoder
// tail plus the next room read. Wait once, outside the shared writer,
// then run the original command with fresh session, output and intent checks.
async function waitForSoloEnd(db, id, trackId, data, sidHash, device, clock) {
  const { state } = await roomRow(db, clock(), { id, initialize: false });
  if (state.current?.id !== trackId || state.transitionStartedAt != null) return;
  const seconds = soloDecoderDuration(state, data, sidHash, device);
  if (!(seconds > 0)) return;
  const remaining = state.updatedAt + (seconds - state.position) * 1000 - clock();
  if (remaining > 0 && remaining <= SOLO_DECODER_LEAD_MS) {
    await new Promise(resolve => setTimeout(resolve, Math.ceil(remaining) + 1));
  }
}

function confirmedSoloEnd(state, data, sidHash, device, now) {
  const marker = state.soloPlayback?.lastNaturalEnd;
  if (marker && marker.track?.id === data.trackId && marker.version === data.playbackVersion) {
    return !marker.output || ownsSoloOutput(marker.output, sidHash, device) ? marker.track : null;
  }
  // A short track can finish while the previous history request is still
  // in flight. Require an earlier accepted ended command on this output.
  if (ownsSoloOutput(state.soloDevice, sidHash, device) && state.soloPlayback?.decoderEnds?.some(end =>
    end.id === data.trackId && end.version === data.playbackVersion && end.at <= now && now - end.at <= HISTORY_REQUEST_MS)) {
    return [state.current, ...(state.recent || [])].find(track => track?.id === data.trackId) || null;
  }
  if (state.current?.id !== data.trackId || state.playbackVersion !== data.playbackVersion || !state.playing
      || (state.soloDevice && !ownsSoloOutput(state.soloDevice, sidHash, device))) return null;
  // Public track durations and the decoded media can differ slightly.
  const duration = state.current.duration;
  const nearEnd = duration > 0 && duration - elapsed(state, now) <= Math.min(2, duration * .02);
  return nearEnd || reachedRoundedEnd(state, data, sidHash, device, now) ? state.current : null;
}

async function recordConfirmedSoloListen(db, username, track, version, at) {
  const read = db.prepare('SELECT history_json, solo_listens_json FROM user_library WHERE username = ?').bind(username);
  let row = await read.first();
  if (!row) { await library(db, username); row = await read.first(); }
  for (let attempt = 0; attempt < 4; attempt++) {
    const events = parseJSON(row.solo_listens_json, []);
    const previous = parseJSON(row.history_json, []);
    const newest = events[0]?.version ?? -1;
    if (events.some(event => event.version === version) || (events.length >= 50 && version <= events.at(-1).version)) {
      return { history: previous, soloListenVersion: newest };
    }
    const listens = [...events, { version, track, at }].sort((a, b) => b.version - a.version).slice(0, 50);
    const history = version >= newest ? [track, ...previous.filter(item => item.id !== track.id)].slice(0, 100) : previous;
    const result = await db.prepare(`UPDATE user_library SET history_json = ?, solo_listens_json = ?
      WHERE username = ? AND history_json = ? AND solo_listens_json = ?`)
      .bind(JSON.stringify(history), JSON.stringify(listens), username, row.history_json, row.solo_listens_json).run();
    if (Number(result.meta?.changes ?? result.changes ?? 0)) return { history, soloListenVersion: listens[0].version };
    row = await read.first();
    if (!row) break;
  }
  bad('library-busy', '音乐库正在更新，请稍后再试。', 409);
}

function xenoRecords(state, key) {
  return Array.isArray(state?.[key]) ? state[key] : [];
}

function addXenoRecord(state, key, record) {
  state[key] = [record, ...xenoRecords(state, key)].slice(0, XENO_RECORD_LIMIT);
}

function xenoLabel(value, fallback) {
  return [...String(value ?? '').toWellFormed().replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ').trim()].slice(0, 120).join('') || fallback;
}

function xenoTrack(track) {
  return { id: track.id, title: xenoLabel(track.title, '未命名歌曲'), artist: xenoLabel(track.artist, '未知艺术家') };
}

function xenoNextTitle(state) {
  return state.queue.length ? xenoLabel(state.queue[0].title, '未命名歌曲') : null;
}

async function xenoPlayback(db, space, clock) {
  const { id } = space;
  const { state } = await roomRow(db, clock(), { id, initialize: false });
  const now = clock();
  // Apply the normal end-of-track rules to this snapshot without writing
  // room state or advancing the browser's readiness barrier.
  const generation = state.playbackVersion;
  if (!roomTail(space, state, null, now)) reconcilePlayback(state, now);
  // The first projected track was already drawn and committed. A further
  // random draw belongs to the next room mutation, so do not advertise it yet.
  const uncommittedRandomNext = randomRoom(state) && generation !== state.playbackVersion;
  const track = state.queueFinished ? null : state.current;
  return {
    current: track ? {
      title: xenoLabel(track.title, '未命名歌曲'),
      artist: xenoLabel(track.artist, '未知艺术家'),
      source: track.platform,
    } : null,
    positionSeconds: track ? elapsed(state, now) : 0,
    durationSeconds: track?.duration || 0,
    playing: Boolean(track && state.playing && state.updatedAt <= now),
    nextTitle: uncommittedRandomNext ? null : xenoNextTitle(state),
  };
}

export const isXenoBridgePath = path => XENO_PATHS.has(path);
const xenoBridgeConfigured = env => typeof env.LISTEN_TOGETHER_XENO_TOKEN === 'string'
  && XENO_TOKEN.test(env.LISTEN_TOGETHER_XENO_TOKEN);
const xenoBridgeRoomId = env => env.LISTEN_TOGETHER_XENO_ROOM_ID ?? ROOM_ID;

function authorizeXenoBridge(request, env, direct) {
  if (!direct || !xenoBridgeConfigured(env)) bad('bridge-unavailable', '点歌联动未启用。', 404);
  const bearer = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get('authorization') || '');
  if (!bearer || !timingSafeEqual(utf8.encode(bearer[1]), utf8.encode(env.LISTEN_TOGETHER_XENO_TOKEN))) {
    bad('bridge-unauthorized', '点歌联动授权无效。', 401);
  }
}

async function xenoVoteEvents(db, id, params, now) {
  const values = params.getAll('after');
  if (values.length > 1 || [...params.keys()].some(key => key !== 'after')
    || (values.length && (!/^\d{1,16}$/.test(values[0]) || !Number.isSafeInteger(Number(values[0]))))) {
    bad('invalid-event-cursor', '点歌联动事件游标无效。');
  }
  const row = await db.prepare('SELECT revision, state_json FROM room WHERE id = ?').bind(id).first();
  const cursor = row?.revision ?? 0;
  if (!values.length || Number(values[0]) > cursor) return { cursor, events: [] };
  const after = Number(values[0]);
  const events = xenoRecords(parseJSON(row?.state_json, null), 'xenoSkipVotes')
    .filter(event => Number.isSafeInteger(event?.id) && event.id > after && event.id <= cursor
      && Number.isFinite(event.at) && event.at <= now && now - event.at <= XENO_EVENT_AGE)
    .map(event => Object.hasOwn(event, 'nextTitle')
      ? { id: event.id, nextTitle: xenoLabel(event.nextTitle, null) }
      : { id: event.id })
    .sort((a, b) => a.id - b.id);
  return { cursor, events };
}

function needsTrackLookup(data, kind) {
  if (data.action === 'enqueue') return data.recapSequence === undefined && !Object.hasOwn(data, 'suggestionId');
  if (kind === 'room') return data.action === 'room-playlist-edit' && data.operation === 'append';
  return kind === 'solo' && ['select', 'play-next'].includes(data.action);
}

const hasRoomDuration = track => Number.isFinite(track?.duration) && track.duration > 0 && track.duration <= 86400;

async function mutateRoom(db, username, online, data, now, searchedTrack, readiness, withTrackVip, {
  bridge, sidHash, device, gaplessGrant, verifiedReplacement, verifiedKugou, kugouConnected, catalogSelection, suggestedTrack, libraryTrack, roomImport,
  random = Math.random, recordXenoVotes = false, space = { kind: 'legacy', id: ROOM_ID, key: db },
} = {}) {
  const solo = space.kind === 'solo';
  const soloAction = SOLO_ACTIONS.has(data.action);
  if (soloAction && !solo) bad('unknown-action', '未知房间操作。');
  if (['room-playlist-edit', 'room-playlist-start'].includes(data.action) && space.kind !== 'room') {
    bad('room-required', '请先加入一起听房间。', 409);
  }
  if (data.action === 'room-playback-mode') {
    if (solo) bad('unknown-action', '独听请使用个人播放模式。');
    if (data.mode !== 'sequential' && !usesRoomPool(data.mode)) bad('invalid-room-mode', '请选择有效的房间播放方式。');
  }
  if (['previous', 'playback-order', 'sleep-after-track', 'replace-source', 'takeover', 'room-playlist-start', 'play-catalog', 'radio-continue', 'solo-autoplay'].includes(data.action) &&
      ((!Object.hasOwn(data, 'currentId') || (data.currentId !== null && typeof data.currentId !== 'string'))
        || !Number.isSafeInteger(data.playbackVersion))) {
    bad('missing-playback-intent', '请先同步最新播放状态。');
  }
  let track = libraryTrack ?? suggestedTrack ?? (bridge ? bridge.track
    : data.action === 'enqueue' && data.recapSequence !== undefined ? await recapTrack(db, space, data, bad)
    : data.action === 'replace-source' ? verifiedReplacement
    : needsTrackLookup(data, space.kind)
      ? await knownTrack(db, username, data.trackId, now, searchedTrack, space.id) : null);
  // Neither the room clock nor an ended report can advance a zero-length
  // track. A fresh search may repair a stale import without rewriting it.
  if (!solo && track && !hasRoomDuration(track)) {
    const fresh = !bridge && !suggestedTrack && data.recapSequence === undefined && searchedTrack?.(track.id);
    if (fresh?.id !== track.id || !hasRoomDuration(fresh)) {
      bad('missing-duration', '这首歌缺少有效时长，请刷新歌单或重新搜索后点歌。', 422);
    }
    track = fresh;
  }
  // The operator may have withdrawn a file since a previous search or save.
  if (catalogSource(track?.platform)) await requireCatalogAudio(space.env, track, verifiedKugou);
  const list = data.action === 'play-list' ? await soloPlaylistTracks(db, username, data, kugouConnected, now) : catalogSelection;
  if (list) {
    const selected = list.tracks[list.offset ?? 0];
    if (catalogSource(selected?.platform)) await requireCatalogAudio(space.env, selected, verifiedKugou);
  }
  const playlist = list ? { ...list, tracks: list.tracks.map(track => ({ ...withTrackVip(track), requestedBy: username })) } : null;
  for (let attempt = 0; attempt < 4; attempt++) {
    const row = await roomRow(db, now, { id: space.id });
    const state = row.state;
    if (bridge) {
      const receipt = xenoRecords(state, 'xenoRequests').find(entry => entry.requestId === bridge.requestId);
      if (receipt) {
        if (receipt.track.id !== data.trackId) bad('request-id-conflict', '点歌请求编号已被另一首歌使用。', 409);
        return { track: receipt.track };
      }
      if (!track) bad('unknown-track', '搜索结果已过期，请重新点歌。', 403);
    }
    const sleepChanged = clearInactiveSleepTimer(state, online);
    const tail = roomTail(space, state, online, now);
    // The owner may return to A at native end. Honor exactly the same bounded
    // tail as reads, and still require the current decoder's playback intent.
    const decoderSeek = solo && data.action === 'seek' && data.decoderEnd === true
      && data.currentId === state.current?.id && data.playbackVersion === state.playbackVersion
      && ownsSoloOutput(state.soloDevice, sidHash, device) && soloDecoderPending(state, online, now);
    if (data.action !== 'ended' && !decoderSeek && !tail && reconcilePlayback(state, now, random)) {
      await saveCAS(db, row, space.id, now);
      continue;
    }
    if (PLAYBACK_INTENT_ACTIONS.has(data.action)) assertPlaybackIntent(data, state);
    const independent = solo && space.id === sessionSoloId(sidHash);
    if (independent && data.action === 'takeover') bad('solo-transfer-disabled', '请在本机选择歌曲。', 409);
    if (solo && data.action !== 'takeover') {
      // Reopening a tab can change the output identifier within one login.
      // Only an explicit song or list selection may start a new local output.
      if (independent && device && data.startFresh === true && ['select', 'play-list', 'play-catalog'].includes(data.action)
          && Number.isSafeInteger(data.playbackVersion) && Object.hasOwn(data, 'currentId')) {
        assertPlaybackIntent(data, state);
        delete state.soloPlayback.sleepAfter;
        delete state.soloPlayback.decoderEnds;
        state.soloDevice = { sidHash, device };
      } else {
        assertSoloOutput(state, sidHash, device);
        if (device && !state.soloDevice) state.soloDevice = { sidHash, device };
      }
    }
    const active = new Set(online.members.map(member => member.id));
    state.votes = state.votes.filter(name => active.has(name));
    const continuing = space.kind === 'room' && !state.queueFinished && ['play', 'pause', 'seek'].includes(data.action)
      && elapsed(state, now) < state.current?.duration;
    const priorVersion = state.playbackVersion;
    if (['play', 'pause', 'seek'].includes(data.action)) {
      delete state.transitionStartedAt;
      state.queueFinished = false;
    }
    let skipped = false;
    let gaplessFrom;
    let editedPlaylist;
    if (suggestedTrack) {
      if (roomKnowsRecording(state, track)) bad('already-queued', '这首歌已在房间中播放或点过。', 409);
      if (!roomNeedsSuggestions(state)) bad('room-suggestions-stale', '房间已有新的点歌。', 409);
    }
    if (data.action === 'room-playlist-edit') {
      const credit = item => ({ ...withTrackVip(item), requestedBy: username });
      const imported = roomImport && { name: roomImport.name, tracks: roomImport.tracks.map(credit) };
      const { playlist, changed } = editRoomPlaylist(state, data, track && credit(track), bad, imported);
      editedPlaylist = playlist;
      if (!changed) return {
        room: snapshot(row, online, now, transitionStatus(space, state, online, readiness), space.id),
        playlist, skipped: false,
      };
    } else if (data.action === 'room-playlist-start') {
      const playlist = roomPlaylist(state, data.playlistId, bad);
      verifyPlaylistVersion(playlist, data.playlistVersion, bad);
      if (state.playing || state.transitionStartedAt != null) bad('room-playing', '房间当前正在播放，请先共享暂停。', 409);
      if (!playlist.tracks.length) bad('room-playlist-empty', '先向歌单加一首歌。', 409);
      const missing = playlist.tracks.find(track => !hasRoomDuration(track));
      if (missing) bad('missing-duration', `《${missing.title}》缺少有效时长，请从房间歌单移除后重新搜索添加。`, 422);
      const [first, ...queue] = playlist.tracks.map(withTrackVip);
      if (catalogSource(first?.platform)) await requireCatalogAudio(space.env, first, verifiedKugou);
      if (state.position > 0 || state.queueFinished) rememberCurrent(state, first);
      state.current = first;
      state.lastRoomPlaylistId = playlist.id;
      delete state.lastVoteSkip;
      if (randomRoom(state)) state.roomPlayback = { mode: state.roomPlayback.mode, pool: [first, ...queue] };
      state.queue = randomRoom(state) ? [] : queue;
      restartTrack(state, now, true);
      prepareRoomDraw(state, random);
    } else if (data.action === 'takeover') {
      if (!device) bad('solo-transfer-unavailable', '此设备暂时无法接续播放。', 409);
      // The receiving device must explicitly request replay of this exact
      // natural ending. Never infer it from a paused clock at the duration.
      const replay = data.replayFinished === true;
      if (replay && (!state.current || !state.soloDevice || !finishedSolo(state) || ownsSoloOutput(state.soloDevice, sidHash, device))) {
        bad('stale-playback', '播放状态已更新，正在重新同步。', 409);
      }
      if (!ownsSoloOutput(state.soloDevice, sidHash, device)) {
        delete state.soloPlayback.sleepAfter;
        delete state.soloPlayback.decoderEnds;
      }
      state.soloDevice = { sidHash, device };
      if (replay) {
        state.queueFinished = false;
        delete state.soloPlayback.finishedNaturally;
      }
      state.position = replay ? 0 : elapsed(state, now);
      state.playing = Boolean(state.current && !state.queueFinished);
      state.updatedAt = state.playing ? now + SOLO_TRANSFER_LEAD_MS : now;
      state.playbackVersion++;
      delete state.transitionStartedAt;
    } else if (data.action === 'replace-source') {
      if (!track || !sameRecording(state.current, track) || state.current.id === track.id) {
        bad('invalid-song-version', '这首歌与正在播放的版本不匹配。', 409);
      }
      const active = state.playing || state.transitionStartedAt != null;
      state.position = Math.min(elapsed(state, now), track.duration);
      // Switching to a queued recording consumes its pending slot, just like selecting it.
      state.queue = state.queue.filter(item => item.id !== track.id);
      forgetSoloQueueTrack(state.soloPlayback, track.id);
      state.current = { ...withTrackVip(track), requestedBy: state.current.requestedBy ?? username };
      state.playing = active && state.position < track.duration;
      state.updatedAt = state.playing ? now + TRANSITION_LEAD_MS : now;
      state.playbackVersion++;
      delete state.transitionStartedAt;
      if (state.soloPlayback.sleepAfter) state.soloPlayback.sleepAfter.trackId = track.id;
    } else if (data.action === 'room-playback-mode') {
      const changed = changeRoomMode(state, data.mode, random);
      if (!changed && !sleepChanged) {
        return { room: snapshot(row, online, now, transitionStatus(space, state, online, readiness), space.id), skipped: false };
      }
    } else if (data.action === 'enqueue' && randomRoom(state)) {
      const pool = roomPool(state);
      if (pool.some(item => item.id === track.id)) bad('already-queued', '这首歌已经在点歌池中。', 409);
      if (pool.length >= ROOM_POOL_LIMIT) bad('queue-full', `点歌池最多容纳 ${ROOM_POOL_LIMIT} 首歌曲。`, 409);
      const requested = { ...withTrackVip(track), requestedBy: username };
      pool.push(requested);
      if (!state.current) { state.current = requested; state.position = 0; state.updatedAt = now; state.playbackVersion++; }
      const remaining = state.current.duration - elapsed(state, now);
      const preloading = state.playing && remaining > 0 && remaining <= NEXT_PRELOAD_WINDOW;
      const redraw = requested.id !== state.current.id && !state.votes.length && !preloading;
      prepareRoomDraw(state, random, { redraw });
      if (state.queueFinished) reconcilePlayback(state, now, random);
      addRoomActivity(state.activities, { type: 'request', time: now, memberId: username, trackTitle: track.title });
      if (bridge) addXenoRecord(state, 'xenoRequests', { requestId: bridge.requestId, track: xenoTrack(track) });
    } else if (data.action === 'enqueue') {
      if (state.current?.id === track.id || state.queue.some(item => item.id === track.id)) bad('already-queued', '这首歌已经在房间播放列表中。', 409);
      const limit = solo ? SOLO_QUEUE_LIMIT : SHARED_QUEUE_LIMIT;
      if (state.queue.length >= limit) bad('queue-full', `待播列表最多容纳 ${limit} 首歌曲。`, 409);
      const requested = { ...withTrackVip(track), requestedBy: username };
      if (!state.current) { state.current = requested; state.position = 0; state.updatedAt = now; state.playbackVersion++; }
      else {
        state.queue.push(requested);
        if (solo) queueSoloTrack(state.soloPlayback, requested.id);
        if (state.queueFinished) reconcilePlayback(state, now, random);
      }
      addRoomActivity(state.activities, { type: 'request', time: now, memberId: username, trackTitle: track.title });
      if (bridge) addXenoRecord(state, 'xenoRequests', { requestId: bridge.requestId, track: xenoTrack(track) });
    } else if (data.action === 'select' && solo) {
      const requested = { ...withTrackVip(track), requestedBy: username };
      if (state.current?.id !== requested.id) rememberSoloTrack(state.soloPlayback, state.current, SOLO_QUEUE_LIMIT);
      forgetSoloQueueTrack(state.soloPlayback, requested.id);
      stageSoloTrack(state, requested, state.queue.filter(item => item.id !== requested.id), now);
    } else if (soloAction) {
      const requested = track ? { ...withTrackVip(track), requestedBy: username } : null;
      if (!changeSoloPlayback(state, data, row.revision, now, { track: requested, playlist, random, sidHash, online: playbackListeners(state, online) }) && !sleepChanged) {
        const transition = transitionStatus(space, state, online, readiness);
        return { room: snapshot(row, online, now, transition, space.id), skipped: false };
      }
    } else if (data.action === 'next' && solo) {
      if (!playbackOrder(state).canNext) bad('empty-queue', '待播列表没有下一首歌曲。', 409);
      skipped = advance(state, now, state.transitionStartedAt != null);
    } else if (data.action === 'remove' && randomRoom(state)) {
      if (!roomPool(state).some(track => track.id === data.trackId)) bad('not-queued', '这首歌已经不在点歌池中。', 404);
      state.roomPlayback.pool = roomPool(state).filter(track => track.id !== data.trackId);
      prepareRoomDraw(state, random);
    } else if (data.action === 'remove') {
      if (!state.queue.some(track => track.id === data.trackId)) bad('not-queued', '这首歌已经不在待播列表中。', 404);
      state.queue = state.queue.filter(track => track.id !== data.trackId);
      if (solo) forgetSoloQueueTrack(state.soloPlayback, data.trackId, true);
      if (!state.queue.length) state.votes = [];
    } else if (data.action === 'play') {
      if (!state.current) bad('empty-room', '先从你的歌单添加一首歌吧。', 409);
      state.position = elapsed(state, now);
      if (state.current.duration && state.position >= state.current.duration) state.position = 0;
      state.playing = true;
      state.updatedAt = now;
      state.playbackVersion++;
    } else if (data.action === 'pause') {
      state.position = elapsed(state, now);
      state.playing = false;
      state.updatedAt = now;
      state.playbackVersion++;
    } else if (data.action === 'seek') {
      if (!state.current) bad('empty-room', '先添加一首歌吧。', 409);
      if (typeof data.position !== 'number' || !Number.isFinite(data.position)) bad('invalid-position', '播放进度无效。');
      state.position = Math.max(0, Math.min(state.current.duration || 24 * 60 * 60, data.position));
      state.updatedAt = now;
      state.playbackVersion++;
    } else if (data.action === 'vote') {
      if (Object.hasOwn(data, 'currentId') && data.currentId !== (state.current?.id ?? null)) bad('stale-playback', '歌曲已更新，请重新确认是否切歌。', 409);
      if (!state.queue.length) bad('empty-queue', '先添加下一首歌，再来投票。', 409);
      if (state.votes.includes(username)) bad('already-voted', '你已经投过票了，等待其他听众的选择。', 409);
      if (!state.votes.length) {
        addRoomActivity(state.activities, { type: 'skip', time: now });
        if (recordXenoVotes) addXenoRecord(state, 'xenoSkipVotes', { id: row.revision + 1, at: now, nextTitle: xenoNextTitle(state) });
      }
      state.votes.push(username);
      const threshold = majority(online.members.length);
      if (state.votes.length >= threshold) skipped = advanceFromVote(row, now, threshold, random);
    } else if (data.action === 'ended') {
      if (data.currentId !== state.current?.id || (!Object.hasOwn(data, 'playbackVersion') && data.revision !== row.revision)) bad('stale-playback', '歌曲状态已更新。', 409);
      if (solo && device && data.decoderEnd === true && reachedRoundedEnd(state, data, sidHash, device, now)) {
        state.position = state.current.duration;
      }
      if (!state.playing || !state.current || elapsed(state, now) < (state.current.duration || Infinity)) bad('not-ended', '歌曲尚未播放完毕。', 409);
      const previousId = state.current.id;
      if (solo && device && data.decoderEnd === true && data.playbackVersion === state.playbackVersion) {
        const prior = state.soloPlayback.decoderEnds || [];
        state.soloPlayback.decoderEnds = [
          { id: previousId, version: state.playbackVersion, at: now },
          ...prior.filter(end => now - end.at <= HISTORY_REQUEST_MS),
        ].slice(0, 8);
      }
      if (tail) {
        // A session can only relinquish its own wait. Keep the original
        // bound if another decoder is still playing the same ending.
        tail.delete(sidHash);
        const pending = Math.max(now, ...tail.values());
        if (pending > now) {
          return { room: snapshot(row, online, now, null, space.id), skipped: false, tailWaitMs: pending - now };
        }
      }
      // Only an accepted decoder end can spend this intent. The normal
      // natural advance still owns history, repeat, sleep and the queue.
      const head = state.queue[0];
      const immediate = solo && device && data.decoderEnd === true
        && ownsSoloOutput(state.soloDevice, sidHash, device) && data.playbackVersion === state.playbackVersion
        && !state.soloPlayback.sleepAfter && state.soloPlayback.repeat !== 'one'
        && head && head.id !== previousId && head.id === data.gaplessNext
        && gaplessGrant?.trackId === head.id && gaplessGrant.expiresAt > now + 3000
        && gaplessGrant.space.id === space.id && gaplessGrant.sidHash === sidHash
        && await (gaplessGrant.library ? gaplessGrant.library.has(head) : gaplessGrant.valid(state)).catch(() => false);
      // Credit only the buffered opening already rendered by this solo
      // output. Preserve natural-end, history, sleep and queue semantics.
      const overlap = data.overlap;
      const incoming = state.queue[0];
      const acceptOverlap = solo && device && data.decoderEnd === true
        && ownsSoloOutput(state.soloDevice, sidHash, device) && data.playbackVersion === state.playbackVersion
        && !state.soloPlayback.sleepAfter && state.soloPlayback.repeat !== 'one'
        && incoming && incoming.id !== previousId && incoming.id === overlap?.trackId
        && Number.isSafeInteger(overlap.positionMs) && overlap.positionMs > 0
        && overlap.positionMs <= Math.min(8000, state.current.duration * 250, incoming.duration * 250);
      reconcilePlayback(state, now, random);
      if (acceptOverlap && state.current.id === incoming.id && state.transitionStartedAt === now) {
        delete state.transitionStartedAt;
        state.position = overlap.positionMs / 1000;
        state.playing = true;
      }
      skipped = state.current.id !== previousId;
      if (immediate && skipped && state.current.id === head.id && state.transitionStartedAt === now) {
        delete state.transitionStartedAt;
        state.playing = true;
        gaplessFrom = data.playbackVersion;
      }
    } else if (data.action === 'rename') {
      if (typeof data.name !== 'string' || !data.name.trim() || [...data.name.trim()].length > 24) bad('invalid-name', '房间名称需要 1 到 24 个字。');
      state.roomName = data.name.trim();
    } else bad('unknown-action', '未知房间操作。');
    if (solo) {
      // Keep the capability on the private output, so a second device's
      // read cannot truncate it or carry it across a takeover.
      if (device && ownsSoloOutput(state.soloDevice, sidHash, device)) {
        if (data.decoderEnd === true) state.soloDevice.decoderEnd = true;
        else delete state.soloDevice.decoderEnd;
      }
      boundSoloOrder(state, SOLO_QUEUE_LIMIT);
    }
    if (await saveCAS(db, row, space.id, now)) {
      if (continuing) carryReactions(space, priorVersion, state);
      if (bridge) return { track: xenoTrack(track) };
      const transition = transitionStatus(space, state, online, readiness);
      return { room: snapshot({ revision: row.revision + 1, state }, online, now, transition, space.id),
        skipped, ...(roomImport && { importTotal: roomImport.total }), ...(gaplessFrom != null && { gaplessFrom }), ...(editedPlaylist !== undefined ? { playlist: editedPlaylist } : {}) };
    }
  }
  bad('room-busy', '房间正在更新，请稍后再试。', 409);
}

export function createHandler({ recognitionFetch, readQQBadges = qqTrackBadges, importPlaylist = providerImport, resolveTrack = providerResolve, resolveKugou = providerKugou, callKugou, parseKugouCookie = () => null, checkMembership = providerMembership, fetchLyrics = providerLyrics, fetchArtwork = providerArtwork, searchTracks = providerSearch, similarTracks = readSimilarTracks, readMusicPage = providerMusicPage, loadBilibiliLink = readBilibiliVideo, loadBilibiliTrack = readBilibiliTrack, fetchBilibiliAudio = streamBilibiliAudio, now = () => Date.now(), random = Math.random, resolverCache = new ResolverCache({ now }), homeCharts = createHomeCharts({ now }), homeDaily = createHomeDaily({ now }), requireAccountDevice, requireAccountPassword, roomEvents = true } = {}) {
  const enableKugou = typeof callKugou === 'function';
  const kgCookie = (env, owner) => enableKugou && env.MUSIC_ACCOUNTS?.supports?.('kugou')
    ? env.MUSIC_ACCOUNTS.cookie(owner, 'kugou') : undefined;
  const kgConnected = (env, owner) => Boolean(parseKugouCookie(kgCookie(env, owner)));
  const clientDiagnostics = createClientDiagnostics({ now });
  const sharingByRoom = new WeakMap();
  const spaces = createPlaybackSpaces({ bad, initialRoom,
    onDeparture: (key, sidHash) => sharingByRoom.get(key)?.delete(sidHash),
  });
  const readiness = createRoomReadiness({ now, resolveTrack, searchTracks, normalizeTrack });
  const discoverTracks = createTrackDiscovery({ searchTracks, now });
  const homeRecommendations = createHomeRecommendations({ discoverTracks, similarTracks, searchTracks, homeCharts, readMusicPage, normalizeTrack, now });
  const openMusicPages = new Map();
  const musicPageReceipts = new Map();
  const roomSuggestionReceipts = new Map();

  function saveCatalogReceipt(receipts, data) {
    const id = randomToken().slice(0, 32);
    receipts.set(id, { ...data, expires: now() + SEARCH_TTL });
    while (receipts.size > 96) receipts.delete(receipts.keys().next().value);
    return id;
  }

  function catalogReceipt(receipts, id, sidHash, spaceId) {
    const receipt = receipts.get(id);
    return receipt?.sidHash === sidHash && receipt.spaceId === spaceId && receipt.expires > now() ? receipt : null;
  }

  // Store only a short-lived snapshot for the private library currently open
  // in this session. The receipt is not a playback grant.
  function clearKugouPage(sidHash) {
    for (const [id, row] of musicPageReceipts) {
      if (row.kugouBinding && (row.sidHash === sidHash || row.expires <= now())) musicPageReceipts.delete(id);
    }
  }
  async function playbackPage(env, owner, spaceId, pageId) {
    const page = catalogReceipt(musicPageReceipts, pageId, owner.sidHash, spaceId);
    if (!page?.kugouBinding) return page;
    const cookie = kgCookie(env, owner);
    if (!cookie || page.kugouBinding !== await tokenHash(cookie) || cookie !== kgCookie(env, owner)) {
      bad('RESOLVE_AUTH_CHANGED', '酷狗账号已更改，请重新打开音乐库。', 409);
    }
    return page;
  }
  const qqDailyWrites = new Map();
  // Stored playlists and account-specific replies can predate the public
  // classification. Keep public checks fresh without pinning a badge forever.
  const trackVip = new Map();
  const cachedVip = id => {
    const entry = trackVip.get(id);
    if (entry && entry.expires > now()) return entry;
  };
  function rememberTrackVip(id, vip, checked = false) {
    if (typeof vip !== 'boolean') return;
    const previous = cachedVip(id);
    if (id.startsWith('qq:') && !checked && !vip && previous?.vip) return;
    if (!checked && previous?.checked && previous.vip === vip) return;
    trackVip.delete(id);
    trackVip.set(id, { vip, checked, expires: now() + 30 * 60 * 1000 });
    while (trackVip.size > TRACK_VIP_CACHE_LIMIT) trackVip.delete(trackVip.keys().next().value);
  }
  function withTrackVip(track) {
    const entry = track && cachedVip(track.id);
    if (!entry || entry.vip === track.vip || (track.platform === 'qq' && track.vip === true && !entry.checked)) return track;
    return { ...track, vip: entry.vip };
  }
  const pendingBadgeChecks = new Set();
  const versionCookie = (env, owner, platform) => catalogSource(platform) ? undefined : env.MUSIC_ACCOUNTS
    ? env.MUSIC_ACCOUNTS.cookie(owner, platform)
    : platform === 'netease' ? env.NETEASE_MUSIC_COOKIE : platform === 'qq' ? env.QQ_MUSIC_COOKIE : undefined;

  function handleKugouError(env, owner, cookie, error) {
    if (error?.code === 'KUGOU_LOGIN_EXPIRED' && env.MUSIC_ACCOUNTS?.expireKugou?.(owner, cookie)) {
      clearKugouPage(owner.sidHash);
      invalidateAccount(owner.sidHash, 'kugou');
    }
    throw error;
  }

  function checkKugouSource(playback, track, account) {
    const lossless = Boolean(account && playback?.accountSource && playback.quality?.format === 'flac' && playback.quality?.lossless);
    if ((!account && playback?.accountSource) || !completeSource(playback, now()) || playback.source !== 'kugou' || playback.trackId !== track.id ||
        !kugouStreamURL(playback.url, { lossless, account: Boolean(account && playback.accountSource === true) }) || playback.preview || playback.mediaPath) {
      throw new ProviderError('AUDIO_UNAVAILABLE', '酷狗未提供这版歌曲的完整播放权限。', 422);
    }
    return playback;
  }

  // The room resolver has no listener credentials or device. Only the
  // platform's anonymous, validated full recording can enter this cache.
  async function publicKugouRoomAudio(roomId, version, track, signal) {
    const authFingerprint = JSON.stringify([version, track.kugouMixId, track.kugouFileSize]);
    return resolverCache.resolve({
      sidHash: 'kugou-room:' + roomId, platform: 'kugou', trackId: track.id,
      duration: track.duration, quality: 'standard', authFingerprint, signal,
    }, async ({ signal }) => checkKugouSource(await resolveKugou(track, { signal, now }), track, false));
  }

  async function kugouAudio(env, owner, track, quality, signal, refresh = false, roomId) {
    const cookie = kgCookie(env, owner);
    const account = parseKugouCookie(cookie);
    if (!kugouCandidate(track, { account: Boolean(account) })) bad('AUDIO_UNAVAILABLE', '请连接有这首歌播放权限的酷狗账号。', 422);
    // Retry a failed CDN URL per device. Other listeners keep their working URL.
    let publicRefused = false;
    if (roomId && !refresh && !track.kugouRestricted && (!account || quality === 'standard')) {
      const room = await roomRow(env.DB, now(), { id: roomId, initialize: false });
      if (isCurrentTrack(room, track, now())) {
        const version = room.state.playbackVersion;
        try {
          const playback = await publicKugouRoomAudio(roomId, version, track, signal);
          return standardKugouPlayback(playback, quality, { roomDirect: true, playbackVersion: version });
        } catch (error) {
          if (!account || signal?.aborted || ![422, 502].includes(error?.status)) throw error;
          publicRefused = true;
        }
      }
    }
    const authFingerprint = await tokenHash(JSON.stringify([cookie, track.kugouMixId, track.kugouFileSize, track.kugouRestricted]));
    const playback = await resolverCache.resolve({
      sidHash: owner.sidHash, platform: 'kugou', trackId: track.id, duration: track.duration, quality: account ? quality : 'standard',
      authFingerprint, signal, refresh,
    }, async ({ signal }) => {
      const memberAudio = async () => {
        let dfid;
        try { dfid = await env.MUSIC_ACCOUNTS?.kugouPlaybackDevice?.(owner, cookie); }
        catch (error) {
          // ResolverCache only forwards typed provider errors.
          if (error?.name !== 'MusicAccountError') throw error;
          throw new ProviderError(error.code, error.publicMessage, error.status);
        }
        if (signal?.aborted) throw new ProviderError('REQUEST_ABORTED', '请求已取消。', 499);
        if (cookie !== kgCookie(env, owner)) throw new ProviderError('RESOLVE_AUTH_CHANGED', '酷狗账号已更改，请重新加载音源。', 409);
        return resolveKugouMember(track, { callKugou, account: dfid ? { ...account, dfid } : account, signal, quality, now });
      };
      if (publicRefused) return memberAudio();
      if (account && (track.kugouRestricted || quality !== 'standard')) {
        try { return await memberAudio(); }
        catch (error) { if (signal?.aborted || track.kugouRestricted || error?.code !== 'AUDIO_UNAVAILABLE') throw error; }
      }
      try { return await resolveKugou(track, { signal, now }); }
      catch (error) {
        if (!account || signal?.aborted || quality !== 'standard' || ![422,502].includes(error?.status)) throw error;
        return memberAudio();
      }
    }).catch(error => handleKugouError(env, owner, cookie, error));
    if (cookie !== kgCookie(env, owner)) bad('RESOLVE_AUTH_CHANGED', '酷狗账号已更改，请重新加载音源。', 409);
    checkKugouSource(playback, track, account);
    if (account && playback.accountSource) return playback;
    return standardKugouPlayback(playback, quality, account ? { accountSource: true } : {});
  }

  function standardKugouPlayback(playback, quality, flags) {
    return { source: 'kugou', kind: 'full', trackId: playback.trackId, url: playback.url, quality: playback.quality,
      expiresAt: playback.expiresAt, requestedQuality: quality, qualityLimited: quality !== 'standard', ...flags,
      ...(quality !== 'standard' && { fallbackReason: '酷狗提供标准音质，正在使用平台返回的完整版本。' }) };
  }

  async function versionAudio(env, owner, track, quality, signal, cookie = versionCookie(env, owner, track.platform), refresh = false, roomId) {
    if (catalogSource(track.platform)) {
      if (kugouCandidate(track, { account: true }) && !await env.CATALOG_LIBRARY?.has(track)) {
        return kugouAudio(env, owner, track, quality, signal, refresh, roomId);
      }
      await requireCatalogAudio(env, track);
      const label = env.CATALOG_LIBRARY.prepare ? await env.CATALOG_LIBRARY.prepare(track) : '授权曲库';
      if (!label) bad('AUDIO_UNAVAILABLE', '无法访问授权音频，请检查云盘连接和文件共享状态。', 422);
      return catalogPlayback(label, quality);
    }
    const authFingerprint = await tokenHash(cookie || 'anonymous');
    return resolverCache.resolve({ sidHash: owner.sidHash, platform: track.platform, trackId: track.id, duration: track.duration, quality, authFingerprint, signal, refresh },
      ({ signal }) => resolveTrack(track, { signal, cookie, quality, allowLossyFallback: true,
        onTrackVip: vip => rememberTrackVip(track.id, vip) }));
  }

  function catalogPlayback(label, quality) {
    return { kind: 'full', quality: { label }, requestedQuality: quality, qualityLimited: true,
      fallbackReason: label === '酷狗云盘' ? '使用站点获准共享的酷狗云盘文件，音质由原文件决定。' : '使用站点授权曲库中的文件，音质由原文件决定。' };
  }

  async function listRecordingVersions(env, owner, current, quality, signal, known, { alternativesOnly, repair = false }) {
    const query = [...`${current.title} ${current.artist}`].slice(0, 80).join('');
    const budget = AbortSignal.any([signal, AbortSignal.timeout(alternativesOnly ? 8000 : 16000)]);
    const providerDeadline = AbortSignal.timeout(alternativesOnly ? 3000 : 6000);
    const searchSignal = AbortSignal.any([budget, providerDeadline]);
    const searches = [
      searchTracks(query, { platform: 'all', includeCatalogs: true, limit: 30, signal: budget, providerDeadline }),
      searchTracks(query, { platform: 'bilibili', limit: 12, signal: searchSignal }),
    ];
    const results = await Promise.allSettled(searches);
    if (signal.aborted) bad('request-cancelled', '已取消查询。', 499);

    // Keep a second pressing per service. A trial or a lower tier for the
    // first result says nothing about the other edition's playback grant.
    const candidates = new Map();
    const ids = new Set([current.id]);
    let metadata;
    const add = track => {
      if (repair && track?.id === current.id) metadata = track;
      if (!track || !searchPlatforms.includes(track.platform) || ids.has(track.id) || !sameRecording(current, track)) return;
      ids.add(track.id);
      const group = candidates.get(track.platform) || [];
      if (group.length < 2) group.push(track);
      candidates.set(track.platform, group);
    };
    for (const track of known) add(track);
    for (const result of results) {
      if (result.status !== 'fulfilled' || !Array.isArray(result.value?.tracks)) continue;
      for (const item of result.value.tracks) add(normalizeTrack(item));
    }

    const checked = new Map();
    const sessionCookie = platform => platform === 'kugou' ? kgCookie(env, owner)
      : catalogSource(platform) ? undefined : env.MUSIC_ACCOUNTS?.cookie(owner, platform) || null;
    const check = async track => {
      if (budget.aborted || (!SEARCH_PLATFORMS.includes(track.platform) && !catalogSource(track.platform))) {
        return { ...track, availability: 'unverified', quality: null };
      }
      const platform = track.platform;
      const cookie = sessionCookie(platform);
      if (!checked.has(platform)) checked.set(platform, cookie);
      let source;
      try { source = await versionAudio(env, owner, track, quality, budget, cookie, repair); }
      catch (error) {
        if (error.code === 'RESOLVE_AUTH_CHANGED') throw error;
        if (repair) return { ...track, availability: 'unverified', repairStatus: repairStatus(null, error), quality: null };
        const unavailable = [403, 404, 422].includes(error?.status);
        return { ...withTrackVip(track), availability: unavailable ? 'unavailable' : 'unverified', quality: null };
      }
      const full = completeSource(source, now());
      return { ...withTrackVip(track), availability: full ? 'available' : source?.kind === 'unknown' || source?.kind === 'client-check' ? 'unverified' : 'unavailable',
        quality: full ? source.quality ?? null : null,
        ...(repair && { repairStatus: repairStatus(source, null, full), validUntil: source?.expiresAt }),
        ...(full && catalogSource(platform) && { catalogOnly: false, ...(source.source === 'kugou' && { catalogOrigin: 'kugou' }) }) };
    };
    const primary = alternativesOnly ? null : check(current);
    const choices = [...candidates].map(async ([platform, group]) => {
      if (!repair && platform === current.platform && primary && (await primary).availability === 'available') return;
      const versions = [];
      for (const track of group) {
        const row = await check(track);
        versions.push(row);
        if ((!repair && row.availability === 'unverified') || budget.aborted) break;
      }
      return versions.filter(row => row.availability === 'available').sort(compareSources)[0]
        || (platform !== current.platform ? versions[0] : undefined);
    });
    const rows = (await Promise.all([primary, ...choices])).filter(Boolean);
    for (const [platform, cookie] of checked) {
      const latest = sessionCookie(platform);
      if (latest !== cookie) bad('RESOLVE_AUTH_CHANGED', '音乐账号已更改，请重新查询音源。', 409);
    }
    if (repair && metadata && rows[0]) rows[0].metadata = metadata;
    return rows;
  }
  const repairPlaylist = createPlaylistRepair({
    now, bad, hash: tokenHash, normalizeTrack, maxLists: MAX_SAVED_PLAYLISTS, maxName: PLAYLIST_NAME_MAX,
    binding: (env, owner) => tokenHash(JSON.stringify([
      ...SEARCH_PLATFORMS.map(platform => versionCookie(env, owner, platform)), kgCookie(env, owner),
    ])),
    lookup: (env, owner, current, signal) => listRecordingVersions(env, owner, current, 'auto', signal, [], { repair: true }),
  });

  function trackForListener(track, connected) {
    if (!track?.kugouRestricted || track.platform !== 'kugou' || track.catalogOrigin === 'kugou-cloud') return withTrackVip(track);
    const { catalogOrigin, ...row } = track;
    const allowed = kugouCandidate(row, { account: connected });
    return { ...row, catalogOnly: !allowed, ...(allowed && { catalogOrigin: 'kugou' }) };
  }
  const withPlaylistTrackVip = (playlist, connected = false) => Array.isArray(playlist.tracks)
    ? { ...playlist, tracks: playlist.tracks.map(t => trackForListener(t, connected === true)) } : playlist;
  function homeMusicResponse(session, platform, result, extra = {}) {
    const tracks = result.status === 'ready'
      ? [...new Map(result.tracks.map(normalizeTrack).filter(track => track?.platform === platform).map(track => [track.id, track])).values()]
      : [];
    searchCatalog.add(session.sidHash, tracks, now());
    for (const track of tracks) rememberTrackVip(track.id, track.vip);
    return { status: result.status, tracks: tracks.map(withTrackVip), ...(result.updatedAt ? { updatedAt: result.updatedAt } : {}), ...extra };
  }
  const readPlaylist = async (input, { allowEmpty = false, ...options } = {}) => {
    const playlist = normalizeImportedPlaylist(await importPlaylist(input, options), { allowEmpty });
    for (const track of playlist.tracks) rememberTrackVip(track.id, track.vip);
    return withPlaylistTrackVip(playlist);
  };
  const playlistImports = createPlaylistImportJobs({ readPlaylist, now });
  const openingPlaylistReads = new Map();
  // Personal snapshots are scoped to this application user and linked
  // account. Never coalesce those requests with public playlist reads.
  const personalSource = async (session, account, listId) =>
    'account-' + (await tokenHash(JSON.stringify([session.username, String(account.userid)]))).slice(0, 32) + '-' + listId;
  async function personalPlaylist(session, account, listId, result) {
    return { ...result, platform: 'kugou', personal: true, sourceId: await personalSource(session, account, listId),
      tracks: result.tracks.map(normalizePlaylistTrack).filter(Boolean), notes: [] };
  }
  async function refreshImportedPlaylist(env, session, id, callerSignal) {
    const db = env.DB;
    const { username, sidHash } = session;
    const row = await readImportedPlaylist(db, username, id);
    if (!row.refresh_on_open) return { playlist: savedPlaylist(row) };
    let imported;
    if (row.platform === 'kugou' && row.source_id.startsWith('account-')) {
      const cookie = kgCookie(env, session);
      const account = parseKugouCookie(cookie);
      const listId = row.source_id.split('-').at(-1);
      if (account && row.source_id === await personalSource(session, account, listId)) {
        const signal = AbortSignal.any([callerSignal, AbortSignal.timeout(PLAYLIST_REFRESH_TIMEOUT_MS)]);
        const read = await kugouLibrary({ action: 'import', listId }, { account, callKugou, signal })
          .catch(error => handleKugouError(env, session, cookie, error)).catch(() => null);
        if (read?.tracks.length && cookie === kgCookie(env, session)) imported = await personalPlaylist(session, account, listId, read);
      }
    } else {
      const key = `${row.platform}:${row.source_id}`;
      let pending = openingPlaylistReads.get(key);
      if (!pending) {
        if (openingPlaylistReads.size >= MAX_OPEN_PLAYLIST_REFRESHES) {
          return { playlist: savedPlaylist(row), refreshFailed: true };
        }
        const signal = AbortSignal.timeout(PLAYLIST_REFRESH_TIMEOUT_MS);
        pending = readPlaylist(key, { signal, allowEmpty: true }).finally(() => openingPlaylistReads.delete(key));
        openingPlaylistReads.set(key, pending);
      }
      imported = await pending.catch(() => null);
    }
    const minimum = imported && Math.max(savedPlaylist(row).tracks?.length || 0, Math.min(imported.total, MAX_IMPORT_TRACKS));
    if (!imported || imported.platform !== row.platform || imported.sourceId !== row.source_id
      || (imported.partial && imported.tracks.length < minimum)) {
      const latest = await readImportedPlaylist(db, username, id);
      return { playlist: savedPlaylist(latest), refreshFailed: Boolean(latest.refresh_on_open && latest.updated_at === row.updated_at) };
    }
    if (callerSignal.aborted) bad('request-cancelled', '歌单更新已取消。', 499);
    const time = now();
    const updated = await db.prepare(`
      UPDATE user_playlists SET name = ?, data_json = ?, updated_at = MAX(updated_at + 1, ?)
      WHERE id = ? AND username = ? AND refresh_on_open = 1 AND updated_at = ?
        AND EXISTS (SELECT 1 FROM sessions WHERE sid_hash = ? AND username = ? AND expires_at > ?)
      RETURNING id, platform, data_json, updated_at, refresh_on_open
    `).bind(imported.name, JSON.stringify(imported), time, id, username, row.updated_at, sidHash, username, time).first();
    if (updated) return { playlist: savedPlaylist(updated) };
    const latest = await readImportedPlaylist(db, username, id);
    const active = await db.prepare('SELECT 1 FROM sessions WHERE sid_hash = ? AND username = ? AND expires_at > ?').bind(sidHash, username, time).first();
    if (!active) bad('unauthorized', '登录状态已更新，请重新登录。', 401);
    return { playlist: savedPlaylist(latest) };
  }
  const searchCatalog = new SearchCatalog();
  const xenoSearchCatalog = new SearchCatalog();
  const activeSearches = new Map();
  const roomMutations = new WeakMap();
  const readinessByRoom = new WeakMap();
  const joinsByRoom = new WeakMap();
  const mediaHandles = new Map();
  // A receipt for an already authorized queue preload, never a playback URL.
  // An eviction or process restart simply uses the usual transition.
  const onlinePreloads = new Map();

  function onlineHandoff(data, session, space, device, env) {
    const ticket = data.gaplessTicket;
    const grant = onlinePreloads.get(ticket);
    if (!grant || grant.sidHash !== session.sidHash || grant.device !== device
      || grant.space.id !== space.id || grant.trackId !== data.gaplessNext) return null;
    return { ...grant, async valid(state) {
      const cookie = versionCookie(env, session, grant.platform);
      const fingerprint = await tokenHash(cookie || 'anonymous');
      return onlinePreloads.get(ticket) === grant && grant.expiresAt > now() + 3000
        && state.playbackVersion === grant.version && state.current.id === grant.from
        && fingerprint === grant.authFingerprint;
    } };
  }

  function issueMedia(playback, session, track, space, offer, library) {
    const catalog = catalogSource(track.platform);
    const route = catalog ? 'catalog' : 'bilibili';
    const time = now();
    const expiresAt = Math.min(playback.expiresAt || time + 30 * 60_000, session.expiresAt);
    for (const [key, item] of mediaHandles) if (item.expiresAt <= time) mediaHandles.delete(key);
    const handle = randomToken().slice(0, 32);
    const { url, ...metadata } = playback;
    const source = catalog ? { track } : { url, referer: bilibiliVideoURL(track.sourceId), offer };
    mediaHandles.set(handle, { ...source, library, route, sidHash: session.sidHash, expiresAt, trackId: track.id, space: { kind: space.kind, id: space.id } });
    while (mediaHandles.size > 512) mediaHandles.delete(mediaHandles.keys().next().value);
    return { ...metadata, ...(library && { gapless: true }), source: `${route}-media`, mediaPath: `/api/${route}/media/${handle}`, expiresAt };
  }
  let membershipChecks = 0;
  function shareOffers(env, enabled, key = env.DB) {
    if (!enabled || !env.MUSIC_ACCOUNTS || !env.PRESENCE?.isOnline) return null;
    if (!sharingByRoom.has(key)) sharingByRoom.set(key, new Map());
    return sharingByRoom.get(key);
  }

  async function donorStillOnline(env, offers, offer, cookie, time, space) {
    const { owner, platform } = offer;
    const saved = await env.DB.prepare('SELECT username, expires_at FROM sessions WHERE sid_hash = ?').bind(owner.sidHash).first();
    return saved?.username === owner.username && saved.expires_at > time
      && (space?.kind !== 'room' || await spaces.membership(env.DB, owner, time, space.id))
      && offers.get(owner.sidHash)?.get(platform) === offer && env.PRESENCE.isOnline(owner.sidHash, time)
      && env.MUSIC_ACCOUNTS.cookie(owner, platform) === cookie;
  }

  async function canRequestKugou(env, space, listener) {
    if (space.kind !== 'room') return false;
    const scope = spaces.existing(env, space.id);
    const offers = scope && shareOffers(scope.env, true, scope.key);
    if (!offers?.size) return false;
    const time = now();
    const online = await onlineOffers(scope.env, offers, listener.allowedNames, time);
    for (const offer of online) {
      if (offer.platform !== 'kugou' || offer.owner.sidHash === listener.sidHash) continue;
      const cookie = scope.env.MUSIC_ACCOUNTS.cookie(offer.owner, 'kugou');
      if (cookie && await donorStillOnline(scope.env, offers, offer, cookie, time, space)) return true;
    }
    return false;
  }

  // Per-login, per-binding only. These checks describe the account, never
  // authorize audio. Explicit status checks work in solo mode as well.
  const membershipResults = new Map();
  function invalidateAccount(sidHash, platform) {
    for (const [key, grant] of onlinePreloads) {
      if (grant.sidHash === sidHash && (!platform || grant.platform === platform)) onlinePreloads.delete(key);
    }
    readiness.forget(sidHash);
    for (const key of platform ? [platform] : SEARCH_PLATFORMS) membershipResults.delete(sidHash + ':' + key);
    resolverCache.invalidate(sidHash, platform);
  }

  async function accountMembership(owner, platform, cookie, fingerprint) {
    const key = owner.sidHash + ':' + platform;
    const previous = membershipResults.get(key);
    if (previous?.fingerprint === fingerprint && previous.until > now()) return previous.result;
    if (membershipChecks >= MEMBERSHIP_CHECK_LIMIT) return null;
    membershipChecks++;
    const result = Promise.resolve().then(() =>
      checkMembership(platform, cookie, { signal: AbortSignal.timeout(7000) }))
      .then(member => membershipResults.get(key)?.result === result && typeof member === 'boolean' ? member : null, () => null)
      .finally(() => { membershipChecks--; });
    membershipResults.delete(key);
    membershipResults.set(key, { fingerprint, result, until: now() + UNKNOWN_RECHECK_MS });
    while (membershipResults.size > MAX_SHARING_SESSIONS * 3) membershipResults.delete(membershipResults.keys().next().value);
    return result;
  }

  // Only an explicit request can create an offer. Snapshot reads may renew an
  // existing one, but never grant consent to a new platform or account.
  async function verifyOffer(env, offers, offer, cookie, space) {
    const { owner, platform } = offer;
    offer.pending = true;
    let verified = false;
    try {
      const fingerprint = await tokenHash(cookie);
      if (offer.fingerprint && offer.fingerprint !== fingerprint) return false;
      const member = await accountMembership(owner, platform, cookie, fingerprint);
      if (member !== true || !await donorStillOnline(env, offers, offer, cookie, now(), space)) return false;
      offer.fingerprint = fingerprint;
      offer.member = true;
      offer.checkAfter = now() + MEMBER_RECHECK_MS;
      verified = true;
      return true;
    } finally {
      offer.pending = false;
      if (!verified && offers.get(owner.sidHash)?.get(platform) === offer) {
        stopSharing(offers, owner.sidHash, platform);
      }
    }
  }

  function checkOwnMembership(env, offers, owner, space) {
    const mine = offers?.get(owner.sidHash);
    if (!mine) return;
    for (const [platform, offer] of mine) {
      if (offer.pending || offer.checkAfter > now() || membershipChecks >= MEMBERSHIP_CHECK_LIMIT) continue;
      const cookie = env.MUSIC_ACCOUNTS.cookie(owner, platform);
      if (!cookie) stopSharing(offers, owner.sidHash, platform);
      else void verifyOffer(env, offers, offer, cookie, space).catch(() => {});
    }
  }

  function isCurrentTrack(room, track, time) {
    const current = room.state.current;
    return current?.id === track.id
      && !(room.state.playing && current.duration > 0 && elapsed(room.state, time) >= current.duration);
  }

  async function findSharedPlayback(env, offers, names, session, track, quality, request, ownQuality, space, refresh) {
    if (!offers?.size || request.signal.aborted) return null;
    const time = now();
    const donors = (await onlineOffers(env, offers, names, time))
      .filter(offer => offer.platform === track.platform && offer.owner.sidHash !== session.sidHash);
    if (!donors.length) return null;
    const room = await roomRow(env.DB, time, { id: space.id });
    if (!isCurrentTrack(room, track, time)) return null;

    // Bound upstream work even when several people have offered the same service.
    for (let attempt = 0; attempt < 2 && donors.length; attempt++) {
      const [offer] = donors.splice(Math.floor(random() * donors.length), 1);
      const cookie = env.MUSIC_ACCOUNTS.cookie(offer.owner, track.platform);
      if (!cookie || await tokenHash(cookie) !== offer.fingerprint || !await donorStillOnline(env, offers, offer, cookie, now(), space)) continue;
      try {
        const source = await resolverCache.resolve({ sidHash: offer.owner.sidHash, platform: track.platform, trackId: track.id, duration: room.state.current.duration, quality, authFingerprint: offer.fingerprint, signal: request.signal, refresh },
          ({ signal }) => resolveTrack(room.state.current, { signal, cookie, quality, allowLossyFallback: true }));
        if (!completeSource(source, now())) continue;
        if (track.platform === 'bilibili' && !betterBilibiliAudio(source.quality, ownQuality)) continue;
        const url = validateAudioUrl(source.url, track.platform);
        return { offer, cookie, playbackVersion: room.state.playbackVersion, playback: {
          url, kind: 'full', quality: source.quality, expiresAt: source.expiresAt,
          requestedQuality: source.requestedQuality, qualityLimited: source.qualityLimited,
          fallbackReason: source.fallbackReason, shared: true,
          ...(Number.isFinite(source.loudnessGainDb) ? { loudnessGainDb: source.loudnessGainDb } : {}),
        } };
      } catch { if (request.signal.aborted) return null; }
    }
    return null;
  }

  async function findSharedKugouPlayback(env, offers, names, session, track, quality, request, space, refresh) {
    if (!offers?.size || request.signal.aborted || !kugouCandidate(track, { account: true })) return null;
    const time = now();
    let online;
    try { online = await onlineOffers(env, offers, names, time); }
    catch { return null; }
    const donors = online.filter(offer => offer.platform === 'kugou' && offer.owner.sidHash !== session.sidHash
      && offer.member === true && offer.checkAfter > time);
    if (!donors.length) return null;
    const room = await roomRow(env.DB, time, { id: space.id });
    if (!isCurrentTrack(room, track, time)) return null;
    const playbackVersion = room.state.playbackVersion;

    // Kugou account grants need the donor's registered playback device. Only
    // a verified online room member can lend that session, and only for the
    // current room recording. The URL stays in memory and is never persisted.
    for (let attempt = 0; attempt < 2 && donors.length; attempt++) {
      const [offer] = donors.splice(Math.floor(random() * donors.length), 1);
      let cookie, dfid;
      try {
        cookie = env.MUSIC_ACCOUNTS.cookie(offer.owner, 'kugou');
        if (!cookie || await tokenHash(cookie) !== offer.fingerprint
            || !await donorStillOnline(env, offers, offer, cookie, now(), space)) continue;
        if (typeof env.MUSIC_ACCOUNTS.kugouPlaybackDevice !== 'function') continue;
        dfid = await env.MUSIC_ACCOUNTS.kugouPlaybackDevice(offer.owner, cookie);
      } catch { continue; }
      const account = parseKugouCookie(cookie);
      if (!account || typeof dfid !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(dfid)) continue;
      const donorAccount = { ...account, dfid };
      try {
        const source = await resolverCache.resolve({
          sidHash: offer.owner.sidHash, platform: 'kugou', trackId: track.id,
          duration: room.state.current.duration || track.duration, quality,
          authFingerprint: JSON.stringify(['member', offer.fingerprint, playbackVersion, track.kugouMixId,
            track.kugouFileSize, track.kugouRestricted === true, quality]),
          signal: request.signal, refresh,
        }, async ({ signal }) => checkKugouSource(await resolveKugouMember(track, {
          callKugou, account: donorAccount, signal, quality, now,
        }), track, donorAccount));
        if (!completeSource(source, now())) continue;
        return { offer, cookie, playbackVersion, playback: {
          source: 'kugou', kind: 'full', trackId: track.id, url: source.url,
          quality: source.quality, expiresAt: source.expiresAt,
          requestedQuality: source.requestedQuality, qualityLimited: source.qualityLimited === true,
          ...(source.fallbackReason ? { fallbackReason: source.fallbackReason } : {}),
          shared: true, accountSource: true,
        } };
      } catch (error) {
        if (request.signal.aborted) return null;
        if (error?.code === 'KUGOU_LOGIN_EXPIRED') {
          let expired = false;
          try { expired = env.MUSIC_ACCOUNTS.expireKugou?.(offer.owner, cookie) === true; }
          catch { /* The donor's session may already be revoked. */ }
          if (expired) {
            stopSharing(offers, offer.owner.sidHash, 'kugou');
            invalidateAccount(offer.owner.sidHash, 'kugou');
          }
        }
      }
    }
    return null;
  }

  async function serializeRoom(db, operation) {
    const pending = (roomMutations.get(db) || Promise.resolve()).catch(() => {}).then(operation);
    roomMutations.set(db, pending);
    try { return await pending; }
    finally { if (roomMutations.get(db) === pending) roomMutations.delete(db); }
  }

  async function onlineRoom(env, names, time, space = { key: env.DB }) {
    const online = await members(env, names, time, space.kind === 'room' ? space.id : null);
    if (space.kind === 'solo') return { ...online, joins: [] };
    const { key } = space;
    if (!joinsByRoom.has(key)) joinsByRoom.set(key, { entries: [], visits: new WeakSet(), names: new Set() });
    const feed = joinsByRoom.get(key);
    for (const { id } of online.members) {
      const visit = online.visits.get(id);
      if (visit ? feed.visits.has(visit) : feed.names.has(id)) continue;
      if (visit) feed.visits.add(visit);
      addRoomActivity(feed.entries, { type: 'join', time: visit?.time ?? time, memberId: id });
    }
    feed.names = new Set(online.members.map(member => member.id));
    return { ...online, joins: feed.entries };
  }

  function roomSnapshot(env, scope) {
    return serializeRoom(env.DB, async () => {
      const time = now();
      const { space, owner } = await scope(time);
      const online = await onlineRoom(space.env, owner.allowedNames, time, space);
      const room = await readRoom(env.DB, online, now, readinessByRoom, undefined, { ...space, random });
      attachReactions(room, space, online, time);
      if (space.kind === 'room' && room.queue.length) room.readiness = readiness.summary(space, room, online);
      return { room, space, owner };
    });
  }

  async function pauseSoleSoloSession(env, session, time, device) {
    const id = spaces.activeSpace(env, session.sidHash);
    if (!id?.startsWith('solo:')) return null;
    const solo = spaces.existing(env, id);
    const { revision, state } = await roomRow(env.DB, time, { id, initialize: false });
    const timerOwned = state.soloPlayback?.sleepAfter?.sidHash === session.sidHash;
    const lastOutput = state.soloDevice ? ownsSoloOutput(state.soloDevice, session.sidHash, device)
      : !solo?.env.PRESENCE.activeSessionIds(time).some(sid => sid !== session.sidHash);
    const muteCurrent = (state.playing || state.transitionStartedAt != null) && lastOutput;
    if (timerOwned) delete state.soloPlayback.sleepAfter;
    if (muteCurrent) {
      state.position = elapsed(state, time);
      state.updatedAt = time;
      state.playing = false;
      state.playbackVersion++;
      delete state.transitionStartedAt;
    }
    if (!timerOwned && !muteCurrent) return null;
    return env.DB.prepare(`UPDATE room SET state_json = ?, revision = revision + 1
      WHERE id = ? AND revision = ? AND EXISTS (
        SELECT 1 FROM sessions WHERE sid_hash = ? AND username = ? AND expires_at > ?
      )`).bind(JSON.stringify(state), id, revision, session.sidHash, session.username, time);
  }
  let searchCount = 0;
  async function handle(request, env, { directXenoBridge = false, passivePresence = false, onPlaybackChange } = {}) {
    const receivedAt = now();
    const timedJson = (value, status = 200, headers = {}) => json({ ...value, serverReceivedAt: receivedAt, serverTime: now() }, status, headers);
    try {
      const url = new URL(request.url);
      const path = url.pathname.replace(/\/$/, '');
      if (!env.DB) bad('database-unavailable', '音乐库正在准备，请稍后再试。', 503);
      const time = now();
      if (path.startsWith('/api/admin/')) {
        return await operations(request,env,url,time,{bad,body,json:timedJson});
      }
      if (isXenoBridgePath(path)) {
        authorizeXenoBridge(request, env, directXenoBridge && path === url.pathname);
        const roomId = xenoBridgeRoomId(env);
        if (path === '/api/xeno/request' && request.method === 'POST') {
          const data = await body(request, 1024, { checkOrigin: false });
          const { trackId, requestId } = data;
          if (typeof trackId !== 'string' || !/^(?:netease:\d{1,24}|qq:[A-Za-z0-9]{1,40})$/.test(trackId)
            || typeof requestId !== 'string' || !XENO_REQUEST_ID.test(requestId)) bad('invalid-song-request', '点歌编号无效。');
          const result = await serializeRoom(env.DB, async () => {
            const time = now();
            if (request.signal.aborted) bad('request-cancelled', '点歌请求已取消。', 499);
            const space = await spaces.bridgeRoom(env, roomId, time, { touchActivity: true });
            if (env.SESSION_CACHE) await env.DB.refreshAuthRevision?.();
            const online = await onlineRoom(space.env, await allowedNames(env), time, space);
            const track = xenoSearchCatalog.get(env.DB, trackId, time);
            const result = await mutateRoom(env.DB, 'Xeno', online, { action: 'enqueue', trackId }, time, null, readinessByRoom, withTrackVip, { space, random, bridge: { track, requestId } });
            try { onPlaybackChange?.({ kind: space.kind, id: space.id }); }
            catch { /* Refresh failures do not undo a committed room operation. */ }
            return result;
          });
          return json(result);
        }
        const space = await spaces.bridgeRoom(env, roomId, time);
        if (path === '/api/xeno/events' && request.method === 'GET') return json(await xenoVoteEvents(env.DB, space.id, url.searchParams, time));
        if (path === '/api/xeno/playing' && request.method === 'GET') return json(await xenoPlayback(env.DB, space, now));
        if (path === '/api/xeno/search' && request.method === 'POST') {
          const data = await body(request, 1024, { checkOrigin: false });
          const query = typeof data.query === 'string' ? data.query.trim() : '';
          if (!query || [...query].length > 80 || /[\u0000-\u001f\u007f-\u009f]/u.test(query)) bad('INVALID_SEARCH_QUERY', '请输入1到80个字的歌名、歌手或专辑。');
          if (request.signal.aborted) bad('SEARCH_CANCELLED', '搜索已取消。', 499);
          if (searchCount >= 4) bad('SEARCH_BUSY', '正在搜索歌曲，请稍后再试。', 429);
          searchCount++;
          try {
            const result = await searchTracks(query, { platform: 'all', limit: XENO_SEARCH_LIMIT, signal: request.signal });
            if (request.signal.aborted) bad('SEARCH_CANCELLED', '搜索已取消。', 499);
            if (!Array.isArray(result?.tracks)) bad('INVALID_SEARCH_RESPONSE', '平台暂时没有返回有效搜索结果，请重试。', 502);
            const tracks = [...new Map(result.tracks.map(normalizeTrack).filter(track => track && MUSIC_PLATFORMS.includes(track.platform)).map(track => [track.id, track])).values()].slice(0, XENO_SEARCH_LIMIT);
            xenoSearchCatalog.add(env.DB, tracks, now());
            for (const track of tracks) rememberTrackVip(track.id, track.vip);
            return json({ tracks: tracks.map(xenoTrack) });
          } catch (error) {
            if (request.signal.aborted || error?.name === 'AbortError') bad('SEARCH_CANCELLED', '搜索已取消。', 499);
            throw error;
          } finally {
            searchCount--;
          }
        }
        bad('method-not-allowed', '不支持这个请求。', 405);
      }
      if (path === '/api/room/access' && request.method === 'POST') {
        // Old clients need a successful response to leave a cached onboarding screen.
        await body(request, 1024);
        return timedJson({ unlocked: true });
      }
      const deviceLogin = requireAccountDevice ?? Boolean(env.PUBLIC_ORIGIN);
      const passwordAuth = requireAccountPassword ?? deviceLogin;
      const legacySharing = deviceLogin || env.LEGACY_ROOM_SHARING === '1';
      const isSession = path === '/api/session' && request.method === 'GET';
      const isRegistration = path === '/api/register' && request.method === 'POST';
      const isLogin = path === '/api/login' && request.method === 'POST';
      if (env.SESSION_CACHE) await env.DB.refreshAuthRevision?.();
      const names = await allowedNames(env);
      const legacyOffers = shareOffers(env, legacySharing);
      const scopedRequest = url.searchParams.has('space') || url.searchParams.has('roomId');
      const device = scopedRequest || path === '/api/spaces' ? playbackDevice(url.searchParams) : null;
      const mediaRequest = path.match(/^\/api\/(bilibili|catalog)\/media\/(.*)$/);
      const legacyPresence = path !== '/api/notices' && path !== '/api/duo-space' && path !== '/api/song-recognition' && !scopedRequest && !mediaRequest && path !== '/api/spaces' && path !== '/api/listening-stats' && path !== '/api/listening-reports' && path !== '/api/smart-playlists' && path !== '/api/qq/track-vip' && !path.startsWith('/api/home-music');
      let isolatedSignup = false;
      const touchPresence = sidHash => legacyPresence && !isolatedSignup && !spaces.hasScopedSession(env, sidHash);
      if (isRegistration) {
        const data = await body(request);
        const wanted = cleanName(data.username);
        if (!wanted) bad('invalid-username', `名字需要 1 到 ${NAME_MAX} 个字。`, 400);
        const password = passwordAuth ? confirmedAccountPassword(data) : null;
        if (password && (names.includes(wanted) || whitelist(env).includes(wanted))) {
          bad('username-taken', '这个名字已经有人用了，换一个吧。', 409);
        }
        const clientToken = clientCookieToken(request) || randomToken();
        const clientHash = await deviceHash(clientToken);
        const passwordHash = password ? await hashAccountPassword(password) : null;
        await serializeRoom(env.DB, async () => {
          const { registered, retired } = await nameRegistry(env.DB);
          if (whitelist(env).includes(wanted) || registered.has(wanted) || retired.has(wanted)) {
            bad('username-taken', '这个名字已经有人用了，换一个吧。', 409);
          }
          const throttle = await env.DB.prepare('SELECT last_registered_at FROM registration_throttle WHERE client_hash = ?').bind(clientHash).first();
          if (throttle && time - Number(throttle.last_registered_at) < NAME_WINDOW) {
            bad('register-rate-limited', `这台设备 24 小时内只能注册一次，约 ${hoursUntil(time, Number(throttle.last_registered_at))} 小时后再试。`, 429);
          }
          await env.DB.batch([
            env.DB.prepare('INSERT INTO user_accounts (username, created_at, last_renamed_at, signup_client_hash) VALUES (?, ?, 0, ?)')
              .bind(wanted, time, clientHash),
            ...(passwordHash ? [env.DB.prepare('INSERT INTO account_passwords (username, password_hash) VALUES (?, ?)').bind(wanted, passwordHash)] : []),
            env.DB.prepare('INSERT INTO registration_throttle (client_hash, last_registered_at) VALUES (?, ?) ON CONFLICT(client_hash) DO UPDATE SET last_registered_at = excluded.last_registered_at').bind(clientHash, time),
          ]);
        });
        return timedJson({ username: wanted }, 200, { 'set-cookie': clientCookieValue(request, clientToken, env) });
      }
      if (isSession) {
        const session = await authenticate(request, env, time, { required: false, names, revisionChecked: true, touchPresence: !deviceLogin && touchPresence });
        const passwordSetupRequired = Boolean(session && passwordAuth && !await readAccountPassword(env.DB, session.username));
        let headers = {};
        if (session && deviceLogin && !await signupClientHash(env, session.username)) {
          if (touchPresence(session.sidHash)) await recordPresence(env, session, time);
          headers = await enrollAccountDevice(request, env, session, time);
        }
        const profile = session ? await env.DB.prepare('SELECT avatar_json FROM user_profiles WHERE username = ?').bind(session.username).first() : null;
        const visibleNames = deviceLogin ? (session ? [session.username] : []) : session?.allowedNames ?? names;
        return timedJson({
          user: session ? { username: session.username, avatar: profile ? parseJSON(profile.avatar_json, null) : null } : null,
          whitelist: visibleNames,
          ...(passwordAuth ? { passwordAuth, passwordSetupRequired } : {}),
        }, 200, headers);
      }
      if (path === '/api/account/password' && request.method === 'POST' && passwordAuth) {
        const data = await body(request);
        const session = await authenticate(request, env, time, { required: false, names, revisionChecked: true, touchPresence: false });
        const username = data.username === undefined ? session?.username : typeof data.username === 'string' ? data.username.trim() : '';
        const sidHash = session && session.username === username ? session.sidHash : null;
        if (!username || !names.includes(username) || (session && !sidHash)) bad('account-device-required', ACCOUNT_DEVICE_REQUIRED, 403);
        const clientToken = !sidHash && clientCookieToken(request);
        const clientHash = clientToken ? await deviceHash(clientToken) : null;
        if (!sidHash && !await isAccountDevice(env.DB, username, await signupClientHash(env, username), clientHash)) {
          bad('account-device-required', ACCOUNT_DEVICE_REQUIRED, 403);
        }
        if (await readAccountPassword(env.DB, username)) bad('account-password-already-set', '这个账号已经设置了密码，请使用密码登录。', 409);
        const passwordHash = await hashAccountPassword(confirmedAccountPassword(data));
        const saved = await setFirstAccountPassword(env.DB, { username, passwordHash, sidHash, deviceHash: clientHash, time: now() });
        if (!saved) {
          if (await readAccountPassword(env.DB, username)) bad('account-password-already-set', '这个账号已经设置了密码，请使用密码登录。', 409);
          bad('account-device-required', ACCOUNT_DEVICE_REQUIRED, 403);
        }
        return timedJson({ username, signedIn: Boolean(sidHash) });
      }
      if (isLogin) {
        const data = await body(request);
        const username = typeof data.username === 'string' ? data.username.trim() : '';
        if (passwordAuth && data.password === undefined) bad('account-password-required', UPDATE_FOR_PASSWORDS, 403);
        if (!names.includes(username)) {
          if (passwordAuth) bad('invalid-account-credentials', INVALID_ACCOUNT_LOGIN, 403);
          bad('not-whitelisted', '没有找到这个名字，请先注册，或检查有没有输入正确。', 403);
        }
        const passwordHash = await readAccountPassword(env.DB, username);
        const ownerHash = await signupClientHash(env, username);
        const clientToken = clientCookieToken(request);
        let passwordAttempt;
        if (passwordAuth || passwordHash) {
          if (!passwordHash || !validAccountPassword(data.password)) bad('invalid-account-credentials', INVALID_ACCOUNT_LOGIN, 403);
          passwordAttempt = await recordPasswordAttempt(env.DB, username, time);
          if (!passwordAttempt) bad('account-password-rate-limited', '尝试次数过多，请稍后再登录。', 429);
          if (!await matchesAccountPassword(data.password, passwordHash)) bad('invalid-account-credentials', INVALID_ACCOUNT_LOGIN, 403);
        } else if (deviceLogin || ownerHash) {
          const recognized = await isAccountDevice(env.DB, username, ownerHash, clientToken && await deviceHash(clientToken));
          if (!recognized) {
            const existing = await authenticate(request, env, time, { required: false, names, revisionChecked: true, touchPresence: false });
            if (existing?.username === username) {
              const headers = ownerHash ? {} : await enrollAccountDevice(request, env, existing, time);
              return timedJson({ user: { username } }, 200, headers);
            }
            bad('account-device-required', '请在注册或已登录过此账号的设备上继续。', 403);
          }
        }
        const previous = cookieToken(request, env);
        const previousHash = /^[a-f0-9]{64}$/.test(previous) ? await tokenHash(previous) : null;
        const token = randomToken();
        const sidHash = await tokenHash(token);
        const loginTime = now();
        const lastSeen = legacyPresence && !(deviceLogin && ownerHash) ? loginTime : 0;
        await serializeRoom(env.DB, async () => {
          if ((await readAccountPassword(env.DB, username)) !== passwordHash || !(await allowedNames(env)).includes(username)) {
            bad('invalid-account-credentials', INVALID_ACCOUNT_LOGIN, 403);
          }
          await env.DB.batch([
            ...(previousHash ? [env.DB.prepare('DELETE FROM sessions WHERE sid_hash = ?').bind(previousHash)] : []),
            env.DB.prepare('INSERT INTO sessions (sid_hash, username, expires_at, last_seen) VALUES (?, ?, ?, ?)').bind(sidHash, username, loginTime + SESSION_AGE, lastSeen),
            env.DB.prepare('INSERT OR IGNORE INTO user_library (username, favorites_json, history_json) VALUES (?, ?, ?)').bind(username, '[]', '[]'),
            env.DB.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(loginTime),
          ]);
        });
        if (previousHash) {
          stopSharing(legacyOffers, previousHash);
          spaces.forget(env, previousHash);
          invalidateAccount(previousHash);
          clearKugouPage(previousHash);
          searchCatalog.clear(previousHash);
          activeSearches.get(previousHash)?.abort();
          env.PRESENCE?.forget(previousHash);
          await Promise.resolve().then(() => env.MUSIC_ACCOUNTS?.clearSession?.({ sidHash: previousHash })).catch(() => {});
        }
        if (passwordAttempt) await clearPasswordAttempts(env.DB, username, passwordAttempt).catch(() => {});
        if (lastSeen) env.PRESENCE?.touch({ sidHash, username, expiresAt: loginTime + SESSION_AGE }, loginTime);
        const response = timedJson({ user: { username } }, 200, { 'set-cookie': cookieValue(request, token, SESSION_AGE / 1000, env) });
        if (clientToken && (deviceLogin || ownerHash)) response.headers.append('set-cookie', clientCookieValue(request, clientToken, env));
        return response;
      }
      const session = await authenticate(request, env, time, { names, revisionChecked: true, touchPresence: !deviceLogin && touchPresence });
      if (path === '/api/notices') {
        return await noticeFeed(request,env,session.username,time,{bad,body,json:timedJson});
      }
      const ownerHash = deviceLogin && (!scopedRequest || path === '/api/bootstrap') ? await signupClientHash(env, session.username) : null;
      isolatedSignup = deviceLogin && !scopedRequest && Boolean(ownerHash);
      if (deviceLogin && touchPresence(session.sidHash)) await recordPresence(env, session, time);
      const { username } = session;
      if (path === '/api/song-recognition') {
        return timedJson(await songRecognition(request, env, session, time, tokenHash, bad, recognitionFetch));
      }
      if (path === '/api/duo-space' && ['GET', 'POST'].includes(request.method)) {
        const data = request.method === 'POST' ? await body(request, 2048) : null;
        const result = await serializeRoom(env.DB, async () => {
          const time = now();
          const owner = await authenticate(request, env, time, { touchPresence: false });
          return duoSpace({ env, spaces, session: owner, data, time, zone: url.searchParams.get('zone') || 'UTC',
            normalize: normalizeTrack, cleanName, bad });
        });
        return timedJson(result);
      }
      if (path === '/api/smart-playlists' && request.method === 'POST') {
        const data = await body(request);
        if (data.owner !== username) bad('account-changed', '当前账号已更换，请重新打开智能歌单。', 409);
        if (data.action === 'preview') {
          const { items, id, total } = await smartSelection(env.DB, username, { rule: data.rule, owner: username }, time);
          const connected = kgConnected(env, session);
          return timedJson({ id, total, items: items.map(({ track, liked, likedAt, plays, last }) => {
            const visible = trackForListener(track, connected);
            return { id: track.id, title: track.title, artist: track.artist, platform: track.platform,
              unavailable: Boolean(visible.catalogOnly), liked, likedAt, plays, last };
          }) });
        }
        return timedJson(await smartRules(env.DB, session, data, time, bad));
      }
      // Reading personal favorites must not create or activate a playback space.
      if (path === '/api/favorites' && request.method === 'GET') {
        const own = await library(env.DB, username);
        return timedJson({ username, favorites: own.favorites.map(withTrackVip) });
      }
      if (path === '/api/home-music' && request.method === 'GET') {
        const platforms = url.searchParams.getAll('platform');
        const kinds = url.searchParams.getAll('kind');
        const [platform] = platforms;
        const [kind] = kinds;
        const supported = ['daily', 'chart'].includes(kind) || (platform === 'netease' && kind === 'radar');
        if (platforms.length !== 1 || !MUSIC_PLATFORMS.includes(platform) || kinds.length !== 1 || !supported) {
          bad('invalid-home-music', '请选择有效的平台推荐或热歌榜。');
        }
        if (kind === 'chart') {
          const result = await homeCharts(platform).then(tracks => ({ status: 'ready', tracks }), () => ({ status: 'unavailable', tracks: [] }));
          if (request.signal.aborted) bad('request-cancelled', '请求已取消。', 499);
          const owner = await authenticate(request, env, now(), { touchPresence: false });
          return timedJson(homeMusicResponse(owner, platform, result));
        }
        const account = env.MUSIC_ACCOUNTS;
        const credential = owner => platform === 'qq' ? account?.qqDailyKey?.(owner) : account?.cookie(owner, 'netease');
        const accessRequired = { status: 'authorization-required', tracks: [] };
        const active = credential(session);
        let result = active ? await homeDaily(platform, session.sidHash, active, kind) : accessRequired;
        if (request.signal.aborted) bad('request-cancelled', '请求已取消。', 499);
        const owner = await authenticate(request, env, now(), { touchPresence: false });
        const current = credential(owner);
        if (owner.sidHash !== session.sidHash || current !== active) result = accessRequired;
        return timedJson(homeMusicResponse(owner, platform, result, {
          connected: Boolean(account?.cookie(owner, platform)),
          authorized: Boolean(current) && result.status !== 'authorization-required',
          ...(platform === 'qq' ? { credentialStored: Boolean(current), authorizationUrl: QQ_DAILY_KEY_URL } : {}),
        }));
      }
      if (path === '/api/home-music/qq/credential' && ['POST', 'DELETE'].includes(request.method)) {
        const data = await body(request, 1024);
        const accounts = env.MUSIC_ACCOUNTS;
        if (!accounts?.setQQDailyKey) bad('home-qq-authorization-unavailable', '服务端暂未启用 QQ 音乐每日推荐授权。', 503);
        if (request.method === 'DELETE') {
          qqDailyWrites.delete(session.sidHash);
          accounts.removeQQDailyKey(session);
          return timedJson({ ok: true });
        }
        const apiKey = typeof data.apiKey === 'string' ? data.apiKey.trim() : '';
        if (!validQQDailyKey(apiKey)) bad('invalid-qq-daily-key', '请输入 QQ 音乐提供的 API Key。');
        if (qqDailyWrites.has(session.sidHash)) bad('qq-daily-key-in-progress', '正在验证 QQ 音乐授权，请稍后再试。', 409);
        const operation = {};
        qqDailyWrites.set(session.sidHash, operation);
        try {
          const result = await homeDaily('qq', session.sidHash, apiKey);
          if (request.signal.aborted || qqDailyWrites.get(session.sidHash) !== operation) bad('request-cancelled', '授权已取消。', 409);
          if (result.status === 'authorization-required') bad('qq-daily-key-rejected', 'QQ 音乐拒绝了这个 API Key，请核对或重新生成。', 422);
          if (result.status !== 'ready') bad('qq-daily-unavailable', 'QQ 音乐暂时无法返回每日推荐，请稍后再试。', 502);
          const latest = await authenticate(request, env, now(), { touchPresence: false });
          if (latest.sidHash !== session.sidHash || qqDailyWrites.get(session.sidHash) !== operation) bad('request-cancelled', '授权已取消。', 409);
          accounts.setQQDailyKey(latest, apiKey);
          return timedJson(homeMusicResponse(latest, 'qq', result, { connected: Boolean(accounts.cookie(latest, 'qq')), authorized: true, credentialStored: true, authorizationUrl: QQ_DAILY_KEY_URL }));
        } finally {
          if (qqDailyWrites.get(session.sidHash) === operation) qqDailyWrites.delete(session.sidHash);
        }
      }
      if (path === '/api/qq/track-vip' && request.method === 'POST') {
        const { ids } = await body(request, 2048);
        if (!Array.isArray(ids) || !ids.length || ids.length > 50 ||
            ids.some(id => typeof id !== 'string' || !/^qq:[a-zA-Z0-9]{10,24}$/.test(id))) {
          bad('invalid-track-ids', '请选择有效的 QQ 音乐歌曲。', 400);
        }
        const wanted = [...new Set(ids)];
        const missing = wanted.filter(id => !cachedVip(id)?.checked);
        if (missing.length) {
          if (pendingBadgeChecks.size >= 16 || pendingBadgeChecks.has(session.sidHash)) {
            bad('badge-check-busy', '正在更新歌曲标识，请稍后再试。', 429);
          }
          pendingBadgeChecks.add(session.sidHash);
          try {
            const flags = await readQQBadges(missing, { signal: request.signal });
            for (const id of missing) rememberTrackVip(id, flags.get(id), true);
          } finally { pendingBadgeChecks.delete(session.sidHash); }
        }
        const tracks = wanted.flatMap(id => {
          const entry = cachedVip(id);
          return entry?.checked ? [{ id, vip: entry.vip }] : [];
        });
        return timedJson({ tracks });
      }
      if (path === '/api/listening-reports' && request.method === 'GET') {
        const setting = { ...await preferences(env.DB, session.username, time), username: session.username };
        if (url.searchParams.get('settings') === '1') return timedJson(setting);
        const range = reportPeriod(url.searchParams.get('period'), time);
        if (!range) bad('invalid-period', '请选择有效的年月。', 400);
        const report = await readReport(env.DB, session.username, range);
        return timedJson({ ...setting, report });
      }
      if (path === '/api/listening-reports' && request.method === 'POST') {
        const data = await body(request);
        return timedJson(await serializeRoom(env.DB, async () => {
          const time = now();
          const owner = await authenticate(request, env, time, { touchPresence: false });
          return updateReports(env.DB, owner.username, data, time, bad);
        }));
      }
      if (path === '/api/listening-stats' && request.method === 'GET') {
        return timedJson(await readAccountListening(env.DB, session.username));
      }
      if (path === '/api/listening-stats' && request.method === 'POST') {
        const data = await body(request);
        const result = await serializeRoom(env.DB, async () => {
          const time = now();
          const owner = await authenticate(request, env, time, { touchPresence: false });
          if (data.username !== owner.username) bad('listening-account-changed', '账号已更新，请重新同步收听时长。', 409);
          const report = normalizeListeningReport(data, time);
          if (!report) bad('invalid-listening-report', '收听时长记录无效。');
          return recordAccountListening(env.DB, owner.username, report);
        });
        return timedJson(result);
      }
      if (path === '/api/spaces' && request.method === 'GET') {
        if (url.searchParams.get('lobby') === '1') return timedJson({ rooms: await spaces.lobby(env.DB, session, time) });
        return timedJson({ room: await spaces.current(env.DB, session, time) });
      }
      if (path === '/api/spaces' && request.method === 'POST') {
        const data = await body(request);
        const room = await serializeRoom(env.DB, async () => {
          const time = now();
          const current = await authenticate(request, env, time, { touchPresence: false });
          const changed = await spaces.change(env, current, data, time, () => pauseSoleSoloSession(env, current, time, device));
          readiness.forget(current.sidHash);
          return changed;
        });
        return timedJson({ room }, data.action === 'create' ? 201 : 200);
      }
      if (path === '/api/recommendations' && request.method === 'GET') {
        const artists = url.searchParams.getAll('artist');
        if (url.searchParams.get('view') === 'discover') {
          const [own, playlists] = await Promise.all([
            library(env.DB, username, { includeSoloListens: true }), listPlaylists(env.DB, username),
          ]);
          const { tracks, forYou } = await homeRecommendations({ ...own, playlists });
          if (request.signal.aborted) bad('request-cancelled', '推荐请求已取消。', 499);
          const owner = await authenticate(request, env, now(), { touchPresence: false });
          if (owner.sidHash !== session.sidHash || owner.username !== username) {
            bad('request-cancelled', '登录状态已更新，请重试。', 409);
          }
          const admitted = [...tracks, ...forYou].map(normalizeTrack);
          searchCatalog.add(owner.sidHash, admitted, now());
          for (const track of admitted) rememberTrackVip(track.id, track.vip);
          return timedJson({ tracks: tracks.map(withTrackVip), forYou: forYou.map(withTrackVip), view: 'discover' });
        }
        if (!artists.length) return timedJson({ tracks: STARTER_TRACKS });
        const artist = artists[0].trim();
        if (artists.length !== 1 || !artist || [...artist].length > 80 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(artists[0])) {
          bad('invalid-recommendation-artist', '请输入 1 到 80 个字的歌手名称。');
        }
        const result = await discoverTracks(artist);
        if (request.signal.aborted) bad('request-cancelled', '推荐请求已取消。', 499);
        const owner = await authenticate(request, env, now(), { touchPresence });
        const tracks = [...new Map(result.map(normalizeTrack).filter(track => track && MUSIC_PLATFORMS.includes(track.platform))
          .map(track => [track.id, track])).values()].slice(0, 12);
        searchCatalog.add(owner.sidHash, tracks, now());
        for (const track of tracks) rememberTrackVip(track.id, track.vip);
        return timedJson({ tracks: tracks.map(withTrackVip) });
      }
      const serializedPlayback = ['/api/bootstrap', '/api/room'].includes(path);
      const resolveSpace = async (time, owner = session, options = {}) => {
        let params = url.searchParams;
        if (isolatedSignup) {
          // Unscoped catalog and account calls follow the current player. Old
          // transport calls still use the room the session joined.
          const active = spaces.activeSpace(env, owner.sidHash);
          const inSolo = !serializedPlayback && active?.startsWith('solo:');
          const room = inSolo ? null : await spaces.current(env.DB, owner, time);
          params = new URLSearchParams(room ? { space: 'room', roomId: room.id } : { space: 'solo' });
          if (!room && active === sessionSoloId(owner.sidHash)) params.set('independent', '1');
        }
        return spaces.scope(env, owner, params, time, {
          passivePresence: passivePresence || path === '/api/room/source-sharing' || (path === '/api/room' && (request.method === 'POST' || url.searchParams.get('observe') === '1')),
          ...options,
        });
      };
      const snapshotScope = async time => {
        const owner = scopedRequest ? await authenticate(request, env, time, { touchPresence: false }) : session;
        return { owner, space: await resolveSpace(time, owner) };
      };
      if (mediaRequest && ['GET', 'HEAD'].includes(request.method)) {
        const [, route, handle] = mediaRequest;
        const source = /^[a-f0-9]{32}$/.test(handle) ? mediaHandles.get(handle) : null;
        const expired = () => bad(`${route}-audio-expired`, '音频地址已失效，请重新加载。', 404);
        if (!source || source.route !== route || source.sidHash !== session.sidHash || source.expiresAt <= now()) {
          expired();
        }
        const playbackSpace = source.space;
        const currentTime = now();
        const activeSpace = spaces.activeSpace(env, session.sidHash);
        if (activeSpace && activeSpace !== playbackSpace.id) {
          expired();
        }
        if (scopedRequest && (await resolveSpace(currentTime, session, { touchPresence: false })).id !== playbackSpace.id) {
          expired();
        }
        if (playbackSpace.kind === 'room' && !await spaces.membership(env.DB, session, currentTime, playbackSpace.id)) {
          expired();
        }
        if (route === 'catalog') {
          if (!env.CATALOG_LIBRARY) expired();
          return await (source.library || env.CATALOG_LIBRARY).stream(source.track, request);
        }
        if (source.offer) {
          const offer = source.offer;
          const scope = spaces.existing(env, playbackSpace.id);
          const offers = scope && shareOffers(scope.env, playbackSpace.kind === 'room' || legacySharing, scope.key);
          const active = offers?.get(offer.owner.sidHash)?.get('bilibili') === offer && offer.member && offer.checkAfter > now()
            && scope.env.PRESENCE.isOnline(offer.owner.sidHash, now());
          const cookie = active && env.MUSIC_ACCOUNTS.cookie(offer.owner, 'bilibili');
          const room = cookie && await roomRow(env.DB, now(), { id: playbackSpace.id });
          if (!room || !isCurrentTrack(room, { id: source.trackId }, now()) || await tokenHash(cookie) !== offer.fingerprint
            || !await donorStillOnline(scope.env, offers, offer, cookie, now(), playbackSpace)) {
            bad('bilibili-shared-audio-ended', '本次会员音源共享已结束，请重新加载。', 404);
          }
        }
        return await fetchBilibiliAudio(source, request);
      }
      if (path === '/api/room-readiness' && request.method === 'POST') {
        const data = await body(request, 1024);
        const scope = await resolveSpace(time, session, { touchPresence: false, passivePresence: true });
        const runtime = spaces.existing(env, scope.id);
        const stale = () => bad('room-readiness-stale', '房间或待播歌曲已更新。', 409);
        if (scope.kind !== 'room' || !runtime || data.username !== username) stale();
        const snapshot = async () => {
          const moment = now();
          const owner = await authenticate(request, env, moment, { touchPresence: false });
          if (owner.sidHash !== session.sidHash || owner.username !== username
            || spaces.activeSpace(env, owner.sidHash) !== scope.id
            || !runtime.env.PRESENCE.isOnline(owner.sidHash, moment)) stale();
          await resolveSpace(moment, owner, { touchPresence: false, passivePresence: true });
          return roomRow(env.DB, moment, { id: scope.id });
        };
        const result = await readiness.check({ session, space: runtime, signal: request.signal, snapshot,
          data: { ...data, quality: parseRequestedQuality(data.quality) } });
        if (!result) stale();
        return timedJson(result);
      }
      const scope = serializedPlayback ? null : await resolveSpace(time, session, { passivePresence: true });
      const recheckMediaScope = async () => {
        const current = await resolveSpace(now(), session, { touchPresence: false, passivePresence: true });
        if (current.id !== scope.id) bad('space-active-elsewhere', '播放空间已切换，请刷新重试。', 409);
      };
      const offersFor = space => space.kind === 'solo' ? null : shareOffers(space.env, space.kind === 'room' || legacySharing, space.key);
      const offers = scope ? offersFor(scope) : null;
      if (path === '/api/room/source-sharing' && request.method === 'POST') {
        const { platform, enabled, consent, roomId } = await body(request, 1024);
        if (!offers || roomId !== scope.id || !membershipPlatforms(env).includes(platform) || typeof enabled !== 'boolean') {
          bad('invalid-sharing', '请在当前房间选择可用的音乐平台。', 400);
        }
        if (!enabled) {
          stopSharing(offers, session.sidHash, platform);
          return timedJson({ enabled: false });
        }
        if (consent !== 'sharing-v1') bad('sharing-consent-required', '请阅读使用声明并确认共享授权。', 400);
        const cookie = env.MUSIC_ACCOUNTS.cookie(session, platform);
        if (!cookie) bad('sharing-disconnected', '请先连接该平台的音乐账号。', 409);
        if (!offers.has(session.sidHash) && offers.size >= MAX_SHARING_SESSIONS) {
          const offline = [...offers.keys()].find(hash => !scope.env.PRESENCE.isOnline(hash, now()));
          if (!offline) bad('sharing-limit', '当前房间共享人数已满。', 409);
          stopSharing(offers, offline);
        }
        const mine = offers.get(session.sidHash) || new Map();
        const offer = { owner: session, platform, member: false };
        mine.set(platform, offer);
        offers.set(session.sidHash, mine);
        if (!await verifyOffer(scope.env, offers, offer, cookie, scope)) {
          bad('sharing-unverified', '未能确认当前账号的有效会员身份，增益未开启。', 409);
        }
        return timedJson({ enabled: true });
      }
      if (path === '/api/diagnostics' && request.method === 'POST') {
        return clientDiagnostics(await body(request, MAX_BATCH_BYTES), { session, sink: env.CLIENT_DIAGNOSTICS });
      }
      if (path === PLAYBACK_FEEDBACK_PATH && request.method === 'POST') {
        return playbackFeedback(await body(request, MAX_BATCH_BYTES), { session, sink: env.CLIENT_DIAGNOSTICS });
      }
      if (path === '/api/profile/avatar' && request.method === 'GET') {
        const profile = await env.DB.prepare('SELECT avatar_json FROM user_profiles WHERE username = ?').bind(username).first();
        return timedJson({ avatar: profile ? parseJSON(profile.avatar_json, null) : null });
      }
      if (path === '/api/profile/avatar' && request.method === 'PUT') {
        const data = await body(request, PROFILE_BODY_LIMIT);
        const avatar = data.avatar === null ? null : validAvatar(data.avatar);
        if (data.avatar !== null && !avatar) bad('invalid-avatar', '头像格式无效，请重新选择图片或颜色。');
        if (avatar) await env.DB.prepare('INSERT INTO user_profiles (username, avatar_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(username) DO UPDATE SET avatar_json = excluded.avatar_json, updated_at = excluded.updated_at').bind(username, JSON.stringify(avatar), time).run();
        else await env.DB.prepare('DELETE FROM user_profiles WHERE username = ?').bind(username).run();
        return timedJson({ avatar });
      }
      if (path === '/api/profile/name' && request.method === 'POST') {
        const data = await body(request);
        const wanted = cleanName(data.username);
        if (!wanted) bad('invalid-username', `名字需要 1 到 ${NAME_MAX} 个字。`, 400);
        await serializeRoom(env.DB, async () => {
          const time = now();
          const { username, allowedNames } = await authenticate(request, env, time, { touchPresence });
          if (wanted === username) bad('same-username', '这就是你现在的名字。', 400);
          const { retired } = await nameRegistry(env.DB);
          if (allowedNames.includes(wanted) || retired.has(wanted)) bad('username-taken', '这个名字已经有人用了，换一个吧。', 409);
          const account = await env.DB.prepare('SELECT created_at, last_renamed_at, signup_client_hash FROM user_accounts WHERE username = ?').bind(username).first();
          const lastRenamed = Number(account?.last_renamed_at) || 0;
          if (lastRenamed && time - lastRenamed < NAME_WINDOW) {
            bad('rename-rate-limited', `每个账号 24 小时内只能改一次名字，约 ${hoursUntil(time, lastRenamed)} 小时后再试。`, 429);
          }
          await env.DB.batch([
            env.DB.prepare('INSERT INTO retired_names (username, retired_at) VALUES (?, ?) ON CONFLICT(username) DO UPDATE SET retired_at = excluded.retired_at').bind(username, time),
            env.DB.prepare('DELETE FROM user_accounts WHERE username = ?').bind(username),
            env.DB.prepare('INSERT INTO user_accounts (username, created_at, last_renamed_at, signup_client_hash) VALUES (?, ?, ?, ?)').bind(wanted, account?.created_at ?? time, time, account?.signup_client_hash ?? null),
            env.DB.prepare('UPDATE notice_receipts SET username = ? WHERE username = ?').bind(wanted, username),
            env.DB.prepare('UPDATE sessions SET username = ? WHERE username = ?').bind(wanted, username),
            ...(deviceLogin ? [env.DB.prepare('UPDATE account_devices SET username = ? WHERE username = ?').bind(wanted, username)] : []),
            env.DB.prepare('UPDATE account_passwords SET username = ? WHERE username = ?').bind(wanted, username),
            env.DB.prepare('UPDATE account_password_attempts SET username = ? WHERE username = ?').bind(wanted, username),
            env.DB.prepare('UPDATE user_library SET username = ? WHERE username = ?').bind(wanted, username),
            env.DB.prepare('UPDATE room SET id = ? WHERE id = ?').bind(`solo:${wanted}`, `solo:${username}`),
            env.DB.prepare('UPDATE smart_playlists SET username = ? WHERE username = ?').bind(wanted, username),
            env.DB.prepare('UPDATE user_playlists SET username = ? WHERE username = ?').bind(wanted, username),
            env.DB.prepare('UPDATE user_profiles SET username = ? WHERE username = ?').bind(wanted, username),
            ...renameAccountListening(env.DB, username, wanted),
            ...renameDuo(env.DB, username, wanted),
            ...renameReports(env.DB, username, wanted),
            ...(env.PLAYLIST_IMPORT_JOBS ? [env.DB.prepare('UPDATE playlist_import_jobs SET username = ? WHERE username = ?').bind(wanted, username)] : []),
          ]);
          spaces.renameSolo(env, username, wanted);
        });
        return timedJson({ user: { username: wanted } });
      }
      const withSharing = (room, space, owner = session) => {
        const scopedOffers = offersFor(space);
        checkOwnMembership(space.env, scopedOffers, owner, space);
        const { soloDevice, ...publicRoom } = room;
        const soloOutput = space.kind === 'solo' ? { soloOutput: !soloDevice ? 'idle'
          : ownsSoloOutput(soloDevice, owner.sidHash, device) ? 'local' : 'remote' } : {};
        return roomWithSharing({
          ...publicRoom, ...soloOutput, current: withTrackVip(room.current), queue: room.queue.map(withTrackVip),
          ...(room.roomPlayback ? { roomPlayback: { ...room.roomPlayback, pool: room.roomPlayback.pool.map(withTrackVip) } } : {}),
        }, space.env, scopedOffers, owner.allowedNames, owner, now());
      };
      const searchResult = trackId => searchCatalog.get(session.sidHash, trackId, now());
      const searchedTrack = (trackId, allowRoomCandidate = false) => {
        const track = searchResult(trackId);
        if (track?.catalogOnly && !(allowRoomCandidate && track.kugouRestricted && kugouCandidate(track, { account: true }))) {
          bad('AUDIO_UNAVAILABLE', '授权曲库中没有这首歌，可打开原曲页或查找同版本。', 422);
        }
        // Availability is transient. Keep it out of saved playlists and rooms.
        return catalogSource(track?.platform) ? normalizeTrack(track) : track;
      };
      if (path === '/api/versions' && request.method === 'GET') {
        const quality = parseRequestedQuality(url.searchParams.get('quality') || undefined);
        // Album pages can be longer than the short-lived search index. Keep
        // lookup rows scoped to this page, separate from the personal playback list.
        const versionSeed = id => {
          const found = searchResult(id);
          if (found || !id.startsWith('kugou:')) return found;
          for (const receipt of musicPageReceipts.values()) {
            if (receipt.sidHash !== session.sidHash || receipt.spaceId !== scope.id || receipt.expires <= now()) continue;
            const match = receipt.lookupOnly?.find(t => t.id === id);
            if (match) return match;
          }
        };
        const alternativesOnly = url.searchParams.get('alternatives') === '1';
        const track = await knownTrack(env.DB, username, url.searchParams.get('trackId'), time, versionSeed, scope.id, { forPlayback: true });
        const known = url.searchParams.getAll('candidate').slice(0, 12).map(searchResult);
        const tracks = await listRecordingVersions(env, session, track, quality, request.signal, known, { alternativesOnly });
        await authenticate(request, env, now(), { touchPresence: false });
        await recheckMediaScope();
        if (request.signal.aborted) bad('request-cancelled', '已取消查询。', 499);
        // Admit only sanitized metadata after revalidation. Never upgrade a
        // read-only seed or retain a playback grant in the search directory.
        const admitted = tracks.filter(row => row.id !== track.id && (!catalogSource(row.platform) || row.availability === 'available'))
          .map(row => normalizeTrack(row)).filter(Boolean);
        searchCatalog.add(session.sidHash, admitted, now());
        return timedJson({ tracks });
      }
      if (path === '/api/logout' && request.method === 'POST') {
        await body(request);
        const deviceHeaders = deviceLogin && !await signupClientHash(env, session.username)
          ? await enrollAccountDevice(request, env, session, time) : {};
        stopSharing(offers, session.sidHash);
        invalidateAccount(session.sidHash);
        searchCatalog.clear(session.sidHash);
        clearKugouPage(session.sidHash);
        activeSearches.get(session.sidHash)?.abort();
        openMusicPages.get(session.sidHash)?.abort();
        await env.MUSIC_ACCOUNTS?.clearSession(session);
        await env.DB.prepare('DELETE FROM sessions WHERE sid_hash = ?').bind(session.sidHash).run();
        env.PRESENCE?.forget(session.sidHash);
        spaces.forget(env, session.sidHash);
        const response = timedJson({ ok: true }, 200, { 'set-cookie': cookieValue(request, '', 0, env) });
        if (deviceHeaders['set-cookie']) response.headers.append('set-cookie', deviceHeaders['set-cookie']);
        return response;
      }
      if (path === '/api/kugou/library' && ['GET', 'POST'].includes(request.method)) {
        const reading = request.method === 'GET';
        const input = reading ? { action: 'lists' } : await body(request);
        const { listId, action, trackId } = input;
        if (!reading && !['view', 'import', 'favorites', 'add', 'remove'].includes(action)) bad('invalid-action', '酷狗歌单操作无效。');
        const cookie = kgCookie(env, session);
        const account = parseKugouCookie(cookie);
        if (!account) {
          if (reading) return timedJson({ connected: false, lists: [], choices: [] });
          bad('KUGOU_NOT_CONNECTED', '请先连接酷狗账号。', 403);
        }
        const signal = AbortSignal.any([request.signal, AbortSignal.timeout(55000)]);
        async function recheck() {
          const owner = await authenticate(request, env, now(), { touchPresence: false });
          if (signal.aborted || owner.sidHash !== session.sidHash || owner.username !== username || cookie !== kgCookie(env, owner)) {
            bad('RESOLVE_AUTH_CHANGED', '当前酷狗账号已更改，请重新打开音乐库。', 409);
          }
        }
        const favorites = reading || action === 'add' ? (await library(env.DB, username)).favorites : [];
        const result = await kugouLibrary({ action, listId, trackId, favorites }, { callKugou, account, signal, recheck })
          .catch(error => handleKugouError(env, session, cookie, error));
        await recheck();
        if (action === 'view') {
          const kugouBinding = await tokenHash(cookie);
          await recheckMediaScope();
          await recheck();
          const candidates = result.tracks.map(normalizeTrack).filter(track => kugouCandidate(track, { account: true }));
          const ids = new Set(candidates.map(track => track.id));
          clearKugouPage(session.sidHash);
          const pageId = candidates.length ? saveCatalogReceipt(musicPageReceipts, {
            view: 'kugou-library', sidHash: session.sidHash, spaceId: scope.id, kugouBinding, tracks: candidates,
          }) : null;
          return timedJson({ pageId, partial: result.partial, total: result.total,
            tracks: result.tracks.map(({ id, artist, title }) => ({ id, title, artist, playable: ids.has(id) })) });
        }
        if (['add', 'remove'].includes(action)) clearKugouPage(session.sidHash);
        if (!['import', 'favorites'].includes(action)) return timedJson(result);
        if (!result.tracks.length) bad('empty-playlist', '酷狗歌单中没有可导入的歌曲。', 422);
        const imported = await personalPlaylist(session, account, listId, result);
        if (action === 'favorites') {
          let added = 0, skipped = 0;
          await mutateLibrary(env.DB, username, 'favorites', existing => {
            const ids = new Set(existing.map(t => t.id));
            const fresh = imported.tracks.filter(t => !ids.has(t.id));
            const take = fresh.slice(0, Math.max(0, 500 - existing.length));
            added = take.length;
            skipped = fresh.length - added;
            return [...take.map(track => ({ ...track, likedAt: time })), ...existing];
          });
          return timedJson({ added, skipped, partial: result.partial });
        }
        const playlist = await saveImportedPlaylist(env.DB, username, imported, now(), null);
        return timedJson({ playlist: withPlaylistTrackVip(playlist, true) });
      }
      if (path === '/api/kugou-discovery' && request.method === 'GET') {
        if (!enableKugou) bad('KUGOU_SDK_MISSING', '站点未启用酷狗扩展。', 503);
        const result = await kugouDiscovery({ type: url.searchParams.get('type'), q: url.searchParams.get('q') || '' },
          { signal: request.signal, callKugou });
        await recheckMediaScope();
        return timedJson(result);
      }
      if (path === '/api/music-page' && request.method === 'GET') {
        const view = url.searchParams.get('view');
        const trackId = url.searchParams.get('trackId');
        const id = url.searchParams.get('catalogId');
        const seed = trackId ? await knownTrack(env.DB, username, trackId, time, searchedTrack, scope.id) : null;
        const platform = seed?.platform ?? url.searchParams.get('platform');
        const kgPage = enableKugou && platform === 'kugou' && ['album', 'artist', 'chart'].includes(view);
        if ((!kgPage && (!['album', 'artist', 'radio'].includes(view) || !(SEARCH_PLATFORMS.includes(platform) || (view === 'radio' && platform === 'kugou'))))
          || (view === 'chart' && (!id || seed))
          || (id && !validCatalogId(platform, id)) || (!id && !seed) || (view === 'radio' && (!seed || id))
          || (view !== 'radio' && platform === 'bilibili')) {
          bad('invalid-music-page', '这首歌没有可用的歌手或专辑资料。');
        }
        const key = session.sidHash;
        const previous = openMusicPages.get(key);
        if (!previous && openMusicPages.size >= 8) bad('music-page-busy', '资料请求较多，请稍后重试。', 429);
        previous?.abort();
        const controller = new AbortController();
        openMusicPages.set(key, controller);
        const signal = AbortSignal.any([request.signal, controller.signal, AbortSignal.timeout(8500)]);
        try {
          const read = kgPage ? readKugouPage({ view, id, seed }, { signal, callKugou })
            : platform === 'bilibili' || catalogSource(platform) ? Promise.resolve({}) : Promise.resolve().then(() =>
            readMusicPage({ view, platform, id, seed }, { signal }));
          const similar = view === 'radio' && seed.artist && seed.artist !== '未知艺术家'
            ? discoverTracks(seed.artist.split(' / ')[0]) : Promise.resolve([]);
          const [primary, suggested] = await Promise.all([
            view === 'radio' ? read.catch(() => ({})) : read, similar,
          ]);
          if (signal.aborted) bad('music-page-cancelled', '歌曲资料请求已取消或超时。', 499);
          const ids = new Set(seed && view === 'radio' ? [seed.id] : []);
          const unique = [];
          let page = primary;
          if (view === 'artist') {
            const connected = enableKugou && kgConnected(env, session);
            const prepare = (data, source) => prepareArtist(data, source, row => source === 'kugou'
              ? trackForListener(normalizePlaylistTrack(row), connected) : withTrackVip(normalizeTrack(row)));
            page = prepare(primary, platform);
            // Leave room for scope validation and queue permissions on slow networks.
            const budget = Math.min(4400, 7700 - (now() - receivedAt));
            if (budget > 250) {
              page = await artistCatalog(page, {
                platforms: enableKugou ? ['netease', 'qq', 'kugou'] : ['netease', 'qq'],
                signal: AbortSignal.any([signal, AbortSignal.timeout(Math.floor(budget))]),
                search: (name, provider, signal) => searchTracks(name, { platform: provider, kind: 'artist', limit: 6, signal, callKugou }),
                read: async (provider, id, signal) => {
                  const data = provider === 'kugou' ? await readKugouPage({ view, id }, { signal, callKugou })
                    : await readMusicPage({ view, platform: provider, id }, { signal });
                  return prepare(data, provider);
                },
              });
            }
            if (signal.aborted) bad('music-page-cancelled', '歌曲资料请求已取消或超时。', 499);
            unique.push(...page.tracks.slice(0, MAX_MUSIC_PAGE_TRACKS));
          } else {
            const connected = kgPage && kgConnected(env, session);
            for (const row of [...(page.tracks || []), ...suggested]) {
              const track = kgPage ? trackForListener(normalizePlaylistTrack(row), connected) : normalizeTrack(row);
              if (!track || ids.has(track.id) || (view === 'radio' && (sameRecording(seed, track)
                || unique.some(item => sameRecording(item, track))))) continue;
              ids.add(track.id);
              unique.push(withTrackVip(track));
              if (unique.length >= (view === 'radio' ? 30 : MAX_MUSIC_PAGE_TRACKS)) break;
            }
          }
          let fromLibrary = false;
          if (view === 'radio' && unique.length < 8) {
            const personal = await library(env.DB, username);
            for (const row of [...personal.favorites, ...personal.history, ...STARTER_TRACKS]) {
              const track = normalizeTrack(row);
              if (!track || ids.has(track.id) || sameRecording(seed, track) || unique.some(item => sameRecording(item, track))) continue;
              ids.add(track.id);
              unique.push(withTrackVip(track));
              fromLibrary = true;
              if (unique.length >= 8) break;
            }
          }
          await recheckMediaScope();
          const pageId = saveCatalogReceipt(musicPageReceipts, { view, sidHash: key, spaceId: scope.id, seedId: seed?.id,
            ...(view === 'album' && { title: page.title || seed?.album, truncated: Boolean(page.truncated || page.tracks?.length !== unique.length) }),
            tracks: unique.filter(t => !t.catalogOnly), ...((kgPage || view === 'artist') && { lookupOnly: unique.filter(t => t.catalogOnly) }) });
          searchCatalog.add(key, unique.slice(0, SEARCH_TRACKS), now());
          const albums = view === 'artist' ? page.albums : (page.albums || [])
            .filter(album => validCatalogId(platform, album?.id) && album.title).slice(0, 16);
          return timedJson({ pageId, view, platform, ...(page.platforms && { platforms: page.platforms }), tracks: unique, albums, truncated: Boolean(page.truncated),
            cover: page.cover || seed?.cover || '', fromLibrary,
            title: view === 'radio' ? (seed.title + ' · 单曲电台') : page.title || (view === 'album' ? seed?.album : seed?.artist) || '音乐资料' });
        } finally {
          if (openMusicPages.get(key) === controller) openMusicPages.delete(key);
        }
      }
      if (path === '/api/room-suggestions' && request.method === 'GET') {
        if (scope.kind !== 'room') bad('room-required', '请先加入一起听房间。', 409);
        const { state } = await roomRow(env.DB, time, { id: scope.id });
        if (!roomNeedsSuggestions(state)) return timedJson({ tracks: [] });
        const sources = await roomSuggestionSources(state, discoverTracks, normalizeTrack);
        await authenticate(request, env, now(), { touchPresence: false });
        await recheckMediaScope();
        if (request.signal.aborted) bad('request-cancelled', '点歌建议请求已取消。', 499);
        const latest = await roomRow(env.DB, now(), { id: scope.id });
        const tracks = chooseRoomSuggestions(latest.state, sources).map(withTrackVip);
        if (!tracks.length) return timedJson({ tracks: [] });
        const suggestionId = saveCatalogReceipt(roomSuggestionReceipts, { sidHash: session.sidHash, spaceId: scope.id, tracks });
        return timedJson({ suggestionId, tracks });
      }
      if (path === '/api/room-recaps' && request.method === 'GET') {
        if (scope.kind !== 'room') bad('fixed-room-required', '共听回顾只在固定房间提供。', 409);
        const { state } = await roomRow(env.DB, time, { id: scope.id });
        if (!fixedRecapRoom(state)) bad('fixed-room-required', '共听回顾只在固定房间提供。', 409);
        const recap = await readRoomRecaps(env.DB, scope.id, url.searchParams.get('before'), bad);
        await recheckMediaScope();
        return timedJson(recap);
      }
      if (path === '/api/room-playlists' && request.method === 'GET') {
        if (scope.kind !== 'room') bad('room-required', '请先加入一起听房间。', 409);
        const { state } = await roomRow(env.DB, time, { id: scope.id });
        const playlist = roomPlaylist(state, url.searchParams.get('id'), bad);
        return timedJson({ playlist: { ...playlist, tracks: playlist.tracks.map(withTrackVip) } });
      }
      if (path === '/api/search' && request.method === 'GET') {
        for (const key of ['q', 'platform', 'limit', 'kind']) if (url.searchParams.getAll(key).length > 1) bad('INVALID_SEARCH_QUERY', '搜索参数重复，请重新搜索。');
        const query = (url.searchParams.get('q') || '').trim();
        const platform = url.searchParams.get('platform') || 'all';
        if (platform !== 'all' && !searchPlatforms.includes(platform)) bad('INVALID_SEARCH_PLATFORM', '请选择有效的搜索平台。');
        const kind = url.searchParams.get('kind') ?? 'song';
        const catalog = kind !== 'song';
        const metadataSources = ['netease', 'qq', ...(enableKugou ? ['kugou'] : [])];
        if (catalog && (!['artist', 'album'].includes(kind) || (platform !== 'all' && !metadataSources.includes(platform)))) {
          bad('INVALID_SEARCH_KIND', '请选择有效的音乐分类和平台。');
        }
        const kgLink = !catalog && enableKugou && ['all', 'kugou'].includes(platform) && kugouLinkHash(query);
        if (!query || (!kgLink && [...query].length > 80) || /[\u0000-\u001f\u007f-\u009f]/u.test(query)) bad('INVALID_SEARCH_QUERY', '请输入1到80个字的歌名、歌手或专辑。');
        const allowed = kgLink ? ['kugou'] : platform === 'all' ? (catalog ? metadataSources : searchPlatforms) : [platform];
        const rawLimit = url.searchParams.get('limit');
        const limit = rawLimit === null ? 20 : /^\d{1,2}$/.test(rawLimit) ? Number(rawLimit) : 0;
        if (limit < 1 || limit > 30) bad('INVALID_SEARCH_LIMIT', '每次搜索最多返回30首歌曲。');
        if (request.signal.aborted) bad('SEARCH_CANCELLED', '搜索已取消。', 499);
        // Only the latest search for this session may admit results. An older
        // transport ignoring abort still occupies its global slot until settled.
        activeSearches.get(session.sidHash)?.abort();
        if (searchCount >= 4) bad('SEARCH_BUSY', '正在搜索歌曲，请稍后再试。', 429);
        const controller = new AbortController();
        const abort = () => controller.abort();
        request.signal.addEventListener('abort', abort, { once: true });
        activeSearches.set(session.sidHash, controller); searchCount++;
        try {
          const options = { limit, signal: controller.signal };
          const result = await searchTracks(query, { ...options, platform, ...(enableKugou && { kugouDiscovery: true }),
            ...(catalog ? { kind, callKugou } : platform === 'all' && !kgLink && { includeCatalogs: true, includeVideos: true }) });
          if (controller.signal.aborted || activeSearches.get(session.sidHash) !== controller) bad('SEARCH_CANCELLED', '搜索已取消。', 499);
          if (!await authenticate(request, env, now(), { required: false, touchPresence })) { searchCatalog.clear(session.sidHash); bad('unauthorized', '请先输入名字登录。', 401); }
          if (controller.signal.aborted || activeSearches.get(session.sidHash) !== controller) bad('SEARCH_CANCELLED', '搜索已取消。', 499);
          if (!result || !Array.isArray(catalog ? result.items : result.tracks) || !Array.isArray(result.platforms)) bad('INVALID_SEARCH_RESPONSE', '平台暂时没有返回有效搜索结果，请重试。', 502);
          const platforms = result.platforms.filter(item => item && allowed.includes(item.platform)).map(item => ({ platform: item.platform, state: item.state === 'ok' ? 'ok' : 'error', total: Number.isSafeInteger(item.total) && item.total >= 0 ? item.total : null, ...(item.state === 'ok' ? {} : { message: `${searchPlatformNames[item.platform]}暂时搜索失败，可重试或切换平台。` }) }));
          if (catalog) {
            const items = result.items.filter(item => item && allowed.includes(item.platform)
              && typeof item.title === 'string' && item.title.trim() && validCatalogId(item.platform, item.id))
              .slice(0, limit).map(({ platform, id, title, subtitle, cover }) => ({
                platform, id, title: title.trim().slice(0, 250),
                subtitle: typeof subtitle === 'string' ? subtitle.slice(0, 250) : '',
                cover: typeof cover === 'string' ? cover.slice(0, 2048) : '',
              }));
            const rows = kind === 'artist' && platform === 'all' ? groupArtistHits(items) : items;
            return timedJson({ query, platform, kind, items: rows, platforms });
          }
          const tracks = [...new Map(result.tracks.map(normalizeTrack).filter(track => track && allowed.includes(track.platform)).map(track => [track.id, track])).values()].slice(0, limit * (platform === 'all' ? 2 : 1));
          const catalogs = tracks.filter(t => catalogSource(t.platform));
          if (catalogs.length) {
            const account = kgConnected(env, session);
            await Promise.all(catalogs.map(async track => {
              const library = env.CATALOG_LIBRARY;
              const source = library?.source ? await library.source(track) : await library?.has(track) && 'local';
              track.catalogOnly = !source && !kugouCandidate(track, { account });
              if (track.platform === 'kugou' && source === 'kugou-cloud') track.catalogOrigin = source;
              if (!source && kugouCandidate(track, { account })) track.catalogOrigin = 'kugou';
            }));
            await authenticate(request, env, now(), { touchPresence: false });
            if (controller.signal.aborted || activeSearches.get(session.sidHash) !== controller) bad('SEARCH_CANCELLED', '搜索已取消。', 499);
          }
          searchCatalog.add(session.sidHash, tracks, now());
          for (const track of tracks) rememberTrackVip(track.id, track.vip);
          return timedJson({ query, platform, tracks: tracks.map(withTrackVip), platforms, searchExpiresAt: now() + SEARCH_TTL });
        } catch (error) {
          if (controller.signal.aborted || error?.name === 'AbortError') bad('SEARCH_CANCELLED', '搜索已取消。', 499);
          throw error;
        } finally {
          request.signal.removeEventListener('abort', abort);
          if (activeSearches.get(session.sidHash) === controller) activeSearches.delete(session.sidHash);
          searchCount--;
        }
      }
      if (path === '/api/music-accounts' && request.method === 'GET') {
        await env.MUSIC_ACCOUNTS?.refreshKugou?.(session, { signal: request.signal });
        const service = env.MUSIC_ACCOUNTS;
        if (!service) return timedJson({
          accounts: { netease: { connected: false }, qq: { connected: false } }, support: { netease: false, qq: false },
        });
        const status = await service.status(session, { origin: url.origin });
        if (url.searchParams.get('membership') === '1') {
          const bindings = new Map();
          await Promise.all(membershipPlatforms(env).map(async platform => {
            const account = status.accounts?.[platform];
            if (!account?.connected) return;
            const cookie = service.cookie(session, platform);
            if (!cookie) return;
            bindings.set(platform, cookie);
            const fingerprint = await tokenHash(cookie);
            const member = await accountMembership(session, platform, cookie, fingerprint);
            if (typeof member === 'boolean') account.member = member;
            const offer = offers?.get(session.sidHash)?.get(platform);
            if (offer?.fingerprint === fingerprint && offer.member !== member && typeof member === 'boolean' && !offer.pending) {
              stopSharing(offers, session.sidHash, platform);
            }
          }));
          await authenticate(request, env, now(), { touchPresence: false });
          for (const [platform, cookie] of bindings) {
            if (service.cookie(session, platform) !== cookie) bad('RESOLVE_AUTH_CHANGED', '音乐账号已更改，请重新查询会员状态。', 409);
          }
        }
        return timedJson(status);
      }
      if (/^\/api\/music-accounts\/netease\/browser-bridge\/(start|complete)$/.test(path) && request.method === 'POST') {
        const data = await body(request);
        const accounts = env.MUSIC_ACCOUNTS;
        if (!accounts) bad('music-login-unavailable', '此运行环境尚未启用平台登录。', 503);
        if (path.endsWith('/start')) return timedJson(await accounts.browserStart(session, { origin: url.origin }));
        const result = await accounts.browserComplete(session, data, { origin: url.origin, signal: request.signal, validateOwner: async () => {
          const latest = await authenticate(request, env, now(), { required: false, touchPresence });
          return latest?.sidHash === session.sidHash;
        } });
        if (result.state === 'authorized') {
          stopSharing(offers, session.sidHash, 'netease');
          invalidateAccount(session.sidHash, 'netease');
        }
        return timedJson(result);
      }
      if (path.startsWith('/api/music-accounts/')) {
        const match = path.match(/^\/api\/music-accounts\/(netease|qq|bilibili|kugou)(?:\/(login|poll|cancel))?$/);
        if (!match) bad('invalid-music-account', '音乐账号请求无效。', 400);
        const [, platform, action] = match;
        const data = await body(request);
        const accounts = env.MUSIC_ACCOUNTS;
        if (!accounts) bad('music-login-unavailable', '此运行环境尚未启用平台登录。', 503);
        const loginContext = platform === 'netease' && ['login', 'poll'].includes(action) && (data.ydDeviceToken !== undefined || data.secureCaptcha !== undefined) ? { ydDeviceToken: data.ydDeviceToken, userAgent: request.headers.get('user-agent'), ...(data.secureCaptcha !== undefined ? { secureCaptcha: data.secureCaptcha } : {}) } : undefined;
        const options = { origin: url.origin, signal: request.signal, ...(loginContext ? { loginContext } : {}) };
        if (request.method === 'POST' && action === 'login') {
          if (Object.hasOwn(data, 'kugouLite')) {
            if (platform !== 'kugou' || typeof data.kugouLite !== 'boolean') bad('invalid-music-login-method', '扫码方式无效。', 400);
            options.kugouLite = data.kugouLite;
          }
          if (Object.hasOwn(data, 'webQR')) {
            if (platform !== 'netease' || typeof data.webQR !== 'boolean') bad('invalid-music-login-method', '扫码方式无效。', 400);
            options.webQR = data.webQR;
          }
          invalidateAccount(session.sidHash, platform);
          const userAgent = platform === 'netease' ? request.headers.get('user-agent') : null;
          return timedJson(await accounts.start(session, platform, { ...options, ...(userAgent ? { userAgent } : {}) }));
        }
        if (request.method === 'POST' && ['poll', 'cancel'].includes(action)) {
          if (typeof data.flowId !== 'string' || !/^[a-f0-9-]{36}$/.test(data.flowId)) bad('invalid-music-login-flow', '登录二维码已失效，请重新连接。', 400);
          const result = await accounts[action](session, platform, data.flowId, options);
          if (action === 'poll' && result.state === 'authorized') {
            if (platform === 'kugou') clearKugouPage(session.sidHash);
            stopSharing(offers, session.sidHash, platform);
            invalidateAccount(session.sidHash, platform);
          }
          return timedJson(result);
        }
        if (request.method === 'DELETE' && !action) {
          if (platform === 'kugou') clearKugouPage(session.sidHash);
          stopSharing(offers, session.sidHash, platform);
          invalidateAccount(session.sidHash, platform);
          return timedJson(await accounts.disconnect(session, platform));
        }
        bad('method-not-allowed', '不支持这个音乐账号操作。', 405);
      }
      if (path === '/api/bootstrap' && request.method === 'GET') {
        const snapshot = await roomSnapshot(env, snapshotScope);
        const { room, space, owner } = snapshot;
        const [playlists, own, profile, passwordHash] = await Promise.all([
          listPlaylists(env.DB, owner.username),
          library(env.DB, owner.username),
          env.DB.prepare('SELECT avatar_json FROM user_profiles WHERE username = ?').bind(owner.username).first(),
          passwordAuth ? readAccountPassword(env.DB, owner.username) : null,
        ]);
        const kugouConnected = kgConnected(env, owner);
        const headers = deviceLogin && !await signupClientHash(env, owner.username) ? await enrollAccountDevice(request, env, owner, now()) : {};
        return timedJson({
          ...playbackScopeReceipt(space),
          recordingSources: true,
          ...(roomEvents ? {} : { roomEvents: false }),
          ...(enableKugou && { kugouDiscovery: true }),
          user: {
            username: owner.username, avatar: profile ? parseJSON(profile.avatar_json, null) : null,
            ...(passwordAuth && !passwordHash ? { passwordSetupRequired: true } : {}),
          },
          room: await withSharing(room, space, owner), playlists: playlists.map(p => withPlaylistTrackVip(p, kugouConnected)),
          favorites: own.favorites.map(t => trackForListener(t, kugouConnected)), history: own.history.map(t => trackForListener(t, kugouConnected)), serverTime: time,
        }, 200, headers);
      }
      if (path === '/api/room' && request.method === 'GET') {
        const network = request.headers.get(ROOM_NETWORK_HEADER);
        const { room, space, owner } = await roomSnapshot(env, async time => {
          const current = await snapshotScope(time);
          if (current.space.kind === 'room' && scopedRequest && !request.signal.aborted
            && request.headers.get('sec-fetch-site') !== 'cross-site' && (network === 'weak' || network === 'normal')) {
            current.space.env.PRESENCE.reportNetwork(current.owner.sidHash, network, receivedAt);
          }
          return current;
        });
        return timedJson({ ...playbackScopeReceipt(space), user: { username: owner.username }, room: await withSharing(room, space, owner), serverTime: time });
      }
      if (path === '/api/room' && request.method === 'POST') {
        const data = await body(request);
        let verifiedReplacement, replacementCookie, verifiedVideo, verifiedKugou, kugouSpace;
        let roomRequest = false;
        const kgAuth = (data.action === 'play-list' || data.action === 'play-catalog' || data.action === 'room-playlist-start'
          || data.recapSequence !== undefined || String(data.trackId).startsWith('kugou:')) ? kgCookie(env, session) : undefined;
        const kugouConnected = Boolean(parseKugouCookie(kgAuth));
        // Search can report the length of an entire Bilibili collection. Resolve
        // only new search selections to the actual part before taking the room
        // writer. Saved tracks already carry the part metadata.
        const lookupSelection = space => knownTrack(env.DB, username, data.trackId, time, async id => {
          const candidate = searchedTrack(id, space.kind === 'room');
          if (candidate?.platform !== 'bilibili') return candidate;
          const cookie = versionCookie(env, session, 'bilibili');
          const source = await loadBilibiliTrack(candidate.sourceId, { signal: request.signal, cookie });
          const track = normalizeTrack(source);
          if (track?.id !== id || !Number.isFinite(source.duration) || source.duration <= 0 || source.duration > 86400) {
            bad('invalid-provider-response', 'B 站返回的视频分 P 信息无效。', 502);
          }
          verifiedVideo = { track, cookie, spaceId: space.id };
          return track;
        }, space.id);
        // Read the provider before entering the shared writer. Only server-owned
        // metadata crosses into the room, never the link or private playlist ID.
        let roomImport;
        if (data.action === 'room-playlist-edit' && data.operation === 'import') {
          const room = await resolveSpace(time, session, { touchPresence: false, passivePresence: true });
          if (room.kind !== 'room') bad('room-required', '请先加入一起听房间。', 409);
          let source;
          if (data.source === 'link') {
            if (typeof data.url !== 'string' || !data.url.trim() || data.url.length > 3000) bad('invalid-playlist', '请粘贴公开歌单链接。');
            source = await readPlaylist(data.url.trim(), { signal: request.signal });
          } else if (data.source === 'favorites') {
            source = { name: '我喜欢的音乐', tracks: (await library(env.DB, username)).favorites };
          } else if (data.source === 'saved' && typeof data.sourceId === 'string' && data.sourceId && data.sourceId.length <= 100) {
            const row = await env.DB.prepare('SELECT id, platform, data_json, updated_at, refresh_on_open FROM user_playlists WHERE id = ? AND username = ?')
              .bind(data.sourceId, username).first();
            if (!row) bad('playlist-not-found', '找不到这个歌单。', 404);
            source = savedPlaylist(row);
          } else bad('invalid-playlist-source', '请选择自己的歌单或粘贴公开歌单链接。');
          let shared;
          const prepared = await prepareRoomPlaylist(source, {
            normalize: normalizeTrack, bad,
            available: async track => {
              if (!hasRoomDuration(track)) return false;
              if (!catalogSource(track.platform) || await env.CATALOG_LIBRARY?.has(track)) return true;
              if (!kugouCandidate(track, { account: true })) return false;
              if (!track.kugouRestricted || kgConnected(env, session)) return true;
              shared ??= await canRequestKugou(env, room, session);
              return shared;
            },
          });
          roomImport = { ...prepared, spaceId: room.id };
        }
        if (data.action === 'replace-source') {
          const space = await resolveSpace(time, session, { touchPresence: false, passivePresence: true });
          if (space.kind !== 'solo') bad('invalid-song-version', '一起听的歌曲来源由房间共同选择。', 409);
          const { state } = await roomRow(env.DB, time, { id: space.id });
          assertSoloOutput(state, session.sidHash, device);
          assertPlaybackIntent(data, state);
          verifiedReplacement = await lookupSelection(space);
          if (!sameRecording(state.current, verifiedReplacement) || state.current.id === verifiedReplacement.id) {
            bad('invalid-song-version', '这首歌与正在播放的版本不匹配。', 409);
          }
          replacementCookie = versionCookie(env, session, verifiedReplacement.platform);
          const source = await versionAudio(env, session, verifiedReplacement, parseRequestedQuality(data.quality), request.signal, replacementCookie);
          if (!completeSource(source, now())) bad('song-version-unavailable', '这个来源暂时没有完整音源。', 422);
          if (source.source === 'kugou') { verifiedKugou = verifiedReplacement; kugouSpace = space.id; }
        } else if (typeof data.trackId === 'string' && data.trackId.startsWith('bilibili:') && searchResult(data.trackId)) {
          const space = await resolveSpace(time, session, { touchPresence: false, passivePresence: true });
          if (needsTrackLookup(data, space.kind)) await lookupSelection(space);
        }
        // Check the chosen recording before locking the room. Search grants are
        // hints only. No upstream fan-out on search or URLs in saved playlists.
        const selectingKugou = typeof data.trackId === 'string' && data.trackId.startsWith('kugou:');
        if (data.action !== 'replace-source' && (selectingKugou || data.action === 'room-playlist-start' || data.action === 'play-catalog'
          || (data.action === 'play-list' && data.trackId === undefined)
          || (data.action === 'enqueue' && data.recapSequence !== undefined))) {
          const space = await resolveSpace(time, session, { touchPresence: false, passivePresence: true });
          let chosen;
          if (data.pageId && (data.action === 'play-catalog' || needsTrackLookup(data, space.kind))) {
            const receipt = await playbackPage(env, session, space.id, data.pageId);
            if (!receipt && selectingKugou) bad('music-page-expired', '歌曲列表已更新，请重新打开页面。', 409);
            chosen = data.trackId === undefined ? receipt?.tracks[0] : receipt?.tracks.find(track => track.id === data.trackId);
            if (!chosen && space.kind === 'room' && data.action === 'enqueue') {
              const row = receipt?.lookupOnly?.find(track => track.id === data.trackId);
              if (row?.kugouRestricted) chosen = normalizeTrack(row);
            }
          } else if (data.action === 'play-list' && space.kind === 'solo') {
            const selection = await soloPlaylistTracks(env.DB, username, data, kugouConnected, time);
            chosen = selection.tracks[selection.offset ?? 0];
          } else if (data.action === 'room-playlist-start' && space.kind === 'room') {
            const { state } = await roomRow(env.DB, time, { id: space.id });
            const list = roomPlaylist(state, data.playlistId, bad);
            verifyPlaylistVersion(list, data.playlistVersion, bad);
            chosen = list.tracks[0];
          } else if (data.action === 'enqueue' && data.recapSequence !== undefined) {
            chosen = await recapTrack(env.DB, space, data, bad);
          } else if (needsTrackLookup(data, space.kind)) chosen = await lookupSelection(space);
          if (kugouCandidate(chosen, { account: true }) && !await env.CATALOG_LIBRARY?.has(chosen)) {
            // Queue metadata only. A room offer cannot grant access to a future
            // track. Resolve it per listener when it becomes current.
            const roomSelection = data.action === 'enqueue' || data.action === 'room-playlist-start'
              || (data.action === 'room-playlist-edit' && data.operation === 'append');
            roomRequest = roomSelection && chosen.kugouRestricted === true && await canRequestKugou(env, space, session);
            if (!roomRequest) await kugouAudio(env, session, chosen, 'standard', request.signal);
            verifiedKugou = chosen;
            kugouSpace = space.id;
          }
        }
        const soloDecoderEnd = data.action === 'ended' && data.decoderEnd === true && device && url.searchParams.get('space') === 'solo';
        if (soloDecoderEnd) {
          const space = await resolveSpace(time, session, { touchPresence: false, passivePresence: true });
          await waitForSoloEnd(env.DB, space.id, data.currentId, data, session.sidHash, device, now);
        }
        // One writer per process avoids a burst of listeners exhausting CAS
        // retries. CAS still protects against an external writer. Recheck the
        // session and presence when this operation actually reaches the queue.
        const result = await serializeRoom(env.DB, async () => {
          const currentTime = now();
          if (soloDecoderEnd && request.signal.aborted) bad('request-cancelled', '请求已取消。', 499);
          const currentSession = await authenticate(request, env, currentTime, { touchPresence });
          const space = await resolveSpace(currentTime, currentSession);
          if (roomImport && (request.signal.aborted || space.id !== roomImport.spaceId ||
              currentSession.sidHash !== session.sidHash || currentSession.username !== username)) {
            bad('room-import-stale', '房间或账号已切换，请重新导入。', 409);
          }
          if (verifiedKugou && (request.signal.aborted || currentSession.sidHash !== session.sidHash ||
              currentSession.username !== username || space.id !== kugouSpace || kgAuth !== kgCookie(env, currentSession))) {
            bad('song-version-stale', '播放位置或登录状态已变更，请重新选择。', 409);
          }
          if (roomRequest && !(await canRequestKugou(env, space, currentSession))) {
            bad('AUDIO_UNAVAILABLE', '房间的酷狗会员增益已失效，请重新点歌。', 422);
          }
          if (verifiedVideo) {
            if (request.signal.aborted) bad('request-cancelled', '请求已取消。', 499);
            if (space.id !== verifiedVideo.spaceId || currentSession.sidHash !== session.sidHash
              || currentSession.username !== username || versionCookie(env, currentSession, 'bilibili') !== verifiedVideo.cookie
              || !searchResult(verifiedVideo.track.id)) bad('unknown-track', 'B 站搜索结果已过期，请重新搜索。', 403);
          }
          if (verifiedReplacement && (request.signal.aborted || currentSession.sidHash !== session.sidHash ||
            versionCookie(env, currentSession, verifiedReplacement.platform) !== replacementCookie)) {
            bad('song-version-stale', '登录或音乐授权已变更，请重新查询音源。', 409);
          }
          const online = await onlineRoom(space.env, currentSession.allowedNames, currentTime, space);
          let result;
          if (['room-reaction', 'room-replay'].includes(data.action)) {
            if (space.kind !== 'room' || data.roomId !== space.id || !online.sessions.has(currentSession.sidHash)) {
              bad('room-required', '请先加入当前房间。', 403);
            }
            const row = await roomRow(env.DB, currentTime, { id: space.id });
            const state = row.state;
            if (!state.current || state.queueFinished || data.currentId !== state.current.id ||
                data.playbackVersion !== state.playbackVersion || elapsed(state, currentTime) >= state.current.duration) {
              bad('stale-playback', '这次播放已结束或进度已更新。', 409);
            }
            const room = snapshot(row, online, currentTime, transitionStatus(space, state, online, readinessByRoom), space.id);
            const replayed = react(space, room, online, currentSession.username, data, currentTime, bad);
            if (replayed) {
              // The proposal is separate from the skip ballot. Commit only this generation.
              const votes = state.votes;
              restartTrack(state, currentTime, true);
              state.votes = votes;
              if (!await saveCAS(env.DB, row, space.id, currentTime)) bad('room-busy', '房间已更新，请重试。', 409);
              row.revision++;
            }
            result = { room: replayed
              ? snapshot(row, online, currentTime, transitionStatus(space, state, online, readinessByRoom), space.id)
              : room, replayed, skipped: false };
          } else if (data.action === 'ready') {
            if (space.kind === 'solo') {
              const { state } = await roomRow(env.DB, currentTime, { id: space.id });
              assertSoloOutput(state, currentSession.sidHash, device);
            }
            const report = { currentId: data.currentId, playbackVersion: data.playbackVersion, sidHash: currentSession.sidHash,
              fastSolo: space.kind === 'solo' && data.fastSolo === true, device,
              ...(space.kind === 'room' && Object.hasOwn(data, 'tailMs') ? { tailMs: data.tailMs } : {}) };
            const room = await readRoom(env.DB, online, now, readinessByRoom, report, { ...space, random });
            result = { room, skipped: false };
          } else {
            let catalogSelection, suggestedTrack;
            if (Object.hasOwn(data, 'suggestionId')) {
              const suggestions = catalogReceipt(roomSuggestionReceipts, data.suggestionId, currentSession.sidHash, space.id);
              const selected = suggestions?.tracks.find(track => track.id === data.trackId);
              if (selected) {
                const { reason, ...track } = selected;
                suggestedTrack = track;
              }
              if (space.kind !== 'room' || data.action !== 'enqueue' || !suggestedTrack) {
                bad('room-suggestions-stale', '点歌建议已更新，请重新选择。', 409);
              }
            }
            const receipt = data.pageId ? await playbackPage(env, currentSession, space.id, data.pageId) : null;
            if (data.pageId && selectingKugou && !receipt) bad('music-page-expired', '歌曲列表已更新，请重新打开页面。', 409);
            // The verified private page owns this selection. A saved playlist
            // may contain the same hash with missing or outdated metadata.
            let libraryTrack;
            if (Object.hasOwn(data, 'duoId')) {
              if (typeof data.duoId !== 'string' || data.pageId || suggestedTrack || data.recapSequence !== undefined
                  || data.action !== (space.kind === 'solo' ? 'select' : 'enqueue')) bad('invalid-duo-track', '请选择双人空间中的歌曲。');
              libraryTrack = await duoSelection(env.DB, currentSession.username, data, bad);
            }
            if (receipt?.kugouBinding && data.action === 'enqueue') {
              libraryTrack = receipt.tracks.find(track => track.id === data.trackId);
              if (!libraryTrack || !needsTrackLookup(data, space.kind)) bad('invalid-track', '该歌曲已不在此列表中。');
            }
            if (['play-catalog', 'radio-continue'].includes(data.action)) {
              if (!receipt?.tracks.length || (data.action === 'radio-continue' && receipt.view !== 'radio')) {
                bad('music-page-expired', '歌曲列表已更新，请重新打开页面。', 409);
              }
              const offset = data.trackId === undefined ? undefined : receipt.tracks.findIndex(track => track.id === data.trackId);
              if (offset === -1) bad('invalid-track', '该歌曲已不在此列表中。');
              catalogSelection = { view: receipt.view, seedId: receipt.seedId, tracks: receipt.tracks, offset };
            }
            const selectedTrack = id => {
              const fromPage = receipt?.tracks.find(track => track.id === id);
              if (fromPage) return fromPage;
              if (roomRequest && verifiedKugou.id === id && receipt?.lookupOnly?.some(track => track.id === id)) {
                return verifiedKugou;
              }
              const candidate = searchedTrack(id, roomRequest);
              return candidate?.platform === 'bilibili' ? verifiedVideo?.track : candidate;
            };
            let gaplessGrant;
            if (soloDecoderEnd && typeof data.gaplessNext === 'string') {
              gaplessGrant = data.gaplessTicket
                ? onlineHandoff(data, currentSession, space, device, env)
                : Array.from(mediaHandles.values()).find(item => item.library && item.trackId === data.gaplessNext
                  && item.sidHash === currentSession.sidHash && item.space.id === space.id && item.expiresAt > currentTime + 3000);
            }
            result = await mutateRoom(env.DB, currentSession.username, online, data, currentTime, selectedTrack, readinessByRoom, withTrackVip, {
              space, random, sidHash: currentSession.sidHash, device, verifiedReplacement, verifiedKugou, kugouConnected, catalogSelection, suggestedTrack, libraryTrack, roomImport, gaplessGrant,
              recordXenoVotes: space.kind !== 'solo' && xenoBridgeConfigured(env) && space.id === xenoBridgeRoomId(env),
            });
          }
          attachReactions(result.room, space, online, currentTime);
          try { onPlaybackChange?.({ kind: space.kind, id: space.kind === 'solo' ? `solo:${currentSession.username}` : space.id, username: currentSession.username }); }
          catch { /* Refresh failures do not undo a committed room operation. */ }
          return { ...result, ...playbackScopeReceipt(space), room: await withSharing(result.room, space, currentSession), serverTime: currentTime };
        });
        return timedJson(result);
      }
      if (path === '/api/playlists' && request.method === 'GET') return timedJson({ playlists: (await listPlaylists(env.DB, username)).map(p => withPlaylistTrackVip(p, kgConnected(env, session))) });
      if (path === '/api/playlists' && request.method === 'POST') {
        const active = spaces.activeSpace(env, session.sidHash);
        const soloId = active === sessionSoloId(session.sidHash) ? active : `solo:${username}`;
        const result = await createCustomPlaylist(env.DB, session, await body(request), now(), soloId);
        return timedJson({ playlist: withPlaylistTrackVip(result.playlist, kgConnected(env, session)) }, result.created ? 201 : 200);
      }
      if (path === '/api/playlists/import' && request.method === 'GET') {
        const jobs = env.PLAYLIST_IMPORT_JOBS ? await playlistImports.list(env.DB, username) : [];
        return timedJson({ jobs });
      }
      if (path === '/api/playlists/import' && request.method === 'POST') {
        const data = await body(request);
        if (typeof data.url !== 'string' || data.url.length > 3000 || !data.url.trim()) bad('invalid-playlist', '请粘贴网易云、QQ 音乐或酷狗歌单链接。');
        if (data.refreshOnOpen !== undefined && typeof data.refreshOnOpen !== 'boolean') bad('invalid-playlist-refresh', '请选择是否在打开歌单时更新。');
        const refreshOnOpen = data.refreshOnOpen ?? null;
        if (data.background === true && env.PLAYLIST_IMPORT_JOBS) {
          const input = normalizePlaylistImportInput(data.url);
          const job = await playlistImports.enqueue(env.DB, username, input, refreshOnOpen);
          if (!job) bad('playlist-import-busy', '导入队列暂时无法接收任务，请稍后再试。', 409);
          return timedJson({ job }, 202);
        }
        const imported = await readPlaylist(data.url, { signal: request.signal });
        const playlist = await saveImportedPlaylist(env.DB, username, imported, now(), refreshOnOpen);
        return timedJson({ playlist });
      }
      const playlistRefreshPath = /^\/api\/playlists\/([^/]+)\/refresh$/.exec(path);
      if (playlistRefreshPath && request.method === 'POST') {
        await body(request);
        const result = await refreshImportedPlaylist(env, session, decodeURIComponent(playlistRefreshPath[1]), request.signal);
        return timedJson({ ...result, playlist: withPlaylistTrackVip(result.playlist, kgConnected(env, session)) });
      }
      const playlistTracksPath = /^\/api\/playlists\/([^/]+)\/tracks$/.exec(path);
      const playlistRepairPath = /^\/api\/playlists\/([^/]+)\/repair$/.exec(path);
      if (playlistRepairPath && request.method === 'POST') {
        const result = await repairPlaylist(env, session, decodeURIComponent(playlistRepairPath[1]), await body(request, 200_000), request.signal);
        if (result.playlist) result.playlist = withPlaylistTrackVip(result.playlist, kgConnected(env, session));
        return timedJson(result);
      }
      const playlistOrganizePath = /^\/api\/playlists\/([^/]+)\/organize$/.exec(path);
      if (playlistOrganizePath && request.method === 'POST') {
        const result = await organizeCustomPlaylist(env.DB, session, decodeURIComponent(playlistOrganizePath[1]), await body(request), now);
        return timedJson({ ...result, playlist: withPlaylistTrackVip(result.playlist, kgConnected(env, session)),
          ...(result.targetPlaylist ? { targetPlaylist: withPlaylistTrackVip(result.targetPlaylist, kgConnected(env, session)) } : {}) });
      }
      if (playlistTracksPath && ['POST', 'DELETE'].includes(request.method)) {
        const { trackId } = await body(request);
        const id = decodeURIComponent(playlistTracksPath[1]);
        const readTrack = async id => {
          const source = await knownTrack(env.DB, username, id, time, async trackId => {
            const candidate = searchedTrack(trackId);
            if (candidate?.platform !== 'bilibili') return candidate;
            const cookie = await env.MUSIC_ACCOUNTS?.cookie(session, 'bilibili');
            return loadBilibiliTrack(candidate.sourceId, { signal: request.signal, cookie });
          }, scope.id);
          const track = normalizeTrack(source);
          if (track?.id !== id || (track.platform === 'bilibili' && !track.duration)) {
            bad('invalid-provider-response', '没有收到有效的歌曲信息，请重新搜索。', 502);
          }
          rememberTrackVip(track.id, track.vip);
          return withTrackVip(track);
        };
        const playlist = await editCustomPlaylist(env.DB, session, id, trackId, { remove: request.method === 'DELETE', readTrack, now });
        return timedJson({ playlist: withPlaylistTrackVip(playlist, kgConnected(env, session)) });
      }
      const playlistPath = /^\/api\/playlists\/([^/]+)$/.exec(path);
      if (playlistPath && request.method === 'PATCH') {
        const { refreshOnOpen } = await body(request);
        if (typeof refreshOnOpen !== 'boolean') bad('invalid-playlist-refresh', '请选择是否在打开歌单时更新。');
        const playlist = await setPlaylistRefresh(env.DB, session, decodeURIComponent(playlistPath[1]), refreshOnOpen, now());
        return timedJson({ playlist: withPlaylistTrackVip(playlist, kgConnected(env, session)) });
      }
      if (playlistPath && request.method === 'DELETE') {
        await body(request);
        const id = decodeURIComponent(playlistPath[1]);
        const result = await env.DB.prepare('DELETE FROM user_playlists WHERE id = ? AND username = ?').bind(id, username).run();
        if (!Number(result.meta?.changes ?? result.changes ?? 0)) bad('playlist-not-found', '找不到这个歌单。', 404);
        return timedJson({ ok: true });
      }
      if (path === '/api/favorites/bilibili' && request.method === 'POST') {
        const data = await body(request);
        if (Object.hasOwn(data, 'owner') && data.owner !== username) bad('account-changed', '当前账号已更换，请重新确认收藏。', 409);
        if (Object.hasOwn(data, 'url') === Object.hasOwn(data, 'trackId')) bad('invalid-bilibili-input', '每次请添加一个 B 站视频。');
        const cookie = env.MUSIC_ACCOUNTS?.cookie(session, 'bilibili');
        const options = { signal: request.signal, cookie };
        let video;
        if (Object.hasOwn(data, 'url')) {
          video = await loadBilibiliLink(data.url, options);
        } else {
          const candidate = searchedTrack(data.trackId);
          if (candidate?.platform !== 'bilibili') bad('unknown-track', 'B 站搜索结果已过期，请重新搜索。', 403);
          video = await loadBilibiliTrack(candidate.sourceId, options);
        }
        const track = normalizeTrack(video);
        if (track?.platform !== 'bilibili' || track.duration <= 0) bad('invalid-provider-response', 'B 站返回的视频信息无效。', 502);
        const owner = await authenticate(request, env, now(), { touchPresence });
        if (owner.username !== username) bad('account-changed', '当前账号已更换，请重新确认收藏。', 409);
        const favorites = await mutateLibrary(env.DB, owner.username, 'favorites',
          list => list.some(item => item.id === track.id) ? list : [{ ...track, likedAt: time }, ...list].slice(0, 500));
        return timedJson({ track, favorites: favorites.map(publicFavorite) });
      }
      if (path === '/api/favorites' && request.method === 'POST') {
        const data = await body(request);
        if (Object.hasOwn(data, 'liked') && typeof data.liked !== 'boolean') bad('invalid-like', '收藏操作无效。');
        if (Object.hasOwn(data, 'owner') && data.owner !== username) bad('account-changed', '当前账号已更换，请重新确认收藏。', 409);
        const { trackId, liked } = data;
        if (typeof trackId !== 'string' || !trackId || trackId.length > 70) bad('invalid-track', '歌曲编号无效。');
        // A second removal can arrive after the only saved copy has gone.
        // Only adds and legacy toggles need to resolve an authorized track.
        const track = liked === false ? null : withTrackVip(await knownTrack(env.DB, username, trackId, time, searchedTrack, scope.id));
        const favorites = await mutateLibrary(env.DB, username, 'favorites', list => {
          const found = list.some(item => item.id === trackId);
          if (found === liked) return list;
          return found ? list.filter(item => item.id !== trackId) : [{ ...track, likedAt: time }, ...list].slice(0, 500);
        });
        const connected = kgConnected(env, session);
        return timedJson({ favorites: favorites.map(t => trackForListener(publicFavorite(t), connected)) });
      }
      if (path === '/api/history' && request.method === 'POST') {
        const data = await body(request);
        if (url.searchParams.get('space') === 'solo' && scope.kind === 'solo'
            && Number.isSafeInteger(data.playbackVersion) && data.playbackVersion >= 0) {
          // A short track may send its listen before its end command.
          // Verify both at the same deadline without counting the clock alone.
          if (device) await waitForSoloEnd(env.DB, scope.id, data.trackId, data, session.sidHash, device, now);
          const recorded = await serializeRoom(env.DB, async () => {
            const moment = now();
            const owner = await authenticate(request, env, moment, { touchPresence: false });
            const active = await resolveSpace(moment, owner, { touchPresence: false, passivePresence: true });
            const { state } = await roomRow(env.DB, moment, { id: active.id, initialize: false });
            const track = confirmedSoloEnd(state, data, owner.sidHash, device, moment);
            return track && recordConfirmedSoloListen(env.DB, owner.username, withTrackVip(track), data.playbackVersion, moment);
          });
          if (recorded) return timedJson(recorded);
        }
        const track = withTrackVip(await knownTrack(env.DB, username, data.trackId, time, searchedTrack, scope.id));
        const history = await mutateLibrary(env.DB, username, 'history', list => [track, ...list.filter(item => item.id !== track.id)].slice(0, 100));
        return timedJson({ history });
      }
      if (path === '/api/resolve' && request.method === 'GET') {
        if (url.searchParams.getAll('quality').length > 1) bad('INVALID_AUDIO_QUALITY', '请选择有效的音质。');
        const quality = parseRequestedQuality(url.searchParams.get('quality') ?? undefined);
        const speculative = url.searchParams.get('localPreload') === '1';
        const metadataOnly = url.searchParams.get('metadata') === '1';
        const refresh = !metadataOnly && url.searchParams.get('refresh') === '1';
        const trackId = url.searchParams.get('trackId');
        const preview = url.searchParams.get('preview') === '1';
        const match = url.searchParams.get('match');
        const track = match != null ? searchedTrack(trackId)
          : (metadataOnly && searchedTrack(trackId)) || await knownTrack(env.DB, username, trackId, time, searchedTrack, scope.id,
            { forPlayback: !metadataOnly && !preview });
        if (speculative && (scope.kind !== 'solo' || !catalogSource(track?.platform) || match != null || preview || metadataOnly)) {
          bad('GAPLESS_UNAVAILABLE', '此音源不支持预载。', 422);
        }
        let preloadState;
        if (url.searchParams.get('onlinePreload') === '1') {
          if (scope.kind !== 'solo' || !device || !['netease', 'qq'].includes(track?.platform)
            || speculative || match != null || preview || metadataOnly || refresh) {
            bad('GAPLESS_UNAVAILABLE', '此音源不支持预载。', 422);
          }
          const { state } = await roomRow(env.DB, now(), { id: scope.id });
          if (!state.playing || !state.current || state.soloPlayback?.sleepAfter || state.soloPlayback?.repeat === 'one'
            || !ownsSoloOutput(state.soloDevice, session.sidHash, device)
            || state.queue[0]?.id !== track.id || state.current?.id === track.id) {
            bad('GAPLESS_UNAVAILABLE', '待播列表或播放设备已变化。', 409);
          }
          preloadState = { version: state.playbackVersion, from: state.current.id };
        }
        const verifyMatch = async () => {
          if (match == null) return;
          const { state } = await roomRow(env.DB, now(), { id: scope.id });
          if (metadataOnly || preview || url.searchParams.getAll('match').length !== 1
            || !track || track.id === match || state.current?.id !== match
            || !sameRecording(state.current, track)) {
            bad('INVALID_AUDIO_SOURCE', '当前录音已更改，请重新选择本机音源。', 409);
          }
        };
        if (match != null) await verifyMatch();
        if (metadataOnly && track.platform !== 'bilibili') bad('INVALID_AUDIO_METADATA', '此音质查询仅适用于 B 站视频。');
        if (catalogSource(track.platform)) {
          const catalog = env.CATALOG_LIBRARY;
          const local = catalog?.localFiles === true ? catalog : catalog?.localFiles;
          if (speculative && (!local || !await local.has(track))) {
            bad('GAPLESS_UNAVAILABLE', '此音源不支持预载，请在切歌后重新确认。', 422);
          }
          const kugouCookie = track.platform === 'kugou' ? kgCookie(env, session) : undefined;
          const directRoom = scope.kind === 'room' && match == null && !metadataOnly && !preview;
          let playback, ownError;
          try {
            playback = speculative ? catalogPlayback('授权曲库', quality) : await versionAudio(env, session, track, quality, request.signal, undefined, refresh, directRoom ? scope.id : undefined);
          } catch (error) {
            if (track.platform !== 'kugou' || !directRoom || !offers?.size || request.signal.aborted
                || kgCookie(env, session) !== kugouCookie) throw error;
            ownError = error;
          }
          let sharedKugou = null;
          if (track.platform === 'kugou' && directRoom && offers?.size && !request.signal.aborted
              && kgCookie(env, session) === kugouCookie) {
            const incomplete = !playback || playback.kind !== 'full' || playback.preview === true;
            const mightUpgrade = playback?.qualityLimited === true && quality !== 'standard' && playback.quality?.lossless !== true;
            if (incomplete || mightUpgrade) {
              const shared = await findSharedKugouPlayback(scope.env, offers, session.allowedNames ?? names, session, track, quality, request, scope, refresh);
              if (shared && (!playback || betterKugouAudio(shared.playback.quality, playback.quality))) sharedKugou = shared;
            }
          }
          const current = await authenticate(request, env, now(), { touchPresence: false });
          if (current.sidHash !== session.sidHash || request.signal.aborted) bad('RESOLVE_AUTH_CHANGED', '请重新加载音源。', 409);
          await recheckMediaScope();
          if (match != null) await verifyMatch();
          if ((playback?.source === 'kugou' || sharedKugou) && kugouCookie !== kgCookie(env, session)) {
            invalidateAccount(session.sidHash);
            bad('RESOLVE_AUTH_CHANGED', '酷狗账号已更改，请重新加载音源。', 409);
          }
          if (sharedKugou) {
            const currentTime = now();
            const room = await roomRow(env.DB, currentTime, { id: scope.id, initialize: false });
            const { offer, playbackVersion } = sharedKugou;
            let donorCookie;
            try { donorCookie = env.MUSIC_ACCOUNTS.cookie(offer.owner, 'kugou'); }
            catch { donorCookie = undefined; }
            const validOffer = offer.member === true && offer.checkAfter > currentTime
              && offers.get(offer.owner.sidHash)?.get('kugou') === offer
              && scope.env.PRESENCE.isOnline(offer.owner.sidHash, currentTime)
              && donorCookie === sharedKugou.cookie;
            if (!request.signal.aborted && (!isCurrentTrack(room, track, currentTime)
                || room.state.playbackVersion !== playbackVersion
                || (sharedKugou.playback.expiresAt != null && sharedKugou.playback.expiresAt <= currentTime))) {
              bad('INVALID_AUDIO_SOURCE', '房间曲目或播放状态已更改，请重新加载。', 409);
            }
            if (!request.signal.aborted && validOffer) {
              return timedJson(sharedKugou.playback);
            }
            sharedKugou = null;
          }
          if (ownError) throw ownError;
          if (!playback) bad('AUDIO_UNAVAILABLE', '当前没有可用的完整音源。', 422);
          if (playback.roomDirect) {
            const latest = await roomRow(env.DB, now(), { id: scope.id, initialize: false });
            if (request.signal.aborted || !isCurrentTrack(latest, track, now()) || latest.state.playbackVersion !== playback.playbackVersion) {
              bad('INVALID_AUDIO_SOURCE', '房间曲目或播放状态已更改，请重新加载。', 409);
            }
          }
          if (playback.source === 'kugou') return timedJson(playback);
          // Opt in only local files. A disappearing file must never silently
          // turn a speculative read into a cloud or member request.
          const library = scope.kind === 'solo' && local && await local.has(track) ? local : null;
          if (speculative && !library) bad('GAPLESS_UNAVAILABLE', '曲库授权已变更，请重新加载。', 422);
          return timedJson(issueMedia(playback, session, track, scope, undefined, library));
        }
        const shareAllowed = match == null && !metadataOnly && !preview;
        const accountCookie = () => match != null ? env.MUSIC_ACCOUNTS?.cookie(session, track.platform) || null
          : env.MUSIC_ACCOUNTS ? env.MUSIC_ACCOUNTS.cookie(session, track.platform) : track.platform === 'netease' ? env.NETEASE_MUSIC_COOKIE : track.platform === 'qq' ? env.QQ_MUSIC_COOKIE : undefined;
        const cookie = await accountCookie();
        const authFingerprint = await tokenHash(cookie || 'anonymous');
        let playback, ownError;
        try {
          playback = await resolverCache.resolve({ sidHash: session.sidHash, platform: track.platform, trackId: track.id, duration: track.duration, quality, authFingerprint, signal: request.signal, refresh },
            ({ signal }) => resolveTrack(track, {
              signal, cookie, quality, allowLossyFallback: true,
              onTrackVip: vip => rememberTrackVip(track.id, vip),
            }));
        } catch (error) {
          const tryShared = shareAllowed && offers?.size && error?.code === 'AUDIO_UNAVAILABLE' && error.status === 422;
          if (!tryShared && error?.playback?.platformLogin !== 'rejected') throw error;
          ownError = error;
        }
        if (playback?.kind === 'full' && !completeSource(playback, now())) {
          ownError = new ProviderError('AUDIO_UNAVAILABLE', '完整音源已过期或仅可试听，请重新加载。', 422);
          playback = null;
        }
        const bilibiliUpgrade = track.platform === 'bilibili' && ['auto', 'hires', 'lossless', 'high'].includes(quality) && playback?.quality?.level !== 'hires';
        const shared = shareAllowed && (!playback || ['preview', 'unknown', 'client-check'].includes(playback.kind) || bilibiliUpgrade)
          ? await findSharedPlayback(scope.env, offers, session.allowedNames ?? names, session, track, quality, request, playback?.quality, scope, refresh) : null;
        const validDonor = shared && await donorStillOnline(scope.env, offers, shared.offer, shared.cookie, now(), scope);
        if (!await authenticate(request, env, now(), { required: false, touchPresence })) {
          invalidateAccount(session.sidHash);
          bad('unauthorized', '请先输入名字登录。', 401);
        }
        await recheckMediaScope();
        if (match != null) await verifyMatch();
        if (session.expiresAt <= now() || await tokenHash((await accountCookie()) || 'anonymous') !== authFingerprint) {
          invalidateAccount(session.sidHash, track.platform);
          bad('RESOLVE_AUTH_CHANGED', '音乐账号已更改，请重新加载音源。', 409);
        }
        if (validDonor) {
          const currentTime = now();
          const room = await roomRow(env.DB, currentTime, { id: scope.id });
          const { offer, playbackVersion } = shared;
          const current = isCurrentTrack(room, track, now()) && room.state.playbackVersion === playbackVersion;
          const validOffer = offer.member && offer.checkAfter > now() && offers.get(offer.owner.sidHash)?.get(track.platform) === offer
            && scope.env.PRESENCE.isOnline(offer.owner.sidHash, now()) && env.MUSIC_ACCOUNTS.cookie(offer.owner, track.platform) === shared.cookie;
          if (current && validOffer && !request.signal.aborted && (shared.playback.expiresAt == null || shared.playback.expiresAt > now())) {
            return timedJson(track.platform === 'bilibili' ? issueMedia(shared.playback, session, track, scope, offer) : shared.playback);
          }
        }
        if (ownError) throw ownError;
        if (playback?.kind === 'full' && !completeSource(playback, now())) bad('AUDIO_UNAVAILABLE', '整曲授权已过期，请重试。', 422);
        if (metadataOnly) return timedJson({ quality: playback.quality ?? null });
        if (preloadState && playback?.kind === 'full' && !playback.preview && !playback.drm
          && !playback.shared && !playback.accountSource && !playback.source && !playback.resolvedPlatform
          && /^https:\/\//.test(playback.url) && Number.isFinite(playback.expiresAt)) {
          const time = now();
          const expiresAt = Math.min(playback.expiresAt, session.expiresAt, time + 40000);
          if (expiresAt > time + 3000) {
            for (const [key, grant] of onlinePreloads) if (grant.expiresAt <= time) onlinePreloads.delete(key);
            const gaplessTicket = randomToken().slice(0, 32);
            onlinePreloads.set(gaplessTicket, { trackId, platform: track.platform, sidHash: session.sidHash,
              device, space: { id: scope.id }, ...preloadState,
              expiresAt, authFingerprint });
            while (onlinePreloads.size > 512) onlinePreloads.delete(onlinePreloads.keys().next().value);
            return timedJson({ ...playback, gapless: true, gaplessTicket });
          }
        }
        return timedJson(track.platform === 'bilibili' ? issueMedia(playback, session, track, scope) : playback);
      }
      if (path === '/api/lyrics' && request.method === 'GET') {
        const track = await knownTrack(env.DB, username, url.searchParams.get('trackId'), time, searchedTrack, scope.id);
        const lyrics = await fetchLyrics(track, { signal: request.signal, ...(enableKugou && { callKugou }) });
        await recheckMediaScope();
        return timedJson(lyrics);
      }
      if (path === '/api/artwork' && request.method === 'GET') {
        const track = await knownTrack(env.DB, username, url.searchParams.get('trackId'), time, searchedTrack, scope.id);
        const artwork = await fetchArtwork(track, { signal: request.signal });
        await recheckMediaScope();
        return new Response(artwork.bytes, { headers: { 'content-type': artwork.contentType, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox" } });
      }
      bad('not-found', '没有这个接口。', 404);
    } catch (error) {
      if (error instanceof ApiError) return timedJson({ error: { code: error.code, message: error.message } }, error.status);
      if (error?.name === 'ProviderError') {
        const { resolveStage, platformLogin, requestedQuality } = error.playback ?? {};
        return timedJson({ error: {
          code: error.code || 'provider-unavailable',
          message: error.publicMessage || error.message || '音乐平台暂时无法访问。',
          ...(resolveStage ? { playback: { resolveStage, platformLogin, requestedQuality } } : {}),
        } }, Number(error.status) || 502);
      }
      if (error?.name === 'MusicAccountError') return timedJson({ error: { code: error.code, message: error.publicMessage } }, Number(error.status) || 502);
      if (error?.code === 'account-password-busy') {
        return timedJson({ error: { code: error.code, message: '登录服务繁忙，请稍后再试。' } }, 503);
      }
      console.error('Tongpin API request failed:', error?.name || 'Error');
      return timedJson({ error: { code: 'service-unavailable', message: '服务暂时不可用，请稍后再试。' } }, 503);
    }
  }
  handle.startPlaylistImports = playlistImports.start;
  handle.stopPlaylistImports = playlistImports.stop;
  handle.cleanupPlaybackSpaces = env => serializeRoom(env.DB, async () => {
    const result = await spaces.cleanup(env.DB, now());
    await pruneAccountListening(env.DB, now());
    return result;
  });
  return handle;
}

// The framework route serves snapshots only. The local HTTP server provides
// its own /api/room/events endpoint outside this handler.
export const handleApi = createHandler({ requireAccountDevice: true, roomEvents: false });
