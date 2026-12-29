import { dismissDialog, openSlidingDialog } from './dialog-slide.js';
import { setTheme } from './theme.js';

// Web releases can change without changing the installed Android version.
const edition = '2.2.3';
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
    ['music', '本地音乐也能全屏听', '点迷你播放器展开完整播放页，切歌、拖动进度、看歌词都和在线听歌一样。没有封面时，迷你播放器会显示音符。'],
    ['search', '给本地歌曲找歌词', '在「本地音乐 → 导入音乐」开启「自动查找 LRC」，导入、刷新曲库和播放时会联网查找缺失的歌词。也能在播放页的「更多」里单独查找。'],
    ['list', '看公告，读图文', '公告支持 Markdown 和配图，点图片就能放大查看。各端滚动条也换成了跟随主题的细滑块。'],
  ];
  const recommendTheme = document.documentElement.dataset.theme !== 'resonance';
  report.innerHTML = `<header>
    <div class="update-date"><span class="tiny-wave" aria-hidden="true"><i></i><i></i><i></i></span>${edition} 更新报告 · <strong>本地音乐</strong></div>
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
    <p class="update-polish">调整了 Mac 侧栏和播放页的间距，拉开了听歌报告中「制作分享卡」按钮与下方说明的距离。</p>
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
