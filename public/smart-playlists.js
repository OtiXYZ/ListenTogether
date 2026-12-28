import { searchPlatforms } from './catalog-sources.js';
import { browserSmartPlaylists, supportsBrowserField, browserSorts } from './browser-smart-playlists.js';

const allFields = {
  liked: ['个人喜欢', { true: '我喜欢', false: '未收藏' }],
  likedWithin: ['最近收藏 · 天', 7, 3650],
  plays: ['至少听完 · 次', 2, 50],
  unheard: ['超过这些天未听', 30, 3650],
  artist: ['歌手包含', ''],
  platform: ['音乐平台', { netease: '网易云音乐', qq: 'QQ 音乐', kugou: '酷狗音乐', bodian: '波点音乐', bilibili: 'B 站' }],
  source: ['收录位置', { custom: '自建歌单', imported: '导入歌单', history: '最近播放' }],
};
const allSorts = { liked: '最近收藏优先', plays: '听完次数最多', last: '最近听完优先', oldest: '最久未听优先', title: '歌曲名', artist: '歌手', library: '音乐库顺序' };
const templates = [
  ['新收藏', 'likedWithin', 7, 'liked'],
  ['反复听', 'plays', 2, 'plays'],
  ['久违的喜欢', 'unheard', 30, 'oldest'],
  ['歌手精选', 'artist', '', 'title'],
  ['我的喜欢', 'liked', true, 'liked'],
];
function preset([name, field, value, sort]) {
  const conditions = [{ field, value }];
  if (field === 'unheard') conditions.unshift({ field: 'liked', value: true });
  return { name, conditions, mode: 'all', sort, limit: 50, dedupe: false };
}

export function mountSmartPlaylists(dialog, client, { esc, platformName, newPlaylistRequestId, notify, play, close }) {
  const root = dialog.querySelector('.smart-playlists');
  const $ = selector => root.querySelector(selector);
  const owner = client.getState().user.username;
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const active = () => !signal.aborted && dialog.open && root.isConnected && client.getState().user?.username === owner;
  let local, fields = allFields, sorts = allSorts, presets = templates;
  const request = (action, data, abort = signal) => local
    ? local(action, data) : client.smartPlaylists(action, owner, data, abort);
  const button = (key, title, extra = '', style = 'outline') =>
    `<button type="button" class="button ${style}" data-smart="${key}" ${extra}>${title}</button>`;
  const options = (values, current) => Object.entries(values).map(([key, label]) =>
    `<option value="${esc(key)}" ${String(current) === key ? 'selected' : ''}>${esc(label)}</option>`).join('');
  let lists = [], drafts = [], selected, preview, timer, controller, busy = false, page = 0;
  let snapshotKey, snapshotId;
  const error = message => {
    const node = $('[role=alert]');
    node.textContent = message;
    if (message) node.scrollIntoView({ block: 'nearest' });
  };

  function condition({ field, value }) {
    let [title, choices, max] = fields[field];
    // An existing rule must keep its value when the user edits another condition.
    if (field === 'platform') {
      choices = Object.fromEntries(Object.entries(choices).filter(([key]) => key === value || searchPlatforms.includes(key)));
    }
    const control = max
      ? `<input class="text-input" type="number" min="1" max="${max}" required value="${esc(value)}">`
      : field === 'artist'
        ? `<input class="text-input" type="text" maxlength="100" placeholder="输入歌手名" required value="${esc(value)}">`
        : `<select class="text-input">${options(choices, value)}</select>`;
    return `<div class="smart-condition">
      <select class="text-input" data-smart-field aria-label="规则类型">${options(Object.fromEntries(Object.entries(fields).map(([key, row]) => [key, row[0]])), field)}</select>
      <label><span class="sr-only">${title}的取值</span>${control}</label>
      ${button('remove', '×', 'aria-label="移除此规则"')}
    </div>`;
  }

  function read() {
    const form = $('form').elements;
    const conditions = [...root.querySelectorAll('.smart-condition')].map(row => {
      const field = row.querySelector('[data-smart-field]').value;
      const value = row.querySelector('label input, label select').value;
      return { field, value: field === 'liked' ? value === 'true' : fields[field][2] ? Number(value) : value.trim() };
    });
    return { name: form.listName.value.trim(), mode: form.mode.value, conditions,
      sort: form.sort.value, limit: Number(form.limit.value), dedupe: form.dedupe.checked };
  }

  function edit(list, rule = list?.rule || preset(presets[0])) {
    selected = list;
    const saved = Object.fromEntries(lists.map(item => [item.id, item.rule.name]));
    const browserOptions = drafts.length ? '<optgroup label="此浏览器的规则">' +
      options(Object.fromEntries(drafts.map(item => ['draft:' + item.id, item.rule.name])), '') + '</optgroup>' : '';
    root.innerHTML = `
      <div class="smart-row">
        <select class="text-input" aria-label="我的智能歌单" data-smart-list>${options({ '': '新建智能歌单', ...saved }, list?.id || '')}${browserOptions}</select>
        ${button('new', '新建')}${list ? button('delete', '删除') : ''}
      </div>
      <div class="smart-templates" aria-label="歌单模板">${presets.map(([title], i) => button('template', title, 'data-template="' + i + '"')).join('')}</div>
      <form autocomplete="off">
        <label class="smart-name">歌单名称<input class="text-input" name="listName" required maxlength="80" value="${esc(rule.name)}"></label>
        <div class="smart-row">
          <label>符合<select class="text-input" name="mode">${options({ all: '全部规则', any: '任一规则' }, rule.mode)}</select></label>
          ${button('add', '＋ 添加规则')}
        </div>
        <div class="smart-conditions">${rule.conditions.map(condition).join('')}</div>
        <div class="smart-row">
          <label>排序<select class="text-input" name="sort">${options(sorts, rule.sort)}</select></label>
          <label>最多选取（首）<input class="text-input" name="limit" type="number" min="1" max="2000" required value="${rule.limit}"></label>
        </div>
        <label class="smart-check"><input name="dedupe" type="checkbox" ${rule.dedupe ? 'checked' : ''}>合并同版歌曲（网易云与 QQ）</label>
        <small>${local ? '用已加载的收藏、最近播放和歌单筛选。规则仅保存在此浏览器。'
          : '来自我的收藏、最近播放、独听记录和个人歌单。次数统计最近 50 次确认听完的独听，按歌曲编号计算。每一天按 24 小时算，缺少日期时不匹配时间条件。'}</small>
        <div class="smart-row">
          ${button('refresh', '刷新预览')}
          <button type="submit" class="button primary">${local ? '保存到此浏览器' : list ? '保存修改' : '保存智能歌单'}</button>
        </div>
      </form>
      <div role="alert"></div>
      <section class="smart-preview" aria-label="歌曲预览"></section>`;
    schedule(0);
    $('[data-smart-list]').focus({ preventScroll: true });
    root.closest('dialog').scrollTop = 0;
  }

  function results() {
    const { items, total } = preview;
    const start = page * 30;
    const room = client.getState().playbackScope !== 'solo';
    const first = items.findIndex(row => !row.unavailable);
    $('.smart-preview').innerHTML = `
      <div class="smart-row"><strong role="status">已选 ${items.length} 首 · 匹配 ${total} 首</strong></div>
      ${items.length ? local
        ? '<small>独听时可逐首播放。更新服务器后可播放全部或生成普通副本。</small>'
        : `<div class="smart-row">
          ${button('play', '播放全部', room || first < 0 ? 'disabled' : '', 'primary')}
          ${button('copy', '生成普通副本')}
        </div>
        <small>${room ? '返回独听后可播放。' : '播放将替换个人待播列表。'}普通副本保留当前顺序，可单独编辑。</small>` : ''}
      ${items.length ? `<ol start="${start + 1}">${items.slice(start, start + 30).map((row, index) => {
        const detail = [row.artist || '未知艺术家', platformName(row.platform)];
        if (!local) detail.push(row.plays ? '听完 ' + row.plays + ' 次' : '无确认听完记录');
        if (row.liked) detail.push(row.likedAt ? '收藏于 ' + new Date(row.likedAt).toLocaleDateString('zh-CN') : '已喜欢');
        if (row.last) detail.push('上次听完 ' + new Date(row.last).toLocaleDateString('zh-CN'));
        return `<li><div><strong>${esc(row.title)}</strong><small>${esc(detail.join(' · '))}</small></div>
          ${button('track', row.unavailable ? '只读' : '播放', `data-index="${start + index}" aria-label="播放 ${esc(row.title)}" ${room || row.unavailable ? 'disabled' : ''}`)}</li>`;
      }).join('')}</ol>
      ${items.length > 30 ? `<div class="smart-row">${button('previous', '上一页', page ? '' : 'disabled')}
        <span>${page + 1} / ${Math.ceil(items.length / 30)}</span>${button('next', '下一页', start + 30 >= items.length ? 'disabled' : '')}</div>` : ''}`
      : '<small>暂时没有匹配的歌曲。可以调整条件或改用「任一规则」。</small>'}`;
  }

  async function refresh() {
    if (!active() || !$('form')) return;
    const rule = read();
    if (!rule.name || !$('form').checkValidity() || rule.conditions.some(row => row.value === '')) {
      $('.smart-preview').textContent = '填写完整后即可预览。';
      return;
    }
    const attempt = controller = new AbortController();
    try {
      const data = await request('preview', { rule }, attempt.signal);
      if (!active() || attempt.signal.aborted) return;
      preview = { ...data, rule };
      page = 0;
      results();
    } catch (err) {
      if (active() && !attempt.signal.aborted) $('.smart-preview').textContent = err.message;
    }
  }

  function schedule(delay = 450) {
    clearTimeout(timer);
    controller?.abort();
    preview = null;
    error('');
    const count = $('.smart-conditions').childElementCount;
    $('[data-smart=add]').disabled = count >= 10;
    root.querySelectorAll('[data-smart=remove]').forEach(btn => { btn.disabled = count <= 1; });
    $('.smart-preview').innerHTML = '<span role="status">正在匹配歌曲…</span>';
    timer = setTimeout(refresh, delay);
  }

  function confirmAction(action) {
    controller?.abort();
    clearTimeout(timer);
    const deleting = action === 'delete';
    const box = document.createElement('div');
    box.className = 'smart-confirm';
    box.innerHTML = deleting ? `<strong>删除《${esc(selected.rule.name)}》？</strong>${local ? '' : '<small>已生成的普通副本仍会保留。</small>'}`
      : `<label>普通歌单名称<input class="text-input" maxlength="80" required value="${esc([...read().name].slice(0, 36).join(''))} · 副本"></label>`;
    box.innerHTML += `<div class="smart-row">${button('cancel', '取消')}${button('confirm-' + action, deleting ? '确认删除' : '保存副本', '', 'primary')}</div>`;
    $('[role=alert]').before(box);
    root.querySelectorAll(':scope > .smart-row, .smart-templates').forEach(row => { row.hidden = true; });
    $('form').hidden = true;
    $('.smart-preview').hidden = true;
    box.querySelector('input, button').focus();
  }

  async function load() {
    root.innerHTML = '<div role="alert"></div><span role="status">正在读取智能歌单…</span>';
    try {
      let data;
      try {
        data = await request('list');
      } catch (err) {
        if (!active() || err.status !== 404 || err.code !== 'not-found') throw err;
        // Switch only on a missing read endpoint. Never replay a failed mutation.
        local = browserSmartPlaylists(owner, () => client.smartPlaylistLibrary());
        fields = Object.fromEntries(Object.entries(allFields).filter(([key]) => supportsBrowserField(key)));
        sorts = Object.fromEntries(browserSorts.map(key => [key, allSorts[key]]));
        presets = [
          ['我的喜欢', 'liked', true, 'library'],
          ['最近播放', 'source', 'history', 'library'],
          ['歌手精选', 'artist', '', 'title'],
        ];
        data = local('list');
      }
      if (!active()) return;
      lists = data.lists;
      if (!local) {
        // A browser rule becomes an account rule only after an explicit save.
        try { drafts = browserSmartPlaylists(owner)('list').lists; }
        catch { drafts = []; }
      }
      edit(lists[0]);
    } catch (err) {
      if (!active()) return;
      root.querySelector('[role=status]').remove();
      root.insertAdjacentHTML('beforeend', button('retry', '重试'));
      error(err.message);
    }
  }

  async function run(action, target) {
    if (busy || !active() || ($('.smart-confirm') && !['cancel', 'confirm-copy', 'confirm-delete'].includes(action))) return;
    if (action === 'retry') return load();
    if (local && ['play', 'copy', 'confirm-copy'].includes(action)) return;
    if (action === 'new') return edit(null);
    if (action === 'template') return edit(null, preset(presets[Number(target.dataset.template)]));
    if (action === 'refresh') {
      if ($('form').reportValidity()) schedule(0);
      return;
    }
    if (action === 'add') {
      $('.smart-conditions').insertAdjacentHTML('beforeend', condition({ field: 'artist', value: '' }));
      $('.smart-condition:last-child input').focus();
      return schedule();
    }
    if (action === 'remove') {
      target.closest('.smart-condition').remove();
      $('[data-smart=add]').focus();
      return schedule();
    }
    if (action === 'previous' || action === 'next') {
      page += action === 'next' ? 1 : -1;
      results();
      $('.smart-preview').scrollIntoView({ block: 'start' });
      return;
    }
    if (action === 'copy' || action === 'delete') return confirmAction(action);
    if (action === 'cancel') {
      $('.smart-confirm').remove();
      root.querySelectorAll(':scope > .smart-row, .smart-templates').forEach(row => { row.hidden = false; });
      $('form').hidden = $('.smart-preview').hidden = false;
      error('');
      $('[data-smart-list]').focus();
      if (!preview) schedule(0);
      return;
    }

    busy = true;
    root.inert = true;
    error('');
    try {
      if (action === 'save') {
        const { list } = await request('save', { rule: read(), id: selected?.id, revision: selected?.revision });
        if (!active()) return;
        lists = [list, ...lists.filter(entry => entry.id !== list.id)];
        edit(list);
        notify(local ? '已保存到此浏览器' : '已保存智能歌单');
      } else if (action === 'confirm-delete') {
        await request('delete', { id: selected.id, revision: selected.revision });
        if (!active()) return;
        lists = lists.filter(entry => entry.id !== selected.id);
        edit(lists[0]);
        notify('已删除智能歌单');
      } else if (preview) {
        const source = local ? null : { kind: 'smart', owner, id: preview.id, rule: preview.rule };
        if (action === 'confirm-copy') {
          const name = $('.smart-confirm input').value.trim();
          if (!name) throw new Error('请输入普通歌单名称。');
          const key = JSON.stringify([source.id, name]);
          if (snapshotKey !== key) {
            snapshotKey = key;
            snapshotId = newPlaylistRequestId();
          }
          await client.createPlaylist(name, snapshotId, source);
          if (active()) {
            await close();
            notify('已在「我的歌单」生成普通副本');
          }
        } else if (action === 'play' || action === 'track') {
          const item = action === 'play' ? preview.items.find(row => !row.unavailable) : preview.items[target.dataset.index];
          if (await play(source, item.id) && active()) await close();
        }
      }
    } catch (err) {
      if (active()) error(err.message);
    } finally {
      busy = false;
      root.inert = false;
    }
  }

  root.addEventListener('submit', event => { event.preventDefault(); void run('save'); }, { signal });
  root.addEventListener('click', event => {
    const target = event.target.closest('[data-smart]');
    if (target && !target.disabled) void run(target.dataset.smart, target);
  }, { signal });
  root.addEventListener('change', event => {
    const target = event.target;
    if (target.matches('[data-smart-list]')) {
      const draft = drafts.find(row => 'draft:' + row.id === target.value);
      if (draft) return edit(null, draft.rule);
      return edit(lists.find(row => row.id === target.value));
    }
    if (!target.matches('[data-smart-field]')) return;
    const field = target.value;
    const choices = fields[field][1];
    const value = typeof choices === 'object' ? Object.keys(choices)[0] : choices;
    const row = target.closest('.smart-condition');
    const position = [...row.parentElement.children].indexOf(row);
    row.outerHTML = condition({ field, value });
    $('.smart-conditions').children[position].querySelector('select').focus();
    schedule();
  }, { signal });
  root.addEventListener('input', event => {
    if (event.target.closest('form') && !event.target.matches('[data-smart-field]')) schedule();
  }, { signal });

  function signature(state) {
    return JSON.stringify([state.scopeVersion, state.liked, state.history, state.soloListenVersion,
      state.playlists.map(list => [list.id, list.updatedAt])]);
  }
  let previous = signature(client.getState());
  const unsubscribe = client.subscribe(state => {
    if (!active()) {
      if (root.isConnected && dialog.open) dialog.close();
      return cleanup();
    }
    const current = signature(state);
    if (previous !== current && !busy && $('form') && !$('.smart-confirm')) schedule();
    previous = current;
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && active() && !busy && $('form') && !$('.smart-confirm')) schedule(0);
  }, { signal });

  function cleanup() {
    unsubscribe();
    lifetime.abort();
    controller?.abort();
    clearTimeout(timer);
    if (root.isConnected) root.remove();
  }
  dialog.addEventListener('close', cleanup, { once: true, signal });
  void load();
}
