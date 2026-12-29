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
        if (width === 390) {
          // Simulate an upgrade with this device's 2.2.0 receipt still present.
          await page.evaluate(() => {
            const key = Object.keys(localStorage).find(key => key.includes('update-report:'));
            if (!key) throw Error('Missing report receipt');
            localStorage.setItem(key, '2026-12-29.1');
          });
          await page.reload();
        }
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
        assert.match(await report.textContent(), /2\.2\.1 更新报告/);
        assert.match(await report.textContent(), /Phanes Update/);
        assert.match(await report.textContent(), /听到整张专辑/);
        assert.match(await report.textContent(), /右键/);
        await page.screenshot({ path: join(dest, engine + '-' + width + '.png') });
        if (width === 390) {
          await report.locator('section').evaluate(el => el.scrollTop = el.scrollHeight);
          await page.screenshot({ path: join(dest, engine + '-end.png') });
        }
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
      // Use the real registration flow so the welcome tour and the report cannot overlap.
      const fresh = await browser.newPage({ viewport:{ width:390, height:844 }, reducedMotion:'reduce' });
      fresh.setDefaultTimeout(8000);
      await fresh.route(url => url.origin !== site.origin, route => route.abort());
      await fresh.goto(site.origin + '/music.html');
      const consent = fresh.locator('[data-usage=accept]');
      if (await consent.isVisible()) await consent.click();
      await fresh.locator('[data-account-screen=register]').click();
      await fresh.locator('#username').fill(engine === 'chromium' ? '初次听歌甲' : '初次听歌乙');
      const password = crypto.randomUUID();
      await fresh.locator('#account-password').fill(password);
      await fresh.locator('#confirm-account-password').fill(password);
      await fresh.locator('#login-form button[type=submit]').click();
      const guide = fresh.locator('.welcome-guide[open]');
      const report = fresh.locator('.update-report[open]');
      await guide.waitFor();
      assert.equal(await report.count(), 0);
      if (engine === 'chromium') {
        await guide.locator('[data-wg-next]').click();
        await guide.locator('[data-wg-next]').click();
      } else {
        await guide.locator('[data-wg-back]').click();
      }
      await report.waitFor();
      assert.equal(await guide.count(), 0);
      await fresh.screenshot({ path: join(dest, engine + '-install.png') });
      await report.locator('footer button').click();
      await report.waitFor({ state:'hidden' });
      await fresh.reload();
      await fresh.waitForFunction(() => window.listeningQA?.().audio?.audio);
      assert.equal(await report.count(), 0);
      await fresh.context().close();
      console.log(engine, 'PASS first registration, onboarding, report and restart');
    } finally { await browser.close(); }
  }
} finally { await site.app.close(); }
