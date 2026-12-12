// node scripts/verify-collection-menu.mjs <checkout> <results> [chromium|webkit]
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { browserFor, fixture } from './qa/listening-fixture.mjs';

const [source, dir, engine = 'chromium'] = process.argv.slice(2);
const output = resolve(dir, engine);
await mkdir(output, { recursive: true });
const browser = await browserFor(engine);
const site = await fixture({ source, platform: 'netease', count: 45 });
const results = [];
try {
  for (const theme of ['classic', 'glass']) {
    const page = await site.open(browser, '菜单测试' + theme, theme,
      { viewport: { width: 320, height: 620 }, hasTouch: true });
    page.setDefaultTimeout(6000);
    await page.locator('.ms-tabs [data-ms-tab="library"]').tap();
    const library = page.locator('.ms-library-page');
    await library.locator('[data-ms-action="import"]').first().tap();
    await page.locator('#playlist-url').fill('https://music.163.com/playlist?id=48101');
    await page.locator('#import-submit').tap();
    await library.getByRole('button', { name: /菜单验证歌单/ }).tap();
    const row = page.locator('#ms-collection-results .ms-track').last();
    await row.waitFor();
    assert.equal(await row.locator('.ms-track-index').textContent(), '45');
    const trigger = row.locator('tongpin-glass-menu button:visible, .tg-menu-fallback button[popovertarget]:visible').first();
    const menu = page.locator('.tg-menu-items[data-menu-open]:visible, .tg-track-menu-popup:visible');
    const assertFocus = async () => {
      await menu.waitFor({ state: 'hidden' });
      await page.waitForFunction(() => document.activeElement?.closest('.tg-track-actions')
        ?.closest('.ms-track') === document.querySelector('#ms-collection-results .ms-track:last-child'));
      await page.waitForTimeout(120);
      assert.ok(await trigger.evaluate(el => el === document.activeElement));
    };
    await row.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await trigger.press('Enter');
    await menu.waitFor();
    await page.waitForTimeout(300);
    const heights = await menu.evaluate(el => Array.from(el.querySelectorAll('button,[role=menuitem]'),
      item => item.getBoundingClientRect().height).filter(Boolean));
    assert.ok(heights.length >= 4 && heights.every(h => h >= 43.9), JSON.stringify(heights));
    await page.keyboard.press('Escape');
    await assertFocus();
    await page.screenshot({ path: join(output, theme + '-focus.png') });
    await trigger.tap();
    await menu.getByText('收藏', { exact: true }).tap();
    await row.locator('[data-ms-action=like][title=取消收藏]').waitFor({ state: 'attached' });
    await assertFocus();
    await trigger.tap();
    await menu.getByText('取消收藏', { exact: true }).waitFor();
    await menu.getByText('存到歌单', { exact: true }).tap();
    const form = page.locator('#solo-save-form');
    await form.waitFor();
    await page.locator('#info-dialog[open] [data-action="close-dialog"]').first().tap();
    await form.waitFor({ state: 'hidden' });
    await assertFocus();
    results.push({ theme, heights, focusAfterEscapeLikeAndCancel: true });
    await page.context().close();
  }
} finally {
  await browser.close();
  await site.app.close();
  await writeFile(join(output, 'menus.json'), JSON.stringify(results, null, 2));
}
