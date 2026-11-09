(() => {
  'use strict';
  if (window.top !== window || location.origin !== 'https://otisuki.xyz'
    || !location.pathname.startsWith('/music/')) return;
  const start = event => {
    if (event.data !== __TONGPIN_PORT_EVENT__ || event.ports.length !== 1) return;
    window.removeEventListener('message', start);
    const port = event.ports[0];
    const api = { postMessage: message => port.postMessage(message), onmessage: null };
    Object.defineProperty(window, 'TongpinNative', { value: api });
    port.onmessage = reply => api.onmessage?.(reply);
    __TONGPIN_SHARED_ADAPTER__
  };
  window.addEventListener('message', start);
})();
