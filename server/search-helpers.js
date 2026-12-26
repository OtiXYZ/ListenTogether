import { ProviderError } from './music-providers.js';

export const SEARCH_TIMEOUT_MS = 8000;
const MAX_RESPONSE_BYTES = 1024 * 1024;
export const aborted = () => new ProviderError('REQUEST_ABORTED', '搜索已取消。', 499);
export const unavailable = () => new ProviderError('SEARCH_PROVIDER_UNAVAILABLE', '音乐平台搜索暂时不可用。', 502);
export const safeTotal = (value, minimum = 0) => Number.isSafeInteger(value) && value >= minimum ? value : null;

export async function requestJson(url, { fetchImpl, signal, method = 'GET', headers, body, timeoutMs = SEARCH_TIMEOUT_MS }) {
  if (signal?.aborted) throw aborted();
  const controller = new AbortController();
  let reader;
  let timer;
  let rejectDeadline;
  const deadline = new Promise((_, reject) => { rejectDeadline = reject; });
  const stop = error => {
    controller.abort();
    void reader?.cancel().catch(() => {});
    rejectDeadline(error);
  };
  const abort = () => stop(aborted());
  signal?.addEventListener('abort', abort, { once: true });
  timer = setTimeout(() => stop(new ProviderError('SEARCH_TIMEOUT', '音乐平台搜索响应超时。', 502)), timeoutMs);
  const operation = (async () => {
    const response = await fetchImpl(url, {
      method, body, headers: { Accept: 'application/json', ...headers },
      redirect: 'manual', signal: controller.signal,
    });
    if (controller.signal.aborted) { void response.body?.cancel().catch(() => {}); throw unavailable(); }
    if (!response.ok || response.redirected || Number(response.headers.get('content-length')) > MAX_RESPONSE_BYTES) {
      void response.body?.cancel().catch(() => {});
      throw unavailable();
    }
    if (!response.body?.getReader) throw unavailable();
    reader = response.body.getReader();
    const parts = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (controller.signal.aborted) throw unavailable();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_RESPONSE_BYTES) { void reader.cancel().catch(() => {}); throw unavailable(); }
        parts.push(value);
      }
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const part of parts) { bytes.set(part, offset); offset += part.byteLength; }
      const parsed = JSON.parse(new TextDecoder().decode(bytes));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw unavailable();
      return parsed;
    } finally { reader.releaseLock(); }
  })();
  try { return await Promise.race([operation, deadline]); }
  catch { if (signal?.aborted) throw aborted(); throw unavailable(); }
  finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    controller.abort();
  }
}

export function tracksFrom(rows, normalize, limit) {
  const byId = new Map();
  for (const row of rows.slice(0, 100)) {
    const track = normalize(row);
    // Without a real title and duration, a result cannot safely join the room's
    // shared timeline. Never turn a suggestion or malformed row into a song.
    if (!track || !(track.duration > 0 && track.duration <= 86400) || track.title === '未命名歌曲') continue;
    const previous = byId.get(track.id);
    if (previous && track.platform === 'qq' && track.vip === true) previous.vip = true;
    else if (!previous && byId.size < limit) byId.set(track.id, track);
  }
  return [...byId.values()];
}
