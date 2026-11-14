/**
 * Small, single-room listening API. Music sources normally use direct CDN URLs.
 * Bilibili uses an authenticated stream for its required referrer.
 * Username-only login is intentionally a shared-friends identity selector.
 */
import { timingSafeEqual } from 'node:crypto';
import { ResolverCache } from './resolver-cache.js';
import { MAX_IMPORT_TRACKS, MAX_QQ_IMPORT_TRACKS, normalizePlaylistImportInput, parseRequestedQuality, validateAudioUrl } from './music-providers.js';
import { MAX_SAVED_PLAYLISTS, createPlaylistImportJobs } from './playlist-import-jobs.js';
import { createClientDiagnostics, MAX_BATCH_BYTES, PLAYBACK_FEEDBACK_PATH, playbackFeedback } from './client-diagnostics.js';
import { BILIBILI_SOURCE_ID, bilibiliVideoURL, readBilibiliTrack, readBilibiliVideo, streamBilibiliAudio } from './bilibili.js';

const DEFAULT_WHITELIST = ['听众'];
const COOKIE = 'tongpin_sid';
const SESSION_AGE = 30 * 24 * 60 * 60 * 1000;
const ROOM_ACCESS_COOKIE = 'tongpin_room_access';
const ROOM_ACCESS_AGE = 30 * 24 * 60 * 60 * 1000;
const ROOM_ENTRY_CODE_PATTERN = /^[A-Za-z0-9_-]{11,128}$/;
const ROOM_ACCESS_SIGNING_KEY_PATTERN = /^[a-f0-9]{64}$/;
const PRESENCE_AGE = 30_000;
const BODY_LIMIT = 12_000;
const PROFILE_BODY_LIMIT = 25_000;
const AVATAR_IMAGE_LIMIT = 24_000;
const ROOM_ID = 'shared';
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
const providerSearch = async (...args) => (await import('./music-search.js')).searchTracks(...args);
const SEARCH_TTL = 10 * 60 * 1000;
const SEARCH_SESSIONS = 64;
const SEARCH_TRACKS = 160;
const TRACK_VIP_CACHE_LIMIT = 4096;
const MAX_CUSTOM_PLAYLIST_TRACKS = 500;
const PLAYLIST_NAME_MAX = 40;
const PLAYLIST_REFRESH_TIMEOUT_MS = 12_000;
const MAX_OPEN_PLAYLIST_REFRESHES = 8;
const MUSIC_PLATFORMS = ['netease', 'qq'];
const SEARCH_PLATFORMS = [...MUSIC_PLATFORMS, 'bilibili'];
const XENO_PATHS = new Set(['/api/xeno/search', '/api/xeno/request', '/api/xeno/events', '/api/xeno/playing']);
const XENO_TOKEN = /^[a-f0-9]{64}$/;
const XENO_REQUEST_ID = /^[A-Za-z0-9_-]{1,80}$/;
const XENO_RECORD_LIMIT = 128;
const XENO_SEARCH_LIMIT = 8;
const XENO_EVENT_AGE = 120_000;
const membershipPlatforms = env => env.MUSIC_ACCOUNTS?.supports?.('bilibili') ? SEARCH_PLATFORMS : MUSIC_PLATFORMS;
const searchPlatformNames = { netease: '网易云', qq: 'QQ音乐', bilibili: 'B 站' };

function betterBilibiliAudio(candidate, own) {
  if (!candidate || !own) return Boolean(candidate);
  if (candidate.lossless !== own.lossless) return candidate.lossless === true;
  if (candidate.sampleRate && own.sampleRate && candidate.sampleRate !== own.sampleRate) return candidate.sampleRate > own.sampleRate;
  if (candidate.bitDepth && own.bitDepth && candidate.bitDepth !== own.bitDepth) return candidate.bitDepth > own.bitDepth;
  return (candidate.bitrate || 0) > (own.bitrate || 0);
}
const MAX_SHARING_SESSIONS = 64;
const MEMBERSHIP_CHECK_LIMIT = 4;
const MEMBER_RECHECK_MS = 5 * 60_000;
const UNKNOWN_RECHECK_MS = 60_000;
const TRANSITION_GRACE_MS = 1_250;
const TRANSITION_TIMEOUT_MS = 8_000;
const TRANSITION_LEAD_MS = 750;

function stopSharing(offers, sidHash, platform) {
  if (!platform) { offers?.delete(sidHash); return; }
  const entry = offers?.get(sidHash);
  entry?.delete(platform);
  if (entry && !entry.size) offers.delete(sidHash);
}

function onlineOffers(env, offers, names, time) {
  const result = [];
  for (const [sidHash, entry] of offers) {
    for (const [platform, offer] of entry) {
      const { owner } = offer;
      if (owner.expiresAt <= time || !names.includes(owner.username) || !env.MUSIC_ACCOUNTS.cookie(owner, platform)) {
        stopSharing(offers, sidHash, platform);
      } else if (offer.member && env.PRESENCE.isOnline(sidHash, time)) result.push(offer);
    }
  }
  return result;
}

function roomWithSharing(room, env, offers, names, session, time) {
  if (!offers) return room;
  const online = onlineOffers(env, offers, names, time);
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
const MAX_ACCOUNTS = 30;
const cleanName = value => {
  if (typeof value !== 'string') return '';
  const name = value.trim();
  const length = [...name].length;
  if (length < 1 || length > NAME_MAX || /[\u0000-\u001f\u007f]/.test(name)) return '';
  return name;
};
const clientCookieToken = request => request.headers.get('cookie')?.split(';').map(part => part.trim()).find(part => part.startsWith(`${CLIENT_COOKIE}=`))?.slice(CLIENT_COOKIE.length + 1) || '';
const clientCookieValue = (request, value, env) => `${CLIENT_COOKIE}=${value}; Path=${sessionCookiePath(env)}; HttpOnly; SameSite=Lax; Max-Age=31536000${new URL(request.url).protocol === 'https:' ? '; Secure' : ''}`;
const hoursUntil = (now, since) => Math.max(1, Math.ceil((NAME_WINDOW - (now - since)) / 3_600_000));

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

const entryCodeMessage = code => utf8.encode(`tongpin-room-entry-code:v1:${code}`);
const roomAccessMessage = (origin, payload) => utf8.encode(`tongpin-room-access:v1:${origin}:${payload}`);

async function roomAccessKey(code, signingKey) {
  // Keep short human-entered codes out of the cookie's standalone signing key.
  const material = signingKey === undefined ? code : `${signingKey}:${code}`;
  const key = await crypto.subtle.importKey('raw', utf8.encode(material), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
  const codeSignature = await crypto.subtle.sign('HMAC', key, entryCodeMessage(code));
  return { key, codeSignature };
}

async function hasRoomAccess(request, origin, time, credentials) {
  const token = namedCookie(request, ROOM_ACCESS_COOKIE);
  const match = /^([1-9]\d{0,15})\.([a-f0-9]{64})\.([a-f0-9]{64})$/.exec(token);
  if (!match || Number(match[1]) <= time || Number(match[1]) > time + ROOM_ACCESS_AGE) return false;
  const { key } = await credentials;
  const signature = Uint8Array.from(match[3].match(/../g), byte => Number.parseInt(byte, 16));
  return crypto.subtle.verify('HMAC', key, signature, roomAccessMessage(origin, `${match[1]}.${match[2]}`));
}

async function unlockRoom(request, origin, time, env, credentials) {
  const { code } = await body(request, 1024);
  if (typeof code !== 'string' || !ROOM_ENTRY_CODE_PATTERN.test(code)) bad('invalid-room-entry-code', '房间口令不正确。', 403);
  const { key, codeSignature } = await credentials;
  if (!await crypto.subtle.verify('HMAC', key, codeSignature, entryCodeMessage(code))) {
    bad('invalid-room-entry-code', '房间口令不正确。', 403);
  }
  const payload = `${time + ROOM_ACCESS_AGE}.${randomToken()}`;
  const signature = hex(new Uint8Array(await crypto.subtle.sign('HMAC', key, roomAccessMessage(origin, payload))));
  return privateCookie(request, ROOM_ACCESS_COOKIE, `${payload}.${signature}`, ROOM_ACCESS_AGE / 1000, env);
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

async function authenticate(request, env, now, { required = true, names = null, revisionChecked = false } = {}) {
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
  if (env.PRESENCE) env.PRESENCE.touch(authenticated, now);
  else await env.DB.prepare('UPDATE sessions SET last_seen = ? WHERE sid_hash = ?').bind(now, sidHash).run();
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

async function members(env, names, now) {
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
        GROUP BY username
      ) AS live LEFT JOIN user_profiles ON user_profiles.username = live.username`;
    const candidates = env.PRESENCE ? JSON.stringify(activeIds) : now - PRESENCE_AGE;
    const valid = await env.DB.prepare(query).bind(now, candidates, JSON.stringify(names)).all();
    profiles = valid.results || [];
    onlineRows = profiles.flatMap(row => JSON.parse(row.sid_hashes)
      .filter(sidHash => !env.PRESENCE || env.PRESENCE.isOnline(sidHash, now))
      .map(sidHash => ({ sid_hash: sidHash, username: row.username })));
    usernames = [...new Set(onlineRows.map(row => row.username))].sort();
  }
  const avatars = new Map(profiles.map(row => [row.username, parseJSON(row.avatar_json, null)]));
  // Use the full account roster so a listener arriving or leaving never reassigns colors.
  const colors = new Map(names.map((name, index) => [name, DEFAULT_AVATAR_COLORS[index] || `#${index.toString(16).padStart(6, '0')}`]));
  return {
    members: usernames.map(name => ({ id: name, name, color: colors.get(name), initials: [...name][0], avatar: avatars.get(name) || null })),
    sessions: new Set(onlineRows.map(row => row.sid_hash)),
    visits: new Map(onlineRows.map(row => [row.username, env.PRESENCE?.visit?.(row.sid_hash)])),
  };
}

function initialRoom(now) {
  return { roomName: '把日子慢慢听', playbackVersion: 0, current: null, queue: [], playing: false, queueFinished: false, position: 0, updatedAt: now, votes: [], recent: [], activities: [] };
}

async function roomRow(db, now, { initialize = true } = {}) {
  let row = await db.prepare('SELECT revision, state_json FROM room WHERE id = ?').bind(ROOM_ID).first();
  if (!row && !initialize) return { revision: 0, state: initialRoom(now) };
  if (!row) {
    await db.prepare('INSERT OR IGNORE INTO room (id, revision, state_json) VALUES (?, ?, ?)').bind(ROOM_ID, 0, JSON.stringify(initialRoom(now))).run();
    row = await db.prepare('SELECT revision, state_json FROM room WHERE id = ?').bind(ROOM_ID).first();
  }
  if (!row) bad('room-unavailable', '房间暂时不可用，请刷新重试。', 503);
  const state = parseJSON(row.state_json, initialRoom(now));
  state.playbackVersion = Number.isSafeInteger(state.playbackVersion) ? state.playbackVersion : 0;
  state.activities = Array.isArray(state.activities) ? state.activities : [];
  // Older rooms recorded natural completion as paused at the track's duration.
  state.queueFinished ??= !state.playing && state.current?.duration > 0 && state.position === state.current.duration;
  return { revision: row.revision, state };
}

function elapsed(state, now) {
  if (!state.current) return 0;
  return Math.min(state.current.duration || 24 * 60 * 60, Math.max(0, state.position + (state.playing ? Math.max(0, now - state.updatedAt) / 1000 : 0)));
}

function advance(state, now, prepare = false) {
  const preparing = state.transitionStartedAt != null;
  delete state.transitionStartedAt;
  state.playbackVersion++;
  state.queueFinished = !state.queue.length;
  if (!state.queue.length) {
    state.position = elapsed(state, now);
    state.playing = false;
    state.updatedAt = now;
    return false;
  }
  if (state.current) state.recent = [state.current, ...(state.recent || []).filter(track => track.id !== state.current.id)].slice(0, 50);
  state.current = state.queue.shift();
  state.position = 0;
  state.updatedAt = now;
  state.votes = [];
  if (prepare && (state.playing || preparing)) {
    state.playing = false;
    state.transitionStartedAt = now;
  }
  return true;
}

function advanceFromVote({ state, revision }, now, threshold) {
  const fromTrackId = state.current?.id ?? null;
  if (!advance(state, now, true)) return false;
  state.lastVoteSkip = { revision: revision + 1, fromTrackId, toTrackId: state.current.id, threshold };
  return true;
}

// Reconcile even when no browser reports ended. The next track gets its own
// clock anchor rather than inheriting time lost to a delayed room update.
function reconcilePlayback(state, now) {
  if (!state.playing) {
    if (!state.queueFinished || !state.queue.length) return false;
    state.playing = true;
    return advance(state, now, true);
  }
  if (!state.current?.duration || elapsed(state, now) < state.current.duration) return false;
  advance(state, now, true);
  return true;
}

function assertPlaybackIntent(data, state) {
  // Old clients may omit the generation; current clients always send both.
  if ((Object.hasOwn(data, 'currentId') && data.currentId !== (state.current?.id ?? null)) ||
      (Object.hasOwn(data, 'playbackVersion') && data.playbackVersion !== state.playbackVersion)) {
    bad('stale-playback', '播放状态已更新，正在重新同步。', 409);
  }
}

function transitionStatus(db, state, online, readiness, report) {
  const startedAt = state.transitionStartedAt;
  if (!Number.isSafeInteger(startedAt) || !state.current?.id) {
    readiness.delete(db);
    return null;
  }
  let barrier = readiness.get(db);
  if (barrier?.playbackVersion !== state.playbackVersion || barrier.currentId !== state.current.id || barrier.startedAt !== startedAt) {
    barrier = { playbackVersion: state.playbackVersion, currentId: state.current.id, startedAt, participants: new Set(online.sessions), ready: new Set() };
    readiness.set(db, barrier);
  }
  // Freeze the initial roster. A new or returning session can catch the shared
  // start without keeping the original listeners waiting for another report.
  for (const sidHash of barrier.participants) {
    if (!online.sessions.has(sidHash)) {
      barrier.participants.delete(sidHash);
      barrier.ready.delete(sidHash);
    }
  }
  if (report?.currentId === barrier.currentId && report.playbackVersion === barrier.playbackVersion && barrier.participants.has(report.sidHash)) {
    barrier.ready.add(report.sidHash);
  }
  const total = barrier.participants.size;
  return { deadlineAt: startedAt + TRANSITION_TIMEOUT_MS, ready: barrier.ready.size, total, quorum: Math.ceil(total * 2 / 3) };
}

function settleTransition(state, transition, now) {
  if (!transition) return false;
  const { deadlineAt, ready, total, quorum } = transition;
  const allReady = total > 0 && ready === total;
  const quorumReady = total > 0 && ready >= quorum && now >= state.transitionStartedAt + TRANSITION_GRACE_MS;
  if (!allReady && !quorumReady && now < deadlineAt) return false;
  delete state.transitionStartedAt;
  state.playing = true;
  state.updatedAt = now + TRANSITION_LEAD_MS;
  // Publishing the start time keeps this track's playback intent intact so
  // clients still resolving its audio can use the same generation.
  return true;
}

function snapshot(row, online, now, transition) {
  const { recent, transitionStartedAt, queueFinished, activities, xenoRequests, xenoSkipVotes, ...publicState } = row.state;
  return {
    ...clone(publicState), revision: row.revision, members: online.members, threshold: majority(online.members.length),
    activities: [...activities, ...online.joins].sort((a, b) => b.time - a.time).slice(0, ROOM_ACTIVITY_LIMIT),
    transition,
    startAt: row.state.playing && row.state.updatedAt > now ? row.state.updatedAt : null,
  };
}

function addRoomActivity(activities, entry) {
  activities.unshift(entry);
  activities.splice(ROOM_ACTIVITY_LIMIT);
}

async function saveCAS(db, revision, state) {
  const result = await db.prepare('UPDATE room SET state_json = ?, revision = revision + 1 WHERE id = ? AND revision = ?').bind(JSON.stringify(state), ROOM_ID, revision).run();
  return Number(result.meta?.changes ?? result.changes ?? 0) > 0;
}

async function readRoom(db, online, clock, readiness, report) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const row = await roomRow(db, clock());
    // Choose a future start after the SQL reads so slow storage cannot eat
    // the entire lead time before the scheduling CAS even begins.
    const now = clock();
    const active = new Set(online.members.map(member => member.id));
    const votes = row.state.votes.filter(name => active.has(name));
    let changed = JSON.stringify(votes) !== JSON.stringify(row.state.votes);
    row.state.votes = votes;
    const transition = transitionStatus(db, row.state, online, readiness, report);
    changed = settleTransition(row.state, transition, now) || changed;
    changed = reconcilePlayback(row.state, now) || changed;
    const threshold = majority(online.members.length);
    const qualified = row.state.queue.length && row.state.votes.length >= threshold;
    if (!changed && !qualified) return snapshot(row, online, now, transition);
    if (qualified) advanceFromVote(row, now, threshold);
    if (await saveCAS(db, row.revision, row.state)) {
      return snapshot({ revision: row.revision + 1, state: row.state }, online, now, transitionStatus(db, row.state, online, readiness));
    }
  }
  bad('room-busy', '房间正在更新，请稍后再试。', 409);
}

function normalizeTrack(track) {
  const platform = track?.platform;
  const sourceId = String(track?.sourceId ?? '');
  const idPattern = { netease: /^\d{1,24}$/, qq: /^[a-zA-Z0-9]{1,40}$/, bilibili: BILIBILI_SOURCE_ID };
  if (!Object.hasOwn(idPattern, platform) || !idPattern[platform].test(sourceId)) return null;
  return {
    id: `${platform}:${sourceId}`, platform, sourceId,
    title: String(track.title || '未命名歌曲').slice(0, 300),
    artist: String(track.artist || '未知艺术家').slice(0, 300),
    album: String(track.album || '').slice(0, 300),
    duration: Math.max(0, Math.min(24 * 60 * 60, Number(track.duration) || 0)),
    cover: String(track.cover || '').slice(0, 2000),
    ...(typeof track.vip === 'boolean' ? { vip: track.vip } : {}),
    sourceUrl: platform === 'netease' ? `https://music.163.com/#/song?id=${sourceId}`
      : platform === 'bilibili' ? bilibiliVideoURL(sourceId) : `https://y.qq.com/n/ryqq/songDetail/${sourceId}`,
  };
}

function normalizeImportedPlaylist(imported, { allowEmpty = false } = {}) {
  if (!['netease', 'qq'].includes(imported?.platform) || !imported.id || !Array.isArray(imported.tracks)) {
    bad('invalid-provider-response', '平台返回的歌单内容无效。', 502);
  }
  const { platform } = imported;
  const limit = platform === 'qq' ? MAX_QQ_IMPORT_TRACKS : MAX_IMPORT_TRACKS;
  const tracks = [...new Map(imported.tracks.map(normalizeTrack).filter(Boolean).map(track => [track.id, track])).values()].slice(0, limit);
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
  if (MUSIC_PLATFORMS.includes(row.platform)) playlist.refreshOnOpen = Boolean(row.refresh_on_open);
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
  if (!MUSIC_PLATFORMS.includes(row.platform)) bad('playlist-not-imported', '只有网易云和 QQ 音乐的导入歌单支持打开时更新。', 409);
  return row;
}

async function setPlaylistRefresh(db, session, id, refreshOnOpen, time) {
  const { username, sidHash } = session;
  const row = await db.prepare(`
    UPDATE user_playlists SET refresh_on_open = ?,
      updated_at = CASE WHEN refresh_on_open = ? THEN updated_at ELSE MAX(updated_at + 1, ?) END
    WHERE id = ? AND username = ? AND platform IN ('netease', 'qq')
      AND EXISTS (SELECT 1 FROM sessions WHERE sid_hash = ? AND username = ? AND expires_at > ?)
    RETURNING id, platform, data_json, updated_at, refresh_on_open
  `).bind(Number(refreshOnOpen), Number(refreshOnOpen), time, id, username, sidHash, username, time).first();
  if (row) return savedPlaylist(row);
  await readImportedPlaylist(db, username, id);
  bad('unauthorized', '登录状态已更新，请重新登录。', 401);
}

async function createCustomPlaylist(db, session, data, time) {
  const name = typeof data.name === 'string' ? data.name.trim() : '';
  if (!name || [...name].length > PLAYLIST_NAME_MAX || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(name)) {
    bad('invalid-playlist-name', `歌单名称需要 1 到 ${PLAYLIST_NAME_MAX} 个字。`);
  }
  const sourceId = data.requestId === undefined ? randomToken().slice(0, 32) : data.requestId;
  if (typeof sourceId !== 'string' || !/^[a-f0-9]{32}$/.test(sourceId)) bad('invalid-request-id', '新建歌单的请求编号无效。');
  const { username, sidHash } = session;
  const playlist = { id: crypto.randomUUID(), platform: 'custom', sourceId, name, tracks: [], total: 0, updatedAt: time };
  const saved = await db.prepare(`
    INSERT INTO user_playlists (id, username, platform, source_id, name, data_json, updated_at)
    SELECT ?, username, 'custom', ?, ?, ?, ? FROM sessions
    WHERE sid_hash = ? AND username = ? AND expires_at > ?
      AND (SELECT COUNT(*) FROM user_playlists WHERE username = ?) < ?
    ON CONFLICT(username, platform, source_id) DO NOTHING
    RETURNING id
  `).bind(playlist.id, sourceId, name, JSON.stringify(playlist), time, sidHash, username, time, username, MAX_SAVED_PLAYLISTS).first();
  if (saved) return { playlist, created: true };

  const existing = await db.prepare("SELECT data_json FROM user_playlists WHERE username = ? AND platform = 'custom' AND source_id = ?")
    .bind(username, sourceId).first();
  if (existing) {
    const previous = JSON.parse(existing.data_json);
    if (previous.name !== name) bad('playlist-request-conflict', '这个请求编号已用于新建另一张歌单。', 409);
    return { playlist: previous, created: false };
  }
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

async function library(db, username) {
  let row = await db.prepare('SELECT favorites_json, history_json FROM user_library WHERE username = ?').bind(username).first();
  if (!row) {
    await db.prepare('INSERT OR IGNORE INTO user_library (username, favorites_json, history_json) VALUES (?, ?, ?)').bind(username, '[]', '[]').run();
    row = await db.prepare('SELECT favorites_json, history_json FROM user_library WHERE username = ?').bind(username).first();
  }
  return { favorites: parseJSON(row?.favorites_json, []), history: parseJSON(row?.history_json, []) };
}

async function knownTrack(db, username, trackId, now, searchedTrack) {
  if (typeof trackId !== 'string' || trackId.length > 70) bad('invalid-track', '歌曲编号无效。');
  const playlists = await listPlaylists(db, username);
  for (const playlist of playlists) {
    const track = playlist.tracks?.find(track => track.id === trackId);
    if (track) return track;
  }
  const row = await roomRow(db, now);
  const shared = [row.state.current, ...row.state.queue, ...(row.state.recent || [])].find(track => track?.id === trackId);
  if (shared) return shared;
  const own = await library(db, username);
  const saved = [...own.favorites, ...own.history].find(track => track.id === trackId);
  if (saved) return saved;
  const searched = await searchedTrack?.(trackId);
  if (searched) return clone(searched);
  bad('unknown-track', '歌曲尚未载入或搜索结果已过期，请重新搜索，或从自己的歌单点歌。', 403);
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

async function xenoPlayback(db, clock) {
  const { state } = await roomRow(db, clock(), { initialize: false });
  const now = clock();
  // Apply the normal end-of-track rules to this snapshot without writing
  // room state or advancing the browser's readiness barrier.
  reconcilePlayback(state, now);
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
    nextTitle: xenoNextTitle(state),
  };
}

export const isXenoBridgePath = path => XENO_PATHS.has(path);
const xenoBridgeConfigured = env => typeof env.LISTEN_TOGETHER_XENO_TOKEN === 'string'
  && XENO_TOKEN.test(env.LISTEN_TOGETHER_XENO_TOKEN);

function authorizeXenoBridge(request, env, direct) {
  if (!direct || !xenoBridgeConfigured(env)) bad('bridge-unavailable', '点歌联动未启用。', 404);
  const bearer = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get('authorization') || '');
  if (!bearer || !timingSafeEqual(utf8.encode(bearer[1]), utf8.encode(env.LISTEN_TOGETHER_XENO_TOKEN))) {
    bad('bridge-unauthorized', '点歌联动授权无效。', 401);
  }
}

async function xenoVoteEvents(db, params, now) {
  const values = params.getAll('after');
  if (values.length > 1 || [...params.keys()].some(key => key !== 'after')
    || (values.length && (!/^\d{1,16}$/.test(values[0]) || !Number.isSafeInteger(Number(values[0]))))) {
    bad('invalid-event-cursor', '点歌联动事件游标无效。');
  }
  const row = await db.prepare('SELECT revision, state_json FROM room WHERE id = ?').bind(ROOM_ID).first();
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

async function mutateRoom(db, username, online, data, now, searchedTrack, readiness, withTrackVip, { bridge, recordXenoVotes = false } = {}) {
  const track = bridge ? bridge.track
    : data.action === 'enqueue' ? await knownTrack(db, username, data.trackId, now, searchedTrack) : null;
  for (let attempt = 0; attempt < 4; attempt++) {
    const row = await roomRow(db, now);
    const state = row.state;
    if (bridge) {
      const receipt = xenoRecords(state, 'xenoRequests').find(entry => entry.requestId === bridge.requestId);
      if (receipt) {
        if (receipt.track.id !== data.trackId) bad('request-id-conflict', '点歌请求编号已被另一首歌使用。', 409);
        return { track: receipt.track };
      }
      if (!track) bad('unknown-track', '搜索结果已过期，请重新点歌。', 403);
    }
    if (data.action !== 'ended' && reconcilePlayback(state, now)) {
      await saveCAS(db, row.revision, state);
      continue;
    }
    if (['play', 'pause', 'seek', 'ended'].includes(data.action)) assertPlaybackIntent(data, state);
    const active = new Set(online.members.map(member => member.id));
    state.votes = state.votes.filter(name => active.has(name));
    if (['play', 'pause', 'seek'].includes(data.action)) {
      delete state.transitionStartedAt;
      state.queueFinished = false;
    }
    let skipped = false;
    if (data.action === 'enqueue') {
      if (state.current?.id === track.id || state.queue.some(item => item.id === track.id)) bad('already-queued', '这首歌已经在房间播放列表中。', 409);
      if (state.queue.length >= 100) bad('queue-full', '待播列表最多容纳 100 首歌曲。', 409);
      const requested = { ...withTrackVip(track), requestedBy: username };
      if (!state.current) { state.current = requested; state.position = 0; state.updatedAt = now; state.playbackVersion++; }
      else {
        state.queue.push(requested);
        if (state.queueFinished) reconcilePlayback(state, now);
      }
      addRoomActivity(state.activities, { type: 'request', time: now, memberId: username, trackTitle: track.title });
      if (bridge) addXenoRecord(state, 'xenoRequests', { requestId: bridge.requestId, track: xenoTrack(track) });
    } else if (data.action === 'remove') {
      if (!state.queue.some(track => track.id === data.trackId)) bad('not-queued', '这首歌已经不在待播列表中。', 404);
      state.queue = state.queue.filter(track => track.id !== data.trackId);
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
      if (state.votes.length >= threshold) skipped = advanceFromVote(row, now, threshold);
    } else if (data.action === 'ended') {
      if (data.currentId !== state.current?.id || (!Object.hasOwn(data, 'playbackVersion') && data.revision !== row.revision)) bad('stale-playback', '歌曲状态已更新。', 409);
      if (!state.playing || !state.current || elapsed(state, now) < (state.current.duration || Infinity)) bad('not-ended', '歌曲尚未播放完毕。', 409);
      const previousId = state.current.id;
      reconcilePlayback(state, now);
      skipped = state.current.id !== previousId;
    } else if (data.action === 'rename') {
      if (typeof data.name !== 'string' || !data.name.trim() || [...data.name.trim()].length > 24) bad('invalid-name', '房间名称需要 1 到 24 个字。');
      state.roomName = data.name.trim();
    } else bad('unknown-action', '未知房间操作。');
    if (await saveCAS(db, row.revision, state)) {
      if (bridge) return { track: xenoTrack(track) };
      const transition = transitionStatus(db, state, online, readiness);
      return { room: snapshot({ revision: row.revision + 1, state }, online, now, transition), skipped };
    }
  }
  bad('room-busy', '房间正在更新，请稍后再试。', 409);
}

export function createHandler({ importPlaylist = providerImport, resolveTrack = providerResolve, checkMembership = providerMembership, fetchLyrics = providerLyrics, fetchArtwork = providerArtwork, searchTracks = providerSearch, loadBilibiliLink = readBilibiliVideo, loadBilibiliTrack = readBilibiliTrack, fetchBilibiliAudio = streamBilibiliAudio, now = () => Date.now(), random = Math.random, resolverCache = new ResolverCache({ now }) } = {}) {
  const clientDiagnostics = createClientDiagnostics({ now });
  // Older stored tracks can pick up authoritative metadata from normal use
  // without a migration or background requests to the music platforms.
  const trackVip = new Map();
  function rememberTrackVip(id, vip) {
    if (typeof vip !== 'boolean') return;
    trackVip.delete(id);
    trackVip.set(id, vip);
    while (trackVip.size > TRACK_VIP_CACHE_LIMIT) trackVip.delete(trackVip.keys().next().value);
  }
  function withTrackVip(track) {
    const vip = track && trackVip.get(track.id);
    return typeof vip === 'boolean' && vip !== track.vip ? { ...track, vip } : track;
  }
  const withPlaylistTrackVip = playlist => Array.isArray(playlist.tracks)
    ? { ...playlist, tracks: playlist.tracks.map(withTrackVip) } : playlist;
  const readPlaylist = async (input, { allowEmpty = false, ...options } = {}) => {
    const playlist = normalizeImportedPlaylist(await importPlaylist(input, options), { allowEmpty });
    for (const track of playlist.tracks) rememberTrackVip(track.id, track.vip);
    return withPlaylistTrackVip(playlist);
  };
  const playlistImports = createPlaylistImportJobs({ readPlaylist, now });
  const openingPlaylistReads = new Map();
  async function refreshImportedPlaylist(db, session, id, callerSignal) {
    const { username, sidHash } = session;
    const row = await readImportedPlaylist(db, username, id);
    if (!row.refresh_on_open) return { playlist: savedPlaylist(row) };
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
    const imported = await pending.catch(() => null);
    const maxTracks = row.platform === 'qq' ? MAX_QQ_IMPORT_TRACKS : MAX_IMPORT_TRACKS;
    const minimum = imported && Math.max(savedPlaylist(row).tracks?.length || 0, Math.min(imported.total, maxTracks));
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
  const sharingByRoom = new WeakMap();
  const joinsByRoom = new WeakMap();
  const bilibiliMedia = new Map();

  function issueBilibiliMedia(playback, session, track, offer) {
    const time = now();
    const expiresAt = Math.min(playback.expiresAt || time + 30 * 60_000, session.expiresAt);
    for (const [key, item] of bilibiliMedia) if (item.expiresAt <= time) bilibiliMedia.delete(key);
    const handle = randomToken().slice(0, 32);
    const { url, ...metadata } = playback;
    bilibiliMedia.set(handle, { sidHash: session.sidHash, url, referer: bilibiliVideoURL(track.sourceId), expiresAt, trackId: track.id, offer });
    while (bilibiliMedia.size > 512) bilibiliMedia.delete(bilibiliMedia.keys().next().value);
    return { ...metadata, source: 'bilibili-media', mediaPath: '/api/bilibili/media/' + handle, expiresAt };
  }
  let accessConfig;
  let membershipChecks = 0;
  function shareOffers(env, roomProtected) {
    if (!roomProtected || !env.MUSIC_ACCOUNTS || !env.PRESENCE?.isOnline) return null;
    if (!sharingByRoom.has(env.DB)) sharingByRoom.set(env.DB, new Map());
    return sharingByRoom.get(env.DB);
  }

  async function donorStillOnline(env, offers, offer, cookie, time) {
    const { owner, platform } = offer;
    const saved = await env.DB.prepare('SELECT username, expires_at FROM sessions WHERE sid_hash = ?').bind(owner.sidHash).first();
    return saved?.username === owner.username && saved.expires_at > time
      && offers.get(owner.sidHash)?.get(platform) === offer && env.PRESENCE.isOnline(owner.sidHash, time)
      && env.MUSIC_ACCOUNTS.cookie(owner, platform) === cookie;
  }

  function checkOwnMembership(env, offers, owner) {
    if (!offers) return;
    const time = now();
    const mine = offers.get(owner.sidHash) || new Map();
    for (const platform of membershipPlatforms(env)) {
      const cached = mine.get(platform);
      if (cached?.pending || cached?.checkAfter > time || membershipChecks >= MEMBERSHIP_CHECK_LIMIT) continue;
      const cookie = env.MUSIC_ACCOUNTS.cookie(owner, platform);
      if (!cookie) continue;
      if (!offers.has(owner.sidHash) && offers.size >= MAX_SHARING_SESSIONS) {
        const offline = [...offers.keys()].find(sidHash => !env.PRESENCE.isOnline(sidHash, time));
        if (!offline) return;
        stopSharing(offers, offline);
      }
      const offer = cached || { owner, platform, member: false, fingerprint: null };
      offer.pending = true;
      mine.set(platform, offer);
      offers.set(owner.sidHash, mine);
      membershipChecks++;
      void (async () => {
        try {
          const fingerprint = await tokenHash(cookie);
          const member = await checkMembership(platform, cookie, { signal: AbortSignal.timeout(7_000) });
          if (!await donorStillOnline(env, offers, offer, cookie, now())) {
            if (mine.get(platform) === offer && offers.get(owner.sidHash) === mine) stopSharing(offers, owner.sidHash, platform);
            return;
          }
          offer.fingerprint = fingerprint;
          offer.member = member === true;
        } catch { offer.member = false; }
        finally {
          offer.checkAfter = now() + (offer.member ? MEMBER_RECHECK_MS : UNKNOWN_RECHECK_MS);
          offer.pending = false;
          membershipChecks--;
        }
      })();
    }
  }

  function isCurrentTrack(room, track, time) {
    const current = room.state.current;
    return current?.id === track.id
      && !(room.state.playing && current.duration > 0 && elapsed(room.state, time) >= current.duration);
  }

  async function findSharedPlayback(env, offers, names, session, track, quality, request, ownQuality) {
    if (!offers?.size || request.signal.aborted) return null;
    const time = now();
    const donors = onlineOffers(env, offers, names, time)
      .filter(offer => offer.platform === track.platform && offer.owner.sidHash !== session.sidHash);
    if (!donors.length) return null;
    const room = await roomRow(env.DB, time);
    if (!isCurrentTrack(room, track, time)) return null;

    // Bound upstream work even when several people have offered the same service.
    for (let attempt = 0; attempt < 2 && donors.length; attempt++) {
      const [offer] = donors.splice(Math.floor(random() * donors.length), 1);
      const cookie = env.MUSIC_ACCOUNTS.cookie(offer.owner, track.platform);
      if (!cookie || await tokenHash(cookie) !== offer.fingerprint || !await donorStillOnline(env, offers, offer, cookie, now())) continue;
      try {
        const source = await resolverCache.resolve({ sidHash: offer.owner.sidHash, platform: track.platform, trackId: track.id, quality, authFingerprint: offer.fingerprint, signal: request.signal },
          ({ signal }) => resolveTrack(room.state.current, { signal, cookie, quality, allowLossyFallback: true }));
        if (source?.kind !== 'full' || (source.expiresAt != null && source.expiresAt <= now())) continue;
        if (track.platform === 'bilibili' && !betterBilibiliAudio(source.quality, ownQuality)) continue;
        const url = validateAudioUrl(source.url, track.platform);
        return { offer, cookie, playbackVersion: room.state.playbackVersion, playback: {
          url, kind: 'full', quality: source.quality, expiresAt: source.expiresAt,
          requestedQuality: source.requestedQuality, qualityLimited: source.qualityLimited,
          fallbackReason: source.fallbackReason, shared: true,
        } };
      } catch { if (request.signal.aborted) return null; }
    }
    return null;
  }

  async function serializeRoom(db, operation) {
    const pending = (roomMutations.get(db) || Promise.resolve()).catch(() => {}).then(operation);
    roomMutations.set(db, pending);
    try { return await pending; }
    finally { if (roomMutations.get(db) === pending) roomMutations.delete(db); }
  }

  async function onlineRoom(env, names, time) {
    const online = await members(env, names, time);
    if (!joinsByRoom.has(env.DB)) joinsByRoom.set(env.DB, { entries: [], visits: new WeakSet(), names: new Set() });
    const feed = joinsByRoom.get(env.DB);
    for (const { id } of online.members) {
      const visit = online.visits.get(id);
      if (visit ? feed.visits.has(visit) : feed.names.has(id)) continue;
      if (visit) feed.visits.add(visit);
      addRoomActivity(feed.entries, { type: 'join', time: visit?.time ?? time, memberId: id });
    }
    feed.names = new Set(online.members.map(member => member.id));
    return { ...online, joins: feed.entries };
  }

  function roomSnapshot(env, names) {
    return serializeRoom(env.DB, async () => {
      const time = now();
      const online = await onlineRoom(env, names, time);
      return readRoom(env.DB, online, now, readinessByRoom);
    });
  }
  let searchCount = 0;
  async function handle(request, env, { directXenoBridge = false } = {}) {
    const receivedAt = now();
    const timedJson = (value, status = 200, headers = {}) => json({ ...value, serverReceivedAt: receivedAt, serverTime: now() }, status, headers);
    try {
      const url = new URL(request.url);
      const path = url.pathname.replace(/\/$/, '');
      if (!env.DB) bad('database-unavailable', '音乐库正在准备，请稍后再试。', 503);
      const time = now();
      if (isXenoBridgePath(path)) {
        authorizeXenoBridge(request, env, directXenoBridge && path === url.pathname);
        if (path === '/api/xeno/events' && request.method === 'GET') return json(await xenoVoteEvents(env.DB, url.searchParams, time));
        if (path === '/api/xeno/playing' && request.method === 'GET') return json(await xenoPlayback(env.DB, now));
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
        if (path === '/api/xeno/request' && request.method === 'POST') {
          const data = await body(request, 1024, { checkOrigin: false });
          const { trackId, requestId } = data;
          if (typeof trackId !== 'string' || !/^(?:netease:\d{1,24}|qq:[A-Za-z0-9]{1,40})$/.test(trackId)
            || typeof requestId !== 'string' || !XENO_REQUEST_ID.test(requestId)) bad('invalid-song-request', '点歌编号无效。');
          const result = await serializeRoom(env.DB, async () => {
            const time = now();
            if (request.signal.aborted) bad('request-cancelled', '点歌请求已取消。', 499);
            if (env.SESSION_CACHE) await env.DB.refreshAuthRevision?.();
            const online = await onlineRoom(env, await allowedNames(env), time);
            const track = xenoSearchCatalog.get(env.DB, trackId, time);
            return mutateRoom(env.DB, 'Xeno', online, { action: 'enqueue', trackId }, time, null, readinessByRoom, withTrackVip, { bridge: { track, requestId } });
          });
          return json(result);
        }
        bad('method-not-allowed', '不支持这个请求。', 405);
      }
      const entryCode = env.ROOM_ENTRY_CODE;
      const roomProtected = entryCode !== undefined;
      if (roomProtected) {
        const signingKey = env.ROOM_ACCESS_SIGNING_KEY;
        const signingKeyValid = typeof signingKey === 'string' && ROOM_ACCESS_SIGNING_KEY_PATTERN.test(signingKey);
        if (typeof entryCode !== 'string' || !ROOM_ENTRY_CODE_PATTERN.test(entryCode)
          || (!signingKeyValid && (entryCode.length < 24 || signingKey !== undefined))) {
          bad('room-access-unavailable', '房间入口暂时不可用，请联系房间主人。', 503);
        }
        if (accessConfig?.code !== entryCode || accessConfig.signingKey !== signingKey) {
          accessConfig = { code: entryCode, signingKey, credentials: roomAccessKey(entryCode, signingKey) };
        }
        const { credentials } = accessConfig;
        if (path === '/api/room/access' && request.method === 'POST') {
          const cookie = await unlockRoom(request, url.origin, time, env, credentials);
          return timedJson({ unlocked: true }, 200, { 'set-cookie': cookie });
        }
        if (!await hasRoomAccess(request, url.origin, time, credentials)) {
          if (path === '/api/session' && request.method === 'GET') {
            return timedJson({ user: null, whitelist: [], roomAccessRequired: true });
          }
          bad('room-access-required', '请先输入房间口令。', 401);
        }
      }
      if (env.SESSION_CACHE) await env.DB.refreshAuthRevision?.();
      const names = await allowedNames(env);
      const offers = shareOffers(env, roomProtected);
      if (path === '/api/register' && request.method === 'POST') {
        const data = await body(request);
        const wanted = cleanName(data.username);
        if (!wanted) bad('invalid-username', `名字需要 1 到 ${NAME_MAX} 个字。`, 400);
        const { registered, retired } = await nameRegistry(env.DB);
        if (names.includes(wanted) || retired.has(wanted)) bad('username-taken', '这个名字已经有人用了，换一个吧。', 409);
        if (registered.size >= MAX_ACCOUNTS) bad('registry-full', '可注册的名字已满，请联系房间主人。', 409);
        const previousClient = clientCookieToken(request);
        const clientToken = /^[a-f0-9]{64}$/.test(previousClient) ? previousClient : randomToken();
        const clientHash = await tokenHash(`client:${clientToken}`);
        const throttle = await env.DB.prepare('SELECT last_registered_at FROM registration_throttle WHERE client_hash = ?').bind(clientHash).first();
        if (throttle && time - Number(throttle.last_registered_at) < NAME_WINDOW) {
          bad('register-rate-limited', `这台设备 24 小时内只能注册一次，约 ${hoursUntil(time, Number(throttle.last_registered_at))} 小时后再试。`, 429);
        }
        await env.DB.batch([
          env.DB.prepare('INSERT INTO user_accounts (username, created_at, last_renamed_at) VALUES (?, ?, 0)').bind(wanted, time),
          env.DB.prepare('INSERT INTO registration_throttle (client_hash, last_registered_at) VALUES (?, ?) ON CONFLICT(client_hash) DO UPDATE SET last_registered_at = excluded.last_registered_at').bind(clientHash, time),
        ]);
        return timedJson({ username: wanted }, 200, { 'set-cookie': clientCookieValue(request, clientToken, env) });
      }
      if (path === '/api/session' && request.method === 'GET') {
        const session = await authenticate(request, env, time, { required: false, names, revisionChecked: true });
        const profile = session ? await env.DB.prepare('SELECT avatar_json FROM user_profiles WHERE username = ?').bind(session.username).first() : null;
        return timedJson({ user: session ? { username: session.username, avatar: profile ? parseJSON(profile.avatar_json, null) : null } : null, whitelist: session?.allowedNames ?? names });
      }
      if (path === '/api/login' && request.method === 'POST') {
        const data = await body(request);
        const username = typeof data.username === 'string' ? data.username.trim() : '';
        if (!names.includes(username)) bad('not-whitelisted', '没有找到这个名字，请先注册，或检查有没有输入正确。', 403);
        const previous = cookieToken(request, env);
        const previousHash = /^[a-f0-9]{64}$/.test(previous) ? await tokenHash(previous) : null;
        if (previousHash) {
          const sidHash = previousHash;
          stopSharing(offers, sidHash);
          resolverCache.invalidate(sidHash);
          searchCatalog.clear(sidHash);
          activeSearches.get(sidHash)?.abort();
          await env.MUSIC_ACCOUNTS?.clearSession({ sidHash });
          await env.DB.prepare('DELETE FROM sessions WHERE sid_hash = ?').bind(sidHash).run();
        }
        const token = randomToken();
        const sidHash = await tokenHash(token);
        await env.DB.batch([
          env.DB.prepare('INSERT INTO sessions (sid_hash, username, expires_at, last_seen) VALUES (?, ?, ?, ?)').bind(sidHash, username, time + SESSION_AGE, time),
          env.DB.prepare('INSERT OR IGNORE INTO user_library (username, favorites_json, history_json) VALUES (?, ?, ?)').bind(username, '[]', '[]'),
          env.DB.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(time),
        ]);
        env.PRESENCE?.touch({ sidHash, username, expiresAt: time + SESSION_AGE }, time);
        if (previousHash) env.PRESENCE?.forget(previousHash);
        return timedJson({ user: { username } }, 200, { 'set-cookie': cookieValue(request, token, SESSION_AGE / 1000, env) });
      }
      const session = await authenticate(request, env, time, { names, revisionChecked: true });
      const { username } = session;
      if (path.startsWith('/api/bilibili/media/') && ['GET', 'HEAD'].includes(request.method)) {
        const handle = path.slice('/api/bilibili/media/'.length);
        const source = /^[a-f0-9]{32}$/.test(handle) ? bilibiliMedia.get(handle) : null;
        if (!source || source.sidHash !== session.sidHash || source.expiresAt <= now()) {
          bad('bilibili-audio-expired', '音频地址已失效，请重新加载。', 404);
        }
        if (source.offer) {
          const offer = source.offer;
          const active = offers?.get(offer.owner.sidHash)?.get('bilibili') === offer && offer.member
            && env.PRESENCE.isOnline(offer.owner.sidHash, now());
          const cookie = active && env.MUSIC_ACCOUNTS.cookie(offer.owner, 'bilibili');
          const room = cookie && await roomRow(env.DB, now());
          if (!room || !isCurrentTrack(room, { id: source.trackId }, now()) || await tokenHash(cookie) !== offer.fingerprint
            || !await donorStillOnline(env, offers, offer, cookie, now())) {
            bad('bilibili-shared-audio-ended', '本次会员音源共享已结束，请重新加载。', 404);
          }
        }
        return await fetchBilibiliAudio(source, request);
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
        if (wanted === username) bad('same-username', '这就是你现在的名字。', 400);
        const { retired } = await nameRegistry(env.DB);
        if (names.includes(wanted) || retired.has(wanted)) bad('username-taken', '这个名字已经有人用了，换一个吧。', 409);
        const account = await env.DB.prepare('SELECT last_renamed_at FROM user_accounts WHERE username = ?').bind(username).first();
        const lastRenamed = Number(account?.last_renamed_at) || 0;
        if (lastRenamed && time - lastRenamed < NAME_WINDOW) {
          bad('rename-rate-limited', `每个账号 24 小时内只能改一次名字，约 ${hoursUntil(time, lastRenamed)} 小时后再试。`, 429);
        }
        await env.DB.batch([
          env.DB.prepare('INSERT INTO retired_names (username, retired_at) VALUES (?, ?) ON CONFLICT(username) DO UPDATE SET retired_at = excluded.retired_at').bind(username, time),
          env.DB.prepare('DELETE FROM user_accounts WHERE username = ?').bind(username),
          env.DB.prepare('INSERT INTO user_accounts (username, created_at, last_renamed_at) VALUES (?, ?, ?) ON CONFLICT(username) DO UPDATE SET last_renamed_at = excluded.last_renamed_at').bind(wanted, time, time),
          env.DB.prepare('UPDATE sessions SET username = ? WHERE username = ?').bind(wanted, username),
          env.DB.prepare('UPDATE user_library SET username = ? WHERE username = ?').bind(wanted, username),
          env.DB.prepare('UPDATE user_playlists SET username = ? WHERE username = ?').bind(wanted, username),
          env.DB.prepare('UPDATE user_profiles SET username = ? WHERE username = ?').bind(wanted, username),
          ...(env.PLAYLIST_IMPORT_JOBS ? [env.DB.prepare('UPDATE playlist_import_jobs SET username = ? WHERE username = ?').bind(wanted, username)] : []),
        ]);
        return timedJson({ user: { username: wanted } });
      }
      const withSharing = room => {
        checkOwnMembership(env, offers, session);
        return roomWithSharing({
          ...room, current: withTrackVip(room.current), queue: room.queue.map(withTrackVip),
        }, env, offers, names, session, now());
      };
      const searchedTrack = trackId => searchCatalog.get(session.sidHash, trackId, now());
      if (path === '/api/logout' && request.method === 'POST') {
        await body(request);
        stopSharing(offers, session.sidHash);
        resolverCache.invalidate(session.sidHash);
        searchCatalog.clear(session.sidHash);
        activeSearches.get(session.sidHash)?.abort();
        await env.MUSIC_ACCOUNTS?.clearSession(session);
        await env.DB.prepare('DELETE FROM sessions WHERE sid_hash = ?').bind(session.sidHash).run();
        env.PRESENCE?.forget(session.sidHash);
        return timedJson({ ok: true }, 200, { 'set-cookie': cookieValue(request, '', 0, env) });
      }
      if (path === '/api/search' && request.method === 'GET') {
        for (const key of ['q', 'platform', 'limit']) if (url.searchParams.getAll(key).length > 1) bad('INVALID_SEARCH_QUERY', '搜索参数重复，请重新搜索。');
        const query = (url.searchParams.get('q') || '').trim();
        if (!query || [...query].length > 80 || /[\u0000-\u001f\u007f-\u009f]/u.test(query)) bad('INVALID_SEARCH_QUERY', '请输入1到80个字的歌名、歌手或专辑。');
        const platform = url.searchParams.get('platform') || 'all';
        if (!['all', ...SEARCH_PLATFORMS].includes(platform)) bad('INVALID_SEARCH_PLATFORM', '请选择全部平台、网易云或QQ音乐。');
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
          const result = await searchTracks(query, { platform, limit, signal: controller.signal });
          if (controller.signal.aborted || activeSearches.get(session.sidHash) !== controller) bad('SEARCH_CANCELLED', '搜索已取消。', 499);
          if (!await authenticate(request, env, now(), { required: false })) { searchCatalog.clear(session.sidHash); bad('unauthorized', '请先输入名字登录。', 401); }
          if (controller.signal.aborted || activeSearches.get(session.sidHash) !== controller) bad('SEARCH_CANCELLED', '搜索已取消。', 499);
          if (!result || !Array.isArray(result.tracks) || !Array.isArray(result.platforms)) bad('INVALID_SEARCH_RESPONSE', '平台暂时没有返回有效搜索结果，请重试。', 502);
          const tracks = [...new Map(result.tracks.map(normalizeTrack).filter(track => track && (platform === 'all' ? MUSIC_PLATFORMS.includes(track.platform) : track.platform === platform)).map(track => [track.id, track])).values()].slice(0, limit * (platform === 'all' ? 2 : 1));
          const platforms = result.platforms.filter(item => item && (platform === 'all' ? MUSIC_PLATFORMS.includes(item.platform) : item.platform === platform)).map(item => ({ platform: item.platform, state: item.state === 'ok' ? 'ok' : 'error', total: Number.isSafeInteger(item.total) && item.total >= 0 ? item.total : null, ...(item.state === 'ok' ? {} : { message: `${searchPlatformNames[item.platform]}暂时搜索失败，可重试或切换平台。` }) }));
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
        return timedJson(env.MUSIC_ACCOUNTS ? await env.MUSIC_ACCOUNTS.status(session, { origin: url.origin }) : {
          accounts: { netease: { connected: false }, qq: { connected: false } }, support: { netease: false, qq: false },
        });
      }
      if (/^\/api\/music-accounts\/netease\/browser-bridge\/(start|complete)$/.test(path) && request.method === 'POST') {
        const data = await body(request);
        const accounts = env.MUSIC_ACCOUNTS;
        if (!accounts) bad('music-login-unavailable', '此运行环境尚未启用平台登录。', 503);
        if (path.endsWith('/start')) return timedJson(await accounts.browserStart(session, { origin: url.origin }));
        const result = await accounts.browserComplete(session, data, { origin: url.origin, signal: request.signal, validateOwner: async () => {
          const latest = await authenticate(request, env, now(), { required: false });
          return latest?.sidHash === session.sidHash;
        } });
        if (result.state === 'authorized') {
          stopSharing(offers, session.sidHash, 'netease');
          resolverCache.invalidate(session.sidHash, 'netease');
        }
        return timedJson(result);
      }
      if (path.startsWith('/api/music-accounts/')) {
        const match = path.match(/^\/api\/music-accounts\/(netease|qq|bilibili)(?:\/(login|poll|cancel))?$/);
        if (!match) bad('invalid-music-account', '音乐账号请求无效。', 400);
        const [, platform, action] = match;
        const data = await body(request);
        const accounts = env.MUSIC_ACCOUNTS;
        if (!accounts) bad('music-login-unavailable', '此运行环境尚未启用平台登录。', 503);
        const loginContext = platform === 'netease' && ['login', 'poll'].includes(action) && (data.ydDeviceToken !== undefined || data.secureCaptcha !== undefined) ? { ydDeviceToken: data.ydDeviceToken, userAgent: request.headers.get('user-agent'), ...(data.secureCaptcha !== undefined ? { secureCaptcha: data.secureCaptcha } : {}) } : undefined;
        const options = { origin: url.origin, signal: request.signal, ...(loginContext ? { loginContext } : {}) };
        if (request.method === 'POST' && action === 'login') {
          resolverCache.invalidate(session.sidHash, platform);
          const userAgent = platform === 'netease' ? request.headers.get('user-agent') : null;
          return timedJson(await accounts.start(session, platform, { ...options, ...(userAgent ? { userAgent } : {}) }));
        }
        if (request.method === 'POST' && ['poll', 'cancel'].includes(action)) {
          if (typeof data.flowId !== 'string' || !/^[a-f0-9-]{36}$/.test(data.flowId)) bad('invalid-music-login-flow', '登录二维码已失效，请重新连接。', 400);
          const result = await accounts[action](session, platform, data.flowId, options);
          if (action === 'poll' && result.state === 'authorized') {
            stopSharing(offers, session.sidHash, platform);
            resolverCache.invalidate(session.sidHash, platform);
          }
          return timedJson(result);
        }
        if (request.method === 'DELETE' && !action) {
          stopSharing(offers, session.sidHash, platform);
          resolverCache.invalidate(session.sidHash, platform);
          return timedJson(await accounts.disconnect(session, platform));
        }
        bad('method-not-allowed', '不支持这个音乐账号操作。', 405);
      }
      if (path === '/api/bootstrap' && request.method === 'GET') {
        const [room, playlists, own, profile] = await Promise.all([roomSnapshot(env, names), listPlaylists(env.DB, username), library(env.DB, username), env.DB.prepare('SELECT avatar_json FROM user_profiles WHERE username = ?').bind(username).first()]);
        return timedJson({
          user: { username, avatar: profile ? parseJSON(profile.avatar_json, null) : null },
          room: withSharing(room), playlists: playlists.map(withPlaylistTrackVip),
          favorites: own.favorites.map(withTrackVip), history: own.history.map(withTrackVip), serverTime: time,
        });
      }
      if (path === '/api/room' && request.method === 'GET') {
        return timedJson({ user: { username }, room: withSharing(await roomSnapshot(env, names)), serverTime: time });
      }
      if (path === '/api/room' && request.method === 'POST') {
        const data = await body(request);
        // One writer per process avoids a burst of listeners exhausting CAS
        // retries. CAS still protects against an external writer. Recheck the
        // session and presence when this operation actually reaches the queue.
        const result = await serializeRoom(env.DB, async () => {
          const currentTime = now();
          const currentSession = await authenticate(request, env, currentTime);
          const online = await onlineRoom(env, names, currentTime);
          if (data.action === 'ready') {
            const report = { currentId: data.currentId, playbackVersion: data.playbackVersion, sidHash: currentSession.sidHash };
            return { room: await readRoom(env.DB, online, now, readinessByRoom, report), skipped: false };
          }
          return mutateRoom(env.DB, currentSession.username, online, data, currentTime, searchedTrack, readinessByRoom, withTrackVip, { recordXenoVotes: xenoBridgeConfigured(env) });
        });
        return timedJson({ ...result, room: withSharing(result.room) });
      }
      if (path === '/api/playlists' && request.method === 'GET') return timedJson({ playlists: (await listPlaylists(env.DB, username)).map(withPlaylistTrackVip) });
      if (path === '/api/playlists' && request.method === 'POST') {
        const result = await createCustomPlaylist(env.DB, session, await body(request), now());
        return timedJson({ playlist: withPlaylistTrackVip(result.playlist) }, result.created ? 201 : 200);
      }
      if (path === '/api/playlists/import' && request.method === 'GET') {
        const jobs = env.PLAYLIST_IMPORT_JOBS ? await playlistImports.list(env.DB, username) : [];
        return timedJson({ jobs });
      }
      if (path === '/api/playlists/import' && request.method === 'POST') {
        const data = await body(request);
        if (typeof data.url !== 'string' || data.url.length > 3000 || !data.url.trim()) bad('invalid-playlist', '请粘贴网易云或 QQ 音乐歌单链接。');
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
        const result = await refreshImportedPlaylist(env.DB, session, decodeURIComponent(playlistRefreshPath[1]), request.signal);
        return timedJson({ ...result, playlist: withPlaylistTrackVip(result.playlist) });
      }
      const playlistTracksPath = /^\/api\/playlists\/([^/]+)\/tracks$/.exec(path);
      if (playlistTracksPath && ['POST', 'DELETE'].includes(request.method)) {
        const { trackId } = await body(request);
        const id = decodeURIComponent(playlistTracksPath[1]);
        const readTrack = async id => {
          const source = await knownTrack(env.DB, username, id, time, async trackId => {
            const candidate = searchedTrack(trackId);
            if (candidate?.platform !== 'bilibili') return candidate;
            const cookie = await env.MUSIC_ACCOUNTS?.cookie(session, 'bilibili');
            return loadBilibiliTrack(candidate.sourceId, { signal: request.signal, cookie });
          });
          const track = normalizeTrack(source);
          if (track?.id !== id || (track.platform === 'bilibili' && !track.duration)) {
            bad('invalid-provider-response', '没有收到有效的歌曲信息，请重新搜索。', 502);
          }
          rememberTrackVip(track.id, track.vip);
          return withTrackVip(track);
        };
        const playlist = await editCustomPlaylist(env.DB, session, id, trackId, { remove: request.method === 'DELETE', readTrack, now });
        return timedJson({ playlist: withPlaylistTrackVip(playlist) });
      }
      const playlistPath = /^\/api\/playlists\/([^/]+)$/.exec(path);
      if (playlistPath && request.method === 'PATCH') {
        const { refreshOnOpen } = await body(request);
        if (typeof refreshOnOpen !== 'boolean') bad('invalid-playlist-refresh', '请选择是否在打开歌单时更新。');
        const playlist = await setPlaylistRefresh(env.DB, session, decodeURIComponent(playlistPath[1]), refreshOnOpen, now());
        return timedJson({ playlist: withPlaylistTrackVip(playlist) });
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
        const owner = await authenticate(request, env, now());
        const favorites = await mutateLibrary(env.DB, owner.username, 'favorites',
          list => list.some(item => item.id === track.id) ? list : [track, ...list].slice(0, 500));
        return timedJson({ track, favorites });
      }
      if (path === '/api/favorites' && request.method === 'POST') {
        const data = await body(request);
        const track = withTrackVip(await knownTrack(env.DB, username, data.trackId, time, searchedTrack));
        const favorites = await mutateLibrary(env.DB, username, 'favorites', list => list.some(item => item.id === track.id) ? list.filter(item => item.id !== track.id) : [track, ...list].slice(0, 500));
        return timedJson({ favorites });
      }
      if (path === '/api/history' && request.method === 'POST') {
        const data = await body(request);
        const track = withTrackVip(await knownTrack(env.DB, username, data.trackId, time, searchedTrack));
        const history = await mutateLibrary(env.DB, username, 'history', list => [track, ...list.filter(item => item.id !== track.id)].slice(0, 100));
        return timedJson({ history });
      }
      if (path === '/api/resolve' && request.method === 'GET') {
        if (url.searchParams.getAll('quality').length > 1) bad('INVALID_AUDIO_QUALITY', '请选择有效的音质。');
        const quality = parseRequestedQuality(url.searchParams.get('quality') ?? undefined);
        const metadataOnly = url.searchParams.get('metadata') === '1';
        const trackId = url.searchParams.get('trackId');
        const track = (metadataOnly && searchedTrack(trackId)) || await knownTrack(env.DB, username, trackId, time, searchedTrack);
        if (metadataOnly && track.platform !== 'bilibili') bad('INVALID_AUDIO_METADATA', '此音质查询仅适用于 B 站视频。');
        const shareAllowed = !metadataOnly && url.searchParams.get('preview') !== '1';
        const accountCookie = () => env.MUSIC_ACCOUNTS ? env.MUSIC_ACCOUNTS.cookie(session, track.platform) : track.platform === 'netease' ? env.NETEASE_MUSIC_COOKIE : track.platform === 'qq' ? env.QQ_MUSIC_COOKIE : undefined;
        const cookie = await accountCookie();
        const authFingerprint = await tokenHash(cookie || 'anonymous');
        let playback, ownError;
        try {
          playback = await resolverCache.resolve({ sidHash: session.sidHash, platform: track.platform, trackId: track.id, quality, authFingerprint, signal: request.signal },
            ({ signal }) => resolveTrack(track, {
              signal, cookie, quality, allowLossyFallback: true,
              onTrackVip: vip => rememberTrackVip(track.id, vip),
            }));
        } catch (error) {
          if (!shareAllowed || !offers?.size || error?.code !== 'AUDIO_UNAVAILABLE' || error.status !== 422) throw error;
          ownError = error;
        }
        const bilibiliUpgrade = track.platform === 'bilibili' && ['auto', 'hires', 'lossless', 'high'].includes(quality) && playback?.quality?.level !== 'hires';
        const shared = shareAllowed && (!playback || ['preview', 'unknown', 'client-check'].includes(playback.kind) || bilibiliUpgrade)
          ? await findSharedPlayback(env, offers, session.allowedNames ?? names, session, track, quality, request, playback?.quality) : null;
        const validDonor = shared && await donorStillOnline(env, offers, shared.offer, shared.cookie, now());
        if (!await authenticate(request, env, now(), { required: false })) {
          resolverCache.invalidate(session.sidHash);
          bad('unauthorized', '请先输入名字登录。', 401);
        }
        if (session.expiresAt <= now() || await tokenHash((await accountCookie()) || 'anonymous') !== authFingerprint) {
          resolverCache.invalidate(session.sidHash, track.platform);
          bad('RESOLVE_AUTH_CHANGED', '音乐账号已更改，请重新加载音源。', 409);
        }
        if (validDonor) {
          const currentTime = now();
          const room = await roomRow(env.DB, currentTime);
          const { offer, playbackVersion } = shared;
          const current = isCurrentTrack(room, track, now()) && room.state.playbackVersion === playbackVersion;
          const validOffer = offer.member && offers.get(offer.owner.sidHash)?.get(track.platform) === offer
            && env.PRESENCE.isOnline(offer.owner.sidHash, now()) && env.MUSIC_ACCOUNTS.cookie(offer.owner, track.platform) === shared.cookie;
          if (current && validOffer && !request.signal.aborted && (shared.playback.expiresAt == null || shared.playback.expiresAt > now())) {
            return timedJson(track.platform === 'bilibili' ? issueBilibiliMedia(shared.playback, session, track, offer) : shared.playback);
          }
        }
        if (ownError) throw ownError;
        if (metadataOnly) return timedJson({ quality: playback.quality ?? null });
        return timedJson(track.platform === 'bilibili' ? issueBilibiliMedia(playback, session, track) : playback);
      }
      if (path === '/api/lyrics' && request.method === 'GET') {
        const track = await knownTrack(env.DB, username, url.searchParams.get('trackId'), time, searchedTrack);
        return timedJson(await fetchLyrics(track, { signal: request.signal }));
      }
      if (path === '/api/artwork' && request.method === 'GET') {
        const track = await knownTrack(env.DB, username, url.searchParams.get('trackId'), time, searchedTrack);
        const artwork = await fetchArtwork(track, { signal: request.signal });
        return new Response(artwork.bytes, { headers: { 'content-type': artwork.contentType, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox" } });
      }
      bad('not-found', '没有这个接口。', 404);
    } catch (error) {
      if (error instanceof ApiError) return timedJson({ error: { code: error.code, message: error.message } }, error.status);
      if (error?.name === 'ProviderError') return timedJson({ error: { code: error.code || 'provider-unavailable', message: error.publicMessage || error.message || '音乐平台暂时无法访问。' } }, Number(error.status) || 502);
      if (error?.name === 'MusicAccountError') return timedJson({ error: { code: error.code, message: error.publicMessage } }, Number(error.status) || 502);
      console.error('Tongpin API request failed:', error?.name || 'Error');
      return timedJson({ error: { code: 'service-unavailable', message: '服务暂时不可用，请稍后再试。' } }, 503);
    }
  }
  handle.startPlaylistImports = playlistImports.start;
  handle.stopPlaylistImports = playlistImports.stop;
  return handle;
}

export const handleApi = createHandler();
