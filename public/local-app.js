import { BilibiliLibrary } from './bilibili-library.js';
import { appPath, appURL } from './app-path.js';
import { catalogSource, catalogTrackLabel, roomKugouRequest } from './catalog-sources.js';
import { RoomClient, clearSessionVolume, CATALOG, apiRequest, formatTime, playlistImportSummary, libraryPlaylists, canRefreshPlaylist, PLAYLIST_REFRESH_FALLBACK } from './room-client.js';
import { AudioPlayer } from './audio-player.js';
import { LyricsPage } from './lyrics-page.js';
import { createPlaybackSettingsScreen } from './playback-effects.js';
import { memberVipBadges, renderTrackVip, trackVipBadge } from './vip-badges.js';
import { roomPreparationLabel, toggleRoomPlayback } from './playback-actions.js';
import { renderPlaylistImportStatus } from './playlist-import-status.js';
import { ensureUsageConsent, hasAcceptedUsage, showUsageConsent, revokeUsageConsent, watchUsageConsent } from './usage-consent.js';

const $ = selector => document.querySelector(selector);
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
let client = null;
let player = null;
let bilibiliLibrary = null;
let state = null;
let audioStatus = { state: 'idle' };
let seeking = false;
let toastTimer;
let librarySignature = '';
let memberSignature = '';
let queueSignature = '';
let coverId;
let busyImport = false;
let entering = false;
let sessionVersion = 0;
let usageExiting = false;
const lyricsPage = new LyricsPage({
  getAudio: () => player?.audio,
  onPlay: () => $('#play-pause').click(),
  onUnlock: () => $('#unlock').click(),
  onSeek: position => client && run(null, () => client.seek(position)),
  onVolume: volume => client?.setVolume(volume),
  onNext: () => $('#vote-skip').click(),
  fetchLyrics: (id, signal) => apiRequest(`/api/lyrics?trackId=${encodeURIComponent(id)}`, { signal }),
});
function updateLyrics() {
  if (!state) return;
  lyricsPage.update({
    track: state.current || trackById(state.currentId), elapsed: state.elapsed,
    user: state.user,
    userColor: state.members.find(member => member.id === state.user?.username)?.color,
    playing: state.playing, volume: state.muted ? 0 : state.volume,
    showVolumeSlider: state.showVolumeSlider,
    preparationLabel: roomPreparationLabel(state),
    connected: state.connected, canSkip: Boolean(state.queue.length) && !state.votes?.includes(state.user?.username),
    members: state.members.length, status: audioStatus,
    localAudio: player ? { trackId: player.getStatus().currentId, currentTime: player.currentTime, readyState: player.audio.readyState, paused: player.audio.paused, error: Boolean(player.audio.error) } : null,
  });
}

function toast(message) {
  if (!message) return;
  $('#toast').textContent = message;
  $('#toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('#toast').hidden = true; }, 6500);
}
function report(error) {
  toast(error?.message || '操作没有完成，请稍后再试。');
  if (error?.status === 401) showIdentities();
}
async function run(button, operation) {
  if (button?.disabled) return;
  if (button) button.disabled = true;
  try { await operation(); }
  catch (error) { report(error); }
  finally { if (button?.isConnected) button.disabled = false; if (state) updateControls(); }
}
function trackById(id) { return CATALOG.find(track => track.id === id); }
function platformName(platform) { return ({ netease: '网易云音乐', qq: 'QQ 音乐', kugou: '酷狗音乐', bodian: '波点音乐', bilibili: 'B 站' })[platform] || '平台音源'; }
function safeCover(value) {
  if (typeof value !== 'string' || !value.trim()) return '';
  try { const source = value.startsWith('/assets/') ? appPath(value) : value; const url = new URL(source, appURL('')); return ['https:', 'http:'].includes(url.protocol) ? url.href : ''; }
  catch { return ''; }
}
function setConnection(connected, label) {
  $('#connection').className = `connection ${connected ? 'online' : 'offline'}`;
  $('#connection').textContent = label || (connected ? '已连接共享房间' : '连接中断，正在重连…');
}
function updateControls() {
  if (!state) return;
  const hasTrack = Boolean(state.currentId);
  const preparationLabel = roomPreparationLabel(state);
  $('#play-pause').disabled = !hasTrack || !state.connected || Boolean(preparationLabel);
  $('#play-pause').setAttribute('aria-label', preparationLabel || (state.playing ? '暂停所有设备' : '播放所有设备'));
  $('#play-symbol').textContent = state.playing && !preparationLabel ? 'Ⅱ' : '▶';
  $('#unlock').disabled = !hasTrack || Boolean(preparationLabel);
  $('#unlock').textContent = audioStatus.state === 'error' ? '重试本机收听' : audioStatus.state === 'playing' ? '重新对齐' : '开始收听';
  $('#progress').disabled = !hasTrack || !state.connected || Boolean(preparationLabel) || !(state.current?.duration > 0);
  const voted = state.votes?.includes(state.user?.username);
  $('#vote-skip').disabled = !state.connected || !state.queue.length || voted;
  $('#vote-skip').textContent = voted ? '已投票' : '投票切歌';
  $('#vote-count').textContent = state.queue.length ? `${state.votes?.length || 0} / ${state.threshold} 票 · 多数听众同意后切歌` : '先点一首下一首，再来投票';
}
function renderAudioStatus() {
  const labels = { idle: '等待添加歌曲', loading: '本机正在加载音源…', ready: '音源已就绪', paused: '本机已暂停', blocked: '点击「开始收听」，允许这台设备播放', playing: '本机正在播放', error: '这首歌暂时无法在本机完整播放' };
  const preparationLabel = state ? roomPreparationLabel(state) : '';
  $('#audio-status').textContent = preparationLabel || audioStatus.message || labels[audioStatus.state] || '等待音源就绪';
  $('#audio-status').dataset.error = String(!preparationLabel && audioStatus.state === 'error');
  $('#weak-network').checked = audioStatus.weakNetwork === true;
  $('#song-kind').textContent = !state?.current ? '等一首好歌' : audioStatus.kind === 'full' ? '完整音源 · 同步收听' : audioStatus.state === 'error' ? '音源暂不可用' : '共享房间选曲';
  if (state) updateControls();
  updateLyrics();
}
function paintRange(input) {
  input.style.setProperty('--fill', (input.valueAsNumber / Number(input.max) * 100) + '%');
}

function render(next) {
  state = next;
  if (!state.user) return;
  $('#room-name').textContent = state.roomName;
  $('#current-user').textContent = state.user.username;
  setConnection(state.connected);
  document.title = `同频 · ${state.roomName}`;
  const track = trackById(state.currentId) || state.current;
  renderTrackVip($('#song-vip'), track);
  $('#song-platform').textContent = track ? platformName(track.platform) : '网易云 · QQ 音乐 · 酷狗音乐';
  if (coverId !== state.currentId) {
    coverId = state.currentId;
    $('#song-title').textContent = track?.title || '房间还很安静';
    $('#song-artist').textContent = track?.artist || '从你的公开歌单里，选一首分享给大家。';
    $('#song-album').textContent = track?.album ? `专辑 · ${track.album}` : '';
    $('#song-requester').textContent = track?.requestedBy ? `${track.requestedBy} 点的歌` : '';
    const url = safeCover(track?.cover);
    $('#cover').hidden = !url;
    $('#empty-cover').hidden = Boolean(url);
    if (url) { $('#cover').src = url; $('#cover').alt = `${track?.title || '当前歌曲'} 专辑封面`; }
    else { $('#cover').removeAttribute('src'); $('#cover').alt = ''; }
  }
  if (!seeking) {
    $('#progress').max = track?.duration || 1;
    $('#progress').value = state.expectedPosition || 0;
    paintRange($('#progress'));
    $('#elapsed').textContent = formatTime(state.expectedPosition);
  }
  $('#duration').textContent = formatTime(track?.duration);
  const volume = $('#volume');
  volume.labels[0].hidden = !state.showVolumeSlider;
  if (document.activeElement !== volume) volume.value = Math.round(state.volume * 100);
  paintRange(volume);
  $('#progress').setAttribute('aria-valuetext', `${formatTime($('#progress').value)}，共 ${formatTime(track?.duration)}`);
  const actual = player?.currentTime;
  $('#drift').textContent = audioStatus.state === 'playing' && Number.isFinite(actual) ? `本机偏差 ${Math.round((actual - (state.expectedPosition || 0)) * 1000)} ms` : '';
  const members = JSON.stringify([state.members, state.connected]);
  if (members !== memberSignature) {
    memberSignature = members;
    $('#member-count').textContent = `${state.members.length} 人`;
    $('#members-list').innerHTML = state.members.length ? state.members.map(member => `<div class="member"><span class="avatar">${esc(member.initials || member.name?.[0] || '听')}</span><span>${esc(member.name)}${member.id === state.user.username ? '<small class="you">你</small>' : ''}${state.connected ? memberVipBadges(member) : ''}</span><span class="dot" aria-label="在线"></span></div>`).join('') : '<p class="empty-state">正在确认在线听众…</p>';
  }
  const queueKey = JSON.stringify([state.queue, state.connected, CATALOG.filter(track => state.queue.includes(track.id))]);
  if (queueKey !== queueSignature) {
    queueSignature = queueKey;
    $('#queue-count').textContent = `${state.queue.length} 首`;
    $('#queue-list').innerHTML = state.queue.length ? state.queue.map((id, index) => {
      const track = trackById(id);
      return `<li class="queued-song"><span class="queue-number">${String(index + 1).padStart(2, '0')}</span><span class="row-copy"><strong>${esc(track?.title || id)} ${trackVipBadge(track)}</strong><small><span class="source-tag">${esc(platformName(track?.platform))}</span>${esc(track?.artist || '')} · ${esc(track?.requestedBy || '朋友')} 点播</small></span><button class="remove-button" data-remove="${esc(id)}" aria-label="移除 ${esc(track?.title || id)}" ${state.connected ? '' : 'disabled'}>×</button></li>`;
    }).join('') : '<li class="empty-state">下一首，等你来点。</li>';
  }
  renderLibrary();
  renderPlaylistImportStatus($('#playlist-import-status'), state.playlistImports);
  renderAudioStatus();
}
function renderLibrary() {
  if (!state) return;
  const playlists = libraryPlaylists(state);
  const selected = $('#playlist-select').value;
  const optionKey = JSON.stringify(playlists.map(playlist => [playlist.id, playlist.name, playlist.platform]));
  if ($('#playlist-select').dataset.signature !== optionKey) {
    $('#playlist-select').dataset.signature = optionKey;
    $('#playlist-select').innerHTML = '<option value="">全部平台 / 歌单</option>' + playlists.map(playlist => `<option value="${esc(playlist.id)}">${playlist.platform === 'custom' ? '自建歌单' : esc(platformName(playlist.platform))} · ${esc(playlist.name)}</option>`).join('');
    if (playlists.some(playlist => playlist.id === selected)) $('#playlist-select').value = selected;
  }
  const activePlaylist = playlists.find(playlist => playlist.id === $('#playlist-select').value);
  const toggle = $('#playlist-refresh-option');
  toggle.hidden = !canRefreshPlaylist(activePlaylist);
  toggle.disabled = !state.connected;
  toggle.setAttribute('aria-pressed', String(activePlaylist?.refreshOnOpen === true));
  const opening = Boolean(activePlaylist && state.view === `playlist:${activePlaylist.id}` && state.playlistOpening);
  const notice = $('#playlist-refresh-notice');
  const message = activePlaylist && state.view === `playlist:${activePlaylist.id}` && state.playlistOpenFailed ? PLAYLIST_REFRESH_FALLBACK : '';
  notice.textContent = message;
  notice.hidden = !message;
  $('#library-count').hidden = opening;
  $('#library-list').setAttribute('aria-busy', String(opening));
  if (opening) {
    if (librarySignature !== 'opening') $('#library-list').innerHTML = '<div class="playlist-opening" role="status"><span class="playlist-spinner" aria-hidden="true"></span>正在更新歌单…</div>';
    librarySignature = 'opening';
    return;
  }
  const query = $('#song-search').value.trim().toLocaleLowerCase();
  const tracks = [...new Map(playlists.filter(playlist => !$('#playlist-select').value || playlist.id === $('#playlist-select').value).flatMap(playlist => playlist.tracks || []).map(track => [track.id, track])).values()].filter(track => `${track.title} ${track.artist} ${track.album}`.toLocaleLowerCase().includes(query));
  $('#library-count').textContent = `${tracks.length} 首`;
  const key = JSON.stringify([tracks, state.currentId, state.current?.vip, state.queue, state.queueVip, state.connected, state.playbackScope, state.sourceSharing?.kugou?.active]);
  if (key === librarySignature) return;
  librarySignature = key;
  $('#library-list').innerHTML = tracks.length ? tracks.map((track, index) => {
    const queued = state.currentId === track.id || state.queue.includes(track.id);
    const id = esc(track.id);
    const bilibili = track.platform === 'bilibili' ? `<button class="add-button" data-preview="${id}" aria-label="试听 ${esc(track.title)}">▷</button><button class="add-button" data-unlike="${id}" aria-label="取消收藏 ${esc(track.title)}">♥</button>` : '';
    const origin = catalogTrackLabel(track, state);
    const restricted = track.catalogOnly === true && !roomKugouRequest(track, state);
    const original = restricted && catalogSource(track.platform)?.link(track.sourceId);
    const action = restricted
      ? original ? `<a class="original-track" href="${esc(original)}" target="_blank" rel="noopener noreferrer" aria-label="打开${esc(track.title)}的原曲页">原曲页 ↗</a>` : ''
      : `<button class="add-button" data-add="${id}" aria-label="${queued ? '已加入' : '加入房间'} ${esc(track.title)}" ${queued || !state.connected ? 'disabled' : ''}>${queued ? '✓' : '+'}</button>`;
    return `<div class="library-song"><span class="song-number">${String(index + 1).padStart(2, '0')}</span><span class="row-copy"><strong>${esc(track.title)} ${trackVipBadge(trackById(track.id) || track)}</strong><small><span class="source-tag">${esc(platformName(track.platform))}</span>${origin ? origin + ' · ' : ''}${esc(track.artist)}${track.album ? ` · ${esc(track.album)}` : ''}</small></span><span class="track-duration">${formatTime(track.duration)}</span>${bilibili}${action}</div>`;
  }).join('') : `<p class="empty-state">${query ? '没有找到匹配的歌曲。' : state.playlists.length || $('#playlist-select').value ? '这个歌单还没有可用歌曲。' : '先导入一个公开歌单，再把喜欢的歌加入房间。'}</p>`;
}
function leaveRoom() {
  bilibiliLibrary?.destroy();
  bilibiliLibrary = null;
  if (lyricsPage.dialog.open) lyricsPage.close();
  lyricsPage.update({});
  client?.disconnect();
  player?.destroy();
  $('#tongpin-audio')?.remove();
  client = null;
  player = null;
  state = null;
  audioStatus = { state: 'idle' };
  coverId = undefined;
  queueSignature = memberSignature = librarySignature = '';
  $('#room-panel').hidden = true;
  $('#sign-out').hidden = true;
}
async function enterRoom() {
  if (entering || usageExiting || !hasAcceptedUsage()) return;
  entering = true;
  const version = ++sessionVersion;
  try {
    leaveRoom();
    const currentClient = new RoomClient({ onError: report, syncListeningStats: true });
    client = currentClient;
    currentClient.subscribe(render);
    await currentClient.connect();
    if (version !== sessionVersion || client !== currentClient || usageExiting || !hasAcceptedUsage()) {
      currentClient.disconnect();
      return;
    }
    player = new AudioPlayer(currentClient, {
      onStatus: status => { audioStatus = status; renderAudioStatus(); },
      onError: error => toast(error.message),
      onBlocked: () => renderAudioStatus(),
    });
    audioStatus = player.getStatus();
    player.audio.id = 'tongpin-audio';
    player.audio.hidden = true;
    player.audio.setAttribute('aria-hidden', 'true');
    document.body.append(player.audio);
    $('#identity-panel').hidden = true;
    $('#room-panel').hidden = false;
    $('#sign-out').hidden = false;
    render(currentClient.getState());
    void currentClient.watchPlaylistImports();
  } catch (error) {
    if (version !== sessionVersion) return;
    leaveRoom();
    $('#identity-panel').hidden = false;
    $('#boot-message').textContent = error.message || '暂时无法进入房间。';
    setConnection(false, '尚未进入房间');
    const session = await apiRequest('/api/session').catch(() => null);
    if (version !== sessionVersion) return;
    if (session) fillIdentities(session.whitelist);
    else fillIdentities([], '无法读取身份');
    $('#retry-identities').hidden = false;
  } finally { entering = false; }
}
function fillIdentities(names = [], emptyLabel = '还没有可用身份') {
  const identity = $('#identity');
  const previous = identity.value;
  identity.replaceChildren(...(names.length ? names.map(name => new Option(name, name)) : [new Option(emptyLabel, '')]));
  if (names.includes(previous)) identity.value = previous;
  identity.disabled = !names.length;
  $('#identity-form button').disabled = identity.disabled;
}
function identityLoadFailed(error) {
  fillIdentities([], '无法读取身份');
  $('#boot-message').textContent = `${error.message} 请确认本地房间服务仍在运行。`;
  $('#retry-identities').hidden = false;
}
async function showIdentities() {
  if (usageExiting) return;
  clearSessionVolume();
  const version = ++sessionVersion;
  const previous = $('#identity').value;
  leaveRoom();
  $('#identity-panel').hidden = false;
  $('#boot-message').textContent = '';
  $('#retry-identities').hidden = true;
  fillIdentities([], '正在读取身份…');
  setConnection(false, '正在读取身份…');
  try {
    const session = await apiRequest('/api/session');
    if (version !== sessionVersion) return;
    fillIdentities(session.whitelist);
    if (session.whitelist?.includes(previous)) $('#identity').value = previous;
    setConnection(false, $('#identity').disabled ? '没有可用身份' : '请选择身份');
    if (!$('#identity').disabled) $('#identity').focus();
  } catch (error) {
    if (version !== sessionVersion) return;
    setConnection(false, '服务暂时不可用');
    identityLoadFailed(error);
  }
}
$('#identity-form').addEventListener('submit', event => {
  event.preventDefault();
  const button = $('#identity-form button');
  if (button.disabled) return;
  button.disabled = true;
  $('#boot-message').textContent = '';
  $('#retry-identities').hidden = true;
  void apiRequest('/api/login', { method: 'POST', body: { username: $('#identity').value } })
    .then(async () => {
      clearSessionVolume();
      await enterRoom();
      if (!$('#room-panel').hidden) $('#room-name').focus();
    })
    .catch(error => { $('#boot-message').textContent = error.message || '暂时无法进入房间。请重新选择身份后重试。'; })
    .finally(() => { button.disabled = $('#identity').disabled; });
});
$('#sign-out').addEventListener('click', () => run($('#sign-out'), async () => {
  await apiRequest('/api/logout', { method: 'POST', body: {} });
  await showIdentities();
}));
$('#play-pause').addEventListener('click', () => {
  if (!client || !state?.connected) return;
  const currentClient = client;
  const currentPlayer = player;
  run($('#play-pause'), async () => {
    const result = await toggleRoomPlayback(currentClient, currentPlayer);
    if (!result.ready && result.message) toast(result.message);
    return result;
  });
});
$('#unlock').addEventListener('click', () => {
  const currentClient = client;
  const attempt = player?.unlock();
  Promise.resolve(attempt).then(() => currentClient?.tick()).catch(report);
});
$('#progress').addEventListener('input', () => {
  seeking = true;
  paintRange($('#progress'));
  $('#elapsed').textContent = formatTime($('#progress').value);
});
$('#progress').addEventListener('change', () => {
  const position = Number($('#progress').value);
  seeking = false;
  if (client) run(null, () => client.seek(position));
});
$('#progress').addEventListener('pointercancel', () => { seeking = false; if (state) render(state); });
$('#volume').addEventListener('input', event => {
  paintRange(event.target);
  client?.setVolume(event.target.valueAsNumber / 100);
});
$('#weak-network').addEventListener('change', event => player?.setWeakNetwork(event.target.checked));
$('#vote-skip').addEventListener('click', () => run($('#vote-skip'), () => client.voteSkip()));
$('#queue-list').addEventListener('click', event => {
  const button = event.target.closest('button[data-remove]');
  if (button && client) run(button, () => client.removeTrack(button.dataset.remove));
});
$('#library-list').addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button || !client) return;
  const { add, preview, unlike } = button.dataset;
  if (add) run(button, () => client.addTrack(add));
  if (unlike) run(button, () => client.toggleLike(unlike));
  if (preview) openBilibiliTool('preview', trackById(preview));
});
$('#playlist-select').addEventListener('change', event => {
  const id = event.currentTarget.value;
  client?.setView(id ? `playlist:${id}` : 'queue', { openPlaylist: true });
});
$('#playlist-refresh-option').addEventListener('click', () => {
  const playlist = state?.playlists.find(item => item.id === $('#playlist-select').value);
  if (canRefreshPlaylist(playlist)) run($('#playlist-refresh-option'), () => client.setPlaylistRefresh(playlist.id, !playlist.refreshOnOpen));
});
function openBilibiliTool(mode, track) {
  if (!client?.getState().user) return;
  bilibiliLibrary?.destroy();
  bilibiliLibrary = new BilibiliLibrary(client, { mode, track });
}
$('.local-bilibili-tools').addEventListener('click', event => {
  const button = event.target.closest('button[data-bili-tool]');
  if (button) openBilibiliTool(button.dataset.biliTool);
});
$('#song-search').addEventListener('input', renderLibrary);
$('#import-form').addEventListener('submit', event => {
  event.preventDefault();
  if (!client || busyImport) return;
  const url = $('#playlist-url').value.trim();
  if (!url) return;
  // Use the same server-side share-text parser as the main import dialog.
  busyImport = true;
  const currentClient = client;
  run($('#import-button'), async () => {
    $('#import-button').textContent = '正在提交…';
    try {
      const { job, playlist } = await currentClient.submitPlaylistImport(url, { refreshOnOpen: event.target.elements.refreshOnOpen.checked });
      if (currentClient !== client) return;
      $('#playlist-url').value = '';
      if (playlist) toast(`已导入 ${playlist.tracks.length} 首歌曲${playlist.partial ? '，部分曲目未能读取' : ''}。`);
      else if (job.status === 'queued' || job.status === 'running') toast('已提交，关闭页面也会继续导入。');
      else toast(playlistImportSummary([job]));
    } finally {
      busyImport = false;
      $('#import-button').textContent = '导入歌单';
    }
  });
});
$('#cover').addEventListener('error', () => { $('#cover').hidden = true; $('#empty-cover').hidden = false; });
$('#open-lyrics').addEventListener('click', () => lyricsPage.open());
const playbackSettingsScreen = createPlaybackSettingsScreen($('#playback-settings-screen'), { rootBackLabel: '返回' });
$('#open-playback-page').addEventListener('click', playbackSettingsScreen.open);
addEventListener('tongpin:session-expired', showIdentities);
setInterval(() => client?.tick(), 500);
async function boot({ retry = false } = {}) {
  const version = sessionVersion;
  if (retry) {
    $('#retry-identities').disabled = true;
    $('#boot-message').textContent = '正在重新连接…';
    fillIdentities([], '正在读取身份…');
    setConnection(false, '正在读取身份…');
  }
  try {
    const session = await apiRequest('/api/session');
    if (version !== sessionVersion) return;
    if (session.passwordAuth) {
      location.replace(appPath('music.html'));
      return;
    }
    fillIdentities(session.whitelist);
    $('#boot-message').textContent = '';
    $('#retry-identities').hidden = true;
    if (session.user) await enterRoom();
    else {
      clearSessionVolume();
      setConnection(false, $('#identity').disabled ? '没有可用身份' : '请选择身份');
      if (retry && !$('#identity').disabled) $('#identity').focus();
    }
  } catch (error) {
    if (version !== sessionVersion) return;
    setConnection(false, '服务暂时不可用');
    identityLoadFailed(error);
  } finally { $('#retry-identities').disabled = false; }
}
function stopForUsageExit() {
  usageExiting = true;
  clearSessionVolume();
  ++sessionVersion;
  leaveRoom();
}
$('#usage-details').addEventListener('click', () => showUsageConsent({ review: true }));
$('#usage-revoke').addEventListener('click', () => revokeUsageConsent({ beforeExit: stopForUsageExit }));
$('#retry-identities').addEventListener('click', () => void boot({ retry: true }));
watchUsageConsent({ beforeExit: stopForUsageExit });
if (await ensureUsageConsent({ beforeExit: stopForUsageExit })) await boot();
