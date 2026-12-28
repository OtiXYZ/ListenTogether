import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';

const source = await readFile(new URL('../public/music.html', import.meta.url), 'utf8');

// A missing named export breaks module linking before any startup or retry handler can run.
test('the browser player entry links all named imports', async () => {
  const { window } = new JSDOM(source);
  const entry = window.document.querySelector('#player-entry').getAttribute('src');
  window.close();
  await build({
    entryPoints: [fileURLToPath(new URL('../public/' + entry, import.meta.url))],
    platform: 'browser', format: 'esm', bundle: true, write: false, logLevel: 'silent',
  });
});

function page(t, { android = false, entry = './app.js' } = {}) {
  const dom = new JSDOM(source.replace('src="./app.js"', `src="${entry}"`), {
    url: 'https://example.test/music/#section', runScripts: 'outside-only',
  });
  t.after(() => dom.window.close());
  const { document } = dom.window;
  if (android) document.documentElement.setAttribute('data-tongpin-android', '');
  const recovery = document.getElementById('entry-recovery');
  if (recovery) runInContext(recovery.textContent, dom.getInternalVMContext());
  const [player] = document.querySelectorAll('script[type="module"]');
  const dispatch = (node, type = 'error') => node.dispatchEvent(new dom.window.Event(type));
  const retry = () => document.querySelector('[data-entry-retry]');
  const scripts = () => [...document.querySelectorAll('script[type="module"]')];
  return { document, player, dispatch, retry, scripts };
}

test('a failed player entry offers a focused retry and never starts another module by itself', t => {
  const { document, player, retry, dispatch, scripts } = page(t);
  assert.equal(retry(), null);
  dispatch(player);
  assert.equal(retry()?.textContent, '重试加载');
  assert.equal(document.activeElement, retry());
  assert.equal(scripts().length, 1);
  assert.equal(document.querySelectorAll('main').length, 1);
  assert.equal(player.onerror, null);
});

test('a retry keeps the packaged filename, mount and revision and cannot be replayed', t => {
  const { document, player, retry, dispatch, scripts } = page(t, { entry: './app.a9c8.js?v=2' });
  dispatch(player);
  const action = retry();
  assert.ok(action);
  action.click();
  action.click();
  dispatch(player);
  assert.equal(scripts().length, 2);
  const replacement = scripts()[1];
  assert.equal(replacement.src, 'https://example.test/music/app.a9c8.js?v=2&retry=1');
  assert.equal(retry(), null);
  dispatch(replacement, 'load');
  dispatch(replacement);
  assert.equal(retry(), null);
  assert.equal(replacement.onerror, null);
  assert.equal(document.location.hash, '#section');
});

test('a cached dependency failure stops at an explicit reopen choice', t => {
  const { document, player, retry, dispatch, scripts } = page(t);
  dispatch(player);
  assert.ok(retry());
  retry().click();
  dispatch(scripts()[1]);
  assert.equal(retry().textContent, '重新打开页面');
  assert.equal(scripts().length, 2);
  assert.equal(document.activeElement, retry());
  assert.equal(document.location.hash, '#section');
});

test('a running application and a replaced start screen cannot trigger a retry', t => {
  const { player, retry, dispatch, scripts } = page(t);
  assert.equal(scripts().length, 1);
  assert.equal(retry(), null);
  dispatch(player, 'load');
  dispatch(player);
  assert.equal(retry(), null);
  assert.equal(scripts().length, 1);
  const late = page(t);
  late.document.querySelector('#app').textContent = 'active';
  late.dispatch(late.player);
  assert.equal(late.document.querySelector('#app').textContent, 'active');
  assert.equal(late.retry(), null);
});

test('a pending retry cannot replace a later session, including after a second failure', t => {
  const { document, player, retry, dispatch, scripts } = page(t);
  dispatch(player);
  assert.ok(retry());
  retry().click();
  document.querySelector('#app').textContent = 'session';
  dispatch(scripts()[1]);
  assert.equal(document.querySelector('#app').textContent, 'session');
  assert.equal(retry(), null);
});

test('Android retains its native startup error and bundle rollback path', t => {
  const { player, dispatch, retry, scripts } = page(t, { android: true });
  dispatch(player);
  assert.equal(player.onerror, null);
  assert.equal(retry(), null);
  assert.equal(scripts().length, 1);
});

test('the initial error fits within the page even when the normal stylesheets are missing', t => {
  const { document, player, dispatch, retry } = page(t);
  const styles = node => document.defaultView.getComputedStyle(node);
  dispatch(player);
  assert.equal(styles(document.querySelector('#entry-start main')).boxSizing, 'border-box');
  assert.equal(styles(retry()).minHeight, '44px');
  retry().click();
  assert.equal(document.querySelector('#entry-start style'), null, 'fallback styles end with the message');
});
