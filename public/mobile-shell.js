import { canBrowseCatalog } from './music-detail.js';
import { animationRate, motionEasing } from './animation-performance.js';
import { syncAudioChoice } from './audio-choice.js';
import { watchTabletRotation } from './tablet-motion.js';
import { canUseLocalMusic } from './local-music.js';
import { roomReactionEntry } from './room-reactions.js';
import { RoomReadiness, readinessControl } from './room-readiness.js';
import { RoomSuggestions } from './room-suggestions.js';
import { isRandomRoom, roomRequestIds, roomCanAdvance } from './room-playback.js';
import { appPath, appURL } from './app-path.js';
import { catalogSource, catalogTrackLabel, roomKugouRequest } from './catalog-sources.js';
import { soloKugouLookup } from './song-versions.js';
import { formatAudioQuality, isPlayingSharedAudio } from './audio-player.js';
import { neteaseArtworkPath } from './track-artwork.js';
import { memberVipBadges, QQCollectionBadges, renderTrackVip, trackVipBadge } from './vip-badges.js';
import { guardTransportPress, hasPlaybackFailure, playbackControl, playbackNotice, roomPreparationLabel } from './playback-actions.js';
import { formatRoomActivity, libraryPlaylists, canRefreshPlaylist, PLAYLIST_REFRESH_FALLBACK } from './room-client.js';
import { dismissDialog, openSlidingDialog } from './dialog-slide.js';
import { VoteProgress, voteProgressMarkup } from './vote-progress.js';
import { homePersonalVisible, homeMusicSections, homeMusicTitle, listeningSearch, placeTrackMenu, renderHomeMusicPage, renderListeningHome, renderRoomForm, renderRoomLobby, renderTrackMenu } from './listening-home.js';
import { appearanceChange, canUseAppearanceOptions, experimentEnabled, interfaceExperiments, setAnimationRate, setExperiment } from './theme.js';

export const TONGPIN_VERSION = '2.2.5';
export const ANDROID_DOWNLOAD_URL = 'https://music-direct.otisuki.xyz/music/downloads/Tongpin-Android-latest.apk';

const GLYPHS = {
  siteBell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9Zm-8 12a2.3 2.3 0 0 0 4 0"/>',
  home: '<path d="m3 10 9-7 9 7v10h-6v-6H9v6H3z"/>',
  room: '<path d="M4 11a8 8 0 0 1 16 0v6a3 3 0 0 1-3 3h-1v-8h4M4 12h4v8H7a3 3 0 0 1-3-3z"/>',
  music: '<path d="M9 18V5l12-2v13M9 9l12-2"/><ellipse cx="6" cy="18" rx="3" ry="3"/><ellipse cx="18" cy="16" rx="3" ry="3"/>',
  disc: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.5"/><path d="M12 6a6 6 0 0 0-6 6m6 6a6 6 0 0 0 6-6"/>',
  radar: '<circle cx="12" cy="12" r="9"/><path d="M12 12l6.36-6.36M17 12a5 5 0 1 1-5-5"/><circle cx="12" cy="12" r="1"/>',
  wave: '<path d="M4 13h3l2-5 4 9 2-5h5"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/>',
  users: '<circle cx="9" cy="8" r="3"/><path d="M3 20v-2a6 6 0 0 1 12 0v2M16 5a3 3 0 0 1 0 6m2 2a5 5 0 0 1 3 5v2"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  refresh: '<path d="M20 4v6h-6M4 20v-6h6M20 10a8.2 8.2 0 0 0-15-2M4 14a8.2 8.2 0 0 0 15 2"/>',
  key: '<circle cx="8" cy="15" r="5"/><path d="m12 11 8-8m-4 4 3 3m-1-5 3 3"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 4v3"/>',
  minus: '<path d="M5 12h14"/>',
  arrow: '<path d="m9 5 7 7-7 7"/>',
  back: '<path d="m15 5-7 7 7 7"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h9M3 6h.01M3 12h.01M3 18h.01"/>',
  bilibili: '<rect x="2" y="6.5" width="20" height="14" rx="3.5"/><path d="m7 2.3 4.2 4.2m5.8-4.2-4.2 4.2M7.5 20.5v1.3m9-1.3v1.3"/><rect x="4.8" y="9.3" width="14.4" height="8.4" rx="1.3"/><path d="m7.7 13.1 1.9-.8m4.8 0 1.9.8M10.2 15q.9 1.4 1.8 0 .9 1.4 1.8 0" stroke-width="1.12"/>',
  play: '<path d="m9 5 11 7-11 7z" fill="currentColor" stroke="none"/>',
  pause: '<path d="M7 5h4v14H7zM15 5h4v14h-4z" fill="currentColor" stroke="none"/>',
  heart: '<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8Z"/>',
  speed: '<path d="M3 18a10 10 0 1 1 18 0H3ZM12 14l4-5M6 12h1m10 0h1M12 6v1"/><circle cx="12" cy="14" r="1"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  import: '<path d="M12 3v12m-4-4 4 4 4-4M4 15v5h16v-5"/>',
  palette: '<path d="M12 3a9 9 0 1 0 0 18h1.5a1.5 1.5 0 0 0 1.1-2.5 1.5 1.5 0 0 1 1.1-2.5H17a4 4 0 0 0 4-4c0-5-4-9-9-9Z"/><path d="M7.5 12h.01M10 7.5h.01M15 7.5h.01M17.5 11.5h.01" stroke-width="2.5"/>',
  settings: '<path d="M9 3h6l1 3 3 1 2 5-2 5-3 1-1 3H9l-1-3-3-1-2-5 2-5 3-1z"/><circle cx="12" cy="12" r="3"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10h.01"/>',
  contact: '<path d="M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Zm-1 1 9 7 9-7"/>',
  feedback: '<path d="M20 15a2 2 0 0 1-2 2H9l-5 4V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2zM12 8v3m0 2.5v.01"/>',
  chart: '<path d="M4 19h16M7 15v-4m5 4V7m5 8V3"/>',
  logout: '<path d="M9 4H4v16h5M10 12h11m-4-4 4 4-4 4"/>',
  next: '<path d="M19 5v14M5 5l11 7L5 19z"/>',
  volume: '<path d="M3 9h4l5-4v14l-5-4H3zM16 9a4 4 0 0 1 0 6m3-8a7 7 0 0 1 0 10"/>',
  mute: '<path d="M3 9h4l5-4v14l-5-4H3zM16 10l5 5m0-5-5 5"/>',
  'play-next': '<path d="M4 5h16M4 10h16M4 15h7m3 0 3 3 4-4m-4-3v7"/>',
  shuffle: '<path d="M3 6h2c4 0 7 12 11 12h5m-4-4 4 4-4 4M3 18h2c1.8 0 3.2-2.2 4.6-4.8m2.8-4.5C13.6 7.1 14.8 6 16 6h5m-4-4 4 4-4 4"/>',
  repeat: '<path d="m17 2 4 4-4 4m4-4H7a4 4 0 0 0-4 4v2m4 10-4-4 4-4m-4 4h14a4 4 0 0 0 4-4v-2"/>',
  save: '<path d="M3 5h14M3 10h14M3 15h8m7-2v8m-4-4h8"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  grip: '<path d="M5 8h14M5 12h14M5 16h14"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  trash: '<path d="M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7"/>',
};
const icon = name => `<svg class="ms-icon" viewBox="0 0 24 24" aria-hidden="true">${GLYPHS[name] || GLYPHS.music}</svg>`;
function localImportButton() {
  return `<button type="button" class="ms-primary lm-import" data-ms-action="local-import" aria-haspopup="dialog">${icon('import')}导入音乐</button>`;
}
const trackMenuSelector = key => `[data-tp-track-menu="${CSS.escape(key)}"]`;
function trackMenuTrigger(menu) {
  const buttons = menu?.querySelectorAll(':scope > .tg-menu-fallback > :is(button, summary)');
  return buttons && Array.from(buttons).find(button => button.getClientRects().length);
}
function profileOption(action, label, glyph, { dialog = true } = {}) {
  return `<button type="button" data-ms-action="${action}"${dialog ? ' aria-haspopup="dialog"' : ''}>
    ${profileOptionContent(label, glyph)}
  </button>`;
}
function profileOptionContent(label, glyph) {
  return `<span class="ms-option-icon">${icon(glyph)}</span><span>${label}</span>${icon('arrow')}`;
}
export function settingsSwitch(id, label, checked, experiment) {
  return `<label class="ms-settings-switch">
    <span>${label}</span>
    <input id="${id}" type="checkbox" role="switch"${experiment ? ` data-interface-experiment="${experiment}"` : ''}${checked ? ' checked' : ''}>
    <span class="ms-switch-track" aria-hidden="true"></span>
  </label>`;
}
function defaultVolumeSetting(id, defaultVolume) {
  const volume = Math.round(defaultVolume * 100);
  return `<div class="ms-default-volume">
    <div class="ms-default-volume-label"><label for="${id}">默认音量</label><output for="${id}" aria-hidden="true">${volume}%</output></div>
    <input id="${id}" type="range" min="0" max="100" value="${volume}" aria-valuetext="${volume}%" aria-describedby="${id}-hint">
    <p id="${id}-hint">进入房间时使用，仅在此设备生效。</p>
  </div>`;
}
function bindDefaultVolumeSetting(input, setDefaultVolume) {
  input.style.setProperty('--fill', input.value + '%');
  const output = input.closest('.ms-default-volume').querySelector('output');
  input.addEventListener('input', () => {
    const percent = `${input.value}%`;
    input.style.setProperty('--fill', percent);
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
    local: ['本地', '♪', 'other'], netease: ['网易云', '云', 'cloud'], qq: ['QQ 音乐', 'Q', 'qq'], bilibili: ['B 站', 'B', 'bili'],
    kugou: ['酷狗音乐', 'K', 'kugou'], bodian: ['波点音乐', '波', 'bodian'],
  }[platform] || ['平台音源', '♪', 'other'];
  return `<span class="ms-source ms-source-${style}" aria-label="${label}"><i aria-hidden="true">${mark}</i><span>${label}</span></span>`;
};
const time = seconds => `${Math.floor(Math.max(0, Number(seconds) || 0) / 60)}:${String(Math.floor(Math.max(0, Number(seconds) || 0) % 60)).padStart(2, '0')}`;
const countLabel = count => count > 999 ? `${(count / 1000).toFixed(1)}k` : String(count);
const PAGE_SCROLL_AREA = [
  '.ms-room-page-combined', '.ms-room-overview', '.ms-room-queue', '.ms-room-info', '.ms-library-scroll',
  '.ms-main:not(.ms-room-page, .ms-room-info-page, .ms-library-page)',
].join(', ');
const pageScrollAreas = page => [page, ...page.querySelectorAll(PAGE_SCROLL_AREA)];
// Keep the scrolling element and unchanged controls attached when a remote
// queue update arrives between pointerdown and click. Snapshot markup while
// it is still in the template, before popovers decorate it.
const homeMarkup = new WeakMap();
const homeTracks = section => section.querySelector(':scope > .listening-tracks');
function rememberHomeSection(section) {
  const list = homeTracks(section);
  if (!list) {
    homeMarkup.set(section, section.outerHTML);
    return;
  }
  // A changed heading, layout or undo action still replaces the shelf.
  // Compare the songs separately so adding one cannot close another menu.
  const frame = section.cloneNode(false);
  for (const child of section.childNodes) frame.append(child.cloneNode(child !== list));
  homeMarkup.set(section, frame.outerHTML);
  for (const row of list.children) homeMarkup.set(row, row.outerHTML);
}
function reuseHomeSection(current, next) {
  if (homeMarkup.get(current) !== homeMarkup.get(next)) return false;
  const list = homeTracks(next);
  if (!list) return true;
  const prior = homeTracks(current);
  if (!prior || prior.childElementCount !== list.childElementCount) return false;
  Array.from(list.children).forEach((row, index) => {
    const previous = prior.children[index];
    // A different song or changed action must invalidate its old trigger.
    if (homeMarkup.get(previous) !== homeMarkup.get(row)) previous.replaceWith(row);
  });
  return true;
}
function renderFeedResults(current, next) {
  if (reuseHomeSection(current, next)) return;
  // Keep the incoming slide, even when it is transitioning from a spinner.
  current.replaceChildren(...next.childNodes);
  homeMarkup.set(current, homeMarkup.get(next));
}
function renderHomeSections(page, fragment, samePage) {
  const selector = '.ms-home-page > .listening-home';
  const next = fragment.querySelector(selector);
  const home = samePage && page.querySelector(selector);
  const sections = Array.from(next.children);
  for (const section of sections) rememberHomeSection(section);
  // The cover layout also moves Search into the header.
  if (!home || home.className !== next.className) {
    page.replaceChildren(fragment);
    return;
  }
  const unused = new Set(home.children);
  const order = sections.map(section => {
    const existing = [...unused].find(item => reuseHomeSection(item, section));
    if (!existing) return section;
    unused.delete(existing);
    return existing;
  });
  for (const item of unused) item.remove();
  order.forEach((item, i) => {
    if (home.children[i] !== item) home.insertBefore(item, home.children[i] || null);
  });
}
// Compare the exact markup before filtering and popovers decorate
// the DOM. A remote like or a song ending must not detach an unrelated
// menu halfway through a press. Replace changed controls, including any
// new permissions or labels, instead of reusing listeners for old songs.
const collectionMarkup = new WeakMap();
function renderCollectionPage(page, fragment, samePage, next) {
  const list = samePage && page.querySelector('#ms-collection-results');
  const previous = list && collectionMarkup.get(list);
  if (!previous || previous.frame !== next.frame || list.children.length !== next.rows.length) {
    const target = fragment.querySelector('#ms-collection-results');
    target.innerHTML = next.rows.join('');
    collectionMarkup.set(target, next);
    page.replaceChildren(fragment);
    return;
  }
  const template = document.createElement('template');
  next.rows.forEach((markup, index) => {
    if (markup === previous.rows[index]) return;
    template.innerHTML = markup;
    list.children[index].replaceWith(template.content);
    // The replacement must pass the active filter, even if its text changed.
    delete list.dataset.query;
  });
  collectionMarkup.set(list, next);
}
const VIRTUAL_TRACK_THRESHOLD = 100;
const TITLE_SCROLL_PIXELS_PER_SECOND = 30;
const COLLECTION_SEARCH = '.ms-collection-filter input';
// A peer can add a song while another listener is pressing Remove, Close
// or Pause. Only patch the list when everything outside the count, recent
// activity and songs is still the same, including permissions and controls.
const queueMarkup = new WeakMap();
const roomHeaders = new WeakMap();
function keepRoomHeader(page, fragment, samePage) {
  const incoming = fragment.querySelector('.ms-room-header');
  if (!incoming) return false;
  const header = samePage && page.querySelector('.ms-room-header');
  const markup = incoming.outerHTML;
  if (header && roomHeaders.get(header) === markup) return true;
  roomHeaders.set(incoming, markup);
  return false;
}
function updateRoomQueue(target, template, sameView, scrollPositions) {
  const listSelector = '.ms-room-queue > .ms-tracks, .ms-sheet-queue > .ms-sheet-list';
  const next = template.content.querySelector(listSelector);
  if (!next) {
    queueMarkup.delete(target);
    return false;
  }
  const countSelector = next.closest('.ms-room-queue') ? '#ms-room-queue-title > span' : 'header h2 > span';
  const counter = template.content.querySelector(countSelector);
  const count = counter.textContent;
  const activity = template.content.querySelector('.ms-room-activity-list');
  const entries = activity && Array.from(activity.children);
  const rows = Array.from(next.children);
  next.replaceChildren();
  counter.textContent = '';
  activity?.replaceChildren();
  const frame = template.innerHTML;
  const previous = sameView && queueMarkup.get(target);
  const markup = rows.map(row => row.outerHTML);
  queueMarkup.set(target, { frame, rows: markup });
  const list = previous?.frame === frame && target.querySelector(listSelector);
  if (!list || list.childElementCount !== previous.rows.length) {
    next.append(...rows);
    counter.textContent = count;
    if (activity) activity.append(...entries);
    return false;
  }
  target.querySelector(countSelector).textContent = count;
  if (activity) {
    // In the single-column view, new activity above the queue can move
    // the song under a held pointer by a full row. Anchor a visible queue;
    // never scroll down from the top when the user is reading the room.
    const live = target.querySelector('.ms-room-activity-list');
    const anchor = scrollPositions?.[0] > 0 && list.getBoundingClientRect().top < target.getBoundingClientRect().bottom;
    const previousHeight = anchor && live.offsetHeight;
    live.replaceChildren(...entries);
    if (anchor) scrollPositions[0] += live.offsetHeight - previousHeight;
  }
  rows.forEach((row, index) => {
    if (markup[index] === previous.rows[index]) return;
    // A retired or moved target must not be reused for the successor.
    if (list.children[index]) list.children[index].replaceWith(row);
    else list.append(row);
  });
  while (list.childElementCount > rows.length) list.lastElementChild.remove();
  return true;
}
function renderSharedQueuePanel(target, markup, sameView) {
  const template = document.createElement('template');
  template.innerHTML = markup;
  if (updateRoomQueue(target, template, sameView)) return;
  // The first request can introduce a list or remove a suggestion panel.
  // Keep Close attached even when the rest of the sheet changes shape.
  const current = sameView && target.querySelector(':scope > header');
  if (!current) {
    target.replaceChildren(template.content);
    return;
  }
  const header = template.content.querySelector('header');
  current.firstElementChild.replaceWith(header.firstElementChild);
  while (current.nextSibling) current.nextSibling.remove();
  while (header.nextSibling) target.append(header.nextSibling);
}
const REPEAT_LABELS = { off: '播完停止', all: '列表循环', one: '单曲循环' };
const NEXT_REPEAT = { off: 'all', all: 'one', one: 'off' };
const searchText = value => String(value ?? '').normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();

function visibleQueueRows(list) {
  const rows = list?.querySelectorAll('[data-ms-queued-id]');
  const rowHeight = rows?.[0]?.offsetHeight;
  if (!rowHeight) return [];
  const start = Math.max(0, Math.floor(list.scrollTop / rowHeight) - 2);
  const end = Math.ceil((list.scrollTop + list.clientHeight) / rowHeight) + 2;
  return Array.from(rows).slice(start, end);
}

const discoverySelector = '.listening-discovery [data-listening-track]';
function discoveryPositions(page) {
  return new Map([...page.querySelectorAll(discoverySelector)].map(row => [
    row.dataset.listeningTrack, row.getBoundingClientRect(),
  ]));
}

function animateDiscoveries(page, before) {
  for (const row of page.querySelectorAll(discoverySelector)) {
    const previous = before.get(row.dataset.listeningTrack);
    if (!previous) {
      row.animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'translateY(0)' }],
        { duration: 220, easing: 'ease-out' });
      continue;
    }
    const next = row.getBoundingClientRect();
    const dx = previous.left - next.left;
    const dy = previous.top - next.top;
    if (Math.abs(dx) + Math.abs(dy) > 1) row.animate([
      { transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' },
    ], { duration: 250, easing: motionEasing(250, 'cubic-bezier(.22,.72,.24,1)') });
  }
}

/** Mobile presentation only. Playback, identity and room state stay in the shared client. */
export class MobileShell {
  constructor(callbacks = {}) {
    this.callbacks = callbacks;
    this.qqBadges = new QQCollectionBadges(callbacks.readQQBadges);
    this.readiness = new RoomReadiness(callbacks.checkRoomReadiness, () => this.paintReadiness(), () => document.createElement('audio'));
    this.roomSuggestions = new RoomSuggestions(callbacks.loadRoomSuggestions, () => this.update(this.state, this.status));
    this.tab = 'home';
    this.roomTabs = document.documentElement.hasAttribute('data-tongpin-android');
    this.roomTab = 'listen';
    this.libraryMode = 'overview';
    this.state = null;
    this.status = { state: 'idle' };
    this.lastView = null;
    this.signature = '';
    this.homeLayoutSignature = '';
    this.pending = new Set();
    this.collectionFilter = '';
    this.collectionComposing = false;
    this.activeHomeFeed = null;
    this.homeFeedHistoryOwner = `${Date.now()}-${Math.random()}`;
    this.homeChartPlatform = 'qq';
    this.root = null;
    this.currentTitle = null;
    this.voteProgress = new VoteProgress(icon);
    this.onTitleResize = () => this.updateTitleScroll();
    this.titleResize = new ResizeObserver(this.onTitleResize);
    this.media = window.matchMedia('(max-width:720px), (max-width:1000px) and (max-height:500px)');
    this.queueRailMedia = window.matchMedia('(min-width: 980px)');
    this.onResize = () => {
      if (this.queueRailOpen && !this.wideQueue) {
        const offset = this.queueRail.querySelector('.ms-sheet-list')?.scrollTop;
        this.setQueueRail(false, false);
        if (this.visible) this.openQueue({ restoreOffset: offset ?? 0 });
      } else if (this.sheet?.open && !this.sheet.hasAttribute('data-player-queue') && (!this.visible || this.wideQueue)) {
        const offset = this.sheet.querySelector('.ms-sheet-list')?.scrollTop;
        this.sheet.close();
        if (this.wideQueue) this.openQueue({ restoreOffset: offset ?? 0 });
      }
    };
    this.media.addEventListener('change', this.onResize);
    this.queueRailMedia.addEventListener('change', this.onResize);
  }

  mount(parent) {
    this.root = document.createElement('div');
    this.root.className = 'mobile-shell';
    this.root.innerHTML = `<nav class="ms-tabs" aria-label="主要页面">
      <div class="ms-rail-brand" aria-hidden="true"><span class="brand-mark"></span><strong>同频</strong></div>
      <button type="button" data-ms-action="tab" data-ms-tab="home" class="ms-tab-active" aria-current="page">${icon('home')}<span>首页</span></button>
      <button type="button" data-ms-action="tab" data-ms-tab="room">${icon('room')}<span>一起听</span></button>
      <button type="button" data-ms-action="tab" data-ms-tab="library">${icon('music')}<span>我的音乐</span></button>
      <button type="button" data-ms-action="tab" data-ms-tab="me">${icon('user')}<span>我的</span></button>
    </nav>
    <div class="ms-page"></div>
      <aside id="ms-queue-rail" class="ms-queue-rail" aria-label="待播列表" aria-hidden="true" inert></aside>
      <div class="ms-dock">
        <div class="ms-mini">
          <div class="ms-mini-progress" aria-hidden="true"><i></i></div>
          <button class="ms-mini-song" data-ms-action="player" aria-label="暂无播放歌曲" disabled>
            <span class="ms-mini-art"></span>
            <span class="ms-mini-meta">
              <span class="track-vip-title"><strong>暂无播放</strong><span class="current-track-vip ms-mini-vip" hidden></span></span>
              <small class="ms-mini-subtitle" hidden></small>
            </span>
          </button>
          <div class="ms-mini-controls">
            <div class="ms-mini-badges" hidden><span class="ms-mini-source"></span><button type="button" class="ms-mini-quality audio-quality-badge" data-ms-action="quality" aria-haspopup="dialog" hidden><span class="ms-mini-quality-label"></span></button></div>
            <button class="ms-mini-play ms-icon-button" data-ms-action="play" aria-label="播放">${icon('play')}</button>
            <button class="ms-mini-next ms-icon-button ms-wide-transport" data-ms-action="vote" aria-label="下一首" disabled>${icon('next')}</button>
            <button class="ms-mini-mute ms-icon-button ms-wide-transport" data-ms-action="mute" aria-label="静音" aria-pressed="false">${icon('volume')}</button>
            ${this.callbacks.onDesktopWidget ? `<button type="button" class="ms-icon-button ms-wide-transport desktop-widget-open" data-ms-action="desktop-widget" aria-label="打开桌面小组件" title="桌面小组件"><svg class="ms-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><rect x="11" y="11" width="7" height="6" rx="1" fill="currentColor"/></svg></button>` : ''}
            <button class="ms-icon-button ms-mini-queue" data-ms-action="queue" aria-label="打开待播列表" aria-expanded="false" aria-controls="ms-queue-sheet">${icon('list')}</button>
          </div>
        </div>
      </div>`;
    parent.append(this.root);
    if (canUseAppearanceOptions()) {
      const controls = this.root.querySelector('.ms-mini-controls');
      const transport = document.createElement('div');
      transport.className = 'tg-mini-transport';
      transport.setAttribute('role', 'group');
      transport.setAttribute('aria-label', '播放控制');
      const volume = document.createElement('div');
      volume.className = 'tg-mini-volume ms-wide-transport';
      volume.append(controls.querySelector('.ms-mini-mute'));
      volume.insertAdjacentHTML('beforeend', `
        <div class="tg-mini-volume-flyout">
          <div class="tg-mini-volume-panel">
            <input id="ms-mini-volume" type="range" min="0" max="100" value="65" aria-label="本机音量">
            <span class="tg-mini-volume-value" aria-hidden="true">65%</span>
          </div>
        </div>`);
      transport.append(...controls.querySelectorAll('.ms-mini-play, .ms-mini-next'), volume);
      const utilities = document.createElement('div');
      utilities.className = 'tg-mini-utilities';
      utilities.append(...controls.querySelectorAll('.ms-mini-badges, .desktop-widget-open, .ms-mini-queue'));
      controls.append(transport, utilities);
    }
    this.queueRail = this.root.querySelector('.ms-queue-rail');
    this.queueRail.addEventListener('dragstart', event => this.startQueueDrag(event));
    this.queueRail.addEventListener('dragover', event => this.overQueueDrag(event));
    this.queueRail.addEventListener('drop', event => this.dropQueueDrag(event));
    this.queueRail.addEventListener('dragend', () => this.clearQueueDrag());
    this.queueRail.addEventListener('keydown', event => this.onQueueKey(event));
    document.fonts?.addEventListener('loadingdone', this.onTitleResize);
    guardTransportPress(this.root, () => this.locals()?.playback || this.state);
    this.onClick = event => this.handleClick(event);
    this.root.addEventListener('click', this.onClick);
    this.root.addEventListener('change', event => {
      if (event.target.matches('[data-lm-sort]')) void this.locals()?.handle('sort',event.target.value);
    });
    this.root.addEventListener('mousedown', event => {
      if (event.button !== 0) return;
      const trigger = event.target.closest('.tg-menu-fallback > :is(button.tg-menu-trigger, summary)');
      if (!trigger) return;
      if (document.activeElement !== trigger) return;
      // Preserve keyboard focus on the trigger. Cancelling touch pointerdown
      // would also suppress WebKit's synthesized click.
      event.preventDefault();
      trigger.focus({ preventScroll: true });
    }, true);
    this.root.addEventListener('toggle', event => {
      const target = event.target;
      if (!target.matches('.tg-menu-items[popover]')) return;
      const open = event.newState === 'open';
      if (open) placeTrackMenu(target);
      target.toggleAttribute('data-menu-open', open);
      target.previousElementSibling?.setAttribute('aria-expanded', String(open));
      if (open) (target.querySelector('button:enabled') || target).focus({ preventScroll: true });
    }, true);
    this.root.addEventListener('keydown', event => {
      const menu = event.target.closest('.tg-menu-items[data-menu-open]');
      if (!menu || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      const items = Array.from(menu.querySelectorAll('button:enabled'));
      if (!items.length) return;
      event.preventDefault();
      const current = items.indexOf(document.activeElement);
      const next = { Home: 0, End: items.length - 1, ArrowDown: (current + 1) % items.length,
        ArrowUp: current < 0 ? items.length - 1 : (current + items.length - 1) % items.length }[event.key];
      items[next].focus();
    });
    this.root.addEventListener('scroll', event => {
      const menu = this.root.querySelector('.tg-menu-items[data-menu-open]');
      if (menu && !menu.contains(event.target)) placeTrackMenu(menu);
    }, true);
    this.onHomeFeedPopState = event => {
      this.homeFeedBackPending = false;
      if (this.homeFeedChangingTab) {
        this.homeFeedOrigin = this.activeHomeFeed = null;
        return;
      }
      const route = event.state?.tongpinHomeFeed;
      if (route?.owner === this.homeFeedHistoryOwner && this.tab === 'home' && this.canOpenHomeFeed(route.id)) {
        this.openHomeFeed(route.id, false);
      } else if (this.activeHomeFeed) this.restoreHomeFromFeed();
    };
    this.onHomeFeedEscape = event => {
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog[open]')) return;
      if (event.composedPath().some(node => node instanceof HTMLElement && node.hasAttribute('data-track-menu-owner'))) return;
      if (this.dismissTrackMenu()) {
        event.preventDefault();
        return;
      }
      if (!this.activeHomeFeed) return;
      event.preventDefault();
      this.backFromHomeFeed();
    };
    window.addEventListener('popstate', this.onHomeFeedPopState);
    document.addEventListener('keydown', this.onHomeFeedEscape);
    this.root.addEventListener('submit', event => { void this.submitRoomGate(event); });
    this.onLobbyVisibility = () => { if (!document.hidden) void this.refreshLobby(); };
    document.addEventListener('visibilitychange', this.onLobbyVisibility);
    this.root.addEventListener('input', event => {
      if (event.target.matches(COLLECTION_SEARCH) && !this.collectionComposing && !event.isComposing) {
        this.updateCollectionFilter(event.target.value);
      }
      if (event.target.id === 'ms-mini-volume') {
        event.target.style.setProperty('--fill', event.target.value + '%');
        this.callbacks.onVolume?.(event.target.valueAsNumber / 100);
      }
    });
    this.root.addEventListener('compositionstart', event => {
      if (event.target.matches(COLLECTION_SEARCH)) this.collectionComposing = true;
    });
    this.root.addEventListener('compositionend', event => {
      if (!event.target.matches(COLLECTION_SEARCH)) return;
      this.collectionComposing = false;
      this.updateCollectionFilter(event.target.value);
      this.update(this.state, this.status);
    });
    this.root.addEventListener('change', event => {
      if (event.target.id === 'ms-animation-rate') setAnimationRate(event.target.value);
      if (event.target.id === 'ms-show-volume-slider') this.callbacks.onShowVolumeSlider?.(event.target.checked);
      if (event.target.id === 'ms-show-dock-gradient') this.callbacks.onShowDockGradient?.(event.target.checked);
      if (event.target.hasAttribute('data-interface-experiment')) {
        setExperiment(event.target.dataset.interfaceExperiment, event.target.checked);
      }
    });
    this.onAppearanceChange = () => {
      for (const input of this.root.querySelectorAll('[data-interface-experiment]')) {
        const checked = experimentEnabled(input.dataset.interfaceExperiment);
        if (input.checked === checked) continue;
        input.checked = checked;
        input.dispatchEvent(new Event('tongpin:control-sync', { bubbles: true }));
      }
      if (this.state) this.update(this.state, this.status);
    };
    document.addEventListener(appearanceChange, this.onAppearanceChange);
    this.sheet = document.createElement('dialog');
    this.sheet.id = 'ms-queue-sheet';
    this.sheet.className = 'ms-sheet';
    this.sheet.setAttribute('aria-labelledby', 'ms-queue-title');
    this.sheet.addEventListener('click', this.onClick);
    this.onQueuePress = event => this.guardQueuePress(event);
    this.root.addEventListener('pointerdown', this.onQueuePress, true);
    this.sheet.addEventListener('pointerdown', this.onQueuePress, true);
    this.sheet.addEventListener('close', () => {
      this.releaseQueuePress?.();
      this.sheet.removeAttribute('data-player-queue');
      this.updateQueueToggle();
    });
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
      if (this.tab === 'me' && this.visible && !document.querySelector('dialog[open]')) {
        this.root.querySelector(`[data-ms-action="${this.profileDialog.dataset.profilePage}"]`)?.focus({ preventScroll: true });
      }
    });
    this.root.append(this.profileDialog);
    this.stopRotation = watchTabletRotation(this.root);
  }

  destroy() {
    this.stopRotation?.();
    cancelAnimationFrame(this.miniProgressFrame);
    this.localMusic?.destroy();
    this.readiness.clear();
    this.qqBadges.destroy();
    document.removeEventListener('visibilitychange', this.onLobbyVisibility);
    this.clearLobby();
    this.roomDialog?.close();
    this.roomSuggestions.clear();
    this.media.removeEventListener('change', this.onResize);
    this.queueRailMedia.removeEventListener('change', this.onResize);
    document.fonts?.removeEventListener('loadingdone', this.onTitleResize);
    this.titleResize.disconnect();
    this.libraryAnimation?.cancel();
    this.homePageAnimation?.cancel();
    this.cancelHomeChartTransition();
    this.clearHomeFeedHistory();
    window.removeEventListener('popstate', this.onHomeFeedPopState);
    document.removeEventListener('keydown', this.onHomeFeedEscape);
    document.removeEventListener(appearanceChange, this.onAppearanceChange);
    this.voteProgress.destroy();
    this.currentTitle = null;
    if (this.profileDialog?.open) this.profileDialog.close();
    this.root?.removeEventListener('click', this.onClick);
    this.root?.removeEventListener('pointerdown', this.onQueuePress, true);
    this.sheet?.removeEventListener('pointerdown', this.onQueuePress, true);
    this.root?.remove();
    this.releaseQueuePress?.();
    if (this.sheet?.open) this.sheet.close();
    this.sheet?.remove();
  }

  getTrack(id) { return this.callbacks.getTrack?.(id); }
  catalogById() { return new Map((this.callbacks.getCatalog?.() || []).map(track => [track.id, track])); }
  getMembers() { return this.state?.members || this.callbacks.getMembers?.() || []; }
  get inRoom() { return this.state?.playbackScope === 'room'; }
  get visible() { return this.media.matches || document.body.classList.contains('responsive-listening-ui'); }
  get wideQueue() { return this.visible && !this.media.matches && this.queueRailMedia.matches; }
  avatar(member, extra = '') {
    const color = /^#[a-f0-9]{6}$/i.test(member?.color || '') ? member.color : '#a3ae97';
    const name = member?.name || member?.id || '♪';
    const profile = member?.avatar || (member?.id === this.state?.user?.username ? this.state?.user?.avatar : null);
    if (profile?.image) return `<span class="ms-avatar ${extra} ms-avatar-image" style="--ms-avatar-image:url('${profile.image}')" aria-label="${escape(name)}"></span>`;
    return `<span class="ms-avatar ${extra}" style="--ms-avatar-color:${profile?.color || color}" aria-label="${escape(name)}">${escape(profile?.text || member?.initials || [...name][0])}</span>`;
  }
  trackImage(track, className = '') {
    const cover = track?.cover || this.callbacks.getTrackArtwork?.(track?.id) || neteaseArtworkPath(track?.id);
    return `<img class="${className}" data-artwork-track="${escape(track?.id)}" src="${imageURL(cover)}" alt="" referrerpolicy="no-referrer" loading="lazy">`;
  }
  playlistArtwork(playlist) {
    if (playlist.platform === 'local') {
      const art = this.locals()?.art(playlist.tracks.find(row => row.cover));
      return `<span class="lm-art" aria-hidden="true">${art ? `<img src="${escape(art)}" alt="">` : icon('music')}</span>`;
    }
    const cover = playlist.cover || playlist.tracks[0]?.cover;
    if (!cover && playlist.platform === 'custom') return `<span class="ms-custom-art" aria-hidden="true">${icon('music')}</span>`;
    if (playlist.platform !== 'bilibili') return this.trackImage({ cover });

    const thumbnail = imageURL(cover, '');
    const image = thumbnail ? `<img src="${thumbnail}" alt="" referrerpolicy="no-referrer" loading="lazy">` : '';
    return `<span class="ms-bilibili-art" aria-hidden="true">${image}${icon('bilibili')}</span>`;
  }
  header(title, { backLabel = '', subtitle = '', importButton = false, showSearch = true, settings = false, extraActions = '', searchScope = 'global', playlistId = '', bilibili = false, collectionFilter = false } = {}) {
    const leading = backLabel
      ? `<button type="button" class="ms-icon-button" data-ms-action="back" aria-label="${escape(backLabel)}">${icon('back')}</button>`
      : '';
    const action = importButton ? 'import' : bilibili ? 'bilibili-search' : collectionFilter ? 'focus-collection-search' : 'search';
    const label = importButton ? '导入歌单' : bilibili ? '搜索 B 站视频'
      : collectionFilter || playlistId ? '搜索当前歌单' : searchScope === 'local' ? '搜索我的音乐' : '全平台搜索歌曲';
    const primary = importButton || showSearch ? `<button class="ms-icon-button" data-ms-action="${action}" data-ms-search-scope="${searchScope}" data-ms-playlist-id="${escape(playlistId)}"${action === 'focus-collection-search' ? '' : ' aria-haspopup="dialog"'} aria-label="${label}">${icon(importButton ? 'plus' : 'search')}</button>` : '';
    return `<header class="ms-header ${backLabel ? 'ms-detail-header' : 'ms-tab-header'}">${leading}<div><h1>${escape(title)}</h1>${subtitle ? `<p>${escape(subtitle)}</p>` : ''}</div><div class="ms-header-actions">${extraActions}${primary}${settings ? `<button class="ms-icon-button" data-ms-action="settings" aria-label="房间设置">${icon('settings')}</button>` : ''}</div></header>`;
  }

  update(state, status = {}) {
    if (!this.root || !state?.user) return;
    const viewChanged = state.view !== this.lastView;
    if (this.libraryMode === 'local' && !canUseLocalMusic(state)) this.libraryMode = 'overview';
    if (viewChanged && this.lastView !== null) {
      if (state.view?.startsWith('playlist:')) { this.tab = 'library'; this.libraryMode = 'playlist'; }
      else if (state.view === 'favorites' || state.view === 'history') { this.tab = 'library'; this.libraryMode = state.view; }
      else if (this.libraryMode === 'playlist') this.libraryMode = 'overview';
    }
    this.lastView = state.view;
    if (this.tab !== 'library' || this.homeCollection?.view !== state.view || this.libraryMode === 'overview') {
      this.homeCollection = null;
    }
    this.state = state;
    const deferCheck = status.weakNetwork ? '弱网模式已暂停检测'
      : status.state === 'loading' || state.transition ? '播放稳定后检测' : '';
    this.readiness.update(state, status.effectiveQuality, deferCheck);
    this.queuedIds = new Set(roomRequestIds(state));
    this.likedIds = new Set(state.liked);
    this.status = status;
    this.root.classList.toggle('ms-dock-gradient', state.showDockGradient !== false);
    const roomVisible = this.tab === 'room' && this.inRoom;
    const gateVisible = this.tab === 'room' && !this.inRoom;
    if (gateVisible && state.connected) {
      if (!this.lobby) {
        this.lobby = {};
        void this.refreshLobby();
      }
    } else this.clearLobby();
    if (this.roomDialog?.open) {
      if (!gateVisible) this.roomDialog.close();
      else this.roomDialog.querySelector('[type=submit]').disabled = !state.connected;
    }
    this.roomSuggestions.update(state, (roomVisible && (!this.roomTabs || this.roomTab === 'listen')) || this.sheet.open || this.queueRailOpen);
    this.recommendations = this.tab === 'home' ? this.callbacks.getRecommendations?.(state) || [] : [];
    this.continuation = this.tab === 'home' ? this.callbacks.getContinuation?.(state) : null;
    this.discoveries = this.tab === 'home' ? this.callbacks.getDiscoveries?.(state) || {} : {};
    this.homeMusic = this.tab === 'home' ? this.callbacks.getHomeMusic?.() : null;
    if (this.activeHomeFeed && (this.tab !== 'home' || !this.canOpenHomeFeed(this.activeHomeFeed))) {
      this.homePageAnimation?.cancel();
      this.clearHomeFeedHistory();
      this.activeHomeFeed = null;
      this.homeFeedOrigin = null;
    }
    this.copyInviteAvailable = roomVisible && Boolean(this.callbacks.canCopyInvite?.(state));
    if (this.newRoomId !== state.joinedRoom?.id) this.newRoomId = null;
    const homeLayout = experimentEnabled('home-layout');
    this.auroraFeature = homeLayout && this.tab === 'home' && document.documentElement.dataset.theme === 'resonance';
    this.recent = homeLayout && this.tab === 'home' ? this.callbacks.getRecentListening?.(state) : null;
    const layoutSignature = JSON.stringify({
      localRevision: this.tab === 'library' ? this.locals()?.revision : undefined,
      tab: this.tab, scope: state.playbackScope, scopeVersion: state.scopeVersion, roomTab: this.roomTab, mode: this.libraryMode, view: state.view, user: state.user.username,
      ...(gateVisible ? { connected: state.connected, rooms: this.lobby?.rooms, error: this.lobby?.error } : this.tab === 'home' ? {
        homeLayout, auroraFeature: this.auroraFeature, recent: this.recent, recommendations: this.recommendations, discoveries: this.discoveries,
        continuation: [this.continuation?.track?.id, this.continuation?.track?.vip, state.playing ? null : Math.floor(this.continuation?.elapsed || 0)],
        currentId: state.currentId, queue: state.queue, roomPlayback: state.roomPlayback, connected: state.connected,
      } : {
        room: state.roomName, current: state.current, queue: state.queue, roomPlayback: state.roomPlayback, queueVip: state.queueVip, liked: state.liked, connected: state.connected,
        history: state.history, members: state.members,
        recentPlayed: roomVisible ? state.recentPlayed : undefined,
        suggestions: roomVisible ? this.roomSuggestions.result : undefined,
        localRoomPaused: state.localRoomPaused, recoveringSync: state.recoveringSync,
        hasRoomRecaps: Number.isSafeInteger(state.recapRevision),
        hasRoomPlaylists: Array.isArray(state.roomPlaylists),
        canCopyInvite: this.copyInviteAvailable, newRoomId: this.newRoomId,
        activities: roomVisible && (!this.roomTabs || this.roomTab === 'info') ? state.activities : undefined,
        playlistOpening: state.playlistOpening, playlistOpenFailed: state.playlistOpenFailed,
        playlists: state.playlists.map(p => [p.id, p.name, p.updatedAt, p.cover, p.tracks.length, p.refreshOnOpen]),
      }),
    });
    const signature = this.tab === 'home' ? JSON.stringify([
      layoutSignature, this.homeMusic?.version, this.activeHomeFeed, this.homeChartPlatform,
    ]) : layoutSignature;
    const page = this.root.querySelector('.ms-page');
    const pageKey = JSON.stringify([this.tab, this.libraryMode, state.view, state.playbackScope, state.scopeVersion, roomVisible ? this.roomTab : '', state.joinedRoom?.id, this.activeHomeFeed]);
    const samePage = page.dataset.view === pageKey;
    const onlyHomeFeedChanged = samePage && this.tab === 'home' && !this.activeHomeFeed && this.homeLayoutSignature === layoutSignature;
    if (signature !== this.signature && (!this.collectionComposing || !samePage)) {
      if (!samePage) {
        this.cancelHomeChartTransition();
        this.collectionFilter = '';
        this.collectionComposing = false;
      }
      const scrollPositions = samePage ? pageScrollAreas(page).map(area => area.scrollTop) : [];
      const shelfScrollPositions = samePage && homeLayout
        ? Array.from(page.querySelectorAll('.tg-album-shelf'), shelf => shelf.scrollLeft)
        : [];
      const sharing = page.querySelector('.room-source-sharing');
      const importStatus = samePage ? page.querySelector('.playlist-import-status') : null;
      const inviteBanner = samePage ? page.querySelector('.ms-invite-banner') : null;
      const focused = document.activeElement?.closest('.mobile-shell .ms-page [data-ms-action]');
      const activeMenu = samePage ? document.activeElement?.closest('[data-tp-track-menu], [data-track-menu-owner]')
        || document.querySelector('[data-track-menu-owner][data-open]') : null;
      const menuKey = activeMenu?.dataset.tpTrackMenu || activeMenu?.dataset.trackMenuOwner;
      const menuRow = menuKey && page.querySelector(trackMenuSelector(menuKey))?.closest('.listening-track, .ms-track');
      const nearbyMenu = menuRow && (menuRow.nextElementSibling || menuRow.previousElementSibling)?.querySelector('[data-tp-track-menu]');
      const menuShelf = menuRow?.closest('[data-home-shelf]')?.dataset.homeShelf;
      const roomHistorySummaryFocused = samePage && document.activeElement === page.querySelector('.ms-room-history > summary');
      const searchInput = samePage && document.activeElement?.matches(COLLECTION_SEARCH) ? document.activeElement : null;
      const sortFocused = samePage && document.activeElement?.matches('#lm-sort, #lm-sort-trigger');
      const focusAction = focused?.dataset.msAction;
      const focusId = focused?.dataset.msId;
      const focusTab = focused?.dataset.msTab;
      const focusView = focused?.dataset.msView;
      const focusedHomeFeed = focused?.closest('.ms-home-feed-page');
      const previousDiscoveries = samePage && this.tab === 'home' && !this.activeHomeFeed && !onlyHomeFeedChanged && !matchMedia('(prefers-reduced-motion: reduce)').matches
        ? discoveryPositions(page) : null;
      const titleScrollTime = this.currentTitle?.firstElementChild.getAnimations?.()[0]?.currentTime;
      const focusTarget = !samePage && this.animateCollectionNavigation(page);
      const voteButton = samePage ? page.querySelector('.ms-vote') : null;
      const content = document.createElement('template');
      const rendered = this.renderTab();
      content.innerHTML = typeof rendered === 'string' ? rendered : rendered.frame;
      const roomHistory = content.content.querySelector('.ms-room-history');
      if (samePage && roomHistory) roomHistory.open = page.querySelector('.ms-room-history')?.open === true;
      const chartViewport = samePage && page.querySelector('.listening-chart-viewport');
      const nextChartViewport = content.content.querySelector('.listening-chart-viewport');
      const nextResults = this.activeHomeFeed && content.content.querySelector('.listening-platform-results');
      if (nextResults) rememberHomeSection(nextResults);
      const chart = nextChartViewport && this.homeMusic?.feeds?.[`${this.homeChartPlatform}-chart`];
      const retainHeader = roomVisible && keepRoomHeader(page, content.content, samePage);
      const queueUpdated = roomVisible && updateRoomQueue(page, content, samePage, scrollPositions);
      if (voteButton && !queueUpdated) content.content.querySelector('.ms-vote')?.replaceWith(voteButton);
      if (importStatus) content.content.querySelector('.playlist-import-status')?.replaceWith(importStatus);
      if (inviteBanner && !queueUpdated && !retainHeader) content.content.querySelector('.ms-invite-banner')?.replaceWith(inviteBanner);
      if (chartViewport && nextChartViewport) {
        // A slow chart can resolve between pointerdown and click on a tab or
        // on Back. Keep the controls attached for the entire interaction.
        const platform = nextChartViewport.dataset.chartPlatform;
        if (platform !== chartViewport.dataset.chartPlatform) {
          for (const tab of page.querySelectorAll('[data-ms-action="home-music-chart-tab"]')) {
            tab.setAttribute('aria-pressed', String(tab.dataset.msId === platform));
          }
          chartViewport.replaceWith(nextChartViewport);
        } else if (chart !== this.renderedChart || layoutSignature !== this.homeLayoutSignature) {
          // Preserve the active slide and ignore a late response from a
          // different platform that has no effect on the selected results.
          renderFeedResults(chartViewport.querySelector('.listening-platform-results'), nextResults);
        }
      } else if (samePage && nextResults) {
        renderFeedResults(page.querySelector('.listening-platform-results'), nextResults);
      } else if (this.tab === 'home' && !this.activeHomeFeed) {
        renderHomeSections(page, content.content, samePage);
      } else if (typeof rendered !== 'string') {
        renderCollectionPage(page, content.content, samePage, rendered);
      } else if (!queueUpdated) {
        if (retainHeader) page.querySelector('main').replaceWith(content.content.querySelector('main'));
        else page.replaceChildren(content.content);
      }
      page.dataset.view = pageKey;
      const sort = page.querySelector('[data-lm-sort]');
      if (sort) {
        const trigger = syncAudioChoice(sort);
        if (sortFocused && document.activeElement !== trigger) trigger.focus({ preventScroll: true });
      }
      this.applyCollectionFilter(page);
      this.qqBadges?.observe(state.connected && page.querySelector('#ms-collection-results'));
      this.observeCurrentTitle(page, titleScrollTime);
      const nextSharing = page.querySelector('.room-source-sharing');
      if (nextSharing && sharing) {
        if (nextSharing !== sharing) nextSharing.replaceWith(sharing);
      } else if (nextSharing) this.callbacks.onSourceSharingRender?.(nextSharing);
      pageScrollAreas(page).forEach((area, index) => {
        const scrollTop = scrollPositions[index] ?? 0;
        if (area.scrollTop !== scrollTop) area.scrollTop = scrollTop;
      });
      if (shelfScrollPositions.length) {
        page.querySelectorAll('.tg-album-shelf').forEach((shelf, index) => { shelf.scrollLeft = shelfScrollPositions[index] ?? 0; });
      }
      if (previousDiscoveries) animateDiscoveries(page, previousDiscoveries);
      for (const button of this.root.querySelectorAll('.ms-tabs button')) {
        const active = button.dataset.msTab === this.tab;
        button.classList.toggle('ms-tab-active', active);
        if (active) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
      }
      this.signature = signature;
      this.renderedChart = chart;
      this.homeLayoutSignature = this.tab === 'home' ? layoutSignature : '';
      if (focusTarget) {
        (page.querySelector(focusTarget) || page.querySelector('.ms-library-shortcuts button'))?.focus({ preventScroll: true });
      } else if (searchInput) {
        const replacement = page.querySelector(COLLECTION_SEARCH);
        replacement?.focus({ preventScroll: true });
        replacement?.setSelectionRange(searchInput.selectionStart, searchInput.selectionEnd, searchInput.selectionDirection);
      } else if (menuRow && !menuRow.isConnected) {
        const shelf = menuShelf && page.querySelector(`[data-home-shelf="${menuShelf}"]`);
        const replacement = trackMenuTrigger(page.querySelector(trackMenuSelector(menuKey)))
          || shelf?.querySelector('[data-ms-action="undo-discovery"]') || shelf?.querySelector('h2')
          || (nearbyMenu && trackMenuTrigger(page.querySelector(trackMenuSelector(nearbyMenu.dataset.tpTrackMenu))))
          || page.querySelector('.ms-detail-header [data-ms-action="back"]');
        replacement?.focus({ preventScroll: true });
      } else if (focusAction || roomHistorySummaryFocused) {
        const replacement = [...page.querySelectorAll('[data-ms-action]')].find(b => b.dataset.msAction === focusAction && b.dataset.msId === focusId && b.dataset.msTab === focusTab && b.dataset.msView === focusView && !b.disabled);
        const shelf = focused?.closest('[data-home-shelf]')?.dataset.homeShelf;
        const feedbackSection = shelf && page.querySelector(`[data-home-shelf="${shelf}"]`);
        const nextDiscovery = ['suppress-discovery', 'undo-discovery'].includes(focusAction)
          ? (feedbackSection?.querySelector('[data-ms-action="undo-discovery"]') || feedbackSection?.querySelector('h2'))
          : null;
        const back = focusedHomeFeed ? page.querySelector('.ms-detail-header [data-ms-action="back"]') : null;
        const roomAction = samePage && (roomHistorySummaryFocused || focusAction === 'add-room-history')
          ? page.querySelector('.ms-room-history > summary')
          : samePage && focusAction === 'add-room-suggestion'
            ? page.querySelector('.ms-room-suggestions [data-ms-action="add-room-suggestion"]:not(:disabled)')
              || page.querySelector('.ms-room-actions [data-ms-action="search"]')
            : null;
        const restored = replacement || nextDiscovery || back;
        if (restored) restored.focus({ preventScroll: true });
        else roomAction?.focus({ preventScroll: roomHistorySummaryFocused });
      }
    }
    // Opening a refreshed playlist renders a spinner first. Locate the saved ID
    // only after its rows exist and normal scroll restoration has finished.
    if (this.homeCollection?.trackId && !state.playlistOpening) {
      const row = page.querySelector(`#ms-collection-results [data-ms-track-id="${CSS.escape(this.homeCollection.trackId)}"]`);
      this.homeCollection.trackId = null;
      if (row) {
        row.setAttribute('data-ms-located', '');
        row.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
        row.querySelector('.ms-track-main')?.focus({ preventScroll: true });
      }
    }
    this.voteProgress.update(this.root.querySelector('.ms-page .ms-vote'), state);
    const importStatus = this.root.querySelector('.ms-page')?.querySelector('.playlist-import-status');
    if (importStatus) this.callbacks.onPlaylistImportRender?.(importStatus);
    if (this.tab === 'library') this.callbacks.onRepairRender?.();
    const listeningHours = this.root.querySelector('#ms-listening-hours');
    if (listeningHours) {
      const hours = ((state.listenedSeconds || 0) / 3600).toFixed(2);
      if (listeningHours.textContent !== hours) listeningHours.textContent = hours;
    }
    this.updateMini();
    if (this.sheet.open) this.renderQueue(this.sheet);
    if (this.queueRailOpen) this.renderQueue(this.queueRail);
    this.paintReadiness();
    this.updateQueueToggle();
  }

  paintReadiness() {
    this.readiness.paint(this.root);
    if (this.sheet.open) this.readiness.paint(this.sheet);
  }

  canOpenHomeFeed(id) {
    return id === 'chart' || (homeMusicSections.some(feed => feed.id === id && feed.kind !== 'chart')
      && homePersonalVisible(this.homeMusic?.feeds[id]));
  }

  ownsHomeFeedHistory() { return history.state?.tongpinHomeFeed?.owner === this.homeFeedHistoryOwner; }

  clearHomeFeedHistory() {
    if (!this.ownsHomeFeedHistory()) return;
    const state = { ...history.state };
    delete state.tongpinHomeFeed;
    history.replaceState(state, '');
  }

  openHomeFeed(id, record = true) {
    if (this.tab !== 'home' || !this.canOpenHomeFeed(id) || this.activeHomeFeed === id) return;
    if (!this.activeHomeFeed) {
      const home = this.root.querySelector('.ms-home-page');
      this.homeFeedOrigin = { id, scrollTop: home?.scrollTop ?? 0 };
    }
    if (record) {
      history.pushState({ ...history.state, tongpinHomeFeed: { owner: this.homeFeedHistoryOwner, id } }, '');
    }
    this.activeHomeFeed = id;
    this.update(this.state, this.status);
    this.root.querySelector('.ms-detail-header [data-ms-action="back"]')?.focus({ preventScroll: true });
    this.animateHomePage(true);
    this.callbacks.onHomeMusicLoad?.(id === 'chart' ? `${this.homeChartPlatform}-chart` : id);
  }

  backFromHomeFeed() {
    if (this.homeFeedBackPending) return;
    if (this.ownsHomeFeedHistory()) {
      this.homeFeedBackPending = true;
      history.back();
    } else this.restoreHomeFromFeed();
  }

  restoreHomeFromFeed() {
    const origin = this.homeFeedOrigin;
    this.homeFeedOrigin = this.activeHomeFeed = null;
    this.update(this.state, this.status);
    const home = this.root.querySelector('.ms-home-page');
    if (!home) return;
    home.scrollTop = origin?.scrollTop ?? 0;
    const card = origin && home.querySelector(`[data-ms-action="home-music-section"][data-ms-id="${CSS.escape(origin.id)}"]`);
    (card || home.querySelector('.listening-platform-card'))?.focus({ preventScroll: true });
    this.animateHomePage(false);
  }

  animateHomePage(entering) {
    this.homePageAnimation?.cancel();
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    this.homePageAnimation = this.root.querySelector('.ms-page').animate([
      { transform: `translateX(${entering ? 14 : -14}px)`, opacity: .92 },
      { transform: 'translateX(0)', opacity: 1 },
    ], { duration: 180, easing: motionEasing(180, 'cubic-bezier(.22,.7,.2,1)') });
  }

  cancelHomeChartTransition() {
    const transition = this.homeChartTransition;
    if (!transition) return;
    this.homeChartTransition = null;
    transition.animations.forEach(animation => animation.cancel());
    transition.outgoing.remove();
    transition.viewport.style.removeProperty('min-height');
  }

  selectHomeChart(platform) {
    const charts = homeMusicSections.filter(section => section.kind === 'chart');
    const from = charts.findIndex(section => section.platform === this.homeChartPlatform);
    const to = charts.findIndex(section => section.platform === platform);
    if (this.activeHomeFeed !== 'chart' || to < 0 || from === to) return;
    this.cancelHomeChartTransition();
    const outgoing = this.root.querySelector('.listening-chart-viewport > .listening-platform-results');
    const outgoingHeight = outgoing?.getBoundingClientRect().height ?? 0;
    this.homeChartPlatform = platform;
    this.update(this.state, this.status);
    this.scrollTop();

    const viewport = this.root.querySelector('.listening-chart-viewport');
    if (outgoing && viewport && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const incoming = viewport.querySelector('.listening-platform-results');
      outgoing.classList.add('listening-chart-outgoing');
      outgoing.inert = true;
      outgoing.setAttribute('aria-hidden', 'true');
      viewport.style.minHeight = `${Math.min(outgoingHeight, viewport.parentElement.clientHeight)}px`;
      viewport.append(outgoing);
      const direction = to > from ? 1 : -1;
      const options = { duration: 320, easing: motionEasing(320, 'cubic-bezier(.22,.7,.2,1)') };
      const transition = { viewport, outgoing, animations: [
        outgoing.animate([{ transform: 'translateX(0)' }, { transform: `translateX(${-direction * 100}%)` }], options),
        incoming.animate([{ transform: `translateX(${direction * 100}%)` }, { transform: 'translateX(0)' }], options),
      ] };
      this.homeChartTransition = transition;
      void Promise.allSettled(transition.animations.map(animation => animation.finished)).then(() => {
        outgoing.remove();
        viewport.style.removeProperty('min-height');
        if (this.homeChartTransition === transition) this.homeChartTransition = null;
      });
    }
    this.callbacks.onHomeMusicLoad?.(`${platform}-chart`);
  }

  animateCollectionNavigation(page) {
    this.libraryAnimation?.cancel();
    if (this.tab !== 'library' || !this.visible) return;
    const wasCollection = Boolean(page.querySelector('.ms-collection-page'));
    const entering = this.libraryMode !== 'overview' && page.firstElementChild && !wasCollection;
    const leaving = this.libraryMode === 'overview' && wasCollection;
    if (!entering && !leaving) return;
    const focusTarget = entering ? '.ms-detail-header [data-ms-action="back"]' : this.collectionTrigger || '.ms-library-shortcuts button';
    if (leaving) this.collectionTrigger = null;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return focusTarget;

    // Keep the outgoing page visible without rebuilding its track list.
    const outgoing = page.querySelector(PAGE_SCROLL_AREA);
    const scrollTop = page.scrollTop;
    const outgoingScrollTop = outgoing?.scrollTop ?? 0;
    const snapshot = document.createElement('div');
    snapshot.className = 'ms-page ms-page-snapshot';
    snapshot.inert = true;
    snapshot.append(...page.children);
    snapshot.querySelectorAll('[id]').forEach(node => node.removeAttribute('id'));
    this.root.append(snapshot);
    snapshot.scrollTop = scrollTop;
    if (outgoing) outgoing.scrollTop = outgoingScrollTop;
    const from = { transform: 'translateX(100%)' };
    const to = { transform: 'translateX(0)' };
    const animated = entering ? page : snapshot;
    const previousZ = animated.style.zIndex;
    animated.style.zIndex = '2';
    const style = getComputedStyle(animated);
    const animation = animated.animate(entering ? [from, to] : [to, from], {
      duration: parseFloat(style.getPropertyValue('--dialog-slide-duration')),
      easing: style.getPropertyValue('--dialog-slide-easing').trim(),
    });
    this.libraryAnimation = animation;
    const cleanup = () => {
      animated.style.zIndex = previousZ;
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
    if (this.tab === 'home') return this.activeHomeFeed ? this.renderHomeFeedPage() : this.renderHome();
    if (this.tab === 'library') return this.renderLibrary();
    if (this.tab === 'me') return this.renderMe();
    if (!this.inRoom) return this.renderRoomGate();
    return this.roomTabs && this.roomTab === 'info' ? this.renderRoomInfo() : this.renderRoom();
  }

  renderHome() {
    const { connected } = this.state;
    const queue = roomRequestIds(this.state);
    const currentId = isRandomRoom(this.state) && !queue.includes(this.state.currentId) ? null : this.state.currentId;
    const coverLayout = experimentEnabled('home-layout');
    return `${this.header('首页', { showSearch: false, extraActions: coverLayout ? listeningSearch('data-ms', icon) : '' })}
      <main class="ms-main ms-home-page">${renderListeningHome({
        tracks: this.recommendations, image: track => this.trackImage(track), icon, badge,
        continuation: this.inRoom ? null : this.continuation, recent: this.recent, discoveries: this.discoveries,
        feeds: this.homeMusic?.feeds,
        currentId, queue, connected, scope: 'mobile', inRoom: this.inRoom, saveTrack: !this.inRoom && Boolean(this.callbacks.onSaveTrack),
        coverLayout, headerSearch: coverLayout, auroraFeature: this.auroraFeature,
      })}</main>`;
  }

  renderHomeFeedPage() {
    const { connected } = this.state;
    const queue = roomRequestIds(this.state);
    const currentId = isRandomRoom(this.state) && !queue.includes(this.state.currentId) ? null : this.state.currentId;
    return `${this.header(homeMusicTitle(this.activeHomeFeed), { backLabel: '返回首页', showSearch: false })}
      <main class="ms-main ms-home-feed-page">${renderHomeMusicPage({
        activeFeed: this.activeHomeFeed, chartPlatform: this.homeChartPlatform, feeds: this.homeMusic?.feeds,
        image: track => this.trackImage(track), icon, badge, currentId, queue, connected,
        inRoom: this.inRoom, saveTrack: !this.inRoom && Boolean(this.callbacks.onSaveTrack),
      })}</main>`;
  }

  renderRoomGate() {
    const { connected } = this.state;
    const refresh = `<button type="button" class="ms-icon-button" data-ms-action="lobby-refresh"
      aria-label="刷新房间列表" title="刷新房间列表" ${connected ? '' : 'disabled'}>${icon('refresh')}</button>`;
    return `${this.header('一起听大厅', { showSearch: false, extraActions: refresh })}
      <main class="ms-main ms-room-gate">${renderRoomLobby({ connected, icon, rooms: this.lobby?.rooms, error: this.lobby?.error })}</main>`;
  }

  clearLobby() {
    if (!this.lobby) return;
    this.lobby.request?.abort();
    clearTimeout(this.lobby.timer);
    this.lobby = null;
  }

  async refreshLobby() {
    const lobby = this.lobby;
    if (!lobby || lobby.request || document.hidden) return;
    clearTimeout(lobby.timer);
    lobby.request = new AbortController();
    const refresh = this.root.querySelector('[data-ms-action="lobby-refresh"]');
    refresh?.setAttribute('aria-busy', 'true');
    try {
      const rooms = await this.callbacks.loadRoomLobby(lobby.request.signal);
      if (this.lobby !== lobby) return;
      lobby.rooms = rooms;
      lobby.error = '';
    } catch (error) {
      if (this.lobby !== lobby) return;
      if (error.status === 401) this.callbacks.onError?.(error);
      lobby.error = error.code === 'INVALID_RESPONSE' ? error.message : '暂时无法更新房间列表，请稍后刷新。';
    } finally {
      refresh?.removeAttribute('aria-busy');
      lobby.request = null;
      if (this.lobby === lobby) {
        lobby.timer = setTimeout(() => this.refreshLobby(), 20_000);
        this.update(this.state, this.status);
      }
    }
  }

  renderRoomHeader(title, subtitle) {
    const invite = this.newRoomId && this.copyInviteAvailable && (!this.roomTabs || this.roomTab === 'listen')
      ? `<div class="ms-invite-banner"><span role="status">房间已创建</span>${this.roomTabs ? this.inviteButton() : `
        <div class="ms-invite-actions">${this.inviteButton()}
          <button type="button" class="ms-icon-button" data-ms-action="dismiss-room-invite" aria-label="关闭房间已创建提示">${icon('close')}</button>
        </div>`}</div>` : '';
    const extraActions = this.roomTabs ? '' : `${this.copyInviteAvailable ? this.inviteButton(true) : ''}${this.leaveRoomButton(true)}`;
    const tabs = this.roomTabs ? `<nav class="ms-room-tabs" aria-label="一起听页面">
      <button type="button" data-ms-action="room-tab" data-ms-tab="listen"${this.roomTab === 'listen' ? ' aria-current="page"' : ''}>一起听</button>
      <button type="button" data-ms-action="room-tab" data-ms-tab="info"${this.roomTab === 'info' ? ' aria-current="page"' : ''}>房间</button>
    </nav>` : '';
    const paused = this.state.localRoomPaused;
    const local = this.state.joinedRoom && this.callbacks.onLocalRoomPause ? `<div class="ms-room-local">
      ${Array.isArray(this.state.roomPlaylists) ? '<button type="button" class="ms-room-command" data-ms-action="room-playlists">房间歌单</button>' : ''}
      ${Number.isSafeInteger(this.state.recapRevision) && this.callbacks.onRoomRecaps ? '<button type="button" class="ms-room-command" data-ms-action="room-recaps" aria-haspopup="dialog">共听回顾</button>' : ''}
      <button type="button" class="ms-room-command" data-ms-action="local-room-pause"
        ${paused && this.state.connected === false ? 'disabled' : ''}>${icon(paused ? 'play' : 'pause')}${paused ? '跟回房间' : '仅暂停本机'}</button></div>` : '';
    return `<div class="ms-room-header">${this.header(title, { subtitle, settings: true, extraActions })}${tabs}${invite}${local}</div>`;
  }

  async dismissRoomInvite() {
    const roomId = this.newRoomId;
    const banner = this.root.querySelector('.ms-invite-banner');
    if (!roomId || banner?.inert) return;
    if (banner?.contains(document.activeElement)) {
      this.root.querySelector('.ms-room-header .ms-header [data-ms-action="copy-invite"]')?.focus({ preventScroll: true });
    }
    if (banner?.animate && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const { height } = banner.getBoundingClientRect();
      const { marginBottom, paddingTop, paddingBottom, opacity } = getComputedStyle(banner);
      banner.inert = true;
      banner.classList.add('ms-invite-closing');
      const animation = banner.animate([
        { height: `${height}px`, marginBottom, paddingTop, paddingBottom, opacity },
        { height: '0px', marginBottom: '0px', paddingTop: '0px', paddingBottom: '0px', opacity: 0 },
      ], { duration: 280, easing: motionEasing(280, 'cubic-bezier(.22,.72,.24,1)'), fill: 'forwards' });
      await animation.finished.catch(() => {});
    }
    if (this.newRoomId !== roomId) return;
    this.newRoomId = null;
    this.update(this.state, this.status);
  }

  inviteButton(iconOnly = false) {
    return this.roomCommand('copy-invite', 'copy', '复制邀请', iconOnly);
  }

  leaveRoomButton(iconOnly = false) {
    return this.roomCommand('room-leave', 'logout', '离开房间', iconOnly);
  }

  roomCommand(action, glyph, label, iconOnly) {
    return `<button type="button" class="${iconOnly ? 'ms-icon-button' : 'ms-room-command'}" data-ms-action="${action}"${iconOnly ? ` aria-label="${label}" title="${label}"` : ''}>${icon(glyph)}${iconOnly ? '' : label}</button>`;
  }

  renderRoomInfo() {
    return `${this.renderRoomHeader('房间', this.state.roomName)}
      <main class="ms-main ms-room-info-page">
        ${this.renderRoomHero()}
        <div class="ms-room-info">
          ${this.callbacks.sourceSharingPanel?.() || ''}
          ${this.renderRoomMembers()}
          <div class="ms-room-controls">${this.copyInviteAvailable ? this.inviteButton() : ''}${this.leaveRoomButton()}</div>
          ${this.renderRoomActivity()}
          ${this.renderRoomHistory()}
        </div>
      </main>`;
  }

  renderRoomMembers(members = this.getMembers()) {
    const connected = this.state.connected !== false;
    return `<section aria-labelledby="ms-members-title">
      <div class="ms-room-info-heading"><h2 id="ms-members-title">${icon('users')}一起听的人</h2><span class="ms-room-presence">${connected ? `${members.length} 人在线` : this.state.recoveringSync ? '正在恢复同步…' : '正在重连…'}</span></div>
      <ul class="ms-room-info-list">${members.length ? members.map(member => {
        const self = member.id === this.state.user.username;
        const networkBadge = connected && member.weakNetwork === true
          ? '<span class="ms-room-weak-network" title="房间连接较慢，缓冲后自动跟上">弱网</span>' : '';
        return `<li class="ms-room-member"><button type="button" class="mp-member" data-ms-action="user-page" data-ms-id="${escape(member.id || member.username)}"
          aria-label="查看${escape(member.name || member.id)}的主页" aria-haspopup="dialog">${this.avatar(member)}</button><div><strong>${escape(member.name || member.id)}${self ? '<span class="ms-room-self">你</span>' : ''}${networkBadge}</strong>${connected ? memberVipBadges(member) : ''}<p>${self ? '已经在同一个房间' : '音乐让我们待在一起'}</p></div></li>`;
      }).join('') : '<li class="ms-room-info-empty">暂时没有在线成员</li>'}</ul>
    </section>`;
  }

  renderRoomActivity() {
    return `<section class="ms-room-activity" aria-labelledby="ms-activities-title">
      <div class="ms-room-info-heading"><h2 id="ms-activities-title">最近动态</h2>${icon('clock')}</div>
      <ol class="ms-room-info-list ms-room-activity-list">${this.renderRoomActivities()}</ol>
    </section>`;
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

  renderRoomHistory() {
    if (!this.state.joinedRoom || !this.callbacks.onAddRoomHistory) return '';
    const random = isRandomRoom(this.state);
    const destination = random ? '点歌池' : '队列';
    const queued = new Set([this.state.currentId, ...roomRequestIds(this.state)]);
    const played = (this.state.recentPlayed || []).slice(0, 15);
    return `<details class="ms-room-history">
      <summary>房间播放记录</summary>
      ${played.length ? `<ol>${played.map(track => `<li>
        <div><strong class="track-vip-title"><bdi>${escape(track.title)}</bdi>${trackVipBadge(track)}</strong>${track.artist ? `<span>${escape(track.artist)}</span>` : ''}</div>
        <button type="button" class="ms-text-button" data-ms-action="add-room-history" data-ms-id="${escape(track.id)}"
          aria-label="把${escape(track.title)}加入${destination}"
          ${queued.has(track.id) || this.state.connected === false ? 'disabled' : ''}>${queued.has(track.id) ? `已在${destination}` : `加入${destination}`}</button>
      </li>`).join('')}</ol>` : '<p>还没有近期播过的歌曲。</p>'}</details>`;
  }

  renderRoomHero(members = this.getMembers()) {
    const state = this.state;
    const track = state.current || this.getTrack(state.currentId);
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
    return `<section class="ms-room-hero" aria-label="当前收听房间"><div class="ms-room-topline">${attribution}${track && state.joinedRoom && state.reactions ? roomReactionEntry : ''}<span class="ms-room-online">${members.length} 人在线</span></div>
      ${track ? `<button type="button" class="ms-current" data-ms-action="player" aria-label="打开完整播放器：${escape(track.title)}">${current}</button>` : `<div class="ms-current">${current}</div>`}
      <div class="ms-room-actions"><button class="ms-primary" data-ms-action="search" aria-haspopup="dialog">${icon('plus')}点一首歌</button><button type="button" class="ms-vote vote-progress" data-ms-action="vote">${voteProgressMarkup()}</button></div>
      <button type="button" class="feedback-link ms-playback-feedback" data-ms-action="feedback-location" hidden>播放失败 · 前往「我的」使用 Bug 反馈</button></section>`;
  }

  renderRoom() {
    const state = this.state;
    const members = this.getMembers();
    const hasPlaylists = state.playlists.length > 0;
    const random = isRandomRoom(state);
    const requestIds = roomRequestIds(state);
    const hero = this.renderRoomHero(members);
    return `${this.renderRoomHeader('一起听', this.roomTabs ? '同一首歌，同一个此刻' : state.roomName)}
      <main class="ms-main ms-room-page${this.roomTabs ? '' : ' ms-room-page-combined'}">
      ${this.roomTabs ? hero : `<div class="ms-room-column">
        <div class="ms-room-pinned">${hero}</div>
        <div class="ms-room-overview">
          ${this.callbacks.sourceSharingPanel?.() || ''}
          ${this.renderRoomMembers(members)}
          ${this.renderRoomActivity()}
          ${this.renderRoomHistory()}
        </div>
      </div>`}
      <div class="ms-section-title"><h2 id="ms-room-queue-title">${random ? '点歌池' : '接下来播放'} <span>${requestIds.length}</span></h2><button class="ms-text-button" data-ms-action="search" aria-haspopup="dialog">点歌 ${icon('plus')}</button></div>
      <section class="ms-room-queue" aria-labelledby="ms-room-queue-title">
        ${requestIds.length && this.state.joinedRoom?.id ? readinessControl(icon('room')) : ''}
        ${random ? this.renderRoomPoolNote() : ''}
        ${requestIds.length ? `<div class="ms-tracks">${requestIds.map((id, index) => this.trackRow(id, index, { queued: true })).join('')}</div>` : this.empty(
          random ? '点歌池还是空的' : '下一首，想听什么？',
          hasPlaylists ? '去你的歌单，挑一首分享给大家。' : '',
          hasPlaylists ? 'library-tab' : '',
          '从我的音乐点歌',
        )}
        ${this.renderRoomSuggestions()}
      </section>
      </main>`;
  }

  renderRoomSuggestions() {
    const result = this.roomSuggestions?.result;
    if (!this.inRoom || !result) return '';
    return `<section class="ms-room-suggestions" aria-label="点歌建议">
      <h3>点歌建议</h3><ul>${result.tracks.map(track => `<li>
        <div><strong class="track-vip-title"><bdi>${escape(track.title)}</bdi>${trackVipBadge(track)}</strong><span>${escape(track.artist)}</span><small>${escape(track.reason)}</small></div>
        <button type="button" class="ms-text-button" data-ms-action="add-room-suggestion" data-ms-id="${escape(track.id)}" data-suggestion-id="${escape(result.suggestionId)}" aria-label="点播${escape(track.title)}">点这首</button>
      </li>`).join('')}</ul></section>`;
  }

  renderRoomPoolNote() {
    const next = this.getTrack(this.state.queue[0]);
    return `<div class="ms-room-pool-note"><p>按点歌先后展示。下一首随机抽取，播完或投票切歌后自动移除。</p>
      ${next ? `<p class="ms-room-pool-next">${icon('shuffle')}随机下一首：<strong>${escape(next.title)}</strong></p>` : ''}</div>`;
  }

  empty(title, description, action = '', label = '') {
    return this.emptyState(title, description, action &&
      `<button type="button" class="ms-empty-button" data-ms-action="${action}">${escape(label)}${icon('arrow')}</button>`);
  }

  emptyState(title, description, button = '') {
    return `<div class="ms-empty"><span class="ms-empty-glyph">${icon('music')}</span><h3>${escape(title)}</h3>${description ? `<p>${escape(description)}</p>` : ''}${button}</div>`;
  }

  locals() {
    return this.localMusic && this.state && canUseLocalMusic(this.state) ? this.localMusic : null;
  }

  localRow(track, index, playlistId) {
    const local = this.locals();
    const id = escape(track.id);
    const title = escape(track.title);
    const src = local.art(track);
    const image = src ? `<img src="${escape(src)}" alt="" loading="lazy">` : icon('music');
    const playing = local.current === track.id;
    const search = searchText([track.title,track.artist,track.album,track.genre,track.year].join(' '));
    const data = `data-ms-id="${id}" data-ms-playlist-id="${escape(playlistId)}"`;
    const queued = local.pendingIds.includes(track.id);
    const actions = menuItem => {
      const option = (action,label,symbol) =>
        `<button type="button" class="ms-icon-button" data-ms-action="local-${action}" ${data} ${menuItem}>${icon(symbol)}<span>${label}</span></button>`;
      return option('edit','编辑歌曲信息','list') + option('save','存到歌单','save')
        + (queued ? option('dequeue','移出待播','minus') : option('add','加入待播','plus'))
        + (track.linked ? option('grant','重新授权','key') : '')
        + (playlistId ? option('unlink','从歌单移除','trash') : option('remove','从本地音乐移除','trash'));
    };
    const duration = time(track.duration);
    return `<div class="ms-track lm-track${playing ? ' ms-track-current' : ''}" data-ms-track-id="${id}" data-ms-search-text="${escape(search)}">
      <span class="ms-track-index">${String(index+1).padStart(2,'0')}</span>
      <button type="button" class="ms-track-main" data-ms-action="local-play" ${data} aria-label="独听播放：${title}">
        <span class="ms-track-image">${image}</span>
        <span class="ms-track-copy"><strong><span>${title}</span><span class="lm-format">${playlistId ? '本地' : escape(track.format)}</span></strong>
        <small>${escape([track.artist,track.album].filter(Boolean).join(' · '))}</small></span>
      </button>
      <span class="lm-duration">${duration}</span>
      ${renderTrackMenu({key:'device-'+id,title,menuId:'device-menu-'+index,actions})}
    </div>`;
  }

  localToolbar(local, hasTracks) {
    const options = [['added','最近导入'],['title','歌名'],['artist','歌手'],['album','专辑'],['duration','时长']];
    return `<div class="lm-actions">
      ${local.queueView ? '' : `
        <label class="sr-only" for="lm-sort">本地音乐排序</label>
        <select id="lm-sort" data-lm-sort>${options.map(([value,text]) =>
          `<option value="${value}" ${local.sort === value ? 'selected' : ''}>${text}</option>`).join('')}</select>`}
      <button type="button" class="lm-secondary" data-ms-action="local-queue">${local.queueView ? icon('back') + '返回曲库' : icon('list') + '待播 ' + local.pendingIds.length}</button>
      ${local.queueView && hasTracks ? '<button type="button" class="lm-secondary" data-ms-action="local-clear">清空待播</button>' : ''}
      ${hasTracks || local.queueView ? localImportButton() : ''}
    </div>`;
  }

  async localAction(command, button) {
    const local = this.locals();
    if (!local) return;
    const playlistId = button.dataset.msPlaylistId || '';
    const ids = command === 'play' ? [...this.root.querySelectorAll('.ms-page #ms-collection-results .lm-track:not(.ms-filtered-out)')]
      .map(row => row.dataset.msTrackId) : [];
    if (command === 'queue') this.collectionFilter = '';
    if (command === 'play' && !ids.length) return;
    await local.handle(command, button.dataset.msId || ids[0], playlistId, ids);
  }

  renderLibrary() {
    const state = this.state;
    const local = this.locals();
    const playlists = libraryPlaylists(state);
    if (this.libraryMode === 'local') {
      if (local) return this.renderCollection({platform:'local', name:'本地音乐', tracks:local.collection()});
      this.libraryMode = 'overview';
    }
    if (this.libraryMode !== 'overview') {
      const playlist = this.libraryMode === 'playlist'
        ? playlists.find(p => `playlist:${p.id}` === state.view) : null;
      if (this.libraryMode === 'playlist' && !playlist) this.libraryMode = 'overview';
      else return this.renderCollection(playlist);
    }
    const [bilibili, ...savedPlaylists] = playlists;
    const device = local && { platform:'local', name:'本地音乐', tracks:local.collection() };
    return `${this.header('我的音乐', { subtitle: '把喜欢的，都留在这里', importButton: true })}
      <main class="ms-main ms-library-page">
        <div class="ms-section-title">
          <h2 id="ms-library-title">我的歌单 <span>${playlists.length + Number(Boolean(device))}</span></h2>
          <div class="ms-playlist-actions">
            <button class="ms-text-button" type="button" data-ms-action="create-playlist" ${state.connected === false ? 'disabled' : ''}>${icon('plus')}新建歌单</button>
            <button class="ms-text-button" type="button" data-ms-action="import">${icon('import')}导入歌单</button>
          </div>
        </div>
        <section class="ms-library-scroll" aria-labelledby="ms-library-title">
          <div class="playlist-import-status" hidden></div>
          <button class="repair-entry" type="button" data-repair-entry data-ms-action="repair-playlist" aria-haspopup="dialog" hidden>
            <span><strong>歌单可用性查询</strong><span data-repair-name></span></span>
            <span data-repair-status></span>${icon('arrow')}
            <progress aria-label="歌单可用性查询进度"></progress>
          </button>
          <button type="button" class="smart-playlists-entry" data-ms-action="smart-playlists" aria-haspopup="dialog">
            ${icon('music')}<strong>智能歌单</strong><span>按规则选歌</span>${icon('arrow')}
          </button>
          <div class="ms-playlist-grid">
            <div class="ms-library-featured${device ? ' lm-pair' : ''}">
              ${this.playlistCard(bilibili)}
              ${device ? this.playlistCard(device) : ''}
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
          ${savedPlaylists.length ? '' : this.empty('每个人，都有自己的音乐私藏', '粘贴网易云、QQ 音乐或酷狗音乐的公开歌单链接。', 'import', '导入歌单')}
          <p class="ms-library-footnote">歌单与收藏，跟着你的名字保存。</p>
        </section>
      </main>`;
  }

  playlistCard(playlist) {
    const device = playlist.platform === 'local';
    const deviceCount = playlist.platform === 'custom' ? this.locals()?.collection(playlist.id).length : 0;
    const count = playlist.tracks.length + (deviceCount || 0);
    const target = device ? 'data-ms-action="collection" data-ms-view="local"' : `data-ms-action="playlist" data-ms-id="${escape(playlist.id)}"`;
    return `<button type="button" class="ms-playlist" ${target}>
      <span class="ms-playlist-art">${this.playlistArtwork(playlist)}<span class="ms-playlist-count">${icon('music')}${countLabel(count)}</span></span>
      <strong>${escape(playlist.name)}</strong>
      <small>${device ? '<span class="ms-private-label">仅本机独听</span>' : playlist.platform === 'custom' ? '<span class="ms-private-label">自建歌单</span>' : badge(playlist.platform)}</small>
    </button>`;
  }

  renderCollection(playlist) {
    const device = playlist?.platform === 'local';
    const music = this.locals();
    const localRows = device ? playlist.tracks : playlist?.platform === 'custom' && music ? music.collection(playlist.id) : [];
    const onlineCount = device ? 0 : playlist?.tracks.length || 0;
    const favorites = this.libraryMode === 'favorites';
    const history = this.libraryMode === 'history';
    const ids = playlist ? playlist.tracks.map(t => t.id) : favorites ? this.state.liked : this.state.history;
    if (!device) ids.push(...localRows.map(row => row.id));
    const title = playlist?.name || (favorites ? '我喜欢的音乐' : '最近播放');
    const bilibili = playlist?.platform === 'bilibili';
    const custom = playlist?.platform === 'custom';
    const opening = Boolean(!device && playlist && this.state.playlistOpening);
    const collectionId = playlist?.id || this.libraryMode;
    const restricted = playlist?.tracks.filter(track => track.catalogOnly === true && !roomKugouRequest(track, this.state)).length || 0;
    const localOnly = localRows.length && onlineCount === restricted;
    const playAll = !this.inRoom && ids.length > restricted && !opening
      ? `<button type="button" class="ms-primary ms-collection-play-all${device ? ' lm-play-all' : ''}" data-ms-action="${localOnly ? 'local-play' : 'play-collection'}"
          data-ms-playlist-id="${device ? '' : escape(collectionId)}" ${!localOnly && this.state.connected === false ? 'disabled' : ''}>${icon('play')}${restricted ? '播放可用歌曲' : '播放全部'}</button>` : '';
    const refresh = canRefreshPlaylist(playlist)
      ? `<button type="button" class="playlist-refresh-toggle" data-ms-action="playlist-refresh-option" data-ms-id="${escape(playlist.id)}"
          aria-pressed="${playlist.refreshOnOpen === true}" ${this.state.connected === false ? 'disabled' : ''}>打开时更新</button>`
      : '';
    const add = custom ? `<button class="ms-text-button" data-ms-action="search" data-ms-search-scope="global" data-ms-playlist-id="${escape(playlist.id)}" data-ms-add-to-playlist ${this.state.connected === false ? 'disabled' : ''}>${icon('plus')}添加歌曲</button>` : '';
    const localAdd = custom && music ? `<button class="ms-text-button" data-ms-action="local-choose" data-ms-playlist-id="${escape(playlist.id)}">${icon('music')}添加本地歌曲</button>` : '';
    const repair = playlist && !opening && onlineCount && this.callbacks.onRepairPlaylist
      ? `<button class="ms-text-button" type="button" data-ms-action="repair-playlist" data-ms-id="${escape(playlist.id)}"
          aria-haspopup="dialog" ${this.state.connected === false ? 'disabled' : ''}>歌单可用性查询</button>` : '';
    const organizer = custom && onlineCount && this.callbacks.onOrganizePlaylist
      ? `<button class="ms-text-button" type="button" data-ms-action="organize-playlist" data-ms-id="${escape(playlist.id)}"
          aria-haspopup="dialog" ${this.state.connected === false ? 'disabled' : ''}>${icon('list')}整理</button>` : '';
    const copy = canRefreshPlaylist(playlist) && !opening && this.callbacks.onCopyImportedPlaylist
      ? `<button class="ms-text-button" type="button" data-ms-action="copy-imported-playlist" data-ms-id="${escape(playlist.id)}"
          aria-haspopup="dialog" ${this.state.connected === false ? 'disabled' : ''}>${icon('copy')}复制为自建</button>` : '';
    const toolbar = device ? this.localToolbar(music, ids.length > 0) : bilibili ? `<button class="ms-text-button" data-ms-action="bilibili-link">${icon('plus')}添加链接</button>`
      : playlist ? `<div class="ms-playlist-actions">${add}${localAdd}${repair}${organizer}${copy}${refresh}<button class="ms-text-button" data-ms-action="delete-playlist" data-ms-id="${escape(playlist.id)}" aria-label="移除这张歌单">${icon('trash')}</button></div>` : '';
    const empty = device ? (music.queueView
      ? this.empty('本地待播为空', '在歌曲菜单中选择「加入待播」。')
      : this.emptyState('这里还没有本地音乐', '把音频文件或文件夹拖到这里，或点下方按钮选择。', localImportButton()))
      : bilibili ? this.empty('这里还没有收藏的 B 站视频', '搜索视频或粘贴分享链接来收藏。', 'bilibili-search', '搜索 B 站视频')
      : playlist ? this.empty('这张歌单还没有歌曲。', '')
      : this.empty(favorites ? '把每一次心动收藏起来' : '听过的歌，会留在这里', favorites ? '在播放器点亮爱心，就能在这里找到。' : '让一首歌陪你慢慢听完。', 'library-back', '去看看我的歌单');
    const note = device ? '' : !opening && playlist && [
      this.state.playlistOpenFailed ? PLAYLIST_REFRESH_FALLBACK
        : playlist.partial ? `已保存 ${playlist.tracks.length} / ${playlist.total} 首，部分曲目未能读取。` : '',
      restricted ? `${restricted} 首仅保留曲目信息，可点「找同版」查看其他来源。` : '',
    ].join('');
    const filter = !opening && ids.length ? `<div class="ms-collection-filter">
      <label>${icon('search')}<input type="search" maxlength="80"
        aria-label="在列表内搜索" aria-controls="ms-collection-results" placeholder="在列表内搜歌名、歌手或专辑"
        autocomplete="off" enterkeyhint="search"></label>
      <button class="ms-icon-button" type="button" data-ms-action="clear-collection-search" aria-label="清除搜索" hidden>${icon('close')}</button>
      <span class="sr-only" aria-live="polite" data-ms-collection-count></span>
    </div>` : '';
    const catalog = filter ? this.catalogById() : null;
    const backLabel = this.homeCollection ? '返回首页' : '返回我的音乐';
    const frame = `${this.header(playlist && !device ? '歌单' : title, { backLabel, showSearch: !opening && (Boolean(filter) || bilibili), bilibili, collectionFilter: true })}<main class="ms-main ms-collection-page"${device ? ' data-lm-library' : ''}><section class="ms-collection-intro"><div class="ms-collection-art${favorites ? ' ms-favorite-art' : history ? ' ms-history-art' : ''}">${playlist ? this.playlistArtwork(playlist) : icon(favorites ? 'heart' : 'clock')}</div><div><h2>${escape(title)}</h2>${device ? '<span class="ms-private-label">仅本机独听</span>' : playlist && !custom ? badge(playlist.platform) + (refresh ? ' <span class="ms-private-label">只读</span>' : '') : `<span class="ms-private-label">${custom ? '自建歌单' : '只属于你的音乐'}</span>`}${opening ? '' : `<p>${ids.length} ${bilibili ? '条视频' : '首歌曲'}${custom && localRows.length ? ' · 含 ' + localRows.length + ' 首本地' : ''}</p>`}${playAll}</div></section>
      <div class="ms-collection-toolbar"><span>${icon('list')}${bilibili ? '视频列表' : '歌曲列表'} ${opening ? '' : `<b>${ids.length}</b>`}</span>${toolbar}</div>
      ${note ? `<p class="ms-import-note" role="status">${note}</p>` : ''}
      ${filter}
      ${opening ? '<div class="playlist-opening" role="status"><span class="playlist-spinner" aria-hidden="true"></span>正在更新歌单…</div>'
        : ids.length ? `<div class="ms-tracks" id="ms-collection-results"${ids.length > VIRTUAL_TRACK_THRESHOLD ? ' data-virtual-tracks' : ''}></div><p class="ms-collection-no-results" hidden>没有匹配的歌曲</p>` : empty}
      </main>`;
    if (!filter) return frame;
    const rows = ids.map((id, index) => index >= onlineCount && localRows.length
      ? this.localRow(localRows[index-onlineCount], index, custom ? playlist.id : '')
      : this.trackRow(id, index, {
      track: playlist?.tracks[index]?.catalogOnly != null ? playlist.tracks[index] : catalog.get(id) || playlist?.tracks[index],
      preview: bilibili, playlistId: collectionId, customPlaylistId: custom ? playlist.id : '',
    })).filter(Boolean);
    return { frame, rows };
  }

  updateCollectionFilter(value) {
    this.collectionFilter = value;
    this.applyCollectionFilter(this.root);
  }

  applyCollectionFilter(page) {
    const list = page.querySelector('#ms-collection-results');
    if (!list) return;
    const raw = this.collectionFilter;
    // Keep typed text out of the static frame comparison. A first update
    // after filtering should preserve the open result just like later ones.
    const input = page.querySelector(COLLECTION_SEARCH);
    if (input.value !== raw) input.value = raw;
    page.querySelector('[data-ms-action="clear-collection-search"]').hidden = !raw;
    const query = searchText(raw);
    if (query === (list.dataset.query || '')) return;
    const terms = query ? query.split(' ') : [];
    let count = 0;
    // Toggling [hidden] on thousands of rows triggers expensive :has() invalidation in WebKit.
    for (const row of list.children) {
      const matches = terms.every(term => row.dataset.msSearchText.includes(term));
      row.classList.toggle('ms-filtered-out', !matches);
      if (matches) count++;
    }
    list.dataset.query = query;
    page.querySelector('.ms-collection-no-results').hidden = count > 0;
    page.querySelector('[data-ms-collection-count]').textContent = query ? `匹配 ${count} 项` : '';
  }

  trackRow(id, index, { track = this.getTrack(id), queued = false, preview = false, playlistId = '', customPlaylistId = '', reorder = false } = {}) {
    if (!track) return '';
    const title = escape(track.title);
    const collectionMenu = !queued && Boolean(playlistId);
    const catalog = collectionMenu && catalogSource(track.platform);
    const restricted = catalog && track.catalogOnly === true && !roomKugouRequest(track, this.state);
    const lookup = restricted && soloKugouLookup(track, this.state);
    const original = restricted && catalog.link(track.sourceId);
    const current = id === this.state.currentId;
    const alreadyQueued = this.queuedIds.has(id);
    const random = isRandomRoom(this.state);
    const added = alreadyQueued || (current && !random);
    const rowAction = !this.inRoom && playlistId ? 'play-collection' : current ? 'player'
      : this.inRoom ? alreadyQueued ? 'queue' : 'add' : 'solo-play';
    const addAction = queued ? 'remove' : this.inRoom ? 'add' : 'solo-add';
    const rowLabel = { player: '打开播放器', queue: '查看待播列表', add: '点歌', 'solo-play': '播放', 'play-collection': '从这首开始播放' }[rowAction];
    const addLabel = queued ? random ? '从点歌池移除' : '移除待播歌曲' : this.inRoom
      ? added ? random ? '已在点歌池' : '已加入房间' : random ? '加入点歌池' : '将歌曲加入房间'
      : current || alreadyQueued ? '已在播放列表' : '加入个人待播列表';
    const offline = this.state.connected === false;
    const liked = this.likedIds.has(id);
    const requester = track.requestedBy === this.state.user.username ? '你' : track.requestedBy;
    const isNext = this.state.queue[0] === id && Boolean(this.state.currentId);
    const actions = (menuItem = '') => {
      const caption = label => collectionMenu && !restricted ? `<span>${label}</span>` : '';
      const likeLabel = liked ? '取消收藏' : '收藏';
      const nextLabel = isNext ? '已是下一首' : '下一首播放';
      const audition = (preview || (customPlaylistId && track.platform === 'bilibili'))
        ? `<button type="button" class="ms-icon-button ms-track-preview" data-ms-action="bilibili-preview" data-ms-id="${escape(id)}" ${menuItem}
            aria-label="试听：${title}" title="试听" ${offline ? 'disabled' : ''}>${icon('play')}${caption('试听')}</button>` : '';
      const like = !queued && !customPlaylistId
        ? `<button type="button" class="ms-track-like ms-icon-button${liked ? ' ms-liked' : ''}" data-ms-action="like" data-ms-id="${escape(id)}" ${menuItem}
            aria-label="${likeLabel}：${title}" title="${likeLabel}" aria-pressed="${liked}" ${offline ? 'disabled' : ''}>${icon('heart')}${caption(likeLabel)}</button>` : '';
      const removeFromPlaylist = customPlaylistId
        ? `<button type="button" class="ms-icon-button ms-track-action" data-ms-action="playlist-remove-track" data-ms-id="${escape(id)}" data-ms-playlist-id="${escape(customPlaylistId)}" ${menuItem}
            aria-label="从歌单移除：${title}" title="从歌单移除" ${offline ? 'disabled' : ''}>${icon('trash')}${caption('从歌单移除')}</button>` : '';
      if (restricted) {
        const link = lookup
          ? original ? `<a class="ms-text-button ms-original-link" href="${escape(original)}" target="_blank" rel="noopener noreferrer" aria-label="在酷狗音乐打开${title}的原曲页">原曲页 ↗</a>` : ''
          : `<button type="button" class="ms-text-button" data-ms-action="catalog-versions" data-ms-id="${escape(id)}"
            aria-label="查找${title}的同版本" aria-haspopup="dialog" ${offline ? 'disabled' : ''}>找同版</button>`;
        return `${link}${removeFromPlaylist}${liked && playlistId === 'favorites' ? like : ''}`;
      }
      const playNext = !this.inRoom && !current ? `<button type="button" class="ms-icon-button ms-track-next" data-ms-action="play-next"
        data-ms-id="${escape(id)}" ${menuItem} aria-label="${nextLabel}：${title}" title="${nextLabel}"
        ${offline || isNext ? 'disabled' : ''}>${icon('play-next')}${caption(nextLabel)}</button>` : '';
      const save = !queued && !this.inRoom && this.callbacks.onSaveTrack ? `<button type="button" class="ms-icon-button ms-track-save" data-ms-action="save-track"
        data-ms-id="${escape(id)}" ${menuItem} aria-label="存到歌单：${title}" title="存到歌单" aria-haspopup="dialog"
        ${offline ? 'disabled' : ''}>${icon('save')}${caption('存到歌单')}</button>` : '';
      const browse = collectionMenu && this.callbacks.onMusicPage && canBrowseCatalog(track,this.state)
        ? ['artist', 'album'].map(view => {
          const label = view === 'artist' ? '查看歌手' : '查看专辑';
          return `<button type="button" class="ms-icon-button ms-track-action" data-ms-action="music-page" data-ms-view="${view}"
            data-ms-id="${escape(id)}" ${menuItem} aria-label="${label}：${title}" aria-haspopup="dialog" ${offline ? 'disabled' : ''}>
            ${icon(view === 'artist' ? 'user' : 'music')}${caption(label)}</button>`;
        }).join('') : '';
      return `${audition}${like}${removeFromPlaylist}${playNext}${save}${browse}
        <button type="button" class="ms-track-action ms-icon-button" data-ms-action="${addAction}" data-ms-id="${escape(id)}" ${menuItem}
          ${offline || (!queued && added) ? 'disabled' : ''} aria-label="${addLabel}：${title}"${collectionMenu ? ` title="${addLabel}"` : ''}>${icon(queued ? 'close' : added ? 'check' : 'plus')}${caption(addLabel)}</button>`;
    };
    const grip = reorder ? `<button type="button" draggable="true" class="ms-queue-grip" data-ms-action="queue-reorder" data-ms-id="${escape(id)}"
      aria-label="调整顺序：${escape(track.title)}" aria-describedby="ms-queue-reorder-hint" ${offline ? 'disabled' : ''}>${icon('grip')}</button>` : '';
    const artwork = `<span class="ms-track-image">${this.trackImage(track)}</span>`;
    const poolRow = queued && random;
    const poolStatus = poolRow ? current ? '当前歌曲' : isNext ? '随机下一首' : '' : '';
    const origin = catalog && catalogTrackLabel(track, this.state);
    const subtitle = queued && this.inRoom && requester ? `${requester} 点的歌`
      : origin ? `${origin} · ${track.artist}` : track.artist;
    const trackCopy = `<span class="ms-track-copy"><strong><span>${title}</span>${badge(track.platform)}${trackVipBadge(track)}</strong>
      <small>${poolStatus ? `<b class="ms-room-pool-status">${poolStatus}</b>${subtitle ? ' · ' : ''}` : ''}${escape(subtitle)}</small>
      ${queued && this.inRoom && this.state.queue.slice(0, 2).includes(id) ? `<span hidden role="status" aria-atomic="true" data-room-readiness="${escape(id)}"></span>` : ''}</span>`;
    const trackContent = queued ? artwork + trackCopy
      : lookup ? `<button type="button" class="ms-track-main" data-ms-action="catalog-versions" data-ms-id="${escape(id)}"
          aria-label="查找${title}的同版本" aria-haspopup="dialog" ${offline ? 'disabled' : ''}>${artwork}${trackCopy}<span class="ms-text-button">找同版</span></button>`
      : original ? `<a class="ms-track-main" href="${escape(original)}" target="_blank" rel="noopener noreferrer"
          aria-label="在${catalog.name}打开${title}的原曲页">${artwork}${trackCopy}</a>`
      : restricted ? `<span class="ms-track-main">${artwork}${trackCopy}</span>`
      : `<button class="ms-track-main" ${offline && ['add', 'solo-play', 'play-collection'].includes(rowAction) ? 'disabled' : ''}
          data-ms-action="${rowAction}" data-ms-id="${escape(id)}" data-ms-playlist-id="${escape(playlistId)}" aria-label="${rowLabel}：${title}">${artwork}${trackCopy}</button>`;
    const searchable = playlistId ? ` data-ms-track-id="${escape(id)}" data-ms-search-text="${escape(searchText([track.title, track.artist, track.album].join(' ')))}"` : '';
    const rowActions = collectionMenu && !restricted ? renderTrackMenu({
      key: `collection-${escape(playlistId)}-${escape(id)}`, title, menuId: `collection-track-actions-${index}`, actions,
    }) : actions();
    return `<div class="ms-track${current ? ' ms-track-current' : ''}"${queued ? ` data-ms-queued-id="${escape(id)}"` : ''}${searchable}>${grip}<span class="ms-track-index">${current ? '<i class="ms-row-wave"><i></i><i></i><i></i></i>' : poolRow ? '' : String(index + 1).padStart(2, '0')}</span>
      ${trackContent}${rowActions}</div>`;
  }

  renderMe() {
    const state = this.state;
    const me = this.getMembers().find(m => m.id === state.user.username) || { name: state.user.username };
    return `${this.header('我的', { showSearch: false })}
      <main class="ms-main ms-profile-page">
        <section class="ms-profile-intro">
          <button type="button" class="mp-person" data-ms-action="user-page" aria-haspopup="dialog" aria-label="查看我的主页">
            ${this.avatar(me, 'ms-profile-avatar')}
          </button>
          <h2><button type="button" data-ms-action="user-page" aria-haspopup="dialog">${escape(state.user.username)}${icon('arrow')}</button></h2>
        </section>
        <div class="ms-profile-counts">
          <button data-ms-action="library-tab"><strong>${state.playlists.length}</strong><span>我的歌单</span></button>
          <button data-ms-action="collection" data-ms-view="favorites"><strong>${state.liked.length}</strong><span>喜欢的音乐</span></button>
          <button data-ms-action="collection" data-ms-view="history"><strong>${state.history.length}</strong><span>最近播放</span></button>
          <div class="ms-profile-listening"><strong><b id="ms-listening-hours"></b><small>小时</small></strong><span>已听时长</span></div>
        </div>
        <div class="ms-profile-options">
          <button type="button" data-ms-action="listening-reports" aria-haspopup="dialog"><span class="ms-option-icon">${icon('chart')}</span><span>听歌报告</span>${icon('arrow')}</button>
          ${profileOption('site-notices', '同频公告', 'siteBell')}
          <button type="button" data-ms-action="personal-settings" aria-haspopup="dialog"><span class="ms-option-icon">${icon('settings')}</span><span>设置</span>${icon('arrow')}</button>
          ${this.inRoom ? profileOption('settings', '房间设置', 'settings') : ''}
          <button type="button" data-ms-action="bug-feedback" aria-labelledby="ms-feedback-label" aria-describedby="ms-feedback-hint"><span class="ms-option-icon">${icon('feedback')}</span><span id="ms-feedback-label">Bug 反馈</span><small id="ms-feedback-hint">发送播放情况</small></button>
          ${profileOption('app-downloads', 'App 下载', 'import')}
          ${profileOption('contact', '联系我', 'contact')}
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
    // Android's bundled web updater only accepts SVGs in assets/.
    const appIcon = document.documentElement.hasAttribute('data-tongpin-android') ? 'assets/favicon.svg' : 'assets/tongpin-touch.png';
    const update = onCheckUpdate ? profileOption('check-update', '检查更新', 'import', { dialog: false }) : '';
    return `<main class="ms-main ms-about-page">
      <div class="ms-about-brand">
        <img src="${appPath(appIcon)}" width="56" height="56" alt="">
        <h2>同频</h2>
      </div>
      <dl class="ms-about-details">
        <div><dt>${legacyAndroidUpdate ? '网页版本' : '当前版本'}</dt><dd>v${TONGPIN_VERSION}</dd></div>
        <div><dt>项目所有者 · Owner</dt><dd><a href="https://github.com/OtiXYZ" target="_blank" rel="noopener noreferrer">@OtiXYZ</a></dd></div>
        <div><dt>协作者 · Collaborator</dt><dd><a href="https://github.com/TheSatchel" target="_blank" rel="noopener noreferrer">@TheSatchel</a></dd></div>
      </dl>
      <div class="ms-profile-options ms-settings-card">
        ${update}
        ${profileOption('update-report', '更新报告', 'list')}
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
    const experiments = canUseAppearanceOptions() ? `
      <section class="ms-settings-group" aria-labelledby="ms-interface-experiments-title">
        <h2 id="ms-interface-experiments-title">实验性界面</h2>
        <div class="ms-profile-options ms-settings-card">
          ${interfaceExperiments.map(({ id, label }) => settingsSwitch(`ms-experiment-${id}`, label, experimentEnabled(id), id)).join('')}
        </div>
      </section>` : '';
    return `<main class="ms-main ms-settings-page">
        <section class="ms-settings-group" aria-labelledby="ms-appearance-settings-title">
          <h2 id="ms-appearance-settings-title">外观</h2>
          <div class="ms-profile-options ms-settings-card">
            ${profileOption('theme', '主题', 'palette')}
            <label class="ms-animation-rate">
              <span class="ms-option-icon">${icon('speed')}</span><span>动画性能</span>
              <select id="ms-animation-rate">
                <option value="display" ${animationRate() === 'display' ? 'selected' : ''}>跟随屏幕刷新率</option>
                <option value="60" ${animationRate() === '60' ? 'selected' : ''}>60 帧</option>
              </select>
            </label>
            ${profileOption('playback-page', '播放页', 'wave')}
            ${this.callbacks.onDesktopWidget ? profileOption('desktop-widget', '桌面小组件', 'music', { dialog: false }) : ''}
            ${settingsSwitch('ms-show-dock-gradient', '底栏渐变背景', showDockGradient !== false)}
          </div>
        </section>
        <section class="ms-settings-group" aria-labelledby="ms-player-settings-title">
          <h2 id="ms-player-settings-title">播放</h2>
          <div class="ms-profile-options ms-settings-card">
            ${profileOption('quality', '本机播放音质', 'music')}
            ${settingsSwitch('ms-show-volume-slider', '显示播放器音量条', showVolumeSlider)}
            ${defaultVolumeSetting('ms-default-volume', defaultVolume)}
            ${profileOption('guide', '新手导览', 'wave')}
            ${profileOption('info', '播放与音源说明', 'info')}
          </div>
        </section>
        ${experiments}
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
    const local = this.locals()?.playback;
    const state = local || this.state;
    const status = local?.status || this.status;
    const preparationLabel = roomPreparationLabel(state);
    const track = state.current || this.getTrack(state.currentId);
    const mini = this.root.querySelector('.ms-mini');
    const trackId = track?.id || '';
    if (mini.dataset.track !== trackId || mini.dataset.scope !== state.playbackScope ||
        (local && mini.dataset.localRevision !== String(this.localMusic.revision))) {
      mini.dataset.localRevision = local ? String(this.localMusic.revision) : '';
      const widget = mini.querySelector('.desktop-widget-open');
      if (widget) widget.hidden = Boolean(local);
      mini.querySelector('.ms-mini-queue').setAttribute('aria-controls', local ? 'local-music-dialog' : 'ms-queue-sheet');
      mini.dataset.track = trackId;
      mini.dataset.scope = state.playbackScope;
      const art = mini.querySelector('.ms-mini-art');
      if (local && track.cover) {
        const image = document.createElement('img');
        image.alt = '';
        image.onerror = () => { if (image.parentNode === art) art.innerHTML = icon('music'); };
        image.src = track.cover;
        art.replaceChildren(image);
      } else art.innerHTML = track && !local ? this.trackImage(track) : icon('music');
      mini.querySelector('.ms-mini-meta strong').textContent = track?.title || (this.inRoom ? '下一首心动，等你来点' : '暂无播放');
      mini.querySelector('.ms-mini-badges').hidden = !track;
    }
    const source = status.currentId === trackId && status.resolvedPlatform || track?.platform;
    if (mini.dataset.source !== (source || '')) {
      mini.dataset.source = source || '';
      mini.querySelector('.ms-mini-source').innerHTML = source ? badge(source) : '';
    }
    renderTrackVip(this.root.querySelector('.ms-mini-vip'), source === track?.platform ? track : null);
    const failed = !preparationLabel && hasPlaybackFailure(state.currentId, status);
    const feedback = this.root.querySelector('.ms-playback-feedback');
    if (feedback) feedback.hidden = !failed;
    const notice = playbackNotice(state, status, true);
    const subtitle = preparationLabel || notice || (failed ? '失败 · 点播放重试' : status.state === 'blocked' ? '点播放开始听'
        : status.state === 'loading' ? '正在获取音源…' : isPlayingSharedAudio(state, status) ? '正在使用会员增益' : track?.artist || '');
    const subtitleNode = mini.querySelector('.ms-mini-subtitle');
    if (subtitleNode.textContent !== subtitle) subtitleNode.textContent = subtitle;
    subtitleNode.toggleAttribute('data-interrupted', Boolean(notice || failed));
    subtitleNode.hidden = !subtitle;
    const qualityStatus = status.currentId === state.currentId ? status : {};
    const qualityLabel = formatAudioQuality(qualityStatus, { compact: true });
    const qualityNode = mini.querySelector('.ms-mini-quality');
    const qualityText = qualityNode.querySelector('.ms-mini-quality-label');
    qualityNode.toggleAttribute('hidden', !qualityLabel);
    if (qualityText.textContent !== qualityLabel) qualityText.textContent = qualityLabel;
    const title = formatAudioQuality(qualityStatus);
    const description = qualityLabel ? `实际音质：${title}` : '';
    const lossless = String(qualityStatus.quality?.lossless === true);
    const limited = String(qualityStatus.qualityLimited === true);
    if (qualityNode.title !== title) qualityNode.title = title;
    if (qualityNode.getAttribute('aria-label') !== description) qualityNode.setAttribute('aria-label', description);
    if (qualityNode.dataset.lossless !== lossless) qualityNode.dataset.lossless = lossless;
    if (qualityNode.dataset.limited !== limited) qualityNode.dataset.limited = limited;
    const remoteSolo = state.soloNeedsTakeover;
    const playing = !remoteSolo && !preparationLabel && !state.localRoomPaused && !state.localSoloPaused && (state.playing || state.playPending)
      && status.currentId === state.currentId && status.state === 'playing';
    const play = this.root.querySelector('.ms-mini-play');
    const { label, showPause, disabled } = playbackControl(state, status);
    const symbol = showPause ? 'pause' : 'play';
    if (play.dataset.symbol !== symbol || !play.children.length) {
      play.dataset.symbol = symbol;
      play.innerHTML = icon(symbol);
    }
    if (play.getAttribute('aria-label') !== label) play.setAttribute('aria-label', label);
    if (play.title !== label) play.title = label;
    play.disabled = !track || disabled;
    play.setAttribute('aria-pressed', String(playing));
    const next = mini.querySelector('.ms-mini-next');
    const voted = this.inRoom && state.votes?.includes(state.user.username);
    next.setAttribute('aria-label', this.inRoom ? voted ? '已投票切歌' : '投票切歌' : '下一首');
    const canNext = local ? local.canSkip : this.inRoom ? roomCanAdvance(state) : state.playbackOrder?.canNext ?? Boolean(state.queue.length);
    next.disabled = play.disabled || state.connected === false || state.soloNeedsTakeover || !canNext || voted;
    const mute = mini.querySelector('.ms-mini-mute');
    const volume = mini.querySelector('#ms-mini-volume');
    const muted = this.state.muted === true || (volume !== null && this.state.volume === 0);
    if (mute.getAttribute('aria-pressed') !== String(muted)) {
      mute.setAttribute('aria-pressed', String(muted));
      mute.setAttribute('aria-label', muted ? '取消静音' : '静音');
      mute.innerHTML = icon(muted ? 'mute' : 'volume');
    }
    if (volume) {
      const percent = Math.round((muted ? 0 : this.state.volume ?? .65) * 100);
      if (volume.valueAsNumber !== percent) {
        volume.valueAsNumber = percent;
        volume.dispatchEvent(new Event('tongpin:control-sync', { bubbles: true }));
      }
      volume.style.setProperty('--fill', percent + '%');
      const value = mini.querySelector('.tg-mini-volume-value');
      if (value.textContent !== `${percent}%`) value.textContent = `${percent}%`;
    }
    const miniSong = this.root.querySelector('.ms-mini-song');
    miniSong.disabled = !track;
    miniSong.setAttribute('aria-label', track ? `打开播放器：${track.title}` : '暂无播放歌曲');
    this.updateMiniProgress(track?.duration, playing);
    this.root.querySelector('.ms-mini-art').classList.toggle('ms-mini-art-playing', playing);
  }

  updateMiniProgress(duration, playing) {
    cancelAnimationFrame(this.miniProgressFrame);
    this.miniProgressFrame = null;
    const fill = this.root.querySelector('.ms-mini-progress i');
    const smooth = playing && duration > 0 && this.callbacks.getPlaybackTime
      && !matchMedia('(prefers-reduced-motion: reduce)').matches;
    // Follow the local audio clock between room snapshots, including seeks and stalls.
    const draw = () => {
      const time = this.locals()?.current ? this.localMusic.media.currentTime
        : (smooth ? this.callbacks.getPlaybackTime() : null) ?? this.state.outputElapsed ?? this.state.elapsed ?? 0;
      const progress = duration > 0 ? Math.min(1, Math.max(0, time / duration)) : 0;
      fill.style.transform = `translateX(${(progress - 1) * 100}%)`;
      if (smooth) this.miniProgressFrame = requestAnimationFrame(draw);
    };
    draw();
  }

  guardQueuePress(event) {
    if (!event.isPrimary || event.button !== 0) return;
    const sheet = event.currentTarget === this.sheet;
    const touch = event.pointerType === 'touch';
    if (!sheet && (!touch || !event.target.closest('.ms-room-page, .ms-room-header, .ms-queue-rail'))) return;
    const pressed = event.target.closest('[data-ms-action]');
    const freeze = sheet && this.inRoom && pressed;
    if (!freeze && !touch) return;
    this.releaseQueuePress?.();
    // The short sheet grows upwards. On touch, Chromium hit-tests again
    // *after* pointerup. Keep its height stable through that native click.
    if (freeze) this.sheet.style.height = `${this.sheet.offsetHeight}px`;
    const guard = new AbortController();
    const options = { capture: true, signal: guard.signal };
    let timer;
    const release = () => {
      guard.abort();
      clearTimeout(timer);
      if (freeze) this.sheet.style.removeProperty('height');
      this.releaseQueuePress = null;
    };
    this.releaseQueuePress = release;
    window.addEventListener('pointercancel', e => {
      if (e.pointerId === event.pointerId) release();
    }, options);
    window.addEventListener('pointerup', e => {
      if (e.pointerId !== event.pointerId) return;
      if (!touch) return release();
      // Some gestures (e.g. a drag) do not produce a click at all.
      timer = setTimeout(release, 500);
    }, options);
    if (touch) window.addEventListener('click', e => {
      if (!e.detail || (e.pointerType && e.pointerId !== event.pointerId)) return;
      // Never apply a tap to a different song that just moved under it.
      if (e.target.closest('[data-ms-action]') !== pressed) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
      release();
    }, options);
    window.addEventListener('pointerdown', release, options);
    // Focus can move to a replacement row during a touch. Only the
    // window itself losing focus cancels the guard.
    window.addEventListener('blur', release, { signal: guard.signal });
  }

  renderQueue(target) {
    const { current, queueVip, playbackScope, connected, roomPlayback } = this.state;
    const random = isRandomRoom(this.state);
    const queue = roomRequestIds(this.state);
    const groupControls = experimentEnabled('queue-layout');
    const scope = JSON.stringify([playbackScope, this.state.scopeVersion, this.state.joinedRoom?.id]);
    const key = JSON.stringify([scope, current, queue, queueVip, connected, roomPlayback, groupControls, random ? this.state.queue[0] : null, this.roomSuggestions?.result]);
    if (key === target.dataset.signature) {
      this.updateQueueOrder(target);
      return;
    }
    const modal = target === this.sheet;
    const count = queue.length + (!random && current ? 1 : 0);
    const previousList = target.querySelector('.ms-sheet-list');
    const scrollTop = previousList?.scrollTop || 0;
    const focused = target.contains(document.activeElement) ? document.activeElement.dataset : null;
    const sameView = target.dataset.scope === scope;
    const canAnimate = sameView && !matchMedia('(prefers-reduced-motion: reduce)').matches;
    const before = new Map(canAnimate
      ? visibleQueueRows(previousList).map(row => [row.dataset.msQueuedId, row.getBoundingClientRect().top])
      : []);
    if (!modal && this.queueDrag) this.clearQueueDrag();
    const reorder = !modal && !this.inRoom && queue.length > 1;
    const catalog = queue.length ? this.catalogById() : null;
    const rows = queue.map((id, index) => this.trackRow(id, index, { track: catalog.get(id), queued: true, reorder })).join('');
    const markup = `
      ${modal ? '<div class="ms-sheet-handle" aria-hidden="true"></div>' : ''}
      <header>
        <div><h2${modal ? ' id="ms-queue-title"' : ''}>${random ? '点歌池' : this.inRoom ? '正在一起听' : '个人待播列表'} <span>${count}</span></h2>
          ${this.inRoom ? '<p>超过在线人数一半，即可切歌</p>' : reorder ? '<p id="ms-queue-reorder-hint">拖动或按上下键调整顺序</p>' : ''}
        </div>
        <button class="ms-icon-button" data-ms-action="close-queue" aria-label="关闭待播列表">${icon('close')}</button>
      </header>
      ${this.inRoom && queue.length && this.state.joinedRoom?.id ? readinessControl(icon('room')) : ''}
      ${random ? this.renderRoomPoolNote() : this.inRoom ? '' : this.renderQueueOrder(groupControls)}
      ${modal ? '' : '<p class="sr-only" role="status"></p>'}
      ${current && !random ? `<button class="ms-queue-current" data-ms-action="player">
        ${this.trackImage(current)}
        <span><strong>${escape(current.title)}</strong><small>${badge(current.platform)}${trackVipBadge(current)}当前歌曲</small></span>
        ${icon(this.inRoom ? 'room' : 'music')}
      </button>` : ''}
      ${queue.length ? `<div class="ms-sheet-queue">
        <div class="ms-sheet-list">${rows}</div>
      </div>` : ''}
      ${this.renderRoomSuggestions()}
      ${count || current ? `<div class="ms-sheet-footer"><button class="ms-primary" data-ms-action="search">${icon('plus')}${random ? '添加到点歌池' : this.inRoom ? '继续点歌' : '搜索歌曲'}</button></div>`
        : `<div class="ms-sheet-list ms-sheet-empty">${this.inRoom
          ? this.empty(random ? '点歌池还是空的' : '下一首，等你来点', random ? '添加歌曲，和大家随机听。' : '把喜欢的歌，放给同频的人听。', 'search', '点一首歌')
          : this.empty('个人待播列表为空', '', 'search', '搜索歌曲')}</div>`}`;
    if (this.inRoom) renderSharedQueuePanel(target, markup, sameView);
    else target.innerHTML = markup;
    this.updateQueueOrder(target);
    const list = target.querySelector('.ms-sheet-list');
    if (list) list.scrollTop = scrollTop;
    if (before.size) {
      for (const row of visibleQueueRows(list)) {
        const previousTop = before.get(row.dataset.msQueuedId);
        if (previousTop === undefined) continue;
        const offset = previousTop - row.getBoundingClientRect().top;
        if (Math.abs(offset) > 1) row.animate([
          { transform: `translateY(${offset}px)` }, { transform: 'translateY(0)' },
        ], { duration: 280, easing: motionEasing(280, 'cubic-bezier(.22,.72,.24,1)') });
      }
    }
    if (focused) {
      const actions = [...target.querySelectorAll('[data-ms-action]:not(:disabled)')].filter(button => !button.closest('[inert]'));
      const replacement = actions.find(button => button.dataset.msAction === focused.msAction && button.dataset.msId === focused.msId)
        || (focused.msId && actions.find(button => button.dataset.msId === focused.msId));
      (replacement || target.querySelector('[data-ms-action="close-queue"]'))
        ?.focus({ preventScroll: focused.msAction !== 'queue-reorder' });
    }
    target.dataset.signature = key;
    target.dataset.scope = scope;
  }

  renderQueueOrder(groupControls) {
    if (this.inRoom || !this.callbacks.onPlaybackOrder) return '';
    const unavailable = this.state.connected === false ? 'disabled' : '';
    const clear = this.state.queue.length && this.callbacks.onClearSoloQueue ? `<button type="button"
      data-ms-action="clear-solo-queue" aria-haspopup="dialog" ${unavailable}>${icon('trash')}清空待播</button>` : '';
    const save = this.state.queue.length && this.callbacks.onSaveQueuePlaylist ? `<button type="button"
      data-ms-action="save-queue-playlist" aria-haspopup="dialog" ${unavailable}>${icon('save')}保存为歌单</button>` : '';
    const modes = `
      <button type="button" data-ms-action="shuffle-queue" aria-pressed="false" ${unavailable}>${icon('shuffle')}随机</button>
      <button type="button" data-ms-action="solo-autoplay" aria-pressed="false" ${unavailable}>${icon('music')}自动续播</button>
      <button type="button" data-ms-action="repeat-queue" ${unavailable}>${icon('repeat')}<span></span></button>`;
    if (!groupControls) return `<div class="ms-queue-order" role="group" aria-label="播放顺序">${modes}${save}${clear}</div>`;
    return `<div class="ms-queue-order">
      <div class="tg-queue-modes" role="group" aria-label="播放顺序">${modes}</div>
      ${save || clear ? `<div class="tg-queue-tools">${save}${clear}</div>` : ''}
    </div>`;
  }

  updateQueueOrder(target) {
    const controls = target.querySelector('.ms-queue-order');
    if (!controls) return;
    const order = this.state.playbackOrder;
    const shuffle = controls.querySelector('[data-ms-action="shuffle-queue"]');
    const repeat = controls.querySelector('[data-ms-action="repeat-queue"]');
    const autoplay = controls.querySelector('[data-ms-action="solo-autoplay"]');
    if (autoplay) {
      autoplay.setAttribute('aria-pressed', String(this.state.playbackOrder?.autoContinue === true));
      autoplay.disabled = this.state.connected === false || this.state.soloNeedsTakeover;
    }
    const mode = Object.hasOwn(REPEAT_LABELS, order?.repeat) ? order.repeat : 'off';
    if (shuffle.getAttribute('aria-pressed') !== String(order?.shuffle === true)) {
      shuffle.setAttribute('aria-pressed', String(order?.shuffle === true));
    }
    if (repeat.dataset.mode === mode) return;
    repeat.dataset.mode = mode;
    repeat.querySelector('span').textContent = REPEAT_LABELS[mode];
    repeat.setAttribute('title', `切换为${REPEAT_LABELS[NEXT_REPEAT[mode]]}`);
  }

  openQueue({ modal = false, restoreOffset } = {}) {
    // A breakpoint change moves an already open queue. Don't animate the entire
    // page width again while Android is rotating the window.
    const moving = restoreOffset !== undefined;
    if (this.wideQueue && !modal) {
      if (moving) this.root.setAttribute('data-queue-reflow', '');
      this.setQueueRail(!this.queueRailOpen);
      if (moving) {
        this.queueRail.querySelector('.ms-sheet-list').scrollTop = restoreOffset;
        requestAnimationFrame(() => requestAnimationFrame(() => this.root?.removeAttribute('data-queue-reflow')));
      }
      return;
    }
    if (this.sheet.open) return;
    this.sheet.toggleAttribute('data-player-queue', modal);
    this.roomSuggestions.update(this.state, true);
    this.renderQueue(this.sheet);
    this.readiness.paint(this.sheet);
    openSlidingDialog(this.sheet, 'bottom', { immediate: moving });
    if (moving) this.sheet.querySelector('.ms-sheet-list').scrollTop = restoreOffset;
    this.updateQueueToggle();
  }

  setQueueRail(open, restoreFocus = true) {
    this.queueRailOpen = open;
    this.root.toggleAttribute('data-queue-open', open);
    this.queueRail.inert = !open;
    this.queueRail.setAttribute('aria-hidden', String(!open));
    if (open) {
      this.roomSuggestions.update(this.state, true);
      this.renderQueue(this.queueRail);
      this.readiness.paint(this.queueRail);
      this.queueRail.querySelector('[data-ms-action="close-queue"]').focus({ preventScroll: true });
    } else {
      this.clearQueueDrag();
      if (restoreFocus) this.root.querySelector('.ms-mini-queue').focus({ preventScroll: true });
    }
    this.updateQueueToggle();
  }

  updateQueueToggle() {
    const button = this.root?.querySelector('.ms-mini-queue');
    if (!button || !this.state) return;
    const open = this.queueRailOpen || this.sheet?.open;
    button.setAttribute('aria-expanded', String(Boolean(open)));
    button.setAttribute('aria-controls', this.wideQueue && !this.sheet?.open ? 'ms-queue-rail' : 'ms-queue-sheet');
    button.setAttribute('aria-label', `${open ? '关闭' : '打开'}${isRandomRoom(this.state) ? '点歌池' : '待播列表'}，${roomRequestIds(this.state).length}首`);
  }

  closeQueue() {
    if (this.sheet?.open) return dismissDialog(this.sheet);
    if (this.queueRailOpen) this.setQueueRail(false);
  }

  startQueueDrag(event) {
    const handle = event.target.closest('[data-ms-action="queue-reorder"]');
    if (!handle || handle.disabled || !event.dataTransfer || this.pending.has('queue-order')) {
      event.preventDefault();
      return;
    }
    this.queueDrag = { id: handle.dataset.msId, order: this.state.queue.join('\0') };
    handle.closest('[data-ms-queued-id]').classList.add('ms-queue-dragging');
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('application/x-tongpin-queue-move', '1');
  }

  overQueueDrag(event) {
    if (!this.queueDrag) return;
    const row = event.target.closest('[data-ms-queued-id]');
    if (!row) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const rect = row.getBoundingClientRect();
    const after = event.clientY > (rect.top + rect.bottom) / 2;
    this.queueDrag.target?.classList.remove('ms-queue-drop-before', 'ms-queue-drop-after');
    this.queueDrag.target = row;
    this.queueDrag.after = after;
    if (row.dataset.msQueuedId !== this.queueDrag.id) row.classList.add(after ? 'ms-queue-drop-after' : 'ms-queue-drop-before');
  }

  dropQueueDrag(event) {
    const drag = this.queueDrag;
    if (!drag) return;
    event.preventDefault();
    this.clearQueueDrag();
    const queue = this.state.queue;
    if (!drag.target || drag.order !== queue.join('\0')) return;
    const boundary = queue.indexOf(drag.target.dataset.msQueuedId) + (drag.after ? 1 : 0);
    const from = queue.indexOf(drag.id);
    if (from >= 0) void this.moveQueueTrack(drag.id, boundary - (from < boundary ? 1 : 0));
  }

  clearQueueDrag() {
    this.queueDrag = null;
    for (const row of this.queueRail.querySelectorAll('.ms-queue-dragging, .ms-queue-drop-before, .ms-queue-drop-after')) {
      row.classList.remove('ms-queue-dragging', 'ms-queue-drop-before', 'ms-queue-drop-after');
    }
  }

  onQueueKey(event) {
    const handle = event.target.closest('[data-ms-action="queue-reorder"]');
    if (!handle || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
    event.preventDefault();
    const id = handle.dataset.msId;
    const direction = event.key === 'ArrowUp' ? -1 : 1;
    void this.moveQueueTrack(id, this.state.queue.indexOf(id) + direction);
  }

  async moveQueueTrack(id, toIndex) {
    const queue = this.state.queue;
    if (this.inRoom || this.state.connected === false || !queue.includes(id) || queue[toIndex] === id
      || toIndex < 0 || toIndex >= queue.length || this.pending.has('queue-order')) return;
    this.pending.add('queue-order');
    try {
      await this.callbacks.onMoveQueue?.(id, toIndex);
      const live = this.queueRail.querySelector('[role="status"]');
      if (live) live.textContent = `《${this.getTrack(id)?.title || '歌曲'}》调到第 ${toIndex + 1} 位。`;
    } catch (error) { this.callbacks.onError?.(error); }
    finally { this.pending.delete('queue-order'); }
  }
  scrollTop() {
    const page = this.root?.querySelector('.ms-page');
    if (page) pageScrollAreas(page).forEach(area => { area.scrollTop = 0; });
  }

  async selectTab(tab) {
    if (this.pending.has('room-transition')) return;
    if (tab === 'home' && this.tab === 'home' && this.activeHomeFeed) {
      this.backFromHomeFeed();
      return;
    }
    if (this.activeHomeFeed && this.ownsHomeFeedHistory()) {
      this.homeFeedChangingTab = true;
      await new Promise(resolve => {
        window.addEventListener('popstate', resolve, { once: true });
        this.backFromHomeFeed();
      });
      this.homeFeedChangingTab = false;
      if (!this.root.isConnected) return;
    }
    const switchScope = tab === 'room' && !this.inRoom && this.state?.connected ? this.callbacks.onRoomResume : null;
    if (switchScope) {
      this.pending.add('room-transition');
      try { await switchScope(); }
      catch (error) { this.callbacks.onError?.(error); return; }
      finally { this.pending.delete('room-transition'); }
      if (!this.root.isConnected) return;
    }
    this.tab = tab;
    if (tab === 'library') this.libraryMode = 'overview';
    if (tab === 'room' && this.inRoom) this.callbacks.onView?.('queue');
    else if (this.state?.playlistOpening) this.callbacks.onView?.(this.state.view);
    this.signature = '';
    this.update(this.state, this.status);
    this.scrollTop();
    if (tab === 'home') this.callbacks.onHome?.();
  }

  dismissTrackMenu() {
    const popup = this.root?.querySelector('.tg-menu-items[data-menu-open]');
    if (popup) {
      popup.hidePopover();
      popup.previousElementSibling?.focus({ preventScroll: true });
      return true;
    }
    const expanded = this.root?.querySelector('details.tg-menu-fallback[open]');
    if (!expanded) return false;
    expanded.open = false;
    expanded.querySelector('summary')?.focus({ preventScroll: true });
    return true;
  }

  goBack() {
    if (this.dismissTrackMenu()) return true;
    if (this.profileDialog?.open) {
      void dismissDialog(this.profileDialog);
      return true;
    }
    if (this.queueRailOpen) {
      this.setQueueRail(false);
      return true;
    }
    if (this.visible && this.activeHomeFeed) {
      this.backFromHomeFeed();
      return true;
    }
    if (!this.visible || !this.state || this.tab === 'home') return false;
    if (this.tab === 'room' && this.inRoom && this.roomTab === 'info') {
      this.showRoomTab('listen');
    } else if (this.homeCollection) {
      void this.selectTab('home');
      this.root.querySelector('.tg-feature-play')?.focus({ preventScroll: true });
    } else void this.selectTab(this.tab === 'library' && this.libraryMode !== 'overview' ? 'library' : 'home');
    return true;
  }

  showRoomTab(tab) {
    if (!this.roomTabs || !this.inRoom || !['listen', 'info'].includes(tab) || this.roomTab === tab) return;
    this.roomTab = tab;
    this.update(this.state, this.status);
    this.root.querySelector(`.ms-room-tabs [data-ms-tab="${tab}"]`)?.focus({ preventScroll: true });
  }

  openRoomForm(action, room) {
    if (this.roomDialog?.open || !this.lobby || this.pending.has('room-transition')) return;
    const dialog = document.createElement('dialog');
    this.roomDialog = dialog;
    dialog.className = 'room-entry-dialog';
    dialog.setAttribute('aria-labelledby', 'room-entry-title');
    dialog.innerHTML = renderRoomForm(action, room, icon);
    if (room) dialog.querySelector('form').dataset.roomId = room.id;
    dialog.addEventListener('cancel', event => {
      if (this.pending.has('room-transition')) event.preventDefault();
    });
    dialog.addEventListener('close', () => {
      if (this.roomDialog === dialog) this.roomDialog = null;
      dialog.remove();
    }, { once: true });
    this.root.append(dialog);
    openSlidingDialog(dialog, 'up');
  }

  async submitRoomGate(event) {
    const form = event.target;
    const action = form.dataset.listeningRoomForm;
    if (action !== 'join' && action !== 'create') return;
    event.preventDefault();
    if (this.inRoom || this.state?.connected === false || this.pending.has('room-transition')) return;
    const button = form.querySelector('button[type="submit"]');
    const feedback = form.querySelector('.listening-room-feedback');
    const fields = new FormData(form);
    const code = String(fields.get('code') || '').trim();
    const name = String(fields.get('name') || '').trim();
    if (action === 'join' ? !code : !name) {
      feedback.textContent = '请填写房间信息。';
      return;
    }
    feedback.textContent = '';
    await this.enterRoom(button, { action, code, name, id: form.dataset.roomId }, feedback);
  }

  async enterRoom(button, { action, code, name, id }, feedback) {
    if (!this.lobby || this.pending.has('room-transition')) return;
    this.pending.add('room-transition');
    button.setAttribute('aria-busy', 'true');
    this.roomTab = 'listen';
    try {
      if (action === 'join') await this.callbacks.onRoomJoin(code, id);
      else {
        await this.callbacks.onRoomCreate({ name, code });
        this.newRoomId = this.state?.joinedRoom?.id;
        this.update(this.state, this.status);
        this.root.querySelector('.ms-invite-banner [data-ms-action="copy-invite"]')?.focus({ preventScroll: true });
      }
    } catch (error) {
      if (feedback?.isConnected) {
        feedback.textContent = error.message || '暂时无法进入房间，请重试。';
        if (error.code === 'room-code-not-found') button.form.elements.code.select();
      } else this.callbacks.onError?.(error);
      if (id && error.code === 'room-code-not-found') void this.refreshLobby();
    } finally {
      this.pending.delete('room-transition');
      button.removeAttribute('aria-busy');
    }
  }

  openMusicCollection(action, id, button) {
    if (button?.dataset.msView === 'local' && !this.locals()) return;
    const view = action === 'playlist' ? `playlist:${id}` : button?.dataset.msView;
    this.homeCollection = button?.classList.contains('tg-feature-play') ? { view, trackId: button.dataset.msFocusTrack } : null;
    this.collectionTrigger = action === 'playlist' ? `[data-ms-action="playlist"][data-ms-id="${CSS.escape(id)}"]`
      : `[data-ms-action="collection"][data-ms-view="${CSS.escape(button?.dataset.msView)}"]`;
    this.tab = 'library'; this.libraryMode = action === 'playlist' ? 'playlist' : button?.dataset.msView;
    if (view !== 'local') this.callbacks.onView?.(view, { openPlaylist: action === 'playlist' });
    this.update(this.state, this.status);
    if (!this.homeCollection) this.scrollTop();
  }

  async handleClick(event) {
    const button = event.target.closest('[data-ms-action]') || event.target.closest('.tg-home-feature')?.querySelector('.tg-feature-play');
    if (!button || button.disabled || !this.state) return;
    event.stopPropagation();
    const nativeMenu = button.closest?.('.tg-menu-items');
    if (nativeMenu?.hasAttribute('data-menu-open')) nativeMenu.hidePopover();
    const details = nativeMenu?.closest('details[open]');
    if (details) {
      details.open = false;
    }
    const menuOwner = nativeMenu?.closest('[data-tp-track-menu]');
    trackMenuTrigger(menuOwner)?.focus({ preventScroll: true });
    const fromQueue = this.sheet.contains(button);
    if (fromQueue && !this.sheet.classList.contains('dialog-slide-visible')) return;
    const action = button.dataset.msAction;
    const id = button.dataset.msId;
    const local = this.locals();
    if (local?.current && button.closest('.ms-mini')) {
      if (action === 'player') return this.callbacks.onOpenPlayer?.({ fromMini:true });
      if (action === 'queue') return local.handle('show-queue');
      if (action === 'play') return local.handle('toggle');
      if (action === 'vote') return local.handle('next');
    }
    // A user can cancel the start while its original play() is still pending.
    const command = action === 'play' && playbackControl(this.state, this.status).showPause ? 'pause' : action;
    const key = `${command}:${id || ''}`;
    if (this.pending.has(key)) return;
    if (action === 'tab' || action === 'library-tab') {
      void this.selectTab(action === 'library-tab' ? 'library' : button.dataset.msTab);
      return;
    }
    if (action === 'room-readiness') { this.readiness.toggle(); return; }
    if (action === 'room-tab') { this.showRoomTab(button.dataset.msTab); return; }
    if (action === 'lobby-refresh') { await this.refreshLobby(); return; }
    if (action === 'lobby-close') {
      if (!this.pending.has('room-transition')) await dismissDialog(this.roomDialog);
      return;
    }
    if (action === 'lobby-join' || action === 'lobby-create') {
      this.openRoomForm(action === 'lobby-join' ? 'join' : 'create');
      return;
    }
    if (action === 'lobby-room') {
      const room = this.lobby?.rooms?.find(item => item.id === id);
      if (!room) return;
      if (room.requiresCode) this.openRoomForm('join', room);
      else await this.enterRoom(button, { action: 'join', code: '', id });
      return;
    }
    if (action === 'dismiss-room-invite') { void this.dismissRoomInvite(); return; }
    if (action === 'personal-settings' || action === 'about') {
      this.openProfileDialog(action);
      return;
    }
    if (action === 'user-page') {
      this.callbacks.onUserPage?.(id || this.state.user.username);
      return;
    }
    if (action === 'music-page') {
      this.callbacks.onMusicPage?.(button.dataset.msView, id);
      return;
    }
    if (action === 'edit-avatar') { this.callbacks.onEditAvatar?.(); return; }
    if (action === 'bug-feedback') { void this.callbacks.onFeedback?.(button); return; }
    if (action === 'feedback-location') {
      this.selectTab('me');
      this.root.querySelector('[data-ms-action="bug-feedback"]')?.focus();
      return;
    }
    if (action === 'site-notices') { this.callbacks.onSiteNotices?.(); return; }
    if (action === 'update-report') { this.callbacks.onUpdateReport?.(); return; }
    if (action === 'check-update') { this.callbacks.onCheckUpdate?.(); return; }
    if (action === 'app-downloads') { this.callbacks.onAppDownloads?.(); return; }
    if (action === 'contact') { this.callbacks.onContact?.(); return; }
    if (action === 'open-source') { this.callbacks.onOpenSource?.(); return; }
    if (action === 'queue-reorder') return;
    if (action === 'focus-collection-search' || action === 'clear-collection-search') {
      const input = this.root.querySelector(COLLECTION_SEARCH);
      if (!input) return;
      if (action === 'clear-collection-search') {
        input.value = '';
        this.updateCollectionFilter('');
      }
      input.focus();
      return;
    }
    if (action === 'back') { this.goBack(); return; }
    if (action === 'library-back') { this.selectTab('library'); return; }
    if (action?.startsWith('local-') && action !== 'local-room-pause') {
      try { await this.localAction(action.slice(6),button); }
      catch (error) { this.callbacks.onError?.(error); }
      return;
    }
    if (action === 'playlist' || action === 'collection') {
      this.openMusicCollection(action, id, button);
      return;
    }
    if (action === 'queue') { this.openQueue(); return; }
    if (action === 'close-queue') { void this.closeQueue(); return; }
    if (fromQueue && (action === 'player' || action === 'search' || action === 'clear-solo-queue' || action === 'save-queue-playlist')) {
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

    if (action === 'solo-search') {
      this.callbacks.onSearch?.({ scope: 'global', solo: true, opener: button });
      return;
    }
    if (action === 'home-music-section') {
      this.openHomeFeed(id);
      return;
    }
    if (action === 'home-music-chart-tab') {
      this.selectHomeChart(id);
      return;
    }
    if (action === 'home-music-retry') {
      this.callbacks.onHomeMusicLoad?.(id);
      return;
    }
    if (action === 'desktop-widget') {
      this.callbacks.onDesktopWidget?.();
      return;
    }
    if (['search', 'import', 'create-playlist', 'smart-playlists', 'settings', 'info', 'guide', 'accounts', 'quality', 'theme', 'playback-page', 'rename', 'usage'].includes(action)) {
      if (action === 'search') this.callbacks.onSearch?.({
        scope: button.dataset.msSearchScope || 'global',
        playlistId: button.dataset.msPlaylistId || null,
        addToPlaylist: button.hasAttribute('data-ms-add-to-playlist'),
        roomSheet: this.inRoom && !button.dataset.msPlaylistId && button.dataset.msSearchScope !== 'local',
        solo: !this.inRoom && !button.hasAttribute('data-ms-add-to-playlist'),
        opener: button,
      });
      else this.callbacks[{
        import: 'onImport', 'create-playlist': 'onCreatePlaylist', 'smart-playlists': 'onSmartPlaylists', settings: 'onSettings', info: 'onInfo', guide: 'onGuide',
        accounts: 'onAccounts', quality: 'onQuality', theme: 'onTheme',
        'playback-page': 'onPlaybackPage',
        rename: 'onRename', usage: 'onUsage',
      }[action]]?.();
      return;
    }
    const callback = { 'add-room-suggestion': 'onAddRoomSuggestion', 'listening-reports': 'onListeningReports', 'room-recaps': 'onRoomRecaps', 'room-playlists': 'onRoomPlaylists', 'local-room-pause': 'onLocalRoomPause', 'add-room-history': 'onAddRoomHistory', play: 'onPlay', vote: 'onVote', mute: 'onMute', add: 'onAdd', remove: 'onRemove', like: 'onLike',
      'solo-play': 'onPlaySolo', 'solo-add': 'onAddSolo', 'room-leave': 'onRoomLeave', 'play-next': 'onPlayNext', 'catalog-versions': 'onCatalogVersions',
      'play-collection': 'onPlayCollection', continue: 'onContinue', 'suppress-discovery': 'onSuppressDiscovery', 'undo-discovery': 'onUndoDiscovery', 'copy-invite': 'onCopyInvite',
      'solo-autoplay': 'onSoloAutoplay', 'shuffle-queue': 'onPlaybackOrder', 'repeat-queue': 'onPlaybackOrder', 'clear-solo-queue': 'onClearSoloQueue', 'save-track': 'onSaveTrack',
      'bilibili-preview': 'onPreviewBilibili', 'delete-playlist': 'onDeletePlaylist', 'playlist-remove-track': 'onRemovePlaylistTrack',
      'repair-playlist': 'onRepairPlaylist', 'organize-playlist': 'onOrganizePlaylist', 'copy-imported-playlist': 'onCopyImportedPlaylist', 'save-queue-playlist': 'onSaveQueuePlaylist',
      'playlist-refresh-option': 'onPlaylistRefresh', logout: 'onLogout', 'revoke-usage': 'onRevokeUsage' }[action];
    if (!callback) return;
    this.pending.add(key);
    button.setAttribute('aria-busy', 'true');
    try {
      if (action === 'add-room-suggestion') {
        if (button.dataset.suggestionId !== this.roomSuggestions.result?.suggestionId) return;
        try { await this.callbacks[callback](id, button.dataset.suggestionId); }
        catch (error) {
          if (!['already-queued', 'room-suggestions-stale'].includes(error.code)) throw error;
          this.roomSuggestions.clear();
          this.update(this.state, this.status);
          if (error.code !== 'already-queued') throw error;
        }
      } else if (action === 'play-collection') await this.callbacks[callback]?.(button.dataset.msPlaylistId, id);
      else if (action === 'suppress-discovery') await this.callbacks[callback]?.(id, button.closest('[data-home-shelf]')?.dataset.homeShelf);
      else if (action === 'solo-autoplay') await this.callbacks[callback]?.(this.state.playbackOrder?.autoContinue !== true);
      else if (action === 'shuffle-queue') await this.callbacks[callback]?.({ shuffle: this.state.playbackOrder?.shuffle !== true });
      else if (action === 'repeat-queue') await this.callbacks[callback]?.({ repeat: NEXT_REPEAT[button.dataset.mode] });
      else {
        const dialog = await this.callbacks[callback]?.(id, button.dataset.msPlaylistId);
        if (menuOwner && dialog instanceof HTMLDialogElement && dialog.open) {
          dialog.addEventListener('close', () => {
            // Chromium may still report the closing button
            // as active here and move focus to the body on the next frame.
            const active = document.activeElement;
            if (!dialog.open && (active === document.body || dialog.contains(active))) {
              trackMenuTrigger(this.root.querySelector(trackMenuSelector(menuOwner.dataset.tpTrackMenu)))?.focus({ preventScroll: true });
            }
          }, { once: true });
        }
      }
      if (action === 'copy-invite' && !this.roomTabs) await this.dismissRoomInvite();
      else if (action === 'copy-invite' && this.newRoomId) {
        this.newRoomId = null;
        this.update(this.state, this.status);
        if (!button.isConnected) this.root.querySelector('.ms-room-actions button')?.focus({ preventScroll: true });
      }
    }
    catch (error) { this.callbacks.onError?.(error); }
    finally {
      this.pending.delete(key);
      if (action !== 'play' || !(this.pending.has('play:') || this.pending.has('pause:'))) button.removeAttribute('aria-busy');
    }
  }
}
