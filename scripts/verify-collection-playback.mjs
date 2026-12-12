// node scripts/verify-collection-playback.mjs <checkout> <results> [chromium|webkit]
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { browserFor, fixture, playing, queue, start } from './qa/listening-fixture.mjs';

const [source, dir, engine = 'chromium'] = process.argv.slice(2);
const output = resolve(dir, engine);
await mkdir(output, { recursive: true });
const browser = await browserFor(engine);
const site = await fixture({ source, duration: 32, count: 45, platform: 'netease' });
const results = [];
try {
  for (const theme of ['classic', 'glass']) {
    const page = await site.open(browser, '操作中换歌' + theme, theme, {
      viewport: { width: 360, height: 720 }, hasTouch: true,
    });
    const run = { theme, observations: [], errors: [] };
    results.push(run);
    page.on('pageerror', error => run.errors.push(error.name));
    page.setDefaultTimeout(6500);
    await queue(page, 3, 'netease');
    await start(page);
    await playing(page);
    await page.locator('.ms-tabs [data-ms-tab="library"]').tap();
    const library = page.locator('.ms-library-page');
    await library.locator('[data-ms-action="import"]').first().tap();
    await page.locator('#playlist-url').fill('https://music.163.com/playlist?id=48101');
    await page.locator('#import-submit').tap();
    await library.getByRole('button', { name: /菜单验证歌单/ }).tap();
    const row = page.locator('#ms-collection-results .ms-track').last();
    await row.waitFor();
    const trigger = row.locator('tongpin-glass-menu button:visible, .tg-menu-fallback button[popovertarget]:visible').first();
    const menu = page.locator('.tg-menu-items[data-menu-open]:visible, .tg-track-menu-popup:visible');
    const target = site.tracks[44].id;
    async function open() {
      if (await menu.isVisible()) return;
      await row.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await page.waitForTimeout(350);
      await trigger.tap();
      await menu.waitFor();
      await page.waitForTimeout(350);
    }
    async function during(event, action) {
      await open();
      const anchored = await row.elementHandle();
      const original = await menu.elementHandle();
      const y = (await row.boundingBox()).y;
      await page.screenshot({ path: join(output, theme + '-' + event + '-before.png') });
      await action();
      await page.waitForTimeout(500);
      const kept = await original.evaluate(el => el.isConnected && el.getBoundingClientRect().height > 0);
      const intact = await anchored.evaluate(el => el.isConnected);
      const delta = Math.abs((await row.boundingBox()).y - y);
      const focused = await row.evaluate(el => el.contains(document.activeElement));
      const visible = await menu.isVisible();
      run.observations.push({ event, kept, intact, delta, focused, visible });
      await page.screenshot({ path: join(output, theme + '-' + event + '-after.png') });
      await anchored.dispose();
      await original.dispose();
    }
    async function holdAction(title) {
      const button = menu.getByText(title, { exact: true });
      await button.scrollIntoViewIfNeeded();
      const box = await button.boundingBox();
      assert.ok(box);
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
    }
    // While the menu for song 45 is open, the first song ends. A separate
    // favourite update and skip don't affect any action on row 45 either.
    await during('natural', async () => {
      await page.evaluate(() => window.listeningQA().store.seek(30));
      await playing(page, 1);
    });
    if (await menu.isVisible()) {
      await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'hidden' });
    }
    const filter = page.locator('.ms-collection-filter input');
    await filter.fill('连续播放 45');
    await filter.blur();
    assert.equal(await page.locator('#ms-collection-results .ms-track:visible').count(), 1);
    await during('other-like', () => page.evaluate(id => window.listeningQA().store.toggleLike(id), site.tracks[9].id));
    await during('other-next', async () => {
      await page.evaluate(() => window.listeningQA().store.skipSoloTrack());
      await playing(page, 2);
    });
    run.filtered = await filter.inputValue() === '连续播放 45'
      && await page.locator('#ms-collection-results .ms-track:visible').count() === 1;
    // A changed action must invalidate the old menu. In particular never
    // deliver an in-flight press to a different song or reverse a new like.
    await during('own-like', async () => {
      await holdAction('收藏');
      await page.evaluate(id => window.listeningQA().store.toggleLike(id), target);
      await page.mouse.up();
    });
    await open();
    await menu.getByText('取消收藏', { exact: true }).waitFor();
    await holdAction('存到歌单');
    await page.evaluate(id => window.listeningQA().store.toggleLike(id), site.tracks[8].id);
    await page.mouse.up();
    const form = page.locator('#solo-save-form');
    await page.waitForTimeout(650);
    run.saveWhileUpdating = await form.isVisible();
    if (!run.saveWhileUpdating) {
      await open();
      await menu.getByText('存到歌单', { exact: true }).tap();
    }
    await form.waitFor();
    await page.locator('#info-dialog[open] [data-action="close-dialog"]').first().tap();
    await page.locator('#solo-save-form').waitFor({ state: 'hidden' });
    await page.waitForTimeout(500);
    run.returned = await row.evaluate(el => el.contains(document.activeElement));
    run.matches = await page.evaluate(([target, current]) => {
      const state = window.listeningQA().store.getState();
      return state.currentId === current && state.liked.includes(target) && !state.queue.includes(target);
    }, [target, site.tracks[2].id]);
    const changed = run.observations.at(-1);
    run.ok = run.observations.slice(0, 3).every(x => x.kept && x.intact && x.visible && x.delta < 2)
      && !changed.kept && !changed.visible && changed.focused && run.saveWhileUpdating && run.filtered && run.returned && run.matches && !run.errors.length;
    await page.context().close();
  }
  assert.ok(results.every(r => r.ok), JSON.stringify(results));
} finally {
  await browser.close();
  await site.app.close();
  await writeFile(join(output, 'updates.json'), JSON.stringify(results, null, 2));
}
