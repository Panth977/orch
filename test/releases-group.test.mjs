// 1.3.0 R1-R4 (knowledge/releases/1.3.0/releases-and-boxes.html, the owner's C68): the Releases group has no roadmap
// bar; one row per minor ("1.2.x") with its v rows inside, newest first; a minor row shows its newest release's chip
// and its label opens that release's document; what is open follows the stage, and the owner's toggles are kept on
// the device until that release's stage changes. The sidebar code is read out of web/app.js and run in a vm.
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
/** The lines that read the kept groups at load (orch.groups.<project>). */
const loadLines = () => APP.split('\n').filter((l) => l.startsWith('try { const g = JSON.parse(localStorage.getItem(GROUPS_KEY)')).join('\n');

const R = (id, stage, title = null) => {
  const p = Number(id.split('.')[2]);
  return { id, stage, title: title ?? `Title ${id}`, kind: p ? 'patch' : 'major', parent: p ? id.replace(/\d+$/, String(p - 1)) : null, tasks: [], qaqc: [], thread: [], doc: `knowledge/releases/${id}/index.html` };
};
// 1.0.0-1.0.3, 1.1.0-1.1.1, 1.2.0-1.2.3 achieved or patched, 1.3.0 building
const HISTORY = () => [
  R('1.0.0', 'patched', 'First'), R('1.0.1', 'patched'), R('1.0.2', 'patched'), R('1.0.3', 'achieved'),
  R('1.1.0', 'patched', 'Safe and clean 1.0'), R('1.1.1', 'achieved'),
  R('1.2.0', 'patched', 'A better-looking page'), R('1.2.1', 'patched'), R('1.2.2', 'patched'), R('1.2.3', 'achieved'),
  R('1.3.0', 'build', 'One Send and live agents'),
];

function sidebar(releases, { store = new Map(), roadmap = { n: 4 }, major, from, real = false } = {}) {
  const state = { releases, chat: [], agents: [], talks: [], leadMessages: [], engine: {}, roadmap, rnd: { folders: [] }, ...(major != null ? { major } : {}), ...(from ? { setup: { done: true, from } } : {}) };
  const ctx = {
    PROJ: 'proja', DEMO: false, HOME: false, data: { state },
    ui: { open: new Set(), shut: new Set(), route: ['chat'], memHas: false, relStage: {} },
    S: () => state, localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
    IN_FLIGHT: ['planning', 'tasking', 'build', 'qaqc', 'deploy', 'knowledge'],
    SHORT: { queued: 'Queued', planning: 'Planning', tasking: 'Tasking', build: 'Build', qaqc: 'QAQC', deploy: 'Deploy', knowledge: 'Knowledge', achieved: 'Achieved', patched: 'Patched', dropped: 'Dropped' },
    pagesFor: () => [], dirOf: (x) => x, pageName: (x) => x, agentsOf: () => [], openRemarks: () => [], waitsOn: () => '', count: () => '', taskChip: () => '', verdictChip: () => '', statusChip: () => '', deployGroup: () => '',
    ic: () => '<svg></svg>', warn: () => '', fresh: () => false, setupSession: () => null, openTalks: () => [], leadUnread: () => 0, leadWaiting: () => [], threadTree: () => '', majors: () => releases.filter((r) => r.kind === 'major'),
    patchesOf: (id) => releases.filter((r) => r.parent === id), ...(real ? {} : { planned: () => [] }), PERSONAS: [], pname: (p) => p, avatar: () => '', cap99: String, WAND: '', FOLDER: '', TTS_NAME: {},
    store,
  };
  vm.createContext(ctx);
  vm.runInContext([
    'const GROUPS_KEY = `orch.groups.${PROJ}`;', loadLines(),
    ...(real ? ['nextVersion', 'plannedOf', 'projMajor', 'planned'].map(pick) : []),
    ...['esc', 'href', 'ver', 'stageChip', 'CHEV', 'sel', 'node', 'group', 'RELKEY', 'KEPT', 'isOpen', 'keptKey', 'saveGroups', 'toggleGroup', 'keyStage', 'relForget', 'relOpen', 'minorsOf', 'minorNodes', 'releaseNodes', 'projectTree'].map(pick),
    'globalThis.api = { projectTree, minorsOf, toggleGroup, isOpen, relForget };',
  ].join('\n'), ctx);
  return ctx;
}
/** The groups drawn: [key, open, label link, chip] in page order. */
const groups = (html) => [...html.matchAll(/<div class="grp( open)? (minor|rel(?: patch)?)" data-key="g:([^"]+)">.*?<a class="gname" href="([^"]+)"[^>]*><span class="lbl"><b class="v">([^<]+)<\/b>.*?<span class="rt"><span class="chip st" data-st="([^"]+)">/g)].map((m) => ({ key: m[3], open: !!m[1], href: m[4], label: m[5], st: m[6] }));
const minors = (html) => groups(html).filter((g) => g.key.startsWith('mi:'));

test('R1: no roadmap bar anywhere: not in the sidebar, the overview or the stylesheet', () => {
  const html = sidebar(HISTORY()).api.projectTree();
  assert.doesNotMatch(html, /rmbar|class="rm"|class="cell"/);
  assert.doesNotMatch(APP, /roadmapBar|rmbar/);
  assert.doesNotMatch(CSS, /\.rmbar|^\.rm \{/m);
  assert.match(html, /roadmap \d+ of 4/, 'the head keeps "roadmap N of M"');
});

test('R2: one row per minor, newest first; 1.2.x holds v3, v2, v1, v0 with their own chips', () => {
  const html = sidebar(HISTORY()).api.projectTree();
  assert.deepEqual(minors(html).map((g) => g.label), ['1.3.x', '1.2.x', '1.1.x', '1.0.x']);
  const g = groups(html);
  const at = g.findIndex((x) => x.key === 'mi:1.2');
  assert.deepEqual(g.slice(at + 1, at + 5).map((x) => [x.key, x.label, x.st]), [['r:1.2.3', 'v3', 'achieved'], ['r:1.2.2', 'v2', 'patched'], ['r:1.2.1', 'v1', 'patched'], ['r:1.2.0', 'v0', 'patched']]);
  // the minor row: its .0's title; a v row: its own title muted, named in full for a reader
  assert.match(html, /<b class="v">1\.2\.x<\/b> <span class="muted">A better-looking page<\/span>/);
  assert.match(html, /href="#\/r\/1\.2\.3\/doc" title="1\.2\.3 Patch of 1\.2\.2" aria-label="1\.2\.3 Patch of 1\.2\.2"><span class="lbl"><b class="v">v3<\/b> <span class="muted">Patch of 1\.2\.2<\/span>/);
  // a minor with only its .0 still gets a minor row with one v0
  const one = minors(sidebar([R('2.0.0', 'build', 'Two')]).api.projectTree());
  assert.deepEqual(one.map((x) => x.label), ['2.0.x']);
  assert.match(sidebar([R('2.0.0', 'build', 'Two')]).api.projectTree(), /<b class="v">v0<\/b>/);
});

test('R3: a minor shows its newest release chip; a failed release being patched shows the patch\'s chip', () => {
  const html = sidebar(HISTORY()).api.projectTree();
  const g = groups(html);
  for (const [i, m] of g.entries()) if (m.key.startsWith('mi:')) assert.equal(m.st, g[i + 1].st, `${m.label} equals its newest v row`);
  assert.deepEqual(minors(html).map((m) => m.st), ['build', 'achieved', 'achieved', 'achieved']);
  const failed = minors(sidebar([R('1.3.0', 'patched', 'One Send'), R('1.3.1', 'build')]).api.projectTree());
  assert.deepEqual(failed.map((m) => [m.label, m.st]), [['1.3.x', 'build']], 'never the red PATCHED of the failed one');
});

test('R3: the label opens the newest release\'s document; the chevron only opens or closes', () => {
  const html = sidebar(HISTORY()).api.projectTree();
  assert.deepEqual(minors(html).map((m) => m.href), ['#/r/1.3.0/doc', '#/r/1.2.3/doc', '#/r/1.1.1/doc', '#/r/1.0.3/doc']);
  const head = html.match(/data-key="g:mi:1\.2"><div class="node gh"[^>]*>(<button[^>]*>)/)[1];
  assert.match(head, /^<button class="tw" type="button" data-toggle="mi:1\.2" aria-expanded="false" aria-label="Open or close">$/, 'a button, no link');
  assert.match(html, /data-key="g:r:1\.2\.3">.*?<a class="gname" href="#\/r\/1\.2\.3\/doc"/, 'a v row\'s label opens its document');
  assert.match(CSS, /\.node, \.node > a[^{]*\{[^}]*min-height: 44px/, '44 px rows under 820 px (1.2.0)');
});

test('R4: the states: no release yet, one release open, nothing open', () => {
  const none = sidebar([]).api.projectTree();
  assert.match(none, /No release yet/);
  assert.equal(minors(none).length, 0, 'no minor rows');
  // one open (building): its minor and its v row open, every other minor closed
  const open = groups(sidebar(HISTORY()).api.projectTree());
  assert.deepEqual(open.filter((g) => g.key.startsWith('mi:')).map((g) => [g.label, g.open]), [['1.3.x', true], ['1.2.x', false], ['1.1.x', false], ['1.0.x', false]]);
  assert.equal(open.find((g) => g.key === 'r:1.3.0').open, true);
  // a queued release counts as open too
  const queued = groups(sidebar([...HISTORY().slice(0, -1), R('1.3.0', 'queued', 'Next')]).api.projectTree());
  assert.equal(queued.find((g) => g.key === 'mi:1.3').open, true);
  // nothing open: the newest minor open, its newest v closed, the rest closed
  const idle = groups(sidebar(HISTORY().slice(0, -1)).api.projectTree());
  assert.deepEqual(idle.filter((g) => g.key.startsWith('mi:')).map((g) => [g.label, g.open]), [['1.2.x', true], ['1.1.x', false], ['1.0.x', false]]);
  assert.equal(idle.find((g) => g.key === 'r:1.2.3').open, false);
});

test('R4: the owner\'s toggles are kept on the device (orch.groups.<project>) until that release\'s stage changes', () => {
  const store = new Map();
  const rels = HISTORY();
  const a = sidebar(rels, { store });
  a.api.toggleGroup('mi:1.1'); // opened by the owner
  a.api.toggleGroup('mi:1.3', true); // the open one, closed by the owner
  const kept = JSON.parse(store.get('orch.groups.proja'));
  assert.deepEqual(kept.stages, { 'mi:1.1': 'achieved', 'mi:1.3': 'build' });
  assert.ok(kept.open.includes('mi:1.1') && kept.shut.includes('mi:1.3'));
  // a reload: the same rows
  const b = sidebar(rels, { store });
  let g = groups(b.api.projectTree());
  assert.equal(g.find((x) => x.key === 'mi:1.1').open, true);
  assert.equal(g.find((x) => x.key === 'mi:1.3').open, false);
  // 1.3.0 moves on to QAQC: that toggle is dropped and the default holds again; 1.1.x is unchanged and stays
  rels.at(-1).stage = 'qaqc';
  const c = sidebar(rels, { store });
  g = groups(c.api.projectTree());
  assert.equal(g.find((x) => x.key === 'mi:1.3').open, true);
  assert.equal(g.find((x) => x.key === 'mi:1.1').open, true);
  assert.deepEqual(JSON.parse(store.get('orch.groups.proja')).stages, { 'mi:1.1': 'achieved' });
  // a release row opened only by going to it (a link) is not kept
  const d = sidebar(rels, { store });
  d.ui.open.add('r:1.0.2');
  d.api.toggleGroup('sec:memory');
  assert.ok(!JSON.parse(store.get('orch.groups.proja')).open.includes('r:1.0.2'));
});

// ── 1.4.0 C3: "N more planned" with the project's real major; dropped releases not counted, their numbers skipped ──
const planLine = (html) => html.match(/<span class="lbl">(\d+ more planned · [^<]+)<\/span>/)?.[1] ?? null;
const headCount = (html) => html.match(/roadmap (\d+) of (\d+)/)?.slice(1).map(Number) ?? null;
test('C3: "N more planned · <version>": the next feature version (D6, M3), then one minor each', () => {
  const rows = [
    // [what, releases, roadmap, major, from, line]
    ['major 0, roadmap 2, 0.5.0 open', [R('0.5.0', 'build')], 2, 0, '0.4.0', '1 more planned · 0.6.0'],
    ['major 1, roadmap 7, 1.0 to 1.3 made, nothing open', [R('1.0.0', 'achieved'), R('1.1.0', 'patched'), R('1.1.1', 'achieved'), R('1.2.0', 'achieved'), R('1.3.0', 'achieved')], 7, 1, null, '3 more planned · 1.4.0 to 1.6.0'],
    ['major 1, 1.0.0 achieved, 1.1.0 dropped, roadmap 3', [R('1.0.0', 'achieved'), R('1.1.0', 'dropped')], 3, 1, null, '2 more planned · 1.2.0 to 1.3.0'],
    ['just moved to major 2, roadmap 3, two 1.x minors made', [R('1.0.0', 'achieved'), R('1.1.0', 'achieved')], 3, 2, null, '1 more planned · 2.0.0'],
  ];
  for (const [what, rels, n, major, from, line] of rows) {
    const html = sidebar(rels, { roadmap: { n }, major, from, real: true }).api.projectTree();
    assert.equal(planLine(html), line, what);
    assert.doesNotMatch(html, /5\.\d+\.0/, `${what}: never the fixed major 5`);
  }
  // the dropped one is not counted in "roadmap N of M" either
  assert.deepEqual(headCount(sidebar([R('1.0.0', 'achieved'), R('1.1.0', 'dropped')], { roadmap: { n: 3 }, major: 1, real: true }).api.projectTree()), [1, 3]);
  // the project's setting wins over the state's copy (home's project.update writes the setting first)
  const g = sidebar([R('1.0.0', 'achieved')], { roadmap: { n: 2 }, major: 1, real: true });
  g.data.project = { settings: { major: 3 } };
  assert.equal(planLine(g.api.projectTree()), '1 more planned · 3.0.0');
});

test('C3: roadmap met: no "more planned" line, as today', () => {
  const html = sidebar([R('1.0.0', 'achieved'), R('1.1.0', 'achieved')], { roadmap: { n: 2 }, major: 1, real: true }).api.projectTree();
  assert.equal(planLine(html), null);
  assert.doesNotMatch(html, /more planned/);
});

// ── 1.4.0 D8: a dropped release in the Releases group ──
test('D8: a dropped v row has the grey DROPPED chip and is never open by default; its rows stay inside', () => {
  const html = sidebar([R('1.0.0', 'patched', 'First'), R('1.0.1', 'dropped'), R('1.1.0', 'dropped', 'Second page')]).api.projectTree();
  const g = groups(html);
  const v = g.find((x) => x.key === 'r:1.0.1');
  assert.equal(v.st, 'dropped');
  assert.equal(v.open, false);
  assert.match(html, /<span class="chip st" data-st="dropped">Dropped<\/span>/, 'DROPPED: the chip is uppercase by CSS');
  assert.match(CSS, /^\.chip\.st\[data-st="dropped"\] \{ color: var\(--muted\); background: var\(--raised\);/m, '--muted on --raised');
  assert.match(CSS, /^\.node:has\(> \.rt > \.chip\.st\[data-st="dropped"\]\) \.lbl \.v \{ color: var\(--muted\); \}/m, 'its title muted');
});

test('D8: a minor row takes the chip of its newest release: DROPPED when that one is dropped', () => {
  const html = sidebar([R('1.0.0', 'patched', 'First'), R('1.0.1', 'dropped'), R('1.1.0', 'dropped', 'Second page')]).api.projectTree();
  assert.deepEqual(minors(html).map((x) => [x.label, x.st]), [['1.1.x', 'dropped'], ['1.0.x', 'dropped']]);
});

test('D8 "Nothing open": with only achieved, patched and dropped releases the newest minor is open, its v rows closed', () => {
  const html = sidebar([R('1.0.0', 'patched', 'First'), R('1.0.1', 'achieved'), R('1.1.0', 'dropped', 'Second page')]).api.projectTree();
  const g = groups(html);
  assert.deepEqual(minors(html).map((x) => [x.label, x.open]), [['1.1.x', true], ['1.0.x', false]]);
  assert.equal(g.find((x) => x.key === 'r:1.1.0').open, false, 'a dropped release is not open');
  // with a queued release beside the dropped ones, that minor opens (dropped is not open, queued is)
  const q = sidebar([R('1.0.0', 'achieved'), R('1.1.0', 'dropped'), R('1.2.0', 'queued')]).api.projectTree();
  assert.deepEqual(minors(q).map((x) => [x.label, x.open]), [['1.2.x', true], ['1.1.x', false], ['1.0.x', false]]);
});
