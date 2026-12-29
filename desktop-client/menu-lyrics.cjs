// Keep native menu bar typography. One unit is roughly a full-width character.
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const lengths = { min: 8, max: 32, default: 24 };
const validLength = value => Number.isInteger(value) && value >= lengths.min && value <= lengths.max;

// The player sends a UTF-16 offset into the original text. Retain those offsets
// when folding whitespace so emoji, joiners and repeated spaces stay in sync.
function measure(input) {
  const parts = [];
  let width = 0, space = false;
  for (const {segment, index} of graphemes.segment(input.slice(0,1024))) {
    if (/^[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069\s]+$/u.test(segment)) {
      space = parts.length > 0;
      continue;
    }
    if (space) {
      parts.push({text:' ', index:index-1, x:width});
      width += 8;
      space = false;
    }
    parts.push({text:segment, index, x:width});
    width += /^[a-z0-9 ,.':;!?-]$/i.test(segment) ? 8 : 15;
  }
  return {parts, width, text:parts.map(part => part.text).join('')};
}

function visibleText(line, screenWidth, offset, length) {
  const {parts,width} = line;
  const limit = Math.min(length * 15, Math.max(120, Math.floor(screenWidth * .32)));
  if (width <= limit) return line.text;
  // Keep the active word a little left of center, then pin the last window
  // to the end. Seeking backwards uses the same calculation without a timer.
  const active = parts.findLast(part => part.index < offset);
  const left = Math.min(width - limit + 15, (active?.x ?? 0) - limit * .45);
  let first = 0;
  while (parts[first].x < left) first++;
  if (parts[first].text === ' ') first++;
  let title = first ? '…' : '';
  const right = parts[first].x + limit - (first ? 15 : 0);
  for (let i = first; i < parts.length; i++) {
    if (width > right && parts[i+1].x > right - 15) return title.trimEnd() + '…';
    title += parts[i].text;
  }
  return title;
}

function caption(input, width, offset = 0, length = lengths.default) {
  return typeof input === 'string' ? visibleText(measure(input), width, offset, length) : '';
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
  let enabled = true, length = lengths.default;
  try {
    const saved = JSON.parse(fs.readFileSync(preference, 'utf8'));
    enabled = saved.enabled !== false;
    if (validLength(saved.length)) length = saved.length;
  } catch {}
  let item, last = '', current = '', line, offset = 0;

  function clear() {
    hover?.dismiss();
    item?.destroy();
    item = line = null;
    current = last = '';
    offset = 0;
  }

  function show(value, position = 0) {
    if (!enabled || typeof value !== 'string' || !value) return clear();
    const text = value.slice(0, 1024);
    const next = Number.isInteger(position) ? Math.min(text.length, Math.max(0,position)) : 0;
    const changed = current !== text;
    if (!changed && next === offset) return;
    if (changed) {
      current = text;
      line = measure(text);
    }
    offset = next;
    render();
    if (!hover && changed) item?.setToolTip(line.text);
  }

  function render() {
    if (!line) return;
    const title = visibleText(line, screen.getPrimaryDisplay().workArea.width, offset, length);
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
    last = title;
  }

  function setEnabled(value) {
    if (typeof value !== 'boolean' || enabled === value) return;
    enabled = value;
    if (!enabled) clear();
    save();
  }
  function setLength(value) {
    if (!validLength(value) || length === value) return;
    length = value;
    render();
    save();
  }
  function save() {
    try { fs.writeFileSync(preference,JSON.stringify({enabled,length}),{mode:0o600}); } catch {}
    onChange(enabled);
  }
  function resize() {
    hover?.dismiss();
    render();
  }
  screen.on('display-metrics-changed',resize);
  return {
    show, clear, setEnabled, setLength,
    get enabled(){return enabled;},
    get lengthSetting(){return {min:lengths.min, max:lengths.max, value:length};},
  };
}

module.exports={createMenuLyrics,createHover,caption};
