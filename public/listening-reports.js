import { dismissDialog, openSlidingDialog } from './dialog-slide.js';

const firstReportYear = 2026;
const local = ms => new Date(ms + 28800000).toISOString();
const stamp = ms => local(ms).slice(5, 16).replace('T', ' ');
const percent = (ms, total) => total ? Math.round(ms / total * 100) + '%' : '未知';
const names = { netease: '网易云音乐', qq: 'QQ 音乐', kugou: '酷狗音乐', bilibili: '哔哩哔哩',
  bodian: '波点音乐', unknown: '来源未知' };
const periodName = key => key.slice(0, 4) + ' 年' + (key.length === 4 ? '度回忆' : ' ' + Number(key.slice(5)) + ' 月');
function duration(ms) {
  if (ms < 1000) return ms ? '不足 1 秒' : '0 秒';
  const minutes = Math.floor(ms / 60000);
  return minutes >= 60 ? Math.floor(minutes / 60) + ' 小时 ' + minutes % 60 + ' 分'
    : minutes ? minutes + ' 分 ' + Math.floor(ms / 1000) % 60 + ' 秒' : Math.floor(ms / 1000) + ' 秒';
}

// The export deliberately takes only aggregate scalars. No account, titles,
// timestamps, room labels, remote artwork, network share or tracking link.
export function drawReportCard(canvas, period, { ms, days, songs }) {
  canvas.width = 1080;
  canvas.height = 1350;
  const ctx = canvas.getContext('2d');
  const night = ctx.createLinearGradient(0, 0, 900, 1100);
  night.addColorStop(0, '#102035');
  night.addColorStop(.63, '#224665');
  night.addColorStop(1, '#86677b');
  ctx.fillStyle = night;
  ctx.fillRect(0, 0, 1080, 1350);
  const print = (line, y, size, weight = 500) => {
    ctx.font = weight + ' ' + size + 'px system-ui, sans-serif';
    ctx.fillStyle = '#fff5de';
    ctx.fillText(line, 82, y, 920);
  };
  print('同频   /   听歌报告', 126, 40);
  print(periodName(period), 282, 64);
  print(duration(ms), 445, 106, 700);
  print(`${days} 天有音乐相伴    ·    ${songs} 首歌`, 548, 44);
  ctx.fillStyle = '#ffcb92';
  ctx.beginPath();
  ctx.arc(722, 887, 207, 0, 2 * Math.PI);
  ctx.fill();
  for (let i = 0; i < 38; i++) {
    ctx.beginPath();
    ctx.moveTo(0, 856 + i * 13);
    ctx.bezierCurveTo(350, 580 + i * 22, 620, 1310 - i * 4, 1080, 774 + i * 13);
    ctx.lineTo(1080, 1350);
    ctx.lineTo(0, 1350);
    ctx.fillStyle = '#172f46';
    ctx.fill();
    ctx.strokeStyle = '#94dadb';
    ctx.lineWidth = 2;
    ctx.stroke();
  }
  ctx.fillStyle = '#172f46';
  ctx.fillRect(0, 1190, 1080, 160);
  print('我的听歌回忆', 1280, 38);
}

function summary(r) {
  const peak = r.hours.indexOf(Math.max(...r.hours));
  const solo = percent(r.ms - r.room, r.ms);
  const known = r.ms - r.unknown;
  return `<div class="lr-cover"><span>${r.days} 天有音乐相伴</span>
    <strong>${duration(r.ms)}</strong><span>${r.songs} 首歌 · ${r.plays} 次收听</span>
    <i aria-hidden="true"></i></div>
    <h3>最常听歌的时间</h3>
    <div class="lr-bars">${r.hours.map((value, i) => `<i style="height:${Math.max(2, 100 * value / r.hours[peak])}%"></i>`).join('')}</div>
    <div class="lr-axis"><span>0 时</span><span>6 时</span><span>12 时</span><span>18 时</span><span>24 时</span></div>
    <label class="lr-hour">${peak} 点 · ${duration(r.hours[peak])}
      <input aria-label="探索每小时听歌时长" type="range" min="0" max="23" value="${peak}"></label>
    <div class="lr-split">
      <section><h3>一个人听 · ${solo}</h3><meter aria-label="独听时长占比" max="${r.ms}" value="${r.ms - r.room}"></meter>
        独听 ${duration(r.ms - r.room)}<br>共听 ${percent(r.room, r.ms)} · ${duration(r.room)}</section>
      <section><h3>无损 · ${percent(r.lossless, known)}</h3>
        <meter aria-label="已知音质中的无损时长占比" max="${known || 1}" value="${r.lossless}"></meter>
        无损 ${duration(r.lossless)}<br>音质未知 ${duration(r.unknown)}</section>
    </div>`;
}

function moments(r, escape) {
  return `<h3>值得记住的时刻</h3><ul class="lr-moments">
    <li>${r.peak.date}，听了 ${duration(r.peak.ms)}，是听得最久的一天。</li>
    <li>第一段记录从北京时间 ${stamp(r.first)} 开始。</li>
    ${r.longestRoom ? `<li>${stamp(r.longestRoom.start)}，开启了最长的一次连续共听，共 ${duration(r.longestRoom.ms)}。</li>` : ''}
    ${r.repeat ? `<li>反复听了 ${r.repeat.plays} 次的《${escape(r.repeat.label)}》，是这段时间循环最多的歌。</li>` : ''}
    ${r.discoveryCount ? `<li>首次在记录里听见了 ${r.discoveryCount} 组歌手，包括 ${r.discoveries.map(escape).join('、')}。</li>` : ''}
    </ul>`;
}

function calendar(months) {
  const peak = Math.max(...months);
  return `<h3>十二个月的足迹</h3><div class="lr-calendar">${months.map((ms, i) =>
    `<button data-lr="jump" data-month="${i + 1}" ${ms ? '' : 'disabled'}>
      <span>${i + 1} 月</span><i style="width:${100 * ms / peak}%"></i>${ms ? duration(ms) : '暂无记录'}</button>`).join('')}</div>`;
}

export class ListeningReportsPanel {
  constructor({ escape, closeIcon, chevron, onDuoSpace }) {
    this.onDuoSpace = onDuoSpace;
    this.escape = escape;
    this.dialog = document.createElement('dialog');
    this.dialog.className = 'music-library-dialog listening-reports';
    this.dialog.setAttribute('aria-labelledby', 'lr-title');
    this.dialog.innerHTML = `<header class="dialog-header"><h2 id="lr-title">听歌报告</h2>
      <button type="button" class="lr-duo" data-lr="duo" aria-haspopup="dialog">双人专属空间 ${chevron}</button>
      <button class="icon-button" data-lr="close" aria-label="关闭听歌报告">${closeIcon}</button></header>
      <div class="dialog-body lr-body">
        <div class="lr-nav"><div class="lr-switch" data-tp-glass-ignore><button data-lr="month">月报</button><button data-lr="year">年度回忆</button></div>
        <div class="lr-picker"><button class="icon-button" data-lr="back" aria-label="上一期">${chevron}</button>
          <select aria-label="年份"></select><select aria-label="月份"></select>
          <button class="icon-button" data-lr="next" aria-label="下一期">${chevron}</button></div></div>
        <div role="status" class="lr-message"></div><div class="lr-report"></div>
      </div>`;
    this.confirmation = document.createElement('dialog');
    this.confirmation.setAttribute('aria-labelledby', 'lr-clear-title');
    this.confirmation.innerHTML = `<header class="dialog-header"><h2 id="lr-clear-title">清除听歌报告？</h2>
      <button class="icon-button" aria-label="关闭" data-cancel>${closeIcon}</button></header>
      <div class="dialog-body"><p>将清除所有月份和年度的报告并停止记录。清除后无法恢复。</p>
      <div class="settings-actions"><button class="button outline" data-cancel autofocus>取消</button>
        <button class="button primary" data-clear>确认清除</button></div></div>`;
    this.confirmation.addEventListener('click', async event => {
      const button = event.target.closest('button');
      if (!button || !this.confirmation.open) return;
      const owner = this.recorder;
      await dismissDialog(this.confirmation);
      if (button.hasAttribute('data-clear') && owner && owner === this.recorder && this.dialog.open) void this.load('clear');
    });
    const find = selector => this.dialog.querySelector(selector);
    this.content = find('.lr-report');
    this.status = find('.lr-message');
    this.year = find('[aria-label="年份"]');
    this.month = find('[aria-label="月份"]');
    this.dialog.addEventListener('click', event => {
      const button = event.target.closest('[data-lr]');
      if (button?.dataset.lr === 'jump') {
        this.date = this.date.slice(0, 5) + button.dataset.month.padStart(2, '0');
        this.click('month');
        this.dialog.querySelector('[data-lr=month]').focus();
      } else this.click(button?.dataset.lr);
    });
    this.dialog.addEventListener('change', event => {
      if (event.target === this.month || event.target === this.year) {
        this.date = this.year.value + '-' + this.month.value;
        if (this.date > this.current) this.date = this.current;
        this.load();
      }
    });
    this.dialog.addEventListener('input', ({ target }) => {
      if (target.type === 'range') {
        const hour = Number(target.value), label = `${hour} 点 · ${duration(this.report.hours[hour])}`;
        target.parentNode.firstChild.textContent = label;
        target.setAttribute('aria-valuetext', label);
      }
    });
    this.dialog.addEventListener('close', () => {
      if (this.dialog.open) return;
      this.close();
      document.querySelector('[data-ms-action="listening-reports"]')?.focus({ preventScroll: true });
    });
  }

  open(client) {
    this.recorder = client.listeningReports;
    this.current = this.date = local(client.getState().serverNow || Date.now()).slice(0, 7);
    this.annual = false;
    this.category = 'tracks';
    if (!this.dialog.isConnected) document.body.append(this.dialog);
    openSlidingDialog(this.dialog, 'up');
    this.load();
  }

  close() {
    this.controller?.abort();
    this.confirmation.close();
    this.dialog.close();
    this.report = this.recorder = null;
    this.content.replaceChildren();
    this.status.textContent = '';
  }

  navigate() {
    const year = Number(this.date.slice(0, 4));
    const latest = Number(this.current.slice(0, 4));
    const select = (element, from, to, suffix, value) => {
      element.replaceChildren();
      for (let i = from; i <= to; i++) element.add(new Option(i + suffix, String(i).padStart(2, '0')));
      element.value = value;
    };
    select(this.year, firstReportYear, latest, ' 年', String(year));
    select(this.month, 1, year === latest ? Number(this.current.slice(5)) : 12, ' 月', this.date.slice(5));
    this.month.hidden = this.annual;
    this.period = this.annual ? this.date.slice(0, 4) : this.date;
    for (const action of ['month', 'year']) this.dialog.querySelector('[data-lr=' + action + ']')
      .setAttribute('aria-pressed', this.annual === (action === 'year'));
    this.dialog.querySelector('[data-lr=back]').disabled = this.period === (this.annual ? String(firstReportYear) : firstReportYear + '-01');
    this.dialog.querySelector('[data-lr=next]').disabled = this.current.startsWith(this.period);
  }

  async load(action) {
    this.controller?.abort();
    const controller = this.controller = new AbortController();
    this.navigate();
    this.report = null;
    this.content.replaceChildren();
    this.dialog.scrollTop = 0;
    this.status.textContent = '正在读取听歌报告…';
    try {
      const { report, enabledAt, incomplete } = await this.recorder.read(this.period, controller.signal, action);
      if (controller.signal.aborted) return;
      this.report = report;
      this.status.textContent = incomplete ? '有些片段未能同步，数据可能不完整。' : '';
      this.render(enabledAt);
    } catch {
      if (controller.signal.aborted) return;
      this.status.textContent = '暂时读不到报告，请检查连接后刷新。';
      this.content.innerHTML = '<button class="button outline" data-lr="reload">重新读取</button>';
    }
  }

  render(enabledAt) {
    const r = this.report;
    const start = this.period.length === 4 ? this.period + '-01' : this.period;
    const partial = enabledAt && local(enabledAt).slice(0, 7) >= start && enabledAt > Date.parse(start + '-01T00:00:00+08:00');
    this.content.innerHTML = `${r.ms ? summary(r) + (this.annual ? calendar(r.months) : '') + `<h3>听得最多</h3>
      <p>共听过 ${r.artistCount} 组歌手、${r.albumCount} 张专辑，按播放时长排列。</p>
      <div class="lr-switch" data-tp-glass-ignore>${[['tracks', '歌曲'], ['artists', '歌手'], ['albums', '专辑'], ['sources', '平台']]
        .map(([key, name]) => `<button data-lr="${key}">${name}</button>`).join('')}</div>
      <ol class="lr-rank"></ol>` + moments(r, this.escape) + `<div class="lr-export">
        <button class="button primary" data-lr="card">制作分享卡</button>
        <p>仅在本机生成。只显示年月、听歌时长、天数和歌曲数。</p></div>`
      : `<div class="lr-empty"><h3>${enabledAt ? '这段时间还没有听歌记录' : '把听过的歌留在这里'}</h3>
        <p>${enabledAt ? '播放歌曲后，有效收听片段会自动汇入报告。' : '重新开启后，从下一段有效播放开始记录。'}过去的累计时长和入队记录无法还原为报告。</p></div>`}
      <div class="lr-settings">${partial ? '<p>本期部分时间未开启记录，报告只包含成功同步的播放片段。</p>' : ''}<strong>${enabledAt ? '正在记录 · 本次开启于 ' + local(enabledAt).slice(0, 10) : '报告记录已关闭'}</strong>
        <p>默认开启，可随时暂停。记录期间，账号会保存播放时间、曲目信息、实播平台、音质和独听或共听模式，仅本人可查看。暂停后保留已有报告。</p>
        <div><button class="button outline" data-lr="${enabledAt ? 'pause' : 'enable'}">${enabledAt ? '暂停记录' : '开启记录'}</button>
        <button class="button outline" data-lr="reload">刷新</button>
        ${enabledAt || r.ms || this.recorder.revision ? '<button class="button outline" data-lr="clear">清除报告</button>' : ''}</div>
      </div>
      <details><summary>统计口径与缺失数据</summary>
        <p>按北京时间分段，只统计本机播放器有声推进的整曲片段。多设备重叠时段先到先计。离线、异常退出、暂停记录和旧版本可能造成缺失。</p>
        <p>同一曲目间隔 30 秒内续播合为一次，自然结束后重播另计。同曲不同平台版本可能分开计数。歌手、专辑按已有名称汇总，合作歌手按组合统计，缺失项略过。新歌手以已保存的更早报告为准。</p>
        <p>无损比例按已知实际音质时长计算，未确认部分单列。共听按本人在房间的播放统计，无法确认他人是否出声。最长共听只算连续有效片段。</p>
      </details>`;
    if (r.ms) this.rank(this.category);
  }

  rank(category) {
    this.category = category;
    const list = this.content.querySelector('.lr-rank');
    for (const button of list.previousElementSibling.children) button.setAttribute('aria-pressed', category === button.dataset.lr);
    list.innerHTML = this.report[category].map(item => {
      const title = category === 'sources' ? (Object.hasOwn(names, item.label) ? names[item.label] : '其他平台') : item.label;
      return `<li><span>${this.escape(title)}${item.artist ? `<small>${this.escape(item.artist)}</small>` : ''}</span>
        <b>${category === 'tracks' ? item.plays + ' 次 · ' : ''}${duration(item.ms)}</b><i style="width:${100 * item.ms / this.report.ms}%"></i></li>`;
    }).join('') || '<li>暂缺这部分信息</li>';
  }

  click(action) {
    if (!action) return;
    if (action === 'close') return void dismissDialog(this.dialog);
    if (action === 'duo') return this.onDuoSpace();
    if (['tracks', 'artists', 'albums', 'sources'].includes(action)) return this.rank(action);
    if (action === 'card') {
      const area = this.content.querySelector('.lr-export');
      const canvas = document.createElement('canvas');
      drawReportCard(canvas, this.period, this.report);
      const preview = new Image();
      preview.alt = '匿名听歌分享卡';
      preview.src = canvas.toDataURL('image/png');
      const link = document.createElement('a');
      link.className = 'button primary';
      link.download = '同频-' + this.period + '.png';
      link.href = preview.src;
      link.textContent = '保存图片';
      area.replaceChildren(preview, link, '也可长按图片保存');
      link.focus();
      return;
    }
    if (action === 'clear') {
      if (!this.confirmation.isConnected) document.body.append(this.confirmation);
      openSlidingDialog(this.confirmation, 'up');
      return;
    }
    if (action === 'month' || action === 'year') this.annual = action === 'year';
    else if (action === 'back' || action === 'next') {
      const [year, month] = this.date.split('-').map(Number);
      const delta = (action === 'next' ? 1 : -1) * (this.annual ? 12 : 1);
      this.date = new Date(Date.UTC(year, month - 1 + delta)).toISOString().slice(0, 7);
      if (this.date > this.current) this.date = this.current;
    } else if (!['reload', 'enable', 'pause'].includes(action)) return;
    void this.load(['enable', 'pause'].includes(action) ? action : undefined);
  }
}
