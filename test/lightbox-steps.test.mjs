// 1.2.5 T1 (F147): the lightbox steps through the thread's files, the rail's list read from the bottom up (thread
// order, oldest first), from a chip in any message as from the rail. jo attach posts its own R&D message and the
// answer another; their 3 files step 1 of 3 to 3 of 3 together (L1). Same files and N as the rail (L2), a Missing
// file is left out, the list is fixed at open, a one-file thread has no arrows (L3); on close focus goes to the chip
// of the file shown last, or to the chip clicked when that one is out of view (L4). The page functions are read out
// of web/app.js and run in a vm with the real web/files.js and a small DOM stand-in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const APP = fs.readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');
const FILES = fs.readFileSync(new URL('../web/files.js', import.meta.url), 'utf8');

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
    fetch: async () => { throw new Error('offline in the test'); },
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
// The F147 thread: r2 is jo attach's own message (kind attach), r3 the answer with its VIDEO: page.
const attach = { id: 'r2', from: 'rnd', kind: 'attach', text: 'files', at: t0,
  attachments: ['/s/media/a.png', '/s/media/b.pdf'],
  files: [{ name: 'a.png', url: '/p/proja/media/a.png', bytes: 6 * KB, kind: 'image' }, { name: 'b.pdf', url: '/p/proja/media/b.pdf', bytes: 1 * KB, kind: 'pdf' }] };
const answer = { id: 'r3', from: 'rnd', text: 'Two ways to lay out the cache screen.', at: t1, video: 'rnd-R1-1.html',
  videoFile: { name: 'rnd-R1-1.html', url: '/p/proja/media/rnd-R1-1.html', bytes: 40 * KB, kind: 'video' } };
const F147 = [attach, answer];

test('L1: the two F147 messages give one step list of 3, oldest first; each chip opens at its place', () => {
  const p = page();
  p.draw(F147, 'rnd:R1');
  p.click(p.chip('r2', 'a.png'));
  assert.equal(p.at(), 'a.png · 6 KB · 1 of 3');
  p.next(); assert.equal(p.at(), 'b.pdf · 1 KB · 2 of 3');
  p.next(); assert.equal(p.at(), 'rnd-R1-1.html · 40 KB · 3 of 3');
  p.next(); assert.equal(p.at(), 'a.png · 6 KB · 1 of 3', 'next from the last wraps to the first');
  p.next(-1); assert.equal(p.at(), 'rnd-R1-1.html · 40 KB · 3 of 3', 'previous from the first gives the last');
  p.close();
  p.click(p.chip('r2', 'b.pdf'));
  assert.equal(p.meta(), '1 KB · 2 of 3');
  p.close();
  p.click(p.chip('r3', 'rnd-R1-1.html'));
  assert.equal(p.meta(), '40 KB · 3 of 3', 'the answer chip opens at 3 of 3, never alone');
  p.key('ArrowRight'); assert.equal(p.at(), 'a.png · 6 KB · 1 of 3');
  p.key('ArrowRight'); assert.equal(p.at(), 'b.pdf · 1 KB · 2 of 3');
  p.key('ArrowLeft'); p.key('ArrowLeft'); assert.equal(p.at(), 'rnd-R1-1.html · 40 KB · 3 of 3');
  assert.equal(p.lb().classList.contains('one'), false, 'arrows shown');
  p.close();
});

test('L2: the step list is the rail list reversed, same files and N; a rail entry steps the same list', () => {
  const p = page();
  const html = p.draw(F147, 'rnd:R1');
  const rail = [...html.slice(html.indexOf('class="ofr"')).matchAll(/data-ofk="rail:rnd:R1" data-ofi="\d+" title="([^"]*)"/g)].map((x) => x[1]);
  assert.deepEqual(rail, ['rnd-R1-1.html', 'b.pdf', 'a.png'], 'the rail stays newest first');
  assert.match(html, /Files <span class="ofr-c">3<\/span>/);
  p.click(p.chip('rail:rnd:R1', 'rnd-R1-1.html'));
  assert.equal(p.meta(), '40 KB · 3 of 3', 'rnd-R1-1.html from the rail is 3 of 3');
  const steps = [];
  for (let i = 0; i < 3; i++) { p.next(); steps.push(p.name()); }
  assert.deepEqual(steps, ['a.png', 'b.pdf', 'rnd-R1-1.html']);
  assert.deepEqual(steps, [...rail].reverse(), 'steps = rail reversed, item for item');
  p.close();
  p.click(p.chip('rail:rnd:R1', 'a.png'));
  assert.equal(p.meta(), '6 KB · 1 of 3');
  p.close();
});

test('L2: a Lead room with an agent VIDEO: message, an owner picture and a form with a video', () => {
  const q = { id: 'Q1', video: 'q-9.html', videoFile: { name: 'q-9.html', url: '/p/proja/media/q-9.html', bytes: 700 * KB, kind: 'video' }, form: [] };
  const msgs = [
    { id: 'C1', from: 'agent', role: 'developer', agent: 'A1', text: 'Look', at: t0, video: 'v-1.html', videoFile: { name: 'v-1.html', url: '/p/proja/media/v-1.html', bytes: 900 * KB, kind: 'video' } },
    { id: 'C2', from: 'owner', text: 'mine', at: t0, files: [{ name: 'me.png', url: '/p/proja/file/1700000000000-me.png', bytes: 3 * KB, kind: 'image' }] },
    { id: 'C3', kind: 'question', question: 'Q1', text: 'Pick', at: t1 },
  ];
  const p = page({ questions: [q], chat: msgs });
  p.draw(msgs, 'chat');
  const rail = p.g.filesOf(msgs).map((f) => f.name);
  assert.deepEqual(JSON.parse(JSON.stringify(rail)), ['q-9.html', 'me.png', 'v-1.html']);
  p.click(p.chip('C2', 'me.png'));
  assert.equal(p.meta(), '3 KB · 2 of 3');
  p.next(); assert.equal(p.name(), 'q-9.html');
  p.next(); assert.equal(p.name(), 'v-1.html');
  p.close();
  // the form's head chip (K6) has a key of its own and names its question message
  assert.match(p.g.qVideo(q), /data-ofk="q-Q1" data-ofi="0"/);
  const head = { getAttribute: (k) => ({ 'data-ofk': 'q-Q1', 'data-ofi': '0' }[k] ?? null), closest: () => head, hasAttribute: () => false };
  p.click(head);
  assert.equal(p.at(), 'q-9.html · 700 KB · 3 of 3');
  p.close();
});

test('L2: the same file in two messages opens at the clicked message; a chip of no thread message steps its own list', () => {
  const same = { id: 'r5', from: 'rnd', text: 'again', at: '2026-12-25T18:05:00.000Z', files: [attach.files[0]] };
  const p = page();
  p.draw([...F147, same], 'rnd:R1');
  p.click(p.chip('r5', 'a.png'));
  assert.equal(p.meta(), '6 KB · 4 of 4', 'the later a.png, not the first');
  p.close();
  assert.equal(p.screen.focused, p.chip('r5', 'a.png'));
  p.click(p.chip('r2', 'a.png'));
  assert.equal(p.meta(), '6 KB · 1 of 4');
  p.close();
  // an R&D message card (web/leadmsg.js, lm-<id>) holding the thread's own a.png: its own list, focus back on it
  p.F.chips([attach.files[0], attach.files[1]], 'lm-RM1');
  const card = { getAttribute: (k) => ({ 'data-ofk': 'lm-RM1', 'data-ofi': '0' }[k] ?? null), closest: () => card, hasAttribute: () => false, isConnected: true, focus() { p.screen.focused = card; } };
  p.click(card);
  assert.equal(p.meta(), '6 KB · 1 of 2');
  p.close();
  assert.equal(p.screen.focused, card, 'never the thread chip of the same file');
});

test('L4: the stepped-to message is not drawn: focus goes to the chip clicked, never another chip of that file', () => {
  const same = { id: 'r5', from: 'rnd', text: 'again', at: '2026-12-25T18:05:00.000Z', files: [attach.files[0]] };
  const p = page();
  p.draw([...F147, same], 'rnd:R1');
  const b = p.chip('r2', 'b.pdf');
  p.chip('r5', 'a.png').isConnected = false; // r5 scrolled away and dropped from the view
  p.click(b);
  p.next(); p.next(); // r5's a.png
  assert.equal(p.meta(), '6 KB · 4 of 4');
  p.close();
  assert.equal(p.screen.focused, b);
});

test('L3: a Missing file is left out and not counted', () => {
  const gone = { ...attach, files: [attach.files[0], { name: 'gone.png', url: '/p/proja/media/gone.png', bytes: null, kind: 'image' }, attach.files[1]] };
  const p = page();
  const html = p.draw([gone, answer], 'rnd:R1');
  assert.match(html, /<span class="ofc miss"[^>]*title="gone.png \(missing\)"/, 'the Missing chip is drawn and opens nothing');
  p.click(p.chip('r2', 'b.pdf'));
  assert.equal(p.meta(), '1 KB · 2 of 3');
  const seen = [];
  for (let i = 0; i < 3; i++) { p.next(); seen.push(p.name()); }
  assert.deepEqual(seen, ['rnd-R1-1.html', 'a.png', 'b.pdf']);
  p.close();
});

test('L3: the list is fixed at open; a new file is counted at the next open', () => {
  const p = page();
  p.draw(F147, 'rnd:R1');
  p.click(p.chip('r2', 'a.png'));
  assert.equal(p.meta(), '6 KB · 1 of 3');
  const later = { id: 'r4', from: 'rnd', text: 'one more', at: '2026-12-25T18:05:00.000Z', files: [{ name: 'c.png', url: '/p/proja/media/c.png', bytes: 2 * KB, kind: 'image' }] };
  p.draw([...F147, later], 'rnd:R1'); // the thread redraws while the lightbox is open
  p.next(-1);
  assert.equal(p.at(), 'rnd-R1-1.html · 40 KB · 3 of 3', 'the open counter does not change');
  p.close();
  p.click(p.chip('r2', 'a.png'));
  assert.equal(p.meta(), '6 KB · 1 of 4');
  p.next(-1); assert.equal(p.name(), 'c.png');
  p.close();
});

test('L3: a one-file thread shows no arrows and no counter', () => {
  const p = page();
  p.draw([answer], 'rnd:R2');
  p.click(p.chip('r3', 'rnd-R1-1.html'));
  assert.equal(p.meta(), '40 KB');
  assert.equal(p.lb().classList.contains('one'), true);
  p.next(); assert.equal(p.meta(), '40 KB');
  p.close();
});

test('L3: offline, a page not saved still says so when stepped to, and the arrows keep working', async () => {
  const p = page({}, false);
  p.draw(F147, 'rnd:R1');
  p.click(p.chip('r2', 'b.pdf'));
  p.next();
  assert.equal(p.meta(), '40 KB · 3 of 3');
  const stage = p.lb().querySelector('.oflb-stage');
  for (let i = 0; i < 50 && !stage.innerHTML.includes('Not saved'); i++) await new Promise((r) => setTimeout(r, 5));
  assert.match(stage.innerHTML, /Not saved on this device\. Open it once online to keep it\./);
  p.next(); assert.equal(p.meta(), '6 KB · 1 of 3');
  p.close();
});

test('L2: an agent view and a task view step their own rail list reversed', () => {
  const mine = { id: 'C7', from: 'agent', agent: 'A1', role: 'developer', text: 'x', at: t0, files: [{ name: 'x.png', url: '/p/proja/file/x.png', bytes: 2 * KB, kind: 'image' }] };
  const other = { id: 'C8', from: 'agent', agent: 'A2', role: 'developer', text: 'y', at: t0, files: [{ name: 'y.png', url: '/p/proja/file/y.png', bytes: 2 * KB, kind: 'image' }] };
  const rm = { id: 'M9', by: 'developer', agent: 'A1', task: 'T1', text: 'z', at: t1, files: [{ name: 'z.txt', url: '/p/proja/file/z.txt', bytes: 1 * KB, kind: 'text' }] };
  const p = page({ chat: [mine, other], releases: [{ id: '1.2.5', thread: [rm] }] });
  const ag = p.g.agentFiles('A1');
  assert.deepEqual(JSON.parse(JSON.stringify(ag.map((f) => f.name))), ['z.txt', 'x.png'], 'the agent rail, newest first');
  p.draw([mine, other, rm], 'agent:A1', ag);
  p.click(p.chip('C7', 'x.png'));
  assert.equal(p.at(), 'x.png · 2 KB · 1 of 2');
  p.next(); assert.equal(p.name(), 'z.txt');
  p.close();
  // a chip of another agent's file is not on this rail: it steps its own message
  p.click(p.chip('C8', 'y.png'));
  assert.equal(p.meta(), '2 KB');
  p.close();
  // the task view: the task's messages only
  p.draw([rm], 'task:1.2.5:T1', p.g.filesOf([rm]));
  p.click(p.chip('M9', 'z.txt'));
  assert.equal(p.meta(), '1 KB');
  p.close();
  const p2 = page();
  const rm2 = { ...rm, id: 'M10', at: '2026-12-25T18:06:00.000Z', files: [{ name: 'w.txt', url: '/p/proja/file/w.txt', bytes: 1 * KB, kind: 'text' }] };
  p2.draw([rm, rm2], 'task:1.2.5:T1', p2.g.filesOf([rm, rm2]));
  p2.click(p2.chip('rail:task:1.2.5:T1', 'z.txt'));
  assert.equal(p2.at(), 'z.txt · 1 KB · 1 of 2');
  p2.click(p2.chip('M10', 'w.txt'));
  assert.equal(p2.meta(), '1 KB · 2 of 2');
  p2.close();
});

test('L1: with no rail on the view, a chip steps its own message as in 1.2.4', () => {
  const p = page();
  p.draw(F147, null);
  p.click(p.chip('r2', 'b.pdf'));
  assert.equal(p.meta(), '1 KB · 2 of 2');
  p.close();
});

test('L4: on close focus goes to the chip of the file shown last; out of view, to the chip clicked', () => {
  const p = page();
  p.draw(F147, 'rnd:R1');
  const a = p.chip('r2', 'a.png');
  p.click(a);
  p.next(); p.next(); // rnd-R1-1.html
  p.close();
  assert.equal(p.screen.focused, p.chip('r3', 'rnd-R1-1.html'), 'the chip of the file shown last');
  p.chip('r3', 'rnd-R1-1.html').rect = { top: 1200, bottom: 1248, left: 10, right: 210, width: 200, height: 48 };
  p.click(a);
  p.next(-1);
  p.close();
  assert.equal(p.screen.focused, a, 'that chip is scrolled out of view: the chip clicked');
  // opened from the rail: back to the rail entry of the file shown last
  p.click(p.chip('rail:rnd:R1', 'a.png'));
  p.next();
  p.close();
  assert.equal(p.screen.focused, p.chip('rail:rnd:R1', 'b.pdf'));
});

test('L2: web/app.js gives files.js the key of the rail it drew, null on a view with no rail', () => {
  const s = pick('syncRail');
  assert.match(s, /ui\.railKey = null;/);
  assert.match(s, /F\.rail\(rd\); ui\.railKey = rd\.key;/);
  assert.match(pick('filesCtx'), /thread: \(\) => ui\.railKey \?\? null/);
});
