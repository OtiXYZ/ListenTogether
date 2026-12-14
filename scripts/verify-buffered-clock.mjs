// node scripts/verify-buffered-clock.mjs <source> <new-dir> [chromium] [3] [filter]
// Stop only the synthetic audio graph, never system audio or the page.
// Read the native media clock and the decoded 392 Hz tone independently.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { browserFor, createWave, fixture, joinPair, playing, queue, start } from './qa/listening-fixture.mjs';
import { attachToneMeter } from './qa/continuity-signal.mjs';

const [source, out, engine = 'chromium', count = '3', pattern = '.'] = process.argv.slice(2);
assert.ok(source && out && ['chromium', 'webkit'].includes(engine) && Number.isInteger(+count) && +count > 0);
const filter = new RegExp(pattern);
const encoding = { bytes: createWave(50, 392, 44100), mime: 'audio/wav', format: 'WAV', bitrate: 705600 };

function observe() {
  const { audio, store } = window.listeningQA();
  const { probe, rows } = window.qaTone;
  const a = audio.audio;
  const samples = [], events = [];
  const read = () => {
    const s = store.getPlaybackState();
    const status = audio.getStatus();
    return { at: Date.now(), position: Math.round(a.currentTime * 1000), target: Math.round(store.getExpectedPosition() * 1000),
      paused: a.paused, seeking: a.seeking, ready: a.readyState, track: s.currentId?.endsWith('0000'),
      connected: s.connected, version: s.playbackVersion, room: !!s.joinedRoomId, local: !!s.localRoomPaused,
      same: a === audio.audio, state: status.state, code: status.code, graph: probe.state, windows: rows.length };
  };
  const report = store.reportDiagnostic.bind(store);
  store.reportDiagnostic = (type, data) => {
    if (/^(media-|source-|playback-stall|drift-correction|user-action)/.test(type)) {
      events.push({ ...read(), type, diagnostic: data?.code, action: data?.action });
    }
    return report(type, data);
  };
  const timer = setInterval(() => samples.push(read()), 50);
  window.clockStudy = {
    read: () => ({ ...read(), button: document.querySelector('.ms-mini-play')?.getAttribute('aria-label') }),
    finish() {
      clearInterval(timer);
      return { samples, events, error: window.qaTone.error, tones: rows.map(({ time, rms, hz, delay }) => ({ time, rms, hz, delay })) };
    },
  };
}
const read = page => page.evaluate(() => window.clockStudy.read());
const tone = t => t && t.rms > .0001 && Math.abs(t.hz - 392) < 18;
function assess(p) {
  const { room, mode, begin, end, before, after, last } = p;
  const local = p.traces.at(-1), other = p.traces[0];
  const control = p.engine === 'webkit';
  const persistent = mode === 'persistent';
  const brief = mode === 'brief';
  const paused = mode === 'pause';
  const attempts = local.events.filter(e => e.type === 'playback-stall');
  const corrections = local.events.filter(e => e.type === 'drift-correction' && e.action === 'seek' && e.diagnostic === 'buffered-convergence');
  const stopped = local.samples.filter(s => s.at >= begin + 200 && s.at < (attempts[0]?.at || end) && s.ready >= 3 && !s.seeking);
  const steps = stopped.slice(1).map((s, i) => s.position - stopped[i].position);
  const expected = brief || control ? 0 : persistent ? 2 : 1;
  const jumpsWhileStopped = corrections.filter(e => e.at >= begin && e.at < (attempts[0]?.at || end)).length;
  const available = local.samples.filter(s => s.at >= p.available);
  const live = s => !s.paused && s.ready >= 3 && !s.seeking && s.graph === 'running' && tone(local.tones[s.windows - 1]);
  const valid = available.find((s, i) => i >= 4 && available.slice(i - 4, i + 1).every((v, j, window) =>
    live(v) && (!j || (v.position - window[j - 1].position > 10 && v.position - window[j - 1].position < 180))
    && (j !== 4 || v.windows > window[0].windows)));
  p.stallMs = attempts[0] ? attempts[0].at - begin : null;
  p.recoveredMs = valid ? valid.at - p.available : null;
  p.metrics = { corrections: corrections.length, jumpsWhileStopped, stallEvents: attempts.length, still: steps.filter(d => d === 0).length,
    smallSteps: steps.filter(d => d > 0 && d < 100).length, samples: stopped.length,
    peerPause: room ? other.events.filter(e => e.type === 'media-pause').length : 0 };
  p.checks = {
    duration: Math.abs(end - begin - p.plannedMs) < 180,
    start: !before.paused && before.ready >= 3 && tone(local.tones[before.windows - 1]),
    injection: stopped.length >= 30 && stopped.every(s => !s.paused && s.graph === 'suspended')
      && (control ? stopped.at(-1).position - stopped[0].position > 7000
        : p.metrics.still >= steps.length - corrections.length - 1 && p.metrics.smallSteps === 0),
    watchdog: attempts.length === expected && attempts.every(e => e.diagnostic === 'CLOCK_STOPPED')
      && (brief || control || (p.stallMs >= 4500 && p.stallMs < 7900 && jumpsWhileStopped <= 1)),
    budget: p.automatic === (brief || control ? 0 : 1) && p.requests === expected,
    controls: brief || control || (!!p.during && p.during.state === 'recovering-source'
      && p.during.button === (room ? '仅暂停本机' : '暂停')),
    cancelled: !paused || (after.paused && after.local && after.button === '跟回房间'),
    limit: !persistent || (after.state === 'error' && after.paused && after.code === 'MEDIA_STALLED' && after.button === '重试播放'),
    noWrite: !p.writes.length && !p.errors.length,
    consistent: p.traces.every(t => !t.error && t.samples.every(s => s.track && s.connected && s.same && s.room === room && s.version === before.version)),
    peer: !room || (p.metrics.peerPause === 0 && other.samples.every(s => !s.paused && !s.seeking)
      && other.samples.at(-1).position > other.samples[0].position + end - begin && other.tones.slice(-10).every(tone)),
    resumed: !!valid && p.recoveredMs < 3000 && last.state === 'playing' && !last.paused
      && local.tones.slice(-8).every(tone) && Math.abs(last.target - last.position) < 1400,
  };
  p.pass = Object.values(p.checks).every(Boolean);
}

async function run(browser, theme, n, mode) {
  const name = [mode, theme, n].join('-');
  if (!filter.test(name)) return;
  const room = mode !== 'solo';
  const p = { engine, theme, n, mode, room, requests: 0, errors: [], writes: [], pass: false };
  const lab = await fixture({ source, encoding, duration: 50, count: 3 });
  const pages = [];
  let allow, requested;
  const waitForReply = new Promise(resolve => { allow = resolve; });
  const reload = new Promise(resolve => { requested = resolve; });
  try {
    for (let i = 0; i < (room ? 2 : 1); ++i) {
      const page = await lab.open(browser, '停播复查' + i, theme, { hasTouch: true });
      pages.push(page);
      page.on('pageerror', e => p.errors.push(e.name));
    }
    const host = pages[0], guest = pages.at(-1);
    if (room) await joinPair(host, guest);
    await queue(host, 2);
    await Promise.all(pages.map(attachToneMeter));
    await start(host);
    await Promise.all(pages.map(page => playing(page)));
    await wait(1600);
    await Promise.all(pages.map(page => page.evaluate(observe)));
    guest.on('request', r => {
      if (new URL(r.url()).pathname === '/api/room' && r.method() === 'POST') p.writes.push(r.postDataJSON().action);
    });
    await guest.route('**/api/resolve?**', async r => {
      if (new URL(r.request().url()).searchParams.get('trackId')?.endsWith('0000')) {
        p.requests++;
        requested(true);
        await waitForReply;
      }
      return r.continue();
    });
    p.before = await read(guest);
    p.begin = await guest.evaluate(async () => { await window.qaTone.probe.suspend(); return Date.now(); });
    // WebKit in the local harness advances native media time while the
    // graph is suspended. This is a negative control, not a frozen clock.
    if (mode !== 'brief' && engine !== 'webkit') {
      const retried = await Promise.race([reload, wait(8050, false, { ref: false })]);
      if (retried) {
        await wait(380);
        p.during = await read(guest);
        if (mode === 'pause' && p.during.button === '仅暂停本机') await guest.locator('.ms-mini-play').tap();
      }
    }
    if (mode === 'persistent') allow();
    // Hold output for the same period even when an older player never
    // requests recovery. Only the explicit user retry follows the hold.
    p.plannedMs = mode === 'brief' ? 3500 : mode === 'persistent' ? 17800 : 8500;
    await wait(Math.max(1, p.begin + p.plannedMs - Date.now()));
    p.end = Date.now();
    p.automatic = p.requests;
    await guest.evaluate(() => window.qaTone.probe.resume());
    allow();
    p.available = Date.now();
    if (['pause', 'persistent'].includes(mode)) {
      await wait(1000);
      p.after = await read(guest);
      if (['跟回房间', '重试播放'].includes(p.after.button)) {
        p.available = Date.now();
        await guest.locator('.ms-mini-play').tap();
      }
    }
    await wait(mode === 'brief' ? 5600 : 3300);
    p.last = await read(guest);
    p.traces = await Promise.all(pages.map(page => page.evaluate(() => window.clockStudy.finish())));
    assess(p);
  } catch (e) {
    p.errors.push(e.name);
    p.traces ??= await Promise.all(pages.map(page => page.evaluate(() => window.clockStudy?.finish()).catch(() => null)));
  } finally {
    allow();
    await Promise.all(pages.map(page => page.context().close()));
    await lab.app.close();
    await writeFile(join(out, name + '.json'), JSON.stringify(p) + '\n', { flag: 'wx' });
  }
  console.log(name, p.pass, p.stallMs, p.recoveredMs, p.metrics?.corrections, p.errors,
    Object.keys(p.checks || {}).filter(key => !p.checks[key]));
  if (!p.pass) process.exitCode = 1;
}
await mkdir(out);
const browser = await browserFor(engine);
try {
  for (let n = 1; n <= +count; ++n) for (const theme of ['classic', 'glass']) {
    const modes = engine === 'webkit' ? ['room', 'solo'] : ['room', 'brief', 'persistent', 'pause', 'solo'];
    for (const mode of modes) await run(browser, theme, n, mode);
  }
} finally {
  await browser.close();
}
