import { NOTICE_BODY_LIMIT } from './notice-documents.js';
import { allowsDesktopLyrics, createDesktopLyrics } from './desktop-lyrics.js';
import { createServer } from 'node:http';
import { hash } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { networkInterfaces } from 'node:os';
import { createReadStream, readFileSync, statSync, realpathSync } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';
import { CLIP_BYTES } from './song-recognition.js';
import { createHandler, isXenoBridgePath } from './api.js';
import { createWorkerDatabase } from './local-db.js';
import { searchTracks } from './music-search.js';
import { searchBodianNode } from './bodian-node.js';
import { createKugouCloud, withKugouCloud } from './kugou-cloud.js';
import { hasKugouSDK, callKugou } from './kugou-sdk-node.js';
import { parseKugouCookie } from './kugou-login.js';
import { readKugouPlaylistPage } from './kugou-playlist-node.js';
import { createCatalogLibrary } from './catalog-library.js';
import { createLocalMusicAccounts } from './music-account-service.js';
import { NETEASE_BRIDGE_ORIGIN } from './netease-browser-bridge.js';
import { importPlaylist, resolveTrack } from './music-providers.js';
import { songUrlV1 } from './netease-enhanced-protocol.js';
import { MemoryPresence } from './memory-presence.js';
import { SessionCache } from './session-cache.js';
import { createDiagnosticLog } from './diagnostic-log.js';
import { MAX_BATCH_BYTES, PLAYBACK_FEEDBACK_PATH } from './client-diagnostics.js';
import { LEGACY_ROOM_ID } from './playback-spaces.js';

const WEB_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const PRIVATE_CONFIG_KEYS = [
  'TONGPIN_KUGOU_CLOUD_FILE', 'TONGPIN_CATALOG_AUDIO_DIR', 'ALLOWED_USERNAMES', 'NETEASE_MUSIC_COOKIE', 'QQ_MUSIC_COOKIE', 'NETEASE_LOGIN_TRANSPORT',
  'PUBLIC_ORIGIN', 'PUBLIC_DIRECT_ORIGIN', 'PUBLIC_MUSIC_ORIGIN', 'COOKIE_PATH', 'SESSION_COOKIE_NAME',
  'HOMEPAGE', 'LISTEN_TOGETHER_XENO_TOKEN', 'LISTEN_TOGETHER_XENO_ROOM_ID',
  'AUDD_API_TOKEN',
];

/** Local operator configuration, never part of public/ or an API response. */
export function localMusicEnvironment({ configPath = join(WEB_ROOT, '.local/music.env'), environment = process.env } = {}) {
  let configured = {};
  try {
    const info = statSync(configPath);
    if (!info.isFile() || (process.platform !== 'win32' && (info.mode & 0o077))) throw Object.assign(new Error(), { code: 'PRIVATE_CONFIG_PERMISSIONS' });
    configured = parseEnv(readFileSync(configPath, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return Object.fromEntries(PRIVATE_CONFIG_KEYS.map(key => [key, environment[key] ?? configured[key]])
    .filter(([key, value]) => typeof value === 'string' && (value || key === 'LISTEN_TOGETHER_XENO_ROOM_ID')));
}
const BODY_LIMIT = 12_000;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8', '.wasm': 'application/wasm', '.gz': 'application/gzip',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4',
  '.zip': 'application/zip',
};

function snapshotSpace(data) {
  if (data.playbackScope === 'room' && typeof data.roomId === 'string') return data.roomId;
  if (data.playbackScope === 'solo' && typeof data.user?.username === 'string') return `solo:${data.user.username}`;
  return LEGACY_ROOM_ID;
}

const roomFingerprint = data => hash('sha256', JSON.stringify([data.user?.username, data.room]), 'base64url');

function errorResponse(status, code, message) {
  return new Response(JSON.stringify({ error: { code, message } }), {
    status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

async function writeResponse(response, outgoing, head = false, stream = false) {
  outgoing.statusCode = response.status;
  for (const [name, value] of response.headers) {
    if (name !== 'set-cookie') outgoing.setHeader(name, value);
  }
  const cookies = response.headers.getSetCookie();
  if (cookies.length) outgoing.setHeader('set-cookie', cookies);
  outgoing.setHeader('x-content-type-options', 'nosniff');
  if (head) { await response.body?.cancel(); outgoing.end(); return; }
  if (stream && response.ok && response.body) {
    await pipeline(Readable.fromWeb(response.body), outgoing);
    return;
  }
  outgoing.end(Buffer.from(await response.arrayBuffer()));
}

async function readBody(request, limit = BODY_LIMIT) {
  if (Number(request.headers['content-length'] || 0) > limit) throw errorResponse(413, 'body-too-large', '请求内容过长。');
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw errorResponse(413, 'body-too-large', '请求内容过长。');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function publicOrigin(value, key = 'PUBLIC_ORIGIN') {
  if (value === undefined || value === '') return null;
  const invalid = () => new Error(`Invalid ${key}`);
  let url;
  try { url = new URL(value); } catch { throw invalid(); }
  const protocols = key === 'PUBLIC_ORIGIN' ? ['http:', 'https:'] : ['https:'];
  if (!protocols.includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw invalid();
  if (key !== 'PUBLIC_ORIGIN' && value !== url.origin && value !== `${url.origin}/`) throw invalid();
  return url;
}

export function requestURL(request, publicHosts) {
  // Do not let URL normalization hide traversal segments in the request target.
  if (!request.url?.startsWith('/') || request.url.startsWith('//')) throw errorResponse(400, 'invalid-path', '请求地址无效。');
  let decoded;
  try { decoded = decodeURIComponent(request.url.split('?')[0]); }
  catch { throw errorResponse(400, 'invalid-path', '请求地址无效。'); }
  if (decoded.includes('\\') || decoded.includes('\0') || decoded.split('/').some(part => part === '.' || part === '..' || part.startsWith('.'))) {
    throw errorResponse(404, 'not-found', '找不到这个文件。');
  }
  const host = request.headers.host || 'localhost';
  const configuredOrigin = publicHosts.get(host.toLowerCase());
  if (publicHosts.size && !configuredOrigin) throw errorResponse(400, 'invalid-host', '请求主机无效。');
  // The public scheme and host come from operator configuration. nginx keeps
  // Host and strips the legacy /music/ mount before reaching the loopback.
  let base;
  try { base = configuredOrigin || new URL(`http://${host}`); }
  catch { throw errorResponse(400, 'invalid-host', '请求地址无效。'); }
  if (base.username || base.password || base.pathname !== '/' || base.search || base.hash) throw errorResponse(400, 'invalid-host', '请求地址无效。');
  return { url: new URL(request.url, base), pathname: decoded };
}

function directXenoRequest(request) {
  const localAddresses = ['127.0.0.1', '::1', '::ffff:127.0.0.1'];
  const localHost = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i;
  return localAddresses.includes(request.socket.remoteAddress)
    && localHost.test(request.headers.host || '')
    && !Object.keys(request.headers).some(name => (
      name === 'forwarded' || name === 'x-real-ip' || name.startsWith('x-forwarded-')
      || name === 'origin' || name === 'cookie' || name.startsWith('sec-fetch-')
    ));
}

export async function staticResponse(pathname, request, response, publicRoot, homepage) {
  if (!['GET', 'HEAD'].includes(request.method)) {
    response.setHeader('allow', 'GET, HEAD');
    return writeResponse(errorResponse(405, 'method-not-allowed', '不支持这个请求。'), response);
  }
  const root = await realpath(publicRoot);
  let requested = join(root, pathname === '/' ? homepage : pathname);
  if (pathname === '/') {
    try { await stat(requested); } catch { requested = join(root, 'index.html'); }
  }
  let file;
  let details;
  try {
    file = await realpath(requested);
    if (!file.startsWith(`${root}${sep}`)) throw new Error('Outside public root');
    details = await stat(file);
    if (!details.isFile()) throw new Error('Not a file');
  } catch { return writeResponse(errorResponse(404, 'not-found', '找不到这个文件。'), response, request.method === 'HEAD'); }

  let start = 0;
  let end = details.size - 1;
  let status = 200;
  const range = request.headers.range;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match || (!match[1] && !match[2]) || details.size === 0) {
      response.setHeader('content-range', `bytes */${details.size}`);
      return writeResponse(errorResponse(416, 'invalid-range', '请求的文件范围无效。'), response, request.method === 'HEAD');
    }
    if (!match[1]) start = Math.max(0, details.size - Number(match[2]));
    else { start = Number(match[1]); end = match[2] ? Math.min(end, Number(match[2])) : end; }
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= details.size) {
      response.setHeader('content-range', `bytes */${details.size}`);
      return writeResponse(errorResponse(416, 'invalid-range', '请求的文件范围无效。'), response, request.method === 'HEAD');
    }
    status = 206;
    response.setHeader('content-range', `bytes ${start}-${end}/${details.size}`);
  }
  if (file === join(root,'admin.html')) {
    response.setHeader('Content-Security-Policy', "frame-ancestors 'none'; connect-src 'self'");
    response.setHeader('X-Frame-Options','DENY');
    response.setHeader('Referrer-Policy','no-referrer');
  }
  response.writeHead(status, {
    'content-type': TYPES[extname(file).toLowerCase()] || 'application/octet-stream',
    'content-length': details.size === 0 ? 0 : end - start + 1,
    'accept-ranges': 'bytes', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
  });
  if (request.method === 'HEAD' || details.size === 0) { response.end(); return; }
  const stream = createReadStream(file, { start, end });
  stream.on('error', () => response.destroy());
  response.on('close', () => stream.destroy());
  stream.pipe(response);
}

/** Single-process runtime; all room mutations pass through the same durable API. */
export function createLocalServer({
  dbPath, database, handler, allowLoopbackAlias = false, desktopLyrics = false,
  publicRoot = join(WEB_ROOT, 'public'),
  env: extraEnv = {}, host = '0.0.0.0', port = 4180, eventInterval = 1000, keepaliveInterval = 15_000, diagnosticsDirectory,
} = {}) {
  const canonicalOrigin = publicOrigin(extraEnv.PUBLIC_ORIGIN);
  const directOrigin = publicOrigin(extraEnv.PUBLIC_DIRECT_ORIGIN, 'PUBLIC_DIRECT_ORIGIN');
  if (directOrigin && (!canonicalOrigin || canonicalOrigin.host === directOrigin.host)) throw new Error('Invalid PUBLIC_DIRECT_ORIGIN');
  const musicOrigin = publicOrigin(extraEnv.PUBLIC_MUSIC_ORIGIN, 'PUBLIC_MUSIC_ORIGIN');
  if (musicOrigin && (!canonicalOrigin || [canonicalOrigin.host, directOrigin?.host].includes(musicOrigin.host))) {
    throw new Error('Invalid PUBLIC_MUSIC_ORIGIN');
  }
  const publicHosts = new Map([canonicalOrigin, directOrigin, musicOrigin].filter(Boolean).map(origin => [origin.host, origin]));
  if (allowLoopbackAlias && host === '127.0.0.1' && canonicalOrigin?.hostname === 'localhost') {
    const alias = new URL(canonicalOrigin);
    alias.hostname = '127.0.0.1';
    publicHosts.set(alias.host, alias);
  }
  const homepage = extraEnv.HOMEPAGE || 'local.html';
  if (!['local.html', 'music.html'].includes(homepage)) throw new Error('Invalid HOMEPAGE');
  const localLibrary = createCatalogLibrary(extraEnv.TONGPIN_CATALOG_AUDIO_DIR);
  if (localLibrary) {
    const mediaRoot = realpathSync(extraEnv.TONGPIN_CATALOG_AUDIO_DIR);
    const assets = realpathSync(publicRoot);
    if (!statSync(mediaRoot).isDirectory() || mediaRoot === assets || mediaRoot.startsWith(assets + sep)) {
      throw new TypeError('授权音频库必须是静态资源目录以外的独立目录。');
    }
  }
  const cloudPath = extraEnv.TONGPIN_KUGOU_CLOUD_FILE;
  const cloud = createKugouCloud(cloudPath);
  if (cloud) {
    const config = resolve(cloudPath);
    const assets = realpathSync(publicRoot);
    const parent = realpathSync(dirname(config));
    if (!config.endsWith('.json') || parent === assets || parent.startsWith(assets + sep)) {
      throw new TypeError('酷狗云盘配置需要位于静态目录以外的独立 JSON 文件。');
    }
  }
  const catalogLibrary = withKugouCloud(localLibrary, cloud);
  const catalogProviders = { bodian: searchBodianNode, kugou: cloud?.search };
  handler ??= createHandler({
    ...(hasKugouSDK() && { callKugou, parseKugouCookie }),
    importPlaylist: (input, options) => importPlaylist(input, { ...options, readKugouPlaylistPage }),
    resolveTrack: (track, options) => resolveTrack(track, { ...options, neteaseSongUrl: songUrlV1 }),
    searchTracks: (input, options) => searchTracks(input, { ...options, catalogProviders }),
  });
  const db = database || createWorkerDatabase({ dbPath });
  const sessionCache = extraEnv.SESSION_CACHE || (typeof db.authRevision === 'number'
    ? new SessionCache({ revision: () => db.authRevision }) : null);
  const databasePath = db.path && db.path !== ':memory:' ? db.path : join(WEB_ROOT, '.local', 'tongpin.sqlite');
  const diagnosticLog = extraEnv.CLIENT_DIAGNOSTICS || createDiagnosticLog({ directory: diagnosticsDirectory || join(dirname(databasePath), 'diagnostics') });
  const env = { ...extraEnv, DB: db, SESSION_CACHE: sessionCache, CLIENT_DIAGNOSTICS: diagnosticLog, PRESENCE: extraEnv.PRESENCE || new MemoryPresence(), PLAYLIST_IMPORT_JOBS: typeof handler.startPlaylistImports === 'function' };
  if (catalogLibrary) env.CATALOG_LIBRARY = catalogLibrary;
  const musicEnv = musicOrigin ? { ...env, COOKIE_PATH: '/' } : null;
  const connections = new Set();
  const connectionsBySpace = new Map();
  const pendingSpaces = new Set();
  let sequence = 0;
  let closing = false;
  let activeHandlers = 0;
  let handlersDrained;
  let refreshQueue = Promise.resolve();
  let refreshScheduled = false;
  let refreshEverything = false;
  let maintenance = null;
  let maintenanceAt = 0;

  function removeFromSpace(connection) {
    const listeners = connectionsBySpace.get(connection.space);
    listeners.delete(connection);
    if (!listeners.size) connectionsBySpace.delete(connection.space);
  }

  function registerSpace(connection, space) {
    if (space === connection.space) return;
    if (connection.space !== undefined) removeFromSpace(connection);
    if (!connectionsBySpace.has(space)) connectionsBySpace.set(space, new Set());
    connectionsBySpace.get(space).add(connection);
    connection.space = space;
  }

  function forgetConnection(connection) {
    if (!connections.delete(connection)) return false;
    removeFromSpace(connection);
    return true;
  }

  function disconnect(connection, { force = false } = {}) {
    if (!forgetConnection(connection)) return;
    if (force || connection.response.writableNeedDrain) connection.response.destroy();
    else connection.response.end();
  }

  async function dispatch(request, options) {
    activeHandlers++;
    try {
      const requestEnv = musicEnv && new URL(request.url).origin === musicOrigin.origin ? musicEnv : env;
      return await handler(request, requestEnv, options);
    } finally {
      if (--activeHandlers === 0) handlersDrained?.();
    }
  }

  function snapshot(connection) {
    return dispatch(new Request(connection.snapshotURL, { headers: connection.headers }), { passivePresence: true });
  }

  function readyConnection(connection, time) {
    const { response } = connection;
    if (!connections.has(connection) || response.destroyed) return false;
    // Allow a single large playlist snapshot to drain. Skip intermediate frames
    // for a slow peer and close its socket if it cannot drain for two keepalive periods.
    if (response.writableNeedDrain) {
      if (time - connection.lastSent >= 2 * keepaliveInterval) disconnect(connection, { force: true });
      return false;
    }
    return true;
  }

  function sendSnapshot(connection, { payload, fingerprint, space, failed }) {
    const time = Date.now();
    if (!readyConnection(connection, time)) return;
    const { response } = connection;
    if (failed) {
      response.write(`event: session-error\ndata: ${payload}\n\n`);
      disconnect(connection);
      return;
    }
    registerSpace(connection, space);
    if (fingerprint !== connection.lastSnapshot) {
      connection.lastSnapshot = fingerprint;
      connection.lastSent = time;
      response.write(`id: ${++sequence}\nevent: room\ndata: ${payload}\n\n`);
    } else if (time - connection.lastSent >= keepaliveInterval) {
      connection.lastSent = time;
      response.write(': keepalive\n\n');
    }
  }

  async function refresh(group) {
    const time = Date.now();
    const writable = group.filter(connection => readyConnection(connection, time));
    const [representative] = writable;
    if (!representative) return;
    try {
      const result = await snapshot(representative);
      const body = await result.text();
      const data = JSON.parse(body);
      const payload = /[\r\n]/.test(body) ? JSON.stringify(data) : body;
      const packet = result.ok ? { payload, fingerprint: roomFingerprint(data), space: snapshotSpace(data) }
        : { payload, failed: true };
      for (const connection of writable) sendSnapshot(connection, packet);
    } catch { for (const connection of writable) disconnect(connection); }
  }

  function queueRefresh(space) {
    if (closing || (space === undefined ? !connections.size : !connectionsBySpace.has(space))) return refreshQueue;
    if (space === undefined) {
      refreshEverything = true;
      pendingSpaces.clear();
    } else if (!refreshEverything) pendingSpaces.add(space);
    // Coalesce updates arriving during a pass into one following pass.
    if (refreshScheduled) return refreshQueue;
    refreshScheduled = true;
    refreshQueue = refreshQueue.then(async () => {
      const groups = new Map();
      const collect = listeners => {
        for (const connection of listeners) {
          const group = groups.get(connection.requestKey);
          if (group) group.push(connection);
          else groups.set(connection.requestKey, [connection]);
        }
      };
      if (refreshEverything) collect(connections);
      else for (const id of pendingSpaces) collect(connectionsBySpace.get(id) || []);
      refreshScheduled = false;
      refreshEverything = false;
      pendingSpaces.clear();
      // Only identical credentials, URL, and host share work in a pass.
      for (const group of groups.values()) await refresh(group);
    }).catch(() => {});
    return refreshQueue;
  }

  const timer = setInterval(() => {
    void queueRefresh();
    if (!server.listening || !handler.cleanupPlaybackSpaces || maintenance || Date.now() < maintenanceAt) return;
    maintenanceAt = Date.now() + 30_000;
    maintenance = Promise.resolve().then(() => handler.cleanupPlaybackSpaces(env)).catch(() => {}).finally(() => { maintenance = null; });
  }, Math.max(25, eventInterval));
  timer.unref();

  const captions = desktopLyrics === true ? createDesktopLyrics() : desktopLyrics || null;
  const server = createServer(async (incoming, outgoing) => {
    outgoing.setHeader('x-content-type-options', 'nosniff');
    try {
      const rawPath = incoming.url?.split('?')[0];
      const xenoBridge = isXenoBridgePath(rawPath);
      if (xenoBridge && !directXenoRequest(incoming)) {
        return writeResponse(errorResponse(404, 'bridge-unavailable', '点歌联动未启用。'), outgoing);
      }
      const { url, pathname } = xenoBridge
        ? { url: new URL(incoming.url, 'http://127.0.0.1'), pathname: rawPath }
        : requestURL(incoming, publicHosts);
      if (pathname === '/api/desktop-lyrics') {
        if (!captions || closing || !allowsDesktopLyrics(incoming, server.address())) {
          return writeResponse(errorResponse(403, 'desktop-disabled', '请从本机独听开启桌面歌词。'), outgoing);
        }
        const result = await captions.handle(incoming, readBody, async () => {
          const session = await dispatch(new Request(new URL('/api/session?space=solo', url.origin), {
            headers: { cookie: incoming.headers.cookie },
          }), { passivePresence: true });
          return session.ok && (await session.json()).user && !closing;
        });
        return writeResponse(result, outgoing);
      }
      if (pathname === '/api/room/events') {
        if (incoming.method !== 'GET') return writeResponse(errorResponse(405, 'method-not-allowed', '不支持这个请求。'), outgoing);
        const origin = incoming.headers.origin;
        if ((origin && origin !== url.origin) || incoming.headers['sec-fetch-site'] === 'cross-site') {
          return writeResponse(errorResponse(403, 'origin-mismatch', '请从同频网页连接房间。'), outgoing);
        }
        const headers = new Headers();
        if (incoming.headers.cookie) headers.set('cookie', incoming.headers.cookie);
        const snapshotURL = new URL('/api/room', url.origin);
        snapshotURL.search = url.search;
        const requestKey = JSON.stringify([snapshotURL.href, headers.get('cookie')]);
        const connection = { response: outgoing, snapshotURL, headers, requestKey, lastSnapshot: '', lastSent: Date.now() };
        const initial = await snapshot(connection);
        if (!initial.ok) return writeResponse(initial, outgoing);
        const data = await initial.json();
        if (closing || outgoing.destroyed) { outgoing.end(); return; }
        outgoing.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store, no-transform',
          connection: 'keep-alive', 'x-accel-buffering': 'no',
        });
        outgoing.write(`retry: 1000\nid: ${++sequence}\nevent: room\ndata: ${JSON.stringify(data)}\n\n`);
        connection.lastSnapshot = roomFingerprint(data);
        connections.add(connection);
        registerSpace(connection, snapshotSpace(data));
        outgoing.on('close', () => forgetConnection(connection));
        incoming.on('aborted', () => disconnect(connection));
        void queueRefresh(connection.space);
        return;
      }
      if (pathname.startsWith('/api/')) {
        const controller = new AbortController();
        const cancel = () => { if (!outgoing.writableEnded) controller.abort(); };
        incoming.once('aborted', cancel);
        outgoing.once('close', cancel);
        try {
          const headers = new Headers();
          for (const [name, value] of Object.entries(incoming.headers)) {
            if (Array.isArray(value)) headers.set(name, value.join(', '));
            else if (value !== undefined) headers.set(name, value);
          }
          const diagnosticRequest = pathname === '/api/diagnostics' || pathname === PLAYBACK_FEEDBACK_PATH;
          const noticeWrite = pathname === '/api/admin/notice-upload' || pathname === '/api/admin/publish';
          const bodyLimit = noticeWrite ? NOTICE_BODY_LIMIT : xenoBridge ? 1024 : diagnosticRequest ? MAX_BATCH_BYTES : pathname === '/api/song-recognition' ? CLIP_BYTES : pathname === '/api/profile/avatar' ? 25_000 : BODY_LIMIT;
          const payload = ['GET', 'HEAD'].includes(incoming.method) ? undefined : await readBody(incoming, bodyLimit);
          const request = new Request(url, { method: incoming.method, headers, signal: controller.signal, ...(payload === undefined ? {} : { body: payload }) });
          let changedSpace;
          const result = await dispatch(request, { directXenoBridge: xenoBridge, onPlaybackChange: ({ id }) => { changedSpace = id; } });
          const refreshNeeded = result.ok && ((['/api/room', '/api/room/source-sharing', '/api/spaces', '/api/xeno/request'].includes(pathname) && incoming.method === 'POST') || (pathname === '/api/profile/avatar' && incoming.method === 'PUT') || ['/api/login', '/api/logout'].includes(pathname));
          try {
            if (controller.signal.aborted || outgoing.destroyed) { await result.body?.cancel(); return; }
            await writeResponse(result, outgoing, incoming.method === 'HEAD', /^\/api\/(bilibili|catalog)\/media\//.test(pathname));
            return;
          } finally {
            if (refreshNeeded) void queueRefresh(changedSpace);
          }
        } finally {
          incoming.off('aborted', cancel);
          outgoing.off('close', cancel);
        }
      }
      await staticResponse(pathname, incoming, outgoing, publicRoot, homepage);
    } catch (error) {
      if (outgoing.destroyed || outgoing.writableEnded) return;
      if (outgoing.headersSent) { outgoing.destroy(); return; }
      await writeResponse(error instanceof Response ? error : errorResponse(500, 'local-server-error', '本地服务暂时不可用。'), outgoing);
    }
  });
  server.requestTimeout = 20_000;
  server.headersTimeout = 10_000;
  let closePromise;

  return {
    server, db, env,
    async listen(listenPort = port, listenHost = host) {
      await db.ready;
      if (closing) throw new Error('Server is closing');
      return new Promise((resolveListen, reject) => {
        const failed = error => { server.off('listening', ready); reject(error); };
        const ready = () => {
          server.off('error', failed);
          handler.startPlaylistImports?.(db);
          resolveListen(server.address());
        };
        server.once('error', failed);
        server.once('listening', ready);
        server.listen(listenPort, listenHost);
      });
    },
    close() {
      if (closePromise) return closePromise;
      closing = true;
      captions?.close();
      clearInterval(timer);
      for (const connection of connections) disconnect(connection);
      closePromise = (async () => {
        env.MUSIC_ACCOUNTS?.close?.();
        if (server.listening) await new Promise((resolveClose, reject) => server.close(error => error ? reject(error) : resolveClose()));
        await refreshQueue;
        await maintenance;
        // A disconnected client can release its socket before an accepted API
        // call or initial SSE snapshot has finished using the database.
        if (activeHandlers) await new Promise(resolve => { handlersDrained = resolve; });
        await handler.stopPlaylistImports?.(db);
        if (!extraEnv.CLIENT_DIAGNOSTICS) await diagnosticLog.close();
        sessionCache?.invalidate();
        if (!database) await db.close();
      })();
      return closePromise;
    },
  };
}

function isCommandLineEntry() {
  if (!process.argv[1]) return false;
  try { return import.meta.url === pathToFileURL(realpathSync(resolve(process.argv[1]))).href; }
  catch { return false; }
}

if (isCommandLineEntry()) {
  const args = process.argv.slice(2);
  const option = (name, fallback) => {
    const assigned = args.find(value => value.startsWith(`--${name}=`));
    if (assigned) return assigned.slice(name.length + 3);
    const index = args.indexOf(`--${name}`);
    return index >= 0 ? args[index + 1] : fallback;
  };
  const port = Number(option('port', process.env.PORT || '4180'));
  const host = option('host', process.env.HOST || '0.0.0.0');
  if (!Number.isInteger(port) || port < 0 || port > 65535 || !host) {
    console.error('Usage: node server/local-server.js [--host 0.0.0.0] [--port 4180] [--db path]');
    process.exitCode = 1;
  } else {
    let app;
    try {
      const dbPath = option('db', process.env.TONGPIN_DB_PATH);
      const directory = dbPath && dbPath !== ':memory:' ? join(dirname(resolve(dbPath)), 'music-accounts') : join(WEB_ROOT, '.local/music-accounts');
      const configured = localMusicEnvironment();
      const musicAccounts = createLocalMusicAccounts({ directory, neteaseTransport: configured.NETEASE_LOGIN_TRANSPORT || 'pc',
        browserBridgeEnabled: publicOrigin(configured.PUBLIC_ORIGIN)?.origin === NETEASE_BRIDGE_ORIGIN,
        browserBridgeDirectOrigin: publicOrigin(configured.PUBLIC_DIRECT_ORIGIN, 'PUBLIC_DIRECT_ORIGIN')?.origin });
      app = createLocalServer({ host, port, dbPath, desktopLyrics: args.includes('--desktop-lyrics') && process.platform === 'darwin', env: { ...configured, MUSIC_ACCOUNTS: musicAccounts } });
      const address = await app.listen();
      const displayHost = ['0.0.0.0', '::'].includes(host) ? '127.0.0.1' : host.includes(':') ? `[${host}]` : host;
      console.log(`同频本地服务：http://${displayHost}:${address.port}/（监听 ${host}）`);
      if (['0.0.0.0', '::'].includes(host)) {
        const lanAddresses = new Set(Object.values(networkInterfaces()).flat().filter(network => network && !network.internal && network.family === 'IPv4').map(network => network.address));
        for (const lanAddress of lanAddresses) console.log(`同一网络的设备可打开：http://${lanAddress}:${address.port}/`);
      }
      for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { void app.close().catch(() => { process.exitCode = 1; }); });
    } catch (error) {
      console.error(`本地服务启动失败：${error.code || error.name}`);
      if (error.code === 'PRIVATE_CONFIG_PERMISSIONS') console.error('请将 .local/music.env 权限设为 600，仅供当前用户读取。');
      await app?.close();
      process.exitCode = 1;
    }
  }
}
