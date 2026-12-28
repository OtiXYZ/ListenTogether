import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { mountPlaylistRepair } from '../public/playlist-repair.js';
import { song } from './playlist-repair-fixture.js';

const settle = () => new Promise(resolve => setImmediate(resolve));
const report = () => ({ status: 'available', ttl: 120000, options: [] });

function open(t, tracks, request) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { window } = new JSDOM('<dialog open><section></section></dialog>');
  const panel = window.document.querySelector('section');
  const dialog = panel.closest('dialog');
  const updates = [];
  function close() {
    dialog.open = false;
    dialog.dispatchEvent(new window.Event('close'));
  }
  const job = mountPlaylistRepair(panel, { name: '测试', tracks }, request, () => true, {
    onProgress: status => updates.push(status),
    minimize: close,
    onClose: () => panel.remove(),
    end: () => job.dispose(),
  });
  t.after(() => {
    job.dispose();
    window.close();
  });
  return {
    close, updates, dialog, job,
    show() {
      dialog.replaceChildren(panel);
      dialog.open = true;
      job.show();
    },
    click: id => panel.querySelector(`[data-repair="${id}"]`).click(),
    find: selector => panel.querySelector(selector),
    async tick() {
      t.mock.timers.tick(300);
      await settle();
    },
  };
}

test('background scan crosses page boundaries while another dialog is open and retains selections', async t => {
  const tracks = [song(1), song(1), ...Array.from({ length: 20 }, (_, i) => song(i + 2))];
  const calls = [];
  const { click, close, show, dialog, updates, find, tick } = open(t, tracks, async (action, data) => {
    calls.push([action, data.index]);
    return action === 'start' ? { scan: 's' } : report();
  });
  click('remove');
  click('background');
  assert.equal(dialog.open, false);
  dialog.textContent = '其他内容';
  dialog.open = true;
  await settle();
  for (let i = 1; i < tracks.length; i++) await tick();
  assert.equal(dialog.textContent, '其他内容');
  assert.deepEqual(calls, [['start', undefined], ...tracks.map((_, i) => ['check', i])]);
  assert.deepEqual(updates.at(-1), { count: 22, total: 22, label: '查询完成', running: false });
  show();
  assert.ok(find('input[value=remove]').checked);
  click('next');
  assert.doesNotMatch(find('ul').textContent, /未查询/);
  click('end');
  close();
  show();
  assert.equal(find('[data-repair=end]').hasAttribute('data-confirm'), false);
  assert.match(find('[data-page]').textContent, /2 *\/ *2/);
  click('preview');
  close();
  show();
  assert.match(find('[data-summary]').textContent, /去重 1/);
  assert.equal(calls.length, 23);
});

test('closing a page scan keeps it running and a paused legacy check resumes only remaining songs', async t => {
  const calls = [];
  const { click, close, show, updates, tick } = open(t, [song(1), song(2), song(3)], async (action, data) => {
    calls.push([action, data.index]);
    if (action === 'start') throw { status: 404, code: 'not-found' };
    return [song(data.index + 1)];
  });
  click('scan');
  close();
  await settle();
  await tick();
  assert.equal(updates.at(-1).count, 2);
  show();
  click('pause');
  await tick();
  assert.equal(updates.at(-1).label, '已暂停');
  click('background');
  await settle();
  assert.deepEqual(calls, [['start', undefined], ['versions', 0], ['versions', 1], ['versions', 2]]);
  assert.equal(updates.at(-1).label, '查询完成');
});

test('a network error in the background preserves progress and retries the failed row', async t => {
  const calls = [];
  const { click, show, updates, tick, find } = open(t, [song(1), song(2)], async (action, data) => {
    if (action === 'start') return { scan: 's' };
    calls.push(data.index);
    if (calls.length === 2) throw new Error('请求超时');
    return report();
  });
  click('background');
  await settle();
  await tick();
  assert.equal(updates.at(-1).count, 1);
  assert.equal(updates.at(-1).label, '已中断');
  show();
  assert.match(find('[role=alert]').textContent, /请求超时/);
  click('background');
  await settle();
  assert.deepEqual(calls, [0, 1, 1]);
  assert.equal(updates.at(-1).label, '查询完成');
});

test('ending a task aborts the in-flight request and ignores late replies', async t => {
  const pending = Promise.withResolvers();
  const { click, show, updates, tick } = open(t, [song(1), song(2)], async (action, data, signal) => {
    if (action === 'start') return { scan: 's' };
    pending.signal = signal;
    return pending.promise;
  });
  click('background');
  await settle();
  show();
  click('end');
  assert.equal(pending.signal.aborted, false);
  click('end');
  assert.equal(pending.signal.aborted, true);
  const before = updates.length;
  pending.resolve(report());
  await settle();
  await tick();
  assert.equal(updates.length, before);
});
