import { evaluateSmart, validateSmartRule } from '../public/smart-playlist-rules.js';

export { evaluateSmart };

const array = value => {
  try {
    const rows = JSON.parse(value);
    return Array.isArray(rows) ? rows : [];
  } catch { return []; }
};

export async function smartResults(db, username, rule, now, bad) {
  const valid = validateSmartRule(rule, bad);
  const [own, playlists] = await Promise.all([
    db.prepare('SELECT favorites_json, history_json, solo_listens_json FROM user_library WHERE username = ?').bind(username).first(),
    db.prepare('SELECT platform, data_json FROM user_playlists WHERE username = ? ORDER BY id').bind(username).all(),
  ]);
  function* collections() {
    for (const row of playlists.results) {
      let tracks;
      try { tracks = JSON.parse(row.data_json)?.tracks; }
      catch { continue; }
      if (Array.isArray(tracks)) yield { origin: row.platform === 'custom' ? 'custom' : 'imported', tracks };
    }
  }
  return evaluateSmart(valid, {
    favorites: array(own?.favorites_json), history: array(own?.history_json),
    events: array(own?.solo_listens_json), collections: collections(),
  }, now);
}

export async function smartRules(db, { username, sidHash }, data, time, bad) {
  const { action, id, revision } = data;
  if (action === 'list') {
    const { results } = await db.prepare('SELECT id, rule_json, revision FROM smart_playlists WHERE username = ? ORDER BY revision DESC, id')
      .bind(username).all();
    return { lists: results.map(row => ({ id: row.id, revision: row.revision, rule: JSON.parse(row.rule_json) })) };
  }
  const session = 'EXISTS (SELECT 1 FROM sessions WHERE sid_hash = ? AND username = ? AND expires_at > ?)';
  if (action === 'save' && id === undefined) {
    const rule = validateSmartRule(data.rule, bad);
    const key = crypto.randomUUID();
    const created = await db.prepare(`INSERT INTO smart_playlists (username, id, rule_json, revision)
      SELECT ?, ?, ?, ? WHERE ${session} AND (SELECT COUNT(*) FROM smart_playlists WHERE username = ?) < 50 RETURNING id`)
      .bind(username, key, JSON.stringify(rule), time, sidHash, username, time, username).first();
    if (!created) bad('smart-limit', '请检查登录状态，每个账号最多保存 50 张智能歌单。', 409);
    return { list: { id: key, rule, revision: time } };
  }
  if (!['save', 'delete'].includes(action) || typeof id !== 'string' || !Number.isSafeInteger(revision)) {
    bad('invalid-smart-action', '请选择要修改的智能歌单。');
  }
  const where = `WHERE username = ? AND id = ? AND revision = ? AND ${session} RETURNING id`;
  const params = [username, id, revision, sidHash, username, time];
  const rule = action === 'save' ? validateSmartRule(data.rule, bad) : null;
  const next = Math.max(time, revision + 1);
  const changed = rule
    ? await db.prepare('UPDATE smart_playlists SET rule_json = ?, revision = ? ' + where)
      .bind(JSON.stringify(rule), next, ...params).first()
    : await db.prepare('DELETE FROM smart_playlists ' + where).bind(...params).first();
  if (!changed) bad('smart-stale', '歌单或账号已变更，请重新打开智能歌单。', 409);
  return rule ? { list: { id, rule, revision: next } } : { deleted: true };
}
