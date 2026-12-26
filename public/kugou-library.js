import { kugouCover } from './catalog-sources.js';

const endpoint = '/api/kugou/library';
const limit = 20;
const tabs = { lists: '我的歌单', daily: '每日推荐', history: '最近播放' };
const asTracks = value => Array.isArray(value) ? value.filter(row => typeof row?.id === 'string' && row.id) : [];
const coverURL = url => typeof url === 'string' && /^https:\/\/(?:imge\.kugou\.com\/soft\/collection|c[1-4]\.kgimg\.com\/custom)\/\d{1,4}\/\d{8}\/\d{1,40}\.(?:jpg|png)$/.test(url)
  ? url : kugouCover(url);

export async function openKugouLibrary({ request, refresh, notify, connect, play, room, openDialog, dialogHeader, closeDialog, esc, icon }) {
  const dialog = openDialog('kugou-library', dialogHeader('kugou-library', '酷狗音乐库') + `
    <section class="dialog-body kg-library">
      <p class="kg-status" role="status"></p>
      <fieldset aria-label="酷狗音乐库操作"></fieldset>
    </section>`, { slide: true });
  const root = dialog.querySelector('.kg-library');
  const panel = root.querySelector('fieldset');
  const status = root.querySelector('[role="status"]');
  const active = () => dialog.open && dialog.contains(root) && !dialog.classList.contains('dialog-slide-closing');
  const selected = new Set();
  let lists = [], choices = [], tracks = [], available = [];
  let tab = 'lists', current = null, pendingRemoval = null;
  const post = (action, listId, trackId) => request(endpoint, {
    method: 'POST', body: { action, listId, ...(trackId && { trackId }) },
  });

  function message(text, error = false) {
    root.scrollTop = 0;
    status.textContent = text;
    status.classList.toggle('kg-error', error);
  }

  function needsLogin(error) {
    return ['KUGOU_LOGIN_EXPIRED', 'KUGOU_NOT_CONNECTED'].includes(error?.code);
  }

  function showLogin() {
    selected.clear();
    lists = choices = tracks = available = [];
    current = pendingRemoval = null;
    panel.innerHTML = '<button type="button" class="button primary" data-kg="connect">登录酷狗音乐</button>';
  }

  async function work(label, action) {
    if (panel.disabled || !active()) return;
    panel.disabled = true;
    message(label);
    try {
      await action();
    } catch (error) {
      if (active()) {
        if (needsLogin(error)) showLogin();
        message(error?.message || '酷狗音乐库暂时无法连接，请稍后重试。', true);
      }
    } finally {
      panel.disabled = false;
    }
  }

  function navigation() {
    return `<nav class="kg-tabs" aria-label="酷狗音乐库">${Object.entries(tabs).map(([key, label]) =>
      `<button type="button" data-kg="tab" data-tab="${key}" aria-pressed="${key === tab}">${label}</button>`).join('')}</nav>`;
  }

  function importButton(index = '') {
    const list = index === '' ? current : lists[index];
    return `<button type="button" class="button outline" data-kg="import" data-index="${index}" aria-label="导入或更新${esc(list.name)}">导入 / 更新</button>`;
  }

  function renderLists() {
    current = pendingRemoval = null;
    tab = 'lists';
    panel.innerHTML = navigation() + (lists.length ? `
      <div class="kg-toolbar">
        <span>可选至多 ${limit} 个歌单</span>
        <button type="button" class="button primary" data-kg="batch" disabled>导入已选</button>
      </div>
      <ul class="kg-items" aria-label="我的酷狗歌单">${lists.map((list, index) => {
        const cover = coverURL(list.cover);
        const name = esc(list.name);
        const labels = [list.favorite && '我喜欢', list.private && '私密', list.editable && '可编辑',
          Number.isInteger(list.count) && `${list.count} 首`].filter(Boolean);
        return `<li>
          <div class="kg-row">
            <label class="kg-check"><input type="checkbox" data-select="${index}" aria-label="选择${name}" ${selected.has(index) ? 'checked' : ''}></label>
            <button type="button" class="kg-summary" data-kg="view" data-index="${index}" title="查看${name}">
              ${cover ? `<img src="${esc(cover)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : `<span class="kg-placeholder">${icon('music')}</span>`}
              <span class="kg-caption"><strong>${name}</strong><small>${labels.join(' · ') || '查看明细'}</small></span>
            </button>
            ${importButton(index)}
          </div>
          ${list.favorite ? `<button type="button" class="kg-favorites" data-kg="favorites" data-index="${index}">同步到本地喜欢 · 只新增</button>` : ''}
        </li>`;
      }).join('')}</ul>` : '<p>酷狗账号中还没有歌单。</p>');
    updateSelection();
  }

  function updateSelection() {
    const batch = panel.querySelector('[data-kg="batch"]');
    if (!batch) return;
    batch.disabled = !selected.size;
    batch.textContent = selected.size ? `导入已选（${selected.size}）` : '导入已选';
    for (const box of panel.querySelectorAll('[data-select]')) box.disabled = !box.checked && selected.size >= limit;
  }

  function renderDetail() {
    pendingRemoval = null;
    const editable = current.editable === true && !current.partial && tab === 'lists';
    const action = room ? '点歌' : '播放';
    const ids = new Set(tracks.map(row => row.id));
    available = editable ? choices.filter(row => !ids.has(row.id)) : [];
    panel.innerHTML = navigation() + `
      <div class="kg-toolbar">
        ${tab === 'lists' ? '<button type="button" class="button outline" data-kg="back">返回</button>' : ''}
        <span class="kg-caption"><strong>${esc(current.name)}</strong><small>${current.partial ? '已读取 ' : ''}${tracks.length} 首</small></span>
        ${importButton()}
      </div>
      ${editable && available.length ? `<div class="kg-row kg-add">
        <select aria-label="从同频收藏选择酷狗歌曲">
          <option value="">从同频收藏选择歌曲</option>
          ${available.map((song, index) => `<option value="${index}">${esc(song.title)} · ${esc(song.artist)}</option>`).join('')}
        </select>
        <button type="button" class="button primary" data-kg="add" disabled>添加到酷狗</button>
      </div>` : editable ? '<p>同频收藏中暂无可添加的酷狗歌曲。</p>' : ''}
      ${current.changed ? '<button type="button" class="button outline" data-kg="reload">刷新歌曲列表</button>' : ''}
      ${tracks.length ? `<ul class="kg-items" aria-label="歌单歌曲">${tracks.map((song, index) =>
        `<li class="kg-row">
          <span class="kg-caption"><strong>${esc(song.title)}</strong><small>${esc(song.artist)}${song.playable === false ? ' · 仅曲目信息' : ''}</small></span>
          ${play && current.pageId && song.playable === true ? `<button type="button" class="button outline" data-kg="play" data-index="${index}" aria-label="${action}：${esc(song.title)}">${action}</button>` : ''}
          ${editable ? `<button type="button" class="button outline" data-kg="remove" data-index="${index}" aria-label="从酷狗移除${esc(song.title)}">移除</button>` : ''}
        </li>`).join('')}</ul>` : '<p>这里还没有歌曲。</p>'}`;
  }

  async function load() {
    const result = await request(endpoint);
    if (!active()) return;
    if (!result.connected) {
      showLogin();
      message('登录后可播放或导入歌单、每日推荐和最近播放。');
      return;
    }
    lists = Array.isArray(result.lists) ? result.lists.filter(list => list?.id != null && list.name) : [];
    choices = asTracks(result.choices);
    renderLists();
    message('点歌单名查看歌曲。可以直接播放，也可以导入同频。');
  }

  async function view(list, nextTab) {
    const result = await post('view', list.id);
    if (!active()) return;
    current = { ...list, partial: result.partial === true, pageId: result.pageId, changed: false };
    tab = nextTab;
    tracks = asTracks(result.tracks ?? result.playlist?.tracks);
    renderDetail();
    const hint = play && current.pageId ? room ? '点歌只把所选歌曲加入当前房间。' : '从所选歌曲开始播放，替换独听待播列表。' : '';
    message(hint + (current.partial ? '只读到部分歌曲，暂时无法编辑原歌单。'
      : list.editable ? '添加和移除会修改酷狗原歌单。' : '导入会将歌单保存到同频。'));
  }

  async function importLists(entries, favorites = false) {
    let completed = 0, added = 0, skipped = 0, partial = 0, failure = '', expired = false;
    for (const list of entries) {
      if (!active()) break;
      message(`正在${favorites ? '同步' : '导入'}「${list.name}」 · ${completed + 1} / ${entries.length}`);
      try {
        const result = await post(favorites ? 'favorites' : 'import', list.id);
        completed++;
        added += Number(result.added) || 0;
        skipped += Number(result.skipped) || 0;
        if (result.partial || result.playlist?.partial) partial++;
        if (!favorites) selected.delete(lists.findIndex(item => item.id === list.id));
      } catch (error) {
        expired = needsLogin(error);
        failure = error?.message || '导入失败，请重试。';
        break;
      }
    }
    if (completed) {
      try { await refresh(); }
      catch { failure ||= '保存成功，请稍后刷新同频歌单。'; }
    }
    if (!active()) return;
    if (expired) showLogin();
    else if (!current) renderLists();
    let summary = favorites ? `本地喜欢新增 ${added} 首。` : `已导入或更新 ${completed} 个歌单。`;
    if (skipped) summary += `本地喜欢最多 500 首，另有 ${skipped} 首未添加。`;
    if (partial) summary += `${partial} 个列表只读到部分歌曲。`;
    message((completed ? summary : '') + failure, !!failure);
    if (!failure) notify(summary);
  }

  function confirmRemoval(song) {
    pendingRemoval = song;
    panel.innerHTML = `<div class="kg-confirm" role="group" aria-label="确认移除">
      <p>从酷狗歌单「${esc(current.name)}」移除「${esc(song.title)} · ${esc(song.artist)}」？</p>
      <p>确认后会修改酷狗原歌单，同频已导入的歌单保持不变。</p>
      <div class="kg-row">
        <button type="button" class="button outline" data-kg="cancel">取消</button>
        <button type="button" class="button kg-danger" data-kg="confirm">确认从酷狗移除</button>
      </div>
    </div>`;
    message('请确认要移除的歌曲。');
    panel.querySelector('[data-kg="cancel"]').focus();
  }

  async function edit(action, song) {
    if (!song || tab !== 'lists' || current?.editable !== true || current.partial) return;
    const result = await post(action, current.id, song.id);
    if (!active()) return;
    if (result.ok !== true) throw new Error('酷狗未确认修改，请重新查看歌单。');
    tracks = action === 'add' ? [...tracks, song] : tracks.filter(row => row.id !== song.id);
    const item = lists.find(row => row.id === current.id);
    if (item) item.count = tracks.length;
    current.changed = Boolean(current.pageId) || current.changed;
    current.pageId = null;
    renderDetail();
    message(action === 'add' ? '已添加到酷狗原歌单。' : '已从酷狗原歌单移除。');
  }

  panel.addEventListener('change', event => {
    if (panel.disabled || !active()) return;
    const box = event.target;
    if (box.matches('[data-select]')) {
      const index = Number(box.dataset.select);
      if (box.checked && selected.size < limit) selected.add(index);
      else selected.delete(index);
      updateSelection();
    } else if (box.matches('select')) {
      panel.querySelector('[data-kg="add"]').disabled = box.value === '';
    }
  });
  panel.addEventListener('click', event => {
    const button = event.target.closest('[data-kg]');
    if (!active() || panel.disabled || !button || button.disabled) return;
    const { kg: action, index, tab: nextTab } = button.dataset;
    const list = current || lists[index];
    if (action === 'retry') return void work('正在读取酷狗音乐库…', load);
    if (action === 'connect') return void work('正在打开登录…', async () => { await closeDialog(dialog); await connect(); });
    if (action === 'reload' && current) return void work('正在读取歌曲…', () => view(current, tab));
    if (action === 'play' && play && current?.pageId && tracks[index]?.playable === true) {
      const song = tracks[index];
      return void work(room ? '正在点歌…' : '正在检查播放权限…', async () => {
        try {
          await play(current.pageId, song.id);
          if (active()) await closeDialog(dialog);
        } catch (error) {
          if (active() && current && error.code === 'music-page-expired') {
            current.pageId = null;
            current.changed = true;
            renderDetail();
          }
          throw error;
        }
      });
    }
    if (action === 'back' || (action === 'tab' && nextTab === 'lists')) {
      renderLists();
      message('点歌单名查看明细。');
    } else if (action === 'tab' && ['daily', 'history'].includes(nextTab)) {
      void work('正在读取歌曲…', () => view({ id: nextTab, name: tabs[nextTab] }, nextTab));
    } else if (action === 'view' && list) {
      void work('正在读取歌曲…', () => view(list, 'lists'));
    } else if (action === 'batch' && selected.size) {
      void work('正在导入…', () => importLists([...selected].map(i => lists[i])));
    } else if ((action === 'import' && list) || (action === 'favorites' && list?.favorite)) {
      void work('正在导入…', () => importLists([list], action === 'favorites'));
    } else if (action === 'add') {
      const song = available[panel.querySelector('select').value];
      if (song) void work('正在添加…', () => edit('add', song));
    } else if (action === 'remove' && current?.editable === true && tracks[index]) {
      confirmRemoval(tracks[index]);
    } else if (action === 'cancel') {
      renderDetail();
      message('已取消移除。');
    } else if (action === 'confirm' && pendingRemoval) {
      void work('正在移除…', () => edit('remove', pendingRemoval));
    }
  });
  panel.innerHTML = '<button type="button" class="button outline" data-kg="retry">重新加载</button>';
  await work('正在读取酷狗音乐库…', load);
}
