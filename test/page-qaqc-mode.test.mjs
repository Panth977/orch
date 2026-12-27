// 1.7.0 P1-P6 (knowledge/releases/1.7.0/page-and-briefs.html): Settings > QAQC, the mode chip and Change dialog, the
// sidebar per mode with the TEST group and #/r/<v>/test, the stopped banner, the old engine (no qaqcModes), offline,
// agent mark off and the amber count. No browser runs in `npm test`: the page code is read out of web/app.js by name
// and run in a vm with a small nested DOM stand-in, as test/page-drop.test.mjs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const APP = fs.readFileSync(path.join(WEB, 'app.js'), 'utf8');
const CSS = fs.readFileSync(path.join(WEB, 'app.css'), 'utf8');

function pick(name) {
  const f = APP.match(new RegExp(`^(?:async )?function ${name}\\(`, 'm'));
  if (f) return APP.slice(f.index, APP.indexOf('\n}\n', f.index) + 2);
  const c = APP.match(new RegExp(`^const ${name} = .*;(?: \\/\\/.*)?$`, 'm'));
  if (c) return c[0];
  throw new Error(`no ${name} in web/app.js`);
}
/** A top-level listener of web/app.js, from the line that starts it to its end. */
function listener(start) {
  const i = APP.indexOf(start);
  if (i < 0) throw new Error(`no listener ${start}`);
  const line = APP.slice(i, APP.indexOf('\n', i));
  if (/\);(?: \/\/.*)?$/.test(line)) return line;
  return APP.slice(i, APP.indexOf('\n});\n', i) + 5);
}
const text = (html) => html.replace(/></g, '> <').replace(/<[^>]+>/g, '').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();

// ── a nested DOM stand-in: enough of elements, selectors and focus for the cards, the section and the dialog ──
const VOID = new Set(['input', 'br', 'img', 'hr']);
function dom() {
  const doc = { activeElement: null, listeners: [] };
  const el = (tag, attrs = {}) => {
    const e = {
      tagName: tag.toUpperCase(), attrs: { ...attrs }, children: [], parent: null, ownText: '', isConnected: true,
      classList: {
        get set() { return new Set(String(e.attrs.class ?? '').split(/\s+/).filter(Boolean)); },
        add(c) { const s = this.set; s.add(c); e.attrs.class = [...s].join(' '); },
        remove(c) { const s = this.set; s.delete(c); e.attrs.class = [...s].join(' '); },
        contains(c) { return this.set.has(c); },
        toggle(c, on) { if (on ?? !this.set.has(c)) this.add(c); else this.remove(c); },
      },
      getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
      setAttribute(k, v) { this.attrs[k] = String(v); },
      removeAttribute(k) { delete this.attrs[k]; },
      hasAttribute(k) { return k in this.attrs; },
      get id() { return this.attrs.id ?? ''; }, set id(v) { this.attrs.id = v; },
      get className() { return this.attrs.class ?? ''; }, set className(v) { this.attrs.class = v; },
      get title() { return this.attrs.title ?? ''; },
      get dataset() { return Object.fromEntries(Object.entries(this.attrs).filter(([k]) => k.startsWith('data-')).map(([k, v]) => [k.slice(5).replace(/-(\w)/g, (_, c) => c.toUpperCase()), v])); },
      get disabled() { return 'disabled' in this.attrs; }, set disabled(v) { if (v) this.attrs.disabled = ''; else delete this.attrs.disabled; },
      get selected() { return 'selected' in this.attrs; },
      get value() { if (this.tagName === 'SELECT' && this._value == null) return (this.querySelector('option[selected]') ?? this.querySelector('option'))?.attrs.value ?? ''; return this._value ?? this.attrs.value ?? ''; }, set value(v) { this._value = v; },
      get textContent() { return this.ownText + this.children.map((k) => k.textContent).join(''); },
      set textContent(v) { this.ownText = String(v); this.children = []; },
      focus() { doc.activeElement = this; },
      remove() { if (this.parent) this.parent.children = this.parent.children.filter((k) => k !== this); this.isConnected = false; },
      append(n) { n.parent = this; this.children.push(n); },
      after(n) { const p = this.parent; n.parent = p; p.children.splice(p.children.indexOf(this) + 1, 0, n); },
      closest(s) { let x = this; while (x) { if (matches(x, s)) return x; x = x.parent; } return null; },
      matches(s) { return matches(this, s); },
      all() { return this.children.flatMap((k) => [k, ...k.all()]); },
      querySelector(s) { return this.all().find((k) => matches(k, s)) ?? null; },
      querySelectorAll(s) { return this.all().filter((k) => matches(k, s)); },
      set innerHTML(html) { this.children = []; parse(html, this); },
    };
    return e;
  };
  function parse(html, root) {
    let cur = root;
    for (const m of html.matchAll(/<\/(\w+)>|<(\w+)((?:\s+[\w-]+(?:="[^"]*")?)*)\s*\/?>|([^<]+)/g)) {
      if (m[1]) { if (cur !== root) cur = cur.parent; continue; }
      if (m[4]) { const t = el('#text'); t.ownText = m[4].replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&').replace(/&quot;/g, '"'); t.all = () => []; cur.append(t); continue; }
      const at = Object.fromEntries([...m[3].matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map((x) => [x[1], (x[2] ?? '').replace(/&quot;/g, '"').replace(/&amp;/g, '&')]));
      const k = el(m[2], at);
      cur.append(k);
      if (!VOID.has(m[2])) cur = k;
    }
  }
  const one = (e, s) => {
    const m = s.match(/^(\w+)?((?:[#.][\w-]+)*)((?:\[[^\]]+\])*)$/);
    if (!m || e.tagName === '#TEXT') return false;
    if (m[1] && e.tagName !== m[1].toUpperCase()) return false;
    for (const p of m[2].match(/[#.][\w-]+/g) ?? []) if (p[0] === '#' ? e.id !== p.slice(1) : !e.classList.contains(p.slice(1))) return false;
    for (const [, k, v] of m[3].matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)) if (v === undefined ? !(k in e.attrs) : e.attrs[k] !== v) return false;
    return true;
  };
  const matches = (e, sel) => sel.split(',').some((s) => one(e, s.trim()));
  doc.el = el;
  doc.body = el('body');
  doc.root = el('main');
  doc.body.append(doc.root);
  doc.createElement = (t) => el(t);
  doc.getElementById = (id) => doc.body.querySelector(`#${id}`);
  doc.querySelector = (s) => doc.body.querySelector(s);
  doc.addEventListener = (type, fn) => doc.listeners.push({ type, fn });
  doc.fire = (type, e) => { for (const l of doc.listeners.filter((x) => x.type === type)) l.fn(e); };
  return doc;
}

const at = (h, m) => new Date(2026, 11, 28, h, m).toISOString();
function release(id, stage, extra = {}) {
  const p = Number(id.split('.')[2]);
  return { id, stage, title: `Title ${id}`, kind: p ? 'patch' : 'major', parent: p ? id.replace(/\d+$/, String(p - 1)) : null, tasks: [], qaqc: [], thread: [], doc: `knowledge/releases/${id}/index.html`, ...extra };
}
const NAMES = ['esc', 'hhmm', 'NEEDS', 'NOFILL', 'QMODES', 'QNAME', 'QASPECTS', 'RISKS', 'QMODE_RESTART', 'QMODE_MARK_OFF', 'RETRY_MARK_OFF', 'QNEEDS_TEST', 'QINTRO', 'QDESC',
  'qaqcOn', 'modeOf', 'aspectsOf', 'projQmode', 'projTest', 'riskWords', 'qmodeWho', 'qmodeChip', 'qmodeChipHtml', 'canChangeMode', 'qBlock', 'qmodeLocks', 'qmodeCards', 'qcardPick', 'qcardKey',
  'qformOf', 'qformChanges', 'qaqcSection', 'qformSync', 'qformErr', 'qaqcSave', 'qaqcFields', 'qaqcFormSettings', 'qaqcFormTyped',
  'qwhyRule', 'openQmode', 'qmodeTyped', 'qmodeSend', 'testState', 'testChip', 'testDur', 'testLine', 'testLogUrl', 'testGroup', 'stoppedBanner', 'retrySend', 'testView',
  'DROPPABLE', 'canDrop', 'SHORT', 'docHead', 'newCid', 'dlgOpen', 'dlgClose', 'dlgMsg', 'homeCounts', 'ownCounts', 'badgeState', 'cap99', 'agentsWord', 'releaseNodes'];

function page({ qaqcModes = true, offline = false, markOff = false, releaseDrop = true, releases = [release('1.8.0', 'planning')], settings = {}, needs } = {}) {
  const doc = dom();
  const calls = [];
  const toasts = [];
  const answers = [];
  const state = { releases, agents: [], questions: [], talks: [], chat: [], leadMessages: [], engine: {} };
  const ctx = {
    Date, Number, String, Set, Map, JSON, Math, Array, Object, RegExp, Promise,
    document: doc, window: doc, getComputedStyle: () => ({ opacity: '0' }), crypto: { randomUUID: (() => { let n = 0; return () => `cid-${++n}`; })() },
    setTimeout: () => 0, clearTimeout: () => {},
    data: { state, project: { id: 'alpha', name: 'Alpha', settings: { major: 1, ...settings } }, ...(qaqcModes ? { qaqcModes: true } : {}), ...(releaseDrop ? { releaseDrop: true } : {}), ...(markOff ? { markOff: true } : {}), ...(needs ? { needs } : {}) },
    ui: { offline, last: {}, dlg: null, inflight: null, open: new Set(), shut: new Set(), route: ['r', '1.8.0', 'doc'] },
    DEMO: false, HOME: false, PROJ: 'alpha', BASE: '/p/alpha',
    IN_FLIGHT: ['planning', 'tasking', 'build', 'qaqc', 'deploy', 'knowledge'],
    S: () => state, rel: (id) => state.releases.find((r) => r.id === id),
    $: (s) => doc.querySelector(s),
    toast: (t) => toasts.push(t), render: () => { ctx.renders = (ctx.renders ?? 0) + 1; },
    cmdStrict: (name, args) => { calls.push({ scope: 'project', name, args }); return answers.shift() ?? new Promise(() => {}); },
    homeStrict: (name, args) => { calls.push({ scope: 'home', name, args }); return answers.shift() ?? new Promise(() => {}); },
    // the sidebar parts releaseNodes uses: plain stand-ins that keep the label, the link and the chip
    href: (...p) => `#/${p.join('/')}`, sel: () => false, isOpen: (k, d = false) => d, relOpen: () => true, ver: (v) => v.split('.'),
    node: ({ to, label, right = '' }) => `<a class="node" href="${to}">${label}${right}</a>`,
    group: ({ key, label, right = '', body = '' }) => `<div class="grp" data-g="${key}"><span class="gl">${label}</span>${right}<div class="gb">${body}</div></div>`,
    deployGroup: (r) => `<div class="grp" data-g="deploy:${r.id}">DEPLOY</div>`,
    pagesFor: () => [], dirOf: (x) => x, pageName: (x) => x, agentsOf: () => [], openRemarks: () => [], waitsOn: () => '', count: () => '', warn: () => '',
    taskChip: (t) => `<i>${t.status}</i>`, verdictChip: () => '<i>todo</i>', statusChip: () => '<i>doing</i>', stageChip: (s) => `<i>${s}</i>`, ic: () => '',
    fileChips: (l) => l.map((f) => `<a class="ofc" href="${f.url}">${f.name}</a>`).join(''), empty: (t) => `<div class="empty">${t}</div>`, crumbs: () => '',
    needs: () => [{ id: 'Q1' }], leadWaiting: () => [], running: () => [], finishing: () => 0, fresh: () => false,
  };
  vm.createContext(ctx);
  vm.runInContext([...NAMES.map(pick),
    listener("window.addEventListener('keydown', (e) => qcardKey(e));"),
    listener("window.addEventListener('input', (e) => {\n  if (e.target.id === 'dlgQwhy')"),
    listener("window.addEventListener('click', (e) => {\n  const t = e.target.closest?.('[data-qcard]"),
    listener("document.addEventListener('click', (e) => {\n  const d = ui.dlg;").replace(/[\s\S]*?\n/, "document.addEventListener('click', (e) => {\n"),
    `this.f = { ${NAMES.filter((n) => /^[a-z]/.test(n)).join(', ')} };`].join('\n'), ctx);
  const draw = (html) => { doc.root.innerHTML = html; return doc.root; };
  return {
    ...ctx.f, ctx, doc, calls, toasts, state, draw,
    answer: (v) => answers.push(Promise.resolve(v)), refuse: (error) => answers.push(Promise.reject({ error })),
    click: (target) => doc.fire('click', { target }),
    type: (el, v) => { el.value = v; doc.fire('input', { target: el }); },
    key: (target, key) => { const e = { target, key, preventDefault() { this.prevented = true; } }; doc.fire('keydown', e); return e; },
  };
}
const tick = () => new Promise((r) => setImmediate(r));
const cards = (root) => root.querySelectorAll('[data-qcard]').map((c) => [c.dataset.qcard, c.getAttribute('aria-checked'), c.getAttribute('tabindex'), c.getAttribute('aria-disabled') === 'true']);

// ── P1 Settings > QAQC ──
test('P1 default: Normal chosen (absent = Normal), empty field with placeholder "npm test", Save disabled until a change', () => {
  const g = page();
  const sec = g.draw(g.qaqcSection());
  assert.match(text(g.qaqcSection()), /^QAQC How much checking a release gets\. A release that touches money, customer data, logins, tokens, the owner check or file routes is always Full\. Quick · one developer, the test command, no QAQC Needs a test command Normal · the team, one QAQC check: behaviour Full · the team, two QAQC checks: behaviour and security Test command Save$/);
  assert.deepEqual(cards(sec), [['quick', 'false', '-1', true], ['normal', 'true', '0', false], ['full', 'false', '-1', false]], 'one Tab stop: the chosen card');
  assert.equal(sec.querySelector('[role="radiogroup"]').getAttribute('aria-label'), 'QAQC mode');
  const f = sec.querySelector('#qf-test');
  assert.equal(f.getAttribute('placeholder'), 'npm test');
  assert.equal(sec.querySelector('[data-qsave]').getAttribute('aria-disabled'), 'true');
  // the stored mode and command are drawn
  const h = page({ settings: { qaqcMode: 'full', test: 'npm test' } });
  const s2 = h.draw(h.qaqcSection());
  assert.deepEqual(cards(s2).map((c) => c[1]), ['false', 'false', 'true']);
  assert.equal(s2.querySelector('#qf-test').value, 'npm test');
  assert.equal(cards(s2)[0][3], false, 'Quick open with a test command');
});

test('P1 the six no-autofill attributes on the test command field', () => {
  const g = page();
  const f = g.draw(g.qaqcSection()).querySelector('#qf-test');
  for (const [k, v] of [['autocomplete', 'off'], ['autocorrect', 'off'], ['autocapitalize', 'off'], ['data-1p-ignore', ''], ['data-lpignore', 'true'], ['data-form-type', 'other']]) assert.equal(f.getAttribute(k), v, k);
  const h = g.draw(g.qaqcFields({ settings: {} }));
  assert.equal(h.querySelector('#pf-q-test').getAttribute('data-form-type'), 'other');
});

test('P1 Quick with an empty field: disabled "Needs a test command"; typing enables it at once, before Save; emptying locks it again', () => {
  const g = page();
  const sec = g.draw(g.qaqcSection());
  const q = sec.querySelector('[data-qcard="quick"]');
  assert.equal(q.querySelector('.qlock').textContent, 'Needs a test command');
  g.click(q);
  assert.equal(q.getAttribute('aria-checked'), 'false', 'a locked card is not chosen');
  g.type(sec.querySelector('#qf-test'), 'npm test');
  assert.equal(q.getAttribute('aria-disabled'), null);
  assert.equal(q.querySelector('.qlock'), null);
  assert.equal(sec.querySelector('[data-qsave]').getAttribute('aria-disabled'), null, 'a change enables Save');
  g.click(q);
  assert.deepEqual(cards(sec).map((c) => c[1]), ['true', 'false', 'false']);
  assert.equal(g.ctx.ui.qform.mode, 'quick');
  g.type(sec.querySelector('#qf-test'), '');
  assert.equal(q.getAttribute('aria-disabled'), 'true');
  assert.equal(q.querySelector('.qlock').textContent, 'Needs a test command');
});

test('P1 Saving: one home project.update with only the changed keys, "Saving..."; Saved: toast "QAQC saved", the page copy at once', async () => {
  const g = page();
  const sec = g.draw(g.qaqcSection());
  g.type(sec.querySelector('#qf-test'), '  npm test ');
  g.click(sec.querySelector('[data-qcard="quick"]'));
  g.answer({ ok: true });
  const btn = sec.querySelector('[data-qsave]');
  g.click(btn);
  assert.equal(btn.textContent, 'Saving...');
  g.click(btn); // a second press while it sends
  await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(g.calls)), [{ scope: 'home', name: 'project.update', args: { id: 'alpha', settings: { qaqcMode: 'quick', test: 'npm test' } } }]);
  assert.deepEqual(g.toasts, ['QAQC saved']);
  assert.equal(g.ctx.data.project.settings.qaqcMode, 'quick');
  assert.equal(g.ctx.data.project.settings.test, 'npm test');
  assert.equal(g.ctx.ui.qform, null);
  assert.ok(g.ctx.renders >= 1, 'drawn again, no reload');
  // only the field changed: only test
  const h = page({ settings: { qaqcMode: 'full' } });
  const s2 = h.draw(h.qaqcSection());
  h.type(s2.querySelector('#qf-test'), 'make test');
  h.click(s2.querySelector('[data-qsave]'));
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls[0].args.settings)), { test: 'make test' });
});

test('P1 Refused: the engine text word for word under the section, choices stay as typed', async () => {
  const g = page({ settings: { test: 'npm test' } });
  const sec = g.draw(g.qaqcSection());
  g.type(sec.querySelector('#qf-test'), '');
  g.ctx.ui.qform.mode = 'quick';
  const T = 'Quick needs the project\'s test command: set it first (jo project update alpha --test "npm test").';
  g.refuse(T);
  const btn = sec.querySelector('[data-qsave]');
  g.click(btn);
  await tick(); await tick();
  assert.equal(sec.querySelector('#qaqcErr').textContent, T);
  assert.equal(sec.querySelector('#qaqcErr').getAttribute('class'), 'bad small qerr');
  assert.equal(btn.textContent, 'Save');
  assert.equal(g.ctx.ui.qform.mode, 'quick');
  assert.equal(g.ctx.ui.qform.test, '');
  assert.match(g.qaqcSection(), /<p class="bad small qerr" id="qaqcErr" role="alert">Quick needs/, 'a redraw keeps it');
  assert.deepEqual(g.toasts, []);
});

test('P1 old engine: drawn, every control disabled, "Restart orch to use QAQC modes."; offline: "Needs orch to be running"', () => {
  const g = page({ qaqcModes: false, settings: { test: 'npm test' } });
  const sec = g.draw(g.qaqcSection());
  assert.match(text(g.qaqcSection()), /^QAQC Restart orch to use QAQC modes\. Quick Normal Full Test command Save$/);
  assert.ok(cards(sec).every((c) => c[3]), 'every card disabled');
  assert.ok(sec.querySelector('#qf-test').disabled);
  assert.ok(sec.querySelector('[data-qsave]').disabled);
  g.click(sec.querySelector('[data-qcard="full"]'));
  assert.equal(g.calls.length, 0);
  const o = page({ offline: true });
  const s2 = o.draw(o.qaqcSection());
  assert.equal(s2.querySelector('#qaqcLine').textContent, 'Needs orch to be running');
  assert.ok(cards(s2).every((c) => c[3]));
  assert.ok(s2.querySelector('#qf-test').disabled);
  assert.equal(s2.querySelector('[data-qsave]').getAttribute('aria-disabled'), 'true');
  o.click(s2.querySelector('[data-qsave]'));
  assert.deepEqual(o.toasts, ['Needs orch to be running']);
  assert.equal(o.calls.length, 0);
});

test('P1 agent mark off: cards disabled with the text; the test command can still be saved (mode never sent)', async () => {
  const g = page({ markOff: true });
  const sec = g.draw(g.qaqcSection());
  assert.equal(sec.querySelector('#qaqcLine').textContent, 'Restart orch at normal priority to change a QAQC mode.');
  assert.ok(cards(sec).every((c) => c[3]));
  assert.ok(!sec.querySelector('#qf-test').disabled);
  g.type(sec.querySelector('#qf-test'), 'npm test');
  g.answer({});
  g.click(sec.querySelector('[data-qsave]'));
  await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(g.calls[0].args.settings)), { test: 'npm test' });
});

test('P1 cards: arrow keys move and choose, locked cards skipped, one Tab stop follows', () => {
  const g = page({ settings: { test: 'npm test' } });
  const sec = g.draw(g.qaqcSection());
  const [q, n, f] = ['quick', 'normal', 'full'].map((m) => sec.querySelector(`[data-qcard="${m}"]`));
  n.focus();
  assert.ok(g.key(n, 'ArrowDown').prevented);
  assert.equal(g.doc.activeElement, f);
  assert.deepEqual(cards(sec).map((c) => c[2]), ['-1', '-1', '0']);
  g.key(f, 'ArrowRight');
  assert.equal(g.doc.activeElement, q, 'wraps');
  g.key(q, 'ArrowUp');
  assert.equal(g.doc.activeElement, f);
  const h = page();
  const s2 = h.draw(h.qaqcSection());
  const n2 = s2.querySelector('[data-qcard="normal"]');
  h.key(n2, 'ArrowUp');
  assert.equal(h.doc.activeElement.dataset.qcard, 'full', 'Quick locked: skipped');
  assert.equal(h.key(n2, 'Tab').prevented, undefined, 'Tab is left to the browser');
});

test('P1 project Settings order: Engine, Major, QAQC, then the rest; the home form gets QAQC mode and Test command beside Ship', () => {
  const form = pick('projectForm');
  assert.match(form, /return majorField\(st, .*\) \+ qaqcSection\(\);/);
  assert.match(form, /const after = k === 'major' && inProject \? qaqcSection\(\) : k === 'ship' && !inProject \? qaqcFields\(p\) : '';/);
  assert.ok(form.indexOf('engineSection()') < form.indexOf('qaqcSection()'));
  const g = page();
  const h = g.draw(g.qaqcFields({ settings: {} }));
  const sel = h.querySelector('#pf-q-mode');
  assert.deepEqual(sel.querySelectorAll('option').map((o) => [o.attrs.value, o.textContent, o.selected, o.disabled]), [['quick', 'Quick · Needs a test command', false, true], ['normal', 'Normal', true, false], ['full', 'Full', false, false]]);
  g.type(h.querySelector('#pf-q-test'), 'npm test');
  assert.deepEqual([sel.querySelector('option').textContent, sel.querySelector('option').disabled], ['Quick', false]);
  assert.deepEqual(JSON.parse(JSON.stringify(g.qaqcFormSettings({ settings: {} }))), { test: 'npm test' }, 'only what changed: Normal is the default');
  assert.match(pick('saveProject'), /if \(!inProject\) Object\.assign\(settings, qaqcFormSettings\(/);
  const old = page({ qaqcModes: false });
  const oh = old.draw(old.qaqcFields({ settings: {} }));
  assert.ok(oh.querySelector('#pf-q-mode').disabled && oh.querySelector('#pf-q-test').disabled);
  assert.match(old.qaqcFields({}), /Restart orch to use QAQC modes\./);
  assert.deepEqual(JSON.parse(JSON.stringify(old.qaqcFormSettings({}))), {}, 'an old lib/ is sent nothing new');
});

// ── P2 the chip ──
test('P2 every chip row: text, look and title; old engine no chip', () => {
  const M = (mode, extra = {}) => ({ mode, why: 'Changes the sign-in form', risks: [], by: 'product-owner', at: at(10, 4), ...extra });
  const rows = [
    [release('1.8.0', 'planning', { qaqcMode: M('quick', { by: 'owner', why: 'Text fix' }) }), 'QAQC: Quick', 'grey', 'Why: Text fix · set by the owner'],
    [release('1.8.0', 'planning', { qaqcMode: M('normal', { by: 'default', why: 'project default' }) }), 'QAQC: Normal', 'accent', 'Why: project default'],
    [release('1.8.0', 'planning', { qaqcMode: M('full', { risks: ['logins'] }) }), 'QAQC: Full · touches logins', 'accent', 'Why: Changes the sign-in form · set by the product owner'],
    [release('1.8.0', 'planning', { qaqcMode: M('full', { risks: ['tokens', 'logins'] }) }), 'QAQC: Full · touches logins, tokens', 'accent', 'Why: Changes the sign-in form · set by the product owner'],
    [release('1.8.1', 'build', { qaqcMode: M('normal', { by: 'parent', why: 'kept from 1.8.0' }) }), 'QAQC: Normal', 'accent', 'Why: kept from 1.8.0'],
    [release('1.8.0', 'planning'), 'QAQC: not set (default Normal)', 'grey', null],
    [release('1.6.3', 'achieved'), 'QAQC: Full · before modes', 'grey', null],
  ];
  const g = page();
  for (const [r, t, look, tip] of rows) {
    const c = g.qmodeChip(r);
    assert.equal(c.text, t);
    assert.equal(c.look, look, t);
    if (tip) assert.equal(c.tip, tip, t);
    assert.match(g.qmodeChipHtml(r), new RegExp(`<span class="qchip" data-look="${look}" title="[^"]*"`));
  }
  assert.equal(page({ settings: { qaqcMode: 'full' } }).qmodeChip(release('1.8.0', 'queued')).text, 'QAQC: not set (default Full)');
  // in the head, beside the stage, before Drop release
  const h = g.docHead(g.ctx.rel('1.8.0'));
  assert.match(text(h), /^1\.8\.0 Title 1\.8\.0 · Planning QAQC: not set \(default Normal\) Change Drop release$/);
  assert.match(text(g.docHead(release('1.6.3', 'achieved'))), /^1\.6\.3 Patch of 1\.6\.2 · Achieved QAQC: Full · before modes$/, 'an achieved release shows its chip');
  const old = page({ qaqcModes: false });
  assert.doesNotMatch(old.docHead(old.ctx.rel('1.8.0')), /qchip|Change/);
  assert.equal(old.docHead(release('1.6.3', 'achieved')), '', 'old engine: as today');
});

// ── P3 the Change dialog ──
test('P3 Change only for queued and planning with qaqcModes; offline and mark off disable it with their text', () => {
  for (const st of ['queued', 'planning']) assert.match(page({ releases: [release('1.8.0', st)] }).docHead(release('1.8.0', st)), /<button type="button" class="btn link qchange" id="qmodeBtn" data-qmode="1\.8\.0">Change<\/button>/, st);
  for (const st of ['tasking', 'build', 'qaqc', 'achieved']) assert.doesNotMatch(page().docHead(release('1.8.0', st)), /qmodeBtn/, st);
  assert.match(page({ offline: true }).docHead(release('1.8.0', 'planning')), /data-qmode="1\.8\.0" aria-disabled="true" title="Needs orch to be running">Change/);
  const mk = page({ markOff: true });
  assert.match(mk.docHead(release('1.8.0', 'planning')), /aria-disabled="true" title="Restart orch at normal priority to change a QAQC mode\.">Change/);
  const b = mk.draw(mk.docHead(release('1.8.0', 'planning'))).querySelector('#qmodeBtn');
  mk.click(b);
  assert.deepEqual(mk.toasts, ['Restart orch at normal priority to change a QAQC mode.']);
  assert.equal(mk.ctx.ui.dlg, null);
});

test('P3 dialog: title, three cards, Why with counter, Cancel focused first; locked cards with a risk and without a test command', () => {
  const g = page({ releases: [release('1.8.0', 'planning', { qaqcMode: { mode: 'full', why: 'x', risks: ['logins'], by: 'product-owner' } })] });
  g.openQmode('1.8.0');
  const d = g.ctx.ui.dlg.el;
  assert.equal(d.querySelector('#dlgT').textContent, 'QAQC mode for 1.8.0');
  assert.deepEqual(cards(d).map((c) => [c[0], c[3]]), [['quick', true], ['normal', true], ['full', false]]);
  assert.equal(d.querySelector('[data-qcard="quick"]').querySelector('.qlock').textContent, 'Touches logins: always Full');
  assert.equal(d.querySelector('[data-qcard="normal"]').querySelector('.qlock').textContent, 'Touches logins: always Full');
  assert.equal(g.doc.activeElement, d.querySelector('[data-dlg="cancel"]'));
  assert.equal(d.querySelector('#dlgCount').textContent, '0 / 300');
  const w = d.querySelector('#dlgQwhy');
  assert.equal(w.getAttribute('data-1p-ignore'), '');
  assert.equal(w.getAttribute('autocomplete'), 'off');
  g.type(w, 'Changes the sign-in form');
  assert.equal(d.querySelector('#dlgCount').textContent, '24 / 300');
  g.type(w, 'x'.repeat(301));
  assert.equal(d.querySelector('#dlgMsg').textContent, 'At most 300 characters.');
  assert.equal(d.querySelector('[data-dlg="qsave"]').getAttribute('aria-disabled'), 'true');
  // no test command: only Quick locked
  const h = page();
  h.openQmode('1.8.0');
  const e = h.ctx.ui.dlg.el;
  assert.deepEqual(cards(e).map((c) => [c[0], c[1], c[3]]), [['quick', 'false', true], ['normal', 'true', false], ['full', 'false', false]]);
  assert.equal(e.querySelector('[data-qcard="quick"]').querySelector('.qlock').textContent, 'Needs a test command');
  // the CSS: 480 px from 820, a sheet under it (the 1.4.0 frame)
  assert.match(CSS, /\.dlg \{ width: 480px;/);
  assert.match(CSS, /@media \(max-width: 819\.98px\) \{\n {2}\.dlg-scrim \{ align-items: flex-end; padding: 8px; \}\n {2}\.dlg \{ width: 100%;/);
});

test('P3 dialog cards are plain (F193): the name, and the lock line when locked; no description', () => {
  const g = page({ releases: [release('1.8.0', 'planning', { qaqcMode: { mode: 'full', why: 'x', risks: ['logins'], by: 'product-owner' } })] });
  g.openQmode('1.8.0');
  const d = g.ctx.ui.dlg.el;
  const txt = (el, m) => el.querySelector(`[data-qcard="${m}"]`).textContent;
  assert.equal(txt(d, 'quick'), 'QuickTouches logins: always Full');
  assert.equal(txt(d, 'normal'), 'NormalTouches logins: always Full');
  assert.equal(txt(d, 'full'), 'Full');
  assert.equal(d.querySelector('.qdesc'), null);
  for (const m of ['quick', 'normal', 'full']) assert.doesNotMatch(txt(d, m), /·|one developer|no QAQC/, m);
  // no risk, no test command: only Quick carries its lock line
  const h = page();
  h.openQmode('1.8.0');
  const e = h.ctx.ui.dlg.el;
  assert.deepEqual(['quick', 'normal', 'full'].map((m) => txt(e, m)), ['QuickNeeds a test command', 'Normal', 'Full']);
  assert.equal(e.querySelector('.qdesc'), null);
  // Settings keeps its descriptions (only the dialog changes)
  assert.match(h.qmodeCards('set', 'normal', {}), /class="qdesc"/);
});

test('P3 Send: release.mode { version, mode, why } once, "Saving...", toast "1.8.0 QAQC: Quick", the chip from the page copy', async () => {
  const g = page({ settings: { test: 'npm test' } });
  g.openQmode('1.8.0');
  const d = g.ctx.ui.dlg.el;
  g.click(d.querySelector('[data-qcard="quick"]'));
  g.type(d.querySelector('#dlgQwhy'), ' Text fix only ');
  g.answer({ ok: true });
  const save = d.querySelector('[data-dlg="qsave"]');
  g.click(save);
  assert.equal(save.textContent, 'Saving...');
  g.click(save);
  await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(g.calls)), [{ scope: 'project', name: 'release.mode', args: { version: '1.8.0', mode: 'quick', why: 'Text fix only' } }]);
  assert.deepEqual(g.toasts, ['1.8.0 QAQC: Quick']);
  assert.equal(g.ctx.ui.dlg, null);
  assert.equal(g.qmodeChip(g.ctx.rel('1.8.0')).text, 'QAQC: Quick');
});

test('P3 Refused: the engine text in the dialog, the dialog stays; an empty Why sends nothing', async () => {
  const g = page();
  g.openQmode('1.8.0');
  const d = g.ctx.ui.dlg.el;
  g.click(d.querySelector('[data-dlg="qsave"]'));
  assert.equal(d.querySelector('#dlgMsg').textContent, 'Write why.');
  assert.equal(g.calls.length, 0);
  g.type(d.querySelector('#dlgQwhy'), 'go lower');
  const T = 'Quick is below Alpha\'s default Normal: only the owner can lower it, on the page or from their own terminal.';
  g.refuse(T);
  g.click(d.querySelector('[data-dlg="qsave"]'));
  await tick(); await tick();
  assert.equal(d.querySelector('#dlgMsg').textContent, T);
  assert.ok(d.querySelector('#dlgMsg').classList.contains('bad'));
  assert.equal(g.ctx.ui.dlg?.kind, 'qmode', 'the dialog stays');
  assert.equal(d.querySelector('[data-dlg="qsave"]').textContent, 'Save');
  // offline: never opens
  const o = page({ offline: true });
  o.openQmode('1.8.0');
  assert.equal(o.ctx.ui.dlg, null);
  assert.deepEqual(o.toasts, ['Needs orch to be running']);
});

// ── P4 the sidebar ──
const groups = (html) => [...html.matchAll(/data-g="([a-z]+):/g)].map((m) => m[1]);
test('P4 Full (and made before 1.7.0): DEV, QAQC both, DEPLOY; Normal: one QAQC row behaviour', () => {
  const plan = [{ id: 'behaviour', title: 'Behaviour' }, { id: 'security', title: 'Security' }];
  const base = { tasks: [{ id: 'T1', title: 'One', status: 'done' }], qaqcPlan: plan, qaqc: [{ aspect: 'behaviour', status: 'done' }] };
  const g = page();
  const full = g.releaseNodes(release('1.6.3', 'qaqc', base), 1);
  assert.deepEqual(groups(full), ['r', 'tasks', 'qaqc', 'deploy']);
  assert.match(full, /Behaviour[\s\S]*Security/);
  assert.match(full, /QAQC<\/span><\/span><span class="n">1\/2<\/span>/);
  const normal = g.releaseNodes(release('1.8.0', 'qaqc', { ...base, qaqcMode: { mode: 'normal' }, qaqcPlan: [plan[0]] }), 1);
  assert.deepEqual(groups(normal), ['r', 'tasks', 'qaqc', 'deploy']);
  assert.doesNotMatch(normal, /Security/);
  assert.match(normal, /QAQC<\/span><\/span><span class="n">1\/1<\/span>/);
  // a Normal release whose plan still has both (planned by an old brief): only its aspect
  assert.doesNotMatch(g.releaseNodes(release('1.8.0', 'qaqc', { ...base, qaqcMode: { mode: 'normal' } }), 1), /Security/);
});

test('P4 Quick: DEV (T1), TEST with "Test command" and its chip, no QAQC, no DEPLOY; every chip state', () => {
  const g = page();
  const T1 = (status) => [{ id: 'T1', title: 'Fix the date', status }];
  const q = (stage, extra) => release('1.8.0', stage, { qaqcMode: { mode: 'quick' }, tasks: T1('doing'), ...extra });
  const html = g.releaseNodes(q('build'), 1);
  assert.deepEqual(groups(html), ['r', 'tasks', 'test']);
  assert.match(html, /<span class="lbl">TEST<\/span><\/span><div class="gb"><a class="node" href="#\/r\/1\.8\.0\/test">Test command<span class="chip tchip" data-t="notyet">not yet<\/span>/);
  const F = (n, exit) => ({ n, exit, ms: 40000, at: at(17, n), log: `tests/1.8.0/run-${n}.log` });
  assert.deepEqual([...g.testState(q('build'))], ['notyet', 'not yet']);
  assert.deepEqual([...g.testState(q('build', { tasks: T1('done') }))], ['running', 'running']);
  assert.deepEqual([...g.testState(q('build', { tests: [F(1, 1), F(2, 1)] }))], ['failed', 'failed 2 of 3']);
  assert.deepEqual([...g.testState(q('build', { tests: [F(1, 1), F(2, 1), F(3, 1), F(4, 1)] }))], ['failed', 'failed 4 of 6']);
  assert.deepEqual([...g.testState(q('knowledge', { tests: [F(1, 1), F(2, 0)] }))], ['passed', 'passed']);
  assert.deepEqual([...g.testState(q('build', { tests: [F(1, 1), F(2, 1), F(3, 1)], stopped: { at: at(17, 30), why: 'the test command failed 3 times', tries: 3 } }))], ['stopped', 'stopped']);
  assert.match(CSS, /\.chip\.tchip\[data-t="running"\] \{ color: var\(--accent\);/);
  assert.match(CSS, /\.chip\.tchip\[data-t="passed"\] \{ color: var\(--ok\);/);
  assert.match(CSS, /\.chip\.tchip\[data-t="failed"\], \.chip\.tchip\[data-t="stopped"\] \{ color: var\(--bad\);/);
});

test('P4 old engine and old releases: no TEST group', () => {
  const old = page({ qaqcModes: false });
  const r = release('1.8.0', 'build', { qaqcMode: { mode: 'quick' }, tasks: [{ id: 'T1', title: 'x', status: 'doing' }] });
  assert.deepEqual(groups(old.releaseNodes(r, 1)), ['r', 'tasks', 'deploy'], 'as today');
  assert.doesNotMatch(page().releaseNodes(release('1.6.3', 'achieved', { tasks: [{ id: 'T1', title: 'x', status: 'done' }] }), 1), /TEST/);
});

test('P4 #/r/<v>/test: the command, one line per try with its log chip, newest last; empty text; route wired', () => {
  const g = page({ settings: { test: 'npm test' } });
  const r = release('1.8.0', 'build', { qaqcMode: { mode: 'quick' }, tests: [{ n: 2, exit: 0, ms: 130000, at: at(17, 9), log: 'x' }, { n: 1, exit: 1, ms: 40000, at: at(17, 2), log: 'x' }] });
  const html = g.testView(r);
  assert.match(text(html), /Test command 1\.8\.0 · passed npm test Try 1 · exit 1 · 40 s · 17:02 run-1\.log Try 2 · exit 0 · 2 min 10 s · 17:09 run-2\.log$/);
  assert.match(html, /<a class="ofc" href="\/p\/alpha\/api\/test-log\/1\.8\.0\/1">run-1\.log<\/a>/);
  assert.match(text(g.testView(release('1.8.0', 'build', { qaqcMode: { mode: 'quick' } }))), /The test command runs when T1 is done\.$/);
  assert.match(APP, /if \(c === 'test'\) return testView\(r\);/);
});

// ── P5 the stopped banner ──
test('P5 banner texts, the link to Settings, top of doc and test views', () => {
  const stopped = { at: at(17, 30), why: 'the test command failed 3 times', tries: 3 };
  const g = page({ releases: [release('0.6.0', 'build', { qaqcMode: { mode: 'quick' }, stopped })] });
  const r = g.ctx.rel('0.6.0');
  assert.match(text(g.stoppedBanner(r)), /^Stopped at 17:30: the test command failed 3 times\. Look at the last log, fix it or let a developer try again\. Try again Drop release$/);
  const n = { ...r, stopped: { at: at(17, 30), why: 'no test command', tries: 0 } };
  assert.match(text(g.stoppedBanner(n)), /^Stopped at 17:30: Alpha has no test command\. Set one in Settings > QAQC\. Try again Drop release$/);
  assert.match(g.stoppedBanner(n), /<a class="qset" href="#\/settings">Set one in Settings &gt; QAQC\.<\/a>/);
  assert.ok(g.docHead(r).startsWith('<div class="stopban"'), 'on top of #/r/<v>/doc');
  assert.match(g.testView(r), /^<div class="page testview"><div class="stopban"/);
  assert.equal(g.stoppedBanner({ ...r, stopped: null }), '');
  assert.equal(page({ qaqcModes: false }).stoppedBanner(r), '');
});

test('P5 Try again: release.retry once, "Trying...", toast "0.6.0 goes on", banner gone; Drop release opens the 1.4.0 dialog', async () => {
  const stopped = { at: at(17, 30), why: 'the test command failed 3 times', tries: 3 };
  const g = page({ releases: [release('0.6.0', 'build', { qaqcMode: { mode: 'quick' }, stopped })] });
  const ban = g.draw(g.stoppedBanner(g.ctx.rel('0.6.0')));
  const b = ban.querySelector('[data-qretry]');
  g.answer({ ok: true });
  g.click(b);
  assert.equal(b.textContent, 'Trying...');
  g.click(b);
  await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(g.calls)), [{ scope: 'project', name: 'release.retry', args: { version: '0.6.0' } }]);
  assert.deepEqual(g.toasts, ['0.6.0 goes on']);
  assert.equal(g.ctx.rel('0.6.0').stopped, null);
  assert.equal(g.stoppedBanner(g.ctx.rel('0.6.0')), '');
  assert.match(g.stoppedBanner({ ...g.ctx.rel('0.6.0'), stopped }), /<button type="button" class="btn dropbtn" data-drop="0\.6\.0">Drop release<\/button>/, 'the data-drop the 1.4.0 handler opens');
  // a refusal is said once
  const h = page({ releases: [release('0.6.0', 'build', { stopped })] });
  h.refuse('0.6.0 is not stopped.');
  h.click(h.draw(h.stoppedBanner(h.ctx.rel('0.6.0'))).querySelector('[data-qretry]'));
  await tick(); await tick();
  assert.deepEqual(h.toasts, ['0.6.0 is not stopped.']);
});

test('P5 offline and mark off: both buttons disabled with their text, nothing sent', () => {
  const stopped = { at: at(17, 30), why: 'the test command failed 3 times', tries: 3 };
  for (const [opts, T] of [[{ offline: true }, 'Needs orch to be running'], [{ markOff: true }, 'Restart orch at normal priority to retry a stopped release.']]) {
    const g = page({ ...opts, releases: [release('0.6.0', 'build', { stopped })] });
    const html = g.stoppedBanner(g.ctx.rel('0.6.0'));
    assert.equal((html.match(new RegExp(`aria-disabled="true" title="${T.replace(/\./g, '\\.')}"`, 'g')) ?? []).length, 2, T);
    assert.match(html, new RegExp(`<span class="needs">${T.replace(/\./g, '\\.')}</span>`));
    g.click(g.draw(html).querySelector('[data-qretry]'));
    assert.deepEqual(g.toasts, [T]);
    assert.equal(g.calls.length, 0);
  }
});

// ── P6 counts and the mode reader ──
test('P6 amber count: the needs list when sent (home and own), today\'s count when absent', () => {
  const g = page();
  assert.equal(g.homeCounts({ needs: [{ id: 'Q1' }, { id: 'restart' }, { id: 'stopped:0.6.0' }], waiting: 1 }).waiting, 3);
  assert.equal(g.homeCounts({ waiting: 2 }).waiting, 2, 'old lib/: waiting');
  assert.equal(g.homeCounts({ asks: 4 }).waiting, 4);
  assert.equal(g.ownCounts().waiting, 1, 'no needs field: today\'s forms and talks');
  const h = page({ needs: [{ id: 'Q1' }, { id: 'restart' }] });
  assert.equal(h.ownCounts().waiting, 2);
  assert.equal(h.badgeState(h.ownCounts()).n, '2');
});

test('P6 the page\'s modeOf and aspectsOf follow lib/flow.mjs: none = Full', () => {
  const g = page();
  assert.equal(g.modeOf(release('1.6.3', 'achieved')), 'full');
  assert.equal(g.modeOf({ qaqcMode: { mode: 'normal' } }), 'normal');
  assert.equal(g.modeOf({ qaqcMode: { mode: 'weird' } }), 'full');
  assert.deepEqual([...g.aspectsOf('quick')], []);
  assert.deepEqual([...g.aspectsOf('normal')], ['behaviour']);
  assert.deepEqual([...g.aspectsOf('full')], ['behaviour', 'security']);
});
