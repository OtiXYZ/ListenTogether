import { dismissDialog, openSlidingDialog } from './dialog-slide.js';

export const MAX_OFFSET_MS = 60_000;

// Positive values delay the lyric. Keep negative cursors until the first line
// actually starts, even when the LRC itself starts at zero.
export function lyricSeconds(audioSeconds, offsetMs = 0) {
  return (audioSeconds * 1000 - offsetMs) / 1000;
}

export function lyricSeekSeconds(lineSeconds, offsetMs = 0) {
  return (lineSeconds * 1000 + offsetMs) / 1000;
}

export function alignOffsetMs(audioSeconds, lineSeconds) {
  return Math.round((audioSeconds - lineSeconds) * 1000);
}

// Local cache identity only. Keep names, file paths and lyric text out of storage.
export function lyricOffsetKey(user, track, data) {
  if (!user?.username || !track?.id || !data?.lrc) return null;
  const version = JSON.stringify([user.username, track.platform, track.id, track.sourceId,
    data.localFile ? 'file' : 'provider', data.sourceId, data.version, data.lrc, data.translation, data.romanization,
    data.wordLyrics?.format, data.wordLyrics?.text]);
  let a = 2166136261, b = 5381;
  for (let i = 0; i < version.length; i++) {
    const code = version.charCodeAt(i);
    a = Math.imul(a ^ code, 16777619);
    b = Math.imul(b, 33) ^ code;
  }
  return 'tongpin-lyric-offset-v1:' + (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}

export function readLyricOffset(key, storage = globalThis.localStorage) {
  const raw = storage.getItem(key);
  const ms = Number(raw);
  return Number.isInteger(ms) && Math.abs(ms) <= MAX_OFFSET_MS ? ms : 0;
}

function label(ms) {
  return ms === 0 ? '0 ms' : (ms < 0 ? '提前 −' : '延后 +') + Math.abs(ms) + ' ms';
}

export class LyricOffset {
  constructor(menu, present, refresh) {
    this.entry = menu.querySelector('[data-lp-more="offset"]');
    this.present = present;
    this.refresh = refresh;
    this.ms = this.saved = 0;
    this.dialog = document.createElement('dialog');
    this.dialog.className = 'lp-more-dialog lp-offset';
    this.dialog.setAttribute('aria-labelledby', 'lp-offset-title');
    this.dialog.innerHTML = `
      <header><h2 id="lp-offset-title">歌词时间校准</h2><button data-offset="cancel">取消</button></header>
      <div class="lp-offset-preview">
        <small>实时预览</small>
        <strong dir="auto"></strong>
        <span dir="auto"></span>
      </div>
      <output aria-live="polite" aria-label="歌词偏移量"></output>
      <div class="lp-offset-steps" role="group" aria-label="调整毫秒数">
        <button data-step="-100">提前 100</button><button data-step="-10">−10</button>
        <button data-step="10">+10</button><button data-step="100">延后 100</button>
      </div>
      <p>负值提前，正值延后。仅影响本机歌词。</p>
      <div class="lp-offset-pick">
        <button data-offset="prev" aria-label="选择上一行">‹</button>
        <button data-offset="align">将这行对齐到现在</button>
        <button data-offset="next" aria-label="选择下一行">›</button>
      </div>
      <p role="status"></p>
      <footer><button data-offset="clear">清除记录</button><button data-offset="zero">归零</button>
        <button data-offset="save" data-tp-glass-ignore>保存</button></footer>`;
    document.body.append(this.dialog);
    this.$ = selector => this.dialog.querySelector(selector);
    this.dialog.addEventListener('click', event => this.handle(event));
    this.dialog.addEventListener('close', () => {
      if (!this.dialog.open && this.key && this.ms !== this.saved) this.preview(this.saved);
    });
    window.addEventListener('storage', event => {
      if (!this.key || (event.key !== this.key && event.key !== null)) return;
      this.reload();
      if (this.dialog.open) this.note('本机记录已更新，请重新调整。');
    });
    this.reset();
  }

  reset() {
    if (this.dialog.open) this.dialog.close();
    this.key = null;
    this.lines = this.translations = null;
    this.$('[role="status"]').textContent = '';
    this.$('output').textContent = '';
    this.$('strong').textContent = '';
    this.$('.lp-offset-preview span').textContent = '';
    this.ms = this.saved = 0;
    this.entry.disabled = true;
    this.entry.querySelector('small').textContent = '暂无时间轴';
  }

  bind(user, track, data, lines, translations) {
    if (!Number.isFinite(lines[0]?.time)) return;
    this.key = lyricOffsetKey(user, track, data);
    if (!this.key) {
      this.entry.querySelector('small').textContent = '请先登录';
      return;
    }
    this.lines = lines;
    this.translations = translations;
    this.source = data.localFile ? '本机文件' : '在线歌词';
    this.entry.disabled = false;
    this.reload(false);
  }

  reload(refresh = true) {
    try {
      this.saved = readLyricOffset(this.key);
      this.unavailable = false;
    } catch {
      this.saved = 0;
      this.unavailable = true;
    }
    this.entry.querySelector('small').textContent = label(this.saved);
    if (refresh) this.preview(this.saved);
    else this.ms = this.saved;
  }

  open() {
    if (!this.key || this.dialog.open) return;
    this.selected = null;
    this.index = -1;
    this.reload();
    this.note();
    openSlidingDialog(this.dialog, 'up');
    this.refresh();
  }

  note(message) {
    this.$('[role="status"]').textContent = message || (this.unavailable
      ? '无法读取本机存储，可临时预览。' : this.source + ' · ' + (this.saved ? '已保存 ' + label(this.saved) : '尚未保存校准'));
  }

  update(index, following) {
    if (!this.dialog.open) return;
    const align = this.$('[data-offset="align"]');
    align.toggleAttribute('disabled', !following);
    const row = this.selected ?? Math.max(0, index);
    const hint = this.selected !== null ? '已选行' : index < 0 ? '即将显示' : '实时预览';
    if (row === this.index && hint === this.hint) return;
    this.hint = hint;
    this.$('small').textContent = hint;
    this.index = row;
    this.$('strong').textContent = this.lines[row].text;
    this.$('.lp-offset-preview span').textContent = this.translations[row] || '';
    this.$('[data-offset="prev"]').disabled = row === 0;
    this.$('[data-offset="next"]').disabled = row === this.lines.length - 1;
  }

  preview(ms) {
    this.ms = ms;
    this.$('output').textContent = label(ms);
    this.$('[data-offset="save"]').disabled = this.unavailable;
    this.$('[data-offset="clear"]').disabled = !this.saved;
    for (const button of this.dialog.querySelectorAll('[data-step]')) {
      button.disabled = Math.abs(ms + Number(button.dataset.step)) > MAX_OFFSET_MS;
    }
    this.refresh();
  }

  handle(event) {
    const button = event.target.closest('button');
    if (!this.key || !button || button.disabled || this.dialog.classList.contains('dialog-slide-closing')) return;
    const action = button.dataset.offset;
    if (action === 'cancel') return void dismissDialog(this.dialog);
    if (action === 'save' || action === 'clear') {
      const value = action === 'clear' ? 0 : this.ms;
      try {
        if (readLyricOffset(this.key) !== this.saved) {
          this.reload();
          this.note('本机记录已更新，请重新调整。');
          return;
        }
        if (value) localStorage.setItem(this.key, String(value));
        else localStorage.removeItem(this.key);
      } catch {
        this.note('本机存储不可用，未能保存。可继续预览或取消。');
        return;
      }
      this.saved = value;
      this.entry.querySelector('small').textContent = label(value);
      this.preview(value);
      return void dismissDialog(this.dialog);
    }
    if (action === 'prev' || action === 'next') {
      this.selected = this.index + (action === 'prev' ? -1 : 1);
      this.note('已选行，点击对齐或微调后恢复跟随。');
      this.refresh();
      return;
    }
    let value = action === 'zero' ? 0 : this.ms + Number(button.dataset.step);
    if (action === 'align') {
      const { elapsed, following } = this.present();
      if (!following) return;
      value = alignOffsetMs(elapsed, this.lines[this.index].time);
    }
    if (!Number.isInteger(value) || Math.abs(value) > MAX_OFFSET_MS) {
      this.note('最多可调整 60 秒，请选择更接近当前进度的歌词。');
      return;
    }
    this.selected = null;
    this.note();
    this.preview(value);
  }
}
