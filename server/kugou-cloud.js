import { fork } from 'node:child_process';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { byteRange } from './catalog-library.js';
import { KUGOU_SOURCE_ID, kugouPartial, normalizeKugouTrack, searchKugou } from './kugou.js';

const fail = (status = 502) => new Response(null, { status, headers: { 'cache-control': 'no-store' } });
const hashOf = value => typeof value === 'string' && KUGOU_SOURCE_ID.test(value.toUpperCase()) ? value.toUpperCase() : '';
const text = value => typeof value === 'string' ? value.trim().slice(0, 250) : '';

// The SDK may log raw failures. Keep the SDK process separate from the HTTP
// server. Do not pass credentials via argv, environment or stdout.
function queryCloud(payload) {
  return new Promise(resolve => {
    const child = fork(new URL('../tools/kugou-cloud/reader.mjs', import.meta.url), [], {
      env: {}, execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    const timer = setTimeout(() => finish(null), 7000);
    function finish(value) {
      clearTimeout(timer);
      if (child.exitCode === null && !child.killed) child.kill();
      resolve(value);
    }
    child.once('message', finish);
    child.once('error', () => finish(null));
    child.once('exit', () => finish(null));
    child.send(payload, error => { if (error) finish(null); });
  });
}

async function configuration(path) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > 65_536 || (process.platform !== 'win32' && (info.mode & 0o077))) return null;
    const { cookie, shared } = JSON.parse(await handle.readFile('utf8'));
    if (!Array.isArray(shared) || !shared.length || !shared.every(id => typeof id === 'string' && /^[1-9]\d{0,19}$/.test(id))) return null;
    const { userid, token, KUGOU_API_MID } = cookie ?? {};
    if (typeof userid !== 'string' || !/^[1-9]\d{0,19}$/.test(userid)
      || typeof token !== 'string' || !/^[!-~]{1,4096}$/.test(token)
      || typeof KUGOU_API_MID !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(KUGOU_API_MID)) return null;
    return { cookie: { userid, token, KUGOU_API_MID }, shared };
  } finally { await handle.close(); }
}

// The upload hash identifies the user's file, even when the provider assigns
// a different standard catalog hash to the same recording.
function upload(row) {
  const audio = row.audio_info ?? {};
  const hash = hashOf(row.hash || audio.hash);
  if (!hash) return null;
  const name = text(row.name || row.filename || row.songname || audio.songname);
  const parts = name.replace(/\.(?:mp3|flac|wav|ogg|m4a)$/i, '').split(' - ');
  const seconds = Number(row.duration || audio.duration || (row.timelen || audio.duration_128) / 1000);
  const track = normalizeKugouTrack({
    FileHash: hashOf(row.hash_std || row.hashstd || audio.hash_std) || hash,
    SongName: text(row.songname || audio.songname) || parts.slice(1).join(' - ') || parts[0],
    SingerName: text(row.singername || row.author_name || audio.author_name) || (parts.length > 1 ? parts[0] : ''),
    AlbumName: row.albumname || row.album_name || row.album_info?.album_name,
    Duration: Math.round(seconds), Image: row.cover || row.img || row.album_info?.sizable_cover,
  });
  if (!track) return null;
  return { track, file: { hash, name, album_audio_id: row.album_audio_id, audio_id: row.audio_id },
    size: Number(row.size || row.filesize || 0) };
}

function cloudURL(body, hash) {
  if (!body) return null;
  const data = body.data ?? body;
  if ([body, data].some(row => (row.status != null && ![1, '1'].includes(row.status))
    || [row.errcode, row.error_code].some(code => code != null && ![0, '0'].includes(code))
    || (row.hash && hashOf(row.hash) !== hash) || kugouPartial(row))) return null;
  const urls = data.url ?? data.urls;
  for (const value of Array.isArray(urls) ? urls : [urls]) {
    if (typeof value !== 'string' || value.length > 4096) continue;
    try {
      const url = new URL(value);
      if (url.username || url.password || url.port || url.hash || !['http:', 'https:'].includes(url.protocol)
        || !/^(?:[a-z0-9-]+\.)+kugou\.com$/.test(url.hostname)) continue;
      url.protocol = 'https:';
      return url.href;
    } catch { /* Ignore malformed CDN entries. */ }
  }
  return null;
}

async function streamUpload(url, request, size, fetchImpl) {
  const range = request.headers.get('range');
  if (range && !/^bytes=(?:\d{1,12}-\d{0,12}|-\d{1,12})$/.test(range)) return fail(416);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  let response;
  try {
    response = await fetchImpl(url, {
      method: request.method, redirect: 'manual', signal: AbortSignal.any([request.signal, controller.signal]),
      headers: { 'accept-encoding': 'identity', ...(range && { range }) },
    });
  } finally { clearTimeout(timer); }
  const { headers, status } = response;
  const type = headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  const length = Number(headers.get('content-length'));
  const partial = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(headers.get('content-range'));
  let valid = status === 200 && !range && (!size || size === length);
  if (range && partial && status === 206) {
    const total = Number(partial[3]);
    const bounds = byteRange(range, total);
    valid = Number.isSafeInteger(total) && (!size || total === size) && bounds
      && Number(partial[1]) === bounds.start && Number(partial[2]) === bounds.end
      && length === bounds.end - bounds.start + 1;
  }
  if (!valid || response.redirected || !Number.isSafeInteger(length) || length <= 0
    || !/^(?:audio\/(?:mpeg|mp3|flac|x-flac|mp4|x-m4a|aac|ogg|wav|x-wav)|application\/octet-stream)$/.test(type)
    || (headers.get('content-encoding') || 'identity') !== 'identity') {
    void response.body?.cancel().catch(() => {});
    return fail(status === 416 ? 416 : 502);
  }
  return new Response(request.method === 'HEAD' ? null : response.body, { status, headers: {
    'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff', 'accept-ranges': 'bytes',
    'cross-origin-resource-policy': 'same-origin', 'content-type': type, 'content-length': String(length),
    ...(range && { 'content-range': partial[0] }),
  } });
}

/** A site operator may share individual uploads. Never pass arbitrary public
 * song hashes to the cloud URL endpoint or expose the private upload list. */
export function createKugouCloud(path, { query = queryCloud, fetchImpl = fetch, now = Date.now } = {}) {
  if (!path) return null;
  if (typeof path !== 'string' || !isAbsolute(path)) throw new TypeError('酷狗云盘配置需要绝对路径。');
  let reading, cached;
  const links = new Map();
  async function readIndex() {
    const config = await configuration(path).catch(() => null);
    const key = JSON.stringify(config);
    if (!config) { cached = null; links.clear(); return null; }
    if (cached?.key === key && cached.until > now()) return cached.index;
    links.clear();
    const rows = await query(config).catch(() => null);
    // A list refresh can span several pages. Do not publish a stale share
    // if the operator revoked a file or changed accounts while it ran.
    if (JSON.stringify(await configuration(path).catch(() => null)) !== key) { cached = null; return null; }
    const entries = new Map();
    const allowed = new Set(config.shared);
    if (Array.isArray(rows)) for (const row of rows) {
      if (!allowed.has(String(row?.kv_id))) continue;
      const entry = upload(row);
      if (entry) entries.set(entry.track.id, entry);
    }
    const index = { entries, cookie: config.cookie };
    cached = { key, index, until: now() + (Array.isArray(rows) ? 60_000 : 5000) };
    return index;
  }
  const index = () => reading ??= readIndex().finally(() => { reading = null; });
  async function lookup(track) {
    if (track?.platform !== 'kugou' || track.id !== 'kugou:' + track.sourceId) return null;
    const current = await index();
    const entry = current?.entries.get(track.id);
    if (!entry || !Number.isSafeInteger(track.duration) || Math.abs(track.duration - entry.track.duration) > 3) return null;
    return { ...entry, cookie: current.cookie };
  }
  async function link({ cookie, file }) {
    const cached = links.get(file.hash);
    if (cached?.until > now()) return cached.promise;
    for (const [id, item] of links) if (item.until <= now()) links.delete(id);
    if (links.size >= 32) return null;
    const promise = query({ cookie, file }).then(result => cloudURL(result, file.hash)).catch(() => null);
    links.set(file.hash, { promise, until: now() + 30_000 });
    const url = await promise;
    if (!url && links.get(file.hash)?.promise === promise) links.delete(file.hash);
    return url;
  }
  return {
    async has(track) { return Boolean(await lookup(track)); },
    async prepare(track) {
      const entry = await lookup(track);
      return Boolean(entry && await link(entry));
    },
    async search(input, limit, options) {
      const [current, result] = await Promise.all([index(), searchKugou(input, limit, options).catch(() => null)]);
      const terms = input.toLowerCase().split(/\s+/);
      const uploads = Array.from(current?.entries.values() ?? [], entry => entry.track).filter(track => {
        const description = [track.title, track.artist, track.album].join(' ').toLowerCase();
        return terms.every(term => description.includes(term));
      });
      if (!uploads.length) {
        if (!result) throw new Error('酷狗搜索暂不可用。');
        return result;
      }
      const tracks = new Map(uploads.map(track => [track.id, track]));
      for (const track of result?.tracks ?? []) if (!tracks.has(track.id)) tracks.set(track.id, track);
      return { tracks: [...tracks.values()].slice(0, limit), total: null };
    },
    async stream(track, request) {
      if (!['GET', 'HEAD'].includes(request.method)) return fail(405);
      const entry = await lookup(track);
      if (!entry) return fail(404);
      if (request.signal.aborted) return fail(499);
      const url = await link(entry);
      if (!url || request.signal.aborted) return fail(request.signal.aborted ? 499 : 502);
      const confirmed = await lookup(track);
      if (!confirmed || confirmed.cookie.token !== entry.cookie.token || confirmed.cookie.userid !== entry.cookie.userid || confirmed.file.hash !== entry.file.hash) return fail(404);
      const response = await streamUpload(url, request, entry.size, fetchImpl).catch(() => fail());
      if (response.status === 502) links.delete(entry.file.hash);
      return response;
    },
  };
}

// Local copies take precedence. Both paths recheck access on every range.
export function withKugouCloud(local, cloud) {
  if (!cloud) return local;
  async function source(track) {
    if (await local?.has(track)) return 'local';
    return await cloud.has(track) ? 'kugou-cloud' : null;
  }
  return {
    source,
    localFiles: local?.localFiles ? local : null,
    async has(track) { return Boolean(await source(track)); },
    async prepare(track) {
      if (await local?.has(track)) return '授权曲库';
      return await cloud.prepare(track) ? '酷狗云盘' : null;
    },
    async stream(track, request) {
      if (await local?.has(track)) return local.stream(track, request);
      return cloud.stream(track, request);
    },
  };
}
