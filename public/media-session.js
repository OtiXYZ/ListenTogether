/**
 * Browser system media controls (Media Session API). Desktop browsers, mobile
 * lock screens and OS media keys read this surface. The Android shell uses its
 * native bridge instead, so the page must not also publish here.
 */
const TRACK_HOSTS = new Set(['y.gtimg.cn', 'music.126.net']);

/** Only official cover hosts over HTTPS may become system artwork. */
export function mediaArtworkURL(cover) {
  if (typeof cover !== 'string' || !cover || cover.length > 1000) return '';
  try {
    const url = new URL(cover);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return '';
    const appleCover = /^is\d+(?:-ssl)?\.mzstatic\.com$/.test(url.hostname) && url.pathname.startsWith('/image/');
    if (!(TRACK_HOSTS.has(url.hostname) || url.hostname.endsWith('.music.126.net') || appleCover)) return '';
    url.hash = '';
    return url.href.length <= 1000 ? url.href : '';
  } catch { return ''; }
}

const finite = value => Number.isFinite(Number(value)) ? Number(value) : 0;

// The Android media service is already running for this output. Keep its
// pause action and zero-speed buffering state during a bounded interruption.
// A real pause, revoked session or another output always wins.
export function androidTransportStatus(state, status, media, { sameTrack, preparing, expired = false }) {
  if (state.soloNeedsTakeover || state.scopeChanging || state.localSoloPaused
    || state.localRoomPaused || state.pausePending) return 'paused';
  if (preparing) return expired ? 'paused' : 'buffering';
  if (!sameTrack || !(state.playing || state.playPending) || ['error', 'blocked'].includes(status)) return 'paused';
  if (status === 'playing' && !media.paused && (state.connected || state.recoveringSync)) return 'playing';
  if (expired || !(state.connected || state.awaitingSync)) return 'paused';
  // play() clears paused before the playing event. A room update in
  // between still sees the previous decoder status. Dropping the existing
  // service here can make its next foreground start fail on the lock screen.
  if (status === 'paused' && state.connected && state.playing && media.paused === false) return 'buffering';
  return ['loading', 'ready', 'playing', 'recovering-source', 'disconnected'].includes(status)
    || (status === 'paused' && media.ended) ? 'buffering' : 'paused';
}

export class WebMediaSession {
  constructor({ handlers = {}, session = globalThis.navigator?.mediaSession, Metadata = globalThis.MediaMetadata } = {}) {
    this.handlers = handlers;
    this.session = session || null;
    this.Metadata = typeof Metadata === 'function' ? Metadata : null;
    this.supported = Boolean(this.session && this.Metadata && typeof this.session.setActionHandler === 'function');
    this.trackId = '';
    this.playbackState = '';
    this.positionAt = -Infinity;
    this.previousEnabled = true;
    this.nextEnabled = null;
    if (this.supported) this._bind();
  }

  _action(action, handler) {
    try { this.session.setActionHandler(action, handler); } catch { /* Unsupported action in this browser. */ }
  }

  _bind() {
    this._action('play', () => this.handlers.onPlay?.());
    this._action('pause', () => this.handlers.onPause?.('pause'));
    this._action('stop', () => this.handlers.onPause?.('stop'));
    this._action('seekto', details => { if (Number.isFinite(Number(details?.seekTime))) this.handlers.onSeek?.(Math.max(0, Number(details.seekTime))); });
    this._action('seekbackward', details => this.handlers.onSeekRelative?.(-Math.abs(finite(details?.seekOffset) || 10)));
    this._action('seekforward', details => this.handlers.onSeekRelative?.(Math.abs(finite(details?.seekOffset) || 10)));
    this._action('previoustrack', () => this.handlers.onPrevious?.());
    this._action('nexttrack', () => this.handlers.onNext?.());
  }

  _setMetadata(track) {
    const artwork = mediaArtworkURL(track.cover);
    try {
      this.session.metadata = new this.Metadata({
        title: String(track.title || '同频').slice(0, 160),
        artist: String(track.artist || '同频').slice(0, 160),
        album: String(track.album || '一起听').slice(0, 160),
        ...(artwork ? { artwork: [{ src: artwork }] } : {}),
      });
    } catch { /* Metadata is optional; actions still work. */ }
  }

  _clearPosition() {
    if (typeof this.session.setPositionState !== 'function') return;
    try { this.session.setPositionState(null); } catch { /* Already cleared. */ }
  }

  _setPosition(position, duration) {
    if (typeof this.session.setPositionState !== 'function' || !(duration > 0)) { this._clearPosition(); return; }
    const at = Math.min(duration, Math.max(0, finite(position)));
    const now = Date.now();
    if (now - this.positionAt < 900) return;
    this.positionAt = now;
    try { this.session.setPositionState({ duration, position: at, playbackRate: 1 }); }
    catch { this._clearPosition(); }
  }

  /** Drive from the same snapshot that renders the in-page playback controls. */
  update({ track = null, playing = false, connected = false, status = '', position = 0, duration = 0, canSeek = false, canNext = false, canPrevious = true } = {}) {
    if (!this.supported) return;
    if (!track) { this.clear(); return; }
    if (this.trackId !== track.id) {
      this.trackId = track.id;
      this.playbackState = '';
      this.positionAt = -Infinity;
      this._setMetadata(track);
    }
    const state = connected && playing && status === 'playing' ? 'playing' : 'paused';
    if (state !== this.playbackState) {
      this.playbackState = state;
      try { this.session.playbackState = state; } catch { /* Read-only in this browser. */ }
    }
    if (canSeek && duration > 0) this._setPosition(position, duration);
    else this._clearPosition();
    if (canPrevious !== this.previousEnabled) {
      this.previousEnabled = canPrevious;
      this._action('previoustrack', canPrevious ? () => this.handlers.onPrevious?.() : null);
    }
    if (canNext !== this.nextEnabled) {
      this.nextEnabled = canNext;
      this._action('nexttrack', canNext ? () => this.handlers.onNext?.() : null);
    }
  }

  clear() {
    if (!this.supported) return;
    this.trackId = '';
    this.playbackState = '';
    this.positionAt = -Infinity;
    try { this.session.metadata = null; } catch { /* Nothing to clear. */ }
    try { this.session.playbackState = 'none'; } catch { /* Read-only in this browser. */ }
    this._clearPosition();
    if (this.previousEnabled) this._action('previoustrack', null);
    if (this.nextEnabled !== false) this._action('nexttrack', null);
    this.previousEnabled = this.nextEnabled = false;
  }
}
