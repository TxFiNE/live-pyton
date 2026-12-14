'use strict';

const APP_CACHE = 'pystudio-lite-shell-v1';
const RUNTIME_CACHE = 'pystudio-lite-pyodide-314.0.8';
const PYODIDE_ORIGIN = 'https://cdn.jsdelivr.net';
const PYODIDE_PATH = '/pyodide/v314.0.8/full/';

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(APP_CACHE);
    const base = self.registration.scope;
    const files = ['index.html', 'styles.css', 'app.js', 'manifest.webmanifest', 'icon.svg'];
    await cache.addAll(files.map((file) => new Request(new URL(file, base), {cache: 'reload'})));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith('pystudio-lite-') && ![APP_CACHE, RUNTIME_CACHE].includes(key)).map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);

  // Cache the pinned Pyodide runtime and every runtime/package file fetched from its versioned CDN folder.
  if (url.origin === PYODIDE_ORIGIN && url.pathname.startsWith(PYODIDE_PATH)) {
    event.respondWith((async () => {
      const cache = await caches.open(RUNTIME_CACHE);
      const cached = await cache.match(request);
      if (cached) return cached;
      try {
        const response = await fetch(request);
        if (response && response.ok && response.type !== 'opaque') {
          try { await cache.put(request, response.clone()); } catch (error) { console.warn('Runtime cache write failed:', error); }
        }
        return response;
      } catch (error) {
        const fallback = await cache.match(request);
        if (fallback) return fallback;
        return new Response('این فایل هنوز در حافظه آفلاین ذخیره نشده است. یک‌بار با اینترنت موتور پایتون را بارگذاری کن.', {
          status: 503,
          headers: {'Content-Type': 'text/plain; charset=utf-8'}
        });
      }
    })());
    return;
  }

  if (url.origin === self.location.origin) {
    event.respondWith((async () => {
      const cache = await caches.open(APP_CACHE);
      if (request.mode === 'navigate') {
        try {
          const response = await fetch(request);
          if (response && response.ok) cache.put(request, response.clone()).catch(() => {});
          return response;
        } catch (_) {
          return (await cache.match(new URL('index.html', self.registration.scope))) || Response.error();
        }
      }
      const cached = await cache.match(request);
      if (cached) return cached;
      try {
        const response = await fetch(request);
        if (response && response.ok) cache.put(request, response.clone()).catch(() => {});
        return response;
      } catch (_) {
        return Response.error();
      }
    })());
  }
});
