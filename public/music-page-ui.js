import { neteaseArtworkPath } from './track-artwork.js';
import { detailMarkup, detailSections, listenerPage } from './music-detail.js';
import { dismissDialog, openSlidingDialog } from './dialog-slide.js';
import { kugouSongURL, kugouDiscoveryCover, roomKugouRequest } from './catalog-sources.js';
import { soloKugouLookup } from './song-versions.js';
import { trackVipBadge } from './vip-badges.js';

const labels = { user: '用户主页', artist: '歌手', album: '专辑', radio: '单曲电台', chart: '榜单' };
const sources = { netease: '网易云', qq: 'QQ 音乐', kugou: '酷狗音乐', bodian: '波点音乐', bilibili: 'B 站' };

export const catalogTypes = { song: '歌曲', artist: '歌手', album: '专辑' };
export const kugouTypes = { ...catalogTypes, playlist: '歌单', charts: '榜单' };

function catalogCover(source) {
  if (!source) return '';
  const cover = kugouDiscoveryCover(source);
  if (cover) return cover;
  try {
    const url = new URL(source);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return '';
    if (url.hostname.endsWith('.music.126.net') || ['y.gtimg.cn', 'y.qq.com', 'qpic.y.qq.com', 'i0.hdslb.com', 'i1.hdslb.com', 'i2.hdslb.com'].includes(url.hostname)) return url.href;
  } catch { /* Unknown cover metadata uses the placeholder. */ }
  return '';
}

export function kugouDiscoveryRows(type, items, esc) {
  if (type === 'hot' || type === 'suggest') {
    const name = type === 'hot' ? '酷狗热搜' : '相关搜索';
    return items.length ? `<div class="kugou-keywords" aria-label="${name}">${items.map(({ title }) =>
      `<button type="button" data-action="kugou-keyword" data-keyword="${esc(title)}">${esc(title)}</button>`).join('')}</div>` : '';
  }
  return items.map(item => {
    const cover = catalogCover(item.cover);
    const origin = item.platforms?.length > 1 ? item.platforms.map(name => sources[name]).join(' / ') : sources[item.platform];
    const subtitle = [origin, item.subtitle].filter(Boolean).join(' · ');
    const playlist = type === 'playlist';
    const action = playlist ? '导入歌单' : '查看';
    return `<button type="button" class="search-result mp-catalog-result" data-action="kugou-open"
      data-platform="${esc(item.platform || 'kugou')}" data-id="${esc(item.id)}" aria-haspopup="dialog">
      <span class="queue-track">
        ${cover ? `<img class="queue-cover${type === 'artist' ? ' mp-round' : ''}" src="${esc(cover)}" alt="" width="40" height="40" loading="lazy" referrerpolicy="no-referrer">` : ''}
        <span class="queue-track-info"><strong><bdi class="song-name">${esc(item.title)}</bdi></strong><small>${esc(subtitle)}</small></span>
      </span>
      <span class="button outline">${action}</span>
    </button>`;
  }).join('');
}

const isDetail = view => ['artist', 'album', 'user'].includes(view);

export class MusicPagePanel {
  constructor({ escape, renderClose, playPage, onCatalogVersions, getTrack, playLibrary, openPlaylist, openReports }) {
    this.escape = escape;
    this.getTrack = getTrack;
    this.playLibrary = playLibrary;
    this.openPlaylist = openPlaylist;
    this.openReports = openReports;
    this.playPage = playPage;
    this.onCatalogVersions = onCatalogVersions;
    this.dialog = document.createElement('dialog');
    this.dialog.className = 'music-library-dialog';
    this.dialog.setAttribute('aria-labelledby', 'music-page-title');
    this.dialog.innerHTML = `<header class="dialog-header">
      <button type="button" class="mp-back" data-music-page="back" aria-label="返回上一页" hidden>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12H4m7-7-7 7 7 7"/></svg>
      </button>
      <h2 id="music-page-title"></h2>${renderClose()}
      </header>
      <div class="dialog-body"><p class="form-error" role="status"></p><div data-page-body></div></div>`;
    this.dialog.addEventListener('click', event => this.click(event));
    this.dialog.addEventListener('error', event => {
      if (event.target.matches?.('.mp-portrait img, .mp-thumb img, .mp-tile-art img')) event.target.remove();
    }, true);
    this.dialog.addEventListener('input', event => {
      if (event.target.matches('[data-mp-filter]')) this.filter(event.target.value);
    });
    this.dialog.addEventListener('cancel', event => {
      if (!this.stack.length) return;
      event.preventDefault();
      this.back();
    });
    this.dialog.addEventListener('close', () => {
      if (this.dialog.open) return;
      this.finishSlide?.();
      this.loading = false;
      this.page = this.query = null;
      this.stack = [];
      this.dialog.querySelector('[data-page-body]').replaceChildren();
      this.request?.abort();
      this.request = null;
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
      let sharing = sourceSharing?.kugou?.active;
      this.unsubscribe = client.subscribe(state => {
        if (state.scopeVersion !== scopeVersion || !state.user) return void dismissDialog(this.dialog);
        if (this.page?.view === 'user' && !this.page.self) {
          if (!state.members.some(member => (member.id || member.username) === this.query.userId)) {
            return void dismissDialog(this.dialog);
          }
        }
        if (sharing !== state.sourceSharing?.kugou?.active) {
          sharing = state.sourceSharing?.kugou?.active;
          if (this.page && !this.busy) this.render();
        }
      });
      const detail = isDetail(query.view);
      this.dialog.classList.toggle('mp-detail', detail);
      this.dialog.querySelector('.mp-back').hidden = !detail;
      openSlidingDialog(this.dialog, detail ? 'right' : 'up');
    }
    this.stack = [];
    return this.load(query);
  }

  back() {
    if (!this.stack.length) return dismissDialog(this.dialog);
    if (this.busy) return;
    const body = this.dialog.querySelector('.dialog-body');
    if (this.loading) {
      if (this.stack.at(-1)?.query !== this.query) return;
      this.request?.abort();
      this.loading = false;
      body.removeAttribute('aria-busy');
      this.stack.pop();
      return;
    }
    const previous = this.stack.at(-1);
    void this.load(previous.query, previous);
  }

  async load(query, restore = {}) {
    this.finishSlide?.();
    const detail = isDetail(query.view);
    const navigating = detail && this.dialog.classList.contains('mp-detail') && Boolean(this.page);
    const body = this.dialog.querySelector('.dialog-body');
    this.loading = navigating;
    body.removeAttribute('aria-busy');
    this.request?.abort();
    const controller = new AbortController();
    this.request = controller;
    const prepare = () => {
      if (restore.query) this.stack.pop();
      this.query = query;
      this.section = restore.section;
      this.filterText = restore.filter || '';
      this.page = null;
      this.busy = false;
      this.dialog.classList.toggle('mp-detail', detail);
      const back = this.dialog.querySelector('.mp-back');
      back.hidden = !detail && !this.stack.length;
      back.toggleAttribute('data-root', !this.stack.length);
      this.dialog.querySelector('h2').textContent = query.view === 'user' && query.userId === this.client.getState().user?.username
        ? '我的主页' : labels[query.view];
      this.message('');
      body.scrollTop = 0;
    };
    if (navigating) {
      body.setAttribute('aria-busy', 'true');
    } else {
      prepare();
      this.dialog.querySelector('[data-page-body]').textContent = '正在读取音乐资料…';
    }
    let page, failure;
    try {
      // A quick return should keep the exact same interleaved order, even if
      // a different catalog is momentarily slower than on the way in.
      if (restore.artist && Date.now() < restore.expires) page = restore.artist;
      else if (query.view === 'user') page = listenerPage(this.client.getState(), query.userId, this.getTrack);
      else page = await this.client.musicPage(query, { signal: controller.signal });
    } catch (error) {
      if (controller.signal.aborted) return;
      failure = error;
    }
    if (controller.signal.aborted || this.request !== controller || !this.dialog.open) return;
    this.loading = false;
    body.removeAttribute('aria-busy');
    if (navigating) {
      this.slide(body, Boolean(restore.query));
      prepare();
    }
    if (failure) {
      this.message(failure.message);
      this.dialog.querySelector('[data-page-body]').innerHTML = '<button class="button outline" data-music-page="retry">重试</button>';
      return;
    }
    this.page = page;
    this.artistExpires = restore.artist === page ? restore.expires : Date.now() + 60_000;
    if (!detail) this.dialog.querySelector('h2').textContent = page.title || labels[page.view];
    this.render();
    if (restore.scroll) body.scrollTop = restore.scroll;
    if (restore.focus) {
      const target = [...body.querySelectorAll('[data-music-page]')].find(node =>
        node.dataset.musicPage === restore.focus.action && node.dataset.id === restore.focus.id
        && node.dataset.platform === restore.focus.platform && node.dataset.track === restore.focus.track);
      target?.focus({ preventScroll: true });
    } else if (navigating) {
      this.dialog.querySelector('.mp-back').focus({ preventScroll: true });
    }
  }

  // Keep the old, already laid-out content in its own scroller until both pages finish moving.
  slide(body, returning) {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const header = this.dialog.querySelector('.dialog-header');
    const oldHeader = header.cloneNode(true);
    oldHeader.inert = true;
    oldHeader.querySelector('h2').removeAttribute('id');
    const outgoing = body.cloneNode(false);
    outgoing.inert = true;
    const scroll = body.scrollTop;
    for (const child of [...body.children]) {
      child.replaceWith(child.cloneNode(false));
      outgoing.append(child);
    }
    this.dialog.append(oldHeader, outgoing);
    outgoing.scrollTop = scroll;
    this.dialog.classList.add('mp-sliding');
    const style = getComputedStyle(this.dialog);
    const timing = {
      duration: 320, fill: 'both',
      easing: style.getPropertyValue('--dialog-slide-easing').trim() || 'ease-out',
    };
    const offset = returning ? -100 : 100;
    const shift = percent => ({ transform: `translateX(${percent}%)` });
    const moves = [
      ...[header, body].map(el => el.animate([shift(offset), shift(0)], timing)),
      ...[oldHeader, outgoing].map(el => el.animate([shift(0), shift(-offset)], timing)),
    ];
    const finish = () => {
      if (this.finishSlide !== finish) return;
      this.finishSlide = null;
      oldHeader.remove();
      outgoing.remove();
      this.dialog.classList.remove('mp-sliding');
      for (const move of moves) move.cancel();
    };
    this.finishSlide = finish;
    Promise.allSettled(moves.map(move => move.finished)).then(finish);
  }

  message(message) { this.dialog.querySelector('.form-error').textContent = message; }
  filter(value) {
    this.filterText = value;
    const body = this.dialog.querySelector('[data-page-body]');
    const word = value.trim().toLocaleLowerCase();
    let matches = 0;
    for (const item of body.querySelectorAll('.mp-song')) {
      item.hidden = !item.textContent.toLocaleLowerCase().includes(word);
      if (!item.hidden) matches++;
    }
    const empty = body.querySelector('.mp-songs + .mp-empty');
    if (empty) empty.hidden = matches > 0;
  }

  image(source, id) {
    if (!source && id) {
      const url = neteaseArtworkPath(id, path => this.client.playbackPath?.(path) || path);
      if (url) return `<img src="${this.escape(url)}" alt="" loading="lazy">`;
    }
    const cover = catalogCover(source);
    return cover ? `<img src="${this.escape(cover)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '';
  }

  render() {
    const page = this.page;
    const esc = this.escape;
    const state = this.client.getState();
    const solo = state.playbackScope === 'solo';
    const body = this.dialog.querySelector('[data-page-body]');
    if (['artist','album','user'].includes(page.view)) {
      this.section ??= detailSections(page)[0][0];
      const source = page.platforms?.length > 1 ? page.platforms.map(name => sources[name]).join(' / ') : sources[page.platform];
      body.innerHTML = detailMarkup(page, state, { escape: esc, source,
        image: (cover, id) => this.image(cover, id), section: this.section, versions: this.onCatalogVersions });
      if (this.filterText) {
        const field = body.querySelector('[data-mp-filter]');
        if (field) { field.value = this.filterText; this.filter(this.filterText); }
      }
      return;
    }
    const restrictedTrack = track => track.catalogOnly && !roomKugouRequest(track, state);
    const playLabels = { radio:'播放电台', chart:'播放榜单' };
    const restricted = page.tracks.filter(restrictedTrack).length;
    body.innerHTML = `
      <div class="music-library-controls">
        ${this.image(page.cover)}${page.view !== 'radio' ? `<span>${esc(sources[page.platform])}</span>` : ''}
        ${solo && page.tracks.length > restricted ? `<button class="button primary" data-music-page="play">${restricted || page.truncated ? '播放可用歌曲' : playLabels[page.view]}</button>` : ''}
      </div>
      ${restricted ? `<p class="form-hint">${restricted} 首仅提供曲目信息，播放时将跳过。</p>` : ''}
      ${page.fromLibrary ? '<p class="form-hint">相似歌曲较少，已补充收藏、最近播放或首页精选。</p>' : ''}
      ${page.truncated ? '<p class="form-hint">平台仅返回了部分歌曲。</p>' : ''}
      ${page.tracks.length ? `<ol class="music-library-tracks">${page.tracks.map(track => `
        <li><div><strong class="track-vip-title"><bdi>${esc(track.title)}</bdi>${trackVipBadge(track)}</strong><span>${esc(track.artist)} · ${esc(sources[track.platform])}</span></div>
          ${restrictedTrack(track)
            ? `<a class="button outline" href="${esc(kugouSongURL(track.sourceId))}" target="_blank" rel="noopener noreferrer">原曲页 ↗</a>`
            : `<button type="button" class="button outline" data-music-page="${solo ? 'play' : 'queue'}" data-id="${esc(track.id)}">${solo ? '播放' : '点这首'}</button>`}
        </li>`).join('')}</ol>` : '<p>暂时没有找到可列出的歌曲。</p>'}`;
  }

  async click(event) {
    const button = event.target.closest('[data-music-page]');
    const action = button?.dataset.musicPage;
    if (!action || !this.client) return;
    if (action === 'close') { await dismissDialog(this.dialog); return; }
    if (this.busy) return;
    if (action === 'retry') return this.load(this.query, { section:this.section, filter:this.filterText });
    if (action === 'back') return this.back();
    if (this.loading || !this.page) return;
    const id = button.dataset.id;
    if (action === 'section') {
      if (this.section === id) return;
      this.section = id;
      this.message('');
      this.filterText = '';
      this.render();
      this.dialog.querySelector('[aria-pressed=true]')?.focus({ preventScroll: true });
      return;
    }
    if (action === 'album' || action === 'artist') {
      const platform = button.dataset.platform || this.page.platform;
      const query = button.dataset.track ? {view:action, trackId:button.dataset.track}
        : {view:action, platform, catalogId:id};
      const previous = this.stack.at(-1);
      if (previous?.query.view === action && previous.query.platform === platform && previous.query.catalogId && previous.query.catalogId === id) return this.back();
      this.stack.push({ query:this.query, section:this.section, filter:this.filterText,
        ...(this.page.view === 'artist' && { artist: this.page, expires: this.artistExpires }),
        scroll:this.dialog.querySelector('.dialog-body').scrollTop, focus:{action,id,track:button.dataset.track,platform:button.dataset.platform} });
      return this.load(query);
    }
    if (action === 'playlist' || action === 'report') {
      const client = this.client;
      await dismissDialog(this.dialog);
      if (client.getState().scopeVersion !== this.scope) return;
      if (action === 'playlist') this.openPlaylist?.(id);
      else this.openReports?.();
      return;
    }
    if (action === 'versions') {
      const track = (this.page.self ? this.page.history.concat(this.page.liked) : this.page.tracks).find(item => item.id === id);
      const state = this.client.getState();
      if (state.connected !== false && !state.scopeChanging && soloKugouLookup(track, state)) this.onCatalogVersions?.(track);
      return;
    }
    const request = this.request;
    const client = this.client;
    const current = client.getState();
    if (current.connected === false || current.scopeChanging || current.scopeVersion !== this.scope) {
      this.message('连接状态已变化，请稍后重试。');
      return;
    }
    this.busy = true;
    button.disabled = true;
    this.message('');
    try {
      if (action === 'play') {
        const ok = this.page.self ? await this.playLibrary(this.section, id) : await this.playPage(this.page.pageId, id);
        if (this.request !== request) return;
        if (ok === false) button.disabled = false;
        else await dismissDialog(this.dialog);
      } else if (action === 'queue') {
        await client.addTrack(id, this.page.pageId ? { pageId:this.page.pageId } : {});
        if (this.request !== request) return;
        button.textContent = '已点歌';
      }
    } catch (error) {
      if (this.request !== request) return;
      button.disabled = false;
      this.message(error.message);
    } finally { if (this.request === request) this.busy = false; }
  }
}
