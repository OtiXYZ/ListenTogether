import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { pipeline } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { requestURL, staticResponse } from '../server/local-server.js';

const website = new URL('https://music.otisuki.xyz/');
const assets = fileURLToPath(new URL('../public/', import.meta.url));
const readMethods = new Set(['GET', 'HEAD']);
const requestHeaders = ['accept', 'content-type', 'content-length', 'range', 'if-range', 'last-event-id',
  'user-agent', 'accept-language', 'sec-fetch-site', 'x-tongpin-room-network'];
const responseHeaders = ['content-type', 'content-length', 'content-encoding', 'content-range', 'accept-ranges',
  'retry-after', 'etag', 'last-modified', 'x-accel-buffering', 'server-timing'];
const accountCookies = new Set(['tongpin_music_sid', 'tongpin_sid', 'tongpin_client']);

function pick(headers, names) {
  return Object.fromEntries(names.filter(name => headers[name] !== undefined).map(name => [name, headers[name]]));
}

// Keep the website's cookies in this process. The browser receives only random
// references scoped to the preview API, never the live tokens or local DB cookies.
function previewCookies() {
  const entries = new Map();
  function read(request) {
    const cookies = new Map();
    for (const pair of (request.headers.cookie || '').split(';')) {
      const [key, handle] = pair.trim().split('=');
      const entry = entries.get(handle);
      if (entry && key === entry.key && entry.host === request.headers.host && entry.until > Date.now()) {
        cookies.set(key, entry);
      }
    }
    return cookies;
  }
  function update(request, lines) {
    const current = read(request);
    const result = [];
    for (const line of lines) {
      const pair = line.split(';', 1)[0];
      const name = pair.split('=', 1)[0];
      if (!accountCookies.has(name)) continue;
      const key = 'tp_live_' + name;
      const seconds = Number(/;\s*Max-Age=(-?\d+)/i.exec(line)?.[1] ?? 86400);
      const previous = current.get(key);
      if (previous) entries.delete(previous.handle);
      const handle = seconds > 0 && pair !== name + '=' ? randomUUID() : '';
      if (handle) entries.set(handle, { handle, key, pair, host: request.headers.host, until: Date.now() + seconds * 1000 });
      result.push(`${key}=${handle}; Path=/api/; HttpOnly; SameSite=Strict; Max-Age=${handle ? seconds : 0}`);
    }
    for (const [id, entry] of entries) if (entry.until <= Date.now()) entries.delete(id);
    return result;
  }
  return { read, update };
}

function reject(response, status, message) {
  if (response.destroyed || response.writableEnded) return;
  if (response.headersSent) return response.destroy();
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  response.end(JSON.stringify({ error: { code: 'preview-api-error', message } }));
}

export function createLivePreview(port, requestUpstream = httpsRequest) {
  // Resolve the bound port after listen(), including ephemeral test ports.
  const origins = new Map();
  function bindOrigins() {
    const port = server.address().port;
    for (const host of ['localhost', '127.0.0.1']) {
      const base = new URL(`http://${host}:${port}`);
      origins.set(base.host, base);
    }
  }
  const cookies = previewCookies();
  function proxy(request, response, url) {
    const { origin, 'sec-fetch-site': site } = request.headers;
    if ((site && site !== 'same-origin' && site !== 'none') || (origin && origin !== url.origin)
        || (!readMethods.has(request.method) && !origin)) {
      return reject(response, 403, '请从同频预览页发起请求。');
    }
    const headers = pick(request.headers, requestHeaders);
    if (origin) headers.origin = website.origin;
    const pairs = [...cookies.read(request).values()].map(entry => entry.pair);
    if (pairs.length) headers.cookie = pairs.join('; ');

    // Forward exactly once. A failed write must never be repeated or silently
    // applied to an isolated room. Preserve streaming for SSE and range reads.
    const upstream = requestUpstream(website, {
      path: url.pathname + url.search, method: request.method, headers,
    }, incoming => {
      const status = incoming.statusCode;
      if (status >= 300 && status < 400 && status !== 304) {
        incoming.resume();
        return reject(response, 502, '正式站返回了意外跳转。');
      }
      const output = pick(incoming.headers, responseHeaders);
      const session = cookies.update(request, incoming.headers['set-cookie'] || []);
      if (session.length) output['set-cookie'] = session;
      response.writeHead(status, { ...output, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      response.flushHeaders();
      pipeline(incoming, response, () => upstream.destroy());
    });
    upstream.setTimeout(90000, () => upstream.destroy());
    upstream.on('error', () => reject(response, 502, '连接同频正式站失败，请检查网络后重试。'));
    response.on('close', () => upstream.destroy());
    request.on('aborted', () => upstream.destroy());
    request.pipe(upstream);
  }
  const server = createServer(async (request, response) => {
    try {
      const { url, pathname } = requestURL(request, origins);
      response.setHeader('x-tongpin-preview', 'live');
      response.setHeader('referrer-policy', 'same-origin');
      response.setHeader('x-frame-options', 'SAMEORIGIN');
      if (pathname.startsWith('/api/')) {
        if (!url.pathname.startsWith('/api/') || pathname.startsWith('/api/xeno/')) {
          return reject(response, 404, '无效的接口地址。');
        }
        return proxy(request, response, url);
      }
      await staticResponse(pathname, request, response, assets, 'music.html');
    } catch (error) {
      reject(response, error instanceof Response ? error.status : 500, '预览请求失败。');
    }
  });
  return {
    server,
    listen: () => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        server.off('error', reject);
        bindOrigins();
        resolve(server.address());
      });
    }),
    close: () => new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    }),
  };
}
