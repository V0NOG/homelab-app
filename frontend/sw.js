const CACHE_NAME = 'pimedia-shell-v831';
const OFFLINE_MEDIA_CACHE = 'pimedia-offline-media-v1';
const ARTWORK_CACHE = 'pimedia-artwork-v6';
const ARTWORK_MAX_ENTRIES = 900;
const ARTWORK_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
let artworkStoresSinceTrim = 0;
const STATIC_ASSETS = [
  '/index.html',
  '/css/app.css',
  '/css/search-clear.css',
  '/js/glass-select.js',
  '/js/search-clear.js',
  '/css/glass-sweep.css',
  '/css/glass.css',
  '/css/glass-pages.css',
  '/css/glass-feedback.css',
  '/css/glass-layout.css',
  '/css/watch.css',
  '/css/watch-together.css',
  '/css/streaming.css',
  '/css/library.css',
  '/css/scrollbars.css',
  '/css/polish.css',
  '/css/books.css',
  '/css/audiobooks.css',
  '/css/settings-kit.css',
  '/css/music-motion.css',
  '/css/music-lyrics.css',
  '/css/jam.css',
  '/css/manga-discover.css',
  '/img/glass/wp-coastal-daylight.jpg',
  '/img/glass/wp-fjord-sunrise.jpg',
  '/favicon.svg',
  '/favicon.ico',
  '/icons/favicon-32.png',
  '/manifest.webmanifest',
  '/img/logo.svg',
  '/img/atrium-logo.png',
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
  '/js/music-lyrics.js',
  '/js/offline.js',
  '/js/app.js',
  '/js/nav-history.js',
  '/js/views/activity.js',
  '/js/views/torrents.js',
  '/js/views/watch.js',
  '/js/watch-together.js',
  '/js/carousel-arrows.js',
  '/js/views/queue.js',
  '/js/views/music-cinema.js',
  '/js/views/podcasts.js',
  '/js/views/setup.js',
  '/js/views/files.js',
  '/js/views/env-settings.js',
  '/js/views/services.js',
  '/js/views/manga.js',
  '/js/views/manga-cinema.js',
  '/js/views/books.js',
  '/js/views/offline-page.js',
  '/js/palette.js',
  '/js/glass-shell.js',
  '/js/feedback.js',
  '/js/feedback-fx.js',
  '/sounds/confirm.wav',
  '/sounds/warning.wav',
  '/sounds/error.wav',
  '/sounds/notify.wav',
  '/sounds/done.wav',
  '/sounds/video.wav',
  '/sounds/music.wav',
  '/sounds/book.wav',
  '/sounds/offline.wav',
  '/sounds/sent.wav',
  '/js/page-motion.js',
  '/js/motion.js',
  '/js/remote-playback.js',
  '/js/jam.js',
  '/js/music-player-motion.js',
  '/vendor/qrcode-generator-2.0.4.js',
  '/css/pm3.css',
  '/js/phone/pm3-icons.js',
  '/js/youtube-recommendations.js',
  '/js/watch-youtube.js',
  '/js/youtube-profile.js',
  '/css/watch-youtube.css',
  '/js/phone/pm3.js'
];

self.addEventListener('install', event => {
  event.waitUntil(
    // Keep an existing page on its current shell until the user accepts the
    // update banner. Forced activation used to reload long-running readers.
    caches.open(CACHE_NAME)
      .then(async cache => {
        await cache.add('/index.html');
        const shell = await cache.match('/index.html');
        const html = await shell.text();
        const assets = [...html.matchAll(/(?:src|href)="(\/(?:js|css|vendor)\/[^"]+\?v=[^"]+)"/g)]
          .map(match => match[1]);
        const version = html.match(/PIMEDIA_ASSET_VERSION = '([^']+)'/)?.[1] || '1';
        assets.push(`/css/pm3.css?v=${encodeURIComponent(version)}`);
        const versionedPaths = new Set(assets.map(asset => new URL(asset, self.location.origin).pathname));
        // Include the complete offline shell, but avoid flooding a Pi with
        // dozens of simultaneous requests while the first page is loading.
        // Installation still fails if any batch fails; the old worker remains.
        const pending = [...new Set([
          ...STATIC_ASSETS.filter(asset => asset !== '/index.html' && !versionedPaths.has(asset)),
          ...assets,
        ])];
        for (let offset = 0; offset < pending.length; offset += 4) {
          await cache.addAll(pending.slice(offset, offset + 4));
        }
      })
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.map(key => (key === CACHE_NAME || key === OFFLINE_MEDIA_CACHE || key === ARTWORK_CACHE) ? null : caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

function isArtworkRequest(request, url) {
  if (url.pathname.startsWith('/api/v1/navidrome/cover/') && url.searchParams.has('playlist')) return false;
  if (request.destination === 'image' || url.pathname.startsWith('/api/v1/navidrome/cover/')) return true;
  if (url.origin === self.location.origin && url.pathname === '/api/v1/manga/image') {
    return request.destination === 'image' || request.cache !== 'reload';
  }
  if (url.origin === self.location.origin && /^\/api\/v1\/jellyfin\/items\/[^/]+\/image\/?$/i.test(url.pathname)) return true;
  return /\.(avif|webp|png|jpe?g|gif|svg|ico)$/i.test(url.pathname);
}

// When PiMedia is unreachable (away from home, server off) a request can
// hang for a minute before failing. Give up quickly and use the saved shell.
function fetchWithTimeout(request, ms) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = setTimeout(() => controller?.abort(), ms);
  return fetch(request, controller ? { signal: controller.signal } : undefined)
    .finally(() => clearTimeout(timer));
}

async function trimCache(cache, maxEntries = ARTWORK_MAX_ENTRIES) {
  const keys = await cache.keys();
  if (keys.length <= maxEntries) return;
  await Promise.all(keys.slice(0, keys.length - maxEntries).map(key => cache.delete(key)));
}

async function storeArtwork(cache, request, response) {
  if (!(response?.ok || response?.type === 'opaque')) return response;
  // A stand-in cover while the server is still looking up the right one.
  if (response.headers?.get?.('X-PiMedia-Art-Pending')) return response;
  if (response.type === 'opaque') {
    await cache.put(request, response.clone());
  } else {
    const headers = new Headers(response.headers);
    headers.set('X-PiMedia-Cached-At', String(Date.now()));
    const stored = new Response(await response.clone().blob(), {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
    await cache.put(request, stored);
  }
  artworkStoresSinceTrim += 1;
  if (artworkStoresSinceTrim >= 24) {
    artworkStoresSinceTrim = 0;
    await trimCache(cache);
  }
  return response;
}

async function refreshArtwork(cache, request) {
  const response = await fetch(request);
  return await storeArtwork(cache, request, response);
}

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);

  if (request.method !== 'GET' || url.pathname === '/health' || url.pathname.startsWith('/__atrium-transfer/')) {
    return;
  }

  // Brand assets belong to this shell release, not the long-lived media-art cache.
  // Ignore version queries so precached icons also work on the first offline launch.
  const brandAsset = url.pathname === '/img/atrium-logo.png' || url.pathname === '/img/logo.svg'
    || url.pathname.startsWith('/icons/') || url.pathname === '/favicon.svg' || url.pathname === '/favicon.ico'
    || url.pathname === '/manifest.webmanifest';
  if (url.origin === self.location.origin && brandAsset) {
    event.respondWith(caches.open(CACHE_NAME).then(async cache =>
      (await cache.match(request, { ignoreSearch: true })) || fetch(request)));
    return;
  }

  // Only same-origin artwork is cached here. A worker fetch() is governed by connect-src,
  // which (correctly) does not list image hosts such as image.tmdb.org, so intercepting
  // cross-origin covers turned every TMDB/catalog poster into a network error. Letting
  // the browser load them directly keeps them under the page's img-src allow-list.
  if (url.origin === self.location.origin && isArtworkRequest(request, url)) {
    const cachePromise = caches.open(ARTWORK_CACHE);
    const cachedPromise = cachePromise.then(cache => cache.match(request));
    // Start a network request only on a cache miss. Return that streaming
    // response to the page as soon as its headers arrive while a clone is
    // written to Cache Storage in the background. The old path awaited a full
    // blob copy before the browser could paint a first-time cover.
    const networkOnMiss = cachedPromise.then(async cached => {
      if (cached) return null;
      const response = await fetch(request);
      return { response, cacheCopy: response.clone() };
    });
    const responsePromise = Promise.all([cachedPromise, networkOnMiss])
      .then(([cached, network]) => cached || network?.response || Response.error())
      .catch(() => Response.error());
    event.respondWith(responsePromise);
    event.waitUntil(Promise.all([cachePromise, cachedPromise, networkOnMiss]).then(async ([cache, cached, network]) => {
      if (!cached && network?.cacheCopy) {
        await storeArtwork(cache, request, network.cacheCopy);
        return;
      }
      if (cached) {
        const savedAt = Number(cached.headers.get('X-PiMedia-Cached-At') || 0);
        if (cached.type !== 'opaque' && (!savedAt || Date.now() - savedAt > ARTWORK_MAX_AGE_MS)) {
          await refreshArtwork(cache, request).catch(() => null);
        }
      }
    }).catch(() => null));
    return;
  }

  if (url.origin !== self.location.origin) {
    return;
  }

  if (url.pathname === '/api/v1/books/file') {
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

  // API calls and the Android app download always go straight to the network.
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/downloads/')) {
    return;
  }

  if (url.pathname.startsWith('/__offline_files/') || url.pathname.startsWith('/__offline_music/')) {
    event.respondWith((async () => {
      const cache = await caches.open(OFFLINE_MEDIA_CACHE);
      const cached = await cache.match(request.url);
      if (!cached) return Response.error();
      const range = request.headers.get('Range') || request.headers.get('range') || '';
      if (!range) return cached;
      const match = range.match(/bytes=(\d*)-(\d*)/);
      if (!match) return cached;
      const blob = await cached.blob();
      const size = blob.size;
      let start = match[1] ? Number.parseInt(match[1], 10) : 0;
      let end = match[2] ? Number.parseInt(match[2], 10) : size - 1;
      if (!match[1] && match[2]) {
        const suffixLength = Number.parseInt(match[2], 10);
        start = Math.max(0, size - suffixLength);
        end = size - 1;
      }
      if (!Number.isFinite(start)) start = 0;
      if (!Number.isFinite(end) || end >= size) end = size - 1;
      if (start < 0 || start >= size || end < start) {
        return new Response(null, {
          status: 416,
          headers: {
            'Content-Range': `bytes */${size}`,
            'Accept-Ranges': 'bytes',
          },
        });
      }
      const type = cached.headers.get('Content-Type') || blob.type || 'application/octet-stream';
      return new Response(blob.slice(start, end + 1, type), {
        status: 206,
        headers: {
          'Content-Type': type,
          'Content-Length': String(end - start + 1),
          'Content-Range': `bytes ${start}-${end}/${size}`,
          'Accept-Ranges': 'bytes',
        },
      });
    })());
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      const cachedShell = await caches.match('/index.html');
      try {
        // With a saved shell, wait a few seconds at most for the server.
        const response = cachedShell ? await fetchWithTimeout(request, 4000) : await fetch(request);
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put('/index.html', copy));
        }
        return !response.ok && response.status >= 500 && cachedShell ? cachedShell : response;
      } catch {
        return cachedShell || Response.error();
      }
    })());
    return;
  }

  // Network-first for code assets (JS/CSS): never serve a stale code file
  // on a homelab where the network is fast and reliable. Cache is only the
  // offline fallback.
  // A versioned file (?v=) never changes under the same URL, so a saved
  // copy of that exact URL is served straight away.
  const isCode = url.pathname.startsWith('/js/') || url.pathname.endsWith('.css');
  if (isCode) {
    event.respondWith((async () => {
      if (url.searchParams.has('v')) {
        const exact = await caches.match(request);
        if (exact) return exact;
      }
      try {
        const fallback = await caches.match(request) || await caches.match(url.pathname);
        const response = fallback ? await fetchWithTimeout(request, 4000) : await fetch(request);
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
        }
        return response;
      } catch {
        const cached = await caches.match(request) || await caches.match(url.pathname);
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
  if (event.data && event.data.type === 'SKIP_WAITING' && event.data.userInitiated === true) {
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
