// This fallback asks the official public Web API from this listening device.
// It never reads account storage, sends a music-account grant, or fetches audio.
const ENDPOINT = 'https://u.y.qq.com/cgi-bin/musicu.fcg';
const MAX_TIMEOUT = 14_000;
const QUALITIES = new Set(['standard', 'high', 'auto', 'lossless', 'hires']);
const COMM = { uin: 0, format: 'json', ct: 24, cv: 0, g_tk: 5381, g_tk_new_20200303: 5381 };
const isMid = value => typeof value === 'string' && /^[A-Za-z0-9]{10,24}$/.test(value);
const timeoutValue = value => Math.min(MAX_TIMEOUT, Number.isFinite(value) ? Math.max(1, value) : MAX_TIMEOUT);
const failure = (code = 'AUDIO_UNAVAILABLE', message = 'QQ 音乐未提供这首歌可用的完整音源。') => Object.assign(new Error(message), { code, status: code === 'AUDIO_UNAVAILABLE' ? 422 : 502 });
const aborted = () => typeof DOMException === 'function' ? new DOMException('Music source request was cancelled.', 'AbortError') : Object.assign(new Error('Music source request was cancelled.'), { name: 'AbortError' });

function metadataPayload(sourceId) {
  return { comm: { ...COMM }, req_0: { module: 'music.pf_song_detail_svr', method: 'get_song_detail_yqq', param: { song_mid: sourceId, song_type: 0 } } };
}

function vkeyPayload(sourceId, filename) {
  return { comm: { ...COMM }, req_0: { module: 'vkey.GetVkeyServer', method: 'CgiGetVkey', param: {
    guid: '1000000000', songmid: [sourceId], songtype: [0], uin: '0', loginflag: 1, platform: '20', filename: [filename],
  } } };
}

// Rebuild the small anonymous allowlist rather than serializing caller fields.
function anonymousPayload(payload) {
  const req = payload?.req_0;
  if (req?.module === 'music.pf_song_detail_svr' && req.method === 'get_song_detail_yqq' && isMid(req.param?.song_mid)) return metadataPayload(req.param.song_mid);
  if (req?.module === 'vkey.GetVkeyServer' && req.method === 'CgiGetVkey'
    && Array.isArray(req.param?.songmid) && req.param.songmid.length === 1 && isMid(req.param.songmid[0])
    && Array.isArray(req.param.filename) && req.param.filename.length === 1
    && typeof req.param.filename[0] === 'string' && /^(?:(?:M500|M800)[A-Za-z0-9]{10,24}\.mp3|F000[A-Za-z0-9]{10,24}\.flac|C400[A-Za-z0-9]{10,24}\.m4a)$/.test(req.param.filename[0])) return vkeyPayload(req.param.songmid[0], req.param.filename[0]);
  throw failure('INVALID_PUBLIC_SOURCE_REQUEST', '无法请求此 QQ 音乐公开音源。');
}

/** Fixed official JSONP only. DOM/global injection is reserved for transport tests. */
export function requestQQJsonp(payload, { signal, timeoutMs = MAX_TIMEOUT, documentObject = globalThis.document, globalObject = globalThis } = {}) {
  if (signal?.aborted) return Promise.reject(aborted());
  let safePayload;
  try { safePayload = anonymousPayload(payload); }
  catch (error) { return Promise.reject(error); }
  if (!documentObject?.createElement || !documentObject.head?.append || !globalThis.crypto?.getRandomValues) return Promise.reject(failure('PROVIDER_UNREACHABLE', '当前浏览器无法连接 QQ 音乐公开接口。'));

  return new Promise((resolve, reject) => {
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
    const callback = `__ltQQPublic_${Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('')}`;
    if (Object.hasOwn(globalObject, callback)) { reject(failure('PROVIDER_UNREACHABLE')); return; }
    const url = new URL(ENDPOINT);
    url.searchParams.set('data', JSON.stringify(safePayload));
    url.searchParams.set('callback', callback);
    url.searchParams.set('format', 'jsonp');
    const script = documentObject.createElement('script');
    script.async = true;
    script.referrerPolicy = 'no-referrer';
    script.src = url.href;
    let settled = false;
    let timer;
    const finish = (data, error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      script.onload = script.onerror = null;
      script.remove();
      delete globalObject[callback];
      if (error) reject(error); else resolve(data);
    };
    const onAbort = () => finish(null, aborted());
    Object.defineProperty(globalObject, callback, { configurable: true, value: data => finish(data) });
    script.onerror = () => finish(null, failure('PROVIDER_UNREACHABLE', '本机暂时无法连接 QQ 音乐公开接口。'));
    script.onload = () => finish(null, failure('PROVIDER_INVALID_RESPONSE', 'QQ 音乐公开接口未返回有效数据。'));
    timer = setTimeout(() => finish(null, failure('PROVIDER_UNREACHABLE', 'QQ 音乐公开接口响应超时。')), timeoutValue(timeoutMs));
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) { onAbort(); return; }
    // Do not set crossOrigin: QQ's official JSONP endpoint has no CORS headers.
    // Browser cookie policy still applies; this module never reads/writes cookies.
    try { documentObject.head.append(script); }
    catch { finish(null, failure('PROVIDER_UNREACHABLE', '当前浏览器无法加载 QQ 音乐公开接口。')); }
  });
}

function cancellable(promise, signal) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (value, error) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      if (error) reject(error); else resolve(value);
    };
    const onAbort = () => finish(null, signal.reason || aborted());
    signal.addEventListener('abort', onAbort, { once: true });
    Promise.resolve(promise).then(value => finish(value), error => finish(null, error));
    if (signal.aborted) onAbort();
  });
}

const zeroFlag = value => value === undefined || value === null || value === false || value === 0 || value === '0';
function ordinaryUrl(detail, sourceId, filename) {
  if (!Array.isArray(detail?.midurlinfo) || !Array.isArray(detail.sip)) return null;
  for (const row of detail.midurlinfo) {
    if (!row || typeof row !== 'object' || (row.songmid === undefined ? row.mid : row.songmid) !== sourceId
      || row.result !== 0 || row.filename !== filename || typeof row.purl !== 'string' || !row.purl || row.purl.length > 8192
      || row.freeTrialInfo || row.preview || !['is_preview', 'isPreview', 'try_play', 'pneed', 'pneedbuy'].every(key => zeroFlag(row[key]))) continue;
    for (const sip of detail.sip) {
      try {
        const base = new URL(sip);
        const url = new URL(row.purl, base);
        const official = value => ['http:', 'https:'].includes(value.protocol) && !value.username && !value.password && !value.port
          && (value.hostname === 'aqqmusic.tc.qq.com' || value.hostname === 'stream.qqmusic.qq.com' || value.hostname.endsWith('.stream.qqmusic.qq.com'));
        if (!official(base) || !official(url) || url.hash || url.pathname.split('/').pop() !== filename) continue;
        url.protocol = 'https:';
        return url.href;
      } catch { /* Only the next platform-returned official CDN may be used. */ }
    }
  }
  return null;
}

/** Anonymous, complete ordinary QQ files only; metadata plus at most four vkeys. */
export async function resolveQQPublicSource(track, { signal, transport = requestQQJsonp, timeoutMs = MAX_TIMEOUT, quality = 'standard' } = {}) {
  const sourceId = track?.sourceId;
  if (track?.platform !== 'qq' || !isMid(sourceId) || (track.id !== undefined && track.id !== `qq:${sourceId}`)) throw failure('INVALID_TRACK', 'QQ 音乐歌曲标识无效。');
  if (!QUALITIES.has(quality)) throw failure('INVALID_AUDIO_QUALITY', '请选择有效的音质。');
  if (signal?.aborted) throw aborted();
  const controller = new AbortController();
  const onAbort = () => controller.abort(aborted());
  const deadline = Date.now() + timeoutValue(timeoutMs);
  const timer = setTimeout(() => controller.abort(failure('PROVIDER_UNREACHABLE', 'QQ 音乐本机音源查询超时。')), timeoutValue(timeoutMs));
  signal?.addEventListener('abort', onAbort, { once: true });
  let count = 0;
  const request = payload => {
    if (controller.signal.aborted) throw controller.signal.reason || aborted();
    const remaining = deadline - Date.now();
    if (remaining <= 0 || ++count > 5) throw failure('PROVIDER_UNREACHABLE', 'QQ 音乐本机音源查询超时。');
    return cancellable(transport(payload, { signal: controller.signal, timeoutMs: Math.min(5000, remaining) }), controller.signal);
  };
  try {
    if (signal?.aborted) onAbort();
    const metadata = await request(metadataPayload(sourceId));
    const song = metadata?.req_0?.data?.track_info;
    if (metadata?.code !== 0 || metadata.req_0?.code !== 0 || song?.mid !== sourceId || !isMid(song.file?.media_mid) || song.pay?.pay_play !== 0) throw failure();
    const candidates = [];
    if (['auto', 'lossless', 'hires'].includes(quality)) candidates.push({ prefix: 'F000', ext: 'flac', size: song.file.size_flac, level: 'lossless', label: '无损 FLAC', lossless: true, bitrate: null });
    if (quality !== 'standard') candidates.push({ prefix: 'M800', ext: 'mp3', size: song.file.size_320mp3, level: 'exhigh', label: 'MP3 320 kbps', lossless: false, bitrate: 320000 });
    candidates.push(
      { prefix: 'M500', ext: 'mp3', size: song.file.size_128mp3, level: 'standard', label: 'MP3 128 kbps', lossless: false, bitrate: 128000 },
      { prefix: 'C400', ext: 'm4a', size: song.file.size_96aac, level: 'low', label: 'AAC 96 kbps', lossless: false, bitrate: 96000 },
    );
    for (const candidate of candidates) {
      if (!['number', 'string'].includes(typeof candidate.size) || !Number.isFinite(Number(candidate.size)) || Number(candidate.size) <= 0) continue;
      const filename = `${candidate.prefix}${song.file.media_mid}.${candidate.ext}`;
      let response;
      try { response = await request(vkeyPayload(sourceId, filename)); }
      catch (error) { if (controller.signal.aborted || error?.name === 'AbortError') throw controller.signal.reason || error; else continue; }
      if (response?.code !== 0 || response.req_0?.code !== 0) continue;
      const url = ordinaryUrl(response.req_0.data, sourceId, filename);
      if (!url) continue;
      // Ordinary FLAC has no confirmed Hi-Res sample rate or bit depth. A valid
      // public file does not by itself establish an account's VIP membership.
      const limited = quality === 'hires' || (['auto', 'lossless'].includes(quality) ? !candidate.lossless
        : candidate.bitrate < (quality === 'high' ? 320000 : 128000));
      return {
        url, kind: 'full', source: 'qq-public-jsonp', expiresAt: null,
        quality: { level: candidate.level, label: candidate.label, format: candidate.ext, lossless: candidate.lossless, bitrate: candidate.bitrate, bitDepth: null, sampleRate: null },
        requestedQuality: quality, qualityLimited: limited,
        fallbackReason: !limited ? null : quality === 'standard' ? 'QQ 音乐仅提供可播放的 AAC 96 kbps 音源。'
          : `QQ 音乐未提供所选音质的完整音源，已使用${candidate.label}。`,
      };
    }
    throw failure();
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
    controller.abort(aborted());
  }
}
