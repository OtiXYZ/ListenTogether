// Run from the isolated web root via limited.py. The fixture intercepts
// provider traffic and serves only locally generated sine waves.
import { browserFor, fixture, queue, start, playing } from './listening-fixture.mjs';
import { writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const output = process.argv[2];
assert.ok(output, 'Provide a directory for the screenshots and media clock samples');
const site = await fixture({ platform: 'netease', duration: 12, count: 3 });
let browser;
try {
  browser = await browserFor();
  const page = await site.open(browser, '本机测试', 'classic', {
    viewport: { width: 360, height: 800 }, reducedMotion: 'reduce',
  });
  const errors = [];
  page.on('pageerror', error => errors.push(error.name));
  const sample = () => page.evaluate(() => {
    const { audio, store } = window.listeningQA();
    const state = store.getPlaybackState();
    const next = audio._next?.media;
    const mix = audio._crossfade.mix;
    if (mix && next) window.incoming = next;
    return {
      id: state.currentId?.slice(-4), version: state.playbackVersion, playing: state.playing,
      a: audio.audio.currentTime, volume: audio.audio.volume, b: next?.currentTime, bVolume: next?.volume,
      mix: mix?.progress, position: state.initialPosition, queue: state.queue.length,
      history: store.getState().history.length, adopt: audio.audio === window.incoming,
    };
  });

  await page.locator('[data-ms-tab="me"]:visible').first().click();
  await page.locator('[data-ms-action=personal-settings]:visible').first().click();
  const quality = page.locator('[data-ms-action=quality]:visible').first();
  await quality.click();
  const select = page.locator('#smart-crossfade');
  const trigger = page.locator('#smart-crossfade-trigger');
  async function choose(mode) {
    await trigger.click();
    const name = await select.locator(`option[value="${mode}"]`).textContent();
    await page.getByRole('option', { name, exact: true }).click();
    assert.equal(await select.inputValue(), mode);
    assert.equal(await trigger.textContent(), name);
  }
  for (const mode of ['auto', 'off', '6', '2']) await choose(mode);
  await page.waitForTimeout(360);
  await page.screenshot({ path: output + '/mobile.png' });
  assert.equal(await page.evaluate(() => window.listeningQA().audio.getStatus().crossfade), '2');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(450);
  await page.setViewportSize({ width: 1280, height: 820 });
  if (!await trigger.isVisible()) await quality.click();
  await page.waitForTimeout(450);
  assert.equal(await select.inputValue(), '2');
  await choose('auto');
  await page.evaluate(async () => {
    const { setTheme } = await import('/theme.js');
    setTheme('night');
  });
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'night');
  await page.waitForTimeout(480);
  if (!await trigger.isVisible()) await quality.click();
  await page.waitForTimeout(360);
  assert.equal(await select.inputValue(), 'auto');
  await page.screenshot({ path: output + '/desktop.png' });
  await choose('2');
  await queue(page, 3, 'netease');
  await start(page);
  await playing(page, 0);
  await page.evaluate(() => window.listeningQA().store.seek(7));
  const samples = [];
  let captured = false;
  for (let i = 0; i < 50; i++) {
    await page.waitForTimeout(160);
    const frame = await sample();
    samples.push(frame);
    if (!captured && frame.mix > .2 && frame.mix < .85 && frame.b > 0) {
      const status = page.locator('#smart-crossfade-status');
      if ((await status.textContent())?.includes('正在交叉淡化')) {
        await page.screenshot({ path: output + '/live.png' });
        captured = true;
      }
    }
    if (frame.id === '0001' && frame.playing && frame.a > 2.2) break;
  }
  await writeFile(output + '/overlap.json', JSON.stringify(samples, null, 2));
  const overlap = samples.filter(s => s.mix > 0 && s.b > 0);
  const final = samples.at(-1);
  assert.ok(overlap.length >= 3);
  assert.ok(overlap.some(s => s.mix > .25 && s.mix < .75 && s.volume > 0 && s.bVolume > 0));
  assert.ok(overlap.every(s => s.volume + s.bVolume <= 1.001));
  assert.ok(overlap.at(-1).a > overlap[0].a && overlap.at(-1).b > overlap[0].b);
  assert.ok(overlap.at(-1).volume < overlap[0].volume && overlap.at(-1).bVolume > overlap[0].bVolume);
  assert.equal(final.adopt, true);
  assert.equal(final.version, overlap[0].version + 1);
  assert.ok(final.position > 1 && final.a > final.position);
  assert.equal(final.history, 1);
  assert.equal(site.attempts[1], 1);
  console.log({ frames: overlap.length, offset: final.position, history: final.history, adopted: final.adopt });

  // Confirm a real transport pause during the next overlap stops both outputs.
  await page.evaluate(() => window.listeningQA().store.seek(8));
  await page.waitForFunction(() => {
    const { audio } = window.listeningQA();
    return audio._crossfade.mix?.progress > .2 || audio.audio.ended || audio.audio.currentTime > 11.8;
  }, null, { polling: 50, timeout: 15000 });
  if (!await page.evaluate(() => window.listeningQA().audio._crossfade.active)) {
    console.log(await page.evaluate(() => {
      const { audio, store } = window.listeningQA();
      const next = audio._next;
      return { clock: audio.currentTime, status: audio.getStatus().state, loaded: next?.media?.readyState,
        attempted: next?.attempted, preparations: next?.preparations, queue: store.getPlaybackState().queue.length,
        eligible: audio._canCrossfade(store.getPlaybackState()), rate: audio.audio.playbackRate };
    }));
    throw Error('second crossfade did not start');
  }
  const paused = await page.evaluate(async () => {
    const { audio, store } = window.listeningQA();
    const second = audio._next.media;
    await store.togglePlay();
    return { active: audio._crossfade.active, paused: audio.audio.paused, other: second.paused,
      level: audio.audio.volume, history: store.getState().history.length };
  });
  assert.equal(paused.active, false);
  assert.ok(paused.paused && paused.other && paused.level > 0);
  assert.equal(paused.history, 1);
  assert.deepEqual(errors, []);
  assert.ok(captured, 'verified live status in the open dialog');
  console.log({ paused });
} finally {
  await browser?.close();
  await site.app.close();
}
