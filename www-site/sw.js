/*
 * www.ambuanestrealty.co.ke service worker.
 * App shell (the /houses page, icons, manifest) is cached so the feed opens
 * instantly from the home screen; listing data and videos always come from the
 * portal API / R2 and are never cached here.
 */
const CACHE = 'anr-www-v1';
const SHELL = ['/houses', '/houses/', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => Promise.all(SHELL.map((url) => cache.add(url).catch(() => undefined)))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((key) => key.startsWith('anr-www-') && key !== CACHE).map((key) => caches.delete(key)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // portal API + R2 media: network only
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok && (url.pathname === '/houses' || url.pathname === '/houses/')) {
            caches.open(CACHE).then((cache) => cache.put('/houses', response.clone())).catch(() => undefined);
          }
          return response;
        })
        .catch(async () => (await caches.match('/houses')) || Response.error())
    );
    return;
  }
  event.respondWith(caches.match(request).then((cached) => cached || fetch(request)));
});
