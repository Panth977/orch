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
  const g = lift(['esc', 'warn', 'href', 'cap99', 'isOpen', 'CHEV', 'group', 'node', 'sel', 'ic', 'OP_CHIP', 'opState', 'deployGroup', 'leadMsgs', 'leadWaiting', 'SEEN_KEY', 'roomMsgs', 'unreadCount', 'newestAt', 'leadUnread', 'RELKEY', 'keyStage', 'relForget', 'relOpen', 'minorsOf', 'minorNodes', 'projectTree'], {
    PROJ: 'alpha', DEMO: false, HOME: false, OLD_OWNER: 'x-old',
    ui: { open: new Set(), shut: new Set(), route: ['activity'], memHas, relStage: {} }, saveGroups: () => {},
    IN_FLIGHT: ['planning', 'tasking', 'build', 'qaqc', 'deploy', 'knowledge'], stageChip: (st) => `<span class="chip st">${st}</span>`,
    S: () => state, fresh: () => fresh, setupSession: () => null, openTalks: () => talks,
    majors: () => releases, patchesOf: () => [], planned: () => [], ver: (v) => v.split('.').map(Number),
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
  const g = lift(['esc', 'NEEDS', 'engineLine', 'engineButton', 'running', 'engineSection', 'ORCH_WIDE', 'orchWideLine'], {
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
  return lift(['esc', 'NOFILL', 'hhmm', 'clock', 'warn', 'refusalText', 'obId', 'obReason', 'obBad', 'obState', 'formOf', 'OTHER_MAX', 'qHead', 'sendLabel', 'qForm', 'ansWaits', 'qLocked', 'qAnswered', 'withdrawnText', 'qWithdrawn', 'ANSWER_TOAST', 'answerToast'], {
    DEMO: false, ui: { sentAns: {}, offline: false }, pname: (p) => ({ 'product-owner': 'Product owner' })[p] ?? p, qVideo: () => '', mediaUrl: (x) => x, // 1.2.4 K6: the form's video is a chip (test/video-chip.test.mjs), no frame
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
  g.ui.offline = true; // 1.2.1 B2: the waiting text only offline (or once the engine did not answer in time)
  const wait = g.qForm(Q, 'Send answers', ob);
  assert.match(wait, /Answer waiting to send/);
  assert.match(wait, /class="qopt on" role="radio" aria-checked="true" disabled>Warm</);
  assert.match(wait, /class="qother lockedv">my own words</);
  assert.match(wait, /3 of 3 answered/);
  g.ui.offline = false;
  assert.match(g.qForm(Q, 'Send answers', { ...ob, at: new Date().toISOString() }), /Sending\.\.\./, 'online and in flight');
  assert.match(g.qForm(Q, 'Send answers', { ...ob, at: new Date(Date.now() - 4000).toISOString() }), /Answer waiting to send/, 'online, not taken within 3 s');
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
  assert.match(g.qWithdrawn({ ...Q, withdrawn_at: T(8, 3) }), /Withdrawn by the product owner at 08:03/);
});

test('X6: the answer toast says sent only once the engine confirmed it', () => {
  const g = formVm();
  assert.equal(g.answerToast('sent'), 'Answers sent; the agent carries on.');
  assert.equal(g.answerToast('waiting'), 'Answers waiting to send');
  assert.equal(g.answerToast(undefined), 'Answers waiting to send');
  assert.equal(g.answerToast({ error: 'question settled' }), 'Not delivered: question settled');
});

// ── X8: the empty Lead room names the next release ──
test('X8, D6, M3: the next version: <major>.0.0 with none of that major, else the next minor of that major', () => {
  const g = lift(['ver', 'nextVersion', 'emptyRoomLine']);
  // 1.4.0: the project's major wins over the releases; dropped numbers are never used again; --from counts
  assert.equal(g.nextVersion(2, [{ id: '1.0.0' }, { id: '1.0.1' }, { id: '1.1.0' }]), '2.0.0', 'major 2 with only 1.x releases');
  assert.equal(g.nextVersion(1, [{ id: '1.0.3', stage: 'achieved' }, { id: '1.1.0', stage: 'dropped' }]), '1.2.0', 'D6: a dropped 1.1.0 is skipped');
  assert.equal(g.nextVersion(2, [{ id: '1.3.3' }, { id: '2.0.0', stage: 'dropped' }]), '2.1.0', 'M3: 2.0.0 dropped right after');
  assert.equal(g.nextVersion(1, [{ id: '0.15.0' }], '0.14.3'), '1.0.0', 'M3: set up --from 0.14.3, then major 1');
  assert.equal(g.nextVersion(0, [], '0.4.0'), '0.5.0', 'the set-up version of the same major counts');
  assert.equal(g.nextVersion(null, [{ id: '2.3.0' }, { id: '1.9.0' }]), '2.4.0', 'no major given: the releases\' highest');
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

// ── 1.2.1 C1, C2, C7, D2, D6: the scales and the motion rules, over every rule of web/app.css and web/leadmsg.css ──
const LEADCSS = fs.readFileSync(path.join(WEB, 'leadmsg.css'), 'utf8');
const SHEETS = [['app.css', CSS], ['leadmsg.css', LEADCSS]];
const uncomment = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
/** Every innermost rule of a sheet (the rules inside @media too) as its selector and its declarations. */
const rulesOf = (css) => [...uncomment(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
  sel: m[1].trim(),
  decls: m[2].split(';').map((d) => d.trim()).filter(Boolean).map((d) => [d.slice(0, d.indexOf(':')).trim(), d.slice(d.indexOf(':') + 1).trim()]),
}));
/** A list split at its top-level commas (not the ones inside brackets). */
const commas = (s) => { const out = ['']; let depth = 0; for (const c of s) { if (c === '(') depth++; if (c === ')') depth--; if (c === ',' && !depth) out.push(''); else out[out.length - 1] += c; } return out.map((x) => x.trim()); };
const EXEMPT = CSS.match(/^\/\* Type scale 12\/13\/14\/16\/20 px\. Exempt from it \(icon glyph or logo\/avatar initial only\): ([^*]+?) \*\//)?.[1].split(', ') ?? null;

test('C1: every font size in app.css and leadmsg.css is 12, 13, 14, 16 or 20 px, but the exempt boxes the top comment lists', () => {
  assert.deepEqual(EXEMPT, ['.plogo.sm', '.plogo.lg', '.swrow .plogo.sm'], 'the first comment of app.css lists the exempt selectors');
  const off = [];
  for (const [f, css] of SHEETS) for (const r of rulesOf(css)) {
    if (f === 'app.css' && commas(r.sel).every((s) => EXEMPT.includes(s))) continue;
    for (const [p, v] of r.decls) {
      if (p === 'font-size' && !/^(12|13|14|16|20)px$|^inherit$/.test(v)) off.push(`${f} ${r.sel} { ${p}: ${v} }`);
      if (p === 'font' && v !== 'inherit') {
        const size = v.match(/(?:^|\s)(\d*\.?\d+)(px|em|rem|%)\b/);
        if (!size || !/^(12|13|14|16|20)px$/.test(size[1] + size[2])) off.push(`${f} ${r.sel} { ${p}: ${v} }`);
      }
    }
  }
  assert.deepEqual(off, []);
  // the titles of 1.2.1 C3 and the roles of C1
  assert.match(CSS, /^h2 \{ font-size: 20px;/m);
  assert.match(CSS, /^\.day \{[^}]*font: 600 12px/m);
  assert.match(CSS, /^\.chip \{[^}]*font: 600 12px/m);
  assert.match(CSS, /^\.smi \{[^}]*font-size: 14px/m); // 1.3.0: the Send menu entries took the To picker's place
});

test('C2: every border radius is 0, 6 px, 10 px, 14 px or 50%; --r, --r-sm and --r-lg are 10, 6 and 14 px', () => {
  const root = CSS.match(/^:root \{[\s\S]*?\n\}/m)[0];
  for (const t of ['--r: 10px;', '--r-sm: 6px;', '--r-lg: 14px;']) assert.ok(root.includes(t), t);
  const token = { 'var(--r)': '10px', 'var(--r-sm)': '6px', 'var(--r-lg)': '14px' };
  const off = [];
  for (const [f, css] of SHEETS) for (const r of rulesOf(css)) for (const [p, v] of r.decls) {
    if (!/^border(-(top|bottom)-(left|right))?-radius$/.test(p) || v === 'inherit') continue;
    for (const part of v.replace(/var\([^)]*\)/g, (t) => token[t] ?? t).split(/[\s/]+/)) if (!['0', '6px', '10px', '14px', '50%'].includes(part)) off.push(`${f} ${r.sel} { ${p}: ${v} }`);
  }
  assert.deepEqual(off, []);
  assert.match(CSS, /^\.node \{[^}]*border-radius: 6px/m);
  assert.match(CSS, /^\.tile \{[^}]*border-radius: 10px/m);
  assert.match(CSS, /^\.tcard \{[^}]*border-radius: 10px/m);
  assert.match(CSS, /^\.smi \{[^}]*border-radius: 6px/m);
});

test('C7: transitions move only transform and opacity (and colours in 120 to 150 ms); keyframes only transform and opacity', () => {
  const ms = { 'var(--t-hover)': 120, 'var(--t-pick)': 150, 'var(--t-fade)': 150 };
  const colour = ['background-color', 'border-color', 'color', 'outline-color'];
  const off = [];
  for (const [f, css] of SHEETS) {
    for (const r of rulesOf(css)) for (const [p, v] of r.decls) {
      if (p !== 'transition' && p !== 'transition-property') continue;
      for (const part of commas(v)) {
        const [prop, time] = part.split(/\s+/);
        // visibility only flips at the end of a sheet's slide; grid-template-rows is the group's open and close
        if (!['transform', 'opacity', 'visibility', 'grid-template-rows', 'none', ...colour].includes(prop)) off.push(`${f} ${r.sel}: ${part}`);
        if (colour.includes(prop)) {
          const t = ms[time] ?? (/^(\d*\.?\d+)(ms|s)$/.test(time ?? '') ? parseFloat(time) * (time.endsWith('ms') ? 1 : 1000) : NaN);
          if (!(t >= 120 && t <= 150)) off.push(`${f} ${r.sel}: ${part} (a colour moves in 120 to 150 ms)`);
        }
      }
    }
    for (const k of uncomment(css).matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)) {
      for (const r of rulesOf(k[2])) for (const [p] of r.decls) if (!['transform', 'opacity'].includes(p)) off.push(`${f} @keyframes ${k[1]} ${r.sel}: ${p}`);
    }
  }
  assert.deepEqual(off, []);
  assert.doesNotMatch(uncomment(CSS + LEADCSS), /transition:[^;}]*\b(width|box-shadow|filter|all)\b/);
  // the R&D todo bar grows by scaleX, the live dot and the glow pulse a layer of their own
  assert.match(CSS, /^\.tdtrack i \{[^}]*width: 100%;[^}]*transform-origin: left center; transition: transform \.3s; \}/m);
  assert.match(CSS, /^\.dot\.live::after \{[^}]*animation: pulse 2s infinite; \}/m);
  assert.match(CSS, /^\.step\[data-state="now"\]::after \{[^}]*animation: glow 2s infinite; \}/m);
});

test('D2: no field rule drops the focus ring; the 2 px --accent ring on :focus-visible covers inputs, textareas, selects and checkboxes', () => {
  const field = /\b(input|textarea|select)\b|\[type=|\.lm-field|\.qother|\.qnote|\.tname|\.attname/;
  const off = [];
  for (const [f, css] of SHEETS) for (const r of rulesOf(css)) for (const [p, v] of r.decls) {
    if (!field.test(r.sel)) continue;
    if (p === 'outline' && /^(none|0)$/.test(v)) off.push(`${f} ${r.sel} { outline: ${v} }`);
    if (p === 'outline' && /:focus/.test(r.sel) && v !== '2px solid var(--accent)') off.push(`${f} ${r.sel} { outline: ${v} }`);
  }
  assert.deepEqual(off, []);
  const ring = rulesOf(CSS).find((r) => ['input:focus-visible', 'textarea:focus-visible', 'select:focus-visible', '[type=checkbox]:focus-visible'].every((s) => commas(r.sel).includes(s)));
  assert.ok(ring, 'one rule rings every field');
  assert.deepEqual(ring.decls, [['outline', '2px solid var(--accent)'], ['outline-offset', '2px']]);
});

test('D6: 820 px is desktop: max-width 819.98px and min-width 820px, never 819, 820 or 821 the other way', () => {
  for (const [f, css] of SHEETS) {
    assert.doesNotMatch(css, /max-width: *(819|820)px|min-width: *(821|819\.98)px/, f);
  }
  assert.match(CSS, /@media \(max-width: 819\.98px\)/);
  assert.match(CSS, /@media \(min-width: 820px\)/);
  assert.match(LEADCSS, /@media \(max-width: 819\.98px\)/);
});

test('1.2.1 C3, C4, B4, D1, D4, D5: the first line shows on a phone, rows hover to --raised, the withdrawn card is muted by colour', () => {
  assert.doesNotMatch(CSS, /\.rtitle > span\.faint \{ display: none; \}/, 'C3: the Lead room keeps its first line at 390 px');
  assert.match(CSS, /^\.node:hover \{ background: var\(--raised\); \}/m, 'C4');
  assert.match(CSS, /^\.swrow:hover, \.swrow:focus-visible \{ background: var\(--raised\); \}/m, 'C4');
  // D3: the grey chips and the owner's bubble take lighter inks (the ratios are in the comments of app.css)
  assert.match(CSS, /\.chip\.vd:not\(\[data-v="pass"\], \[data-v="fail"\]\) \{ color: color-mix\(in srgb, var\(--queued\) 60%, var\(--text\)\); \}/, 'D3');
  assert.match(CSS, /^\.bub\.me \.bm, \.bub\.me \.outcome \{ color: color-mix\(in srgb, var\(--muted\) 70%, var\(--text\)\); \}/m, 'D3');
  assert.match(CSS, /^\.bub\.me \.tag\[data-k="bug"\] \{ --c: color-mix\(in srgb, var\(--bad\) 70%, var\(--text\)\); \}/m, 'D3');
  assert.match(CSS, /^\.bub\.gone \.bb \{ padding: 6px 12px; color: var\(--muted\); \}/m, 'B4: no opacity on the text');
  const phone = [...CSS.matchAll(/@media \(max-width: 819\.98px\) \{([\s\S]*?)\n\}/g)].map((m) => m[1]).join('\n');
  assert.match(phone, /\.tw, \.tw-sp \{ width: 44px; min-height: 44px; \}/, 'D1');
  assert.match(phone, /\.crumbbar \.crumbs a \{ min-width: 44px; min-height: 44px;/, 'D1');
  assert.match(phone, /\.seg > \* \{ min-width: 44px;/, 'D1');
  assert.match(CSS, /^\.logorow \{ flex-wrap: wrap;/m, 'D4');
  assert.doesNotMatch(CSS, /\.side \.trow:not\(:hover\):not\(\.on\) \.tacts \{[^}]*position: absolute/, 'D5: the star stays in the row');
  assert.match(CSS, /\.tacts:has\(\.tb\.on\) \.tb:not\(\.on\) \{ display: none; \}/, 'D5');
});

// ── 1.3.0 X1-X3 (knowledge/releases/1.3.0/releases-and-boxes.html) ──
test('X1: the checkbox tick is a mask over var(--accent-ink); no URL-encoded colour in any web/ stylesheet', () => {
  for (const f of fs.readdirSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web')).filter((x) => x.endsWith('.css'))) {
    assert.doesNotMatch(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web', f), 'utf8'), /%23/, f);
  }
  assert.match(CSS, /\.fl\.chk:has\(input\[type=checkbox\]:checked\)::before \{[^}]*background: var\(--accent-ink\); -webkit-mask: url\("data:image\/svg\+xml,[^"]*stroke='black'/);
});

test('X2: under 820 px the closed drawer is inert; open it is not; on a wide screen it never is', () => {
  const run = (phone, cls) => {
    const sb = { inert: false };
    const mb = { attrs: {}, getAttribute(k) { return this.attrs[k] ?? null; }, setAttribute(k, v) { this.attrs[k] = v; } };
    const g = lift(['drawerInert'], { PHONE: { matches: phone }, document: { body: { classList: { contains: (c) => cls.includes(c) } } }, $: (s) => (s === '#sidebar' ? sb : s === '#menuBtn' ? mb : null) });
    g.drawerInert();
    return [sb.inert, mb.attrs['aria-expanded']];
  };
  assert.deepEqual(run(true, []), [true, 'false'], 'phone, closed: no Tab stop in it');
  assert.deepEqual(run(true, ['side-open']), [false, 'true']);
  assert.deepEqual(run(false, []), [false, 'true']);
  assert.deepEqual(run(false, ['side-closed']), [false, 'false']);
  // Escape closes the open drawer and puts the focus back on the menu button
  assert.match(APP, /if \(e\.key !== 'Escape' \|\| !PHONE\.matches \|\| !document\.body\.classList\.contains\('side-open'\) \|\| ui\.swOpen\) return;\n  document\.body\.classList\.remove\('side-open'\);\n  drawerInert\(\);\n  \$\('#menuBtn'\)\?\.focus\(\);/);
});

test('X3: the sidebar heads (Releases, Memory) and home Settings help lines are 13 px', () => {
  assert.match(CSS, /^\.grp\.sec-head > \.gh > \.gname \{ font: 600 13px var\(--sans\);/m);
  const SET = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web', 'settings.js'), 'utf8');
  assert.match(SET, /^\.oset \.ofl small \{ grid-column: 2; color: var\(--text3\); font-size: 13px; \}/m);
});
