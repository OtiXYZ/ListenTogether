// Run from web/ with an output directory. In-memory solo API and one local test signal.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { browserFor, fixture, playing, queue, start, testAudio } from './listening-fixture.mjs';

const output = process.argv[2];
assert.ok(output);
const duration = 12;
const lab = await fixture({ duration, count: 3, encoding: await testAudio(duration, 'wav44') });
let browser, page;
try {
  browser = await browserFor(process.argv[3]);
  page = await lab.open(browser, 'ab' + randomUUID().slice(0, 7), 'classic', {
    viewport: { width: 390, height: 844 }, reducedMotion: 'reduce',
  });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await queue(page, 3);
  await start(page);
  await playing(page);
  await page.locator('.ms-mini-song').click();
  const strip = page.locator('.lyrics-page .lp-ab');
  const panel = page.locator('.ab-panel');
  async function openLoopSettings() {
    assert.equal(await strip.isVisible(), false);
    await page.locator('.lp-more-toggle:visible').click();
    await page.locator('[data-lp-more=ab-loop]').click();
    await panel.waitFor();
  }
  const transport = page.locator('.lp-transport');
  assert.deepEqual(await transport.locator('button:visible').evaluateAll(buttons => buttons.map(b => b.dataset.lp)),
    ['queue', 'previous', 'play', 'next', 'more']);
  assert.equal(await page.locator('.lp-kicker').evaluate(el => getComputedStyle(el).userSelect), 'none');
  await openLoopSettings();
  await panel.locator('[data-ab-mark=a]:enabled').click({ timeout: 3500 });
  await page.waitForTimeout(1400);
  await panel.locator('[data-ab-mark=b]').click();
  await panel.locator('select').selectOption('5');
  await panel.locator('#ab-a:enabled').press('ArrowLeft');
  await panel.locator('#ab-b:enabled').press('ArrowRight');
  const [a, b] = await panel.locator('input').evaluateAll(nodes => nodes.map(n => n.valueAsNumber));
  assert.ok(b - a >= 1);
  await page.evaluate(([a,b]) => {
    const { audio, store } = window.listeningQA();
    const element = audio.audio;
    window.samples = { a, b, from: [], to: [], ends: 0, initial: store.getState().queue };
    const seek = store.seek.bind(store);
    store.seek = position => {
      if (position === a) window.samples.from.push(element.currentTime);
      return seek(position);
    };
    element.addEventListener('seeked', () => window.samples.to.push(element.currentTime));
    element.addEventListener('ended', () => window.samples.ends++);
  }, [a, b]);
  await page.waitForFunction(() => window.samples.from.length >= 1);
  await page.screenshot({ path: join(output, 'mobile.png') });
  await page.locator('[data-ab-close]').click();
  await page.locator('.lp-play').click();
  await page.waitForFunction(() => !window.listeningQA().state.playing);
  const paused = await page.evaluate(() => window.samples.from.length);
  await page.waitForTimeout(1600);
  assert.equal(await page.evaluate(() => window.samples.from.length), paused);
  await page.locator('.lp-play').click();
  await page.waitForFunction(() => document.querySelector('.lp-ab-state').textContent.includes('5/5'));
  const result = await page.evaluate(() => ({ ...window.samples, queue: window.listeningQA().state.queue }));
  assert.deepEqual(result.initial, result.queue);
  assert.equal(result.ends, 0);
  const offsets = result.from.map(time => Math.round((time - b) * 1000));
  const landings = result.to.filter(time => Math.abs(time - a) < .35).map(time => Math.round((time - a) * 1000));
  console.log({ a, b, offsets, landings, paused, ends: result.ends });
  assert.ok(offsets.length >= 3 && offsets.every(value => Math.abs(value) < 250));
  assert.ok(landings.length >= 3);
  await page.setViewportSize({ width: 1366, height: 820 });
  await openLoopSettings();
  await panel.locator('[data-ab-toggle]').click();
  await page.waitForFunction(() => window.samples.from.length >= 4);
  await page.locator('[data-ab-close]').click();
  await page.screenshot({ path: join(output, 'desktop.png') });
  await strip.locator('[data-ab-open]').click();
  await panel.locator('[data-ab-clear]').click();
  await panel.locator('[data-ab-close]').click();
  assert.equal(await strip.isVisible(), false);
  await page.evaluate(() => window.listeningQA().store.seek(9));
  await page.waitForFunction(() => window.listeningQA().audio.currentTime >= 9);
  await openLoopSettings();
  await panel.locator('[data-ab-mark=a]').click();
  await panel.locator('select').selectOption('2');
  await page.waitForTimeout(1100);
  await panel.locator('[data-ab-mark=b]').click();
  await panel.locator('#ab-b:enabled').press('End');
  assert.equal(await panel.locator('#ab-b').inputValue(), String(duration));
  await page.waitForFunction(() => document.querySelector('.lp-ab-state').textContent.includes('1/2'));
  await panel.locator('[data-ab-toggle]').click();
  await panel.locator('[data-ab-toggle]').click();
  await page.waitForFunction(() => window.samples.ends === 1 && window.listeningQA().audio.currentTime < 11);
  await playing(page, 1);
  assert.equal(await page.evaluate(() => window.samples.ends), 2);
  await panel.locator('[data-ab-close]').click();
  assert.equal(await page.locator('.lp-ab-state').textContent(), '未开启');
  console.log('tail replay and natural next track passed');
  await openLoopSettings();
  await panel.locator('[data-ab-mark=a]').click();
  await page.waitForTimeout(1200);
  await panel.locator('[data-ab-mark=b]').click();
  await page.locator('.lp-ab:visible').waitFor();
  await panel.locator('[data-ab-close]').click();
  await page.locator('[data-lp=next]').click();
  await playing(page, 2);
  assert.equal(await page.locator('.lp-ab-state').textContent(), '未开启');
  await page.setViewportSize({ width: 320, height: 640 });
  await openLoopSettings();
  await panel.locator('[data-ab-mark=a]:enabled').click();
  await page.waitForTimeout(1200);
  await panel.locator('[data-ab-mark=b]').click();
  await panel.locator('[data-ab-close]').click();
  await strip.locator('[data-ab-mark=b][data-marked]:enabled').waitFor();
  const progress = page.locator('.lp-progress');
  await progress.evaluate(input => {
    input.value = '6';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const beforeDrag = await page.evaluate(() => window.listeningQA().store.getPlaybackState().playbackVersion);
  await page.waitForTimeout(1600);
  assert.equal(await page.evaluate(() => window.listeningQA().store.getPlaybackState().playbackVersion), beforeDrag);
  await progress.evaluate(input => input.dispatchEvent(new Event('change', { bubbles: true })));
  await page.waitForFunction(() => window.listeningQA().audio.currentTime >= 6);
  assert.equal(await page.locator('.lp-ab-state').textContent(), '未开启');
  console.log('drag held past B and manual seek took priority');
  assert.deepEqual(errors, []);
  console.log('manual next and cleanup passed');
  if (process.argv.includes('--appearance')) {
    await captureAppearance(page, strip, panel, openLoopSettings);
    assert.deepEqual(errors, []);
  }
} catch (error) {
  if (page && !page.isClosed()) {
    console.log(await page.evaluate(() => {
      const { state, audio, audioStatus } = window.listeningQA();
      return { mode: state.playbackScope, output: state.soloOutput, kind: audioStatus.kind,
        state: audioStatus.state, t: audio.currentTime, paused: audio.audio.paused,
        summary: document.querySelector('.lp-ab-state')?.textContent, samples: window.samples,
        message: document.querySelector('.ab-message')?.textContent };
    }));
    await page.screenshot({ path: join(output, 'debug.png') });
  }
  throw error;
} finally {
  await browser?.close();
  await lab.app.close();
}

async function captureAppearance(page, strip, panel, openLoopSettings) {
  await page.locator('.lp-play').click();
  await page.waitForFunction(() => !window.listeningQA().state.playing);
  await openLoopSettings();
  for (const [point, target] of [['a', 2], ['b', 8]]) {
    await page.evaluate(position => window.listeningQA().store.seek(position), target);
    await page.waitForFunction(position => {
      const media = window.listeningQA().audio.audio;
      return !media.seeking && Math.abs(media.currentTime - position) < .1;
    }, target);
    await panel.locator('[data-ab-mark=' + point + ']:enabled').click();
  }
  await panel.locator('select').selectOption('5');
  await panel.locator('[data-ab-close]').click();
  await page.locator('.lp-play').click();
  await page.waitForFunction(() => document.querySelector('.lp-ab-state').textContent.includes('1/5'));
  await page.waitForFunction(() => window.listeningQA().audio.currentTime > 4);
  for (const [width, height, name] of [[390, 844, 'phone-loop'], [1366, 820, 'desktop-loop']]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(320);
    await strip.locator('i[data-end]').waitFor();
    assert.ok(await strip.evaluate(node => node.hasAttribute('data-active')));
    await page.screenshot({ path: join(output, name + '.png') });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await strip.locator('[data-ab-open]').click();
  await page.screenshot({ path: join(output, 'phone-options.png') });
  await panel.locator('[data-ab-close]').click();
  await page.evaluate(async () => {
    const theme = await import('./theme.js');
    theme.setTheme('night');
  });
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'night');
  await page.emulateMedia({ reducedMotion: 'no-preference', colorScheme: 'dark' });
  await page.setViewportSize({ width: 320, height: 640 });
  await strip.locator('[data-ab-open]').click();
  await page.waitForTimeout(500);
  assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().bottom <= innerHeight));
  const row = await panel.locator('.ab-limit').evaluate(label => {
    const text = document.createRange();
    text.selectNodeContents(label.firstChild);
    return text.getClientRects().length;
  });
  assert.equal(row, 1, 'narrow night label must stay on one line');
  await page.screenshot({ path: join(output, 'night-options.png') });
  await panel.locator('[data-ab-close]').click();
  await panel.waitFor({ state: 'hidden' });
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(output, 'night-loop.png') });
  assert.ok(await strip.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
  console.log('light and night, 320/390/1366, regular and reduced motion passed');
}
