import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, stat, readdir, chmod, symlink, rm } from 'node:fs/promises';
import { createCipheriv, randomBytes, createHash } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { auditMusicGrant, runAuditCLI } from '../scripts/audit-music-grant.mjs';

const TIME = 1_800_000_000_000;
const SID = 'a'.repeat(64), OTHER_SID = 'b'.repeat(64);
const COOKIE = 'uin=o000123456; qqmusic_key=synthetic-private-key; qm_keyst=synthetic-other-secret';
const entry = (cookie = COOKIE, expiresAt = TIME + 100_000) => ({ cookie, nickname: 'private-nickname', expiresAt });
const json = data => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } });
const clean = result => {
  const output = JSON.stringify(result);
  assert.doesNotMatch(output, /synthetic-private|synthetic-other|private-nickname|123456|qqmusic_key|qm_keyst|sidHash|https?:/);
  assert.ok(!output.includes(SID));
  assert.ok(!output.includes(OTHER_SID));
  return output;
};

async function fixture(t, entries = { [`${SID}:qq`]: entry() }, { owner = false, wal = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'tongpin-grant-audit-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await chmod(root, 0o700);
  const directory = join(root, 'music-accounts'); await mkdir(directory, { mode: 0o700 });
  const key = randomBytes(32), iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv); cipher.setAAD(Buffer.from('tongpin-music-accounts:v1'));
  const data = Buffer.concat([cipher.update(JSON.stringify(entries)), cipher.final()]);
  await writeFile(join(directory, 'accounts.key'), key, { mode: 0o600 });
  await writeFile(join(directory, 'accounts.enc'), JSON.stringify({ version: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') }), { mode: 0o600 });
  const dbPath = join(root, 'room.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec('CREATE TABLE sessions (sid_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);');
  if (owner) db.prepare('INSERT INTO sessions VALUES (?, ?)').run(SID, TIME + 50_000);
  if (wal) { db.exec('PRAGMA journal_mode=WAL;'); db.prepare('INSERT OR IGNORE INTO sessions VALUES (?, ?)').run(OTHER_SID, TIME + 50_000); }
  else db.close();
  if (wal) t.after(() => db.close());
  await chmod(dbPath, 0o600);
  return { root, directory, dbPath, db, now: TIME };
}

async function snapshot(root) {
  const found = {};
  async function visit(path, prefix = '') {
    for (const name of await readdir(path)) {
      const p = join(path, name), info = await stat(p, { bigint: true }), label = prefix + name;
      if (info.isDirectory()) await visit(p, label + '/');
      else found[label] = { size: String(info.size), mode: String(info.mode), mtimeNs: String(info.mtimeNs), sha: createHash('sha256').update(await readFile(p)).digest('hex') };
    }
  }
  await visit(root); return found;
}

test('default inventory is offline and leaves bytes, modes, mtimes and missing files unchanged', async t => {
  const f = await fixture(t, { [`${SID}:qq`]: entry(), [`${OTHER_SID}:netease`]: entry('MUSIC_U=synthetic-private-key', TIME - 1) }, { owner: true });
  const before = await snapshot(f.root);
  const result = await auditMusicGrant({ ...f, fetchImpl: () => assert.fail('inventory must not fetch') });
  assert.equal(result.vault.state, 'readable');
  assert.equal(result.entries[0].roomOwner, 'present');
  assert.equal(result.entries[1].storedLifetimeValid, false);
  assert.equal(result.qqCheck.state, 'not_requested');
  assert.deepEqual(await snapshot(f.root), before); clean(result);
  await rm(join(f.directory, 'accounts.enc'));
  const keyOnly = await snapshot(f.root);
  const empty = await auditMusicGrant({ ...f, checkQQ: true, fetchImpl: () => assert.fail('empty vault must not fetch') });
  assert.equal(empty.vault.code, 'VAULT_MISSING'); assert.equal(empty.counts.total, 0);
  assert.deepEqual(await snapshot(f.root), keyOnly); clean(empty);
});

test('an orphan original grant can be checked without rebinding or granting room access', async t => {
  const f = await fixture(t), calls = [];
  const before = await snapshot(f.root);
  const result = await auditMusicGrant({ ...f, checkQQ: true, fetchImpl: async (input, options) => {
    const url = new URL(input); calls.push({ url, options });
    assert.equal(url.origin + url.pathname, 'https://c6.y.qq.com/rsc/fcgi-bin/fcg_get_profile_homepage.fcg');
    assert.equal(url.searchParams.get('userid'), '123456');
    assert.equal(url.searchParams.get('loginUin'), '123456');
    assert.equal(url.searchParams.get('hostUin'), '0');
    assert.equal(options.redirect, 'manual');
    return json({ code: options.headers.Cookie ? 0 : 1000, data: { nickname: 'private-nickname', cookie: COOKIE } });
  } });
  assert.equal(calls.length, 2); assert.equal(calls.filter(call => call.options.headers.Cookie === COOKIE).length, 1);
  assert.equal(calls.find(call => !call.options.headers.Cookie).url.searchParams.get('g_tk'), '5381');
  assert.equal(result.qqCheck.state, 'authenticated'); assert.equal(result.entries[0].roomOwner, 'missing');
  assert.equal(result.webAccessRestored, false);
  assert.deepEqual(await snapshot(f.root), before); clean(result);
});

test('public profile and unrecognized responses never prove authentication', async t => {
  const f = await fixture(t);
  for (const [authCode, anonCode, expected, code] of [[0, 0, 'unknown', 'QQ_PUBLIC_PROFILE_NOT_AUTH_PROOF'], [0, 9999, 'unknown', 'QQ_CHECK_UNRECOGNIZED_CODE'], [1000, 1000, 'not_authenticated', 'QQ_AUTHENTICATION_REJECTED']]) {
    const result = await auditMusicGrant({ ...f, checkQQ: true, fetchImpl: async (_, options) => json({ code: options.headers.Cookie ? authCode : anonCode }) });
    assert.equal(result.qqCheck.state, expected); assert.equal(result.qqCheck.code, code); clean(result);
  }
});

test('invalid cookie, expired grant and multiple unexpired QQ grants make no requests', async t => {
  for (const [entries, expected] of [
    [{ [`${SID}:qq`]: entry('uin=123456; qqmusic_key=bad\r\nsecret') }, 'invalid_cookie'],
    [{ [`${SID}:qq`]: entry('uin=0; qqmusic_key=secret') }, 'invalid_cookie'],
    [{ [`${SID}:qq`]: entry('uin=123456; missing=secret') }, 'invalid_cookie'],
    [{ [`${SID}:qq`]: entry(COOKIE, TIME - 1) }, 'no_candidate'],
    [{ [`${SID}:qq`]: entry(), [`${OTHER_SID}:qq`]: entry() }, 'ambiguous'],
  ]) {
    const f = await fixture(t, entries);
    const result = await auditMusicGrant({ ...f, checkQQ: true, fetchImpl: () => assert.fail('invalid or ambiguous grants must not fetch') });
    assert.equal(result.qqCheck.state, expected); assert.equal(result.qqCheck.requestCount, 0); clean(result);
  }
});

test('vault rejects unsafe permissions, symlinks, wrong key size and ciphertext tampering without leaking errors', async t => {
  for (const kind of ['permission', 'symlink', 'key', 'tamper']) {
    const f = await fixture(t), path = join(f.directory, 'accounts.enc');
    if (kind === 'permission') await chmod(path, 0o644);
    if (kind === 'symlink') { const bytes = await readFile(path); await rm(path); await writeFile(join(f.root, 'outside'), bytes, { mode: 0o600 }); await symlink(join(f.root, 'outside'), path); }
    if (kind === 'key') await writeFile(join(f.directory, 'accounts.key'), 'short-private-key');
    if (kind === 'tamper') { const value = JSON.parse(await readFile(path)); value.tag = randomBytes(16).toString('base64'); await writeFile(path, JSON.stringify(value)); }
    const result = await auditMusicGrant({ ...f, checkQQ: true, fetchImpl: () => assert.fail('unsafe vault must not fetch') });
    assert.equal(result.vault.state, 'error'); assert.equal(result.qqCheck.requestCount, 0); clean(result);
  }
});

test('WAL owner status stays unknown and all original DB/WAL/SHM bytes remain unchanged', async t => {
  const f = await fixture(t, undefined, { wal: true });
  const before = await snapshot(f.root);
  const result = await auditMusicGrant({ ...f, checkQQ: true, fetchImpl: async (_, options) => json({ code: options.headers.Cookie ? 0 : 1000 }) });
  assert.equal(result.roomDatabase.code, 'DB_WAL_REQUIRES_SNAPSHOT');
  assert.equal(result.entries[0].roomOwner, 'unknown'); assert.equal(result.entries[0].roomOwnerSessionUnexpired, null);
  assert.equal(result.qqCheck.state, 'authenticated');
  assert.deepEqual(await snapshot(f.root), before); clean(result);
});

test('network, malformed JSON, missing codes, oversized bodies and redirects expose only fixed errors', async t => {
  const f = await fixture(t);
  const cases = [
    [async () => { throw new Error('https://secret.example/?cookie=synthetic-private-key'); }, 'QQ_CHECK_NETWORK'],
    [async () => new Response('private-nickname invalid JSON'), 'QQ_CHECK_INVALID_JSON'],
    [async () => json({ cookie: COOKIE }), 'QQ_CHECK_MISSING_CODE'],
    [async () => new Response('x', { headers: { 'content-length': '524289' } }), 'QQ_CHECK_BODY_TOO_LARGE'],
    [async () => new Response('x'.repeat(524289)), 'QQ_CHECK_BODY_TOO_LARGE'],
    [async () => new Response('', { status: 302, headers: { Location: 'https://secret.example/?cookie=synthetic-private-key' } }), 'QQ_CHECK_REDIRECT'],
  ];
  for (const [fetchImpl, code] of cases) {
    const result = await auditMusicGrant({ ...f, checkQQ: true, fetchImpl });
    assert.equal(result.qqCheck.state, 'unknown'); assert.equal(result.qqCheck.code, code); clean(result);
  }
});

test('one total deadline bounds both requests even if an injected transport ignores abort', async t => {
  const f = await fixture(t); let count = 0;
  const start = Date.now();
  const result = await auditMusicGrant({ ...f, checkQQ: true, timeoutMs: 20, fetchImpl: () => { count++; return new Promise(() => {}); } });
  assert.equal(count, 2); assert.equal(result.qqCheck.code, 'QQ_CHECK_TIMEOUT');
  assert.ok(Date.now() - start < 1000); clean(result);
});

test('CLI inventory supports explicit paths and never echoes unknown arguments or private file errors', async t => {
  const f = await fixture(t); let output = '';
  const status = await runAuditCLI(['--directory', f.directory, '--db-path', f.dbPath], { write: value => { output += value; }, fetchImpl: () => assert.fail('CLI inventory must remain offline') });
  assert.equal(status, 0); clean(JSON.parse(output));
  output = '';
  assert.equal(await runAuditCLI(['--synthetic-private-key'], { write: value => { output += value; } }), 1);
  assert.deepEqual(JSON.parse(output), { error: { code: 'INVALID_ARGUMENTS' } });
});
