import {
  constants, createDecipheriv, createHash, createPrivateKey, createPublicKey,
  privateDecrypt, randomBytes, randomUUID, timingSafeEqual,
} from 'node:crypto';

const MAX_TTL = 120_000;
const MAX_FLOWS = 100;
export const NETEASE_BRIDGE_ORIGIN = 'https://otisuki.xyz';
const PATH = '/music/';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const NONCE = /^[A-Za-z0-9_-]{43}$/;
const MESSAGES = {
  NETEASE_BRIDGE_INVALID: ['连接请求无效，请重新发起。', 400],
  NETEASE_BRIDGE_OWNER_INVALID: ['同频登录状态已更新，请重新连接。', 401],
  NETEASE_BRIDGE_EXPIRED: ['本次连接已过期，请重新发起。', 410],
  NETEASE_BRIDGE_USED: ['本次连接已使用，请重新发起。', 409],
  NETEASE_BRIDGE_CANCELLED: ['本次连接已取消，请重新发起。', 409],
  NETEASE_BRIDGE_BUSY: ['连接请求较多，请稍后重试。', 429],
  NETEASE_BRIDGE_VERIFY_FAILED: ['网易云未确认可用的登录状态，请在官方页面检查登录。', 422],
  NETEASE_BRIDGE_UNAVAILABLE: ['登录连接服务暂不可用。', 503],
};

class BridgeError extends Error {
  constructor(code) {
    const [message, status] = MESSAGES[code];
    super(message);
    this.name = 'NetEaseBrowserBridgeError';
    this.code = code;
    this.status = status;
    this.publicMessage = message;
  }
}

const fail = code => new BridgeError(code);
const hash = value => createHash('sha256').update(value).digest();
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const exactKeys = (value, keys) => record(value) && Object.keys(value).length === keys.length
  && keys.every(key => Object.hasOwn(value, key));
const sid = owner => typeof owner?.sidHash === 'string' && /^[a-f0-9]{64}$/.test(owner.sidHash) ? owner.sidHash : null;

function decode(value, maxBytes) {
  if (typeof value !== 'string' || !value || value.length > Math.ceil(maxBytes / 3) * 4
    || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) throw fail('NETEASE_BRIDGE_INVALID');
  const bytes = Buffer.from(value, 'base64');
  if (!bytes.length || bytes.length > maxBytes || bytes.toString('base64') !== value) throw fail('NETEASE_BRIDGE_INVALID');
  return bytes;
}

/** A one-use, room-session-bound import of a user's own official MUSIC_U. */
export class NetEaseBrowserBridge {
  #privateKey;
  #verifyCookie;
  #now;
  #ttl;
  #keyBytes;
  #directOrigin;
  #entries = new Map();
  #latest = new Map();
  #issued = [];
  #closed = false;

  constructor({ privateKey, verifyCookie, now = Date.now, ttl = MAX_TTL, directOrigin } = {}) {
    try {
      this.#privateKey = privateKey?.type === 'private' ? privateKey : createPrivateKey(privateKey);
      const bits = this.#privateKey.asymmetricKeyDetails?.modulusLength;
      if (this.#privateKey.asymmetricKeyType !== 'rsa' || ![2048, 3072, 4096].includes(bits)
        || typeof verifyCookie !== 'function' || typeof now !== 'function'
        || typeof ttl !== 'number' || !Number.isFinite(ttl) || ttl <= 0) throw new Error();
      if (directOrigin !== undefined) {
        const url = new URL(directOrigin);
        if (url.protocol !== 'https:' || url.origin !== directOrigin) throw new Error();
      }
      this.#directOrigin = directOrigin;
      this.#keyBytes = bits / 8;
      const spki = createPublicKey(this.#privateKey).export({ type: 'spki', format: 'der' });
      const fingerprint = hash(spki).toString('hex');
      this.keyId = fingerprint.slice(0, 16);
      this.extensionId = fingerprint.slice(0, 32).replace(/[0-9a-f]/g, digit => String.fromCharCode(97 + Number.parseInt(digit, 16)));
      this.#verifyCookie = verifyCookie;
      this.#now = now;
      this.#ttl = Math.min(ttl, MAX_TTL);
    } catch {
      throw fail('NETEASE_BRIDGE_UNAVAILABLE');
    }
  }

  #owner(owner) {
    if (!sid(owner) || typeof owner.expiresAt !== 'number' || !Number.isFinite(owner.expiresAt)
      || owner.expiresAt <= this.#now()) throw fail('NETEASE_BRIDGE_OWNER_INVALID');
    return { sidHash: owner.sidHash, expiresAt: owner.expiresAt };
  }

  #drop(entry, code = 'NETEASE_BRIDGE_CANCELLED') {
    if (this.#entries.get(entry.flowId) === entry) this.#entries.delete(entry.flowId);
    if (this.#latest.get(entry.sidHash) === entry.flowId) this.#latest.delete(entry.sidHash);
    clearTimeout(entry.timer);
    entry.controller?.abort(fail(code));
  }

  #cleanup() {
    const time = this.#now();
    for (const entry of this.#entries.values()) if (entry.expiresAt <= time) this.#drop(entry, 'NETEASE_BRIDGE_EXPIRED');
    this.#issued = this.#issued.filter(at => at + MAX_TTL > time);
  }

  supportsOrigin(origin = NETEASE_BRIDGE_ORIGIN) {
    return origin === NETEASE_BRIDGE_ORIGIN || origin === this.#directOrigin;
  }

  issue(owner, { origin = NETEASE_BRIDGE_ORIGIN } = {}) {
    if (this.#closed) throw fail('NETEASE_BRIDGE_UNAVAILABLE');
    if (!this.supportsOrigin(origin)) throw fail('NETEASE_BRIDGE_INVALID');
    const identity = this.#owner(owner);
    this.#cleanup();
    if (this.#issued.length >= MAX_FLOWS) throw fail('NETEASE_BRIDGE_BUSY');
    const previous = this.#entries.get(this.#latest.get(identity.sidHash));
    if (previous) this.#drop(previous);
    if (this.#entries.size >= MAX_FLOWS) throw fail('NETEASE_BRIDGE_BUSY');
    const flowId = randomUUID();
    const nonce = randomBytes(32).toString('base64url');
    const expiresAt = Math.min(identity.expiresAt, this.#now() + this.#ttl);
    this.#entries.set(flowId, { flowId, origin, sidHash: identity.sidHash, nonceHash: hash(nonce), expiresAt, consumed: false, controller: null, timer: null });
    this.#latest.set(identity.sidHash, flowId);
    this.#issued.push(this.#now());
    return { flowId, nonce, expiresAt, keyId: this.keyId, extensionId: this.extensionId };
  }

  #decrypt(entry, envelope) {
    let key;
    let plaintext;
    try {
      if (!exactKeys(envelope, ['version', 'keyId', 'wrappedKey', 'iv', 'ciphertext'])
        || envelope.version !== 1 || envelope.keyId !== this.keyId) throw fail('NETEASE_BRIDGE_INVALID');
      const wrappedKey = decode(envelope.wrappedKey, this.#keyBytes);
      const iv = decode(envelope.iv, 12);
      const ciphertext = decode(envelope.ciphertext, 8192 + 16);
      if (wrappedKey.length !== this.#keyBytes || iv.length !== 12 || ciphertext.length <= 16) throw fail('NETEASE_BRIDGE_INVALID');
      key = privateDecrypt({ key: this.#privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, wrappedKey);
      if (key.length !== 32) throw fail('NETEASE_BRIDGE_INVALID');
      const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
      decipher.setAAD(Buffer.from(JSON.stringify({ version: 1, origin: entry.origin, path: PATH, platform: 'netease', flowId: entry.flowId }), 'utf8'));
      decipher.setAuthTag(ciphertext.subarray(-16));
      plaintext = Buffer.concat([decipher.update(ciphertext.subarray(0, -16)), decipher.final()]);
      const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plaintext));
      if (!exactKeys(data, ['flowId', 'nonce', 'cookieValue']) || data.flowId !== entry.flowId
        || typeof data.nonce !== 'string' || !NONCE.test(data.nonce) || !timingSafeEqual(hash(data.nonce), entry.nonceHash)
        || typeof data.cookieValue !== 'string' || !/^[\x21-\x7e]{1,4096}$/.test(data.cookieValue) || data.cookieValue.includes(';')) throw fail('NETEASE_BRIDGE_INVALID');
      return `MUSIC_U=${data.cookieValue}`;
    } catch {
      throw fail('NETEASE_BRIDGE_INVALID');
    } finally {
      key?.fill(0);
      plaintext?.fill(0);
    }
  }

  #current(entry, owner, signal) {
    if (this.#now() >= entry.expiresAt || this.#now() >= owner.expiresAt) {
      this.#drop(entry, 'NETEASE_BRIDGE_EXPIRED');
      throw fail('NETEASE_BRIDGE_EXPIRED');
    }
    if (this.#closed || signal?.aborted || entry.controller.signal.aborted
      || this.#entries.get(entry.flowId) !== entry || this.#latest.get(owner.sidHash) !== entry.flowId) throw fail('NETEASE_BRIDGE_CANCELLED');
  }

  #bounded(operation, entry) {
    const signal = entry.controller.signal;
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (value, error) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', abort);
        if (error) reject(error); else resolve(value);
      };
      const abort = () => finish(null, signal.reason instanceof BridgeError ? signal.reason : fail('NETEASE_BRIDGE_CANCELLED'));
      signal.addEventListener('abort', abort, { once: true });
      Promise.resolve(operation).then(value => finish(value), () => finish(null, fail('NETEASE_BRIDGE_VERIFY_FAILED')));
      if (signal.aborted) abort();
    });
  }

  async complete(owner, input = {}, options = {}) {
    if (this.#closed) throw fail('NETEASE_BRIDGE_UNAVAILABLE');
    const identity = this.#owner(owner);
    if (!exactKeys(input, ['flowId', 'envelope']) || !record(options)) throw fail('NETEASE_BRIDGE_INVALID');
    const { flowId, envelope } = input;
    const { origin = NETEASE_BRIDGE_ORIGIN, signal, validateOwner, commit } = options;
    if (typeof flowId !== 'string' || !UUID.test(flowId) || typeof validateOwner !== 'function' || typeof commit !== 'function') throw fail('NETEASE_BRIDGE_INVALID');
    const entry = this.#entries.get(flowId);
    // A different session or origin must not burn the legitimate owner's nonce.
    if (!entry || entry.sidHash !== identity.sidHash || entry.origin !== origin) throw fail('NETEASE_BRIDGE_INVALID');
    if (entry.expiresAt <= this.#now()) { this.#drop(entry, 'NETEASE_BRIDGE_EXPIRED'); throw fail('NETEASE_BRIDGE_EXPIRED'); }
    if (signal?.aborted) throw fail('NETEASE_BRIDGE_CANCELLED');
    if (entry.consumed) throw fail('NETEASE_BRIDGE_USED');
    entry.consumed = true;
    entry.controller = new AbortController();
    const abort = () => this.#drop(entry);
    signal?.addEventListener('abort', abort, { once: true });
    entry.timer = setTimeout(() => this.#drop(entry, 'NETEASE_BRIDGE_EXPIRED'), Math.max(0, Math.min(this.#ttl, entry.expiresAt - this.#now())));
    let cookie;
    try {
      this.#current(entry, identity, signal);
      cookie = this.#decrypt(entry, envelope);
      const verified = await this.#bounded(Promise.resolve().then(() => {
        this.#current(entry, identity, signal);
        return this.#verifyCookie(cookie, { signal: entry.controller.signal });
      }), entry);
      this.#current(entry, identity, signal);
      if (!record(verified)) throw fail('NETEASE_BRIDGE_VERIFY_FAILED');
      const nickname = typeof verified.nickname === 'string' ? verified.nickname.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80) : '';
      const profile = nickname ? { nickname } : {};
      const valid = await this.#bounded(Promise.resolve().then(validateOwner), entry);
      if (valid !== true) throw fail('NETEASE_BRIDGE_OWNER_INVALID');
      // The caller supplies the synchronous vault write. No await may separate
      // the final intent/session checks from this commit.
      this.#current(entry, identity, signal);
      commit(cookie, profile);
      return { state: 'authorized', ...(nickname ? { nickname } : {}) };
    } catch (error) {
      throw error instanceof BridgeError ? error : fail('NETEASE_BRIDGE_VERIFY_FAILED');
    } finally {
      cookie = undefined;
      signal?.removeEventListener('abort', abort);
      this.#drop(entry);
    }
  }

  cancel(owner, flowId, { origin = NETEASE_BRIDGE_ORIGIN } = {}) {
    const ownerId = sid(owner);
    if (!ownerId) throw fail('NETEASE_BRIDGE_OWNER_INVALID');
    const entry = this.#entries.get(flowId);
    if (entry?.sidHash === ownerId && entry.origin === origin) this.#drop(entry);
    return { ok: true };
  }

  revoke(owner) {
    const ownerId = sid(owner);
    if (!ownerId) throw fail('NETEASE_BRIDGE_OWNER_INVALID');
    for (const entry of this.#entries.values()) if (entry.sidHash === ownerId) this.#drop(entry);
    return { ok: true };
  }

  close() {
    this.#closed = true;
    for (const entry of this.#entries.values()) this.#drop(entry);
    this.#issued = [];
  }
}
