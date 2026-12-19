// node scripts/verify-glass-search.mjs <checkout> <new-output-dir> [chromium|webkit]
// Open the live search dialog. Keep its real tabs, keyboard handler and results.
import assert from 'node:assert/strict';
import { writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fixture, browserFor } from './qa/listening-fixture.mjs';

const [source, folder, engine = 'chromium'] = process.argv.slice(2);
assert.ok(source && folder && ['chromium', 'webkit'].includes(engine));
await mkdir(folder);
const browser = await browserFor(engine);
const results = [];
function inspect() {
  const dialog = document.getElementById('search-dialog');
  const group = dialog.querySelector('.search-scope-tabs');
  const buttons = [...group.querySelectorAll('[role=tab]')];
  const canvas = s => [...dialog.querySelectorAll(s)];
  const px = nodes => nodes.reduce((sum, e) => sum + e.width * e.height, 0);
  const pane = canvas(':scope > tongpin-glass-pane canvas');
  const body = dialog.getBoundingClientRect();
  const selected = buttons.filter(t => t.ariaSelected === 'true');
  const rect = selected[0]?.getBoundingClientRect();
  const mark = group.querySelector('.tongpin-glass-highlight');
  const panel = document.getElementById(selected[0]?.getAttribute('aria-controls'));
  return {
    caps: { ...window.qaContexts }, size: [body.width, body.height].map(Math.round),
    pixels: px(canvas('canvas')), panelPixels: px(pane), panel: pane.map(c => [c.width,c.height]),
    hiddenPanes: group.querySelectorAll('button canvas').length,
    lens: group.querySelectorAll(':scope > canvas').length, canvases: canvas('canvas').length,
    targets: buttons.map(t => {
      const r = t.getBoundingClientRect();
      return r.width >= 44 && r.height >= 40 && t.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }),
    selected: selected.length === 1 ? selected[0].dataset.scope : null,
    marked: !!mark && mark.parentElement === selected[0] && group.querySelectorAll('.tongpin-glass-highlight').length === 1
      && Math.abs(mark.getBoundingClientRect().width - rect.width) <= 3,
    correctPanel: !!panel && !panel.hidden && buttons.filter(t => t.tabIndex === 0).length === 1 && selected[0]?.tabIndex === 0,
    focused: document.activeElement === selected[0], overflow: Math.max(0, dialog.scrollWidth - dialog.clientWidth),
  };
}

async function run(variant, width, serial) {
  const site = await fixture({ source, count: 10, duration: 45, platform: 'netease' });
  const name = width + '-' + variant;
  const item = { engine, variant, width, name, states: [], errors: [], pass: false };
  let page;
  try {
    page = await site.open(browser, '搜索测试' + serial, 'classic', {
      hasTouch: true, reducedMotion: width === 320 ? 'reduce' : 'no-preference',
      viewport: { width, height: width === 320 ? 646 : width === 390 ? 844 : 738 },
    });
    page.on('pageerror', e => item.errors.push(e.name));
    await page.evaluate(async mode => {
      const get = HTMLCanvasElement.prototype.getContext;
      window.qaContexts = { calls: 0, usable: 0 };
      HTMLCanvasElement.prototype.getContext = function(type, ...args) {
        if (type !== 'webgl2') return get.call(this, type, ...args);
        window.qaContexts.calls++;
        if (mode === 'fallback') return null;
        const ctx = get.call(this, type, ...args);
        if (ctx) window.qaContexts.usable++;
        return ctx;
      };
      if (mode !== 'classic') (await import('./theme.js')).setAppearance('glass');
    }, variant);
    if (variant !== 'classic') await page.waitForFunction(() => document.documentElement.hasAttribute('data-tongpin-glass'));
    await page.locator('.ms-tabs [data-ms-tab=home]').tap();
    await page.locator('.listening-search:visible').first().tap();
    const dialog = page.locator('#search-dialog');
    const local = dialog.locator('[data-scope=local]');
    const input = dialog.locator('#song-search');
    await input.fill('巡检');
    await input.press('Enter');
    await dialog.locator('.search-result').nth(2).waitFor();
    await wait(950);
    const take = async (expected, keyboard = false) => {
      await page.waitForFunction(mode => document.querySelector('#search-dialog [aria-selected=true]')?.dataset.scope === mode, expected);
      await wait(350);
      const state = await page.evaluate(inspect);
      item.states.push({ expected, keyboard, ...state });
    };
    await take('global');
    await page.screenshot({ path: join(folder, name + '.png') });
    await local.tap();
    await take('local');
    await local.press('End');
    await take('bilibili', true);
    await page.keyboard.press('ArrowRight');
    await take('global', true);
    await page.keyboard.press('ArrowRight');
    await take('local', true);
    await page.screenshot({ path: join(folder, name + '-key.png') });
    await dialog.locator('[data-action=close-dialog]').first().tap();
    await dialog.waitFor({ state: 'hidden' });
    if (variant !== 'classic') {
      await page.evaluate(async () => (await import('./theme.js')).setAppearance('classic'));
      await page.waitForFunction(() => !document.documentElement.hasAttribute('data-tongpin-glass'));
    }
    await wait(400);
    item.left = await page.locator('tongpin-glass-pane, .tongpin-glass-highlight, canvas').count();
    const first = item.states[0];
    const accelerated = first.caps.usable > 0;
    item.checks = {
      capability: variant === 'classic' || (first.caps.calls > 0 && (variant !== 'fallback' || !accelerated)),
      scopes: item.states.every(x => x.selected === x.expected && x.correctPanel && (!x.keyboard || x.focused)),
      hit: item.states.every(x => x.targets.every(Boolean) && x.overflow <= 1),
      mark: item.states.every(x => x.marked === (variant !== 'classic')),
      lens: item.states.every(x => x.lens === Number(accelerated) && x.hiddenPanes === 0),
      area: accelerated ? first.panelPixels > 0 && first.panelPixels < first.size[0] * first.size[1] * 1.5 * (await page.evaluate(() => devicePixelRatio ** 2))
        : item.states.every(x => x.canvases === 0),
      cleanup: !item.left && !item.errors.length,
    };
    item.pass = Object.values(item.checks).every(Boolean);
  } catch (e) {
    item.failure = e.name;
    if (page) {
      await page.screenshot({path:join(folder, name + '-issue.png')}).catch(() => {});
      item.screen = await page.evaluate(() => [document.querySelectorAll('.search-result').length,
        !!document.querySelector('#search-dialog[open]'), document.querySelector('#search-dialog [aria-selected=true]')?.dataset.scope]).catch(() => null);
    }
    item.line = e.stack?.match(/verify-glass-search\.mjs:\d+/)?.[0];
  } finally {
    await page?.context().close();
    await site.app.close();
    results.push(item);
    if (!item.pass) process.exitCode = 1;
    console.log(name, item.pass, item.line || Object.keys(item.checks || {}).filter(k => !item.checks[k]), item.states[0]?.panelPixels);
    await writeFile(join(folder, 'checks.json'), JSON.stringify(results, null, 2) + '\n');
  }
}
try {
  for (const width of [390, 320, 1080]) {
    for (const variant of ['glass', 'fallback', 'classic']) await run(variant, width, results.length + 1);
  }
} finally {
  await browser.close();
}
