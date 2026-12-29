(function (watch, siteOrigin) {
  'use strict';
  if (window.top !== window || location.origin !== siteOrigin || location.pathname !== '/music/') return false;

  function appState() {
    var app = document.getElementById('app');
    if (!app) return 0;
    if (app.querySelector('#android-room-connection')) return 1;
    if (app.querySelector('.boot-screen')) return 0;
    var login = app.querySelector('#login-form');
    if (login) {
      var error = login.querySelector('#login-error');
      if (error && error.textContent.trim() && !login.querySelector('#retry-room-connection')) {
        var retry = document.createElement('a');
        retry.id = 'retry-room-connection';
        retry.className = 'button outline wide';
        retry.href = '/music/';
        retry.textContent = '重试连接';
        error.after(retry);
      }
      return 1;
    }
    return app.querySelector('.workspace #room-title, .mobile-shell') ? 1 : 0;
  }

  if (!watch) return appState();
  var bridge = window.TongpinNative;
  if (!bridge || typeof bridge.postMessage !== 'function') return false;
  if (document.documentElement) watchAppearance();
  else document.addEventListener('DOMContentLoaded', watchAppearance, { once: true });
  var observer = new MutationObserver(announceReady);
  observer.observe(document, { childList: true, subtree: true });
  announceReady();

  function announceReady() {
    if (appState() !== 1) return;
    observer.disconnect();
    bridge.postMessage(JSON.stringify({ type: 'TONGPIN_PAGE_READY', version: 1 }));
  }

  function watchAppearance() {
    var root = document.documentElement;
    var lightIcons = false;
    new MutationObserver(update).observe(root, { attributes: true, attributeFilter: ['class', 'data-theme'] });
    update();

    function update() {
      var lyricsVisible = root.classList.contains('lyrics-open') && !root.classList.contains('lyrics-entering') && !root.classList.contains('lyrics-leaving');
      var theme = root.getAttribute('data-theme');
      var next = theme === 'night' || theme === 'resonance' || lyricsVisible;
      if (next === lightIcons) return;
      lightIcons = next;
      bridge.postMessage(JSON.stringify({ type: 'TONGPIN_SYSTEM_BARS', version: 1, immersive: lightIcons }));
    }
  }
})
