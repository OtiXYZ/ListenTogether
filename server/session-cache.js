export const SESSION_CACHE_TTL = 48 * 60 * 60 * 1000;

/** Process-local auth metadata. Successful or in-flight database writes invalidate it. */
export class SessionCache {
  constructor({ now = Date.now, revision = () => 0, ttl = SESSION_CACHE_TTL, maxEntries = 4096, maxPending = 512 } = {}) {
    this.now = now;
    this.revision = revision;
    this.ttl = ttl;
    this.maxEntries = maxEntries;
    this.maxPending = maxPending;
    this.entries = new Map();
    this.pending = new Map();
    this.generation = 0;
    this.seenRevision = revision();
  }

  invalidate() {
    this.generation++;
    this.entries.clear();
    this.pending.clear();
    this.seenRevision = this.revision();
  }

  sync() {
    if (this.revision() !== this.seenRevision) this.invalidate();
  }

  get(key, load, { expiresAt = () => Infinity } = {}) {
    this.sync();
    const cached = this.entries.get(key);
    if (cached && cached.until > this.now()) {
      this.entries.delete(key);
      this.entries.set(key, cached);
      return Promise.resolve(cached.value);
    }
    this.entries.delete(key);
    if (this.pending.has(key)) return this.pending.get(key);
    if (this.pending.size >= this.maxPending) {
      return Promise.reject(Object.assign(new Error('Authentication cache is busy'), { code: 'AUTH_CACHE_BUSY' }));
    }
    const generation = this.generation;
    const operation = Promise.resolve().then(load).then(value => {
      this.sync();
      if (generation !== this.generation) return this.get(key, load, { expiresAt });
      const until = Math.min(this.now() + this.ttl, expiresAt(value));
      // Unknown tokens are not retained. Durable session expiry always wins.
      if (value !== null && value !== undefined && until > this.now()) {
        this.entries.set(key, { value, until });
        while (this.entries.size > this.maxEntries) this.entries.delete(this.entries.keys().next().value);
      }
      return value;
    });
    this.pending.set(key, operation);
    const clear = () => { if (this.pending.get(key) === operation) this.pending.delete(key); };
    operation.then(clear, clear);
    return operation;
  }
}
