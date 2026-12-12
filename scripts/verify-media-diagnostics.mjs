// Isolated loopback, two users, real media elements and in-memory diagnostics.
// node scripts/verify-media-diagnostics.mjs <checkout> <output> [chromium|webkit] [fast|control|scheduled] [wav|wav44|aac]
// "fast" advances the due time of this diagnostic queue only. "scheduled"
// waits for its first normal 15-minute deadline. "control" submits after the
// first five seconds. Only the QA diagnostic deadline is moved for a retry.
// TONGPIN_QA_SIGNAL=1 adds the separate, silent test-tone probe for short runs.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { browserFor, fixture, joinPair, playing, queue, start, testAudio } from './qa/listening-fixture.mjs';

import { attachToneMeter } from './qa/continuity-signal.mjs';

const [source, dir, engine = 'chromium', mode = 'fast', format = 'wav'] = process.argv.slice(2);
assert.ok(['fast', 'scheduled', 'control'].includes(mode));
const output = resolve(dir, engine);
await mkdir(output, { recursive: true });
const meter = process.env.TONGPIN_QA_SIGNAL === '1';
assert.ok(!meter || mode !== 'scheduled');
const summary = { engine, mode, format, meter, errors: [], runs: [], ok: false };
const save = () => writeFile(join(output, 'diagnostics.json'), JSON.stringify(summary, null, 2));
const browser = await browserFor(engine);
async function probe(theme) {
  const result = { theme, replies: [], writes: [], ok: false };
  summary.runs.push(result);
  const scheduled = mode === 'scheduled';
  const batches = [];
  const duration = scheduled ? 160 : 55;
  const encoding = await testAudio(duration, format);
  const site = await fixture({ source, duration, encoding, count: 10, onDiagnostics: events => batches.push(events) });
  const pair = [];
  let firstBody;
  try {
    const host = await site.open(browser, '日志房主' + theme, theme);
    pair.push(host);
    const guest = await site.open(browser, '日志听众' + theme, theme === 'glass' ? 'classic' : 'glass');
    pair.push(guest);
    for (const page of pair) page.on('pageerror', err => summary.errors.push(err.name));
    // Keep the other page's batches out of the test endpoint. No external services.
    await host.route('**/api/diagnostics', route => route.fulfill({ status: 204 }));
    await joinPair(host, guest);
    await queue(host, scheduled ? 9 : 3);
    if (meter) result.rates = await Promise.all(pair.map(p => attachToneMeter(p)));
    // Observe both endpoints from before play until after the final assertion.
    // The diagnostic batch can already have closed when another OS pause arrives.
    result.transport = [];
    await Promise.all(pair.map(async (p, side) => {
      p.on('request', req => {
        if (req.method() !== 'POST' || new URL(req.url()).pathname !== '/api/room') return;
        const action = req.postDataJSON().action;
        if (['play', 'pause', 'seek', 'next'].includes(action)) {
          result.transport.push({ at: Date.now(), side, type: 'request', action });
        }
      });
      await p.evaluate(() => {
        const { store, audio } = window.listeningQA();
        const diagnostic = store.reportDiagnostic.bind(store);
        const log = window.transportTrace = [];
        const capture = (type, action) => {
          const a = audio.audio;
          const s = store.getPlaybackState();
          log.push({ at: Date.now(), type, action,
            injected: Boolean(window.qaTransport), version: s.playbackVersion,
            t: Math.round(a.currentTime * 1000), ready: a.readyState, paused: a.paused,
            playing: s.playing, visibility: document.visibilityState });
        };
        store.reportDiagnostic = (type, data) => {
          if (['user-action', 'media-pause', 'media-playing', 'room-state'].includes(type)) capture(type, data?.action);
          return diagnostic(type, data);
        };
        for (const name of ['pause', 'playing', 'seeking', 'waiting', 'stalled', 'error', 'ended']) {
          audio.audio.addEventListener(name, () => capture(name));
        }
        document.addEventListener('visibilitychange', () => capture('visibility'));
      });
    }));
    await start(host);
    await Promise.all(pair.map(page => playing(page)));
    // Use the app's own handlers, not a computer-wide media key.
    await guest.evaluate(() => {
      const { webMedia } = window.listeningQA();
      const handlers = window.testMediaKeys = {};
      const session = {
        setActionHandler(name, fn) {
          handlers[name] = () => {
            window.qaTransport = true;
            try { return fn(); } finally { window.qaTransport = false; }
          };
        },
      };
      new webMedia.constructor({ handlers: webMedia.handlers, Metadata: class {}, session });
    });
    await guest.route('**/api/diagnostics', async route => {
      const body = route.request().postDataBuffer();
      const first = firstBody === undefined;
      if (first) firstBody = body;
      const response = await route.fetch();
      const data = await response.json();
      result.replies.push({
        status: response.status(), duplicate: data.duplicate === true, accepted: data.accepted,
        sameBytes: firstBody.equals(body), sentBytes: body.length, clientStatus: first ? 503 : response.status(),
      });
      // The server wrote the first batch, but the listener didn't receive
      // the acknowledgement. Its retry must not write a duplicate batch.
      if (first) await route.fulfill({ status: 503, contentType: 'application/json', body: '{}' });
      else await route.fulfill({ response });
    });
    guest.on('request', req => {
      if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/room') {
        const action = req.postDataJSON().action;
        if (['play', 'pause', 'next', 'seek'].includes(action)) result.writes.push(action);
      }
    });
    const snapshot = page => page.evaluate(() => {
      const { store, audio } = window.listeningQA();
      const state = store.getState();
      return { playing: state.playing, version: store.getPlaybackState().playbackVersion,
        connected: state.connected, room: state.playbackScope === 'room', position: audio.audio.currentTime,
        paused: audio.audio.paused, item: Number(state.currentId.slice(-4)) };
    });
    const flush = () => guest.evaluate(() => {
      const d = window.listeningQA().store._diagnostics;
      d._due = 0;
      return d.flush();
    });
    await wait(600);
    result.before = await snapshot(guest);
    await guest.evaluate(() => window.testMediaKeys.pause());
    await Promise.all(pair.map(p => p.waitForFunction(() => {
      const { store, audio } = window.listeningQA();
      return !store.getState().playing && audio.audio.paused;
    })));
    await guest.evaluate(() => window.testMediaKeys.stop());
    await wait(350);
    result.paused = await snapshot(guest);
    await Promise.all(pair.map(p => p.evaluate(() => {
      const { store, audio } = window.listeningQA();
      const a = audio.audio;
      const rows = [], events = [];
      if (window.qaTone) {
        window.qaTone.rows.length = 0;
        window.qaTone.started = window.qaTone.probe.currentTime;
      }
      const start = performance.now();
      const snapshot = () => ({
        ms: Math.round(performance.now() - start), t: Math.round(a.currentTime * 1000),
        paused: a.paused, seeking: a.seeking, ready: a.readyState, rate: a.playbackRate,
        version: store.getPlaybackState().playbackVersion, state: audio.getStatus().state,
      });
      const aborter = new AbortController();
      for (const name of ['pause', 'play', 'playing', 'waiting', 'seeking', 'seeked', 'stalled', 'ratechange', 'loadstart']) {
        a.addEventListener(name, () => events.push({ type: name, ...snapshot() }), { signal: aborter.signal });
      }
      const id = setInterval(() => rows.push(snapshot()), 50);
      rows.push(snapshot());
      window.readResume = () => {
        clearInterval(id);
        aborter.abort();
        const qa = window.qaTone;
        const signal = qa && {
          error: qa.error, state: qa.probe.state,
          rows: qa.rows.map(r => ({ ms: Math.round(1000 * (r.end / qa.probe.sampleRate - qa.started)),
            t: r.time, hz: r.hz, rms: r.rms, ready: r.ready, paused: r.paused, delay: r.delay })),
        };
        return { events, rows, signal };
      };
    })));
    const t0 = Date.now();
    await guest.evaluate(() => window.testMediaKeys.play());
    await Promise.all(pair.map(page => playing(page)));
    result.resumed = await snapshot(guest);
    await save();
    async function readResume() {
      await wait(Math.max(1, t0 + 5000 - Date.now()));
      result.clocks = await Promise.all(pair.map(p => p.evaluate(() => window.readResume())));
      for (const trace of result.clocks) {
        const a = trace.rows;
        const active = a.filter(r => !r.paused);
        trace.firstProgress = a.find((r, i) => i && !r.paused && !r.seeking && !a[i - 1].paused
          && r.t > a[i - 1].t + 12 && a[i + 1]?.t > r.t + 12)?.ms;
        trace.initialHold = trace.firstProgress == null ? null : trace.firstProgress - (active[0]?.ms ?? 0);
        trace.maximumGap = Math.max(...a.slice(1).map((r, i) => r.ms - a[i].ms));
        const early = active.filter(r => r.ms <= active[0].ms + 900);
        trace.earlyProgress = (early.at(-1)?.t || 0) - (early[0]?.t || 0);
        trace.inMotion = a.at(-1)?.t > a.at(-8)?.t + 180;
      }
      await save();
      assert.ok(result.clocks.every(t => t.firstProgress < 2000 && t.inMotion && t.maximumGap <= 500));
    }
    if (mode !== 'fast') await readResume();
    const waitMs = await guest.evaluate(() => {
      const d = window.listeningQA().store._diagnostics;
      return d._due - d._monotonic();
    });
    const began = Date.now();
    if (scheduled) {
      while (!result.replies.length && Date.now() - began < waitMs + 20_000) {
        await wait(1000);
        if (Math.round((Date.now() - began) / 1000) % 60 === 0) {
          result.progress = await Promise.all(pair.map(snapshot));
          await save();
        }
      }
      await guest.evaluate(async () => { await window.listeningQA().store._diagnostics._inflight; });
    } else assert.equal(await flush(), false);
    result.firstObservedAfterMs = Date.now() - began;
    result.remainingUntilFirstUploadMs = Math.round(waitMs);
    assert.equal(result.replies.length, 1);
    if (scheduled) assert.ok(result.firstObservedAfterMs >= waitMs - 100 && waitMs > 840_000);
    await save();
    assert.equal(await flush(), true);
    assert.equal(result.replies.length, 2);
    assert.ok(result.replies.every(r => r.sameBytes && r.sentBytes <= 32768 && r.status === 200));
    assert.deepEqual(result.replies.map(r => r.duplicate), [false, true]);
    assert.equal(batches.length, 1);
    const [batch] = batches;
    result.accepted = batch.length;
    assert.ok(batch.length <= 64 && result.replies.every(x => x.accepted === batch.length));
    const commands = batch.filter(e => e.type === 'user-action' && e.data.action?.startsWith('web-media-'));
    const firstTime = commands[0]?.time;
    result.timeline = batch.filter(e => Math.abs(e.time - firstTime) <= 4000 &&
      ['user-action', 'media-playing', 'media-pause', 'room-state', 'http-result', 'sse-open', 'room-sync'].includes(e.type))
      .map(({ id, time, type, data: d }) => ({
        id, ms: time - firstTime, type, action: d.action, revision: d.revision, version: d.playbackVersion,
        item: d.trackId && Number(d.trackId.slice(-4)), connected: d.connected,
        currentTime: d.currentTime, bufferedAhead: d.bufferedAhead, ready: d.readyState, status: d.status,
        paused: d.paused, playing: d.playing, shared: d.shared, hidden: d.hidden,
      }));
    await save();
    assert.deepEqual(commands.map(e => e.data.action), ['web-media-pause','web-media-stop','web-media-play']);
    for (const [event, expected] of commands.map((e, i) => [e, i ? result.paused : result.before])) {
      const d = event.data;
      assert.equal(d.playbackVersion, expected.version);
      assert.ok(Number.isSafeInteger(d.revision) && Number.isFinite(d.currentTime) && d.readyState >= 2);
      assert.ok(d.shared && d.connected && d.trackId === site.tracks[0].id);
      assert.equal(d.paused, expected.paused);
      assert.equal(d.playing, expected.playing);
      assert.ok(Math.abs(d.currentTime - expected.position) < .5);
    }
    assert.deepEqual(result.writes, ['pause', 'play']);
    if (mode === 'fast') await readResume();
    result.prior = await Promise.all(pair.map(snapshot));
    await wait(900);
    result.after = await Promise.all(pair.map(snapshot));
    assert.ok(result.after.every((s, i) => s.playing && !s.paused && s.room && s.connected && s.position > result.prior[i].position + .25));
    // Withdrawal clears pending events and the diagnostic timer even if
    // the page has not yet been unloaded. Do not persist account details.
    result.withdrawn = await guest.evaluate(async () => {
      const { store } = window.listeningQA();
      const d = store._diagnostics;
      store.reportDiagnostic('user-action', { action: 'pause-local-room' });
      const { revokeUsageConsent } = await import('./usage-consent.js');
      await revokeUsageConsent({ exit() {} });
      d._due = 0;
      const sent = await d.flush();
      return { sent, queued: d._queue.length, active: d._active, hasTimer: d._timer !== null };
    });
    assert.deepEqual(result.withdrawn, { sent: false, queued: 0, active: false, hasTimer: false });
    assert.equal(result.replies.length, 2);
    const pauses = result.transport.filter(e => e.type === 'request' && e.action === 'pause');
    assert.deepEqual(pauses.map(e => e.side), [1]);
    result.ok = true;
  } finally {
    if (result.transport) {
      for (const [side, p] of pair.entries()) {
        const rows = await p.evaluate(() => window.transportTrace || []).catch(() => []);
        result.transport.push(...rows.map(r => ({ ...r, side })));
      }
      result.transport.sort((a, b) => a.at - b.at);
    }
    await save();
    for (const p of pair) await p.context().close();
    await site.app.close();
  }
}

try {
  for (const theme of mode === 'scheduled' ? ['classic'] : ['classic', 'glass']) await probe(theme);
  assert.deepEqual(summary.errors, []);
  summary.ok = true;
} finally {
  await browser.close();
  await save();
}
