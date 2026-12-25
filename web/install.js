// Install orch and the secure-address banner (release 1.0.0, "Install and secure address").
//
//   window.orchInstall = { banner(ctx) -> html, button(ctx) -> html, bind(root, ctx) }      mounted by web/app.js
//
// The secure name is payload orch.secure ({ url, until } or null, lib/settings.mjs secureName): the https address
// with a certificate the browser trusts. Install and offline (the service worker) work only on a trusted secure page.
//
//   banner   on any address that is not the secure name (home and every project page): "Open secure name" goes to
//            the same path and route there; with no secure name, "How to turn it on" opens Settings > Address.
//            Not in the installed app, not in /demo/, not on the secure name, and with no secure name not on plain
//            http on a loopback address (http://localhost, http://127.0.0.1, http://[::1]), where install works as it
//            is. The rule goes by address, not by isSecureContext: https on an IP with orch's own certificate clicked
//            through reports a secure context while the service worker is refused (1.0.0 F10, F33).
//            The cross hides it for 7 days, in this browser for this address (localStorage is per address).
//   button   "Install orch": Chrome and Edge show their own install dialog (beforeinstallprompt); Safari on iPhone
//            and iPad shows the Home Screen steps; Safari on the Mac the Dock line; on a non-secure address it goes
//            to the secure name's home, where the button is highlighted for 3 s from the moment it is on screen
//            (Chrome draws it only when its install event comes; none within 10 s: no highlight). The highlight is a
//            deadline here, so every redraw of button(ctx) keeps it (1.0.0 F34); on a phone the sidebar drawer opens
//            (body.side-open) to show it and stays open (F12). Hidden in the installed app and where the browser
//            cannot install.
//
// decide() is a pure function of what the page knows (tested in test/install.test.mjs); the rest reads the browser.
(() => {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const CLOSE_KEY = 'orch.bannerClosedUntil';
  const CLOSE_MS = 7 * 24 * 3600 * 1000;
  const HIGHLIGHT_MS = 3000;
  const HL_PARAM = 'install';
  const HL_WAIT_MS = 10000; // the button must come within this long after load, or nothing is highlighted
  const DRAWER_MQ = '(max-width: 819.98px)'; // web/app.css and app.js PHONE: under 820 px the sidebar is a drawer (D6)

  /** Plain http on a loopback address: the browser treats it as secure for real, so install and offline work there. */
  function loopbackHttp(origin) {
    try { const u = new URL(origin); return u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname); } catch { return false; }
  }

  /** The browser family for the install rows: 'ios' (any browser on iPhone or iPad), 'mac-safari', or 'other'. */
  function family({ ua = '', platform = '', touch = 0 } = {}) {
    if (/iPhone|iPad|iPod/.test(ua) || (platform === 'MacIntel' && touch > 1)) return 'ios';
    if (/Macintosh/.test(ua) && /Safari\//.test(ua) && !/Chrome|Chromium|CriOS|Edg\/|Firefox|FxiOS|OPR\//.test(ua)) return 'mac-safari';
    return 'other';
  }

  /**
   * What the banner and the button show. env = { secure ({ url } or null), hasOrch, origin, pathname, search, hash,
   * secureContext, standalone, installed, canPrompt, closedUntil, now, ua, platform, touch }.
   * Returns { banner: null | 'go' | 'none', bannerUrl, button: null | 'prompt' | 'ios' | 'mac' | 'go', buttonUrl }.
   */
  function decide(env) {
    const out = { banner: null, bannerUrl: null, button: null, buttonUrl: null, here: '' };
    if (!env.hasOrch) return out; // an engine before 1.0.0: nothing to say
    if (env.standalone) return out; // the installed app
    if (/^\/demo(\/|$)/.test(env.pathname ?? '')) return out;
    let secureOrigin = null;
    // Only an https address counts (the engine builds it so; anything else is never followed).
    try { const u = env.secure?.url ? new URL(env.secure.url) : null; secureOrigin = u?.protocol === 'https:' ? u.origin : null; } catch { secureOrigin = null; }
    const onSecure = !!secureOrigin && secureOrigin === env.origin;
    out.here = String(env.origin ?? '').replace(/^\w+:\/\//, '');
    // The banner
    const closed = Number(env.closedUntil) > Number(env.now);
    if (!onSecure && !closed) {
      if (secureOrigin) { out.banner = 'go'; out.bannerUrl = `${secureOrigin}${env.pathname ?? '/'}${env.search ?? ''}${env.hash ?? ''}`; }
      else if (!loopbackHttp(env.origin)) out.banner = 'none';
    }
    // The button: install here only where the banner rule says install works.
    const installHere = onSecure || (!secureOrigin && loopbackHttp(env.origin));
    if (env.installed) return out;
    if (installHere) {
      const fam = family(env);
      if (env.canPrompt) out.button = 'prompt';
      else if (fam === 'ios') out.button = 'ios';
      else if (fam === 'mac-safari') out.button = 'mac';
    } else if (secureOrigin) {
      out.button = 'go';
      out.buttonUrl = `${secureOrigin}/?${HL_PARAM}=1`;
    }
    return out;
  }

  // ── the browser ──
  const W = typeof window !== 'undefined' ? window : null;
  let deferred = null; // Chrome's install prompt, kept until the button is pressed
  let promptUsed = false; // pressed once: Chrome needs a new beforeinstallprompt to ask again
  let installed = false;
  let lastCtx = null;
  if (W) {
    W.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e; promptUsed = false; refresh(); });
    W.addEventListener('appinstalled', () => { installed = true; deferred = null; refresh(); });
  }
  const standalone = () => !!W && (W.matchMedia?.('(display-mode: standalone)').matches || W.matchMedia?.('(display-mode: window-controls-overlay)').matches || W.navigator?.standalone === true);
  const closedUntil = () => { try { return Number(W?.localStorage.getItem(CLOSE_KEY)) || 0; } catch { return 0; } };

  function envOf(ctx) {
    return {
      secure: ctx?.data?.orch?.secure ?? null,
      hasOrch: !!ctx?.data?.orch,
      origin: W?.location.origin,
      pathname: W?.location.pathname,
      search: W?.location.search,
      hash: W?.location.hash,
      secureContext: !!W?.isSecureContext,
      standalone: standalone(),
      installed,
      canPrompt: !!deferred || promptUsed,
      closedUntil: closedUntil(),
      now: Date.now(),
      ua: W?.navigator.userAgent ?? '',
      platform: W?.navigator.platform ?? '',
      touch: W?.navigator.maxTouchPoints ?? 0,
    };
  }

  const CSS = `
.oibanner { display: flex; align-items: center; gap: 12px; padding: 9px 14px; background: color-mix(in srgb, var(--warn) 12%, var(--panel)); border-bottom: 1px solid color-mix(in srgb, var(--warn) 35%, var(--line)); font-size: 13px; color: var(--text); }
.oibanner .oit { flex: 1; min-width: 0; }
.oibanner .oit b { font-family: var(--mono); font-size: 12px; }
.oibanner .btn { flex: none; }
.oibanner .oix { flex: none; width: 32px; height: 32px; border-radius: 6px; border: 0; background: transparent; color: var(--text2); cursor: pointer; font-size: 16px; line-height: 1; }
.oibanner .oix:hover { background: var(--panel3); color: var(--text); }
@media (max-width: 819.98px) { .oibanner .oix { width: 44px; height: 44px; } }
@media (max-width: 640px) {
  .oibanner { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px 6px; }
  .oibanner .oit { grid-column: 1; grid-row: 1; }
  .oibanner .oix { grid-column: 2; grid-row: 1; }
  .oibanner .btn { grid-column: 1 / -1; grid-row: 2; width: 100%; justify-content: center; }
}
.oislot { padding: 8px 10px 10px; }
.oislot .btn { width: 100%; justify-content: center; gap: 8px; }
/* The 3 s highlight: a still ring, and a glow on a layer of its own that pulses by opacity only (C7). */
.oislot .btn.oihl { position: relative; border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }
.oislot .btn.oihl::after { content: ""; position: absolute; inset: -4px; border-radius: 10px; box-shadow: 0 0 0 3px var(--accent-soft), 0 0 26px rgba(255, 159, 67, .6); opacity: .4; pointer-events: none; animation: oipulse 1s ease-in-out 3; }
@keyframes oipulse { 50% { opacity: 1; } }
dialog.oisheet { border: 1px solid var(--line2); border-radius: 14px; background: var(--panel); color: var(--text); padding: 22px 24px 18px; max-width: min(440px, calc(100vw - 24px)); width: 100%; box-shadow: var(--shadow); }
dialog.oisheet::backdrop { background: rgba(5, 6, 10, .6); }
dialog.oisheet h3 { margin: 0 0 12px; font-size: 16px; }
dialog.oisheet ol { margin: 0 0 16px; padding-left: 22px; display: flex; flex-direction: column; gap: 10px; font-size: 14px; line-height: 1.5; }
dialog.oisheet p { margin: 0 0 16px; font-size: 14px; line-height: 1.5; }
dialog.oisheet .btn { width: 100%; justify-content: center; }
@media (max-width: 640px) { dialog.oisheet { margin: auto auto 0; border-radius: 14px 14px 0 0; max-width: 100vw; } }`;
  function style() {
    if (!W || W.document.getElementById('orch-install-css')) return;
    const s = W.document.createElement('style');
    s.id = 'orch-install-css';
    s.textContent = CSS;
    W.document.head.append(s);
  }

  const bannerHtml = (d) => {
    if (d.banner === 'go') return `<div class="oibanner" role="region" aria-label="Secure address"><span class="oit">You are on <b>${esc(d.here)}</b>. Install and offline work on orch's secure name.</span><button class="btn small primary" data-oigo>Open secure name</button><button class="oix" data-oiclose aria-label="Close for 7 days" title="Close for 7 days">&#x2715;</button></div>`;
    if (d.banner === 'none') return '<div class="oibanner" role="region" aria-label="Secure address"><span class="oit">Install and offline are off on this address: orch has no secure name yet.</span><a class="btn small" href="/#/settings/address" data-oihow>How to turn it on</a><button class="oix" data-oiclose aria-label="Close for 7 days" title="Close for 7 days">&#x2715;</button></div>';
    return '';
  };
  const ARROW = '<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path d="M10 3v10m0 0-4-4m4 4 4-4M4 16h12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const buttonInner = (d) => (d.button ? `<button class="btn${hlOn() ? ' oihl' : ''}" data-oiinstall="${d.button}">${ARROW}<span>Install orch</span></button>` : '');

  // The highlight after "Install orch" on another address. hl.waitUntil: the page was opened with ?install=1 and
  // the button may still come until then; hl.until: the 3 s run, set when the button is first drawn.
  const hl = { waitUntil: 0, until: 0 };
  const hlOn = () => hl.until > 0 && Date.now() < hl.until;
  /** Called with every html that draws the button: the first one inside the wait window starts the 3 s. */
  function hlStart(d) {
    if (!d.button || !hl.waitUntil) return;
    const now = Date.now();
    const ok = now <= hl.waitUntil;
    hl.waitUntil = 0;
    if (!ok) return;
    hl.until = now + HIGHLIGHT_MS;
    setTimeout(hlEnd, HIGHLIGHT_MS);
    // After this draw is on the page: on a phone open the drawer, and bring the button into view.
    setTimeout(() => {
      if (W.matchMedia?.(DRAWER_MQ).matches) W.document.body?.classList.add('side-open');
      W.document.querySelector?.('[data-oiinstall]')?.scrollIntoView?.({ block: 'nearest' });
    }, 0);
  }
  function hlEnd() {
    hl.until = 0;
    for (const el of W.document.querySelectorAll('[data-oislot]')) el.__oih = undefined; // redraw without the class
    refresh();
  }

  /** The banner's html (empty when it is not shown). */
  function banner(ctx) {
    lastCtx = ctx;
    const d = decide(envOf(ctx));
    if (d.banner) style();
    return `<div class="oibannerslot" data-oibanner>${bannerHtml(d)}</div>`;
  }
  /** The Install button's html for the bottom of the home sidebar (empty when it is hidden). */
  function button(ctx) {
    lastCtx = ctx;
    const d = decide(envOf(ctx));
    if (d.button) style();
    hlStart(d);
    return `<div class="oislot" data-oislot${d.button ? '' : ' hidden'}>${buttonInner(d)}</div>`;
  }

  /** Redraws both in place after something only the browser knows changed (the prompt came, the app got installed). */
  function refresh() {
    if (!W || !lastCtx) return;
    const d = decide(envOf(lastCtx));
    if (W.document.querySelector('[data-oislot]')) hlStart(d);
    for (const el of W.document.querySelectorAll('[data-oislot]')) {
      const h = buttonInner(d);
      if (el.__oih !== h) { el.innerHTML = h; el.__oih = h; }
      if (el.hidden !== !d.button) el.hidden = !d.button;
    }
    for (const el of W.document.querySelectorAll('[data-oibanner]')) {
      const h = bannerHtml(d);
      if (el.__oih !== h) { el.innerHTML = h; el.__oih = h; }
    }
    if (d.button || d.banner) style();
  }

  function sheet(kind) {
    const doc = W.document;
    doc.querySelector('dialog.oisheet')?.remove();
    const dlg = doc.createElement('dialog');
    dlg.className = 'oisheet';
    dlg.setAttribute('aria-labelledby', 'oisheet-h');
    dlg.innerHTML = kind === 'ios'
      ? `<h3 id="oisheet-h">Add orch to your Home Screen</h3><ol>
          <li>Tap Share (the square with an arrow) in the toolbar.</li>
          <li>Tap <b>Add to Home Screen</b>.</li>
          <li>Tap <b>Add</b>. orch opens from its icon, full screen, and works offline.</li></ol>
          <button class="btn" data-oisheetclose>Close</button>`
      : kind === 'mac'
        ? '<h3 id="oisheet-h">Add orch to your Dock</h3><p>In the menu bar choose File, then Add to Dock.</p><button class="btn" data-oisheetclose>Close</button>'
        : '<h3 id="oisheet-h">Install orch</h3><p>Use the install icon at the right of the address bar, or the browser menu: Install orch.</p><button class="btn" data-oisheetclose>Close</button>';
    dlg.addEventListener('click', (e) => { if (e.target === dlg || e.target.closest('[data-oisheetclose]')) dlg.close(); });
    dlg.addEventListener('close', () => dlg.remove());
    doc.body.append(dlg);
    style();
    if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
    dlg.querySelector('[data-oisheetclose]')?.focus();
  }

  async function install(kind) {
    if (kind === 'prompt') {
      if (!deferred) return sheet('chrome'); // pressed before: Chrome asks again only with a new prompt
      const p = deferred;
      deferred = null;
      promptUsed = true;
      try {
        await p.prompt();
        const c = await p.userChoice;
        if (c?.outcome === 'accepted') installed = true;
      } catch { /* the browser refused to show it */ }
      return refresh();
    }
    if (kind === 'ios' || kind === 'mac') return sheet(kind);
    if (kind === 'go') {
      const d = decide(envOf(lastCtx));
      if (d.buttonUrl) W.location.href = d.buttonUrl;
    }
  }

  /** Opened by "Install orch" on another address: take ?install=1 off the address and wait for the button. */
  function takeParam() {
    const q = new URLSearchParams(W.location.search);
    if (!q.has(HL_PARAM)) return;
    q.delete(HL_PARAM);
    const s = q.toString();
    W.history?.replaceState(W.history.state, '', `${W.location.pathname}${s ? `?${s}` : ''}${W.location.hash}`);
    hl.waitUntil = Date.now() + HL_WAIT_MS;
  }
  if (W) takeParam();

  let bound = false;
  function bind(root, ctx) {
    if (!W) return;
    lastCtx = ctx;
    if (bound) return;
    bound = true;
    // One listener on the document: the banner and the button may be redrawn by the page at any time.
    W.document.addEventListener('click', (e) => {
      const t = e.target;
      if (!t?.closest) return;
      if (t.closest('[data-oiclose]')) {
        try { W.localStorage.setItem(CLOSE_KEY, String(Date.now() + CLOSE_MS)); } catch { /* private mode: closed for this page only */ }
        for (const el of W.document.querySelectorAll('[data-oibanner]')) { el.innerHTML = ''; el.__oih = ''; }
        return;
      }
      if (t.closest('[data-oigo]')) {
        const d = decide(envOf(lastCtx));
        if (d.bannerUrl) W.location.href = d.bannerUrl;
        return;
      }
      const ib = t.closest('[data-oiinstall]');
      if (ib) { e.preventDefault(); install(ib.dataset.oiinstall); }
    });
  }

  const api = { banner, button, bind, _t: { decide, family, loopbackHttp, CLOSE_KEY, CLOSE_MS, HIGHLIGHT_MS, HL_WAIT_MS } };
  if (W) W.orchInstall = api;
  else globalThis.orchInstall = api;
})();
