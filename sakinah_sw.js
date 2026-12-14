'use strict';
// Sakinah offline cache, registered by index.html (Flutter's own worker is deprecated and only
// unregisters itself). Build with `flutter build web --no-web-resources-cdn --web-content-hash`,
// then put the build time in place of 20261214163010 (a changed file makes browsers install the new worker)
// and copy this file over flutter_service_worker.js too, in case Flutter's loader registers that one.
//
// - Install stays small and quick; once active, the engine (CanvasKit) and the hashed files of
//   precache_manifest.json (code, fonts, icons) are filled in the background, and every file the app
//   loads is kept as well.
// - index.html / flutter_bootstrap.js: network first (a new deploy is picked up when online).
// - Everything else, and Google Fonts: cache first (hashed names change when a file changes).
// - The Quran recitation (everyayah.com) is not stored: it needs the internet.

const VERSION = '20261214163010';
const CACHE = 'sakinah-' + VERSION;
const FRESH = /(\/|index\.html|flutter_bootstrap\.js|manifest\.json|version\.json|precache_manifest\.json)$/;
const CORE = ['./', 'flutter_bootstrap.js', 'manifest.json', 'favicon.png', 'icons/Icon-192.png'];
// the engine: Safari/Firefox use the first pair, Chrome/Edge/Android the chromium pair
const ENGINE = ['canvaskit/canvaskit.js', 'canvaskit/canvaskit.wasm', 'canvaskit/chromium/canvaskit.js', 'canvaskit/chromium/canvaskit.wasm'];

// one by one, so a single missing file does not cancel the rest
const store = (cache, urls) => Promise.all(urls.map((u) => cache.add(u).catch(() => {})));

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(caches.open(CACHE).then((cache) => store(cache, CORE)));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith('sakinah-') && key !== CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
  fillInBackground(); // not awaited: the app must not wait for it
});

async function fillInBackground() {
  try {
    const cache = await caches.open(CACHE);
    const res = await fetch('precache_manifest.json', { cache: 'no-cache' });
    const manifest = await res.json();
    const missing = [];
    for (const u of ENGINE) if (!(await cache.match(u))) missing.push(u);
    for (const e of manifest.entries) {
      if (e.urlHashed && !(await cache.match(e.url))) missing.push(e.url);
    }
    await store(cache, missing);
  } catch (e) {
    // offline or no manifest: files are still cached as the app loads them
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const same = url.origin === self.location.origin;
  const fonts = url.hostname === 'fonts.gstatic.com' || url.hostname === 'fonts.googleapis.com';
  if (!same && !fonts) return; // recitation audio and other sites go straight to the network

  if (req.mode === 'navigate' || (same && FRESH.test(url.pathname))) {
    event.respondWith(networkFirst(req));
  } else {
    event.respondWith(cacheFirst(req));
  }
});

async function networkFirst(req) {
  const cache = await caches.open(CACHE);
  try {
    const res = await fetch(req);
    if (res.ok) cache.put(req, res.clone());
    return res;
  } catch (e) {
    return (await cache.match(req, { ignoreSearch: true })) ||
        (req.mode === 'navigate' ? await cache.match('./') : undefined) ||
        Response.error();
  }
}

async function cacheFirst(req) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok || res.type === 'opaque') cache.put(req, res.clone());
  return res;
}
