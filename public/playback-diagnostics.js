import { appPath } from './app-path.js';
import { hasAcceptedUsage } from './usage-consent.js';

export const DIAGNOSTICS_INTERVAL = 15 * 60_000;
const FEEDBACK_STORAGE_KEY = 'tongpin-recent-playback-failure-v1';
const FAILURE_CONTEXT_LIMIT = 24;
const MAX_EVENTS = 64;
const MAX_BYTES = 32_768;
const EVENT_TYPES = new Set(['session-start', 'sse-open', 'sse-error', 'sse-session-error', 'http-result', 'room-state', 'media-pause', 'media-waiting', 'media-stalled', 'media-playing', 'media-canplay', 'media-seeking', 'media-seeked', 'media-ended', 'media-error', 'playback-stall', 'visibility', 'source-load', 'room-sync', 'source-recovery', 'drift-correction', 'clock-sample', 'alternate-source-load', 'user-action']);
const NUMBERS = new Set(['currentTime', 'expectedPosition', 'drift', 'bufferedAhead', 'readyState', 'networkState', 'playbackRate', 'revision', 'playbackVersion', 'startAt', 'duration', 'expectedDuration', 'rtt', 'clockOffset', 'serverWorkMs', 'status', 'mediaErrorCode']);
const BOOLEANS = new Set(['paused', 'playing', 'connected', 'hidden', 'shared', 'clockTrusted']);
const STRINGS = {
  trackId: /^(kugou|bodian|netease|qq|bilibili|apple):[A-Za-z0-9_-]{1,80}$/,
  code: /^[A-Za-z0-9_.-]{1,64}$/, action: /^[A-Za-z0-9_.-]{1,64}$/,
  sourceHost: /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/,
  resolveStage: /^(track-details|audio-format|audio-url)$/,
  platformLogin: /^(attached|missing|incomplete|rejected)$/,
  requestedQuality: /^(auto|standard|high|lossless|hires)$/,
  sourceKind: /^(preview|unknown)$/,
};
const important = event => /error|stall|pause/.test(event.type) || event.type === 'user-action' || (event.type === 'http-result' && (event.data.status === 0 || event.data.status >= 400));
const integer = value => Number.isSafeInteger(value) && value >= 0;

function sanitizeData(values) {
  const data = {};
  for (const [key, value] of Object.entries(values ?? {})) {
    if (NUMBERS.has(key) && typeof value === 'number' && Number.isFinite(value)) data[key] = value;
    else if (BOOLEANS.has(key) && typeof value === 'boolean') data[key] = value;
    else if (Object.hasOwn(STRINGS, key) && typeof value === 'string' && STRINGS[key].test(value)) data[key] = value;
  }
  return data;
}

function uuid() {
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Consent-gated playback telemetry. Upload failures never enter the room request path. */
export class PlaybackDiagnostics {
  constructor({
    fetchImpl = globalThis.fetch, storage, sessionStorage, clock = Date.now,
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
    try { this._feedbackStorage = sessionStorage === undefined ? globalThis.sessionStorage : sessionStorage; }
    catch { /* Session storage is optional. */ }
    this._queue = [];
    this._recentEvents = [];
    this._active = false;
    this._generation = 0;
    this._resume = () => {
      this.record('visibility', { hidden: Boolean(this._visibilityTarget?.hidden) });
      void this.flush();
    };
  }

  start() {
    this.stop();
    if (!this._enabled) return;
    if (!this._consent()) { this.clearFeedback(); return; }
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
    this._feedbackController?.abort();
    this._feedbackController = null;
    this._feedbackInFlight = null;
    this._feedbackOwner = null;
    this._failureSnapshot = null;
    this._recentEvents = [];
    this._eventTarget?.removeEventListener('pageshow', this._resume);
    this._visibilityTarget?.removeEventListener('visibilitychange', this._resume);
  }

  record(type, values = {}) {
    if (!this._active) return;
    if (!this._consent()) { this.clearFeedback(); this.stop(); return; }
    if (!EVENT_TYPES.has(type)) return;
    const data = sanitizeData(values);
    const event = { id: this._nextId++, time: Math.max(0, Math.floor(this._clock())), type, data };
    this._queue.push(event);
    if (this._queue.length > 256) {
      const disposable = this._queue.findIndex(event => !important(event));
      this._queue.splice(disposable < 0 ? 0 : disposable, 1);
    }
    this._recentEvents.push(event);
    if (this._recentEvents.length > MAX_EVENTS) this._recentEvents.shift();
    if (type === 'media-error' || type === 'playback-stall') this.captureFeedbackFailure({ action: type, ...data });
  }

  setFeedbackOwner(owner) {
    if (!this._active || !this._consent() || typeof owner !== 'string' || !owner || this._feedbackOwner === owner) return;
    if (this._feedbackOwner) this.clearFeedback();
    this._feedbackOwner = owner;
    try {
      const saved = JSON.parse(this._feedbackStorage?.getItem(FEEDBACK_STORAGE_KEY) ?? 'null');
      if (!saved) return;
      if (saved.owner !== owner || !this._isRecent(saved.failure?.time)) {
        this._feedbackStorage.removeItem(FEEDBACK_STORAGE_KEY);
        return;
      }
      const failure = { ...sanitizeData(saved.failure), time: saved.failure.time };
      if (!failure.trackId) return;
      const events = Array.isArray(saved.events) ? saved.events.slice(-FAILURE_CONTEXT_LIMIT)
        .filter(event => integer(event?.id) && this._isRecent(event.time) && EVENT_TYPES.has(event.type))
        .map(({ id, time, type, data }) => ({ id, time, type, data: sanitizeData(data) })) : [];
      this._failureSnapshot = { failure, events };
    } catch { /* A blocked or malformed storage entry cannot stop playback. */ }
  }

  clearFeedback() {
    this._feedbackController?.abort();
    this._feedbackController = null;
    this._feedbackInFlight = null;
    this._feedbackOwner = null;
    this._failureSnapshot = null;
    this._recentEvents = [];
    try { this._feedbackStorage?.removeItem(FEEDBACK_STORAGE_KEY); }
    catch { /* The in-memory snapshot has already been cleared. */ }
  }

  _isRecent(time) {
    const age = this._clock() - time;
    return integer(time) && age >= 0 && age <= DIAGNOSTICS_INTERVAL;
  }

  captureFeedbackFailure(values) {
    if (!this._active) return;
    if (!this._consent()) { this.clearFeedback(); this.stop(); return; }
    const data = sanitizeData(values);
    if (!data.trackId) return;
    const failure = { ...data, time: Math.max(0, Math.floor(this._clock())) };
    const events = this._recentEvents.filter(event => this._isRecent(event.time) && (!event.data.trackId || event.data.trackId === data.trackId))
      .slice(-FAILURE_CONTEXT_LIMIT);
    this._failureSnapshot = { failure, events };
    if (!this._feedbackOwner) return;
    try {
      this._feedbackStorage?.setItem(FEEDBACK_STORAGE_KEY, JSON.stringify({ owner: this._feedbackOwner, ...this._failureSnapshot }));
    } catch { /* The current page can still send the in-memory snapshot. */ }
  }

  submitFeedback(context = {}) {
    const hasConsent = this._consent();
    if (!hasConsent) this.clearFeedback();
    if (!this._active || !hasConsent) return Promise.reject(new Error('Playback feedback is unavailable.'));
    if (this._feedbackInFlight) return this._feedbackInFlight;
    if (this._failureSnapshot && !this._isRecent(this._failureSnapshot.failure.time)) {
      this._failureSnapshot = null;
      try { this._feedbackStorage?.removeItem(FEEDBACK_STORAGE_KEY); }
      catch { /* Expired snapshots are omitted from the request. */ }
    }
    const failure = this._failureSnapshot?.failure;
    const leadUp = this._failureSnapshot?.events.filter(event => this._isRecent(event.time)) || [];
    const recent = this._recentEvents.filter(event => this._isRecent(event.time) && !leadUp.includes(event))
      .slice(-(MAX_EVENTS - leadUp.length));
    const ordered = [...leadUp, ...recent].sort((left, right) => left.time - right.time);
    const payload = { context: { ...sanitizeData(context), surface: this._surface }, events: [], failure };
    const encoder = new TextEncoder();
    while (true) {
      payload.events = ordered.map((event, id) => ({ ...event, id }));
      if (encoder.encode(JSON.stringify(payload)).byteLength <= MAX_BYTES) break;
      // Keep the evidence immediately preceding the failure whenever space permits.
      ordered.splice(recent.length ? ordered.indexOf(recent.shift()) : 0, 1);
    }

    const controller = new AbortController();
    this._feedbackController = controller;
    const cancellation = new Promise((_, reject) => {
      controller.signal.addEventListener('abort', () => reject(new Error('Playback feedback was canceled or timed out.')), { once: true });
    });
    const timeout = setTimeout(() => controller.abort(), this._timeout);
    timeout?.unref?.();
    const request = Promise.resolve().then(async () => {
      if (controller.signal.aborted || !this._consent()) throw new Error('Playback feedback is unavailable.');
      const fetchImpl = this._fetch;
      const response = await fetchImpl(appPath('/api/client-diagnostics/feedback'), {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload), signal: controller.signal,
      });
      const result = await response.json();
      if (response.status !== 429 && (!response.ok || result?.accepted !== true)) throw new Error('Playback feedback could not be saved.');
      const retryAfter = Number(result?.retryAfter ?? response.headers?.get('Retry-After'));
      return { accepted: response.status !== 429, ...(integer(retryAfter) && retryAfter > 0 ? { retryAfter } : {}) };
    });
    const operation = Promise.race([request, cancellation]).finally(() => {
      clearTimeout(timeout);
      if (this._feedbackController === controller) {
        this._feedbackController = null;
        this._feedbackInFlight = null;
      }
    });
    this._feedbackInFlight = operation;
    return operation;
  }

  _makeBatch() {
    // Reserve half the batch for ordinary context spread across the full interval.
    const priority = this._queue.filter(important).slice(-32);
    const context = this._queue.filter(event => !priority.includes(event));
    const slots = Math.min(MAX_EVENTS - priority.length, context.length);
    const events = [...priority];
    for (let index = 0; index < slots; index++) {
      events.push(context[Math.floor(index * context.length / slots)]);
    }
    events.sort((left, right) => left.id - right.id);
    this._queue = [];
    const payload = { clientId: this._clientId, batchId: this._uuid(), client: { surface: this._surface }, events };
    while (new TextEncoder().encode(JSON.stringify(payload)).byteLength > MAX_BYTES) events.shift();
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
    if (!this._consent()) { this.clearFeedback(); this.stop(); return Promise.resolve(false); }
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
