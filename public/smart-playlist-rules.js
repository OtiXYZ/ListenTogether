import { playlistDuplicateCandidates, MAX_IMPORT_TRACKS } from './playlist-organization.js';

const DAY = 86_400_000;
const sorts = ['library', 'title', 'artist', 'plays', 'last', 'oldest', 'liked'];
const text = value => typeof value === 'string' ? value.trim().normalize('NFKC').toLowerCase() : '';
const integer = (n, max) => Number.isSafeInteger(n) && n >= 1 && n <= max;
const conditions = {
  liked: value => typeof value === 'boolean',
  artist: value => typeof value === 'string' && value.length <= 100 && Boolean(text(value)),
  platform: value => typeof value === 'string' && /^[a-z][a-z0-9-]{0,39}$/.test(value),
  source: value => ['custom', 'imported', 'history'].includes(value),
  likedWithin: value => integer(value, 3650),
  unheard: value => integer(value, 3650),
  plays: value => integer(value, 50),
};

export function validateSmartRule(rule, bad) {
  const name = typeof rule?.name === 'string' ? rule.name.trim() : '';
  if (!name || [...name].length > 40 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(name)) bad('invalid-smart-name', '请输入 1 到 40 个字的歌单名。');
  if (!['all', 'any'].includes(rule.mode) || !sorts.includes(rule.sort) || typeof rule.dedupe !== 'boolean'
    || !integer(rule.limit, MAX_IMPORT_TRACKS) || !Array.isArray(rule.conditions)
    || !integer(rule.conditions.length, 10)) bad('invalid-smart-rule', '请设置 1 到 10 条规则，最多选取 2000 首。');
  const rows = rule.conditions.map(row => {
    if (typeof row?.field !== 'string' || !Object.hasOwn(conditions, row.field) || !conditions[row.field](row.value)) {
      bad('invalid-smart-condition', '请检查每条规则的条件和取值。');
    }
    return { field: row.field, value: row.value };
  });
  return { name, conditions: rows, mode: rule.mode, sort: rule.sort, limit: rule.limit, dedupe: rule.dedupe };
}

function predicate({ field, value }, now) {
  switch (field) {
    case 'liked': return item => item.liked === value;
    case 'artist': {
      const part = text(value);
      return ({ track }) => text(track.artist).includes(part) && track.artist !== '未知艺术家';
    }
    case 'platform': return item => item.track.platform === value;
    case 'source': return item => item.sources.has(value);
    case 'plays': return item => item.plays >= value;
    case 'likedWithin': return item => item.likedAt != null && item.likedAt >= now - DAY * value;
    case 'unheard': return item => item.last != null && !item.unknownTime && item.last < now - DAY * value;
  }
}

const collator = new Intl.Collator('zh-CN', { numeric: true });
function compare(sort, a, b) {
  if (sort === 'title' || sort === 'artist') return collator.compare(a.track[sort] || '', b.track[sort] || '');
  if (sort === 'plays') return b.plays - a.plays;
  if (sort === 'liked') return (b.likedAt ?? -1) - (a.likedAt ?? -1);
  if (sort === 'last') return (b.last ?? -1) - (a.last ?? -1);
  if (sort === 'oldest') return (a.last ?? Infinity) - (b.last ?? Infinity);
  return 0;
}

// Only the owner library supplies facts. Extra sources can contribute authorized
// track metadata through the same iterator, never likes or playback counters.
export function evaluateSmart(rule, { favorites, history, events, collections }, now) {
  const index = new Map();
  const timestamp = time => Number.isSafeInteger(time) && time > 0 && time <= now ? time : null;
  function add(track, origin) {
    if (typeof track?.id !== 'string' || !track.id || track.id.length > 70) return;
    let item = index.get(track.id);
    if (!item) {
      item = { track, sources: new Set(), liked: false, likedAt: null, plays: 0, last: null };
      index.set(track.id, item);
    }
    item.sources.add(origin);
    return item;
  }
  for (const track of favorites) {
    const item = add(track, 'liked');
    if (item) {
      item.liked = true;
      item.likedAt = timestamp(track.likedAt);
    }
  }
  for (const track of history) add(track, 'history');
  for (const event of events.slice(0, 50)) {
    const item = add(event?.track, 'solo');
    if (!item) continue;
    item.plays++;
    const at = timestamp(event.at);
    if (at == null) item.unknownTime = true;
    else item.last = Math.max(item.last ?? 0, at);
  }
  for (const { origin, tracks } of collections) {
    for (const track of tracks) add(track, origin);
  }
  const tests = rule.conditions.map(row => predicate(row, now));
  const matches = [];
  for (const item of index.values()) {
    if (rule.mode === 'all' ? tests.every(test => test(item)) : tests.some(test => test(item))) matches.push(item);
  }
  if (rule.sort !== 'library') matches.sort((a, b) => compare(rule.sort, a, b) || (a.track.id < b.track.id ? -1 : 1));
  const duplicates = rule.dedupe ? new Set(playlistDuplicateCandidates(matches.map(row => row.track)).map(row => row.index)) : null;
  return {
    total: matches.length - (duplicates?.size || 0),
    items: (duplicates ? matches.filter((_, i) => !duplicates.has(i)) : matches).slice(0, rule.limit),
  };
}
