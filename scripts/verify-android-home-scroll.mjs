// Requires an already signed-in *isolated* debug fixture from
// build-android-playback-fixture.sh with a remote-output card on its homepage,
// or the same fixture after taking over playback on this WebView and pausing it.
// Usage: node scripts/verify-android-home-scroll.mjs <output> <emulator-NNNN> <forwarded-cdp-port> [runs] [card|resumed] [standard|wrapped]
// The optional wrapped run uses the 412 × 915 Android fixture. Use three
// repetitions for short titles, a wrapped first title and a wrapped third title.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [directory, serial, port, repetitions = '1', stateName = 'card', titles = 'standard'] = process.argv.slice(2);
assert.ok(Number.isSafeInteger(+repetitions) && +repetitions > 0);
assert.ok(['card', 'resumed'].includes(stateName));
assert.ok(['standard', 'wrapped'].includes(titles));
const wrapped = titles === 'wrapped';
if (wrapped) assert.ok(+repetitions >= 3 && +repetitions % 3 === 0);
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
  const png = adb('exec-out', 'screencap', '-p');
  await writeFile(join(output, file + '.png'), png);
  return png;
};
const snapshot = async tag => {
  const first = await native(tag + '-native');
  const web = await page.screenshot({ path: join(output, tag + '-cdp.png') });
  return [first, web, await native(tag + '-native-after-cdp')];
};
const save = () => writeFile(join(output, 'checks.json'), JSON.stringify(results, null, 2));
const home = page.locator('.ms-home-page');
const checkCard = () => home.locator('.listening-continue').waitFor({ state: stateName === 'card' ? 'visible' : 'detached' });
const frames = count => page.evaluate(async n => {
  for (let i = 0; i < n; i++) await new Promise(requestAnimationFrame);
}, count);
// The Android and WebView captures may differ at the screen edges and under
// the glass navigation. Compare only the visible recommendations at 1:1 scale.
// A stale strip of text changes thousands of high-contrast pixels in this
// fixture. Keep the images for review even on failure.
async function compareRecommendations(screens, scope) {
  return page.evaluate(async ({ screens, scope }) => {
    const planes = await Promise.all(screens.map(async data => {
      const img = new Image();
      img.src = 'data:image/png;base64,' + data;
      await img.decode();
      const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
      ctx.canvas.width = img.width;
      ctx.canvas.height = img.height;
      ctx.drawImage(img, 0, 0);
      return ctx.getImageData(0, 0, img.width, img.height);
    }));
    const [system, web, after] = planes;
    if (planes.some(p => Math.abs(p.width - system.width) > 3 || Math.abs(p.height - system.height) > 3)) {
      throw Error('Android and WebView captures must use matching pixel scales');
    }
    const width = Math.min(...planes.map(p => p.width));
    const y1 = Math.ceil(scope.start * scope.scale);
    const y2 = Math.floor(Math.min(scope.stop * scope.scale, system.height * .777));
    let changed = 0;
    let drift = 0;
    for (let y = y1; y < y2; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * system.width + x) * 4;
        const j = (y * web.width + x) * 4;
        const k = (y * after.width + x) * 4;
        let d = 0, delta = 0;
        for (let c = 0; c < 3; c++) {
          d = Math.max(d, Math.abs(system.data[i + c] - web.data[j + c]));
          delta = Math.max(delta, Math.abs(system.data[i + c] - after.data[k + c]));
        }
        if (d > 65) changed++;
        if (delta > 65) drift++;
      }
    }
    const pixels = (y2 - y1) * width;
    return { y1, y2, pixels, changed, drift,
      pass: pixels > 0 && changed / pixels < .001 && drift / pixels < .001 };
  }, { screens: screens.map(png => png.toString('base64')), scope });
}
async function setTestTitles(line) {
  await home.evaluate((node, line) => {
    const titles = node.querySelectorAll('[data-home-shelf="for-you"] .listening-track-play strong');
    if (titles.length < 4) throw Error('The QA feed must include at least four songs');
    titles.forEach((el, i) => {
      el.dataset.qaHomeTitle ??= el.textContent;
      el.textContent = i + 1 === line ? '隔离长标题测试 · 漫长的音乐之夜 2026 年特别版' : '测试歌曲 ' + (i + 1);
    });
  }, line);
  await frames(6);
}
async function restoreTitles() {
  await page.evaluate(() => {
    for (const el of document.querySelectorAll('[data-qa-home-title]')) {
      el.textContent = el.dataset.qaHomeTitle;
      delete el.dataset.qaHomeTitle;
    }
  });
}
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
      const line = [0, 1, 3][trial % 3];
      if (wrapped) await setTestTitles(line);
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
      const screens = await snapshot(mode);
      if (wrapped) {
        const scope = await home.evaluate(node => {
          const shelf = node.querySelector('[data-home-shelf="for-you"]');
          const rows = [...shelf.querySelectorAll('.listening-track')];
          const stop = innerHeight * .777;
          const covers = rows.map(row => {
            const el = row.querySelector('.listening-art');
            const r = el.getBoundingClientRect();
            const x = r.x + r.width / 2, y = r.y + r.height / 2;
            return { visible: y < stop, hit: el.closest('button').contains(document.elementFromPoint(x, y)) };
          }).filter(art => art.visible);
          return { start: shelf.getBoundingClientRect().top, stop, scale: devicePixelRatio, covers,
            heights: rows.slice(0, 4).map(el => el.getBoundingClientRect().height) };
        });
        const samples = await compareRecommendations(screens, scope);
        const tall = line === 0 || scope.heights[line - 1] > scope.heights[1] + 10;
        const hit = scope.covers.length > 0 && scope.covers.every(v => v.hit);
        state.recommendations = { ...scope, line, samples, tall, hit };
      }
      results.variants.push({ mode, ...state });
      await save();
      console.log(mode, state.canvases, state.scrollFrameMs);
      assert.equal(Boolean(state.card), stateName === 'card');
      assert.ok(state.scroll === 0 && state.maxTop > 270);
      assert.equal(state.canvases > 0, material === 'glass');
    }
    if (wrapped) await restoreTitles();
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
  if (wrapped) {
    const failed = results.variants.filter(({ recommendations: r }) => !r.tall || !r.hit || !r.samples.pass);
    assert.deepEqual(failed.map(r => r.mode), [], 'Check wrapped song titles and cover hit targets');
  }
  assert.deepEqual(results.errors, []);
  results.ok = true;
} catch (error) {
  await native('failure').catch(() => {});
  throw error;
} finally {
  if (wrapped) await restoreTitles().catch(() => {});
  await page.evaluate(() => {
    document.querySelector('#scroll-check-mark')?.remove();
    if (window.scrollCheckGL) HTMLCanvasElement.prototype.getContext = window.scrollCheckGL;
  }).catch(() => {});
  await save();
  await browser.close();
}
