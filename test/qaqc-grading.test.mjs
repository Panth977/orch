// 1.5.0 G1-G10, A1, C1: the kinds of a QAQC finding, the two aspects, later filing, the lead's patch rule, release
// start while setup is open.
//
// The texts are the release document's (knowledge/releases/1.5.0/grading.html, two-aspects.html, build-and-ship.html),
// typed here, never read from the code. Two layers:
//   rules     lib/commands.mjs and lib/flow.mjs over a state (no engine): G5 the later items, G6, G7 what the lead does,
//             G8 an owner bug, G9 old failures, G10 the thread lines, a resent verdict, the page's count.
//   engine    a scratch engine with the stand-ins (test/fake-claude.mjs): every refusal of G1a-G4b, A1 and C1 through
//             HTTP with a real QAQC, task manager or product owner token (and jo for exit 1), each changing nothing;
//             two QAQC stand-ins that send their verdicts with jo, then the lead's outcome and jo show.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { apply } from '../lib/commands.mjs';
import { jobPrompt } from '../lib/prompts.mjs';
import { decide, finish, isReal } from '../lib/flow.mjs';
import { loadConfig } from '../lib/config.mjs';
import { createProject } from '../lib/projects.mjs';
import { makeRelease, newState, openStore } from '../lib/store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const JO = path.join(HERE, '../bin/jo.mjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── the document's texts ──
const G1a = (n) => `failure ${n} needs a kind: broken, data, security, cosmetic, tidiness, docs, target, repeat or earlier`;
const G1b = (n, k) => `failure ${n}: kind "${k}" is not one of broken, data, security, cosmetic, tidiness, docs, target, repeat, earlier`;
const G2a = (n) => `failure ${n} is a repeat: name what it repeats in repeats (F122 or 1.2.3/L2)`;
const G2b = (n, v) => `failure ${n} repeats ${v}: this project has no such finding`;
const G2c = (n, v) => `failure ${n} repeats ${v}, which this patch is fixing: a fix that does not work is real (broken, data or security)`;
const G3a = (n, k) => `failure ${n} is ${k}: its severity is critical or major`;
const G3b = (n, k) => `failure ${n} is ${k}: its severity is minor`;
const G4a = 'a fail needs at least one real failure (broken, data or security); the others go to jo later: send --verdict pass';
const G4b = (n, k) => `failure ${n} is real (${k}): send --verdict fail`;
const A1a = (id) => `aspect "${id}" is not one of behaviour, security: QAQC has two aspects`;
const A1b = 'the QAQC plan needs both aspects: behaviour and security';
const A1c = (id) => `aspect "${id}" is listed twice`;
const C1 = "Setup isn't done yet. Finish it in the Setup thread, then start a release.";

// ── findings ──
const broken = (title = 'Send twice posts two rows', extra = {}) => ({ kind: 'broken', sev: 'major', title, where: 'web/app.js:812', proof: 'two rows in 3 of 10 sends', expected: 'one row', actual: 'two rows', ...extra });
const cosmetic = (title = 'Reason box 14 px on a phone', extra = {}) => ({ kind: 'cosmetic', title, where: 'web/app.css .dlgfield textarea', proof: 'computed 14 px at 390 px', expected: '16 px', actual: '14 px', ...extra });
const docs = (title = 'A DOC line says repository', extra = {}) => ({ kind: 'docs', title, where: 'docs/cli.html:152', proof: 'the line reads repository', expected: 'repository or R&D clone', actual: 'repository', ...extra });
const repeat = (extra = {}) => ({ kind: 'repeat', repeats: '1.4.0/L3', title: 'Toast covers the Drop sheet', where: 'web/app.css .toast', proof: 'elementFromPoint is the toast', expected: 'the Drop button', actual: 'the toast', ...extra });

// ── the rules layer ──
const cfg = loadConfig({ maxAgents: 20, maxDevs: 3 });
const rel = (id, stage, extra = {}) => { const r = { ...makeRelease({ id, title: `Release ${id}`, ...extra }), stage }; r.stages[stage] = { started_at: new Date().toISOString(), ended_at: null }; return r; };
const qa = (id) => ({ kind: 'agent', id, role: 'qaqc' });

/** 1.4.0 achieved (F122 on record, later items L1-L3), 1.5.0 in qaqc with its two runs; seq.failure 160. */
function graded({ ops = false } = {}) {
  const s = newState();
  s.setup = { done: true };
  s.engine.paused = false;
  s.roadmap = { n: 3, set_at: new Date().toISOString(), note: null };
  const old = rel('1.4.0', 'achieved');
  Object.assign(old, { story: { text: 's' }, next_asked: true });
  old.qaqc = [{ aspect: 'behaviour', title: 'Behaviour', agent: 'A1', status: 'done', verdict: 'fail', failures: [{ id: 'F122', aspect: 'behaviour', sev: 'major', title: 'old', where: 'x', proof: 'y' }] }];
  old.later = ['L1', 'L2', 'L3'].map((id) => ({ id, by: 'developer', title: `later ${id}`, why: '', refs: [], taken: null }));
  const r = rel('1.5.0', 'qaqc');
  r.doc = 'knowledge/releases/1.5.0/index.html';
  r.tasks = [{ id: 'T1', title: 't', deps: [], paths: [], status: 'done', attempts: 1 }];
  r.qaqcPlan = [{ id: 'behaviour', title: 'Behaviour', why: 'G1-G10' }, { id: 'security', title: 'Security', why: 'who may' }];
  r.later = ['L1', 'L2', 'L3'].map((id) => ({ id, by: 'developer', title: `deferred ${id}`, why: '', refs: [], taken: null }));
  if (ops) r.ops = [{ id: 'O1', title: 'Restart note', what: 'tell the owner', verify: '', status: 'todo', note: null }];
  else r.ops_none = 'nothing changes in production';
  s.releases.push(old, r);
  s.seq.failure = 160;
  s.seq.agent = 11;
  for (const [id, aspect] of [['A10', 'behaviour'], ['A11', 'security']]) {
    s.agents.push({ id, role: 'qaqc', job: 'qaqc', release: '1.5.0', aspect, status: 'running', resumes: 0, started_at: new Date().toISOString() });
    r.qaqc.push({ aspect, title: aspect === 'behaviour' ? 'Behaviour' : 'Security', why: '', agent: id, status: 'running', verdict: null, summary: null, doc: null, metrics: null, failures: [] });
  }
  return { s, r };
}
const runsDone = (r) => { for (const q of r.qaqc) q.status = 'done'; };
const threadTexts = (r) => r.thread.map((m) => m.text);

test('G5, G10: three non-blocking findings become three later items with the exact title and why, and one thread line', () => {
  const { s, r } = graded();
  const run = apply(s, 'qaqc.verdict', { verdict: 'pass', summary: 'fine', failures: [cosmetic(), cosmetic('Chip 11 px'), docs()] }, qa('A10'));
  assert.deepEqual(run.failures.map((f) => [f.id, f.kind, f.real, f.later, f.sev]), [['F161', 'cosmetic', false, 'L4', 'minor'], ['F162', 'cosmetic', false, 'L5', 'minor'], ['F163', 'docs', false, 'L6', 'minor']]);
  const items = r.later.slice(3);
  assert.deepEqual(items.map((l) => [l.id, l.title, l.why]), [
    ['L4', 'F161 cosmetic: Reason box 14 px on a phone', 'behaviour QAQC of 1.5.0 at web/app.css .dlgfield textarea. Expected 16 px; actual 14 px.'],
    ['L5', 'F162 cosmetic: Chip 11 px', 'behaviour QAQC of 1.5.0 at web/app.css .dlgfield textarea. Expected 16 px; actual 14 px.'],
    ['L6', 'F163 docs: A DOC line says repository', 'behaviour QAQC of 1.5.0 at docs/cli.html:152. Expected repository or R&D clone; actual repository.'],
  ]);
  assert.ok(items.every((l) => l.by === 'qaqc' && l.taken === null));
  assert.equal(threadTexts(r).at(-1), 'QAQC behaviour: pass. 3 findings went to jo later (L4 to L6): 2 cosmetic, 1 docs.');
  // one item, and a repeat's title
  const one = apply(s, 'qaqc.verdict', { verdict: 'pass', failures: [repeat()] }, qa('A11'));
  assert.equal(r.later.at(-1).title, 'F164 repeat: Toast covers the Drop sheet (repeats 1.4.0/L3)');
  assert.equal(one.failures[0].repeats, '1.4.0/L3');
  assert.equal(threadTexts(r).at(-1), 'QAQC security: pass. 1 finding went to jo later (L7): 1 repeat.');
  const { s: s2, r: r2 } = graded();
  apply(s2, 'qaqc.verdict', { verdict: 'pass', failures: [cosmetic()] }, qa('A10'));
  assert.equal(threadTexts(r2).at(-1), 'QAQC behaviour: pass. 1 finding went to jo later (L4): 1 cosmetic.');
});

test('G5: a verdict sent again for the same aspect files each later item once', () => {
  const { s, r } = graded();
  apply(s, 'qaqc.verdict', { verdict: 'pass', failures: [cosmetic(), docs()] }, qa('A10'));
  const again = apply(s, 'qaqc.verdict', { verdict: 'pass', failures: [cosmetic(), docs(), cosmetic('A new one')] }, qa('A10'));
  assert.deepEqual(r.later.slice(3).map((l) => l.title), ['F161 cosmetic: Reason box 14 px on a phone', 'F162 docs: A DOC line says repository', 'F163 cosmetic: A new one']);
  assert.deepEqual(again.failures.map((f) => [f.id, f.later]), [['F161', 'L4'], ['F162', 'L5'], ['F163', 'L6']]);
  // the same title and where on the other aspect is another finding
  apply(s, 'qaqc.verdict', { verdict: 'pass', failures: [cosmetic()] }, qa('A11'));
  assert.equal(r.later.length, 7);
});

test('G6, G7, G10: all pass with non-blocking findings reaches knowledge (or deploy), no patch, no lessons job', () => {
  for (const ops of [false, true]) {
    const { s, r } = graded({ ops });
    apply(s, 'qaqc.verdict', { verdict: 'pass', failures: [cosmetic(), cosmetic('Chip 11 px'), docs()] }, qa('A10'));
    apply(s, 'qaqc.verdict', { verdict: 'pass', failures: [repeat()] }, qa('A11'));
    runsDone(r);
    const jobs = decide(s, cfg);
    assert.equal(r.stage, ops ? 'deploy' : 'knowledge');
    assert.equal(s.releases.length, 2, 'no patch');
    assert.ok(!jobs.some((j) => j.job === 'lessons'), JSON.stringify(jobs));
    assert.ok(!(r.lessonsDue ?? []).length);
    assert.ok(!decide(s, cfg).some((j) => j.job === 'lessons'));
    assert.equal(threadTexts(r).at(-1), ops
      ? 'QAQC says 1.5.0 works (4 findings went to jo later). Developer team: run the 1 release operation (O1).'
      : 'QAQC says 1.5.0 works (4 findings went to jo later). Nothing to deploy: nothing changes in production. Product owner: update the Product Knowledge.');
  }
  // no findings: today's text
  const { s, r } = graded();
  apply(s, 'qaqc.verdict', { verdict: 'pass' }, qa('A10'));
  apply(s, 'qaqc.verdict', { verdict: 'pass' }, qa('A11'));
  runsDone(r);
  decide(s, cfg);
  assert.equal(threadTexts(r).at(-1), 'QAQC says 1.5.0 works (nothing to deploy: nothing changes in production). Product owner: update the Product Knowledge.');
});

test('G6, G7, G10: a fail with 1 real and 2 others opens a patch with 1 failure to fix, 2 later items, one lessons job', () => {
  const { s, r } = graded();
  apply(s, 'qaqc.verdict', { verdict: 'fail', summary: 'two rows', failures: [cosmetic(), broken(), docs()] }, qa('A10'));
  apply(s, 'qaqc.verdict', { verdict: 'pass' }, qa('A11'));
  assert.equal(r.thread.find((m) => m.text.startsWith('Behaviour: FAIL')).text, 'Behaviour: FAIL. two rows Failures: [broken] Send twice posts two rows');
  runsDone(r);
  const jobs = decide(s, cfg);
  assert.equal(r.stage, 'patched');
  const p = s.releases.find((x) => x.id === '1.5.1');
  assert.deepEqual(p.failures.map((f) => [f.id, f.title]), [['F162', 'Send twice posts two rows']]);
  assert.deepEqual(r.later.slice(3).map((l) => l.title), ['F161 cosmetic: Reason box 14 px on a phone', 'F163 docs: A DOC line says repository']);
  assert.deepEqual(r.lessonsDue, ['F162']);
  assert.ok(threadTexts(r).includes('QAQC says 1.5.0 needs a patch (1 real failure). Opened 1.5.1.'), threadTexts(r).join('\n'));
  assert.equal(jobs.filter((j) => j.job === 'lessons').length + decide(s, cfg).filter((j) => j.job === 'lessons').length > 0, true, 'a lessons job');
  // two real failures: the bracket counts them
  const b = graded();
  apply(b.s, 'qaqc.verdict', { verdict: 'fail', failures: [broken(), broken('Lost answer', { kind: 'data' })] }, qa('A10'));
  apply(b.s, 'qaqc.verdict', { verdict: 'pass' }, qa('A11'));
  runsDone(b.r);
  decide(b.s, cfg);
  assert.ok(threadTexts(b.r).includes('QAQC says 1.5.0 needs a patch (2 real failures). Opened 1.5.1.'));
  // a QAQC run that failed without a verdict: as today
  const c = graded();
  apply(c.s, 'qaqc.verdict', { verdict: 'pass' }, qa('A10'));
  c.r.qaqc[0].status = 'done';
  c.r.qaqc[1].status = 'failed';
  decide(c.s, cfg);
  assert.ok(threadTexts(c.r).includes('QAQC says 1.5.0 needs a patch (Security). Opened 1.5.1.'));
  assert.ok(!(c.r.lessonsDue ?? []).length, 'no real failure: no lessons');
});

test('G1-G4 in the rules layer: a refused verdict changes nothing (no failure, no later item, no stage change)', () => {
  const { s, r } = graded();
  const before = JSON.stringify(s);
  const no = (args, text) => { assert.throws(() => apply(s, 'qaqc.verdict', args, qa('A10')), (e) => e.message === text); assert.equal(JSON.stringify(s), before); };
  no({ verdict: 'pass', failures: [cosmetic(), { ...cosmetic(), kind: undefined }] }, G1a(2));
  no({ verdict: 'pass', failures: [{ ...cosmetic(), kind: 'Broken' }] }, G1b(1, 'Broken'));
  no({ verdict: 'pass', failures: [{ ...cosmetic(), kind: 'ui' }] }, G1b(1, 'ui'));
  no({ verdict: 'pass', failures: [repeat({ repeats: undefined })] }, G2a(1));
  no({ verdict: 'pass', failures: [repeat({ repeats: 'F999' })] }, G2b(1, 'F999'));
  no({ verdict: 'pass', failures: [repeat({ repeats: '1.4.0/L9' })] }, G2b(1, '1.4.0/L9'));
  no({ verdict: 'pass', failures: [repeat({ repeats: 'F 122' })] }, G2b(1, 'F 122'));
  no({ verdict: 'fail', failures: [broken('x', { sev: 'minor' })] }, G3a(1, 'broken'));
  no({ verdict: 'pass', failures: [cosmetic('x', { sev: 'major' })] }, G3b(1, 'cosmetic'));
  no({ verdict: 'fail', failures: [] }, G4a);
  no({ verdict: 'fail', failures: [cosmetic()] }, G4a);
  no({ verdict: 'pass', failures: [cosmetic(), broken('x', { kind: 'data' })] }, G4b(2, 'data'));
  assert.equal(r.stage, 'qaqc');
  // G2d: repeats on another kind is stored as given; G3c: no sev is filled in
  const run = apply(s, 'qaqc.verdict', { verdict: 'fail', failures: [broken('y', { sev: undefined, repeats: 'F122' }), repeat({ repeats: 'F122' })] }, qa('A10'));
  assert.deepEqual(run.failures.map((f) => [f.kind, f.sev, f.repeats, f.real]), [['broken', 'major', 'F122', true], ['repeat', 'minor', 'F122', false]]);
});

test('G2c: a repeat of a failure the open patch is fixing is refused', () => {
  const { s, r } = graded();
  Object.assign(r, { kind: 'patch', parent: '1.4.0', failures: [{ id: 'F122', aspect: 'behaviour', sev: 'major', title: 'old', where: 'x', proof: 'y' }] });
  assert.throws(() => apply(s, 'qaqc.verdict', { verdict: 'pass', failures: [repeat({ repeats: 'F122' })] }, qa('A10')), (e) => e.message === G2c(1, 'F122'));
});

// A patch blocks only on what it is for (TSVG 2.1.1 to 2.1.4: each patch's QAQC found new edge cases its parent had
// too, and each opened another patch). earlier: the parent fails the same way, in code the patch did not change.
const earlier = (extra = {}) => ({ kind: 'earlier', title: 'Sheet linked twice prints its line twice', where: 'cli/make/common.mjs:389', proof: 'two lines; 1.4.0 prints the same two', expected: 'one line', actual: 'two lines', ...extra });
const EA = (n, v) => `failure ${n} is earlier: only a patch's QAQC files what its parent already had; ${v} is not a patch`;
const EB = (n, f) => `failure ${n} names ${f}, which this patch is fixing: a fix that does not work is real (broken, data or security)`;

test('earlier: in a patch it goes to jo later and opens no patch; refused on a feature release, for a fixed failure, in bug confirm', () => {
  const { s, r } = graded();
  const before = JSON.stringify(s);
  assert.throws(() => apply(s, 'qaqc.verdict', { verdict: 'pass', failures: [earlier()] }, qa('A10')), (e) => e.message === EA(1, '1.5.0'));
  assert.equal(JSON.stringify(s), before);
  Object.assign(r, { kind: 'patch', parent: '1.4.0', failures: [{ id: 'F122', aspect: 'behaviour', sev: 'major', title: 'old', where: 'x', proof: 'y' }] });
  assert.throws(() => apply(s, 'qaqc.verdict', { verdict: 'pass', failures: [earlier({ repeats: 'F122' })] }, qa('A10')), (e) => e.message === EB(1, 'F122'));
  assert.throws(() => apply(s, 'qaqc.verdict', { verdict: 'pass', failures: [earlier({ sev: 'major' })] }, qa('A10')), (e) => e.message === G3b(1, 'earlier'));
  const run = apply(s, 'qaqc.verdict', { verdict: 'pass', summary: 'fixes hold', failures: [earlier()] }, qa('A10'));
  assert.deepEqual(run.failures.map((f) => [f.kind, f.sev, f.real, f.later]), [['earlier', 'minor', false, 'L4']]);
  assert.equal(r.later.at(-1).title, 'F161 earlier: Sheet linked twice prints its line twice (also in 1.4.0)');
  assert.equal(threadTexts(r).at(-1), 'QAQC behaviour: pass. 1 finding went to jo later (L4): 1 earlier.');
  apply(s, 'qaqc.verdict', { verdict: 'pass', failures: [] }, qa('A11'));
  runsDone(r);
  decide(s, cfg);
  assert.notEqual(r.stage, 'patched');
  assert.equal(s.releases.filter((x) => x.kind === 'patch').length, 1, 'no new patch');
  // an owner's bug always opens a patch: never earlier
  const { s: s2, r: r2 } = graded();
  r2.stage = 'achieved';
  s2.chat.push({ id: 'C7', at: new Date().toISOString(), from: 'owner', kind: 'bug', text: 'two lines', status: 'working', attachments: [] });
  s2.agents.push({ id: 'A20', role: 'qaqc', job: 'bug', release: '1.5.0', chat: 'C7', status: 'running', resumes: 0, started_at: new Date().toISOString() });
  assert.throws(() => apply(s2, 'bug.confirm', { failures: [earlier()] }, qa('A20')), (e) => e.message === EA(1, '1.5.0'));
});

test('earlier: a patch\'s QAQC prompt names its scope and the parent; a feature release\'s does not', () => {
  const { s, r } = graded();
  s.releases[0].git = { build: { sha: 'aaaaaaaaaaaa' } };
  r.git = { build: { sha: 'bbbbbbbbbbbb' } };
  const agent = s.agents.find((a) => a.id === 'A10');
  const pc = loadConfig({ repo: '/tmp/repo', maxAgents: 20, maxDevs: 3 });
  assert.ok(!jobPrompt(s, pc, agent).includes('is a patch of'));
  Object.assign(r, { kind: 'patch', parent: '1.4.0', failures: [{ id: 'F122', aspect: 'behaviour', sev: 'major', title: 'old', where: 'x', proof: 'y' }] });
  const text = jobPrompt(s, pc, agent);
  assert.ok(text.includes('1.5.0 is a patch of 1.4.0: it blocks only on what it is for.'), text);
  assert.ok(text.includes('`git diff aaaaaaaaa bbbbbbbbb`'));
  assert.ok(text.includes('kind earlier (sev minor'));
  assert.ok(text.includes('A security problem or a critical one (data lost, the main flow down) is never earlier.'));
});

test('G8: a cosmetic owner bug, confirmed, opens a patch; G1, G2 hold for bug confirm', () => {
  const { s, r } = graded();
  r.stage = 'achieved';
  Object.assign(r, { story: { text: 's' }, next_asked: true });
  s.chat.push({ id: 'C7', at: new Date().toISOString(), from: 'owner', kind: 'bug', text: 'the chip is 11 px', status: 'working', attachments: [] });
  s.agents.push({ id: 'A20', role: 'qaqc', job: 'bug', release: '1.5.0', chat: 'C7', status: 'running', resumes: 0, started_at: new Date().toISOString() });
  assert.throws(() => apply(s, 'bug.confirm', { failures: [{ ...cosmetic(), kind: undefined }] }, qa('A20')), (e) => e.message === G1a(1));
  assert.throws(() => apply(s, 'bug.confirm', { failures: [repeat({ repeats: 'F999' })] }, qa('A20')), (e) => e.message === G2b(1, 'F999'));
  apply(s, 'bug.confirm', { failures: [cosmetic('Chip 11 px', { sev: 'major' })] }, qa('A20')); // G3 does not apply
  finish(s, s.agents.at(-1), { status: 'done', summary: 'reproduced' }, cfg);
  const p = s.releases.find((x) => x.id === '1.5.1');
  assert.ok(p, 'a patch of 1.5.0');
  assert.deepEqual(p.failures.map((f) => [f.kind, f.title]), [['cosmetic', 'Chip 11 px']]);
});

test('G9: a stored failure with no kind (1.4.0 shape) reads real, and fails the lead the old way', () => {
  assert.equal(isReal({ id: 'F1', sev: 'minor', title: 'old' }), true);
  for (const k of ['broken', 'data', 'security']) assert.equal(isReal({ kind: k }), true, k);
  for (const k of ['cosmetic', 'tidiness', 'docs', 'target', 'repeat', 'earlier']) assert.equal(isReal({ kind: k }), false, k);
  assert.equal(isReal({ kind: 'broken', real: false }), false, 'the stored field wins');
  const { s, r } = graded();
  r.qaqc[0] = { ...r.qaqc[0], status: 'done', verdict: 'pass', failures: [{ id: 'F150', aspect: 'behaviour', sev: 'minor', title: 'seeded before 1.5.0', where: 'a', proof: 'b' }] };
  r.qaqc[1] = { ...r.qaqc[1], status: 'done', verdict: 'pass', failures: [] };
  decide(s, cfg);
  assert.equal(r.stage, 'patched');
  assert.deepEqual(s.releases.at(-1).failures.map((f) => f.id), ['F150']);
});

test('G10 on the page: an aspect card counts only real failures; an old payload (no real field) counts every failure', () => {
  const src = fs.readFileSync(path.join(HERE, '../web/app.js'), 'utf8');
  const lines = ['realFail', 'realCount'].map((n) => src.split('\n').find((l) => l.startsWith(`const ${n} =`)));
  assert.ok(lines.every(Boolean), 'web/app.js has realFail and realCount');
  const ctx = vm.createContext({});
  vm.runInContext(`${lines.join('\n')}\nthis.realCount = realCount;`, ctx);
  assert.equal(ctx.realCount({ failures: [{ real: true }, { real: false }, { real: false }] }), 1);
  assert.equal(ctx.realCount({ failures: [{ sev: 'minor' }, { sev: 'major' }] }), 2, 'the old engine');
  assert.equal(ctx.realCount(undefined), 0);
  assert.match(src, /realCount\(run\) \? `<span class="faint">\$\{realCount\(run\)\} failure/);
});

// ── the engine layer ──
const JO_VARS = ['JO_TOKEN', 'JO_AGENT', 'JO_STATE_DIR', 'JO_REPO', 'JO_PROJECT', 'JO_MEMORY_DIR', 'JO_FLAG', 'JO_MAIN', 'JO_URL', 'JO_HOME_URL', 'JO_RND', 'JO_SETUP'];
const cleanEnv = (extra = {}) => { const e = { ...process.env }; for (const k of JO_VARS) delete e[k]; return { ...e, ...extra }; };
// A new connection per request: spawnSync blocks this process and a kept-alive socket would answer ECONNRESET (F132).
const fetch = (url, { method = 'GET', headers = {}, body } = {}) => new Promise((ok, bad) => {
  const r = http.request(url, { method, headers, agent: false }, (res) => {
    const parts = [];
    res.on('data', (d) => parts.push(d));
    res.on('end', () => { const text = Buffer.concat(parts).toString('utf8'); ok({ status: res.statusCode, json: async () => JSON.parse(text) }); });
    res.on('error', bad);
  });
  r.on('error', bad);
  r.end(body);
});
const freePort = async () => { for (;;) { const p = await new Promise((ok, bad) => { const s = net.createServer(); s.on('error', bad); s.listen(0, '0.0.0.0', () => { const { port } = s.address(); s.close(() => ok(port)); }); }); if (p >= 50_000) return p; } };

function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-qaqc-grading-'));
  const home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ owner: 'Owner', demo: false, maxAgents: 10, maxDevs: 2 }, null, 2) + '\n');
  const now = new Date().toISOString();
  const seed = (id, name, fn) => {
    const repo = path.join(dir, 'repos', id);
    fs.mkdirSync(path.join(repo, 'knowledge', 'releases', '1.5.0', 'qaqc'), { recursive: true });
    createProject(home, { id, name, repo, settings: { commit: false } });
    const st = openStore(path.join(home, 'projects', id, 'state'));
    fn(st.state, repo);
    st.save();
  };
  const atQaqc = (s, { running = true } = {}) => {
    s.setup = { done: true, at: now, by: 'owner', summary: null };
    s.roadmap = { n: 3, set_at: now, note: null };
    const old = rel('1.4.0', 'achieved');
    Object.assign(old, { story: { text: 's' }, next_asked: true });
    old.qaqc = [{ aspect: 'behaviour', title: 'Behaviour', agent: 'A1', status: 'done', verdict: 'fail', failures: [{ id: 'F122', aspect: 'behaviour', sev: 'major', title: 'old', where: 'x', proof: 'y' }] }];
    old.later = ['L1', 'L2', 'L3'].map((x) => ({ id: x, by: 'developer', title: `later ${x}`, why: '', refs: [], taken: null }));
    const r = rel('1.5.0', 'qaqc');
    r.doc = 'knowledge/releases/1.5.0/index.html';
    r.tasks = [{ id: 'T1', title: 't', desc: '', accept: '', deps: [], paths: ['lib/'], status: 'done', attempts: 1 }];
    r.qaqcPlan = [{ id: 'behaviour', title: 'Behaviour', why: 'G1-G10' }, { id: 'security', title: 'Security', why: 'who may' }];
    r.ops_none = 'nothing changes in production';
    s.releases.push(old, r);
    s.seq.failure = 160;
    s.agents.push({ id: 'A2', role: 'task-manager', job: 'tasking', release: '1.5.0', status: 'done', token: 'tok-tm', runs: 1 });
    if (running) {
      s.agents.push({ id: 'A3', role: 'qaqc', job: 'qaqc', release: '1.5.0', aspect: 'behaviour', status: 'done', token: 'tok-qa', runs: 1 });
      r.qaqc.push({ aspect: 'behaviour', title: 'Behaviour', why: '', agent: 'A3', status: 'running', verdict: null, summary: null, doc: null, metrics: null, failures: [] });
    }
    s.seq.agent = 3;
    return r;
  };
  // projr: refusals (paused; A3 holds a QAQC run of 1.5.0). projp: two QAQC stand-ins pass with findings. projf: one
  // fails with 1 real and 2 others. projc: setup open (C1).
  // projr's 1.5.0 is graded as a patch carrying F122, for G2c
  seed('projr', 'Refusals', (s) => { Object.assign(atQaqc(s), { kind: 'patch', parent: '1.4.0', failures: [{ id: 'F122', aspect: 'behaviour', sev: 'major', title: 'old', where: 'x', proof: 'y' }] }); });
  seed('projp', 'Pass', (s) => { atQaqc(s, { running: false }); s.engine.paused = false; });
  seed('projq', 'Pass security first', (s) => { atQaqc(s, { running: false }); s.engine.paused = false; });
  seed('projf', 'Fail', (s) => { atQaqc(s, { running: false }); s.engine.paused = false; });
  seed('projc', 'Setup open', (s) => {
    s.agents.push({ id: 'A1', role: 'product-owner', job: 'intake', release: null, status: 'done', token: 'tok-po', runs: 1 });
    s.seq.agent = 1;
    s.rnd.sessions.push({ id: 'R1', title: 'Setup', token: 'tok-setup', role: 'setup', created_at: now, updated_at: now, session_id: '00000000-0000-4000-8000-000000000001', started: false, status: 'idle', pid: null, log: null, run_started_at: null, runs: 0, cost_usd: 0, activity: null, stop: false, messages: [] });
    s.rnd.seq.session = 1;
  });
  const file = (name, v) => { const f = path.join(dir, name); fs.writeFileSync(f, JSON.stringify(v)); return f; };
  const pass3 = file('pass3.json', [cosmetic(), cosmetic('Chip 11 px'), docs()]);
  const passRepeat = file('repeat.json', [repeat()]);
  const fail3 = file('fail3.json', [cosmetic(), broken(), docs()]);
  const none = file('none.json', []);
  const verdictJo = (v, f) => ['qaqc', 'verdict', '--verdict', v, '--summary', 's', '--doc', 'knowledge/releases/1.5.0/qaqc/x.html', '--failures-file', f];
  const plan = path.join(dir, 'plan.json');
  // The engine starts behaviour (A4) then security (A5) in each running project; every other session waits.
  fs.writeFileSync(plan, JSON.stringify({ i: 0, calls: [], steps: Array(200).fill('hang'), by: {
    // projp (G5) and projq (C2): the test sends their verdicts itself, through jo with each agent's token, and checks
    // each one landed (1.6.1 E7, F171). A stand-in's jo call ends after 30 s and its errors are swallowed, so a verdict
    // lost under load left projp with 1 behaviour line of 2. These two hang until the test ends them, and the engine
    // resumes each into a plain done.
    'projp-A4': ['hang', 'done'], 'projp-A5': ['hang', 'done'],
    'projq-A4': ['hang', 'done'], 'projq-A5': ['hang', 'done'],
    'projf-A4': [{ do: 'done', jo: [verdictJo('fail', fail3)] }],
    'projf-A5': [{ do: 'done', jo: [verdictJo('pass', none)] }],
  } }));
  return { dir, home, plan, file, pass3, passRepeat, verdictJo };
}

function engine(home, port, plan) {
  const env = cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_HTTPS_PORT: '0', JO_CLAUDE_BIN: path.join(HERE, 'fake-claude.mjs'), JO_TICK_MS: '300', JO_BELL_CMD: '', FAKE_PLAN: plan });
  const p = spawn(process.execPath, [path.join(HERE, '../lib/engine.mjs')], { env, stdio: 'ignore' });
  p.done = new Promise((r) => p.on('exit', r));
  return p;
}
async function engineOn(home, plan) {
  for (let i = 0; i < 6; i++) {
    const p = await freePort();
    const eng = engine(home, p, plan);
    let gone = false;
    eng.done.then(() => { gone = true; });
    const end = Date.now() + 60_000;
    while (!gone && Date.now() < end) {
      try { if ((await (await fetch(`http://127.0.0.1:${p}/p/projr/api/state`)).json()).state.engine.pid === eng.pid) return { eng, port: p }; } catch {}
      await sleep(150);
    }
    eng.kill('SIGTERM');
    await eng.done;
  }
  throw new Error('the scratch engine did not start');
}
const standIns = (plan) => spawnSync('ps', ['-E', '-axo', 'pid=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).stdout.split('\n').filter((l) => l.includes('test/fake-claude.mjs') && l.includes(`FAKE_PLAN=${plan}`)).map((l) => Number(l.trim().split(/\s+/)[0]));

// The one limit of a case that waits for the engine and its stand-ins (1.6.1 E7): a slow run passes, only a missing,
// doubled or wrong line fails. The whole test holds three such cases.
const CASE_MS = 600_000;

test('G1a-G4b, A1, C1 through HTTP and jo with real tokens; the lead and jo show on a scratch engine', { timeout: 3 * CASE_MS }, async (t) => {
  const { dir, home, plan, file, pass3, passRepeat, verdictJo } = scratch();
  const { eng, port } = await engineOn(home, plan);
  const ROOT = `http://127.0.0.1:${port}`;
  const P = (id) => `${ROOT}/p/${id}`;
  const until = async (what, fn, ms = 200_000) => { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch {} await sleep(150); } throw new Error(`timed out: ${what}`); };
  const state = async (id) => (await (await fetch(`${P(id)}/api/state`)).json()).state;
  const post = async (base, name, args, token) => {
    const r = await fetch(`${base}/api/cmd`, { method: 'POST', headers: { 'content-type': 'application/json', origin: ROOT, ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ name, args }) });
    return { status: r.status, body: await r.json() };
  };
  const jo = (args, id, token) => spawnSync(process.execPath, [JO, ...args], { encoding: 'utf8', timeout: 60_000, env: cleanEnv({ ORCH_HOME: home, JO_URL: P(id), JO_TOKEN: token, PATH: process.env.PATH }) });
  // what a refusal must leave as it was: the releases (failures, later items, stage, plan) and the id counters
  const facts = async (id) => { const s = await state(id); return JSON.stringify({ releases: s.releases, seq: s.seq, agents: s.agents.map((a) => [a.id, a.job, a.status]) }); };
  // The verdicts of one project, sent in the given order by its QAQC stand-ins' tokens (the API hides tokens; the
  // scratch state.json holds them). Each send is checked: jo exit 0, or its "QAQC <aspect>:" line stored. One that did
  // not land is sent again only once 5 s show no new line, so a slow answer is never sent twice. Then the two hanging
  // stand-ins are ended and the engine resumes each into its done step. Every wait uses what is left of the case's
  // limit; step times are printed, never asserted.
  const sendVerdicts = async (st, id, sends, end) => {
    const t0 = Date.now();
    const step = (what) => st.diagnostic(`${id} ${what} at ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    const left = () => Math.max(0, end - Date.now());
    const disk = () => JSON.parse(fs.readFileSync(path.join(home, 'projects', id, 'state', 'state.json'), 'utf8'));
    const lines = async (aspect) => (await state(id)).releases[1].thread.filter((m) => m.text.startsWith(`QAQC ${aspect}: `)).length;
    const ags = await until(`${id} QAQC stand-ins running`, async () => {
      const by = Object.fromEntries(disk().agents.filter((a) => a.job === 'qaqc' && a.status === 'running' && a.pid && a.token).map((a) => [a.aspect, a]));
      return by.behaviour && by.security && by;
    }, left());
    step(`stand-ins ${ags.behaviour.id} and ${ags.security.id} running`);
    for (const [aspect, verdict, f] of sends) {
      const before = await lines(aspect);
      for (let n = 1; ; n++) {
        if (!left()) throw new Error(`timed out: ${id} ${aspect} verdict ${n}`);
        const j = jo(verdictJo(verdict, f), id, ags[aspect].token);
        const landed = j.status === 0 || await until(`${id} ${aspect} line`, async () => (await lines(aspect)) > before, Math.min(5000, left())).catch(() => false);
        if (landed) { step(`${aspect} ${verdict} stored (try ${n})`); break; }
        step(`${aspect} ${verdict} not stored (try ${n}): ${j.error?.code ?? j.stderr.trim()}`);
      }
    }
    for (const a of [ags.behaviour, ags.security]) {
      assert.ok(standIns(plan).includes(a.pid), `${a.id} pid ${a.pid} is a stand-in of this run`);
      process.kill(a.pid, 'SIGKILL');
    }
    step('stand-ins ended');
  };
  try {
    await t.test('G1a-G4b: each refusal word for word, 400 in the API, exit 1 in jo, nothing changes', async () => {
      const cases = [
        ['G1a', 'pass', [cosmetic(), { ...cosmetic(), kind: undefined }], G1a(2)],
        ['G1b', 'pass', [{ ...cosmetic(), kind: 'ui' }], G1b(1, 'ui')],
        ['G1b Broken', 'pass', [{ ...cosmetic(), kind: 'Broken' }], G1b(1, 'Broken')],
        ['G2a', 'pass', [repeat({ repeats: undefined })], G2a(1)],
        ['G2b', 'pass', [repeat({ repeats: 'F999' })], G2b(1, 'F999')],
        ['G3a', 'fail', [broken('x', { sev: 'minor' })], G3a(1, 'broken')],
        ['G3b', 'pass', [docs('x', { sev: 'critical' })], G3b(1, 'docs')],
        ['G4a none', 'fail', [], G4a],
        ['G4a only others', 'fail', [cosmetic(), docs()], G4a],
        ['G4b', 'pass', [cosmetic(), broken('x', { kind: 'security' })], G4b(2, 'security')],
      ];
      const before = await facts('projr');
      for (const [row, verdict, failures, text] of cases) {
        const r = await post(P('projr'), 'qaqc.verdict', { release: '1.5.0', verdict, summary: 's', failures }, 'tok-qa');
        assert.equal(r.status, 400, `${row}: ${JSON.stringify(r.body)}`);
        assert.equal(r.body.error, text, row);
        const j = jo(['qaqc', 'verdict', '--release', '1.5.0', '--verdict', verdict, '--summary', 's', '--failures-file', file(`${row.replace(/\W/g, '')}.json`, failures)], 'projr', 'tok-qa');
        assert.equal(j.status, 1, `${row} jo: ${j.stdout} ${j.stderr}`);
        assert.equal(j.stderr.trim(), text, `${row} jo`);
        assert.equal(await facts('projr'), before, `${row}: nothing changes`);
      }
    });

    await t.test('G2c: a repeat of what the open patch fixes is refused; only QAQC sends a verdict', async () => {
      const before = await facts('projr');
      const r = await post(P('projr'), 'qaqc.verdict', { release: '1.5.0', verdict: 'pass', failures: [repeat({ repeats: 'F122' })] }, 'tok-qa');
      assert.equal(r.status, 400);
      assert.equal(r.body.error, G2c(1, 'F122'));
      const j = jo(['qaqc', 'verdict', '--release', '1.5.0', '--verdict', 'pass', '--summary', 's', '--failures-file', file('g2c.json', [repeat({ repeats: 'F122' })])], 'projr', 'tok-qa');
      assert.equal(j.status, 1);
      assert.equal(j.stderr.trim(), G2c(1, 'F122'));
      const tm = await post(P('projr'), 'qaqc.verdict', { release: '1.5.0', verdict: 'pass', failures: [] }, 'tok-tm');
      assert.equal(tm.status, 400);
      assert.equal(await facts('projr'), before);
    });

    await t.test('A1: the plan check, in its order, through HTTP and jo with the task manager token; nothing stored', async () => {
      const b = { id: 'behaviour', title: 'Behaviour', why: 'G1-G10' };
      const sec = { id: 'security', title: 'Security', why: 'who may' };
      const cases = [
        ['not one of', [b, { id: 'perf', title: 'Performance', why: 'start' }], A1a('perf')],
        ['not one of, first', [{ id: 'expect', title: 'Product', why: 'x' }, b, sec], A1a('expect')],
        ['no id', [b, sec, { title: 'x', why: 'y' }], A1a('')],
        ['one missing', [b], A1b],
        ['one missing (security)', [sec, { ...sec }], A1b],
        ['twice', [b, sec, { ...b }], A1c('behaviour')],
        ['empty title', [{ ...b, title: '' }, sec], 'title is required'],
        ['empty why', [b, { ...sec, why: ' ' }], 'why is required'],
      ];
      const before = await facts('projr');
      for (const [row, aspects, text] of cases) {
        const r = await post(P('projr'), 'qaqc.plan', { release: '1.5.0', aspects }, 'tok-tm');
        assert.equal(r.status, 400, row);
        assert.equal(r.body.error, text, row);
        const j = jo(['qaqc', 'plan', '--release', '1.5.0', '--file', file(`a1-${row.replace(/\W/g, '')}.json`, aspects)], 'projr', 'tok-tm');
        assert.equal(j.status, 1, row);
        assert.ok(j.stderr.includes(text), `${row} jo: ${j.stderr}`);
        assert.equal(await facts('projr'), before, `${row}: nothing stored`);
      }
      const ok = await post(P('projr'), 'qaqc.plan', { release: '1.5.0', aspects: [sec, b] }, 'tok-tm');
      assert.equal(ok.status, 200, JSON.stringify(ok.body));
      assert.deepEqual((await state('projr')).releases[1].qaqcPlan.map((x) => x.id), ['security', 'behaviour']);
    });

    await t.test('C1: release start while setup is open is refused (400, exit 1, no release, no plan job); works once setup is done', async () => {
      const r = await post(P('projc'), 'release.start', { title: 'First', goal: 'g' }, 'tok-po');
      assert.equal(r.status, 400);
      assert.equal(r.body.error, C1);
      const j = jo(['release', 'start', '--title', 'First', '--goal', 'g'], 'projc', 'tok-po');
      assert.equal(j.status, 1);
      assert.equal(j.stderr.trim(), C1);
      let s = await state('projc');
      assert.equal(s.releases.length, 0);
      assert.ok(!s.agents.some((a) => a.job === 'plan'));
      const done = await post(P('projc'), 'setup.done', { major: 1, summary: 'set up' }, 'tok-setup');
      assert.equal(done.status, 200, JSON.stringify(done.body));
      const j2 = jo(['release', 'start', '--title', 'First', '--goal', 'g'], 'projc', 'tok-po');
      assert.equal(j2.status, 0, j2.stderr);
      s = await state('projc');
      assert.deepEqual(s.releases.map((x) => x.id), ['1.0.0']);
      // the home scope has no setup and no release start: its answer is never the C1 text
      const h = await post(ROOT, 'release.start', { title: 'x' });
      assert.notEqual(h.body.error, C1);
    });

    await t.test('G5, G6, G7, G10: two stand-ins pass with 4 findings (one verdict sent twice): knowledge, no patch, no lessons, jo show', async (st) => {
      const end = Date.now() + CASE_MS;
      await sendVerdicts(st, 'projp', [['behaviour', 'pass', pass3], ['behaviour', 'pass', pass3], ['security', 'pass', passRepeat]], end); // sent twice: filed once
      const s = await until('projp reaches knowledge', async () => { const x = await state('projp'); return x.releases[1].stage === 'knowledge' && x; }, Math.max(0, end - Date.now()));
      st.diagnostic(`projp knowledge, ${CASE_MS - (end - Date.now())} ms into the case`);
      const r = s.releases[1];
      assert.equal(s.releases.length, 2, 'no patch');
      assert.ok(!s.agents.some((a) => a.job === 'lessons'), 'no lessons agent');
      assert.deepEqual(r.later.map((l) => l.title), ['F161 cosmetic: Reason box 14 px on a phone', 'F162 cosmetic: Chip 11 px', 'F163 docs: A DOC line says repository', 'F164 repeat: Toast covers the Drop sheet (repeats 1.4.0/L3)']);
      assert.equal(r.later[0].why, 'behaviour QAQC of 1.5.0 at web/app.css .dlgfield textarea. Expected 16 px; actual 14 px.');
      assert.deepEqual(r.qaqc.flatMap((q) => q.failures.map((f) => f.later)), ['L1', 'L2', 'L3', 'L4']);
      const texts = r.thread.map((m) => m.text);
      assert.equal(texts.filter((x) => x === 'QAQC behaviour: pass. 3 findings went to jo later (L1 to L3): 2 cosmetic, 1 docs.').length, 2, 'once per verdict sent');
      assert.ok(texts.includes('QAQC security: pass. 1 finding went to jo later (L4): 1 repeat.'));
      assert.ok(texts.includes('QAQC says 1.5.0 works (4 findings went to jo later). Nothing to deploy: nothing changes in production. Product owner: update the Product Knowledge.'), texts.join('\n'));
      const shown = jo(['show', '1.5.0'], 'projp', 'tok-tm');
      assert.equal(shown.status, 0, shown.stderr);
      assert.ok(shown.stdout.includes('\n    behaviour pass 3 to later (L1-L3)\n'), shown.stdout);
      assert.ok(shown.stdout.includes('\n    security pass 1 to later (L4)'), shown.stdout);
      for (const l of r.later) assert.ok(shown.stdout.includes(`- ${l.id} (qaqc) ${l.title}: ${l.why}`), l.id);
    });

    await t.test('C2: the same with security first: the later items of each aspect and lines by content, the ids in arrival order', async (st) => {
      const end = Date.now() + CASE_MS;
      await sendVerdicts(st, 'projq', [['security', 'pass', passRepeat], ['behaviour', 'pass', pass3], ['behaviour', 'pass', pass3]], end);
      const s = await until('projq reaches knowledge', async () => { const x = await state('projq'); return x.releases[1].stage === 'knowledge' && x; }, Math.max(0, end - Date.now()));
      st.diagnostic(`projq knowledge, ${CASE_MS - (end - Date.now())} ms into the case`);
      const r = s.releases[1];
      assert.equal(s.releases.length, 2, 'no patch');
      assert.ok(!s.agents.some((a) => a.job === 'lessons'), 'no lessons agent');
      const sec = r.qaqc.find((q) => q.aspect === 'security');
      const beh = r.qaqc.find((q) => q.aspect === 'behaviour');
      assert.deepEqual(sec.failures.map((f) => [f.id, f.later]), [['F161', 'L1']], 'security first: F161, L1');
      assert.deepEqual(beh.failures.map((f) => [f.id, f.later]), [['F162', 'L2'], ['F163', 'L3'], ['F164', 'L4']]);
      assert.deepEqual(r.later.map((l) => l.title), ['F161 repeat: Toast covers the Drop sheet (repeats 1.4.0/L3)', 'F162 cosmetic: Reason box 14 px on a phone', 'F163 cosmetic: Chip 11 px', 'F164 docs: A DOC line says repository']);
      const texts = r.thread.map((m) => m.text);
      assert.equal(texts.filter((x) => x === 'QAQC behaviour: pass. 3 findings went to jo later (L2 to L4): 2 cosmetic, 1 docs.').length, 2, 'once per verdict sent');
      assert.ok(texts.includes('QAQC security: pass. 1 finding went to jo later (L1): 1 repeat.'), texts.join('\n'));
      assert.ok(texts.includes('QAQC says 1.5.0 works (4 findings went to jo later). Nothing to deploy: nothing changes in production. Product owner: update the Product Knowledge.'), texts.join('\n'));
      const shown = jo(['show', '1.5.0'], 'projq', 'tok-tm');
      assert.ok(shown.stdout.includes('\n    behaviour pass 3 to later (L2-L4)'), shown.stdout);
      assert.ok(shown.stdout.includes('\n    security pass 1 to later (L1)'), shown.stdout);
    });

    await t.test('G6, G7: a stand-in fails with 1 real and 2 others: a patch with 1 failure to fix, 2 later items, one lessons job', async () => {
      const s = await until('projf patched and its lessons job', async () => { const x = await state('projf'); return x.releases[1].stage === 'patched' && x.agents.some((a) => a.job === 'lessons') && x; });
      const r = s.releases[1];
      const p = s.releases.find((x) => x.id === '1.5.1');
      assert.deepEqual(p.failures.map((f) => [f.kind, f.title]), [['broken', 'Send twice posts two rows']]);
      assert.deepEqual(r.later.map((l) => l.title), ['F161 cosmetic: Reason box 14 px on a phone', 'F163 docs: A DOC line says repository']);
      assert.equal(s.agents.filter((a) => a.job === 'lessons').length, 1);
      assert.ok(r.thread.some((m) => m.text === 'QAQC says 1.5.0 needs a patch (1 real failure). Opened 1.5.1.'));
      const shown = jo(['show', '1.5.0'], 'projf', 'tok-tm');
      assert.ok(shown.stdout.includes('\n    behaviour fail 2 to later (L1-L2)\n'), shown.stdout);
    });
  } finally {
    eng.kill('SIGTERM');
    await eng.done;
    const end = Date.now() + 120_000;
    let left = standIns(plan);
    while (left.length && Date.now() < end) { await sleep(200); left = standIns(plan); }
    for (const pid of left) { try { process.kill(pid, 'SIGKILL'); } catch {} }
    fs.rmSync(dir, { recursive: true, force: true });
    assert.deepEqual(left, [], 'no stand-in outlives its engine');
  }
});
