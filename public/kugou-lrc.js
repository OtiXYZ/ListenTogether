// Shared by the public text adapter and the local file picker. Only accept
// UTF-8, time-tagged text. A protected or binary file never enters a decoder.
const maxLength = 200_000;
const stamp = /\[(\d{1,3}):([0-5]\d)(?:[.:](\d{1,3}))?\]/g;
const wordStamp = /<(\d{1,3}):([0-5]\d)(?:[.:](\d{1,3}))?>/g;
const millis = tag => Number(tag[1]) * 60_000 + Number(tag[2]) * 1000 + Number((tag[3] || '').padEnd(3, '0'));
const pad = (value, length = 2) => String(value).padStart(length, '0');
const timestamp = time => '[' + pad(Math.floor(time / 60_000)) + ':' + pad(Math.floor(time / 1000) % 60) + '.' + pad(time % 1000, 3) + ']';
const normalize = value => typeof value === 'string' ? value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim() : '';
const artist = value => normalize(value).replace(/\s*[/&、,]\s*/g, '/');

export function matchesKugouLyrics(track, title, singer) {
  return !!normalize(track.title) && !!artist(track.artist) && normalize(track.title) === normalize(title)
    && artist(track.artist) === artist(singer);
}

// Folia accepts YRC absolute word times. Preserve explicit start/end pairs
// from Enhanced LRC, falling back to the line if any boundary is missing.
function timedWords(text, start, offset) {
  let time = start, cursor = 0, words = '';
  for (const tag of text.matchAll(wordStamp)) {
    const next = millis(tag) + offset;
    const word = text.slice(cursor, tag.index);
    if (next < time || next >= 60_000_000 || (word && next === time)) return '';
    if (word) words += '(' + time + ',' + (next - time) + ',0)' + word;
    time = next;
    cursor = tag.index + tag[0].length;
  }
  if (!words || text.slice(cursor).trim()) return '';
  return '[' + start + ',' + (time - start) + ']' + words;
}

function readRows(raw, track) {
  if (typeof raw !== 'string' || !raw || raw.length > maxLength || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ufffd]/.test(raw)) return null;
  const text = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (!text.startsWith('[')) return null;
  const title = text.match(/^\[ti:([^\]\n]+)\]/im)?.[1] || track.title;
  const singer = text.match(/^\[ar:([^\]\n]+)\]/im)?.[1] || track.artist;
  if (!matchesKugouLyrics(track, title, singer)) return null;
  const offset = Number(text.match(/^\[offset:\s*([+-]?\d{1,7})\]/im)?.[1] || 0);
  const rows = [];
  for (const line of text.split('\n')) {
    if (line.length > 4096) return null;
    const content = line.replace(stamp, '').trim();
    const plain = content.replace(wordStamp, '').trim();
    if (!plain) continue;
    const tags = [...line.matchAll(stamp)];
    if (tags.length > 16 || rows.length + tags.length > 2000) return null;
    for (const tag of tags) {
      const time = Math.max(0, millis(tag) + offset);
      if (time >= 60_000_000) return null;
      rows.push({ time, text: plain, words: tags.length === 1 ? timedWords(content, time, offset) : '' });
    }
  }
  return rows.length ? rows.sort((a, b) => a.time - b.time) : null;
}

export function kugouLrc(source, track, layers = []) {
  const rows = readRows(source, track);
  if (!rows) return null;
  if (rows.length === 1 && /^(?:纯音乐|此歌曲为没有填词的纯音乐)[，,]?\s*请(?:您)?欣赏$/.test(rows[0].text)) {
    return { lrc: '', translation: '', instrumental: true };
  }
  const main = new Map();
  for (const row of rows) {
    // Some bilingual LRC files repeat a timestamp for each language.
    const existing = main.get(row.time);
    if (!existing) main.set(row.time, { ...row, subtitles: new Set() });
    else if (existing.text !== row.text) existing.subtitles.add(row.text);
  }
  const lines = [...main.values()];
  for (const layer of layers) {
    const extra = readRows(layer, track);
    if (!extra) return null;
    let index = 0, matched = false;
    for (const row of extra) {
      while (index + 1 < lines.length && Math.abs(lines[index + 1].time - row.time) < Math.abs(lines[index].time - row.time)) index++;
      const line = lines[index];
      if (Math.abs(line.time - row.time) >= 150) continue;
      matched = true;
      if (line.text !== row.text) line.subtitles.add(row.text);
    }
    if (!matched) return null;
  }
  const lrc = lines.map(line => timestamp(line.time) + line.text).join('\n');
  const translation = lines.filter(line => line.subtitles.size)
    .map(line => timestamp(line.time) + [...line.subtitles].join(' · ')).join('\n');
  const words = lines.every(line => line.words) ? lines.map(line => line.words).join('\n') : '';
  if (lrc.length > maxLength || translation.length > maxLength) return null;
  return { lrc, translation, instrumental: false, ...(words && words.length <= 256_000 && { wordLyrics: { format: 'yrc', text: words } }) };
}

// The primary file can be selected alone or together with its translated and
// romanized sidecars. Nothing is persisted or sent to a server.
export async function readKugouLyricFiles(files, track) {
  if (!files?.length || files.length > 3 || track?.platform !== 'kugou') return null;
  const slots = new Map();
  for (const file of files) {
    if (!/\.(?:e?lrc)$/i.test(file.name) || file.size > 512_000) return null;
    const slot = /\.(?:translation|trans|翻译)\.lrc$/i.test(file.name) ? 1
      : /\.(?:romaji|romanization|罗马音)\.lrc$/i.test(file.name) ? 2 : 0;
    if (slots.has(slot)) return null;
    slots.set(slot, file);
  }
  if (!slots.has(0)) return null;
  const [main, ...layers] = await Promise.all([0, 1, 2].filter(key => slots.has(key)).map(key => slots.get(key).text()));
  return kugouLrc(main, track, layers);
}
