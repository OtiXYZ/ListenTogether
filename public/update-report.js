import { dismissDialog, openSlidingDialog } from './dialog-slide.js';
import { setTheme } from './theme.js';

// Web releases can change without changing the installed Android version.
const edition = '2.2.4';
const shown = new Set();

export function showUpdateReport(state, icon, { review = false } = {}) {
  const username = state?.user?.username;
  if (!username || document.querySelector('.update-report[open]')) return;
  const key = 'tongpin-update-report:' + username;
  if (!review) {
    if (shown.has(key)) return;
    try { if (localStorage.getItem(key) === edition) return; } catch { /* Page memory only. */ }
    if (document.querySelector('dialog[open]')) return;
  }
  const report = document.createElement('dialog');
  report.className = 'update-report';
  report.setAttribute('aria-labelledby', 'update-title');
  const items = [
    ['info', '会员增益默认关闭', '在「一起听」打开房间，点「会员增益」旁的「声明与设置」，查看实验用途、共享范围和版权联系邮箱。'],
    ['user', '自己选择共享的平台', '确认平台和权利人允许共享后，勾选授权确认，再点对应平台的「确认开启」。只有本次登录的当前房间能使用。'],
    ['close', '随时关闭共享', '点「我在共享」进入管理页，就能关闭对应平台的共享。离房或换绑账号后需要重新确认。'],
  ];
  const recommendTheme = document.documentElement.dataset.theme !== 'resonance';
  report.innerHTML = `<header>
    <div class="update-date"><span class="tiny-wave" aria-hidden="true"><i></i><i></i><i></i></span>${edition} 更新报告 · <strong>会员增益</strong></div>
    <h2 id="update-title" tabindex="-1" autofocus>同频，更新啦！</h2>
    <button type="button" class="icon-button" aria-label="关闭更新报告">${icon('close')}</button>
  </header>
  <section tabindex="0" aria-label="本次更新">
    ${recommendTheme ? `<div class="update-theme" data-theme-swatch="resonance">
      <h3>试试「星律」主题</h3>
      <p>深色界面</p>
      <button type="button" class="button primary" data-switch-theme="resonance">切换到星律</button>
    </div>` : ''}
    ${items.map(([glyph, title, detail]) => `<div class="update-item">${icon(glyph)}<div><h3>${title}</h3><p>${detail}</p></div></div>`).join('')}
    <p class="update-polish">关闭后会停止提供新音源，已经取得的音频可能继续播放。</p>
  </section>
  <footer><button type="button" class="button primary">知道了</button></footer>`;
  report.addEventListener('close', () => report.remove(), { once: true });
  report.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) {
      if (event.target !== report) return;
      const { left, right, top, bottom } = report.getBoundingClientRect();
      if (event.clientX >= left && event.clientX <= right && event.clientY >= top && event.clientY <= bottom) return;
    }
    if (button?.dataset.switchTheme) setTheme(button.dataset.switchTheme);
    void dismissDialog(report);
  });
  document.body.append(report);
  openSlidingDialog(report, document.body.classList.contains('compact-music-ui') ? 'bottom' : 'up');
  shown.add(key);
  try { localStorage.setItem(key, edition); } catch { /* Keep the current page usable. */ }
}
