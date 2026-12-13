// node scripts/verify-seek-clock.mjs <checkout> <empty-dir> [webkit|chromium] [wav44|aac] [glass|classic]
// TONGPIN_QA_SIGNAL=1 attaches the silent test meter. Default uses native playback.
// Real time. Delay only the guest's room reads. Seek with the host's progress
// slider shortly before the guest's most recent precise clock sample expires.
import assert from 'node:assert/strict';
import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { browserFor, fixture, joinPair, playing, queue, start, testAudio } from './qa/listening-fixture.mjs';
import { attachToneMeter, newSignal, observeSignal, signalPassed } from './qa/continuity-signal.mjs';

const [source, out, engine = 'webkit', format = 'wav44', theme = 'glass'] = process.argv.slice(2);
assert.ok(source && out && ['webkit', 'chromium'].includes(engine));
assert.ok(['glass', 'classic'].includes(theme) && ['aac', 'wav44'].includes(format));
const meter = process.env.TONGPIN_QA_SIGNAL === '1';
const duration = 220;
const roles = ['host', 'guest'];
const result = { engine, format, theme, meter, errors: [], delays: 0, commands: [], passed: false };
await mkdir(out);
const encoding = await testAudio(duration, format);
const site = await fixture({ source, duration, encoding, count: 3 });
const browser = await browserFor(engine);
const samples = [];

function capture() {
  const { store, audio } = window.listeningQA();
  const s = store.getPlaybackState(), a = audio.audio, clock = store._serverClock;
  return {
    version: s.playbackVersion, song: s.currentId, connected: s.connected, room: !!s.joinedRoomId, playing: s.playing,
    age: Math.round(clock.monotonicNow() - clock._trustedAt), trusted: s.clockTrusted, expired: s.clockSampleExpired,
    ready: a.readyState, paused: a.paused, seeking: a.seeking, rate: a.playbackRate, muted: a.muted || !a.volume,
    target: store.getExpectedPosition(), t: a.currentTime, events: window.qaChanges.splice(0),
    match: a.currentSrc === audio._url && audio._currentId === s.currentId && !!s.currentId,
    tone: window.qaTone && { state: window.qaTone.probe.state, error: window.qaTone.error, rows: window.qaTone.rows.splice(0) },
  };
}

try {
  const host = await site.open(browser, '校时甲', theme === 'glass' ? 'classic' : 'glass');
  const guest = await site.open(browser, '校时乙', theme);
  const pair = [host, guest];
  result.browser = browser.version();
  for (const page of pair) {
    page.on('pageerror', e => result.errors.push(e.name));
    await page.evaluate(() => {
      const { audio } = window.listeningQA();
      window.qaChanges = [];
      for (const type of ['playing', 'pause', 'waiting', 'seeking', 'seeked', 'ratechange', 'loadstart', 'error']) {
        document.addEventListener(type, e => {
          if (e.target.id === 'client-audio') window.qaChanges.push({ type, at: Date.now(), time: e.target.currentTime });
        }, true);
      }
    });
  }
  await joinPair(host, guest);
  await queue(host, 3);
  if (meter) result.signal = newSignal(await attachToneMeter(guest));
  await start(host);
  await Promise.all(pair.map(p => playing(p)));
  await host.locator('.ms-mini-song').click();
  const slider = host.locator('#lp-progress');
  await slider.waitFor();
  const [, first] = await Promise.all(pair.map(p => p.evaluate(capture)));
  const tones = new Map([[site.tracks[0].id, 220]]);
  for (const [i, page] of pair.entries()) {
    page.on('request', request => {
      if (request.method() !== 'POST' || new URL(request.url()).pathname !== '/api/room') return;
      const action = request.postDataJSON()?.action;
      if (['seek', 'pause', 'play', 'next', 'ended', 'select'].includes(action)) result.commands.push([roles[i], action]);
    });
  }
  const begin = performance.now();
  await guest.route(url => url.pathname === '/api/room', async route => {
    const at = performance.now() - begin;
    if (at >= 4000 && at < 49000 && route.request().method() === 'GET') {
      result.delays++;
      await wait(58);
    }
    await route.continue();
  });
  // Read the sample age to schedule the click. Leave both clocks untouched.
  const seek = guest.waitForFunction(() => {
    const c = window.listeningQA().store._serverClock;
    return c.trusted && c.monotonicNow() - c._trustedAt >= 42400;
  }, null, { polling: 20, timeout: 59000 }).then(async () => {
    const box = await slider.boundingBox();
    result.click = performance.now() - begin;
    await slider.click({ position: { x: box.width * .32, y: box.height / 2 } });
  }).catch(e => result.errors.push(e.name));
  let last = 0;
  do {
    const [a, b] = await Promise.all(pair.map(p => p.evaluate(capture)));
    const now = Math.round(performance.now() - begin);
    const row = { now, host: a, guest: b };
    await appendFile(join(out, 'samples.jsonl'), JSON.stringify(row) + '\n');
    if (meter) observeSignal(result.signal, b.tone, duration, tones);
    if (now - last > 2000) result.errors.push('Gap');
    samples.push(row);
    last = now;
    await wait(200);
  } while (last < 74000);
  await seek;
  const stale = samples.find(q => q.guest.expired);
  const renewed = samples.find(q => stale && q.now > stale.now && q.guest.trusted);
  const during = samples.find(q => q.guest.version === first.version + 1);
  const end = samples.at(-1);
  result.times = { clicked: result.click, observed: during?.now, expired: stale?.now, renewed: renewed?.now, elapsed: last };
  result.checks = {
    complete: !result.errors.length && last >= 74000,
    delayed: result.delays >= 2 && !!renewed && last - renewed.now >= 4000,
    lateSeek: !!during && !!stale && during.guest.trusted && stale.now - during.now > 1000 && stale.now - during.now < 3100,
    command: result.commands.length === 1 && result.commands[0].join('/') === 'host/seek',
    output: !meter || signalPassed(result.signal, last / 1000, [first.song]),
  };
  for (const role of roles) {
    const rows = samples.map(r => r[role]);
    const events = rows.flatMap(r => r.events).map(e => e.type);
    result[role] = { lag: Math.round(1000 * (end[role].target - end[role].t)), events };
    result.checks[role + 'Media'] = rows.every(s => s.room && s.connected && s.playing && s.match && s.song === first.song && !s.paused)
      && end[role].version === first.version + 1 && end[role].t > 95 && end[role].ready >= 3 && !end[role].muted
      && end[role].t - samples.findLast(q => q.now < last - 3500)[role].t > 3;
    result.checks[role + 'Stable'] = events.filter(v => v === 'seeking').length === 1
      && !events.some(v => ['pause', 'error', 'ratechange'].includes(v))
      && !events.includes('loadstart') && rows.every(s => s.rate === 1);
  }
  result.passed = Object.values(result.checks).every(Boolean);
} catch (error) {
  result.errors.push(error.name);
} finally {
  await browser.close();
  await site.app.close();
  await writeFile(join(out, 'report.json'), JSON.stringify(result, null, 2) + '\n');
}
console.log(engine, format, theme, result.passed, result.errors, Object.keys(result.checks || {}).filter(k => !result.checks[k]));
if (!result.passed) process.exitCode = 1;
