import { appPath, appURL } from './app-path.js';
import { formatAudioQuality, isPlayingSharedAudio } from './audio-player.js';
import { neteaseArtworkPath } from './track-artwork.js';
import { memberVipBadges, renderTrackVip, trackVipBadge } from './vip-badges.js';
import { hasPlaybackFailure, roomPreparationLabel } from './playback-actions.js';
import { formatRoomActivity, libraryPlaylists, canRefreshPlaylist, PLAYLIST_REFRESH_FALLBACK } from './room-client.js';
import { dismissDialog, openSlidingDialog } from './dialog-slide.js';
import { VoteProgress, voteProgressMarkup } from './vote-progress.js';

export const TONGPIN_VERSION = '1.3';
export const ANDROID_DOWNLOAD_URL = 'https://music-direct.otisuki.xyz/music/downloads/Tongpin-Android-latest.apk';

const GLYPHS = {
  room: '<path d="M4 11a8 8 0 0 1 16 0v6a3 3 0 0 1-3 3h-1v-8h4M4 12h4v8H7a3 3 0 0 1-3-3z"/>',
  music: '<path d="M9 18V5l12-2v13M9 9l12-2"/><ellipse cx="6" cy="18" rx="3" ry="3"/><ellipse cx="18" cy="16" rx="3" ry="3"/>',
  wave: '<path d="M4 13h3l2-5 4 9 2-5h5"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/>',
  users: '<circle cx="9" cy="8" r="3"/><path d="M3 20v-2a6 6 0 0 1 12 0v2M16 5a3 3 0 0 1 0 6m2 2a5 5 0 0 1 3 5v2"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  arrow: '<path d="m9 5 7 7-7 7"/>',
  back: '<path d="m15 5-7 7 7 7"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h9M3 6h.01M3 12h.01M3 18h.01"/>',
  video: '<rect x="2.5" y="7" width="19" height="13" rx="3"/><path d="m8 3 4 4 4-4M8 20v1.5m8-1.5v1.5"/><path d="M10.5 10.5 15.5 13.5 10.5 16.5Z" fill="currentColor" stroke="none"/>',
  play: '<path d="m9 5 11 7-11 7z" fill="currentColor" stroke="none"/>',
  pause: '<path d="M7 5h4v14H7zM15 5h4v14h-4z" fill="currentColor" stroke="none"/>',
  heart: '<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8Z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  import: '<path d="M12 3v12m-4-4 4 4 4-4M4 15v5h16v-5"/>',
  palette: '<path d="M12 3a9 9 0 1 0 0 18h1.5a1.5 1.5 0 0 0 1.1-2.5 1.5 1.5 0 0 1 1.1-2.5H17a4 4 0 0 0 4-4c0-5-4-9-9-9Z"/><path d="M7.5 12h.01M10 7.5h.01M15 7.5h.01M17.5 11.5h.01" stroke-width="2.5"/>',
  settings: '<path d="M9 3h6l1 3 3 1 2 5-2 5-3 1-1 3H9l-1-3-3-1-2-5 2-5 3-1z"/><circle cx="12" cy="12" r="3"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10h.01"/>',
  feedback: '<path d="M20 15a2 2 0 0 1-2 2H9l-5 4V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2zM12 8v3m0 2.5v.01"/>',
  logout: '<path d="M9 4H4v16h5M10 12h11m-4-4 4 4-4 4"/>',
  next: '<path d="M19 5v14M5 5l11 7L5 19z"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  trash: '<path d="M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7"/>',
};
const icon = name => `<svg class="ms-icon" viewBox="0 0 24 24" aria-hidden="true">${GLYPHS[name] || GLYPHS.music}</svg>`;
function profileOption(action, label, glyph, { dialog = true } = {}) {
  return `<button type="button" data-ms-action="${action}"${dialog ? ' aria-haspopup="dialog"' : ''}>
    ${profileOptionContent(label, glyph)}
  </button>`;
}
function profileOptionContent(label, glyph) {
  return `<span class="ms-option-icon">${icon(glyph)}</span><span>${label}</span>${icon('arrow')}`;
}
export function settingsSwitch(id, label, checked) {
  return `<label class="ms-settings-switch">
    <span>${label}</span>
    <input id="${id}" type="checkbox" role="switch"${checked ? ' checked' : ''}>
    <span class="ms-switch-track" aria-hidden="true"></span>
  </label>`;
}
export function defaultVolumeSetting(id, defaultVolume) {
  const volume = Math.round(defaultVolume * 100);
  return `<div class="ms-default-volume">
    <div class="ms-default-volume-label"><label for="${id}">默认音量</label><output for="${id}" aria-hidden="true">${volume}%</output></div>
    <input id="${id}" type="range" min="0" max="100" value="${volume}" aria-valuetext="${volume}%" aria-describedby="${id}-hint">
    <p id="${id}-hint">进入房间时使用，仅在此设备生效。</p>
  </div>`;
}
export function bindDefaultVolumeSetting(input, setDefaultVolume) {
  const output = input.closest('.ms-default-volume').querySelector('output');
  input.addEventListener('input', () => {
    const percent = `${input.value}%`;
    output.value = percent;
    input.setAttribute('aria-valuetext', percent);
  });
  input.addEventListener('change', () => setDefaultVolume(input.valueAsNumber / 100));
}
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const imageURL = (value, fallback = appPath('assets/favicon.svg')) => {
  if (!value) return fallback;
  try { const source = String(value).startsWith('/assets/') ? appPath(value) : value; const url = new URL(source, appURL('')); return url.protocol === 'https:' || url.origin === location.origin ? escape(url.href) : fallback; }
  catch { return fallback; }
};
const badge = platform => {
  const [label, mark, style] = {
    netease: ['网易云', '云', 'cloud'], qq: ['QQ 音乐', 'Q', 'qq'], bilibili: ['B 站', 'B', 'bili'],
  }[platform] || ['平台音源', '♪', 'other'];
  return `<span class="ms-source ms-source-${style}" aria-label="${label}"><i aria-hidden="true">${mark}</i><span>${label}</span></span>`;
};
const time = seconds => `${Math.floor(Math.max(0, Number(seconds) || 0) / 60)}:${String(Math.floor(Math.max(0, Number(seconds) || 0) % 60)).padStart(2, '0')}`;
const countLabel = count => count > 999 ? `${(count / 1000).toFixed(1)}k` : String(count);
const PAGE_SCROLL_AREA = '.ms-room-queue, .ms-library-scroll, .ms-main:not(.ms-room-page, .ms-library-page)';
const TITLE_SCROLL_PIXELS_PER_SECOND = 30;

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
    this.currentTitle = null;
    this.voteProgress = new VoteProgress(icon);
    this.onTitleResize = () => this.updateTitleScroll();
    this.titleResize = new ResizeObserver(this.onTitleResize);
    this.media = window.matchMedia('(max-width:720px), (max-width:1000px) and (max-height:500px)');
    this.onResize = () => { if (!this.media.matches && this.sheet?.open) this.sheet.close(); };
    this.media.addEventListener('change', this.onResize);
  }

  mount(parent) {
    this.root = document.createElement('div');
    this.root.className = 'mobile-shell';
    this.root.innerHTML = `<div class="ms-page"></div>
      <div class="ms-dock">
        <div class="ms-mini">
          <div class="ms-mini-progress" aria-hidden="true"><i></i></div>
          <button class="ms-mini-song" data-ms-action="player" aria-label="暂无播放歌曲" disabled>
            <span class="ms-mini-art"></span>
            <span class="ms-mini-meta">
              <span class="track-vip-title"><strong>下一首心动，等你来点</strong><span class="current-track-vip ms-mini-vip" hidden></span></span>
              <small class="ms-mini-subtitle" hidden></small>
            </span>
          </button>
          <div class="ms-mini-controls">
            <div class="ms-mini-badges" hidden><span class="ms-mini-source"></span><span class="ms-mini-quality audio-quality-badge" hidden></span></div>
            <button class="ms-mini-play ms-icon-button" data-ms-action="play" aria-label="播放">${icon('play')}</button>
            <button class="ms-icon-button ms-mini-queue" data-ms-action="queue" aria-label="打开待播列表">${icon('list')}</button>
          </div>
        </div>
      <nav class="ms-tabs" aria-label="主要页面"><button data-ms-action="tab" data-ms-tab="room" class="ms-tab-active" aria-current="page">${icon('room')}<span>一起听</span></button><button data-ms-action="tab" data-ms-tab="library">${icon('music')}<span>我的音乐</span></button><button data-ms-action="tab" data-ms-tab="room-info">${icon('users')}<span>房间</span></button><button data-ms-action="tab" data-ms-tab="me">${icon('user')}<span>我的</span></button></nav></div>`;
    parent.append(this.root);
    document.fonts?.addEventListener('loadingdone', this.onTitleResize);
    this.onClick = event => this.handleClick(event);
    this.root.addEventListener('click', this.onClick);
    this.root.addEventListener('change', event => {
      if (event.target.id === 'ms-show-volume-slider') this.callbacks.onShowVolumeSlider?.(event.target.checked);
      if (event.target.id === 'ms-show-dock-gradient') this.callbacks.onShowDockGradient?.(event.target.checked);
    });
    this.sheet = document.createElement('dialog');
    this.sheet.className = 'ms-sheet';
    this.sheet.setAttribute('aria-labelledby', 'ms-queue-title');
    this.sheet.addEventListener('click', this.onClick);
    this.sheet.addEventListener('click', event => {
      if (event.target !== this.sheet) return;
      const rect = this.sheet.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) void this.closeQueue();
    });
    document.body.append(this.sheet);
    this.profileDialog = document.createElement('dialog');
    this.profileDialog.className = 'ms-profile-dialog';
    this.profileDialog.setAttribute('aria-labelledby', 'ms-profile-dialog-title');
    this.profileDialog.addEventListener('click', this.onClick);
    this.profileDialog.addEventListener('close', () => {
      if (this.profileDialog.open) return;
      this.profileDialog.replaceChildren();
      if (this.tab === 'me' && this.media.matches && !document.querySelector('dialog[open]')) {
        this.root.querySelector(`[data-ms-action="${this.profileDialog.dataset.profilePage}"]`)?.focus({ preventScroll: true });
      }
    });
    this.root.append(this.profileDialog);
  }

  destroy() {
    this.media.removeEventListener('change', this.onResize);
    document.fonts?.removeEventListener('loadingdone', this.onTitleResize);
    this.titleResize.disconnect();
    this.libraryAnimation?.cancel();
    this.voteProgress.destroy();
    this.currentTitle = null;
    if (this.profileDialog?.open) this.profileDialog.close();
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
  playlistArtwork(playlist) {
    const cover = playlist.cover || playlist.tracks[0]?.cover;
    if (!cover && playlist.platform === 'custom') return `<span class="ms-custom-art" aria-hidden="true">${icon('music')}</span>`;
    if (playlist.platform !== 'bilibili') return this.trackImage({ cover });

    const thumbnail = imageURL(cover, '');
    const image = thumbnail ? `<img src="${thumbnail}" alt="" referrerpolicy="no-referrer" loading="lazy">` : '';
    return `<span class="ms-bilibili-art" aria-hidden="true">${icon('video')}${image}</span>`;
  }
  header(title, { backLabel = '', subtitle = '', importButton = false, showSearch = true, settings = false, searchScope = 'global', playlistId = '', bilibili = false } = {}) {
    const leading = backLabel
      ? `<button type="button" class="ms-icon-button" data-ms-action="back" aria-label="${escape(backLabel)}">${icon('back')}</button>`
      : '';
    const action = importButton ? 'import' : bilibili ? 'bilibili-search' : 'search';
    const label = importButton ? '导入歌单' : bilibili ? '搜索 B 站视频'
      : playlistId ? '搜索当前歌单' : searchScope === 'local' ? '搜索我的音乐' : '全平台搜索歌曲';
    const primary = importButton || showSearch ? `<button class="ms-icon-button" data-ms-action="${action}" data-ms-search-scope="${searchScope}" data-ms-playlist-id="${escape(playlistId)}" aria-haspopup="dialog" aria-label="${label}">${icon(importButton ? 'plus' : 'search')}</button>` : '';
    return `<header class="ms-header ${backLabel ? 'ms-detail-header' : 'ms-tab-header'}">${leading}<div><h1>${escape(title)}</h1>${subtitle ? `<p>${escape(subtitle)}</p>` : ''}</div><div class="ms-header-actions">${primary}${settings ? `<button class="ms-icon-button" data-ms-action="settings" aria-label="房间设置">${icon('settings')}</button>` : ''}</div></header>`;
  }

  update(state, status = {}) {
    if (!this.root || !state?.user) return;
    const viewChanged = state.view !== this.lastView;
    if (viewChanged && this.lastView !== null) {
      if (state.view?.startsWith('playlist:')) { this.tab = 'library'; this.libraryMode = 'playlist'; }
      else if (state.view === 'favorites' || state.view === 'history') { this.tab = 'library'; this.libraryMode = state.view; }
      else if (this.libraryMode === 'playlist') this.libraryMode = 'overview';
    }
    this.lastView = state.view;
    this.state = state;
    this.status = status;
    this.root.classList.toggle('ms-dock-gradient', state.showDockGradient !== false);
    const signature = JSON.stringify({
      tab: this.tab, mode: this.libraryMode, view: state.view, user: state.user.username,
      room: state.roomName, current: state.current, queue: state.queue, queueVip: state.queueVip, liked: state.liked, connected: state.connected,
      history: state.history, members: state.members,
      activities: this.tab === 'room-info' ? state.activities : undefined,
      playlistOpening: state.playlistOpening, playlistOpenFailed: state.playlistOpenFailed,
      playlists: state.playlists.map(p => [p.id, p.name, p.updatedAt, p.cover, p.tracks.length, p.refreshOnOpen]),
    });
    if (signature !== this.signature) {
      const page = this.root.querySelector('.ms-page');
      const pageKey = JSON.stringify([this.tab, this.libraryMode, state.view]);
      const samePage = page.dataset.view === pageKey;
      const scrollTop = samePage ? page.querySelector(PAGE_SCROLL_AREA)?.scrollTop : 0;
      const sharing = page.querySelector('.room-source-sharing');
      const importStatus = samePage ? page.querySelector('.playlist-import-status') : null;
      const focused = document.activeElement?.closest('.mobile-shell .ms-page [data-ms-action]');
      const focusAction = focused?.dataset.msAction;
      const focusId = focused?.dataset.msId;
      const focusTab = focused?.dataset.msTab;
      const focusView = focused?.dataset.msView;
      const titleScrollTime = this.currentTitle?.firstElementChild.getAnimations?.()[0]?.currentTime;
      const focusTarget = !samePage && this.animateCollectionNavigation(page);
      const voteButton = samePage ? page.querySelector('.ms-vote') : null;
      const content = document.createElement('template');
      content.innerHTML = this.renderTab();
      if (voteButton) content.content.querySelector('.ms-vote')?.replaceWith(voteButton);
      if (importStatus) content.content.querySelector('.playlist-import-status')?.replaceWith(importStatus);
      page.replaceChildren(content.content);
      page.dataset.view = pageKey;
      this.observeCurrentTitle(page, titleScrollTime);
      const nextSharing = page.querySelector('.room-source-sharing');
      if (nextSharing && sharing) nextSharing.replaceWith(sharing);
      else if (nextSharing) this.callbacks.onSourceSharingRender?.(nextSharing);
      if (scrollTop) page.querySelector(PAGE_SCROLL_AREA).scrollTop = scrollTop;
      for (const button of this.root.querySelectorAll('.ms-tabs button')) {
        const active = button.dataset.msTab === this.tab;
        button.classList.toggle('ms-tab-active', active);
        if (active) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
      }
      this.signature = signature;
      if (focusTarget) {
        (page.querySelector(focusTarget) || page.querySelector('.ms-library-shortcuts button'))?.focus({ preventScroll: true });
      } else if (focusAction) {
        const replacement = [...page.querySelectorAll('[data-ms-action]')].find(b => b.dataset.msAction === focusAction && b.dataset.msId === focusId && b.dataset.msTab === focusTab && b.dataset.msView === focusView && !b.disabled);
        replacement?.focus({ preventScroll: true });
      }
    }
    this.voteProgress.update(this.root.querySelector('.ms-page .ms-vote'), state);
    const importStatus = this.root.querySelector('.ms-page')?.querySelector('.playlist-import-status');
    if (importStatus) this.callbacks.onPlaylistImportRender?.(importStatus);
    const listeningHours = this.root.querySelector('#ms-listening-hours');
    if (listeningHours) {
      const hours = ((state.listenedSeconds || 0) / 3600).toFixed(2);
      if (listeningHours.textContent !== hours) listeningHours.textContent = hours;
    }
    this.updateMini();
    if (this.sheet.open) this.renderQueueSheet();
  }

  animateCollectionNavigation(page) {
    this.libraryAnimation?.cancel();
    if (this.tab !== 'library' || !this.media.matches) return;
    const wasCollection = Boolean(page.querySelector('.ms-collection-page'));
    const entering = this.libraryMode !== 'overview' && page.firstElementChild && !wasCollection;
    const leaving = this.libraryMode === 'overview' && wasCollection;
    if (!entering && !leaving) return;
    const focusTarget = entering ? '.ms-detail-header [data-ms-action="back"]' : this.collectionTrigger || '.ms-library-shortcuts button';
    if (leaving) this.collectionTrigger = null;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return focusTarget;

    // Keep the outgoing page visible without rebuilding its track list.
    const outgoing = page.querySelector(PAGE_SCROLL_AREA);
    const scrollTop = outgoing.scrollTop;
    const snapshot = document.createElement('div');
    snapshot.className = 'ms-page ms-page-snapshot';
    snapshot.inert = true;
    snapshot.append(...page.children);
    snapshot.querySelectorAll('[id]').forEach(node => node.removeAttribute('id'));
    this.root.append(snapshot);
    outgoing.scrollTop = scrollTop;
    const from = { transform: 'translateX(100%)', zIndex: 2 };
    const to = { transform: 'translateX(0)', zIndex: 2 };
    const animated = entering ? page : snapshot;
    const style = getComputedStyle(animated);
    const animation = animated.animate(entering ? [from, to] : [to, from], {
      duration: parseFloat(style.getPropertyValue('--dialog-slide-duration')),
      easing: style.getPropertyValue('--dialog-slide-easing').trim(),
    });
    this.libraryAnimation = animation;
    const cleanup = () => {
      snapshot.remove();
      if (this.libraryAnimation === animation) this.libraryAnimation = null;
    };
    void animation.finished.then(cleanup, cleanup);
    return focusTarget;
  }

  observeCurrentTitle(page, scrollTime) {
    const title = page.querySelector('.ms-current-title[data-track-id]');
    const previous = this.currentTitle;
    this.titleResize.disconnect();
    this.currentTitle = title;
    if (!title) return;
    this.titleResize.observe(title);
    if (scrollTime == null || previous?.dataset.trackId !== title.dataset.trackId || previous.textContent !== title.textContent) return;
    this.updateTitleScroll();
    const animation = title.firstElementChild.getAnimations?.()[0];
    if (animation) animation.currentTime = scrollTime;
  }

  updateTitleScroll() {
    const title = this.currentTitle;
    const width = title?.getBoundingClientRect().width;
    if (!width) return;
    const textWidth = title.querySelector('.ms-current-title-text').getBoundingClientRect().width;
    const overflow = textWidth > width + 0.5;
    if (overflow) {
      const gap = parseFloat(getComputedStyle(title).getPropertyValue('--ms-title-scroll-gap'));
      title.style.setProperty('--ms-title-text-width', `${textWidth}px`);
      title.style.setProperty('--ms-title-scroll-duration', `${(textWidth + gap) / TITLE_SCROLL_PIXELS_PER_SECOND}s`);
    }
    title.toggleAttribute('data-overflow', overflow);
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
    const activities = (this.state.activities || []).map(entry => formatRoomActivity(entry, this.state.serverNow)).filter(Boolean);
    const members = this.getMembers();
    return activities.map(entry => {
      const marker = entry.type === 'skip'
        ? `<span class="room-skip-icon">${icon('next')}</span>`
        : this.avatar(members.find(member => member.id === entry.memberId) || { name: entry.memberId || '♪' });
      const actor = entry.actor ? `<strong>${escape(entry.actor)}</strong> ` : '';
      return `<li class="ms-room-activity-item">${marker}<div><p>${actor}${escape(entry.description)}</p><time datetime="${entry.dateTime}">${escape(entry.time)}</time></div></li>`;
    }).join('') || '<li class="ms-room-info-empty">还没有新动态。</li>';
  }

  renderRoom() {
    const state = this.state;
    const track = state.current || this.getTrack(state.currentId);
    const members = this.getMembers();
    const hasPlaylists = state.playlists.length > 0;
    const requesterId = track?.requestedBy;
    const requester = requesterId && (members.find(member => member.id === requesterId) || { id: requesterId });
    const requesterName = escape(requester?.name || requesterId);
    const attribution = requester
      ? `<span class="ms-room-requester" title="${requesterName}"><span class="ms-room-requester-avatar" aria-hidden="true">${this.avatar(requester)}</span><span class="sr-only">${requesterName}</span><span>点的歌</span></span>`
      : `<span class="ms-room-name"><span class="ms-room-dot" aria-hidden="true"></span><span>${escape(state.roomName)}</span></span>`;
    const cover = track ? `${this.trackImage(track)}<span class="ms-cover-play">${icon('play')}</span>`
      : '<span class="ms-empty-record" aria-hidden="true"><i>同频</i></span>';
    const title = escape(track?.title || '喜欢的音乐，放在一起');
    const current = `<span class="ms-current-cover">${cover}</span>
      <span class="ms-current-copy">
        <span class="ms-current-title-row">
          <strong class="ms-current-title"${track ? ` data-track-id="${escape(track.id)}"` : ''}><span class="ms-current-title-track"><span class="ms-current-title-text">${title}</span>${track ? `<span class="ms-current-title-repeat" aria-hidden="true">${title}</span>` : ''}</span></strong>
          ${track ? `<span class="track-vip-title ms-current-badges">${badge(track.platform)}${trackVipBadge(track)}</span>` : ''}
        </span>
        ${track?.artist ? `<span class="ms-current-artist">${escape(track.artist)}</span>` : ''}
      </span>`;
    return `${this.header('一起听', { subtitle: '同一首歌，同一个此刻', settings: true })}
      <main class="ms-main ms-room-page"><section class="ms-room-hero" aria-label="当前收听房间"><div class="ms-room-topline">${attribution}<span class="ms-room-online">${members.length} 人在线</span></div>
      ${track ? `<button type="button" class="ms-current" data-ms-action="player" aria-label="打开完整播放器：${escape(track.title)}">${current}</button>` : `<div class="ms-current">${current}</div>`}
      <div class="ms-room-actions"><button class="ms-primary" data-ms-action="search" aria-haspopup="dialog">${icon('plus')}点一首歌</button><button type="button" class="ms-vote vote-progress" data-ms-action="vote">${voteProgressMarkup()}</button></div>
      <button type="button" class="feedback-link ms-playback-feedback" data-ms-action="feedback-location" hidden>播放失败 · 前往「我的」使用 Bug 反馈</button></section>
      <div class="ms-section-title"><h2 id="ms-room-queue-title">接下来播放 <span>${state.queue.length}</span></h2><button class="ms-text-button" data-ms-action="search" aria-haspopup="dialog">点歌 ${icon('plus')}</button></div>
      <section class="ms-room-queue" aria-labelledby="ms-room-queue-title">
        ${state.queue.length ? `<div class="ms-tracks">${state.queue.map((id, index) => this.trackRow(id, index, true)).join('')}</div>` : this.empty(
          '下一首，想听什么？',
          hasPlaylists ? '去你的歌单，挑一首分享给大家。' : '',
          hasPlaylists ? 'library-tab' : '',
          '从我的音乐点歌',
        )}
      </section>
      </main>`;
  }

  empty(title, description, action = '', label = '') {
    return `<div class="ms-empty"><span class="ms-empty-glyph">${icon('music')}</span><h3>${escape(title)}</h3>${description ? `<p>${escape(description)}</p>` : ''}${action ? `<button class="ms-empty-button" data-ms-action="${action}">${escape(label)}${icon('arrow')}</button>` : ''}</div>`;
  }

  renderLibrary() {
    const state = this.state;
    const playlists = libraryPlaylists(state);
    if (this.libraryMode !== 'overview') {
      const playlist = playlists.find(p => `playlist:${p.id}` === state.view);
      if (this.libraryMode === 'playlist' && !playlist) this.libraryMode = 'overview';
      else return this.renderCollection(playlist);
    }
    const [bilibili, ...savedPlaylists] = playlists;
    return `${this.header('我的音乐', { subtitle: '把喜欢的，都留在这里', importButton: true })}
      <main class="ms-main ms-library-page">
        <div class="ms-section-title">
          <h2 id="ms-library-title">我的歌单 <span>${playlists.length}</span></h2>
          <div class="ms-playlist-actions">
            <button class="ms-text-button" type="button" data-ms-action="create-playlist" ${state.connected === false ? 'disabled' : ''}>${icon('plus')}新建歌单</button>
            <button class="ms-text-button" type="button" data-ms-action="import">${icon('import')}导入歌单</button>
          </div>
        </div>
        <section class="ms-library-scroll" aria-labelledby="ms-library-title">
          <div class="playlist-import-status" hidden></div>
          <div class="ms-playlist-grid">
            <div class="ms-library-featured">
              ${this.playlistCard(bilibili)}
              <div class="ms-library-shortcuts">
                <button type="button" data-ms-action="collection" data-ms-view="favorites">
                  <span class="ms-shortcut-icon ms-shortcut-heart">${icon('heart')}</span>
                  <span class="ms-shortcut-copy"><strong>我喜欢</strong><small>${state.liked.length} 首</small></span>
                </button>
                <button type="button" data-ms-action="collection" data-ms-view="history">
                  <span class="ms-shortcut-icon ms-shortcut-history">${icon('clock')}</span>
                  <span class="ms-shortcut-copy"><strong>最近播放</strong><small>${state.history.length} 首</small></span>
                </button>
              </div>
            </div>
            ${savedPlaylists.map(playlist => this.playlistCard(playlist)).join('')}
          </div>
          ${savedPlaylists.length ? '' : this.empty('每个人，都有自己的音乐私藏', '复制歌单分享链接，一次带来整张歌单。', 'import', '导入网易云 / QQ 歌单')}
          <p class="ms-library-footnote">歌单与收藏，跟着你的名字保存。</p>
        </section>
      </main>`;
  }

  playlistCard(playlist) {
    return `<button type="button" class="ms-playlist" data-ms-action="playlist" data-ms-id="${escape(playlist.id)}">
      <span class="ms-playlist-art">${this.playlistArtwork(playlist)}<span class="ms-playlist-count">${icon('music')}${countLabel(playlist.tracks.length)}</span></span>
      <strong>${escape(playlist.name)}</strong>
      <small>${playlist.platform === 'custom' ? '<span class="ms-private-label">自建歌单</span>' : badge(playlist.platform)}</small>
    </button>`;
  }

  renderCollection(playlist) {
    const favorites = this.libraryMode === 'favorites';
    const history = this.libraryMode === 'history';
    const ids = playlist ? playlist.tracks.map(t => t.id) : favorites ? this.state.liked : this.state.history;
    const title = playlist?.name || (favorites ? '我喜欢的音乐' : '最近播放');
    const bilibili = playlist?.platform === 'bilibili';
    const custom = playlist?.platform === 'custom';
    const opening = Boolean(playlist && this.state.playlistOpening);
    const refresh = canRefreshPlaylist(playlist)
      ? `<button type="button" class="playlist-refresh-toggle" data-ms-action="playlist-refresh-option" data-ms-id="${escape(playlist.id)}"
          aria-pressed="${playlist.refreshOnOpen === true}" ${this.state.connected === false ? 'disabled' : ''}>打开时更新</button>`
      : '';
    const add = custom ? `<button class="ms-text-button" data-ms-action="search" data-ms-search-scope="global" data-ms-playlist-id="${escape(playlist.id)}" data-ms-add-to-playlist ${this.state.connected === false ? 'disabled' : ''}>${icon('plus')}添加歌曲</button>` : '';
    const toolbar = bilibili ? `<button class="ms-text-button" data-ms-action="bilibili-link">${icon('plus')}添加链接</button>`
      : playlist ? `<div class="ms-playlist-actions">${add}${refresh}<button class="ms-text-button" data-ms-action="delete-playlist" data-ms-id="${escape(playlist.id)}" aria-label="移除这张歌单">${icon('trash')}</button></div>` : '';
    const empty = bilibili ? this.empty('这里还没有收藏的 B 站视频', '搜索视频或粘贴分享链接来收藏。', 'bilibili-search', '搜索 B 站视频')
      : playlist ? this.empty('这张歌单还没有歌曲。', '')
      : this.empty(favorites ? '把每一次心动收藏起来' : '听过的歌，会留在这里', favorites ? '在播放器点亮爱心，就能在这里找到。' : '让一首歌陪你慢慢听完。', 'library-back', '去看看我的歌单');
    const note = !opening && playlist && (this.state.playlistOpenFailed ? PLAYLIST_REFRESH_FALLBACK
      : playlist.partial ? `已保存 ${playlist.tracks.length} / ${playlist.total} 首，部分曲目未能读取。` : '');
    return `${this.header(playlist ? '歌单' : title, { backLabel: '返回我的音乐', showSearch: !opening, searchScope: 'local', playlistId: playlist?.id || '', bilibili })}<main class="ms-main ms-collection-page"><section class="ms-collection-intro"><div class="ms-collection-art${favorites ? ' ms-favorite-art' : history ? ' ms-history-art' : ''}">${playlist ? this.playlistArtwork(playlist) : icon(favorites ? 'heart' : 'clock')}</div><div><h2>${escape(title)}</h2>${playlist && !custom ? badge(playlist.platform) + (refresh ? ' <span class="ms-private-label">只读</span>' : '') : `<span class="ms-private-label">${custom ? '自建歌单' : '只属于你的音乐'}</span>`}${opening ? '' : `<p>${ids.length} ${bilibili ? '条视频' : '首歌曲'}</p>`}</div></section>
      <div class="ms-collection-toolbar"><span>${icon('list')}${bilibili ? '视频列表' : '歌曲列表'} ${opening ? '' : `<b>${ids.length}</b>`}</span>${toolbar}</div>
      ${note ? `<p class="ms-import-note" role="status">${note}</p>` : ''}
      ${opening ? '<div class="playlist-opening" role="status"><span class="playlist-spinner" aria-hidden="true"></span>正在更新歌单…</div>'
        : ids.length ? `<div class="ms-tracks">${ids.map((id, index) => this.trackRow(id, index, false, bilibili, custom ? playlist.id : '')).join('')}</div>` : empty}
      </main>`;
  }

  trackRow(id, index, queued = false, preview = false, customPlaylistId = '') {
    const track = this.getTrack(id);
    if (!track) return '';
    const current = id === this.state.currentId;
    const alreadyQueued = this.state.queue.includes(id);
    const rowAction = current ? 'player' : alreadyQueued ? 'queue' : 'add';
    const offline = this.state.connected === false;
    const liked = this.state.liked.includes(id);
    const requester = track.requestedBy === this.state.user.username ? '你' : track.requestedBy;
    const audition = (preview || (customPlaylistId && track.platform === 'bilibili')) ? `<button class="ms-icon-button ms-track-preview" data-ms-action="bilibili-preview" data-ms-id="${escape(id)}" aria-label="试听：${escape(track.title)}" ${offline ? 'disabled' : ''}>${icon('play')}</button>` : '';
    const like = !queued && !customPlaylistId ? `<button class="ms-track-like ms-icon-button${liked ? ' ms-liked' : ''}" data-ms-action="like" data-ms-id="${escape(id)}" aria-label="${liked ? '取消收藏' : '收藏'}：${escape(track.title)}" aria-pressed="${liked}" ${offline ? 'disabled' : ''}>${icon('heart')}</button>` : '';
    const removeFromPlaylist = customPlaylistId ? `<button class="ms-icon-button ms-track-action" data-ms-action="playlist-remove-track" data-ms-id="${escape(id)}" data-ms-playlist-id="${escape(customPlaylistId)}" aria-label="从歌单移除：${escape(track.title)}" ${offline ? 'disabled' : ''}>${icon('trash')}</button>` : '';
    return `<div class="ms-track${current ? ' ms-track-current' : ''}"><span class="ms-track-index">${current ? '<i class="ms-row-wave"><i></i><i></i><i></i></i>' : String(index + 1).padStart(2, '0')}</span>${queued ? `<span class="ms-track-image">${this.trackImage(track)}</span><span class="ms-track-copy"><strong><span>${escape(track.title)}</span>${badge(track.platform)}${trackVipBadge(track)}</strong><small>${escape(requester ? `${requester} 点的歌` : track.artist)}</small></span>` : `<button class="ms-track-main" ${offline && rowAction === 'add' ? 'disabled' : ''} data-ms-action="${rowAction}" data-ms-id="${escape(id)}" aria-label="${current ? '打开播放器' : alreadyQueued ? '查看待播列表' : '点歌'}：${escape(track.title)}"><span class="ms-track-image">${this.trackImage(track)}</span><span class="ms-track-copy"><strong><span>${escape(track.title)}</span>${badge(track.platform)}${trackVipBadge(track)}</strong><small>${escape(track.artist)}</small></span></button>`}${audition}${like}${removeFromPlaylist}<button class="ms-track-action ms-icon-button" data-ms-action="${queued ? 'remove' : 'add'}" data-ms-id="${escape(id)}" ${offline || (!queued && (current || alreadyQueued)) ? 'disabled' : ''} aria-label="${queued ? '移除待播歌曲' : current || alreadyQueued ? '已加入房间' : '将歌曲加入房间'}：${escape(track.title)}">${icon(queued ? 'close' : current || alreadyQueued ? 'check' : 'plus')}</button></div>`;
  }

  renderMe() {
    const state = this.state;
    const me = this.getMembers().find(m => m.id === state.user.username) || { name: state.user.username };
    return `${this.header('我的', { showSearch: false })}
      <main class="ms-main ms-profile-page">
        <section class="ms-profile-intro">
          ${this.avatar(me, 'ms-profile-avatar')}
          <h2>${escape(state.user.username)}</h2>
        </section>
        <div class="ms-profile-counts">
          <button data-ms-action="library-tab"><strong>${state.playlists.length}</strong><span>我的歌单</span></button>
          <button data-ms-action="collection" data-ms-view="favorites"><strong>${state.liked.length}</strong><span>喜欢的音乐</span></button>
          <button data-ms-action="collection" data-ms-view="history"><strong>${state.history.length}</strong><span>最近播放</span></button>
          <div class="ms-profile-listening"><strong><b id="ms-listening-hours"></b><small>小时</small></strong><span>已听时长</span></div>
        </div>
        <div class="ms-profile-options">
          <button type="button" data-ms-action="personal-settings" aria-haspopup="dialog"><span class="ms-option-icon">${icon('settings')}</span><span>设置</span>${icon('arrow')}</button>
          <button type="button" data-ms-action="settings" aria-haspopup="dialog"><span class="ms-option-icon">${icon('settings')}</span><span>房间设置</span>${icon('arrow')}</button>
          <button type="button" data-ms-action="bug-feedback" aria-labelledby="ms-feedback-label" aria-describedby="ms-feedback-hint"><span class="ms-option-icon">${icon('feedback')}</span><span id="ms-feedback-label">Bug 反馈</span><small id="ms-feedback-hint">发送播放情况</small></button>
          <button type="button" data-ms-action="about" aria-haspopup="dialog"><span class="ms-option-icon">${icon('info')}</span><span>关于</span>${icon('arrow')}</button>
        </div>
      </main>`;
  }

  openProfileDialog(action) {
    if (this.profileDialog.open) return;
    const about = action === 'about';
    this.profileDialog.dataset.profilePage = action;
    this.profileDialog.innerHTML = `${this.header(about ? '关于' : '设置', { backLabel: '返回我的', showSearch: false })}
      ${about ? this.renderAbout() : this.renderPersonalSettings()}`;
    if (!about) bindDefaultVolumeSetting(this.profileDialog.querySelector('#ms-default-volume'), value => this.callbacks.onDefaultVolume?.(value));
    this.profileDialog.querySelector('h1').id = 'ms-profile-dialog-title';
    openSlidingDialog(this.profileDialog, 'right');
  }

  renderAbout() {
    const { onCheckUpdate, legacyAndroidUpdate } = this.callbacks;
    const update = onCheckUpdate ? profileOption('check-update', '检查更新', 'import', { dialog: false }) : '';
    return `<main class="ms-main ms-about-page">
      <div class="ms-about-brand">
        <img src="${appPath('assets/favicon.svg')}" width="56" height="56" alt="">
        <h2>同频</h2>
      </div>
      <dl class="ms-about-details">
        <div><dt>${legacyAndroidUpdate ? '网页版本' : '当前版本'}</dt><dd>v${TONGPIN_VERSION}</dd></div>
        <div><dt>项目所有者 · Owner</dt><dd><a href="https://github.com/OtiXYZ" target="_blank" rel="noopener noreferrer">@OtiXYZ</a></dd></div>
        <div><dt>协作者 · Collaborator</dt><dd><a href="https://github.com/TheSatchel" target="_blank" rel="noopener noreferrer">@TheSatchel</a></dd></div>
      </dl>
      <div class="ms-profile-options ms-settings-card">
        ${update}
        ${legacyAndroidUpdate ? `<a class="ms-update-download" href="${ANDROID_DOWNLOAD_URL}">${profileOptionContent('下载新版 APK', 'import')}</a>` : ''}
        ${profileOption('open-source', '开源许可证与源码', 'info')}
        ${profileOption('usage', '用户协议与数据说明', 'info')}
      </div>
      <div class="ms-about-consent">
        <button type="button" class="usage-revoke-button" data-ms-action="revoke-usage">取消同意用户协议</button>
      </div>
    </main>`;
  }

  renderPersonalSettings() {
    const { defaultVolume, showVolumeSlider, showDockGradient } = this.state;
    return `<main class="ms-main ms-settings-page">
        <section class="ms-settings-group" aria-labelledby="ms-appearance-settings-title">
          <h2 id="ms-appearance-settings-title">外观</h2>
          <div class="ms-profile-options ms-settings-card">
            ${profileOption('theme', '主题', 'palette')}
            ${profileOption('playback-page', '播放页', 'wave')}
            ${settingsSwitch('ms-show-dock-gradient', '底栏渐变背景', showDockGradient !== false)}
          </div>
        </section>
        <section class="ms-settings-group" aria-labelledby="ms-player-settings-title">
          <h2 id="ms-player-settings-title">播放</h2>
          <div class="ms-profile-options ms-settings-card">
            ${profileOption('quality', '本机播放音质', 'music')}
            ${settingsSwitch('ms-show-volume-slider', '显示播放器音量条', showVolumeSlider)}
            ${defaultVolumeSetting('ms-default-volume', defaultVolume)}
            ${profileOption('info', '播放与音源说明', 'info')}
          </div>
        </section>
        <section class="ms-settings-group" aria-labelledby="ms-account-settings-title">
          <h2 id="ms-account-settings-title">账号</h2>
          <div class="ms-profile-options ms-settings-card">
            ${profileOption('edit-avatar', '设置头像', 'user')}
            ${profileOption('rename', '修改名字', 'user')}
            ${profileOption('accounts', '音乐账号', 'music')}
          </div>
          <button type="button" class="ms-settings-logout" data-ms-action="logout">${icon('logout')}退出登录</button>
        </section>
      </main>`;
  }

  updateMini() {
    const state = this.state;
    const preparationLabel = roomPreparationLabel(state);
    const track = state.current || this.getTrack(state.currentId);
    const mini = this.root.querySelector('.ms-mini');
    const trackId = track?.id || '';
    if (mini.dataset.track !== trackId) {
      mini.dataset.track = trackId;
      mini.querySelector('.ms-mini-art').innerHTML = track ? this.trackImage(track) : icon('music');
      mini.querySelector('.ms-mini-meta strong').textContent = track?.title || '下一首心动，等你来点';
      mini.querySelector('.ms-mini-badges').hidden = !track;
      mini.querySelector('.ms-mini-source').innerHTML = track ? badge(track.platform) : '';
    }
    renderTrackVip(this.root.querySelector('.ms-mini-vip'), track);
    const failed = !preparationLabel && hasPlaybackFailure(state.currentId, this.status);
    const feedback = this.root.querySelector('.ms-playback-feedback');
    if (feedback) feedback.hidden = !failed;
    const subtitle = state.connected === false ? '连接已断开，正在重连…' : preparationLabel || (failed ? '播放失败 · 去「我的」反馈' : this.status.state === 'blocked' ? '点播放，开始收听' : this.status.state === 'loading' ? '正在获取音源…' : isPlayingSharedAudio(state, this.status) ? '正在使用会员增益' : track?.artist || '');
    const subtitleNode = mini.querySelector('.ms-mini-subtitle');
    subtitleNode.textContent = subtitle;
    subtitleNode.hidden = !subtitle;
    const qualityStatus = this.status.currentId === state.currentId ? this.status : {};
    const qualityLabel = formatAudioQuality(qualityStatus, { compact: true });
    const qualityNode = mini.querySelector('.ms-mini-quality');
    qualityNode.hidden = !qualityLabel;
    qualityNode.textContent = qualityLabel;
    qualityNode.title = formatAudioQuality(qualityStatus);
    qualityNode.setAttribute('aria-label', qualityLabel ? `实际音质：${qualityNode.title}` : '');
    qualityNode.dataset.lossless = String(qualityStatus.quality?.lossless === true);
    qualityNode.dataset.limited = String(qualityStatus.qualityLimited === true);
    const playing = !preparationLabel && this.status.currentId === state.currentId && this.status.state === 'playing';
    const play = this.root.querySelector('.ms-mini-play');
    const label = preparationLabel || (this.status.state === 'blocked' ? '开始收听' : state.playing && this.status.state !== 'error' ? '暂停' : '播放');
    if (play.getAttribute('aria-label') !== label || !play.children.length) { play.innerHTML = icon(label === '暂停' ? 'pause' : 'play'); play.setAttribute('aria-label', label); }
    play.disabled = !track || state.connected === false || Boolean(preparationLabel);
    play.setAttribute('aria-pressed', String(playing));
    const miniSong = this.root.querySelector('.ms-mini-song');
    miniSong.disabled = !track;
    miniSong.setAttribute('aria-label', track ? `打开播放器：${track.title}` : '暂无播放歌曲');
    this.root.querySelector('.ms-mini-progress i').style.width = `${track?.duration ? Math.min(100, Math.max(0, state.elapsed / track.duration * 100)) : 0}%`;
    this.root.querySelector('.ms-mini-art').classList.toggle('ms-mini-art-playing', playing);
    this.root.querySelector('.ms-mini-queue').setAttribute('aria-label', `待播列表，${state.queue.length}首`);
  }

  renderQueueSheet() {
    const { current, queue, queueVip, votes, threshold } = this.state;
    const key = JSON.stringify([current, queue, queueVip, votes, threshold]);
    if (key === this.sheetSignature) return;
    const count = queue.length + (current ? 1 : 0);
    const scrollTop = this.sheet.querySelector('.ms-sheet-list')?.scrollTop || 0;
    const rows = queue.map((id, index) => this.trackRow(id, index, true)).join('');
    this.sheet.innerHTML = `
      <div class="ms-sheet-handle" aria-hidden="true"></div>
      <header>
        <div><h2 id="ms-queue-title">正在一起听 <span>${count}</span></h2><p>超过在线人数一半，即可切歌</p></div>
        <button class="ms-icon-button" data-ms-action="close-queue" aria-label="关闭待播列表">${icon('close')}</button>
      </header>
      ${current ? `<button class="ms-queue-current" data-ms-action="player">
        ${this.trackImage(current)}
        <span><strong>${escape(current.title)}</strong><small>${badge(current.platform)}${trackVipBadge(current)}当前歌曲</small></span>
        ${icon('room')}
      </button>` : ''}
      ${queue.length ? `<div class="ms-sheet-queue">
        <div class="ms-sheet-list">${rows}</div>
        <div class="ms-sheet-queue-blur" aria-hidden="true" inert><div>${rows}</div></div>
      </div>` : ''}
      ${count ? `<div class="ms-sheet-footer"><button class="ms-primary" data-ms-action="search">${icon('plus')}继续点歌</button></div>`
        : `<div class="ms-sheet-list ms-sheet-empty">${this.empty('下一首，等你来点', '把喜欢的歌，放给同频的人听。', 'search', '点一首歌')}</div>`}`;
    const list = this.sheet.querySelector('.ms-sheet-list');
    const blur = this.sheet.querySelector('.ms-sheet-queue-blur > div');
    if (blur) {
      const alignBlur = () => { blur.scrollTop = list.scrollTop; };
      list.scrollTop = scrollTop;
      alignBlur();
      list.addEventListener('scroll', alignBlur, { passive: true });
    }
    this.sheetSignature = key;
  }

  openQueue() {
    if (this.sheet.open) return;
    this.sheetSignature = '';
    this.renderQueueSheet();
    openSlidingDialog(this.sheet, 'bottom');
  }
  closeQueue() { return dismissDialog(this.sheet); }
  scrollTop() {
    const content = this.root?.querySelector(PAGE_SCROLL_AREA);
    if (content) content.scrollTop = 0;
  }

  selectTab(tab) {
    this.tab = tab;
    if (tab === 'library') this.libraryMode = 'overview';
    if (tab === 'room') this.callbacks.onView?.('queue');
    else if (this.state?.playlistOpening) this.callbacks.onView?.(this.state.view);
    this.signature = '';
    this.update(this.state, this.status);
    this.scrollTop();
  }

  goBack() {
    if (this.profileDialog?.open) {
      void dismissDialog(this.profileDialog);
      return true;
    }
    if (!this.media.matches || !this.state || this.tab === 'room') return false;
    this.selectTab(this.tab === 'library' && this.libraryMode !== 'overview' ? 'library' : 'room');
    return true;
  }

  async handleClick(event) {
    const button = event.target.closest('[data-ms-action]');
    if (!button || button.disabled || !this.state) return;
    event.stopPropagation();
    const fromQueue = this.sheet.contains(button);
    if (fromQueue && !this.sheet.classList.contains('dialog-slide-visible')) return;
    const action = button.dataset.msAction;
    const id = button.dataset.msId;
    const key = `${action}:${id || ''}`;
    if (this.pending.has(key)) return;
    if (action === 'tab' || action === 'library-tab') {
      this.selectTab(action === 'library-tab' ? 'library' : button.dataset.msTab);
      return;
    }
    if (action === 'personal-settings' || action === 'about') {
      this.openProfileDialog(action);
      return;
    }
    if (action === 'edit-avatar') { this.callbacks.onEditAvatar?.(); return; }
    if (action === 'bug-feedback') { void this.callbacks.onFeedback?.(button); return; }
    if (action === 'feedback-location') {
      this.selectTab('me');
      this.root.querySelector('[data-ms-action="bug-feedback"]')?.focus();
      return;
    }
    if (action === 'check-update') { this.callbacks.onCheckUpdate?.(); return; }
    if (action === 'open-source') { this.callbacks.onOpenSource?.(); return; }
    if (action === 'back') { this.goBack(); return; }
    if (action === 'library-back') { this.selectTab('library'); return; }
    if (action === 'playlist' || action === 'collection') {
      this.collectionTrigger = action === 'playlist' ? `[data-ms-action="playlist"][data-ms-id="${CSS.escape(id)}"]`
        : `[data-ms-action="collection"][data-ms-view="${CSS.escape(button.dataset.msView)}"]`;
      this.tab = 'library'; this.libraryMode = action === 'playlist' ? 'playlist' : button.dataset.msView;
      this.callbacks.onView?.(action === 'playlist' ? `playlist:${id}` : button.dataset.msView, { openPlaylist: action === 'playlist' });
      this.update(this.state, this.status); this.scrollTop(); return;
    }
    if (action === 'queue') { this.openQueue(); return; }
    if (action === 'close-queue') { void this.closeQueue(); return; }
    if (fromQueue && (action === 'player' || action === 'search')) {
      await this.closeQueue();
      if (!this.sheet.isConnected) return;
    }
    if (action === 'player') {
      if (this.state.currentId) this.callbacks.onOpenPlayer?.({ fromMini: button.classList.contains('ms-mini-song') });
      return;
    }
    if (action === 'bilibili-search' || action === 'bilibili-link') {
      this.callbacks.onBilibiliTool?.(action === 'bilibili-search' ? 'search' : 'link');
      return;
    }
    if (['search', 'import', 'create-playlist', 'settings', 'info', 'accounts', 'quality', 'theme', 'playback-page', 'rename', 'usage'].includes(action)) {
      if (action === 'search') this.callbacks.onSearch?.({
        scope: button.dataset.msSearchScope || 'global',
        playlistId: button.dataset.msPlaylistId || null,
        addToPlaylist: button.hasAttribute('data-ms-add-to-playlist'),
        roomSheet: !button.dataset.msPlaylistId && button.dataset.msSearchScope !== 'local',
      });
      else this.callbacks[{
        import: 'onImport', 'create-playlist': 'onCreatePlaylist', settings: 'onSettings', info: 'onInfo',
        accounts: 'onAccounts', quality: 'onQuality', theme: 'onTheme',
        'playback-page': 'onPlaybackPage',
        rename: 'onRename', usage: 'onUsage',
      }[action]]?.();
      return;
    }
    const callback = { play: 'onPlay', vote: 'onVote', add: 'onAdd', remove: 'onRemove', like: 'onLike', 'bilibili-preview': 'onPreviewBilibili', 'delete-playlist': 'onDeletePlaylist', 'playlist-remove-track': 'onRemovePlaylistTrack', 'playlist-refresh-option': 'onPlaylistRefresh', logout: 'onLogout', 'revoke-usage': 'onRevokeUsage' }[action];
    if (!callback) return;
    this.pending.add(key);
    button.setAttribute('aria-busy', 'true');
    try { await this.callbacks[callback]?.(id, button.dataset.msPlaylistId); }
    catch (error) { this.callbacks.onError?.(error); }
    finally { this.pending.delete(key); button.removeAttribute('aria-busy'); }
  }
}
