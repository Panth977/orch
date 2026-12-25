// The outbox: what the owner sends while the engine cannot be reached waits on this device and goes out by itself.
//
// Three kinds wait here: a main room message (chat.send), an R&D or Main agent message (rnd.send) and a form answer
// (question.answer). Each gets a client id and is kept in IndexedDB until the engine has it. The engine applies a
// client id once (lib/server.mjs once()), so sending again after a lost answer never makes a second message or a
// second answer.
//
//   OrchOutbox.put({ base, kind, args, files })  keep it, then try to send at once; files = [{ name, blob }] that
//                                                still have to be uploaded (they were attached offline)
//   OrchOutbox.flush()                            send what waits, in the order it was made (each scope in order)
//   OrchOutbox.list()                             every entry, oldest first (for the page to show)
//   OrchOutbox.discard(id)                        the owner gives up on one (drop(id) is the old name)
//   OrchOutbox.retry(id)                          the owner tries a refused one again
//   OrchOutbox.on(fn)                             told only when the list really changed: fn({ item?, sent?, result? })
//   OrchOutbox.whenSent(id, ms)                   'sent' once the engine has it, { error, at } if refused, else
//                                                'waiting' after ms (the toast after Send answers, X6)
//   OrchOutbox.sw                                 the service worker's save progress: saveNote, saveDone, progressOf
//
// An entry: { id, base, kind, args, status: waiting | sending | not-delivered, reason, files, at }. It also keeps
// the names the first outbox used (cid = id, name = kind, error = reason), so a page of either age reads it, and an
// entry the first outbox saved (no status) is read as waiting and sent.
//
// A refusal (the engine answered no: the question was settled, the thread deleted) keeps the engine's reason and is
// never sent again by itself. "Try later" (no engine, a proxy in between, 5xx) leaves it waiting and tells nobody:
// the 10 s flush of an empty or blocked outbox once told the page "changed" every time, and the page rebuilt the
// whole view and reloaded every video in it (1.0.0, ST4).
//
// A classic script: the page loads it before app.js, and the service worker loads it with importScripts so a
// browser that supports Background Sync sends the outbox even when no page is open.
(function (root) {
  const KINDS = ['chat.send', 'rnd.send', 'question.answer'];

  /** The entries in IndexedDB (the first outbox's database and store, so nothing it kept is lost). */
  function idbStore() {
    const DB = 'orch-outbox';
    const STORE = 'items';
    let dbp = null;
    const open = () => (dbp ??= new Promise((ok, no) => {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'cid' });
      r.onsuccess = () => ok(r.result);
      r.onerror = () => { dbp = null; no(r.error); };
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
    return {
      all: () => tx('readonly', (s) => s.getAll()).then((l) => l ?? []),
      get: (id) => tx('readonly', (s) => s.get(id)),
      put: (item) => tx('readwrite', (s) => s.put(item)),
      del: (id) => tx('readwrite', (s) => s.delete(id)),
    };
  }
  /** The same in memory: where there is no IndexedDB (the tests). */
  function memoryStore() {
    const m = new Map();
    const copy = (x) => JSON.parse(JSON.stringify(x));
    return { all: async () => [...m.values()].map(copy), get: async (id) => (m.has(id) ? copy(m.get(id)) : undefined), put: async (x) => { m.set(x.cid, copy(x)); }, del: async (id) => { m.delete(id); } };
  }

  /** An entry as both pages read it, whatever outbox saved it. */
  function norm(x) {
    const status = x.status === 'not-delivered' || (!x.status && x.error) ? 'not-delivered' : x.status === 'sending' ? 'sending' : 'waiting';
    const reason = status === 'not-delivered' ? (x.reason ?? x.error ?? 'Not delivered') : null;
    const kind = x.kind ?? x.name;
    return { ...x, id: x.cid, cid: x.cid, kind, name: kind, status, reason, error: reason, files: x.files ?? [] };
  }

  /** Is this an answer that says "try again later" (no engine, a proxy in between) rather than "no"? */
  const later = (status) => status === 0 || status === 408 || status === 429 || status >= 500;

  function create({ store = memoryStore(), fetch: send = (...a) => fetch(...a), now = () => Date.now() } = {}) {
    const fns = new Set();
    const tell = (e) => { for (const f of fns) { try { f(e); } catch {} } };
    const all = async () => (await store.all()).map(norm).sort((a, b) => a.seq - b.seq);
    // Discarded while a flush was sending it (here, or by the service worker's flush of the same database): never
    // written back, or it would come back after the owner removed it.
    const gone = new Set();
    const save = async (item) => { if (!gone.has(item.cid) && await store.get(item.cid)) await store.put(item); };
    let busy = null;
    let next = null;
    let seq = now();

    async function sendOne(item) {
      // Files attached offline go up first; each one that made it is remembered, so a retry does not upload it again.
      for (const f of item.files ?? []) {
        if (f.path) continue;
        let r;
        try { r = await send(`${item.base}/api/upload?name=${encodeURIComponent(f.name)}`, { method: 'POST', body: f.blob }); } catch { return 'later'; }
        if (later(r.status)) return 'later';
        // Only the engine's own answer counts: a captive portal's page is not an upload, and the file must stay.
        if (r.redirected || !/json/.test(r.headers?.get?.('content-type') ?? 'application/json')) return 'later';
        const j = await r.json().catch(() => ({}));
        if (!r.ok) return { error: j.error ?? `Upload failed (${r.status})` };
        if (typeof j.path !== 'string' || !j.path) return 'later';
        f.path = j.path;
        f.blob = null;
        await save(item);
      }
      const args = { ...item.args };
      if (item.files?.length) args.attachments = [...(args.attachments ?? []), ...item.files.map((f) => f.path)];
      let r;
      try { r = await send(`${item.base}/api/cmd`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: item.kind, args, cid: item.cid }) }); } catch { return 'later'; }
      if (later(r.status)) return 'later';
      // A project that is gone sends a POST on to orch's home page: refused. Any other answer that is not the engine's
      // JSON (a captive portal, a proxy's page) is "try later".
      if (r.redirected && /^\/(#|$)/.test(new URL(r.url, 'http://x').pathname + new URL(r.url, 'http://x').hash) && item.base) return { error: 'This project is no longer on this orch.' };
      if (r.redirected || !/json/.test(r.headers?.get?.('content-type') ?? 'application/json')) return 'later';
      const j = await r.json().catch(() => ({}));
      if (!r.ok) return { error: j.error ?? `Refused (${r.status})`, at: typeof j.at === 'string' ? j.at : null }; // at: the time a refusal names (I6)
      return { result: j.result };
    }

    /** Asked again while sending: one more round after this one, and the caller waits for that round too. */
    function flush() {
      if (busy) return (next ??= busy.catch(() => {}).then(() => { next = null; return flush(); }));
      busy = round().finally(() => { busy = null; });
      return busy;
    }
    async function round() {
      {
        const blocked = new Set(); // one scope waits as a whole: its entries keep their order
        for (const listed of await all()) {
          if (listed.status === 'not-delivered' || blocked.has(listed.base) || gone.has(listed.cid)) continue;
          // Read it again: the other context (page or service worker) may have sent, discarded or be sending it.
          const fresh = await store.get(listed.cid);
          if (!fresh) continue;
          const item = norm(fresh);
          if (item.status === 'not-delivered') continue;
          if (item.status === 'sending' && now() - Date.parse(item.tried_at ?? 0) < 30_000) { blocked.add(item.base); continue; }
          item.status = 'sending';
          item.tries = (item.tries ?? 0) + 1;
          item.tried_at = new Date(now()).toISOString();
          await save(item);
          const out = await sendOne(item);
          if (out === 'later') { item.status = 'waiting'; blocked.add(item.base); await save(item); continue; }
          if (gone.has(item.cid)) continue;
          if (out.error) {
            Object.assign(item, { status: 'not-delivered', reason: out.error, error: out.error, reason_at: out.at ?? null });
            await save(item);
            tell({ item: norm(item) });
            continue;
          }
          await store.del(item.cid);
          tell({ sent: norm(item), result: out.result });
        }
      }
    }

    async function put({ base, kind, name, args, files = [] }) {
      const k = kind ?? name;
      if (!KINDS.includes(k)) throw new Error(`The outbox does not keep ${k}`);
      const cid = `c-${now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      seq = Math.max(seq + 1, now());
      const item = { cid, seq, base: base ?? '', kind: k, name: k, args: args ?? {}, files, at: new Date(now()).toISOString(), tries: 0, status: 'waiting', reason: null, error: null };
      await store.put(item);
      tell({ item: norm(item) });
      flush().catch(() => {});
      return norm(item);
    }
    async function discard(id) {
      const had = (await store.all()).some((x) => x.cid === id);
      gone.add(id);
      await store.del(id);
      if (had) tell({});
    }
    async function retry(id) {
      const it = (await store.all()).find((x) => x.cid === id);
      if (!it) return;
      gone.delete(id);
      Object.assign(it, { status: 'waiting', reason: null, error: null });
      await save(it);
      tell({ item: norm(it) });
      await flush();
    }
    /** Did the engine take this entry? 'sent' once it has it, { error, at } when it refused it, 'waiting' when
     *  neither happened within ms (no engine, or one that does not answer in time: the answer stays in the outbox).
     *  The page's toast says "Answers sent" only on 'sent' (1.2.0 X6: an answer queued offline once toasted sent). */
    function whenSent(id, ms = 3000) {
      return new Promise((ok) => {
        let over = false;
        const done = (v) => { if (over) return; over = true; clearTimeout(t); fns.delete(f); ok(v); };
        const f = (e) => {
          if (e?.sent?.cid === id) done('sent');
          else if (e?.item?.cid === id && e.item.status === 'not-delivered') done({ error: e.item.reason, at: e.item.reason_at ?? null });
        };
        // Sent by another context (the service worker) tells nobody here: what is gone from the store was sent.
        const look = (late) => store.get(id).then((x) => {
          if (!x) return done('sent');
          const n = norm(x);
          if (n.status === 'not-delivered') return done({ error: n.reason, at: n.reason_at ?? null });
          if (late) done('waiting');
        }).catch(() => { if (late) done('waiting'); });
        const t = setTimeout(() => look(true), ms);
        fns.add(f);
        look(false); // it may have gone out before this was asked
      });
    }
    return { put, flush, list: all, discard, drop: discard, retry, whenSent, on: (f) => { fns.add(f); return () => fns.delete(f); } };
  }

  // The one progress shape of "Save everything now" (orch:save-all), here so the service worker that sends it
  // (web/sw.js, which loads this file) and the page that reads it (web/settings.js) cannot drift apart: 1.0.x's
  // swAsk in app.js waited for type: 'progress' while sw.js sent saving: true (1.1.0 S9). docs/offline.html has
  // the table. A note is { done, of, saving: true }; the last answer is { done, of, lastFullSave, saving: false }.
  const saveNote = (done, of) => ({ done, of, saving: true });
  const saveDone = (done, of, lastFullSave) => ({ done, of, lastFullSave, saving: false });
  /** The progress a message from the service worker carries ({ done, of }), or null when it is the final answer. */
  const progressOf = (m) => (m && m.saving === true && Number.isInteger(m.done) && Number.isInteger(m.of) ? { done: m.done, of: m.of } : null);
  const sw = { saveNote, saveDone, progressOf };

  const box = create({ store: typeof indexedDB !== 'undefined' ? idbStore() : memoryStore() });
  root.OrchOutbox = { ...box, create, memoryStore, KINDS, sw };

  // In a page: try again when the network comes back, when the page is looked at again, and every 10 s. A try that
  // changes nothing tells nothing, so none of these redraws the page.
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const go = () => { box.flush().catch(() => {}); };
    window.addEventListener('online', go);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) go(); });
    setInterval(go, 10_000);
    // Background Sync, where the browser has it: the service worker sends the outbox even with no page open.
    root.OrchOutbox.wake = () => navigator.serviceWorker?.ready.then((r) => r.sync?.register('orch-outbox')).catch(() => {});
    // The offline store (sw.js) saves every scope when a page opens, when the network is back and every 10 min:
    // service workers have no timers that last, so the page reminds it (it decides whether a save is due).
    const tick = (why) => navigator.serviceWorker?.ready.then((r) => r.active?.postMessage({ type: 'orch:tick', why })).catch(() => {});
    if (typeof navigator !== 'undefined' && navigator.serviceWorker && !location.pathname.startsWith('/demo')) {
      tick('open');
      window.addEventListener('online', () => tick('online'));
      document.addEventListener('visibilitychange', () => { if (!document.hidden) tick('shown'); });
      setInterval(() => tick('interval'), 60_000);
    }
  }
})(typeof self !== 'undefined' ? self : globalThis);
