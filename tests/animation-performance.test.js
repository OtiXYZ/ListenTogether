import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { animationRate, applyAnimationRate, motionEasing, nextMotionFrame } from '../public/animation-performance.js';
import { initializeTheme, setAnimationRate } from '../public/theme.js';

const curve = 'cubic-bezier(.22,.72,.24,1)';

function fixture(t) {
  const { window } = new JSDOM('<!doctype html><html></html>', { url: 'https://test.local/' });
  const restore = [];
  for (const [name, value] of Object.entries({
    window, document: window.document, getComputedStyle: window.getComputedStyle,
    Event: window.Event, CustomEvent: window.CustomEvent, CSS: { supports: () => true },
  })) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    restore.push(() => descriptor ? Object.defineProperty(globalThis, name, descriptor) : delete globalThis[name]);
  }
  t.after(() => {
    applyAnimationRate('display');
    restore.forEach(reset => reset());
    window.close();
  });
  return window;
}

test('animation preference defaults to native timing, persists and follows other windows', t => {
  const w = fixture(t);
  initializeTheme();
  const root = w.document.documentElement;
  assert.equal(root.dataset.animationRate, 'display');
  assert.equal(motionEasing(340, curve), curve);
  setAnimationRate('60');
  assert.equal(animationRate(), '60');
  const sampled = motionEasing(340, curve);
  assert.equal(root.style.getPropertyValue('--player-enter-easing'), sampled);
  assert.equal(sampled.split(',').length, 21);
  const [key] = Object.keys(w.localStorage).filter(name => name.endsWith('-animation-rate'));
  assert.equal(w.localStorage.getItem(key), '60');
  w.localStorage.removeItem(key);
  w.dispatchEvent(new w.StorageEvent('storage', { key, storageArea: w.localStorage }));
  assert.equal(root.dataset.animationRate, 'display');
  assert.equal(root.style.getPropertyValue('--player-enter-easing'), '');
  assert.equal(motionEasing(340, curve), curve);
});

test('effect scheduling follows high refresh and respects 60 fps without slowing the clock', t => {
  fixture(t);
  let frame;
  const old = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = callback => { frame = callback; return 1; };
  t.after(() => { if (old) globalThis.requestAnimationFrame = old; else delete globalThis.requestAnimationFrame; });
  for (const hz of [60, 90, 120, 144, 165]) {
    const samples = [];
    const request = nextMotionFrame(now => { samples.push(now); request(); });
    request();
    for (const mode of ['display', '60', 'display']) {
      applyAnimationRate(mode);
      samples.length = 0;
      for (let i = 0; i < hz; i++) frame(i * 1000 / hz);
      assert.equal(samples.length, mode === '60' ? 60 : hz);
    }
  }
});
