import { isBilibiliMediaURL } from './app-path.js';
import { formatTime } from './room-client.js';

const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));

export class BilibiliLibrary {
  constructor(client) {
    this.client = client;
    this.results = [];
    this.dialog = document.createElement('dialog');
    this.dialog.className = 'bilibili-dialog';
    this.dialog.setAttribute('aria-labelledby', 'bilibili-library-title');
    this.dialog.innerHTML = `
      <header><h2 id="bilibili-library-title">收藏的 B 站视频</h2><button type="button" data-bili-action="close" aria-label="关闭">×</button></header>
      <div class="bilibili-content">
        <p>收藏视频的音轨，可以在这里试听，或加入房间一起听。</p>
        <form data-bili-form="link">
          <label for="bilibili-link">添加单条视频链接</label>
          <div><input id="bilibili-link" name="value" required maxlength="2000" placeholder="粘贴 B 站视频分享链接"><button>添加</button></div>
        </form>
        <form data-bili-form="search">
          <label for="bilibili-search">搜索 B 站视频</label>
          <div><input type="search" id="bilibili-search" name="value" required maxlength="80" placeholder="标题或关键词"><button>搜索</button></div>
        </form>
        <p class="bilibili-status" role="status"></p>
        <section class="bilibili-preview" hidden><strong></strong><audio controls preload="none"></audio></section>
        <section class="bilibili-results" hidden><h3>搜索结果</h3><div></div></section>
        <section class="bilibili-saved"><h3>我的收藏</h3><div></div></section>
      </div>`;
    this.status = this.dialog.querySelector('.bilibili-status');
    this.preview = this.dialog.querySelector('.bilibili-preview');
    this.audio = this.preview.querySelector('audio');
    this.dialog.addEventListener('submit', event => this.submit(event));
    this.dialog.addEventListener('click', event => this.click(event));
    this.dialog.addEventListener('close', () => this.destroy());
    document.body.append(this.dialog);
    this.render();
    this.dialog.showModal();
  }

  render() {
    if (this.closed) return;
    const saved = this.client.getState().bilibiliVideos || [];
    const savedIds = new Set(saved.map(track => track.id));
    const rows = (tracks, collection) => tracks.map(track => {
      const id = escape(track.id);
      return `<div class="bilibili-row">
        <div><strong>${escape(track.title)}</strong><small>${escape(track.artist)} · ${formatTime(track.duration)}</small></div>
        <div class="bilibili-actions">
          <button type="button" data-bili-action="preview" data-id="${id}">试听</button>
          ${collection ? `<button type="button" data-bili-action="remove" data-id="${id}">取消收藏</button>` : `<button type="button" data-bili-action="save" data-id="${id}" ${savedIds.has(track.id) ? 'disabled' : ''}>${savedIds.has(track.id) ? '已收藏' : '收藏'}</button>`}
          <button type="button" data-bili-action="queue" data-id="${id}">一起听</button>
        </div>
      </div>`;
    }).join('');
    const results = this.dialog.querySelector('.bilibili-results');
    results.hidden = !this.searched;
    results.querySelector('div').innerHTML = rows(this.results, false) || '<p>没有找到匹配的视频。</p>';
    this.dialog.querySelector('.bilibili-saved > div').innerHTML = rows(saved, true) || '<p>这里还没有收藏的视频。</p>';
  }

  stopPreview() {
    this.previewRequest?.abort();
    this.previewRequest = null;
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.audio.load();
    this.preview.hidden = true;
  }

  destroy() {
    if (this.closed) return;
    this.closed = true;
    this.searchRequest?.abort();
    this.stopPreview();
    this.dialog.remove();
  }

  async submit(event) {
    const form = event.target.closest('form[data-bili-form]');
    if (!form) return;
    event.preventDefault();
    const input = form.elements.value;
    const value = input.value.trim();
    if (!value || this.closed) return;
    const button = form.querySelector('button');
    button.disabled = true;
    try {
      if (form.dataset.biliForm === 'link') {
        const track = await this.client.saveBilibiliVideo({ url: value });
        input.value = '';
        this.status.textContent = `已收藏《${track.title}》。`;
      } else {
        this.searchRequest?.abort();
        const request = new AbortController();
        this.searchRequest = request;
        this.status.textContent = '正在搜索 B 站视频…';
        const response = await this.client.searchTracks(value, { platform: 'bilibili', signal: request.signal });
        if (request.signal.aborted || this.closed) return;
        this.results = response.tracks;
        this.searched = true;
        const failed = response.platforms.some(platform => platform.state === 'error');
        this.status.textContent = failed ? 'B 站搜索暂时不可用，请稍后重试。' : `找到 ${this.results.length} 条结果。`;
      }
      this.render();
    } catch (error) {
      if (error?.name !== 'AbortError' && !this.closed) this.status.textContent = error.message || '操作失败，请重试。';
    } finally {
      button.disabled = false;
    }
  }

  async click(event) {
    const button = event.target.closest('button[data-bili-action]');
    if (!button || button.disabled || this.closed) return;
    const { biliAction, id } = button.dataset;
    if (biliAction === 'close') { this.dialog.close(); return; }
    const saved = (this.client.getState().bilibiliVideos || []).find(track => track.id === id);
    const track = saved || this.results.find(track => track.id === id);
    if (!track) return;
    button.disabled = true;
    try {
      if (biliAction === 'preview') {
        this.stopPreview();
        const request = new AbortController();
        this.previewRequest = request;
        this.status.textContent = '正在准备试听…';
        const result = await this.client.resolveTrack(id, { quality: 'standard', signal: request.signal, preview: true });
        if (request.signal.aborted || this.closed) return;
        const url = new URL(result.url);
        if (!isBilibiliMediaURL(url) || result.kind !== 'full') throw new Error('该视频暂时无法试听。');
        this.preview.querySelector('strong').textContent = track.title;
        this.audio.src = url.href;
        this.preview.hidden = false;
        try {
          await this.audio.play();
          if (!request.signal.aborted) this.status.textContent = '试听仅在本机播放。';
        } catch {
          if (!request.signal.aborted) this.status.textContent = this.audio.error ? '试听播放失败，请重新加载。' : '音轨已加载，可点击播放。';
        }
        return;
      }
      if (biliAction === 'remove') {
        if (saved) await this.client.toggleLike(id);
        this.status.textContent = '已取消收藏。';
      } else {
        const selected = saved || await this.client.saveBilibiliVideo({ trackId: id });
        if (biliAction === 'queue') {
          this.stopPreview();
          await this.client.addTrack(selected.id);
          this.status.textContent = `《${selected.title}》已加入房间。`;
        } else this.status.textContent = `已收藏《${selected.title}》。`;
      }
      this.render();
    } catch (error) {
      if (error?.name !== 'AbortError' && !this.closed) this.status.textContent = error.message || '操作失败，请重试。';
    } finally {
      button.disabled = false;
    }
  }
}
