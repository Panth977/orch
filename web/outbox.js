// The outbox: messages written while the engine cannot be reached wait on this device and go out by themselves.
//
// Every message gets a client id (cid) and is kept in IndexedDB until the engine has it. The engine applies a cid
// once (lib/server.mjs once()), so sending again after a lost answer never makes a second message.
//
//   OrchOutbox.put({ base, name, args, files })  keep it, then try to send at once; files = [{ name, blob }] that
//                                                still have to be uploaded (they were attached offline)
//   OrchOutbox.flush()                            send everything that waits, oldest first (each scope in order)
//   OrchOutbox.list()                             what waits (for the page to show)
//   OrchOutbox.drop(cid) / retry(cid)             the owner gives up on one, or tries a failed one again
//   OrchOutbox.on(fn)                             told after every change: fn({ sent?, item? })
//
// A classic script: the page loads it before app.js, and the service worker loads it with importScripts so a
// browser that supports Background Sync sends the outbox even when no page is open.
(function (root) {
  const DB = 'orch-outbox';
  const STORE = 'items';
  let dbp = null;
  const open = () => (dbp ??= new Promise((ok, no) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'cid' });
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
  }));
  const tx = async (mode, fn) => {
    const db = await open();
    return new Promise((ok, no) => {
      const t = db.transaction(STORE, mode);
      const out = fn(t.objectStore(STORE));
      t.oncomplete = () => ok(out?.result ?? out);
      t.onerror = () => no(t.error);
    });
  };
  const all = () => tx('readonly', (s) => s.getAll()).then((l) => (l ?? []).sort((a, b) => a.seq - b.seq));
  const save = (item) => tx('readwrite', (s) => s.put(item));
  const del = (cid) => tx('readwrite', (s) => s.delete(cid));

  const fns = new Set();
  const tell = (e) => { for (const f of fns) { try { f(e); } catch {} } };
  const cidOf = () => `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  let busy = null;

  /** Is this an answer that says "try again later" (no engine, a proxy in between) rather than "no"? */
  const later = (status) => status === 0 || status === 408 || status === 429 || status >= 500;

  async function sendOne(item) {
    // Files attached offline go up first; each one that made it is remembered, so a retry does not upload it again.
    for (const f of item.files ?? []) {
      if (f.path) continue;
      let r;
      try { r = await fetch(`${item.base}/api/upload?name=${encodeURIComponent(f.name)}`, { method: 'POST', body: f.blob }); } catch { return 'later'; }
      if (later(r.status)) return 'later';
      const j = await r.json().catch(() => ({}));
      if (!r.ok) return { error: j.error ?? `upload failed (${r.status})` };
      f.path = j.path;
      f.blob = null;
      await save(item);
    }
    const args = { ...item.args };
    if (item.files?.length) args.attachments = [...(args.attachments ?? []), ...item.files.map((f) => f.path)];
    let r;
    try { r = await fetch(`${item.base}/api/cmd`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: item.name, args, cid: item.cid }) }); } catch { return 'later'; }
    if (later(r.status)) return 'later';
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return { error: j.error ?? `failed (${r.status})` };
    return { result: j.result };
  }

  async function flush() {
    if (busy) return busy;
    busy = (async () => {
      const blocked = new Set(); // one scope waits as a whole: its messages keep their order
      for (const item of await all()) {
        if (item.error || blocked.has(item.base)) continue;
        item.tries = (item.tries ?? 0) + 1;
        item.tried_at = new Date().toISOString();
        const out = await sendOne(item);
        if (out === 'later') { blocked.add(item.base); await save(item); continue; }
        if (out.error) { item.error = out.error; await save(item); tell({ item }); continue; }
        await del(item.cid);
        tell({ sent: item, result: out.result });
      }
    })().finally(() => { busy = null; });
    return busy;
  }

  let seq = Date.now();
  async function put({ base, name, args, files = [] }) {
    const item = { cid: cidOf(), seq: seq++, base, name, args, files, at: new Date().toISOString(), tries: 0, error: null };
    await save(item);
    tell({ item });
    flush().then(() => tell({}));
    return item;
  }
  async function drop(cid) { await del(cid); tell({}); }
  async function retry(cid) {
    const l = await all();
    const it = l.find((x) => x.cid === cid);
    if (it) { it.error = null; await save(it); }
    tell({});
    await flush();
    tell({});
  }

  root.OrchOutbox = { put, flush, list: all, drop, retry, on: (f) => { fns.add(f); return () => fns.delete(f); } };

  // In a page: try again when the network comes back, when the page is looked at again, and every 10 s.
  if (typeof window !== 'undefined') {
    const go = () => flush().then(() => tell({}));
    window.addEventListener('online', go);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) go(); });
    setInterval(go, 10_000);
    // Background Sync, where the browser has it: the service worker sends the outbox even with no page open.
    root.OrchOutbox.wake = () => navigator.serviceWorker?.ready.then((r) => r.sync?.register('orch-outbox')).catch(() => {});
  }
})(typeof self !== 'undefined' ? self : globalThis);
