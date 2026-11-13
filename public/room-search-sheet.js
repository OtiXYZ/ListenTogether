import { dismissDialog } from './dialog-slide.js';

export function attachRoomSearchSheet(dialog) {
  const grip = dialog.querySelector('.room-search-grip');
  const viewport = window.visualViewport;
  const controller = new AbortController();
  const options = { signal: controller.signal };
  let minimum = 0;
  let maximum = 0;
  let height = 0;
  let gesture = null;
  let suppressClick = false;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

  const results = () => dialog.querySelector('.song-search-panel:not([hidden]) .search-results');
  const isExpanded = () => height === maximum;
  const isOpen = () => dialog.classList.contains('dialog-slide-visible');

  function resizeSheet(next, settle = false) {
    height = Math.max(minimum, Math.min(maximum, next));
    const expanded = isExpanded();
    const animate = settle && !reducedMotion.matches
      && Math.abs(dialog.getBoundingClientRect().height - height) > 1;
    dialog.classList.toggle('room-search-settling', animate);
    dialog.classList.toggle('room-search-expanded', expanded && !animate);
    dialog.style.setProperty('--room-search-height', `${height}px`);
    grip.setAttribute('aria-expanded', String(expanded));
    grip.setAttribute('aria-label', expanded ? '收起搜索面板' : '展开搜索面板');
  }

  function resizeViewport() {
    const visibleHeight = viewport?.scale === 1 ? viewport.height : innerHeight;
    const bottom = viewport?.scale === 1 ? Math.max(0, innerHeight - visibleHeight - viewport.offsetTop) : 0;
    const fraction = maximum > minimum ? (height - minimum) / (maximum - minimum) : 0;
    const compact = visibleHeight < 455;
    const roomy = visibleHeight >= 700;
    dialog.classList.toggle('room-search-short', compact);
    dialog.classList.toggle('room-search-roomy', roomy);
    dialog.style.setProperty('--room-search-bottom', `${bottom}px`);
    const safeBottom = parseFloat(getComputedStyle(dialog).paddingBottom) || 0;
    const minimumContentHeight = roomy ? 400 : (compact ? 240 : 312);
    maximum = Math.round(visibleHeight * .82);
    minimum = Math.min(maximum, Math.round(Math.max(visibleHeight * .5, minimumContentHeight + safeBottom)));
    resizeSheet(minimum + fraction * (maximum - minimum));
  }

  dialog.addEventListener('transitionend', event => {
    if (event.target !== dialog || event.propertyName !== 'height') return;
    dialog.classList.remove('room-search-settling');
    dialog.classList.toggle('room-search-expanded', isExpanded());
  }, options);

  grip.addEventListener('click', () => {
    const list = results();
    if (isExpanded() && list) list.scrollTop = 0;
    resizeSheet(isExpanded() ? minimum : maximum, true);
  }, options);

  function startGesture(id, target, x, y, mouse = false) {
    if (!isOpen() || target.closest('input, textarea, select, audio, [contenteditable]')) return;
    const fromGrip = grip.contains(target);
    if (mouse && !fromGrip) return;
    if (dialog.classList.contains('room-search-expanded') && target.closest('.search-results')) return;
    gesture = { id, x, y, fromGrip, dragging: false, startedExpanded: isExpanded() };
  }

  function moveGesture(id, x, y, startDrag) {
    if (gesture?.id !== id || !isOpen()) return;
    let delta = gesture.y - y;
    if (!gesture.dragging) {
      if (Math.abs(delta) < 6 || Math.abs(delta) < Math.abs(gesture.x - x)) return;
      gesture.dragging = true;
      suppressClick = true;
      startDrag?.();
      if (dialog.classList.contains('room-search-settling')) resizeSheet(dialog.getBoundingClientRect().height);
    }
    gesture.y = y;
    const list = results();
    if (delta < 0 && list?.scrollTop > 0) {
      const scroll = Math.min(-delta, list.scrollTop);
      list.scrollTop -= gesture.fromGrip ? list.scrollTop : scroll;
      if (!gesture.fromGrip) delta += scroll;
    }
    const before = height;
    resizeSheet(height + delta);
    // Give the list the part of this same swipe that exceeds the sheet's travel.
    const remaining = delta - (height - before);
    if (remaining > 0 && list) list.scrollTop += remaining;
    return true;
  }

  function endGesture(id) {
    if (gesture?.id !== id) return;
    const { dragging, startedExpanded } = gesture;
    gesture = null;
    if (!dragging || !isOpen() || height === minimum || isExpanded()) return;
    const threshold = minimum + (maximum - minimum) * (startedExpanded ? .66 : .34);
    resizeSheet(height >= threshold ? maximum : minimum, true);
  }

  dialog.addEventListener('pointerdown', event => {
    suppressClick = false;
    if (event.pointerType !== 'touch' && event.isPrimary && event.button === 0) {
      startGesture(event.pointerId, event.target, event.clientX, event.clientY, event.pointerType === 'mouse');
    }
  }, options);
  dialog.addEventListener('pointermove', event => {
    if (event.pointerType !== 'touch') moveGesture(event.pointerId, event.clientX, event.clientY, () => dialog.setPointerCapture(event.pointerId));
  }, options);
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    dialog.addEventListener(type, event => { if (event.pointerType !== 'touch') endGesture(event.pointerId); }, options);
  }

  dialog.addEventListener('touchstart', event => {
    suppressClick = false;
    if (event.touches.length !== 1) return;
    const touch = event.changedTouches[0];
    startGesture(touch.identifier, event.target, touch.clientX, touch.clientY);
  }, { ...options, passive: true });
  dialog.addEventListener('touchmove', event => {
    if (event.touches.length !== 1) return;
    const touch = event.changedTouches[0];
    if (moveGesture(touch.identifier, touch.clientX, touch.clientY) && event.cancelable) event.preventDefault();
  }, { ...options, passive: false });
  for (const type of ['touchend', 'touchcancel']) {
    dialog.addEventListener(type, event => {
      for (const touch of event.changedTouches) endGesture(touch.identifier);
    }, options);
  }
  dialog.addEventListener('click', event => {
    if (!suppressClick || event.detail === 0) return;
    suppressClick = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, { ...options, capture: true });

  dialog.addEventListener('keydown', event => {
    if (event.key === 'Escape' && event.target instanceof HTMLInputElement) {
      event.preventDefault();
      void dismissDialog(dialog);
    }
  }, options);

  viewport?.addEventListener('resize', resizeViewport, options);
  viewport?.addEventListener('scroll', resizeViewport, options);
  window.addEventListener('resize', resizeViewport, options);
  resizeViewport();

  return () => {
    controller.abort();
    dialog.classList.remove('room-search-sheet', 'room-search-expanded', 'room-search-settling', 'room-search-short', 'room-search-roomy');
    dialog.style.removeProperty('--room-search-height');
    dialog.style.removeProperty('--room-search-bottom');
  };
}
