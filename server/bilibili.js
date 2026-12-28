import { ProviderError, jsonRequest, responseText, timedFetch, validateAudioUrl } from './music-providers.js';

const API = 'https://api.bilibili.com';
const PASSPORT = 'https://passport.bilibili.com';
const WEB = 'https://www.bilibili.com';
const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const VIDEO_HOSTS = new Set(['www.bilibili.com', 'm.bilibili.com', 'bilibili.com']);
const VIDEO_ID = /^BV[A-Za-z0-9]{10}$/;
export const BILIBILI_SOURCE_ID = /^BV[A-Za-z0-9]{10}(?:-p[2-9]|-p[1-9]\d{1,3})?$/;

const error = (code, message, status = 422) => new ProviderError(code, message, status);
const clean = value => typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 300) : '';
const cookieValue = value => typeof value === 'string' && /^[\x21-\x7e]{1,4096}$/.test(value) && !value.includes(';');
const numberIn = (value, low, high) => Number.isSafeInteger(value) && value >= low && value <= high;
const headers = (referer = WEB + '/', cookie) => ({
  Referer: referer, Origin: WEB, 'User-Agent': USER_AGENT, ...(cookie ? { Cookie: cookie } : {}),
});

const visitors = new WeakMap();

async function officialVisitor(fetchImpl) {
  const existing = visitors.get(fetchImpl);
  if (existing?.pending) return existing.pending;
  if (existing?.expiresAt > Date.now()) return existing.cookie;
  const pending = jsonRequest(API + '/x/frontend/finger/spi', {
    fetchImpl, signal: AbortSignal.timeout(4000), maxBytes: 32768, headers: headers(),
  }).then(result => {
    const { b_3, b_4 } = result.data || {};
    return result.code === 0 && cookieValue(b_3) && cookieValue(b_4) ? 'buvid3=' + b_3 + '; buvid4=' + b_4 : null;
  }).catch(() => null);
  visitors.set(fetchImpl, { pending });
  const cookie = await pending;
  visitors.set(fetchImpl, { cookie, expiresAt: Date.now() + (cookie ? 10 * 60_000 : 30_000) });
  return cookie;
}

async function query(path, parameters, { fetchImpl = fetch, signal, cookie } = {}) {
  const url = API + path + '?' + new URLSearchParams(parameters);
  const request = async visitor => {
    const response = await timedFetch(url, { fetchImpl, signal, headers: headers(undefined, [cookie, visitor].filter(Boolean).join('; ')) });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      if (response.status === 412) return { code: -412 };
      throw error('PROVIDER_HTTP_ERROR', 'B 站暂时拒绝了这次请求，请稍后重试。', 502);
    }
    try {
      const result = JSON.parse(await responseText(response, { signal, maxBytes: 2 * 1024 * 1024 }));
      if (!result || typeof result !== 'object' || Array.isArray(result)) throw new TypeError();
      return result;
    }
    catch (cause) {
      if (cause instanceof ProviderError) throw cause;
      throw error('PROVIDER_INVALID_RESPONSE', 'B 站返回了无法识别的数据，请稍后重试。', 502);
    }
  };
  const cached = visitors.get(fetchImpl);
  const visitor = cached?.expiresAt > Date.now() ? cached.cookie : null;
  const result = await request(visitor);
  if (result?.code !== -412 || visitor || signal?.aborted) return result;
  // Ask Bilibili for its official anonymous browser context once. It does not
  // grant video access and is never used as a substitute for an account cookie.
  const fresh = await officialVisitor(fetchImpl);
  return fresh && !signal?.aborted ? request(fresh) : result;
}

function publicCover(value) {
  try {
    const url = new URL(value.startsWith('//') ? 'https:' + value : value);
    if (['http:', 'https:'].includes(url.protocol) && url.hostname.endsWith('.hdslb.com') && !url.username && !url.password && !url.port) {
      url.protocol = 'https:';
      return url.href;
    }
  } catch { /* Optional image. */ }
  return '';
}

export function bilibiliVideoURL(sourceId) {
  const [bvid, part] = sourceId.split('-p');
  return WEB + '/video/' + bvid + '/' + (part ? '?p=' + part : '');
}

function videoLink(value) {
  try {
    const url = new URL(value);
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.port) {
      url.protocol = 'https:';
      return url;
    }
  } catch { /* Invalid pasted link. */ }
  throw error('INVALID_BILIBILI_LINK', '请粘贴一条 B 站视频链接。', 400);
}

async function readLink(input, { fetchImpl, signal } = {}) {
  const found = typeof input === 'string' && input.length <= 2000 ? input.match(/https?:\/\/[^\s<>，。；！？”]+/gi) : null;
  if (found?.length !== 1) throw error('INVALID_BILIBILI_LINK', '每次只能添加一条 B 站视频链接。', 400);
  let url = videoLink(found[0]);
  for (let hop = 0; url.hostname === 'b23.tv' && hop < 3; hop++) {
    if (!/^\/[A-Za-z0-9]+\/?$/.test(url.pathname)) break;
    const response = await timedFetch(url.href, { fetchImpl, signal, headers: headers() });
    await response.body?.cancel().catch(() => {});
    const target = response.headers.get('location');
    if (![301, 302, 303, 307, 308].includes(response.status) || !target) break;
    url = videoLink(new URL(target, url).href);
  }
  const match = VIDEO_HOSTS.has(url.hostname) && /^\/video\/(BV[A-Za-z0-9]{10}|av[1-9]\d{0,17})\/?$/.exec(url.pathname);
  const parts = url.searchParams.getAll('p');
  const part = parts.length ? (/^[1-9]\d{0,3}$/.test(parts[0]) ? Number(parts[0]) : 0) : 1;
  if (!match || parts.length > 1 || !numberIn(part, 1, 9999)) throw error('INVALID_BILIBILI_LINK', '请粘贴一条有效的 B 站视频链接。', 400);
  return { id: match[1], part };
}

function trackFrom(raw, part, duration, title, author, cover) {
  if (!VIDEO_ID.test(raw?.bvid || '') || !numberIn(duration, 1, 86400) || !clean(title)) return null;
  const sourceId = raw.bvid + (part === 1 ? '' : '-p' + part);
  return { id: 'bilibili:' + sourceId, platform: 'bilibili', sourceId, duration, title: clean(title),
    artist: clean(author) || 'B 站视频', album: '', cover: publicCover(cover), sourceUrl: bilibiliVideoURL(sourceId) };
}

async function videoDetails(id, part, options) {
  const data = await query('/x/web-interface/view', id.startsWith('BV') ? { bvid: id } : { aid: id.slice(2) }, options);
  const raw = data.data;
  const pages = Array.isArray(raw?.pages) ? raw.pages : [];
  const page = pages.find(entry => entry?.page === part);
  const title = pages.length > 1 && clean(page?.part) ? clean(raw.title) + ' · ' + clean(page.part) : raw?.title;
  const track = trackFrom(raw, part, page?.duration, title, raw?.owner?.name, raw?.pic);
  const mismatched = id.startsWith('BV') ? raw?.bvid !== id
    : raw?.aid != null && raw.aid !== id.slice(2) && !(Number.isSafeInteger(raw.aid) && String(raw.aid) === id.slice(2));
  if (data.code !== 0 || !track || mismatched || !numberIn(page?.cid, 1, Number.MAX_SAFE_INTEGER)) {
    throw error('BILIBILI_VIDEO_UNAVAILABLE', '该 B 站视频或分 P 暂不可用，请确认链接和播放权限。');
  }
  return { track, cid: page.cid };
}

export async function readBilibiliVideo(input, options = {}) {
  const { id, part } = await readLink(input, options);
  return (await videoDetails(id, part, options)).track;
}

export async function readBilibiliTrack(sourceId, options = {}) {
  if (!BILIBILI_SOURCE_ID.test(sourceId)) throw error('INVALID_TRACK', 'B 站视频编号无效。', 400);
  const [id, part = '1'] = sourceId.split('-p');
  return (await videoDetails(id, Number(part), options)).track;
}

function searchDuration(value) {
  if (typeof value !== 'string' || !/^\d{1,4}:(?:[0-5]?\d)(?::[0-5]?\d)?$/.test(value)) return 0;
  return value.split(':').reduce((seconds, part) => seconds * 60 + Number(part), 0);
}

function searchTitle(value) {
  return clean(typeof value === 'string' ? value.replace(/<\/?em(?:\s+class=["']keyword["'])?>/gi, '')
    .replace(/&(amp|lt|gt|quot|#39);/g, (_, name) => ({amp:'&',lt:'<',gt:'>',quot:'"','#39':"'"})[name]) : '');
}

export async function searchBilibili(queryText, limit, options) {
  const data = await query('/x/web-interface/search/type', { search_type: 'video', keyword: queryText }, options);
  if (data.code === 0 && data.data?.numResults === 0 && !data.data.result) return { tracks: [], total: 0 };
  if (data.code !== 0 || !Array.isArray(data.data?.result)) throw error('BILIBILI_SEARCH_UNAVAILABLE', 'B 站搜索暂时不可用，请重试。', 502);
  const tracks = new Map();
  for (const row of data.data.result.slice(0, 100)) {
    const track = trackFrom(row, 1, searchDuration(row.duration), searchTitle(row.title), row.author, row.pic);
    if (track && !tracks.has(track.id)) tracks.set(track.id, track);
    if (tracks.size >= limit) break;
  }
  return { tracks: [...tracks.values()], total: numberIn(data.data.numResults, 0, Number.MAX_SAFE_INTEGER) ? data.data.numResults : null };
}

// Read only the initialization bytes declared by Bilibili. A missing or
// unrecognized header leaves the actual sampling rate unconfirmed.
export function bilibiliAudioParameters(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  function readBoxes(start, end, depth) {
    if (depth > 9) return null;
    for (let offset = start; offset + 8 <= end;) {
      const size = view.getUint32(offset);
      if (size < 8 || offset + size > end) break;
      const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
      const content = offset + 8;
      if (type === 'dfLa' && size >= 8 + 4 + 4 + 34 && (bytes[content + 4] & 0x7f) === 0
        && (view.getUint32(content + 4) & 0xffffff) === 34) {
        const packed = view.getUint32(content + 18);
        return { sampleRate: packed >>> 12, bitDepth: ((packed >>> 4) & 31) + 1 };
      }
      if (type === 'mp4a' && size >= 36) {
        const sampleRate = view.getUint32(content + 24) >>> 16;
        if (numberIn(sampleRate, 8000, 65535)) return { sampleRate };
      }
      const skip = { moov: 0, trak: 0, mdia: 0, minf: 0, stbl: 0, stsd: 8, fLaC: 28 }[type];
      if (skip !== undefined) {
        const result = readBoxes(content + skip, offset + size, depth + 1);
        if (result) return result;
      }
      offset += size;
    }
    return null;
  }
  return readBoxes(0, bytes.length, 0) || {};
}

async function probeAudio(stream, url, referer, { fetchImpl = fetch, signal } = {}) {
  const initialization = stream.SegmentBase?.Initialization ?? stream.segment_base?.initialization;
  if (typeof initialization !== 'string' || !/^0-\d{1,4}$/.test(initialization) || signal?.aborted) return {};
  const end = Number(initialization.slice(2));
  if (end > 8191) return {};
  try {
    const deadline = AbortSignal.timeout(900);
    const response = await fetchImpl(url, { redirect: 'manual', signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      headers: { ...headers(referer), Range: 'bytes=' + initialization } });
    if (response.status !== 206 || Number(response.headers.get('content-length')) !== end + 1) {
      await response.body?.cancel();
      return {};
    }
    const bytes = new Uint8Array(end + 1);
    const reader = response.body.getReader();
    let offset = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (offset + value.length > bytes.length) return {};
        bytes.set(value, offset);
        offset += value.length;
      }
      return offset === bytes.length ? bilibiliAudioParameters(bytes) : {};
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  } catch { return {}; }
}

function availableAudio(dash, preferred) {
  const aac = Array.isArray(dash?.audio) ? dash.audio.filter(stream => /^mp4a\./i.test(stream?.codecs || '') && numberIn(stream.bandwidth, 1, 10_000_000)) : [];
  const ordered = aac.sort((a, b) => b.bandwidth - a.bandwidth);
  if (preferred === 'standard') return ordered.reverse();
  if (preferred === 'high') return ordered;
  const flac = dash?.flac?.audio;
  return /^flac$/i.test(flac?.codecs || '') ? [flac, ...ordered] : ordered;
}

export async function resolveBilibiliTrack(sourceId, options) {
  if (!BILIBILI_SOURCE_ID.test(sourceId)) throw error('INVALID_TRACK', 'B 站视频编号无效。', 400);
  const { cookie, quality } = options;
  if (cookie && (typeof cookie !== 'string' || !cookie.startsWith('SESSDATA=') || !cookieValue(cookie.slice(9)))) throw error('INVALID_PLATFORM_AUTH', 'B 站登录已失效，请重新扫码。');
  const [bvid, part = '1'] = sourceId.split('-p');
  const { track, cid } = await videoDetails(bvid, Number(part), options);
  const { code, data } = await query('/x/player/playurl', { bvid, cid, qn: '127', fnval: '4048', fourk: '1' }, options);
  const unavailable = () => error('AUDIO_UNAVAILABLE', 'B 站未返回完整音源，视频可能需要登录、已下架或受地区限制。');
  const rawDuration = data?.dash?.duration;
  const duration = typeof rawDuration === 'string' ? Number(rawDuration) : rawDuration;
  if (code !== 0 || data?.is_preview || (data?.cid != null && data.cid !== cid && data.cid !== String(cid))
    || !Number.isFinite(duration)
    || !(duration > 0) || Math.abs(duration - track.duration) > 3) throw unavailable();
  for (const stream of availableAudio(data.dash, quality)) {
    let url, expires;
    const backups = stream.backupUrl ?? stream.backup_url;
    for (const candidate of [stream.baseUrl ?? stream.base_url, ...(Array.isArray(backups) ? backups.slice(0, 3) : [])]) {
      try {
        const direct = validateAudioUrl(candidate, 'bilibili');
        const deadline = new URL(direct).searchParams.get('deadline');
        expires = deadline == null ? null : Number(deadline) * 1000;
        if (expires !== null && (!Number.isSafeInteger(expires) || expires <= Date.now())) continue;
        url = direct;
        break;
      } catch { /* Try a provider-issued backup. */ }
    }
    if (!url) continue;
    const lossless = /^flac$/i.test(stream.codecs);
    if (!lossless && options.allowLossyFallback === false) break;
    const parameters = options.metadataOnly ? {} : await probeAudio(stream, url, track.sourceUrl, options);
    if (options.signal?.aborted) throw error('REQUEST_ABORTED', '请求已取消。', 499);
    const bitrate = numberIn(stream.bandwidth, 1, 10_000_000) ? stream.bandwidth : null;
    const hires = lossless && (parameters.bitDepth > 16 || parameters.sampleRate > 48_000);
    const limited = quality === 'hires' ? !hires : ['auto', 'lossless'].includes(quality) ? !lossless
      : quality === 'high' ? (bitrate || 0) < 128_000 : false;
    if (expires !== null && expires <= Date.now()) continue;
    return { url, kind: 'full', source: 'bilibili-dash', requestedQuality: quality, qualityLimited: limited,
      expiresAt: expires, quality: { level: hires ? 'hires' : lossless ? 'lossless' : 'aac', format: lossless ? 'flac' : 'aac',
        lossless, bitrate, ...parameters },
      fallbackReason: limited ? '当前可用的 B 站音源未达到所选音质，已播放平台提供的可用完整音源。' : null };
  }
  throw unavailable();
}

async function profile(cookie, options) {
  const response = await query('/x/web-interface/nav', {}, { ...options, cookie });
  const data = response.data;
  if (response.code !== 0 || data?.isLogin !== true) return null;
  return { nickname: clean(data.uname), member: data.vipStatus === 1 || data.vip?.status === 1 };
}

export async function checkBilibiliMembership(cookie, options) {
  return (await profile(cookie, options))?.member ?? null;
}

export function isBilibiliLoginURL(url) {
  return (url.origin === PASSPORT && url.pathname === '/qrcode/h5/login')
    || (url.origin === 'https://account.bilibili.com' && url.pathname === '/h5/account-h5/auth/scan-web');
}

export async function createBilibiliLogin({ fetchImpl, signal, now = Date.now } = {}) {
  const data = await jsonRequest(PASSPORT + '/x/passport-login/web/qrcode/generate', { fetchImpl, signal, maxBytes: 32768, headers: headers() });
  const key = data.data?.qrcode_key;
  const qr = videoLink(data.data?.url);
  if (data.code !== 0 || !/^[a-zA-Z0-9_-]{16,96}$/.test(key || '') || !isBilibiliLoginURL(qr)) {
    throw error('BILIBILI_LOGIN_UNAVAILABLE', 'B 站暂时无法生成登录二维码，请稍后重试。', 502);
  }
  return { public: { qrUrl: qr.href, expiresAt: now() + 180_000 }, private: { key } };
}

export async function pollBilibiliLogin(flow, { fetchImpl, signal } = {}) {
  const params = new URLSearchParams({ qrcode_key: flow.key });
  const response = await timedFetch(PASSPORT + '/x/passport-login/web/qrcode/poll?' + params, { fetchImpl, signal, headers: headers() });
  if (!response.ok) {
    await response.body?.cancel();
    throw error('BILIBILI_LOGIN_UNAVAILABLE', 'B 站暂时无法查询扫码状态。', 502);
  }
  const data = JSON.parse(await responseText(response, { signal, maxBytes: 32768 }));
  const status = data.data?.code;
  if (data.code === 0 && status === 86101) return { state: 'waiting' };
  if (data.code === 0 && status === 86090) return { state: 'scanned' };
  if (data.code === 0 && status === 86038) return { state: 'expired' };
  if (data.code !== 0 || status !== 0) throw error('BILIBILI_LOGIN_UNAVAILABLE', 'B 站未确认本次登录，请刷新二维码后重试。', 502);
  let session = response.headers.getSetCookie().map(value => /^SESSDATA=([^;]+)/.exec(value)?.[1]).find(cookieValue);
  if (!session && typeof data.data?.url === 'string') {
    const callback = videoLink(data.data.url);
    if ([PASSPORT, WEB, 'https://account.bilibili.com'].includes(callback.origin)) {
      const raw = callback.searchParams.get('SESSDATA');
      if (raw) session = encodeURIComponent(raw);
    }
  }
  const cookie = cookieValue(session) ? 'SESSDATA=' + session : null;
  const account = cookie && await profile(cookie, { fetchImpl, signal });
  if (!account) throw error('BILIBILI_LOGIN_UNVERIFIED', 'B 站扫码已确认，但账号验证未通过，请重新连接。', 502);
  return { state: 'authorized', cookie, profile: account };
}

// The CDN can cap an open-ended request to a smaller chunk. A different
// starting offset, however, would make the browser seek in the wrong audio.
function matchesAudioRange(range, contentRange, length) {
  const requested = /^bytes=(\d*)-(\d*)$/.exec(range);
  const part = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(contentRange);
  if (!requested || !part) return false;
  const [, start, end, total] = part.map(Number);
  if (!Number.isSafeInteger(total) || !(start <= end && end < total)) return false;
  const offset = requested[1] ? Number(requested[1]) : Math.max(0, total - Number(requested[2]));
  return start === offset && (!requested[1] || !requested[2] || end <= Number(requested[2]))
    && (length === null || (/^\d+$/.test(length) && Number(length) === end - start + 1));
}

/** Stream only a platform-issued DASH audio URL with its required video referrer. */
export async function streamBilibiliAudio(source, request, fetchImpl = fetch) {
  const url = validateAudioUrl(source.url, 'bilibili');
  const range = request.headers.get('range');
  if (range && !/^bytes=(?:\d{1,12}-\d{0,12}|-\d{1,12})$/.test(range)) {
    throw error('INVALID_AUDIO_RANGE', '音频请求范围无效。', 416);
  }
  const connect = new AbortController();
  const timeout = setTimeout(() => connect.abort(), 12_000);
  let upstream;
  try {
    upstream = await fetchImpl(url, { method: request.method, redirect: 'manual',
      signal: AbortSignal.any([request.signal, connect.signal]),
      headers: { ...headers(source.referer), 'Accept-Encoding': 'identity', ...(range ? { Range: range } : {}) },
    });
  } catch {
    throw error('BILIBILI_AUDIO_UNAVAILABLE', 'B 站音源连接失败，请重新加载。', 502);
  } finally {
    clearTimeout(timeout);
  }
  const length = upstream.headers.get('content-length');
  const encoding = upstream.headers.get('content-encoding');
  const contentRange = upstream.headers.get('content-range');
  const type = upstream.headers.get('content-type')?.split(';')[0];
  const acceptableType = ['application/octet-stream', 'audio/mp4', 'video/mp4'].includes(type);
  const validRange = upstream.status === 206 ? matchesAudioRange(range, contentRange, length) : contentRange === null;
  if (![200, 206].includes(upstream.status) || !acceptableType || !validRange || (encoding && encoding !== 'identity')) {
    await upstream.body?.cancel().catch(() => {});
    if (upstream.status === 416) return new Response(null, { status: 416, headers: /^bytes \*\/\d+$/.test(contentRange || '') ? { 'content-range': contentRange } : {} });
    throw error('BILIBILI_AUDIO_UNAVAILABLE', 'B 站音源暂不可用，请重新加载。', 502);
  }
  return new Response(upstream.body, { status: upstream.status, headers: {
    'content-type': 'audio/mp4', 'accept-ranges': 'bytes', 'cache-control': 'private, no-store',
    'x-accel-buffering': 'no', 'cross-origin-resource-policy': 'same-origin',
    ...(length && /^\d+$/.test(length) ? { 'content-length': length } : {}),
    ...(validRange && contentRange ? { 'content-range': contentRange } : {}),
  } });
}
