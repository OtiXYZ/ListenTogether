import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { openKugouLibrary } from '../public/kugou-library.js';
import { apiRequest } from '../public/room-client.js';

const alpha = { id: 'kugou:' + 'A'.repeat(32), title: '测试项目 A', artist: '测试组甲' };
const beta = { id: 'kugou:' + 'B'.repeat(32), title: '测试项目 B', artist: '测试组乙' };
const lists = [
  { id: '10', name: '测试喜欢', favorite: true, count: 1, editable: false },
  { id: '22', name: '测试私密', private: true, count: 1, editable: true },
];
const tick = () => new Promise(resolve => setImmediate(resolve));

async function fixture(t, options = {}) {
  const dom = new JSDOM('<dialog id="kugou-library-dialog"></dialog>');
  t.after(() => dom.window.close());
  const dialog = dom.window.document.querySelector('dialog');
  const requests = [], notices = [], hooks = [];
  const fixtureData = { connected: true, lists: structuredClone(lists), choices: [alpha, beta], ...options.data };
  const fetchImpl = async (url, init) => {
    assert.equal(url, '/api/kugou/library');
    if (init.method === 'GET') return Response.json(fixtureData);
    assert.equal(init.method, 'POST');
    const body = JSON.parse(init.body);
    requests.push(body);
    if (options.respond) return options.respond(body);
    return Response.json(body.action === 'view' ? { tracks: [alpha] } : { ok: true, added: 1 });
  };
  const get = selector => dialog.querySelector(selector);
  const click = async selector => {
    const button = get(selector);
    assert.ok(button, selector);
    button.click();
    await tick();
  };
  const esc = text => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
  await openKugouLibrary({
    request: (path, init) => apiRequest(path, { ...init, fetchImpl }),
    refresh: async () => hooks.push('refresh'),
    room: options.room, play: options.play,
    notify: text => notices.push(text),
    connect: async () => hooks.push('connect'),
    openDialog: (id, html) => {
      assert.equal(id, 'kugou-library');
      dialog.innerHTML = html;
      dialog.open = true;
      return dialog;
    },
    dialogHeader: (_, title) => '<h2>' + title + '</h2>',
    closeDialog: async () => { hooks.push('close'); dialog.open = false; },
    esc, icon: () => '',
  });
  return { get, click, requests, notices, hooks, dialog, dom };
}

test('Kugou library requires login and loads without making any automatic mutations', async t => {
  const f = await fixture(t, { data: { connected: false } });
  assert.match(f.dialog.textContent, /登录酷狗音乐/);
  await f.click('[data-kg=connect]');
  assert.deepEqual(f.hooks, ['close', 'connect']);
  assert.deepEqual(f.requests, []);
});

test('Kugou lists distinguish private collections, favorites and explicit imports through the real JSON adapter', async t => {
  const f = await fixture(t);
  assert.match(f.dialog.textContent, /私密/);
  assert.match(f.dialog.textContent, /只新增/);
  assert.equal(f.get('[data-kg=batch]').disabled, true);
  assert.deepEqual(f.requests, []);
  await f.click('[data-kg=favorites]');
  await f.click('[data-kg=import][data-index="1"]');
  assert.deepEqual(f.requests, [{ action: 'favorites', listId: '10' }, { action: 'import', listId: '22' }]);
  assert.deepEqual(f.hooks, ['refresh', 'refresh']);
  assert.match(f.notices[0], /新增 1 首/);
});

test('Kugou daily and history show a read-only preview before importing', async t => {
  const f = await fixture(t);
  for (const listId of ['daily', 'history']) {
    await f.click('[data-tab=' + listId + ']');
    assert.match(f.dialog.textContent, /测试项目 A/);
    assert.equal(f.get('[data-kg=remove]'), null);
    assert.equal(f.get('[data-kg=add]'), null);
    await f.click('[data-kg=import]');
    assert.deepEqual(f.requests.slice(-2), [{ action: 'view', listId }, { action: 'import', listId }]);
  }
});

test('Kugou remote edits require an explicit selection or a second removal confirmation', async t => {
  const f = await fixture(t);
  await f.click('[data-kg=view][data-index="1"]');
  const select = f.get('select');
  assert.equal(f.get('[data-kg=add]').disabled, true);
  assert.equal(select.options.length, 2);
  assert.equal(select.options[1].textContent, beta.title + ' · ' + beta.artist);
  select.value = '0';
  select.dispatchEvent(new f.dom.window.Event('change', { bubbles: true }));
  await f.click('[data-kg=add]');
  assert.deepEqual(f.requests, [{ action: 'view', listId: '22' }, { action: 'add', listId: '22', trackId: beta.id }]);
  await f.click('[data-kg=remove]');
  assert.match(f.dialog.textContent, /修改酷狗原歌单/);
  assert.match(f.dialog.textContent, /测试项目 A/);
  assert.equal(f.dialog.ownerDocument.activeElement, f.get('[data-kg=cancel]'));
  await f.click('[data-kg=cancel]');
  assert.equal(f.requests.length, 2);
  await f.click('[data-kg=remove]');
  assert.equal(f.requests.length, 2);
  const confirm = f.get('[data-kg=confirm]');
  confirm.click();
  confirm.click();
  await tick();
  assert.deepEqual(f.requests.slice(2), [{ action: 'remove', listId: '22', trackId: alpha.id }]);
  assert.equal(f.dialog.querySelectorAll('[data-kg=remove]').length, 1);
  assert.deepEqual(f.hooks, []);
});

test('Kugou batch stops at the first error, refreshes successful imports and preserves pending selections', async t => {
  const f = await fixture(t, { respond: body => body.listId === '10' ? Response.json({ ok: true })
    : Response.json({ error: { message: '达到歌单上限' } }, { status: 409 }) });
  await f.click('[data-select="0"]');
  await f.click('[data-select="1"]');
  await f.click('[data-kg=batch]');
  assert.deepEqual(f.requests, [{ action: 'import', listId: '10' }, { action: 'import', listId: '22' }]);
  assert.deepEqual(f.hooks, ['refresh']);
  assert.match(f.get('[role=status]').textContent, /1 个歌单。达到歌单上限/);
  assert.equal(f.get('[data-select="0"]').checked, false);
  assert.equal(f.get('[data-select="1"]').checked, true);
});

test('closing a Kugou batch prevents further writes and does not strand the first local import', async t => {
  let finish;
  const f = await fixture(t, { respond: () => new Promise(resolve => { finish = resolve; }) });
  await f.click('[data-select="0"]');
  await f.click('[data-select="1"]');
  await f.click('[data-kg=batch]');
  f.dialog.open = false;
  finish(Response.json({ ok: true }));
  await tick();
  assert.deepEqual(f.requests, [{ action: 'import', listId: '10' }]);
  assert.deepEqual(f.hooks, ['refresh']);
  assert.deepEqual(f.notices, []);
});

test('Kugou never trusts playlist HTML or external artwork and caps explicit batches at twenty', async t => {
  const f = await fixture(t, { data: { lists: Array.from({ length: 21 }, (_, i) => ({
    id: String(i + 1), name: '"><img src=x onerror=alert(1)>', cover: 'https://invalid.example/cover',
  })) } });
  assert.equal(f.get('img'), null);
  for (let i = 0; i < 20; i++) await f.click('[data-select="' + i + '"]');
  assert.equal(f.get('[data-select="20"]').disabled, true);
  await f.click('[data-select="1"]');
  assert.equal(f.get('[data-select="20"]').disabled, false);
  assert.deepEqual(f.requests, []);
});

test('incomplete Kugou playlists display visible counts and offer no remote mutations', async t => {
  const f = await fixture(t, { respond: () => Response.json({ tracks: [alpha], total: 3, partial: true }) });
  await f.click('[data-kg=view][data-index="1"]');
  assert.match(f.dialog.textContent, /已读取 1 首/);
  assert.match(f.get('[role=status]').textContent, /无法编辑/);
  assert.equal(f.get('[data-kg=add]'), null);
  assert.equal(f.get('[data-kg=remove]'), null);
});

test('Kugou library plays or requests only explicit candidates and never submits an import for playback', async t => {
  for (const room of [false, true]) {
    const plays = [];
    const f = await fixture(t, { room, play: (...args) => plays.push(args),
      respond: () => Response.json({ pageId: 'page', tracks: [{ ...alpha, playable: true }, { ...beta, playable: false }] }) });
    await f.click('[data-tab=daily]');
    assert.deepEqual(plays, []);
    assert.equal(f.get('[data-kg=play][data-index="1"]'), null);
    assert.match(f.dialog.textContent, /仅曲目信息/);
    assert.equal(f.get('[data-kg=play]').textContent, room ? '点歌' : '播放');
    await f.click('[data-kg=play]');
    assert.deepEqual(plays, [['page', alpha.id]]);
    assert.deepEqual(f.requests, [{ action: 'view', listId: 'daily' }]);
    assert.deepEqual(f.hooks, ['close']);
  }
});

test('Kugou library expiry hides stale songs and offers login without retrying a pending mutation', async t => {
  const f = await fixture(t, { respond: body => body.action === 'view' ? Response.json({ tracks: [alpha] })
    : Response.json({ error: { code: 'KUGOU_LOGIN_EXPIRED', message: '请重新扫码。' } }, { status: 410 }) });
  await f.click('[data-kg=view][data-index="1"]');
  await f.click('[data-kg=remove]');
  await f.click('[data-kg=confirm]');
  assert.doesNotMatch(f.dialog.textContent, /测试项目|移除/);
  assert.match(f.dialog.textContent, /重新扫码/);
  await f.click('[data-kg=connect]');
  assert.deepEqual(f.hooks, ['close', 'connect']);
  assert.deepEqual(f.requests.map(r => r.action), ['view', 'remove']);
});
