import { motionEasing } from './animation-performance.js';
const storageKey = 'tongpin-playback-effects-v1';
const changeEvent = 'tongpin-playback-effects-change';
export const foliaModes = [
  ['classic', '流光'], ['cadenza', '心象'], ['partita', '云阶'], ['fume', '浮名'],
  ['monet', '莫奈'], ['cappella', '群唱'], ['tilt', '倾诉'], ['claddagh', '回环'],
  ['diorama', '镜台'], ['pendolo', '时计'], ['sonnet', '商籁'], ['tempera', '凝彩'],
  ['lumiere', '绘光'], ['hanabi', '花火'], ['machi', '町景'], ['nebbia', '雾笺'], ['still', '静止'],
];
const defaultEffects = {
  style: 'classic', foliaMode: 'tempera', showTranslation: true,
  portraitLayout: 'full',
  floatCover: false, classicBeat: true, blurControls: true,
  pendoloSmooth: true, pendoloDensity: 50,
  cappellaStickers: false,
};
let currentEffects;

function normalizeEffects(value) {
  const pendoloDensity = value?.pendoloDensity;
  const toggle = key => typeof value?.[key] === 'boolean' ? value[key] : defaultEffects[key];
  return {
    style: ['classic', 'kinetic', 'folia'].includes(value?.style) ? value.style : defaultEffects.style,
    portraitLayout: value?.portraitLayout === 'square' ? 'square' : defaultEffects.portraitLayout,
    foliaMode: foliaModes.some(([mode]) => mode === value?.foliaMode) ? value.foliaMode : defaultEffects.foliaMode,
    showTranslation: toggle('showTranslation'),
    floatCover: toggle('floatCover'),
    classicBeat: toggle('classicBeat'),
    blurControls: toggle('blurControls'),
    pendoloSmooth: toggle('pendoloSmooth'),
    pendoloDensity: Number.isFinite(pendoloDensity)
      ? Math.min(100, Math.max(0, Math.round(pendoloDensity)))
      : defaultEffects.pendoloDensity,
    cappellaStickers: toggle('cappellaStickers'),
  };
}

export function readPlaybackEffects() {
  if (currentEffects) return currentEffects;
  try { currentEffects = normalizeEffects(JSON.parse(localStorage.getItem(storageKey))); }
  catch { currentEffects = { ...defaultEffects }; }
  return currentEffects;
}

export function watchPlaybackEffects(listener) {
  window.addEventListener(changeEvent, event => listener(event.detail));
  window.addEventListener('storage', event => {
    if (event.key !== null && event.key !== storageKey) return;
    currentEffects = undefined;
    listener(readPlaybackEffects());
  });
}

export function desktopEffectsMedia() {
  return matchMedia('(min-width: 761px) and (hover: hover) and (pointer: fine)');
}

function savePlaybackEffects(effects) {
  currentEffects = normalizeEffects(effects);
  try { localStorage.setItem(storageKey, JSON.stringify(currentEffects)); }
  catch { /* Apply the selection for this page when device storage is unavailable. */ }
  window.dispatchEvent(new CustomEvent(changeEvent, { detail: currentEffects }));
}

const effectChoices = [
  ['classic', '经典 · AM 风格', 'classic'],
  ['kinetic', '立体运镜', 'kinetic'],
  ...foliaModes.map(([mode, label]) => [`folia:${mode}`, label, `folia-${mode}`]),
];

function playbackStylePicker(choices = effectChoices) {
  return `
  <fieldset class="playback-effects-options">
    <legend class="lp-sr">播放动效样式</legend>
    ${choices.map(([value, label, preview]) => `
      <label>
        <img src="${new URL(`./playback-previews/${preview}.webp`, import.meta.url)}" alt="" loading="lazy" decoding="async">
        <span><input type="radio" name="playback-effects" value="${value}"><strong>${label}</strong></span>
      </label>`).join('')}
  </fieldset>`;
}

export const playbackEffectsOptions = playbackStylePicker();
export const welcomePlaybackOptions = playbackStylePicker([
  ['classic', '经典', 'classic'],
  ['kinetic', '立体运镜', 'kinetic'],
  ['folia:tempera', '凝彩', 'folia-tempera'],
]);

export function bindPlaybackEffectsPicker(container, { focus = true } = {}) {
  const effects = readPlaybackEffects();
  const choice = effects.style === 'folia' ? `folia:${effects.foliaMode}` : effects.style;
  for (const radio of container.querySelectorAll('[name="playback-effects"]')) {
    radio.checked = radio.value === choice;
  }
  container.onchange = ({ target }) => {
    if (target.name !== 'playback-effects' || !target.checked) return;
    const saved = readPlaybackEffects();
    const [style, foliaMode = saved.foliaMode] = target.value.split(':');
    savePlaybackEffects({ ...saved, style, foliaMode });
  };
  if (focus) container.querySelector('[name="playback-effects"]:checked')?.focus({ preventScroll: true });
}

const isPendolo = (style, mode) => style === 'folia' && mode === 'pendolo';
const effectSettings = [
  {
    key: 'showTranslation', name: 'show-translation', label: '显示歌词翻译',
    description: '歌曲提供译词时显示',
  },
  {
    key: 'cappellaStickers', name: 'cappella-stickers', label: '显示表情包',
    description: '在群唱对话中显示表情包',
    applies: (style, mode) => style === 'folia' && mode === 'cappella',
  },
  {
    key: 'pendoloSmooth', name: 'pendolo-smooth', label: '平滑换句',
    description: '歌词沿表盘平滑移入和移出',
    applies: isPendolo,
  },
  {
    key: 'pendoloDensity', name: 'pendolo-density', label: '歌词疏密',
    range: true,
    applies: isPendolo,
  },
  {
    key: 'floatCover', name: 'float-cover', label: '封面与控件漂浮',
    description: '实验性 · 立体运镜封面页',
    applies: style => style === 'kinetic',
  },
  {
    key: 'classicBeat', name: 'classic-beat', label: '背景随鼓点律动',
    description: '实验性 · AM 风格歌词',
    applies: style => style === 'classic',
  },
  {
    key: 'blurControls', name: 'blur-controls', label: '封面与控件背景模糊',
    description: '歌词页 · 向右渐退',
    applies: style => style !== 'classic' && desktopEffectsMedia().matches
      && !document.documentElement.hasAttribute('data-tongpin-android')
      && (CSS.supports('backdrop-filter', 'blur(1px)') || CSS.supports('-webkit-backdrop-filter', 'blur(1px)')),
  },
];

function renderEffectSetting({ name, label, description, range }) {
  if (range) return `
      <label class="playback-effect-range">
        <span class="playback-effect-range-heading"><strong>${label}</strong><output aria-hidden="true"></output></span>
        <span class="playback-effect-range-track">
          <span aria-hidden="true">疏</span>
          <input type="range" name="${name}" min="0" max="100" aria-label="${label}">
          <span aria-hidden="true">密</span>
        </span>
      </label>`;
  return `
      <label class="playback-effect-switch">
        <span><strong>${label}</strong><small id="playback-${name}-description">${description}</small></span>
        <input type="checkbox" role="switch" name="${name}" aria-label="${label}" aria-describedby="playback-${name}-description">
      </label>`;
}

function syncPlaybackEffectSettings(view) {
  if (!view) return;
  const effects = readPlaybackEffects();
  for (const radio of view.querySelectorAll('[name="portrait-layout"]')) {
    radio.checked = radio.value === effects.portraitLayout;
  }
  const applicable = effectSettings.filter(option => !option.applies || option.applies(effects.style, effects.foliaMode));
  const entry = view.querySelector('[data-playback-effect-settings-entry]');
  if (entry) entry.disabled = applicable.length === 0;

  const container = view.querySelector('.playback-effect-settings');
  if (!container) return;
  const visibleNames = applicable.map(option => option.name).join(' ');
  if (container.dataset.visibleNames !== visibleNames) {
    container.dataset.visibleNames = visibleNames;
    container.innerHTML = applicable.map(renderEffectSetting).join('') || '<p>当前样式在这台设备上没有可调选项。</p>';
  }
  for (const { key, name, range } of applicable) {
    const input = container.querySelector(`[name="${name}"]`);
    if (range) {
      const percent = `${effects[key]}%`;
      input.value = effects[key];
      input.style.setProperty('--fill', percent);
      input.setAttribute('aria-valuetext', percent);
      input.closest('label').querySelector('output').value = percent;
    } else {
      input.checked = effects[key];
    }
  }
  function updateEffect(target, value) {
    const option = applicable.find(({ name }) => name === target.name);
    const saved = readPlaybackEffects();
    if (option && saved[option.key] !== value) savePlaybackEffects({ ...saved, [option.key]: value });
  }
  container.onchange = ({ target }) => {
    if (target.type === 'checkbox') updateEffect(target, target.checked);
  };
  container.oninput = ({ target }) => {
    if (target.type === 'range') {
      target.style.setProperty('--fill', target.value + '%');
      updateEffect(target, target.valueAsNumber);
    }
  };
}

const portraitLayouts = [
  ['full', '全屏封面', '底部留一栏高度'],
  ['square', '经典方形封面', '「更多」另起一行'],
];

const playbackPageContent = {
  page: ['播放页', `<div class="playback-page-options">
    <button type="button" data-playback-page="effects"><span>播放动效</span></button>
    <button type="button" data-playback-page="settings" data-playback-effect-settings-entry disabled><span>播放动效设置</span></button>
  </div>
  <fieldset class="playback-effects-options playback-layout-options">
    <legend>手机竖屏布局</legend>
    ${portraitLayouts.map(([value, label, description]) => `
      <label>
        <span class="playback-layout-preview" data-layout="${value}" aria-hidden="true"><i></i></span>
        <span><input type="radio" name="portrait-layout" value="${value}">
          <span><strong>${label}</strong><small>${description}</small></span>
        </span>
      </label>`).join('')}
  </fieldset>
  <p class="playback-layout-scope">在星律主题的「经典 · AM 风格」下生效。</p>`],
  effects: ['播放动效', `<div class="playback-effects-picker">${playbackEffectsOptions}</div>`],
  settings: ['播放动效设置', '<div class="playback-effect-settings"></div>'],
};

export function createPlaybackSettingsScreen(dialog, { rootBackLabel }) {
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let activeView;
  let page;
  let outgoingView;
  let closing = false;

  function animate(view, from, to) {
    if (reducedMotion.matches) return;
    return view.animate(
      [{ transform: from }, { transform: `translateX(${to})` }],
      { duration: 300, easing: motionEasing(300, 'cubic-bezier(.22, .72, .24, 1)') },
    );
  }

  function show(nextPage, returning = false) {
    if (closing || (dialog.open && page === nextPage)) return;
    outgoingView?.remove();
    const previous = activeView;
    const [title, content] = playbackPageContent[nextPage];
    const view = document.createElement('section');
    view.className = 'playback-settings-view';
    view.innerHTML = `<header class="playback-settings-header">
      <button type="button" class="playback-page-back" data-playback-back>${nextPage === 'page' ? rootBackLabel : '返回播放页'}</button>
      <h2 id="${dialog.id}-title" tabindex="-1">${title}</h2>
    </header><div class="playback-settings-content">${content}</div>`;
    previous?.querySelector('h2').removeAttribute('id');
    dialog.append(view);
    activeView = view;
    page = nextPage;
    syncPlaybackEffectSettings(view);
    if (!dialog.open) dialog.showModal();
    const picker = view.querySelector('.playback-effects-picker');
    if (picker) bindPlaybackEffectsPicker(picker);
    else view.querySelector('h2').focus({ preventScroll: true });
    if (previous) {
      const position = getComputedStyle(previous).transform;
      for (const motion of previous.getAnimations()) motion.cancel();
      previous.inert = true;
      previous.setAttribute('aria-hidden', 'true');
      previous.classList.toggle('is-on-top', returning);
      outgoingView = previous;
      const motion = animate(previous, position, returning ? '100%' : '-24%');
      if (motion) void motion.finished.then(() => previous.remove(), () => previous.remove());
      else previous.remove();
    }
    animate(view, returning ? 'translateX(-24%)' : 'translateX(100%)', '0');
  }

  function back() {
    if (!dialog.open || closing) return;
    if (page !== 'page') {
      show('page', true);
      return;
    }
    closing = true;
    outgoingView?.remove();
    const position = getComputedStyle(activeView).transform;
    for (const motion of activeView.getAnimations()) motion.cancel();
    const motion = reducedMotion.matches ? null : activeView.animate(
      [{ transform: position }, { transform: 'translateX(100%)' }],
      { duration: 260, easing: motionEasing(260, 'cubic-bezier(.32, .1, .65, .92)') },
    );
    if (motion) void motion.finished.then(() => dialog.close(), () => {});
    else dialog.close();
  }

  dialog.addEventListener('change', ({ target }) => {
    if (target.name !== 'portrait-layout' || !target.checked) return;
    savePlaybackEffects({ ...readPlaybackEffects(), portraitLayout: target.value });
  });
  dialog.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button || button.disabled) return;
    if (button.hasAttribute('data-playback-back')) back();
    else if (button.dataset.playbackPage) show(button.dataset.playbackPage);
  });
  dialog.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return;
    // Handle one level of keyboard back before the browser closes the whole dialog.
    event.preventDefault();
    if (!event.repeat) back();
  });
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    back();
  });
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    dialog.replaceChildren();
    page = activeView = outgoingView = undefined;
    closing = false;
  });
  const sync = () => syncPlaybackEffectSettings(activeView);
  watchPlaybackEffects(sync);
  desktopEffectsMedia().addEventListener('change', sync);
  return { open: () => show('page'), back };
}
