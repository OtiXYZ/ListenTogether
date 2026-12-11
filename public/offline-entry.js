import { OfflineLibrary } from './offline-library.js';

const library = new OfflineLibrary(document.querySelector('#offline-library'));
void library.open();
window.addEventListener('pagehide', () => library.close());

const home = document.querySelector('#offline-home');
const networkStatus = document.querySelector('#offline-network-status');
const servingFallback = !location.pathname.endsWith('/offline.html');

function refreshNetworkStatus() {
  const offline = !navigator.onLine;
  home.textContent = servingFallback ? '重试打开同频' : '返回同频';
  networkStatus.textContent = offline
    ? '网络未连接，本地音频仍可播放。恢复网络后即可返回同频。'
    : servingFallback ? '暂时无法打开同频。你现在可以播放本地音频，或重试连接。' : '';
  networkStatus.hidden = !networkStatus.textContent;
}

refreshNetworkStatus();
window.addEventListener('offline', refreshNetworkStatus);
window.addEventListener('online', refreshNetworkStatus);
home.addEventListener('click', event => {
  if (navigator.onLine) return;
  event.preventDefault();
  refreshNetworkStatus();
});

if ('serviceWorker' in navigator && globalThis.isSecureContext) {
  navigator.serviceWorker.register(new URL('./offline-worker.js', import.meta.url))
    .catch(() => library.notice('此浏览器暂时无法断网重开网页。已打开的页面仍可播放本地音频。'));
}
