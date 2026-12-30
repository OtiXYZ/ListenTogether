import { catalogSource, searchPlatforms, KUGOU_SOURCE_ID, kugouStreamURL, kugouLinkHash } from './catalog-sources.js';
import { appPath, appURL } from './app-path.js';
import { PlaybackDiagnostics } from './playback-diagnostics.js';
import { ServerClock } from './playback-sync.js';
import { resolveQQPublicSource } from './qq-public-source.js';
import { ListeningReportsRecorder } from './listening-reports-recorder.js';
import { AccountListeningTime } from './listening-stats.js';
import { usesRoomPool } from './room-playback.js';

/** Browser state adapter. Music metadata is fetched here; audio bytes never are. */
export const CATALOG = [];
export const MEMBERS = [];

function supportedPlatform(platform) {
  return Boolean(catalogSource(platform)) || ['netease', 'qq', 'bilibili'].includes(platform);
}

export const voteThreshold = (count = MEMBERS.length) => Math.floor(Math.max(1, Number(count) || 1) / 2) + 1;
export function formatTime(seconds) {
  const value = Number.isFinite(Number(seconds)) ? Math.max(0, Math.floor(Number(seconds))) : 0;
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
}

const activityDate = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'long', timeZone: 'Asia/Shanghai' });

export function formatRoomActivityTime(timestamp, now = Date.now()) {
  if (timestamp < now) {
    const date = activityDate.format(timestamp);
    if (date !== activityDate.format(now)) return date;
  }
  const elapsed = now - timestamp;
  if (elapsed <= 30_000) return '现在';
  const elapsedMinutes = elapsed / 60_000;
  if (elapsedMinutes < 60) return `${Math.min(59, Math.round(elapsedMinutes))}分钟前`;

  const hours = Math.floor(elapsedMinutes / 60);
  const minutes = Math.floor(elapsedMinutes) % 60;
  return minutes ? `${hours}小时${minutes}分钟前` : `${hours}小时前`;
}

export function formatRoomActivity(entry, now = Date.now()) {
  const date = new Date(entry?.time);
  const timestamp = date.getTime();
  if (entry?.time == null || !Number.isFinite(timestamp)) return null;
  const { type } = entry;
  const memberId = type === 'skip' ? null : entry.memberId;
  let description;
  if (type === 'request') description = `点了《${entry.trackTitle || '歌曲'}》`;
  else if (type === 'join') description = '加入了房间';
  else if (type === 'skip') description = '发起了切歌投票';
  else return null;
  return { type, memberId, actor: type === 'skip' ? '' : memberId || '有人', description, time: formatRoomActivityTime(timestamp, now), dateTime: date.toISOString() };
}

const clone = value => JSON.parse(JSON.stringify(value));
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const PREF_KEY = 'tongpin-player-preferences-v1';
const LOCAL_ROOM_PAUSE_KEY = 'tongpin.local-room-pause.v1';
const SESSION_VOLUME_KEY = 'tongpin-session-volume-v1';
const LISTENING_STATS_KEY = 'tongpin-listening-stats-v1:';
const LEGACY_LISTENING_TIME_KEY = 'tongpin-listened-seconds:';
const listeningSeconds = value => Number.isFinite(value) && value >= 0 ? value : 0;
const DEFAULT_VOLUME = .65;
const PLAYLIST_OPEN_TIMEOUT = 14_000;
const ROOM_SYNC_GRACE_MS = 5_000;
const ROOM_ENTRY_RETRY_MS = 200;
const transientSyncFailure = error => !error.status || error.status >= 500 || error.status === 429 || error.code === 'INVALID_RESPONSE';
const ROOM_NETWORK_SAMPLE_MAX_AGE = 45_000;
// Two recent round trips well below the solo-only 200 ms start lead.
// Include server work and browser scheduling in the measured time.
const SOLO_READY_RTT_MS = 120;
const SOLO_READY_SAMPLE_AGE_MS = 12_000;
const browserStorage = (name = 'localStorage') => { try { return globalThis[name] ?? null; } catch { return null; } };
const browserSessionStorage = () => typeof window === 'undefined' ? null : browserStorage('sessionStorage');
const storedVolume = value => Number.isFinite(value) ? clamp(value, 0, 1) : null;
const pendingPlaylistImport = job => job.status === 'queued' || job.status === 'running';
const scopedPlaybackRequest = /^\/api\/(?:bootstrap|room|room\/source-sharing|room-recaps|room-playlists|room-suggestions|room-readiness|music-page|resolve|artwork|lyrics|versions|favorites(?:\/bilibili)?|history)(?:\?|$)/;

export function soloDeviceId(storage, navigation = globalThis.performance) {
  const key = 'tongpin-solo-output-device';
  try {
    storage ??= globalThis.sessionStorage;
    const saved = storage?.getItem(key);
    if (navigation?.getEntriesByType('navigation')[0]?.type === 'reload' && /^[a-f0-9]{32}$/.test(saved)) return saved;
  } catch { /* Tabbing and private mode can restrict session storage. */ }
  const id = [...globalThis.crypto.getRandomValues(new Uint8Array(16))].map(value => value.toString(16).padStart(2, '0')).join('');
  try { storage?.setItem(key, id); } catch { /* This document still has its own identifier. */ }
  return id;
}
const unavailableRoom = error => error?.code === 'space-room-unavailable';
const inactivePlaybackSpace = error => error?.code === 'space-active-elsewhere';
const privateRoomId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function readPlayerPreferences(storage, key = PREF_KEY) {
  try {
    const value = JSON.parse(storage?.getItem(key) || 'null');
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch { /* A denied or damaged browser store must not prevent listening. */ }
  return {};
}

export function clearSessionVolume(storage = browserSessionStorage()) {
  try { storage?.removeItem(SESSION_VOLUME_KEY); }
  catch { /* Optional playback session storage. */ }
}

export function latestPlaylistImportResult(jobs) {
  return jobs.find(job => job.status === 'succeeded' || job.status === 'failed');
}

export function playlistImportSummary(jobs = [], { includeResult = true } = {}) {
  const pending = jobs.filter(pendingPlaylistImport);
  const latest = includeResult ? latestPlaylistImportResult(jobs) : null;
  const lines = pending.slice(0, 3).map(job => {
    const name = job.name ? `《${job.name}》` : '歌单';
    if (job.status === 'queued') return `${name}等待导入`;
    const progress = job.total > 0 ? ` · ${job.imported || 0} / ${job.total} 首` : '';
    return `正在导入${name}${progress}`;
  });
  if (pending.length > 3) lines.push(`另有 ${pending.length - 3} 个导入任务`);
  if (latest) {
    const name = latest.name ? `《${latest.name}》` : '歌单';
    if (latest.status === 'succeeded') {
      const count = latest.partial && latest.total > latest.imported ? `${latest.imported} / ${latest.total}` : latest.imported;
      lines.push(`已导入${name} · ${count} 首${latest.partial ? '，部分曲目未能读取' : ''}`);
    } else {
      const reason = typeof latest.error === 'string' ? latest.error : latest.error?.message;
      lines.push(`${name}导入失败 · ${reason || '请确认分享链接仍可打开后重试。'}`);
    }
  }
  return lines.join('\n');
}

export const BILIBILI_PLAYLIST_ID = 'bilibili-favorites';

export function canRefreshPlaylist(playlist) {
  return ['netease', 'qq', 'kugou'].includes(playlist?.platform);
}

export const PLAYLIST_REFRESH_FALLBACK = '暂时无法更新，显示上次保存的歌单。';

export function libraryPlaylists(state) {
  return [
    { id: BILIBILI_PLAYLIST_ID, name: '收藏的 B 站视频', platform: 'bilibili', tracks: state.bilibiliVideos || [] },
    ...state.playlists,
  ];
}

export class ApiError extends Error {
  constructor(message, { code = 'REQUEST_FAILED', status = 0, cause, playback } = {}) {
    super(message, { cause });
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    if (playback && typeof playback === 'object') this.playback = playback;
  }
}

// A preload belongs to the requested queue entry, which may not yet be current.
export function checkedKugouURL(resolved, trackId) {
  const url = kugouStreamURL(resolved?.url, { account: resolved?.accountSource === true, lossless: resolved?.accountSource === true
    && resolved.quality?.format === 'flac' && resolved.quality.lossless === true });
  if (!url || resolved.source !== 'kugou' || resolved.kind !== 'full' || resolved.preview
    || Object.hasOwn(resolved, 'mediaPath') || typeof trackId !== 'string'
    || !trackId.startsWith('kugou:') || !KUGOU_SOURCE_ID.test(trackId.slice('kugou:'.length))
    || (resolved.resolvedPlatform != null && resolved.resolvedPlatform !== 'kugou')
    || (resolved.resolvedTrackId != null && resolved.resolvedTrackId !== trackId)
    || resolved.trackId !== trackId) {
    throw new ApiError('酷狗音乐未返回这首歌的有效完整音源。', { code: 'INVALID_AUDIO_URL' });
  }
  return url;
}

/** Same-origin JSON only. A resolve response contains a CDN URL, never audio. */
export async function apiRequest(path, { method = 'GET', body, signal, keepalive = false, roomNetwork, fetchImpl = globalThis.fetch } = {}) {
  if (!path.startsWith('/api/')) throw new ApiError('无效的请求地址。', { code: 'INVALID_PATH' });
  // The API requires JSON even for body-less mutations such as logout/DELETE.
  if (!['GET', 'HEAD'].includes(method.toUpperCase()) && body === undefined) body = {};
  let response;
  try {
    response = await fetchImpl(appPath(path), {
      method,
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(roomNetwork ? { 'X-Tongpin-Room-Network': roomNetwork } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      cache: 'no-store',
      ...(keepalive ? { keepalive: true } : {}),
      signal,
    });
  } catch (cause) {
    if (cause?.name === 'AbortError') throw cause;
    throw new ApiError('连接暂时中断，请稍后重试。', { code: 'NETWORK_ERROR', cause });
  }
  let data;
  try { data = await response.json(); }
  catch {
    throw new ApiError(response.status === 401 ? '登录已过期，请重新登录。' : '服务器暂时没有返回可用数据。', {
      code: response.status === 401 ? 'UNAUTHORIZED' : 'INVALID_RESPONSE', status: response.status,
    });
  }
  if (!response.ok) {
    const nested = data?.error && typeof data.error === 'object' ? data.error : {};
    throw new ApiError(nested.message || data?.message || (typeof data?.error === 'string' ? data.error : '操作没有完成，请稍后重试。'), {
      code: nested.code || data?.code || (response.status === 401 ? 'UNAUTHORIZED' : 'REQUEST_FAILED'), status: response.status,
      playback: nested.playback,
    });
  }
  return data;
}

export class RoomClient {
  constructor({
    onError, fetchImpl = globalThis.fetch, storage = browserStorage(),
    sessionStorage = browserSessionStorage(), clock = Date.now,
    monotonicClock, pollInterval = 2000, heartbeatInterval = 15_000, requestTimeout = 10_000,
    eventSourceFactory = typeof globalThis.EventSource === 'function' ? url => new EventSource(url) : null,
    eventTarget = typeof window !== 'undefined' ? window : null,
    visibilityTarget = typeof document !== 'undefined' ? document : null,
    resolvePublicQQ = resolveQQPublicSource, diagnostics, soloFirst = false, deviceId = null, syncListeningStats = false,
  } = {}) {
    this._diagnostics = diagnostics === undefined ? new PlaybackDiagnostics({ fetchImpl, storage, sessionStorage, clock, monotonicClock, eventTarget, visibilityTarget }) : diagnostics;
    this._fetch = fetchImpl;
    this._storage = storage;
    this._sessionStorage = sessionStorage;
    this._clock = clock;
    this._monotonicClock = monotonicClock || (clock === Date.now && globalThis.performance ? () => performance.now() : clock);
    this._serverClock = new ServerClock({ wallNow: clock, monotonicNow: this._monotonicClock });
    this._onError = onError;
    this._pollInterval = pollInterval;
    this._heartbeatInterval = heartbeatInterval;
    this._requestTimeout = requestTimeout;
    this._eventSourceFactory = eventSourceFactory;
    this._eventTarget = eventTarget;
    this._visibilityTarget = visibilityTarget;
    this._resolvePublicQQ = resolvePublicQQ;
    this._soloFirst = soloFirst;
    this._soloListenVersion = 0;
    this._historyWrite = null;
    this._favoriteWrite = null;
    this._favoriteRead = 0;
    this._favoritesDirty = false;
    this._favoriteChannel = null;
    this._deviceId = deviceId;
    this._syncListeningStats = syncListeningStats;
    this._joinedRoom = null;
    this._localRoomPaused = false;
    this._localSoloPaused = false;
    this._scopeChanging = false;
    this._scopeSuspended = false;
    this._scopeGeneration = 0;
    this._scopeRequests = new Set();
    this._listeners = new Set();
    this._playbackListeners = new Set();
    this._room = { revision: -1, roomName: '把日子慢慢听', current: null, queue: [], playing: false, position: 0, updatedAt: this._clock(), votes: [], members: [], threshold: 1 };
    this._library = { playlists: [], favorites: [], history: [] };
    this._playlistVersion = 0;
    this._playlistRefreshSequence = 0;
    this._user = null;
    this._listeningUsername = null;
    this._savedListeningSeconds = 0;
    this._pendingListeningSeconds = 0;
    this._pendingListeningWith = new Map();
    if (syncListeningStats) this.listeningReports = new ListeningReportsRecorder(
      (path, options) => this._request(path, options), () => this._serverClock.now());
    this._accountListening = new AccountListeningTime({
      request: (path, options) => apiRequest(path, { ...options, fetchImpl: this._fetch }),
      storage, now: () => this._serverClock.now(), clock,
      onChange: () => { if (this._active) this._emit(); },
    });
    this._view = 'queue';
    this._avatar = null;
    this._roomServerTime = -Infinity;
    this._requestSequence = 0;
    this._audioPosition = null;
    this._connected = false;
    this._lastRoomConfirmation = -Infinity;
    this._roomConfirmations = 0;
    this._syncDeadline = 0;
    this._syncTimer = null;
    this._lastPollError = '';
    this._timer = null;
    this._polling = null;
    this._transport = null;
    this._generation = 0;
    this._active = false;
    this._requests = new Set();
    this._searchTracks = new Map();
    this._searchController = null;
    this._searchSequence = 0;
    this._playlistImportWatch = null;
    this._playlistOpening = null;
    this._playlistOpenFailed = false;
    this._stream = null;
    this._streamOpen = false;
    this._nextStreamAttemptAt = 0;
    this._streamFailures = 0;
    this._lastPollAt = -Infinity;
    this._resetRoomNetwork();
    this._resume = event => {
      if (!this._active) return;
      if (event?.type === 'online' && !this._connected) {
        this._cancelPoll();
        // A background player still needs a fresh room state, but must not
        // reactivate a superseded device or scope.
        if (this._visibilityTarget?.hidden && this._user && this._room.playing) {
          this._poll(true);
          return;
        }
      }
      if (this._visibilityTarget?.hidden) return;
      this._poll(true, { reactivate: true });
      void this._pollPlaylistImports();
    };
    this._saveListeningOnHide = () => {
      if (this._visibilityTarget?.hidden) {
        this._resetRoomNetwork();
        this._saveListeningTime();
        void this.listeningReports?.flush(true);
        void this._accountListening.sync({ force: true, keepalive: true });
      }
    };
    this._offline = () => {
      if (!this._active) return;
      this._cancelPoll();
      this._closeStream();
      this._loseRoomSync('OFFLINE');
    };
    const preferences = readPlayerPreferences(storage);
    const session = readPlayerPreferences(sessionStorage, SESSION_VOLUME_KEY);
    this._defaultVolume = storedVolume(preferences.volume) ?? DEFAULT_VOLUME;
    this._volume = storedVolume(session.volume) ?? this._defaultVolume;
    this._muted = preferences.muted === true;
    this._showVolumeSlider = preferences.showVolumeSlider === true;
    this._showDockGradient = preferences.showDockGradient !== false;
    this._lastAudibleVolume = this._volume || storedVolume(session.lastAudibleVolume) || DEFAULT_VOLUME;
  }

  subscribe(listener) {
    if (typeof listener !== 'function') throw new TypeError('A listener function is required.');
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }

  subscribePlayback(listener) {
    this._playbackListeners.add(listener);
    return () => this._playbackListeners.delete(listener);
  }

  reportDiagnostic(type, data) {
    try {
      const timeline = type === 'user-action' || type === 'room-sync' || type.startsWith('sse-');
      this._diagnostics?.record(type, timeline ? { ...this._diagnosticPosition(), ...data } : data);
    } catch { /* Diagnostics never interrupt playback. */ }
  }

  _diagnosticPosition() {
    return { revision: this._room.revision, playbackVersion: this._room.playbackVersion,
      hidden: Boolean(this._visibilityTarget?.hidden) };
  }

  async submitPlaybackFeedback(media = {}) {
    if (!this._user || !this._diagnostics?.submitFeedback) throw new Error('暂时无法发送反馈');
    return this._diagnostics.submitFeedback({
      ...media,
      trackId: this._room.current?.id,
      expectedPosition: this.getExpectedPosition(),
      revision: this._room.revision,
      playbackVersion: this._room.playbackVersion,
      playing: Boolean(this._room.playing),
      connected: this._connected,
    });
  }

  clearPlaybackFeedback() {
    this._diagnostics?.clearFeedback?.();
  }

  _emit() {
    for (const listener of this._playbackListeners) listener(this.getPlaybackState());
    for (const listener of this._listeners) listener(this.getState());
  }
  _persistPreferences(changes) {
    try {
      const saved = readPlayerPreferences(this._storage);
      this._storage?.setItem(PREF_KEY, JSON.stringify({ volume: DEFAULT_VOLUME, muted: false, ...saved, ...changes }));
    } catch { /* Optional device-local preferences. */ }
  }

  _persistSessionVolume() {
    try {
      this._sessionStorage?.setItem(SESSION_VOLUME_KEY, JSON.stringify({
        volume: this._volume,
        lastAudibleVolume: this._lastAudibleVolume,
      }));
    } catch { /* Keep the current slider value in memory when storage is unavailable. */ }
  }

  getExpectedPosition() {
    const room = this._room;
    if (!room.current) return 0;
    const advance = room.playing ? Math.max(0, (this._serverClock.now() - room.updatedAt) / 1000) : 0;
    return clamp(Number(room.position || 0) + advance, 0, Number(room.current.duration) || Infinity);
  }

  _needsSoloTakeover() {
    return this._room.soloOutput === 'remote'
      || Boolean(this._deviceId && this._room.soloOutput === 'idle' && this._room.playing);
  }

  /** Audio synchronization samples this without copying the music library. */
  getPlaybackState() {
    const room = this._room;
    const observing = this._needsSoloTakeover();
    const startAt = Number.isFinite(room.startAt) ? room.startAt : null;
    return clone({
      recordingSources: this._recordingSources === true,
      serverNow: this._serverClock.now(),
      currentId: observing ? null : room.current?.id ?? null,
      playbackScope: this._soloFirst && !this._joinedRoom ? 'solo' : 'room',
      initialPosition: observing ? null : room.position,
      soloOutput: this._soloFirst && !this._joinedRoom ? room.soloOutput : undefined,
      gaplessFrom: room.gaplessFrom,
      soloFinishedNaturally: !observing && !this._joinedRoom && room.soloFinishedNaturally === true,
      current: observing ? null : room.current,
      queue: !observing && room.queue.length ? [room.queue[0].id] : [],
      nextDuration: observing ? null : room.queue[0]?.duration,
      repeatOne: room.playbackOrder?.repeat === 'one',
      sleepAfterTrack: room.sleepAfterTrack === true,
      playing: !observing && Boolean(room.playing),
      transition: observing ? null : room.transition || null,
      startAt,
      startInMs: startAt === null ? 0 : Math.max(0, startAt - this._serverClock.now()),
      volume: this._volume,
      muted: this._muted,
      user: this._user ? { username: this._user.username } : null,
      revision: room.revision,
      playbackVersion: Number.isFinite(room.playbackVersion) ? room.playbackVersion : null,
      members: (room.members || []).map(({ id }) => ({ id })),
      sourceCoverage: room.sourceCoverage || null,
      sourceSharing: room.sourceSharing || null,
      connected: this._connected,
      recoveringSync: this._recoveringSync(),
      awaitingSync: !this._connected && Number.isFinite(this._lastRoomConfirmation),
      clockTrusted: this._serverClock.trusted,
      clockSampleExpired: this._serverClock.sampleExpired,
      // Mute this output as soon as Pause is requested, even behind a seek.
      // The hold is temporary and never changes the saved local-room setting.
      localRoomPaused: this._localRoomPaused || this._localSoloPaused || Boolean(this._transportBatch()?.pause),
      joinedRoomId: this._joinedRoom?.id ?? null,
      scopeChanging: this._scopeChanging,
      scopeVersion: this._scopeGeneration,
    });
  }

  getState() {
    // Keep the server snapshot for version checks, but only show this device's player.
    const observing = this._needsSoloTakeover();
    const room = observing ? {
      ...this._room, current: null, queue: [], playing: false, transition: null, startAt: null,
      playbackOrder: null, sleepAfterTrack: false, soloFinishedNaturally: false,
    } : this._room;
    const transport = this._transportBatch();
    const serverNow = this._serverClock.now();
    const startAt = Number.isFinite(room.startAt) ? room.startAt : null;
    const startInMs = startAt === null ? 0 : Math.max(0, startAt - serverNow);
    const expectedPosition = observing ? 0 : this.getExpectedPosition();
    const sample = this._audioPosition;
    const elapsed = !observing && !room.transition && !startInMs && sample && room.current?.id && sample.trackId === room.current.id && sample.active
      ? sample.seconds : expectedPosition;
    return clone({
      kugouDiscovery: this._kugouDiscovery === true,
      recordingSources: this._recordingSources === true,
      currentId: room.current?.id ?? null,
      current: room.current,
      queue: room.queue.map(track => track.id),
      queueVip: room.queue.filter(track => track.vip === true).map(track => track.id),
      playing: Boolean(room.playing),
      transition: room.transition || null,
      startAt,
      startInMs,
      elapsed,
      // The shared clock remains authoritative for sync and future seeks.
      // UI progress stays at the last sample actually observed on this output.
      outputElapsed: observing ? 0
        : room.transition || startInMs || sample?.trackId !== room.current?.id ? 0 : sample?.observed ?? 0,
      expectedPosition,
      volume: this._volume,
      muted: this._muted,
      defaultVolume: this._defaultVolume,
      showVolumeSlider: this._showVolumeSlider,
      showDockGradient: this._showDockGradient,
      listenedSeconds: this._syncListeningStats ? this._accountListening.totalSeconds : this._savedListeningSeconds + this._pendingListeningSeconds,
      votes: room.votes || [],
      lastVoteSkip: room.lastVoteSkip || null,
      reactions: room.reactions || null,
      liked: this._library.favorites.map(track => track.id),
      bilibiliVideos: this._library.favorites.filter(track => track.platform === 'bilibili'),
      history: this._library.history.map(track => track.id),
      soloListenVersion: this._soloListenVersion,
      requestedBy: Object.fromEntries([room.current, ...room.queue, ...(room.roomPlayback?.pool || [])].filter(Boolean).map(track => [track.id, track.requestedBy])),
      view: this._view,
      roomName: room.roomName || '把日子慢慢听',
      roomDescription: '把喜欢的歌，放给同频的人听。',
      user: this._user ? { ...this._user, avatar: this._avatar } : null,
      playlists: this._library.playlists,
      playlistImports: this._playlistImportWatch?.jobs || [],
      playlistOpening: Boolean(this._playlistOpening),
      playlistOpenFailed: this._playlistOpenFailed,
      revision: room.revision,
      playbackVersion: Number.isFinite(room.playbackVersion) ? room.playbackVersion : null,
      threshold: room.threshold || voteThreshold(room.members?.length),
      members: room.members || [],
      readiness: room.readiness || null,
      activities: Array.isArray(room.activities) ? room.activities : [],
      serverNow,
      sourceCoverage: room.sourceCoverage || null,
      sourceSharing: room.sourceSharing || null,
      connected: this._connected,
      recoveringSync: this._recoveringSync(),
      awaitingSync: !this._connected && Number.isFinite(this._lastRoomConfirmation),
      localRoomPaused: this._localRoomPaused,
      localSoloPaused: this._localSoloPaused,
      playPending: Boolean(!room.playing && transport?.play),
      pausePending: Boolean(transport?.pause),
      playbackScope: this._soloFirst && !this._joinedRoom ? 'solo' : 'room',
      soloOutput: room.soloOutput || 'idle',
      soloNeedsTakeover: observing,
      joinedRoom: this._joinedRoom,
      roomJoined: !this._soloFirst || this._joinedRoom !== null,
      scopeChanging: this._scopeChanging,
      scopeVersion: this._scopeGeneration,
      roomPlaylists: this._joinedRoom && Array.isArray(room.roomPlaylists) ? room.roomPlaylists : null,
      lastRoomPlaylistId: this._joinedRoom ? room.lastRoomPlaylistId ?? null : null,
      recapRevision: this._joinedRoom && Number.isSafeInteger(room.recapRevision) ? room.recapRevision : null,
      recentPlayed: this._joinedRoom && Array.isArray(room.recentPlayed) ? room.recentPlayed : [],
      roomPlayback: this._soloFirst && !this._joinedRoom ? null : room.roomPlayback || null,
      playbackOrder: this._soloFirst && !this._joinedRoom ? room.playbackOrder || null : null,
      soloFinishedNaturally: this._soloFirst && !this._joinedRoom && room.soloFinishedNaturally === true,
      sleepAfterTrack: this._soloFirst && !this._joinedRoom && room.sleepAfterTrack === true,
    });
  }

  /** The controller supplies observed media time; this never advances the room. */
  setAudioPosition(seconds, { trackId, active = true } = {}) {
    if (trackId !== this._room.current?.id || !Number.isFinite(seconds)) return;
    const position = Math.max(0, seconds);
    const previous = this._audioPosition?.trackId === trackId ? this._audioPosition.observed : 0;
    this._audioPosition = { trackId, seconds: position, active, observed: active ? position : previous };
  }

  _setListeningUser(username) {
    if (username === this._listeningUsername) {
      if (this._syncListeningStats && username && this._accountListening.username !== username) {
        this._accountListening.setUser(username, this._savedListeningSeconds + this._pendingListeningSeconds);
        this._accountListening.tick();
      }
      return;
    }
    this._saveListeningTime();
    this.listeningReports?.reset(username);
    this._listeningUsername = username;
    this._savedListeningSeconds = username ? this._readListeningStats().totalSeconds : 0;
    this._pendingListeningSeconds = 0;
    this._pendingListeningWith.clear();
    this._accountListening.setUser(this._syncListeningStats ? username : null, this._savedListeningSeconds);
    if (username) this._accountListening.tick();
  }

  _readListeningStats() {
    try {
      const username = this._listeningUsername;
      const stats = JSON.parse(this._storage?.getItem(LISTENING_STATS_KEY + username) || 'null');
      const total = stats?.totalSeconds ?? Number(this._storage?.getItem(LEGACY_LISTENING_TIME_KEY + username));
      const members = stats?.withMembers;
      return {
        totalSeconds: listeningSeconds(total),
        withMembers: new Map(Object.entries(members && typeof members === 'object' && !Array.isArray(members) ? members : {})
          .filter(([, seconds]) => listeningSeconds(seconds) > 0)),
      };
    } catch { return { totalSeconds: 0, withMembers: new Map() }; }
  }

  _saveListeningTime() {
    if (!this._storage || !this._listeningUsername || this._pendingListeningSeconds <= 0) return false;
    const stats = this._readListeningStats();
    stats.totalSeconds += this._pendingListeningSeconds;
    for (const [member, seconds] of this._pendingListeningWith) {
      stats.withMembers.set(member, (stats.withMembers.get(member) || 0) + seconds);
    }
    try {
      this._storage.setItem(LISTENING_STATS_KEY + this._listeningUsername, JSON.stringify({
        totalSeconds: stats.totalSeconds,
        withMembers: Object.fromEntries(stats.withMembers),
      }));
      this._savedListeningSeconds = stats.totalSeconds;
      this._pendingListeningSeconds = 0;
      this._pendingListeningWith.clear();
      return true;
    } catch { return false; }
  }

  addListeningTime(seconds, members = []) {
    if (!this._active || !this._listeningUsername || !Number.isFinite(seconds) || seconds <= 0) return;
    this._pendingListeningSeconds += seconds;
    this._accountListening.record(seconds);
    for (const member of members) {
      if (member && member !== this._listeningUsername) {
        this._pendingListeningWith.set(member, (this._pendingListeningWith.get(member) || 0) + seconds);
      }
    }
    if (this._pendingListeningSeconds >= 15) this._saveListeningTime();
  }

  async readQQBadges(ids, signal) {
    const { tracks } = await this._request('/api/qq/track-vip', { method: 'POST', body: { ids }, signal }, 6000);
    if (!Array.isArray(tracks) || signal?.aborted) return [];
    const corrections = new Set(tracks.filter(row => row?.vip === true && ids.includes(row.id)).map(row => row.id));
    if (corrections.size) {
      // CATALOG is rebuilt on room updates. Correct the source copies as well,
      // including the same song saved in favorites or a second playlist.
      const mark = list => {
        for (const track of list) if (track?.platform === 'qq' && corrections.has(track.id)) track.vip = true;
      };
      mark(CATALOG);
      mark(this._library.favorites);
      mark(this._library.history);
      for (const playlist of this._library.playlists) mark(playlist.tracks || []);
    }
    return tracks;
  }

  _rebuildCatalog() {
    // Imported/favorite copies can be older than the room's current requester metadata.
    const tracks = [...this._searchTracks.values(), ...this._library.favorites, ...this._library.history,
      ...this._library.playlists.flatMap(playlist => playlist.tracks || []),
      this._room.current, ...this._room.queue, ...(this._room.roomPlayback?.pool || [])].filter(Boolean);
    const unique = new Map();
    for (const track of tracks) {
      if (typeof track.id !== 'string') continue;
      // A stale playlist/room copy must not erase an explicit QQ membership label.
      const previousVip = unique.get(track.id)?.vip;
      const vip = track.platform === 'qq' && previousVip === true ? true : track.vip ?? previousVip;
      unique.set(track.id, clone(typeof vip === 'boolean' ? { ...track, vip } : track));
    }
    CATALOG.splice(0, CATALOG.length, ...unique.values());
    MEMBERS.splice(0, MEMBERS.length, ...(this._room.members || []).map(member => ({
      ...member,
      id: member.id || member.username || member.name,
      name: member.name || member.username || member.id,
      initials: member.initials || String(member.name || member.id || '').slice(0, 1),
      color: member.color || '#94a99c',
    })));
  }

  _canApplyRoom(room, serverTime) {
    if (!room || !Number.isFinite(room.revision) || room.revision < this._room.revision) return false;
    if (Number.isFinite(room.playbackVersion) && Number.isFinite(this._room.playbackVersion) && room.playbackVersion < this._room.playbackVersion) return false;
    if (room.revision === this._room.revision && room.reactions?.run === this._room.reactions?.run
      && room.reactions?.sequence < this._room.reactions?.sequence) return false;
    return !(room.revision === this._room.revision && Number.isFinite(serverTime) && serverTime < this._roomServerTime);
  }

  _applyRoom(room, serverTime, { libraryChanged = false } = {}) {
    if (!this._canApplyRoom(room, serverTime)) return false;
    const previousCatalog = JSON.stringify([this._room.current || null, this._room.queue || [], this._room.members || [], this._room.roomPlayback?.pool || []]);
    const nextCatalog = JSON.stringify([room.current || null, room.queue || [], room.members || [], room.roomPlayback?.pool || []]);
    const trackChanged = room.current?.id !== this._room.current?.id || room.playbackVersion !== this._room.playbackVersion;
    if (room.revision !== this._room.revision || trackChanged || room.playing !== this._room.playing) this.reportDiagnostic('room-state', { trackId: room.current?.id, playing: Boolean(room.playing), revision: room.revision, playbackVersion: room.playbackVersion, startAt: room.startAt, expectedPosition: room.position });
    this._room = clone({ ...room, queue: room.queue || [], members: room.members || [], votes: room.votes || [] });
    // An unrelated read can still show paused while this output is starting.
    // Do not release a local interruption before the play response arrives.
    if (room.soloOutput !== 'local' || (!room.playing && !room.transition && !this._transportBatch()?.play)) {
      this._localSoloPaused = false;
    }
    const ownMember = this._room.members.find(member => member.id === this._user?.username);
    if (ownMember) { this._avatar = ownMember.avatar || null; if (this._user) this._user.avatar = this._avatar; }
    if (Number.isFinite(serverTime)) this._roomServerTime = serverTime;
    if (this._joinedRoom && typeof room.roomName === 'string') this._joinedRoom.name = room.roomName;
    if (trackChanged) this._audioPosition = null;
    if (libraryChanged || previousCatalog !== nextCatalog) this._rebuildCatalog();
    return true;
  }

  playbackPath(path) {
    if (!this._soloFirst) return path;
    const [pathname, query = ''] = path.split('?');
    const search = new URLSearchParams(query);
    search.set('space', this._joinedRoom ? 'room' : 'solo');
    if (this._joinedRoom) search.set('roomId', this._joinedRoom.id);
    else {
      search.delete('roomId');
      if (this._deviceId) {
        search.set('device', this._deviceId);
        search.set('independent', '1');
      }
    }
    return `${pathname}?${search}`;
  }

  _validatePlaybackScope(data) {
    if (!this._soloFirst) return;
    const expectedScope = this._joinedRoom ? 'room' : 'solo';
    const expectedRoomId = this._joinedRoom?.id;
    if (data?.playbackScope !== expectedScope || data.roomId !== expectedRoomId) {
      throw new ApiError('服务器没有返回当前播放空间的数据。', { code: 'INVALID_RESPONSE' });
    }
  }

  _resetRoomNetwork() {
    this._fastSoloReads = [];
    this._roomNetworkGeneration = (this._roomNetworkGeneration ?? 0) + 1;
    this._roomNetwork = null;
    this._roomNetworkReported = null;
    this._roomNetworkPending = null;
    this._roomNetworkSampleAt = -Infinity;
    this._roomNetworkServerTime = -Infinity;
  }

  _sampleRoomNetwork(data, receivedAt, elapsed) {
    const { serverReceivedAt, serverTime } = data;
    if (!Number.isFinite(serverReceivedAt) || !Number.isFinite(serverTime) || serverTime <= this._roomNetworkServerTime) return;
    const serverWork = serverTime - serverReceivedAt;
    const delay = elapsed - serverWork;
    if (serverWork < 0 || !Number.isFinite(delay) || delay < -5) return;
    this._roomNetworkServerTime = serverTime;
    this._roomNetworkSampleAt = receivedAt;
    const level = delay >= 450 ? 'weak' : delay <= 250 ? 'normal' : null;
    const pending = this._roomNetworkPending;
    if (!level || level === this._roomNetwork) this._roomNetworkPending = null;
    else if (pending?.level === level && receivedAt - pending.at <= ROOM_NETWORK_SAMPLE_MAX_AGE) {
      this._roomNetwork = level;
      this._roomNetworkPending = null;
    } else this._roomNetworkPending = { level, at: receivedAt };
  }

  async _request(path, options, timeout = this._requestTimeout) {
    const generation = this._generation;
    const scoped = this._soloFirst && (scopedPlaybackRequest.test(path)
      || (path === '/api/kugou/library' && options?.body?.action === 'view')
      || (path.startsWith('/api/playlists') && options?.body?.trackId));
    const scopeGeneration = this._scopeGeneration;
    const current = () => generation === this._generation && (!scoped || scopeGeneration === this._scopeGeneration);
    const staleRequest = cause => new ApiError(generation !== this._generation ? '登录状态已更新，请重试。' : '播放环境已更新，请重试。', { code: 'SESSION_CHANGED', cause });
    const sequence = ++this._requestSequence;
    const sent = this._serverClock.begin();
    const measureRoomNetwork = scoped && this._joinedRoom && this._user && path === '/api/room'
      && (options?.method ?? 'GET') === 'GET' && !this._visibilityTarget?.hidden;
    if (measureRoomNetwork && sent.monotonicTime - this._roomNetworkSampleAt > ROOM_NETWORK_SAMPLE_MAX_AGE) this._resetRoomNetwork();
    const roomNetworkGeneration = this._roomNetworkGeneration;
    const roomNetwork = measureRoomNetwork ? this._roomNetwork : null;
    let roomResponseAt;
    const send = this._fetch;
    const fetchImpl = measureRoomNetwork ? async (url, init) => {
      const response = await send(url, init);
      roomResponseAt = this._monotonicClock();
      return response;
    } : send;
    const resolveQuery = path.startsWith('/api/resolve?') ? new URLSearchParams(path.slice('/api/resolve?'.length)) : null;
    const action = resolveQuery ? 'resolve' : path === '/api/bootstrap' ? 'bootstrap' : path === '/api/room' && !options?.method ? 'room-read' : 'request';
    // Attribute a late result to the playback version that initiated it.
    // Never record the request body, URL or credentials.
    const playbackRequest = resolveQuery || path === '/api/room' ? this._diagnosticPosition() : {};
    const resolveFields = resolveQuery ? {
      trackId: resolveQuery.get('trackId'),
      requestedQuality: resolveQuery.get('quality'),
    } : {};
    const controller = new AbortController();
    const callerSignal = options?.signal;
    const abort = () => controller.abort();
    if (callerSignal?.aborted) abort();
    callerSignal?.addEventListener('abort', abort, { once: true });
    this._requests.add(controller);
    if (scoped) this._scopeRequests.add(controller);
    let timedOut = false;
    const timer = timeout > 0 ? setTimeout(() => { timedOut = true; controller.abort(); }, timeout) : null;
    timer?.unref?.();
    try {
      const requestPath = scoped ? this.playbackPath(path) : path;
      const observe = scoped && path === '/api/room' && options?.observe;
      const data = await apiRequest(observe ? `${requestPath}&observe=1` : requestPath, { ...options, roomNetwork, signal: controller.signal, fetchImpl });
      if (!current()) throw staleRequest();
      if (controller.signal.aborted) throw new DOMException('请求已取消。', 'AbortError');
      if (path === '/api/room' || path === '/api/bootstrap') this._validatePlaybackScope(data);
      if (scoped && !this._joinedRoom && path === '/api/room' && roomNetworkGeneration === this._roomNetworkGeneration) {
        const now = this._monotonicClock();
        if (data.room?.soloOutput === 'local' && now >= sent.monotonicTime
          && now - sent.monotonicTime <= SOLO_READY_RTT_MS && !this._visibilityTarget?.hidden) {
          this._fastSoloReads = [...this._fastSoloReads.slice(-1), now];
        } else this._fastSoloReads = [];
      }
      if (measureRoomNetwork && roomNetworkGeneration === this._roomNetworkGeneration
        && !this._visibilityTarget?.hidden && Number.isFinite(data.room?.revision)) {
        if (roomNetwork) this._roomNetworkReported = roomNetwork;
        // An SSE snapshot may arrive first. That affects playback ordering, but
        // the authenticated HTTP exchange still measures this room's transport.
        this._sampleRoomNetwork(data, roomResponseAt, roomResponseAt - sent.monotonicTime);
      }
      // Catalog and media requests use different paths and cannot steer the room clock.
      if ((path === '/api/room' || path === '/api/bootstrap') && data?.serverTime > this._roomServerTime
        && this._canApplyRoom(data.room, data.serverTime)) {
        const previouslyTrusted = this._serverClock.trusted;
        const observed = this._serverClock.observe(sent, data, sequence);
        const clockTrusted = this._serverClock.trusted;
        if (previouslyTrusted !== clockTrusted) {
          this.reportDiagnostic('clock-sample', {
            action: observed ? 'accepted' : 'held', rtt: this._monotonicClock() - sent.monotonicTime,
            clockOffset: this._serverClock.offset, clockTrusted,
            serverWorkMs: Number.isFinite(data.serverReceivedAt) ? data.serverTime - data.serverReceivedAt : undefined,
          });
        }
      }
      if (!['request', 'room-read'].includes(action) || (path === '/api/room' && options?.method)) {
        this.reportDiagnostic('http-result', { action, ...playbackRequest, ...resolveFields, rtt: this._monotonicClock() - sent.monotonicTime, status: 200 });
      }
      return data;
    } catch (cause) {
      if (!current()) throw staleRequest(cause);
      if (!this._joinedRoom && path === '/api/room') this._fastSoloReads = [];
      const error = timedOut ? new ApiError('连接超时，请稍后重试。', { code: 'NETWORK_ERROR', cause }) : cause;
      if (error?.name !== 'AbortError') {
        // Failed preflight never reaches /resolve. Label the platform without
        // recording the requested track, private page or the previous song.
        const kugouPlay = path === '/api/room' && typeof options?.body?.trackId === 'string'
          && options.body.trackId.startsWith('kugou:')
          && ['play-catalog', 'play-list', 'enqueue', 'select', 'replace-source'].includes(options.body.action);
        this.reportDiagnostic('http-result', {
          action: kugouPlay ? 'kugou-play' : action, ...playbackRequest, ...resolveFields,
          status: error.status || 0, code: error.code,
          resolveStage: error.playback?.resolveStage, platformLogin: error.playback?.platformLogin,
          rtt: this._monotonicClock() - sent.monotonicTime,
        });
      }
      throw error;
    } finally {
      clearTimeout(timer);
      callerSignal?.removeEventListener('abort', abort);
      this._requests.delete(controller);
      if (scoped) this._scopeRequests.delete(controller);
    }
  }

  async connect({ retry = false } = {}) {
    this.disconnect();
    this._active = true;
    try { this._diagnostics?.start(); } catch { /* Diagnostics availability must not block a room connection. */ }
    this._serverClock.reset();
    this._roomServerTime = -Infinity;
    this._room = { revision: -1, current: null, queue: [], votes: [], members: [], playing: false, position: 0, updatedAt: this._serverClock.now() };
    this._user = null;
    this._avatar = null;
    this._library = { playlists: [], favorites: [], history: [] };
    this._audioPosition = null;
    this._view = 'queue';
    this._rebuildCatalog();
    this._nextStreamAttemptAt = 0;
    this._streamFailures = 0;
    const generation = this._generation;
    try {
      let data;
      try {
        data = await this._request('/api/bootstrap');
      } catch (error) {
        if (!retry || generation !== this._generation || (error.code !== 'NETWORK_ERROR' && !(error.status >= 500))) throw error;
        data = await this._request('/api/bootstrap');
      }
      if (generation !== this._generation) return this.getState();
      this._applyBootstrap(data);
      this._openStream();
      this._emit();
      return this.getState();
    } catch (error) {
      if (generation === this._generation) this._handleFailure(error);
      throw error;
    } finally {
      if (generation === this._generation && this._active) {
        this._eventTarget?.addEventListener('online', this._resume);
        this._eventTarget?.addEventListener('pageshow', this._resume);
        this._eventTarget?.addEventListener('offline', this._offline);
        this._visibilityTarget?.addEventListener('visibilitychange', this._resume);
        this._visibilityTarget?.addEventListener('visibilitychange', this._saveListeningOnHide);
        if (this._pollInterval > 0) {
          this._timer = setInterval(() => this._poll(), this._pollInterval);
          this._timer?.unref?.();
        }
      }
    }
  }

  async roomLobby(signal) {
    const { rooms } = await this._requestSpace('/api/spaces?lobby=1', { signal });
    if (!Array.isArray(rooms) || !rooms.every(room => typeof room?.id === 'string' && privateRoomId.test(room.id)
      && typeof room.name === 'string' && typeof room.requiresCode === 'boolean'
      && Number.isSafeInteger(room.onlineCount) && room.onlineCount >= 0)) {
      throw new ApiError('服务端暂不支持房间大厅。', { code: 'INVALID_RESPONSE' });
    }
    return rooms;
  }
  createRoom({ name, code } = {}) { return this._changeSpace({ action: 'create', name, code, listed: true }); }
  joinRoom(code, expectedRoomId) {
    return this._changeSpace({ action: 'join', code, ...(expectedRoomId ? { expectedRoomId } : {}) });
  }
  resumeRoom() {
    if (this._joinedRoom && !this._scopeSuspended && this._room.revision >= 0) return Promise.resolve(this.getState());
    return this._changeSpace();
  }
  leaveRoom() { return this._changeSpace({ action: 'leave' }); }
  goSolo() { return this._changeSpace(null); }

  _persistLocalRoomPause() {
    try {
      if (this._localRoomPaused) this._sessionStorage?.setItem(LOCAL_ROOM_PAUSE_KEY, JSON.stringify({
        user: this._user.username, roomId: this._joinedRoom.id,
      }));
      else this._sessionStorage?.removeItem(LOCAL_ROOM_PAUSE_KEY);
    } catch { /* The in-memory choice still applies to this page. */ }
  }

  clearLocalRoomPause() {
    this._localRoomPaused = false;
    this._persistLocalRoomPause();
  }

  pauseLocalRoom() {
    if (!this._active || !this._user || !this._joinedRoom || this._scopeChanging || this._localRoomPaused) return false;
    this._localRoomPaused = true;
    this._persistLocalRoomPause();
    this.reportDiagnostic('user-action', { action: 'pause-local-room', trackId: this._room.current?.id });
    this._emit();
    return true;
  }

  // No network write is safe while the latest playback version is unknown.
  // Only stop this output, and never infer a resume from connectivity alone.
  pauseDuringSync() {
    return !this._connected && this.pauseLocalOutput();
  }

  pauseLocalOutput() {
    if (!this._active || !this._user || this._scopeChanging || this._scopeSuspended
      || !(this._room.playing || this._room.transition || this._transportBatch()?.play)) return false;
    if (this._joinedRoom) return this.pauseLocalRoom();
    if (!this._soloFirst || this._room.soloOutput !== 'local' || this._localSoloPaused) return false;
    this._localSoloPaused = true;
    this.reportDiagnostic('user-action', { action: 'pause-local-solo', trackId: this._room.current?.id });
    this._emit();
    return true;
  }

  resumeLocalSolo() {
    if (!this._localSoloPaused || !this._connected || this._scopeChanging || this._needsSoloTakeover()) return false;
    this._localSoloPaused = false;
    this.reportDiagnostic('user-action', { action: 'resume-local-solo', trackId: this._room.current?.id });
    this._emit();
    return true;
  }

  async followRoom() {
    if (!this._active || !this._localRoomPaused || !this._joinedRoom || this._scopeChanging) return false;
    const scope = this._scopeGeneration;
    const lastConfirmation = this._roomConfirmations;
    await this.refresh();
    if (!this._active || scope !== this._scopeGeneration || !this._localRoomPaused) return false;
    if (!this._connected || this._roomConfirmations === lastConfirmation) {
      throw new ApiError('暂时读不到房间最新进度，连接恢复后再跟回。', { code: 'ROOM_OFFLINE' });
    }
    this.clearLocalRoomPause();
    this.reportDiagnostic('user-action', { action: 'follow-room', trackId: this._room.current?.id });
    this._emit();
    return true;
  }

  async _requestSpace(path, options) {
    const generation = this._generation;
    const scopeGeneration = this._scopeGeneration;
    const username = this._user?.username;
    const current = () => generation === this._generation && scopeGeneration === this._scopeGeneration;
    const began = this._monotonicClock();
    try { return await this._request(path, options); }
    catch (error) {
      // Joining already succeeded. A connection reset can lose just the
      // opening snapshot. Spend only what remains of the first request's
      // budget on one passive read, never taking over another active tab.
      let repeated = false;
      const remaining = () => this._requestTimeout - (this._monotonicClock() - began);
      if (path === '/api/room' && !options?.method && this._joinedRoom && error.code === 'NETWORK_ERROR'
        && current() && (this._requestTimeout <= 0 || remaining() > ROOM_ENTRY_RETRY_MS)) {
        await new Promise(resolve => setTimeout(resolve, ROOM_ENTRY_RETRY_MS));
        if (!current()) throw new ApiError('播放环境已更新，请重试。', { code: 'SESSION_CHANGED' });
        const budget = remaining();
        if (this._requestTimeout > 0 && budget <= 0) throw error;
        repeated = true;
        try { return await this._request(path, { observe: true }, budget); }
        catch (retryError) { error = retryError; }
      }
      if (error.status !== 401) throw error;
      // A room request can fail before the browser's session read sees the
      // same state. Confirm the account before treating the failure as logout.
      const session = await this._request('/api/session?space=solo').catch(() => null);
      if (!current()) {
        throw new ApiError('登录或播放环境已更新，请重试。', { code: 'SESSION_CHANGED' });
      }
      if (session?.user === null || (session?.user?.username && session.user.username !== username)) throw error;
      if (!repeated && path === '/api/room' && session?.user?.username === username) {
        // Only retry the read. Creating or joining a room is never replayed.
        try { return await this._request(path, options); }
        catch (retryError) { if (retryError.status !== 401) throw retryError; }
      }
      throw new ApiError('暂时无法切换房间，请再试一次。', { code: 'SPACE_AUTH_RETRY', status: 409, cause: error });
    }
  }

  async _changeSpace(action) {
    if (!this._soloFirst || !this._active || !this._user) throw new ApiError('请先登录。', { code: 'AUTH_REQUIRED' });
    if (this._spaceOperation || this._scopeChanging) throw new ApiError('正在切换播放环境，请稍候。', { code: 'SPACE_BUSY' });
    const generation = this._generation;
    const operation = (async () => {
      const destination = this._deviceId ? `/api/spaces?device=${this._deviceId}` : '/api/spaces';
      const data = action === null ? { room: null }
        : await this._requestSpace(destination, action ? { method: 'POST', body: action } : undefined);
      if (generation !== this._generation) throw new ApiError('登录状态已更新，请重试。', { code: 'SESSION_CHANGED' });
      const room = data?.room;
      if (room !== null && (typeof room?.id !== 'string' || !privateRoomId.test(room.id) || typeof room.name !== 'string')) {
        throw new ApiError('服务器没有返回可用的房间信息。', { code: 'INVALID_RESPONSE' });
      }
      const joined = room && { id: room.id, name: room.name };
      if (room?.requiresCode === false) joined.requiresCode = false;
      return this._loadPlaybackSpace(joined, { restoreLocalPause: action === undefined });
    })();
    this._spaceOperation = operation;
    try { return await operation; }
    catch (error) {
      if (generation === this._generation && error.status === 401) this._handleFailure(error);
      throw error;
    } finally {
      if (this._spaceOperation === operation) this._spaceOperation = null;
    }
  }

  async _loadPlaybackSpace(room, { restoreLocalPause = false } = {}) {
    // Membership alone is not a snapshot. A failed first read can leave
    // the right room ID with the empty startup state until the next poll.
    if (this._joinedRoom?.id === room?.id && !this._scopeSuspended && this._room.revision >= 0) return this.getState();
    const generation = this._generation;
    const scopeGeneration = ++this._scopeGeneration;
    const current = () => generation === this._generation && scopeGeneration === this._scopeGeneration;
    this._saveListeningTime();
    this._closeStream();
    for (const controller of this._scopeRequests) controller.abort();
    this._scopeRequests.clear();
    this._joinedRoom = room;
    this._localSoloPaused = false;
    this._resetRoomNetwork();
    const savedPause = restoreLocalPause && readPlayerPreferences(this._sessionStorage, LOCAL_ROOM_PAUSE_KEY);
    this._localRoomPaused = Boolean(room && savedPause?.roomId === room.id && savedPause?.user === this._user?.username);
    this._persistLocalRoomPause();
    this._resetRoomSync();
    this._scopeChanging = true;
    this._scopeSuspended = false;
    this._polling = null;
    this._connected = false;
    this._lastPollAt = -Infinity;
    this._lastPollError = '';
    this._nextStreamAttemptAt = 0;
    this._streamFailures = 0;
    this._roomServerTime = -Infinity;
    this._serverClock.reset();
    this._room = { revision: -1, current: null, queue: [], votes: [], members: [], playing: false, position: 0, updatedAt: this._serverClock.now() };
    this._audioPosition = null;
    this._rebuildCatalog();
    // Notify the player before loading the new scope, even when both contain the same track ID.
    this._emit();
    try {
      const data = await this._requestSpace('/api/room');
      if (!current()) throw new ApiError('播放环境已更新，请重试。', { code: 'SESSION_CHANGED' });
      this._acceptRoomSnapshot(data);
    } catch (error) {
      if (current() && room && (unavailableRoom(error) || error.code === 'SPACE_AUTH_RETRY')) {
        await this._loadPlaybackSpace(null);
        if (error.code === 'SPACE_AUTH_RETRY') this._onError?.(error);
        throw error;
      }
      if (current()) this._handleFailure(error);
      throw error;
    } finally {
      if (current()) {
        this._scopeChanging = false;
        if (this._connected) this._openStream();
        this._emit();
      }
    }
    return this.getState();
  }

  _suspendPlaybackSpace() {
    ++this._scopeGeneration;
    this._scopeSuspended = true;
    this._resetRoomNetwork();
    this._resetRoomSync();
    this._closeStream();
    for (const controller of this._scopeRequests) controller.abort();
    this._scopeRequests.clear();
    this._polling = null;
    this._connected = false;
    this._emit();
  }

  _recoveringSync() {
    return this._syncDeadline > this._monotonicClock();
  }

  _resetRoomSync() {
    clearTimeout(this._syncTimer);
    this._syncTimer = null;
    this._syncDeadline = 0;
    this._lastRoomConfirmation = -Infinity;
  }

  _loseRoomSync(code, since = this._monotonicClock()) {
    const wasConnected = this._connected;
    this._connected = false;
    // Only keep an established output. A spectator cannot take over another
    // device's solo session just because the network dropped.
    if (wasConnected && this._user && (!this._soloFirst || this._joinedRoom || this._room.soloOutput === 'local')
      && this._room.current && this._room.playing && !this._room.transition
      && !(this._room.startAt > this._serverClock.now()) && !this._scopeChanging && !this._scopeSuspended) {
      this._syncDeadline = since + ROOM_SYNC_GRACE_MS;
      const remaining = this._syncDeadline - this._monotonicClock();
      if (remaining > 0) {
        this._syncTimer = setTimeout(() => {
          this._syncDeadline = 0;
          this._syncTimer = null;
          this._reportRoomSync('expired', code);
          this._emit();
        }, remaining);
        this._syncTimer?.unref?.();
        this._reportRoomSync('recovering', code);
      }
    }
    if (wasConnected) this._emit();
    return this._recoveringSync();
  }

  _reportRoomSync(action, code) {
    this.reportDiagnostic('room-sync', { action, code, trackId: this._room.current?.id,
      revision: this._room.revision, playbackVersion: this._room.playbackVersion, connected: this._connected });
  }

  _confirmRoomSync() {
    const recovered = !this._connected && Number.isFinite(this._lastRoomConfirmation);
    this._resetRoomSync();
    this._connected = true;
    this._lastRoomConfirmation = this._monotonicClock();
    // Use the timestamp for timeouts only. Distinct responses can arrive
    // within the same clock tick, especially on a throttled background tab.
    this._roomConfirmations++;
    this._lastPollError = '';
    if (recovered) this._reportRoomSync('restored');
  }

  _supersededSyncFailure(error, confirmationAtStart) {
    return this._connected && this._roomConfirmations !== confirmationAtStart
      && transientSyncFailure(error) && !inactivePlaybackSpace(error) && !unavailableRoom(error)
      && error.status !== 401 && error.status !== 403;
  }

  _acceptRoomSnapshot(data, { stream = false } = {}) {
    const room = data?.room;
    if (!Number.isFinite(room?.revision)) throw new ApiError('服务器没有返回可用的房间状态。', { code: 'INVALID_RESPONSE' });
    const changed = room.revision > this._room.revision
      || (Number.isFinite(room.playbackVersion) && room.playbackVersion > this._room.playbackVersion);
    const fresh = changed || room.reactions?.sequence > (this._room.reactions?.sequence ?? 0)
      || (Number.isFinite(data.serverTime) && data.serverTime > this._roomServerTime);
    if (!this._canApplyRoom(room, data.serverTime)) return false;
    // A replayed packet cannot extend grace or reconnect the shared timeline.
    if (!fresh && (stream || Number.isFinite(this._lastRoomConfirmation))) {
      if (!stream) this._lastPollAt = this._monotonicClock();
      return false;
    }
    if (data.user?.username && this._user && data.user.username !== this._user.username) this._renameLocalUser(data.user.username);
    this._applyRoom(room, data.serverTime);
    this._confirmRoomSync();
    if (!stream) this._lastPollAt = this._monotonicClock();
    return true;
  }

  _applyBootstrap(data) {
    if (!data?.user?.username || !Number.isFinite(data?.room?.revision)) throw new ApiError('服务器没有返回可用的房间状态。', { code: 'INVALID_RESPONSE' });
    // Older servers omit this flag. Only skip SSE on a declared polling-only host.
    this._kugouDiscovery = data.kugouDiscovery === true;
    this._recordingSources = data.recordingSources === true;
    this._roomEventsSupported = data.roomEvents !== false;
    this._diagnostics?.setFeedbackOwner?.(data.user.username);
    this._setListeningUser(data.user.username);
    this._user = data.user;
    this._avatar = data.user.avatar || null;
    this._library = { playlists: data.playlists || [], favorites: data.favorites || [], history: data.history || [] };
    this._watchFavorites();
    this._applyRoom(data.room, data.serverTime, { libraryChanged: true });
    this._confirmRoomSync();
    this._lastPollAt = this._monotonicClock();
  }

  disconnect() {
    this._saveListeningTime();
    this._accountListening.persist();
    this._accountListening.setUser(null);
    this.listeningReports?.reset(null);
    try { this._diagnostics?.stop(); } catch { /* Session teardown still owns the room and media lifecycle. */ }
    ++this._generation;
    ++this._favoriteRead;
    this._favoriteWrite = null;
    this._favoritesDirty = false;
    try { this._favoriteChannel?.close(); } catch { /* Continue session cleanup. */ }
    this._favoriteChannel = null;
    if (this._soloFirst) ++this._scopeGeneration;
    this._active = false;
    this._transport = null;
    this._joinedRoom = null;
    this._resetRoomNetwork();
    this._localSoloPaused = false;
    this._localRoomPaused = false;
    this._scopeChanging = false;
    this._scopeSuspended = false;
    this._spaceOperation = null;
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
    this._closeStream();
    for (const controller of this._requests) controller.abort();
    this._requests.clear();
    this._scopeRequests.clear();
    ++this._searchSequence;
    this._searchController?.abort();
    this._searchController = null;
    this._searchTracks.clear();
    clearTimeout(this._playlistImportWatch?.timer);
    this._playlistImportWatch = null;
    this._cancelPlaylistOpen();
    this._rebuildCatalog();
    this._polling = null;
    this._connected = false;
    this._resetRoomSync();
    for (const listener of this._playbackListeners) listener(this.getPlaybackState());
    this._eventTarget?.removeEventListener('online', this._resume);
    this._eventTarget?.removeEventListener('pageshow', this._resume);
    this._eventTarget?.removeEventListener('offline', this._offline);
    this._visibilityTarget?.removeEventListener('visibilitychange', this._resume);
    this._visibilityTarget?.removeEventListener('visibilitychange', this._saveListeningOnHide);
  }

  _closeStream() {
    const source = this._stream;
    this._stream = null;
    this._streamOpen = false;
    source?.close();
  }

  async _verifyStreamSession(message) {
    const generation = this._generation;
    const scopeGeneration = this._scopeGeneration;
    const username = this._user?.username;
    this._closeStream();
    // The event stream may still carry a cookie from before a new login.
    const session = await this._request('/api/session?space=solo').catch(() => null);
    if (!this._active || generation !== this._generation || scopeGeneration !== this._scopeGeneration) return;
    if (session?.user === null || (session?.user?.username && session.user.username !== username)) {
      this._handleFailure(new ApiError(message || '登录已过期，请重新登录。', { code: 'UNAUTHORIZED', status: 401 }));
    } else if (session?.user?.username === username) {
      await this.refresh();
    }
  }

  _openStream() {
    if (!this._active || !this._user || !this._roomEventsSupported || !this._eventSourceFactory
      || this._stream || this._monotonicClock() < this._nextStreamAttemptAt) return;
    const generation = this._generation;
    let source;
    try {
      source = this._eventSourceFactory(appPath(this.playbackPath('/api/room/events')));
      if (!source) return;
      this._stream = source;
    } catch { this.reportDiagnostic('sse-error', { code: 'CONSTRUCTION_FAILED' }); this._nextStreamAttemptAt = this._monotonicClock() + 10_000; return; }
    const current = () => this._active && generation === this._generation && this._stream === source;
    const listen = (event, handler) => {
      if (typeof source.addEventListener === 'function') source.addEventListener(event, handler);
      else source[`on${event}`] = handler;
    };
    listen('open', () => { if (current()) { this._streamOpen = true; this.reportDiagnostic('sse-open', { connected: true }); } });
    const receive = event => {
      if (!current()) return;
      let data;
      try { data = JSON.parse(event.data); } catch { return; }
      try {
        this._validatePlaybackScope(data);
        // SSE has no client-send timestamp: only HTTP responses calibrate the clock.
        if (!this._acceptRoomSnapshot(data.room ? data : { ...data, room: data }, { stream: true })) return;
      } catch (error) {
        this._closeStream();
        this._handleFailure(error);
        return;
      }
      this._streamOpen = true;
      this._streamFailures = 0;
      this._emit();
    };
    listen('room', receive);
    listen('message', receive);
    listen('session-expired', () => {
      if (!current()) return;
      this.reportDiagnostic('sse-session-error', { code: 'UNAUTHORIZED' });
      void this._verifyStreamSession();
    });
    listen('session-error', event => {
      if (!current()) return;
      let error;
      try { error = JSON.parse(event.data)?.error; } catch { /* HTTP refresh confirms unreadable stream failures. */ }
      this.reportDiagnostic('sse-session-error', { code: error?.code });
      if (inactivePlaybackSpace(error)) {
        this._handleFailure(new ApiError(error.message, { code: error.code, status: 409 }));
      } else if (unavailableRoom(error)) {
        this._handleFailure(new ApiError(error.message, { code: error.code, status: 409 }));
      } else if (String(error?.code || '').toLowerCase() === 'unauthorized') {
        void this._verifyStreamSession(error.message);
      } else {
        this._closeStream();
        this._loseRoomSync('SSE_SESSION_ERROR');
        this.refresh();
      }
    });
    listen('error', () => {
      if (!current()) return;
      this.reportDiagnostic('sse-error', { connected: this._connected });
      this._closeStream();
      this._nextStreamAttemptAt = this._monotonicClock() + Math.min(30_000, 1000 * 2 ** Math.min(5, this._streamFailures++));
      // HTTP decides whether the stream can fall back without losing playback.
      this._poll(true);
    });
  }

  _expireSession() {
    this._localRoomPaused = false;
    this._persistLocalRoomPause();
    this.disconnect();
    this._setListeningUser(null);
    this._user = null;
    // The auth event/error handler owns teardown; do not broadcast a half-cleared authenticated view.
    if (typeof globalThis.dispatchEvent === 'function' && typeof CustomEvent === 'function') globalThis.dispatchEvent(new CustomEvent('tongpin:session-expired'));
  }

  _handleFailure(error) {
    if (error?.name === 'AbortError' || error?.code === 'SESSION_CHANGED') return;
    if (this._soloFirst && inactivePlaybackSpace(error)) {
      if (this._spaceOperation) {
        this._closeStream();
        this._resetRoomSync();
        this._connected = false;
        this._emit();
      } else this._suspendPlaybackSpace();
      return;
    }
    if (this._joinedRoom && unavailableRoom(error)) {
      this._closeStream();
      if (this._spaceOperation) {
        this._resetRoomSync();
        this._connected = false;
        this._emit();
        return;
      }
      void this._loadPlaybackSpace(null).catch(() => {});
      this._onError?.(error);
      return;
    }
    if (error.status === 401) this._expireSession();
    else if (error.status === 403) {
      this._resetRoomSync();
      this._connected = false;
      this._emit();
    } else if (transientSyncFailure(error)) {
      if (this._loseRoomSync(error.code)) return;
    }
    const key = `${error.code}:${error.message}`;
    if (key !== this._lastPollError) { this._lastPollError = key; this._onError?.(error); }
  }

  /** A read-only refresh is safe to repeat; mutations are never retried automatically. */
  refresh() { return this._poll(true); }

  // A provider import can also change favorites and source availability.
  async refreshAccountLibrary() {
    const generation = this._generation, scope = this._scopeGeneration;
    const data = await this._request('/api/bootstrap', {});
    if (generation !== this._generation || scope !== this._scopeGeneration || data.user?.username !== this._user?.username) return;
    this._applyBootstrap(data);
    this._emit();
  }

  _cancelPoll() {
    // A response from the previous network can hang until the request timeout.
    // Cancel only the read. Do not abort or replay in-flight user actions.
    this._pollController?.abort();
    this._pollController = null;
    this._polling = null;
  }

  _poll(force = false, { reactivate = false } = {}) {
    if (!this._active || this._scopeChanging || this._spaceOperation) return Promise.resolve(this.getState());
    if (this._scopeSuspended && !reactivate) return Promise.resolve(this.getState());
    this._scopeSuspended = false;
    if (this._connected && this._room.playing && (!this._soloFirst || this._joinedRoom) && this._pollInterval > 0) {
      // An open EventSource socket or an in-flight HTTP read is not a snapshot.
      const staleAt = this._lastRoomConfirmation + this._heartbeatInterval + 2 * this._pollInterval;
      if (this._monotonicClock() >= staleAt) this._loseRoomSync('STALE_ROOM_SNAPSHOT', staleAt);
    }
    if (this._polling) return this._polling;
    const pendingNetworkCheck = this._joinedRoom && !this._visibilityTarget?.hidden
      && (this._roomNetwork !== this._roomNetworkReported || this._roomNetworkPending?.level === 'weak'
        || this._roomNetwork === 'weak' && this._roomNetworkPending !== null);
    if (!force && !pendingNetworkCheck && this._streamOpen && this._connected
      && this._monotonicClock() - this._lastPollAt < this._heartbeatInterval) return Promise.resolve(this.getState());
    const generation = this._generation;
    const scopeGeneration = this._scopeGeneration;
    const controller = this._pollController = new AbortController();
    const { signal } = controller;
    const current = () => !signal.aborted && generation === this._generation && scopeGeneration === this._scopeGeneration;
    const confirmationAtStart = this._roomConfirmations;
    const operation = (async () => {
      try {
        const bootstrap = !this._user;
        const data = bootstrap ? await this._request('/api/bootstrap', { signal })
          : await this._request('/api/room', { observe: !reactivate, signal });
        if (!current()) return this.getState();
        if (bootstrap) this._applyBootstrap(data);
        else this._acceptRoomSnapshot(data);
        this._openStream();
        this._emit();
      } catch (error) {
        // A later SSE snapshot or acknowledged write can overtake this read.
        // Never let an old transport error undo it. Access errors still apply.
        if (current() && !this._supersededSyncFailure(error, confirmationAtStart)) this._handleFailure(error);
      }
      return this.getState();
    })();
    this._polling = operation;
    operation.finally(() => {
      if (this._polling === operation) this._polling = null;
      if (this._pollController === controller) this._pollController = null;
    });
    return operation;
  }

  tick() { if (this._active) this._accountListening.tick(); this._emit(); }

  async setAvatar(avatar) {
    if (!this._active || !this._user) throw new ApiError('请先登录。', { code: 'UNAUTHORIZED', status: 401 });
    const data = await this._request('/api/profile/avatar', { method: 'PUT', body: { avatar } });
    this._avatar = data.avatar || null;
    this._room.members = (this._room.members || []).map(member => member.id === this._user.username ? { ...member, avatar: this._avatar } : member);
    this._rebuildCatalog();
    this._emit();
    return this._avatar;
  }

  async renameUser(username) {
    if (!this._active || !this._user) throw new ApiError('请先登录。', { code: 'UNAUTHORIZED', status: 401 });
    const previous = this._user.username;
    const data = await this._request('/api/profile/name', { method: 'POST', body: { username } });
    const next = typeof data?.user?.username === 'string' ? data.user.username : '';
    if (!next) throw new ApiError('服务器没有返回新名字，请重试。', { code: 'INVALID_RESPONSE' });
    this._renameLocalUser(next);
    this._diagnostics?.setFeedbackOwner?.(next);
    this._room.members = (this._room.members || []).map(member => member.id === previous
      ? { ...member, id: next, name: next, initials: [...next][0] } : member);
    this._rebuildCatalog();
    this._emit();
    return next;
  }

  _renameLocalUser(username) {
    const previous = this._listeningUsername;
    this.listeningReports?.reset(username);
    this._accountListening.rename(username);
    if (previous && previous !== username) {
      const stats = this._readListeningStats();
      this._listeningUsername = username;
      this._savedListeningSeconds = this._readListeningStats().totalSeconds;
      this._pendingListeningSeconds += stats.totalSeconds;
      for (const [member, seconds] of stats.withMembers) {
        this._pendingListeningWith.set(member, (this._pendingListeningWith.get(member) || 0) + seconds);
      }
      try {
        if (this._saveListeningTime()) {
          this._storage?.removeItem(LISTENING_STATS_KEY + previous);
          this._storage?.removeItem(LEGACY_LISTENING_TIME_KEY + previous);
        }
      } catch { /* A failed storage cleanup must not prevent updating the nickname. */ }
    }
    this._user = { ...this._user, username };
    if (this._localRoomPaused) this._persistLocalRoomPause();
  }

  async _roomAction(action) {
    if (action.action !== 'ready') this.reportDiagnostic('user-action', { action: action.action, trackId: this._room.current?.id, expectedPosition: this.getExpectedPosition() });
    if (!this._active || !this._connected || !this._user) throw new ApiError('房间连接已中断，重新连接后再操作。', { code: 'ROOM_OFFLINE' });
    if (['play', 'seek'].includes(action.action) && (this._room.transition || this._room.startAt > this._serverClock.now())) {
      throw new ApiError('下一首正在准备，请稍候。', { code: 'ROOM_PREPARING' });
    }
    if (this._needsSoloTakeover() && ['select', 'play-list', 'play-catalog'].includes(action.action)) {
      action = { ...action, startFresh: true, currentId: this._room.current?.id ?? null, playbackVersion: this._room.playbackVersion };
    }
    if (['play', 'pause', 'seek', 'ended', 'next', 'previous', 'play-next', 'play-list', 'playback-order', 'sleep-after-track', 'replace-source', 'room-playlist-start', 'solo-autoplay', 'play-catalog', 'radio-continue'].includes(action.action)) action = {
      currentId: this._room.current?.id ?? null,
      ...(Number.isFinite(this._room.playbackVersion) ? { playbackVersion: this._room.playbackVersion } : {}),
      ...action,
    };
    const scope = this._scopeGeneration;
    const session = this._generation;
    const confirmationAtStart = this._roomConfirmations;
    // An explicit selection can release an existing hold, never one requested
    // after the command left this device (for example, headphones unplugged).
    const resumeSolo = this._localSoloPaused && ['select', 'next', 'previous', 'play-list', 'play-catalog'].includes(action.action);
    try {
      const body = this._soloFirst && !this._joinedRoom && this._deviceId && action.action !== 'ready'
        ? { ...action, decoderEnd: true } : action;
      const data = await this._request('/api/room', { method: 'POST', body });
      if (scope !== this._scopeGeneration || session !== this._generation) {
        throw new ApiError('登录或播放环境已更新，请重试。', { code: 'SESSION_CHANGED' });
      }
      if (action.action === 'ended' && action.gaplessNext && data.gaplessFrom === action.playbackVersion
        && data.room?.current?.id === action.gaplessNext) data.room.gaplessFrom = data.gaplessFrom;
      this._acceptRoomSnapshot(data);
      if (resumeSolo && data.room?.playbackVersion === this._room.playbackVersion) this._localSoloPaused = false;
      this._emit();
      return { ok: true, ...data };
    } catch (error) {
      if (scope !== this._scopeGeneration || session !== this._generation) throw error;
      // Finishing a buffer load can race with a vote or the shared start.
      // A failed provider probe is handled in the source picker and must not interrupt current audio.
      if (['replace-source', 'room-reaction', 'room-replay'].includes(action.action)) {
        if (error.status === 401 || inactivePlaybackSpace(error)) this._handleFailure(error);
      } else if ((action.action !== 'ready' || error.status !== 409)
        && !this._supersededSyncFailure(error, confirmationAtStart)) this._handleFailure(error);
      // SSE may have advanced the pending play/seek by one version before
      // its HTTP response was lost. Keep a queued pause on this output only.
      const batch = this._transportBatch();
      const queuedPause = batch?.pause && batch.version === action.playbackVersion && ['play', 'seek'].includes(action.action);
      const directPause = action.action === 'pause' && action.playbackVersion === this._room.playbackVersion;
      if ((directPause || queuedPause) && action.currentId === this._room.current?.id
        && transientSyncFailure(error)) this.pauseLocalOutput();
      if (error.status === 409) this.refresh();
      throw error;
    }
  }
  reportRoomTail(currentId, playbackVersion, tailMs) {
    if (!this._active || !this._connected || !this._joinedRoom || !this._user || this._scopeChanging
      || this._room.current?.id !== currentId || this._room.playbackVersion !== playbackVersion) return;
    // This optional notice is not a transport command. A lost response cannot
    // disconnect the room, confirm a reconnect, or overwrite a newer snapshot.
    void this._request('/api/room', { method: 'POST',
      body: { action: 'ready', currentId, playbackVersion, tailMs } }, 750).catch(error => {
      if (error.status === 401 || error.status === 403 || inactivePlaybackSpace(error) || unavailableRoom(error)) this._handleFailure(error);
    });
  }
  reportReady(currentId, playbackVersion) {
    const fastSolo = this._soloFirst && !this._joinedRoom && this._deviceId && this._room.soloOutput === 'local'
      && this._room.transition && !this._visibilityTarget?.hidden && this._serverClock.trusted
      && this._fastSoloReads.length === 2 && this._monotonicClock() - this._fastSoloReads[0] <= SOLO_READY_SAMPLE_AGE_MS;
    return this._roomAction({ action: 'ready', currentId, playbackVersion, ...(fastSolo ? { fastSolo: true } : {}) });
  }
  replaceSoloSource(trackId, quality) { return this._roomAction({ action: 'replace-source', trackId, quality }); }
  async songVersions(trackId, { quality = 'auto', signal, candidates = [], alternativesOnly = false, remember = true } = {}) {
    const query = new URLSearchParams({ trackId, quality });
    if (alternativesOnly) query.set('alternatives', '1');
    for (const id of candidates.slice(0, 12)) query.append('candidate', id);
    const result = await this._request(`/api/versions?${query}`, { signal }, 20_000);
    if (!Array.isArray(result?.tracks)) throw new ApiError('服务器没有返回歌曲来源，请重试。', { code: 'INVALID_RESPONSE' });
    const tracks = result.tracks.filter(track => searchPlatforms.includes(track?.platform)
      || (track?.id === trackId && supportedPlatform(track.platform)));
    if (!alternativesOnly && remember) {
      for (const { availability, quality: issued, ...track } of tracks) {
        if (track.id === trackId || track.id !== `${track.platform}:${track.sourceId}`
          || (catalogSource(track.platform) && availability !== 'available')) continue;
        this._searchTracks.delete(track.id);
        this._searchTracks.set(track.id, track);
      }
      while (this._searchTracks.size > 160) this._searchTracks.delete(this._searchTracks.keys().next().value);
      this._rebuildCatalog();
    }
    return tracks;
  }
  _transportBatch() {
    const batch = this._transport;
    if (!batch || !this._active || batch.scope !== this._scopeGeneration || batch.session !== this._generation
      || batch.id !== this._room.current?.id || this._scopeChanging || this._needsSoloTakeover()) return null;
    // An SSE snapshot can confirm this command just before its HTTP response.
    const version = this._room.playbackVersion;
    return version === batch.version || version === batch.version + 1 ? batch : null;
  }

  _transportAction(command) {
    if (!this._connected || !this._room.current || this._scopeChanging || this._needsSoloTakeover()
      || !Number.isSafeInteger(this._room.playbackVersion)) {
      return this._roomAction(command);
    }
    // These three commands each advance playbackVersion. Never send another
    // with the same version or replay it on a newer, unrelated timeline.
    const batch = this._transportBatch() || {
      scope: this._scopeGeneration, session: this._generation,
      id: this._room.current.id, version: this._room.playbackVersion,
    };
    this._transport = batch;
    const type = command.action;
    if (batch[type]) {
      // Only replace a seek that has not left this device yet.
      if (type === 'seek') batch.seek.command.position = command.position;
      return batch[type].promise;
    }
    const job = { command };
    const send = previous => {
      if (previous) {
        const ack = previous.room;
        if (this._transportBatch() !== batch || !this._connected || ack?.current?.id !== batch.id
          || ack.playbackVersion !== batch.version + 1 || ack.playbackVersion !== this._room.playbackVersion
          || this._localRoomPaused || this._localSoloPaused) {
          throw new ApiError('播放状态已更新，请重新确认。', { code: 'stale-playback', status: 409 });
        }
        batch.version = ack.playbackVersion;
      }
      if (type === 'seek') delete batch.seek;
      return this._roomAction(command);
    };
    batch[type] = job;
    const request = batch.tail ? batch.tail.then(send) : send();
    batch.tail = job.promise = request.finally(() => {
      if (batch[type] === job) delete batch[type];
      if (batch !== this._transport) return;
      if (batch.tail === job.promise) this._transport = null;
      if (type !== 'seek' && this._active && batch.session === this._generation && batch.scope === this._scopeGeneration) this._emit();
    });
    if (type !== 'seek') this._emit();
    return job.promise;
  }

  togglePlay() {
    const waiting = this._transportBatch();
    return this._transportAction({ action: this._room.playing || waiting?.play || waiting?.pause ? 'pause' : 'play' });
  }
  seek(position) {
    if (!Number.isFinite(position)) return Promise.reject(new ApiError('无效的播放进度。', { code: 'INVALID_POSITION' }));
    return this._transportAction({ action: 'seek', position: Math.max(0, position) });
  }
  addTrack(trackId, { pageId } = {}) { return this._roomAction({ action: 'enqueue', trackId, pageId }); }
  playDuoTrack(trackId, duoId) {
    return this._roomAction({ action: this._joinedRoom || !this._soloFirst ? 'enqueue' : 'select', trackId, duoId });
  }
  checkRoomReadiness(data, signal) {
    return this._request('/api/room-readiness', { method: 'POST', signal,
      body: { ...data, username: this._user?.username } }, 9000);
  }
  roomSuggestions(signal) {
    return this._request('/api/room-suggestions', { signal }, 10_000);
  }
  addRoomSuggestion(trackId, suggestionId) {
    return this._roomAction({ action: 'enqueue', trackId, suggestionId });
  }
  musicPage(query, { signal } = {}) {
    return this._request('/api/music-page?' + new URLSearchParams(query), { signal }, 10_000);
  }
  async kugouDiscovery({ type, q = '' }, { signal } = {}) {
    const query = new URLSearchParams({ type });
    if (!['hot', 'charts'].includes(type)) query.set('q', q.trim());
    const result = await this._request('/api/kugou-discovery?' + query, { signal }, 10_000);
    if (!Array.isArray(result?.items)) throw new ApiError('酷狗暂时没有返回有效结果。', { code: 'INVALID_RESPONSE' });
    return { items: result.items.filter(item => typeof item?.title === 'string' && item.title && typeof item.id === 'string').slice(0, 60) };
  }
  playCatalog(pageId, trackId) { return this._soloControl({ action: 'play-catalog', pageId, trackId }); }
  continueRadio(pageId, intent) { return this._soloControl({ action: 'radio-continue', pageId }, intent); }
  setSoloAutoplay(enabled) { return this._soloControl({ action: 'solo-autoplay', enabled }); }
  selectSoloTrack(trackId) {
    if (!this._soloFirst || this._joinedRoom) return Promise.reject(new ApiError('请先返回独听。', { code: 'SOLO_REQUIRED' }));
    return this._roomAction({ action: 'select', trackId });
  }
  playSoloCollection(playlistId, trackId, smart) {
    if (!this._soloFirst || this._joinedRoom) return Promise.reject(new ApiError('请先返回独听。', { code: 'SOLO_REQUIRED' }));
    return this._roomAction({ action: 'play-list', playlistId, ...(smart ? { smart } : {}), ...(trackId ? { trackId } : {}) });
  }
  playSoloNext(trackId) {
    if (!this._soloFirst || this._joinedRoom) return Promise.reject(new ApiError('请先返回独听。', { code: 'SOLO_REQUIRED' }));
    return this._roomAction({ action: 'play-next', trackId });
  }
  reorderSoloQueue(trackId, beforeTrackId, revision) {
    if (!this._soloFirst || this._joinedRoom) return Promise.reject(new ApiError('请先返回独听。', { code: 'SOLO_REQUIRED' }));
    return this._roomAction({ action: 'reorder', trackId, beforeTrackId, revision });
  }
  skipSoloTrack() {
    if (!this._soloFirst || this._joinedRoom) return Promise.reject(new ApiError('请先返回独听。', { code: 'SOLO_REQUIRED' }));
    return this._roomAction({ action: 'next' });
  }
  previousSoloTrack() {
    return this._soloControl({ action: 'previous' });
  }
  setSoloPlaybackOrder({ shuffle, repeat }) {
    return this._soloControl({ action: 'playback-order', shuffle, repeat });
  }
  clearSoloQueue(revision) {
    return this._soloControl({ action: 'clear-queue', revision });
  }
  setSoloSleepAfterTrack(enabled, intent) {
    return this._soloControl({ action: 'sleep-after-track', enabled }, intent);
  }
  pauseSoloForTimer(intent) {
    return this._soloControl({ action: 'pause' }, intent);
  }
  async _soloControl(action, intent) {
    if (!this._soloFirst || this._joinedRoom || this._scopeChanging || this._spaceOperation) {
      throw new ApiError('请先返回独听。', { code: 'SOLO_REQUIRED' });
    }
    if (intent) {
      const { scopeVersion, username, currentId, playbackVersion } = intent;
      if (scopeVersion !== this._scopeGeneration || username !== this._user?.username ||
          currentId !== (this._room.current?.id ?? null) || playbackVersion !== this._room.playbackVersion) {
        throw new ApiError('播放状态已更新。', { code: 'stale-playback', status: 409 });
      }
      action = { ...action, currentId, playbackVersion };
    }
    return this._roomAction(action);
  }
  /** Full-platform song search; local playlist filtering stays entirely in the UI. */
  async searchTracks(query, { platform = 'all', kind = 'song', signal } = {}) {
    if (!this._active || !this._user) throw new ApiError('请先进入房间再搜索歌曲。', { code: 'ROOM_OFFLINE' });
    const songHash = kind === 'song' && this._kugouDiscovery && ['all', 'kugou'].includes(platform) && kugouLinkHash(query);
    if (typeof query !== 'string' || !query.trim() || (!songHash && [...query.trim()].length > 80) || /[\u0000-\u001f\u007f-\u009f]/u.test(query)) throw new ApiError('请输入1到80个字的歌名、歌手或专辑。', { code: 'INVALID_SEARCH_QUERY' });
    if (songHash) {
      // Never include tracking parameters or the sharer's text in the search.
      query = 'kugou:' + songHash;
      platform = 'kugou';
    }
    if (platform !== 'all' && !searchPlatforms.includes(platform)) throw new ApiError('请选择有效的音乐平台。', { code: 'INVALID_SEARCH_PLATFORM' });
    if (!['song', 'artist', 'album'].includes(kind)) throw new ApiError('请选择有效的搜索分类。', { code: 'INVALID_SEARCH_KIND' });
    this._searchController?.abort();
    const controller = new AbortController();
    const sequence = ++this._searchSequence;
    const abort = () => controller.abort();
    if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, { once: true });
    this._searchController = controller;
    try {
      const category = kind === 'song' ? '' : '&kind=' + kind;
      const data = await this._request(`/api/search?q=${encodeURIComponent(query.trim())}&platform=${encodeURIComponent(platform)}${category}`, { signal: controller.signal });
      if (controller.signal.aborted || sequence !== this._searchSequence) throw new DOMException('搜索已取消。', 'AbortError');
      if (!data || !Array.isArray(kind === 'song' ? data.tracks : data.items) || !Array.isArray(data.platforms)) throw new ApiError('平台暂时没有返回有效搜索结果。', { code: 'INVALID_RESPONSE' });
      if (kind !== 'song') {
        const items = data.items.filter(item => ['netease','qq','kugou'].includes(item?.platform)
          && (platform === 'all' || item.platform === platform) && typeof item.id === 'string'
          && typeof item.title === 'string' && item.title).slice(0, 30);
        return { items: items.map(item => ({ ...item, platforms: Array.isArray(item.platforms)
          ? item.platforms.filter(name => ['netease', 'qq', 'kugou'].includes(name)) : [item.platform] })),
          platforms: data.platforms.filter(item => searchPlatforms.includes(item?.platform)) };
      }
      const sourcePatterns = { kugou: catalogSource('kugou').id, netease: /^\d{1,24}$/, qq: /^[a-zA-Z0-9]{1,40}$/, bilibili: /^BV[A-Za-z0-9]{10}(?:-p[2-9]|-p[1-9]\d{1,3})?$/ };
      const tracks = data.tracks.filter(track => track && (!songHash || track.sourceId === songHash)
        && Object.hasOwn(sourcePatterns, track.platform) && sourcePatterns[track.platform].test(String(track.sourceId || ''))
        && typeof track.id === 'string' && track.id === `${track.platform}:${track.sourceId}` && (platform === 'all' || track.platform === platform)).slice(0, 60);
      for (const track of tracks) {
        const catalog = catalogSource(track.platform);
        if (catalog) {
          track.sourceUrl = catalog.link(track.sourceId);
          track.cover = catalog.cover(track.cover);
          track.catalogOnly = track.catalogOnly !== false;
        }
        this._searchTracks.delete(track.id);
        this._searchTracks.set(track.id, clone(track));
      }
      while (this._searchTracks.size > 160) this._searchTracks.delete(this._searchTracks.keys().next().value);
      this._rebuildCatalog();
      return clone({ ...data, tracks, platforms: data.platforms.filter(item => searchPlatforms.includes(item?.platform)) });
    } catch (error) {
      if (error.status === 401) this._handleFailure(error);
      throw error;
    } finally {
      signal?.removeEventListener('abort', abort);
      if (this._searchController === controller) this._searchController = null;
    }
  }
  removeTrack(trackId) { return this._roomAction({ action: 'remove', trackId }); }
  sendRoomReaction(action, payload) {
    const requestId = Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16).padStart(8, '0')).join('');
    return this._roomAction({ ...payload, action, requestId, sentAt: Math.floor(this._serverClock.now()), roomId: this._joinedRoom?.id,
      currentId: this._room.current?.id, playbackVersion: this._room.playbackVersion });
  }

  voteSkip() { return this._roomAction({ action: 'vote', currentId: this._room.current?.id ?? null }); }
  async setSourceSharing(platform, enabled) {
    const roomId = this._joinedRoom?.id || 'shared';
    await this._request('/api/room/source-sharing', {
      method: 'POST', body: { platform, enabled, roomId, ...(enabled && { consent: 'sharing-v1' }) },
    });
    this._cancelPoll();
    await this.refresh();
  }

  setRoomName(name) { return this._roomAction({ action: 'rename', name }); }
  readRoomRecaps(before, signal) {
    const query = before == null ? '' : '?before=' + encodeURIComponent(before);
    return this._request('/api/room-recaps' + query, { signal });
  }
  enqueueRecapTrack(trackId, recapSequence) { return this._roomAction({ action: 'enqueue', trackId, recapSequence }); }
  async readRoomPlaylist(id, { signal } = {}) {
    const data = await this._request('/api/room-playlists?id=' + encodeURIComponent(id), { signal });
    return data.playlist;
  }
  editRoomPlaylist(details) { return this._roomAction({ action: 'room-playlist-edit', ...details }); }
  startRoomPlaylist(playlistId, playlistVersion) {
    return this._roomAction({ action: 'room-playlist-start', playlistId, playlistVersion });
  }
  setRoomPlaybackMode(mode) {
    if ((this._soloFirst && !this._joinedRoom) || this._scopeChanging || this._spaceOperation) {
      return Promise.reject(new ApiError('请先进入一起听房间。', { code: 'ROOM_REQUIRED' }));
    }
    if (mode !== 'sequential' && !usesRoomPool(mode)) {
      return Promise.reject(new ApiError('请选择有效的房间播放方式。', { code: 'INVALID_ROOM_MODE' }));
    }
    return this._roomAction({ action: 'room-playback-mode', mode });
  }
  async onEnded(currentId, revision, playbackVersion, decodedDurationMs, handoff, gaplessTicket) {
    const gaplessNext = typeof handoff === 'string' ? handoff : null;
    const overlap = handoff && typeof handoff === 'object' ? handoff : null;
    const scope = this._scopeGeneration;
    const session = this._generation;
    const result = await this._roomAction({ action: 'ended', currentId, revision,
      ...(gaplessNext && this._soloFirst && !this._joinedRoom && { gaplessNext, ...(gaplessTicket && { gaplessTicket }) }),
      ...(overlap && this._soloFirst && !this._joinedRoom && this._deviceId ? { overlap } : {}),
      ...(Number.isFinite(playbackVersion) ? { playbackVersion } : {}),
      ...(Number.isSafeInteger(decodedDurationMs) ? { decodedDurationMs } : {}) });
    // If the last decoder disappears, issue one read at the agreed cutoff.
    // Never resend an end, even after a failed read.
    const wait = result.tailWaitMs;
    if (this._joinedRoom && Number.isInteger(wait) && wait > 0 && wait <= 500) {
      const timer = setTimeout(() => {
        if (this._active && this._connected && this._joinedRoom && !this._scopeChanging
          && session === this._generation && scope === this._scopeGeneration && this._room.playing
          && this._room.current?.id === currentId && this._room.playbackVersion === playbackVersion) {
          void this.refresh().catch(() => {});
        }
      }, wait + 10);
      timer?.unref?.();
    }
    return result;
  }

  _watchFavorites() {
    if (this._favoriteChannel) return;
    try {
      const Channel = this._eventTarget?.BroadcastChannel;
      if (!Channel) return;
      const channel = this._favoriteChannel = new Channel('tongpin.favorites.v1');
      // Tabs may have switched accounts. Only signal invalidation and consult
      // this session's server-side list. Send no ids or library contents.
      channel.onmessage = event => {
        if (event.data !== 'changed' || this._favoriteChannel !== channel) return;
        if (this._favoriteWrite) this._favoritesDirty = true;
        else void this._readFavorites().catch(() => {});
      };
    } catch { /* This browser can still use the local response. */ }
  }

  _applyFavorites(favorites) {
    this._library.favorites = favorites;
    this._rebuildCatalog();
    this._emit();
  }

  async _readFavorites() {
    const serial = ++this._favoriteRead;
    const data = await this._request('/api/favorites', {}, 3000);
    if (serial !== this._favoriteRead || !this._user || data?.username !== this._user.username
        || !Array.isArray(data.favorites)) return null;
    this._applyFavorites(data.favorites);
    return data;
  }

  async _writeFavorites(path, body) {
    const session = this._generation, scope = this._scopeGeneration, user = this._user?.username;
    const current = () => session === this._generation && scope === this._scopeGeneration && user === this._user?.username;
    const save = async () => {
      if (!current()) throw new ApiError('播放环境已更新，请重新确认收藏。', { code: 'SESSION_CHANGED' });
      ++this._favoriteRead;
      let data;
      try {
        data = await this._request(path, { method: 'POST', body: { ...body, owner: user } });
        if (!current()) throw new ApiError('登录或播放环境已更新，请重新确认收藏。', { code: 'SESSION_CHANGED' });
        if (!Array.isArray(data?.favorites) || (path === '/api/favorites/bilibili' && !data.track)) {
          throw new ApiError('没有收到收藏结果。', { code: 'INVALID_RESPONSE' });
        }
        this._applyFavorites(data.favorites);
      } catch (error) {
        // A reply can be lost after commit. Read once, never replay the POST.
        if (!current() || path !== '/api/favorites' || !['NETWORK_ERROR', 'INVALID_RESPONSE'].includes(error.code)) throw error;
        data = await this._readFavorites().catch(() => null);
        if (!data || data.favorites.some(t => t.id === body.trackId) !== body.liked) throw error;
      }
      try { if (current()) this._favoriteChannel?.postMessage('changed'); }
      catch { /* A confirmed save stays successful if another tab cannot be notified. */ }
      return data;
    };
    // Both endpoints return a complete list. Serialize only these writes so
    // a late snapshot cannot hide a newer item or block playback commands.
    const prior = this._favoriteWrite;
    const task = prior?.session === session && prior.scope === scope ? prior.task.then(save, save) : save();
    this._favoriteWrite = { session, scope, task };
    try { return await task; }
    finally {
      if (this._favoriteWrite?.task === task) {
        this._favoriteWrite = null;
        if (this._favoritesDirty) {
          this._favoritesDirty = false;
          if (current()) void this._readFavorites().catch(() => {});
        }
      }
    }
  }

  async saveBilibiliVideo(input) {
    return (await this._writeFavorites('/api/favorites/bilibili', input)).track;
  }

  async getBilibiliAudioQuality(trackId, { signal } = {}) {
    const data = await this._request(`/api/resolve?trackId=${encodeURIComponent(trackId)}&metadata=1`, { signal });
    return data?.quality ?? null;
  }

  async toggleLike(trackId = this._room.current?.id) {
    const liked = !this._library.favorites.some(t => t.id === trackId);
    const data = await this._writeFavorites('/api/favorites', { trackId, liked });
    return { ok: true, ...data };
  }
  async recordHistory(trackId, playbackVersion, decodedDurationMs) {
    const session = this._generation, scope = this._scopeGeneration;
    const soloEnd = this._soloFirst && !this._joinedRoom && Number.isSafeInteger(playbackVersion);
    const body = soloEnd ? { trackId, playbackVersion } : { trackId };
    if (soloEnd && Number.isSafeInteger(decodedDurationMs)) body.decodedDurationMs = decodedDurationMs;
    // A request that *arrives* after the next one can reorder the saved
    // list even if the UI rejects its stale reply. Order these writes only,
    // without blocking playback or retrying a failed predecessor.
    const save = async () => {
      if (session !== this._generation || scope !== this._scopeGeneration) {
        throw new ApiError('播放环境已更新，请重试。', { code: 'SESSION_CHANGED' });
      }
      const data = await this._request('/api/history', { method: 'POST', body });
      if (Number.isSafeInteger(data.soloListenVersion)) this._soloListenVersion = Math.max(this._soloListenVersion, data.soloListenVersion);
      this._library.history = data.history || [];
      this._rebuildCatalog();
      this._emit();
      return { ok: true, ...data };
    };
    const prior = this._historyWrite;
    const task = prior?.session === session && prior.scope === scope ? prior.task.then(save, save) : save();
    this._historyWrite = { session, scope, task };
    try { return await task; }
    finally { if (this._historyWrite?.task === task) this._historyWrite = null; }
  }
  async refreshLibrary() {
    // Discard stale reads when background imports and playlist edits overlap.
    const sequence = ++this._playlistRefreshSequence;
    const version = this._playlistVersion;
    const data = await this._request('/api/playlists');
    if (sequence !== this._playlistRefreshSequence) return { ok: true, playlists: this._library.playlists };
    if (version !== this._playlistVersion) return this.refreshLibrary();
    this._library.playlists = data.playlists || [];
    if (this._view.startsWith('playlist:') && this._view !== `playlist:${BILIBILI_PLAYLIST_ID}`
      && !this._library.playlists.some(playlist => `playlist:${playlist.id}` === this._view)) {
      this._cancelPlaylistOpen();
      this._view = 'queue';
    }
    this._rebuildCatalog();
    this._emit();
    return { ok: true, ...data };
  }
  async _requestPlaylist(path, method, body) {
    const { playlist } = await this._request(path, { method, body });
    return this._applySavedPlaylist(playlist, { mustExist: path !== '/api/playlists' });
  }
  _applySavedPlaylist(playlist, { mustExist, emit = true } = {}) {
    if (typeof playlist?.id !== 'string' || !Array.isArray(playlist.tracks) || !Number.isSafeInteger(playlist.updatedAt)) {
      throw new ApiError('没有收到完整的歌单信息，请重试。', { code: 'INVALID_RESPONSE' });
    }
    const playlists = this._library.playlists;
    const existing = playlists.find(item => item.id === playlist.id);
    // A request acknowledged after this tab deleted the list must not resurrect it.
    if (mustExist && !existing) {
      throw new ApiError('找不到这个歌单。', { code: 'playlist-not-found', status: 404 });
    }
    if (existing?.updatedAt >= playlist.updatedAt) return existing;
    this._playlistVersion++;
    this._library.playlists = [playlist, ...playlists.filter(item => item.id !== playlist.id)]
      .sort((a, b) => b.updatedAt - a.updatedAt);
    this._rebuildCatalog();
    if (emit) this._emit();
    return playlist;
  }
  smartPlaylistLibrary() {
    const { favorites, history, playlists } = this._library;
    return {
      favorites, history, events: [],
      collections: playlists.map(list => ({
        origin: list.platform === 'custom' ? 'custom' : 'imported', tracks: list.tracks || [],
      })),
    };
  }
  smartPlaylists(action, owner, data = {}, signal) {
    return this._request('/api/smart-playlists', { method: 'POST', body: { ...data, action, owner }, signal });
  }
  createPlaylist(name, requestId, source) {
    return this._requestPlaylist('/api/playlists', 'POST', { name, requestId, source });
  }
  async repairPlaylist(id, body, signal) {
    const path = `/api/playlists/${encodeURIComponent(id)}/repair`;
    const result = await this._request(path, { method: 'POST', body, signal }, 22000);
    if (result.playlist) this._applySavedPlaylist(result.playlist, { mustExist: false });
    if (result.removed === id) {
      this._playlistVersion++;
      this._library.playlists = this._library.playlists.filter(item => item.id !== id);
      if (this._view === `playlist:${id}`) {
        this._cancelPlaylistOpen();
        this._view = 'queue';
      }
      this._rebuildCatalog();
      this._emit();
    }
    return result;
  }
  async organizePlaylist(id, body) {
    const path = `/api/playlists/${encodeURIComponent(id)}/organize`;
    const result = await this._request(path, { method: 'POST', body });
    const updates = [[id, result.playlist]];
    if (body.action === 'move') updates.push([body.targetId, result.targetPlaylist]);
    if (updates.some(([id, list]) => list?.id !== id || !Array.isArray(list.tracks) || !Number.isSafeInteger(list.updatedAt))) {
      throw new ApiError('没有收到完整的歌单信息，请刷新歌单。', { code: 'INVALID_RESPONSE' });
    }
    const available = new Set(this._library.playlists.map(list => list.id));
    if (updates.some(([id]) => !available.has(id))) {
      throw new ApiError('歌单已更新，请重新打开整理窗口。', { code: 'playlist-stale', status: 409 });
    }
    for (const [, list] of updates) this._applySavedPlaylist(list, { mustExist: true, emit: false });
    this._emit();
    return result;
  }
  addPlaylistTrack(playlistId, trackId) {
    return this._requestPlaylist(`/api/playlists/${encodeURIComponent(playlistId)}/tracks`, 'POST', { trackId });
  }
  removePlaylistTrack(playlistId, trackId) {
    return this._requestPlaylist(`/api/playlists/${encodeURIComponent(playlistId)}/tracks`, 'DELETE', { trackId });
  }
  async setPlaylistRefresh(id, refreshOnOpen) {
    const playlist = await this._requestPlaylist(`/api/playlists/${encodeURIComponent(id)}`, 'PATCH', { refreshOnOpen });
    if (this._view === `playlist:${id}` && !playlist.refreshOnOpen) {
      this._cancelPlaylistOpen();
      this._emit();
    }
    return playlist;
  }
  async importPlaylist(url, { refreshOnOpen } = {}) {
    const data = await this._request('/api/playlists/import', { method: 'POST', body: { url, refreshOnOpen } });
    await this.refreshLibrary();
    return { ok: true, ...data };
  }
  async submitPlaylistImport(url, { refreshOnOpen } = {}) {
    const data = await this._request('/api/playlists/import', { method: 'POST', body: { url, refreshOnOpen, background: true } });
    if (data?.playlist) {
      await this.refreshLibrary();
    } else if (data?.job?.id) {
      const watch = this._playlistImportWatch;
      if (watch) {
        watch.available = true;
        watch.version++;
        // A completed job still needs a library refresh before it is marked seen.
        if (data.job.status !== 'succeeded') {
          watch.jobs = [data.job, ...watch.jobs.filter(job => job.id !== data.job.id)];
          this._emit();
        }
        void this._pollPlaylistImports();
      }
    } else {
      throw new ApiError('服务器没有返回导入结果，请重试。', { code: 'INVALID_RESPONSE' });
    }
    return data;
  }
  listPlaylistImports() { return this._request('/api/playlists/import'); }
  watchPlaylistImports() {
    if (!this._active || !this._user) return;
    this._playlistImportWatch ??= { jobs: [], available: true, version: 0, timer: null, pending: false };
    return this._pollPlaylistImports();
  }
  async _pollPlaylistImports() {
    const watch = this._playlistImportWatch;
    if (!watch?.available || watch.pending || this._visibilityTarget?.hidden) return;
    clearTimeout(watch.timer);
    watch.pending = true;
    const version = watch.version;
    const current = () => this._playlistImportWatch === watch && watch.version === version;
    let retry = false;
    try {
      const { jobs } = await this.listPlaylistImports();
      if (!current()) return;
      if (!Array.isArray(jobs)) throw new ApiError('服务器没有返回导入进度。', { code: 'INVALID_RESPONSE' });
      if (jobs.some(job => job.status === 'succeeded' && !watch.jobs.some(previous => previous.id === job.id && previous.status === 'succeeded'))) {
        await this.refreshLibrary();
        if (!current()) return;
      }
      if (JSON.stringify(watch.jobs) !== JSON.stringify(jobs)) {
        watch.jobs = jobs;
        this._emit();
      }
    } catch (error) {
      if (!current()) return;
      if (error.status === 401) this._handleFailure(error);
      else if (error.status === 404 || error.status === 405) watch.available = false;
      else retry = true;
    } finally {
      watch.pending = false;
      if (this._playlistImportWatch === watch && watch.available && !this._visibilityTarget?.hidden) {
        const delay = watch.version !== version ? 0 : retry ? 10_000 : watch.jobs.some(pendingPlaylistImport) ? 2_500 : null;
        if (delay !== null) {
          watch.timer = setTimeout(() => { void this._pollPlaylistImports(); }, delay);
          watch.timer?.unref?.();
        }
      }
    }
  }
  async deletePlaylist(id) {
    const data = await this._request(`/api/playlists/${encodeURIComponent(id)}`, { method: 'DELETE', body: {} });
    this._playlistVersion++;
    this._library.playlists = this._library.playlists.filter(item => item.id !== id);
    if (this._view === `playlist:${id}`) {
      this._cancelPlaylistOpen();
      this._view = 'queue';
    }
    this._rebuildCatalog();
    this._emit();
    await this.refreshLibrary();
    return { ok: true, ...data };
  }
  async resolveTrack(trackId, { signal, quality = 'auto', localPreload = false, onlinePreload = false, preview = false, fresh = false, match } = {}) {
    if (typeof trackId !== 'string' || !supportedPlatform(trackId.split(':', 1)[0])) {
      throw new ApiError('此音乐平台已不可用，请切换音源。', { code: 'INVALID_TRACK' });
    }
    const generation = this._generation;
    const scopeGeneration = this._scopeGeneration;
    const username = this._user?.username;
    const controller = new AbortController();
    const abort = () => controller.abort();
    let unsubscribe;
    if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, { once: true });
    // Keep the whole operation cancellable after the server request has ended.
    this._requests.add(controller);
    if (this._soloFirst) this._scopeRequests.add(controller);
    const valid = () => !controller.signal.aborted && generation === this._generation
      && scopeGeneration === this._scopeGeneration
      && this._active && this._connected && username && this._user?.username === username
      && this._room.current?.id === trackId;
    try {
      try {
        const choice = match ? `&match=${encodeURIComponent(match)}` : '';
        const resolved = await this._request(`/api/resolve?trackId=${encodeURIComponent(trackId)}&quality=${encodeURIComponent(quality)}${choice}${localPreload ? '&localPreload=1' : onlinePreload ? '&onlinePreload=1' : ''}${preview ? '&preview=1' : ''}${fresh ? '&refresh=1' : ''}`, { signal: controller.signal });
        if (resolved?.source === 'kugou' || resolved?.resolvedPlatform === 'kugou') {
          return { ...resolved, url: checkedKugouURL(resolved, trackId) };
        }
        const catalog = catalogSource(trackId.split(':', 1)[0]);
        if (catalog || resolved?.source === 'catalog-media') {
          if (!catalog?.id.test(trackId.slice(trackId.indexOf(':') + 1)) || resolved?.source !== 'catalog-media' || resolved.kind !== 'full'
            || !/^\/api\/catalog\/media\/[a-f0-9]{32}$/.test(resolved.mediaPath || '')) {
            throw new ApiError('授权曲库音频地址无效。', { code: 'INVALID_AUDIO_URL' });
          }
          const { mediaPath, ...playback } = resolved;
          return { ...playback, url: appURL(mediaPath) };
        }
        if (resolved?.source === 'bilibili-media') {
          if (!trackId.startsWith('bilibili:') || !/^\/api\/bilibili\/media\/[a-f0-9]{32}$/.test(resolved.mediaPath || '')) {
            throw new ApiError('B 站音频地址无效。', { code: 'INVALID_AUDIO_URL' });
          }
          const { mediaPath, ...playback } = resolved;
          return { ...playback, url: appURL(mediaPath) };
        }
        return resolved;
      } catch (error) {
        const track = this._room.current;
        if (match || error.playback?.platformLogin === 'rejected' || error.code !== 'AUDIO_UNAVAILABLE' || error.status !== 422 || !valid() || track?.platform !== 'qq'
          || track.id !== `qq:${track.sourceId}` || typeof this._resolvePublicQQ !== 'function') throw error;
        unsubscribe = this.subscribe(() => { if (!valid()) controller.abort(); });
        // The device asks QQ's official public endpoint for this same song.
        // Platform grants stay on the server; no guessed or substituted audio.
        try {
          const playback = await this._resolvePublicQQ(clone(track), { signal: controller.signal, quality });
          if (!valid()) throw new DOMException('音源请求已取消。', 'AbortError');
          const actual = playback.quality || {};
          const rank = actual.lossless === true ? (actual.level === 'hires' ? 4 : 3)
            : actual.bitrate >= 256000 ? 2 : actual.bitrate >= 128000 ? 1 : 0;
          const limited = playback.qualityLimited === true || rank < ({ standard: 1, high: 2, auto: 3, lossless: 3, hires: 4 }[quality] ?? Infinity);
          return { ...playback, requestedQuality: quality, qualityLimited: limited,
            fallbackReason: playback.fallbackReason || (limited ? '平台未提供所选音质，已使用可播放的完整音源。' : null) };
        } catch (fallbackError) {
          if (!valid() || fallbackError?.name === 'AbortError') throw new DOMException('音源请求已取消。', 'AbortError');
          throw error;
        }
      }
    } finally {
      unsubscribe?.();
      signal?.removeEventListener('abort', abort);
      this._requests.delete(controller);
      this._scopeRequests.delete(controller);
    }
  }

  setVolume(volume) {
    if (!Number.isFinite(volume)) return { ok: false, reason: 'invalid-volume' };
    this._volume = clamp(volume, 0, 1);
    if (this._volume > 0) {
      this._lastAudibleVolume = this._volume;
      if (this._muted) {
        this._muted = false;
        this._persistPreferences({ muted: false });
      }
    }
    this._persistSessionVolume();
    this._emit();
    return { ok: true };
  }

  setDefaultVolume(volume) {
    if (!Number.isFinite(volume)) return { ok: false, reason: 'invalid-volume' };
    this._defaultVolume = clamp(volume, 0, 1);
    this._volume = this._defaultVolume;
    if (this._volume > 0) this._lastAudibleVolume = this._volume;
    this._persistPreferences({ volume: this._defaultVolume });
    this._persistSessionVolume();
    this._emit();
    return { ok: true };
  }

  setVolumeSliderVisible(visible) {
    this._showVolumeSlider = visible === true;
    this._persistPreferences({ showVolumeSlider: this._showVolumeSlider });
    this._emit();
  }

  setDockGradientVisible(visible) {
    this._showDockGradient = visible === true;
    this._persistPreferences({ showDockGradient: this._showDockGradient });
    this._emit();
  }

  toggleMute() {
    if (this._muted || this._volume === 0) {
      this._muted = false;
      if (this._volume === 0) {
        this._volume = this._lastAudibleVolume;
        this._persistSessionVolume();
      }
    } else this._muted = true;
    this._persistPreferences({ muted: this._muted });
    this._emit();
    return { ok: true };
  }
  _cancelPlaylistOpen() {
    this._playlistOpening?.abort();
    this._playlistOpening = null;
    this._playlistOpenFailed = false;
  }

  async _refreshOpenPlaylist(id, controller) {
    try {
      const data = await this._request(`/api/playlists/${encodeURIComponent(id)}/refresh`, {
        method: 'POST', signal: controller.signal,
      }, PLAYLIST_OPEN_TIMEOUT);
      if (this._playlistOpening !== controller) return;
      if (data?.playlist?.id !== id) throw new ApiError('没有收到可用的歌单信息。', { code: 'INVALID_RESPONSE' });
      this._applySavedPlaylist(data.playlist, { mustExist: true, emit: false });
      this._playlistOpenFailed = data.refreshFailed === true;
    } catch (error) {
      if (this._playlistOpening !== controller) return;
      if (error.status === 401) this._handleFailure(error);
      else this._playlistOpenFailed = true;
    } finally {
      if (this._playlistOpening === controller) {
        this._playlistOpening = null;
        this._emit();
      }
    }
  }

  setView(view, { openPlaylist = false } = {}) {
    const playlist = this._library.playlists.find(item => `playlist:${item.id}` === view);
    if (!['queue', 'favorites', 'history', `playlist:${BILIBILI_PLAYLIST_ID}`].includes(view)
      && !playlist) return { ok: false, reason: 'unknown-view' };
    if (view === this._view && this._playlistOpening && openPlaylist) return { ok: true };
    this._cancelPlaylistOpen();
    this._view = view;
    if (openPlaylist && playlist?.refreshOnOpen === true) {
      if (this._connected) {
        const controller = new AbortController();
        this._playlistOpening = controller;
        void this._refreshOpenPlaylist(playlist.id, controller);
      } else this._playlistOpenFailed = true;
    }
    this._emit();
    return { ok: true };
  }
}
