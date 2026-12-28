import { loopTime, MIN_INTERVAL } from './ab-loop.js';
import { dismissDialog, openSlidingDialog } from './dialog-slide.js';

function marker(point) {
  const name = point.toUpperCase();
  return `<button type="button" data-ab-mark="${point}" title="用当前时间标记 ${name} 点"
    aria-label="用当前时间标记 ${name} 点">${name}</button>`;
}

function editor(point) {
  const name = point.toUpperCase();
  return `<div class="ab-point">
    ${marker(point)}<output for="ab-${point}">未标记</output>
    <button type="button" data-ab-step="-0.1" aria-label="${name} 点提前 0.1 秒">−</button>
    <button type="button" data-ab-step="0.1" aria-label="${name} 点推后 0.1 秒">＋</button>
    <input type="range" id="ab-${point}" aria-label="${name} 点时间" min="0" step="0.1" data-tp-glass-ignore>
  </div>`;
}

export class ABLoopControls {
  constructor(page) {
    this.page = page;
    this.more = page.moreDialog.querySelector('.lp-ab-state');
    const times = page.$('.lp-times');
    this.strip = document.createElement('div');
    this.strip.className = 'lp-ab';
    this.strip.hidden = true;
    this.strip.innerHTML = `${marker('a')}
      <button type="button" data-ab-open aria-haspopup="dialog" aria-label="设置 A-B 循环">A-B 循环</button>
      ${marker('b')}<i hidden aria-hidden="true"><b>A</b><b>B</b></i><span class="lp-sr" role="status"></span>`;
    times.querySelector('.lp-duration').before(this.strip);
    this.panel = document.createElement('dialog');
    this.panel.className = 'lp-more-dialog ab-panel';
    this.panel.setAttribute('aria-labelledby', 'ab-title');
    this.panel.innerHTML = `
      <header><h2 id="ab-title">A-B 循环</h2><button type="button" data-ab-close aria-label="关闭循环设置">完成</button></header>
      <p class="ab-hint">在播放到起点和终点时依次点 A、B，间隔至少 1 秒。拖动滑块或用方向键微调。</p>
      ${editor('a')}${editor('b')}
      <label class="ab-limit">播放选段<select aria-label="播放选段次数">
        <option value="0">持续循环</option>${[2,3,5,10].map(n=>`<option value="${n}">${n} 次</option>`).join('')}
      </select></label>
      <p role="status" class="ab-message"></p>
      <div class="ab-actions">
        <button type="button" data-ab-clear>清除</button>
        <button type="button" data-ab-toggle>停止循环</button>
      </div>`;
    document.body.append(this.panel);
    const progress = page.$('.lp-progress');
    progress.addEventListener('input', () => this.loop?.beginDrag());
    for (const event of ['pointercancel', 'blur']) {
      progress.addEventListener(event, () => this.loop?.cancelDrag());
    }
    page.dialog.addEventListener('close', () => {
      this.loop?.cancelDrag();
      this.panel.close();
    });
    for (const root of [this.panel, this.strip]) {
      root.addEventListener('click', event => {
        const button = event.target.closest('button');
        if (!button || !this.loop) return;
        if (button.dataset.abMark) {
          this.loop.mark(button.dataset.abMark);
          // Marking a new A suspends the active loop. Keep B reachable in the editor.
          if (root === this.strip && (!this.loop.active || this.loop.message)) this.open();
        }
        if (button.hasAttribute('data-ab-open')) this.open();
        if (button.hasAttribute('data-ab-close')) void dismissDialog(this.panel);
        if (button.hasAttribute('data-ab-clear')) this.loop.clear();
        if (button.hasAttribute('data-ab-toggle')) {
          if (this.loop.active) this.loop.stop();
          else this.loop.start();
        }
      });
    }
    for (const point of ['a', 'b']) {
      const input = this.panel.querySelector('#ab-' + point);
      input.addEventListener('input', () => this.loop.adjust(point, input.valueAsNumber));
      for (const button of input.parentElement.querySelectorAll('[data-ab-step]')) {
        button.addEventListener('click', () => this.loop.adjust(point, this.loop[point] + Number(button.dataset.abStep)));
      }
    }
    const select = this.panel.querySelector('select');
    select.addEventListener('change', () => this.loop.setLimit(Number(select.value)));
  }

  open() {
    if (!this.page.dialog.open || this.page.preview || !this.page.state.solo || !this.loop) return;
    this.render(this.loop);
    openSlidingDialog(this.panel, 'up');
  }

  render(loop) {
    this.loop = loop.destroyed ? null : loop;
    if ((loop.destroyed || loop.solo === false) && this.panel.open) this.panel.close();
    const { a, b, duration, active, limit, count, pending } = loop;
    const showStrip = active && loop.solo && !loop.destroyed;
    const signature = [a, b, duration, showStrip, limit, count, Boolean(pending), loop.ready, loop.message].join('|');
    if (this.previous === signature) return;
    this.previous = signature;
    this.strip.hidden = !showStrip;
    const progress = limit ? `${count}/${limit}` : `${count} 次`;
    const summary = active ? '循环 ' + progress : b != null ? '已停 · ' + progress : a != null ? '等待 B 点' : '未开启';
    this.strip.toggleAttribute('data-active', active);
    const shortcut = this.strip.querySelector('[data-ab-open]');
    if (showStrip) shortcut.title = 'A ' + loopTime(a) + '，B ' + loopTime(b);
    if (showStrip && shortcut.textContent !== summary) {
      shortcut.textContent = summary;
      shortcut.setAttribute('aria-label', '设置 A-B 循环，' + summary);
    }
    if (this.more.textContent !== summary) this.more.textContent = summary;
    const band = this.strip.querySelector('i');
    band.hidden = a == null;
    if (a != null) {
      band.style.left = a / duration * 100 + '%';
      band.style.width = ((b ?? a) - a) / duration * 100 + '%';
      band.toggleAttribute('data-end', b != null);
    }
    for (const point of ['a', 'b']) {
      const value = loop[point];
      const input = this.panel.querySelector('#ab-' + point);
      const row = input.parentElement;
      const display = loopTime(value);
      const output = row.querySelector('output');
      if (output.textContent !== display) output.textContent = display;
      input.disabled = value == null || !loop.ready || Boolean(pending);
      input.min = point === 'a' ? 0 : ((a || 0) + MIN_INTERVAL).toFixed(1);
      input.max = (Math.max(+input.min, point === 'a' ? (b ?? duration) - MIN_INTERVAL : duration) || 0).toFixed(1);
      if (value != null && input.valueAsNumber !== value) input.value = value;
      input.setAttribute('aria-valuetext', display);
      for (const button of row.querySelectorAll('[data-ab-step]')) {
        button.disabled = input.disabled || (Number(button.dataset.abStep) < 0 ? value <= +input.min : value >= +input.max);
      }
      for (const root of [this.strip, row]) {
        const mark = root.querySelector('[data-ab-mark="' + point + '"]');
        mark.disabled = !loop.ready || Boolean(pending) || (point === 'b' && a == null);
        mark.setAttribute('aria-label', '用当前时间标记 ' + point.toUpperCase() + ' 点，' + display);
        mark.toggleAttribute('data-marked', value != null);
      }
    }
    this.panel.querySelector('select').value = String(limit);
    this.panel.querySelector('[data-ab-clear]').disabled = a == null;
    const toggle = this.panel.querySelector('[data-ab-toggle]');
    toggle.disabled = b == null || Boolean(pending);
    toggle.textContent = active ? '停止循环' : '从 A 重新开始';
    const message = loop.message || (!loop.ready ? '需要本机完整音源，时长至少 1 秒。'
      : b != null ? summary + ' · ' + loopTime(b - a) + ' / 段' : a == null ? '先标记起点 A。' : '继续播放或拖动进度，再标记 B。');
    const live = this.panel.querySelector('.ab-message');
    if (live.textContent !== message) live.textContent = message;
    const readout = this.strip.querySelector('[role="status"]');
    const text = a == null ? loop.message : 'A ' + loopTime(a) + '，B ' + loopTime(b) + '，' + summary;
    if (readout.textContent !== text) readout.textContent = text;
  }
}
