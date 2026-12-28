import assert from 'node:assert/strict';
import test from 'node:test';
import { CROSSFADE_STORAGE_KEY, SmartCrossfade, overlapSeconds, powerGains } from '../public/smart-crossfade.js';

test('automatic and fixed overlaps are bounded by both durations and buffered media', () => {
  assert.equal(overlapSeconds('off', 100, 180, 10), 0);
  assert.equal(overlapSeconds('4', 100, 180, 10), 4);
  assert.equal(overlapSeconds('4', 8, 180, 10), 2);
  assert.equal(overlapSeconds('8', 120, 8, 10), 2);
  assert.equal(overlapSeconds('auto', 120, 80, 2), 1.5);
  assert.equal(overlapSeconds('auto', 120, 80, 10, .001), 6);
  assert.equal(overlapSeconds('auto', 120, 80, 10, .35), 2.5);
  assert.equal(overlapSeconds('auto', 120, 80, 10, null), 4);
  for (const duration of [4, Infinity, NaN, 0, -1]) assert.equal(overlapSeconds('auto', duration, 80, 10), 0);
  for (const reserve of [0, .2, NaN]) assert.equal(overlapSeconds('6', 90, 80, reserve), 0);
});

test('equal-power law preserves nominal energy at ordinary volume and bounds coincident peaks', () => {
  for (let index = 0; index <= 1000; index++) {
    const mix = index / 1000;
    const [tail, head] = powerGains(mix, .6, .6);
    assert.ok(Math.abs(tail ** 2 + head ** 2 - .36) < 1e-12);
    const [a, b] = powerGains(mix, 1, 1);
    assert.ok(a + b <= 1 + 1e-12 && a >= 0 && b >= 0);
  }
});

test('crossfade preferences survive reopening, reject invalid storage and work when storage is blocked', () => {
  const memory = new Map();
  const storage = { getItem: key => memory.get(key), setItem: (key, value) => memory.set(key, value) };
  const fade = new SmartCrossfade(storage);
  assert.equal(fade.mode, 'off');
  fade.configure('auto');
  assert.equal(new SmartCrossfade(storage).mode, 'auto');
  memory.set(CROSSFADE_STORAGE_KEY, '999');
  assert.equal(new SmartCrossfade(storage).mode, 'off');
  const blocked = new SmartCrossfade({ getItem() { throw Error(); }, setItem() { throw Error(); } });
  blocked.configure('8');
  assert.equal(blocked.mode, '8');
});

function mediaPair() {
  function decoder(position) {
    return Object.assign(new EventTarget(), {
      duration: 100, readyState: 4, currentTime: position, volume: .5, muted: false, paused: !position,
      pause() { this.paused = true; },
      play() { this.paused = false; return Promise.resolve(); },
    });
  }
  const current = decoder(97);
  const next = { media: decoder(0), resolved: {} };
  const controller = new SmartCrossfade(null);
  controller.configure('auto');
  const start = () => controller.update({ current, next, key: 'local:4', remaining: 3,
    ahead: () => 8, limitMs: 8000, level: .5, normalize: false });
  return { current, next, controller, start };
}

test('decoder policy, expired grant and unwritable volume always leave a single output', async t => {
  for (const scenario of ['expired', 'denied', 'immutable', 'late', 'stalled']) await t.test(scenario, async () => {
    const { controller, current, next, start } = mediaPair();
    const incoming = next.media;
    if (scenario === 'expired') next.resolved.expiresAt = Date.now() + 2000;
    if (scenario === 'denied') incoming.play = () => Promise.reject(new Error('autoplay'));
    if (scenario === 'immutable') Object.defineProperty(incoming, 'volume', { get: () => 1, set() {} });
    try {
      start();
      if (scenario === 'late') controller.configure('off');
      await new Promise(resolve => setImmediate(resolve));
      if (scenario === 'stalled') {
        assert.equal(controller.active, true);
        incoming.currentTime = .2;
        current.currentTime = 99;
        controller.tick();
      }
      assert.equal(current.volume, .5);
      assert.equal(incoming.paused, true);
      assert.equal(controller.active, false);
      assert.equal(controller.finish(), null);
    } finally { controller.cancel(); }
  });
});

test('local PCM signals overlap in the middle and peak safely for correlated inputs', () => {
  let peak = 0;
  let first = 0;
  let second = 0;
  const rate = 16000;
  for (let sample = 0; sample < rate; sample++) {
    const time = sample / rate;
    const a = Math.sin(2 * Math.PI * 440 * time);
    const b = Math.sin(2 * Math.PI * 880 * time);
    const [left, right] = powerGains(.5, 1, 1);
    const mix = left * a + right * b;
    first += mix * a;
    second += mix * b;
    peak = Math.max(peak, Math.abs(mix), Math.abs(left * a + right * a));
  }
  assert.ok(peak <= 1.000001);
  assert.ok(Math.abs(first * 2 / rate - .5) < .001);
  assert.ok(Math.abs(second * 2 / rate - .5) < .001);
});

test('a reserved decoder, a failed analyser and an output interruption all fall back safely', async () => {
  const { controller, current, next, start } = mediaPair();
  const incoming = next.media;
  try {
    incoming.paused = false;
    start();
    assert.equal(controller.active, false);
    assert.equal(incoming.paused, false, 'leave another handoff alone');
    incoming.paused = true;
    controller.probe = { read() { throw new Error('unavailable'); }, close() {} };
    start();
    await Promise.resolve();
    assert.equal(controller.owns(next), true);
    assert.equal(controller.mix.tail, null);
    for (let i = 1; i <= 30; i++) {
      current.currentTime = 97 + i * .05;
      incoming.currentTime = i * .05;
      controller.tick();
    }
    assert.ok(incoming.volume > .3 && current.volume > .3);
    incoming.dispatchEvent(new Event('error'));
    assert.equal(current.volume, .5);
    assert.equal(incoming.paused, true);
    assert.equal(controller.active, false);
    start();
    assert.equal(controller.active, false);
    assert.equal(controller.take(next), null);
  } finally { controller.cancel(); }
});
