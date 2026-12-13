import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkerDatabase } from '../server/local-db.js';
import { matchTransitions, observeTransitions } from '../scripts/qa/android-transitions.mjs';

const frames = () => ({ transitions: [{ current: 1, version: 2 }, { current: 2, version: 3 }] });
const shared = { scope: 'room', sides: { device: frames(), host: frames() }, trackSeconds: 325 };
const record = {
  scope: 'room', previous: 1, current: 2, priorVersion: 2, version: 3, playing: 1,
  duration: 325, dueMs: 326000, changedMs: 326014, remaining: 10,
};
const end = { key: 'device', track: 1, version: 2 };

test('isolated Android fixture captures the committed advance, excluding rolled back and stale changes', async t => {
  const db = createWorkerDatabase({ dbPath: ':memory:' });
  t.after(() => db.close());
  const read = await observeTransitions(db);
  const song = id => ({ id: 'netease:' + (48100 + id), duration: 325 });
  const state = (id, at) => JSON.stringify({ current: song(id), updatedAt: at, position: 0,
    playing: id === 1, playbackVersion: id + 1, queue: Array.from({ length: 12 - id }, (_, i) => song(id + 1 + i)) });
  await db.prepare('INSERT INTO room VALUES (?, ?, ?)').bind('fixture', 1, state(1, 1000)).run();
  const move = () => db.prepare('UPDATE room SET revision=revision+1, state_json=? WHERE revision=1 AND id=?')
    .bind(state(2, 326014), 'fixture');
  await assert.rejects(db.batch([move(), db.prepare('INSERT INTO room VALUES (?, ?, ?)').bind('fixture', 1, '{}')]));
  assert.deepEqual(await read(), []);
  await move().run();
  await move().run();
  assert.deepEqual(await read(), [record]);
  await assert.rejects(observeTransitions({ path: 'persistent' }));
});

test('one shared advance may have zero or two client reports, but requires a timed commit on both timelines', () => {
  assert.ok(matchTransitions([record], shared, []).ok);
  const result = matchTransitions([record], shared, [end, { ...end, key: 'host' }]);
  assert.ok(result.ok);
  assert.deepEqual(result.commits[0].reports, ['device', 'host']);
  for (const change of [{ changedMs: 325999 }, { dueMs: null }, { priorVersion: 1 }, { previous: 2 },
    { remaining: 11 }, { duration: 320 }, { playing: 0 }, { version: 4 }, { scope: 'solo' }]) {
    assert.equal(matchTransitions([{ ...record, ...change }], shared, [end]).ok, false, JSON.stringify(change));
  }
  assert.equal(matchTransitions([record, record], shared, [end]).ok, false);
  assert.equal(matchTransitions([], shared, [end]).ok, false);
  assert.equal(matchTransitions([record], shared, [{ ...end, version: 5 }]).ok, false);
  const split = structuredClone(shared);
  split.sides.host.transitions[1].version++;
  assert.equal(matchTransitions([record], split, []).ok, false);
});

test('solo transitions still require a decoder completion for each track', () => {
  const solo = { ...shared, scope: 'solo', sides: { device: frames() } };
  const first = { ...record, scope: 'solo' };
  assert.equal(matchTransitions([first], solo, []).ok, false);
  assert.ok(matchTransitions([first], solo, [end]).ok);
});
