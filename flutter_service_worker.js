'use strict';
// Sakinah offline cache, registered by index.html after the first frame (Flutter's own worker is deprecated
// and only unregisters itself). Build with `flutter build web --web-content-hash`, then put the build time in
// place of 20261219144457 here and in index.html (a changed file makes browsers install the new worker) and copy
// this file over flutter_service_worker.js too: phones that opened the first version still have that one.
//
// - The app starts from the phone, without waiting for the internet.
// - A new version is loaded in the background while the old one is used. Once it is whole, it is used from the
//   next start on, and the open page is told (it shows 'Update').
// - Files that did not change are taken over from the old version, so only new ones are loaded.
// - Everything the app has loaded from Google (engine, letters) is sent here by index.html and kept; the app's own
//   files are those of precache_manifest.json.
// - The Quran recitation (everyayah.com) is not stored: it needs the internet.

const BUILD = '20261219144457';
const CACHE = 'sakinah-' + BUILD;
const CORE = ['./', 'manifest.json', 'favicon.png', 'icons/Icon-192.png'];
const START = /(\/|index\.html|flutter_bootstrap\.js|manifest\.json|version\.json|precache_manifest\.json)$/;
const HOSTS = ['www.gstatic.com', 'fonts.gstatic.com', 'fonts.googleapis.com']; // engine and fonts
const WHOLE = new URL('whole', self.registration.scope).href; // in the cache once every file is there

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

// the files the open page has loaded
let filling = Promise.resolve();
self.addEventListener('message', (event) => {
  if (!Array.isArray(event.data)) return;
  filling = filling.then(() => fill(event.data)).catch(() => {});
  event.waitUntil(filling);
});

const outside = (url) => HOSTS.includes(new URL(url).hostname);

async function fill(loaded) {
  const cache = await caches.open(CACHE);
  const full = (path) => new URL(path, self.registration.scope).href;
  let complete = true;

  // the start files of exactly this version: the server may still hand out the old page for a while
  if (!(await cache.match(full('./')))) {
    const page = await fetch(full('./'), { cache: 'reload' });
    if (!page.ok || !(await page.clone().text()).includes(BUILD)) return;
    await cache.put(full('./'), page);
  }
  for (const path of CORE) {
    if (!(await cache.match(full(path)))) await cache.add(new Request(full(path), { cache: 'reload' })).catch(() => {});
  }

  const manifest = await (await fetch('precache_manifest.json', { cache: 'no-cache' })).json();
  const own = manifest.entries.filter((e) => e.urlHashed && !e.url.includes('NOTICES')).map((e) => full(e.url));
  for (const url of new Set([...loaded.filter(outside), ...own])) {
    if (await cache.match(url)) continue;
    const old = await caches.match(url); // unchanged since the last version
    try {
      if (old) await cache.put(url, old);
      else await cache.add(url);
    } catch (e) {
      complete = false;
    }
  }
  if (!complete) return; // the old version stays in use until this one is whole
  await cache.put(WHOLE, new Response(BUILD));
  for (const key of await caches.keys()) {
    if (key.startsWith('sakinah-') && key !== CACHE) await caches.delete(key);
  }
  for (const page of await self.clients.matchAll()) page.postMessage({ ready: BUILD });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const own = url.origin === self.location.origin;
  if (!own && !outside(req.url)) return; // recitation audio and other sites go straight to the network
  if (own && url.pathname.endsWith('precache_manifest.json')) return;
  if (own && url.pathname.includes('/voices/')) return; // kept by the page itself, see window.voices
  event.respondWith(own && (req.mode === 'navigate' || START.test(url.pathname)) ? start(req) : cacheFirst(req));
});

/** The page itself: from the newest version that is whole. */
async function start(req) {
  const own = await caches.open(CACHE);
  const keys = (await caches.keys()).filter((k) => k.startsWith('sakinah-') && k !== CACHE).reverse();
  if (await own.match(WHOLE)) keys.unshift(CACHE);
  else keys.push(CACHE);
  for (const key of keys) {
    const cache = await caches.open(key);
    const hit = (await cache.match(req, { ignoreSearch: true })) || (req.mode === 'navigate' ? await cache.match('./') : undefined);
    if (hit) return hit;
  }
  return fetch(req);
}

async function cacheFirst(req) {
  const hit = await caches.match(req); // also the previous version's
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) (await caches.open(CACHE)).put(req, res.clone());
  return res;
}
