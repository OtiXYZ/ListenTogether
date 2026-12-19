import { constants, createCipheriv, createPublicKey, publicEncrypt, randomBytes } from 'node:crypto';

// The public WEAPI transport keys are shipped by music.163.com's own web client.
// They encrypt requests; they do not grant an account or music entitlement.
const ORIGIN = 'https://music.163.com';
const QR_LIFETIME = 180_000;
const TIMEOUT = 14_000;
const MAX_RESPONSE = 256 * 1024;
const AES_KEY = '0CoJUm6Qyw8W8jud';
const IV = '0102030405060708';
const MODULUS = '00e0b509f6259df8642dbc35662901477df22677ec152b5ff68ace615bb7b725152b3ab17a876aea8a5aa76d2e417629ec4ee341f56135fccf695280104e0312ecbda92557c93870114af6c9d05c4f7f0c3685b7a46bee255932575cce10b424d813cfe4875d3e82047b97ddef52741d546b8e289dc6935b3ece0462db0a22b8e7';
const PUBLIC_KEY = createPublicKey({
  key: { kty: 'RSA', n: Buffer.from(MODULUS.slice(2), 'hex').toString('base64url'), e: 'AQAB' }, format: 'jwk',
});
const DEVICE_PATH = '/weapi/middle/device-info/web/get';
const ACCOUNT_PATH = '/weapi/w/nuser/account/get';
const PATHS = new Set(['/weapi/login/qrcode/unikey', '/weapi/login/qrcode/client/login', ACCOUNT_PATH, DEVICE_PATH]);
// The music host can legally set cookies for itself or its registrable parent.
// They are still sent only to the fixed music.163.com endpoints in PATHS.
const COOKIE_DOMAINS = new Set(['music.163.com', '163.com']);
const COOKIE_NAME = /^[!#$%&'*+.^_`|~A-Za-z0-9-]{1,100}$/;
const COOKIE_VALUE = /^[\x21-\x2B\x2D-\x3A\x3C-\x7E]{0,8192}$/;
const KEY = /^[A-Za-z0-9_-]{16,128}$/;
const POLL_PATH = '/weapi/login/qrcode/client/login';
const POLL_CODES = new Set([800, 801, 802, 803, 8821]);
const VERIFICATION_HOSTS = new Set(['music.163.com', 'st.music.163.com', 'c.dun.163.com', 'ac.dun.163.com']);
const DEVICE_ID = /^(?:[A-Za-z0-9._~-]|%[0-9A-Fa-f]{2})+$/;
const PRIVATE_CONTEXT_FIELDS = new Set(['ydDeviceToken', 'secureCaptcha', 'userAgent', 'chainId', 'sDeviceId']);

function contextUnavailable() {
  return new NetEaseLoginError('NETEASE_DEVICE_CONTEXT_UNAVAILABLE', '网易云设备验证未完成，当前无法建立扫码会话，请重试连接。', 422);
}

function opaqueASCII(value, min, max) {
  return typeof value === 'string' && value.length >= min && value.length <= max && /^[\x21-\x7e]+$/.test(value);
}

function loginContext(input, storedUserAgent) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || !opaqueASCII(input.ydDeviceToken, 16, 8192)) throw contextUnavailable();
  const userAgent = storedUserAgent ?? input.userAgent;
  if (typeof userAgent !== 'string' || userAgent.length < 1 || userAgent.length > 512 || !/^[\x20-\x7e]+$/.test(userAgent)) throw contextUnavailable();
  if (input.secureCaptcha !== undefined && !opaqueASCII(input.secureCaptcha, 1, 2048)) throw contextUnavailable();
  return { ydDeviceToken: input.ydDeviceToken, userAgent, ...(input.secureCaptcha !== undefined ? { secureCaptcha: input.secureCaptcha } : {}) };
}

function deviceID(value) {
  return typeof value === 'string' && value.length >= 1 && value.length <= 128 && DEVICE_ID.test(value);
}

function validChainID(value) {
  if (typeof value !== 'string') return false;
  const match = value.match(/^v1_(.+)_web_login_\d{10,16}$/);
  return Boolean(match && deviceID(match[1]));
}

function verificationPage(value) {
  if (typeof value !== 'string' || !value || value.length > 4096) return null;
  try {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol) || !VERIFICATION_HOSTS.has(url.hostname) || url.username || url.password || url.port) return null;
    // Some official responses still use an HTTP link. Never send a user to the
    // cleartext page or fetch the verification URL on their behalf.
    url.protocol = 'https:';
    return url;
  } catch { return null; }
}

function verificationMetadata(url) {
  return {
    redirectOrigin: url?.origin || null,
    // Keep short static route segments; never log a QR key, UUID, encoded value,
    // or a long token embedded in a route. Query values are never inspected.
    redirectPath: url ? url.pathname.split('/').map(segment => !segment ? '' : /^[A-Za-z][A-Za-z0-9._-]{0,14}$/.test(segment) ? segment : '[redacted]').join('/') : null,
    queryFields: url ? [...new Set(url.searchParams.keys())].filter(name => /^[A-Za-z_$][A-Za-z0-9_$]{0,31}$/.test(name) && !KEY.test(name) && !PRIVATE_CONTEXT_FIELDS.has(name)).slice(0, 30) : [],
  };
}

function diagnostic(event, details, options = {}) {
  const record = { event, ...details };
  // Deliberately construct every diagnostic from metadata below. Never include
  // an upstream body, Cookie value, QR key, exception message, or stack.
  try {
    if (typeof options.onDiagnostic === 'function') options.onDiagnostic(record);
    else console.warn('Tongpin NetEase login:', JSON.stringify(record));
  } catch { /* Diagnostics must not change the login outcome. */ }
}

function cookieRows(response) {
  const combined = response.headers.get('set-cookie');
  const separate = response.headers.getSetCookie?.();
  return separate?.length ? separate : combined ? combined.split(/,(?=\s*[!#$%&'*+.^_`|~A-Za-z0-9-]+=)/) : [];
}

function responseMetadata(response) {
  const rawType = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
  const rawLength = response.headers.get('content-length');
  let locationOrigin = null;
  try {
    const location = response.headers.get('location');
    if (location) {
      const url = new URL(location, ORIGIN);
      if (['https:', 'http:'].includes(url.protocol)) locationOrigin = url.origin;
    }
  } catch { /* Never include the raw invalid Location. */ }
  return {
    status: response.status,
    contentType: rawType && rawType.length <= 100 && /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(rawType) ? rawType : null,
    contentLength: rawLength && /^\d{1,12}$/.test(rawLength) ? Number(rawLength) : null,
    locationOrigin,
    cookies: cookieRows(response).slice(0, 40).flatMap(row => {
      const [pair, ...attributes] = row.split(';');
      const separator = pair.indexOf('=');
      const name = separator > 0 ? pair.slice(0, separator).trim() : '';
      if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(name) || PRIVATE_CONTEXT_FIELDS.has(name)) return [];
      const domain = attributes.find(value => /^\s*domain\s*=/i.test(value))?.replace(/^\s*domain\s*=\s*/i, '').trim().replace(/^\./, '').toLowerCase();
      return [{ name, domain: !domain ? null : COOKIE_DOMAINS.has(domain) ? domain : '[other]', length: pair.slice(separator + 1).trim().length }];
    }),
  };
}

function statusMetadata(result) {
  const raw = result?.code;
  const code = typeof raw === 'number' && Number.isFinite(raw) ? raw : typeof raw === 'string' && /^-?\d{1,6}$/.test(raw) ? Number(raw) : null;
  return {
    code, codeType: typeof raw,
    fields: result && typeof result === 'object' && !Array.isArray(result)
      ? Object.keys(result).filter(name => /^[A-Za-z_$][A-Za-z0-9_$]{0,31}$/.test(name) && !PRIVATE_CONTEXT_FIELDS.has(name)).slice(0, 30) : [],
  };
}

function exceptionName(error) {
  return ['Error', 'TypeError', 'AbortError', 'TimeoutError', 'SyntaxError', 'RangeError'].includes(error?.name) ? error.name : 'Error';
}

export class NetEaseLoginError extends Error {
  constructor(code, message, status = 502) {
    super(message);
    this.name = 'NetEaseLoginError';
    this.code = code;
    this.status = status;
    this.publicMessage = message;
  }
}

function aes(text, key) {
  const cipher = createCipheriv('aes-128-cbc', key, IV);
  return Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]).toString('base64');
}

function encryptedBody(data) {
  const key = randomBytes(8).toString('hex');
  const reversed = Buffer.from([...key].reverse().join(''));
  const block = Buffer.alloc(128);
  reversed.copy(block, block.length - reversed.length);
  return new URLSearchParams({
    params: aes(aes(JSON.stringify(data), AES_KEY), key),
    encSecKey: publicEncrypt({ key: PUBLIC_KEY, padding: constants.RSA_NO_PADDING }, block).toString('hex'),
  });
}

function copyCookies(input = {}) {
  const result = Object.create(null);
  if (!input || typeof input !== 'object' || Array.isArray(input)) return result;
  for (const [name, value] of Object.entries(input)) {
    if (!COOKIE_NAME.test(name) || typeof value !== 'string' || !COOKIE_VALUE.test(value)) continue;
    result[name] = value;
    if (Object.keys(result).length >= 40) break;
  }
  return result;
}

function cookieHeader(cookies) {
  const value = Object.entries(cookies).map(([name, value]) => `${name}=${value}`).join('; ');
  if (value.length > 16_384) throw new NetEaseLoginError('NETEASE_LOGIN_INVALID', '网易云登录状态无效，请重新扫码。', 400);
  return value;
}

function absorbCookies(response, cookies) {
  for (const row of cookieRows(response)) {
    const [pair, ...attributes] = row.split(';');
    const separator = pair.indexOf('=');
    if (separator <= 0) continue;
    const name = pair.slice(0, separator).trim();
    const value = pair.slice(separator + 1).trim();
    if (!COOKIE_NAME.test(name) || !COOKIE_VALUE.test(value)) continue;
    const fields = Object.fromEntries(attributes.map(attribute => {
      const index = attribute.indexOf('=');
      return index < 0 ? [attribute.trim().toLowerCase(), ''] : [attribute.slice(0, index).trim().toLowerCase(), attribute.slice(index + 1).trim()];
    }));
    const domain = fields.domain?.replace(/^\./, '').toLowerCase();
    if (domain && !COOKIE_DOMAINS.has(domain)) continue;
    if ((fields['max-age'] !== undefined && Number(fields['max-age']) <= 0) || (!fields['max-age'] && fields.expires && Date.parse(fields.expires) <= Date.now())) delete cookies[name];
    else cookies[name] = value;
  }
}

async function boundedJSON(response, signal) {
  if (Number(response.headers.get('content-length')) > MAX_RESPONSE) throw new NetEaseLoginError('NETEASE_LOGIN_INVALID_RESPONSE', '网易云登录响应无效，请稍后重试。');
  const reader = response.body?.getReader();
  let text = '';
  if (reader) {
    let bytes = 0;
    const decoder = new TextDecoder();
    try {
      while (true) {
        signal.throwIfAborted();
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > MAX_RESPONSE) { await reader.cancel(); throw new NetEaseLoginError('NETEASE_LOGIN_INVALID_RESPONSE', '网易云登录响应无效，请稍后重试。'); }
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
    } finally { reader.releaseLock(); }
  } else {
    text = await response.text();
    if (Buffer.byteLength(text) > MAX_RESPONSE) throw new NetEaseLoginError('NETEASE_LOGIN_INVALID_RESPONSE', '网易云登录响应无效，请稍后重试。');
  }
  try {
    const value = JSON.parse(text);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  }
  catch { throw new NetEaseLoginError('NETEASE_LOGIN_INVALID_RESPONSE', '网易云登录响应无效，请稍后重试。'); }
}

const accountRejected = () => new NetEaseLoginError('NETEASE_LOGIN_ACCOUNT_REJECTED', '网易云未确认此登录凭据，请重新连接。', 422);

async function request(path, data, cookies, options = {}, browser = {}) {
  const { fetchImpl = fetch, signal } = options;
  if (!PATHS.has(path)) throw new NetEaseLoginError('NETEASE_LOGIN_INVALID', '网易云登录请求无效。', 400);
  const timeout = AbortSignal.timeout(TIMEOUT);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let stage = 'fetch';
  let response;
  try {
    response = await fetchImpl(`${ORIGIN}${path}`, {
      method: 'POST', redirect: 'manual', signal: combined,
      headers: {
        'User-Agent': browser.userAgent || 'Mozilla/5.0', Referer: `${ORIGIN}/`, Origin: ORIGIN,
        'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json',
        ...(Object.keys(cookies).length ? { Cookie: cookieHeader(cookies) } : {}),
        ...(path === POLL_PATH && browser.chainId ? { 'x-loginmethod': 'QrCode', 'x-login-chain-id': browser.chainId } : {}),
      },
      body: encryptedBody({ ...data, csrf_token: cookies.__csrf || '' }),
    });
    // Redirects are deliberately not followed, so account cookies stay on the
    // fixed music.163.com endpoints above.
    if (!response.ok) {
      diagnostic('http-error', { path, ...responseMetadata(response) }, options);
      await response.body?.cancel().catch(() => {});
      if (path === ACCOUNT_PATH && response.status === 401) throw accountRejected();
      const status = response.status === 429 ? 429 : response.status < 500 ? 422 : 502;
      const message = response.status === 429 ? '网易云登录请求过于频繁，请稍候重新扫码。'
        : response.status >= 300 && response.status < 400 ? '网易云登录返回了暂不支持的跳转，请重新扫码。'
          : response.status < 500 ? '网易云暂未接受这次登录请求，请重新扫码。'
            : '网易云登录服务暂时不可用，请稍后重试。';
      throw new NetEaseLoginError('NETEASE_LOGIN_HTTP_ERROR', message, status);
    }
    stage = 'read';
    const result = await boundedJSON(response, combined);
    absorbCookies(response, cookies);
    if (path === POLL_PATH && !POLL_CODES.has(result.code)) diagnostic('status-unexpected', { path, ...statusMetadata(result), ...responseMetadata(response) }, options);
    if (path === POLL_PATH && result.code === 803 && !cookies.MUSIC_U) diagnostic('credential-missing', { path, ...responseMetadata(response) }, options);
    return result;
  } catch (error) {
    if (error instanceof NetEaseLoginError) {
      if (error.code === 'NETEASE_LOGIN_INVALID_RESPONSE') diagnostic('response-invalid', { path, stage, ...(response ? responseMetadata(response) : {}) }, options);
      throw error;
    }
    diagnostic('request-error', { path, stage, errorName: exceptionName(error), timeoutAborted: timeout.aborted }, options);
    if (signal?.aborted) throw new NetEaseLoginError('REQUEST_ABORTED', '登录请求已取消。', 499);
    throw new NetEaseLoginError(stage === 'read' ? 'NETEASE_LOGIN_READ_ERROR' : 'NETEASE_LOGIN_TRANSPORT_ERROR', '网易云登录服务暂时无法连接，请稍后重试。');
  }
}

/** The private result belongs in the server vault, never in a browser response. */
export async function createNetEaseLogin(options = {}) {
  const cookies = Object.create(null);
  const context = options.loginContext === undefined ? null : loginContext(options.loginContext);
  // This is a server-owned compatibility choice, never a field accepted from
  // the browser. Basic QR keeps the mobile-confirmed entry without requiring
  // the newer device binding and can still submit real SDK/human proofs later.
  const mode = options.mode ?? 'basic';
  if (!['basic', 'device-bound'].includes(mode) || (mode === 'device-bound' && !context)) throw contextUnavailable();
  let chainId;
  if (mode === 'device-bound') {
    try {
      const prepared = await request(DEVICE_PATH, { ydDeviceType: 'WebOnline', ydDeviceToken: context.ydDeviceToken }, cookies, options, { userAgent: context.userAgent });
      // Device identity must be issued in an official Set-Cookie response. A
      // JSON field, browser-supplied ID, or fabricated fallback is not trusted.
      if (prepared.code !== 200 || !deviceID(cookies.sDeviceId)) throw contextUnavailable();
    } catch (error) {
      if (error?.code === 'REQUEST_ABORTED') throw error;
      throw contextUnavailable();
    }
    chainId = `v1_${cookies.sDeviceId}_web_login_${Date.now()}`;
  }
  const result = await request('/weapi/login/qrcode/unikey', { type: 1 }, cookies, options, context ? { userAgent: context.userAgent } : {});
  if (result.code !== 200 || typeof result.unikey !== 'string' || !KEY.test(result.unikey)) throw new NetEaseLoginError('NETEASE_LOGIN_UNAVAILABLE', '网易云暂未提供登录二维码，请稍后重试。');
  const expiresAt = Date.now() + QR_LIFETIME;
  return {
    public: {
      // sDeviceId is already percent escaped by the platform. Its restricted
      // grammar excludes query separators; preserve those existing escapes.
      // Keep the official login entry that this mobile client can confirm.
      // Its newer scanlogin route failed before the phone could authorize.
      qrUrl: `${ORIGIN}/login?codekey=${encodeURIComponent(result.unikey)}${mode === 'device-bound' ? `&chainId=${chainId}` : ''}`,
      expiresAt,
    },
    private: { key: result.unikey, cookies, expiresAt, mode, ...(context ? { userAgent: context.userAgent } : {}), ...(mode === 'device-bound' ? { chainId } : {}) },
  };
}

/** Poll only a previously created, server-owned login attempt. */
export async function pollNetEaseLogin(session, options = {}) {
  if (!session || typeof session.key !== 'string' || !KEY.test(session.key) || !Number.isFinite(session.expiresAt)) throw new NetEaseLoginError('NETEASE_LOGIN_INVALID', '网易云登录已失效，请重新扫码。', 400);
  if (session.expiresAt <= Date.now()) return { state: 'expired' };
  const cookies = copyCookies(session.cookies);
  const mode = session.mode ?? 'basic';
  const deviceBound = mode === 'device-bound';
  if (!['basic', 'device-bound'].includes(mode) || (deviceBound && (typeof session.userAgent !== 'string' || !validChainID(session.chainId))) || (!deviceBound && session.chainId !== undefined)) throw contextUnavailable();
  const needsContext = deviceBound || session.userAgent !== undefined || options.loginContext !== undefined;
  const context = needsContext ? loginContext(options.loginContext, session.userAgent) : null;
  const next = { key: session.key, cookies, expiresAt: session.expiresAt, mode, ...(context ? { userAgent: context.userAgent } : {}), ...(deviceBound ? { chainId: session.chainId } : {}) };
  const payload = { key: session.key, type: 1, ...(context ? { ydDeviceToken: context.ydDeviceToken, ...(context.secureCaptcha !== undefined ? { secureCaptcha: context.secureCaptcha } : {}) } : {}) };
  const browser = context ? { userAgent: context.userAgent, ...(deviceBound ? { chainId: session.chainId } : {}) } : {};
  const result = await request(POLL_PATH, payload, cookies, options, browser);
  if (result.code === 800) return { state: 'expired' };
  if (result.code === 801) return { state: 'waiting', private: next };
  if (result.code === 802) return { state: 'scanned', private: next };
  if (result.code === 8821) {
    const page = verificationPage(result.redirectUrl);
    diagnostic('verification-required', { code: 8821, ...verificationMetadata(page) }, options);
    return {
      state: 'verification_required',
      ...(page ? { verificationUrl: page.href } : {}),
      ...(typeof result.captchaId === 'string' && /^[a-fA-F0-9]{32}$/.test(result.captchaId) ? { captchaId: result.captchaId } : {}),
      message: page ? '网易云要求额外安全验证，请打开官方验证页面，由你本人完成后再继续检查登录。'
        : '网易云限制了本次登录，当前没有可用的官方验证入口。',
      private: next,
    };
  }
  if (result.code !== 803) throw new NetEaseLoginError('NETEASE_LOGIN_STATUS_UNEXPECTED', '网易云返回了未识别的登录状态，请重新扫码。', 422);
  // A success code without a real account cookie must never be stored as a
  // completed platform authorization (NMTID alone is anonymous).
  if (!cookies.MUSIC_U) throw new NetEaseLoginError('NETEASE_LOGIN_COOKIE_MISSING', '平台已确认登录，但未返回可用登录凭据，请重新扫码。', 422);
  let profile;
  try {
    const account = await request(ACCOUNT_PATH, {}, cookies, options, context ? { userAgent: context.userAgent } : {});
    if ([301, 401].includes(account.code) || !cookies.MUSIC_U) throw accountRejected();
    if (account.code === 200 && typeof account.profile?.nickname === 'string') profile = { nickname: account.profile.nickname.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 80).trim() };
  } catch (error) {
    if (options.signal?.aborted || error.code === 'NETEASE_LOGIN_ACCOUNT_REJECTED') throw error;
    // The completed QR authorization remains valid if the optional display name
    // request is unavailable. It never determines the music quality itself.
  }
  return { state: 'authorized', cookie: cookieHeader(cookies), ...(profile ? { profile } : {}), private: next };
}
