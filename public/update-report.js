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
      ['music', '试试全屏封面', '用星律的「经典 · AM 风格」听歌，让封面铺满屏幕上方。在「我的 → 设置 → 播放页 → 手机竖屏布局」选择「全屏封面」。'],
      ['palette', '换个字体', '打开「我的 → 设置 → 主题」，试试系统字体、YuanSC 或小赖字体。'],
      ['search', '听歌识曲与多平台找同版', '在支持识曲的站点，点「全平台 → 识曲」。经你同意，最多 8 秒的环境录音会发给 AudD 识别。搜歌时也能比较同版音源，换到有权完整播放的版本。'],
      ['list', '歌单可用性查询', '点「后台查询全部」，边听边查重复、缺资料或只能试听的歌。到「我的音乐」查看进度，还能生成修复副本，保留原歌单。'],
      ['heart', '智能歌单和本地音乐', '打开「久违的喜欢」重听收藏里超过 30 天没听的歌，也能自定规则。导入本地音乐时可补全资料、配上同名 LRC 歌词，音频留在本机。'],
      ['settings', '音源优先级与播放详情', '在「音乐账号」查询会员状态，到「本机播放音质」调整音源优先级，或用单曲记忆保存选择。点「更多 → 播放详情」看实际音质、缓冲和降档原因。'],
      ['volume', '独听时的切歌和音效', '独听现场专辑时，用无缝播放缩短曲间停顿。听混合歌单时，试试智能交叉淡化。想调人声和低音，可以用十段均衡器。'],
      ['clock', 'A-B 循环与歌词时间校准', '在「更多」里标出起点和终点，反复听一段。歌词快了或慢了，选中一句，听到开头时点「将这行对齐到现在」。'],
      ['play', '桌面歌词与迷你播放器', '在支持的电脑上，用桌面歌词或歌词画中画跟唱。桌面小组件可以控制播放，分享屏幕时还能隐藏歌名、封面和房间信息。'],
      ['users', '一起听，投票再来一次', '点「互动」发个「好听」或「鼓掌」。还没听够？点「再来一次」发起 30 秒重播投票，通过后大家一起从头听。'],
      ['room', '房间点歌与全员可播检测', '房间里有已验证的酷狗会员在线时，其他人也能点酷狗会员歌曲。全员可播检测只显示可播人数，听不了时可单独换源。'],
      ['sparkles', '三种房间随机播放方式', '「公平随机」每人每轮一首，「加权随机」让点歌多的人更容易被抽中，「均衡随机」让每次抽人时大家机会均等。'],
      ['user', '听歌报告与双人专属空间', '在「我的 → 听歌报告」看月报和年度回忆，记录可暂停或清除。点右上角邀请朋友一起编辑歌单、互相留歌。双方开启记录后还能看共听日历。'],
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
      ${items.map(([glyph, title, detail]) => `<div class="update-item">${icon(glyph)}<div><h3>${title}</h3><p>${detail}</p></div></div>`).join('')}
      <p class="update-polish">修复了 Android 启动误报、旧搜索结果覆盖新结果、刷新歌单少歌、切换账号后会员标识残留、房间重复投票和可播状态误报。手机横屏能滑到待播列表底部，切换歌词时的黑边和首页封面边缘的白弧也已修复。</p>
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
