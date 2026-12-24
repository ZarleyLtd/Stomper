var CACHE_PREFIX = 'stomper-shell-';
var CACHE = CACHE_PREFIX + 'v30';
var API_ORIGIN = 'https://yzyipxvlsoxfphwobfkb.supabase.co';
var SHELL = [
  './',
  './index.html',
  './manifest.json',
  './assets/css/style.css',
  './assets/icons/icon.svg',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png',
  './assets/icons/jpLogo-white-rotated-2000.png',
  './assets/icons/jpLogo-animated.svg',
  './assets/css/brief-message.css',
  './assets/css/contextual-help.css',
  './assets/css/jp-logo.css',
  './assets/css/feedback-report.css',
  './assets/css/working-indicator.css',
  './assets/js/config/api.js',
  './assets/js/config/feedback-config.js',
  './assets/js/utils/brief-message.js',
  './assets/js/utils/working-indicator.js',
  './assets/js/utils/help-catalog.js',
  './assets/js/components/contextual-help.js',
  './assets/js/utils/music.js',
  './assets/js/utils/lyrics.js',
  './assets/js/components/chord-diagram.js',
  './assets/js/components/chord-strip.js',
  './assets/js/components/account.js',
  './assets/js/components/jp-logo.js',
  './assets/js/components/tap-hint.js',
  './assets/js/components/reports.js',
  './assets/js/components/feedback-report.js',
  './assets/js/vendor/modern-screenshot.js',
  './assets/js/pages/player.js',
  './main.js'
];

self.addEventListener('install', function (event) {
  event.waitUntil(caches.open(CACHE).then(function (cache) {
    return cache.addAll(SHELL);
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

// Network-first for the app shell and the song library API (Supabase); cache is the offline fallback,
// so songs opened before stay playable offline. Other origins (YouTube, LRCLIB) are left alone.
self.addEventListener('fetch', function (event) {
  var url = new URL(event.request.url);
  if (event.request.method !== 'GET') return;
  var isApi = url.origin === API_ORIGIN && url.pathname.indexOf('/functions/v1/stomper-api') === 0;
  if (url.origin !== self.location.origin && !isApi) return;
  // cache: 'no-cache' revalidates with the server instead of taking the browser's HTTP cache (GitHub
  // Pages lets it keep files 10 minutes), so a new index.html never runs with an old script.
  event.respondWith(fetch(event.request, { cache: 'no-cache' }).then(function (response) {
    if (response.ok && (isApi || !url.search)) { // not one entry per shared link (?text=…)
      var copy = response.clone();
      caches.open(CACHE).then(function (cache) { cache.put(event.request, copy); });
    }
    return response;
  }).catch(function () {
    // The API's query string picks the song, so it must match exactly; the shell can ignore it.
    return caches.match(event.request, { ignoreSearch: !isApi });
  }));
});
