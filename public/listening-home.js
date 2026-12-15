import { soloTransferLabel } from './playback-actions.js';

const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]));

export const homeMusicSections = [
  { id: 'qq-daily', platform: 'qq', kind: 'daily', source: 'QQ 音乐', label: '每日 30 首' },
  { id: 'netease-daily', platform: 'netease', kind: 'daily', source: '网易云', label: '每日推荐' },
  { id: 'qq-chart', platform: 'qq', kind: 'chart', source: 'QQ 音乐', label: '热歌榜' },
  { id: 'netease-chart', platform: 'netease', kind: 'chart', source: '网易云', label: '热歌榜' },
];

export const homeDailyVisible = feed => feed?.connected === true;

const platformDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
});
function renderHomeMusic({ feeds, attr, scope, icon, image }) {
  const chartCard = { id: 'chart', kind: 'chart', label: '热歌榜' };
  const visible = [
    ...homeMusicSections.filter(item => item.kind === 'daily' && homeDailyVisible(feeds[item.id])),
    chartCard,
  ];
  const { year, month, day } = Object.fromEntries(platformDate.formatToParts(new Date()).map(({ type, value }) => [type, value]));
  const cards = visible.map(item => {
    const source = item.source || 'QQ · 网易云';
    const look = item.platform || 'chart';
    const glyph = { qq: 'disc', netease: 'wave', chart: 'chart' }[look];
    const track = item.kind === 'daily' ? feeds[item.id]?.tracks?.[0] : null;
    const cover = track?.cover ? image(track) : '';
    const decoration = {
      qq: '', netease: '<i></i><i></i><i></i><i></i><i></i>', chart: '<i></i><i></i><i></i>',
    }[look];
    const id = `${scope}-platform-music-${item.id}`;
    return `<button type="button" class="listening-platform-card" id="${id}"
      data-platform-card="${look}"${cover ? ' data-has-cover' : ''}
      ${attr}-action="home-music-section" ${attr}-id="${item.id}" aria-label="${homeMusicTitle(item.id)}" aria-describedby="${id}-date">
      <span class="listening-platform-art" aria-hidden="true">${decoration}</span>
      ${cover ? `<span class="listening-platform-photo" aria-hidden="true">${cover}<span class="listening-platform-frost">${cover}</span></span>` : ''}
      <span class="listening-platform-top">
        <span class="listening-platform-icon" aria-hidden="true">${icon(glyph)}</span>
        <time id="${id}-date" datetime="${year}-${month}-${day}">${month}.${day}</time>
      </span>
      <span class="listening-platform-copy"><small>${source}</small><strong>${item.label}</strong></span>
    </button>`;
  }).join('');
  return `<section class="listening-recommendations listening-platform-music" aria-labelledby="${scope}-platform-music">
    <h2 id="${scope}-platform-music">平台推荐</h2>
    <div class="listening-platform-grid" data-card-count="${visible.length}">${cards}</div>
  </section>`;
}

export function homeMusicTitle(id) {
  const feed = homeMusicSections.find(item => item.id === id);
  return feed ? `${feed.source} · ${feed.label}` : '热歌榜';
}

const DISCOVERY_REASONS = new Map([
  ['favorite', '来自收藏歌手'], ['playlist', '来自歌单歌手'], ['editorial', '同频精选'],
  ['favorite-track', '你收藏的歌'], ['solo-track', '最近独听过'], ['solo-repeat', '独听时反复播放'],
  ['solo-transition', '你曾接着听'], ['album-next', '同专辑后续曲目'], ['solo-artist', '最近独听的歌手'],
  ['playlist-track', '来自你的歌单'], ['playlist-neighbor', '和喜欢的歌收在同一张歌单'],
  ['playlist-neighbor-artist', '来自相关歌单中的歌手'], ['similar-track', '相似歌曲'], ['shared-seeds', '符合多首歌的偏好'], ['chart', '来自热歌榜'],
]);

function recommendationReason(track) {
  const label = DISCOVERY_REASONS.get(track.discoveryReason);
  if (!label) return '';
  const detail = track.reasonDetail;
  if (!detail) return label;
  if (['similar-track', 'shared-seeds'].includes(track.discoveryReason)) {
    return `和《${detail}》相似` + (track.alsoReason ? ' · ' + track.alsoReason : '');
  }
  if (track.discoveryReason === 'chart') return detail;
  if (track.discoveryReason === 'solo-transition') return `你曾在《${detail}》之后播放`;
  return label + ' · ' + detail;
}

export function listeningSearch(attr, icon) {
  return `<button type="button" class="listening-search" ${attr}-action="solo-search" aria-haspopup="dialog">
    ${icon('search')}<span>搜索音乐</span>
  </button>`;
}

function trackActions({ attr, id, title, icon, added, current, connected, saveTrack, inRoom, discovery, menuItem }) {
  return `
    <button type="button" class="listening-queue-add" ${attr}-action="${inRoom ? 'add' : 'solo-add'}" ${attr}-id="${id}"
      ${menuItem}
      aria-label="${added ? '已在播放列表' : inRoom ? '加入房间待播列表' : '加入个人待播列表'}：${title}" title="${added ? '已在播放列表' : '加入待播列表'}"
      ${added || !connected ? 'disabled' : ''}>${icon(added ? 'check' : 'plus')}<span>${added ? '已在播放列表' : '加入待播列表'}</span></button>
    ${inRoom ? '' : `<button type="button" class="listening-queue-add" ${attr}-action="play-next" ${attr}-id="${id}"
      ${menuItem}
      aria-label="下一首播放：${title}" title="下一首播放" ${current || !connected ? 'disabled' : ''}>${icon('play-next')}<span>下一首播放</span></button>`}
    ${saveTrack ? `<button type="button" class="listening-queue-add" ${attr}-action="save-track" ${attr}-id="${id}"
      ${menuItem}
      aria-label="存到歌单：${title}" title="存到歌单" aria-haspopup="dialog" ${!connected ? 'disabled' : ''}>${icon('save')}<span>存到歌单</span></button>` : ''}
    ${discovery ? `<button type="button" class="listening-queue-add" ${attr}-action="suppress-discovery" ${attr}-id="${id}"
      ${menuItem}
      aria-label="少推荐这首：${title}" title="少推荐这首">${icon('minus')}<span>少推荐这首</span></button>` : ''}`;
}

export function renderTrackMenu({ key, title, menuId, actions }) {
  const nativePopup = typeof globalThis.HTMLElement?.prototype.showPopover === 'function';
  const items = actions(nativePopup ? 'role="menuitem" tabindex="-1"' : '');
  const label = `歌曲操作：${title}`;
  const fallback = nativePopup
    ? `<div class="tg-menu-fallback">
        <button class="tg-menu-trigger" type="button" popovertarget="${menuId}" aria-haspopup="menu" aria-expanded="false" aria-label="${label}">⋯</button>
        <div id="${menuId}" class="tg-menu-items" popover="auto" role="menu" tabindex="-1" aria-label="${label}">${items}</div>
      </div>`
    : `<details class="tg-menu-fallback">
        <summary aria-label="${label}">⋯</summary>
        <div class="tg-menu-items">${items}</div>
      </details>`;
  return `<div class="tg-track-actions" data-tp-track-menu="${key}" data-menu-label="${label}">
    ${fallback}
  </div>`;
}

export function placeTrackMenu(menu) {
  const trigger = menu.previousElementSibling;
  if (!trigger) return;
  const { right, top, bottom } = trigger.getBoundingClientRect();
  const { innerWidth, innerHeight } = window;
  const edge = 8;
  const x = Math.max(edge, Math.min(right - menu.offsetWidth, innerWidth - menu.offsetWidth - edge));
  const y = bottom + edge + menu.offsetHeight <= innerHeight - edge ? bottom + edge : top - edge - menu.offsetHeight;
  menu.style.left = `${x}px`;
  menu.style.top = `${Math.max(edge, y)}px`;
}

function trackRows({ attr, image, icon, badge, currentId, queue = [], connected = true, saveTrack = false, inRoom = false }) {
  const queued = new Set(queue);
  return (items, { discovery = false, ranked = false, shelf = false, surface = 'feed' } = {}) => {
    const tag = ranked ? 'ol' : 'ul';
    return `<${tag} class="listening-tracks${ranked ? ' listening-ranked-tracks' : ''}${shelf ? ' tg-album-shelf' : ''}">${items.map((track, index) => {
    const id = escape(track.id);
    const title = escape(track.title);
    const current = track.id === currentId;
    const added = current || queued.has(track.id);
    const reason = discovery && recommendationReason(track);
    const menu = renderTrackMenu({ key: `${surface}:${id}`, title, menuId: `${attr}-${surface}-track-actions-${index}`,
      actions: menuItem => trackActions({ attr, id, title, icon, added, current, connected, saveTrack, inRoom, discovery, menuItem }),
    });
    return `<li class="listening-track" data-listening-track="${id}">
      ${ranked ? `<span class="listening-track-rank" aria-label="第 ${index + 1} 名">${index + 1}</span>` : ''}
      <button type="button" class="listening-track-play" ${attr}-action="${inRoom ? 'add' : 'solo-play'}" ${attr}-id="${id}"
        aria-label="${inRoom ? '点歌' : '播放'}：${title}" ${connected === false || (inRoom && added) ? 'disabled' : ''}>
        <span class="listening-art">${image(track)}<span>${icon(current ? 'wave' : 'play')}</span></span>
        <span class="listening-copy"><strong>${title}</strong><small><span class="listening-artist">${escape(track.artist)}</span>${badge(track.platform)}</small>${reason ? `<small>${escape(reason)}</small>` : ''}</span>
      </button>
      ${menu}
    </li>`;
    }).join('')}</${tag}>`;
  };
}

export function renderHomeMusicPage({ activeFeed, chartPlatform, feeds = {}, ...controls }) {
  const isChart = activeFeed === 'chart';
  const charts = homeMusicSections.filter(item => item.kind === 'chart');
  const section = isChart ? charts.find(item => item.platform === chartPlatform) || charts[0]
    : homeMusicSections.find(item => item.id === activeFeed);
  if (!section) return '';
  const feed = feeds[section.id] || {};
  const rows = trackRows({ ...controls, attr: 'data-ms' });
  const tabs = isChart ? `<div class="listening-platform-tabs" role="group" aria-label="榜单平台">${charts.map(item => `
    <button type="button" class="listening-platform-action" data-ms-action="home-music-chart-tab"
      data-ms-id="${item.platform}" aria-pressed="${item === section}">${item.source}</button>`).join('')}</div>` : '';
  const retry = `<button type="button" class="listening-platform-action" data-ms-action="home-music-retry"
    data-ms-id="${section.id}" ${controls.connected ? '' : 'disabled'}>重试</button>`;
  let content;
  if (feed.status === 'authorization-required') content = `<p class="listening-empty">${section.platform === 'qq' ? '请在音乐账号中配置 QQ 音乐每日推荐授权。' : '请在音乐账号中重新连接网易云。'}</p><button type="button" class="listening-platform-action" data-ms-action="accounts">音乐账号</button>${retry}`;
  else if (feed.status === 'unavailable') content = `<p class="listening-empty">暂时无法加载，请稍后重试。</p>${retry}`;
  else if (feed.status === 'ready') content = feed.tracks?.length ? rows(feed.tracks, { ranked: isChart, surface: section.id })
    : '<p class="listening-empty">暂时没有歌曲。</p>';
  else content = '<p class="listening-empty listening-discovery-progress" role="status"><span class="playlist-spinner" aria-hidden="true"></span>正在加载…</p>';
  const results = `<div class="listening-platform-results">${content}</div>`;
  return isChart ? `${tabs}<div class="listening-chart-viewport" data-chart-platform="${section.platform}">${results}</div>`
    : results;
}

export function renderListeningHome({
  tracks, continuation, takeover, remoteTrack, soloFinishedNaturally, discoveries = {}, feeds = {}, image, icon, badge, currentId, queue,
  connected = true, scope = 'desktop', saveTrack = false, inRoom = false, coverLayout = false, headerSearch = false,
}) {
  const attr = scope === 'mobile' ? 'data-ms' : 'data';
  const rows = trackRows({ attr, image, icon, badge, currentId, queue, connected, saveTrack, inRoom });
  const transferLabel = soloTransferLabel(soloFinishedNaturally);
  const remoteNote = soloFinishedNaturally ? '已播完' : '另一台设备';
  const remoteTitle = remoteTrack ? escape(remoteTrack.title) : '';
  const continuedTrack = continuation?.track;
  const continuedSeconds = Number.isFinite(continuation?.elapsed) && continuation.elapsed > 0 ? Math.floor(continuation.elapsed) : 0;
  const continuedTime = `${Math.floor(continuedSeconds / 60)}:${String(continuedSeconds % 60).padStart(2, '0')}`;
  const discovered = discoveries.tracks || [];
  const undo = shelf => discoveries.lastHidden && (discoveries.lastHiddenShelf || 'discovery') === shelf
    ? `<button type="button" class="button outline" ${attr}-action="undo-discovery" aria-label="撤销少推荐：${escape(discoveries.lastHidden)}">撤销少推荐</button>` : '';
  if (coverLayout) {
    const featured = takeover ? remoteTrack : continuedTrack || tracks[0];
    const current = featured?.id === currentId;
    const queued = Boolean(featured && (current || queue?.includes(featured.id)));
    const action = takeover ? 'play' : continuedTrack ? 'continue' : inRoom ? 'add' : 'solo-play';
    const label = takeover ? transferLabel : continuedTrack ? '继续播放' : inRoom ? queued ? '已加入房间' : '点歌' : '播放';
    const title = escape(featured?.title || '继续听');
    const playbackNote = takeover ? remoteNote : continuedSeconds ? continuedTime : '';
    const feature = featured || takeover ? `
      <section class="tg-home-feature" aria-label="${takeover || continuedTrack ? '继续听' : '推荐歌曲'}">
        <div class="tg-feature-backdrop" aria-hidden="true">${featured ? image(featured) : ''}</div>
        <div class="tg-feature-copy">
          <h2>${title}</h2>
          <p class="tg-feature-meta">${featured?.artist ? `<span>${escape(featured.artist)}</span>` : ''}${playbackNote ? `<span class="tg-feature-status">${playbackNote}</span>` : ''}</p>
          <div class="tg-feature-actions">
            <button type="button" class="tg-feature-play" ${attr}-action="${action}" ${attr}-id="${escape(featured?.id)}"
              aria-label="${label}：${title}" ${!connected || (inRoom && queued && action === 'add') ? 'disabled' : ''}>${icon(action === 'add' ? 'plus' : 'play')}<span>${label}</span></button>
          </div>
        </div>
        <div class="tg-feature-art">${featured ? image(featured) : icon('music')}</div>
      </section>` : '';
    const recommended = !continuedTrack && !takeover && tracks.length > 1 ? [...tracks.slice(1), tracks[0]] : tracks;
    return `<div class="listening-home tg-home">
      ${headerSearch ? '' : listeningSearch(attr, icon)}
      ${feature}
      <section class="listening-recommendations" data-home-shelf="for-you" aria-labelledby="${scope}-listening-recommendations">
        <h2 id="${scope}-listening-recommendations" tabindex="-1">为你推荐</h2>
        ${undo('for-you')}
        ${recommended.length ? rows(recommended, { discovery: true, shelf: true, surface: 'for-you' }) : '<p class="listening-empty">可以先搜索一首想听的歌。</p>'}
      </section>
      <section class="listening-recommendations listening-discovery" data-home-shelf="discovery" aria-labelledby="${scope}-listening-discovery">
        <h2 id="${scope}-listening-discovery" tabindex="-1">发现新歌</h2>
        ${undo('discovery')}
        ${discovered.length ? rows(discovered, { discovery: true, shelf: true, surface: 'discovery' })
          : discoveries.loading ? '<p class="listening-empty listening-discovery-progress" role="status"><span class="playlist-spinner" aria-hidden="true"></span>正在找新歌…</p>'
            : '<p class="listening-empty">暂时没有新歌推荐。</p>'}
      </section>
      ${renderHomeMusic({ feeds, attr, scope, icon, image })}
    </div>`;
  }
  return `
    <div class="listening-home">
      <button type="button" class="listening-search" ${attr}-action="solo-search" aria-haspopup="dialog">
        ${icon('search')}<span>搜索歌名、歌手或专辑</span>
      </button>
      ${takeover ? `<button type="button" class="listening-continue" ${attr}-action="play" ${connected ? '' : 'disabled'}>
        <span class="listening-art">${remoteTrack ? image(remoteTrack) : icon('music')}</span>
        <span class="listening-copy"><strong>${transferLabel}</strong><small>${remoteNote}${remoteTitle ? ` · ${remoteTitle}` : ''}</small></span>
        <span class="listening-continue-icon">${icon('play')}</span>
      </button>` : continuedTrack ? `<section class="listening-recommendations" aria-labelledby="${scope}-continue-listening">
        <h2 id="${scope}-continue-listening">继续听</h2>
        <button type="button" class="listening-continue" ${attr}-action="continue"
          aria-label="继续播放：${escape(continuedTrack.title)}" ${connected === false ? 'disabled' : ''}>
          <span class="listening-art">${image(continuedTrack)}</span>
          <span class="listening-copy"><strong>${escape(continuedTrack.title)}</strong>
            <small>${escape(continuedTrack.artist)}${continuedSeconds ? ` · ${continuedTime}` : ''}</small></span>
          <span class="listening-continue-icon">${icon('play')}</span>
        </button>
      </section>` : ''}
      ${renderHomeMusic({ feeds, attr, scope, icon, image })}
      <section class="listening-recommendations" data-home-shelf="for-you" aria-labelledby="${scope}-listening-recommendations">
        <h2 id="${scope}-listening-recommendations" tabindex="-1">为你推荐</h2>
        ${undo('for-you')}
        ${tracks.length ? rows(tracks, { discovery: true, surface: 'for-you' }) : '<p class="listening-empty">可以先搜索一首想听的歌。</p>'}
      </section>
      <section class="listening-recommendations listening-discovery" data-home-shelf="discovery" aria-labelledby="${scope}-listening-discovery">
        <h2 id="${scope}-listening-discovery" tabindex="-1">发现新歌</h2>
        ${undo('discovery')}
        ${discovered.length ? rows(discovered, { discovery: true, surface: 'discovery' })
          : discoveries.loading ? '<p class="listening-empty listening-discovery-progress" role="status"><span class="playlist-spinner" aria-hidden="true"></span>正在找新歌…</p>'
            : '<p class="listening-empty">暂时没有新歌推荐。</p>'}
      </section>
    </div>`;
}

export function renderPrivateRoomGate({ scope = 'desktop', connected = true } = {}) {
  const prefix = `${scope}-listening-room`;
  const unavailable = connected === false ? 'disabled' : '';
  return `
    <div class="listening-room-gate">
      <form class="listening-room-card" method="post" data-listening-room-form="join" aria-labelledby="${prefix}-join">
        <h2 id="${prefix}-join">加入房间</h2>
        <label for="${prefix}-join-code">房间口令</label>
        <input id="${prefix}-join-code" type="password" name="code" minlength="4" maxlength="128"
          autocomplete="off" autocapitalize="none" spellcheck="false" required>
        <p class="listening-room-feedback" role="status"></p>
        <button type="submit" class="listening-room-submit" ${unavailable}>加入房间</button>
      </form>
      <form class="listening-room-card" method="post" data-listening-room-form="create" aria-labelledby="${prefix}-create">
        <h2 id="${prefix}-create">创建房间</h2>
        <label for="${prefix}-name">房间名称</label>
        <input id="${prefix}-name" name="name" maxlength="48" autocomplete="off" required>
        <label for="${prefix}-create-code">设置房间口令</label>
        <input id="${prefix}-create-code" type="password" name="code" minlength="4" maxlength="128" aria-describedby="${prefix}-code-hint"
          autocomplete="off" autocapitalize="none" spellcheck="false" required>
        <p class="listening-room-code-hint" id="${prefix}-code-hint">4–64 个字符，不能包含空格。</p>
        <p class="listening-room-feedback" role="status"></p>
        <button type="submit" class="listening-room-submit" ${unavailable}>创建房间</button>
      </form>
    </div>`;
}
