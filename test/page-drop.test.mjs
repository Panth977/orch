// 1.4.0 D7, D8, M4, W1 (knowledge/releases/1.4.0/drop-a-release.html, new-major.html): the Drop control and its
// dialog, a dropped release on the page, Settings > Major with its confirm, and the page on the old lib/ (no
// releaseDrop in the payload). No browser runs in `npm test`: the page code is read out of web/app.js and run in a vm
// with a small DOM stand-in (the dialog's parts, focus, listeners) and a virtual clock, as test/page-render.test.mjs.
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
  if (/\);(?: \/\/.*)?$/.test(line)) return line; // a listener on one line
  const ends = ['\n});\n', '\n}, true);\n'].map((e) => [APP.indexOf(e, i), e.length]).filter(([x]) => x > 0).sort((a, b) => a[0] - b[0]);
  return APP.slice(i, ends[0][0] + ends[0][1]);
}
const text = (html) => html.replace(/></g, '> <').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

// ── a DOM stand-in: the elements the dialog code reaches by id or data-dlg, with focus, attributes and text ──
function dom() {
  const doc = { activeElement: null, listeners: [], body: null };
  const el = (tag, attrs = {}, txt = '') => {
    const e = {
      tagName: tag.toUpperCase(), attrs: { ...attrs }, textContent: txt, value: '', children: [], isConnected: true,
      classList: { set: new Set(String(attrs.class ?? '').split(/\s+/).filter(Boolean)), add(c) { this.set.add(c); }, remove(c) { this.set.delete(c); }, contains(c) { return this.set.has(c); }, toggle(c, on) { if (on ?? !this.set.has(c)) this.set.add(c); else this.set.delete(c); } },
      getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
      setAttribute(k, v) { this.attrs[k] = String(v); },
      hasAttribute(k) { return k in this.attrs; },
      get id() { return this.attrs.id ?? ''; }, set id(v) { this.attrs.id = v; },
      get className() { return [...this.classList.set].join(' '); }, set className(v) { this.classList.set = new Set(v.split(/\s+/).filter(Boolean)); },
      get dataset() { return Object.fromEntries(Object.entries(this.attrs).filter(([k]) => k.startsWith('data-')).map(([k, v]) => [k.slice(5).replace(/-(\w)/g, (_, c) => c.toUpperCase()), v])); },
      get readOnly() { return 'readonly' in this.attrs; }, get disabled() { return 'disabled' in this.attrs; },
      focus() { doc.activeElement = this; },
      remove() { this.isConnected = false; doc.byId.delete(this.id); for (const k of this.children) k.isConnected = false; if (doc.activeElement && !doc.activeElement.isConnected) doc.activeElement = doc.body; },
      after(n) { this.parent?.children.push(n); n.parent = this.parent; if (n.id) doc.byId.set(n.id, n); },
      append(n) { this.children.push(n); n.parent = this; if (n.id) doc.byId.set(n.id, n); },
      closest(sel) { return matches(this, sel) ? this : this.parent && this.parent !== doc.body ? this.parent.closest(sel) : null; },
      matches(sel) { return matches(this, sel); },
      querySelector(sel) { return this.children.find((k) => matches(k, sel)) ?? null; },
      querySelectorAll(sel) { const parts = sel.split(',').map((s) => s.trim()); return this.children.filter((k) => parts.some((p) => matches(k, p))); },
      set innerHTML(html) {
        this._html = html;
        this.children = [];
        // every element with an id or a data-dlg, and every textarea and button, as a child in document order
        for (const m of html.matchAll(/<(\w+)((?:\s+[\w-]+(?:="[^"]*")?)*)\s*>([^<]*)/g)) {
          const at = Object.fromEntries([...m[2].matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map((x) => [x[1], x[2] ?? '']));
          if (!at.id && !at['data-dlg'] && !['textarea', 'button'].includes(m[1])) continue;
          const k = el(m[1], at, m[3]);
          this.append(k);
        }
      },
      get innerHTML() { return this._html ?? ''; },
    };
    return e;
  };
  const matches = (e, sel) => {
    if (!e) return false;
    if (sel === 'textarea' || sel === 'button') return e.tagName === sel.toUpperCase();
    if (sel.startsWith('#')) return e.id === sel.slice(1);
    return sel.split(',').some((s) => {
      const m = [...s.trim().matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)];
      return m.length > 0 && m.every(([, k, v]) => (v === undefined ? k in e.attrs : e.attrs[k] === v));
    });
  };
  doc.byId = new Map();
  doc.body = el('body');
  doc.body.append = (n) => { doc.body.children.push(n); n.parent = doc.body; if (n.id) doc.byId.set(n.id, n); for (const k of n.children) if (k.id) doc.byId.set(k.id, k); };
  doc.createElement = (t) => el(t);
  doc.getElementById = (id) => doc.byId.get(id) ?? null;
  doc.addEventListener = (type, fn, capture) => doc.listeners.push({ type, fn, capture });
  doc.fire = (type, e) => { for (const l of doc.listeners.filter((x) => x.type === type)) l.fn(e); };
  doc.el = el;
  return doc;
}

// ── the page in a vm: the 1.4.0 code with stand-ins for what it calls ──
const at = (h, m) => new Date(2026, 11, 28, h, m).toISOString();
function release(id, stage, extra = {}) {
  const p = Number(id.split('.')[2]);
  return { id, stage, title: `Title ${id}`, kind: p ? 'patch' : 'major', parent: p ? id.replace(/\d+$/, String(p - 1)) : null, tasks: [], qaqc: [], thread: [], doc: `knowledge/releases/${id}/index.html`, ...extra };
}
function page({ releaseDrop = true, offline = false, markOff = false, releases = [release('1.0.0', 'patched'), release('1.0.1', 'build')], agents = [], questions = [], major = 1 } = {}) {
  const doc = dom();
  const calls = [];
  const toasts = [];
  const timers = [];
  let clock = 0;
  const answers = []; // queued answers for cmdStrict / homeStrict: { ok, value } or a pending promise
  const state = { releases, agents, questions, talks: [], chat: [], major, roadmap: null, setup: { done: true } };
  const ctx = {
    Date, Number, String, Set, Map, JSON, Math, Array, Object, RegExp, Promise,
    document: doc, window: doc, getComputedStyle: () => ({ opacity: '0' }), crypto: { randomUUID: (() => { let n = 0; return () => `cid-${++n}`; })() },
    setTimeout: (fn, ms) => { const t = { at: clock + ms, fn, live: true }; timers.push(t); return t; },
    clearTimeout: (t) => { if (t) t.live = false; },
    data: { state, project: { id: 'proja', name: 'Alpha', settings: { major } }, ...(releaseDrop ? { releaseDrop: true } : {}), ...(markOff ? { markOff: true } : {}) },
    ui: { offline, pform: { key: 'proja' }, last: {}, dlg: null },
    DEMO: false, HOME: false, PROJ: 'proja', BASE: '/p/proja',
    NOFILL: 'autocomplete="off"', NEEDS: 'Needs orch to be running',
    IN_FLIGHT: ['planning', 'tasking', 'build', 'qaqc', 'deploy', 'knowledge'],
    SHORT: { queued: 'Queued', planning: 'Planning', tasking: 'Tasking', build: 'Build', qaqc: 'QAQC', deploy: 'Deploy', knowledge: 'Knowledge', achieved: 'Achieved', patched: 'Patched', dropped: 'Dropped' },
    S: () => state, rel: (id) => state.releases.find((r) => r.id === id), agent: (id) => state.agents.find((a) => a.id === id),
    $: (sel) => doc.getElementById(sel.slice(1)),
    toast: (t, ms) => toasts.push([t, ms]), render: () => { ctx.renders = (ctx.renders ?? 0) + 1; },
    refusalText: (b) => String(b?.error ?? 'Failed'),
    cmdStrict: (name, args, opts) => { calls.push({ scope: 'project', name, args, cid: opts?.cid }); return answers.shift() ?? new Promise(() => {}); },
    fetch: (url, o) => { const b = JSON.parse(o.body); calls.push({ scope: 'home', url, name: b.name, args: b.args }); const a = answers.shift(); return a ? a.then((v) => ({ ok: true, json: async () => ({ result: v }) }), (e) => ({ ok: false, json: async () => e })) : new Promise(() => {}); },
    projMajor: () => { const m = ctx.data.project?.settings?.major ?? state.major; return m == null || m === '' ? null : Number(m); },
  };
  vm.createContext(ctx);
  const names = ['esc', 'hhmm', 'DROPPABLE', 'canDrop', 'MONTHS', 'dayMon', 'droppedText', 'OWNER_MARK_OFF', 'docHead', 'dropCounts', 'stopsWord', 'dropLong', 'dropShort', 'whyRule', 'newCid',
    'dlgOpen', 'dlgClose', 'dlgMsg', 'openDrop', 'dropTyped', 'dropSend', 'markDropped',
    'majorHolder', 'majorFixedText', 'majorHigherText', 'majorNotHigher', 'MAJOR_RE', 'majorTyped', 'majorField', 'homeStrict', 'majorErr', 'openMajor', 'majorSend'];
  vm.runInContext([
    ...names.map(pick),
    listener("document.addEventListener('input', (e) => {\n  if (e.target.id === 'dlgWhy')"),
    listener("document.addEventListener('click', (e) => {\n  const d = ui.dlg;"),
    listener("window.addEventListener('mousedown', (e) => { if (!ui.dlg) return;"),
    listener("window.addEventListener('hashchange', () => dlgClose(false));"),
    listener("document.addEventListener('keydown', (e) => {\n  const d = ui.dlg;"),
    `this.f = { ${names.filter((n) => /^[a-z]/.test(n)).join(', ')} };`,
  ].join('\n'), ctx);
  const head = () => { const h = ctx.f.docHead(ctx.rel('1.0.1')); const b = doc.el('button', { id: 'dropBtn' }); doc.byId.set('dropBtn', b); return h; };
  return {
    ...ctx.f, ctx, doc, calls, toasts, state, head,
    answer: (v) => answers.push(Promise.resolve(v)), refuse: (error) => answers.push(Promise.reject({ error })),
    later: () => { let ok; let no; answers.push(new Promise((a, b) => { ok = a; no = b; })); return { ok: (v) => ok(v), no: (e) => no({ error: e }) }; },
    advance: (ms) => { clock += ms; for (const t of timers.filter((x) => x.live && x.at <= clock)) { t.live = false; t.fn(); } },
    why: () => doc.getElementById('dlgWhy'), msg: () => doc.getElementById('dlgMsg'), count: () => doc.getElementById('dlgCount'),
    btn: (k) => ctx.ui.dlg?.el.querySelector(`[data-dlg="${k}"]`),
    type: (v) => { doc.getElementById('dlgWhy').value = v; doc.fire('input', { target: doc.getElementById('dlgWhy') }); },
    key: (key, shift = false) => { const e = { key, shiftKey: shift, prevented: false, preventDefault() { this.prevented = true; }, stopImmediatePropagation() {} }; doc.fire('keydown', e); return e; },
    click: (target) => doc.fire('click', { target }),
    press: (down, up = down) => { doc.fire('mousedown', { target: down, preventDefault() {} }); doc.fire('click', { target: up }); },
  };
}
const tick = () => new Promise((r) => setImmediate(r));
const AG = (id, status, rel = '1.0.1', extra = {}) => ({ id, role: 'developer', status, release: rel, started_at: at(10, 0), ...extra });

// ── D7: the Drop control ──
test('D7 closed: "Drop release" in the head for queued to knowledge; none for achieved, patched, dropped', () => {
  for (const st of ['queued', 'planning', 'tasking', 'build', 'qaqc', 'deploy', 'knowledge']) {
    const g = page({ releases: [release('1.0.1', st, { doc: null })] });
    const h = g.docHead(g.ctx.rel('1.0.1'));
    assert.match(h, /<button type="button" class="btn dropbtn" id="dropBtn" data-drop="1\.0\.1">Drop release<\/button>/, st);
    assert.match(text(h), new RegExp(`^1\\.0\\.1 Patch of 1\\.0\\.0 · ${g.ctx.SHORT[st]} Drop release$`));
  }
  for (const st of ['achieved', 'patched']) assert.equal(page({ releases: [release('1.0.1', st)] }).docHead({ ...release('1.0.1', st) }), '', st);
  assert.doesNotMatch(page({ releases: [release('1.0.1', 'dropped', { dropped: { at: at(18, 4), why: 'x', stage: 'build' } })] }).docHead(release('1.0.1', 'dropped', { dropped: { at: at(18, 4), why: 'x', stage: 'build' } })), /Drop release/);
  // the view draws the head even with no document yet
  assert.match(pick('docView'), /if \(!r\.doc\) \{\n {4}if \(!head\) return empty\(.*\);[\s\S]*No document yet\./);
});

test('W1: without releaseDrop (the old lib/) no Drop button and Major stays fixed once a release exists; with it both', () => {
  const old = page({ releaseDrop: false });
  assert.equal(old.docHead(old.ctx.rel('1.0.1')), '');
  const form = pick('projectForm');
  assert.match(form, /if \(k === 'major' && inProject && hasRelease && data\?\.releaseDrop\) return majorField\(/, 'the new field only with releaseDrop');
  assert.match(form, /const fixed = k === 'major' && hasRelease;/, 'else fixed as today');
  assert.match(APP, /\['major', 'Major version', 'number', 'N1 of every release: N1\.0\.0, N1\.1\.0, \.\.\. \(fixed once a release exists\)'\]/);
  const now = page();
  assert.match(now.docHead(now.ctx.rel('1.0.1')), /Drop release/);
  assert.match(now.majorField({ major: 1 }, 'tip'), /id="pf-s-major"/);
});

test('D7 offline: Drop release is aria-disabled with "Needs orch to be running"; a press opens nothing, sends nothing', () => {
  const g = page({ offline: true });
  const h = g.docHead(g.ctx.rel('1.0.1'));
  assert.match(h, /data-drop="1\.0\.1" aria-disabled="true" title="Needs orch to be running">Drop release</);
  g.click(g.doc.el('button', { 'data-drop': '1.0.1', 'aria-disabled': 'true' }));
  assert.equal(g.ctx.ui.dlg, null);
  assert.equal(g.calls.length, 0, 'nothing to the engine, nothing to the outbox');
  assert.doesNotMatch(pick('openDrop') + pick('dropSend'), /post\(|OB\.put/, 'the drop never goes through the outbox');
});

test('D7 open, empty: focus in the box; "Nothing is running for it."; Drop aria-disabled; a press says "Write why you drop it." and keeps focus', () => {
  const g = page({ releases: [release('1.0.0', 'patched'), release('1.0.1', 'queued')] });
  g.head();
  g.openDrop('1.0.1');
  assert.equal(g.doc.activeElement, g.why(), 'focus in the reason box');
  assert.match(g.ctx.ui.dlg.el.innerHTML, /<h2 id="dlgT">Drop 1\.0\.1<span class="dlg-long"> Patch of 1\.0\.0<\/span>\?<\/h2>/);
  assert.match(g.ctx.ui.dlg.el.innerHTML, /It is queued\. Nothing is running for it\. It stays in the record as dropped\. Nothing in git changes; files its tasks changed stay uncommitted\./);
  assert.match(g.ctx.ui.dlg.el.innerHTML, /<span class="dlg-short">Nothing is running for it\.<\/span>/);
  assert.match(g.ctx.ui.dlg.el.innerHTML, /role="dialog" aria-modal="true"/);
  assert.equal(g.btn('drop').getAttribute('aria-disabled'), 'true');
  assert.equal(g.btn('drop').textContent, 'Drop 1.0.1');
  // a mouse press on the aria-disabled Drop does not take the focus; the click shows the rule
  const md = { target: g.btn('drop'), prevented: false, preventDefault() { this.prevented = true; } };
  g.doc.fire('mousedown', md);
  assert.equal(md.prevented, true);
  g.click(g.btn('drop'));
  assert.equal(g.msg().textContent, 'Write why you drop it.');
  assert.ok(g.msg().classList.contains('bad'));
  assert.equal(g.doc.activeElement, g.why());
  assert.equal(g.calls.length, 0);
  g.type('   ');
  g.click(g.btn('drop'));
  assert.equal(g.calls.length, 0, 'only spaces is empty');
});

test('D7 counts from the payload: running, queued, due a resume, waiting; open questions they asked; other releases not', () => {
  const agents = [AG('A27', 'running'), AG('A28', 'resume'), AG('A29', 'queued'), AG('A30', 'waiting', '1.0.1', { talk: 'K1' }), AG('A31', 'done'), AG('A32', 'running', '1.1.0')];
  const questions = [{ id: 'Q12', status: 'open', agent: 'A30' }, { id: 'Q13', status: 'answered', agent: 'A30' }, { id: 'Q14', status: 'open', agent: 'A32' }];
  const g = page({ agents, questions });
  assert.deepEqual({ ...g.dropCounts('1.0.1') }, { agents: 4, questions: 1 });
  assert.equal(g.dropLong('build', { agents: 2, questions: 1 }), 'It is in build. 2 agents stop and 1 open question is withdrawn. It stays in the record as dropped. Nothing in git changes; files its tasks changed stay uncommitted.');
  assert.equal(g.dropShort({ agents: 2, questions: 1 }), '2 agents stop, 1 question withdrawn.');
  assert.equal(g.dropLong('qaqc', { agents: 1, questions: 0 }), 'It is in qaqc. 1 agent stops. It stays in the record as dropped. Nothing in git changes; files its tasks changed stay uncommitted.');
  assert.equal(g.dropShort({ agents: 0, questions: 2 }), '2 questions withdrawn.');
});

test('D7 typed: counter "18 / 500"; over 500 it turns --bad, Drop aria-disabled, "At most 500 characters."', () => {
  const g = page();
  g.head();
  g.openDrop('1.0.1');
  g.type('Moving to major 2.');
  assert.equal(g.count().textContent, '18 / 500');
  assert.equal(g.btn('drop').getAttribute('aria-disabled'), 'false');
  assert.ok(!g.count().classList.contains('bad'));
  g.type('x'.repeat(501));
  assert.equal(g.count().textContent, '501 / 500');
  assert.ok(g.count().classList.contains('bad'));
  assert.equal(g.btn('drop').getAttribute('aria-disabled'), 'true');
  assert.equal(g.msg().textContent, 'At most 500 characters.');
  g.click(g.btn('drop'));
  assert.equal(g.calls.length, 0);
  g.type('x'.repeat(500));
  assert.equal(g.msg().textContent, '', 'back under the limit, the rule goes');
  assert.equal(g.btn('drop').getAttribute('aria-disabled'), 'false');
  assert.match(CSS, /\.dlgcount\.bad[^{]*\{ color: var\(--bad\); \}/);
});

test('D7 sending: "Dropping...", a second press sends nothing (one cid), after 3 s "Still dropping... orch is slow to answer."', async () => {
  const g = page();
  g.head();
  g.openDrop('1.0.1');
  g.type('  Moving to major 2.  ');
  const ans = g.later();
  g.click(g.btn('drop'));
  g.click(g.btn('drop'));
  g.key('Enter'); // Enter on the box is a new line: nothing sent
  assert.equal(g.calls.length, 1, 'one request');
  assert.deepEqual(JSON.parse(JSON.stringify(g.calls[0])), { scope: 'project', name: 'release.drop', args: { version: '1.0.1', why: 'Moving to major 2.' }, cid: 'cid-1' });
  assert.equal(g.btn('drop').textContent, 'Dropping...');
  assert.equal(g.btn('drop').getAttribute('aria-disabled'), 'true');
  g.advance(2999);
  assert.equal(g.msg().textContent, '');
  g.advance(1);
  assert.equal(g.msg().textContent, 'Still dropping... orch is slow to answer.');
  assert.ok(!g.msg().classList.contains('bad'));
  assert.ok(g.ctx.ui.dlg, 'the dialog stays');
  ans.ok({ dropped: '1.0.1', stage: 'build', at: at(18, 4), stopped: [], withdrawn: [], talks: 0 });
  await tick();
  assert.equal(g.ctx.ui.dlg, null);
});

test('D7 refused: the engine text under the box in --bad, the dialog stays, Cancel closes; markOff adds the toast', async () => {
  const g = page({ markOff: true });
  g.head();
  g.openDrop('1.0.1');
  g.type('Moving on.');
  g.refuse('1.0.1 is patched: only a release that is not achieved or patched can be dropped.');
  g.click(g.btn('drop'));
  await tick();
  assert.equal(g.msg().textContent, '1.0.1 is patched: only a release that is not achieved or patched can be dropped.');
  assert.ok(g.msg().classList.contains('bad'));
  assert.ok(g.ctx.ui.dlg);
  assert.equal(g.btn('drop').textContent, 'Drop 1.0.1');
  assert.deepEqual(g.toasts.map((t) => t[0]), ['Restart orch at normal priority to drop a release or set a new major.']);
  // pressed again: a new request with a new cid (the refused one is answered)
  g.refuse('Only the owner can drop a release, on the page or from their own terminal.');
  g.click(g.btn('drop'));
  await tick();
  assert.deepEqual(g.calls.map((c) => c.cid), ['cid-1', 'cid-2']);
  g.click(g.btn('cancel'));
  assert.equal(g.ctx.ui.dlg, null);
  assert.equal(g.doc.activeElement, g.doc.getElementById('dropBtn'), 'focus back on Drop release');
  assert.equal(g.calls.length, 2);
  // the refusal is the engine's text, never retyped: only the answer's error reaches the line
  assert.match(pick('dropSend'), /dlgMsg\(err\?\.error \?\? 'Failed'\);/);
});

test('D7 done: the dialog closes, toast "1.0.1 dropped" for 3 s, the page copy shows the dropped state at once', async () => {
  const g = page({ agents: [AG('A27', 'running'), AG('A28', 'resume')] });
  g.head();
  g.openDrop('1.0.1');
  g.type('Moving to major 2.');
  g.answer({ dropped: '1.0.1', stage: 'build', at: at(18, 4), stopped: ['A27', 'A28'], withdrawn: [], talks: 0 });
  const before = g.ctx.renders ?? 0;
  g.click(g.btn('drop'));
  await tick();
  assert.equal(g.ctx.ui.dlg, null);
  assert.deepEqual(g.toasts, [['1.0.1 dropped', 3000]]);
  const r = g.ctx.rel('1.0.1');
  assert.equal(r.stage, 'dropped');
  assert.deepEqual({ ...r.dropped }, { at: at(18, 4), why: 'Moving to major 2.', stage: 'build' });
  assert.deepEqual(g.state.agents.map((a) => [a.id, a.status, a.stop_reason]), [['A27', 'stopped', 'dropped'], ['A28', 'stopped', 'dropped']]);
  assert.ok((g.ctx.renders ?? 0) > before, 'redrawn at once, no reload');
});

test('D7 Cancel, Escape, a click outside: closes, nothing sent, focus back on "Drop release"', () => {
  for (const how of ['cancel', 'escape', 'outside']) {
    const g = page();
    g.head();
    g.openDrop('1.0.1');
    g.type('half a reason');
    if (how === 'cancel') g.click(g.btn('cancel'));
    if (how === 'escape') assert.ok(g.key('Escape').prevented);
    if (how === 'outside') g.press(g.ctx.ui.dlg.el);
    assert.equal(g.ctx.ui.dlg, null, how);
    assert.equal(g.calls.length, 0, how);
    assert.equal(g.doc.activeElement, g.doc.getElementById('dropBtn'), how);
  }
  // a click inside the dialog (on its text) does not close it, nor a text selection dragged out onto the background
  const g = page();
  g.head();
  g.openDrop('1.0.1');
  g.type('a reason to keep');
  g.press(g.why());
  g.press(g.why(), g.ctx.ui.dlg.el);
  assert.ok(g.ctx.ui.dlg, 'still open');
  assert.equal(g.why().value, 'a reason to keep');
});

test('D7 sending: Cancel, Escape and a click outside wait for the answer; another view closes it and no second drop goes', async () => {
  const g = page();
  g.head();
  g.openDrop('1.0.1');
  g.type('Moving to major 2.');
  const ans = g.later();
  g.click(g.btn('drop'));
  g.click(g.btn('cancel'));
  g.key('Escape');
  g.press(g.ctx.ui.dlg.el);
  assert.ok(g.ctx.ui.dlg, 'the dialog stays while it sends');
  g.doc.fire('hashchange', {});
  assert.equal(g.ctx.ui.dlg, null, 'another view closes it');
  g.openDrop('1.0.1');
  assert.equal(g.ctx.ui.dlg, null, 'no new dialog while the drop waits for its answer');
  assert.equal(g.calls.length, 1, 'one request');
  ans.no('1.0.1 is patched: only a release that is not achieved or patched can be dropped.');
  await tick();
  assert.deepEqual(g.toasts.map((t) => t[0]), ['1.0.1 is patched: only a release that is not achieved or patched can be dropped.'], 'the late refusal is a toast');
  g.openDrop('1.0.1');
  assert.ok(g.ctx.ui.dlg, 'answered: it opens again');
});

test('D7 keyboard: Tab order reason box, Cancel, Drop, and it stays inside; Enter in the box is a new line', () => {
  const g = page();
  g.head();
  g.openDrop('1.0.1');
  const order = g.ctx.ui.dlg.el.querySelectorAll('textarea, button').map((e) => e.getAttribute('data-dlg') ?? e.id);
  assert.deepEqual(order, ['dlgWhy', 'cancel', 'drop']);
  g.btn('drop').focus();
  const e = g.key('Tab');
  assert.ok(e.prevented);
  assert.equal(g.doc.activeElement, g.why(), 'Tab from Drop wraps to the box');
  const s = g.key('Tab', true);
  assert.ok(s.prevented);
  assert.equal(g.doc.activeElement, g.btn('drop'), 'Shift+Tab from the box wraps to Drop');
  g.why().focus();
  assert.ok(!g.key('Enter').prevented, 'Enter keeps its new line');
  assert.equal(g.calls.length, 0);
  // the buttons are real buttons (Space and Enter press them)
  assert.match(g.ctx.ui.dlg.el.innerHTML, /<button type="button" class="btn" data-dlg="cancel">Cancel<\/button><button type="button" class="btn danger" data-dlg="drop" aria-disabled="true">Drop 1\.0\.1<\/button>/);
});

test('D7 look: 480 px centred dialog, a sheet under 820 px full width minus 16 px, buttons 44 px; tokens only', () => {
  assert.match(CSS, /^\.dlg \{ width: 480px; max-width: 100%;[^}]*background: var\(--surface\);/m);
  assert.match(CSS, /^\.dlg-scrim \{ position: fixed; inset: 0;[^}]*align-items: center; justify-content: center; padding: 16px;/m);
  const phone = CSS.slice(CSS.lastIndexOf('@media', CSS.indexOf('.dlg-scrim { align-items: flex-end; padding: 8px; }')));
  assert.match(phone, /^@media \(max-width: 819\.98px\) \{\n {2}\.dlg-scrim \{ align-items: flex-end; padding: 8px; \}\n {2}\.dlg \{ width: 100%;/);
  assert.match(phone, /\.dlgbtns \.btn \{ width: 100%; justify-content: center; min-height: 44px; min-width: 44px; \}/);
  assert.match(phone, /\.btn\.dropbtn \{ min-height: 44px; min-width: 44px; \}/);
  assert.match(CSS, /^\.btn\.dropbtn \{ color: var\(--bad\); background: var\(--surface\);/m);
});

// ── D8: a dropped release on the page ──
test('D8 head: a grey banner "Dropped at 18:04 on 28 Dec by You. It was in build." and the reason as a quote; no Drop', () => {
  const d = { at: at(18, 4), why: 'Moving to major 2.', stage: 'build' };
  const g = page({ releases: [release('1.0.0', 'patched'), release('1.0.1', 'dropped', { dropped: d })] });
  const h = g.docHead(g.ctx.rel('1.0.1'));
  assert.match(h, /<div class="dropban" id="dropBan" tabindex="-1" role="note"><p>Dropped at 18:04 on 28 Dec by You\. It was in build\.<\/p><blockquote>Moving to major 2\.<\/blockquote><\/div>/);
  assert.doesNotMatch(h, /Drop release/);
  assert.equal(g.dayMon(new Date(2026, 0, 3, 9, 5).toISOString()), '3 Jan');
  assert.match(CSS, /^\.dropban \{[^}]*background: var\(--raised\); color: var\(--muted\);/m);
  // even on an old lib/ payload a dropped release draws its banner (it can only come from a 1.4.0 lib/)
  const old = page({ releaseDrop: false, releases: [release('1.0.1', 'dropped', { dropped: d })] });
  assert.match(old.docHead(old.ctx.rel('1.0.1')), /Dropped at 18:04/);
});

/** The agent rows of web/app.js in a vm (dock, cards, chips, sections, running count), with a dropped 1.0.1. */
function agentsVm(state) {
  const names = ['esc', 'hhmm', 'S', 'rel', 'agentsOf', 'agent', 'running', 'isActive', 'pausedWait', 'agStatus', 'working', 'finishing', 'pausedLine', 'warn', 'statusChip', 'waitsOn', 'taskChip', 'dock', 'agentCard', 'agentSections', 'stoppedSection'];
  const ctx = {
    JSON, Date, Set, Math, Number, String, data: { state }, ui: { drawer: null },
    logOf: () => [], avatar: () => '<img>', pname: (p) => p, href: (...a) => `#/${a.join('/')}`, todoBar: () => '', todoNow: () => null, shortLine: (l) => l.text, spent: () => '1 min', money: () => '', ago: () => 'now', jobText: () => 'T2 Fix', onYou: () => false,
  };
  vm.createContext(ctx);
  vm.runInContext(`${names.map(pick).join('\n')}\nthis.f = { ${names.filter((n) => /^[a-z]/.test(n)).join(', ')} };`, ctx);
  return ctx.f;
}
test('D8 agents: chip "stopped" grey, "Stopped: 1.0.1 was dropped", a "Stopped" heading, the dock line; never amber, never counted', () => {
  const state = {
    engine: {}, talks: [{ id: 'K1', status: 'open' }], questions: [], chat: [],
    releases: [{ ...release('1.0.1', 'dropped', { dropped: { at: at(18, 4), why: 'x', stage: 'build' } }), tasks: [{ id: 'T2', title: 'Fix', status: 'doing', agent: 'A27', deps: [], paths: [] }] }],
    agents: [AG('A27', 'stopped', '1.0.1', { stop_reason: 'dropped', talk: 'K1', inRoom: true }), AG('A28', 'stopped', '1.0.1', { stop_reason: 'dropped' })],
  };
  const f = agentsVm(state);
  const r = state.releases[0];
  assert.equal(f.waitsOn(state.agents[0]), 'Stopped: 1.0.1 was dropped');
  assert.equal(f.agStatus(state.agents[0]), 'stopped');
  assert.match(f.taskChip(r.tasks[0]), /<span class="chip ts" data-s="stopped">stopped<\/span>/, 'DEV group and task view');
  const card = f.agentCard(state.agents[0]);
  assert.match(card, /data-s="stopped"/);
  assert.match(card, /<div class="why paused">Stopped: 1\.0\.1 was dropped<\/div>/);
  assert.doesNotMatch(card, /Waits for a free place|class="warn"/);
  assert.match(f.stoppedSection(f.agentsOf(r)), /^<section><h3 class="h">Stopped<\/h3>/);
  assert.equal(f.agentSections(f.agentsOf(r)), '', 'not "On it now", not "Paused"');
  assert.equal(text(f.dock(r)), '1.0.1 was dropped at 18:04. No agent works on it.');
  assert.equal(f.running().length, 0, 'the badge and running count never count a stopped agent, even one marked in the room');
  assert.match(pick('releaseView'), /\$\{agentSections\(agentsOf\(r\)\)\}\$\{stoppedSection\(agentsOf\(r\)\)\}/);
  assert.match(pick('drawer'), /why && \(pausedWait\(a\) \|\| a\.status === 'stopped'\) \? `<div class="why paused">/, 'the agent view: grey');
  // the stopped chip has no colour rule of its own: the grey of idle chips
  assert.doesNotMatch(CSS, /data-s="stopped"/);
});

test('D8 home card, switcher, overview: a dropped release is skipped; "needs setup" still wins', () => {
  const g = vm.createContext({ Number, String, Set, Map, JSON, Math, Array, Object });
  vm.runInContext(`${['esc', 'SHORT', 'stageChip', 'projectLine'].map(pick).join('\n')}\nthis.projectLine = projectLine;`, g);
  assert.equal(g.projectLine({ enabled: true, release: { id: '1.1.0', stage: 'dropped' } }), 'No release yet');
  assert.equal(g.projectLine({ enabled: true, release: { id: '1.0.0', stage: 'patched' } }), 'Last: 1.0.0 achieved');
  assert.equal(g.projectLine({ enabled: true, setup: true, release: { id: '1.1.0', stage: 'dropped' } }), 'Setting up');
  const card = pick('projectsView');
  assert.match(card, /\$\{p\.setup \? '<span class="pill">needs setup<\/span>' : p\.release && p\.release\.stage !== 'dropped' \? `/);
  // the overview's release is the one in flight, else queued, else achieved: never a dropped one
  assert.doesNotMatch(APP.match(/^const current = [\s\S]*?;\n/m)[0], /dropped/);
});

// ── M4: Settings > Major ──
test('M4 open release: read-only with the release of refusal 4 (in flight, else the newest queued)', () => {
  const g = page({ releases: [release('1.0.0', 'patched'), release('1.0.1', 'build'), release('1.1.0', 'queued')] });
  const h = g.majorField({ major: 1 }, 'tip');
  assert.match(h, /id="pf-s-major" type="number" min="0" max="999" step="1" value="1" title="tip" readonly aria-readonly="true"/);
  assert.match(h, /<small class="faint" id="pf-major-line">Fixed while 1\.0\.1 is open \(build\)\. Drop it or let it finish to start a new major\.<\/small>/);
  const q = page({ releases: [release('1.0.0', 'achieved'), release('1.1.0', 'queued'), release('1.2.0', 'queued')] });
  assert.match(q.majorField({ major: 1 }, 'tip'), /Fixed while 1\.2\.0 is open \(queued\)\./);
});

test('M4 nothing open: editable, "Higher than 1 starts a new major: the next release is N.0.0." updated as typed', () => {
  const g = page({ releases: [release('1.0.0', 'patched'), release('1.0.1', 'dropped'), release('1.1.0', 'dropped')] });
  const h = g.majorField({}, 'tip');
  assert.doesNotMatch(h, /readonly|disabled/);
  assert.match(h, /value="1"/, 'no stored setting: the current major');
  assert.match(h, /Higher than 1 starts a new major: the next release is 2\.0\.0\./);
  const line = g.doc.el('small', { id: 'pf-major-line' });
  g.doc.byId.set('pf-major-line', line);
  for (const [typed, want] of [['3', 3], ['1', 2], ['0', 2], ['x', 2], ['12', 12]]) {
    g.doc.fire('input', { target: { id: 'pf-s-major', value: typed } });
    assert.equal(line.textContent, `Higher than 1 starts a new major: the next release is ${want}.0.0.`, typed);
  }
  assert.equal(g.ctx.ui.pform.majorRaw, '12', 'kept for the next redraw');
});

test('M4 offline: disabled, "Needs orch to be running"', () => {
  const g = page({ offline: true, releases: [release('1.0.0', 'achieved')] });
  const h = g.majorField({ major: 1 }, 'tip');
  assert.match(h, / disabled /);
  assert.match(h, /id="pf-major-line">Needs orch to be running</);
});

test('M4 save: unchanged sends no major; not higher is the page own refusal-3 text, no confirm; a non-number goes to the engine', () => {
  const save = pick('saveProject');
  assert.match(save, /if \(raw === String\(m\)\) delete settings\.major;/);
  assert.match(save, /else if \(MAJOR_RE\.test\(raw\) && Number\(raw\) <= m\) return majorErr\(majorNotHigher\(raw, m\)\);/);
  assert.match(save, /else if \(MAJOR_RE\.test\(raw\)\) \{ settings\.major = Number\(raw\); return openMajor\(Number\(raw\), \{ id, \.\.\.args \}\); \}/);
  assert.match(save, /r = await homeStrict\('project\.update', \{ id, \.\.\.args \}\)\.catch\(\(err\) => \{ majorErr\(err\?\.error \?\? 'Failed'\); return null; \}\);/);
  const g = page({ major: 2, releases: [release('2.0.0', 'achieved')] });
  assert.equal(g.majorNotHigher('1', 2), "Major 1 is not higher than this project's major 2: a new major must be higher.");
  const re = vm.runInContext('MAJOR_RE', g.ctx);
  for (const ok of ['0', '7', '999']) assert.ok(re.test(ok), ok);
  for (const bad of ['02', '1.5', '-1', '1000', 'x', '']) assert.ok(!re.test(bad), bad);
  // the error line shows at once, under the field, in --bad
  const line = g.doc.el('small', { id: 'pf-major-line' });
  line.parent = g.doc.body;
  g.doc.byId.set('pf-major-line', line);
  g.majorErr("Major 1 is not higher than this project's major 2: a new major must be higher.");
  const err = g.doc.getElementById('pf-major-err');
  assert.equal(err.textContent, "Major 1 is not higher than this project's major 2: a new major must be higher.");
  assert.ok(err.classList.contains('bad'));
  assert.match(CSS, /\.fl small\.bad \{ color: var\(--bad\); \}/);
  g.majorErr('');
  assert.equal(g.doc.getElementById('pf-major-err'), null);
});

test('M4 confirm: "Start major 2 for Alpha?", "Starting...", toast, the page copy says 2.0.0 at once', async () => {
  const g = page({ releases: [release('1.0.0', 'patched'), release('1.0.1', 'dropped')] });
  g.doc.byId.set('pf-s-major', g.doc.el('input', { id: 'pf-s-major' }));
  g.openMajor(2, { id: 'proja', settings: { major: 2, ship: '' } });
  const html = g.ctx.ui.dlg.el.innerHTML;
  assert.match(html, /<h2 id="dlgT">Start major 2 for Alpha\?<\/h2>/);
  assert.match(html, /<p id="dlgD">The next release is 2\.0\.0\. A major cannot go back down\.<\/p>/);
  assert.match(html, /<button type="button" class="btn" data-dlg="cancel">Cancel<\/button><button type="button" class="btn primary" data-dlg="major">Start major 2<\/button>/);
  const ans = g.later();
  g.click(g.btn('major'));
  g.click(g.btn('major'));
  assert.equal(g.calls.length, 1, 'one request');
  assert.deepEqual(JSON.parse(JSON.stringify(g.calls[0])), { scope: 'home', url: '/api/cmd', name: 'project.update', args: { id: 'proja', settings: { major: 2, ship: '' } } });
  assert.equal(g.btn('major').textContent, 'Starting...');
  ans.ok({ id: 'proja', major: 2, next: '2.0.0' });
  await tick(); await tick();
  assert.equal(g.ctx.ui.dlg, null);
  assert.deepEqual(g.toasts, [['Alpha is on major 2. Next release 2.0.0.', 3000]]);
  assert.equal(g.ctx.data.project.settings.major, 2);
  assert.equal(g.state.major, 2);
  assert.equal(g.ctx.projMajor(), 2, 'the Lead room text and "N more planned" read 2 from now');
  assert.equal(g.doc.activeElement?.id, 'pf-s-major', 'the focus goes back to the field, not the page top');
});

test('M4 refused after the confirm: the engine text under the field in --bad; Cancel and Escape send nothing', async () => {
  const g = page({ markOff: true, releases: [release('1.0.0', 'achieved')] });
  const field = g.doc.el('input', { id: 'pf-s-major' });
  g.doc.byId.set('pf-s-major', field);
  const line = g.doc.el('small', { id: 'pf-major-line' });
  line.parent = g.doc.body;
  g.doc.byId.set('pf-major-line', line);
  g.openMajor(2, { id: 'proja', settings: { major: 2 } });
  g.refuse('Release 1.1.0 is open (queued): drop it or let it finish before a new major.');
  g.click(g.btn('major'));
  await tick(); await tick();
  assert.equal(g.ctx.ui.dlg, null);
  assert.equal(g.doc.getElementById('pf-major-err').textContent, 'Release 1.1.0 is open (queued): drop it or let it finish before a new major.');
  assert.equal(g.doc.activeElement, field, 'focus back on the field');
  assert.deepEqual(g.toasts.map((t) => t[0]), ['Restart orch at normal priority to drop a release or set a new major.']);
  for (const how of ['cancel', 'escape']) {
    const h = page({ releases: [release('1.0.0', 'achieved')] });
    h.doc.byId.set('pf-s-major', h.doc.el('input', { id: 'pf-s-major' }));
    h.openMajor(3, { id: 'proja', settings: { major: 3 } });
    if (how === 'cancel') h.click(h.btn('cancel')); else h.key('Escape');
    assert.equal(h.ctx.ui.dlg, null);
    assert.equal(h.calls.length, 0, how);
  }
});

test('M4 old lib/ and no release: as today (the old field, Save, no confirm)', () => {
  const form = pick('projectForm');
  assert.match(form, /fixed \? ' <span class="chip">fixed<\/span>' : ''/);
  assert.match(pick('saveProject'), /if \(inProject && data\?\.releaseDrop && S\(\)\.releases\.length && 'major' in settings\) \{\n {4}const m = projMajor\(\) \?\? 1;/, 'the new rule only with a release on a 1.4.0 lib/');
});
