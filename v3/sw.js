/* Service worker de Perfilado v3.
 * - Caché propia con versión: al cambiar VERSION, los teléfonos descargan la app nueva.
 * - HTML/JS: primero red (con límite de tiempo), si no hay señal usa la copia guardada.
 * - Nunca intercepta las llamadas al Apps Script (POST a script.google.com).
 */
var VERSION = '3.4.0';
var PREFIJO = 'perfilado-v3-';
var CACHE = PREFIJO + VERSION;
var APP = [
  './', './index.html', './app.js', './pdf.js', './config.js', './manifest.webmanifest',
  './vendor/jspdf.umd.min.js', './icons/icon-192.png', './icons/icon-512.png', './icons/maskable-512.png',
  './fonts/sora-400.woff2', './fonts/sora-600.woff2', './fonts/sora-700.woff2', './fonts/jetbrains-mono-700.woff2', './fonts/manrope-400.woff2', './fonts/manrope-600.woff2', './fonts/manrope-700.woff2', './fonts/manrope-800.woff2'
];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(APP); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      // Solo borra cachés propias viejas (la app v2 del mismo sitio no se toca)
      return Promise.all(keys.filter(function (k) { return k.indexOf(PREFIJO) === 0 && k !== CACHE; })
        .map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('message', function (e) {
  if (e.data === 'SKIP_WAITING') self.skipWaiting();
});

function redConLimite(req, ms) {
  return new Promise(function (resolve, reject) {
    var t = setTimeout(function () { reject(new Error('timeout')); }, ms);
    // Pedido nuevo (no se reutiliza el original: los de navegación no admiten opciones)
    fetch(new Request(req.url, { cache: 'no-cache', credentials: 'same-origin' })).then(function (r) { clearTimeout(t); resolve(r); }, function (err) { clearTimeout(t); reject(err); });
  });
}

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  var esCodigo = req.mode === 'navigate' || /\.(html|js|webmanifest)$/.test(url.pathname) || url.pathname.slice(-1) === '/';
  if (esCodigo) {
    e.respondWith(
      redConLimite(req, 5000).then(function (res) {
        if (res && res.ok) {
          var copia = res.clone();
          caches.open(CACHE).then(function (c) { c.put(req, copia); });
        }
        return res;
      }).catch(function () {
        return caches.match(req, { ignoreSearch: true }).then(function (r) {
          return r || (req.mode === 'navigate' ? caches.match('./index.html') : Response.error());
        });
      })
    );
    return;
  }
  e.respondWith(caches.match(req).then(function (r) { return r || fetch(req); }));
});
