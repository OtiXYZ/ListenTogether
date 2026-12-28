// Read only bounded tag blocks. Never dereference cover URLs or interpret tag markup.
const blockLimit = 4 * 1024 * 1024;
const ascii = bytes => new TextDecoder('latin1').decode(bytes);
const word = (bytes, offset, little = false) => new DataView(bytes.buffer, bytes.byteOffset, bytes.length).getUint32(offset, little);
const syncSafe = bytes => bytes.reduce((n, byte) => n * 128 + (byte & 127), 0);
const textFields = {
  TIT2: 'title', TPE1: 'artist', TALB: 'album', TCON: 'genre', TRCK: 'number', TDRC: 'year', TYER: 'year',
  INAM: 'title', IART: 'artist', IPRD: 'album', ICRD: 'year', IGNR: 'genre', ITRK: 'number',
  '©nam': 'title', '©ART': 'artist', aART: 'artist', '©alb': 'album', '©day': 'year', '©gen': 'genre', '©lyr': 'lyrics',
  TITLE: 'title', ARTIST: 'artist', ALBUM: 'album', DATE: 'year', GENRE: 'genre', TRACKNUMBER: 'number', LYRICS: 'lyrics',
};

export function decodeText(bytes, encoding) {
  if (encoding) return new TextDecoder(encoding).decode(bytes);
  if (bytes[0] === 255 && bytes[1] === 254) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 254 && bytes[1] === 255) return new TextDecoder('utf-16be').decode(bytes);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch {
    try { return new TextDecoder('gb18030', { fatal: true }).decode(bytes); }
    catch { return ascii(bytes); }
  }
}

export function cleanText(text, max = 160) {
  return String(text || '').slice(0, max).replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '')
    .replaceAll('\ufffd', '').trim();
}

function readText(tags, key, bytes, encoding) {
  if (!key || tags[key]) return;
  const limit = key === 'lyrics' ? 64000 : 160;
  const value = cleanText(decodeText(bytes.subarray(0, limit * 4), encoding), limit);
  if (value) tags[key] = key === 'lyrics' ? value : value.replace(/\s+/g, ' ');
}

export function cover(tags, bytes) {
  if (tags.cover || bytes.length < 24 || bytes.length > 2 * 1024 * 1024) return;
  let width, height, type;
  if (word(bytes, 0) === 0x89504e47 && word(bytes, 4) === 0x0d0a1a0a && ascii(bytes.subarray(12, 16)) === 'IHDR') {
    width = word(bytes, 16);
    height = word(bytes, 20);
    type = 'image/png';
  } else if (bytes[0] === 255 && bytes[1] === 216) {
    for (let i = 2; i + 9 < bytes.length && bytes[i] === 255;) {
      if ([192, 193, 194].includes(bytes[i + 1])) {
        width = bytes[i + 7] * 256 + bytes[i + 8];
        height = bytes[i + 5] * 256 + bytes[i + 6];
        type = 'image/jpeg';
        break;
      }
      i += 2 + bytes[i + 2] * 256 + bytes[i + 3];
    }
  }
  if (width && height && width * height <= 8000000) tags.cover = new Blob([bytes], { type });
}

function afterDescription(bytes, start, wide) {
  for (let p = start; p < bytes.length; p += wide ? 2 : 1) {
    if (!bytes[p] && (!wide || bytes[p + 1] === 0)) return p + (wide ? 2 : 1);
  }
  return bytes.length;
}

function id3(tags, data) {
  const version = data[3];
  if (![3, 4].includes(version) || (data[5] & 0xc0)) return;
  const end = Math.min(data.length, 10 + syncSafe(data.subarray(6, 10)));
  for (let i = 10; i + 10 <= end;) {
    const key = ascii(data.subarray(i, i + 4));
    const size = version === 4 ? syncSafe(data.subarray(i + 4, i + 8)) : word(data, i + 4);
    if (!size || i + 10 + size > end) break;
    const bytes = data.subarray(i + 10, i + 10 + size);
    const flags = data[i + 9];
    i += 10 + size;
    if (flags || bytes[0] > 3) continue;
    const wide = bytes[0] === 1 || bytes[0] === 2;
    const encoding = [undefined, 'utf-16le', 'utf-16be', 'utf-8'][bytes[0]];
    if (key === 'APIC') {
      const type = bytes.indexOf(0, 1);
      if (type > 0) cover(tags, bytes.subarray(afterDescription(bytes, type + 2, wide)));
    } else if (key === 'USLT') {
      readText(tags, 'lyrics', bytes.subarray(afterDescription(bytes, 4, wide)), encoding);
    } else if (Object.hasOwn(textFields, key)) readText(tags, textFields[key], bytes.subarray(1), encoding);
  }
}

function comments(tags, bytes) {
  let p = 4 + word(bytes, 0, true);
  const count = Math.min(512, word(bytes, p, true));
  p += 4;
  for (let i = 0; i < count && p + 4 <= bytes.length; i++) {
    const size = word(bytes, p, true);
    p += 4;
    if (p + size > bytes.length) break;
    const pair = bytes.subarray(p, p + size);
    const separator = pair.subarray(0, 32).indexOf(61);
    const key = ascii(pair.subarray(0, Math.max(0, separator))).toUpperCase();
    if (Object.hasOwn(textFields, key)) readText(tags, textFields[key], pair.subarray(separator + 1));
    p += size;
  }
}

function flac(tags, data) {
  for (let p = 4; p + 4 <= data.length;) {
    const kind = data[p] & 127;
    const end = p + 4 + (word(data, p) & 0xffffff);
    if (end > data.length) break;
    const block = data.subarray(p + 4, end);
    if (kind === 4) comments(tags, block);
    if (kind === 6) {
      const description = 8 + word(block, 4);
      const length = description + 20 + word(block, description);
      if (length + 4 + word(block, length) <= block.length) cover(tags, block.subarray(length + 4, length + 4 + word(block, length)));
    }
    if (data[p] & 128) break;
    p = end;
  }
}

function wave(tags, data) {
  for (let p = 12; p + 8 <= data.length;) {
    const key = ascii(data.subarray(p, p + 4));
    const size = word(data, p + 4, true);
    const block = data.subarray(p + 8, p + 8 + size);
    if (key === 'LIST' && ascii(block.subarray(0, 4)) === 'INFO') {
      for (let pos = 4; pos + 8 <= block.length;) {
        const name = ascii(block.subarray(pos, pos + 4));
        const length = word(block, pos + 4, true);
        if (Object.hasOwn(textFields, name)) readText(tags, textFields[name], block.subarray(pos + 8, pos + 8 + length));
        pos += 8 + length + length % 2;
      }
    }
    if (key.toUpperCase() === 'ID3 ') id3(tags, block);
    p += 8 + size + size % 2;
  }
}

function mp4(tags, data) {
  // The movie atom can follow a large media payload. Only inspect ilst children.
  for (let i = 4; i + 4 < data.length; i++) {
    if (data[i] !== 105 || word(data, i) !== 0x696c7374) continue;
    const end = Math.min(data.length, i - 4 + word(data, i - 4));
    for (let p = i + 4; p + 24 <= end;) {
      const size = word(data, p);
      if (size < 24 || p + size > end) break;
      const key = ascii(data.subarray(p + 4, p + 8));
      if (word(data, p + 12) === 0x64617461) {
        const value = data.subarray(p + 24, p + size);
        if (key === 'covr') cover(tags, value);
        else if (Object.hasOwn(textFields, key)) readText(tags, textFields[key], value);
      }
      p += size;
    }
    return;
  }
}

export async function readTags(file) {
  const tags = {};
  const data = new Uint8Array(await file.slice(0, blockLimit).arrayBuffer());
  const header = ascii(data.subarray(0, 4));
  try {
    if (header.startsWith('ID3')) id3(tags, data);
    if (header === 'RIFF') wave(tags, data);
    if (header === 'fLaC') flac(tags, data);
    if (header === 'OggS') {
      const prefix = ascii(data.subarray(0, 65536));
      for (const marker of ['OpusTags', '\x03vorbis']) {
        const start = prefix.indexOf(marker);
        if (start >= 0) comments(tags, data.subarray(start + marker.length));
      }
    }
    if (ascii(data.subarray(4, 8)) === 'ftyp') {
      mp4(tags, data);
      if (!tags.title && file.size > blockLimit) mp4(tags, new Uint8Array(await file.slice(-blockLimit).arrayBuffer()));
    }
    if (file.size >= 128) {
      const tail = new Uint8Array(await file.slice(-128).arrayBuffer());
      if (ascii(tail.subarray(0, 3)) === 'TAG') {
        for (const [index, key] of ['title', 'artist', 'album'].entries()) readText(tags, key, tail.subarray(3 + index * 30, 33 + index * 30));
      }
    }
  } catch { /* Truncated optional tags must not prevent browser decoding. */ }
  return tags;
}
