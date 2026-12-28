import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { mountPlaylistRepair } from '../public/playlist-repair.js';
import { versionReport } from '../public/playlist-repair-model.js';
import { song } from './playlist-repair-fixture.js';

const absent = { status: 404, code: 'not-found' };

function open(t, request, tracks = [song(1)]) {
  const { window } = new JSDOM('<dialog open><section></section></dialog>');
  const panel = window.document.querySelector('section');
  const dialog = panel.closest('dialog');
  t.after(() => {
    dialog.dispatchEvent(new window.Event('close'));
    window.close();
  });
  mountPlaylistRepair(panel, { name: '样例', tracks }, request, () => dialog.open);
  return {
    click: id => panel.querySelector(`[data-repair="${id}"]`).click(),
    find: selector => panel.querySelector(selector),
    settle: () => new Promise(resolve => setImmediate(resolve)),
  };
}

test('missing scan falls back once, revisits versions and offers a read-only preview', async t => {
  const calls = [];
  const { click, find, settle } = open(t, async (action, data) => {
    calls.push(action);
    if (action === 'start') throw absent;
    assert.equal(data.index, 0);
    return [song(1, 'netease', { availability: 'unavailable' }), song(1, 'qq', { availability: 'available' })];
  });
  click('scan');
  await settle();
  assert.equal(find('[role=alert]').textContent, '');
  assert.equal(find('[data-basic]').hidden, false);
  assert.match(find('[data-summary]').textContent, /暂不可完整播放 1/);
  find('input[value="qq:1"]').click();
  click('preview');
  assert.equal(find('[data-repair=save]'), null);
  assert.match(find('[data-summary]').textContent, /原歌单未修改/);
  click('back');
  click('retry');
  await settle();
  assert.deepEqual(calls, ['start', 'versions', 'versions']);
});

test('duplicate-only preview detects a missing service before offering to write', async t => {
  const calls = [];
  const { click, find, settle } = open(t, async action => {
    calls.push(action);
    throw absent;
  }, [song(1), song(1)]);
  click('remove');
  click('preview');
  await settle();
  assert.deepEqual(calls, ['start']);
  assert.match(find('[data-summary]').textContent, /去重 1/);
  assert.equal(find('[data-repair=save]'), null);
});

test('authentication, stale lists, missing playlists and network errors never switch modes', async t => {
  for (const cause of [{ status: 401 }, { status: 409 }, { status: 404, code: 'playlist-not-found' }, { status: 503 }]) {
    const calls = [];
    const { click, find, settle } = open(t, async action => {
      calls.push(action);
      throw Object.assign(new Error('请重试'), cause);
    });
    click('scan');
    await settle();
    assert.deepEqual(calls, ['start']);
    assert.equal(find('[role=alert]').textContent, '请重试');
    assert.equal(find('[data-basic]').hidden, true);
  }
});

test('a stale track does not stop the rest of a legacy scan', async t => {
  const { click, find, settle } = open(t, async (action, data) => {
    if (action === 'start') throw absent;
    if (data.index === 0) throw { code: 'unknown-track', status: 403 };
    return [song(2, 'netease', { availability: 'available' })];
  }, [song(1), song(2)]);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  click('scan');
  await settle();
  assert.match(find('[data-summary]').textContent, /待确认 1/);
  t.mock.timers.tick(300);
  await settle();
  assert.match(find('[data-summary]').textContent, /可播 1/);
  assert.equal(find('[role=alert]').textContent, '');
});

test('a missing write is never replayed as a compatibility request', async t => {
  const calls = [];
  const { click, find, settle } = open(t, async action => {
    calls.push(action);
    if (action === 'start') return { scan: 'scan' };
    throw absent;
  }, [song(1), song(1)]);
  click('remove');
  click('preview');
  await settle();
  click('save');
  await settle();
  assert.deepEqual(calls, ['start', 'save']);
  assert.equal(find('[data-basic]').hidden, true);
  assert.match(find('[role=alert]').textContent, /暂不支持/);
});

test('only matching, available editions qualify and missing evidence stays unverified', () => {
  const track = song(1);
  const full = { availability: 'available' };
  const other = song(1, 'qq', { ...full, quality: { label: '无损', lossless: true } });
  const rows = [
    other, song(1, 'qq', { ...full, album: 'Live', id: 'qq:2' }),
    song(1, 'qq', { ...full, catalogOnly: true, id: 'qq:3' }),
    song(1, 'qq', { availability: 'unavailable', id: 'qq:4' }),
  ];
  const unknown = versionReport(track, rows);
  assert.equal(unknown.status, 'unverified');
  assert.deepEqual(unknown.options.map(option => [option.key, option.better]), [['qq:1', false]]);
  const report = versionReport(track, [{ ...track, ...full, quality: { bitrate: 128000 } }, ...rows]);
  assert.equal(report.status, 'available');
  assert.equal(report.options[0].better, true);
});
