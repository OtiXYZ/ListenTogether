import { createCipheriv, createHash } from 'node:crypto';
import { loginQrKey, loginQrCheck, userAccount } from './netease-enhanced-protocol.js';
import { NetEaseLoginError } from './netease-login.js';

// EAPI transport constants follow the MIT-licensed api-enhanced commit
// 984cc021b8598cf94c22134f32a8426887fb2de7 (util/crypto.js, util/config.json).
// The library constructs the QR and account requests. This provider controls
// the transport and validates platform responses before granting access.
const ORIGIN = 'https://interfacepc.music.163.com';
const KEY_PATH = '/api/login/qrcode/unikey';
const CHECK_PATH = '/api/login/qrcode/client/login';
const ACCOUNT_PATH = '/api/nuser/account/get';
const PATHS = new Set([KEY_PATH, CHECK_PATH, ACCOUNT_PATH]);
const MODE = 'pc-eapi-v1';
const LIFETIME = 180_000;
const TIMEOUT = 14_000;
const BODY_LIMIT = 256 * 1024;
const EAPI_KEY = 'e82ckenh8dichen8';
const DELIMITER = '-36cd479b6b5-';
const KEY = /^[A-Za-z0-9_-]{16,128}$/;
const COOKIE_NAME = /^[!#$%&'*+.^_`|~A-Za-z0-9-]{1,100}$/;
const COOKIE_VALUE = /^[\x21-\x2B\x2D-\x3A\x3C-\x7E]{0,8192}$/;
const COOKIE_DOMAINS = new Set(['interfacepc.music.163.com', 'music.163.com', '163.com']);
const VERIFICATION_HOSTS = new Set(['music.163.com', 'st.music.163.com', 'c.dun.163.com', 'ac.dun.163.com']);
const clock = options => options.now ? options.now() : Date.now();
const fail = (code, message, status = 502) => new NetEaseLoginError(code, message, status);

function diagnostic(options, event, details = {}) {
  const record = { event, transport: 'pc-eapi', ...details };
  try {
    if (typeof options.onDiagnostic === 'function') options.onDiagnostic(record);
    else console.warn('Tongpin NetEase PC login:', JSON.stringify(record));
  } catch { /* Diagnostics must not alter authorization. */ }
}

function userAgent(options, stored) {
  const value = stored ?? options.userAgent ?? options.loginContext?.userAgent;
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^[\x20-\x7e]{1,512}$/.test(value)) throw fail('NETEASE_LOGIN_INVALID', '网易云登录请求无效。', 400);
  return value;
}

function copyCookies(value = {}) {
  const result = Object.create(null);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw fail('NETEASE_LOGIN_INVALID', '网易云登录状态无效。', 400);
  for (const [name, item] of Object.entries(value)) {
    if (!COOKIE_NAME.test(name) || typeof item !== 'string' || !COOKIE_VALUE.test(item)) throw fail('NETEASE_LOGIN_INVALID', '网易云登录状态无效。', 400);
    result[name] = item;
  }
  cookieHeader(result);
  return result;
}

function cookieHeader(cookies) {
  const value = Object.entries(cookies).map(([name, item]) => `${name}=${item}`).join('; ');
  if (Object.keys(cookies).length > 40 || value.length > 16_384) throw fail('NETEASE_LOGIN_INVALID', '网易云登录状态无效。', 400);
  return value;
}

function absorbCookies(response, cookies, now) {
  const rows = response.headers.getSetCookie?.();
  const fallback = response.headers.get('set-cookie') || '';
  for (const row of rows?.length ? rows : fallback.split(/,(?=\s*[^;,=\s]+=)/)) {
    const [pair, ...attributes] = row.split(';');
    const separator = pair.indexOf('=');
    if (separator <= 0) continue;
    const name = pair.slice(0, separator).trim(), value = pair.slice(separator + 1).trim();
    if (!COOKIE_NAME.test(name) || !COOKIE_VALUE.test(value)) continue;
    const attrs = Object.fromEntries(attributes.map(raw => {
      const at = raw.indexOf('=');
      return at < 0 ? [raw.trim().toLowerCase(), ''] : [raw.slice(0, at).trim().toLowerCase(), raw.slice(at + 1).trim()];
    }));
    const domain = attrs.domain?.replace(/^\./, '').toLowerCase();
    if (domain && !COOKIE_DOMAINS.has(domain)) continue;
    if ((attrs['max-age'] !== undefined && Number(attrs['max-age']) <= 0) || (!attrs['max-age'] && attrs.expires && Date.parse(attrs.expires) <= now)) delete cookies[name];
    else cookies[name] = value;
  }
  cookieHeader(cookies);
}

function encryptedBody(path, payload) {
  const json = JSON.stringify({ ...payload, e_r: false });
  const digest = createHash('md5').update(`nobody${path}use${json}md5forencrypt`).digest('hex');
  const cipher = createCipheriv('aes-128-ecb', EAPI_KEY, null);
  const plaintext = `${path}${DELIMITER}${json}${DELIMITER}${digest}`;
  const params = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]).toString('hex').toUpperCase();
  return new URLSearchParams({ params });
}

// Deadlines also guard injected transports/readers that do not honor abort.
function abortable(operation, signal, discard) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const abort = () => { if (!settled) { settled = true; reject(signal.reason || new Error('Aborted')); } };
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    Promise.resolve(operation).then(value => {
      signal.removeEventListener('abort', abort);
      if (settled) { try { discard?.(value); } catch {} return; }
      settled = true; resolve(value);
    }, error => {
      signal.removeEventListener('abort', abort);
      if (!settled) { settled = true; reject(error); }
    });
  });
}

async function boundedJSON(response, signal) {
  if (Number(response.headers.get('content-length')) > BODY_LIMIT) {
    void response.body?.cancel?.().catch(() => {});
    throw fail('NETEASE_LOGIN_INVALID_RESPONSE', '网易云登录响应无效，请稍后重试。');
  }
  const reader = response.body?.getReader();
  const chunks = [];
  let size = 0;
  try {
    if (reader) {
      while (true) {
        const { value, done } = await abortable(reader.read(), signal);
        if (done) break;
        size += value.byteLength;
        if (size > BODY_LIMIT) throw fail('NETEASE_LOGIN_INVALID_RESPONSE', '网易云登录响应无效，请稍后重试。');
        chunks.push(Buffer.from(value));
      }
    } else {
      const text = await abortable(response.text(), signal);
      size = Buffer.byteLength(text);
      if (size > BODY_LIMIT) throw fail('NETEASE_LOGIN_INVALID_RESPONSE', '网易云登录响应无效，请稍后重试。');
      chunks.push(Buffer.from(text));
    }
    signal.throwIfAborted();
    let result;
    try { result = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* Fixed public error below. */ }
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw fail('NETEASE_LOGIN_INVALID_RESPONSE', '网易云登录响应无效，请稍后重试。');
    return result;
  } finally {
    if (reader) {
      if (signal.aborted || size > BODY_LIMIT) void reader.cancel().catch(() => {});
      try { reader.releaseLock(); } catch { /* An aborted read can still settle after cleanup. */ }
    } else if (size > BODY_LIMIT) void response.body?.cancel?.().catch(() => {});
  }
}

async function request(path, payload, cookies, options, agent) {
  if (!PATHS.has(path)) throw fail('NETEASE_LOGIN_INVALID', '网易云登录请求无效。', 400);
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? Math.min(TIMEOUT, options.timeoutMs) : TIMEOUT;
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  let stage = 'fetch';
  try {
    signal.throwIfAborted();
    const response = await abortable((options.fetchImpl || fetch)(`${ORIGIN}/eapi/${path.slice(5)}`, {
      method: 'POST', redirect: 'manual', signal,
      headers: {
        Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded',
        Referer: 'https://music.163.com/',
        ...(agent ? { 'User-Agent': agent } : {}),
        ...(Object.keys(cookies).length ? { Cookie: cookieHeader(cookies) } : {}),
      },
      body: encryptedBody(path, payload),
    }), signal, late => { void late?.body?.cancel?.().catch(() => {}); });
    signal.throwIfAborted();
    if (!response.ok) {
      diagnostic(options, 'http-error', { path, status: response.status });
      void response.body?.cancel?.().catch(() => {});
      throw fail('NETEASE_LOGIN_HTTP_ERROR', '网易云暂未接受 PC 登录请求，请稍后重试。', response.status === 429 ? 429 : response.status < 500 ? 422 : 502);
    }
    stage = 'read';
    const result = await boundedJSON(response, signal);
    absorbCookies(response, cookies, clock(options));
    return result;
  } catch (error) {
    if (options.signal?.aborted) throw fail('REQUEST_ABORTED', '登录请求已取消。', 499);
    if (timeout.aborted) throw fail('NETEASE_LOGIN_TIMEOUT', '网易云登录响应超时，请稍后重试。', 504);
    if (error instanceof NetEaseLoginError) throw error;
    diagnostic(options, 'request-error', { path, stage });
    throw fail(stage === 'fetch' ? 'NETEASE_LOGIN_TRANSPORT_ERROR' : 'NETEASE_LOGIN_READ_ERROR', '网易云登录服务暂时无法连接，请稍后重试。');
  }
}

async function enhancedRequest(operation, expectedPath, query, cookies, options, agent) {
  let requestError;
  const { body } = await operation({ ...query, cookie: {}, randomCNIP: false }, async (path, payload) => {
    try {
      if (path !== expectedPath) throw fail('NETEASE_LOGIN_INVALID', '网易云登录请求无效。', 400);
      return { body: await request(path, payload, cookies, options, agent), cookie: [] };
    } catch (error) {
      // The library's QR check catch path masks rejected transport errors.
      requestError = error;
      return { body: {}, cookie: [] };
    }
  });
  if (requestError) throw requestError;
  return body;
}

function verificationUrl(value) {
  if (typeof value !== 'string' || value.length > 4096) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && VERIFICATION_HOSTS.has(url.hostname) && !url.username && !url.password && !url.port) return url.href;
  } catch { /* Invalid upstream navigation remains unavailable. */ }
  return undefined;
}

/** Same public/private contract as the existing NetEase provider; no browser SDK required. */
export async function createNetEasePCLogin(options = {}) {
  const cookies = Object.create(null);
  const agent = userAgent(options);
  const { data: result } = await enhancedRequest(loginQrKey, KEY_PATH, {}, cookies, options, agent);
  if (result.code !== 200 || typeof result.unikey !== 'string' || !KEY.test(result.unikey)) throw fail('NETEASE_LOGIN_UNAVAILABLE', '网易云暂未提供 PC 登录二维码，请稍后重试。');
  const expiresAt = clock(options) + LIFETIME;
  return {
    public: { qrUrl: `https://music.163.com/login?codekey=${encodeURIComponent(result.unikey)}`, expiresAt },
    private: { mode: MODE, key: result.unikey, cookies, expiresAt, ...(agent ? { userAgent: agent } : {}) },
  };
}

export async function pollNetEasePCLogin(session, options = {}) {
  if (!session || session.mode !== MODE || typeof session.key !== 'string' || !KEY.test(session.key) || !Number.isFinite(session.expiresAt)) throw fail('NETEASE_LOGIN_INVALID', '网易云 PC 登录状态无效，请重新连接。', 400);
  if (session.expiresAt <= clock(options)) return { state: 'expired' };
  const cookies = copyCookies(session.cookies);
  const agent = userAgent(options, session.userAgent);
  const next = { mode: MODE, key: session.key, cookies, expiresAt: session.expiresAt, ...(agent ? { userAgent: agent } : {}) };
  const result = await enhancedRequest(loginQrCheck, CHECK_PATH, { key: session.key }, cookies, options, agent);
  if (session.expiresAt <= clock(options)) return { state: 'expired' };
  if (result.code === 800) return { state: 'expired' };
  if (result.code === 801 || result.code === 802) return { state: result.code === 801 ? 'waiting' : 'scanned', private: next };
  if (result.code === 8821) {
    const url = verificationUrl(result.redirectUrl);
    diagnostic(options, 'verification-required', {
      code: 8821,
      continuation: url ? 'official' : result.redirectUrl ? 'unsupported' : 'missing',
      hasCaptchaId: typeof result.captchaId === 'string' && /^[a-f0-9]{32}$/i.test(result.captchaId),
    });
    // This route does not claim to submit a Web-SDK captcha proof. Only an
    // actual official page can provide the user with a continuation step.
    return { state: 'verification_required', ...(url ? { verificationUrl: url } : {}), private: next };
  }
  if (result.code !== 803) {
    diagnostic(options, 'status-unexpected', { code: typeof result.code === 'number' && Number.isSafeInteger(result.code) ? result.code : null, codeType: typeof result.code });
    throw fail('NETEASE_LOGIN_STATUS_UNEXPECTED', '网易云返回了未识别的 PC 登录状态，请重新连接。', 422);
  }
  if (!cookies.MUSIC_U) throw fail('NETEASE_LOGIN_COOKIE_MISSING', '平台已确认登录，但未返回可用登录凭据，请重新扫码。', 422);

  let profile;
  let profileVerified = false;
  try {
    const account = await enhancedRequest(userAccount, ACCOUNT_PATH, {}, cookies, options, agent);
    if ([301, 401].includes(account.code)) throw fail('NETEASE_LOGIN_ACCOUNT_REJECTED', '网易云未确认此登录凭据，请重新连接。', 422);
    const id = account.account?.id ?? account.profile?.userId;
    profileVerified = account.code === 200 && (typeof id === 'number' || typeof id === 'string') && /^\d+$/.test(String(id)) && Number(id) > 0;
    if (account.code === 200 && typeof account.profile?.nickname === 'string') profile = { nickname: account.profile.nickname.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80) };
  } catch (error) {
    if (error.code === 'REQUEST_ABORTED' || error.code === 'NETEASE_LOGIN_ACCOUNT_REJECTED') throw error;
    // 803 plus an actual platform cookie remains valid if an optional profile
    // endpoint fails or has missing fields. VIP/full-source rights are separate.
  }
  if (session.expiresAt <= clock(options)) return { state: 'expired' };
  if (!cookies.MUSIC_U) throw fail('NETEASE_LOGIN_COOKIE_MISSING', '平台未保留可用登录凭据，请重新连接。', 422);
  next.profileVerified = profileVerified;
  diagnostic(options, 'account-result', { profileVerified });
  return { state: 'authorized', cookie: cookieHeader(cookies), ...(profile ? { profile } : {}), private: next };
}

/** Verify an explicitly connected official browser session before saving it. */
export async function verifyNetEasePCCookie(cookie, options = {}) {
  if (typeof cookie !== 'string' || !/^MUSIC_U=[\x21-\x2B\x2D-\x3A\x3C-\x7E]{1,4096}$/.test(cookie)) {
    throw fail('NETEASE_BROWSER_COOKIE_INVALID', '网易云登录凭据格式无效，请在官网重新登录。', 422);
  }
  const cookies = { MUSIC_U: cookie.slice('MUSIC_U='.length) };
  const result = await enhancedRequest(userAccount, ACCOUNT_PATH, {}, cookies, options, userAgent(options));
  const id = result.account?.id ?? result.profile?.userId;
  if (result.code !== 200 || !['number', 'string'].includes(typeof id) || !/^[1-9]\d*$/.test(String(id))) {
    throw fail('NETEASE_BROWSER_ACCOUNT_INVALID', '网易云未确认此网页登录，请先在官网完成登录。', 422);
  }
  return { ...(typeof result.profile?.nickname === 'string'
    ? { nickname: result.profile.nickname.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80) } : {}) };
}
