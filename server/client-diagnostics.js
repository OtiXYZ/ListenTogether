export const MAX_BATCH_BYTES = 32_768;
export const PLAYBACK_FEEDBACK_PATH = '/api/client-diagnostics/feedback';
export const PLAYBACK_FEEDBACK_INTERVAL = 120_000;
const MAX_EVENTS = 64;
const MINUTE = 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_CODE = /^[A-Za-z0-9_.-]{1,64}$/;
const TRACK_ID = /^(kugou|bodian|netease|qq|bilibili|apple):[A-Za-z0-9_-]{1,80}$/;
const HOSTNAME = /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;
const EVENT_TYPES = new Set([
  'session-start', 'sse-open', 'sse-error', 'sse-session-error', 'http-result', 'room-state',
  'media-pause', 'media-waiting', 'media-stalled', 'media-playing', 'media-canplay',
  'media-seeking', 'media-seeked', 'media-ended', 'media-error', 'playback-stall',
  'visibility', 'source-load', 'room-sync', 'source-recovery', 'drift-correction', 'clock-sample', 'alternate-source-load', 'user-action',
]);
const NUMBER_FIELDS = new Set([
  'currentTime', 'expectedPosition', 'drift', 'bufferedAhead', 'readyState', 'networkState',
  'playbackRate', 'revision', 'playbackVersion', 'startAt', 'duration', 'expectedDuration', 'rtt', 'clockOffset', 'serverWorkMs', 'status', 'mediaErrorCode',
]);
const BOOLEAN_FIELDS = new Set(['paused', 'playing', 'connected', 'hidden', 'shared', 'clockTrusted']);
const STRING_FIELDS = {
  trackId: TRACK_ID, code: SAFE_CODE, action: SAFE_CODE, sourceHost: HOSTNAME,
  resolveStage: /^(track-details|audio-format|audio-url)$/,
  platformLogin: /^(attached|missing|incomplete|rejected)$/,
  requestedQuality: /^(auto|standard|high|lossless|hires)$/,
  sourceKind: /^(preview|unknown)$/,
};

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const integer = value => Number.isSafeInteger(value) && value >= 0;
const response = (status, value, headers = {}) => Response.json(value, {
  status, headers: { 'Cache-Control': 'no-store', ...headers },
});

function sanitizeData(input) {
  if (!object(input)) return null;
  const data = {};
  for (const [key, value] of Object.entries(input)) {
    if (NUMBER_FIELDS.has(key)) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return null;
      data[key] = value;
    } else if (BOOLEAN_FIELDS.has(key)) {
      if (typeof value !== 'boolean') return null;
      data[key] = value;
    } else if (Object.hasOwn(STRING_FIELDS, key)) {
      if (typeof value !== 'string' || !STRING_FIELDS[key].test(value)) return null;
      data[key] = value;
    }
  }
  return data;
}

function sanitizeEvents(input) {
  if (!Array.isArray(input) || input.length > MAX_EVENTS) return null;
  const events = [];
  for (const event of input) {
    if (!object(event) || !integer(event.id) || !integer(event.time)
      || !EVENT_TYPES.has(event.type)) return null;
    const data = sanitizeData(event.data);
    if (!data) return null;
    events.push({ id: event.id, time: event.time, type: event.type, data });
  }
  return events;
}

function sanitize(payload) {
  if (!object(payload) || typeof payload.clientId !== 'string' || !UUID.test(payload.clientId)
    || typeof payload.batchId !== 'string' || !UUID.test(payload.batchId)
    || !object(payload.client) || !['web', 'android'].includes(payload.client.surface)) return null;
  const events = sanitizeEvents(payload.events);
  if (!events?.length) return null;
  return {
    clientId: payload.clientId.toLowerCase(), batchId: payload.batchId.toLowerCase(),
    client: { surface: payload.client.surface }, events,
  };
}

function limitedPayload(payload, normalize) {
  try {
    if (new TextEncoder().encode(JSON.stringify(payload)).byteLength <= MAX_BATCH_BYTES) return normalize(payload);
  } catch { /* A malformed payload never reaches the sink. */ }
  return null;
}

function sanitizeFeedback(payload) {
  if (!object(payload) || !object(payload.context) || !['web', 'android', 'ios'].includes(payload.context.surface)) return null;
  const context = sanitizeData(payload.context);
  const events = sanitizeEvents(payload.events);
  if (!context || !events) return null;
  context.surface = payload.context.surface;
  if (payload.failure === undefined) return { context, events };
  const failure = sanitizeData(payload.failure);
  if (!failure) return null;
  if (Object.hasOwn(payload.failure, 'time')) {
    if (!integer(payload.failure.time)) return null;
    failure.time = payload.failure.time;
  }
  return { context, events, failure };
}

/** Authentication and same-origin request parsing are performed by the API. */
export async function playbackFeedback(payload, { session, sink } = {}) {
  const normalized = limitedPayload(payload, sanitizeFeedback);
  if (!normalized) return response(400, { error: 'invalid_feedback' });
  if (!session?.username || typeof sink?.writeFeedback !== 'function') {
    return response(503, { error: 'feedback_unavailable' });
  }
  try {
    const retryAfter = await sink.writeFeedback(session.username, normalized);
    if (retryAfter > 0) {
      return response(429, { error: 'feedback_rate_limited', retryAfter }, { 'Retry-After': String(retryAfter) });
    }
    return response(200, { accepted: true, retryAfter: PLAYBACK_FEEDBACK_INTERVAL / 1000 });
  } catch {
    return response(503, { error: 'feedback_unavailable' });
  }
}

/** Authentication and same-origin request parsing are performed by the API. */
export function createClientDiagnostics({ now = Date.now } = {}) {
  const batches = new Map();
  const sessions = new Map();
  let globalWindow = { start: 0, count: 0 };

  return async function clientDiagnostics(payload, { session, sink } = {}) {
    const normalized = limitedPayload(payload, sanitize);
    if (!normalized) return response(400, { error: 'invalid_diagnostics' });
    if (!session?.sidHash || !session?.username || typeof sink?.write !== 'function') {
      return response(503, { error: 'diagnostics_unavailable' });
    }
    const time = now();
    for (const [key, entry] of batches) {
      if (entry.done && entry.expiresAt <= time) batches.delete(key);
    }
    for (const [key, entry] of sessions) {
      if (entry.start + MINUTE <= time || entry.expiresAt <= time) sessions.delete(key);
    }
    const key = `${session.sidHash}:${normalized.clientId}:${normalized.batchId}`;
    const previous = batches.get(key);
    if (previous) {
      const accepted = await previous.promise;
      return accepted === null ? response(503, { error: 'diagnostics_unavailable' })
        : response(200, { accepted, duplicate: true });
    }
    if (globalWindow.start + MINUTE <= time) globalWindow = { start: time, count: 0 };
    const own = sessions.get(session.sidHash);
    if ((own?.count || 0) >= 6 || globalWindow.count >= 600 || (!own && sessions.size >= 4096)) {
      return response(429, { error: 'diagnostics_rate_limited' }, { 'Retry-After': '60' });
    }
    if (batches.size >= 16_384) {
      // Keep in-flight entries so concurrent retries always share one write.
      for (const [oldKey, entry] of batches) {
        if (entry.done) { batches.delete(oldKey); break; }
      }
      if (batches.size >= 16_384) return response(429, { error: 'diagnostics_rate_limited' }, { 'Retry-After': '60' });
    }
    const rate = own || { start: time, count: 0, expiresAt: session.expiresAt };
    rate.count++;
    sessions.set(session.sidHash, rate);
    globalWindow.count++;
    const entry = { done: false, expiresAt: Math.min(time + 24 * 60 * MINUTE, session.expiresAt), promise: null };
    batches.set(key, entry);
    entry.promise = Promise.resolve().then(async () => {
      try {
        await sink.write({
          receivedAt: time, user: session.username, sessionTag: session.sidHash.slice(0, 16), ...normalized,
        });
        entry.done = true;
        return normalized.events.length;
      } catch {
        batches.delete(key);
        return null;
      }
    });
    const accepted = await entry.promise;
    return accepted === null ? response(503, { error: 'diagnostics_unavailable' }) : response(200, { accepted });
  };
}
