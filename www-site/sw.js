/*
 * www.ambuanestrealty.co.ke service worker.
 * App shell (the /houses page, icons, manifest) is cached so the feed opens
 * instantly from the home screen; listing data and videos always come from the
 * portal API / R2 and are never cached here.
 */
const CACHE = 'anr-www-v8';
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
          if (response.ok && (url.pathname === '/houses' || url.pathname === '/houses/') && !url.searchParams.has('alert_token')) {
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
