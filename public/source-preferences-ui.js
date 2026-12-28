import { searchPlatforms } from './catalog-sources.js';
import { platforms, preferences, strategies } from './source-preferences.js';
import { syncAudioChoice } from './audio-choice.js';

export function openSourcePreferences({ player, openDialog, dialogHeader, getState, immediate }) {
  const prefs = player.sourcePreferences;
  const state = getState();
  const track = state.currentId;
  const status = player.getStatus();
  const actual = status.resolvedTrackId || track;
  const current = status.resolvedPlatform || state.current?.platform;
  const canPin = track && searchPlatforms.includes(current) && status.currentId === track && status.kind === 'full'
    && !status.shared && status.state !== 'error' && (!status.resolvedPlatform || actual.startsWith(current + ':'));
  const dialog = openDialog('source-preferences', dialogHeader('source-preferences', '音源优先级') + `
    <div class="dialog-body source-preferences device-quality-body">
      <div><label for="source-mode" class="form-label">自动选择同一录音</label>
        <select id="source-mode" class="audio-quality-select" aria-describedby="source-description">
          ${Object.entries(strategies).map(([id, [name]]) => `<option value="${id}">${name}</option>`).join('')}
        </select>
        <p id="source-description"></p>
      </div>
      <ol class="music-library-tracks" aria-label="平台优先级" hidden></ol>
      <div class="device-quality-status">
        <span>本机 · 当前歌曲</span>
        <strong id="source-current"></strong>
        <span id="source-result"></span>
        <button class="button outline" data-source="pin"></button>
      </div>
      <label class="source-remember"><input type="checkbox">自动记住手动切换的音源</label>
      <div class="source-actions">
        <button class="button outline" data-source="clear"></button>
        <button class="button outline" data-source="reset">恢复默认</button>
      </div>
      <p>手选优先，其次是单曲记忆，再按策略选择。只保存到本机当前账号，下一次加载生效。每次播放都会重新检查权限。</p>
      <span role="status" aria-live="polite"></span>
    </div>`, { slide: 'up', immediate });
  const body = dialog.querySelector('.source-preferences');
  const select = body.querySelector('select');
  const list = body.querySelector('ol');
  const remember = body.querySelector('input');
  const pin = body.querySelector('[data-source="pin"]');
  const clear = body.querySelector('[data-source="clear"]');
  const live = body.querySelector('[role="status"]');
  const active = () => {
    const latest = getState();
    return dialog.open && player.sourcePreferences === prefs && latest?.user?.username === state.user.username
      && latest.scopeVersion === state.scopeVersion;
  };
  function render() {
    const { mode, order, pins } = prefs.value;
    select.value = mode;
    syncAudioChoice(select);
    remember.checked = prefs.value.remember;
    list.hidden = mode !== 'order';
    body.querySelector('#source-description').textContent = strategies[mode][1];
    body.querySelector('#source-current').textContent = canPin ? platforms[current] : track ? '播放完整版本后可记住' : '还没有播放歌曲';
    body.querySelector('#source-result').textContent = [status.sourceReason,
      pins[track] && '已记住 ' + platforms[pins[track].split(':')[0]]].filter(Boolean).join(' · ');
    pin.hidden = !canPin && !pins[track];
    pin.textContent = pins[track] ? '忘记这首歌' : '记住当前音源';
    const count = Object.keys(pins).length;
    clear.textContent = '清空记忆（' + count + '）';
    clear.disabled = !count;
    list.innerHTML = order.map((key, position) => `
      <li draggable="true" data-platform="${key}">
        <span aria-hidden="true">⠿</span><strong>${platforms[key]}</strong>
        <button type="button" class="music-library-icon" aria-label="上移 ${platforms[key]}" data-step="-1" ${position === 0 ? 'disabled' : ''}>↑</button>
        <button type="button" class="music-library-icon" aria-label="下移 ${platforms[key]}" data-step="1" ${position === order.length - 1 ? 'disabled' : ''}>↓</button>
      </li>`).join('');
  }
  function update(saved, message = '已保存，下次加载生效。') {
    render();
    live.textContent = saved ? message : '本机存储不可用，设置仅在本次会话有效。';
  }
  function move(platform, to, step) {
    if (!active()) return;
    const order = [...prefs.value.order];
    const from = order.indexOf(platform);
    if (from < 0 || to < 0 || to >= order.length || from === to) return;
    order.splice(from, 1);
    order.splice(to, 0, platform);
    update(prefs.save({ order }), platforms[platform] + ' 已移至第 ' + (to + 1) + ' 位。');
    const row = list.children[to];
    const button = row.querySelector('[data-step="' + step + '"]:enabled') || row.querySelector('button:enabled');
    button.focus();
  }
  select.onchange = () => {
    if (active()) update(prefs.save({ mode: select.value }));
  };
  remember.onchange = () => {
    if (active()) update(prefs.save({ remember: remember.checked }));
  };
  pin.onclick = () => {
    if (!active()) return;
    const latest = player.getStatus();
    if (getState().currentId !== track || latest.currentId !== track || (latest.resolvedTrackId || track) !== actual
      || latest.resolvedPlatform !== status.resolvedPlatform || latest.state === 'error') {
      live.textContent = '播放已变化，请重新打开设置。';
      return;
    }
    update(prefs.pin(track, prefs.value.pins[track] ? null : actual));
  };
  clear.onclick = () => { if (active()) update(prefs.save({ pins: {} }), '已清空全部单曲记忆。'); };
  body.querySelector('[data-source="reset"]').onclick = () => {
    if (!active()) return;
    prefs.samples.clear();
    update(prefs.save(preferences()), '已恢复默认顺序和策略，并清空单曲记忆。');
  };
  list.onclick = event => {
    const button = event.target.closest('[data-step]');
    if (!button) return;
    const platform = button.closest('li').dataset.platform;
    const step = Number(button.dataset.step);
    move(platform, prefs.value.order.indexOf(platform) + step, step);
  };
  list.onkeydown = event => {
    if (!event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    const row = event.target.closest('li');
    if (!row) return;
    event.preventDefault();
    const step = event.key === 'ArrowUp' ? -1 : 1;
    move(row.dataset.platform, prefs.value.order.indexOf(row.dataset.platform) + step, step);
  };
  let dragged;
  list.ondragstart = event => {
    dragged = event.target.closest('li')?.dataset.platform;
    event.dataTransfer.setData('text/plain', dragged);
  };
  list.ondragover = event => { if (dragged) event.preventDefault(); };
  list.ondrop = event => {
    event.preventDefault();
    const target = event.target.closest('li');
    if (target && dragged) move(dragged, prefs.value.order.indexOf(target.dataset.platform), 1);
    dragged = null;
  };
  list.ondragend = () => { dragged = null; };
  render();
  syncAudioChoice(select).focus({ preventScroll: true });
}
