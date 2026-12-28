// A loop lives on one verified solo decoder. Only the existing seek command
// moves the timeline. Never synthesize an end, a play command or a queue edit.
export const MIN_INTERVAL = 1;
const tenth = seconds => Math.round(seconds * 10) / 10;
const events = ['timeupdate', 'playing', 'pause', 'ratechange', 'waiting', 'seeking', 'seeked', 'durationchange'];

export function loopTime(seconds) {
  if (seconds == null) return '未标记';
  const ticks = Math.round(seconds * 10);
  return Math.floor(ticks / 600) + ':' + String(Math.floor(ticks / 10) % 60).padStart(2, '0') + '.' + ticks % 10;
}

export class ABLoop {
  constructor({ client, player, onChange, onError }) {
    this.client = client;
    this.player = player;
    this.onChange = onChange;
    this.onError = onError;
    this.tick = this.tick.bind(this);
    this.clear();
  }

  clear(message = '') {
    clearTimeout(this.timer);
    for (const event of events) this.media?.removeEventListener(event, this.tick);
    this.releaseDrag?.(false);
    this.releaseDrag = this.drag = null;
    this.media = null;
    this.a = this.b = null;
    this.limit = 0;
    this.count = 0;
    this.active = false;
    this.message = message;
    this.publish();
  }

  destroy() {
    this.destroyed = true;
    this.clear();
  }

  // Called on transport, ownership and source updates, even with the player closed.
  update(state, status) {
    const media = this.player.audio;
    const eligible = !this.destroyed && state?.playbackScope === 'solo' && state.connected
      && state.soloOutput === 'local' && !state.soloNeedsTakeover && !state.scopeChanging
      && !state.transition && !state.soloFinishedNaturally && state.currentId
      && status?.currentId === state.currentId && status.kind === 'full'
      && !['error', 'recovering-source', 'idle'].includes(status.state);
    if (this.media && (!eligible || this.track !== state.currentId || this.scope !== state.scopeVersion
      || media !== this.media || this.source !== this.player.sourceGeneration)) {
      this.clear();
    }
    this.available = Boolean(eligible);
    this.solo = state?.playbackScope === 'solo';
    this.sleepAfterTrack = state?.sleepAfterTrack;
    this.duration = Math.floor(Math.min(media?.duration, state?.current?.duration) * 10) / 10;
    this.playing = state?.playing && !state.pausePending && !state.localSoloPaused && !state.startInMs;
    if (this.media && (this.b > this.duration || this.a > this.duration - MIN_INTERVAL
      || !Number.isFinite(this.duration) || state.sleepAfterTrack)) {
      this.clear(state.sleepAfterTrack ? '已设为这首播完后暂停，循环已清除。' : '时长已变化，请重新标记。');
    }
    this.publish();
    this.tick();
  }

  get ready() {
    const media = this.player.audio;
    return this.available && Number.isFinite(this.duration) && this.duration >= MIN_INTERVAL
      && media.readyState >= 1 && Number.isFinite(media.currentTime) && !media.error;
  }

  publish() {
    this.onChange?.(this);
  }

  mark(point) {
    const media = this.player.audio;
    if (this.sleepAfterTrack) {
      this.message = '请先关闭「这首播完」睡眠定时。';
      this.publish();
      return;
    }
    if (!this.ready || media.seeking || this.pending || this.manual) {
      this.message = '请等待播放进度就绪，片段至少需要 1 秒。';
      this.publish();
      return;
    }
    const value = Math.min(this.duration, tenth(media.currentTime));
    if (point === 'a' && value > this.duration - MIN_INTERVAL) this.message = '距曲尾不足 1 秒，请提前标记 A。';
    else if (point === 'b' && (this.a == null || value < this.a + MIN_INTERVAL)) this.message = '请先标记 A，至少 1 秒后再标记 B。';
    else {
      if (!this.media) {
        const state = this.client.getPlaybackState();
        this.track = state.currentId;
        this.scope = state.scopeVersion;
        this.media = media;
        this.source = this.player.sourceGeneration;
        for (const event of events) media.addEventListener(event, this.tick);
      }
      this[point] = value;
      if (point === 'a') this.b = null;
      this.active = this.b != null;
      this.count = 0;
      this.message = '';
    }
    this.publish();
    this.tick();
  }

  adjust(point, seconds) {
    if (!this.ready || this[point] == null || !Number.isFinite(seconds) || this.pending) return;
    const min = point === 'a' ? 0 : this.a + MIN_INTERVAL;
    const max = point === 'a' ? (this.b ?? this.duration) - MIN_INTERVAL : this.duration;
    this[point] = tenth(Math.max(min, Math.min(max, seconds)));
    this.message = '';
    this.publish();
    this.tick();
  }

  stop() {
    this.active = false;
    this.cancelDrag();
    this.message = '已停止，保留 A、B 点。';
    this.publish();
    this.tick();
  }

  setLimit(limit) {
    this.limit = limit;
    if (this.active && limit && this.count >= limit) this.active = false;
    this.publish();
    this.tick();
  }

  beginDrag() {
    if (!this.active || this.drag) return;
    this.drag = new Promise(resolve => { this.releaseDrag = resolve; });
    this.tick();
  }

  cancelDrag() {
    const release = this.releaseDrag;
    if (!release) return;
    this.drag = this.releaseDrag = null;
    release(this.handleEnd(this.client.getPlaybackState()));
    this.tick();
  }

  async manualSeek(position) {
    const release = this.releaseDrag;
    this.drag = this.releaseDrag = null;
    if (this.active && (position < this.a || position >= this.b)) this.clear('已跳出选段，循环已清除。');
    const request = this.client.seek(position);
    this.manual = request;
    release?.(request.then(() => true, () => false));
    try { return await request; }
    finally {
      if (this.manual === request) {
        this.manual = null;
        this.tick();
      }
    }
  }

  start() {
    if (this.b == null || this.pending || this.manual || this.sleepAfterTrack || !this.ready) return;
    this.count = 0;
    this.active = true;
    this.message = '';
    this.jump();
  }

  // A scheduled wakeup is only a hint. Buffering, pause, background throttling
  // and rate changes must never be converted to elapsed media time.
  tick() {
    clearTimeout(this.timer);
    const media = this.media;
    if (!this.active || this.pending || this.manual || this.drag || !this.playing || !this.ready
      || media.paused || media.seeking || media.readyState < 3 || media.ended) return;
    const remaining = this.b - media.currentTime;
    if (remaining <= 0) {
      this.boundary();
      return;
    }
    const delay = Math.min(250, Math.max(12, remaining * 1000 / (media.playbackRate || 1)));
    this.timer = setTimeout(this.tick, delay);
  }

  // Native ended can win the race with the wakeup, particularly in background.
  // Let the ordinary end handler proceed when the last pass completes.
  handleEnd(state) {
    if (this.manual && state.playbackScope === 'solo' && state.soloOutput === 'local') {
      return this.manual.then(() => true, () => false);
    }
    if (!this.active || !this.media?.ended || !this.matches(state) || !state.playing
      || state.localRoomPaused || this.media.currentTime < this.b - .05) return false;
    if (this.drag || this.pending) return this.drag || this.pending;
    if (this.media.seeking) return true;
    return this.boundary();
  }

  matches(state) {
    return state.playbackScope === 'solo' && state.soloOutput === 'local' && state.connected
      && !state.scopeChanging && state.scopeVersion === this.scope && state.currentId === this.track
      && this.player.audio === this.media && this.source === this.player.sourceGeneration;
  }

  boundary() {
    this.count++;
    if (this.limit && this.count >= this.limit) {
      this.active = false;
      this.publish();
      return false;
    }
    return this.jump();
  }

  jump() {
    const state = this.client.getPlaybackState();
    if (!this.matches(state) || state.localRoomPaused || state.transition) {
      this.clear();
      return false;
    }
    const target = this.a;
    const media = this.media;
    const request = this.client.seek(target).then(() => {
      if (this.media !== media || !this.active) return true;
      // A late or unlanded acknowledgement must not cause a seek storm.
      if (!media.seeking && media.currentTime >= this.b) {
        this.clear('未能返回 A 点，已退出循环。');
        return false;
      }
      return true;
    }, error => {
      if (this.media === media && !this.destroyed) {
        this.clear('跳转失败，已退出循环。');
        this.onError?.(error);
      }
      return false;
    }).finally(() => {
      this.pending = null;
      if (!this.destroyed) {
        this.publish();
        this.tick();
      }
    });
    this.pending = request;
    this.publish();
    return request;
  }
}
