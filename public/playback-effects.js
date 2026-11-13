const storageKey = 'tongpin-playback-effects-v1';
const changeEvent = 'tongpin-playback-effects-change';
const defaultEffects = { style: 'classic', floatCover: false, classicBeat: false, blurControls: false };
let currentEffects;

function normalizeEffects(value) {
  return {
    style: value?.style === 'kinetic' ? 'kinetic' : 'classic',
    floatCover: value?.floatCover === true,
    classicBeat: value?.classicBeat === true,
    blurControls: value?.blurControls === true,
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

export const playbackEffectsOptions = `
  <fieldset class="playback-effects-options">
    <legend class="lp-sr">播放动效样式</legend>
    <label><input type="radio" name="playback-effects" value="classic">
      <span><strong>经典 · AM 风格</strong><small>封面取色与滚动歌词</small></span>
    </label>
    <label><input type="radio" name="playback-effects" value="kinetic">
      <span><strong>立体运镜</strong><small>整句歌词运镜与节拍背景</small></span>
    </label>
  </fieldset>
  <label class="playback-effects-float">
    <span><strong>封面与控件漂浮</strong><small id="playback-float-description">实验性 · 适用于立体运镜的封面页</small></span>
    <input type="checkbox" role="switch" name="float-cover" aria-label="封面与控件漂浮" aria-describedby="playback-float-description">
  </label>
  <label class="playback-effects-float">
    <span><strong>背景随鼓点律动</strong><small id="playback-beat-description">实验性 · 适用于 AM 风格歌词</small></span>
    <input type="checkbox" role="switch" name="classic-beat" aria-label="背景随鼓点律动" aria-describedby="playback-beat-description">
  </label>
  <label class="playback-effects-float playback-effects-desktop">
    <span><strong>封面与控件背景模糊</strong><small id="playback-blur-description">立体运镜歌词页 · 向右渐退</small></span>
    <input type="checkbox" role="switch" name="blur-controls" aria-label="封面与控件背景模糊" aria-describedby="playback-blur-description">
  </label>`;

export function bindPlaybackEffectsPicker(container) {
  const radios = container.querySelectorAll('[name="playback-effects"]');
  const floatCover = container.querySelector('[name="float-cover"]');
  const classicBeat = container.querySelector('[name="classic-beat"]');
  const blurControls = container.querySelector('[name="blur-controls"]');
  let settings = readPlaybackEffects();
  function update() {
    for (const radio of radios) radio.checked = radio.value === settings.style;
    floatCover.checked = settings.floatCover;
    floatCover.disabled = settings.style !== 'kinetic';
    classicBeat.checked = settings.classicBeat;
    classicBeat.disabled = settings.style !== 'classic';
    blurControls.checked = settings.blurControls;
    blurControls.disabled = settings.style !== 'kinetic';
  }
  container.onchange = event => {
    if (![floatCover, classicBeat, blurControls].includes(event.target) && event.target.name !== 'playback-effects') return;
    settings = normalizeEffects({
      style: container.querySelector('[name="playback-effects"]:checked')?.value,
      floatCover: floatCover.checked,
      classicBeat: classicBeat.checked,
      blurControls: blurControls.checked,
    });
    currentEffects = settings;
    try { localStorage.setItem(storageKey, JSON.stringify(settings)); }
    catch { /* Apply the selection for this page when device storage is unavailable. */ }
    window.dispatchEvent(new CustomEvent(changeEvent, { detail: settings }));
    update();
  };
  update();
  container.querySelector('[name="playback-effects"]:checked')?.focus({ preventScroll: true });
}
