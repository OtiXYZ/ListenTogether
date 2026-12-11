const CACHE_PREFIX = 'tongpin-account-listening-v2:';
const QUEUE_PREFIX = 'tongpin-listening-interval-v2:';
const RETENTION = 30 * 86_400_000;
let sequence = 0;
function batchId() {
  try {
    if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
    if (globalThis.crypto?.getRandomValues) return [...globalThis.crypto.getRandomValues(new Uint8Array(16))]
      .map(value => value.toString(16).padStart(2, '0')).join('');
  } catch { /* A queue identifier is not an authentication credential. */ }
  return `${Date.now().toString(36)}-${++sequence}-${Math.random().toString(36).slice(2)}`;
}
const validSeconds = value => Number.isFinite(value) && value >= 0 ? value : 0;
const duration = intervals => intervals.reduce((sum, [start, end]) => sum + end - start, 0) / 1000;
const merge = intervals => {
  const result = [];
  for (const [start, end] of intervals.sort((a, b) => a[0] - b[0])) {
    const last = result.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else result.push([start, end]);
  }
  return result;
};

/** Durable, immutable short batches can be acknowledged safely by multiple tabs. */
export class AccountListeningTime {
  constructor({ request, storage, now = Date.now, clock = Date.now, onChange, requestTimeout = 10_000 } = {}) {
    this.request = request;
    this.storage = storage;
    this.now = now;
    this.clock = clock;
    this.onChange = onChange;
    this.requestTimeout = requestTimeout;
    this.username = null;
    this.buffer = [];
    this.memory = new Map();
    this.nextSyncAt = 0;
    this.queuedSeconds = 0;
    this.generation = 0;
  }

  _cacheKey(username = this.username) { return CACHE_PREFIX + encodeURIComponent(username); }
  _queuePrefix(username = this.username) { return QUEUE_PREFIX + encodeURIComponent(username) + ':'; }
  _read(key) {
    try { return JSON.parse(this.storage?.getItem(key) || 'null'); } catch { return null; }
  }
  _saveCache() {
    try { this.storage?.setItem(this._cacheKey(), JSON.stringify(this.cache)); } catch { /* Optional local cache. */ }
  }

  setUser(username, legacySeconds = 0) {
    if (username === this.username) return;
    this.persist();
    ++this.generation;
    this.username = username;
    this.buffer = [];
    this.pending = null;
    this.nextSyncAt = 0;
    const cached = username ? this._read(this._cacheKey()) : null;
    this.cache = cached && Number.isFinite(cached.legacySeconds)
      ? { legacySeconds: validSeconds(cached.legacySeconds), serverSeconds: Number.isFinite(cached.serverSeconds) ? validSeconds(cached.serverSeconds) : null, imported: cached.imported === true }
      : { legacySeconds: validSeconds(legacySeconds), serverSeconds: null, imported: false };
    if (username) this._saveCache();
    this._refreshQueuedSeconds();
  }

  _batches() {
    const prefix = this._queuePrefix();
    const rows = new Map(this.memory);
    try {
      for (let index = 0; index < (this.storage?.length || 0); index++) {
        const key = this.storage.key(index);
        if (key?.startsWith(prefix)) rows.set(key, this._read(key));
      }
    } catch { /* In-memory batches remain available. */ }
    return [...rows].filter(([key, rows]) => key.startsWith(prefix) && Array.isArray(rows)
      && rows.every(row => Array.isArray(row) && row.length === 2 && row.every(Number.isSafeInteger) && row[1] > row[0]));
  }

  get totalSeconds() {
    if (!this.username) return 0;
    return (this.cache.serverSeconds ?? this.cache.legacySeconds) + this.queuedSeconds + duration(this.buffer);
  }

  _refreshQueuedSeconds() { this.queuedSeconds = this.username ? duration(merge(this._batches().flatMap(([, rows]) => rows))) : 0; }

  record(seconds) {
    if (!this.username || !Number.isFinite(seconds) || seconds <= 0 || seconds > 86_400) return;
    const end = Math.round(this.now());
    this.buffer = merge([...this.buffer, [end - Math.round(seconds * 1000), end]]);
    if (duration(this.buffer) >= 5) this.persist();
  }

  persist() {
    if (!this.username || !this.buffer.length) return;
    const rows = this.buffer;
    this.buffer = [];
    let batch = [], milliseconds = 0;
    const save = () => {
      if (!batch.length) return;
      const key = this._queuePrefix() + batchId();
      try {
        if (!this.storage) throw new Error('Storage unavailable');
        this.storage.setItem(key, JSON.stringify(batch));
      } catch { this.memory.set(key, batch); }
      batch = []; milliseconds = 0;
    };
    for (const [start, end] of rows) {
      for (let from = start; from < end;) {
        if (batch.length >= 64 || milliseconds >= 300_000) save();
        const to = Math.min(end, from + 300_000 - milliseconds);
        batch.push([from, to]); milliseconds += to - from; from = to;
      }
    }
    save();
    this._refreshQueuedSeconds();
  }

  tick() {
    if (this.username && this.clock() >= this.nextSyncAt) void this.sync();
  }

  async sync({ force = false, keepalive = false } = {}) {
    if (!this.username || this.pending || (!force && this.clock() < this.nextSyncAt)) return;
    this.persist();
    const username = this.username, generation = this.generation;
    const selected = [];
    let count = 0, seconds = 0;
    for (const [key, rows] of this._batches()) {
      const age = this.now() - rows.at(-1)[1];
      if (age > RETENTION) {
        this.memory.delete(key);
        try { this.storage?.removeItem(key); } catch { /* Optional queue cleanup. */ }
        continue;
      }
      const next = duration(rows);
      if (count + rows.length > 64 || seconds + next > 300) break;
      selected.push([key, rows]); count += rows.length; seconds += next;
    }
    const write = selected.length > 0 || !this.cache.imported;
    if (keepalive && !write) return;
    const options = write ? { method: 'POST', keepalive, body: {
      username, legacySeconds: this.cache.legacySeconds, intervals: merge(selected.flatMap(([, rows]) => rows)),
    } } : undefined;
    const controller = new AbortController();
    let timeout;
    const deadline = new Promise((_, reject) => {
      timeout = setTimeout(() => { controller.abort(); reject(new Error('Listening synchronization timed out')); }, this.requestTimeout);
    });
    const operation = Promise.race([
      Promise.resolve().then(() => this.request('/api/listening-stats', { ...options, signal: controller.signal })), deadline,
    ]);
    this.pending = operation;
    this.nextSyncAt = this.clock() + 15_000;
    try {
      const result = await operation;
      if (this.generation !== generation || this.username !== username) return;
      if (result?.username !== username || !Number.isFinite(result.totalSeconds) || result.totalSeconds < 0) return;
      for (const [key] of selected) {
        this.memory.delete(key);
        try { this.storage?.removeItem(key); } catch { /* Replayed immutable intervals remain idempotent. */ }
      }
      this.cache = { ...this.cache, serverSeconds: result.totalSeconds, imported: true };
      this._saveCache();
      this._refreshQueuedSeconds();
      if (this._batches().length) this.nextSyncAt = this.clock() + 500;
      this.onChange?.();
    } catch {
      // Statistics never pause or disconnect a usable player. The same batch is retryable.
      if (generation === this.generation) this.nextSyncAt = this.clock() + 30_000;
    } finally {
      clearTimeout(timeout);
      if (this.pending === operation) this.pending = null;
    }
  }

  rename(username) {
    const previous = this.username;
    if (!previous || previous === username) return;
    this.persist();
    const oldPrefix = this._queuePrefix();
    const batches = this._batches();
    const cache = this.cache;
    this.setUser(username);
    this.cache = cache;
    this._saveCache();
    for (const [key, rows] of batches) {
      const next = this._queuePrefix() + key.slice(oldPrefix.length);
      try {
        if (!this.storage) throw new Error('Storage unavailable');
        this.storage.setItem(next, JSON.stringify(rows)); this.storage.removeItem(key);
      }
      catch { this.memory.set(next, rows); }
      this.memory.delete(key);
    }
    try { this.storage?.removeItem(this._cacheKey(previous)); } catch { /* Optional cache cleanup. */ }
    this._refreshQueuedSeconds();
  }
}
