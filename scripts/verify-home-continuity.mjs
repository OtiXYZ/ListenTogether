// node scripts/verify-home-continuity.mjs <checkout> <file.json> [chromium|webkit]
// While a control is held, a second listener adds a real queue item over HTTP.
// Confirm the same element receives pointerup and preserves native scrolling.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { browserFor, fixture, joinPair } from './qa/listening-fixture.mjs';
const [source, file, engine = 'chromium'] = process.argv.slice(2);
const browser = await browserFor(engine);
const report = { engine, rows: [], ok: false };
const save = () => writeFile(file, JSON.stringify(report, null, 2) + '\n');
try {
  for (const theme of ['classic', 'glass']) {
    const lab = await fixture({ source, count: 10, duration: 90 });
    const pages = [];
    try {
      const host = await lab.open(browser, '同房更新', 'classic');
      pages.push(host);
      const guest = await lab.open(browser, '首页操作', theme, { viewport: { width: 390, height: 670 } });
      pages.push(guest);
      await joinPair(host, guest);
      const ids = await host.evaluate(async () => (await window.listeningQA().store.searchTracks('fixture',
        { platform: 'bilibili' })).tracks.map(t => t.id));
      const add = async index => {
        await host.evaluate(id => window.listeningQA().store.addTrack(id).then(() => {}), ids[index]);
        await guest.waitForFunction(id => {
          const state = window.listeningQA().store.getState();
          return state.queue.includes(id) || state.currentId === id;
        }, ids[index]);
        await wait(130);
      };
      await add(0);
      await guest.locator('.ms-tabs [data-ms-tab=home]').click();
      const main = guest.locator('.ms-home-page');
      await main.waitFor();
      await wait(850);
      for (const [i, mode] of ['search', 'chart', 'scroll'].entries()) {
        const row = { theme, mode };
        report.rows.push(row);
        const item = main.locator(mode === 'chart' ? '.listening-platform-card' : '.listening-search').first();
        await item.waitFor();
        if (mode !== 'scroll') {
          await item.scrollIntoViewIfNeeded();
          const box = await item.boundingBox();
          await guest.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        }
        row.before = await item.evaluate((button, mode) => {
          const node = button.closest('.ms-home-page');
          if (mode === 'scroll') node.scrollTop = 120;
          window.holdProof = { button, node, clicks: 0 };
          button.addEventListener('click', () => window.holdProof.clicks++, { once: true });
          return { top: node.scrollTop, height: node.scrollHeight, width: node.clientWidth };
        }, mode);
        if (mode !== 'scroll') await guest.mouse.down();
        await add(i + 1);
        row.after = await main.evaluate(node => ({
          same: node === window.holdProof.node, top: node.scrollTop, held: window.holdProof.button.isConnected,
          count: window.listeningQA().store.getState().queue.length,
        }));
        if (mode !== 'scroll') {
          await guest.mouse.up();
          await wait(500);
          row.clicks = await guest.evaluate(() => window.holdProof.clicks);
          if (mode === 'search') {
            row.opened = await guest.locator('#search-dialog[open]').isVisible();
            if (row.opened) {
              await guest.locator('#search-dialog [data-action=close-dialog]').click();
              await guest.locator('#search-dialog[open]').waitFor({ state: 'hidden' });
            }
          } else {
            row.opened = await guest.locator('.ms-home-feed-page').isVisible();
            if (row.opened) {
              await guest.locator('.ms-detail-header [data-ms-action=back]').click();
              await main.waitFor();
            }
          }
          await wait(500);
        }
        row.ok = row.after.same && (mode === 'scroll' ?
          row.before.top > 40 && Math.abs(row.before.top - row.after.top) < 1 :
          row.after.held && row.opened && row.clicks === 1);
        console.log(theme, mode, row.ok, row.after);
        await save();
      }
    } finally {
      await Promise.all(pages.map(p => p.context().close()));
      await lab.app.close();
    }
  }
  assert.equal(report.rows.length, 6);
  assert.ok(report.rows.every(row => row.ok));
  report.ok = true;
} finally { await save(); await browser.close(); }
