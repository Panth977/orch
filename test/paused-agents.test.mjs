// 1.2.10 P1-P6, F1-F2 (knowledge/releases/1.2.10/index.html, F160): on a paused project an agent with status queued
// or resume reads "Paused" (its own text, chip "paused", no dock row, no work), and while agents with a live process
// end their run after Pause the engine line and the dock's first line read "Pausing · N finishing". The views are read
// out of web/app.js by name and run in a vm over the F160 probe's seed: Alpha set up, release 1.0.1 in build, engine
// paused, A27 developer on T2 with status resume and no pid, A28 with status queued.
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
// The line of take() that makes an agent standing by in the room (status running, open talk with asks_at) waiting.
const ROOM_LINE = APP.split('\n').find((l) => l.trim().startsWith("for (const t of data.state.talks ?? []) if (t.status === 'open' && t.asks_at)"));

const NAMES = ['esc', 'S', 'rel', 'agentsOf', 'agent', 'running', 'isActive', 'pausedWait', 'agStatus', 'working', 'finishing', 'pausedLine',
  'warn', 'statusChip', 'waitsOn', 'JOB', 'jobText', 'taskChip', 'onYou', 'dock', 'agentCard', 'agentSections', 'drawer',
  'cap99', 'agentsWord', 'badgeState', 'ownCounts', 'NEEDS', 'engineLine', 'engineButton', 'engineAgent', 'engineSection', 'projectState',
  'AG_STATE', 'agState', 'AG_DOT', 'railAgent'];

const at = (m) => `2026-12-27T00:${String(m).padStart(2, '0')}:00.000Z`;
/** The F160 probe: A27 timed out (resume, no pid), A28 queued, the engine paused. */
function seed({ paused = true } = {}) {
  return {
    engine: paused ? { paused: true } : {},
    releases: [{
      id: '1.0.1', kind: 'patch', parent: '1.0.0', stage: 'build', title: 'Patch of 1.0.0', qaqc: [], qaqcPlan: [], ops: [], thread: [],
      tasks: [
        { id: 'T2', title: 'Fix the timeline', status: 'doing', agent: 'A27', deps: [], paths: ['web/app.js'] },
        { id: 'T3', title: 'Docs', status: 'doing', agent: 'A28', deps: [], paths: ['docs/'] },
      ],
    }],
    agents: [
      { id: 'A27', role: 'developer', status: 'resume', pid: null, release: '1.0.1', task: 'T2', job: 'build', started_at: at(1), ended_at: at(47) },
      { id: 'A28', role: 'developer', status: 'queued', pid: null, release: '1.0.1', task: 'T3', job: 'build', started_at: at(2) },
    ],
    talks: [], questions: [], chat: [],
  };
}

function page(state) {
  const shown = {};
  const el = (id) => ({ id, style: {}, getBoundingClientRect: () => ({ bottom: 48 }) });
  const ctx = {
    JSON, Date, Set, Math, Number, String,
    data: { state, project: { enabled: true, name: 'Alpha' }, now: at(50) },
    ui: { drawer: null, offline: false, pausing: 0 },
    document: { body: { classList: { toggle: () => {} } } },
    $: (sel) => el(sel), put: (e, html) => { shown[e.id] = html; }, PHONE: { matches: false },
    logOf: () => [], avatar: () => '<img>', pname: (p) => (p === 'developer' ? 'Developer team' : p), ONE: { developer: 'Developer' },
    href: (...a) => `#/${a.join('/')}`, todoNow: () => null, todoBar: () => '', todoList: () => '', shortLine: (l) => l.text,
    spent: () => '3 min', money: () => '', ago: () => 'now', clock: () => '00:47', mdx: (x) => x, clamp: (k, h) => h, now: () => Date.parse(at(50)),
    needs: () => [], leadWaiting: () => [], fresh: () => false, talkOf: () => null,
  };
  vm.createContext(ctx);
  vm.runInContext(`${NAMES.map(pick).join('\n')}\nthis.room = () => { ${ROOM_LINE} };\nthis.f = { ${NAMES.filter((n) => /^[a-z]/.test(n)).join(', ')} };`, ctx);
  ctx.room(); // as take() does with every payload
  return { ...ctx.f, ctx, shown, set: (fn) => { fn(ctx.data.state); ctx.room(); } };
}
const text = (h) => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const count = (h, s) => text(h).split(s).length - 1;
const rows = (h) => [...h.matchAll(/<a class="dk[^"]*" href="#\/a\/(A\d+)"/g)].map((m) => m[1]);
const chips = (h) => [...h.matchAll(/<span class="chip ts" data-s="([^"]+)">(?:<svg[\s\S]*?<\/svg>)?([^<]*)<\/span>/g)].map((m) => [m[1], m[2]]);
const drawerOf = (p, id) => { p.ctx.ui.drawer = { id }; p.drawer(); return p.shown['#dtop']; };
const R = (p) => p.ctx.data.state.releases[0];

test('P1: the release thread dock has no row for A27 or A28, no "Waits for a free place", one grey Paused line', () => {
  const p = page(seed());
  const d = p.dock(R(p));
  assert.deepEqual(rows(d), []);
  assert.equal(count(d, 'Waits for a free place'), 0);
  assert.doesNotMatch(d, /class="warn"|class="dk[ "]/, 'no amber row, no warning mark');
  assert.equal(text(d), 'Paused: 2 agents resume when the project starts');
  assert.match(d, /<div class="dock idle"><div class="chatcol faint"><div class="dkline">Paused: 2 agents resume when the project starts<\/div><\/div><\/div>/);
  assert.match(CSS, /\.dkline \{ font-size: 13px; color: var\(--muted\); \}/, 'the line is grey');
  // one agent
  p.set((s) => { s.agents = s.agents.filter((a) => a.id === 'A27'); });
  assert.equal(text(p.dock(R(p))), 'Paused: 1 agent resumes when the project starts');
});

test('P2: #/a/A27 says "Paused: resumes when the project starts" once, state word paused; A28 "starts"', () => {
  const p = page(seed());
  const a27 = drawerOf(p, 'A27');
  assert.equal(count(a27, 'Paused: resumes when the project starts'), 1);
  assert.equal(count(a27, 'Waits for a free place'), 0);
  assert.deepEqual(JSON.parse(JSON.stringify(chips(a27))), [['paused', 'paused']]);
  assert.doesNotMatch(a27, /class="warn"/, 'no amber mark');
  assert.match(a27, /<div class="why paused"><span class="grow">Paused: resumes when the project starts<\/span><\/div>/);
  assert.equal(text(p.railAgent(p.agent('A27'))), 'Developer team A27 paused', 'the rail state word');
  assert.match(p.railAgent(p.agent('A27')), /ofr-dot left/, 'a grey dot');
  const a28 = drawerOf(p, 'A28');
  assert.equal(count(a28, 'Paused: starts when the project starts'), 1);
  assert.equal(count(a28, 'Waits for a free place'), 0);
  assert.deepEqual(JSON.parse(JSON.stringify(chips(a28))), [['paused', 'paused']]);
  // the thread behind the drawer: its dock does not repeat the agent's own text
  assert.equal(count(p.dock(R(p)), 'Paused: resumes when the project starts'), 0);
  assert.match(CSS, /\.why\.paused \{ color: var\(--muted\);/);
});

test('P3: release view, task view of T2 and the DEV group: every chip naming A27 or A28 reads paused', () => {
  const p = page(seed());
  const rv = p.agentSections(p.agentsOf(R(p)));
  assert.match(pick('releaseView'), /\$\{agentSections\(agentsOf\(r\)\)\}/, 'the release view lists its agents through agentSections');
  assert.doesNotMatch(rv, /On it now/, 'not listed as on the release right now');
  assert.match(rv, /<h3 class="h">Paused<\/h3>/);
  assert.deepEqual(JSON.parse(JSON.stringify(chips(rv))), [['paused', 'paused'], ['paused', 'paused']]);
  assert.match(rv, /acard" data-s="paused" href="#\/a\/A27"/);
  assert.equal(count(rv, 'Waits for a free place'), 0);
  // task view: its agent card and the Developer chip
  assert.match(pick('taskView'), /statusChip\(agStatus\(a\), waitsOn\(a\)\)/);
  assert.deepEqual(JSON.parse(JSON.stringify(chips(p.agentCard(p.agent('A27'))))), [['paused', 'paused']]);
  assert.deepEqual(JSON.parse(JSON.stringify(chips(p.statusChip(p.agStatus(p.agent('A27')), p.waitsOn(p.agent('A27')))))), [['paused', 'paused']]);
  // DEV group and DEV page rows: the task chip
  for (const t of R(p).tasks) assert.deepEqual(JSON.parse(JSON.stringify(chips(p.taskChip(t)))), [['paused', 'paused']], t.id);
  assert.doesNotMatch(rv + p.taskChip(R(p).tasks[0]), />(resume|queued)</);
  // grey: the chip falls in the --queued grey rule, never the amber waiting one
  assert.match(CSS, /\.chip\.ts:not\(\[data-s="doing"\], \[data-s="running"\], \[data-s="done"\], \[data-s="rejected"\], \[data-s="failed"\], \[data-s="waiting"\]\)/);
});

test('P4: no work counted: badge grey paused, Settings > Engine Paused, switcher and home card Paused, running 0', () => {
  const p = page(seed());
  assert.equal(p.running().length, 0);
  const c = p.ownCounts();
  assert.equal(c.running, 0);
  assert.equal(c.finishing, 0);
  assert.equal(p.badgeState(c).s, 'paused');
  const es = p.engineSection();
  assert.match(es, /<span class="estate" id="estate">Paused<\/span>/);
  assert.match(es, /No agent is running\./);
  assert.match(es, /data-engine="start"/);
  // the switcher row and home card read home's summary (lib/engine.mjs: paused, running 0)
  const sum = { paused: true, running: 0, enabled: true };
  assert.deepEqual(JSON.parse(JSON.stringify(p.projectState(sum))), ['idle', 'Paused']);
  assert.equal(p.badgeState(sum).s, 'paused');
  assert.equal(p.agentSections(p.ctx.data.state.agents).includes('On it now'), false, 'the overview lists no work');
});

test('P5: Start engine draws 1.2.9 labels at the next payload, no reload; Pause again brings P1-P3 back', () => {
  const p = page(seed());
  p.set((s) => { s.engine.paused = false; });
  let d = p.dock(R(p));
  assert.deepEqual(rows(d), ['A27', 'A28']);
  assert.equal(d.split('<span>Waits for a free place</span>').length - 1, 2);
  assert.match(drawerOf(p, 'A27'), /<span class="grow">Waits for a free place<\/span>/);
  assert.deepEqual(JSON.parse(JSON.stringify(chips(p.agentCard(p.agent('A27'))).map((x) => x[0]))), ['resume']);
  assert.match(p.engineSection(), /data-engine="pause"/);
  p.set((s) => { s.engine.paused = true; });
  d = p.dock(R(p));
  assert.deepEqual(rows(d), []);
  assert.equal(text(d), 'Paused: 2 agents resume when the project starts');
  assert.equal(count(drawerOf(p, 'A27'), 'Paused: resumes when the project starts'), 1);
  assert.equal(p.taskChip(R(p).tasks[0]).includes('>paused<'), true);
});

test('P6: a running project draws queued and resume agents as on 1.2.9', () => {
  for (const engine of [{ paused: false }, {}]) { // {} is an old lib/ payload with no pause field (W1)
    const p = page(seed());
    p.set((s) => { s.engine = engine; s.agents.push({ id: 'A30', role: 'developer', status: 'running', pid: 4242, release: '1.0.1', job: 'build', started_at: at(0) }); });
    const d = p.dock(R(p));
    assert.deepEqual(rows(d), ['A30', 'A27', 'A28']);
    assert.match(d, /<a class="dk wait" href="#\/a\/A27"/);
    assert.match(d, /<span>Waits for a free place<\/span>/);
    assert.doesNotMatch(d, /dkline|Paused|Pausing/);
    const rv = p.agentSections(p.agentsOf(R(p)));
    assert.match(rv, /On it now/);
    assert.doesNotMatch(rv, /<h3 class="h">Paused/);
    assert.deepEqual(JSON.parse(JSON.stringify(chips(rv).map((x) => x[0]))), ['resume', 'queued', 'running']);
    assert.equal(p.waitsOn(p.agent('A28')), 'Waits for a free place');
    assert.match(drawerOf(p, 'A27'), /<div class="why"><svg class="warn"/);
    assert.equal(p.taskChip(R(p).tasks[0]), '<span class="chip ts" data-s="doing">doing</span>');
    assert.equal(text(p.railAgent(p.agent('A27'))), 'Developer team A27 waiting');
    assert.equal(p.engineLine(p.ownCounts()), 'Running · 1 agent');
  }
});

/** F1: A31 and A32 mid-run on 1.0.1, A33 standing by in the room (status running with an open talk, as lib/ stores it). */
function finishingSeed() {
  const s = seed();
  s.agents = [
    { id: 'A31', role: 'developer', status: 'running', pid: 101, release: '1.0.1', task: 'T2', job: 'build', started_at: at(3) },
    { id: 'A32', role: 'developer', status: 'running', pid: 102, release: '1.0.1', task: 'T3', job: 'build', started_at: at(4) },
    { id: 'A33', role: 'product-owner', status: 'running', pid: 103, release: null, job: 'feature', started_at: at(5) },
  ];
  s.talks = [{ id: 'K1', agent: 'A33', status: 'open', asks_at: at(6) }];
  return s;
}

test('F1: after Pause with 2 live agents and 1 room waiter, Settings > Engine and the dock read "Pausing · 2 finishing"', () => {
  const p = page(finishingSeed());
  assert.equal(p.engineLine(p.ownCounts()), 'Pausing · 2 finishing');
  assert.match(p.engineSection(), /id="estate">Pausing · 2 finishing<\/span>/);
  const d = p.dock(R(p));
  assert.match(d, /^<div class="dock"><div class="chatcol dklines faint"><div class="dkline">Pausing · 2 finishing<\/div><\/div>/, 'the dock\'s first line');
  assert.deepEqual(rows(d), ['A31', 'A32'], 'the 2 rows stay');
  assert.equal(p.badgeState(p.ownCounts()).s, 'run', 'the badge is the engine\'s own count, as on 1.2.9');
  // before Pause: the same agents, the 1.2.9 line
  p.set((s) => { s.engine.paused = false; });
  assert.equal(p.engineLine(p.ownCounts()), 'Running · 3 agents');
  assert.doesNotMatch(p.dock(R(p)), /dkline/);
});

test('F2: when the last finishing agent ends, both places read "Paused"; the P1 line stays if a held agent is left', () => {
  const p = page(finishingSeed());
  p.set((s) => { s.agents[0].status = 'done'; });
  assert.equal(p.engineLine(p.ownCounts()), 'Pausing · 1 finishing');
  p.set((s) => { s.agents[1].status = 'done'; });
  assert.equal(p.engineLine(p.ownCounts()), 'Paused');
  assert.equal(text(p.dock(R(p))), 'No agent is on this release right now.', 'the dock line goes');
  // with a timed-out agent left: the line becomes the P1 line
  p.set((s) => { s.agents.push({ id: 'A27', role: 'developer', status: 'resume', pid: null, release: '1.0.1', task: 'T2', job: 'build', started_at: at(1) }); });
  assert.equal(p.engineLine(p.ownCounts()), 'Paused');
  assert.equal(text(p.dock(R(p))), 'Paused: 1 agent resumes when the project starts');
  assert.match(p.engineSection(), /id="estate">Paused<\/span>/);
});
