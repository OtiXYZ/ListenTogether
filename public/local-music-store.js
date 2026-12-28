import { cleanText, decodeText, readTags } from './local-music-tags.js';

export const maxBytes = 256 * 1024 * 1024;
export const audioName = /\.(mp3|wav|flac|ogg|opus|m4a|aac)$/i;
export const stem = name => name.replace(/\.[^.]+$/, '').normalize('NFC').toLowerCase();
export const audioTypes = { mp3:'audio/mpeg', wav:'audio/wav', flac:'audio/flac', ogg:'audio/ogg', opus:'audio/ogg', m4a:'audio/mp4', aac:'audio/aac' };

export function localMetadata({ id, title, artist, album, genre, year, number, duration, format, added }) {
  return { source:'local', private:true, id, title, artist, album, genre, year, number, duration, format, added };
}

export function checkSize(file) {
  if (!file.size || file.size > maxBytes) throw new Error('文件为空或超过 256 MiB');
}

// Bound peak memory on mobile. Hash fixed-size chunks in order, then hash their digests.
export async function fingerprint(file, signal) {
  checkSize(file);
  const step = 2 * 1024 * 1024;
  const sums = new Uint8Array(Math.ceil(file.size / step) * 32);
  for (let i = 0; i < file.size; i += step) {
    signal?.throwIfAborted();
    const chunk = await file.slice(i, i + step).arrayBuffer();
    sums.set(new Uint8Array(await crypto.subtle.digest('SHA-256', chunk)), i / step * 32);
  }
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', sums)), b => b.toString(16).padStart(2,'0')).join('');
}

export function audioBlob(file, extension = file.name.split('.').pop()) {
  const format = extension.toLowerCase();
  return file.slice(0, file.size, audioTypes[format]);
}

export async function readSource(source, authorize = false) {
  if (source.blob) return source.blob;
  const handle = source.handle;
  if (!handle) throw new Error('请重新选择文件');
  try {
    if (handle.queryPermission && await handle.queryPermission({mode:'read'}) !== 'granted') {
      if (!authorize || await handle.requestPermission({mode:'read'}) !== 'granted') throw new DOMException('', 'NotAllowedError');
    }
    return await handle.getFile();
  } catch (error) {
    throw new Error(error.name === 'NotFoundError' ? '原文件已移动或丢失，请重选文件' : '读取权限已失效，请重新授权或重选文件');
  }
}

export async function inspectFile(file, lyricsFile, signal) {
  checkSize(file);
  const format = file.name.split('.').pop().toLowerCase();
  const data = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const header = String.fromCharCode(...data);
  const valid = header.startsWith('ID3') || header.startsWith('OggS') || header.startsWith('fLaC')
    || (header.startsWith('RIFF') && header.endsWith('WAVE')) || header.slice(4,8) === 'ftyp'
    || (data[0] === 255 && (data[1] & 224) === 224);
  if (!valid) throw new Error('无法识别音频格式');
  const tags = await readTags(file);
  if (lyricsFile?.size && lyricsFile.size <= 256 * 1024) {
    tags.lyrics = cleanText(decodeText(new Uint8Array(await lyricsFile.arrayBuffer())), 64000) || tags.lyrics;
  }
  signal?.throwIfAborted();
  const media = new Audio();
  const url = URL.createObjectURL(audioBlob(file));
  try {
    const duration = await new Promise((resolve, reject) => {
      const fail = () => reject(new Error('文件损坏或此浏览器不支持解码'));
      const timeout = setTimeout(fail, 10000);
      media.onloadedmetadata = () => Number.isFinite(media.duration) && media.duration > 0 ? resolve(media.duration) : fail();
      media.onerror = fail;
      signal?.addEventListener('abort', fail, { once:true });
      media.preload = 'metadata';
      media.src = url;
      media.cleanup = () => {
        clearTimeout(timeout);
        signal?.removeEventListener('abort', fail);
        media.onloadedmetadata = media.onerror = null;
      };
    });
    const fallback = cleanText(file.name.replace(/^.*[\\/]/, '').replace(audioName, '')) || '未命名音频';
    return { ...tags, title:tags.title || fallback, artist:tags.artist || '未知歌手',
      album:tags.album || '', duration, format:format.toUpperCase(), size:file.size, modified:file.lastModified };
  } finally {
    media.cleanup?.();
    media.removeAttribute('src');
    media.load();
    URL.revokeObjectURL(url);
  }
}

function transaction(db, names, mode, operation) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(names, mode);
    tx.onabort = () => reject(tx.error || new Error('存储已中断'));
    try {
      const request = operation(...names.map(name => tx.objectStore(name)));
      tx.oncomplete = () => resolve(request?.result);
    } catch (error) {
      tx.abort();
      reject(error);
    }
  });
}

// Separate file payloads from searchable rows. An import or removal commits both atomically.
export async function openLocalStore(username) {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('tongpin-local-music-v1:' + encodeURIComponent(username), 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('tracks', {keyPath:'id'}).createIndex('content', 'digest', {unique:true});
      request.result.createObjectStore('sources');
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
  db.onversionchange = () => db.close();
  return {
    list: () => transaction(db, ['tracks'], 'readonly', tracks => tracks.getAll()),
    source: id => transaction(db, ['sources'], 'readonly', sources => sources.get(id)),
    save: (row, source) => transaction(db, ['tracks','sources'], 'readwrite', (tracks, sources) => {
      tracks.put(row);
      sources.put(source, row.id);
    }),
    update: (id, change) => transaction(db, ['tracks'], 'readwrite', tracks => {
      const request = tracks.get(id);
      request.onsuccess = () => {
        if (!request.result) { request.transaction.abort(); return; }
        tracks.put(change(request.result));
      };
    }),
    addToPlaylist: (ids, playlistId) => transaction(db, ['tracks'], 'readwrite', tracks => {
      for (const id of ids) {
        const request = tracks.get(id);
        request.onsuccess = () => {
          const row = request.result;
          if (!row) { request.transaction.abort(); return; }
          if (!row.playlistIds?.includes(playlistId)) {
            tracks.put({ ...row, playlistIds:[...(row.playlistIds || []),playlistId] });
          }
        };
      }
    }),
    remove: id => transaction(db, ['tracks','sources'], 'readwrite', (tracks, sources) => {
      tracks.delete(id);
      sources.delete(id);
    }),
    close: () => db.close(),
  };
}
