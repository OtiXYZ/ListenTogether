import { createHash, randomUUID } from 'node:crypto';
import { AccountVault } from './account-vault.js';
import { createNetEaseLogin, pollNetEaseLogin } from './netease-login.js';
import { createNetEasePCLogin, pollNetEasePCLogin } from './netease-pc-login.js';
import { createQQLogin, pollQQLogin } from './qq-login.js';
import {
  createKugouLogin, isKugouLoginURL, kugouAvatar, kugouLoginAvailable,
  KugouLoginError, pollKugouLogin, refreshKugouLogin, registerKugouDevice,
} from './kugou-login.js';
import { createBilibiliLogin, isBilibiliLoginURL, pollBilibiliLogin } from './bilibili.js';
import { join } from 'node:path';
import { NetEaseBrowserBridge } from './netease-browser-bridge.js';
import { loadBrowserBridgeKey } from './browser-bridge-keys.js';
import { verifyNetEasePCCookie } from './netease-pc-login.js';

const PLATFORMS = ['netease', 'qq', 'bilibili', 'kugou'];
const POLL_INTERVAL = 2000;
const normalizeNickname = value => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80) : '';
function kugouFields(platform, profile) {
  if (platform !== 'kugou') return {};
  const avatar = kugouAvatar(profile?.avatar);
  return { ...(profile?.lite === true && { lite: true }), ...(avatar ? { avatar } : {}), ...(typeof profile?.member === 'boolean' ? { member: profile.member } : {}) };
}
const browserUserAgent = value => typeof value === 'string' && /^[\x20-\x7e]{1,512}$/.test(value) ? value : undefined;
const VERIFICATION_HOSTS = new Set(['music.163.com', 'st.music.163.com', 'c.dun.163.com', 'ac.dun.163.com']);
function verificationState(result) {
  let verificationUrl;
  const captchaId = typeof result.captchaId === 'string' && /^[a-f0-9]{32}$/i.test(result.captchaId) ? result.captchaId : undefined;
  try {
    if (typeof result.verificationUrl === 'string' && result.verificationUrl.length <= 8192) {
      const url = new URL(result.verificationUrl);
      if (url.protocol === 'https:' && !url.username && !url.password && !url.port && VERIFICATION_HOSTS.has(url.hostname)) verificationUrl = url.href;
    }
  } catch { /* An invalid upstream URL must not become a navigation target. */ }
  return {
    state: 'verification_required',
    message: captchaId ? '网易云要求完成安全验证，验证后将继续本次登录。' : verificationUrl ? '网易云要求额外安全验证，请在官方页面完成后返回查询。' : '网易云限制了本次登录，当前没有可用的官方验证入口。',
    ...(verificationUrl ? { verificationUrl } : {}),
    ...(captchaId ? { captchaId } : {}),
  };
}

function browserContext(value, required = false) {
  if (value === undefined && !required) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value) || typeof value.ydDeviceToken !== 'string' || !/^[\x21-\x7e]{16,8192}$/.test(value.ydDeviceToken)) throw new MusicAccountError('NETEASE_DEVICE_CONTEXT_REQUIRED', '未取得网易云登录组件的设备验证信息，请刷新后重试。', 422);
  if (value.secureCaptcha !== undefined && (typeof value.secureCaptcha !== 'string' || !/^[\x21-\x7e]{1,2048}$/.test(value.secureCaptcha))) throw new MusicAccountError('NETEASE_CAPTCHA_INVALID', '安全验证结果无效，请重新完成验证。', 400);
  const userAgent = browserUserAgent(value.userAgent);
  return { ydDeviceToken: value.ydDeviceToken, ...(value.secureCaptcha ? { secureCaptcha: value.secureCaptcha } : {}), ...(userAgent ? { userAgent } : {}) };
}

export class MusicAccountError extends Error {
  constructor(code, publicMessage, status = 422) {
    super(publicMessage); this.name = 'MusicAccountError'; this.code = code; this.publicMessage = publicMessage; this.status = status;
  }
}

/** Active QR flows stay in memory. Only authorized account sessions enter the encrypted vault. */
export class MusicAccountService {
  constructor({ vault, providers = {}, now = () => Date.now(), browserBridge = null }) {
    this.vault = vault; this.providers = providers; this.now = now;
    this.browserBridge = browserBridge;
    this.kugouChecks = new Map();
    this.kugouRegistrations = new Map();
    this.flows = new Map(); this.lastStarted = new Map(); this.revoked = new Map(); this.closed = false;
  }

  _check(owner, platform) {
    if (!/^[a-f0-9]{64}$/.test(owner?.sidHash || '') || !PLATFORMS.includes(platform)) throw new MusicAccountError('INVALID_MUSIC_ACCOUNT', '音乐账号请求无效。', 400);
    if (this.closed) throw new MusicAccountError('MUSIC_LOGIN_CLOSED', '本地服务正在重启，请稍后重试。', 503);
    if (this.revoked.has(owner.sidHash) || (Number.isFinite(owner.expiresAt) && owner.expiresAt <= this.now())) throw new MusicAccountError('MUSIC_ACCOUNT_SESSION_EXPIRED', '登录已过期，请重新进入同频。', 401);
  }

  _cleanup() {
    for (const [id, flow] of this.flows) if (flow.expiresAt <= this.now()) this.flows.delete(id);
    for (const [id, at] of this.lastStarted) if (at + 10 * 60_000 < this.now()) this.lastStarted.delete(id);
    for (const [id, until] of this.revoked) if (until <= this.now()) this.revoked.delete(id);
    for (const [id, check] of this.kugouChecks) if (!check.operation && check.until <= this.now()) this.kugouChecks.delete(id);
    this.vault.prune();
  }

  status(owner, { origin } = {}) {
    this._check(owner, 'netease');
    this._cleanup();
    const platforms = PLATFORMS.filter(platform => ['netease', 'qq'].includes(platform) || this.supports(platform));
    return {
      accounts: Object.fromEntries(platforms.map(platform => {
        const account = this.vault.get(owner, platform);
        return [platform, account ? { connected: true, nickname: account.nickname, ...kugouFields(platform, account) } : { connected: false }];
      })),
      support: Object.fromEntries(platforms.map(platform => [platform, this.supports(platform)])),
      requiresBrowserContext: Object.fromEntries(platforms.map(platform => [platform, this.providers[platform]?.requiresBrowserContext === true])),
      ...(this.providers.kugou?.lite ? { kugouLite: true } : {}),
      ...(this.providers.netease?.webQR ? { neteaseWebQR: true } : {}),
      browserBridge: { netease: this.browserBridge?.supportsOrigin(origin) ? { available: true, keyId: this.browserBridge.keyId, extensionId: this.browserBridge.extensionId } : { available: false } },
    };
  }

  supports(platform) { return Boolean(this.providers[platform]); }

  cookie(owner, platform) { this._check(owner, platform); return this.vault.get(owner, platform)?.cookie; }

  // Existing QR sessions can enroll on first playback without changing their
  // cookie, invalidating private pages or extending the session lifetime.
  async kugouPlaybackDevice(owner, cookie) {
    this._check(owner, 'kugou');
    const id = owner.sidHash;
    const entry = this.vault.get(owner, 'kugou');
    const changed = () => new MusicAccountError('RESOLVE_AUTH_CHANGED', '酷狗账号已更改，请重新加载音源。', 409);
    if (!cookie || entry?.cookie !== cookie) throw changed();
    if (entry.dfid) return entry.dfid;
    const pending = this.kugouRegistrations.get(id);
    if (pending?.cookie === cookie) return pending.operation;
    const registration = { cookie };
    const current = () => !this.closed && this.kugouRegistrations.get(id) === registration
      && this.vault.get(owner, 'kugou')?.cookie === cookie;
    registration.operation = Promise.resolve().then(async () => {
      if (!current()) throw changed();
      let dfid;
      try { dfid = await this.providers.kugou.registerDevice(cookie); }
      catch (error) {
        if (!current()) throw changed();
        if (error?.code === 'KUGOU_LOGIN_VERIFICATION_REQUIRED') {
          throw new MusicAccountError('KUGOU_VERIFICATION_REQUIRED', '酷狗要求安全验证，请在酷狗音乐 App 内完成验证后再试。', 409);
        }
        throw new MusicAccountError('KUGOU_DEVICE_UNAVAILABLE', '暂时无法向酷狗登记播放设备，请稍后重试。', 502);
      }
      if (!current() || !this.vault.setKugouDevice(owner, cookie, dfid)) throw changed();
      return dfid;
    }).finally(() => {
      if (this.kugouRegistrations.get(id) === registration) this.kugouRegistrations.delete(id);
    });
    this.kugouRegistrations.set(id, registration);
    return registration.operation;
  }

  _clearKugouState(owner) {
    this.kugouChecks.delete(owner.sidHash);
    this.kugouRegistrations.delete(owner.sidHash);
  }

  // A late provider response must not revoke a replacement account or a new QR flow.
  expireKugou(owner, cookie) {
    if (!cookie || this.cookie(owner, 'kugou') !== cookie) return false;
    this.vault.remove(owner, 'kugou');
    this._clearKugouState(owner);
    return true;
  }

  async refreshKugou(owner, { signal } = {}) {
    this._check(owner, 'kugou');
    const provider = this.providers.kugou;
    if (!provider?.refresh || signal?.aborted) return;
    const id = owner.sidHash;
    const previous = this.kugouChecks.get(id);
    if (previous?.operation || previous?.until > this.now()) return previous.operation;
    const account = this.vault.get(owner, 'kugou');
    if (!account) return;
    const check = { until: this.now() + 30_000 };
    this.kugouChecks.set(id, check);
    const current = () => this.kugouChecks.get(id) === check && !signal?.aborted
      && !(owner.expiresAt <= this.now()) && this.vault.get(owner, 'kugou')?.cookie === account.cookie;
    check.operation = Promise.resolve().then(async () => {
      if (!current()) return;
      let profile;
      try { profile = await provider.refresh(account.cookie, { signal }); }
      catch (error) {
        if (!current()) return;
        if (error?.code === 'KUGOU_LOGIN_EXPIRED') {
          this.expireKugou(owner, account.cookie);
          return;
        }
        // Keep the account on transient failures, without claiming stale VIP status.
      }
      if (!current()) return;
      const fields = kugouFields('kugou', profile);
      if (typeof fields.member === 'boolean') check.until = this.now() + 5 * 60_000;
      this.vault.updateKugouProfile(owner, account.cookie, {
        nickname: normalizeNickname(profile?.nickname) || account.nickname,
        avatar: fields.avatar || account.avatar, member: fields.member,
      });
    }).finally(() => {
      check.operation = null;
      if (signal?.aborted && this.kugouChecks.get(id) === check) this.kugouChecks.delete(id);
    });
    return check.operation;
  }

  qqDailyKey(owner) {
    this._check(owner, 'qq');
    return this.vault.get(owner, 'qq-daily')?.cookie;
  }

  setQQDailyKey(owner, key) {
    this._check(owner, 'qq');
    this.vault.set(owner, 'qq-daily', key);
  }

  removeQQDailyKey(owner) {
    this._check(owner, 'qq');
    this.vault.remove(owner, 'qq-daily');
  }

  _cancelPlatform(owner, platform) {
    if (!platform || platform === 'netease') this.browserBridge?.revoke(owner);
    for (const [id, flow] of this.flows) if (flow.sidHash === owner.sidHash && (!platform || flow.platform === platform)) this.flows.delete(id);
  }

  _publicError(error) {
    if (error instanceof MusicAccountError) return error;
    if (error instanceof KugouLoginError) return new MusicAccountError(error.code, error.publicMessage, error.status);
    if (/^BILIBILI_LOGIN_[A-Z_]+$/.test(error?.code || '') && error?.name === 'ProviderError') {
      return new MusicAccountError(error.code, error.publicMessage, error.status);
    }
    if (['NetEaseLoginError', 'QQLoginError', 'NetEaseBrowserBridgeError'].includes(error?.name)) return new MusicAccountError(String(error.code || 'MUSIC_LOGIN_UNAVAILABLE'), error.publicMessage || '音乐平台暂时无法登录，请稍后重试。', [400, 401, 403, 404, 409, 410, 422, 429, 502, 503, 504].includes(error.status) ? error.status : 502);
    return new MusicAccountError('MUSIC_LOGIN_UNAVAILABLE', '音乐平台暂时无法登录，请稍后重试。', 502);
  }

  async start(owner, platform, { signal, loginContext, userAgent, webQR = false, kugouLite = false } = {}) {
    this._check(owner, platform); this._cleanup();
    const configured = this.providers[platform];
    if (typeof kugouLite !== 'boolean' || (kugouLite && (platform !== 'kugou' || !configured?.lite))) {
      throw new MusicAccountError('MUSIC_LOGIN_UNSUPPORTED', '当前服务不支持酷狗概念版扫码。', 422);
    }
    if (typeof webQR !== 'boolean' || (webQR && (platform !== 'netease' || !configured?.webQR))) {
      throw new MusicAccountError('MUSIC_LOGIN_UNSUPPORTED', '当前服务不支持网页验证扫码，请改用普通扫码。', 422);
    }
    // Bind the transport once. A poll must never switch a QR or its proof to
    // another adapter, even if two tabs chose different ways to connect.
    const provider = kugouLite ? configured.lite : webQR ? configured.webQR : configured;
    if (!provider) throw new MusicAccountError('MUSIC_LOGIN_UNSUPPORTED', '此平台的自动登录当前不可用。', 503);
    const context = platform === 'netease' ? browserContext(loginContext, provider.requiresBrowserContext) : undefined;
    if (context?.secureCaptcha) throw new MusicAccountError('NETEASE_CAPTCHA_NOT_REQUESTED', '本次登录没有待完成的安全验证。', 400);
    const agent = platform === 'netease' && provider.requiresBrowserContext === false ? browserUserAgent(userAgent) : undefined;
    const key = `${owner.sidHash}:${platform}`;
    if (this.lastStarted.has(key) && this.lastStarted.get(key) + 2500 > this.now()) throw new MusicAccountError('MUSIC_LOGIN_TOO_FAST', '请稍等片刻再刷新二维码。', 429);
    if (this.flows.size >= 100) throw new MusicAccountError('MUSIC_LOGIN_BUSY', '登录请求较多，请稍后重试。', 503);
    this.lastStarted.set(key, this.now()); this._cancelPlatform(owner, platform);
    const flowId = randomUUID();
    const flow = { sidHash: owner.sidHash, platform, provider, expiresAt: this.now() + 120_000, state: 'waiting', lastPoll: -Infinity };
    this.flows.set(flowId, flow);
    try {
      const created = await provider.create({ signal, ...(context ? { loginContext: context } : {}), ...(agent ? { userAgent: agent } : {}) });
      if (this.flows.get(flowId) !== flow) throw new MusicAccountError('MUSIC_LOGIN_CANCELLED', '本次登录已取消，请重新连接。', 409);
      const qrUrl = created.public?.qrUrl;
      const qrImage = created.public?.qrImage;
      const expiresAt = Math.min(Number(created.public?.expiresAt) || flow.expiresAt, this.now() + 10 * 60_000);
      if (expiresAt <= this.now()) throw new Error();
      if (platform === 'kugou') {
        if (!isKugouLoginURL(qrUrl) || qrImage) throw new Error();
      } else if (qrUrl) {
        const url = new URL(qrUrl);
        if (url.protocol !== 'https:' || url.username || url.password || url.port || !(platform === 'bilibili'
          ? isBilibiliLoginURL(url)
          : ['music.163.com', 'y.qq.com', 'ssl.ptlogin2.qq.com', 'graph.qq.com'].includes(url.hostname))) throw new Error();
      }
      if (qrImage && (qrImage.length > 600_000 || !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(qrImage))) throw new Error();
      if (!qrUrl && !qrImage) throw new Error();
      flow.private = created.private; flow.expiresAt = expiresAt;
      return { flowId, state: 'waiting', expiresAt, ...(qrUrl ? { qrUrl } : {}), ...(qrImage ? { qrImage } : {}) };
    } catch (error) {
      if (this.flows.get(flowId) === flow) this.flows.delete(flowId);
      throw this._publicError(error);
    }
  }

  async poll(owner, platform, flowId, { signal, loginContext } = {}) {
    this._check(owner, platform);
    const flow = this.flows.get(flowId);
    if (!flow || flow.sidHash !== owner.sidHash || flow.platform !== platform) throw new MusicAccountError('MUSIC_LOGIN_FLOW_NOT_FOUND', '二维码已失效，请重新连接。', 404);
    if (flow.expiresAt <= this.now()) { this.flows.delete(flowId); return { state: 'expired' }; }
    if (flow.result) return { ...flow.result };
    const context = platform === 'netease' ? browserContext(loginContext, flow.provider.requiresBrowserContext) : undefined;
    if (context?.secureCaptcha && (flow.state !== 'verification_required' || !flow.publicState?.captchaId)) throw new MusicAccountError('NETEASE_CAPTCHA_NOT_REQUESTED', '本次登录没有待完成的安全验证。', 400);
    if (flow.operation) {
      if (!context?.secureCaptcha) return flow.operation;
      // A human result must not disappear into an earlier ordinary query.
      await flow.operation.catch(() => {});
      return this.poll(owner, platform, flowId, { signal, loginContext });
    }
    if (flow.state === 'verification_required' && flow.publicState?.captchaId && !context?.secureCaptcha) return { ...flow.publicState };
    if (context?.secureCaptcha) {
      const digest = createHash('sha256').update(context.secureCaptcha).digest('hex');
      if (flow.proofs?.has(digest)) return { ...flow.publicState };
      if ((flow.lastProofAt ?? -Infinity) + POLL_INTERVAL > this.now()) throw new MusicAccountError('NETEASE_CAPTCHA_TOO_FAST', '请稍等片刻再提交安全验证。', 429);
      (flow.proofs ||= new Set()).add(digest);
      flow.lastProofAt = this.now();
    }
    if (!context?.secureCaptcha && flow.lastPoll + POLL_INTERVAL > this.now()) return { ...(flow.publicState || { state: flow.state }) };
    flow.lastPoll = this.now();
    flow.operation = Promise.resolve().then(async () => {
      try {
        const result = await flow.provider.poll(flow.private, { signal, ...(context ? { loginContext: context } : {}) });
        if (this.flows.get(flowId) !== flow || flow.expiresAt <= this.now()) return { state: 'expired' };
        if (!['waiting', 'scanned', 'authorized', 'expired', 'verification_required'].includes(result.state) || (result.state === 'verification_required' && platform !== 'netease')) throw new Error();
        if (result.private) flow.private = result.private;
        flow.state = result.state;
        flow.publicState = result.state === 'verification_required' ? verificationState(result) : { state: result.state };
        if (result.state === 'authorized') {
          const nickname = normalizeNickname(result.profile?.nickname);
          const fields = kugouFields(platform, result.profile);
          this.vault.set(owner, platform, result.cookie, { nickname, ...fields });
          if (platform === 'kugou') this._clearKugouState(owner);
          flow.private = null;
          flow.result = { state: 'authorized', ...(nickname ? { nickname } : {}), ...fields };
          flow.expiresAt = this.now() + 30_000;
          return { ...flow.result };
        }
        if (result.state === 'expired') { flow.private = null; flow.result = { state: 'expired' }; }
        return { ...flow.publicState };
      } catch (error) {
        const publicError = this._publicError(error);
        // Diagnose failed handshakes without logging QR keys, cookies or names.
        const code = /^[A-Z0-9_]{1,80}$/.test(publicError.code) ? publicError.code : 'MUSIC_LOGIN_ERROR';
        console.warn(JSON.stringify({ event: 'music-login-failure', platform, code, status: publicError.status }));
        throw publicError;
      }
      finally { flow.operation = null; }
    });
    return flow.operation;
  }

  browserStart(owner, { origin } = {}) {
    this._check(owner, 'netease'); this._cleanup();
    if (!this.browserBridge?.supportsOrigin(origin)) throw new MusicAccountError('BROWSER_BRIDGE_UNAVAILABLE', '当前环境未启用浏览器连接器。', 503);
    const key = `${owner.sidHash}:netease:browser`;
    if (this.lastStarted.has(key) && this.lastStarted.get(key) + 2500 > this.now()) throw new MusicAccountError('MUSIC_LOGIN_TOO_FAST', '请稍等片刻再连接。', 429);
    this.lastStarted.set(key, this.now()); this._cancelPlatform(owner, 'netease');
    try { return this.browserBridge.issue(owner, { origin }); }
    catch (error) { throw this._publicError(error); }
  }

  async browserComplete(owner, data, { origin, signal, validateOwner } = {}) {
    this._check(owner, 'netease');
    if (!this.browserBridge?.supportsOrigin(origin)) throw new MusicAccountError('BROWSER_BRIDGE_UNAVAILABLE', '当前环境未启用浏览器连接器。', 503);
    try {
      return await this.browserBridge.complete(owner, data, { origin, signal, validateOwner,
        commit: (cookie, profile) => {
          this._check(owner, 'netease');
          this.vault.set(owner, 'netease', cookie, { nickname: normalizeNickname(profile?.nickname) });
        },
      });
    } catch (error) { throw this._publicError(error); }
  }

  cancel(owner, platform, flowId, { origin } = {}) {
    this._check(owner, platform);
    if (platform === 'netease') this.browserBridge?.cancel(owner, flowId, { origin });
    const flow = this.flows.get(flowId);
    if (flow?.sidHash === owner.sidHash && flow.platform === platform) this.flows.delete(flowId);
    return { ok: true };
  }

  disconnect(owner, platform) {
    this._check(owner, platform); this._cancelPlatform(owner, platform);
    if (platform === 'kugou') this._clearKugouState(owner);
    this.vault.remove(owner, platform);
    return { ok: true };
  }

  clearSession(owner) {
    // Cover already-authenticated requests racing a logout. Network requests
    // are bounded well below this grace period; future requests fail DB auth.
    this.revoked.set(owner.sidHash, this.now() + 10 * 60_000);
    this._clearKugouState(owner);
    this._cancelPlatform(owner); this.vault.clearSession(owner);
  }
  close() { this.closed = true; this.browserBridge?.close(); this.flows.clear(); this.lastStarted.clear(); this.revoked.clear(); this.kugouChecks.clear(); this.kugouRegistrations.clear(); }
}

export function createLocalMusicAccounts({ directory, providers, now = () => Date.now(), neteaseTransport = 'pc', browserBridgeEnabled = false, browserBridgeDirectOrigin }) {
  if (!['pc', 'web'].includes(neteaseTransport)) throw new Error('Invalid NetEase login transport');
  const browserBridge = browserBridgeEnabled ? new NetEaseBrowserBridge({
    privateKey: loadBrowserBridgeKey(join(directory, 'netease-browser-bridge.key')), verifyCookie: verifyNetEasePCCookie, now, directOrigin: browserBridgeDirectOrigin,
  }) : null;
  const defaultScan = neteaseTransport === 'pc'
    ? { create: createNetEasePCLogin, poll: pollNetEasePCLogin, requiresBrowserContext: false }
    : { create: createNetEaseLogin, poll: pollNetEaseLogin, requiresBrowserContext: true };
  // Older clients keep using the configured default. Browser clients can
  // start a fresh, device-bound QR and complete a human verification there.
  const webQR = {
    requiresBrowserContext: true,
    create: options => createNetEaseLogin({ ...options, mode: 'device-bound' }),
    poll: pollNetEaseLogin,
  };
  return new MusicAccountService({ vault: new AccountVault({ directory, now }), now, browserBridge, providers: providers || {
    netease: { ...defaultScan, webQR },
    qq: { create: createQQLogin, poll: pollQQLogin },
    bilibili: { create: createBilibiliLogin, poll: pollBilibiliLogin },
    ...(kugouLoginAvailable() ? { kugou: { create: createKugouLogin, poll: pollKugouLogin, refresh: refreshKugouLogin,
      registerDevice: registerKugouDevice,
      lite: { create: options => createKugouLogin({ ...options, lite: true }), poll: pollKugouLogin } } } : {}),
  } });
}
