// node scripts/verify-mini-quality.mjs <checkout> <new-dir> [chromium|webkit] [rounds] [wav|wav44|aac]
// A real playing media element, including the regular 500 ms UI updates.
// Watch the DOM mutations as well as animation frames. A detached pane may have
// returned by the time a later screenshot is taken.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { browserFor, fixture, playing, queue, start, testAudio } from './qa/listening-fixture.mjs';

const [source, out, engine = 'chromium', repeats = '3', codec = 'wav44'] = process.argv.slice(2);
assert.ok(source && out && ['chromium', 'webkit'].includes(engine));
assert.ok(Number.isSafeInteger(+repeats) && +repeats > 0);
assert.ok(['wav', 'wav44', 'aac'].includes(codec));
const encoding = await testAudio(45, codec);
const format = encoding?.format || 'WAV';
const kbps = Math.round((encoding?.bitrate || 128000) / 1000);
await mkdir(out);
const browser = await browserFor(engine);
const results = [];

async function observe(round, theme) {
  const lab = await fixture({ source, duration: 45, encoding });
  const useGlass = theme === 'glass';
  const row = { engine, round, theme, codec, faults: [], ok: false };
  const button = '.ms-mini-quality';
  let page;
  try {
    page = await lab.open(browser, '音质验证', theme, {
      viewport: { width: [390, 320, 1280][(round - 1) % 3], height: 804 },
    });
    page.on('pageerror', error => row.faults.push(error.name));
    await queue(page, 3);
    await start(page);
    await playing(page);
    const badge = page.locator(button);
    await badge.waitFor();
    if (useGlass) await badge.locator('canvas').first().waitFor({ state: 'attached' });
    await page.waitForTimeout(600);
    await page.evaluate(selector => {
      const { audio, store } = window.listeningQA();
      const media = audio.audio;
      const node = document.querySelector(selector);
      const pane = node.querySelector(':scope > tongpin-glass-pane');
      const canvas = node.querySelector('canvas');
      // WebKit's glass portal includes a style element. Exclude it when
      // checking the displayed quality instead of reading its CSS.
      const text = () => Array.from(node.childNodes, child =>
        child.nodeType === Node.TEXT_NODE || child.matches?.('span') ? child.textContent : '').join('');
      const t = performance.now();
      const at = () => Math.round(performance.now() - t);
      const begin = media.currentTime;
      const id = store.getPlaybackState().currentId;
      const report = { frames: 0, absent: [], detached: [], replaced: [], restored: [], media: [], samples: [],
        label: text(), title: node.title, aria: node.getAttribute('aria-label'),
        hadPane: Boolean(pane), hadCanvas: Boolean(canvas), active: 0 };
      const control = new AbortController();
      for (const event of ['pause', 'loadstart', 'error', 'waiting', 'seeking', 'ended']) {
        media.addEventListener(event, () => report.media.push([event, at()]), { signal: control.signal });
      }
      const observer = new MutationObserver(records => {
        for (const r of records) {
          if (pane && Array.from(r.removedNodes).includes(pane)) report.detached.push(at());
          if (pane && Array.from(r.addedNodes).includes(pane)) report.restored.push(at());
        }
      });
      observer.observe(node, { childList: true });
      let frame;
      const watch = () => {
        report.frames++;
        report.samples.push([at(), Math.round(media.currentTime * 1000), media.readyState, media.paused, media.seeking]);
        if (canvas && !canvas.isConnected) report.absent.push(at());
        if (document.querySelector(selector) !== node || text() !== report.label) report.replaced.push(at());
        if (media.readyState >= 3 && !media.paused && !media.seeking) report.active++;
        frame = requestAnimationFrame(watch);
      };
      watch();
      window.finishBadgeProbe = () => {
        cancelAnimationFrame(frame);
        observer.disconnect();
        control.abort();
        const box = node.getBoundingClientRect();
        return { ...report, elapsed: at(), sameTrack: id === store.getPlaybackState().currentId,
          gain: Math.round((media.currentTime - begin) * 1000), sameMedia: audio.audio === media,
          sameCanvas: node.querySelector('canvas') === canvas,
          edges: [-10, 0, 10].map(y => node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2 + y))),
          width: Math.round(box.width), height: Math.round(box.height),
          hit: node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)) };
      };
    }, button);
    await page.waitForTimeout(5300);
    row.tick = await page.evaluate(() => window.finishBadgeProbe());
    await page.screenshot({ path: join(out, round + '-' + theme + '.png') });
    if (round % 2) await badge.click();
    else { await badge.focus(); await page.keyboard.press('Enter'); }
    const dialog = page.locator('#info-dialog[open] .device-quality-body');
    await dialog.waitFor();
    row.detail = await dialog.locator('#device-quality-current').innerText();
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await playing(page);
    const t = row.tick;
    row.checks = {
      visible: t.hit && t.width > 0 && t.height > 0 && !t.replaced.length,
      target: t.height >= 24 && t.width >= 24 && t.edges.every(Boolean),
      mode: t.hadPane === useGlass && t.hadCanvas === useGlass,
      steady: t.sameCanvas && !t.detached.length && !t.absent.length && !t.restored.length,
      player: t.active === t.frames && t.frames > 50 && t.sameTrack && t.sameMedia && !t.media.length && t.gain > 4500,
      actual: t.label === format + ' ' + kbps + 'k' && t.title === format + ' ' + kbps + 'kbps' && t.aria?.includes(t.title) && row.detail.includes(t.title),
    };
    row.ok = !row.faults.length && Object.values(row.checks).every(Boolean);
  } catch (error) {
    row.faults.push(error.name);
    console.error(round, theme, error.name, error.stack?.split('\n').find(line => line.includes('verify-mini-quality.mjs:')));
  } finally {
    await page?.context().close();
    await lab.app.close();
  }
  return row;
}

try {
  for (let i = 1; i <= +repeats; i++) {
    for (const mode of i % 2 ? ['glass', 'classic'] : ['classic', 'glass']) {
      const r = await observe(i, mode);
      results.push(r);
      await writeFile(join(out, 'results.json'), JSON.stringify(results, null, 2) + '\n');
      console.log(engine, i, mode, r.ok, r.tick?.detached.length, r.tick?.absent.length, r.tick?.gain);
    }
  }
} finally {
  await browser.close();
}
if (!results.every(row => row.ok)) process.exitCode = 1;
