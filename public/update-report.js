import { dismissDialog, openSlidingDialog } from './dialog-slide.js';
import { setTheme } from './theme.js';

// Web releases can change without changing the installed Android version.
const edition = '2.2.1';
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
    ['music', '从一首歌，听到整张专辑', '点播放页里的专辑名，就能看到整张专辑的曲目。独听时可以从第一首开始放，一起听时可以挑一首点给朋友。'],
    ['search', '记得歌手，忘了歌名？', '在「全平台 → 综合」选「歌手」，搜名字就能在同一页看到多个平台收录的热门歌曲和专辑。想找某张唱片，就选「专辑」。'],
    ['list', '点进专辑，回来接着看', '歌手、专辑和个人主页都能全屏浏览。从专辑返回时，列表会停在刚才的位置。'],
    ['users', '看看朋友点了哪些歌', '点房间成员的头像，就能看到对方在这个房间点的歌。在「我的」点自己的头像，可以看最近播放、喜欢的歌和歌单。'],
    ['sparkles', '动画跟随屏幕刷新率', '优化了播放器展开、收起和歌词滚动。想固定在 60 帧，可以到「我的 → 设置 → 外观 → 动画性能」切换。'],
    ['import', '把整个文件夹拖进本地音乐', '在电脑上打开「我的音乐 → 本地音乐」，拖入音频或整个文件夹。同一文件夹里的同名 LRC、TXT 歌词会自动配对。'],
    ['volume', 'Mac 顶栏歌词', '切到其他应用，菜单栏也会显示当前歌词。长句跟着进度滚动，悬停可看整句，点一下回到播放器。在「我的 → 设置 → 外观」可调整歌词长度。'],
    ['play', '桌面悬浮歌词，移开鼠标只留文字', '鼠标移入时，圆角框会标出拖动范围，右上角会出现关闭按钮。右键可以置顶、锁定位置、切换译文和逐字高亮。'],
  ];
  const recommendTheme = document.documentElement.dataset.theme !== 'resonance';
  report.innerHTML = `<header>
    <div class="update-date"><span class="tiny-wave" aria-hidden="true"><i></i><i></i><i></i></span>${edition} 更新报告 · <strong>Phanes</strong> Update</div>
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
