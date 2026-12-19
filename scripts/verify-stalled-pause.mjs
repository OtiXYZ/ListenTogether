// node scripts/verify-stalled-pause.mjs <checkout> <new-output> [rounds] [case-regexp]
// Chromium stops its native media clock when only this synthetic graph is
// suspended. Never dispatch keys to other apps, the OS, or another tab.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { browserFor, createWave, fixture, joinPair, playing, queue, start } from './qa/listening-fixture.mjs';
import { attachToneMeter } from './qa/continuity-signal.mjs';

const [source, out, rounds = '3', pattern = '.'] = process.argv.slice(2);
assert.ok(source && out && Number.isInteger(+rounds) && +rounds > 0);
const filter = new RegExp(pattern);
const encoding = { bytes: createWave(50, 392, 44100), mime: 'audio/wav', format: 'WAV', bitrate: 705600 };

function capture() {
  const { audio, store, webMedia } = window.listeningQA();
  const { probe, rows } = window.qaTone;
  const keys = {};
  new webMedia.constructor({ handlers: webMedia.handlers, Metadata: class {},
    session: { setActionHandler(name, fn) { keys[name] = fn; } } });
  const samples = [], events = [];
  const read = () => {
    const a = audio.audio, s = store.getPlaybackState(), m = audio.getStatus();
    return { at: Date.now(), position: Math.round(a.currentTime * 1000), target: Math.round(store.getExpectedPosition() * 1000),
      paused: a.paused, seeking: a.seeking, ready: a.readyState, same: s.currentId?.endsWith('0000'),
      connected: s.connected, version: s.playbackVersion, room: !!s.joinedRoomId, local: !!s.localRoomPaused,
      playing: s.playing, state: m.state, code: m.code, graph: probe.state, windows: rows.length,
      mini: document.querySelector('.ms-mini-play')?.getAttribute('aria-label'),
      full: document.querySelector('.lp-play')?.getAttribute('aria-label') };
  };
  const report = store.reportDiagnostic.bind(store);
  store.reportDiagnostic = (type, data) => {
    if (/^(media-|source-|playback-stall|drift-correction|user-action)/.test(type)) {
      events.push({ ...read(), type, diagnostic: data?.code, action: data?.action });
    }
    return report(type, data);
  };
  const timer = setInterval(() => samples.push(read()), 50);
  window.pauseStudy = { read, keys, finish() {
    clearInterval(timer);
    return { samples, events, error: window.qaTone.error, tones: rows.map(({ time, rms, hz }) => ({ time, rms, hz })) };
  } };
}
const read = page => page.evaluate(() => window.pauseStudy.read());
const tone = t => t && t.rms > .0001 && Math.abs(t.hz - 392) < 18;
const parameters = { early: 1515, late: 4853, stop: 2120, mini: 1820, full: 4080, healthy: 1515, restored: 1800, hold: 1800 };
function score(result) {
  const { kind, pair, trigger, startAt, issued, before, stopped, after, final, writes } = result;
  const [host, guest] = pair;
  const local = !['healthy', 'restored'].includes(kind);
  const cutoff = result.returned || issued;
  const held = guest.samples.filter(s => s.at >= startAt + 100 && s.at < Math.min(issued, cutoff) - 60 && !s.seeking);
  const moving = held.slice(1).filter((s, i) => s.position !== held[i].position);
  const jumps = guest.events.filter(e => e.at >= startAt && e.at < issued && e.type === 'drift-correction' && e.action === 'seek');
  const onlyDevice = s => s.playing && s.local && s.paused && s.mini === '跟回房间';
  const all = s => !s.playing && s.paused && !s.local;
  const changed = final.version - before.version;
  const running = t => t.samples.slice(-10).every((s, i, a) => !s.paused && (!i || s.position > a[i - 1].position))
    && t.tones.slice(-6).every(tone);
  const peerStayed = host.samples.every(s => s.version === before.version && s.playing && !s.paused)
    && host.tones.slice(-12).every(tone);
  result.metrics = { local, changed, peerStayed, jumps: jumps.length, moving: moving.length, held: held.length,
    hostPauses: host.events.filter(e => e.type === 'media-pause').length, requests: writes.map(w => w.action),
    reloads: guest.events.filter(e => e.type === 'source-load').length };
  result.checks = {
    clean: result.errors.length === 0 && pair.every(t => !t.error),
    before: !before.paused && before.ready >= 3 && before.playing && tone(guest.tones[before.windows - 1]),
    schedule: Math.abs(trigger.at - startAt - parameters[kind] - (kind === 'restored' ? 1600 : 0)) < 170,
    clock: held.length >= 20 && (kind === 'healthy' ? moving.length > 16 : held.every(s => s.graph === 'suspended' && !s.paused)
      && moving.length <= jumps.length + 1 && moving.every(s => s.position - held[0].position > 800)),
    label: trigger.mini === (local ? '仅暂停本机' : '共享暂停') && (kind !== 'full' || trigger.full === trigger.mini),
    correctScope: local ? onlyDevice(stopped) && onlyDevice(after) : all(stopped) && all(after),
    peer: local ? peerStayed : host.samples.some(s => !s.playing && s.paused),
    writes: result.metrics.requests.join() === (local ? '' : 'pause,play') && changed === (local ? 0 : 2),
    sameRoom: pair.every(t => t.samples.every(s => s.same && s.connected && s.room)),
    resumed: pair.every(running) && final.playing && !final.local && !final.paused && Math.abs(final.target - final.position) < 1400,
    noReload: result.metrics.reloads === 0,
  };
  result.pass = Object.values(result.checks).every(Boolean);
}

async function run(browser, theme, n, kind) {
  const name = [kind, theme, n].join('-');
  if (!filter.test(name)) return;
  const result = { theme, n, kind, writes: [], errors: [], pass: false };
  const lab = await fixture({ source, encoding, duration: 50, count: 3 });
  const pages = [];
  try {
    for (const role of ['房主', '听众']) {
      const page = await lab.open(browser, role + '校验', theme, { hasTouch: true });
      pages.push(page);
      page.on('pageerror', e => result.errors.push(e.name));
    }
    const [host, guest] = pages;
    await joinPair(host, guest);
    await queue(host, 2);
    await Promise.all(pages.map(attachToneMeter));
    await start(host);
    await Promise.all(pages.map(p => playing(p)));
    if (kind === 'full') await guest.locator('.ms-mini-song').tap();
    await wait(1600);
    await Promise.all(pages.map(p => p.evaluate(capture)));
    guest.on('request', r => {
      if (new URL(r.url()).pathname === '/api/room' && r.method() === 'POST') {
        result.writes.push({ at: Date.now(), action: r.postDataJSON().action });
      }
    });
    result.before = await read(guest);
    result.startAt = await guest.evaluate(async freeze => {
      if (freeze) await window.qaTone.probe.suspend();
      return Date.now();
    }, kind !== 'healthy');
    const release = () => guest.evaluate(async () => { await window.qaTone.probe.resume(); return Date.now(); });
    await wait(parameters[kind]);
    if (kind === 'restored') {
      result.returned = await release();
      await wait(1600);
    }
    result.trigger = await read(guest);
    result.issued = Date.now();
    if (kind === 'mini' || kind === 'full') {
      await guest.locator(kind === 'mini' ? '.ms-mini-play' : '.lp-play').tap();
    } else if (kind === 'hold') {
      const b = await guest.locator('.ms-mini-play').boundingBox();
      await guest.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      await guest.mouse.down();
      result.returned = await release();
      await wait(1250);
      result.up = await read(guest);
      await guest.mouse.up();
    } else {
      await guest.evaluate(mode => window.pauseStudy.keys[mode === 'stop' ? 'stop' : 'pause'](), kind);
    }
    await wait(510);
    result.stopped = await read(guest);
    if (!result.returned && kind !== 'healthy') result.returned = await release();
    await wait(680);
    result.after = await read(guest);
    await guest.evaluate(() => window.pauseStudy.keys.play());
    await wait(2300);
    result.final = await read(guest);
    result.pair = await Promise.all(pages.map(page => page.evaluate(() => window.pauseStudy.finish())));
    score(result);
  } catch (e) {
    result.errors.push(e.name);
    result.pair ??= await Promise.all(pages.map(page => page.evaluate(() => window.pauseStudy?.finish()).catch(() => null)));
  } finally {
    await Promise.all(pages.map(p => p.context().close()));
    await lab.app.close();
    await writeFile(join(out, name + '.json'), JSON.stringify(result) + '\n', { flag: 'wx' });
  }
  console.log(name, result.pass, result.trigger?.mini, result.metrics?.requests, result.errors,
    Object.keys(result.checks || {}).filter(k => !result.checks[k]));
  if (!result.pass) process.exitCode = 1;
}

await mkdir(out);
const browser = await browserFor();
try {
  for (let n = 1; n <= +rounds; n++) for (const theme of ['classic', 'glass']) {
    for (const kind of Object.keys(parameters)) await run(browser, theme, n, kind);
  }
} finally {
  await browser.close();
}
