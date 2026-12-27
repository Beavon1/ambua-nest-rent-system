/*
 * Pages and data always come from the server. Two things are kept for use
 * without a signal: the offline notice, and the field work screen with its
 * scripts. Neither holds private data; unit lists live in IndexedDB.
 */
const OFFLINE_URL = '/offline.html';
const FIELD_URL = '/field';
const CACHE = 'ambua-offline-v9';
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
    if (url.pathname === HOUSES_URL || url.pathname === `${HOUSES_URL}/`) {
      event.respondWith(fetch(request).then((response) => {
        if (response.ok && !url.searchParams.has('alert_token')) caches.open(CACHE).then((cache) => cache.put(HOUSES_URL, response.clone())).catch(() => undefined);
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

function houseAlertUrl(raw) {
  try {
    const url = new URL(raw, self.location.origin);
    const allowed = ['https://ambuanestrealty.co.ke', 'https://www.ambuanestrealty.co.ke', 'https://portal.ambuanestrealty.co.ke', self.location.origin];
    if (!allowed.includes(url.origin) || (url.pathname !== '/houses' && url.pathname !== '/houses/')) return '';
    return url.href;
  } catch { return ''; }
}

function viewingBookingUrl(raw) {
  try {
    const url = new URL(raw || '/scout', self.location.origin);
    const allowed = ['https://ambuanestrealty.co.ke', 'https://www.ambuanestrealty.co.ke', 'https://portal.ambuanestrealty.co.ke', self.location.origin];
    if (!allowed.includes(url.origin) || (url.pathname !== '/scout' && url.pathname !== '/marketplace/admin')) return '';
    return url.href;
  } catch { return ''; }
}

self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { return; }
  if (!data.data || (data.data.type !== 'house-alert' && data.data.type !== 'viewing-booking')) return;
  const isViewing = data.data.type === 'viewing-booking';
  event.waitUntil(self.registration.showNotification(data.title || (isViewing ? 'New viewing booking' : 'New house match'), {
    body: data.body || '', icon: data.icon || '/icons/icon-192.png', badge: data.badge || '/icons/icon-192.png',
    tag: data.tag || (isViewing ? 'viewing-booking' : 'house-alert'), data: data.data, actions: data.actions || [], requireInteraction: true,
  }));
});

self.addEventListener('notificationclick', (event) => {
  const data = event.notification.data || {};
  if (data.type === 'viewing-booking') {
    event.notification.close();
    const target = viewingBookingUrl(data.url);
    if (target) event.waitUntil(self.clients.openWindow(target));
    return;
  }
  if (data.type !== 'house-alert') return;
  event.notification.close();
  const manage = houseAlertUrl(data.manageUrl);
  const listing = houseAlertUrl(data.url || data.listingUrl);
  if (event.action === 'pause' || event.action === 'unsubscribe') {
    const api = self.location.hostname.endsWith('.e2b.app') || self.location.hostname === 'portal.ambuanestrealty.co.ke' ? self.location.origin : 'https://portal.ambuanestrealty.co.ke';
    const request = data.token ? fetch(api + '/api/public/house-alerts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: data.token, action: event.action }) }).catch(() => undefined) : Promise.resolve();
    event.waitUntil(request.then(() => manage ? self.clients.openWindow(manage) : undefined));
    return;
  }
  if (listing) event.waitUntil(self.clients.openWindow(listing));
});
