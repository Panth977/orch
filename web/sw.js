// The service worker: orch opens with no engine. It keeps all the text of home and every project on this device,
// media once the owner opened it, and sends what waits in the outbox (outbox.js) when the engine is back.
//
//   the page (/, /p/<id>/, /demo/)            network first, else the saved page (one copy for every scope)
//   its files (app.js, app.css, avatars ...)  network first (a new version shows at once), else the saved copy;
//                                             one copy for every project: /p/<id>/app.js is /app.js
//   <scope>/api/state                         network first, else the saved payload of that scope
//   <scope>/api/docs, /api/persona, /logo/    network first, else the saved copy
//   <scope>/doc/<page>.html and its css       network first, else the saved copy ("Not saved offline yet" if none)
//   media: <scope>/media/*, <scope>/file/*,   saved when opened online; offline the saved copy, else a
//     a document's assets/ (TSVG videos)      placeholder ("This video was not saved offline ...")
//   /api/log, /api/stream, the demo's API     the network only, never saved
//   sync "orch-outbox"                        Background Sync: send the outbox
//
// What is saved without being opened: the payload of home and of every project that is not archived, every page of
// its Product Knowledge, release and QAQC documents (with their css), its persona memory and starter context, and the
// project logos. A full save runs when a page opens, at once when the engine is back, and every 10 minutes while
// online (the page asks: outbox.js posts "orch:tick"); a document page is written again only when it changed. The
// open page writes its own payload into "orch-v1" itself (web/app.js), within 5 s of each live update.
//
// Two caches: "orch-v1" holds the text (the name and keys the first service worker used, so what it saved stays and
// app.js may still write its payload there), "orch-media" the media. IndexedDB "orch-store" holds each media item's
// size and when it was last opened, each text entry's size and checksum, and the time of the last full save.
//
// The cap: everything orch saves for this address counts (its own count of the text and media it stores).
// Over 500 MB, media opened longest ago is removed until the total is at most 450 MB. Text is never removed; if text
// alone is over 500 MB every media item goes and Settings > Offline says so.
//
// Messages from the page ({ type, id }, replies on the MessageChannel port if one came, else to the page):
//   orch:usage        -> { textBytes, mediaBytes, mediaItems, lastFullSave, cap, textOver }
//   orch:save-all     -> { done, of, saving: true } per project, then { done, of, lastFullSave, saving: false }
//                        (one shape, made by OrchOutbox.sw in outbox.js; docs/offline.html has the table)
//   orch:clear-media  -> the usage after every media item is removed
//   orch:keep         { base, payload }: no page sends it today; still taken from an old page, saved within 5 s
//   orch:tick         { why: open | online | shown | interval }: a full save when one is due
importScripts('/outbox.js');

const TEXT = 'orch-v1';
const MEDIA = 'orch-media';
const MB = 1024 * 1024;
const CAP = 500 * MB;
const FLOOR = 450 * MB;
const EVERY = 10 * 60_000; // a full save while online
const WAIT = 4000; // how long a request waits for the engine before a saved copy answers (a phone off the tailnet hangs)
const PERSONAS = ['product-owner', 'task-manager', 'developer', 'qaqc', 'main', 'rnd'];
const SHELL = ['/', '/app.js', '/app.css', '/say.js', '/outbox.js', '/settings.js', '/install.js', '/files.js', '/files.css', '/leadmsg.js', '/leadmsg.css',
  '/manifest.webmanifest', '/icon.svg', '/icon-192.png', '/icon-512.png', '/icon-maskable-192.png', '/icon-maskable-512.png',
  ...['developer', 'lead', 'main', 'owner', 'panth', 'product-owner', 'qaqc', 'rnd', 'task-manager'].map((a) => `/avatars/${a}.svg`)]; // actor kind before 1.1.0: its 1.0 file name stays for pages cached by 1.0.3 to 1.1.1; 1.2.0 pages use owner.svg

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(TEXT).then((c) => Promise.all(SHELL.map((u) => c.add(new Request(u, { cache: 'reload' })).catch(() => {})))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('orch') && k !== TEXT && k !== MEDIA).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

// ── IndexedDB: sizes, opened times, the last full save ──────────────────────
let dbp = null;
const db = () => (dbp ??= new Promise((ok, no) => {
  const r = indexedDB.open('orch-store', 1);
  r.onupgradeneeded = () => {
    r.result.createObjectStore('media', { keyPath: 'url' });
    r.result.createObjectStore('text', { keyPath: 'url' });
    r.result.createObjectStore('kv', { keyPath: 'k' });
  };
  r.onsuccess = () => ok(r.result);
  r.onerror = () => { dbp = null; no(r.error); };
}));
async function idb(store, mode, fn) {
  const d = await db();
  return new Promise((ok, no) => {
    const t = d.transaction(store, mode);
    const q = fn(t.objectStore(store));
    t.oncomplete = () => ok(q?.result);
    t.onerror = () => no(t.error);
  });
}
const getAll = (s) => idb(s, 'readonly', (o) => o.getAll()).then((l) => l ?? []);
const get = (s, k) => idb(s, 'readonly', (o) => o.get(k));
const put = (s, v) => idb(s, 'readwrite', (o) => o.put(v));
const del = (s, k) => idb(s, 'readwrite', (o) => o.delete(k));
const kv = async (k) => (await get('kv', k).catch(() => null))?.v ?? null;
const setKv = (k, v) => put('kv', { k, v });

// ── what a request is ───────────────────────────────────────────────────────
/** The cache key of a page file: the same file for every project and the demo. */
function shellKey(url) {
  const p = url.pathname.replace(/^\/(?:p\/[^/]+|demo)(?=\/)/, '');
  return /\.(js|css|svg|png|webmanifest)$/.test(p) && !p.startsWith('/api/') && !p.startsWith('/doc/') && !p.startsWith('/file/') && !p.startsWith('/logo/') ? p : null;
}
/** A document file that is text (a page or its css) rather than media (videos and pictures in assets/). */
const docText = (p) => /\.css$/i.test(p) || (/\.html?$/i.test(p) && !/\/assets\//.test(p));
const mediaKind = (p) => /\.html?$/i.test(p) ? 'video' : /\.(png|jpe?g|webp|gif|svg)$/i.test(p) ? 'picture' : 'file';
const keyOf = (u) => { const x = new URL(u, location.origin); return x.pathname + x.search; };

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  const p = url.pathname;
  // The app page itself (/, /p/<id>/, /demo/) is saved once as the shell.
  if (req.mode === 'navigate' && /^\/((p\/[^/]+|demo)\/?)?$/.test(p)) return e.respondWith(netFirst(e, req, '/'));
  if (p === '/demo' || p.startsWith('/demo/')) { const k = shellKey(url); return k ? e.respondWith(netFirst(e, req, k)) : undefined; }
  if (p.startsWith('/logo/')) return e.respondWith(netFirst(e, req, keyOf(req.url), { loose: true }));
  const m = p.match(/^(\/p\/[^/]+)?(\/.*)$/);
  const rest = m[2];
  if (rest === '/api/stream') return e.waitUntil(back()); // never saved; a page reconnecting may mean the engine is back
  if (rest.startsWith('/api/log/')) return; // never saved
  if (rest === '/api/state') return e.respondWith(netFirst(e, req, p));
  if (rest === '/api/docs' || rest === '/api/persona' || rest === '/api/memory') return e.respondWith(netFirst(e, req, keyOf(req.url)));
  if (rest.startsWith('/doc/')) {
    if (/\.css$/i.test(rest)) return e.respondWith(netFirst(e, req, p));
    if (docText(rest)) return e.respondWith(netFirst(e, req, p, { doc: true }));
    return e.respondWith(openMedia(e, req, p, mediaKind(rest), false));
  }
  if (rest.startsWith('/media/')) return e.respondWith(openMedia(e, req, p, 'video', true));
  if (rest.startsWith('/file/')) return e.respondWith(openMedia(e, req, p, mediaKind(rest), true));
  const key = shellKey(url);
  if (key) return e.respondWith(netFirst(e, req, key));
});

self.addEventListener('sync', (e) => {
  if (e.tag === 'orch-outbox') e.waitUntil(self.OrchOutbox.flush());
});

/** The network, or after WAIT (or at once when the engine is away) the saved copy. Text is saved as it passes. */
// A document page is special: the engine serves it sandboxed (an opaque origin), and the browser sends what such a
// page loads itself (its css, the TSVG video in its assets/) past the service worker. So opening a page online saves
// the media it shows, and a saved page is served with its css and media inside it (or the placeholder).
async function netFirst(e, req, key, { loose = false, doc = false } = {}) {
  const c = await caches.open(TEXT);
  const hit = c.match(key, loose ? { ignoreSearch: true } : undefined).catch(() => null);
  // Built only when the saved copy is really served: a document's offline copy reads and inlines its media.
  let built = null;
  const saved = () => (built ??= hit.then((h) => (h && doc ? selfContained(h, key).catch(() => h) : h)));
  const net = fetch(req).then(async (r) => {
    if (r.status >= 500 && await hit) throw new Error(`engine answered ${r.status}`); // a proxy's 502: the saved copy
    if (r.ok && r.status === 200 && r.type === 'basic') {
      e.waitUntil(saveText(c, key, r.clone()).catch(() => {}));
      if (doc && req.mode === 'navigate') e.waitUntil(r.clone().text().then((t) => saveDocMedia(key, t)).catch(() => {}));
    }
    return r;
  });
  try {
    const first = await Promise.race([net, hit.then((h) => h ? new Promise((ok) => setTimeout(() => ok(null), WAIT)) : new Promise(() => {}))]);
    if (first) return first;
    e.waitUntil(net.catch(() => {})); // slow engine: the saved copy now, the fresh one saved when it comes
    return await saved();
  } catch (err) {
    away = true;
    const h = await saved();
    if (h) return h;
    if (doc) return placeholder('page');
    throw err;
  }
}

async function saveText(c, key, r) {
  const blob = await r.blob();
  await c.put(key, new Response(blob, { status: r.status, statusText: r.statusText, headers: r.headers }));
  await put('text', { url: key, bytes: blob.size, sum: null, at: Date.now() }).catch(() => {});
}

// ── media: saved when opened online, removed by the cap, oldest opened first ──
async function openMedia(e, req, key, kind, fixed) {
  const c = await caches.open(MEDIA);
  const hit = await c.match(key, { ignoreSearch: true });
  const fromSaved = () => { e.waitUntil(touch(key)); return ranged(req, hit); };
  // A /media/ or /file/ name is never reused: the saved copy is the file. A document's assets/ can be rewritten.
  if (hit && fixed) return fromSaved();
  try {
    const net = fetch(req);
    const r = hit ? await Promise.race([net, new Promise((ok) => setTimeout(() => ok(null), WAIT))]) : await net;
    if (!r) return fromSaved();
    if (r.status === 200 && r.type === 'basic') e.waitUntil(saveMedia(key, r.clone()).catch(() => {}));
    return r;
  } catch {
    if (hit) return fromSaved();
    return placeholder(kind);
  }
}
/** A saved file for a request that asks for part of it (audio and video do; Safari plays nothing else). */
async function ranged(req, hit) {
  const m = (req.headers.get('range') ?? '').match(/^bytes=(\d*)-(\d*)$/);
  if (!m || (!m[1] && !m[2])) return hit;
  const blob = await hit.blob();
  const size = blob.size;
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (start >= size || start > end) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
  const h = new Headers(hit.headers);
  h.set('content-range', `bytes ${start}-${end}/${size}`);
  h.set('content-length', String(end - start + 1));
  h.set('accept-ranges', 'bytes');
  return new Response(blob.slice(start, end + 1), { status: 206, headers: h });
}
/** The pictures and videos a document page shows (its iframes and images under the same document folder). */
function docMediaOf(key, html) {
  const out = [];
  for (const m of html.matchAll(/<(?:iframe|img|video|audio|source)\b[^>]*?\ssrc=["']([^"']+)["']/gi)) {
    const k = docPath(key, m[1]);
    if (k && !docText(k)) out.push(k);
  }
  return [...new Set(out)];
}
const docPath = (key, src) => {
  try {
    const u = new URL(src, location.origin + key);
    return u.origin === location.origin && /^(\/p\/[^/]+)?\/doc\//.test(u.pathname) ? u.pathname : null;
  } catch { return null; }
};
async function saveDocMedia(key, html) {
  const c = await caches.open(MEDIA);
  // Fetched again each time the page is opened online: a document's assets/ can be rewritten under the same name.
  for (const k of docMediaOf(key, html)) {
    const r = await fetch(k, { cache: 'no-cache' }).catch(() => null);
    if (r?.status === 200) await saveMedia(k, r).catch(() => {});
    else if (await c.match(k)) await touch(k);
  }
}
/** A saved document page with its css, videos and pictures inside it, so it shows offline as it did online. */
async function selfContained(hit, key) {
  let html = await hit.text();
  const text = await caches.open(TEXT);
  const media = await caches.open(MEDIA);
  const swap = async (re, fn) => {
    const parts = [];
    let at = 0;
    for (const m of html.matchAll(re)) { parts.push(html.slice(at, m.index), await fn(m)); at = m.index + m[0].length; }
    parts.push(html.slice(at));
    html = parts.join('');
  };
  const attr = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  await swap(/<link\b[^>]*\brel=["']?stylesheet["']?[^>]*>/gi, async (m) => {
    const k = docPath(key, m[0].match(/\shref=["']([^"']+)["']/i)?.[1] ?? '');
    const css = k && await text.match(k);
    return css ? `<style>${(await css.text()).replace(/<\/style/gi, '<\\/style')}</style>` : m[0];
  });
  await swap(/<(iframe|img)\b[^>]*?\ssrc=["']([^"']+)["'][^>]*>/gi, async (m) => {
    const k = docPath(key, m[2]);
    if (!k || docText(k)) return m[0];
    const got = await media.match(k);
    if (got) touch(k);
    const src = /\ssrc=["'][^"']+["']/i;
    // A function, not a string: a video's own code holds "$'" and "$&", which a replacement string would expand.
    const to = (v) => m[0].replace(src, () => v);
    if (m[1].toLowerCase() === 'iframe') return to(` srcdoc="${attr(got ? await got.text() : placeholderHtml('video'))}"`);
    if (!got) return to(` src="data:image/svg+xml,${encodeURIComponent(placeholderSvg('picture'))}"`);
    const b = new Uint8Array(await got.arrayBuffer());
    let bin = '';
    for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode(...b.subarray(i, i + 0x8000));
    return to(` src="data:${got.headers.get('content-type') ?? 'image/png'};base64,${btoa(bin)}"`);
  });
  const h = new Headers(hit.headers);
  h.delete('content-length');
  h.set('x-orch-offline', 'saved');
  return new Response(html, { status: 200, headers: h });
}
const touch = (url) => get('media', url).then((m) => m && put('media', { ...m, at: Date.now() })).catch(() => {});

// Every change to the media (a save, the cap, clearing) runs in this one line, so a clear never leaves a record of a
// file that is half saved.
let capChain = Promise.resolve();
const inLine = (fn) => (capChain = capChain.then(fn, fn));
async function saveMedia(key, r) {
  const blob = await r.blob();
  await inLine(async () => {
    const c = await caches.open(MEDIA);
    await c.put(key, new Response(blob, { status: r.status, statusText: r.statusText, headers: r.headers }));
    await put('media', { url: key, bytes: blob.size, at: Date.now() });
  });
  return enforceCap();
}
const clearMedia = () => inLine(async () => { await dropAllMedia(); await setKv('textOver', false); });
/** One at a time: over 500 MB, media opened longest ago goes until the total is at most 450 MB. */
function enforceCap() {
  return inLine(async () => {
    const u = await usage();
    if (u.textBytes > CAP) { await dropAllMedia(); await setKv('textOver', true); return; }
    if (u.textOver) await setKv('textOver', false);
    const total = u.textBytes + u.mediaBytes;
    if (total <= CAP) return;
    let excess = total - FLOOR;
    const c = await caches.open(MEDIA);
    for (const m of (await getAll('media')).sort((a, b) => a.at - b.at)) {
      if (excess <= 0) break;
      await c.delete(m.url, { ignoreSearch: true });
      await del('media', m.url);
      excess -= m.bytes;
    }
  }).catch(() => {});
}
async function dropAllMedia() {
  await caches.delete(MEDIA);
  await idb('media', 'readwrite', (o) => o.clear());
}

/** What is saved: the text orch keeps (its own count of the text cache) and the media it keeps. */
// Not navigator.storage.estimate(): Chromium keeps the old number after a whole cache is deleted until the browser
// restarts, so cleared media showed up as text, the total did not come down and the text warning could turn on
// (1.0.0 F32). Counting what is stored moves the moment it changes.
async function usage() {
  const media = await getAll('media').catch(() => []);
  const mediaBytes = media.reduce((s, m) => s + (m.bytes || 0), 0);
  const textBytes = await textTally();
  return { textBytes, mediaBytes, mediaItems: media.length, lastFullSave: await kv('lastFullSave'), cap: CAP, textOver: textBytes > CAP || !!(await kv('textOver')) };
}
/** The bytes of every entry in the text cache: the size recorded when it was saved, else measured once and recorded. */
// The open page's payload (/api/state) is also written by app.js straight into the cache, so its record can be old:
// it is always measured.
async function textTally() {
  let c;
  try { c = await caches.open(TEXT); } catch { return 0; }
  const known = new Map((await getAll('text').catch(() => [])).map((t) => [t.url, t]));
  let n = 0;
  for (const req of await c.keys().catch(() => [])) {
    const key = keyOf(req.url);
    const was = known.get(key);
    if (was && Number.isFinite(was.bytes) && !/\/api\/state$/.test(new URL(req.url).pathname)) { n += was.bytes; continue; }
    const r = await c.match(req).catch(() => null);
    const bytes = r ? (await r.blob().catch(() => null))?.size ?? 0 : 0;
    n += bytes;
    if (!was || was.bytes !== bytes) await put('text', { url: key, bytes, sum: null, at: Date.now() }).catch(() => {});
  }
  return n;
}

// What shows in place of something that was not saved (the release document's wording).
const NOT_SAVED = { video: 'This video was not saved offline.', picture: 'This picture was not saved offline.', file: 'This file was not saved offline.', page: 'Not saved offline yet.' };
const placeholderSvg = (kind) => `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="200" viewBox="0 0 480 200"><rect width="480" height="200" rx="12" fill="#8883"/><text x="240" y="92" font-family="system-ui,sans-serif" font-size="18" text-anchor="middle" fill="#888">${NOT_SAVED[kind]}</text><text x="240" y="122" font-family="system-ui,sans-serif" font-size="16" text-anchor="middle" fill="#888">It opens when orch is back.</text></svg>`;
const placeholderHtml = (kind) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>html{color-scheme:light dark}body{margin:0;min-height:100vh;display:grid;place-items:center;font:15px/1.5 system-ui,sans-serif;color:#888;text-align:center;padding:16px;box-sizing:border-box}</style><p>${NOT_SAVED[kind]}<br>It opens when orch is back.</p>`;
function placeholder(kind) {
  const h = { 'x-orch-offline': 'not-saved', 'cache-control': 'no-store' };
  if (kind === 'picture') return new Response(placeholderSvg(kind), { status: 200, headers: { ...h, 'content-type': 'image/svg+xml' } });
  if (kind === 'file') return new Response(`${NOT_SAVED.file} It opens when orch is back.`, { status: 504, headers: { ...h, 'content-type': 'text/plain; charset=utf-8' } });
  return new Response(placeholderHtml(kind), { status: 200, headers: { ...h, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': 'sandbox' } });
}

// ── the full save: home and every project that is not archived ──────────────
/** A quick checksum, to write a document page again only when it changed. */
function sum(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return `${(h >>> 0).toString(36)}-${s.length}`;
}
/** Runs fns with at most n at once, so the page's own requests still get a connection (OF9). */
async function pool(fns, n) {
  let i = 0;
  const go = async () => { while (i < fns.length) { const f = fns[i++]; await f().catch(() => {}); } };
  await Promise.all(Array.from({ length: Math.min(n, fns.length) }, go));
}
const getJson = async (url) => {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 20_000);
  try {
    const r = await fetch(url, { signal: ctl.signal, cache: 'no-store' });
    if (!r.ok || !/json/.test(r.headers.get('content-type') ?? '')) throw new Error(`${url}: ${r.status}`);
    return { text: await r.text(), headers: r.headers };
  } finally { clearTimeout(t); }
};
/** Writes a text entry only when it changed. */
async function keepText(c, key, text, headers) {
  const s = sum(text);
  const was = await get('text', key).catch(() => null);
  if (was?.sum === s && await c.match(key)) return false;
  await c.put(key, new Response(text, { status: 200, headers }));
  await put('text', { url: key, bytes: new Blob([text]).size, sum: s, at: Date.now() });
  return true;
}
const docUrl = (base, p) => `${base}/doc/${p.split('/').map(encodeURIComponent).join('/')}`;
const dirOf = (p) => p.split('/').slice(0, -1).join('/');

/** One scope: its payload, documents, memory pages and logos. Returns the payload. */
async function saveScope(base, payload = null) {
  const c = await caches.open(TEXT);
  if (!payload) {
    const j = await getJson(`${base}/api/state`);
    payload = JSON.parse(j.text);
    if (payload.mode === 'demo') return payload;
    await keepText(c, `${base}/api/state`, j.text, { 'content-type': 'application/json' });
  }
  const st = payload.state ?? {};
  const jobs = [];
  const json = (url) => jobs.push(async () => { const j = await getJson(url); await keepText(c, keyOf(url), j.text, { 'content-type': 'application/json' }); return j; });
  const roles = new Set([...(base ? PERSONAS : ['main', 'rnd']), ...(st.agents ?? []).map((a) => a.role).filter((r) => /^[a-z-]+$/.test(r ?? ''))]);
  for (const r of roles) json(`${base}/api/persona?persona=${encodeURIComponent(r)}`);
  for (const p of payload.projects ?? []) if (!p.archived && p.logo?.file) jobs.push(() => fetch(`/logo/${encodeURIComponent(p.id)}?v=${p.logo.v ?? 0}`).then(async (r) => { if (r.ok) await saveText(c, keyOf(r.url), r); }));
  if (base) {
    // Documents: the Product Knowledge, every release document and every QAQC document, each folder's pages.
    const lists = [`${base}/api/docs`];
    const single = new Set();
    for (const r of st.releases ?? []) {
      if (r.doc) lists.push(`${base}/api/docs?dir=${encodeURIComponent(dirOf(r.doc))}`);
      for (const q of r.qaqc ?? []) if (q.doc) { single.add(q.doc); lists.push(`${base}/api/docs?dir=${encodeURIComponent(dirOf(q.doc))}`); }
    }
    const pages = new Set(single);
    await pool([...new Set(lists)].map((u) => async () => {
      const j = await getJson(u);
      await keepText(c, keyOf(u), j.text, { 'content-type': 'application/json' });
      for (const p of JSON.parse(j.text).pages ?? []) pages.add(p);
    }), 3);
    const css = new Set();
    for (const p of pages) if (/\.html?$/i.test(p) && !/\/assets\//.test(p)) jobs.push(() => saveDoc(c, docUrl(base, p), css));
    await pool(jobs.splice(0), 3);
    for (const u of css) jobs.push(() => saveDoc(c, u, null));
  }
  await pool(jobs, 3);
  return payload;
}
/** A document page (or its css), written only when it changed; the stylesheets it links are collected. */
async function saveDoc(c, url, css) {
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) return;
  const text = await r.text();
  await keepText(c, keyOf(url), text, r.headers);
  if (!css) return;
  for (const m of text.matchAll(/<link\b[^>]*rel=["']?stylesheet[^>]*>/gi)) {
    const href = m[0].match(/href=["']([^"']+)["']/i)?.[1];
    if (!href) continue;
    const u = new URL(href, new URL(url, location.origin));
    if (u.origin === location.origin && u.pathname.includes('/doc/')) css.add(u.pathname);
  }
}

let saving = null;
const watchers = new Set();
/** Home, then every project that is not archived; a project that is archived or gone loses its saved text. */
function saveAll() {
  if (saving) return saving;
  saving = (async () => {
    const tell = (x) => { for (const w of watchers) { try { w(x); } catch {} } };
    // An outbox.js from before 1.1.0 kept by the browser has no OrchOutbox.sw: the same shape, written once more.
    const note = self.OrchOutbox?.sw ?? { saveNote: (done, of) => ({ done, of, saving: true }), saveDone: (done, of, lastFullSave) => ({ done, of, lastFullSave, saving: false }) };
    const home = await saveScope('');
    const live = (home.projects ?? []).filter((p) => !p.archived);
    const of = live.length;
    tell(note.saveNote(0, of));
    let done = 0;
    for (const p of live) {
      await saveScope(`/p/${encodeURIComponent(p.id)}`).catch(() => {});
      done += 1;
      tell(note.saveNote(done, of));
    }
    await forget(new Set(live.map((p) => `/p/${encodeURIComponent(p.id)}`)));
    const at = new Date().toISOString();
    await setKv('lastFullSave', at);
    tell(note.saveDone(done, of, at));
    return at;
  })().finally(() => { saving = null; });
  return saving;
}
/** Removes what was saved for projects that are archived or gone (never the demo, never saved anyway). */
async function forget(keepBases) {
  const c = await caches.open(TEXT);
  for (const req of await c.keys()) {
    const p = new URL(req.url).pathname;
    const b = p.match(/^\/p\/[^/]+/)?.[0];
    // The demo's payload the first service worker kept: the demo is never saved.
    if ((b && !keepBases.has(b)) || p.startsWith('/demo/api/')) { await c.delete(req); await del('text', keyOf(req.url)).catch(() => {}); }
  }
}

// ── the engine comes back ───────────────────────────────────────────────────
// A page whose engine went away retries its live stream every few seconds; the first retry that finds the engine
// starts a full save at once.
let away = false;
let probed = 0;
async function back() {
  if (!away || Date.now() - probed < 3000) return;
  probed = Date.now();
  try {
    const r = await fetch('/api/state', { cache: 'no-store' });
    if (!r.ok) return;
    away = false;
    await tick('online');
  } catch {}
}

// ── messages from the page ──────────────────────────────────────────────────
const keeps = new Map(); // base -> { payload, timer }
self.addEventListener('message', (e) => {
  const m = e.data ?? {};
  if (typeof m.type !== 'string' || !m.type.startsWith('orch:')) return;
  const reply = (x) => { const to = e.ports?.[0] ?? e.source; try { to?.postMessage({ type: m.type, id: m.id ?? null, ...x }); } catch {} };
  if (m.type === 'orch:usage') return e.waitUntil(usage().then(reply));
  if (m.type === 'orch:clear-media') return e.waitUntil(clearMedia().then(usage).then(reply));
  if (m.type === 'orch:save-all') {
    const w = (x) => reply(x);
    watchers.add(w);
    return e.waitUntil(saveAll().catch((err) => reply({ saving: false, error: String(err?.message ?? err) })).finally(() => watchers.delete(w)));
  }
  if (m.type === 'orch:tick') return e.waitUntil(tick(m.why));
  if (m.type === 'orch:keep') {
    const base = typeof m.base === 'string' ? m.base : null;
    if (base == null || !(base === '' || /^\/p\/[^/]+$/.test(base)) || !m.payload?.state || m.payload.stale || m.payload.mode === 'demo') return;
    const k = keeps.get(base) ?? {};
    k.payload = m.payload;
    if (!k.done) k.done = new Promise((ok) => { k.timer = setTimeout(() => { keeps.delete(base); keepNow(base, k.payload).finally(ok); }, 1500); });
    keeps.set(base, k);
    e.waitUntil(k.done);
  }
});
async function keepNow(base, payload) {
  const c = await caches.open(TEXT).catch(() => null);
  if (c) await keepText(c, `${base}/api/state`, JSON.stringify(payload), { 'content-type': 'application/json' }).catch(() => {});
}
let lastTry = 0;
/** A full save when one is due: a page opened (not twice in 30 s), the engine came back, or 10 min went by. */
async function tick(why) {
  const since = Date.now() - lastTry;
  const last = Date.parse(await kv('lastFullSave') ?? '') || 0;
  const due = why === 'online' ? true : why === 'open' ? since > 30_000 : Date.now() - last > EVERY - 30_000 && since > 60_000;
  if (!due || saving) return saving;
  lastTry = Date.now();
  return saveAll().catch(() => { away = true; });
}
