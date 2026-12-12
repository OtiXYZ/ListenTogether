// node scripts/verify-natural-advance.mjs <checkout> <receipt.json> [chromium|webkit] [catalogLeadSec]
// Reproduce a real timer order without setting currentTime, simulating a DOM
// event or calling play manually. Tick once while a native ended event is queued.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { browserFor, fixture, joinPair, queue, start, playing } from './qa/listening-fixture.mjs';

const [source, output, engine = 'chromium', offset = '0'] = process.argv.slice(2);
const catalogLeadSec = Number(offset);
assert.ok([0, 1, 2].includes(catalogLeadSec));
assert.ok(source && output);
const browser = await browserFor(engine);
const checks = [];
const save = () => writeFile(output, JSON.stringify(checks, null, 2));
const observe = (page, inject) => page.evaluate(inject => {
  const { store, audio } = window.listeningQA();
  const element = audio.audio;
  const ticks = new Set();
  const events = window.endEvents = [];
  function record(key) {
    const s = store.getPlaybackState();
    events.push({ key, ms: Math.round(performance.now()), time: +element.currentTime.toFixed(3),
      ended: element.ended, paused: element.paused, version: s.playbackVersion, id: s.currentId,
      playing: s.playing, transition: !!s.transition, expected: +store.getExpectedPosition().toFixed(2) });
  }
  const play = element.play.bind(element);
  element.play = () => { record('play()'); return play(); };
  for (const key of ['timeupdate', 'pause', 'ended', 'playing', 'waiting', 'seeking', 'error', 'loadstart']) {
    document.addEventListener(key, ev => {
      if (ev.target !== element || key === 'timeupdate' && !element.ended) return;
      record(key);
      const s = store.getPlaybackState();
      if (inject && element.ended && s.playing && !ticks.has(s.playbackVersion)) {
        ticks.add(s.playbackVersion);
        record('tick');
        store.tick();
        record('after-tick');
      }
    }, true);
  }
}, inject);

async function run(mode) {
  const lab = await fixture({ source, count: 10, duration: 6 });
  // On engines where the server usually advances first, allow a small
  // duration mismatch in metadata. Never change the WAV or speed up playback.
  for (const item of lab.tracks) item.duration += catalogLeadSec;
  const pages = [];
  const result = { mode, engine, catalogLeadSec, version: browser.version(), pass: false, errors: [] };
  checks.push(result);
  try {
    const first = await lab.open(browser, '自然切歌甲', 'glass');
    pages.push(first);
    if (mode === 'room') {
      const peer = await lab.open(browser, '自然切歌乙', 'classic');
      pages.push(peer);
      await joinPair(first, peer);
    }
    await queue(first, 10);
    if (mode === 'repeat') await first.evaluate(() => window.listeningQA().store.setSoloPlaybackOrder({ repeat: 'one' }));
    for (const page of pages) {
      page.on('pageerror', e => result.errors.push(e.name));
      await observe(page, page === first);
    }
    await start(first);
    await Promise.all(pages.map(page => playing(page)));
    // Some tracks advance first on the server. Count only boundaries where
    // the decoder won the race and we actually exercised the pending event.
    for (let i = 0; i < 240; i++) {
      await first.waitForTimeout(250);
      result.timelines = await Promise.all(pages.map(page => page.evaluate(() => window.endEvents)));
      result.ticks = result.timelines[0].filter(e => e.key === 'tick').length;
      result.runs = result.timelines.map(rows =>
        [...new Map(rows.filter(e => e.key === 'playing').map(e => [e.version, e.id]))]);
      if (result.ticks >= 3 && result.runs.every(r => r.length >= 4)
          && result.runs.every(r => r.at(-1)[0] === result.runs[0].at(-1)[0])
          && result.runs[0].at(-1)[0] > result.timelines[0].findLast(e => e.key === 'tick').version) break;
    }
    result.unwanted = result.timelines.map(events =>
      events.filter(e => e.key === 'play()' && e.ended && e.time >= 5.75).length);
    result.inOrder = result.runs.every(rows => rows.length >= 4 && rows.every(([version, id], i) =>
      version === rows[0][0] + i && id === lab.tracks[mode === 'repeat' ? 0 : i].id));
    result.covered = result.ticks >= 3 && result.runs[0].at(-1)?.[0] > result.timelines[0].findLast(e => e.key === 'tick')?.version;
    result.pass = result.covered && result.inOrder && result.runs.every(r => r.at(-1)[0] === result.runs[0].at(-1)[0])
      && !result.errors.length && result.unwanted.every(n => !n);
    console.log(mode, result.pass, result.ticks, result.unwanted, result.runs.map(r => r.length));
  } finally {
    await save();
    await Promise.all(pages.map(page => page.context().close()));
    await lab.app.close();
  }
}
try {
  for (const mode of ['room', 'solo', 'repeat']) await run(mode);
} finally {
  await browser.close();
  if (checks.some(c => !c.pass)) process.exitCode = 1;
}
