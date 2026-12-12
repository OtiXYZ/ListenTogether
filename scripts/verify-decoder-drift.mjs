/**
 * node scripts/verify-decoder-drift.mjs <checkout> <result.json> [webkit|chromium|mixed] [runs]
 * macOS afconvert generates AAC from the same 220 Hz fixture. No online audio.
 * Both clients join with the real UI. Make one seek through the room client,
 * then verify the two decoder clocks, absolute lag and correction events.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { browserFor, createWave, fixture, joinPair, playing, queue, start } from './qa/listening-fixture.mjs';

const [source, output, engine = 'webkit', repeats = '1'] = process.argv.slice(2);
assert.ok(source && output && ['chromium', 'webkit', 'mixed'].includes(engine));
assert.ok(Number.isSafeInteger(+repeats) && +repeats > 0);
const duration = 75;
const work = await mkdtemp(join(tmpdir(), 'tongpin-tone-'));
async function encodings() {
  const wav = createWave(duration, 220, 44100);
  await writeFile(join(work, 'tone.wav'), wav);
  execFileSync('/usr/bin/afconvert', ['-f', 'm4af', '-d', 'aac', join(work, 'tone.wav'), join(work, 'tone.m4a')]);
  const aac = await readFile(join(work, 'tone.m4a'));
  return [
    { name: '8000.wav', bytes: createWave(duration, 220), format: 'WAV', mime: 'audio/wav', bitrate: 128000 },
    { name: '44100.wav', bytes: wav, format: 'WAV', mime: 'audio/wav', bitrate: 705600 },
    { name: '44100.m4a', bytes: aac, format: 'AAC', mime: 'audio/mp4', bitrate: Math.round(aac.length * 8 / duration) },
  ];
}

function trace() {
  const { audio, store } = window.listeningQA();
  const record = audio._reportDiagnostic.bind(audio);
  const log = window.driftLog = [];
  audio._reportDiagnostic = (event, data) => {
    if (['drift-correction', 'media-seeking', 'media-waiting', 'media-pause', 'media-ended'].includes(event)) {
      log.push({ event, time: Date.now(), position: audio.currentTime, target: store.getExpectedPosition(),
        action: data?.action, reason: data?.code });
    }
    return record(event, data);
  };
}

function sample() {
  const { audio, store } = window.listeningQA();
  const a = audio.audio;
  const state = store.getPlaybackState();
  return { actual: a.currentTime, target: store.getExpectedPosition(), at: performance.timeOrigin + performance.now(),
    ready: a.readyState, paused: a.paused, seeking: a.seeking, rate: a.playbackRate, connected: state.connected,
    version: state.playbackVersion, matches: !!a.currentSrc && a.currentSrc === audio._url && audio._currentId === state.currentId };
}

function distribution(ms) {
  const sorted = ms.map(Math.round).sort((a, b) => a - b);
  return { samples: ms.length, p95: sorted[Math.ceil(.95 * ms.length) - 1] ?? null, max: sorted.at(-1) ?? null };
}

function summarize(row) {
  const moving = (v, prev) => prev && !v.seeking && !v.paused && v.ready >= 3 && v.version === prev.version &&
    v.connected && v.matches && v.actual > prev.actual + .01;
  const steady = row.data.filter(([a]) => a.at > row.commandAt + 3000);
  const valid = steady.filter(([a,b], i) => a.version === b.version && moving(a, steady[i-1]?.[0]) && moving(b, steady[i-1]?.[1]));
  row.sides = row.logs.map((log, i) => ({
    autoSeeks: log.filter(r => r.event === 'drift-correction' && r.action === 'seek' && r.reason !== 'playback-intent').length,
    intentSeeks: log.filter(r => r.event === 'drift-correction' && r.reason === 'playback-intent').length,
    rateChanges: log.filter(r => r.event === 'drift-correction' && r.action === 'rate').length,
    pauses: log.filter(r => r.event === 'media-pause').length,
    lagMs: distribution(steady.map(pair => Math.abs(pair[i].target - pair[i].actual) * 1000)),
  }));
  row.differenceMs = distribution(valid.map(([a,b]) => Math.abs(1000 * (a.actual - b.actual) + b.at - a.at)));
  row.invalidSamples = steady.filter(pair => pair.some(v => !v.connected || !v.matches || v.paused || v.ready < 3 || v.actual < 30)).length;
  // Log offsets separately. A short paired clock difference does not imply
  // either client is close to the server, or that the device is audible.
  row.ok = !row.invalidSamples && valid.length > 60 && row.sides.every(s => !s.pauses && s.intentSeeks >= 1 && s.autoSeeks <= 1);
}

const results = [];
const browsers = [];
try {
  const media = await encodings();
  const first = await browserFor(engine === 'mixed' ? 'chromium' : engine);
  browsers.push(first);
  if (engine === 'mixed') browsers.push(await browserFor('webkit'));
  for (let run = 1; run <= +repeats; run++) for (const encoding of media) {
    const lab = await fixture({ source, duration, count: 3, encoding });
    const pages = [];
    const row = { run, file: encoding.name, engine, versions: browsers.map(b => b.version()), data: [], ok: false };
    results.push(row);
    try {
      const host = await lab.open(first, '计时甲', 'classic');
      pages.push(host);
      const guest = await lab.open(browsers.at(-1), '计时乙', 'glass');
      pages.push(guest);
      await joinPair(host, guest);
      await queue(host, 2);
      await Promise.all(pages.map(page => page.evaluate(trace)));
      await start(host);
      await Promise.all(pages.map(page => playing(page)));
      const begin = performance.now();
      do {
        if (!row.commandAt && performance.now() - begin >= 9500) {
          row.commandAt = Date.now();
          await host.evaluate(async () => { await window.listeningQA().store.seek(31); });
        }
        row.data.push(await Promise.all(pages.map(p => p.evaluate(sample))));
        await wait(175);
      } while (performance.now() - begin < 33000);
      row.logs = await Promise.all(pages.map(p => p.evaluate(() => window.driftLog)));
      summarize(row);
      console.log(run, row.file, row.ok, row.sides.map(s => [s.autoSeeks, s.lagMs.p95]), row.differenceMs);
    } catch (err) {
      row.error = err.name;
      console.error(run, row.file, err.name);
    } finally {
      await writeFile(output, JSON.stringify(results, null, 2) + '\n');
      await Promise.all(pages.map(p => p.context().close()));
      await lab.app.close();
    }
  }
} finally {
  await Promise.all(browsers.map(b => b.close()));
  await rm(work, { recursive: true, force: true });
}
if (results.some(r => !r.ok)) process.exitCode = 1;
