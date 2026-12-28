const endpoint = '/api/listening-reports';
const clean = value => typeof value === 'string' && !value.includes('://')
  ? value.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 160) : '';

export function outputQuality(quality) {
  if (quality?.lossless === true) return 'lossless';
  return /^(mp3|aac|m4a|opus|ogg|vorbis)$/i.test(quality?.format)
    ? 'lossy' : 'unknown';
}

// In-memory only. Never put track details or a report into shared browser storage.
export class ListeningReportsRecorder {
  constructor(request, now) {
    this.request = request;
    this.now = now;
    this.reset(null);
  }

  reset(username) {
    this.username = username;
    this.revision = '';
    this.enabledAt = null;
    this.rows = [];
    this.lastEnded = null;
    this.pending = null;
    this.retryAt = 0;
    this.failed = false;
    this.generation = (this.generation || 0) + 1;
    this.refreshAt = 0;
    if (username) this.refresh();
  }

  refresh() {
    this.refreshAt = this.now() + 300000;
    const generation = this.generation;
    void this.settings().catch(() => {
      if (this.generation === generation + 1) this.refreshAt = this.now() + 30000;
    });
  }

  async settings(action) {
    const generation = ++this.generation;
    const result = await this.request(action ? endpoint : endpoint + '?settings=1', action
      ? { method: 'POST', body: { action, username: this.username, revision: this.revision } } : {});
    if (generation !== this.generation) return;
    if (!action && result.username !== this.username) throw new Error('账号已变化，请重新登录。');
    if (result.revision !== this.revision) {
      this.rows = [];
      this.pending = null;
      this.failed = false;
      this.lastEnded = null;
      this.retryAt = 0;
    }
    this.revision = result.revision;
    this.enabledAt = result.enabledAt;
  }

  finishTrack(id) {
    if (this.enabledAt) this.lastEnded = id;
  }

  record(seconds, { track, source, quality, mode, end }) {
    if (this.username && this.now() >= this.refreshAt) this.refresh();
    if (!this.enabledAt || !track?.id || !track.title || !Number.isFinite(seconds) || seconds <= 0
      || seconds > 120 || !Number.isFinite(end)) return;
    end = Math.round(end);
    const last = this.rows.at(-1);
    const start = Math.max(this.enabledAt, end - Math.round(seconds * 1000), last?.end || 0);
    if (start >= end) return;
    const id = clean(track.id), title = clean(track.title);
    if (!id || !title) return;
    const restart = this.lastEnded === track.id;
    this.lastEnded = null;
    if (!restart && last && last.track === id && last.source === source && last.quality === quality && last.mode === mode
      && start <= last.end + 2 && end - last.start <= 60000) {
      last.end = end;
    } else {
      this.rows.push({ start, end, restart, track: id, title, artist: clean(track.artist), album: clean(track.album), source, mode, quality });
    }
    if (this.rows.length > 240) { this.rows.shift(); this.failed = true; }
    if (end - this.rows[0].start >= 45000 || this.rows.length >= 32) void this.flush();
  }

  async flush(force = false) {
    if (this.pending) return this.pending;
    if (!this.enabledAt || !this.rows.length || (!force && this.now() < this.retryAt)) return;
    // The self-hosted gateway caps the entire UTF-8 request at 12 KB.
    let bytes = 0;
    const encoder = new TextEncoder();
    const limit = this.rows.findIndex(row => (bytes += encoder.encode(JSON.stringify(row)).length + 1) > 11000);
    const rows = this.rows.splice(0, limit === -1 ? 32 : Math.min(32, limit));
    const revision = this.revision, username = this.username;
    const operation = this.request(endpoint, { method: 'POST', keepalive: force,
      body: { username, revision, action: 'record', rows } });
    this.pending = operation.catch(() => {});
    const pending = this.pending;
    try {
      await operation;
    } catch (error) {
      if (this.pending !== pending) return;
      this.failed = true;
      if (error.status === 409) this.reset(username);
      else if (![400, 401, 403].includes(error.status)) {
        this.rows = [...rows, ...this.rows].filter(row => row.start >= this.now() - 86400000).slice(-240);
        this.retryAt = this.now() + 30000;
      }
    } finally {
      if (this.pending === pending) this.pending = null;
    }
  }

  async read(period, signal, action) {
    if (!this.username) throw new Error('请重新登录后查看。');
    if (action && action !== 'clear') await this.flush(true);
    if (action) await this.settings(action);
    else await this.flush(true);
    if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
    const generation = ++this.generation;
    this.refreshAt = this.now() + 300000;
    const data = await this.request(endpoint + '?period=' + encodeURIComponent(period), { signal });
    if (generation !== this.generation || data.username !== this.username) throw new Error('账号已变化，请重新打开。');
    if (this.revision !== data.revision) {
      this.failed = false;
      this.lastEnded = null;
      this.rows = [];
      this.pending = null;
    }
    this.revision = data.revision;
    this.enabledAt = data.enabledAt;
    return { ...data, incomplete: this.failed || this.rows.length > 0 };
  }
}
