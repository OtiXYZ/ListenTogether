import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createHandler } from '../server/api.js';

class Statement {
  constructor(db, sql, args = []) { this.db = db; this.sql = sql; this.args = args; }
  bind(...args) { return new Statement(this.db, this.sql, args); }
  async run() { const result = this.db.prepare(this.sql).run(...this.args); return { meta: { changes: Number(result.changes) } }; }
  async first() { const row = this.db.prepare(this.sql).get(...this.args); return row ? { ...row } : null; }
  async all() { return { results: this.db.prepare(this.sql).all(...this.args).map(row => ({ ...row })) }; }
}

function fixture() {
  let now = 1_800_000_000_000;
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE sessions(sid_hash TEXT PRIMARY KEY, username TEXT NOT NULL, expires_at INTEGER NOT NULL, last_seen INTEGER NOT NULL);
    CREATE TABLE user_playlists(id TEXT PRIMARY KEY, username TEXT NOT NULL, platform TEXT NOT NULL, source_id TEXT NOT NULL, name TEXT NOT NULL, data_json TEXT NOT NULL, updated_at INTEGER NOT NULL, refresh_on_open INTEGER NOT NULL DEFAULT 0, UNIQUE(username,platform,source_id));
    CREATE TABLE user_library(username TEXT PRIMARY KEY, favorites_json TEXT NOT NULL DEFAULT '[]', history_json TEXT NOT NULL DEFAULT '[]');
    CREATE TABLE user_profiles(username TEXT PRIMARY KEY, avatar_json TEXT NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE user_accounts(username TEXT PRIMARY KEY, created_at INTEGER NOT NULL, last_renamed_at INTEGER NOT NULL DEFAULT 0, signup_client_hash TEXT);
    CREATE TABLE retired_names(username TEXT PRIMARY KEY, retired_at INTEGER NOT NULL);
    CREATE TABLE registration_throttle(client_hash TEXT PRIMARY KEY, last_registered_at INTEGER NOT NULL);
    CREATE TABLE room(id TEXT PRIMARY KEY, revision INTEGER NOT NULL, state_json TEXT NOT NULL);`);
  const DB = { prepare: sql => new Statement(db, sql), batch: async statements => { db.exec('BEGIN'); try { const rows = await Promise.all(statements.map(s => s.run())); db.exec('COMMIT'); return rows; } catch (error) { db.exec('ROLLBACK'); throw error; } } };
  const handler = createHandler({ now: () => now });
  const request = async (path, { method = 'GET', cookie, data, urlOrigin = 'https://listen.test', headerOrigin = urlOrigin } = {}) => {
    const response = await handler(new Request(`${urlOrigin}${path}`, { method, headers: { ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? { origin: headerOrigin, 'content-type': 'application/json' } : {}) , ...(data !== undefined ? { 'content-length': String(Buffer.byteLength(JSON.stringify(data))) } : {}) }, ...(method !== 'GET' ? { body: JSON.stringify(data ?? {}) } : {}) }), { DB, ALLOWED_USERNAMES: '柠七,叶舟', PRESENCE: null });
    return { response, status: response.status, data: await response.json() };
  };
  const login = async username => (await request('/api/login', { method: 'POST', data: { username } })).response.headers.get('set-cookie').split(';')[0];
  return { request, login, close: () => db.close(), setNow: value => { now = value; } };
}

test('avatar is stored per whitelisted username and shared through room member snapshots', async t => {
  const f = fixture(); t.after(f.close);
  const alice = await f.login('柠七');
  const bob = await f.login('叶舟');
  const saved = await f.request('/api/profile/avatar', { method: 'PUT', cookie: alice, data: { avatar: { text: '同频超长', color: '#65839a' } } });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.data.avatar, { text: '同频', color: '#65839a' });
  const bootstrap = await f.request('/api/bootstrap', { cookie: bob });
  assert.deepEqual(bootstrap.data.room.members.find(member => member.id === '柠七').avatar, { text: '同频', color: '#65839a' });
  const reLogin = await f.login('柠七');
  assert.deepEqual((await f.request('/api/profile/avatar', { cookie: reLogin })).data.avatar, { text: '同频', color: '#65839a' });
  assert.deepEqual((await f.request('/api/session', { cookie: reLogin })).data.user.avatar, { text: '同频', color: '#65839a' });
});

test('avatar API enforces login, same-origin JSON, valid image bounds, and reset', async t => {
  const f = fixture(); t.after(f.close);
  assert.equal((await f.request('/api/profile/avatar', { method: 'PUT', data: { avatar: { text: 'A', color: '#abcdef' } } })).status, 401);
  const alice = await f.login('柠七');
  assert.equal((await f.request('/api/profile/avatar', { method: 'PUT', cookie: alice, headerOrigin: 'https://evil.test', data: { avatar: { text: 'A', color: '#abcdef' } } })).status, 403);
  for (const avatar of [{ text: 'A', color: 'red' }, { text: 'OK', color: '#abcdef', image: 'https://evil.test/x' }, { image: 'data:image/png;base64,QUFBQQ==' }]) {
    const result = await f.request('/api/profile/avatar', { method: 'PUT', cookie: alice, data: { avatar } });
    assert.equal(result.status, 400);
  }
  assert.equal((await f.request('/api/profile/avatar', { method: 'PUT', cookie: alice, data: { avatar: { image: `data:image/png;base64,${'A'.repeat(550_000)}` } } })).status, 413);
  assert.equal((await f.request('/api/profile/avatar', { method: 'PUT', cookie: alice, data: { avatar: { text: 'A', color: '#abcdef' } } })).status, 200);
  const reset = await f.request('/api/profile/avatar', { method: 'PUT', cookie: alice, data: { avatar: null } });
  assert.equal(reset.status, 200);
  assert.equal(reset.data.avatar, null);
  assert.equal((await f.request('/api/profile/avatar', { cookie: alice })).data.avatar, null);
});
