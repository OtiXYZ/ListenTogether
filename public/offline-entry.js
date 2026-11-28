import { OfflineLibrary } from './offline-library.js';

const library = new OfflineLibrary(document.querySelector('#offline-library'));
void library.open();
window.addEventListener('pagehide', () => library.close());
if ('serviceWorker' in navigator && globalThis.isSecureContext) {
  navigator.serviceWorker.register(new URL('./offline-worker.js', import.meta.url))
    .catch(() => library.notice('此浏览器暂时无法断网重开网页。已打开的页面仍可播放本地音频。'));
}
