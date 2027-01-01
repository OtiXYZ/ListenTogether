import { dismissDialog, openSlidingDialog } from './dialog-slide.js';
import { setTheme } from './theme.js';

// Web releases can change without changing the installed Android version.
const edition = '2.2.6';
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
    ['radar', '网易云私人雷达', '连接网易云音乐账号后，在「首页 → 平台推荐」即可打开你的「网易云 · 私人雷达」，独听或一起听都能直接点选。'],
    ['info', '按会话与授权隔离', '私人雷达先校验登录状态，按当前会话与凭据独立缓存，断开或切换账号后自动隐藏并丢弃在途请求。'],
    ['disc', '沿用 2.2.5 客户端能力', '继续包含酷狗概念版扫码切换与 Android 13+ 系统空间音频输出支持。'],
  ];
  const recommendTheme = document.documentElement.dataset.theme !== 'resonance';
  report.innerHTML = `<header>
    <div class="update-date"><span class="tiny-wave" aria-hidden="true"><i></i><i></i><i></i></span>${edition} 更新报告 · <strong>网易云私人雷达</strong></div>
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
    <p class="update-polish">私人雷达曲目与顺序取决于当前授权的网易云账号，建议与同期客户端比对。</p>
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
