const SHELL = ['/', '/style.css', '/app.js', '/manifest.json', '/icon.svg', '/stadium.jpg'];
self.addEventListener('install', e => e.waitUntil(caches.open('kb1').then(c => c.addAll(SHELL))));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).pathname.startsWith('/api')) return;
  e.respondWith(fetch(e.request).then(r => { const copy = r.clone(); if (r.ok) caches.open('kb1').then(c => c.put(e.request, copy)); return r; }).catch(() => caches.match(e.request)));
});
self.addEventListener('push', e => {
  const data = (() => { try { return e.data?.json() || {}; } catch { return { body: e.data?.text() }; } })();
  e.waitUntil(self.registration.showNotification(data.title || 'Wicket!', { body: data.body || 'A wicket just fell!', icon: '/icon.svg' }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => list[0] ? list[0].focus() : clients.openWindow('/')));
});
