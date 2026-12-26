import { playlistDuplicateCandidates } from './playlist-organization.js';

const pageSize = 60;
const escape = value => String(value ?? '').replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[character]));
const platformName = { qq: 'QQ 音乐', netease: '网易云', kugou: '酷狗音乐', bodian: '波点音乐', bilibili: 'B 站', apple: 'Apple Music' };

export function playlistOrganizerMarkup(destinations, hasDuplicates) {
  return `<form class="dialog-body playlist-organizer" id="playlist-organizer">
    <label>整理方式<select class="text-input" name="mode">
      <option value="reorder">调整顺序</option>
      <option value="move" ${destinations.length ? '' : 'disabled'}>移到其他歌单</option>
      <option value="dedupe" ${hasDuplicates ? '' : 'disabled'}>检查重复歌曲</option>
    </select></label>
    <label data-organizer-target hidden>移到<select class="text-input" name="target">
      <option value="">选择自建歌单</option>
      ${destinations.map(list => `<option value="${escape(list.id)}">${escape(list.name)}</option>`).join('')}
    </select></label>
    <label><span class="sr-only">搜索待整理歌曲</span><input class="text-input" type="search" name="query" placeholder="搜索歌名或歌手" maxlength="80"></label>
    <div class="playlist-organizer-tools" data-organizer-reorder>
      <button type="button" class="button outline" data-organizer-shift="top">置顶</button>
      <button type="button" class="button outline" data-organizer-shift="up">上移</button>
      <button type="button" class="button outline" data-organizer-shift="down">下移</button>
      <button type="button" class="button outline" data-organizer-shift="bottom">置底</button>
    </div>
    <p class="dialog-note" data-organizer-note hidden>每组保留一首，只会删除选中的重复项。</p>
    <ul class="playlist-organizer-list" aria-label="歌单歌曲"></ul>
    <div class="playlist-organizer-pages" hidden>
      <button type="button" class="button outline" data-organizer-page="-1">上一页</button>
      <span data-organizer-page-count></span>
      <button type="button" class="button outline" data-organizer-page="1">下一页</button>
    </div>
    <div class="playlist-organizer-summary">
      <span aria-live="polite" data-organizer-count></span>
      <button type="button" class="button outline" data-organizer-select-page>选中本页</button>
      <button type="button" class="button outline" data-organizer-clear>取消选择</button>
    </div>
    <p class="form-error" role="alert" data-organizer-error></p>
    <button type="submit" class="button primary wide" disabled>保存顺序</button>
  </form>`;
}

function shiftSelection(order, selection, direction) {
  if (direction === 'top' || direction === 'bottom') {
    const picked = order.filter(index => selection.has(index));
    const others = order.filter(index => !selection.has(index));
    return direction === 'top' ? [...picked, ...others] : [...others, ...picked];
  }
  const shifted = [...order];
  const step = direction === 'up' ? -1 : 1;
  for (let index = step < 0 ? 1 : order.length - 2; index >= 0 && index < order.length; index -= step) {
    const adjacent = index + step;
    if (selection.has(shifted[index]) && !selection.has(shifted[adjacent])) {
      [shifted[index], shifted[adjacent]] = [shifted[adjacent], shifted[index]];
    }
  }
  return shifted;
}

export function mountPlaylistOrganizer(form, playlist, destinations, onSubmit) {
  const tracks = playlist.tracks;
  const duplicates = new Map(playlistDuplicateCandidates(tracks).map(({ index, keep }) => [index, keep]));
  const byId = new Map(destinations.map(list => [list.id, list]));
  const matches = tracks.map(track => `${track.title} ${track.artist}`.normalize('NFC').toLowerCase());
  const selected = new Set();
  const list = form.querySelector('.playlist-organizer-list');
  const pages = form.querySelector('.playlist-organizer-pages');
  const submit = form.querySelector('[type="submit"]');
  const error = form.querySelector('[data-organizer-error]');
  const { mode, target, query } = form.elements;
  const originalOrder = tracks.map((_, index) => index);
  let order = originalOrder;
  let page = 0;
  let busy = false;
  let changedOrder = false;

  function actions() {
    const count = selected.size;
    form.querySelector('[data-organizer-count]').textContent = `已选 ${count} 首`;
    form.querySelector('[data-organizer-clear]').disabled = busy || !count;
    form.querySelector('[data-organizer-select-page]').disabled = busy || !list.querySelector('input:not(:checked)');
    for (const button of form.querySelectorAll('[data-organizer-shift]')) button.disabled = busy || !count;
    submit.disabled = busy || (mode.value === 'reorder' ? !changedOrder : !count || mode.value === 'move' && !byId.has(target.value));
    submit.textContent = busy ? '正在保存…' : mode.value === 'reorder' ? '保存顺序' : mode.value === 'move' ? `移动所选 ${count} 首` : `删除所选 ${count} 首重复项`;
  }

  function draw() {
    const terms = query.value.normalize('NFC').toLowerCase().trim().split(/\s+/u).filter(Boolean);
    const pool = mode.value === 'dedupe' ? [...duplicates.keys()] : mode.value === 'reorder' ? order : originalOrder;
    const visible = pool.flatMap((index, rank) => terms.every(term => matches[index].includes(term)) ? [{ index, rank }] : []);
    const count = Math.max(1, Math.ceil(visible.length / pageSize));
    page = Math.min(page, count - 1);
    pages.hidden = count <= 1;
    pages.querySelector('[data-organizer-page-count]').textContent = `${page + 1} / ${count}`;
    pages.firstElementChild.disabled = page === 0;
    pages.lastElementChild.disabled = page + 1 >= count;
    const rows = visible.slice(page * pageSize, (page + 1) * pageSize);
    list.innerHTML = rows.length ? rows.map(({ index, rank }) => {
      const track = tracks[index];
      const kept = mode.value === 'dedupe' ? tracks[duplicates.get(index)] : null;
      return `<li data-organizer-row="${index}"><label>
        <input type="checkbox" value="${index}" ${selected.has(index) ? 'checked' : ''}>
        <span class="playlist-organizer-rank" aria-hidden="true">${rank + 1}</span>
        <span><strong>${escape(track.title)}</strong>
          <small>${escape(track.artist)} · ${escape(platformName[track.platform] || track.platform)}${kept ? ` · 保留 ${escape(platformName[kept.platform] || kept.platform)} 的对应歌曲` : ''}</small></span>
      </label></li>`;
    }).join('') : '<li class="playlist-organizer-empty">没有匹配的歌曲</li>';
    actions();
  }

  form.addEventListener('change', event => {
    const value = event.target;
    if (value === mode) {
      selected.clear();
      page = 0;
      form.querySelector('[data-organizer-target]').hidden = mode.value !== 'move';
      form.querySelector('[data-organizer-reorder]').hidden = mode.value !== 'reorder';
      form.querySelector('[data-organizer-note]').hidden = mode.value !== 'dedupe';
      draw();
    } else if (value.matches('input[type="checkbox"]')) {
      const index = Number(value.value);
      if (value.checked) selected.add(index); else selected.delete(index);
    }
    error.textContent = '';
    actions();
  });
  query.addEventListener('input', () => { page = 0; draw(); });
  form.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button || busy) return;
    if ('organizerPage' in button.dataset) {
      page += Number(button.dataset.organizerPage);
      list.scrollTop = 0;
      draw();
    } else if ('organizerClear' in button.dataset) {
      selected.clear();
      for (const checkbox of list.querySelectorAll('input:checked')) checkbox.checked = false;
      actions();
    } else if ('organizerSelectPage' in button.dataset) {
      for (const checkbox of list.querySelectorAll('input:not(:checked)')) {
        selected.add(Number(checkbox.value));
        checkbox.checked = true;
      }
      actions();
    } else if (button.dataset.organizerShift) {
      const before = new Map([...list.children].map(row => [row.dataset.organizerRow, row.getBoundingClientRect().top]));
      order = shiftSelection(order, selected, button.dataset.organizerShift);
      changedOrder = order.some((index, position) => index !== position);
      draw();
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches) for (const row of list.children) {
        const delta = before.get(row.dataset.organizerRow) - row.getBoundingClientRect().top;
        if (Math.abs(delta) > 1) row.animate([{ transform: `translateY(${delta}px)` }, { transform: 'translateY(0)' }],
          { duration: 240, easing: 'cubic-bezier(.22,.72,.24,1)' });
      }
    }
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submit.disabled) return;
    const action = mode.value;
    const base = { action, updatedAt: playlist.updatedAt };
    const indices = [...selected];
    const body = action === 'reorder' ? { ...base, order }
      : action === 'move' ? { ...base, indices, targetId: target.value, targetUpdatedAt: byId.get(target.value).updatedAt }
      : { ...base, indices };
    busy = true;
    error.textContent = '';
    for (const input of form.querySelectorAll('input, select')) input.disabled = true;
    actions();
    try { await onSubmit(body); }
    catch (cause) { error.textContent = cause.message || '无法整理歌单，请重试。'; }
    finally {
      busy = false;
      for (const input of form.querySelectorAll('input, select')) input.disabled = false;
      actions();
    }
  });
  draw();
}
