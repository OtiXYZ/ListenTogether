// AudD Standard Recognition. The client cannot select a URL or request extra metadata.
const RATE = 16000;
export const CLIP_BYTES = 44 + 8 * RATE * 2;
const endpoint = 'https://api.audd.io/';

async function readBounded(message, limit) {
  const reader = message.body?.getReader();
  if (!reader) return null;
  const bytes = new Uint8Array(limit);
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return bytes.subarray(0, size);
      if (size + value.length > limit) {
        await reader.cancel();
        return null;
      }
      bytes.set(value, size);
      size += value.length;
    }
  } finally {
    reader.releaseLock();
  }
}

// Only canonical 4 s or 8 s mono PCM. No ancillary chunks, filenames or embedded tags.
function validClip(bytes) {
  if (![44 + 4 * RATE * 2, CLIP_BYTES].includes(bytes?.length)) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const tag = offset => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  const word = offset => view.getUint16(offset, true);
  const size = offset => view.getUint32(offset, true);
  return tag(0) === 'RIFF' && size(4) === bytes.length - 8 && tag(8) === 'WAVE'
    && tag(12) === 'fmt ' && size(16) === 16 && word(20) === 1 && word(22) === 1
    && size(24) === RATE && size(28) === RATE * 2 && word(32) === 2 && word(34) === 16
    && tag(36) === 'data' && size(40) === bytes.length - 44;
}

async function reserve(db, time, account) {
  const day = Math.floor(time / 86400000);
  const minute = Math.floor(time / 60000);
  // One conditional write across concurrent servers. Even upstream errors consume quota.
  await db.prepare('DELETE FROM song_recognition_quota WHERE day < ?').bind(day).run();
  const result = await db.prepare(`INSERT INTO song_recognition_quota(day, account, minute, attempts)
    SELECT ?, ?, ?, 1 FROM (
      SELECT coalesce(sum(attempts), 0) AS daily,
        coalesce(sum(CASE WHEN minute = ? THEN attempts END), 0) AS recent,
        coalesce(sum(CASE WHEN account = ? AND minute = ? THEN attempts END), 0) AS personal
      FROM song_recognition_quota WHERE day = ?
    ) WHERE daily < 200 AND recent < 15 AND personal < 3
    ON CONFLICT(day, account, minute) DO UPDATE SET attempts = attempts + 1`)
    .bind(day, account, minute, minute, account, minute, day).run();
  return result.meta.changes === 1;
}

function label(value) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim().slice(0, 120) : '';
}

export async function identifyClip(bytes, token, signal, transport = fetch) {
  const form = new FormData();
  form.set('api_token', token);
  form.set('file', new Blob([bytes], { type: 'audio/wav' }), 'clip.wav');
  const response = await transport(endpoint, {
    method: 'POST', body: form, redirect: 'error', credentials: 'omit', signal,
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('Recognition unavailable');
  }
  const payload = await readBounded(response, 32768);
  const data = payload && JSON.parse(new TextDecoder().decode(payload));
  if (data?.status !== 'success') throw new Error('Recognition failed');
  if (data.result === null) return null;
  const title = label(data.result?.title);
  if (!title) throw new Error('Missing title');
  return { title, artist: label(data.result.artist) };
}

export async function songRecognition(request, env, session, time, hash, bad, transport) {
  const token = env.AUDD_API_TOKEN?.trim();
  const enabled = Boolean(token);
  const consent = enabled ? await hash('audd-v1:' + session.sidHash) : null;
  if (request.method === 'GET') return { enabled, consent };
  if (request.method !== 'POST') bad('method', '请求方式无效。', 405);
  if (!enabled) bad('recognition-disabled', '本站尚未配置听歌识曲。', 503);
  if (request.headers.get('origin') !== new URL(request.url).origin ||
      request.headers.get('sec-fetch-site') === 'cross-site' ||
      request.headers.get('x-audd-consent') !== consent) bad('recognition-consent', '请重新确认本次识曲。', 403);
  if (request.headers.get('content-type') !== 'audio/wav') bad('clip-format', '录音格式无效。', 415);
  if (Number(request.headers.get('content-length')) > CLIP_BYTES) bad('clip-size', '录音过长。', 413);
  const bytes = await readBounded(request, CLIP_BYTES);
  if (!validClip(bytes)) bad('clip-invalid', '录音不完整，请重新录制。');
  const account = await hash('recognition:' + Math.floor(time / 86400000) + ':' + session.username);
  if (request.signal.aborted) bad('cancelled', '已取消识别。', 499);
  if (!await reserve(env.DB, time, account)) bad('recognition-limit', '识曲次数已达上限，请稍后重试。', 429);
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(12000)]);
  try {
    signal.throwIfAborted();
    const match = await identifyClip(bytes, token, signal, transport);
    signal.throwIfAborted();
    return { match };
  } catch {
    if (request.signal.aborted) bad('cancelled', '已取消识别。', 499);
    bad('recognition-failed', '识曲服务暂时无法使用，请稍后重试。', 502);
  }
}
