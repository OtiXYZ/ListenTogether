import { appPath, appURL } from './app-path.js';
import { formatAudioQuality, isPlayingSharedAudio } from './audio-player.js';
import { neteaseArtworkPath } from './track-artwork.js';
import { memberVipBadges, renderTrackVip, trackVipBadge } from './vip-badges.js';
import { roomPreparationLabel } from './playback-actions.js';
import { formatRoomActivity, libraryPlaylists } from './room-client.js';

const GLYPHS = {
  room: '<path d="M4 11a8 8 0 0 1 16 0v6a3 3 0 0 1-3 3h-1v-8h4M4 12h4v8H7a3 3 0 0 1-3-3z"/>',
  music: '<path d="M9 18V5l12-2v13M9 9l12-2"/><ellipse cx="6" cy="18" rx="3" ry="3"/><ellipse cx="18" cy="16" rx="3" ry="3"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/>',
  users: '<circle cx="9" cy="8" r="3"/><path d="M3 20v-2a6 6 0 0 1 12 0v2M16 5a3 3 0 0 1 0 6m2 2a5 5 0 0 1 3 5v2"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  arrow: '<path d="m9 5 7 7-7 7"/>',
  back: '<path d="m15 5-7 7 7 7"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h9M3 6h.01M3 12h.01M3 18h.01"/>',
  play: '<path d="m9 5 11 7-11 7z" fill="currentColor" stroke="none"/>',
  pause: '<path d="M7 5h4v14H7zM15 5h4v14h-4z" fill="currentColor" stroke="none"/>',
  heart: '<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8Z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  import: '<path d="M12 3v12m-4-4 4 4 4-4M4 15v5h16v-5"/>',
  settings: '<path d="M9 3h6l1 3 3 1 2 5-2 5-3 1-1 3H9l-1-3-3-1-2-5 2-5 3-1z"/><circle cx="12" cy="12" r="3"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10h.01"/>',
  logout: '<path d="M9 4H4v16h5M10 12h11m-4-4 4 4-4 4"/>',
  next: '<path d="M19 5v14M5 5l11 7L5 19z"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  trash: '<path d="M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7"/>',
};
const icon = name => `<svg class="ms-icon" viewBox="0 0 24 24" aria-hidden="true">${GLYPHS[name] || GLYPHS.music}</svg>`;
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const imageURL = value => {
  if (!value) return appPath('assets/favicon.svg');
  try { const source = String(value).startsWith('/assets/') ? appPath(value) : value; const url = new URL(source, appURL('')); return url.protocol === 'https:' || url.origin === location.origin ? escape(url.href) : appPath('assets/favicon.svg'); }
  catch { return appPath('assets/favicon.svg'); }
};
const badge = platform => {
  const [label, mark, style] = {
    netease: ['网易云', '云', 'cloud'], qq: ['QQ 音乐', 'Q', 'qq'], bilibili: ['B 站', 'B', 'bili'],
  }[platform] || ['平台音源', '♪', 'other'];
  return `<span class="ms-source ms-source-${style}" aria-label="${label}"><i aria-hidden="true">${mark}</i><span>${label}</span></span>`;
};
const time = seconds => `${Math.floor(Math.max(0, Number(seconds) || 0) / 60)}:${String(Math.floor(Math.max(0, Number(seconds) || 0) % 60)).padStart(2, '0')}`;
const countLabel = count => count > 999 ? `${(count / 1000).toFixed(1)}k` : String(count);
const PAGE_SCROLL_AREA = '.ms-room-queue, .ms-main:not(.ms-room-page)';

/** Mobile presentation only. Playback, identity and room state stay in the shared client. */
export class MobileShell {
  constructor(callbacks = {}) {
    this.callbacks = callbacks;
    this.tab = 'room';
    this.libraryMode = 'overview';
    this.state = null;
    this.status = { state: 'idle' };
    this.lastView = null;
    this.signature = '';
    this.sheetSignature = '';
    this.pending = new Set();
    this.root = null;
    this.media = window.matchMedia('(max-width:720px), (max-width:1000px) and (max-height:500px)');
    this.onResize = () => { if (!this.media.matches && this.sheet?.open) this.sheet.close(); };
    this.media.addEventListener('change', this.onResize);
  }

  mount(parent) {
    this.root = document.createElement('div');
    this.root.className = 'mobile-shell';
    this.root.innerHTML = `<div class="ms-page"></div>
      <div class="ms-dock"><div class="ms-mini"><div class="ms-mini-progress" aria-hidden="true"><i></i></div><button class="ms-mini-song" data-ms-action="player" aria-label="打开完整播放器"><span class="ms-mini-art"></span><span class="ms-mini-meta"><span class="track-vip-title"><strong>下一首心动，等你来点</strong><span class="current-track-vip ms-mini-vip" hidden></span></span><span class="ms-mini-subline"><small>把喜欢的歌带进来</small><span class="ms-mini-quality audio-quality-badge" hidden></span></span></span></button><button class="ms-mini-play ms-icon-button" data-ms-action="play" aria-label="播放">${icon('play')}</button><button class="ms-icon-button ms-mini-queue" data-ms-action="queue" aria-label="打开待播列表">${icon('list')}</button></div>
      <nav class="ms-tabs" aria-label="主要页面"><button data-ms-action="tab" data-ms-tab="room" class="ms-tab-active" aria-current="page">${icon('room')}<span>一起听</span></button><button data-ms-action="tab" data-ms-tab="library">${icon('music')}<span>我的音乐</span></button><button data-ms-action="tab" data-ms-tab="room-info">${icon('users')}<span>房间</span></button><button data-ms-action="tab" data-ms-tab="me">${icon('user')}<span>我的</span></button></nav></div>`;
    parent.append(this.root);
    this.onClick = event => this.handleClick(event);
    this.root.addEventListener('click', this.onClick);
    this.sheet = document.createElement('dialog');
    this.sheet.className = 'ms-sheet';
    this.sheet.setAttribute('aria-labelledby', 'ms-queue-title');
    this.sheet.addEventListener('click', this.onClick);
    this.sheet.addEventListener('click', event => {
      if (event.target !== this.sheet) return;
      const rect = this.sheet.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) this.sheet.close();
    });
    document.body.append(this.sheet);
  }

  destroy() {
    this.media.removeEventListener('change', this.onResize);
    this.root?.removeEventListener('click', this.onClick);
    this.root?.remove();
    if (this.sheet?.open) this.sheet.close();
    this.sheet?.remove();
  }

  getTrack(id) { return this.callbacks.getTrack?.(id); }
  getMembers() { return this.state?.members || this.callbacks.getMembers?.() || []; }
  avatar(member, extra = '') {
    const color = /^#[a-f0-9]{6}$/i.test(member?.color || '') ? member.color : '#a3ae97';
    const name = member?.name || member?.id || '♪';
    const profile = member?.avatar || (member?.id === this.state?.user?.username ? this.state?.user?.avatar : null);
    if (profile?.image) return `<span class="ms-avatar ${extra} ms-avatar-image" style="--ms-avatar-image:url('${profile.image}')" aria-label="${escape(name)}"></span>`;
    return `<span class="ms-avatar ${extra}" style="--ms-avatar-color:${profile?.color || color}" aria-label="${escape(name)}">${escape(profile?.text || member?.initials || [...name][0])}</span>`;
  }
  trackImage(track, className = '') {
    return `<img class="${className}" data-artwork-track="${escape(track?.id)}" src="${imageURL(track?.cover || neteaseArtworkPath(track?.id))}" alt="" referrerpolicy="no-referrer" loading="lazy">`;
  }
  header(title, { back = false, subtitle = '', importButton = false, settings = false, searchScope = 'global', playlistId = '', bilibili = false } = {}) {
    const leading = back
      ? `<button class="ms-icon-button" data-ms-action="back" aria-label="返回我的音乐">${icon('back')}</button>`
      : '';
    const action = importButton ? 'import' : bilibili ? 'bilibili-search' : 'search';
    const label = importButton ? '导入歌单' : bilibili ? '搜索 B 站视频'
      : playlistId ? '搜索当前歌单' : searchScope === 'local' ? '搜索我的音乐' : '全平台搜索歌曲';
    return `<header class="ms-header ${back ? 'ms-detail-header' : 'ms-tab-header'}">${leading}<div><h1>${escape(title)}</h1>${subtitle ? `<p>${escape(subtitle)}</p>` : ''}</div><div class="ms-header-actions"><button class="ms-icon-button" data-ms-action="${action}" data-ms-search-scope="${searchScope}" data-ms-playlist-id="${escape(playlistId)}" aria-label="${label}">${icon(importButton ? 'plus' : 'search')}</button>${settings ? `<button class="ms-icon-button" data-ms-action="settings" aria-label="房间设置">${icon('settings')}</button>` : ''}</div></header>`;
  }

  update(state, status = {}) {
    if (!this.root || !state?.user) return;
    const viewChanged = state.view !== this.lastView;
    if (viewChanged && this.lastView !== null) {
      if (state.view?.startsWith('playlist:')) { this.tab = 'library'; this.libraryMode = 'playlist'; }
      else if (state.view === 'favorites' || state.view === 'history') { this.tab = 'library'; this.libraryMode = state.view; }
    }
    this.lastView = state.view;
    this.state = state;
    this.status = status;
    const signature = JSON.stringify({
      tab: this.tab, mode: this.libraryMode, view: state.view, user: state.user.username,
      room: state.roomName, current: state.current, queue: state.queue, queueVip: state.queueVip, liked: state.liked, connected: state.connected,
      history: state.history, members: state.members, votes: state.votes, threshold: state.threshold,
      activities: this.tab === 'room-info' ? state.activities : undefined,
      playlists: state.playlists.map(p => [p.id, p.name, p.updatedAt, p.cover, p.tracks.length]),
    });
    if (signature !== this.signature) {
      const page = this.root.querySelector('.ms-page');
      const pageKey = JSON.stringify([this.tab, this.libraryMode, state.view]);
      const scrollTop = page.dataset.view === pageKey ? page.querySelector(PAGE_SCROLL_AREA)?.scrollTop : 0;
      const sharing = page.querySelector('.room-source-sharing');
      const importStatus = page.querySelector('.playlist-import-status');
      const focused = document.activeElement?.closest('.mobile-shell .ms-page [data-ms-action]');
      const focusAction = focused?.dataset.msAction;
      const focusId = focused?.dataset.msId;
      const focusTab = focused?.dataset.msTab;
      const focusView = focused?.dataset.msView;
      page.innerHTML = this.renderTab();
      page.dataset.view = pageKey;
      const nextSharing = page.querySelector('.room-source-sharing');
      if (nextSharing && sharing) nextSharing.replaceWith(sharing);
      else if (nextSharing) this.callbacks.onSourceSharingRender?.(nextSharing);
      const nextImportStatus = page.querySelector('.playlist-import-status');
      if (nextImportStatus && importStatus) nextImportStatus.replaceWith(importStatus);
      if (scrollTop) page.querySelector(PAGE_SCROLL_AREA).scrollTop = scrollTop;
      for (const button of this.root.querySelectorAll('.ms-tabs button')) {
        const active = button.dataset.msTab === this.tab;
        button.classList.toggle('ms-tab-active', active);
        if (active) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
      }
      this.signature = signature;
      if (focusAction) {
        const replacement = [...this.root.querySelectorAll('[data-ms-action]')].find(b => b.dataset.msAction === focusAction && b.dataset.msId === focusId && b.dataset.msTab === focusTab && b.dataset.msView === focusView && !b.disabled);
        replacement?.focus({ preventScroll: true });
      }
    }
    const importStatus = this.root.querySelector('.playlist-import-status');
    if (importStatus) this.callbacks.onPlaylistImportRender?.(importStatus);
    this.updateMini();
    const statusNode = this.root.querySelector('.ms-live-status');
    if (statusNode) statusNode.textContent = this.audioLabel();
    this.root.querySelector('.ms-room-hero')?.classList.toggle('ms-is-playing', !roomPreparationLabel(state) && status.currentId === state.currentId && status.state === 'playing');
    if (this.sheet.open) this.renderQueueSheet();
  }

  audioLabel() {
    if (this.state.connected === false) return '连接已断开，正在重连…';
    if (!this.state.currentId) return '等一首好歌';
    const preparationLabel = roomPreparationLabel(this.state);
    if (preparationLabel) return preparationLabel;
    if (this.status.state === 'playing') return isPlayingSharedAudio(this.state, this.status) ? '正在使用会员增益' : '正在一起听';
    if (this.status.state === 'loading') return '正在连接音源…';
    if (this.status.state === 'blocked') return '点一下播放，开始收听';
    if (this.status.state === 'error') return '这首歌暂时无法播放';
    return this.state.playing ? '等待开始收听' : '已暂停，音乐还在这里';
  }

  renderTab() {
    if (this.tab === 'library') return this.renderLibrary();
    if (this.tab === 'room-info') return this.renderRoomInfo();
    if (this.tab === 'me') return this.renderMe();
    return this.renderRoom();
  }

  renderRoomInfo() {
    const members = this.getMembers();
    const connected = this.state.connected !== false;
    return `${this.header('房间', { subtitle: this.state.roomName, settings: true })}
      <main class="ms-main ms-room-info">
        ${this.callbacks.sourceSharingPanel?.() || ''}
        <section aria-labelledby="ms-members-title">
          <div class="ms-room-info-heading"><h2 id="ms-members-title">${icon('users')}一起听的人</h2><span class="ms-room-presence">${connected ? `${members.length} 人在线` : '正在重连…'}</span></div>
          <ul class="ms-room-info-list">${members.length ? members.map(member => {
            const self = member.id === this.state.user.username;
            return `<li class="ms-room-member">${this.avatar(member)}<div><strong>${escape(member.name || member.id)}${self ? '<span class="ms-room-self">你</span>' : ''}</strong>${connected ? memberVipBadges(member) : ''}<p>${self ? '已经在同一个房间' : '音乐让我们待在一起'}</p></div></li>`;
          }).join('') : '<li class="ms-room-info-empty">暂时没有在线成员</li>'}</ul>
        </section>
        <section class="ms-room-activity" aria-labelledby="ms-activities-title">
          <div class="ms-room-info-heading"><h2 id="ms-activities-title">最近动态</h2>${icon('clock')}</div>
          <ol class="ms-room-info-list ms-room-activity-list">${this.renderRoomActivities()}</ol>
        </section>
      </main>`;
  }

  renderRoomActivities() {
    const activities = (this.state.activities || []).map(formatRoomActivity).filter(Boolean);
    const members = this.getMembers();
    return activities.map(entry => {
      const member = members.find(member => member.id === entry.memberId) || { name: entry.memberId || '♪' };
      return `<li class="ms-room-activity-item">${this.avatar(member)}<div><p><strong>${escape(entry.actor)}</strong> ${escape(entry.description)}</p><time datetime="${entry.dateTime}">${escape(entry.time)}</time></div></li>`;
    }).join('') || '<li class="ms-room-info-empty">还没有新动态。</li>';
  }

  renderRoom() {
    const state = this.state;
    const track = state.current || this.getTrack(state.currentId);
    const members = this.getMembers();
    const voted = state.votes.includes(state.user.username);
    return `${this.header('一起听', { subtitle: '同一首歌，同一个此刻', settings: true })}
      <main class="ms-main ms-room-page"><section class="ms-room-hero" aria-label="当前收听房间"><div class="ms-room-topline"><span class="ms-room-dot"></span><span>${escape(state.roomName)}</span><span class="ms-room-online">${members.length} 人在线</span></div>
      <button class="ms-current" data-ms-action="${track ? 'player' : 'import'}" aria-label="${track ? '打开完整播放器' : '导入第一张歌单'}"><span class="ms-current-cover">${track ? this.trackImage(track) : `<span class="ms-empty-record" aria-hidden="true"><i>同频</i></span>`}<span class="ms-cover-play">${icon('play')}</span></span><span class="ms-current-copy"><small class="ms-live-status">${this.audioLabel()}</small><strong>${escape(track?.title || '喜欢的音乐，放在一起')}</strong><span class="ms-current-artist">${escape(track?.artist || '导入一张歌单，开始我们的音乐时光')}</span>${track ? `<span class="track-vip-title">${badge(track.platform)}${trackVipBadge(track)}</span>` : '<span class="ms-empty-platforms">网易云 · QQ 音乐</span>'}</span></button>
      <div class="ms-room-company"><div class="ms-avatar-stack">${members.slice(0, 5).map(m => this.avatar(m)).join('')}${members.length > 5 ? `<span class="ms-avatar ms-avatar-more">+${members.length - 5}</span>` : ''}</div><span>${members.length > 1 ? '音乐，把我们拉近一点' : '你已在房间，等朋友一起听'}</span></div>
      <div class="ms-room-actions"><button class="ms-primary" data-ms-action="search">${icon('plus')}点一首歌</button><button class="ms-vote${voted ? ' ms-voted' : ''}" data-ms-action="vote" ${!state.queue.length || voted || state.connected === false ? 'disabled' : ''}>${icon(voted ? 'check' : 'next')}<span>${voted ? '已投票' : '投票切歌'}</span><small>${state.votes.length}/${state.threshold || 1}</small></button></div></section>
      <div class="ms-section-title"><h2 id="ms-room-queue-title">接下来播放 <span>${state.queue.length}</span></h2><button class="ms-text-button" data-ms-action="search">点歌 ${icon('plus')}</button></div>
      <section class="ms-room-queue" aria-labelledby="ms-room-queue-title">
        ${state.queue.length ? `<div class="ms-tracks">${state.queue.map((id, index) => this.trackRow(id, index, true)).join('')}</div>` : this.empty('下一首，想听什么？', state.playlists.length ? '去你的歌单，挑一首分享给大家。' : '把网易云或 QQ 的歌单带进来。', state.playlists.length ? 'library-tab' : 'import', state.playlists.length ? '从我的音乐点歌' : '导入我的歌单')}
      </section>
      </main>`;
  }

  empty(title, description, action = '', label = '') {
    return `<div class="ms-empty"><span class="ms-empty-glyph">${icon('music')}</span><h3>${escape(title)}</h3><p>${escape(description)}</p>${action ? `<button class="ms-empty-button" data-ms-action="${action}">${escape(label)}${icon('arrow')}</button>` : ''}</div>`;
  }

  renderLibrary() {
    const state = this.state;
    const playlists = libraryPlaylists(state);
    if (this.libraryMode !== 'overview') {
      const playlist = playlists.find(p => `playlist:${p.id}` === state.view);
      if (this.libraryMode === 'playlist' && !playlist) this.libraryMode = 'overview';
      else return this.renderCollection(playlist);
    }
    return `${this.header('我的音乐', { subtitle: '把喜欢的，都留在这里', importButton: true })}<main class="ms-main ms-library-page"><div class="ms-library-shortcuts"><button data-ms-action="collection" data-ms-view="favorites"><span class="ms-shortcut-heart">${icon('heart')}</span><strong>我喜欢</strong><small>${state.liked.length} 首</small>${icon('arrow')}</button><button data-ms-action="collection" data-ms-view="history"><span class="ms-shortcut-history">${icon('clock')}</span><strong>最近播放</strong><small>${state.history.length} 首</small>${icon('arrow')}</button></div>
      <div class="ms-section-title"><h2>我的歌单 <span>${playlists.length}</span></h2><button class="ms-text-button" data-ms-action="import">${icon('import')}导入歌单</button></div>
      <div class="playlist-import-status" role="status" hidden></div>
      <div class="ms-playlist-grid">${playlists.map(p => `<button class="ms-playlist" data-ms-action="playlist" data-ms-id="${escape(p.id)}"><span class="ms-playlist-art">${this.trackImage({ cover: p.cover || p.tracks[0]?.cover })}<span>${icon('music')}${countLabel(p.tracks.length)}</span></span><strong>${escape(p.name)}</strong><small>${badge(p.platform)}</small></button>`).join('')}</div>
      ${state.playlists.length ? '' : this.empty('每个人，都有自己的音乐私藏', '复制歌单分享链接，一次带来整张歌单。', 'import', '导入网易云 / QQ 歌单')}
      <p class="ms-library-footnote">歌单与收藏，跟着你的名字保存。</p></main>`;
  }

  renderCollection(playlist) {
    const favorites = this.libraryMode === 'favorites';
    const history = this.libraryMode === 'history';
    const ids = playlist ? playlist.tracks.map(t => t.id) : favorites ? this.state.liked : this.state.history;
    const title = playlist?.name || (favorites ? '我喜欢的音乐' : '最近播放');
    const bilibili = playlist?.platform === 'bilibili';
    const toolbar = bilibili ? `<button class="ms-text-button" data-ms-action="bilibili-link">${icon('plus')}添加链接</button>`
      : playlist ? `<button class="ms-text-button" data-ms-action="delete-playlist" data-ms-id="${escape(playlist.id)}" aria-label="移除这张歌单">${icon('trash')}</button>` : '';
    const empty = bilibili ? this.empty('这里还没有收藏的 B 站视频', '搜索视频或粘贴分享链接来收藏。', 'bilibili-search', '搜索 B 站视频')
      : this.empty(favorites ? '把每一次心动收藏起来' : '听过的歌，会留在这里', favorites ? '在播放器点亮爱心，就能在这里找到。' : '让一首歌陪你慢慢听完。', 'library-back', '去看看我的歌单');
    return `${this.header(playlist ? '歌单' : title, { back: true, searchScope: 'local', playlistId: playlist?.id || '', bilibili })}<main class="ms-main ms-collection-page"><section class="ms-collection-intro"><div class="ms-collection-art${favorites ? ' ms-favorite-art' : history ? ' ms-history-art' : ''}">${playlist ? this.trackImage({ cover: playlist.cover || playlist.tracks[0]?.cover }) : icon(favorites ? 'heart' : 'clock')}</div><div><h2>${escape(title)}</h2>${playlist ? badge(playlist.platform) : '<span class="ms-private-label">只属于你的音乐</span>'}<p>${ids.length} ${bilibili ? '条视频' : '首歌曲'}</p></div></section>
      <div class="ms-collection-toolbar"><span>${icon('list')}${bilibili ? '视频列表' : '歌曲列表'} <b>${ids.length}</b></span>${toolbar}</div>
      ${playlist?.partial ? `<p class="ms-import-note">已导入 ${playlist.tracks.length} / ${playlist.total} 首，部分曲目未能读取。</p>` : ''}
      ${ids.length ? `<div class="ms-tracks">${ids.map((id, index) => this.trackRow(id, index, false, bilibili)).join('')}</div>` : empty}
      </main>`;
  }

  trackRow(id, index, queued = false, preview = false) {
    const track = this.getTrack(id);
    if (!track) return '';
    const current = id === this.state.currentId;
    const alreadyQueued = this.state.queue.includes(id);
    const rowAction = current ? 'player' : alreadyQueued ? 'queue' : 'add';
    const offline = this.state.connected === false;
    const liked = this.state.liked.includes(id);
    const requester = track.requestedBy === this.state.user.username ? '你' : track.requestedBy;
    const audition = preview ? `<button class="ms-icon-button ms-track-preview" data-ms-action="bilibili-preview" data-ms-id="${escape(id)}" aria-label="试听：${escape(track.title)}" ${offline ? 'disabled' : ''}>${icon('play')}</button>` : '';
    return `<div class="ms-track${current ? ' ms-track-current' : ''}"><span class="ms-track-index">${current ? '<i class="ms-row-wave"><i></i><i></i><i></i></i>' : String(index + 1).padStart(2, '0')}</span>${queued ? `<span class="ms-track-image">${this.trackImage(track)}</span><span class="ms-track-copy"><strong><span>${escape(track.title)}</span>${badge(track.platform)}${trackVipBadge(track)}</strong><small>${escape(requester ? `${requester} 点的歌` : track.artist)}</small></span>` : `<button class="ms-track-main" ${offline && rowAction === 'add' ? 'disabled' : ''} data-ms-action="${rowAction}" data-ms-id="${escape(id)}" aria-label="${current ? '打开播放器' : alreadyQueued ? '查看待播列表' : '点歌'}：${escape(track.title)}"><span class="ms-track-image">${this.trackImage(track)}</span><span class="ms-track-copy"><strong><span>${escape(track.title)}</span>${badge(track.platform)}${trackVipBadge(track)}</strong><small>${escape(track.artist)}</small></span></button>`}${audition}${!queued ? `<button class="ms-track-like ms-icon-button${liked ? ' ms-liked' : ''}" data-ms-action="like" data-ms-id="${escape(id)}" aria-label="${liked ? '取消收藏' : '收藏'}：${escape(track.title)}" aria-pressed="${liked}" ${offline ? 'disabled' : ''}>${icon('heart')}</button>` : ''}<button class="ms-track-action ms-icon-button" data-ms-action="${queued ? 'remove' : 'add'}" data-ms-id="${escape(id)}" ${offline || (!queued && (current || alreadyQueued)) ? 'disabled' : ''} aria-label="${queued ? '移除待播歌曲' : current || alreadyQueued ? '已加入房间' : '将歌曲加入房间'}：${escape(track.title)}">${icon(queued ? 'close' : current || alreadyQueued ? 'check' : 'plus')}</button></div>`;
  }

  renderMe() {
    const state = this.state;
    const me = this.getMembers().find(m => m.id === state.user.username) || { name: state.user.username };
    const updateOption = this.callbacks.onCheckUpdate
      ? `<button data-ms-action="check-update"><span class="ms-option-icon">${icon('info')}</span><span>检查更新</span>${icon('arrow')}</button>`
      : '';
    return `${this.header('我的', { importButton: true })}<main class="ms-main ms-profile-page"><section class="ms-profile-intro">${this.avatar(me, 'ms-profile-avatar')}<div><h2>${escape(state.user.username)}</h2><p>音乐漫游，总有同频的人。</p><button class="ms-profile-edit" data-ms-action="edit-avatar">设置头像</button></div></section><div class="ms-profile-counts"><button data-ms-action="library-tab"><strong>${state.playlists.length}</strong><span>我的歌单</span></button><button data-ms-action="collection" data-ms-view="favorites"><strong>${state.liked.length}</strong><span>喜欢的音乐</span></button><button data-ms-action="collection" data-ms-view="history"><strong>${state.history.length}</strong><span>最近播放</span></button></div><div class="ms-profile-options"><button data-ms-action="quality"><span class="ms-option-icon">${icon('music')}</span><span>本机播放音质</span>${icon('arrow')}</button><button data-ms-action="rename"><span class="ms-option-icon">${icon('user')}</span><span>修改名字</span>${icon('arrow')}</button><button data-ms-action="accounts"><span class="ms-option-icon">${icon('user')}</span><span>音乐账号</span>${icon('arrow')}</button><button data-ms-action="settings"><span class="ms-option-icon">${icon('settings')}</span><span>房间设置</span>${icon('arrow')}</button><button data-ms-action="info"><span class="ms-option-icon">${icon('info')}</span><span>播放与音源说明</span>${icon('arrow')}</button><button data-ms-action="usage"><span class="ms-option-icon">${icon('info')}</span><span>用户协议与数据说明</span>${icon('arrow')}</button>${updateOption}<button data-ms-action="logout"><span class="ms-option-icon">${icon('logout')}</span><span>退出登录</span>${icon('arrow')}</button></div><div class="ms-profile-note"><span>✳</span><p>因为音乐，所以靠近。</p><small>同频 · 和喜欢的人一起听</small></div><button type="button" class="usage-revoke-button" data-ms-action="revoke-usage">取消同意用户协议</button></main>`;
  }

  updateMini() {
    const state = this.state;
    const preparationLabel = roomPreparationLabel(state);
    const track = state.current || this.getTrack(state.currentId);
    const mini = this.root.querySelector('.ms-mini');
    if (mini.dataset.track !== String(state.currentId)) {
      mini.dataset.track = String(state.currentId);
      this.root.querySelector('.ms-mini-art').innerHTML = track ? this.trackImage(track) : icon('music');
      this.root.querySelector('.ms-mini-meta strong').textContent = track?.title || '下一首心动，等你来点';
    }
    renderTrackVip(this.root.querySelector('.ms-mini-vip'), track);
    const subtitle = state.connected === false ? '连接已断开，正在重连…' : preparationLabel || (this.status.state === 'error' ? '此歌曲暂时无法播放' : this.status.state === 'blocked' ? '点播放，开始收听' : this.status.state === 'loading' ? '正在获取音源…' : isPlayingSharedAudio(state, this.status) ? '正在使用会员增益' : track?.artist || '把喜欢的歌带进来');
    this.root.querySelector('.ms-mini-meta small').textContent = subtitle;
    const qualityStatus = this.status.currentId === state.currentId ? this.status : {};
    const qualityLabel = formatAudioQuality(qualityStatus, { compact: true });
    const qualityNode = this.root.querySelector('.ms-mini-quality');
    qualityNode.hidden = !qualityLabel;
    qualityNode.textContent = qualityLabel;
    qualityNode.title = formatAudioQuality(qualityStatus);
    qualityNode.setAttribute('aria-label', qualityLabel ? `实际音质：${formatAudioQuality(qualityStatus)}` : '');
    qualityNode.dataset.lossless = String(qualityStatus.quality?.lossless === true);
    qualityNode.dataset.limited = String(qualityStatus.qualityLimited === true);
    const playing = !preparationLabel && this.status.currentId === state.currentId && this.status.state === 'playing';
    const play = this.root.querySelector('.ms-mini-play');
    const label = preparationLabel || (this.status.state === 'blocked' ? '开始收听' : state.playing && this.status.state !== 'error' ? '暂停' : '播放');
    if (play.getAttribute('aria-label') !== label || !play.children.length) { play.innerHTML = icon(label === '暂停' ? 'pause' : 'play'); play.setAttribute('aria-label', label); }
    play.disabled = !track || state.connected === false || Boolean(preparationLabel);
    play.setAttribute('aria-pressed', String(playing));
    this.root.querySelector('.ms-mini-song').setAttribute('aria-label', track ? `打开播放器：${track.title}` : '导入我的歌单');
    this.root.querySelector('.ms-mini-progress i').style.width = `${track?.duration ? Math.min(100, Math.max(0, state.elapsed / track.duration * 100)) : 0}%`;
    this.root.querySelector('.ms-mini-art').classList.toggle('ms-mini-art-playing', playing);
    this.root.querySelector('.ms-mini-queue').setAttribute('aria-label', `待播列表，${state.queue.length}首`);
  }

  renderQueueSheet() {
    const state = this.state;
    const key = JSON.stringify([state.current, state.queue, state.queueVip, state.votes, state.threshold]);
    if (key === this.sheetSignature) return;
    const scrollTop = this.sheet.querySelector('.ms-sheet-list')?.scrollTop || 0;
    this.sheet.innerHTML = `<div class="ms-sheet-handle" aria-hidden="true"></div><header><div><h2 id="ms-queue-title">正在一起听 <span>${state.queue.length + (state.currentId ? 1 : 0)}</span></h2><p>超过在线人数一半，即可切歌</p></div><button class="ms-icon-button" data-ms-action="close-queue" aria-label="关闭待播列表">${icon('close')}</button></header>${state.current ? `<button class="ms-queue-current" data-ms-action="player">${this.trackImage(state.current)}<span><strong>${escape(state.current.title)}</strong><small>${badge(state.current.platform)}${trackVipBadge(state.current)}当前歌曲</small></span>${icon('room')}</button>` : ''}<div class="ms-sheet-list">${state.queue.length ? state.queue.map((id, index) => this.trackRow(id, index, true)).join('') : this.empty('下一首，等你来点', '把喜欢的歌，放给同频的人听。', 'search', '点一首歌')}</div><div class="ms-sheet-footer"><button class="ms-primary" data-ms-action="search">${icon('plus')}继续点歌</button></div>`;
    this.sheet.querySelector('.ms-sheet-list').scrollTop = scrollTop;
    this.sheetSignature = key;
  }

  openQueue() { this.sheetSignature = ''; this.renderQueueSheet(); if (!this.sheet.open) this.sheet.showModal(); }
  closeQueue() { if (this.sheet.open) this.sheet.close(); }
  scrollTop() {
    const content = this.root?.querySelector(PAGE_SCROLL_AREA);
    if (content) content.scrollTop = 0;
  }

  selectTab(tab) {
    this.tab = tab;
    if (tab === 'library') this.libraryMode = 'overview';
    if (tab === 'room') this.callbacks.onView?.('queue');
    this.signature = '';
    this.update(this.state, this.status);
    this.scrollTop();
  }

  goBack() {
    if (!this.media.matches || !this.state || this.tab === 'room') return false;
    this.selectTab(this.tab === 'library' && this.libraryMode !== 'overview' ? 'library' : 'room');
    return true;
  }

  async handleClick(event) {
    const button = event.target.closest('[data-ms-action]');
    if (!button || button.disabled || !this.state) return;
    event.stopPropagation();
    const action = button.dataset.msAction;
    const id = button.dataset.msId;
    const key = `${action}:${id || ''}`;
    if (this.pending.has(key)) return;
    if (action === 'tab' || action === 'library-tab') {
      this.selectTab(action === 'library-tab' ? 'library' : button.dataset.msTab);
      return;
    }
    if (action === 'edit-avatar') { this.callbacks.onEditAvatar?.(); return; }
    if (action === 'check-update') { this.callbacks.onCheckUpdate?.(); return; }
    if (action === 'back') { this.goBack(); return; }
    if (action === 'library-back') { this.selectTab('library'); return; }
    if (action === 'playlist' || action === 'collection') {
      this.tab = 'library'; this.libraryMode = action === 'playlist' ? 'playlist' : button.dataset.msView;
      this.callbacks.onView?.(action === 'playlist' ? `playlist:${id}` : button.dataset.msView);
      this.signature = ''; this.update(this.state, this.status); this.scrollTop(); return;
    }
    if (action === 'queue') { this.openQueue(); return; }
    if (action === 'close-queue') { this.closeQueue(); return; }
    if (action === 'player') {
      this.closeQueue();
      if (this.state.currentId) this.callbacks.onOpenPlayer?.({ fromMini: button.classList.contains('ms-mini-song') });
      else this.callbacks.onImport?.();
      return;
    }
    if (action === 'bilibili-search' || action === 'bilibili-link') {
      this.closeQueue();
      this.callbacks.onBilibiliTool?.(action === 'bilibili-search' ? 'search' : 'link');
      return;
    }
    if (['search', 'import', 'settings', 'info', 'accounts', 'quality', 'rename', 'usage'].includes(action)) {
      this.closeQueue();
      if (action === 'search') this.callbacks.onSearch?.({ scope: button.dataset.msSearchScope || 'global', playlistId: button.dataset.msPlaylistId || null });
      else this.callbacks[{ import: 'onImport', settings: 'onSettings', info: 'onInfo', accounts: 'onAccounts', quality: 'onQuality', rename: 'onRename', usage: 'onUsage' }[action]]?.();
      return;
    }
    const callback = { play: 'onPlay', vote: 'onVote', add: 'onAdd', remove: 'onRemove', like: 'onLike', 'bilibili-preview': 'onPreviewBilibili', 'delete-playlist': 'onDeletePlaylist', logout: 'onLogout', 'revoke-usage': 'onRevokeUsage' }[action];
    if (!callback) return;
    this.pending.add(key);
    button.setAttribute('aria-busy', 'true');
    try { await this.callbacks[callback]?.(id); }
    catch (error) { this.callbacks.onError?.(error); }
    finally { this.pending.delete(key); button.removeAttribute('aria-busy'); }
  }
}
