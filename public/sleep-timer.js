export const SLEEP_TIMER_MINUTES = Object.freeze([15, 30, 45, 60]);

const TICK_MS = 1000;
const RESUME_EVENTS = ['focus', 'online', 'pageshow'];
const RETRYABLE_PAUSE = new Set(['NETWORK_ERROR', 'ROOM_OFFLINE', 'SOLO_REQUIRED', 'stale-playback', 'room-busy']);

function soloScope(state) {
  if (state?.playbackScope !== 'solo' || state.scopeChanging || !state.user?.username) return null;
  return { username: state.user.username, scopeVersion: state.scopeVersion };
}

function matchesScope(state, scope) {
  const current = soloScope(state);
  return current && current.username === scope.username && current.scopeVersion === scope.scopeVersion;
}

function playbackIntent(state) {
  return { ...soloScope(state), currentId: state.currentId, playbackVersion: state.playbackVersion };
}

export class SleepTimer {
  constructor({
    getState, pause, armEnd, onChange, onError, now = Date.now,
    schedule = (callback, delay) => setTimeout(callback, delay), cancel = id => clearTimeout(id),
    eventTarget = globalThis.window, visibilityTarget = globalThis.document,
  }) {
    this.readPlayback = getState;
    this.pause = pause;
    this.armEnd = armEnd;
    this.onChange = onChange;
    this.onError = onError;
    this.now = now;
    this.schedule = schedule;
    this.cancel = cancel;
    this.eventTarget = eventTarget;
    this.visibilityTarget = visibilityTarget;
    this.timer = null;
    this.wake = null;
    this.operation = false;
    this.retryAt = 0;
    this.destroyed = false;
    this.lastPublished = '';
    this.adoptServerTimer(getState());
    this.onResume = () => this.update();
    for (const event of RESUME_EVENTS) eventTarget?.addEventListener(event, this.onResume);
    visibilityTarget?.addEventListener('visibilitychange', this.onResume);
  }

  getState() {
    const { timer } = this;
    const remainingMs = timer?.deadline == null ? null : Math.max(0, timer.deadline - this.now());
    return {
      mode: timer?.mode || 'off',
      remainingMs,
      deadline: timer?.deadline ?? null,
      minutes: timer?.minutes ?? null,
      trackId: timer?.trackId ?? null,
      pending: this.operation,
      waitingForConnection: remainingMs === 0 && this.readPlayback()?.connected === false,
    };
  }

  async set(option) {
    if (option !== null && option !== 'track' && !SLEEP_TIMER_MINUTES.includes(option)) {
      throw new RangeError('无效的定时停止选项。');
    }
    if (this.destroyed || this.operation) return this.getState();
    const state = this.readPlayback();
    const scope = soloScope(state);
    if (!scope) {
      if (option === null) return this.getState();
      throw new Error('请在独听时设置定时停止。');
    }
    this.adoptServerTimer(state);
    if (option === 'track' && (!state.currentId || !(state.current?.duration > 0))) {
      throw new Error('先播放一首有时长的歌曲。');
    }
    const changesServer = option === 'track' || this.timer?.mode === 'track';
    this.operation = changesServer;
    if (changesServer) this.publish();
    try {
      if (option === 'track') {
        await this.armEnd(true, playbackIntent(state));
      } else if (this.timer?.mode === 'track') {
        await this.armEnd(false, playbackIntent(state));
      }
      const latest = this.readPlayback();
      if (this.destroyed || !matchesScope(latest, scope)) return this.getState();
      if (option === 'track') {
        this.timer = latest.currentId === state.currentId && latest.sleepAfterTrack
          ? { mode: 'track', scope, trackId: state.currentId } : null;
      } else if (option === null) this.timer = null;
      else this.timer = { mode: 'minutes', scope, minutes: option, deadline: this.now() + option * 60_000 };
      this.retryAt = 0;
      this.clearWake();
    } finally {
      this.operation = false;
      this.update();
      this.publish();
    }
    return this.getState();
  }

  update(state = this.readPlayback()) {
    if (this.destroyed) return;
    this.adoptServerTimer(state);
    const { timer } = this;
    if (!timer) return;
    if (!matchesScope(state, timer.scope)
      || (!this.operation && timer.mode === 'track' && (state.currentId !== timer.trackId || !state.sleepAfterTrack))) {
      this.timer = null;
      this.clearWake();
      this.publish();
      return;
    }
    if (timer.mode !== 'minutes') {
      this.publish();
      return;
    }
    const now = this.now();
    if (!this.operation && now >= timer.deadline && now >= this.retryAt && state.connected !== false) {
      if (state.currentId && (state.playing || state.transition)) {
        void this.expire(timer, state);
        return;
      }
      this.timer = null;
      this.clearWake();
    } else if (this.wake === null) {
      const next = now < timer.deadline ? timer.deadline : this.retryAt;
      const delay = next > now ? Math.min(TICK_MS, next - now) : TICK_MS;
      this.wake = this.schedule(() => {
        this.wake = null;
        this.update();
      }, delay);
    }
    this.publish();
  }

  adoptServerTimer(state) {
    if (this.destroyed || this.operation || this.timer || !state?.sleepAfterTrack || !state.currentId) return;
    const scope = soloScope(state);
    if (scope) this.timer = { mode: 'track', scope, trackId: state.currentId };
  }

  async expire(timer, state) {
    this.operation = true;
    this.clearWake();
    this.publish();
    try {
      await this.pause(playbackIntent(state));
      if (this.timer === timer) {
        this.timer = null;
        this.clearWake();
      }
    } catch (error) {
      if (this.timer === timer && matchesScope(this.readPlayback(), timer.scope)) {
        if (RETRYABLE_PAUSE.has(error?.code) || error?.status >= 500 || this.readPlayback()?.connected === false) {
          this.retryAt = this.now() + TICK_MS;
        } else {
          this.timer = null;
          this.clearWake();
          this.onError?.(error);
        }
      }
    } finally {
      this.operation = false;
      this.update();
      this.publish();
    }
  }

  publish() {
    if (this.destroyed) return;
    const snapshot = this.getState();
    const signature = JSON.stringify([snapshot.mode, snapshot.deadline, snapshot.trackId,
      snapshot.remainingMs === null ? null : Math.ceil(snapshot.remainingMs / TICK_MS),
      snapshot.pending, snapshot.waitingForConnection]);
    if (signature === this.lastPublished) return;
    this.lastPublished = signature;
    this.onChange?.(snapshot);
  }

  clearWake() {
    if (this.wake === null) return;
    this.cancel(this.wake);
    this.wake = null;
  }

  destroy() {
    this.destroyed = true;
    this.timer = null;
    this.clearWake();
    for (const event of RESUME_EVENTS) this.eventTarget?.removeEventListener(event, this.onResume);
    this.visibilityTarget?.removeEventListener('visibilitychange', this.onResume);
  }
}
