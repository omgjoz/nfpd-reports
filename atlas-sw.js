/* NFPD Wildfire Atlas offline service worker.
 * Published at the site root: https://nederlandfire.report/atlas-sw.js
 * Registered only by wildfire-atlas.html, scope "./".
 *
 * - wildfire-atlas.html and seal.webp: network first, cached copy when offline.
 * - Basemap tiles (USGS, Esri, OpenStreetMap): cache first from nfpd-atlas-tiles-v1,
 *   otherwise network, storing good and opaque responses.
 * - Everything else (other site pages, GitHub PDF downloads) is not touched.
 */
'use strict';
var SW_VERSION = 'v1';
var SHELL_CACHE = 'nfpd-atlas-shell-' + SW_VERSION;
var TILE_CACHE = 'nfpd-atlas-tiles-v1';
var TILE_HOSTS = ['basemap.nationalmap.gov', 'server.arcgisonline.com', 'services.arcgisonline.com', 'tile.openstreetmap.org'];

function isShellAsset(url) {
  if (url.origin !== self.location.origin) return false;
  return /\/(wildfire-atlas\.html|seal\.webp)$/.test(url.pathname);
}
function isTile(url) {
  return TILE_HOSTS.indexOf(url.hostname) >= 0;
}

self.addEventListener('install', function (event) {
  event.waitUntil((async function () {
    var cache = await caches.open(SHELL_CACHE);
    var base = new URL('./', self.location.href);
    for (var i = 0, names = ['wildfire-atlas.html', 'seal.webp']; i < names.length; i++) {
      try {
        var res = await fetch(new URL(names[i], base).href, { cache: 'no-cache', credentials: 'same-origin' });
        if (res && res.ok) await cache.put(new URL(names[i], base).href, res);
      } catch (e) { /* offline at install time: cached later on first successful load */ }
    }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', function (event) {
  event.waitUntil((async function () {
    var keys = await caches.keys();
    await Promise.all(keys.map(function (k) {
      if (k.indexOf('nfpd-atlas-shell-') === 0 && k !== SHELL_CACHE) return caches.delete(k);
      return null;
    }));
    await self.clients.claim();
  })());
});

async function networkFirst(request) {
  var cache = await caches.open(SHELL_CACHE);
  try {
    var res = await fetch(request);
    if (res && res.ok) {
      var key = request.mode === 'navigate' ? new URL('./wildfire-atlas.html', self.location.href).href : request.url;
      cache.put(key, res.clone()).catch(function () {});
    }
    return res;
  } catch (e) {
    var hit = await cache.match(request, { ignoreSearch: true });
    if (!hit && request.mode === 'navigate') hit = await cache.match(new URL('./wildfire-atlas.html', self.location.href).href);
    if (hit) return hit;
    return new Response('Offline and this page is not saved yet. Open the Wildfire Atlas once while online.', {
      status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' }
    });
  }
}

// Tile <img> requests are no-cors, and browsers pad each stored opaque response to about 7 MB
// of quota, so a few dozen opaque tiles would exhaust storage. Fetch tiles with CORS instead
// (USGS, Esri and OSM all send Access-Control-Allow-Origin: *) and store the real response.
// Only if the CORS fetch fails is the original request used, and opaque results are not stored.
async function cacheFirstTile(request) {
  var cache = await caches.open(TILE_CACHE);
  var hit = await cache.match(request.url);
  if (hit) return hit;
  try {
    var res = await fetch(request.url, { mode: 'cors', credentials: 'omit' });
    if (res && res.ok) {
      cache.put(request.url, res.clone()).catch(function () {});
      return res;
    }
  } catch (e) { /* CORS not available: fall through */ }
  try {
    return await fetch(request);
  } catch (e) {
    return new Response('', { status: 504, statusText: 'Offline tile not cached' });
  }
}

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;
  var url;
  try { url = new URL(req.url); } catch (e) { return; }
  if (isTile(url)) { event.respondWith(cacheFirstTile(req)); return; }
  if (req.mode === 'navigate') {
    if (url.origin === self.location.origin && /\/wildfire-atlas\.html$/.test(url.pathname)) event.respondWith(networkFirst(req));
    return;
  }
  if (isShellAsset(url)) event.respondWith(networkFirst(req));
});

self.addEventListener('message', function (event) {
  var data = event.data || {};
  var port = event.ports && event.ports[0];
  if (data.type === 'NFPD_CACHE_TILES' && Array.isArray(data.urls)) {
    event.waitUntil((async function () {
      var cache = await caches.open(TILE_CACHE);
      var ok = 0, fail = 0;
      for (var i = 0; i < data.urls.length; i++) {
        var u = data.urls[i];
        try {
          if (await cache.match(u)) { ok++; continue; }
          var res = await fetch(u, { mode: 'cors', credentials: 'omit' });
          if (res && res.ok) { await cache.put(u, res); ok++; } else fail++;
        } catch (e) { fail++; }
      }
      if (port) port.postMessage({ ok: ok, fail: fail });
    })());
  } else if (data.type === 'NFPD_SW_VERSION') {
    if (port) port.postMessage({ version: SW_VERSION });
  }
});
