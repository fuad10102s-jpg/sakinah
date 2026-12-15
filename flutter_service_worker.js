'use strict';
// Sakinah offline cache, registered by index.html after the first frame (Flutter's own worker is deprecated
// and only unregisters itself). Build with `flutter build web --web-content-hash`, then put the build time in
// place of 20261215133003 (a changed file makes browsers install the new worker) and copy this file over
// flutter_service_worker.js too: phones that opened the first version still have that one registered.
//
// - Everything the app has loaded (engine from www.gstatic.com, code, fonts) is sent here by index.html and
//   kept; the other hashed files of precache_manifest.json (the Quran text) are filled in in the background.
// - A new version takes over the files that did not change from the old cache, so only new ones are loaded.
// - index.html / flutter_bootstrap.js: network first (a new deploy is picked up when online).
// - Everything else: cache first (hashed names change when a file changes).
// - The Quran recitation (everyayah.com) is not stored: it needs the internet.

const CACHE = 'sakinah-20261215133003';
const FRESH = /(\/|index\.html|flutter_bootstrap\.js|manifest\.json|version\.json|precache_manifest\.json)$/;
const CORE = ['./', 'flutter_bootstrap.js', 'manifest.json', 'favicon.png', 'icons/Icon-192.png'];
const HOSTS = ['www.gstatic.com', 'fonts.gstatic.com', 'fonts.googleapis.com']; // engine and fonts

self.addEventListener('install', (event) => {
  self.skipWaiting();
  // one by one, so a single missing file does not cancel the rest
  event.waitUntil(caches.open(CACHE).then((cache) => Promise.all(CORE.map((u) => cache.add(u).catch(() => {})))));
});

self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

// the files the open page has loaded
self.addEventListener('message', (event) => {
  if (Array.isArray(event.data)) event.waitUntil(fill(event.data));
});

async function fill(loaded) {
  const cache = await caches.open(CACHE);
  let wanted = loaded.filter((u) => keep(new URL(u)) && !FRESH.test(new URL(u).pathname));
  let complete = true;
  try {
    const manifest = await (await fetch('precache_manifest.json', { cache: 'no-cache' })).json();
    const hashed = manifest.entries.filter((e) => e.urlHashed && !e.url.includes('NOTICES'));
    wanted = wanted.concat(hashed.map((e) => new URL(e.url, self.registration.scope).href));
  } catch (e) {
    complete = false; // offline: next time
  }
  for (const url of new Set(wanted)) {
    if (await cache.match(url)) continue;
    const old = await caches.match(url); // unchanged since the last version
    try {
      if (old) await cache.put(url, old);
      else await cache.add(url);
    } catch (e) {
      complete = false;
    }
  }
  if (!complete) return; // the old version's files stay until this one is whole
  for (const key of await caches.keys()) {
    if (key.startsWith('sakinah-') && key !== CACHE) await caches.delete(key);
  }
}

const keep = (url) => url.origin === self.location.origin || HOSTS.includes(url.hostname);

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (!keep(url)) return; // recitation audio and other sites go straight to the network

  if (req.mode === 'navigate' || (url.origin === self.location.origin && FRESH.test(url.pathname))) {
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
  const hit = await caches.match(req); // also the previous version's, while the new cache fills
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) (await caches.open(CACHE)).put(req, res.clone());
  return res;
}
