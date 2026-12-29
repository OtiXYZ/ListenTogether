import { applyAnimationRate } from './animation-performance.js';

const animationKey = 'tongpin-animation-rate';

export function setAnimationRate(value) {
  writeStorage(animationKey, applyAnimationRate(value));
}

const paletteKey = 'tongpin-theme';
const fontKey = 'tongpin-font';
const appearanceKey = 'tongpin-interface';
const defaultTheme = 'resonance';
let initialized = false;
let preferences = {};

export const appearanceChange = 'tongpin:appearance-change';
export const interfaceExperiments = [
  { id: 'progress-bar', label: '常规播放器进度条' },
  { id: 'home-layout', label: '封面卡片式首页', defaultEnabled: true },
  { id: 'queue-layout', label: '待播列表分组控制' },
  { id: 'mini-layout', label: '桌面迷你播放器居中控件' },
  { id: 'lyrics-layout', label: '桌面沉浸播放器居中布局' },
];

export const themes = [
  { id: 'resonance', name: '星律' },
  { id: 'green', name: '薄荷绿' },
  { id: 'blue', name: '雾蓝' },
  { id: 'pink', name: '浅粉' },
  { id: 'yellow', name: '奶油黄' },
  { id: 'night', name: '夜间' },
];

export const fonts = [
  { id: 'default', name: '系统字体' },
  { id: 'yuan-sc', name: 'YuanSC' },
  { id: 'xiaolai', name: '小赖字体' },
];

function applyFont(value) {
  const font = fonts.find(({ id }) => id === value) ?? fonts[0];
  document.documentElement.dataset.font = font.id;
  document.dispatchEvent(new Event(appearanceChange));
  return font.id;
}

function applyTheme(value) {
  const theme = themes.some(({ id }) => id === value) ? value : defaultTheme;
  const root = document.documentElement;
  root.dataset.theme = theme;
  const canvas = getComputedStyle(root).getPropertyValue('--theme-canvas').trim();
  if (canvas) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', canvas);
  document.dispatchEvent(new Event(appearanceChange));
  return theme;
}

function readStorage(key) {
  try { return window.localStorage.getItem(key); }
  catch { return null; }
}

function writeStorage(key, value) {
  try { window.localStorage.setItem(key, value); }
  catch { /* Keep the selection for this page when storage is unavailable. */ }
}

function readPreferences() {
  try { return JSON.parse(readStorage(appearanceKey)) || {}; }
  catch { return {}; }
}

function applyPreferences(value) {
  const root = document.documentElement;
  preferences = {};
  for (const { id, defaultEnabled = false } of interfaceExperiments) {
    preferences[id] = typeof value[id] === 'boolean' ? value[id] : defaultEnabled;
    root.toggleAttribute(`data-tongpin-${id}`, experimentEnabled(id));
  }
  document.dispatchEvent(new Event(appearanceChange));
}

export function initializeTheme() {
  if (initialized) return;
  initialized = true;
  applyAnimationRate(readStorage(animationKey));
  applyFont(readStorage(fontKey));
  applyTheme(readStorage(paletteKey));
  const saved = readPreferences();
  applyPreferences(saved);
  if (Object.hasOwn(saved, 'material')) {
    const { material, ...rest } = saved;
    writeStorage(appearanceKey, JSON.stringify(rest));
  }
  window.addEventListener('storage', event => {
    try { if (event.storageArea !== window.localStorage) return; }
    catch { return; }
    if (event.key === animationKey || event.key === null) applyAnimationRate(readStorage(animationKey));
    if (event.key === paletteKey || event.key === null) applyTheme(readStorage(paletteKey));
    if (event.key === fontKey || event.key === null) applyFont(readStorage(fontKey));
    if (event.key === appearanceKey || event.key === null) applyPreferences(readPreferences());
  });
}

export function setTheme(value) {
  writeStorage(paletteKey, applyTheme(value));
}

export function setFont(value) {
  writeStorage(fontKey, applyFont(value));
}

export function canUseAppearanceOptions() {
  return !document.documentElement.hasAttribute('data-tongpin-ios');
}

export function experimentEnabled(id) {
  return preferences[id] === true && canUseAppearanceOptions();
}

function savePreferences(value) {
  applyPreferences(value);
  writeStorage(appearanceKey, JSON.stringify(preferences));
}

export function setExperiment(id, enabled) {
  if (!canUseAppearanceOptions() || !interfaceExperiments.some(experiment => experiment.id === id)) return;
  savePreferences({ ...preferences, [id]: enabled === true });
}
