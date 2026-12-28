// Run from web/ with Playwright installed or TONGPIN_PLAYWRIGHT set.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { browserFor } from './qa/listening-fixture.mjs';

const root = resolve('public');
const html = (await readFile(resolve(root, 'music.html'), 'utf8'))
  .replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '');

for (const engine of ['chromium', 'webkit']) {
  const browser = await browserFor(engine);
  try {
    const page = await browser.newPage({
      viewport: { width: 1366, height: 840 }, deviceScaleFactor: 2, reducedMotion: 'reduce',
    });
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== 'http://localhost') return route.abort();
      if (url.pathname === '/music.html') return route.fulfill({ body: html, contentType: 'text/html' });
      const path = resolve(root, '.' + url.pathname);
      if (!path.startsWith(root + sep)) return route.abort();
      return route.fulfill({ path });
    });
    await page.goto('http://localhost/music.html');
    await page.evaluate(async () => {
      const { renderListeningHome } = await import('./listening-home.js');
      document.documentElement.dataset.theme = 'resonance';
      document.body.classList.add('session-active', 'responsive-listening-ui');
      const home = renderListeningHome({
        tracks: [], scope: 'mobile', coverLayout: true, headerSearch: true, auroraFeature: true,
        recent: { title: '最近的歌单', playlistId: 'heard', trackId: 'demo:1', count: 15, artwork: { id: 'demo:1' } },
        image: () => '<img alt="">', icon: () => '', badge: () => '',
      });
      document.querySelector('#app').innerHTML =
        '<div class="mobile-shell"><div class="ms-page"><main class="ms-main ms-home-page">' +
        home + '</main></div></div>';
      const cover = document.querySelector('.tg-feature-art img');
      // An unloaded cover hides the seam between the artwork and the dark overlay.
      cover.src = 'data:image/svg+xml,' + encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800"><rect width="800" height="800" fill="white"/></svg>');
      await cover.decode();
      await document.fonts.ready;
    });
    await page.addStyleTag({ content: [
      'body, #app, .mobile-shell, .ms-page, .ms-home-page { background: #08080c !important }',
      '.tg-home > :not(.tg-home-feature) { display: none !important }',
      '.tg-home .tg-home-feature { position: fixed !important; left: 32px !important; top: 17px !important; width: 1200px !important }',
    ].join('\n') });
    const card = page.locator('.tg-home-feature');
    const { x, y } = await card.boundingBox();
    const corner = await page.screenshot({
      clip: { x: x - 1, y: y - 1, width: 28, height: 28 }, animations: 'disabled',
    });
    const { peak, inside, outside } = await page.evaluate(async src => {
      const image = new Image();
      image.src = src;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0);
      const { data } = ctx.getImageData(0, 0, image.width, image.height);
      const blue = data.filter((_, index) => index % 4 === 2);
      return { peak: Math.max(...blue), inside: blue.at(-1), outside: blue[0] };
    }, 'data:image/png;base64,' + corner.toString('base64'));
    // With a solid cover the gradient brightens inward. No edge pixel should
    // be brighter than the interior, allowing a few levels for rasterization.
    assert.ok(inside > outside + 5, engine + ' missing visible cover');
    assert.ok(peak <= inside + 4, engine + ' exposed cover at rounded edge ' + JSON.stringify({ peak, inside, outside }));
    console.log(engine, { peak, inside, outside });
  } finally {
    await browser.close();
  }
}
