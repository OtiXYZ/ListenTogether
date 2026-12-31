import { fork } from 'node:child_process';
import { existsSync } from 'node:fs';

const worker = new URL('../tools/kugou-cloud/account.cjs', import.meta.url);
const qrBase = 'https://h5.kugou.com/apps/loginQRCode/html/index.html?qrcode=';
const validKey = key => typeof key === 'string' && /^[A-Za-z0-9_.~-]{1,256}$/.test(key);
const messages = {
  KUGOU_SDK_MISSING: ['当前服务没有安装酷狗登录组件。', 503],
  KUGOU_LOGIN_EXPIRED: ['酷狗登录已失效，请重新扫码。', 410],
  KUGOU_LOGIN_VERIFICATION_REQUIRED: ['请先在酷狗音乐 App 完成安全验证，再重新扫码。', 422],
  KUGOU_LOGIN_UNAVAILABLE: ['暂时无法查询酷狗账号，请稍后重试。', 502],
  REQUEST_ABORTED: ['酷狗登录已取消。', 409],
};
export class KugouLoginError extends Error {
  constructor(code) {
    if (!Object.hasOwn(messages, code)) code = 'KUGOU_LOGIN_UNAVAILABLE';
    const [message, status] = messages[code];
    super(message);
    this.name = 'KugouLoginError';
    this.code = code;
    this.publicMessage = message;
    this.status = status;
  }
}

export function kugouLoginAvailable() {
  return existsSync(worker) && ['account.NOTICES.txt', 'node_modules/kugoumusicapi/package.json']
    .some(path => existsSync(new URL(path, worker)));
}

export function isKugouLoginURL(url) {
  const value = url instanceof URL ? url.href : url;
  return typeof value === 'string' && value.startsWith(qrBase) && validKey(value.slice(qrBase.length));
}

function device(value) {
  const { KUGOU_API_MID, KUGOU_API_DEV } = value || {};
  if (typeof KUGOU_API_MID !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(KUGOU_API_MID)
    || typeof KUGOU_API_DEV !== 'string' || !/^[A-F0-9]{10}$/.test(KUGOU_API_DEV)) return null;
  return { KUGOU_API_MID, KUGOU_API_DEV, ...(value.lite === true && { lite: true }) };
}

function account(value) {
  const ids = device(value);
  const { userid, token } = value || {};
  // The SDK's user_detail converts the id to a Number. Never silently round it.
  if (!ids || !(typeof userid === 'string' || Number.isSafeInteger(userid))
    || !/^[1-9]\d{0,15}$/.test(userid) || !Number.isSafeInteger(Number(userid))
    || typeof token !== 'string' || !/^[!-~]{1,2048}$/.test(token)) return null;
  return { userid: String(userid), token, ...ids };
}

// Only the encrypted vault and trusted server-side callers see this opaque JSON.
export function parseKugouCookie(cookie) {
  if (typeof cookie !== 'string' || cookie.length > 16384) return null;
  try { return account(JSON.parse(cookie)); } catch { return null; }
}

export async function registerKugouDevice(cookie, { signal, call = invoke } = {}) {
  const ids = device(parseKugouCookie(cookie));
  if (!ids) throw new KugouLoginError('KUGOU_LOGIN_EXPIRED');
  const result = await call({ action: 'register', cookie: ids }, signal);
  if (typeof result?.dfid !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(result.dfid)) throw new KugouLoginError();
  return result.dfid;
}

export function kugouAvatar(value) {
  if (typeof value !== 'string' || value.length > 512) return '';
  const url = value.replace(/^http:/, 'https:').replace('{size}', '120');
  return /^https:\/\/(?:c[1-4]\.kgimg\.com|imge\.kugou\.com)\/(?:v2\/)?(?:kugouicon|userhead|soft\/head)\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.(?:jpg|jpeg|png|webp)$/.test(url) ? url : '';
}

function profile(data) {
  const nickname = typeof data?.nickname === 'string' ? data.nickname.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 80) : '';
  const avatar = kugouAvatar(data?.avatar);
  return { ...(nickname ? { nickname } : {}), ...(avatar ? { avatar } : {}),
    ...(typeof data?.member === 'boolean' ? { member: data.member } : {}) };
}

function invoke(message, signal) {
  if (signal?.aborted) throw new KugouLoginError('REQUEST_ABORTED');
  return new Promise((resolve, reject) => {
    // The SDK chooses its client at module load. Keep the edition local to
    // this single request and out of the cookies sent to the provider.
    const { lite, ...cookie } = message.cookie || {};
    if (message.cookie) message = { ...message, cookie };
    const env = lite === true || message.lite === true ? { platform: 'lite' } : {};
    const child = fork(worker, [], { env, execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    const fail = () => finish(new KugouLoginError());
    const abort = () => finish(new KugouLoginError('REQUEST_ABORTED'));
    const timer = setTimeout(fail, 7000);
    let done = false;
    function finish(error, data) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (!child.killed && child.exitCode === null) child.kill();
      if (error) reject(error);
      else resolve(data);
    }
    child.once('message', result => {
      if (result?.code || !result?.data || JSON.stringify(result.data).length > 16384) return finish(new KugouLoginError(result?.code));
      finish(null, result.data);
    });
    child.once('error', fail);
    child.once('exit', fail);
    signal?.addEventListener('abort', abort, { once: true });
    child.send(message, error => { if (error) fail(); });
  });
}

export async function createKugouLogin({ signal, call = invoke, lite = false } = {}) {
  const data = await call({ action: 'create', ...(lite && { lite: true }) }, signal);
  const cookie = device(data?.device);
  if (!validKey(data?.key) || !cookie) throw new KugouLoginError();
  return { public: { qrUrl: qrBase + data.key }, private: { key: data.key, cookie: { ...cookie, ...(lite && { lite: true }) } } };
}

export async function pollKugouLogin(flow, { signal, call = invoke } = {}) {
  const ids = device(flow?.cookie);
  if (!ids || !validKey(flow?.key)) throw new KugouLoginError('KUGOU_LOGIN_EXPIRED');
  const result = await call({ action: 'poll', key: flow.key, cookie: ids }, signal);
  if ([0, 1, 2].includes(result?.status)) return { state: ['expired', 'waiting', 'scanned'][result.status] };
  const auth = account({ ...ids, userid: result?.userid, token: result?.token });
  if (result?.status !== 4 || !auth) throw new KugouLoginError();
  const cookie = JSON.stringify(auth);
  // QR approval is authoritative. A temporary outage of the profile endpoint
  // must not consume the approved QR and force the user to scan a second time.
  let details;
  try { details = await refreshKugouLogin(cookie, { signal, call }); }
  catch (error) { if (error?.code !== 'KUGOU_LOGIN_UNAVAILABLE') throw error; }
  return { state: 'authorized', cookie, profile: { ...profile(result), ...details, ...(auth.lite && { lite: true }) } };
}

export async function refreshKugouLogin(cookie, { signal, call = invoke } = {}) {
  const auth = parseKugouCookie(cookie);
  if (!auth) throw new KugouLoginError('KUGOU_LOGIN_EXPIRED');
  return profile(await call({ action: 'profile', cookie: auth }, signal));
}

export async function checkKugouMembership(cookie, options) {
  const { member } = await refreshKugouLogin(cookie, options);
  if (typeof member !== 'boolean') throw new KugouLoginError();
  return member;
}
