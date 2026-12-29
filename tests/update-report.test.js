import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { showUpdateReport } from '../public/update-report.js';

function fixture(t) {
  const { window } = new JSDOM('<!doctype html><body></body>', { url: 'https://example.test/' });
  t.after(() => window.close());
  for (const name of ['window', 'document', 'localStorage', 'getComputedStyle', 'Event']) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value: window[name], configurable: true });
    t.after(() => old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name]);
  }
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  window.HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new window.Event('close'));
  };
  return (username, options, config) => {
    showUpdateReport({ user: { username }, ...config }, () => '', options);
    return document.querySelector('.update-report[open]');
  };
}

test('report is scoped to the listener, remembers the edition and can be reviewed', t => {
  const show = fixture(t);
  localStorage.setItem('tongpin-update-report:旧用户', '2026-12-29.1');
  const first = show('旧用户');
  assert.match(first.textContent, /2\.2\.1 更新报告/);
  assert.match(first.textContent, /Phanes Update/);
  for (const feature of [
    '听到整张专辑', '歌手', '全屏浏览', '房间成员', '本地音乐',
    'Mac 顶栏歌词', '关闭按钮', '右键', '60 帧',
  ]) assert.ok(first.textContent.includes(feature), feature);
  assert.doesNotMatch(first.textContent, /2\.2\.0 更新报告|试试全屏封面/);
  assert.equal(show('旧用户', { review: true }), first);
  first.querySelector('footer button').click();
  assert.equal(show('旧用户'), null);
  assert.equal(localStorage.getItem('tongpin-update-report:旧用户'), '2.2.1');
  const other = show('其他听众', {}, { kugouDiscovery: true });
  assert.match(other.textContent, /专辑/);
  other.querySelector('header button').click();
  assert.ok(show('旧用户', { review: true }));
});

test('returning listeners can switch to 星律 at the top of the report without changing the font', t => {
  const show = fixture(t);
  localStorage.setItem('tongpin-update-report:回访', '2026-12-27.1');
  document.documentElement.dataset.theme = 'blue';
  localStorage.setItem('tongpin-theme', 'blue');
  localStorage.setItem('tongpin-font', 'xiaolai');
  const report = show('回访');
  const content = report.querySelector('section');
  assert.equal(content.firstElementChild, report.querySelector('.update-theme'));
  assert.equal(content.children[1].querySelector('h3').textContent, '从一首歌，听到整张专辑');
  assert.equal(document.documentElement.dataset.theme, 'blue');
  report.querySelector('[data-switch-theme]').click();
  assert.equal(document.documentElement.dataset.theme, 'resonance');
  assert.equal(localStorage.getItem('tongpin-theme'), 'resonance');
  assert.equal(localStorage.getItem('tongpin-font'), 'xiaolai');
  assert.equal(show('回访'), null);
  const review = show('回访', { review: true });
  assert.equal(review.querySelector('[data-switch-theme]'), null);
  assert.equal(review.querySelector('section').firstElementChild.querySelector('h3').textContent, '从一首歌，听到整张专辑');
});

test('acknowledging the recommendation keeps the selected theme', t => {
  const show = fixture(t);
  document.documentElement.dataset.theme = 'green';
  localStorage.setItem('tongpin-theme', 'green');
  const report = show('保留薄荷绿');
  assert.ok(report.querySelector('[data-switch-theme]'));
  report.querySelector('footer button').click();
  assert.equal(document.documentElement.dataset.theme, 'green');
  assert.equal(localStorage.getItem('tongpin-theme'), 'green');
});

test('an existing report receipt survives an upgrade and each fresh installation shows its report once', t => {
  const show = fixture(t);
  const key = 'tongpin-update-report:听众';
  localStorage.setItem(key, '2.2.1');
  assert.equal(show('听众'), null);
  localStorage.clear();
  const report = show('听众');
  assert.ok(report);
  assert.equal(localStorage.getItem(key), '2.2.1');
  report.close();
  assert.equal(show('听众'), null);
});

test('an open guide or invitation defers the report without consuming it', t => {
  const show = fixture(t);
  const invite = document.createElement('dialog');
  document.body.append(invite);
  invite.showModal();
  assert.equal(show('邀请听众'), null);
  assert.equal(localStorage.getItem('tongpin-update-report:邀请听众'), null);
  invite.close();
  assert.ok(show('邀请听众'));
});

test('unavailable storage does not block the listener or repeat within the page', t => {
  const show = fixture(t);
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw Error('unavailable'); } });
  const first = show('私密窗口');
  first.dispatchEvent(new document.defaultView.Event('cancel', { cancelable: true }));
  assert.equal(show('私密窗口'), null);
  assert.ok(show('私密窗口', { review: true }));
});
