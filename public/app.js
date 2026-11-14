import { BilibiliLibrary } from './bilibili-library.js';
import { APP_BASE, appPath, appURL } from './app-path.js';
import { RoomClient, clearSessionVolume, CATALOG, MEMBERS, formatTime, formatRoomActivity, formatRoomActivityTime, apiRequest, playlistImportSummary, libraryPlaylists, canRefreshPlaylist, PLAYLIST_REFRESH_FALLBACK } from './room-client.js';
import { AudioPlayer, formatAudioQuality, updateAudioQualitySelect, audioQualityExplanation, isPlayingSharedAudio } from './audio-player.js';
import { ANDROID_DOWNLOAD_URL, MobileShell, TONGPIN_VERSION, settingsSwitch, defaultVolumeSetting, bindDefaultVolumeSetting } from './mobile-shell.js';
import { clearSlide, dismissDialog, openSlidingDialog } from './dialog-slide.js';
import { attachRoomSearchSheet } from './room-search-sheet.js';
import { renderPlaylistImportStatus } from './playlist-import-status.js';
import { VoteProgress, voteProgressMarkup } from './vote-progress.js';
import { LyricsPage } from './lyrics-page.js';
import { createPlaybackSettingsScreen } from './playback-effects.js';
import { PlatformAuth } from './platform-auth.js';
import { hasPlaybackFailure, roomPreparationLabel, toggleRoomPlayback } from './playback-actions.js';
import { WebMediaSession } from './media-session.js';
import { neteaseArtworkPath } from './track-artwork.js';
import { memberVipBadges, renderTrackVip, trackVipBadge } from './vip-badges.js';
import { ensureUsageConsent, hasAcceptedUsage, showUsageConsent, revokeUsageConsent, watchUsageConsent } from './usage-consent.js';
import { initializeTheme, setTheme, themes } from './theme.js';

initializeTheme(theme => {
  const selected = document.querySelector(`#info-dialog[open] .theme-picker input[value="${theme}"]`);
  if (selected) selected.checked = true;
});

const androidShell = document.documentElement.hasAttribute('data-tongpin-android');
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
};
const icon=(name,cls='')=>`<svg class="icon ${cls}" viewBox="0 0 24 24" aria-hidden="true">${paths[name]||paths.music}</svg>`;
const playbackSettingsScreen = createPlaybackSettingsScreen(document.querySelector('#playback-settings-screen'), {
  rootBackLabel: '返回设置',
});
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const brand='<span class="brand-mark" aria-hidden="true"><i></i><i></i><i></i><i></i></span>';
const wave='<span class="tiny-wave" aria-hidden="true"><i></i><i></i><i></i></span>';
const bars='<span class="listening-bars" aria-hidden="true"><i></i><i></i><i></i></span>';
const platformName = platform => ({ netease: '网易云音乐', qq: 'QQ 音乐', bilibili: 'B 站' })[platform] || '平台音源';
const platformShortName = platform => ({ netease: '网易云', qq: 'QQ', bilibili: 'B 站' })[platform] || '平台音源';
const platformMark = platform => ({ netease: '云', qq: 'Q', bilibili: 'B' })[platform] || '♪';
const badge=p=>`<span class="platform-badge ${{ netease: 'netease', qq: 'qq', bilibili: 'bilibili' }[p] || ''}" title="${platformName(p)}" aria-label="来自${platformName(p)}"><i aria-hidden="true">${platformMark(p)}</i>${platformShortName(p)}</span>`;
const safeImage=url=>{const fallback=appPath('assets/favicon.svg');if(!url)return fallback;try{const source=String(url).startsWith('/assets/')?appPath(url):url;const u=new URL(source,appURL(''));return u.protocol==='https:'||u.origin===location.origin?esc(u.href):fallback;}catch{return fallback;}};
const avatar=member=>{const profile=member?.avatar||(member?.id===state?.user?.username?readAvatarProfile():null);const own=member?.id===state?.user?.username;const image=typeof profile?.image==='string'&&/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(profile.image)?profile.image:null;const cls='avatar'+(own?' you':'')+(image?' avatar-image':'');const background=image?"background-image:url('"+image+"')":'background:'+(profile?.color||(/^#[a-f0-9]{6}$/i.test(member?.color)?member.color:'#a3ad94'));const content=image?'':esc(profile?.text||member?.initials||[...(member?.name||'♪')][0]);return '<span class="'+cls+'" style="'+background+'" aria-hidden="true">'+content+'</span>';};
const $=s=>document.querySelector(s);
const trackById=id=>CATALOG.find(t=>t.id===id);
const homePath=location.pathname.endsWith('/music.html')?appPath('music.html'):APP_BASE;
let store=null,audio=null,state=null,unsubscribe=null,lastTrack=undefined,lastListKey='',lastNavKey='',lastMembersKey='',toastTimer;
let audioStatus={state:'idle',kind:null},lastActivitiesKey='',lastError='',lastErrorAt=0;
const busy=new Set();
const desktopVoteProgress = new VoteProgress(icon);
const sourceSharingPlatforms = [['netease', '网易云'], ['qq', 'QQ 音乐'], ['bilibili', 'B 站']];
let mobileShell=null,platformAuth=null,bilibiliLibrary=null;
let returningToLogin=false;
let pendingFeedback, feedbackRetryAt=0;
let usageExiting=false, connectingClient=null;
let searchSession=null;
let androidMediaState=null;
let androidMediaCommandPending=false;
const lyricsPage=new LyricsPage({
  getAudio:()=>audio?.audio,
  onPlay:()=>playRoom().catch(report),
  onUnlock:()=>audio?.unlock().catch(report),
  onSeek:position=>store?.seek(position).catch(report),
  onVolume:volume=>store?.setVolume(volume),
  onNext:()=>voteRoom().catch(report),
  onFeedback:()=>{
    lyricsPage.dialog.addEventListener('close', openFeedbackLocation, { once: true });
    lyricsPage.dismiss();
  },
});
function setResponsiveMode(){document.body.classList.toggle('compact-music-ui',innerWidth<=720||(innerWidth<=1000&&innerHeight<=500));}
setResponsiveMode();
addEventListener('resize',setResponsiveMode,{passive:true});
const fullscreenLike=document.createElement('button');
fullscreenLike.className='lp-like-current';fullscreenLike.dataset.action='like-current';fullscreenLike.setAttribute('aria-label','收藏当前歌曲');fullscreenLike.innerHTML=icon('heart');
lyricsPage.$('.lp-track').append(fullscreenLike);

function readAvatarProfile(){return state?.user?.avatar||null;}
function openAvatarEditor(){
  const current=readAvatarProfile();
  const selected=current?.color||MEMBERS.find(member=>member.id===state.user.username)?.color||'#d17952';
  const colors=[...new Set([selected,'#d17952','#728c78','#65839a','#bd7d85','#8a79a8','#c29a50','#4e8b87','#68706b'])];
  openDialog('info',`${dialogHeader('info','设置头像')}<div class="dialog-body avatar-editor"><div class="avatar-editor-preview" id="avatar-preview" style="background:${selected}">${current?.image?`<img src="${current.image}" alt="头像预览">`:esc(current?.text||[...state.user.username][0])}</div><div class="avatar-editor-tabs"><button type="button" class="button outline" data-avatar-mode="color">纯色文字</button><button type="button" class="button outline" data-avatar-mode="upload">上传图片</button></div><section data-avatar-panel="color"><label class="form-label" for="avatar-text">头像文字</label><input class="text-input" id="avatar-text" maxlength="2" value="${esc(current?.text||[...state.user.username].slice(0,2).join(''))}" placeholder="最多两个字"><div class="avatar-color-list">${colors.map(color=>`<button type="button" class="avatar-color${selected===color?' selected':''}" style="--avatar-swatch:${color}" data-avatar-color="${color}" aria-label="选择颜色 ${color}" aria-pressed="${selected===color}"></button>`).join('')}</div></section><section data-avatar-panel="upload" hidden><label class="form-label" for="avatar-file">选择图片</label><input class="text-input" id="avatar-file" type="file" accept="image/*"><p class="avatar-hint">选择 5 MB 以内图片，压缩后上传</p></section><p class="form-error" id="avatar-error" role="alert"></p><div class="settings-actions"><button type="button" class="button outline" data-action="reset-avatar">恢复默认</button><button type="button" class="button primary" data-action="save-avatar">保存头像</button></div></div>`, { slide: 'up' });
  if(current?.image)$('#avatar-preview').dataset.image=current.image;
}
function notify(message){clearTimeout(toastTimer);$('#toast').textContent=message;$('#toast').classList.add('visible');toastTimer=setTimeout(()=>$('#toast').classList.remove('visible'),3800);}
function openRenameDialog(){openDialog('info',`${dialogHeader('info','修改名字')}<form class="dialog-body" id="rename-form"><p>新名字会成为你下次登录的名字。歌单、收藏和头像都会一起带过去。</p><label class="form-label" for="rename-name">新名字</label><input class="text-input" id="rename-name" maxlength="16" value="${esc(state.user.username)}" required/><p class="form-hint">每个账号 24 小时只能修改一次名字。</p><p class="form-error" id="rename-error" role="alert"></p><div class="settings-actions"><button type="button" class="button outline" data-action="close-dialog">取消</button><button type="submit" class="button primary">保存新名字</button></div></form>`, { slide: 'up' });const input=$('#rename-name');input?.focus();input?.select();}
function report(error){if(error?.status===401){returnToLogin();return;}const message=error?.message||'暂时没有连接上，请稍后重试。';if(message!==lastError||Date.now()-lastErrorAt>12000){notify(message);lastError=message;lastErrorAt=Date.now();}}
function renderActivities(membersChanged) {
  const list = $('#activities');
  const key = JSON.stringify(state.activities);
  if (!list || (!membersChanged && key === lastActivitiesKey)) return;
  lastActivitiesKey = key;
  const entries = state.activities.map(entry => formatRoomActivity(entry, state.serverNow)).filter(Boolean);
  list.innerHTML = entries.map(entry => {
    const marker = entry.type === 'skip'
      ? `<span class="room-skip-icon">${icon('next')}</span>`
      : avatar(MEMBERS.find(member => member.id === entry.memberId) || { name: entry.memberId || '♪' });
    const actor = entry.actor ? `<b>${esc(entry.actor)}</b> ` : '';
    return `<div class="activity-item">${marker}<div><div class="activity-copy">${actor}${esc(entry.description)}</div><time class="activity-time" datetime="${entry.dateTime}">${esc(entry.time)}</time></div></div>`;
  }).join('') || '<p class="quiet-copy">还没有新动态。<br>从一首喜欢的歌开始吧。</p>';
}

function refreshActivityTimes() {
  for (const time of document.querySelectorAll('#activities time, .ms-room-activity-list time')) {
    const label = formatRoomActivityTime(Date.parse(time.dateTime), state.serverNow);
    if (time.textContent !== label) time.textContent = label;
  }
}

function sourceSharingPanel(location) {
  return `<section class="room-source-sharing" aria-labelledby="${location}-sharing-title">
    <h3 id="${location}-sharing-title" class="room-source-sharing-title">会员增益</h3>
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
  for (const [id] of sourceSharingPlatforms) {
    const platform = sharing?.[id];
    const active = platform?.active === true;
    const item = panel.querySelector(`[data-sharing-platform="${id}"]`);
    const status = item.querySelector('.room-source-sharing-status');
    const message = !online ? '正在重连' : !platform ? '状态不可用' : active ? '已开启' : '暂无在线会员';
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

function renderLogin({ roomAccessRequired = false } = {}){
  clearSessionVolume();
  clearAndroidMediaState();
  clearWebMediaState();
  document.body.classList.remove('is-playing','session-active');
  // The shipped Android shell recognizes #login-form as ready for interaction.
  const panel = roomAccessRequired ? `
    <form id="login-form" class="login-form" method="post" data-room-access>
      <h2>输入房间口令</h2>
      <p>请使用房间主人发给你的口令。</p>
      <label class="form-label" for="room-access-code">房间口令</label>
      <input class="text-input" id="room-access-code" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="128" aria-describedby="room-access-error" required autofocus>
      <p class="form-error" id="room-access-error" role="alert"></p>
      <button type="submit" class="button primary wide">继续 ${icon('arrow')}</button>
    </form>` : `<form id="login-form" class="login-form"><span class="room-eyebrow">WELCOME TO OUR LITTLE ROOM</span><h2>好久不见，来听歌吧。</h2><p>输入你的名字，就能回到房间。</p><label class="form-label" for="username">你的名字</label><input class="text-input" id="username" name="username" autocomplete="username" maxlength="24" placeholder="例如：听众" required autofocus/><p class="form-error" id="login-error" role="alert"></p><button type="submit" class="button primary wide">进入房间 ${icon('arrow')}</button><p class="login-note">歌单和收藏跟着你的名字保存。</p></form><div class="login-divider"><span>第一次来？</span></div><form id="register-form" class="register-form"><label class="form-label" for="register-name">注册一个新名字</label><div class="register-row"><input class="text-input" id="register-name" maxlength="16" autocomplete="off" placeholder="想让大家怎么称呼你" required/><button type="submit" class="button outline">注册</button></div><p class="form-error" id="register-error" role="alert"></p><p class="login-note" id="register-note">每台设备每 24 小时可以注册一个名字。</p></form>`;
  const download = legacyAndroidUpdate ? `<a class="login-apk-download" href="${ANDROID_DOWNLOAD_URL}">下载新版 APK</a>` : '';
  $('#app').innerHTML=`<main class="login-layout"><section class="login-art"><a class="brand" href="${homePath}">${brand}<div><div class="brand-name">同频</div><p class="brand-sub">TOGETHER IN TUNE</p></div></a><div class="login-art-copy"><span class="label">GOOD MUSIC, GOOD COMPANY.</span><h1>把耳机里的世界，<br>分你一半。</h1><p>一个房间，几位朋友。<br>让喜欢的歌，陪我们待一会儿。</p><div class="login-platforms">${badge('netease')}${badge('qq')}</div></div><div class="login-record" aria-hidden="true"><span>同频<br><small>SIDE A · TOGETHER</small></span></div><span class="login-art-footer">A LITTLE MUSIC, A LITTLE CLOSER.</span></section><section class="login-panel">${panel}${download}<span class="login-footer">同频 · 因为音乐，所以靠近。</span></section></main>`;
}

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

function readSession() { return startupRequest('/api/session', undefined, androidShell ? 6000 : 12000); }

async function submitRoomAccess(form) {
  const button = form.querySelector('[type="submit"]');
  if (button.disabled) return;
  const input = form.querySelector('#room-access-code');
  const notice = form.querySelector('#room-access-error');
  const code = input.value.trim();
  if (!code) {
    notice.textContent = '请输入房间口令。';
    input.focus();
    return;
  }
  const original = button.innerHTML;
  button.disabled = true;
  button.textContent = '正在验证…';
  input.readOnly = true;
  input.removeAttribute('aria-invalid');
  form.setAttribute('aria-busy', 'true');
  notice.textContent = '';
  try {
    const result = await startupRequest('/api/room/access', { method: 'POST', body: { code } }, 10000);
    if (result.unlocked !== true) throw new Error('Room access not confirmed');
    input.value = '';
    if (androidShell) await openAndroidRoom();
    else await openBrowserRoom();
  } catch (error) {
    if (error.code === 'invalid-room-entry-code') {
      notice.textContent = '房间口令不正确，请重新输入。';
      input.setAttribute('aria-invalid', 'true');
      input.value = '';
    } else if (error.status === 429) notice.textContent = '尝试次数过多，请稍后再试。';
    else notice.textContent = '暂时无法验证口令，请稍后重试。';
    input.focus();
  } finally {
    input.readOnly = false;
    button.disabled = false;
    button.innerHTML = original;
    form.removeAttribute('aria-busy');
  }
}

async function openBrowserRoom() {
  try {
    const session = await readSession();
    if (session.roomAccessRequired || !session.user) renderLogin(session);
    else await startSession();
  } catch (error) {
    if (error?.status === 401) await returnToLogin();
    else renderBrowserConnectionError();
  }
}

function renderBrowserConnectionError() {
  $('#app').innerHTML = '<main class="boot-screen"><section><p role="status">暂时无法连接房间，请稍后重试。</p><button type="button" class="button primary">重试连接</button></section></main>';
  $('.boot-screen button').addEventListener('click', openBrowserRoom, { once: true });
}

function renderAndroidConnection(failed = false) {
  const title = failed ? '暂时无法连接房间' : '正在连接房间…';
  const detail = failed ? '请检查网络后重试。' : '正在获取房间状态，请稍候。';
  $('#app').innerHTML = `<main id="android-room-connection"><section aria-labelledby="android-connection-title">
    <span aria-hidden="true">${brand}</span><h1 id="android-connection-title">${title}</h1><p role="status">${detail}</p>
    ${failed ? '<button type="button" class="button primary">重试连接</button>' : '<progress aria-label="正在连接"></progress>'}
  </section></main>`;
  $('#android-room-connection button')?.addEventListener('click', openAndroidRoom, { once: true });
}

async function openAndroidRoom() {
  try {
    await startSession();
  } catch (error) {
    if (error?.status === 401) {
      try {
        const session = await readSession();
        if (session.roomAccessRequired || !session.user) {
          renderLogin(session);
          return;
        }
      } catch { /* Keep the same session on a connection failure. */ }
    }
    renderAndroidConnection(true);
  }
}

async function returnToLogin() {
  if (returningToLogin) return;
  returningToLogin = true;
  feedbackRetryAt = 0;
  clearSessionVolume();
  cancelSearch();
  bilibiliLibrary?.destroy();
  bilibiliLibrary = null;
  const oldPlatformAuth=platformAuth;
  platformAuth=null;
  mobileShell?.destroy();
  mobileShell=null;
  desktopVoteProgress.destroy();
  lyricsPage.close();
  lyricsPage.update({track:null,connected:false});
  document.body.classList.remove('session-active');
  unsubscribe?.();
  unsubscribe=null;
  audio?.destroy();
  audio=null;
  clearAndroidMediaState();
  clearWebMediaState();
  store?.disconnect();
  store=null;
  state=null;
  document.querySelectorAll('dialog[open]').forEach(d=>d.close());
  if (androidShell) renderAndroidConnection();
  else $('#app').innerHTML='<div class="boot-screen">同频 · 正在连接房间…</div>';
  try {
    await oldPlatformAuth?.destroy();
    const session=await readSession();
    renderLogin(session);
  } catch {
    if(androidShell)renderAndroidConnection(true);
    else renderBrowserConnectionError();
  } finally {
    returningToLogin=false;
  }
}
async function startSession(){
  if (usageExiting || !hasAcceptedUsage()) return;
  if (androidShell) renderAndroidConnection();
  else $('#app').innerHTML='<div class="boot-screen">同频 · 正在连接房间…</div>';
  const client = new RoomClient({ onError: error => { if (store === client) report(error); } });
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
  store=client;state=store.getState();audioStatus={state:'idle',kind:null};lastTrack=undefined;lastListKey='';lastNavKey='';lastMembersKey='';lastActivitiesKey='';
  renderShell();
  platformAuth=new PlatformAuth({onConnected:platform=>musicAccountChanged(platform,true),onDisconnected:platform=>musicAccountChanged(platform,false),onError:report});
  document.body.classList.add('session-active');
  mountMobileShell();
  audio=new AudioPlayer(store,{onStatus:status=>{audioStatus=status;renderPlayback();},onError:report,onBlocked:()=>notify('浏览器需要你点一下播放，才能开始收听。')});
  audioStatus=audio.getStatus();
  audio.audio.id='client-audio';audio.audio.hidden=true;$('#app').append(audio.audio);
  unsubscribe=store.subscribe(render);render(state);
  void client.watchPlaylistImports();
  if (androidShell) {
    try { window.TongpinNative?.postMessage(JSON.stringify({ type: 'TONGPIN_ROOM_READY', version: 1 })); }
    catch { /* The room can open without native diagnostics. */ }
  }
}
function renderShell(){
  const me=MEMBERS.find(m=>m.id===state.user.username)||{name:state.user.username,initials:[...state.user.username][0],color:'#d17952'};
  $('#app').innerHTML=`
  <aside class="sidebar" aria-label="主导航"><button type="button" class="brand" data-action="view" data-view="queue" aria-label="同频首页">${brand}<div><div class="brand-name">同频</div><p class="brand-sub">TOGETHER IN TUNE</p></div></button>
    <nav class="sidebar-nav"><p class="nav-caption">你的音乐空间</p><button class="nav-button active" data-action="view" data-view="queue" title="一起听房间">${icon('room')}<span>一起听房间</span><i class="live-dot"></i></button><p class="nav-caption">我的音乐</p><button class="nav-button" data-action="view" data-view="favorites" title="我的收藏">${icon('heart')}<span>我的收藏</span><span class="nav-count" id="favorite-count">0</span></button><button class="nav-button" data-action="view" data-view="history" title="最近听过">${icon('clock')}<span>最近听过</span></button><div class="playlist-nav-heading"><p class="nav-caption">我的歌单</p><button class="icon-button" data-action="library" aria-haspopup="dialog" aria-label="打开我的歌单" title="打开我的歌单">${icon('list')}</button></div><div id="playlist-nav"></div></nav>
    <footer class="sidebar-footer">
      <button type="button" class="sidebar-account-toggle" data-action="desktop-settings" aria-haspopup="dialog" aria-label="设置" title="设置">
        ${avatar(me)}
        <span class="sidebar-account-copy">
          <strong id="sidebar-account-name" title="${esc(state.user.username)}">${esc(state.user.username)}</strong>
        <span>我的 · 设置</span>
        </span>
        ${icon('settings', 'sidebar-settings-icon')}
      </button>
      <small class="sidebar-version">v${TONGPIN_VERSION}</small>
    </footer>
  </aside>
  <div class="workspace"><header class="topbar"><div class="breadcrumb"><span>我的空间</span>${icon('chevron','sm')}<span>一起听房间</span></div><div class="mobile-brand">${brand}同频</div><div class="top-actions"><span class="date-label">A LITTLE MUSIC, A LITTLE CLOSER.</span></div></header>
  <main class="content"><section class="room-heading" aria-label="房间信息"><div><div class="room-eyebrow">YOUR LITTLE LISTENING ROOM</div><h1 id="room-title"></h1><p>把喜欢的歌，放给同频的人听。</p></div><div class="heading-actions"><button class="button outline" data-action="settings" aria-label="房间设置">${icon('settings')}<span class="settings-label">房间设置</span></button></div></section>
  <div class="room-layout"><div class="main-column"><section class="player-card" aria-label="音乐播放器"><div class="card-header"><div class="playing-label">${wave}<span id="playback-status">等待一首好歌</span></div><div class="desktop-hero-actions"><span class="audio-label" id="audio-label">CLIENT AUDIO</span><button class="desktop-player-open button outline" data-action="open-player">${icon('music')}打开播放器</button></div></div><div class="album-stage"><div class="album-art-wrap" id="album-stage-art"></div><div class="track-details"><span class="track-category" id="track-category">✦ &nbsp; 音乐，让彼此靠近</span><div class="track-vip-title"><h2 class="track-title" id="track-title"></h2><span class="current-track-vip" id="track-vip" hidden></span></div><p class="track-artist" id="track-artist"></p><p class="track-album" id="track-album"></p><p class="track-quote">把耳机里的世界，<br>分你一半。</p><div class="requested-by" id="requested-by"></div><button class="track-like" id="current-like" data-action="like-current"></button><a class="source-link" id="source-link" target="_blank" rel="noopener noreferrer" hidden>在原平台打开 ${icon('arrow')}</a></div></div>
  <div class="player-controls"><div class="desktop-now-playing"><button class="desktop-cover" data-action="open-player" aria-label="打开当前歌曲播放器"><img id="desktop-cover-art" src="${appPath('assets/favicon.svg')}" alt="" referrerpolicy="no-referrer"/></button><button class="desktop-song-copy" data-action="open-player"><span class="track-vip-title"><strong class="desktop-track-name track-vip-name" id="desktop-track-name">等待一首好歌</strong><span class="current-track-vip" id="desktop-track-vip" hidden></span></span><span class="desktop-track-subline"><span class="desktop-track-artist" id="desktop-track-artist"></span><span class="audio-quality-badge desktop-audio-quality" id="desktop-audio-quality" hidden></span></span></button><button class="desktop-footer-like icon-button" data-action="like-current" aria-label="收藏当前歌曲">${icon('heart')}</button></div><label class="sr-only" for="progress">播放进度</label><input class="progress" id="progress" type="range" min="0" max="1" value="0" step="1"/><div class="time-row"><span id="elapsed">0:00</span><span id="duration">0:00</span></div><div class="playback-row"><span class="playback-hint" id="playback-hint">${icon('music')}浏览器直接播放</span><div class="playback-buttons"><button class="icon-button" data-action="restart" id="restart-button" aria-label="从头播放" title="从头播放">${icon('previous')}</button><button class="play-toggle" id="play-toggle" data-action="play" aria-label="播放">${icon('play')}</button><button class="icon-button" id="next-button" data-action="vote" aria-label="投票切换下一首" title="投票切换下一首">${icon('next')}</button></div><div class="volume-control"><button class="audio-quality-trigger" id="desktop-quality-trigger" data-action="quality" aria-label="设置本机播放音质">音质</button><button class="icon-button" id="mute-button" data-action="mute" aria-label="静音"></button><label class="sr-only" for="volume">音量</label><input class="volume-slider" id="volume" type="range" min="0" max="100" value="65"/></div></div></div><div id="audio-notice" class="audio-notice" hidden><span role="status"></span><button type="button" class="feedback-link" data-action="feedback-location" hidden>前往「我的」使用 Bug 反馈</button></div><div class="vote-bar"><button type="button" class="vote-button vote-progress" id="vote-button" data-action="vote">${voteProgressMarkup()}</button></div></section>
  <section aria-labelledby="queue-title"><div class="section-heading"><div class="section-title"><h2 id="queue-title">接下来播放</h2><span class="counter" id="queue-count">0</span></div><div class="section-actions"><div id="playlist-refresh-option" hidden><button type="button" class="playlist-refresh-toggle" data-action="playlist-refresh-option" aria-pressed="false">打开时更新</button></div><button class="queue-mode" id="manage-playlist" data-action="manage-playlist" hidden>${icon('trash')}移除歌单</button><button class="add-song" id="playlist-add-tracks" data-action="playlist-search" hidden>${icon('plus')}添加歌曲</button><button class="add-song" data-action="search" data-song-list-action>${icon('plus')}点歌</button><button class="add-song" data-action="bilibili-link" data-bili-list-action hidden>${icon('link')}添加链接</button><button class="add-song" data-action="bilibili-search" data-bili-list-action hidden>${icon('search')}搜索 B 站视频</button></div></div><div id="playlist-notice" class="playlist-notice" role="status" hidden></div><div id="track-list"></div><div class="queue-footer" id="queue-footer">让好音乐继续</div></section></div>
  <aside class="right-column" aria-label="一起听的伙伴"><section class="listeners-card"><div class="listeners-header"><h2>${icon('users')}一起听的人</h2><span class="online-tag" id="online-count"></span></div>${sourceSharingPanel('desktop')}<div id="listeners"></div></section><section class="lyric-teaser" aria-label="歌词播放器"><div class="label">A MOMENT IN THE MUSIC</div><div class="quote-mark" aria-hidden="true">“</div><p>让旋律流动，<br>让此刻停留。</p><div class="coming-soon">${icon('sparkles')}点开歌曲，进入沉浸歌词</div></section><section class="activity"><div class="activity-header"><h2>最近动态</h2>${icon('clock')}</div><div id="activities"></div></section></aside></div><footer class="page-footer"><span class="footer-brand">${icon('room')}同频 · 因为音乐，所以靠近。</span><span>MAKE YOURSELF AT HOME. ♪</span></footer></main></div>
  <nav class="mobile-nav" aria-label="音乐导航"><button data-action="view" data-view="queue" class="active">${icon('room')}一起听</button><button data-action="library">${icon('list')}我的歌单</button><button data-action="view" data-view="favorites">${icon('heart')}我的收藏</button><button data-action="search">${icon('search')}点歌</button></nav>`;
}
function currentPlaylist(){return state && libraryPlaylists(state).find(p=>`playlist:${p.id}`===state.view);}

function updateDesktopContext() {
  const playlist=currentPlaylist();
  const inRoom=state.view==='queue';
  document.body.dataset.desktopView=inRoom?'room':'library';
  $('#room-title').textContent=inRoom?state.roomName:playlist?.name||({favorites:'我喜欢的音乐',history:'最近播放'}[state.view]||'我的音乐');
  $('.room-heading .room-eyebrow').textContent=inRoom?'一起听 · 我们的音乐房间':'我的音乐';
  $('.room-heading p').textContent=inRoom?'好音乐，值得和你一起听。':playlist?`${playlist.platform === 'custom' ? '自建歌单' : platformName(playlist.platform)}${canRefreshPlaylist(playlist)?' · 只读':''}${state.playlistOpening?'':` · ${playlist.tracks.length} ${playlist.platform==='bilibili'?'条视频':'首歌曲'}`}`:'把喜欢的旋律，留在这里。';
  $('.breadcrumb span:last-child').textContent=inRoom?'一起听':playlist?.name||({favorites:'我喜欢',history:'最近播放'}[state.view]||'我的音乐');
  const action=$('.heading-actions button');const targetAction=inRoom?'settings':'view';
  if(action.dataset.action!==targetAction){action.dataset.action=targetAction;action.dataset.view='queue';action.setAttribute('aria-label',inRoom?'房间设置':'回到房间');action.innerHTML=`${icon(inRoom?'settings':'room')}<span class="settings-label">${inRoom?'房间设置':'回到房间'}</span>`;}
}

function refreshCompanionViews() {
  if(!state?.user)return;
  mobileShell?.update(state,audioStatus);
  refreshLyricsPage();
}

function refreshLyricsPage() {
  lyricsPage.update({
    track:state.current,
    user:state.user,
    userColor:state.members.find(member=>member.id===state.user.username)?.color,
    elapsed:state.elapsed,
    playing:state.playing,
    preparationLabel:roomPreparationLabel(state),
    volume:state.muted?0:state.volume,
    showVolumeSlider:state.showVolumeSlider,
    connected:state.connected,
    canSkip:state.queue.length>0&&!state.votes.includes(state.user.username),
    members:state.members.length,
    status:audioStatus,
    localAudio:audio?{trackId:audio.getStatus().currentId,currentTime:audio.currentTime,readyState:audio.audio.readyState,paused:audio.audio.paused,error:Boolean(audio.audio.error)}:null,
  });
}

function openPlayer({ fromMini = false } = {}) {
  if(!state?.current){notify('先从歌单里，点一首喜欢的歌。');return;}
  if(lyricsPage.dialog.open)return;
  closeDialogs();
  refreshLyricsPage();
  lyricsPage.open({ fromMini });
}

async function playRoom() {
  const result=await toggleRoomPlayback(store,audio);
  if(!result.ready&&result.message)notify(result.message);
  return result.response||result;
}

async function voteRoom() {
  const result=await store.voteSkip();
  notify(result.skipped?'大家决定，切换下一首。':`已投票 · ${state.votes.length} / ${state.threshold}，等待其他听众。`);
  return result;
}

function postAndroidMediaState(data) {
  try {
    window.TongpinNative?.postMessage(JSON.stringify({type:'TONGPIN_MEDIA_STATE', version:1, ...data}));
  } catch { /* The room continues playing without system controls. */ }
}

function clearAndroidMediaState() {
  if (!androidMediaState) return;
  androidMediaState=null;
  postAndroidMediaState({status:'none'});
}

const webMedia = androidShell ? null : new WebMediaSession({
  onPlay:()=>{ if(state&&(!state.playing||['blocked','error'].includes(audioStatus.state))) playRoom().catch(report); },
  onPause:()=>{ if(state?.playing) playRoom().catch(report); },
  onSeek:seconds=>{ if(state?.connected&&!roomPreparationLabel(state)) store?.seek(seconds).catch(report); },
  onSeekRelative:delta=>{ if(!state?.connected||roomPreparationLabel(state)) return; const duration=Number(state.current?.duration)||Infinity; store?.seek(Math.max(0,Math.min(duration,Number(state.elapsed)+delta))).catch(report); },
  onPrevious:()=>{ if(state?.connected&&!roomPreparationLabel(state)) store?.seek(0).catch(report); },
  onNext:()=>{ if(state?.connected&&state.queue.length) voteRoom().catch(report); },
});

function clearWebMediaState(){ webMedia?.clear(); }

function updateWebMediaState(){
  if(!webMedia) return;
  const track=state?.current;
  if(!track||!state?.connected){ webMedia.clear(); return; }
  const sameTrack=audioStatus.currentId===track.id;
  const media=audio?.audio;
  const preparing=Boolean(roomPreparationLabel(state));
  const playing=Boolean(!preparing&&state.playing&&sameTrack&&audioStatus.state==='playing'&&media&&!media.paused&&state.connected);
  const hasPosition=Boolean(!preparing&&sameTrack&&media&&media.readyState>=1&&Number.isFinite(media.currentTime));
  webMedia.update({
    track:{id:track.id,title:track.title,artist:track.artist,album:track.album,cover:track.cover},
    playing, connected:state.connected,
    status:sameTrack?audioStatus.state:'',
    position:hasPosition?media.currentTime:state.elapsed,
    duration:Number(track.duration)||0,
    canSeek:Boolean(state.connected&&hasPosition&&audioStatus.kind==='full'&&(Number(track.duration)||0)>0),
    canNext:Boolean(state.connected&&state.queue.length>0&&!state.votes.includes(state.user?.username)),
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
  const track=state.current;
  if (!track || !audio) { clearAndroidMediaState(); return; }
  const sameTrack=audioStatus.currentId===track.id;
  const preparing=Boolean(roomPreparationLabel(state));
  if (audioStatus.currentId && !sameTrack && !preparing) return;
  const playing=!preparing && state.connected && sameTrack && audioStatus.state==='playing' && !audio.audio.paused && state.playing;
  // Publish after this device starts playback, including starts triggered by the room.
  if (!playing && !androidMediaState) return;
  const status=playing?'playing':preparing||state.connected&&state.playing&&sameTrack&&audioStatus.state==='loading'?'buffering':'paused';
  const durationMs=Math.round((Number(track.duration)||0)*1000);
  const hasPosition=!preparing && sameTrack && audio.audio.readyState>=1;
  const positionMs=Math.min(durationMs, Math.round(Math.max(0, hasPosition?audio.currentTime:state.elapsed)*1000));
  const data={
    title:String(track.title||'同频').slice(0,160), artist:String(track.artist||'').slice(0,160),
    album:String(track.album||'').slice(0,160), artwork:androidArtworkURL(track.cover), status, durationMs,
    canNext:state.connected && state.queue.length>0 && !state.votes.includes(state.user.username),
    canSeek:state.connected && hasPosition && audioStatus.kind==='full' && durationMs>0,
  };
  const key=JSON.stringify([track.id, data]);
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
  notify(`《${trackById(id)?.title||'歌曲'}》已加入房间`);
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
  mobileShell?.destroy();
  mobileShell=new MobileShell({
    getTrack:trackById,
    getCatalog:()=>CATALOG,
    getMembers:()=>MEMBERS,
    onView:(view, options)=>store.setView(view, options),
    onSearch:openSearch,
    onImport:openImport,
    onCreatePlaylist:openCreatePlaylist,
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
    onUsage:()=>showUsageConsent({ review: true, slide: true }),
    onOpenSource:openSource,
    onRevokeUsage:()=>revokeUsageConsent({beforeExit:stopForUsageExit}),
    onAccounts:openMusicAccounts,
    onRename:openRenameDialog,
    sourceSharingPanel: () => sourceSharingPanel('mobile'),
    onSourceSharingRender: updateSourceSharingPanel,
    onQuality:openQuality,
    onTheme:openThemePicker,
    onPlaybackPage:playbackSettingsScreen.open,
    onDefaultVolume:value=>store.setDefaultVolume(value),
    onShowVolumeSlider:visible=>store.setVolumeSliderVisible(visible),
    onShowDockGradient:visible=>store.setDockGradientVisible(visible),
    onPlay:playRoom,
    onSeek:position=>store.seek(position),
    onMute:()=>store.toggleMute(),
    onVolume:value=>store.setVolume(value),
    onVote:voteRoom,
    onLike:id=>store.toggleLike(id),
    onAdd:addTrackToRoom,
    onRemove:async id=>{await store.removeTrack(id);notify('已从待播列表移除。');},
    onDeletePlaylist:confirmDeletePlaylist,
    onPlaylistRefresh:(id)=>changePlaylistRefresh(id),
    onLogout:confirmLogout,
    onOpenPlayer:openPlayer,
    onError:report,
  });
  mobileShell.mount($('#app'));
}
async function changePlaylistRefresh(id) {
  const playlist = state.playlists.find(item => item.id === id);
  if (!canRefreshPlaylist(playlist)) return;
  await store.setPlaylistRefresh(id, !playlist.refreshOnOpen);
}
function renderList(){
  const focused=document.activeElement?.closest('#track-list button');const focusId=focused?.dataset.id,focusAction=focused?.dataset.action;
  const playlist=currentPlaylist();
  const bilibili=playlist?.platform==='bilibili';
  const custom=playlist?.platform==='custom';
  const inQueue=state.view==='queue';
  const opening=state.playlistOpening;
  const ids=playlist?playlist.tracks.map(t=>t.id):state.view==='favorites'?state.liked:state.view==='history'?state.history:state.queue;
  $('#queue-title').textContent=inQueue?'接下来播放':bilibili?'视频列表':'歌曲列表';
  $('#queue-count').textContent=ids.length;$('#queue-count').hidden=opening;
  $('#manage-playlist').hidden=!playlist||bilibili;
  document.querySelectorAll('[data-bili-list-action]').forEach(button=>{button.hidden=!bilibili;});
  document.querySelectorAll('[data-song-list-action]').forEach(button=>{button.hidden=bilibili||opening;});
  const refresh=$('#playlist-refresh-option');
  refresh.hidden=!canRefreshPlaylist(playlist);
  if(!refresh.hidden){
    const button=refresh.querySelector('button');
    button.dataset.id=playlist.id;
    button.setAttribute('aria-pressed',String(playlist.refreshOnOpen===true));
    button.disabled=state.connected===false;
  }
  const addButton=$('#playlist-add-tracks');
  addButton.hidden=!custom;
  addButton.disabled=state.connected===false;
  $('#track-list').classList.toggle('custom-track-list', custom);
  $('#queue-footer').textContent=playlist?'好歌，慢慢听':state.view==='favorites'?'收藏每一次心动':state.view==='history'?'每一首，都是此刻的回忆':'让好音乐继续';
  const detail=playlist?.partial?`已保存 ${playlist.tracks.length} / ${playlist.total} 首，部分曲目未能读取。`:'';
  const notes=opening?'':state.playlistOpenFailed?PLAYLIST_REFRESH_FALLBACK:detail;
  $('#playlist-notice').hidden=!notes;$('#playlist-notice').textContent=notes;
  $('#track-list').classList.toggle('bilibili-track-list',bilibili);
  $('#track-list').setAttribute('aria-busy',String(opening));
  if(opening){
    $('#track-list').innerHTML='<div class="playlist-opening" role="status"><span class="playlist-spinner" aria-hidden="true"></span>正在更新歌单…</div>';
    return;
  }
  if(bilibili&&!ids.length){
    $('#track-list').innerHTML=`<div class="empty-state">${icon('music')}<div>这里还没有收藏的 B 站视频。</div><button class="button outline" data-action="bilibili-search" style="margin-top:15px">搜索 B 站视频</button></div>`;
    if(focusAction)$('#track-list button').focus({preventScroll:true});
    return;
  }
  if(!ids.length){
    const canPickFromPlaylist=!custom&&state.playlists.length>0;
    const description=state.view==='favorites'?'遇到喜欢的歌，点亮那颗小爱心。':state.view==='history'?'播放过的歌曲，会在这里留下记录。':playlist?'这张歌单还没有歌曲。':canPickFromPlaylist?'从自己的歌单里，点一首喜欢的歌。':'暂无待播歌曲';
    const pickButton=canPickFromPlaylist?'<button class="button outline" data-action="search" style="margin-top:15px">从歌单点歌</button>':'';
    $('#track-list').innerHTML=`<div class="empty-state">${icon(state.view==='favorites'?'heart':'music')}<div>${description}</div>${pickButton}</div>`;
    if(focusAction)(custom?addButton:$('#track-list button')||$('.section-actions [data-action="search"]'))?.focus({preventScroll:true});
    return;
  }
  const rows=ids.map((id,index)=>{
    const t=trackById(id);if(!t)return '';
    const liked=state.liked.includes(id),queued=state.queue.includes(id)||state.currentId===id;
    const trackId=esc(id),title=esc(t.title);
    const requester=t.requestedBy===state.user.username?'你':t.requestedBy||'朋友';
    return `<div class="queue-item">
      <span class="track-number">${String(index+1).padStart(2,'0')}</span>
      <div class="queue-track"><img class="queue-cover" data-artwork-track="${trackId}" src="${safeImage(t.cover || neteaseArtworkPath(t.id))}" alt="" width="40" height="40" loading="lazy" referrerpolicy="no-referrer"/><div class="queue-track-info"><strong><span class="song-name">${title}</span>${badge(t.platform)}${trackVipBadge(t)}</strong><small>${esc(t.artist)}</small></div></div>
      <span class="queued-by">${esc(inQueue?requester:platformShortName(t.platform))}</span>
      <span class="track-duration">${formatTime(t.duration)}</span>
      <div class="track-actions">
        ${(bilibili || custom) && t.platform === 'bilibili' ? `<button class="icon-button" data-action="bilibili-preview" data-id="${trackId}" aria-label="试听${title}" title="试听">${icon('play')}</button>` : ''}
        ${custom ? `<button class="icon-button" data-action="playlist-remove-track" data-playlist-id="${esc(playlist.id)}" data-id="${trackId}" aria-label="从歌单移除：${title}" title="从歌单移除" ${state.connected === false ? 'disabled' : ''}>${icon('trash')}</button>`
          : `<button class="icon-button ${liked?'liked':''}" data-action="like" data-id="${trackId}" aria-label="${liked?'取消收藏':'收藏'}${title}" aria-pressed="${liked}">${icon('heart')}</button>`}
        ${inQueue?`<button class="icon-button" data-action="remove" data-id="${trackId}" aria-label="从列表移除${title}">${icon('close')}</button>`:`<button class="icon-button" data-action="add" data-id="${trackId}" aria-label="将${title}加入房间" ${queued?'disabled':''}>${icon(queued?'check':'plus')}</button>`}
      </div></div>`;
  }).join('');
  $('#track-list').innerHTML=`<div class="queue-head" aria-hidden="true"><span>#</span><span>${bilibili?'视频 / UP 主':'歌曲 / 艺术家'}</span><span class="queued-by">${inQueue?'点歌人':'平台'}</span><span>时长</span><span></span></div><div class="queue-list">${rows}</div>`;
  if(focusAction){const replacement=[...document.querySelectorAll('#track-list button')].find(b=>b.dataset.id===focusId&&b.dataset.action===focusAction)||$('#track-list button')||$('.add-song');replacement?.focus({preventScroll:true});}
}
function renderPlaylistImports(panel){
  if(panel)renderPlaylistImportStatus(panel,state.playlistImports);
}
function renderNav(){
  const playlists=libraryPlaylists(state);
  const key=JSON.stringify(playlists.map(p=>[p.id,p.name,p.platform,p.cover||p.tracks[0]?.cover,p.tracks.length]));
  renderLibraryDialog(playlists,key);
  if(key!==lastNavKey){
    const items=playlists.map(p=>`<button class="nav-button playlist-nav-button" data-action="view" data-view="playlist:${esc(p.id)}" title="${esc(p.name)}"><span class="mini-platform ${esc(p.platform)}" aria-hidden="true">${platformMark(p.platform)}</span><span class="nav-playlist-name">${esc(p.name)}</span><span class="nav-count">${p.tracks.length}</span></button>`).join('');
    $('#playlist-nav').innerHTML=items;
    lastNavKey=key;
  }
  document.querySelectorAll('[data-action="view"]').forEach(b=>{const active=b.dataset.view===state.view;b.classList.toggle('active',active);if(active)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');});
  const libraryButton=$('.mobile-nav [data-action="library"]');libraryButton?.classList.toggle('active',state.view.startsWith('playlist:'));
}
function renderMembers(){
  const key=JSON.stringify([state.user,MEMBERS,state.connected]);
  if(key===lastMembersKey)return;
  lastMembersKey=key;
  const own=MEMBERS.find(member=>member.id===state.user.username)||{id:state.user.username,name:state.user.username};
  $('.sidebar-account-toggle .avatar').outerHTML=avatar(own);
  const accountName=$('#sidebar-account-name');
  accountName.textContent=state.user.username;
  accountName.title=state.user.username;
  $('#online-count').innerHTML=`<i></i>${MEMBERS.length} 人在线`;
  $('#listeners').innerHTML=MEMBERS.map(m=>`<div class="listener-row">${avatar(m)}<div class="listener-info"><div class="listener-name">${esc(m.name)}${m.id===state.user.username?'<span class="member-tag">你</span>':''}</div>${state.connected?memberVipBadges(m):''}<div class="listener-note">${m.id===state.user.username?'已经在同一个房间':'音乐让我们待在一起'}</div></div>${bars}</div>`).join('');
  return true;
}
function renderPlayback(){
  if(!state||!$('#play-toggle'))return;const track=trackById(state.currentId),preparationLabel=roomPreparationLabel(state),actual=!preparationLabel&&audioStatus.currentId===state.currentId&&audioStatus.state==='playing';document.body.classList.toggle('is-playing',actual);
  const blocked=['blocked','error'].includes(audioStatus.state);const pause=!preparationLabel&&state.playing&&!blocked;
  $('#play-toggle').innerHTML=icon(pause?'pause':'play');$('#play-toggle').setAttribute('aria-label',preparationLabel|| (blocked?'开始收听':pause?'暂停':'播放'));$('#play-toggle').setAttribute('aria-pressed',String(actual));$('#play-toggle').disabled=!track||!state.connected||Boolean(preparationLabel);
  $('#playback-status').textContent=!track?'等待一首好歌':preparationLabel||({loading:'正在获取音源…',playing:isPlayingSharedAudio(state,audioStatus)?'正在使用会员增益':'NOW PLAYING · 正在播放',blocked:'点一下播放，开始收听',error:'此歌曲暂不可播放',paused:'NOW PLAYING · 已暂停',ready:'NOW PLAYING · 已就绪'}[audioStatus.state]||'NOW PLAYING · 当前歌曲');
  const qualityStatus=audioStatus.currentId===state.currentId?audioStatus:{};const qualityLabel=formatAudioQuality(qualityStatus,{compact:true});
  $('#audio-label').textContent=qualityLabel||(audioStatus.kind==='preview'?'试听片段':'CLIENT AUDIO');
  const qualityNode=$('#desktop-audio-quality');if(qualityNode){qualityNode.hidden=!qualityLabel;qualityNode.textContent=qualityLabel;qualityNode.title=formatAudioQuality(qualityStatus);qualityNode.setAttribute('aria-label',qualityLabel?`实际音质：${formatAudioQuality(qualityStatus)}`:'');qualityNode.dataset.lossless=String(qualityStatus.quality?.lossless===true);qualityNode.dataset.limited=String(qualityStatus.qualityLimited===true);}
  const qualityTrigger=$('#desktop-quality-trigger');if(qualityTrigger){qualityTrigger.textContent=qualityLabel||'音质';qualityTrigger.title=audioQualityExplanation(qualityStatus)||'设置本机播放音质';}
  refreshQualityDialog();
  const failed=!preparationLabel&&hasPlaybackFailure(state.currentId,audioStatus);
  const notice=$('#audio-notice');const message=failed?(audioStatus.message||'平台暂未提供可播放音源，可在原平台查看。'):qualityStatus.kind==='preview'?'此音源为平台提供的试听片段，并非完整歌曲。':qualityStatus.previewEnded?'试听片段已结束。完整歌曲请在原平台查看，或投票换下一首。':qualityStatus.state==='blocked'?'浏览器暂停了自动播放，请点一下播放按钮开始收听。':qualityStatus.fallbackReason||'';
  notice.hidden=!message;
  const noticeMessage=notice.querySelector('span');
  if(noticeMessage.textContent!==message)noticeMessage.textContent=message;
  notice.querySelector('button').hidden=!failed;
  $('#elapsed').textContent=formatTime(state.elapsed);$('#progress').value=state.elapsed;$('#progress').max=track?.duration||1;$('#progress').disabled=!track||!state.connected||Boolean(preparationLabel);$('#progress').style.setProperty('--progress',`${track?.duration?Math.min(100,state.elapsed/track.duration*100):0}%`);$('#progress').setAttribute('aria-valuetext',`${formatTime(state.elapsed)}，共${formatTime(track?.duration)}`);
  renderTrackVip($('#track-vip'), track);
  renderTrackVip($('#desktop-track-vip'), track);
  const desktopArtist=$('#desktop-track-artist');if(desktopArtist)desktopArtist.textContent=preparationLabel||(audioStatus.state==='error'?'暂时无法播放 · 点开查看':audioStatus.state==='blocked'?'点击播放，开始收听':track?.artist||'');
  refreshCompanionViews();
  updateAndroidMediaState();
  updateWebMediaState();
}
function render(nextState){
  if(!nextState?.user)return;
  state=nextState;if(!$('#room-title'))return;const track=trackById(state.currentId);updateDesktopContext();document.title=`同频 · ${state.roomName}`;
  if(lastTrack!==state.currentId){
    $('#album-stage-art').innerHTML=track?`<img class="album-art" id="album-art" data-artwork-track="${esc(track.id)}" src="${safeImage(track.cover || neteaseArtworkPath(track.id))}" alt="${esc(track.album||track.title)}专辑封面" width="600" height="600" referrerpolicy="no-referrer"/>`:'<div class="empty-album"><div class="empty-vinyl"><span>同频<small>TOGETHER IN TUNE</small></span></div><p>下一首心动<br>就从这里开始</p></div>';
    $('#track-title').textContent=track?.title||'把喜欢的歌放在一起';$('#track-artist').textContent=track?.artist||'';$('#track-artist').hidden=!track;$('#track-album').textContent=track?`专辑 · ${track.album||'单曲'}`:'一个房间，几位朋友，一起听。';$('#track-category').innerHTML=track?badge(track.platform):'✦ &nbsp; 音乐，让彼此靠近';
    const requester=track?.requestedBy;const member=MEMBERS.find(m=>m.id===requester)||{name:requester||state.user.username};
    const requestedBy=$('#requested-by');requestedBy.hidden=!track;
    requestedBy.innerHTML=track?`${avatar(member)}<b>${esc(requester===state.user.username?'你':requester||'朋友')}</b> 点的歌`:'';
    $('#duration').textContent=formatTime(track?.duration);$('#desktop-cover-art').dataset.artworkTrack=track?.id||'';$('#desktop-cover-art').src=safeImage(track?.cover||neteaseArtworkPath(track?.id));$('#desktop-track-name').textContent=track?.title||'等待一首好歌';$('#desktop-track-artist').textContent=track?.artist||'';document.querySelectorAll('.desktop-now-playing [data-action="open-player"]').forEach(b=>b.disabled=!track);$('#source-link').hidden=!track;if(track)$('#source-link').href=track.sourceUrl;
    lastTrack=state.currentId;
  }
  const liked=state.liked.includes(state.currentId);$('#current-like').disabled=!track;$('#current-like').hidden=!track;$('#current-like').classList.toggle('liked',liked);$('#current-like').innerHTML=`${icon('heart')}<span>${liked?'已收藏':'收藏这首歌'}</span>`;$('#current-like').setAttribute('aria-label',liked?'取消收藏当前歌曲':'收藏当前歌曲');$('#current-like').setAttribute('aria-pressed',String(liked));$('#favorite-count').textContent=state.liked.length;
  $('#restart-button').disabled=!track||!state.connected||Boolean(roomPreparationLabel(state));const isMuted=state.muted||state.volume===0;$('#mute-button').innerHTML=icon(isMuted?'mute':'volume');$('#mute-button').setAttribute('aria-label',isMuted?'取消静音':'静音');$('#mute-button').setAttribute('aria-pressed',String(isMuted));
  const volume=$('#volume');
  volume.closest('.player-controls').classList.toggle('desktop-dock-gradient', state.showDockGradient);
  volume.hidden=!state.showVolumeSlider;
  volume.labels[0].hidden=volume.hidden;
  volume.value=state.muted?0:Math.round(state.volume*100);
  desktopVoteProgress.update($('#vote-button'), state);
  $('#next-button').disabled=!state.queue.length||!state.connected;
  fullscreenLike.disabled=!track||!state.connected;fullscreenLike.classList.toggle('liked',liked);fullscreenLike.setAttribute('aria-pressed',String(liked));fullscreenLike.setAttribute('aria-label',liked?'取消收藏当前歌曲':'收藏当前歌曲');
  const footerLike=$('.desktop-footer-like');footerLike.disabled=!track;footerLike.classList.toggle('liked',liked);footerLike.setAttribute('aria-pressed',String(liked));footerLike.setAttribute('aria-label',liked?'取消收藏当前歌曲':'收藏当前歌曲');
  renderNav();renderActivities(renderMembers());renderPlayback();refreshActivityTimes();refreshSourceSharing();const key=JSON.stringify([state.view,state.queue,state.queueVip,state.liked,state.history,state.currentId,track?.vip,state.connected,state.playlistOpening,state.playlistOpenFailed,state.playlists.map(p=>[p.id,p.updatedAt,p.tracks.length,p.refreshOnOpen])]);if(key!==lastListKey){renderList();lastListKey=key;}if(searchSession)renderSearchResults();
}
function openDialog(id, content, { slide = false, prepare } = {}) {
  const dialog = $(`#${id}-dialog`);
  if (id === 'search') {
    cancelSearch();
    dialog.classList.remove('song-search-dialog');
  }
  dialog.innerHTML = content;
  prepare?.(dialog);
  if (!dialog.open) {
    const direction = slide && document.body.classList.contains('compact-music-ui') ? 'bottom'
      : typeof slide === 'string' ? slide : null;
    if (direction) openSlidingDialog(dialog, direction);
    else {
      clearSlide(dialog);
      dialog.showModal();
    }
  }
  return dialog;
}
const dialogHeader=(id,title)=>`<div class="dialog-header"><h2 id="${id}-title">${title}</h2><button class="icon-button" data-action="close-dialog" aria-label="关闭">${icon('close')}</button></div>`;
function openImport(){openDialog('import',`${dialogHeader('import','把你的歌单带过来')}<form class="dialog-body" id="import-form"><p>粘贴网易云或 QQ 音乐的公开歌单链接。提交后可以关闭页面，导入结果会保存在「我的歌单」。</p><div class="import-platforms">${badge('netease')}${badge('qq')}</div><label class="form-label" for="playlist-url">歌单链接</label><input class="text-input" id="playlist-url" name="url" type="text" inputmode="url" placeholder="粘贴歌单链接或分享文字…" maxlength="3000" required/>
  <label class="playlist-import-option"><input type="checkbox" name="refreshOnOpen" aria-describedby="import-refresh-help"> <span>打开时更新</span></label>
  <p class="playlist-import-help" id="import-refresh-help">每次打开时读取原歌单。导入的歌单在同频为只读。</p>
  <p class="form-error" id="import-error" role="alert"></p><button type="submit" class="button primary wide" id="import-submit">${icon('import')}导入我的歌单</button><p class="dialog-note">QQ 音乐每单最多导入 2,000 首，网易云最多 500 首。</p></form>`, { slide: 'up' });$('#playlist-url').focus();}
function openCreatePlaylist() {
  closeDialogs();
  const dialog = openDialog('info', `${dialogHeader('info', '新建歌单')}
    <form class="dialog-body" id="create-playlist-form">
      <label class="form-label" for="new-playlist-name">歌单名称</label>
      <input class="text-input" id="new-playlist-name" name="playlistName" type="text" maxlength="80" autocomplete="off" required>
      <p class="form-error" id="create-playlist-error" role="alert"></p>
      <button type="submit" class="button primary wide">创建歌单</button>
    </form>`, { slide: 'up' });
  dialog.querySelector('#new-playlist-name').focus();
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
  $('#song-search').placeholder=global?'搜索网易云、QQ 的歌曲或歌手…':searchInPlaylist?'搜索这张歌单里的歌曲…':'搜索我的歌单、收藏和最近播放…';
  $('#song-search').setAttribute('aria-label',global?'全平台搜索歌曲':searchInPlaylist?'搜索当前歌单':'搜索我的音乐');
  $('#search-scope-description').textContent=session.addToPlaylist
    ? global ? `从网易云和 QQ 音乐搜索，加入《${session.playlistName}》。` : '从我的音乐中选择歌曲加入这张歌单。'
    : global?'搜索网易云音乐和 QQ 音乐的歌曲。':session.playlistId?`仅搜索${searchScopeName(session)}，不会查询平台曲库。`:'仅搜索已导入歌单、收藏和最近播放。';
  $('#search-panel').setAttribute('aria-labelledby',global?'search-scope-global':'search-scope-local');
}
function renderSearchResults(){
  const session=searchSession;if(!session||!activeSearch(session))return;
  if(session.scope==='bilibili'){session.bilibili?.refreshPlaylist();return;}
  let results=session.results,localTotal=0;
  if(session.scope==='local'){const words=session.query.trim().toLocaleLowerCase();const matches=localSearchTracks(session).filter(t=>`${t.title} ${t.artist} ${t.album}`.toLocaleLowerCase().includes(words));localTotal=matches.length;results=matches.slice(0,80);}
  const playlistTrackIds=session.addToPlaylist ? state.playlists.find(playlist=>playlist.id===session.playlistId)?.tracks.map(t=>t.id) : undefined;
  const alreadyAdded=new Set(playlistTrackIds);
  const signature=JSON.stringify([session.scope,session.query,session.platform,session.phase,session.error,session.platforms,results,playlistTrackIds,session.playlistFeedback,session.queueError,state.currentId,state.queue,state.connected,localTotal]);
  if(signature===session.renderKey)return;session.renderKey=signature;
  const focusId=document.activeElement?.closest('#search-results button')?.dataset.id;
  const global=session.scope==='global',loading=global&&['waiting','loading'].includes(session.phase);
  const resultList = $('#search-results');
  resultList.setAttribute('aria-busy',String(loading));
  $('#search-results-label').textContent=global?`${session.platform==='all'?'全平台':platformName(session.platform)} · ${results.length} 首结果`:`${searchScopeName(session)} · ${localTotal} 首${localTotal>80?'，显示前 80 首':''}`;
  const failures=session.platforms.filter(p=>p.state==='error');
  const feedback = session.queueError || session.playlistFeedback || session.error;
  const searchFeedback = loading ? '正在搜索歌曲…'
    : global && failures.length ? `${failures.map(p => platformName(p.platform)).join('、')}暂时无法搜索${results.length ? '，以下显示已返回的结果。' : '，请稍后重试。'}`
    : global && session.phase === 'ready' && !session.roomSheet ? `已找到 ${results.length} 首歌曲${session.addToPlaylist ? '。' : '，完整播放与音质以平台权限为准。'}` : '';
  $('#search-feedback').textContent = feedback || searchFeedback;
  let empty='';
  if(loading)empty='<div class="empty-state search-loading">正在查询平台曲库…</div>';
  else if(global&&session.error)empty='<div class="empty-state">这次搜索没有完成。<button class="button outline" data-action="search-retry">重新搜索</button></div>';
  else if(global&&session.phase==='idle')empty='<div class="empty-state">输入歌名或歌手，搜索网易云和 QQ 音乐。<br>也可以按 Enter 立即搜索。</div>';
  else if(!results.length)empty=`<div class="empty-state">${global?'没有找到匹配的歌曲，试试歌名或歌手。':session.query?'没有匹配的歌曲。':'这里还没有歌曲。'}${!global?'<button class="button outline" data-action="search-scope" data-scope="global">去全平台搜索</button>':''}</div>`;
  resultList.innerHTML=empty||results.map(t=>{
    const current=state.currentId===t.id,queued=state.queue.includes(t.id);
    const added = session.addToPlaylist ? alreadyAdded.has(t.id) : current || queued;
    const label = session.addToPlaylist ? (added ? '已加入' : '加入歌单') : current ? '当前歌曲' : queued ? '已在房间' : '点这首';
    const destination = session.addToPlaylist ? '歌单' : '房间';
    const disabled = added || state.connected === false || (session.addToPlaylist && !playlistTrackIds);
    return `<div class="search-result"><div class="queue-track"><img class="queue-cover" data-artwork-track="${esc(t.id)}" src="${safeImage(t.cover || neteaseArtworkPath(t.id))}" alt="" width="40" height="40" loading="lazy" referrerpolicy="no-referrer"/><div class="queue-track-info"><strong><span class="song-name">${esc(t.title)}</span>${badge(t.platform)}${trackVipBadge(global ? t : trackById(t.id) || t)}</strong><small>${esc(t.artist)} · ${formatTime(t.duration)}</small>${t.album?`<span class="search-result-album">${esc(t.album)}</span>`:''}</div></div><button class="button outline" data-action="${session.addToPlaylist?'playlist-add-track':'add'}" data-id="${esc(t.id)}" aria-label="将${esc(t.title)}（${platformName(t.platform)}）加入${destination}" ${disabled?'disabled':''}>${icon(added?'check':'plus')}${label}</button></div>`;
  }).join('');
  if(focusId){const replacement=[...resultList.querySelectorAll('button')].find(b=>b.dataset.id===focusId&&!b.disabled);(replacement||(session.roomSheet ? $('#search-dialog [data-action="close-dialog"]') : $('#song-search'))).focus({preventScroll:true});}
}
function queueSongSearch(immediate=false){
  const session=searchSession;if(!session||!activeSearch(session)||session.scope==='bilibili'||session.composing)return;
  const version=cancelSongSearchRequest(session);
  if (session.roomSheet) $('#search-results').scrollTop = 0;
  session.query=$('#song-search').value;session.error='';session.queueError='';session.playlistFeedback='';session.platforms=[];session.results=[];
  if(session.scope==='local'){session.phase='ready';renderSearchResults();return;}
  const query=session.query.trim();
  if(!query){session.phase='idle';renderSearchResults();return;}
  if([...query].length>80){session.phase='error';session.error='搜索内容最多 80 个字。';renderSearchResults();return;}
  session.phase='waiting';renderSearchResults();
  const run=async()=>{
    if(!activeSearch(session)||version!==session.version)return;
    session.controller=new AbortController();session.phase='loading';renderSearchResults();
    try{
      const result=await session.store.searchTracks(query,{platform:session.platform,signal:session.controller.signal});
      if(!activeSearch(session)||version!==session.version)return;
      session.results=Array.isArray(result.tracks)?result.tracks:[];session.platforms=Array.isArray(result.platforms)?result.platforms:[];session.phase='ready';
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
        </form>
        <div id="search-platforms" class="search-platforms" role="group" aria-label="音乐平台">
          <button type="button" data-action="search-platform" data-platform="all">全部</button>
          <button type="button" data-action="search-platform" data-platform="netease">网易云</button>
          <button type="button" data-action="search-platform" data-platform="qq">QQ 音乐</button>
        </div>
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
  searchSession={store,username:state.user.username,playlistId:playlist?.id||null,playlistName:playlist?.name||'',addToPlaylist,roomSheet,cleanupSheet,playlistFeedback:'',queueError:'',scope:scope==='local'?'local':'global',platform:'all',query:'',phase:scope==='local'?'ready':'idle',results:[],platforms:[],error:'',version:0,controller:null,timer:null,renderKey:null,composing:false};
  renderSearchControls();renderSearchResults();
  if (!roomSheet) $('#song-search').focus();
}
async function finishRoomSearch(session, title) {
  if (activeSearch(session)) await dismissDialog($('#search-dialog'));
  if (store === session.store) notify(`《${title}》已点给房间`);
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
  bilibiliLibrary = new BilibiliLibrary(store, { mode, track });
}
function renderLibraryDialog(playlists,key){
  const dialog=$('#search-dialog[open]');
  const list=dialog?.querySelector('.mobile-playlists');
  if(!list)return;
  const create=dialog.querySelector('[data-action="create-playlist"]');
  if(create)create.disabled=state.connected===false;
  renderPlaylistImports(dialog.querySelector('.playlist-import-status'));
  if(list.dataset.playlists===key)return;
  const focusedId=list.contains(document.activeElement)?document.activeElement.dataset.id:null;
  list.innerHTML=playlists.map(playlist=>{
    const cover=playlist.cover||playlist.tracks[0]?.cover;
    const artwork=!cover&&playlist.platform==='custom' ? `<span class="library-card-art">${icon('music')}</span>`
      : `<img src="${safeImage(cover)}" alt="" referrerpolicy="no-referrer"/>`;
    const label=playlist.platform==='custom'?'自建歌单':badge(playlist.platform);
    return `<button class="library-card" data-action="select-playlist" data-id="${esc(playlist.id)}">${artwork}<span><strong>${esc(playlist.name)}</strong><small>${label} ${playlist.tracks.length} ${playlist.platform==='bilibili'?'条':'首'}</small></span>${icon('chevron')}</button>`;
  }).join('');
  list.dataset.playlists=key;
  if(focusedId)[...list.children].find(card=>card.dataset.id===focusedId)?.focus({preventScroll:true});
}
function openLibrary(){
  openDialog('search',`${dialogHeader('search','我的歌单')}<div class="dialog-body"><div class="library-dialog-actions"><button type="button" class="button outline" data-action="create-playlist">${icon('plus')}新建歌单</button><button type="button" class="button outline" data-action="import">${icon('import')}导入歌单</button></div><div class="playlist-import-status" hidden></div><div class="mobile-playlists"></div><button class="text-button wide" style="margin-top:10px" data-action="history">查看最近听过</button></div>`);
  renderNav();
}
function openSettings() {
  openDialog('settings', `${dialogHeader('settings', '房间设置')}<form class="dialog-body" id="room-form">
    <label class="form-label" for="room-name">房间名称</label><input class="text-input" id="room-name" name="roomName" value="${esc(state.roomName)}" maxlength="24" required/>
    <p class="form-error" id="settings-error" role="alert"></p><div class="settings-actions"><button type="submit" class="button primary">保存设置 ${icon('check')}</button></div>
  </form>`, { slide: true });
}
function openInfo(){openDialog('info',`${dialogHeader('info','播放与音源说明')}<div class="dialog-body"><p>网易云和 QQ 音乐由浏览器直接播放，B 站音轨通过同频的登录会话转送。</p><div class="info-list"><div class="info-line">${icon('check')}你的歌单与收藏，按用户名保存</div><div class="info-line">${icon('check')}共享一个房间与待播列表</div><div class="info-line">${icon('check')}超过在线人数一半，即可切歌</div><div class="info-line">${icon('sparkles')}点开封面，切换沉浸歌词</div></div><p class="dialog-note">公开音源可能受平台权限、版权或地区影响。可在音乐账号中扫码连接；实际音质以平台返回为准。</p><button class="button outline wide" style="margin-top:18px" data-action="music-accounts">音乐账号</button><button class="button primary wide" style="margin-top:22px" data-action="close-dialog">回到音乐里 ${icon('arrow')}</button></div>`, { slide: true });}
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
  updateAudioQualitySelect(select, audioStatus);
  const loading = audioStatus.state === 'loading';
  const current = dialog.querySelector('#device-quality-current');
  const actual = formatAudioQuality(audioStatus) || (loading ? '正在获取音源…' : '播放后显示');
  const reason = dialog.querySelector('#device-quality-reason');
  const explanation = audioQualityExplanation(audioStatus, { includeActual: false });
  if (current.textContent !== actual) current.textContent = actual;
  if (reason.textContent !== explanation) reason.textContent = explanation;
  reason.hidden = !explanation;
}
function openThemePicker() {
  const current = document.documentElement.dataset.theme;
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
    <div class="dialog-body"><fieldset class="theme-picker">
      <legend class="sr-only">配色</legend>
      ${options}
    </fieldset></div>`, { slide: 'up' });
  const picker = dialog.querySelector('.theme-picker');
  picker.addEventListener('change', event => setTheme(event.target.value));
  picker.querySelector('input:checked')?.focus({ preventScroll: true });
}
function openFeedbackLocation() {
  if (!store) return;
  if (document.body.classList.contains('compact-music-ui')) {
    mobileShell?.selectTab('me');
    mobileShell?.root?.querySelector('[data-ms-action="bug-feedback"]')?.focus();
  } else {
    openDesktopSettings().querySelector('[data-action="bug-feedback"]').focus();
  }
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

function openDesktopSettings() {
  const { defaultVolume, showVolumeSlider, showDockGradient } = state;
  const option = (action, label, glyph) => `<button type="button" data-action="${action}" aria-haspopup="dialog">${icon(glyph)}<span>${label}</span>${icon('chevron')}</button>`;
  const dialog = openDialog('personal-settings', `${dialogHeader('personal-settings', '设置')}
    <div class="dialog-body desktop-settings">
      <section aria-labelledby="desktop-appearance-title">
        <h3 id="desktop-appearance-title">外观</h3>
        <div class="desktop-settings-options">
          ${option('theme', '主题', 'palette')}
          ${option('playback-page', '播放页', 'sparkles')}
          ${settingsSwitch('desktop-show-dock-gradient', '底栏渐变背景', showDockGradient)}
        </div>
      </section>
      <section aria-labelledby="desktop-playback-title">
        <h3 id="desktop-playback-title">播放</h3>
        <div class="desktop-settings-options">
          ${option('quality', '本机播放音质', 'music')}
          ${settingsSwitch('desktop-show-volume-slider', '显示播放器音量条', showVolumeSlider)}
          ${defaultVolumeSetting('desktop-default-volume', defaultVolume)}
          ${option('info', '播放与音源说明', 'info')}
        </div>
      </section>
      <section aria-labelledby="desktop-room-title">
        <h3 id="desktop-room-title">房间</h3>
        <div class="desktop-settings-options">
          ${option('settings', '房间设置', 'room')}
        </div>
      </section>
      <section aria-labelledby="desktop-account-title">
        <h3 id="desktop-account-title">账号</h3>
        <div class="desktop-settings-options">
          ${option('edit-avatar', '设置头像', 'user')}
          ${option('rename', '修改名字', 'edit')}
          ${option('music-accounts', '音乐账号', 'music')}
          <button type="button" data-action="bug-feedback" aria-labelledby="desktop-feedback-label" aria-describedby="desktop-feedback-hint">
            ${icon('info')}<span id="desktop-feedback-label">Bug 反馈</span><small id="desktop-feedback-hint">发送播放情况</small>
          </button>
          ${option('logout', '退出登录', 'logout')}
        </div>
        <p class="feedback-status" role="status"></p>
      </section>
      <section aria-labelledby="desktop-about-title">
        <h3 id="desktop-about-title">关于</h3>
        <div class="desktop-settings-options">
          <button type="button" data-action="open-source" aria-haspopup="dialog">
            ${icon('info')}<span>开源许可证与源码</span>${icon('chevron')}
          </button>
          <button type="button" data-action="usage" aria-haspopup="dialog">
            ${icon('info')}<span>用户协议与数据说明</span>${icon('chevron')}
          </button>
          <button type="button" class="usage-revoke-button" data-action="revoke-usage" aria-haspopup="dialog">
            ${icon('close')}<span>取消同意用户协议</span>${icon('chevron')}
          </button>
        </div>
      </section>
    </div>`, { slide: 'up' });
  bindDefaultVolumeSetting(dialog.querySelector('#desktop-default-volume'), value => store?.setDefaultVolume(value));
  dialog.querySelector('#desktop-show-volume-slider').onchange = event => store?.setVolumeSliderVisible(event.target.checked);
  dialog.querySelector('#desktop-show-dock-gradient').onchange = event => store?.setDockGradientVisible(event.target.checked);
  return dialog;
}
function openSource() {
  openDialog('info', `${dialogHeader('info', '开源许可证与源码')}<div class="dialog-body">
    <p>同频和 Folia 歌词渲染均按 GNU AGPL 3.0 发布。感谢 Folia 及其贡献者。</p>
    <p><a href="${appPath('open-source.html')}"${androidShell ? '' : ' target="_blank" rel="noopener noreferrer"'}>查看许可证与下载此版本的源码</a></p>
    <p><a href="https://github.com/OtiXYZ/ListenTogether"${androidShell ? '' : ' target="_blank" rel="noopener noreferrer"'}>同频代码仓库</a></p>
  </div>`, { slide: true });
}

function openQuality() {
  openDialog('info', `${dialogHeader('info', '本机播放音质')}
    <div class="dialog-body device-quality-body">
      <div>
        <label class="form-label" for="device-quality-select">优先播放</label>
        <select class="audio-quality-select" id="device-quality-select" aria-describedby="device-quality-note"></select>
      </div>
      <div class="device-quality-network">
        ${settingsSwitch('device-weak-network', '弱网优化', audioStatus.weakNetwork === true)}
        <p>网易云和 QQ 的自动、无损及 Hi-Res 档先播标准音质，缓冲充足时再接上 FLAC。两路下载会多用一些流量。</p>
      </div>
      <div class="device-quality-status" id="device-quality-detail" role="status" aria-atomic="true">
        <span>实际音质</span>
        <strong id="device-quality-current"></strong>
        <span id="device-quality-reason" hidden></span>
      </div>
      <p id="device-quality-note">设置仅在此设备生效。所选档位不可用时，会使用可用的完整音源。</p>
    </div>`, { slide: 'up', prepare: refreshQualityDialog });
}
async function changeAudioQuality(value){try{await audio?.setQualityPreference(value);}catch(error){report(error);}finally{refreshQualityDialog();}}
async function musicAccountChanged(platform, connected) {
  notify(`${platformName(platform)}${connected ? '已连接' : '已断开连接'}`);
  if (state?.sourceSharing) void store?.refresh();
  if (state?.current?.platform === platform) await audio?.reloadSource?.();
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
    await returnToLogin();
  }
}
function closeDialogs(){cancelSearch();document.querySelectorAll('dialog[open]').forEach(d=>d.close());}
function stopForUsageExit(){
  usageExiting = true;
  clearSessionVolume();
  desktopVoteProgress.destroy();
  cancelSearch();
  bilibiliLibrary?.destroy();
  bilibiliLibrary = null;
  unsubscribe?.();
  unsubscribe = null;
  audio?.destroy();
  audio = null;
  store?.clearPlaybackFeedback();
  connectingClient?.clearPlaybackFeedback();
  store?.disconnect();
  store = null;
  connectingClient?.disconnect();
  connectingClient = null;
  state = null;
  clearAndroidMediaState();
  clearWebMediaState();
  mobileShell?.destroy();
  mobileShell = null;
  lyricsPage.close();
  const oldPlatformAuth = platformAuth;
  platformAuth = null;
  document.body.classList.remove('session-active', 'is-playing');
  // Local teardown runs immediately. A remote QR cancellation must not delay exit.
  void oldPlatformAuth?.destroy().catch(() => {});
}

if (androidShell) {
  window.TongpinMediaCommand=async (action, positionMs)=>{
    const room=store?.getState();
    if (!androidMediaState || androidMediaCommandPending || !room?.connected || !room.current || !audio) return;
    if (action!=='next' && roomPreparationLabel(room)) return;
    androidMediaCommandPending=true;
    try {
      const canRetry=['blocked','error'].includes(audio.getStatus().state);
      if (action==='play' && (!room.playing || canRetry)) await playRoom();
      if (action==='pause' && room.playing) await store.togglePlay();
      if (action==='next' && room.queue.length && !room.votes.includes(room.user.username)) await voteRoom();
      if (action==='seek' && Number.isFinite(positionMs) && positionMs>=0) await store.seek(positionMs/1000);
    } catch (error) { report(error); }
    finally { androidMediaCommandPending=false; }
  };
  window.addEventListener('pagehide', () => { clearAndroidMediaState(); clearWebMediaState(); });
  // The topmost dialog follows its opening order, which can differ from DOM order.
  const openDialogs = new Set();
  document.addEventListener('beforetoggle', event => {
    if (!(event.target instanceof HTMLDialogElement)) return;
    openDialogs.delete(event.target);
    if (event.newState === 'open') openDialogs.add(event.target);
  }, true);
  window.addEventListener('tongpin:back', event => {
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
      else void dismissDialog(dialog);
    } else if (mobileShell?.goBack()) event.preventDefault();
  });
}

document.addEventListener('click',async event=>{
  const button=event.target.closest('button[data-action]');if(!button||button.disabled||!store)return;const{action,id,view}=button.dataset;const key=`${action}:${id||''}`;if(busy.has(key))return;
  if(action==='desktop-settings'){openDesktopSettings();return;}
  if(action==='bug-feedback'){void submitPlaybackFeedback(button);return;}
  if(action==='feedback-location'){openFeedbackLocation();return;}
  if(action==='usage'){closeDialogs();await showUsageConsent({review:true});return;}
  if(action==='open-source'){openSource();return;}
  if(action==='revoke-usage'){await revokeUsageConsent({beforeExit:stopForUsageExit});return;}
  if(action==='open-player'){openPlayer({ fromMini: Boolean(button.closest('.desktop-now-playing')) });return;}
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
  if(action==='view'){store.setView(view,{openPlaylist:true});return;}
  if(action==='bilibili-search'){openBilibiliTool('search');return;}
  if(action==='bilibili-link'){openBilibiliTool('link');return;}
  if(action==='bilibili-preview'){openBilibiliTool('preview',id);return;}
  if(action==='search-scope'){changeSearchScope(button.dataset.scope);return;}
  if(action==='search-platform'){if(searchSession&&['all','netease','qq'].includes(button.dataset.platform)&&searchSession.platform!==button.dataset.platform){searchSession.platform=button.dataset.platform;renderSearchControls();queueSongSearch(true);}return;}
  if(action==='search-retry'){queueSongSearch(true);return;}
  if(action==='theme'){openThemePicker();return;}
  if(action==='playback-page'){playbackSettingsScreen.open();return;}
  if(action==='create-playlist'){openCreatePlaylist();return;}
  if(action==='playlist-search'){
    openSearch({ scope: 'global', playlistId: currentPlaylist()?.id, addToPlaylist: true });
    return;
  }
  if(action==='close-dialog'){void dismissDialog(button.closest('dialog'));return;}
  if(action==='search'){openSearch();return;}if(action==='library'){openLibrary();return;}if(action==='import'){openImport();return;}if(action==='settings'){openSettings();return;}if(action==='music-accounts'){void openMusicAccounts();return;}if(action==='rename'){openRenameDialog();return;}if(action==='quality'){openQuality();return;}if(action==='info'){openInfo();return;}if(action==='select-playlist'){store.setView(`playlist:${id}`,{openPlaylist:true});closeDialogs();$('#queue-title').scrollIntoView({block:'start'});return;}if(action==='history'){store.setView('history');closeDialogs();$('#queue-title').scrollIntoView({block:'start'});return;}if(action==='mute'){store.toggleMute();return;}
  if(action==='manage-playlist'){const p=currentPlaylist();if(p)confirmDeletePlaylist(p.id);return;}
  if(action==='logout'){confirmLogout();return;}
  busy.add(key);button.setAttribute('aria-busy','true');
  try{
    if(action==='play')await playRoom();
    else if(action==='restart'){await store.seek(0);notify('已回到歌曲开头。');}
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
        notify(`《${title}》已点给房间`);
        if (session && activeSearch(session)) renderSearchResults();
      }
    }
    else if(action==='remove'){await store.removeTrack(id);notify('已从待播列表移除。');}
    else if(action==='playlist-add-track')await addSearchResultToPlaylist(id);
    else if(action==='playlist-remove-track')await removeTrackFromPlaylist(id,button.dataset.playlistId);
    else if(action==='playlist-refresh-option')await changePlaylistRefresh(id);
    else if(action==='delete-playlist'){await store.deletePlaylist(id);closeDialogs();store.setView('queue');notify('已从我的歌单移除。');}
    else if(action==='confirm-logout')await logoutSession(button.closest('dialog'));
  }catch(error){report(error);}finally{busy.delete(key);button.removeAttribute('aria-busy');}
});
let seekTimer;
document.addEventListener('click',event=>{const color=event.target.closest('[data-avatar-color]');if(color){color.closest('.avatar-color-list').querySelectorAll('[data-avatar-color]').forEach(item=>{item.setAttribute('aria-pressed',String(item===color));item.classList.toggle('selected',item===color);});const preview=$('#avatar-preview');if(preview){delete preview.dataset.image;preview.style.background=color.dataset.avatarColor;preview.innerHTML=esc($('#avatar-text')?.value||[...state.user.username][0]);}return;}const mode=event.target.closest('[data-avatar-mode]');if(mode){const upload=mode.dataset.avatarMode==='upload';document.querySelectorAll('[data-avatar-panel]').forEach(panel=>panel.hidden=(panel.dataset.avatarPanel==='upload')!==upload);if(!upload){const preview=$('#avatar-preview');if(preview){delete preview.dataset.image;preview.style.background=document.querySelector('[data-avatar-color][aria-pressed="true"]')?.dataset.avatarColor||'#d17952';preview.textContent=[...($('#avatar-text')?.value||'')].slice(0,2).join('')||[...state.user.username][0];}}return;}});
document.addEventListener('change',event=>{if(event.target.id!=='avatar-file')return;const file=event.target.files?.[0];if(!file)return;if(!file.type.startsWith('image/')||file.size>5*1024*1024){$('#avatar-error').textContent='请选择 5 MB 以内的图片。';event.target.value='';return;}const reader=new FileReader();reader.onerror=()=>$('#avatar-error').textContent='图片读取失败，请重试。';reader.onload=()=>{const image=new Image();image.onerror=()=>$('#avatar-error').textContent='无法识别这张图片。';image.onload=()=>{const canvas=document.createElement('canvas');const side=Math.min(image.width,image.height);const size=Math.min(128,side);canvas.width=size;canvas.height=size;canvas.getContext('2d').drawImage(image,(image.width-side)/2,(image.height-side)/2,side,side,0,0,size,size);let data=canvas.toDataURL('image/jpeg',.82);for(const quality of [.7,.58,.46]){if(data.length<18_000)break;data=canvas.toDataURL('image/jpeg',quality);}if(data.length>=18_000){$('#avatar-error').textContent='这张图片无法压缩到上传限制内，请换一张简单些的图片。';return;}const preview=$('#avatar-preview');preview.innerHTML=`<img src="${data}" alt="头像预览">`;preview.style.background='transparent';preview.dataset.image=data;$('#avatar-error').textContent='';};image.src=reader.result;};reader.readAsDataURL(file);});
document.addEventListener('input',event=>{if(event.target.id==='avatar-text'){const preview=$('#avatar-preview');if(preview){delete preview.dataset.image;preview.style.background=document.querySelector('[data-avatar-color][aria-pressed="true"]')?.dataset.avatarColor||'#d17952';preview.textContent=[...event.target.value].slice(0,2).join('');}}if(event.target.id==='volume'&&store)store.setVolume(Number(event.target.value)/100);if(event.target.id==='song-search'&&!event.isComposing)queueSongSearch();if(event.target.id==='room-name')event.target.setCustomValidity('');if(event.target.id==='progress'){clearTimeout(seekTimer);$('#elapsed').textContent=formatTime(event.target.value);}});
document.addEventListener('compositionstart',event=>{if(event.target.id==='song-search'&&searchSession){searchSession.composing=true;cancelSongSearchRequest(searchSession);}});
document.addEventListener('compositionend',event=>{if(event.target.id==='song-search'&&searchSession){searchSession.composing=false;queueSongSearch();}});
document.addEventListener('change',event=>{if(event.target.id==='device-quality-select')changeAudioQuality(event.target.value);if(event.target.id==='device-weak-network')audio?.setWeakNetwork(event.target.checked);if(event.target.id==='progress'&&store){const position=Number(event.target.value);clearTimeout(seekTimer);seekTimer=setTimeout(()=>store?.seek(position).catch(report),100);}});
document.addEventListener('submit',async event=>{
  if(event.target.id==='song-search-form'){
    event.preventDefault();
    if (searchSession?.composing) return;
    if (searchSession?.roomSheet) $('#song-search').blur();
    queueSongSearch(true);
    return;
  }
  if(event.target.matches('#login-form[data-room-access]')){event.preventDefault();await submitRoomAccess(event.target);return;}
  const form=event.target;if(!['login-form','register-form','rename-form','import-form','create-playlist-form','room-form'].includes(form.id))return;event.preventDefault();const button=form.querySelector('[type="submit"]');if(button.disabled)return;button.disabled=true;const original=button.innerHTML;
  try{
    if(form.id==='login-form'){
      $('#login-error').textContent='';
      button.textContent='正在进入…';
      await startupRequest('/api/login', { method: 'POST', body: { username: $('#username').value.trim() } }, 10000);
      clearSessionVolume();
      if (androidShell) await openAndroidRoom(); else await openBrowserRoom();
    }
    else if(form.id==='register-form'){
      $('#register-error').textContent='';
      const name=$('#register-name').value.trim();
      button.textContent='正在注册…';
      await startupRequest('/api/register', { method: 'POST', body: { username: name } }, 10000);
      $('#username').value=name;
      $('#register-name').value='';
      $('#register-note').textContent='注册好了，点上面的「进入房间」就能进去。';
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
        form.dataset.requestId=Array.from(crypto.getRandomValues(new Uint8Array(16)), value=>value.toString(16).padStart(2,'0')).join('');
      }
      button.textContent='正在创建…';
      const playlist=await client.createPlaylist(name,form.dataset.requestId);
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
      await store.setRoomName(name);
      if (form.isConnected) await dismissDialog(form.closest('dialog'));
      notify('房间名称已更新。');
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
$('#search-dialog')?.addEventListener('close',()=>{if(!$('#search-dialog').open)cancelSearch();});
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
document.addEventListener('error', event => {
  const image = event.target;
  if (!(image instanceof HTMLImageElement) || image.matches('.lp-art') || image.closest('.platform-auth-dialog') || image.src === appURL('assets/favicon.svg')) return;
  if (image.parentElement?.classList.contains('ms-bilibili-art')) {
    image.hidden = true;
    return;
  }
  const fallback = neteaseArtworkPath(image.dataset.artworkTrack);
  image.src = fallback && image.src !== appURL(fallback) ? fallback : appPath('assets/favicon.svg');
}, true);
document.addEventListener('keydown',event=>{if(event.code==='Space'&&!event.repeat&&store&&!document.querySelector('dialog[open]')&&!event.target.closest('input,textarea,button,a,[contenteditable]')){event.preventDefault();$('#play-toggle').click();}});
setInterval(()=>store?.tick(),500);
window.addEventListener('tongpin:session-expired', () => { if (store) void returnToLogin(); });
watchUsageConsent({beforeExit:stopForUsageExit});
// Existing APK readiness scripts recognize this local screen before consent is resolved.
if (androidShell) renderAndroidConnection();
if (await ensureUsageConsent({beforeExit:stopForUsageExit})) {
  if (androidShell) await openAndroidRoom();
  else await openBrowserRoom();
}
