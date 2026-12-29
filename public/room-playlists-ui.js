import { catalogSource, roomKugouRequest } from './catalog-sources.js';
import { dismissDialog, openSlidingDialog } from './dialog-slide.js';
import { trackVipBadge } from './vip-badges.js';

const roomPlaylistOpener = '.ms-room-header [data-ms-action="room-playlists"]';

export class RoomPlaylistsPanel {
  constructor({ escape, renderClose }) {
    this.escape = escape;
    this.dialog = document.createElement('dialog');
    this.dialog.className = 'music-library-dialog';
    this.dialog.setAttribute('aria-labelledby', 'room-playlists-title');
    this.dialog.innerHTML = `
      <header class="dialog-header">
        <h2 id="room-playlists-title">房间歌单</h2>
        ${renderClose()}
      </header>
      <div class="dialog-body">
        <div class="music-library-controls">
          <button type="button" class="button primary" data-room-list="import" aria-expanded="false" aria-controls="room-import">导入歌单</button>
          <button type="button" class="button outline" data-room-list="create" aria-expanded="false" aria-controls="room-create">新建歌单</button>
        </div>
        <form data-form="import" id="room-import" hidden>
          <fieldset>
            <label class="music-library-field"><span>来源</span>
              <select name="source" aria-label="导入来源"></select>
            </label>
            <input class="text-input" name="url" maxlength="3000" aria-label="公开歌单链接" placeholder="粘贴网易云、QQ 音乐或酷狗公开歌单链接" hidden>
            <p class="form-hint">房间成员都能看到这份副本。按原顺序保留前 100 首可用歌曲，导入后手动开播。</p>
            <button type="submit" class="button primary">导入到房间</button>
          </fieldset>
        </form>
        <form data-form="create" id="room-create" hidden class="music-library-form">
          <label class="sr-only" for="room-playlist-name">歌单名称</label>
          <input class="text-input" id="room-playlist-name" name="name" maxlength="40" required placeholder="歌单名称">
          <button class="button outline" type="submit" value="empty">新建</button>
          <button class="button outline" type="submit" value="recent">保存最近播放</button>
        </form>
        <label class="music-library-field" hidden><span>选择歌单</span><select data-room-playlist-picker aria-label="选择歌单"></select></label>
        <p class="form-error" role="status"></p>
        <section data-room-playlist-contents></section>
        <form data-form="search" class="music-library-form" hidden>
          <label class="sr-only" for="room-playlist-search">搜索要加入歌单的歌曲</label>
          <input class="text-input" type="search" id="room-playlist-search" name="query" maxlength="1000" required placeholder="搜索歌曲或粘贴单曲链接">
          <select name="platform" aria-label="搜索平台">
            <option value="all">综合搜索</option><option value="netease">网易云</option>
            <option value="qq">QQ 音乐</option><option value="bilibili">B 站</option>
            <option value="kugou">酷狗音乐</option>
          </select>
          <button class="button outline" type="submit">找歌</button>
        </form>
        <div data-room-playlist-results aria-live="polite"></div>
      </div>`;
    this.dialog.addEventListener('click', event => this.click(event));
    this.dialog.addEventListener('submit', event => this.submit(event));
    this.importForm = this.dialog.querySelector('[data-form="import"]');
    this.source = this.importForm.elements.source;
    this.source.addEventListener('change', () => this.showSource());
    this.picker = this.dialog.querySelector('[data-room-playlist-picker]');
    this.picker.addEventListener('change', event => this.select(event.target.value));
    this.dialog.addEventListener('close', () => {
      if (this.dialog.open) return;
      const restoreFocus = this.openedFromRoomButton && this.client?.getState().scopeVersion === this.scope;
      this.reset();
      const active = document.activeElement;
      if (restoreFocus && (active === document.body || this.dialog.contains(active))) {
        document.querySelector(roomPlaylistOpener)?.focus({ preventScroll: true });
      }
    });
    document.body.append(this.dialog);
  }

  reset() {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.read?.abort();
    this.search?.abort();
    this.read = null;
    this.search = null;
    this.client = null;
    this.openedFromRoomButton = false;
    this.selected = null;
    this.playlist = null;
    this.rows = [];
    this.listKey = null;
    this.busy = false;
    this.searching = false;
    this.confirmDelete = false;
    this.readFailure = null;
  }

  open(client) {
    if (!client || this.dialog.open) return;
    this.reset();
    const state = client.getState();
    this.client = client;
    this.scope = state.scopeVersion;
    this.openedFromRoomButton = document.activeElement?.matches(roomPlaylistOpener) === true;
    this.selected = state.lastRoomPlaylistId;
    this.dialog.querySelectorAll('form').forEach(form => form.reset());
    const sources = [
      ...(state.playlists || []).map(list => ['saved:' + list.id, list.name, list.tracks?.length || 0]),
      ['favorites', '我喜欢的音乐', state.liked?.length || 0],
    ].filter(([, , count]) => count > 0);
    this.source.innerHTML = sources.map(([value, name, count]) =>
      `<option value="${this.escape(value)}">${this.escape(name)}（${count} 首）</option>`).join('')
      + '<option value="link">粘贴公开歌单链接</option>';
    this.showSource();
    this.showForm(null);
    this.unsubscribe = client.subscribe(next => this.update(next));
    this.update(state);
    openSlidingDialog(this.dialog, 'up');
  }

  showSource() {
    const input = this.importForm.elements.url;
    input.hidden = this.source.value !== 'link';
    input.required = !input.hidden;
  }

  showForm(name) {
    for (const kind of ['import', 'create']) {
      this.dialog.querySelector(`[data-form="${kind}"]`).hidden = name !== kind;
      this.dialog.querySelector(`[data-room-list="${kind}"]`).setAttribute('aria-expanded', String(name === kind));
    }
    this.message('');
  }

  message(value) { this.dialog.querySelector('.form-error').textContent = value; }

  update(state) {
    if (!this.client || state.scopeVersion !== this.scope || !Array.isArray(state.roomPlaylists)) {
      if (this.dialog.open) void dismissDialog(this.dialog);
      return;
    }
    if (state.connected && this.state?.connected === false) this.readFailure = null;
    this.state = state;
    const listKey = JSON.stringify(state.roomPlaylists);
    if (this.listKey !== listKey) {
      this.listKey = listKey;
      const select = this.picker;
      select.innerHTML = state.roomPlaylists.map(list => `<option value="${this.escape(list.id)}">${this.escape(list.name)}（${list.count}）</option>`).join('');
      const chosen = state.roomPlaylists.find(list => list.id === this.selected) || state.roomPlaylists[0];
      select.closest('label').hidden = !chosen;
      if (chosen?.id !== this.selected) this.select(chosen?.id);
      if (chosen) select.value = chosen.id;
    }
    const current = state.roomPlaylists.find(list => list.id === this.selected);
    if (state.connected && current && this.playlist?.version !== current.version && !this.busy
      && this.readFailure !== `${current.id}:${current.version}`) void this.load(current);
    this.render();
  }

  select(id) {
    this.read?.abort();
    this.search?.abort();
    this.read = null;
    this.search = null;
    this.readFailure = null;
    this.searching = false;
    this.selected = id;
    this.playlist = null;
    this.rows = [];
    this.confirmDelete = false;
    this.message('');
    this.dialog.querySelector('[data-form="search"]').reset();
    const selected = this.state?.roomPlaylists.find(list => list.id === id);
    if (selected && this.state.connected) void this.load(selected);
    this.render();
  }

  async load(summary) {
    if (this.read?.version === summary.version && this.read?.id === summary.id) return;
    this.read?.abort();
    const request = new AbortController();
    request.version = summary.version;
    request.id = summary.id;
    this.read = request;
    try {
      const playlist = await this.client.readRoomPlaylist(summary.id, { signal: request.signal });
      if (!request.signal.aborted && this.read === request) {
        this.readFailure = null;
        this.playlist = playlist;
        this.render();
      }
    } catch (error) {
      if (!request.signal.aborted && this.read === request) {
        this.readFailure = `${summary.id}:${summary.version}`;
        this.message(error.message);
        this.render();
      }
    } finally { if (this.read === request) this.read = null; }
  }

  render() {
    const esc = this.escape;
    const state = this.state;
    if (!this.client || !state) return;
    const playlist = this.playlist?.id === this.selected ? this.playlist : null;
    const disabled = this.busy || !state.connected;
    this.dialog.querySelector('[data-room-list="import"]').disabled = disabled;
    this.dialog.querySelector('[data-room-list="create"]').disabled = disabled;
    this.dialog.querySelector('[data-form="import"] fieldset').disabled = disabled;
    const cannotStart = disabled || state.playing || state.transition || !playlist?.tracks.length;
    const list = this.dialog.querySelector('[data-room-playlist-contents]');
    const key = JSON.stringify([this.selected, playlist?.version, disabled, Boolean(cannotStart), this.confirmDelete, state.currentId, this.readFailure]);
    if (list.dataset.content !== key) {
      list.dataset.content = key;
      const focused = list.contains(document.activeElement) ? document.activeElement.dataset : null;
      const samePlaylist = playlist && list.dataset.playlistId === playlist.id;
      const previousManage = samePlaylist ? list.querySelector('.music-library-manage') : null;
      const previousName = previousManage?.querySelector('input[name="name"]');
      const renameDraft = previousName && previousName.value !== previousName.defaultValue ? previousName.value : null;
      const renameSelection = previousName === document.activeElement ? [previousName.selectionStart, previousName.selectionEnd] : null;
      list.dataset.playlistId = playlist?.id || '';
      const tracks = playlist?.tracks || [];
      list.innerHTML = playlist ? `
        <div class="music-library-controls">
          <button type="button" class="button primary" data-room-list="start" ${cannotStart ? 'disabled' : ''}>开始一起听</button>
          <button type="button" class="button outline" data-room-list="append" data-id="${esc(state.currentId)}"
            ${disabled || !state.currentId || tracks.some(track => track.id === state.currentId) ? 'disabled' : ''}>加当前曲</button>
        </div>
        <p class="form-hint">${state.playing || state.transition ? '共享暂停后，可以从歌单第一首开始。' : '开播时从第一首开始，并替换本次待播。'}</p>
        ${tracks.length ? `<ol class="music-library-tracks">${tracks.map((track, index) => `
          <li><div><strong class="track-vip-title"><bdi>${esc(track.title)}</bdi>${trackVipBadge(track)}</strong><span>${esc(track.artist)}</span></div>
            <button type="button" class="music-library-icon" data-room-list="move" data-direction="-1" data-id="${esc(track.id)}" aria-label="上移 ${esc(track.title)}" ${disabled || index === 0 ? 'disabled' : ''}>↑</button>
            <button type="button" class="music-library-icon" data-room-list="move" data-direction="1" data-id="${esc(track.id)}" aria-label="下移 ${esc(track.title)}" ${disabled || index === tracks.length - 1 ? 'disabled' : ''}>↓</button>
            <button type="button" class="music-library-icon" data-room-list="remove" data-id="${esc(track.id)}" aria-label="移除 ${esc(track.title)}" ${disabled ? 'disabled' : ''}>×</button>
          </li>`).join('')}</ol>` : '<p>歌单还是空的，可以搜索添加歌曲。</p>'}
        <details class="music-library-manage" ${this.confirmDelete || previousManage?.open ? 'open' : ''}>
          <summary>管理歌单</summary>
          <form data-form="rename" class="music-library-form">
            <input class="text-input" name="name" aria-label="歌单名称" maxlength="40" required value="${esc(playlist.name)}">
            <button class="button outline" type="submit" ${disabled ? 'disabled' : ''}>重命名</button>
          </form>
          ${this.confirmDelete ? '<p>要为房间里的所有成员删除这份歌单吗？</p><button class="button outline" data-room-list="cancel-delete">取消</button><button class="button primary" data-room-list="delete">确认删除</button>'
            : `<button class="button outline" data-room-list="confirm-delete" ${disabled ? 'disabled' : ''}>删除歌单</button>`}
        </details>` : this.selected
        ? this.readFailure ? `<button type="button" class="button outline" data-room-list="retry" ${disabled ? 'disabled' : ''}>重试读取</button>` : '<p>正在读取房间歌单…</p>'
        : '<p>创建一份歌单，让房间成员一起加歌。</p>';
      const rename = list.querySelector('[data-form="rename"] input[name="name"]');
      if (rename && renameDraft !== null) rename.value = renameDraft;
      if (rename && renameSelection) {
        rename.focus({ preventScroll: true });
        rename.setSelectionRange(...renameSelection);
      } else if (focused?.roomList) [...list.querySelectorAll('[data-room-list]')].find(button => !button.disabled
        && button.dataset.roomList === focused.roomList && button.dataset.id === focused.id
        && button.dataset.direction === focused.direction)?.focus({ preventScroll: true });
    }
    this.dialog.querySelector('[data-form="search"]').hidden = !playlist;
    this.dialog.querySelector('[value="empty"]').disabled = disabled;
    this.dialog.querySelector('[value="recent"]').disabled = disabled || !state.recentPlayed.length;
    const results = this.dialog.querySelector('[data-room-playlist-results]');
    const ids = playlist?.tracks.map(track => track.id) || [];
    const resultsKey = JSON.stringify([this.rows, this.searching, ids, disabled, Boolean(playlist), state.sourceSharing?.kugou?.active]);
    if (results.dataset.content !== resultsKey) {
      results.dataset.content = resultsKey;
      results.innerHTML = this.searching ? '<p>正在找歌…</p>' : playlist && this.rows.length ? `<ul class="music-library-tracks">${this.rows.map(track => `
        <li><div><strong class="track-vip-title"><bdi>${esc(track.title)}</bdi>${trackVipBadge(track)}</strong><span>${esc(track.artist)} · ${esc({ qq: 'QQ 音乐', netease: '网易云', kugou: '酷狗音乐', bodian: '波点音乐', bilibili: 'B 站' }[track.platform])}</span></div>
          ${track.catalogOnly && !roomKugouRequest(track, state) && catalogSource(track.platform)
            ? `<a class="button outline" href="${esc(catalogSource(track.platform).link(track.sourceId))}" target="_blank" rel="noopener noreferrer">原曲页 ↗</a>`
            : `<button type="button" class="button outline" data-room-list="append" data-id="${esc(track.id)}" ${disabled || ids.includes(track.id) ? 'disabled' : ''}>${ids.includes(track.id) ? '已加入' : '加到歌单'}</button>`}</li>`).join('')}</ul>` : '';
    }
  }

  async edit(data) {
    if (this.busy || !this.client || !this.state.connected) return;
    const client = this.client;
    this.busy = true;
    this.message('');
    this.render();
    try {
      const { playlist, importTotal } = await client.editRoomPlaylist({ playlistId: this.selected, playlistVersion: this.playlist?.version, ...data });
      if (client !== this.client || client.getState().scopeVersion !== this.scope) return;
      if (playlist?.id !== this.selected) this.select(playlist?.id || client.getState().roomPlaylists[0]?.id);
      if (playlist) this.playlist = playlist;
      if (this.selected) this.picker.value = this.selected;
      this.confirmDelete = false;
      if (data.operation === 'import' && playlist) {
        this.showForm(null);
        this.importForm.elements.url.value = '';
        const count = playlist.tracks.length;
        this.message(`已导入 ${count} 首${importTotal > count ? `，跳过 ${importTotal - count} 首（重复、不可用或超出上限）` : ''}。`);
      }
    } catch (error) {
      if (client === this.client) this.message(error.message);
    } finally {
      if (client === this.client) { this.busy = false; this.update(client.getState()); }
    }
  }

  async submit(event) {
    const form = event.target.closest('form');
    if (!form || !this.client) return;
    event.preventDefault();
    const values = new FormData(form);
    if (form.dataset.form === 'import') {
      const value = values.get('source');
      const details = value === 'link' ? { source: 'link', url: values.get('url').trim() }
        : value === 'favorites' ? { source: 'favorites' } : { source: 'saved', sourceId: value.slice(6) };
      await this.edit({ operation: 'import', ...details });
      return;
    }
    if (form.dataset.form === 'create' || form.dataset.form === 'rename') {
      const operation = form.dataset.form;
      const name = values.get('name');
      await this.edit({ operation, name, ...(event.submitter?.value === 'recent' ? { source: 'recent' } : {}) });
      if (operation === 'create' && !this.dialog.querySelector('.form-error').textContent) {
        form.reset();
        this.showForm(null);
      }
      return;
    }
    const query = values.get('query')?.trim();
    if (!query || !this.state?.connected) return;
    this.search?.abort();
    const request = new AbortController();
    this.search = request;
    this.searching = true;
    this.message('');
    this.render();
    try {
      const platform = values.get('platform');
      const data = await this.client.searchTracks(query, { platform, signal: request.signal });
      if (this.search === request && !request.signal.aborted) {
        this.rows = data.tracks;
        if (!this.rows.length) this.message(data.platforms?.find(item => item.state === 'error')?.message || '没有找到匹配的歌曲。');
        else if (this.rows.some(track => track.catalogOnly && !roomKugouRequest(track, this.state))) this.message('仅有曲目信息的版本不能加入房间歌单。');
      }
    } catch (error) { if (!request.signal.aborted) this.message(error.message); }
    finally {
      if (this.search === request) { this.searching = false; this.render(); }
    }
  }

  async click(event) {
    const button = event.target.closest('button');
    if (button?.dataset.roomList === 'close') { await dismissDialog(this.dialog); return; }
    const operation = button?.dataset.roomList;
    if (!operation || button.disabled || !this.client) return;
    if (operation === 'import' || operation === 'create') {
      const form = this.dialog.querySelector(`[data-form="${operation}"]`);
      this.showForm(form.hidden ? operation : null);
      if (!form.hidden) form.querySelector('select, input')?.focus();
      return;
    }
    if (operation === 'retry') { this.select(this.selected); return; }
    if (operation === 'confirm-delete' || operation === 'cancel-delete') {
      this.confirmDelete = operation === 'confirm-delete';
      this.render();
      return;
    }
    if (operation === 'start') {
      if (this.busy || !this.playlist) return;
      this.busy = true;
      this.message('');
      this.render();
      try {
        await this.client.startRoomPlaylist(this.playlist.id, this.playlist.version);
        await dismissDialog(this.dialog);
      } catch (error) {
        this.busy = false;
        this.message(error.message);
        if (this.client) this.update(this.client.getState());
      }
      return;
    }
    await this.edit({ operation, trackId: button.dataset.id, direction: Number(button.dataset.direction) });
  }
}
