// File chips, the lightbox and the right rail's body (1.2.0 C1, C3, C4): window.orchFiles, mounted by web/app.js.
// web/app.js draws the html these functions return with its keyed morph (put), so the html depends only on the
// input: the same files give the same html, and nothing here sets a class on a node the morph owns (a class set
// on a live node is undone by the next redraw, 1.0.0 F34). The lightbox is the one thing drawn here: a div on
// document.body, outside every view, so a redraw of the thread never touches it while a file is open.
// An attachment is { name, url, bytes, kind } (lib/server.mjs, I5) or a plain path from an old item or an old lib/:
// a plain path shows its name with "File" and no size, and opens by the kind its name gives.
(() => {
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const base = () => { const p = globalThis.location?.pathname ?? '/'; return p.startsWith('/demo') ? '/demo' : (p.match(/^\/p\/[^/]+/)?.[0] ?? ''); };
  const leaf = (s) => String(s ?? '').split('/').pop();

  // The C3 kinds. A video page is the q-*.html a form or a VIDEO: line points to; any other .html is a page.
  const EXT = {
    image: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'], video: ['mp4', 'webm'], pdf: ['pdf'],
    text: ['txt', 'md', 'json', 'log', 'csv', 'mjs', 'js', 'css'], archive: ['zip'],
  };
  function kindOf(name) {
    const n = leaf(name).toLowerCase();
    if (/\.tsvg\.zip$/.test(n) || /^q-[^/]*\.html$/.test(n)) return 'video';
    if (/\.html?$/.test(n)) return 'page';
    const ext = n.includes('.') ? n.split('.').pop() : '';
    for (const [k, l] of Object.entries(EXT)) if (l.includes(ext)) return k;
    return 'file';
  }
  const LABEL = { image: 'Image', video: 'Video', page: 'Page', pdf: 'PDF', text: 'Text', archive: 'Archive', file: 'File' };
  // KB under 1 MB, MB with one decimal above ("2 MB", "3.4 MB", "648 KB").
  function sizeText(bytes) {
    if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '';
    const kb = bytes > 0 ? Math.max(1, Math.round(bytes / 1024)) : 0; // a few bytes still read "1 KB"
    if (bytes < 1048576 && kb < 1024) return `${kb} KB`;
    return `${(bytes / 1048576).toFixed(1).replace(/\.0$/, '')} MB`;
  }
  // Cut in the middle so the end of the name (its ending) shows: "sidebar-bef...after.png".
  function cutName(name, max = 24) {
    const s = String(name ?? '');
    if (s.length <= max) return s;
    const tail = 10;
    return `${s.slice(0, max - tail - 3)}...${s.slice(-tail)}`;
  }

  // Only a path on this site opens or downloads: a javascript: or another site's url never reaches href or src.
  function safeUrl(u, name) {
    const v = String(u ?? '').trim();
    if (/^\/(?![\/\\])/.test(v)) return v;
    const o = globalThis.location?.origin;
    if (o && /^https?:\/\//i.test(v) && v.startsWith(`${o}/`)) return v;
    return `${base()}/file/${encodeURIComponent(name)}`;
  }
  // One shape for both inputs. Uploads carry a 13-digit time before their name; the name shown drops it.
  function norm(a) {
    if (a && typeof a === 'object') {
      const name = leaf(a.name ?? a.url ?? '').replace(/^\d{13}-/, '') || 'file';
      // An object with no kind is a plain path web/app.js wrapped (to carry its message): it reads "File" too.
      const known = !!LABEL[a.kind];
      const kind = known ? a.kind : kindOf(name);
      return { name, url: safeUrl(a.url, name), bytes: a.bytes === null ? null : (typeof a.bytes === 'number' ? a.bytes : undefined), kind, label: known ? kind : 'file', msg: a.msg ?? null, plain: !known };
    }
    const raw = leaf(a);
    const name = raw.replace(/^\d{13}-/, '') || 'file';
    const kind = kindOf(raw);
    const url = `${base()}/${kind === 'video' && /\.html$/i.test(raw) ? 'media' : 'file'}/${encodeURIComponent(raw)}`;
    return { name, url, bytes: undefined, kind, label: 'file', msg: null, plain: true };
  }
  const line2 = (f) => (f.bytes === null ? 'Missing' : [LABEL[f.label], sizeText(f.bytes)].filter(Boolean).join(' · '));

  // Type marks: 20 px line drawings in currentColor.
  const svg = (d) => `<svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">${d}</svg>`;
  const sheet = '<path d="M5 2.5h6.5L15 6v11.5H5z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M11.5 2.5V6H15" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>';
  const MARK = {
    image: svg('<rect x="2.5" y="4" width="15" height="12" rx="2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="m4.5 14 4-4 3 3 2-2 2 2" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>'),
    video: svg('<rect x="2.5" y="4" width="15" height="12" rx="2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8.5 7.5v5l4-2.5z" fill="currentColor"/>'),
    page: svg(`${sheet}<path d="M7.5 10.5 6 12l1.5 1.5M12.5 10.5 14 12l-1.5 1.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>`),
    pdf: svg(`${sheet}<path d="M7 11h6M7 13.5h4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/><rect x="6.5" y="7.5" width="4" height="1.6" rx=".4" fill="currentColor"/>`),
    text: svg(`${sheet}<path d="M7 9h6M7 11.5h6M7 14h4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>`),
    archive: svg('<rect x="3.5" y="3" width="13" height="14" rx="2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M10 3v2M10 6.5v1.5M10 9.5V11" stroke="currentColor" stroke-width="1.6"/><rect x="8.5" y="11.5" width="3" height="3" rx=".6" fill="none" stroke="currentColor" stroke-width="1.3"/>'),
    file: svg(sheet),
  };
  const ICON = {
    close: svg('<path d="m5 5 10 10M15 5 5 15" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>'),
    prev: svg('<path d="m12.5 4.5-5.5 5.5 5.5 5.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>'),
    next: svg('<path d="m7.5 4.5 5.5 5.5-5.5 5.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>'),
  };

  // 1.2.4 K2: whether an .html is a TSVG video page or another page shows only in the file. The lightbox reads it
  // anyway to frame it, so it learns the kind there and keeps it per address on this device (500 at most); web/app.js
  // asks it before guessing from the name and size. A TSVG page names its maker in the head.
  const isTsvg = (html) => /<meta\b[^>]*\bname=["']?generator["']?[^>]*\bcontent=["']?TSVG\b/i.test(String(html).slice(0, 8192));
  const KINDS = 'orch.pageKinds';
  let kinds = null;
  const kindsMap = () => {
    if (kinds) return kinds;
    kinds = new Map();
    try { for (const [u, k] of JSON.parse(globalThis.localStorage?.getItem(KINDS) ?? '[]')) if (k === 'video' || k === 'page') kinds.set(String(u), k); } catch {}
    return kinds;
  };
  const learned = (url) => kindsMap().get(String(url ?? '')) ?? null;
  function learn(url, k) {
    const m = kindsMap();
    if (m.get(url) === k) return false;
    m.delete(url);
    m.set(url, k);
    while (m.size > 500) m.delete(m.keys().next().value);
    try { globalThis.localStorage?.setItem(KINDS, JSON.stringify([...m])); } catch {}
    return true;
  }

  // The lists a click steps through, by key: a message's files, or a rail's list ("rail:<key>").
  const lists = new Map();
  // Kept for the messages drawn lately: a long session never grows it past 500 lists.
  function remember(k, l) {
    lists.delete(k);
    lists.set(k, l);
    if (lists.size > 500) lists.delete(lists.keys().next().value);
  }
  const chip = (f, key, i) => {
    const pic = f.kind === 'image' && f.bytes !== null && !f.plain
      ? `<span class="ofc-pic">${MARK.image}<img src="${esc(f.url)}" loading="lazy" decoding="async" alt=""></span>`
      : `<span class="ofc-pic">${MARK[f.kind]}</span>`;
    const body = `${pic}<span class="ofc-tx"><span class="ofc-n">${esc(cutName(f.name))}</span><span class="ofc-k">${esc(line2(f))}</span></span>`;
    if (f.bytes === null) return `<span class="ofc miss" data-key="ofc-${i}" title="${esc(f.name)} (missing)">${body}</span>`;
    return `<button type="button" class="ofc" data-key="ofc-${i}" data-ofk="${esc(key)}" data-ofi="${i}" title="${esc(f.name)}">${body}</button>`;
  };
  function chips(atts, key) {
    const l = (Array.isArray(atts) ? atts : []).map(norm);
    if (!l.length) return '';
    const k = String(key ?? '');
    remember(k, l);
    return `<div class="ofcs">${l.map((f, i) => chip(f, k, i)).join('')}</div>`;
  }

  // The rail's body and head (C1). "Show all N" is a details element: web/app.js's morph keeps a details' open
  // state, so the full list stays open across redraws with no state here.
  const STATE = { running: 'Running', waiting: 'Waiting', left: 'Left' };
  function rail({ key = '', files = [], people = [], progress = '' } = {}) {
    const k = `rail:${key}`;
    const l = (Array.isArray(files) ? files : []).map(norm);
    remember(k, l);
    const row = (a, b) => `<div class="ofcs">${l.slice(a, b).map((f, i) => chip(f, k, a + i)).join('')}</div>`;
    const fl = !l.length ? '<p class="ofr-empty">No files yet</p>'
      : l.length <= 12 ? row(0, l.length)
      : `${row(0, 12)}<details class="ofr-more" data-key="ofr-more"><summary class="ofr-all">Show all ${l.length}</summary>${row(12, l.length)}</details>`;
    const ppl = (Array.isArray(people) ? people : []);
    const pl = !ppl.length ? '<p class="ofr-empty">No one else here</p>'
      : `<ul class="ofr-people">${ppl.map((p) => {
        const st = STATE[p?.state] ? p.state : null;
        return `<li class="ofr-p" data-key="p-${esc(p?.id ?? p?.role ?? '')}"><span class="ofr-dot${st ? ` ${st}` : ''}"${st ? ` title="${STATE[st]}"` : ' aria-hidden="true"'}></span><span class="ofr-pn">${esc(p?.name ?? p?.role ?? '')}</span>${p?.id && p.id !== p.name ? `<span class="ofr-pid">${esc(p.id)}</span>` : ''}${st ? `<span class="ofr-ps">${STATE[st]}</span>` : ''}</li>`;
      }).join('')}</ul>`;
    return `<div class="ofr" data-key="ofr">
  <div class="ofr-head"><h2 class="ofr-title">Details</h2><button type="button" class="ofr-x" data-of-close-rail aria-label="Close the rail">${ICON.close}</button></div>
  <section class="ofr-sec" data-key="ofr-files"><h3>Files <span class="ofr-c">${l.length}</span></h3>${fl}</section>
  <section class="ofr-sec" data-key="ofr-people"><h3>People <span class="ofr-c">${ppl.length}</span></h3>${pl}</section>
  <section class="ofr-sec" data-key="ofr-progress"><h3>Progress</h3><div class="ofr-prog">${progress ?? ''}</div></section>
</div>`;
  }

  // What web/app.js gives after each render: whether the engine answers, whether this device saved a url, and the key
  // of the rail drawn for the thread on screen (thread(), null on a view with no rail).
  let ctx = { online: () => true, saved: async () => true, goTo: () => {}, closeRail: () => {}, thread: () => null };
  // 1.2.5 L1, L2: the lightbox steps the thread's files, the rail's list read from the bottom up (thread order, oldest
  // first), from a chip in any message as from the rail: jo attach posts its own message and the R&D answer another,
  // and both step together. Each step keeps where its chip is: the rail entry (rail: key, index) or the message
  // chip (message key, url, which of that url's chips), for the focus on close. A missing file is never a step.
  // A chip whose file the rail does not hold (an R&D message card, a view with no rail) steps its own message's list.
  function stepsOf(k, i) {
    const all = lists.get(k);
    const f = all?.[i];
    if (!f) return null;
    const own = () => {
      const list = all.filter((x) => x.bytes !== null);
      const locs = all.map((x, j) => ({ k, i: j })).filter((_, j) => all[j].bytes !== null);
      return { list, at: list.indexOf(f), locs };
    };
    const rail = k.startsWith('rail:');
    let rk = rail ? k : null;
    if (!rail) { let t = null; try { t = ctx.thread?.(); } catch {} rk = t != null ? `rail:${t}` : null; }
    const R = rk ? lists.get(rk) : null;
    if (!R?.length) return own();
    const T = R.map((r, ri) => ({ r, ri })).reverse(); // thread order
    let hit = null;
    if (rail) hit = T.find((x) => x.ri === i);
    else {
      // the same message's chip of the same url, the same one of them; a form's head chip (q-<id>) carries its
      // question message as msg. A chip of no message on the rail (an R&D message card) steps its own list.
      const nth = all.slice(0, i).filter((x) => x.url === f.url).length;
      const mine = T.filter((x) => x.r.url === f.url && String(x.r.msg ?? '') === String(f.msg ?? k));
      hit = mine[nth] ?? null;
    }
    if (!hit) return own();
    const steps = T.filter((x) => x.r.bytes !== null);
    const seen = new Map();
    const locs = steps.map((x) => {
      if (rail) return { k: rk, i: x.ri };
      const m = String(x.r.msg ?? '');
      const id = `${m}\n${x.r.url}`;
      const n = seen.get(id) ?? 0;
      seen.set(id, n + 1);
      return { msg: m, url: x.r.url, nth: n };
    });
    return { list: steps.map((x) => x.r), at: steps.indexOf(hit), locs };
  }
  function bind(root, c) {
    if (c) ctx = { ...ctx, ...c };
    if (!root || root.__orchFiles) return;
    root.__orchFiles = true;
    root.addEventListener('click', (e) => {
      const t = e.target?.closest?.('.ofc[data-ofk], [data-of-close-rail]');
      if (!t || !root.contains(t)) return;
      if (t.hasAttribute('data-of-close-rail')) { e.preventDefault(); ctx.closeRail?.(); return; }
      const k = t.getAttribute('data-ofk');
      const i = Number(t.getAttribute('data-ofi'));
      const s = stepsOf(k, i);
      if (!s || s.at < 0) return;
      e.preventDefault();
      openList(s.list, s.at, { key: k.startsWith('rail:') ? k.slice(5) : k, fromRail: k.startsWith('rail:'), from: t, listKey: k, ofi: i, locs: s.locs });
    });
  }

  // The lightbox (C4).
  const reduced = () => !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const MOTION = 180;
  const TEXT_MAX = 200 * 1024;
  let lb = null; // { el, list, i, key, fromRail, from, listKey, token, gen }
  let tokens = 0;

  const notSaved = (f) => `<div class="oflb-msg"><span class="oflb-mark">${MARK[f.kind]}</span><p>Not saved on this device. Open it once online to keep it.</p><p class="oflb-sub">${esc(f.name)}${sizeText(f.bytes) ? ` · ${sizeText(f.bytes)}` : ''}</p></div>`;
  const plainBox = (f) => `<div class="oflb-msg"><span class="oflb-mark">${MARK[f.kind]}</span><p>${esc(f.name)}</p><p class="oflb-sub">${esc(line2(f))}</p><a class="oflb-btn" href="${esc(f.url)}" download="${esc(f.name)}">Download</a></div>`;
  function stageHtml(f) {
    const open = f.plain ? kindOf(f.name) : f.kind;
    if (open === 'image') return `<img class="oflb-img" draggable="false" src="${esc(f.url)}" alt="${esc(f.name)}">`;
    if (open === 'video' && /\.(mp4|webm)$/i.test(f.name)) return `<div class="oflb-v"><video src="${esc(f.url)}" controls autoplay playsinline></video></div>`;
    // A TSVG video page plays in a frame that cannot reach this page (an opaque origin): its own scripts run.
    // Both frames are drawn with no address: show() reads the file through this page and gives it as srcdoc (F1).
    if (open === 'video' && /\.html?$/i.test(f.url.split('?')[0])) return `<div class="oflb-v"><iframe data-frame title="${esc(f.name)}" sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox" allow="autoplay; fullscreen"></iframe></div>`;
    if (open === 'page') return `<iframe class="oflb-frame" data-frame title="${esc(f.name)}" sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox allow-forms"></iframe>`;
    // A pdf: Chrome refuses to draw one in any sandboxed frame (the blocked-page mark), so the frame has no sandbox
    // and show() frames it only when the answer really is application/pdf: the browser's pdf viewer then draws it,
    // and no script of this page's origin runs in it. Anything else under a .pdf name gets the Download box.
    if (open === 'pdf') return `<iframe class="oflb-frame" src="${esc(f.url)}" title="${esc(f.name)}"></iframe>`;
    if (open === 'text') return '<pre class="oflb-text" data-text>Loading</pre>';
    return plainBox(f);
  }
  async function readText(url, max, ac = new AbortController()) {
    const timer = setTimeout(() => ac.abort(), 15000);
    try {
      const r = await fetch(url, { signal: ac.signal });
      if (!r.ok) throw new Error(String(r.status));
      const rd = r.body?.getReader?.();
      if (!rd) { const t = await r.text(); return { text: t.slice(0, max), more: t.length > max }; }
      const parts = [];
      let n = 0;
      let more = false;
      for (;;) {
        const { done, value } = await rd.read();
        if (done) break;
        parts.push(value);
        n += value.length;
        if (n > max) { more = true; rd.cancel().catch(() => {}); break; }
      }
      const all = new Uint8Array(Math.min(n, max));
      let at = 0;
      for (const p of parts) { const take = Math.min(p.length, all.length - at); all.set(p.subarray(0, take), at); at += take; if (at >= all.length) break; }
      return { text: new TextDecoder().decode(all), more };
    } finally { clearTimeout(timer); }
  }
  // A page and a TSVG video page (1.2.1 F1). A sandboxed frame has an opaque origin, and the browser sends what it
  // loads past the service worker: a page opened by its address was never saved and never answered offline. So this
  // page reads the file itself (the service worker saves it as media, counts it in the 500 MB cap and answers it
  // offline) and the frame gets the text as srcdoc, still sandboxed without same-origin access. A <base> keeps the
  // page's own relative links on its address; a page too big to read at once (over 64 MB) opens by its address.
  const FRAME_MAX = 64 * 1048576;
  const framed = (f) => { const k = f.plain ? kindOf(f.name) : f.kind; return k === 'page' || (k === 'video' && /\.html?$/i.test(f.url.split('?')[0])); };
  // Inside the frame, until the owner clicks or types in it, a script of the page cannot take the focus (F2): Escape
  // and the arrows stay with the lightbox. After a click the page holds its own keys.
  const GUARD = '<script>(()=>{let u=false;const on=(e)=>{if(e.isTrusted)u=true};addEventListener("pointerdown",on,true);addEventListener("keydown",on,true);'
    + 'for(const P of [HTMLElement.prototype,SVGElement.prototype]){const f=P.focus;P.focus=function(...a){if(u)return f.apply(this,a)}}'
    + 'const w=window.focus;window.focus=function(){if(u)return w.call(window)}})()</scr' + 'ipt>';
  function frameDoc(html, url) {
    let abs = url;
    try { abs = new URL(url, globalThis.location?.href).href; } catch {}
    const head = `<base href="${esc(abs)}">${GUARD}`;
    const s = String(html ?? '');
    const at = s.match(/<head\b[^>]*>/i) ?? s.match(/^\s*<!doctype[^>]*>/i);
    // Nothing goes before the doctype: a page would fall into quirks mode.
    return at ? s.slice(0, at.index + at[0].length) + head + s.slice(at.index + at[0].length) : head + s;
  }
  // { text } the file; { missing: true } when the service worker says it has no copy; throws when it cannot be read
  // or is over 64 MB. The limit counts the bytes read, never the Content-Length header alone (1.2.2 F1): a chunked
  // answer, a copy the service worker answers (it drops the header) or a wrong header still stops at 64 MB plus one part.
  async function pageText(url, ac) {
    const timer = setTimeout(() => ac.abort(), 15000);
    try {
      const r = await fetch(url, { signal: ac.signal });
      if (r.headers.get('x-orch-offline') === 'not-saved') { r.body?.cancel?.().catch?.(() => {}); return { missing: true }; }
      if (!r.ok) throw new Error(String(r.status));
      if (Number(r.headers.get('content-length') ?? 0) > FRAME_MAX) { r.body?.cancel?.().catch?.(() => {}); throw new Error('too big'); }
      const rd = r.body?.getReader?.();
      if (!rd) { const t = await r.text(); if (t.length > FRAME_MAX) throw new Error('too big'); return { text: t }; }
      const dec = new TextDecoder();
      const parts = [];
      let n = 0;
      for (;;) {
        const { done, value } = await rd.read();
        if (done) break;
        n += value.byteLength;
        if (n > FRAME_MAX) { rd.cancel().catch(() => {}); ac.abort(); throw new Error('too big'); }
        parts.push(dec.decode(value, { stream: true }));
      }
      parts.push(dec.decode());
      return { text: parts.join('') };
    } finally { clearTimeout(timer); }
  }
  // The answer's type, read from its headers only (a GET, so the service worker answers it offline from its copy).
  async function isPdf(url) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 15000);
    try {
      const r = await fetch(url, { signal: ac.signal });
      r.body?.cancel?.().catch?.(() => {});
      return r.ok && /^application\/pdf\s*(;|$)/i.test(r.headers.get('content-type') ?? '');
    } catch { return false; } finally { clearTimeout(timer); }
  }
  // 1.2.6 (F148): a page or a PDF is a frame that keeps every touch on it, so the lightbox never sees a swipe there.
  // A swipe steps on the head bar on every kind, on the step bar under a frame (under 820 px, files.css), and on
  // the stage while it holds no frame (a picture, text, the Download box). One rule for every area: at least 40 px
  // across and more across than up or down; leftward is the next file. 1 next, -1 previous, 0 no step.
  const SWIPE_MIN = 40;
  const swipeStep = (dx, dy) => (Math.abs(dx) >= SWIPE_MIN && Math.abs(dx) > Math.abs(dy) ? (dx < 0 ? 1 : -1) : 0);
  const hasFrame = (html) => /<iframe\b/i.test(String(html ?? ''));
  // Where a touch starts decides if it may step: the head bar (Download and Close too: a swipe from them steps and
  // does not press them), the step bar, or a stage with no frame and no zoomed picture (that one scrolls).
  function swipeArea(t, el) {
    if (!t?.closest) return false;
    if (t.closest('.oflb-head, .oflb-bar')) return true;
    const st = t.closest('.oflb-stage');
    return !!st && !st.classList.contains('full') && !el.classList.contains('framed');
  }
  function stopMedia(el) {
    for (const v of el?.querySelectorAll?.('video, audio') ?? []) { try { v.pause(); } catch {} v.removeAttribute('src'); try { v.load(); } catch {} }
    for (const fr of el?.querySelectorAll?.('iframe') ?? []) fr.remove();
  }
  async function show() {
    const { el, list, i } = lb;
    const f = list[i];
    const gen = ++lb.gen;
    const n = list.length;
    el.setAttribute('aria-label', f.name);
    el.querySelector('.oflb-name').textContent = f.name;
    el.querySelector('.oflb-name').title = f.name;
    el.querySelector('.oflb-meta').textContent = [sizeText(f.bytes), n > 1 ? `${i + 1} of ${n}` : ''].filter(Boolean).join(' · ');
    const dl = el.querySelector('.oflb-dl');
    dl.href = f.url;
    dl.setAttribute('download', f.name);
    const bar = el.querySelector('.oflb-bar');
    if (bar) bar.textContent = n > 1 ? `${i + 1} of ${n} · swipe to step` : '';
    const stage = el.querySelector('.oflb-stage');
    // What the stage holds decides its swipes: a frame keeps its own touches and the step bar takes them instead.
    const paint = (h) => { stage.innerHTML = h; el.classList.toggle('framed', hasFrame(h)); };
    stage.classList.remove('full');
    lb.ac?.abort();
    stopMedia(stage);
    el.classList.remove('framed'); // the old frame is gone; a slow PDF check draws no stale step bar
    let saved = true;
    if (!(ctx.online?.() ?? true)) {
      paint('<div class="oflb-msg"><p class="oflb-sub">Looking for the saved copy</p></div>');
      try { saved = await ctx.saved(f.url); } catch { saved = false; }
      if (!lb || lb.gen !== gen) return;
    }
    if (saved && (f.plain ? kindOf(f.name) : f.kind) === 'pdf' && !(await isPdf(f.url))) {
      if (!lb || lb.gen !== gen) return;
      paint(plainBox(f));
      return;
    }
    if (!lb || lb.gen !== gen) return;
    paint(saved ? stageHtml(f) : notSaved(f));
    let fr = saved && framed(f) && stage.querySelector('iframe[data-frame]');
    if (fr) {
      let got = null;
      try { lb.ac = new AbortController(); got = await pageText(f.url, lb.ac); } catch {}
      if (!lb || lb.gen !== gen) return;
      if (got?.text != null && /\.html?$/i.test(f.url.split('?')[0])) {
        // What the file is decides the frame: a TSVG page plays at 16:9, any other page fills the lightbox.
        const want = isTsvg(got.text) ? 'video' : 'page';
        if (want !== (f.plain ? kindOf(f.name) : f.kind)) { paint(stageHtml({ ...f, kind: want, plain: false })); fr = stage.querySelector('iframe[data-frame]'); }
        if (learn(f.url, want)) { try { ctx.learned?.(); } catch {} }
      }
      if (got?.text != null) fr.srcdoc = frameDoc(got.text, f.url);
      else if (got?.missing || !(ctx.online?.() ?? true)) paint(notSaved(f));
      else fr.src = f.url; // read failed online (too big, an old engine's answer): open it by its address, as 1.2.0
      return;
    }
    const pre = saved && stage.querySelector('[data-text]');
    if (pre) {
      try {
        lb.ac = new AbortController();
        const { text, more } = await readText(f.url, TEXT_MAX, lb.ac);
        if (!lb || lb.gen !== gen) return;
        pre.textContent = text;
        if (more) pre.insertAdjacentHTML('afterend', `<a class="oflb-btn oflb-rest" href="${esc(f.url)}" download="${esc(f.name)}">Download for the rest</a>`);
      } catch {
        if (!lb || lb.gen !== gen) return;
        paint(plainBox(f));
      }
    }
  }
  function step(d) {
    if (!lb || lb.list.length < 2) return;
    lb.i = (lb.i + d + lb.list.length) % lb.list.length;
    show();
  }
  function build(fromRail) {
    const el = document.createElement('div');
    el.className = 'oflb';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.innerHTML = `<div class="oflb-scrim" data-lb-close></div>
<div class="oflb-box">
  <div class="oflb-head">
    <div class="oflb-t"><b class="oflb-name"></b><span class="oflb-meta"></span></div>
    <div class="oflb-act">${fromRail ? '<button type="button" class="oflb-btn" data-lb-go>Go to message</button>' : ''}<a class="oflb-btn oflb-dl" href="#" draggable="false">Download</a><button type="button" class="oflb-ic" data-lb-close aria-label="Close">${ICON.close}</button></div>
  </div>
  <div class="oflb-stage" data-lb-stage></div>
  <div class="oflb-bar" aria-hidden="true"></div>
  <button type="button" class="oflb-ic oflb-prev" data-lb-step="-1" aria-label="Previous file">${ICON.prev}</button>
  <button type="button" class="oflb-ic oflb-next" data-lb-step="1" aria-label="Next file">${ICON.next}</button>
</div>`;
    el.addEventListener('click', (e) => {
      const t = e.target;
      // The click a swipe ends with presses nothing: no download, no close, no second step.
      if (Date.now() - swiped < 400) { e.preventDefault?.(); return; }
      if (t.closest?.('[data-lb-step]')) return step(Number(t.closest('[data-lb-step]').getAttribute('data-lb-step')));
      if (t.closest?.('[data-lb-go]')) { const f = lb.list[lb.i]; const k = f.msg ?? lb.key; close(); whenBack(() => ctx.goTo?.(k)); return; }
      if (t.closest?.('[data-lb-close]')) return close();
      if (t.hasAttribute?.('data-lb-stage') && !t.classList.contains('full')) return close();
      if (t.classList?.contains('oflb-img')) t.parentElement.classList.toggle('full');
    });
    // A swipe steps once, from where swipeArea() allows; a zoomed picture scrolls instead. The head bar and the step
    // bar take no browser pan (touch-action: none in files.css), so a swipe there ends in pointerup, not pointercancel.
    let sx = null, sy = 0, sid = null, swiped = 0;
    el.addEventListener('pointerdown', (e) => {
      sx = null;
      if (!e.isPrimary || !swipeArea(e.target, el)) return;
      sx = e.clientX; sy = e.clientY; sid = e.pointerId;
    });
    el.addEventListener('pointerup', (e) => {
      if (sx == null || !lb || e.pointerId !== sid) return;
      const d = swipeStep(e.clientX - sx, e.clientY - sy);
      sx = null;
      if (d && lb.list.length > 1) { swiped = Date.now(); step(d); }
    });
    el.addEventListener('pointercancel', () => { sx = null; });
    return el;
  }
  // Escape, the arrows and Tab while open, before the page's own keys (Escape also closes the drawer there).
  function onKey(e) {
    if (!lb) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); return close(); }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      if (e.target?.closest?.('video')) return;
      e.preventDefault(); e.stopImmediatePropagation(); return step(e.key === 'ArrowLeft' ? -1 : 1);
    }
    if (e.key === 'Tab') {
      const f = [...lb.el.querySelectorAll('button, a[href], iframe, video')].filter((x) => x.offsetParent !== null || x.getClientRects?.().length);
      if (!f.length) return;
      const at = f.indexOf(document.activeElement);
      if (e.shiftKey && at <= 0) { e.preventDefault(); f.at(-1).focus(); }
      else if (!e.shiftKey && (at === -1 || at === f.length - 1)) { e.preventDefault(); f[0].focus(); }
    }
  }
  // Back closes the lightbox: opening added one history step with the same address, so the thread stays.
  // A close by X, Escape or the scrim takes that step away itself (history.back); its popstate comes later, so
  // what must follow it (Go to message changes the address, a new lightbox adds its own step) waits for it.
  let backing = 0;
  const afterBack = [];
  function flushBack() { backing = 0; for (const f of afterBack.splice(0)) f(); }
  function onPop() {
    if (backing) { clearTimeout(backing); return flushBack(); }
    if (lb && history.state?.orchLb !== lb.token) close(true);
  }
  globalThis.addEventListener?.('popstate', onPop);
  const whenBack = (f) => (backing ? afterBack.push(f) : f());
  function pushStep(token) {
    whenBack(() => { if (lb?.token === token) { try { history.pushState({ ...(history.state ?? {}), orchLb: token }, '', location.href); } catch {} } });
  }
  // The page behind is inert while the lightbox is open: Tab out of a frame never lands on it.
  let inerted = [];
  function setInert(on, el) {
    if (on) { inerted = [...document.body.children].filter((c) => c !== el && !c.inert); for (const c of inerted) c.inert = true; }
    else { for (const c of inerted) c.inert = false; inerted = []; }
  }

  function openList(list, i, o = {}) {
    if (!list?.length) return;
    // Opened over an open one: it takes its place and its history step.
    const prev = lb;
    if (prev) close(true, true);
    const from = o.from ?? prev?.from ?? document.activeElement;
    const el = build(!!o.fromRail);
    el.classList.toggle('one', list.length < 2);
    document.body.append(el);
    const token = prev?.token ?? ++tokens;
    const at = Math.max(0, Math.min(list.length - 1, i | 0));
    lb = { el, list, i: at, ofi: o.ofi ?? prev?.ofi ?? at, key: o.key ?? '', fromRail: !!o.fromRail, from, listKey: o.listKey ?? o.key ?? '', locs: o.locs ?? null, token, gen: 0 };
    if (!prev) pushStep(token);
    globalThis.addEventListener('keydown', onKey, true);
    setInert(true, el);
    show();
    el.querySelector('[data-lb-close].oflb-ic').focus({ preventScroll: true });
    if (reduced()) el.classList.add('in');
    else requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('in')));
  }
  function open(atts, index = 0, o = {}) {
    const all = (Array.isArray(atts) ? atts : []).map(norm);
    const list = all.filter((f) => f.bytes !== null);
    const k = o.fromRail ? `rail:${o.key ?? ''}` : (o.key ?? '');
    openList(list, Math.max(0, list.indexOf(all[index | 0])), { ...o, listKey: k, ofi: index | 0 });
  }
  // The chip a step came from: a rail entry by its index, a message chip by its message, url and which of them.
  function chipAt(loc) {
    if (!loc) return null;
    const all = [...document.querySelectorAll('.ofc[data-ofk]')];
    if (loc.k != null) return all.find((c) => c.getAttribute('data-ofk') === loc.k && c.getAttribute('data-ofi') === String(loc.i)) ?? null;
    // a form's head chip has a key of its own (q-<id>) and names its message as msg
    const item = (c) => lists.get(c.getAttribute('data-ofk'))?.[Number(c.getAttribute('data-ofi'))];
    let n = 0;
    for (const c of all) {
      const k = c.getAttribute('data-ofk');
      if (k.startsWith('rail:')) continue;
      const x = item(c);
      if ((k !== loc.msg && String(x?.msg ?? '') !== loc.msg) || x?.url !== loc.url) continue;
      if (n++ === loc.nth) return c;
    }
    return null;
  }
  // On screen: inside the window and every scrolling box around it, and drawn (a closed sheet has no box).
  function inView(c) {
    const r = c.getBoundingClientRect?.();
    if (!r || (!r.width && !r.height)) return false;
    const W = globalThis.innerWidth ?? 0, H = globalThis.innerHeight ?? 0;
    if (r.bottom <= 0 || r.right <= 0 || r.top >= H || r.left >= W) return false;
    for (let p = c.parentElement; p && p !== document.body; p = p.parentElement) {
      const o = globalThis.getComputedStyle?.(p);
      if (!o || !/(auto|scroll|hidden)/.test(`${o.overflowY}${o.overflowX}`)) continue;
      const b = p.getBoundingClientRect();
      if (r.bottom <= b.top || r.top >= b.bottom || r.right <= b.left || r.left >= b.right) return false;
    }
    return true;
  }
  // fromPop: Back already took the step away. now: no fade (another file opens at once).
  function close(fromPop = false, now = false) {
    if (!lb) return;
    const { el, from, listKey, ofi, token, ac, locs, i } = lb;
    lb = null;
    globalThis.removeEventListener('keydown', onKey, true);
    setInert(false);
    ac?.abort();
    stopMedia(el);
    if (!fromPop && history.state?.orchLb === token) {
      backing = setTimeout(flushBack, 1000); // a Back that never reports still lets what waits run
      try { history.back(); } catch { clearTimeout(backing); flushBack(); }
    }
    el.classList.remove('in');
    el.classList.add('out');
    const gone = () => el.remove();
    if (now || reduced()) gone(); else setTimeout(gone, MOTION);
    // 1.2.5 L4: back to the chip of the file shown last; if that chip is scrolled out of view, to the chip clicked.
    // A redraw meanwhile may have put another node in either place, so both are found again by key.
    const last = chipAt(locs?.[i]);
    let to = last && inView(last) ? last : from?.isConnected ? from : chipAt({ k: listKey, i: ofi });
    if (!now) to?.focus?.({ preventScroll: true });
  }

  window.orchFiles = { swipeStep, swipeArea, hasFrame, kindOf, chips, rail, bind, open, close, sizeText, cutName, norm, framed, frameDoc, isTsvg, learned, isOpen: () => !!lb };
})();
