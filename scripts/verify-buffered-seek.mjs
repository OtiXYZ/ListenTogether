// node scripts/verify-buffered-seek.mjs <checkout> <receipt.json> [chromium|webkit] [room|solo]
// Dispatch the browser's offline notification on the first native seeking
// event. Only the target misses subsequent room reads. Its WAV is already
// buffered. This controls event order without simulating an audio element.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { browserFor, fixture, playing, queue, start, joinPair } from './qa/listening-fixture.mjs';

const [source, output, engine = 'chromium', mode = 'room'] = process.argv.slice(2);
assert.ok(source && output && ['room', 'solo'].includes(mode));
const browser = await browserFor(engine);
const site = await fixture({ source, count: 3, duration: 100 });
const scenarios = [];
try {
  const host = await site.open(browser, '拖动甲', 'classic');
  const guest = mode === 'room' ? await site.open(browser, '拖动乙', 'glass') : host;
  if (guest !== host) await joinPair(host, guest);
  await queue(host, 2);
  await start(host);
  await Promise.all([playing(host), playing(guest)]);
  await guest.waitForTimeout(900);
  let down = false;
  await guest.route(u => u.pathname === '/api/room', route => {
    if (down && route.request().method() === 'GET') return route.fulfill({ status: 503, json: { error: { code: 'busy' } } });
    return route.continue();
  });
  for (const pos of [18, 35, 54]) {
    await guest.evaluate(target => {
      const { audio, store } = window.listeningQA();
      const a = audio.audio;
      const status = () => {
        const s = store.getState();
        return { at: Date.now(), t: a.currentTime, paused: a.paused, seeking: a.seeking, ready: a.readyState,
          ahead: a.buffered.length ? a.buffered.end(0) - a.currentTime : 0,
          state: audio.getStatus().state, v: s.playbackVersion, sync: s.recoveringSync, connected: s.connected };
      };
      const log = window.probe = { before: status(), events: [] };
      window.readStatus = status;
      const stop = new AbortController();
      for (const type of ['waiting', 'canplay', 'seeked', 'playing', 'pause']) {
        a.addEventListener(type, () => log.events.push({ type, ...status() }), { signal: stop.signal });
      }
      a.addEventListener('seeking', function offline() {
        if (Math.abs(a.currentTime - target) > 1) return;
        a.removeEventListener('seeking', offline);
        log.during = status();
        window.dispatchEvent(new Event('offline'));
        log.lost = status();
      }, { signal: stop.signal });
      window.probeStop = () => stop.abort();
    }, pos);
    down = true;
    await host.evaluate(t => window.listeningQA().store.seek(t).then(() => true), pos);
    await guest.waitForFunction(() => window.probe.during, null, { timeout: 2500 });
    await guest.waitForTimeout(1150);
    await guest.evaluate(() => { window.probe.hold = window.readStatus(); });
    down = false;
    await guest.evaluate(() => { window.dispatchEvent(new Event('online')); });
    await guest.waitForFunction(() => window.listeningQA().store.getState().connected);
    await guest.waitForTimeout(650);
    const entry = await guest.evaluate(() => {
      window.probeStop();
      return { ...window.probe, after: window.readStatus() };
    });
    const peer = await host.evaluate(() => {
      const { audio } = window.listeningQA();
      return { time: audio.currentTime, paused: audio.audio.paused };
    });
    const { during, lost, hold, after, events } = entry;
    const pass = during.ahead > 2 && !lost.connected && hold.sync && !hold.connected && !hold.paused
      && !events.some(x => x.type === 'pause') && hold.t > during.t + .2 && hold.state === 'playing'
      && after.connected && after.v === during.v && !after.paused && !peer.paused && Math.abs(peer.time - after.t) < 1.5;
    scenarios.push({ engine, mode, pos, ...entry, peer, pass });
    console.log(pos, pass, during.ready, during.seeking, lost.paused, hold.t, events.map(x => x.type).join(','));
    await writeFile(output, JSON.stringify(scenarios, null, 2));
  }
} finally {
  await browser.close();
  await site.app.close();
  if (scenarios.some(x => !x.pass)) process.exitCode = 1;
}
