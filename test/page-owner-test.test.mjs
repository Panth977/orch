// P1-P5: home Settings > Owner-test runner (web/settings.js), and the C1 rule texts of web/app.js (1.6.0);
// D11: developer runs in the same list, and the texts that name QAQC and developers (1.8.0).
// web/settings.js runs in a vm with stand-ins for fetch, the page's dialog (web/app.js dlgOpen) and its toast; the
// real dialog, the 44 px hit area and the keyboard were checked in a browser (T2 remark).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'web/settings.js'), 'utf8');
const APP = fs.readFileSync(path.join(ROOT, 'web/app.js'), 'utf8');
const plain = (x) => JSON.parse(JSON.stringify(x));

const LINE = 'Lets QAQC and developers run their owner-only test scripts at normal priority in a closed run folder, instead of asking you in the room.';
const LIMITS = '2 at a time · 30 min (up to 60) · log 5 MB · kept 7 days · loopback only';
const DLG = "QAQC agents of a release in QAQC, and developers with a task in build, can then run test scripts at normal priority on a copy of the build or of the working tree, with no network beyond this machine's loopback and no access to your projects or orch data. To orch they stay agents.";

/** A fresh settings.js with a fetch that answers by `answer(args)`; every call is kept. */
function load(answer = () => ({ ok: true, body: { result: { key: 'ownerTests', value: 'on' } } })) {
  const calls = [];
  const gates = [];
  const ctx = vm.createContext({ URL, URLSearchParams, setTimeout, clearTimeout, calls });
  ctx.fetch = (url, o) => {
    const b = JSON.parse(o.body);
    calls.push({ url, ...b });
    const a = answer(b.args);
    if (a === 'throw') return Promise.reject(new Error('offline'));
    if (a === 'hold') return new Promise((ok) => gates.push(() => ok({ ok: true, json: async () => ({ result: { value: b.args.value } }) })));
    return Promise.resolve({ ok: a.ok, json: async () => a.body });
  };
  vm.runInContext(SRC, ctx);
  return { S: ctx.orchSettings, T: ctx.orchSettings._t, calls, gates, ctx };
}

/** The section's parts as drawOt reaches them, and a page ctx with a dialog and toast stand-in. */
function page(data, { offline = false, dialog = true } = {}) {
  const parts = { '[data-otstate]': { textContent: '' }, '[data-osot]': { html: '' } };
  const toasts = [];
  const dlg = { open: null, closed: 0 };
  const root = { parts, querySelector: (q) => parts[q] ?? null };
  const c = {
    data, offline, toast: (t) => toasts.push(t),
    put: (el, html) => { el.html = html; },
  };
  if (dialog) {
    c.dlgOpen = (html, kind, back, extra) => {
      const cancel = { focused: false, focus() { this.focused = true; } };
      dlg.open = { html, kind, back, ...extra, cancel, el: { querySelector: (q) => (q === '[data-dlg="cancel"]' ? cancel : null) } };
      return dlg.open;
    };
    c.dlgClose = () => { dlg.open = null; dlg.closed++; };
  }
  root.__osCtx = c;
  return { root, c, toasts, dlg, card: () => parts['[data-osot]'].html, line: () => parts['[data-otstate]'].textContent };
}
const NEW = (extra = {}) => ({ orch: { settings: {} }, ownerTestRunner: true, ownerTestRuns: [], ...extra });
const tick = () => new Promise((r) => setImmediate(r));

test('P1: the section is last, after Commit author, with its title, line, switch and limits line', () => {
  const { S, T } = load();
  assert.equal(T.SECTIONS.at(-1)[0], 'owner-tests');
  assert.equal(T.SECTIONS.at(-1)[1], 'Owner-test runner');
  assert.equal(T.SECTIONS.at(-1)[2], LINE);
  const html = S.view({});
  const at = html.indexOf('id="settings-owner-tests"');
  assert.ok(at > html.indexOf('id="os-commitAuthor"'), 'after Commit author');
  assert.ok(at > html.indexOf('id="settings-address"'), 'after every other section');
  assert.match(html, /href="#\/settings\/owner-tests"[^>]*>Owner-test runner<\/a>/);
  assert.match(html.slice(at), /^id="settings-owner-tests" data-ossec="owner-tests"><h3>Owner-test runner<\/h3><p class="otstate" data-otstate role="status"><\/p><p class="muted">Lets QAQC and developers run their owner-only test scripts at normal priority in a closed run folder, instead of asking you in the room\.<\/p><div class="card" data-osot><\/div><\/section>/);
  assert.equal(T.OT_TEXT.limits, LIMITS);
  const p = page(NEW());
  T.drawOt(p.root, p.c);
  assert.match(p.card(), /<button type="button" class="osw" role="switch" id="os-ownerTests" data-otsw aria-checked="false" aria-label="Owner-test runner"><\/button><span>Off<\/span>/);
  assert.ok(p.card().includes(`<p class="otlim">${LIMITS}</p>`));
  assert.equal(p.line(), '');
  // 44 x 44 px under 820 px: the switch button is 44 wide everywhere and 44 tall in the phone block.
  const css = SRC.slice(SRC.indexOf('const CSS = `'), SRC.indexOf('`;', SRC.indexOf('const CSS = `')));
  assert.match(css, /\.oset \.osw \{ position: relative; width: 44px;/);
  assert.match(css.slice(css.indexOf('@media (max-width: 819.98px)')), /\.oset \.osw \{ height: 44px; \}/);
});

test('P1: Off by default; only the stored "on" is On', () => {
  const { T } = load();
  for (const [v, on] of [[undefined, false], [null, false], ['off', false], ['on', true], ['ON', false], [true, false], ['yes', false], ['', false]]) assert.equal(T.otOn(v), on, String(v));
  for (const [v, word] of [[undefined, 'Off'], ['on', 'On'], ['off', 'Off']]) {
    const p = page(NEW({ orch: { settings: { ownerTests: v } } }));
    T.drawOt(p.root, p.c);
    assert.match(p.card(), new RegExp(`aria-checked="${word === 'On'}"[^>]*></button><span>${word}</span>`));
  }
});

test('P2: Off to On asks first: the dialog texts, Cancel focused first, Cancel and Escape send nothing', async () => {
  const { T, calls } = load();
  const p = page(NEW());
  T.drawOt(p.root, p.c);
  T.otPress(p.root);
  assert.ok(p.dlg.open, 'a dialog opened');
  assert.match(p.dlg.open.html, /role="dialog" aria-modal="true"/);
  assert.match(p.dlg.open.html, /<h2 id="dlgT">Turn on the owner-test runner\?<\/h2>/);
  assert.ok(p.dlg.open.html.includes(`<p id="dlgD">${DLG.replace("'", '&#39;')}</p>`));
  assert.match(p.dlg.open.html, /<button type="button" class="btn" data-dlg="cancel">Cancel<\/button><button type="button" class="btn primary" data-dlg="ot-on">Turn on<\/button>/);
  assert.ok(p.dlg.open.cancel.focused, 'Cancel has the focus');
  // Cancel, Escape and a click outside are web/app.js dlgClose: the opener's onAct never hears them.
  p.c.dlgClose();
  await tick();
  assert.equal(calls.length, 0);
  assert.match(p.card(), /aria-checked="false"/);
  // The real Cancel and Escape paths in web/app.js close without calling onAct.
  assert.match(APP, /if \(k === 'cancel'\) \{ if \(!ui\.dlg\?\.busy\) dlgClose\(\); return; \}/);
  assert.match(APP, /if \(e\.key === 'Escape'\) \{ e\.preventDefault\(\); e\.stopImmediatePropagation\(\); if \(!d\.busy\) dlgClose\(\); return; \}/);
  assert.match(APP, /if \(typeof ui\.dlg\?\.onAct === 'function'\) return ui\.dlg\.onAct\(k\);/);
  assert.match(APP, /function ctx\(\) \{\n {2}return \{[^}]*toast, dlgOpen, dlgClose \};/);
});

test('P2: Turn on sends exactly one settings.set ownerTests on and toasts; On to Off at once with no dialog', async () => {
  const { T, calls } = load((a) => ({ ok: true, body: { result: { key: 'ownerTests', value: a.value } } }));
  const p = page(NEW());
  T.drawOt(p.root, p.c);
  T.otPress(p.root);
  const d = p.dlg.open;
  d.onAct('ot-on');
  d.onAct('ot-on'); // a second press on Turn on
  T.otPress(p.root); // and one on the switch while it is out
  await tick(); await tick();
  assert.deepEqual(plain(calls), [{ url: '/api/cmd', name: 'settings.set', args: { key: 'ownerTests', value: 'on' } }]);
  assert.equal(p.dlg.open, null, 'the dialog closed');
  assert.deepEqual(p.toasts, ['Owner-test runner on']);
  assert.match(p.card(), /aria-checked="true"[^>]*><\/button><span>On<\/span>/, 'On until the payload brings it');
  // The payload has it now; On to Off: no dialog, one command, its toast.
  p.c.data = NEW({ orch: { settings: { ownerTests: 'on' } } });
  T.otPress(p.root);
  assert.equal(p.dlg.open, null, 'no dialog for Off');
  await tick(); await tick();
  assert.deepEqual(plain(calls.slice(1)), [{ url: '/api/cmd', name: 'settings.set', args: { key: 'ownerTests', value: 'off' } }]);
  assert.deepEqual(p.toasts, ['Owner-test runner on', 'Owner-test runner off']);
  assert.match(p.card(), /<span>Off<\/span>/);
});

test('P2: while the answer is out the switch shows the new side and ignores presses', async () => {
  const { T, calls, gates } = load(() => 'hold');
  const p = page(NEW({ orch: { settings: { ownerTests: 'on' } } }));
  T.drawOt(p.root, p.c);
  T.otPress(p.root);
  assert.match(p.card(), /aria-checked="false"[^>]*aria-busy="true"><\/button><span>Off<\/span>/);
  for (let i = 0; i < 5; i++) T.otPress(p.root);
  assert.equal(p.dlg.open, null, 'a press while pending opens nothing');
  assert.equal(calls.length, 1);
  gates[0]();
  await tick(); await tick();
  assert.doesNotMatch(p.card(), /aria-busy/);
  assert.deepEqual(p.toasts, ['Owner-test runner off']);
});

test('P2: a refusal puts the switch back and toasts the refusal text', async () => {
  const REF = 'Only the owner can turn the owner-test runner on or off, on the page or from their own terminal.';
  const { T } = load(() => ({ ok: false, body: { error: REF } }));
  const p = page(NEW());
  T.drawOt(p.root, p.c);
  T.otPress(p.root);
  p.dlg.open.onAct('ot-on');
  assert.match(p.card(), /aria-checked="true"/, 'the new side while it is out');
  await tick(); await tick();
  assert.match(p.card(), /aria-checked="false"[^>]*><\/button><span>Off<\/span>/);
  assert.deepEqual(p.toasts, [REF]);
  // The engine gone mid-send: back too, with the offline words.
  const g = load(() => 'throw');
  const q = page(NEW({ orch: { settings: { ownerTests: 'on' } } }));
  g.T.otPress(q.root);
  await tick(); await tick();
  assert.match(q.card(), /<span>On<\/span>/);
  assert.deepEqual(q.toasts, ['Needs orch to be running']);
});

test('P3: every run state with its words and colour token, 24-hour times', () => {
  const { T } = load();
  const t = (h, m, s = 0) => new Date(2026, 11, 27, h, m, s).toISOString();
  const now = new Date(2026, 11, 27, 18, 30, 40).getTime();
  const rows = [
    [{ state: 'queued' }, 'waiting for a place', '--warn'],
    [{ state: 'running', startedAt: t(18, 28, 10) }, 'running · 2 min', '--accent'],
    [{ state: 'passed', startedAt: t(18, 0, 0), endedAt: t(18, 4, 12) }, 'passed · 4 min 12 s · 18:04', '--ok'],
    [{ state: 'failed', exit: 1, startedAt: t(17, 49), endedAt: t(17, 50) }, 'failed · exit 1 · 17:50', '--bad'],
    [{ state: 'timed-out', startedAt: t(15, 40), endedAt: t(16, 10, 1) }, 'timed out · 30 min · 16:10', '--bad'],
    [{ state: 'stopped', startedAt: t(15, 0), endedAt: t(15, 2) }, 'stopped · 15:02', '--text3'],
  ];
  for (const [r, words, col] of rows) {
    assert.equal(T.otWords(r, now), words, r.state);
    assert.equal(T.OT_COLOUR[r.state], col, r.state);
    const html = T.otRunsHtml([{ id: 'OT1', project: 'alpha', projectName: 'Alpha', release: '2.0.0', script: 'gate.sh', queuedAt: t(1, 0), ...r }], now);
    assert.ok(html.includes(`<span class="ots" data-otrun="${r.state}" style="color: var(${col})">${words}</span>`), html);
  }
  assert.equal(T.otWords({ state: 'timed-out', timeoutMin: 45, startedAt: t(1, 0), endedAt: t(1, 45, 3) }, now), 'timed out · 45 min · 01:45');
  assert.equal(T.otDur(40000), '40 s');
  assert.equal(T.otDur(252000), '4 min 12 s');
  assert.equal(T.otDur(1800000), '30 min');
  assert.equal(T.otDur(-5), '0 s');
  assert.equal(T.otRunsHtml([]), '<p class="otnone">No owner-test runs yet.</p>');
  assert.match(SRC, /\.oset \.otnone \{ margin: 0; color: var\(--text3\);/, 'none is grey');
});

test('P3: newest first by queuedAt, at most 5, "OTn · <project name> <version> · <script>", a click opens its release thread', () => {
  const { T } = load();
  const runs = Array.from({ length: 7 }, (_, i) => ({ id: `OT${i + 1}`, project: i % 2 ? 'beta' : 'alpha', projectName: i % 2 ? 'Beta' : 'Alpha', release: `1.${i}.0`, script: 'gate.sh', state: 'passed', queuedAt: new Date(2026, 11, 27, 10, i).toISOString(), startedAt: new Date(2026, 11, 27, 10, i).toISOString(), endedAt: new Date(2026, 11, 27, 10, i, 30).toISOString() }));
  const html = T.otRunsHtml([runs[2], runs[6], runs[0], runs[4], runs[1], runs[5], runs[3]]);
  const ids = [...html.matchAll(/data-key="(OT\d)"/g)].map((m) => m[1]);
  assert.deepEqual(ids, ['OT7', 'OT6', 'OT5', 'OT4', 'OT3']);
  assert.match(html, /<li data-key="OT7"><a href="\/p\/alpha\/#\/r\/1\.6\.0\/thread"><span class="otn">OT7 · Alpha 1\.6\.0 · gate\.sh<\/span>/);
  assert.match(html, /<a href="\/p\/beta\/#\/r\/1\.5\.0\/thread"><span class="otn">OT6 · Beta 1\.5\.0 · gate\.sh<\/span>/);
  // project as { id, name } too; names are escaped
  assert.match(T.otRunsHtml([{ id: 'OT9', project: { id: 'a b', name: 'A<b>' }, release: '2.0.0', script: 'x.sh', state: 'queued', queuedAt: 'z' }]), /href="\/p\/a%20b\/#\/r\/2\.0\.0\/thread"><span class="otn">OT9 · A&lt;b&gt; 2\.0\.0 · x\.sh<\/span>/);
});

test('P3: a run state change shows at the next bind, no reload', () => {
  const { T } = load();
  const run = { id: 'OT3', project: 'alpha', projectName: 'Alpha', release: '2.0.0', script: 'gate.sh', state: 'queued', queuedAt: '2026-12-27T10:00:00Z' };
  const p = page(NEW({ ownerTestRuns: [run] }));
  T.drawOt(p.root, p.c);
  assert.match(p.card(), /waiting for a place/);
  p.c.data = NEW({ ownerTestRuns: [{ ...run, state: 'failed', exit: 2, startedAt: '2026-12-27T10:00:00Z', endedAt: '2026-12-27T10:01:00Z' }] });
  T.drawOt(p.root, p.c);
  assert.match(p.card(), /failed · exit 2 · \d\d:\d\d/);
  clearTimeout(T.st.ot.tick);
});

test('P4: every state of the section, with its exact line', () => {
  const { T } = load();
  const cases = [
    ['before the first payload', null, false, 'Loading...', null],
    ['old engine', { orch: { settings: { ownerTests: 'on' } } }, false, 'Restart orch to use the owner-test runner.', 'disabled'],
    ['offline', NEW(), true, 'Needs orch to be running', 'disabled'],
    ['agent mark off', NEW({ markOff: true }), false, 'Restart orch at normal priority to use the owner-test runner.', 'disabled'],
    ['ready', NEW(), false, '', 'enabled'],
    // 1.10.0 S6: with the owner rule for every key the section keeps its own lines, never the shared one.
    ['owner rule, agent mark off', NEW({ settingsOwnerRule: true, markOff: true }), false, 'Restart orch at normal priority to use the owner-test runner.', 'disabled'],
    ['owner rule, mark on', NEW({ settingsOwnerRule: true }), false, '', 'enabled'],
  ];
  for (const [name, data, offline, line, sw] of cases) {
    const p = page(data, { offline });
    T.drawOt(p.root, p.c);
    assert.equal(p.line(), line, name);
    if (sw === null) assert.equal(p.card(), '', `${name}: no switch`);
    else assert.equal(/ disabled><\/button>/.test(p.card()), sw === 'disabled', name);
    // a press on a disabled switch sends and opens nothing
    if (sw === 'disabled') { T.otPress(p.root); assert.equal(p.dlg.open, null, name); }
  }
  // The old engine shows the stored value.
  const p = page({ orch: { settings: { ownerTests: 'on' } } });
  T.drawOt(p.root, p.c);
  assert.match(p.card(), /aria-checked="true"[^>]*disabled><\/button><span>On<\/span>/);
});

test('P4 W1: today\'s payload (no ownerTestRunner, no ownerTestRuns) draws the disabled section and no list', () => {
  const { T } = load();
  const p = page({ orch: { settings: { model: 'opus' } } });
  T.drawOt(p.root, p.c);
  assert.equal(p.line(), 'Restart orch to use the owner-test runner.');
  assert.match(p.card(), /aria-checked="false"[^>]*disabled><\/button><span>Off<\/span><\/div><p class="otlim">/);
  assert.doesNotMatch(p.card(), /otruns|otnone/, 'no list');
  // with the field: the list (or its none line) is drawn
  const q = page(NEW());
  T.drawOt(q.root, q.c);
  assert.match(q.card(), /No owner-test runs yet\./);
});

test('P2: with an app.js from before 1.6.0 (no dlgOpen) the switch asks with confirm, and sends only on yes', async () => {
  for (const yes of [false, true]) {
    const { T, calls, ctx } = load();
    const asked = [];
    ctx.confirm = (t) => { asked.push(t); return yes; };
    const p = page(NEW(), { dialog: false });
    T.otPress(p.root);
    await tick(); await tick();
    assert.equal(asked[0], `Turn on the owner-test runner?\n\n${DLG}`);
    assert.deepEqual(plain(calls.map((c) => c.args)), yes ? [{ key: 'ownerTests', value: 'on' }] : []);
  }
});

test('P5: the R6 line needs nothing new on the page (an orch line is a plain thread message)', () => {
  assert.doesNotMatch(APP, /ownerTest/, 'web/app.js has no owner-test view, rail entry or chip');
});

test('C1: the release view legend and the QAQC section state the 1.5.0 rule', () => {
  assert.match(APP, /\['developer', 'Lessons', 'after a QAQC report with a real failure \(broken, data or security\), or a real owner bug\.'\]/);
  assert.ok(APP.includes('Only a real failure (broken, data or security) fails an aspect and opens a patch; the rest goes to jo later.'));
  for (const dir of ['web', 'docs', 'roles', 'skills', 'templates']) {
    const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'vendor' ? [] : walk(path.join(d, e.name))) : [path.join(d, e.name)]));
    for (const f of walk(path.join(ROOT, dir))) {
      if (!/\.(js|mjs|html|md|css)$/.test(f)) continue;
      const s = fs.readFileSync(f, 'utf8');
      assert.ok(!s.includes('after every QAQC report') && !s.includes('major failure opens'), path.relative(ROOT, f));
    }
  }
});

test('D11: the description and the Turn on dialog name QAQC and developers, word for word (M1132)', async () => {
  assert.equal(LINE, 'Lets QAQC and developers run their owner-only test scripts at normal priority in a closed run folder, instead of asking you in the room.');
  assert.equal(DLG, "QAQC agents of a release in QAQC, and developers with a task in build, can then run test scripts at normal priority on a copy of the build or of the working tree, with no network beyond this machine's loopback and no access to your projects or orch data. To orch they stay agents.");
  const { T } = load();
  assert.equal(T.SECTIONS.at(-1)[2], LINE);
  assert.equal(T.OT_TEXT.dlgBody, DLG);
  assert.equal(T.OT_TEXT.dlgTitle, 'Turn on the owner-test runner?', 'title stays as 1.6.x');
  const p = page(NEW());
  T.drawOt(p.root, p.c);
  T.otPress(p.root);
  assert.ok(p.dlg.open.html.includes(`<p id="dlgD">${DLG.replace("'", '&#39;')}</p>`) || p.dlg.open.html.includes(`<p id="dlgD">${DLG}</p>`), p.dlg.open.html);
  assert.match(p.dlg.open.html, /data-dlg="cancel">Cancel<\/button><button type="button" class="btn primary" data-dlg="ot-on">Turn on<\/button>/);
  // No text left in the section that says only QAQC runs owner tests.
  assert.doesNotMatch(SRC, /Lets QAQC run its|QAQC agents of a release in QAQC can then/);
});

test('D11: a developer run shows "T2 developer", a QAQC run its aspect, a role-less item the 1.6.x row', () => {
  const { T } = load();
  const t = (h, m, s = 0) => new Date(2026, 11, 28, h, m, s).toISOString();
  const now = new Date(2026, 11, 28, 18, 30, 0).getTime();
  const base = { project: 'alpha', projectName: 'Alpha', script: 'gate.sh' };
  const runs = [
    { ...base, id: 'OT8', release: '1.8.0', role: 'developer', task: 'T3', source: 'working-tree', aspect: null, script: 'check.mjs', state: 'running', queuedAt: t(18, 28), startedAt: t(18, 29) },
    { ...base, id: 'OT7', release: '1.8.0', role: 'developer', task: 'T2', source: 'working-tree', aspect: null, state: 'passed', queuedAt: t(18, 0), startedAt: t(18, 0), endedAt: t(18, 4, 12) },
    { ...base, id: 'OT6', release: '1.7.2', role: 'qaqc', task: null, source: 'build', aspect: 'behaviour', state: 'passed', queuedAt: t(4, 24), startedAt: t(4, 24, 30), endedAt: t(4, 58, 20) },
    { ...base, id: 'OT5', release: '1.7.2', aspect: 'behaviour', state: 'stopped', queuedAt: t(4, 0), startedAt: t(4, 1), endedAt: t(4, 21) },
  ];
  const html = T.otRunsHtml(runs, now);
  const rows = [...html.matchAll(/<li data-key="(OT\d)"><a href="([^"]+)"><span class="otn">([^<]*)<\/span><span class="ots"[^>]*>([^<]*)<\/span>/g)].map((m) => [m[1], m[2], `${m[3]} ${m[4]}`]);
  assert.deepEqual(rows, [
    ['OT8', '/p/alpha/#/r/1.8.0/thread', 'OT8 · Alpha 1.8.0 · T3 developer · check.mjs running · 1 min'],
    ['OT7', '/p/alpha/#/r/1.8.0/thread', 'OT7 · Alpha 1.8.0 · T2 developer · gate.sh passed · 4 min 12 s · 18:04'],
    ['OT6', '/p/alpha/#/r/1.7.2/thread', 'OT6 · Alpha 1.7.2 · behaviour · gate.sh passed · 33 min 50 s · 04:58'],
    ['OT5', '/p/alpha/#/r/1.7.2/thread', 'OT5 · Alpha 1.7.2 · gate.sh stopped · 04:21'],
  ]);
  assert.equal(T.otWho({ role: 'developer', task: 'T2' }), 'T2 developer');
  assert.equal(T.otWho({ role: 'developer', task: null }), 'developer', 'a developer run with no task still says developer');
  assert.equal(T.otWho({ role: 'qaqc', aspect: 'security' }), 'security');
  assert.equal(T.otWho({ role: 'qaqc' }), '', 'a QAQC item with no aspect draws the 1.6.x row');
  assert.equal(T.otWho({ aspect: 'behaviour' }), '', 'no role: as 1.6.x');
  assert.equal(T.otWho({ role: 'x<b>', task: 'T<1>' }), '');
  // Fields are escaped: a task text cannot add markup.
  assert.ok(T.otRunsHtml([{ ...base, id: 'OT1', release: '1.8.0', role: 'developer', task: 'T<1>', state: 'queued', queuedAt: 'a' }]).includes('OT1 · Alpha 1.8.0 · T&lt;1&gt; developer · gate.sh'));
});

test('D11 W1: a 1.7.2-shaped payload (no role, task or source) draws the section and its 1.6.x rows', () => {
  const { T } = load();
  const old = NEW({ ownerTestRuns: [{ id: 'OT6', project: 'alpha', projectName: 'Alpha', release: '1.7.2', aspect: 'behaviour', script: 'gate.sh', state: 'passed', exit: 0, queuedAt: '2026-12-28T04:24:00.000Z', startedAt: '2026-12-28T04:24:30.000Z', endedAt: '2026-12-28T04:58:20.000Z', timeoutMin: 60 }] });
  const p = page(old);
  T.drawOt(p.root, p.c);
  assert.match(p.card(), /<span class="otn">OT6 · Alpha 1\.7\.2 · gate\.sh<\/span>/);
  assert.match(p.card(), /aria-checked="false"/);
  assert.equal(p.line(), '');
});
