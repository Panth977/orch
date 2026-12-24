// Install orch and the secure-address banner (web/install.js decide()), and the installed app's manifest.
// The browser parts (Chrome's install dialog, the Safari sheets) are checked in Chromium and WebKit.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'web/install.js'), 'utf8');
const bare = () => { const c = vm.createContext({ URL, URLSearchParams, setTimeout, clearTimeout }); vm.runInContext(SRC, c); return c.orchInstall; };
const { decide, family, CLOSE_KEY } = bare()._t;

const NOW = Date.UTC(2026, 11, 25, 12);
const SECURE = { url: 'https://localhost:4791', until: '2027-03-01T00:00:00.000Z' };
const CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SAFARI_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const FIREFOX = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14.0; rv:133.0) Gecko/20100101 Firefox/133.0';
const env = (o = {}) => ({ hasOrch: true, secure: SECURE, origin: 'https://127.0.0.1:4791', pathname: '/p/orch/', search: '', hash: '#/r/1.0.0', secureContext: true, standalone: false, installed: false, canPrompt: false, closedUntil: 0, now: NOW, ua: CHROME, platform: 'MacIntel', touch: 0, ...o });

test('banner: on another address it opens the secure name on the same path and route', () => {
  const d = decide(env());
  assert.equal(d.banner, 'go');
  assert.equal(d.bannerUrl, 'https://localhost:4791/p/orch/#/r/1.0.0');
  assert.equal(d.here, '127.0.0.1:4791');
  // Plain http on the IP: the same banner.
  assert.equal(decide(env({ origin: 'http://127.0.0.1:4790', secureContext: false })).banner, 'go');
  assert.equal(decide(env({ pathname: '/', hash: '#/settings/offline', search: '?x=1' })).bannerUrl, 'https://localhost:4791/?x=1#/settings/offline');
  // Only an https secure name is followed: anything else counts as none.
  for (const url of ['javascript:alert(1)', 'data:text/html,x', 'http://localhost:4790', 'not a url']) {
    const d = decide(env({ secure: { url }, origin: 'http://192.168.1.20:4790', secureContext: false }));
    assert.equal(d.banner, 'none', url);
    assert.equal(d.bannerUrl, null);
    assert.equal(d.button, null);
  }
});

test('banner: not on the secure name, not in the installed app, not in the demo, not without orch', () => {
  assert.equal(decide(env({ origin: 'https://localhost:4791' })).banner, null);
  assert.equal(decide(env({ standalone: true })).banner, null);
  assert.equal(decide(env({ pathname: '/demo/' })).banner, null);
  assert.equal(decide(env({ hasOrch: false })).banner, null);
  assert.equal(decide(env({ hasOrch: false })).button, null);
});

test('banner: no secure name shows "none" off loopback http', () => {
  assert.equal(decide(env({ secure: null, origin: 'http://192.168.1.20:4790', secureContext: false })).banner, 'none');
  // http://localhost is a secure context: install and offline work there, no banner.
  assert.equal(decide(env({ secure: null, origin: 'http://localhost:4790', secureContext: true })).banner, null);
  // The certificate expired while the page was open: the next payload has no secure name.
  assert.equal(decide(env({ secure: null, secureContext: false, origin: 'http://100.64.0.1:4790' })).banner, 'none');
});

test('banner by address (1.0.1 P8): no secure name hides it only on plain http on loopback', () => {
  const none = (origin, secureContext = true) => decide(env({ secure: null, origin, secureContext }));
  // https on a LAN IP with orch's own certificate clicked through: a secure context, but the service worker is refused.
  const ipHttps = none('https://192.168.1.20:4791', true);
  assert.equal(ipHttps.banner, 'none');
  assert.equal(ipHttps.button, null); // no Install button where the banner says install is off
  assert.equal(none('http://192.168.1.20:4790', false).banner, 'none');
  assert.equal(none('https://localhost:4791', true).banner, 'none'); // orch's own certificate on localhost: refused too
  for (const o of ['http://localhost:4790', 'http://127.0.0.1:4790', 'http://[::1]:4790']) {
    assert.equal(none(o, true).banner, null, o);
    assert.equal(none(o, true).button, null, o); // Chrome has not offered yet
    assert.equal(decide(env({ secure: null, origin: o, canPrompt: true })).button, 'prompt', o);
  }
  // What the browser reports does not matter, only the address.
  assert.equal(none('http://localhost:4790', false).banner, null);
  assert.equal(none('http://127.0.0.2:4790', true).banner, 'none');
  assert.equal(none('http://localhost.orch.example.com:4790', true).banner, 'none');
  // With a secure name (the stand-in https://localhost:4791): 127.0.0.1 banner, localhost none.
  assert.equal(decide(env({ origin: 'https://127.0.0.1:4791' })).banner, 'go');
  assert.equal(decide(env({ origin: 'http://127.0.0.1:4790', secureContext: true })).banner, 'go');
  assert.equal(decide(env({ origin: 'https://localhost:4791' })).banner, null);
  // The exact words on the https IP page.
  const b = browser({ href: 'https://192.168.1.20:4791/', secureContext: true });
  const h = b.api.banner({ data: { orch: { secure: null } } });
  assert.match(h, /<span class="oit">Install and offline are off on this address: orch has no secure name yet\.<\/span>/);
  assert.match(h, />How to turn it on<\/a>/);
});

test('banner: the cross hides it for 7 days', () => {
  const DAY = 24 * 3600 * 1000;
  assert.equal(bare()._t.CLOSE_MS, 7 * DAY);
  assert.equal(decide(env({ closedUntil: NOW + 7 * DAY })).banner, null);
  assert.equal(decide(env({ closedUntil: NOW + 1 })).banner, null);
  assert.equal(decide(env({ closedUntil: NOW })).banner, 'go');
  assert.equal(decide(env({ closedUntil: NOW - DAY })).banner, 'go');
  // Closing the banner does not hide the Install button.
  assert.equal(decide(env({ closedUntil: NOW + DAY })).button, 'go');
});

test('Install button: each row of the browser table', () => {
  const onName = { origin: 'https://localhost:4791' };
  assert.equal(decide(env({ ...onName, canPrompt: true })).button, 'prompt'); // Chrome or Edge offers install
  assert.equal(decide(env({ ...onName })).button, null); // Chrome has not offered (yet, or already installed)
  assert.equal(decide(env({ ...onName, ua: IPHONE, touch: 5, platform: 'iPhone' })).button, 'ios');
  assert.equal(decide(env({ ...onName, ua: SAFARI_MAC, platform: 'MacIntel', touch: 5 })).button, 'ios'); // an iPad asks for the desktop site
  assert.equal(decide(env({ ...onName, ua: SAFARI_MAC })).button, 'mac');
  assert.equal(decide(env({ ...onName, ua: FIREFOX })).button, null); // cannot install
  const go = decide(env({ ua: FIREFOX }));
  assert.equal(go.button, 'go'); // any browser on a non-secure address
  assert.equal(go.buttonUrl, 'https://localhost:4791/?install=1');
  assert.equal(decide(env({ ...onName, canPrompt: true, standalone: true })).button, null);
  assert.equal(decide(env({ ...onName, canPrompt: true, installed: true })).button, null);
  // No secure name: plain http on loopback installs where it is; anywhere else the button is hidden.
  assert.equal(decide(env({ secure: null, origin: 'http://localhost:4790', canPrompt: true })).button, 'prompt');
  assert.equal(decide(env({ secure: null, origin: 'http://192.168.1.20:4790', secureContext: false, canPrompt: true })).button, null);
  assert.equal(decide(env({ secure: null, origin: 'https://192.168.1.20:4791', secureContext: true, canPrompt: true, ua: IPHONE, touch: 5 })).button, null);
  assert.equal(family({ ua: CHROME, platform: 'MacIntel' }), 'other');
});

/** A small stand-in browser for the html: location, storage, matchMedia. */
function browser({ href, ua = CHROME, standalone = false, secureContext = true, store = {} }) {
  const u = new URL(href);
  const listeners = {};
  const win = {
    location: { origin: u.origin, pathname: u.pathname, search: u.search, hash: u.hash, href },
    navigator: { userAgent: ua, platform: 'MacIntel', maxTouchPoints: 0 },
    isSecureContext: secureContext,
    matchMedia: (q) => ({ matches: standalone && q.includes('standalone') }),
    localStorage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); } },
    addEventListener: (t, f) => { listeners[t] = f; },
    document: { getElementById: () => ({}), querySelector: () => null, querySelectorAll: () => [] },
  };
  win.window = win;
  const c = vm.createContext({ ...win, URL, URLSearchParams, setTimeout, clearTimeout, Date });
  c.window = c;
  vm.runInContext(SRC, c);
  return { api: c.orchInstall, listeners, store };
}

test('the banner and the button say the exact words', () => {
  const ctx = { data: { orch: { secure: SECURE } } };
  const ip = browser({ href: 'https://127.0.0.1:4791/p/orch/#/r/1.0.0' });
  assert.match(ip.api.banner(ctx), /You are on <b>127.0.0.1:4791<\/b>\. Install and offline work on orch's secure name\.<\/span><button class="btn small primary" data-oigo>Open secure name<\/button>/);
  assert.match(ip.api.button(ctx), /data-oiinstall="go"[^>]*>.*<span>Install orch<\/span>/s);
  const none = browser({ href: 'http://192.168.1.20:4790/', secureContext: false });
  assert.match(none.api.banner({ data: { orch: { secure: null } } }), /Install and offline are off on this address: orch has no secure name yet\.<\/span><a class="btn small" href="\/#\/settings\/address" data-oihow>How to turn it on<\/a>/);
  assert.match(none.api.button({ data: { orch: { secure: null } } }), /data-oislot hidden><\/div>/);
  // Closed in this browser: stored for 7 days.
  const closed = browser({ href: 'https://127.0.0.1:4791/', store: { [CLOSE_KEY]: String(Date.now() + 1000) } });
  assert.doesNotMatch(closed.api.banner(ctx), /oibanner"/);
  // The installed app: nothing.
  const app = browser({ href: 'https://localhost:4791/', standalone: true });
  assert.doesNotMatch(app.api.banner(ctx) + app.api.button(ctx), /oibanner"|data-oiinstall/);
  // No orch in the payload (an older engine): nothing, and no error.
  assert.doesNotMatch(ip.api.banner({ data: {} }) + ip.api.button({}), /oibanner"|data-oiinstall/);
});

test('Chrome offers install: the button appears; the manifest names orch with 192, 512 and maskable icons', () => {
  const b = browser({ href: 'https://localhost:4791/' });
  const ctx = { data: { orch: { secure: SECURE } } };
  assert.doesNotMatch(b.api.button(ctx), /data-oiinstall/);
  b.listeners.beforeinstallprompt({ preventDefault() {}, prompt: async () => {}, userChoice: Promise.resolve({ outcome: 'accepted' }) });
  assert.match(b.api.button(ctx), /data-oiinstall="prompt"/);
  b.listeners.appinstalled();
  assert.doesNotMatch(b.api.button(ctx), /data-oiinstall/);

  const m = JSON.parse(fs.readFileSync(path.join(ROOT, 'web/manifest.webmanifest'), 'utf8'));
  assert.equal(m.name, 'orch');
  assert.equal(m.short_name, 'orch');
  assert.equal(m.start_url, '/');
  assert.equal(m.scope, '/'); // home and every /p/<id>/
  assert.equal(m.display, 'standalone');
  const size = (f) => { const b = fs.readFileSync(path.join(ROOT, 'web', f)); assert.equal(b.toString('latin1', 1, 4), 'PNG'); return `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`; };
  for (const want of [['192x192', 'any'], ['512x512', 'any'], ['192x192', 'maskable'], ['512x512', 'maskable']]) {
    const i = m.icons.find((x) => x.sizes === want[0] && x.purpose === want[1]);
    assert.ok(i, want.join(' '));
    assert.equal(size(i.src.slice(1)), want[0]);
  }
});

/**
 * A stand-in secure-name home opened with ?install=1, on a fake clock: the sidebar slot, app.js's redraw of
 * put(foot, I.button(c)) every 100 ms, Chrome's install event at a given time, and a phone or desktop width.
 */
function homePage({ search = '?install=1', phone = false, ua = CHROME } = {}) {
  let t = 0;
  let timers = [];
  const fakeSetTimeout = (fn, ms = 0) => { timers.push({ at: t + ms, fn }); return timers.length; };
  const advance = (to) => {
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const next = timers[0];
      if (!next || next.at > to) break;
      timers.shift();
      t = next.at;
      next.fn();
    }
    t = to;
  };
  const listeners = {};
  const body = { cls: new Set(), classList: null };
  body.classList = { add: (c) => body.cls.add(c), remove: (c) => body.cls.delete(c), contains: (c) => body.cls.has(c) };
  let slotHtml = ''; // what is drawn in the slot now
  const slot = { hidden: false, get innerHTML() { return slotHtml; }, set innerHTML(v) { slotHtml = v; } };
  let scrolled = 0;
  const btn = { scrollIntoView: () => { scrolled++; } };
  const href = `https://localhost:4791/${search}`;
  const u = new URL(href);
  const replaced = [];
  const win = {
    location: { origin: u.origin, pathname: u.pathname, search: u.search, hash: u.hash, href },
    history: { state: null, replaceState: (s, _, url) => replaced.push(url) },
    navigator: { userAgent: ua, platform: 'MacIntel', maxTouchPoints: 0 },
    isSecureContext: true,
    matchMedia: (q) => ({ matches: q === '(max-width: 820px)' ? phone : false }),
    localStorage: { getItem: () => null, setItem() {} },
    addEventListener: (ty, f) => { listeners[ty] = f; },
    document: {
      body,
      head: { append() {} },
      getElementById: () => ({}),
      createElement: () => ({}),
      addEventListener() {},
      querySelector: (q) => (q === '[data-oislot]' ? slot : q === '[data-oiinstall]' && /data-oiinstall/.test(slotHtml) ? btn : null),
      querySelectorAll: (q) => (q === '[data-oislot]' ? [slot] : []),
    },
  };
  const c = vm.createContext({ ...win, URL, URLSearchParams, setTimeout: fakeSetTimeout, clearTimeout() {}, Date: { now: () => t } });
  c.window = c;
  vm.runInContext(SRC, c);
  const api = c.orchInstall;
  const ctx = { data: { orch: { secure: SECURE } } };
  // app.js: put(foot, I.button(c)) replaces the slot's children with the new html (the morph keeps equal nodes).
  const draw = () => { slotHtml = api.button(ctx).replace(/^<div[^>]*>|<\/div>$/g, ''); api.bind(body, ctx); };
  const fire = () => listeners.beforeinstallprompt({ preventDefault() {}, prompt: async () => {}, userChoice: Promise.resolve({ outcome: 'dismissed' }) });
  return { t: () => t, advance, draw, fire, body, replaced, scrolled: () => scrolled, html: () => slotHtml };
}

/** Runs the page for 12 s: draws at 0 and every 100 ms, fires the install event at `at` (or never), samples each 10 ms. */
function runHighlight({ at, phone = false, ua = CHROME, search } = {}) {
  const p = homePage({ phone, ua, search });
  p.draw();
  let first = null; let hlFrom = null; let hlTo = null; let sideWhileHl = true; let fired = false;
  for (let ms = 0; ms <= 12000; ms += 10) {
    p.advance(ms);
    if (at != null && !fired && ms >= at) { p.fire(); fired = true; }
    if (ms % 100 === 0) p.draw();
    const h = p.html();
    if (first == null && /data-oiinstall/.test(h)) first = ms;
    if (/\boihl\b/.test(h)) { if (hlFrom == null) hlFrom = ms; hlTo = ms; if (phone && ms > hlFrom && !p.body.cls.has('side-open')) sideWhileHl = false; }
  }
  return { p, first, hlFrom, hlTo, sideWhileHl };
}

test('highlight (1.0.1 P9): 3 s from the moment the button is drawn, through redraws, whenever the install event comes', () => {
  for (const at of [0, 200, 600, 1000, 2500]) {
    const r = runHighlight({ at });
    assert.equal(r.first, at, `button at ${at}`);
    assert.equal(r.hlFrom, at, `highlight starts with the button at ${at}`);
    const len = r.hlTo - r.hlFrom + 10;
    assert.ok(len >= 2700 && len <= 3300, `at ${at}: highlighted ${len} ms`);
    assert.equal(len, 3000);
    assert.doesNotMatch(r.p.html(), /oihl/); // and gone after
    assert.equal(r.p.body.cls.has('side-open'), false); // desktop: the drawer is not touched
  }
  // The ?install=1 is taken off the address at once, the route kept.
  const p = homePage({ search: '?install=1&x=2' });
  assert.deepEqual([...p.replaced], ['/?x=2']);
});

test('highlight: Safari draws the button on the first render: 3 s from then; no ?install: no highlight', () => {
  const r = runHighlight({ at: null, ua: SAFARI_MAC });
  assert.equal(r.first, 0);
  assert.equal(r.hlTo - r.hlFrom + 10, 3000);
  const plain = runHighlight({ at: 0, search: '' });
  assert.equal(plain.first, 0);
  assert.equal(plain.hlFrom, null);
});

test('highlight: no button within 10 s, nothing is highlighted', () => {
  const never = runHighlight({ at: null });
  assert.equal(never.first, null);
  assert.equal(never.hlFrom, null);
  const late = runHighlight({ at: 10500 });
  assert.equal(late.first, 10500);
  assert.equal(late.hlFrom, null);
  // At 10 s exactly it still counts.
  const edge = runHighlight({ at: 10000 });
  assert.equal(edge.hlFrom, 10000);
  assert.equal(edge.p.body.cls.has('side-open'), false);
});

test('highlight on a phone: the drawer opens while highlighted and stays open after', () => {
  for (const at of [0, 1000]) {
    const r = runHighlight({ at, phone: true });
    assert.equal(r.hlTo - r.hlFrom + 10, 3000);
    assert.equal(r.sideWhileHl, true, `side-open during the highlight (at ${at})`);
    assert.equal(r.p.body.cls.has('side-open'), true, 'still open after');
    assert.ok(r.p.scrolled() >= 1, 'the button is brought into view');
  }
  // No highlight: the drawer stays closed.
  assert.equal(runHighlight({ at: null, phone: true }).p.body.cls.has('side-open'), false);
});
