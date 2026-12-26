/** Bounded, private metadata cache. It never fetches or stores audio bytes. */
const copy = value => structuredClone(value);
const failure = (code, message, status) => Object.assign(new Error(message), { name: 'ProviderError', code, publicMessage: message, status });
const aborted = () => failure('REQUEST_ABORTED', '请求已取消。', 499);
const revoked = () => failure('RESOLVE_AUTH_CHANGED', '音乐账号已更改，请重新加载音源。', 409);

export class ResolverCache {
  constructor({ now = () => Date.now(), maxEntries = 128, concurrency = 2, maxQueued = 16, timeoutMs = 30_000, maxTtlMs = 120_000, safetyMs = 30_000, backoffMs = 2_000 } = {}) {
    this.now = now; this.maxEntries = maxEntries; this.concurrency = concurrency;
    this.maxQueued = maxQueued; this.timeoutMs = timeoutMs; this.maxTtlMs = maxTtlMs;
    this.safetyMs = safetyMs; this.backoffMs = backoffMs;
    this.entries = new Map(); this.inflight = new Map(); this.queue = []; this.active = 0;
  }

  _put(key, entry) {
    this.entries.delete(key); this.entries.set(key, entry);
    while (this.entries.size > this.maxEntries) this.entries.delete(this.entries.keys().next().value);
  }

  _wait(promise, signal) {
    if (signal?.aborted) return Promise.reject(aborted());
    if (!signal) return promise.then(copy);
    return new Promise((resolve, reject) => {
      const stop = () => reject(aborted());
      signal.addEventListener('abort', stop, { once: true });
      promise.then(value => resolve(copy(value)), reject).finally(() => signal.removeEventListener('abort', stop));
    });
  }

  resolve({ sidHash, platform, trackId, duration, quality, authFingerprint, signal, refresh = false }, load) {
    if (signal?.aborted) return Promise.reject(aborted());
    // Public source checks and their failures are specific to this timeline.
    const key = JSON.stringify([sidHash, platform, trackId, duration, quality, authFingerprint]);
    const cached = this.entries.get(key);
    const now = this.now();
    if (cached?.until > now && (!refresh || cached.error || cached.refreshedAt + this.backoffMs > now)) {
      this.entries.delete(key); this.entries.set(key, cached);
      return cached.error ? Promise.reject(cached.error) : Promise.resolve(copy(cached.value));
    }
    const existing = this.inflight.get(key);
    if (existing) return this._wait(existing.promise, signal);
    if (this.active >= this.concurrency && this.queue.length >= this.maxQueued) return Promise.reject(failure('RESOLVER_BUSY', '音源请求较多，请稍后重试。', 503));
    // A refresh may replace an expired address without flushing other tracks or
    // weakening the provider's error backoff. Concurrent refreshes share a load.
    if (refresh && !cached?.error) this.entries.delete(key);
    const item = { key, sidHash, platform, load, refresh, controller: new AbortController(), failures: cached?.failures || 0 };
    item.promise = new Promise((resolve, reject) => { item.resolve = resolve; item.reject = reject; });
    item.timer = setTimeout(() => {
      if (item.done) return;
      item.expired = true;
      item.controller.abort();
      this._finish(item, null, failure('RESOLVER_TIMEOUT', '音乐平台响应超时，请稍后重试。', 504));
      this.queue = this.queue.filter(queued => queued !== item);
    }, this.timeoutMs);
    this.inflight.set(key, item); this.queue.push(item); this._pump();
    return this._wait(item.promise, signal);
  }

  _finish(item, value, error) {
    if (item.done) return;
    item.done = true; clearTimeout(item.timer);
    if (this.inflight.get(item.key) === item) this.inflight.delete(item.key);
    if (item.revoked) { item.reject(revoked()); return; }
    if (error) {
      const safeError = error?.name === 'ProviderError' ? error : failure('PROVIDER_UNREACHABLE', '音乐平台暂时无法连接，请稍后再试。', 502);
      if ([422, 429, 502, 503, 504].includes(safeError.status)) {
        const failures = Math.min(5, item.failures + 1);
        this._put(item.key, { sidHash: item.sidHash, platform: item.platform, error: safeError, failures, until: this.now() + Math.min(30_000, this.backoffMs * 2 ** (failures - 1)) });
      }
      item.reject(safeError); return;
    }
    // Never lengthen a signed URL's lifetime or cache an unknown expiry.
    const until = Math.min(this.now() + (value?.kind === 'full' ? this.maxTtlMs : 10_000), Number(value?.expiresAt) - this.safetyMs);
    if (Number.isFinite(until) && until > this.now()) {
      this._put(item.key, { sidHash: item.sidHash, platform: item.platform, value: copy(value), until,
        refreshedAt: item.refresh ? this.now() : -Infinity });
    }
    item.resolve(value);
  }

  _pump() {
    while (this.active < this.concurrency && this.queue.length) {
      const item = this.queue.shift();
      if (item.done) continue;
      this.active++;
      // Keep the slot until the underlying operation ends, even if a broken
      // fetch ignores abort. Deadlines cannot create unbounded background work.
      Promise.resolve().then(() => item.load({ signal: item.controller.signal })).then(
        value => this._finish(item, value), error => this._finish(item, null, error),
      ).finally(() => { this.active--; this._pump(); });
    }
  }

  invalidate(sidHash, platform) {
    for (const [key, entry] of this.entries) if (entry.sidHash === sidHash && (!platform || entry.platform === platform)) this.entries.delete(key);
    for (const item of this.inflight.values()) {
      if (item.sidHash !== sidHash || (platform && item.platform !== platform)) continue;
      item.revoked = true; item.controller.abort(); this._finish(item, null, revoked());
    }
    this.queue = this.queue.filter(item => !item.done);
  }
}
