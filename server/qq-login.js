/**
 * QQ Music's own web QR login, with a server-only, domain-scoped cookie jar.
 * QQ ptlogin success is not sufficient: the OAuth code must also be exchanged
 * by QQConnectLogin.LoginServer/QQLogin before a music session is returned.
 */
const CLIENT_ID = '100497308';
const PT_APP_ID = '716027609';
const REDIRECT_URI = 'https://y.qq.com/portal/wx_redirect.html?login_type=1&surl=https%3A%2F%2Fy.qq.com%2F';
const LOGIN_JUMP = 'https://graph.qq.com/oauth2.0/login_jump';
const TTL_MS = 120000;
const TIMEOUT_MS = 10000;
const MAX_BODY = 512 * 1024;
const ROUTES = new Map([
  ['graph.qq.com', new Set(['/oauth2.0/authorize', '/oauth2.0/show', '/oauth2.0/login_jump'])],
  ['xui.ptlogin2.qq.com', new Set(['/cgi-bin/xlogin'])],
  ['ssl.ptlogin2.qq.com', new Set(['/ptqrshow', '/ptqrlogin', '/check_sig'])],
  ['ptlogin2.graph.qq.com', new Set(['/check_sig'])],
  ['ssl.ptlogin2.graph.qq.com', new Set(['/check_sig'])],
  ['y.qq.com', new Set(['/portal/wx_redirect.html'])],
  ['u.y.qq.com', new Set(['/cgi-bin/musicu.fcg'])],
]);
const STAGES = new Set(['oauth-page', 'ptlogin-page', 'qr-image', 'ptqrlogin', 'check-sig', 'oauth-exchange', 'music-exchange']);
const CHECK_SIG_HOSTS = new Set(['ptlogin2.graph.qq.com', 'ssl.ptlogin2.qq.com', 'ssl.ptlogin2.graph.qq.com']);

function diagnostic(options, stage, event, details = {}, loud = false) {
  if (!STAGES.has(stage)) return;
  const record = { event, stage, ...details };
  try {
    if (typeof options.onDiagnostic === 'function') options.onDiagnostic(record);
    else if (loud || event === 'state-change') console.warn('Tongpin QQ login:', JSON.stringify(record));
  } catch { /* Observability must not change the authorization result. */ }
}

function numericCode(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : null;
}

function responseMetadata(url, response) {
  const rawType = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
  const length = response.headers.get('content-length');
  return {
    host: url.hostname, path: url.pathname, status: response.status,
    contentType: rawType && rawType.length <= 100 && /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(rawType) ? rawType : null,
    contentLength: length && /^\d{1,12}$/.test(length) ? Number(length) : null,
  };
}

function errorMetadata(error) {
  return {
    errorCode: error instanceof QQLoginError && /^[A-Z0-9_]{1,80}$/.test(error.code) ? error.code : 'QQ_LOGIN_UNAVAILABLE',
    errorName: ['Error', 'TypeError', 'AbortError', 'TimeoutError', 'QQLoginError'].includes(error?.name) ? error.name : 'Error',
  };
}

function stageFailure(error, options, stage) {
  if (!error?.qqDiagnosticRecorded) {
    diagnostic(options, stage, 'stage-error', errorMetadata(error), true);
    if (error && typeof error === 'object') error.qqDiagnosticRecorded = true;
  }
  return error;
}

function stateChange(session, state, options, stage, details = {}) {
  if (session.diagnosticState !== state) diagnostic(options, stage, 'state-change', { state, ...details });
  session.diagnosticState = state;
}

function musicSessionMetadata(cookie) {
  const values = Object.fromEntries(cookie.split(';').flatMap(part => {
    const index = part.indexOf('=');
    if (index < 1) return [];
    let value = part.slice(index + 1).trim();
    try { value = decodeURIComponent(value); } catch { /* Only existence/validity is reported. */ }
    return [[part.slice(0, index).trim(), value]];
  }));
  const rawUin = (values.wxopenid ? values.wxuin : values.uin) || values.p_uin || '';
  const uin = rawUin.replace(/^o/, '');
  return {
    musicKeyPresent: Boolean(values.qqmusic_key), qmKeyPresent: Boolean(values.qm_keyst),
    validUin: /^\d{1,13}$/.test(uin) && Number(uin) > 0,
  };
}

export class QQLoginError extends Error {
  constructor(code, message, status = 502) {
    super(message);
    this.name = 'QQLoginError';
    this.code = code;
    this.publicMessage = message;
    this.status = status;
  }
}

function failure(code = 'QQ_LOGIN_UNAVAILABLE', message = 'QQ 音乐登录暂时不可用，请刷新二维码后重试。', status = 502) {
  return new QQLoginError(code, message, status);
}

function officialURL(value, base) {
  let url;
  try { url = new URL(value, base); } catch { throw failure(); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !ROUTES.get(url.hostname)?.has(url.pathname)) {
    throw failure('QQ_LOGIN_UNSAFE_REDIRECT', 'QQ 音乐登录返回了无法使用的跳转地址。');
  }
  return url;
}

function checkSigURL(value, options) {
  let url;
  try { url = new URL(value); } catch { /* The raw callback is never logged. */ }
  const scheme = url && ['http:', 'https:'].includes(url.protocol) ? url.protocol.slice(0, -1) : '[other]';
  const knownHost = Boolean(url && CHECK_SIG_HOSTS.has(url.hostname));
  // Diagnostic visibility is broader than request permission. A normal QQ DNS
  // hostname is safe metadata; only CHECK_SIG_HOSTS can ever be requested.
  const qqDNS = url && url.hostname.length <= 253 && url.hostname.endsWith('.qq.com')
    && url.hostname.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
  const host = qqDNS ? url.hostname : '[other]';
  const pathMatched = url?.pathname === '/check_sig';
  const accepted = url && ['http:', 'https:'].includes(url.protocol) && knownHost && pathMatched && !url.username && !url.password && !url.port;
  diagnostic(options, 'check-sig', 'check-sig-target', { scheme, host, pathMatched }, !accepted || scheme === 'http');
  if (!accepted) throw failure('QQ_LOGIN_UNSAFE_REDIRECT', 'QQ 音乐登录返回了无法使用的跳转地址。', 422);
  // ptlogin may advertise this legacy callback as HTTP. Normalize only these
  // exact endpoints before sending any request; all other routes and
  // redirects retain officialURL's strict HTTPS-only validation.
  url.protocol = 'https:';
  return officialURL(url.href);
}

function token(value, initial = 5381) {
  let hash = initial;
  for (let i = 0; i < value.length; i++) hash = (hash + (hash << 5) + value.charCodeAt(i)) | 0;
  return hash & 0x7fffffff;
}

function randomState() {
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  return Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
}

function cookieHeader(jar, url, now) {
  return jar.filter(cookie => cookie.expiresAt > now && (!cookie.secure || url.protocol === 'https:')
    && (cookie.hostOnly ? cookie.domain === url.hostname : url.hostname === cookie.domain || url.hostname.endsWith(`.${cookie.domain}`))
    && (url.pathname === cookie.path || url.pathname.startsWith(cookie.path.endsWith('/') ? cookie.path : `${cookie.path}/`)))
    .sort((a, b) => b.path.length - a.path.length)
    .map(cookie => `${cookie.name}=${cookie.value}`).join('; ');
}

function storeCookies(jar, headers, url, now) {
  const lines = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : (headers.get('set-cookie') || '').split(/,(?=\s*[^;,=\s]+=)/);
  for (const line of lines) {
    const [pair, ...attributes] = line.split(';');
    const at = pair.indexOf('=');
    if (at < 1) continue;
    const name = pair.slice(0, at).trim(), value = pair.slice(at + 1).trim();
    if (!/^[!#$%&'*+.^_`|~\w-]+$/.test(name) || /[\r\n\u0000]/.test(value)) continue;
    const attrs = new Map(attributes.map(attribute => {
      const split = attribute.indexOf('=');
      return split < 0 ? [attribute.trim().toLowerCase(), ''] : [attribute.slice(0, split).trim().toLowerCase(), attribute.slice(split + 1).trim()];
    }));
    const domain = (attrs.get('domain') || url.hostname).replace(/^\./, '').toLowerCase();
    if (domain !== 'qq.com' && !domain.endsWith('.qq.com')) continue;
    if (url.hostname !== domain && !url.hostname.endsWith(`.${domain}`)) continue;
    const defaultPath = url.pathname.slice(0, url.pathname.lastIndexOf('/') + 1) || '/';
    const path = attrs.get('path')?.startsWith('/') ? attrs.get('path') : defaultPath;
    let expiresAt = Number.MAX_SAFE_INTEGER;
    if (attrs.has('max-age') && /^-?\d+$/.test(attrs.get('max-age'))) expiresAt = now + Number(attrs.get('max-age')) * 1000;
    else if (attrs.has('expires')) {
      const parsed = Date.parse(attrs.get('expires'));
      if (Number.isFinite(parsed)) expiresAt = parsed;
    }
    const index = jar.findIndex(cookie => cookie.name === name && cookie.domain === domain && cookie.path === path);
    if (index !== -1) jar.splice(index, 1);
    if (expiresAt > now && value) jar.push({ name, value, domain, path, hostOnly: !attrs.has('domain'), secure: attrs.has('secure'), expiresAt });
    if (jar.length > 80) throw failure();
  }
}

async function readBytes(response) {
  if (Number(response.headers.get('content-length')) > MAX_BODY) { response.body?.cancel?.().catch(() => {}); throw failure(); }
  const reader = response.body?.getReader();
  if (!reader) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length > MAX_BODY) throw failure();
    return bytes;
  }
  const parts = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_BODY) { await reader.cancel(); throw failure(); }
      parts.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) { bytes.set(part, offset); offset += part.length; }
  return bytes;
}

async function request(session, input, options = {}) {
  const { fetchImpl = fetch, signal, now = Date.now, referer = 'https://y.qq.com/', captureCallback = false, diagnosticStage } = options;
  let { method = 'GET', body } = options;
  let url = officialURL(input);
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, TIMEOUT_MS);
  let phase = 'fetch';
  let response;
  let recorded = false;
  try {
    for (let hop = 0; hop <= 5; hop++) {
      if (captureCallback && url.hostname === 'y.qq.com' && url.pathname === '/portal/wx_redirect.html') return { callback: url };
      const cookies = cookieHeader(session.cookieJar, url, now());
      phase = 'fetch';
      response = undefined;
      response = await fetchImpl(url.href, {
        method, body, redirect: 'manual', signal: controller.signal,
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: '*/*', Referer: referer, ...(cookies ? { Cookie: cookies } : {}), ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
      });
      diagnostic(options, diagnosticStage, 'response', responseMetadata(url, response));
      phase = 'cookies';
      storeCookies(session.cookieJar, response.headers, url, now());
      if (response.status >= 300 && response.status < 400 && response.headers.get('location')) {
        response.body?.cancel?.().catch(() => {});
        if (hop === 5) throw failure();
        phase = 'redirect';
        url = officialURL(response.headers.get('location'), url);
        if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === 'POST')) { method = 'GET'; body = undefined; }
        continue;
      }
      if (!response.ok) {
        diagnostic(options, diagnosticStage, 'http-error', responseMetadata(url, response), true);
        recorded = true;
        response.body?.cancel?.().catch(() => {});
        throw failure();
      }
      phase = 'read';
      const bytes = await readBytes(response);
      return { bytes, text: () => new TextDecoder().decode(bytes), type: response.headers.get('content-type') || '' };
    }
  } catch (error) {
    if (!recorded) diagnostic(options, diagnosticStage, 'request-error', {
      phase, ...errorMetadata(error), host: url.hostname, path: url.pathname,
      ...(response ? { status: response.status } : {}), aborted: controller.signal.aborted,
    }, true);
    if (error && typeof error === 'object') error.qqDiagnosticRecorded = true;
    if (signal?.aborted) throw failure('REQUEST_ABORTED', '请求已取消。', 499);
    if (error instanceof QQLoginError) throw error;
    throw failure();
  } finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
}

function oauthParameters(state) {
  return { response_type: 'code', client_id: CLIENT_ID, redirect_uri: REDIRECT_URI, state, display: 'pc', scope: 'get_user_info' };
}

/** Only the public object may be serialized into an API response. */
export async function createQQLogin(options = {}) {
  const now = options.now || Date.now;
  const session = { cookieJar: [], qrsig: '', state: randomState(), expiresAt: now() + TTL_MS, phase: 'qr', jsVersion: '26100915' };
  let stage = 'oauth-page';
  try {
  const oauth = `https://graph.qq.com/oauth2.0/authorize?${new URLSearchParams(oauthParameters(session.state))}`;
  const consent = await request(session, oauth, { ...options, diagnosticStage: stage });
  const scopes = [...consent.text().matchAll(/<input\b[^>]*>/gi)].map(match => match[0])
    .filter(input => /\bname=["']api_choose["']/i.test(input) && /\bchecked\b/i.test(input))
    .map(input => /\bvalue=["'](\d{1,16})["']/i.exec(input)?.[1]).filter(id => id === '1010');
  diagnostic(options, stage, 'scope-check', { basicScopePresent: Boolean(scopes.length) });
  if (!scopes.length) throw failure('QQ_MUSIC_AUTHORIZATION_REQUIRED', 'QQ 音乐授权页面已变化，暂时无法创建登录二维码。', 422);
  session.openapi = scopes.join('_');
  stage = 'ptlogin-page';
  const xlogin = `https://xui.ptlogin2.qq.com/cgi-bin/xlogin?${new URLSearchParams({ appid: PT_APP_ID, daid: '383', style: '33', login_text: '登录', hide_title_bar: '1', hide_border: '1', target: 'self', s_url: LOGIN_JUMP, pt_3rd_aid: CLIENT_ID })}`;
  const loginPage = await request(session, xlogin, { ...options, referer: oauth, diagnosticStage: stage });
  diagnostic(options, stage, 'session-check', { loginSignaturePresent: session.cookieJar.some(cookie => cookie.name === 'pt_login_sig' && cookie.expiresAt > now()) });
  session.jsVersion = /ptui_version\s*:\s*encodeURIComponent\(["'](\d{6,16})["']\)/.exec(loginPage.text())?.[1] || session.jsVersion;
  stage = 'qr-image';
  const qr = await request(session, `https://ssl.ptlogin2.qq.com/ptqrshow?${new URLSearchParams({ appid: PT_APP_ID, e: '2', l: 'M', s: '3', d: '72', v: '4', t: String(now() / 1e13), daid: '383', pt_3rd_aid: CLIENT_ID })}`, { ...options, referer: xlogin, diagnosticStage: stage });
  session.qrsig = session.cookieJar.find(cookie => cookie.name === 'qrsig' && cookie.expiresAt > now())?.value || '';
  const png = [137, 80, 78, 71, 13, 10, 26, 10];
  // ptqrshow currently omits Content-Type on some edges; identify the PNG by
  // its signature and refuse HTML/other declared media types.
  diagnostic(options, stage, 'session-check', { qrSignaturePresent: Boolean(session.qrsig), pngSignatureValid: png.every((value, index) => qr.bytes[index] === value) });
  if (!session.qrsig || (qr.type && !/^(?:image\/png|application\/octet-stream)(?:;|$)/i.test(qr.type)) || !png.every((value, index) => qr.bytes[index] === value)) throw failure();
  let binary = '';
  for (const byte of qr.bytes) binary += String.fromCharCode(byte);
  stateChange(session, 'qr-ready', options, stage);
  return { public: { qrImage: `data:image/png;base64,${btoa(binary)}`, expiresAt: session.expiresAt, pollIntervalMs: 2000 }, private: session };
  } catch (error) { throw stageFailure(error, options, stage); }
}

function decodeLiteral(value) {
  return value.replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|[\\'"/bfnrt])/g, (_, escape) => {
    if (escape[0] === 'x' || escape[0] === 'u') return String.fromCharCode(parseInt(escape.slice(1), 16));
    return ({ b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' })[escape] ?? escape;
  });
}

function ptCallback(text) {
  const body = /^\s*ptuiCB\s*\(([\s\S]*)\)\s*;?\s*$/.exec(text)?.[1];
  if (!body) throw failure();
  const args = [];
  let end = 0;
  const pattern = /'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"/g;
  for (const match of body.matchAll(pattern)) {
    if (!/^\s*,?\s*$/.test(body.slice(end, match.index))) throw failure();
    args.push(decodeLiteral(match[1] ?? match[2]));
    end = match.index + match[0].length;
  }
  if (!/^\s*$/.test(body.slice(end)) || args.length < 5) throw failure();
  return args;
}

function callbackCode(url, state) {
  const callback = officialURL(url);
  if (callback.hostname !== 'y.qq.com' || callback.pathname !== '/portal/wx_redirect.html'
    || callback.searchParams.get('state') !== state || callback.searchParams.get('login_type') !== '1') throw failure('QQ_LOGIN_STATE_MISMATCH', 'QQ 音乐授权会话不匹配，请重新扫码。', 422);
  const code = callback.searchParams.get('code');
  if (!code || code.length > 2048 || /[\s\u0000-\u001f]/.test(code)) throw failure('QQ_MUSIC_AUTHORIZATION_REQUIRED', 'QQ 已登录，但尚未完成 QQ 音乐授权，请重新扫码并确认授权。', 422);
  return code;
}

async function completeMusicLogin(session, checkSig, options) {
  let stage = 'check-sig';
  try {
  const checked = checkSigURL(checkSig, options);
  await request(session, checked.href, { ...options, diagnosticStage: stage });
  const now = options.now || Date.now;
  const graphCookie = cookieHeader(session.cookieJar, new URL('https://graph.qq.com/oauth2.0/authorize'), now());
  const pSkey = /(?:^|;\s*)p_skey=([^;]*)/.exec(graphCookie)?.[1] || '';
  diagnostic(options, stage, 'session-check', { graphSessionPresent: Boolean(pSkey) });
  if (!pSkey) throw failure('QQ_MUSIC_AUTHORIZATION_REQUIRED', 'QQ 扫码已确认，但未获得 QQ 音乐授权，请重新扫码并确认。', 422);
  stage = 'oauth-exchange';
  const form = new URLSearchParams({ ...oauthParameters(session.state), switch: '', from_ptlogin: '1', src: '1', update_auth: '1', openapi: session.openapi, g_tk: String(token(pSkey)), auth_time: String(now()), ui: session.state });
  const authorize = await request(session, 'https://graph.qq.com/oauth2.0/authorize', { ...options, method: 'POST', body: form.toString(), referer: 'https://graph.qq.com/oauth2.0/show', captureCallback: true, diagnosticStage: stage });
  let callback = authorize.callback;
  if (!callback) {
    // The official iframe form can return a JSON callback rather than HTTP 302.
    const text = authorize.text();
    const raw = /["']?callback["']?\s*:\s*["']((?:\\.|[^"'\\])+)["']/.exec(text)?.[1];
    if (raw) callback = officialURL(decodeLiteral(raw).replace(/&amp;/g, '&'));
  }
  diagnostic(options, stage, 'authorization-result', { callbackPresent: Boolean(callback), stateMatched: Boolean(callback && callback.searchParams.get('state') === session.state) });
  if (!callback) throw failure('QQ_MUSIC_AUTHORIZATION_REQUIRED', 'QQ 已登录，但 QQ 音乐还需要授权确认，请重新扫码并确认。', 422);
  const code = callbackCode(callback, session.state);
  const musicCookie = cookieHeader(session.cookieJar, new URL('https://u.y.qq.com/cgi-bin/musicu.fcg'), now());
  const key = /(?:^|;\s*)(?:qqmusic_key|p_skey|skey|p_lskey|lskey)=([^;]*)/.exec(musicCookie)?.[1] || '';
  const body = JSON.stringify({ comm: { g_tk: token(key), platform: 'yqq', ct: 24, cv: 0 }, req: { module: 'QQConnectLogin.LoginServer', method: 'QQLogin', param: { code } } });
  stage = 'music-exchange';
  // QQ Music's official wx_redirect.html sends this raw JSON using the
  // application/x-www-form-urlencoded Content-Type (XHR r.send(JSON.stringify(c))).
  // Match that endpoint's own callback rather than changing its wire format.
  const musicLogin = await request(session, 'https://u.y.qq.com/cgi-bin/musicu.fcg', { ...options, method: 'POST', body, referer: REDIRECT_URI, diagnosticStage: stage });
  let result;
  try { result = JSON.parse(musicLogin.text()); } catch { throw failure(); }
  const cookie = cookieHeader(session.cookieJar, new URL('https://u.y.qq.com/cgi-bin/musicu.fcg'), now());
  const metadata = { code: numericCode(result?.code), reqCode: numericCode(result?.req?.code), ...musicSessionMetadata(cookie) };
  diagnostic(options, stage, 'music-result', metadata);
  if (result.code !== 0 || result.req?.code !== 0 || !/(?:^|;\s*)(?:qqmusic_key|qm_keyst)=[^;]+/.test(cookie)) {
    diagnostic(options, stage, 'music-rejected', metadata, true);
    throw failure('QQ_MUSIC_AUTHORIZATION_REQUIRED', 'QQ 已登录，但未获得有效的 QQ 音乐登录态，请重新扫码并确认授权。', 422);
  }
  stateChange(session, 'authorized', options, stage, metadata);
  return cookie;
  } catch (error) { throw stageFailure(error, options, stage); }
}

/** privateState belongs to the server vault; never accept it from browser JSON. */
export async function pollQQLogin(privateState, options = {}) {
  const now = options.now || Date.now;
  if (!privateState || !Array.isArray(privateState.cookieJar) || typeof privateState.qrsig !== 'string' || !privateState.qrsig || typeof privateState.state !== 'string' || !Number.isFinite(privateState.expiresAt)) throw stageFailure(failure('QQ_LOGIN_SESSION_INVALID', 'QQ 音乐登录会话已失效，请刷新二维码。', 422), options, 'ptqrlogin');
  if (privateState.expiresAt <= now()) {
    diagnostic(options, 'ptqrlogin', 'state-change', { state: 'expired' });
    return { state: 'expired' };
  }
  const session = { ...privateState, cookieJar: privateState.cookieJar.map(cookie => ({ ...cookie })) };
  try {
  const loginSig = session.cookieJar.find(cookie => cookie.name === 'pt_login_sig')?.value || '';
  const query = new URLSearchParams({ u1: LOGIN_JUMP, ptqrtoken: String(token(session.qrsig, 0)), ptredirect: '0', h: '1', t: '1', g: '1', from_ui: '1', ptlang: '2052', action: `0-0-${now()}`, js_ver: session.jsVersion, js_type: '1', login_sig: loginSig, pt_uistyle: '40', aid: PT_APP_ID, daid: '383', pt_3rd_aid: CLIENT_ID, has_onekey: '1' });
  const response = await request(session, `https://ssl.ptlogin2.qq.com/ptqrlogin?${query}`, { ...options, diagnosticStage: 'ptqrlogin' });
  const [status, , redirect, , , nickname = ''] = ptCallback(response.text());
  const ptCode = /^\d{1,6}$/.test(status) ? Number(status) : null;
  if (status === '65' || status === '68') { stateChange(session, 'expired', options, 'ptqrlogin', { ptCode }); return { state: 'expired' }; }
  if (status === '66') { stateChange(session, 'waiting', options, 'ptqrlogin', { ptCode }); return { state: 'waiting', private: session }; }
  if (status === '67') { stateChange(session, 'scanned', options, 'ptqrlogin', { ptCode }); return { state: 'scanned', private: session }; }
  if (status !== '0') { diagnostic(options, 'ptqrlogin', 'status-rejected', { ptCode }, true); throw failure('QQ_LOGIN_REJECTED', 'QQ 音乐登录未完成，请重新扫码并在 QQ 中确认。', 422); }
  stateChange(session, 'qq-confirmed', options, 'ptqrlogin', { ptCode });
  const cookie = await completeMusicLogin(session, redirect, options);
  const cleanNickname = nickname.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 80).trim();
  return { state: 'authorized', cookie, ...(cleanNickname ? { profile: { nickname: cleanNickname } } : {}) };
  } catch (error) { throw stageFailure(error, options, 'ptqrlogin'); }
}
