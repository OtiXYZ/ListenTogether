import { createRoomReactions } from './room-reactions.js';
import { mountPlaylistRepair } from './playlist-repair.js';
import { openSourcePreferences } from './source-preferences-ui.js';
import { syncAudioChoice } from './audio-choice.js';
import { equalizerPanel, bindEqualizer } from './player-eq-panel.js';
import { createLocalMusic } from './local-music.js';
import { DesktopWidget } from './desktop-widget.js';
import { openKugouLibrary } from './kugou-library.js';
import { catalogSource, catalogTrackLabel, kugouLinkHash, roomKugouRequest } from './catalog-sources.js';
import { isRandomRoom, roomRequestIds, roomTrackAdded, roomCanAdvance, roomPlaybackSettings } from './room-playback.js';
import { BilibiliLibrary } from './bilibili-library.js';
import { readRoomInvite, inviteLink, inviteAppIntent } from './room-invite.js';
import { APP_BASE, appPath, appURL } from './app-path.js';
import { RoomClient, soloDeviceId, clearSessionVolume, CATALOG, MEMBERS, formatTime, formatRoomActivityTime, apiRequest, playlistImportSummary, libraryPlaylists, canRefreshPlaylist } from './room-client.js';
import { detailsBody, watchDetails } from './playback-details.js';
import { crossfadeChoices } from './smart-crossfade.js';
import { AudioPlayer, formatAudioQuality, updateAudioQualitySelect, audioQualityExplanation } from './audio-player.js';
import { ANDROID_DOWNLOAD_URL, MobileShell, TONGPIN_VERSION, settingsSwitch } from './mobile-shell.js';
import { backDialogCard, clearSlide, dismissDialog, openSlidingDialog, switchDialogCard } from './dialog-slide.js';
import { openRecognition } from './song-recognition.js';
import { attachRoomSearchSheet } from './room-search-sheet.js';
import { renderPlaylistImportStatus } from './playlist-import-status.js';
import { MAX_IMPORT_TRACKS, playlistDuplicateCandidates } from './playlist-organization.js';
import { mountSmartPlaylists } from './smart-playlists.js';
import { mountPlaylistOrganizer, playlistOrganizerMarkup } from './playlist-organizer.js';
import { DesktopLyrics, desktopLyricsLabel } from './desktop-lyrics.js';
import { LyricsPage } from './lyrics-page.js';
import { createPlaybackSettingsScreen } from './playback-effects.js';
import { PlatformAuth } from './platform-auth.js';
import { mountNotices } from './site-notices.js';
import { showUpdateReport } from './update-report.js';
import { queueWelcomeGuide, consumeWelcomeGuide, showWelcomeGuide } from './welcome-guide.js';
import { hasPlaybackFailure, playbackControl, protectPlaybackToggle, roomPreparationLabel, toggleRoomPlayback } from './playback-actions.js';
import { androidTransportStatus, WebMediaSession } from './media-session.js';
import { ABLoop } from './ab-loop.js';
import { ABLoopControls } from './ab-loop-controls.js';
import { SleepTimer, SLEEP_TIMER_MINUTES } from './sleep-timer.js';
import { neteaseArtworkPath as trackArtworkPath } from './track-artwork.js';
import { trackVipBadge } from './vip-badges.js';
import { ensureUsageConsent, hasAcceptedUsage, showUsageConsent, revokeUsageConsent, watchUsageConsent } from './usage-consent.js';
import { appearanceChange, fonts, initializeTheme, setFont, setTheme, themes } from './theme.js';
import { homeMusicSections, roomSharingNotice } from './listening-home.js';
import { RecentListening } from './recent-listening.js';
import { applyHomeCoverContrast, applyHomeFeaturePalette, refreshHomeCoverContrast } from './home-cover-contrast.js';
import { MusicPagePanel, catalogTypes, kugouTypes, kugouDiscoveryRows } from './music-page-ui.js';
import { canBrowseCatalog } from './music-detail.js';
import { SoloRadio } from './solo-radio.js';
import { DuoSpace } from './duo-space.js';
import { ListeningReportsPanel } from './listening-reports.js';
import { RoomRecapsPanel } from './room-recaps-ui.js';
import { RoomPlaylistsPanel } from './room-playlists-ui.js';
import { availableAlternatives, groupSongVersions, sameRecording, soloKugouLookup } from './song-versions.js';
import { discoveryFeedback } from './discovery-feedback.js';

initializeTheme();
document.addEventListener(appearanceChange, () => {
  const picker = document.querySelector('#info-dialog[open] .theme-appearance-picker');
  if (!picker) return;
  picker.querySelector(`[name="tongpin-theme"][value="${document.documentElement.dataset.theme}"]`).checked = true;
  picker.querySelector(`[name="tongpin-font"][value="${document.documentElement.dataset.font}"]`).checked = true;
});

const androidShell = document.documentElement.hasAttribute('data-tongpin-android');
const iosShell = document.documentElement.hasAttribute('data-tongpin-ios');
const legacyAndroidUpdate = androidShell && !window.TongpinAndroidVersion;

const paths = {
  room:'<path d="M4 10a8 8 0 0 1 16 0v7a3 3 0 0 1-3 3h-1v-8h4M4 12h4v8H7a3 3 0 0 1-3-3z"/>',
  heart:'<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8Z"/>',
  clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  chevron:'<path d="m9 5 7 7-7 7"/>', settings:'<path d="m9.4 4 .6-2h4l.6 2 1.8 1 2-.5 2 3.5-1.4 1.5v2l1.4 1.5-2 3.5-2-.5-1.8 1-.6 2h-4l-.6-2-1.8-1-2 .5-2-3.5L5 11.5v-2L3.6 8l2-3.5 2 .5z" transform="translate(0 1)"/><circle cx="12" cy="11.5" r="3"/>',
  plus:'<path d="M12 5v14M5 12h14"/>', users:'<circle cx="9" cy="7" r="3"/><path d="M3 20v-3a6 6 0 0 1 12 0v3M17 4a3 3 0 0 1 0 6m2 10v-3a6 6 0 0 0-3-5"/>',
  play:'<path d="m8 5 11 7-11 7z"/>',pause:'<path d="M7 5h3v14H7zM14 5h3v14h-3z"/>',previous:'<path d="M5 5v14M19 5 8 12l11 7z"/>',next:'<path d="M19 5v14M5 5l11 7L5 19z"/>',
  volume:'<path d="m11 4-6 5H2v6h3l6 5zM15 8a6 6 0 0 1 0 8M18 4a11 11 0 0 1 0 16"/>',mute:'<path d="m11 4-6 5H2v6h3l6 5zM16 9l6 6m0-6-6 6"/>',
  check:'<path d="m5 12 4 4L19 6"/>',arrow:'<path d="M5 12h14m-5-5 5 5-5 5"/>',list:'<path d="M8 6h13M8 12h13M8 18h8M3 6h.01M3 12h.01M3 18h.01"/>',
  close:'<path d="m6 6 12 12M18 6 6 18"/>',search:'<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',music:'<path d="M9 18V5l12-2v13M9 9l12-2"/><ellipse cx="6" cy="18" rx="3" ry="3"/><ellipse cx="18" cy="16" rx="3" ry="3"/>',
  sparkles:'<path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5zM20 2v4m-2-2h4"/>',info:'<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10h.01"/>',
  import:'<path d="M12 3v12m-4-4 4 4 4-4M4 15v5h16v-5"/>',logout:'<path d="M9 4H4v16h5M10 12h11m-4-4 4 4-4 4"/>',link:'<path d="m9 15 6-6M8 16l-1 1a4 4 0 0 1-6-6l5-5a4 4 0 0 1 6 0m0 2 1-1a4 4 0 0 1 6 6l-5 5a4 4 0 0 1-6 0" transform="translate(1)"/>',trash:'<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/>',
  user:'<circle cx="12" cy="8" r="3.5"/><path d="M5 20v-1a7 7 0 0 1 14 0v1"/>',
  palette:'<path d="M12 3a9 9 0 1 0 0 18h1.5a1.5 1.5 0 0 0 1.1-2.5 1.5 1.5 0 0 1 1.1-2.5H17a4 4 0 0 0 4-4c0-5-4-9-9-9Z"/><path d="M7.5 12h.01M10 7.5h.01M15 7.5h.01M17.5 11.5h.01" stroke-width="2.5"/>',
  edit:'<path d="m14.5 5.5 4 4M5 19l4.5-1 10-10a2.8 2.8 0 0 0-4-4l-10 10L5 19z"/>',
  saveTrack:'<path d="M4 5h10M4 10h10M4 15h7m7-3v8m-4-4h8"/>',
};
const icon=(name,cls='')=>`<svg class="icon ${cls}" viewBox="0 0 24 24" aria-hidden="true">${paths[name]||paths.music}</svg>`;
const playbackSettingsScreen = createPlaybackSettingsScreen(document.querySelector('#playback-settings-screen'), {
  rootBackLabel: '返回设置',
});
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const brand='<span class="brand-mark" aria-hidden="true"></span>';
const platformName = platform => catalogSource(platform)?.name || ({ netease: '网易云音乐', qq: 'QQ 音乐', bilibili: 'B 站' })[platform] || '平台音源';
const platformShortName = platform => ({ kugou: '酷狗', bodian: '波点', netease: '网易云', qq: 'QQ', bilibili: 'B 站' })[platform] || '平台音源';
const platformMark = platform => ({ kugou: 'K', bodian: '波', netease: '云', qq: 'Q', bilibili: 'B' })[platform] || '♪';
const badge=p=>`<span class="platform-badge ${{ kugou: 'kugou', bodian: 'bodian', netease: 'netease', qq: 'qq', bilibili: 'bilibili' }[p] || ''}" title="${platformName(p)}" aria-label="来自${platformName(p)}"><i aria-hidden="true">${platformMark(p)}</i>${platformShortName(p)}</span>`;
const safeImage=url=>{const fallback=appPath('assets/favicon.svg');if(!url)return fallback;try{const source=String(url).startsWith('/assets/')?appPath(url):url;const u=new URL(source,appURL(''));return u.protocol==='https:'||u.origin===location.origin?esc(u.href):fallback;}catch{return fallback;}};
const $=s=>document.querySelector(s);
const trackById=id=>CATALOG.find(t=>t.id===id)||starterTracks.find(t=>t.id===id)||forYouTracks?.find(t=>t.id===id)||discovery.tracks.find(t=>t.id===id)||homeMusicTrack(id);
const neteaseArtworkPath=id=>trackArtworkPath(id,path=>store?.playbackPath(path)||path);
const homePath=location.pathname.endsWith('/music.html')?appPath('music.html'):APP_BASE;
let siteNotices;
let store=null,audio=null,state=null,unsubscribe=null,toastTimer;
let repairTask = null;
let audioStatus={state:'idle',kind:null},lastError='',lastErrorAt=0;
const busy=new Set();
const sourceSharingPlatforms = [['netease', '网易云'], ['qq', 'QQ 音乐'], ['bilibili', 'B 站'], ['kugou', '酷狗音乐']];
let localMusic=null;
let mobileShell=null,platformAuth=null,bilibiliLibrary=null;
let returningToLogin=false;
let passwordAuth=false;
let previewPasswordEntry = false;
let starterTracks=[], soloPlayIntent=null, pendingSoloSelection=null, roomInvite=null;
let recentListening;
const inviteCacheKey = 'tongpin.room-invite';
let pendingRoomInvite = readRoomInvite(new URL(location.href));
let inviteDialog = null;
let nativeInviteSequence = null;
let discovery={ tracks:[], loading:false, lastHidden:'' };
let forYouTracks=null, discoveryProfileKey='';
let discoveryTracks=null, discoveryPreference, discoveryUser, discoveryRequest, discoveryExpiresAt=0;
let discoveryMutedArtists=[];
let homeMusic={ feeds:{}, version:0 };
const DISCOVERY_FEEDBACK_KEY='tongpin-discovery-muted-artists:';
let pendingFeedback, feedbackRetryAt=0;
let usageExiting=false, connectingClient=null;
let searchSession=null;
let androidSearchReturn=null;
let versionSession=null;
const playerDevice = soloDeviceId();
let androidMediaState=null;
let androidBufferTimer=null;
let androidBufferExpired=false;
let androidMediaCommandPending=false;
let sleepTimer=null;
let abLoop=null;
function seekPlayback(position) {
  return abLoop ? abLoop.manualSeek(position) : store.seek(position);
}
if (iosShell) {
  window.TongpinIOSCanApplyWebUpdate=()=>{
    if (store || state || connectingClient || returningToLogin || usageExiting || $('dialog[open]')) return false;
    const login=$('#login-form');
    if (!login) return false;
    return [login,$('#register-form')].filter(Boolean).every(form=>
      !form.hasAttribute('data-user-editing') &&
      !form.querySelector('button[type="submit"]:disabled, .form-error:not(:empty)') &&
      [...form.querySelectorAll('input, textarea')].every(input=>input.value===''));
  };
  document.addEventListener('pointerdown',event=>{
    const form=event.target.closest('#login-form, #register-form');
    if (event.isTrusted && form) form.setAttribute('data-user-editing','');
  },true);
}
const lyricsPage=new LyricsPage({
  getAudio:()=>localMusic?.current ? localMusic.media : audio?.audio,
  onPlay:()=>localMusic?.current ? localMusic.handle('toggle') : playRoom({ fromControl: true }).catch(report),
  onUnlock:()=>audio?.unlock().catch(report),
  onSeek:position=>localMusic?.current ? localMusic.seek(position) : seekPlayback(position).catch(report),
  onVolume:volume=>store?.setVolume(volume),
  onNext:()=>localMusic?.current ? localMusic.handle('next') : voteRoom().catch(report),
  onPrevious:()=>localMusic?.current ? localMusic.handle('prev') : previousSoloTrack().catch(report),
  onQueue:()=>localMusic?.current ? localMusic.handle('show-queue') : mobileShell?.openQueue({ modal: true }),
  onLocalAction:(command,id)=>localMusic?.handle(command,id),
  onLocalRoomPause:()=>toggleLocalRoomPause().catch(report),
  onMusicPage: (view, catalogId) => {
    const track = state?.current;
    if (track) musicPage.open(store, catalogId ? { view, platform:track.platform, catalogId } : { view, trackId:track.id });
  },
  onDesktopLyrics:androidShell || iosShell || !desktopLyricsLabel ? undefined : () => desktopLyrics.open(),
  onABLoop:()=>abControls.open(),
  onSleepTimer:openSleepTimer,
  onVersions:openCurrentVersions,
  onDetails:openPlaybackDetails,
  onQuality:openQuality,
  onAccounts:openMusicAccounts,
  playbackPath:path=>store?.playbackPath(path) || path,
  onFeedback:()=>{
    lyricsPage.dialog.addEventListener('close', openFeedbackLocation, { once: true });
    lyricsPage.dismiss();
  },
});

const abControls = new ABLoopControls(lyricsPage);
const playbackPress = () => ({ client: store, state, status: audioStatus });
const desktopWidget = new DesktopWidget({
  read: playbackPress, icon, canSkip: canSkipTrack, onError: report, onInline: closeDialogs,
  commands: {
    play: () => playRoom({ fromControl: true }),
    previous: previousSoloTrack,
    next: voteRoom,
    local: toggleLocalRoomPause,
    like: id => store.toggleLike(id),
  },
});
window.addEventListener('pagehide', () => desktopWidget.close());
function playerPress() {
  const local = localMusic?.playback;
  return local ? {client:localMusic, state:local, status:local.status} : playbackPress();
}
protectPlaybackToggle(lyricsPage.dialog.querySelector('.lp-play'), () => !lyricsPage.preview && playerPress());
const desktopLyrics = new DesktopLyrics(lyricsPage);
lyricsPage.moreDialog.querySelector('[data-lp-more="desktop"] span').textContent = desktopLyricsLabel;
const inSharedRoom=()=>state?.playbackScope==='room';
const duoSpace = new DuoSpace({
  escape: esc, closeIcon: icon('close'), apiRequest, trackById,
  playback: () => ({ client: store, audio }),
  play: (id, duoId) => inSharedRoom() ? store.playDuoTrack(id, duoId) : playSoloTrack(id, null, null, duoId),
});
const listeningReportsPanel = new ListeningReportsPanel({ onDuoSpace: () => duoSpace.open(), escape: esc, chevron: icon('chevron'), closeIcon: icon('close') });
const roomRecapsPanel = new RoomRecapsPanel({ escape: esc, closeIcon: icon('close') });
const roomPlaylistsPanel = new RoomPlaylistsPanel({ escape: esc,
  renderClose: () => `<button class="icon-button" data-room-list="close" aria-label="关闭">${icon('close')}</button>`,
});
const musicPage = new MusicPagePanel({ escape: esc, getTrack: trackById,
  playLibrary: (view, id) => playSoloTrack(id, view),
  openPlaylist: id => mobileShell?.openMusicCollection('playlist', id),
  openReports: () => listeningReportsPanel.open(store),
  playPage: (pageId, id) => playSoloTrack(id, null, pageId),
  onCatalogVersions: track => openSongVersions(track, { fromPage: true }),
  renderClose: () => `<button class="icon-button" data-music-page="close" aria-label="关闭">${icon('close')}</button>`,
});
const soloRadio = new SoloRadio({
  canContinue: () => !localMusic?.hasLocalPlayback && sleepTimer?.getState().remainingMs !== 0,
  onUnavailable: () => notify('暂时没有新的相似歌曲。'),
});
function recommendations(snapshot) {
  const fallback = [...snapshot.liked.slice(0, 6).map(trackById), ...starterTracks,
    ...snapshot.playlists.flatMap(list=>list.tracks.slice(0, 2))].filter(Boolean);
  const rows = forYouTracks ?? [...new Map(fallback.map(track => [track.id, track])).values()];
  return discoveryPreference ? discoveryPreference.visible(rows.filter(allowedDiscoveryArtist), 12) : rows.slice(0, 12);
}

async function loadRecommendations(client) {
  try {
    const result=await apiRequest('/api/recommendations');
    if(client!==store)return;
    starterTracks=Array.isArray(result.tracks)?result.tracks:[];
    if (state && discoveryPreference && discoveryTracks===null) publishDiscovery(discovery.loading);
    else if (state) mobileShell?.update(state,audioStatus);
  } catch { /* The personal library and search remain available. */ }
  if(client===store) void loadDiscoveries();
}

function homeMusicTrack(id) {
  for (const feed of Object.values(homeMusic.feeds)) {
    const track=feed.tracks?.find(item=>item.id===id);
    if (track) return track;
  }
}

function updateHomeMusic() {
  homeMusic.version+=1;
  mobileShell?.update(state,audioStatus);
}

function storeHomeMusicResult(section, result, prior = {}) {
  const status=['ready','authorization-required','unavailable'].includes(result?.status) ? result.status : 'unavailable';
  homeMusic.feeds[section.id]={
    status, authorized:status!=='authorization-required' && (result?.authorized ?? prior.authorized ?? false),
    connected:result?.connected ?? prior.connected ?? false,
    tracks:status==='ready' && Array.isArray(result.tracks) ? result.tracks : [],
    expiresAt:Date.now() + (status==='ready' ? 5 * 60_000 : 45_000),
  };
  updateHomeMusic();
}

async function loadHomeMusic(id) {
  const client=store;
  if (!client || !state?.user || !state.connected || mobileShell?.tab!=='home' || document.hidden) return;
  const openedChart=mobileShell.activeHomeFeed==='chart' ? `${mobileShell.homeChartPlatform}-chart` : null;
  const sections=homeMusicSections.filter(section=>id ? section.id===id : section.kind!=='chart' || section.id===openedChart);
  await Promise.all(sections.map(async section=>{
    const prior=homeMusic.feeds[section.id] || {};
    if (prior.pending || (!id && prior.expiresAt>Date.now())) return;
    const request={ ...prior, pending:true };
    homeMusic.feeds[section.id]=request;
    if (prior.status==='unavailable') {
      request.status='loading';
      updateHomeMusic();
    }
    try {
      const result=await startupRequest(`/api/home-music?platform=${section.platform}&kind=${section.kind}`, {}, 12_000);
      if (client===store && homeMusic.feeds[section.id]===request) storeHomeMusicResult(section,result,prior);
    } catch {
      if (client===store && homeMusic.feeds[section.id]===request) storeHomeMusicResult(section,null,prior);
    }
  }));
}

function qqHomeAuthorizationChanged(result) {
  if (!store || !state?.user) return;
  const section=homeMusicSections.find(item=>item.id==='qq-daily');
  storeHomeMusicResult(section,result || { status:'authorization-required', authorized:false },homeMusic.feeds[section.id]);
}

document.addEventListener('visibilitychange', ()=>{
  if (!document.hidden) { void loadHomeMusic(); void loadDiscoveries(); }
  else discoveryRequest?.abort();
});

function resetDiscovery(username) {
  discoveryRequest?.abort();
  discoveryRequest=null;
  discoveryExpiresAt=0;
  discoveryTracks=null;
  forYouTracks=null;
  discoveryProfileKey='';
  discoveryUser=username;
  discoveryMutedArtists=[];
  let storage;
  if (username) {
    try {
      storage=globalThis.localStorage;
      const saved=JSON.parse(storage?.getItem(DISCOVERY_FEEDBACK_KEY+username) || '[]');
      if (Array.isArray(saved)) discoveryMutedArtists=saved.filter(artist=>typeof artist==='string');
    } catch { /* Feedback remains available in memory with storage disabled. */ }
  }
  discoveryPreference=username ? discoveryFeedback(storage,username) : null;
  discovery={ tracks:[], loading:false, lastHidden:discoveryPreference?.lastHidden || '' };
}

function allowedDiscoveryArtist(track) {
  const primary=track.artist?.split(/\s+[&/·]\s+|、/u)[0]?.trim();
  return !discoveryMutedArtists.includes(primary);
}

function publishDiscovery(loading=false) {
  const known=[...state.history.slice(0,20).map(trackById), ...state.liked.map(trackById)].filter(Boolean);
  const tracks=(discoveryTracks ?? starterTracks.map(track=>({ ...track, discoveryReason:'editorial' })))
    .filter(allowedDiscoveryArtist)
    .filter(track=>!known.some(item=>item.id===track.id || sameRecording(item,track)));
  discovery={
    tracks:discoveryPreference.visible(tracks),
    loading,
    lastHidden:discoveryPreference.lastHidden,
    lastHiddenShelf:discoveryPreference.lastHiddenShelf,
  };
  mobileShell?.update(state,audioStatus);
}

function discoveryCanLoad() {
  if (state?.connected===false || state?.recoveringSync || state?.scopeChanging) return false;
  const connection=navigator.connection;
  if (connection?.saveData || /2g$/.test(connection?.effectiveType || '')) return false;
  if (audioStatus.state==='loading' || audioStatus.pendingStart) return false;
  const media=audio?.audio;
  if (!audioStatus.weakNetwork || media?.paused!==false) return true;
  try {
    for (let index=0;index<media.buffered.length;index++) {
      if (media.buffered.start(index)<=media.currentTime && media.buffered.end(index)-media.currentTime>=8) return true;
    }
  } catch { /* Invalidated media buffers take priority over discovery. */ }
  return false;
}

async function loadDiscoveries() {
  const client=store;
  const username=state?.user?.username;
  if(!client || !username || mobileShell?.tab!=='home' || document.hidden) return;
  if(discoveryUser!==username) resetDiscovery(username);
  const profileKey=JSON.stringify([state.soloListenVersion, state.liked.slice(0, 48), state.history.slice(0, 12),
    state.playlists.map(list=>[list.id, list.updatedAt, list.tracks.length])]);
  if(profileKey!==discoveryProfileKey) {
    discoveryProfileKey=profileKey;
    discoveryExpiresAt=0;
    if(discoveryRequest) {
      discoveryRequest.abort();
      discoveryRequest=null;
      publishDiscovery();
    }
  }
  if(!discoveryRequest && Date.now()<discoveryExpiresAt) return;
  if(!discoveryCanLoad()) {
    discoveryRequest?.abort();
    if(!discovery.loading && !discovery.tracks.length && starterTracks.length) publishDiscovery();
    return;
  }
  if(discoveryRequest) return;
  const controller=new AbortController();
  discoveryRequest=controller;
  const timeout=setTimeout(()=>controller.abort(),6500);
  publishDiscovery(true);
  try {
    const result=await apiRequest('/api/recommendations?view=discover',{ signal:controller.signal });
    if(controller.signal.aborted || client!==store || discoveryRequest!==controller || state?.user?.username!==username) return;
    const tracks=Array.isArray(result.tracks) ? result.tracks : [];
    forYouTracks=Array.isArray(result.forYou) ? result.forYou : null;
    discoveryTracks=tracks.map(track=>({ ...track, discoveryReason:track.discoveryReason || 'editorial' }));
    discoveryExpiresAt=Date.now()+480_000;
  } catch {
    if(!controller.signal.aborted) discoveryExpiresAt=Date.now()+45_000;
  } finally {
    clearTimeout(timeout);
    if(client===store && discoveryRequest===controller && state?.user?.username===username) {
      discoveryRequest=null;
      if(discoveryExpiresAt<=Date.now()) discoveryExpiresAt=Date.now()+20_000;
      publishDiscovery();
    }
  }
}

function suppressDiscovery(id, shelf) {
  const track=discovery.tracks.find(item=>item.id===id) || recommendations(state).find(item=>item.id===id);
  if(!track || discoveryUser!==state?.user?.username) return;
  discoveryPreference.hide(track, shelf);
  publishDiscovery(discovery.loading);
}

function undoDiscovery() {
  if(!discoveryPreference || discoveryUser!==state?.user?.username) return;
  discoveryPreference.undo();
  publishDiscovery(discovery.loading);
}

function continuation(snapshot) {
  const elapsed=Number(snapshot.elapsed);
  return snapshot.playbackScope==='solo' && snapshot.current && !snapshot.playing && elapsed>0
    && (!snapshot.current.duration || elapsed<snapshot.current.duration-1)
    ? { track:snapshot.current, elapsed:Math.floor(elapsed) } : null;
}
function setResponsiveMode(){document.body.classList.toggle('compact-music-ui',innerWidth<=720||(innerWidth<=1000&&innerHeight<=500));}
setResponsiveMode();
addEventListener('resize',setResponsiveMode,{passive:true});
const fullscreenLike=document.createElement('button');
fullscreenLike.className='lp-like-current';fullscreenLike.dataset.action='like-current';fullscreenLike.setAttribute('aria-label','收藏当前歌曲');fullscreenLike.innerHTML=icon('heart');
lyricsPage.$('.lp-track').append(fullscreenLike);
const updateReactions=createRoomReactions(lyricsPage,(action,payload)=>store.sendRoomReaction(action,payload),icon);

function readAvatarProfile(){return state?.user?.avatar||null;}
function openAvatarEditor(){
  const current=readAvatarProfile();
  const selected=current?.color||MEMBERS.find(member=>member.id===state.user.username)?.color||'#d17952';
  const colors=[...new Set([selected,'#d17952','#728c78','#65839a','#bd7d85','#8a79a8','#c29a50','#4e8b87','#68706b'])];
  openDialog('info',`${dialogHeader('info','设置头像')}<div class="dialog-body avatar-editor"><div class="avatar-editor-preview" id="avatar-preview" style="background:${selected}">${current?.image?`<img src="${current.image}" alt="头像预览">`:esc(current?.text||[...state.user.username][0])}</div><div class="avatar-editor-tabs"><button type="button" class="button outline" data-avatar-mode="color">纯色文字</button><button type="button" class="button outline" data-avatar-mode="upload">上传图片</button></div><section data-avatar-panel="color"><label class="form-label" for="avatar-text">头像文字</label><input class="text-input" id="avatar-text" maxlength="2" value="${esc(current?.text||[...state.user.username].slice(0,2).join(''))}" placeholder="最多两个字"><div class="avatar-color-list">${colors.map(color=>`<button type="button" class="avatar-color${selected===color?' selected':''}" style="--avatar-swatch:${color}" data-avatar-color="${color}" aria-label="选择颜色 ${color}" aria-pressed="${selected===color}"></button>`).join('')}</div></section><section data-avatar-panel="upload" hidden><label class="form-label" for="avatar-file">选择图片</label><input class="text-input" id="avatar-file" type="file" accept="image/*"><p class="avatar-hint">选择 5 MB 以内图片，压缩后上传</p></section><p class="form-error" id="avatar-error" role="alert"></p><div class="settings-actions"><button type="button" class="button outline" data-action="reset-avatar">恢复默认</button><button type="button" class="button primary" data-action="save-avatar">保存头像</button></div></div>`, { slide: 'up' });
  if(current?.image)$('#avatar-preview').dataset.image=current.image;
}
function notify(message) {
  clearTimeout(toastTimer);
  const toast = $('#toast');
  const label = toast.querySelector(':scope > span') || toast.appendChild(document.createElement('span'));
  label.textContent = message;
  toast.classList.add('visible');
  toastTimer = setTimeout(() => toast.classList.remove('visible'), 3800);
}
function openRenameDialog(){openDialog('info',`${dialogHeader('info','修改名字')}<form class="dialog-body" id="rename-form"><p>新名字会成为你下次登录的名字。歌单、收藏和头像都会一起带过去。</p><label class="form-label" for="rename-name">新名字</label><input class="text-input" id="rename-name" maxlength="16" value="${esc(state.user.username)}" required/><p class="form-hint">每个账号 24 小时只能修改一次名字。</p><p class="form-error" id="rename-error" role="alert"></p><div class="settings-actions"><button type="button" class="button outline" data-action="close-dialog">取消</button><button type="submit" class="button primary">保存新名字</button></div></form>`, { slide: 'up' });const input=$('#rename-name');input?.focus();input?.select();}
function report(error){if(error?.status===401){returnToLogin();return;}const message=error?.message||'暂时没有连接上，请稍后重试。';if(message!==lastError||Date.now()-lastErrorAt>12000){notify(message);lastError=message;lastErrorAt=Date.now();}}
function refreshActivityTimes() {
  for (const time of document.querySelectorAll('.ms-room-activity-list time')) {
    const label = formatRoomActivityTime(Date.parse(time.dateTime), state.serverNow);
    if (time.textContent !== label) time.textContent = label;
  }
}

function sourceSharingPanel(location) {
  return `<section class="room-source-sharing" aria-labelledby="${location}-sharing-title">
    <div class="sharing-heading">
      <h3 id="${location}-sharing-title" class="room-source-sharing-title">会员增益</h3>
      <button type="button" data-action="manage-sharing" aria-haspopup="dialog">声明与设置</button>
    </div>
    <div class="room-source-sharing-row">${sourceSharingPlatforms.map(([id, name]) => `
      <div class="room-source-sharing-platform" data-sharing-platform="${id}">
        <span>${name}</span>
        <span class="room-source-sharing-indicator" aria-hidden="true"></span>
        <span class="room-source-sharing-status sr-only" role="status" aria-label="${name}共享状态"></span>
      </div>`).join('')}</div>
  </section>`;
}

function updateSourceSharingPanel(panel) {
  const sharing = state.sourceSharing;
  const online = state.connected !== false;
  const count = Object.values(sharing || {}).filter(platform => platform.mine).length;
  const manage = panel.querySelector('[data-action="manage-sharing"]');
  const label = count && online ? `我在共享 ${count} 项 · 管理` : '声明与设置';
  if (manage.textContent !== label) manage.textContent = label;
  for (const [id] of sourceSharingPlatforms) {
    const platform = sharing?.[id];
    const active = platform?.active === true;
    const item = panel.querySelector(`[data-sharing-platform="${id}"]`);
    const status = item.querySelector('.room-source-sharing-status');
    const message = !online ? '正在重连' : !platform ? '状态不可用' : platform.mine ? '你在共享' : active ? '有人共享' : '暂无共享';
    if (status.textContent !== message) {
      status.textContent = message;
      item.title = message;
    }
    item.toggleAttribute('data-active', online && active);
  }
}

function refreshSourceSharing() {
  document.querySelectorAll('.room-source-sharing').forEach(updateSourceSharingPanel);
}

function openSharingSettings() {
  const client = store;
  const version = state.scopeVersion;
  const roomId = state.joinedRoom?.id;
  const sharing = state.sourceSharing;
  const linked = sourceSharingPlatforms.filter(([id]) => sharing?.[id]?.connected);
  const dialog = openDialog('info', `${dialogHeader('info', '会员增益使用声明')}
    <div class="dialog-body sharing-settings">
      <p>「会员增益」是同频用于学习和测试多人同步播放、音源匹配与音质切换的实验功能。</p>
      <p>开启后，如果房间内其他听众只能试听或音质受限，同频可能用你绑定的在线会员账号，为他们获取当前歌曲的整曲音源或更高音质版本。</p>
      <p>本声明不授予音乐使用权。请先确认平台和权利人允许这种共享。授权范围不明确时，请勿开启。请勿出租、出售会员权益或擅自下载、录制、转发音频。</p>
      <p>版权联系 · <a href="mailto:xenithoxetine@gmail.com">xenithoxetine@gmail.com</a></p>
      <div class="sharing-options">
        <strong>我在本房间的共享</strong>
        <p class="form-hint">每个平台默认关闭，仅在本次登录的当前房间生效。离房或手动关闭后停止提供新音源，已获取的音频可能继续播放。</p>
        ${linked.some(([id]) => !sharing[id].mine) ? '<label class="sharing-ack"><input type="checkbox">我已阅读声明，确认获得共享所需的授权。</label>' : ''}
        ${linked.map(([id, name]) => `<div class="sharing-option"><span>${name}</span>
          <button type="button" class="button outline" aria-label="${name} · ${sharing[id].mine ? '关闭共享' : '确认开启'}" data-share="${id}" data-enable="${!sharing[id].mine}">${sharing[id].mine ? '关闭共享' : '确认开启'}</button></div>`).join('')}
        ${!sharing ? '<p>当前房间暂时无法使用会员增益。</p>' : !linked.length ? '<p>请先在「音乐账号」中连接会员账号。</p>' : ''}
        <p class="form-error" role="alert"></p>
      </div>
    </div>`, { slide: true });
  const options = dialog.querySelector('.sharing-options');
  const consent = options.querySelector('input');
  const buttons = options.querySelectorAll('[data-share]');
  const error = options.querySelector('[role="alert"]');
  function syncButtons() {
    for (const button of buttons) button.disabled = button.dataset.enable === 'true' && !consent?.checked;
  }
  consent?.addEventListener('change', syncButtons);
  syncButtons();
  options.addEventListener('click', async event => {
    const button = event.target.closest('[data-share]');
    if (!button || button.disabled) return;
    const { share, enable } = button.dataset;
    if (store !== client || !inSharedRoom() || version !== state.scopeVersion || state.joinedRoom?.id !== roomId) {
      error.textContent = '房间已切换，请重新打开设置。';
      return;
    }
    if (consent) consent.disabled = true;
    for (const item of buttons) item.disabled = true;
    const enabled = enable === 'true';
    const label = button.textContent;
    button.textContent = enabled ? '验证中…' : '关闭中…';
    error.textContent = '';
    try {
      await client.setSourceSharing(share, enabled);
      if (options.isConnected && dialog.open) await dismissDialog(dialog);
      const name = sourceSharingPlatforms.find(([id]) => id === share)[1];
      notify(`${name}会员增益已${enabled ? '开启' : '关闭'}。`);
    } catch (problem) {
      button.textContent = label;
      error.textContent = problem.message || '操作失败，请重试。';
      if (consent) consent.disabled = false;
      syncButtons();
    }
  });
}

function accountInviteText() {
  if (!pendingRoomInvite || pendingRoomInvite.invalid) return '';
  return pendingRoomInvite.name ? '登录后即可加入「' + pendingRoomInvite.name + '」。' : '登录后即可加入邀请的房间。';
}

const loginTitle = iosShell ? '好久不见，来听歌吧。' : '登录同频';

function accountPasswordField({ settingPassword = false, creatingPassword = false, optional = false } = {}) {
  return `
    <label class="form-label" for="account-password">${settingPassword ? '新密码' : '密码'}</label>
    <input class="text-input" id="account-password" name="password" type="password"
      autocomplete="${creatingPassword ? 'new-password' : 'current-password'}" maxlength="256"
      ${optional ? 'placeholder="正式站密码（test 可留空）"' : 'required'}
      ${creatingPassword ? 'aria-describedby="account-password-length"' : ''}/>`;
}

function accountPasswordForm({ mode = 'login', username = '', signedIn = false, message = '' } = {}) {
  const registering = mode === 'register';
  const settingPassword = mode === 'setup';
  const creatingPassword = registering || settingPassword;
  const title = settingPassword ? '为原账号设置密码' : registering ? '注册同频' : loginTitle;
  const invite = accountInviteText();
  const note = settingPassword
    ? (signedIn ? '完成后继续使用同频，原有歌单和收藏会保留。' : '请在注册或已登录过原账号的设备上继续。')
    : registering ? '每台设备每 24 小时可以注册一次。' : '';
  return `
    <form id="login-form" class="login-form account-password-form" data-account-mode="${mode}"${signedIn ? ' data-signed-in' : ''}>
      <h2>${title}</h2>
      <p id="auth-invite-note"${invite ? '' : ' hidden'}>${esc(invite)}</p>
      ${openInviteInAppButton()}
      <label class="form-label" for="username">用户名</label>
      <input class="text-input" id="username" name="username" autocomplete="username" maxlength="${registering ? 16 : 60}"
        value="${esc(username)}" required${signedIn ? ' readonly' : ''}/>
      ${accountPasswordField({ settingPassword, creatingPassword })}
      ${creatingPassword ? `
        <p class="account-password-length" id="account-password-length">使用 12 至 128 个字符。</p>
        <label class="form-label" for="confirm-account-password">确认密码</label>
        <input class="text-input" id="confirm-account-password" name="confirmPassword" type="password"
          autocomplete="new-password" maxlength="256" required/>
      ` : ''}
      <p class="form-error" id="login-error" role="alert">${esc(message)}</p>
      <button type="submit" class="button primary wide">${settingPassword ? '设置密码并继续' : registering ? '注册并进入' : '登录'} ${icon('arrow')}</button>
      ${note ? `<p class="account-auth-note">${note}</p>` : ''}
      ${signedIn ? '' : `<div class="account-auth-actions">${creatingPassword
        ? '<button type="button" class="button ghost" data-account-screen="login">返回登录</button>'
        : '<button type="button" class="button ghost" data-account-screen="register">注册新账号</button><button type="button" class="button ghost" data-account-screen="setup">老账号设置密码</button>'
      }</div>`}
    </form>`;
}

function renderLogin(account = {}){
  clearSessionVolume();
  clearAndroidMediaState();
  clearWebMediaState();
  document.body.classList.remove('is-playing','session-active','responsive-listening-ui');
  const invite = accountInviteText();
  // The shipped Android shell recognizes #login-form as ready for interaction.
  const panel = passwordAuth ? accountPasswordForm(account) : `
    <form id="login-form" class="login-form">
      <span class="room-eyebrow">WELCOME TO OUR LITTLE ROOM</span>
      <h2>${loginTitle}</h2>
      ${invite || iosShell ? `<p>${esc(invite || '输入你的名字，打开个人音乐首页。')}</p>` : ''}
      ${openInviteInAppButton()}
      <label class="form-label" for="username">${previewPasswordEntry ? '用户名' : '你的名字'}</label>
      <input class="text-input" id="username" name="username" autocomplete="username" maxlength="24" placeholder="例如：听众" required autofocus/>
      ${previewPasswordEntry ? accountPasswordField({ optional: true }) : ''}
      <p class="form-error" id="login-error" role="alert"></p>
      <button type="submit" class="button primary wide">登录 ${icon('arrow')}</button>
      <p class="login-note">歌单和收藏跟着你的名字保存。</p>
    </form>
    <div class="login-divider"><span>第一次来？</span></div>
    <form id="register-form" class="register-form">
      <label class="form-label" for="register-name">注册一个新名字</label>
      <div class="register-row">
        <input class="text-input" id="register-name" maxlength="16" autocomplete="off" placeholder="想让大家怎么称呼你" required/>
        <button type="submit" class="button outline">注册</button>
      </div>
      <p class="form-error" id="register-error" role="alert"></p>
      <p class="login-note" id="register-note">每台设备每 24 小时可以注册一个名字。</p>
    </form>`;
  const download = legacyAndroidUpdate ? `<a class="login-apk-download" href="${ANDROID_DOWNLOAD_URL}">下载新版 APK</a>` : '';
  const panelContents = `${panel}${download}<span class="login-footer">同频 · 因为音乐，所以靠近。</span>`;
  const loginPanel = iosShell ? panelContents : `<div class="login-panel-content">${panelContents}</div>`;
  $('#app').innerHTML=`<main class="login-layout"><section class="login-art"><a class="brand" href="${homePath}">${brand}<div><div class="brand-name">同频</div><p class="brand-sub">TOGETHER IN TUNE</p></div></a><div class="login-art-copy"><span class="label">GOOD MUSIC, GOOD COMPANY.</span><h1>把耳机里的世界，<br>分你一半。</h1><p>一个房间，几位朋友。<br>让喜欢的歌，陪我们待一会儿。</p><div class="login-platforms">${badge('netease')}${badge('qq')}${badge('bilibili')}${badge('kugou')}</div></div><div class="login-record" aria-hidden="true"><span>同频<br><small>SIDE A · TOGETHER</small></span></div><span class="login-art-footer">A LITTLE MUSIC, A LITTLE CLOSER.</span></section><section class="login-panel">${loginPanel}</section></main>`;
}

document.addEventListener('click', event => {
  const button = event.target.closest('[data-account-screen]');
  const form = button?.form;
  if (!form || form.querySelector('[type="submit"]').disabled) return;
  renderLogin({ mode: button.dataset.accountScreen, username: form.elements.username.value.trim() });
  $('#username')?.focus();
});

async function startupRequest(path, options, timeoutMs) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try { return await apiRequest(path, { ...options, signal: controller.signal }); }
  catch (error) {
    if (controller.signal.aborted) throw new Error('连接超时，请稍后重试。', { cause: error });
    throw error;
  }
  finally { clearTimeout(timeout); }
}

async function readSession() {
  const session = await startupRequest('/api/session?space=solo', undefined, 12000);
  passwordAuth = session.passwordAuth === true;
  previewPasswordEntry = !iosShell && session.previewPasswordEntry === true;
  return session;
}

async function openRoom() {
  if (androidShell) renderAndroidConnection();
  try {
    const session = await readSession();
    if (usageExiting || !hasAcceptedUsage()) return;
    if (session.user && session.passwordSetupRequired) renderLogin({ mode: 'setup', username: session.user.username, signedIn: true });
    else if (!session.user) renderLogin();
    else await startSession();
  } catch (error) {
    if (error?.status === 401) await returnToLogin();
    else if (androidShell) renderAndroidConnection(true);
    else renderBrowserConnectionError();
  }
}

function renderBrowserConnectionError() {
  $('#app').innerHTML = `<main class="boot-screen"><section><p role="status">暂时无法连接房间，请稍后重试。</p>
    <button type="button" class="button primary">重试连接</button></section></main>`;
  $('.boot-screen button').addEventListener('click', openRoom, { once: true });
}

function renderAndroidConnection(failed = false) {
  const title = failed ? '暂时无法连接服务器' : '正在连接服务器…';
  const detail = failed ? '请检查网络后重试。' : '正在检查登录状态，请稍候。';
  $('#app').innerHTML = `<main id="android-room-connection"><section aria-labelledby="android-connection-title">
    <span aria-hidden="true">${brand}</span><h1 id="android-connection-title">${title}</h1><p role="status">${detail}</p>
    ${failed ? '<button type="button" class="button primary" data-connection-retry>重试连接</button>' : '<p><progress aria-label="正在连接"></progress></p>'}
  </section></main>`;
  $('#android-room-connection [data-connection-retry]')?.addEventListener('click', openRoom, { once: true });
}

async function returnToLogin() {
  clearPlaylistRepair();
  desktopWidget.close();
  if (returningToLogin) return;
  returningToLogin = true;
  duoSpace.reset();
  feedbackRetryAt = 0;
  clearSessionVolume();
  rememberRoomInvite(null);
  abLoop?.destroy();
  abLoop=null;
  sleepTimer?.destroy();
  sleepTimer=null;
  cancelSearch();
  localMusic?.destroy();
  localMusic = null;
  bilibiliLibrary?.destroy();
  bilibiliLibrary = null;
  const oldPlatformAuth=platformAuth;
  platformAuth=null;
  listeningReportsPanel.close();
  mobileShell?.destroy();
  mobileShell=null;
  lyricsPage.close();
  desktopLyrics.stop();
  lyricsPage.update({track:null,connected:false});
  document.body.classList.remove('session-active','responsive-listening-ui');
  unsubscribe?.();
  unsubscribe=null;
  audio?.destroy();
  audio=null;
  clearAndroidMediaState();
  clearWebMediaState();
  store?.clearLocalRoomPause();
  siteNotices?.stop(); siteNotices=null;
  store?.disconnect();
  store=null;
  state=null;
  updateReactions(null);
  resetDiscovery();
  homeMusic={ feeds:{}, version:0 };
  document.querySelectorAll('dialog[open]').forEach(d=>d.close());
  if (androidShell) renderAndroidConnection();
  else $('#app').innerHTML='<div class="boot-screen">同频 · 正在连接房间…</div>';
  try {
    await oldPlatformAuth?.destroy();
    const session = await readSession();
    if (session.user && session.passwordSetupRequired) renderLogin({ mode: 'setup', username: session.user.username, signedIn: true });
    else renderLogin();
  } catch {
    if(androidShell)renderAndroidConnection(true);
    else renderBrowserConnectionError();
  } finally {
    returningToLogin=false;
  }
}
async function startSession(){
  if (usageExiting || !hasAcceptedUsage()) return;
  if (androidShell) $('#android-room-connection [role="status"]').textContent = '正在获取房间状态，请稍候。';
  else $('#app').innerHTML='<div class="boot-screen">同频 · 正在连接房间…</div>';
  const client = new RoomClient({ soloFirst: true, deviceId: playerDevice, syncListeningStats: true, onError: error => { if (store === client) report(error); } });
  connectingClient=client;
  try {
    await client.connect({ retry: androidShell });
  } catch (error) {
    client.disconnect();
    if(connectingClient===client)connectingClient=null;
    throw error;
  }
  if(connectingClient===client)connectingClient=null;
  if(usageExiting||!hasAcceptedUsage()){client.disconnect();return;}
  const connectedUser = client.getState().user;
  if (connectedUser?.passwordSetupRequired) {
    client.disconnect();
    passwordAuth = true;
    renderLogin({ mode: 'setup', username: connectedUser.username, signedIn: true });
    return;
  }
  soloRadio.reset();
  store=client;state=store.getState();audioStatus={state:'idle',kind:null};starterTracks=[];soloPlayIntent=null;
  recentListening=new RecentListening(state);
  resetDiscovery(state.user.username);
  homeMusic={ feeds:{}, version:0 };
  roomInvite=savedRoomInvite(state.user.username);
  sleepTimer=new SleepTimer({
    getState:()=>store===client ? state : null,
    pause:intent=>{
      if (client === store) soloPlayIntent = null;
      if (client === store) abLoop?.clear();
      return client.pauseSoloForTimer(intent);
    },
    armEnd:(enabled,intent)=>client.setSoloSleepAfterTrack(enabled,intent),
    onChange:timer=>{
      if (timer.waitingForConnection && client === store) client.pauseDuringSync();
      refreshSleepTimer(timer);
    },
    onError:report,
  });
  refreshSleepTimer(sleepTimer.getState());
  $('#app').replaceChildren();
  platformAuth=new PlatformAuth({
    onKugouLibrary:openMyKugou,
    onConnected:platform=>musicAccountChanged(platform,true),
    onDisconnected:platform=>musicAccountChanged(platform,false),
    onRecommendationAuthorization:qqHomeAuthorizationChanged,
    onError:report,
  });
  document.body.classList.add('session-active','responsive-listening-ui');
  mountMobileShell();
  audio=new AudioPlayer(store,{
    onSegmentEnd:snapshot=>abLoop?.handleEnd(snapshot),
    resolvePublicAudioURL: androidShell ? window.TongpinResolveNetEasePublicAudio : null,
    onStatus:status=>{audioStatus=status;renderPlayback();maybeStartSoloTrack();void loadDiscoveries();},
    onError:report,onBlocked:error=>notify(error?.code==='OUTPUT_INTERRUPTED'?error.message:'浏览器需要你点一下播放，才能开始收听。'),
  });
  abLoop=new ABLoop({ client, player:audio, onChange:loop=>{
    audio?.setSegmentLoop(loop.active);
    abControls.render(loop);
  }, onError:report });
  audioStatus=audio.getStatus();
  audio.audio.id='client-audio';audio.audio.hidden=true;$('#app').append(audio.audio);
  unsubscribe=store.subscribe(render);render(state);
  showPendingRoomInvite();
  const newcomer = consumeWelcomeGuide(state.user.username);
  const showRelease = () => {
    if (store === client && !usageExiting) showUpdateReport(state, icon);
  };
  const showIntro = () => {
    if (store !== client || usageExiting || document.querySelector('dialog[open]')) return;
    if (newcomer) showWelcomeGuide(platformAuth, { onFinish: showRelease });
    else showRelease();
  };
  if (inviteDialog?.open) inviteDialog.addEventListener('close', showIntro, { once: true });
  else showIntro();
  void loadRecommendations(client);
  void client.watchPlaylistImports();
  if (androidShell) {
    try { window.TongpinNative?.postMessage(JSON.stringify({ type: 'TONGPIN_ROOM_READY', version: 1 })); }
    catch { /* The room can open without native diagnostics. */ }
  }
}
function openInviteInAppButton() {
  if (!pendingRoomInvite || pendingRoomInvite.invalid || androidShell || !/Android/i.test(navigator.userAgent)) return '';
  if (!['otisuki.xyz', 'music-direct.otisuki.xyz', 'music.otisuki.xyz'].includes(location.hostname)) return '';
  return `<a class="button outline" href="${esc(inviteAppIntent(pendingRoomInvite))}">用安卓应用打开</a>`;
}

function finishRoomInvite() {
  pendingRoomInvite = null;
  if (nativeInviteSequence !== null) {
    window.TongpinNative?.postMessage(JSON.stringify({ type: 'TONGPIN_INVITE_HANDLED', sequence: nativeInviteSequence }));
    nativeInviteSequence = null;
  }
  const url = new URL(location.href);
  const fragment = new URLSearchParams(url.hash.slice(1));
  if (fragment.has('code') || fragment.has('room')) url.hash = '';
  for (const key of ['code', 'room', 'name', 'schedule', 'locked']) url.searchParams.delete(key);
  history.replaceState(history.state, '', url);
}

function rememberRoomInvite(invite) {
  roomInvite = invite;
  try {
    if (invite) sessionStorage.setItem(inviteCacheKey, JSON.stringify({ username: state.user.username, ...invite }));
    else sessionStorage.removeItem(inviteCacheKey);
  } catch { /* Sharing still works until the tab closes. */ }
}

function savedRoomInvite(username) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(inviteCacheKey));
    return saved?.username === username && typeof saved.code === 'string' ? saved : null;
  } catch { return null; }
}

function showPendingRoomInvite() {
  const invite = pendingRoomInvite;
  if (!invite || !state?.user || !store) return;
  inviteDialog?.close();
  const dialog = document.createElement('dialog');
  dialog.className = 'music-library-dialog';
  dialog.setAttribute('aria-labelledby', 'invite-heading');
  inviteDialog = dialog;
  const heading = invite.name ? '加入「' + invite.name + '」' : '加入一起听房间';
  const clientAtOpen = store;
  const currentRoom = state.joinedRoom;
  const joiningMessage = '加入后即可和朋友一起听。';
  const membershipNotice = !currentRoom ? '如果你已加入其他房间，确认后将离开原房间。'
    : currentRoom.id === invite.id ? joiningMessage : '加入后将离开当前房间。';
  dialog.innerHTML = `<header class="dialog-header"><h2 id="invite-heading">${invite.invalid ? '这份房间邀请无效' : esc(heading)}</h2></header>
    <div class="dialog-body"><p data-invite-description>${invite.invalid ? '请让朋友重新复制房间邀请。' : membershipNotice}</p>
    ${invite.invalid ? '' : `<p>${roomSharingNotice}</p>`}
    <p role="alert" class="form-error"></p><div class="settings-actions"><button type="button" class="button outline" data-dismiss>关闭</button>
    ${invite.invalid ? '' : openInviteInAppButton() + '<button type="button" class="button primary" data-join>加入房间</button>'}</div></div>`;
  if (!invite.invalid && !currentRoom) {
    void apiRequest('/api/spaces').then(({ room }) => {
      if (!dialog.open || clientAtOpen !== store) return;
      dialog.querySelector('[data-invite-description]').textContent = room && room.id !== invite.id
        ? '加入后将离开「' + room.name + '」。' : joiningMessage;
    }).catch(() => {});
  }
  dialog.querySelector('[data-dismiss]').onclick = () => dialog.close();
  dialog.addEventListener('close', () => {
    if (inviteDialog === dialog) {
      inviteDialog = null;
      if (store && !returningToLogin && pendingRoomInvite === invite) finishRoomInvite();
    }
    dialog.remove();
  }, { once: true });
  const join = dialog.querySelector('[data-join]');
  if (join) join.onclick = async () => {
    const client = store;
    const errorNode = dialog.querySelector('[role="alert"]');
    join.disabled = true;
    dialog.querySelector('[data-dismiss]').disabled = true;
    errorNode.textContent = '';
    try {
      await enterTogether(() => client.joinRoom(invite.code, invite.id), invite.code);
      if (client !== store || pendingRoomInvite !== invite) return;
      await mobileShell?.selectTab('room');
      mobileShell?.showRoomTab('listen');
      dialog.close();
    } catch (error) {
      if (error.status === 401) { void returnToLogin(); return; }
      errorNode.textContent = error.code === 'room-code-not-found' ? '房间已过期或口令无效，请让朋友重新发一份邀请。' : (error.message || '暂时无法加入，请重试。');
    } finally {
      join.disabled = false;
      dialog.querySelector('[data-dismiss]').disabled = false;
    }
  };
  dialog.addEventListener('cancel', event => { if (join?.disabled) event.preventDefault(); });
  document.body.append(dialog);
  openSlidingDialog(dialog, 'up');
}

if (androidShell) window.TongpinOpenRoomInvite = (parameters, sequence) => {
  const url = new URL(location.href);
  url.hash = parameters;
  const invite = readRoomInvite(url) || { invalid: true };
  nativeInviteSequence = sequence;
  pendingRoomInvite = invite;
  history.replaceState(history.state, '', url);
  if (store && state?.user) showPendingRoomInvite();
  else if ($('#auth-invite-note')) {
    const note = $('#auth-invite-note');
    note.textContent = accountInviteText();
    note.hidden = !note.textContent;
  } else if ($('#login-form')) renderLogin();
  return true;
};

function currentPlaylist(){return state && libraryPlaylists(state).find(p=>`playlist:${p.id}`===state.view);}

function refreshCompanionViews() {
  if(!state?.user)return;
  mobileShell?.update(state,audioStatus);
  desktopWidget.update();
  refreshLyricsPage();
}

function refreshLyricsPage() {
  const local = localMusic?.playback;
  fullscreenLike.hidden = Boolean(local);
  if (!local && lyricsPage.state.track?.platform === 'local') lyricsPage.close();
  lyricsPage.update({
    user:state.user,
    userColor:state.members.find(member=>member.id===state.user.username)?.color,
    scopeVersion:state.scopeVersion,
    volume:state.muted?0:state.volume,
    showVolumeSlider:state.showVolumeSlider,
    ...(local || {
      track:state.current,
      kugouDiscovery:state.kugouDiscovery,
      recordingSources:state.recordingSources,
      elapsed:state.elapsed,
      playing:state.playing && !state.soloNeedsTakeover,
      playPending:state.playPending,
      pausePending:state.pausePending,
      soloNeedsTakeover:state.soloNeedsTakeover,
      soloFinishedNaturally:state.soloFinishedNaturally,
      preparationLabel:roomPreparationLabel(state),
      connected:state.connected,
      recoveringSync:state.recoveringSync,
      awaitingSync:state.awaitingSync,
      scopeChanging:state.scopeChanging,
      localRoomPaused:state.localRoomPaused,
      localSoloPaused:state.localSoloPaused,
      canSkip:canSkipTrack(state),
      canPrevious:Boolean(state.playbackOrder?.canPrevious && !roomPreparationLabel(state)),
      solo:!inSharedRoom(),
      members:state.members.length,
      status:audioStatus,
      localAudio:audio?{trackId:audio.getStatus().currentId,currentTime:audio.currentTime,readyState:audio.audio.readyState,paused:audio.audio.paused,error:Boolean(audio.audio.error)}:null,
    }),
  });
  desktopLyrics.update();
}

function openPlayer({ fromMini = false } = {}) {
  if(!localMusic?.current && !state?.current){notify('先从首页或歌单挑一首喜欢的歌。');return;}
  if(lyricsPage.dialog.open)return;
  closeDialogs();
  refreshLyricsPage();
  lyricsPage.open({ fromMini });
}

async function playRoom({ fromControl = false } = {}) {
  localMusic?.stop();
  if (state?.playing && !inSharedRoom()) soloPlayIntent = null;
  if (!state?.connected && (state?.recoveringSync || state?.awaitingSync)) return store.pauseDuringSync();
  if (state?.localRoomPaused) return toggleLocalRoomPause();
  if (state?.localSoloPaused) return store.resumeLocalSolo();
  if (state?.soloNeedsTakeover) return;
  const result=await toggleRoomPlayback(store,audio,{ fromControl });
  const status = audio?.getStatus();
  const failureAlreadyShown = result.reason === 'source-not-ready'
    && (hasPlaybackFailure(state?.currentId, status) || status?.state === 'recovering-source');
  if(!result.ready&&result.message&&!failureAlreadyShown)notify(result.message);
  return result.response||result;
}

async function toggleLocalRoomPause() {
  const client = store;
  if (!inSharedRoom() || !client) return;
  if (!state.localRoomPaused) { client.pauseLocalRoom(); return; }
  if (await client.followRoom() && client === store && state.playing && audio?.blocked) await audio.unlock();
}

async function addRoomHistoryTrack(id) {
  if (!inSharedRoom() || !state.connected || !state.recentPlayed.some(track => track.id === id)) return;
  const client = store;
  try { await client.addTrack(id); }
  catch (error) { if (error.code !== 'already-queued') throw error; }
}

async function voteRoom() {
  if (!inSharedRoom()) return store.skipSoloTrack();
  const result=await store.voteSkip();
  notify(result.skipped?'大家决定，切换下一首。':`已投票 · ${state.votes.length} / ${state.threshold}，等待其他听众。`);
  return result;
}

function canSkipTrack(snapshot) {
  if (!snapshot?.connected || snapshot.scopeChanging || snapshot.soloNeedsTakeover) return false;
  if (snapshot.playbackScope === 'solo') return snapshot.playbackOrder?.canNext ?? snapshot.queue.length > 0;
  return roomCanAdvance(snapshot) && !snapshot.votes.includes(snapshot.user?.username);
}

async function previousSoloTrack() {
  if (!state?.connected || inSharedRoom() || !state.playbackOrder?.canPrevious || roomPreparationLabel(state)) return;
  await store.previousSoloTrack();
}

function refreshSleepTimer(timer) {
  lyricsPage.setSleepTimer(timer);
  const panel=$('#solo-sleep-options');
  if (!panel?.closest('dialog')?.open) return;
  const message=panel.querySelector('.solo-sleep-status');
  const minutes=Math.ceil(timer.remainingMs/60_000);
  const text=timer.waitingForConnection ? '等待连接恢复后暂停'
    : timer.mode==='track' ? '当前这首播完后暂停'
    : timer.mode==='minutes' ? `约 ${minutes} 分钟后暂停` : '睡眠定时已关闭';
  if (message.textContent!==text) message.textContent=text;
  const selected=timer.mode==='minutes'?String(timer.minutes):timer.mode;
  for (const button of panel.querySelectorAll('[data-action="set-sleep"]')) {
    button.setAttribute('aria-pressed',String(button.dataset.id===selected));
    button.disabled=timer.pending || (button.dataset.id==='track' && !state?.current?.duration);
  }
}

function openSleepTimer() {
  if (!sleepTimer || inSharedRoom()) return;
  const options=[['track','这首播完'],...SLEEP_TIMER_MINUTES.map(minutes=>[minutes,`${minutes} 分钟`]),['off','关闭']];
  openDialog('info',`${dialogHeader('info','睡眠定时')}<div class="dialog-body" id="solo-sleep-options">
    <p class="solo-sleep-status" role="status"></p>
    <div class="solo-sleep-choices">${options.map(([id,label])=>
      `<button type="button" class="button outline" data-action="set-sleep" data-id="${id}">${label}</button>`).join('')}</div>
    <p class="form-hint">定时暂停个人播放。进入一起听会取消本机计时。</p>
    <p class="form-error solo-sleep-error" role="alert"></p>
  </div>`,{slide:'up'});
  refreshSleepTimer(sleepTimer.getState());
}

function confirmClearSoloQueue() {
  if (!state?.connected || inSharedRoom() || !state.queue.length) return;
  const { scopeVersion, revision, queue }=state;
  openDialog('info',`${dialogHeader('info','清空待播列表？')}<div class="dialog-body">
    <p>移除待播的 ${queue.length} 首歌曲。当前这首会继续播放。</p>
    <div class="settings-actions">
      <button type="button" class="button outline" data-action="close-dialog" autofocus>取消</button>
      <button type="button" class="button primary" data-action="clear-solo-queue" data-revision="${revision}" data-scope-version="${scopeVersion}">清空待播</button>
    </div>
  </div>`,{slide:'up'});
}

function openSaveTrack(trackId) {
  if (!state?.connected || inSharedRoom()) return;
  const track=trackById(trackId);
  if (!track) return;
  const choices=state.playlists.filter(list=>list.platform==='custom');
  return openDialog('info',`${dialogHeader('info','存到歌单')}<form class="dialog-body solo-save-form" id="solo-save-form" data-track-id="${esc(trackId)}" data-scope-version="${state.scopeVersion}">
    <p>《${esc(track.title)}》</p>
    <label for="solo-save-destination">选择歌单</label>
    <select class="text-input" id="solo-save-destination" name="destination">${choices.map(list=>
      `<option value="${esc(list.id)}">${esc(list.name)}</option>`).join('')}<option value="new">新建歌单</option></select>
    <label class="solo-save-new" ${choices.length?'hidden':''}>歌单名称
      <input class="text-input" name="playlistName" type="text" maxlength="80" autocomplete="off" ${choices.length?'disabled':'required'} />
    </label>
    <p class="form-error" id="solo-save-error" role="alert"></p>
    <div class="settings-actions"><button type="submit" class="button primary">保存歌曲</button></div>
  </form>`,{slide:'up'});
}

function newPlaylistRequestId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), value=>value.toString(16).padStart(2,'0')).join('');
}

async function submitSaveTrack(form) {
  const button=form.querySelector('[type="submit"]');
  const message=form.querySelector('#solo-save-error');
  const client=store;
  const active=()=>client===store && form.isConnected && !inSharedRoom() && !state?.scopeChanging
    && Number(form.dataset.scopeVersion)===state?.scopeVersion;
  if (!active() || button.disabled) return;
  button.disabled=true;
  message.textContent='';
  try {
    let playlistId=form.elements.destination.value;
    if (playlistId==='new') {
      const name=form.elements.playlistName.value.trim();
      if (!name) throw new Error('请输入歌单名称。');
      if (form.dataset.requestName!==name) {
        form.dataset.requestName=name;
        form.dataset.requestId=newPlaylistRequestId();
      }
      const playlist=await client.createPlaylist(name,form.dataset.requestId);
      if (!active()) return;
      playlistId=playlist.id;
    }
    const playlist=await client.addPlaylistTrack(playlistId,form.dataset.trackId);
    if (!active()) return;
    await dismissDialog(form.closest('dialog'));
    if (client===store) notify(`已保存到《${playlist.name}》。`);
  } catch (error) {
    if (error.status===401) { await returnToLogin(); return; }
    if (active()) message.textContent=error.message;
  } finally { button.disabled=false; }
}

function maybeStartSoloTrack() {
  const intent=soloPlayIntent;
  if(!intent?.selected || intent.client!==store || inSharedRoom() || state?.scopeVersion!==intent.scopeVersion
    || state.currentId!==intent.id || audioStatus.currentId!==intent.id) return;
  if(audioStatus.state==='error' || audioStatus.state==='blocked') { soloPlayIntent=null; return; }
  if(!['ready','paused'].includes(audioStatus.state)) return;
  soloPlayIntent=null;
  queueMicrotask(()=>{
    if(!soloPlayIntent && intent.client===store && !inSharedRoom() && state?.scopeVersion===intent.scopeVersion
      && state.currentId===intent.id && !state.playing) void playRoom().catch(report);
  });
}

async function playSoloTrack(id, playlistId=null, pageId=null, duoId=null, smart=null) {
  localMusic?.stop();
  if(inSharedRoom() || state?.scopeChanging || !state?.connected) return false;
  const client=store;
  const intent={client,id,scopeVersion:state.scopeVersion,selected:false};
  // Selection changes server state, so don't race writes. Supersede pending
  // intent immediately and let only the latest choice through after the write.
  const previous = pendingSoloSelection;
  let release;
  const done = new Promise(resolve => { release = resolve; });
  const selection = { client, scopeVersion: intent.scopeVersion, done };
  pendingSoloSelection = selection;
  soloPlayIntent=intent;
  try {
    if (previous?.client === client && previous.scopeVersion === intent.scopeVersion) await previous.done;
    if (client !== store || soloPlayIntent !== intent || state?.scopeVersion !== intent.scopeVersion
      || state.scopeChanging || !state.connected || inSharedRoom()) return false;
    if (!pageId && !playlistId && state.currentId === id) {
      if (audioStatus.state === 'playing' && !state.localSoloPaused) return true;
      if (state.localSoloPaused || ['paused','ready','blocked','error'].includes(audioStatus.state)) {
        await playRoom();
        return client === store && state.currentId === id && !inSharedRoom();
      }
    }
    if(playlistId || pageId) {
      const result=pageId ? await client.playCatalog(pageId,id) : await client.playSoloCollection(playlistId,id,smart);
      intent.id=result.room.current?.id;
    } else if(state.currentId!==id) {
      if (duoId) await client.playDuoTrack(id, duoId);
      else await client.selectSoloTrack(id);
    }
    if(client!==store || soloPlayIntent!==intent || state?.scopeVersion!==intent.scopeVersion
      || state.currentId!==intent.id || state.soloNeedsTakeover || inSharedRoom()) return false;
    recentListening.select(state,playlistId,pageId);
    intent.selected=true;
    maybeStartSoloTrack();
    return true;
  } finally {
    if (!intent.selected && soloPlayIntent === intent) soloPlayIntent = null;
    if (pendingSoloSelection === selection) pendingSoloSelection = null;
    release();
  }
}

async function enterTogether(action, code) {
  soloPlayIntent=null;
  cancelSearch();
  await action();
  if(state?.joinedRoom?.id) {
    rememberRoomInvite(code ? { id:state.joinedRoom.id, code:code.trim() } : null);
    mobileShell?.update(state,audioStatus);
  }
}

async function leaveTogether() {
  await store.leaveRoom();
  rememberRoomInvite(null);
}

const canCopyInvite=snapshot=>Boolean(snapshot?.joinedRoom?.id);

async function copyVerifiedInvite(invite, name, verificationDialog) {
  const url = inviteLink(appURL(''), { ...invite, name });
  const text = `来同频一起听「${name}」\n${url}` + (invite.code ? `\n房间口令：${invite.code}` : '');
  try {
    await navigator.clipboard.writeText(text);
    if (verificationDialog?.open) await dismissDialog(verificationDialog);
    notify('邀请已复制。');
  } catch {
    const dialog = openDialog('info', `${dialogHeader('info','复制邀请')}<div class="dialog-body">
      <textarea class="text-input" rows="4" readonly aria-label="房间邀请">${esc(text)}</textarea>
      <button type="button" class="button primary" data-copy-verified>复制邀请</button>
      <p class="form-hint" role="status"></p></div>`, { slide: 'up' });
    const field = dialog.querySelector('textarea');
    const select = () => { field.focus(); field.select(); };
    select();
    dialog.querySelector('[data-copy-verified]').onclick = async () => {
      try { await navigator.clipboard.writeText(text); await dismissDialog(dialog); notify('邀请已复制。'); }
      catch { select(); dialog.querySelector('[role=status]').textContent = '邀请已选中，可使用系统复制。'; }
    };
  }
}

function copyRoomInvite() {
  const id = state?.joinedRoom?.id;
  if (!id) return;
  if (state.joinedRoom.requiresCode === false) return copyVerifiedInvite({ id }, state.roomName);
  if (roomInvite?.id === id) return copyVerifiedInvite(roomInvite, state.roomName);
  const scope = state.scopeVersion;
  const client = store;
  const dialog = openDialog('info', `${dialogHeader('info','复制房间邀请')}
    <form class="dialog-body" data-verify-invite><label class="form-label" for="share-room-code">「${esc(state.roomName)}」的房间口令</label>
      <input class="text-input" id="share-room-code" name="code" type="password" autocomplete="off" required>
      <p class="form-error" role="alert"></p>
      <button class="button primary" type="submit">验证并复制邀请</button></form>`, { slide: 'up' });
  const form = dialog.querySelector('[data-verify-invite]');
  const current = () => dialog.open && form.isConnected && client === store && scope === state?.scopeVersion && state.joinedRoom?.id === id;
  form.onsubmit = async event => {
    event.preventDefault();
    if (!current()) { await dismissDialog(dialog); return; }
    const button = form.querySelector('button[type=submit]');
    if (button.disabled) return;
    button.disabled = true;
    form.querySelector('[role=alert]').textContent = '';
    const code = form.elements.code.value.trim();
    try {
      const { room } = await apiRequest('/api/spaces', { method: 'POST', body: { action: 'verify-invite', expectedRoomId: id, code } });
      if (!current() || room?.id !== id) return;
      rememberRoomInvite({ id, code });
      await copyVerifiedInvite(roomInvite, room.name, dialog);
    } catch (error) {
      if (current()) {
        form.querySelector('[role=alert]').textContent = error.message || '未能核对口令，请重试。';
        form.elements.code.focus();
        form.elements.code.select();
      }
    } finally { button.disabled = false; }
  };
}

async function playNextSolo(id) {
  await store.playSoloNext(id);
  notify(state.currentId===id?'已添加到播放器。':'已设为下一首。');
}

async function moveSoloQueue(id, toIndex) {
  const fromIndex=state.queue.indexOf(id);
  if(fromIndex<0 || !Number.isInteger(toIndex) || fromIndex===toIndex) return;
  const others=state.queue.filter(trackId=>trackId!==id);
  const target=Math.max(0,Math.min(others.length,toIndex));
  return store.reorderSoloQueue(id,others[target]??null,state.revision);
}

function postAndroidMediaState(data) {
  try {
    window.TongpinNative?.postMessage(JSON.stringify({type:'TONGPIN_MEDIA_STATE', version:1, ...data}));
  } catch { /* The room continues playing without system controls. */ }
}

function clearAndroidBufferWindow() {
  clearTimeout(androidBufferTimer);
  androidBufferTimer=null;
  androidBufferExpired=false;
}

function clearAndroidMediaState() {
  clearAndroidBufferWindow();
  if (!androidMediaState) return;
  androidMediaState=null;
  postAndroidMediaState({status:'none'});
}

// The OS can dispatch a transport command without a click in the page. Record
// its entry before a local pause or a room write obscures the original state.
function recordMediaCommand(action, room) {
  if (!room?.currentId) return;
  const media = audio?.audio;
  store?.reportDiagnostic('user-action', {
    action, trackId: room.currentId, shared: room.playbackScope === 'room',
    connected: room.connected, playing: room.playing, paused: media?.paused,
    currentTime: media?.currentTime, readyState: media?.readyState,
  });
}

function pauseFromMediaControl(command) {
  soloPlayIntent = null;
  const current = store?.getState();
  recordMediaCommand(androidShell ? 'android-media-pause' : command === 'stop' ? 'web-media-stop' : 'web-media-pause', current);
  if (current?.playPending && current.connected && !current.localRoomPaused && !current.localSoloPaused) {
    return store.togglePlay().catch(report);
  }
  if (current && !current.playing) {
    // Pause can arrive while play() is waiting for decodable data, before
    // there is a server request to follow with a matching pause.
    audio?.cancelRoomStart();
    return;
  }
  if (!current?.playing || current.localRoomPaused || current.localSoloPaused || current.soloNeedsTakeover) return;
  if (!current.connected) return store.pauseDuringSync();
  // A pause/stop callback on a device which isn't rendering the shared song
  // must not interrupt everyone else, or let a retry undo that local pause.
  const status = audio?.getStatus();
  if (current.playbackScope === 'room' && (status?.currentId !== current.currentId
    || status?.state !== 'playing' || audio.audio.paused)) return store.pauseLocalRoom();
  // A platform pause is never a request to unlock or retry a failed source.
  return store.togglePlay().catch(report);
}

const webMedia = androidShell ? null : new WebMediaSession({ handlers: {
  onPlay:()=>{
    if (localMusic?.current) return localMusic.handle('resume');
    recordMediaCommand('web-media-play', state);
    if (!state?.connected || state.playPending || state.pausePending) return;
    if (state.localRoomPaused) toggleLocalRoomPause().catch(report);
    else if (state.localSoloPaused || !state.playing || ['blocked','error'].includes(audioStatus.state)) playRoom().catch(report);
  },
  onPause:command=>localMusic?.current ? localMusic.media.pause() : pauseFromMediaControl(command),
  onSeek:seconds=>{ if(localMusic?.current) return localMusic.seek(seconds); if(state?.connected&&!roomPreparationLabel(state)) seekPlayback(seconds).catch(report); },
  onSeekRelative:delta=>{ if(localMusic?.current) return localMusic.seek(localMusic.media.currentTime + delta); if(!state?.connected||roomPreparationLabel(state)) return; const duration=Number(state.current?.duration)||Infinity; seekPlayback(Math.max(0,Math.min(duration,Number(state.elapsed)+delta))).catch(report); },
  onPrevious:()=>{
    if (localMusic?.current) return localMusic.handle('prev');
    if (!state?.connected || roomPreparationLabel(state)) return;
    if (inSharedRoom()) seekPlayback(0).catch(report);
    else previousSoloTrack().catch(report);
  },
  onNext:()=>{ if(localMusic?.current) return localMusic.handle('next'); if(canSkipTrack(state)) voteRoom().catch(report); },
} });

function clearWebMediaState(){ webMedia?.clear(); }

function updateWebMediaState(){
  if(!webMedia) return;
  const local = localMusic?.playback;
  if (local) {
    webMedia.update({ track:local.track, playing:local.playing, connected:true, status:local.status.state,
      position:local.elapsed, duration:local.track.duration, canSeek:local.localAudio.readyState >= 1,
      canNext:local.canSkip, canPrevious:local.canPrevious });
    return;
  }
  const track=state?.current;
  if(!track||!(state?.connected || state?.recoveringSync && audioStatus.state==='playing')||state.soloNeedsTakeover){ webMedia.clear(); return; }
  const sameTrack=audioStatus.currentId===track.id;
  const media=audio?.audio;
  const preparing=Boolean(roomPreparationLabel(state));
  const playing=Boolean(!preparing&&(state.playing||state.playPending)&&sameTrack&&audioStatus.state==='playing'&&media&&!media.paused&&(state.connected||state.recoveringSync));
  const hasPosition=Boolean(!preparing&&sameTrack&&media&&media.readyState>=1&&Number.isFinite(media.currentTime));
  webMedia.update({
    track:{id:track.id,title:track.title,artist:track.artist,album:track.album,cover:track.cover},
    playing, connected:state.connected||playing,
    status:sameTrack?audioStatus.state:'',
    position:hasPosition?media.currentTime:state.outputElapsed,
    duration:Number(track.duration)||0,
    canSeek:Boolean(state.connected&&hasPosition&&audioStatus.kind==='full'&&(Number(track.duration)||0)>0),
    canNext:canSkipTrack(state),
    canPrevious:state.connected && !preparing && !state.scopeChanging && (inSharedRoom() || Boolean(state.playbackOrder?.canPrevious)),
  });
}

function androidArtworkURL(cover) {
  if (!cover || cover.length>1000) return '';
  try {
    const url=new URL(cover);
    const host=url.hostname;
    if (url.protocol!=='https:' || url.username || url.password || url.port
        || !(host==='y.gtimg.cn' || host==='music.126.net' || host.endsWith('.music.126.net'))) return '';
    url.hash='';
    return url.href.length<=1000?url.href:'';
  } catch { return ''; }
}

function updateAndroidMediaState() {
  if (!androidShell) return;
  const local = localMusic?.playback;
  if (local) {
    clearAndroidBufferWindow();
    if (!local.playing && !androidMediaState) return;
    const { track } = local;
    publishAndroidMediaState(track.id, {
      title:track.title, artist:track.artist, album:track.album, artwork:'', status:local.status.state,
      durationMs:Math.round(track.duration*1000), canSeek:local.localAudio.readyState >= 1,
      canNext:local.canSkip, canPrevious:local.canPrevious,
    }, Math.round(local.elapsed*1000));
    return;
  }
  const track=state.current;
  if (!track || !audio || state.soloNeedsTakeover) { clearAndroidMediaState(); return; }
  const sameTrack=audioStatus.currentId===track.id;
  const preparing=Boolean(roomPreparationLabel(state));
  if (audioStatus.currentId && !sameTrack && !preparing) return;
  const status=androidTransportStatus(state,audioStatus.state,audio.audio,{sameTrack,preparing,expired:androidBufferExpired});
  const playing=status==='playing';
  // Publish after this device starts playback, including starts triggered by the room.
  if (!playing && !androidMediaState) return;
  if (status==='buffering' && androidBufferTimer===null) {
    // Progress updates do not extend this window. It affects only the
    // existing output, never the room grace period or permission to play.
    // For a lost control connection allow one server presence interval.
    const notificationWindow=state.awaitingSync?30_000:20_000;
    androidBufferTimer=setTimeout(()=>{
      androidBufferTimer=null;
      androidBufferExpired=true;
      if (state?.awaitingSync) audio?.deferBackgroundResume();
      if (state && androidMediaState) updateAndroidMediaState();
    },notificationWindow);
  } else if (playing || !preparing && (!state.playing || state.localSoloPaused || state.localRoomPaused
    || state.pausePending || ['blocked','error'].includes(audioStatus.state))) clearAndroidBufferWindow();
  const durationMs=Math.round((Number(track.duration)||0)*1000);
  const hasPosition=!preparing && sameTrack && audio.audio.readyState>=1;
  const positionMs=Math.min(durationMs, Math.round(Math.max(0, hasPosition?audio.currentTime:state.outputElapsed)*1000));
  const data={
    title:String(track.title||'同频').slice(0,160), artist:String(track.artist||'').slice(0,160),
    album:String(track.album||'').slice(0,160), artwork:androidArtworkURL(track.cover), status, durationMs,
    canNext:canSkipTrack(state),
    canPrevious:state.connected && !preparing && !state.scopeChanging && !inSharedRoom() && Boolean(state.playbackOrder?.canPrevious),
    canSeek:state.connected && hasPosition && audioStatus.kind==='full' && durationMs>0,
  };
  publishAndroidMediaState(track.id, data, positionMs, hasPosition);
}

function publishAndroidMediaState(trackId, data, positionMs, hasPosition = true) {
  const { durationMs } = data;
  const playing = data.status === 'playing';
  const key=JSON.stringify([trackId, data]);
  const now=performance.now();
  if (androidMediaState?.key===key) {
    // Android interpolates progress. Refresh only when the local timeline moves away from it.
    const projected=Math.min(durationMs, androidMediaState.positionMs + (playing?now-androidMediaState.at:0));
    if (!hasPosition || Math.abs(positionMs-projected)<(playing?750:1)) return;
  }
  androidMediaState={key,positionMs,at:now};
  postAndroidMediaState({...data,positionMs});
}

async function addTrackToRoom(id) {
  const result=await store.addTrack(id);
  notify(`《${trackById(id)?.title||'歌曲'}》已加入${isRandomRoom(state)?'点歌池':inSharedRoom()?'房间':'待播列表'}`);
  return result;
}

async function removeTrackFromPlaylist(trackId, playlistId) {
  const client = store;
  await client.removePlaylistTrack(playlistId, trackId);
  if (client === store) notify('已从歌单移除。');
}

function confirmDeletePlaylist(id) {
  const playlist=state.playlists.find(item=>item.id===id);
  if(!playlist)return;
  openDialog('info',`${dialogHeader('info','移除这张歌单？')}<div class="dialog-body"><p>从你的音乐里移除《${esc(playlist.name)}》。房间里已经点好的歌曲会继续保留。</p><div class="settings-actions"><button class="button outline" data-action="close-dialog">再想想</button><button class="button primary" data-action="delete-playlist" data-id="${esc(id)}">确认移除</button></div></div>`);
}

function mountMobileShell() {
  desktopWidget.close();
  mobileShell?.destroy();
  mobileShell=new MobileShell({
    getPlaybackTime:()=>audio?.currentTime,
    getTrack:trackById,
    onUserPage: userId => musicPage.open(store, { view:'user', userId }),
    onMusicPage: (view, trackId) => musicPage.open(store, { view, trackId }),
    getCatalog:()=>CATALOG,
    readQQBadges:(ids,signal)=>store.readQQBadges(ids,signal),
    getMembers:()=>MEMBERS,
    getRecommendations:recommendations,
    getDiscoveries:()=>discovery,
    getHomeMusic:()=>homeMusic,
    onHomeMusicLoad:loadHomeMusic,
    getContinuation:continuation,
    getRecentListening:snapshot=>recentListening.feature(snapshot,trackById),
    getTrackArtwork:neteaseArtworkPath,
    onPlaySolo:playSoloTrack,
    onPlayCollection:async (playlistId,trackId)=>{
      const library = localMusic;
      if (await playSoloTrack(trackId,playlistId) && library === localMusic) library?.follow(playlistId);
    },
    onCatalogVersions:id=>openSongVersions(currentPlaylist()?.tracks.find(track => track.id === id) || trackById(id)),
    onPlayNext:playNextSolo,
    onPlaybackOrder:change=>store.setSoloPlaybackOrder(change),
    onSoloAutoplay:enabled=>store.setSoloAutoplay(enabled),
    onClearSoloQueue:confirmClearSoloQueue,
    onSaveTrack:openSaveTrack,
    onMoveQueue:moveSoloQueue,
    onContinue:()=>state?.currentId && playSoloTrack(state.currentId),
    onSuppressDiscovery:suppressDiscovery,
    onUndoDiscovery:undoDiscovery,
    onHome:()=>{ void loadDiscoveries(); void loadHomeMusic(); },
    onAddSolo:addTrackToRoom,
    onRoomResume:()=>store.resumeRoom(),
    onLocalRoomPause:toggleLocalRoomPause,
    onListeningReports:()=>listeningReportsPanel.open(store),
    onRoomRecaps:()=>roomRecapsPanel.open(store),
    onRoomPlaylists:()=>roomPlaylistsPanel.open(store),
    onAddRoomHistory:addRoomHistoryTrack,
    checkRoomReadiness:(data,signal)=>store.checkRoomReadiness(data,signal),
    loadRoomSuggestions:signal=>store.roomSuggestions(signal),
    onAddRoomSuggestion:(id,suggestionId)=>store.addRoomSuggestion(id,suggestionId),
    loadRoomLobby:signal=>store.roomLobby(signal),
    onRoomJoin:(code,id)=>enterTogether(()=>store.joinRoom(code,id),code),
    onRoomCreate:details=>enterTogether(()=>store.createRoom(details),details.code),
    onRoomLeave:leaveTogether,
    canCopyInvite,
    onCopyInvite:copyRoomInvite,
    onView:(view, options)=>store.setView(view, options),
    onSearch:openSearch,
    onImport:openImport,
    onCreatePlaylist:openCreatePlaylist,
    onRepairPlaylist:openPlaylistRepair,
    onRepairRender:renderRepairProgress,
    onSmartPlaylists:openSmartPlaylists,
    onOrganizePlaylist:openPlaylistOrganizer,
    onCopyImportedPlaylist:openCopyImportedPlaylist,
    onSaveQueuePlaylist:openSaveQueuePlaylist,
    onRemovePlaylistTrack:removeTrackFromPlaylist,
    onBilibiliTool:openBilibiliTool,
    onPreviewBilibili:id=>openBilibiliTool('preview',id),
    onPlaylistImportRender:renderPlaylistImports,
    onSettings:openSettings,
    onFeedback:submitPlaybackFeedback,
    onEditAvatar:openAvatarEditor,
    onCheckUpdate: androidShell && window.TongpinAndroidUpdates === true
      ? () => window.TongpinNative?.postMessage(JSON.stringify({ type: 'TONGPIN_APP_UPDATE_CHECK', version: 1 }))
      : undefined,
    legacyAndroidUpdate,
    onInfo:openInfo,
    onAppDownloads:openAppDownloads,
    onContact:openContact,
    onUsage:()=>showUsageConsent({ review: true, slide: true }),
    onOpenSource:openSource,
    onRevokeUsage:()=>revokeUsageConsent({beforeExit:stopForUsageExit}),
    onAccounts:openMusicAccounts,
    onRename:openRenameDialog,
    sourceSharingPanel: () => sourceSharingPanel('mobile'),
    onSourceSharingRender: updateSourceSharingPanel,
    onQuality:openQuality,
    onGuide:()=>showWelcomeGuide(platformAuth),
    onSiteNotices:()=>siteNotices?.show(),
    onUpdateReport:()=>showUpdateReport(state, icon, { review: true }),
    onTheme:openThemePicker,
    onPlaybackPage:playbackSettingsScreen.open,
    onDesktopWidget: androidShell || iosShell ? null : () => desktopWidget.open(),
    onDefaultVolume:value=>store.setDefaultVolume(value),
    onShowVolumeSlider:visible=>store.setVolumeSliderVisible(visible),
    onShowDockGradient:visible=>store.setDockGradientVisible(visible),
    onPlay:()=>playRoom({ fromControl: true }),
    onSeek:position=>seekPlayback(position),
    onMute:()=>store.toggleMute(),
    onVolume:value=>store.setVolume(value),
    onVote:voteRoom,
    onLike:id=>store.toggleLike(id),
    onAdd:addTrackToRoom,
    onRemove:async id=>{const random=isRandomRoom(state);await store.removeTrack(id);notify(random?'已从点歌池移除，当前歌曲会继续播放。':'已从待播列表移除。');},
    onDeletePlaylist:confirmDeletePlaylist,
    onPlaylistRefresh:(id)=>changePlaylistRefresh(id),
    onLogout:confirmLogout,
    onOpenPlayer:openPlayer,
    onError:report,
  });
  mobileShell.mount($('#app'));
  const shell = mobileShell;
  localMusic = shell.localMusic = createLocalMusic({
    client:store, dock:shell.root.querySelector('.ms-dock'), openDialog, dialogHeader, notify, icon, newPlaylistRequestId,
    invalidate:()=> {
      if (mobileShell !== shell || !shell.state) return;
      if (shell.tab === 'library') shell.update(store.getState(), shell.status);
      else shell.updateMini();
      refreshLocalPlayback();
    },
    onPlayback:type=>{
      if (mobileShell !== shell || !shell.state) return;
      if (type !== 'timeupdate') shell.updateMini();
      else if (!shell.miniProgressFrame) shell.updateMiniProgress(localMusic.playback.track.duration, false);
      refreshLocalPlayback();
    },
    interruptOnline:()=>{
      desktopWidget.close();
      soloPlayIntent=null;
      audio?.cancelRoomStart();
    },
  });
  protectPlaybackToggle(mobileShell.root.querySelector('.ms-mini-play'), playerPress);
}

function refreshLocalPlayback() {
  if (!state?.user) return;
  refreshLyricsPage();
  updateWebMediaState();
  updateAndroidMediaState();
}
async function changePlaylistRefresh(id) {
  const playlist = state.playlists.find(item => item.id === id);
  if (!canRefreshPlaylist(playlist)) return;
  await store.setPlaylistRefresh(id, !playlist.refreshOnOpen);
}
function renderPlaylistImports(panel){
  if(panel)renderPlaylistImportStatus(panel,state.playlistImports);
}
function renderPlayback() {
  if (!state?.user) return;
  if (recentListening.username!==state.user.username) recentListening=new RecentListening(state);
  abLoop?.update(state,audioStatus);
  recentListening.observe(state,audioStatus);
  document.body.classList.toggle('is-playing', audioStatus.currentId===state.currentId && audioStatus.state==='playing');
  refreshQualityDialog();
  refreshCompanionViews();
  updateReactions(state);
  updateAndroidMediaState();
  updateWebMediaState();
}

function render(nextState) {
  if (!nextState?.user) return;
  state=nextState;
  if (repairTask && !repairTask.valid() && !repairTask.job.busy) {
    clearPlaylistRepair();
    notify('账号或歌单已更新，已结束上一次查询。');
  }
  duoSpace.observe(state);
  if (siteNotices?.username !== state.user.username) {
    siteNotices?.stop();
    siteNotices=mountNotices(state.user.username);
  }
  if (discoveryUser!==state.user.username) resetDiscovery(state.user.username);
  sleepTimer?.update(state);
  soloRadio.update(store,state);
  document.title=inSharedRoom()?`同频 · ${state.roomName}`:'同频 · 音乐播放器';
  fullscreenLike.disabled=!state.currentId||!state.connected;
  const liked=state.liked.includes(state.currentId);
  fullscreenLike.classList.toggle('liked',liked);
  fullscreenLike.setAttribute('aria-pressed',String(liked));
  fullscreenLike.setAttribute('aria-label',liked?'取消收藏当前歌曲':'收藏当前歌曲');
  renderPlayback();
  refreshActivityTimes();
  refreshSourceSharing();
  if(searchSession)renderSearchResults();
  void loadDiscoveries();
  void loadHomeMusic();
}

function openDialog(id, content, { slide = false, prepare, from, immediate = false } = {}) {
  const dialog = $(`#${id}-dialog`);
  if (id === 'search') {
    cancelSearch();
    dialog.classList.remove('song-search-dialog');
  }
  switchDialogCard(from, dialog, switching => {
    dialog.innerHTML = content;
    dialog.scrollTop = 0;
    if (!dialog.open) {
      const direction = slide && document.body.classList.contains('compact-music-ui') ? 'bottom'
        : typeof slide === 'string' ? slide : null;
      if (direction) openSlidingDialog(dialog, direction, { immediate: switching || immediate });
      else {
        clearSlide(dialog);
        dialog.showModal();
      }
    }
    prepare?.(dialog);
  });
  return dialog;
}
const dialogHeader=(id,title)=>`<div class="dialog-header"><h2 id="${id}-title">${title}</h2><button class="icon-button" data-action="close-dialog" aria-label="关闭">${icon('close')}</button></div>`;
function openSongVersions(track, { replace = false, local = false, candidates = [], fromPage = false, from } = {}) {
  if (!track || !store || !state?.connected || state.scopeChanging) return;
  if (replace && (inSharedRoom() || state.soloNeedsTakeover)) {
    notify(state.soloNeedsTakeover ? '请先在本机选择歌曲。' : '切换音源可在独听中使用。');
    return;
  }
  versionSession?.controller.abort();
  const search = replace || local || fromPage ? null : searchSession;
  const lookup = !replace && !search?.addToPlaylist && soloKugouLookup(track, state);
  const session = { track, replace, local, candidates, fromPage, lookup, client: store, scope: state.scopeVersion,
    search, queryVersion: search?.version,
    playbackVersion: state.playbackVersion, controller: new AbortController(), options: [] };
  versionSession = session;
  const dialog = openDialog('versions', `${dialogHeader('versions', local ? '本机音源' : replace ? '切换音源' : lookup ? '查找可播放的同版本' : '选择歌曲来源')}
    <div class="dialog-body"><p>${esc(track.title)} · ${esc(track.artist)}</p>
    <p class="dialog-note" id="version-status" role="status">${lookup ? '酷狗仅提供曲目信息，正在查找其他来源…' : '正在检查可播状态与音质…'}</p>
    ${local || replace ? sourcePreferencesButton : ''}
    <div id="version-options"></div></div>`, { slide: 'up', from });
  const active = () => versionSession === session && store === session.client && dialog.open;
  const quality = audio?.getStatus().effectiveQuality || 'auto';
  void session.client.songVersions(track.id, { quality, candidates, signal: session.controller.signal }).then(options => {
    if (!active()) return;
    if (lookup) options = availableAlternatives(track, options);
    session.options = options;
    const fromCatalog = Boolean(catalogSource(track.platform));
    const actualId = audioStatus.currentId === track.id ? audioStatus.resolvedTrackId || track.id : track.id;
    dialog.querySelector('#version-status').textContent = local
      ? '只切换本机当前歌曲的音源，继续跟随房间进度。'
      : fromCatalog && !replace
      ? options.some(option => option.availability === 'available')
        ? '按歌名、歌手、版本和时长匹配。选中后使用对应平台的录音。'
        : '暂时没有找到可完整播放的同版本。可以返回打开原曲页。'
      : replace && options.length === 1
      ? '暂时没找到与当前录音匹配的其他来源。' : '音质以平台本次返回为准。';
    dialog.querySelector('#version-options').innerHTML = options.map(option => {
      const current = (local || replace) && audioStatus.currentId === track.id && option.id === actualId && audioStatus.state !== 'error';
      const original = (replace || local) && option.id === track.id;
      const available = option.availability === 'available';
      const label = current && audioStatus.shared ? '正在使用会员增益'
        : (current && formatAudioQuality(audioStatus)) || (available ? formatAudioQuality({ quality: option.quality }) || '完整音源'
        : option.availability === 'unavailable' ? '暂不可完整播放' : '音质与可播状态待确认');
      const disabled = current || (!original && (((replace || local || fromCatalog) && !available) || option.availability === 'unavailable'));
      const action = current ? '当前来源' : original ? '重试原曲' : replace || local ? '切换' : session.search?.addToPlaylist ? '加入歌单' : inSharedRoom() ? '点这首' : available ? '播放' : '尝试播放';
      return `<div class="search-result"><div class="queue-track-info"><strong>${badge(option.platform)}${trackVipBadge(option)}</strong><small>${esc(label)}</small></div>
        <button class="button outline" type="button" data-action="version-choose" data-id="${esc(option.id)}" ${disabled ? 'disabled' : ''}>${action}</button></div>`;
    }).join('');
  }, error => {
    if (!active() || error.name === 'AbortError') return;
    dialog.querySelector('#version-status').textContent = error.message || '音源暂时无法查询。';
    dialog.querySelector('#version-options').innerHTML = '<button type="button" class="button outline" data-action="version-retry">重新查询</button>';
  });
}

async function chooseSongVersion(button) {
  const session = versionSession;
  const dialog = button.closest('dialog');
  if (!session || !session.options.some(option => option.id === button.dataset.id)) return;
  const message = dialog.querySelector('#version-status');
  if (session.client !== store || session.scope !== state.scopeVersion || state.scopeChanging
    || (session.lookup && !soloKugouLookup(session.track, state)) || ((session.replace || session.local) &&
    (state.currentId !== session.track.id || state.playbackVersion !== session.playbackVersion))) {
    message.textContent = '当前播放已更新，请返回后重新选择。';
    return;
  }
  if (session.replace && state.soloNeedsTakeover) { message.textContent = '请先在本机选择歌曲。'; return; }
  const buttons = [...dialog.querySelectorAll('[data-action="version-choose"]:enabled')];
  buttons.forEach(option => { option.disabled = true; });
  try {
    if (session.search?.addToPlaylist) {
      if (!activeSearch(session.search) || session.search.version !== session.queryVersion) return;
      await addSearchResultToPlaylist(button.dataset.id);
      if (versionSession === session && dialog.open) await dismissDialog(dialog);
      return;
    }
    const option = session.options.find(item => item.id === button.dataset.id);
    const localChoice = session.local || (session.replace && (option.id === session.track.id
      || audio?.sourcePreferences.active(session.track.id) || audio?.sourcePreferences.value.remember));
    if (localChoice) {
      if (!await audio?.chooseLocalVersion(option, session.controller.signal)) {
        message.textContent = audioStatus.message || '当前音源不可用，请重新选择。';
        return;
      }
    } else if (session.replace) await session.client.replaceSoloSource(button.dataset.id, audio?.getStatus().effectiveQuality || 'auto');
    else if (inSharedRoom()) await session.client.addTrack(button.dataset.id);
    else if (!await playSoloTrack(button.dataset.id)) return;
    if (versionSession !== session || !dialog.open) return;
    if ((session.local || session.replace) && audio?.sourcePreferences.value.remember) {
      if (!audio.sourcePreferences.pin(session.track.id, option.id)) notify('单曲记忆未能保存到本机。');
    }
    await dismissDialog(dialog);
    if (session.search && activeSearch(session.search) && session.search.version === session.queryVersion) {
      await dismissSelectedSearch();
    }
  } catch (error) {
    if (versionSession === session && dialog.open) message.textContent = error.message || '切换失败，请重试。';
  } finally { buttons.forEach(option => { option.disabled = false; }); }
}

$('#versions-dialog')?.addEventListener('close', () => {
  if ($('#versions-dialog').open) return;
  versionSession?.controller.abort();
  versionSession = null;
});

function openMyKugou() {
  const client = store;
  if (!client) return;
  const scope = state.scopeVersion;
  const room = inSharedRoom();
  closeDialogs();
  return openKugouLibrary({
    request: (path, options) => client._request(path, options, 60000),
    refresh: () => store === client && client.refreshAccountLibrary(),
    room,
    play: async (pageId, id) => {
      if (store !== client || state.scopeChanging || scope !== state.scopeVersion || room !== inSharedRoom()) {
        throw new Error('播放位置已更改，请重新打开酷狗音乐库。');
      }
      if (room) {
        await client.addTrack(id, { pageId });
        notify('已在房间点歌。');
      } else if (!await playSoloTrack(id, null, pageId)) throw new Error('播放状态已更新，请重新选择歌曲。');
    },
    connect: () => platformAuth?.open({ preferredPlatform: 'kugou' }),
    openDialog, dialogHeader, closeDialog: dismissDialog, notify, esc, icon,
  });
}
function openImport(){openDialog('import',`${dialogHeader('import','把你的歌单带过来')}<form class="dialog-body" id="import-form"><p>粘贴网易云、QQ 音乐或酷狗音乐的公开歌单链接。提交后可以关闭页面，导入结果会保存在「我的歌单」。</p><div class="import-platforms">${badge('netease')}${badge('qq')}${badge('kugou')}</div>
  ${state?.kugouDiscovery ? '<button class="button secondary wide" type="button" data-action="kugou-library">从我的酷狗导入</button>' : ''}
  <label class="form-label" for="playlist-url">歌单链接或平台 ID</label><input class="text-input" id="playlist-url" name="url" type="text" inputmode="url" placeholder="粘贴分享文字或输入 kugou:歌单ID" maxlength="3000" required/>
  <label class="playlist-import-option"><input type="checkbox" name="refreshOnOpen" aria-describedby="import-refresh-help"> <span>打开时更新</span></label>
  <p class="playlist-import-help" id="import-refresh-help">每次打开时读取原歌单。导入的歌单在同频为只读。</p>
  <p class="form-error" id="import-error" role="alert"></p><button type="submit" class="button primary wide" id="import-submit">${icon('import')}导入我的歌单</button><p class="dialog-note">每张歌单最多导入 ${MAX_IMPORT_TRACKS.toLocaleString('zh-CN')} 首。酷狗部分歌曲仅保留曲目信息，可在歌单中找同版。</p></form>`, { slide: 'up' });$('#playlist-url').focus();}
function openSmartPlaylists() {
  if (!store || !state?.user) return;
  closeDialogs();
  const dialog = openDialog('info', `${dialogHeader('info','智能歌单')}<section class="dialog-body smart-playlists"></section>`, { slide: 'up' });
  mountSmartPlaylists(dialog, store, {
    esc, platformName, newPlaylistRequestId, notify,
    play: (source, id) => source ? playSoloTrack(id, 'smart', null, null, source) : playSoloTrack(id),
    close: () => dismissDialog(dialog),
  });
}

function openCreatePlaylist({ title = '新建歌单', name = '', count, source } = {}) {
  closeDialogs();
  const dialog = openDialog('info', `${dialogHeader('info', title)}
    <form class="dialog-body" id="create-playlist-form">
      ${count === undefined ? '' : `<p class="dialog-note">按原顺序保存 ${count} 首歌曲。</p>`}
      <label class="form-label" for="new-playlist-name">歌单名称</label>
      <input class="text-input" id="new-playlist-name" name="playlistName" type="text" maxlength="80" autocomplete="off" value="${esc(name)}" required>
      <p class="form-error" id="create-playlist-error" role="alert"></p>
      <button type="submit" class="button primary wide">${source ? '保存为新歌单' : '创建歌单'}</button>
    </form>`, { slide: 'up' });
  if (source) dialog.querySelector('form').dataset.playlistSource = JSON.stringify(source);
  dialog.querySelector('#new-playlist-name').focus();
}
function openSaveQueuePlaylist() {
  if (!state?.connected || inSharedRoom() || state.scopeChanging || !state.queue.length) return;
  openCreatePlaylist({ title: '保存个人待播', name: '我的待播', count: state.queue.length,
    source: { kind: 'queue', revision: state.revision } });
}
function openCopyImportedPlaylist(id) {
  const playlist = state?.playlists.find(list => list.id === id);
  if (!state?.connected || !canRefreshPlaylist(playlist) || state.playlistOpening) return;
  const name = `${[...playlist.name].slice(0, 36).join('')}副本`;
  openCreatePlaylist({ title: '复制为可编辑歌单', name, count: playlist.tracks.length,
    source: { kind: 'playlist', id, updatedAt: playlist.updatedAt } });
}
function renderRepairProgress() {
  const root = mobileShell?.root;
  if (!root) return;
  const status = repairTask?.status;
  const tab = root.querySelector('.ms-tabs [data-ms-tab="library"]');
  tab?.toggleAttribute('data-repair-pending', !!status);
  if (status) tab?.setAttribute('aria-label', `我的音乐，歌单可用性查询${status.count}/${status.total}`);
  else tab?.removeAttribute('aria-label');
  const page = root.querySelector('.ms-page');
  const entry = page?.querySelector('[data-repair-entry]');
  if (entry) entry.hidden = !status;
  if (entry && status) {
    entry.dataset.msId = repairTask.playlist.id;
    entry.querySelector('[data-repair-name]').textContent = repairTask.playlist.name;
    entry.querySelector('[data-repair-status]').textContent = `${status.label} · ${status.count}/${status.total}`;
    const bar = entry.querySelector('progress');
    bar.max = status.total;
    bar.value = status.count;
  }
  const link = page?.querySelector('[data-ms-action="repair-playlist"]:not([data-repair-entry])');
  if (link) {
    const matching = status && link.dataset.msId === repairTask.playlist.id;
    const label = matching ? `查询进度 · ${status.count}/${status.total}` : '歌单可用性查询';
    if (link.textContent !== label) link.textContent = label;
  }
}

function clearPlaylistRepair() {
  const task = repairTask;
  if (!task) return;
  repairTask = null;
  const dialog = task.panel.closest('dialog');
  task.job.dispose();
  if (dialog?.open) dialog.close();
  renderRepairProgress();
}

function openPlaylistRepair(id) {
  const client = store;
  const owner = state?.user?.username;
  const playlist = state?.playlists.find(list => list.id === id);
  if (!owner || !playlist?.tracks.length) return;
  if (repairTask && (repairTask.job.finished || !repairTask.valid())) clearPlaylistRepair();
  if (repairTask && repairTask.playlist.id !== id) {
    if (repairTask.job.busy) return notify('正在保存，请稍后再切换歌单。');
    const previous = repairTask;
    const dialog = openDialog('info', dialogHeader('info', '切换要查询的歌单？') +
      `<div class="dialog-body"><p>「${esc(previous.playlist.name)}」的查询进度和勾选会被清空。原歌单不受影响。</p>
        <div class="settings-actions"><button class="button outline" data-repair-return>查看原任务</button>
        <button class="button primary" data-repair-switch>结束并切换</button></div></div>`, { slide: 'up' });
    dialog.querySelector('[data-repair-return]').onclick = () => openPlaylistRepair(previous.playlist.id);
    dialog.querySelector('[data-repair-switch]').onclick = () => {
      if (repairTask === previous) clearPlaylistRepair();
      openPlaylistRepair(id);
    };
    return dialog;
  }
  if (!repairTask && (!state.connected || state.playlistOpening)) return;
  closeDialogs();
  const dialog = openDialog('info', dialogHeader('info', '歌单可用性查询'), { slide: 'up' });
  if (repairTask) {
    dialog.append(repairTask.panel);
    repairTask.job.show();
    return dialog;
  }
  const panel = document.createElement('div');
  panel.className = 'dialog-body playlist-repair';
  dialog.append(panel);
  const task = { playlist, panel };
  const current = () => client === store && state?.user?.username === owner && repairTask === task;
  task.valid = () => current() && state.playlists.find(item => item.id === id)?.updatedAt === playlist.updatedAt;
  repairTask = task;
  task.job = mountPlaylistRepair(panel, playlist, async (action, data, signal, target = playlist) => {
    if (!current() || state.playlists.find(item => item.id === target.id)?.updatedAt !== target.updatedAt) {
      throw new Error('账号或歌单已更新，请重新打开歌单可用性查询。');
    }
    try {
      if (action === 'versions') {
        return await client.songVersions(target.tracks[data.index].id, { signal, remember: false });
      }
      return await client.repairPlaylist(target.id, { owner, updatedAt: target.updatedAt, action, ...data }, signal);
    } catch (error) {
      if (error.status === 401 && client === store) await returnToLogin();
      if (error.code === 'playlist-stale' && client === store) void client.refreshLibrary().catch(() => {});
      throw error;
    }
  }, current, {
    minimize: () => void dismissDialog(dialog),
    end: clearPlaylistRepair,
    onProgress(status) {
      if (!current()) return;
      const wasRunning = task.status?.running;
      task.status = status;
      renderRepairProgress();
      if (wasRunning && status && !status.running && (!dialog.open || !panel.isConnected)) {
        notify(`「${playlist.name}」${status.label}，可在「我的音乐」查看。`);
      }
    },
    onClose() {
      if (!current()) return;
      if (!task.status || task.job.finished) clearPlaylistRepair();
      else if (task.status.running) notify('正在后台查询歌单可用性，可在「我的音乐」查看进度。');
    },
  });
  return dialog;
}

function openPlaylistOrganizer(id) {
  const client = store;
  const playlist = state?.playlists.find(list => list.id === id);
  if (!state?.connected || playlist?.platform !== 'custom' || !playlist.tracks.length) return;
  const destinations = state.playlists.filter(list => list.platform === 'custom' && list.id !== id);
  const hasDuplicates = playlistDuplicateCandidates(playlist.tracks).length > 0;
  closeDialogs();
  const dialog = openDialog('info', `${dialogHeader('info', '整理歌单')}${playlistOrganizerMarkup(destinations, hasDuplicates)}`, { slide: 'up' });
  const form = dialog.querySelector('#playlist-organizer');
  mountPlaylistOrganizer(form, playlist, destinations, async body => {
    let result;
    try { result = await client.organizePlaylist(id, body); }
    catch (error) {
      if (error.status === 401 && client === store) await returnToLogin();
      if (error.code === 'playlist-stale' && client === store) void client.refreshLibrary().catch(() => {});
      throw error;
    }
    if (client !== store || !form.isConnected || !dialog.open) return;
    await dismissDialog(dialog);
    if (client !== store) return;
    if (body.action === 'reorder') notify('歌单顺序已保存。');
    else if (body.action === 'dedupe') notify(`已删除 ${body.indices.length} 首重复歌曲。`);
    else if (!result.moved) notify('所选歌曲已在目标歌单，仍保留在原歌单。');
    else notify(`已移动 ${result.moved} 首${result.skipped ? `，${result.skipped} 首已在目标歌单` : ''}。`);
    document.querySelector('.mobile-shell [data-ms-action="organize-playlist"]')?.focus({ preventScroll: true });
  });
}
function cancelSongSearchRequest(session) {
  clearTimeout(session.timer);
  session.timer = null;
  session.controller?.abort();
  session.controller = null;
  return ++session.version;
}
function cancelSearch() {
  const session = searchSession;
  searchSession = null;
  if (!session) return;
  session.stopRecognition?.();
  cancelSongSearchRequest(session);
  session.bilibili?.destroy();
  session.cleanupSheet?.();
}
function activeSearch(session){return searchSession===session&&store===session.store&&state?.user?.username===session.username&&$('#search-dialog')?.open&&Boolean($('#song-search'));}
function localSearchTracks(session){
  if(session.playlistId&&!session.addToPlaylist)return libraryPlaylists(state).find(p=>p.id===session.playlistId)?.tracks||[];
  // External search results share CATALOG for queueing; they are not personal music.
  const own=[...state.playlists.flatMap(p=>p.tracks||[]),...state.liked.map(trackById),...state.history.map(trackById)].filter(Boolean);
  return [...new Map(own.map(track=>[track.id,track])).values()];
}
function searchScopeName(session){return session.playlistId&&!session.addToPlaylist?`歌单《${session.playlistName}》`:'我的音乐';}
function searchResultType(session) {
  if (session.scope !== 'global' || session.addToPlaylist) return null;
  const type = session.resultType || 'song';
  if (session.platform === 'kugou') return state.kugouDiscovery ? type : null;
  return Object.hasOwn(catalogTypes, type) ? type : 'song';
}

function renderSearchControls(){
  const session=searchSession;if(!session||!activeSearch(session))return;
  for(const button of document.querySelectorAll('.search-scope-tabs [data-action="search-scope"]')){const active=button.dataset.scope===session.scope;button.setAttribute('aria-selected',String(active));button.tabIndex=active?0:-1;button.classList.toggle('active',active);}
  const bilibili = session.scope === 'bilibili';
  $('#search-panel').hidden = bilibili;
  $('#bilibili-search-panel').hidden = !bilibili;
  if (bilibili) return;
  for(const button of document.querySelectorAll('[data-action="search-platform"]')){const active=button.dataset.platform===session.platform;button.setAttribute('aria-pressed',String(active));button.classList.toggle('active',active);}
  const global=session.scope==='global';
  $('#search-platforms').hidden=!global;
  const searchInPlaylist=session.playlistId&&!session.addToPlaylist;
  const catalog = catalogSource(session.platform);
  const type = searchResultType(session);
  const kugou = session.platform === 'kugou';
  const detail = type === 'artist' || type === 'album';
  $('#search-kinds').hidden = !type;
  if (!session.roomSheet && !session.addToPlaylist) {
    $('#search-title').textContent = type && type !== 'song' ? '搜索' + kugouTypes[type] : '搜索歌曲';
  }
  $('#song-recognition-open').hidden = !global || (type && type !== 'song');
  $('#song-search-form').hidden = type === 'charts';
  for (const button of document.querySelectorAll('#search-kinds button')) {
    button.hidden = !kugou && !Object.hasOwn(catalogTypes, button.dataset.kind);
    const selected = button.dataset.kind === type;
    button.setAttribute('aria-pressed', String(selected));
    button.classList.toggle('active', selected);
  }
  const field = $('#song-search');
  const allowKugou = state.kugouDiscovery && global && ['all', 'kugou'].includes(session.platform) && (!type || type === 'song');
  field.maxLength = allowKugou ? 1000 : 80;
  const searchLabel = type ? '搜索' + (kugou ? '酷狗' : '') + kugouTypes[type] : '';
  field.placeholder = type && type !== 'song' ? searchLabel + '…'
    : allowKugou ? '搜索歌曲或粘贴酷狗单曲链接…'
    : global ? '搜索歌名、歌手或专辑…' : searchInPlaylist ? '搜索这张歌单里的歌曲…' : '搜索我的歌单、收藏和最近播放…';
  field.setAttribute('aria-label', searchLabel || (global ? '全平台搜索歌曲' : searchInPlaylist ? '搜索当前歌单' : '搜索我的音乐'));
  $('#search-scope-description').textContent = detail
    ? session.platform === 'all' ? `搜索网易云、QQ 音乐${state.kugouDiscovery ? '和酷狗' : ''}的${kugouTypes[type]}。` : `查看${platformName(session.platform)}的${kugouTypes[type]}资料和曲目。`
    : global && catalog
    ? type && type !== 'song' ? type === 'playlist' ? '可将公开歌单导入「我的音乐」。' : `查看酷狗${kugouTypes[type]}和收录歌曲。`
      : session.platform === 'kugou' ? '选择「酷狗点播」可直接播放，完整播放权限以酷狗返回为准。'
      : `${catalog.name}提供曲目信息，站内音频来自授权曲库。`
    : session.addToPlaylist
      ? global ? `搜索歌曲，加入《${session.playlistName}》。` : '从我的音乐中选择歌曲加入这张歌单。'
      : global ? (session.platform === 'all' ? `综合搜索查询网易云、QQ 音乐、酷狗、B 站。` : `搜索${platformName(session.platform)}曲库。`)
      : session.playlistId ? `仅搜索${searchScopeName(session)}，不会查询平台曲库。` : '仅搜索已导入歌单、收藏和最近播放。';
  $('#search-panel').setAttribute('aria-labelledby',global?'search-scope-global':'search-scope-local');
}
// While another song is queued, an unreleased pointer or Space key still
// belongs to its original button.
function updateSearchRows(session, list, empty, rows) {
  const previous = session.renderedRows;
  session.renderedRows = empty ? null : { list, version: session.version, rows };
  if (empty || previous?.list !== list || previous.version !== session.version
    || list.childElementCount !== previous.rows.length) {
    list.innerHTML = empty || rows.join('');
    return;
  }
  rows.forEach((markup, index) => {
    if (markup === previous.rows[index]) return;
    const row = list.children[index];
    if (row) row.outerHTML = markup;
    else list.insertAdjacentHTML('beforeend', markup);
  });
  while (list.childElementCount > rows.length) list.lastElementChild.remove();
}
function renderSearchResults(){
  const session=searchSession;if(!session||!activeSearch(session))return;
  if (session.stopRecognition && state.scopeVersion !== session.recognitionScope) session.stopRecognition();
  if(session.scope==='bilibili'){session.bilibili?.refreshPlaylist();return;}
  let results=session.results,localTotal=0;
  if(session.scope==='local'){const words=session.query.trim().toLocaleLowerCase();const matches=localSearchTracks(session).filter(t=>`${t.title} ${t.artist} ${t.album}`.toLocaleLowerCase().includes(words));localTotal=matches.length;results=matches.slice(0,80);}
  const playlistTrackIds=session.addToPlaylist ? state.playlists.find(playlist=>playlist.id===session.playlistId)?.tracks.map(t=>t.id) : undefined;
  const alreadyAdded=new Set(playlistTrackIds);
  const recognized = session.scope === 'global' && session.query === session.recognized;
  const signature=JSON.stringify([recognized && state.liked,session.scope,session.query,session.platform,session.resultType,session.phase,session.error,session.platforms,results,playlistTrackIds,session.playlistFeedback,session.queueError,state.currentId,state.queue,state.roomPlayback,state.connected,state.playbackScope,state.sourceSharing?.kugou?.active,localTotal]);
  if(signature===session.renderKey)return;session.renderKey=signature;
  const focusedResult=document.activeElement?.closest('#search-results button');
  const global=session.scope==='global',loading=global&&['waiting','loading'].includes(session.phase);
  const resultList = $('#search-results');
  const type = searchResultType(session);
  if (type && session.phase !== 'invalid-link' && (type !== 'song' || (session.platform === 'kugou' && !session.query.trim() && session.phase !== 'idle'))) {
    const kind = type === 'song' ? 'hot' : type;
    const name = kind === 'hot' ? '热搜' : kugouTypes[kind];
    const source = session.platform === 'all' ? '综合' : platformName(session.platform);
    const failures = session.platforms.filter(p => p.state === 'error').map(p => platformName(p.platform));
    const retry = session.error || (failures.length && !results.length);
    session.versions = new Map();
    const empty = session.phase === 'idle' ? `输入${name}名称开始搜索。`
      : loading ? `正在搜索${name}…` : `暂时没有找到匹配的${name}。`;
    $('#search-results-label').textContent = `${source} · ${name}${results.length ? ' · ' + results.length : ''}`;
    $('#search-feedback').textContent = session.error || (failures.length ? failures.join('、') + '暂时无法搜索。' : '');
    resultList.setAttribute('aria-busy', String(loading));
    resultList.innerHTML = retry ? '<button class="button outline" data-action="search-retry">重新加载</button>'
      : results.length ? kugouDiscoveryRows(kind, results, esc) : `<div class="empty-state">${empty}</div>`;
    session.renderedRows = null;
    return;
  }
  const groupable = global && session.platform === 'all' && !session.addToPlaylist;
  const groups = groupable ? groupSongVersions(results) : results.map(track => [track]);
  const roomRequest = track => !session.addToPlaylist && roomKugouRequest(track, state);
  const searchRank = track => track.catalogOnly && !roomRequest(track) ? 2 : 0;
  const rows = groups.flatMap(group => new Set(group.map(track => track.platform)).size > 1
    ? [group.slice().sort((a, b) => searchRank(a) - searchRank(b))] : group.map(track => [track]));
  session.versions = new Map(rows.filter(group => group.length > 1).map(group => [group[0].id, group.map(track => track.id)]));
  resultList.setAttribute('aria-busy',String(loading));
  const countLabel = rows.length < results.length
    ? `${rows.length} 首（合并前 ${results.length} 条）`
    : `${rows.length} 首结果`;
  $('#search-results-label').textContent = global
    ? `${session.platform === 'all' ? '综合' : platformName(session.platform)} · ${countLabel}`
    : `${searchScopeName(session)} · ${localTotal} 首${localTotal > 80 ? '，显示前 80 首' : ''}`;
  const failures=session.platforms.filter(p=>p.state==='error');
  const feedback = session.queueError || session.playlistFeedback || session.error;
  const searchFeedback = loading ? '正在搜索歌曲…'
    : global && failures.length ? `${failures.map(p => platformName(p.platform)).join('、')}暂时无法搜索${results.length ? '，以下显示已返回的结果。' : '，请稍后重试。'}`
    : global && rows.length && catalogSource(session.platform)
      ? results.some(roomRequest) ? '本房间有成员开启了酷狗共享，你也可以点歌。能否播放整首以酷狗授权为准。'
      : results.some(track => track.catalogOrigin === 'kugou') ? '点播时会核对整曲权限，受限版本可用「找同版」。'
      : results.some(track => track.catalogOrigin === 'kugou-cloud') ? '标有「酷狗云盘」的歌曲来自站点共享的上传文件。'
      : results.some(track => !track.catalogOnly) ? '标有「授权曲库」的歌曲可在同频播放。' : '未匹配到授权音频，可打开原曲页或查找同版本。'
    : global && rows.length && session.phase === 'ready' && !session.roomSheet ? `已找到 ${rows.length} 首歌曲${session.addToPlaylist ? '。' : '，完整播放与音质以平台权限为准。'}` : '';
  $('#search-feedback').textContent = feedback || searchFeedback;
  let empty='';
  if(loading)empty='<div class="empty-state search-loading">正在查询平台曲库…</div>';
  else if(global&&(session.error||(!results.length&&failures.length)))empty='<div class="empty-state">这次搜索没有完成。<button class="button outline" data-action="search-retry">重新搜索</button></div>';
  else if(global&&session.phase==='idle')empty='<div class="empty-state">输入歌名或歌手开始搜索。<br>也可以按 Enter 立即搜索。</div>';
  else if(!results.length)empty=`<div class="empty-state">${global?'没有找到匹配的歌曲，试试歌名或歌手。':session.query?'没有匹配的歌曲。':'这里还没有歌曲。'}${!global?'<button class="button outline" data-action="search-scope" data-scope="global">去全平台搜索</button>':''}</div>`;
  const markup = empty ? [] : rows.map(([t, ...versions]) => {
    const current=state.currentId===t.id,queued=roomRequestIds(state).includes(t.id);
    const random=isRandomRoom(state);
    const added = session.addToPlaylist ? alreadyAdded.has(t.id) : roomTrackAdded(state,t.id);
    const solo = !inSharedRoom() && !session.addToPlaylist;
    const label = session.addToPlaylist ? (added ? '已加入' : '加入歌单') : random ? added ? '已在点歌池' : '加入点歌池' : current ? '当前歌曲' : queued ? (solo?'已在待播':'已在房间') : solo?'加入待播':'点这首';
    const destination = session.addToPlaylist ? '歌单' : random?'点歌池':solo?'待播列表':'房间';
    const disabled = added || state.connected === false || (session.addToPlaylist && !playlistTrackIds);
    const playNext = solo ? `<button class="button outline" type="button" data-action="solo-next" data-id="${esc(t.id)}"
      title="下一首播放" aria-label="下一首播放：${esc(t.title)}" ${current||!state.connected?'disabled':''}>${icon('next')}</button>` : '';
    const saveToPlaylist = solo ? `<button class="button outline" type="button" data-action="save-solo-track" data-id="${esc(t.id)}"
      title="存到歌单" aria-label="存到歌单：${esc(t.title)}" ${state.connected?'':'disabled'}>${icon('saveTrack')}</button>` : '';
    const sources = versions.length ? `<button type="button" class="button outline version-source-link" data-action="search-versions" data-id="${esc(t.id)}">${new Set([t, ...versions].map(track => track.platform)).size} 个来源</button>` : '';
    const catalog = catalogSource(t.platform);
    const catalogLabel = catalog ? ` · ${catalogTrackLabel(t, session.addToPlaylist ? null : state) || catalog.name}` : '';
    const lookup = solo && soloKugouLookup(t, state);
    const browse = !lookup && canBrowseCatalog(t, state);
    const detailLink = (view, text) => browse && text
      ? `<button type="button" class="mp-search-link" data-action="search-music-page" data-view="${view}" data-id="${esc(t.id)}" aria-haspopup="dialog">${esc(text)}</button>`
      : esc(text);
    const summary = `<img class="queue-cover" data-artwork-track="${esc(t.id)}" src="${safeImage(t.cover || neteaseArtworkPath(t.id))}" alt="" width="40" height="40" loading="lazy" referrerpolicy="no-referrer"/><span class="queue-track-info"><strong><span class="song-name">${esc(t.title)}</span>${badge(t.platform)}${trackVipBadge(global ? t : trackById(t.id) || t)}</strong><small>${detailLink('artist',t.artist)} · ${formatTime(t.duration)}${catalog && !t.catalogOnly ? catalogLabel : ''}</small>${t.album?`<span class="search-result-album">${detailLink('album',t.album)}</span>`:''}${lookup ? '' : sources}</span>`;
    const info = lookup
      ? `<button type="button" class="queue-track catalog-find" data-action="search-versions" data-id="${esc(t.id)}" aria-haspopup="dialog" aria-label="查找${esc(t.title)}的同版本" ${state.connected?'':'disabled'}>${summary}<span class="button outline">找同版</span></button>`
      : `<div class="queue-track">${summary}</div>`;
    if (catalog && t.catalogOnly && !roomRequest(t)) {
      return `<div class="search-result catalog-result">${info}
        <div class="catalog-actions">
          <a class="button outline" href="${esc(catalog.link(t.sourceId))}" target="_blank" rel="noopener noreferrer" aria-label="在${catalog.name}打开${esc(t.title)}">原曲页 ↗</a>
          ${lookup ? '' : `<button class="button outline" type="button" data-action="search-versions" data-id="${esc(t.id)}" aria-label="查找${esc(t.title)}的同版本" ${state.connected?'':'disabled'}>找同版</button>`}
        </div></div>`;
    }
    const favorite = recognized && !session.addToPlaylist ? `<button class="button outline" type="button" data-action="like" data-id="${esc(t.id)}"
      aria-label="收藏：${esc(t.title)}" aria-pressed="${state.liked.includes(t.id)}" ${state.connected?'':'disabled'}>${icon('heart')}</button>` : '';
    return `<div class="search-result">${info}<div class="solo-search-actions"${solo?' data-solo-search':''}>${solo?`<button class="button outline" type="button" data-action="solo-play" data-id="${esc(t.id)}" aria-label="播放：${esc(t.title)}" ${state.connected?'':'disabled'}>${icon('play')}</button>`:''}${playNext}${favorite}${saveToPlaylist}<button class="button outline" data-action="${session.addToPlaylist?'playlist-add-track':'add'}" data-id="${esc(t.id)}" aria-label="将${esc(t.title)}（${platformName(t.platform)}）加入${destination}" title="${label}" ${disabled?'disabled':''}>${icon(added?'check':'plus')}<span>${label}</span></button></div></div>`;
  });
  updateSearchRows(session, resultList, empty, markup);
  if (focusedResult && !focusedResult.isConnected) {
    const { id, action }=focusedResult.dataset;
    const replacement=[...resultList.querySelectorAll('button')].find(button=>button.dataset.id===id && button.dataset.action===action && !button.disabled);
    (replacement||(session.roomSheet ? $('#search-dialog [data-action="close-dialog"]') : $('#song-search')))?.focus({preventScroll:true});
  }
}
function queueSongSearch(immediate=false){
  const session=searchSession;if(!session||!activeSearch(session)||session.scope==='bilibili'||session.composing)return;
  const version=cancelSongSearchRequest(session);
  if (session.roomSheet) $('#search-results').scrollTop = 0;
  session.query=$('#song-search').value;session.error='';session.queueError='';session.playlistFeedback='';session.platforms=[];session.results=[];
  $('#kugou-hints').replaceChildren();
  if(session.scope==='local'){session.phase='ready';renderSearchResults();return;}
  const query=session.query.trim();
  const type = searchResultType(session);
  const discovery = session.platform === 'kugou' && (type === 'song' ? (!query && 'hot') : type);
  const hash = (!type || type === 'song') && state.kugouDiscovery && ['all', 'kugou'].includes(session.platform) && kugouLinkHash(query);
  if (!query && !['hot', 'charts'].includes(discovery)) {session.phase='idle';renderSearchResults();return;}
  if (state.kugouDiscovery && discovery !== 'charts' && /https?:\/\/(?:[\w-]+\.)?kugou\.com\//i.test(query) && (!hash || discovery)) {
    session.phase = 'error';
    session.error = '单曲请在「综合」或酷狗「歌曲」中粘贴含 hash 的链接，也可直接搜索歌名。歌单链接请在「我的音乐」中导入。';
    renderSearchResults();
    return;
  }
  if (discovery !== 'charts' && [...query].length > 80 && !(hash && !discovery)) {session.phase='error';session.error='搜索内容最多 80 个字。';renderSearchResults();return;}
  session.phase='waiting';renderSearchResults();
  const run=async()=>{
    if(!activeSearch(session)||version!==session.version)return;
    session.controller=new AbortController();session.phase='loading';renderSearchResults();
    try{
      const signal = session.controller.signal;
      if (discovery) {
        const { items } = await session.store.kugouDiscovery({ type: discovery, q: query }, { signal });
        if (!activeSearch(session) || version !== session.version) return;
        session.results = items;
        session.phase = 'ready';
        return;
      }
      if (type === 'song' && session.platform === 'kugou' && !hash && !/https?:\/\//i.test(query)) {
        void session.store.kugouDiscovery({ type: 'suggest', q: query }, { signal }).then(({ items }) => {
          if (!activeSearch(session) || version !== session.version) return;
          $('#kugou-hints').innerHTML = kugouDiscoveryRows('suggest', items.filter(item => item.title !== query), esc);
        }).catch(() => {}); // Suggestions never block the song results.
      }
      const result=await session.store.searchTracks(query,{
        platform:session.platform, kind:type || 'song', signal,
      });
      if(!activeSearch(session)||version!==session.version)return;
      session.results = type && type !== 'song' ? result.items : result.tracks;
      session.platforms = result.platforms;
      session.phase = 'ready';
    }catch(error){
      if(!activeSearch(session)||version!==session.version)return;
      if(error?.status===401){report(error);return;}
      session.phase=error?.name==='AbortError'?'idle':'error';session.error=error?.name==='AbortError'?'':error.message||'平台暂时无法搜索，请稍后重试。';
    }finally{if(activeSearch(session)&&version===session.version)renderSearchResults();}
  };
  if(immediate)run();else session.timer=setTimeout(run,350);
}
function changeSearchScope(scope) {
  const session = searchSession;
  if (!session || !activeSearch(session) || !['global', 'local', 'bilibili'].includes(scope) || scope === session.scope) return;
  session.bilibili?.destroy();
  session.bilibili = null;
  session.scope = scope;
  renderSearchControls();
  if (scope === 'bilibili') {
    cancelSongSearchRequest(session);
    session.composing = false;
    session.bilibili = new BilibiliLibrary(session.store, {
      container: $('#bilibili-search-panel'),
      playlistId: session.addToPlaylist ? session.playlistId : null,
      silenceMainAudio: () => audio?.silenceForPreview(),
      onQueued: session.roomSheet ? track => { void finishRoomSearch(session, track.title); } : undefined,
    });
  } else queueSongSearch(true);
}
function openSearch(context){
  const explicit=context&&typeof context==='object';
  const playlist=explicit?libraryPlaylists(state).find(p=>p.id===context.playlistId):currentPlaylist();
  const scope=explicit&&context.scope?context.scope:playlist?'local':'global';
  const addToPlaylist = context?.addToPlaylist === true && playlist?.platform === 'custom';
  if (context?.addToPlaylist && !addToPlaylist) return;
  const trigger = context?.opener || document.activeElement;
  const opener = trigger?.matches('button, [role="button"], a[href]') ? trigger : null;
  const openerPage = opener?.closest('.ms-page');
  const openerView = openerPage?.dataset.view;
  const roomSheet = context?.roomSheet === true && document.body.classList.contains('compact-music-ui');
  const header = roomSheet ? `<div class="dialog-header"><h2 id="search-title">点歌</h2>
    <button type="button" class="room-search-grip" aria-expanded="false" aria-label="展开搜索面板"></button>
    <button type="button" class="icon-button" data-action="close-dialog" aria-label="关闭" autofocus>${icon('close')}</button></div>`
    : dialogHeader('search', addToPlaylist ? '添加歌曲' : '搜索歌曲');
  let cleanupSheet;
  openDialog('search', `${header}
    <div class="dialog-body song-search-body">
      <div class="search-scope-tabs" role="tablist" aria-label="搜索范围">
        <button id="search-scope-global" type="button" role="tab" aria-controls="search-panel" data-action="search-scope" data-scope="global">全平台</button>
        <button id="search-scope-local" type="button" role="tab" aria-controls="search-panel" data-action="search-scope" data-scope="local">${playlist && !addToPlaylist ? '歌单内' : '我的音乐'}</button>
        <button id="search-scope-bilibili" type="button" role="tab" aria-controls="bilibili-search-panel" data-action="search-scope" data-scope="bilibili">B 站搜索</button>
      </div>
      <section id="search-panel" class="song-search-panel" role="tabpanel">
        <p id="search-scope-description" class="search-scope-description"></p>
        <form id="song-search-form" class="song-search-form" role="search">
          <label class="search-field">${icon('search')}<input id="song-search" type="search" maxlength="80" autocomplete="off" enterkeyhint="search" aria-describedby="search-scope-description"/><button type="submit" class="search-submit" aria-label="开始搜索">搜索</button></label>
          <button id="song-recognition-open" type="button" aria-label="听歌识曲" title="听歌识曲" aria-haspopup="dialog">
            <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 10v4m4-8v12m5-15v18m5-14v10m4-7v4"/></svg>识曲
          </button>
        </form>
        <div id="search-platforms" class="search-platforms" role="group" aria-label="音乐平台">
          <button type="button" data-action="search-platform" data-platform="all">综合</button>
          <button type="button" data-action="search-platform" data-platform="netease">网易云</button>
          <button type="button" data-action="search-platform" data-platform="qq">QQ 音乐</button>
          <button type="button" data-action="search-platform" data-platform="kugou">酷狗</button>
        </div>
        <div id="search-kinds" class="search-platforms" role="group" aria-label="搜索分类" hidden>
          ${Object.entries(kugouTypes).map(([kind, label]) => `<button type="button" data-action="search-kind" data-kind="${kind}">${label}</button>`).join('')}
        </div>
        <div id="kugou-hints"></div>
        <div id="search-results-label" class="search-label"></div>
        <p id="search-feedback" class="search-feedback" role="status" aria-live="polite"></p>
        <div id="search-results" class="search-results" aria-busy="false"></div>
      </section>
      <section id="bilibili-search-panel" class="song-search-panel" role="tabpanel" aria-labelledby="search-scope-bilibili" hidden></section>
    </div>`, {
    slide: roomSheet,
    prepare(dialog) {
      dialog.classList.add('song-search-dialog');
      if (roomSheet) {
        dialog.classList.add('room-search-sheet');
        cleanupSheet = attachRoomSearchSheet(dialog);
      }
    },
  });
  searchSession={store,username:state.user.username,playlistId:playlist?.id||null,playlistName:playlist?.name||'',addToPlaylist,roomSheet,cleanupSheet,opener,openerPage,openerView,playlistFeedback:'',queueError:'',scope:scope==='local'?'local':'global',platform:'all',query:'',phase:scope==='local'?'ready':'idle',results:[],platforms:[],error:'',version:0,controller:null,timer:null,renderKey:null,composing:false};
  const session = searchSession;
  const identify = $('#song-recognition-open');
  identify.onclick = () => {
    if (!activeSearch(session) || session.scope !== 'global') return;
    session.recognitionScope = state.scopeVersion;
    session.stopRecognition = openRecognition(identify, query => {
      if (!activeSearch(session) || state.scopeVersion !== session.recognitionScope) return;
      session.platform = 'all';
      session.resultType = 'song';
      session.recognized = query;
      $('#song-search').value = query;
      renderSearchControls();
      queueSongSearch(true);
    }, icon('close'));
  };
  renderSearchControls();renderSearchResults();
  if (!roomSheet) $('#song-search').focus();
}
async function dismissSelectedSearch() {
  const dialog = $('#search-dialog');
  if (!androidShell) return dismissDialog(dialog);
  // WebView dispatches Back asynchronously. An action already on its way to
  // close search can otherwise reach the root after the committed selection
  // has closed it, destroying the player. Allow just one such late event.
  const pending = androidSearchReturn = { until: 0 };
  await dismissDialog(dialog);
  // Software composition can take over a second to deliver a native Back
  // queued while the last frame still showed the search results.
  if (androidSearchReturn === pending && !dialog.open) pending.until = performance.now() + 2000;
}
async function finishRoomSearch(session, title) {
  if (activeSearch(session)) await dismissSelectedSearch();
  if (store === session.store) notify(`《${title}》${isRandomRoom(state)?'已加入点歌池':'已点给房间'}`);
}
async function addSearchResultToPlaylist(id) {
  const session = searchSession;
  if (!session?.addToPlaylist || !activeSearch(session)) return;
  try {
    const playlist = await session.store.addPlaylistTrack(session.playlistId, id);
    if (activeSearch(session)) session.playlistFeedback = `已加入《${playlist.name}》。`;
  } catch (error) {
    if (error.status === 401) { report(error); return; }
    if (activeSearch(session)) session.playlistFeedback = error.message || '暂时无法加入歌单，请重试。';
  }
  if (activeSearch(session)) renderSearchResults();
}
function openBilibiliTool(mode, id) {
  if (!store?.getState().user) return;
  const track = id ? trackById(id) : null;
  if (mode === 'preview' && track?.platform !== 'bilibili') return;
  closeDialogs();
  bilibiliLibrary?.destroy();
  bilibiliLibrary = new BilibiliLibrary(store, { mode, track, silenceMainAudio: () => audio?.silenceForPreview() });
  return bilibiliLibrary.dialog;
}
function openSettings() {
  if (!inSharedRoom()) return;
  openDialog('settings', `${dialogHeader('settings', '房间设置')}<form class="dialog-body" id="room-form" data-scope-version="${state.scopeVersion}" data-room-id="${esc(state.joinedRoom?.id || '')}">
    <label class="form-label" for="room-name">房间名称</label><input class="text-input" id="room-name" name="roomName" value="${esc(state.roomName)}" maxlength="24" required/>
    ${roomPlaybackSettings(state.roomPlayback?.mode)}
    <p class="form-error" id="settings-error" role="alert"></p><div class="settings-actions"><button type="submit" class="button primary">保存设置 ${icon('check')}</button></div>
  </form>`, { slide: true });
}
function openInfo() {
  openDialog('info', `${dialogHeader('info','播放与音源说明')}
    <div class="dialog-body playback-info" tabindex="-1" autofocus>
      <p>网易云和 QQ 音乐由浏览器直接播放，B 站音轨通过同频的登录会话转送。在线酷狗会员主动开启增益后，房间成员可点播对应曲目。播放时优先使用自己的音源，整曲和音质以酷狗当次授权为准。酷狗云盘和授权曲库只播放站点已共享的文件。</p>
      <ul class="info-list">
        <li>${icon('check')}你的歌单与收藏，按用户名保存</li>
        <li>${icon('check')}一起听时共享房间的播放进度和待播列表</li>
        <li>${icon('check')}超过在线人数一半，即可切歌</li>
        <li>${icon('sparkles')}点开封面，切换沉浸歌词</li>
      </ul>
      <p class="playback-info-note">公开音源可能受平台权限、版权或地区影响。可在音乐账号中扫码连接；实际音质以平台返回为准。</p>
    </div>
    <footer class="playback-info-actions">
      <button class="button outline" data-action="music-accounts">音乐账号</button>
      <button class="button primary" data-action="close-dialog">回到音乐里 ${icon('arrow')}</button>
    </footer>`, { slide: 'up' });
}

async function openMusicAccounts() {
  if (!state?.user || !platformAuth) return;
  const auth = platformAuth;
  await Promise.all([...document.querySelectorAll('dialog[open]:not(.platform-auth-dialog):not(.ms-profile-dialog)')].map(dismissDialog));
  if (auth === platformAuth) auth.open();
}
function refreshQualityDialog(dialog = $('#info-dialog[open]')) {
  const select = dialog?.querySelector('#device-quality-select');
  if (!select) return;
  dialog.querySelector('#device-weak-network').checked = audioStatus.weakNetwork === true;
  dialog.querySelector('#device-gapless').checked = audioStatus.gapless === true;
  const fade = dialog.querySelector('#smart-crossfade');
  if (fade.value !== audioStatus.crossfade) fade.value = audioStatus.crossfade || 'off';
  dialog.querySelector('#smart-crossfade-help').hidden = fade.value !== 'auto';
  const feedback = dialog.querySelector('#smart-crossfade-status');
  const message = audio?.crossfadeStatus() || '';
  if (feedback.textContent !== message) feedback.textContent = message;
  const normalization = dialog.querySelector('#device-loudness');
  normalization.checked = audioStatus.loudnessNormalization === true;
  const normalizationStatus = dialog.querySelector('#device-loudness-status');
  const loudness = normalization.checked && audioStatus.kind === 'full' && audioStatus.state !== 'error'
    ? Number.isFinite(audioStatus.loudnessGainDb) ? '当前音源的响度已校准。' : '当前音源未提供响度数据，保留原音量。'
    : '按歌曲响度调节，减少切歌时的音量差。';
  if (normalizationStatus.textContent !== loudness) normalizationStatus.textContent = loudness;
  updateAudioQualitySelect(select, audioStatus);
  syncAudioChoice(select);
  syncAudioChoice(fade);
  const loading = audioStatus.state === 'loading';
  const current = dialog.querySelector('#device-quality-current');
  const actual = formatAudioQuality(audioStatus) || (loading ? '正在获取音源…' : '播放后显示');
  const reason = dialog.querySelector('#device-quality-reason');
  const explanation = [audioStatus.sourceReason, audioQualityExplanation(audioStatus, { includeActual: false })].filter(Boolean).join(' ');
  if (current.textContent !== actual) current.textContent = actual;
  if (reason.textContent !== explanation) reason.textContent = explanation;
  reason.hidden = !explanation;
}
function openThemePicker() {
  const { theme: current, font } = document.documentElement.dataset;
  const fontOptions = fonts.map(({ id, name }) => `<label class="theme-option">
    <input type="radio" name="tongpin-font" value="${id}" ${font === id ? 'checked' : ''}>
    <span class="theme-option-name">${name}</span>
  </label>`).join('');
  const options = themes.map(({ id, name }) => `<label class="theme-option" data-theme-swatch="${id}">
    <input type="radio" name="tongpin-theme" value="${id}" ${current === id ? 'checked' : ''}>
    <span class="theme-option-preview" aria-hidden="true">
      <span class="theme-option-preview-nav"></span>
      <span class="theme-option-preview-card"></span>
      <span class="theme-option-preview-dot"></span>
    </span>
    <span class="theme-option-name">${name}</span>
  </label>`).join('');
  const dialog = openDialog('info', `${dialogHeader('info', '外观主题')}
    <div class="dialog-body theme-appearance-picker">
      <fieldset class="theme-picker">
        <legend>配色</legend>
        ${options}
      </fieldset>
      <fieldset class="theme-picker theme-fonts">
        <legend>字体</legend>
        ${fontOptions}
      </fieldset>
    </div>`, { slide: 'up' });
  const picker = dialog.querySelector('.theme-appearance-picker');
  picker.addEventListener('change', event => {
    if (event.target.name === 'tongpin-theme') setTheme(event.target.value);
    if (event.target.name === 'tongpin-font') setFont(event.target.value);
  });
  picker.querySelector('input:checked')?.focus({ preventScroll: true });
}
function openFeedbackLocation() {
  if (!store) return;
  void mobileShell?.selectTab('me').then(() => mobileShell?.root?.querySelector('[data-ms-action="bug-feedback"]')?.focus());
}

async function submitPlaybackFeedback(button) {
  const client = store;
  if (!client || pendingFeedback === client) return;
  const announce = message => {
    const status = button.closest('dialog[open]')?.querySelector('.feedback-status');
    if (status) status.textContent = message;
    else notify(message);
  };
  const remaining = Math.ceil((feedbackRetryAt - Date.now()) / 1000);
  if (remaining > 0) {
    announce(`每两分钟可反馈一次，请在 ${remaining} 秒后再试。`);
    return;
  }
  pendingFeedback = client;
  button.setAttribute('aria-busy', 'true');
  announce('正在发送播放反馈…');
  try {
    const media = audio?.audio;
    const result = await client.submitPlaybackFeedback(media ? {
      currentTime: audio.currentTime,
      readyState: media.readyState,
      networkState: media.networkState,
      mediaErrorCode: media.error?.code,
      paused: media.paused,
    } : {});
    if (client !== store) return;
    if (result.retryAfter > 0) feedbackRetryAt = Date.now() + result.retryAfter * 1000;
    if (result.accepted) announce('播放反馈已发送。');
    else announce(result.retryAfter > 0
      ? `每两分钟可反馈一次，请在 ${result.retryAfter} 秒后再试。`
      : '每两分钟可反馈一次，请稍后再试。');
  } catch {
    if (client === store) announce('反馈暂未发送，请检查网络连接后重试。');
  } finally {
    if (pendingFeedback === client) pendingFeedback = null;
    button.removeAttribute('aria-busy');
  }
}

function openAppDownloads() {
  const desktop = Boolean(window.tongpinDesktop);
  const base = androidShell || iosShell || desktop ? 'https://music.otisuki.xyz/app-downloads/' : appPath('app-downloads/');
  const packages = [
    ['macOS', `Apple 芯片 · ${TONGPIN_VERSION} 测试版`, 'DMG', base + `Tongpin-${TONGPIN_VERSION}-Mac-arm64.dmg`],
    ['Windows', `x64 · ${TONGPIN_VERSION} 自解压测试版`, 'EXE', base + `Tongpin-${TONGPIN_VERSION}-Windows-x64.exe`],
    ['Android', `手机和平板 · ${TONGPIN_VERSION}`, 'APK', ANDROID_DOWNLOAD_URL],
  ];
  const rows = packages.map(([platform, detail, format, url]) => {
    const content = `${icon('import')}${desktop ? '复制' : '下载'} ${format}`;
    const action = desktop
      ? `<button class="button outline" type="button" data-copy-url="${esc(url)}" aria-label="复制 ${platform} ${format} 下载链接">${content}</button>`
      : `<a class="button outline" href="${esc(url)}" download aria-label="下载 ${platform} ${format}">${content}</a>`;
    return `<div class="app-download-row">
      <div><strong>${platform}</strong><small>${detail}</small></div>
      ${action}
    </div>`;
  }).join('');
  const dialog = openDialog('info', `${dialogHeader('info', 'App 下载')}
    <div class="dialog-body app-downloads">${rows}
      ${desktop ? '<p class="form-hint" role="status">复制链接后，在浏览器中打开即可下载。</p>' : ''}
    </div>`, { slide: true });
  for (const button of dialog.querySelectorAll('[data-copy-url]')) {
    button.onclick = async () => {
      const status = dialog.querySelector('[role="status"]');
      try {
        await navigator.clipboard.writeText(button.dataset.copyUrl);
        status.textContent = '下载链接已复制，请在浏览器中打开。';
      } catch {
        status.textContent = button.dataset.copyUrl;
      }
    };
  }
}

function openContact() {
  const row = (label, number) => `<div class="contact-row">
    <label>${label}<input readonly value="${number}" aria-label="${label}"></label>
    <button type="button" class="button outline" aria-label="复制${label}">复制</button>
  </div>`;
  const dialog = openDialog('info', `${dialogHeader('info', '联系我')}
    <div class="dialog-body contact-body">
      ${row('我的 QQ', '2593956137')}
      ${row('QQ 群号', '203610804')}
      <button type="button" class="contact-qr" aria-expanded="false" aria-label="查看群二维码原图">
        <img src="${appPath('assets/qq-group.png')}" alt="同频 QQ 群二维码" width="1284" height="2289">
      </button>
      <div class="contact-tip" role="status">用 QQ 扫码加群，点击二维码查看原图。</div>
    </div>`, { slide: true });
  const status = dialog.querySelector('.contact-tip');
  const qr = dialog.querySelector('.contact-qr');
  qr.onclick = () => {
    const expanded = qr.getAttribute('aria-expanded') !== 'true';
    qr.setAttribute('aria-expanded', String(expanded));
    qr.setAttribute('aria-label', expanded ? '收起原图' : '查看群二维码原图');
    status.textContent = expanded ? '再次点击图片可收起原图。' : '用 QQ 扫码加群，点击二维码查看原图。';
  };
  for (const item of dialog.querySelectorAll('.contact-row')) {
    const field = item.querySelector('input');
    const button = item.querySelector('button');
    button.onclick = async () => {
      try {
        await navigator.clipboard.writeText(field.value);
        status.textContent = field.getAttribute('aria-label') + '已复制。';
      } catch {
        field.focus();
        field.select();
        status.textContent = '已选中号码，请使用系统复制。';
      }
    };
  }
}

function openSource() {
  openDialog('info', `${dialogHeader('info', '开源许可证与源码')}<div class="dialog-body">
    <p>同频和 Folia 歌词渲染均按 GNU AGPL 3.0 发布。感谢 Folia 及其贡献者。</p>
    <p><a href="${appPath('open-source.html')}"${androidShell ? '' : ' target="_blank" rel="noopener noreferrer"'}>查看许可证与下载此版本的源码</a></p>
    <p><a href="https://github.com/OtiXYZ/ListenTogether"${androidShell ? '' : ' target="_blank" rel="noopener noreferrer"'}>同频代码仓库</a></p>
  </div>`, { slide: true });
}

const sourcePreferencesButton = '<button type="button" class="button outline wide" data-action="source-preferences">音源优先级</button>';
function openCurrentVersions(from) {
  openSongVersions(state?.current, { replace: !inSharedRoom(), local: inSharedRoom(), from });
}

function openPlaybackDetails(from) {
  if (!audio) return;
  if ($('#playback-details-dialog').open) {
    if (from?.open) backDialogCard(from);
    return;
  }
  const player = audio;
  openDialog('playback-details', dialogHeader('playback-details', '播放详情') + detailsBody(), {
    slide: 'up', from, prepare: dialog => watchDetails(dialog, () => player.getPlaybackDetails()),
  });
}

function openEqualizer(from) {
  const eq = audio?.equalizer;
  if (!eq) return;
  const toggle = settingsSwitch('player-eq-enabled', '独听均衡器', eq.settings.enabled);
  openDialog('info', dialogHeader('info', '十段均衡器') + equalizerPanel(toggle),
    { slide: 'up', from, prepare: dialog => bindEqualizer(dialog, eq) });
}

function openQuality(from) {
  const link = (action, label) => `<button type="button" class="quality-link" data-action="${action}" aria-haspopup="dialog">
    ${label}${icon('chevron', 'sm')}</button>`;
  openDialog('info', `${dialogHeader('info', '本机播放音质')}
    <div class="dialog-body quality-settings">
      <div class="quality-row">
        <label for="device-quality-select">优先播放</label>
        <select class="audio-quality-select" id="device-quality-select" aria-describedby="device-quality-note"></select>
      </div>
      <p id="device-quality-note">仅本机生效。所选档位不可用时，自动换用完整音源。</p>
      <div class="quality-current">
        <div id="device-quality-detail" role="status" aria-atomic="true">
          <span>实际音质</span>
          <strong id="device-quality-current"></strong>
          <span id="device-quality-reason" hidden></span>
        </div>
        ${link('playback-details', '播放详情')}
      </div>
      <div class="quality-option">
        ${settingsSwitch('device-weak-network', '弱网优化', audioStatus.weakNetwork === true)}
        <p>网易云和 QQ 在自动、无损及 Hi-Res 档先播标准音质，缓冲后切到 FLAC，更耗流量。</p>
      </div>
      <div class="quality-option">
        ${settingsSwitch('device-loudness', '响度均衡', audioStatus.loudnessNormalization === true)}
        <p id="device-loudness-status"></p>
      </div>
      <h3>独听切歌</h3>
      <div class="quality-option">
        ${settingsSwitch('device-gapless', '无缝播放', audioStatus.gapless === true)}
        <p>提前缓冲下一首，缩短曲间停顿。支持网易云、QQ 音乐中可预载的完整歌曲和同频授权曲库。缓冲不足时正常切歌。</p>
      </div>
      <div class="quality-option">
        <div class="quality-row">
          <label for="smart-crossfade">智能交叉淡化</label>
          <select class="audio-quality-select" id="smart-crossfade" aria-describedby="smart-crossfade-help smart-crossfade-status">
            ${crossfadeChoices.map(([mode, label]) => `<option value="${mode}">${label}</option>`).join('')}
          </select>
        </div>
        <p id="smart-crossfade-help" hidden>自动模式根据曲长、首尾响度和缓冲调整时长。</p>
        <p id="smart-crossfade-status" role="status"></p>
      </div>
      <div class="quality-links">
        ${link('player-eq', '十段均衡器')}
        ${link('source-preferences', '音源优先级')}
      </div>
    </div>`, { slide: 'up', prepare: refreshQualityDialog, from });
}
async function changeAudioQuality(value){try{await audio?.setQualityPreference(value);}catch(error){report(error);}finally{refreshQualityDialog();}}
async function musicAccountChanged(platform, connected) {
  if (platform === 'kugou') await store?.refreshAccountLibrary().catch(report);
  notify(`${platformName(platform)}${connected ? '已连接' : '已断开连接'}`);
  if (platform==='netease' || platform==='qq') {
    const personal=homeMusicSections.filter(item=>item.platform===platform && item.kind!=='chart');
    for (const { id } of personal) {
      homeMusic.feeds[id]={ connected, status:'loading', tracks:[] };
    }
    updateHomeMusic();
    if (connected) {
      for (const { id } of personal) void loadHomeMusic(id);
    }
  }
  if (state?.sourceSharing) void store?.refresh();
  await audio?.refreshAccountSource(platform, connected);
}
function openLogoutConfirmation(error = '') {
  openDialog('info', `${dialogHeader('info', '退出登录？')}
    <div class="dialog-body">
      <p>退出后，本机会停止播放，并断开本次连接的音乐账号。</p>
      ${error ? `<p class="form-error" role="alert">${esc(error)}</p>` : ''}
      <div class="settings-actions">
        <button type="button" class="button outline" data-action="close-dialog" autofocus>取消</button>
        <button type="button" class="button primary" data-action="confirm-logout">确认退出</button>
      </div>
    </div>`, { slide: 'up' });
}

function confirmLogout() {
  if (!busy.has('confirm-logout:') && !$('#info-dialog').open) openLogoutConfirmation();
}

async function logoutSession(dialog) {
  const client = store;
  await dismissDialog(dialog);
  if (client !== store) return;
  try {
    await apiRequest('/api/logout', { method: 'POST', body: {} });
  } catch (error) {
    if (error.status !== 401) {
      if (client === store) openLogoutConfirmation(error.message || '暂时无法退出，请重试。');
      return;
    }
  }
  if (client === store) {
    client.clearPlaybackFeedback();
    client.clearLocalRoomPause();
    await returnToLogin();
  }
}
function closeDialogs(){cancelSearch();document.querySelectorAll('dialog[open]').forEach(d=>d.close());}
function stopForUsageExit(){
  clearPlaylistRepair();
  desktopWidget.close();
  usageExiting = true;
  clearSessionVolume();
  rememberRoomInvite(null);
  abLoop?.destroy();
  abLoop=null;
  sleepTimer?.destroy();
  sleepTimer=null;
  cancelSearch();
  localMusic?.destroy();
  localMusic = null;
  bilibiliLibrary?.destroy();
  bilibiliLibrary = null;
  unsubscribe?.();
  unsubscribe = null;
  audio?.destroy();
  audio = null;
  store?.clearPlaybackFeedback();
  store?.clearLocalRoomPause();
  connectingClient?.clearPlaybackFeedback();
  siteNotices?.stop(); siteNotices=null;
  store?.disconnect();
  listeningReportsPanel.close();
  store = null;
  connectingClient?.disconnect();
  connectingClient = null;
  state = null;
  updateReactions(null);
  resetDiscovery();
  clearAndroidMediaState();
  clearWebMediaState();
  mobileShell?.destroy();
  mobileShell = null;
  lyricsPage.close();
  const oldPlatformAuth = platformAuth;
  platformAuth = null;
  document.body.classList.remove('session-active','is-playing','responsive-listening-ui');
  // Local teardown runs immediately. A remote QR cancellation must not delay exit.
  void oldPlatformAuth?.destroy().catch(() => {});
}

if (androidShell) {
  window.TongpinMediaCommand=async (action, positionMs)=>{
    if (localMusic?.current) {
      if (action === 'pause' || action === 'pause-local') localMusic.media.pause();
      if (action === 'play') await localMusic.handle('resume');
      if (action === 'next' || action === 'previous') await localMusic.handle(action === 'next' ? 'next' : 'prev');
      if (action === 'seek' && Number.isFinite(positionMs)) localMusic.seek(positionMs / 1000);
      return;
    }
    const room=store?.getState();
    if (!androidMediaState || !room?.current || !audio) return;
    // A route loss must never pause other listeners. The system also shows
    // Pause while the next track is buffering, before a shared write is safe.
    if (action === 'pause-local' || action === 'pause' && (room.transition || room.startInMs > 0
        || ['next','previous'].includes(androidMediaCommandPending))) {
      recordMediaCommand('android-media-pause', room);
      soloPlayIntent = null;
      store.pauseLocalOutput();
      audio.cancelRoomStart();
      return;
    }
    if (action === 'play') recordMediaCommand('android-media-play', room);
    if (androidMediaCommandPending && (!['play','pause','seek'].includes(androidMediaCommandPending)
        || !['pause','seek'].includes(action))) return;
    if (action === 'play' && (room.playPending || room.pausePending)) return;
    if (!room.connected) {
      if (action === 'pause') pauseFromMediaControl();
      return;
    }
    if (action!=='next' && roomPreparationLabel(room)) return;
    const ownsCommand = !androidMediaCommandPending;
    if (ownsCommand) androidMediaCommandPending=action;
    try {
      const canRetry=['blocked','error'].includes(audio.getStatus().state);
      if (action==='play' && room.localRoomPaused) await toggleLocalRoomPause();
      else if (action==='play' && (room.localSoloPaused || !room.playing || canRetry)) await playRoom();
      if (action==='pause') await pauseFromMediaControl();
      if (action==='next' && canSkipTrack(room)) await voteRoom();
      if (action==='previous' && room.playbackScope==='solo') await previousSoloTrack();
      if (action==='seek' && Number.isFinite(positionMs) && positionMs>=0) await seekPlayback(positionMs/1000);
    } catch (error) { report(error); }
    finally { if (ownsCommand) androidMediaCommandPending=false; }
  };
  window.addEventListener('pagehide', () => { clearAndroidMediaState(); clearWebMediaState(); });
  // The topmost dialog follows its opening order, which can differ from DOM order.
  const openDialogs = new Set();
  const clearSearchReturn = () => { androidSearchReturn = null; };
  document.addEventListener('pointerdown', clearSearchReturn, true);
  document.addEventListener('keydown', clearSearchReturn, true);
  document.addEventListener('visibilitychange', clearSearchReturn);
  document.addEventListener('beforetoggle', event => {
    if (!(event.target instanceof HTMLDialogElement)) return;
    openDialogs.delete(event.target);
    if (event.newState === 'open') {
      clearSearchReturn();
      openDialogs.add(event.target);
    }
  }, true);
  window.addEventListener('tongpin:back', event => {
    const justSelected = androidSearchReturn && performance.now() < androidSearchReturn.until;
    clearSearchReturn();
    // Android dispatches on window itself. In WebView an earlier window
    // listener can run before a later capture listener at that same target.
    // Let a mounted menu consume Back before changing its underlying page.
    if (!document.dispatchEvent(new Event('tongpin:dismiss-track-menu', { cancelable: true }))) {
      event.preventDefault();
      return;
    }
    let dialog;
    for (const candidate of openDialogs) {
      if (candidate.isConnected && candidate.open) dialog = candidate;
      else openDialogs.delete(candidate);
    }
    dialog ??= document.activeElement?.closest('dialog[open]') ?? document.querySelector('dialog[open]');
    if (dialog) {
      event.preventDefault();
      if (dialog === lyricsPage.dialog) lyricsPage.dismiss();
      else if (dialog.id === 'playback-settings-screen') playbackSettingsScreen.back();
      else if (dialog === musicPage.dialog) musicPage.back();
      else if (!backDialogCard(dialog)) void dismissDialog(dialog);
    } else if (mobileShell?.goBack()) event.preventDefault();
    else if (justSelected && store && state?.user && !usageExiting) {
      event.preventDefault();
      notify('搜索已收起，再按一次返回可离开同频。');
    }
  });
}

document.addEventListener('click',async event=>{
  const button=event.target.closest('button[data-action]');
  if(!button||button.disabled||!store)return;
  const {action,id}=button.dataset;
  const command=action==='play' && playbackControl(state,audioStatus).showPause ? 'pause' : action;
  const key=`${command}:${id||''}`;
  // A → B → A is an intentional return to A, not a repeated tap on A.
  const reselect = action === 'solo-play' && soloPlayIntent && soloPlayIntent.id !== id;
  if(busy.has(key) && !reselect)return;
  if(action==='player-eq'){openEqualizer(button.closest('dialog'));return;}
  if(action==='kugou-library'){void openMyKugou();return;}
  if(action==='bug-feedback'){void submitPlaybackFeedback(button);return;}
  if(action==='feedback-location'){openFeedbackLocation();return;}
  if(action==='usage'){closeDialogs();await showUsageConsent({review:true});return;}
  if(action==='open-source'){openSource();return;}
  if(action==='revoke-usage'){await revokeUsageConsent({beforeExit:stopForUsageExit});return;}
  if(action==='playback-details'){openPlaybackDetails(button.closest('dialog'));return;}
  if(action==='details-source'||action==='details-quality'){
    const details = button.closest('dialog');
    if (!state?.user || !details?.open) return;
    if (action === 'details-quality') {
      const select = $('#info-dialog[open] #device-quality-select');
      if (select) backDialogCard(details, syncAudioChoice(select));
      else openQuality(details);
    } else if (audio?.getPlaybackDetails().sourceAvailable) {
      openCurrentVersions(details);
    } else notify('当前播放已更新，请重新查看音源。');
    return;
  }
  if(action==='open-player'){openPlayer({ fromMini: Boolean(button.closest('.desktop-now-playing')) });return;}
  if(action==='save-solo-track'){openSaveTrack(id);return;}
  if(action==='set-sleep'){
    const panel=button.closest('#solo-sleep-options');
    if (!sleepTimer || inSharedRoom() || !panel) return;
    const message=panel.querySelector('.solo-sleep-error');
    message.textContent='';
    try { await sleepTimer.set(id==='off'?null:id==='track'?'track':Number(id)); }
    catch (error) { if (panel.isConnected) message.textContent=error.message; }
    return;
  }
  if(action==='edit-avatar'){openAvatarEditor();return;}
  if(action==='save-avatar'||action==='reset-avatar'){
    const dialog=button.closest('dialog');
    const editor=button.closest('.avatar-editor');
    const image=editor.querySelector('#avatar-preview').dataset.image;
    const text=[...editor.querySelector('#avatar-text').value.trim()].slice(0,2).join('');
    const color=editor.querySelector('[data-avatar-color][aria-pressed="true"]')?.dataset.avatarColor||'#d17952';
    const reset=action==='reset-avatar';
    if(!reset&&!image&&!text){editor.querySelector('#avatar-error').textContent='请输入一到两个字。';return;}
    const client=store;
    button.disabled=true;
    try {
      await client.setAvatar(reset ? null : image ? { image } : { text, color });
      if(client!==store)return;
      if(editor.isConnected)await dismissDialog(dialog);
      if(client===store)notify(reset?'已恢复默认头像并同步到房间。':'头像已同步到房间。');
    } catch(error) {
      editor.querySelector('#avatar-error').textContent=error.message;
    } finally { button.disabled=false; }
    return;
  }
  if(action==='bilibili-search'){openBilibiliTool('search');return;}
  if(action==='bilibili-link'){openBilibiliTool('link');return;}
  if(action==='bilibili-preview'){openBilibiliTool('preview',id);return;}
  if(action==='search-scope'){changeSearchScope(button.dataset.scope);return;}
  if(action==='source-preferences'){
    if (audio && state?.user) {
      switchDialogCard(button.closest('dialog'), $('#source-preferences-dialog'), immediate => openSourcePreferences({
        player: audio, openDialog, dialogHeader, getState: () => state, immediate,
      }));
    }
    return;
  }
  if(action==='search-platform'){
    if(searchSession&&['kugou','all','netease','qq'].includes(button.dataset.platform)&&searchSession.platform!==button.dataset.platform){
      searchSession.platform=button.dataset.platform;
      if (!Object.hasOwn(catalogTypes, searchSession.resultType)) searchSession.resultType = 'song';
      renderSearchControls();
      queueSongSearch(true);
    }
    return;
  }
  if (action === 'search-kind' && searchSession && searchResultType(searchSession)) {
    const type = button.dataset.kind;
    const types = searchSession.platform === 'kugou' ? kugouTypes : catalogTypes;
    if (!Object.hasOwn(types, type) || type === searchResultType(searchSession)) return;
    searchSession.resultType = type;
    renderSearchControls();
    queueSongSearch(true);
    return;
  }
  if (action === 'kugou-keyword' && searchSession && searchResultType(searchSession) === 'song') {
    $('#song-search').value = button.dataset.keyword;
    queueSongSearch(true);
    return;
  }
  if (action === 'kugou-open' && searchSession && activeSearch(searchSession) && searchResultType(searchSession)) {
    const type = searchResultType(searchSession);
    const platform = button.dataset.platform;
    const item = searchSession.results.find(result => result.id === button.dataset.id
      && (result.platform || 'kugou') === platform);
    if (!item || type === 'song') return;
    if (type === 'playlist') {
      openImport();
      $('#playlist-url').value = 'kugou:' + item.id;
    } else {
      musicPage.open(store, { view: type === 'charts' ? 'chart' : type, platform, catalogId: item.id });
    }
    return;
  }
  if(action==='search-retry'){queueSongSearch(true);return;}
  if (action === 'search-music-page') {
    if (!searchSession || !activeSearch(searchSession)) return;
    const { view, id } = button.dataset;
    if (['artist','album'].includes(view)) musicPage.open(store, { view, trackId:id });
    return;
  }
  if(action==='search-versions'){
    if (!searchSession || !activeSearch(searchSession)) return;
    const results = searchSession.scope === 'local' ? localSearchTracks(searchSession) : searchSession.results;
    const song = results.find(track => track.id === button.dataset.id);
    if (song) openSongVersions(song, { candidates: searchSession.versions?.get(song.id) || [] });
    return;
  }
  if(action==='version-choose'){await chooseSongVersion(button);return;}
  if(action==='version-retry' && versionSession){openSongVersions(versionSession.track, versionSession);return;}
  if(action==='theme'){openThemePicker();return;}
  if(action==='playback-page'){playbackSettingsScreen.open();return;}
  if(action==='create-playlist'){openCreatePlaylist();return;}
  if(action==='playlist-search'){
    openSearch({ scope: 'global', playlistId: currentPlaylist()?.id, addToPlaylist: true });
    return;
  }
  if(action==='close-dialog'){void dismissDialog(button.closest('dialog'));return;}
  if(action==='manage-sharing'){openSharingSettings();return;}
  if(action==='music-accounts'){void openMusicAccounts();return;}
  if(action==='logout'){confirmLogout();return;}
  busy.add(key);button.setAttribute('aria-busy','true');
  try{
    if(action==='play')await playRoom({ fromControl: true });
    else if(action==='solo-play'){
      // Playback can replace the selected row. Close only the
      // search that originated the committed choice, never a newer query.
      const session = button.closest('#search-dialog') && searchSession;
      const queryVersion = session?.version;
      const selected = await playSoloTrack(id);
      if (selected && session && activeSearch(session) && queryVersion === session.version
        && !document.querySelector('dialog[open]:not(#search-dialog)')) await dismissSelectedSearch();
    }
    else if(action==='solo-add')await addTrackToRoom(id);
    else if(action==='solo-next')await playNextSolo(id);
    else if(action==='clear-solo-queue'){
      const dialog=button.closest('dialog');
      if (Number(button.dataset.scopeVersion)!==state.scopeVersion || inSharedRoom()) {
        await dismissDialog(dialog);
        return;
      }
      try {
        await store.clearSoloQueue(Number(button.dataset.revision));
        notify('待播列表已清空。');
      } finally { await dismissDialog(dialog); }
    }
    else if(action==='restart'){await seekPlayback(0);notify('已回到歌曲开头。');}
    else if(action==='vote')await voteRoom();
    else if(action==='like-current')await store.toggleLike();else if(action==='like')await store.toggleLike(id);
    else if(action==='add'){
      const session = button.closest('#search-dialog') && searchSession;
      try { await store.addTrack(id); }
      catch (error) {
        if (!session?.roomSheet || !activeSearch(session) || error.status === 401) throw error;
        session.queueError = error.message || '暂时无法点歌，请重试。';
        renderSearchResults();
        return;
      }
      const title = trackById(id)?.title || '歌曲';
      if (session?.roomSheet) await finishRoomSearch(session, title);
      else {
        notify(`《${title}》已加入${isRandomRoom(state)?'点歌池':inSharedRoom()?'房间':'待播列表'}`);
        if (session && activeSearch(session)) renderSearchResults();
      }
    }
    else if(action==='remove'){const random=isRandomRoom(state);await store.removeTrack(id);notify(random?'已从点歌池移除，当前歌曲会继续播放。':'已从待播列表移除。');}
    else if(action==='playlist-add-track')await addSearchResultToPlaylist(id);
    else if(action==='playlist-remove-track')await removeTrackFromPlaylist(id,button.dataset.playlistId);
    else if(action==='playlist-refresh-option')await changePlaylistRefresh(id);
    else if(action==='delete-playlist'){await store.deletePlaylist(id);closeDialogs();store.setView('queue');notify('已从我的歌单移除。');}
    else if(action==='confirm-logout')await logoutSession(button.closest('dialog'));
  }catch(error){report(error);}finally{
    busy.delete(key);
    if(action!=='play'||!(busy.has('play:')||busy.has('pause:')))button.removeAttribute('aria-busy');
  }
});
document.addEventListener('click',event=>{const color=event.target.closest('[data-avatar-color]');if(color){color.closest('.avatar-color-list').querySelectorAll('[data-avatar-color]').forEach(item=>{item.setAttribute('aria-pressed',String(item===color));item.classList.toggle('selected',item===color);});const preview=$('#avatar-preview');if(preview){delete preview.dataset.image;preview.style.background=color.dataset.avatarColor;preview.innerHTML=esc($('#avatar-text')?.value||[...state.user.username][0]);}return;}const mode=event.target.closest('[data-avatar-mode]');if(mode){const upload=mode.dataset.avatarMode==='upload';document.querySelectorAll('[data-avatar-panel]').forEach(panel=>panel.hidden=(panel.dataset.avatarPanel==='upload')!==upload);if(!upload){const preview=$('#avatar-preview');if(preview){delete preview.dataset.image;preview.style.background=document.querySelector('[data-avatar-color][aria-pressed="true"]')?.dataset.avatarColor||'#d17952';preview.textContent=[...($('#avatar-text')?.value||'')].slice(0,2).join('')||[...state.user.username][0];}}return;}});
document.addEventListener('change',event=>{if(event.target.id!=='avatar-file')return;const file=event.target.files?.[0];if(!file)return;if(!file.type.startsWith('image/')||file.size>5*1024*1024){$('#avatar-error').textContent='请选择 5 MB 以内的图片。';event.target.value='';return;}const reader=new FileReader();reader.onerror=()=>$('#avatar-error').textContent='图片读取失败，请重试。';reader.onload=()=>{const image=new Image();image.onerror=()=>$('#avatar-error').textContent='无法识别这张图片。';image.onload=()=>{const canvas=document.createElement('canvas');const side=Math.min(image.width,image.height);const size=Math.min(128,side);canvas.width=size;canvas.height=size;canvas.getContext('2d').drawImage(image,(image.width-side)/2,(image.height-side)/2,side,side,0,0,size,size);let data=canvas.toDataURL('image/jpeg',.82);for(const quality of [.7,.58,.46]){if(data.length<18_000)break;data=canvas.toDataURL('image/jpeg',quality);}if(data.length>=18_000){$('#avatar-error').textContent='这张图片无法压缩到上传限制内，请换一张简单些的图片。';return;}const preview=$('#avatar-preview');preview.innerHTML=`<img src="${data}" alt="头像预览">`;preview.style.background='transparent';preview.dataset.image=data;$('#avatar-error').textContent='';};image.src=reader.result;};reader.readAsDataURL(file);});
document.addEventListener('input',event=>{if(event.target.id==='avatar-text'){const preview=$('#avatar-preview');if(preview){delete preview.dataset.image;preview.style.background=document.querySelector('[data-avatar-color][aria-pressed="true"]')?.dataset.avatarColor||'#d17952';preview.textContent=[...event.target.value].slice(0,2).join('');}}if(event.target.id==='song-search'&&!event.isComposing)queueSongSearch();if(event.target.id==='room-name')event.target.setCustomValidity('');});
document.addEventListener('compositionstart',event=>{if(event.target.id==='song-search'&&searchSession){searchSession.composing=true;cancelSongSearchRequest(searchSession);}});
document.addEventListener('compositionend',event=>{if(event.target.id==='song-search'&&searchSession){searchSession.composing=false;queueSongSearch();}});
document.addEventListener('change',event=>{
  if(event.target.id==='smart-crossfade')audio?.setCrossfade(event.target.value);
  if(event.target.id==='device-quality-select')changeAudioQuality(event.target.value);
  if(event.target.id==='device-weak-network')audio?.setWeakNetwork(event.target.checked);
  if(event.target.id==='device-gapless')audio?.setGapless(event.target.checked);
  if(event.target.id==='device-loudness')audio?.setLoudnessNormalization(event.target.checked);
  if(event.target.id==='solo-save-destination') {
    const field=event.target.form.elements.playlistName;
    const creating=event.target.value==='new';
    field.closest('label').hidden=!creating;
    field.required=creating;
    field.disabled=!creating;
    if (creating) field.focus();
  }
});
async function submitPasswordForm(form) {
  const mode = form.dataset.accountMode;
  const fields = new FormData(form);
  const username = fields.get('username').trim();
  const password = fields.get('password');
  const confirmPassword = fields.get('confirmPassword');
  const button = form.querySelector('[type="submit"]');
  const message = form.querySelector('#login-error');
  if (button.disabled) return;
  message.textContent = '';
  if (mode !== 'login' && password !== confirmPassword) {
    message.textContent = '两次输入的密码不一致。';
    form.elements.confirmPassword.focus();
    return;
  }
  const buttonText = button.innerHTML;
  button.disabled = true;
  for (const action of form.querySelectorAll('[data-account-screen]')) action.disabled = true;
  button.textContent = mode === 'login' ? '正在登录…' : mode === 'register' ? '正在注册…' : '正在设置密码…';
  let readyToLogin = false;
  try {
    if (mode === 'register') {
      await startupRequest('/api/register?space=solo', { method: 'POST', body: { username, password, confirmPassword } }, 12000);
      queueWelcomeGuide(username);
      readyToLogin = true;
    } else if (mode === 'setup') {
      const result = await startupRequest('/api/account/password', { method: 'POST', body: { username, password, confirmPassword } }, 12000);
      readyToLogin = !result.signedIn;
    }
    if (readyToLogin || mode === 'login') {
      await startupRequest('/api/login?space=solo', { method: 'POST', body: { username, password } }, 12000);
    }
    form.reset();
    await openRoom();
  } catch (error) {
    if (error?.code === 'account-password-already-set' && form.hasAttribute('data-signed-in')) {
      await openRoom();
    } else if (readyToLogin || error?.code === 'account-password-already-set') {
      renderLogin({ username, message: '账号已设置密码，请使用密码登录。' });
    } else {
      message.textContent = error.message || '操作失败，请重试。';
    }
  } finally {
    button.disabled = false;
    button.innerHTML = buttonText;
    for (const action of form.querySelectorAll('[data-account-screen]')) action.disabled = false;
  }
}

document.addEventListener('submit',async event=>{
  if (event.target.id === 'login-form' && event.target.dataset.accountMode) {
    event.preventDefault();
    await submitPasswordForm(event.target);
    return;
  }
  if (event.target.id==='solo-save-form') {
    event.preventDefault();
    await submitSaveTrack(event.target);
    return;
  }
  if(event.target.id==='song-search-form'){
    event.preventDefault();
    if (searchSession?.composing) return;
    if (searchSession?.roomSheet) $('#song-search').blur();
    queueSongSearch(true);
    return;
  }
  const form=event.target;if(!['login-form','register-form','rename-form','import-form','create-playlist-form','room-form'].includes(form.id))return;event.preventDefault();const button=form.querySelector('[type="submit"]');if(button.disabled)return;button.disabled=true;const original=button.innerHTML;
  try{
    if(form.id==='login-form'){
      $('#login-error').textContent='';
      button.textContent='正在进入…';
      const username = form.elements.username.value.trim();
      const password = form.elements.password?.value;
      const credentials = password ? { username, password } : { username };
      await startupRequest('/api/login?space=solo', { method: 'POST', body: credentials }, 10000);
      clearSessionVolume();
      await openRoom();
    }
    else if(form.id==='register-form'){
      $('#register-error').textContent='';
      const name=$('#register-name').value.trim();
      button.textContent='正在注册…';
      await startupRequest('/api/register?space=solo', { method: 'POST', body: { username: name } }, 10000);
      queueWelcomeGuide(name);
      $('#username').value=name;
      $('#register-name').value='';
      $('#register-note').textContent='注册成功。请用当前浏览器或 App 登录。';
      $('#username').focus();
    }
    else if(form.id==='rename-form'){
      $('#rename-error').textContent='';
      const name=$('#rename-name').value.trim();
      button.textContent='正在保存…';
      const client=store;
      const settings=$('.ms-profile-dialog[open]');
      await client.renameUser(name);
      if(client!==store)return;
      const dialog=form.closest('dialog[open]');
      if(dialog){
        await dismissDialog(dialog);
        if(client===store)await dismissDialog(settings);
      }
      if(client===store)notify(`名字已改为「${name}」，下次请用新名字登录。`);
    }
    else if(form.id==='import-form'){
      form.querySelector('#import-error').textContent='';
      button.textContent='正在提交…';
      const client=store;
      const {job,playlist}=await client.submitPlaylistImport(form.elements.url.value.trim(), { refreshOnOpen: form.elements.refreshOnOpen.checked });
      if(client!==store)return;
      if(form.isConnected)await dismissDialog(form.closest('dialog'));
      if(client!==store)return;
      if(playlist){
        notify(`已导入《${playlist.name}》 · ${playlist.tracks.length} 首${playlist.partial?'，部分曲目未能读取':''}`);
      }else if(job.status==='queued'||job.status==='running'){
        notify('已提交，关闭页面也会继续导入。');
      }else{
        notify(playlistImportSummary([job]));
      }
    }
    else if(form.id==='create-playlist-form'){
      const client=store;
      if(!client)return;
      form.querySelector('#create-playlist-error').textContent='';
      const name=form.elements.playlistName.value.trim();
      if(!name)throw new Error('请输入歌单名称。');
      // Keep the request ID on retries of the same form submission.
      if(form.dataset.submittedName!==name){
        form.dataset.submittedName=name;
        form.dataset.requestId=newPlaylistRequestId();
      }
      const source = form.dataset.playlistSource ? JSON.parse(form.dataset.playlistSource) : undefined;
      if (source?.kind === 'queue' && (inSharedRoom() || state.scopeChanging)) throw new Error('请回到独听后保存待播列表。');
      button.textContent='正在创建…';
      const playlist=await client.createPlaylist(name,form.dataset.requestId,source);
      if(client!==store||!form.isConnected||!form.closest('dialog')?.open)return;
      await dismissDialog(form.closest('dialog'));
      if(client!==store||!form.isConnected)return;
      client.setView(`playlist:${playlist.id}`);
      const addButton=$('.mobile-shell [data-ms-add-to-playlist]');
      (addButton?.getClientRects().length ? addButton : $('#playlist-add-tracks'))?.focus({preventScroll:true});
      notify(`已创建《${playlist.name}》。`);
    }
    else {
      const name = form.elements.roomName.value.trim();
      if (!name) throw new Error('请输入房间名称。');
      const client=store;
      const sameRoom=()=>client===store && inSharedRoom() && String(state.scopeVersion)===form.dataset.scopeVersion && (state.joinedRoom?.id || '')===form.dataset.roomId;
      if (!sameRoom()) throw new Error('房间已切换，请重新打开设置。');
      const mode=form.elements.roomPlaybackMode.value;
      if (mode !== (state.roomPlayback?.mode || 'sequential')) await client.setRoomPlaybackMode(mode);
      if (!sameRoom()) return;
      if (name !== state.roomName) await client.setRoomName(name);
      if (!sameRoom()) return;
      if (form.isConnected) await dismissDialog(form.closest('dialog'));
      notify('房间设置已更新，所有人同步生效。');
    }
  }catch(error){if(error?.status===401){await returnToLogin();return;}const output=form.querySelector({ 'login-form':'#login-error','register-form':'#register-error','rename-form':'#rename-error','import-form':'#import-error','create-playlist-form':'#create-playlist-error','room-form':'#settings-error'}[form.id]);if(output)output.textContent=error.message||'操作失败，请重试。';else report(error);}finally{button.disabled=false;button.innerHTML=original;}
});
document.querySelectorAll('dialog').forEach(dialog=>dialog.addEventListener('click',event=>{
  if(event.target!==dialog)return;
  const r=dialog.getBoundingClientRect();
  if(event.clientX>=r.left&&event.clientX<=r.right&&event.clientY>=r.top&&event.clientY<=r.bottom)return;
  if(dialog===lyricsPage.dialog)lyricsPage.dismiss();
  else void dismissDialog(dialog);
}));
const searchDialog = $('#search-dialog');
// A touch can be hit-tested again after a different tab has reordered
// local favorites. Never let a replacement row inherit that tap.
let searchTouch;
searchDialog?.addEventListener('pointerdown', event => {
  if (!event.isPrimary) return;
  searchTouch = event.pointerType === 'touch' && event.target.closest('#search-results')
    ? { id: event.pointerId, button: event.target.closest('button[data-action]') } : null;
}, true);
searchDialog?.addEventListener('pointercancel', event => {
  if (event.pointerId === searchTouch?.id) searchTouch = null;
}, true);
searchDialog?.addEventListener('click', event => {
  if (!searchTouch || !event.detail || (event.pointerType && event.pointerId !== searchTouch.id)) return;
  const { button } = searchTouch;
  searchTouch = null;
  if (event.target.closest('button[data-action]') !== button) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }
}, true);
searchDialog?.addEventListener('close', () => {
  searchTouch = null;
  if (searchDialog.open) return;
  const session = searchSession;
  cancelSearch();
  const active = document.activeElement;
  if (!session || document.querySelector('dialog[open]') || (active !== document.body && !searchDialog.contains(active))) return;
  const { opener, openerPage, openerView, addToPlaylist, playlistId } = session;
  let target = opener?.isConnected ? opener : null;
  // Queue changes can re-render the home or collection while search owns focus.
  if (!target && openerPage?.isConnected && openerPage.dataset.view === openerView && opener?.dataset.msAction) {
    target = [...openerPage.querySelectorAll(`[data-ms-action="${CSS.escape(opener.dataset.msAction)}"]`)].find(button =>
      !button.disabled && button.dataset.msSearchScope === opener.dataset.msSearchScope
      && button.dataset.msPlaylistId === opener.dataset.msPlaylistId
      && button.hasAttribute('data-ms-add-to-playlist') === opener.hasAttribute('data-ms-add-to-playlist'));
  }
  if (!target && addToPlaylist && playlistId) target = $(`[data-ms-add-to-playlist][data-ms-playlist-id="${CSS.escape(playlistId)}"]`);
  target?.focus({ preventScroll: true });
});
searchDialog?.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented || !event.target.matches('input[type="search"]')) return;
  // The native search input can consume Escape before the modal can close.
  event.preventDefault();
  void dismissDialog(searchDialog);
});
document.addEventListener('keydown', event => {
  const tab = event.target.closest('[role="tab"][data-action="search-scope"]');
  if (!tab || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const tabs = [...tab.parentElement.querySelectorAll('[role="tab"]')];
  const step = event.key === 'ArrowLeft' ? -1 : 1;
  const next = event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs.at(-1)
    : tabs[(tabs.indexOf(tab) + tabs.length + step) % tabs.length];
  changeSearchScope(next.dataset.scope);
  next.focus();
});
document.addEventListener('load', event => {
  const image = event.target;
  if (!(image instanceof HTMLImageElement)) return;
  const feature = image.matches('.tg-feature-art > img');
  if (!feature && !image.matches('.listening-platform-photo > img')) return;
  const id = image.dataset.artworkTrack;
  const path = store && id ? appPath(store.playbackPath(`/api/artwork?trackId=${encodeURIComponent(id)}`)) : '';
  if (feature) void applyHomeFeaturePalette(image, path);
  else void applyHomeCoverContrast(image, path);
}, true);
window.addEventListener('resize', () => refreshHomeCoverContrast(document));
// The fallback itself must decode with the network off. A missing src with
// a CSS background still draws a broken-image badge in some WebViews.
const offlineRecord = 'data:image/svg+xml,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">'
  + '<rect width="64" height="64" fill="#869299" fill-opacity=".13"/>'
  + '<circle cx="32" cy="32" r="26" fill="#24282c"/><circle cx="32" cy="32" r="20" stroke="#42474d" fill="none"/>'
  + '<circle cx="32" cy="32" r="10" fill="#e67f55"/><circle cx="32" cy="32" r="2" fill="#fff9ec"/></svg>');
document.addEventListener('error', event => {
  const image = event.target;
  // Both layers belong to the immersive player's scoped artwork retry.
  if (!(image instanceof HTMLImageElement) || image.matches('.lp-art, .lp-art-haze') || image.closest('.platform-auth-dialog') || image.src === offlineRecord) return;
  if (image.src === appURL('assets/favicon.svg')) {
    if (image.hasAttribute('data-artwork-track')) image.src = offlineRecord;
    return;
  }
  if (image.parentElement?.classList.contains('listening-platform-photo')) {
    image.parentElement.hidden = true;
    image.closest('.listening-platform-card')?.removeAttribute('data-has-cover');
    return;
  }
  if (image.parentElement?.classList.contains('listening-platform-frost')) {
    image.remove();
    return;
  }
  if (image.parentElement?.classList.contains('ms-bilibili-art')) {
    image.hidden = true;
    return;
  }
  const fallback = neteaseArtworkPath(image.dataset.artworkTrack);
  image.src = fallback && image.src !== appURL(fallback) ? fallback : appPath('assets/favicon.svg');
}, true);
document.addEventListener('keydown',event=>{if(event.code==='Space'&&!event.repeat&&store&&!document.querySelector('dialog[open]')&&!event.target.closest('input,textarea,button,a,[contenteditable]')){event.preventDefault();mobileShell?.root.querySelector('.ms-mini-play')?.click();}});
setInterval(()=>store?.tick(),500);
window.addEventListener('tongpin:session-expired', () => { if (store) void returnToLogin(); });
watchUsageConsent({beforeExit:stopForUsageExit});
// Existing APK readiness scripts recognize this local screen before consent is resolved.
if (androidShell) renderAndroidConnection();
if (await ensureUsageConsent({beforeExit:stopForUsageExit})) {
  await openRoom();
}
