import { settingsSwitch } from './mobile-shell.js';
import { appPath } from './app-path.js';
import { openSlidingDialog, dismissDialog } from './dialog-slide.js';
import { desktopTimeline, desktopLine } from './desktop-lyrics-clock.js';

const local = location.protocol === 'http:' && location.hostname === '127.0.0.1';
const pipSupported = Boolean(window.documentPictureInPicture?.requestWindow);
export const desktopLyricsLabel = local ? '桌面歌词' : pipSupported ? '歌词画中画' : '';
const endpoint = appPath('/api/desktop-lyrics');
const defaults = { pinned: true, locked: false, pass: false, bilingual: true, highlight: true, size: 34, color: '#8de9ff' };

async function send(token, frame) {
  const result = await fetch(endpoint, {
    method: 'POST', mode: 'same-origin', redirect: 'error', keepalive: Boolean(frame.close),
    headers: { 'Content-Type': 'application/json', 'X-Desktop-Lyrics': token },
    body: JSON.stringify(frame), signal: AbortSignal.timeout(4000),
  });
  if (!result.ok) throw new Error(result.status === 409 ? '另一页正在显示桌面歌词。' : '本机窗口未连接，请检查启动方式后重试。');
  return result.json();
}

function createPip(win) {
  const doc = win.document;
  doc.documentElement.lang = 'zh-CN';
  doc.title = '同频 · 桌面歌词';
  doc.head.innerHTML = `<style>
    body { margin:0; display:grid; place-content:center; min-height:100vh; background:#17222b; color:white;
      text-align:center; font:600 var(--size,32px)/1.38 system-ui,sans-serif; overflow-wrap:anywhere }
    main { padding:10px 18px } small { display:block; font-size:.68em; color:#d3e2ea; margin-top:5px }
    b { color:var(--highlight); font-weight:inherit }
  </style>`;
  doc.body.innerHTML = '<main><b></b><span></span><small></small></main>';
  return frame => {
    doc.body.style.setProperty('--highlight', frame.color);
    doc.body.style.setProperty('--size', frame.size + 'px');
    doc.querySelector('b').textContent = frame.text.slice(0, frame.highlight);
    doc.querySelector('span').textContent = frame.text.slice(frame.highlight);
    doc.querySelector('small').textContent = frame.translation;
  };
}

export class DesktopLyrics {
  constructor(page) {
    this.page = page;
    this.options = { ...defaults };
    page.onDesktopData = data => {
      if (this.session && this.eligible()) this.use(data);
    };
    window.addEventListener('pagehide', () => this.stop());
  }

  eligible() {
    const s = this.page.state;
    return !this.page.preview && s.solo && s.track && s.user && s.connected
      && !s.scopeChanging && !s.soloNeedsTakeover;
  }

  buildDialog() {
    const dialog = this.dialog = document.createElement('dialog');
    dialog.className = 'desktop-lyrics-dialog';
    dialog.setAttribute('aria-labelledby', 'desktop-lyrics-title');
    const toggle = (key, label) => settingsSwitch('desktop-lyrics-' + key, label, this.options[key]);
    dialog.innerHTML = `
      <header><h2 id="desktop-lyrics-title">${desktopLyricsLabel}</h2><button type="button" data-do="back" aria-label="返回播放器">完成</button></header>
      <div class="desktop-lyrics-preview"><div><b></b><span></span></div><small></small></div>
      <p role="status"></p>
      <div class="desktop-lyrics-actions">
        <button class="button primary" data-do="native">开启透明悬浮窗</button>
        <button class="button outline" data-do="pip">开启画中画</button>
        <button class="button outline" data-do="recover">恢复鼠标并解锁</button>
        <button class="button outline" data-do="stop">关闭歌词</button>
      </div>
      <fieldset><legend>歌词样式</legend>
        <label>字号 <input name="size" type="range" min="18" max="52" step="1"><output></output></label>
        <label>高亮色 <input name="color" type="color"></label>
        ${toggle('bilingual', '显示译文')}
        ${toggle('highlight', '逐字高亮')}
      </fieldset>
      <fieldset class="desktop-lyrics-native"><legend>macOS 悬浮窗</legend>
        ${toggle('pinned', '始终置顶')}
        ${toggle('locked', '锁定位置')}
        ${toggle('pass', '鼠标穿透')}
      </fieldset>
      <p class="desktop-lyrics-help"></p>`;
    document.body.append(dialog);
    this.$ = selector => dialog.querySelector(selector);
    for (const field of dialog.querySelectorAll('.ms-settings-switch input')) {
      field.name = field.id.slice('desktop-lyrics-'.length);
    }
    this.help = (local
      ? '透明悬浮窗需要 macOS 本机服务启用 --desktop-lyrics。拖动窗口调整位置，穿透后从这里恢复。'
      : '透明和鼠标穿透需要 macOS 本机版，请从启用桌面歌词的本机服务打开同频。')
      + (pipSupported ? ' 画中画由浏览器置顶，背景不透明。' : ' 当前浏览器不支持文档画中画。')
      + ' 只有行时间时按字数估算进度。';
    dialog.addEventListener('click', event => {
      const action = event.target.closest('[data-do]')?.dataset.do;
      if (action === 'back') void dismissDialog(dialog);
      if (action === 'native' || action === 'pip') void this.start(action);
      if (action === 'stop') this.stop();
      if (action === 'recover') {
        this.options.locked = this.options.pass = false;
        this.sync();
        this.tick();
      }
    });
    dialog.addEventListener('input', ({ target }) => {
      const key = target.name;
      if (!Object.hasOwn(defaults, key)) return;
      this.options[key] = target.type === 'checkbox' ? target.checked : key === 'size' ? target.valueAsNumber : target.value;
      if (key === 'pass' && target.checked) this.options.locked = true;
      if (key === 'locked' && !target.checked) this.options.pass = false;
      this.sync();
      this.tick();
    });
  }

  open() {
    if (!this.dialog) this.buildDialog();
    this.sync();
    openSlidingDialog(this.dialog, 'up');
    this.tick();
  }

  sync(message) {
    const native = this.session?.mode === 'native';
    this.$('[role=status]').textContent = message || (native
      ? (this.options.pass ? '鼠标已穿透，可随时在这里恢复。' : '透明悬浮窗已连接')
      : this.session ? '画中画已开启' : '独听时跟随本机进度，切到房间自动关闭。');
    this.$('[data-do=native]').hidden = Boolean(this.session) || !local;
    this.$('[data-do=pip]').hidden = Boolean(this.session) || !pipSupported;
    this.$('[data-do=recover]').hidden = !native;
    this.$('[data-do=stop]').hidden = !this.session;
    this.$('.desktop-lyrics-native').hidden = !native;
    this.$('.desktop-lyrics-help').textContent = native
      ? '拖动悬浮窗可调整位置，鼠标穿透后从这里解锁。'
      : this.session ? '画中画由浏览器置顶，背景不透明。' : this.help;
    for (const field of this.dialog.querySelectorAll('input')) {
      if (field.type === 'checkbox') field.checked = this.options[field.name];
      else field.value = this.options[field.name];
    }
    this.$('output').textContent = this.options.size + ' px';
  }

  async start(mode) {
    if (!this.eligible()) return this.sync('请在本机独听连接恢复后再开启。');
    if (this.session) return;
    const session = this.session = { mode };
    this.sync('正在连接…');
    try {
      if (mode === 'pip') {
        session.window = await window.documentPictureInPicture.requestWindow({ width: 640, height: 150 });
        if (this.session !== session) return session.window.close();
        session.render = createPip(session.window);
        session.window.addEventListener('pagehide', () => {
          if (this.session === session) this.stop('画中画已关闭。');
        });
      } else {
        session.token = (await send('open', {})).token;
        if (!/^[a-f0-9]{64}$/.test(session.token)) throw Error('本机配对失败。');
        if (this.session !== session) return void send(session.token, { close: true }).catch(() => {});
      }
      this.sync();
      this.update();
      if (this.session !== session) return;
      this.timer = setInterval(() => this.tick(), 80);
      this.audio = this.page.getAudio?.();
      this.onTime = () => this.tick();
      this.audio?.addEventListener('timeupdate', this.onTime);
    } catch (error) {
      if (this.session === session) this.stop(mode === 'pip' ? '画中画未打开，请在支持的浏览器中重试。' : error.message);
    }
  }

  stop(message = '桌面歌词已关闭。') {
    const session = this.session;
    this.session = null;
    clearInterval(this.timer);
    this.audio?.removeEventListener('timeupdate', this.onTime);
    this.audio = null;
    this.controller?.abort();
    this.trackId = this.data = this.timeline = null;
    this.options.locked = this.options.pass = false;
    session?.window?.close();
    if (session?.token) void send(session.token, { close: true }).catch(() => {});
    if (this.dialog) {
      this.sync(message);
      this.previewKey = null;
      this.preview({ text: '同频 · 桌面歌词', translation: '', highlight: 0 });
      if (!this.eligible() && this.dialog.open) this.dialog.close();
    }
  }

  use(data) {
    this.controller?.abort();
    this.data = data;
    this.timeline = desktopTimeline(data);
    this.trackId = this.page.state.track.id;
    this.tick();
  }

  update() {
    if (!this.session) return;
    if (!this.eligible()) return this.stop();
    const page = this.page;
    const { track } = page.state;
    if (track.platform === 'local') {
      if (this.trackId !== track.id || this.data?.lrc !== page.state.localLyrics?.lrc) this.use(page.state.localLyrics);
      return;
    }
    const cached = page.cache.get(track.id);
    if (cached && cached !== this.data) return this.use(cached);
    if (track.id === this.trackId) return;
    this.controller?.abort();
    this.trackId = track.id;
    this.data = null;
    this.timeline = { lines: [], message: '正在加载歌词…' };
    this.tick();

    const { signal } = this.controller = new AbortController();
    page.fetchLyrics(track.id, signal).then(data => {
      if (signal.aborted || !this.eligible() || page.state.track.id !== track.id) return;
      page.cache.set(track.id, data);
      if (page.cache.size > 30) page.cache.delete(page.cache.keys().next().value);
      this.use(data);
    }).catch(() => {
      if (!signal.aborted) this.timeline = { lines: [], message: '歌词加载失败，请在播放器重试' };
    });
  }

  preview(frame) {
    const preview = this.$('.desktop-lyrics-preview');
    preview.style.fontSize = this.options.size + 'px';
    preview.querySelector('b').style.color = this.options.color;
    preview.querySelector('b').textContent = frame.text.slice(0, frame.highlight);
    preview.querySelector('span').textContent = frame.text.slice(frame.highlight);
    preview.querySelector('small').textContent = frame.translation;
  }

  tick() {
    if (!this.eligible()) return this.stop();
    const page = this.page;
    const { track, localAudio } = page.state;
    if (!this.session && this.dialog?.open) {
      const data = page.state.localLyrics || page.cache.get(track.id);
      if (data && (this.trackId !== track.id || this.data !== data)) return this.use(data);
    }
    const cursor = page.playbackPresentation();
    const audio = page.getAudio?.();
    const elapsed = cursor.following && localAudio && audio?.readyState >= 1 && !audio.seeking && !audio.error
      ? audio.currentTime : cursor.elapsed;
    const time = page.lyricTime(elapsed);
    const line = this.trackId === track.id && this.timeline && cursor.observed
      ? desktopLine(this.timeline, time, track.duration, this.options)
      : { text: track.title || '同频', translation: '', highlight: 0 };
    const { color, size, locked, pass, pinned } = this.options;
    const frame = { ...line, color, size, locked, pass, pinned };
    const session = this.session;
    const key = JSON.stringify(frame);
    if (this.dialog?.open && this.previewKey !== key) {
      this.preview(frame);
      this.previewKey = key;
    }
    if (!session) return;
    if (key === session.last && Date.now() - session.sentAt < 1600) return;
    if (session.render) session.render(frame);
    else if (session.token && !session.pending) {
      session.pending = true;
      send(session.token, frame).then(result => {
        session.pending = false;
        if (this.session === session && typeof result.locked === 'boolean') {
          this.options.locked = result.locked;
          this.sync();
        }
      }).catch(() => {
        if (this.session === session) this.stop('悬浮窗已断开，可重新开启。');
      });
    } else return;
    session.last = key;
    session.sentAt = Date.now();
  }
}
