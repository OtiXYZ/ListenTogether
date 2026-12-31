// Android's MediaPlayer owns only the decoder. AudioPlayer still owns the
// playback grant, timeline validation, room sync, seek and end-of-track policy.
let sequence = 0;

// Watch the current headset route before choosing a decoder. Unsupported
// devices keep the normal HTML element, including preloading and crossfade.
export function watchSpatialRoute(bridge) {
  if (!bridge?.postMessage || !Promise.withResolvers) return null;
  const route = { bridge, available: false, active: null };
  const receive = ({ data }) => {
    if (data === 'enabled' || data === 'disabled') {
      route.available = data === 'enabled';
      return;
    }
    let message;
    try { message = JSON.parse(data); } catch { return; }
    if (route.active && message?.id === route.active.session) route.active.receive(message);
  };
  try {
    bridge.onmessage = receive;
    bridge.postMessage(JSON.stringify({ action: 'watch' }));
  }
  catch { return null; }
  return route;
}

export class AndroidSpatialAudio extends EventTarget {
  static supports(url) {
    return url.protocol === 'https:' && !url.port && !url.username && !url.password && !url.hash
      && (url.hostname.endsWith('.music.126.net') || url.hostname.endsWith('.stream.qqmusic.qq.com')
        || ['stream.qqmusic.qq.com', 'aqqmusic.tc.qq.com', 'sharefs.kugou.com', 'sharefs.tx.kugou.com',
          'fsandroid.kugou.com', 'fsmobile.tx.kugou.com'].includes(url.hostname));
  }

  constructor(route, fallback) {
    super();
    this.route = route;
    this.bridge = route.bridge;
    this.fallback = fallback;
    this.session = String(++sequence);
    this.duration = NaN;
    this.readyState = this.networkState = 0;
    this.position = this.seekSerial = 0;
    this.gain = this.rate = 1;
    this.paused = true;
    this.ended = this.seeking = this.silent = false;
    this.runningSince = null;
    route.active = this;
  }

  get currentSrc() { return this.src; }
  get currentTime() {
    if (this.runningSince === null) return this.position;
    return Math.min(this.duration, this.position + (performance.now() - this.runningSince) * this.rate / 1000);
  }
  set currentTime(seconds) {
    if (!this.readyState || !Number.isFinite(seconds)) return;
    this.position = Math.max(0, Math.min(this.duration, seconds));
    this.runningSince = null;
    this.ended = false;
    this.seeking = true;
    this.send('seek', { ms: Math.round(this.position * 1000), serial: ++this.seekSerial });
    this.emit('seeking');
  }
  get volume() { return this.gain; }
  set volume(value) {
    if (value === this.gain) return;
    this.gain = value;
    this.updateVolume();
  }
  get muted() { return this.silent; }
  set muted(value) {
    if (value === this.silent) return;
    this.silent = value;
    this.updateVolume();
  }
  updateVolume() {
    if (this.readyState) this.send('volume', { value: this.silent ? 0 : this.gain });
  }
  get playbackRate() { return this.rate; }
  set playbackRate(value) {
    this.position = this.currentTime;
    if (this.runningSince !== null) this.runningSince = performance.now();
    this.rate = value;
    if (this.readyState) this.send('rate', { value });
  }

  emit(event) { this.dispatchEvent(new Event(event)); }

  send(action, payload = {}) {
    if (!this.bridge) return;
    try { this.bridge.postMessage(JSON.stringify({ id: this.session, action, ...payload })); }
    catch { queueMicrotask(() => this.useWeb()); }
  }

  load() {
    if (this.networkState) return;
    this.networkState = 2;
    this.timer = setTimeout(() => this.useWeb(), 4500);
    this.send('load', { url: this.src });
  }

  play() {
    if (!this.bridge) return Promise.reject(new DOMException('Decoder released', 'AbortError'));
    if (this.pending) return this.pending.promise;
    if (!this.paused && this.runningSince !== null) return Promise.resolve();
    this.paused = this.ended = false;
    const pending = Promise.withResolvers();
    this.pending = pending;
    if (this.readyState) this.send('play');
    return pending.promise;
  }

  pause() {
    if (this.paused) return;
    this.position = this.currentTime;
    this.runningSince = null;
    this.paused = true;
    this.pending?.reject(new DOMException('Paused', 'AbortError'));
    this.pending = null;
    if (this.readyState) this.send('pause');
    this.emit('pause');
  }

  receive({ event, ms, serial }) {
    if (!this.bridge) return;
    if (event === 'fallback') return this.useWeb();
    if (!Number.isFinite(ms) || ms < 0) return;
    if (event === 'ready') {
      clearTimeout(this.timer);
      if (this.readyState || !ms) return this.useWeb();
      this.duration = ms / 1000;
      this.readyState = 4;
      this.networkState = 1;
      this.updateVolume();
      if (this.rate !== 1) this.send('rate', { value: this.rate });
      if (!this.paused) this.send('play');
      this.emit('loadedmetadata');
      if (this.bridge) this.emit('canplay');
      return;
    }
    if (event === 'blocked') {
      this.paused = true;
      this.pending?.reject(new DOMException('Audio focus denied', 'NotAllowedError'));
      this.pending = null;
      return;
    }
    if (event === 'paused' && !this.paused) {
      this.pause();
      return;
    }
    if (serial === this.seekSerial && (!this.seeking || event === 'seeked')) {
      this.position = ms / 1000;
      this.runningSince = this.paused || event === 'waiting' ? null : performance.now();
    }
    if (event === 'seeked' && serial === this.seekSerial && this.seeking) {
      this.seeking = false;
      this.emit('seeked');
    } else if (event === 'ended' && serial === this.seekSerial && !this.paused) {
      this.runningSince = null;
      this.paused = this.ended = true;
      this.emit('ended');
    } else if (event === 'waiting' && !this.paused) {
      this.readyState = 2;
      this.emit('waiting');
    } else if (event === 'playing' && !this.paused) {
      this.readyState = 4;
      this.pending?.resolve();
      this.pending = null;
      this.emit('playing');
    } else if (event === 'time' && serial === this.seekSerial && !this.seeking) {
      this.emit('timeupdate');
    }
  }

  useWeb() {
    if (!this.bridge) return;
    this.release();
    this.fallback();
  }

  release() {
    if (!this.bridge) return;
    clearTimeout(this.timer);
    this.send('release');
    if (this.route.active === this) this.route.active = null;
    this.bridge = null;
    this.pending?.reject(new DOMException('Decoder released', 'AbortError'));
    this.pending = null;
  }
}
