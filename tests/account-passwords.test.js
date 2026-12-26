import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { createHandler } from '../server/api.js';
import { LocalD1 } from '../server/local-db.js';

const SITE = 'https://listen.test';
const DIRECT = 'https://direct.listen.test';
const LEGACY_NAME = '老听众';
const NEW_NAME = '新听众';
const PASSWORD = '带空格 的旋律和旧歌单 ♪';
const OTHER_PASSWORD = '这是一句完全不同的备用密码';
const TIME = 1_800_000_000_000;
const MINUTE = 60_000;

function fixture(t) {
  const db = new LocalD1({ dbPath: ':memory:' });
  t.after(() => db.close());
  let time = TIME;
  const env = {
    DB: db, PUBLIC_ORIGIN: SITE, ALLOWED_USERNAMES: LEGACY_NAME,
    COOKIE_PATH: '/music/', SESSION_COOKIE_NAME: 'tongpin_music_sid',
  };
  const handle = createHandler({ now: () => time });
  async function request(path, { data, cookie, host = SITE, origin = host } = {}) {
    const headers = new Headers();
    if (cookie) headers.set('Cookie', cookie);
    if (data) {
      headers.set('Origin', origin);
      headers.set('Content-Type', 'application/json');
    }
    const response = await handle(new Request(host + path, {
      method: data ? 'POST' : 'GET', headers, body: data ? JSON.stringify(data) : undefined,
    }), env);
    return { status: response.status, data: await response.json(), cookies: response.headers.getSetCookie() };
  }
  const post = (path, data, options) => request(path, { ...options, data });

  async function legacySession() {
    const token = randomBytes(32).toString('hex');
    const hash = createHash('sha256').update(token).digest('hex');
    await db.prepare('INSERT INTO sessions (sid_hash, username, expires_at, last_seen) VALUES (?, ?, ?, ?)')
      .bind(hash, LEGACY_NAME, time + 30 * MINUTE, time).run();
    return 'tongpin_music_sid=' + token;
  }

  return { db, request, post, legacySession, advance: minutes => { time += minutes * MINUTE; } };
}

function cookieFrom(response, name = 'tongpin_music_sid') {
  const cookie = response.cookies.find(value => value.startsWith(name + '='));
  assert.ok(cookie, 'response provides the expected cookie');
  assert.match(cookie, /; Path=\/music\/; HttpOnly; SameSite=Lax; Max-Age=\d+; Secure$/);
  return cookie.split(';')[0];
}

const credentials = (username, password = PASSWORD) => ({ username, password, confirmPassword: password });

test('public registration and login work past 30 accounts while device and name checks still apply', async t => {
  const { db, post } = fixture(t);
  for (let i = 0; i < 30; i++) {
    await db.prepare('INSERT INTO user_accounts (username, created_at) VALUES (?, ?)').bind('听众' + i, TIME).run();
  }
  const signup = await post('/api/register', credentials(NEW_NAME));
  assert.equal(signup.status, 200, JSON.stringify(signup.data));
  const cookie = cookieFrom(signup, 'tongpin_client');
  assert.equal((await post('/api/login', { username: NEW_NAME, password: PASSWORD })).status, 200);
  assert.equal((await post('/api/register', credentials(NEW_NAME))).status, 409);
  assert.equal((await post('/api/register', credentials('另一位听众'), { cookie })).status, 429);
  assert.equal((await post('/api/register', credentials('另一位听众'))).status, 200);
});

test('registration confirms the password before creating the account and sign-in works on another device', async t => {
  const { db, request, post } = fixture(t);
  assert.equal((await request('/api/session')).data.passwordAuth, true);
  assert.equal((await post('/api/register', { username: NEW_NAME })).data.error.code, 'account-password-required');
  assert.equal((await post('/api/register', { username: NEW_NAME, password: PASSWORD, confirmPassword: OTHER_PASSWORD })).data.error.code, 'account-password-mismatch');
  assert.equal(await db.prepare('SELECT username FROM user_accounts WHERE username = ?').bind(NEW_NAME).first(), null);

  const signup = await post('/api/register', credentials(NEW_NAME));
  assert.equal(signup.status, 200);
  const registeredDevice = cookieFrom(signup, 'tongpin_client');
  const saved = await db.prepare('SELECT password_hash FROM account_passwords WHERE username = ?').bind(NEW_NAME).first('password_hash');
  assert.match(saved, /^scrypt-32768-8-3\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(signup.data).includes(PASSWORD));
  assert.equal((await post('/api/login', { username: NEW_NAME }, { cookie: registeredDevice })).data.error.code, 'account-password-required');
  assert.equal((await post('/api/login', { username: NEW_NAME, password: OTHER_PASSWORD })).data.error.code, 'invalid-account-credentials');

  const login = await post('/api/login', { username: NEW_NAME, password: PASSWORD }, { host: DIRECT });
  const cookie = cookieFrom(login);
  assert.equal(login.status, 200);
  const bootstrap = await request('/api/bootstrap?space=solo', { host: DIRECT, cookie });
  assert.equal(bootstrap.status, 200);
  assert.equal(bootstrap.data.user.username, NEW_NAME);
  assert.equal(bootstrap.data.user.passwordSetupRequired, undefined);
  assert.ok(!JSON.stringify(bootstrap.data).includes(saved));
});

test('a valid old session can set a password without replacing the session or losing its library', async t => {
  const { request, post, legacySession } = fixture(t);
  const cookie = await legacySession();
  const original = await request('/api/session', { cookie });
  assert.equal(original.data.passwordSetupRequired, true);
  assert.equal((await request('/api/bootstrap?space=solo', { cookie })).data.user.passwordSetupRequired, true);
  const playlist = await post('/api/playlists?space=solo', { name: '原账号歌单' }, { cookie });
  assert.equal(playlist.status, 201);

  assert.equal((await post('/api/account/password', credentials(LEGACY_NAME), { origin: DIRECT, cookie })).data.error.code, 'origin-mismatch');
  assert.equal((await post('/api/account/password', credentials(LEGACY_NAME))).data.error.code, 'account-device-required');
  const changed = await post('/api/account/password', credentials(LEGACY_NAME), { cookie });
  assert.equal(changed.status, 200);
  assert.equal(changed.data.signedIn, true);
  assert.deepEqual(changed.cookies, []);
  assert.equal((await request('/api/session', { cookie })).data.passwordSetupRequired, false);
  assert.equal((await post('/api/account/password', credentials(LEGACY_NAME, OTHER_PASSWORD), { cookie })).data.error.code, 'account-password-already-set');

  const renamed = '改名后的听众';
  assert.equal((await post('/api/profile/name?space=solo', { username: renamed }, { cookie })).status, 200);
  assert.equal((await post('/api/login', { username: LEGACY_NAME, password: PASSWORD })).status, 403);
  const newDevice = await post('/api/login', { username: renamed, password: PASSWORD }, { host: DIRECT });
  assert.equal(newDevice.status, 200);
  const otherLibrary = await request('/api/playlists', { host: DIRECT, cookie: cookieFrom(newDevice) });
  assert.deepEqual(otherLibrary.data.playlists.map(item => item.id), [playlist.data.playlist.id]);
  assert.equal((await request('/api/session', { cookie })).data.user.username, renamed);
});

test('original device proof only works for a first setup, with exactly one winner in a concurrent setup', async t => {
  const { db, request, post, legacySession } = fixture(t);
  const oldSession = await legacySession();
  const proof = cookieFrom(await request('/api/session', { cookie: oldSession }), 'tongpin_client');
  assert.equal((await post('/api/logout', {}, { cookie: oldSession })).status, 200);
  assert.equal((await post('/api/login', { username: LEGACY_NAME }, { cookie: proof })).data.error.code, 'account-password-required');

  const parallel = await Promise.all([PASSWORD, OTHER_PASSWORD].map(password =>
    post('/api/account/password', credentials(LEGACY_NAME, password), { cookie: proof })));
  const index = parallel.findIndex(result => result.status === 200);
  assert.ok(index >= 0);
  assert.equal(parallel[index].data.signedIn, false);
  assert.equal(parallel[1 - index].data.error.code, 'account-password-already-set');
  assert.equal((await post('/api/login', { username: LEGACY_NAME, password: [PASSWORD, OTHER_PASSWORD][index] })).status, 200);

  const token = randomBytes(32).toString('hex');
  const clientHash = createHash('sha256').update('client:' + token).digest('hex');
  await db.prepare('INSERT INTO user_accounts (username, created_at, signup_client_hash) VALUES (?, ?, ?)').bind(NEW_NAME, TIME, clientHash).run();
  const copied = await post('/api/account/password', credentials(NEW_NAME), { cookie: proof });
  assert.equal(copied.data.error.code, 'account-device-required');
  const recognized = await post('/api/account/password', credentials(NEW_NAME), { cookie: 'tongpin_client=' + token });
  assert.equal(recognized.status, 200);
});

test('login attempts are limited per account across hosts and recover after the window', async t => {
  const { db, post, advance } = fixture(t);
  assert.equal((await post('/api/register', credentials(NEW_NAME))).status, 200);
  await db.prepare('INSERT INTO account_password_attempts (username, window_started_at, attempts) VALUES (?, ?, 7)').bind(NEW_NAME, TIME).run();
  assert.equal((await post('/api/login', { username: NEW_NAME, password: OTHER_PASSWORD })).status, 403);
  const blocked = await post('/api/login', { username: NEW_NAME, password: PASSWORD }, { host: DIRECT });
  assert.equal(blocked.status, 429);
  assert.deepEqual(blocked.cookies, []);
  advance(15);
  assert.equal((await post('/api/login', { username: NEW_NAME, password: PASSWORD }, { host: DIRECT })).status, 200);
});
