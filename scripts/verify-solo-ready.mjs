// node scripts/verify-solo-ready.mjs <checkout> <output.json> [chromium|webkit] [candidate|baseline]
// Twelve real transitions. Equal gates for codecs that probe with several byte ranges.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { browserFor, fixture, queue, start, playing } from './qa/listening-fixture.mjs';

const [source, output, engine = 'chromium', version = 'candidate'] = process.argv.slice(2);
assert.ok(source && output && ['chromium', 'webkit'].includes(engine) && ['baseline', 'candidate'].includes(version));
const browser = await browserFor(engine);
const delays = [0, ...Array.from({ length: 3 }, () => [0, 650, 1300, 0]).flat()];
const gates = new Map();
const report = { engine, version, rows: [], replies: [], events: [], ok: false };
const lab = await fixture({ source, count: delays.length, duration: 7, async streamFault({ index }) {
  if (!gates.has(index)) gates.set(index, wait(delays[index]));
  await gates.get(index);
} });
const save = () => writeFile(output, JSON.stringify(report, null, 2) + '\n');

try {
  const page = await lab.open(browser, '准备时间', 'glass');
  let slow = false;
  await page.route('**/api/room?*', async route => {
    if (slow) await wait(350);
    await route.continue().catch(() => {});
  });
  page.on('response', async response => {
    if (response.request().method() !== 'POST' || new URL(response.url()).pathname !== '/api/room') return;
    const body = response.request().postDataJSON();
    if (body.action !== 'ready') return;
    const reply = { t: Date.now(), code: response.status(), track: body.currentId, version: body.playbackVersion,
      short: body.fastSolo === true };
    report.replies.push(reply);
    const data = await response.json().catch(() => null);
    // The server timestamp is serialized after the scheduled start is committed.
    if (data?.room?.startAt) reply.leadMs = data.room.startAt - data.serverTime;
  });
  await page.evaluate(() => {
    const { audio, store } = window.listeningQA();
    const logs = window.qaLead = [];
    const record = type => {
      const state = store.getPlaybackState();
      logs.push({ type, t: Date.now(), position: audio.currentTime, track: state.currentId, version: state.playbackVersion,
        target: store.getExpectedPosition(), trusted: state.clockTrusted, connected: state.connected });
    };
    for (const type of ['playing', 'pause', 'ended', 'canplay', 'loadstart', 'seeking', 'waiting', 'error']) {
      audio.audio.addEventListener(type, () => record(type));
    }
    const diagnostic = audio._reportDiagnostic.bind(audio);
    audio._reportDiagnostic = (name, detail) => {
      if (name === 'media-pause' && detail?.action === 'track-change') record('track-change');
      return diagnostic(name, detail);
    };
  });
  await queue(page, delays.length);
  await start(page);
  for (let i = 0; i < delays.length; i++) {
    await playing(page, i, 18000);
    report.events = await page.evaluate(() => window.qaLead);
    if (i > 0) {
      const current = lab.tracks[i].id, previous = lab.tracks[i - 1].id;
      const prior = report.events.findLastIndex(e => e.track === previous && e.type === 'playing');
      const events = report.events.slice(prior + 1);
      const boundary = events.find(e => ['track-change', 'ended'].includes(e.type));
      const load = events.find(e => e.track === current && e.type === 'loadstart');
      const ready = events.find(e => e.track === current && e.type === 'canplay');
      const play = events.find(e => e.track === current && e.type === 'playing');
      const replies = report.replies.filter(e => e.track === current);
      const row = {
        i, slow, delayMs: delays[i], short: replies[0]?.short, leadMs: replies[0]?.leadMs, control: replies[0]?.code,
        via: boundary?.type, gapMs: boundary && play ? play.t - boundary.t : null,
        loadingMs: load && ready ? ready.t - load.t : null, afterReadyMs: ready && play ? play.t - ready.t : null,
        startPosition: play?.position, requestCount: replies.length,
        sameVersion: play?.version === replies[0]?.version, connected: play?.connected,
      };
      report.rows.push(row);
      console.log(i, slow, row.delayMs, row.short, row.gapMs, row.afterReadyMs);
      await save();
    }
    if (i === delays.length - 1) break;
    slow = (i + 1) % 4 === 0;
    // Use real HTTP reads to measure both the fast and the slower path.
    for (let read = 0; read < 2; read++) await page.evaluate(async () => { await window.listeningQA().store.refresh(); });
  }
  const short = report.rows.filter(r => r.short);
  report.ok = report.rows.length === 12 && report.rows.every(r => r.control === 200 && r.requestCount === 1 &&
    r.connected && r.sameVersion && r.gapMs != null && r.afterReadyMs != null && r.startPosition < .35 &&
    (!r.short || !r.slow) && (r.short ? r.leadMs <= 200 : r.leadMs > 300)) &&
    (version === 'candidate' ? short.length >= 3 : short.length === 0);
  assert.ok(report.ok, 'check the individual transition timing and ready receipts');
} finally {
  await save();
  await browser.close();
  await lab.app.close();
}
