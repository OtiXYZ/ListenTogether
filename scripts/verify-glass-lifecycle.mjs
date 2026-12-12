// Browsers, decoded audio and a loopback server only. No external accounts.
// node scripts/verify-glass-lifecycle.mjs <checkout> <results> [chromium|webkit]
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { browserFor, fixture, playing, queue, start } from './qa/listening-fixture.mjs';

const [source, destination, engine = 'chromium'] = process.argv.slice(2);
const folder = resolve(destination, engine);
await mkdir(folder, { recursive: true });
const browser = await browserFor(engine);
const site = await fixture({ source, count: 4 });
const report = { engine, checks: [], errors: [], metrics: [] };
const observe = page => {
  page.setDefaultTimeout(9000);
  page.on('pageerror', error => report.errors.push(error.message.slice(0, 200)));
};
const check = (name, pass, details) => {
  console.log(pass ? 'PASS' : 'FAIL', name, pass ? '' : JSON.stringify(details));
  report.checks.push({ name, pass: !!pass, details });
};
const sync = async (page, material) => {
  await page.waitForFunction(wanted => document.documentElement.hasAttribute('data-tongpin-glass') === wanted, material === 'glass');
  await page.waitForTimeout(220);
};
const set = (page, material) => page.evaluate(async value => (await import('/theme.js')).setAppearance(value), material);
const change = async (page, material) => { await set(page, material); await sync(page, material); };
const shot = (page, tag) => page.screenshot({ path: join(folder, tag + '.png'), scale: 'css' });

async function typing(legacy = false) {
  const context = await browser.newContext({ viewport: { width: 390, height: 820 } });
  if (legacy) await context.addInitScript(() => { Element.prototype.moveBefore = undefined; });
  await context.route(url => url.origin !== site.origin, route => route.abort());
  const p = await context.newPage();
  const tab = await context.newPage();
  for (const page of [p, tab]) {
    observe(page);
    await page.goto(site.origin + '/music.html');
    const consent = page.locator('[data-usage=accept]');
    if (await consent.isVisible()) await consent.click();
    await page.locator('#login-form').waitFor();
  }
  await p.bringToFront();
  const cdp = engine === 'chromium' ? await context.newCDPSession(p) : null;
  const input = p.locator('#username');
  for (const material of ['glass', 'classic']) {
    await input.fill('同频');
    await input.press('End');
    await input.evaluate(node => {
      window.inputLog = [];
      for (const type of ['compositionstart', 'compositionend', 'blur', 'focus', 'change']) {
        node.addEventListener(type, () => window.inputLog.push(type), { once: true });
      }
    });
    if (cdp) await cdp.send('Input.imeSetComposition', { text: 'ting', selectionStart: 4, selectionEnd: 4 });
    else await input.evaluate(field => field.setSelectionRange(0, 1));
    await set(tab, material);
    await sync(p, material);
    const midway = await input.evaluate(node => ({
      focused: node === document.activeElement, value: node.value, events: [...window.inputLog],
      selection: [node.selectionStart, node.selectionEnd],
    }));
    if (cdp) await cdp.send('Input.insertText', { text: '听' });
    else await p.keyboard.insertText('调');
    const result = await input.inputValue();
    check((legacy ? 'legacy ' : '') + 'typing across tabs ' + material, midway.focused && !midway.events.includes('blur') &&
      result === (cdp ? '同频听' : '调频'), { midway, result });
    await shot(p, (legacy ? 'legacy-' : '') + 'typing-' + material);
    await input.blur();
    await p.waitForTimeout(120);
    const wrapped = await input.evaluate(node => node.parentNode.localName === 'tongpin-glass-field');
    check('field after blur ' + (legacy ? 'legacy ' : '') + material, wrapped === (material === 'glass'));
  }
  await context.close();
}

async function stress() {
  const page = await site.open(browser, '控件巡检', 'classic', { viewport: { width: 1200, height: 825 } });
  observe(page);
  const cdp = engine === 'chromium' ? await page.context().newCDPSession(page) : null;
  if (cdp) await cdp.send('Performance.enable');
  await queue(page, 4);
  await start(page);
  await playing(page);
  await page.evaluate(() => {
    const { audio } = window.listeningQA();
    const active = audio.audio;
    const metrics = { events: [], audio: active, src: active.currentSrc, start: active.currentTime, time: performance.now(), frames: new Set() };
    for (const type of ['pause', 'loadstart', 'waiting', 'error']) active.addEventListener(type, () => metrics.events.push(type));
    const request = window.requestAnimationFrame.bind(window);
    const cancel = window.cancelAnimationFrame.bind(window);
    window.requestAnimationFrame = fn => {
      const id = request(t => { metrics.frames.delete(id); fn(t); });
      metrics.frames.add(id);
      return id;
    };
    window.cancelAnimationFrame = id => { metrics.frames.delete(id); cancel(id); };
    window.glassQA = metrics;
  });
  const measure = async name => {
    await page.waitForTimeout(420);
    const dom = await page.evaluate(() => ({
      canvases: document.querySelectorAll('canvas').length,
      styled: document.querySelectorAll('[data-tp-glass-control]').length,
      panes: document.querySelectorAll('tongpin-glass-pane, tongpin-glass-field, tongpin-glass-menu, tongpin-glass-widget').length,
      ready: document.querySelectorAll('[data-glass-ready]').length,
      frames: window.glassQA.frames.size, time: window.glassQA.audio.currentTime,
    }));
    if (cdp) {
      await cdp.send('HeapProfiler.collectGarbage');
      const { metrics } = await cdp.send('Performance.getMetrics');
      for (const { name, value } of metrics) {
        if (['JSEventListeners', 'Nodes', 'JSHeapUsedSize', 'Documents'].includes(name)) dom[name] = value;
      }
    }
    report.metrics.push({ name, ...dom });
    return dom;
  };
  await measure('cold');
  for (let i = 0; i < 12; i++) {
    await change(page, 'glass');
    await page.locator('.ms-tabs [data-ms-tab=me]').click();
    await page.locator('.ms-page [data-ms-action=personal-settings]').click();
    const settings = page.locator('.ms-profile-dialog[open]');
    await settings.waitFor();
    const toggle = settings.locator('#ms-show-volume-slider');
    await toggle.focus();
    await toggle.press('Space');
    if (i === 0) {
      await page.waitForTimeout(440);
      await shot(page, 'settings');
    }
    await page.keyboard.press('Escape');
    await settings.waitFor({ state: 'hidden' });
    await page.locator('.ms-tabs [data-ms-tab=home]').click();
    if (i === 0 || i === 11) await measure('on-' + (i + 1));
    await change(page, 'classic');
    if ([0, 2, 5, 8, 11].includes(i)) await measure('off-' + (i + 1));
  }
  const cold = report.metrics.find(item => item.name === 'off-1');
  const last = report.metrics.at(-1);
  check('clean up glass', !last.canvases && !last.panes && !last.styled && last.frames <= cold.frames + 2, { cold, last });
  if (cdp) check('no accumulated listener or DOM growth', last.JSEventListeners <= cold.JSEventListeners + 20 &&
    last.Nodes <= cold.Nodes + 90, { cold, last });
  await page.evaluate(async () => {
    const theme = await import('/theme.js');
    for (let i = 0; i < 24; i++) theme.setAppearance(i % 2 === 0 ? 'glass' : 'classic');
  });
  await sync(page, 'classic');
  const playback = await page.evaluate(() => {
    const { audio: a, src, start, time, events } = window.glassQA;
    return { same: a === window.listeningQA().audio.audio && a.currentSrc === src,
      advance: a.currentTime - start, seconds: (performance.now() - time) / 1000, events, paused: a.paused,
      glass: document.querySelectorAll('[data-tp-glass-control]').length };
  });
  check('audio survives theme churn', playback.same && !playback.paused && !playback.glass &&
    playback.events.length === 0 && Math.abs(playback.advance - playback.seconds) < 1, playback);
  await page.context().close();
}

async function degraded() {
  for (const resource of ['liquid-glass-ui.css', 'liquid-glass.bundle.js']) {
    const page = await site.open(browser, '资源巡检' + report.checks.length, 'classic');
    observe(page);
    const target = url => url.pathname.endsWith('/' + resource);
    await page.route(target, route => route.abort());
    await set(page, 'glass');
    await page.locator('html[data-tongpin-glass-unavailable]').waitFor();
    const clean = await page.evaluate(() => !document.querySelector('[data-tongpin-glass], tongpin-glass-pane'));
    await page.locator('.ms-tabs [data-ms-tab=me]').click();
    await page.unroute(target);
    await page.evaluate(() => document.dispatchEvent(new Event('tongpin:retry-glass')));
    await sync(page, 'glass');
    check('failed loading and retry ' + resource, clean && await page.locator('.ms-page [data-ms-action=personal-settings]').isVisible());
    await page.context().close();
  }
}

async function hanging() {
  for (const resource of ['liquid-glass-ui.css', 'liquid-glass.bundle.js']) {
    const page = await site.open(browser, '慢速资源' + report.checks.length, 'classic');
    observe(page);
    await queue(page, 4);
    await start(page);
    await playing(page);
    await page.evaluate(() => {
      const { audio } = window.listeningQA();
      const a = audio.audio;
      window.heldResource = { audio: a, start: a.currentTime, events: [] };
      for (const name of ['pause', 'loadstart', 'waiting', 'error']) {
        a.addEventListener(name, () => window.heldResource.events.push(name));
      }
    });
    let late;
    await page.route(url => url.pathname.endsWith('/' + resource), route => { late = route; }, { times: 1 });
    await page.locator('.ms-tabs [data-ms-tab=me]').click();
    await page.locator('.ms-page [data-ms-action=personal-settings]').click();
    await page.locator('.ms-profile-dialog [data-ms-action=theme]').click();
    const began = Date.now();
    await page.locator('[name=tongpin-material][value=glass]').evaluate(input => input.click());
    const retry = page.locator('[data-theme-retry]');
    const available = await retry.waitFor({ timeout: 11000 }).then(() => true, () => false);
    const elapsed = Date.now() - began;
    await shot(page, 'stalled-' + resource);
    if (available) {
      await retry.click();
      await sync(page, 'glass');
      await shot(page, 'retried-' + resource);
    }
    await late?.continue().catch(() => {});
    await page.waitForTimeout(550);
    const state = await page.evaluate(() => {
      const { audio, start, events } = window.heldResource;
      const links = [...document.querySelectorAll('link[href*="liquid-glass"]')];
      return { same: audio === window.listeningQA().audio.audio, elapsed: audio.currentTime - start, events,
        glass: document.documentElement.hasAttribute('data-tongpin-glass'),
        stale: document.documentElement.hasAttribute('data-tongpin-glass-unavailable'),
        sheets: links.filter(link => link.media === 'all').length,
        retryVisible: !!document.querySelector('[data-theme-retry]')?.getClientRects().length };
    });
    check('stalled request, explicit retry and late completion ' + resource,
      late && available && state.same && state.elapsed > 2 && !state.events.length
      && state.glass && !state.stale && !state.retryVisible && state.sheets === 2, { retryAfterMs: elapsed, ...state });
    await page.context().close();
  }
}

try {
  for (const test of process.argv[5] === 'hanging' ? [hanging] : [typing, () => typing(true), stress, degraded, hanging]) {
    try { await test(); }
    catch (error) {
      console.error(test.name, error.message.slice(0, 400));
      report.errors.push(test.name + ' ' + error.message.slice(0, 300));
      for (const ctx of browser.contexts()) await ctx.close().catch(() => {});
    }
  }
} finally {
  await browser.close();
  await site.app.close();
  report.ok = !report.errors.length && report.checks.every(entry => entry.pass);
  await writeFile(join(folder, 'lifecycle.json'), JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
}
