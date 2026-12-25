// web/files.js (1.2.0 T2, C1 C3 C4): file chips, the rail's body and the lightbox's rules, run in a vm with a
// small window stand-in (no browser). The lightbox itself is tried in a browser on a scratch engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const JS = fs.readFileSync(new URL('../web/files.js', import.meta.url), 'utf8');
const CSS = fs.readFileSync(new URL('../web/files.css', import.meta.url), 'utf8');

function load(pathname = '/p/projA/') {
  const window = {};
  const ctx = vm.createContext({ window, location: { pathname, href: `http://x${pathname}` }, console, URL });
  ctx.globalThis = ctx;
  vm.runInContext(JS, ctx);
  return window.orchFiles;
}
const F = load();
const att = (name, bytes, kind) => ({ name, url: `/p/projA/file/${name}`, bytes, kind: kind ?? F.kindOf(name) });

test('kindOf: every ending of the C3 list', () => {
  const want = {
    image: ['a.png', 'a.jpg', 'a.jpeg', 'a.gif', 'a.webp', 'a.svg', 'A.PNG'],
    video: ['q-1798.html', 'q-1712345678901-abc123.html', 'x.tsvg.zip', 'a.mp4', 'a.webm'],
    page: ['story.html', 'index.htm', 'dir/q-x/page.html'],
    pdf: ['a.pdf'],
    text: ['a.txt', 'a.md', 'a.json', 'a.log', 'a.csv', 'a.mjs', 'a.js', 'a.css'],
    archive: ['intake.zip'],
    file: ['a.docx', 'noext', 'a.mov', 'a.zip.bak', ''],
  };
  for (const [k, l] of Object.entries(want)) for (const n of l) assert.equal(F.kindOf(n), k, n);
});

test('size text: KB under 1 MB, MB with one decimal above', () => {
  assert.equal(F.sizeText(2 * 1048576), '2 MB');
  assert.equal(F.sizeText(648 * 1024), '648 KB');
  assert.equal(F.sizeText(Math.round(3.4 * 1048576)), '3.4 MB');
  assert.equal(F.sizeText(40 * 1024), '40 KB');
  assert.equal(F.sizeText(0), '0 KB');
  assert.equal(F.sizeText(193), '1 KB');
  assert.equal(F.sizeText(1048575), '1 MB'); // 1023.99 KB rounds up: never "1024 KB"
  assert.equal(F.sizeText(1048576), '1 MB');
  assert.equal(F.sizeText(null), '');
  assert.equal(F.sizeText(undefined), '');
});

test('chip line 2: kind and size per C3', () => {
  const h = F.chips([att('cache-order.png', 2 * 1048576), att('q-1798.html', 648 * 1024), att('story.html', 40 * 1024), att('intake.zip', Math.round(3.4 * 1048576))], 'C1');
  for (const t of ['Image · 2 MB', 'Video · 648 KB', 'Page · 40 KB', 'Archive · 3.4 MB']) assert.ok(h.includes(t), t);
  const k = F.chips([att('a.pdf'), att('a.txt'), att('a.bin')], 'C2');
  for (const t of ['>PDF<', '>Text<', '>File<']) assert.ok(k.includes(t), t);
});

test('middle ellipsis keeps the end of the name; the full name is the tooltip', () => {
  const name = 'sidebar-before-and-after-the-redesign.png';
  const cut = F.cutName(name);
  assert.ok(cut.length <= 24, cut);
  assert.ok(cut.includes('...'));
  assert.ok(cut.endsWith('design.png'), cut);
  assert.ok(cut.startsWith('sidebar-'), cut);
  assert.equal(F.cutName('short.png'), 'short.png');
  const h = F.chips([att(name, 1000)], 'C3');
  assert.ok(h.includes(`title="${name}"`));
  assert.ok(h.includes(`>${cut}<`));
});

test('a missing file says Missing and opens nothing', () => {
  const h = F.chips([att('gone.png', null)], 'C4');
  assert.ok(h.includes('>Missing<'));
  assert.ok(h.includes('class="ofc miss"'));
  assert.ok(!h.includes('data-ofk'), 'no click target');
  assert.ok(!h.includes('<button'));
  assert.ok(!h.includes('<img'), 'no thumbnail for a missing picture');
  assert.match(CSS, /\.ofc\.miss \.ofc-k \{ color: var\(--bad\); \}/);
});

test('a plain string gives the name, File and no size', () => {
  const h = F.chips(['/some/inbox/1712345678901-shot.png'], 'C5');
  assert.ok(h.includes('>shot.png<'), 'upload time cut from the name');
  assert.ok(h.includes('<span class="ofc-k">File</span>'));
  assert.ok(!/KB|MB/.test(h));
  assert.ok(!h.includes('<img'), 'no thumbnail: old items are not known to exist');
  const f = F.norm('/some/inbox/1712345678901-shot.png');
  assert.equal(f.url, '/p/projA/file/1712345678901-shot.png');
  assert.equal(F.norm('q-1798.html').url, '/p/projA/media/q-1798.html');
  assert.equal(load('/').norm('a.txt').url, '/file/a.txt');
  // web/app.js wraps a plain path to carry its message: no kind, so still "File", no size, no thumbnail.
  const w = F.chips([{ name: 'shot.png', url: '/p/projA/file/shot.png', msg: 'C3' }], 'C5b');
  assert.ok(w.includes('<span class="ofc-k">File</span>') && !w.includes('<img'));
  assert.equal(F.norm({ name: 'shot.png', url: '/u', msg: 'C3' }).msg, 'C3');
});

test('an image chip has a lazy 36 px thumbnail; other kinds a type mark', () => {
  const h = F.chips([att('a.png', 10)], 'C6');
  assert.match(h, /<img src="\/p\/projA\/file\/a\.png" loading="lazy" decoding="async" alt="">/);
  assert.match(CSS, /\.ofc-pic \{[^}]*width: 36px; height: 36px;/);
  assert.ok(!F.chips([att('a.zip', 10)], 'C7').includes('<img'));
});

test('chips: 48 px tall, 180 to 260 px wide, full width on a phone', () => {
  assert.match(CSS, /\.ofc \{[^}]*height: 48px; min-width: 180px; max-width: 260px;/);
  assert.match(CSS, /@media \(max-width: 600px\) \{ \.ofc \{ max-width: none; width: 100%;/);
});

test('chips() gives the same html for the same input, and escapes names', () => {
  const l = [att('a.png', 10), 'b.txt', att('x.zip', null)];
  assert.equal(F.chips(l, 'C8'), F.chips(JSON.parse(JSON.stringify(l)), 'C8'));
  assert.equal(F.chips([], 'C9'), '');
  assert.equal(F.chips(undefined, 'C9'), '');
  const bad = F.chips([att('<img src=x onerror=alert(1)>.png', 5)], 'C"10');
  assert.ok(!bad.includes('<img src=x'));
  assert.ok(bad.includes('data-ofk="C&quot;10"'));
});

test('rail: Show all N past 12 files, empty texts, people with dots, progress as given', () => {
  const files = Array.from({ length: 15 }, (_, i) => att(`f${i}.png`, 1000));
  const h = F.rail({ key: 'chat', files, people: [{ role: 'lead', id: 'lead', name: 'Lead', state: 'running' }, { role: 'developer', id: 'A7', name: 'Developer', state: 'waiting' }], progress: '<b>DEV 2 / 5</b>' });
  assert.ok(h.includes('Show all 15'));
  assert.equal((h.match(/class="ofc"/g) ?? []).length, 15);
  assert.ok(h.indexOf('data-ofi="11"') < h.indexOf('Show all 15') && h.indexOf('Show all 15') < h.indexOf('data-ofi="12"'), '12 chips before the button');
  assert.ok(h.includes('data-of-close-rail'), 'a close button in the head');
  assert.ok(h.includes('ofr-dot running') && h.includes('ofr-dot waiting'));
  assert.ok(h.includes('<b>DEV 2 / 5</b>'));
  assert.ok(!h.includes('No files yet') && !h.includes('No one else here'));
  const twelve = F.rail({ key: 'chat', files: files.slice(0, 12), people: [] });
  assert.ok(!twelve.includes('Show all'));
  const empty = F.rail({ key: 'chat', files: [], people: [] });
  assert.ok(empty.includes('No files yet'));
  assert.ok(empty.includes('No one else here'));
  assert.equal(F.rail({ key: 'k', files, people: [] }), F.rail({ key: 'k', files, people: [] }));
});

test('I12: no hex colour in web/files.css or web/files.js; colours from the tokens', () => {
  for (const [n, s] of [['files.css', CSS], ['files.js', JS]]) assert.equal(s.match(/#[0-9a-fA-F]{3,8}\b(?![-\w])/g)?.filter((x) => !/^#\d+$/.test(x) || x.length > 4) ?? null, null, n);
  assert.ok(!/rgba?\(|hsla?\(/.test(CSS), 'no raw colour functions');
  assert.ok(CSS.includes('var(--raised)') && CSS.includes('var(--scrim)') && CSS.includes('var(--bad)'));
});

test('D4 D5: motion only on transform and opacity, 120 ms chips, 180 ms lightbox, 0 ms under reduced motion', () => {
  const rules = [...CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)];
  const moving = rules.filter(([, , b]) => /transition:/.test(b));
  assert.ok(moving.length >= 3);
  for (const [, sel, body] of moving) {
    const props = body.match(/transition:\s*([^;]+);/)[1].split(',').map((x) => x.trim().split(/\s+/)[0]);
    for (const p of props) assert.ok(['transform', 'opacity'].includes(p), `${sel.trim()}: ${p}`);
  }
  assert.match(CSS, /\.ofc \{[^}]*transition: transform 120ms/);
  assert.match(CSS, /\.oflb-box \{[^}]*transition: opacity 180ms ease, transform 180ms ease;/);
  assert.match(CSS, /\.oflb-box \{[^}]*transform: scale\(\.96\)/);
  const rm = CSS.slice(CSS.indexOf('@media (prefers-reduced-motion: reduce)'));
  assert.ok(rm.length > 40);
  const zero = rm.match(/([^{}]+)\{ transition-duration: 0ms; \}/)[1].split(',').map((x) => x.trim());
  for (const [, sel] of moving) for (const s of sel.split(',').map((x) => x.trim().split('\n').pop().trim())) assert.ok(zero.includes(s), `${s} not 0 ms`);
  assert.ok(JS.includes("matchMedia?.('(prefers-reduced-motion: reduce)')"), 'the close waits 0 ms too');
});

test('D2: 44 px targets under 820 px and a focus ring', () => {
  const ph = CSS.slice(CSS.indexOf('@media (max-width: 819.98px)'));
  assert.match(ph, /\.ofr-x, \.oflb-ic \{ width: 44px; height: 44px; \}/);
  assert.match(ph, /\.ofr-all, \.oflb-btn \{ min-height: 44px; \}/);
  assert.match(CSS, /\.oflb-prev, \.oflb-next \{[^}]*width: 44px; height: 44px;/);
  assert.match(CSS, /:focus-visible[^{]*\{\s*outline: 2px solid var\(--accent\)/);
});

test('C4: pages open in a sandbox with no same-origin access; a pdf only when it is one', () => {
  assert.ok(!/allow-same-origin/.test(JS));
  assert.equal((JS.match(/<iframe[^>]*sandbox="allow-scripts[^"]*"/g) ?? []).length, 2, 'video page and page frames sandboxed');
  // Chrome draws no pdf in a sandboxed frame: the pdf frame is framed only after its answer says application/pdf.
  assert.match(JS, /=== 'pdf' && !\(await isPdf\(f\.url\)\)\) \{[^}]*stage\.innerHTML = plainBox\(f\);/);
  assert.match(JS, /\/\^application\\\/pdf\\s\*\(;\|\$\)\/i\.test\(r\.headers\.get\('content-type'\)/);
  assert.ok(JS.includes('Not saved on this device. Open it once online to keep it.'));
  assert.ok(JS.includes('Download for the rest'));
  assert.ok(JS.includes('200 * 1024'));
});

test('only a path on this site opens: a javascript: or another site url is replaced', () => {
  for (const u of ['javascript:alert(1)', ' JavaScript:x', '//evil.example/x.png', '/\\evil.example/x', 'https://evil.example/x.png', 'data:text/html,x'])
    assert.equal(F.norm({ name: 'x.png', url: u, bytes: 1, kind: 'image' }).url, '/p/projA/file/x.png', u);
  assert.equal(F.norm({ name: 'x.png', url: '/p/projA/file/x.png', bytes: 1, kind: 'image' }).url, '/p/projA/file/x.png');
  assert.ok(!F.chips([{ name: 'x.png', url: 'javascript:alert(1)', bytes: 1, kind: 'image' }], 'J').includes('javascript:'));
});

test('the component loads without a document and does nothing until used', () => {
  const f = load('/');
  assert.equal(typeof f.open, 'function');
  assert.equal(typeof f.bind, 'function');
  assert.equal(f.isOpen(), false);
  f.bind(null, {});
  f.open([], 0, {});
  assert.equal(f.isOpen(), false);
});

// ── 1.2.1 F1: a Page and a TSVG video page are read through the page and framed as srcdoc ──
test('F1: a page and a video page are read by the page (saved by the service worker) and framed by srcdoc, still sandboxed', () => {
  const f = (name, url) => F.norm({ name, url: url ?? `/p/projA/file/${name}`, bytes: 10, kind: F.kindOf(name) });
  assert.equal(F.framed(f('story.html')), true);
  assert.equal(F.framed(f('q-sync.html', '/p/projA/media/q-sync.html')), true);
  assert.equal(F.framed(f('clip.mp4')), false);
  assert.equal(F.framed(f('spec.pdf')), false);
  assert.equal(F.framed(f('v.tsvg.zip')), false, 'a .tsvg.zip is a video file, not a page');
  assert.equal(F.framed(F.norm('1766000000000-story.html')), true, 'a plain path from an old lib/ too');
  // Neither frame is drawn with an address: the frame's own request never reaches the service worker.
  const frames = JS.match(/<iframe[^>]*sandbox="allow-scripts[^"]*"[^>]*>/g);
  assert.equal(frames.length, 2);
  for (const fr of frames) { assert.match(fr, /data-frame/); assert.doesNotMatch(fr, /\ssrc=/); assert.doesNotMatch(fr, /allow-same-origin/); }
  assert.match(JS, /fr\.srcdoc = frameDoc\(got\.text, f\.url\)/);
  // Offline with no copy (the service worker's mark, or a read that fails offline): the document's words.
  assert.match(JS, /x-orch-offline'\) === 'not-saved'/);
  assert.match(JS, /else if \(got\?\.missing \|\| !\(ctx\.online\?\.\(\) \?\? true\)\) stage\.innerHTML = notSaved\(f\);/);
});

test('F1: frameDoc puts a <base> on the file address and the focus guard after <head>, never before the doctype', () => {
  const G = load('/p/projA/');
  const a = G.frameDoc('<!doctype html><html><head><title>t</title></head><body>$& $\' x</body></html>', '/p/projA/file/story.html');
  assert.ok(a.startsWith('<!doctype html><html><head><base href="http://x/p/projA/file/story.html"><script>'), a.slice(0, 120));
  assert.ok(a.includes("<body>$& $' x</body>"), 'the page text is kept as it is');
  const b = G.frameDoc('<!DOCTYPE html>\n<p>no head</p>', '/p/projA/media/q-sync.html');
  assert.ok(b.startsWith('<!DOCTYPE html><base href="http://x/p/projA/media/q-sync.html"><script>'), b.slice(0, 80));
  const c = G.frameDoc('<p>bare</p>', '/p/projA/file/a.html');
  assert.ok(c.startsWith('<base href='));
  assert.ok(c.endsWith('<p>bare</p>'));
  const d = G.frameDoc('<html><head>', '/p/projA/file/a"b.html');
  assert.doesNotMatch(d, /href="[^"]*"b/, 'the address cannot close the attribute');
});

// ── 1.2.1 F2: until the owner clicks in the frame, the framed page cannot take the focus ──
test('F2: the guard in the frame blocks focus() until a real click or key in the frame, then lets it through', () => {
  const G = load('/p/projA/');
  const doc = G.frameDoc('<!doctype html><head>', '/p/projA/media/q-sync.html');
  const src = doc.match(/<script>([\s\S]*?)<\/script>/)[1];
  const on = {};
  const focused = [];
  class HTMLElement { focus() { focused.push('el'); } }
  class SVGElement { focus() { focused.push('svg'); } }
  const win = { focus() { focused.push('win'); } };
  const ctx = vm.createContext({ HTMLElement, SVGElement, addEventListener: (t, f) => { on[t] = f; } });
  ctx.window = ctx;
  ctx.focus = win.focus;
  vm.runInContext(src, ctx);
  const el = new HTMLElement();
  el.focus(); new SVGElement().focus(); ctx.window.focus();
  assert.deepEqual(focused, [], 'the player\'s own player.el.focus() at load does nothing');
  on.pointerdown({ isTrusted: false });
  el.focus();
  assert.deepEqual(focused, [], 'an event the page made itself does not count');
  on.pointerdown({ isTrusted: true });
  el.focus(); ctx.window.focus();
  assert.deepEqual(focused, ['el', 'win'], 'after the owner clicks, the page holds its own keys');
  const k = {};
  const ctx2 = vm.createContext({ HTMLElement, SVGElement, addEventListener: (t, f) => { k[t] = f; } });
  ctx2.window = ctx2; ctx2.focus = () => {};
  vm.runInContext(src, ctx2);
  focused.length = 0;
  k.keydown({ isTrusted: true });
  el.focus();
  assert.deepEqual(focused, ['el'], 'a key typed in the frame counts as well');
  // The top window keeps the focus on open: the close button, never the frame.
  assert.match(JS, /el\.querySelector\('\[data-lb-close\]\.oflb-ic'\)\.focus\(\{ preventScroll: true \}\);/);
});

// ── 1.2.1 C1, C2, C7, D6: the type, radius and motion scale, and the 820 px rule ──
// Sizes 12/13/14/16/20 px; radii 6/10/14 px or 50% (0 only for a box that fills the screen); only transform and
// opacity move (colour changes may fade in 120 to 150 ms); the drawer is max-width 819.98px, so 820 px is desktop.
function scaleFaults(css) {
  const bad = [];
  for (const m of css.matchAll(/font-size: *([^;}]*)/g)) if (!/^(12|13|14|16|20)px$/.test(m[1].trim())) bad.push(`font-size ${m[1]}`);
  for (const m of css.matchAll(/border-radius: *([^;}]*)/g)) for (const v of m[1].trim().split(/\s+/)) if (!/^(6px|10px|14px|50%|0)$/.test(v)) bad.push(`radius ${m[1]}`);
  for (const m of css.matchAll(/transition: *([^;}]*)/g)) for (const part of m[1].split(',')) {
    const prop = part.trim().split(/\s+/)[0];
    const ms = (part.match(/(\d*\.?\d+)(m?s)\b/) ?? []);
    const dur = ms[2] === 's' ? Number(ms[1]) * 1000 : Number(ms[1]);
    if (!['transform', 'opacity', 'background-color', 'border-color', 'color'].includes(prop)) bad.push(`transition ${part.trim()}`);
    else if (!['transform', 'opacity'].includes(prop) && !(dur >= 120 && dur <= 150)) bad.push(`colour transition ${part.trim()}`);
  }
  for (const m of css.matchAll(/@keyframes[^{]*\{((?:[^{}]*\{[^}]*\})*)[^}]*\}/g)) if (/width|box-shadow|filter|height/.test(m[1])) bad.push(`keyframes ${m[0]}`);
  for (const m of css.matchAll(/@media \(max-width: *([\d.]+)px\)/g)) if (Number(m[1]) > 800 && Number(m[1]) < 900 && m[1] !== '819.98') bad.push(`media ${m[0]}`);
  if (/min-width: *82[01]px\)/.test(css)) bad.push('min-width 820/821 media');
  return bad;
}

test('C1 C2 C7 D6: web/files.css is on the scale; the lightbox fills the screen under 820 px', () => {
  assert.deepEqual(scaleFaults(CSS), []);
  assert.doesNotMatch(JS, /font-size|border-radius|style="/, 'files.js draws no styles of its own');
  assert.match(CSS, /@media \(max-width: 819\.98px\) \{[^@]*\.oflb-box \{ width: 100vw; height: 100vh; height: 100dvh; border-radius: 0;/);
});
