import { parseLrc, currentLyricIndex } from './lyrics-page.js';

const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter() : null;
const characters = text => segmenter
  ? Array.from(segmenter.segment(text), part => part.segment)
  : Array.from(text);

function timedWords(source) {
  const rows = [];
  if (source?.format !== 'yrc' || typeof source.text !== 'string') return rows;
  for (const row of source.text.slice(0, 200000).split(/\r?\n/)) {
    const header = row.match(/^\[(\d+),(\d+)\]/);
    if (!header) continue;
    const words = [];
    let text = '';
    for (const match of row.matchAll(/\((\d+),(\d+),\d+\)(.*?)(?=\(\d+,\d+,\d+\)|$)/g)) {
      const start = Number(match[1]) / 1000;
      const duration = Number(match[2]) / 1000;
      if (match[3] && Number.isFinite(start + duration)) {
        words.push({ start, duration, text: match[3] });
        text += match[3];
      }
    }
    if (text.trim()) rows.push({ time: Number(header[1]) / 1000, words, text });
  }
  return rows;
}

function distribute(text, start, duration) {
  const parts = characters(text);
  return parts.map((part, index) => ({ time: start + duration * index / parts.length, length: part.length }));
}

export function desktopTimeline(data) {
  if (data.instrumental) return { lines: [], message: '纯音乐' };
  const lines = parseLrc(data.lrc || '');
  if (lines[0]?.time == null) return { lines: [], message: lines.length ? '歌词缺少时间轴' : '暂无歌词' };
  const translations = parseLrc(data.translation || '');
  const words = timedWords(data.wordLyrics);
  let tr = 0, word = 0;
  for (const line of lines) {
    while (translations[tr]?.time < line.time - .15) tr++;
    const translation = translations[tr];
    if (translation?.time != null && Math.abs(translation.time - line.time) < .15 && translation.text !== line.text) {
      line.translation = translation.text;
    }
    while (words[word]?.time < line.time - .25) word++;
    const row = words[word];
    if (row && line.text.length <= 1024 && Math.abs(row.time - line.time) <= .25 && row.text.trim() === line.text) {
      const leading = characters(row.text.match(/^\s*/)[0]).length;
      const stamps = row.words.flatMap(part => distribute(part.text, part.start, part.duration));
      line.stamps = stamps.slice(leading, leading + characters(line.text).length);
    }
  }
  return { lines };
}

// Pass the same adjusted seconds as the main lyric renderer. Never seek audio here.
export function desktopLine(timeline, seconds, duration, { bilingual, highlight }) {
  const { lines, message } = timeline;
  const index = currentLyricIndex(lines, seconds);
  const line = lines[index];
  if (!line) return { text: message || '等待第一句', translation: '', highlight: 0 };
  if (line.text.length > 1024) return { text: '本行过长，请在播放器查看', translation: '', highlight: 0 };
  const translation = bilingual && line.translation?.length <= 1024 ? line.translation : '';
  let count = 0;
  if (highlight) {
    // Ordinary LRC has no word stamps. Estimate only within the current line.
    if (!line.stamps) {
      const end = lines[index + 1]?.time ?? (duration > line.time ? duration : line.time + 5);
      line.stamps = distribute(line.text, line.time, Math.min(8, end - line.time));
    }
    for (const character of line.stamps) {
      if (character.time > seconds) break;
      count += character.length;
    }
  }
  return { text: line.text, translation, highlight: count };
}
