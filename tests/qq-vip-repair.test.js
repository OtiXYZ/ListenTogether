import assert from 'node:assert/strict';
import test from 'node:test';
import { QQCollectionBadges } from '../public/vip-badges.js';
import { CATALOG, RoomClient } from '../public/room-client.js';

const row = (id, marked = false) => ({
  dataset: { msTrackId: id }, isConnected: true, badges: Number(marked),
  querySelector(selector) {
    if (selector === '.vip-badge') return this.badges;
    assert.equal(selector, '.ms-track-copy strong');
    return { insertAdjacentHTML: (position, markup) => {
      assert.equal(position, 'beforeend');
      assert.match(markup, /vip-badge-qq/);
      this.badges++;
    } };
  },
});
const list = rows => ({ querySelectorAll: () => rows });
const flush = () => new Promise(resolve => setImmediate(resolve));

test('a saved list with one of three VIP badges fills only the missing visible labels, in one request', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ids = ['qq:0008rnAh3oSbcW', 'qq:003qMC8008jjsf', 'qq:001JDpFf3n8gui', 'qq:003kQ9MH3qpikS'];
  const calls = [];
  const repair = new QQCollectionBadges(async batch => {
    calls.push(batch);
    return batch.toReversed().map(id => ({ id, vip: id !== ids[3] }));
  });
  t.after(() => repair.destroy());
  const rows = ids.map((id, i) => row(id, i === 2));
  const show = async rows => {
    repair.observe(list(rows));
    t.mock.timers.tick(100);
    await flush();
    t.mock.timers.tick(100);
  };
  await show(rows);
  assert.deepEqual(calls, [[ids[0], ids[1], ids[3]]]);
  assert.deepEqual(rows.map(row => row.badges), [1, 1, 1, 0]);
  const replacement = row(ids[0]);
  await show([replacement, ...rows]);
  assert.equal(replacement.badges, 1);
  assert.deepEqual(rows.map(row => row.badges), [1, 1, 1, 0]);
  assert.equal(calls.length, 1);
});

test('a superseded row or destroyed shell cannot receive a late QQ label', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const first = row('qq:0008rnAh3oSbcW');
  const second = row('qq:003qMC8008jjsf');
  let release;
  const repair = new QQCollectionBadges(ids => new Promise(resolve => { release = () => resolve([{ id: ids[0], vip: true }]); }));
  repair.observe(list([first]));
  t.mock.timers.tick(100);
  repair.observe(list([second]));
  release();
  await flush();
  t.mock.timers.tick(100);
  repair.destroy();
  release();
  await flush();
  assert.equal(first.badges + second.badges, 0);
});

test('a stale room entry cannot erase an exact QQ search badge or change another version', () => {
  const track = { id: 'qq:0008rnAh3oSbcW', platform: 'qq', vip: true };
  const client = new RoomClient({ storage: null, diagnostics: null });
  try {
    client._searchTracks.set(track.id, track);
    client._room.current = { ...track, vip: false };
    client._library.history.push({ ...track, id: 'qq:004MYuEK4QvMat', vip: false });
    client._rebuildCatalog();
    assert.deepEqual(CATALOG.map(t => t.vip), [true, false]);
  } finally { client.disconnect(); }
});

test('confirmed badges survive rebuilding the catalog for a room update and stay scoped to the exact MID', async () => {
  const stale = { id: 'qq:0008rnAh3oSbcW', platform: 'qq', vip: false };
  const other = { ...stale, id: 'qq:004MYuEK4QvMat' };
  const client = new RoomClient({ storage: null, diagnostics: null });
  try {
    client._library = { playlists: [{ tracks: [{ ...stale }, { ...other }] }], history: [{ ...stale }], favorites: [{ ...stale }] };
    client._rebuildCatalog();
    assert.equal(CATALOG[0].vip, false);
    client._request = async () => ({ tracks: [{ id: stale.id, vip: true }, { id: other.id, vip: true }] });
    await client.readQQBadges([stale.id]);
    client._rebuildCatalog();
    assert.deepEqual(CATALOG.map(t => t.vip), [true, false]);
    assert.equal(client._library.favorites[0].vip, true);
    assert.equal(client._library.history[0].vip, true);
    assert.deepEqual(client._library.playlists[0].tracks.map(t => t.vip), [true, false]);
  } finally { client.disconnect(); }
});
