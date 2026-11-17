import { appPath, appURL } from './app-path.js';
import { extractArtworkPalette } from './artwork-palette.js';
import { FoliaLyrics } from './folia-lyrics.js';
import { neteaseArtworkPath } from './track-artwork.js';
import { KineticLyrics } from './kinetic-lyrics.js';
import { LyricBeat } from './lyric-beat.js';
import { desktopEffectsMedia, readPlaybackEffects, watchPlaybackEffects } from './playback-effects.js';
import { hasPlaybackFailure } from './playback-actions.js';

const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const glyphs = {
  back: '<path d="m14 6-6 6 6 6"/>',
  play: '<path d="m9 5 11 7-11 7z" fill="currentColor" stroke="none"/>',
  pause: '<path d="M7 5h4v14H7zM15 5h4v14h-4z" fill="currentColor" stroke="none"/>',
  next: '<path d="M19 5v14M5 5l11 7L5 19z" fill="currentColor"/>',
  previous: '<path d="M5 5v14m14-14-11 7 11 7z" fill="currentColor"/>',
  timer: '<circle cx="12" cy="13" r="8"/><path d="M10 2h4m-2 7v4l3 2"/>',
  volume: '<path d="m11 5-5 4H3v6h3l5 4zM15 8a6 6 0 0 1 0 8M18 5a10 10 0 0 1 0 14"/>',
  lyrics: '<path d="M5 5h14M5 10h10M5 15h14M5 20h10"/>',
  cover: '<rect x="4" y="4" width="16" height="16" rx="3"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r="1"/>',
  wave: '<path d="M5 9v6M10 5v14M15 7v10M20 10v4"/>',
};
const icon = name => `<svg viewBox="0 0 24 24" aria-hidden="true">${glyphs[name]}</svg>`;
const formatTime = value => `${Math.floor(Math.max(0, Number(value) || 0) / 60)}:${String(Math.floor(Math.max(0, Number(value) || 0) % 60)).padStart(2, '0')}`;
const cappellaThemeAvatars = {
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
  constructor({ onPlay, onSeek, onVolume, onNext, onPrevious, onSleepTimer, onVersions, onUnlock, onFeedback, fetchLyrics, getAudio, playbackPath = path => path } = {}) {
    this.callbacks = { onPlay, onSeek, onVolume, onNext, onPrevious, onSleepTimer, onVersions, onUnlock, onFeedback };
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
    this.progressTrackId = null;
    this.displayedElapsed = 0;
    this.hasObservedProgress = false;
    this.pendingLyric = null;
    this.mode = 'cover';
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
        <div class="lp-art-wrap"><div class="lp-art-frame"><img class="lp-art" alt="" width="600" height="600" decoding="async"></div><span class="lp-art-caption">A LITTLE MUSIC, A LITTLE CLOSER.</span></div>
        <div class="lp-details">
          <div class="lp-track"><span class="lp-kicker">NOW PLAYING</span><h1 class="lp-title"></h1><div class="lp-track-meta"><p class="lp-artist"></p></div></div>
          <div class="lp-controls"><label class="lp-sr" for="lp-progress">播放进度</label><input id="lp-progress" class="lp-range lp-progress" type="range" min="0" max="1" value="0" step="0.1"><div class="lp-times"><span class="lp-elapsed">0:00</span><span class="lp-duration">0:00</span></div>
            <div class="lp-transport">
              <button class="lp-switch" type="button" data-lp="switch-view" aria-label="切换到歌词">
                <span class="lp-switch-to-lyrics" aria-hidden="true">${icon('lyrics')}</span>
                <span class="lp-switch-to-cover" aria-hidden="true">${icon('cover')}</span>
              </button>
              <button class="lp-icon" type="button" data-lp="previous" aria-label="上一首" title="上一首" hidden>${icon('previous')}</button>
              <button class="lp-play" data-lp="play" aria-label="播放">${icon('play')}</button>
              <button class="lp-icon" data-lp="next" aria-label="投票切换下一首" title="投票切歌">${icon('next')}</button>
              <button class="lp-icon" type="button" data-lp="sleep" aria-label="睡眠定时" title="睡眠定时" aria-haspopup="dialog" hidden>${icon('timer')}</button>
            </div>
            <div class="lp-volume">${icon('volume')}<label class="lp-sr" for="lp-volume">本机音量</label><input id="lp-volume" class="lp-range" type="range" min="0" max="100" value="65"></div>
            <p class="lp-audio-note" role="status"></p>
            ${onVersions ? '<button type="button" class="lp-feedback-link" data-lp="versions" aria-haspopup="dialog" hidden>切换音源</button>' : ''}
            ${onFeedback ? '<button type="button" class="lp-feedback-link" data-lp="feedback" hidden>前往「我的」使用 Bug 反馈</button>' : ''}
          </div>
        </div>
      </section>
        <section class="lp-lyric-pane" aria-label="歌词">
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
    this.motionCaption = this.$('.lp-motion-caption');
    this.reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
    this.narrow = matchMedia('(max-width: 760px)');
    this.wideWeb = android ? null : desktopEffectsMedia();
    this.applyEffects(readPlaybackEffects());
    watchPlaybackEffects(effects => this.applyEffects(effects));
    const updateMotion = () => { if (this.dialog.open) this.refreshEffects(this.playbackPresentation()); };
    const updateLayout = () => { this.syncPanes(); updateMotion(); };
    this.reducedMotion.addEventListener('change', updateMotion);
    this.narrow.addEventListener('change', updateLayout);
    this.wideWeb?.addEventListener('change', updateLayout);
    document.addEventListener('visibilitychange', updateMotion);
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
      this.clearLyricSelection();
      document.documentElement.classList.remove('lyrics-open', 'lyrics-entering');
      this.resetExit();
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
    this.$('.lp-art').addEventListener('error', event => this.recoverArtwork(event.currentTarget));
    this.$('.lp-progress').addEventListener('input', event => {
      this.seeking = true;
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
    const pauseFollow = () => {
      this.browsing = true;
      this.$('.lp-follow').hidden = !this.lines.some(line => line.time !== null);
      clearTimeout(this.followTimer);
      this.followTimer = setTimeout(() => { if (this.playbackPresentation().following) this.follow(); }, 6000);
    };
    this.$('.lp-scroll').addEventListener('wheel', pauseFollow, { passive: true });
    this.$('.lp-scroll').addEventListener('touchstart', pauseFollow, { passive: true });
    this.$('.lp-scroll').addEventListener('pointerdown', pauseFollow);
    this.$('.lp-scroll').addEventListener('keydown', event => { if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) pauseFollow(); });
    this.resize = new ResizeObserver(() => { if (this.dialog.open && !this.browsing && this.playbackPresentation().following) this.scrollCurrent(false); });
    this.resize.observe(this.$('.lp-scroll'));
    this.pendoloResize = new ResizeObserver(() => {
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
    const animation = this.dialog.animate([
      { transform: `translateY(${top}px)` },
      { transform: 'translateY(100%)' },
    ], { duration: Math.max(100, 270 * (1 - top / height)), easing: 'cubic-bezier(.42,0,.72,.78)', fill: 'forwards' });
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
    const singlePane = this.narrow.matches || (kinetic && !desktopKinetic);
    this.dialog.toggleAttribute('data-single-pane', singlePane);
    this.dialog.toggleAttribute('data-desktop-kinetic', desktopKinetic);
    this.dialog.toggleAttribute('data-blur-controls', desktopKinetic && this.effects.blurControls === true);
    this.$('.lp-art-wrap').inert = singlePane && this.mode === 'lyrics';
    this.$('.lp-lyric-pane').inert = (singlePane || desktopKinetic) && this.mode === 'cover';
    this.dialog.dataset.classicBeat = String(this.effects.style === 'classic' && this.effects.classicBeat);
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
    const style = colors ? null : getComputedStyle(this.dialog);
    this.foliaColorContext ??= document.createElement('canvas').getContext('2d');
    const context = this.foliaColorContext;
    const color = (index, fallback) => {
      if (!context) return fallback;
      context.fillStyle = fallback;
      context.fillStyle = colors ? colors[index - 1] : style.getPropertyValue(`--lp-color-${index}`).trim();
      return context.fillStyle;
    };
    return { backgroundColor: color(3, '#493e36'), primaryColor: '#fff9ef',
      accentColor: color(1, '#93472e'), secondaryColor: color(2, '#b1814e') };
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
    if (kinetic || classicBeat || folia) style.setProperty('--lp-beat', kick.toFixed(3));
    if (kinetic) {
      style.setProperty('--lp-drift-x', still ? '0' : Math.sin(seconds * .48).toFixed(4));
      style.setProperty('--lp-drift-y', still ? '0' : Math.sin(seconds * .67 + .4).toFixed(4));
    }
    if (kinetic && this.mode === 'cover' && this.effects.floatCover) this.moveCover(seconds, kick, stamp, animate);
    else this.coverMotionTime = undefined;
    if (folia) {
      const clock = { seconds, playing: animate && (!audio || Boolean(reading)), beat: kick,
        reducedMotion: still, rate: audio?.playbackRate || 1, trackId: this.state.track?.id };
      let bands;
      const readBands = reading ? () => bands ??= this.beat.bands() : undefined;
      this.foliaBackdrop.tick(clock, stamp, readBands);
      if (this.mode === 'lyrics') this.folia.tick(clock, stamp, readBands);
      else if (this.folia.lastClock?.playing) this.folia.tick({ ...clock, playing: false, beat: 0 }, stamp);
    }
    const index = motionLyrics && presentation.observed ? currentLyricIndex(this.lines, seconds) : -1;
    if (showMotionLyrics) {
      const text = this.lines[index]?.text ?? '';
      if (this.motionCaption.textContent !== text) this.motionCaption.textContent = text;
    }
    if (motionLyrics && (kinetic || (showMotionLyrics && this.folia.failed))) {
      this.kinetic.render(seconds, index, this.state.track?.duration || 0, kick, still);
    }
    if (animate) {
      this.effectsFrame ||= requestAnimationFrame(now => {
        this.effectsFrame = 0;
        this.refreshEffects(this.playbackPresentation(), now);
      });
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
    if (state.track?.id !== this.state.track?.id || state.connected === false || state.preparationLabel) this.clearLyricSelection();
    const previousUser = this.state.user;
    const previousColor = this.state.userColor;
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

  /** A local display cursor; the authoritative room clock is never changed. */
  playbackPresentation() {
    const { track, status = {}, localAudio, connected = true } = this.state;
    if (this.preview) return { elapsed: this.state.elapsed || 0, following: true, observed: true, playing: Boolean(this.state.playing) };
    if (this.progressTrackId !== track?.id) {
      this.progressTrackId = track?.id;
      this.displayedElapsed = 0;
      this.hasObservedProgress = false;
    }
    const statusMatches = !status.currentId || status.currentId === track?.id;
    const playableStatus = connected && !this.state.preparationLabel && statusMatches && status.kind === 'full' && ['playing', 'paused'].includes(status.state);
    const nativeObserved = localAudio && localAudio.trackId === track?.id && localAudio.readyState >= 1
      && !localAudio.error && Number.isFinite(localAudio.currentTime) && localAudio.currentTime >= 0;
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
    const { track, playing, preparationLabel = '', volume = .65, showVolumeSlider = false, connected = true, canSkip, canPrevious, members = 0, solo = false, status = {} } = this.state;
    if (!track) { this.close(); return; }
    const presentation = this.playbackPresentation();
    if (this.loadedId !== track.id) {
      this.loadedId = track.id;
      this.$('.lp-title').textContent = track.title;
      this.$('.lp-artist').textContent = track.artist;
      const cover = this.safeImage(track.cover || neteaseArtworkPath(track.id));
      const art = this.$('.lp-art');
      art.alt = `${track.album || track.title} 专辑封面`;
      for (const image of [art, this.$('.lp-art-haze')]) {
        if (!image) continue;
        image.dataset.artworkTrack = track.id;
        image.src = cover;
      }
      this.applyArtwork(track);
      this.loadLyrics(track);
    }
    this.$('.lp-context').textContent = this.preview ? '设计预览 · 原创示例' : members ? `${members} 人正在同频` : '一起听，慢慢来';
    if (solo && !this.preview) this.$('.lp-context').textContent = '独自听';
    this.$('.lp-kicker').textContent = preparationLabel || (this.preview || presentation.playing ? 'NOW PLAYING' : presentation.following ? '已暂停' : '本机未播放');
    const play = this.$('[data-lp="play"]');
    const blocked = ['blocked', 'error'].includes(status.state);
    const takeover = this.state.soloNeedsTakeover;
    const showPause = !takeover && !preparationLabel && playing && !blocked;
    const symbol = showPause ? 'pause' : 'play';
    if (play.dataset.symbol !== symbol) {
      play.dataset.symbol = symbol;
      play.innerHTML = icon(symbol);
    }
    play.setAttribute('aria-label', takeover ? '在这台继续听' : preparationLabel || (blocked && playing ? '开始本机收听' : showPause ? '暂停' : '播放'));
    play.setAttribute('aria-pressed', String(Boolean(showPause)));
    play.disabled = !this.preview && (!connected || (!takeover && Boolean(preparationLabel)));
    this.$('[data-lp="next"]').disabled = this.preview || !connected || !canSkip;
    const nextLabel=solo?'下一首':'投票切换下一首';
    this.$('[data-lp="next"]').setAttribute('aria-label', nextLabel);
    this.$('[data-lp="next"]').title=nextLabel;
    const soloControls = solo && !this.preview;
    this.$('.lp-transport').toggleAttribute('data-solo-controls', soloControls);
    const previous = this.$('[data-lp="previous"]');
    previous.hidden = !soloControls;
    previous.disabled = !connected || !canPrevious;
    this.$('[data-lp="sleep"]').hidden = !soloControls;
    if (this.callbacks.onVersions) this.$('[data-lp="versions"]').hidden = !soloControls || !connected || takeover;
    this.$('.lp-progress').disabled = play.disabled || takeover || !(track.duration > 0);
    this.$('.lp-volume').hidden = !showVolumeSlider;
    const slider = this.$('#lp-volume');
    if (document.activeElement !== slider) slider.value = volume * 100;
    slider.style.setProperty('--fill', `${volume * 100}%`);
    const detail = !connected ? '房间连接中断，正在等待重连' : status.state === 'blocked' ? '点一下播放，开始本机收听' : status.state === 'error' ? status.message || '这首歌暂时无法播放' : status.state === 'loading' ? '正在获取音源…' : '';
    this.$('.lp-audio-note').textContent = this.preview ? '原创歌词 · 仅演示视觉与滚动，无音频' : takeover ? '另一台设备 · 点播放可在这台继续听。' : preparationLabel ? '' : `${presentation.following ? '' : '本机未播放，歌词跟随已暂停。'}${detail}`;
    if (this.callbacks.onFeedback) {
      this.$('[data-lp="feedback"]').hidden = this.preview || Boolean(preparationLabel) || !hasPlaybackFailure(track.id, status);
    }
    this.dialog.dataset.playing = String(presentation.playing);
    this.renderProgress();
  }

  setSleepTimer({ mode = 'off', remainingMs = 0 } = {}) {
    const button = this.$('[data-lp="sleep"]');
    const minutes = Math.max(0, Math.ceil(remainingMs / 60_000));
    const label = mode === 'track' ? '睡眠定时 · 这首播完后暂停'
      : mode === 'minutes' ? `睡眠定时 · 剩余 ${minutes} 分钟` : '睡眠定时';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.classList.toggle('is-active', mode !== 'off');
  }

  safeImage(value) {
    try { const source = String(value || '').startsWith('/assets/') ? appPath(value) : value; const url = new URL(source, appURL('')); return ['http:', 'https:'].includes(url.protocol) ? url.href : appPath('assets/orange-sea.svg'); }
    catch { return appPath('assets/orange-sea.svg'); }
  }

  recoverArtwork(image) {
    const placeholder = appURL('assets/orange-sea.svg');
    if (image.src === placeholder) return;
    const proxyPath = this.preview ? '' : neteaseArtworkPath(image.dataset.artworkTrack);
    const proxy = proxyPath ? appURL(proxyPath) : '';
    image.src = proxy && image.src !== proxy ? proxy : placeholder;
  }

  async applyArtwork(track) {
    this.paletteAbort?.abort();
    this.paletteAbort = new AbortController();
    const controller = this.paletteAbort;
    const path = `/api/artwork?trackId=${encodeURIComponent(track.id)}`;
    const source = this.preview ? this.safeImage(track.cover) : appPath(this.playbackPath?.(path) || path);
    const palette = await extractArtworkPalette(source, { signal: controller.signal }).catch(() => null);
    if (!palette || controller.signal.aborted) return;
    const useTheme = !palette.sampled && document.documentElement.hasAttribute('data-theme');
    palette.colors.forEach((color, index) => {
      const property = `--lp-color-${index + 1}`;
      if (useTheme) this.dialog.style.removeProperty(property);
      else this.dialog.style.setProperty(property, color);
    });
    this.dialog.dataset.sampled = String(palette.sampled);
    if (this.folia.frame || this.foliaBackdrop.frame) {
      const colors = useTheme ? this.foliaColors() : this.foliaColors(palette.colors);
      this.folia.setColors(colors);
      this.foliaBackdrop.setColors(colors);
    }
  }

  async loadLyrics(track, force = false) {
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
    this.$('.lp-lines').replaceChildren();
    this.$('.lp-follow').hidden = true;
    clearTimeout(this.followTimer);
    if (this.preview) { this.setLyrics({ lrc: previewLyrics }); return; }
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
    this.renderLyrics();
  }

  renderLyrics() {
    this.clearLyricSelection();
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
    if (['kinetic', 'folia'].includes(this.effects?.style)) return;
    const index = presentation.observed ? currentLyricIndex(this.lines, elapsed) : -1;
    if (index === this.active) return;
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
    const top = scroller.scrollTop + line.getBoundingClientRect().top - scroller.getBoundingClientRect().top - scroller.clientHeight * .39 + line.offsetHeight / 2;
    scroller.scrollTo({ top, behavior: smooth && !matchMedia('(prefers-reduced-motion:reduce)').matches ? 'smooth' : 'instant' });
  }

  follow() {
    this.clearLyricSelection();
    this.browsing = false;
    clearTimeout(this.followTimer);
    this.$('.lp-follow').hidden = true;
    this.scrollCurrent();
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

  selectLyric(index) {
    const line = this.lines[index];
    if (!Number.isInteger(index) || !line || !Number.isFinite(line.time) || line.time < 0 || (!this.preview && (this.state.connected === false || this.state.preparationLabel))) {
      this.clearLyricSelection();
      return;
    }
    const trackId = this.state.track?.id;
    const confirmed = this.pendingLyric?.trackId === trackId && this.pendingLyric?.index === index;
    this.clearLyricSelection();
    clearTimeout(this.followTimer);
    if (confirmed) {
      this.browsing = false;
      this.$('.lp-follow').hidden = true;
      this.seek(line.time);
      return;
    }
    // Keep this row still while the listener decides whether to confirm the seek.
    this.browsing = true;
    this.pendingLyric = { trackId, index };
    const button = this.$(`[data-line="${index}"]`);
    button.classList.add('is-pending');
    button.setAttribute('aria-pressed', 'true');
    button.setAttribute('aria-label', `${line.text}，${formatTime(line.time)}，再次点击跳转`);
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
    if (action === 'switch-view') {
      const mode = this.mode === 'cover' ? 'lyrics' : 'cover';
      this.mode = mode;
      this.dialog.dataset.mode = mode;
      this.syncPanes();
      this.syncFolia();
      button.setAttribute('aria-label', mode === 'lyrics' ? '切换到封面' : '切换到歌词');
      requestAnimationFrame(() => {
        if (!this.dialog.open || this.mode !== mode) return;
        this.refreshEffects(this.playbackPresentation());
        if (mode === 'lyrics') this.scrollCurrent(false);
      });
    }
    if (action === 'follow') this.follow();
    if (action === 'retry') this.loadLyrics(this.state.track, true);
    if (action === 'feedback') this.callbacks.onFeedback?.();
    if (action === 'next') this.callbacks.onNext?.();
    if (action === 'previous') this.callbacks.onPrevious?.();
    if (action === 'sleep') this.callbacks.onSleepTimer?.();
    if (action === 'versions') this.callbacks.onVersions?.();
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
      } else if (['blocked', 'error'].includes(this.state.status?.state) && this.state.playing) this.callbacks.onUnlock?.();
      else this.callbacks.onPlay?.();
    }
  }
}
