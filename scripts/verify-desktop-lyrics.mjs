// Run after compiling desktop-lyrics/main.swift. The child only decodes frames.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { browserFor, fixture, queue, start, playing } from './qa/listening-fixture.mjs';
import { createDesktopLyrics } from '../server/desktop-lyrics.js';

const output = process.argv[2];
assert.ok(output);
const frames = [];
let child, decoded = '';
const bridge = createDesktopLyrics(() => {
  child = spawn('.local/desktop-lyrics', ['--check'], { stdio: ['pipe', 'pipe', 'ignore'] });
  child.stdout.on('data', data => { decoded += data; });
  return child;
});
const nativeHandle = bridge.handle;
bridge.handle = (request, readBody, authenticate) => nativeHandle(request, async (...args) => {
  const data = await readBody(...args);
  frames.push(JSON.parse(data));
  return data;
}, authenticate);
const { open, app } = await fixture({ duration: 24, count: 3, desktopLyrics: bridge, requestHook(request, response) {
  if (!request.url.startsWith('/api/lyrics?')) return false;
  response.writeHead(200, { 'Content-Type': 'application/json' });
  const isNext = request.url.split('&')[0].endsWith('0001');
  response.end(JSON.stringify({
    lrc: isNext ? '[00:00]换乘成功' : '[00:00]晨光落在车窗上\n[00:08]我们经过第二站\n[00:16]下一站见',
    translation: '[00:00]Morning light on the glass\n[00:08]Passing the second stop',
    wordLyrics: { format: 'yrc', text: '[0,8000](0,1300,0)晨光(1300,4700,0)落在(6000,2000,0)车窗上' },
  }));
  return true;
} });
let browser;
try {
  browser = await browserFor();
  const page = await open(browser, '浮窗测试', 'classic', { viewport: { width: 1280, height: 840 }, reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.name));
  await page.evaluate(() => {
    localStorage.setItem('tongpin-interface', JSON.stringify({ material: 'glass', 'progress-bar': true, 'home-layout': true }));
  });
  await page.reload();
  await page.waitForFunction(() => window.listeningQA?.().audio?.audio && document.querySelector('body.session-active'));
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('tongpin-interface'))),
    { 'progress-bar': true, 'home-layout': true });
  assert.equal(await page.locator('html[data-tongpin-glass], script[src*="liquid-glass"]').count(), 0);
  await page.locator('.ms-tabs [data-ms-tab=me]').click();
  await page.locator('.ms-page [data-ms-action=personal-settings]:visible').first().click();
  await page.locator('[data-ms-action=theme]:visible').first().click();
  const picker = page.locator('.theme-appearance-picker');
  await picker.waitFor();
  assert.equal(await picker.locator('input').count(), 5);
  await picker.locator('.theme-option:has([value=night])').click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'night');
  await page.waitForTimeout(200);
  await page.locator('#info-dialog').screenshot({ path: join(output, 'themes.png') });
  await picker.locator('.theme-option:has([value=blue])').click();
  await page.reload();
  await page.waitForFunction(() => window.listeningQA?.().audio?.audio && document.querySelector('body.session-active'));
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'blue');
  console.log('PASS old material removed, layout preferences preserved, five palettes and dark/light toggle');
  await queue(page, 2);
  await start(page);
  await playing(page);
  await page.locator('.ms-mini-song').click();
  async function settings() {
    await page.locator('[data-lp=more]').click();
    const desktop = page.locator('[data-lp-more=desktop]');
    if (frames.length === 0) {
      await desktop.waitFor();
      await page.locator('dialog[open]:has([data-lp-more=desktop])').screenshot({ path: join(output, 'entry.png') });
    }
    await desktop.click();
    await page.locator('.desktop-lyrics-dialog[open]').waitFor();
  }
  await settings();
  const dialog = page.locator('.desktop-lyrics-dialog');
  const action = name => dialog.locator('[data-do=' + name + ']').click();
  await action('native');
  await dialog.getByText('透明悬浮窗已连接', { exact: true }).waitFor();
  const preview = dialog.locator('.desktop-lyrics-preview');
  await preview.getByText('Morning light on the glass').waitFor();
  await page.evaluate(() => window.listeningQA().store.togglePlay());
  await page.waitForFunction(() => window.listeningQA().audio.audio.paused);
  const before = await preview.textContent();
  await page.waitForTimeout(280);
  assert.equal(await preview.textContent(), before);
  const seek = time => page.evaluate(t => window.listeningQA().store.seek(t), time);
  await seek(10);
  await preview.getByText('Passing the second stop').waitFor();
  await seek(3);
  await preview.getByText('Morning light on the glass').waitFor();
  await page.waitForFunction(() => document.querySelector('.desktop-lyrics-preview b').textContent === '晨光落');
  await dialog.locator('[name=bilingual]').uncheck();
  assert.equal(await preview.locator('small').textContent(), '');
  await dialog.locator('[name=bilingual]').check();
  await dialog.locator('[name=size]').press('ArrowRight');
  await dialog.locator('[name=color]').evaluate(input => {
    input.value = '#ffcd83';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await dialog.locator('[name=pass]').check();
  await dialog.screenshot({ path: join(output, 'controls.png') });
  await action('back');
  await settings();
  await action('recover');
  await page.waitForTimeout(300);
  assert.ok(frames.some(frame => frame.locked && frame.pass && frame.size === 35 && frame.color === '#ffcd83'));
  assert.equal(frames.at(-1).pass, false);
  assert.equal(frames.at(-1).locked, false);
  assert.ok(decoded.includes('true true'));
  await dialog.locator('[name=pinned]').uncheck();
  await dialog.locator('[name=highlight]').uncheck();
  await page.waitForTimeout(240);
  assert.equal(frames.at(-1).pinned, false);
  assert.equal(frames.at(-1).highlight, 0);
  await dialog.locator('[name=highlight]').check();
  await dialog.locator('[name=pinned]').check();
  await action('stop');
  await page.waitForTimeout(300);
  assert.ok(frames.at(-1).close && child.exitCode === 0);
  await page.evaluate(async () => {
    const theme = await import('./theme.js');
    theme.setTheme('night');
  });
  await page.waitForFunction(() => document.querySelector('html[data-theme=night]'));
  await page.setViewportSize({ width: 360, height: 780 });
  await action('native');
  await dialog.getByText('透明悬浮窗已连接', { exact: true }).waitFor();
  await page.waitForTimeout(500);
  await dialog.screenshot({ path: join(output, 'narrow.png') });
  const metrics = await dialog.evaluate(el => ({
    width: el.clientWidth, content: el.scrollWidth,
  }));
  console.log('360px', metrics);
  assert.ok(await dialog.evaluate(el => [...el.querySelectorAll('button, input, output, .ms-switch-track')].every(item => item.getBoundingClientRect().right <= el.getBoundingClientRect().right + 1)));
  assert.equal(metrics.content, metrics.width);
  assert.equal(await dialog.locator('input[role=switch]').count(), 5);
  console.log('PASS classic light + classic night, reduced motion, width 360, five settings switches');
  child.stdin.end();
  await dialog.getByText('悬浮窗已断开，可重新开启。').waitFor();
  await action('native');
  await dialog.getByText('透明悬浮窗已连接', { exact: true }).waitFor();
  await dialog.locator('[data-do=back]').click();
  await page.locator('.lyrics-page[open] [data-lp=next]').click();
  await page.waitForFunction(() => window.listeningQA().store.getPlaybackState().currentId?.endsWith('0001'));
  await page.waitForTimeout(750);
  assert.ok(frames.some(frame => frame.text === '换乘成功'));
  await page.goto(new URL('/desktop-lyrics.css', page.url()).href);
  if (child.exitCode === null) await new Promise(resolve => child.once('exit', resolve));
  assert.equal(child.exitCode, 0);
  assert.equal(frames.at(-1).close, true);
  assert.deepEqual(errors, []);
  console.log('PASS UI, bilingual, real cursor, pause, forward/back seek, native decode, lock, pass, recover, close, narrow, disconnect, reload');
} finally {
  bridge.close();
  await browser?.close();
  await app.close();
}
