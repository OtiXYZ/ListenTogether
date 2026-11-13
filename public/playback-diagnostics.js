import { appPath } from './app-path.js';
import { hasAcceptedUsage } from './usage-consent.js';

export const DIAGNOSTICS_INTERVAL = 15 * 60_000;
const EVENT_TYPES = new Set(['session-start', 'sse-open', 'sse-error', 'sse-session-error', 'http-result', 'room-state', 'media-pause', 'media-waiting', 'media-stalled', 'media-playing', 'media-canplay', 'media-seeking', 'media-seeked', 'media-ended', 'media-error', 'playback-stall', 'visibility', 'source-load', 'drift-correction', 'user-action']);
const NUMBERS = new Set(['currentTime', 'expectedPosition', 'drift', 'bufferedAhead', 'readyState', 'networkState', 'playbackRate', 'revision', 'playbackVersion', 'startAt', 'duration', 'rtt', 'status', 'mediaErrorCode']);
const BOOLEANS = new Set(['paused', 'playing', 'connected', 'hidden', 'shared']);
const STRINGS = {
  trackId: /^(netease|qq|bilibili):[A-Za-z0-9_-]{1,80}$/,
  code: /^[A-Za-z0-9_.-]{1,64}$/, action: /^[A-Za-z0-9_.-]{1,64}$/,
  sourceHost: /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/,
};
const important = event => /error|stall|pause/.test(event.type) || event.type === 'user-action' || (event.type === 'http-result' && (event.data.status === 0 || event.data.status >= 400));
function uuid() {
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Memory-only, consent-gated telemetry. Upload failures never enter the room request path. */
export class PlaybackDiagnostics {
  constructor({
    fetchImpl = globalThis.fetch, storage, clock = Date.now,
    monotonicClock = () => globalThis.performance.now(), randomUUID = uuid,
    enabled = typeof window !== 'undefined' && typeof document !== 'undefined',
    eventTarget = typeof window !== 'undefined' ? window : null,
    visibilityTarget = typeof document !== 'undefined' ? document : null,
    surface = visibilityTarget?.documentElement?.hasAttribute?.('data-tongpin-android') ? 'android' : 'web',
    consent = () => hasAcceptedUsage(storage), requestTimeout = 10_000,
  } = {}) {
    this._fetch = fetchImpl;
    this._clock = clock;
    this._monotonic = monotonicClock;
    this._uuid = randomUUID;
    this._enabled = enabled;
    this._consent = consent;
    this._surface = surface;
    this._timeout = requestTimeout;
    this._eventTarget = eventTarget;
    this._visibilityTarget = visibilityTarget;
    this._queue = [];
    this._active = false;
    this._generation = 0;
    this._resume = () => {
      this.record('visibility', { hidden: Boolean(this._visibilityTarget?.hidden) });
      void this.flush();
    };
  }

  start() {
    this.stop();
    if (!this._enabled || !this._consent()) return;
    this._active = true;
    this._clientId = this._uuid();
    this._nextId = 0;
    this._due = this._monotonic() + DIAGNOSTICS_INTERVAL;
    this.record('session-start', {});
    this._schedule();
    this._eventTarget?.addEventListener('pageshow', this._resume);
    this._visibilityTarget?.addEventListener('visibilitychange', this._resume);
  }

  stop() {
    this._active = false;
    ++this._generation;
    clearTimeout(this._timer);
    clearTimeout(this._requestTimer);
    this._timer = null;
    this._controller?.abort();
    this._cancelUpload?.();
    this._cancelUpload = null;
    this._controller = null;
    this._inflight = null;
    this._batch = null;
    this._queue = [];
    this._eventTarget?.removeEventListener('pageshow', this._resume);
    this._visibilityTarget?.removeEventListener('visibilitychange', this._resume);
  }

  record(type, values = {}) {
    if (!this._active) return;
    if (!this._consent()) { this.stop(); return; }
    if (!EVENT_TYPES.has(type)) return;
    const data = {};
    for (const [key, value] of Object.entries(values)) {
      if (NUMBERS.has(key) && typeof value === 'number' && Number.isFinite(value)) data[key] = value;
      else if (BOOLEANS.has(key) && typeof value === 'boolean') data[key] = value;
      else if (Object.hasOwn(STRINGS, key) && typeof value === 'string' && STRINGS[key].test(value)) data[key] = value;
    }
    this._queue.push({ id: this._nextId++, time: Math.max(0, Math.floor(this._clock())), type, data });
    if (this._queue.length > 256) {
      const disposable = this._queue.findIndex(event => !important(event));
      this._queue.splice(disposable < 0 ? 0 : disposable, 1);
    }
  }

  _makeBatch() {
    // Reserve half the batch for ordinary context spread across the full interval.
    const priority = this._queue.filter(important).slice(-32);
    const context = this._queue.filter(event => !priority.includes(event));
    const slots = Math.min(64 - priority.length, context.length);
    const events = [...priority];
    for (let index = 0; index < slots; index++) {
      events.push(context[Math.floor(index * context.length / slots)]);
    }
    events.sort((left, right) => left.id - right.id);
    this._queue = [];
    const payload = { clientId: this._clientId, batchId: this._uuid(), client: { surface: this._surface }, events };
    while (new TextEncoder().encode(JSON.stringify(payload)).byteLength > 32_768) events.shift();
    return payload;
  }

  _schedule() {
    clearTimeout(this._timer);
    this._timer = null;
    if (!this._active || this._inflight) return;
    const generation = this._generation;
    this._timer = setTimeout(() => {
      if (generation !== this._generation) return;
      this._timer = null;
      void this.flush();
    }, Math.max(0, this._due - this._monotonic()));
    this._timer?.unref?.();
  }

  flush() {
    if (!this._active) return Promise.resolve(false);
    if (!this._consent()) { this.stop(); return Promise.resolve(false); }
    if (this._inflight) return this._inflight;
    if (this._monotonic() < this._due) {
      this._schedule();
      return Promise.resolve(false);
    }
    clearTimeout(this._timer);
    this._timer = null;
    this._due = this._monotonic() + DIAGNOSTICS_INTERVAL;
    if (!this._batch && !this._queue.length) {
      this._schedule();
      return Promise.resolve(false);
    }
    this._batch ||= this._makeBatch();
    const batch = this._batch;
    const generation = this._generation;
    const controller = new AbortController();
    this._controller = controller;
    // The race releases single-flight even if an injected transport ignores abort.
    let timeout;
    let cancel;
    const deadline = new Promise(resolve => {
      cancel = () => resolve(false);
      this._cancelUpload = cancel;
      timeout = setTimeout(() => { controller.abort(); resolve(false); }, this._timeout);
      this._requestTimer = timeout;
      timeout?.unref?.();
    });
    const request = Promise.resolve().then(() => {
      if (!this._active || generation !== this._generation || !this._consent()) return false;
      const fetchImpl = this._fetch;
      return fetchImpl(appPath('/api/diagnostics'), {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(batch), signal: controller.signal,
      }).then(response => response.ok);
    }).catch(() => false);
    const operation = Promise.race([request, deadline]).then(ok => {
      if (generation === this._generation && ok && this._batch === batch) this._batch = null;
      return ok;
    }).finally(() => {
      clearTimeout(timeout);
      if (this._cancelUpload === cancel) this._cancelUpload = null;
      if (generation === this._generation) {
        this._inflight = null;
        this._controller = null;
        this._schedule();
      }
    });
    this._inflight = operation;
    return operation;
  }
}
