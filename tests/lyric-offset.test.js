import test from 'node:test';
import { FoliaLyrics } from '../public/folia-lyrics.js';
import assert from 'node:assert/strict';
import { alignOffsetMs, lyricOffsetKey, lyricSeconds, lyricSeekSeconds, readLyricOffset } from '../public/lyric-offset.js';
import { currentLyricIndex, LyricsPage, parseLrc } from '../public/lyrics-page.js';

const data = { lrc: '[00:00]零点\n[00:04.20]中间\n[00:10]末行' };
const lines = parseLrc(data.lrc);

test('delay waits through zero, advance reaches the last lyric early, reverse seek matches', () => {
  const index = (audio, ms) => currentLyricIndex(lines, lyricSeconds(audio, ms));
  assert.equal(index(0, 100), -1);
  assert.equal(index(.1, 100), 0);
  assert.equal(index(4.299, 100), 0);
  assert.equal(index(4.3, 100), 1);
  assert.equal(index(4.1, -100), 1);
  assert.equal(index(9.99, 100), 1);
  assert.equal(index(9.9, -100), 2);
  assert.equal(index(10, -100), 2);
  for (const ms of [-60000, -1, 0, 1, 60000]) {
    const audio = lyricSeekSeconds(4.2, ms);
    assert.equal(lyricSeconds(audio, ms), 4.2);
    assert.equal(alignOffsetMs(audio, 4.2), ms);
  }
});

test('LRC offset remains intrinsic and user preview does not accumulate after seeking', () => {
  const rows = parseLrc('[offset:300]\n[00:02]测试');
  for (const position of [2.399, 9, 2.4, 0, 2.4]) {
    assert.equal(currentLyricIndex(rows, lyricSeconds(position, 100)), position < 2.4 ? -1 : 0);
  }
  assert.equal(alignOffsetMs(2, rows[0].time), -300);
  assert.equal(lyricSeekSeconds(rows[0].time, 100), 2.4);
  assert.equal(currentLyricIndex([], 20), -1);
  assert.equal(currentLyricIndex(parseLrc('文本'), 2), -1);
});

test('per-account track, provider, local, translation and word revisions have independent keys', () => {
  const user = { username: 'fixture' };
  const track = { id: 'track', platform: 'kugou', sourceId: '1' };
  const key = (patch, trackPatch, userPatch) => lyricOffsetKey({ ...user, ...userPatch }, { ...track, ...trackPatch }, { ...data, ...patch });
  const keys = [key(), key({}, {}, { username: 'other' }), key({}, { id: 'b' }), key({}, { platform: 'qq' }),
    key({}, { sourceId: '2' }), key({ localFile: true }), key({ lrc: data.lrc + 'x' }),
    key({ translation: '[00:04.2]B' }), key({ wordLyrics: { format: 'yrc', text: 'test' } })];
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(key(), key({ unrelated: 1 }));
  assert.doesNotMatch(key(), /fixture|零点|kugou/);
  assert.equal(lyricOffsetKey(null, track, data), null);
  assert.equal(lyricOffsetKey(user, null, data), null);
});

test('storage limits and malformed values', () => {
  for (const value of [null, 'Infinity', 'NaN', '3.5', '60001', '-60001', 'bad']) {
    assert.equal(readLyricOffset('test', { getItem: () => value }), 0);
  }
  for (const value of [-60000, 0, 10, 60000]) {
    assert.equal(readLyricOffset('test', { getItem: () => String(value) }), value);
  }
});

test('lyric seek rejects targets outside the audio duration, preserving double confirmation', () => {
  const calls = [];
  const button = { classList: { add() {}, remove() {} }, setAttribute() {}, querySelector: () => ({}) };
  const page = Object.assign(Object.create(LyricsPage.prototype), {
    lines, offset: { ms: -100 }, state: { track: { id: 'a', duration: 10 } },
    callbacks: { onSeek: time => calls.push(time) }, canSeekLyrics: () => true,
    dialog: { querySelectorAll: () => [] }, $: () => button,
  });
  page.selectLyric(0);
  assert.equal(page.pendingLyric, undefined);
  page.selectLyric(1);
  assert.deepEqual(calls, []);
  page.selectLyric(1);
  assert.deepEqual(calls, [4.1]);
  page.offset.ms = 100;
  page.selectLyric(2);
  assert.equal(page.pendingLyric, null);
  assert.equal(page.lyricTarget(null), null);
  assert.equal(page.lyricTarget(0), .1);
});

test('Folia layers, kinetic fallback and caption use one lyric clock while cover uses audio', t => {
  const previous = globalThis.document;
  globalThis.document = { hidden: false };
  t.after(() => { globalThis.document = previous; });
  const clocks = [], rendered = [], cover = [];
  const player = Object.assign(Object.create(LyricsPage.prototype), {
    dialog: { open: true, dataset: {}, style: { setProperty() {} } },
    state: { track: { id: 'fixture', duration: 10 } }, effects: { style: 'folia' },
    mode: 'lyrics', lines, kinetic: { lines, render: (...args) => rendered.push(args) },
    offset: { ms: -200, update() {} }, reducedMotion: { matches: false },
    motionCaption: { hidden: true }, beat: { stop() {} },
    folia: { tick: clock => clocks.push(clock), failed: true },
    foliaBackdrop: { tick: clock => clocks.push(clock) }, moveCover: time => cover.push(time),
  });
  const presentation = { playing: false, observed: true, elapsed: 4 };
  player.refreshEffects(presentation);
  assert.deepEqual(clocks.map(clock => clock.seconds), [4.2, 4.2]);
  assert.deepEqual(rendered[0].slice(0, 3), [4.2, 1, 10.2]);
  assert.equal(player.motionCaption.textContent, '中间');
  player.mode = 'cover';
  player.effects = { style: 'kinetic', floatCover: true };
  player.refreshEffects(presentation);
  assert.deepEqual(cover, [4]);
  assert.equal(presentation.elapsed, 4);
});

test('changing provider or account aborts a pending load and drops the previous file cache', () => {
  const make = () => ({ user: { username: 'first' }, track: { id: 'a', platform: 'one', sourceId: 'A' } });
  for (const change of [s => { s.user.username = 'second'; }, s => { s.track.sourceId = 'B'; },
    s => { s.track.platform = 'two'; }]) {
    const page = Object.assign(Object.create(LyricsPage.prototype), {
      state: make(), dialog: { open: false }, cache: new Map([['a', { localFile: true }]]),
      abort: new AbortController(), loadedId: 'a', offset: { reset() { this.ms = 0; }, ms: 200 },
    });
    const next = make();
    change(next);
    page.update(next);
    assert.equal(page.abort.signal.aborted, true);
    assert.equal(page.loadedId, null);
    assert.equal(page.cache.size, 0);
    assert.equal(page.offset.ms, 0);
  }
});

test('Folia sends a fine adjustment even when the playing frame is inside the rate limit', () => {
  const sent = [];
  const view = Object.assign(Object.create(FoliaLyrics.prototype), {
    frame: {}, track: { requestId: 2 }, send: (_, clock) => sent.push(clock.seconds),
  });
  const clock = { playing: true, seconds: 5, offsetMs: 0 };
  view.tick(clock, 100);
  view.tick({ ...clock, seconds: 5.001 }, 101);
  view.tick({ ...clock, seconds: 4.992, offsetMs: 10 }, 102);
  assert.deepEqual(sent, [5, 4.992]);
});
