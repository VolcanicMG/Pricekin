// Pricekin service worker. A10: caches static assets only — never HTML, never /api/**.
// Bump to evict every client's cached chunks (v2: v0.24 removed search; v3: v0.31 manifest share_target).
const CACHE = 'pk-static-v3';
const STATIC = /^\/(_next\/static\/|icon[^/]*\.(svg|png)$|manifest\.webmanifest$)/;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin || !STATIC.test(url.pathname)) return;
  e.respondWith(
    caches.open(CACHE).then(async (c) => {
      const hit = await c.match(e.request);
      if (hit) return hit;
      const res = await fetch(e.request);
      if (res.ok && res.type === 'basic') c.put(e.request, res.clone());
      return res;
    }),
  );
});

// N1: payload is plain text the server already length-capped.
self.addEventListener('push', (e) => {
  let data = { title: 'Pricekin', body: '' };
  try { data = { ...data, ...e.data.json() }; } catch { if (e.data) data.body = e.data.text(); }
  e.waitUntil(self.registration.showNotification(String(data.title).slice(0, 80), { body: String(data.body).slice(0, 240), icon: '/icon-192.png', data: { url: '/notifications' } }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.openWindow('/notifications'));
});
