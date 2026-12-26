// MusicKit owns the user token and the only Apple decoder on this page.
const CONNECTION = 'tongpin.apple-music.connection.v1';
const SDK_URL = 'https://js-cdn.music.apple.com/musickit/v3/musickit.js';
const cancelled = () => new DOMException('操作已取消。', 'AbortError');
const playbackError = 'Apple Music 无法播放这首歌的完整版，请检查订阅和所在地区。';
let loadingSDK;

function requiresGesture(error) {
  return error?.name === 'NotAllowedError' || error?.code === 'USER_INTERACTION_REQUIRED';
}

function loadMusicKit() {
  if (globalThis.MusicKit) return Promise.resolve(globalThis.MusicKit);
  if (loadingSDK) return loadingSDK;
  loadingSDK = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    const finish = () => {
      clearTimeout(timer);
      document.removeEventListener('musickitloaded', finish);
      script.onerror = null;
      if (globalThis.MusicKit) resolve(globalThis.MusicKit);
      else {
        script.remove();
        reject(new Error('无法加载 Apple Music，请检查网络后重试。'));
      }
    };
    const timer = setTimeout(finish, 15000);
    // v3 initializes asynchronously, after the script's own load event.
    document.addEventListener('musickitloaded', finish);
    script.onerror = finish;
    script.src = SDK_URL;
    script.async = true;
    document.head.append(script);
  }).catch(error => {
    loadingSDK = null;
    throw error;
  });
  return loadingSDK;
}

function localStorageIfAvailable() {
  try { return globalThis.localStorage; } catch { return null; }
}

export function createAppleMusic({ getToken, loadSDK = loadMusicKit, storage = localStorageIfAvailable() }) {
  let kit, music, preparing, active, connectionId;
  let expires = 0;
  let revision = 0;
  let destroyed = false;
  let authorized = false;
  let storefront = 'cn';
  let saved;
  try { saved = storage?.getItem(CONNECTION); } catch { /* This tab can still authorize. */ }
  const listeners = new Set();
  const events = ['authorizationStatusDidChange', 'storefrontCountryCodeDidChange', 'storefrontIdentifierDidChange'];

  function remember(value) {
    saved = value;
    try {
      if (value) storage?.setItem(CONNECTION, value);
      else if (storage?.getItem(CONNECTION) === connectionId) storage.removeItem(CONNECTION);
    } catch { /* Keep the connection in memory only. */ }
  }

  function notify() {
    const connected = Boolean(music?.isAuthorized && connectionId && saved === connectionId);
    const country = String(music?.storefrontCountryCode || music?.storefrontId).toLowerCase();
    const next = connected && /^[a-z]{2}$/.test(country) ? country : 'cn';
    if (connected === authorized && next === storefront) return;
    authorized = connected;
    storefront = next;
    if (!connected) active?.destroy();
    for (const listener of listeners) listener({ isAuthorized: authorized, storefront });
  }

  function onStorage(event) {
    if (event.key !== CONNECTION && event.key !== null) return;
    saved = event.newValue;
    notify();
  }
  globalThis.addEventListener?.('storage', onStorage);

  async function configure() {
    const { developerToken, expiresAt, connectionId: id } = await getToken();
    if (!developerToken || !id) throw new Error('此站点尚未配置 Apple Music。');
    if (destroyed) throw cancelled();
    const sdk = await loadSDK();
    if (destroyed) throw cancelled();
    let instance, timer;
    try {
      const configuring = sdk.configure({
        developerToken,
        app: { name: '同频 ListenTogether' },
        bitrate: sdk.PlaybackBitrate?.HIGH,
      });
      const timeout = new Promise((_, reject) => { timer = setTimeout(reject, 15000); });
      instance = await Promise.race([configuring, timeout]) || sdk.getInstance();
    } catch {
      throw new Error('Apple Music 初始化失败，请检查站点配置后重试。');
    } finally {
      clearTimeout(timer);
    }
    if (destroyed) throw cancelled();
    if (instance !== music) {
      for (const event of events) music?.removeEventListener(event, notify);
      for (const event of events) instance.addEventListener(event, notify);
    }
    kit = sdk;
    music = instance;
    connectionId = id;
    expires = Number(expiresAt) || Infinity;
    notify();
  }

  function prepare() {
    if (destroyed) return Promise.reject(cancelled());
    if (preparing) return preparing;
    if (music && Date.now() + 60000 < expires) {
      notify();
      return Promise.resolve();
    }
    preparing = configure().finally(() => { preparing = null; });
    return preparing;
  }

  return {
    prepare,
    get isAuthorized() { return authorized; },
    get hasSavedConnection() { return Boolean(saved); },
    get storefront() { return storefront; },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async authorize() {
      const request = ++revision;
      if (!music || Date.now() + 60000 >= expires) await prepare();
      if (destroyed || request !== revision) throw cancelled();
      // Invoke from the click handler when preconfigured, before yielding to a new task.
      try {
        // Never silently bind another session's still-authorized Apple account.
        if (music.isAuthorized && saved !== connectionId) await music.unauthorize();
        if (destroyed || request !== revision) throw cancelled();
        await music.authorize();
      } catch {
        if (destroyed || request !== revision) throw cancelled();
        throw new Error('Apple Music 登录未完成，请允许弹出登录窗口后重试。');
      }
      if (destroyed || request !== revision) throw cancelled();
      if (!music.isAuthorized) throw new Error('请在 Apple Music 登录窗口中完成授权。');
      remember(connectionId);
      notify();
    },
    async unauthorize() {
      ++revision;
      const revoke = authorized;
      remember(null);
      notify();
      if (revoke) {
        try { await music.unauthorize(); }
        catch { throw new Error('已断开本机连接，Apple Music 端退出未完成。'); }
      }
    },
    createMedia(songId, duration) {
      if (destroyed || !authorized || !music.isAuthorized) throw new Error('请先登录 Apple Music。');
      if (!/^[1-9]\d{0,19}$/.test(String(songId))) throw new Error('Apple Music 歌曲编号无效。');
      active?.destroy();
      active = new AppleMedia(kit, music, String(songId), Number(duration));
      return active;
    },
    destroy() {
      destroyed = true;
      active?.destroy();
      listeners.clear();
      globalThis.removeEventListener?.('storage', onStorage);
      for (const event of events) music?.removeEventListener(event, notify);
    },
  };
}

// setQueue cannot be aborted. Serialize writes across rapid track changes, even
// if the app recreates its local session while MusicKit still has work queued.
const pendingQueues = new WeakMap();

class AppleMedia extends EventTarget {
  readyState = 0;
  networkState = 0;
  paused = true;
  ended = false;
  seeking = false;
  error = null;
  _muted = false;
  _volume = 1;
  _rate = 1;
  _position = 0;
  _listeners = [];
  _playId = 0;

  constructor(kit, music, songId, duration) {
    super();
    // Keep MusicKit's credentials outside enumerable media state.
    Object.defineProperties(this, { kit: { value: kit }, music: { value: music } });
    this.songId = songId;
    this.src = 'apple:' + songId;
    this.expectedDuration = this.duration = duration;
  }

  get currentSrc() { return this.src; }
  get muted() { return this._muted; }
  set muted(value) { this._muted = Boolean(value); this._applyVolume(); }
  get volume() { return this._volume; }
  set volume(value) { this._volume = value; this._applyVolume(); }
  get playbackRate() { return this._rate; }
  set playbackRate(value) {
    this._rate = value;
    if (this.src && this.readyState) this.music.playbackRate = value;
  }

  _applyVolume() {
    if (!this.src || !this.readyState) return;
    const value = this._muted || !this._verified || this.paused ? 0 : this._volume;
    if (value !== this.music.volume) this.music.volume = value;
  }

  get currentTime() {
    if (!this.readyState || this.seeking || this.ended) return this._position;
    return Number.isFinite(this.music.currentPlaybackTime) ? this.music.currentPlaybackTime : this._position;
  }

  set currentTime(value) {
    if (!this.src || !Number.isFinite(value)) return;
    this.ended = false;
    this._position = Math.max(0, value);
    if (!this.readyState) return;
    this.seeking = true;
    this._emit('seeking');
    const last = pendingQueues.get(this.music) || Promise.resolve();
    const seek = last.then(() => {
      if (this.src && this._seek === seek) return this.music.seekToTime(this._position);
    });
    this._seek = seek;
    const settled = seek.then(() => {
      if (!this.src || this._seek !== seek) return;
      this.seeking = false;
      this._emit('seeked');
    }, () => {
      if (this._seek !== seek) return;
      this.seeking = false;
      this._fail();
    });
    pendingQueues.set(this.music, settled);
  }

  _emit(event) {
    if (this.src) this.dispatchEvent(new Event(event));
  }

  _listen(event, callback) {
    this._listeners.push([event, callback]);
    this.music.addEventListener(event, callback);
  }

  load() {
    if (!this.src || this._loading) return;
    this.networkState = 2;
    this._loadTimer = setTimeout(() => this._fail(), 15000);
    const last = pendingQueues.get(this.music) || Promise.resolve();
    this._loading = last.then(async () => {
      if (!this.src || this.error) return;
      const music = this.music;
      if (!music.isAuthorized || music.previewOnly) return this._fail();
      music.volume = 0;
      this._listen('drmUnsupported', () => this._fail());
      this._listen('mediaPlaybackError', event => {
        const error = event.error || event;
        if (this._started && requiresGesture(error)) this._started(error);
        else this._fail();
      });
      const queue = await music.setQueue({
        song: this.songId, startPlaying: false, repeatMode: this.kit.PlayerRepeatMode?.none,
      });
      if (!this.src || this.error) return;
      const item = queue?.currentItem || music.queue?.currentItem;
      if (queue?.isEmpty || (item?.id && String(item.id) !== this.songId)) return this._fail();
      this._listen('playbackStateDidChange', event => this._state(event.state));
      this._listen('playbackTimeDidChange', () => {
        if (!this.paused && !this._verified) this._checkPlayback();
        if (this._verified) this._emit('timeupdate');
      });
      this._listen('playbackDurationDidChange', () => {
        if (!this.paused) this._checkPlayback();
      });
      this._listen('mediaCanPlay', () => {
        if (this.error) return;
        this.readyState = 3;
        this._emit('canplay');
      });
      this.readyState = 1;
      this.networkState = 1;
      this.playbackRate = this._rate;
      this._emit('loadedmetadata');
      if (this._position && !this.seeking) this.currentTime = this._position;
    }).catch(() => this._fail()).finally(() => clearTimeout(this._loadTimer));
    pendingQueues.set(this.music, this._loading);
  }

  // Authorization alone does not prove full playback. Keep the decoder silent
  // until MusicKit confirms the expected recording and full playback duration.
  _checkPlayback() {
    const music = this.music;
    const item = music.nowPlayingItem || music.queue?.currentItem;
    const duration = Number(music.currentPlaybackDuration);
    if (!music.isAuthorized || music.previewOnly || (item?.id && String(item.id) !== this.songId)
      || (duration > 0 && this.expectedDuration > 0 && Math.abs(duration - this.expectedDuration) > 3)) {
      this._fail();
      return;
    }
    if (duration > 0 && Number.isFinite(duration) && this._playing) {
      this.duration = duration;
      this._verified = true;
      this._applyVolume();
      if (this._started) {
        this._started();
        this._started = null;
        this._emit('playing');
      }
    }
  }

  _state(state) {
    if (this.error || !this.src) return;
    const states = this.kit.PlaybackStates;
    if (state === states.playing) {
      if (this.paused) { this.music.pause(); return; }
      this.readyState = 4;
      this._playing = true;
      const resuming = !this._started;
      this._checkPlayback();
      if (resuming && this._verified && !this.error) this._emit('playing');
    } else if (state === states.ended || state === states.completed) {
      if (this.ended || !this._verified) return;
      this._playing = false;
      this.ended = true;
      this.paused = true;
      this._applyVolume();
      this._position = this.duration;
      this._emit('ended');
    } else if (state === states.paused || state === states.stopped) {
      if (this.paused) return;
      this._playing = false;
      this.paused = true;
      this._applyVolume();
      this._started?.();
      this._emit('pause');
    } else if (state === states.waiting || state === states.stalled || state === states.loading) {
      this.readyState = 2;
      this._emit('waiting');
    }
  }

  async play() {
    if (!this.src || this.error) throw cancelled();
    this.load();
    const id = ++this._playId;
    if (!this.readyState) await this._loading;
    while (this.seeking && this.src && id === this._playId) await this._seek.catch(() => {});
    if (id !== this._playId || !this.src || this.error) throw cancelled();
    this._started?.();
    const started = new Promise(resolve => { this._started = resolve; });
    const timeout = setTimeout(() => this._fail(), 15000);
    this.paused = false;
    this.ended = false;
    this._applyVolume();
    try {
      // Some versions return void, so wait for an actual playback state.
      const attempt = Promise.resolve(this.music.play());
      await Promise.race([attempt, started]);
      if (id === this._playId && !this.paused && !this._playing && this.music.isPlaying) {
        this._state(this.kit.PlaybackStates.playing);
      }
      const blocked = await started;
      if (blocked) throw blocked;
    } catch (error) {
      if (id !== this._playId || !this.src) throw cancelled();
      this.pause();
      if (requiresGesture(error)) throw new DOMException('点播放以开始 Apple Music。', 'NotAllowedError');
      this._fail();
      throw cancelled();
    } finally {
      clearTimeout(timeout);
    }
    if (id !== this._playId || !this.src || this.error) throw cancelled();
  }

  pause() {
    ++this._playId;
    this._started?.();
    this._started = null;
    this._playing = false;
    if (!this.src || this.paused) return;
    this.paused = true;
    this._applyVolume();
    this.music.pause();
    this._emit('pause');
  }

  _fail() {
    if (this.error || !this.src) return;
    this.error = { code: 4, appleCode: 'APPLE_PLAYBACK_UNAVAILABLE', message: playbackError };
    this.pause();
    this._emit('error');
  }

  removeAttribute(name) {
    if (name === 'src') this.destroy();
  }

  destroy() {
    if (!this.src) return;
    this.pause();
    clearTimeout(this._loadTimer);
    this.src = '';
    this.readyState = 0;
    for (const [event, callback] of this._listeners) this.music.removeEventListener(event, callback);
    this._listeners = [];
  }
}
