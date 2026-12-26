// Local-only full UI playback fixture. No credentials, music services or preview DB.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export async function browserFor(engine = 'chromium') {
  const location = process.env.TONGPIN_PLAYWRIGHT;
  const { chromium, webkit } = await (location ? import(pathToFileURL(location)) :
    import('playwright').catch(() => import(pathToFileURL(join(homedir(),
      '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs')))));
  if (engine === 'webkit') return webkit.launch();
  const executablePath = process.env.TONGPIN_CHROME || (process.platform === 'darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : undefined);
  return chromium.launch({ executablePath, args: ['--mute-audio', '--disable-background-networking',
    '--autoplay-policy=no-user-gesture-required', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : [])] });
}

export function createWave(duration, frequency, sampleRate = 8000) {
  const frames = Math.round(sampleRate * duration);
  const wave = Buffer.alloc(44 + 2 * frames);
  wave.write('RIFF'); wave.writeUInt32LE(wave.length - 8, 4); wave.write('WAVEfmt ', 8);
  wave.writeUInt32LE(16, 16); wave.writeUInt16LE(1, 20); wave.writeUInt16LE(1, 22);
  wave.writeUInt32LE(sampleRate, 24); wave.writeUInt32LE(sampleRate * 2, 28); wave.writeUInt16LE(2, 32);
  wave.writeUInt16LE(16, 34); wave.write('data', 36); wave.writeUInt32LE(wave.length - 44, 40);
  for (let i = 0; i < frames; i++) {
    const t = i / sampleRate;
    wave.writeInt16LE(Math.round(180 * Math.sin(2 * Math.PI * t * frequency) * (0.9 - t % .5)), 44 + i * 2);
  }
  return wave;
}

// The default 8 kHz stream keeps endurance and low-bandwidth comparisons unchanged.
export async function testAudio(seconds, mode) {
  if (!mode || mode === 'wav') return undefined;
  if (mode === 'wav44') {
    return { tones: [220, 262, 330, 392].map(hz => createWave(seconds, hz, 44100)),
      mime: 'audio/wav', format: 'WAV', bitrate: 44100 * 16 };
  }
  assert.equal(mode, 'aac', 'Use wav, wav44 or aac for the listening fixture');
  const dir = await mkdtemp(join(tmpdir(), 'tongpin-continuity-'));
  const tones = [];
  try {
    for (const hz of [220, 262, 330, 392]) {
      const input = join(dir, hz + '.wav'), output = join(dir, hz + '.m4a');
      await writeFile(input, createWave(seconds, hz, 44100));
      execFileSync('/usr/bin/afconvert', ['-f', 'm4af', '-d', 'aac', input, output]);
      tones.push(await readFile(output));
    }
    return { tones, mime: 'audio/mp4', format: 'AAC', bitrate: Math.round(tones[0].length * 8 / seconds) };
  } finally { await rm(dir, { recursive: true, force: true }); }
}

// WebKit probes the media with byte ranges before reporting its duration.
export async function fulfillAudio(route, wave, contentType = 'audio/wav') {
  const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range || '');
  const offset = Number(range?.[1] || 0);
  const end = range?.[2] ? Math.min(wave.length - 1, Number(range[2])) : wave.length - 1;
  if (offset > end) return route.fulfill({ status: 416 });
  await route.fulfill({ status: range ? 206 : 200, contentType, body: wave.subarray(offset, end + 1),
    headers: { 'access-control-allow-origin': '*', 'accept-ranges': 'bytes', 'content-length': String(end + 1 - offset),
      ...(range ? { 'content-range': `bytes ${offset}-${end}/${wave.length}` } : {}) } });
}

export async function fixture({ source, duration = 220, count = 20, dbPath = ':memory:', port = 0, platform = 'bilibili', encoding,
  resolveFault, streamFault, requestHook, onDiagnostics, loadBilibiliLink, homeCharts = async () => [] } = {}) {
  const root = resolve(source || '.');
  const load = file => import(pathToFileURL(join(root, file)));
  const { createHandler } = await load('server/api.js');
  const { createLocalServer } = await load('server/local-server.js');
  const { fetchArtwork } = await load('server/music-providers.js');
  // A fresh account receives editorial recommendations even with charts
  // disabled. Their cover proxy runs in Node, outside Playwright routing.
  // Keep URL validation and scoped access, and serve only local test images.
  const previews = ['classic', 'folia-cadenza', 'folia-cappella', 'folia-claddagh', 'folia-diorama', 'folia-fume'];
  const artwork = (track, options) => fetchArtwork(track, { ...options, fetchImpl: async () => {
    if (!track.cover) return Response.json({ code: 200, songs: [] });
    const pos = Number(track.sourceId?.slice(-5)) % previews.length || 0;
    const image = await readFile(join(root, 'public/playback-previews', previews[pos] + '.webp'));
    return new Response(image, { headers: { 'content-type': 'image/webp' } });
  } });
  const tracks = Array.from({ length: count }, (_, i) => {
    const sourceId = (platform === 'bilibili' ? 'BV19test' : '9854') + String(i).padStart(4, '0');
    return { id: platform + ':' + sourceId, platform, sourceId, title: '连续播放 ' + (i + 1), artist: '测试音轨', duration };
  });
  const media = new Map();
  const attempts = Array(count).fill(0);
  const handler = createHandler({
    requireAccountPassword: true, fetchArtwork: artwork,
    loadBilibiliLink,
    loadBilibiliTrack: async sourceId => tracks.find(track => track.sourceId === sourceId),
    homeCharts, homeDaily: async () => ({ status: 'ready', tracks: [] }),
    similarTracks: async () => [], fetchLyrics: async () => ({ lrc: '[00:00]连续播放验证' }),
    searchTracks: async () => ({ tracks, platforms: [{ platform, state: 'ok', total: tracks.length }] }),
    importPlaylist: async () => ({
      platform, id: '48101', title: '菜单验证歌单', tracks, total: tracks.length, partial: false,
    }),
    resolveTrack: async (track, options) => {
      const index = tracks.findIndex(candidate => candidate.id === track.id);
      assert.ok(index >= 0);
      const attempt = ++attempts[index];
      await resolveFault?.({ index, attempt, options });
      return { kind: 'full', url: `https://audio.example.invalid/${index}/${attempt}`,
        expiresAt: Date.now() + 360_000, quality: { level: 'standard', format: encoding?.format || 'WAV',
          bitrate: encoding?.bitrate || 128000, lossless: false } };
    },
    fetchBilibiliAudio: async (item, request) => {
      const [, index, attempt] = new URL(item.url).pathname.split('/').map(Number);
      const tone = index % 4;
      if (!media.has(tone)) media.set(tone, encoding?.tones?.[tone] ?? encoding?.bytes ?? createWave(duration, [220, 262, 330, 392][tone]));
      const wave = media.get(tone);
      const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.get('range') || '');
      const start = Number(range?.[1] || 0);
      const end = range?.[2] ? Math.min(wave.length - 1, Number(range[2])) : wave.length - 1;
      if (start > end) return new Response(null, { status: 416 });
      const headers = { 'content-type': encoding?.mime || 'audio/wav', 'accept-ranges': 'bytes', 'content-length': String(end - start + 1),
        ...(range ? { 'content-range': `bytes ${start}-${end}/${wave.length}` } : {}) };
      const body = wave.subarray(start, end + 1);
      return await streamFault?.({ index, attempt, request, headers, body, start }) ??
        new Response(body, { status: range ? 206 : 200, headers });
    },
  });
  const app = createLocalServer({ dbPath, host: '127.0.0.1', port, handler, publicRoot: join(root, 'public'),
    env: { HOMEPAGE: 'music.html', COOKIE_PATH: '/', CLIENT_DIAGNOSTICS: {
      // Keep test identities, sessions and batch identifiers out of receipts.
      write: ({ events }) => onDiagnostics?.(events),
    } } });
  // Expose the real module's live bindings only on this ephemeral loopback server.
  const appJS = await readFile(join(root, 'public/app.js'), 'utf8');
  const [serve] = app.server.listeners('request');
  app.server.removeListener('request', serve);
  app.server.on('request', (request, response) => {
    if (request.url.split('?')[0] === '/app.js') {
      response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
      return response.end(appJS + '\nwindow.listeningQA = () => ({store, audio, state, audioStatus, webMedia, sleepTimer});\n');
    }
    if (requestHook?.(request, response, serve)) return;
    void serve(request, response);
  });
  const origin = 'http://127.0.0.1:' + (await app.listen()).port;
  const password = randomUUID();
  async function open(browser, name, material, { register = true, viewport, keepReport = false, ...options } = {}) {
    const context = await browser.newContext({ viewport: viewport || { width: 390, height: 814 }, ...options });
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    await context.route(url => url.origin !== origin, route => route.abort());
    if (platform === 'netease') {
      // Exercise the ordinary HTTPS preloader without contacting a provider.
      await context.route(url => url.origin === 'https://audio.example.invalid', async route => {
        const index = Number(new URL(route.request().url()).pathname.split('/')[1]);
        const wave = encoding?.tones?.[index % 4] ?? encoding?.bytes ?? createWave(duration, [220, 262, 330, 392][index % 4]);
        await fulfillAudio(route, wave, encoding?.mime);
      });
    }
    await page.addInitScript(theme => {
      // Folia creates same-origin iframes. Don't reset a user's live settings
      // on a theme switch, a reload or when opening the full-screen player.
      if (window !== window.top || localStorage.getItem('tongpin-interface')) return;
      localStorage.setItem('tongpin-interface', JSON.stringify({ material: theme }));
      localStorage.setItem('tongpin-theme', 'blue');
    }, material);
    if (register) {
      const response = await context.request.post(origin + '/api/register?space=solo', {
        headers: { origin }, data: { username: name, password, confirmPassword: password } });
      if (response.status() !== 200) throw Error("Registration " + (await response.json()).error?.code);
    }
    await page.goto(origin + '/music.html');
    const consent = page.locator('[data-usage=accept]');
    if (await consent.isVisible()) await consent.click();
    await page.locator('#login-form, body.session-active').first().waitFor();
    if (await page.locator('#login-form').isVisible()) {
      await page.locator('#username').fill(name);
      await page.locator('#account-password').fill(password);
      await page.locator('#login-form button[type=submit]').click();
    }
    await page.waitForFunction(() => window.listeningQA?.().audio?.audio && document.querySelector('body.session-active'));
    const report = page.locator('dialog.update-report[open]');
    if (!keepReport && await report.isVisible()) {
      await report.locator('footer button').click();
      await report.waitFor({ state: 'hidden' });
    }
    if (material === 'glass') await page.waitForFunction(() => document.documentElement.hasAttribute('data-tongpin-glass'));
    return page;
  }
  return { app, origin, tracks, attempts, open };
}

export async function joinPair(host, guest) {
  const code = randomUUID().slice(0, 12);
  for (const [page, action] of [[host, 'create'], [guest, 'join']]) {
    await page.locator('.ms-tabs [data-ms-tab="room"]').click();
    await page.locator(`[data-ms-action="lobby-${action}"]`).click();
    const form = page.locator(`[data-listening-room-form="${action}"]`);
    if (action === 'create') await form.locator('[name="name"]').fill('连续播放测试');
    await form.locator('[name=code]').fill(code);
    await form.locator('[type=submit]').click();
    await page.locator('.ms-room-header').waitFor();
  }
}

export async function queue(page, count = 20, platform = 'bilibili') {
  return page.evaluate(async ([n, platform]) => {
    const { store } = window.listeningQA();
    const { tracks } = await store.searchTracks('fixture', { platform });
    if (n > tracks.length) throw Error('Insufficient fixture tracks');
    for (const item of tracks.slice(0, n)) await store.addTrack(item.id);
    return store.getState().queue.length;
  }, [count, platform]);
}

export async function start(page) {
  await page.evaluate(async () => {
    const { store } = window.listeningQA();
    if (!store.getState().playing) await store.togglePlay();
  });
}

export async function playing(page, index = 0, timeout = 12000) {
  return page.waitForFunction(i => {
    const { audio, store } = window.listeningQA();
    const a = audio.audio;
    return !a.paused && a.currentTime > .1 && a.readyState >= 3 && !a.muted &&
      store.getPlaybackState().currentId?.endsWith(String(i).padStart(4, '0'));
  }, index, { timeout });
}
