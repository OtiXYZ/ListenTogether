// Called by verify-android-room.mjs. Only an isolated, unlocked emulator.
// After the first track starts, observe clocks and service state without
// sending playback commands. The screen-off time excludes setup and wake.
import assert from 'node:assert/strict';
import { appendFile, writeFile } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { joinPair, queue, start } from './listening-fixture.mjs';
import { matchTransitions } from './android-transitions.mjs';

export async function verifyScreenOff({ seconds, scope, file, result, save, device, host, sample,
  events, awake, service, foreground, lock, wake, check, setPhase }) {
  const room = scope === 'room';
  const peers = room ? [device, host] : [device];
  const roles = room ? ['device', 'host'] : ['device'];
  if (room) await joinPair(host, device);
  const owner = room ? host : device;
  await queue(owner, 12, 'netease');
  await start(owner);
  await Promise.all(peers.map(page => page.waitForFunction(() => {
    const a = document.querySelector('#client-audio');
    return a && a.currentTime > .5 && !a.paused && a.readyState >= 3 && Number.isFinite(a.duration);
  })));
  const trackSeconds = Math.round(await device.evaluate(() => document.querySelector('#client-audio').duration));
  assert.ok(seconds + 8 < 12 * trackSeconds, 'Use longer tracks for this test');
  const onDisk = file + '.frames.jsonl';
  await writeFile(onDisk, '');
  const report = result.screenOff = { scope, seconds, trackSeconds, sides: {}, service: [], samples: 0,
    elapsedMs: 0, started: null, missing: [], pair: null };
  const offsets = [];
  const marks = roles.map(key => {
    report.sides[key] = { tracks: [], transitions: [], disconnected: 0, handoff: 0, wrongScope: 0,
      wrongOutput: 0, wrongQueue: 0, visible: 0, continuations: [], stalls: [], maxWithoutProgress: 0 };
    return { current: null, last: null, position: null, advance: 0, stall: false };
  });
  const queued = Array.from({ length: 12 }, (_, i) => i + 1);
  const active = s => s.connected && s.online && s.intended && !s.muted && !s.seeking && !s.paused && s.ready >= 3;
  function observe(s, i, t) {
    const side = report.sides[roles[i]], c = marks[i];
    if (i === 0 && !s.hidden) side.visible++;
    if (!s.connected || !s.online) side.disconnected++;
    if (s.handoff) side.handoff++;
    if (s.scope !== scope || s.room !== room || (room && s.members !== 2)) side.wrongScope++;
    // During an asynchronous swap the server knows the next id before the
    // player has decoded its first frame. Count stable mismatches separately.
    if (active(s) && s.t > 950 && s.t < trackSeconds * 1000 - 400 && (!s.sourceOk || !s.titleOk)) side.wrongOutput++;
    if (s.current && JSON.stringify(s.queue) !== JSON.stringify(queued.slice(s.current))) side.wrongQueue++;
    const healthyClock = active(s) && s.sourceOk && s.titleOk && s.t > 10;
    const progressing = healthyClock && (s.current !== c.current || s.t > c.position + 20);
    if (progressing && c.current !== s.current) {
      side.tracks.push(s.current);
      side.transitions.push({ at: t, current: s.current, version: s.version, t: s.t });
    }
    const delay = t - c.advance;
    side.maxWithoutProgress = Math.max(side.maxWithoutProgress, delay);
    if (delay > 2000 && !c.stall) {
      side.stalls.push({ at: c.advance, current: c.current, until: t });
      c.stall = true;
    }
    if (c.stall) side.stalls.at(-1).until = t;
    const moving = progressing && c.last && s.current === c.current && c.last.version === s.version
      && active(c.last) && Math.abs(s.t - c.last.t - (s.at - c.last.at)) < 95;
    if (progressing) {
      c.position = s.t;
      c.current = s.current;
      c.advance = t;
      c.stall = false;
    }
    c.last = s;
    return moving;
  }
  setPhase('lock');
  await lock();
  assert.ok(!awake() && service(), 'The QA app must be playing in its foreground service');
  const historyStart = await Promise.all(peers.map(async p => (await events(p)).length));
  const begun = performance.now();
  report.started = Date.now();
  setPhase('screen-off');
  let nextService = 0;
  let nextSave = 0;
  while (true) {
    const before = performance.now();
    const sides = await Promise.all(peers.map(sample));
    const elapsed = Math.round(performance.now() - begun);
    const cost = Math.round(performance.now() - before);
    if (elapsed - report.elapsedMs > 2000) report.missing.push([report.elapsedMs, elapsed]);
    const moving = sides.map((s, i) => observe(s, i, elapsed));
    report.samples++;
    report.elapsedMs = elapsed;
    const [a, b] = sides;
    if (room && moving.every(Boolean) && cost <= 80 && a.current === b.current && a.version === b.version) {
      offsets.push(Math.abs(a.t - b.t));
    }
    await appendFile(onDisk, JSON.stringify({ elapsed, cost, sides }) + '\n');
    if (elapsed >= nextService || elapsed >= seconds * 1000) {
      report.service.push({ elapsed, awake: awake(), foreground: service() });
      nextService = elapsed + 15000;
    }
    if (elapsed >= nextSave) {
      await save();
      nextSave = elapsed + 10000;
    }
    if (elapsed >= seconds * 1000) {
      // A deadline can land after the committed change but before the new
      // decoder has advanced. Keep sampling the same locked session for up
      // to five seconds. Count the full measured time, including any stall.
      const settled = sides.every(s => active(s) && s.t >= 250 && s.t < trackSeconds * 1000 - 1000 &&
        s.current === a.current && s.version === a.version);
      if (settled || elapsed >= seconds * 1000 + 5000) {
        check('finished on a progressing track', settled);
        break;
      }
    }
    await wait(450);
  }
  if (room) {
    offsets.sort((a, b) => a - b);
    report.pair = { n: offsets.length, p95Ms: offsets[Math.ceil(offsets.length * .95) - 1], maxMs: offsets.at(-1) };
    check('shared time samples', offsets.length >= seconds);
  }
  const expected = Math.floor(seconds / (trackSeconds + 2));
  check('no measurement gap over two seconds', report.missing.length === 0);
  check('asleep and foreground service', report.service.every(x => !x.awake && x.foreground));
  for (const [i, key] of roles.entries()) {
    const side = report.sides[key];
    const history = (await events(peers[i])).slice(historyStart[i]);
    const plays = history.filter(r => r.type === 'playing');
    const ends = history.filter(r => r.type === 'ended');
    side.ended = ends.length;
    side.playing = plays.length;
    side.earlyPause = history.filter(r => r.type === 'pause' && r.t > 200 && r.t < trackSeconds * 1000 - 350);
    side.errors = history.filter(r => r.type === 'error');
    side.offline = history.filter(r => r.type === 'offline');
    for (const end of ends) {
      const next = plays.find(x => x.at >= end.at && x.version !== end.version);
      if (next) side.continuations.push(next.at - end.at);
    }
    check(key + ' playback stayed in scope', !(side.wrongScope + side.visible + side.disconnected + side.handoff + side.offline.length));
    check(key + ' clocks kept moving', !(side.stalls.length + side.earlyPause.length + side.errors.length));
    check(key + ' queue, source, title', !side.wrongQueue && !side.wrongOutput);
    check(key + ' ordered automatic transitions', side.tracks.length >= 1 + expected
      && side.tracks.every((t, i) => t === i + 1)
      && side.transitions.every((s, i, list) => !i || s.version === list[i - 1].version + 1));
  }
  // The server can reconcile a shared song at its deadline before either
  // decoder sends ended. Count every committed change against both clients.
  const ends = result.writes.filter(w => w.label === 'screen-off' && w.kind === 'ended');
  report.endedRequests = { count: ends.length, expected, met: ends.length >= expected };
  const proof = await fetch('http://127.0.0.1:45201/audit-advances', { signal: AbortSignal.timeout(5000) });
  assert.equal(proof.status, 200);
  report.advances = matchTransitions(await proof.json(), report, ends);
  check('each automatic update has a matching committed transition', report.advances.ok &&
    report.advances.commits.length >= expected && (room || report.endedRequests.met));
  check('no manual playback writes', !result.writes.some(w => w.label !== 'setup' && w.kind !== 'ended'));
  setPhase('return');
  wake();
  await wait(2200);
  report.wake = await Promise.all(peers.map(sample));
  await wait(1400);
  report.resumed = await Promise.all(peers.map(sample));
  check('return without losing the session', foreground() && awake() && !report.resumed[0].hidden
    && report.resumed.every((s, i) => active(s) && s.titleOk && s.sourceOk && s.scope === scope
      && (s.t - report.wake[i].t > 450 || s.current === report.wake[i].current + 1)));
  await save();
}
