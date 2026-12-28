import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { browserSmartPlaylists } from '../public/browser-smart-playlists.js';
import { mountSmartPlaylists } from '../public/smart-playlists.js';

const track = { id: 'qq:42', title: '歌曲样例', artist: '歌手甲', platform: 'qq' };
const rule = { name: '我的喜欢', conditions: [{ field: 'liked', value: true }],
  mode: 'all', sort: 'library', dedupe: false, limit: 50 };
const library = { favorites: [track], history: [], events: [], collections: [] };

test('browser rules reevaluate the current library and keep metadata out of saved account rules', () => {
  const storage = new Map();
  const store = { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) };
  let current = library;
  const local = browserSmartPlaylists('甲', () => current, store);
  const { list } = local('save', { rule });
  assert.equal(local('preview', { rule }).items[0].id, track.id);
  current = { ...library, favorites: [], history: [track] };
  assert.equal(local('preview', { rule }).total, 0);
  assert.equal(local('preview', { rule: { ...rule, conditions: [{ field: 'source', value: 'history' }] } }).total, 1);
  assert.ok(![...storage.values()][0].includes(track.title));
  assert.deepEqual(browserSmartPlaylists('乙', () => current, store)('list').lists, []);
  const reopened = browserSmartPlaylists('甲', () => current, store);
  assert.deepEqual(reopened('list').lists, [list]);
  const updated = reopened('save', { ...list, rule: { ...rule, name: '新规则' } });
  assert.throws(() => local('delete', list), /其他页面/);
  reopened('delete', updated.list);
  assert.deepEqual(local('list').lists, []);
  assert.throws(() => local('save', { rule: { ...rule, sort: 'plays' } }), /收听记录/);
});

test('only a missing list endpoint opens browser rules, other errors remain retryable', async t => {
  const dom = new JSDOM('<dialog open><section class="smart-playlists"></section></dialog>', { url: 'http://localhost/' });
  const { window } = dom;
  t.after(() => window.close());
  const dialog = window.document.querySelector('dialog');
  const original = { window: globalThis.window, document: globalThis.document, AbortController: globalThis.AbortController };
  Object.assign(globalThis, { window, document: window.document, AbortController: window.AbortController });
  t.after(() => {
    dialog.dispatchEvent(new window.Event('close'));
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  });
  window.HTMLElement.prototype.scrollIntoView = () => {};
  const calls = [];
  const state = { user: { username: '甲' }, playlists: [], liked: [track.id], playbackScope: 'solo' };
  const client = {
    getState: () => state, subscribe: () => () => {},
    smartPlaylistLibrary: () => library,
    smartPlaylists: async action => {
      calls.push(action);
      if (calls.length === 1) throw Object.assign(new Error('连接中断'), { status: 503 });
      throw Object.assign(new Error('没有这个接口。'), { status: 404, code: 'not-found' });
    },
  };
  mountSmartPlaylists(dialog, client, { esc: String, platformName: String });
  await new Promise(setImmediate);
  assert.equal(dialog.querySelector('[role=alert]').textContent, '连接中断');
  dialog.querySelector('[data-smart=retry]').click();
  await new Promise(setImmediate);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(dialog.querySelector('.smart-preview strong[role=status]').textContent, '已选 1 首 · 匹配 1 首');
  assert.equal(dialog.querySelector('[data-smart=track]').disabled, false);
  assert.equal(dialog.querySelector('[data-smart=play], [data-smart=copy], [data-smart-field] [value=plays]'), null);
  assert.deepEqual(calls, ['list', 'list']);
});
