// node scripts/verify-output-recovery.mjs <checkout> <new-dir> [chromium|webkit] [3] [case-regexp]
// Synthetic renderer failure on real, advancing media. Check both the clock and
// decoded signal before the silent gain node. No simulated recovery events.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { browserFor, createWave, fixture, joinPair, playing, queue, start } from './qa/listening-fixture.mjs';
import { attachMeter } from './qa/seek-signal.mjs';
import { interruptOutput } from './qa/output-error.mjs';

const [source, out, engine = 'chromium', rounds = '3', pattern = '.'] = process.argv.slice(2);
assert.ok(source && out && ['chromium', 'webkit'].includes(engine) && Number.isInteger(+rounds) && +rounds > 0);
const filter = new RegExp(pattern);
await mkdir(out);
const encoding = { bytes: createWave(40, 392, 44100), mime: 'audio/wav', format: 'WAV', bitrate: 705600 };

function observe() {
  const { audio, store } = window.listeningQA();
  const a = audio.audio;
  const samples = [], events = [];
  const sample = () => {
    const state = store.getPlaybackState();
    const status = audio.getStatus();
    return { at: Date.now(), ...window.lateSeekPCM(), paused: a.paused, seeking: a.seeking, ready: a.readyState,
      position: a.currentTime, status: status.state, code: status.code, connected: state.connected,
      version: state.playbackVersion, sameTrack: state.currentId?.endsWith('0000'), local: state.localRoomPaused };
  };
  for (const type of ['error', 'playing', 'loadstart', 'pause', 'ended', 'seeked']) {
    a.addEventListener(type, () => events.push({ type, ...sample() }));
  }
  const timer = setInterval(() => samples.push(sample()), 40);
  window.outputProbe = {
    snapshot: () => ({ ...sample(), open: document.documentElement.classList.contains('lyrics-open'),
      mini: document.querySelector('.ms-mini-play').getAttribute('aria-label'),
      full: document.querySelector('.lp-play').getAttribute('aria-label'),
      hint: document.querySelector('.ms-mini-subtitle').textContent,
      note: document.querySelector('.lp-audio-note').textContent }),
    finish: () => { clearInterval(timer); return { samples, events }; },
  };
}
const read = page => page.evaluate(() => window.outputProbe.snapshot());
const signal = s => s.same && s.graph === 'running' && s.rms > .0001 && Math.abs(s.hz - 392) < 36;
const live = s => s.connected && s.sameTrack && !s.paused && !s.seeking && s.ready >= 3 && signal(s);

async function run(browser, kind, theme, n) {
  const key = [kind, theme, n].join('-');
  if (!filter.test(key)) return;
  const room = kind !== 'solo';
  const p = { engine, theme, n, kind, synthetic: true, passed: false, requests: 0, writes: [], errors: [] };
  const pages = [];
  const lab = await fixture({ source, duration: 40, encoding });
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  try {
    for (let i = 0; i < (room ? 2 : 1); ++i) {
      const page = await lab.open(browser, '输出复核' + i, theme, { hasTouch: true, viewport: { width: 320, height: 680 } });
      pages.push(page);
      page.on('pageerror', e => p.errors.push(e.name));
    }
    const [host] = pages, guest = pages.at(-1);
    if (room) await joinPair(host, guest);
    await queue(host, 2);
    await Promise.all(pages.map(page => page.evaluate(attachMeter)));
    await start(host);
    await Promise.all(pages.map(page => playing(page)));
    await Promise.all(pages.map(page => page.evaluate(observe)));
    // The closed immersive page has a static initial template. Check the
    // active control, open it first, then test opening it during recovery.
    const full = n % 3 !== 1;
    if (n % 3 === 2) await guest.locator('.ms-mini-song').tap();
    const control = guest.locator(full ? '.lp-play' : '.ms-mini-play');
    await wait(900);
    p.before = await read(guest);
    guest.on('request', r => {
      if (new URL(r.url()).pathname === '/api/room' && r.method() === 'POST') p.writes.push(r.postDataJSON().action);
    });
    await guest.route('**/api/resolve?**', async r => {
      const track = new URL(r.request().url()).searchParams.get('trackId');
      if (!track?.endsWith('0000')) return r.continue();
      p.requests++;
      await gate;
      if (kind === 'denied') return r.fulfill({ status: 403, json: { error: { code: 'ACCESS_DENIED', message: '测试授权失效' } } });
      return r.continue();
    });
    p.failure = await guest.evaluate(interruptOutput, kind === 'decode' ? 'decode' : 'renderer');
    await wait(320);
    if (n % 3 === 0) {
      p.beforeOpen = await read(guest);
      await guest.locator('.ms-mini-song').tap();
      await wait(450);
    }
    p.during = await read(guest);
    const action = s => s.open ? s.full : s.mini;
    if (kind === 'pause' && action(p.during) === '仅暂停本机') await control.tap();
    if (n <= 2 && ['room', 'pause'].includes(kind)) {
      await guest.screenshot({ path: join(out, key + '.png'), scale: 'css' });
    }
    release();
    p.released = Date.now();
    await wait(2300);
    p.after = await read(guest);
    if (kind === 'twice' && live(p.after)) p.second = await guest.evaluate(interruptOutput);
    if (kind === 'pause' && p.after.local) await control.tap();
    await wait(2000);
    p.last = await read(guest);
    p.traces = await Promise.all(pages.map(page => page.evaluate(() => window.outputProbe.finish())));
    const peer = p.traces[0], local = p.traces.at(-1);
    const samples = local.samples.filter(s => s.at >= p.released);
    const i = samples.findIndex((s, i) => i > 1 && live(s) && live(samples[i - 1]) && live(samples[i - 2])
      && s.position > samples[i - 2].position + .02 && s.position - samples[i - 2].position < .4);
    p.verifiedMs = i < 0 ? null : samples[i].at - p.released;
    const resumed = p.verifiedMs !== null && live(p.last) && p.last.position > p.failure.position + .5;
    const expectedError = ['denied', 'twice', 'decode'].includes(kind);
    p.checks = {
      initial: live(p.before),
      oneRequest: p.requests === (kind === 'decode' ? 0 : 1),
      roomUnaffected: !room || (!peer.events.some(e => e.type === 'pause' || e.type === 'error')
        && peer.samples.slice(-15).every(live) && peer.samples.at(-1).position > peer.samples[0].position + 3),
      noWrite: !p.writes.length && !p.errors.length,
      sameVersion: p.traces.every(t => t.samples.length > 25 && t.samples.every(s => s.connected && s.sameTrack && s.version === p.before.version)),
      surface: p.during.open === full && (!p.beforeOpen || !p.beforeOpen.open),
      recovery: [p.beforeOpen, p.during].filter(Boolean).every(s => kind === 'decode'
        ? s.code === 'MEDIA_DECODE_FAILED' : s.status === 'recovering-source' && s.code === 'MEDIA_OUTPUT_FAILED'
          && (s.open ? s.note : s.hint).includes('本机') && action(s) === (room ? '仅暂停本机' : '暂停')),
      localPause: kind !== 'pause' || (p.after.local && p.after.paused && action(p.after) === '跟回房间'
        && !local.events.some(s => s.type === 'playing' && s.at < p.after.at && s.at >= p.failure.at)),
      retryLimit: kind !== 'twice' || (live(p.after) && !!p.second && p.last.code === 'MEDIA_OUTPUT_FAILED'),
      end: expectedError ? p.last.status === 'error' && p.last.paused && action(p.last) === '重试播放' : resumed,
    };
    p.passed = Object.values(p.checks).every(Boolean);
  } catch (e) {
    p.errors.push(e.name);
  } finally {
    release();
    // A navigation can fail before lab.open returns the page.
    await Promise.all(browser.contexts().map(context => context.close()));
    await lab.app.close();
  }
  await writeFile(join(out, key + '.json'), JSON.stringify(p) + '\n', { flag: 'wx' });
  console.log(key, p.passed, p.verifiedMs, p.errors, Object.keys(p.checks ?? {}).filter(k => !p.checks[k]));
  if (!p.passed) process.exitCode = 1;
}
// A single WebKit process can stop navigating after many fresh contexts,
// even on an empty loopback page. Keep both listeners together and give
// each complete round its own browser. Never retry a failed scenario.
for (let n = 1; n <= +rounds; n++) {
  const browser = await browserFor(engine);
  try {
    for (const theme of ['classic', 'glass']) {
      for (const kind of ['solo', 'room', 'pause', 'twice', 'denied', 'decode']) await run(browser, kind, theme, n);
    }
  } finally {
    await browser.close();
  }
}
