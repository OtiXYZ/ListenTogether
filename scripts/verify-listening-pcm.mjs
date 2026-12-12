// node scripts/verify-listening-pcm.mjs <checkout> <receipt.json> [chromium|webkit]
// TONGPIN_QA_AUDIO=wav44 (44.1 kHz WAV) or aac (macOS afconvert). Default WAV is 8 kHz.
// TONGPIN_QA_EARLY_METER=1 attaches before playback to control for analyser warm-up.
// Check the decoded signal before the OS mixer. Never capture system or microphone audio.
// The test fixture generates a different sine wave for each track on the same origin.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { browserFor, fixture, playing, queue, start, joinPair, testAudio } from './qa/listening-fixture.mjs';

const [source, output, engine = 'chromium'] = process.argv.slice(2);
assert.ok(source && output);
const duration = 40;
const earlyMeter = process.env.TONGPIN_QA_EARLY_METER === '1';
const encoding = await testAudio(duration, process.env.TONGPIN_QA_AUDIO);
let outage = false;
const site = await fixture({ source, count: 4, duration, encoding, requestHook(req, res) {
  if (!outage || req.method !== 'GET' || !req.url.startsWith('/api/room?space=solo')) return false;
  res.writeHead(503, { 'Content-Type': 'application/json' });
  res.end('{"error":{"code":"fixture-outage","message":"fixture"}}');
  return true;
} });
const browser = await browserFor(engine);
const result = { engine, version: browser.version(), earlyMeter, format: encoding?.format || 'WAV',
  sampleRate: encoding ? 44100 : 8000, monitors: [], checks: [], passed: false };
const save = () => writeFile(output, JSON.stringify(result, null, 2) + '\n');
async function meter(page, who) {
  const info = await page.evaluate(async () => {
    const element = window.listeningQA().audio.audio;
    const context = new AudioContext();
    const analyser = context.createAnalyser();
    analyser.fftSize = 4096;
    analyser.smoothingTimeConstant = 0;
    const tap = context.createMediaElementSource(element);
    const silent = context.createGain();
    silent.gain.value = 0;
    tap.connect(analyser).connect(silent).connect(context.destination);
    await context.resume();
    const data = new Float32Array(analyser.fftSize);
    const bins = new Float32Array(analyser.frequencyBinCount);
    const events = [];
    for (const name of ['pause', 'playing', 'stalled', 'waiting', 'seeked', 'loadstart', 'error']) {
      element.addEventListener(name, () => events.push({ at: Date.now(), name, time: element.currentTime }));
    }
    window.sampleTone = () => {
      const { audio, store } = window.listeningQA();
      const a = audio.audio;
      analyser.getFloatTimeDomainData(data);
      analyser.getFloatFrequencyData(bins);
      let squares = 0, peak = 0;
      for (const n of data) squares += n ** 2;
      for (let n = 1; n < bins.length; n++) if (bins[n] > bins[peak]) peak = n;
      return { at: Date.now(), time: +a.currentTime.toFixed(3), paused: a.paused, connected: store.getState().connected,
        audioTime: +context.currentTime.toFixed(3), graph: context.state, rate: a.playbackRate,
        state: audio.getStatus().state, events: events.splice(0),
        sameElement: a === element, track: store.getPlaybackState().currentId,
        hz: +(peak * context.sampleRate / data.length).toFixed(1), rms: +Math.sqrt(squares / data.length).toFixed(6) };
    };
    return { method: tap.constructor.name, sampleRate: context.sampleRate, state: context.state };
  });
  result.monitors.push({ who, ...info });
}
async function sample(page, stage, frequency, count = 4) {
  const frames = await page.evaluate(async n => {
    const frames = [];
    for (let i = 0; i < n; i++) {
      await new Promise(resolve => setTimeout(resolve, 120));
      frames.push(window.sampleTone());
    }
    return frames;
  }, count);
  const pass = frames.every(frame => frame.sameElement && (frequency
    ? frame.rms > 0.0001 && !frame.paused && Math.abs(frame.hz - frequency) < 18
    : frame.rms < 0.00001 && frame.paused));
  result.checks.push({ stage, expectedHz: frequency, pass, frames });
  console.log(stage, frequency, pass, frames.map(f => f.hz));
}
try {
  const solo = await site.open(browser, '音频独听', 'glass');
  await queue(solo, 3);
  if (earlyMeter) await meter(solo, 'solo');
  await start(solo);
  await playing(solo);
  if (!earlyMeter) await meter(solo, 'solo');
  await solo.waitForTimeout(350);
  await sample(solo, 'before', 220);
  for (let i = 0; i < 3; i++) {
    outage = true;
    await solo.evaluate(() => window.listeningQA().store.refresh().then(() => true));
    await sample(solo, '503-' + i, 220, 6);
    outage = false;
    await solo.evaluate(() => window.listeningQA().store.refresh().then(() => true));
    await playing(solo);
    await solo.waitForTimeout(350);
    await sample(solo, 'recovered-' + i, 220);
  }
  await solo.locator('.ms-mini-play').click();
  await solo.waitForTimeout(450);
  await sample(solo, 'explicit-pause', 0);
  await solo.locator('.ms-mini-play').click();
  await playing(solo);
  // Local autoplay activation can start the element before the room accepts play.
  await solo.waitForFunction(() => window.listeningQA().store.getState().playing);
  await solo.evaluate(() => window.listeningQA().store.seek(36).then(() => true));
  await solo.waitForTimeout(500);
  await sample(solo, 'after-seek', 220);
  await playing(solo, 1);
  await solo.waitForTimeout(500);
  await sample(solo, 'natural-next', 262);
  await solo.context().close();
  await save();
  const host = await site.open(browser, '音频甲', 'classic');
  const guest = await site.open(browser, '音频乙', 'glass');
  await joinPair(host, guest);
  await queue(host, 3);
  const meterPair = () => Promise.all([meter(host, 'host'), meter(guest, 'guest')]);
  if (earlyMeter) await meterPair();
  await start(host);
  await Promise.all([host, guest].map(p => playing(p)));
  if (!earlyMeter) await meterPair();
  await host.waitForTimeout(450);
  const pair = (label, a, b) => Promise.all([sample(host, 'host-' + label, a), sample(guest, 'guest-' + label, b)]);
  await pair('first', 220, 220);
  await guest.evaluate(() => window.listeningQA().store.voteSkip().then(() => true));
  await guest.context().setOffline(true);
  await guest.waitForFunction(() => !window.listeningQA().store.getState().connected);
  await host.evaluate(() => window.listeningQA().store.voteSkip().then(() => true));
  await playing(host, 1);
  await host.waitForTimeout(400);
  await pair('offline', 262, 220);
  await guest.context().setOffline(false);
  await playing(guest, 1);
  await host.waitForTimeout(500);
  await pair('rejoined', 262, 262);
  await guest.evaluate(() => import('/theme.js').then(theme => theme.setAppearance('classic')));
  await pair('change-theme', 262, 262);
  assert.ok(result.checks.filter(c => c.stage.startsWith('503-')).every(c => c.frames.some(f => !f.connected)),
    'Did not inject solo control outage');
  result.passed = result.checks.every(c => c.pass);
} finally {
  await save();
  await browser.close();
  await site.app.close();
  if (!result.passed) process.exitCode = 1;
}
