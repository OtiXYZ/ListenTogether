const storageKey = 'tongpin-theme';
const defaultTheme = 'green';

export const themes = [
  { id: 'green', name: '薄荷绿' },
  { id: 'blue', name: '雾蓝' },
  { id: 'pink', name: '浅粉' },
  { id: 'yellow', name: '奶油黄' },
  { id: 'night', name: '夜间' },
];

function applyTheme(value) {
  const theme = themes.some(({ id }) => id === value) ? value : defaultTheme;
  const root = document.documentElement;
  root.dataset.theme = theme;
  const canvas = getComputedStyle(root).getPropertyValue('--theme-canvas').trim();
  if (canvas) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', canvas);
  return theme;
}

export function initializeTheme(onStorageChange) {
  let savedTheme;
  try { savedTheme = window.localStorage.getItem(storageKey); }
  catch { /* Use the default when storage is unavailable. */ }
  applyTheme(savedTheme);

  window.addEventListener('storage', event => {
    if (event.key !== storageKey && event.key !== null) return;
    let nextTheme;
    try {
      const storage = window.localStorage;
      if (event.storageArea !== storage) return;
      nextTheme = storage.getItem(storageKey);
    } catch { return; }
    const theme = applyTheme(nextTheme);
    onStorageChange?.(theme);
  });
}

export function setTheme(value) {
  const theme = applyTheme(value);
  try { window.localStorage.setItem(storageKey, theme); }
  catch { /* The theme still applies to this page. */ }
}
