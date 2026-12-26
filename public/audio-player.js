import { isBilibiliMediaURL, isCatalogMediaURL } from './app-path.js';
import { PlaybackDrift, NEXT_PRELOAD_WINDOW, MAX_SEEK_RANGE_WAIT_MS } from './playback-sync.js';
import { checkedKugouURL, formatTime } from './room-client.js';
import { LOUDNESS_STORAGE_KEY, loudnessGain, normalizedVolume } from './loudness.js';

export const AUDIO_QUALITY_STORAGE_KEY = 'tongpin.audio-quality.v1';
export const WEAK_NETWORK_STORAGE_KEY = 'tongpin.weak-network.v1';
export const AUDIO_QUALITY_PREFERENCES = Object.freeze([
  Object.freeze({ value: 'auto', label: '自动 · 最高可用' }),
  Object.freeze({ value: 'standard', label: '标准' }),
  Object.freeze({ value: 'high', label: '高品质' }),
  Object.freeze({ value: 'lossless', label: '无损' }),
  Object.freeze({ value: 'hires', label: 'Hi-Res' }),
]);
const isQualityPreference = value => AUDIO_QUALITY_PREFERENCES.some(option => option.value === value);
const deviceStorage = () => { try { return typeof window === 'undefined' ? null : globalThis.localStorage || null; } catch { return null; } };
const publicReason = value => typeof value === 'string' ? value.trim().slice(0, 300) : '';
const combineReasons = (...values) => [...new Set(values.map(publicReason).filter(Boolean))].join(' ');
const PUBLIC_OUTER_SOURCE = 'netease-public-outer';
const ROOM_SOURCES = { netease: '网易云', qq: 'QQ 音乐', kugou: '酷狗音乐' };
const APPLE_DEVICE_SOURCE = Object.freeze({ kind: 'full', resolvedPlatform: 'apple' });
const PUBLIC_OUTER_REASON = '此曲使用网易云公开外链，暂不支持指定档位，音质参数未提供。';
const deviceVolume = state => Math.max(0, Math.min(1, Number(state.volume) || 0));
const isCatalogPlayback = source => source === 'catalog-media' || source === 'kugou';

function publicOuterCandidateURL(resolved, state, currentId) {
  const track = state?.current;
  const id = track?.sourceId;
  if (resolved.source !== PUBLIC_OUTER_SOURCE || track?.platform !== 'netease'
    || typeof id !== 'string' || !/^[1-9]\d{0,19}$/.test(id)
    || currentId !== `netease:${id}` || state.currentId !== currentId || track.id !== currentId
    || typeof track.duration !== 'number' || !Number.isFinite(track.duration) || track.duration <= 0) return null;
  // Older servers provide just the fixed official route. New ones also return
  // its verified HTTPS CDN destination, which avoids a cleartext redirect.
  const expected = `https://music.163.com/song/media/outer/url?id=${id}.mp3`;
  if (resolved.url !== expected) return null;
  if (!Object.hasOwn(resolved, 'secureUrl')) return expected;
  if (typeof resolved.secureUrl !== 'string' || resolved.secureUrl.length > 8192) return null;
  try {
    const url = new URL(resolved.secureUrl);
    return url.protocol === 'https:' && url.hostname.endsWith('.music.126.net') && !url.port
      && !url.username && !url.password && !url.hash && /\.mp3$/i.test(url.pathname) ? url.href : null;
  } catch { return null; }
}

/** Update only the native select, leaving focus and the surrounding player intact. */
export function updateAudioQualitySelect(select, status = {}) {
  if (!select) return;
  const options = AUDIO_QUALITY_PREFERENCES.map(option => {
    const candidate = status.qualityOptions?.find(candidate => candidate.value === option.value);
    return { ...option, disabled: candidate?.disabled === true, sourceLimited: candidate?.disabledReason === 'public-source' };
  });
  const signature = JSON.stringify(options.map(option => [option.value, option.label, option.disabled, option.sourceLimited]));
  if (select.dataset.qualityOptions !== signature) {
    // All option labels/values are local constants, never platform-provided HTML.
    select.innerHTML = options.map(option => `<option value="${option.value}"${option.disabled ? ' disabled' : ''}>${option.label}${option.disabled ? option.sourceLimited ? '（当前音源不可指定）' : '（浏览器不支持）' : ''}</option>`).join('');
    select.dataset.qualityOptions = signature;
  }
  select.value = isQualityPreference(status.qualityPreference) ? status.qualityPreference : 'auto';
  select.title = status.source === PUBLIC_OUTER_SOURCE ? '此曲正在使用网易云公开外链，不能指定档位，音质参数未提供。已保存的设备偏好会用于后续正常音源。'
    : '只影响这台设备。受歌曲、账号权益和浏览器支持限制时，会回退至可用的完整音源。';
}

export function audioQualityExplanation(status = {}, { includeActual = true } = {}) {
  const actual = includeActual ? formatAudioQuality(status) : '';
  const reason = publicReason(status.fallbackReason);
  const metadataUnknown = status.quality?.level === 'hires' && !knownHiResParameters(status.quality)
    ? '平台标记为 Hi-Res，位深或采样率尚未确认。' : '';
  const change = status.qualityChange === 'pending' ? '正在准备新音质，当前音频会继续播放。'
    : status.qualityChange === 'deferred' ? '本曲暂不切换音质，下一首按新偏好加载。' : '';
  return combineReasons(actual ? `实际：${actual}。` : '', change, reason, metadataUnknown);
}

export function isPlayingSharedAudio(state, status) {
  return state.connected !== false && Boolean(state.currentId) && status.currentId === state.currentId
    && status.state === 'playing' && status.shared === true;
}

const positiveNumber = value => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
const knownHiResParameters = quality => [16, 24, 32].includes(quality?.bitDepth)
  && typeof quality?.sampleRate === 'number' && Number.isFinite(quality.sampleRate)
  && quality.sampleRate >= 32000 && quality.sampleRate <= 768000;
const qualitySnapshot = value => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return {
    level: typeof value.level === 'string' ? value.level.slice(0, 60) : '',
    label: typeof value.label === 'string' ? value.label.slice(0, 80) : '',
    format: typeof value.format === 'string' ? value.format.slice(0, 20) : '',
    lossless: value.lossless === true,
    bitrate: positiveNumber(value.bitrate),
    bitDepth: positiveNumber(value.bitDepth),
    sampleRate: positiveNumber(value.sampleRate),
  };
};

/** Render actual resolved quality only. A requested preference cannot certify an audio source. */
export function formatAudioQuality(status, { compact = false } = {}) {
  const quality = qualitySnapshot(status?.quality);
  if (!quality && status?.source === PUBLIC_OUTER_SOURCE && status?.kind === 'full' && !['error', 'idle'].includes(status?.state)) return compact ? '音质未确认' : '网易云公开外链 · 音质参数未提供';
  if (!quality || status?.state === 'error' || status?.state === 'idle') return '';
  const format = quality.format.toUpperCase();
  let label;
  if (quality.lossless) {
    const level = quality.level.trim().toLowerCase();
    // Platform tier names alone do not verify a file's bit depth/sample rate.
    const confirmedHiRes = level === 'hires' && knownHiResParameters(quality)
      && (quality.bitDepth > 16 || quality.sampleRate > 48000);
    const actualLabel = level === 'jymaster' ? '母带' : confirmedHiRes ? 'Hi-Res' : '无损';
    label = `${format ? `${format} ` : ''}${actualLabel}`;
  } else if (quality.bitrate) {
    label = `${format ? `${format} ` : ''}${Math.round(quality.bitrate / 1000)}${compact ? 'k' : 'kbps'}`;
  } else if (format) label = `${format} · 有损`;
  else label = quality.label && !/无损|lossless|hi[ -]?res|母带/i.test(quality.label) ? quality.label : '音质未确认';
  if (compact) return label;
  const details = [];
  if (quality.bitDepth) details.push(`${quality.bitDepth} bit`);
  if (quality.sampleRate) details.push(`${Number((quality.sampleRate / 1000).toFixed(2))} kHz`);
  if (quality.lossless && quality.bitrate) details.push(`${Math.round(quality.bitrate / 1000)} kbps`);
  const limited = status.qualityLimited && !status.fallbackReason
    ? quality.lossless ? '（更高档位未获平台提供）' : '（当前授权可用音质，无损不可用）'
    : '';
  return `${label}${details.length ? ` · ${details.join(' / ')}` : ''}${limited}`;
}

const NEXT_PRELOAD_TIMEOUT = 6_000;
const NEXT_SOURCE_MAX_AGE = 40_000;
const STANDARD_RESERVE = 6;
const LOSSLESS_RESERVE = 8;
const RECOVERY_RESERVE = 3;
const SOURCE_RECOVERY_TIMEOUT = 9_000;
const ZERO_DURATION_GRACE_MS = 2_500;
const TIMELINE_TOLERANCE = 3;
const differentTimeline = (actual, expected) => Number.isFinite(actual) && expected > 0
  && (actual <= 0 || Math.abs(actual - expected) > TIMELINE_TOLERANCE);
const STALL_SAMPLE_MS = 1_000;
const MEDIA_STALL_MS = 5_000;
// A running decoder on WebKit can still output the old segment after
// reporting a new time. Only drain a confirmed overlap with earlier output.
const ACTIVE_SEEK_DRAIN_MS = 1_650;
const METADATA_PROGRESS_LIMIT_MS = 15_000;
// Chromium can finish downloading a small file before it refines its duration.
const loadingOrCached = media => media.networkState === 2 || media.networkState === 1;
const RESOLVE_RETRY_DELAY = 2_100;
const ALTERNATE_TIMEOUT = 20_000;
const ALTERNATE_RETRY = 15_000;
const UPGRADE_WARMUP = 2_000;
const HANDOFF_TOLERANCE = .12;
const PRELOAD_SEEK_LEAD = 1.5;
const AUDIO_HANDOFF_MS = 75;
const HANDOFF_CATCHUP_MS = 1800;
const ALTERNATE_EVENTS = ['progress', 'canplay', 'seeked', 'playing'];

function resolvedMediaURL(value, resolved, trackId) {
  if (resolved?.source === 'kugou' || resolved?.resolvedPlatform === 'kugou' || (trackId?.startsWith('kugou:') && resolved?.source !== 'catalog-media')) {
    return new URL(checkedKugouURL(resolved, trackId));
  }
  const url = new URL(value);
  if ((resolved?.source === 'catalog-media' && !isCatalogMediaURL(url))
    || (url.protocol !== 'https:' && !isBilibiliMediaURL(url) && !isCatalogMediaURL(url)) || url.username || url.password) {
    throw new Error('平台没有返回安全的音频地址。');
  }
  return url;
}

function bufferedAhead(media, position = media.currentTime, unknown = 0) {
  try {
    const ranges = media.buffered;
    if (!ranges?.length) return unknown;
    for (let index = 0; index < ranges.length; index++) {
      const end = ranges.end(index);
      if (ranges.start(index) <= position + .05 && end >= position) return end - position;
    }
    return 0;
  } catch { return unknown; } // Detached media can invalidate a buffered range.
}

// A prior seek can expose a nonzero currentTime even on a silent decoder.
// Check for actual playback at the position we are leaving.
function playedAt(media, position) {
  try {
    const ranges = media.played;
    for (let i = 0; i < ranges?.length; i++) {
      if (ranges.start(i) < position && ranges.end(i) >= position - .05) return true;
    }
  } catch { /* No proof of prior output on a detached decoder. */ }
  return false;
}

function temporaryResolveFailure(error) {
  return !['rejected', 'missing', 'incomplete'].includes(error?.playback?.platformLogin)
    && (['NETWORK_ERROR', 'INVALID_RESPONSE', 'RESOLVE_AUTH_CHANGED'].includes(error?.code)
      || [429, 500, 502, 503, 504].includes(error?.status));
}

/** Keep one active media element for the shared timeline and its playback events. */
export class AudioPlayer {
  constructor(client, {
    onStatus, onError, onBlocked, onTrackEnded, audio = null, syncInterval = 250,
    monotonicNow = () => performance.now(),
    resolvePublicAudioURL = null, appleMusic = null,
    eventTarget = typeof window !== 'undefined' ? window : null,
    visibilityTarget = typeof document !== 'undefined' ? document : null,
    storage = deviceStorage(), startTimeout = 10_000,
    createPreloadAudio = () => typeof globalThis.Audio === 'function' ? new globalThis.Audio() : null,
  } = {}) {
    this.client = client;
    this.audio = audio || new Audio();
    this._appleMusic = appleMusic;
    this._appleChoice = 'auto';
    this._appleUnavailable = false;
    this._failedRoomPlatforms = [];
    this._ordinaryAudio = null;
    this._drift = new PlaybackDrift();
    this._intentSeek = null;
    this._seekWait = null;
    this._monotonicNow = monotonicNow;
    this._resolvePublicAudioURL = resolvePublicAudioURL;
    this.audio.preload = 'metadata';
    this._storage = storage;
    this._qualityPreference = 'auto';
    this._weakNetwork = false;
    this._normalizeLoudness = false;
    this._loudnessDb = null;
    try {
      const saved = storage?.getItem(AUDIO_QUALITY_STORAGE_KEY);
      if (isQualityPreference(saved)) this._qualityPreference = saved;
      this._weakNetwork = storage?.getItem(WEAK_NETWORK_STORAGE_KEY) === '1';
      this._normalizeLoudness = storage?.getItem(LOUDNESS_STORAGE_KEY) === '1';
    } catch { /* A disabled storage area must not prevent playback. */ }
    this._flacSupported = null;
    try {
      if (typeof this.audio.canPlayType === 'function') {
        this._flacSupported = Boolean(this.audio.canPlayType('audio/flac') || this.audio.canPlayType('audio/x-flac'));
      }
    } catch { /* Unknown capability: let the real media decoder decide. */ }
    this._codecFallback = false;
    this._serverFallbackReason = null;
    // Do not set crossOrigin: ordinary cross-origin media playback needs no audio proxy.
    this._onStatus = onStatus;
    this._onError = onError;
    this._onBlocked = onBlocked;
    this._onTrackEnded = onTrackEnded;
    this._status = { state: 'idle', kind: null, currentId: null, quality: null, requestedQuality: null, qualityLimited: false, qualityPreference: this._qualityPreference, effectiveQuality: this._effectiveQuality(), weakNetwork: this._weakNetwork, fallbackReason: this._browserFallbackReason() || null };
    this._currentId = null;
    this._generation = 0;
    this._abort = null;
    this._loading = null;
    this._playPromise = null;
    this._playbackActivated = false;
    this._renderedOutput = null;
    this._readyReport = null;
    this._scheduledStart = null;
    this._next = null;
    this._alternate = null;
    this._alternateRetryAt = 0;
    this._standardRetryAt = 0;
    this._alternateAudio = null;
    this._audioFade = null;
    this._upgradedThisTrack = false;
    this._bufferingSince = null;
    this._createPreloadAudio = createPreloadAudio;
    this._roomStart = null;
    this._startTimeout = Math.min(10_000, Math.max(1, Number(startTimeout) || 10_000));
    this._sourceRecovery = null;
    this._durationWait = null;
    this._metadataSince = null;
    this._resumeSourceOnSync = null;
    this._sourceRecoveryUsed = false;
    this._ending = false;
    this._destroyed = false;
    this._kind = null;
    this._source = null;
    this._shared = false;
    this._sharingAvailable = false;
    this._publicOuter = false;
    this._url = null;
    this._quality = null;
    this._requestedQuality = null;
    this._qualityLimited = false;
    this._playbackKey = null;
    this._endedKey = null;
    this._wasConnected = true;
    this._wasLocallyPaused = false;
    this._buffering = false;
    this._needsAlignment = false;
    this._eventTarget = eventTarget;
    this._visibilityTarget = visibilityTarget;
    this._awaitingForeground = false;
    this._resume = () => {
      if (this._destroyed) return;
      if (this._visibilityTarget?.hidden) {
        this._discardAlternate();
        this._drift.background();
        this._setRate(1);
        return;
      }
      this._awaitingForeground = false;
      if (this._status.code === 'AWAITING_FOREGROUND') this._setStatus('ready');
      this._sync(this._readPlaybackState());
    };
    this._stallSample = null;
    this._autoStart = null;
    this._listeningSample = null;
    this._handlers = {
      loadedmetadata: () => this._durationWait ? this._checkDurationWait() : this._metadataReady(true),
      durationchange: () => {
        if (this._durationWait) return this._checkDurationWait();
        // WebViews can refine their initial estimate after loadedmetadata.
        // This event alone must never promote an unverified public source.
        if (this._kind === 'full' && this.audio.readyState >= 1 && Number.isFinite(this.audio.duration)) {
          this._validateTimeline(this._readPlaybackState());
        }
      },
      canplay: () => this._durationWait ? this._checkDurationWait() : this._canPlay(),
      timeupdate: () => this._observeTime(),
      progress: () => {
        // WebKit sometimes reports seeked before receiving the target bytes.
        if (this._intentSeek && (this._seekWait || this._intentSeek.awaitingRange) && !this.audio.seeking) this._settleSeek();
        // Before metadata, Chrome may download for over 12s at 144 kb/s
        // while reporting zero buffered ranges. Only credit this very load.
        const sample = this._stallSample;
        if (this.audio.readyState === 0 && sample?.media === this.audio && sample.generation === this._generation) {
          sample.lastProgress = this._monotonicNow();
        }
      },
      stalled: () => {
        const sample = this._stallSample;
        if (sample?.media === this.audio && sample.generation === this._generation) sample.stalled = true;
      },
      seeking: () => {
        // While seeking across a known gap, a native decoder can output
        // the old position even before sending seeked. Keep this local.
        const seek = this._seekWait;
        if (seek && seek.media === this.audio && seek.generation === this._generation
          && this.audio.seeking && !this.audio.paused
          && bufferedAhead(this.audio, seek.target, null) === 0) {
          this._finishAudioFade();
          // A decoder that entered waiting can resume immediately after
          // the last seeked. WebKit can retain a block of the prior audio.
          seek.suppressUntil = this.audio.readyState >= 3 ? 'drain' : 'seeked';
          this.audio.volume = 0;
        }
        this._listeningSample = null;
        if (!this._stallSample?.adjusting) this._stallSample = null;
        if (this._autoStart) this._autoStart.position = this.currentTime;
      },
      seeked: () => {
        const state = this._readPlaybackState();
        const sample = this._stallSample;
        if (sample?.adjusting && !this.audio.seeking) {
          sample.time = this.currentTime;
          sample.adjusting = false;
        }
        if (this._seekWait && !this.audio.seeking) {
          this._seekWait.landed = this.currentTime;
          this._seekWait.landedAt = this._monotonicNow();
        }
        if (this._needsAlignment) this._sync(state);
        else this._settleSeek();
        if (!this.audio.seeking && this._seekWait?.suppressUntil === 'seeked' && !state.localRoomPaused) {
          const seek = this._seekWait;
          // Near a range boundary we can pause before waiting. WebKit may
          // then report seeked with no target bytes and play the old block.
          if (seek.roomResume && bufferedAhead(this.audio, this.currentTime, Infinity) < .03) seek.suppressUntil = 'drain';
          else this._restoreSeekVolume(seek);
        }
        // Chromium can fire only seeked if the final solo snapshot pauses
        // the element before the seek reaches its end. Require BOTH clocks.
        if (this.audio.ended && !state.playing && state.soloFinishedNaturally) void this._handleEnded();
      },
      playing: () => {
        if (this._durationWait) return this._checkDurationWait();
        if (this._kind !== 'full' || ['error', 'blocked'].includes(this._status.state)) { this._pause('playback-guard'); return; }
        if (this.audio.paused) return;
        const seek = this._seekWait;
        if (seek?.roomResume && seek.suppressUntil === 'seeked' && seek.media === this.audio) {
          if (!seek.fromWaiting || this.audio.seeking || bufferedAhead(this.audio, this.currentTime, Infinity) < .03) {
            seek.suppressUntil = 'drain';
          }
        }
        this._buffering = false;
        this._bufferingSince = null;
        // Let the requested stream start before opening another decoder.
        if (this._sourceRequestQuality === 'standard') {
          this._alternateRetryAt = Math.max(this._alternateRetryAt, Date.now() + UPGRADE_WARMUP);
        }
        const state = this._readPlaybackState();
        if (state.playing && !this._ending && (state.connected !== false || this._canHoldRoomAudio(state))) {
          this._playbackActivated = true;
          if (state.connected !== false) this._correctDrift();
          this._setStatus('playing');
        }
      },
      waiting: () => {
        this._listeningSample = null;
        if (this._autoStart && this.audio.readyState < 3) this._autoStart.starved = true;
        this._finishAudioFade();
        this._buffering = true;
        this._bufferingSince ??= Date.now();
        if (this._alternate?.tier === 'lossless') this._discardAlternate(ALTERNATE_RETRY);
        this._releasePreload(this._next);
        if (this._readPlaybackState().playing && !this._ending && !['blocked', 'error'].includes(this._status.state)) this._setStatus('loading');
      },
      ended: () => this._handleEnded(),
      error: () => this._handleMediaError(),
    };
    for (const event of ['pause', 'waiting', 'stalled', 'playing', 'canplay', 'seeking', 'seeked', 'ended', 'error']) {
      const handler = this._handlers[event];
      this._handlers[event] = () => {
        this._reportDiagnostic(`media-${event}`, { mediaErrorCode: this.audio.error?.code });
        handler?.();
      };
    }
    for (const [event, handler] of Object.entries(this._handlers)) this.audio.addEventListener(event, handler);
    const onPlaybackState = state => this._sync(state);
    this._unsubscribe = client.subscribePlayback?.(onPlaybackState) ?? client.subscribe(onPlaybackState);
    this._unsubscribeApple = appleMusic?.subscribe(() => {
      if (!this._currentId?.startsWith('apple:') || this._preparingApple
        || (this._appleChoice !== 'auto' && this._source !== 'apple-music')) return;
      this._appleUnavailable = false;
      this._failedRoomPlatforms = [];
      void this.reloadSource();
    });
    this._eventTarget?.addEventListener('pageshow', this._resume);
    this._visibilityTarget?.addEventListener('visibilitychange', this._resume);
    this._syncTimer = syncInterval > 0 ? setInterval(() => this._sync(this._readPlaybackState()), syncInterval) : null;
    this._syncTimer?.unref?.();
    this._stallTimer = setInterval(() => this._checkStall(), STALL_SAMPLE_MS);
    this._stallTimer?.unref?.();
    this._sync(this._readPlaybackState());
  }

  _readPlaybackState() {
    return this.client.getPlaybackState?.() ?? this.client.getState();
  }

  _reportDiagnostic(type, data = {}) {
    if (this._destroyed) return;
    const state = this._readPlaybackState();
    this.client.reportDiagnostic?.(type, {
      trackId: this._currentId, currentTime: this.currentTime,
      revision: state.revision, playbackVersion: state.playbackVersion, hidden: Boolean(this._visibilityTarget?.hidden),
      expectedPosition: this.client.getExpectedPosition(), bufferedAhead: bufferedAhead(this.audio),
      readyState: this.audio.readyState, networkState: this.audio.networkState,
      playbackRate: this.audio.playbackRate, paused: Boolean(this.audio.paused),
      playing: Boolean(state.playing), connected: state.connected !== false,
      ...(data.code === 'AUDIO_TIMELINE_MISMATCH' ? {
        duration: this.audio.duration === 0 ? 0 : positiveNumber(this.audio.duration) ?? undefined,
        expectedDuration: positiveNumber(state.current?.duration) ?? undefined,
      } : {}),
      shared: this._shared, ...data,
    });
  }

  _pause(reason) {
    if (!this.audio.paused) this._reportDiagnostic('media-pause', { action: reason });
    // A native play() interrupted by pause need not settle promptly. A later
    // resume must not wait for it or inherit its permission/codec failure.
    this._playPromise = null;
    this._autoStart = null;
    this._listeningSample = null;
    this._stallSample = null;
    if (this._renderedOutput) this._renderedOutput.position = null;
    this.audio.pause();
  }

  _checkStall() {
    const state = this._readPlaybackState();
    // A source awaiting verification has no running clock or play() promise.
    // This also covers solo selections which deliberately start paused.
    if (this._metadataSince !== null && !this._sourceRecovery && !this._durationWait
      && !this._destroyed && !this._loading && this._url && state.currentId === this._currentId
      && state.connected !== false && !state.scopeChanging && !state.localRoomPaused
      && this._monotonicNow() - this._metadataSince >= METADATA_PROGRESS_LIMIT_MS) {
      if (this._source === 'kugou' && this.audio.readyState >= 1
        && (!this.audio.currentSrc || this.audio.currentSrc === this._url)) {
        this._metadataReady(true);
        return;
      }
      if (!this._tryOtherRoomPlatform()) this._fail(Object.assign(
        new Error('等待音源时长超时，请点播放重试或换一个版本。'),
        { code: this._publicOuter ? 'PUBLIC_AUDIO_UNAVAILABLE' : 'MEDIA_STALLED' }));
      return;
    }
    // Android can pause during a seek and never signal seeked/canplay.
    // Only watch a pending automatic play or a decoder still waiting for
    // data. A normal paused output must not start a source request.
    const pending = this._playPromise || (this._buffering || this._seekWait) && this._status.state === 'loading'
      && (this.audio.seeking || this.audio.readyState < 3);
    if (this._destroyed || !state.playing || state.connected === false || state.scopeChanging || state.localRoomPaused
      || state.transition || state.startInMs || this._ending || this._sourceRecovery || this._loading
      || state.currentId !== this._currentId || !this._url || this._kind !== 'full'
      || (this.audio.paused && !pending) || this.audio.ended || ['blocked', 'error'].includes(this._status.state)) {
      this._stallSample = null;
      return;
    }
    // A pending play() or an open HTTP connection can hang indefinitely without
    // an error event. Measure the media clock, not a single waiting/stalled event.
    const sample = this._stallSample;
    const key = this._timelineKey(state);
    const now = this._monotonicNow();
    const time = this.currentTime;
    const ahead = bufferedAhead(this.audio);
    // The timer can run between assigning currentTime and receiving
    // seeking. A transient readyState drop is part of that same jump.
    const same = sample?.key === key && sample.generation === this._generation && sample.media === this.audio;
    if (same && sample.correctedAt != null && now - sample.correctedAt < STALL_SAMPLE_MS) return;
    if (!same || Math.abs(time - sample.time) >= .1 || (this.audio.readyState < 3 && ahead > sample.ahead + .1)) {
      this._stallSample = { key, generation: this._generation, media: this.audio, time, ahead, since: now };
      return;
    }
    if (sample.adjusting && !this.audio.seeking) sample.adjusting = false;
    if (now - sample.since < MEDIA_STALL_MS || this._alternate?.tier === 'standard') return;
    if (this.audio.readyState === 0 && now - sample.since < METADATA_PROGRESS_LIMIT_MS) {
      // Before metadata Chromium withholds progress on an opaque media load.
      // A slow external stream can still be receiving its first decoder block.
      // Do not retry it early unless the browser reports a stall, or visible
      // progress has actually stopped. Never extend a mid-song stall this way.
      if (Number.isFinite(sample.lastProgress)) {
        if (now - sample.lastProgress < MEDIA_STALL_MS) return;
      } else if (!sample.stalled && !this.audio.crossOrigin && this.audio.networkState === 2
        && this.audio.currentSrc === this._url && this.audio.ownerDocument?.location?.origin
        && new URL(this._url).origin !== this.audio.ownerDocument.location.origin) return;
    }
    this._stallSample = null;
    this._reportDiagnostic('playback-stall', { duration: Math.round((now - sample.since) / 1000),
      code: this.audio.readyState < 3 ? 'WAITING_FOR_DATA' : 'CLOCK_STOPPED' });
    const error = Object.assign(new Error(this.audio.readyState >= 3
      ? '本机播放进度停滞，请点播放重试。' : '本机播放进度停滞，请检查网络后重试。'), { code: 'MEDIA_STALLED' });
    if (this._publicOuter || !this._beginSourceRecovery(error, {
      stage: 'stall', fresh: true, quality: this._sourceRequestQuality || undefined,
    })) this._fail(error);
  }

  get currentTime() { return Number(this.audio.currentTime) || 0; }
  get blocked() { return this._status.state === 'blocked'; }
  // Once Android has released its playback service we cannot safely
  // reacquire focus in the background. Wait for visibility or a real play
  // command. This changes neither the room state nor the user's pause.
  deferBackgroundResume() {
    const state = this._readPlaybackState();
    if (this._destroyed || !this._visibilityTarget?.hidden || !this.audio.paused
      || state.connected !== false || !state.playing || state.localRoomPaused || state.scopeChanging
      || this._status.state !== 'disconnected') return;
    this._awaitingForeground = true;
    this._reportDiagnostic('room-sync', { action: 'await-foreground' });
    this._waitForForeground();
  }

  _waitForForeground() {
    this._setStatus('blocked', { code: 'AWAITING_FOREGROUND', message: '断网较久，打开同频或按系统播放键继续。' });
  }
  getStatus() {
    const pending = this._resumeSourceOnSync;
    return { ...this._status, pendingStart: Boolean(this._roomStart),
      ...(pending && !pending.manualOnly && this._status.state === 'error' ? { pendingSourceResume: true } : {}),
      quality: this._status.quality ? { ...this._status.quality } : null, qualityOptions: this.getQualityOptions(),
      loudnessNormalization: this._normalizeLoudness, loudnessGainDb: this._loudnessDb };
  }

  /** Temporarily silence local output while keeping the playback timeline running. */
  silenceForPreview() {
    if (this._destroyed) return;
    const release = () => {
      if (this._previewRelease !== release || this._destroyed) return;
      this._previewRelease = null;
      this.audio.muted = Boolean(this._readPlaybackState().muted || this._durationWait);
    };
    this._previewRelease = release;
    this._finishAudioFade();
    this.audio.muted = true;
    this._listeningSample = null;
    return release;
  }

  /** Keep the original gesture alive until its matching room start is acknowledged. */
  beginRoomStart() {
    const state = this._readPlaybackState();
    if (this._destroyed || state.localRoomPaused || state.playing || state.transition || state.connected === false || !state.user?.username
      || !this._currentId || state.currentId !== this._currentId || !this._url || this._kind !== 'full'
      || this._ending || this._status.state === 'error') return null;
    this.finishRoomStart(this._roomStart);
    this._correctDrift(true);
    const start = {
      currentId: this._currentId, generation: this._generation, username: state.user.username, scope: state.scopeVersion,
      version: Number.isFinite(state.playbackVersion) ? state.playbackVersion : state.revision,
      expiresAt: Date.now() + this._startTimeout,
    };
    // One gesture can cover the original decoder and its one bounded recovery.
    // Only the current decoder may resolve it, and neither can extend its lifetime.
    start.result = new Promise(resolve => { start.settle = resolve; });
    this._roomStart = start;
    start.timer = setTimeout(() => this.finishRoomStart(start), this._startTimeout);
    start.timer.unref?.();
    return start;
  }

  isRoomStartPending(start) {
    if (!start || this._roomStart !== start) return false;
    const state = this._readPlaybackState();
    if (this._destroyed || Date.now() >= start.expiresAt || this._generation !== start.generation
      || this._currentId !== start.currentId || state.currentId !== start.currentId
      || state.connected === false || state.localRoomPaused || state.localSoloPaused || state.user?.username !== start.username || state.playing
      || state.scopeChanging || state.scopeVersion !== start.scope || state.transition || state.soloNeedsTakeover
      || (Number.isFinite(state.playbackVersion) ? state.playbackVersion : state.revision) !== start.version) {
      this.finishRoomStart(start);
      return false;
    }
    return true;
  }

  cancelRoomStart() {
    if (!this._roomStart) return false;
    this.finishRoomStart(this._roomStart);
    return true;
  }

  _resumeVerifiedStart() {
    const start = this._roomStart;
    if (!start?.awaitingSource || !this.isRoomStartPending(start)) return false;
    start.awaitingSource = false;
    void this.unlock(start);
    return true;
  }

  finishRoomStart(start) {
    if (!start || this._roomStart !== start) return;
    this._roomStart = null;
    clearTimeout(start.timer);
    start.settle(false);
    const state = this._readPlaybackState();
    // Never pause another listener's legitimate shared start, or a newer source.
    if ((!state.playing || state.connected === false) && this._generation === start.generation && this._currentId === start.currentId) {
      this._pause('playback-guard');
      this._setRate(1);
      if (!this._destroyed && !['error', 'blocked'].includes(this._status.state)) this._setStatus('paused');
      this._observeTime();
    }
  }
  getQualityPreference() { return this._qualityPreference; }
  getQualityOptions() {
    return AUDIO_QUALITY_PREFERENCES.map(option => {
      const sourceLimited = this._publicOuter && option.value !== 'auto';
      const browserLimited = this._flacSupported === false && ['lossless', 'hires'].includes(option.value);
      return { ...option, disabled: sourceLimited || browserLimited, disabledReason: sourceLimited ? 'public-source' : browserLimited ? 'browser' : null };
    });
  }
  _effectiveQuality(codecFallback = this._codecFallback) {
    return (codecFallback || this._flacSupported === false) && ['auto', 'lossless', 'hires'].includes(this._qualityPreference) ? 'high' : this._qualityPreference;
  }

  usesWeakNetwork() {
    return this._weakNetwork && ['auto', 'lossless', 'hires'].includes(this._qualityPreference);
  }

  _startingQuality(trackId = this._currentId, codecFallback = false) {
    const useStandard = this.usesWeakNetwork() && /^(netease|qq):/.test(trackId || '');
    return useStandard ? 'standard' : this._effectiveQuality(codecFallback);
  }

  setWeakNetwork(enabled) {
    if (this._destroyed || Boolean(enabled) === this._weakNetwork) return;
    this._weakNetwork = Boolean(enabled);
    try { this._storage?.setItem(WEAK_NETWORK_STORAGE_KEY, enabled ? '1' : '0'); }
    catch { /* The preference remains usable for this page. */ }
    this._discardNext();
    this._discardAlternate();
    this._alternateRetryAt = 0;
    this._standardRetryAt = 0;
    const state = this._readPlaybackState();
    const beforePlayback = this._currentId && !this._publicOuter && state.connected !== false
      && !state.transition && !state.startInMs && (!this._url || this.audio.paused && !state.playing);
    const preferred = this._startingQuality();
    if (beforePlayback && preferred !== this._sourceRequestQuality
      && (this.usesWeakNetwork() || this._sourceRequestQuality === 'standard')) {
      void this.reloadSource();
      return;
    }
    const { message, code, previewEnded } = this._status;
    this._setStatus(this._status.state, { message, code, previewEnded });
    this._sync(state);
  }
  setLoudnessNormalization(enabled) {
    if (this._destroyed || Boolean(enabled) === this._normalizeLoudness) return;
    this._normalizeLoudness = Boolean(enabled);
    try { this._storage?.setItem(LOUDNESS_STORAGE_KEY, enabled ? '1' : '0'); }
    catch { /* Keep the preference in memory for this page. */ }
    this._sync(this._readPlaybackState());
    this._onStatus?.(this.getStatus());
  }
  _browserFallbackReason() {
    if (this._source === 'apple-music' || (isCatalogPlayback(this._source) && !this._kugouAccountSource)) return '';
    if (!['auto', 'lossless', 'hires'].includes(this._qualityPreference)) return '';
    if (this._codecFallback) return '浏览器未能解码此无损音源，已改为请求高品质音源。';
    return this._flacSupported === false ? '此浏览器不支持 FLAC，已改为请求高品质音源。' : '';
  }
  async setQualityPreference(value) {
    if (!isQualityPreference(value)) throw new Error('无效的音质选项。');
    const option = this.getQualityOptions().find(option => option.value === value);
    if (option?.disabled) throw new Error(option.disabledReason === 'public-source' ? '此曲的公开外链不支持指定音质，请选择自动。已保存的设备偏好会保留。' : '此浏览器不支持 FLAC，请选择自动、标准或高品质。');
    if (this._destroyed || value === this._qualityPreference) return false;
    this._qualityPreference = value;
    this._codecFallback = false;
    try { this._storage?.setItem(AUDIO_QUALITY_STORAGE_KEY, value); } catch { /* Continue with an in-memory preference. */ }
    if (!this._currentId) { this._setStatus('idle'); return true; }
    if (this._source === 'apple-music' || (isCatalogPlayback(this._source) && !this._kugouAccountSource)) {
      this._setStatus(this._status.state, { message: this._status.message, code: this._status.code });
      return true;
    }
    const state = this._readPlaybackState();
    this._discardNext();
    this._discardAlternate();
    const quality = this._startingQuality();
    if (state.connected === false || state.scopeChanging || state.localRoomPaused || state.transition
      || state.startInMs || this._sourceRecovery || state.currentId !== this._currentId) {
      this._qualityChange = quality === this._sourceRequestQuality ? null : 'deferred';
      const { message, code, previewEnded } = this._status;
      this._setStatus(this._status.state, { message, code, previewEnded });
      return true;
    }
    if (this._url && this._kind === 'full' && !this._publicOuter && !this.audio.paused) {
      // Keep the current decoder alive while resolving and testing a replacement.
      // A late/failed response must never clear a good, already buffered stream.
      this._finishAudioFade();
      this._alternateRetryAt = this._standardRetryAt = 0;
      this._upgradedThisTrack = false;
      if (quality === this._sourceRequestQuality) this._qualityChange = null;
      else if (!state.playing || this._ending || this._loading || this._buffering
        || this._visibilityTarget?.hidden || this._status.state !== 'playing'
        || !(this.audio.duration - this.currentTime > RECOVERY_RESERVE + 1)) {
        this._qualityChange = 'deferred';
      } else {
        this._qualityChange = 'pending';
        this._prepareAlternate('preference', this._playbackKey, quality);
      }
      this._setStatus(this._status.state, { message: this._status.message });
      return true;
    }
    await this.reloadSource();
    return true;
  }

  _waitingForSeek() {
    const seek = this._seekWait;
    if (!seek || seek.media !== this.audio || seek.generation !== this._generation || seek.key !== this._playbackKey) return false;
    if (seek.suppressUntil && this._wasLocallyPaused && this.audio.paused) return true;
    const moved = this.currentTime - (seek.landed ?? seek.target);
    if (this.audio.seeking || this.audio.readyState < 3 || moved < .03) return true;
    if (seek.suppressUntil !== 'drain') return false;
    // A native decoder can still drain audio queued before this seek.
    // Let the old block drain, then reapply the user's latest volume.
    const now = this._monotonicNow();
    const since = now - (seek.landedAt ?? seek.now);
    if (seek.queuedOutput) return since < ACTIVE_SEEK_DRAIN_MS;
    if (seek.roomResume && now - (seek.resumeLandedAt ?? seek.landedAt ?? seek.now) < ACTIVE_SEEK_DRAIN_MS) return true;
    return (this._intentSeek === seek && since < MAX_SEEK_RANGE_WAIT_MS) || (moved < .42 && since < 520);
  }

  _endSeekWait() {
    if (this._seekWait?.suppressUntil) this._restoreSeekVolume(this._seekWait);
    this._seekWait = null;
  }

  _restoreSeekVolume(seek) {
    seek.suppressUntil = null;
    if (seek.media !== this.audio) return;
    // Respect a changed slider or normalization setting, even on failure.
    this.audio.volume = normalizedVolume(deviceVolume(this._readPlaybackState()), this._loudnessDb, this._normalizeLoudness);
  }

  _clockStopped() {
    const output = this._renderedOutput;
    if (!output || output.generation !== this._generation || output.key !== this._playbackKey
      || output.media !== this.audio || output.position == null || this.audio.paused || this.audio.ended) return false;
    // A seek can advance the reported position without rendering anything.
    // Keep a stationary clock local across that single automatic correction.
    const sample = this._stallSample;
    const correcting = sample?.correctedAt != null && sample.media === this.audio
      && sample.key === output.key && sample.generation === output.generation;
    const position = correcting ? sample.time : output.position;
    return this.currentTime === position && this._monotonicNow() - output.since >= STALL_SAMPLE_MS;
  }

  _setStatus(state, extra = {}) {
    // WebKit can report seeked and HAVE_FUTURE_DATA with the clock frozen
    // outside every buffered range. Until this output actually advances,
    // keep the local pause action instead of pausing the entire room.
    if (this._seekWait && state === 'playing') {
      if (this._waitingForSeek()) state = 'loading';
      else this._endSeekWait();
    } else if (this._seekWait && (!['loading', 'local-paused'].includes(state) || this._seekWait.generation !== this._generation)) {
      this._endSeekWait();
    }
    // Keep the original recovery deadline. As soon as a complete sample
    // interval has passed with no progress, pause must affect only this
    // output, including system keys issued before recovery starts.
    if (state === 'playing' && this._clockStopped()) {
      state = 'loading';
      extra = { ...extra, code: 'CLOCK_STOPPED' };
    }
    const weakNetworkReason = !isCatalogPlayback(this._source) && this._sourceRequestQuality === 'standard' && this.usesWeakNetwork()
      ? '弱网优化正在播放标准音质。' : '';
    const next = {
      state, kind: this._kind, source: this._source, currentId: this._currentId,
      pendingStart: Boolean(this._roomStart),
      ...(this._currentId?.startsWith('apple:') ? {
        sourceChoice: this._appleChoice, resolvedPlatform: this._resolvedPlatform,
        sourceReason: this._sourceReason,
      } : {}),
      ...(state === 'loading' && this._seekWait?.roomResume && this._seekWait.suppressUntil ? { resumingRoom: true } : {}),
      ...(this._shared ? { shared: true } : {}),
      quality: this._quality ? { ...this._quality } : null,
      requestedQuality: this._requestedQuality, qualityLimited: this._qualityLimited || Boolean(this._browserFallbackReason()),
      qualityPreference: this._qualityPreference, effectiveQuality: this._effectiveQuality(),
      weakNetwork: this._weakNetwork,
      ...(this._qualityChange ? { qualityChange: this._qualityChange } : {}),
      fallbackReason: combineReasons(weakNetworkReason, this._browserFallbackReason(), this._serverFallbackReason) || null,
      ...extra,
    };
    if (JSON.stringify(next) === JSON.stringify(this._status)) return;
    this._status = next;
    this._onStatus?.(this.getStatus());
  }

  _observeTime() {
    if (!this._currentId) return;
    if (this._intentSeek?.awaitingRange || (this._seekWait?.suppressUntil && this._intentSeek)) this._settleSeek();
    if (this._seekWait?.suppressUntil && !this._waitingForSeek()) this._endSeekWait();
    const state = this._readPlaybackState();
    const active = !this._durationWait && this._kind === 'full' && this.audio.readyState >= 1 && Boolean(this._url)
      && (state.connected !== false || this._canHoldRoomAudio(state)) && ['playing', 'paused', 'ready'].includes(this._status.state);
    this.client.setAudioPosition?.(this.currentTime, { trackId: this._currentId, active });
    if (active && this._status.state === 'playing' && !this.audio.paused && !this.audio.ended && !this.audio.seeking
      && state.playing && state.currentId === this._currentId && !state.localRoomPaused && !state.scopeChanging) {
      const prior = this._renderedOutput;
      const position = this.currentTime;
      if (prior?.media !== this.audio || prior.generation !== this._generation
        || prior.key !== this._playbackKey || prior.position !== position) {
        this._renderedOutput = { id: this._currentId, scope: state.scopeVersion, generation: this._generation,
          key: this._playbackKey, media: this.audio, position, since: this._monotonicNow() };
      }
      this._observeRoomTail(state);
      const start = this._autoStart;
      if (start && this.currentTime - start.position >= .35 && this._monotonicNow() - start.at >= 300) this._autoStart = null;
    }
    if (!this.client.addListeningTime) return;
    const previous = this._listeningSample;
    const audible = !this._destroyed && active && state.currentId === this._currentId && state.playing
      && !state.transition && !state.startInMs && this._status.state === 'playing' && !this._buffering
      && !this.audio.paused && !this.audio.seeking && !this.audio.muted && state.volume > 0;
    this._listeningSample = audible ? {
      position: this.currentTime,
      observedAt: performance.now(),
      members: new Set(state.members?.map(member => member.id)),
    } : null;
    if (audible && previous) {
      const elapsed = (this._listeningSample.observedAt - previous.observedAt) / 1000;
      const progress = (this._listeningSample.position - previous.position) / (this.audio.playbackRate || 1);
      // A seek or a clock jump must never become listening time.
      if (progress > 0 && progress <= elapsed + .25) {
        const members = [...previous.members].filter(member => this._listeningSample.members.has(member));
        this.client.addListeningTime(Math.min(progress, elapsed), members);
      }
    }
  }

  // A running decoder may be consistently behind the room after startup.
  // Only ask once, while the whole tail is buffered and both clocks advance.
  _observeRoomTail(state) {
    const media = this.audio;
    if (!state.joinedRoomId || !this.client.reportRoomTail || state.connected !== true
      || state.clockTrusted !== true || !Number.isSafeInteger(state.playbackVersion)
      || state.transition || state.startInMs || this._visibilityTarget?.hidden
      || media.readyState < 3 || media.playbackRate !== 1 || media.error || media.muted || !media.volume
      || this._needsAlignment || this._buffering || this._seekWait || this._sourceRecovery || this._alternate) return;
    const position = this.currentTime;
    const left = Number(media.duration) - position;
    if (!(left > .5 && left < 3.2 && Math.abs(media.duration - state.current?.duration) <= .5)) return;
    const key = this._timelineKey(state);
    if (key === this._reportedTail || key !== this._playbackKey || bufferedAhead(media, position) < left - .05) return;
    const remaining = state.current.duration - this.client.getExpectedPosition();
    const tailMs = Math.round((left - remaining) * 1000);
    if (!Number.isFinite(remaining) || remaining < .6 || remaining > 2.4 || tailMs < 140 || tailMs > 650) return;
    const now = this._monotonicNow();
    const prior = this._tailSample;
    if (!prior || prior.key !== key || prior.generation !== this._generation || prior.media !== media
      || now - prior.now > 950 || Math.abs(tailMs - prior.tailMs) > 45
      || Math.abs((position - prior.position) * 1000 - (now - prior.now)) > 65) {
      this._tailSample = { key, now, media, generation: this._generation, position, tailMs };
      return;
    }
    if (now - prior.now < 450 || position - prior.position < .4) return;
    this._reportedTail = key;
    this._tailSample = null;
    this.client.reportRoomTail(state.currentId, state.playbackVersion, Math.min(480, tailMs));
  }

  _reportReady(state) {
    // Media in a joined room can be ready before this document has ever started playback.
    if (!state.transition || state.connected === false || state.localRoomPaused || state.currentId !== this._currentId || this.currentTime >= .1
      || (!state.joinedRoomId && !this._playbackActivated) || !this.client.reportReady || !this._url
      || this._kind !== 'full' || this.audio.readyState < 3 || this.audio.seeking || this.audio.error
      || (this.audio.currentSrc && this.audio.currentSrc !== this._url) || ['error', 'blocked'].includes(this._status.state)) return;
    const duration = Number(this.audio.duration);
    if (!Number.isFinite(duration) || duration <= 0 || differentTimeline(duration, state.current?.duration)) return;
    const key = `${state.currentId}:${state.playbackVersion}`;
    if (this._readyReport?.key === key && this._readyReport.retryAt > Date.now()) return;
    const report = { key, retryAt: Infinity };
    this._readyReport = report;
    void this.client.reportReady(state.currentId, state.playbackVersion).catch(() => {
      report.retryAt = Date.now() + 750;
    });
  }

  _clearScheduledStart() {
    if (this._scheduledStart) clearTimeout(this._scheduledStart.timer);
    this._scheduledStart = null;
  }

  _holdForRoomStart(state) {
    if (state.transition) return true;
    if (!state.playing || !(state.startInMs > 0)) return false;
    if (this._scheduledStart?.at !== state.startAt) {
      this._clearScheduledStart();
      const timer = setTimeout(() => {
        this._scheduledStart = null;
        this._sync(this._readPlaybackState());
      }, Math.ceil(state.startInMs));
      timer.unref?.();
      this._scheduledStart = { at: state.startAt, timer };
    }
    return true;
  }

  _releasePreload(next) {
    if (!next?.media) return;
    clearTimeout(next.timer);
    next.media.removeAttribute('src');
    next.media.load();
    next.media = null;
  }

  _discardNext() {
    const next = this._next;
    this._next = null;
    next?.controller.abort();
    this._releasePreload(next);
  }

  _takeNext(trackId) {
    const next = this._next;
    const now = Date.now();
    const expiresAt = next?.resolved?.expiresAt;
    const resolved = next && next.trackId === trackId && next.quality === this._startingQuality(trackId)
      && now - next.resolvedAt <= NEXT_SOURCE_MAX_AGE && (expiresAt == null || expiresAt > now + 3_000)
      ? next.resolved : null;
    this._discardNext();
    return resolved;
  }

  _preloadNext(state) {
    const trackId = state.queue?.[0];
    const quality = this._startingQuality(trackId);
    if (this._next && (this._next.trackId !== trackId || this._next.quality !== quality)) this._discardNext();
    // Bilibili checks room membership when the video becomes current. Avoid
    // preloading a proxy stream that would be superseded by a member source.
    if (this._next || this._alternate || !trackId || /^(bilibili|apple):/.test(trackId) || trackId === state.currentId || !this._playbackActivated
      || this._status.state !== 'playing' || this._buffering || this.audio.readyState < 3 || globalThis.navigator?.connection?.saveData) return;
    const remaining = (Number(this.audio.duration) || Number(state.current?.duration)) - this.currentTime;
    if (!(remaining > 0 && remaining <= NEXT_PRELOAD_WINDOW)) return;
    const next = { trackId, quality, controller: new AbortController() };
    this._next = next;
    void this.client.resolveTrack(trackId, { signal: next.controller.signal, quality: next.quality }).then(resolved => {
      if (this._next !== next || resolved?.kind !== 'full' || resolved.shared || resolved.source === PUBLIC_OUTER_SOURCE) return;
      const url = resolvedMediaURL(resolved.url, resolved, trackId);
      if (url.hostname === 'music.163.com' && url.pathname === '/song/media/outer/url') return;
      next.resolved = resolved;
      next.resolvedAt = Date.now();
      if (this._buffering || !this._readPlaybackState().playing || this.usesWeakNetwork()) return;
      const media = this._createPreloadAudio();
      if (!media) return;
      next.media = media;
      media.preload = 'auto';
      media.src = url.href;
      media.load();
      next.timer = setTimeout(() => this._releasePreload(next), NEXT_PRELOAD_TIMEOUT);
      next.timer.unref?.();
    }).catch(() => this._releasePreload(next));
  }

  _discardAlternate(retryDelay = 0) {
    const alternate = this._alternate;
    if (!alternate) return;
    this._alternate = null;
    alternate.release?.();
    alternate.controller.abort();
    clearTimeout(alternate.timer);
    clearTimeout(alternate.handoffTimer);
    const media = alternate.media;
    if (media) {
      for (const event of ALTERNATE_EVENTS) media.removeEventListener(event, alternate.check);
      media.removeEventListener('error', alternate.onError);
      media.pause();
      media.removeAttribute('src');
      media.load();
      this._alternateAudio = media;
    }
    if (alternate.tier === 'preference') {
      this._qualityChange = 'deferred';
      if (!this._destroyed && this._status.state === 'playing') this._setStatus('playing');
    } else if (alternate.tier === 'standard') this._standardRetryAt = Date.now() + retryDelay;
    else this._alternateRetryAt = Date.now() + retryDelay;
  }

  _syncAlternate(state) {
    if (this._alternate?.tier === 'preference') {
      if (this._ending || this._buffering || this._visibilityTarget?.hidden
        || this.audio.duration - this.currentTime <= RECOVERY_RESERVE) this._discardAlternate();
      else this._advanceAlternate(this._alternate, state);
      return;
    }
    if (!/^(netease|qq):/.test(this._currentId || '') || this._kind !== 'full' || this._publicOuter
      || !this._quality || this._ending
      || !this._playbackActivated || state.transition || state.startInMs
      || !state.playing || this._visibilityTarget?.hidden || ['blocked', 'error'].includes(this._status.state)) return;
    const expected = this.client.getExpectedPosition();
    const duration = this.audio.duration;
    if (!Number.isFinite(expected) || !(duration - expected > 12)) { this._discardAlternate(); return; }
    const ahead = bufferedAhead(this.audio);
    if (this._alternate) {
      if (this._alternate.tier === 'lossless' && (this._buffering || ahead < RECOVERY_RESERVE)) {
        this._discardAlternate(ALTERNATE_RETRY);
      } else if (this._alternate.tier === 'standard' && !this._buffering && ahead >= RECOVERY_RESERVE) {
        this._discardAlternate(3_000);
      } else this._advanceAlternate(this._alternate, state);
      return;
    }
    const waiting = this._bufferingSince !== null && Date.now() - this._bufferingSince >= 1500;
    if (this.usesWeakNetwork() && this._quality.lossless && waiting && Date.now() >= this._standardRetryAt) {
      this._prepareAlternate('standard', this._playbackKey);
    } else if (this.usesWeakNetwork() && this._sourceRequestQuality === 'standard' && !this._quality.lossless
      && this._flacSupported !== false && !this._codecFallback && Date.now() >= this._alternateRetryAt
      && !this._upgradedThisTrack && !this.audio.paused && !this.audio.seeking
      && this._status.state === 'playing' && !this._buffering && ahead >= STANDARD_RESERVE) {
      this._prepareAlternate('lossless', this._playbackKey);
    }
  }

  _prepareAlternate(tier, playbackKey, preference = null) {
    const trackId = this._currentId;
    const alternate = { tier, playbackKey, trackId, controller: new AbortController(), media: null };
    this._alternate = alternate;
    if (this._next?.media) this._releasePreload(this._next);
    alternate.timer = setTimeout(() => {
      if (this._alternate === alternate) this._discardAlternate(ALTERNATE_RETRY);
    }, ALTERNATE_TIMEOUT);
    alternate.timer.unref?.();
    const quality = preference ?? (tier === 'lossless' ? this._effectiveQuality(false) : 'standard');
    // Concurrent speculative FLAC downloads can fill the shared HTTP/2
    // receive window and starve room events or a second tab's first play.
    // Only the optional upgrade contends. A busy tab keeps the standard
    // stream for this song. Never queue upgrades behind earlier intents.
    if (tier === 'lossless') {
      try {
        const locks = this.audio.ownerDocument?.defaultView?.navigator?.locks;
        if (locks?.request) {
          void locks.request('tongpin-auto-lossless', { ifAvailable: true }, lock => {
            if (this._alternate !== alternate) return;
            if (!lock) return this._discardAlternate(Infinity);
            return new Promise(resolve => {
              alternate.release = resolve;
              this._loadAlternate(alternate, quality);
            });
          }).catch(() => {
            if (this._alternate === alternate) this._discardAlternate(Infinity);
          });
          return;
        }
      } catch { /* Some WebViews restrict the Locks API. Keep the normal buffered handoff. */ }
    }
    this._loadAlternate(alternate, quality);
  }

  _loadAlternate(alternate, quality) {
    const { tier, trackId } = alternate;
    void this.client.resolveTrack(trackId, { signal: alternate.controller.signal, quality, ...this._roomSourceOptions() }).then(resolved => {
      if (this._alternate !== alternate || this._currentId !== trackId) return;
      const metadata = qualitySnapshot(resolved.quality);
      const matches = tier === 'preference' ? Boolean(metadata)
        : tier === 'lossless' ? metadata?.lossless && metadata.format === 'flac'
        : metadata && !metadata.lossless && metadata.bitrate > 0 && metadata.bitrate <= 160_000;
      if (!matches || resolved.kind !== 'full' || resolved.source === PUBLIC_OUTER_SOURCE) {
        this._discardAlternate(Infinity);
        return;
      }
      const url = resolvedMediaURL(resolved.url, resolved, this._currentId);
      if (url.href === this._url || url.hostname === 'music.163.com' && url.pathname === '/song/media/outer/url') {
        this._discardAlternate(Infinity);
        return;
      }
      const state = this._readPlaybackState();
      if (state.connected === false || !state.playing || this._visibilityTarget?.hidden) {
        this._discardAlternate();
        return;
      }
      if (tier === 'lossless' && (this._buffering || bufferedAhead(this.audio) < RECOVERY_RESERVE)) {
        this._discardAlternate(ALTERNATE_RETRY);
        return;
      }
      const media = this._alternateAudio || this._createPreloadAudio();
      if (!media) { this._discardAlternate(Infinity); return; }
      this._alternateAudio = null;
      Object.assign(alternate, { media, url: url.href, resolved, quality });
      if (this.audio.parentNode && !media.parentNode) {
        media.hidden = true;
        media.setAttribute?.('aria-hidden', 'true');
        this.audio.parentNode.appendChild(media);
      }
      alternate.onError = () => {
        if (this._alternate === alternate) this._discardAlternate(Infinity);
      };
      alternate.check = () => {
        if (this._alternate !== alternate) return;
        const current = this._readPlaybackState();
        if (current.playing && current.connected !== false && !current.transition && !current.startInMs) {
          this._advanceAlternate(alternate, current);
        }
      };
      for (const event of ALTERNATE_EVENTS) media.addEventListener(event, alternate.check);
      media.addEventListener('error', alternate.onError);
      media.preload = 'auto';
      media.muted = true;
      // Zero gain also keeps the second element silent on engines that
      // honor volume when it is about to be promoted and unmuted.
      media.volume = 0;
      media.src = alternate.url;
      media.load();
      this._reportDiagnostic('alternate-source-load', { action: tier, sourceHost: url.hostname });
    }).catch(() => {
      if (this._alternate === alternate) this._discardAlternate(ALTERNATE_RETRY);
    });
  }

  _advanceAlternate(alternate, state) {
    const media = alternate.media;
    const upgrade = alternate.tier === 'lossless';
    if (!media || media.readyState < 1 || media.seeking || media.error
      || upgrade && this.audio.seeking || this.isRoomStartPending(this._roomStart)) return;
    const roomDuration = Number(state.current?.duration);
    const activeDuration = this.audio.duration;
    if (!Number.isFinite(media.duration) || !Number.isFinite(activeDuration) || Math.abs(media.duration - activeDuration) > .35
      || differentTimeline(media.duration, roomDuration)) {
      this._discardAlternate(Infinity);
      return;
    }
    if (upgrade && (this._buffering || bufferedAhead(this.audio) < RECOVERY_RESERVE)) {
      this._discardAlternate(ALTERNATE_RETRY);
      return;
    }
    const target = upgrade || alternate.tier === 'preference' ? this.currentTime : this.client.getExpectedPosition();
    const required = upgrade ? LOSSLESS_RESERVE : RECOVERY_RESERVE;
    if (!Number.isFinite(target) || target < 0 || media.duration - target <= required) return;
    const aligned = Math.abs(media.currentTime - target) <= HANDOFF_TOLERANCE;
    const enough = bufferedAhead(media, target) >= required;
    if (alternate.playing) return;
    if (alternate.started && !media.paused) {
      if (aligned && bufferedAhead(media, target) >= required - 1 && media.readyState >= 3) this._switchAudio(alternate, state);
      else if (Date.now() - alternate.started > HANDOFF_CATCHUP_MS) this._discardAlternate(ALTERNATE_RETRY);
      else media.playbackRate = Math.abs(media.currentTime - target) <= HANDOFF_TOLERANCE
        ? this.audio.playbackRate : media.currentTime < target ? 1.5 : .75;
      return;
    }
    // Ask the CDN for data near a later room position when joining mid-song.
    // Give the resulting range time to catch up before requesting another seek.
    if (!enough && !alternate.lastSeek && target > bufferedAhead(media, 0) + 1) {
      media.currentTime = Math.min(media.duration - required, target + PRELOAD_SEEK_LEAD);
      alternate.lastSeek = Date.now();
      return;
    }
    if (media.readyState < 3 || bufferedAhead(media, target + .3) < required) return;
    this._startAlternate(alternate, target + .12);
  }

  _startAlternate(alternate, target) {
    const media = alternate.media;
    media.playbackRate = this.audio.playbackRate;
    if (Math.abs(media.currentTime - target) > HANDOFF_TOLERANCE * 2) media.currentTime = target;
    alternate.playing = true;
    Promise.resolve().then(() => {
      if (this._alternate === alternate) return media.play();
    }).then(() => {
      if (this._alternate !== alternate) return;
      alternate.playing = false;
      alternate.started = Date.now();
      alternate.check();
    }).catch(() => {
      if (this._alternate === alternate) this._discardAlternate(Infinity);
    });
  }

  _switchAudio(alternate, state) {
    const key = this._timelineKey(state);
    if (this._alternate !== alternate || alternate.playbackKey !== this._playbackKey
      || alternate.playbackKey !== key || alternate.trackId !== state.currentId || this._loading) return;
    const previous = this.audio;
    const next = alternate.media;
    // Keep the previous source audible until play() resolves on the timed, buffered replacement.
    const level = previous.volume;
    const canFade = !previous.muted && level > 0 && !previous.paused && previous.readyState >= 3 && next.volume === 0;
    if (!previous.muted && next.volume !== 0) {
      this._discardAlternate(Infinity);
      return;
    }
    next.volume = 0;
    next.muted = previous.muted;
    const accept = () => {
      const current = this._readPlaybackState();
      if (this._alternate !== alternate || next.paused || next.error || next.ended
        || current.connected === false || !current.playing || current.currentId !== state.currentId
        || (current.playbackVersion ?? current.revision) !== (state.playbackVersion ?? state.revision)
        || current.localRoomPaused || current.transition || current.startInMs || next.readyState < 3 || next.seeking) {
        if (this._alternate === alternate) this._discardAlternate(Infinity);
        return;
      }
      next.muted = previous.muted;
      next.playbackRate = previous.playbackRate;
      this._commitAudio(alternate, previous, next, deviceVolume(current), canFade && !previous.muted);
    };
    if (next.paused || next.error || next.ended) { this._discardAlternate(Infinity); return; }
    // Let a per-element autoplay policy settle after unmuting before dropping the active source.
    if (!previous.muted) {
      alternate.playing = true;
      alternate.handoffTimer = setTimeout(accept, 0);
    } else accept();
  }

  _commitAudio(alternate, previous, next, level, canFade) {
    for (const [event, handler] of Object.entries(this._handlers)) {
      previous.removeEventListener(event, handler);
      next.addEventListener(event, handler);
    }
    next.removeEventListener('error', alternate.onError);
    for (const event of ALTERNATE_EVENTS) next.removeEventListener(event, alternate.check);
    this.audio = next;
    if (previous.id) {
      next.id = previous.id;
      previous.removeAttribute('id');
    }
    this._alternate = null;
    alternate.release?.();
    clearTimeout(alternate.timer);
    clearTimeout(alternate.handoffTimer);
    this._upgradedThisTrack ||= alternate.tier === 'lossless';
    this._alternateAudio = previous;
    this._audioFade = { previous, level, previousDb: this._loudnessDb };
    this._url = alternate.url;
    this._qualityChange = null;
    this._setSourceQuality(alternate.resolved, alternate.quality);
    if (canFade && next.volume === 0) this._fadeAudio();
    else this._finishAudioFade();
    this._buffering = false;
    this._bufferingSince = null;
    this._listeningSample = null;
    this._setStatus('playing');
    this._observeTime();
    this._reportDiagnostic('quality-handoff', { action: alternate.tier });
  }

  _fadeAudio() {
    const fade = this._audioFade;
    const began = performance.now();
    fade.timer = setInterval(() => {
      const mix = Math.min(1, (performance.now() - began) / AUDIO_HANDOFF_MS);
      this.audio.volume = normalizedVolume(fade.level, this._loudnessDb, this._normalizeLoudness) * mix;
      fade.previous.volume = normalizedVolume(fade.level, fade.previousDb, this._normalizeLoudness) * (1 - mix);
      if (mix === 1) this._finishAudioFade();
    }, 12);
  }

  _finishAudioFade() {
    const fade = this._audioFade;
    if (!fade) return;
    this._audioFade = null;
    clearInterval(fade.timer);
    const { previous, level } = fade;
    previous.pause();
    previous.muted = true;
    previous.removeAttribute('src');
    previous.load();
    this.audio.volume = normalizedVolume(level, this._loudnessDb, this._normalizeLoudness);
  }

  _timelineKey(state) {
    return `${state.scopeVersion}:${state.currentId}:${Number.isFinite(state.playbackVersion) ? state.playbackVersion : state.revision}`;
  }

  _canHoldRoomAudio(state) {
    if (state.recoveringSync !== true || !state.playing || state.localRoomPaused || state.transition
      || state.startInMs || state.scopeChanging || this._timelineKey(state) !== this._playbackKey
      || !this._url || this._kind !== 'full' || this._ending || this._sourceRecovery
      || this.audio.paused || this.audio.ended || this.audio.error || this.audio.readyState < 1
      || !(bufferedAhead(this.audio) > .15)) return false;
    // WebKit may still be aligning the first frame when play() settles.
    // A decoder with future data can finish that existing play request
    // before the first timeupdate. Do not count it as heard until it moves.
    if (this.audio.readyState >= 3 && (this._status.state === 'playing'
      || this._status.state === 'loading' && this._playPromise)) return true;
    // Seeking inside a fully buffered file can briefly produce HAVE_METADATA
    // and waiting. Let an existing decoder finish that seek within the same
    // grace period. Never start a new source or issue play() while offline.
    const prior = this._renderedOutput;
    return (this.audio.seeking || this._status.state === 'loading') && ['playing', 'loading'].includes(this._status.state)
      && prior?.id === state.currentId && prior.scope === state.scopeVersion && prior.generation === this._generation;
  }

  _sync(state) {
    if (this._destroyed) return;
    const starting = this.isRoomStartPending(this._roomStart);
    const volume = deviceVolume(state);
    const muted = Boolean(state.muted || this._previewRelease || this._durationWait);
    if (this._audioFade && (!state.playing || state.connected === false || muted
      || state.currentId !== this._currentId || this.audio.paused)) this._finishAudioFade();
    if (this._audioFade) this._audioFade.level = volume;
    else this.audio.volume = this._seekWait?.suppressUntil ? 0 : normalizedVolume(volume, this._loudnessDb, this._normalizeLoudness);
    this.audio.muted = muted;
    const connected = state.connected !== false;
    const resume = this._resumeSourceOnSync;
    const pending = resume || this._sourceRecovery;
    // A cancelled retry may only be spent by an explicit, online follow.
    // Reconnecting, even repeatedly, must leave this device silent.
    const cancel = resume && !connected && state.awaitingSync && state.localRoomPaused;
    const follow = resume?.manualOnly && connected && this._wasLocallyPaused && !state.localRoomPaused;
    if (pending?.resumeKey && (!state.playing || state.scopeChanging || state.transition || state.startInMs
      || (!connected && state.awaitingSync === false) || pending.resumeKey !== this._timelineKey(state)
      || (state.localRoomPaused && !resume?.manualOnly && !cancel)
      || (resume?.manualOnly && !state.localRoomPaused && !follow))) {
      pending.resumeKey = null;
      this._clearSourceResume();
    } else if (cancel && !resume.manualOnly) {
      resume.manualOnly = true;
      this._onStatus?.(this.getStatus());
    }
    if (!connected || state.localRoomPaused || !state.playing) {
      this._intentSeek = null;
      // A native pause may not stop output synchronously. Keep this one
      // decoder quiet across a local pause, until a real follow or cancel.
      if (!state.playing || !this._seekWait?.suppressUntil || !(state.localRoomPaused || state.recoveringSync)) {
        this._endSeekWait();
      }
    }
    if (state.localRoomPaused) {
      this._drift.reset();
      this._pause(state.joinedRoomId ? 'pause-local-room' : 'pause-local-solo');
      this._setRate(1);
    } else if (this._wasLocallyPaused) this._needsAlignment = true;
    this._wasLocallyPaused = state.localRoomPaused === true;
    if (this._sourceRecovery && this._sourceRecovery.scope !== state.scopeVersion) this._finishSourceRecovery();
    if (!connected && this._canHoldRoomAudio(state)) {
      const target = this.client.getExpectedPosition();
      const position = this.currentTime;
      this._drift.hold(position, target, this._driftSample(state, position, target));
      this._discardAlternate();
      this._setRate(1);
      this._observeTime();
      return;
    }
    if (!connected && !(state.scopeChanging && !state.currentId)) {
      this._drift.reset();
      this._clearScheduledStart();
      this._discardNext();
      this._discardAlternate();
      this._pause('disconnected');
      this._setRate(1);
      this._wasConnected = false;
      if (state.currentId && !['error', 'blocked'].includes(this._status.state)) this._setStatus('disconnected', { message: '连接已中断，重连后将自动跟上房间。' });
      this._observeTime();
      return;
    }
    const reconnected = !this._wasConnected;
    if (!state.playing || this._scheduledStart?.at !== state.startAt) this._clearScheduledStart();
    this._wasConnected = true;
    const sharingAvailable = state.sourceSharing?.[state.current?.platform]?.active === true;
    const sharingChanged = sharingAvailable !== this._sharingAvailable;
    if (!this._loading || state.currentId !== this._currentId) this._sharingAvailable = sharingAvailable;
    const key = this._timelineKey(state);
    const playbackChanged = key !== this._playbackKey;
    this._playbackKey = key;
    if (playbackChanged || reconnected) this._needsAlignment = true;
    if (playbackChanged) {
      this._tailSample = null;
      this._ending = false;
      this._endedKey = null;
      this._intentSeek = null;
      this._endSeekWait();
    }
    if (this._alternate && (this._alternate.playbackKey !== key || !state.playing
      || this._visibilityTarget?.hidden || state.localRoomPaused || sharingChanged)) this._discardAlternate();
    if (state.currentId !== this._currentId || (state.currentId?.startsWith('apple:') && state.scopeVersion !== this._appleScope)) {
      this._metadataSince = null;
      this._finishDurationWait(false);
      this._appleScope = state.scopeVersion;
      this._appleChoice = 'auto';
      this._appleUnavailable = false;
      this._failedRoomPlatforms = [];
      this._renderedOutput = null;
      const nextSource = this._takeNext(state.currentId);
      this._currentId = state.currentId;
      this._finishSourceRecovery();
      this._sourceRecoveryUsed = false;
      this._ending = false;
      this._endedKey = null;
      this._buffering = false;
      this._bufferingSince = null;
      this._alternateRetryAt = 0;
      this._standardRetryAt = 0;
      this._upgradedThisTrack = false;
      this._sourceRequestQuality = null;
      this._qualityChange = null;
      this._kind = null;
      this._source = null;
      this._shared = false;
      this._publicOuter = false;
      this._url = null;
      this._quality = null;
      this._loudnessDb = null;
      this._requestedQuality = null;
      this._qualityLimited = false;
      this._serverFallbackReason = null;
      this._codecFallback = false;
      this._pause('track-change');
      this._abort?.abort();
      ++this._generation;
      this._playPromise = null;
      this._loading = null;
      this._setRate(1);
      this.audio.removeAttribute?.('src');
      this.audio.load?.();
      this._restoreOrdinaryAudio();
      if (!state.currentId) {
        this._setStatus('idle');
      } else this._loadTrack(state.currentId, nextSource);
      return;
    }
    if (this._resumeSourceOnSync && (follow || (reconnected && !this._resumeSourceOnSync.manualOnly))) {
      // A transport outage may have cancelled both the room read and the
      // source refresh. Spend one new request only after room confirmation.
      // Keep the used-recovery flag so flapping cannot start a retry loop.
      const { quality } = this._resumeSourceOnSync;
      this._resumeSourceOnSync = null;
      ++this._generation;
      this._reportDiagnostic('source-recovery', { action: follow ? 'follow-room' : 'room-restored', requestedQuality: quality });
      void this._loadTrack(state.currentId, null, quality, { fresh: true });
      return;
    }
    if (state.currentId && !this._loading && sharingChanged) {
      const needsCompleteSource = this._kind === 'client-check' || [
        'AUDIO_UNAVAILABLE', 'FULL_AUDIO_REQUIRED', 'PUBLIC_AUDIO_UNAVAILABLE',
        'PUBLIC_AUDIO_CANDIDATE_INVALID', 'AUDIO_TIMELINE_MISMATCH',
      ].includes(this._status.code);
      const canRetry = sharingAvailable && needsCompleteSource;
      if (canRetry || (!sharingAvailable && this._shared)) {
        void this.reloadSource();
        return;
      }
    }
    if (this._ending && state.currentId) {
      // A room seek/replay can restart the same song after its media ended.
      const endAt = Number.isFinite(Number(this.audio.duration)) ? Number(this.audio.duration) : Number(state.current?.duration);
      if (endAt > 0 && this.client.getExpectedPosition() < endAt - 1) {
        this._ending = false;
        this._endedKey = null;
        this._setStatus('ready');
        this._correctDrift(true);
      }
    }
    if (this._durationWait) {
      if (!state.playing && !starting && !this.audio.paused) this._pause('playback-guard');
      this._checkDurationWait();
      return;
    }
    if (!state.currentId || this._loading || this._sourceRecovery || this._ending) return;
    if (state.localRoomPaused) {
      if (state.playing) this._preloadNext(state);
      if (this._kind === 'full' && !['error', 'blocked'].includes(this._status.state)) this._setStatus('local-paused');
      this._observeTime();
      return;
    }
    if (this._kind === 'client-check') { this._pause('playback-guard'); this._observeTime(); return; }
    if (this._source === 'kugou' && this._url && this.audio.readyState < 1) return;
    // A failed end notification may be refreshed, but must never replay/loop its last fraction.
    if (this._endedKey === key && this.client.getExpectedPosition() >= Number(this.audio.duration) - .25) return;
    if (!state.playing) {
      if (state.transition) this._reportReady(state);
      this._releasePreload(this._next);
      if (starting) { this._observeTime(); return; }
      this._pause(state.transition ? 'room-transition' : 'room-paused');
      this._setRate(1);
      if (this._url && !['error', 'blocked'].includes(this._status.state)) this._setStatus('paused');
      this._correctDrift(true);
    } else if (!['blocked', 'error'].includes(this._status.state)) {
      if (this._buffering && (this.audio.readyState < 3 || this.audio.seeking)) {
        // A disconnected decoder can pause at the end of a byte range.
        // Waiting for canplay at that stale position may never request the
        // now-current range. Only resume on a new, valid playback intent.
        if (this._needsAlignment && this.audio.paused && this._url && this._kind === 'full'
          && !state.scopeChanging && !this._holdForRoomStart(state)) {
          // Keep the disconnect visible to the same-decoder resume check.
          // An unfinished seek still needs the bounded stall monitor.
          this._correctDrift();
          this._setStatus('loading');
          if (!this._needsAlignment) this._tryPlay();
        }
        this._syncAlternate(state);
        return;
      }
      // A background WebView may recover media readiness without delivering canplay.
      this._buffering = false;
      this._bufferingSince = null;
      if (this._seekWait?.suppressUntil && this._intentSeek) this._settleSeek();
      this._correctDrift();
      this._tryPlay();
      this._syncAlternate(state);
      this._preloadNext(state);
    }
    this._observeTime();
  }

  _setSourceQuality(resolved, requestQuality) {
    this._resolvedPlatform = resolved.resolvedPlatform;
    this._sourceReason = publicReason(resolved.sourceReason);
    if (this._failedRoomPlatforms.length && ROOM_SOURCES[this._resolvedPlatform]) {
      this._sourceReason = `原音源无法在本机播放，已切换至${ROOM_SOURCES[this._resolvedPlatform]}`;
    } else if (this._appleUnavailable && this._appleChoice === 'auto' && this._resolvedPlatform) {
      this._sourceReason = 'Apple Music 暂时无法播放，' + this._sourceReason;
    }
    this._sourceRequestQuality = requestQuality;
    this._shared = resolved.shared === true;
    this._kugouAccountSource = resolved.source === 'kugou' && resolved.accountSource === true;
    this._quality = this._publicOuter ? null : qualitySnapshot(resolved.quality);
    this._loudnessDb = this._publicOuter ? null : loudnessGain(resolved.loudnessGainDb);
    this._requestedQuality = typeof resolved.requestedQuality === 'string' ? resolved.requestedQuality : null;
    this._qualityLimited = this._publicOuter || resolved.qualityLimited === true;
    this._serverFallbackReason = this._publicOuter ? '正在验证网易云公开外链的完整时长，音质参数未提供。' : publicReason(resolved.fallbackReason) || null;
  }

  // Source choice never changes the room track, the queue, or the shared clock.
  async chooseAppleRoomSource(choice) {
    const state = this._readPlaybackState();
    if (!(choice === 'auto' || Object.hasOwn(ROOM_SOURCES, choice)) || (choice === 'kugou' && !state.appleRoomKugou)
      || state.playbackScope !== 'room'
      || state.scopeChanging || !state.connected || state.currentId !== this._currentId
      || state.current?.platform !== 'apple') return false;
    this._appleChoice = choice;
    this._appleUnavailable = false;
    this._failedRoomPlatforms = [];
    this._needsAlignment = true;
    await this.reloadSource();
    return true;
  }

  async _resolveApple(trackId, options) {
    const room = this._readPlaybackState().playbackScope === 'room';
    const music = this._appleMusic;
    if (!this._appleUnavailable && !this._failedRoomPlatforms.length && this._appleChoice === 'auto'
      && (music?.isAuthorized || music?.hasSavedConnection)) {
      this._preparingApple = options.signal;
      try {
        await music.prepare();
        if (music.isAuthorized) return APPLE_DEVICE_SOURCE;
      } catch (error) {
        if (!room || options.signal.aborted) throw error;
        this._appleUnavailable = true;
      } finally {
        if (this._preparingApple === options.signal) this._preparingApple = null;
      }
    }
    if (!room) throw Object.assign(new Error('在「音乐账号」登录 Apple Music 后即可独自听这首歌。'), {
      code: 'APPLE_MUSIC_LOGIN_REQUIRED',
    });
    try {
      return await this.client.resolveTrack(trackId, { ...options, ...this._roomSourceOptions() });
    } catch (error) {
      if (!['AUDIO_UNAVAILABLE', 'KUGOU_LOGIN_EXPIRED'].includes(error.code) || options.signal.aborted || !music?.isAuthorized
        || this._appleUnavailable || this._appleChoice === 'auto') throw error;
      // No catalog has a full version. Resume the local subscription.
      this._appleChoice = 'auto';
      this._failedRoomPlatforms = [];
      return APPLE_DEVICE_SOURCE;
    }
  }

  _roomSourceOptions() {
    if (!this._failedRoomPlatforms.length) return { source: this._appleChoice };
    const exclude = this._failedRoomPlatforms;
    // A 2.1.0 server understands only the two original source choices.
    if (!this._readPlaybackState().appleRoomKugou) return { source: exclude[0] === 'netease' ? 'qq' : 'netease' };
    return { source: 'auto', exclude };
  }

  _tryOtherRoomPlatform() {
    if (!this._currentId?.startsWith('apple:') || !Object.hasOwn(ROOM_SOURCES, this._resolvedPlatform)
      || this._failedRoomPlatforms.includes(this._resolvedPlatform)) return false;
    const state = this._readPlaybackState();
    if (!state.connected || state.scopeChanging || state.currentId !== this._currentId || state.playbackScope !== 'room'
      || this._failedRoomPlatforms.length >= (state.appleRoomKugou ? 2 : 1)) return false;
    this._failedRoomPlatforms = [...this._failedRoomPlatforms, this._resolvedPlatform];
    this._needsAlignment = true;
    void this.reloadSource();
    return true;
  }

  _switchMedia(media) {
    for (const [event, handler] of Object.entries(this._handlers)) {
      this.audio.removeEventListener(event, handler);
      media.addEventListener(event, handler);
    }
    media.muted = Boolean(this._readPlaybackState().muted || this._previewRelease);
    this.audio = media;
  }

  _restoreOrdinaryAudio() {
    if (!this._ordinaryAudio) return;
    this.audio.destroy();
    this._switchMedia(this._ordinaryAudio);
    this._ordinaryAudio = null;
  }

  async _loadTrack(trackId, nextSource = null, quality = this._startingQuality(trackId, this._codecFallback), { recovery = null, fresh = recovery?.fresh } = {}) {
    this._metadataSince = null;
    this._finishDurationWait(false);
    this._restoreOrdinaryAudio();
    this._resolvedPlatform = null;
    this._sourceReason = '';
    this._resumeSourceOnSync = null;
    this._qualityChange = null;
    const generation = this._generation;
    this._abort?.abort();
    this._abort = new AbortController();
    const signal = this._abort.signal;
    this._quality = null;
    this._loudnessDb = null;
    this._requestedQuality = null;
    this._qualityLimited = false;
    this._serverFallbackReason = null;
    this._kind = null;
    this._source = null;
    this._shared = false;
    this._publicOuter = false;
    if (!recovery) this._setStatus('loading');
    const preferred = this._effectiveQuality();
    const fallback = !recovery && this.usesWeakNetwork() && quality === 'standard' && preferred !== quality;
    const options = { signal, quality, ...(fresh ? { fresh: true } : {}) };
    const operation = nextSource ? Promise.resolve(nextSource)
      : trackId.startsWith('apple:') ? this._resolveApple(trackId, options) : this.client.resolveTrack(trackId, options);
    this._loading = operation;
    try {
      const resolved = await operation;
      if (signal.aborted || this._destroyed || generation !== this._generation || trackId !== this._currentId) return;
      if (fallback && resolved.kind !== 'full') return this._loadTrack(trackId, null, preferred);
      let sourceURL = resolved.url;
      if (resolved.kind === 'client-check') {
        sourceURL = publicOuterCandidateURL(resolved, this._readPlaybackState(), trackId);
        if (quality === 'standard' || !sourceURL) throw Object.assign(new Error('平台没有返回可验证的公开音源。'), { code: 'PUBLIC_AUDIO_CANDIDATE_INVALID' });
        if (!Object.hasOwn(resolved, 'secureUrl') && typeof this._resolvePublicAudioURL === 'function') {
          const id = this._readPlaybackState().current.sourceId;
          const secureUrl = await this._resolvePublicAudioURL(id, signal);
          if (signal.aborted || this._destroyed || generation !== this._generation || trackId !== this._currentId) return;
          sourceURL = publicOuterCandidateURL({ ...resolved, secureUrl }, this._readPlaybackState(), trackId);
          if (!sourceURL) throw Object.assign(new Error('公开音源未返回可用的 HTTPS 地址。'), { code: 'PUBLIC_AUDIO_CANDIDATE_INVALID' });
        }
        this._kind = 'client-check';
        this._source = PUBLIC_OUTER_SOURCE;
        this._publicOuter = true;
      } else this._kind = ['full', 'preview', 'unknown'].includes(resolved.kind) ? resolved.kind : 'unknown';
      // A trial clip has a different timeline; unknown permissions cannot establish a shared full-song clock.
      if (this._kind !== 'full' && this._kind !== 'client-check') {
        const error = new Error(this._kind === 'preview'
          ? '平台只提供试听片段，暂时无法播放完整版。'
          : '平台尚未确认这首歌的完整播放权限。');
        error.code = 'FULL_AUDIO_REQUIRED';
        this._fail(error, { previewEnded: this._kind === 'preview', requestedQuality: quality });
        return;
      }
      if (resolved === APPLE_DEVICE_SOURCE) {
        const track = this._readPlaybackState().current;
        const media = this._appleMusic.createMedia(track.sourceId, track.duration);
        this._ordinaryAudio = this.audio;
        this._switchMedia(media);
        this._source = 'apple-music';
        this._url = media.currentSrc;
      } else {
        const url = resolvedMediaURL(sourceURL, resolved, trackId);
        if (isCatalogPlayback(resolved.source)) this._source = resolved.source;
        if (!this._publicOuter && (resolved.source === PUBLIC_OUTER_SOURCE || url.hostname === 'music.163.com' && url.pathname === '/song/media/outer/url')) throw Object.assign(new Error('公开外链必须先验证完整时长。'), { code: 'PUBLIC_AUDIO_CANDIDATE_INVALID' });
        this._url = url.href;
        this._reportDiagnostic('source-load', { sourceHost: url.hostname });
        const playback = this._readPlaybackState();
        const playingKugouMatch = this._source === 'kugou' && trackId.startsWith('apple:')
          && playback.playing && !playback.localRoomPaused;
        this.audio.preload = recovery || playback.transition || playingKugouMatch || (fallback && !this._publicOuter) ? 'auto' : 'metadata';
        this.audio.src = this._url;
      }
      this._setSourceQuality(resolved, quality);
      if (recovery?.timelineFallback && !this._publicOuter) {
        this._qualityLimited = true;
        this._serverFallbackReason = combineReasons('原音源时长不符，本曲已尝试其他音质。', this._serverFallbackReason);
      }
      this.audio.volume = normalizedVolume(deviceVolume(this._readPlaybackState()), this._loudnessDb, this._normalizeLoudness);
      if (this._publicOuter || this._source === 'kugou') this._metadataSince = this._monotonicNow();
      if (this._publicOuter) {
        // Metadata loading must never briefly play a trial or publish its
        // timeline. Only a fresh loadedmetadata event may promote this source.
        this._pause('playback-guard');
        if (!recovery) this._setStatus('loading');
        this.audio.load();
        this._observeTime();
        return;
      }
      this.audio.load();
      if (generation !== this._generation || this._status.state === 'error' || this._durationWait) return;
      // A cached decoder can already expose zero before its metadata event.
      // Don't publish ready and consume a pending solo selection in this gap.
      if (this.audio.readyState >= 1 && this.audio.duration === 0 && !this._validateTimeline(this._readPlaybackState())) return;
      if (recovery) {
        if (this.audio.readyState >= 1 && !this._validateTimeline(this._readPlaybackState())) return;
        if (this.audio.readyState >= 3) this._canPlay();
        return;
      }
      // Solo selection starts paused. Publishing ready before the duration
      // check consumes the one-shot user intent and interrupts the first load.
      if (this._source === 'kugou' && this.audio.readyState < 1) {
        this._setStatus('loading');
        return;
      }
      this._setStatus('ready');
      // Some cached media already has metadata before loadedmetadata can be observed.
      if (this.audio.readyState >= 1) this._metadataReady();
      if (generation !== this._generation || this._status.state === 'error') return;
      if (this._readPlaybackState().playing) this._tryPlay();
      else {
        this._setStatus('paused');
        this._reportReady(this._readPlaybackState());
      }
    } catch (error) {
      if (error?.name === 'AbortError' || signal.aborted || this._destroyed || generation !== this._generation) return;
      if (fallback && error?.playback?.platformLogin !== 'rejected' && ['AUDIO_UNAVAILABLE', 'FULL_AUDIO_REQUIRED'].includes(error?.code)) return this._loadTrack(trackId, null, preferred);
      if (temporaryResolveFailure(error)
        && this._beginSourceRecovery(error, { quality, delay: RESOLVE_RETRY_DELAY, stage: 'resolve' })) return;
      this._fail(error, { requestedQuality: quality });
    } finally {
      if (this._loading === operation) this._loading = null;
    }
  }

  // Some mobile decoders initially report 0 even at HAVE_METADATA. Keep the
  // current source and any gesture-backed play() alive, but silent and not
  // ready, until the actual duration is known. Duplicate events never extend
  // the deadline or spend the single fresh-source retry.
  _waitForDuration() {
    if (this._durationWait) return;
    const wait = { media: this.audio, generation: this._generation, url: this._url };
    wait.done = new Promise(resolve => { wait.resolve = resolve; });
    this._durationWait = wait;
    wait.timer = setTimeout(() => {
      if (this._durationWait === wait) this._checkDurationWait(true);
    }, ZERO_DURATION_GRACE_MS);
    wait.timer.unref?.();
    this.audio.muted = true;
    if (this._kind !== 'client-check') this.audio.preload = 'auto';
    this._needsAlignment = true;
    if (!this._sourceRecovery && !this.blocked) this._setStatus('loading');
    this._observeTime();
  }

  _finishDurationWait(valid) {
    const wait = this._durationWait;
    if (!wait) return;
    this._durationWait = null;
    clearTimeout(wait.timer);
    if (!valid && !wait.media.paused) wait.media.pause();
    wait.media.muted = Boolean(this._readPlaybackState().muted || this._previewRelease);
    wait.resolve(valid);
  }

  _checkDurationWait(expired = false) {
    const wait = this._durationWait;
    const state = this._readPlaybackState();
    if (wait.media !== this.audio || wait.generation !== this._generation || wait.url !== this._url
      || this._destroyed || state.currentId !== this._currentId || state.scopeChanging) {
      this._finishDurationWait(false);
      return;
    }
    const candidate = this._kind === 'client-check';
    const current = this.audio.readyState >= 1 && (this.audio.currentSrc === this._url || !candidate && !this.audio.currentSrc);
    if (!current || !Number.isFinite(this.audio.duration) || this.audio.duration === 0) {
      if (!expired) return;
      this._finishDurationWait(false);
      this._rejectTimeline(state, 0, Number(state.current?.duration));
      return;
    }
    // Only the matching loadedmetadata event below may arm a candidate wait.
    // Re-run its full identity, duration and permission checks before promotion.
    if (candidate) {
      this._finishDurationWait(true);
      this._metadataReady(true);
      return;
    }
    if (!this._validateTimeline(state)) return;
    this._finishDurationWait(true);
    this._canPlay();
  }

  _validateTimeline(state) {
    if (this._destroyed || !this._url || this.audio.readyState < 1 || this._ending || this._status.state === 'error'
      || state.currentId !== this._currentId || state.scopeChanging
      || (this.audio.currentSrc && this.audio.currentSrc !== this._url)) return false;
    const actual = Number(this.audio.duration);
    const expected = Number(state.current?.duration);
    const strict = this._publicOuter || isCatalogPlayback(this._source) || state.current?.platform === 'apple';
    if (actual === 0 && expected > 0 && this._kind === 'full'
      && ((!strict && /^(netease|qq):/.test(this._currentId)) || (this._source === 'kugou' && loadingOrCached(this.audio)))) {
      this._waitForDuration();
      return false;
    }
    const missingDuration = (strict && !Number.isFinite(actual))
      || (this._source === 'kugou' && (!Number.isFinite(expected) || expected <= 0));
    if (!missingDuration && !differentTimeline(actual, expected)) {
      this._metadataSince = null;
      return true;
    }
    return this._rejectTimeline(state, actual, expected);
  }

  _rejectTimeline(state, actual, expected) {
    if (this._tryOtherRoomPlatform()) return false;
    const target = state.playbackScope === 'solo' ? '歌曲' : '房间';
    const message = Number.isFinite(actual) && actual > 0 && expected > 0
      ? `本机音源 ${formatTime(actual)}，${target}时长 ${formatTime(expected)}。时长不符，请换音质或版本重试。`
      : '无法确认音源完整时长，请换版本重试。';
    const error = Object.assign(new Error(message), { code: 'AUDIO_TIMELINE_MISMATCH' });
    // Only a provider-confirmed full track may be re-resolved. Preserve the
    // user's preference and use the existing single, cancellable recovery.
    if (!this._publicOuter && !isCatalogPlayback(this._source) && this._kind === 'full' && /^(netease|qq|bilibili):/.test(this._currentId)) {
      const quality = this._quality?.lossless ? 'high' : 'standard';
      if (this._beginSourceRecovery(error, { stage: 'timeline', quality, fresh: true })) return false;
    }
    this._fail(error);
    return false;
  }

  _metadataReady(fromMetadataEvent = false) {
    if (this._destroyed || !this._url || !this._currentId || this._ending || this._status.state === 'error') return;
    if (this._kind === 'client-check') {
      if (!fromMetadataEvent || this.audio.readyState < 1) return;
      if (this.audio.currentSrc !== this._url) return;
      const state = this._readPlaybackState();
      const expected = state.current?.duration;
      const actual = this.audio.duration;
      const matches = state.currentId === this._currentId && state.current?.id === this._currentId
        && Number.isFinite(expected) && expected > 0;
      if (matches && actual === 0 && loadingOrCached(this.audio)) {
        this._waitForDuration();
        return;
      }
      if (!matches || !Number.isFinite(actual) || differentTimeline(actual, expected)) {
        this._fail(Object.assign(new Error('公开音源未能确认完整时长，无法参加歌曲同步。'), { code: 'AUDIO_TIMELINE_MISMATCH' }));
        return;
      }
      this._metadataSince = null;
      this._kind = 'full';
      this._quality = null;
      this._qualityLimited = true;
      this._serverFallbackReason = PUBLIC_OUTER_REASON;
      if (this._sourceRecovery) return;
      this._setStatus('ready');
      this._correctDrift(true);
      this._observeTime();
      if (state.connected === false) { this._pause('playback-guard'); this._setStatus('disconnected', { message: '连接已中断，重连后将自动跟上房间。' }); }
      else if (state.playing) this._tryPlay();
      else { this._pause('playback-guard'); this._setStatus('paused'); }
      return;
    }
    const state = this._readPlaybackState();
    if (!this._validateTimeline(state)) return;
    // A hidden WebView can defer a paused seek until the next foreground
    // event. A cached recovery may already be playable at loadedmetadata.
    // Start it through the normal canplay path before the seek drops it
    // back to HAVE_METADATA. Never infer readiness from buffered bytes.
    if (this._sourceRecovery && this._visibilityTarget?.hidden && this.audio.paused
      && this.audio.readyState >= 3 && this.audio.currentSrc === this._url
      && state.playing && state.connected !== false && !state.scopeChanging && !state.localRoomPaused
      && !state.transition && !state.startInMs && state.currentId === this._currentId) {
      this._canPlay();
      return;
    }
    // A snapshot may already have aligned the first samples before the
    // queued metadata event. It must not create a second playback intent.
    const alignedSolo = fromMetadataEvent && !this._needsAlignment && state.playing
      && state.soloOutput === 'local' && state.initialPosition === 0 && !this.audio.paused
      && this._renderedOutput?.generation === this._generation
      && this._timelineKey(state) === this._playbackKey && this.currentTime < .1;
    this._correctDrift(!alignedSolo);
    this._observeTime();
    if (fromMetadataEvent && this._source === 'kugou' && !this._sourceRecovery && this.audio.paused) {
      if (this._resumeVerifiedStart()) return;
      if (state.playing) this._tryPlay();
      else if (this._status.state === 'loading' && state.connected !== false && !state.localRoomPaused) {
        this._setStatus('paused');
        this._reportReady(state);
      }
    }
  }

  _canPlay() {
    if (this._destroyed || this._ending || ['error', 'blocked'].includes(this._status.state)) return;
    if (this._kind !== 'full') { this._pause('playback-guard'); return; }
    if (!this._validateTimeline(this._readPlaybackState())) return;
    if (this._sourceRecovery) {
      if (this.audio.readyState < 3 || this.audio.currentSrc && this.audio.currentSrc !== this._url) return;
      this._finishSourceRecovery();
      this._reportDiagnostic('source-recovery', { action: 'restored' });
      this._needsAlignment = true;
      this._setStatus('ready');
    }
    this._buffering = false;
    this._bufferingSince = null;
    if (this.isRoomStartPending(this._roomStart)) {
      this._resumeVerifiedStart();
      this._observeTime();
      return;
    }
    const state = this._readPlaybackState();
    if (state.localRoomPaused) { this._sync(state); return; }
    this._correctDrift();
    if (state.playing) this._tryPlay();
    else {
      this._setStatus('paused');
      this._reportReady(state);
    }
  }

  _settleSeek() {
    const seek = this._intentSeek;
    if (!seek || this.audio.seeking || this._needsAlignment) return;
    const state = this._readPlaybackState();
    if (seek.key !== this._timelineKey(state) || seek.generation !== this._generation || seek.media !== this.audio
      || !state.playing || state.localRoomPaused || state.connected === false || state.scopeChanging
      || state.transition || this._sourceRecovery || this._destroyed) return;
    // Chromium can resume at the original landing before it reports the
    // bytes at the moving room position. Retain just that observation, not
    // the loading state or the volume guard. Never extend the wait window.
    if (seek.awaitingRange && this._monotonicNow() - seek.landedAt > MAX_SEEK_RANGE_WAIT_MS) {
      this._intentSeek = null;
      return;
    }
    if ((this._seekWait === seek || seek.awaitingRange) && bufferedAhead(this.audio, this.client.getExpectedPosition()) < .25) {
      if (state.joinedRoomId && seek.landedAt != null && seek.landedAt - seek.now > 2000) seek.awaitingRange = true;
      return;
    }
    this._intentSeek = null;
    // On a fresh room source, metadata can arrive before any buffered
    // ranges. Use the completed seek to check the actual landing and the
    // moving, trusted room clock before learning the decoder startup cost.
    if (this._buffering || this._seekWait === seek || seek.metadataStart || seek.awaitingRange) this._correctDrift(false, seek);
  }

  _resumingRoomOutput(state, target) {
    const previous = this._renderedOutput;
    // Guard only a jump on the same paused decoder. A new source, a live
    // seek or a brief control loss with uninterrupted media needs no delay.
    return state.joinedRoomId && !state.scopeChanging && !state.transition && !state.startInMs
      && (this._status.state === 'disconnected' || this._status.state === 'local-paused')
      && previous && previous.id === state.currentId && previous.scope === state.scopeVersion
      && previous.generation === this._generation && this.audio.paused && this.currentTime > .15
      && Math.abs(this.currentTime - target) > .55;
  }

  _driftSample(state, position, target) {
    const media = this.audio;
    const running = media.readyState >= 3 && media.playbackRate === 1 && !media.paused && !media.ended && !media.error
      && !this._buffering && !this._seekWait && !this._sourceRecovery && !state.transition && !state.scopeChanging
      && this._timelineKey(state) === this._playbackKey;
    return {
      now: this._monotonicNow(), paused: media.paused, hidden: Boolean(this._visibilityTarget?.hidden),
      trusted: state.clockTrusted !== false, clockSampleExpired: state.clockSampleExpired,
      targetBuffered: bufferedAhead(media, target) >= .25,
      decoder: running ? { media, generation: this._generation, position } : null,
    };
  }

  _correctDrift(force = false, completedSeek = null) {
    if (this._durationWait) return;
    if (this.isRoomStartPending(this._roomStart)) return;
    if (force) this._needsAlignment = true;
    const state = this._readPlaybackState();
    if (this._ending || this.audio.seeking || this.audio.readyState < 1 || !this._url || this._kind !== 'full' || state.localRoomPaused || state.connected === false) return;
    // A rounded-down catalogue end would rewind the finished decoder and
    // clear its native ended flag. Explicit seek and play clear this marker.
    if (state.soloFinishedNaturally && !state.playing && this.audio.ended) {
      this._needsAlignment = false;
      return;
    }
    const expected = this.client.getExpectedPosition();
    const position = this.currentTime;
    // Chromium can play the first few samples before loadedmetadata
    // reaches a busy main thread. Keep the opening for a short local
    // start from zero within the usual 100 ms seek tolerance.
    const freshSolo = this._needsAlignment && state.soloOutput === 'local' && state.initialPosition === 0
      && !state.transition && !state.startInMs && !state.scopeChanging && state.clockTrusted === true
      && !this._visibilityTarget?.hidden && !this._renderedOutput && !this._intentSeek && !this._seekWait
      && !this._sourceRecovery && (position === 0
        || (!this.audio.paused && this.audio.readyState >= 3 && position > 0 && position < .1));
    if (state.playing && expected <= .35 && (freshSolo || (state.startAt && this.audio.paused && position < .1))) {
      this._drift.aligned(this._monotonicNow(), expected);
      this._setRate(1);
      this._needsAlignment = false;
      return;
    }
    const duration = Number(this.audio.duration);
    const target = Number.isFinite(duration) ? Math.min(expected, Math.max(0, duration)) : expected;
    const sample = this._driftSample(state, position, target);
    const { now, targetBuffered } = sample;
    // An extra state update can arrive between metadata and the first
    // buffered byte. There is no new decoder position to compare yet.
    // Keep the start anchor and let canplay apply the usual clock checks.
    if (!this._needsAlignment && !completedSeek && !this._intentSeek && !this._renderedOutput
      && (state.joinedRoomId || state.soloOutput === 'local') && state.playing
      && state.clockTrusted === true && !state.scopeChanging
      && !sample.hidden && this.audio.readyState === 1 && !targetBuffered && position === 0 && target < .35) return;
    // A buffered jump every four seconds can hide a stopped decoder
    // from the five-second stall monitor. Allow one correction, then
    // require actual progress. A new playback intent always wins.
    const stall = this._stallSample;
    const stationary = stall?.media === this.audio && stall.generation === this._generation
      && stall.key === this._timelineKey(state) && Math.abs(position - stall.time) < .1
      && this.audio.readyState >= 3 && !this.audio.paused;
    if (stationary && stall.correctedAt != null && state.playing && !this._needsAlignment && !completedSeek) return;
    const correction = this._drift.observe(position, target, {
      ...sample, completedSeek, force: this._needsAlignment, playing: state.playing,
    });
    if (correction.seek !== null || correction.playbackRate !== this.audio.playbackRate) {
      this._reportDiagnostic('drift-correction', {
        drift: target - this.currentTime, action: correction.seek !== null ? 'seek' : 'rate',
        code: correction.reason || (state.clockTrusted === false ? 'clock-uncertain' : 'return-to-normal'),
        playbackRate: correction.playbackRate,
      });
    }
    this._setRate(correction.playbackRate);
    if (correction.seek !== null) {
      this._listeningSample = null;
      const seek = { now, target: correction.seek, media: this.audio, key: this._timelineKey(state), generation: this._generation };
      this._intentSeek = correction.reason === 'playback-intent' && state.playing
        && state.clockTrusted !== false ? seek : null;
      if (this._intentSeek && !targetBuffered && state.joinedRoomId && !this._renderedOutput
        && this.audio.readyState === 1 && this.currentTime < .1) seek.metadataStart = true;
      // An empty or inaccessible TimeRanges does not establish a gap.
      const missing = this.audio.readyState >= 2 && bufferedAhead(this.audio, seek.target, null) === 0;
      const awayFromEnd = !Number.isFinite(duration) || duration - seek.target > .25;
      const resume = state.playing && awayFromEnd && this._resumingRoomOutput(state, seek.target);
      if (resume || (state.playing && awayFromEnd && (missing || this._seekWait || completedSeek))) {
        const pending = this._seekWait;
        seek.suppressUntil = pending?.suppressUntil;
        // A delayed range can land so far behind that we seek again immediately.
        // Preserve the original drain window through that correction. Do not
        // restart it on each tick or reuse it for a new playback command.
        if (!resume && pending?.roomResume && pending.suppressUntil === 'drain'
          && pending.media === this.audio && pending.generation === this._generation && pending.key === seek.key) {
          seek.roomResume = true;
          seek.resumeLandedAt = pending.resumeLandedAt ?? pending.landedAt;
        }
        // Carry the risk through the follow-up seek to the moving target.
        // A normal buffered jump or native waiting decoder never enters
        // the 'drain' branch, even if it played before the seek.
        seek.queuedOutput = !!completedSeek?.queuedOutput
          || (missing && !this.audio.paused && playedAt(this.audio, position));
        this._seekWait = seek;
        if (resume) {
          // A decoder may replay its old buffer before even firing seeking.
          // A seeked event with playable target data can restore volume immediately.
          this._finishAudioFade();
          seek.roomResume = true;
          seek.fromWaiting = this._buffering && this.audio.readyState < 3;
          seek.suppressUntil = 'seeked';
          this.audio.volume = 0;
        }
      } else this._endSeekWait();
      try { this.audio.currentTime = correction.seek; }
      catch {
        this._intentSeek = null;
        this._endSeekWait();
        return; // Keep pending alignment if the browser defers seeking.
      }
      this._stallSample = stationary && correction.reason === 'buffered-convergence'
        ? { ...stall, time: this.currentTime, adjusting: true, correctedAt: now } : null;
      if (this._seekWait && (resume || this._status.state === 'playing')) this._setStatus('loading');
    }
    this._needsAlignment = false;
  }

  _setRate(rate) {
    if (this.audio.playbackRate === rate) return;
    try { this.audio.playbackRate = rate; } catch { /* The next hard correction still works if rate changes are unsupported. */ }
  }

  _tryPlay() {
    if (this._durationWait || this._readPlaybackState().localRoomPaused) return null;
    // The element can reach its end before the queued pause/ended events.
    // Calling play() in that window replays the OLD song from zero. A real
    // replay, seek or repeat first aligns the decoder to the new position.
    if (this.audio.ended && (!Number.isFinite(this.audio.duration) || this.currentTime >= this.audio.duration - .25)) return null;
    if (this._destroyed || this._ending || this._sourceRecovery || !this._url || this._kind !== 'full' || this._playPromise || this._readPlaybackState().connected === false || ['blocked', 'error'].includes(this._status.state)) return this._playPromise;
    if ((this._source === 'kugou' || (this.audio.readyState >= 1 && this.audio.duration === 0))
      && !this._validateTimeline(this._readPlaybackState())) return null;
    if (this._holdForRoomStart(this._readPlaybackState())) return null;
    if (!this.audio.paused && !this.audio.ended) { if (!this._buffering) this._setStatus('playing'); return Promise.resolve(true); }
    if (this._awaitingForeground && this._visibilityTarget?.hidden) {
      this._waitForForeground();
      return null;
    }
    const generation = this._generation;
    // A WebView can resolve play(), then immediately lose audio focus and
    // pause again. Room updates must not start a loop or skip the song.
    const now = this._monotonicNow();
    const prior = this._autoStart;
    const tries = prior?.media === this.audio && prior.generation === generation
      && prior.key === this._playbackKey ? prior.tries : 0;
    if (tries >= 3) {
      const code = 'OUTPUT_INTERRUPTED';
      const message = '本机播放反复中断，点播放重试。';
      this._reportDiagnostic('playback-stall', { code, action: 'pause-retries' });
      this._setStatus('blocked', { code, message });
      this._onBlocked?.({ code, message });
      return null;
    }
    // A decoder may become ready without a canplay event after a genuine
    // buffer shortage. Allow its first recovery immediately, still bounded.
    if (tries && !(tries === 1 && prior.starved) && now - prior.at < 300 * tries) return null;
    this._autoStart = { media: this.audio, generation, key: this._playbackKey, at: now, position: this.currentTime, tries: tries + 1 };
    let attempt;
    try { attempt = this.audio.play(); }
    catch (error) { return this._playRejected(error, generation); }
    const promise = Promise.resolve(attempt).then(async () => {
      if (this._destroyed || generation !== this._generation) return false;
      if (this._durationWait && !await this._durationWait.done) return false;
      if (this._destroyed || generation !== this._generation || this._status.state === 'error') return false;
      // A newer gesture can already be audible while the shared clock is
      // still paused. Its acknowledgement belongs to that gesture alone.
      if (this._playPromise !== promise && this.isRoomStartPending(this._roomStart)) return false;
      const state = this._readPlaybackState();
      if (!state.playing || state.localRoomPaused || (state.connected === false && !this._canHoldRoomAudio(state))) {
        this._pause('playback-guard');
        this._setStatus(state.localRoomPaused ? 'local-paused' : 'paused');
        return false;
      }
      if (this._playPromise !== promise || this.audio.paused) return false;
      this._playbackActivated = true;
      this._setStatus('playing');
      this._observeTime();
      return true;
    }).catch(error => this._playPromise === promise && this._playRejected(error, generation))
      .finally(() => { if (this._playPromise === promise) this._playPromise = null; });
    this._playPromise = promise;
    return promise;
  }

  _playRejected(error, generation) {
    if (this._destroyed || generation !== this._generation || error?.name === 'AbortError') return false;
    if (error?.name === 'NotAllowedError') {
      this._setStatus('blocked', { message: '浏览器需要你点击一次，才能开始播放。' });
      this._onBlocked?.(this._source === 'kugou' ? new DOMException(this._status.message, 'NotAllowedError') : error);
      return false;
    }
    if (error?.name === 'NotSupportedError') this._handleMediaError(4);
    else this._fail(error);
    return false;
  }

  /** Re-resolve this device's source after connecting/disconnecting a platform account. */
  reloadSource() {
    if (this._destroyed || !this._currentId) return Promise.resolve(false);
    if (this._currentId.startsWith('apple:') && this._readPlaybackState().playbackScope === 'room') {
      // A different recording URL starts a new decoder even if the room clock hasn't changed.
      this._intentSeek = null;
      this._endSeekWait();
      this._renderedOutput = null;
      this._drift.reset();
      this._needsAlignment = true;
    }
    this._finishSourceRecovery();
    this._sourceRecoveryUsed = false;
    this._discardNext();
    this._finishAudioFade();
    this._discardAlternate();
    this._alternateRetryAt = 0;
    this._standardRetryAt = 0;
    this._upgradedThisTrack = false;
    this._buffering = false;
    this._bufferingSince = null;
    this.finishRoomStart(this._roomStart);
    ++this._generation;
    this._abort?.abort();
    this._playPromise = null;
    this._url = null;
    this._kind = null;
    this._source = null;
    this._shared = false;
    this._publicOuter = false;
    this._quality = null;
    this._requestedQuality = null;
    this._qualityLimited = false;
    this._serverFallbackReason = null;
    this._ending = false;
    this._endedKey = null;
    this._pause('playback-guard');
    this.audio.removeAttribute?.('src');
    this.audio.load?.();
    this._setRate(1);
    return this._loadTrack(this._currentId);
  }

  /** Call directly inside a click/touch handler, before awaiting any server call. */
  unlock(roomStart = null) {
    if (roomStart && !this.isRoomStartPending(roomStart)) return Promise.resolve(false);
    if (this._destroyed || !this._currentId || this._readPlaybackState().localRoomPaused || this._readPlaybackState().connected === false) return Promise.resolve(false);
    if (this._holdForRoomStart(this._readPlaybackState())) return Promise.resolve(false);
    if (this._ending || this._status.state === 'error') {
      this._appleUnavailable = false;
      this._failedRoomPlatforms = [];
      this._ending = false;
      this._endedKey = null;
      this._sourceRecoveryUsed = false;
      ++this._generation;
      this._loadTrack(this._currentId);
      return Promise.resolve(false);
    }
    if (roomStart && this._source === 'kugou' && (this.audio.readyState < 1 || this._durationWait)) {
      // Keep a user click, never a play() call, while the recording is unverified.
      roomStart.awaitingSource = true;
      this._setStatus('loading');
      if (!this._durationWait && this.audio.networkState !== 2) this.audio.load();
      return roomStart.result;
    }
    if (this._url && (this._kind === 'client-check' || (this._source === 'kugou' && this.audio.readyState < 1))) {
      // Some mobile browsers defer preload until a gesture. Loading here is a
      // user action, not a retry loop, and cannot grant full-song playback.
      this._pause('playback-guard');
      if (!this._durationWait && this.audio.networkState !== 2) this.audio.load();
      this._observeTime();
      return Promise.resolve(false);
    }
    if (!this._url || this._kind !== 'full') return Promise.resolve(false);
    if ((this._source === 'kugou' || (this.audio.readyState >= 1 && this.audio.duration === 0))
      && !this._validateTimeline(this._readPlaybackState())
      && (!this._durationWait || this._source === 'kugou')) return Promise.resolve(false);
    // Directly invoke play while transient user activation is still available.
    this._awaitingForeground = false;
    this._autoStart = null;
    this._setStatus(this._durationWait ? 'loading' : 'ready');
    this._correctDrift(true);
    const generation = this._generation;
    let attempt;
    if (roomStart) roomStart.opening = true;
    try { attempt = this.audio.play(); }
    catch (error) { attempt = Promise.reject(error); }
    const started = Promise.resolve(attempt).then(async () => {
      if (this._destroyed || generation !== this._generation) return false;
      if (this._durationWait && !await this._durationWait.done) return false;
      if (this._destroyed || generation !== this._generation || this._status.state === 'error') return false;
      if (roomStart && !this.isRoomStartPending(roomStart)) {
        const state = this._readPlaybackState();
        // A late native completion belongs to the cancelled gesture. Do not
        // silence a newer gesture or a room another listener has since started.
        if (!this._roomStart && (!state.playing || state.connected === false)) this._pause('playback-guard');
        return false;
      }
      if (this._readPlaybackState().connected === false) { this._pause('playback-guard'); return false; }
      if (this.audio.paused) return false;
      this._playbackActivated = true;
      // The caller may still be sending the matching room play action. _sync will pause if it fails.
      this._setStatus('playing');
      this._observeTime();
      return true;
    }).catch(error => {
      if (generation !== this._generation || (roomStart && this._roomStart !== roomStart)) return false;
      const outcome = this._playRejected(error, generation);
      if (generation === this._generation) this.finishRoomStart(roomStart);
      return outcome;
    });
    if (!roomStart) return started;
    void started.then(ready => {
      if (roomStart.generation !== generation) return;
      roomStart.opening = false;
      roomStart.settle(ready);
    });
    return roomStart.result;
  }

  async _handleEnded() {
    if (this._destroyed || this._ending || !this._url || this._sourceRecovery || this._durationWait || this._status.state === 'error'
      || !this._currentId || this._readPlaybackState().localRoomPaused || this._readPlaybackState().connected === false) return;
    this.finishRoomStart(this._roomStart);
    const state = this._readPlaybackState();
    const trackId = this._currentId;
    const reconciled = !state.playing && state.soloFinishedNaturally;
    if (state.scopeChanging || state.currentId !== trackId || state.transition || (reconciled &&
      (!this.audio.ended || this._renderedOutput?.id !== trackId || this._renderedOutput.scope !== state.scopeVersion))) return;
    const current = () => !this._destroyed && this._currentId === trackId
      && this._readPlaybackState().scopeVersion === state.scopeVersion;
    const key = this._timelineKey(state);
    if (this._endedKey === key) return;
    const duration = Number(this.audio.duration);
    const track = state.current;
    if (this._kind !== 'full') {
      this._fail(Object.assign(new Error('音源无法完整同步，房间播放不受影响。'), { code: 'FULL_AUDIO_REQUIRED' }), { previewEnded: this._kind === 'preview' });
      return;
    }
    if (!this._validateTimeline(state)) return;
    this._ending = true;
    this._renderedOutput = null;
    this._discardAlternate();
    this._endedKey = key;
    this._setRate(1);
    this._observeTime();
    this._setStatus('paused');
    // Include an extra argument only for a catalogue duration rounded up
    // from this exact local decoder. Keep ordinary and room calls unchanged.
    const durationHint = state.soloOutput === 'local' && this.audio.ended && duration > 0
      && duration < track?.duration && Math.round(duration) === track.duration
      && Math.abs(this.audio.currentTime - duration) < .1 ? [Math.round(duration * 1000)] : [];
    this._onTrackEnded?.({ currentId: trackId, preview: false });
    const saveHistory = async () => {
      try { await this.client.recordHistory(trackId, state.playbackVersion, ...durationHint); }
      catch (error) { if (current()) this._onError?.(error); }
    };
    // A slow library response must not hold an active solo output at the
    // end. The server also recognises this version after a natural advance.
    if (state.soloOutput === 'local' && !reconciled) void saveHistory();
    else await saveHistory();
    if (reconciled) return;
    if (!current() || this._readPlaybackState().localRoomPaused || this._readPlaybackState().connected === false) return;
    // Keep the version captured at the media event; a later seek must not be mistaken for its end.
    try { await this.client.onEnded(trackId, state.revision, state.playbackVersion, ...durationHint); }
    catch (error) {
      if (!current()) return;
      // A concurrent vote/seek can supersede this end notification. Never retry a mutation.
      if (!['STALE_ROOM', 'STALE_TRACK', 'CONFLICT', 'NOT_ENDED', 'stale-playback', 'not-ended', 'room-busy'].includes(error.code)) this._onError?.(error);
      if (this._currentId === trackId && this._playbackKey === key) this._ending = false;
      // Refresh state instead of replaying or automatically retrying a room mutation.
      try { await this.client.refresh?.(); } catch { /* The client will reconnect independently. */ }
      if (current()) this._sync(this._readPlaybackState());
    }
  }

  _beginSourceRecovery(error, { quality, stage, fresh = false, delay = 0 }) {
    const state = this._readPlaybackState();
    if (this._sourceRecoveryUsed || !state.currentId || state.currentId !== this._currentId || state.scopeChanging
      || state.connected === false && !state.recoveringSync) return false;
    this._sourceRecoveryUsed = true;
    const start = this._roomStart;
    const continueStart = start?.opening && this.isRoomStartPending(start);
    this._finishDurationWait(false);
    const trackId = state.currentId;
    const generation = ++this._generation;
    if (continueStart) {
      start.generation = generation;
      start.awaitingSource = true;
    }
    this._abort?.abort();
    this._playPromise = null;
    this._loading = null;
    this._reportDiagnostic('source-recovery', { action: stage, code: error.code, status: error.status,
      mediaErrorCode: this.audio.error?.code, resolveStage: error.playback?.resolveStage, requestedQuality: quality });
    this._discardAlternate();
    this._finishAudioFade();
    this._pause('source-recovery');
    this._url = null;
    this.audio.removeAttribute?.('src');
    this.audio.load?.();
    this._kind = null;
    this._quality = null;
    const output = stage === 'output';
    this._setStatus('recovering-source', output
      ? { code: error.code, message: '正在恢复本机音频输出…' }
      : { message: '正在恢复这首歌的音源…', retryPending: delay > 0 });
    const canResume = ['stall', 'download', 'resolve'].includes(stage) && state.playing
      && !state.localRoomPaused && !state.transition && !state.startInMs;
    const recovery = { fresh, scope: state.scopeVersion, quality, resumeKey: canResume ? this._timelineKey(state) : null,
      timelineFallback: stage === 'timeline' && quality !== this._sourceRequestQuality };
    const current = () => this._sourceRecovery === recovery && generation === this._generation
      && this._readPlaybackState().currentId === trackId && this._readPlaybackState().scopeVersion === recovery.scope;
    this._sourceRecovery = recovery;
    recovery.deadline = setTimeout(() => {
      if (!current()) return;
      ++this._generation;
      this._abort?.abort();
      this._loading = null;
      this._fail(Object.assign(new Error(output ? '恢复本机音频输出超时，请点播放重试。'
        : '恢复音源超时。可点重试，或到原平台确认这首歌能否播放。'), {
        code: output ? 'OUTPUT_RECOVERY_TIMEOUT' : 'SOURCE_RECOVERY_TIMEOUT', playback: error.playback,
      }));
    }, SOURCE_RECOVERY_TIMEOUT);
    recovery.deadline?.unref?.();
    if (delay > 0) {
      recovery.retry = setTimeout(() => {
        if (!current()) return;
        this._setStatus('recovering-source', { message: '正在恢复这首歌的音源…' });
        if (current()) void this._loadTrack(trackId, null, quality, { recovery });
      }, delay);
      recovery.retry?.unref?.();
    } else void this._loadTrack(trackId, null, quality, { recovery });
    return true;
  }

  _finishSourceRecovery() {
    const recovery = this._sourceRecovery;
    if (!recovery) return;
    this._sourceRecovery = null;
    clearTimeout(recovery.retry);
    clearTimeout(recovery.deadline);
  }

  _handleMediaError(fallbackCode) {
    if (this._destroyed || !this._currentId || !this._url || this._ending || this._status.state === 'error'
      || this.audio.currentSrc && this.audio.currentSrc !== this._url) return;
    // Terminal errors and manual reloads finish the pending start. A recoverable
    // initial download/decoder error keeps it until the new source is verified.
    const code = this.audio.error?.code || fallbackCode;
    if (this._source === 'apple-music') {
      if (this._readPlaybackState().playbackScope === 'room') {
        this._appleUnavailable = true;
        this._needsAlignment = true;
        void this.reloadSource();
      } else {
        this._fail(Object.assign(new Error(this.audio.error?.message || 'Apple Music 暂时无法播放这首歌。'), {
          code: 'APPLE_PLAYBACK_UNAVAILABLE',
        }));
      }
      return;
    }
    const decode = code === 3;
    // WebView reports output startup failures as MEDIA_ERR_DECODE too.
    // Only this explicit renderer error warrants reopening the same quality.
    // Share the single source retry and its deadline. Never log the native message.
    if (decode && /^AUDIO_RENDERER_ERROR(?::|$)/.test(this.audio.error?.message ?? '')) {
      const state = this._readPlaybackState();
      const error = Object.assign(new Error('本机音频输出中断，请点播放重试。'), { code: 'MEDIA_OUTPUT_FAILED' });
      if (this._kind === 'full' && !this._publicOuter && state.playing && !state.localRoomPaused
        && state.connected !== false && !state.transition && !state.startInMs && this._status.state !== 'blocked'
        && this._beginSourceRecovery(error, { stage: 'output', quality: this._sourceRequestQuality || undefined })) return;
      this._fail(error);
      return;
    }
    const error = Object.assign(new Error(decode
      ? '设备未能解码音频。可切换本机播放音质后重试。'
      : this._publicOuter ? '网易云未向本机提供可验证的完整公开音源，可到原平台查看。'
        : '音频地址暂不可用。可点重试，或到原平台确认这首歌能否播放。'), {
      code: this._publicOuter ? 'PUBLIC_AUDIO_UNAVAILABLE' : decode ? 'MEDIA_DECODE_FAILED'
        : code === 2 ? 'MEDIA_DOWNLOAD_FAILED' : 'MEDIA_UNAVAILABLE',
    });
    const codecFallback = !this._publicOuter && this._quality?.lossless && !this._codecFallback
      && ['auto', 'lossless', 'hires'].includes(this._qualityPreference) && [3, 4].includes(code);
    if (!codecFallback && [2, 3, 4].includes(code) && this._tryOtherRoomPlatform()) return;
    if (codecFallback && !this._sourceRecoveryUsed) this._codecFallback = true;
    if (codecFallback || [2, 4].includes(code) && !this._publicOuter) {
      if (this._beginSourceRecovery(error, {
        quality: codecFallback ? this._startingQuality(this._currentId, true) : this._sourceRequestQuality || undefined,
        stage: codecFallback ? 'decode' : 'download', fresh: !codecFallback,
      })) return;
    }
    this._fail(error);
  }

  _clearSourceResume() {
    if (!this._resumeSourceOnSync) return;
    this._resumeSourceOnSync = null;
    if (this._status.state === 'error') this._onStatus?.(this.getStatus());
  }

  async _checkSourceOutage(pending) {
    // A source can time out before the room heartbeat observes the same
    // interruption. Reuse one bounded read. A healthy reply, cancellation or
    // loss of access must not arm a retry for an unrelated later disconnect.
    try {
      const room = await this.client.refresh();
      if (room?.connected === false && room.awaitingSync === true) return;
    } catch { /* No confirmed room outage. Leave retry to the listener. */ }
    if (this._resumeSourceOnSync === pending) this._clearSourceResume();
  }

  _fail(error, extra = {}) {
    if (this._status.state === 'error') return;
    this._metadataSince = null;
    this._finishDurationWait(false);
    // Some native players echo the entire temporary address in their error.
    if (this._source === 'kugou' && this._url && String(error?.message).includes(this._url)) {
      error = Object.assign(new Error('酷狗音乐暂时无法播放，请重试。'), { code: 'MEDIA_UNAVAILABLE' });
    }
    const { resolveStage, platformLogin, requestedQuality } = error?.playback ?? {};
    const recovery = this._sourceRecovery;
    const state = this._readPlaybackState();
    const disconnected = state.connected === false;
    if (recovery?.resumeKey && !this._url && recovery.resumeKey === this._timelineKey(state)
      && (disconnected ? state.awaitingSync !== false : typeof this.client.refresh === 'function')
      && !platformLogin && ![401, 403].includes(error?.status)
      && ['NETWORK_ERROR', 'SOURCE_RECOVERY_TIMEOUT'].includes(error?.code)) {
      this._resumeSourceOnSync = { resumeKey: recovery.resumeKey, quality: recovery.quality };
      if (!disconnected) void this._checkSourceOutage(this._resumeSourceOnSync);
    }
    this._finishSourceRecovery();
    this._reportDiagnostic('media-error', {
      code: error?.code, status: error?.status, mediaErrorCode: this.audio.error?.code,
      resolveStage, platformLogin,
      requestedQuality: requestedQuality ?? extra.requestedQuality ?? this._sourceRequestQuality,
      sourceKind: ['preview', 'unknown'].includes(this._kind) ? this._kind : undefined,
    });
    this.finishRoomStart(this._roomStart);
    this._discardAlternate();
    this._finishAudioFade();
    this._pause('playback-guard');
    this._setRate(1);
    this._quality = null;
    this._loudnessDb = null;
    this._requestedQuality = null;
    this._qualityLimited = false;
    this._serverFallbackReason = null;
    this.client.setAudioPosition?.(this.currentTime, { trackId: this._currentId, active: false });
    const reason = error?.message || '暂时无法播放这首歌。';
    const message = resolveStage === 'audio-url' && ['missing', 'incomplete', 'rejected'].includes(platformLogin)
      ? reason + '可到「我的 → 设置 → 音乐账号」检查或重新授权。' : reason;
    this._setStatus('error', { message, code: error?.code, resolveStage, platformLogin, ...extra });
    this._onError?.(error);
  }

  destroy() {
    this._destroyed = true;
    this._finishDurationWait(false);
    this._resumeSourceOnSync = null;
    this._finishSourceRecovery();
    this._clearScheduledStart();
    this._discardNext();
    this._finishAudioFade();
    this._discardAlternate();
    this._alternateAudio?.remove?.();
    this._alternateAudio = null;
    this.finishRoomStart(this._roomStart);
    ++this._generation;
    this._abort?.abort();
    this._unsubscribe?.();
    this._unsubscribeApple?.();
    clearInterval(this._syncTimer);
    clearInterval(this._stallTimer);
    this._eventTarget?.removeEventListener('pageshow', this._resume);
    this._visibilityTarget?.removeEventListener('visibilitychange', this._resume);
    this._pause('playback-guard');
    this._setRate(1);
    this.audio.removeAttribute?.('src');
    this.audio.load?.();
    for (const [event, handler] of Object.entries(this._handlers)) this.audio.removeEventListener(event, handler);
  }
}
