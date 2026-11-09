// Only the official SDK obtains device context and human verification results.
// This module does not synthesize device identifiers, tokens, or CAPTCHA answers.
const DEVICE_SDK = 'https://st.music.163.com/device/signature/create/deviceid.js';
const CAPTCHA_SDK = 'https://cstaticdun.126.net/load.min.js';
const DEVICE_APP_ID = '9d0ef7e0905d422cba1ecf7e73d77e67';
const SDK_TIMEOUT = 6000;
const scripts = new Map();

const abortError = () => typeof DOMException === 'function' ? new DOMException('The login flow was cancelled.', 'AbortError') : Object.assign(new Error('The login flow was cancelled.'), { name: 'AbortError' });
const sdkError = (code, message) => Object.assign(new Error(message), { code, status: 422, localSdkError: true });
export const isDeviceToken = value => typeof value === 'string' && value.length >= 16 && value.length <= 8192 && /^[\x21-\x7e]+$/.test(value);
export const isCaptchaValidate = value => typeof value === 'string' && value.length >= 1 && value.length <= 2048 && /^[\x21-\x7e]+$/.test(value);

function bounded(promise, { signal, timeout = SDK_TIMEOUT, message = '网易云安全组件暂时没有响应，请重试。' } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(abortError()); return; }
    let settled = false;
    const finish = (value, error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (error) reject(error); else resolve(value);
    };
    const onAbort = () => finish(null, abortError());
    const timer = setTimeout(() => finish(null, sdkError('NETEASE_SDK_UNAVAILABLE', message)), timeout);
    signal?.addEventListener('abort', onAbort, { once: true });
    Promise.resolve(promise).then(value => finish(value), () => finish(null, sdkError('NETEASE_SDK_UNAVAILABLE', message)));
  });
}

function loadOfficialScript(src) {
  if (![DEVICE_SDK, CAPTCHA_SDK].includes(src)) return Promise.reject(sdkError('NETEASE_SDK_UNAVAILABLE', '安全组件地址不受支持。'));
  if (scripts.has(src)) return scripts.get(src);
  const promise = new Promise((resolve, reject) => {
    if (typeof document === 'undefined') { reject(sdkError('NETEASE_SDK_UNAVAILABLE', '当前环境无法加载网易云官方安全组件。')); return; }
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.referrerPolicy = 'no-referrer';
    let settled = false;
    const finish = error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      script.onload = script.onerror = null;
      if (error) { script.remove(); reject(error); } else resolve();
    };
    const timer = setTimeout(() => finish(sdkError('NETEASE_SDK_UNAVAILABLE', '网易云官方安全组件加载超时，请检查浏览器限制后重试。')), SDK_TIMEOUT);
    script.onload = () => finish();
    script.onerror = () => finish(sdkError('NETEASE_SDK_UNAVAILABLE', '无法加载网易云官方安全组件，当前浏览器可能限制了该服务。'));
    document.head.append(script);
  });
  scripts.set(src, promise);
  promise.catch(() => { if (scripts.get(src) === promise) scripts.delete(src); });
  return promise;
}

/** Inject official globals/script loading in tests; production always uses the real SDK. */
export function createNetEaseLoginSdk({ globalObject = globalThis, loadScript = loadOfficialScript } = {}) {
  let fingerprint = null;
  async function getDeviceToken({ signal } = {}) {
    signal?.throwIfAborted();
    if (typeof globalObject.createNEFingerprint !== 'function') await bounded(loadScript(DEVICE_SDK), { signal });
    signal?.throwIfAborted();
    if (typeof globalObject.createNEFingerprint !== 'function') throw sdkError('NETEASE_SDK_UNAVAILABLE', '网易云官方设备组件未能启动，无法发起登录。');
    if (!fingerprint) {
      try { fingerprint = globalObject.createNEFingerprint({ appId: DEVICE_APP_ID, timeout: SDK_TIMEOUT }); }
      catch { throw sdkError('NETEASE_SDK_UNAVAILABLE', '网易云官方设备检查未能启动，请重试。'); }
    }
    if (typeof fingerprint?.getToken !== 'function') { fingerprint = null; throw sdkError('NETEASE_SDK_UNAVAILABLE', '网易云设备组件版本暂不支持此登录流程。'); }
    let request;
    try { request = fingerprint.getToken(); }
    catch { throw sdkError('NETEASE_SDK_UNAVAILABLE', '网易云设备检查暂时未完成，请重试。'); }
    const result = await bounded(request, { signal, message: '网易云设备检查暂时未完成，请重试。' });
    const token = result?.token;
    if (!isDeviceToken(token)) throw sdkError('NETEASE_DEVICE_TOKEN_INVALID', '网易云设备组件未返回有效结果，无法继续登录。');
    return token;
  }

  async function runChallenge({ captchaId, signal, element } = {}) {
    if (typeof captchaId !== 'string' || !/^[a-f0-9]{32}$/i.test(captchaId)) throw sdkError('NETEASE_CHALLENGE_UNAVAILABLE', '平台没有提供有效的安全验证配置，请重新连接。');
    signal?.throwIfAborted();
    if (typeof globalObject.initNECaptcha !== 'function') await bounded(loadScript(CAPTCHA_SDK), { signal });
    signal?.throwIfAborted();
    if (typeof globalObject.initNECaptcha !== 'function' || !element) throw sdkError('NETEASE_CHALLENGE_UNAVAILABLE', '无法启动网易云官方安全验证，请检查浏览器限制后重试。');
    const viewport = Number(globalObject.innerWidth) || 320;
    const container = Number(element.getBoundingClientRect?.().width) || viewport - 48;
    const width = Math.max(200, Math.min(320, container, viewport - 40));
    return new Promise((resolve, reject) => {
      if (signal?.aborted) { reject(abortError()); return; }
      let settled = false;
      let instance = null;
      let timer;
      const finish = (value, error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        try { instance?.destroy?.(); } catch { /* Only the SDK owns its challenge DOM. */ }
        if (error) reject(error); else resolve(value);
      };
      const onAbort = () => finish(null, abortError());
      signal?.addEventListener('abort', onAbort, { once: true });
      timer = setTimeout(() => finish(null, sdkError('NETEASE_CHALLENGE_UNAVAILABLE', '网易云安全验证加载超时，请重试。')), SDK_TIMEOUT);
      const config = {
        captchaId, element, mode: 'popup', protocol: 'https', width: `${Math.floor(width)}px`,
        onVerify(error, data) {
          if (settled) return;
          if (error) { finish(null, sdkError('NETEASE_CAPTCHA_NOT_COMPLETED', '安全验证未完成，可以重新开始验证。')); return; }
          if (!isCaptchaValidate(data?.validate)) { finish(null, sdkError('NETEASE_CAPTCHA_VALIDATE_INVALID', '官方验证未返回有效结果，请重新验证。')); return; }
          finish(data.validate);
        },
        onClose() { finish(null, sdkError('NETEASE_CAPTCHA_CLOSED', '已关闭安全验证，可以重新开始。')); },
        onError() { finish(null, sdkError('NETEASE_CHALLENGE_UNAVAILABLE', '网易云安全验证暂时不可用，请检查浏览器限制后重试。')); },
      };
      try {
        globalObject.initNECaptcha(config, created => {
          if (settled || signal?.aborted) { try { created?.destroy?.(); } catch {} return; }
          instance = created;
          clearTimeout(timer);
          if (typeof instance?.popUp !== 'function') { finish(null, sdkError('NETEASE_CHALLENGE_UNAVAILABLE', '此安全组件暂不支持官方弹窗验证。')); return; }
          try { instance.popUp(); }
          catch { finish(null, sdkError('NETEASE_CHALLENGE_UNAVAILABLE', '安全验证弹窗未能打开，请重试。')); }
        }, () => finish(null, sdkError('NETEASE_CHALLENGE_UNAVAILABLE', '网易云安全验证暂时无法加载，请检查浏览器限制后重试。')));
      } catch { finish(null, sdkError('NETEASE_CHALLENGE_UNAVAILABLE', '网易云安全验证未能启动，请重试。')); }
    });
  }
  return { getDeviceToken, runChallenge };
}

const sdk = createNetEaseLoginSdk();
export const getNetEaseDeviceToken = options => sdk.getDeviceToken(options);
export const runNetEaseChallenge = options => sdk.runChallenge(options);
