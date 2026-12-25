/*
 * Pages and data always come from the server. Two things are kept for use
 * without a signal: the offline notice, and the field work screen with its
 * scripts. Neither holds private data; unit lists live in IndexedDB.
 */
const OFFLINE_URL = '/offline.html';
const FIELD_URL = '/field';
const CACHE = 'ambua-offline-v3';
const HOUSES_URL = '/houses';
const FIELD_CACHE = 'ambua-field-v1';
const FIELD_ROUTES = /^\/(field|dashboard|portal\/caretaker(\/[^/]+)?)\/?$/;

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.add(OFFLINE_URL).then(() => cache.add(HOUSES_URL).catch(() => undefined))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((key) => key.startsWith('ambua-') && key !== CACHE && key !== FIELD_CACHE).map((key) => caches.delete(key)))).then(() => self.clients.claim()));
});

/* Stores the field page only after every file it needs has been stored. */
async function cacheField() {
  const page = await fetch(FIELD_URL, { cache: 'no-store', credentials: 'omit' });
  if (!page.ok || page.redirected) return;
  const html = await page.clone().text();
  const assets = [...new Set(html.match(/\/_next\/static\/[^"'\\\s)]+/g) || [])];
  const cache = await caches.open(FIELD_CACHE);
  await Promise.all(assets.map(async (asset) => {
    if (!(await cache.match(asset))) await cache.add(asset);
  }));
  await cache.put(FIELD_URL, page);
  const wanted = new Set([FIELD_URL, ...assets.map((asset) => new URL(asset, self.location.origin).pathname)]);
  for (const request of await cache.keys()) {
    if (!wanted.has(new URL(request.url).pathname)) await cache.delete(request);
  }
}
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'cache-field') event.waitUntil(cacheField().catch(() => undefined));
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  if (request.mode === 'navigate') {
    /* The public house feed keeps its last shell so the install prompt and filters still open offline. */
    if (url.pathname === HOUSES_URL) {
      event.respondWith(fetch(request).then((response) => {
        if (response.ok) caches.open(CACHE).then((cache) => cache.put(HOUSES_URL, response.clone())).catch(() => undefined);
        return response;
      }).catch(async () => (await caches.match(HOUSES_URL)) || (await caches.match(OFFLINE_URL)) || Response.error()));
      return;
    }
    event.respondWith(fetch(request).catch(async () => {
      const field = FIELD_ROUTES.test(url.pathname) ? await caches.match(FIELD_URL) : undefined;
      return field || (await caches.match(OFFLINE_URL)) || Response.error();
    }));
  } else if (url.pathname.startsWith('/_next/static/')) {
    event.respondWith(fetch(request).catch(async () => (await caches.match(request)) || Response.error()));
  }
});
