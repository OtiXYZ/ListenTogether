// node scripts/verify-room-rejoin-sound.mjs <checkout> <new-output-dir> [webkit|chromium] [3] [both|local|network]
// Listen before the silent gain node. Compare the decoded position, not just the reported playback clock.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { browserFor, createWave, fixture, joinPair, playing, queue, start } from './qa/listening-fixture.mjs';
import { attachMeter } from './qa/seek-signal.mjs';

const [source, out, engine = 'webkit', count = '3', mode = 'both'] = process.argv.slice(2);
assert.ok(source && out && ['webkit', 'chromium'].includes(engine));
assert.ok(Number.isInteger(+count) && +count > 0 && ['both', 'network', 'local'].includes(mode));
await mkdir(out, { recursive: true });
const rate = 44100, duration = 32, boundary = 17;
const bytes = createWave(duration, 392, rate);
const offset = 44 + 2 * rate * boundary;
createWave(duration, 880, rate).copy(bytes, offset, offset);
const encoding = { bytes, mime: 'audio/wav', format: 'WAV', bitrate: rate * 16 };
const browser = await browserFor(engine);
const hits = (s, hz) => s.same && s.graph === 'running' && s.rms > .0001 && Math.abs(s.hz - hz) < 36;

function observe() {
  const { store, audio } = window.listeningQA();
  const samples = [], events = [], a = audio.audio;
  const point = () => {
    const live = store.getPlaybackState();
    return {
      at: Date.now(), ...window.lateSeekPCM(), connected: live.connected, joined: !!live.joinedRoomId,
      paused: a.paused, local: live.localRoomPaused, playing: live.playing, status: audio.getStatus().state,
      version: live.playbackVersion, position: a.currentTime, seeking: a.seeking, ready: a.readyState,
      buffered: a.buffered.length ? a.buffered.end(a.buffered.length - 1) : 0,
    };
  };
  for (const type of ['pause', 'playing', 'seeking', 'seeked', 'waiting', 'loadstart', 'error']) {
    a.addEventListener(type, () => events.push({ type, ...point() }));
  }
  const timer = setInterval(() => samples.push(point()), 20);
  window.finishMeter = () => { clearInterval(timer); return { samples, events }; };
}

async function run(kind, number) {
  const theme = number % 2 ? 'glass' : 'classic';
  const report = { number, kind, theme, engine, blocked: 0, streams: 0, pass: false };
  const streams = new Set(), pages = [];
  let offline = false;
  const lab = await fixture({ source, duration, encoding, requestHook(req, res) {
    if (req.headers['x-qa-listener'] !== 'guest') return;
    const path = req.url.split('?')[0];
    if (path !== '/api/room' && path !== '/api/room/events') return;
    if (offline) {
      report.blocked++;
      res.writeHead(503, { 'cache-control': 'no-store', 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'ROOM_UNAVAILABLE', message: '控制连接中断' } }));
      return true;
    }
    if (path === '/api/room/events') {
      streams.add(res);
      res.once('close', () => streams.delete(res));
    }
  } });
  try {
    const host = await lab.open(browser, '定位对照', theme === 'glass' ? 'classic' : 'glass');
    pages.push(host);
    const guest = await lab.open(browser, '恢复测量', theme, { extraHTTPHeaders: { 'x-qa-listener': 'guest' } });
    pages.push(guest);
    await joinPair(host, guest);
    await queue(host, 2);
    await Promise.all(pages.map(p => p.evaluate(attachMeter)));
    await start(host);
    await Promise.all(pages.map(p => playing(p)));
    await Promise.all(pages.map(p => p.evaluate(observe)));
    await guest.waitForFunction(t => {
      const a = window.listeningQA().audio.audio;
      return a.currentTime >= t && a.buffered.length && a.buffered.end(0) >= 23 && !a.paused;
    }, kind === 'local' ? 14.5 : 9.5, { timeout: 22000 });
    const local = guest.locator('.ms-room-header [data-ms-action=local-room-pause]');
    report.begin = Date.now();
    if (kind === 'network') {
      report.streams = streams.size;
      offline = true;
      for (const s of streams) s.destroy();
      await wait(7200);
    } else {
      await local.click();
      await guest.waitForFunction(() => window.listeningQA().audio.audio.paused);
      await wait(4050);
    }
    report.release = Date.now();
    offline = false;
    if (kind === 'local') await local.click();
    await wait(6500);
    report.traces = await Promise.all(pages.map(p => p.evaluate(() => window.finishMeter())));
    const [peer, listener] = report.traces;
    const before = listener.samples.filter(s => s.at < report.begin && s.at > report.begin - 1000);
    const held = listener.samples.filter(s => s.at > report.release - 900 && s.at < report.release);
    const after = listener.samples.filter(s => s.at >= report.release);
    const old = after.filter(s => hits(s, 392));
    const fresh = after.filter(s => hits(s, 880));
    const resumed = after.find(s => s.position > boundary && !s.paused && !s.seeking);
    report.results = {
      oldCount: old.length, oldAfterClock: old.filter(s => s.position > boundary && !s.seeking).length,
      firstNewMs: fresh.length ? fresh[0].at - report.release : null,
      firstClockMs: resumed ? resumed.at - report.release : null,
      wrongThroughMs: old.length ? old.at(-1).at - report.release : null,
    };
    const all = listener.samples;
    report.checks = {
      fixture: kind === 'local' ? !report.blocked : report.streams > 0 && report.blocked > 0,
      previous: before.filter(s => hits(s, 392) && s.buffered >= 23).length > 10,
      held: held.length > 12 && held.every(s => s.paused && s.position < boundary && s.rms <= .0001 &&
        (kind === 'local' ? s.local && s.connected : !s.connected)),
      peer: !peer.events.some(e => e.type === 'pause') && peer.samples.slice(-20).every(s => hits(s, 880)),
      shared: all.every(s => s.same && s.joined && s.playing && s.version === all[0].version),
      noOldAudio: old.length === 0,
      restored: !!resumed && fresh.length > 30 && after.at(-1).position > resumed.position + 1 &&
        after.slice(-20).every(s => hits(s, 880) && !s.local && s.connected && s.status === 'playing' &&
          !s.paused && !s.outputMuted && s.volume === before.at(-1).volume && s.userLevel === before.at(-1).userLevel),
      onePause: listener.events.filter(e => e.type === 'pause').length === 1,
      noReload: !listener.events.some(e => e.at >= report.begin && ['loadstart', 'error'].includes(e.type)),
    };
    report.pass = Object.values(report.checks).every(Boolean);
  } catch (error) {
    report.error = error.name;
  } finally {
    offline = false;
    await Promise.all(pages.map(p => p.context().close()));
    await lab.app.close();
  }
  await writeFile(join(out, [engine, kind, number].join('-') + '.json'), JSON.stringify(report) + '\n', { flag: 'wx' });
  console.log(number, kind, report.pass, report.results?.oldCount, report.results?.firstNewMs,
    report.error || Object.keys(report.checks).filter(k => !report.checks[k]).join(','));
  if (!report.pass) process.exitCode = 1;
}

try {
  for (let n = 1; n <= +count; n++) {
    for (const k of mode === 'both' ? ['network', 'local'] : [mode]) await run(k, n);
  }
} finally {
  await browser.close();
}
