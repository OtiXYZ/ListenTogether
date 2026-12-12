// Isolated Android QA only. Clears the disposable weakqa package for each probe.
// Usage: node scripts/verify-android-session.mjs <receipt.json> emulator-NNNN [4,4,4,home4,20,45]
// Requires the localhost HTTPS Android debug fixture (4197), CDP (45200)
// and an ephemeral QA account service (45201). No stored user credentials.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';

const [file, serial, scenarios = '4,4,4,home4,20,45'] = process.argv.slice(2);
assert.ok(file);
assert.match(serial, /^emulator-\d+$/);
const durations = scenarios.split(',');
for (const item of durations) assert.match(item, /^(?:home)?[1-9]\d?$/);
const { chromium } = await import('playwright').catch(() => import(pathToFileURL(process.env.TONGPIN_PLAYWRIGHT ||
  join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs'))));
const app = 'xyz.otisuki.tongpin.weakqa';
const site = 'https://127.0.0.1:4197/music/';
const cdp = 'http://127.0.0.1:45200';
const fixture = 'http://127.0.0.1:45201';
const adb = (...args) => execFileSync('adb', ['-s', serial, ...args], { encoding: 'utf8' }).trim();
const shell = (...args) => adb('shell', ...args);
assert.equal(shell('getprop', 'ro.kernel.qemu'), '1');
assert.match(adb('reverse', '--list'), /tcp:4197 tcp:4197/);
assert.ok(shell('pm', 'path', app).includes(app));
const username = '会话复验' + randomBytes(3).toString('hex');
const password = randomBytes(13).toString('hex');
const response = await fetch(fixture + '/api/register?space=solo', { method: 'POST',
  headers: { origin: fixture, 'content-type': 'application/json' },
  body: JSON.stringify({ username, password, confirmPassword: password }) });
assert.equal(response.status, 200);
const results = { release: shell('getprop', 'ro.build.version.release'), samples: [] };
let browser;

async function launch() {
  shell('am', 'start', '-W', '-n', app + '/xyz.otisuki.tongpin.MainActivity');
  const pid = shell('pidof', app);
  assert.match(pid, /^\d+$/);
  adb('forward', 'tcp:45200', 'localabstract:webview_devtools_remote_' + pid);
  for (let i = 0; i < 75; i++) {
    const targets = await fetch(cdp + '/json/list').then(r => r.json()).catch(() => []);
    if (targets.some(t => t.url === site)) break;
    await wait(300);
  }
  browser = await chromium.connectOverCDP(cdp, { timeout: 9000, noDefaults: true });
  const page = browser.contexts().flatMap(context => context.pages()).find(p => p.url() === site);
  assert.ok(page, 'Expected local QA app');
  page.setDefaultTimeout(25000);
  results.webview = browser.version();
  const consent = page.locator('[data-usage="accept"]');
  const ready = page.locator('body.session-active,#login-form').first();
  await consent.or(ready).first().waitFor();
  if (await consent.isVisible()) await consent.click();
  await ready.waitFor();
  return page;
}

async function observe(page) {
  return page.evaluate(async name => {
    const reply = await fetch('./api/bootstrap?space=solo', { cache: 'no-store' });
    const data = await reply.json();
    return { active: document.body.classList.contains('session-active'), status: reply.status,
      same: data.user?.username === name, login: !!document.getElementById('login-form') };
  }, username);
}

try {
  for (const scenario of durations) {
    assert.equal(shell('pm', 'clear', app), 'Success');
    const page = await launch();
    const login = page.locator('#login-form');
    await login.waitFor();
    await page.locator('#username').fill(username);
    await page.locator('#account-password').fill(password);
    await login.locator('button[type=submit]').click();
    await page.locator('body.session-active').waitFor();
    const start = Date.now();
    const before = await observe(page);
    assert.ok(before.active && before.same && before.status === 200);
    const home = scenario.startsWith('home');
    const ms = Number(scenario.replace(/^home/, '')) * 1000;
    if (home) {
      await wait(700);
      shell('input', 'keyevent', '3');
      await wait(850);
      assert.ok(await page.evaluate(() => document.hidden));
    }
    await wait(Math.max(0, start + ms - Date.now()));
    const killedAfterMs = Date.now() - start;
    shell('am', 'force-stop', app);
    await browser.close().catch(() => {});
    const next = await launch();
    const after = await observe(next);
    const passed = after.active && after.same && after.status === 200 && !after.login;
    results.samples.push({ scenario, home, killedAfterMs, before, after, passed });
    await writeFile(file, JSON.stringify(results, null, 2) + '\n');
    console.log(scenario, killedAfterMs, 'ms', before.status, after.status, passed);
    await browser.close();
  }
} finally {
  await browser?.close().catch(() => {});
}
assert.ok(results.samples.every(r => r.passed), 'App reopened without a session. Inspect the retention receipt.');
