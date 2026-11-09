export const SERVICE_ORIGIN = 'https://otisuki.xyz';
export const SERVICE_PATH = '/music/';
export const MUSIC_URL = 'https://music.163.com/';
export const OPTIONAL_ACCESS = Object.freeze({ permissions: ['cookies'], origins: ['https://music.163.com/*'] });
const MESSAGE_TYPE = 'TONGPIN_NETEASE_CONNECT';
const FIELDS = new Set(['type', 'version', 'flowId', 'nonce', 'expiresAt', 'keyId']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const EXTENSION_ID = /^[a-p]{32}$/;
const KEY_ID = /^[0-9a-f]{16}$/;
const TTL = 120_000;
const MAX_PENDING = 4;
const ERROR_MESSAGES = Object.freeze({
  INVALID_REQUEST: '连接请求无效，请回同频网页重新发起。',
  EXPIRED: '本次连接已过期，请回同频网页重新发起。',
  UNTRUSTED_SENDER: '只接受当前同频网页的顶层连接请求。',
  CONFIGURATION_ERROR: '连接器尚未正确配置，未读取任何凭据。',
  BUSY: '待确认连接过多，请先完成或取消已有连接。',
  CANCELLED: '本次连接已取消。',
  SOURCE_CLOSED: '发起连接的网页已关闭或重新加载。',
  PERMISSION_DENIED: '未获得读取网易云登录状态的权限。',
  PERMISSION_CLEANUP_FAILED: '临时权限未能确认撤销，请在扩展设置中移除该权限。',
  COOKIE_MISSING: '当前浏览器没有可用的网易云网页登录状态，请先在官网正常登录。',
  COOKIE_INVALID: '当前网易云登录凭据格式无效，未交给网页。',
  UNAVAILABLE: '连接器暂时不可用，请重新发起。',
});
const error = code => ({ error: { code, message: ERROR_MESSAGES[code] || ERROR_MESSAGES.UNAVAILABLE } });
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

function bytesToBase64(bytes) {
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
}

function base64ToBytes(value) {
  if (typeof value !== 'string' || !value || value.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw new Error('INVALID');
  const result = Uint8Array.from(atob(value), character => character.charCodeAt(0));
  if (bytesToBase64(result) !== value) throw new Error('INVALID');
  return result;
}

function validNonce(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value)) return false;
  try { return base64ToBytes(value.replace(/-/g, '+').replace(/_/g, '/') + '=').length === 32; } catch { return false; }
}

export function validConfiguration(config, runtimeId) {
  return Boolean(config && KEY_ID.test(config.KEY_ID || '') && EXTENSION_ID.test(config.EXTENSION_ID || '')
    && config.EXTENSION_ID === runtimeId && typeof config.SERVER_PUBLIC_KEY_SPKI === 'string'
    && config.SERVER_PUBLIC_KEY_SPKI.length >= 128 && config.SERVER_PUBLIC_KEY_SPKI.length <= 4096);
}

export function trustedWebsite(sender) {
  if (!sender || sender.id || sender.frameId !== 0 || !Number.isInteger(sender.tab?.id) || sender.tab.id < 0) return false;
  try {
    const url = new URL(sender.url);
    return url.origin === SERVICE_ORIGIN && !url.username && !url.password && url.pathname.startsWith(SERVICE_PATH)
      && (!sender.origin || sender.origin === SERVICE_ORIGIN)
      && (!sender.documentLifecycle || sender.documentLifecycle === 'active');
  } catch { return false; }
}

export function validConnectMessage(message, config, now) {
  if (!message || typeof message !== 'object' || Array.isArray(message) || Object.keys(message).length !== FIELDS.size
    || Object.keys(message).some(key => !FIELDS.has(key)) || [...FIELDS].some(key => !own(message, key))) return false;
  return message.type === MESSAGE_TYPE && message.version === 1 && UUID.test(message.flowId || '')
    && validNonce(message.nonce) && message.keyId === config.KEY_ID && Number.isSafeInteger(message.expiresAt)
    && message.expiresAt > now && message.expiresAt - now <= TTL;
}

async function importServerKey(config, crypto) {
  const key = await crypto.subtle.importKey('spki', base64ToBytes(config.SERVER_PUBLIC_KEY_SPKI), { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['wrapKey']);
  if (key.algorithm.modulusLength < 2048 || key.algorithm.hash?.name !== 'SHA-256') throw new Error('INVALID');
  return key;
}

/** Caller supplies only a flow and a cookie; the production key is build-time configuration. */
export async function sealGrant(flow, cookieValue, config, crypto = globalThis.crypto, importedKey) {
  if (!UUID.test(flow?.flowId || '') || !validNonce(flow?.nonce) || typeof cookieValue !== 'string'
    || !/^[\x21-\x3A\x3C-\x7E]{1,4096}$/.test(cookieValue)) throw new Error('COOKIE_INVALID');
  const plaintext = new TextEncoder().encode(JSON.stringify({ flowId: flow.flowId, nonce: flow.nonce, cookieValue }));
  if (plaintext.byteLength > 8192) { plaintext.fill(0); throw new Error('COOKIE_INVALID'); }
  const aad = new TextEncoder().encode(JSON.stringify({ version: 1, origin: SERVICE_ORIGIN, path: SERVICE_PATH, platform: 'netease', flowId: flow.flowId }));
  try {
    const publicKey = importedKey || await importServerKey(config, crypto);
    const aesKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const [wrappedKey, ciphertext] = await Promise.all([
      crypto.subtle.wrapKey('raw', aesKey, publicKey, { name: 'RSA-OAEP' }),
      crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 }, aesKey, plaintext),
    ]);
    return { version: 1, keyId: config.KEY_ID, wrappedKey: bytesToBase64(new Uint8Array(wrappedKey)), iv: bytesToBase64(iv), ciphertext: bytesToBase64(new Uint8Array(ciphertext)) };
  } finally { plaintext.fill(0); }
}

/** All credentials and pairing nonces stay in worker memory, never in the confirmation page. */
export function createBridgeController({ chrome, crypto = globalThis.crypto, config, now = () => Date.now(), setTimer = setTimeout, clearTimer = clearTimeout }) {
  const fixed = Object.freeze({ ...config });
  const configured = validConfiguration(fixed, chrome.runtime.id);
  const pending = new Map();
  const flows = new Set();
  let activeId = null;
  let transitioning = false;
  let disposed = false;
  const keyReady = configured ? importServerKey(fixed, crypto).catch(() => null) : Promise.resolve(null);

  async function releasePermissions() {
    try {
      await chrome.permissions.remove(OPTIONAL_ACCESS);
      const [cookieAccess, hostAccess] = await Promise.all([
        chrome.permissions.contains({ permissions: ['cookies'] }),
        chrome.permissions.contains({ origins: OPTIONAL_ACCESS.origins }),
      ]);
      return !cookieAccess && !hostAccess;
    } catch { return false; }
  }
  // A worker restart loses pending consent. Revoke any leftover optional grant.
  const startupReady = releasePermissions();
  const active = item => !disposed && pending.get(item.id) === item && activeId === item.id && !item.finishing;
  const closeWindow = async id => { if (Number.isInteger(id)) { try { await chrome.windows.remove(id); } catch {} } };

  async function finish(item, payload) {
    if (pending.get(item.id) !== item || item.finishing) return;
    item.finishing = true;
    clearTimer(item.timer);
    const wasActive = activeId === item.id;
    if (wasActive) { transitioning = true; activeId = null; }
    if (wasActive && !await releasePermissions()) payload = error('PERMISSION_CLEANUP_FAILED');
    // Permission removal is asynchronous. A completed encryption does not
    // extend the ticket, and disposal must never deliver a late envelope.
    if (payload?.envelope && (item.cancelCode || disposed || item.flow.expiresAt <= now())) {
      payload = error(item.cancelCode || (disposed ? 'CANCELLED' : 'EXPIRED'));
    }
    pending.delete(item.id); flows.delete(item.flow.flowId);
    item.flow.nonce = '';
    try { item.respond(payload); } catch { /* The original page may already be gone. */ }
    await closeWindow(item.windowId);
    if (wasActive) { transitioning = false; void pump(); }
    return payload;
  }

  function interrupt(item, code) {
    if (pending.get(item.id) !== item) return;
    if (item.finishing) { item.cancelCode ||= code; return; }
    void finish(item, error(code));
  }

  async function pump() {
    if (disposed || activeId || transitioning) return;
    const item = pending.values().next().value;
    if (!item) return;
    activeId = item.id;
    const [key, startupClean] = await Promise.all([keyReady, startupReady]);
    if (!active(item)) return;
    if (!key || !startupClean) { await finish(item, error('CONFIGURATION_ERROR')); return; }
    if (item.flow.expiresAt <= now()) { await finish(item, error('EXPIRED')); return; }
    try {
      const url = chrome.runtime.getURL('confirm.html') + '?requestId=' + item.id;
      const window = await chrome.windows.create({ url, type: 'popup', width: 440, height: 640, focused: true });
      if (!active(item)) { await closeWindow(window?.id); return; }
      if (!Number.isInteger(window?.id)) { await finish(item, error('UNAVAILABLE')); return; }
      item.windowId = window.id;
    } catch { await finish(item, error('UNAVAILABLE')); }
  }

  function onExternal(message, sender, respond) {
    if (!trustedWebsite(sender)) { respond(error('UNTRUSTED_SENDER')); return false; }
    if (!configured || disposed) { respond(error('CONFIGURATION_ERROR')); return false; }
    if (!validConnectMessage(message, fixed, now())) { respond(error('INVALID_REQUEST')); return false; }
    if (pending.size >= MAX_PENDING || flows.has(message.flowId)) { respond(error('BUSY')); return false; }
    const id = [...crypto.getRandomValues(new Uint8Array(16))].map(value => value.toString(16).padStart(2, '0')).join('');
    const item = { id, flow: { flowId: message.flowId, nonce: message.nonce, expiresAt: message.expiresAt }, sourceTabId: sender.tab.id, respond, windowId: null, confirmationReady: false, permissionPending: false, processing: false, finishing: false };
    item.timer = setTimer(() => interrupt(item, 'EXPIRED'), message.expiresAt - now());
    item.timer?.unref?.();
    pending.set(id, item); flows.add(message.flowId); void pump();
    return true;
  }

  function ownConfirmation(sender, requestId) {
    if (sender?.id !== chrome.runtime.id || typeof requestId !== 'string' || !/^[a-f0-9]{32}$/.test(requestId)) return false;
    try {
      const url = new URL(sender.url);
      return url.protocol === 'chrome-extension:' && url.hostname === fixed.EXTENSION_ID && url.pathname === '/confirm.html'
        && url.searchParams.get('requestId') === requestId && [...url.searchParams.keys()].length === 1;
    } catch { return false; }
  }

  async function confirm(item, permissionGranted) {
    if (!active(item) || item.flow.expiresAt <= now()) { if (pending.has(item.id)) await finish(item, error('EXPIRED')); return error('EXPIRED'); }
    if (item.processing || !item.permissionPending) return error('INVALID_REQUEST');
    item.permissionPending = false; item.processing = true;
    if (permissionGranted !== true) { await finish(item, error('PERMISSION_DENIED')); return error('PERMISSION_DENIED'); }
    let cookieValue = '';
    let cookie;
    try {
      if (!await chrome.permissions.contains(OPTIONAL_ACCESS)) { await finish(item, error('PERMISSION_DENIED')); return error('PERMISSION_DENIED'); }
      if (!active(item) || item.flow.expiresAt <= now()) { if (pending.has(item.id)) await finish(item, error('EXPIRED')); return error('EXPIRED'); }
      cookie = await chrome.cookies.get({ url: MUSIC_URL, name: 'MUSIC_U' });
      if (!active(item) || item.flow.expiresAt <= now()) { if (pending.has(item.id)) await finish(item, error('EXPIRED')); return error('EXPIRED'); }
      if (!cookie || cookie.name !== 'MUSIC_U' || !cookie.value || (cookie.expirationDate !== undefined && cookie.expirationDate * 1000 <= now())) {
        await finish(item, error('COOKIE_MISSING')); return error('COOKIE_MISSING');
      }
      cookieValue = cookie.value;
      const key = await keyReady;
      const envelope = await sealGrant(item.flow, cookieValue, fixed, crypto, key);
      if (!active(item) || item.flow.expiresAt <= now()) { if (pending.has(item.id)) await finish(item, error('EXPIRED')); return error('EXPIRED'); }
      const delivered = await finish(item, { envelope });
      return delivered?.envelope ? { ok: true } : delivered || error('EXPIRED');
    } catch (caught) {
      const code = caught?.message === 'COOKIE_INVALID' ? 'COOKIE_INVALID' : 'UNAVAILABLE';
      await finish(item, error(code)); return error(code);
    } finally { cookieValue = ''; cookie = null; }
  }

  function onInternal(message, sender, respond) {
    if (!ownConfirmation(sender, message?.requestId)) return false;
    const item = pending.get(message.requestId);
    if (item?.finishing && message.type === 'TONGPIN_BRIDGE_CANCEL') {
      interrupt(item, 'CANCELLED'); respond({ ok: true }); return false;
    }
    if (!item || !active(item)) { respond(error('EXPIRED')); return false; }
    if (item.flow.expiresAt <= now()) { void finish(item, error('EXPIRED')); respond(error('EXPIRED')); return false; }
    if (message.type === 'TONGPIN_BRIDGE_GET_REQUEST') {
      // The own confirmation page is now ready. Its bounded lifetime retains a
      // grant even if onAdded arrives before the button's START message; only
      // START + CONFIRM can read a cookie, and close/expiry still revoke it.
      item.confirmationReady = true;
      respond({ ok: true, origin: SERVICE_ORIGIN, path: SERVICE_PATH, platform: 'netease', expiresAt: item.flow.expiresAt }); return false;
    }
    if (message.type === 'TONGPIN_BRIDGE_PERMISSION_START') {
      if (item.processing || item.permissionPending) { respond(error('INVALID_REQUEST')); return false; }
      item.permissionPending = true; respond({ ok: true }); return false;
    }
    if (message.type === 'TONGPIN_BRIDGE_CANCEL') { interrupt(item, 'CANCELLED'); respond({ ok: true }); return false; }
    if (message.type === 'TONGPIN_BRIDGE_CONFIRM') { void confirm(item, message.permissionGranted).then(respond, () => respond(error('UNAVAILABLE'))); return true; }
    respond(error('INVALID_REQUEST')); return false;
  }

  function onWindowRemoved(windowId) {
    for (const item of pending.values()) if (item.windowId === windowId) interrupt(item, 'CANCELLED');
  }
  function onTabRemoved(tabId) {
    for (const item of pending.values()) if (item.sourceTabId === tabId) interrupt(item, 'SOURCE_CLOSED');
  }
  function onTabUpdated(tabId, change) { if (change?.status === 'loading') onTabRemoved(tabId); }
  function onPermissionsAdded() {
    const item = pending.get(activeId);
    if (!item || !active(item) || item.flow.expiresAt <= now()
      || (!item.confirmationReady && !item.permissionPending && !item.processing)) void releasePermissions();
  }
  async function close() {
    disposed = true;
    await Promise.all([...pending.values()].map(item => finish(item, error('CANCELLED'))));
    await releasePermissions();
  }
  return { onExternal, onInternal, onWindowRemoved, onTabRemoved, onTabUpdated, onPermissionsAdded, close };
}
