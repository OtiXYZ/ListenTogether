/* Cache the local-file player only. Online sessions and media never enter Cache Storage. */
const root = new URL(self.registration.scope);
const prefix = 'tongpin-offline-' + root.pathname + '-';
const cacheKey = prefix + '3';
const playerAssets = ['offline.html', 'offline-entry.js', 'offline-library.js', 'offline-library.css', 'loudness.js', 'themes.css', 'theme.js', 'liquid-glass-ui.js']
  .map(path => new URL(path, root).href);
const glassAssets = ['liquid-glass-ui.css', 'liquid-glass.utilities.css', 'liquid-glass.bundle.js']
  .map(path => new URL(path, root).href);
const assets = [...playerAssets, ...glassAssets];
const entry = assets[0];
const onlineEntrances = [root.pathname, new URL('music.html', root).pathname];
const fallback = async url => (await caches.open(cacheKey)).match(url);

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheKey).then(async cache => {
    await cache.addAll(playerAssets);
    // A missing enhancement during deployment must not prevent offline playback.
    await cache.addAll(glassAssets).catch(() => {});
  }));
});
self.addEventListener('activate', event => {
  event.waitUntil(Promise.all([
    self.clients.claim(),
    caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith(prefix) && key !== cacheKey).map(key => caches.delete(key)))),
  ]));
});
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  const homepage = request.mode === 'navigate' && url.origin === root.origin && onlineEntrances.includes(url.pathname);
  const localAsset = assets.includes(request.url);
  if (!homepage && !localAsset) return;
  event.respondWith((async () => {
    try {
      const response = await fetch(request);
      if (response.ok || response.status < 500) return response;
    } catch { /* The network may be unavailable while local files are playable. */ }
    return await fallback(homepage ? entry : request.url) || Response.error();
  })());
});
