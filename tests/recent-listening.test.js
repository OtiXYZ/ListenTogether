import assert from 'node:assert/strict';
import test from 'node:test';
import { RecentListening } from '../public/recent-listening.js';
import { renderListeningHome } from '../public/listening-home.js';

const a = { id: 'netease:11', title: '同名', artist: '甲' };
const b = { id: 'qq:22', title: '同名', artist: '乙' };
const c = { id: 'qq:33', title: '单曲', artist: '丙' };
const playlists = [
  { id: 'edited', name: '刚编辑', tracks: [b, a] },
  { id: 'heard', name: '我的<歌单>', cover: 'original.jpg', tracks: [a, b] },
];
const state = (current = a, extra = {}) => ({
  user: { username: 'listener' }, playbackScope: 'solo', playing: true,
  currentId: current?.id, current, queue: [b.id], playlists, history: [], ...extra,
});
const playing = track => ({ state: 'playing', currentId: track.id });
const lookup = id => [a, b, c].find(item => item.id === id);
function storage() {
  const store = new Map();
  return { setItem: (key, value) => store.set(key, value), getItem: key => store.get(key) };
}
const home = (recent, extra = {}) => renderListeningHome({
  tracks: [a, c], recent, scope: 'mobile', coverLayout: true,
  icon: () => '', image: track => '<img data-art="' + track.id + '">', badge: () => '', ...extra,
});

test('no listening history keeps the original recommendation order and no invented hero', () => {
  const initial = state(null, { playing: false });
  const recent = new RecentListening(initial, storage());
  const html = home(recent.feature(initial, lookup));
  assert.doesNotMatch(html, /tg-home-feature/);
  assert.ok(html.indexOf(a.id) < html.indexOf(c.id));
});

test('chart feature reuses the existing chart entry and yields to recent playback', () => {
  const chart = /data-ms-action="home-music-section" data-ms-id="chart"/g;
  const initial = home(null, { auroraFeature: true });
  assert.match(initial, /class="resonance-chart"/);
  assert.match(initial, /<time datetime="\d{4}-\d{2}-\d{2}">/);
  assert.equal(initial.match(chart).length, 1);
  assert.doesNotMatch(initial, /listening-platform-music/);

  const connected = home(null, { auroraFeature: true, feeds: { 'qq-daily': { connected: true } } });
  assert.match(connected, /data-card-count="1"/);
  assert.match(connected, /data-platform-card="qq"/);
  assert.equal(connected.match(chart).length, 1);

  const returning = home({ trackId: a.id, title: a.title, artist: a.artist, artwork: a }, { auroraFeature: true });
  assert.match(returning, /tg-home-feature/);
  assert.match(returning, /data-ms-action="collection" data-ms-view="history"/);
  assert.match(returning, /上次听的歌/);
  assert.doesNotMatch(returning, /tg-feature-backdrop/);
  assert.doesNotMatch(returning, /resonance-chart/);
  assert.match(returning, /data-platform-card="chart"/);
  assert.equal(returning.match(chart).length, 1);
});

test('only actual local solo playback records an explicit playlist, never a similar song or an edit', () => {
  const store = storage();
  const recent = new RecentListening(state(), store);
  recent.select(state(), 'heard');
  for (const status of ['loading', 'blocked', 'error', 'ready']) {
    recent.observe(state(), { state: status, currentId: a.id });
  }
  recent.observe(state(a, { playing: false }), playing(a));
  recent.observe(state(a, { playbackScope: 'room' }), playing(a));
  recent.observe(state(a, { scopeChanging: true }), playing(a));
  recent.observe(state(), playing(c));
  assert.equal(recent.feature(state(), lookup), null);
  recent.observe(state(), playing(a));
  assert.equal(recent.feature(state(), lookup).playlistId, 'heard');
  recent.observe(state(b), playing(b));
  const reloaded = new RecentListening(state(b), store);
  const updated = state(b, { playlists: [{ ...playlists[1], name: '改名', cover: 'new.jpg', tracks: [b, a] }] });
  const card = reloaded.feature(updated, lookup);
  assert.deepEqual([card.title, card.count, card.trackId, card.artwork.cover], ['改名', 2, b.id, 'new.jpg']);
  const html = home(recent.feature(state(), lookup), { inRoom: true });
  assert.match(html, /我的&lt;歌单&gt;/);
  assert.match(html, /data-ms-action="playlist" data-ms-id="heard" data-ms-focus-track="qq:22"/);
  assert.doesNotMatch(html.split('data-home-shelf')[0], /data-ms-action="(add|play-collection|solo-play|play|continue)"/);
  const other = state(null, { user: { username: 'other' } });
  assert.equal(recent.feature(other, lookup), null);
  assert.equal(new RecentListening(other, store).feature(other, lookup), null);
});

test('manual songs can interrupt a playlist without stealing the anchor or losing its remaining queue', () => {
  const store = storage();
  const recent = new RecentListening(state(), store);
  recent.select(state(), 'heard');
  recent.observe(state(), playing(a));
  const restored = new RecentListening(state(a, { queue: [c.id, b.id] }), store);
  restored.observe(state(c), playing(c));
  assert.equal(restored.feature(state(c), lookup).trackId, a.id);
  restored.select(state(c), null, null);
  restored.observe(state(c), playing(c));
  restored.observe(state(b), playing(b));
  assert.equal(restored.feature(state(b), lookup).trackId, b.id);
  for (const list of ['history', 'favorites', null]) {
    restored.select(state(), list, list ? null : 'album');
    restored.observe(state(), playing(a));
    assert.equal(restored.feature(state(), lookup).trackId, b.id);
  }
});

test('removed or empty playlist falls back to the paused player or the exact history row', () => {
  const recent = new RecentListening(state(), storage());
  recent.select(state(), 'heard');
  recent.observe(state(), playing(a));
  const trimmed = state(a, { playlists: [{ ...playlists[1], tracks: [b] }] });
  assert.equal(recent.feature(trimmed, lookup).trackId, undefined);
  const paused = state(a, { playing: false, elapsed: 71, playlists: [] });
  const player = home(recent.feature(paused, lookup), { continuation: { track: a, elapsed: 71 } });
  assert.match(player, /data-ms-action="player" data-ms-id="netease:11"/);
  assert.match(player, /1:11/);
  const finished = state(null, { history: [b.id, a.id], playlists: [{ ...playlists[1], tracks: [] }] });
  const history = home(recent.feature(finished, lookup));
  assert.match(history, /data-ms-action="collection" data-ms-view="history" data-ms-focus-track="qq:22"/);
});

test('unavailable storage and missing playlist origin still give a usable local card', () => {
  const paused = state(a, { elapsed: 14, playing: false });
  const denied = () => { throw new Error('denied'); };
  const recent = new RecentListening(paused, { getItem: denied, setItem: denied });
  assert.equal(recent.feature(paused, lookup).player, true);
  recent.select(state(), 'heard');
  recent.observe(state(), playing(a));
  assert.equal(recent.feature(paused, lookup).playlistId, 'heard');
});
