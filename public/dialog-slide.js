const configuredDialogs = new WeakSet();
const closingDialogs = new WeakMap();

export function openSlidingDialog(dialog, from) {
  if (dialog.open) return;
  if (!configuredDialogs.has(dialog)) {
    configuredDialogs.add(dialog);
    dialog.addEventListener('cancel', event => {
      if (event.defaultPrevented || !dialog.hasAttribute('data-dialog-slide')) return;
      event.preventDefault();
      void dismissDialog(dialog);
    });
    dialog.addEventListener('close', () => {
      if (dialog.open) return;
      clearSlide(dialog);
    });
  }
  closingDialogs.delete(dialog);
  dialog.dataset.dialogSlide = from;
  dialog.classList.remove('dialog-slide-visible', 'dialog-slide-closing');
  dialog.showModal();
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
