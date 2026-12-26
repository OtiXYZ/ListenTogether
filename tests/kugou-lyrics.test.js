import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchLyrics } from '../server/music-providers.js';
import { readKugouLyricFiles } from '../public/kugou-lrc.js';
import { LyricsPage } from '../public/lyrics-page.js';

const hash = 'A'.repeat(32);
const track = { id: 'kugou:' + hash, sourceId: hash, platform: 'kugou', artist: '甲 / 乙', title: '面板 1', duration: 90 };
const match = { id: '42', accesskey: 'fixture_key', song: '面板 １', singer: '甲、乙', duration: 90_120 };
const plain = '[ti:面板 1]\r\n[ar:甲&乙]\r\n[00:01.20]选项 A';
const empty = { lrc: '', translation: '', instrumental: false };
const sample = decodeContent => async method => method === 'search_lyric'
  ? { candidates: [match] } : { status: 200, id: 42, fmt: 'lrc', decodeContent };

test('Kugou searches by recording, credits and duration, then requests only matched plain text', async () => {
  const called = [];
  const signal = new AbortController().signal;
  const callKugou = async (method, params, options) => {
    called.push({ method, params, options });
    if (method === 'search_lyric') return { status: 200, candidates: [
      { ...match, id: '40', duration: 90_000 }, { ...match, id: '41', hash, duration: 91_000 },
      { ...match, hash: hash.toLowerCase() },
    ] };
    return { status: 200, id: 42, fmt: 'lrc', decodeContent: '\uFEFF' + plain, content: 'ignored' };
  };
  const result = await fetchLyrics(track, { callKugou, signal });
  assert.deepEqual(result, { lrc: '[00:01.200]选项 A', translation: '', instrumental: false });
  assert.deepEqual(called, [
    { method: 'search_lyric', params: { hash, keywords: '甲 / 乙 - 面板 1', duration: 90_000, man: 'yes' }, options: { signal } },
    { method: 'lyric', params: { id: '42', accesskey: 'fixture_key', fmt: 'lrc', decode: true }, options: { signal } },
  ]);
});

test('Kugou skips unrelated versions and malformed or missing candidates before requesting text', async () => {
  for (const invalid of [{ hash: 'B'.repeat(32) }, { song: '面板 1 (演示)' }, { singer: '丙' }, { duration: 93_001 },
    { id: '42?fmt=krc' }, { accesskey: '' }, { duration: 0 }, { duration: undefined }]) {
    const calls = [];
    assert.deepEqual(await fetchLyrics(track, { callKugou: async method => {
      calls.push(method);
      return { candidates: [{ ...match, ...invalid }] };
    } }), empty);
    assert.deepEqual(calls, ['search_lyric']);
  }
  assert.deepEqual(await fetchLyrics(track), empty);
  for (const invalid of [{ id: 'kugou:bad' }, { artist: '' }, { duration: 0 }, { sourceId: 'invalid' }, { platform: 'bodian' }]) {
    assert.deepEqual(await fetchLyrics({ ...track, ...invalid }, { callKugou: assert.fail }), empty);
  }
});

test('Kugou ignores protected, mislabeled, unrelated and oversized material and handles instrumentals', async () => {
  for (const value of [undefined, 'krc1' + plain, '[00:03]A\0B', '[ar:丙]\n[00:00]第 1 项', '[]', '[00:90]A',
    'not plain text', '[00:00]A' + 'B'.repeat(200_000)]) {
    assert.deepEqual(await fetchLyrics(track, { callKugou: sample(value) }), empty);
  }
  for (const invalid of [{ status: 403 }, { fmt: 'krc' }, { id: 43 }, { error_code: 7 }]) {
    assert.deepEqual(await fetchLyrics(track, { callKugou: async method => ({
      ...await sample(plain)(method), ...(method === 'lyric' && invalid),
    }) }), empty);
  }
  assert.deepEqual(await fetchLyrics(track, { callKugou: sample('[00:00]纯音乐，请欣赏') }), { ...empty, instrumental: true });
});

test('Kugou cancellation stops lookup and provider errors never expose ephemeral keys', async () => {
  const ac = new AbortController(), calls = [];
  await assert.rejects(fetchLyrics(track, { signal: ac.signal, callKugou: async method => {
    calls.push(method);
    ac.abort();
    return { candidates: [match] };
  } }), { name: 'AbortError' });
  assert.deepEqual(calls, ['search_lyric']);
  await assert.rejects(fetchLyrics(track, { callKugou: async method => {
    if (method === 'search_lyric') return { candidates: [match] };
    throw new Error(match.accesskey);
  } }), error => error.code === 'LYRICS_UNAVAILABLE' && !error.message.includes(match.accesskey));
});

test('Enhanced LRC passes explicit word boundaries to Folia, preserving the line fallback and bilingual subtitles', async () => {
  const input = '[offset:100]\n[00:01]<00:01>甲<00:01.5>乙<00:02>\n[00:01]A B\n[00:01]A B';
  const data = await fetchLyrics(track, { callKugou: sample(input) });
  assert.deepEqual(data, {
    lrc: '[00:01.100]甲乙', translation: '[00:01.100]A B', instrumental: false,
    wordLyrics: { format: 'yrc', text: '[1100,1000](1100,500,0)甲(1600,500,0)乙' },
  });
  const partial = await fetchLyrics(track, { callKugou: sample('[00:01]A<00:02>B') });
  assert.deepEqual(partial, { ...empty, lrc: '[00:01.000]AB' });
});

test('local LRC picker supports translation and romanization layers without storing or uploading files', async () => {
  const file = (name, text) => new File([text], name);
  const main = file('test.elrc', '[00:01]甲<00:02>乙<00:03>');
  const translated = file('test.翻译.lrc', '[00:01.10]A B');
  const romanized = file('test.romaji.lrc', '[00:01]jiǎ yǐ');
  const data = await readKugouLyricFiles([romanized, main, translated], track);
  const page = Object.assign(Object.create(LyricsPage.prototype), { renderLyrics() {} });
  page.setLyrics(data);
  assert.deepEqual(page.lines, [{ time: 1, text: '甲乙' }]);
  assert.deepEqual(page.translations, ['A B · jiǎ yǐ']);
  assert.equal(page.wordLyrics.format, 'yrc');
  for (const files of [[main, main], [translated], [file('test.krc', plain)], [main, file('test.翻译.lrc', '[00:35]错位')]]) {
    assert.equal(await readKugouLyricFiles(files, track), null);
  }
});
