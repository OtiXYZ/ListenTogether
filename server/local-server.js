import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { networkInterfaces } from 'node:os';
import { createReadStream, readFileSync, statSync, realpathSync } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';
import { createHandler, isXenoBridgePath } from './api.js';
import { createWorkerDatabase } from './local-db.js';
import { createLocalMusicAccounts } from './music-account-service.js';
import { NETEASE_BRIDGE_ORIGIN } from './netease-browser-bridge.js';
import { resolveTrack } from './music-providers.js';
import { songUrlV1 } from './netease-enhanced-protocol.js';
import { MemoryPresence } from './memory-presence.js';
import { SessionCache } from './session-cache.js';
import { createDiagnosticLog } from './diagnostic-log.js';
import { MAX_BATCH_BYTES, PLAYBACK_FEEDBACK_PATH } from './client-diagnostics.js';

const WEB_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const PRIVATE_CONFIG_KEYS = ['ALLOWED_USERNAMES', 'NETEASE_MUSIC_COOKIE', 'QQ_MUSIC_COOKIE', 'NETEASE_LOGIN_TRANSPORT', 'PUBLIC_ORIGIN', 'PUBLIC_DIRECT_ORIGIN', 'COOKIE_PATH', 'SESSION_COOKIE_NAME', 'HOMEPAGE', 'ROOM_ENTRY_CODE', 'ROOM_ACCESS_SIGNING_KEY', 'LISTEN_TOGETHER_XENO_TOKEN'];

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
  // An explicitly empty room code is a configuration error, not an open room.
  return Object.fromEntries(PRIVATE_CONFIG_KEYS.map(key => [key, environment[key] ?? configured[key]])
    .filter(([key, value]) => typeof value === 'string' && (value || key === 'ROOM_ENTRY_CODE' || key === 'ROOM_ACCESS_SIGNING_KEY')));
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

function errorResponse(status, code, message) {
  return new Response(JSON.stringify({ error: { code, message } }), {
    status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

async function writeResponse(response, outgoing, head = false, stream = false) {
  outgoing.statusCode = response.status;
  for (const [name, value] of response.headers) outgoing.setHeader(name, value);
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
  const protocols = key === 'PUBLIC_DIRECT_ORIGIN' ? ['https:'] : ['http:', 'https:'];
  if (!protocols.includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw invalid();
  if (key === 'PUBLIC_DIRECT_ORIGIN' && value !== url.origin && value !== `${url.origin}/`) throw invalid();
  return url;
}

function requestURL(request, publicHosts) {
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
  // The public scheme and host come from operator configuration. nginx strips
  // /music/ and sets Host before reaching the loopback service.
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

async function staticResponse(pathname, request, response, publicRoot, homepage) {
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
  dbPath, database, handler = createHandler({ resolveTrack: (track, options) => resolveTrack(track, { ...options, neteaseSongUrl: songUrlV1 }) }),
  publicRoot = join(WEB_ROOT, 'public'),
  env: extraEnv = {}, host = '0.0.0.0', port = 4180, eventInterval = 1000, keepaliveInterval = 15_000, diagnosticsDirectory,
} = {}) {
  const canonicalOrigin = publicOrigin(extraEnv.PUBLIC_ORIGIN);
  const directOrigin = publicOrigin(extraEnv.PUBLIC_DIRECT_ORIGIN, 'PUBLIC_DIRECT_ORIGIN');
  if (directOrigin && (!canonicalOrigin || canonicalOrigin.host === directOrigin.host)) throw new Error('Invalid PUBLIC_DIRECT_ORIGIN');
  const publicHosts = new Map([canonicalOrigin, directOrigin].filter(Boolean).map(origin => [origin.host, origin]));
  const homepage = extraEnv.HOMEPAGE || 'local.html';
  if (!['local.html', 'music.html'].includes(homepage)) throw new Error('Invalid HOMEPAGE');
  const db = database || createWorkerDatabase({ dbPath });
  const sessionCache = extraEnv.SESSION_CACHE || (typeof db.authRevision === 'number'
    ? new SessionCache({ revision: () => db.authRevision }) : null);
  const databasePath = db.path && db.path !== ':memory:' ? db.path : join(WEB_ROOT, '.local', 'tongpin.sqlite');
  const diagnosticLog = extraEnv.CLIENT_DIAGNOSTICS || createDiagnosticLog({ directory: diagnosticsDirectory || join(dirname(databasePath), 'diagnostics') });
  const env = { ...extraEnv, DB: db, SESSION_CACHE: sessionCache, CLIENT_DIAGNOSTICS: diagnosticLog, PRESENCE: extraEnv.PRESENCE || new MemoryPresence(), PLAYLIST_IMPORT_JOBS: typeof handler.startPlaylistImports === 'function' };
  const connections = new Set();
  let sequence = 0;
  let closing = false;
  let refreshQueue = Promise.resolve();
  let refreshScheduled = false;

  function disconnect(connection) {
    if (!connections.delete(connection)) return;
    connection.response.end();
  }

  async function snapshot(connection) {
    return handler(new Request(new URL('/api/room', connection.origin), { headers: connection.headers }), env);
  }

  async function refresh(connection, force = false) {
    if (!connections.has(connection) || connection.response.destroyed) return;
    try {
      const result = await snapshot(connection);
      if (!result.ok) {
        // Expose only the original public error; cookies and session identifiers stay server-side.
        const error = await result.json();
        connection.response.write(`event: session-error\ndata: ${JSON.stringify(error)}\n\n`);
        disconnect(connection);
        return;
      }
      const data = await result.json();
      const fingerprint = JSON.stringify(data.room);
      if (force || fingerprint !== connection.lastSnapshot) {
        connection.lastSnapshot = fingerprint;
        connection.lastSent = Date.now();
        connection.response.write(`id: ${++sequence}\nevent: room\ndata: ${JSON.stringify(data)}\n\n`);
      } else if (Date.now() - connection.lastSent >= keepaliveInterval) {
        connection.lastSent = Date.now();
        connection.response.write(': keepalive\n\n');
      }
      if (connection.response.writableLength > 256 * 1024) disconnect(connection);
    } catch { disconnect(connection); }
  }

  function refreshAll() {
    // Serialize and coalesce passes. A slow disk can leave at most one trailing
    // pass queued, rather than accumulating a fresh pass on every timer tick.
    if (refreshScheduled) return refreshQueue;
    refreshScheduled = true;
    refreshQueue = refreshQueue.then(async () => {
      refreshScheduled = false;
      for (const connection of connections) await refresh(connection);
    }).catch(() => {});
    return refreshQueue;
  }

  const timer = setInterval(() => { if (connections.size) void refreshAll(); }, Math.max(25, eventInterval));
  timer.unref();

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
      if (pathname === '/api/room/events') {
        if (incoming.method !== 'GET') return writeResponse(errorResponse(405, 'method-not-allowed', '不支持这个请求。'), outgoing);
        const origin = incoming.headers.origin;
        if ((origin && origin !== url.origin) || incoming.headers['sec-fetch-site'] === 'cross-site') {
          return writeResponse(errorResponse(403, 'origin-mismatch', '请从同频网页连接房间。'), outgoing);
        }
        const headers = new Headers();
        if (incoming.headers.cookie) headers.set('cookie', incoming.headers.cookie);
        const connection = { response: outgoing, origin: url.origin, headers, lastSnapshot: '', lastSent: Date.now() };
        const initial = await snapshot(connection);
        if (!initial.ok) return writeResponse(initial, outgoing);
        const data = await initial.json();
        if (closing || outgoing.destroyed) { outgoing.end(); return; }
        outgoing.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store, no-transform',
          connection: 'keep-alive', 'x-accel-buffering': 'no',
        });
        outgoing.write(`retry: 1000\nid: ${++sequence}\nevent: room\ndata: ${JSON.stringify(data)}\n\n`);
        connection.lastSnapshot = JSON.stringify(data.room);
        connections.add(connection);
        outgoing.on('close', () => connections.delete(connection));
        incoming.on('aborted', () => disconnect(connection));
        void refreshAll();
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
          const bodyLimit = xenoBridge ? 1024 : diagnosticRequest ? MAX_BATCH_BYTES : pathname === '/api/profile/avatar' ? 25_000 : BODY_LIMIT;
          const payload = ['GET', 'HEAD'].includes(incoming.method) ? undefined : await readBody(incoming, bodyLimit);
          const request = new Request(url, { method: incoming.method, headers, signal: controller.signal, ...(payload === undefined ? {} : { body: payload }) });
          const result = await handler(request, env, { directXenoBridge: xenoBridge });
          if (controller.signal.aborted || outgoing.destroyed) { await result.body?.cancel(); return; }
          const refreshNeeded = result.ok && ((['/api/room', '/api/xeno/request'].includes(pathname) && incoming.method === 'POST') || (pathname === '/api/profile/avatar' && incoming.method === 'PUT') || ['/api/login', '/api/logout'].includes(pathname));
          await writeResponse(result, outgoing, incoming.method === 'HEAD', pathname.startsWith('/api/bilibili/media/'));
          if (refreshNeeded) await refreshAll();
          return;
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
      clearInterval(timer);
      for (const connection of connections) disconnect(connection);
      closePromise = (async () => {
        env.MUSIC_ACCOUNTS?.close?.();
        if (server.listening) await new Promise((resolveClose, reject) => server.close(error => error ? reject(error) : resolveClose()));
        await refreshQueue;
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
      app = createLocalServer({ host, port, dbPath, env: { ...configured, MUSIC_ACCOUNTS: musicAccounts } });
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
