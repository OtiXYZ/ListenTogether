import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createHandler } from '../server/api.js';

class Statement {
  constructor(db, sql, args = []) { this.db = db; this.sql = sql; this.args = args; }
  bind(...args) { return new Statement(this.db, this.sql, args); }
  async run() { const result = this.db.prepare(this.sql).run(...this.args); return { meta: { changes: Number(result.changes) } }; }
  async first() { const row = this.db.prepare(this.sql).get(...this.args); return row ? { ...row } : null; }
  async all() { return { results: this.db.prepare(this.sql).all(...this.args).map(row => ({ ...row })) }; }
}

const DAY = 24 * 60 * 60 * 1000;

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
  db.exec(readFileSync(new URL('../drizzle/0008_account_listening.sql', import.meta.url), 'utf8'));
  const DB = {
    prepare: sql => new Statement(db, sql),
    batch: async statements => {
      db.exec('BEGIN');
      try { const rows = await Promise.all(statements.map(statement => statement.run())); db.exec('COMMIT'); return rows; }
      catch (error) { db.exec('ROLLBACK'); throw error; }
    },
  };
  const handler = createHandler({ now: () => now });
  const env = { DB, ALLOWED_USERNAMES: '柠檬,叶原', PRESENCE: null };
  const request = async (path, { method = 'GET', cookie, data, urlOrigin = 'https://listen.test', headerOrigin = urlOrigin } = {}) => {
    const headers = { ...(cookie ? { cookie } : {}) };
    if (method !== 'GET') Object.assign(headers, { origin: headerOrigin, 'content-type': 'application/json' });
    const response = await handler(new Request(`${urlOrigin}${path}`, {
      method, headers, ...(method !== 'GET' ? { body: JSON.stringify(data ?? {}) } : {}),
    }), env);
    return { status: response.status, data: await response.json(), setCookie: response.headers.get('set-cookie') };
  };
  const login = async (username, extraCookie = '') => {
    const result = await request('/api/login', { method: 'POST', data: { username }, cookie: extraCookie });
    assert.equal(result.status, 200, JSON.stringify(result.data));
    return [result.setCookie.split(';')[0], extraCookie].filter(Boolean).join('; ');
  };
  const register = async (username, cookie = '') => request('/api/register', { method: 'POST', data: { username }, cookie });
  return { request, login, register, advance: ms => { now += ms; }, close: () => db.close() };
}

test('registration adds a name to the login list and is limited to once per device per day', async t => {
  const f = fixture(); t.after(f.close);
  const created = await f.register('小明');
  assert.equal(created.status, 200, JSON.stringify(created.data));
  assert.equal(created.data.username, '小明');
  assert.match(created.setCookie, /tongpin_client=[a-f0-9]{64}/);
  const client = created.setCookie.split(';')[0];
  const session = await f.request('/api/session');
  assert.ok(session.data.whitelist.includes('小明'));
  const cookie = await f.login('小明', client);
  const bootstrap = await f.request('/api/bootstrap', { cookie });
  assert.equal(bootstrap.data.user.username, '小明');
  assert.ok(bootstrap.data.room.members.some(member => member.id === '小明'));
  const second = await f.request('/api/register', { method: 'POST', data: { username: '小刚' }, cookie: client });
  assert.equal(second.status, 429);
  assert.match(second.data.error.message, /24 小时/);
  const otherDevice = await f.register('小刚');
  assert.equal(otherDevice.status, 200, JSON.stringify(otherDevice.data));
  f.advance(DAY + 1);
  const nextDay = await f.request('/api/register', { method: 'POST', data: { username: '小美' }, cookie: client });
  assert.equal(nextDay.status, 200, JSON.stringify(nextDay.data));
});

test('registration rejects taken names, configured names, invalid names and cross-site callers', async t => {
  const f = fixture(); t.after(f.close);
  for (const name of ['柠檬', '叶原']) {
    const result = await f.register(name);
    assert.equal(result.status, 409);
  }
  for (const name of ['', '   ', 'x'.repeat(17), '名字\u0001']) {
    const result = await f.register(name);
    assert.equal(result.status, 400);
  }
  const evil = await f.request('/api/register', { method: 'POST', data: { username: '坏人' }, headerOrigin: 'https://evil.test' });
  assert.equal(evil.status, 403);
  assert.equal((await f.request('/api/session')).data.whitelist.includes('坏人'), false);
  await f.register('小蓝');
  assert.equal((await f.register('小蓝')).status, 409);
  assert.equal((await f.request('/api/login', { method: 'POST', data: { username: '不存在' } })).status, 403);
});

test('renaming moves the identity, data and login name, and retires the old name', async t => {
  const f = fixture(); t.after(f.close);
  const cookie = await f.login('柠檬');
  const avatar = { text: '柠', color: '#65839a' };
  assert.equal((await f.request('/api/profile/avatar', { method: 'PUT', cookie, data: { avatar } })).status, 200);
  const renamed = await f.request('/api/profile/name', { method: 'POST', cookie, data: { username: '新柠檬' } });
  assert.equal(renamed.status, 200, JSON.stringify(renamed.data));
  assert.deepEqual(renamed.data.user, { username: '新柠檬' });
  const bootstrap = await f.request('/api/bootstrap', { cookie });
  assert.equal(bootstrap.data.user.username, '新柠檬');
  assert.deepEqual(bootstrap.data.user.avatar, avatar);
  assert.equal(bootstrap.data.room.members.some(member => member.id === '新柠檬'), true);
  assert.equal(bootstrap.data.room.members.some(member => member.id === '柠檬'), false);
  assert.equal((await f.request('/api/login', { method: 'POST', data: { username: '柠檬' } })).status, 403);
  const relogin = await f.login('新柠檬');
  assert.deepEqual((await f.request('/api/profile/avatar', { cookie: relogin })).data.avatar, avatar);
});

test('renaming is limited to once per account per day and cannot take another name', async t => {
  const f = fixture(); t.after(f.close);
  const cookie = await f.login('叶原');
  assert.equal((await f.request('/api/profile/name', { method: 'POST', cookie, data: { username: '叶' } })).status, 200);
  const tooSoon = await f.request('/api/profile/name', { method: 'POST', cookie, data: { username: '叶子' } });
  assert.equal(tooSoon.status, 429);
  assert.match(tooSoon.data.error.message, /24 小时/);
  const taken = await f.request('/api/profile/name', { method: 'POST', cookie, data: { username: '柠檬' } });
  assert.equal(taken.status, 409);
  assert.equal((await f.request('/api/profile/name', { method: 'POST', data: { username: '游客' } })).status, 401);
  const evil = await f.request('/api/profile/name', { method: 'POST', cookie, data: { username: '游客' }, headerOrigin: 'https://evil.test' });
  assert.equal(evil.status, 403);
  assert.equal((await f.request('/api/profile/name', { method: 'POST', cookie, data: { username: '叶' } })).status, 400);
  f.advance(DAY + 1);
  assert.equal((await f.request('/api/profile/name', { method: 'POST', cookie, data: { username: '叶子' } })).status, 200);
  assert.equal((await f.request('/api/login', { method: 'POST', data: { username: '叶' } })).status, 403);
  await f.login('叶子');
});
