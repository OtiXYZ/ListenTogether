import { estimateFileGain, LOUDNESS_STORAGE_KEY, normalizedVolume } from './loudness.js';

const LIBRARY_NAME = 'tongpin-device-music';
const MAX_FILE_BYTES = 160 * 1024 * 1024;
const ANALYSIS_LIMIT = 28 * 1024 * 1024;
const AUDIO_EXTENSION = /\.(aac|aif|aiff|alac|caf|flac|m4a|mp3|oga|ogg|opus|wav|weba|wma)$/i;

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export class OfflineMusicStore {
  constructor(storage = globalThis.indexedDB) { this.storage = storage; }

  open() {
    if (!this.database) {
      const request = this.storage.open(LIBRARY_NAME, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('songs', { keyPath: 'id' });
        request.result.createObjectStore('files');
      };
      this.database = requestResult(request).catch(error => { this.database = null; throw error; });
    }
    return this.database;
  }

  async list() {
    const db = await this.open();
    return (await requestResult(db.transaction('songs').objectStore('songs').getAll()))
      .sort((a, b) => a.addedAt - b.addedAt || a.title.localeCompare(b.title));
  }

  async file(id) {
    const db = await this.open();
    const saved = await requestResult(db.transaction('files').objectStore('files').get(id));
    return saved?.bytes instanceof ArrayBuffer ? new Blob([saved.bytes], { type: saved.type }) : saved;
  }

  async write(id, song, file) {
    const db = await this.open();
    // Store bytes because WebKit can fail preparing a File or Blob for IndexedDB.
    const recordedFile = song ? { bytes: await file.arrayBuffer(), type: file.type } : null;
    const transaction = db.transaction(['songs', 'files'], 'readwrite');
    const completed = new Promise((resolve, reject) => {
      transaction.oncomplete = resolve;
      transaction.onabort = () => reject(transaction.error || new Error('无法保存本地音频。'));
      transaction.onerror = event => {
        reject(event.target.error || new Error('无法保存本地音频。'));
        try { transaction.abort(); }
        catch { /* IndexedDB may already have aborted the transaction. */ }
      };
    });
    const songs = transaction.objectStore('songs');
    const files = transaction.objectStore('files');
    if (song) {
      songs.put(song);
      files.put(recordedFile, id);
    } else {
      songs.delete(id);
      files.delete(id);
    }
    return completed;
  }
}

async function measureFile(file, duration) {
  if (file.size > ANALYSIS_LIMIT || duration > 900 || typeof globalThis.OfflineAudioContext !== 'function') return null;
  try {
    const context = new OfflineAudioContext(1, 1, 16_000);
    const audio = await context.decodeAudioData(await file.arrayBuffer());
    return estimateFileGain(audio);
  } catch { return null; }
}

function localFileDuration(file) {
  const source = URL.createObjectURL(file);
  const audio = new Audio();
  audio.preload = 'metadata';
  return new Promise(resolve => {
    const finish = duration => {
      clearTimeout(timeout);
      audio.onloadedmetadata = null;
      audio.onerror = null;
      audio.removeAttribute('src');
      audio.load();
      URL.revokeObjectURL(source);
      resolve(duration);
    };
    const timeout = setTimeout(() => finish(0), 5500);
    audio.onloadedmetadata = () => finish(Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0);
    audio.onerror = () => finish(0);
    audio.src = source;
  });
}

export class OfflineLibrary {
  constructor(root, { store = new OfflineMusicStore(), onNormalization, onUpdate } = {}) {
    this.root = root;
    this.store = store;
    this.rows = [];
    this.volume = 1;
    this.operation = 0;
    this.root.innerHTML = `
      <div class="offline-music-controls">
        ${onUpdate ? '<button type="button" class="offline-file-button" data-offline-action="update">检查 APK 更新</button>'
    : '<label class="offline-file-button">导入音频<input type="file" accept="audio/*" multiple></label>'}
        <label><input type="checkbox" data-local-normalize>响度均衡</label>
      </div>
      ${onUpdate ? '<p class="offline-note">升级到同频 1.3.7 后即可导入本地音频。</p>' : ''}
      <p class="offline-note">音频只保存在此设备，可断网播放。</p>
      <p class="offline-status" role="status"></p>
      <div class="offline-now">
        <strong>尚未选曲</strong>
        <audio controls preload="metadata"></audio>
        <label class="offline-volume">音量 <input type="range" min="0" max="1" step="0.01" value="1" aria-label="本地音乐音量"></label>
      </div>
      <ul class="offline-song-list" aria-label="已导入的音频"></ul>`;
    this.audio = root.querySelector('audio');
    this.files = root.querySelector('[type="file"]');
    this.normalize = root.querySelector('[data-local-normalize]');
    this.files?.addEventListener('change', () => void this.import([...this.files.files]));
    this.normalize.addEventListener('change', () => {
      try { localStorage.setItem(LOUDNESS_STORAGE_KEY, this.normalize.checked ? '1' : '0'); } catch { /* The active player keeps its setting. */ }
      this.refreshVolume();
      onNormalization?.(this.normalize.checked);
    });
    root.querySelector('[type="range"]').addEventListener('input', event => {
      this.volume = Number(event.target.value);
      this.refreshVolume();
    });
    root.addEventListener('click', event => {
      const button = event.target.closest('[data-offline-action]');
      if (button?.dataset.offlineAction === 'play') void this.play(button.dataset.id);
      if (button?.dataset.offlineAction === 'remove') void this.remove(button.dataset.id);
      if (button?.dataset.offlineAction === 'update') onUpdate?.();
    });
    this.audio.addEventListener('ended', () => {
      const next = this.rows[this.rows.findIndex(song => song.id === this.current?.id) + 1];
      if (next) void this.play(next.id);
    });
  }

  notice(message) { this.root.querySelector('.offline-status').textContent = message; }

  async open() {
    try { this.normalize.checked = localStorage.getItem(LOUDNESS_STORAGE_KEY) === '1'; } catch { /* Optional storage. */ }
    try {
      this.rows = await this.store.list();
      this.render();
    } catch {
      this.notice('此浏览器目前无法储存本地音频。');
    }
  }

  render() {
    const list = this.root.querySelector('ul');
    const focused = document.activeElement;
    const action = list.contains(focused) ? focused.dataset.offlineAction : null;
    const previousIndex = action ? [...list.children].indexOf(focused.closest('li')) : -1;
    if (!this.rows.length) {
      const empty = document.createElement('li');
      empty.textContent = '还没有本地音频。';
      list.replaceChildren(empty);
      if (action) this.files?.focus();
      return;
    }
    list.replaceChildren(...this.rows.map(song => {
      const item = document.createElement('li');
      const play = document.createElement('button');
      play.type = 'button';
      play.textContent = song.title;
      play.dataset.offlineAction = 'play';
      play.dataset.id = song.id;
      if (song.id === this.current?.id) play.setAttribute('aria-current', 'true');
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = '移除';
      remove.setAttribute('aria-label', '移除 ' + song.title);
      remove.dataset.offlineAction = 'remove';
      remove.dataset.id = song.id;
      item.append(play, remove);
      return item;
    }));
    if (action) {
      const buttons = [...list.querySelectorAll(`[data-offline-action="${action}"]`)];
      const destination = buttons.find(button => button.dataset.id === focused.dataset.id)
        || buttons[Math.min(previousIndex, buttons.length - 1)];
      destination?.focus();
    }
  }

  markCurrent() {
    for (const button of this.root.querySelectorAll('[data-offline-action="play"]')) {
      if (button.dataset.id === this.current?.id) button.setAttribute('aria-current', 'true');
      else button.removeAttribute('aria-current');
    }
  }

  async import(files) {
    if (!files.length || this.importing) return;
    this.importing = true;
    this.files.disabled = true;
    let saved = 0;
    let skipped = 0;
    try {
      await this.store.open();
      const existing = new Set(this.rows.map(song => song.id));
      // Analyze one file at a time to keep decoding memory bounded on phones.
      for (const file of files) {
        if (!(file.type.startsWith('audio/') || AUDIO_EXTENSION.test(file.name)) || !file.size || file.size > MAX_FILE_BYTES) {
          skipped++;
          continue;
        }
        const id = JSON.stringify([file.name, file.size, file.lastModified]);
        if (existing.has(id)) { skipped++; continue; }
        this.notice(`正在导入 ${saved + skipped + 1} / ${files.length}…`);
        const duration = await localFileDuration(file);
        if (!duration) { skipped++; continue; }
        const gain = await measureFile(file, duration);
        await this.store.write(id, { id, title: file.name.replace(AUDIO_EXTENSION, ''), gain, addedAt: Date.now() }, file);
        existing.add(id);
        saved++;
      }
      this.notice(skipped ? `已导入 ${saved} 首，跳过 ${skipped} 个重复或不支持的文件。` : `已导入 ${saved} 首。`);
    } catch (error) {
      this.notice(error?.name === 'QuotaExceededError' ? `设备存储不足，已保存 ${saved} 首。` : `本次导入已保存 ${saved} 首。其余文件暂时无法写入。`);
    } finally {
      this.files.value = '';
      this.files.disabled = false;
      this.importing = false;
      await this.open();
    }
  }

  async play(id) {
    const song = this.rows.find(item => item.id === id);
    if (!song) return;
    const sequence = ++this.operation;
    try {
      const file = await this.store.file(id);
      if (sequence !== this.operation) return;
      if (!file) { this.notice('这份本地文件已移除。'); await this.open(); return; }
      this.releaseAudio();
      this.current = song;
      this.source = URL.createObjectURL(file);
      this.audio.src = this.source;
      this.root.querySelector('.offline-now strong').textContent = song.title;
      this.notice('');
      this.refreshVolume();
      this.markCurrent();
      await this.audio.play();
    } catch {
      if (sequence === this.operation) this.notice('无法播放这个文件。可点播放键再试一次。');
    }
  }

  refreshVolume() { this.audio.volume = normalizedVolume(this.volume, this.current?.gain, this.normalize.checked); }

  async remove(id) {
    try {
      await this.store.write(id, null);
      if (this.current?.id === id) this.close();
      await this.open();
    } catch { this.notice('暂时无法移除此音频。'); }
  }

  releaseAudio() {
    this.audio.pause();
    if (!this.source) return;
    this.audio.removeAttribute('src');
    this.audio.load();
    URL.revokeObjectURL(this.source);
    this.source = null;
  }

  close() {
    this.operation++;
    this.releaseAudio();
    this.current = null;
    this.root.querySelector('.offline-now strong').textContent = '尚未选曲';
    this.markCurrent();
  }
}
