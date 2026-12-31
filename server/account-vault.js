import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdirSync, chmodSync, readFileSync, writeFileSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

const PLATFORM = new Set(['netease', 'qq', 'bilibili', 'qq-daily', 'kugou']);
const AAD = Buffer.from('tongpin-music-accounts:v1');
const SESSION_AGE = 30 * 24 * 60 * 60 * 1000;
const validOwner = owner => /^[a-f0-9]{64}$/.test(owner?.sidHash || '');
const copy = value => value ? JSON.parse(JSON.stringify(value)) : null;
function accountProfile(platform, profile) {
  const nickname = typeof profile.nickname === 'string' ? profile.nickname.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80) : '';
  if (platform !== 'kugou') return { nickname };
  return { nickname, ...(profile.lite === true && { lite: true }), ...(typeof profile.avatar === 'string' && profile.avatar.length <= 512 ? { avatar: profile.avatar } : {}),
    ...(typeof profile.member === 'boolean' ? { member: profile.member } : {}) };
}

/** Encrypted on disk and bound to an opaque room session, never to a username. */
export class AccountVault {
  constructor({ directory, now = () => Date.now() }) {
    this.now = now;
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    chmodSync(directory, 0o700);
    this.path = join(directory, 'accounts.enc');
    const keyPath = join(directory, 'accounts.key');
    try { writeFileSync(keyPath, randomBytes(32), { flag: 'wx', mode: 0o600 }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    for (const path of [keyPath, this.path]) {
      try {
        if (process.platform !== 'win32' && (statSync(path).mode & 0o077)) throw Object.assign(new Error(), { code: 'ACCOUNT_VAULT_PERMISSIONS' });
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    this.key = readFileSync(keyPath);
    if (this.key.length !== 32) throw Object.assign(new Error(), { code: 'ACCOUNT_VAULT_KEY_INVALID' });
    this.entries = {};
    try {
      if (statSync(this.path).size > 4 * 1024 * 1024) throw new Error();
      const encrypted = JSON.parse(readFileSync(this.path, 'utf8'));
      if (encrypted.version !== 1) throw new Error();
      const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(encrypted.iv, 'base64'));
      decipher.setAAD(AAD);
      decipher.setAuthTag(Buffer.from(encrypted.tag, 'base64'));
      const plaintext = Buffer.concat([decipher.update(Buffer.from(encrypted.data, 'base64')), decipher.final()]);
      this.entries = JSON.parse(plaintext.toString('utf8'));
      if (!this.entries || typeof this.entries !== 'object' || Array.isArray(this.entries)) throw new Error();
    } catch (error) {
      if (error.code !== 'ENOENT') throw Object.assign(new Error(), { code: 'ACCOUNT_VAULT_UNREADABLE' });
    }
    this.prune();
  }

  _write(next) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(AAD);
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(next), 'utf8'), cipher.final()]);
    const output = JSON.stringify({ version: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: encrypted.toString('base64') });
    if (Buffer.byteLength(output) > 4 * 1024 * 1024) throw Object.assign(new Error(), { code: 'ACCOUNT_VAULT_FULL' });
    const temporary = `${this.path}.${randomBytes(8).toString('hex')}.tmp`;
    try {
      writeFileSync(temporary, output, { flag: 'wx', mode: 0o600 });
      renameSync(temporary, this.path);
      this.entries = next;
    } finally {
      try { unlinkSync(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }

  _id(owner, platform) {
    if (!validOwner(owner) || !PLATFORM.has(platform)) throw new Error('Invalid account owner');
    return `${owner.sidHash}:${platform}`;
  }

  get(owner, platform) {
    const entry = this.entries[this._id(owner, platform)];
    return entry && entry.expiresAt > this.now() ? copy(entry) : null;
  }

  set(owner, platform, cookie, profile = {}) {
    const id = this._id(owner, platform);
    if (typeof cookie !== 'string' || !cookie || cookie.length > 16384 || /[\r\n\0]/.test(cookie)) throw new Error('Invalid platform session');
    const expiresAt = Math.min(Number(owner.expiresAt) || this.now() + SESSION_AGE, this.now() + SESSION_AGE);
    if (expiresAt <= this.now()) throw new Error('Expired account owner');
    this._write({ ...this.entries, [id]: { cookie, ...accountProfile(platform, profile), connectedAt: this.now(), expiresAt } });
  }

  updateKugouProfile(owner, cookie, profile) {
    const id = this._id(owner, 'kugou');
    const entry = this.get(owner, 'kugou');
    if (!entry || entry.cookie !== cookie) return;
    const next = accountProfile('kugou', { ...profile, lite: entry.lite });
    if (['nickname', 'avatar', 'member'].every(field => entry[field] === next[field])) return;
    // A profile check never renews the platform authorization or room session.
    this._write({ ...this.entries, [id]: { cookie, ...next, connectedAt: entry.connectedAt, expiresAt: entry.expiresAt,
      ...(entry.dfid && { dfid: entry.dfid }) } });
  }

  setKugouDevice(owner, cookie, dfid) {
    const id = this._id(owner, 'kugou');
    const entry = this.get(owner, 'kugou');
    if (!entry || entry.cookie !== cookie || typeof dfid !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(dfid)) return false;
    this._write({ ...this.entries, [id]: { ...entry, dfid } });
    return true;
  }

  remove(owner, ...platforms) {
    const next = { ...this.entries };
    let changed = false;
    for (const platform of platforms) {
      const id = this._id(owner, platform);
      if (Object.hasOwn(next, id)) {
        delete next[id];
        changed = true;
      }
    }
    if (changed) this._write(next);
  }

  clearSession(owner) {
    if (!validOwner(owner)) return;
    const next = Object.fromEntries(Object.entries(this.entries).filter(([id]) => !id.startsWith(`${owner.sidHash}:`)));
    if (Object.keys(next).length !== Object.keys(this.entries).length) this._write(next);
  }

  prune() {
    const next = Object.fromEntries(Object.entries(this.entries).filter(([id, value]) => /^[a-f0-9]{64}:(netease|qq|bilibili|qq-daily|kugou)$/.test(id) && value && value.expiresAt > this.now()));
    if (Object.keys(next).length !== Object.keys(this.entries).length) this._write(next);
  }
}
