// Requires an already signed-in *isolated* debug fixture from
// build-android-playback-fixture.sh with a remote-output card on its homepage,
// or the same fixture after taking over playback on this WebView and pausing it.
// Usage: node scripts/verify-android-home-scroll.mjs <output> <emulator-NNNN> <forwarded-cdp-port> [runs] [card|resumed]
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [directory, serial, port, repetitions = '1', stateName = 'card'] = process.argv.slice(2);
assert.ok(Number.isSafeInteger(+repetitions) && +repetitions > 0);
assert.ok(['card', 'resumed'].includes(stateName));
assert.match(serial, /^emulator-\d+$/);
assert.match(port, /^\d+$/);
const adb = (...args) => execFileSync('adb', ['-s', serial, ...args], { maxBuffer: 16_000_000 });
const active = () => assert.match(adb('shell', 'dumpsys', 'activity', 'activities').toString()
  .split('\n').filter(line => line.includes('ResumedActivity')).join('\n'), /xyz\.otisuki\.tongpin\.weakqa\//);
active();
const { chromium } = await import('playwright').catch(() => import(pathToFileURL(process.env.TONGPIN_PLAYWRIGHT ||
  join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs'))));
const output = resolve(directory);
await mkdir(output, { recursive: true });
const browser = await chromium.connectOverCDP('http://127.0.0.1:' + port, { noDefaults: true });
const page = browser.contexts()[0].pages().find(p => p.url() === 'https://127.0.0.1:4197/music/');
assert.ok(page);
const results = { stateName, variants: [], errors: [], menu: [] };
page.on('pageerror', error => results.errors.push(error.name));
page.setDefaultTimeout(20000);
const native = async file => {
  active();
  await writeFile(join(output, file + '.png'), adb('exec-out', 'screencap', '-p'));
};
const snapshot = async tag => {
  await native(tag + '-native');
  await page.screenshot({ path: join(output, tag + '-cdp.png') });
  await native(tag + '-native-after-cdp');
};
const save = () => writeFile(join(output, 'checks.json'), JSON.stringify(results, null, 2));
const home = page.locator('.ms-home-page');
const checkCard = () => home.locator('.listening-continue').waitFor({ state: stateName === 'card' ? 'visible' : 'detached' });
const frames = count => page.evaluate(async n => {
  for (let i = 0; i < n; i++) await new Promise(requestAnimationFrame);
}, count);
try {
  await page.locator('body.session-active').waitFor();
  await page.locator('.ms-tabs [data-ms-tab=home]').click();
  await checkCard();
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  for (const material of ['classic', 'glass', 'no-webgl']) {
    // Switch live so that the very same DOM, scroll position, data and viewer
    // are compared. No hard reload or replacement of the WebView.
    await page.evaluate(async mode => {
      const { setAppearance } = await import('./theme.js');
      setAppearance('classic');
      window.scrollCheckGL ??= HTMLCanvasElement.prototype.getContext;
      const context = window.scrollCheckGL;
      HTMLCanvasElement.prototype.getContext = mode !== 'no-webgl' ? context : function(kind, ...args) {
        return kind === 'webgl2' ? null : context.call(this, kind, ...args);
      };
      if (mode !== 'classic') setAppearance('glass');
    }, material);
    await page.waitForFunction(want => document.documentElement.hasAttribute('data-tongpin-glass') === want, material !== 'classic');
    await page.locator('.ms-tabs [data-ms-tab=me]').click();
    await page.locator('.ms-tabs [data-ms-tab=home]').click();
    await checkCard();
    await home.locator('.listening-track').first().waitFor();
    await frames(12);
    for (let trial = 0; trial < Number(repetitions); trial++) {
      const mode = material + (trial ? '-' + (trial + 1) : '');
      const state = await home.evaluate(async (node, color) => {
        document.querySelector('#scroll-check-mark')?.remove();
        const stamps = [];
        let maxTop = 0;
        for (let f = 0; f < 35; f++) {
          stamps.push(await new Promise(requestAnimationFrame));
          node.scrollTop = Math.min(f, 34 - f) * 16;
          maxTop = Math.max(maxTop, node.scrollTop);
        }
        const diffs = stamps.slice(1).map((s, i) => +(s - stamps[i]).toFixed(1)).sort((a, b) => a - b);
        const marker = document.createElement('div');
        marker.id = 'scroll-check-mark';
        marker.style.cssText = 'position:fixed;left:2px;top:54px;width:10px;height:10px;z-index:2147483647;pointer-events:none;background:' + color;
        document.body.append(marker);
        for (let f = 0; f < 10; f++) await new Promise(requestAnimationFrame);
        return { color, card: node.querySelector('.listening-continue')?.className, maxTop, scroll: node.scrollTop,
          firstHeight: node.querySelector('.listening-track').getBoundingClientRect().height,
          width: innerWidth, height: innerHeight, scale: devicePixelRatio, canvases: document.querySelectorAll('canvas').length,
          liveMenus: node.querySelectorAll('tongpin-glass-menu > button').length,
          scrollFrameMs: { p50: diffs[17], p95: diffs[32], max: diffs.at(-1) } };
      }, { classic: '#e93355', glass: '#3ac756', 'no-webgl': '#144ad4' }[material]);
      await snapshot(mode);
      results.variants.push({ mode, ...state });
      await save();
      console.log(mode, state.canvases, state.scrollFrameMs);
      assert.equal(Boolean(state.card), stateName === 'card');
      assert.ok(state.scroll === 0 && state.maxTop > 270);
      assert.equal(state.canvases > 0, material === 'glass');
    }
    await page.evaluate(() => document.querySelector('#scroll-check-mark')?.remove());
    active();
    adb('shell', 'input', 'swipe', '468', '1580', '468', '790', '345');
    await frames(18);
    const scrolled = await home.evaluate(node => node.scrollTop);
    assert.ok(scrolled > 0);
    adb('shell', 'input', 'swipe', '468', '500', '468', '1850', '340');
    await page.waitForFunction(() => document.querySelector('.ms-home-page').scrollTop < 1);
    await frames(12);
    await snapshot(material + '-touch');
    const trigger = home.locator('.listening-track').first().locator('.tg-menu-trigger:visible, summary:visible');
    const [x, y] = await trigger.evaluate(el => {
      const r = el.getBoundingClientRect();
      return [r.x + r.width / 2, r.y + r.height / 2].map(value => String(Math.round(devicePixelRatio * value)));
    });
    active();
    adb('shell', 'input', 'tap', x, y);
    const menu = page.locator('.tg-track-menu-popup:visible, .tg-menu-items[data-menu-open]:visible, details[open] .tg-menu-items:visible').last();
    await menu.waitFor();
    await frames(14);
    await native(material + '-menu');
    const glass = await menu.evaluate(el => el.classList.contains('tg-track-menu-popup'));
    const box = await menu.boundingBox();
    const size = await page.evaluate(() => [innerWidth, innerHeight]);
    assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= size[0] + 1 && box.y + box.height <= size[1] + 1);
    assert.match(await menu.innerText(), /存到歌单/);
    adb('shell', 'input', 'keyevent', '4');
    await menu.waitFor({ state: 'hidden' });
    await frames(6);
    const restored = await home.locator('.listening-track').first().evaluate(row => row.contains(document.activeElement));
    results.menu.push({ material, scrolled, glass, box, restored, home: await home.isVisible() });
    await save();
    assert.equal(glass, material === 'glass');
    assert.ok(restored, 'Back must restore focus to the item that opened the menu');
    assert.ok(await home.isVisible());
  }
  assert.deepEqual(results.errors, []);
  results.ok = true;
} catch (error) {
  await native('failure').catch(() => {});
  throw error;
} finally {
  await page.evaluate(() => {
    document.querySelector('#scroll-check-mark')?.remove();
    if (window.scrollCheckGL) HTMLCanvasElement.prototype.getContext = window.scrollCheckGL;
  }).catch(() => {});
  await save();
  await browser.close();
}
