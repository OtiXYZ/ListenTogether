// node scripts/verify-toast-contrast.mjs <checkout> <directory> [webkit|chromium] [motion] [android]
// Use real feedback controls. All responses and credentials stay on loopback.
// Test actual screenshot pixels, including the first capture after each update.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { browserFor, fixture, queue, start, playing } from './qa/listening-fixture.mjs';

const [source, directory, engine = 'webkit', ...options] = process.argv.slice(2);
const animate = options.includes('motion');
const android = options.includes('android');
const out = resolve(directory, engine);
await mkdir(out, { recursive: true });
// Mirror the APK's HTML marker and insets stylesheet when exercising the
// Android layout in a mobile browser. This does not run the native bridge.
const androidAssets = android && new Map([
  ['/music.html', ['text/html', (await readFile(join(source, 'public/music.html'), 'utf8'))
    .replace('<html lang="zh-CN">', '<html lang="zh-CN" data-tongpin-android>')
    .replace('</head>', '<link rel="stylesheet" href="./android-safe-area.css"></head>')]],
  ['/android-safe-area.css', ['text/css', await readFile(join(source, 'mobile/android/app/src/main/web/android-safe-area.css'))]],
]);
function requestHook(req, res) {
  const asset = androidAssets && androidAssets.get(req.url.split('?')[0]);
  if (!asset) return false;
  res.writeHead(200, { 'content-type': asset[0] + '; charset=utf-8' });
  res.end(asset[1]);
  return true;
}
const browser = await browserFor(engine);
const cases = [];

// Estimate contrast from the median fill and the darkest/lightest 1% in
// the interior. Exclude the glass rim and shadow. This is a blank-message
// detector, not a general text accessibility score.
async function measure(page, path) {
  const box = await page.locator('#toast').evaluate(e => {
    const r = e.getBoundingClientRect();
    const pane = e.querySelector(':scope > tongpin-glass-pane');
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height),
      centered: Math.abs(r.x + r.width / 2 - innerWidth / 2) < 1,
      inView: r.x >= 0 && r.y >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
      ready: pane?.hasAttribute('data-glass-ready') || false, alpha: Number(getComputedStyle(e).opacity),
      status: e.getAttribute('role'), letters: e.textContent.length };
  });
  const png = await page.screenshot({ path, scale: 'css' });
  const pixels = await page.evaluate(async ({ image, rect }) => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + image;
    await img.decode();
    const canvas = document.createElement('canvas');
    const w = canvas.width = rect.w - 20;
    const h = canvas.height = rect.h - 14;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, -rect.x - 10, -rect.y - 7);
    const rgba = ctx.getImageData(0, 0, w, h).data;
    const linear = x => x <= 10 ? x / 3294.6 : ((x / 255 + .055) / 1.055) ** 2.4;
    const light = [];
    for (let i = 0; i < rgba.length; i += 4) {
      light.push(.2126 * linear(rgba[i]) + .7152 * linear(rgba[i + 1]) + .0722 * linear(rgba[i + 2]));
    }
    light.sort((a, b) => a - b);
    const quantile = f => light[Math.round((light.length - 1) * f)];
    const middle = quantile(.5);
    const ratio = v => (Math.max(v, middle) + .05) / (Math.min(v, middle) + .05);
    return { fill: +middle.toFixed(3), contrast: +Math.max(ratio(quantile(.01)), ratio(quantile(.99))).toFixed(2),
      marked: light.filter(v => ratio(v) >= 3).length };
  }, { image: png.toString('base64'), rect: box });
  return { ...box, ...pixels, pass: pixels.contrast >= 3 && pixels.marked >= 24 && box.inView && box.status === 'status'
    && (!animate || (box.centered && box.alpha === 1)) };
}

try {
  const layouts = [[390, 'green'], [390, 'blue'], [390, 'pink'], [390, 'yellow'], [320, 'night']];
  if (!android) layouts.push([1200, 'blue']);
  for (const [width, palette] of layouts) {
    for (const material of ['classic', 'glass', 'fallback']) {
      const key = [material, palette, width].join('-');
      const test = { key, steps: [], submissions: 0, errors: [], pass: false };
      cases.push(test);
      const site = await fixture({ source, count: 3, duration: 80, requestHook });
      let page;
      try {
        const mode = material === 'classic' ? material : 'glass';
        page = await site.open(browser, '消息复验', 'classic', {
          viewport: { width, height: width === 320 ? 620 : 720 }, hasTouch: width < 500, isMobile: android,
          reducedMotion: animate ? 'no-preference' : 'reduce',
        });
        page.on('pageerror', e => test.errors.push(e.name));
        if (material === 'fallback') {
          await page.addInitScript(() => {
            const get = HTMLCanvasElement.prototype.getContext;
            HTMLCanvasElement.prototype.getContext = function (kind, ...args) {
              return kind === 'webgl2' ? null : get.call(this, kind, ...args);
            };
          });
          await page.reload();
          await page.locator('body.session-active').waitFor();
        }
        await page.evaluate(async ([theme, material]) => {
          const api = await import('./theme.js');
          api.setTheme(theme);
          api.setAppearance(material);
        }, [palette, mode]);
        if (android) await page.locator('html[data-tongpin-android] body.compact-music-ui').waitFor();
        if (mode === 'glass') await page.locator('html[data-tongpin-glass]').waitFor();
        await queue(page, 2);
        await start(page);
        await playing(page);
        await page.locator('.ms-tabs [data-ms-tab=me]').click();
        const button = page.locator('.ms-page [data-ms-action=bug-feedback]');
        await button.waitFor();
        await page.route('**/api/client-diagnostics/feedback', route => {
          test.submissions++;
          return test.submissions === 1 ? route.fulfill({ status: 503, json: { error: 'feedback_unavailable' } })
            : route.fulfill({ status: 200, json: { accepted: true, retryAfter: 120 } });
        });
        await page.evaluate(() => {
          const owner = document.querySelector('#toast');
          const media = document.querySelector('#client-audio');
          const state = window.toastSample = { removals: 0, media, position: media.currentTime, entries: [] };
          new MutationObserver(() => {
            if (owner.classList.contains('visible')) {
              const box = owner.getBoundingClientRect();
              state.entries.push({ alpha: +getComputedStyle(owner).opacity,
                centerError: Math.abs(box.left + box.width / 2 - innerWidth / 2) });
            }
          }).observe(owner, { attributes: true, attributeFilter: ['class'] });
          new MutationObserver(records => {
            for (const record of records) for (const n of record.removedNodes) {
              if (n.localName === 'tongpin-glass-pane') state.removals++;
            }
          }).observe(owner, { childList: true });
        });
        for (const [name, expected] of [['retry', /反馈暂未发送/], ['accepted', /播放反馈已发送/], ['limited', /每两分钟可反馈一次/]]) {
          await button.click();
          await page.locator('#toast.visible').filter({ hasText: expected }).waitFor();
          const first = performance.now();
          const shot = async phase => {
            const id = [key, name, phase].join('-');
            const pixels = await measure(page, join(out, id + '.png'));
            test.steps.push({ id, ...pixels, finishedMs: Math.round(performance.now() - first) });
          };
          await shot('first');
          await page.waitForTimeout(260);
          await shot('steady');
        }
        const end = await page.evaluate(() => {
          const { media, position, removals, entries } = window.toastSample;
          return { removals, entries, continuing: media === document.querySelector('#client-audio') && !media.paused
            && media.currentTime > position + .4 };
        });
        Object.assign(test, end);
        test.pass = test.steps.every(s => s.pass) && !test.errors.length && !end.removals && end.continuing && test.submissions === 2
          && (!animate || (end.entries.length > 0 && end.entries.every(sample => sample.alpha === 1 && sample.centerError < 1)))
          && (material === 'glass' ? test.steps.some(s => s.ready) : test.steps.every(s => !s.ready));
      } catch (error) {
        test.errors.push(error.message.split('\n')[0].slice(0, 130));
      } finally {
        await page?.context().close();
        await site.app.close();
        await writeFile(join(out, 'checks.json'), JSON.stringify(cases, null, 2) + '\n');
        console.log(key, test.pass, test.removals, test.steps.map(s => s.contrast).join(' '), test.errors.join(' '));
      }
    }
  }
} finally { await browser.close(); }
if (cases.some(t => !t.pass)) process.exitCode = 1;
