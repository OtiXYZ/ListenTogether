// node scripts/verify-search-safe-area.mjs <checkout> <results> [chromium|webkit]
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { browserFor, fixture } from './qa/listening-fixture.mjs';

const [source, dir, engine = 'chromium'] = process.argv.slice(2);
const output = resolve(dir, engine);
await mkdir(output, { recursive: true });
const browser = await browserFor(engine);
const site = await fixture({ source, platform: 'netease', count: 18 });
const report = { engine, cases: [], errors: [] };
const save = () => writeFile(join(output, 'search.json'), JSON.stringify(report, null, 2));
const shot = (page, name) => page.screenshot({ path: join(output, name + '.png'), animations: 'disabled', scale: 'css' });
const sizes = [[412, 915, 50, 48], [320, 568, 20, 16], [320, 320, 20, 0], [390, 422, 47, 0],
  [520, 780, 0, 0], [540, 812, 0, 0], [541, 812, 0, 0], [650, 812, 0, 0], [651, 812, 0, 0], [667, 320, 0, 20]];
try {
  for (const material of ['classic', 'glass']) {
    const page = await site.open(browser, '窄屏搜索' + report.cases.length, material,
      { viewport: { width: 412, height: 915 }, hasTouch: true });
    page.on('pageerror', e => report.errors.push(e.name));
    const open = page.locator('.listening-search:visible').first();
    await open.tap();
    const input = page.locator('#song-search');
    await input.fill('连续播放');
    await input.press('Enter');
    const item = page.locator('#search-results .search-result').last();
    await item.waitFor();
    await page.waitForTimeout(500);
    for (const [width, height, top, bottom] of sizes) {
      await page.setViewportSize({ width, height });
      await page.evaluate(([top, bottom]) => {
        document.documentElement.style.setProperty('--tp-safe-top', top + 'px');
        document.documentElement.style.setProperty('--tp-safe-bottom', bottom + 'px');
      }, [top, bottom]);
      await page.waitForTimeout(150);
      await item.locator('[data-action=solo-play]').evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await page.waitForTimeout(250);
      const data = await item.evaluate(row => {
        const dialog = row.closest('dialog');
        const rect = el => {
          const { x, y, width, height } = el.getBoundingClientRect();
          return [x, y, width, height].map(Math.round);
        };
        const buttons = [...row.querySelectorAll('[data-solo-search] button'), dialog.querySelector('[data-action=close-dialog]')];
        return { rect: rect(dialog), overflow: dialog.scrollWidth - dialog.clientWidth,
          buttons: buttons.map(el => {
            const { x, y, width, height } = el.getBoundingClientRect();
            return { name: el.dataset.action, box: rect(el), hit: el.contains(document.elementFromPoint(x + width / 2, y + height / 2)) };
          }) };
      });
      const pass = data.rect[1] >= top && data.overflow <= 1 && data.buttons.length === 5 &&
        data.buttons.every(({ box: [x, y, w, h], hit }) => hit && x >= 0 && x + w <= width + 1 && y >= top &&
          y + h <= height - bottom + 1 && w >= 44 && h >= 44);
      console.log(pass ? 'OK' : 'FAIL', material, width, height, pass ? '' : JSON.stringify(data));
      report.cases.push({ material, width, height, top, bottom, pass, ...data });
      await shot(page, [material, width, height].join('-'));
      await save();
    }
    await page.setViewportSize({ width: 320, height: 610 });
    await item.locator('[data-action=solo-play]').tap();
    await page.waitForFunction(() => {
      const { audio, store } = window.listeningQA();
      return store.getState().current?.title === '连续播放 18' && !audio.audio.paused && audio.audio.currentTime > .2;
    });
    const closed = () => page.locator('#search-dialog[open]').waitFor({ state: 'hidden', timeout: 1800 })
      .then(() => true, () => false);
    const reset = async () => {
      if (await input.isVisible()) await page.locator('#search-dialog [data-action=close-dialog]').tap();
      await page.locator('#search-dialog[open]').waitFor({ state: 'hidden' });
      await open.tap();
      await input.fill('连续播放');
      await input.press('Enter');
      await item.waitFor();
    };
    const verify = (name, pass, details) => {
      report.cases.push({ material, name, pass, details });
      console.log(pass ? 'OK' : 'FAIL', material, name, JSON.stringify(details));
    };
    const dismissed = await closed();
    const focus = await open.evaluate(el => el === document.activeElement);
    await shot(page, material + '-after-play');
    verify('touch-last-result-and-play', dismissed && focus, { dismissed, focus });
    const play = n => page.locator('#search-results .search-result').nth(n - 1).locator('[data-action=solo-play]').tap();
    const active = () => page.evaluate(() => {
      const { audio, store } = window.listeningQA();
      const a = audio.audio;
      return { title: store.getState().current?.title, paused: a.paused, elapsed: a.currentTime,
        decoded: a.currentSrc ? new URL(a.currentSrc).pathname.split('/')[1] : null };
    });
    for (const mode of ['new-query', 'reopen', 'rapid', 'back-to-first', 'system-pause']) {
      await reset();
      let release, started;
      const first = new Promise(resolve => { started = resolve; });
      const gate = new Promise(resolve => { release = resolve; });
      const selections = [];
      const intercept = async route => {
        const req = route.request();
        if (req.method() === 'POST' && req.postDataJSON().action === 'select') {
          selections.push(req.postDataJSON().trackId);
          if (selections.length === 1) {
            started();
            await gate;
          }
        }
        await route.continue();
      };
      const match = url => url.pathname === '/api/room';
      await page.route(match, intercept);
      try {
        await play(mode === 'new-query' ? 4 : mode === 'reopen' ? 6 : mode === 'back-to-first' ? 8 : 1);
        await Promise.race([first, page.waitForTimeout(1500)]);
        if (mode === 'rapid') {
          await play(2);
          if (await input.isVisible()) await play(3);
        } else if (mode === 'back-to-first') {
          await play(9);
          if (await input.isVisible()) await play(8);
        } else if (mode === 'system-pause') {
          await page.evaluate(() => window.listeningQA().webMedia.handlers.onPause());
        } else {
          if (mode === 'reopen') await reset();
          await input.fill('新的查询');
          await input.press('Enter');
          await item.waitFor();
        }
      } finally { release(); }
      await page.waitForTimeout(1800);
      const selected = await active();
      const stays = await input.isVisible() && await input.inputValue() === '新的查询';
      const valid = mode === 'system-pause' ? selected.paused && await input.isVisible()
        : mode === 'back-to-first' ? selections.length === 1 && await closed() && selected.title === '连续播放 8' && selected.decoded === '7'
        : mode === 'rapid'
        ? selections.length === 2 && await closed() && selected.title === '连续播放 3' && selected.decoded === '2'
        : stays && selections.length === 1 && selected.title === (mode === 'reopen' ? '连续播放 6' : '连续播放 4');
      verify(mode, valid && (mode === 'system-pause' || !selected.paused && selected.elapsed > 0), { selections, stays, ...selected });
      await page.unroute(match, intercept);
      await save();
    }
    await page.context().close();
  }
} catch (error) {
  console.error(error.message.slice(0, 300));
  report.errors.push(error.message.slice(0, 300));
} finally {
  await browser.close();
  await site.app.close();
  report.ok = !report.errors.length && report.cases.every(c => c.pass);
  await save();
  if (!report.ok) process.exitCode = 1;
}
