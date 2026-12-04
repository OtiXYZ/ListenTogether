import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHandler } from '../server/api.js';
import { LocalD1 } from '../server/local-db.js';

function fixture() {
  let now = 1_800_000_000_000;
  const DB = new LocalD1({ dbPath: ':memory:' });
  const handler = createHandler({ now: () => now });
  const request = async (path, { method = 'GET', cookie, data, urlOrigin = 'https://listen.test', headerOrigin = urlOrigin } = {}) => {
    const response = await handler(new Request(`${urlOrigin}${path}`, { method, headers: { ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? { origin: headerOrigin, 'content-type': 'application/json' } : {}) , ...(data !== undefined ? { 'content-length': String(Buffer.byteLength(JSON.stringify(data))) } : {}) }, ...(method !== 'GET' ? { body: JSON.stringify(data ?? {}) } : {}) }), { DB, ALLOWED_USERNAMES: '柠檬,叶原', PRESENCE: null });
    return { response, status: response.status, data: await response.json() };
  };
  const login = async username => (await request('/api/login', { method: 'POST', data: { username } })).response.headers.get('set-cookie').split(';')[0];
  return { request, login, close: () => DB.close(), setNow: value => { now = value; } };
}

test('avatar is stored per whitelisted username and shared through room member snapshots', async t => {
  const f = fixture(); t.after(f.close);
  const alice = await f.login('柠檬');
  const bob = await f.login('叶原');
  const saved = await f.request('/api/profile/avatar', { method: 'PUT', cookie: alice, data: { avatar: { text: '同频超长', color: '#65839a' } } });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.data.avatar, { text: '同频', color: '#65839a' });
  const bootstrap = await f.request('/api/bootstrap', { cookie: bob });
  assert.deepEqual(bootstrap.data.room.members.find(member => member.id === '柠檬').avatar, { text: '同频', color: '#65839a' });
  const reLogin = await f.login('柠檬');
  assert.deepEqual((await f.request('/api/profile/avatar', { cookie: reLogin })).data.avatar, { text: '同频', color: '#65839a' });
  assert.deepEqual((await f.request('/api/session', { cookie: reLogin })).data.user.avatar, { text: '同频', color: '#65839a' });
});

test('avatar API enforces login, same-origin JSON, valid image bounds, and reset', async t => {
  const f = fixture(); t.after(f.close);
  assert.equal((await f.request('/api/profile/avatar', { method: 'PUT', data: { avatar: { text: 'A', color: '#abcdef' } } })).status, 401);
  const alice = await f.login('柠檬');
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
