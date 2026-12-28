import assert from 'node:assert/strict';
import { join } from 'node:path';
import { browserFor, fixture, joinPair, playing, queue, start } from './listening-fixture.mjs';

const output = process.argv[2];
assert.ok(output);
const browser = await browserFor('chromium');
const pages = [];
const errors = [];
let site;
const post = async (page, action, sent = action) => {
  const [res] = await Promise.all([page.waitForResponse(r => r.url().includes('/api/duo-space')
    && (action ? r.request().method() === 'POST' && r.request().postDataJSON().action === sent : r.request().method() === 'GET')),
    page.locator(action === 'invite' || action === 'gift' ? '.duo-space [type=submit]' :
      `.duo-space [data-duo="${action || 'refresh'}"]`).first().click()]);
  assert.equal(res.status(), 200, (await res.json()).error?.code || action);
  await page.waitForFunction(() => !document.querySelector('.duo-space [role=status]').textContent.includes('正在'));
};
async function open(page) {
  assert.equal(await page.locator('[data-ms-action=duo-space]').count(), 0);
  if (!await page.locator('.listening-reports[open]').count()) {
    await page.locator('[data-ms-tab=me]').first().click();
    await page.locator('[data-ms-action=listening-reports]').first().click();
  }
  await page.locator('.listening-reports [data-lr=duo]').click();
  await page.locator('.duo-content > *').first().waitFor();
}
async function shot(page, name) {
  await page.waitForTimeout(350);
  assert.ok(await page.locator('.duo-space').evaluate(node => node.scrollWidth <= node.clientWidth + 1));
  await page.screenshot({ path: join(output, name + '.png') });
}
const click = (page, selector) => page.locator('.duo-space ' + selector).first().click();
const tab = (p, id) => click(p, '[data-duo=page][data-id=' + id + ']');
const close = async p => {
  await click(p, '[data-duo=close]');
  await p.locator('.duo-space').waitFor({ state: 'hidden' });
  await p.locator('.listening-reports [data-lr=close]').click();
  await p.locator('.listening-reports').waitFor({ state: 'hidden' });
};

try {
  site = await fixture({ platform: 'bilibili', count: 3, duration: 80 });
  for (const [name, material, width] of [['测试甲','classic',1280],['测试乙','glass',375]]) {
    const page = await site.open(browser, name, material, { viewport: { width, height: 850 }, reducedMotion: 'reduce' });
    pages.push(page);
    page.on('pageerror', error => errors.push(error.name));
    page.on('response', async response => {
      if (response.url().includes('/api/duo-space') && response.request().method() === 'POST' && response.request().postDataJSON().action === 'pulse') {
        const data = await response.json().catch(() => ({}));
        console.log('Heartbeat', pages.indexOf(page), response.status(), data.active, data.error?.code);
      }
    });
    page.setDefaultTimeout(8500);
  }
  const [a,b] = pages;
  await open(a);
  await a.locator('.duo-space [name=target]').fill('测试乙');
  await post(a,'invite');
  await a.locator('.duo-space [data-duo=cancel]').waitFor();
  await open(b);
  await shot(b,'invite-narrow');
  await click(b,'[data-duo=accept]');
  await post(b,'confirm','accept');
  await b.locator('.duo-heading').waitFor();
  await post(a);
  await a.locator('.duo-heading').waitFor();
  await shot(a,'empty-desktop');
  await close(a);
  await close(b);
  await joinPair(a,b);
  await queue(a,2);
  await start(a);
  await Promise.all(pages.map(p => playing(p)));
  console.log('Two local fixture players active');
  let elapsed = 0;
  for (let i = 0; i < 18 && elapsed < 3000; i++) {
    await a.waitForTimeout(1500);
    elapsed = await a.evaluate(async () => {
      const { pair } = await fetch('/api/duo-space').then(r => r.json());
      return pair.duration;
    });
  }
  console.log('Overlapping playback confirmed in milliseconds',elapsed);
  assert.ok(elapsed >= 3000);
  await open(a);
  await open(b);
  await post(a);
  await post(b);
  await a.locator('.duo-space [data-duo=add]').first().waitFor();
  await shot(b,'listening-narrow');
  await click(a,'[data-duo=add]');
  await a.locator('[data-duo=remove]').first().waitFor();
  await tab(a,'notes');
  await a.locator('.duo-space select').selectOption({ index: 1 });
  const note = '听到这段，想和你一起看海。';
  await a.locator('.duo-space textarea').fill(note);
  await post(a,'gift');
  await tab(b,'notes');
  await post(b);
  await b.locator('.duo-space section p').filter({ hasText: note }).first().waitFor();
  await shot(b,'gift-narrow');
  const glass = await b.locator('.duo-space [aria-pressed=true]').evaluate(button => {
    const style = getComputedStyle(button);
    return style.getPropertyValue('--tp-coat').trim() === style.getPropertyValue('--theme-accent').trim();
  });
  assert.ok(glass, 'Selected glass button must use the theme accent for contrast');
  await b.evaluate(() => document.documentElement.dataset.theme = 'night');
  await shot(b,'gift-night-narrow');
  await b.keyboard.press('Escape');
  await b.locator('.duo-space').waitFor({state:'hidden'});
  await open(b);
  await tab(b,'list');
  await click(b,'[data-duo=like]');
  await b.locator('[data-duo=unlike]').first().waitFor();
  await tab(a,'list');
  await post(a);
  await click(a,'[data-duo=like]');
  await a.locator('[data-duo=unlike]').first().waitFor();
  await tab(a,'overview');
  await shot(a,'listening-desktop');
  await tab(a,'privacy');
  await post(a,'record');
  const consent = await b.evaluate(async () => (await fetch('/api/duo-space').then(res => res.json())).pair.together);
  assert.equal(consent, false);
  await shot(a,'privacy-desktop');
  await tab(b,'privacy');
  await post(b);
  await shot(b,'privacy-night-narrow');
  await click(a,'[data-duo=unlink]');
  await post(a,'confirm','unlink');
  await post(b);
  await b.locator('.duo-space [name=target]').waitFor();
  assert.equal(await b.locator('.duo-space textarea, .duo-space .duo-song, .duo-heading').count(),0);
  assert.deepEqual(errors, []);
  console.log('PASS: invitation, mutual decision, real room overlap, shared edits, gift, likes, pause and unlink');
} catch (error) {
  for (const [i,page] of pages.entries()) {
    console.log(i, await page.locator('.duo-space').evaluate(d => ({open:d.open,status:d.querySelector('[role=status]').textContent,buttons:[...d.querySelectorAll('button')].map(b=>b.dataset.duo)})).catch(()=>null));
  }
  for (const page of pages) {
    console.log(await page.evaluate(() => {
      const qa = window.listeningQA?.();
      return { loggedIn: Boolean(qa?.store), room: Boolean(qa?.state?.joinedRoom),
        playing: qa?.audioStatus?.state, library: qa?.state?.liked.length,
        volume: qa?.store.getPlaybackState().volume, ready: qa?.audio?.audio?.readyState,
        seconds: Math.floor(qa?.audio?.currentTime), blocked: qa?.audio?.audio?.muted };
    }).catch(()=>null));
  }
  throw error;
} finally {
  for (const page of pages) await page.context().close();
  await site?.app.close();
  await browser.close();
}
