// Keep the last painted geometry. By the time WebView reports a resize, the
// media queries already describe the other orientation.
const tabHeader = ':is(.ms-page, .ms-profile-dialog) > .ms-header';
const pageBody = '.ms-main:not(.ms-room-page, .ms-room-info-page)';
const shellParts = [
  '.ms-tabs > button', '.ms-rail-brand', tabHeader,
  '.ms-room-header .ms-header > *', '.ms-room-tabs', '.ms-invite-banner',
  '.ms-room-local > button', '.ms-room-hero', '.ms-room-page > .ms-section-title', '.ms-room-queue',
  '.ms-room-info', pageBody,
  '.ms-mini', '.ms-queue-rail:not([inert])',
];
const playerParts = ['.lp-header', '.lp-art-wrap', '.lp-details', '.lp-lyric-pane'];

// Move the real controls as rigid objects. Only the panels which change
// their layout bounds get a width/height animation. Neither the panels nor
// their contents inherit a zoom or a non-uniform transform.
const scrollPanels = '.ms-main, .ms-room-info, .lp-lyric-pane, .ms-queue-rail, #ms-queue-sheet';
const panels = [
  '.ms-room-hero', '.ms-room-queue', '.ms-mini', '.ms-room-tabs', '.ms-room-page > .ms-section-title',
  scrollPanels, tabHeader, '.ms-room-header .ms-header > *', '.ms-room-local > button', '.ms-tabs > button', ...playerParts,
].join(', ');
const queueTitle = '.ms-room-page > .ms-section-title';
const mix = (a, b, t) => a + (b - a) * t;

function keepInView(centre, extent, viewport) {
  const limit = Math.max(0, (viewport - extent) / 2 - 12);
  return Math.max(-limit, Math.min(limit, centre));
}

function rotationFrames(start, end, before, after, node) {
  const turn = (before.angle - after.angle + 360) % 360;
  const angle = turn === 270 ? -90 : turn === 90 ? 90 : 0;
  const oldX = start.left + start.width / 2 - before.width / 2;
  const oldY = start.top + start.height / 2 - before.height / 2;
  const x = end.left + end.width / 2 - after.width / 2;
  const y = end.top + end.height / 2 - after.height / 2;
  const queue = node.matches('.ms-room-queue');
  const list = queue || node.matches(queueTitle);
  const card = node.matches('.ms-room-hero');
  // The tabs leave normal flow while rotating. Pin their sibling actions
  // independently so the missing tab row cannot displace them by its height.
  const panel = node.matches(panels);
  const nav = node.matches('.ms-tabs > *');
  const header = node.closest('.ms-room-header');
  const dock = node.matches('.ms-mini');
  const bar = node.matches('.lp-header');
  const tabs = node.matches('.ms-room-tabs');
  const action = node.matches('.ms-room-local > button');
  const details = node.matches('.lp-details');
  const shortSide = Math.min(before.width, before.height, after.width, after.height);
  const split = after.width > before.width;
  const compact = shortSide <= 720;
  const scroll = node.matches(scrollPanels);
  const content = node.matches(pageBody);
  const page = content || node.matches(tabHeader);
  const lyrics = node.matches('.lp-lyric-pane');
  const info = node.matches('.ms-room-info');
  return Array.from({ length: 17 }, (_, index) => {
    const t = index / 16;
    const arc = 4 * t * (1 - t);
    const degrees = angle * (1 - t);
    const radians = degrees * Math.PI / 180;
    const cos = Math.cos(radians);
    const sin = Math.sin(radians);
    const gap = shortSide * arc;
    const shift = list ? Math.min(.44 * gap, mix(before.queueHeight, after.queueHeight, t) * .68) : 0;
    let width = panel ? mix(start.width, end.width, t) : end.width;
    let height = panel ? mix(start.height, end.height, t) - (queue ? shift : 0) : end.height;
    let dx = mix(oldX, x, t) + (list ? .18 : card ? -.14 : lyrics ? .115 : 0) * gap;
    // The actions occupy a separate row in compact portrait. Make space
    // between the tab strip and the right edge until that row is available.
    const gutter = compact && tabs ? Math.min(width - 180, .26 * gap) : 0;
    width -= gutter;
    dx -= gutter / 2;
    const lift = info ? .39 * gap : shift;
    if (info) height = Math.max(84, height - lift);
    let dy = mix(oldY, y, t) + (queue || info ? lift / 2 : lift);
    if (compact && action) dy += .055 * gap;
    if (details) {
      // The transport sits at the bottom of the track details. Anchor that
      // edge when the compact player changes the number of control rows.
      dy += (height - end.height) / 2;
      height = end.height;
    }
    const cx = dx * cos - dy * sin;
    const cy = dx * sin + dy * cos;
    let tx = cx, ty = cy;
    const absSin = Math.abs(sin);
    // At intermediate angles the projected rectangle can exceed the short
    // edge. Reflow the scrollport, keeping icons and type at native size.
    // A page title stays attached to its scrolling content throughout the
    // turn. Use their combined bounds when fitting the visible rectangle.
    const titleBar = page ? mix(before.barHeight, after.barHeight, t) : 0;
    const body = page ? mix(before.bodyHeight, after.bodyHeight, t) : 0;
    if (page) height = titleBar + body;
    if (arc && (bar || scroll || page || dock || card)) {
      const margin = Math.max(38, (page ? 130 : lyrics ? 268 : 34) * arc);
      const roomX = after.width - margin, roomY = after.height - margin;
      if (scroll || page) {
        const overflowX = Math.max(0, width * cos + height * absSin - roomX);
        width -= Math.min(overflowX * cos, Math.max(0, width - 360));
        if (absSin > .001) height -= Math.max(0, width * cos + height * absSin - roomX) / absSin;
        const overflowY = Math.max(0, width * absSin + height * cos - roomY);
        width -= Math.min(overflowY * absSin, Math.max(0, width - 360));
        if (cos > .001) height -= Math.max(0, width * absSin + height * cos - roomY) / cos;
      } else {
        // These rows have a flexible centre between the actions.
        if (cos > .001) width = Math.min(width, (roomX - height * absSin) / cos);
        if (absSin > .001) width = Math.min(width, (roomY - height * cos) / absSin);
      }
    }
    if (page) {
      const delta = content ? -titleBar / 2 : body / 2;
      const offset = content ? titleBar / 2 : (titleBar - height) / 2;
      const centreX = cx - delta * sin;
      const centreY = cy + delta * cos;
      tx = keepInView(centreX, width * cos + height * absSin, after.width) - offset * sin;
      ty = keepInView(centreY, height * cos + width * absSin, after.height) + offset * cos;
      height = content ? height - titleBar : titleBar;
    } else if (nav) {
      // Carry the buttons as a group. The brand and labels keep the same
      // baseline, even when the compact bottom bar turns into a side rail.
      const a = before.rail, b = after.rail;
      const railX = mix(a.x, b.x, t);
      const railY = mix(a.y, b.y, t);
      const inX = railX * cos - railY * sin;
      const inY = railX * sin + railY * cos;
      const w = mix(a.width, b.width, t);
      const h = mix(a.height, b.height, t);
      const halfWidth = w * cos + h * Math.abs(sin);
      const halfHeight = h * cos + w * Math.abs(sin);
      const edgeX = Math.max(0, (after.width - halfWidth) / 2 - 8);
      const edgeY = Math.max(0, (after.height - halfHeight) / 2 - 8);
      const corner = Math.sign(angle) * (split ? -1 : 1);
      const route = 1 - (1 - arc) ** 3;
      tx += (-edgeX - inX) * route;
      ty += (corner * edgeY - inY) * route;
      tx = keepInView(tx, width * cos + height * Math.abs(sin), after.width);
      ty = keepInView(ty, height * cos + width * Math.abs(sin), after.height);
    } else if (header) {
      // Align the title, tabs and actions in the same rotating reference frame.
      tx = keepInView(cx * (1 - .23 * arc), width * cos + height * Math.abs(sin), after.width);
      ty = keepInView(cy * (1 - .28 * arc), height * cos + width * Math.abs(sin), after.height);
    } else if (panel) {
      if (card || list) {
        tx *= 1 - .21 * arc;
        ty *= 1 - .18 * arc;
      }
      // The heading and the scroll view share an edge. Constrain the pair
      // together so the search action never swings beyond the right edge.
      const title = list ? mix(before.titleHeight, after.titleHeight, t) : 0;
      const rows = list ? mix(before.queueHeight, after.queueHeight, t) - shift : 0;
      let extent = height;
      let offset = 0;
      if (list) {
        const fitX = absSin ? (after.width - 36 - width * cos) / absSin : Infinity;
        const fitY = cos > .001 ? (after.height - 36 - width * absSin) / cos : Infinity;
        // While the columns pass each other, shorten only the scrollport.
        // Keep its leading row against the title and clear of the player.
        const visibleRows = Math.max(84, rows - .10 * gap);
        extent = Math.max(title, Math.min(title + visibleRows, fitX, fitY));
        offset = queue ? title + (rows - extent) / 2 : -rows / 2;
        if (queue) height = extent - title;
      }
      const inset = queue ? title / 2 : (height - extent) / 2;
      tx = keepInView(tx + offset * sin, width * cos + extent * absSin, after.width) - inset * sin;
      ty = keepInView(ty - offset * cos, extent * cos + width * absSin, after.height) + inset * cos;
    }
    // Do not introduce a margin on the first or last frame.
    if (!arc) { tx = cx; ty = cy; }
    const left = tx - x;
    const top = ty - y;
    if (!panel) return {
      transformOrigin: 'center',
      transform: `translate(${left}px, ${top}px) rotate(${degrees}deg)`,
    };

    // Pin each surface outside the grid while its edges move, so expanding
    // the card can't push the destination column or resize the track icons.
    return {
      position: 'fixed', inset: 'auto', margin: '0', boxSizing: 'border-box',
      left: end.left + 'px', top: end.top + 'px', width: width + 'px', height: height + 'px',
      maxHeight: 'none', maxWidth: 'none', gridArea: 'auto', minWidth: '0', minHeight: '0',
      transform: `translate(${left + (end.width - width) / 2}px, ${top + (end.height - height) / 2}px) rotate(${degrees}deg)`,
    };
  });
}

function viewport() {
  return { width: innerWidth, height: innerHeight, angle: screen.orientation?.angle ?? window.orientation ?? 0 };
}

function measure(shell) {
  const modal = Array.from(document.querySelectorAll('dialog[open]')).at(-1);
  const queueSheet = modal?.matches('#ms-queue-sheet:not([data-player-queue])');
  const scope = modal && !queueSheet ? modal : shell;
  let parts = shellParts;
  if (queueSheet) parts = [...shellParts, ':scope'];
  else if (modal?.matches('.ms-profile-dialog')) parts = [tabHeader, pageBody];
  else if (modal?.matches('.lyrics-page')) parts = playerParts;
  else if (modal) parts = [':scope'];
  const boxes = new Map();
  for (const selector of parts) {
    const nodes = selector === ':scope' ? [modal] : scope.querySelectorAll(selector);
    nodes.forEach((node, index) => {
      if (node.closest('.ms-page-snapshot')) return;
      const rect = node.getBoundingClientRect();
      if (!rect.width || !rect.height || getComputedStyle(node).visibility === 'hidden') return;
      // The queue changes between a side rail and a bottom sheet at 980dp.
      const key = node.matches('#ms-queue-sheet, .ms-queue-rail') ? 'queue-panel' : selector + (index || '');
      boxes.set(key, { node, rect });
    });
  }
  const rail = Array.from(boxes.values()).filter(item => item.node.matches('.ms-tabs > *')).map(item => item.rect);
  const left = Math.min(...rail.map(r => r.left));
  const right = Math.max(...rail.map(r => r.right));
  const top = Math.min(...rail.map(r => r.top));
  const bottom = Math.max(...rail.map(r => r.bottom));
  const bounds = rail.length ? { x: (left + right - innerWidth) / 2, y: (top + bottom - innerHeight) / 2,
    width: right - left, height: bottom - top } : { x: 0, y: 0, width: 0, height: 0 };
  return { ...viewport(), boxes, rail: bounds,
    barHeight: boxes.get(tabHeader)?.rect.height ?? 0,
    bodyHeight: boxes.get(pageBody)?.rect.height ?? 0,
    titleHeight: boxes.get(queueTitle)?.rect.height ?? 0,
    queueHeight: boxes.get('.ms-room-queue')?.rect.height ?? 0 };
}

export function watchTabletRotation(shell) {
  if (!document.documentElement.hasAttribute('data-tongpin-android')
      || Math.min(screen.width, screen.height) < 600 || !window.ResizeObserver
      || !Element.prototype.animate) return;

  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let previous;
  let running = [];
  function stop() {
    for (const animation of running) animation.cancel();
    running = [];
    shell.removeAttribute('data-rotating');
  }

  function layout() {
    const size = viewport();
    const turned = previous && (size.width > size.height) !== (previous.width > previous.height)
      && Math.abs(size.width - previous.width) > 60 && Math.abs(size.height - previous.height) > 60;
    if (running.length && !turned) return;
    if (running.length) stop();
    const before = previous;
    previous = measure(shell);
    // Insets can be dispatched with the new display angle one frame before
    // the viewport changes. Don't overwrite the old frame's orientation.
    if (before && !turned && before.width === size.width) {
      if (before.angle !== size.angle && before.height === size.height) {
        previous = before;
        return;
      }
      previous.angle = before.angle;
    }
    if (!turned || reduced.matches || document.hidden || Math.min(size.width, size.height) < 500) return;

    // Measure the entire destination before writing a single transform. Keep
    // the real controls, scroll containers and playback state in place.
    const animations = [];
    const timing = { delay: 145, duration: 615, easing: 'cubic-bezier(.22,.68,.24,1)', fill: 'backwards' };
    for (const [key, { node, rect }] of previous.boxes) {
      const old = before.boxes.get(key);
      if (!old) {
        animations.push(node.animate([{ opacity: 0 }, { opacity: 1 }], timing));
        continue;
      }
      const frames = rotationFrames(old.rect, rect, before, previous, node);
      animations.push(node.animate(frames, timing));
    }
    if (!animations.length) return;
    running = animations;
    shell.setAttribute('data-rotating', '');
    const done = () => {
      if (running !== animations) return;
      stop();
      previous = measure(shell);
    };
    Promise.all(animations.map(animation => animation.finished)).then(done, done);
  }

  // ResizeObserver runs before paint. Also refresh the cached boxes when a tab
  // replaces the page without changing the outer size.
  const observer = new ResizeObserver(layout);
  const page = shell.querySelector('.ms-page');
  const content = new MutationObserver(() => {
    observer.disconnect();
    for (const node of [shell, ...page.children]) observer.observe(node);
    // Library links slide the incoming page from a full viewport away.
    // Cache its resting bounds, not the transient offscreen position.
    for (const motion of page.getAnimations()) {
      motion.finished.then(layout, layout);
    }
  });
  content.observe(page, { childList: true });
  // Dialogs enter the top layer independently of tab updates.
  const dialogs = new MutationObserver(layout);
  dialogs.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['open'] });
  // A dialog may still be sliding up when its open attribute is set.
  // Cache the settled controls once its entrance completes.
  const settled = event => {
    if (event.target.matches('dialog[open]')) layout();
  };
  document.addEventListener('animationend', settled);
  document.addEventListener('transitionend', settled);
  observer.observe(shell);
  reduced.addEventListener('change', stop);
  return () => {
    content.disconnect();
    dialogs.disconnect();
    document.removeEventListener('animationend', settled);
    document.removeEventListener('transitionend', settled);
    observer.disconnect();
    reduced.removeEventListener('change', stop);
    stop();
  };
}
