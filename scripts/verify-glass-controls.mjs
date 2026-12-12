// Usage: node scripts/verify-glass-controls.mjs <checkout> <output> [chromium|webkit]
// Everything stays on an isolated loopback server. Uses the same local Playwright
// installation and Chrome override as verify-listening-continuity.mjs.
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { browserFor, fixture } from './qa/listening-fixture.mjs';

const [source, dir, engine = 'chromium'] = process.argv.slice(2);
const output = resolve(dir, engine);
await mkdir(output, { recursive: true });
const browser = await browserFor(engine);
const site = await fixture({ source, count: 4 });
const report = { engine, errors: [], checks: [] };
const check = (name, pass, details) => {
  console.log(pass ? 'OK' : 'FAIL', name, pass ? '' : JSON.stringify(details));
  report.checks.push({ name, pass: Boolean(pass), details });
};
const observe = page => page.on('pageerror', error => report.errors.push(error.message));
const shot = (page, name) => page.screenshot({ path: join(output, name + '.png'), animations: 'disabled', scale: 'css' });
const settle = (page, ms = 140) => page.waitForTimeout(ms);
const change = async (page, material) => {
  await page.evaluate(async value => (await import('/theme.js')).setAppearance(value), material);
  await page.waitForFunction(wanted => document.documentElement.hasAttribute('data-tongpin-glass') === wanted, material === 'glass');
};

async function login() {
  const context = await browser.newContext({ isMobile: true, hasTouch: true, viewport: { width: 320, height: 660 } });
  await context.route(url => url.origin !== site.origin, route => route.abort());
  const page = await context.newPage();
  observe(page);
  await page.goto(site.origin + '/music.html');
  const consent = page.locator('[data-usage=accept]');
  if (await consent.isVisible()) await consent.click();
  await page.locator('#login-form').waitFor();
  for (const material of ['classic', 'glass']) {
    await change(page, material);
    for (const [width, height] of [[320, 660], [360, 580], [390, 844], [519, 229], [520, 220], [521, 205],
      [650, 500], [651, 500], [768, 1024], [1024, 768], [1180, 540], [1440, 900]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => scrollTo(0, 0));
      await settle(page);
      const result = await page.evaluate(() => {
        const box = node => node.getBoundingClientRect();
        const art = document.querySelector('.login-art');
        const title = art.querySelector('h1');
        const badges = art.querySelector('.login-platforms');
        const lines = box(title).height / parseFloat(getComputedStyle(title).lineHeight);
        const gap = box(art).bottom - box(badges).bottom;
        const action = box(document.querySelector('#login-form button[type=submit]'));
        const record = art.querySelector('.login-record');
        const edge = box(record).y + (box(record).height - record.offsetHeight) / 2;
        const overlap = innerWidth > 650 && edge < box(badges).bottom;
        return { lines: +lines.toFixed(2), gap: +gap.toFixed(1), overlap, scrollWidth: document.documentElement.scrollWidth,
          viewport: innerWidth, buttonRight: Math.round(action.right) };
      });
      check('login ' + material + ' ' + width, !result.overlap && result.gap >= 4 && result.lines < 2.1 &&
        result.scrollWidth <= width && result.buttonRight <= width, result);
      if ([320, 390, 651, 1180].includes(width)) await shot(page, 'login-' + material + '-' + width);
    }
    await page.setViewportSize({ width: 320, height: 240 });
    const password = page.locator('#account-password');
    await password.focus();
    await password.fill('local-fixture');
    await password.press('Tab');
    const submit = page.locator('#login-form button[type=submit]');
    await submit.scrollIntoViewIfNeeded();
    await submit.click({ trial: true, timeout: 5000 });
    check('keyboard ' + material, await submit.evaluate(node => node.getBoundingClientRect().bottom <= innerHeight + 1));
    await password.fill('');
    await password.blur();
  }
  await context.close();
}

async function run() {
  await login();
}
try {
  await run();
} catch (error) {
  report.errors.push(error.stack);
  console.error(error.message);
  for (const context of browser.contexts()) await shot(context.pages()[0], 'failure').catch(() => {});
} finally {
  await browser.close();
  await site.app.close();
  report.ok = !report.errors.length && !report.checks.some(entry => !entry.pass);
  await writeFile(join(output, 'controls.json'), JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
}
