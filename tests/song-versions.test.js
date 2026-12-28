import assert from 'node:assert/strict';
import test from 'node:test';
import { groupSongVersions, sameRecording } from '../public/song-versions.js';

const track = (id, overrides = {}) => ({ id, title: 'Ocean Night', artist: 'First / Second', duration: 180, album: 'Ocean', ...overrides });

test('song versions match normalized names and durations while preserving separate editions', () => {
  const original = track('qq:original');
  const alternate = track('netease:1', { title: 'Ｏcean  Night', artist: 'Second、First', duration: 182 });
  const live = track('netease:2', { album: 'Ocean Night (Live)' });
  const remake = track('netease:3', { duration: 195 });
  const cover = track('bilibili:video', { artist: 'Different performer' });
  assert.equal(sameRecording(original, alternate), true);
  assert.deepEqual(groupSongVersions([original, live, alternate, remake, cover]).map(group => group.map(item => item.id)), [
    ['qq:original', 'netease:1'], ['netease:2'], ['netease:3'], ['bilibili:video'],
  ]);
});

test('an intermediate duration cannot cause a transitive version match', () => {
  assert.deepEqual(groupSongVersions([track('a'), track('b', { duration: 183 }), track('c', { duration: 186 })]).map(group => group.length), [2, 1]);
  assert.equal(sameRecording(track('a', { duration: 0 }), track('b')), false);
});

test('matching preserves the decoder tolerance and rejects unnamed, re-recorded or alternate takes', () => {
  const seed = track('a', { artist: '甲 / 乙', duration: 230 });
  assert.equal(sameRecording(seed, { ...seed, artist: '乙、甲', duration: 233 }), true);
  assert.equal(sameRecording(seed, { ...seed, artist: '乙，甲' }), true);
  assert.equal(sameRecording(seed, { ...seed, duration: 234 }), false);
  for (const album of ['录音室重录版', '不插电', 'Piano Version', 'Album (Remastered)', 'Acoustic']) {
    assert.equal(sameRecording(seed, { ...seed, album }), false, album);
  }
  for (const field of [{ artist: '未知艺术家' }, { title: '未命名歌曲' }]) {
    assert.equal(sameRecording({ ...seed, ...field }, { ...seed, ...field }), false);
  }
});
