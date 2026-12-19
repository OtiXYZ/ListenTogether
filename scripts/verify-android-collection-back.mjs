// Isolated loopback debug app only. Start serve-android-continuity.mjs,
// sign in with verify-android-session.mjs and leave the app in the foreground.
// node scripts/verify-android-collection-back.mjs <output> emulator-NNNN [cdpPort] [rounds] [idle|next]
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [directory, serial, port = '45200', rounds = '3', mode = 'idle'] = process.argv.slice(2);
assert.ok(['idle', 'next'].includes(mode));
assert.match(serial, /^emulator-\d+$/);
assert.match(port, /^\d+$/);
assert.ok(Number.isSafeInteger(+rounds) && +rounds > 0);
const adb = (...args) => execFileSync('adb', ['-s', serial, ...args], { maxBuffer: 16_000_000 });
const active = () => assert.ok(adb('shell', 'dumpsys', 'activity', 'activities').toString().split('\n')
  .some(line => line.includes('ResumedActivity') && line.includes('xyz.otisuki.tongpin.weakqa/')));
active();
const { chromium } = await import('playwright').catch(() => import(pathToFileURL(process.env.TONGPIN_PLAYWRIGHT ||
  join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs'))));
const output = resolve(directory);
await mkdir(output, { recursive: true });
const browser = await chromium.connectOverCDP('http://127.0.0.1:' + port, { noDefaults: true });
const page = browser.contexts()[0].pages().find(p => p.url() === 'https://127.0.0.1:4197/music/');
assert.ok(page);
page.setDefaultTimeout(8000);
const result = { mode, runs: [], errors: [], ok: false };
const save = () => writeFile(join(output, 'back.json'), JSON.stringify(result, null, 2));
page.on('pageerror', e => result.errors.push(e.name));
const capture = async name => {
  active();
  await writeFile(join(output, name + '.png'), adb('exec-out', 'screencap', '-p'));
};
const back = () => {
  active();
  adb('shell', 'input', 'keyevent', '4');
};
async function tap(locator) {
  await locator.waitFor();
  await locator.evaluate(el => el.scrollIntoView({ block: 'nearest', behavior: 'instant' }));
  await page.waitForTimeout(420);
  const [x, y] = await locator.evaluate(async el => {
    const center = () => {
      const r = el.getBoundingClientRect();
      return [r.x + r.width / 2, r.y + r.height / 2];
    };
    const before = center();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const [x, y] = center();
    if (!el.contains(document.elementFromPoint(x, y)) || Math.hypot(before[0] - x, before[1] - y) > 1) {
      throw Error('Tap target is obscured or moving');
    }
    return [x, y].map(v => String(Math.round(v * devicePixelRatio)));
  });
  active();
  adb('shell', 'input', 'tap', x, y);
}

const library = page.locator('.ms-library-page');
const playlist = library.getByRole('button', { name: /含 45 首的验收歌单/ }).first();
const rows = page.locator('#ms-collection-results .ms-track');
const last = rows.last();
const trigger = last.locator('tongpin-glass-menu button:visible, .tg-menu-fallback button[popovertarget]:visible').first();
const popup = page.locator('.tg-menu-items[data-menu-open]:visible, .tg-track-menu-popup:visible');
async function restored() {
  await popup.waitFor({ state: 'hidden' });
  await page.waitForTimeout(460);
  return await rows.count() === 45 && await last.evaluate(el => el.contains(document.activeElement));
}

try {
  await page.locator('body.session-active').waitFor();
  for (let i = 1; i <= +rounds; i++) for (const theme of ['classic', 'glass']) {
    const run = { theme, round: i };
    result.runs.push(run);
    const tag = i + '-' + theme;
    await page.evaluate(async material => (await import('./theme.js')).setAppearance(material), theme);
    await page.waitForFunction(material => document.documentElement.hasAttribute('data-tongpin-glass') ===
      (material === 'glass'), theme);
    if (!await library.isVisible()) await tap(page.locator('.ms-tabs [data-ms-tab=library]'));
    await library.waitFor();
    if (!await playlist.count()) {
      await tap(library.locator('[data-ms-action=import]').first());
      await page.locator('#playlist-url').fill('https://music.163.com/playlist?id=48101');
      await tap(page.locator('#import-submit'));
    }
    await tap(playlist);
    await last.waitFor();
    if (mode === 'next' && result.runs.length === 1) {
      await tap(page.locator('.ms-collection-play-all'));
      await page.waitForFunction(() => document.querySelector('.ms-mini-play')?.getAttribute('aria-pressed') === 'true'
        && document.querySelector('audio#client-audio')?.currentTime > .2);
    }
    await last.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await page.waitForTimeout(450);
    assert.equal(await rows.count(), 45);
    assert.equal(await last.locator('[data-ms-id]').first().getAttribute('data-ms-id'), 'netease:48145');
    run.current = await last.evaluate(el => el.classList.contains('ms-track-current'));
    await tap(trigger);
    await popup.waitFor();
    await page.waitForTimeout(350);
    run.glass = await popup.evaluate(el => el.classList.contains('tg-track-menu-popup'));
    run.items = await popup.evaluate(el => [...el.querySelectorAll('button,[role=menuitem]')].map(item => {
      const svg = item.querySelector('svg')?.getBoundingClientRect();
      return {
        icon: !!svg && svg.width >= 12 && svg.height >= 12,
        named: item.getAttribute('aria-label')?.startsWith(item.textContent.trim() + '：') ?? false,
        height: item.getBoundingClientRect().height,
      };
    }));
    await capture(tag + '-menu');
    if (mode === 'next') {
      const before = await page.locator('.ms-mini-song').getAttribute('aria-label');
      const surface = await popup.elementHandle();
      active();
      assert.ok(adb('shell', 'dumpsys', 'media_session').toString().includes('xyz.otisuki.tongpin.weakqa'));
      adb('shell', 'cmd', 'media_session', 'dispatch', 'next');
      await page.waitForFunction(title => document.querySelector('.ms-mini-song')?.getAttribute('aria-label') !== title
        && document.querySelector('.ms-mini-play')?.getAttribute('aria-pressed') === 'true'
        && document.querySelector('#client-audio')?.currentTime > .25, before);
      await page.waitForTimeout(500);
      run.menuKept = await surface.evaluate(el => el.isConnected && el.getBoundingClientRect().height > 0);
      await surface.dispose();
      run.track = await rows.evaluateAll(items => items.findIndex(el => el.classList.contains('ms-track-current')) + 1);
      await capture(tag + '-next');
      await save();
      assert.equal(run.track, result.runs.length + 1);
      assert.ok(run.menuKept, 'An unrelated system skip closed the menu for song 45');
    }
    back();
    run.afterBack = await restored();
    await capture(tag + '-back');
    await save();
    assert.equal(run.glass, theme === 'glass');
    assert.ok(run.afterBack, 'One Back must leave the playlist open with focus in row 45');
    assert.ok(run.items.length === (run.current ? 3 : 4) && run.items.every(item => item.icon && item.named && item.height >= 43.8));
    await tap(trigger);
    await tap(popup.getByText('存到歌单', { exact: true }));
    const form = page.locator('#solo-save-form');
    await form.waitFor();
    await page.waitForTimeout(450);
    back();
    await form.waitFor({ state: 'hidden' });
    run.afterCancel = await restored();
    assert.ok(run.afterCancel, 'Cancelling Save must return focus to row 45');
    back();
    await library.waitFor();
    await page.waitForTimeout(450);
    run.afterPlaylist = await playlist.evaluate(el => el.contains(document.activeElement));
    assert.ok(run.afterPlaylist, 'Leaving the collection must return focus to its playlist');
    await save();
  }
  assert.deepEqual(result.errors, []);
  result.ok = true;
} finally {
  await save();
  await browser.close();
}
