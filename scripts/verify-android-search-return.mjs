// Only for the signed-in, isolated Android debug fixture on its home tab.
// node scripts/verify-android-search-return.mjs <file.json> emulator-NNNN <CDP port> <classic|glass> [runs]
// Repeats a native Back while the result page is disappearing. A separate
// unhandled Back is probed via JS without asking Android to finish the app.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';

const [file, serial, port, material, runs = '3'] = process.argv.slice(2);
assert.match(serial, /^emulator-\d+$/);
assert.match(port, /^\d+$/);
assert.ok(['classic', 'glass'].includes(material));
assert.ok(Number.isSafeInteger(+runs) && +runs > 0);
const shell = (...args) => execFileSync('adb', ['-s', serial, 'shell', ...args], { encoding: 'utf8' });
const active = () => shell('dumpsys', 'activity', 'activities').split('\n')
  .some(line => line.includes('ResumedActivity') && line.includes('xyz.otisuki.tongpin.weakqa/'));
assert.ok(active());
const { chromium } = await import('playwright').catch(() => import(pathToFileURL(process.env.TONGPIN_PLAYWRIGHT ||
  join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs'))));
const browser = await chromium.connectOverCDP('http://127.0.0.1:' + port, { noDefaults: true });
const page = browser.contexts()[0].pages().find(p => p.url() === 'https://127.0.0.1:4197/music/');
assert.ok(page);
page.setDefaultTimeout(16000);
const result = { material, rows: [], ok: false };
const save = () => writeFile(file, JSON.stringify(result, null, 2) + '\n');
const tap = async el => {
  await el.waitFor();
  await el.evaluate(e => e.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await wait(450);
  const [x, y] = await el.evaluate(e => {
    const r = e.getBoundingClientRect();
    const pt = [r.x + r.width / 2, r.y + r.height / 2];
    if (!e.contains(document.elementFromPoint(...pt))) throw Error('covered target');
    return pt.map(value => String(Math.round(value * devicePixelRatio)));
  });
  assert.ok(active());
  shell('input', 'tap', x, y);
};
try {
  await page.locator('body.session-active').waitFor();
  await page.evaluate(async mode => (await import('./theme.js')).setAppearance(mode), material);
  await page.waitForFunction(mode => document.documentElement.hasAttribute('data-tongpin-glass') === (mode === 'glass'), material);
  await wait(900);
  await page.locator('.ms-tabs [data-ms-tab=home]').click();
  const take = page.locator('.ms-home-page .listening-continue');
  if (await take.isVisible()) {
    await tap(take);
    await take.waitFor({ state: 'hidden' });
  }
  page.on('console', message => {
    const prefix = 'QA-RETURN:';
    if (message.text().startsWith(prefix)) result.rows.at(-1)?.events.push(JSON.parse(message.text().slice(prefix.length)));
  });
  for (let i = 0; i <= +runs; i++) {
    // Do not attribute the next form submission to the preceding row's
    // result-button probe, which also listens inside the search dialog.
    await page.evaluate(() => window.returnProbe?.abort());
    const row = { i, expires: i === +runs, events: [] };
    result.rows.push(row);
    await tap(page.locator('.listening-search:visible').first());
    const search = page.locator('#song-search');
    await search.fill('巡检');
    await search.press('Enter');
    await page.locator('#search-results .search-result').nth(1).waitFor();
    await wait(650);
    if (shell('dumpsys', 'input_method').includes('mInputShown=true')) {
      shell('input', 'keyevent', '4');
      await wait(650);
    }
    await page.evaluate(() => {
      window.returnProbe?.abort();
      window.returnProbe = new AbortController();
      const { signal } = window.returnProbe;
      const log = type => console.log('QA-RETURN:' + JSON.stringify({
        type, at: Math.round(performance.now()), wall: Date.now(), open: !!document.querySelector('#search-dialog[open]'),
        media: document.querySelector('#client-audio')?.currentTime,
      }));
      const dialog = document.querySelector('#search-dialog');
      dialog.addEventListener('click', e => {
        if (e.target.closest('[data-action="solo-play"]')) log('select');
      }, { signal, capture: true });
      dialog.addEventListener('close', () => log('closed'), { signal });
      let checkedSecond = false;
      window.addEventListener('tongpin:back', e => {
        log(e.defaultPrevented ? 'handled' : 'unhandled');
        // Check the second event before expiry without closing the activity.
        if (!e.defaultPrevented || checkedSecond) return;
        checkedSecond = true;
        setTimeout(() => {
          window.secondPass = window.dispatchEvent(new Event('tongpin:back', { cancelable: true }));
        }, 80);
      }, { signal });
      window.secondPass = null;
      document.querySelector('#client-audio').addEventListener('playing', () => log('playing'), { signal });
    });
    await tap(page.locator('#search-results .search-result [data-action=solo-play]:enabled').nth(i % 2));
    await page.locator('#search-dialog[open]').waitFor({ state: 'detached' });
    row.observedClosed = Date.now();
    assert.equal(row.events.filter(e => e.type === 'select').length, 1);
    if (row.expires) {
      await wait(2200);
      row.normalBack = await page.evaluate(() => window.dispatchEvent(new Event('tongpin:back', { cancelable: true })));
      await save();
      assert.ok(row.normalBack, 'an unused selection guard must expire');
      continue;
    }
    assert.ok(active());
    row.sent = Date.now();
    shell('input', 'keyevent', '4');
    row.commandReturned = Date.now();
    await wait(2500);
    row.resumed = active();
    await save();
    assert.ok(row.resumed, 'a Back during automatic dismissal closed the activity');
    const clock = () => page.evaluate(() => {
      const a = document.querySelector('#client-audio');
      return { position: a.currentTime, playing: !a.paused && a.readyState >= 3, search: !!document.querySelector('#search-dialog[open]') };
    });
    row.first = await clock();
    row.immediateSecondPass = await page.evaluate(() => window.secondPass);
    await wait(1200);
    row.last = await clock();
    row.normalBack = await page.evaluate(() => window.dispatchEvent(new Event('tongpin:back', { cancelable: true })));
    await save();
    assert.ok(row.events.some(e => e.type === 'handled'));
    assert.ok(row.immediateSecondPass, 'guard must apply to the first Back only');
    assert.ok(row.first.playing && row.last.playing && row.last.position > row.first.position + .3);
    assert.ok(row.normalBack && !row.last.search, 'later root Back should still be available');
  }
  result.ok = true;
} finally {
  await page.evaluate(() => window.returnProbe?.abort()).catch(() => {});
  await save();
  await browser.close();
}
