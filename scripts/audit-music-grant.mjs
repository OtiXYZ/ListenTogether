#!/usr/bin/env node
/**
 * Operator-only audit of an already-authorized music grant. No HTTP endpoint,
 * account rebinding, QR flow, credential export, renewal or persistent writes.
 * The optional QQ check establishes only platform authentication, not playback
 * rights and not access through the room API.
 */
import { constants, openSync, closeSync, fstatSync, lstatSync, readSync } from 'node:fs';
import { createDecipheriv } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const WEB_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const VAULT_LIMIT = 4 * 1024 * 1024;
const ENTRY_LIMIT = 256;
const RESPONSE_LIMIT = 512 * 1024;
const QQ_ENDPOINT = 'https://c6.y.qq.com/rsc/fcgi-bin/fcg_get_profile_homepage.fcg';
const AAD = Buffer.from('tongpin-music-accounts:v1');
const safeError = code => Object.assign(new Error(code), { auditCode: code });
const fixedCode = error => typeof error?.auditCode === 'string' ? error.auditCode : 'AUDIT_FAILED';
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);

function inspect(path, { directory = false, privateFile = true } = {}) {
  let info;
  try { info = lstatSync(path); }
  catch (error) { if (error.code === 'ENOENT') return null; throw safeError('FILE_UNREADABLE'); }
  if (info.isSymbolicLink() || (directory ? !info.isDirectory() : !info.isFile())) throw safeError('UNSAFE_FILE_TYPE');
  if (privateFile && process.platform !== 'win32' && (info.mode & 0o077)) throw safeError('UNSAFE_FILE_PERMISSIONS');
  return info;
}

/** Open only regular existing files, refusing final-component symlinks/races. */
function readExisting(path, maximum) {
  const before = inspect(path);
  if (!before) return null;
  if (before.size > maximum) throw safeError('FILE_TOO_LARGE');
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino
      || opened.size !== before.size || opened.mtimeMs !== before.mtimeMs) throw safeError('FILE_CHANGED');
    const bytes = Buffer.alloc(opened.size + 1);
    let used = 0;
    while (used < bytes.length) {
      const count = readSync(fd, bytes, used, bytes.length - used, used);
      if (!count) break;
      used += count;
    }
    const after = fstatSync(fd);
    if (used !== opened.size || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs) throw safeError('FILE_CHANGED');
    return bytes.subarray(0, used);
  } catch (error) {
    if (error.auditCode) throw error;
    throw safeError('FILE_UNREADABLE');
  } finally { if (fd !== undefined) closeSync(fd); }
}

function decodeBase64(value, length) {
  if (typeof value !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) throw safeError('VAULT_INVALID');
  const bytes = Buffer.from(value, 'base64');
  if (length !== undefined && bytes.length !== length) throw safeError('VAULT_INVALID');
  return bytes;
}

function readVault(directory) {
  if (!inspect(directory, { directory: true })) return { state: 'empty', code: 'VAULT_MISSING', entries: [] };
  // A key alone is not an account. Do not create a missing key or encrypted file.
  const encrypted = readExisting(join(directory, 'accounts.enc'), VAULT_LIMIT);
  if (encrypted === null) {
    const key = readExisting(join(directory, 'accounts.key'), 32);
    if (key) {
      const valid = key.length === 32; key.fill(0);
      if (!valid) throw safeError('KEY_INVALID');
    }
    return { state: 'empty', code: 'VAULT_MISSING', entries: [] };
  }
  const key = readExisting(join(directory, 'accounts.key'), 32);
  if (!key || key.length !== 32) throw safeError('KEY_INVALID');
  try {
    const envelope = JSON.parse(encrypted.toString('utf8'));
    if (!envelope || envelope.version !== 1) throw safeError('VAULT_INVALID');
    const iv = decodeBase64(envelope.iv, 12), tag = decodeBase64(envelope.tag, 16), data = decodeBase64(envelope.data);
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(AAD); decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(data), decipher.final()]);
    try {
      const parsed = JSON.parse(plaintext.toString('utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw safeError('VAULT_INVALID');
      const pairs = Object.entries(parsed);
      if (pairs.length > ENTRY_LIMIT) throw safeError('VAULT_TOO_MANY_ENTRIES');
      const entries = pairs.map(([id, value]) => {
        const match = /^([a-f0-9]{64}):(netease|qq)$/.exec(id);
        if (!match || !value || typeof value !== 'object' || Array.isArray(value)
          || typeof value.expiresAt !== 'number' || !Number.isFinite(value.expiresAt)) throw safeError('VAULT_INVALID');
        return { sidHash: match[1], platform: match[2], expiresAt: value.expiresAt, cookie: value.cookie };
      });
      return { state: 'readable', code: 'VAULT_READABLE', entries };
    } finally { plaintext.fill(0); }
  } catch (error) { throw safeError(error?.auditCode || 'VAULT_INVALID'); }
  finally { key.fill(0); }
}

/**
 * A read-only SQLite connection can still write its WAL shared-memory index.
 * Refuse WAL databases/sidecars rather than silently modifying an online DB.
 * A stable rollback-journal DB can be queried without creating a room session.
 */
function readOwners(dbPath, entries, now) {
  let database;
  try {
    if (!entries.length) return { state: 'not_needed', code: 'DB_NO_GRANTS', owners: new Map() };
    const info = inspect(dbPath);
    if (!info) return { state: 'unknown', code: 'DB_MISSING', owners: new Map() };
    for (const suffix of ['-wal', '-shm', '-journal']) {
      try {
        if (lstatSync(dbPath + suffix)) return { state: 'unknown', code: suffix === '-journal' ? 'DB_JOURNAL_REQUIRES_SNAPSHOT' : 'DB_WAL_REQUIRES_SNAPSHOT', owners: new Map() };
      } catch (error) { if (error.code !== 'ENOENT') throw safeError('DB_UNREADABLE'); }
    }
    const head = readExisting(dbPath, 32 * 1024 * 1024);
    if (!head || head.length < 100 || head.subarray(0, 16).toString() !== 'SQLite format 3\0') throw safeError('DB_INVALID');
    if (head[18] === 2 || head[19] === 2) return { state: 'unknown', code: 'DB_WAL_REQUIRES_SNAPSHOT', owners: new Map() };
    // Refuse a path replacement between validation and SQLite open.
    const again = inspect(dbPath);
    if (!again || again.dev !== info.dev || again.ino !== info.ino || again.mtimeMs !== info.mtimeMs) throw safeError('DB_CHANGED');
    database = new DatabaseSync(dbPath, { readOnly: true, allowExtension: false });
    const table = database.prepare("SELECT type FROM sqlite_schema WHERE name = 'sessions'").get();
    if (table?.type !== 'table') throw safeError('DB_SCHEMA_INVALID');
    const statement = database.prepare('SELECT expires_at FROM sessions WHERE sid_hash = ?');
    // Existence/TTL in SQLite is inventory only: no whitelist or browser
    // authentication is restored or inferred from an ownerPresent count.
    const owners = new Map(entries.map(entry => {
      const row = statement.get(entry.sidHash);
      return [entry.sidHash, row ? { state: 'present', sessionUnexpired: typeof row.expires_at === 'number' && row.expires_at > now } : { state: 'missing', sessionUnexpired: false }];
    }));
    return { state: 'readable', code: 'DB_READ_ONLY', owners };
  } catch (error) { return { state: 'unknown', code: error?.auditCode?.startsWith('DB_') ? error.auditCode : 'DB_UNREADABLE', owners: new Map() }; }
  finally { try { database?.close(); } catch { /* Never expose an engine error. */ } }
}

function qqIdentity(cookie) {
  if (typeof cookie !== 'string' || !cookie || cookie.length > 16384 || !/^[\x20-\x7e]+$/.test(cookie)) return null;
  const values = new Map();
  for (const part of cookie.split(';')) {
    if (!part.trim()) continue;
    const at = part.indexOf('=');
    if (at < 1) return null;
    const name = part.slice(0, at).trim();
    if (!/^[!#$%&'*+.^_`|~\w-]+$/.test(name) || values.has(name)) return null;
    let value;
    try { value = decodeURIComponent(part.slice(at + 1).trim()); } catch { return null; }
    if (!/^[\x20-\x7e]*$/.test(value)) return null;
    values.set(name, value);
  }
  const raw = values.get('uin') || values.get('p_uin');
  const key = values.get('qqmusic_key');
  if (!/^(?:o)?\d{1,13}$/.test(raw || '') || !key || key.length > 4096 || values.has('wxopenid')) return null;
  const uin = String(Number(raw.replace(/^o/, '')));
  if (uin === '0') return null;
  let hash = 5381;
  for (const character of key) hash = (hash + (hash << 5) + character.charCodeAt(0)) | 0;
  return { uin, gTk: hash & 0x7fffffff };
}

async function profileRequest(identity, cookie, fetchImpl, signal) {
  const url = new URL(QQ_ENDPOINT);
  url.search = new URLSearchParams({
    g_tk: String(cookie ? identity.gTk : 5381), format: 'json', inCharset: 'utf-8', outCharset: 'utf-8', notice: '0',
    cid: '205360838', needNewCode: '0', loginUin: identity.uin, hostUin: '0', userid: identity.uin, reqfrom: '1',
  });
  try {
    const response = await fetchImpl(url.href, {
      method: 'GET', redirect: 'manual', signal,
      headers: { Referer: 'https://y.qq.com/', Accept: 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    });
    if (response.status >= 300 && response.status < 400 || response.redirected) { void response.body?.cancel().catch(() => {}); return { code: null, error: 'QQ_CHECK_REDIRECT' }; }
    if (!response.ok) { void response.body?.cancel().catch(() => {}); return { code: null, error: 'QQ_CHECK_HTTP_STATUS' }; }
    const length = response.headers.get('content-length');
    if (length && /^\d+$/.test(length) && Number(length) > RESPONSE_LIMIT) { void response.body?.cancel().catch(() => {}); return { code: null, error: 'QQ_CHECK_BODY_TOO_LARGE' }; }
    const reader = response.body?.getReader();
    if (!reader) return { code: null, error: 'QQ_CHECK_INVALID_JSON' };
    const chunks = []; let size = 0;
    try {
      for (;;) {
        if (signal.aborted) return { code: null, error: 'QQ_CHECK_TIMEOUT' };
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > RESPONSE_LIMIT) { void reader.cancel().catch(() => {}); return { code: null, error: 'QQ_CHECK_BODY_TOO_LARGE' }; }
        chunks.push(value);
      }
      let data;
      try { data = JSON.parse(Buffer.concat(chunks, size).toString('utf8')); }
      catch { return { code: null, error: 'QQ_CHECK_INVALID_JSON' }; }
      if (!data || typeof data !== 'object' || !own(data, 'code') || !Number.isSafeInteger(data.code)) return { code: null, error: 'QQ_CHECK_MISSING_CODE' };
      // Unknown upstream integers are not echoed or interpreted as auth proof.
      return [0, 1000].includes(data.code) ? { code: data.code, error: null } : { code: null, error: 'QQ_CHECK_UNRECOGNIZED_CODE' };
    } finally { reader.releaseLock(); }
  } catch { return { code: null, error: signal.aborted ? 'QQ_CHECK_TIMEOUT' : 'QQ_CHECK_NETWORK' }; }
}

async function checkQQ(entries, fetchImpl, now, timeoutMs) {
  const candidates = entries.filter(entry => entry.platform === 'qq' && entry.expiresAt > now);
  if (!candidates.length) return { state: 'no_candidate', code: 'QQ_NO_UNEXPIRED_GRANT', requestCount: 0 };
  if (candidates.length !== 1) return { state: 'ambiguous', code: 'QQ_MULTIPLE_GRANTS', requestCount: 0 };
  const candidate = candidates[0], identity = qqIdentity(candidate.cookie);
  if (!identity) return { state: 'invalid_cookie', code: 'QQ_COOKIE_INVALID', requestCount: 0 };
  const controller = new AbortController(); let timer;
  const deadline = new Promise(resolveDeadline => {
    timer = setTimeout(() => { controller.abort(); resolveDeadline(null); }, timeoutMs);
  });
  try {
    const result = await Promise.race([
      Promise.all([
        profileRequest(identity, candidate.cookie, fetchImpl, controller.signal),
        profileRequest(identity, null, fetchImpl, controller.signal),
      ]), deadline,
    ]);
    if (!result) return { state: 'unknown', code: 'QQ_CHECK_TIMEOUT', requestCount: 2 };
    const [authenticated, anonymous] = result;
    const observation = { authenticatedCode: authenticated.code, anonymousCode: anonymous.code };
    if (authenticated.error || anonymous.error) return { state: 'unknown', code: authenticated.error || anonymous.error, requestCount: 2, observation };
    if (authenticated.code === 0 && anonymous.code === 1000) return { state: 'authenticated', code: 'QQ_AUTHENTICATED_WITH_CONTROL', requestCount: 2, observation };
    if (authenticated.code === 1000) return { state: 'not_authenticated', code: 'QQ_AUTHENTICATION_REJECTED', requestCount: 2, observation };
    return { state: 'unknown', code: authenticated.code === 0 && anonymous.code === 0 ? 'QQ_PUBLIC_PROFILE_NOT_AUTH_PROOF' : 'QQ_AUTHENTICATION_NOT_PROVEN', requestCount: 2, observation };
  } finally { clearTimeout(timer); controller.abort(); }
}

/** Every returned field is sanitized; private entries never leave this function. */
export async function auditMusicGrant({
  directory = join(WEB_ROOT, '.local', 'music-accounts'), dbPath = join(WEB_ROOT, '.local', 'tongpin.sqlite'),
  checkQQ: requested = false, fetchImpl = fetch, now = Date.now(), timeoutMs = 10_000,
} = {}) {
  const result = {
    version: 1, mode: requested ? 'inventory-and-qq-check' : 'inventory', webAccessRestored: false,
    vault: { state: 'error', code: 'AUDIT_FAILED' }, roomDatabase: { state: 'unknown', code: 'DB_NOT_CHECKED' },
    counts: { total: 0, unexpired: 0, qqUnexpired: 0, neteaseUnexpired: 0, ownerPresent: 0, ownerMissing: 0, ownerUnknown: 0 },
    entries: [], qqCheck: { state: 'not_requested', code: 'QQ_CHECK_NOT_REQUESTED', requestCount: 0 },
  };
  let entries = [];
  try {
    if (typeof directory !== 'string' || typeof dbPath !== 'string' || !Number.isFinite(now)) throw safeError('INVALID_ARGUMENTS');
    const vault = readVault(resolve(directory)); entries = vault.entries;
    result.vault = { state: vault.state, code: vault.code };
    const database = readOwners(resolve(dbPath), entries, now);
    result.roomDatabase = { state: database.state, code: database.code };
    for (const entry of entries) {
      const owner = database.owners.get(entry.sidHash) || { state: 'unknown', sessionUnexpired: null };
      const storedLifetimeValid = entry.expiresAt > now;
      result.entries.push({ platform: entry.platform, storedLifetimeValid, roomOwner: owner.state, roomOwnerSessionUnexpired: owner.sessionUnexpired });
      result.counts.total++;
      if (storedLifetimeValid) { result.counts.unexpired++; result.counts[entry.platform === 'qq' ? 'qqUnexpired' : 'neteaseUnexpired']++; }
      result.counts[owner.state === 'present' ? 'ownerPresent' : owner.state === 'missing' ? 'ownerMissing' : 'ownerUnknown']++;
    }
    if (requested) result.qqCheck = await checkQQ(entries, fetchImpl, now, Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.min(10_000, timeoutMs) : 10_000);
    return result;
  } catch (error) {
    result.vault = { state: 'error', code: fixedCode(error) };
    if (requested) result.qqCheck = { state: 'unknown', code: 'QQ_CHECK_NOT_RUN', requestCount: 0 };
    return result;
  } finally { for (const entry of entries) entry.cookie = undefined; }
}

export async function runAuditCLI(args = process.argv.slice(2), { write = value => process.stdout.write(value), fetchImpl = fetch } = {}) {
  const options = { fetchImpl };
  try {
    const seen = new Set();
    for (let i = 0; i < args.length; i++) {
      const flag = args[i];
      if (seen.has(flag)) throw safeError('INVALID_ARGUMENTS');
      seen.add(flag);
      if (flag === '--help') {
        write('Usage: node scripts/audit-music-grant.mjs [--directory <private-vault-directory>] [--db-path <room.sqlite>] [--check-qq]\nDefault: local .local paths; inventory only. --check-qq sends at most two official read-only requests, never restores room access. ownerPresent means a database row exists, not whitelist eligibility or authenticated web access.\n');
        return 0;
      }
      if (flag === '--check-qq') options.checkQQ = true;
      else if (['--directory', '--db-path'].includes(flag) && typeof args[i + 1] === 'string' && !args[i + 1].startsWith('--')) options[flag === '--directory' ? 'directory' : 'dbPath'] = args[++i];
      else throw safeError('INVALID_ARGUMENTS');
    }
    const result = await auditMusicGrant(options);
    write(JSON.stringify(result) + '\n');
    return result.vault.state === 'error' ? 1 : 0;
  } catch {
    write(JSON.stringify({ error: { code: 'INVALID_ARGUMENTS' } }) + '\n');
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await runAuditCLI();
}
