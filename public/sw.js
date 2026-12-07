// Service worker: caches the app shell only. API data is never cached (always fresh, server-timed).
const CACHE = 'nochechut-v3';
const SHELL = ['/', '/app', '/admin', '/setup', '/js/setup.js', '/join', '/js/join.js', '/css/styles.css', '/js/common.js', '/js/app.js', '/js/admin.js', '/js/login.js',
  '/js/location.js', '/js/pwchange.js', '/manifest.webmanifest', '/icons/icon.svg'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  // network-first so updates arrive immediately; cache as offline fallback
  e.respondWith(
    fetch(e.request)
      .then((res) => { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); return res; })
      .catch(() => caches.match(e.request)),
  );
});
