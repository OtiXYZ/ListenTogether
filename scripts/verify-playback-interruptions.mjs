/**
 * Full app regression. Exercise single missed heartbeats and an open but starved media stream.
 * node scripts/verify-playback-interruptions.mjs <checkout> <result.json> [repetitions] [chromium|webkit]
 */
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { browserFor, fixture, joinPair, queue, start, playing } from './qa/listening-fixture.mjs';

const [source, output, repeat = '3', engine = 'chromium'] = process.argv.slice(2);
const repetitions = Number(repeat);
assert.ok(source && output && Number.isSafeInteger(repetitions) && repetitions > 0);
const browser = await browserFor(engine);
const results = { engine, browser: browser.version(), reads: [], streams: [], errors: [] };
const save = () => writeFile(output, JSON.stringify(results, null, 2) + '\n');
async function observe(page) {
  page.on('pageerror', error => results.errors.push(error.name));
  await page.evaluate(() => {
    window.mediaLog = [];
    for (const type of ['pause', 'waiting', 'stalled', 'playing', 'error', 'seeking', 'loadstart']) {
      document.addEventListener(type, event => {
        if (event.target.id === 'client-audio') window.mediaLog.push({ type, time: event.target.currentTime, at: Date.now() });
      }, true);
    }
  });
}
async function sample(page, clear = false) {
  return page.evaluate(reset => {
    const { store, audio, audioStatus } = window.listeningQA();
    const a = audio.audio;
    const s = store.getPlaybackState();
    if (reset) window.mediaLog = [];
    return { now: Date.now(), track: s.currentId, version: s.playbackVersion, connected: s.connected, wanted: s.playing,
      paused: a.paused, status: audioStatus.state, position: a.currentTime, ready: a.readyState,
      ahead: a.buffered.length ? a.buffered.end(a.buffered.length - 1) - a.currentTime : 0, events: window.mediaLog };
  }, clear);
}

async function heartbeats() {
  let fault;
  const lab = await fixture({ source, duration: 80, requestHook(req, res) {
    if (req.method !== 'GET' || !req.url.startsWith('/api/room?') || !fault) return false;
    const type = fault;
    fault = null;
    res.writeHead(type === 'invalid' ? 200 : Number(type), { 'Content-Type': 'application/json' });
    res.end(type === 'invalid' ? 'invalid' : '{"error":{"code":"fixture-outage","message":"fixture"}}');
    return true;
  } });
  const page = await lab.open(browser, '单端断联', 'glass');
  try {
    await observe(page);
    await queue(page, 2);
    await start(page);
    await playing(page);
    for (let attempt = 0; attempt < repetitions; attempt++) {
      for (const type of ['503', 'invalid', '429']) {
        const before = await sample(page, true);
        fault = type;
        await page.evaluate(() => window.listeningQA().store.refresh().then(() => null));
        assert.equal(fault, null);
        const immediate = await sample(page);
        await wait(600);
        const during = await sample(page);
        await page.evaluate(() => window.listeningQA().store.refresh().then(() => null));
        await wait(450);
        const after = await sample(page);
        const item = { attempt, type, before, pausedImmediately: immediate.paused, errorStatus: immediate.status,
          advanceMs: Math.round((during.position - before.position) * 1000), after };
        results.reads.push(item);
        console.log('solo', type, item.pausedImmediately, item.advanceMs, 'ms');
        await save();
      }
    }
  } finally {
    await page.context().close();
    await lab.app.close();
  }
}

async function interruptedMedia(attempt) {
  const hanging = new Set();
  let heldPath;
  let heldAt;
  const lab = await fixture({ source, duration: 90, streamFault({ headers, request, body, start }) {
    // Stop sending bytes without closing the socket or dispatching a media error.
    const path = new URL(request.url).pathname;
    heldPath ??= path;
    if (path !== heldPath) return;
    heldAt ??= Date.now();
    const stop = Math.max(0, 448_044 - start);
    if (stop >= body.length) return;
    const stream = new ReadableStream({
      start(controller) {
        if (stop) controller.enqueue(body.subarray(0, stop));
        const release = () => {
          hanging.delete(release);
          try { controller.enqueue(body.subarray(stop)); controller.close(); } catch { /* Cancelled. */ }
        };
        hanging.add(release);
        request.signal.addEventListener('abort', release, { once: true });
      },
    });
    return new Response(stream, { status: request.headers.has('range') ? 206 : 200, headers });
  } });
  let host, guest;
  try {
    host = await lab.open(browser, '中断收听甲', 'classic');
    guest = await lab.open(browser, '中断收听乙', 'glass');
    await joinPair(host, guest);
    await Promise.all([observe(host), observe(guest)]);
    await queue(host, 2);
    await start(host);
    await Promise.all([playing(host), playing(guest)]).catch(async e => {
      console.log(await sample(host), await sample(guest));
      throw e;
    });
    const pages = [host, guest];
    await host.evaluate(() => window.listeningQA().store.seek(23).then(() => null));
    await Promise.all(pages.map(page => page.waitForFunction(() => window.listeningQA().audio.currentTime > 23.1)));
    const before = await Promise.all(pages.map(page => sample(page, true)));
    const victim = before[0].ahead < before[1].ahead ? 0 : 1;
    const page = pages[victim];
    const peer = pages[1 - victim];
    const trace = [];
    const deadline = Date.now() + 24500;
    let stalledAt, recoveredAt, prior;
    do {
      const data = await sample(page);
      if (prior && (data.ready < 3 || data.position - prior.position < .02) && data.position > 1) stalledAt ??= data.now;
      if (stalledAt && data.ready >= 3 && !data.paused && data.position > 28.3 && prior?.position > 28 && data.position > prior.position) {
        recoveredAt = data.now;
      }
      trace.push([data.now - heldAt, data.position, data.status, data.ready, data.paused]);
      prior = data;
      if (recoveredAt) break;
      await wait(200);
    } while (Date.now() < deadline);
    const after = await sample(page);
    const healthy = await sample(peer);
    const result = { attempt, victim, before, stalledAt, recoveredAt, stalledMs: recoveredAt ? recoveredAt - stalledAt : null,
      resolveAttempts: lab.attempts[0], after, healthy, trace };
    results.streams.push(result);
    console.log('open stream', attempt, victim, result.stalledMs, after.status, after.position, healthy.position);
    await save();
  } finally {
    for (const release of hanging) release();
    await Promise.all([host, guest].filter(Boolean).map(page => page.context().close()));
    await lab.app.close();
  }
}

try {
  await heartbeats();
  for (let i = 0; i < repetitions; i++) await interruptedMedia(i);
  results.passed = !results.errors.length
    && results.reads.every(r => !r.pausedImmediately && r.advanceMs > 200 && r.after.connected &&
      !r.after.events.some(e => e.type === 'pause') && r.before.version === r.after.version)
    && results.streams.every(r => r.stalledMs > 0 && r.stalledMs < 15000 && r.after.status === 'playing'
      && r.healthy.position > 8 && !r.healthy.events.some(e => e.type === 'pause')
      && r.after.track === r.healthy.track && r.after.version === r.before[0].version);
  await save();
  if (!results.passed) process.exitCode = 1;
} finally { await browser.close(); }
