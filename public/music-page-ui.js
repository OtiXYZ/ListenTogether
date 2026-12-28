import { dismissDialog, openSlidingDialog } from './dialog-slide.js';
import { kugouSongURL, kugouDiscoveryCover, roomKugouRequest } from './catalog-sources.js';
import { soloKugouLookup } from './song-versions.js';
import { trackVipBadge } from './vip-badges.js';

const labels = { artist: '歌手', album: '专辑', radio: '单曲电台', chart: '榜单' };
const sources = { netease: '网易云', qq: 'QQ 音乐', kugou: '酷狗音乐', bodian: '波点音乐', bilibili: 'B 站' };

export const kugouTypes = { song: '歌曲', artist: '歌手', album: '专辑', playlist: '歌单', charts: '榜单' };

export function kugouDiscoveryRows(type, items, esc) {
  if (type === 'hot' || type === 'suggest') {
    const name = type === 'hot' ? '酷狗热搜' : '相关搜索';
    return items.length ? `<div class="kugou-keywords" aria-label="${name}">${items.map(({ title }) =>
      `<button type="button" data-action="kugou-keyword" data-keyword="${esc(title)}">${esc(title)}</button>`).join('')}</div>` : '';
  }
  return items.map(item => {
    const cover = kugouDiscoveryCover(item.cover);
    return `<div class="search-result"><div class="queue-track">
      ${cover ? `<img class="queue-cover" src="${esc(cover)}" alt="" width="40" height="40" loading="lazy" referrerpolicy="no-referrer">` : ''}
      <div class="queue-track-info"><strong><span class="song-name">${esc(item.title)}</span></strong><small>${esc(item.subtitle || '')}</small></div>
      </div><button type="button" class="button outline" data-action="kugou-open" data-id="${esc(item.id)}"
        aria-label="${type === 'playlist' ? '导入' : '查看'}${esc(item.title)}">${type === 'playlist' ? '导入歌单' : '查看'}</button></div>`;
  }).join('');
}

export class MusicPagePanel {
  constructor({ escape, renderClose, playPage, onCatalogVersions }) {
    this.escape = escape;
    this.playPage = playPage;
    this.onCatalogVersions = onCatalogVersions;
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
      const { scopeVersion, sourceSharing } = client.getState();
      this.scope = scopeVersion;
      this.stack = [];
      let sharing = sourceSharing?.kugou?.active;
      this.unsubscribe = client.subscribe(state => {
        if (state.scopeVersion !== scopeVersion) return void dismissDialog(this.dialog);
        if (sharing !== state.sourceSharing?.kugou?.active) {
          sharing = state.sourceSharing?.kugou?.active;
          if (this.page && !this.busy) this.render();
        }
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
      const cover = kugouDiscoveryCover(source);
      if (cover) return `<img src="${this.escape(cover)}" alt="" loading="lazy" referrerpolicy="no-referrer">`;
      const url = new URL(source);
      if (url.protocol !== 'https:' || url.username || url.password || url.port
        || !(url.hostname.endsWith('.music.126.net') || ['y.gtimg.cn', 'i0.hdslb.com', 'i1.hdslb.com', 'i2.hdslb.com'].includes(url.hostname))) return '';
      return `<img src="${this.escape(url.href)}" alt="" loading="lazy">`;
    } catch { return ''; }
  }

  render() {
    const page = this.page;
    const esc = this.escape;
    const state = this.client.getState();
    const solo = state.playbackScope === 'solo';
    const trackInfo = track => {
      const info = `<strong class="track-vip-title"><bdi>${esc(track.title)}</bdi>${trackVipBadge(track)}</strong><span>${esc(track.artist)} · ${esc(sources[track.platform])}</span>`;
      if (!this.onCatalogVersions || !soloKugouLookup(track, state)) return `<div>${info}</div>`;
      return `<button class="catalog-find" type="button" data-music-page="versions" data-id="${esc(track.id)}"
        aria-label="查找${esc(track.title)}的同版本" aria-haspopup="dialog" ${state.connected === false ? 'disabled' : ''}>
        <span>${info}</span><b>找同版</b></button>`;
    };
    const restrictedTrack = track => track.catalogOnly && !roomKugouRequest(track, state);
    const playLabels = { album: '播放整张专辑', radio: '播放电台', chart: '播放榜单', artist: '播放热门歌曲' };
    const restricted = page.tracks.filter(restrictedTrack).length;
    this.dialog.querySelector('[data-page-body]').innerHTML = `
      <div class="music-library-controls">${this.back()}
        ${this.image(page.cover)}${page.view !== 'radio' ? `<span>${esc(sources[page.platform])}</span>` : ''}
        ${solo && page.tracks.length > restricted ? `<button class="button primary" data-music-page="play">${restricted || page.truncated ? '播放可用歌曲' : playLabels[page.view]}</button>` : ''}
      </div>
      ${restricted ? `<p class="form-hint">${restricted} 首仅提供曲目信息，播放时将跳过。</p>` : ''}
      ${page.fromLibrary ? '<p class="form-hint">相似歌曲较少，已补充收藏、最近播放或首页精选。</p>' : ''}
      ${page.truncated ? '<p class="form-hint">平台仅返回了部分歌曲。</p>' : ''}
      ${page.view === 'artist' && page.albums.length ? `<section><h3>专辑</h3><div class="music-page-albums">${page.albums.map(album => `
        <button type="button" class="button outline" data-music-page="album" data-id="${esc(album.id)}">${this.image(album.cover)}<span>${esc(album.title)}</span></button>`).join('')}</div></section><h3>热门歌曲</h3>` : ''}
      ${page.tracks.length ? `<ol class="music-library-tracks">${page.tracks.map(track => `
        <li>${trackInfo(track)}
          ${restrictedTrack(track)
            ? `<a class="button outline" href="${esc(kugouSongURL(track.sourceId))}" target="_blank" rel="noopener noreferrer">原曲页 ↗</a>`
            : `<button type="button" class="button outline" data-music-page="${solo ? 'play' : 'queue'}" data-id="${esc(track.id)}">${solo ? '播放' : '点这首'}</button>`}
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
    if (action === 'versions') {
      const track = this.page.tracks.find(item => item.id === button.dataset.id);
      const state = this.client.getState();
      if (state.connected !== false && !state.scopeChanging && soloKugouLookup(track, state)) this.onCatalogVersions?.(track);
      return;
    }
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
