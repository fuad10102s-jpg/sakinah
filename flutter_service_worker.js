'use strict';
// Sakinah offline cache, registered by index.html after the first frame (Flutter's own worker is deprecated
// and only unregisters itself). Build with `flutter build web --web-content-hash`, then put the build time in
// place of 20261229103614 here and in index.html (a changed file makes browsers install the new worker) and copy
// this file over flutter_service_worker.js too: phones that opened the first version still have that one.
//
// - The app starts from the phone, without waiting for the internet.
// - A new version is loaded in the background while the old one is used. Once it is whole, it is used from the
//   next start on, and the open page is told (it shows how far it is, and then 'Update').
// - Files that did not change are taken over from the old version, so only new ones are loaded.
// - Everything the app has loaded from Google (engine, letters) is sent here by index.html and kept; the app's own
//   files are those of precache_manifest.json.
// - The Quran recitation (everyayah.com) is not stored: it needs the internet.

const BUILD = '20261229103614';
const CACHE = 'sakinah-' + BUILD;
const CORE = ['./', 'manifest.json', 'favicon.png', 'icons/Icon-192.png'];
const START = /(\/|index\.html|flutter_bootstrap\.js|manifest\.json|version\.json|precache_manifest\.json)$/;
const HOSTS = ['www.gstatic.com', 'fonts.gstatic.com', 'fonts.googleapis.com']; // engine and fonts
const LIST = new URL('precache_manifest.json', self.registration.scope).href;
const WHOLE = new URL('whole', self.registration.scope).href; // in the cache once every file is there

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

// a still newer worker has come: this one stops, for that one waits until it is done
let used = false, over = false, coming = null; // the pages use it; it stops; the file that is loaded
self.registration.addEventListener('updatefound', () => {
  if (!used) return; // it is the new one itself
  over = true;
  if (coming) coming.abort();
});

// the files the open page has loaded
const loaded = new Set();
let filling = null, again = false;
self.addEventListener('message', (event) => {
  if (!Array.isArray(event.data)) return;
  used = true;
  event.data.forEach((url) => loaded.add(url));
  if (filling) again = true;
  else filling = fillAll();
  event.waitUntil(filling);
});

async function fillAll() {
  for (let tries = 0; tries < 30 && !over; ) {
    again = false;
    if (await fill().catch(() => false)) {
      if (!again) break;
    } else { // the internet went away
      tries++;
      await new Promise((go) => setTimeout(go, 4000));
    }
  }
  filling = null;
}

async function tell(what) {
  for (const page of await self.clients.matchAll()) page.postMessage({ build: BUILD, ...what });
}

const outside = (url) => HOSTS.includes(new URL(url).hostname);

/** True when every file is there. */
async function fill() {
  const cache = await caches.open(CACHE);
  const full = (path) => new URL(path, self.registration.scope).href;
  let complete = true;

  // the start files of exactly this version: the server may still hand out the old page for a while, or a newer one
  if (!(await cache.match(full('./')))) {
    const page = await fetch(full('./'), { cache: 'reload' }), list = await fetch(LIST, { cache: 'reload' });
    if (!page.ok || !list.ok) return false;
    const text = await page.clone().text(), files = (await list.clone().json()).entries;
    if (!text.includes(BUILD) || !files.some((e) => e.url.startsWith('main.dart.') && text.includes(e.url))) return false;
    await cache.put(LIST, list);
    await cache.put(full('./'), page);
  }
  for (const path of CORE) {
    if (!(await cache.match(full(path)))) await cache.add(new Request(full(path), { cache: 'reload' })).catch(() => {});
  }

  const manifest = await (await cache.match(LIST)).json();
  const own = new Map(manifest.entries.filter((e) => e.urlHashed && !e.url.includes('NOTICES')).map((e) => [full(e.url), e.size]));
  const missing = [];
  for (const url of new Set([...[...loaded].filter(outside), ...own.keys()])) {
    if (await cache.match(url)) continue;
    const old = await caches.match(url); // unchanged since the last version
    if (old) await cache.put(url, old);
    else missing.push(url);
  }
  const all = missing.reduce((n, url) => n + (own.get(url) || 0), 0);
  let got = 0, told = -1;
  for (const url of missing) {
    if (over) return false;
    coming = new AbortController();
    let timer;
    const alarm = () => { // the internet stands still
      clearTimeout(timer);
      timer = setTimeout(() => coming.abort(), 20000);
    };
    alarm();
    try {
      const res = await fetch(url, { signal: coming.signal });
      if (!res.ok) throw 0;
      const kept = cache.put(url, res.clone());
      for (const reader = res.body.getReader(); ; ) {
        const { done, value } = await reader.read();
        if (done) break;
        alarm();
        if (own.has(url)) got += value.length;
        const part = Math.floor((100 * got) / (all || 1));
        if (part > told) tell({ part: (told = part) });
      }
      await kept;
    } catch (e) {
      complete = false;
    }
    clearTimeout(timer);
  }
  if (!complete) return false; // the old version stays in use until this one is whole
  await cache.put(WHOLE, new Response(BUILD));
  for (const key of await caches.keys()) {
    if (key.startsWith('sakinah-') && key !== CACHE) await caches.delete(key);
  }
  await tell({ ready: true });
  return true;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const own = url.origin === self.location.origin;
  if (!own && !outside(req.url)) return; // recitation audio and other sites go straight to the network
  if (own && /(precache_manifest|app)\.json$/.test(url.pathname)) return;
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
