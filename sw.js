// Road to Prime · service worker: recibe notificaciones y abre la app al tocarlas
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (x) { d = { title: 'Road to Prime', body: e.data ? e.data.text() : '' }; }
  const title = d.title || 'Road to Prime';
  e.waitUntil(self.registration.showNotification(title, {
    body: d.body || '',
    icon: '/road-to-prime/icon-192.png',
    badge: '/road-to-prime/icon-192.png',
    tag: d.tag || undefined,
    data: { url: d.url || '/road-to-prime/' }
  }));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || '/road-to-prime/';
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) {
      if (c.url.includes('/road-to-prime/')) { await c.focus(); try { await c.navigate(url); } catch (x) {} return; }
    }
    await self.clients.openWindow(url);
  })());
});
