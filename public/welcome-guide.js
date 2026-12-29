import { dismissDialog, openSlidingDialog } from './dialog-slide.js';
import { themes, setTheme } from './theme.js';
import { bindPlaybackEffectsPicker, welcomePlaybackOptions } from './playback-effects.js';

const pendingKey = 'tongpin-welcome-pending';
let pendingUser;

// Only registration queues a tour. A failed first login can be retried before it is shown.
export function queueWelcomeGuide(username) {
  pendingUser = username;
  try { localStorage.setItem(pendingKey, username); } catch { /* Current page only. */ }
}

export function consumeWelcomeGuide(username) {
  if (!username) return false;
  try { pendingUser ??= localStorage.getItem(pendingKey); } catch { /* Storage blocked. */ }
  if (pendingUser !== username) return false;
  pendingUser = null;
  try { localStorage.removeItem(pendingKey); } catch { /* Storage blocked. */ }
  return true;
}

const platforms = [
  ['qq', 'Q', 'QQ 音乐', '使用 QQ 扫码'],
  ['netease', '云', '网易云音乐', '使用网易云音乐 App 扫码'],
  ['bilibili', 'B', 'B 站', '使用哔哩哔哩 App 扫码'],
];

function accountChoices(auth) {
  const { accounts } = auth.manager.getState();
  return platforms.map(([id, mark, name, hint]) => `
    <button type="button" data-guide-platform="${id}" aria-haspopup="dialog">
      <span aria-hidden="true" class="wg-platform-mark">${mark}</span>
      <span><strong>${name}</strong><small>${accounts[id].connected ? '已连接' : hint}</small></span>
      <svg aria-hidden="true" viewBox="0 0 24 24"><path d="m9 5 7 7-7 7"/></svg>
    </button>`).join('');
}

function appearanceChoices() {
  return `<fieldset class="wg-colors"><legend>主题配色</legend>
    ${themes.map(({ id, name }) => `<label data-theme-swatch="${id}">
      <input type="radio" name="guide-theme" value="${id}" ${document.documentElement.dataset.theme === id ? 'checked' : ''}>
      <span>${name}</span></label>`).join('')}
    </fieldset>
    <h3>播放动效</h3>
    ${welcomePlaybackOptions}
    <p class="wg-tip">更多样式见「设置 → 播放页 → 播放动效」。</p>`;
}

export function showWelcomeGuide(auth, { returnTo, onFinish } = {}) {
  if (!auth || auth.destroyed || document.querySelector('.welcome-guide[open]')) return;
  const guide = document.createElement('dialog');
  guide.className = 'welcome-guide';
  guide.setAttribute('aria-labelledby', 'wg-heading');
  guide.setAttribute('aria-describedby', 'wg-description');
  guide.innerHTML = `<header>
    <div class="wg-progress" aria-hidden="true"><i></i><i></i></div>
    <button type="button" data-wg-exit aria-label="关闭导览"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="m6 6 12 12M18 6 6 18"/></svg></button>
    </header>
    <div class="wg-body">
      <h2 id="wg-heading" tabindex="-1" autofocus></h2><p id="wg-description"></p>
      <div class="wg-content"></div>
    </div>
    <footer><button type="button" class="button ghost" data-wg-back></button>
      <button type="button" class="button primary" data-wg-next></button></footer>`;
  const title = guide.querySelector('h2');
  const content = guide.querySelector('.wg-content');
  const back = guide.querySelector('[data-wg-back]');
  const next = guide.querySelector('[data-wg-next]');
  function renderStep(appearance) {
    guide.toggleAttribute('data-appearance-step', appearance);
    title.textContent = appearance ? '选个喜欢的听歌界面' : '欢迎来到同频';
    guide.querySelector('#wg-description').textContent = appearance
      ? '选好配色和动效后，这台设备会自动记住。'
      : '选一个你常用的平台扫码登录，或跳过这一步。';
    back.textContent = appearance ? '上一步' : '跳过导览';
    next.textContent = appearance ? '开始听歌' : '下一步 · 选外观';
    content.innerHTML = appearance ? appearanceChoices() : `<div class="wg-platforms">${accountChoices(auth)}</div>
      <p class="wg-tip">也可以稍后在「设置 → 音乐账号」里登录。</p>`;
    if (appearance) bindPlaybackEffectsPicker(content, { focus: false });
    guide.querySelector('.wg-body').scrollTop = 0;
    if (guide.open) title.focus({ preventScroll: true });
  }
  renderStep(false);
  let openingProvider = false;
  guide.addEventListener('close', () => {
    guide.remove();
    // Signing in to a provider temporarily closes the guide and then reopens it.
    if (!openingProvider && !auth.destroyed) onFinish?.();
  }, { once: true });
  guide.addEventListener('change', ({ target }) => {
    if (target.name === 'guide-theme' && target.checked) setTheme(target.value);
  });
  guide.addEventListener('click', async event => {
    if (guide.classList.contains('dialog-slide-closing')) return;
    const button = event.target.closest('button');
    if (!button) {
      if (event.target !== guide) return;
      const box = guide.getBoundingClientRect();
      if (event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom) return;
    }
    const appearance = guide.hasAttribute('data-appearance-step');
    if (button === back && appearance) return renderStep(false);
    if (button === next && !appearance) return renderStep(true);
    const platform = button?.dataset.guidePlatform;
    openingProvider = Boolean(platform);
    await dismissDialog(guide);
    // Leave the top layer free for the provider's own verification window.
    if (platform && !auth.destroyed) {
      await auth.open({ preferredPlatform: platform, afterClose: () => {
        if (!auth.destroyed && !document.querySelector('dialog[open]:not(.ms-profile-dialog)')) {
          showWelcomeGuide(auth, { returnTo: platform, onFinish });
        }
      } });
    }
  });
  document.body.append(guide);
  openSlidingDialog(guide, document.body.classList.contains('compact-music-ui') ? 'bottom' : 'up');
  if (returnTo) guide.querySelector(`[data-guide-platform="${returnTo}"]`)?.focus({ preventScroll: true });
}
