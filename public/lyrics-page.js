import { appPath, appURL } from './app-path.js';
import { extractArtworkPalette } from './artwork-palette.js';
import { neteaseArtworkPath } from './track-artwork.js';
import { renderTrackVip } from './vip-badges.js';

const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const glyphs = {
  back: '<path d="m14 6-6 6 6 6"/>',
  play: '<path d="m9 5 11 7-11 7z" fill="currentColor" stroke="none"/>',
  pause: '<path d="M7 5h4v14H7zM15 5h4v14h-4z" fill="currentColor" stroke="none"/>',
  previous: '<path d="M5 5v14M19 5 8 12l11 7z" fill="currentColor"/>',
  next: '<path d="M19 5v14M5 5l11 7L5 19z" fill="currentColor"/>',
  volume: '<path d="m11 5-5 4H3v6h3l5 4zM15 8a6 6 0 0 1 0 8M18 5a10 10 0 0 1 0 14"/>',
  lyrics: '<path d="M5 5h14M5 10h10M5 15h14M5 20h10"/>',
  cover: '<rect x="4" y="4" width="16" height="16" rx="3"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r="1"/>',
  wave: '<path d="M5 9v6M10 5v14M15 7v10M20 10v4"/>',
};
const icon = name => `<svg viewBox="0 0 24 24" aria-hidden="true">${glyphs[name]}</svg>`;
const formatTime = value => `${Math.floor(Math.max(0, Number(value) || 0) / 60)}:${String(Math.floor(Math.max(0, Number(value) || 0) % 60)).padStart(2, '0')}`;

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
  constructor({ onPlay, onSeek, onVolume, onNext, onUnlock, fetchLyrics } = {}) {
    this.callbacks = { onPlay, onSeek, onVolume, onNext, onUnlock };
    this.fetchLyrics = fetchLyrics || (async (id, signal) => {
      const response = await fetch(appPath(`/api/lyrics?trackId=${encodeURIComponent(id)}`), { signal });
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
    const artHaze = document.documentElement.hasAttribute('data-tongpin-android')
      ? '' : '<img class="lp-art-haze" alt="" decoding="async">';
    this.dialog.innerHTML = `
      <div class="lp-backdrop" aria-hidden="true">${artHaze}<div class="lp-color-cloud"></div><div class="lp-shade"></div></div>
      <header class="lp-header"><button class="lp-icon lp-back" data-lp="close" aria-label="返回房间" autofocus>${icon('back')}</button><span class="lp-context"></span></header>
      <div class="lp-body"><section class="lp-left" aria-label="专辑与播放控件">
        <div class="lp-art-wrap"><img class="lp-art" alt="" width="600" height="600" decoding="async"><span class="lp-art-caption">A LITTLE MUSIC, A LITTLE CLOSER.</span></div>
        <div class="lp-track"><span class="lp-kicker">NOW PLAYING</span><div class="track-vip-title"><h1 class="lp-title track-vip-name"></h1><span class="current-track-vip lp-vip" hidden></span></div><div class="lp-track-meta"><p class="lp-artist"></p></div></div>
        <div class="lp-controls"><label class="lp-sr" for="lp-progress">播放进度</label><input id="lp-progress" class="lp-range lp-progress" type="range" min="0" max="1" value="0" step="0.1"><div class="lp-times"><span class="lp-elapsed">0:00</span><span class="lp-duration">0:00</span></div>
          <div class="lp-transport"><button class="lp-icon" data-lp="restart" aria-label="回到歌曲开头">${icon('previous')}</button><button class="lp-play" data-lp="play" aria-label="播放">${icon('play')}</button><button class="lp-icon" data-lp="next" aria-label="投票切换下一首" title="投票切歌">${icon('next')}</button></div>
          <div class="lp-volume">${icon('volume')}<label class="lp-sr" for="lp-volume">本机音量</label><input id="lp-volume" class="lp-range" type="range" min="0" max="100" value="65"></div><p class="lp-audio-note" role="status"></p>
        </div></section>
        <section class="lp-lyric-pane" aria-label="歌词"><div class="lp-scroll" tabindex="0" aria-label="滚动浏览歌词"><div class="lp-lines"></div></div><button class="lp-follow" data-lp="follow" hidden>回到当前歌词 ↓</button></section>
      </div>
      <footer class="lp-footer"><button class="lp-switch" type="button" data-lp="switch-view" aria-label="切换到歌词">${icon('lyrics')}<span>歌词</span></button></footer>`;
    document.body.append(this.dialog);
    this.$ = selector => this.dialog.querySelector(selector);
    this.dialog.dataset.mode = this.mode;
    this.dialog.addEventListener('click', event => this.handleClick(event));
    const finishEntrance = event => {
      if (this.dialog.open && event.target === this.dialog && event.animationName === 'lp-page-enter') document.documentElement.classList.remove('lyrics-entering');
    };
    this.dialog.addEventListener('animationend', finishEntrance);
    this.dialog.addEventListener('animationcancel', finishEntrance);
    this.dialog.addEventListener('cancel', event => {
      event.preventDefault();
      this.dismiss();
    });
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.isComposing || !this.dialog.open) return;
      const focusedDialog = document.activeElement?.closest('dialog[open]');
      if (focusedDialog && focusedDialog !== this.dialog) return;
      event.preventDefault();
      this.dismiss();
    }, true);
    this.dialog.addEventListener('close', () => {
      if (this.dialog.open) return;
      this.clearLyricSelection();
      document.documentElement.classList.remove('lyrics-open', 'lyrics-entering');
      this.resetExit();
      this.abort?.abort();
      this.paletteAbort?.abort();
      clearInterval(this.demoTimer);
      clearTimeout(this.followTimer);
      this.seeking = false;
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

  update(state) {
    if (this.preview) { this.liveState = state; return; }
    if (state.track?.id !== this.state.track?.id || state.connected === false || state.preparationLabel) this.clearLyricSelection();
    this.state = state;
    this.playbackPresentation();
    if (this.dialog.open) this.render();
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
    const { track, playing, preparationLabel = '', volume = .65, connected = true, canSkip, members = 0, status = {} } = this.state;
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
    renderTrackVip(this.$('.lp-vip'), track);
    this.$('.lp-context').textContent = this.preview ? '设计预览 · 原创示例' : members ? `${members} 人正在同频` : '一起听，慢慢来';
    this.$('.lp-kicker').textContent = preparationLabel || (this.preview || presentation.playing ? 'NOW PLAYING' : presentation.following ? '已暂停' : '本机未播放');
    const play = this.$('[data-lp="play"]');
    const blocked = ['blocked', 'error'].includes(status.state);
    const showPause = !preparationLabel && playing && !blocked;
    play.innerHTML = icon(showPause ? 'pause' : 'play');
    play.setAttribute('aria-label', preparationLabel || (blocked && playing ? '开始本机收听' : showPause ? '暂停' : '播放'));
    play.setAttribute('aria-pressed', String(Boolean(showPause)));
    play.disabled = !this.preview && (!connected || Boolean(preparationLabel));
    this.$('[data-lp="restart"]').disabled = play.disabled;
    this.$('[data-lp="next"]').disabled = this.preview || !connected || !canSkip;
    this.$('.lp-progress').disabled = play.disabled || !(track.duration > 0);
    const slider = this.$('#lp-volume');
    if (document.activeElement !== slider) slider.value = volume * 100;
    slider.style.setProperty('--fill', `${volume * 100}%`);
    const detail = !connected ? '房间连接中断，正在等待重连' : status.state === 'blocked' ? '点一下播放，开始本机收听' : status.state === 'error' ? status.message || '这首歌暂时无法播放' : status.state === 'loading' ? '正在获取音源…' : '';
    this.$('.lp-audio-note').textContent = this.preview ? '原创歌词 · 仅演示视觉与滚动，无音频' : preparationLabel ? '' : `${presentation.following ? '' : '本机未播放，歌词跟随已暂停。'}${detail}`;
    this.dialog.dataset.playing = String(presentation.playing);
    this.renderProgress();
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
    const source = this.preview ? this.safeImage(track.cover) : appPath(`/api/artwork?trackId=${encodeURIComponent(track.id)}`);
    const palette = await extractArtworkPalette(source, { signal: controller.signal }).catch(() => null);
    if (!palette || controller.signal.aborted) return;
    palette.colors.forEach((color, index) => this.dialog.style.setProperty(`--lp-color-${index + 1}`, color));
    this.dialog.dataset.sampled = String(palette.sampled);
  }

  async loadLyrics(track, force = false) {
    this.clearLyricSelection();
    this.abort?.abort();
    this.abort = new AbortController();
    const controller = this.abort;
    this.lines = [];
    this.active = -1;
    this.browsing = false;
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
      if (!controller.signal.aborted) this.showMessage('歌词暂时没有到来', '音乐仍在继续，稍后再试试看。', true);
    }
  }

  setLyrics(data) {
    this.clearLyricSelection();
    this.lines = parseLrc(data.lrc || '');
    if (data.instrumental || !this.lines.length) {
      this.showMessage(data.instrumental ? '此刻，让旋律说话。' : '这首歌暂时没有歌词', data.instrumental ? '纯音乐，也有自己的表达。' : '闭上眼睛，听一会儿。');
      return;
    }
    const translations = parseLrc(data.translation || '');
    this.$('.lp-lines').innerHTML = this.lines.map((line, index) => {
      const translation = translations.find(item => item.time !== null && line.time !== null && Math.abs(item.time - line.time) < .15)?.text;
      return `<button class="lp-line" data-line="${index}" aria-pressed="false" ${line.time === null ? 'disabled' : ''}><span class="lp-line-text"><span>${escapeHTML(line.text)}</span>${translation && translation !== line.text ? `<small>${escapeHTML(translation)}</small>` : ''}</span><span class="lp-line-time" aria-hidden="true" hidden>${line.time === null ? '' : formatTime(line.time)}</span></button>`;
    }).join('');
    this.active = -2;
    this.renderProgress();
    requestAnimationFrame(() => { if (!this.browsing && this.playbackPresentation().following) this.scrollCurrent(false); });
  }

  showMessage(title, detail, retry = false) {
    this.clearLyricSelection();
    this.$('.lp-lines').innerHTML = `<div class="lp-empty"><span class="lp-empty-wave">${icon('wave')}</span><h2>${escapeHTML(title)}</h2><p>${escapeHTML(detail)}</p>${retry ? '<button class="lp-retry" data-lp="retry">重新加载歌词 ↗</button>' : ''}</div>`;
  }

  renderProgress() {
    const { track } = this.state;
    if (!track) return;
    const presentation = this.playbackPresentation();
    const elapsed = presentation.elapsed;
    if (!this.seeking) {
      this.$('.lp-progress').max = track.duration || 1;
      this.$('.lp-progress').value = elapsed;
      this.$('.lp-elapsed').textContent = formatTime(elapsed);
      this.$('.lp-progress').style.setProperty('--fill', `${Math.min(100, elapsed / (track.duration || 1) * 100)}%`);
    }
    this.$('.lp-duration').textContent = formatTime(track.duration);
    this.$('.lp-progress').setAttribute('aria-valuetext', `${formatTime(elapsed)}，共 ${formatTime(track.duration)}`);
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
      this.mode = this.mode === 'cover' ? 'lyrics' : 'cover';
      this.dialog.dataset.mode = this.mode;
      const target = this.mode === 'cover' ? 'lyrics' : 'cover';
      const label = target === 'lyrics' ? '歌词' : '封面';
      button.innerHTML = `${icon(target)}<span>${label}</span>`;
      button.setAttribute('aria-label', `切换到${label}`);
      if (this.mode === 'lyrics') requestAnimationFrame(() => this.scrollCurrent(false));
    }
    if (action === 'follow') this.follow();
    if (action === 'retry') this.loadLyrics(this.state.track, true);
    if (action === 'restart') this.seek(0);
    if (action === 'next') this.callbacks.onNext?.();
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
