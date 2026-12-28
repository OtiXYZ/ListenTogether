import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';

let moduleId = 0;
async function fixture(t) {
  const dom = new JSDOM('<!doctype html><html><body><button id="outside">房间</button></body></html>', { url: 'https://example.test/music/' });
  for (const name of ['window', 'document', 'localStorage']) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value: dom.window[name] });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else delete globalThis[name];
    });
  }
  dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  dom.window.HTMLDialogElement.prototype.close = function () {
    if (!this.open) return;
    this.open = false;
    this.dispatchEvent(new dom.window.Event('close'));
  };
  t.after(() => dom.window.close());
  const consent = await import(`../public/usage-consent.js?test=${++moduleId}`);
  return { ...consent, window: dom.window, storage: dom.window.localStorage, dialog: () => dom.window.document.querySelector('dialog') };
}

test('first entry waits for a custom modal and persists the versioned choice', async t => {
  const c = await fixture(t);
  const entering = c.ensureUsageConsent();
  assert.equal(c.hasAcceptedUsage(), false);
  assert.equal(c.dialog().open, true);
  assert.equal(c.dialog().getAttribute('aria-labelledby'), 'usage-consent-title');
  assert.deepEqual([...c.dialog().querySelectorAll('button')].map(button => button.textContent), ['取消退出', '确定进入']);
  assert.equal(c.ensureUsageConsent(), entering, 'concurrent calls share one protected choice');
  c.dialog().querySelector('[data-usage="accept"]').click();
  assert.equal(await entering, true);
  const value = JSON.parse(c.storage.getItem(c.USAGE_CONSENT_KEY));
  assert.equal(value.version, 1);
  assert.equal(value.accepted, true);
  assert.ok(value.acceptedAt > 0);
  assert.equal(c.hasAcceptedUsage(), true);
  assert.equal(await c.ensureUsageConsent(), true);
  assert.equal(c.dialog(), null);
});

test('cancel, Escape and external close exit without granting access', async t => {
  const c = await fixture(t);
  for (const method of ['button', 'escape', 'close']) {
    let exits = 0;
    const pending = c.ensureUsageConsent({ exit: () => { exits++; } });
    const dialog = c.dialog();
    if (method === 'button') dialog.querySelector('[data-usage="cancel"]').click();
    if (method === 'escape') dialog.dispatchEvent(new c.window.Event('cancel', { cancelable: true }));
    if (method === 'close') dialog.close();
    assert.equal(await pending, false, method);
    assert.equal(exits, 1, method);
    assert.equal(c.hasAcceptedUsage(), false);
  }
});

test('blocked localStorage remembers only the current module lifetime', async t => {
  const c = await fixture(t);
  const blocked = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); }, removeItem() { throw new Error('blocked'); } };
  const pending = c.ensureUsageConsent({ storage: blocked });
  c.dialog().querySelector('[data-usage="accept"]').click();
  assert.equal(await pending, true);
  assert.equal(c.hasAcceptedUsage(blocked), true);
  const freshPage = await import(`../public/usage-consent.js?fresh=${++moduleId}`);
  assert.equal(freshPage.hasAcceptedUsage(blocked), false);
  await c.revokeUsageConsent({ storage: blocked, exit() {} });
  assert.equal(c.hasAcceptedUsage(blocked), false);
});

test('missing, refused, malformed and older consent records require a new decision', async t => {
  const c = await fixture(t);
  for (const value of ['null', '{}', '{broken', JSON.stringify({ version: 0, accepted: true, acceptedAt: 1 }),
    JSON.stringify({ version: 1, accepted: false, acceptedAt: 1 }),
    JSON.stringify({ version: 1, accepted: true, acceptedAt: 'yesterday' })]) {
    c.storage.setItem(c.USAGE_CONSENT_KEY, value);
    assert.equal(c.hasAcceptedUsage(), false, value);
  }
});

test('withdrawal stops the session before clearing its marker and exits once', async t => {
  const c = await fixture(t);
  c.storage.setItem(c.USAGE_CONSENT_KEY, JSON.stringify({ version: 1, accepted: true, acceptedAt: 1 }));
  const order = [];
  let finishCleanup;
  const beforeExit = async () => {
    order.push('disconnect and destroy');
    assert.equal(c.hasAcceptedUsage(), true);
    await new Promise(resolve => { finishCleanup = resolve; });
  };
  const exit = () => { assert.equal(c.storage.getItem(c.USAGE_CONSENT_KEY), null); order.push('exit'); };
  const first = c.revokeUsageConsent({ beforeExit, exit });
  const second = c.revokeUsageConsent({ beforeExit, exit });
  assert.equal(c.hasAcceptedUsage(), true);
  finishCleanup();
  await Promise.all([first, second]);
  assert.deepEqual(order, ['disconnect and destroy', 'exit']);
  assert.equal(c.hasAcceptedUsage(), false);
});

test('another tab withdrawing consent stops and exits this page', async t => {
  const c = await fixture(t);
  c.storage.setItem(c.USAGE_CONSENT_KEY, JSON.stringify({ version: 1, accepted: true, acceptedAt: 1 }));
  const order = [];
  const unwatch = c.watchUsageConsent({ beforeExit: () => order.push('stop'), exit: () => order.push('exit') });
  c.storage.removeItem(c.USAGE_CONSENT_KEY);
  c.window.dispatchEvent(new c.window.StorageEvent('storage', { key: c.USAGE_CONSENT_KEY, storageArea: c.storage }));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(order, ['stop', 'exit']);
  unwatch();
});

test('review preserves the accepted timestamp and keyboard focus wraps within the dialog', async t => {
  const c = await fixture(t);
  const accepted = JSON.stringify({ version: 1, accepted: true, acceptedAt: 123 });
  c.storage.setItem(c.USAGE_CONSENT_KEY, accepted);
  const pending = c.showUsageConsent({ review: true });
  const body = c.dialog().querySelector('[tabindex="0"]');
  const button = c.dialog().querySelector('button');
  button.focus();
  button.dispatchEvent(new c.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
  assert.equal(c.window.document.activeElement, body);
  body.dispatchEvent(new c.window.KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
  assert.equal(c.window.document.activeElement, button);
  button.click();
  assert.equal(await pending, true);
  assert.equal(c.storage.getItem(c.USAGE_CONSENT_KEY), accepted);
});

test('entry points await consent before startup', async () => {
  const [app, local, native] = await Promise.all([
    'public/app.js', 'public/local-app.js',
    'mobile/android/app/src/main/java/xyz/otisuki/tongpin/MainActivity.java',
  ].map(path => readFile(new URL(`../${path}`, import.meta.url), 'utf8')));
  assert.match(app, /if \(await ensureUsageConsent\([\s\S]*await openRoom\(\)/);
  assert.match(local, /if \(await ensureUsageConsent\([\s\S]*await boot\(\)/);
  assert.ok(native.indexOf('source != web || !mainFrame') < native.indexOf('"TONGPIN_EXIT"'));
  assert.match(native, /"TONGPIN_EXIT"[\s\S]*json.length\(\) == 2 && Integer.valueOf\(1\).equals\(json.opt\("version"\)\)\) finish\(\)/);
});

test('mobile About exposes consent review and places withdrawal after the other options', async t => {
  const c = await fixture(t);
  const { MobileShell } = await import('../public/mobile-shell.js');
  const shell = Object.create(MobileShell.prototype);
  shell.callbacks = {};
  shell.state = { user: { username: '听众' }, playlists: [], liked: [], history: [] };
  const page = c.window.document.createElement('div');
  page.innerHTML = shell.renderMe();
  assert.ok(page.querySelector('[data-ms-action="about"]'));
  assert.equal(page.querySelector('[data-ms-action="revoke-usage"]'), null);
  page.innerHTML = shell.renderAbout();
  assert.ok(page.querySelector('[data-ms-action="usage"]'));
  assert.equal([...page.querySelectorAll('button')].at(-1).dataset.msAction, 'revoke-usage');
});

test('the installed Android readiness script can reveal consent before any room request', async t => {
  const c = await fixture(t);
  const app = document.createElement('div');
  app.id = 'app';
  app.innerHTML = '<div class="boot-screen">正在连接房间</div>';
  document.body.append(app);
  const messages = [];
  c.window.TongpinNative = { postMessage: value => messages.push(JSON.parse(value)) };
  const [readinessSource, appSource] = await Promise.all([
    readFile(new URL('../mobile/android/app/src/main/assets/page-readiness.js', import.meta.url), 'utf8'),
    readFile(new URL('../public/app.js', import.meta.url), 'utf8'),
  ]);
  const origin = 'https://example.test';
  c.window.history.replaceState(null, '', '/music/');
  const readiness = new Function('window', 'document', 'location', 'MutationObserver', `return ${readinessSource}`)
    (c.window, document, c.window.location, c.window.MutationObserver);
  readiness(true, origin);
  let requests = 0;
  const renderSource = appSource.slice(appSource.indexOf('function renderAndroidConnection('), appSource.indexOf('async function returnToLogin('));
  const render = new Function('$', 'brand', 'openRoom', `${renderSource}; return renderAndroidConnection;`)
    (selector => document.querySelector(selector), '', () => { requests++; });
  const startupSource = appSource.slice(appSource.lastIndexOf('watchUsageConsent({beforeExit:stopForUsageExit});'));
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const startup = new AsyncFunction('androidShell', 'renderAndroidConnection', 'ensureUsageConsent', 'stopForUsageExit', 'openRoom', 'watchUsageConsent', startupSource);
  const entering = startup(true, render, c.ensureUsageConsent, () => {}, () => { requests++; }, () => {});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(c.hasAcceptedUsage(), false);
  assert.equal(c.dialog().open, true);
  assert.equal(readiness(false, origin), 1);
  assert.equal(app.querySelector('[data-offline-library]'), null);
  assert.ok(messages.some(message => message.type === 'TONGPIN_PAGE_READY'));
  assert.equal(requests, 0);
  c.dialog().querySelector('[data-usage="accept"]').click();
  await entering;
  assert.equal(requests, 1);
});

test('Android and Web wait for the same session check before opening a room', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const source = app.slice(app.indexOf('async function readSession('), app.indexOf('function renderBrowserConnectionError('));
  for (const androidShell of [true, false]) {
    const calls = [];
    const session = { passwordAuth: true, user: null };
    const startupRequest = async (path, options, timeout) => {
      calls.push([path, timeout]);
      return session;
    };
    const open = new Function('androidShell', 'startupRequest', 'renderLogin', 'startSession', 'renderAndroidConnection', `
      let passwordAuth, previewPasswordEntry;
      const iosShell = false, usageExiting = false, hasAcceptedUsage = () => true;
      ${source}
      return openRoom;
    `)(androidShell, startupRequest, () => calls.push('login'), () => calls.push('room'), () => {});
    await open();
    assert.deepEqual(calls, [['/api/session?space=solo', 12000], 'login']);
    calls.length = 0;
    session.user = { username: 'demo' };
    await open();
    assert.deepEqual(calls, [['/api/session?space=solo', 12000], 'room']);
  }
});
