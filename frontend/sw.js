const CACHE_NAME = 'pimedia-shell-v165';
const OFFLINE_MEDIA_CACHE = 'pimedia-offline-media-v1';
const STATIC_ASSETS = [
  '/',
  '/index.html',
  '/css/app.css',
  '/favicon.svg',
  '/favicon.ico',
  '/manifest.webmanifest',
  '/img/logo.svg',
  '/icons/app-icon.svg',
  '/icons/maskable-icon.svg',
  '/icons/apple-touch-icon.png',
  '/icons/pwa-192.png',
  '/icons/pwa-512.png',
  '/icons/maskable-192.png',
  '/icons/maskable-512.png',
  '/vendor/alpine-3.14.1.min.js',
  '/vendor/jszip-3.10.1.min.js',
  '/vendor/epub-0.3.93.min.js',
  '/js/api.js',
  '/js/offline.js',
  '/js/app.js',
  '/js/shader.js',
  '/js/views/torrents.js',
  '/js/views/queue.js',
  '/js/views/music.js',
  '/js/views/files.js',
  '/js/views/services.js',
  '/js/views/manga.js',
  '/js/views/books.js',
  '/js/views/offline-page.js',
  '/js/views/audiobooks.js',
  '/js/palette.js'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(STATIC_ASSETS))
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.map(key => (key === CACHE_NAME || key === OFFLINE_MEDIA_CACHE) ? null : caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);

  if (request.method !== 'GET' || url.origin !== self.location.origin || url.pathname === '/health') {
    return;
  }

  if (url.pathname === '/api/v1/manga/image' || url.pathname === '/api/v1/books/file') {
    event.respondWith((async () => {
      const cache = await caches.open(OFFLINE_MEDIA_CACHE);
      const cached = await cache.match(request);
      if (cached) return cached;
      try {
        const response = await fetch(request);
        if (response.ok) await cache.put(request, response.clone());
        return response;
      } catch {
        return cached || Response.error();
      }
    })());
    return;
  }

  if (url.pathname.startsWith('/api/')) {
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then(response => {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put('/index.html', copy));
          return response;
        })
        .catch(() => caches.match('/index.html'))
    );
    return;
  }

  // Network-first for code assets (JS/CSS): never serve a stale code file
  // on a homelab where the network is fast and reliable. Cache is only the
  // offline fallback.
  const isCode = url.pathname.startsWith('/js/') || url.pathname.endsWith('.css');
  if (isCode) {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
        }
        return response;
      } catch {
        const cached = await caches.match(request);
        if (cached) return cached;
        throw new Error('Offline and no cached copy');
      }
    })());
    return;
  }

  // Cache-first for everything else (images, fonts, icons).
  event.respondWith(
    caches.match(request).then(cached => {
      const network = fetch(request).then(response => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
        }
        return response;
      });
      return cached || network;
    })
  );
});

self.addEventListener('message', event => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const targetUrl = event.notification.data?.url || '/';
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) {
      if ('focus' in client) {
        client.navigate?.(targetUrl);
        return client.focus();
      }
    }
    if (self.clients.openWindow) return self.clients.openWindow(targetUrl);
  })());
});
