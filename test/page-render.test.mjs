// The page core of 1.0.0 (web/app.js): stable render, the switcher's status lines, the outbox redrawing only on a
// real change, and the offline wording. The page has no build step and no test browser in `npm test`, so the
// functions under test are read out of web/app.js itself and run against a small DOM stand-in that counts every
// change (the 0.x page rebuilt #main every 10 s and reloaded every video in it).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const APP = fs.readFileSync(path.join(WEB, 'app.js'), 'utf8');

/** The source of one top-level `function name(...) {...}` or one-line `const name = ...;` (a comment may follow) of web/app.js. */
function pick(name) {
  const f = APP.match(new RegExp(`^(?:async )?function ${name}\\(`, 'm'));
  if (f) {
    const end = APP.indexOf('\n}\n', f.index);
    return APP.slice(f.index, end + 2);
  }
  const c = APP.match(new RegExp(`^const ${name} = .*;(?: \\/\\/.*)?$`, 'm'));
  if (c) return c[0];
  const m = APP.match(new RegExp(`^const ${name} = `, 'm')); // over several lines: up to the first line that ends in ;
  if (m && /=> \{$/.test(APP.slice(m.index, APP.indexOf('\n', m.index)))) return APP.slice(m.index, APP.indexOf('\n};\n', m.index) + 3); // an arrow with a body
  if (m) return APP.slice(m.index, APP.indexOf(';\n', m.index) + 1);
  throw new Error(`no ${name} in web/app.js`);
}

// ── a DOM stand-in: enough for put() (web/app.js), counting what changes ──
const VOID = new Set(['INPUT', 'IMG', 'BR', 'HR', 'META', 'LINK', 'SOURCE']);
let log = [];
class Node {
  constructor() { this.parentNode = null; this.childNodes = []; }
  get firstChild() { return this.childNodes[0] ?? null; }
  get nextSibling() { const l = this.parentNode?.childNodes; return l ? l[l.indexOf(this) + 1] ?? null : null; }
  insertBefore(n, ref) { // a node taken out of the parsed html is new here (insert); one from the page is a move
    if (n.nodeType === 11) { for (const k of [...n.childNodes]) this.insertBefore(k, ref); return n; }
    if (n.parentNode) { let r = n.parentNode; while (r.parentNode) r = r.parentNode; log.push([r.nodeName === 'TEMPLATE' ? 'insert' : 'move', n]); n.parentNode.childNodes.splice(n.parentNode.childNodes.indexOf(n), 1); }
    else log.push(['insert', n]);
    n.parentNode = this;
    const i = ref ? this.childNodes.indexOf(ref) : -1;
    if (i < 0) this.childNodes.push(n); else this.childNodes.splice(i, 0, n);
    return n;
  }
  remove() { if (this.parentNode) { log.push(['remove', this]); this.parentNode.childNodes.splice(this.parentNode.childNodes.indexOf(this), 1); this.parentNode = null; } }
}
class Text extends Node {
  constructor(v) { super(); this.nodeType = 3; this.nodeName = '#text'; this._v = v; }
  get nodeValue() { return this._v; }
  set nodeValue(v) { log.push(['text', this]); this._v = v; }
}
class El extends Node {
  constructor(tag) { super(); this.nodeType = 1; this.nodeName = tag.toUpperCase(); this.tagName = this.nodeName; this.attributes = []; }
  getAttribute(n) { return this.attributes.find((a) => a.name === n)?.value ?? null; }
  hasAttribute(n) { return this.attributes.some((a) => a.name === n); }
  setAttribute(n, v) { log.push(['attr', this, n]); const a = this.attributes.find((x) => x.name === n); if (a) a.value = String(v); else this.attributes.push({ name: n, value: String(v) }); }
  removeAttribute(n) { log.push(['attr', this, n]); this.attributes = this.attributes.filter((a) => a.name !== n); }
  get id() { return this.getAttribute('id') ?? ''; }
  get type() { return this.getAttribute('type') ?? 'text'; }
  set innerHTML(html) { this.childNodes = []; for (const n of parse(html)) { n.parentNode = this; this.childNodes.push(n); } }
  get content() { return this; }
  get text() { return this.childNodes.map((n) => (n.nodeType === 3 ? n.nodeValue : n.text)).join(''); }
  q(sel) { // tag, #id or [data-key="x"], depth first
    for (const n of this.childNodes) {
      if (n.nodeType !== 1) continue;
      if (sel === n.nodeName.toLowerCase() || sel === `#${n.id}` || sel === `[data-key="${n.getAttribute('data-key')}"]`) return n;
      const d = n.q(sel);
      if (d) return d;
    }
    return null;
  }
}
/** Well-formed HTML as the tests write it: tags, double-quoted or bare attributes, text. */
function parse(html) {
  const root = new El('frag');
  const stack = [root];
  const re = /<\/([a-z0-9]+)>|<([a-z0-9]+)((?:\s+[a-z-]+(?:="[^"]*")?)*)\s*\/?>|([^<]+)/gi;
  for (const m of html.matchAll(re)) {
    const top = stack.at(-1);
    if (m[1]) { stack.pop(); continue; }
    if (m[4]) { const t = new Text(m[4]); t.parentNode = top; top.childNodes.push(t); continue; }
    const e = new El(m[2]);
    for (const a of m[3].matchAll(/([a-z-]+)(?:="([^"]*)")?/gi)) e.attributes.push({ name: a[1], value: a[2] ?? '' });
    e.parentNode = top;
    top.childNodes.push(e);
    if (!VOID.has(e.nodeName)) stack.push(e);
  }
  const out = root.childNodes;
  for (const n of out) n.parentNode = null;
  return out;
}
const document = { createElement: (t) => new El(t) };
const ctx = vm.createContext({ document });
vm.runInContext(['keyOf', 'sameKind', 'patch', 'kids', 'put'].map(pick).join('\n') + '\nthis.put = put;', ctx);
const put = ctx.put;
const box = (html) => { const el = new El('main'); put(el, html); log = []; return el; };

const msg = (id, text, video) => `<div class="rmsg" id="m-${id}"><div class="mt">${text}</div>${video ? `<iframe class="video" src="/media/${video}" allow="autoplay"></iframe>` : ''}</div>`;

test('an unchanged view changes nothing at all (ST1)', () => {
  const html = `<div class="chatlog" id="chatlog">${msg('M1', 'one', 'v1.html')}${msg('M2', 'two')}</div>`;
  const el = box(html);
  assert.equal(put(el, html), false);
  assert.deepEqual(log, []);
});

test('a new message adds one row; the video row keeps its element and its iframe is never touched (ST3)', () => {
  const el = box(`<div id="chatlog">${msg('M1', 'one', 'v1.html')}${msg('M2', 'two')}</div>`);
  const frame = el.q('iframe');
  const row1 = el.q('#m-M1');
  put(el, `<div id="chatlog">${msg('M1', 'one', 'v1.html')}${msg('M2', 'two')}${msg('M3', 'three')}</div>`);
  assert.equal(el.q('iframe'), frame, 'the same iframe element');
  assert.equal(el.q('#m-M1'), row1);
  assert.equal(log.filter(([, n]) => n === frame).length, 0, 'no attribute set, no move, no removal of the iframe');
  assert.deepEqual(log.map(([k]) => k), ['insert'], 'one insertion, nothing else');
  assert.equal(el.q('#m-M3').text, 'three');
});

test('a message inserted above the video moves no old row and keeps the video (ST3)', () => {
  const el = box(`<div id="chatlog">${msg('M1', 'one')}${msg('M3', 'three', 'v1.html')}</div>`);
  const frame = el.q('iframe');
  put(el, `<div id="chatlog">${msg('M1', 'one')}${msg('M2', 'two')}${msg('M3', 'three', 'v1.html')}</div>`);
  assert.equal(el.q('iframe'), frame);
  assert.equal(log.filter(([k]) => k === 'move').length, 0);
  assert.equal(log.filter(([k]) => k === 'insert').length, 1);
});

test('a changed message changes only its text; its iframe reloads only when the video address changed', () => {
  const el = box(`<div id="chatlog">${msg('M1', 'one', 'v1.html')}</div>`);
  const frame = el.q('iframe');
  put(el, `<div id="chatlog">${msg('M1', 'one, edited', 'v1.html')}</div>`);
  assert.deepEqual(log.map(([k]) => k), ['text']);
  assert.equal(el.q('iframe'), frame);
  log = [];
  put(el, `<div id="chatlog">${msg('M1', 'one, edited', 'v2.html')}</div>`);
  assert.deepEqual(log.map(([k, , a]) => [k, a]), [['attr', 'src']], 'the src is set once: the one reload that is due');
});

test('rows that are gone are removed, and the order follows the new view', () => {
  const el = box(`<div id="l">${msg('M1', 'a')}${msg('M2', 'b')}${msg('M3', 'c')}</div>`);
  put(el, `<div id="l">${msg('M3', 'c')}${msg('M1', 'a')}</div>`);
  assert.deepEqual(el.q('#l').childNodes.map((n) => n.id), ['m-M3', 'm-M1']);
  assert.equal(log.filter(([k]) => k === 'remove').length, 1);
});

test('typed text is never rewritten: a textarea keeps its children, data-own keeps what its own code drew', () => {
  const el = box('<div id="v"><textarea id="t">draft</textarea><div id="col" data-own=""></div></div>');
  el.q('#col').insertBefore(new Text('drawn by syncRoom'), null);
  log = [];
  put(el, '<div id="v"><textarea id="t"></textarea><div id="col" data-own=""></div><p>new</p></div>');
  assert.equal(el.q('#t').text, 'draft');
  assert.equal(el.q('#col').text, 'drawn by syncRoom');
  assert.deepEqual(log.map(([k]) => k), ['insert']);
});

test('a room log: rows keyed by data-key keep their element when one row changes (rows())', () => {
  vm.runInContext(`${pick('esc')}\n${pick('rows')}\nthis.rows = rows;`, ctx);
  const items = [['C1', 'hello'], ['C2', `<iframe src="/media/v.html"></iframe>`]];
  const el = box(ctx.rows(items));
  const frame = el.q('iframe');
  put(el, ctx.rows([['C1', 'hello, edited'], ...items.slice(1), ['ob:c-1', 'Waiting to send']]));
  assert.equal(el.q('iframe'), frame);
  assert.deepEqual(log.map(([k]) => k), ['text', 'insert']);
});

test('switcher status lines follow the release document table (PS2)', () => {
  const g = vm.createContext({});
  vm.runInContext(`${pick('projectLine')}\nthis.f = projectLine;`, g);
  const line = g.f;
  assert.equal(line({ enabled: true, release: { id: '1.0.0', stage: 'build' } }), '1.0.0 · build');
  assert.equal(line({ enabled: true, release: { id: '0.9.0', stage: 'achieved' } }), 'Last: 0.9.0 achieved');
  assert.equal(line({ enabled: true, release: null }), 'No release yet');
  assert.equal(line({ enabled: true, paused: true, release: { id: '1.0.0', stage: 'build' } }), 'Paused');
  assert.equal(line({ enabled: false, paused: true }), 'Off');
  assert.equal(line({ enabled: true, setup: true, paused: true }), 'Setting up');
});

test('the outbox redraws the page only when the list it shows really changed (ST4)', async () => {
  let list = [];
  let draws = 0;
  const g = vm.createContext({ JSON, Set, BASE: '/p/x', Map, Date, data: null, ui: { outbox: [], obSig: '[]', sentAns: {}, dropped: new Set(), sentMsg: new Map() }, OB: { list: async () => list }, strip: () => {}, schedule: () => { draws += 1; } });
  vm.runInContext(['hhmm', 'refusalText', 'obId', 'obKind', 'obReason', 'obBad', 'BRIDGED', 'obLanded', 'obSettle', 'outboxLoad'].map(pick).join('\n') + '\nthis.load = outboxLoad;', g);
  await g.load();
  assert.equal(draws, 0, 'an empty outbox, flushed: nothing to draw');
  list = [{ id: 'c1', base: '/p/x', kind: 'chat.send', args: { text: 'hi' }, status: 'waiting', tries: 1 }];
  await g.load();
  assert.equal(draws, 1, 'queued: drawn once');
  list = [{ ...list[0], status: 'sending', tries: 2 }];
  await g.load();
  list = [{ ...list[0], status: 'waiting', tries: 3 }];
  await g.load();
  assert.equal(draws, 1, 'waiting, sending and a failed try look the same: no redraw');
  list = [{ cid: 'c9', base: '/p/other', name: 'chat.send', args: {} }, ...list];
  await g.load();
  assert.equal(draws, 1, 'another scope\'s entry is not this page\'s');
  list = [{ ...list[1], status: 'not-delivered', reason: 'already settled' }];
  await g.load();
  assert.equal(draws, 2, 'refused: drawn once with the reason');
  list = [];
  await g.load();
  assert.equal(draws, 3, 'discarded or sent: drawn once');
});

test('a form answer the outbox delivered stays locked until the state says answered', async () => {
  let list = [{ cid: 'c2', base: '/p/x', name: 'question.answer', args: { question: 'Q4', answers: { a: 'Yes' } } }];
  const ui = { outbox: [], obSig: '[]', sentAns: {}, dropped: new Set(), sentMsg: new Map() };
  const g = vm.createContext({ JSON, Set, Map, Date, data: null, BASE: '/p/x', ui, OB: { list: async () => list }, strip: () => {}, schedule: () => {} });
  vm.runInContext(['hhmm', 'refusalText', 'obId', 'obKind', 'obReason', 'obBad', 'BRIDGED', 'obLanded', 'obSettle', 'outboxLoad'].map(pick).join('\n') + '\nthis.load = outboxLoad;', g);
  await g.load();
  list = [];
  await g.load();
  assert.equal(ui.sentAns.Q4?.args.answers.a, 'Yes');
  ui.dropped.add('c3');
  list = [{ id: 'c3', base: '/p/x', kind: 'question.answer', args: { question: 'Q5' } }];
  await g.load();
  list = [];
  await g.load();
  assert.equal(ui.sentAns.Q5, undefined, 'discarded is not sent');
});

test('the offline wording of the release document, word for word', () => {
  for (const s of ['Not saved offline yet. It opens when orch is back.', 'was not saved offline. It opens when orch is back.', 'Waiting to send', 'Answer waiting to send',
    'Not delivered: ', 'Needs orch to be running', 'Offline · ', 'showing what was saved at ', 'Back online', ' · sending ', 'No project matches.', 'Status as of ',
    'Loading projects', 'Could not load the projects.', 'All projects', 'New project', 'Filter projects',
    'Model, team size, voice and bell are set for all projects in orch Settings.']) assert.ok(APP.includes(s), s);
  for (const w of ["notSaved('video')", "notSaved('file')"]) assert.ok(APP.includes(w), w); // 1.2.0: pictures are file chips (web/files.js)
});

test('the 0.x blink is gone: the outbox never forces a redraw of #main', () => {
  assert.doesNotMatch(pick('outboxLoad'), /ui\.last\.main|innerHTML/);
  assert.doesNotMatch(pick('render'), /\.innerHTML\s*=/, 'render() draws through put() and drawFresh() only');
});

test('index.html holds the strip, the banner, the sidebar foot and loads settings.js and install.js before app.js', () => {
  const html = fs.readFileSync(path.join(WEB, 'index.html'), 'utf8');
  for (const id of ['banner', 'strip', 'sidefoot']) assert.match(html, new RegExp(`id="${id}"`));
  const at = (s) => html.indexOf(s);
  assert.ok(at('/settings.js') > 0 && at('/install.js') > 0 && at('/settings.js') < at('app.js"') && at('/install.js') < at('app.js"'));
});

// ── 1.0.1: the orch-wide voice, steady videos offline, the sent-row bridge, the strip, save times, refusals ──

/** The page's reader and what it is given: createReader is a stand-in that keeps the options app.js passes. */
function readerPage(data) {
  const g = vm.createContext({ JSON, localStorage: { getItem: () => null }, DEMO: false, BASE: '/p/projA', toast: () => {}, schedule: () => {}, ui: { route: ['chat'] }, data });
  g.createReader = (opts) => { g.given = opts; return { stop() {} }; };
  vm.runInContext(['TTS_DEFAULT', 'ttsStored', 'ttsSettings', 'reader'].map(pick).join('\n'), g);
  return g;
}
const voice = (g) => { const v = g.given.settings(); return `${v.provider} ${v.rate}`; };

test('P2: the reader reads with the orch-wide voice in home and every project, never a scope\'s old state.tts (F29, F9)', () => {
  const orch = { settings: { tts: { provider: 'kokoro', voice: 'af_heart', rate: 1.2 } } };
  const project = readerPage({ scope: 'project', orch, state: { tts: { provider: 'browser', voice: null, rate: 0.8 } } });
  const home = readerPage({ scope: 'home', orch, state: { tts: { provider: 'browser', voice: null, rate: 1 } } });
  assert.equal(voice(project), 'kokoro 1.2');
  assert.equal(voice(home), 'kokoro 1.2');
  // tts.set on home to Browser 1.5x: picked first (pending), then every scope's next payload carries it, no restart
  home.ui.ttsPending = { provider: 'browser', voice: null, rate: 1.5 };
  assert.equal(voice(home), 'browser 1.5');
  const next = { settings: { tts: { provider: 'browser', voice: null, rate: 1.5 } } };
  home.data = { ...home.data, orch: next };
  project.data = { ...project.data, orch: next };
  assert.equal(voice(home), 'browser 1.5');
  assert.equal(home.ui.ttsPending, null, 'the pick clears against the orch-wide value, not state.tts');
  assert.equal(voice(project), 'browser 1.5');
  assert.equal(project.data.state.tts.rate, 0.8, 'the old per-scope voice is still in the state, and unused');
});

test('P2: a payload without orch (an engine older than 1.0.0) still reads, with the scope\'s voice', () => {
  assert.equal(voice(readerPage({ state: { tts: { provider: 'browser', voice: null, rate: 0.8 } } })), 'browser 0.8');
  assert.equal(voice(readerPage({ state: {} })), 'browser 1');
  assert.equal(voice(readerPage(null)), 'browser 1');
});

/** mediaFrame() of web/app.js over a screen the stand-in DOM holds; the saved-copy check finds nothing saved. */
function mediaPage(screen) {
  const all = (n, out = []) => { for (const k of n.childNodes) if (k.nodeType === 1) { if (['IFRAME', 'IMG', 'AUDIO'].includes(k.nodeName)) out.push(k); all(k, out); } return out; };
  const g = vm.createContext({ Map, BASE: '/p/projA', DEMO: false, ui: { offline: false }, schedule: () => { g.draws += 1; }, draws: 0,
    document: { querySelectorAll: () => all(screen) }, caches: { match: async () => undefined }, fetch: async () => { throw new Error('offline'); } });
  vm.runInContext(['esc', 'mediaUrl', 'onScreen', 'savedOffline', 'notSaved', 'looking', 'mediaFrame'].map(pick).join('\n') + '\nthis.frame = (v) => mediaFrame(mediaUrl(v), "Video");', g);
  return g;
}

test('P3: going offline and back keeps a loaded video: 0 removals, 0 new iframes, the same element (F30, F25)', async () => {
  const el = new El('main');
  const g = mediaPage(el);
  const view = (...ids) => `<div id="chatlog">${ids.map((id) => `<div class="rmsg" id="m-${id}"><div class="qvideo">${g.frame(`${id}.tsvg.zip`)}</div></div>`).join('')}</div>`;
  put(el, view('M1'));
  const frame = el.q('iframe');
  assert.ok(frame, 'online: the iframe');
  log = [];
  g.ui.offline = true; // goOffline()
  g.ui.media = new Map();
  assert.equal(put(el, view('M1')), false, 'offline: nothing changes');
  await new Promise((r) => setTimeout(r, 0));
  put(el, view('M1'));
  g.ui.offline = false; // online()
  put(el, view('M1'));
  assert.equal(el.q('iframe'), frame, 'the same iframe element');
  assert.deepEqual(log, [], 'no removal, no insertion, no src set across the round trip');
});

test('P3: the placeholders are only for a video not loaded on the view yet', async () => {
  const el = new El('main');
  const g = mediaPage(el);
  g.ui.offline = true;
  g.ui.media = new Map();
  assert.match(g.frame('new.tsvg.zip'), /Looking for the saved copy/);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(g.draws, 1, 'redrawn once the check is done');
  assert.match(g.frame('new.tsvg.zip'), /This video was not saved offline\. It opens when orch is back\./);
  g.ui.offline = false;
  assert.match(g.frame('new.tsvg.zip'), /<iframe/);
});

/** The outbox half of the page (outboxLoad, the bridge, obAnswer) with a stand-in outbox, and a room's rows. */
function outboxPage() {
  const g = vm.createContext({ JSON, Set, Map, Date, BASE: '/p/projA', OB: { list: async () => g.list }, list: [], data: { state: { chat: [], questions: [] } },
    ui: { outbox: [], obSig: '[]', sentAns: {}, dropped: new Set() }, strip: () => {}, schedule: () => {}, clock: () => '17:42' });
  vm.runInContext(['hhmm', 'refusalText', 'OLD_OWNER', 'isMe', 'esc', 'obId', 'obKind', 'obReason', 'obBad', 'outboxLoad', 'BRIDGED', 'obLanded', 'obSettle', 'waiting', 'obState', 'pendingBubble', 'obAnswer', 'ansSettle'].map(pick).join('\n')
    + '\nui.sentMsg = new Map();\nthis.take = (state) => { data = { state }; ansSettle(); obSettle(); };'
    + '\nthis.rows = () => [...data.state.chat.map((m) => [m.id, "sent " + m.text]), ...waiting((y) => y.name === "chat.send").map((x) => ["ob:" + x.cid, pendingBubble(x)])];'
    + '\nthis.load = outboxLoad; this.answer = obAnswer; this.obState = obState; this.sent = (x, id) => ui.sentMsg.set(x.cid, { x, msg: id, left: Date.now() });', g);
  return g;
}
const rowState = (g) => {
  const r = g.rows();
  assert.equal(r.length, 1, `one row, never none: ${JSON.stringify(r)}`);
  return /Waiting to send/.test(r[0][1]) ? 'waiting' : r[0][1].startsWith('sent') ? 'sent' : r[0][1];
};

test('P4: a queued message goes Waiting to send -> sent, never a frame without the row (F26)', async () => {
  for (const viaResult of [false, true]) {
    const g = outboxPage();
    const x = { cid: 'c-1', id: 'c-1', base: '/p/projA', kind: 'chat.send', name: 'chat.send', args: { text: 'hello' }, status: 'waiting', at: '2026-12-25T17:40:00.000Z' };
    g.list = [x];
    await g.load();
    const seen = [rowState(g)];
    if (viaResult) g.sent({ ...x, status: 'sending' }, 'C7'); // OB.on({ sent, result }) of this page
    g.list = [];
    await g.load(); // delivered: the outbox entry is gone, the stream has not brought the message yet
    seen.push(rowState(g));
    g.take({ chat: [], questions: [] }); // a payload from before the message
    seen.push(rowState(g));
    g.take({ chat: [{ id: 'C7', from: 'owner', text: 'hello', at: '2026-12-25T17:41:00.000Z' }], questions: [] });
    seen.push(rowState(g));
    assert.deepEqual(seen, ['waiting', 'waiting', 'waiting', 'sent'], viaResult ? 'by the message id' : 'by the owner\'s text');
  }
});

test('P4: a queued form answer stays shown until the state says answered, then shows answered', async () => {
  const g = outboxPage();
  g.take({ chat: [], questions: [{ id: 'Q4', status: 'open' }] });
  g.list = [{ cid: 'c-2', base: '/p/projA', name: 'question.answer', args: { question: 'Q4', answers: { a: 'Yes' } } }];
  await g.load();
  const seen = [g.answer('Q4') ? 'waiting' : 'form'];
  g.list = [];
  await g.load();
  seen.push(g.answer('Q4') ? 'waiting' : 'form');
  g.take({ chat: [], questions: [{ id: 'Q4', status: 'open' }] });
  seen.push(g.answer('Q4') ? 'waiting' : 'form');
  g.take({ chat: [], questions: [{ id: 'Q4', status: 'answered' }] });
  seen.push(g.answer('Q4') ? 'waiting' : 'answered');
  assert.deepEqual(seen, ['waiting', 'waiting', 'waiting', 'answered']);
});

test('P12b: an outbox answer refused with the engine\'s text shows that text and a Discard button', () => {
  const g = outboxPage();
  const html = g.obState({ cid: 'c-3', status: 'not-delivered', reason: 'this question was already answered at 17:42.' });
  assert.match(html, /Not delivered: this question was already answered at 17:42\./);
  assert.match(html, /<button[^>]*data-obdrop="c-3"[^>]*>Discard<\/button>/);
});

/** goOffline(), staleSeen() and the strip's words, with the stand-ins for the rest of the page. */
function offlinePage(data) {
  const g = vm.createContext({ Date, Map, Math, Number, String, BASE: '/p/projA', HOME: false, data, ui: {}, schedule: () => {}, texts: [],
    fetch: () => new Promise(() => {}), $: () => ({}) });
  vm.runInContext(['hhmm', 'saveClock', 'offlineText', 'goOffline', 'staleSeen', 'noCopy'].map(pick).join('\n')
    + '\nthis.strip = () => texts.push(offlineText(ui.savedAt, now)); this.go = goOffline; this.seen = staleSeen; this.none = noCopy; this.text = offlineText; this.clock = saveClock;', g);
  return g;
}

test('P5: cold start offline: the strip has the save time as soon as the saved copy is taken, no 20 s timer (F31, F17, F13)', () => {
  const saved = new Date(2026, 11, 25, 17, 42).getTime();
  const g = offlinePage(null);
  g.now = saved + 3 * 60_000 + 10_000;
  g.go(); // the stream failed before anything was on screen
  assert.equal(g.texts.at(-1), 'Offline', 'still looking: never "nothing saved" over a copy that may be there');
  g.data = { stale: true, now: new Date(saved).toISOString(), state: {} };
  g.seen(g.data); // take() of the saved copy
  assert.equal(g.texts.at(-1), 'Offline · showing what was saved at 17:42 (3 min ago)');
  const h = offlinePage(null);
  h.now = saved;
  h.go();
  h.none(); // nothing saved for this scope
  assert.equal(h.texts.at(-1), 'Offline · nothing saved on this device yet');
  const live = offlinePage({ now: new Date(saved).toISOString(), state: {} }); // a live page that loses the engine
  live.now = Date.now();
  live.go();
  assert.match(live.texts.at(-1), /^Offline · showing what was saved at \d\d:\d\d \(0 min ago\)$/);
});

test('P6: save times read 24-hour HH:MM whatever the locale, in the strip and the switcher (F15)', () => {
  const g = offlinePage(null);
  const t1 = new Date(2026, 11, 25, 17, 42).getTime();
  const t2 = new Date(2026, 11, 25, 1, 32).getTime();
  assert.equal(new Date(t2).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }), '01:32 AM', 'en-US alone would say AM');
  assert.equal(g.clock(t1), '17:42');
  assert.equal(g.clock(t2), '01:32');
  assert.equal(g.text(t2, t2 + 60_000), 'Offline · showing what was saved at 01:32 (1 min ago)');
  assert.equal(g.text(t1, t1), 'Offline · showing what was saved at 17:42 (0 min ago)');
  assert.match(APP, /Status as of \$\{saveClock\(/, 'the switcher\'s "Status as of" is a save time');
  assert.doesNotMatch(pick('strip'), /clock\(/, 'the strip uses only offlineText');
});

// ── 1.1.0 ──────────────────────────────────────────────────────────────────

/** A Date whose locale formatting always answers in one locale, as a browser set to it would. */
function localeDate(locale) {
  return class extends Date {
    toLocaleTimeString(_l, o) { return super.toLocaleTimeString(locale, o); }
    toLocaleString(_l, o) { return super.toLocaleString(locale, o); }
    toLocaleDateString(_l, o) { return super.toLocaleDateString(locale, o); }
  };
}
/** bubble() (a main room message), pendingBubble() (a queued one), logLine() (a run log) and the persona names,
 *  read out of web/app.js, with stand-ins for what a plain message does not use. */
function chatPage(locale) {
  const g = vm.createContext({ Date: localeDate(locale), Number, String, Set, Map, JSON, S: () => ({ questions: [] }), sayBtn: () => '', fileChips: () => '', attsOf: (m) => m.files ?? m.attachments ?? [],
    msgFiles: (m) => m.files ?? m.attachments ?? [], // 1.2.4: a bubble's chips are msgFiles (its video first); test/video-chip.test.mjs tests that
    agent: () => null, tidy: (x) => x, mdx: (x) => x, href: (...p) => `#/${p.join('/')}` });
  vm.runInContext(['esc', 'hhmm', 'clock', 'OLD_OWNER', 'isMe', 'actorOf', 'P', 'pname', 'avatar', 'ONE', 'short', 'refusalText', 'obId', 'obReason', 'obBad', 'obState', 'pendingBubble', 'logLine', 'toLine', 'rerouteText', 'THUMB', 'leadMark', 'bubble'].map(pick).join('\n')
    + '\nthis.bubble = bubble; this.pending = pendingBubble; this.logLine = logLine; this.pname = pname; this.avatar = avatar; this.obState = obState;', g);
  return g;
}
const at = (h, m) => new Date(2026, 11, 25, h, m).toISOString();

test('S7a: a 02:11 and a 14:14 message read 02:11 and 14:14 in an en-US and an en-GB browser, 0 AM or PM', () => {
  assert.equal(new (localeDate('en-US'))(at(2, 11)).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), '02:11 AM', 'the stand-in is en-US');
  for (const locale of ['en-US', 'en-GB']) {
    const g = chatPage(locale);
    const lead = g.bubble({ id: 'C1', from: 'lead', text: '1.0.3 is deployed', at: at(2, 11) });
    const mine = g.bubble({ id: 'C2', from: 'owner', text: 'thanks', at: at(14, 14) });
    assert.match(lead, /Lead · 02:11</, locale);
    assert.match(mine, /You · 14:14</, locale);
    const queued = g.pending({ cid: 'c-1', args: { text: 'later' }, status: 'waiting', at: at(14, 14) });
    assert.match(queued, / · 14:14</, `${locale}: a message waiting to send`);
    assert.match(g.logLine({ kind: 'run', text: 'run 2', at: at(2, 11) }), / · 02:11</, `${locale}: a run log`);
    assert.match(g.logLine({ kind: 'say', text: 'hi', at: at(14, 14) }), /<time>14:14<\/time>/, `${locale}: a log line`);
    for (const html of [lead, mine, queued]) assert.doesNotMatch(html, /\b(AM|PM)\b/i, locale);
  }
});

test('S7b: every time of day goes through the one 24-hour helper; no toLocaleTimeString left in the page', () => {
  assert.equal(pick('clock'), 'const clock = hhmm;');
  assert.equal(pick('saveClock'), 'const saveClock = hhmm;');
  for (const f of ['app.js', 'settings.js', 'install.js', 'say.js', 'outbox.js', 'sw.js']) {
    const src = fs.readFileSync(path.join(WEB, f), 'utf8');
    assert.doesNotMatch(src, /toLocaleTimeString|hour12|hourCycle|hour:\s*['"]/, `${f} formats no time of day by locale`);
  }
});

test('S7c: Discard in a Not delivered row is a 44 x 44 px target on a phone, the same word on desktop', () => {
  const g = chatPage('en-US');
  assert.match(g.obState({ cid: 'c-3', status: 'not-delivered', reason: 'question settled' }), /<button class="idl obdrop" data-obdrop="c-3">Discard<\/button>/);
  const css = fs.readFileSync(path.join(WEB, 'app.css'), 'utf8');
  const phone = [...css.matchAll(/@media \(max-width: 819\.98px\) \{([\s\S]*?)\n\}/g)].map((m) => m[1]).join('\n');
  const rule = phone.match(/button\.obdrop \{([^}]*)\}/)?.[1] ?? '';
  assert.match(rule, /min-width: 44px/);
  assert.match(rule, /min-height: 44px/);
  assert.doesNotMatch(css.replace(/@media[^{]*\{[\s\S]*?\n\}/g, ''), /\.obdrop/, 'outside the phone rule nothing changes its desktop look');
});

test('S3c: an item of the old owner kind (before 1.1.0) and of kind owner show the same, as You', () => {
  const g = chatPage('en-GB');
  const old = 'pan' + 'th'; // the stored word, built here so this file holds no other copy of it
  const m = { id: 'C9', text: 'hello', at: at(17, 42), attachments: [] };
  const a = g.bubble({ ...m, from: old });
  const b = g.bubble({ ...m, from: 'owner' });
  assert.equal(a, b);
  assert.match(b, /class="bub me"/);
  assert.match(b, /You · 17:42/);
  assert.equal(g.pname(old), 'You');
  assert.equal(g.pname('owner'), 'You');
  assert.equal(g.avatar(old), g.avatar('owner'));
  assert.match(g.avatar('owner'), /alt="You"/);
});

test('S3c: a 1.0.3 outbox message lands when the engine stores it as owner, and as the old kind', async () => {
  for (const from of ['owner', 'pan' + 'th']) {
    const g = vm.createContext({ Date, data: null });
    vm.runInContext(['OLD_OWNER', 'isMe', 'obKind', 'obLanded'].map(pick).join('\n') + '\nthis.landed = obLanded;', g);
    const x = { cid: 'c-1', name: 'chat.send', args: { text: 'hi' }, at: '2026-12-25T17:40:00.000Z' };
    assert.equal(g.landed({ x, msg: null }, { chat: [{ id: 'C1', from, text: 'hi', at: '2026-12-25T17:40:02.000Z' }] }), true, from);
  }
});

test('S8: the online state is drawn while a field has focus; other changes still wait for the field to be left', () => {
  const g = vm.createContext({ ui: { offline: false, drawnOff: false }, draws: 0, document: { activeElement: null } });
  vm.runInContext(`${pick('typing')}\n${pick('schedule')}\nfunction render() { draws++; ui.drawnOff = !!ui.offline; }\nthis.schedule = schedule;`, g);
  g.document.activeElement = { id: 'pf-name', tagName: 'INPUT', type: 'text' };
  g.schedule();
  assert.equal(g.draws, 0, 'a payload while typing: held');
  assert.equal(g.ui.pending, true);
  g.ui.offline = true; // goOffline()
  g.schedule();
  assert.equal(g.draws, 1, 'going offline with focus: drawn at once (the pill)');
  g.schedule();
  assert.equal(g.draws, 1, 'nothing new: held again');
  g.ui.offline = false; // online()
  g.schedule();
  assert.equal(g.draws, 2, 'back online with focus: drawn at once (pill gone, Save enabled)');
  g.document.activeElement = { tagName: 'TEXTAREA' };
  g.ui.offline = true;
  g.schedule();
  assert.equal(g.draws, 3, 'the same in a text area');
  assert.match(pick('render'), /ui\.drawnOff = !!ui\.offline/, 'render() records what it drew');
});

test('S8: a redraw keeps the focused field: the same element, its typed value and its cursor', () => {
  const main = new El('main');
  const form = (off) => `<div class="card form"><label class="fl"><span>Name</span><input id="pf-name" value="Alpha"></label></div><div class="row gap8 factions"><button class="btn primary" data-psave="proja"${off ? ' disabled' : ''}>Save</button>${off ? '<span class="needs">Needs orch</span>' : ''}<button class="btn" data-parchive="proja">Archive</button></div>`;
  put(main, form(true));
  const input = main.q('input');
  input.value = 'Alpha Dev';
  input.selectionStart = 9;
  log = [];
  put(main, form(false));
  assert.equal(main.q('input'), input, 'the same input element');
  assert.equal(input.value, 'Alpha Dev');
  assert.equal(input.selectionStart, 9);
  assert.ok(!log.some(([k, n]) => n === input), 'the input was not moved, removed or rewritten');
  assert.ok(!main.q('button').hasAttribute('disabled'), 'Save is enabled');
});

test('S3a: the page reads the old actor kind in one place, marked', () => {
  for (const f of ['app.js', 'settings.js', 'install.js', 'say.js', 'outbox.js', 'sw.js']) {
    const lines = fs.readFileSync(path.join(WEB, f), 'utf8').split('\n');
    for (const [i, l] of lines.entries()) if (/\bpanth\b/i.test(l)) assert.match(l, /\/\/ actor kind before 1\.1\.0/, `web/${f}:${i + 1}`); // actor kind before 1.1.0
  }
});

// 1.1.1 R1d (F44): a remark the owner resolved reads "Resolved by You" with no agent link, whether resolved_by holds
// owner (from 1.1.0) or the old kind (an offline copy a 1.0.3 or 1.1.0 page saved); an agent keeps its link.
test('a remark resolved by the owner shows You without an agent link, for both stored values', () => {
  const g = vm.createContext({});
  const real = ['esc', 'href', 'OLD_OWNER', 'isMe', 'actorOf', 'P', 'pname', 'avatar', 'PCOL', 'KIND', 'who', 'settledBy', 'msgView'];
  const stubs = `const clamp = (id, h) => h; const mdx = (t) => esc(t); const rich = (t) => esc(t); const sayBtn = () => ''; const clock = () => '17:42';
    const warn = () => ''; const ic = () => ''; const docRoute = (f) => f; const agent = (id) => ({ A12: { id: 'A12', role: 'developer' } })[id];
    const fileChips = () => ''; const msgFiles = () => [];`; // 1.2.4 K5: thread messages draw chips (test/video-chip.test.mjs)
  vm.runInContext(`${real.map(pick).join('\n')}\n${stubs}\nthis.msgView = msgView; this.OLD = OLD_OWNER;`, g);
  const r = { id: '1.1.1' };
  const remark = (resolved_by) => ({ id: 'M12', at: '2026-12-25T17:42:00.000Z', by: 'owner', kind: 'remark', to: 'task-manager', text: 'Name the owning task in the answer.', status: 'resolved', resolution: 'Done.', resolved_by });
  const owner = g.msgView(remark('owner'), r);
  const old = g.msgView(remark(g.OLD), r); // the old kind (read from web/app.js), as an older page saved it
  assert.equal(old, owner, 'same output for both stored values');
  const rrep = owner.slice(owner.indexOf('class="rrep"'));
  assert.match(rrep, /<b>You<\/b>/);
  assert.doesNotMatch(owner, /#\/a\//, 'no link to an agent page');
  assert.equal(owner.split(g.OLD).length, owner.split(`avatars/${g.OLD}.svg`).length, 'the old kind is only the picture file name (web/avatars), never text');
  const dev = g.msgView(remark('A12'), r);
  assert.match(dev, /<a class="mono" href="#\/a\/A12">A12<\/a>/, 'an agent keeps its link');
  assert.match(dev, /avatars\/developer\.svg/);
  assert.doesNotMatch(dev.slice(dev.indexOf('class="rrep"')), /You/);
});

// D6 with D4 (1.2.0): a message that arrives while its thread is open gets the arrival motion once; the first draw
// of a thread, the owner's own messages and every redraw get none, and a redraw changes nothing (ST1).
test('D6: only a message from someone else that arrives while the thread is open moves; redraws change nothing', () => {
  const g = vm.createContext({ Set, String, ui: {} });
  vm.runInContext(['esc', 'arrivals', 'rows'].map(pick).join('\n') + '\nui.arr = { room: null, seen: new Set(), fresh: new Set() }; this.arrivals = arrivals; this.rows = rows;', g);
  const draw = (room, items) => `<div id="chatlog">${g.rows(items, g.arrivals(room, items.filter((x) => x[2]).map((x) => x[0])))}</div>`;
  const a = [['M1', '<p>lead</p>', true], ['M2', '<p>mine</p>', false]];
  const first = draw('room:alpha', a);
  assert.doesNotMatch(first, /arrive/, 'the first draw of a thread moves nothing');
  const el = box(first);
  const b = [...a, ['M3', '<p>qaqc</p>', true], ['M4', '<p>mine again</p>', false]];
  const next = draw('room:alpha', b);
  assert.match(next, /<div class="ri arrive" data-key="M3">/);
  assert.match(next, /<div class="ri" data-key="M4">/, 'the owner\'s own message does not slide in');
  assert.match(next, /<div class="ri" data-key="M1">/);
  put(el, next);
  assert.deepEqual(log.map(([k]) => k), ['insert', 'insert'], 'two rows added, no old row touched');
  log = [];
  assert.equal(put(el, draw('room:alpha', b)), false, 'a redraw keeps the mark and changes nothing');
  assert.deepEqual(log, []);
  assert.doesNotMatch(draw('rnd:alpha:S1', b), /arrive/, 'opening another thread starts with every row seen');
  assert.doesNotMatch(draw('room:alpha', b), /arrive/, 'and coming back too');
});

// ── 1.2.1 ──
// C6: the release thread draws its messages as rows with the arrival motion (threadView), like rooms and R&D.
test('1.2.1 C6: a message posted into an open release thread arrives once with the motion', () => {
  const src = pick('threadView');
  assert.match(src, /const fresh = arrivals\(`thread:\$\{r\.id\}:\$\{f\}`/);
  assert.match(src, /out \+= rows\(\[\[`t-\$\{m\.id\}`, msgView\(m, r, first\), true\]\], fresh\);/);
});

// B3: "Withdrawn by the <persona> at HH:MM", word for word, for every persona.
test('1.2.1 B3: withdrawn card text names the persona with "the", 24-hour time', () => {
  const g = vm.createContext({});
  // 1.2.4: a withdrawn card keeps its video chip (qVideo, test/video-chip.test.mjs); these questions have none
  vm.runInContext(`${['esc', 'hhmm', 'OLD_OWNER', 'actorOf', 'P', 'pname', 'withdrawnText', 'qWithdrawn'].map(pick).join('\n')}\nconst qVideo = () => '';\nthis.w = withdrawnText; this.q = qWithdrawn;`, g);
  const at = new Date(2026, 11, 25, 6, 59).toISOString();
  assert.equal(g.w({ from: 'product-owner', withdrawn_at: at }), 'Withdrawn by the product owner at 06:59');
  assert.equal(g.w({ from: 'developer', withdrawn_at: at }), 'Withdrawn by the developer team at 06:59');
  assert.equal(g.w({ from: 'task-manager', withdrawn_at: at }), 'Withdrawn by the task manager at 06:59');
  assert.equal(g.w({ from: 'lead', withdrawn_at: at }), 'Withdrawn by the lead at 06:59');
  assert.equal(g.w({ withdrawn_at: at }), 'Withdrawn by the product owner at 06:59', 'no from: the product owner');
  assert.match(g.q({ id: 'Q6', text: 'Old question', from: 'product-owner', withdrawn_at: at }), /<div class="faint">Withdrawn by the product owner at 06:59<\/div>/);
});

// B2: online and in flight the locked card says "Sending..."; the waiting text only offline or once the engine did
// not answer in time.
test('1.2.1 B2: "Sending..." online while in flight, "Answer waiting to send" only offline or 3 s after it was put', () => {
  const g = vm.createContext({ ui: { offline: false, sentAns: {} } });
  // 1.2.4 K6: the form's video is a chip (qVideo) instead of a frame (mediaFrame); test/video-chip.test.mjs tests it.
  const stubs = `const qHead = () => '<b>Q</b>'; const qVideo = () => ''; const mediaUrl = () => ''; const obState = () => 'BAD';`;
  vm.runInContext(`${['esc', 'obBad', 'ansWaits', 'qLocked'].map(pick).join('\n')}\n${stubs}\nthis.l = qLocked;`, g);
  const q = { id: 'Q1', text: 'Q' };
  const form = [{ id: 'd1', q: 'Pick', options: ['A', 'B'] }];
  const ob = { id: 'c1', status: 'sending', at: new Date(Date.now() - 2500).toISOString(), args: { answers: { d1: 'A' } } };
  const words = (h) => (h.includes('Answer waiting to send') ? 'waiting' : h.includes('Sending...') ? 'sending' : 'other');
  assert.equal(words(g.l(q, form, ob)), 'sending', 'online, in flight for 2.5 s');
  const old = { ...ob, at: new Date(Date.now() - 4000).toISOString() };
  assert.equal(words(g.l(q, form, old)), 'waiting', 'the engine did not take it within 3 s (also after a reload)');
  g.ui.sentAns.Q1 = old;
  assert.equal(words(g.l(q, form, old)), 'sending', 'delivered, the state follows');
  g.ui.sentAns = {};
  g.ui.offline = true;
  assert.equal(words(g.l(q, form, ob)), 'waiting', 'offline');
  assert.match(g.l(q, form, { ...ob, status: 'not-delivered', reason: 'no' }), /BAD/, 'refused: the refusal');
});

// E1: a project's name from the home list, else the name stored with the item, else the id.
test('1.2.1 E1: projName uses the stored toName until the home list is read; the id only with neither', () => {
  const g = vm.createContext({ PROJ: 'alpha', data: { project: { name: 'Alpha' } }, ui: { home: null } });
  vm.runInContext(`${pick('projName')}\nthis.n = projName;`, g);
  assert.equal(g.n('beta', 'Beta'), 'Beta', 'first frame and offline with no saved list');
  assert.equal(g.n('beta'), 'beta', 'neither: the id');
  g.ui.home = { payload: { projects: [{ id: 'beta', name: 'Beta Two' }] } };
  assert.equal(g.n('beta', 'Beta'), 'Beta Two', 'the home list says otherwise');
  assert.equal(g.n('alpha', 'x'), 'Alpha');
  assert.match(APP, /to \$\{esc\(projName\(m\.to, m\.toName\)\)\}/, 'the R&D rail Progress passes toName');
});

// F3: a .webm the server calls video is a Video chip, a recorded voice note (voice-<time>.webm) plays inline.
test('1.2.1 F3: .webm of kind video is a file chip in the rail; a recorded voice note stays a voice note', () => {
  // 1.2.4 K4: filesOf counts each message's own video too (msgFiles); these messages have none.
  const g = vm.createContext({ BASE: '', window: {}, S: () => ({ questions: [] }) });
  vm.runInContext(`${['attName', 'fileUrl', 'withMsg', 'attsOf', 'isSound', 'mediaUrl', 'VIDEO_MIN', 'vidKind', 'vidOf', 'msgFiles', 'filesOf'].map(pick).join('\n')}\nthis.s = isSound; this.f = filesOf;`, g);
  const clip = { name: 'clip.webm', url: '/file/1700000000000-clip.webm', bytes: 9, kind: 'video' };
  const voice = { name: 'voice-20261225-1742.webm', url: '/file/1700000000001-voice-20261225-1742.webm', bytes: 9, kind: 'video' };
  assert.equal(g.s(clip), false);
  assert.equal(g.s(voice), true);
  assert.equal(g.s('/s/inbox/1700000000000-clip.webm'), true, 'an old lib/ (a plain path, no kind): as before');
  assert.equal(g.s({ name: 'n.m4a', kind: 'file' }), true);
  const l = g.f([{ id: 'C9', files: [clip, voice, { name: 'a.png', url: '/file/a.png', kind: 'image' }] }]);
  assert.deepEqual(JSON.parse(JSON.stringify(l.map((x) => x.name))), ['a.png', 'clip.webm']);
});

// E4: a link to a Lead room item opens the Lead room while setup is not done; a bare #/chat goes to the Setup Agent.
test('1.2.1 E4: #/chat/<C> stays the Lead room in a fresh project; bare #/chat goes to setup', () => {
  assert.match(pick('readHash'), /ui\.route\[0\] === 'chat' && !ui\.route\[1\] && fresh\(\)/);
});

// C5: the switcher gets a style to start from when it is made, so its first open animates.
test('1.2.1 C5: the switcher reads its style once when it is created, before the open class', () => {
  const src = pick('renderSwitcher');
  const made = src.indexOf('document.body.append(el); void getComputedStyle(el).opacity;');
  assert.ok(made > 0, 'a style read right after the element is made');
  assert.ok(made < src.indexOf("el.classList.toggle('open', ui.swOpen)"));
});

// D6: 820 px is desktop for the page's own query.
test('1.2.1 D6: the drawer query is max-width 819.98px', () => {
  assert.match(APP, /^const PHONE = matchMedia\('\(max-width: 819\.98px\)'\);/m);
  assert.doesNotMatch(APP, /max-width: 820px|min-width: 821px/);
});

// 1.2.2 E3 (F116, F99): the page counts running agents by the engine's rule (lib/engine.mjs summary()), on the state
// lib/flow.mjs conclude() leaves when a session ends in the room: status waiting, talk of an open talk, asks_at. Never
// seeded with inRoom. The sidebar tip, the top bar and the switcher row read ownCounts(); Settings > Engine reads both.
function e3Page(state) {
  const g = vm.createContext({ JSON, Set, Date, Number, Math, data: { state, project: { enabled: true } } });
  const stubs = `const needs = () => []; const leadWaiting = () => []; const fresh = () => false; const rel = () => null;
    const talkOf = () => null; const now = () => Date.now(); const logOf = () => []; const avatar = () => ''; const ONE = {};
    const pname = (x) => x; const shortLine = (x) => x; const href = (...a) => '#/' + a.join('/'); const jobText = () => 'job';`;
  vm.runInContext(`${stubs}\n${['S', 'esc', 'running', 'finishing', 'ownCounts', 'engineLine', 'engineAgent'].map(pick).join('\n')}
    this.f = { running, ownCounts, engineLine, engineAgent };`, g);
  return g.f;
}
const e3State = (talkStatus) => ({
  engine: {},
  talks: [{ id: 'K4', agent: 'A4', status: talkStatus, asks_at: '2026-12-25T10:00:00Z' }, { id: 'K9', agent: 'A9', status: 'closed' }],
  agents: [
    { id: 'A1', role: 'developer', status: 'running' },
    { id: 'A2', role: 'qaqc', status: 'running' },
    { id: 'A3', role: 'developer', status: 'done' },
    { id: 'A4', role: 'product-owner', status: 'waiting', talk: 'K4', waiting_on: null }, // lib/flow.mjs:296
    { id: 'A5', role: 'task-manager', status: 'waiting', waiting_on: ['M3'] }, // waiting with no talk
    { id: 'A9', role: 'developer', status: 'waiting', talk: 'K9' }, // waiting, its talk closed
  ],
});
test('1.2.2 E3: an agent waiting in the room with its talk open counts as running, as on home and /api/state', () => {
  const f = e3Page(e3State('open'));
  assert.deepEqual(JSON.parse(JSON.stringify(f.running().map((a) => a.id))), ['A1', 'A2', 'A4']);
  const c = f.ownCounts();
  assert.equal(c.running, 3);
  assert.equal(f.engineLine(c), 'Running · 3 agents');
  const rows = f.running().map(f.engineAgent);
  assert.equal(rows.length, 3);
  assert.match(rows[2], /A4<\/b> · waiting for you in the room/);
  assert.doesNotMatch(rows[0], /waiting for you/);
  // the engine's own rule over the same state gives the same number
  const s = e3State('open');
  const open = new Set(s.talks.filter((t) => t.status === 'open').map((t) => t.id));
  assert.equal(s.agents.filter((a) => a.status === 'running' || (a.status === 'waiting' && a.talk && open.has(a.talk))).length, 3);
});
test('1.2.2 E3: once the talk closes the waiting agent no longer counts: 2', () => {
  const f = e3Page(e3State('closed'));
  assert.deepEqual(JSON.parse(JSON.stringify(f.running().map((a) => a.id))), ['A1', 'A2']);
  assert.equal(f.engineLine(f.ownCounts()), 'Running · 2 agents');
  assert.ok(!e3State('open').agents.some((a) => 'inRoom' in a), 'the seeded state has no inRoom');
});

// 1.2.2 D2 (F113): Upload picture is a real button (a Tab stop with the ring, Enter and Space click it) between the
// logo text field and Colour; it clicks the hidden file field. A label around a hidden input is never reached by Tab.
test('1.2.2 D2: Upload picture is a button between the logo text field and Colour, and opens the file field', () => {
  const form = pick('projectForm');
  const row = form.slice(form.indexOf('id="pf-logotext"'), form.indexOf('id="pf-color"'));
  assert.match(row, /<button type="button" class="btn sm" data-plogopick="1">Upload picture<\/button><input type="file" id="pf-logofile"[^>]* hidden>/);
  assert.doesNotMatch(form, /<label class="btn sm">Upload picture/);
  assert.match(APP, /if \(t\.dataset\.plogopick\) return document\.getElementById\('pf-logofile'\)\?\.click\(\);/);
  assert.match(APP, /\[data-pclearlogo\],\[data-plogopick\]/, 'the click handler hears the button');
});

// 1.2.2 D4 (F114): the swatch follows the Colour control at once, before Save; a form left without Save drops it.
test('1.2.2 D4: the swatch takes the picked colour at once and the form keeps it until it is left', () => {
  const sets = [];
  const sw = { style: { v: '#20c997', getPropertyValue() { return this.v; }, setProperty(k, v) { sets.push([k, v]); this.v = v; } } };
  const input = { value: '#3ca0f0', closest: (s) => (s === '.logorow' ? { querySelector: (q) => (q === 'span.plogo' ? sw : null) } : null) };
  const g = vm.createContext({ ui: { pform: { key: 'alpha', logo: null, logoPreview: null } } });
  vm.runInContext(`${pick('pfColor')}\nthis.pfColor = pfColor;`, g);
  g.pfColor(input);
  assert.deepEqual(sets, [['--pc', '#3ca0f0']]);
  assert.equal(g.ui.pform.color, '#3ca0f0');
  g.pfColor(input);
  assert.equal(sets.length, 1, 'the same colour again writes nothing');
  g.ui.pform = null; g.pfColor(input); // no form open: nothing
  assert.equal(sets.length, 1);
  assert.match(APP, /document\.addEventListener\('input', \(e\) => \{ if \(e\.target\.id === 'pf-color'\) pfColor\(e\.target\); \}\);/);
  const form = pick('projectForm');
  assert.match(form, /const pc = f\.color \?\? p\?\.color;/, 'a redraw draws the picked colour');
  assert.match(form, /id="pf-color" value="\$\{v\(f\.color \?\? p\?\.color \?\? accentHex\(\)\)\}"/);
  assert.match(pick('readHash'), /if \(ui\.pform\) ui\.pform\.color = null;/, 'leaving the form forgets the colour');
});

const CSS = fs.readFileSync(path.join(WEB, 'app.css'), 'utf8');
const phoneBlocks = () => [...CSS.matchAll(/@media \(max-width: 819\.98px\) \{([\s\S]*?)\n\}/g)].map((m) => m[1]).join('\n');
// 1.2.2 D1 (F108 to F112): under 820 px the targets 1.2.1 left small. Links in a sentence grow by padding only, so no
// line moves (an inline box's padding does not change its line); measured in a browser at 390 and 819 for the remark.
test('1.2.2 D1: links in text, the knowledge chip, tool lines, the lesson fold and checkboxes get a 44 px box', () => {
  const ph = phoneBlocks();
  assert.match(ph, /a\.idl:not\(\.sys > a\), \.sys > span a, \.dsub a \{ padding: 15px 14px; margin-inline: -14px; \}/);
  assert.doesNotMatch(ph.match(/a\.idl:not[^}]*\}/)[0], /display|margin-block|line-height/, 'nothing that moves a line');
  assert.match(ph, /a\.ref \{ position: relative; min-height: 44px; margin-block: -12px; border-color: transparent; \}/);
  assert.match(ph, /\.lt \{ min-height: 44px; align-items: center; \}/);
  assert.match(ph, /\.fold > button\.sys \{ min-height: 44px; \}/);
  assert.match(ph, /\.fl\.chk input\[type=checkbox\] \{ appearance: none;[^}]*width: 44px; height: 44px; margin: -11px; padding: 0; border: 11px solid transparent;/);
});

// 1.2.2 C1 (F105 to F107): help lines 13, every sidebar row 13, every HH:MM time 12.
test('1.2.2 C1: help lines, sidebar rows and times are on the scale', () => {
  assert.match(CSS, /^\.fl small \{ font-size: 13px; \}$/m);
  assert.match(CSS, /^\.node > a \{[^}]*font-size: 13px; \}/m);
  assert.match(CSS, /^\.grp > \.gh > \.gname \{[^}]*font: inherit; font-size: 13px;/m);
  assert.match(CSS, /^\.sys > \.faint, \.ev > \.faint \{ font-size: 12px; \}$/m);
  assert.match(APP, /<small class="faint">An absolute path/, 'the help line is a small inside label.fl');
});

// ── 1.3.0 L1, S4, A5, A6 (knowledge/releases/1.3.0/lead-and-files.html, composer.html, live-agents.html) ──
const PICTO = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}]/u;
test('L1: a lead thumbs-up draws the SVG pill right of the time, "Lead: taken", "Lead took it at HH:MM"; no emoji', () => {
  for (const locale of ['en-US', 'en-GB']) {
    const g = chatPage(locale);
    const taken = new Date(2026, 11, 25, 12, 27).getTime();
    const html = g.bubble({ id: 'C80', from: 'owner', kind: 'feature', status: 'new', text: 'Check the numbers page.', at: at(12, 26), attachments: [], reactions: [{ by: 'lead', kind: 'thumbsup', at: taken }] });
    assert.match(html, /You · 12:26<span class="react" role="img" aria-label="Lead: taken" title="Lead took it at 12:27"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="[^"]+"/, locale);
    assert.doesNotMatch(html, PICTO, 'never an emoji or pictographic character');
    assert.doesNotMatch(html, /AM|PM/);
    // an ISO time works the same; an item without reactions, or with another one, draws none
    assert.match(g.bubble({ id: 'C81', from: 'owner', text: 'x', at: at(1, 2), attachments: [], reactions: [{ by: 'lead', kind: 'thumbsup', at: at(14, 5) }] }), /title="Lead took it at 14:05"/);
    assert.doesNotMatch(g.bubble({ id: 'C82', from: 'owner', text: 'x', at: at(1, 2), attachments: [] }), /class="react"/);
    assert.doesNotMatch(g.bubble({ id: 'C83', from: 'owner', text: 'x', at: at(1, 2), attachments: [], reactions: [{ by: 'A51', kind: 'thumbsup', at: 1 }] }), /class="react"/);
  }
  const css = fs.readFileSync(path.join(WEB, 'app.css'), 'utf8');
  const rule = css.match(/^\.react \{([^}]*)\}/m)[1];
  for (const d of ['height: 20px', 'border: 1px solid var(--ok)', 'color: var(--ok)', 'animation: reactin 160ms']) assert.ok(rule.includes(d), d);
  assert.match(css, /^\.react svg \{ width: 16px; height: 16px;/m);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{ \.react \{ animation: none; \} \}/);
});

test('L1: the thumbs-up is kept in the offline copy: web/sw.js saves the payload as it came', async () => {
  const SW = fs.readFileSync(path.join(WEB, 'sw.js'), 'utf8');
  const keepNow = SW.slice(SW.indexOf('async function keepNow('), SW.indexOf('\n}\n', SW.indexOf('async function keepNow(')) + 2);
  const saved = new Map();
  const g = vm.createContext({ TEXT: 't', JSON, caches: { open: async () => ({}) }, keepText: async (c, url, text) => { saved.set(url, text); } });
  vm.runInContext(`${keepNow}\nthis.keepNow = keepNow;`, g);
  const reactions = [{ by: 'lead', kind: 'thumbsup', at: 1766665620000 }];
  await g.keepNow('/p/proja', { now: 'x', state: { chat: [{ id: 'C80', from: 'owner', text: 'a', reactions }] } });
  assert.deepEqual(JSON.parse(saved.get('/p/proja/api/state')).state.chat[0].reactions, reactions);
});

test('S4, A5, A6: where a message went: "To Developer A187", "To Product owner A51 · added to its request", rerouted', () => {
  const g = chatPage('en-GB');
  const base = { from: 'owner', text: 'and billing info too', at: at(12, 28), attachments: [] };
  assert.match(g.bubble({ id: 'C90', ...base, kind: 'talk', to: ['A187'], toRole: 'developer' }), /<div class="bb">\s*<div class="toline">To Developer A187<\/div>/);
  assert.match(g.bubble({ id: 'C91', ...base, kind: 'talk', to: 'A187', toRole: 'developer' }), /<div class="toline">To Developer A187<\/div>/, 'one id (1.3.0) or a list (1.2.x)');
  assert.match(g.bubble({ id: 'C92', ...base, kind: 'feature', to: 'A51', toRole: 'product-owner', added: true }), /<div class="toline">To Product owner A51 · added to its request<\/div>/);
  const re = g.bubble({ id: 'C93', ...base, kind: 'feature', status: 'new', rerouted: 'A51', reactions: [{ by: 'lead', kind: 'thumbsup', at: at(12, 29) }] });
  assert.match(re, /<div class="rerouted">A51 had finished, so this went to the lead as a feature\.<\/div>/);
  assert.doesNotMatch(re, /class="toline"/, 'it went to the lead, not to A51');
  assert.match(re, /class="react"/, 'with the lead\'s thumbs-up');
  assert.doesNotMatch(g.bubble({ id: 'C94', ...base, kind: 'feature' }), /toline|rerouted/, 'a message to the lead names no one');
  // the 1.2.x "Feature noted." from an older lead still shows as a message (W1)
  assert.match(g.bubble({ id: 'C95', from: 'lead', kind: 'ack', text: 'Feature noted. The product owner takes it from here; I will bring you their questions.', at: at(12, 27), attachments: [] }), /Feature noted\./);
});
