import { audioName, audioTypes, checkSize, fingerprint, inspectFile, readSource, stem } from './local-music-store.js';

const limit = 2000;
async function* directoryFiles(directory, depth = 0) {
  if (depth > 12) throw new Error('文件夹层级过深，请选择更小的子目录');
  for await (const handle of directory.values()) {
    if (handle.kind === 'directory') yield* directoryFiles(handle, depth + 1);
    else yield { handle, group:directory };
  }
}

export function pickLocal(folder, inputs, fallback = false) {
  if (!fallback && folder && window.showDirectoryPicker) return window.showDirectoryPicker({mode:'read'}).then(root => directoryFiles(root));
  if (!fallback && !folder && window.showOpenFilePicker) {
    return window.showOpenFilePicker({multiple:true, types:[{description:'音频与歌词', accept:{
      'audio/*':Object.keys(audioTypes).map(ext => '.' + ext), 'text/plain':['.lrc','.txt'],
    }}]}).then(handles => handles.map(handle => ({handle})));
  }
  const input = folder ? inputs.folder : inputs.files;
  if (folder && !('webkitdirectory' in input)) throw new Error('此浏览器请使用「选文件」多选导入');
  input.value = '';
  input.click();
  return null;
}

export function inputSources(files) {
  return Array.from(files, file => ({
    file,
    // Only use a relative group in memory to match same-name sidecars within this selection.
    group:file.webkitRelativePath?.slice(0, -file.name.length),
  }));
}

// File access on the drag data store ends as soon as the drop handler returns.
// Snapshot loose files and directory entries before the first asynchronous read.
export function dropSources(transfer) {
  const files = inputSources(transfer.files);
  const entries = Array.from(transfer.items || []).filter(item => item.kind === 'file')
    .map(item => item.webkitGetAsEntry?.());
  if (!entries.some(entry => entry?.isDirectory)) return files;
  return droppedTree(entries, files);
}

async function* droppedTree(entries, files, depth = 0, group) {
  if (depth > 12) throw new Error('文件夹层级过深，请选择更小的子目录');
  for (const [index, entry] of entries.entries()) {
    if (entry?.isDirectory) {
      const reader = entry.createReader();
      // Chromium returns at most 100 entries in each batch.
      while (true) {
        const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
        if (!batch.length) break;
        yield* droppedTree(batch, [], depth + 1, entry);
      }
    } else if (files[index]) {
      yield files[index];
    } else if (entry?.isFile) {
      const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
      yield { file, group };
    }
  }
}

function failure(error) {
  if (error.name === 'QuotaExceededError') return '浏览器空间不足，请释放空间或改用文件授权';
  if (error.name === 'NotFoundError') return '文件已移动或丢失';
  return error.name === 'Error' ? error.message : '无法读取，请重新授权或重选';
}

async function save(store, row, handle, file) {
  if (handle) {
    try { await store.save(row, {handle}); return; }
    catch (error) {
      if (!['DataCloneError','DataError','NotSupportedError'].includes(error.name)) throw error;
      row.linked = false;
    }
  }
  await store.save(row, {blob:file.slice(0, file.size, file.type)});
}

export async function importLocal({ items, store, signal, progress, refresh = false, onSaved }) {
  const result = { added:0, updated:0, duplicates:0, skipped:0, errors:[] };
  const existing = await store.list();
  const byContent = new Map(existing.map(row => [row.digest, row]));
  const selections = [];
  const groups = new Map();
  let count = 0;
  for await (const item of items) {
    signal.throwIfAborted();
    if (++count > limit && !refresh) {
      result.errors.push('单次最多检查 2,000 个文件，请分批选择');
      break;
    }
    if (refresh) { selections.push(item); continue; }
    const name = (item.file || item.handle).name;
    if (audioName.test(name)) selections.push(item);
    else if (/\.(lrc|txt)$/i.test(name)) {
      if (!groups.has(item.group)) groups.set(item.group, new Map());
      const group = groups.get(item.group);
      if (/\.lrc$/i.test(name) || !group.has(stem(name))) group.set(stem(name), item);
    } else result.skipped++;
  }
  if (!selections.length) result.errors.push(refresh ? '暂无曲目' : '请同时选择音频和同名歌词');
  for (const [index, item] of selections.entries()) {
    signal.throwIfAborted();
    progress(index + 1, selections.length);
    try {
      const source = refresh ? await store.source(item.id) : item;
      const file = source.file || await readSource(source);
      const audio = refresh && source.blob ? new File([file], 'audio.' + item.format.toLowerCase(), {lastModified:item.modified}) : file;
      checkSize(audio);
      const digest = await fingerprint(audio, signal);
      const match = byContent.get(digest);
      if (refresh && digest !== item.digest) throw new Error('文件内容已变化，请重新导入');
      const sidecar = groups.get(item.group)?.get(stem(audio.name));
      if (match && !refresh && !sidecar && !source.handle && !match.linked) {
        result.duplicates++;
        continue;
      }
      let lyrics;
      if (sidecar) {
        try {
          lyrics = sidecar.file || await readSource(sidecar);
          if (lyrics.size > 256 * 1024) result.errors.push('歌词超过 256 KiB，已跳过');
        } catch { result.errors.push('配套歌词无法读取'); }
      }
      const parsed = await inspectFile(audio, lyrics, signal);
      signal.throwIfAborted();
      const row = { ...parsed, id:match?.id || 'local:' + crypto.randomUUID(), digest,
        added:match?.added || Date.now(), linked:Boolean(source.handle) };
      if (source.blob) row.title = item.title;
      if (!lyrics && match?.lyrics) row.lyrics = match.lyrics;
      // Keep edits and device-only playlist links on reimport.
      if (match?.edits) Object.assign(row, match.edits, { edits:match.edits });
      if (match?.playlistIds) row.playlistIds = match.playlistIds;
      // Rewriting an IndexedDB-backed file slice can invalidate the original
      // in WebKit. A refresh changes metadata only, never the source.
      if (refresh) {
        await store.update(row.id, saved => ({
          ...row, ...saved.edits, edits:saved.edits, playlistIds:saved.playlistIds,
        }));
      } else {
        await save(store, row, source.handle, audio);
      }
      byContent.set(digest, row);
      onSaved?.(row.id);
      if (!match) result.added++;
      else if (refresh || sidecar || match.linked !== row.linked) result.updated++;
      else result.duplicates++;
    } catch (error) {
      signal.throwIfAborted();
      result.errors.push('第 ' + (index + 1) + ' 首' + failure(error));
    }
  }
  return result;
}
