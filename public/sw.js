const CACHE = 'kb3';
const ESSENTIAL = ['/', '/style.css', '/app.js', '/manifest.json', '/icon.svg'];
const OPTIONAL = ['/stadium.jpg'];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE)
      .then(async c => {
        await c.addAll(ESSENTIAL);
        const results = await Promise.allSettled(OPTIONAL.map(url => c.add(url)));
        results.forEach((r, i) => {
          if (r.status === 'rejected') console.warn('Optional precache failed:', OPTIONAL[i]);
        });
      })
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api') || url.pathname.startsWith('/ws')) return;
  e.respondWith(
    fetch(e.request)
      .then(r => {
        if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
        return r;
      })
      .catch(async () => (await caches.match(e.request)) || (e.request.mode === 'navigate' ? caches.match('/') : Response.error()))
  );
});

self.addEventListener('push', e => {
  const data = (() => { try { return e.data?.json() || {}; } catch { return { body: e.data?.text() }; } })();
  e.waitUntil(self.registration.showNotification(data.title || 'Wicket!', { body: data.body || 'A wicket just fell!', icon: '/icon.svg' }));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const existing = list.find(c => new URL(c.url).origin === self.location.origin);
    return existing ? existing.focus() : clients.openWindow('/');
  }));
});
