// node scripts/verify-home-menu-continuity.mjs <checkout> <file.json> [chromium|webkit]
// Queue an adjacent song during a press, then another while its menu is
// open. Changing the selected song itself must retire the original action.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { STARTER_TRACKS } from '../server/recommendations.js';
import { browserFor, fixture, joinPair, queue } from './qa/listening-fixture.mjs';

const [source, file, engine = 'chromium'] = process.argv.slice(2);
const browser = await browserFor(engine);
const report = { engine, rows: [], ok: false };
async function exercise(theme, surface) {
  const row = { theme, surface };
  report.rows.push(row);
  const lab = await fixture({ source, count: 5, duration: 90,
    homeCharts: async platform => platform === 'netease' ? STARTER_TRACKS : [],
  });
  const pages = [];
  try {
    const host = await lab.open(browser, '房主点歌', 'classic');
    pages.push(host);
    const guest = await lab.open(browser, '共听点歌', theme, { viewport: { width: 390, height: 780 } });
    pages.push(guest);
    await joinPair(host, guest);
    await queue(host, 3);
    await guest.locator('.ms-tabs [data-ms-tab="home"]').click();
    if (surface === 'chart') {
      await guest.locator('[data-platform-card="chart"]').click();
      await guest.locator('[data-ms-action="home-music-chart-tab"][data-ms-id="netease"]').click();
    }
    const list = guest.locator(surface === 'chart'
      ? '.ms-home-feed-page [data-chart-platform="netease"] > .listening-platform-results:not([inert])'
      : '[data-home-shelf="for-you"]');
    const songs = list.locator('[data-listening-track]');
    await songs.nth(2).waitFor();
    await guest.waitForFunction(() => !document.querySelector('.listening-chart-outgoing'));
    const first = songs.first();
    const control = first.locator('.tg-menu-trigger:visible, summary:visible');
    const menu = guest.locator('.tg-track-menu-popup:visible, .tg-menu-items[data-menu-open]:visible, details[open] .tg-menu-items:visible');
    if (theme === 'glass') await first.locator('tongpin-glass-menu > button:visible').waitFor();
    await control.scrollIntoViewIfNeeded();
    const box = await control.boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    const sample = () => control.evaluate((node, point) => ({
      hit: node.contains(document.elementFromPoint(point.x, point.y)),
      same: window.savedMenuButton === node,
    }), { x, y });
    const enqueue = async index => {
      const song = songs.nth(index);
      const id = await song.getAttribute('data-listening-track');
      await host.evaluate(id => window.listeningQA().store.addTrack(id).then(() => {}), id);
      await guest.waitForFunction(id => window.listeningQA().store.getState().queue.includes(id), id);
      await song.locator('.listening-track-play:disabled').waitFor({ state: 'attached' });
    };
    await control.evaluate(node => { window.savedMenuButton = node; });
    row.before = await sample();
    await guest.mouse.move(x, y);
    await guest.mouse.down();
    await enqueue(2);
    row.held = await sample();
    await guest.mouse.up();
    if (!row.before.hit || !row.held.hit || !row.held.same) {
      row.ok = false;
      return;
    }
    await menu.waitFor();
    await enqueue(1);
    row.kept = await menu.getByText('加入待播列表', { exact: true }).isVisible();
    await enqueue(0);
    await menu.waitFor({ state: 'hidden' });
    row.retired = await guest.evaluate(() => !window.savedMenuButton.isConnected);
    await control.click();
    const added = menu.getByText('已在播放列表', { exact: true });
    await added.waitFor();
    row.disabled = await added.evaluate(node => Boolean(node.closest('[disabled], [aria-disabled=true], [data-disabled]')));
    row.ok = row.kept && row.retired && row.disabled;
    console.log(theme, surface, row.ok);
  } finally {
    await Promise.all(pages.map(page => page.context().close()));
    await lab.app.close();
  }
}
try {
  for (const theme of ['classic', 'glass']) {
    for (const surface of ['home', 'chart']) await exercise(theme, surface);
  }
  assert.equal(report.rows.length, 4);
  assert.ok(report.rows.every(row => row.ok));
  report.ok = true;
} finally {
  await writeFile(file, JSON.stringify(report, null, 2) + '\n');
  await browser.close();
}
