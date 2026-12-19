// node scripts/verify-room-search-sheet.mjs <checkout> <new-output-dir> [chromium|webkit]
// Two isolated listeners. Test the sheet's real grip, then request the last song by touch.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { browserFor, fixture, joinPair } from './qa/listening-fixture.mjs';

const [source, folder, engine = 'chromium'] = process.argv.slice(2);
assert.ok(source && folder && ['chromium', 'webkit'].includes(engine));
const directory = join(folder, engine);
const sizes = [[390, 844, 47, 34], [320, 568, 20, 16], [390, 422, 47, 0], [320, 320, 20, 0],
  [667, 320, 0, 20], [412, 455, 20, 24], [390, 699, 47, 34], [390, 700, 47, 34], [390, 844, 47, 34]];
await mkdir(directory, { recursive: true });

function inspect() {
  const dialog = document.querySelector('#search-dialog');
  const grip = dialog.querySelector('.room-search-grip');
  const list = dialog.querySelector('#search-results');
  const last = list.querySelector('.search-result:last-child [data-action="add"]');
  const rect = el => {
    const { x, y, width, height } = el.getBoundingClientRect();
    return [x, y, width, height].map(value => Math.round(value * 10) / 10);
  };
  const probe = el => {
    const [x, y, width, height] = rect(el);
    const hits = [.18, .5, .82].map(k => el.contains(document.elementFromPoint(x + width / 2, y + height * k)));
    return { rect: [x, y, width, height], hits, disabled: el.disabled };
  };
  const pane = grip.querySelector('tongpin-glass-pane');
  const mark = getComputedStyle(grip, '::before');
  const ring = getComputedStyle(grip);
  const ringTop = rect(grip)[1] - parseFloat(ring.outlineWidth) - parseFloat(ring.outlineOffset);
  const hasFocus = grip.matches(':focus-visible') && ring.outlineStyle !== 'none' && parseFloat(ring.outlineWidth) >= 2;
  return {
    hasFocus, ringTop, dialog: rect(dialog), grip: probe(grip), close: probe(dialog.querySelector('[data-action="close-dialog"]')),
    expanded: dialog.classList.contains('room-search-expanded'), aria: grip.getAttribute('aria-expanded'),
    label: grip.getAttribute('aria-label'), focused: grip === document.activeElement,
    glass: document.documentElement.hasAttribute('data-tongpin-glass'),
    coat: !!pane, canvases: (pane?.shadowRoot || pane)?.querySelectorAll('canvas').length ?? 0,
    bar: [parseFloat(mark.width), parseFloat(mark.height)], input: probe(dialog.querySelector('#song-search')),
    tab: probe(dialog.querySelector('[data-scope=local]')), overflow: dialog.scrollWidth - dialog.clientWidth,
    rows: list.children.length, visible: rect(list), rest: list.scrollHeight - list.clientHeight - list.scrollTop,
    last: probe(last),
  };
}

const browser = await browserFor(engine);
const report = [];
try {
  for (const theme of ['classic', 'glass']) {
    const lab = await fixture({ source, platform: 'netease', count: 18 });
    const pages = [];
    const test = { theme, states: [], sizes: [], errors: [], ok: false };
    try {
      const page = await lab.open(browser, '点歌甲', theme, { viewport: { width: 390, height: 844 }, hasTouch: true });
      pages.push(page);
      const peer = await lab.open(browser, '点歌乙', theme === 'glass' ? 'classic' : 'glass',
        { viewport: { width: 390, height: 844 }, hasTouch: true });
      pages.push(peer);
      for (const p of pages) {
        p.setDefaultTimeout(7500);
        p.on('pageerror', error => test.errors.push(error.name));
      }
      await joinPair(page, peer);
      const trigger = page.locator('.ms-room-actions [data-ms-action=search]');
      await trigger.tap();
      const dialog = page.locator('#search-dialog.room-search-sheet');
      const grip = dialog.locator('.room-search-grip');
      const input = dialog.locator('#song-search');
      const last = dialog.locator('#search-results .search-result:last-child [data-action=add]');
      await input.fill('连续播放');
      await input.press('Enter');
      await last.waitFor();
      const record = async (name, expanded, material = theme) => {
        await wait(470);
        const state = await page.evaluate(inspect);
        const pass = state.expanded === expanded && state.aria === String(expanded) && state.grip.hits.every(Boolean)
          && state.label === (expanded ? '收起搜索面板' : '展开搜索面板') && state.glass === (material === 'glass')
          && (name !== 'keyboard' || (state.hasFocus && state.ringTop >= state.dialog[1]))
          && !state.coat && state.bar[0] > 0 && state.bar[1] > 0;
        if (name === 'initial' || name === 'keyboard') {
          await page.screenshot({ path: join(directory, theme + '-' + name + '.png'), scale: 'css' });
        }
        test.states.push({ name, pass, ...state });
      };
      await record('initial', false);
      await grip.tap();
      await record('tap', true);
      await grip.press('Space');
      await record('keyboard', false);
      const box = await grip.boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + 12);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2, box.y - 270, { steps: 16 });
      await page.mouse.up();
      await record('drag', true);
      if (engine === 'chromium') {
        const session = await page.context().newCDPSession(page);
        const swipe = async distance => {
          const box = await grip.boundingBox();
          const x = box.x + box.width / 2;
          const y = box.y + 12;
          const touch = (type, delta) => session.send('Input.dispatchTouchEvent', {
            type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: y + delta, id: 1 }],
          });
          await touch('touchStart', 0);
          for (let i = 1; i <= 12; i++) await touch('touchMove', distance * i / 12);
          await touch('touchEnd');
        };
        await swipe(260);
        await record('touch-down', false);
        await swipe(-260);
        await record('touch-up', true);
        await session.detach();
      }
      const flip = mode => page.evaluate(async material => (await import('./theme.js')).setAppearance(material), mode);
      const other = theme === 'classic' ? 'glass' : 'classic';
      await flip(other);
      await record('switch', true, other);
      await flip(theme);
      await record('return', true);
      for (const [i, [width, height, top, bottom]] of sizes.entries()) {
        await page.setViewportSize({ width, height });
        await page.evaluate(([a, b]) => {
          document.documentElement.style.setProperty('--tp-safe-top', a + 'px');
          document.documentElement.style.setProperty('--tp-safe-bottom', b + 'px');
        }, [top, bottom]);
        await wait(360);
        if (await grip.getAttribute('aria-expanded') === 'false') {
          await grip.tap();
          await wait(360);
        }
        await dialog.locator('#search-results').evaluate(el => { el.scrollTop = el.scrollHeight; });
        await wait(230);
        const state = await page.evaluate(inspect);
        const [, y, , h] = state.last.rect;
        const hit = [state.input, state.tab, state.close, state.grip].every(el => el.hits[1]);
        const pass = hit && state.last.hits.every(Boolean) && !state.last.disabled && y >= top && y + h <= height - bottom + 1
          && state.rows === 18 && state.expanded && Math.abs(state.rest) < 2 && state.overflow < 1
          && state.dialog[1] >= top - 1 && !state.coat && state.glass === (theme === 'glass');
        const shot = [theme, i, width, height].join('-') + '.png';
        test.sizes.push({ width, height, top, bottom, pass, shot, ...state });
        await page.screenshot({ path: join(directory, shot), scale: 'css' });
      }
      const id = await last.getAttribute('data-id');
      const [x, y, width, height] = test.sizes.at(-1).last.rect;
      await page.touchscreen.tap(x + width / 2, y + height / 2);
      await Promise.all(pages.map(p => p.waitForFunction(key => {
        const s = window.listeningQA().store.getState();
        return s.current?.id === key || s.queue.includes(key);
      }, id)));
      // A successful room request closes its own sheet.
      await page.locator('#search-dialog').waitFor({ state: 'hidden' });
      await wait(420);
      test.committed = await Promise.all(pages.map(p => p.evaluate(key => {
        const s = window.listeningQA().store.getState();
        return { current: s.current?.id === key, queued: s.queue.filter(t => t === key).length, connected: s.connected };
      }, id)));
      test.written = test.committed.every(s => s.connected && Number(s.current) + s.queued === 1);
      test.focus = await trigger.evaluate(button => document.activeElement === button);
      test.ok = test.states.every(r => r.pass) && test.sizes.every(r => r.pass) && test.written
        && test.focus && !test.errors.length;
    } catch (error) {
      test.exception = error.name;
      console.error(theme, error.name, error.stack?.match(/verify-room-search-sheet\.mjs:\d+/)?.[0]);
    } finally {
      console.log(theme, test.states.filter(r => !r.pass).map(s => s.name), test.sizes.filter(r => r.pass).length,
        test.written, test.focus, test.ok);
      report.push(test);
      await writeFile(join(directory, 'checks.json'), JSON.stringify(report, null, 2) + '\n');
      await Promise.all(pages.map(p => p.context().close()));
      await lab.app.close();
    }
  }
} finally {
  await browser.close();
}
assert.ok(report.length === 2 && report.every(row => row.ok));
