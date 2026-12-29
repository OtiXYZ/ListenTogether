import { audioBlob, fingerprint, openLocalStore, readSource } from './local-music-store.js';
import { pickLocal, inputSources, dropSources, importLocal } from './local-music-import.js';
import { cleanText, cover } from './local-music-tags.js';
import { artistName, completeLocalInfo, findLocalLrc, findLocalMatches, localQuery, matchPlayingLrc, missingInfo } from './local-music-match.js';
import { formatTime } from './room-client.js';

const collator = new Intl.Collator('zh-CN', {numeric:true, sensitivity:'base'});

export function canUseLocalMusic(state) {
  return state.playbackScope === 'solo' && !state.scopeChanging && !state.joinedRoom;
}

// Keep these rows outside RoomClient's catalog, queue, and playlist requests.
export function localEntries(rows, playlistId) {
  return rows.filter(row => row.playlistIds?.includes(playlistId));
}

const fields = [
  ['title','歌名'], ['artist','歌手'], ['album','专辑'],
  ['year','发行年份'], ['number','曲序'], ['genre','流派'],
];

function fieldInput([key,label]) {
  return `<label>${label}<input class="text-input" name="${key}" maxlength="160" ${key === 'title' ? 'required' : ''}></label>`;
}

// Only the two player views see this projection. Never add device tracks to RoomClient.
export function localPlaybackState(row, media, cover, queue, loop) {
  const index = queue.indexOf(row.id);
  const track = { id:row.id, platform:'local', title:row.title, artist:row.artist, album:row.album,
    duration:row.duration, cover };
  return {
    track, current:track, currentId:row.id, solo:true, playbackScope:'solo', connected:true,
    playing:!media.paused, elapsed:media.currentTime,
    canPrevious:loop || index > 0, canSkip:loop || index + 1 < queue.length,
    status:{ currentId:row.id, kind:'full', state:media.paused ? 'paused' : 'playing' },
    localAudio:{ trackId:row.id, currentTime:media.currentTime, readyState:media.readyState,
      paused:media.paused, error:Boolean(media.error) },
  };
}

export function createLocalMusic({ client, dock, openDialog, dialogHeader, interruptOnline, notify, invalidate, onPlayback, icon, newPlaylistRequestId }) {
  const username = client.getState().user.username;
  const autoKey = 'tongpin-local-lrc:' + encodeURIComponent(username);
  let autoLrc = false, lyricSearch;
  try { autoLrc = localStorage.getItem(autoKey) === '1'; } catch { /* Session only. */ }
  const inputs = { files:document.createElement('input'), folder:document.createElement('input') };
  for (const input of Object.values(inputs)) {
    input.type = 'file';
    input.multiple = true;
    input.hidden = true;
    dock.append(input);
  }
  inputs.files.accept = '.mp3,.flac,.wav,.m4a,.ogg,.opus,.aac,.lrc,.txt';
  inputs.folder.setAttribute('webkitdirectory','');
  const media = new Audio();
  media.preload = 'metadata';
  const lifetime = new AbortController();
  const active = () => !lifetime.signal.aborted;
  const byId = new Map();
  const rowById = id => byId.get(id);
  const artwork = new Map();
  let store, job, rows = [], queue = [], current = null;
  let pending = null, url = '', mode = 0, continuation = null;
  let dialog, sort = 'added', queueView = false, revision = 0;
  const order = ['顺序播放','列表循环','单曲循环'];
  const report = message => {
    const status = dialog?.open && dialog.querySelector('.lm-status');
    if (status) status.textContent = message;
    else if (active()) notify(message);
  };

  function collection(playlistId) {
    if (!canUseLocalMusic(client.getState())) return [];
    if (playlistId) return localEntries(rows, playlistId);
    if (queueView) return queue.map(rowById).filter(Boolean);
    return [...rows].sort((a,b) => {
      if (sort === 'added') return b.added - a.added;
      if (sort === 'duration') return a.duration - b.duration;
      return collator.compare(a[sort], b[sort]) || collator.compare(a.title, b.title);
    });
  }

  function art(row) {
    if (!row?.cover) return '';
    if (!artwork.has(row.id)) artwork.set(row.id, URL.createObjectURL(row.cover));
    return artwork.get(row.id);
  }

  function render() {
    if (!active()) return;
    if (dialog?.open && dialog.querySelector('[data-lm="order"]')) {
      if (!current) dialog.close();
      else {
        dialog.querySelector('[data-lm="order"]').textContent = order[mode];
        for (const button of dialog.querySelectorAll('[data-lm="queued"]')) {
          button.setAttribute('aria-current', String(button.dataset.id === current));
        }
      }
    }
    revision++;
    invalidate();
  }

  function seek(seconds) {
    if (!current || !Number.isFinite(seconds) || media.readyState < 1) return;
    media.currentTime = Math.max(0, Math.min(seconds, media.duration));
  }

  function stop() {
    continuation = null;
    if (!pending) return;
    pending.abort();
    pending = current = null;
    media.pause();
    media.removeAttribute('src');
    media.load();
    if (url) URL.revokeObjectURL(url);
    url = '';
    render();
  }

  async function reload() {
    rows = await store.list();
    if (!active()) return;
    const previous = [...artwork.values()];
    artwork.clear();
    byId.clear();
    for (const row of rows) byId.set(row.id, row);
    queue = queue.filter(rowById);
    if (current && !rowById(current)) stop();
    else render();
    previous.forEach(value => URL.revokeObjectURL(value));
  }

  function show(title, content) {
    dialog = openDialog('local-music', dialogHeader('local-music',title) +
      '<div class="dialog-body lm-body">' + content + '<div class="lm-status" role="status"></div></div>', { slide:'up' });
    dialog.onclick = event => {
      const button = event.target.closest('[data-lm]');
      if (button) void handle(button.dataset.lm, button.dataset.id);
    };
    return dialog;
  }

  async function work(fn) {
    if (job || !active() || !store || !canUseLocalMusic(client.getState())) return;
    job = new AbortController();
    const signal = job.signal;
    const tools = dialog?.querySelector('.lm-import-tools');
    const options = dialog?.querySelectorAll('.lm-auto input') || [];
    for (const option of options) option.disabled = true;
    if (tools) {
      for (const button of dialog.querySelectorAll('.lm-tools button, .lm-note button')) button.disabled = true;
      tools.querySelector('[data-lm="cancel"]').hidden = false;
      tools.querySelector('[data-lm="cancel"]').disabled = false;
    }
    const form = dialog?.querySelector('form');
    const submit = form?.querySelector('[type=submit]');
    if (submit) submit.disabled = true;
    try {
      await fn(signal);
    } catch (error) {
      if (active()) report(signal.aborted ? '已取消，已完成的导入已保存。' : error.name === 'Error' ? error.message : '操作失败，请检查权限与存储空间后重试。');
    } finally {
      job = null;
      for (const option of options) option.disabled = false;
      if (tools?.isConnected) {
        for (const button of dialog.querySelectorAll('.lm-tools button, .lm-note button')) button.disabled = false;
        tools.querySelector('[data-lm="cancel"]').hidden = true;
      }
      if (submit) submit.disabled = false;
      if (active()) {
        try { await reload(); } catch { report('读取本地音乐失败，请重试。'); }
      }
    }
  }

  function importDialog() {
    lyricSearch?.abort();
    const folder = window.showDirectoryPicker || 'webkitdirectory' in inputs.folder;
    show('导入本地音乐', `
      <div class="lm-tools lm-import-tools">
        <button class="button primary" data-lm="files">选择文件</button>
        ${folder ? '<button class="button outline" data-lm="folder">选择文件夹</button>' : ''}
        <button class="button outline" data-lm="refresh">刷新曲库</button>
        <button class="button outline" data-lm="cancel" hidden>取消导入</button>
      </div>
      <label class="lm-auto"><input type="checkbox" name="matchInfo">
        <span>导入或刷新时自动补全歌曲信息<small>用歌名和已知歌手联网搜索，匹配明确时补上歌手、专辑、发行年份、曲序和封面。</small></span>
      </label>
      <label class="lm-auto"><input type="checkbox" name="matchLrc" ${autoLrc ? 'checked' : ''}>
        <span>自动查找 LRC<small>导入、刷新或播放时，用歌名和已知歌手联网补齐缺失的同步歌词。音频留在本机，开关按账号保存在此设备。</small></span>
      </label>
      <p>支持 MP3、FLAC、WAV、M4A、OGG、Opus 和 AAC，单个文件最大 256 MiB。可将音频和同名 LRC 或 TXT 歌词一起拖到这里。</p>
      <details class="lm-note"><summary>文件权限与存储</summary>
        <p>请只导入有权使用的音频。按账号保存在本机浏览器，清除站点数据后需要重新导入。移除歌曲会保留原文件。</p>
        <p>授权导入保存文件引用，权限过期后可在歌曲菜单重新授权。拖放和普通选择会保存副本，原件变化后需重新导入。</p>
        ${window.showOpenFilePicker ? '<button class="button outline" data-lm="copy">普通选择文件</button>' : ''}
        ${window.showDirectoryPicker ? '<button class="button outline" data-lm="copy-folder">普通选择文件夹</button>' : ''}
      </details>
      <details class="lm-errors" hidden><summary>查看跳过原因</summary><ul></ul></details>`);
    dialog.querySelector('[name=matchLrc]').onchange = event => {
      autoLrc = event.target.checked;
      try { localStorage.setItem(autoKey, autoLrc ? '1' : '0'); }
      catch { report('浏览器未允许保存设置，此开关仅本次有效。'); }
    };
  }

  function ingest(items, refresh = false) {
    const optIn = dialog?.querySelector('[name=matchInfo]');
    const info = optIn?.checked;
    const lyrics = dialog?.querySelector('[name=matchLrc]')?.checked;
    const online = dialog?.open && (info || lyrics);
    return work(async signal => {
      if (refresh) items = await store.list();
      const imported = new Set();
      const summary = await importLocal({ items, store, signal, refresh, onSaved:id => imported.add(id),
        progress:(n,total) => report('正在读取 ' + n + ' / ' + total) });
      let result = '';
      if (online && imported.size && optIn.isConnected && dialog.open) {
        const modal = dialog;
        const cancel = () => job?.abort();
        modal.addEventListener('close', cancel);
        try {
          const { filled, failed, pending, lrcCount, lrcFailures } = await completeLocalInfo(client, store, imported, signal,
            (n,total) => report('正在匹配 ' + n + ' / ' + total), { info, lyrics });
          result = (info ? ' · 补全 ' + filled + ' 首' : '') + (lyrics ? ' · 已添加 LRC ' + lrcCount + ' 首' : '') +
            (pending ? ' · 待核对 ' + pending + ' 首' : '') +
            (failed || lrcFailures ? '，部分查询失败，可稍后刷新重试。' : '');
        } finally {
          modal.removeEventListener('close', cancel);
        }
      }
      if (!active()) return;
      const {added,updated,duplicates,skipped,errors} = summary;
      report('新增 ' + added + ' · 更新 ' + updated + ' · 重复 ' + duplicates + ' · 跳过 ' + (skipped + errors.length) + result);
      if (!dialog?.open || !dialog.querySelector('.lm-errors')) return;
      dialog.querySelector('.lm-errors').hidden = !errors.length;
      const messages = dialog.querySelector('.lm-errors ul');
      messages.replaceChildren();
      for (const message of errors.slice(0,20)) {
        const item = document.createElement('li');
        item.textContent = message;
        messages.append(item);
      }
    });
  }

  async function choose(folder, fallback) {
    if (!store || job) return;
    try {
      const selection = pickLocal(folder, inputs, fallback);
      if (selection) {
        const items = await selection;
        if (active()) await ingest(items);
      }
    } catch (error) {
      if (active() && error.name !== 'AbortError') report('选择失败，请展开「导入与权限」使用普通选择。');
    }
  }

  function onlinePlayback(state) {
    return state.playPending || (state.playing && !state.localSoloPaused && !state.soloNeedsTakeover);
  }

  function sync(state) {
    if (state.user?.username !== username) { destroy(); return; }
    if (!canUseLocalMusic(state)) {
      continuation = null;
      hideDropCue();
      job?.abort();
      dialog?.close();
    }
    if (continuation) {
      const { ids, version, online } = continuation;
      if (state.scopeVersion !== version || !online.has(state.currentId) || state.soloNeedsTakeover || state.sleepAfterTrack || state.localSoloPaused) {
        continuation = null;
      } else if (state.soloFinishedNaturally && !state.playing && !state.queue.length) {
        continuation = null;
        const next = ids.find(rowById);
        if (next) void play(rowById(next), ids);
      }
    }
    if (!active()) return;
    if (pending && (!canUseLocalMusic(state) || onlinePlayback(state))) {
      stop();
      report('已停止本地播放。');
    }
    if (media.muted !== state.muted) media.muted = state.muted;
    if (Number.isFinite(state.volume) && media.volume !== state.volume) media.volume = state.volume;
  }

  async function lookupPlayingLyrics(row, playbackSignal) {
    if (!autoLrc || row.lyrics || job || document.querySelector('dialog[open]:not(.lyrics-page)')) return;
    lyricSearch = new AbortController();
    const signal = AbortSignal.any([playbackSignal, lyricSearch.signal]);
    try {
      const text = await matchPlayingLrc(client, store, row, signal);
      if (!text || signal.aborted || current !== row.id || rowById(current) !== row) return;
      row.lyrics = text;
      render();
    } catch {
      // Automatic lookup is optional. The player keeps working offline.
    }
  }

  async function play(row, sequence = queue) {
    if (!row || !active() || !canUseLocalMusic(client.getState())) return;
    // Leave the current view mounted until the successor is ready.
    continuation = null;
    pending?.abort();
    if (current) media.pause();
    const controller = new AbortController();
    pending = controller;
    const valid = () => pending === controller && active() && canUseLocalMusic(client.getState());
    try {
      const source = await store.source(row.id);
      if (!valid()) return;
      const file = await readSource(source);
      if (source.handle && await fingerprint(file, controller.signal) !== row.digest) throw new Error('文件内容已变化，请重新导入');
      if (!valid()) return;
      // Keep online audio running until the selected file is readable and verified.
      interruptOnline();
      client.pauseLocalOutput();
      const snapshot = client.getState();
      if (!canUseLocalMusic(snapshot) || onlinePlayback(snapshot)) {
        stop();
        report('请先暂停在线播放。');
        render();
        return;
      }
      if (!valid()) return;
      queue = sequence.filter(rowById);
      current = row.id;
      if (url) URL.revokeObjectURL(url);
      url = URL.createObjectURL(audioBlob(file, row.format));
      media.src = url;
      media.addEventListener('playing', () => void lookupPlayingLyrics(row, controller.signal),
        { once:true, signal:controller.signal });
      render();
      await media.play();
    } catch (error) {
      if (!valid()) return;
      if (error.name === 'NotAllowedError' && url) { report('请点播放器中的播放键。'); return; }
      stop();
      report(error.name === 'Error' ? error.message : '播放失败，请重新授权或重选文件。');
    }
  }

  function step(delta, natural = false) {
    if (natural && mode === 2) { void play(rowById(current)); return; }
    let next = queue.indexOf(current) + delta;
    if (mode === 1 && queue.length) next = (next + queue.length) % queue.length;
    if (queue[next]) void play(rowById(queue[next]));
    else if (natural) { stop(); report('本地队列已播完。'); }
  }

  media.onended = () => { if (media.ended) step(1, true); };
  media.onerror = () => {
    if (!media.error || !url) return;
    stop();
    report('无法解码，请检查文件或重新授权。');
  };
  const dropCue = document.createElement('div');
  dropCue.className = 'lm-drop-cue';
  dropCue.innerHTML = icon('import') + '<strong>松开即可导入本地音乐</strong><small>支持音频文件、文件夹和同名歌词</small>';
  const hideDropCue = () => dropCue.remove();
  const dragOptions = { signal:lifetime.signal };
  function fileDrag(event) {
    if (!event.dataTransfer?.types.includes('Files')) return;
    const modal = document.querySelector('dialog[open]');
    const importing = modal && modal === dialog && modal.querySelector('.lm-tools');
    if (modal ? !importing : !document.querySelector('.mobile-shell .ms-page [data-lm-library]')) {
      hideDropCue();
      return;
    }
    event.preventDefault();
    if (!canUseLocalMusic(client.getState()) || job || !store) {
      event.dataTransfer.dropEffect = 'none';
      hideDropCue();
      if (event.type === 'drop') notify(job ? '请等当前操作完成。' : '本地音乐库暂不可用。');
      return;
    }
    if (event.type !== 'drop') {
      event.dataTransfer.dropEffect = 'copy';
      if (!dropCue.isConnected) (modal || document.body).append(dropCue);
      return;
    }
    hideDropCue();
    if (!importing) importDialog();
    void ingest(dropSources(event.dataTransfer));
  }
  for (const type of ['dragenter','dragover','drop']) document.addEventListener(type, fileDrag, dragOptions);
  document.addEventListener('dragleave', event => {
    if (!event.relatedTarget) hideDropCue();
  }, dragOptions);
  document.addEventListener('dragend', hideDropCue, dragOptions);
  window.addEventListener('blur', hideDropCue, dragOptions);
  lifetime.signal.addEventListener('abort', hideDropCue, {once:true});

  inputs.files.onchange = inputs.folder.onchange = event => {
    const items = inputSources(event.target.files);
    event.target.value = '';
    if (items.length && canUseLocalMusic(client.getState())) void ingest(items);
  };
  function formDialog(title, body, label, save) {
    const modal = show(title, `<form>${body}
      <p class="form-error" role="alert"></p>
      <div class="settings-actions"><button class="button primary" type="submit">${label}</button></div>
    </form>`);
    const form = modal.querySelector('form');
    form.onsubmit = event => {
      event.preventDefault();
      if (!canUseLocalMusic(client.getState()) || job) return;
      void work(async signal => {
        try {
          await save(form, signal);
          if (form.isConnected) modal.close();
        } catch (error) {
          form.querySelector('.form-error').textContent = error.name === 'Error' ? error.message : '保存失败，请检查本机空间或刷新后重试。';
        }
      });
    };
    return form;
  }

  function edit(row, findLyrics = false) {
    lyricSearch?.abort();
    let matchedCover;
    const form = formDialog('编辑歌曲信息', `
      <div class="lm-fields">${fields.slice(0,2).map(fieldInput).join('')}</div>
      <div class="lm-match">
        <div class="lm-match-bar">
          <small role="status">用歌名联网查询，填上歌手更准确。</small>
          <button class="button outline" type="button" name="lookup">自动补全</button>
        </div>
        <div class="lm-choices"></div>
      </div>
      <div class="lm-fields">${fields.slice(2).map(fieldInput).join('')}</div>
      <div class="lm-cover-row">
        <img class="lm-preview" alt="封面预览" hidden>
        <div class="lm-cover-detail">
          <span>封面图片</span>
          <small role="status" id="lm-cover-name">JPG / PNG · 2 MB 以内</small>
        </div>
        <label class="button outline lm-cover-picker">
          ${icon('import')}选择图片
          <input name="art" type="file" accept="image/jpeg,image/png" aria-label="选择封面图片" aria-describedby="lm-cover-name">
        </label>
      </div>
      <div class="lm-lrc">
        <div class="lm-match-bar">
          <label for="lm-lrc-text">歌词</label>
          <button class="button outline" type="button" name="lookupLrc">${icon('search')}自动查找 LRC</button>
        </div>
        <small role="status">用歌名和已知歌手联网查找。</small>
        <div class="lm-choices"></div>
        <textarea id="lm-lrc-text" class="text-input" name="lyrics" rows="4" maxlength="64000" placeholder="输入歌词或粘贴 LRC 文本"></textarea>
      </div>
      <p class="lm-edit-note">仅保存在本机音乐库，原文件标签不变。</p>`, '保存修改', async (form,signal) => {
      const edits = {};
      for (const [key] of fields) edits[key] = cleanText(form.elements[key].value);
      if (!edits.title) throw new Error('请填写歌名。');
      edits.artist ||= '未知歌手';
      edits.lyrics = cleanText(form.elements.lyrics.value,64000);
      const file = form.elements.art.files[0];
      if (file) {
        if (file.size <= 2 * 1024 * 1024) cover(edits, new Uint8Array(await file.arrayBuffer()));
        if (!edits.cover) throw new Error('请选择 2 MiB 以内、分辨率不超过 800 万像素的 JPG 或 PNG。');
      } else if (matchedCover) edits.cover = matchedCover;
      signal.throwIfAborted();
      await store.update(row.id, saved => ({ ...saved, ...edits, edits:{...saved.edits,...edits} }));
      notify('已保存歌曲信息。');
    });
    for (const [key] of fields) form.elements[key].value = row[key] || '';
    form.elements.artist.value = artistName(row.artist);
    form.elements.artist.placeholder = '可选';
    form.elements.lyrics.value = row.lyrics || '';
    const fileName = form.querySelector('#lm-cover-name');
    const hint = fileName.textContent;
    const preview = form.querySelector('.lm-preview');
    const modal = form.closest('dialog');
    const button = form.elements.lookup;
    const lyricsButton = form.elements.lookupLrc;
    const lyricsField = form.elements.lyrics;
    const lyricsStatus = form.querySelector('.lm-lrc small');
    const matchStatus = form.querySelector('.lm-match small');
    const lyricsHint = () => lyricsField.value.trim() ? '已有歌词，清空后可重新查找。' : '用歌名和已知歌手联网查找。';
    const submit = form.querySelector('[type=submit]');
    let request, previewURL;
    function updateCover() {
      if (previewURL) URL.revokeObjectURL(previewURL);
      const file = form.elements.art.files[0];
      fileName.textContent = file?.name || (matchedCover ? '已匹配专辑封面' : row.cover ? '已保留原封面' : hint);
      previewURL = matchedCover && !file ? URL.createObjectURL(matchedCover) : '';
      preview.hidden = Boolean(file || !(previewURL || row.cover));
      if (!preview.hidden) preview.src = previewURL || art(row);
    }
    updateCover();
    form.elements.art.onchange = updateCover;

    function resetMatch() {
      request?.abort();
      request = null;
      for (const list of form.querySelectorAll('.lm-choices')) list.replaceChildren();
      button.disabled = false;
      lyricsButton.disabled = Boolean(lyricsField.value.trim());
      submit.disabled = false;
      matchStatus.textContent = '用歌名联网查询，填上歌手更准确。';
      lyricsStatus.textContent = lyricsHint();
    }
    modal.addEventListener('close', () => {
      request?.abort();
      if (previewURL) URL.revokeObjectURL(previewURL);
    }, { once:true });
    const matched = new Map();
    function clearSuggested(event) {
      resetMatch();
      for (const [key,value] of matched) {
        if (event.target === form.elements.album && key === 'artist') continue;
        if (form.elements[key] !== event.target && form.elements[key].value === value) form.elements[key].value = '';
        matched.delete(key);
      }
      matchedCover = null;
      updateCover();
      lyricsButton.disabled = Boolean(lyricsField.value.trim());
      lyricsStatus.textContent = lyricsHint();
    }
    for (const key of ['title','artist','album']) form.elements[key].oninput = clearSuggested;
    form.addEventListener('submit', resetMatch);

    async function lookup(track, lrc = false) {
      resetMatch();
      const status = lrc ? lyricsStatus : matchStatus;
      const choices = form.querySelector(lrc ? '.lm-lrc .lm-choices' : '.lm-match .lm-choices');
      if (lrc && lyricsField.value.trim()) return;
      const info = { duration:row.duration };
      for (const key of ['title','artist','album']) info[key] = cleanText(form.elements[key].value);
      if (!localQuery(info)) {
        status.textContent = '请先填写歌名。';
        return;
      }
      const controller = new AbortController();
      request = controller;
      const { signal } = controller;
      button.disabled = lyricsButton.disabled = submit.disabled = true;
      status.textContent = lrc ? '正在查找同步歌词…' : '正在匹配歌曲…';
      try {
        if (!track) {
          const result = await findLocalMatches(client, info, signal);
          track = result.automatic;
          if (!track) {
            status.textContent = result.choices.length ? '请核对歌手、专辑和时长，选择对应版本。' : '没找到匹配的歌曲，请检查歌名或补充歌手。';
            for (const option of result.choices) {
              const item = document.createElement('button');
              item.type = 'button';
              item.textContent = [option.title, option.artist, option.album, formatTime(option.duration)].filter(Boolean).join(' · ');
              item.onclick = () => void lookup(option, lrc);
              choices.append(item);
            }
            return;
          }
        }
        if (lrc) {
          const text = await findLocalLrc(client, track, signal);
          if (signal.aborted || !modal.open || !form.isConnected || !canUseLocalMusic(client.getState()) || lyricsField.value.trim()) return;
          if (text) {
            lyricsField.value = text;
            matched.set('lyrics',text);
            status.textContent = '已找到同步歌词，请核对后保存。';
          } else status.textContent = '这个版本没有可用的同步歌词，可手动粘贴 LRC。';
          return;
        }
        info.cover = row.cover || matchedCover || form.elements.art.files[0];
        info.year = form.elements.year.value;
        info.number = form.elements.number.value;
        const edits = await missingInfo(client, info, track, signal);
        if (!modal.open || !form.isConnected || !canUseLocalMusic(client.getState())) return;
        const filled = [];
        for (const [key,label] of fields) {
          if (edits[key] && !form.elements[key].value.trim()) {
            form.elements[key].value = edits[key];
            matched.set(key, edits[key]);
            filled.push(label);
          }
        }
        if (edits.cover && !form.elements.art.files.length) {
          matchedCover = edits.cover;
          updateCover();
          filled.push('封面');
        }
        status.textContent = filled.length ? '已补全' + filled.join('、') + '，请核对后保存。' : '没有可补全的空缺信息。';
      } catch {
        if (!signal.aborted) status.textContent = '查询失败，请检查网络后重试。';
      } finally {
        if (request === controller) {
          request = null;
          button.disabled = submit.disabled = false;
          lyricsButton.disabled = Boolean(lyricsField.value.trim());
        }
      }
    }
    button.onclick = () => void lookup();
    lyricsButton.onclick = () => void lookup(null,true);
    lyricsField.oninput = () => {
      matched.delete('lyrics');
      resetMatch();
    };
    resetMatch();
    if (findLyrics) {
      void lookup(null,true);
      lyricsField.scrollIntoView({ block:'nearest' });
    }
  }

  function saveToPlaylist(row) {
    const choices = client.getState().playlists.filter(list => list.platform === 'custom');
    const form = formDialog('存到歌单', `
      <strong class="lm-selected"></strong>
      <div class="lm-choices"></div>
      <label>新建歌单<input class="text-input" name="newName" maxlength="80" placeholder="输入新歌单名称"></label>
      <p>本地歌曲只在此设备独听时显示。</p>`, '保存到歌单', async (form, signal) => {
      const ids = new Set(new FormData(form).getAll('playlist'));
      const name = form.elements.newName.value.trim();
      if (name) {
        const playlist = await client.createPlaylist(name, newPlaylistRequestId());
        signal.throwIfAborted();
        ids.add(playlist.id);
      }
      if (!canUseLocalMusic(client.getState())) throw new Error('请先返回独听。');
      await store.update(row.id, saved => ({...saved, playlistIds:[...ids]}));
      notify(ids.size ? '已更新本机歌单。' : '已取消歌单关联。');
    });
    form.querySelector('.lm-selected').textContent = row.title;
    for (const list of choices) {
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.name = 'playlist';
      input.value = list.id;
      input.checked = row.playlistIds?.includes(list.id) || false;
      label.append(input, list.name);
      form.querySelector('.lm-choices').append(label);
    }
    if (!choices.length) form.elements.newName.required = true;
  }

  function addToPlaylist(playlistId) {
    const list = client.getState().playlists.find(p => p.id === playlistId && p.platform === 'custom');
    if (!list) return;
    const available = rows.filter(row => !row.playlistIds?.includes(playlistId));
    if (!available.length) { notify(rows.length ? '本地歌曲已全部加入。' : '请先在「本地音乐」导入歌曲。'); return; }
    const form = formDialog('添加本地歌曲', `
      <input type="search" class="text-input" placeholder="搜索歌名或歌手" aria-label="搜索本地歌曲">
      <div class="lm-choices"></div>
      <p>本地歌曲只在此设备独听时显示。</p>`, '添加到歌单', async form => {
      const chosen = new Set(new FormData(form).getAll('song'));
      if (!chosen.size) throw new Error('请选择要添加的本地歌曲。');
      await store.addToPlaylist(chosen, playlistId);
      notify('已添加 ' + chosen.size + ' 首本地歌曲。');
    });
    const choices = form.querySelector('.lm-choices');
    for (const row of available) {
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.name = 'song';
      input.value = row.id;
      label.append(input, row.title + ' · ' + row.artist);
      choices.append(label);
    }
    form.querySelector('input[type=search]').oninput = event => {
      const term = event.target.value.trim().toLowerCase();
      for (const label of choices.children) label.hidden = !label.textContent.toLowerCase().includes(term);
    };
  }

  function openQueue() {
    show('本地待播', `<div class="lm-tools">
      <button class="button outline" data-lm="order"></button>
      <button class="button outline" data-lm="stop">停止本地播放</button>
      </div><div class="lm-choices lm-queue"></div>`);
    const list = dialog.querySelector('.lm-choices');
    for (const id of queue) {
      const row = rowById(id);
      const button = document.createElement('button');
      button.dataset.lm = 'queued';
      button.dataset.id = id;
      const title = document.createElement('span');
      title.textContent = row.title + ' · ' + row.artist;
      const time = document.createElement('small');
      time.textContent = formatTime(row.duration);
      button.append(title, time);
      list.append(button);
    }
    render();
  }

  async function handle(command, id, playlistId, sequence) {
    if (!active() || !canUseLocalMusic(client.getState())) return;
    const row = rowById(id);
    if (job && !['cancel','stop','toggle','resume','prev','next','show-queue','order','queued'].includes(command)) return notify('请等当前操作完成。');
    if (command === 'import') {
      if (!store) return notify('暂时无法访问本机存储，请允许浏览器使用 IndexedDB。');
      return importDialog();
    }
    if (command === 'files' || command === 'copy') return choose(false, command === 'copy');
    if (command === 'folder' || command === 'copy-folder') return choose(true, command === 'copy-folder');
    if (command === 'cancel') { job?.abort(); return; }
    if (command === 'refresh') return ingest(rows,true);
    if (command === 'sort') { sort = id; render(); return; }
    if (command === 'queue') { queueView = !queueView; render(); return; }
    if (command === 'clear') { queue = current ? [current] : []; render(); return; }
    if (command === 'stop') return stop();
    if (command === 'prev' || command === 'next') return step(command === 'next' ? 1 : -1);
    if (command === 'order') { mode = (mode + 1) % 3; render(); return; }
    if (command === 'toggle' || command === 'resume') {
      if (!current || command === 'resume' && !media.paused) return;
      if (!media.paused) media.pause();
      else await media.play().catch(() => report('请重新选择歌曲。'));
      return;
    }
    if (command === 'show-queue' && current) return openQueue();
    if (command === 'choose') return addToPlaylist(playlistId);
    if (!row) return;
    if (command === 'play' || command === 'queued') return play(row, sequence || queue);
    if (command === 'edit' || command === 'find-lrc') return edit(row, command === 'find-lrc');
    if (command === 'save') return saveToPlaylist(row);
    if (command === 'grant') return work(async () => {
      const source = await store.source(id);
      await readSource(source, true);
      report('读取权限已恢复。');
    });
    if (command === 'remove') {
      const form = formDialog('从本地音乐移除？','<p></p>', '确认移除', async () => {
        await store.remove(id);
        if (id === current || pending && !current) stop();
        notify('已移除，原文件保留。');
      });
      form.querySelector('p').textContent = '「' + row.title + '」也会从本机歌单中移除。原文件会保留。';
      return;
    }
    if (command === 'unlink') return work(async () => {
      await store.update(id, saved => ({ ...saved, playlistIds:saved.playlistIds.filter(key => key !== playlistId) }));
      notify('已从歌单移除，本地音乐中仍可找到。');
    });
    if (command === 'add' && !queue.includes(id)) { queue.push(id); report('已加入本地待播。'); }
    if (command === 'dequeue') {
      if (id === current) stop();
      queue = queue.filter(value => value !== id);
    }
    render();
  }

  function destroy() {
    if (!active()) return;
    lifetime.abort();
    unsubscribe();
    job?.abort();
    stop();
    store?.close();
    dialog?.close();
    for (const input of Object.values(inputs)) input.remove();
    artwork.forEach(value => URL.revokeObjectURL(value));
    artwork.clear();
    byId.clear();
    rows = queue = [];
  }

  for (const type of ['play','pause','loadedmetadata','seeked','timeupdate']) {
    media.addEventListener(type, () => {
      if (current && active()) onPlayback(type);
    }, { signal:lifetime.signal });
  }
  const unsubscribe = client.subscribe(sync);
  sync(client.getState());
  openLocalStore(username).then(async db => {
    if (!active()) { db.close(); return; }
    store = db;
    await reload();
  }).catch(() => { if (active()) report('无法访问本机音乐库，请允许此网站使用 IndexedDB。'); });

  return {
    destroy, stop, collection, art, handle, seek, media,
    get playback() {
      const row = rowById(current);
      if (!row) return null;
      const playback = localPlaybackState(row, media, art(row), queue, mode === 1);
      playback.localLyrics = { lrc:row.lyrics || '', instrumental:!row.lyrics, localFile:true };
      return playback;
    },
    get revision() { return revision; },
    get current() { return current; },
    get sort() { return sort; },
    get queueView() { return queueView; },
    get pendingIds() { return queue; },
    get hasLocalPlayback() { return Boolean(pending || continuation); },
    follow(playlistId) {
      const snapshot = client.getState();
      if (!snapshot.playlists.some(list => list.platform === 'custom' && list.id === playlistId)) return;
      const ids = collection(playlistId).map(row => row.id);
      if (ids.length && snapshot.currentId && !snapshot.soloFinishedNaturally) {
        continuation = { ids, version:snapshot.scopeVersion, online:new Set([snapshot.currentId,...snapshot.queue]) };
      }
    },
  };
}
