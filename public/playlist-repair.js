import { incomplete, repairDuplicates, changesFor, versionReport } from './playlist-repair-model.js';

const pageSize = 20;
const statusNames = { available: '可播', preview: '仅试听', removed: '已下架', auth: '需重新授权', unverified: '待确认', unavailable: '暂不可完整播放' };
const missingEndpoint = error => error.status === 404 && error.code === 'not-found';
const platforms = { qq: 'QQ 音乐', netease: '网易云', kugou: '酷狗', bodian: '波点', bilibili: 'B 站' };
const fields = { cover: '封面', album: '专辑', artist: '歌手', duration: '时长', title: '歌名' };
const esc = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const source = item => esc(Object.hasOwn(platforms, item.platform) ? platforms[item.platform] : item.platform);
const button = (id, text, primary = false) =>
  `<button type="button" data-repair="${id}" class="button ${primary ? 'primary' : 'outline'}">${text}</button>`;
const pending = ms => new Promise(resolve => setTimeout(resolve, ms));

function optionLabel(item) {
  if (item.fields) return '补' + item.fields.map(field => fields[field]).join('、') + (item.fields.includes('album') ? ' · ' + esc(item.album) : '');
  return [item.better ? '更高音质' : '同版', source(item), esc(item.quality), esc(item.album), esc(item.duration) + ' 秒'].filter(Boolean).join(' · ');
}

export function mountPlaylistRepair(panel, playlist, request, current, { onProgress, onClose, minimize, end } = {}) {
  const { tracks } = playlist;
  const duplicates = repairDuplicates(tracks);
  const results = new Map();
  const selected = new Map();
  let scan;
  let basic = false;
  let page = 0;
  let preview = false;
  let running;
  let saving = false;
  let copy;
  let finished = false;
  let disposed = false;
  let paused = false;
  let interrupted = false;
  let whole = false;
  let timer;
  const dialog = panel.closest('dialog');
  panel.innerHTML = `<div class="repair-heading"><strong data-name></strong>
      ${button('end', '结束查询')}</div>
    <div data-controls>
      <div class="repair-tools">${button('background', '后台查询全部', true)}${button('scan', '查询本页')}
        ${button('pause', '暂停')}${button('retry', '复查本页')}</div>
      <div class="repair-meter"><progress max="${tracks.length}" value="0" aria-label="歌单可用性查询进度"></progress>
        <span data-progress role="status"></span></div>
      <small>收起后可在「我的音乐」查看进度。刷新页面或退出登录会结束查询。</small>
    </div>
    <small data-basic hidden>当前仅支持查询播放状态和比较同版音质。补全资料和生成修复副本需等服务端更新。</small>
    <div data-summary></div>
    <div class="repair-tools" data-batch>${button('remove', '勾选重复')}${button('metadata', '勾选补资料')}
      ${button('better', '勾选高音质')}${button('clear', '清空选择')}</div>
    <ul class="playlist-organizer-list" aria-label="查询结果"></ul>
    <div class="repair-tools" data-pager>${button('prev', '上一页')}<span data-page></span>${button('next', '下一页')}</div>
    <span class="form-error" role="alert"></span>
    <div class="repair-tools" data-footer></div>`;
  const find = query => panel.querySelector(query);
  const control = id => find(`[data-repair="${id}"]`);
  const list = find('ul');
  const error = find('[role="alert"]');
  const progress = find('[data-progress]');
  find('[data-name]').textContent = playlist.name;
  const alive = () => !disposed && !finished && current();
  const visible = () => panel.isConnected && dialog.open;
  const indices = tracks.map((_, index) => index);
  const missing = new Set(indices.filter(index => incomplete(tracks[index])));
  const chunks = rows => rows.slice(page * pageSize, (page + 1) * pageSize);
  const fresh = row => row && row.until > Date.now();
  const undoable = item => item?.repairCreatedAt === item?.updatedAt && item?.platform === 'custom';

  function row(index) {
    const track = tracks[index];
    const result = results.get(index);
    const keep = duplicates.get(index);
    const chosen = selected.get(index);
    const options = result?.options || [];
    const status = !result ? '未查询' : fresh(result) ? statusNames[result.status]
      : '上次' + statusNames[result.status] + ' · 需复查';
    const notes = [source(track), status, fresh(result) && esc(result.quality), missing.has(index) && '元信息不全',
      keep !== undefined && `重复 · 对应第 ${keep + 1} 首`].filter(Boolean);
    const check = (key, label, disabled = false) => `<label><input type="checkbox" data-index="${index}" value="${esc(key)}"
      aria-label="${esc(track.title)}，${label}" ${chosen === key ? 'checked' : ''} ${disabled ? 'disabled' : ''}><span>${label}</span></label>`;
    return `<li><strong>${index + 1}. ${esc(track.title)}</strong> · ${esc(track.artist)}
      <small>${notes.join(' · ')}</small>
      ${keep !== undefined ? check('remove', '移除这首，保留第 ' + (keep + 1) + ' 首') : ''}
      ${options.map(item => check(item.key, optionLabel(item) + (fresh(item) ? '' : ' · 已过期'), !fresh(item))).join('')}
      </li>`;
  }

  function difference({ index, before, keep, option }) {
    const after = keep !== undefined ? `移除重复项，保留第 ${keep + 1} 首` : optionLabel(option);
    return `<li><strong>${index + 1}. ${esc(before.title)}</strong> · ${esc(before.artist)}
      <small>${source(before)} · ${esc(before.album || '未知专辑')} · ${before.duration || 0} 秒</small>
      <span class="repair-change">→ ${after}</span></li>`;
  }

  function updateProgress() {
    const count = results.size;
    const done = count === tracks.length;
    const label = running ? '查询中' : paused ? '已暂停'
      : interrupted ? '已中断' : done ? '查询完成' : count ? '本页完成' : '待查询';
    const text = `${label} · 已查 ${count} / ${tracks.length} 首`;
    if (progress.textContent !== text) progress.textContent = text;
    find('progress').value = count;
    onProgress?.(running || count || paused || interrupted || selected.size
      ? { count, total: tracks.length, label, running: !!running } : null);
  }

  function tools() {
    const slice = chunks(indices);
    const count = slice.filter(i => results.has(i)).length;
    updateProgress();
    control('background').hidden = !minimize || (!running && results.size === tracks.length);
    control('background').textContent = running ? '收起到后台' : results.size ? '后台继续查询' : '后台查询全部';
    control('end').hidden = !end || saving || !(running || results.size || selected.size || paused || interrupted);
    control('scan').hidden = !!running;
    control('scan').disabled = !!running || count === slice.length;
    control('scan').textContent = count && count < slice.length ? '继续查询' : '查询本页';
    control('retry').hidden = !!running;
    control('retry').disabled = !!running || !count;
    control('pause').hidden = !running;
    for (const id of ['prev', 'next']) control(id).disabled = saving ||
      (id === 'prev' ? page === 0 : (page + 1) * pageSize >= (preview ? selected.size : tracks.length));
    for (const id of ['better', 'metadata', 'remove']) {
      control(id).disabled = !slice.some(i => id === 'remove' ? duplicates.has(i)
        : results.get(i)?.options.some(item => fresh(item) && (id === 'better' ? item.better : item.fields)));
    }
    control('clear').disabled = !selected.size;
    const footer = find('[data-footer]');
    find('[data-basic]').hidden = !basic;
    control('metadata').hidden = basic;
    if (preview) {
      footer.innerHTML = button('back', '返回修改') + (basic ? '' : button('save', saving ? '保存中…' : '生成修复副本', true));
      control('back').disabled = saving;
      if (control('save')) control('save').disabled = saving;
    } else {
      footer.innerHTML = button('preview', `预览差异 · ${selected.size}`, true)
        + (!basic && undoable(playlist) ? button('undo', '撤销此副本') : '');
      control('preview').classList.toggle('wide', !control('undo'));
      control('preview').disabled = !!running || !selected.size;
      if (control('undo')) control('undo').disabled = !!running;
    }
  }

  function draw(reset = false) {
    if (!visible()) return updateProgress();
    const y = reset ? 0 : list.scrollTop;
    const changes = preview ? changesFor(tracks, duplicates, results, selected) : [];
    const total = preview ? changes.length : tracks.length;
    const pages = Math.max(1, Math.ceil(total / pageSize));
    page = Math.min(page, pages - 1);
    find('[data-page]').textContent = `${page + 1} / ${pages}`;
    find('[data-pager]').hidden = pages < 2;
    find('[data-controls]').hidden = find('[data-batch]').hidden = preview;
    const summary = find('[data-summary]');
    if (preview) {
      const removed = changes.filter(item => item.keep !== undefined).length;
      summary.textContent = basic
        ? `预览替换 ${changes.length - removed} 首，去重 ${removed} 首。原歌单未修改。`
        : `将修改 ${changes.length - removed} 首，去重 ${removed} 首。自建副本保留 ${tracks.length - removed} 首，沿用原顺序。`;
      list.innerHTML = chunks(changes).map(difference).join('');
    } else {
      const counts = Object.fromEntries(Object.keys(statusNames).map(key => [key, 0]));
      for (const item of results.values()) counts[item.status]++;
      summary.textContent = [...Object.entries(counts).filter(([, n]) => n > 0).map(([key, n]) => statusNames[key] + ' ' + n),
        '重复 ' + duplicates.size, '元信息不全 ' + missing.size].join(' · ');
      if (results.size && [...results.values()].some(item => !fresh(item))) {
        summary.textContent += '。统计含上次查询结果，过期候选将在预览前复查。';
      }
      list.innerHTML = chunks(indices).map(row).join('');
    }
    list.scrollTop = y;
    tools();
  }

  async function checkVersion(index, signal) {
    const track = tracks[index];
    try {
      return versionReport(track, await request('versions', { index }, signal));
    } catch (cause) {
      // One stale library entry must not block the rest of the page.
      if (cause.code === 'unknown-track') return versionReport(track, []);
      throw cause;
    }
  }

  async function check(rows, full = false) {
    const controller = new AbortController();
    whole = full;
    paused = interrupted = false;
    running = controller;
    const { signal } = controller;
    tools();
    try {
      if (!scan && !basic) {
        try {
          ({ scan } = await request('start', {}, signal));
        } catch (cause) {
          if (!missingEndpoint(cause) || !alive() || signal.aborted) throw cause;
          basic = true;
          tools();
        }
      }
      for (const index of rows) {
        if (!alive() || signal.aborted) break;
        const started = Date.now();
        const result = basic
          ? await checkVersion(index, signal)
          : await request('check', { scan, index }, signal);
        if (!alive() || signal.aborted) break;
        for (const item of [result, ...result.options]) item.until = started + item.ttl;
        results.set(index, result);
        const chosen = selected.get(index);
        if (chosen && chosen !== 'remove' && !result.options.some(item => item.key === chosen)) {
          selected.delete(index);
          error.textContent = '有候选已失效，已取消对应勾选，请重新核对。';
        }
        if (visible() && Math.floor(index / pageSize) === page) draw();
        else updateProgress();
        if (index !== rows.at(-1)) await pending(300);
      }
    } catch (cause) {
      if (alive() && !signal.aborted) {
        interrupted = true;
        if (cause.code === 'repair-expired') {
          scan = undefined;
          selected.clear();
          results.clear();
          draw();
        }
        error.textContent = missingEndpoint(cause) ? '当前服务暂不支持这项查询，仍可检查重复和缺失资料。'
          : cause.message || '网络中断，请继续查询。';
      }
    } finally {
      running = null;
      if (alive()) {
        paused = signal.aborted;
        draw();
      }
    }
  }

  function finish(message, target) {
    finished = true;
    copy = target;
    panel.innerHTML = '<strong role="status"></strong>' + (target ? button('undo', '撤销本次修复') : '') + '<span class="form-error" role="alert"></span>';
    find('strong').textContent = message;
  }

  async function commit(undo) {
    saving = true;
    panel.querySelectorAll('button').forEach(item => { item.disabled = true; });
    try {
      if (undo) {
        await request('undo', {}, undefined, copy || playlist);
        if (current()) finish('已撤销，修复副本已移除。');
      } else {
        const { playlist: saved } = await request('save', { scan, actions: [...selected] });
        if (current()) finish(`已在我的音乐生成「${saved.name}」，共 ${saved.tracks.length} 首。`, saved);
      }
    } catch (cause) {
      if (current()) {
        if (!undo && cause.code === 'repair-recheck') {
          preview = false;
          draw(true);
        }
        find('[role="alert"]').textContent = missingEndpoint(cause)
          ? '当前服务暂不支持修改副本，请刷新歌单后重试。' : cause.message || '未收到保存结果，请重试。';
        if (finished) control('undo').disabled = false;
        else {
          saving = false;
          tools();
        }
      }
    } finally { saving = false; }
  }

  list.addEventListener('change', event => {
    const input = event.target;
    if (input.type !== 'checkbox') return;
    const index = Number(input.dataset.index);
    if (input.checked) selected.set(index, input.value);
    else selected.delete(index);
    for (const other of input.closest('li').querySelectorAll('input')) if (input !== other) other.checked = false;
    tools();
  });
  function resetEndConfirmation() {
    if (control('end')?.hasAttribute('data-confirm')) {
      control('end').removeAttribute('data-confirm');
      control('end').textContent = '结束查询';
    }
  }

  panel.addEventListener('click', async event => {
    const action = event.target.closest('[data-repair]')?.dataset.repair;
    if (!action || saving || disposed || !current() || (basic && ['save', 'undo', 'metadata'].includes(action))) return;
    if (action !== 'end') resetEndConfirmation();
    if (action === 'pause') return running?.abort();
    if (running && !['background', 'end', 'prev', 'next'].includes(action)) return;
    if (!running && action !== 'end') find('[role="alert"]').textContent = '';
    if (action === 'background') {
      if (!running && results.size < tracks.length) {
        error.textContent = '';
        void check(indices.filter(i => !results.has(i)), true);
      }
      minimize?.(dialog);
      return;
    }
    if (action === 'end') {
      if (!control('end').dataset.confirm) {
        control('end').dataset.confirm = 'true';
        control('end').textContent = '确认结束并清空';
        return;
      }
      end?.(dialog);
      return;
    }
    if (action === 'undo') {
      if (running) return;
      if (!control('undo').hasAttribute('data-confirm')) {
        control('undo').dataset.confirm = 'true';
        control('undo').textContent = '确认移除修复副本';
        return;
      }
      return void commit(true);
    }
    if (action === 'save') {
      if (!preview || !scan) return;
      return void commit(false);
    }
    if (action === 'scan' || action === 'retry') {
      if (!running) void check(chunks(indices).filter(i => action === 'retry' || !results.has(i)));
      return;
    }
    if (action === 'clear') selected.clear();
    if (['remove', 'metadata', 'better'].includes(action)) {
      for (const i of chunks(indices)) {
        if (selected.has(i)) continue;
        if (action === 'remove' && duplicates.has(i)) selected.set(i, 'remove');
        const opt = results.get(i)?.options.find(item => fresh(item) && (action === 'better' ? item.better : action === 'metadata' && item.fields));
        if (opt) selected.set(i, opt.key);
      }
    }
    if (action === 'preview') {
      const stale = [...selected].filter(([i, key]) => key !== 'remove' &&
        !fresh(results.get(i)?.options.find(item => item.key === key))).map(([i]) => i);
      if (stale.length) {
        error.textContent = '部分候选已过期，正在复查。完成后请再次预览。';
        return void check(stale);
      }
      // Duplicate-only previews may be opened before the first online check.
      if (!scan && !basic) {
        await check([]);
        if (!alive() || (!scan && !basic) || !selected.size) return;
      }
      preview = true;
      page = 0;
    }
    if (action === 'back') {
      preview = false;
      page = Math.floor((selected.keys().next().value || 0) / pageSize);
    }
    if (action === 'next') page++;
    if (action === 'prev') page--;
    draw(true);
    if (['preview', 'back'].includes(action)) control(preview ? 'back' : 'preview').focus();
  });
  function dispose() {
    disposed = true;
    clearInterval(timer);
    running?.abort();
    results.clear();
    selected.clear();
    panel.remove();
  }

  function show() {
    if (disposed || finished) return;
    resetEndConfirmation();
    clearInterval(timer);
    dialog.addEventListener('close', () => {
      if (disposed || (visible() && onClose)) return;
      clearInterval(timer);
      if (!current() || !onClose) dispose();
      else onClose();
    }, { once: true });
    if (!saving) draw();
    timer = setInterval(() => {
      if (!alive() || !visible()) clearInterval(timer);
      else if (!preview && !running && !panel.contains(panel.ownerDocument.activeElement) &&
          chunks(indices).some(i => results.has(i) && !fresh(results.get(i)))) draw();
    }, 5000);
  }
  show();
  return { dispose, show, get busy() { return saving; }, get finished() { return finished; } };
}
