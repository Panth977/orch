// 1.2.4 T1 (F142): an agent's page or video in a message is one 48 px file chip, never an inline frame (K1); it is
// counted in Files N and the rail (K4); a video that is also an attachment is one chip (K7); a form's video is a
// chip in the card's head (K6); a gone file is "Missing" (K7); an old stored message (m.video only, no videoFile)
// draws the same (K7, W1). The page functions are read out of web/app.js and run in a vm with the real web/files.js.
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

const NAMES = ['esc', 'attName', 'fileUrl', 'withMsg', 'attsOf', 'isSound', 'mediaUrl', 'VIDEO_MIN', 'vidKind', 'vidOf', 'msgFiles', 'filesOf', 'fileChips', 'qVideo',
  'hhmm', 'clock', 'OLD_OWNER', 'isMe', 'actorOf', 'P', 'pname', 'avatar', 'ONE', 'short', 'toLine', 'rerouteText', 'THUMB', 'leadMark', 'bubble', 'agentBubble'];
/** The page in a vm: web/files.js mounted as window.orchFiles, the state as given, everything else stubbed. */
function page(state = {}, { files = true, store = {} } = {}) {
  const window = {};
  const localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); } };
  const st = { questions: [], chat: [], releases: [], ...state };
  const g = vm.createContext({
    window, localStorage, location: { pathname: '/p/proja/', href: 'http://x/p/proja/', origin: 'http://x' }, console, URL,
    Date, Number, String, Set, Map, JSON, Math, Array, Object, encodeURIComponent, decodeURIComponent,
    BASE: '/p/proja', DEMO: false, ui: { offline: false, sentAns: {}, changing: new Set() }, S: () => st,
    savedOffline: () => 'yes', notSaved: () => '<div class="mph">not saved</div>', looking: '', ic: () => '',
    sayBtn: () => '', agent: () => null, talkOf: () => null, mdx: (x) => x, rel: () => null, tidy: (x) => x, href: (...p) => `#/${p.join('/')}`,
    PCOL: {}, S_: null,
  });
  g.globalThis = g;
  if (files) vm.runInContext(FILES, g);
  vm.runInContext(`${NAMES.map(pick).join('\n')}\n${NAMES.map((n) => `this.${n} = ${n};`).join('\n')}`, g);
  return g;
}
const iframes = (h) => (h.match(/<iframe\b/g) ?? []).length;
const chips = (h) => (h.match(/class="ofc[" ]/g) ?? []).length;
const kinds = (h) => [...h.matchAll(/<span class="ofc-k">([^<]*)<\/span>/g)].map((x) => x[1]);
const names = (h) => [...h.matchAll(/<span class="ofc-n">([^<]*)<\/span>/g)].map((x) => x[1]);
const KB = 1024;
// What lib/server.mjs gives (attachmentInfo with kind video): the name, /media/ url and size of the stored file.
const vf = (name, bytes) => ({ name, url: `/p/proja/media/${name}`, bytes, kind: 'video' });
const at = '2026-12-25T18:04:00.000Z';

test('K1: an R&D answer with a VIDEO: page renders one chip and no iframe; a TSVG video page too (K2 kinds)', () => {
  const g = page();
  const page40 = { id: 'C1', from: 'agent', role: 'developer', agent: 'A1', text: 'Two ways.', at, video: 'rnd-R1-1.html', videoFile: vf('rnd-R1-1.html', 40 * KB) };
  const vid648 = { ...page40, id: 'C2', video: 'rnd-R1-2.html', videoFile: vf('rnd-R1-2.html', 790 * KB) };
  for (const [m, want] of [[page40, 'Page · 40 KB'], [vid648, 'Video · 790 KB']]) {
    for (const h of [g.agentBubble(m), g.bubble({ ...m, from: 'lead' })]) {
      assert.equal(iframes(h), 0, 'no frame in the bubble');
      assert.equal(chips(h), 1, 'one chip');
      assert.deepEqual(kinds(h), [want]);
      assert.doesNotMatch(h, /class="qvideo"/);
    }
  }
  // a q-*.html (the engine writes it from a .tsvg) is a Video whatever its size
  const q = g.agentBubble({ ...page40, video: 'q-1.html', videoFile: vf('q-1.html', 40 * KB) });
  assert.deepEqual(kinds(q), ['Video · 40 KB']);
});

test('K1, K5: every message bubble draws m.video as a chip; mediaFrame stays only for the release story card (M547)', () => {
  // the R&D, Main agent and Setup session bubble sits inside a larger view: read from its source line
  const uses = [...APP.matchAll(/mediaFrame\(/g)].map((x) => APP.slice(APP.lastIndexOf('\n', x.index) + 1, APP.indexOf('\n', x.index)));
  assert.equal(uses.length, 2, uses.join('\n'));
  assert.match(uses[0], /How \$\{esc\(r\.id\)\} went/, 'the story card');
  assert.match(uses[1], /^function mediaFrame\(/);
  assert.match(APP, /\$\{fileChips\(msgFiles\(m\), m\.id\)\}<div class="bm">\$\{sayBtn\(`d-/, 'the session bubble draws msgFiles');
});

test('K5: a release thread message with a video draws one chip (msgView), no frame', () => {
  const g = page();
  const more = ['href', 'PCOL', 'KIND', 'who', 'settledBy', 'msgView'];
  vm.runInContext(`const clamp = (id, h) => h; const rich = (t) => esc(t); const warn = () => ''; const docRoute = (f) => f;\n${more.filter((n) => n !== 'href' && n !== 'PCOL').map(pick).join('\n')}\nthis.msgView = msgView;`, g);
  const h = g.msgView({ id: 'M7', by: 'developer', agent: 'A1', kind: 'note', text: 'The walkthrough.', at, video: 'q-7.html', videoFile: vf('q-7.html', 700 * KB) }, { id: '1.2.4' });
  assert.equal(iframes(h), 0);
  assert.equal(chips(h), 1);
  assert.deepEqual(kinds(h), ['Video · 700 KB']);
});

test('K2: the size rule and what the lightbox learned decide Video or Page for an .html', () => {
  const store = {};
  const g = page({}, { store });
  const m = { id: 'C1', from: 'agent', role: 'developer', agent: 'A1', text: 'x', at, video: 'rnd-R1-1.html', videoFile: vf('rnd-R1-1.html', 900 * KB) };
  assert.deepEqual(kinds(g.agentBubble(m)), ['Video · 900 KB'], 'big: a TSVG page carries its player');
  store['orch.pageKinds'] = JSON.stringify([['/p/proja/media/rnd-R1-1.html', 'page']]);
  assert.deepEqual(kinds(page({}, { store }).agentBubble(m)), ['Page · 900 KB'], 'opened once: what the file is');
  assert.equal(g.window.orchFiles.isTsvg('<!doctype html><html><head><meta charset="utf-8"><meta name="generator" content="TSVG 0.14.3">'), true);
  assert.equal(g.window.orchFiles.isTsvg('<!doctype html><title>Compare</title>'), false);
});

test('K4: filesOf counts the video with the attachments; Files 2 on the F142 thread', () => {
  const g = page();
  const ans = { id: 'm2', from: 'rnd', text: 'Compare', at, video: 'rnd-R1-1.html', videoFile: vf('rnd-R1-1.html', 40 * KB) };
  const own = { id: 'm1', from: 'owner', text: 'Look', at, attachments: ['/s/inbox/1700000000000-sketch.png'], files: [{ name: 'sketch.png', url: '/p/proja/file/1700000000000-sketch.png', bytes: 2 * 1048576, kind: 'image' }] };
  const l = JSON.parse(JSON.stringify(g.filesOf([own, ans])));
  assert.equal(l.length, 2);
  assert.deepEqual(l.map((f) => [f.name, f.msg]), [['rnd-R1-1.html', 'm2'], ['sketch.png', 'm1']], 'newest first, as the rail lists');
  const rail = g.window.orchFiles.rail({ key: 'rnd:R1', files: g.filesOf([own, ans]) });
  assert.match(rail, /Files <span class="ofr-c">2<\/span>/);
  assert.deepEqual(kinds(rail), ['Page · 40 KB', 'Image · 2 MB']);
  // a form's video counts under its question message
  const g2 = page({ questions: [{ id: 'Q1', video: 'q-9.html', videoFile: vf('q-9.html', 700 * KB), form: [] }] });
  assert.equal(g2.filesOf([{ id: 'C5', kind: 'question', question: 'Q1', text: 't', at }]).length, 1);
});

test('K7: a video that is also an attachment is one chip and counted once; order: video, then attachments', () => {
  const g = page();
  const m = { id: 'C3', from: 'rnd', text: 'x', at, video: 'rnd-R1-1.html', videoFile: vf('rnd-R1-1.html', 40 * KB),
    attachments: ['/s/media/rnd-R1-1.html', '/s/media/a.png', '/s/media/b.pdf'],
    files: [vf('rnd-R1-1.html', 40 * KB), { name: 'a.png', url: '/p/proja/media/a.png', bytes: 2 * 1048576, kind: 'image' }, { name: 'b.pdf', url: '/p/proja/media/b.pdf', bytes: 1153434, kind: 'pdf' }] };
  const h = g.agentBubble({ ...m, from: 'agent', role: 'developer', agent: 'A1' });
  assert.equal(chips(h), 3, 'R1: the answer page and both attached files');
  assert.deepEqual(names(h), ['rnd-R1-1.html', 'a.png', 'b.pdf']);
  assert.deepEqual(kinds(h), ['Page · 40 KB', 'Image · 2 MB', 'PDF · 1.1 MB']);
  assert.equal(g.filesOf([m]).length, 3);
  // the chips step in that order (3 of 3): the list the click opens
  assert.match(h, /data-ofk="C3" data-ofi="0"[^>]*title="rnd-R1-1.html"/);
  assert.match(h, /data-ofk="C3" data-ofi="2"[^>]*title="b.pdf"/);
  // an old lib/ gives plain paths only: the same file by its name is still one chip
  const old = { id: 'C4', from: 'rnd', text: 'x', at, video: 'rnd-R1-1.html', attachments: ['/s/media/rnd-R1-1.html'] };
  assert.equal(g.msgFiles(old).length, 1);
});

test('K7: a gone video file is a "Missing" chip that opens nothing', () => {
  const g = page();
  const h = g.agentBubble({ id: 'C6', from: 'agent', role: 'developer', agent: 'A1', text: 'x', at, video: 'rnd-R1-9.html', videoFile: vf('rnd-R1-9.html', null) });
  assert.equal(iframes(h), 0);
  assert.match(h, /<span class="ofc miss"[^>]*>/);
  assert.deepEqual(kinds(h), ['Missing']);
  assert.doesNotMatch(h, /<button[^>]*class="ofc/, 'not a button: nothing opens');
});

test('K7, W1: an old stored message (m.video only, no videoFile) shows the chip, no size', () => {
  const g = page();
  for (const v of ['q-1712345678901-abc123.html', 'rnd-R1-1712345678901.html']) {
    const h = g.agentBubble({ id: 'C7', from: 'agent', role: 'developer', agent: 'A1', text: 'x', at, video: v });
    assert.equal(iframes(h), 0);
    assert.equal(chips(h), 1);
    assert.deepEqual(kinds(h), ['Video']);
    assert.match(h, new RegExp(`data-ofk="C7"`));
  }
  const l = JSON.parse(JSON.stringify(g.msgFiles({ video: 'q-1.html' })));
  assert.deepEqual(l, [{ name: 'q-1.html', url: '/p/proja/media/q-1.html', kind: 'video', video: true }]);
});

test('K7: voice notes stay inline audio, not chips', () => {
  const g = page();
  const h = g.bubble({ id: 'C8', from: 'owner', text: 'x', at, files: [{ name: 'voice-20261225-1742.webm', url: '/p/proja/file/1700000000001-voice-20261225-1742.webm', bytes: 9, kind: 'video' }] });
  assert.match(h, /<audio controls/);
  assert.equal(chips(h), 0);
});

test('K6: a form\'s video is one chip in the card head, above the questions; 0 iframes in the card', () => {
  const ctx = page({ questions: [] });
  const more = ['NOFILL', 'warn', 'refusalText', 'obId', 'obReason', 'obBad', 'obState', 'formOf', 'OTHER_MAX', 'qHead', 'sendLabel', 'qForm', 'ansWaits', 'qLocked'];
  vm.runInContext(`${more.map(pick).join('\n')}\nthis.qForm = qForm; this.qLocked = qLocked; this.formOf = formOf;`, ctx);
  const q = { id: 'Q1', from: 'product-owner', text: 'Pick the look', video: 'q-1.html', videoFile: vf('q-1.html', 648 * KB), form: [{ id: 'a', q: 'Colours', options: ['A', 'B'], recommended: 0 }] };
  for (const h of [ctx.qForm(q), ctx.qLocked(q, ctx.formOf(q), { id: 'c1', status: 'sending', at: new Date().toISOString(), args: { answers: { a: 'A' } } })]) {
    assert.equal(iframes(h), 0);
    assert.equal(chips(h), 1);
    assert.deepEqual(kinds(h), ['Video · 648 KB']);
    assert.ok(h.indexOf('class="qvchip"') > h.indexOf('class="qhead"') && h.indexOf('class="qvchip"') < h.indexOf('class="qlist"'), 'in the head, above the questions');
    assert.match(h, /data-ofk="q-Q1"/);
  }
  // the question's bubble draws the chip once: in the form, not again under it
  ctx.S().questions.push({ ...q, status: 'open' });
  ctx.obAnswer = () => null;
  ctx.ui.sel = {};
  const b = ctx.bubble({ id: 'C9', kind: 'question', question: 'Q1', from: 'lead', text: 'needs 1 decision', at });
  assert.equal(chips(b), 1);
  assert.equal(iframes(b), 0);
  assert.equal(ctx.qVideo({ id: 'Q2' }), '', 'no video, no chip');
});

test('K4, K6 review: an answered or withdrawn form still shows its video chip, as Files counts it', () => {
  const ctx = page({ questions: [] });
  const more = ['NOFILL', 'warn', 'refusalText', 'obId', 'obReason', 'obBad', 'obState', 'formOf', 'OTHER_MAX', 'qHead', 'qAnswered', 'withdrawnText', 'qWithdrawn'];
  vm.runInContext(`${more.map(pick).join('\n')}\nthis.qAnswered = qAnswered; this.qWithdrawn = qWithdrawn;`, ctx);
  const q = { id: 'Q3', from: 'product-owner', text: 'Done', video: 'q-3.html', videoFile: vf('q-3.html', 648 * KB), form: [{ id: 'a', q: 'A?', options: ['A', 'B'], recommended: 0 }], answers: { a: 'A' }, answered_at: at, withdrawn_at: at };
  for (const h of [ctx.qAnswered(q), ctx.qWithdrawn(q)]) {
    assert.equal(chips(h), 1);
    assert.equal(iframes(h), 0);
    assert.deepEqual(kinds(h), ['Video · 648 KB']);
  }
});

test('K7 review: a stored path with a % sign never throws, and a file is one chip by its stored name', () => {
  const g = page();
  const m = { id: 'M9', from: 'rnd', text: 'x', at, video: 'rnd-R1-1.html', attachments: ['/repo/out/100%done.png', '/s/media/rnd-R1-1.html'] };
  const l = JSON.parse(JSON.stringify(g.msgFiles(m)));
  assert.equal(l.length, 2, 'the video and the png; the stored copy of the video is the same chip');
  assert.equal(l[1], '/repo/out/100%done.png');
  // a url-encoded name matches its stored name
  const enc = { id: 'M10', from: 'rnd', text: 'x', at, video: 'a b.html', videoFile: vf('a%20b.html', 10), files: [{ name: 'a b.html', url: '/p/proja/media/a%20b.html', bytes: 10, kind: 'video' }] };
  assert.equal(g.msgFiles(enc).length, 1);
});

test('K2 review: what the lightbox learned wins over the q-*.html name', () => {
  const store = { 'orch.pageKinds': JSON.stringify([['/p/proja/media/q-5.html', 'page']]) };
  const g = page({}, { store });
  assert.deepEqual(kinds(g.agentBubble({ id: 'C1', from: 'agent', role: 'developer', agent: 'A1', text: 'x', at, video: 'q-5.html', videoFile: vf('q-5.html', 900 * KB) })), ['Page · 900 KB']);
});

test('I10: without web/files.js the video is a plain link, never an error', () => {
  const g = page({}, { files: false });
  const h = g.agentBubble({ id: 'C1', from: 'agent', role: 'developer', agent: 'A1', text: 'x', at, video: 'q-1.html' });
  assert.equal(iframes(h), 0);
  assert.match(h, /<a class="att" href="\/p\/proja\/media\/q-1.html"/);
});
