import { motionEasing } from './animation-performance.js';

const configuredDialogs = new WeakSet();
const closingDialogs = new WeakMap();

export function openSlidingDialog(dialog, from, { immediate = false } = {}) {
  if (dialog.open) return;
  if (!configuredDialogs.has(dialog)) {
    configuredDialogs.add(dialog);
    dialog.addEventListener('cancel', event => {
      if (event.defaultPrevented || !dialog.hasAttribute('data-dialog-slide')) return;
      event.preventDefault();
      if (!backDialogCard(dialog)) void dismissDialog(dialog);
    });
    dialog.addEventListener('close', () => {
      if (dialog.open) return;
      cardParents.delete(dialog);
      clearSlide(dialog);
    });
  }
  closingDialogs.delete(dialog);
  dialog.dataset.dialogSlide = from;
  dialog.classList.remove('dialog-slide-visible', 'dialog-slide-closing');
  if (immediate) dialog.classList.add('dialog-slide-visible');
  dialog.showModal();
  if (immediate) return;
  // Resolve the offscreen position and clear backdrop before starting both transitions.
  dialog.getBoundingClientRect();
  dialog.classList.add('dialog-slide-visible');
}

export function clearSlide(dialog) {
  closingDialogs.delete(dialog);
  dialog.removeAttribute('data-dialog-slide');
  dialog.classList.remove('dialog-slide-visible', 'dialog-slide-closing');
}

export async function dismissDialog(dialog) {
  if (!dialog?.open) return;
  cardTransitions.get(dialog)?.();
  // Close the complete card stack for the X button, even across reused dialogs.
  for (let parent = cardParents.get(dialog); parent; parent = parent.previous) {
    if (parent.dialog === dialog || !parent.dialog.open) continue;
    parent.dialog.classList.remove('dialog-card-covered');
    parent.dialog.close();
  }
  if (closingDialogs.has(dialog)) return closingDialogs.get(dialog);
  if (!dialog.classList.contains('dialog-slide-visible')) {
    dialog.close();
    clearSlide(dialog);
    return;
  }
  if (document.activeElement?.matches('input') && dialog.contains(document.activeElement)) document.activeElement.blur();
  dialog.classList.add('dialog-slide-closing');
  dialog.classList.remove('dialog-slide-visible');
  const transitions = dialog.getAnimations?.().filter(animation =>
    animation.transitionProperty === 'transform' || animation.transitionProperty === 'opacity') || [];
  if (!transitions.length) {
    dialog.close();
    clearSlide(dialog);
    return;
  }
  const closing = Promise.allSettled(transitions.map(transition => transition.finished)).then(() => {
    if (closingDialogs.get(dialog) !== closing) return;
    if (dialog.open) dialog.close();
    clearSlide(dialog);
  });
  closingDialogs.set(dialog, closing);
  return closing;
}

const cardTransitions = new WeakMap();
const cardParents = new WeakMap();

export function backDialogCard(dialog, focusTarget) {
  const parent = cardParents.get(dialog);
  if (!parent) return false;
  switchDialogCard(dialog, parent.dialog, () => {
    if (dialog === parent.dialog) {
      dialog.dispatchEvent(new Event('card-leave'));
      dialog.replaceChildren(...parent.children);
      if (parent.previous) cardParents.set(dialog, parent.previous);
      else cardParents.delete(dialog);
    } else {
      cardParents.delete(dialog);
      dialog.close();
      parent.dialog.classList.remove('dialog-card-covered');
    }
    (focusTarget || parent.focus)?.focus({ preventScroll: true });
    parent.dialog.scrollTop = parent.scroll;
    parent.offsets.forEach((top, i) => { parent.dialog.children[i].scrollTop = top; });
  }, true);
  return true;
}

function pushCard(from, to, parent) {
  const header = to.querySelector('.dialog-header');
  if (!header) return;
  cardParents.set(to, parent);
  if (!configuredDialogs.has(to)) {
    to.addEventListener('close', () => cardParents.delete(to), { once: true });
  }
  if (from !== to) {
    from.classList.add('dialog-card-covered');
    to.addEventListener('close', () => from.classList.remove('dialog-card-covered'), { once: true });
  }
  const back = document.createElement('button');
  back.type = 'button';
  back.className = 'icon-button dialog-card-back';
  back.setAttribute('aria-label', '返回' + parent.title);
  back.addEventListener('click', () => backDialogCard(to));
  header.prepend(back);
  back.focus({ preventScroll: true });
}

function cardPage(dialog) {
  const page = document.createElement('div');
  page.className = 'dialog-card-page';
  const style = getComputedStyle(dialog);
  Object.assign(page.style, {
    width: dialog.clientWidth + 'px', height: dialog.clientHeight + 'px',
    display: style.display, flexDirection: style.flexDirection, overflow: style.overflow,
  });
  return page;
}

// One shared dialog can host multiple cards. Keep the original nodes for Back,
// including control values and listeners, and only animate an inert copy.
export function switchDialogCard(from, to, render, reverse = false) {
  cardTransitions.get(to)?.();
  if (!from?.open || from.classList.contains('dialog-card-covered')) {
    render(false);
    return;
  }
  cardTransitions.get(from)?.();
  const parent = {
    dialog: from, previous: cardParents.get(from),
    title: from.querySelector('.dialog-header h2')?.textContent || '',
    children: [...from.children], scroll: from.scrollTop,
    offsets: [...from.children].map(child => child.scrollTop),
    focus: from.contains(document.activeElement) ? document.activeElement : null,
  };
  const animate = typeof to.animate === 'function' && !matchMedia('(prefers-reduced-motion: reduce)').matches;
  const start = animate && from.getBoundingClientRect();
  const previous = animate && cardPage(from);
  if (animate) {
    previous.inert = true;
    previous.setAttribute('aria-hidden', 'true');
    for (const child of parent.children) previous.append(child.cloneNode(true));
    const selects = from.querySelectorAll('select');
    previous.querySelectorAll('select').forEach((select, i) => { select.selectedIndex = selects[i].selectedIndex; });
    for (const element of previous.querySelectorAll('[id]')) element.removeAttribute('id');
  }
  render(true);
  if (!to.open) return;
  if (!reverse && from.open) pushCard(from, to, parent);
  if (!animate) return;
  const nextScroll = to.scrollTop;
  const nextOffsets = [...to.children].map(child => child.scrollTop);
  const end = to.getBoundingClientRect();
  const next = cardPage(to);
  const track = document.createElement('div');
  track.className = 'dialog-card-track';
  const focus = to.contains(document.activeElement) ? document.activeElement : null;
  track.inert = true;
  next.append(...to.childNodes);
  if (reverse) track.append(next, previous);
  else track.append(previous, next);
  to.replaceChildren(track);
  to.classList.add('dialog-card-switching');
  previous.scrollTop = parent.scroll;
  parent.offsets.forEach((top, i) => { previous.children[i].scrollTop = top; });
  next.scrollTop = nextScroll;
  nextOffsets.forEach((top, i) => { next.children[i].scrollTop = top; });

  // Lay out both pages once. Reveal the changing bounds without reflowing
  // their text, and move one track so both edges always share a seam.
  const easing = motionEasing(360, 'cubic-bezier(.22,.72,.24,1)');
  const timing = { duration: 360, easing, fill: 'both' };
  const left = Math.min(start.left, end.left);
  const top = Math.min(start.top, end.top);
  const right = Math.max(start.right, end.right);
  const bottom = Math.max(start.bottom, end.bottom);
  const rect = [left, top, right - left, bottom - top];
  const properties = ['--card-left', '--card-top', '--card-width', '--card-height'];
  properties.forEach((name, i) => to.style.setProperty(name, rect[i] + 'px'));
  const radius = getComputedStyle(to).borderRadius;
  const mask = box => ({
    clipPath: `inset(${box.top - top}px ${right - box.right}px ${bottom - box.bottom}px ${box.left - left}px round ${radius})`,
  });
  const resize = to.animate([mask(start), mask(end)], timing);
  const seam = parseFloat(track.firstElementChild.style.width);
  const position = (box, second) => ({
    transform: `translate3d(${box.left - left - (second ? seam : 0)}px, ${box.top - top}px, 0)`,
  });
  const slide = track.animate([position(start, reverse), position(end, !reverse)], timing);
  const finish = () => {
    if (cardTransitions.get(to) !== finish) return;
    cardTransitions.delete(to);
    to.removeEventListener('close', finish);
    window.removeEventListener('resize', finish);
    resize.cancel();
    for (const name of properties) to.style.removeProperty(name);
    slide.cancel();
    to.classList.remove('dialog-card-switching');
    if (!to.contains(track)) return;
    to.replaceChildren(...next.childNodes);
    if (to.open) focus?.focus({ preventScroll: true });
    to.scrollTop = nextScroll;
    nextOffsets.forEach((top, i) => { to.children[i].scrollTop = top; });
  };
  cardTransitions.set(to, finish);
  to.addEventListener('close', finish);
  window.addEventListener('resize', finish);
  Promise.allSettled([resize.finished, slide.finished]).then(finish);
}
