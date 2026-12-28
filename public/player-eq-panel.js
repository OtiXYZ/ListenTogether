import { frequencies, presets } from './player-eq.js';

const db = value => (value > 0 ? '+' : '') + value;
const hz = frequency => frequency < 1000 ? frequency : frequency / 1000 + 'k';
const slider = (name, index) => `<input type="range" data-eq-index="${index}" min="-12" max="12"
  step="0.5" value="0" aria-label="${name}"><span class="player-eq-db" aria-hidden="true"></span>`;

export function equalizerPanel(toggle) {
  return `<div class="dialog-body player-eq" data-tp-glass-ignore>
    ${toggle}
    <div class="player-eq-presets" role="group" aria-label="均衡器预设">
      ${[...Object.keys(presets), '自定义'].map(name =>
        `<button type="button" data-eq-preset="${name}" aria-pressed="false">${name}</button>`).join('')}
    </div>
    <label class="player-eq-pre">预增益 ${slider('预增益', 'preamp')}</label>
    <div class="player-eq-bank" role="group" aria-label="频率（Hz）和增益（dB）">
      ${frequencies.map((frequency, index) => `<label>
        <span>${hz(frequency)}</span>${slider(frequency + ' 赫兹', index)}
      </label>`).join('')}
    </div>
    <div class="player-eq-legend"><span>频率 · Hz</span><span>增益 · ±12 dB</span></div>
    <p role="status" class="player-eq-status"></p>
    <div class="player-eq-actions">
      <button type="button" class="button outline" data-eq-reset>重置</button>
      <button type="button" class="button primary" data-eq-save>保存为自定义</button>
    </div>
  </div>`;
}

export function bindEqualizer(dialog, eq) {
  const panel = dialog.querySelector('.player-eq');
  const toggle = panel.querySelector('#player-eq-enabled');
  const ranges = panel.querySelectorAll('input[type=range]');
  const choices = panel.querySelectorAll('[data-eq-preset]');
  const status = panel.querySelector('.player-eq-status');
  let message = '';
  const render = () => {
    const { bands, preamp, enabled, custom } = eq.settings;
    toggle.checked = enabled;
    for (const input of ranges) {
      const index = input.dataset.eqIndex;
      const value = index === 'preamp' ? preamp : bands[index];
      input.value = value;
      input.style.setProperty('--fill', ((value + 12) / 24 * 100) + '%');
      if (index !== 'preamp') input.setAttribute('aria-orientation', 'vertical');
      input.setAttribute('aria-valuetext', db(value) + ' 分贝');
      input.closest('label').querySelector('.player-eq-db').textContent = db(value) + (index === 'preamp' ? ' dB' : '');
    }
    const selected = Object.keys(presets).find(key =>
      !preamp && presets[key].every((gain, i) => bands[i] === gain)) || '自定义';
    for (const button of choices) {
      const key = button.dataset.eqPreset;
      button.setAttribute('aria-pressed', String(selected === key));
      button.disabled = key === '自定义' && !custom;
    }
    const text = (eq.temporary ? '存储不可用，设置仅本次有效。' : message) + eq.status;
    if (text !== status.textContent) status.textContent = text;
  };
  panel.addEventListener('input', event => {
    const input = event.target;
    message = '';
    if (input === toggle) return eq.update({ enabled: toggle.checked });
    const index = input.dataset.eqIndex;
    if (index === 'preamp') return eq.update({ preamp: input.valueAsNumber });
    if (index === undefined) return;
    const bands = [...eq.settings.bands];
    bands[index] = input.valueAsNumber;
    eq.update({ bands });
  });
  panel.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    message = '';
    const key = button.dataset.eqPreset;
    if (key === '自定义') eq.update(eq.settings.custom);
    else if (key) eq.update({ bands: presets[key], preamp: 0 });
    else if (button.hasAttribute('data-eq-reset')) eq.update({ bands: frequencies.map(() => 0), preamp: 0 });
    else if (button.hasAttribute('data-eq-save')) {
      message = '自定义已保存至本机。';
      eq.update({}, true);
    }
  });
  eq.onChange = render;
  const unbind = () => {
    if (eq.onChange === render) eq.onChange = null;
    dialog.removeEventListener('close', unbind);
    dialog.removeEventListener('card-leave', unbind);
  };
  dialog.addEventListener('close', unbind);
  dialog.addEventListener('card-leave', unbind);
  render();
}
