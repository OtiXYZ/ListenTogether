// node scripts/verify-solo-end-history.mjs <checkout> <report.json> [chromium|webkit] [normal|slow|late] [WAV seconds]
// Six real, unaccelerated songs. Skip the first and let the remaining five
// finish. In the slow lane keep the first *response*, after the server has
// committed it. In the late lane hold the request before it reaches storage.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { browserFor, fixture, playing, queue, start } from './qa/listening-fixture.mjs';

const [source, output, engine = 'chromium', mode = 'normal'] = process.argv.slice(2);
assert.ok(source && output);
assert.ok(['normal', 'slow', 'late'].includes(mode));
// Provider results store whole seconds. Exercise both sides of the rounding
// boundary with 5.54 and 6.46 seconds of actual WAV data, catalogued as 6.
const duration = Number(process.argv[6] || '5');
assert.ok(Number.isFinite(duration) && duration >= 4 && duration <= 7);
const count = 6;
const browser = await browserFor(engine);
const lab = await fixture({ source, duration, count });
for (const track of lab.tracks) track.duration = Math.round(duration);
const report = { engine, browser: browser.version(), mode, duration, count, events: [], errors: [],
  catalogSeconds: Math.round(duration), endedResponses: [],
  requests: [], confirmed: [], advance: [], observations: [], expected: lab.tracks.slice(1).map(t => t.id).reverse(), passed: false };
const save = () => writeFile(output, JSON.stringify(report, null, 2) + '\n');
try {
  const page = await lab.open(browser, '独听顺序复验', mode === 'normal' ? 'classic' : 'glass');
  await queue(page, count);
  page.on('pageerror', e => report.errors.push(e.name));
  page.on('response', async response => {
    const request = response.request();
    if (new URL(response.url()).pathname === '/api/room' && request.method() === 'POST' && request.postDataJSON()?.action === 'ended') {
      const { playbackVersion, decodedDurationMs } = request.postDataJSON();
      report.endedResponses.push({ at: Date.now(), status: response.status(), playbackVersion, decodedDurationMs });
      return;
    }
    if (new URL(response.url()).pathname !== '/api/history') return;
    const data = await response.json().catch(() => null);
    if (Number.isInteger(data?.soloListenVersion)) report.confirmed.push(data.soloListenVersion);
  });
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (!['/api/history', '/api/room'].includes(path) || request.method() !== 'POST') return;
    const { action, currentId, trackId, playbackVersion } = request.postDataJSON();
    const entry = { at: Date.now(), id: trackId || currentId, version: playbackVersion };
    if (path === '/api/history') report.requests.push(entry);
    if (action === 'ended') report.advance.push(entry);
  });
  if (mode !== 'normal') {
    await page.route('**/api/history*', async route => {
      const first = !report.held;
      if (first) report.held = Date.now();
      if (first && mode === 'late') await wait(8300);
      const response = await route.fetch();
      if (first && mode === 'slow') await wait(8300);
      if (first) report.released = Date.now();
      await route.fulfill({ response });
    });
  }
  await page.evaluate(() => {
    const { store, audio } = window.listeningQA();
    const a = audio.audio;
    window.historyEvents = [];
    for (const type of ['playing', 'pause', 'ended', 'emptied', 'seeking', 'waiting', 'error']) {
      a.addEventListener(type, () => {
        const state = store.getPlaybackState();
        window.historyEvents.push({ type, at: Date.now(), time: +a.currentTime.toFixed(3), ended: a.ended,
          id: state.currentId, version: state.playbackVersion, playing: state.playing });
      }, true);
    }
  });
  await start(page);
  await playing(page);
  await page.evaluate(() => window.listeningQA().store.skipSoloTrack());
  await playing(page, 1);
  const started = Date.now();
  let previous;
  while (Date.now() - started < 55000) {
    const sample = await page.evaluate(() => {
      const { store, audio } = window.listeningQA();
      const s = store.getState();
      return { id: s.currentId, version: s.playbackVersion, playing: s.playing, connected: s.connected,
        paused: audio.audio.paused, ended: audio.audio.ended, history: s.history, latest: s.soloListenVersion };
    });
    if (JSON.stringify(sample) !== previous) report.observations.push({ at: Date.now(), ...sample });
    previous = JSON.stringify(sample);
    if (sample.id === report.expected[0] && !sample.playing && sample.ended) break;
    await wait(150);
  }
  await wait(900);
  report.events = await page.evaluate(() => window.historyEvents);
  report.local = await page.evaluate(() => window.listeningQA().store.getState().history);
  await page.reload();
  await page.waitForFunction(() => !!window.listeningQA?.().store?.getState().connected);
  report.reopened = await page.evaluate(() => window.listeningQA().store.getState().history);
  report.gapsMs = [];
  for (let i = 1; i < count - 1; i++) {
    const end = report.events.find(e => e.id === lab.tracks[i].id && e.type === 'ended');
    const next = report.events.find(e => e.id === lab.tracks[i + 1].id && e.type === 'playing');
    report.gapsMs.push(end && next ? next.at - end.at : null);
  }
  const ids = report.expected.toReversed();
  const equals = list => JSON.stringify(list) === JSON.stringify(ids);
  const requests = report.requests.map(r => r.id);
  const ended = report.events.filter(e => e.type === 'ended' && e.ended).map(e => e.id);
  const lastEnd = report.events.findLastIndex(e => e.type === 'ended' && e.id === report.expected[0]);
  report.checks = {
    finishedAtEnd: lastEnd >= 0 && !report.events.slice(lastEnd + 1).some(e => e.type === 'seeking')
      && report.observations.at(-1)?.ended && report.observations.at(-1).playing === false,
    accepted: report.endedResponses.length === count - 1 && report.endedResponses.every(e => e.status === 200),
    confirmed: JSON.stringify(report.confirmed) === JSON.stringify(report.requests.map(r => r.version)),
    allEnded: equals(ended), sentOnce: equals(requests), noFalseSkip: !requests.includes(lab.tracks[0].id),
    localOrder: equals(report.local.toReversed()), persisted: equals(report.reopened.toReversed()),
    latestResponse: !report.observations.some((s, i, rows) => i && s.history.length < rows[i - 1].history.length),
    noLostConnection: !report.observations.some(s => !s.connected),
    noStall: report.gapsMs.every(ms => ms !== null && ms >= 0 && ms < 2000),
    delayedReply: mode === 'normal' || report.released > report.events.filter(e => e.type === 'ended')[1]?.at,
    noErrors: !report.errors.length,
  };
  report.passed = Object.values(report.checks).every(Boolean);
  console.log(engine, mode, report.passed, report.local.length, report.reopened.length, report.gapsMs);
} finally {
  await save();
  await browser.close();
  await lab.app.close();
}
assert.ok(report.passed, 'Inspect solo end events, history and saved playback order');
