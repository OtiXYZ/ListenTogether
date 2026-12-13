/**
 * Wall-clock playback using the full Web app, loopback HTTP/SSE and decoded test audio.
 * node scripts/verify-listening-continuity.mjs <checkout> <output-dir> [seconds] [track-seconds] [chromium|webkit|mixed]
 * Mixed uses a Chromium host and solo listener with a WebKit guest.
 * TONGPIN_QA_AUDIO=aac encodes four distinct 44.1 kHz tones locally on macOS.
 * TONGPIN_QA_SIGNAL=1 measures decoded test tones in silent 100 ms windows.
 * TONGPIN_QA_EXPIRE_CLOCK=1 delays only guest room reads. Use 74 220 webkit.
 * Playwright must be installed or TONGPIN_PLAYWRIGHT must point to playwright/index.mjs.
 */
import assert from 'node:assert/strict';
import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { browserFor, fixture, joinPair, playing, queue, start, testAudio } from './qa/listening-fixture.mjs';
import { attachToneMeter, newSignal, observeSignal, signalPassed } from './qa/continuity-signal.mjs';

const [source, destination, seconds = '3660', duration = '220', engine = 'chromium'] = process.argv.slice(2);
assert.ok(['chromium', 'webkit', 'mixed'].includes(engine));
assert.ok(source && destination && Number(seconds) > 0 && Number(duration) >= 5);
assert.ok(Number(seconds) < 20 * Number(duration), 'The fixture needs tracks left in the queue');
const out = resolve(destination);
await mkdir(out, { recursive: true });
const save = (name, data) => writeFile(resolve(out, name), JSON.stringify(data, null, 2) + '\n');
const p95 = values => values.length ? Math.round(values.toSorted((a,b) => a-b)[Math.ceil(.95 * values.length)-1]) : null;
const encoding = await testAudio(Number(duration), process.env.TONGPIN_QA_AUDIO);
const browser = await browserFor(engine === 'mixed' ? 'chromium' : engine);
const guestBrowser = engine === 'mixed' ? await browserFor('webkit') : browser;
const lab = await fixture({ source, duration: Number(duration), encoding });
const meter = process.env.TONGPIN_QA_SIGNAL === '1';
const expiry = process.env.TONGPIN_QA_EXPIRE_CLOCK === '1'
  ? { reads: 0, delayMs: 58, staleAt: null, trustedAgainAt: null, corrections: [] } : null;
const tones = new Map(lab.tracks.map(({ id }, i) => [id, [220, 262, 330, 392][i % 4]]));
const roles = ['host', 'guest', 'solo'];
const materials = process.env.TONGPIN_REVERSE_THEMES ? ['glass', 'classic', 'classic'] : ['classic', 'glass', 'glass'];
const report = { requestedSeconds: Number(seconds), trackSeconds: Number(duration), engine, browser: browser.version(),
  expiry,
  guestBrowser: guestBrowser.version(), format: encoding?.format || 'WAV', sampleRate: encoding ? 44100 : 8000,
  startedAt: null, elapsedSeconds: 0, sessions: {}, exceptions: [], sampleGaps: [] };
const pages = [];
const drift = [];
const clocks = new Map();
const samplesPath = resolve(out, 'samples.jsonl');
const snapshot = () => {
  const { audio, store, audioStatus } = window.listeningQA();
  const live = store.getPlaybackState();
  const a = audio.audio;
  const mini = document.querySelector('.ms-mini');
  return { at: performance.timeOrigin + performance.now(), track: live.currentId,
    version: live.playbackVersion, room: !!live.joinedRoomId, connected: live.connected, wanted: live.playing,
    clockTrusted: live.clockTrusted, clockSampleExpired: live.clockSampleExpired,
    aligning: !!(live.startInMs || live.transition), status: audioStatus.state,
    time: a.currentTime, target: store.getExpectedPosition(), rate: a.playbackRate,
    ready: a.readyState, paused: a.paused, seeking: a.seeking, ended: a.ended,
    silent: a.muted || a.volume === 0, decodedBytes: a.webkitAudioDecodedByteCount ?? null,
    mediaMatches: !!a.currentSrc && a.currentSrc === audio._url && audio._currentId === live.currentId,
    signal: window.qaTone && { state: window.qaTone.probe.state, error: window.qaTone.error, rows: window.qaTone.rows.splice(0) },
    titleMatches: !!live.current && mini?.textContent.includes(live.current.title),
    glass: document.documentElement.hasAttribute('data-tongpin-glass'), events: window.qaEvents.splice(0) };
};

function observe(role, sample, now) {
  const session = report.sessions[role];
  const clock = clocks.get(role);
  const expected = lab.tracks[session.tracks.length];
  if (meter) observeSignal(session.signal, sample.signal, Number(duration), tones);
  session.samples++;
  if (sample.glass !== (session.theme === 'glass')) session.wrongTheme++;
  if (sample.room !== (role !== 'solo')) session.wrongSpace++;
  if (!sample.connected) session.offline++;
  for (const event of sample.events) {
    session.events[event.type] = (session.events[event.type] || 0) + 1;
    if (event.type === 'ended' || (event.type === 'media-pause' && event.action === 'track-change' && event.time > .2)) {
      clock.boundary ??= { end: event.at, via: event.type, lastPosition: event.time };
    }
    if (clock.boundary && event.type === 'loadstart') clock.boundary.load ??= event.at;
    if (clock.boundary && event.type === 'canplay') clock.boundary.ready ??= event.at;
    if (clock.boundary && event.type === 'playing') {
      session.transitions.push({ ...clock.boundary, play: event.at, ms: event.at - clock.boundary.end });
      clock.boundary = null;
    }
    if (event.type === 'pause' && !event.ended && event.time > .2 && event.time < Number(duration) - .35) {
      session.midTrackPauses.push(event);
    }
  }
  const active = !sample.paused && !sample.silent && sample.ready >= 3 && sample.time > .05 && sample.mediaMatches;
  // A sync tick can land after the track ends but before the DOM event is
  // dispatched. A spontaneous restart does not change the track ID.
  if (clock.last && sample.track === clock.last.track && sample.version === clock.last.version
      && clock.last.time > Number(duration) - 2 && sample.time < 2 && !sample.aligning) {
    session.replays.push({ now, version: sample.version, track: sample.track, from: clock.last.time, to: sample.time });
  }
  if (active && sample.track !== session.tracks.at(-1)) {
    if (expected?.id !== sample.track) session.outOfOrder.push({ now, expected: expected?.id, actual: sample.track });
    if (clock.last) session.gapsMs.push(Math.round(1000 * (now - clock.last.now -
      Math.max(0, Number(duration) - clock.last.time) - sample.time)));
    session.tracks.push(sample.track);
    console.log(role, session.tracks.length, 'at', now.toFixed(1), 's');
  }
  if (active && sample.time > 1 && !sample.titleMatches) session.wrongTitle++;
  const progressed = active && (!clock.last || sample.track !== clock.last.track || sample.time > clock.last.time + .02);
  if (progressed) {
    if (clock.stall) clock.stall.recovered = now;
    clock.last = { track: sample.track, version: sample.version, time: sample.time, now };
    clock.stall = null;
    session.lastDecodedAt = now;
  } else if (clock.last && now - clock.last.now > 2 && !clock.stall) {
    clock.stall = { after: clock.last.now, track: sample.track, status: sample.status, time: sample.time };
    session.interruptions.push(clock.stall);
  }
  return progressed && !sample.seeking;
}

try {
  for (const [i, role] of roles.entries()) {
    const page = await lab.open(role === 'guest' ? guestBrowser : browser, ['隔离房主','隔离听众','隔离独听'][i], materials[i],
      i ? {} : { viewport: { width: 1320, height: 810 } });
    page.on('pageerror', e => report.exceptions.push({ role, name: e.name }));
    pages.push(page);
    report.sessions[role] = { theme: materials[i], samples: 0, tracks: [], gapsMs: [], transitions: [], events: {}, interruptions: [],
      outOfOrder: [], midTrackPauses: [], replays: [], wrongSpace: 0, offline: 0, wrongTheme: 0, wrongTitle: 0 };
    clocks.set(role, {});
    await page.evaluate(() => {
      window.qaEvents = [];
      const { audio, webMedia } = window.listeningQA();
      // Log incoming system commands separately from later DOM events.
      // Forward each action unchanged, including pause during a long run.
      for (const [name, handler] of Object.entries(webMedia?.handlers || {})) {
        if (typeof handler !== 'function') continue;
        webMedia.handlers[name] = function (...args) {
          window.qaEvents.push({ type: 'system-' + name, at: Date.now(), time: audio.currentTime,
            action: name === 'onPause' ? (args[0] === 'stop' ? 'stop' : 'pause') : undefined });
          return handler.apply(this, args);
        };
      }
      const record = audio._reportDiagnostic.bind(audio);
      audio._reportDiagnostic = (type, details) => {
        if (type === 'media-pause' && details?.action || type === 'drift-correction') {
          window.qaEvents.push({ type, at: Date.now(), time: audio.currentTime, action: details.action,
            reason: details.code, drift: details.drift });
        }
        return record(type, details);
      };
      for (const type of ['pause', 'waiting', 'playing', 'canplay', 'stalled', 'seeking', 'ended', 'loadstart', 'error']) {
        document.addEventListener(type, e => {
          if (e.target.id !== 'client-audio') return;
          window.qaEvents.push({ type, at: Date.now(), time: e.target.currentTime, ended: e.target.ended });
        }, true);
      }
    });
  }
  const [host, guest, solo] = pages;
  await joinPair(host, guest);
  for (const page of [host, solo]) assert.equal(await queue(page), 19);
  if (meter) {
    for (const [i, page] of pages.entries()) {
      report.sessions[roles[i]].signal = newSignal(await attachToneMeter(page));
    }
  }
  await Promise.all([host, solo].map(start));
  await Promise.all(pages.map(page => playing(page)));
  if (meter) await Promise.all(pages.map(p => p.evaluate(() => { window.qaTone.rows.length = 0; })));
  const begin = performance.now();
  if (expiry) {
    // Keep SSE, all media requests and the other two players untouched.
    await guest.route(url => url.pathname === '/api/room', async route => {
      const t = (performance.now() - begin) / 1000;
      if (t >= 4 && t < 49 && route.request().method() === 'GET') {
        expiry.reads++;
        await wait(expiry.delayMs);
      }
      return route.continue();
    });
  }
  report.startedAt = new Date().toISOString();
  await writeFile(samplesPath, '');
  let nextSave = 0;
  do {
    const samples = await Promise.all(pages.map(page => page.evaluate(snapshot)));
    const now = (performance.now() - begin) / 1000;
    // If the OS or a renderer stops scheduling us, don't silently count the
    // unsampled interval as continuous playback or an observed audio outage.
    if (now - report.elapsedSeconds > 2) report.sampleGaps.push({ from: report.elapsedSeconds, to: now });
    const active = samples.map((sample, i) => observe(roles[i], sample, now));
    const [a,b] = samples;
    if (expiry) {
      if (now > 4 && b.clockTrusted === false) expiry.staleAt ??= now;
      if (expiry.staleAt && b.clockTrusted) expiry.trustedAgainAt ??= now;
      expiry.corrections.push(...b.events.filter(event => event.type === 'drift-correction'));
    }
    if (active[0] && active[1] && a.track === b.track && a.version === b.version &&
        a.time > .5 && b.time > .5 && a.connected && b.connected) {
      drift.push(Math.abs((a.time - b.time) * 1000 + b.at - a.at));
    }
    await appendFile(samplesPath, JSON.stringify({ now, samples }) + '\n');
    report.elapsedSeconds = now;
    if (now >= nextSave) {
      await save('progress.json', report);
      nextSave = now + 10;
    }
    if (now < Number(seconds)) await wait(450);
  } while (report.elapsedSeconds < Number(seconds));
  report.pair = { sampleCount: drift.length, p95Ms: p95(drift), maxMs: Math.round(Math.max(0, ...drift)) };
  report.passed = !report.exceptions.length && !report.sampleGaps.length && drift.length > Number(seconds) && Object.values(report.sessions).every(session =>
    (!meter || signalPassed(session.signal, report.elapsedSeconds, session.tracks)) &&
    !session.midTrackPauses.length && !session.interruptions.length && !session.replays.length && !session.wrongSpace && !session.offline &&
    session.gapsMs.every(ms => ms <= 2000) && session.transitions.every(t => t.ms <= 2000) &&
    !session.outOfOrder.length && !session.wrongTitle && !session.wrongTheme && session.lastDecodedAt > Number(seconds) - 2 &&
    session.tracks.length > Math.floor(Number(seconds) / (Number(duration) + 2)));
  if (expiry) {
    expiry.passed = expiry.reads >= 2 && expiry.staleAt !== null && expiry.trustedAgainAt !== null &&
      report.elapsedSeconds - expiry.trustedAgainAt > 4 && !expiry.corrections.length;
    report.passed &&= expiry.passed;
  }
  await save('report.json', report);
  if (!report.passed) process.exitCode = 1;
} finally {
  if (guestBrowser !== browser) await guestBrowser.close();
  await browser.close();
  await lab.app.close();
}
