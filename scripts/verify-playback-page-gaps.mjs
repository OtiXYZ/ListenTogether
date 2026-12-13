// node scripts/verify-playback-page-gaps.mjs <checkout> <new-output-dir> [mixed|webkit|chromium] [3] [aac|wav44]
// Local real media and room transport. Only visibility changes are simulated.
// AAC uses afconvert on macOS. Use wav44 on hosts without that encoder.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { browserFor, fixture, joinPair, queue, start, playing, testAudio } from './qa/listening-fixture.mjs';

const [source, output, engine = 'mixed', repeats = '3', codec = 'aac'] = process.argv.slice(2);
assert.ok(source && output && ['mixed', 'webkit', 'chromium'].includes(engine));
assert.ok(['aac', 'wav44'].includes(codec) && Number.isSafeInteger(+repeats) && +repeats > 0);
await mkdir(output);
const duration = 75;
const encoding = await testAudio(duration, codec);
const browsers = [];

function watch() {
  const { audio, store } = window.listeningQA();
  const record = audio._reportDiagnostic.bind(audio);
  const events = window.observationLog = [];
  audio._reportDiagnostic = (event, data) => {
    if (['drift-correction', 'media-pause', 'media-waiting', 'media-seeking', 'media-seeked', 'media-ended'].includes(event)) {
      events.push({ event, action: data?.action, code: data?.code, at: Date.now(),
        actual: audio.currentTime, target: store.getExpectedPosition() });
    }
    return record(event, data);
  };
}

function read() {
  const { store, audio, audioStatus } = window.listeningQA();
  const el = audio.audio;
  const state = store.getPlaybackState();
  const track = Number(state.currentId?.slice(-4));
  return { at: Date.now(), track, version: state.playbackVersion, room: !!state.joinedRoomId,
    matches: audio._currentId === state.currentId && audioStatus.currentId === state.currentId
      && !!el.currentSrc && el.currentSrc === audio._url,
    title: document.querySelector('.ms-mini-meta strong')?.textContent === '连续播放 ' + (track + 1),
    connected: state.connected, playing: state.playing, paused: el.paused, hidden: document.hidden,
    actual: el.currentTime, target: store.getExpectedPosition(), rate: el.playbackRate,
    output: !el.muted && el.volume > 0, ready: el.readyState, seeking: el.seeking };
}

function visibility(hidden) {
  if (hidden) {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
  } else {
    delete document.hidden;
    delete document.visibilityState;
  }
  document.dispatchEvent(new Event('visibilitychange'));
}

async function disturb(row, host, guest) {
  const { mode } = row;
  row.began = Date.now();
  if (mode === 'busy') {
    // Leave the native decoder running and block only this test page.
    await guest.evaluate(() => {
      const end = performance.now() + 1700;
      while (performance.now() < end) { /* deterministic scheduling gap */ }
    });
  } else {
    await guest.evaluate(visibility, true);
    await wait(300);
    await guest.context().setOffline(true);
    await wait(650);
    row.offline = await guest.evaluate(read);
    assert.ok(row.offline.hidden && !row.offline.connected);
    if (mode === 'pause') await host.evaluate(() => window.listeningQA().store.togglePlay().then(() => null));
    if (mode === 'seek') await host.evaluate(() => window.listeningQA().store.seek(31).then(() => null));
    if (mode === 'vote') await host.evaluate(() => window.listeningQA().store.voteSkip().then(() => null));
    await wait(1250);
    row.during = await host.evaluate(read);
    await guest.context().setOffline(false);
    row.available = Date.now();
    await wait(600);
    await guest.evaluate(visibility, false);
  }
  row.foreground = Date.now();
  row.available ??= row.foreground;
}

function check(row, tracks) {
  const stopped = row.mode === 'pause';
  const changed = row.mode === 'vote';
  const same = row.mode === 'busy' || row.mode === 'hold';
  const expected = row.first[0].track + Number(changed);
  const settled = pair => pair.every(q => q.room && q.connected && q.matches && q.title && q.track === expected
    && !q.hidden && !q.seeking && q.playing === !stopped && q.paused === stopped
    && (stopped || (q.output && q.ready >= 3)) && (row.mode !== 'seek' || q.actual >= 31))
    && pair[0].version === pair[1].version;
  const correct = row.samples.findIndex((pair, i) => i > 0 && settled(pair) && settled(row.samples[i - 1])
    && pair.every((q, n) => stopped || q.actual - row.samples[i - 1][n].actual > .02));
  assert.ok(correct >= 0, 'no two matching samples');
  row.confirmedMs = row.samples[correct][1].at - row.available;
  const last = row.samples.slice(-15);
  assert.ok(last.length === 15 && last.every(settled), 'state regressed after recovery');
  assert.equal(last[0][0].version === row.first[0].version, same);
  assert.deepEqual(row.queues[0], row.queues[1]);
  assert.deepEqual(row.queues[0], tracks.slice(changed ? 2 : 1, 3).map(t => t.id));
  assert.equal(row.writes.filter(x => x.side === 1).length, 0, 'listener wrote a shared command');
  assert.deepEqual(row.writes.map(w => w.action), same ? [] : [row.mode]);
  const after = row.logs.map(log => log.filter(s => s.at >= row.began));
  row.extraCorrections = after.map(log => log.filter(x => x.event === 'drift-correction' && x.code !== 'playback-intent').length);
  if (same) {
    for (const pair of row.samples) assert.ok(pair.every(q => !q.paused && q.track === expected));
    assert.ok(after.every(log => log.every(x => x.event !== 'media-pause')));
  }
  assert.deepEqual(row.extraCorrections, [0, 0]);
  for (const side of [0, 1]) {
    const growth = last.at(-1)[side].actual - last[0][side].actual;
    assert.ok(stopped ? Math.abs(growth) < .01 : growth > .9);
  }
  assert.equal(row.errors.length, 0);
}

async function run(round, mode) {
  const lab = await fixture({ source, duration, encoding, count: 4 });
  const pages = [];
  const row = { round, mode, engine, codec, versions: browsers.map(b => b.version()), passed: false,
    samples: [], writes: [], errors: [] };
  try {
    for (const [side, material] of ['classic', 'glass'].entries()) {
      const page = await lab.open(browsers[side] || browsers[0], '前台复验' + side, material);
      pages.push(page);
      page.on('pageerror', e => row.errors.push(e.name));
      page.on('request', req => {
        if (!row.began || req.method() !== 'POST' || new URL(req.url()).pathname !== '/api/room') return;
        const action = req.postDataJSON().action;
        if (['play', 'pause', 'vote', 'seek', 'ended', 'select'].includes(action)) row.writes.push({ side, action, at: Date.now() });
      });
    }
    const [host, guest] = pages;
    const both = fn => Promise.all(pages.map(p => p.evaluate(fn)));
    await joinPair(host, guest);
    await queue(host, 3);
    await both(watch);
    await start(host);
    await Promise.all(pages.map(p => playing(p)));
    if (mode === 'vote') await guest.evaluate(() => window.listeningQA().store.voteSkip().then(() => null));
    await wait(5800);
    row.first = await both(read);
    assert.ok(row.first.every(s => s.track === 0 && s.matches && s.room && s.actual > 3 && !s.paused));
    await disturb(row, host, guest);
    const deadline = performance.now() + 7200;
    do {
      row.samples.push(await both(read));
      await wait(115);
    } while (performance.now() < deadline);
    row.logs = await both(() => window.observationLog);
    row.queues = await both(() => window.listeningQA().store.getState().queue);
    check(row, lab.tracks);
    row.passed = true;
  } catch (err) {
    row.error = err.name;
    row.line = err.stack?.split('\n').find(line => line.includes('verify-playback-page-gaps.mjs:'))?.split(':').slice(-2).join(':');
    process.exitCode = 1;
  } finally {
    await Promise.all(pages.map(p => p.context().close()));
    await lab.app.close();
    await writeFile(join(output, round + '-' + mode + '.json'), JSON.stringify(row, null, 2) + '\n', { flag: 'wx' });
    console.log(round, mode, row.passed, row.confirmedMs, row.extraCorrections, row.error || '', row.line || '');
  }
}

try {
  browsers.push(await browserFor(engine === 'mixed' ? 'chromium' : engine));
  if (engine === 'mixed') browsers.push(await browserFor('webkit'));
  for (let i = 1; i <= +repeats; i++) {
    for (const mode of ['busy', 'hold', 'seek', 'pause', 'vote']) await run(i, mode);
  }
} finally {
  await Promise.all(browsers.map(b => b.close()));
}
