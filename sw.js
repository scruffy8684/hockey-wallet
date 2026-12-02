// Pickup Hockey service worker: caches the app shell so it opens with zero bars.
// Ticket data is cached by app.js in localStorage; API calls (script.google.com) are never touched here.
var VERSION = 'phw-shell-v1';
var SHELL = [
  './',
  'index.html',
  'app.js',
  'styles.css',
  'fonts.css',
  'manifest.webmanifest',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/maskable-192.png',
  'icons/maskable-512.png',
  'icons/apple-touch-icon.png',
  'fonts/Barlow-400.woff2',
  'fonts/Barlow-500.woff2',
  'fonts/Barlow-600.woff2',
  'fonts/BarlowCondensed-500.woff2',
  'fonts/BarlowCondensed-600.woff2',
  'fonts/BarlowCondensed-700.woff2'
];

self.addEventListener('install', function (event) {
  event.waitUntil(caches.open(VERSION).then(function (cache) {
    return cache.addAll(SHELL);
  }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (event) {
  event.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== VERSION; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (req.mode === 'navigate') {
    // Network first so updates land, cached shell when offline. Ignore the #fragment and ?query.
    event.respondWith(fetch(req).then(function (res) {
      var copy = res.clone();
      caches.open(VERSION).then(function (cache) { cache.put('index.html', copy); });
      return res;
    }).catch(function () {
      return caches.match('index.html');
    }));
    return;
  }
  // Stale-while-revalidate for the shell files.
  event.respondWith(caches.match(req).then(function (hit) {
    var net = fetch(req).then(function (res) {
      if (res && res.ok) {
        var copy = res.clone();
        caches.open(VERSION).then(function (cache) { cache.put(req, copy); });
      }
      return res;
    }).catch(function () { return hit; });
    return hit || net;
  }));
});
