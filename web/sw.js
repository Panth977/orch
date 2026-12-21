// The service worker: orch opens with no engine (the page from the cache, the last state it saw), and messages
// written meanwhile wait in the outbox (outbox.js) until the engine is back.
//
//   the page (any /, /p/<id>/, /demo/ address)   network first, else the cached page
//   its files (app.js, app.css, avatars ...)     network first (a new version shows at once), else the cache;
//                                                one copy for every project: /p/<id>/app.js is /app.js
//   GET /api/state                               network first, else the last copy of that scope
//   everything else (the API, media, uploads)    the network only
//   sync "orch-outbox"                           Background Sync: send the outbox
importScripts('/outbox.js');

const CACHE = 'orch-v1';
const SHELL = ['/', '/app.js', '/app.css', '/say.js', '/outbox.js', '/manifest.webmanifest', '/icon.svg', '/icon-192.png', '/icon-512.png',
  ...['developer', 'lead', 'main', 'panth', 'product-owner', 'qaqc', 'rnd', 'task-manager'].map((a) => `/avatars/${a}.svg`)];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => Promise.all(SHELL.map((u) => c.add(new Request(u, { cache: 'reload' })).catch(() => {})))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

/** The cache key of a page file: the same file for every project and the demo. */
function shellKey(url) {
  const p = url.pathname.replace(/^\/(?:p\/[^/]+|demo)(?=\/)/, '');
  return /\.(js|css|svg|png|webmanifest)$/.test(p) && !p.startsWith('/api/') ? p : null;
}

async function networkFirst(req, key) {
  const c = await caches.open(CACHE);
  try {
    const r = await fetch(req);
    if (r.ok) c.put(key, r.clone());
    return r;
  } catch (e) {
    const hit = await c.match(key);
    if (hit) return hit;
    throw e;
  }
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  // Only the app page itself (/, /p/<id>/, /demo/) is cached as the shell; other pages (docs, iframes) go to the network.
  if (req.mode === 'navigate') return /^\/((p\/[^/]+|demo)\/?)?$/.test(url.pathname) ? e.respondWith(networkFirst(req, '/')) : undefined;
  if (/\/api\/state$/.test(url.pathname)) return e.respondWith(networkFirst(req, url.pathname));
  const key = shellKey(url);
  if (key) return e.respondWith(networkFirst(req, key));
});

self.addEventListener('sync', (e) => {
  if (e.tag === 'orch-outbox') e.waitUntil(self.OrchOutbox.flush());
});
