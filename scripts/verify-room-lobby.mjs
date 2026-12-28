// node scripts/verify-room-lobby.mjs <checkout> <results> [chromium|webkit]
// In-memory SQLite, independent accounts, local test tones and a private clipboard stub.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { browserFor, fixture, playing, queue, start } from './qa/listening-fixture.mjs';

const [source, dest, engine = 'chromium'] = process.argv.slice(2);
assert.ok(source && dest && ['chromium', 'webkit'].includes(engine));
await mkdir(dest, { recursive: true });
const site = await fixture({ source, count: 3, duration: 60 });
const browser = await browserFor(engine);
const errors = [];
const action = (p, key) => p.locator(`[data-ms-action="${key}"]`).first();
const rows = p => p.locator('.room-lobby-list button');
const room = (p, name) => rows(p).filter({ hasText: name });
const form = p => p.locator('.room-entry-dialog[open] form');
const lobby = p => p.locator('.ms-room-gate').waitFor();
const inside = p => p.locator('.ms-room-header').waitFor();
const joined = p => p.evaluate(() => window.listeningQA().store.getState().joinedRoom);
const tab = p => p.locator('.ms-tabs [data-ms-tab=room]').click();
async function leave(p) {
  await action(p, 'room-leave').click();
  await lobby(p);
}
async function screenshot(p, label) {
  await p.locator('#toast.visible').waitFor({ state: 'hidden' });
  await p.evaluate(() => Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations === 1)
    .map(a => a.finished.catch(() => {}))));
  assert.ok(await p.evaluate(() => [...document.querySelectorAll('.ms-room-gate, .room-entry-dialog[open], .room-lobby-list button')]
    .every(el => el.scrollWidth <= el.clientWidth + 1)));
  await p.screenshot({ path: join(dest, label + '.png') });
}
async function create(p, name, code = '') {
  await action(p, 'lobby-create').click();
  const f = form(p);
  await f.locator('[name=name]').fill(name);
  assert.equal(await f.locator('[name=code]').getAttribute('required'), null);
  if (code) await f.locator('[name=code]').fill(code);
  else await screenshot(p, 'create');
  await f.locator('button[type=submit]').click();
  await inside(p);
  await p.locator('.ms-invite-banner').waitFor();
  return joined(p);
}
async function copyInvite(p) {
  await p.evaluate(() => {
    window.testInvite = '';
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async text => { window.testInvite = text; },
    } });
  });
  await action(p, 'copy-invite').click();
  await p.waitForFunction(() => window.testInvite);
  return p.evaluate(() => window.testInvite);
}
try {
  const a = await site.open(browser, '林间', 'classic', { viewport: { width: 1280, height: 800 } });
  const b = await site.open(browser, '海风', 'night', { hasTouch: true, viewport: { width: 390, height: 844 } });
  for (const p of [a, b]) p.on('pageerror', e => errors.push(e.message));
  await tab(a);
  await a.getByText(/还没有房间/).waitFor();
  await screenshot(a, 'empty');
  const code = 'summer-room';
  const locked = await create(a, '周末放映室', code);
  assert.ok((await copyInvite(a)).includes('code=' + code));
  await leave(a);
  const open = await create(a, '午后随身听');
  assert.equal(open.requiresCode, false);
  const invitation = await copyInvite(a);
  assert.doesNotMatch(invitation, /口令|code=/);
  const link = invitation.split('\n')[1];
  assert.ok(link.includes('join.html#room=' + open.id));
  await queue(a, 2);
  await start(a);
  await playing(a);
  await tab(b);
  await room(b, open.name).getByText(/1 人在线/).waitFor();
  assert.equal(await rows(b).count(), 2);
  await screenshot(b, 'mobile');
  await room(b, open.name).tap();
  await inside(b);
  await playing(b);
  assert.deepEqual(await joined(b), open);
  assert.equal(await b.evaluate(() => window.listeningQA().store.getState().queue.length), 1);
  await leave(b);
  await room(b, locked.name).tap();
  await form(b).locator('[name=code]').fill('wrong-code');
  await form(b).locator('button[type=submit]').tap();
  await form(b).locator('.listening-room-feedback:not(:empty)').waitFor();
  assert.equal(await joined(b), null);
  await screenshot(b, 'wrong-code');
  await form(b).locator('[name=code]').fill(code);
  await form(b).locator('button[type=submit]').tap();
  await inside(b);
  assert.equal((await joined(b)).id, locked.id);
  console.log('Open/locked UI, share, two-listener playback, wrong code and retry passed');
  await leave(a);
  await room(a, locked.name).getByText(/1 人在线/).waitFor();
  await screenshot(a, 'desktop');
  await a.setViewportSize({ width: 320, height: 568 });
  await screenshot(a, 'small');
  await a.goto(link);
  await a.locator('dialog[open] [data-join]').waitFor();
  assert.equal(await joined(a), null);
  await a.locator('dialog[open] [data-join]').click();
  await inside(a);
  await a.waitForFunction(() => location.hash === '');
  assert.deepEqual(await joined(a), open);
  await a.reload();
  await tab(a);
  await inside(a);
  assert.deepEqual(await joined(a), open);
  assert.equal((await copyInvite(a)).split('\n')[1], link);
  await leave(a);
  await room(a, locked.name).waitFor();
  await a.route('**/api/spaces?lobby=1', route => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await action(a, 'lobby-refresh').click();
  await a.getByText(/暂时无法更新/).waitFor();
  await action(a, 'lobby-refresh').click();
  await a.getByText(/暂时无法更新/).waitFor({ state: 'hidden' });
  await action(a, 'lobby-join').click();
  await form(a).locator('[name=code]').fill(code);
  await form(a).locator('button[type=submit]').click();
  await inside(a);
  assert.equal((await joined(a)).id, locked.id);
  await a.goto(link);
  await a.locator('[data-invite-description]').filter({ hasText: locked.name }).waitFor();
  await a.locator('dialog[open] [data-dismiss]').click();
  await tab(a);
  await inside(a);
  assert.equal((await joined(a)).id, locked.id);
  console.log('Dismissed open-room invite keeps the current protected room');

  const context = await browser.newContext();
  await context.route(url => url.origin !== site.origin, route => route.abort());
  const password = randomUUID();
  const registration = await context.request.post(site.origin + '/api/register?space=solo', {
    headers: { origin: site.origin }, data: { username: '知秋', password, confirmPassword: password },
  });
  assert.equal(registration.status(), 200);
  await context.clearCookies();
  const c = await context.newPage();
  c.setDefaultTimeout(12000);
  c.on('pageerror', e => errors.push(e.message));
  await c.goto(link);
  await c.locator('[data-usage=accept]').click();
  await c.getByText(`登录后即可加入「${open.name}」。`).waitFor();
  await c.locator('#username').fill('知秋');
  await c.locator('#account-password').fill(password);
  await c.locator('#login-form button[type=submit]').click();
  await c.locator('dialog[open] [data-join]').waitFor();
  assert.equal(await joined(c), null);
  await c.locator('dialog[open] [data-join]').click();
  await inside(c);
  assert.deepEqual(await joined(c), open);
  assert.deepEqual(errors, []);
  console.log('Login before joining, confirmation, resume, invitation after reload, refresh recovery, code-only entry passed');
} finally {
  await browser.close();
  await site.app.close();
}
