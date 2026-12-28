import { catalogSource } from '../public/catalog-sources.js';
import { constants } from 'node:fs';
import { lstat, open, readdir } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';

const formats = new Map([
  ['mp3', 'audio/mpeg'], ['m4a', 'audio/mp4'], ['wav', 'audio/wav'],
  ['flac', 'audio/flac'], ['ogg', 'audio/ogg'],
]);
const privateHeaders = { 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' };
const empty = (status, headers) => new Response(null, { status, headers: { ...privateHeaders, ...headers } });

function filenameStem(track) {
  const { id, platform, sourceId } = track ?? {};
  if (typeof sourceId !== 'string') return null;
  const valid = catalogSource(platform)?.id.test(sourceId);
  return valid && id === `${platform}:${sourceId}` ? `${platform}-${sourceId}` : null;
}

export function byteRange(value, size) {
  if (value === null) return { start: 0, end: size - 1 };
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value);
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return start <= end ? { start, end } : null;
}

/** Operator-owned files only. The API must check session and track access before streaming. */
export function createCatalogLibrary(directory) {
  if (directory == null || directory === '') return null;
  if (typeof directory !== 'string' || !isAbsolute(directory) || directory.includes('\0')
    || directory.split(sep).includes('..') || dirname(resolve(directory)) === resolve(directory)) {
    throw new TypeError('请指定授权音频库的独立绝对目录。');
  }
  const root = resolve(directory);

  // Exact spelling matters even on case-insensitive filesystems. Share a scan
  // across concurrent search results without caching file availability.
  let scanning;
  async function scan() {
    const info = await lstat(root);
    if (!info.isDirectory()) return null;
    return { info, names: new Set(await readdir(root)) };
  }

  async function lookup(track) {
    const stem = filenameStem(track);
    if (!stem) return null;
    const listing = await (scanning ??= scan().catch(() => null).finally(() => { scanning = null; }));
    if (!listing) return null;
    for (const [extension, type] of formats) {
      const name = `${stem}.${extension}`;
      if (!listing.names.has(name)) continue;
      const path = join(root, name);
      let file;
      try {
        const before = await lstat(path);
        if (!before.isFile() || !before.size) continue;
        file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        const info = await file.stat();
        const parent = await lstat(root);
        if (info.isFile() && info.dev === before.dev && info.ino === before.ino
          && Number.isSafeInteger(info.size) && info.size > 0 && parent.isDirectory()
          && parent.dev === listing.info.dev && parent.ino === listing.info.ino) {
          return { file, type, size: info.size };
        }
      } catch { /* An unavailable format may still have another local copy. */ }
      await file?.close();
    }
    return null;
  }

  return {
    localFiles: true,
    async has(track) {
      const entry = await lookup(track);
      if (!entry) return false;
      await entry.file.close();
      return true;
    },

    async stream(track, request) {
      if (!['GET', 'HEAD'].includes(request.method)) return empty(405, { allow: 'GET, HEAD' });
      const entry = await lookup(track);
      if (!entry) return empty(404);
      const { file, type, size } = entry;
      let source;
      try {
        // Aborting during lookup must not create an already-destroyed Node
        // stream that emits an error before the Web adapter can subscribe.
        if (request.signal?.aborted) return empty(499);
        const range = request.headers.get('range');
        const bounds = byteRange(range, size);
        if (!bounds) return empty(416, { 'content-range': `bytes */${size}`, 'accept-ranges': 'bytes' });
        const { start, end } = bounds;
        const headers = {
          ...privateHeaders, 'accept-ranges': 'bytes', 'content-type': type,
          'content-length': String(end - start + 1),
          ...(range ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}),
        };
        const status = range ? 206 : 200;
        if (request.method === 'HEAD') return new Response(null, { status, headers });
        source = file.createReadStream({ start, end, signal: request.signal });
        const body = Readable.toWeb(source, { strategy: { highWaterMark: 1 } });
        return new Response(body, { status, headers });
      } catch {
        source?.destroy();
        return empty(404);
      } finally {
        // A live ReadStream owns its descriptor and closes it on EOF or cancel.
        if (!source) await file.close();
      }
    },
  };
}
