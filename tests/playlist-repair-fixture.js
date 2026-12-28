import assert from 'node:assert/strict';
import { createHandler } from '../server/api.js';
import { LocalDatabase } from '../server/local-db.js';
export const song = (n, platform = 'netease', extra = {}) => ({ id: platform + ':' + n, platform, sourceId: String(n),
  title: '测试条目 ' + n, artist: '模拟歌手', duration: 200, album: '试验', cover: '', ...extra });

export function fixture(t, tracks = [song(1), song(2), song(1)], options = {}) {
  const DB = new LocalDatabase({ dbPath: ':memory:' });
  t.after(() => DB.close());
  let time = 1800000000000;
  const handle = createHandler({
    now: () => time,
    searchTracks: async (_, { platform }) => ({ tracks: platform === 'all'
      ? [song(1, 'qq'), song(2, 'qq', { album: 'Live' }), song(2, 'netease', { cover: 'https://example.invalid/cover' })] : [] }),
    resolveTrack: async track => ({ kind: track.id === 'netease:1' ? 'preview' : 'full',
      quality: { label: '模拟无损', lossless: true }, url: 'https://example.invalid/never-requested' }),
    ...options,
  });
  const env = { ALLOWED_USERNAMES: '测试甲,测试乙', DB };
  const post = async (path, data, cookie) => {
    const response = await handle(new Request('https://listen.test' + path, {
      method: 'POST', headers: { origin: 'https://listen.test', 'content-type': 'application/json', ...(cookie && { cookie }) },
      body: JSON.stringify(data),
    }), env);
    return { status: response.status, cookie: response.headers.get('set-cookie')?.split(';')[0], ...await response.json() };
  };
  const login = async (username = '测试甲') => {
    const result = await post('/api/login', { username });
    assert.equal(result.status, 200, result.message);
    return result.cookie;
  };
  const original = { id: 'original', name: '混合样例', sourceId: '123', platform: 'netease', tracks, total: tracks.length, updatedAt: time };
  const json = JSON.stringify(original);
  DB.prepare('INSERT INTO user_playlists (id, username, platform, source_id, name, data_json, updated_at, refresh_on_open) VALUES (?,?,?,?,?,?,?,1)')
    .bind(original.id, '测试甲', original.platform, original.sourceId, original.name, json, time).run();
  const read = id => DB.prepare('SELECT * FROM user_playlists WHERE id = ?').bind(id).first();
  const repair = (cookie, action, body = {}, list = original) => post('/api/playlists/' + list.id + '/repair',
    { action, owner: '测试甲', updatedAt: list.updatedAt, ...body }, cookie);
  return { DB, login, repair, read, json, env, handle, advance: ms => { time += ms; } };
}
