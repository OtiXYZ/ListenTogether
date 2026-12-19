// node scripts/verify-artwork-continuity.mjs <checkout> <output> [chromium|webkit]
// Hold a local swatch across a skip, then exercise a missing image separately.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { browserFor, fixture, playing, queue, start } from './qa/listening-fixture.mjs';

const [source, folder, engine = 'chromium'] = process.argv.slice(2);
const output = join(folder, engine);
await mkdir(output, { recursive: true });
const browser = await browserFor(engine);
const colors = [
  ['#fff7ed', '#ffe6ca', '#fffefe'], ['#01081e', '#0b1221', '#010101'],
  ['#ed0088', '#00ff80', '#e36703'], ['#cccc00', '#dcee11', '#953000'],
  ['#ff1c10', '#feefaa', '#cb0108'], ['#143aad', '#0285f3', '#0269f3'], null,
];
const swatch = ([a, b, c]) => `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200">
  <rect width="200" height="200" fill="${a}"/><circle cx="88" cy="87" r="71" fill="${b}"/>
  <path d="M0 180 L200 100 V200 H0Z" fill="${c}"/></svg>`;
const checks = [];
async function observe(page, name, prefix) {
  const observation = await page.evaluate(() => {
    const panel = document.querySelector('.lyrics-page[open]');
    const { store, audio } = window.listeningQA();
    const state = store.getPlaybackState();
    const buttons = ['.lp-back', '.lp-like-current', '.lp-more-toggle', '.lp-play', '[data-lp=next]', '#lp-progress']
      .map(selector => {
        const element = panel.querySelector(selector);
        const r = element.getBoundingClientRect();
        const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return { selector, hit: element.contains(hit), size: [Math.round(r.width), Math.round(r.height)],
          visible: r.y >= 0 && r.bottom <= innerHeight && r.x >= 0 && r.right <= innerWidth,
          opacity: Number(getComputedStyle(element).opacity), disabled: element.disabled,
          glass: !!element.querySelector('tongpin-glass-pane[data-glass-ready]') };
      });
    const image = panel.querySelector('.lp-art');
    const haze = panel.querySelector('.lp-art-haze');
    const pending = panel.querySelector('.lp-art-pending');
    return { track: state.currentId, title: panel.querySelector('.lp-title').textContent, buttons,
      visible: getComputedStyle(image).visibility === 'visible',
      hazeVisible: !haze.hidden && getComputedStyle(haze).visibility === 'visible',
      waitingIcon: (pending?.getBoundingClientRect().width ?? 0) > 0,
      ready: audio.audio.readyState, paused: audio.audio.paused, position: audio.audio.currentTime,
      sampled: panel.dataset.sampled, colors: [1, 2, 3].map(n => panel.style.getPropertyValue('--lp-color-' + n)),
      placeholder: image.src.endsWith('/assets/favicon.svg'), alt: image.alt,
      loaded: image.complete && image.naturalWidth > 0,
      renderedTrack: new URL(image.src).searchParams.get('trackId'), overflow: document.documentElement.scrollWidth - innerWidth };
  });
  const image = prefix + '-' + name + '.png';
  await page.screenshot({ path: join(output, image), scale: 'css' });
  return { name, image, ...observation };
}
async function run(theme, viewport) {
  const prefix = theme + '-' + viewport.width;
  const lab = await fixture({ source, count: 7, duration: 75 });
  const record = { prefix, frames: [], errors: [], pass: false };
  checks.push(record);
  const delayed = Promise.withResolvers();
  let page;
  try {
    page = await lab.open(browser, '封面检查', theme, { viewport, hasTouch: true });
    page.setDefaultTimeout(7000);
    page.on('pageerror', e => record.errors.push(e.name));
    await page.route(u => u.pathname === '/api/artwork', async route => {
      const id = new URL(route.request().url()).searchParams.get('trackId');
      const index = lab.tracks.findIndex(t => t.id === id);
      if (index === 4) { record.held = true; await delayed.promise; }
      const palette = colors[index];
      const response = !palette ? { status: 404, body: '' } : { contentType: 'image/svg+xml', body: swatch(palette) };
      await route.fulfill(response).catch(() => {});
    });
    await queue(page, 7);
    await start(page);
    await playing(page);
    await page.locator('.ms-mini-song').tap();
    await page.locator('.lyrics-page[open]').waitFor();
    const next = page.locator('.lyrics-page[open] [data-lp=next]');
    for (const [i, name] of ['light', 'dark', 'saturated', 'gold', 'pending', 'blue', 'missing'].entries()) {
      if (i) await next.tap();
      await playing(page, i);
      await page.waitForFunction(title => document.querySelector('.lp-title')?.textContent === title, lab.tracks[i].title);
      if (colors[i] && i !== 4) await page.locator('.lyrics-page[open][data-sampled=true]').waitFor();
      if (!colors[i]) await page.waitForFunction(() => document.querySelector('.lp-art').hasAttribute('data-artwork-placeholder'));
      await page.waitForTimeout(650);
      record.frames.push(await observe(page, name, prefix));
      if (name === 'blue') {
        delayed.resolve();
        await page.waitForTimeout(850);
        record.frames.push(await observe(page, 'late', prefix));
      }
    }
    await page.locator('.lyrics-page[open] [data-lp=previous]').tap();
    await playing(page, 5);
    await page.locator('.lyrics-page[open][data-sampled=true]').waitFor();
    await page.waitForTimeout(650);
    record.frames.push(await observe(page, 'restored', prefix));
    const [light, dark, high, gold, waiting, blue, late, missing, restored] = record.frames;
    assert.ok(record.held && !record.errors.length && !waiting.loaded && missing.placeholder && missing.loaded);
    assert.equal(missing.alt, '暂无专辑封面');
    assert.equal(missing.hazeVisible, false);
    assert.ok(!restored.placeholder && restored.hazeVisible && restored.loaded && restored.renderedTrack === blue.track);
    assert.equal(restored.alt, blue.alt);
    assert.deepEqual(restored.colors, blue.colors);
    assert.ok([light, dark, high, gold, blue, late].every(f => f.loaded && !f.placeholder && f.sampled === 'true' && f.renderedTrack === f.track));
    assert.equal(new Set([light, dark, high, gold, blue].map(f => f.colors.join(','))).size, 5);
    assert.ok(missing.sampled === 'false' && waiting.sampled === 'false');
    assert.deepEqual(missing.colors, waiting.colors);
    assert.deepEqual(blue.colors, late.colors);
    assert.ok(!waiting.visible && !waiting.hazeVisible && waiting.waitingIcon, 'Previous cover may still be painted during the next request');
    assert.ok(record.frames.filter(f => f !== waiting).every(f => f.visible && !f.waitingIcon));
    assert.ok(late.track === blue.track && late.position > blue.position + .25);
    assert.ok(record.frames.every(f => f.overflow <= 0 && !f.paused && f.ready >= 3
      && f.buttons.every(b => {
        // The missing cover belongs to the last item, with no next song.
        const end = f === missing && b.selector === '[data-lp=next]';
        return b.hit && b.visible && (end ? b.disabled && b.opacity > 0 && b.opacity < .9 : !b.disabled && b.opacity > .9);
      })));
    record.pass = true;
  } catch (error) {
    record.errors.push(error.message.slice(0, 235));
  } finally {
    delayed.resolve();
    console.log(prefix, record.pass, record.errors);
    await writeFile(join(output, 'checks.json'), JSON.stringify(checks, null, 2));
    await page?.context().close();
    await lab.app.close();
  }
}
try {
  for (const theme of ['classic', 'glass']) {
    for (const viewport of [{ width: 390, height: 834 }, { width: 1200, height: 675 }]) await run(theme, viewport);
  }
} finally {
  await browser.close();
  if (checks.some(r => !r.pass)) process.exitCode = 1;
}
