import { canBrowseCatalog } from './music-detail.js';
import { motionEasing, nextMotionFrame } from './animation-performance.js';
import { appPath, appURL } from './app-path.js';
import { extractArtworkPalette, NEUTRAL_ARTWORK_COLORS } from './artwork-palette.js';
import { FoliaLyrics } from './folia-lyrics.js';
import { KineticLyrics } from './kinetic-lyrics.js';
import { readKugouLyricFiles } from './kugou-lrc.js';
import { LyricBeat } from './lyric-beat.js';
import { desktopEffectsMedia, readPlaybackEffects, watchPlaybackEffects } from './playback-effects.js';
import { guardTransportPress, hasPlaybackFailure, playbackControl, playbackNotice } from './playback-actions.js';
import { LyricOffset, lyricSeconds, lyricSeekSeconds } from './lyric-offset.js';
import { dismissDialog, openSlidingDialog } from './dialog-slide.js';

const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const glyphs = {
  back: '<path d="m14 6-6 6 6 6"/>',
  play: '<path d="m9 5 11 7-11 7z" fill="currentColor" stroke="none"/>',
  pause: '<path d="M7 5h4v14H7zM15 5h4v14h-4z" fill="currentColor" stroke="none"/>',
  next: '<path d="M19 5v14M5 5l11 7L5 19z" fill="currentColor"/>',
  previous: '<path d="M5 5v14m14-14-11 7 11 7z" fill="currentColor"/>',
  timer: '<circle cx="12" cy="13" r="8"/><path d="M10 2h4m-2 7v4l3 2"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h9M3 6h.01M3 12h.01M3 18h.01"/>',
  more: '<circle cx="5" cy="12" r="1" fill="currentColor"/><circle cx="12" cy="12" r="1" fill="currentColor"/><circle cx="19" cy="12" r="1" fill="currentColor"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  source: '<path d="M4 8h16m-4-4 4 4-4 4M20 16H4m4-4-4 4 4 4"/>',
  quality: '<path d="M4 10v4M8 6v12M12 3v18M16 6v12M20 10v4"/>',
  feedback: '<path d="M20 15a2 2 0 0 1-2 2H9l-5 4V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2zM12 8v3m0 2.5v.01"/>',
  volume: '<path d="m11 5-5 4H3v6h3l5 4zM15 8a6 6 0 0 1 0 8M18 5a10 10 0 0 1 0 14"/>',
  lyrics: '<path d="M5 5h14M5 10h10M5 15h14M5 20h10"/>',
  cover: '<rect x="4" y="4" width="16" height="16" rx="3"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r="1"/>',
  wave: '<path d="M5 9v6M10 5v14M15 7v10M20 10v4"/>',
};
const icon = name => `<svg viewBox="0 0 24 24" aria-hidden="true">${glyphs[name]}</svg>`;
const formatTime = value => `${Math.floor(Math.max(0, Number(value) || 0) / 60)}:${String(Math.floor(Math.max(0, Number(value) || 0) % 60)).padStart(2, '0')}`;
const cappellaThemeAvatars = {
  resonance: { icon: 'disc', label: '星律唱片', color: '#121118', ink: '#F3F1F6' },
  green: { icon: 'headphones', label: '薄荷绿耳机', color: '#cbded0', ink: '#31553c' },
  blue: { icon: 'disc', label: '雾蓝唱片', color: '#cbdced', ink: '#2e4f73' },
  pink: { icon: 'music', label: '浅粉音符', color: '#edcdd8', ink: '#733f56' },
  yellow: { icon: 'radio', label: '奶油黄收音机', color: '#f0e1b0', ink: '#634b20' },
  night: { icon: 'mic', label: '夜间麦克风', color: '#43454e', ink: '#f1f1f3' },
};

export function parseLrc(input = '') {
  const source = String(input).slice(0, 200000);
  const offset = Number(source.match(/\[offset:\s*(-?\d+)\]/i)?.[1] || 0) / 1000;
  const result = [];
  for (const row of source.split(/\r?\n/)) {
    const stamps = [...row.matchAll(/\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g)];
    const text = row.replace(/\[[^\]]*\]/g, '').trim();
    if (!text) continue;
    for (const stamp of stamps) {
      if (Number(stamp[2]) >= 60) continue;
      result.push({ time: Math.max(0, Number(stamp[1]) * 60 + Number(stamp[2]) + Number(`0.${stamp[3] || 0}`) + offset), text });
    }
  }
  if (!result.length) return source.split(/\r?\n/).map(row => row.replace(/\[[^\]]*\]/g, '').trim()).filter(Boolean).map(text => ({ time: null, text }));
  return result.sort((a, b) => a.time - b.time).filter((row, index, rows) => !index || row.time !== rows[index - 1].time || row.text !== rows[index - 1].text);
}

export function currentLyricIndex(lines, time) {
  let low = 0, high = lines.length - 1, answer = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (lines[middle].time === null) return -1;
    if (lines[middle].time <= time) { answer = middle; low = middle + 1; }
    else high = middle - 1;
  }
  return answer;
}

export const previewTrack = {
  id: 'lyrics-design-preview', title: '把此刻留给音乐', artist: '同频 · 原创界面示例', album: 'TOGETHER IN TUNE',
  cover: appPath('assets/orange-sea.svg'), duration: 188,
};
const previewLyrics = `[00:00.00]把窗外的风声调小
[00:10.00]把今天的心事放掉
[00:20.00]我们隔着不同的街道
[00:32.00]听见同一秒的心跳
[00:46.00]就让此刻慢一点
[01:00.00]让这首歌再近一点
[01:14.00]世界很远 你在耳边
[01:28.00]旋律替我们说想念
[01:42.00]晚风经过你的窗前
[01:56.00]也轻轻落在我身边
[02:10.00]不用说话 也能听见
[02:24.00]我们在同一个和弦
[02:40.00]就让此刻慢一点
[02:54.00]让音乐陪你久一点`;

/** A view of the existing player. Opening or switching panes never creates audio. */
export class LyricsPage {
  constructor({ onPlay, onSeek, onVolume, onNext, onPrevious, onQueue, onABLoop, onDesktopLyrics, onSleepTimer, onVersions, onDetails, onQuality, onUnlock, onAccounts, onFeedback, onLocalRoomPause, onMusicPage, onLocalAction, fetchLyrics, getAudio, playbackPath = path => path } = {}) {
    this.callbacks = { onPlay, onSeek, onVolume, onNext, onPrevious, onQueue, onABLoop, onDesktopLyrics, onSleepTimer, onVersions, onDetails, onQuality, onUnlock, onAccounts, onFeedback, onLocalRoomPause, onMusicPage, onLocalAction };
    this.getAudio = getAudio;
    this.playbackPath = playbackPath;
    this.fetchLyrics = fetchLyrics || (async (id, signal) => {
      const response = await fetch(appPath(playbackPath(`/api/lyrics?trackId=${encodeURIComponent(id)}`)), { signal });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error?.message || '歌词暂时没有加载成功');
      return data;
    });
    this.state = {};
    this.lines = [];
    this.active = -1;
    this.followingLyrics = false;
    this.progressTrackId = null;
    this.displayedElapsed = 0;
    this.hasObservedProgress = false;
    this.pendingLyric = null;
    this.mode = 'cover';
    this.centeredDesktop = document.documentElement.hasAttribute('data-tongpin-lyrics-layout');
    this.theme = document.documentElement.dataset.theme;
    this.viewAnimations = [];
    this.cache = new Map();
    this.dialog = document.createElement('dialog');
    this.dialog.className = 'lyrics-page';
    this.dialog.setAttribute('aria-label', '沉浸歌词播放器');
    const android = document.documentElement.hasAttribute('data-tongpin-android');
    const artHaze = android ? '' : '<img class="lp-art-haze" alt="" decoding="async">';
    this.dialog.innerHTML = `
      <div class="lp-backdrop" aria-hidden="true">${artHaze}<div class="lp-color-cloud"></div><div class="lp-cover-scene"><span></span></div><div class="lp-motion-decor"></div><div class="lp-folia-backdrop"></div><div class="lp-shade"></div></div>
      <header class="lp-header"><button class="lp-back" data-lp="close" aria-label="返回房间" autofocus>${icon('back')}</button><span class="lp-context"></span></header>
      <div class="lp-body"><div class="lp-controls-backdrop" aria-hidden="true"></div><section class="lp-left" aria-label="专辑与播放控件">
        <div class="lp-art-wrap"><div class="lp-art-frame"><img class="lp-art" alt="" width="600" height="600" decoding="async"><span class="lp-art-pending" aria-hidden="true">${icon('wave')}</span></div><span class="lp-art-caption">A LITTLE MUSIC, A LITTLE CLOSER.</span></div>
        <div class="lp-details">
          <div class="lp-track"><span class="lp-kicker">NOW PLAYING</span><h1 class="lp-title"></h1><div class="lp-track-meta"><p class="lp-artist"></p></div>
            <button class="lp-switch" type="button" data-lp="switch-view" aria-label="切换到歌词">
              <span class="lp-switch-to-lyrics" aria-hidden="true">${icon('lyrics')}</span>
              <span class="lp-switch-to-cover" aria-hidden="true">${icon('cover')}</span>
            </button>
          </div>
          <div class="lp-controls"><label class="lp-sr" for="lp-progress">播放进度</label><input id="lp-progress" class="lp-range lp-progress" type="range" min="0" max="1" value="0" step="0.1"><div class="lp-times"><span class="lp-elapsed">0:00</span><span class="lp-duration">0:00</span></div>
            <div class="lp-transport">
              <button class="lp-icon" type="button" data-lp="queue" aria-label="播放列表" title="播放列表" aria-haspopup="dialog"${onQueue ? '' : ' hidden'}>${icon('list')}</button>
              <button class="lp-icon" type="button" data-lp="previous" aria-label="上一首" title="上一首" hidden>${icon('previous')}</button>
              <button class="lp-play" data-lp="play" aria-label="播放">${icon('play')}</button>
              <button class="lp-icon" data-lp="next" aria-label="投票切换下一首" title="投票切歌">${icon('next')}</button>
              <button type="button" class="lp-icon lp-more-toggle" data-lp="more" aria-label="更多" title="更多" aria-haspopup="dialog" aria-controls="lp-more-dialog" aria-expanded="false">${icon('more')}</button>
            </div>
            <div class="lp-extras">
              <div class="lp-volume">${icon('volume')}<label class="lp-sr" for="lp-volume">本机音量</label><input id="lp-volume" class="lp-range" type="range" min="0" max="100" value="65"></div>
              <div class="lp-tools"><p class="lp-audio-note" role="status"></p></div>
            </div>
          </div>
        </div>
      </section>
        <section class="lp-lyric-pane" aria-label="歌词" tabindex="-1">
          <div class="lp-motion-stage" aria-hidden="true"><div class="lp-motion-words"></div></div>
          <div class="lp-folia-stage" aria-hidden="true"></div>
          <p class="lp-folia-loading" role="status"><span class="playlist-spinner" aria-hidden="true"></span>正在加载歌词动效…</p>
          <p class="lp-folia-status" role="status" hidden>Folia 样式暂时无法显示，已切换到立体运镜。</p>
          <p class="lp-sr lp-motion-caption" aria-live="polite" hidden></p>
          <div class="lp-scroll" tabindex="0" aria-label="滚动浏览歌词" hidden><div class="lp-lines"></div></div>
          <div class="lp-lyric-message lp-empty" hidden></div>
          <button class="lp-follow" data-lp="follow" hidden>回到当前歌词 ↓</button>
        </section>
      </div>`;
    document.body.append(this.dialog);
    this.$ = selector => this.dialog.querySelector(selector);
    this.moreDialog = document.createElement('dialog');
    this.moreDialog.id = 'lp-more-dialog';
    this.moreDialog.className = 'lp-more-dialog';
    this.moreDialog.setAttribute('aria-labelledby', 'lp-more-title');
    this.moreDialog.innerHTML = `
      <header><h2 id="lp-more-title">更多</h2><button type="button" data-lp-more="close" aria-label="关闭更多">${icon('close')}</button></header>
      <div class="lp-more-actions">
        <button type="button" data-lp-more="artist" hidden>查看歌手</button>
        <button type="button" data-lp-more="album" hidden>查看专辑</button>
        <button type="button" data-lp-more="radio" hidden>单曲电台</button>
        <button type="button" data-lp-more="local-room-pause" hidden>仅暂停本机</button>
        <button type="button" data-lp-more="desktop" hidden>${icon('lyrics')}<span>桌面歌词</span></button>
        <button type="button" data-lp-more="ab-loop" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10V8a3 3 0 0 1 3-3h13m-4-4 4 4-4 4M20 14v2a3 3 0 0 1-3 3H4m4 4-4-4 4-4"/></svg><span>A-B 循环<small class="lp-ab-state"></small></span></button>
        <button type="button" data-lp-more="sleep" hidden>${icon('timer')}<span>睡眠定时<small class="lp-timer-state">未开启</small></span></button>
        <button type="button" data-lp-more="versions" hidden>${icon('source')}<span>切换音源</span></button>
        <button type="button" data-lp-more="details" hidden aria-haspopup="dialog"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7v.5"/></svg><span>播放详情</span></button>
        <button type="button" data-lp-more="quality" hidden>${icon('quality')}<span>本机播放音质</span></button>
        <button type="button" data-lp-more="offset" aria-haspopup="dialog" disabled>${icon('lyrics')}<span>歌词时间校准<small class="lp-timer-state"></small></span></button>
        <button type="button" data-lp-more="find-lrc" hidden>${icon('lyrics')}<span>自动查找 LRC</span></button>
        <button type="button" data-lp-more="edit" hidden>${icon('list')}<span>编辑歌曲信息</span></button>
        <button type="button" data-lp-more="save" hidden>${icon('source')}<span>存到歌单</span></button>
        <button type="button" data-lp-more="local-lrc" aria-describedby="lp-lrc-note" hidden>${icon('lyrics')}<span>载入本机歌词</span></button>
        <small id="lp-lrc-note" class="lp-timer-state" role="status" hidden></small>
        <button type="button" data-lp-more="reset-lrc" hidden>${icon('source')}<span>恢复酷狗歌词</span></button>
        <button type="button" data-lp-more="accounts" hidden>${icon('source')}<span>音乐账号</span></button>
        <button type="button" data-lp-more="feedback" hidden>${icon('feedback')}<span>Bug 反馈</span></button>
      </div>`;
    document.body.append(this.moreDialog);
    this.offset = new LyricOffset(this.moreDialog, () => this.playbackPresentation(), () => {
      this.clearLyricSelection();
      this.lyricSeekAvailable = undefined;
      if (this.dialog.open) this.renderProgress();
    });
    this.moreDialog.addEventListener('click', event => { void this.handleMoreClick(event); });
    this.moreDialog.addEventListener('close', () => this.$('[data-lp="more"]').setAttribute('aria-expanded', 'false'));
    this.dialog.dataset.mode = this.mode;
    this.kinetic = new KineticLyrics(this.$('.lp-motion-decor'), this.$('.lp-motion-words'));
    this.foliaBackdrop = new FoliaLyrics(this.$('.lp-folia-backdrop'), state => {
      this.dialog.dataset.foliaBackdrop = state;
    });
    this.folia = new FoliaLyrics(this.$('.lp-folia-stage'), state => {
      this.dialog.dataset.folia = state;
      this.$('.lp-folia-status').hidden = state !== 'failed';
      this.refreshEffects(this.playbackPresentation());
    });
    this.beat = new LyricBeat();
    this.backdropStyle = this.$('.lp-backdrop').style;
    this.hazeSource = this.$('.lp-art-haze');
    if (this.hazeSource) {
      this.hazeCanvas = document.createElement('canvas');
      this.hazeCanvas.className = 'lp-art-haze';
      this.hazeCanvas.hidden = true;
      this.hazeSource.after(this.hazeCanvas);
    }
    this.motionCaption = this.$('.lp-motion-caption');
    this.reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
    this.narrow = matchMedia('(max-width: 760px)');
    this.portrait = matchMedia('(orientation: portrait)');
    this.wideWeb = android ? null : desktopEffectsMedia();
    // A landscape tablet can fit both panes even without a mouse or hover.
    this.tabletLandscape = matchMedia('(min-width: 761px) and (min-height: 501px) and (orientation: landscape)');
    this.applyEffects(readPlaybackEffects());
    watchPlaybackEffects(effects => this.applyEffects(effects));
    const updateMotion = () => {
      if (this.reducedMotion.matches) this.cancelFollowMotion();
      if (this.reducedMotion.matches || document.hidden) this.stopViewAnimations();
      if (this.dialog.open) this.refreshEffects(this.playbackPresentation());
    };
    const updateLayout = () => {
      this.stopViewAnimations();
      this.syncPanes();
      updateMotion();
    };
    document.addEventListener('tongpin:appearance-change', () => {
      const centered = document.documentElement.hasAttribute('data-tongpin-lyrics-layout');
      const theme = document.documentElement.dataset.theme;
      if (centered === this.centeredDesktop && theme === this.theme) return;
      this.centeredDesktop = centered;
      this.theme = theme;
      this.stopViewAnimations();
      this.syncPanes();
      if (!this.dialog.open) return;
      if (this.hazeCanvas && !this.hazeCanvas.hidden) this.paintHaze();
      if (this.moreDialog.open) this.positionMore();
      this.refreshEffects(this.playbackPresentation());
    });
    this.reducedMotion.addEventListener('change', updateMotion);
    this.narrow.addEventListener('change', updateLayout);
    this.portrait.addEventListener('change', updateLayout);
    this.wideWeb?.addEventListener('change', updateLayout);
    this.tabletLandscape.addEventListener('change', updateLayout);
    document.addEventListener('visibilitychange', updateMotion);
    guardTransportPress(this.dialog, () => this.state);
    this.dialog.addEventListener('click', event => {
      this.beat.resume();
      this.handleClick(event);
    });
    const finishEntrance = event => {
      if (this.dialog.open && event.target === this.dialog && event.animationName === 'lp-page-enter') document.documentElement.classList.remove('lyrics-entering');
    };
    this.dialog.addEventListener('animationend', finishEntrance);
    this.dialog.addEventListener('animationcancel', finishEntrance);
    this.dialog.addEventListener('cancel', event => {
      event.preventDefault();
      this.dismiss();
    });
    this.dialog.addEventListener('close', () => {
      if (this.dialog.open) return;
      this.offset.reset();
      this.moreDialog.close();
      this.clearLyricSelection();
      document.documentElement.classList.remove('lyrics-open', 'lyrics-entering');
      this.resetExit();
      this.stopViewAnimations();
      this.cancelFollowMotion();
      this.hideFolia();
      this.stopEffects();
      this.abort?.abort();
      this.paletteAbort?.abort();
      clearInterval(this.demoTimer);
      clearTimeout(this.followTimer);
      this.seeking = false;
      this.adjustingControls = false;
      this.coverMotionTime = undefined;
      this.coverPose = undefined;
      this.preview = false;
      if (this.liveState) { this.state = this.liveState; this.liveState = null; }
      this.opener?.focus({ preventScroll: true });
    });
    for (const image of [this.$('.lp-art'), this.$('.lp-art-haze')]) {
      image?.addEventListener('load', event => this.showLoadedArtwork(event.currentTarget));
      image?.addEventListener('error', event => this.recoverArtwork(event.currentTarget));
    }
    this.$('.lp-progress').addEventListener('input', event => {
      this.seeking = true;
      event.target.style.setProperty('--fill', `${Number(event.target.value) / Number(event.target.max) * 100}%`);
      this.$('.lp-elapsed').textContent = formatTime(event.target.value);
    });
    this.$('.lp-progress').addEventListener('change', event => {
      this.seeking = false;
      this.seek(Number(event.target.value));
    });
    this.$('.lp-progress').addEventListener('pointercancel', () => { this.seeking = false; this.renderProgress(); });
    this.$('.lp-controls').addEventListener('pointerdown', event => {
      const control = event.target.closest('input, button');
      if (control?.disabled !== false || !event.isPrimary || event.button !== 0) return;
      this.adjustingControls = true;
      if (control.tagName === 'BUTTON' && this.mode === 'cover' && this.effects.style === 'kinetic' && this.effects.floatCover) {
        control.setPointerCapture?.(event.pointerId);
      }
    });
    // Keep the projected hit targets steady through a tap or slider drag.
    const releaseControls = event => {
      if (event.type === 'blur') this.adjustingControls = false;
      else if (event.isPrimary) requestAnimationFrame(() => { this.adjustingControls = false; });
    };
    for (const event of ['pointerup', 'pointercancel', 'blur']) window.addEventListener(event, releaseControls);
    this.$('#lp-volume').addEventListener('input', event => {
      const volume = Number(event.target.value) / 100;
      if (this.preview) this.state.volume = volume;
      else this.callbacks.onVolume?.(volume);
      event.target.style.setProperty('--fill', `${volume * 100}%`);
    });
    const pauseFollow = () => this.browseLyrics();
    this.$('.lp-scroll').addEventListener('wheel', pauseFollow, { passive: true });
    this.$('.lp-scroll').addEventListener('touchstart', pauseFollow, { passive: true });
    this.$('.lp-scroll').addEventListener('pointerdown', pauseFollow);
    this.$('.lp-scroll').addEventListener('keydown', event => { if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) pauseFollow(); });
    this.resize = new ResizeObserver(() => { if (this.dialog.open && !this.browsing && this.playbackPresentation().following) this.scrollCurrent(false); });
    this.resize.observe(this.$('.lp-scroll'));
    this.pendoloResize = new ResizeObserver(() => {
      if (this.dialog.open && this.hazeCanvas && !this.hazeCanvas.hidden) this.paintHaze();
      if (this.moreDialog.open) this.positionMore();
      if (!this.dialog.open || this.foliaBackdrop.track?.mode !== 'pendolo') return;
      this.foliaBackdrop.setWheelCenterY(this.pendoloWheelCenterY());
    });
    this.pendoloResize.observe(this.dialog);
    this.pendoloResize.observe(this.$('.lp-lyric-pane'));
    new MutationObserver(() => {
      if (this.dialog.open && this.folia.track?.mode === 'cappella') this.syncFolia();
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  }

  open({ preview = false, fromMini = false } = {}) {
    if (this.dialog.open) return;
    this.resetExit();
    this.clearLyricSelection();
    this.opener = document.activeElement;
    this.preview = preview || !this.state.track;
    if (this.preview) {
      this.liveState = this.state;
      this.state = { track: previewTrack, elapsed: 48, playing: false, volume: .65, connected: true, members: 0 };
    }
    this.loadedId = null;
    this.browsing = false;
    this.syncPanes();
    if (this.hazeCanvas && !this.hazeCanvas.hidden) this.paintHaze();
    const root = document.documentElement;
    root.classList.toggle('lyrics-entering', (fromMini || !preview) && matchMedia('(prefers-reduced-motion: no-preference)').matches);
    this.dialog.showModal();
    root.classList.add('lyrics-open');
    this.render();
  }

  dismiss() {
    if (!this.dialog.open || this.exitAnimation) return;
    if (!matchMedia('(prefers-reduced-motion: no-preference)').matches) { this.close(); return; }
    const { top, height } = this.dialog.getBoundingClientRect();
    if (top >= height) { this.close(); return; }

    const root = document.documentElement;
    root.classList.remove('lyrics-entering');
    root.classList.add('lyrics-leaving');
    const duration = Math.max(100, 270 * (1 - top / height));
    const animation = this.dialog.animate([
      { transform: `translateY(${top}px)` },
      { transform: 'translateY(100%)' },
    ], { duration, easing: motionEasing(duration, 'cubic-bezier(.42,0,.72,.78)'), fill: 'forwards' });
    this.exitAnimation = animation;
    const finish = () => { if (this.exitAnimation === animation) this.close(); };
    animation.finished.then(finish, finish);
  }

  resetExit() {
    const animation = this.exitAnimation;
    this.exitAnimation = null;
    animation?.cancel();
    document.documentElement.classList.remove('lyrics-leaving');
  }

  close() {
    this.clearLyricSelection();
    this.dialog.close();
  }

  syncPanes() {
    const kinetic = this.effects.style !== 'classic';
    const desktopKinetic = kinetic && this.wideWeb?.matches === true;
    const tabletKinetic = kinetic && !desktopKinetic && this.tabletLandscape?.matches === true;
    const splitKinetic = desktopKinetic || tabletKinetic;
    const singlePane = this.narrow.matches || (kinetic && !splitKinetic);
    this.dialog.toggleAttribute('data-single-pane', singlePane);
    this.dialog.toggleAttribute('data-desktop-kinetic', splitKinetic);
    this.dialog.toggleAttribute('data-tablet-kinetic', tabletKinetic);
    this.dialog.toggleAttribute('data-blur-controls', desktopKinetic && this.effects.blurControls === true);
    this.$('.lp-art-wrap').inert = singlePane && this.mode === 'lyrics';
    this.$('.lp-lyric-pane').inert = (singlePane || splitKinetic) && this.mode === 'cover';
    this.dialog.dataset.classicBeat = String(this.effects.style === 'classic' && this.effects.classicBeat);
    const square = this.effects.portraitLayout === 'square' && this.theme === 'resonance'
      && !kinetic && this.narrow.matches && this.portrait.matches;
    if (square !== this.dialog.hasAttribute('data-square-cover')) this.placeCoverControls(square);
  }

  // Move the existing buttons so only one set can receive input, in visual tab order.
  placeCoverControls(square) {
    const transport = this.$('.lp-transport');
    const toggle = this.$('.lp-switch');
    const queue = this.$('[data-lp="queue"]');
    const more = this.$('[data-lp="more"]');
    const focused = this.dialog.ownerDocument.activeElement;
    this.dialog.toggleAttribute('data-square-cover', square);
    if (square) {
      transport.prepend(toggle);
      transport.append(queue);
      this.$('.lp-tools').append(more);
    } else {
      this.$('.lp-track').append(toggle);
      transport.prepend(queue);
      transport.append(more);
    }
    if (focused === toggle || focused === queue || focused === more) focused.focus({ preventScroll: true });
    if (this.moreDialog.open) this.positionMore();
  }

  stopViewAnimations() {
    for (const animation of this.viewAnimations) animation.cancel();
    this.viewAnimations.length = 0;
  }

  switchView(button) {
    const mode = this.mode === 'cover' ? 'lyrics' : 'cover';
    const animateLayout = !this.reducedMotion.matches
      && this.dialog.hasAttribute('data-desktop-kinetic')
      && this.centeredDesktop;
    const artwork = this.$('.lp-art-frame');
    const details = this.$('.lp-details');
    const positions = animateLayout
      ? [artwork, details].map(element => ({ element, from: element.getBoundingClientRect() }))
      : [];
    this.stopViewAnimations();
    this.mode = mode;
    this.dialog.dataset.mode = mode;
    this.syncPanes();
    if (positions.length) {
      const style = getComputedStyle(this.dialog);
      const duration = parseFloat(style.getPropertyValue('--lp-view-duration'));
      const easing = style.getPropertyValue('--lp-view-easing').trim();
      for (const { element, from } of positions) {
        const to = element.getBoundingClientRect();
        if (!from.width || !to.width) continue;
        const scale = element === artwork ? from.width / to.width : 1;
        const x = from.left - to.left + (from.width - to.width * scale) / 2;
        const y = from.top - to.top;
        this.viewAnimations.push(element.animate([
          { transform: `translate(${x}px, ${y}px) scale(${scale})`, transformOrigin: 'top left' },
          { transform: 'none', transformOrigin: 'top left' },
        ], { duration, easing }));
      }
    }
    this.syncFolia();
    button.setAttribute('aria-label', mode === 'lyrics' ? '切换到封面' : '切换到歌词');
    requestAnimationFrame(() => {
      if (!this.dialog.open || this.mode !== mode) return;
      this.refreshEffects(this.playbackPresentation());
      if (mode === 'lyrics') this.scrollCurrent(false);
    });
  }

  applyEffects(effects) {
    const changedStyle = effects.style !== this.effects?.style
      || (effects.style === 'folia' && effects.foliaMode !== this.effects?.foliaMode);
    const changedTranslation = effects.showTranslation !== this.effects?.showTranslation;
    const changedPendolo = effects.style === 'folia' && effects.foliaMode === 'pendolo'
      && (effects.pendoloSmooth !== this.effects?.pendoloSmooth || effects.pendoloDensity !== this.effects?.pendoloDensity);
    const changedCappella = effects.style === 'folia' && effects.foliaMode === 'cappella'
      && effects.cappellaStickers !== this.effects?.cappellaStickers;
    this.effects = effects;
    this.dialog.dataset.effects = effects.style;
    this.dialog.dataset.foliaMode = effects.foliaMode;
    this.dialog.dataset.coverFloat = String(effects.style === 'kinetic' && effects.floatCover);
    this.syncPanes();
    if (!this.dialog.open) return;
    if ((changedStyle || changedTranslation) && this.lines.length) this.renderLyrics();
    else {
      if (changedStyle || changedPendolo || changedCappella) this.syncFolia();
      this.renderProgress();
    }
  }

  stopEffects() {
    if (this.effectsFrame) cancelAnimationFrame(this.effectsFrame);
    this.effectsFrame = 0;
    this.scheduleEffects = null;
    this.beat.stop();
  }

  syncFolia() {
    const { track } = this.state;
    if (this.effects.style !== 'folia' || !track || this.lyricsLoading) {
      if (this.foliaScene) this.hideFolia();
      return;
    }
    const mode = this.effects.foliaMode;
    const timed = Number.isFinite(this.lines[0]?.time);
    if (this.foliaScene?.mode !== mode || this.foliaScene?.track.id !== track.id || this.foliaSceneLines !== this.lines) {
      this.hideFolia();
      this.foliaSceneLines = this.lines;
      this.foliaScene = {
        mode,
        track: { id: track.id, title: track.title, artist: track.artist, album: track.album,
          coverUrl: this.$('.lp-art').src, duration: track.duration },
        lines: timed ? this.lines : [],
        wordLyrics: timed ? this.wordLyrics : undefined,
      };
      this.foliaBackdrop.show({
        ...this.foliaScene, colors: this.foliaColors(), layer: 'background', showTranslation: false,
        wheelCenterY: mode === 'pendolo' ? this.pendoloWheelCenterY() : undefined,
      });
    }
    const showTranslation = this.effects.showTranslation === true;
    const pendoloOptions = mode === 'pendolo' ? {
      smoothPendolo: this.effects.pendoloSmooth,
      pendoloDensity: this.effects.pendoloDensity / 100,
      avoidPendoloOverlap: true,
    } : undefined;
    const cappellaOptions = mode === 'cappella' ? this.cappellaOptions() : undefined;
    if (timed && this.mode === 'lyrics' && !this.folia.failed
      && (!this.folia.frame || this.folia.track?.showTranslation !== showTranslation)) {
      const lines = showTranslation
        ? this.lines.map((line, index) => ({ ...line, translation: this.translations[index] }))
        : this.lines;
      this.folia.show({
        ...this.foliaScene, lines, colors: this.foliaColors(), layer: 'lyrics', showTranslation, ...pendoloOptions, ...cappellaOptions,
      });
    } else if (pendoloOptions) {
      this.folia.setPendoloOptions(pendoloOptions);
    } else if (cappellaOptions) {
      this.folia.setCappellaOptions(cappellaOptions);
    }
  }

  cappellaOptions() {
    const theme = document.documentElement.dataset.theme;
    const firstAvatar = Object.hasOwn(cappellaThemeAvatars, theme) ? theme : 'green';
    const left = [cappellaThemeAvatars[firstAvatar],
      ...Object.entries(cappellaThemeAvatars).filter(([id]) => id !== firstAvatar).map(([, avatar]) => avatar)];
    const { user, userColor } = this.state;
    const avatar = user?.avatar;
    const label = user?.username || '你';
    const url = /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(avatar?.image ?? '') ? avatar.image : undefined;
    const color = /^#[a-f0-9]{6}$/i.test(avatar?.color ?? '') ? avatar.color
      : /^#[a-f0-9]{6}$/i.test(userColor ?? '') ? userColor : '#a3ad94';
    const initials = [...(avatar?.text || label)].slice(0, avatar?.text ? 2 : 1).join('');
    return {
      cappellaStickers: this.effects.cappellaStickers === true,
      cappellaAvatars: { left, right: { label, url, color, initials } },
    };
  }

  pendoloWheelCenterY() {
    const pane = this.$('.lp-lyric-pane');
    if (!pane.offsetHeight || !this.dialog.clientHeight) return .5;
    // Use layout coordinates so the entrance and cover transitions cannot move the anchor.
    let center = pane.offsetHeight / 2;
    for (let node = pane; node && node !== this.dialog; node = node.offsetParent) {
      center += node.offsetTop;
    }
    return center / this.dialog.clientHeight;
  }

  hideFolia() {
    this.foliaScene = undefined;
    this.foliaSceneLines = undefined;
    this.folia.hide();
    this.foliaBackdrop.hide();
    delete this.dialog.dataset.foliaBackdrop;
    delete this.dialog.dataset.folia;
    this.$('.lp-folia-status').hidden = true;
  }

  foliaColors(colors) {
    const [accentColor, secondaryColor, backgroundColor] = colors ?? this.artworkColors ?? NEUTRAL_ARTWORK_COLORS;
    return { backgroundColor, primaryColor: '#fff9ef', accentColor, secondaryColor };
  }

  refreshEffects(presentation, stamp = performance.now()) {
    if (!this.effects || !this.dialog.open) return;
    const kinetic = this.effects.style === 'kinetic';
    const folia = this.effects.style === 'folia';
    const classicBeat = this.dialog.dataset.classicBeat === 'true';
    const motionLyrics = (kinetic || folia) && this.kinetic.lines.length > 0;
    if (this.dialog.dataset.motionLyrics !== String(motionLyrics)) this.dialog.dataset.motionLyrics = String(motionLyrics);
    const showMotionLyrics = motionLyrics && this.mode === 'lyrics';
    if (this.motionCaption.hidden === showMotionLyrics) this.motionCaption.hidden = !showMotionLyrics;

    const still = this.reducedMotion.matches || document.hidden;
    const animate = !still && presentation.playing && (kinetic || classicBeat
      || (folia && (motionLyrics || this.foliaBackdrop.frame)));
    const audio = animate && !this.preview ? this.getAudio?.() : null;
    const reading = audio && !audio.paused && !audio.seeking && audio.readyState >= 2;
    const seconds = reading && (!folia || presentation.playing) ? audio.currentTime : presentation.elapsed;
    const kick = reading ? this.beat.sample(audio, stamp, !this.state.status?.weakNetwork) : 0;
    const style = this.dialog.style;
    const target = folia ? style : this.backdropStyle || style;
    if (kinetic || classicBeat || folia) {
      // Scope each pulse to the background when the lyrics don't use it.
      if (this.beatStyle !== target) this.beatStyle?.removeProperty('--lp-beat');
      this.beatStyle = target;
      target.setProperty('--lp-beat', kick.toFixed(3));
    }
    if (kinetic) {
      target.setProperty('--lp-drift-x', still ? '0' : Math.sin(seconds * .48).toFixed(4));
      target.setProperty('--lp-drift-y', still ? '0' : Math.sin(seconds * .67 + .4).toFixed(4));
    }
    if (kinetic && this.mode === 'cover' && this.effects.floatCover) this.moveCover(seconds, kick, stamp, animate);
    else this.coverMotionTime = undefined;
    const offsetMs = this.offset?.ms || 0;
    const cursor = this.lyricTime(seconds);
    if (folia) {
      const clock = { seconds: cursor, offsetMs, playing: animate && (!audio || Boolean(reading)), beat: kick,
        reducedMotion: still, rate: audio?.playbackRate || 1, trackId: this.state.track?.id };
      let bands;
      const readBands = reading ? () => bands ??= this.beat.bands() : undefined;
      this.foliaBackdrop.tick(clock, stamp, readBands);
      if (this.mode === 'lyrics') this.folia.tick(clock, stamp, readBands);
      else if (this.folia.lastClock?.playing) this.folia.tick({ ...clock, playing: false, beat: 0 }, stamp);
    }
    const index = motionLyrics && presentation.observed ? currentLyricIndex(this.lines, cursor) : -1;
    if (motionLyrics) this.offset?.update(index, presentation.following);
    if (showMotionLyrics) {
      const text = this.lines[index]?.text ?? '';
      if (this.motionCaption.textContent !== text) this.motionCaption.textContent = text;
    }
    if (motionLyrics && (kinetic || (showMotionLyrics && this.folia.failed))) {
      const end = lyricSeconds(this.state.track?.duration || 0, offsetMs);
      this.kinetic.render(cursor, index, end, kick, still);
    }
    if (animate) {
      this.scheduleEffects ??= nextMotionFrame(now => {
        this.effectsFrame = 0;
        this.refreshEffects(this.playbackPresentation(), now);
      });
      this.effectsFrame ||= this.scheduleEffects();
    } else {
      this.stopEffects();
    }
  }

  moveCover(seconds, kick, stamp, animate) {
    const delta = this.coverMotionTime === undefined
      ? .016 : Math.max(0, Math.min(.1, (stamp - this.coverMotionTime) / 1000));
    this.coverMotionTime = animate ? stamp : undefined;
    if (this.adjustingControls) return;
    if (!animate && this.coverPose) return;
    const x = Math.sin(seconds * .48);
    const y = Math.sin(seconds * .67 + .4);
    const target = [x, y * 5 - kick * 2, -12 - kick * 9, x * 2.8, y * 2.1];
    const follow = 1 - Math.exp(-delta * 16);
    this.coverPose = delta && this.coverPose
      ? target.map((value, i) => this.coverPose[i] + (value - this.coverPose[i]) * follow) : target;
    const [horizontal, vertical, depth, yaw, pitch] = this.coverPose;
    const style = this.dialog.style;
    style.setProperty('--lp-float-x', `calc(clamp(3px, .64vw, 7px) * ${horizontal.toFixed(4)})`);
    style.setProperty('--lp-float-y', `${vertical.toFixed(3)}px`);
    style.setProperty('--lp-float-z', `${depth.toFixed(3)}px`);
    style.setProperty('--lp-float-yaw', `${yaw.toFixed(3)}deg`);
    style.setProperty('--lp-float-pitch', `${pitch.toFixed(3)}deg`);
  }

  update(state) {
    if (this.preview) { this.liveState = state; return; }
    if (state.track?.id !== this.state.track?.id) {
      this.coverMotionTime = undefined;
      this.coverPose = undefined;
    }
    if (this.pendingLyric && (state.track?.id !== this.state.track?.id || state.connected === false || state.preparationLabel)) {
      this.follow({ scroll: false });
    }
    const previousUser = this.state.user;
    const sameId = state.track && this.state.track && state.track.id === this.state.track.id;
    const sourceChanged = sameId && (state.track.platform !== this.state.track.platform
      || state.track.sourceId !== this.state.track.sourceId);
    if (previousUser?.username !== state.user?.username || sourceChanged) {
      this.abort?.abort();
      this.cache.clear();
      this.loadedId = null;
      this.offset.reset();
    }
    const previousColor = this.state.userColor;
    if (sameId && state.localLyrics?.lrc !== this.state.localLyrics?.lrc) this.loadedId = null;
    this.state = state;
    this.playbackPresentation();
    if (this.dialog.open) {
      this.render();
      if (this.folia?.track?.mode === 'cappella'
        && (previousUser?.username !== state.user?.username || previousColor !== state.userColor
          || ['image', 'text', 'color'].some(field => previousUser?.avatar?.[field] !== state.user?.avatar?.[field]))) {
        this.syncFolia();
      }
    }
  }

  // Shared hook for per-track offsets (seconds), independent of transport time.
  lyricTime(seconds) {
    const adjusted = lyricSeconds(seconds, this.offset?.ms);
    return this.adjustLyricTime?.(this.state.track, adjusted) ?? adjusted;
  }

  /** A local display cursor; the authoritative room clock is never changed. */
  playbackPresentation() {
    const { track, status = {}, localAudio, connected = true, recoveringSync, localRoomPaused } = this.state;
    if (this.preview) return { elapsed: this.state.elapsed || 0, following: true, observed: true, playing: Boolean(this.state.playing) };
    if (this.progressTrackId !== track?.id) {
      this.progressTrackId = track?.id;
      this.displayedElapsed = 0;
      this.hasObservedProgress = false;
    }
    const statusMatches = !status.currentId || status.currentId === track?.id;
    const playableStatus = (connected || recoveringSync) && !localRoomPaused && !this.state.preparationLabel && statusMatches && status.kind === 'full' && ['playing', 'paused'].includes(status.state);
    const nativeObserved = localAudio && localAudio.trackId === track?.id && localAudio.readyState >= 1
      && !localAudio.error && !this.getAudio?.()?.seeking && Number.isFinite(localAudio.currentTime) && localAudio.currentTime >= 0;
    const nativeMatchesStatus = status.state === 'playing' ? localAudio?.paused === false : localAudio?.paused === true;
    // Legacy callers can report a successful play event, but ready/paused alone
    // does not establish native metadata or a valid local timeline.
    const following = Boolean(track && playableStatus && (localAudio ? nativeObserved && nativeMatchesStatus : status.state === 'playing'));
    if (following) {
      const elapsed = localAudio ? localAudio.currentTime : this.state.elapsed;
      if (Number.isFinite(elapsed) && elapsed >= 0) {
        this.displayedElapsed = Math.min(elapsed, track.duration > 0 ? track.duration : Infinity);
        this.hasObservedProgress = true;
      }
    }
    return { elapsed: this.displayedElapsed || 0, following, observed: Boolean(this.hasObservedProgress), playing: following && status.state === 'playing' };
  }

  render() {
    const { track, playing, localRoomPaused, preparationLabel = '', volume = .65, showVolumeSlider = false, connected = true, canSkip, canPrevious, members = 0, solo = false, status = {} } = this.state;
    if (!track) { this.close(); return; }
    const presentation = this.playbackPresentation();
    const trackChanged = this.loadedId !== track.id;
    const local = track.platform === 'local';
    if (trackChanged) this.loadedId = track.id;
    const title = this.$('.lp-title');
    if (title.textContent !== track.title) title.textContent = track.title;
    const cover = local ? (track.cover?.startsWith('blob:') ? track.cover : '') : this.safeImage(track.cover);
    const proxy = this.preview || local ? '' : this.artworkProxy(track.id);
    if (trackChanged || this.loadedCover !== cover || this.loadedArtworkProxy !== proxy) {
      this.loadedCover = cover;
      this.loadedArtworkProxy = proxy;
      const art = this.$('.lp-art');
      art.alt = `${track.album || track.title} 专辑封面`;
      const source = cover || proxy || appURL('assets/favicon.svg');
      for (const image of [art, this.$('.lp-art-haze')]) {
        if (!image) continue;
        image.dataset.artworkProxy = proxy;
        this.requestArtwork(image, source);
      }
      void this.applyArtwork(cover, proxy);
    }
    if (trackChanged) this.loadLyrics(track);
    const context = this.$('.lp-context');
    const contextLabel = this.preview ? '设计预览 · 原创示例' : solo ? '独自听'
      : members ? `${members} 人正在同频` : '一起听，慢慢来';
    if (context.textContent !== contextLabel) context.textContent = contextLabel;
    const kicker = this.$('.lp-kicker');
    const playbackLabel = preparationLabel || (this.preview || presentation.playing ? 'NOW PLAYING' : presentation.following ? '已暂停' : '本机未播放');
    if (kicker.textContent !== playbackLabel) kicker.textContent = playbackLabel;
    const play = this.$('[data-lp="play"]');
    const takeover = this.state.soloNeedsTakeover;
    const failed = connected && !localRoomPaused && !takeover && !preparationLabel && hasPlaybackFailure(track.id, status);
    const { label, showPause, disabled } = playbackControl(this.state, status);
    const symbol = showPause ? 'pause' : 'play';
    if (play.dataset.symbol !== symbol) {
      play.dataset.symbol = symbol;
      play.innerHTML = icon(symbol);
    }
    play.setAttribute('aria-label', label);
    if (play.title !== label) play.title = label;
    play.setAttribute('aria-pressed', String(Boolean(showPause && presentation.playing)));
    play.disabled = !this.preview && disabled;
    this.$('[data-lp="next"]').disabled = this.preview || !connected || !canSkip;
    const nextLabel=solo?'下一首':'投票切换下一首';
    this.$('[data-lp="next"]').setAttribute('aria-label', nextLabel);
    this.$('[data-lp="next"]').title=nextLabel;
    const soloControls = solo && !this.preview;
    const onlineSolo = soloControls && !local;
    const previous = this.$('[data-lp="previous"]');
    previous.hidden = !soloControls;
    previous.disabled = !connected || !canPrevious;
    this.$('[data-lp="queue"]').disabled = this.preview;
    for (const destination of ['artist', 'album', 'radio']) {
      const browse = this.moreDialog.querySelector(`[data-lp-more="${destination}"]`);
      browse.hidden = this.preview || local || !this.callbacks.onMusicPage
        || (destination !== 'radio' && !canBrowseCatalog(track, this.state));
      browse.disabled = !connected;
    }
    const byline = this.$('.lp-artist');
    const browseArtist = !this.moreDialog.querySelector('[data-lp-more="artist"]').hidden;
    const browseAlbum = !this.moreDialog.querySelector('[data-lp-more="album"]').hidden;
    const credits = track.artists?.filter(person => person?.name && person.id) || [];
    const signature = JSON.stringify([track.id, track.artist, credits, track.album, browseArtist, browseAlbum]);
    if (signature !== this.bylineKey) {
      this.bylineKey = signature;
      const link = (view, name, id) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.setAttribute('aria-haspopup', 'dialog');
        button.title = (view === 'artist' ? '查看歌手：' : '查看专辑：') + name;
        button.textContent = name;
        button.addEventListener('click', () => {
          if (document.getSelection()?.isCollapsed === false) return;
          this.callbacks.onMusicPage?.(view, id);
        });
        byline.append(button);
      };
      byline.textContent = '';
      if (browseArtist && credits.length && credits.map(person => person.name).join(' / ') === track.artist) {
        credits.forEach((person, index) => {
          if (index) byline.append(' / ');
          link('artist', person.name, person.id);
        });
      } else if (browseArtist && track.artist) link('artist', track.artist);
      else byline.textContent = track.artist || '';
      if (local && track.album) byline.append((byline.textContent ? ' · ' : '') + track.album);
      if (browseAlbum && track.album && track.album !== '未知专辑') {
        if (byline.textContent) byline.append(' · ');
        link('album', track.album);
      }
    }
    if (browseArtist || browseAlbum) {
      for (const button of byline.children) button.disabled = !connected;
    }
    const localControl = this.moreDialog.querySelector('[data-lp-more="local-room-pause"]');
    localControl.hidden = this.preview || solo || !this.callbacks.onLocalRoomPause;
    localControl.disabled = Boolean(localRoomPaused && !connected);
    localControl.textContent = localRoomPaused ? '跟回房间' : '仅暂停本机';
    this.moreDialog.querySelector('[data-lp-more="desktop"]').hidden = !soloControls || !this.callbacks.onDesktopLyrics;
    this.moreDialog.querySelector('[data-lp-more="ab-loop"]').hidden = !onlineSolo || !this.callbacks.onABLoop;
    this.moreDialog.querySelector('[data-lp-more="sleep"]').hidden = !onlineSolo || !this.callbacks.onSleepTimer;
    const versions = this.moreDialog.querySelector('[data-lp-more="versions"]');
    const roomSources = !solo && !this.preview && this.state.recordingSources;
    versions.hidden = (!onlineSolo && !roomSources) || !this.callbacks.onVersions;
    const sourceName = { netease: '网易云', qq: 'QQ 音乐', kugou: '酷狗音乐', bodian: '波点音乐', bilibili: 'B 站' }[status.resolvedPlatform || track.platform];
    const versionsLabel = roomSources ? (sourceName ? `本机音源 · ${sourceName}` : '本机音源') : '切换音源';
    const versionText = this.moreDialog.querySelector('[data-lp-more="versions"] span');
    if (versionText.textContent !== versionsLabel) versionText.textContent = versionsLabel;
    versions.disabled = !connected || takeover || Boolean(preparationLabel);
    this.moreDialog.querySelector('[data-lp-more="details"]').hidden = this.preview || local || !this.callbacks.onDetails;
    this.moreDialog.querySelector('[data-lp-more="quality"]').hidden = this.preview || local || !this.callbacks.onQuality;
    for (const command of ['find-lrc','edit','save']) {
      const action = this.moreDialog.querySelector(`[data-lp-more="${command}"]`);
      action.hidden = !local || !this.callbacks.onLocalAction || (command === 'find-lrc' && Boolean(this.state.localLyrics?.lrc));
    }
    this.updateLocalLyricsMenu(track);
    this.moreDialog.querySelector('[data-lp-more="accounts"]').hidden = this.preview || !this.callbacks.onAccounts
      || !failed || (status.code !== 'KUGOU_LOGIN_EXPIRED' && (status.code !== 'AUDIO_UNAVAILABLE' || status.resolveStage !== 'audio-url'
      || !['missing', 'incomplete', 'rejected'].includes(status.platformLogin)));
    this.moreDialog.querySelector('[data-lp-more="feedback"]').hidden = this.preview || !this.callbacks.onFeedback
      || Boolean(preparationLabel) || !hasPlaybackFailure(track.id, status);
    this.$('[data-lp="more"]').hidden = !this.moreDialog.querySelector('.lp-more-actions button:not([hidden])');
    this.$('.lp-progress').disabled = (play.disabled && !this.state.pausePending) || !connected || takeover || !(track.duration > 0);
    this.$('.lp-volume').hidden = !showVolumeSlider;
    const slider = this.$('#lp-volume');
    if (document.activeElement !== slider) slider.value = volume * 100;
    slider.style.setProperty('--fill', `${volume * 100}%`);
    const note = this.$('.lp-audio-note');
    note.toggleAttribute('data-playback-failed', failed);
    const notice = playbackNotice(this.state, status);
    note.toggleAttribute('data-interrupted', Boolean(notice));
    const message = this.preview ? '原创歌词 · 仅演示视觉与滚动，无音频'
      : takeover ? '请在本机选择歌曲。'
      : notice ? notice
      : preparationLabel ? ''
      : failed ? status.message || '这首歌暂时无法播放。'
      : status.state === 'recovering-source' ? status.message || '正在恢复这首歌的音源…'
      : status.state === 'loading' ? '本机未播放，歌词跟随已暂停。正在获取音源…'
      : status.state === 'blocked' ? '本机未播放，歌词跟随已暂停。点一下播放，开始本机收听'
      : presentation.following ? '' : '本机未播放，歌词跟随已暂停。';
    if (note.textContent !== message) note.textContent = message;
    this.dialog.dataset.playing = String(presentation.playing);
    this.renderProgress();
  }

  setSleepTimer({ mode = 'off', remainingMs = 0 } = {}) {
    const button = this.moreDialog.querySelector('[data-lp-more="sleep"]');
    const minutes = Math.max(0, Math.ceil(remainingMs / 60_000));
    const label = mode === 'track' ? '睡眠定时 · 这首播完后暂停'
      : mode === 'minutes' ? `睡眠定时 · 剩余 ${minutes} 分钟` : '睡眠定时';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.querySelector('.lp-timer-state').textContent = mode === 'track' ? '这首播完'
      : mode === 'minutes' ? `剩余 ${minutes} 分钟` : '未开启';
    this.$('[data-lp="more"]').toggleAttribute('data-timer-active', mode !== 'off');
  }

  showMore() {
    if (!this.dialog.open || this.moreDialog.open || this.preview) return;
    this.updateLocalLyricsMenu(this.state.track, true);
    this.positionMore();
    openSlidingDialog(this.moreDialog, 'up');
    this.$('[data-lp="more"]').setAttribute('aria-expanded', 'true');
  }

  positionMore() {
    const button = this.$('[data-lp="more"]');
    const rect = button.getBoundingClientRect();
    const right = Math.max(12, innerWidth - rect.right);
    this.moreDialog.style.right = `${right}px`;
    this.moreDialog.style.bottom = `${Math.max(12, innerHeight - rect.top + 8)}px`;
    this.moreDialog.style.maxWidth = `${Math.max(0, innerWidth - right - 12)}px`;
    this.moreDialog.style.maxHeight = `${Math.max(0, rect.top - 20)}px`;
  }

  async handleMoreClick(event) {
    if (!this.moreDialog.classList.contains('dialog-slide-visible')) return;
    const button = event.target.closest('[data-lp-more]');
    if (!button) {
      if (event.target === this.moreDialog) {
        const rect = this.moreDialog.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) {
          await dismissDialog(this.moreDialog);
        }
      }
      return;
    }
    if (button.hidden || button.disabled) return;
    const action = button.dataset.lpMore;
    const trackId = this.state.track?.id;
    const offsetKey = this.offset.key;
    if (action === 'local-lrc') {
      this.chooseLocalLyrics();
      return;
    }
    await dismissDialog(this.moreDialog);
    if (!this.dialog.open || button.hidden || button.disabled) return;
    if (['find-lrc','edit','save'].includes(action)) {
      if (this.state.track?.id === trackId) this.callbacks.onLocalAction?.(action, trackId);
      return;
    }
    if (action === 'offset') {
      if (offsetKey && this.offset.key === offsetKey) {
        this.follow();
        this.offset.open();
      }
      return;
    }
    if (action === 'reset-lrc') {
      const track = this.state.track;
      if (track?.platform === 'kugou' && this.cache.get(track.id)?.localFile) {
        this.cache.delete(track.id);
        this.updateLocalLyricsMenu(track);
        await this.loadLyrics(track, true);
      }
      return;
    }
    if (['artist', 'album', 'radio'].includes(action)) { this.callbacks.onMusicPage?.(action); return; }
    const callback = { 'local-room-pause': 'onLocalRoomPause', 'ab-loop': 'onABLoop', desktop: 'onDesktopLyrics', sleep: 'onSleepTimer', versions: 'onVersions', details: 'onDetails', quality: 'onQuality', accounts: 'onAccounts', feedback: 'onFeedback' }[action];
    this.callbacks[callback]?.();
  }

  updateLocalLyricsMenu(track, reset = false) {
    const hidden = this.preview || track?.platform !== 'kugou';
    const note = this.moreDialog.querySelector('#lp-lrc-note');
    this.moreDialog.querySelector('[data-lp-more="local-lrc"]').hidden = hidden;
    this.moreDialog.querySelector('[data-lp-more="reset-lrc"]').hidden = hidden || !this.cache.get(track.id)?.localFile;
    note.hidden = hidden;
    if (!hidden && (reset || note.dataset.trackId !== track.id)) {
      note.dataset.trackId = track.id;
      note.textContent = '仅在本页使用明文 .lrc 或 .elrc。可同时选取 .翻译.lrc 和 .罗马音.lrc。';
    }
  }

  chooseLocalLyrics() {
    const track = this.state.track;
    if (this.preview || track?.platform !== 'kugou') return;
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.lrc,.elrc';
    input.multiple = true;
    input.hidden = true;
    input.className = 'lp-local-lyrics-file';
    this.moreDialog.querySelector('.lp-local-lyrics-file')?.remove();
    this.moreDialog.append(input);
    input.oncancel = () => input.remove();
    input.onchange = async () => {
      if (!input.files?.length) return input.remove();
      const controller = this.abort;
      const data = await readKugouLyricFiles(input.files, track).catch(() => null).finally(() => input.remove());
      if (this.state.track?.id !== track.id || this.abort !== controller || !this.dialog.open || !this.moreDialog.open) return;
      if (!data) {
        this.moreDialog.querySelector('#lp-lrc-note').textContent = '未载入，请检查曲目、UTF-8 编码和 LRC 时间轴。';
        return;
      }
      controller?.abort();
      this.cache.set(track.id, { ...data, localFile: true });
      if (this.cache.size > 30) this.cache.delete(this.cache.keys().next().value);
      this.updateLocalLyricsMenu(track);
      this.setLyrics(this.cache.get(track.id));
      await dismissDialog(this.moreDialog);
    };
    input.click();
  }

  safeImage(value) {
    if (!value) return '';
    try {
      const source = String(value).startsWith('/assets/') ? appPath(value) : value;
      const url = new URL(source, appURL(''));
      return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
    } catch { return ''; }
  }

  artworkProxy(trackId) {
    const path = `/api/artwork?trackId=${encodeURIComponent(trackId)}`;
    return appURL(this.playbackPath(path));
  }

  requestArtwork(image, source) {
    if (image === this.hazeSource && this.hazeCanvas && image.src !== source) this.hazeCanvas.hidden = true;
    // The browser may continue to paint the last successful image while
    // loading the next src. Hide both the old cover and its backdrop.
    image.dataset.artworkPending = '';
    const placeholder = source === appURL('assets/favicon.svg');
    if (image.classList?.contains('lp-art-haze')) image.hidden = placeholder || this.hazeCanvas?.hidden === false;
    else if (placeholder) {
      image.dataset.artworkPlaceholder = '';
      image.alt = '暂无专辑封面';
    } else delete image.dataset.artworkPlaceholder;
    image.src = source;
    this.showLoadedArtwork(image);
  }

  showLoadedArtwork(image) {
    if (image.complete && image.naturalWidth > 0 && image.currentSrc === image.src) {
      delete image.dataset.artworkPending;
      if (image === this.hazeSource && !image.hidden) this.paintHaze();
    }
  }

  paintHaze() {
    const image = this.hazeSource;
    const canvas = this.hazeCanvas;
    if (!image?.naturalWidth || !image.naturalHeight || !canvas) return;
    // This layer is already blurred by 65–100 CSS pixels. Rasterize it once
    // at cover scale, instead of filtering a full Retina surface on each open.
    const w = innerWidth, h = innerHeight;
    if (!w || !h) return;
    const resonance = this.theme === 'resonance';
    const key = [image.currentSrc, w, h, resonance];
    if (!canvas.hidden && this.hazeKey?.every((v, i) => v === key[i])) return;
    const ratio = 128 / Math.max(w, h);
    canvas.width = Math.max(1, Math.round(w * ratio));
    canvas.height = Math.max(1, Math.round(h * ratio));
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx || !('filter' in ctx)) return;
    const scale = Math.max(canvas.width / image.naturalWidth, canvas.height / image.naturalHeight);
    const width = image.naturalWidth * scale, height = image.naturalHeight * scale;
    const radius = resonance ? 90 : this.narrow.matches ? 65 : 100;
    ctx.filter = `blur(${radius * ratio / 1.5}px) saturate(${resonance ? .68 : 1.5})`;
    try {
      ctx.drawImage(image, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
      image.hidden = true;
      canvas.hidden = false;
      this.hazeKey = key;
    } catch {
      image.hidden = false;
      canvas.hidden = true;
    }
  }

  recoverArtwork(image) {
    if (image.complete === false || image.naturalWidth > 0) return;
    const placeholder = appURL('assets/favicon.svg');
    if (image.src === placeholder) return;
    const proxy = image.dataset.artworkProxy;
    const source = proxy && image.src !== proxy ? proxy : placeholder;
    this.requestArtwork(image, source);
  }

  async applyArtwork(cover, proxy) {
    this.paletteAbort?.abort();
    const controller = this.paletteAbort = new AbortController();
    this.setArtworkPalette(NEUTRAL_ARTWORK_COLORS, false);
    for (const source of new Set([cover, proxy])) {
      if (!source || source === appURL('assets/favicon.svg')) continue;
      const palette = await extractArtworkPalette(source, {
        signal: controller.signal,
        timeoutMs: proxy && source !== proxy ? 1800 : undefined,
        cacheKey: source === proxy ? `${proxy}\n${cover}` : source,
      }).catch(() => null);
      if (controller.signal.aborted) return;
      if (palette?.sampled) {
        this.setArtworkPalette(palette.colors, true);
        return;
      }
    }
  }

  setArtworkPalette(colors, sampled) {
    this.artworkColors = colors;
    colors.forEach((color, index) => this.dialog.style.setProperty(`--lp-color-${index + 1}`, color));
    this.dialog.dataset.sampled = String(sampled);
    const theme = this.foliaColors(colors);
    this.folia.setColors(theme);
    this.foliaBackdrop.setColors(theme);
  }

  async loadLyrics(track, force = false) {
    this.offset.reset();
    this.clearLyricSelection();
    this.abort?.abort();
    this.abort = new AbortController();
    const controller = this.abort;
    this.lines = [];
    this.wordLyrics = undefined;
    this.lyricsLoading = true;
    this.active = -1;
    this.browsing = false;
    this.kinetic?.setLines([]);
    this.syncFolia();
    this.cancelFollowMotion();
    this.$('.lp-lines').replaceChildren();
    this.$('.lp-follow').hidden = true;
    clearTimeout(this.followTimer);
    if (this.preview) { this.setLyrics({ lrc: previewLyrics }); return; }
    if (track.platform === 'local') {
      this.setLyrics(this.state.localLyrics || { instrumental:true });
      return;
    }
    this.showMessage('正在寻找这一首的歌词', '让旋律先流动一会儿。');
    try {
      const data = (!force && this.cache.get(track.id)) || await this.fetchLyrics(track.id, controller.signal);
      if (controller.signal.aborted || !this.dialog.open || this.state.track?.id !== track.id) return;
      this.cache.set(track.id, data);
      if (this.cache.size > 30) this.cache.delete(this.cache.keys().next().value);
      this.setLyrics(data);
    } catch (error) {
      if (!controller.signal.aborted) {
        this.lyricsLoading = false;
        this.syncFolia();
        this.refreshEffects(this.playbackPresentation());
        this.showMessage('歌词暂时没有到来', '音乐仍在继续，稍后再试试看。', true);
      }
    }
  }

  setLyrics(data) {
    if (!this.preview) this.onDesktopData?.(data);
    this.offset?.reset();
    this.lines = data.instrumental ? [] : parseLrc(data.lrc || '');
    this.wordLyrics = data.wordLyrics;
    this.lyricsLoading = false;
    if (!this.lines.length) {
      this.syncFolia();
      this.refreshEffects(this.playbackPresentation());
      this.showMessage(data.instrumental ? '此刻，让旋律说话。' : '这首歌暂时没有歌词', data.instrumental ? '纯音乐，也有自己的表达。' : '闭上眼睛，听一会儿。');
      return;
    }
    const translated = parseLrc(data.translation || '');
    this.translations = this.lines.map(line => {
      const text = translated.find(item =>
        item.time !== null && line.time !== null && Math.abs(item.time - line.time) < .15)?.text;
      return text === line.text ? undefined : text;
    });
    if (!this.preview) this.offset?.bind(this.state.user, this.state.track, data, this.lines, this.translations);
    this.renderLyrics();
  }

  renderLyrics() {
    this.cancelFollowMotion();
    this.clearLyricSelection();
    this.lyricSeekAvailable = undefined;
    this.browsing = false;
    this.$('.lp-follow').hidden = true;
    clearTimeout(this.followTimer);
    this.$('.lp-lyric-message').hidden = true;
    const kinetic = this.effects.style !== 'classic';
    const translations = this.effects.showTranslation ? this.translations : [];
    this.$('.lp-scroll').hidden = kinetic;
    const container = this.$('.lp-lines');
    if (kinetic) {
      container.replaceChildren();
      const timed = Number.isFinite(this.lines[0]?.time);
      this.kinetic.setLines(timed ? this.lines : [], translations);
      if (!timed) this.showMessage('这首歌的歌词暂无时间轴');
    } else {
      this.kinetic.setLines([]);
      container.innerHTML = this.lines.map((line, index) => {
        const translation = translations[index];
        return `<button class="lp-line" data-line="${index}" aria-pressed="false" ${line.time === null ? 'disabled' : ''}><span class="lp-line-text"><span>${escapeHTML(line.text)}</span>${translation ? `<small>${escapeHTML(translation)}</small>` : ''}</span><span class="lp-line-time" aria-hidden="true" hidden>${line.time === null ? '' : formatTime(line.time)}</span></button>`;
      }).join('');
    }
    this.syncFolia();
    this.active = -2;
    this.renderProgress();
    if (!kinetic) requestAnimationFrame(() => {
      if (!this.browsing && this.playbackPresentation().following) this.scrollCurrent(false);
    });
  }

  showMessage(title, detail, retry = false) {
    this.clearLyricSelection();
    this.$('.lp-scroll').hidden = true;
    const message = this.$('.lp-lyric-message');
    message.innerHTML = `<span class="lp-empty-wave">${icon('wave')}</span><h2>${escapeHTML(title)}</h2>${detail ? `<p>${escapeHTML(detail)}</p>` : ''}${retry ? '<button class="lp-retry" data-lp="retry">重新加载歌词 ↗</button>' : ''}`;
    message.hidden = false;
  }

  renderProgress() {
    const { track } = this.state;
    if (!track) return;
    const presentation = this.playbackPresentation();
    this.refreshEffects(presentation);
    const elapsed = presentation.elapsed;
    if (!this.seeking) {
      this.$('.lp-progress').max = track.duration || 1;
      this.$('.lp-progress').value = elapsed;
      this.$('.lp-elapsed').textContent = formatTime(elapsed);
      this.$('.lp-progress').style.setProperty('--fill', `${Math.min(100, elapsed / (track.duration || 1) * 100)}%`);
    }
    this.$('.lp-duration').textContent = formatTime(track.duration);
    this.$('.lp-progress').setAttribute('aria-valuetext', `${formatTime(elapsed)}，共 ${formatTime(track.duration)}`);
    const resumedFollowing = presentation.following && !this.followingLyrics;
    this.followingLyrics = presentation.following;
    if (['kinetic', 'folia'].includes(this.effects?.style)) return;
    const canSeek = this.canSeekLyrics(presentation);
    if (!canSeek && this.pendingLyric) this.follow({ scroll: false });
    if (canSeek !== this.lyricSeekAvailable) {
      this.lyricSeekAvailable = canSeek;
      this.dialog.querySelectorAll('.lp-line').forEach((button, i) => {
        const time = this.lyricTarget(this.lines[i]?.time);
        button.disabled = !canSeek || !this.validLyricTime(time);
        if (Number.isFinite(time)) button.querySelector('.lp-line-time').textContent = formatTime(time);
      });
    }
    const index = presentation.observed ? currentLyricIndex(this.lines, this.lyricTime(elapsed)) : -1;
    this.offset?.update(index, presentation.following);
    if (index === this.active) {
      if (resumedFollowing && !this.browsing && index >= 0) this.scrollCurrent(false);
      return;
    }
    this.active = index;
    this.dialog.querySelectorAll('.lp-line').forEach((line, i) => {
      line.classList.toggle('is-current', i === index);
      line.classList.toggle('is-near', Math.abs(i - index) === 1);
      if (i === index) line.setAttribute('aria-current', 'true'); else line.removeAttribute('aria-current');
    });
    if (!this.browsing && presentation.following) this.scrollCurrent(true);
  }

  scrollCurrent(smooth = true) {
    const scroller = this.$('.lp-scroll');
    if (scroller.hidden || this.$('.lp-lyric-pane').inert) return;
    const line = this.$(`[data-line="${Math.max(0, this.active)}"]`);
    if (!line || !scroller.clientHeight) return;
    const lines = this.$('.lp-lines');
    this.moveToLine(scroller, lines, line, smooth);
  }

  cancelFollowMotion() {
    if (!this.followMotion) return;
    const scroller = this.$('.lp-scroll');
    const lines = this.$('.lp-lines');
    // A gesture or a second seek must start at the visible position.
    const transform = getComputedStyle(lines).transform;
    const offset = transform === 'none' ? 0 : new DOMMatrixReadOnly(transform).m42;
    this.followMotion.cancel();
    this.followMotion = null;
    scroller.scrollTop -= offset;
  }

  moveToLine(scroller, lines, line, smooth) {
    this.cancelFollowMotion();
    const start = scroller.scrollTop;
    // Rows are positioned relative to .lp-scroll. Ignore the highlight scale.
    const top = line.offsetTop - scroller.clientHeight * .39 + line.offsetHeight / 2;
    scroller.scrollTo({ top, behavior: 'instant' });
    const distance = scroller.scrollTop - start;
    if (!smooth || !distance || this.reducedMotion.matches || !lines.animate) return;
    // Commit the clamped destination once. Move the text as a single layer.
    const duration = 330;
    const motion = lines.animate([
      { transform: `translateY(${distance}px)` },
      { transform: 'translateY(0)' },
    ], { duration, easing: motionEasing(duration, 'cubic-bezier(.22,.72,.24,1)') });
    this.followMotion = motion;
    motion.onfinish = () => { if (this.followMotion === motion) this.followMotion = null; };
  }

  browseLyrics() {
    this.cancelFollowMotion();
    this.browsing = true;
    this.$('.lp-follow').hidden = !this.lines.some(line => line.time !== null);
    clearTimeout(this.followTimer);
    this.followTimer = setTimeout(() => {
      if (this.pendingLyric) return;
      this.browsing = false;
      this.$('.lp-follow').hidden = true;
      if (this.playbackPresentation().following) this.scrollCurrent();
    }, 6000);
  }

  follow({ scroll = true } = {}) {
    this.clearLyricSelection();
    this.browsing = false;
    clearTimeout(this.followTimer);
    this.$('.lp-follow').hidden = true;
    if (scroll) this.scrollCurrent();
  }

  seek(time) {
    this.clearLyricSelection();
    if (this.preview) { this.state.elapsed = time; this.renderProgress(); this.follow(); }
    else if (!this.state.preparationLabel) this.callbacks.onSeek?.(time);
  }

  clearLyricSelection() {
    if (!this.pendingLyric) return;
    this.pendingLyric = null;
    this.dialog.querySelectorAll('.lp-line.is-pending').forEach(button => {
      button.classList.remove('is-pending');
      button.setAttribute('aria-pressed', 'false');
      button.removeAttribute('aria-label');
      button.querySelector('.lp-line-time').hidden = true;
    });
  }

  canSeekLyrics(presentation = this.playbackPresentation()) {
    const { track, connected, preparationLabel, soloNeedsTakeover } = this.state;
    return this.preview || Boolean(this.callbacks.onSeek && track?.duration > 0 && connected !== false
      && !preparationLabel && !soloNeedsTakeover && presentation.following);
  }

  lyricTarget(time) {
    return Number.isFinite(time) ? lyricSeekSeconds(time, this.offset?.ms) : null;
  }

  validLyricTime(time) {
    return Number.isFinite(time) && time >= 0 && time <= this.state.track?.duration;
  }

  selectLyric(index) {
    const line = this.lines[index];
    const target = this.lyricTarget(line?.time);
    if (!Number.isInteger(index) || !this.validLyricTime(target) || !this.canSeekLyrics()) {
      if (this.pendingLyric) this.follow({ scroll: false });
      return;
    }
    const trackId = this.state.track?.id;
    const confirmed = this.pendingLyric?.trackId === trackId && this.pendingLyric?.index === index;
    this.clearLyricSelection();
    clearTimeout(this.followTimer);
    if (confirmed) {
      this.browsing = false;
      this.$('.lp-follow').hidden = true;
      this.seek(target);
      return;
    }
    // Keep this row still while the listener decides whether to confirm the seek.
    this.browsing = true;
    this.pendingLyric = { trackId, index };
    const button = this.$(`[data-line="${index}"]`);
    button.classList.add('is-pending');
    button.setAttribute('aria-pressed', 'true');
    button.setAttribute('aria-label', `${line.text}，${formatTime(target)}，再次点击跳转`);
    button.querySelector('.lp-line-time').hidden = false;
    this.$('.lp-follow').hidden = false;
  }

  handleClick(event) {
    if (this.exitAnimation) return;
    const line = event.target.closest('[data-line]');
    if (line) {
      if (!line.disabled) this.selectLyric(Number(line.dataset.line));
      return;
    }
    this.clearLyricSelection();
    const button = event.target.closest('[data-lp]');
    if (!button || button.disabled) return;
    const action = button.dataset.lp;
    if (action === 'close') this.dismiss();
    if (action === 'switch-view') this.switchView(button);
    if ((action === 'follow' || action === 'retry') && this.dialog.ownerDocument.activeElement === button) {
      this.$('.lp-lyric-pane').focus({ preventScroll: true });
    }
    if (action === 'follow') this.follow();
    if (action === 'retry') this.loadLyrics(this.state.track, true);
    if (action === 'next') this.callbacks.onNext?.();
    if (action === 'previous') this.callbacks.onPrevious?.();
    if (action === 'queue') this.callbacks.onQueue?.();
    if (action === 'more') this.showMore();
    if (action === 'play') {
      if (this.preview) {
        this.state.playing = !this.state.playing;
        clearInterval(this.demoTimer);
        if (this.state.playing) this.demoTimer = setInterval(() => {
          this.state.elapsed = Math.min(previewTrack.duration, this.state.elapsed + .25);
          if (this.state.elapsed === previewTrack.duration) { this.state.playing = false; clearInterval(this.demoTimer); }
          this.render();
        }, 250);
        this.render();
      } else if (!this.state.localRoomPaused && !this.state.localSoloPaused && ['blocked', 'error'].includes(this.state.status?.state) && this.state.playing) this.callbacks.onUnlock?.();
      else this.callbacks.onPlay?.();
    }
  }
}
