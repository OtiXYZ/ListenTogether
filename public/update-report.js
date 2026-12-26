import { dismissDialog, openSlidingDialog } from './dialog-slide.js';

// Web releases can change without changing the installed Android version.
const edition = '2026-12-26.2';
const shown = new Set();

export function showUpdateReport(state, icon, { review = false, newcomer = false } = {}) {
  const username = state?.user?.username;
  if (!username || document.querySelector('.update-report[open]')) return;
  const key = 'tongpin-update-report:' + username;
  if (!review) {
    if (shown.has(key)) return;
    try { if (localStorage.getItem(key) === edition) return; } catch { /* Page memory only. */ }
    // A new listener gets the guide instead. An invitation takes priority until the next visit.
    if (!newcomer && document.querySelector('dialog[open]')) return;
  }
  if (!newcomer) {
    const report = document.createElement('dialog');
    report.className = 'update-report';
    report.setAttribute('data-tp-glass-ignore', '');
    report.setAttribute('aria-labelledby', 'update-title');
    const items = [
      ['music', '补齐 QQ 音乐 VIP 标识', '打开已保存的歌单，就会自动核对屏幕附近的歌曲，无需重新导入。推荐、榜单和专辑页也会显示会员标识。'],
      ['music', '酷狗音乐和波点音乐', state.kugouDiscovery
        ? '扫码连接酷狗，听歌、看歌词、导入歌单。搜索时也能选择波点音乐。'
        : '可以搜索酷狗和波点音乐，也能导入酷狗公开歌单。'],
      ['users', '一起听有大厅了', '在大厅查看房间和在线人数，点进房间一起听。建房时也可以设置口令。'],
      ['clock', '从上次那首歌接着听', '点首页卡片，直接回到最近歌单里的那首歌。没有歌单时，就打开上次听的歌。'],
      ['list', '网易云歌单最多能导入 2,000 首', '之前只导入了 500 首的歌单，更新或重新导入就能补上后面的歌。'],
      ['room', 'Apple Music', state.appleMusicConfigured
        ? '在「音乐账号」连接自己的订阅。一起听时，每个人都能为这首歌选择可用的音源。'
        : '「音乐账号」已新增入口，本站暂未开放登录和播放。'],
    ];
    report.innerHTML = `<header>
      <div class="update-date"><span class="tiny-wave" aria-hidden="true"><i></i><i></i><i></i></span>2.1.1 更新报告 · 12 月 26 日</div>
      <h2 id="update-title" tabindex="-1" autofocus>同频，更新啦！</h2>
      <button type="button" class="icon-button" aria-label="关闭更新报告">${icon('close')}</button>
    </header>
    <section tabindex="0" aria-label="本次更新">
      ${items.map(([glyph, title, detail]) => `<div class="update-item">${icon(glyph)}<div><h3>${title}</h3><p>${detail}</p></div></div>`).join('')}
      <p class="update-polish">手机浏览器暂时读到 0 秒时，播放器会稍等片刻再核对时长，减少误报。</p>
    </section>
    <footer><button type="button" class="button primary">知道了</button></footer>`;
    report.addEventListener('close', () => report.remove(), { once: true });
    report.addEventListener('click', event => {
      if (!event.target.closest('button')) {
        if (event.target !== report) return;
        const { left, right, top, bottom } = report.getBoundingClientRect();
        if (event.clientX >= left && event.clientX <= right && event.clientY >= top && event.clientY <= bottom) return;
      }
      void dismissDialog(report);
    });
    document.body.append(report);
    openSlidingDialog(report, document.body.classList.contains('compact-music-ui') ? 'bottom' : 'up');
  }
  shown.add(key);
  try { localStorage.setItem(key, edition); } catch { /* Keep the current page usable. */ }
}
