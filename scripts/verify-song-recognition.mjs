// Run under the feature wave's exclusive heavy-task lock. All network is local.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { browserFor, fixture } from './qa/listening-fixture.mjs';

const dir = process.argv[2];
assert.ok(dir);
const providerCalls = [];
const errors = [];
const external = [];
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  if (new URL(url.url || url).hostname === '127.0.0.1') return originalFetch(url, opts);
  external.push('blocked');
  throw new Error('Offline test');
};
const lab = await fixture({
  source: process.cwd(), platform: 'netease', count: 3, duration: 12,
  recognitionFetch: async (url, { body }) => {
    assert.equal(url, 'https://api.audd.io/');
    const bytes = Buffer.from(await body.get('file').arrayBuffer());
    assert.ok([128044, 256044].includes(bytes.length));
    assert.ok(bytes.subarray(44).some(x => x));
    providerCalls.push(bytes.length);
    if (providerCalls.length <= 2) return Response.json({ status: 'success', result: null });
    return Response.json({ status: 'success', result: { title: '连续播放 1', artist: '测试音轨' } });
  },
});
lab.tracks[1] = { ...lab.tracks[0], id: 'qq:test100', platform: 'qq', sourceId: 'test100' };

let browser, page;
const shot = async name => {
  await page.waitForTimeout(410);
  await page.screenshot({ path: join(dir, name + '.png'), scale: 'css' });
};
const modal = () => page.locator('.song-recognition[open]');
const waitStatus = async text => modal().locator('[role=status]').filter({ hasText: text }).waitFor();
const action = () => modal().locator('.primary');
async function enter() {
  await page.locator('#song-recognition-open').click();
  await modal().waitFor();
}
async function record() {
  await action().click();
  await waitStatus('正在听');
}
async function close() {
  await page.keyboard.press('Escape');
  await modal().waitFor({ state: 'detached' });
  await page.waitForFunction(() => testTracks.every(track => track.readyState === 'ended'));
}

try {
  browser = await browserFor('chromium');
  page = await lab.open(browser, '识曲测试', 'classic', { viewport: { width: 390, height: 844 }, hasTouch: true });
  page.setDefaultTimeout(15000);
  page.on('pageerror', e => {
    errors.push(e.name);
    console.error(e.name, e.stack?.split('\n').slice(1, 4).map(line => line.replace(/https?:\/\/[^/]+/g, '')).join(' '));
  });
  page.on('request', req => {
    if (req.url().includes('/api/search?')) console.log('search', new URL(req.url()).searchParams.get('q'));
  });
  await page.evaluate(() => {
    window.testTracks = [];
    window.posts = window.grants = 0;
    // Never call the browser's permission API. This source only feeds a synthetic stream.
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async options => {
      ++window.grants;
      if (window.mode === 'denied') throw new DOMException('blocked', 'NotAllowedError');
      const context = new AudioContext({ sampleRate: 16000 });
      const sink = context.createMediaStreamDestination();
      const samples = context.createBuffer(1, 16000, 16000);
      const channel = samples.getChannelData(0);
      for (let i = 0; i < channel.length; i += 401) channel[i] = 0.12;
      const source = context.createBufferSource();
      source.buffer = samples;
      source.loop = true;
      source.connect(sink);
      source.start();
      await context.resume();
      const track = sink.stream.getAudioTracks()[0];
      testTracks.push(track);
      window.listeningAt = performance.now();
      const stop = track.stop.bind(track);
      track.stop = () => { window.stoppedAt = performance.now(); stop(); void context.close(); };
      if (window.mode === 'pending') await new Promise(resolve => { window.grant = resolve; });
      return sink.stream;
    } });
    const original = window.fetch;
    window.fetch = (path, options) => {
      if (String(path).includes('/api/song-recognition') && options?.method === 'POST') {
        ++window.posts;
        window.uploadedAt = performance.now();
        if (window.mode === 'service-error') return Response.json({ error: { message: '识曲服务暂时不可用，请稍后重试。' } }, { status: 502 });
        if (window.mode === 'pending-upload') return new Promise((resolve, reject) => {
          options.signal.addEventListener('abort', () => {
            window.clientAborted = true;
            reject(options.signal.reason);
          }, { once: true });
        });
      }
      return original(path, options);
    };
  });
  await page.locator('.listening-search:visible').first().click();
  await enter();
  await waitStatus('尚未配置');
  assert.equal(await action().isVisible(), false);
  await modal().locator('.icon-button svg.icon').waitFor();
  await shot('00-disabled');
  await modal().getByRole('button', { name: '返回搜索' }).click();
  await modal().waitFor({ state: 'detached' });
  await page.locator('#song-search').waitFor();
  lab.app.env.AUDD_API_TOKEN = 'fixture-only';
  await enter();
  await action().waitFor();
  assert.equal(await page.evaluate(() => grants), 0);
  await shot('01-consent');
  await page.evaluate(() => { window.mode = 'denied'; });
  await action().click();
  await waitStatus('权限被拒绝');
  await shot('01-denied');
  await action().click();
  await action().waitFor();
  await page.evaluate(() => { window.mode = 'pending'; });
  await action().click();
  await page.waitForFunction(() => typeof window.grant === 'function');
  await modal().locator('.outline').click();
  await page.evaluate(() => window.grant());
  await modal().waitFor({ state: 'detached' });
  await page.waitForFunction(() => testTracks.every(track => track.readyState === 'ended'));
  console.log('PASS disabled, no automatic grant, denied, retry, late grant released');

  await page.evaluate(() => { window.mode = 'live'; });
  await enter();
  await record();
  await shot('02-recording');
  await close();
  await enter();
  await record();
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
    delete document.hidden;
  });
  await modal().waitFor({ state: 'detached' });
  await page.waitForFunction(() => testTracks.every(track => track.readyState === 'ended'));
  assert.equal(await page.evaluate(() => posts), 0);
  console.log('PASS Esc and background release without upload');

  await enter();
  await record();
  await waitStatus('没有匹配');
  assert.deepEqual(providerCalls, [128044, 256044]);
  assert.equal(await page.evaluate(() => testTracks.every(track => track.readyState === 'ended')), true);
  await shot('03-no-match');
  await page.evaluate(() => { window.mode = 'service-error'; });
  await action().click();
  await record();
  await waitStatus('识别失败');
  assert.equal(await page.evaluate(() => testTracks.every(track => track.readyState === 'ended')), true);
  await shot('03-error');
  await page.evaluate(() => { window.mode = 'live'; });
  await action().click();
  await record();
  await waitStatus('连续播放 1');
  assert.deepEqual(providerCalls, [128044, 256044, 128044]);
  const timing = await page.evaluate(() => ({
    released: testTracks.every(track => track.readyState === 'ended'),
    sent: Math.round(uploadedAt - listeningAt), stopped: Math.round(stoppedAt - listeningAt), requests: posts,
  }));
  assert.ok(timing.released && timing.stopped >= 3700 && timing.stopped < 7500 && timing.requests === 4);
  console.log('PASS one click, first match stops early, fallback only on no match', timing);
  await shot('04-match');
  await action().click();
  const row = page.locator('#search-results .search-result').first();
  await row.waitFor();
  assert.equal(await page.locator('#song-search').inputValue(), '连续播放 1 测试音轨');
  await row.locator('[data-action=like]').click();
  await row.locator('[data-action=like][aria-pressed=true]').waitFor();
  for (const [width, height] of [[320, 568], [390, 844], [1280, 820]]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(400);
    const overflow = await page.locator('#search-dialog').evaluate(d => d.scrollWidth - d.clientWidth);
    assert.ok(overflow <= 1);
    await shot('05-results-' + width);
  }
  await page.evaluate(() => {
    localStorage.setItem('tongpin-theme', 'night');
    window.dispatchEvent(new StorageEvent('storage', { key: 'tongpin-theme', newValue: 'night', storageArea: localStorage }));
    localStorage.setItem('tongpin-interface', JSON.stringify({ material: 'glass' }));
    window.dispatchEvent(new StorageEvent('storage', {
      key: 'tongpin-interface', newValue: localStorage.getItem('tongpin-interface'), storageArea: localStorage,
    }));
  });
  await enter();
  await action().waitFor();
  await page.waitForFunction(() => document.documentElement.hasAttribute('data-tongpin-glass') && document.documentElement.dataset.theme === 'night');
  await shot('01-wide-dark');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await record();
  assert.equal(await modal().evaluate(dialog => dialog.getAnimations({ subtree: true })
    .some(item => item.animationName === 'recognition-bars')), false);
  await close();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  console.log('PASS classic and dark glass, reduced motion, SVG close, return to search');
  await page.evaluate(() => { window.mode = 'pending-upload'; });
  await enter();
  await record();
  await waitStatus('正在识别');
  await shot('03-recognizing');
  await page.waitForFunction(() => testTracks.every(track => track.readyState === 'ended'));
  await modal().locator('.outline').click();
  await modal().waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => window.clientAborted), true);
  assert.equal(providerCalls.length, 3);
  console.log('PASS cancellation during identification aborts client and preserves results');
  await row.locator('[data-action=search-versions]').click();
  await page.locator('#version-options [data-action=version-choose]:enabled').first().waitFor();
  await shot('06-versions');
  await page.locator('#version-options [data-action=version-choose][data-id^="netease:"]').click();
  await page.waitForFunction(() => listeningQA().store.getPlaybackState().currentId && !listeningQA().audio.audio.paused);
  await page.waitForFunction(() => listeningQA().audio.audio.currentTime > 0.15);
  console.log('PASS no match, service error, retry, fixed PCM upload, search, favorite, versions, local playback');
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  console.log('Browser errors', errors.length, 'denied nonlocal Node fetches', external.length);
} catch (error) {
  if (page) {
    console.error('visible dialogs', await page.locator('dialog[open]').evaluateAll(nodes => nodes.map(d => d.id || d.className)));
    console.error('recognition', await modal().count() ? await modal().locator('[role=status]').textContent() : 'closed', errors);
    await shot('debug');
  }
  throw error;
} finally {
  await browser?.close();
  await lab.app.close();
  globalThis.fetch = originalFetch;
}
