import { dismissDialog, openSlidingDialog } from './dialog-slide.js';
import { setTheme } from './theme.js';

// Web releases can change without changing the installed Android version.
const edition = '2026-12-29.1';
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
    report.setAttribute('aria-labelledby', 'update-title');
    const items = [
      ['list', '歌单可用性查询', '在自建或导入的歌单里点「后台查询全部」，就能继续听歌。回到「我的音乐」查看进度，检查结果后可以生成修复副本。'],
      ['heart', '智能歌单和本地音乐', '在「我的音乐」里，打开「久违的喜欢」重温老歌，也能导入这台设备上的音乐和歌词。'],
      ['users', '一起听，投票再来一次', '点「互动」发个「好听」，或投票让这首歌从头再放一遍。在「听歌报告」里还能邀请朋友一起编辑歌单。'],
      ['music', '按自己的习惯听歌', '独听时可以用 A-B 循环反复听一段，也可以调均衡器、校准歌词，在设置里选择无缝播放或智能交叉淡化。'],
    ];
    const recommendTheme = document.documentElement.dataset.theme !== 'resonance';
    report.innerHTML = `<header>
      <div class="update-date"><span class="tiny-wave" aria-hidden="true"><i></i><i></i><i></i></span>2.2.0 更新报告 · 12 月 29 日</div>
      <h2 id="update-title" tabindex="-1" autofocus>同频，更新啦！</h2>
      <button type="button" class="icon-button" aria-label="关闭更新报告">${icon('close')}</button>
    </header>
    <section tabindex="0" aria-label="本次更新">
      ${recommendTheme ? `<div class="update-theme" data-theme-swatch="resonance">
        <h3>新主题「星律」</h3>
        <p>深色界面</p>
        <button type="button" class="button primary" data-switch-theme="resonance">切换到星律</button>
      </div>` : ''}
      <div class="update-item">${icon('palette')}<div>
        <h3>换个字体</h3>
        <p>打开「我的 → 设置 → 主题」，试试系统字体、YuanSC 或小赖字体。</p>
      </div></div>
      ${items.map(([glyph, title, detail]) => `<div class="update-item">${icon(glyph)}<div><h3>${title}</h3><p>${detail}</p></div></div>`).join('')}
      <p class="update-polish">改进了切歌、暂停和房间同步，减少弱网下跳回上一首的情况。</p>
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
  }
  shown.add(key);
  try { localStorage.setItem(key, edition); } catch { /* Keep the current page usable. */ }
}
