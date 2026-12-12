// node scripts/summarize-listening-replays.mjs <output.json> <replay-dir> [...]
// Reads the existing two-lane verify-weak-playback and recovery receipts. No network.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { moving, pairedPlayback } from './qa/replay-motion.mjs';

const [output, ...roots] = process.argv.slice(2);
assert.ok(output && roots.length);
const read = async file => JSON.parse(await readFile(file, 'utf8'));
const stats = values => {
  const a = values.filter(Number.isFinite).toSorted((a, b) => a - b);
  const percentile = p => a.length ? Math.round(a[Math.ceil(a.length * p) - 1]) : null;
  return { n: a.length, p50: percentile(.50), p95: percentile(.95), max: percentile(1) };
};
const elapsed = rows => ({ n: rows.length, ms: rows.reduce((total, x) => total + x.ms, 0) });

function analyze(fixture, lane, file, group) {
  const times = Object.fromEntries(fixture.events.map(({ name, at }) => [name, at]));
  const from = times.normal;
  const end = times['explicit-shared-pause'];
  const restored = times.restored;
  const gap = times['media-gap'];
  const steady = times['normal-steady'];
  assert.ok(from < gap && gap < steady && steady < restored && restored < end);
  const row = (s, role) => s.rows.find(x => x.key === lane + ':' + role);
  const series = role => fixture.samples.map(s => row(s, role));
  const affected = series('test'), peer = series('peer');
  const test = fixture.cases[lane + ':test'];
  const drift = [], steadyDrift = [];
  let wrongTrack = 0;
  for (let i = 1; i < affected.length; i++) {
    const a = affected[i], b = peer[i];
    if (a.t >= end || a.t < from) continue;
    if (a.track && b.track && a.track !== b.track) wrongTrack++;
    if (!moving(affected[i - 1], a) || !moving(peer[i - 1], b)
      || a.track !== b.track || a.version !== b.version) continue;
    const d = Math.abs(a.p - b.p) * 1000;
    drift.push(d);
    if (a.t >= steady && a.t < times['long-disconnect']) steadyDrift.push(d);
  }
  // Upper bound: two successive advancing observations after the fault is removed.
  // A single jump to the current server position cannot prove the clock restarted.
  function advancingAfter(t, until) {
    for (let i = 1; i < affected.length; i++) {
      const a = affected[i - 1], b = affected[i];
      if (b.t >= until) break;
      if (a.t >= t && moving(a, b) && b.p - a.p < (b.t - a.t) * .0015 + .04) return b.t - t;
    }
    return null;
  }

  function interruptions(role) {
    const c = fixture.cases[lane + ':' + role];
    const events = c.media.filter(e => e.t < end);
    const start = events.find(e => e.kind === 'playing');
    const episodes = [];
    let wait;
    // A waiting event can be followed by a pause, more waits and one playing.
    // Count that as one interval. A non-playing tail is explicitly censored.
    const finish = (t, censored = false) => {
      if (!wait) return;
      const at = wait.at;
      const ms = t - at;
      const kind = at >= times['long-disconnect'] && at < restored ? 'outage'
        : wait.paused ? 'otherPause' : at >= gap && at < times['media-restored'] ? 'mediaGap'
        : role === 'test' && /^(media|mixed)/.test(lane) && at < steady ? 'limited' : 'otherWait';
      episodes.push({ atMs: at - from, kind, ms, paused: wait.paused, censored });
      wait = null;
    };
    for (const event of events) {
      if (!start || event.t <= start.t) continue;
      if (event.kind === 'playing') finish(event.t);
      else if (event.kind === 'pause' || event.kind === 'waiting') {
        wait ??= { at: event.t, paused: false };
        if (event.kind === 'pause') wait.paused = true;
      }
    }
    finish(end, true);
    const diag = c.diagnostic.filter(d => d.t < end);
    const by = fn => elapsed(episodes.filter(fn));
    return {
      firstPlayingMs: start ? start.t - from : null,
      pauses: by(x => x.paused), necessaryOutage: by(x => x.kind === 'outage'),
      otherPauses: by(x => x.kind === 'otherPause'), waits: by(x => !x.paused && x.ms >= 100),
      injectedGapWait: by(x => x.kind === 'mediaGap' && x.ms >= 100),
      sub100msWaits: by(x => !x.paused && x.ms < 100),
      seekEvents: events.filter(e => e.kind === 'seeking').length,
      hardAlignments: diag.filter(e => e.event === 'drift-correction' && e.action === 'seek').length,
      reloads: Math.max(0, diag.filter(e => e.event === 'source-load').length - 1),
      alternateRequests: diag.filter(e => e.event === 'alternate-source-load').length,
      recoveries: diag.filter(e => e.event === 'source-recovery' && e.action !== 'restored').map(e => e.action),
      networkErrors: diag.filter(e => e.event === 'http-result' && e.code === 'NETWORK_ERROR').length,
      writes: fixture.server.counts[lane + ':' + role]?.writes,
      episodes,
    };
  }

  const listener = interruptions('test');
  const rewound = affected.findLast(a => a.track && a.t >= times['explicit-new-track']);
  const peerEnd = peer.findLast(b => b.track && b.t >= times['explicit-new-track']);
  const original = affected.find(a => a.track)?.track;
  return {
    group, file, lane, samples: affected.length, playback: pairedPlayback(fixture, lane),
    driftMs: stats(drift), steadyDriftMs: stats(steadyDrift),
    mediaBackMs: advancingAfter(times['media-restored'], steady),
    syncBackMs: advancingAfter(restored, end),
    wrongTrack, sharedPause: fixture.sharedPauseObserved,
    sharedNewTrack: !!rewound && rewound.track !== original && rewound.track === peerEnd?.track,
    jitterSamples: fixture.server.wireSamples[lane + ':test']?.length ?? 0,
    listener, peer: interruptions('peer'), other: interruptions('other'),
    idleStarted: series('solo').some(e => e.p > .01),
    startupResolves: test.diagnostic.filter(e => e.event === 'source-load' && e.t < times['media-gap']).length,
    timeBase: { mediaGapMs: times['media-restored'] - gap, disconnectMs: restored - times['long-disconnect'] },
  };
}

const report = { entries: [], lanes: {}, recovery: [] };
for (const root of roots) {
  const group = basename(root);
  // A media origin comparison may have been recorded independently of
  // provider recovery. Do not attribute unrelated attempts to this run.
  if (process.env.TONGPIN_NETWORK_ONLY !== '1') {
    const recovery = await read(join(root, 'recovery.json'));
    report.recovery.push({ group, faults: recovery.faults, sources: recovery.sources, controls: recovery.controls,
      driftMs: recovery.drift, startupMs: recovery.startupMs });
  }
  for (const file of ['control', 'media', 'mixed']) {
    const data = await read(join(root, file + '.json'));
    for (const mode of ['on', 'off']) {
      const lane = file + '-' + mode;
      report.entries.push(analyze(data, lane, file, group));
    }
  }
}
for (const lane of new Set(report.entries.map(r => r.lane))) {
  const runs = report.entries.filter(r => r.lane === lane);
  const sum = fn => runs.reduce((n, r) => n + fn(r), 0);
  const summarize = fn => ({ n: sum(r => fn(r).n), ms: sum(r => fn(r).ms) });
  report.lanes[lane] = {
    runs: runs.length, samples: sum(r => r.samples), driftN: sum(r => r.driftMs.n),
    p95ByRun: runs.map(r => r.driftMs.p95), steadyP95ByRun: runs.map(r => r.steadyDriftMs.p95),
    startupMs: runs.map(r => r.listener.firstPlayingMs),
    necessaryOutage: summarize(r => r.listener.necessaryOutage), otherPauses: summarize(r => r.listener.otherPauses),
    waits: summarize(r => r.listener.waits), injectedGapWait: summarize(r => r.listener.injectedGapWait),
    seekEvents: sum(r => r.listener.seekEvents), hardAlignments: sum(r => r.listener.hardAlignments),
    reloads: sum(r => r.listener.reloads), alternateRequests: sum(r => r.listener.alternateRequests),
    syncBackMs: stats(runs.map(r => r.syncBackMs)), mediaBackMs: stats(runs.map(r => r.mediaBackMs)),
    peerPauses: summarize(r => r.peer.pauses), otherRoomPauses: summarize(r => r.other.pauses),
    peerWaits: summarize(r => r.peer.waits), otherRoomWaits: summarize(r => r.other.waits),
    wrongTracks: sum(r => r.wrongTrack), writes: sum(r => r.listener.writes + r.peer.writes + r.other.writes),
    unexpectedStarts: sum(r => Number(r.idleStarted)),
    validPlayback: runs.every(r => r.playback.valid && r.driftMs.n > 0),
    controlsPassed: runs.every(r => r.sharedPause && r.sharedNewTrack),
  };
}
await writeFile(output, JSON.stringify(report, null, 2) + '\n');
for (const [lane, r] of Object.entries(report.lanes)) console.log(lane, r.samples, r.p95ByRun, r.waits, r.otherPauses, r.reloads);
assert.ok(Object.values(report.lanes).every(r => r.validPlayback), 'Missing paired playback samples. Inspect entries[].playback.');

