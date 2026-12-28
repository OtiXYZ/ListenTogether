import { mkdirSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createLocalServer, localMusicEnvironment } from '../server/local-server.js';
import { createLivePreview } from './live-preview.mjs';
import { createLocalMusicAccounts } from '../server/music-account-service.js';
import { hasKugouSDK } from '../server/kugou-sdk-node.js';

const directory = fileURLToPath(new URL('../.local/shared-preview/', import.meta.url));

export const phoneFrameCSS = `
  body.phone iframe {
    display: block;
    width: min(402px, calc(100% - 32px));
    height: min(864px, calc(100% - 32px));
    border: 0;
    border-radius: 34px;
    outline: 1px solid #ffffff38;
    outline-offset: -1px;
    box-shadow: 0 0 0 5px #242429, 0 0 0 6px #57575e, 0 14px 36px #0006;
  }`;

function createIsolatedPreview(port, dbPath) {
  if (dbPath === ':memory:') throw new Error('共享预览需要持久化数据库');
  if (!hasKugouSDK()) throw new Error('请先运行 npm ci --prefix tools/kugou-cloud --ignore-scripts');
  const data = dirname(resolve(dbPath));
  mkdirSync(data, { recursive: true, mode: 0o700 });
  const configured = localMusicEnvironment({ configPath: join(directory, 'music.env'), environment: {} });
  return createLocalServer({
    dbPath, host: '127.0.0.1', port, allowLoopbackAlias: true,
    env: {
      ...configured,
      // Reserve legacy library owners even though passwordless entry is disabled.
      ALLOWED_USERNAMES: ['主题预览', 'test', configured.ALLOWED_USERNAMES].filter(Boolean).join(','),
      PUBLIC_ORIGIN: `http://localhost:${port}`,
      PUBLIC_DIRECT_ORIGIN: '', PUBLIC_MUSIC_ORIGIN: '',
      HOMEPAGE: 'music.html', COOKIE_PATH: '/',
      SESSION_COOKIE_NAME: 'tongpin_preview_account_sid',
      MUSIC_ACCOUNTS: createLocalMusicAccounts({
        directory: join(data, 'music-accounts'),
        neteaseTransport: configured.NETEASE_LOGIN_TRANSPORT || 'pc',
        browserBridgeEnabled: false,
      }),
    },
  });
}

export function createPreview({
  isolated = false,
  port = Number(process.env.TONGPIN_PREVIEW_PORT ?? (isolated ? 4182 : 4181)),
  dbPath = process.env.TONGPIN_PREVIEW_DATABASE,
} = {}) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('预览端口无效');
  if (isolated && port === 4181) throw new Error('4181 专用于正式站联调，请另选测试端口');
  if (!isolated && dbPath) throw new Error('使用测试数据库请显式指定 --isolated');
  const app = isolated
    ? createIsolatedPreview(port, dbPath || join(directory, 'data/room.sqlite'))
    : createLivePreview(port);
  const [serve] = app.server.listeners('request');
  app.server.off('request', serve);
  app.server.on('request', (request, response) => {
    if (request.url?.split('?')[0] !== '/phone') return serve(request, response);
    if (![`localhost:${port}`, `127.0.0.1:${port}`].includes(request.headers.host)) {
      response.writeHead(400).end();
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    response.end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8">
      <meta name="viewport" content="width=device-width,initial-scale=1"><title>同频 · 手机预览</title>
      <style>body{margin:0;background:#101014;display:grid;height:100dvh;place-items:center}
      ${phoneFrameCSS}</style><body class="phone">
      <iframe title="同频" src="/music.html" allow="autoplay;fullscreen;clipboard-write"></iframe></html>`);
  });
  return app;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const isolated = process.argv.includes('--isolated');
  const app = createPreview({ isolated });
  try {
    const address = await app.listen();
    console.log(`同频预览 http://localhost:${address.port}/ · ${isolated ? '隔离测试库' : '正式站账号，操作同步线上'}`);
  } catch (error) {
    await app.close();
    throw error;
  }
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => void app.close());
  }
}
