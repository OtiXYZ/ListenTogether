// node scripts/verify-search-hold.mjs <checkout> <new-dir> [chromium|webkit] [solo|room] [runs]
// Update one search row while holding the last row's button, then release it.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { browserFor, fixture, joinPair, playing, queue, start } from './qa/listening-fixture.mjs';

const [source, out, engine = 'chromium', variant = 'solo', runs = '1'] = process.argv.slice(2);
assert.ok(source && out && ['solo', 'room'].includes(variant) && ['chromium', 'webkit'].includes(engine));
assert.ok(Number.isSafeInteger(+runs) && +runs > 0);
const modes = engine === 'chromium' ? ['touch', 'mouse', 'keyboard'] : ['mouse', 'keyboard'];
const room = variant === 'room';
await mkdir(out);
const browser = await browserFor(engine);

async function attempt(round, theme, key) {
  const lab = await fixture({ source, count: 18, duration: 100, platform: 'netease' });
  const row = { round, engine, theme, key, variant, calls: [], errors: [], ok: false };
  const armed = Promise.withResolvers();
  const delayed = Promise.withResolvers();
  const pages = [];
  try {
    const page = await lab.open(browser, '搜索按下', theme, {
      viewport: { width: 390, height: 812 }, hasTouch: key === 'touch', isMobile: key === 'touch',
    });
    pages.push(page);
    if (room) pages.push(await lab.open(browser, '同步点歌', 'classic'));
    for (const p of pages) {
      p.setDefaultTimeout(7000);
      p.on('pageerror', error => row.errors.push(error.name));
    }
    const host = pages.at(-1);
    if (room) await joinPair(host, page);
    await queue(host, 1, 'netease');
    await start(host);
    await playing(page);
    if (room) {
      await page.locator('.ms-room-header:visible').first().waitFor();
      await page.locator('.ms-room-actions [data-ms-action=search]').click();
    } else await page.locator('.listening-search:visible').first().click();
    const input = page.locator('#search-dialog #song-search');
    await input.fill('按住另一首');
    await input.press('Enter');
    const ids = lab.tracks.map(t => t.id);
    const [a, b] = ids.slice(-2);
    const action = room ? 'add' : 'solo-next';
    const target = id => page.locator(`#search-results [data-action="${action}"][data-id="${id}"]`);
    const second = target(b);
    await second.evaluate(button => button.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await page.waitForTimeout(475);

    // In solo mode hold the first request. In a room, the other user triggers the change.
    await page.route(url => url.origin === lab.origin && url.pathname === '/api/room', async route => {
      const req = route.request();
      if (req.method() === 'POST') {
        const { action: type, trackId } = req.postDataJSON();
        if (['play-next', 'enqueue', 'select'].includes(type)) row.calls.push({ type, index: ids.indexOf(trackId) });
        if (trackId === a && !room) {
          armed.resolve();
          await delayed.promise;
        }
      }
      return route.continue();
    });
    if (!room) {
      await target(a).click();
      await Promise.race([armed.promise, page.waitForTimeout(2000)]);
      assert.equal(row.calls[0]?.index, 16);
    }
    if (key === 'keyboard') await second.focus();
    await page.waitForTimeout(85);
    const pt = await second.evaluate(node => {
      const r = node.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      if (!node.contains(document.elementFromPoint(x, y))) throw new Error('covered');
      const area = document.querySelector('#search-results');
      const rows = [...area.querySelectorAll('.search-result')];
      const canvases = [...area.querySelectorAll('canvas')];
      window.points = [];
      for (const type of ['click', 'pointerdown', 'pointercancel', 'pointerup', 'keydown', 'keyup']) {
        document.addEventListener(type, event => {
          const t = event.target.closest('[data-action]');
          window.points.push({ type, role: t?.dataset.action, expected: t === node,
            trackIndex: rows.indexOf(t?.closest('.search-result')) });
        }, true);
      }
      window.observePress = () => ({
        attached: node.isConnected, stable: document.elementFromPoint(x, y)?.closest('[data-action]') === node,
        initial: rows.length, retained: rows.filter(item => item.isConnected).length,
        canvases: canvases.length, kept: canvases.filter(item => item.isConnected).length,
        active: document.activeElement === node, scrolled: area.scrollTop,
      });
      return { x, y };
    });
    const contact = key === 'touch' ? await page.context().newCDPSession(page) : null;
    if (contact) await contact.send('Input.dispatchTouchEvent', {
      type: 'touchStart', touchPoints: [{ ...pt, radiusX: 2, radiusY: 2, force: 0.8 }],
    });
    else if (key === 'mouse') {
      await page.mouse.move(pt.x, pt.y);
      await page.mouse.down();
    } else await page.keyboard.down('Space');

    if (room) await host.evaluate(id => window.listeningQA().store.addTrack(id).then(() => true), a);
    else delayed.resolve();
    await page.waitForFunction(id => window.listeningQA().store.getState().queue.includes(id), a);
    await page.waitForTimeout(137);
    row.during = await page.evaluate(() => window.observePress());
    if (contact) await contact.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    else if (key === 'mouse') await page.mouse.up();
    else await page.keyboard.up('Space');
    await page.waitForTimeout(750);
    const state = p => p.evaluate(ids => {
      const { store, audio } = window.listeningQA();
      const s = store.getState(), el = audio.audio;
      return { queue: s.queue.map(id => ids.indexOf(id)), paused: el.paused,
        t: el.currentTime, current: s.currentId === ids[0], ready: el.readyState };
    }, ids);
    row.end = await state(page);
    if (room) row.peer = await state(host);
    row.events = await page.evaluate(() => window.points);
    const expected = room ? [16, 17] : [17, 16];
    const listeners = room ? [row.end, row.peer] : [row.end];
    row.landed = listeners.every(s => JSON.stringify(expected) === JSON.stringify(s.queue));
    assert.ok(row.landed);
    assert.deepEqual(row.calls, room ? [{ type: 'enqueue', index: 17 }] :
      [{ type: 'play-next', index: 16 }, { type: 'play-next', index: 17 }]);
    assert.equal(row.during.initial, 18);
    assert.ok(row.during.attached && row.during.stable && row.during.retained >= 17);
    assert.ok(key !== 'keyboard' || row.during.active);
    assert.ok(listeners.every(s => s.current && s.ready >= 3 && !s.paused && s.t > 0));
    assert.deepEqual(row.errors, []);
    row.ok = true;
  } catch (error) {
    row.error = error.name;
    row.line = error.stack?.match(/search-hold\.mjs:\d+/)?.[0];
  } finally {
    delayed.resolve();
    for (const page of pages) await page.context().close();
    await lab.app.close();
    await writeFile(join(out, `${round}-${theme}-${key}.json`), JSON.stringify(row, null, 2) + '\n', { flag: 'wx' });
    console.log(round, variant, theme, key, !!row.landed, row.during?.retained, row.end?.queue, row.ok, row.line || '');
    if (!row.ok) process.exitCode = 1;
  }
}

try {
  for (let n = 1; n <= +runs; n++) {
    for (const theme of ['classic', 'glass']) for (const key of modes) await attempt(n, theme, key);
  }
} finally {
  await browser.close();
}
