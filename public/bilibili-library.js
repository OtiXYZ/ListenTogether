import { isRandomRoom, roomRequestIds, roomTrackAdded } from './room-playback.js';
import { appPath, isBilibiliMediaURL } from './app-path.js';
import { formatAudioQuality } from './audio-player.js';
import { formatTime } from './room-client.js';

const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const titles = { search: '搜索 B 站视频', link: '添加 B 站视频链接', preview: '试听 B 站音轨' };

function videoCover(cover) {
  try {
    const url = new URL(cover);
    if (url.protocol === 'https:') return escape(url.href);
  } catch { /* Missing cover. */ }
  return appPath('assets/favicon.svg');
}

export class BilibiliLibrary {
  constructor(client, { mode = 'search', track, container, playlistId = null, onQueued, silenceMainAudio } = {}) {
    this.client = client;
    this.results = [];
    this.qualities = new Map();
    this.qualityNodes = new Map();
    this.visibleRows = new Set();
    this.pending = new Set();
    this.playlistId = playlistId;
    this.onQueued = onQueued;
    this.silenceMainAudio = silenceMainAudio;

    const search = mode === 'search';
    const form = search
      ? `<form class="song-search-form" data-bili-form="search" role="search">
          <div class="search-field"><input type="search" id="bilibili-search" name="value" required maxlength="80" placeholder="搜索视频标题或关键词…" aria-label="搜索 B 站视频" autocomplete="off" enterkeyhint="search"><button class="search-submit">搜索</button></div>
        </form><p class="bilibili-quality-note">音质按当前 B 站授权查询。</p>`
      : mode === 'link'
        ? `<form data-bili-form="link"><label class="form-label" for="bilibili-link">视频分享链接</label>
            <div class="bilibili-link-field"><input class="text-input" id="bilibili-link" name="value" required maxlength="2000" placeholder="粘贴 B 站视频分享链接"><button class="button primary">添加</button></div>
          </form>`
        : '';
    const content = document.createElement('div');
    this.content = content;
    content.className = `bilibili-content${container ? '' : ' dialog-body'}${search ? ' song-search-body' : ''}`;
    content.innerHTML = `
      ${form}
      <p class="bilibili-status" role="status"></p>
      ${mode !== 'link' ? '<section class="bilibili-preview" hidden><strong></strong><small></small><audio controls preload="none"></audio></section>' : ''}
      ${search ? '<div class="search-results bilibili-results" aria-label="搜索结果"><p class="empty-state">输入视频标题或关键词开始搜索。</p></div>' : ''}`;
    this.status = content.querySelector('.bilibili-status');
    this.preview = content.querySelector('.bilibili-preview');
    this.audio = this.preview?.querySelector('audio');
    this.audio?.addEventListener('play', () => {
      if (this.previewRequest && !this.audio.paused && !this.releaseMainAudio) {
        this.releaseMainAudio = this.silenceMainAudio?.();
        this.status.textContent = this.releaseMainAudio ? '正在试听，主播放器暂时静音。' : '正在试听。';
      }
    });
    this.audio?.addEventListener('pause', () => {
      if (!this.previewRequest || !this.audio.paused || this.audio.ended || this.audio.error) return;
      this.resumeMainAudio();
      this.status.textContent = '试听已暂停。';
    });
    this.audio?.addEventListener('ended', () => {
      if (!this.previewRequest || !this.audio.ended) return;
      this.resumeMainAudio();
      this.status.textContent = '试听已结束。';
    });
    this.audio?.addEventListener('error', () => {
      if (!this.previewRequest || !this.audio.error) return;
      this.resumeMainAudio();
      this.status.textContent = '试听播放失败，请重新加载。';
    });
    this.resultsPane = content.querySelector('.bilibili-results');
    if (this.resultsPane && typeof IntersectionObserver === 'function') {
      this.qualityObserver = new IntersectionObserver(entries => {
        for (const { target, isIntersecting } of entries) {
          if (!target.isConnected) continue;
          if (isIntersecting) this.visibleRows.add(target.dataset.biliQuality);
          else this.visibleRows.delete(target.dataset.biliQuality);
        }
        void this.loadVisibleQuality();
      }, { root: content });
    }
    content.addEventListener('submit', event => this.submit(event));
    content.addEventListener('click', event => this.click(event));
    if (container) {
      container.append(content);
    } else {
      const dialog = document.createElement('dialog');
      this.dialog = dialog;
      dialog.className = search ? 'bilibili-dialog song-search-dialog' : 'bilibili-dialog';
      dialog.setAttribute('aria-labelledby', 'bilibili-library-title');
      dialog.innerHTML = `<header class="dialog-header"><h2 id="bilibili-library-title">${titles[mode]}</h2><button type="button" class="icon-button" data-bili-action="close" aria-label="关闭">×</button></header>`;
      dialog.querySelector('[data-bili-action="close"]').addEventListener('click', () => dialog.close());
      dialog.addEventListener('close', () => this.destroy());
      dialog.append(content);
      document.body.append(dialog);
      dialog.showModal();
      content.querySelector('input')?.focus();
    }
    if (track) void this.previewTrack(track);
  }

  playlistResultState(state) {
    const playlist = state.playlists?.find(item => item.id === this.playlistId);
    return { ids: new Set(playlist?.tracks.map(track => track.id)), disabled: !playlist || state.connected === false };
  }

  refreshPlaylist() {
    if (!this.results.length) return;
    const state = this.client.getState();
    const target = isRandomRoom(state) ? '点歌池' : state.playbackScope === 'room' ? '房间' : '待播列表';
    for (const button of this.resultsPane.querySelectorAll('[data-bili-action="queue"]')) {
      const added = roomTrackAdded(state, button.dataset.id);
      button.disabled = added || state.connected === false || this.pending.has(button.dataset.id);
      button.textContent = added ? `已在${target}` : `加入${target}`;
      const track = this.results.find(track => track.id === button.dataset.id);
      button.setAttribute('aria-label', `${added ? '已在' : '加入'}${target}：${track?.title || ''}`);
    }
    if (!this.playlistId) return;
    const { ids, disabled } = this.playlistResultState(state);
    for (const button of this.resultsPane.querySelectorAll('[data-bili-action="playlist-add"]')) {
      const added = ids.has(button.dataset.id);
      const unavailable = added || disabled || this.pending.has(button.dataset.id);
      const label = added ? '已加入' : '加入歌单';
      if (button.disabled !== unavailable) button.disabled = unavailable;
      if (button.textContent !== label) button.textContent = label;
    }
  }

  renderResults(emptyMessage) {
    if (this.closed) return;
    const state = this.client.getState();
    const savedIds = new Set((state.bilibiliVideos || []).map(track => track.id));
    const queuedIds = new Set([...(isRandomRoom(state) ? [] : [state.currentId]), ...roomRequestIds(state)]);
    const inRoom = state.playbackScope === 'room';
    const queueTarget = isRandomRoom(state) ? '点歌池' : inRoom ? '房间' : '待播列表';
    const playlist = this.playlistId ? this.playlistResultState(state) : null;
    const focused = this.resultsPane.contains(document.activeElement)
      ? document.activeElement.closest('button[data-bili-action][data-id]') : null;
    this.qualityObserver?.disconnect();
    this.visibleRows.clear();
    this.qualityNodes.clear();
    this.resultsPane.innerHTML = this.results.map(track => {
      const id = escape(track.id);
      const title = escape(track.title);
      const saved = savedIds.has(track.id);
      const queued = queuedIds.has(track.id);
      const pending = this.pending.has(track.id);
      return `<div class="search-result bilibili-result">
        <div class="queue-track"><img class="queue-cover" src="${videoCover(track.cover)}" alt="" width="40" height="40" loading="lazy" referrerpolicy="no-referrer"><div class="queue-track-info">
          <strong><span class="song-name" title="${title}">${title}</span><span class="platform-badge bilibili" aria-label="来自 B 站"><i aria-hidden="true">B</i>B 站</span></strong>
          <small>${escape(track.artist)} · ${formatTime(track.duration)}</small>
          <span class="bilibili-result-quality" data-bili-quality="${id}">${escape(this.qualities.get(track.id) || '等待查询音质')}</span>
        </div></div>
        <div class="bilibili-actions">
          <button type="button" class="button outline" data-bili-action="preview" data-id="${id}" aria-label="试听 ${title}">试听</button>
          ${playlist ? `<button type="button" class="button outline" data-bili-action="playlist-add" data-id="${id}" aria-label="将 ${title} 加入歌单" ${playlist.ids.has(track.id) || playlist.disabled || pending ? 'disabled' : ''}>${playlist.ids.has(track.id) ? '已加入' : '加入歌单'}</button>`
          : `<button type="button" class="button outline" data-bili-action="save" data-id="${id}" aria-label="收藏 ${title}" ${saved || pending ? 'disabled' : ''}>${saved ? '已收藏' : '收藏'}</button>
          <button type="button" class="button outline" data-bili-action="queue" data-id="${id}" aria-label="${queued ? '已在' : '加入'}${queueTarget}：${title}" ${queued || pending || state.connected === false ? 'disabled' : ''}>${inRoom ? (queued ? '已点歌' : '点歌') : (queued ? '已在待播' : '加入待播')}</button>`}
        </div>
      </div>`;
    }).join('') || `<p class="empty-state">${escape(emptyMessage || '没有找到匹配的视频。')}</p>`;
    for (const node of this.resultsPane.querySelectorAll('[data-bili-quality]')) {
      const id = node.dataset.biliQuality;
      this.qualityNodes.set(id, node);
      if (this.qualities.has(id)) continue;
      if (this.qualityObserver) this.qualityObserver.observe(node);
      else this.visibleRows.add(id);
    }
    if (!this.qualityObserver) void this.loadVisibleQuality();
    if (focused) {
      const buttons = [...this.resultsPane.querySelectorAll('button[data-id]')];
      const replacement = buttons.find(button => button.dataset.id === focused.dataset.id
        && button.dataset.biliAction === focused.dataset.biliAction && !button.disabled);
      (replacement || this.content.querySelector('input'))?.focus({ preventScroll: true });
    }
  }

  async loadVisibleQuality() {
    const search = this.searchRequest;
    if (!search || search.signal.aborted || this.closed || this.qualitySearch === search) return;
    this.qualitySearch = search;
    try {
      // Resolve one visible result at a time so scrolling does not send a burst of CDN probes.
      while (!search.signal.aborted && !this.closed) {
        const id = [...this.visibleRows].find(candidate => !this.qualities.has(candidate));
        if (!id) break;
        const node = this.qualityNodes.get(id);
        if (node) node.textContent = '查询音质中…';
        let label = '暂未查到音质';
        try {
          const quality = await this.client.getBilibiliAudioQuality(id, { signal: search.signal });
          label = formatAudioQuality({ quality }) || '音质未确认';
        } catch { /* A failed check should not hide the search result or its actions. */ }
        if (search.signal.aborted || this.closed) break;
        this.qualities.set(id, label);
        const current = this.qualityNodes.get(id);
        if (current) current.textContent = label;
      }
    } finally {
      if (this.qualitySearch === search) this.qualitySearch = null;
    }
  }

  resumeMainAudio() {
    this.releaseMainAudio?.();
    this.releaseMainAudio = null;
  }

  stopPreview() {
    this.previewRequest?.abort();
    this.previewRequest = null;
    if (!this.audio) return;
    this.audio.pause();
    this.resumeMainAudio();
    this.audio.removeAttribute('src');
    this.audio.load();
    this.preview.hidden = true;
  }

  destroy() {
    if (this.closed) return;
    this.closed = true;
    this.searchRequest?.abort();
    this.qualityObserver?.disconnect();
    this.stopPreview();
    (this.dialog || this.content).remove();
  }

  async previewTrack(track) {
    this.stopPreview();
    const request = new AbortController();
    this.previewRequest = request;
    this.status.textContent = '正在准备试听…';
    try {
      const result = await this.client.resolveTrack(track.id, { quality: 'auto', signal: request.signal, preview: true });
      if (request.signal.aborted || this.closed) return;
      const url = new URL(result.url);
      if (!isBilibiliMediaURL(url) || result.kind !== 'full') throw new Error('该视频暂时无法试听。');
      this.preview.querySelector('strong').textContent = track.title;
      this.preview.querySelector('small').textContent = formatAudioQuality(result);
      this.audio.src = url.href;
      this.preview.hidden = false;
      try {
        await this.audio.play();
      } catch {
        if (!request.signal.aborted) {
          this.resumeMainAudio();
          this.status.textContent = this.audio.error ? '试听播放失败，请重新加载。' : '音轨已加载，可点击播放。';
        }
      }
    } catch (error) {
      if (!request.signal.aborted && !this.closed) this.status.textContent = error.message || '试听失败，请重试。';
    }
  }

  async submit(event) {
    const form = event.target.closest('form[data-bili-form]');
    if (!form) return;
    event.preventDefault();
    const input = form.elements.value;
    const value = input.value.trim();
    const button = form.querySelector('button');
    if (!value || button.disabled || this.closed) return;
    button.disabled = true;
    try {
      if (form.dataset.biliForm === 'link') {
        this.status.textContent = '正在添加视频…';
        const track = await this.client.saveBilibiliVideo({ url: value });
        input.value = '';
        this.status.textContent = `已收藏《${track.title}》。`;
        return;
      }
      this.searchRequest?.abort();
      this.stopPreview();
      const request = new AbortController();
      this.searchRequest = request;
      if (this.onQueued) input.blur();
      this.results = [];
      this.qualities.clear();
      this.content.scrollTop = 0;
      this.resultsPane.scrollTop = 0;
      this.status.textContent = '正在搜索 B 站视频…';
      this.renderResults('正在查询 B 站…');
      const response = await this.client.searchTracks(value, { platform: 'bilibili', signal: request.signal });
      if (request.signal.aborted || this.closed) return;
      this.results = response.tracks;
      const failed = response.platforms.some(platform => platform.state === 'error');
      this.status.textContent = failed ? 'B 站搜索暂时不可用，请稍后重试。' : `找到 ${this.results.length} 条结果。`;
      this.renderResults(failed ? '请重新搜索。' : undefined);
    } catch (error) {
      if (error?.name === 'AbortError' || this.closed) return;
      this.status.textContent = error.message || '操作失败，请重试。';
      if (this.resultsPane) this.renderResults('请重新搜索。');
    } finally {
      button.disabled = false;
    }
  }

  async click(event) {
    const button = event.target.closest('button[data-bili-action]');
    if (!button || button.disabled || this.closed) return;
    const { biliAction, id } = button.dataset;
    const track = this.results.find(result => result.id === id);
    if (!track) return;
    if (biliAction === 'preview') {
      await this.previewTrack(track);
      return;
    }
    if (this.pending.has(id)) return;
    this.pending.add(id);
    button.disabled = true;
    try {
      if (biliAction === 'playlist-add') {
        const playlist = await this.client.addPlaylistTrack(this.playlistId, id);
        if (!this.closed) this.status.textContent = `已加入《${playlist.name}》。`;
        return;
      }
      if (biliAction === 'queue') {
        this.stopPreview();
        const state = this.client.getState();
        const queueTarget = isRandomRoom(state) ? '点歌池' : state.playbackScope === 'room' ? '房间' : '待播列表';
        await this.client.addTrack(id);
        if (!this.closed) {
          this.status.textContent = `《${track.title}》已加入${queueTarget}。`;
          this.onQueued?.(track);
        }
      } else {
        const saved = await this.client.saveBilibiliVideo({ trackId: id });
        if (!this.closed) this.status.textContent = `已收藏《${saved.title}》。`;
      }
    } catch (error) {
      if (!this.closed) this.status.textContent = error.message || '操作失败，请重试。';
    } finally {
      this.pending.delete(id);
      this.renderResults();
    }
  }
}
