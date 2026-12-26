// In-memory site, local test accounts and no external audio or platform requests.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { browserFor, fixture } from './qa/listening-fixture.mjs';

const dest = process.argv[2] || 'output/update-report';
await mkdir(dest, { recursive: true });
const site = await fixture();
try {
  for (const engine of ['chromium', 'webkit']) {
    const browser = await browserFor(engine);
    try {
      for (const [width, height] of [[390, 844], [320, 568], [1360, 840]]) {
        const reducedMotion = width === 320 ? 'reduce' : 'no-preference';
        const page = await site.open(browser, '听众' + (engine === 'webkit' ? '乙' : '甲') + width, 'classic', {
          viewport: { width, height }, keepReport: true, reducedMotion,
        });
        const report = page.locator('.update-report[open]');
        await report.waitFor();
        await report.evaluate(el => Promise.all(el.getAnimations().map(anim => anim.finished)));
        const metrics = await report.evaluate(el => {
          const { top, bottom, left, right } = el.getBoundingClientRect();
          return { within: top >= 0 && bottom <= innerHeight + 1 && left >= 0 && right <= innerWidth + 1,
            fit: [...el.querySelectorAll('section,header,footer,.update-item')].every(n => n.scrollWidth <= n.clientWidth + 1),
            motion: getComputedStyle(el).transitionDuration,
            glass: document.documentElement.hasAttribute('data-tongpin-glass') };
        });
        assert.ok(metrics.within && metrics.fit && !metrics.glass, JSON.stringify(metrics));
        if (reducedMotion === 'reduce') assert.equal(parseFloat(metrics.motion), 0);
        assert.match(await report.textContent(), /暂未开放/);
        await page.screenshot({ path: join(dest, engine + '-' + width + '.png') });
        await report.locator('footer button').click();
        await report.waitFor({ state: 'hidden' });
        await page.reload();
        await page.waitForFunction(() => window.listeningQA?.().audio?.audio);
        assert.equal(await report.count(), 0);
        await page.locator('.ms-tabs [data-ms-tab=me]').click();
        await page.locator('[data-ms-action=about]').click();
        await page.locator('[data-ms-action=update-report]').click();
        await report.waitFor();
        await page.keyboard.press('Escape');
        await report.waitFor({ state: 'hidden' });
        assert.ok(await page.locator('.ms-profile-dialog[open]').isVisible());
        console.log(engine, width, metrics);
        await page.context().close();
      }
    } finally { await browser.close(); }
  }
} finally { await site.app.close(); }
