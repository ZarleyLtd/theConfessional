// Installable-app service worker (cursor-sites-shared/installable-app).
// Precaches the app shell; network-first for same-origin GETs, cache fallback when offline.
// Backend (Supabase) and CDN requests are other origins and are never cached.
// Bump CACHE whenever SHELL changes, including adding a JS or CSS file to a page.
var CACHE_PREFIX = 'theconfessional-shell-';
var CACHE = CACHE_PREFIX + 'v17';
var SHELL = [
  './',
  './index.html',
  './poweruser.html',
  './feedback.html',
  './manifest.json',
  './assets/css/style.css',
  './assets/css/jp-logo.css',
  './assets/css/feedback-report.css',
  './assets/css/brief-message.css',
  './assets/icons/icon.svg',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png',
  './assets/icons/jpLogo-animated.svg',
  './assets/icons/jpLogo-white-rotated-2000.png',
  './assets/images/hero.png',
  './assets/js/config/sheets-config.js',
  './assets/js/config/feedback-config.js',
  './assets/js/utils/api.js',
  './assets/js/utils/account-session.js',
  './assets/js/utils/formatters.js',
  './assets/js/utils/claims-state.js',
  './assets/js/utils/image-compress.js',
  './assets/js/utils/brief-message.js',
  './assets/js/components/name-combobox.js',
  './assets/js/components/share-claim-dialog.js',
  './assets/js/components/product-row.js',
  './assets/js/components/financial-overview.js',
  './assets/js/components/jp-logo.js',
  './assets/js/components/code-dialog.js',
  './assets/js/components/user-admin.js',
  './assets/js/components/feedback-report.js',
  './assets/js/vendor/modern-screenshot.js',
  './assets/js/pages/claims.js',
  './assets/js/pages/poweruser.js',
  './assets/js/pages/feedback.js',
  './assets/js/main.js'
];

self.addEventListener('install', function (event) {
  event.waitUntil(caches.open(CACHE).then(function (cache) {
    // Straight from the server, not the browser's own stored copies.
    return cache.addAll(SHELL.map(function (path) { return new Request(path, { cache: 'reload' }); }));
  }));
  self.skipWaiting();
});

// Other CursorSites apps share this origin (zarleyltd.github.io), so only
// delete this app's own old caches.
self.addEventListener('activate', function (event) {
  event.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (key) {
      return key.indexOf(CACHE_PREFIX) === 0 && key !== CACHE;
    }).map(function (key) {
      return caches.delete(key);
    }));
  }));
  self.clients.claim();
});

self.addEventListener('fetch', function (event) {
  var url = new URL(event.request.url);
  if (url.origin !== self.location.origin || event.request.method !== 'GET') return;
  // no-cache: ask the server whether each file has changed. GitHub Pages lets browsers reuse files for
  // 10 minutes, so a new release would otherwise show up late, or half old and half new.
  event.respondWith(fetch(event.request, { cache: 'no-cache' }).then(function (response) {
    var copy = response.clone();
    caches.open(CACHE).then(function (cache) { cache.put(event.request, copy); });
    return response;
  }).catch(function () {
    return caches.match(event.request);
  }));
});
