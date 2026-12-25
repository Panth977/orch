// 1.2.6 T1 (F148): on a phone a page or a PDF is a frame that keeps every touch, so the lightbox steps from areas of
// its own. A swipe is at least 40 px across and more across than up or down (left next, right previous) and steps
// once, on the head bar on every kind and on the step bar under a page or PDF; a 39 px or a more vertical move does
// not. The stage steps only while it holds no frame. A swipe that starts on Download or Close steps and presses
// neither. The step bar shows only for a page or PDF, with more than one file, under 820 px (web/files.css).
// The real web/files.js runs in a vm with the web/app.js chip functions and a small DOM stand-in, as
// test/lightbox-steps.test.mjs does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const APP = fs.readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');
const FILES = fs.readFileSync(new URL('../web/files.js', import.meta.url), 'utf8');
const CSS = fs.readFileSync(new URL('../web/files.css', import.meta.url), 'utf8');

function pick(name) {
  const f = APP.match(new RegExp(`^(?:async )?function ${name}\\(`, 'm'));
  if (f) return APP.slice(f.index, APP.indexOf('\n}\n', f.index) + 2);
  const c = APP.match(new RegExp(`^const ${name} = .*;(?: \\/\\/.*)?$`, 'm'));
  if (c) return c[0];
  const m = APP.match(new RegExp(`^const ${name} = `, 'm'));
  if (m && /=> \{$/.test(APP.slice(m.index, APP.indexOf('\n', m.index)))) return APP.slice(m.index, APP.indexOf('\n};\n', m.index) + 3);
  if (m) return APP.slice(m.index, APP.indexOf(';\n', m.index) + 1);
  throw new Error(`no ${name} in web/app.js`);
}
const NAMES = ['esc', 'attName', 'fileUrl', 'withMsg', 'attsOf', 'isSound', 'mediaUrl', 'VIDEO_MIN', 'vidKind', 'vidOf', 'msgFiles', 'filesOf', 'fileChips', 'agentFiles', 'qVideo'];

// A stand-in element: innerHTML kept as text, one stand-in per selector, handlers kept by event name.
function el(tag = 'div') {
  const kids = new Map();
  const attrs = new Map();
  const cls = new Set();
  const on = {};
  let html = '';
  const e = {
    tagName: tag.toUpperCase(), src: '', textContent: '', title: '', href: '', isConnected: true, inert: false, on,
    get innerHTML() { return html; },
    set innerHTML(v) { html = String(v); kids.clear(); },
    classList: { add: (c) => cls.add(c), remove: (c) => cls.delete(c), toggle: (c, v) => ((v ?? !cls.has(c)) ? cls.add(c) : cls.delete(c)), contains: (c) => cls.has(c) },
    setAttribute: (k, v) => attrs.set(k, String(v)), getAttribute: (k) => attrs.get(k) ?? null, hasAttribute: (k) => attrs.has(k), removeAttribute: (k) => attrs.delete(k),
    addEventListener(k, f) { on[k] = f; }, removeEventListener() {}, focus() {}, remove() { e.isConnected = false; }, insertAdjacentHTML(_, h) { html += h; },
    contains: () => true,
    querySelector(sel) {
      if (sel === 'iframe[data-frame]' && !/<iframe[^>]*data-frame/.test(html)) return null;
      if (sel === '[data-text]' && !/data-text/.test(html)) return null;
      if (!kids.has(sel)) kids.set(sel, el(sel.startsWith('iframe') ? 'iframe' : 'div'));
      return kids.get(sel);
    },
    querySelectorAll: () => [],
  };
  return e;
}

/** The page in a vm: the state, web/files.js as window.orchFiles, the chips on screen as stand-ins. */
function page(state = {}, online = true) {
  const window = {};
  const st = { questions: [], chat: [], releases: [], rnd: { sessions: [] }, ...state };
  const body = el('body');
  body.children = [];
  body.append = (c) => body.children.push(c);
  const screen = { chips: [], focused: null };
  const keys = {};
  const document = { body, activeElement: null, createElement: (t) => el(t), querySelectorAll: (s) => (s === '.ofc[data-ofk]' ? screen.chips.filter((c) => c.isConnected) : []) };
  const g = vm.createContext({
    window, document, console, URL, TextDecoder, AbortController, setTimeout, clearTimeout, Date, JSON, Map, Set, Number, String, Math, Array, Object,
    encodeURIComponent, decodeURIComponent, localStorage: { getItem: () => null, setItem() {} },
    location: { pathname: '/p/proja/', origin: 'http://x', href: 'http://x/p/proja/' },
    history: { state: null, pushState(s) { this.state = s; }, back() { this.state = null; } },
    requestAnimationFrame: () => 0, matchMedia: () => ({ matches: true }), innerWidth: 1440, innerHeight: 900,
    addEventListener: (k, f) => { keys[k] = f; }, removeEventListener: () => {}, getComputedStyle: () => ({ overflowX: 'visible', overflowY: 'visible' }),
    fetch: async (u) => ({ ok: true, headers: { get: (k) => (k === 'content-type' ? (/\.pdf$/.test(u) ? 'application/pdf' : 'text/html') : null) }, body: null, text: async () => '<!doctype html><p>page</p>' }),
    BASE: '/p/proja', DEMO: false, ui: { offline: false }, S: () => st,
    savedOffline: () => 'yes', notSaved: () => '', looking: '', ic: () => '',
  });
  g.globalThis = g;
  vm.runInContext(FILES, g);
  vm.runInContext(`${NAMES.map(pick).join('\n')}\n${NAMES.map((n) => `this.${n} = ${n};`).join('\n')}`, g);
  const F = window.orchFiles;
  const root = el('main');
  // Draws a thread: each message's chips, then the rail (as web/app.js render then syncRail); the chips on screen.
  function draw(msgs, railKey, railFiles = g.filesOf(msgs)) {
    screen.chips = [];
    let html = msgs.map((m) => g.fileChips(g.msgFiles(m), m.id)).join('');
    if (railKey != null) html += F.rail({ key: railKey, files: railFiles });
    for (const [, k, i, name] of html.matchAll(/data-ofk="([^"]*)" data-ofi="(\d+)" title="([^"]*)"/g)) {
      const c = el('button');
      c.setAttribute('data-ofk', k);
      c.setAttribute('data-ofi', i);
      c.name = name;
      c.rect = { top: 100, bottom: 148, left: 10, right: 210, width: 200, height: 48 };
      c.getBoundingClientRect = () => c.rect;
      c.closest = (s) => (s.startsWith('.ofc[data-ofk]') ? c : null);
      c.focus = () => { screen.focused = c; };
      screen.chips.push(c);
    }
    F.bind(root, { online: () => online, saved: async () => false, thread: () => railKey });
    return html;
  }
  const chip = (k, name) => screen.chips.find((c) => c.getAttribute('data-ofk') === k && c.name === name);
  const click = (c) => root.on.click({ target: c, preventDefault() {} });
  const lb = () => body.children.filter((x) => x.isConnected).at(-1);
  const meta = () => lb().querySelector('.oflb-meta').textContent;
  const name = () => lb().querySelector('.oflb-name').textContent;
  const at = () => `${name()} · ${meta()}`;
  const next = (d = 1) => lb().on.click({ target: { closest: (s) => (s === '[data-lb-step]' ? { getAttribute: () => String(d) } : null) } });
  const key = (k) => keys.keydown({ key: k, preventDefault() {}, stopImmediatePropagation() {}, target: { closest: () => null } });
  return { g, F, st, draw, chip, click, lb, meta, name, at, next, key, screen, close: () => F.close() };
}

const KB = 1024;
const t0 = '2026-12-25T18:03:00.000Z';
const t1 = '2026-12-25T18:04:00.000Z';
// The F147 thread: jo attach's own message with a.png and b.pdf, then the answer with its VIDEO: page.
const attach = { id: 'r2', from: 'rnd', kind: 'attach', text: 'files', at: t0,
  attachments: ['/s/media/a.png', '/s/media/b.pdf'],
  files: [{ name: 'a.png', url: '/p/proja/media/a.png', bytes: 6 * KB, kind: 'image' }, { name: 'b.pdf', url: '/p/proja/media/b.pdf', bytes: 1 * KB, kind: 'pdf' }] };
const answer = { id: 'r3', from: 'rnd', text: 'Two ways to lay out the cache screen.', at: t1, video: 'rnd-R1-1.html',
  videoFile: { name: 'rnd-R1-1.html', url: '/p/proja/media/rnd-R1-1.html', bytes: 40 * KB, kind: 'video' } };
const F147 = [attach, answer];

const settle = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); };
// Where a touch starts: a stand-in target whose closest() answers for the area it sits in.
function on(p, area) {
  const box = p.lb();
  const stage = box.querySelector('.oflb-stage');
  const sel = {
    name: ['.oflb-head'], dl: ['.oflb-head', '.oflb-dl'], close: ['.oflb-head', '[data-lb-close]'],
    bar: ['.oflb-bar'], stage: ['.oflb-stage', '[data-lb-stage]'], scrim: ['[data-lb-close]'],
  }[area];
  const t = {
    closest: (s) => (s.split(',').some((x) => sel.includes(x.trim())) ? (s.includes('.oflb-stage') && !s.includes('head') ? stage : t) : (s === '.oflb-stage' && area === 'stage' ? stage : null)),
    hasAttribute: (k) => area === 'stage' && k === 'data-lb-stage',
    classList: area === 'stage' ? stage.classList : { contains: () => false },
    parentElement: stage,
  };
  return t;
}
let pid = 0;
function swipe(p, area, dx, dy = 0) {
  const id = ++pid;
  const target = on(p, area);
  p.lb().on.pointerdown({ isPrimary: true, pointerId: id, clientX: 200, clientY: 300, target });
  p.lb().on.pointerup({ isPrimary: true, pointerId: id, clientX: 200 + dx, clientY: 300 + dy, target });
  return target;
}
const counter = (p) => p.meta().split(' · ').pop();
const bar = (p) => p.lb().querySelector('.oflb-bar').textContent;
const framed = (p) => p.lb().classList.contains('framed');

test('swipeStep: 40 px across steps once, left next and right previous; 39 px or a more vertical move does not', () => {
  const { F } = page();
  assert.equal(F.swipeStep(-40, 0), 1);
  assert.equal(F.swipeStep(40, 0), -1);
  assert.equal(F.swipeStep(-39, 0), 0);
  assert.equal(F.swipeStep(39, 0), 0);
  assert.equal(F.swipeStep(-40, 39), 1);
  assert.equal(F.swipeStep(-40, 40), 0, 'as vertical as horizontal: no step');
  assert.equal(F.swipeStep(60, -80), 0, 'a vertical drag');
  assert.equal(F.swipeStep(0, 0), 0, 'a tap');
});

test('S1: from each of the 3 chips, 4 swipes left then 4 right on the head bar step once each and wrap', async () => {
  for (const [k, n, first] of [['r2', 'a.png', 1], ['r2', 'b.pdf', 2], ['r3', 'rnd-R1-1.html', 3]]) {
    const p = page();
    p.draw(F147, 'rnd:R1');
    p.click(p.chip(k, n));
    await settle();
    assert.equal(counter(p), `${first} of 3`);
    const seen = [];
    for (let i = 0; i < 4; i++) { swipe(p, 'name', -40); await settle(); seen.push(counter(p)); }
    for (let i = 0; i < 4; i++) { swipe(p, 'name', 40); await settle(); seen.push(counter(p)); }
    const at = (d) => `${((first - 1 + d) % 3 + 3) % 3 + 1} of 3`;
    assert.deepEqual(seen, [at(1), at(2), at(3), at(4), at(3), at(2), at(1), at(0)], `from ${n}`);
    p.close();
  }
});

test('S2: the step bar is on for b.pdf and the answer page, off for a.png; it says "n of 3 · swipe to step" and steps', async () => {
  const p = page();
  p.draw(F147, 'rnd:R1');
  p.click(p.chip('r2', 'a.png'));
  await settle();
  assert.equal(framed(p), false, 'a picture: no frame, no step bar');
  swipe(p, 'stage', -40); await settle();
  assert.equal(p.name(), 'b.pdf');
  assert.equal(framed(p), true, 'a pdf: the step bar shows');
  assert.equal(bar(p), '2 of 3 \u00b7 swipe to step');
  swipe(p, 'bar', -40); await settle();
  assert.equal(p.name(), 'rnd-R1-1.html');
  assert.equal(framed(p), true, 'the answer page: the step bar shows');
  assert.equal(bar(p), '3 of 3 \u00b7 swipe to step');
  swipe(p, 'bar', -40); await settle();
  assert.equal(counter(p), '1 of 3', 'wraps');
  swipe(p, 'bar', 40); await settle();
  assert.equal(counter(p), '3 of 3', 'wraps back');
  swipe(p, 'bar', -39); await settle();
  assert.equal(counter(p), '3 of 3', '39 px on the step bar: no step');
  p.close();
});

test('S3: inside a page or a PDF the stage is not a swipe area; a picture, text and the Download box stage still steps', async () => {
  const md = { name: 'notes.md', url: '/p/proja/media/notes.md', bytes: 2 * KB, kind: 'text' };
  const zip = { name: 'pack.zip', url: '/p/proja/media/pack.zip', bytes: 3 * KB, kind: 'archive' };
  const p = page();
  p.draw([{ id: 'r4', from: 'rnd', text: 'files', at: t0, files: [attach.files[0], attach.files[1], md, zip] }], 'rnd:R1');
  p.click(p.chip('r4', 'b.pdf'));
  await settle();
  swipe(p, 'stage', -80); await settle();
  assert.equal(p.name(), 'b.pdf', 'a touch on a framed stage never steps');
  swipe(p, 'name', -40); await settle();
  assert.equal(p.name(), 'notes.md');
  assert.equal(framed(p), false);
  swipe(p, 'stage', -40); await settle();
  assert.equal(p.name(), 'pack.zip', 'text: the stage steps');
  swipe(p, 'stage', -40); await settle();
  assert.equal(p.name(), 'a.png', 'the Download box: the stage steps');
  p.lb().querySelector('.oflb-stage').classList.add('full');
  swipe(p, 'stage', -40); await settle();
  assert.equal(p.name(), 'a.png', 'a zoomed picture scrolls instead');
  swipe(p, 'name', -40); await settle();
  assert.equal(p.name(), 'b.pdf', 'the head bar still steps');
  p.close();
});

test('S4: a tap or a vertical drag on the head bar or step bar does not step; a swipe from Download or Close presses neither', async () => {
  const p = page();
  p.draw(F147, 'rnd:R1');
  p.click(p.chip('r2', 'b.pdf'));
  await settle();
  for (const a of ['name', 'bar']) {
    swipe(p, a, -10, 3); swipe(p, a, 5, 60); swipe(p, a, -30, -120); await settle();
    assert.equal(counter(p), '2 of 3', `${a}: tap and vertical drags`);
  }
  for (const [a, want] of [['dl', '3 of 3'], ['close', '1 of 3']]) {
    const t = swipe(p, a, -40); await settle();
    let prevented = false;
    p.lb().on.click({ target: t, preventDefault() { prevented = true; } });
    assert.equal(counter(p), want, `a swipe from ${a} steps`);
    assert.equal(p.F.isOpen(), true, `a swipe from ${a} does not close`);
    assert.equal(prevented, true, `the click a swipe from ${a} ends with does nothing (no download)`);
  }
  p.close();
  // a tap on Close, with no swipe before it, closes; a tap on Download is left to the link
  p.click(p.chip('r2', 'b.pdf'));
  await settle();
  let prevented = false;
  p.lb().on.click({ target: on(p, 'dl'), preventDefault() { prevented = true; } });
  assert.equal(prevented, false, 'a tap on Download downloads');
  assert.equal(p.F.isOpen(), true);
  p.lb().on.click({ target: on(p, 'close'), preventDefault() {} });
  assert.equal(p.F.isOpen(), false, 'a tap on Close closes');
});

test('S4: a touch that starts outside every swipe area, or a second finger, does not step', async () => {
  const p = page();
  p.draw(F147, 'rnd:R1');
  p.click(p.chip('r2', 'a.png'));
  await settle();
  p.lb().on.pointerdown({ isPrimary: true, pointerId: 90, clientX: 200, clientY: 300, target: on(p, 'scrim') });
  p.lb().on.pointerup({ isPrimary: true, pointerId: 90, clientX: 100, clientY: 300, target: on(p, 'scrim') });
  p.lb().on.pointerdown({ isPrimary: false, pointerId: 91, clientX: 200, clientY: 300, target: on(p, 'name') });
  p.lb().on.pointerup({ isPrimary: false, pointerId: 91, clientX: 100, clientY: 300, target: on(p, 'name') });
  await settle();
  assert.equal(counter(p), '1 of 3');
  p.close();
});

test('one file: no counter and no step bar text', async () => {
  const p = page();
  p.draw([{ id: 'r5', from: 'rnd', text: 'one', at: t0, files: [attach.files[1]] }], 'rnd:R1');
  p.click(p.chip('r5', 'b.pdf'));
  await settle();
  assert.equal(p.meta(), '1 KB');
  assert.equal(bar(p), '');
  assert.equal(p.lb().classList.contains('one'), true);
  p.close();
});

test('the step bar CSS: 48 px, 13 px muted text, shown only for a frame with more than one file and only under 820 px', () => {
  const css = CSS.replace(/\/\*[\s\S]*?\*\//g, '');
  const base = css.match(/^\.oflb-bar \{([^}]*)\}/m)?.[1] ?? '';
  assert.match(base, /display: none;/);
  assert.match(base, /height: 48px;/);
  assert.match(base, /font-size: 13px;/);
  assert.match(base, /color: var\(--muted\);/);
  assert.match(base, /touch-action: none;/);
  assert.match(css, /^\.oflb-head \{[^}]*touch-action: none;/m, 'the head bar takes no browser pan (no pointercancel)');
  assert.match(css, /^\.oflb-text \{[^}]*touch-action: pan-y pinch-zoom;/m, 'a swipe across text steps; the browser takes only up and down');
  const shows = [...css.matchAll(/([^{}]+)\{[^{}]*display: flex;[^{}]*\}/g)].filter((m) => /\.oflb-bar\s*$/.test(m[1].trim()));
  assert.equal(shows.length, 1, 'one rule shows the step bar');
  assert.equal(shows[0][1].trim(), '.oflb.framed:not(.one) .oflb-bar');
  const phone = css.slice(css.indexOf('@media (max-width: 819.98px)'));
  const block = phone.slice(0, phone.indexOf('\n}\n') + 2);
  assert.ok(block.includes('.oflb.framed:not(.one) .oflb-bar { display: flex; }'), 'inside the under-820 px block only');
});

test('the lightbox draws the step bar under the stage', () => {
  assert.match(FILES, /<div class="oflb-stage" data-lb-stage><\/div>\n  <div class="oflb-bar" aria-hidden="true"><\/div>/);
});

test('hasFrame: a page and a pdf stage hold a frame; a picture, text, the Download box and a video file do not', () => {
  const { F } = page();
  assert.equal(F.hasFrame('<iframe class="oflb-frame" src="/m/b.pdf"></iframe>'), true);
  assert.equal(F.hasFrame('<div class="oflb-v"><iframe data-frame></iframe></div>'), true);
  for (const h of ['<img class="oflb-img">', '<pre class="oflb-text" data-text>Loading</pre>', '<div class="oflb-msg"><a class="oflb-btn">Download</a></div>', '<div class="oflb-v"><video></video></div>', '']) assert.equal(F.hasFrame(h), false, h);
});
