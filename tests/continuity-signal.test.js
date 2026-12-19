import test from 'node:test';
import assert from 'node:assert/strict';
import { newSignal, observeSignal, signalPassed } from '../scripts/qa/continuity-signal.mjs';

function exercise(edit = () => {}, seconds = 8, tracks = ['a']) {
  const stats = newSignal(48000);
  const sample = { state: 'running', error: false, rows: Array.from({ length: 80 }, (_, i) => ({
    end: 4800 * (i + 1), time: i * 100, delay: 10, rms: .002, hz: 220, track: 'a',
  })) };
  edit(sample);
  observeSignal(stats, sample, 8, new Map([['a', 220], ['b', 262]]));
  return { stats, pass: signalPassed(stats, seconds, tracks) };
}

test('tone probe reports a silent or wrong source even with moving clocks', () => {
  assert.ok(exercise().pass);
  const quiet = exercise(s => { s.rows[30].rms = 0; });
  assert.equal(quiet.pass, false);
  assert.equal(quiet.stats.firstFailure.time, 3000);
  assert.equal(quiet.stats.quiet, 1);
  const wrong = exercise(s => { s.rows[30].hz = 262; });
  assert.equal(wrong.pass, false);
  assert.equal(wrong.stats.mismatch, 1);
  assert.equal(exercise(undefined, 8, ['a', 'b']).pass, false);
});

test('tone probe retains boundary silence and rejects gaps in observation', () => {
  const boundary = exercise(s => { for (const row of s.rows.slice(0, 4)) row.rms = 0; });
  assert.ok(boundary.pass);
  assert.equal(boundary.stats.quietRuns[0].count, 4);
  assert.equal(exercise(s => s.rows.splice(10, 1)).pass, false);
  assert.equal(exercise(s => { s.state = 'suspended'; }).pass, false);
  assert.equal(exercise(s => { s.error = true; }).pass, false);
  assert.equal(exercise(s => { s.rows[30].delay = 500; }).pass, false);
  assert.equal(exercise(undefined, 16).pass, false);
  assert.equal(exercise(s => {
    for (const row of s.rows.slice(0, 21)) { row.rms = 0; row.aligning = true; }
  }).pass, false);
});
