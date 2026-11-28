import { dismissDialog, openSlidingDialog } from './dialog-slide.js';

const labels = { artist: '歌手', album: '专辑', radio: '单曲电台' };
const sources = { netease: '网易云', qq: 'QQ 音乐', bilibili: 'B 站' };

export class MusicPagePanel {
  constructor({ escape, renderClose, playPage }) {
    this.escape = escape;
    this.playPage = playPage;
    this.dialog = document.createElement('dialog');
    this.dialog.className = 'music-library-dialog';
    this.dialog.setAttribute('aria-labelledby', 'music-page-title');
    this.dialog.innerHTML = `<header class="dialog-header"><h2 id="music-page-title"></h2>${renderClose()}</header>
      <div class="dialog-body"><p class="form-error" role="status"></p><div data-page-body></div></div>`;
    this.dialog.addEventListener('click', event => this.click(event));
    this.dialog.addEventListener('close', () => {
      this.request?.abort();
      this.client = null;
      this.unsubscribe?.();
    });
    document.body.append(this.dialog);
  }

  open(client, query) {
    if (!client) return;
    if (!this.dialog.open) {
      this.client = client;
      const { scopeVersion } = client.getState();
      this.scope = scopeVersion;
      this.stack = [];
      this.unsubscribe = client.subscribe(state => {
        if (state.scopeVersion !== scopeVersion) void dismissDialog(this.dialog);
      });
      openSlidingDialog(this.dialog, 'up');
    }
    this.load(query);
  }

  async load(query) {
    this.query = query;
    this.page = null;
    this.busy = false;
    this.request?.abort();
    const controller = new AbortController();
    this.request = controller;
    const title = this.dialog.querySelector('h2');
    title.textContent = labels[query.view];
    this.message('');
    this.dialog.querySelector('[data-page-body]').textContent = '正在读取音乐资料…';
    try {
      const page = await this.client.musicPage(query, { signal: controller.signal });
      if (!controller.signal.aborted && this.request === controller) {
        this.page = page;
        title.textContent = page.title;
        this.render();
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        this.message(error.message);
        this.dialog.querySelector('[data-page-body]').innerHTML = this.back() + '<button class="button outline" data-music-page="retry">重试</button>';
      }
    }
  }

  message(message) { this.dialog.querySelector('.form-error').textContent = message; }
  back() { return this.stack.length ? '<button class="button outline" data-music-page="back">返回歌手页</button>' : ''; }

  image(source) {
    try {
      const url = new URL(source);
      if (url.protocol !== 'https:' || url.username || url.password || url.port
        || !(url.hostname.endsWith('.music.126.net') || ['y.gtimg.cn', 'i0.hdslb.com', 'i1.hdslb.com', 'i2.hdslb.com'].includes(url.hostname))) return '';
      return `<img src="${this.escape(url.href)}" alt="" loading="lazy">`;
    } catch { return ''; }
  }

  render() {
    const page = this.page;
    const esc = this.escape;
    const solo = this.client.getState().playbackScope === 'solo';
    this.dialog.querySelector('[data-page-body]').innerHTML = `
      <div class="music-library-controls">${this.back()}
        ${this.image(page.cover)}${page.view !== 'radio' ? `<span>${esc(sources[page.platform])}</span>` : ''}
        ${solo && page.tracks.length ? `<button class="button primary" data-music-page="play">${page.view === 'album' ? '播放整张专辑' : page.view === 'radio' ? '播放电台' : '播放热门歌曲'}</button>` : ''}
      </div>
      ${page.fromLibrary ? '<p class="form-hint">相似歌曲较少，已补充收藏、最近播放或首页精选。</p>' : ''}
      ${page.truncated ? '<p class="form-hint">平台仅返回了部分歌曲。</p>' : ''}
      ${page.view === 'artist' && page.albums.length ? `<section><h3>专辑</h3><div class="music-page-albums">${page.albums.map(album => `
        <button type="button" class="button outline" data-music-page="album" data-id="${esc(album.id)}">${this.image(album.cover)}<span>${esc(album.title)}</span></button>`).join('')}</div></section><h3>热门歌曲</h3>` : ''}
      ${page.tracks.length ? `<ol class="music-library-tracks">${page.tracks.map(track => `
        <li><div><strong>${esc(track.title)}</strong><span>${esc(track.artist)} · ${esc(sources[track.platform])}</span></div>
          <button type="button" class="button outline" data-music-page="${solo ? 'play' : 'queue'}" data-id="${esc(track.id)}">${solo ? '播放' : '点这首'}</button>
        </li>`).join('')}</ol>` : '<p>暂时没有找到可列出的歌曲。</p>'}`;
  }

  async click(event) {
    const button = event.target.closest('[data-music-page]');
    const action = button?.dataset.musicPage;
    if (!action || !this.client || this.busy) return;
    if (action === 'close') { await dismissDialog(this.dialog); return; }
    if (action === 'retry') { void this.load(this.query); return; }
    if (action === 'back') { void this.load(this.stack.pop()); return; }
    if (action === 'album') {
      this.stack.push(this.query);
      void this.load({ view: 'album', platform: this.page.platform, catalogId: button.dataset.id });
      return;
    }
    if (!this.page) return;
    this.busy = true;
    button.disabled = true;
    this.message('');
    try {
      if (action === 'play') {
        await this.playPage(this.page.pageId, button.dataset.id);
        await dismissDialog(this.dialog);
      } else if (action === 'queue') {
        await this.client.addTrack(button.dataset.id, { pageId: this.page.pageId });
        button.textContent = '已点歌';
      }
    } catch (error) {
      button.disabled = false;
      this.message(error.message);
    } finally { this.busy = false; }
  }
}
