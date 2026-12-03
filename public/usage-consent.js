import { dismissDialog, openSlidingDialog } from './dialog-slide.js';

export const USAGE_CONSENT_KEY = 'tongpin-usage-consent';
export const USAGE_CONSENT_VERSION = 1;

// A blocked storage API can only remember this decision for the current page.
const memoryDecisions = new Map();
const defaultStorage = Symbol('default storage');
let activeDialog = null;
let exiting = null;

function storageFor(storage) {
  return storage === undefined ? globalThis.localStorage : storage;
}

export function hasAcceptedUsage(storage) {
  const key = storage ?? defaultStorage;
  if (memoryDecisions.has(key)) return memoryDecisions.get(key);
  try {
    const value = JSON.parse(storageFor(storage).getItem(USAGE_CONSENT_KEY));
    return value?.version === USAGE_CONSENT_VERSION && value.accepted === true
      && Number.isFinite(value.acceptedAt) && value.acceptedAt > 0;
  } catch { return false; }
}

function acceptUsage(storage) {
  const key = storage ?? defaultStorage;
  try {
    storageFor(storage).setItem(USAGE_CONSENT_KEY, JSON.stringify({
      version: USAGE_CONSENT_VERSION, accepted: true, acceptedAt: Date.now(),
    }));
    memoryDecisions.delete(key);
  } catch { memoryDecisions.set(key, true); }
}

export function exitUsage() {
  try {
    if (document.documentElement.hasAttribute('data-tongpin-android') && window.TongpinNative?.postMessage) {
      window.TongpinNative.postMessage(JSON.stringify({ type: 'TONGPIN_EXIT', version: 1 }));
      // Preserve the trusted page until the native message has been dispatched.
      setTimeout(() => window.location.replace('about:blank'), 300);
      return;
    }
  } catch { /* The browser exit below also covers an unavailable native bridge. */ }
  window.location.replace('about:blank');
}

export async function revokeUsageConsent({ beforeExit, storage, exit = exitUsage } = {}) {
  if (exiting) return exiting;
  exiting = (async () => {
    try { await beforeExit?.(); }
    finally {
      memoryDecisions.set(storage ?? defaultStorage, false);
      try { storageFor(storage).removeItem(USAGE_CONSENT_KEY); }
      catch { /* Keep the page-local refusal when storage is unavailable. */ }
      exit();
    }
  })();
  try { await exiting; }
  finally { exiting = null; }
}

export function watchUsageConsent({ beforeExit, exit = exitUsage } = {}) {
  const onStorage = event => {
    if (event.key !== USAGE_CONSENT_KEY && event.key !== null) return;
    try { if (event.storageArea && event.storageArea !== globalThis.localStorage) return; }
    catch { /* A blocked storage API still requires stopping on withdrawal. */ }
    memoryDecisions.delete(defaultStorage);
    if (!hasAcceptedUsage()) void revokeUsageConsent({ beforeExit, exit });
  };
  window.addEventListener('storage', onStorage);
  return () => window.removeEventListener('storage', onStorage);
}

const explanation = `
  <section><h3>需要的权限</h3>
    <p>联网用于连接房间和播放音乐。手机版会使用后台播放服务，安装更新时会请求许可。设置头像时，会读取你选择的图片。</p>
  </section>
  <section><h3>会保存什么</h3>
    <p>昵称、头像、歌单、收藏和收听记录会随账号保存。首页推荐会参考收藏、歌单和最近独听完的歌曲。固定房间的成员可以按场次回看房间播过的歌曲和点歌人。</p>
    <p>总收听时长随账号保存在服务器，网页、安卓和 iOS 共用，同一账号多端同时收听的重叠时间只计算一次。用于去重的近期收听时间段保留 30 天，之后只保留累计时长。与同房在线成员一起听的时长仍保存在本机。</p>
    <p>为排查播放问题，会记录歌曲、进度、卡顿和连接情况，并关联你的昵称。每 15 分钟上传一次，诊断日志保留 48 小时后自动清理。</p>
    <p>点击「Bug 反馈」时会立即发送本次播放情况和最近的故障记录，无需填写。</p>
  </section>`;

export function showUsageConsent({ storage, review = false, slide = false, beforeExit, exit = exitUsage } = {}) {
  if (activeDialog) return activeDialog;
  const settingsLocation = document.querySelector('#usage-revoke') ? '页面底部' : '「我的 → 关于」';
  activeDialog = new Promise(resolve => {
    const dialog = document.createElement('dialog');
    dialog.className = 'usage-consent-dialog';
    dialog.setAttribute('aria-labelledby', 'usage-consent-title');
    dialog.innerHTML = `<header class="usage-consent-header"><h2 id="usage-consent-title">用户协议与数据说明</h2></header>
      <div class="usage-consent-content" tabindex="0" aria-label="用户协议正文">${explanation}
        <p class="usage-consent-choice">同意后会记住你的选择。你可以随时在${settingsLocation}查看或取消同意。</p>
      </div>
      <footer class="usage-consent-footer">${review
        ? '<button type="button" class="button primary" data-usage="accept">知道了</button>'
        : '<button type="button" class="button outline" data-usage="cancel">取消退出</button><button type="button" class="button primary" data-usage="accept">确定进入</button>'}</footer>`;
    document.body.append(dialog);
    const animate = review && slide;
    let completed = false;
    const finish = async accepted => {
      if (completed) return;
      completed = true;
      if (accepted && !review) acceptUsage(storage);
      if (animate) await dismissDialog(dialog);
      else dialog.close();
      dialog.remove();
      try {
        if (!accepted && !review) await revokeUsageConsent({ beforeExit, storage, exit });
      } finally { resolve(accepted); }
    };
    dialog.addEventListener('click', event => {
      const action = event.target.closest('[data-usage]')?.dataset.usage;
      if (action) { void finish(action === 'accept'); return; }
      if (!animate || event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) void finish(true);
    });
    dialog.addEventListener('cancel', event => {
      event.preventDefault();
      void finish(review);
    });
    // A native back action or another dialog owner may call close().
    dialog.addEventListener('close', () => { if (!completed) void finish(review); });
    dialog.addEventListener('keydown', event => {
      if (event.key !== 'Tab') return;
      const focusable = [...dialog.querySelectorAll('[tabindex="0"],button')];
      const first = focusable[0];
      const last = focusable.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    });
    if (animate) openSlidingDialog(dialog, 'bottom');
    else dialog.showModal();
    dialog.querySelector('.usage-consent-content').focus();
  }).finally(() => { activeDialog = null; });
  return activeDialog;
}

export function ensureUsageConsent(options = {}) {
  return hasAcceptedUsage(options.storage) ? Promise.resolve(true) : showUsageConsent(options);
}
