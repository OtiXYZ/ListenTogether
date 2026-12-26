import { apiRequest } from './room-client.js';
import { appPath } from './app-path.js';
import { getNetEaseDeviceToken, runNetEaseChallenge, isDeviceToken, isCaptchaValidate } from './netease-login-sdk.js';
import { clearSlide, dismissDialog, openSlidingDialog } from './dialog-slide.js';

const PLATFORMS = ['netease', 'qq', 'bilibili', 'kugou'];
const NAMES = { netease: '网易云音乐', qq: 'QQ 音乐', bilibili: 'B 站', kugou: '酷狗音乐' };
const SCANNERS = { netease: '网易云音乐 App', qq: 'QQ App', bilibili: '哔哩哔哩 App', kugou: '酷狗音乐 App' };
const reconnectable = platform => ['netease', 'qq', 'kugou'].includes(platform);
function connectedAccount(platform, account) {
  const result = { connected: true, nickname: typeof account.nickname === 'string' ? account.nickname.slice(0, 80) : '' };
  if (platform === 'kugou') {
    if (typeof account.member === 'boolean') result.member = account.member;
    if (typeof account.avatar === 'string' && account.avatar.length <= 512
      && /^https:\/\/(?:c[1-4]\.kgimg\.com|imge\.kugou\.com)\/(?:v2\/)?(?:kugouicon|userhead|soft\/head)\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.(?:jpg|jpeg|png|webp)$/.test(account.avatar)) result.avatar = account.avatar;
  }
  return result;
}
const TERMINAL_LOGIN_CODES = new Set([
  'NETEASE_LOGIN_COOKIE_MISSING', 'NETEASE_LOGIN_INVALID',
  'NETEASE_LOGIN_ACCOUNT_REJECTED',
  'QQ_MUSIC_AUTHORIZATION_REQUIRED', 'QQ_LOGIN_SESSION_INVALID',
  'QQ_LOGIN_STATE_MISMATCH', 'QQ_LOGIN_UNSAFE_REDIRECT', 'QQ_LOGIN_REJECTED', 'REQUEST_ABORTED',
  'KUGOU_LOGIN_VERIFICATION_REQUIRED', 'KUGOU_LOGIN_EXPIRED', 'KUGOU_SDK_MISSING',
]);
const clone = value => JSON.parse(JSON.stringify(value));
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const emptyFlow = () => ({ state: 'idle', flowId: null, qrUrl: null, qrImage: null, verificationUrl: null, verificationMessage: '', captchaId: null, challengeBusy: false, expiresAt: 0, error: '' });
const defaultBrowserContext = () => ({ netease: true, qq: false, bilibili: false });
const emptyBrowserBridge = () => ({ netease: { available: false } });
const QQ_RECOMMENDATION_PATH = '/api/home-music?platform=qq&kind=daily';
const QQ_RECOMMENDATION_CREDENTIAL_PATH = '/api/home-music/qq/credential';
const QQ_RECOMMENDATION_AUTHORIZATION_URL = 'https://y.qq.com/n/ryqq_v2/qqmusic_skills';
const bridgeId = value => typeof value === 'string' && /^[a-p]{32}$/.test(value);
const bridgeKey = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const bridgeAbort = () => new DOMException('Browser connection was cancelled.', 'AbortError');
const BRIDGE_MESSAGES = Object.freeze({
  BROWSER_BRIDGE_MISSING: '请先在电脑 Edge 或 Chrome 安装网易云浏览器扩展，再点击“用浏览器扩展连接”。扩展会请你确认。',
  BROWSER_BRIDGE_PERMISSION_CLEANUP: '连接器未能撤销临时权限，请在浏览器扩展设置中移除网易云站点权限。此次未连接账号。',
  BROWSER_BRIDGE_PERMISSION_DENIED: '你没有允许读取网易云登录状态，此次未连接账号。',
  BROWSER_BRIDGE_COOKIE_MISSING: '请先在同一电脑浏览器的网易云官网完成登录，再点击“用浏览器扩展连接”。',
});
const BRIDGE_FAILURE_CODES = Object.freeze({ PERMISSION_CLEANUP_FAILED: 'BROWSER_BRIDGE_PERMISSION_CLEANUP', PERMISSION_DENIED: 'BROWSER_BRIDGE_PERMISSION_DENIED', COOKIE_MISSING: 'BROWSER_BRIDGE_COOKIE_MISSING' });
const bridgeError = (code = 'BROWSER_BRIDGE_FAILED') => Object.assign(new Error(BRIDGE_MESSAGES[code]
  || '浏览器连接未完成，请重新连接；也可以继续使用扫码连接。'), { code });

function mobileMusicBrowser() {
  const browser = globalThis.navigator;
  const userAgent = browser?.userAgent || '';
  const desktopIPad = browser?.platform === 'MacIntel' && browser.maxTouchPoints > 1;
  return desktopIPad || /\b(?:Android|HarmonyOS|iPhone|iPad|iPod|Mobile)\b/i.test(userAgent)
    || browser?.userAgentData?.mobile === true || browser?.userAgentData?.platform === 'Android';
}

function usesNativeMusicConnector() {
  return typeof globalThis.TongpinNative?.postMessage === 'function';
}

function isMobileMusicWeb() {
  return !usesNativeMusicConnector() && mobileMusicBrowser();
}

function canOfferNetEaseConnector() {
  return usesNativeMusicConnector()
    || (/\b(?:Chrome|Edg)\/\d+/.test(globalThis.navigator?.userAgent || '') && !mobileMusicBrowser());
}

/** The page sends only the server's one-time capability to the installed connector. */
export function requestNetEaseBrowserBridge(extensionId, message, { signal, timeoutMs = 120000, runtime = globalThis.chrome?.runtime } = {}) {
  if (signal?.aborted) return Promise.reject(bridgeAbort());
  if (!bridgeId(extensionId) || typeof runtime?.sendMessage !== 'function') return Promise.reject(bridgeError('BROWSER_BRIDGE_MISSING'));
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer;
    const finish = (value, error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (error) reject(error); else resolve(value);
    };
    const onAbort = () => finish(null, bridgeAbort());
    signal?.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => finish(null, bridgeError()), Math.min(120000, Math.max(1, Number(timeoutMs) || 120000)));
    try {
      runtime.sendMessage(extensionId, message, response => {
        const failed = Boolean(runtime.lastError);
        if (settled) return;
        if (failed) finish(null, bridgeError('BROWSER_BRIDGE_MISSING'));
        else finish(response);
      });
    } catch { finish(null, bridgeError('BROWSER_BRIDGE_MISSING')); }
    if (signal?.aborted) onAbort();
  });
}

function waitForBrowserBridge(promise, signal) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (value, error) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      if (error) reject(error); else resolve(value);
    };
    const onAbort = () => finish(null, bridgeAbort());
    signal.addEventListener('abort', onAbort, { once: true });
    Promise.resolve(promise).then(value => finish(value), error => finish(null, error));
    if (signal.aborted) onAbort();
  });
}
const officialHosts = {
  netease: new Set(['music.163.com', 'y.music.163.com']),
  bilibili: new Set(['passport.bilibili.com', 'account.bilibili.com']),
  qq: new Set(['y.qq.com', 'i.y.qq.com', 'c.y.qq.com', 'ssl.ptlogin2.qq.com', 'xui.ptlogin2.qq.com', 'ptlogin2.qq.com']),
};

export function officialLoginURL(platform, value) {
  try {
    if (platform === 'kugou') return typeof value === 'string'
      && /^https:\/\/h5\.kugou\.com\/apps\/loginQRCode\/html\/index\.html\?qrcode=[A-Za-z0-9_.~-]{1,256}$/.test(value) ? value : null;
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && (!url.port || url.port === '443')
      && officialHosts[platform]?.has(url.hostname)
      && (platform !== 'bilibili' || (url.hostname === 'account.bilibili.com'
        ? url.pathname === '/h5/account-h5/auth/scan-web' : url.pathname === '/qrcode/h5/login')) ? url.href : null;
  } catch { return null; }
}

function qqRecommendationAuthorizationURL(value) {
  try {
    const url = new URL(value);
    return url.origin === 'https://y.qq.com' && !url.username && !url.password
      && url.pathname === '/n/ryqq_v2/qqmusic_skills' ? url.href : null;
  } catch { return null; }
}

export function officialVerificationURL(platform, value) {
  if (platform !== 'netease') return null;
  try {
    const url = new URL(value);
    const hosts = new Set(['music.163.com', 'st.music.163.com', 'c.dun.163.com', 'ac.dun.163.com']);
    return url.protocol === 'https:' && !url.username && !url.password && (!url.port || url.port === '443')
      && hosts.has(url.hostname) ? url.href : null;
  } catch { return null; }
}

const pngDataURL = value => typeof value === 'string' && value.length <= 1_500_000
  && /^data:image\/png;base64,[A-Za-z0-9+/=\r\n]+$/.test(value) ? value : null;
const QR_POLL_TIMEOUT = 32_000;

function netEaseVerificationPanel(flow, verificationUrl, mobile, connected) {
  const canQuery = verificationUrl && !flow.captchaId;
  const checking = canQuery && flow.checkingVerification;
  const detail = flow.captchaId ? flow.verificationMessage || '请使用网易云官方组件完成人工安全验证。'
    : !canQuery ? (mobile ? '网易云限制了本次扫码授权，目前没有可用的官方验证入口。' : '网易云没有提供可用的官方验证入口。')
    : checking ? '正在向网易云查询登录状态…'
    : flow.verificationPending && !flow.error ? '网易云尚未确认本次登录。'
    : '网易云要求额外安全验证。';
  const hint = flow.captchaId ? '请在官方组件中完成验证，最终登录结果以平台确认为准。'
    : canQuery ? '在网易云官方页面完成验证后，回到当前同频标签页查询登录状态。'
    : connected ? '原账号仍已连接。取消本次连接后，可稍后重新扫码。'
    : '请取消本次连接，稍后再扫码。';
  return `<div class="pa-verification-panel">
    <p class="pa-card-placeholder" role="status">${escape(detail)}</p>
    ${flow.captchaId ? `<div class="pa-captcha-host" data-pa-captcha="netease"></div>
      <button class="pa-button" type="button" data-pa-action="challenge" data-pa-platform="netease" ${flow.challengeBusy ? 'disabled' : ''}>${flow.challengeBusy ? '正在等待你完成验证…' : '开始安全验证'}</button>` : ''}
    ${verificationUrl ? `<a class="pa-button pa-button-outline" href="${escape(verificationUrl)}" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">打开网易云安全验证</a>` : ''}
    <p class="pa-scan-hint">${hint}</p>
    ${flow.error ? `<p class="pa-card-error" role="status">${escape(flow.error)}</p>` : ''}
    ${canQuery ? `<button class="pa-button" type="button" data-pa-action="continue" data-pa-platform="netease"${checking ? ' aria-disabled="true" aria-busy="true"' : ''}>${checking ? '正在查询…' : '查询登录状态'}</button>` : ''}
    <button class="pa-text-button" type="button" data-pa-action="cancel" data-pa-platform="netease">取消连接</button>
  </div>`;
}

/** Login flow state is short-lived in memory and belongs to the current room session. */
export class PlatformAuthSession {
  constructor({ request = apiRequest, onConnected, onDisconnected, onError, deviceToken = null, challenge = null, browserConnect = requestNetEaseBrowserBridge, clock = Date.now,
    setTimer = (callback, delay) => setTimeout(callback, delay), clearTimer = id => clearTimeout(id), pollInterval = 2000 } = {}) {
    this.request = request;
    this.onConnected = onConnected;
    this.onDisconnected = onDisconnected;
    this.onError = onError;
    // Protocol-only tests may omit SDKs; the production modal always supplies them.
    this.deviceToken = deviceToken;
    this.challengeProvider = challenge;
    this.browserConnect = browserConnect;
    this.browserBridge = emptyBrowserBridge();
    this.clock = clock;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.pollInterval = pollInterval;
    this.listeners = new Set();
    this.accounts = Object.fromEntries(PLATFORMS.map(platform => [platform, { connected: false }]));
    this.support = Object.fromEntries(PLATFORMS.map(platform => [platform, false]));
    this.requiresBrowserContext = defaultBrowserContext();
    this.neteaseWebQR = false;
    this.flows = Object.fromEntries(PLATFORMS.map(platform => [platform, emptyFlow()]));
    this.runtime = Object.fromEntries(PLATFORMS.map(platform => [platform, { serial: 0, timer: null, expiryTimer: null, polling: null, pollController: null, failures: 0, interruptions: 0, rateLimits: 0, contextController: null, challengePending: false }]));
    this.pollingPaused = false;
    this.active = false;
    this.destroyed = false;
    this.loading = false;
    this.loadError = '';
    this.scope = 0;
  }

  getState() { return clone({ accounts: this.accounts, support: this.support, neteaseWebQR: this.neteaseWebQR, requiresBrowserContext: this.requiresBrowserContext, browserBridge: this.browserBridge, flows: this.flows, loading: this.loading, loadError: this.loadError }); }
  subscribe(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  emit() { if (!this.destroyed) for (const listener of this.listeners) listener(this.getState()); }
  valid(platform) { if (!PLATFORMS.includes(platform)) throw new Error('未知音乐平台。'); }

  cancelContext(platform) {
    this.runtime[platform].pollController?.abort();
    this.runtime[platform].contextController?.abort();
    this.runtime[platform].contextController = null;
    this.runtime[platform].challengePending = false;
  }

  needsDeviceContext(platform) {
    return platform === 'netease' && (this.flows.netease.webQR === true || this.requiresBrowserContext.netease !== false);
  }

  async requestBody(platform, body, signal) {
    if (!this.needsDeviceContext(platform) || !this.deviceToken) return body;
    const token = await this.deviceToken({ signal });
    signal?.throwIfAborted();
    if (!isDeviceToken(token)) throw Object.assign(new Error('网易云官方设备组件未返回有效结果，无法继续登录。'), { code: 'NETEASE_DEVICE_TOKEN_INVALID', status: 422, localSdkError: true });
    return { ...body, ydDeviceToken: token };
  }

  clearTimers(platform) {
    const runtime = this.runtime[platform];
    for (const name of ['timer', 'expiryTimer']) {
      if (runtime[name]) this.clearTimer(runtime[name]);
      runtime[name] = null;
    }
  }

  expireFlow(platform) {
    const browserFlowId = this.flows[platform].state === 'browser_waiting' ? this.flows[platform].flowId : null;
    this.clearTimers(platform);
    ++this.runtime[platform].serial;
    this.cancelContext(platform);
    this.flows[platform] = {
      ...this.flows[platform], state: 'expired', qrImage: null, qrUrl: null,
      verificationUrl: null, verificationMessage: '', captchaId: null, challengeBusy: false, error: '',
    };
    this.emit();
    if (browserFlowId) void this.cancelRemote(platform, browserFlowId);
  }

  scheduleVerificationExpiry(platform, serial) {
    const runtime = this.runtime[platform];
    if (!this.active || this.destroyed || runtime.serial !== serial || this.flows[platform].state !== 'verification_required') return;
    if (runtime.expiryTimer) this.clearTimer(runtime.expiryTimer);
    const remaining = Math.max(0, this.flows[platform].expiresAt - this.clock());
    runtime.expiryTimer = this.setTimer(() => {
      runtime.expiryTimer = null;
      if (!this.active || this.destroyed || runtime.serial !== serial || this.flows[platform].state !== 'verification_required') return;
      if (this.clock() >= this.flows[platform].expiresAt) this.expireFlow(platform);
      else this.scheduleVerificationExpiry(platform, serial);
    }, remaining);
  }

  async open() {
    if (this.destroyed) return;
    this.active = true;
    const scope = ++this.scope;
    const qqSerial = this.runtime.qq.serial;
    this.loading = true;
    this.loadError = '';
    // Only this opening's server response may opt out of legacy SDK context.
    this.requiresBrowserContext = defaultBrowserContext();
    this.neteaseWebQR = false;
    this.browserBridge = emptyBrowserBridge();
    if (this.flows.netease.state === 'browser_waiting') void this.cancel('netease');
    this.emit();
    try {
      const data = await this.request('/api/music-accounts');
      if (!this.active || this.destroyed || scope !== this.scope) return;
      for (const platform of PLATFORMS) {
        const account = data.accounts?.[platform];
        // A QQ poll can finish while a status read from reopening is pending.
        if (platform !== 'qq' || this.runtime.qq.serial === qqSerial) {
          this.accounts[platform] = account?.connected === true
            ? connectedAccount(platform, account)
            : { connected: false };
        }
        this.support[platform] = data.support?.[platform] === true;
        if (platform === 'kugou' && !this.support.kugou) continue;
        const required = data.requiresBrowserContext?.[platform];
        this.requiresBrowserContext[platform] = typeof required === 'boolean' ? required : platform === 'netease';
      }
      this.neteaseWebQR = data.neteaseWebQR === true && this.support.netease
        && typeof this.deviceToken === 'function' && !usesNativeMusicConnector();
      const bridge = data.browserBridge?.netease;
      if (bridge?.available === true && bridgeId(bridge.extensionId) && bridgeKey(bridge.keyId)) this.browserBridge = { netease: { available: true, extensionId: bridge.extensionId, keyId: bridge.keyId } };
    } catch (error) {
      if (!this.active || this.destroyed || scope !== this.scope) return;
      this.loadError = error?.message || '暂时无法读取音乐账号，请重试。';
      this.onError?.(error);
    } finally {
      if (this.active && !this.destroyed && scope === this.scope) { this.loading = false; this.emit(); }
    }
  }

  async cancel(platform) {
    this.valid(platform);
    const runtime = this.runtime[platform];
    ++runtime.serial;
    this.cancelContext(platform);
    runtime.failures = 0;
    runtime.interruptions = 0;
    runtime.rateLimits = 0;
    this.clearTimers(platform);
    const flowId = this.flows[platform].flowId;
    this.flows[platform] = emptyFlow();
    this.emit();
    if (flowId) await this.cancelRemote(platform, flowId);
  }

  async cancelRemote(platform, flowId) {
    try { await this.request(`/api/music-accounts/${platform}/cancel`, { method: 'POST', body: { flowId } }); }
    catch { /* Expired/logged-out flows are already unusable. The server also enforces its own TTL. */ }
  }

  async connectBrowser(platform = 'netease') {
    this.valid(platform);
    const offered = this.browserBridge.netease;
    if (platform !== 'netease' || !this.active || this.destroyed || this.loading || this.accounts.netease.connected || offered.available !== true) return;
    const scope = this.scope;
    const runtime = this.runtime.netease;
    const canceling = this.cancel(platform);
    const canceledSerial = runtime.serial;
    await canceling;
    if (!this.active || this.destroyed || scope !== this.scope || runtime.serial !== canceledSerial) return;
    const serial = ++runtime.serial;
    const controller = new AbortController();
    runtime.contextController = controller;
    const current = () => this.active && !this.destroyed && scope === this.scope && serial === runtime.serial;
    this.flows.netease = { ...emptyFlow(), state: 'browser_waiting' };
    this.emit();
    let flowId = null;
    try {
      const capability = await this.request('/api/music-accounts/netease/browser-bridge/start', { method: 'POST', body: {}, signal: controller.signal });
      flowId = typeof capability?.flowId === 'string' && capability.flowId.length > 0 && capability.flowId.length <= 240 ? capability.flowId : null;
      if (!current()) { if (flowId) await this.cancelRemote(platform, flowId); return; }
      if (!flowId || capability.extensionId !== offered.extensionId || capability.keyId !== offered.keyId
        || typeof capability.nonce !== 'string' || !/^[A-Za-z0-9_-]{16,512}$/.test(capability.nonce)
        || !Number.isFinite(capability.expiresAt) || capability.expiresAt <= this.clock()) throw bridgeError();
      const expiresAt = Math.min(capability.expiresAt, this.clock() + 120000);
      this.flows.netease = { ...emptyFlow(), state: 'browser_waiting', flowId, expiresAt };
      runtime.expiryTimer = this.setTimer(() => { if (current()) this.expireFlow(platform); }, Math.max(0, expiresAt - this.clock()));
      this.emit();
      const response = await waitForBrowserBridge(this.browserConnect(offered.extensionId, {
        type: 'TONGPIN_NETEASE_CONNECT', version: 1, flowId, nonce: capability.nonce, expiresAt, keyId: capability.keyId,
      }, { signal: controller.signal, timeoutMs: Math.max(1, expiresAt - this.clock()) }), controller.signal);
      if (!current()) return;
      if (this.clock() >= expiresAt) { this.expireFlow(platform); return; }
      const knownFailure = Object.hasOwn(BRIDGE_FAILURE_CODES, response?.error?.code) ? BRIDGE_FAILURE_CODES[response.error.code] : null;
      if (knownFailure) throw bridgeError(knownFailure);
      if (!response?.envelope || typeof response.envelope !== 'object' || Array.isArray(response.envelope)) throw bridgeError();
      const result = await this.request('/api/music-accounts/netease/browser-bridge/complete', { method: 'POST', body: { flowId, envelope: response.envelope }, signal: controller.signal });
      if (!current()) return;
      if (this.clock() >= expiresAt) { this.expireFlow(platform); return; }
      if (result?.state !== 'authorized') throw bridgeError();
      this.clearTimers(platform);
      ++runtime.serial;
      this.cancelContext(platform);
      this.accounts.netease = { connected: true, nickname: typeof result.nickname === 'string' ? result.nickname.slice(0, 80) : '' };
      this.flows.netease = { ...emptyFlow(), state: 'authorized' };
      this.emit();
      try { await this.onConnected?.(platform); } catch (error) { this.onError?.(error); }
    } catch (error) {
      if (!current()) return;
      this.clearTimers(platform);
      ++runtime.serial;
      this.cancelContext(platform);
      this.flows.netease = { ...emptyFlow(), state: 'error', error: bridgeError(Object.hasOwn(BRIDGE_MESSAGES, error?.code) ? error.code : undefined).message };
      this.emit();
      if (flowId) await this.cancelRemote(platform, flowId);
      if (error?.status === 401) this.onError?.(Object.assign(new Error('同频登录已过期，请重新登录。'), { code: 'UNAUTHORIZED', status: 401 }));
    }
  }

  async start(platform, { reconnect = false, standardScan = false } = {}) {
    this.valid(platform);
    const renewing = reconnect && reconnectable(platform);
    if (!this.active || this.destroyed || this.loading || (this.accounts[platform].connected && !renewing)) return;
    if (!this.support[platform]) {
      this.flows[platform] = { ...emptyFlow(), state: 'unavailable', error: '当前无法连接' };
      this.emit();
      return;
    }
    const runtime = this.runtime[platform];
    const scope = this.scope;
    const canceling = this.cancel(platform);
    const canceledSerial = runtime.serial;
    await canceling;
    if (!this.active || this.destroyed || scope !== this.scope || runtime.serial !== canceledSerial) return;
    const webQR = platform === 'netease' && this.neteaseWebQR && !standardScan;
    const serial = ++runtime.serial;
    runtime.contextController = new AbortController();
    this.flows[platform] = { ...emptyFlow(), state: 'starting', webQR };
    this.emit();
    try {
      const body = await this.requestBody(platform, webQR ? { webQR: true } : {}, runtime.contextController.signal);
      if (!this.active || this.destroyed || serial !== runtime.serial || scope !== this.scope) return;
      const result = await this.request(`/api/music-accounts/${platform}/login`, { method: 'POST', body });
      if (!this.active || this.destroyed || serial !== runtime.serial || scope !== this.scope) {
        if (typeof result.flowId === 'string') await this.cancelRemote(platform, result.flowId);
        return;
      }
      const flowId = typeof result.flowId === 'string' && result.flowId.length <= 240 ? result.flowId : null;
      const qrUrl = officialLoginURL(platform, result.qrUrl);
      const qrImage = platform === 'kugou' ? null : pngDataURL(result.qrImage);
      const expiresAt = typeof result.expiresAt === 'number' ? result.expiresAt : Date.parse(result.expiresAt);
      if (!flowId || (!qrUrl && !qrImage) || !Number.isFinite(expiresAt)) {
        if (flowId) await this.cancelRemote(platform, flowId);
        throw new Error('平台暂时没有返回可用的登录二维码，请重试。');
      }
      this.flows[platform] = { ...emptyFlow(), state: 'waiting', webQR, flowId, qrUrl, qrImage, expiresAt };
      if (expiresAt > this.clock()) { this.emit(); this.schedule(platform, serial); }
      else this.expireFlow(platform);
    } catch (error) {
      if (!this.active || this.destroyed || serial !== runtime.serial || scope !== this.scope) return;
      const orphanFlowId = this.flows[platform].flowId;
      this.flows[platform] = { ...emptyFlow(), state: 'error', error: error?.message || '暂时无法生成二维码，请重试。' };
      this.emit();
      if (orphanFlowId) await this.cancelRemote(platform, orphanFlowId);
      if (error?.status === 401) this.onError?.(error);
    }
  }

  setPollingPaused(paused, onlyPlatform) {
    this.pollingPaused = paused;
    if (!this.active || this.destroyed) return;
    for (const platform of onlyPlatform ? [onlyPlatform] : PLATFORMS) {
      const runtime = this.runtime[platform];
      if (paused) {
        if (runtime.timer) this.clearTimer(runtime.timer);
        runtime.timer = null;
      } else if (['waiting', 'scanned'].includes(this.flows[platform].state) && runtime.polling !== runtime.serial) {
        this.schedule(platform, runtime.serial, 0);
      }
    }
  }

  schedule(platform, serial, delay = this.pollInterval) {
    const runtime = this.runtime[platform];
    if (!this.active || this.destroyed || this.pollingPaused || serial !== runtime.serial || this.flows[platform].state === 'verification_required') return;
    if (runtime.timer) this.clearTimer(runtime.timer);
    const expiresAt = this.flows[platform].expiresAt;
    const remaining = Number.isFinite(expiresAt) && expiresAt > 0 ? Math.max(0, expiresAt - this.clock()) : delay;
    runtime.timer = this.setTimer(() => { runtime.timer = null; this.poll(platform); }, Math.min(delay, remaining));
  }

  async stopFlow(platform, flowId, message, expired = false) {
    const runtime = this.runtime[platform];
    this.clearTimers(platform);
    ++runtime.serial;
    this.cancelContext(platform);
    this.flows[platform] = { ...emptyFlow(), state: expired ? 'expired' : 'error', error: message };
    this.emit();
    await this.cancelRemote(platform, flowId);
  }

  async poll(platform, { secureCaptcha, qrOnly = false } = {}) {
    this.valid(platform);
    const runtime = this.runtime[platform];
    const flow = this.flows[platform];
    if (!this.active || this.destroyed || runtime.polling === runtime.serial || !flow.flowId || !['waiting', 'scanned', 'verification_required'].includes(flow.state)) return false;
    if (qrOnly && flow.state === 'verification_required') return false;
    if (this.clock() >= flow.expiresAt) {
      this.expireFlow(platform);
      return;
    }
    const serial = runtime.serial;
    const scope = this.scope;
    // QQ confirmation belongs to this login attempt even across panel closes
    // and reopens. Cancellation and logout invalidate the attempt serial.
    const current = () => this.active && !this.destroyed && serial === runtime.serial && (platform === 'qq' || scope === this.scope);
    runtime.polling = serial;
    // A manual check must stay distinguishable from a new scan and from
    // confirmation. Preserve the original expiry and the single active poll.
    const manual = flow.state === 'verification_required' && Boolean(flow.verificationUrl) && !flow.captchaId;
    const checking = manual ? { ...flow, checkingVerification: true, error: '' } : null;
    let pollController;
    let pollDeadline;
    try {
      if (checking) {
        this.flows[platform] = checking;
        this.emit();
        if (!current()) return;
      }
      if (platform === 'netease' && !this.needsDeviceContext(platform) && secureCaptcha !== undefined) throw Object.assign(new Error('本次登录不支持网页安全验证，请在平台提供的官方页面操作。'), { code: 'NETEASE_CAPTCHA_NOT_SUPPORTED', status: 422, localSdkError: true });
      if (secureCaptcha !== undefined && !isCaptchaValidate(secureCaptcha)) throw Object.assign(new Error('官方安全验证结果无效，请重新验证。'), { code: 'NETEASE_CAPTCHA_VALIDATE_INVALID', status: 422, localSdkError: true });
      const body = await this.requestBody(platform, { flowId: flow.flowId, ...(secureCaptcha === undefined ? {} : { secureCaptcha }) }, runtime.contextController?.signal);
      if (!current()) return;
      pollController = new AbortController();
      runtime.pollController = pollController;
      pollDeadline = this.setTimer(() => pollController.abort(), QR_POLL_TIMEOUT);
      const result = await this.request(`/api/music-accounts/${platform}/poll`, { method: 'POST', body, signal: pollController.signal });
      if (!current()) return;
      if (['waiting', 'scanned', 'authorized', 'expired', 'verification_required'].includes(result.state)) {
        runtime.failures = 0;
        runtime.interruptions = 0;
        runtime.rateLimits = 0;
      }
      if (result.state === 'authorized') {
        this.clearTimers(platform);
        ++runtime.serial;
        this.cancelContext(platform);
        this.accounts[platform] = connectedAccount(platform, result);
        this.flows[platform] = { ...emptyFlow(), state: 'authorized' };
        this.emit();
        try { await this.onConnected?.(platform); }
        catch (error) { this.onError?.(error); }
        return;
      }
      if (result.state === 'expired') {
        this.expireFlow(platform);
        return;
      }
      if (result.state === 'verification_required') {
        this.clearTimers(platform);
        this.flows[platform] = {
          ...flow, state: 'verification_required', error: '',
          verificationUrl: officialVerificationURL(platform, result.verificationUrl),
          verificationPending: manual,
          verificationMessage: typeof result.message === 'string' ? result.message.slice(0, 400) : '网易云要求先完成人工安全验证，请在官方页面操作后再继续查询。',
          captchaId: this.needsDeviceContext(platform) && typeof result.captchaId === 'string' && /^[a-f0-9]{32}$/i.test(result.captchaId) ? result.captchaId : null,
          challengeBusy: false,
        };
        this.emit();
        this.scheduleVerificationExpiry(platform, serial);
        return;
      }
      if (!['waiting', 'scanned'].includes(result.state)) throw new Error('登录状态暂不可用，请重新获取二维码。');
      if (runtime.expiryTimer) this.clearTimer(runtime.expiryTimer);
      runtime.expiryTimer = null;
      this.flows[platform] = { ...flow, state: result.state, error: '', verificationUrl: null, verificationMessage: '', captchaId: null, challengeBusy: false };
      if (result.state !== flow.state || flow.error) this.emit();
      this.schedule(platform, serial);
    } catch (error) {
      if (!current()) return;
      if (error?.status === 401) { this.onError?.(error); return; }
      const interrupted = error?.code === 'NETWORK_ERROR' || error?.name === 'AbortError';
      const publicMessage = interrupted ? '暂时查不到扫码状态。' : error?.message || '登录服务暂时不可用。';
      if (flow.state === 'verification_required' && error?.localSdkError === true) {
        this.flows[platform] = { ...flow, error: publicMessage };
        if (flow.error !== publicMessage) this.emit();
        return;
      }
      // Older servers can report credential/authorization failures as HTTP 502.
      // The semantic error code takes priority over that transport status.
      if (TERMINAL_LOGIN_CODES.has(error?.code) || [400, 403, 404, 409, 422].includes(error?.status)) {
        await this.stopFlow(platform, flow.flowId, publicMessage, error.status === 404);
        return;
      }
      const rateLimited = error?.status === 429;
      const manualVerification = flow.state === 'verification_required';
      if (interrupted) {
        runtime.failures = 0;
        ++runtime.interruptions;
      } else if (rateLimited) ++runtime.rateLimits;
      else ++runtime.failures;
      if (!manualVerification && !rateLimited && !interrupted && runtime.failures >= 3) {
        await this.stopFlow(platform, flow.flowId, `${publicMessage}（多次重试仍未恢复，请重新获取二维码。）`);
        return;
      }
      const message = `${publicMessage}${manualVerification ? '（可稍后手动继续查询）' : '（稍后自动重试）'}`;
      this.flows[platform] = { ...flow, error: message };
      if (checking || flow.error !== message) this.emit();
      if (!manualVerification) {
        const step = interrupted ? runtime.interruptions : rateLimited ? runtime.rateLimits : runtime.failures;
        this.schedule(platform, serial, Math.min(8000, this.pollInterval * 2 ** Math.min(Math.max(0, step - 1), 2)));
      }
    } finally {
      if (pollDeadline !== undefined) this.clearTimer(pollDeadline);
      if (runtime.pollController === pollController) runtime.pollController = null;
      if (runtime.polling === serial) runtime.polling = null;
      if (checking && this.flows[platform] === checking) {
        this.flows[platform] = flow;
        if (current()) this.emit();
      }
    }
  }

  async beginChallenge(platform, { getElement } = {}) {
    this.valid(platform);
    const runtime = this.runtime[platform];
    const flow = this.flows[platform];
    if (!this.active || this.destroyed || runtime.challengePending || runtime.polling === runtime.serial || flow.state !== 'verification_required') return;
    if (this.clock() >= flow.expiresAt) { this.expireFlow(platform); return; }
    if (!this.needsDeviceContext(platform) || !flow.captchaId || typeof this.challengeProvider !== 'function') {
      this.flows[platform] = { ...flow, error: '平台暂未提供可用的官方验证组件，请重新连接。' };
      this.emit();
      return;
    }
    const serial = runtime.serial;
    const scope = this.scope;
    runtime.challengePending = true;
    this.flows[platform] = { ...flow, challengeBusy: true, error: '' };
    this.emit();
    try {
      const validate = await this.challengeProvider({ captchaId: flow.captchaId, signal: runtime.contextController?.signal, element: getElement?.() });
      if (!this.active || this.destroyed || serial !== runtime.serial || scope !== this.scope || this.flows[platform].flowId !== flow.flowId) return;
      if (!isCaptchaValidate(validate)) throw new Error('官方安全验证未返回有效结果，请重新验证。');
      // The one-time result exists only in this call and is never stored in public state.
      await this.poll(platform, { secureCaptcha: validate });
    } catch (error) {
      if (!this.active || this.destroyed || serial !== runtime.serial || scope !== this.scope || error?.name === 'AbortError') return;
      this.flows[platform] = { ...this.flows[platform], error: error?.message || '安全验证未完成，可以重新开始。' };
      this.emit();
    } finally {
      if (serial === runtime.serial) {
        runtime.challengePending = false;
        if (this.flows[platform].state === 'verification_required') { this.flows[platform] = { ...this.flows[platform], challengeBusy: false }; this.emit(); }
      }
    }
  }

  async disconnect(platform) {
    this.valid(platform);
    if (!this.active || this.destroyed) return;
    await this.cancel(platform);
    if (!this.active || this.destroyed) return;
    const scope = this.scope;
    this.flows[platform] = { ...emptyFlow(), state: 'disconnecting' };
    this.emit();
    try {
      await this.request(`/api/music-accounts/${platform}`, { method: 'DELETE', body: {} });
      if (this.destroyed) return;
      if (this.active && scope === this.scope) {
        this.accounts[platform] = { connected: false };
        this.flows[platform] = emptyFlow();
        this.emit();
      }
      // Closing the modal must not leave a previously authorized audio URL alive after disconnect.
      try { await this.onDisconnected?.(platform); }
      catch (error) { this.onError?.(error); }
    } catch (error) {
      if (!this.active || this.destroyed || scope !== this.scope) return;
      this.flows[platform] = { ...emptyFlow(), state: 'error', error: error?.message || '暂时无法断开连接，请重试。' };
      this.emit();
      if (error?.status === 401) this.onError?.(error);
    }
  }

  async close({ preserveQQPoll = false } = {}) {
    const keepQQ = preserveQQPoll && !this.destroyed && ['waiting', 'scanned'].includes(this.flows.qq.state);
    this.active = keepQQ;
    this.loading = false;
    this.requiresBrowserContext = defaultBrowserContext();
    this.neteaseWebQR = false;
    this.browserBridge = emptyBrowserBridge();
    ++this.scope;
    await Promise.allSettled(PLATFORMS.filter(platform => platform !== 'qq' || !keepQQ).map(platform => this.cancel(platform)));
  }

  async destroy() {
    this.destroyed = true;
    await this.close();
    this.listeners.clear();
  }
}

/** Native modal presentation. It never receives or persists platform cookies. */
export class PlatformAuth {
  constructor({ onConnected, onDisconnected, onRecommendationAuthorization, onKugouLibrary, onError, appleMusic, request = apiRequest, qrEncoder, deviceToken = getNetEaseDeviceToken, challenge = runNetEaseChallenge, browserConnect = requestNetEaseBrowserBridge } = {}) {
    this.appleMusic = appleMusic;
    this.applePending = '';
    this.appleError = '';
    this.appleConfigMissing = false;
    this.unsubscribeApple = appleMusic?.subscribe(() => {
      if (this.dialog.open) this.render(this.manager.getState());
    });
    this.qrEncoder = qrEncoder;
    this.manager = new PlatformAuthSession({
      request, onConnected, onDisconnected, onError, deviceToken, challenge, browserConnect,
    });
    this.request = request;
    this.onRecommendationAuthorization = onRecommendationAuthorization;
    this.onKugouLibrary = onKugouLibrary;
    this.qqRecommendation = null;
    this.qqRecommendationLoading = false;
    this.qqRecommendationMutation = false;
    this.qrCache = new Map();
    this.qrGeneration = 0;
    this.ignoreCloseEvents = 0;
    this.challengePresentation = null;
    this.destroyed = false;
    this.dialog = document.createElement('dialog');
    this.dialog.className = 'platform-auth-dialog';
    this.dialog.setAttribute('aria-labelledby', 'platform-auth-title');
    this.dialog.innerHTML = '<div class="pa-header"><div><span class="pa-eyebrow">在这里，连接你的音乐</span><h2 id="platform-auth-title">音乐账号</h2></div><button class="pa-icon-button" type="button" data-pa-action="close" aria-label="关闭音乐账号"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg></button></div><div class="pa-scroll"><div class="pa-content"></div></div>';
    // Keep the glass pane on the dialog. Only its contents should scroll.
    this.scroll = this.dialog.querySelector('.pa-scroll');
    this.qqRecommendationPanel = document.createElement('section');
    this.qqRecommendationPanel.className = 'pa-qq-recommendation';
    this.qqRecommendationPanel.hidden = !this.onRecommendationAuthorization;
    this.qqRecommendationPanel.setAttribute('aria-labelledby', 'pa-qq-recommendation-title');
    this.scroll.append(this.qqRecommendationPanel);
    document.body.append(this.dialog);
    this.onClick = event => this.handleClick(event);
    this.onRecommendationSubmit = event => {
      if (!event.target.matches('[data-pa-qq-recommendation-form]')) return;
      event.preventDefault();
      const field = event.target.elements.apiKey;
      const apiKey = field.value.trim();
      field.value = '';
      if (!/^qmk-[A-Za-z0-9_-]{1,252}$/.test(apiKey)) {
        this.renderQQRecommendation('请输入从 QQ 音乐获取的 API Key。');
        this.qqRecommendationPanel.querySelector('input')?.focus();
        return;
      }
      void this.changeQQRecommendation('POST', apiKey);
    };
    this.onPageAvailability = () => this.manager.setPollingPaused(document.hidden);
    this.onNetEaseFocus = () => { if (isMobileMusicWeb() && !document.hidden) this.manager.setPollingPaused(false, 'netease'); };
    document.addEventListener('visibilitychange', this.onPageAvailability);
    window.addEventListener('pageshow', this.onPageAvailability);
    window.addEventListener('online', this.onPageAvailability);
    window.addEventListener('focus', this.onNetEaseFocus);
    this.onImageError = event => {
      const image = event.target;
      if (image?.classList?.contains('pa-kugou-avatar')) { image.remove(); return; }
      const frame = image?.tagName === 'IMG' ? image.closest('[data-pa-qr]') : null;
      if (frame) frame.textContent = '二维码无法显示，请取消后重新获取。';
    };
    this.onClose = () => {
      if(this.ignoreCloseEvents){--this.ignoreCloseEvents;return;}
      ++this.qrGeneration;
      this.qrCache.clear();
      this.qqRecommendationPanel.querySelector('form')?.reset();
      this.manager.close({ preserveQQPoll: true });
      const afterClose = this.afterClose;
      this.afterClose = null;
      this.preferredPlatform = null;
      afterClose?.();
    };
    this.dialog.addEventListener('click', this.onClick);
    this.dialog.addEventListener('submit', this.onRecommendationSubmit);
    this.dialog.addEventListener('error', this.onImageError, true);
    this.dialog.addEventListener('close', this.onClose);
    this.unsubscribe = this.manager.subscribe(state => this.render(state));
    this.render(this.manager.getState());
  }

  async open({ preferredPlatform, afterClose } = {}) {
    if (this.destroyed) return;
    this.preferredPlatform = preferredPlatform;
    this.afterClose = afterClose;
    this.onPageAvailability();
    if (!this.dialog.open) {
      const mobile = this.dialog.ownerDocument.body.classList.contains('compact-music-ui');
      openSlidingDialog(this.dialog, mobile ? 'bottom' : 'up');
      this.scroll.scrollTop = 0;
    }
    if (this.onRecommendationAuthorization) void this.loadQQRecommendation();
    if (this.appleMusic) void this.updateApple('prepare');
    await this.manager.open();
  }

  async updateApple(action) {
    if (!this.appleMusic || this.destroyed || this.applePending) return;
    this.appleError = '';
    this.applePending = action;
    this.appleConfigMissing = false;
    this.render(this.manager.getState());
    try {
      await this.appleMusic[action]();
    } catch (error) {
      this.appleConfigMissing = ['APPLE_MUSIC_NOT_CONFIGURED', 'APPLE_MUSIC_CONFIG_INVALID'].includes(error.code);
      if (error.name !== 'AbortError') this.appleError = error.message || '连接失败，请稍后再试。';
    } finally {
      this.applePending = '';
      if (!this.destroyed && this.dialog.open) this.render(this.manager.getState());
    }
  }

  appleCard() {
    const connected = this.appleMusic.isAuthorized;
    const pending = { prepare: '正在连接…', authorize: '等待 Apple 授权…', unauthorize: '正在断开…' };
    const label = pending[this.applePending] || (connected ? '断开连接' : '登录 Apple Music');
    const detail = connected ? '本机已连接' : this.appleConfigMissing ? '暂未启用' : '未连接';
    return `<section class="pa-card pa-card-apple">
      <div class="pa-card-header"><span class="pa-platform-mark" aria-hidden="true">♫</span>
        <div><h3 tabindex="-1" data-pa-focus-platform="apple">Apple Music</h3>
          <span class="pa-connection${connected ? ' pa-connected' : ''}">${detail}</span></div>
      </div>
      <p class="pa-card-placeholder">通过 Apple 授权，在本机用自己的订阅听整首。房间成员各自选源。</p>
      <button type="button" class="pa-button${connected ? ' pa-button-outline' : ''}" data-pa-action="apple" data-pa-platform="apple" ${this.applePending || (this.appleConfigMissing && !connected) ? 'disabled' : ''}>${label}</button>
      ${this.appleError ? `<p class="pa-card-error" role="alert">${escape(this.appleError)}</p>` : ''}
    </section>`;
  }

  qqRecommendationStatus() {
    const state = this.qqRecommendation;
    if (!state || this.qqRecommendationLoading) return '正在读取…';
    if (state.status === 'unavailable') return state.authorized ? '已授权，暂时不可用' : '暂时无法读取';
    if (state.authorized) return '已授权';
    return state.credentialStored ? '需重新授权' : '未授权';
  }

  renderQQRecommendation(message = '') {
    const panel = this.qqRecommendationPanel;
    if (!this.onRecommendationAuthorization) {
      panel.hidden = true;
      return;
    }
    const state = this.qqRecommendation;
    const loading = !state || this.qqRecommendationLoading;
    const mutating = this.qqRecommendationMutation;
    const authorized = state?.authorized === true;
    const stored = state?.credentialStored === true;
    const summary = this.dialog.querySelector('[data-pa-qq-recommendation-status]');
    if (summary) {
      summary.textContent = `每日 30 首 · ${this.qqRecommendationStatus()}`;
      summary.classList.toggle('pa-connected', authorized && !loading);
    }
    const url = qqRecommendationAuthorizationURL(state?.authorizationUrl)
      || (state?.status === 'authorization-required' ? QQ_RECOMMENDATION_AUTHORIZATION_URL : null);
    const inApp = document.documentElement.hasAttribute('data-tongpin-android') || document.documentElement.hasAttribute('data-tongpin-ios');
    const link = url ? `<a href="${escape(url)}"${inApp ? '' : ' target="_blank" rel="noopener noreferrer"'} referrerpolicy="no-referrer">前往 QQ 音乐获取 API Key</a>` : '';
    const explanation = '播放账号用 QQ 扫码连接。每日 30 首需要单独通过 API Key 授权。';
    const form = `<form data-pa-qq-recommendation-form method="post" autocomplete="off">
      <label for="pa-qq-recommendation-key">QQ 音乐 API Key</label>
      <div class="pa-qq-recommendation-fields">
        <input id="pa-qq-recommendation-key" name="apiKey" type="password" maxlength="256"
          placeholder="qmk-…" autocomplete="off" spellcheck="false" autocapitalize="none" required ${mutating ? 'disabled' : ''}>
        <button type="submit" class="pa-button" ${mutating ? 'disabled' : ''}>${mutating ? '正在连接…' : '连接'}</button>
      </div>
    </form>`;
    const disconnect = stored ? `<button type="button" class="pa-button pa-button-outline" data-pa-action="recommendation-disconnect"
      ${mutating ? 'disabled' : ''}>${mutating ? '正在处理…' : '断开推荐授权'}</button>` : '';
    const status = loading ? '<p class="pa-scan-hint" role="status">正在读取推荐授权…</p>'
      : state.status === 'unavailable' && !stored && !url ? '<p class="pa-scan-hint" role="status">暂时无法读取推荐授权。</p><button type="button" class="pa-button pa-button-outline" data-pa-action="recommendation-refresh">重试</button>'
        : authorized ? `<p class="pa-account-name" role="status">${this.qqRecommendationStatus()}</p>${disconnect}`
          : `<p class="pa-scan-hint">${explanation} ${link}</p>${form}${disconnect}`;
    panel.innerHTML = `<h3 id="pa-qq-recommendation-title" tabindex="-1">QQ 音乐 · 每日 30 首授权</h3>${status}
      ${message ? `<p class="pa-card-error" role="status">${escape(message)}</p>` : ''}`;
  }

  async loadQQRecommendation() {
    if (this.destroyed || this.qqRecommendationLoading || this.qqRecommendationMutation) return;
    const panel = this.qqRecommendationPanel;
    const retryFocused = panel.querySelector('[data-pa-action="recommendation-refresh"]') === document.activeElement;
    this.qqRecommendationLoading = true;
    this.renderQQRecommendation();
    const loadingFocus = retryFocused ? panel.querySelector('h3') : null;
    loadingFocus?.focus({ preventScroll: true });
    try {
      this.qqRecommendation = await this.recommendationRequest(QQ_RECOMMENDATION_PATH);
      if (!this.destroyed) this.onRecommendationAuthorization?.(this.qqRecommendation);
    } catch {
      this.qqRecommendation = { status: 'unavailable' };
    } finally {
      this.qqRecommendationLoading = false;
      if (!this.destroyed) {
        const restoreFocus = this.dialog.open && document.activeElement === loadingFocus;
        this.renderQQRecommendation();
        if (restoreFocus) (panel.querySelector('[data-pa-action="recommendation-refresh"], input') || panel.querySelector('h3'))?.focus({ preventScroll: true });
      }
    }
  }

  async recommendationRequest(path, options) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12_000);
    try { return await this.request(path, { ...options, signal: controller.signal }); }
    finally { clearTimeout(timeout); }
  }

  async changeQQRecommendation(method, apiKey) {
    if (this.qqRecommendationMutation || this.destroyed) return;
    this.qqRecommendationMutation = true;
    this.renderQQRecommendation();
    let message;
    try {
      const result = await this.recommendationRequest(QQ_RECOMMENDATION_CREDENTIAL_PATH, {
        method,
        body: method === 'POST' ? { apiKey } : {},
      });
      if (this.destroyed) return;
      this.qqRecommendation = method === 'POST' ? result : {
        status: 'authorization-required', authorizationUrl: this.qqRecommendation?.authorizationUrl,
      };
      this.onRecommendationAuthorization?.(this.qqRecommendation);
    } catch (error) {
      message = method === 'DELETE' ? '暂时无法断开授权，请重试。'
        : [400, 403, 422].includes(error?.status) ? 'QQ 音乐未接受这枚 API Key。请检查后重新填写。'
          : '暂时无法连接 QQ 音乐，请重试。';
    } finally {
      this.qqRecommendationMutation = false;
      if (!this.destroyed) {
        this.renderQQRecommendation(message);
        if (this.dialog.open) (message && this.qqRecommendationPanel.querySelector('input')
          || this.qqRecommendationPanel.querySelector('h3'))?.focus({ preventScroll: true });
      }
    }
  }

  async encode(url) {
    if (this.qrEncoder) return this.qrEncoder(url, { width: 256, margin: 2, errorCorrectionLevel: 'M' });
    const module = await import('./vendor/qrcode.js');
    const toDataURL = module.toDataURL || module.default?.toDataURL;
    if (typeof toDataURL !== 'function') throw new Error('本地二维码组件暂不可用，请重试。');
    return toDataURL(url, { width: 256, margin: 2, errorCorrectionLevel: 'M' });
  }

  render(state) {
    if (this.destroyed) return;
    const content = this.dialog.querySelector('.pa-content');
    const previousCodes = new Set([...content.querySelectorAll('[data-pa-qr]')].map(node => node.dataset.paQr));
    const focus = content.contains(document.activeElement)
      ? document.activeElement.closest('[data-pa-action], [data-pa-focus-platform]')
      : null;
    const focusAction = focus?.dataset.paAction;
    const focusPlatform = focus?.dataset.paPlatform || focus?.dataset.paFocusPlatform;
    const listed = PLATFORMS.filter(id => id !== 'kugou' || state.support.kugou || state.accounts.kugou?.connected);
    const platforms = listed.includes(this.preferredPlatform)
      ? [this.preferredPlatform, ...listed.filter(id => id !== this.preferredPlatform)]
      : listed;
    const kugouHint = listed.includes('kugou') ? '，酷狗请用<span>酷狗音乐 App</span>' : '';
    content.innerHTML = `<p class="pa-intro">网易云请用<span>网易云音乐 App</span>，QQ 音乐请用<span>QQ App</span>，B 站请用<span>哔哩哔哩 App</span>${kugouHint}扫码，并在手机官方页面确认。</p><p class="pa-privacy">扫码登录信息由同频加密保存，退出同频后清除。Apple Music 授权由本机的 MusicKit 管理。</p>${state.loadError ? `<div class="pa-load-error" role="alert">${escape(state.loadError)}<button type="button" class="pa-text-button" data-pa-action="refresh">重试</button></div>` : ''}<div class="pa-cards">${platforms.map(platform => this.card(platform, state)).join('')}</div><p class="pa-footer">连接账号不会自动确认会员或最高音质，实际播放音质以平台返回为准。</p>`;
    if (this.appleMusic) {
      content.querySelector('.pa-cards').insertAdjacentHTML(this.preferredPlatform === 'apple' ? 'afterbegin' : 'beforeend', this.appleCard());
    }
    if (focus) {
      const available = [...content.querySelectorAll('[data-pa-action]:not(:disabled)')];
      const same = available.find(node => node.dataset.paAction === focusAction && node.dataset.paPlatform === focusPlatform);
      const replacement = focusPlatform && available.find(node => node.dataset.paPlatform === focusPlatform
        && ['start', 'reconnect', 'cancel'].includes(node.dataset.paAction));
      const heading = focusPlatform && content.querySelector(`[data-pa-focus-platform="${focusPlatform}"]`);
      (same || replacement || heading || this.dialog.querySelector('[data-pa-action="close"]'))?.focus({ preventScroll: true });
    }
    // Only reveal a newly opened code. Polls must not drag a reader back
    // after they have scrolled to the help text or another account.
    if (this.dialog.open) {
      const frame = [...content.querySelectorAll('[data-pa-qr]')].find(node => !previousCodes.has(node.dataset.paQr));
      if (frame) {
        const { top, bottom } = this.scroll.getBoundingClientRect();
        const bounds = frame.getBoundingClientRect();
        if (bounds.top < top || bounds.bottom > bottom) {
          this.scroll.scrollTop += bounds.top - top - Math.max(0, (bottom - top - bounds.height) / 2);
        }
      }
    }
    this.fillQRCodes(state);
  }

  card(platform, state) {
    const account = state.accounts[platform];
    const flow = state.flows[platform];
    const mobileNetEase = platform === 'netease' && isMobileMusicWeb();
    const scanning = ['waiting', 'scanned'].includes(flow.state);
    const verification = flow.state === 'verification_required';
    const browserWaiting = platform === 'netease' && flow.state === 'browser_waiting';
    const webOption = platform === 'netease' && state.neteaseWebQR === true;
    const browserAvailable = platform === 'netease' && state.browserBridge?.netease?.available === true && canOfferNetEaseConnector();
    const active = scanning || verification || browserWaiting;
    const supported = state.support[platform];
    const connected = account.connected;
    const verificationUrl = officialVerificationURL(platform, flow.verificationUrl);
    const label = state.loading ? '正在读取…' : connected ? '已连接' : browserWaiting ? '等待连接器确认' : !supported && !browserAvailable ? '当前无法连接' : verification ? (verificationUrl || flow.captchaId ? '需要网易云安全验证' : '本次登录受限') : flow.state === 'scanned' ? '已扫码，等待确认' : flow.state === 'waiting' ? '等待扫码' : flow.state === 'starting' ? '正在生成…' : flow.state === 'expired' ? '连接已过期' : '未连接';
    const qrImage = pngDataURL(flow.qrImage);
    const officialQRLabel = platform === 'netease' ? '打开官方扫码页面' : '在本机打开官方页面';
    const officialQRLink = !mobileNetEase && flow.qrUrl
      ? `<a href="${escape(flow.qrUrl)}" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">${officialQRLabel}</a>` : '';
    const scanHint = platform === 'netease'
      ? `${flow.webQR ? '无需扩展。' : ''}用另一台设备的网易云音乐 App 扫描此码并确认，再回到当前同频标签页。${officialQRLink ? `${officialQRLink}会显示同一次扫码请求。` : ''}`
      : `可用另一台设备扫码${officialQRLink ? `，或${officialQRLink}` : ''}。${platform === 'qq' ? '在 QQ 确认后，同频会继续查询连接状态。' : ''}`;
    const scanState = flow.state === 'scanned'
      ? (mobileNetEase ? '已扫码，请在网易云音乐 App 确认后返回' : '已扫码，请在手机官方页面确认')
      : `打开${SCANNERS[platform]}扫一扫`;
    const qr = scanning ? `<div class="pa-qr-panel"><div class="pa-qr-frame" data-pa-qr="${platform}">${qrImage ? `<img src="${qrImage}" width="216" height="216" alt="${NAMES[platform]}登录二维码"/>` : '<span class="pa-qr-placeholder">正在绘制二维码…</span>'}</div><p class="pa-qr-state" role="status">${scanState}</p>${flow.error ? `<p class="pa-card-error" role="status">${escape(flow.error)}</p>` : ''}<p class="pa-scan-hint">${scanHint}</p>${mobileNetEase ? '<button class="pa-button pa-button-outline" type="button" data-pa-action="poll-qr" data-pa-platform="netease">查询扫码状态</button><p class="pa-scan-hint" role="status" data-pa-poll-feedback></p>' : ''}<button class="pa-text-button" type="button" data-pa-action="cancel" data-pa-platform="${platform}">取消扫码</button></div>` : '';
    const verificationPanel = verification && platform === 'netease'
      ? netEaseVerificationPanel(flow, verificationUrl, mobileNetEase, connected) : '';
    let action = '';
    if (state.loading) action = '<div class="pa-card-placeholder">正在读取连接状态…</div>';
    else if (connected) {
      const reconnect = reconnectable(platform) && supported && !active && flow.state !== 'disconnecting'
        ? `<button type="button" class="pa-button pa-button-outline" data-pa-action="reconnect" data-pa-platform="${platform}" ${flow.state === 'starting' ? 'disabled' : ''}>${flow.state === 'starting' ? '正在生成二维码…' : '重新扫码连接'}</button>` : '';
      const avatar = platform === 'kugou' && account.avatar ? `<img class="pa-kugou-avatar" src="${escape(account.avatar)}" referrerpolicy="no-referrer" width="30" height="30" alt="">` : '';
      const library = platform === 'kugou' && this.onKugouLibrary && !active && !['starting', 'disconnecting'].includes(flow.state)
        ? '<button type="button" class="pa-button" data-pa-action="kugou-library" data-pa-platform="kugou">我的酷狗</button>' : '';
      action = `<p class="pa-account-name">${avatar}${escape(account.nickname || '已连接的音乐账号')}</p>${library}${reconnect}<button type="button" class="pa-button pa-button-outline" data-pa-action="disconnect" data-pa-platform="${platform}" ${flow.state === 'disconnecting' ? 'disabled' : ''}>${flow.state === 'disconnecting' ? '正在断开…' : '断开连接'}</button>`;
    }
    else if (!supported) action = '<p class="pa-card-placeholder">当前环境暂不能发起此平台登录。</p>';
    else if (!active) {
      const hint = flow.state === 'expired' ? '二维码已过期，请重新获取。'
        : webOption ? '用网易云音乐 App 扫码确认。如需验证，请按页面提示操作。' : '扫码后，在手机官方页面确认。';
      const button = flow.state === 'starting' ? '正在生成二维码…'
        : ['expired', 'error'].includes(flow.state) ? '重新获取二维码' : webOption ? '免插件扫码连接' : '扫码连接';
      action = `<p class="pa-card-placeholder">${hint}</p><button type="button" class="pa-button" data-pa-action="start" data-pa-platform="${platform}" ${flow.state === 'starting' ? 'disabled' : ''}>${button}</button>`;
    }
    if (webOption && !state.loading && !active && !['starting', 'disconnecting'].includes(flow.state)) {
      action += '<button class="pa-text-button pa-other-scan" type="button" data-pa-action="standard-scan" data-pa-platform="netease">改用普通扫码</button>';
    }
    const browserPanel = browserWaiting ? `<div class="pa-qr-panel"><p class="pa-card-placeholder" role="status">请在连接器中确认，并在网易云官网完成登录。确认后将验证账号连接。</p><button class="pa-text-button" type="button" data-pa-action="cancel" data-pa-platform="netease">取消连接</button></div>` : '';
    const browserAction = browserAvailable && !connected && !state.loading && !browserWaiting && !(webOption && (active || flow.state === 'starting')) ? `<div class="pa-browser-connect"><button class="pa-button pa-button-outline" type="button" data-pa-action="browser-connect" data-pa-platform="netease">用浏览器扩展连接</button><p class="pa-scan-hint">在电脑 Edge 或 Chrome <a href="${escape(appPath('/netease-browser-bridge.zip'))}" download>下载网易云扩展</a>并安装，再到网易云官网登录。扩展只连接当前同频会话。</p></div>` : '';
    const isQQ = platform === 'qq';
    const recommendation = isQQ && this.onRecommendationAuthorization ? `<span class="pa-connection pa-qq-recommendation-status${this.qqRecommendation?.authorized && !this.qqRecommendationLoading ? ' pa-connected' : ''}" data-pa-qq-recommendation-status>每日 30 首 · ${this.qqRecommendationStatus()}</span>` : '';
    const membership = platform === 'kugou' && connected && !state.loading
      ? account.member === true ? ' · 酷狗会员' : account.member === false ? ' · 非会员' : ' · 会员状态待确认' : '';
    return `<section class="pa-card pa-card-${platform}"><div class="pa-card-header"><span class="pa-platform-mark" aria-hidden="true">${{ netease: '云', qq: 'Q', bilibili: 'B', kugou: 'K' }[platform]}</span><div><h3 tabindex="-1" data-pa-focus-platform="${platform}">${NAMES[platform]}</h3><span class="pa-connection${connected ? ' pa-connected' : ''}">${isQQ ? '播放 · ' : ''}${label}${membership}</span>${recommendation}</div></div>${action}${qr}${verificationPanel}${browserPanel}${browserAction}${!active && flow.error ? `<p class="pa-card-error" role="alert">${escape(flow.error)}</p>` : ''}</section>`;
  }

  async fillQRCodes(state) {
    const generation = ++this.qrGeneration;
    const pending = PLATFORMS.filter(platform => {
      const flow = state.flows[platform];
      return ['waiting', 'scanned'].includes(flow?.state) && !flow.qrImage && flow.qrUrl;
    });
    for (const url of this.qrCache.keys()) {
      if (!pending.some(platform => state.flows[platform].qrUrl === url)) this.qrCache.delete(url);
    }
    for (const platform of pending) {
      const flow = state.flows[platform];
      try {
        const encoded = this.qrCache.get(flow.qrUrl) || await this.encode(flow.qrUrl);
        if (this.destroyed || generation !== this.qrGeneration || !this.dialog.open) return;
        if (!pngDataURL(encoded)) throw new Error('未能生成二维码，请重新获取。');
        this.qrCache.set(flow.qrUrl, encoded);
        const frame = this.dialog.querySelector(`[data-pa-qr="${platform}"]`);
        if (frame) { const image = document.createElement('img'); image.src = encoded; image.width = 216; image.height = 216; image.alt = `${NAMES[platform]}登录二维码`; frame.replaceChildren(image); }
      } catch (error) {
        if (this.destroyed || generation !== this.qrGeneration) return;
        const frame = this.dialog.querySelector(`[data-pa-qr="${platform}"]`);
        if (frame) frame.textContent = error?.message || '二维码暂不可用，请重试。';
      }
    }
  }

  handleClick(event) {
    const button = event.target.closest('[data-pa-action]');
    if (!button) {
      if (event.target === this.dialog) {
        const rect = this.dialog.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) {
          void dismissDialog(this.dialog);
        }
      }
      return;
    }
    event.stopPropagation();
    if (button.disabled || button.getAttribute?.('aria-disabled') === 'true') return;
    const { paAction: action, paPlatform: platform } = button.dataset;
    if (action === 'close') void dismissDialog(this.dialog);
    else if (action === 'kugou-library' && platform === 'kugou' && this.onKugouLibrary && this.manager.accounts.kugou.connected) {
      const previous = this.afterClose;
      this.afterClose = () => {
        previous?.();
        if (!this.destroyed && this.manager.accounts.kugou.connected) {
          Promise.resolve().then(() => this.onKugouLibrary()).catch(error => this.manager.onError?.(error));
        }
      };
      button.disabled = true;
      void dismissDialog(this.dialog);
    }
    else if (action === 'refresh') this.manager.open();
    else if (action === 'apple') void this.updateApple(this.appleMusic.isAuthorized ? 'unauthorize' : 'authorize');
    else if (action === 'recommendation-refresh') this.loadQQRecommendation();
    else if (action === 'recommendation-disconnect') this.changeQQRecommendation('DELETE');
    else if (action === 'start') this.manager.start(platform);
    else if (action === 'standard-scan' && platform === 'netease') this.manager.start(platform, { reconnect: true, standardScan: true });
    else if (action === 'reconnect') this.manager.start(platform, { reconnect: true });
    else if (action === 'browser-connect' && canOfferNetEaseConnector()) this.manager.connectBrowser(platform);
    else if (action === 'cancel') this.manager.cancel(platform);
    else if (action === 'poll-qr' && platform === 'netease' && isMobileMusicWeb()) this.queryNetEaseQR(button);
    else if (action === 'continue') this.manager.poll(platform);
    else if (action === 'challenge') this.manager.beginChallenge(platform, { getElement: () => { this.prepareChallengePresentation(); return this.dialog.querySelector(`[data-pa-captcha="${platform}"]`); } }).finally(() => this.restoreChallengePresentation());
    else if (action === 'disconnect') this.manager.disconnect(platform);
  }

  async queryNetEaseQR(button) {
    const feedback = button.parentElement.querySelector('[data-pa-poll-feedback]');
    button.disabled = true;
    feedback.textContent = '正在查询扫码状态…';
    try {
      const result = await this.manager.poll('netease', { qrOnly: true });
      if (!this.dialog.open || !button.isConnected) return;
      const flow = this.manager.getState().flows.netease;
      feedback.textContent = result === false ? '查询已在进行，状态会在这里更新。'
        : flow.error ? '暂时没有查到新的扫码状态。'
        : flow.state === 'scanned' ? '已扫码，正在等待网易云确认。' : '正在等待扫码。';
    } finally {
      button.disabled = false;
    }
  }

  prepareChallengePresentation() {
    if (this.destroyed || this.challengePresentation || !this.dialog.open) return;
    const document = this.dialog.ownerDocument;
    const app = document.querySelector('#app');
    const settings = document.querySelector('.ms-profile-dialog[open]:modal');
    this.challengePresentation = { app, inert: app?.inert, settings, style: this.dialog.getAttribute('style'), slide: this.dialog.dataset.dialogSlide };
    if (app) app.inert = true;
    // Official popup portals can attach to body. Release native top-layer modality,
    // including the Settings dialog that may still be underneath this one.
    ++this.ignoreCloseEvents;
    this.dialog.close();
    if (settings) {
      settings.close();
      // Keep Settings mounted so its scroll position and controls survive verification.
      settings.show();
    }
    if (this.dialog.dataset?.dialogSlide) clearSlide(this.dialog);
    Object.assign(this.dialog.style, { position: 'fixed', inset: '0', margin: 'auto', zIndex: '80' });
    this.dialog.show();
  }

  restoreChallengePresentation(reopen = true) {
    const previous = this.challengePresentation;
    if (!previous) return;
    this.challengePresentation = null;
    const wasOpen = this.dialog.open;
    if (wasOpen) { ++this.ignoreCloseEvents; this.dialog.close(); }
    if (previous.style === null) this.dialog.removeAttribute('style'); else this.dialog.setAttribute('style', previous.style);
    if (previous.app) previous.app.inert = previous.inert;
    if (previous.settings?.isConnected && previous.settings.open) {
      previous.settings.close();
      previous.settings.showModal();
      previous.settings.querySelector('[data-ms-action="accounts"]')?.focus({ preventScroll: true });
    }
    if (reopen && wasOpen && !this.destroyed && this.manager.active) {
      this.dialog.showModal();
      if (previous.slide) {
        this.dialog.dataset.dialogSlide = previous.slide;
        this.dialog.classList.add('dialog-slide-visible');
      }
      (this.dialog.querySelector('[data-pa-action="challenge"]')
        || this.dialog.querySelector('[data-pa-focus-platform="netease"]'))?.focus({ preventScroll: true });
    }
  }

  async destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.unsubscribeApple?.();
    this.restoreChallengePresentation(false);
    ++this.qrGeneration;
    this.qrCache.clear();
    this.unsubscribe?.();
    document.removeEventListener('visibilitychange', this.onPageAvailability);
    window.removeEventListener('pageshow', this.onPageAvailability);
    window.removeEventListener('online', this.onPageAvailability);
    window.removeEventListener('focus', this.onNetEaseFocus);
    this.dialog.removeEventListener('click', this.onClick);
    this.dialog.removeEventListener('submit', this.onRecommendationSubmit);
    this.dialog.removeEventListener('error', this.onImageError, true);
    this.dialog.removeEventListener('close', this.onClose);
    if (this.dialog.open) this.dialog.close();
    this.dialog.remove();
    await this.manager.destroy();
  }
}
