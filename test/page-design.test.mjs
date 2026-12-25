// The page shell of 1.2.0 (web/app.js, web/app.css, web/settings.js): the look's tokens (D1), one top bar (D3),
// motion times and reduced motion (D4, D5), the sidebar (N1, N2, M262), the project badge (N3), the switcher's split
// (N4), Settings > Engine (N5), home's split (N6), the form card's states (C5) and the empty Lead room's next version
// (X8). No test browser runs in `npm test`: the functions are read out of web/app.js and run in a vm with stand-ins
// for what they call, as test/page-render.test.mjs does.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const APP = fs.readFileSync(path.join(WEB, 'app.js'), 'utf8');
const CSS = fs.readFileSync(path.join(WEB, 'app.css'), 'utf8');
const SETTINGS = fs.readFileSync(path.join(WEB, 'settings.js'), 'utf8');
const INDEX = fs.readFileSync(path.join(WEB, 'index.html'), 'utf8');

/** The source of one top-level function or const of web/app.js (the same reader as test/page-render.test.mjs). */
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
/** A vm with the named functions of web/app.js and the given stand-ins; every picked name is on the result. */
function lift(names, ctx = {}) {
  const g = vm.createContext({ Date, Number, String, Set, Map, JSON, Math, Array, Object, parseInt, encodeURIComponent, ...ctx });
  vm.runInContext(`${names.map(pick).join('\n')}\n${names.map((n) => `this.${n} = ${n};`).join('\n')}`, g);
  return g;
}
const text = (html) => html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
const HEX = /#[0-9a-fA-F]{3,8}\b/g;

// ── D1: every colour comes from the tokens ──
test('D1: no hex colour in web/app.css outside :root, none in web/app.js and web/settings.js', () => {
  const root = CSS.match(/^:root \{[\s\S]*?\n\}/m);
  assert.ok(root, 'app.css opens with its :root tokens');
  for (const t of ['--bg: #0e1116', '--surface: #151a21', '--surface-2: #1b212a', '--raised: #232a35', '--line: #2a313c', '--line-2: #363e4a', '--text: #e6e8eb', '--muted: #8a94a2', '--accent: #f0a43c', '--ok: #4cc38a', '--warn: #f2c14e', '--bad: #ef6b6b']) assert.ok(root[0].includes(t), t);
  const rest = CSS.replace(root[0], '').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.deepEqual(rest.match(HEX) ?? [], [], 'app.css outside :root');
  // the html entities (&#39;) and route hashes (#/chat) are not colours: a colour is # and 3, 4, 6 or 8 hex digits
  const colours = (src) => (src.replace(/&#\d+;/g, '').match(HEX) ?? []).filter((h) => [4, 5, 7, 9].includes(h.length) && /[a-f]/i.test(h) | /^#\d+$/.test(h));
  assert.deepEqual(colours(APP), [], 'app.js');
  assert.deepEqual(colours(SETTINGS), [], 'settings.js');
});

test('D1: a test of the hex sweep can fail', () => {
  assert.equal(('.x { color: #fff; }'.match(HEX) ?? []).length, 1);
});

// ── D3: one sticky top bar on every route ──
test('D3: one top bar in index.html, the only sticky rule in app.css, 48 px', () => {
  assert.equal((INDEX.match(/class="crumbbar/g) ?? []).length, 1);
  assert.match(INDEX, /id="topbar"/);
  const sticky = [...CSS.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{[^}]*position:\s*sticky/g)].map((m) => m[1].trim());
  assert.deepEqual(sticky, ['.crumbbar']);
  assert.match(CSS, /\.crumbbar \{ position: sticky; top: 0;[^}]*height: 48px/);
  assert.doesNotMatch(APP, /position:\s*sticky/, 'no view adds a second bar');
});

// ── D4 and D5: motion times, and none under reduced motion ──
test('D4: the motion tokens hold the release document times', () => {
  const want = { menu: 200, drawer: 220, switch: 160, group: 160, drop: 140, hover: 120, msg: 200, pick: 150, badge: 400, toast: 180, fade: 150 };
  const root = CSS.match(/^:root \{[\s\S]*?\n\}/m)[0];
  for (const [k, ms] of Object.entries(want)) assert.match(root, new RegExp(`--t-${k}: ${ms}ms;`), k);
});

test('D5: under prefers-reduced-motion every motion token is 0 ms and every transition and animation lasts 0 ms', () => {
  const blocks = [...CSS.matchAll(/@media \(prefers-reduced-motion: reduce\) \{\n([\s\S]*?)\n\}/g)].map((m) => m[1]).join('\n');
  for (const k of ['menu', 'drawer', 'switch', 'group', 'drop', 'hover', 'msg', 'pick', 'badge', 'toast', 'fade']) assert.match(blocks, new RegExp(`--t-${k}: 0ms;`), k);
  assert.match(blocks, /\*, \*::before, \*::after \{[^}]*transition-duration: 0ms !important;[^}]*animation-duration: 0ms !important;/);
});

// ── N3: the badge on a project logo ──
const BADGE = ['esc', 'hhmm', 'cap99', 'agentsWord', 'badgeState', 'badge'];
const badgeVm = () => lift(BADGE, { ui: { badgeN: new Map(), pulseUntil: new Map() }, schedule: () => {}, setTimeout: () => {} , badgePulse: () => false });

test('N3: waiting beats running beats paused; none when running with no agent, off or setting up', () => {
  const g = badgeVm();
  const st = (c) => JSON.parse(JSON.stringify(g.badgeState(c)));
  assert.deepEqual(st({ waiting: 3, running: 2, paused: true }), { s: 'wait', n: '3', tip: '3 waiting for you · 2 agents running' });
  assert.deepEqual(st({ waiting: 0, running: 2, paused: true }), { s: 'run', n: '2', tip: '2 agents running' });
  assert.deepEqual(st({ running: 1 }), { s: 'run', n: '1', tip: '1 agent running' });
  assert.deepEqual(st({ paused: true }), { s: 'paused', n: '', tip: 'Paused' });
  assert.equal(g.badgeState({}), null, 'running, no agent');
  assert.equal(g.badgeState({ paused: true, enabled: false }), null, 'off');
  assert.equal(g.badgeState({ paused: true, setup: true }), null, 'setting up');
  assert.equal(g.badgeState({ waiting: 120 }).n, '99+');
  assert.equal(g.badgeState({ waiting: 99 }).n, '99');
  assert.equal(g.badgeState({ running: 100 }).n, '99+');
});

test('N3: the badge html carries its tooltip; offline it greys and says as of when', () => {
  const g = badgeVm();
  const html = g.badge(g.badgeState({ waiting: 3, running: 2 }));
  assert.match(html, /data-s="wait"/);
  assert.match(html, /title="3 waiting for you · 2 agents running"/);
  assert.match(html, />3<\/span>$/);
  const asOf = new Date(2026, 11, 25, 17, 42).toISOString();
  const off = g.badge(g.badgeState({ running: 2 }), { asOf });
  assert.match(off, /class="badge stale"/);
  assert.match(off, /title="2 agents running as of 17:42"/);
  assert.match(g.badge(g.badgeState({ paused: true })), /data-s="paused"[^>]*><i><\/i><i><\/i><\/span>/);
  assert.equal(g.badge(null), '');
});

// ── N4: the switcher's split ──
test('N4: starred first, a divider Others, the rest; archived never; no starred, all starred, and the filter', () => {
  const g = lift(['swSplit']);
  const P = (id, starred = false) => ({ id, name: id[0].toUpperCase() + id.slice(1), starred });
  const tag = (l) => JSON.parse(JSON.stringify(l)).map((x) => x.label ? `[${x.label}]` : x.divider ? `--${x.divider}--` : x.id);
  const all = [P('alpha', true), P('beta'), P('gamma', true), P('delta')];
  assert.deepEqual(tag(g.swSplit(all)), ['[Starred]', 'alpha', 'gamma', '--Others--', 'beta', 'delta']);
  assert.deepEqual(tag(g.swSplit([P('beta'), P('delta')])), ['beta', 'delta'], 'no starred: one list, no labels');
  assert.deepEqual(tag(g.swSplit([P('alpha', true), P('gamma', true)])), ['[Starred]', 'alpha', 'gamma'], 'all starred: no divider');
  assert.deepEqual(tag(g.swSplit(all, 'a')), ['[Starred]', 'alpha', 'gamma', '--Others--', 'beta', 'delta']);
  assert.deepEqual(tag(g.swSplit(all, 'gam')), ['[Starred]', 'gamma'], 'a label with no match hides');
  assert.deepEqual(tag(g.swSplit(all, 'del')), ['[Others]', 'delta'], 'only others match: they keep their label');
  // swList (the rows' source) drops archived projects
  assert.match(pick('swList'), /filter\(\(p\) => !p\.archived\)/);
});

// ── N1, N2, M262: the project sidebar ──
function treeVm({ fresh = false, memHas = false, chat = [], seen = undefined, releases = [], leadMessages = [], paused = false, talks = [] } = {}) {
  const store = new Map();
  if (seen !== undefined) store.set('orch.seen.alpha', seen);
  const state = { chat, releases, leadMessages, engine: { paused }, roadmap: null, agents: [], rnd: { folders: [] } };
  const g = lift(['esc', 'warn', 'href', 'cap99', 'isOpen', 'CHEV', 'group', 'node', 'sel', 'ic', 'OP_CHIP', 'opState', 'deployGroup', 'leadMsgs', 'leadWaiting', 'SEEN_KEY', 'roomMsgs', 'unreadCount', 'newestAt', 'leadUnread', 'projectTree'], {
    PROJ: 'alpha', DEMO: false, HOME: false, OLD_OWNER: 'x-old',
    ui: { open: new Set(), shut: new Set(), route: ['activity'], memHas },
    S: () => state, fresh: () => fresh, setupSession: () => null, openTalks: () => talks,
    majors: () => releases, patchesOf: () => [], planned: () => [], ver: (v) => v.split('.').map(Number), roadmapBar: () => '',
    releaseNodes: (r) => `<div class="rel" data-r="${r.id}"></div>`, threadTree: () => '<div class="threads"></div>',
    isMe: (w) => w === 'owner', ICON: new Proxy({}, { get: () => '<svg></svg>' }), WAND: '<svg></svg>', FOLDER: '<svg></svg>',
    chev: () => '', PERSONAS: ['lead', 'product-owner', 'task-manager', 'developer', 'qaqc'], avatar: () => '', pname: (p) => p,
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) }, store,
  });
  return g;
}
const rowsOf = (html) => [...html.matchAll(/<span class="lbl">([^<]+)<\/span>/g)].map((m) => m[1]);

test('N1: Lead room, R&D, Releases, then Knowledge, Activity, Settings; no engine pill, no Pause button, no orch Settings row', () => {
  const html = treeVm().projectTree();
  assert.deepEqual(rowsOf(html), ['Lead room', 'R&amp;D', 'Releases', 'No release yet', 'Knowledge', 'Activity', 'Settings']);
  assert.doesNotMatch(html, /id="engine"|startBtn|Pause|data-engine/);
  assert.doesNotMatch(html, /href="\/#\/settings"/, 'the orch Settings link is the last line of project Settings, not a row');
  assert.match(html, /<a href="#\/k\/">/, 'Knowledge opens the Product Knowledge index');
  assert.match(html, /href="#\/settings"/);
});

test('M262: the Memory group shows just above the bottom rows once a persona has a memory file, closed', () => {
  const html = treeVm({ memHas: true }).projectTree();
  assert.deepEqual(rowsOf(html).slice(0, 6), ['Lead room', 'R&amp;D', 'Releases', 'No release yet', 'Memory', 'lead']);
  assert.ok(html.indexOf('>Memory<') < html.indexOf('>Knowledge<'));
  assert.match(html, /<div class="grp sec-head" data-key="g:sec:memory">[\s\S]*?<div class="gb" inert>/, 'closed by default');
  assert.doesNotMatch(treeVm({ memHas: false }).projectTree(), />Memory</);
});

test('M262: before setup the first row is the Setup Agent, not the Lead room', () => {
  const rows = rowsOf(treeVm({ fresh: true }).projectTree());
  assert.equal(rows[0], 'Setup Agent');
  assert.ok(!rows.includes('Lead room'));
});

test('M262: the Lead room unread chip: 0 on a first visit, then messages from anyone but the owner newer than the newest seen', () => {
  const at = (m) => new Date(Date.UTC(2026, 11, 25, 17, m)).toISOString();
  const chat = [{ from: 'lead', at: at(1) }, { from: 'owner', at: at(2) }, { from: 'product-owner', at: at(3) }, { from: 'lead', kind: 'join', at: at(4) }, { from: 'qaqc', at: at(5) }];
  const first = treeVm({ chat });
  assert.doesNotMatch(first.projectTree(), /class="cnt"/, 'a first visit counts 0');
  assert.equal(first.store.get('orch.seen.alpha'), at(5), 'and keeps the newest as seen');
  const later = treeVm({ chat, seen: at(1) });
  assert.match(later.projectTree(), /<span class="cnt" title="2 unread">2<\/span>/, 'owner and join lines are not counted');
  assert.equal(later.unreadCount([], null), 0);
  const many = Array.from({ length: 120 }, (_, i) => ({ from: 'lead', at: new Date(Date.UTC(2026, 11, 25, 18, 0, i)).toISOString() }));
  assert.match(treeVm({ chat: many, seen: at(1) }).projectTree(), />99\+<\/span>/);
  const open = treeVm({ chat, seen: at(1) });
  open.ui.route = ['chat'];
  assert.doesNotMatch(open.projectTree(), /class="cnt"/, 'opening the room sets it to 0');
  assert.equal(open.store.get('orch.seen.alpha'), at(5));
});

test('M262: the warn mark stays on the Lead room row while an agent asks; no open-question count on it', () => {
  const html = treeVm({ talks: [{ asks_at: '2026-12-25T17:00:00Z' }] }).projectTree();
  const lead = html.slice(0, html.indexOf('R&amp;D'));
  assert.match(lead, /class="warn"/);
  assert.doesNotMatch(lead, /class="cnt/);
});

test('N1: the R&D group counts waiting R&D messages in amber; Settings shows a dot while paused', () => {
  const html = treeVm({ leadMessages: [{ status: 'waiting', thread: 'S1' }, { status: 'waiting', thread: 'S2' }, { status: 'sent' }], paused: true }).projectTree();
  assert.match(html, /<span class="cnt hot" title="2 R&amp;D messages wait for you">2<\/span>/);
  assert.match(html, /class="pdot" title="The engine is paused"/);
});

test('N2: DEPLOY: done/total, a row per operation with its state; "0/0" and "No operations planned"; closed before deploy', () => {
  const g = treeVm();
  const r = { id: '1.2.0', stage: 'build', ops: [{ id: 'O1', title: 'Tell the owner', status: 'done' }, { id: 'O2', title: 'Restart', status: 'running' }] };
  const html = g.deployGroup(r, 1);
  assert.match(html, /<span class="lbl">DEPLOY<\/span>/);
  assert.match(html, /<span class="n">1\/2<\/span>/);
  assert.match(html, /href="#\/r\/1\.2\.0\/deploy\/O1" title="O1 Tell the owner"><span class="lbl"><span class="tid">O1<\/span>Tell the owner<\/span>/);
  assert.match(html, /data-s="done">done</);
  assert.match(html, /data-s="todo">todo</, 'before the deploy stage a running op says todo');
  assert.match(html, /class="gb" inert/, 'closed before the deploy stage');
  const dep = g.deployGroup({ ...r, stage: 'deploy' }, 1);
  assert.match(dep, /data-s="doing">running</);
  assert.doesNotMatch(dep, /class="gb" inert/, 'open at the deploy stage');
  const none = g.deployGroup({ id: '1.2.0', stage: 'build', ops: [] }, 1);
  assert.match(none, /<span class="n">0\/0<\/span>/);
  assert.match(none, /No operations planned/);
});

// ── N5: Settings > Engine ──
test('N5: the engine state line, the button and its offline and pausing states', () => {
  const g = lift(['NEEDS', 'engineLine', 'engineButton']);
  assert.equal(g.engineLine({ running: 2 }), 'Running · 2 agents');
  assert.equal(g.engineLine({ running: 1 }), 'Running · 1 agent');
  assert.equal(g.engineLine({ running: 0 }), 'Running · no agent working');
  assert.equal(g.engineLine({ paused: true }), 'Paused');
  assert.equal(g.engineLine({ enabled: false }), 'Off');
  assert.equal(g.engineLine({ setup: true, paused: true }), 'Setting up');
  assert.equal(text(g.engineButton({ running: 1 })), 'Pause engine');
  assert.equal(text(g.engineButton({ paused: true })), 'Start engine');
  assert.equal(text(g.engineButton({ enabled: false })), 'Start engine');
  const p = g.engineButton({ running: 1 }, { pausing: true });
  assert.equal(text(p), 'Pausing...');
  assert.match(p, /disabled/);
  const off = g.engineButton({ paused: true }, { offline: true });
  assert.match(off, /disabled title="Needs orch to be running"/);
  assert.match(off, /<span class="needs">Needs orch to be running<\/span>/);
});

test('N5: no agent running says so; the project form opens with the Engine and ends with the orch Settings link', () => {
  const g = lift(['esc', 'NEEDS', 'engineLine', 'engineButton', 'engineSection', 'ORCH_WIDE', 'orchWideLine'], {
    ui: { offline: false, pausing: 0 }, S: () => ({ agents: [] }), ownCounts: () => ({ running: 0, paused: true }), engineAgent: () => '',
  });
  const html = g.engineSection();
  assert.match(html, /<h3 class="h tight">Engine<\/h3><span class="estate" id="estate">Paused<\/span>/);
  assert.match(html, /No agent is running\./);
  assert.match(g.orchWideLine(), /<a href="\/#\/settings">open orch Settings<\/a>/);
  const form = pick('projectForm');
  assert.ok(form.indexOf('engineSection()') > -1 && form.indexOf('engineSection()') < form.indexOf('orchWideLine()'), 'Engine first, the orch link last');
});

// ── N6: home's project list ──
test('N6: home lists Starred, a divider Others, then the rest, each card with its badge; archived below', () => {
  const g = lift(['esc', 'cap99', 'agentsWord', 'badgeState', 'homeCounts', 'waitLine', 'projectState', 'projectsView'], {
    crumbs: () => {}, ui: { offline: false }, PLUS: '+', stageChip: (s) => s, usd: (n) => `$${n}`,
    logoBadge: (p, cls, st) => `<span class="lgw" data-b="${st ? st.s : ''}"></span>`,
    data: { projects: [{ id: 'alpha', name: 'Alpha', starred: true, enabled: true, waiting: 1, lead_waiting: 1 }, { id: 'beta', name: 'Beta', enabled: true, paused: true }, { id: 'gamma', name: 'Gamma', enabled: true, archived: true }] },
  });
  const html = g.projectsView();
  const order = [...html.matchAll(/<h2 class="plabel">Starred|<div class="pdiv"><span>Others|<h3 class="ell">(\w+)|<h2 class="sub2">Archived/g)].map((m) => m[1] ?? m[0].replace(/<[^>]+>/g, ''));
  assert.deepEqual(order, ['Starred', 'Alpha', 'Others', 'Beta', 'Archived', 'Gamma']);
  assert.match(html, /data-b="wait"/);
  assert.match(html, /data-b="paused"/);
  assert.match(html, /1 R&amp;D message waits/);
  assert.equal(g.waitLine({ waiting: 3, lead_waiting: 3 }), '3 R&amp;D messages wait');
  assert.equal(g.waitLine({ waiting: 3, lead_waiting: 1 }), '3 waiting for you');
  assert.equal(g.waitLine({ asks: 2 }), '2 waiting for you', 'an older lib/ sends asks');
});

// ── C5: the form card ──
function formVm() {
  return lift(['esc', 'hhmm', 'clock', 'warn', 'refusalText', 'obId', 'obReason', 'obBad', 'obState', 'formOf', 'OTHER_MAX', 'qHead', 'sendLabel', 'qForm', 'qLocked', 'qAnswered', 'qWithdrawn', 'ANSWER_TOAST', 'answerToast'], {
    DEMO: false, ui: { sentAns: {} }, pname: (p) => ({ 'product-owner': 'Product owner' })[p] ?? p, mediaFrame: () => '', mediaUrl: (x) => x,
  });
}
const Q = { id: 'Q1', from: 'product-owner', text: 'Pick the look', form: [
  { id: 'a', q: 'Colours', options: ['Refined dark', 'Warm'], recommended: 0, why: 'Sets every colour.' },
  { id: 'b', q: 'Side space', options: ['Rail', 'Wide'], recommended: 1 },
  { id: 'c', q: 'Motion', options: ['Calm', 'None'], recommended: 0 },
] };
const T = (h, m) => new Date(2026, 11, 25, h, m).toISOString();

test('C5 Open: nothing picked, the recommended option outlined, "Answer 3 more" disabled, Other... up to 300 characters', () => {
  const html = formVm().qForm(Q);
  assert.doesNotMatch(html, /class="qopt[^"]* on"/, 'nothing picked on open');
  assert.doesNotMatch(html, /aria-checked="true"/);
  assert.equal((html.match(/class="qopt rec"/g) ?? []).length, 3);
  assert.match(html, /data-text="Refined dark">Refined dark<em>Recommended<\/em>/);
  assert.match(html, /<button class="btn primary" data-submit="Q1" disabled>Answer 3 more<\/button>/);
  assert.equal((html.match(/>Other\.\.\.</g) ?? []).length, 3);
  assert.match(html, /<input class="qother" id="oth-Q1-a" data-other="Q1" maxlength="300"/);
  assert.match(html, /placeholder="Add a note \(optional\)"/);
  assert.match(html, /0 of 3 answered/);
});

test('C5: the send label counts down to Send answers', () => {
  const g = formVm();
  assert.equal(g.sendLabel(0, 3), 'Answer 3 more');
  assert.equal(g.sendLabel(2, 3), 'Answer 1 more');
  assert.equal(g.sendLabel(3, 3), 'Send answers');
});

test('C5 Waiting to send, Sending and Not delivered: the picks stay, locked', () => {
  const g = formVm();
  const ob = { cid: 'c-1', status: 'waiting', args: { answers: { a: 'Warm', b: 'Rail', c: 'my own words' }, note: 'hi' } };
  const wait = g.qForm(Q, 'Send answers', ob);
  assert.match(wait, /Answer waiting to send/);
  assert.match(wait, /class="qopt on" role="radio" aria-checked="true" disabled>Warm</);
  assert.match(wait, /class="qother lockedv">my own words</);
  assert.match(wait, /3 of 3 answered/);
  g.ui.sentAns.Q1 = ob;
  assert.match(g.qForm(Q, 'Send answers', ob), /Sending\.\.\./);
  const bad = g.qForm(Q, 'Send answers', { ...ob, status: 'not-delivered', reason: 'the form settled at 17:40', reason_at: T(9, 5) });
  assert.match(bad, /Not delivered: the form settled at 09:05/);
  assert.match(bad, />Discard</);
});

test('C5 Sent, Went on with the recommended answers, Withdrawn', () => {
  const g = formVm();
  const sent = g.qAnswered({ ...Q, answers: { a: 'Warm', b: 'Rail', c: 'Calm' }, answered_at: T(17, 42) });
  assert.match(sent, /Sent 17:42/);
  assert.doesNotMatch(sent, /Change answers/);
  const def = g.qAnswered({ ...Q, defaulted: true, answers: { a: 'Refined dark', b: 'Wide', c: 'Calm' }, answered_at: T(17, 42) });
  assert.match(def, /No answer in 20 min: went on with the recommended answers at 17:42/);
  assert.match(def, /data-qchange="Q1">Change answers</);
  const changed = g.qAnswered({ ...Q, defaulted: true, answers: {}, changed: { answers: { a: 'Warm' }, at: T(18, 1) }, answered_at: T(17, 42) });
  assert.match(changed, /Sent 18:01/);
  assert.doesNotMatch(changed, /Change answers/);
  assert.match(g.qWithdrawn({ ...Q, withdrawn_at: T(8, 3) }), /Withdrawn by product owner at 08:03/);
});

test('X6: the answer toast says sent only once the engine confirmed it', () => {
  const g = formVm();
  assert.equal(g.answerToast('sent'), 'Answers sent; the agent carries on.');
  assert.equal(g.answerToast('waiting'), 'Answers waiting to send');
  assert.equal(g.answerToast(undefined), 'Answers waiting to send');
  assert.equal(g.answerToast({ error: 'question settled' }), 'Not delivered: question settled');
});

// ── X8: the empty Lead room names the next release ──
test('X8: the next version: <major>.0.0 with no release, else the next minor of the last one', () => {
  const g = lift(['ver', 'nextVersion', 'emptyRoomLine']);
  assert.equal(g.nextVersion(1, []), '1.0.0');
  assert.equal(g.nextVersion(5, []), '5.0.0');
  assert.equal(g.nextVersion(undefined, undefined), '1.0.0');
  assert.equal(g.nextVersion(1, [{ id: '1.0.0' }, { id: '1.1.0' }, { id: '1.1.1' }, { id: '1.0.3' }]), '1.2.0');
  assert.equal(g.nextVersion(1, [{ id: '1.9.0' }, { id: '1.10.0' }]), '1.11.0', 'numbers, not text');
  assert.equal(g.emptyRoomLine('1.0.0'), 'Nothing here yet. Write what you want; release 1.0.0 starts from it.');
  assert.doesNotMatch(pick('chatEmpty'), /5\.0\.0/);
});

// ── M262: Knowledge opens its index ──
test('M262: Knowledge opens knowledge/index.html, or says there is none yet', () => {
  const g = lift(['knowledgeIndex']);
  assert.equal(g.knowledgeIndex(['knowledge/a.html', 'knowledge/releases/1.0.0/index.html', 'knowledge/index.html']), 'knowledge/index.html');
  assert.equal(g.knowledgeIndex(['knowledge/a.html']), null);
  assert.equal(g.knowledgeIndex([]), null);
  assert.match(APP, /No Product Knowledge yet/);
});

// Review of T1 (1.2.0): the first messages of an empty room count, and a refusal in the answer toast reads in the
// browser's own clock (X7).
test('M262: a first visit to an empty Lead room stores a mark, so its first messages count as unread', () => {
  const g = treeVm({ chat: [] });
  g.projectTree();
  assert.equal(g.store.get('orch.seen.alpha'), new Date(0).toISOString());
  g.S().chat.push({ from: 'lead', at: '2026-12-25T17:00:00.000Z' });
  assert.match(g.projectTree(), /<span class="cnt" title="1 unread">1<\/span>/);
});

test('X7: the answer toast puts the time a refusal names in the browser clock', () => {
  const g = formVm();
  assert.equal(g.answerToast({ error: 'settled at 12:33', at: T(18, 3) }), 'Not delivered: settled at 18:03');
});
