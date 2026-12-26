import { dismissDialog, openSlidingDialog } from './dialog-slide.js';

// Web releases can change without changing the installed Android version.
const edition = '2026-12-27.1';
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
      ['music', '加载时也能取消播放', '点播放后，即使音源还在加载，也能随时取消。切歌或暂停后，上一首不会因为加载完成又突然响起。'],
      ['users', '房间播放更稳定', '遇到网络延迟时，先前的请求不再把房间切回旧歌。独听时，切换随机播放也会保留你重新加到队尾的歌。'],
      ['list', '酷狗音乐', state.kugouDiscovery
        ? '扫码连接酷狗，可以直接从个人音乐库选歌。获取不到整曲时，提示会说明是需要重新连接，还是当前账号没有播放权限。'
        : '改进了酷狗音源的时长和试听检查，避免把不完整的版本当成整首歌。'],
      ['room', 'Apple Music', state.appleMusicConfigured
        ? '连接自己的订阅后，可以粘贴单曲链接选歌。一起听时，也可以为自己选择可用的酷狗音源。'
        : '本站暂未开放 Apple Music 登录和播放。'],
      ['music', 'QQ 音乐和网易云音乐', '保留 QQ 音乐 VIP 标识，修复部分歌曲已有可用音源却仍提示无法播放的问题。'],
    ];
    report.innerHTML = `<header>
      <div class="update-date"><span class="tiny-wave" aria-hidden="true"><i></i><i></i><i></i></span>2.1.2 更新报告 · 12 月 27 日</div>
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
