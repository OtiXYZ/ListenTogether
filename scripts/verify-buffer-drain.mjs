// node scripts/verify-buffer-drain.mjs <source> <new-output-folder> [chromium|webkit] [rounds]
// Offline guest exhausts a real 44.1 kHz response. The host seeks while
// the guest is disconnected. Only the old HTTP stream can still be stuck.
// Everything stays on loopback. The meter connects to a zero-gain output.
// TONGPIN_QA_EMPTY_FIRST=1 cuts control immediately after media waiting.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { browserFor, fixture, joinPair, playing, queue, start } from './qa/listening-fixture.mjs';
import { attachMeter, positionEncoding } from './qa/seek-signal.mjs';

const [source, out, engine = 'chromium', rounds = '3'] = process.argv.slice(2);
assert.ok(source && out && ['chromium', 'webkit'].includes(engine));
assert.ok(Number.isInteger(+rounds) && +rounds > 0 && +rounds <= 10);
await mkdir(out);
const browser = await browserFor(engine);
const encoding = positionEncoding();
const reports = [];
const edge = 12, byteRate = 88200;
const emptyFirst = process.env.TONGPIN_QA_EMPTY_FIRST === '1';

function observe() {
  const { audio, store } = window.listeningQA();
  const media = audio.audio;
  const events = [], samples = [];
  const stop = new AbortController();
  const point = kind => {
    const s = store.getPlaybackState();
    const { hz, rms, graph } = window.lateSeekPCM();
    return { kind, at: Date.now(), connected: s.connected, grace: s.recoveringSync,
      position: media.currentTime, target: store.getExpectedPosition(), version: s.playbackVersion,
      track: Number(s.currentId?.slice(-4) ?? -1), joined: !!s.joinedRoomId, queued: s.queue?.length,
      title: !!s.current && !!document.querySelector('.ms-mini')?.textContent?.includes(s.current.title),
      state: audio.getStatus().state, same: audio.audio === media, paused: media.paused, seeking: media.seeking,
      ready: media.readyState, buffered: Array.from({ length: media.buffered.length },
        (_, i) => [media.buffered.start(i), media.buffered.end(i)]), hz, rms, graph };
  };
  for (const kind of ['seeking', 'waiting', 'seeked', 'playing', 'canplay', 'error', 'loadstart', 'pause', 'ended']) {
    media.addEventListener(kind, () => events.push(point(kind)), { signal: stop.signal });
  }
  const interval = setInterval(() => samples.push(point('sample')), 40);
  window.drain = { point, waiting: () => events.some(s => s.kind === 'waiting' && s.ready < 3), finish() {
    clearInterval(interval);
    stop.abort();
    return { samples, events, end: point('end') };
  } };
}

const audible = (s, hz) => s.graph === 'running' && s.rms > .00002 && Math.abs(s.hz - hz) < 55;
function check(r) {
  const [host, guest] = r.traces;
  const after = guest.samples.filter(s => s.at >= r.available);
  const first = after.find((s, i) => i >= 2 && after.slice(i - 2, i + 1).every((t, j, set) =>
    t.connected && !t.paused && !t.seeking && t.ready >= 3 && t.position >= 35
    && t.version === host.end.version && (!j || t.position > set[j - 1].position + .01)));
  const newSound = after.find((s, i) => i >= 2 && after.slice(i - 2, i + 1).every(t => audible(t, 660)));
  r.stats = {
    confirmation: first ? first.at - r.available : null,
    signal: newSound ? newSound.at - r.available : null,
    guestPauses: guest.events.filter(s => s.kind === 'pause').length,
    guestSeeks: guest.events.filter(s => s.kind === 'seeking').length,
    guestLoads: guest.events.filter(s => s.kind === 'loadstart').length,
    wrongAfter: newSound ? after.filter(s => s.at > newSound.at && s.rms > .00002 && s.hz < 500).length : null,
    hostPauses: host.events.filter(s => s.kind === 'pause').length,
    offset: Math.round((guest.end.target - guest.end.position) * 1000)
  };
  const { guestPauses, guestSeeks, guestLoads, wrongAfter, hostPauses, offset } = r.stats;
  r.checks = {
    initial: r.traces.every(v => v.samples.some(s => s.at < r.down && audible(s, 220))),
    underrun: r.blocked > 0 && r.ranges.some(x => x.hold)
      && guest.events.some(s => s.kind === 'waiting' && s.at < r.available
        && (r.emptyFirst ? s.at <= r.down && r.down - s.at < 500 : s.at >= r.down))
      && !r.last.connected && r.last.ready < 3 && r.last.paused && Math.abs(r.last.position - edge) < .8,
    landed: !!first && r.stats.confirmation <= 7000 && Math.abs(offset) < 1300,
    same: r.traces.every(v => v.end.same && v.end.joined && v.end.title && v.end.track === 0 && v.end.queued === 1
      && v.end.version === host.end.version && !v.end.paused && v.end.position > 35 && v.end.state === 'playing'),
    peer: hostPauses === 0 && host.samples.some(s => s.at < r.available && audible(s, 660)),
    output: !!newSound && wrongAfter === 0 && after.filter(s => audible(s, 660)).length >= 20,
    actions: guestPauses === 1 && guestSeeks === 1 && guestLoads === 0 && !r.writes.length && !r.errors.length
  };
  r.pass = Object.values(r.checks).every(Boolean);
}

async function one(round, theme, policy) {
  const name = [round, theme, policy].join('-');
  const r = { engine, name, theme, policy, emptyFirst, writes: [], errors: [], blocked: 0, ranges: [], pass: false };
  const pending = new Set(), streams = new Set(), pages = [];
  const release = () => { for (const send of pending) send(); };
  const site = await fixture({ source, duration: 54, encoding, count: 3,
    requestHook(req, res) {
      if (req.headers['x-qa-source'] !== 'guest') return;
      const path = req.url.split('?')[0];
      const sse = path === '/api/room/events';
      if (!sse && path !== '/api/room') return;
      if (r.down && !r.available) {
        r.blocked++;
        res.writeHead(503, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        res.end(JSON.stringify({ error: { code: 'ROOM_UNAVAILABLE', message: '控制连接中断' } }));
        return true;
      }
      if (sse) {
        streams.add(res);
        res.once('close', () => streams.delete(res));
      }
    },
    streamFault({ index, request, headers, body, start }) {
      if (index !== 0 || request.headers.get('x-qa-source') !== 'guest') return;
      const limit = Math.max(0, 44 + edge * byteRate - start);
      // WebKit also reads the end of the file to identify it.
      const hold = !r.available && start < 50 * byteRate && limit < body.length;
      r.ranges.push({ at: Date.now(), start, bytes: body.length, hold });
      if (!hold) return;
      const stream = new ReadableStream({
        start(controller) {
          if (limit) controller.enqueue(body.subarray(0, limit));
          const send = () => {
            pending.delete(send);
            try { controller.enqueue(body.subarray(limit)); controller.close(); } catch { /* cancelled */ }
          };
          pending.add(send);
          request.signal.addEventListener('abort', send, { once: true });
        },
      });
      return new Response(stream, { status: request.headers.has('range') ? 206 : 200, headers });
    } });
  try {
    for (const guest of [false, true]) {
      const page = await site.open(browser, guest ? '续播乙' : '续播甲', guest ? theme : theme === 'glass' ? 'classic' : 'glass',
        { hasTouch: true, extraHTTPHeaders: { 'x-qa-source': guest ? 'guest' : 'host' } });
      pages.push(page);
      page.on('pageerror', e => r.errors.push(e.name));
      if (guest) page.on('request', req => {
        if (r.down && req.method() === 'POST' && new URL(req.url()).pathname === '/api/room') {
          const kind = req.postDataJSON()?.action;
          if (['pause', 'play', 'next', 'seek', 'select', 'ended'].includes(kind)) r.writes.push(kind);
        }
      });
    }
    const [host, guest] = pages;
    await joinPair(host, guest);
    await Promise.all(pages.map(page => page.evaluate(() => {
      const { store } = window.listeningQA();
      const report = store.reportDiagnostic.bind(store);
      const timeline = window.drainLog = [];
      store.reportDiagnostic = (type, data) => {
        if (['room-sync', 'media-pause', 'user-action', 'drift-correction', 'source-load', 'playback-stall'].includes(type)) {
          const action = /^[a-z-]{1,40}$/.test(data?.action) ? data.action : undefined;
          timeline.push({ type, action, at: Date.now() });
        }
        return report(type, data);
      };
    })));
    await queue(host, 2);
    await start(host);
    await Promise.all(pages.map(p => playing(p)));
    await wait(1200);
    await Promise.all(pages.map(p => p.evaluate(attachMeter)));
    await Promise.all(pages.map(p => p.evaluate(observe)));
    await guest.waitForFunction(t => window.listeningQA().audio.currentTime > t, edge - 3.3, { polling: 100 });
    if (emptyFirst) await guest.waitForFunction(() => window.drain.waiting(), undefined, { polling: 40 });
    r.before = await guest.evaluate(() => window.drain.point('before'));
    r.down = Date.now();
    for (const stream of streams) stream.destroy();
    await wait(6600);
    r.seek = Date.now();
    await host.evaluate(() => window.listeningQA().store.seek(35));
    await wait(1850);
    r.last = await guest.evaluate(() => window.drain.point('offline'));
    r.available = Date.now();
    if (policy === 'open') release();
    await wait(9200);
    r.traces = await Promise.all(pages.map(p => p.evaluate(() => window.drain.finish())));
    check(r);
  } catch (error) {
    r.errors.push(error.name);
    r.traces = await Promise.all(pages.map(p => p.evaluate(() => window.drain?.finish()).catch(() => null)));
    console.error(name, error.name, error.stack?.match(/verify-buffer-drain\.mjs:\d+/)?.[0]);
  } finally {
    release();
    r.timeline = await Promise.all(pages.map(p => p.evaluate(() => window.drainLog).catch(() => null)));
    await Promise.all(pages.map(p => p.context().close()));
    await site.app.close();
    await writeFile(join(out, name + '.json'), JSON.stringify(r) + '\n');
    delete r.traces;
    reports.push(r);
    console.log(name, r.pass, r.stats, Object.keys(r.checks || {}).filter(k => !r.checks[k]));
    await writeFile(join(out, 'results.json'), JSON.stringify(reports, null, 2) + '\n');
  }
}
try {
  for (let n = 1; n <= +rounds; ++n) {
    for (const [theme, policy] of [['glass', 'hung'], ['classic', 'open'], ['classic', 'hung'], ['glass', 'open']]) {
      await one(n, theme, policy);
    }
  }
} finally { await browser.close(); }
if (reports.some(r => !r.pass)) process.exitCode = 1;
