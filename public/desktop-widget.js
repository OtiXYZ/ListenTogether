import { apiRequest, formatTime } from './room-client.js';
import { playbackControl, playbackNotice, roomPreparationLabel } from './playback-actions.js';

const sizes = { compact: [352, 156], expanded: [408, 232] };
const icons = {
  back: '<path d="M20 12H4m6-6-6 6 6 6M20 5v14"/>',
  expand: '<path d="M14 4h6v6M10 20H4v-6M4 20l6-6m4-4 6-6"/>',
  compact: '<path d="M20 4l-6 6m0-6v6h6M4 20l6-6m0 6v-6H4"/>',
  private: '<path d="M3 3l18 18M9 5a10 10 0 0 1 3-.5C18 4.5 22 12 22 12l-3 4M6 6c-2 1.5-4 6-4 6s4 7.5 10 7.5c1.9 0 3.4-.6 5-1.5M10 10a3 3 0 0 0 4 4"/>',
  theme: '<circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 1 0 16Z" fill="currentColor"/>',
};
const symbol = name => `<svg viewBox="0 0 24 24" aria-hidden="true">${icons[name]}</svg>`;
const button = (action, label, image) =>
  `<button type="button" data-command="${action}" aria-label="${label}" title="${label}">${image}</button>`;

function markup(icon) {
  return `<header>
    ${button('back','返回主窗口',symbol('back'))}
    <b></b>
    ${button('private','隐藏歌曲和房间信息',symbol('private'))}
    ${button('theme','切换深色',symbol('theme'))}
    ${button('size','展开',symbol('expand'))}
    ${button('close','关闭小组件',icon('close'))}
  </header>
  <div class="song">
    <div class="art">${icon('music')}<canvas width="192" height="192" hidden></canvas></div>
    <div class="meta"><strong></strong><small></small><span role="status"></span></div>
    ${button('like','收藏',icon('heart'))}
  </div>
  <div class="time"><small></small><progress max="1" aria-label="播放进度"></progress><small></small></div>
  <footer>
    ${button('previous','上一首',icon('previous'))}
    ${button('play','播放',icon('play'))}
    ${button('next','下一首',icon('next'))}
    ${button('local','仅暂停本机','仅暂停本机')}
  </footer>`;
}

function preference(key, fallback) {
  try { return localStorage.getItem('desktop-widget-' + key) ?? fallback; }
  catch { return fallback; }
}

function identity({client, state}) {
  return [client, state?.user?.username, state?.scopeVersion, state?.playbackScope, state?.joinedRoom?.id];
}

function matches(a, b) {
  return a.every((value, index) => value === b[index]);
}

function intent(snapshot, action) {
  const {state, status} = snapshot;
  const key = [...identity(snapshot), state.currentId, state.playbackVersion, action];
  if (action === 'play') key.push(playbackControl(state, status).label);
  if (action === 'like') key.push(state.liked.includes(state.currentId));
  if (action === 'local') key.push(state.localRoomPaused);
  return key;
}

export class DesktopWidget {
  constructor({read, icon, commands, canSkip, onError, onInline}) {
    Object.assign(this, {read, icon, commands, canSkip, onError, onInline});
    this.size = preference('size', '') === 'compact' ? 'compact' : 'expanded';
    this.private = preference('private', '') === 'true';
    const tone = preference('dark', '');
    this.overrideDark = tone === '' ? null : tone === 'true';
  }

  get dark() {
    return this.overrideDark ?? document.documentElement.dataset.theme === 'night';
  }

  async open() {
    if (this.host?.isConnected && !this.target.closed) {
      if (this.target === window) this.onInline();
      this.target.focus();
      this.host.focus();
      return;
    }
    const snapshot = this.read();
    if (this.opening || !snapshot.state?.user || !snapshot.client) return;
    this.launcher = document.activeElement;
    const ticket = this.opening = identity(snapshot);
    const [width, height] = sizes[this.size];
    let target;
    try {
      if (window.documentPictureInPicture?.requestWindow) {
        try {
          target = await window.documentPictureInPicture.requestWindow({width, height});
        } catch { /* A policy may restrict PiP. Try an ordinary popup. */ }
      }
      if (ticket !== this.opening || !matches(ticket, identity(this.read()))) {
        target?.close();
        return;
      }
      this.mode = '置顶';
      if (!target) {
        this.mode = '独立';
        try { target = window.open('', '_blank', `popup,width=${width},height=${height}`); } catch {}
        if (target) target.opener = null;
      }
      if (!target || target.closed) {
        this.mode = '页内';
        target = window;
        this.onInline();
      }
      this.owner = ticket;
      this.target = target;
      const doc = this.doc = target.document;
      if (target !== window) {
        doc.title = '同频 · 桌面小组件';
        doc.documentElement.lang = 'zh-CN';
        doc.body.style.margin = '0';
        target.addEventListener('pagehide', () => {
          if (this.doc === doc) this.close(false);
        }, {once:true});
      }
      const host = doc.createElement('section');
      host.className = 'desktop-widget';
      host.tabIndex = -1;
      host.setAttribute('aria-label','同频桌面小组件');
      const root = host.attachShadow({mode:'open'});
      // Load in the opener. PiP and about:blank can lack a stylesheet loader.
      const style = doc.createElement('style');
      const response = await fetch(new URL('./desktop-widget.css', import.meta.url), {
        signal: AbortSignal.timeout?.(8000),
      });
      if (!response.ok) throw new Error('Widget stylesheet unavailable');
      style.textContent = await response.text();
      if (ticket !== this.opening || target.closed || !matches(ticket, identity(this.read()))) {
        if (this.doc === doc) this.close();
        return;
      }
      this.host = host;
      this.root = root;
      const panel = doc.createElement('div');
      panel.className = 'panel';
      panel.innerHTML = markup(this.icon);
      root.append(style, panel);
      this.buttons = Object.fromEntries([...root.querySelectorAll('button')].map(b => [b.dataset.command, b]));
      this.busy = new Set();
      this.bind(root);
      this.coverLoaded = event => {
        if (event.target.matches?.('.ms-mini-art img')) this.update();
      };
      document.addEventListener('load', this.coverLoaded, true);
      doc.body.append(host);
      this.themeObserver = new MutationObserver(() => {
        if (host === this.host) this.applyOptions();
      });
      this.themeObserver.observe(document.documentElement, {
        attributes:true, attributeFilter:['data-theme','data-tongpin-glass'],
      });
      this.applyOptions();
      this.update();
      host.focus();
    } catch {
      if (ticket !== this.opening) return;
      this.close();
      if (target && target !== window) target.close();
      this.onError(new Error('小组件打开失败，请重新打开。'));
    } finally {
      if (this.opening === ticket) this.opening = null;
    }
  }

  close(closeWindow = true) {
    this.opening = null;
    const target = this.target;
    this.controller?.abort();
    if (this.coverLoaded) document.removeEventListener('load', this.coverLoaded, true);
    this.coverLoaded = null;
    this.themeObserver?.disconnect();
    this.themeObserver = null;
    this.host?.remove();
    if (target && target === window) this.launcher?.focus({preventScroll:true});
    this.launcher = null;
    this.target = this.host = this.doc = this.root = this.owner = this.buttons = this.controller = null;
    this.art = this.artSource = this.failure = null;
    if (closeWindow && target && target !== window && !target.closed) target.close();
  }

  bind(root) {
    let press;
    const remember = event => {
      const action = event.target.closest('button')?.dataset.command;
      press = this.commands[action] && intent(this.read(), action);
    };
    root.addEventListener('pointerdown', remember);
    root.addEventListener('focusout', () => { press = null; });
    root.addEventListener('pointercancel', () => { press = null; });
    root.addEventListener('keydown', event => {
      if (!event.repeat && [' ', 'Enter'].includes(event.key)) remember(event);
      if (event.key === 'Escape' && this.root === root) {
        event.stopPropagation();
        this.close();
      }
    });
    root.addEventListener('click', event => {
      const action = event.target.closest('button')?.dataset.command;
      if (!action || this.root !== root || this.buttons[action].disabled) return;
      const held = press;
      press = null;
      if (action === 'back' || action === 'close') {
        this.close();
        if (action === 'back') {
          window.focus();
          document.querySelector('.desktop-widget-open')?.focus({preventScroll:true});
        }
      } else if (this.commands[action]) {
        if (!held || matches(held, intent(this.read(), action))) void this.execute(action);
      } else {
        const key = action === 'theme' ? 'dark' : action;
        if (key === 'size') this.size = this.size === 'compact' ? 'expanded' : 'compact';
        else if (key === 'dark') this.overrideDark = !this.dark;
        else this[key] = !this[key];
        try { localStorage.setItem('desktop-widget-' + key, String(this[key])); } catch {}
        this.applyOptions();
        this.update();
        if (key === 'size' && this.target !== window) {
          const [w,h] = sizes[this.size];
          try { this.target.resizeBy(w - this.target.innerWidth, h - this.target.innerHeight); } catch {}
        }
      }
    });
  }

  // PiP and popups have their own document. Resolve the same variables as the
  // appearance picker, including when the widget overrides the main brightness.
  syncTheme() {
    const app = document.documentElement;
    const theme = this.dark ? 'night' : app.dataset.theme === 'night' ? 'blue' : app.dataset.theme || 'blue';
    this.host.dataset.theme = theme;
    this.host.toggleAttribute('data-glass', app.hasAttribute('data-tongpin-glass'));
    const swatch = document.createElement('span');
    swatch.hidden = true;
    swatch.dataset.themeSwatch = theme;
    document.body.append(swatch);
    const colors = getComputedStyle(swatch);
    const main = getComputedStyle(app);
    const style = this.host.style;
    for (const key of ['panel','canvas','soft','line','ink','muted','accent','accent-hover','on-accent','shadow','border']) {
      const name = '--theme-' + key;
      style.setProperty(name, colors.getPropertyValue(name));
    }
    swatch.remove();
    for (const key of ['--favorite','--dialog-slide-duration','--dialog-slide-easing','--tp-glass-lift','--tp-glass-line','--tp-glass-fill','--tp-glass-panel']) {
      style.setProperty(key,main.getPropertyValue(key));
    }
    style.fontFamily = main.fontFamily;
  }

  applyOptions() {
    const compact = this.size === 'compact';
    this.host.dataset.size = this.size;
    this.host.dataset.mode = this.mode;
    this.syncTheme();
    this.label('size', compact ? '展开' : '紧凑', symbol(compact ? 'expand' : 'compact'));
    this.label('private', this.private ? '显示歌曲和房间信息' : '隐藏歌曲和房间信息');
    this.buttons.private.setAttribute('aria-pressed', String(this.private));
    this.buttons.theme.setAttribute('aria-pressed', String(this.dark));
    this.label('theme', this.dark ? '切换浅色' : '切换深色');
  }

  label(action, value, image) {
    const control = this.buttons[action];
    if (control.title !== value) {
      control.title = value;
      control.setAttribute('aria-label', value);
      if (image) control.innerHTML = image;
    }
  }

  async execute(action) {
    const root = this.root;
    const initial = this.read();
    if (!root || this.busy.size || !this.allowed(initial, action)) return;
    const held = intent(initial, action);
    // A disconnected local pause must remain available without the network.
    if (action === 'play' && !initial.state.connected) {
      await this.commands.play().catch(this.onError);
      return;
    }
    const controller = this.controller = new AbortController();
    this.busy.add(action);
    this.failure = null;
    this.update();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      // Another tab can replace the shared login cookie while the player stays open.
      const session = await apiRequest('/api/session?space=solo', {signal:controller.signal});
      if (root !== this.root) return;
      if (session.user?.username !== this.owner[1]) {
        this.close();
        return;
      }
      const snapshot = this.read();
      if (!matches(held, intent(snapshot, action)) || !this.allowed(snapshot, action)) return;
      const result = await this.commands[action](snapshot.state.currentId);
      if (root === this.root && action === 'play' && result?.ready === false) {
        this.failure = '未能开始播放，请在主窗口检查音源';
      }
    } catch (error) {
      if (this.root !== root) return;
      if (error?.status === 401) this.close();
      else this.failure = '操作未完成，请重试';
      this.onError(error);
    } finally {
      clearTimeout(timer);
      if (this.root === root) {
        this.busy.delete(action);
        this.update();
      }
    }
  }

  allowed({state, status}, action) {
    if (!state.currentId || state.scopeChanging || state.soloNeedsTakeover) return false;
    if (action === 'play') return !playbackControl(state, status).disabled;
    if (!state.connected) return false;
    if (action === 'like') return true;
    if (roomPreparationLabel(state)) return false;
    if (action === 'local') return state.playbackScope === 'room' && (state.localRoomPaused || state.playing);
    if (action === 'next') return this.canSkip(state);
    return state.playbackScope === 'solo' && state.playbackOrder?.canPrevious;
  }

  drawCover(track) {
    // Copy decoded pixels only. Never put the player's artwork URL into another document.
    const source = track ? document.querySelector('.ms-mini-art img') : null;
    const image = source?.dataset.artworkTrack === track?.id && source?.naturalWidth ? source : null;
    const canvas = this.root.querySelector('canvas');
    if (this.art === image && this.artId === track?.id && this.artSource === image?.currentSrc) return;
    this.art = image;
    this.artSource = image?.currentSrc;
    this.artId = track?.id;
    const context = canvas.getContext('2d');
    canvas.hidden = true;
    if (!context) return;
    context.clearRect(0,0,192,192);
    if (!image) return;
    const side = Math.min(image.naturalWidth,image.naturalHeight);
    try {
      context.drawImage(image,(image.naturalWidth-side)/2,(image.naturalHeight-side)/2,side,side,0,0,192,192);
      canvas.hidden = false;
    } catch { this.art = null; }
  }

  update() {
    if (!this.host) return;
    const snapshot = this.read();
    const {state, status} = snapshot;
    if (!matches(this.owner, identity(snapshot)) || !this.host.isConnected || this.target.closed) return this.close();
    const track = !this.private && !state.scopeChanging && state.current;
    const room = state.playbackScope === 'room';
    const voted = room && state.votes.includes(state.user.username);
    const liked = !this.private && state.liked.includes(state.currentId);
    const control = playbackControl(state,status);
    const notice = roomPreparationLabel(state) || playbackNotice(state,status,true);
    const text = (selector, value) => {
      const el = this.root.querySelector(selector);
      if (el.textContent !== value) el.textContent = value;
    };
    const mode = room ? '一起听' : '独听';
    const scope = !state.connected ? '正在重连' : state.scopeChanging ? '正在切换' :
      room && !this.private ? `${mode} · ${state.roomName}` : mode;
    text('header b', this.mode + ' · ' + scope);
    text('strong', this.private ? '已隐藏歌曲信息' : track?.title || (state.soloNeedsTakeover ? '请在主窗口接续' : '暂无播放'));
    text('.meta small', this.private ? '' : track?.artist || '');
    text('[role=status]', this.failure || notice || (room && !this.private ? `${state.members.length} 人在线 · ${state.votes.length}/${state.threshold} 票` : ''));
    this.drawCover(track);
    const duration = Number(track?.duration) || 0;
    const elapsed = Math.max(0, Math.min(duration, state.outputElapsed ?? state.elapsed ?? 0));
    const progress = this.root.querySelector('progress');
    progress.value = duration ? elapsed / duration : 0;
    text('.time small:first-child', track ? formatTime(elapsed) : '');
    text('.time small:last-child', track && duration ? formatTime(duration) : '');
    this.label('play', control.label);
    const symbol = control.showPause ? 'pause' : 'play';
    if (this.buttons.play.dataset.symbol !== symbol) {
      this.buttons.play.innerHTML = this.icon(symbol);
      this.buttons.play.dataset.symbol = symbol;
    }
    this.label('next', room ? voted ? '已投票切歌' : '投票切歌' : '下一首');
    this.label('like', liked ? '取消收藏' : '收藏');
    this.buttons.like.hidden = this.private;
    this.buttons.like.setAttribute('aria-pressed', String(liked));
    this.buttons.local.hidden = !room;
    this.buttons.previous.hidden = room;
    const local = state.localRoomPaused ? '跟回房间' : '仅暂停本机';
    this.label('local', local);
    text('[data-command=local]', local);
    for (const action of Object.keys(this.commands)) {
      this.buttons[action].disabled = this.busy.size > 0 || !this.allowed(snapshot,action);
    }
  }
}
