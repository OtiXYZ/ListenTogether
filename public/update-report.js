import { dismissDialog, openSlidingDialog } from './dialog-slide.js';
import { setTheme } from './theme.js';

// Web releases can change without changing the installed Android version.
const edition = '2.2.5';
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
    ['user', '酷狗概念版扫码', '在「音乐账号 → 酷狗音乐」点「用酷狗概念版扫码」，用概念版扫一扫并确认。要切回酷狗音乐，也可以在这里重新扫码。'],
    ['info', '扫码确认后再切换', '两个版本共用一个连接位置。新账号授权成功后才会替换原连接，取消扫码可以继续使用原账号。'],
    ['volume', 'Android 空间音频', 'Android 13 及以上版本请先更新安装包。连接支持的耳机，在系统中开启空间音频和头部追踪，再切到下一首。'],
  ];
  const recommendTheme = document.documentElement.dataset.theme !== 'resonance';
  report.innerHTML = `<header>
    <div class="update-date"><span class="tiny-wave" aria-hidden="true"><i></i><i></i><i></i></span>${edition} 更新报告 · <strong>酷狗概念版与空间音频</strong></div>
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
    <p class="update-polish">空间效果取决于手机、耳机和音源声道。系统不支持时沿用原播放器。</p>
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
