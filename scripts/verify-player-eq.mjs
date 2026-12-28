// Local, synthetic signal only. Use the same isolated transport as playback QA.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { browserFor, fixture, queue, start, playing } from './qa/listening-fixture.mjs';

const output = process.argv[2];
assert(output, 'Pass an existing screenshot directory');
const lab = await fixture({ duration: 45, count: 3 });
const checks = {};
let browser;
try {
  for (const [engine, width, material] of [['chromium', 1360, 'classic'], ['webkit', 390, 'glass']]) {
    browser = await browserFor(engine);
    const page = await lab.open(browser, engine + 'eq', material,
      { viewport: { width, height: 848 }, hasTouch: width < 500, reducedMotion: 'reduce' });
    page.setDefaultTimeout(6500);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const click = async selector => {
      console.log(engine, selector);
      const node = page.locator(selector).first();
      if (width < 500) await node.tap();
      else await node.click();
    };
    const open = async () => {
      await click('[data-ms-tab="me"]');
      await click('[data-ms-action="personal-settings"]');
      await click('.ms-profile-dialog [data-ms-action="quality"]');
      await click('[data-action="player-eq"]');
      await page.locator('.player-eq').waitFor();
    };
    await queue(page, 2);
    await start(page);
    await playing(page);
    await open();
    await click('.player-eq .ms-settings-switch');
    await click('[data-eq-preset]:nth-child(4)');
    const first = page.locator('[data-eq-index="0"]');
    assert.equal(await first.inputValue(), '6');
    if (width > 500) {
      await first.press('ArrowUp');
      assert.equal(await first.inputValue(), '6.5');
    } else {
      const box = await first.boundingBox();
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height * .15);
      assert(Number(await first.inputValue()) > 6);
    }
    await page.locator('[data-eq-index=preamp]').press('ArrowLeft');
    await click('[data-eq-save]');
    console.log(await page.locator('.player-eq-status').textContent());
    await page.waitForFunction(() => {
      const eq = window.listeningQA().audio.equalizer;
      return eq.sources.size === 1 || eq.unsupported || eq.failed;
    });
    const before = await first.inputValue();
    await click('[data-eq-reset]');
    assert.equal(await first.inputValue(), '0');
    await click('[data-eq-preset]:last-child');
    assert.equal(await first.inputValue(), before);
    assert.equal(await page.locator('[data-eq-index=preamp]').inputValue(), '-0.5');
    assert(await page.locator('.player-eq').evaluate(panel => panel.scrollWidth <= panel.clientWidth + 1));
    assert(await page.locator('.player-eq-bank input').evaluateAll(inputs =>
      inputs.length === 10 && inputs.every(input => input.offsetHeight > input.offsetWidth)));
    await page.waitForTimeout(900);
    assert(await page.locator('.player-eq').evaluate(panel =>
      [...panel.querySelectorAll('input[type=range]')].every(input => {
        const output = input.closest('label').querySelector('.player-eq-db');
        const range = input.getBoundingClientRect();
        const box = output.getBoundingClientRect();
        return parseFloat(output.textContent) === input.valueAsNumber &&
          (box.top >= range.bottom || box.left >= range.right);
      })), 'Slider values must match and sit outside the tracks');
    await page.screenshot({ path: join(output, engine + '-eq.png') });
    const result = await page.evaluate(async () => {
      const { audio } = window.listeningQA();
      const eq = audio.equalizer;
      if (eq.unsupported) {
        const first = audio.audio;
        const stamp = first.currentTime;
        await new Promise(resolve => setTimeout(resolve, 420));
        if (first.paused || first.currentTime <= stamp || eq.sources.size || eq.graph) {
          throw Error('Unconfirmed decoder did not stay native');
        }
        return { bypass: true, nativeProgress: first.currentTime - stamp };
      }
      if (!eq.graph) throw Error('unexpected graph failure');
      const analyser = eq.graph.analyser;
      const read = () => {
        const samples = new Float32Array(analyser.fftSize);
        analyser.getFloatTimeDomainData(samples);
        return Math.max(...samples.map(Math.abs));
      };
      const first = audio.audio;
      const wet = read();
      const saved = eq.settings;
      const peak = async () => {
        await new Promise(resolve => setTimeout(resolve, 200));
        let max = 0;
        for (let i = 0; i < 14; i++) {
          max = Math.max(max, read());
          await new Promise(resolve => setTimeout(resolve, 40));
        }
        return max;
      };
      eq.update({ bands: saved.bands.map(() => 0), preamp: -6 });
      const attenuated = await peak();
      eq.update({ enabled: false });
      await new Promise(resolve => setTimeout(resolve, 260));
      const dry = await peak();
      const liveDb = 20 * Math.log10(attenuated / dry);
      eq.update(saved);
      await audio.reloadSource();
      return { wet, dry, liveDb, retired: first !== audio.audio && !eq.sources.has(first) };
    });
    console.log(engine, result);
    assert((engine === 'webkit' && result.bypass) ||
      (result.retired && result.wet > 0 && result.dry > 0 && Math.abs(result.liveDb + 6) < .6), JSON.stringify(result));
    await playing(page);
    await page.waitForFunction(() => {
      const eq = window.listeningQA().audio.equalizer;
      return eq.sources.size === 1 || eq.unsupported || eq.failed;
    });
    const response = await page.evaluate(async () => {
      const { buildEqualizer, frequencies } = await import('./player-eq.js');
      async function measure(hz, db, preamp = 0, enabled = true, peak = .03) {
        const rate = 48000;
        const ctx = new OfflineAudioContext(1, rate / 2, rate);
        const graph = buildEqualizer(ctx);
        const source = ctx.createOscillator();
        source.frequency.value = hz;
        const gain = ctx.createGain();
        gain.gain.value = peak;
        source.connect(gain).connect(graph.input);
        graph.apply({ enabled, preamp, bands: frequencies.map(f => f === hz ? db : 0) });
        source.start();
        const samples = (await ctx.startRendering()).getChannelData(0).slice(rate / 4);
        const rms = Math.sqrt(samples.reduce((total, n) => total + n * n, 0) / samples.length);
        return { db: 20 * Math.log10(rms * Math.SQRT2 / peak), max: Math.max(...samples.map(Math.abs)) };
      }
      const response = [];
      for (const hz of frequencies) response.push((await measure(hz, 6)).db);
      return { response, off: (await measure(1000, 12, 6, false)).db,
        cut: (await measure(1000, -6)).db, pre: (await measure(1000, 0, -5)).db,
        peak: (await measure(1000, 12, 12, true, .95)).max };
    });
    console.log(engine, response);
    assert(response.response.every(n => Math.abs(n - 6) < .25), JSON.stringify(response));
    assert(Math.abs(response.off) < .05 && Math.abs(response.cut + 6) < .05 &&
      Math.abs(response.pre + 5) < .05 && response.peak <= 1 && response.peak >= .95);
    if (!result.bypass) await page.evaluate(async () => {
      const { audio } = window.listeningQA();
      const eq = audio.equalizer;
      const previous = audio.audio;
      const context = eq.context;
      const Context = window.AudioContext;
      try {
        window.AudioContext = class { constructor() { throw Error('Web Audio denied'); } };
        await context.close();
        const deadline = performance.now() + 4500;
        while (audio.audio === previous || audio.audio.paused || audio.audio.currentTime <= .05) {
          if (performance.now() > deadline) throw Error('Native fallback stalled');
          await new Promise(resolve => setTimeout(resolve, 40));
        }
        if (eq.sources.size || eq.graph || !eq.failed) throw Error('Unexpected capture on denied output');
      } finally { window.AudioContext = Context; }
    });
    await page.reload();
    await page.waitForFunction(() => window.listeningQA?.().audio?.equalizer.settings.enabled);
    assert.equal(await page.evaluate(() => window.listeningQA().audio.equalizer.settings.custom.bands[0]), Number(before));
    assert.deepEqual(errors, []);
    checks[engine] = { width, material, ...result, ...response, saved: true, nativeRecovery: !result.bypass };
    console.log(engine, checks[engine]);
    await browser.close();
    browser = null;
  }
  await writeFile(join(output, 'response.json'), JSON.stringify(checks, null, 2));
} finally {
  await browser?.close();
  await lab.app.close();
}
