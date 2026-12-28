// macOS draws the text using the current system menu bar font and contrast.
// Keep a bounded status item even on small displays with a camera cutout.
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
function caption(input, width) {
  if (typeof input !== 'string') return '';
  const clean = input.slice(0, 1024).replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069\s]+/gu, ' ').trim();
  const limit = Math.min(320, Math.max(112, Math.floor(width * .19)));
  let result = '', used = 0;
  for (const { segment } of graphemes.segment(clean)) {
    const size = /^[a-z0-9 ,.':;!?-]$/i.test(segment) ? 8 : 15;
    if (used + size > limit - 13) return result.trimEnd() + '…';
    result += segment;
    used += size;
  }
  return result;
}

// The cursor only needs tracking while crossing the menu bar/panel boundary.
// Keep the panel anchored during line changes so buttons never move under a press.
function createHover({screen, request, reveal}) {
  let dwell, watch, pending, panel, outsideSince;
  const inside = (p,b) => p.x >= b.x && p.x < b.x+b.width && p.y >= b.y && p.y < b.y+b.height;
  function dismiss() {
    clearTimeout(dwell);
    clearInterval(watch);
    dwell = watch = pending = outsideSince = null;
    const old = panel;
    panel = null;
    if (old && !old.isDestroyed()) old.destroy();
  }
  function enter(item) {
    if (dwell || watch) return;
    dwell = setTimeout(() => {
      dwell = null;
      if (item.isDestroyed()) return;
      const bounds = item.getBounds();
      if (!inside(screen.getCursorScreenPoint(), bounds)) return;
      const area = screen.getDisplayMatching(bounds).workArea;
      const width = Math.min(364,area.width), height = Math.min(188,area.height);
      const x = Math.round(bounds.x + (bounds.width-width)/2);
      pending = {
        width,height,x:Math.max(area.x,Math.min(x,area.x+area.width-width)),
        y:Math.min(area.y+area.height-height, Math.max(bounds.y+bounds.height,area.y)),
      };
      const deadline = Date.now()+3000;
      watch = setInterval(() => {
        if (item.isDestroyed() || (pending && Date.now()>deadline)) return dismiss();
        const p = screen.getCursorScreenPoint();
        const over = inside(p,item.getBounds()) || (panel && inside(p,panel.getBounds()));
        if (over) outsideSince = null;
        else if (!outsideSince) outsideSince = Date.now();
        else if (Date.now()-outsideSince >= 230) dismiss();
      },60);
      request();
    },420);
  }
  function attach(win) {
    if (!pending || panel) return win.destroy();
    panel = win;
    win.once('closed',()=>{ if (panel===win) dismiss(); });
    win.webContents.once('render-process-gone',()=>{ if (panel===win) dismiss(); });
    win.webContents.on('before-input-event',(_event,input)=>{
      if (panel===win && input.key==='Escape') dismiss();
    });
  }
  function ready() {
    if (!panel || !pending) return;
    pending=null;
    reveal(panel);
  }
  return {
    enter, dismiss, attach, ready,
    leave(){clearTimeout(dwell);dwell=null;},
    get bounds(){return panel ? null : pending;},
  };
}

function createMenuLyrics({hover, Tray, Menu, nativeImage, screen, restore, preference, onChange}) {
  const fs = require('node:fs');
  let enabled = true;
  try { enabled = JSON.parse(fs.readFileSync(preference, 'utf8')).enabled !== false; } catch {}
  let item, last = '', current = '';

  function clear() {
    hover?.dismiss();
    item?.destroy();
    item = null;
    current = last = '';
  }

  function show(value) {
    if (!enabled || typeof value !== 'string' || !value) return clear();
    if (current === value) return;
    current = value.slice(0, 1024);
    const title = caption(current, screen.getPrimaryDisplay().workArea.width);
    if (!title) return clear();
    if (!item) {
      item = new Tray(nativeImage.createEmpty());
      if (hover) {
        item.on('mouse-enter', () => hover.enter(item));
        item.on('mouse-leave', hover.leave);
      }
      item.on('click', () => { hover?.dismiss(); restore(); });
      item.on('right-click', () => {
        hover?.dismiss();
        item?.popUpContextMenu(Menu.buildFromTemplate([
          {label:'返回播放器', click:restore},
          {label:'隐藏菜单栏歌词', click:()=>setEnabled(false)},
        ]));
      });
    }
    if (last !== title) item.setTitle(title);
    if (!hover) item.setToolTip(current);
    last = title;
  }

  function setEnabled(value) {
    if (typeof value !== 'boolean' || enabled === value) return;
    enabled = value;
    if (!enabled) clear();
    try { fs.writeFileSync(preference,JSON.stringify({enabled}),{mode:0o600}); } catch {}
    onChange(enabled);
  }
  function resize() {
    hover?.dismiss();
    if (!current) return;
    const line = current;
    current = '';
    show(line);
  }
  screen.on('display-metrics-changed',resize);
  return {show,clear,setEnabled,get enabled(){return enabled;}};
}

module.exports={createMenuLyrics,createHover,caption};
