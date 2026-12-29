import { roomTrackAdded, roomRequestIds } from './room-playback.js';
import { trackVipBadge, memberVipBadges } from './vip-badges.js';
import { roomKugouRequest, kugouSongURL } from './catalog-sources.js';
import { soloKugouLookup } from './song-versions.js';

export function canBrowseCatalog(track, state) {
  return ['netease','qq'].includes(track?.platform) || (track?.platform === 'kugou' && state?.kugouDiscovery);
}

const glyphs = {
  play: '<path d="M6 4 20 12 6 20Z" fill="currentColor" stroke="none"/>',
  next: '<path d="m9 5 7 7-7 7"/>',
  record: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  artist: '<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 17v5"/>',
  playlist: '<path d="M3 6h17M3 12h10M3 18h7m9-7v7m0-7 3-1"/><ellipse cx="16.5" cy="18" rx="2.5" ry="2"/>',
  search: '<circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/>',
};
const icon = name => `<svg viewBox="0 0 24 24" aria-hidden="true">${glyphs[name]}</svg>`;
const clock = seconds => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

// Keep a listener's private library out of other members' pages, even for shared tracks.
export function listenerPage(state, id, getTrack) {
  const self = Boolean(id && state.user?.username === id);
  const member = state.members?.find(person => (person.id || person.username) === id);
  if (!self && (!member || state.playbackScope !== 'room')) throw Error('这位听众已离开房间。');
  const page = { view: 'user', title: member?.name || id, member, self, tracks: [] };
  if (self) {
    const resolve = ids => ids.map(getTrack).filter(Boolean);
    page.liked = resolve(state.liked);
    page.history = resolve(state.history);
    page.playlists = state.playlists.filter(item => item.platform !== 'local');
    page.avatar = state.user.avatar || member?.avatar;
    page.seconds = state.listenedSeconds || 0;
  } else {
    page.avatar = member.avatar;
    const ids = new Set([state.currentId, ...roomRequestIds(state)]);
    page.tracks = [...ids].filter(key => key && state.requestedBy?.[key] === id).map(getTrack).filter(Boolean);
  }
  return page;
}

function portrait(page, esc) {
  const avatar = page.avatar;
  if (/^data:image\/(?:png|jpeg|webp);base64,[a-z0-9+/=]+$/i.test(avatar?.image)) {
    return `<img src="${esc(avatar.image)}" alt="">`;
  }
  const color = [avatar?.color, page.member?.color].find(value => /^#[0-9a-f]{6}$/i.test(value));
  return `<span class="mp-initial" ${color ? `style="background-color:${color}"` : ''}>${esc(avatar?.text || [...page.title][0])}</span>`;
}

function albumCredits(page, esc) {
  const credits = new Map();
  for (const track of page.tracks) {
    for (const artist of track.artists || []) {
      if (artist.id && artist.name) credits.set(artist.id, artist.name);
    }
  }
  if (credits.size) return [...credits].slice(0, 6).map(([id, name]) =>
    `<button class="mp-credit" data-music-page="artist" data-id="${esc(id)}">${esc(name)}${icon('next')}</button>`).join('');
  const seed = page.tracks.find(track => track.artist && track.id);
  return seed ? `<button class="mp-credit" data-music-page="artist" data-track="${esc(seed.id)}">${esc(seed.artist)}${icon('next')}</button>` : '';
}

export function detailSections(page) {
  if (page.self) return [['history','最近播放',page.history],['favorites','我喜欢',page.liked],['playlists','歌单',page.playlists]];
  if (page.view === 'user') return [['tracks','在房间点的歌',page.tracks]];
  if (page.view === 'artist') {
    const tabs = [['tracks','热门歌曲',page.tracks],['albums','专辑',page.albums || []]];
    return tabs.some(([, , rows]) => rows.length) ? tabs.filter(([, , rows]) => rows.length) : tabs;
  }
  return [['tracks','专辑曲目',page.tracks]];
}


export function detailMarkup(page, state, { escape: esc, image, source, section, versions }) {
  const tabs = detailSections(page);
  const [key,label,items] = tabs.find(([id]) => id === section) || tabs[0];
  const artist = page.view === 'artist', album = page.view === 'album';
  const solo = state.playbackScope === 'solo';
  const unavailable = state.connected === false || state.scopeChanging;
  const restricted = track => track.catalogOnly && !roomKugouRequest(track, state);
  const songs = page.self && key !== 'playlists' ? items : page.tracks;
  const blocked = songs.filter(restricted).length;
  const playable = songs.length > blocked;
  const button = (action, caption, glyph) => `<button type="button" class="mp-primary" data-music-page="${action}" ${unavailable ? 'disabled' : ''}>${icon(glyph)}${caption}</button>`;
  const play = (artist || album) && solo && playable
    ? button('play', blocked || page.truncated ? '播放可用歌曲' : artist ? '播放热门歌曲' : '播放整张专辑', 'play') : '';
  const albumYear = page.tracks.find(track => track.releaseYear)?.releaseYear;
  const seconds = page.tracks.reduce((sum, track) => sum + (track.duration || 0), 0);
  const listening = page.seconds >= 3600 ? (page.seconds / 3600).toFixed(1) + ' 小时' : Math.floor((page.seconds || 0) / 60) + ' 分钟';
  const facts = page.self ? [`听歌 ${listening}`, `喜欢 ${page.liked.length} 首`]
    : page.view === 'user' ? [state.roomName, '一起听']
    : artist ? [source, `${page.tracks.length} 首热门歌曲`, page.albums?.length && `${page.albums.length} 张专辑`]
    : [source, albumYear && albumYear + ' 年', `${songs.length} 首`, seconds && Math.ceil(seconds / 60) + ' 分钟'];
  const cover = page.cover || (album && page.tracks.find(track => track.cover)?.cover);
  const art = page.view === 'user' ? portrait(page, esc) : image(cover) || icon(artist ? 'artist' : 'record');
  const extra = page.self ? button('report', '听歌报告', 'playlist') : play;
  const nav = tabs.map(([id,name,rows]) => `<button data-music-page="section" data-id="${id}" aria-pressed="${id === key}">${name}<span>${rows.length}</span></button>`).join('');
  const grid = key === 'albums' || key === 'playlists';
  const tile = item => {
    const title = item.title || item.name || '未命名歌单';
    const cover = item.cover || item.tracks?.find(t => t.cover)?.cover;
    return `<button class="mp-tile" data-music-page="${key === 'albums' ? 'album' : 'playlist'}" data-id="${esc(item.id)}"${key === 'albums' && item.platform ? ` data-platform="${esc(item.platform)}"` : ''}>
      <span class="mp-tile-art">${image(cover) || icon(key === 'albums' ? 'record' : 'playlist')}</span>
      <strong>${esc(title)}</strong>${item.tracks ? `<small>${item.tracks.length} 首</small>` : ''}</button>`;
  };
  const row = (track, index) => {
    const locked = restricted(track);
    const findVersion = versions && soloKugouLookup(track, state);
    const id = esc(track.id);
    const current = track.id === state.currentId;
    const queued = !solo && roomTrackAdded(state,track.id);
    const title = esc(track.title);
    const artistLink = page.view === 'user' && track.artist && canBrowseCatalog(track,state)
      ? `<button class="mp-album-link" data-music-page="artist" data-track="${id}">${esc(track.artist)}${icon('next')}</button>` : '';
    const link = artist && track.albumId && track.album
      ? `<button class="mp-album-link" data-music-page="album" data-id="${esc(track.albumId)}" data-platform="${esc(track.platform)}">${esc(track.album)}${icon('next')}</button>` : '';
    const action = solo ? 'play' : 'queue';
    const actionLabel = solo ? '播放' : queued ? current ? '正在播放' : '已点歌' : '点这首';
    return `<li class="mp-song" ${current ? 'aria-current="true"' : ''}>
      <span class="mp-index">${String(index+1).padStart(2,'0')}</span>
      ${album ? '' : `<span class="mp-thumb">${image(track.cover, track.id) || icon('record')}</span>`}
      <div class="mp-meta"><strong class="track-vip-title"><bdi>${title}</bdi>${trackVipBadge(track)}</strong>
        <div>${link || artistLink || `<span>${esc(track.artist)}</span>`}</div></div>
      <time>${track.duration ? clock(track.duration) : ''}</time>
      ${findVersion ? `<button class="mp-action" data-music-page="versions" data-id="${id}" ${unavailable ? 'disabled' : ''}>找同版</button>` : ''}
      ${locked ? `<a class="mp-action" href="${esc(kugouSongURL(track.sourceId))}" target="_blank" rel="noopener noreferrer">原曲页 ↗</a>`
        : `<button class="mp-action" data-music-page="${action}" data-id="${id}" aria-label="${actionLabel}：${title}" ${unavailable || queued ? 'disabled' : ''}>
          ${solo ? icon('play') : actionLabel}</button>`}
      </li>`;
  };
  return `<section class="mp-hero mp-${page.view}">
    <div class="mp-portrait" aria-hidden="true">${art}</div>
    <div class="mp-copy"><h3><bdi>${esc(page.title)}</bdi>${page.view === 'user' ? memberVipBadges(page.member) : ''}</h3>
      ${album ? `<div class="mp-credits">${albumCredits(page,esc)}</div>` : ''}
      <div class="mp-facts">${facts.filter(Boolean).map(value=>`<span>${esc(value)}</span>`).join('')}</div>
      ${extra || ''}
    </div>
    </section>
    <section class="mp-body" aria-label="${label}">
      <div class="mp-sections">
        ${tabs.length > 1 ? `<nav aria-label="查看内容">${nav}</nav>` : `<h3>${label}<small>${items.length}</small></h3>`}
        ${!grid && items.length > 6 ? `<label class="mp-find">${icon('search')}<input type="search" data-mp-filter aria-label="搜索当前列表" placeholder="搜索歌曲"></label>` : ''}
      </div>
      ${blocked ? `<p class="form-hint">${blocked} 首仅提供曲目信息，播放时将跳过。</p>` : ''}
      ${page.truncated ? '<p class="form-hint">平台仅返回了部分歌曲。</p>' : ''}
      ${items.length ? (grid ? `<div class="mp-grid">${items.map(tile).join('')}</div>`
        : `<ol class="mp-songs">${items.map(row).join('')}</ol><p class="mp-empty" hidden>没有匹配的歌曲</p>`)
        : `<p class="mp-empty">${({history:'还没有播放记录',favorites:'还没有喜欢的歌曲',playlists:'还没有歌单',albums:'暂时没有可查看的专辑'})[key] || (page.view === 'user' ? '还没有在房间点歌' : '暂时没有可列出的歌曲')}</p>`}
    </section>`;
}
