// Exercise the current browser account panel. All platform responses below
// are synthetic. Never load external pages, display a usable QR or send data.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { browserFor, fixture, queue, start, playing } from './qa/listening-fixture.mjs';

const [source, directory, engine = 'chromium'] = process.argv.slice(2);
assert.ok(source && directory && ['chromium', 'webkit'].includes(engine));
const browser = await browserFor(engine);
const out = join(directory, engine);
await mkdir(out, { recursive: true });
const results = [];
const placeholder = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/6ioAAAAASUVORK5CYII=';
const official = 'https://st.music.163.com/security/verify';
const endpoint = '/api/music-accounts';

async function run(width, material) {
  const key = material + '-' + width;
  const mobile = width < 500;
  const row = { engine, key, width, material, logins: 0, polls: 0, cancelled: 0, otherWrites: 0,
    checks: {}, errors: [], passed: false };
  results.push(row);
  const site = await fixture({ source, count: 2, duration: 90 });
  let page;
  let connected = false, manual = 0;
  const photo = async label => page.screenshot({ path: join(out, key + '-' + label + '.png') });
  const button = (card, id) => card.locator('[data-pa-action="' + id + '"]');
  try {
    page = await site.open(browser, '平台流程复验', material, { viewport: { width, height: mobile ? 767 : 720 },
      hasTouch: mobile, reducedMotion: 'reduce',
      ...(mobile ? { userAgent: 'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/15E148' } : {}) });
    page.setDefaultTimeout(6800);
    page.on('pageerror', error => row.errors.push(error.name));
    await page.route('**/api/music-accounts**', async route => {
      const request = route.request();
      const path = new URL(request.url()).pathname.slice(endpoint.length);
      const respond = json => route.fulfill({ json });
      if (path === '') return respond({
        accounts: { netease: { connected, nickname: connected ? '模拟连接' : '' },
          qq: { connected: true, nickname: '保留的模拟账号' }, bilibili: { connected: false } },
        support: { netease: true, qq: true, bilibili: true },
        requiresBrowserContext: { netease: false, qq: false },
        browserBridge: { netease: { available: false } },
      });
      if (path === '/netease/login') {
        row.logins++;
        return respond({ state: 'waiting', flowId: 'isolated-' + row.logins, qrImage: placeholder,
          qrUrl: 'https://music.163.com/login', expiresAt: Date.now() + 90000 });
      }
      if (path === '/netease/poll') {
        row.polls++;
        if (row.logins === 1 || row.logins === 3) return respond({ state: 'verification_required',
          message: '网易云限制了本次登录，当前没有可用的官方验证入口。' });
        if (manual++ < 2) {
          if (manual === 2) await new Promise(resolve => setTimeout(resolve, 550));
          return respond({ state: 'verification_required', verificationUrl: official,
            message: '网易云要求额外安全验证，请在官方页面完成后返回查询。' });
        }
        connected = true;
        return respond({ state: 'authorized', nickname: '模拟连接' });
      }
      if (path === '/netease/cancel') { row.cancelled++; return respond({ state: 'cancelled' }); }
      row.otherWrites++;
      return route.abort();
    });
    await queue(page, 1);
    await start(page);
    await playing(page);
    const media = await page.evaluateHandle(() => window.listeningQA().audio.audio);
    const t = await media.evaluate(a => a.currentTime);
    await page.locator('.ms-tabs [data-ms-tab="me"]').click();
    await page.locator('.ms-page [data-ms-action="personal-settings"]').click();
    await page.locator('.ms-profile-dialog[open] [data-ms-action="accounts"]').press('Enter');
    const dialog = page.locator('.platform-auth-dialog[open]');
    const card = dialog.locator('.pa-card-netease');
    const actions = async id => mobile ? button(card, id).tap() : button(card, id).click();
    const qq = dialog.locator('.pa-card-qq .pa-account-name');
    await button(card, 'start').waitFor();
    row.checks.noBridge = !await button(card, 'browser-connect').count();
    const scan = async () => {
      await card.locator('.pa-qr-panel').waitFor();
      if (mobile) await actions('poll-qr');
    };
    await actions('start');
    await scan();
    const panel = card.locator('.pa-verification-panel');
    await panel.waitFor();
    const denied = await panel.innerText();
    row.checks.restricted = /没有(?:提供)?可用的官方验证入口/.test(denied) && !await panel.locator('a').count()
      && !await button(card, 'continue').count() && !await button(card, 'challenge').count()
      && !await card.locator('.pa-account-name').count();
    row.checks.noDeadEndHint = !denied.includes('在官方组件') && (denied.match(/没有(?:提供)?可用的官方验证入口/g) || []).length === 1;
    row.checks.noOverflow = await panel.evaluate(node => node.scrollWidth <= node.clientWidth + 1 && node.getBoundingClientRect().right <= innerWidth);
    await photo('restricted');
    await actions('cancel');
    await actions('start');
    await scan();
    await button(card, 'continue').waitFor();
    row.checks.manual = await panel.locator('a').getAttribute('href') === official && !await button(card, 'poll-qr').count();
    await actions('continue');
    await page.waitForTimeout(110);
    row.checks.busy = await button(card, 'continue').isDisabled() && /查询中|正在查询/.test(await panel.innerText());
    await photo('checking');
    await page.waitForTimeout(670);
    row.checks.pending = /尚未确认|仍需验证|还未确认/.test(await panel.innerText())
      && !await button(card, 'continue').isDisabled() && !await card.locator('.pa-account-name').count();
    await photo('pending');
    await actions('continue');
    await card.locator('.pa-account-name').filter({ hasText: '模拟连接' }).waitFor();
    row.checks.afterResponse = connected && row.polls === 4;
    await actions('reconnect');
    await scan();
    await panel.waitFor();
    await actions('cancel');
    await button(card, 'reconnect').waitFor();
    row.checks.cancelPreserved = await card.locator('.pa-account-name').innerText() === '模拟连接'
      && await qq.innerText() === '保留的模拟账号';
    row.checks.untouched = row.otherWrites === 0 && row.logins === 3 && row.cancelled === 2 && row.polls === 5;
    row.checks.audio = await media.evaluate((a, initial) => a === window.listeningQA().audio.audio && !a.paused && a.currentTime > initial + .4, t);
    row.passed = Object.values(row.checks).every(Boolean) && !row.errors.length;
  } catch (error) {
    row.errors.push(error.name);
    row.line = error.stack?.split('\n').find(s => s.includes('verify-platform-return.mjs'))?.match(/:(\d+):\d+/)?.[1];
    await photo('error').catch(() => {});
  } finally {
    await page?.context().close();
    await site.app.close();
    console.log(key, row.passed, Object.keys(row.checks).filter(k => !row.checks[k]).join(','), row.line || '', row.errors.join(','));
    await writeFile(join(out, 'checks.json'), JSON.stringify(results, null, 2) + '\n');
  }
}

try {
  for (const width of [320, 390, 1200]) {
    for (const material of ['glass', 'classic']) await run(width, material);
  }
} finally { await browser.close(); }
if (results.some(r => !r.passed)) process.exitCode = 1;
