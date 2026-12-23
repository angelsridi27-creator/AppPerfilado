/* La versión 2 se retiró. Este service worker reemplaza al viejo en los teléfonos que la tenían instalada:
   borra su copia guardada y deja solo la página que lleva a la v3 (que tiene su propio service worker). */
const CACHE = 'perfilado-pase-1';
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(['./', './index.html', './manifest.json'])));
  self.skipWaiting();
});
self.addEventListener('activate', e => {
  e.waitUntil(Promise.all([caches.delete('perfilado-v2'), self.clients.claim()]));
});
self.addEventListener('fetch', e => {
  if (e.request.mode !== 'navigate') return;
  e.respondWith(fetch(e.request).catch(() => caches.open(CACHE).then(c => c.match('./index.html'))));
});
