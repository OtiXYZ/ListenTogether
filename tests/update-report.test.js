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
  localStorage.setItem('tongpin-update-report:旧用户', '2026-12-26.2');
  const first = show('旧用户');
  assert.match(first.textContent, /2\.2\.0 更新报告/);
  for (const feature of [
    '星律', '字体', '全屏封面', '听歌识曲', '多平台找同版', '会员状态', '后台查询全部', '修复副本',
    '智能歌单', '本地音乐', '音源优先级', '播放详情', '单曲记忆', '无缝播放', '智能交叉淡化',
    '十段均衡器', 'A-B 循环', '歌词时间校准', '桌面歌词', '迷你播放器', '桌面小组件',
    '互动', '投票再来一次', '全员可播检测', '酷狗会员', '公平随机', '加权随机', '均衡随机',
    '听歌报告', '双人专属空间', '共听日历',
  ]) {
    assert.ok(first.textContent.includes(feature), feature);
  }
  assert.equal(show('旧用户', { review: true }), first);
  first.querySelector('footer button').click();
  assert.equal(show('旧用户'), null);
  assert.equal(localStorage.getItem('tongpin-update-report:旧用户'), '2026-12-29.1');
  const other = show('其他听众', {}, { kugouDiscovery: true });
  assert.match(other.textContent, /换个字体/);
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
  assert.equal(content.children[1].querySelector('h3').textContent, '试试全屏封面');
  assert.match(content.children[1].textContent, /我的 → 设置 → 播放页 → 手机竖屏布局/);
  assert.match(content.children[2].textContent, /系统字体、YuanSC 或小赖字体/);
  assert.equal(document.documentElement.dataset.theme, 'blue');
  report.querySelector('[data-switch-theme]').click();
  assert.equal(document.documentElement.dataset.theme, 'resonance');
  assert.equal(localStorage.getItem('tongpin-theme'), 'resonance');
  assert.equal(localStorage.getItem('tongpin-font'), 'xiaolai');
  assert.equal(show('回访'), null);
  const review = show('回访', { review: true });
  assert.equal(review.querySelector('[data-switch-theme]'), null);
  assert.equal(review.querySelector('section').firstElementChild.querySelector('h3').textContent, '试试全屏封面');
  assert.match(review.textContent, /YuanSC/);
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

test('guide replaces the first report, room invites defer it without consuming it', t => {
  const show = fixture(t);
  assert.equal(show('新听众', { newcomer: true }), null);
  assert.equal(show('新听众'), null);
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
