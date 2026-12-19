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

async function effectCards(material) {
  const page = await site.open(browser, material === 'glass' ? '动效选择甲' : '动效选择乙', material, {
    viewport: { width: 320, height: 640 }, hasTouch: true, reducedMotion: 'reduce',
  });
  observe(page);
  await page.locator('.ms-tabs [data-ms-tab=me]').tap();
  await page.locator('.ms-page [data-ms-action=personal-settings]').tap();
  await page.locator('.ms-profile-dialog [data-ms-action=playback-page]').tap();
  const screen = page.locator('#playback-settings-screen[open]');
  const effects = screen.locator('[data-playback-page=effects]');
  const back = screen.locator('[data-playback-back]');
  await effects.tap();
  const cards = screen.locator('.playback-effects-options');
  await cards.waitFor();
  await cards.evaluate(e => { e.closest('.playback-settings-content').scrollTop = 0; });
  for (const width of [320, 360, 390, 479, 480, 481, 600, 1200]) {
    await page.setViewportSize({ width, height: 640 });
    await settle(page, 280);
    const info = await cards.evaluate(e => {
      const h = document.querySelector('.playback-settings-header h2').getBoundingClientRect();
      const button = document.querySelector('.playback-page-back');
      const b = button.getBoundingClientRect();
      const labels = [...e.querySelectorAll('strong')];
      const lines = labels.map(node => {
        const range = document.createRange();
        range.selectNodeContents(node);
        return new Set([...range.getClientRects()].map(r => Math.round(r.top))).size;
      });
      return { count: labels.length, lines: Math.max(...lines), columns: getComputedStyle(e).gridTemplateColumns.split(' ').length,
        overflow: e.scrollWidth - e.clientWidth, radius: parseFloat(getComputedStyle(button).borderTopLeftRadius),
        hit: button.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)), height: b.height,
        center: Math.abs(h.left + h.width / 2 - innerWidth / 2), gap: h.left - b.right };
    });
    const pass = info.count === 19 && info.lines === 1 && info.overflow <= 1 && info.gap >= 7
      && info.hit && info.height >= 44 && info.center < 1 && (material === 'classic' || info.radius >= 12);
    report.effects.push({ material, width, ...info, pass });
    if (!pass) console.log('effect layout', material, width, info.lines, info.radius, info.center, info.overflow);
    if ([320, 390, 480].includes(width)) await shot(page, 'effects-' + material + '-' + width);
  }
  await page.setViewportSize({ width: 320, height: 640 });
  const last = cards.locator('label').last();
  await last.scrollIntoViewIfNeeded();
  await last.tap();
  await shot(page, 'effects-' + material + '-last');
  await back.tap();
  await effects.tap();
  const saved = await cards.locator('input:checked').inputValue() === 'folia:still'
    && await page.evaluate(() => JSON.parse(localStorage.getItem('tongpin-playback-effects-v1'))?.foliaMode === 'still');
  await back.tap();
  await back.tap();
  report.effects.push({ material, action: 'tap last, reopen, return to settings',
    pass: saved && await page.locator('.ms-profile-dialog[open]').isVisible() });
  await page.context().close();
}

async function run() {
  await login();
  report.effects = [];
  for (const material of ['classic', 'glass']) await effectCards(material);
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
  report.ok = !report.errors.length && !report.checks.some(entry => !entry.pass)
    && report.effects?.length === 18 && report.effects.every(entry => entry.pass);
  await writeFile(join(output, 'controls.json'), JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
}
