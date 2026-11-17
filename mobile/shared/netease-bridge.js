(() => {
  'use strict';

  // The current online site speaks the desktop connector protocol. Adapt only
  // that call in the app, so both clients can use the existing room session.
  const extensionId = 'fhjnfobdepadfckkeneahcmbgeajjnkg';
  const keyId = '579d5e134f0352aa';
  const timeout = 120_000;
  const native = window.TongpinNative;
  // Android sets this marker to its exact build origin in the trusted main page.
  const androidOrigin = window.TongpinAndroidShell;
  const android = typeof androidOrigin === 'string';
  if (window.top !== window || location.origin !== (android ? androidOrigin : 'https://otisuki.xyz')
    || (android ? location.pathname !== '/music/' : !location.pathname.startsWith('/music/'))
    || typeof native?.postMessage !== 'function') return;

  const chrome = window.chrome || (window.chrome = {});
  const runtime = chrome.runtime || (chrome.runtime = {});
  if (typeof runtime.sendMessage === 'function') return;

  let pending = null;
  let pendingAudio = null;
  const error = code => ({ error: { code } });
  function finish(result) {
    if (!pending) return;
    const { callback, timer } = pending;
    pending = null;
    clearTimeout(timer);
    callback(result);
  }

  function finishAudio(requestId, url = null) {
    if (!pendingAudio || requestId !== pendingAudio.requestId) return;
    const { resolve, signal, cancel, timer } = pendingAudio;
    pendingAudio = null;
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
    resolve(url);
  }

  if (android) Object.defineProperty(window, 'TongpinResolveNetEasePublicAudio', {
    value(trackId, signal) {
      if (typeof trackId !== 'string' || !/^[1-9]\d{0,19}$/.test(trackId) || signal?.aborted) return Promise.resolve(null);
      if (pendingAudio) finishAudio(pendingAudio.requestId);
      const requestId = crypto.randomUUID();
      return new Promise(resolve => {
        const cancel = () => finishAudio(requestId);
        pendingAudio = { requestId, resolve, signal, cancel, timer: setTimeout(cancel, 4500) };
        signal?.addEventListener('abort', cancel, { once: true });
        try { native.postMessage(JSON.stringify({ type: 'TONGPIN_RESOLVE_NETEASE_PUBLIC_AUDIO', version: 1, requestId, trackId })); }
        catch { cancel(); }
      });
    },
  });

  native.onmessage = event => {
    if ((!pending && !pendingAudio) || typeof event?.data !== 'string' || event.data.length > 16_000) return;
    let response;
    try { response = JSON.parse(event.data); } catch { return; }
    if (response?.type === 'TONGPIN_NETEASE_PUBLIC_AUDIO_RESULT') {
      if (pendingAudio) finishAudio(response.requestId, typeof response.url === 'string' ? response.url : null);
      return;
    }
    if (!pending) return;
    if (response?.requestId !== pending.requestId) return;
    if (Date.now() >= pending.expiresAt) { finish(error('EXPIRED')); return; }
    const envelope = response.envelope;
    const base64 = value => typeof value === 'string' && value.length > 0 && value.length % 4 === 0
      && /^[A-Za-z0-9+/]+={0,2}$/.test(value);
    if (envelope?.version === 1 && envelope.keyId === keyId
      && base64(envelope.wrappedKey) && envelope.wrappedKey.length === 344
      && base64(envelope.iv) && envelope.iv.length === 16
      && base64(envelope.ciphertext) && envelope.ciphertext.length <= 10_944) {
      const { version, wrappedKey, iv, ciphertext } = envelope;
      finish({ envelope: { version, keyId, wrappedKey, iv, ciphertext } });
      return;
    }
    const code = response.error?.code;
    finish(error(['COOKIE_MISSING', 'COOKIE_INVALID', 'PERMISSION_DENIED', 'CANCELLED', 'EXPIRED', 'BUSY'].includes(code) ? code : 'UNAVAILABLE'));
  };

  runtime.sendMessage = (target, message, callback) => {
    if (typeof callback !== 'function') return;
    const now = Date.now();
    if (target !== extensionId || message?.type !== 'TONGPIN_NETEASE_CONNECT'
      || message.version !== 1 || message.keyId !== keyId
      || typeof message.flowId !== 'string' || !/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(message.flowId)
      || typeof message.nonce !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(message.nonce)
      || !Number.isSafeInteger(message.expiresAt) || message.expiresAt <= now || message.expiresAt - now > timeout) {
      callback(error('INVALID_REQUEST'));
      return;
    }
    if (pending) { callback(error('BUSY')); return; }
    const requestId = crypto.randomUUID();
    const { type, version, flowId, nonce, expiresAt } = message;
    pending = { requestId, callback, expiresAt, timer: setTimeout(() => finish(error('EXPIRED')), expiresAt - now) };
    try { native.postMessage(JSON.stringify({ requestId, type, version, flowId, nonce, expiresAt, keyId })); }
    catch { finish(error('UNAVAILABLE')); }
  };

  // R030 advertises a desktop ZIP in the shared account dialog. Replace that
  // hint only when the embedded native connector is available in this view.
  function installAccountHint() {
    const hint = android ? '在网易云官网登录后，返回这里点击「连接官网登录」。'
      : '先在 App 内打开网易云官网登录，再回这里点击「连接官网登录」。';
    const dialogSelector = '.platform-auth-dialog';
    const observeDialog = dialog => {
      const content = dialog.querySelector('.pa-content');
      if (!content) return;
      const update = () => {
        const actions = content.querySelector('.pa-browser-connect');
        if (android && actions && !actions.querySelector('[data-tongpin-native-login]')) {
          const open = document.createElement('button');
          open.type = 'button';
          open.className = 'pa-button pa-button-outline';
          open.textContent = '打开网易云官网';
          open.dataset.tongpinNativeLogin = '';
          open.style.marginBottom = '8px';
          open.addEventListener('click', event => {
            if (event.isTrusted) native.postMessage(JSON.stringify({ type: 'TONGPIN_NETEASE_OPEN_LOGIN', version: 1 }));
          });
          actions.prepend(open);
        }
        const text = actions?.querySelector('.pa-scan-hint');
        if (text && text.textContent !== hint) text.textContent = hint;
        const error = content.querySelector('.pa-card-netease .pa-card-error');
        if (error?.textContent.startsWith('请先在同一电脑浏览器的网易云官网完成登录')) error.textContent = hint;
      };
      const observer = new MutationObserver(update);
      observer.observe(content, { childList: true });
      update();
      return observer;
    };
    let dialog;
    let observer;
    const refresh = () => {
      const next = document.querySelector(dialogSelector);
      if (next === dialog) return;
      observer?.disconnect();
      dialog = next;
      observer = dialog ? observeDialog(dialog) : undefined;
    };
    new MutationObserver(refresh).observe(document.body, { childList: true });
    refresh();
  }
  if (document.body) installAccountHint();
  else document.addEventListener('DOMContentLoaded', installAccountHint, { once: true });
})();
