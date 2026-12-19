import { appearanceChange, appearanceRetry, canUseAppearanceOptions, initializeTheme, selectedAppearance } from './theme.js';

initializeTheme();

if (canUseAppearanceOptions()) {
  const root = document.documentElement;
  let wanted = false;
  let request = 0;
  let resources;
  let bundle;
  let bundleAttempts = 0;
  let styleAttempts = 0;
  let mounted;

  // A response can stay open without firing load or error. Keep the classic
  // UI usable and offer the existing explicit retry even on a stalled request.
  function withDeadline(pending) {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Glass resource timed out')), 8000);
    });
    return Promise.race([pending, timeout]).finally(() => clearTimeout(timer));
  }

  function loadStylesheet(name) {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    const url = new URL(name, import.meta.url);
    if (styleAttempts) url.searchParams.set('retry', styleAttempts);
    link.href = url.href;
    link.media = 'not all';
    const ready = new Promise((resolve, reject) => {
      link.addEventListener('load', resolve, { once: true });
      link.addEventListener('error', reject, { once: true });
    });
    document.head.append(link);
    return { link, ready };
  }

  function loadBundle() {
    if (bundle) return bundle;
    const url = new URL('./liquid-glass.bundle.js', import.meta.url);
    if (bundleAttempts) url.searchParams.set('retry', bundleAttempts);
    // A timed-out import can still finish. Only the raced promise may clear
    // this cache so a late rejection cannot invalidate a successful retry.
    bundle = withDeadline(import(url.href)).catch(error => {
      bundle = undefined;
      bundleAttempts++;
      throw error;
    });
    return bundle;
  }

  function loadResources() {
    if (resources) return resources;
    const sheets = ['./liquid-glass.utilities.css', './liquid-glass-ui.css'].map(loadStylesheet);
    resources = Promise.all([loadBundle(), withDeadline(Promise.all(sheets.map(sheet => sheet.ready)))])
      .then(([glass]) => ({ glass, styles: sheets.map(sheet => sheet.link) }))
      .catch(error => {
        for (const sheet of sheets) sheet.link.remove();
        styleAttempts++;
        resources = undefined;
        throw error;
      });
    return resources;
  }

  function disableGlass() {
    if (!mounted) return;
    mounted.unmount?.();
    for (const style of mounted.styles) style.media = 'not all';
    root.removeAttribute('data-tongpin-glass');
    mounted = undefined;
  }

  async function enableGlass(ticket) {
    try {
      const { glass, styles } = await loadResources();
      if (ticket !== request) return;
      mounted = { styles };
      for (const style of styles) style.media = 'all';
      root.setAttribute('data-tongpin-glass', '');
      mounted.unmount = glass.mountTongpinGlass();
      root.removeAttribute('data-tongpin-glass-unavailable');
    } catch {
      if (ticket !== request) return;
      disableGlass();
      root.setAttribute('data-tongpin-glass-unavailable', '');
    }
  }

  function syncAppearance() {
    const next = selectedAppearance() === 'glass';
    if (next === wanted) return;
    wanted = next;
    request++;
    if (wanted) void enableGlass(request);
    else {
      disableGlass();
      root.removeAttribute('data-tongpin-glass-unavailable');
    }
  }

  document.addEventListener(appearanceChange, syncAppearance);
  document.addEventListener(appearanceRetry, () => {
    if (wanted && root.hasAttribute('data-tongpin-glass-unavailable')) void enableGlass(++request);
  });
  syncAppearance();
}
