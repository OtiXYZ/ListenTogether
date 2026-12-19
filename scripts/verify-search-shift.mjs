// node scripts/verify-search-shift.mjs <checkout> <new-dir> chromium [insert|remove] [runs]
// A touch held across a favorites update in another tab must not queue the neighbor.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { browserFor, fixture, playing, queue, start } from './qa/listening-fixture.mjs';

const [source, out, engine = 'chromium', variant = 'insert', runs = '1'] = process.argv.slice(2);
assert.ok(source && out && ['insert', 'remove'].includes(variant) && engine === 'chromium');
assert.ok(Number.isSafeInteger(+runs) && +runs > 0);
await mkdir(out);
const browser = await browserFor(engine);

async function check(round, theme) {
  const lab = await fixture({ source, count: 14, platform: 'netease', duration: 110 });
  const row = { round, theme, variant, actions: [], ok: false, errors: [] };
  let page;
  try {
    page = await lab.open(browser, '列表点按', theme, {
      viewport: { width: 390, height: 812 }, hasTouch: true, isMobile: true,
    });
    const tab = await page.context().newPage();
    for (const p of [page, tab]) {
      p.setDefaultTimeout(7000);
      p.on('pageerror', error => row.errors.push(error.name));
    }
    const ids = lab.tracks.map(t => t.id);
    await queue(page, 1, 'netease');
    await page.evaluate(async tracks => {
      for (const id of tracks) await window.listeningQA().store.toggleLike(id);
    }, ids.slice(1, 10));
    await tab.goto(lab.origin + '/music.html');
    await tab.waitForFunction(() => window.listeningQA?.().audio?.audio && document.querySelector('body.session-active'));
    await tab.evaluate(() => window.listeningQA().store.searchTracks('list', { platform: 'netease' }).then(() => true));
    await page.bringToFront();
    await start(page);
    await playing(page);
    await page.locator('.listening-search:visible').first().tap();
    await page.locator('#search-scope-local').tap();
    const list = page.locator('#search-results [data-action=solo-next]');
    await list.nth(3).waitFor();
    await page.waitForTimeout(480);
    const intended = list.nth(1);
    const targetId = await intended.getAttribute('data-id');
    row.intended = ids.indexOf(targetId);
    const key = variant === 'remove' ? targetId : ids[10];
    page.on('request', req => {
      if (req.method() !== 'POST' || new URL(req.url()).pathname !== '/api/room') return;
      const { action, trackId } = req.postDataJSON();
      if (['play-next', 'select', 'enqueue'].includes(action)) row.actions.push({ action, index: ids.indexOf(trackId) });
    });
    const press = await intended.evaluate(el => {
      window.pressedSong = el;
      window.searchTouches = [];
      for (const type of ['pointerdown', 'pointercancel', 'pointerup', 'click']) {
        window.addEventListener(type, event => {
          const button = event.target.closest('button');
          window.searchTouches.push({ type, hit: button?.dataset.action, same: button === el });
        }, true);
      }
      const r = el.getBoundingClientRect();
      const x = r.x + r.width / 2, y = r.y + r.height / 2;
      if (!el.contains(document.elementFromPoint(x, y))) throw new Error('covered');
      return { x, y };
    });
    const touch = await page.context().newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchStart', touchPoints: [{ ...press, radiusX: 2, radiusY: 2, force: 0.8 }],
    });
    await tab.evaluate(id => window.listeningQA().store.toggleLike(id).then(() => true), key);
    await page.waitForFunction(({ key, variant }) =>
      window.listeningQA().store.getState().liked.includes(key) === (variant === 'insert'), { key, variant });
    await page.waitForTimeout(132);
    row.replaced = await page.evaluate(({ ids, x, y }) => {
      const btn = document.elementFromPoint(x, y)?.closest('button');
      return { action: btn?.dataset.action, id: ids.indexOf(btn?.dataset.id), same: btn === window.pressedSong,
        oldMounted: window.pressedSong.isConnected };
    }, { ids, ...press });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(620);
    row.after = await page.evaluate(ids => {
      const { store, audio } = window.listeningQA();
      const state = store.getState();
      return { queue: state.queue.map(id => ids.indexOf(id)), events: window.searchTouches,
        current: ids.indexOf(state.currentId), paused: audio.audio.paused, elapsed: audio.audio.currentTime };
    }, ids);
    row.writes = row.actions.length;
    // If the original song was removed, explicitly choose its replacement on the next tap.
    row.fresh = variant === 'insert' ? row.intended : row.replaced.id;
    assert.ok(row.intended > 0 && row.replaced.id > 0 && row.replaced.id !== row.intended);
    assert.equal(row.replaced.action, 'solo-next');
    assert.ok(row.after.events.some(event => event.type === 'pointerdown' && event.same));
    assert.equal(row.writes, 0);
    assert.deepEqual(row.after.queue, []);
    assert.ok(row.after.current === 0 && !row.after.paused && row.after.elapsed > 0);
    await page.locator(`#search-results [data-action=solo-next][data-id="${ids[row.fresh]}"]`).tap();
    await page.waitForTimeout(560);
    row.final = await page.evaluate(ids => window.listeningQA().store.getState().queue.map(id => ids.indexOf(id)), ids);
    assert.deepEqual(row.actions, [{ action: 'play-next', index: row.fresh }]);
    assert.deepEqual(row.final, [row.fresh]);
    assert.deepEqual(row.errors, []);
    row.ok = true;
  } catch (error) {
    row.err = error.name;
    row.line = error.stack?.match(/search-shift\.mjs:\d+/)?.[0];
  } finally {
    await page?.context().close();
    await lab.app.close();
    await writeFile(join(out, `${round}-${theme}.json`), JSON.stringify(row, null, 2) + '\n', { flag: 'wx' });
    console.log(round, theme, variant, row.intended, row.replaced?.id, row.after?.queue, row.actions, row.ok, row.line || '');
    if (!row.ok) process.exitCode = 1;
  }
}

try {
  for (let n = 1; n <= +runs; n++) for (const theme of ['classic', 'glass']) await check(n, theme);
} finally {
  await browser.close();
}
