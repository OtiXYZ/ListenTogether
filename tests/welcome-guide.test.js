import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { consumeWelcomeGuide, queueWelcomeGuide, showWelcomeGuide } from '../public/welcome-guide.js';
import { initializeTheme, themes } from '../public/theme.js';

function fixture(t) {
  const { window } = new JSDOM('<!doctype html><html data-theme="blue"><body></body></html>', { url: 'https://example.test/' });
  t.after(() => window.close());
  for (const name of ['window', 'document', 'localStorage', 'Event', 'CustomEvent', 'getComputedStyle']) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value: window[name] });
    t.after(() => {
      if (old) Object.defineProperty(globalThis, name, old);
      else delete globalThis[name];
    });
  }
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  window.HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new window.Event('close'));
  };
  const accounts = { qq: {}, netease: {}, bilibili: {} };
  const auth = { manager: { getState: () => ({ accounts }) } };
  const guide = () => window.document.querySelector('.welcome-guide[open]');
  return { auth, accounts, guide };
}

test('only the registered listener consumes their pending guide and closing it is optional', async t => {
  const { auth, guide } = fixture(t);
  queueWelcomeGuide('初见');
  assert.equal(consumeWelcomeGuide('旧账号'), false);
  assert.equal(consumeWelcomeGuide('初见'), true);
  assert.equal(consumeWelcomeGuide('初见'), false);
  showWelcomeGuide(auth);
  guide().querySelector('[data-wg-back]').click();
  assert.equal(guide(), null);
  showWelcomeGuide(auth);
  guide().querySelector('[data-wg-exit]').click();
  assert.equal(guide(), null);
});

test('each account opens its provider first and returns with the latest connection state', async t => {
  const { auth, accounts, guide } = fixture(t);
  let finished = 0;
  showWelcomeGuide(auth, { onFinish: () => finished++ });
  const opened = [];
  auth.open = ({ preferredPlatform, afterClose }) => {
    assert.equal(guide(), null);
    opened.push(preferredPlatform);
    accounts[preferredPlatform].connected = true;
    afterClose();
  };
  for (const platform of ['qq', 'netease', 'bilibili']) {
    const selector = `[data-guide-platform="${platform}"]`;
    guide().querySelector(selector).click();
    await new Promise(resolve => setImmediate(resolve));
    assert.match(guide().querySelector(selector).textContent, /已连接/);
  }
  assert.deepEqual(opened, ['qq', 'netease', 'bilibili']);
  assert.equal(finished, 0);
  guide().querySelector('[data-wg-exit]').click();
  assert.equal(finished, 1);
});

test('a new device starts on 星律 and the guide follows explicit theme choices across tabs', t => {
  const { auth, guide } = fixture(t);
  initializeTheme();
  assert.equal(document.documentElement.dataset.theme, 'resonance');
  assert.equal(localStorage.getItem('tongpin-theme'), null);
  showWelcomeGuide(auth);
  guide().querySelector('[data-wg-next]').click();
  assert.equal(guide().querySelector('[name=guide-theme]:checked').value, 'resonance');
  assert.match(guide().querySelector('[data-theme-swatch=resonance]').textContent, /星律/);
  guide().querySelector('[name=guide-theme][value=blue]').click();
  assert.equal(localStorage.getItem('tongpin-theme'), 'blue');
  localStorage.setItem('tongpin-theme', 'night');
  window.dispatchEvent(new window.StorageEvent('storage', { key: 'tongpin-theme', storageArea: localStorage }));
  assert.equal(document.documentElement.dataset.theme, 'night');
  localStorage.removeItem('tongpin-theme');
  window.dispatchEvent(new window.StorageEvent('storage', { key: 'tongpin-theme', storageArea: localStorage }));
  assert.equal(document.documentElement.dataset.theme, 'resonance');
});

test('the guide saves both choices without showing or changing interface material', t => {
  const { auth, guide } = fixture(t);
  showWelcomeGuide(auth);
  const next = guide().querySelector('[data-wg-next]');
  next.click();
  assert.doesNotMatch(guide().textContent, /Liquid Glass|液态玻璃/i);
  assert.deepEqual([...guide().querySelectorAll('[name=guide-theme]')].map(input => input.value), themes.map(theme => theme.id));
  assert.equal(guide().querySelector('[name="tongpin-material"]'), null);
  guide().querySelector('[name=guide-theme][value=pink]').click();
  guide().querySelector('[name=playback-effects][value=kinetic]').click();
  assert.equal(document.documentElement.dataset.theme, 'pink');
  assert.equal(localStorage.getItem('tongpin-theme'), 'pink');
  assert.equal(JSON.parse(localStorage.getItem('tongpin-playback-effects-v1')).style, 'kinetic');
  guide().querySelector('[data-wg-back]').click();
  next.click();
  assert.ok(guide().querySelector('[value=pink]').checked);
  assert.ok(guide().querySelector('[value=kinetic]').checked);
  next.click();
  assert.equal(guide(), null);
});
