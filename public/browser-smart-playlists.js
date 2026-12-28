import { evaluateSmart, validateSmartRule } from './smart-playlist-rules.js';

// Older servers send track metadata but omit like dates and completed solo listens.
const supported = new Set(['liked', 'platform', 'artist', 'source']);
export const supportsBrowserField = field => supported.has(field);
export const browserSorts = ['library', 'title', 'artist'];

function validate(rule) {
  const valid = validateSmartRule(rule, (_, message) => { throw new Error(message); });
  if (!browserSorts.includes(valid.sort) || valid.conditions.some(row => !supported.has(row.field))) {
    throw new Error('当前服务器缺少这条规则需要的收听记录。');
  }
  return valid;
}

function browserStorage() {
  try { return window.localStorage; }
  catch { return null; }
}

export function browserSmartPlaylists(owner, library, storage = browserStorage()) {
  const key = 'tongpin.smart-playlists.v1.' + encodeURIComponent(owner);
  function read() {
    try {
      return JSON.parse(storage?.getItem(key) || '[]').map(({ id, revision, rule }) => {
        if (typeof id !== 'string' || !Number.isSafeInteger(revision)) throw new Error();
        return { id, revision, rule: validate(rule) };
      });
    } catch {
      throw new Error('无法读取此浏览器保存的智能歌单，请检查网站存储权限。');
    }
  }
  function write(lists) {
    try { storage.setItem(key, JSON.stringify(lists)); }
    catch { throw new Error('无法保存智能歌单，请检查浏览器存储空间和权限。'); }
  }

  return (action, data = {}) => {
    if (action === 'preview') {
      const { items, total } = evaluateSmart(validate(data.rule), library(), Date.now());
      return { total, items: items.map(({ track, liked }) => ({
        id: track.id, title: track.title, artist: track.artist, platform: track.platform,
        unavailable: Boolean(track.catalogOnly), liked,
      })) };
    }
    const lists = read();
    if (action === 'list') return { lists };
    const existing = lists.find(row => row.id === data.id);
    if (data.id !== undefined && (!existing || existing.revision !== data.revision)) {
      throw new Error('歌单已在其他页面变更，请重新打开智能歌单。');
    }
    const rest = lists.filter(row => row.id !== data.id);
    if (action === 'delete' && existing) {
      write(rest);
      return { deleted: true };
    }
    if (action !== 'save') throw new Error('请选择要修改的歌单。');
    if (rest.length >= 50) throw new Error('最多保存 50 张智能歌单。');
    const list = {
      id: existing?.id || crypto.randomUUID(),
      revision: Math.max(Date.now(), (existing?.revision ?? 0) + 1),
      rule: validate(data.rule),
    };
    write([list, ...rest]);
    return { list };
  };
}
