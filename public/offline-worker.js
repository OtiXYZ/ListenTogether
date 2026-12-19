// Retire the old offline player without touching imported files in IndexedDB.
const cachePrefix = 'tongpin-offline-' + new URL(self.registration.scope).pathname + '-';

self.addEventListener('install', event => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const cachesToRemove = (await caches.keys()).filter(name => name.startsWith(cachePrefix));
    await Promise.all(cachesToRemove.map(name => caches.delete(name)));
    await self.registration.unregister();
  })());
});
