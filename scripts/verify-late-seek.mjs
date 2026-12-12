// node scripts/verify-late-seek.mjs <checkout> <results> [chromium|webkit] [rounds] [case-regexp]
// Two real media elements. Keep the original connection open, holding only
// one listener's WAV bytes beyond 28 seconds. Accounts and streams live on loopback.
// TONGPIN_QA_SEEK_PCM=1 adds an independent, position-coded 44.1 kHz signal test.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { browserFor, fixture, joinPair, playing, queue, start } from './qa/listening-fixture.mjs';
import { attachMeter, measureOutput, positionEncoding } from './qa/seek-signal.mjs';

const measure = process.env.TONGPIN_QA_SEEK_PCM === '1';
const encoding = measure ? positionEncoding() : undefined;
const bytesPerSecond = measure ? 88200 : 16000;
const duration = measure ? 54 : 90;
const position = measure ? 32 : 53;
const [source, output, engine = 'chromium', count = '1', pattern = '.'] = process.argv.slice(2);
assert.ok(source && output && ['chromium', 'webkit'].includes(engine) && Number.isInteger(+count) && +count > 0);
const dir = resolve(output, engine);
await mkdir(dir, { recursive: true });
const browser = await browserFor(engine);
const runs = [];
const save = () => writeFile(join(dir, 'checks.json'), JSON.stringify(runs, null, 2) + '\n');

function observe() {
  const { store, audio } = window.listeningQA();
  const media = audio.audio;
  const events = [], samples = [];
  const point = kind => ({
    kind, at: Date.now(), ...window.lateSeekPCM?.(), position: media.currentTime, target: store.getExpectedPosition(),
    version: store.getPlaybackState().playbackVersion, ready: media.readyState, paused: media.paused,
    seeking: media.seeking, status: audio.getStatus().state, rate: media.playbackRate,
    buffered: Array.from({ length: media.buffered.length }, (_, i) => [media.buffered.start(i), media.buffered.end(i)]),
  });
  const stop = new AbortController();
  for (const kind of ['seeking', 'waiting', 'seeked', 'playing', 'canplay', 'error', 'loadstart', 'pause', 'ratechange']) {
    media.addEventListener(kind, () => events.push(point(kind)), { signal: stop.signal });
  }
  const poll = setInterval(() => samples.push(point('sample')), window.lateSeekPCM ? 20 : 50);
  window.lateSeek = { events, finish() {
    stop.abort();
    clearInterval(poll);
    return { events, samples, end: point('end') };
  } };
  return point('before');
}

function controls() {
  const { audio, store } = window.listeningQA();
  const s = store.getState();
  return { at: Date.now(), version: s.playbackVersion, shared: s.playing, local: !!s.localRoomPaused,
    track: s.currentId?.endsWith('0000'), queued: s.queue.length,
    paused: audio.audio.paused, position: audio.currentTime, status: audio.getStatus().state,
    mini: document.querySelector('.ms-mini-play')?.getAttribute('aria-label'),
    full: document.querySelector('.lp-play')?.getAttribute('aria-label'),
    label: document.querySelector('.ms-mini-subtitle')?.textContent };
}

async function run(attempt, theme, surface, at, mode) {
  const name = [attempt, theme, surface, at, mode].join('-');
  if (!new RegExp(pattern).test(name)) return;
  const delay = mode === 'quick' ? 250 : 2560;
  const victim = at === 'host' ? 0 : 1;
  const r = { name, attempt, theme, surface, victim, mode, delay, writes: [], errors: [], gated: 0, ok: false };
  runs.push(r);
  const pages = [], held = new Set();
  let released = false;
  const release = () => {
    released = true;
    for (const send of held) send();
  };
  const site = await fixture({ source, duration, encoding, count: 3, streamFault({ headers, request, body, start }) {
    if (released || request.headers.get('x-qa-source') !== 'delayed') return;
    // WebKit probes the final block to open a WAV. Preserve that metadata
    // exchange so the test really starts with a playable 28-second prefix.
    if (start >= (duration - 4) * bytesPerSecond) return;
    const limit = Math.max(0, 44 + 28 * bytesPerSecond - start);
    if (limit >= body.length) return;
    ++r.gated;
    const stream = new ReadableStream({
      start(controller) {
        if (limit) controller.enqueue(body.subarray(0, limit));
        const send = () => {
          held.delete(send);
          try { controller.enqueue(body.subarray(limit)); controller.close(); } catch { /* Request cancelled. */ }
        };
        held.add(send);
        request.signal.addEventListener('abort', send, { once: true });
      },
    });
    return new Response(stream, { status: request.headers.has('range') ? 206 : 200, headers });
  } });
  try {
    for (const listener of [0, 1]) {
      const page = await site.open(browser, listener ? '缓冲乙' : '缓冲甲',
        listener === victim ? theme : theme === 'glass' ? 'classic' : 'glass',
        { hasTouch: true, extraHTTPHeaders: { 'x-qa-source': listener === victim ? 'delayed' : 'control' } });
      pages.push(page);
      page.on('pageerror', error => r.errors.push(error.name));
    }
    const host = pages[0], guest = pages[1];
    const page = pages[victim];
    const button = page.locator(surface === 'full' ? '.lp-play' : '.ms-mini-play');
    const snapshot = () => Promise.all(pages.map(p => p.evaluate(controls)));
    await joinPair(host, guest);
    await queue(host, 2);
    await start(host);
    await Promise.all(pages.map(p => playing(p)));
    await wait(1200);
    if (surface === 'full') {
      await page.locator('.ms-mini-song').tap();
      await button.waitFor();
      await wait(450);
    }
    if (measure) await Promise.all(pages.map(p => p.evaluate(attachMeter)));
    r.before = await Promise.all(pages.map(p => p.evaluate(observe)));
    assert.ok(r.gated && r.before[victim].buffered[0]?.[1] < (measure ? 30 : 34)
      && r.before[1 - victim].buffered[0]?.[1] > (measure ? 35 : 65));
    for (const [i, p] of pages.entries()) p.on('request', req => {
      if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/room') {
        r.writes.push([i, req.postDataJSON()?.action, Date.now()]);
      }
    });
    r.requested = Date.now();
    await host.evaluate(target => window.listeningQA().store.seek(target).then(() => true), position);
    await page.waitForFunction(target => window.lateSeek.events.some(e => e.kind === 'seeking' && e.position >= target - 1),
      position, { timeout: 4000 });
    const began = Date.now();
    await wait(Math.min(1100, delay * .48));
    r.during = await page.evaluate(controls);
    if (attempt === 1 && mode === 'pause') await page.screenshot({ path: join(dir, name + '.png') });
    if (mode === 'pause') {
      r.tap = Date.now();
      await button.tap({ timeout: 1700 });
      await wait(350);
      r.afterTap = await snapshot();
    }
    await wait(Math.max(1, began + delay - Date.now()));
    r.release = Date.now();
    release();
    if (mode === 'pause') {
      await wait(680);
      r.restored = await snapshot();
      if (r.restored[victim].local) {
        r.follow = Date.now();
        await button.tap({ timeout: 1700 });
      }
    }
    await wait(5100);
    r.end = await snapshot();
    r.traces = await Promise.all(pages.map(p => p.evaluate(() => window.lateSeek.finish())));
    const { events, samples } = r.traces[victim];
    const media = kind => events.filter(e => e.kind === kind);
    const windowSamples = samples.filter(x => x.at > began + 30 && x.at < (r.tap ?? r.release) - 10);
    const errors = r.traces.flatMap(t => t.events.filter(e => ['error', 'loadstart'].includes(e.kind)));
    const peer = r.traces[1 - victim];
    const stale = samples.filter((s, i) => i && !s.paused && s.ready >= 3 && !s.seeking && s.target - s.position >= 2
      && s.position - samples[i - 1].position > .005 && s.position - samples[i - 1].position < .25);
    const rebound = samples.find((s, i) => i && s.at > (r.follow || r.release) && !s.paused && !s.seeking
      && s.ready >= 3 && s.position > samples[i - 1].position + .005 && s.position < samples[i - 1].position + .25);
    const localOnly = pair => pair[victim].local && pair[victim].paused && !pair[1 - victim].paused
      && pair.every(p => p.shared && p.version === r.during.version);
    r.stats = {
      seeks: media('seeking').length, pauses: media('pause').length, restarts: media('loadstart').length,
      readyDelay: media('seeked')[0]?.at - media('seeking')[0]?.at,
      staleSamples: stale.length, waitingSamples: windowSamples.length,
      claimsPlaying: windowSamples.filter(e => e.status === 'playing').length,
      recoveryMs: rebound ? rebound.at - (r.follow || r.release) : null,
      offsetMs: Math.round((r.end[victim].position - r.end[1 - victim].position) * 1000),
    };
    r.checks = {
      held: r.gated > 0 && r.release - began >= delay - 40 && windowSamples.length > 0,
      status: r.during.status === 'loading' && r.during[surface] === '仅暂停本机' && !r.stats.claimsPlaying,
      intent: r.writes.length === 1 && r.writes[0][0] === 0 && r.writes[0][1] === 'seek',
      local: mode !== 'pause' || (localOnly(r.afterTap) && localOnly(r.restored) && !!r.follow),
      peer: !peer.events.some(e => e.kind === 'pause') && peer.end.position > position + 2,
      recovered: !!rebound && r.end.every(p => p.status === 'playing' && p.track && p.queued === 1
        && p.shared && !p.local && !p.paused && p.position > position + 2 && p.version === r.during.version),
      stale: !stale.length,
      bounded: r.stats.seeks <= (mode === 'quick' ? 1 : 2) && (mode === 'pause' || !r.stats.pauses),
      errors: !errors.length && !r.errors.length,
    };
    if (measure) measureOutput(r, began, samples, stale, peer);
    r.ok = Object.values(r.checks).every(Boolean);
    console.log(name, r.ok, Object.keys(r.checks).filter(k => !r.checks[k]), r.stats.recoveryMs, r.pcm?.firstOutputMs ?? '');
  } catch (error) {
    r.incomplete = error.name;
    console.error(name, error.name, error.stack?.match(/verify-late-seek\.mjs:\d+/)?.[0]);
  } finally {
    release();
    await Promise.all(pages.map(p => p.context().close()));
    await site.app.close();
    await save();
  }
}
try {
  for (let i = 1; i <= +count; i++) {
    await run(i, 'glass', 'mini', 'host', 'quick');
    for (const [theme, surface, role] of [
      ['glass', 'mini', 'host'], ['classic', 'full', 'guest'],
      ['classic', 'mini', 'guest'], ['glass', 'full', 'host'],
    ]) {
      await run(i, theme, surface, role, 'pause');
      await run(i, theme, surface, role, 'resume');
    }
  }
  assert.ok(runs.length && runs.every(r => r.ok));
} finally {
  await browser.close();
}
