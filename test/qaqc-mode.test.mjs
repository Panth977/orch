// 1.7.0 M1-M10: QAQC modes. The project's qaqcMode and test (M2, M3), jo release mode with its 11 refusals in order
// (M4), the stored shape and the thread lines (M5), risk words (M6), below the default (M7), patches and old releases
// (M8), the QAQC plan per mode (M9) and jo show's second line (M10).
//
// The texts are the release document's (knowledge/releases/1.7.0/modes.html), typed here, never read from the code.
// Two layers:
//   rules     lib/projects.mjs, lib/home.mjs, lib/commands.mjs, lib/flow.mjs and lib/lead.mjs over a state (no engine).
//             The owner here is the actor the server makes for a tokenless request it placed as the owner
//             ({ kind: 'owner', origin: 'owner' }); with the agent mark off it is { origin: 'unmarked (agent mark off)' }.
//   engine    a scratch engine (paused, nothing spawns) with real tokens over jo and HTTP: the release's product owner,
//             another product owner, developer, task manager, QAQC, R&D, the Main agent and the main orch. The owner's
//             own tokenless call needs the engine's agent mark: in an agent session (nice 10 or more) the engine runs
//             with the mark off, so the owner gets the mark-off text; at normal priority it is accepted.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { apply } from '../lib/commands.mjs';
import { PROJECT_KEYS } from '../lib/config.mjs';
import { aspectsOf, modeOf, planningEnds } from '../lib/flow.mjs';
import { homeApply } from '../lib/home.mjs';
import * as lead from '../lib/lead.mjs';
import { createProject, getProject, publicProject, updateProject } from '../lib/projects.mjs';
import { markOff } from '../lib/runner.mjs';
import { makeRelease, newState, openStore } from '../lib/store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const JO = path.join(HERE, '../bin/jo.mjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── the document's texts ──
const ONLY_OWNER = "Only the owner can set a project's QAQC mode, on the page or from their own terminal.";
const MARK_OFF_TEXT = 'Restart orch at normal priority to change a QAQC mode.';
const MODE_TEXT = 'qaqcMode is quick, normal or full.';
const TEST_TEXT = '--test is one command line, up to 500 characters.';
const NEEDS_TEST = (id) => `Quick needs the project's test command: set it first (jo project update ${id} --test "npm test").`;
const KEEPS_TEST = (name) => `${name}'s QAQC mode is Quick, which needs the test command: choose another mode first.`;
const SAID = (name, word) => `${name}'s QAQC mode is now ${word}.`;
const R1 = (v) => `Only the product owner of ${v} or the owner sets a release's QAQC mode.`;
const R2 = (v) => `No release ${v}.`;
const R3 = (v) => `${v} was dropped.`;
const R4 = (v, stage) => `${v} is in ${stage}: its QAQC mode is fixed once tasking starts.`;
const R5 = 'QAQC mode is quick, normal or full.';
const R6 = '--why needs one line on the risk, up to 300 characters.';
const R7 = (w) => `risk "${w}" is not one of money, customer-data, logins, tokens, owner-check, file-routes`;
const R8 = (v, w) => `${v} touches ${w}: it is always Full.`;
const R9 = (v, p, word) => `${v} is a patch of ${p}: it keeps ${word} or goes higher.`;
const R10 = (word, name, def) => `${word} is below ${name}'s default ${def}: only the owner can lower it, on the page or from their own terminal.`;
const R11 = (id) => `Quick needs the project's test command: the owner sets it in Settings > QAQC (jo project update ${id} --test "npm test").`;
const NORMAL_PLAN = (v) => `${v} is Normal: the QAQC plan has one aspect, behaviour`;
const QUICK_PLAN = (v) => `${v} is Quick: it has no QAQC plan; the test command checks it`;
const BOTH = 'the QAQC plan needs both aspects: behaviour and security';
const UNKNOWN = (id) => `aspect "${id}" is not one of behaviour, security: QAQC has two aspects`;
const TWICE = (id) => `aspect "${id}" is listed twice`;

const OWNER = { kind: 'owner', origin: 'owner' };
const OWNER_OFF = { kind: 'owner', origin: 'unmarked (agent mark off)' };
const rel = (id, stage, extra = {}) => ({ ...makeRelease({ id, title: `Release ${id}`, ...extra }), stage });
const fails = (fn, text) => assert.throws(fn, (e) => { assert.equal(e.message, text); return true; });
const as = (a) => ({ kind: 'agent', id: a.id, role: a.role });
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

// ── M2, M3: the project's settings ──
test('M2, M3: qaqcMode and test on a project: values, Quick needs a test command, a refusal changes nothing; 6 keys', () => {
  assert.deepEqual(PROJECT_KEYS, ['major', 'commit', 'ship', 'knowledge', 'qaqcMode', 'test']);
  const dir = tmp('orch-qmode-p-');
  try {
    const home = path.join(dir, 'home');
    const repo = (n) => { const r = path.join(dir, n); fs.mkdirSync(r, { recursive: true }); return r; };
    fails(() => createProject(home, { id: 'beta', name: 'Beta', repo: repo('a0'), settings: { qaqcMode: 'Full' } }), MODE_TEXT); // lower case only
    fails(() => createProject(home, { id: 'gamma', name: 'Gamma', repo: repo('a1'), settings: { qaqcMode: 'quick' } }), NEEDS_TEST('gamma'));
    fails(() => createProject(home, { id: 'delta', name: 'Delta', repo: repo('a2'), settings: { test: 'x'.repeat(501) } }), TEST_TEXT);
    const p = createProject(home, { id: 'alpha', name: 'Alpha', repo: repo('a3') });
    assert.equal(publicProject(p).qaqcMode, undefined, 'absent = normal, not sent');
    for (const bad of ['Normal', 'fast', 'QUICK']) fails(() => updateProject(home, 'alpha', { settings: { qaqcMode: bad } }), MODE_TEXT);
    fails(() => updateProject(home, 'alpha', { settings: { test: 'x'.repeat(501) } }), TEST_TEXT);
    fails(() => updateProject(home, 'alpha', { settings: { test: 'npm test\nrm -rf x' } }), TEST_TEXT);
    fails(() => updateProject(home, 'alpha', { name: 'Renamed', settings: { qaqcMode: 'quick' } }), NEEDS_TEST('alpha'));
    assert.equal(getProject(home, 'alpha').name, 'Alpha', 'a refused call changes nothing else');
    updateProject(home, 'alpha', { settings: { test: 'x'.repeat(500) } }); // 500 is in
    updateProject(home, 'alpha', { settings: { test: 'npm test' } });
    updateProject(home, 'alpha', { settings: { qaqcMode: 'quick' } });
    assert.equal(publicProject(getProject(home, 'alpha')).qaqcMode, 'quick');
    fails(() => updateProject(home, 'alpha', { settings: { test: '' } }), KEEPS_TEST('Alpha'));
    fails(() => updateProject(home, 'alpha', { settings: { qaqcMode: 'quick', test: '' } }), NEEDS_TEST('alpha')); // the same call removes it
    assert.deepEqual([getProject(home, 'alpha').settings.qaqcMode, getProject(home, 'alpha').settings.test], ['quick', 'npm test']);
    updateProject(home, 'alpha', { settings: { qaqcMode: 'full' } });
    updateProject(home, 'alpha', { settings: { test: '' } }); // not quick: removing it is allowed
    assert.equal(getProject(home, 'alpha').settings.test, undefined);
    updateProject(home, 'alpha', { settings: { qaqcMode: '' } }); // removes it: Normal again
    assert.equal(getProject(home, 'alpha').settings.qaqcMode, undefined);
    assert.equal(publicProject(getProject(home, 'alpha')).qaqcMode, undefined);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('M2: home project.update qaqcMode is the owner only (mark off its own text); test is set like ship', () => {
  const dir = tmp('orch-qmode-h-');
  try {
    const home = path.join(dir, 'home');
    fs.mkdirSync(path.join(dir, 'r'), { recursive: true });
    createProject(home, { id: 'alpha', name: 'Alpha', repo: path.join(dir, 'r') });
    const registry = { get: () => null, refresh() {}, summary: () => ({}) };
    const run = homeApply({ cfg: { home, major: 1 }, registry });
    const logs = [];
    const update = (args, actor) => run({}, 'project.update', args, actor, { log: (l) => logs.push(l) });
    for (const actor of [{ kind: 'main' }, { kind: 'rnd', id: 'R1' }, { kind: 'agent', id: 'A1', role: 'developer' }, { kind: 'agent', id: 'A2', role: 'product-owner' }, { kind: 'rnd', id: 'R2', role: 'setup' }, { kind: 'owner' }, { kind: 'owner', origin: 'agent' }]) {
      fails(() => update({ id: 'alpha', settings: { qaqcMode: 'full' } }, actor), ONLY_OWNER);
    }
    fails(() => update({ id: 'alpha', settings: { qaqcMode: 'full' } }, OWNER_OFF), MARK_OFF_TEXT);
    // 1.8.0 C6: the project scope's project.update (/p/<id>) gives the same mark-off text; every other sender the owner text
    const ps = newState();
    fails(() => apply(ps, 'project.update', { id: 'alpha', settings: { qaqcMode: 'full' } }, OWNER_OFF), MARK_OFF_TEXT);
    for (const actor of [{ kind: 'owner', origin: 'agent' }, { kind: 'agent', id: 'A1', role: 'developer' }, { kind: 'rnd', id: 'R1' }, { kind: 'rnd', id: 'R2', role: 'setup' }]) {
      fails(() => apply(ps, 'project.update', { id: 'alpha', settings: { qaqcMode: 'full' } }, actor), ONLY_OWNER);
    }
    fails(() => update({ id: 'alpha', settings: { qaqcMode: 'Full' } }, OWNER), MODE_TEXT);
    assert.equal(getProject(home, 'alpha').settings.qaqcMode, undefined, 'every refusal changed nothing');
    const r = update({ id: 'alpha', settings: { qaqcMode: 'full' } }, OWNER);
    assert.equal(r.said, SAID('Alpha', 'Full'));
    assert.equal(r.qaqcMode, 'full');
    assert.ok(logs.includes('project.update qaqcMode full by owner (project alpha)'));
    // test: like ship, the main orch and the Main agent may set it
    assert.equal(update({ id: 'alpha', settings: { test: 'npm test' } }, { kind: 'main' }).settings.test, 'npm test');
    assert.equal(update({ id: 'alpha', settings: { test: 'npm run check' } }, { kind: 'rnd', id: 'R1' }).settings.test, 'npm run check');
    assert.equal(update({ id: 'alpha', settings: { qaqcMode: 'quick' } }, OWNER).said, SAID('Alpha', 'Quick'));
    fails(() => update({ id: 'alpha', settings: { test: '' } }, { kind: 'main' }), KEEPS_TEST('Alpha'));
    assert.equal(update({ id: 'alpha', settings: { qaqcMode: '' } }, OWNER).said, SAID('Alpha', 'Normal'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('M2, M3: jo setup done --qaqc-mode --test by the Setup Agent writes the project settings', () => {
  const dir = tmp('orch-qmode-s-');
  try {
    const home = path.join(dir, 'home');
    fs.mkdirSync(path.join(dir, 'r'), { recursive: true });
    createProject(home, { id: 'alpha', name: 'Alpha', repo: path.join(dir, 'r') });
    const SETUP = { kind: 'rnd', id: 'R2', role: 'setup' };
    const ctx = () => ({ cfg: { home, projectId: 'alpha', name: 'Alpha' } });
    const s = newState();
    fails(() => apply(s, 'setup.done', { major: 1, qaqcMode: 'Full', summary: 'x' }, SETUP, ctx()), MODE_TEXT);
    fails(() => apply(s, 'setup.done', { major: 1, test: 'a\nb', summary: 'x' }, SETUP, ctx()), TEST_TEXT);
    fails(() => apply(s, 'setup.done', { major: 1, qaqcMode: 'quick', summary: 'x' }, SETUP, ctx()), NEEDS_TEST('alpha'));
    fails(() => apply(s, 'setup.done', { major: 1, qaqcMode: 'normal', summary: 'x' }, OWNER_OFF, ctx()), MARK_OFF_TEXT);
    fails(() => apply(s, 'setup.done', { major: 1, qaqcMode: 'normal', summary: 'x' }, { kind: 'owner', origin: 'agent' }, ctx()), ONLY_OWNER);
    assert.equal(s.setup?.done, undefined, 'nothing stored by a refusal');
    assert.deepEqual(getProject(home, 'alpha').settings, {});
    const c = ctx();
    apply(s, 'setup.done', { major: 1, qaqcMode: 'quick', test: 'npm test', summary: 'x' }, SETUP, c);
    assert.equal(s.setup.done, true);
    assert.deepEqual([getProject(home, 'alpha').settings.qaqcMode, getProject(home, 'alpha').settings.test], ['quick', 'npm test']);
    assert.deepEqual([c.cfg.qaqcMode, c.cfg.test], ['quick', 'npm test'], 'the engine cfg of the project follows at once');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ── M4-M7: jo release mode over a state ──
function modeState() {
  const s = newState();
  s.setup = { done: true };
  s.releases.push(
    rel('1.5.0', 'achieved', { }),
    rel('1.5.1', 'queued', { kind: 'patch', parent: '1.5.0' }),
    { ...rel('1.6.0', 'dropped'), dropped: { at: '2026-12-28T10:00:00.000Z', why: 'x', stage: 'queued' } },
    rel('1.7.0', 'build'),
    rel('1.8.0', 'planning'),
  );
  s.releases[0].qaqcMode = { mode: 'normal', why: 'Everyday', risks: [], by: 'product-owner', at: '2026-12-28T09:00:00.000Z' };
  s.releases[1].qaqcMode = { mode: 'normal', why: 'kept from 1.5.0', risks: [], by: 'parent', at: '2026-12-28T09:30:00.000Z' };
  s.agents.push(
    { id: 'A1', role: 'product-owner', job: 'plan', release: '1.8.0', status: 'running' },
    { id: 'A2', role: 'product-owner', job: 'plan', release: '1.5.1', status: 'running' },
    { id: 'A3', role: 'developer', job: 'build', release: '1.7.0', status: 'running' },
    { id: 'A4', role: 'task-manager', job: 'tasking', release: '1.8.0', status: 'running' },
    { id: 'A5', role: 'qaqc', job: 'qaqc', release: '1.8.0', status: 'running' },
    { id: 'A6', role: 'product-owner', job: 'knowledge', release: '1.7.0', status: 'running' },
  );
  return s;
}
const PO = { kind: 'agent', id: 'A1', role: 'product-owner' };
const cfgOf = (extra = {}) => ({ cfg: { name: 'Alpha', projectId: 'alpha', qaqcMode: null, test: null, ...extra } });

test('M4: the 11 refusals, each in its order, nothing stored', () => {
  const s = modeState();
  const before = JSON.stringify(s);
  const mode = (args, actor, ctx = cfgOf()) => apply(s, 'release.mode', args, actor, ctx);
  // 1: not the release's product owner and not the owner; every later case is wrong too
  for (const actor of [as(s.agents[2]), as(s.agents[3]), as(s.agents[4]), as(s.agents[5]), { kind: 'agent', id: 'A2', role: 'product-owner' }, { kind: 'main' }, { kind: 'owner' }, { kind: 'owner', origin: 'agent' }]) {
    fails(() => mode({ version: '1.8.0', mode: 'pay', why: '', risks: 'pay' }, actor), R1('1.8.0'));
  }
  fails(() => mode({ version: '1.9.0', mode: 'pay' }, as(s.agents[2])), R1('1.9.0'));
  fails(() => mode({ version: '1.8.0', mode: 'full', why: 'x' }, OWNER_OFF), MARK_OFF_TEXT);
  fails(() => mode({ version: '1.9.0', mode: 'pay', why: '' }, OWNER), R2('1.9.0')); // 2
  fails(() => mode({ version: '1.6.0', mode: 'pay', why: '' }, OWNER), R3('1.6.0')); // 3
  fails(() => mode({ version: '1.7.0', mode: 'pay', why: '' }, OWNER), R4('1.7.0', 'build')); // 4
  fails(() => mode({ version: '1.5.0', mode: 'full', why: 'x' }, OWNER), R4('1.5.0', 'achieved'));
  for (const m of ['Full', 'fast', '', undefined]) fails(() => mode({ version: '1.8.0', mode: m, why: '', risks: 'pay' }, OWNER), R5); // 5
  for (const why of [undefined, '', '   ', 'x'.repeat(301), 'one\ntwo']) fails(() => mode({ version: '1.8.0', mode: 'quick', why, risks: 'pay' }, OWNER), R6); // 6
  fails(() => mode({ version: '1.8.0', mode: 'quick', why: 'x', risks: 'logins,pay' }, OWNER), R7('pay')); // 7
  fails(() => mode({ version: '1.8.0', mode: 'normal', why: 'x', risks: 'tokens,logins' }, OWNER), R8('1.8.0', 'logins')); // 8: first in list order
  fails(() => mode({ version: '1.8.0', mode: 'quick', why: 'x', risks: ['money'] }, OWNER), R8('1.8.0', 'money'));
  fails(() => mode({ version: '1.5.1', mode: 'quick', why: 'x' }, OWNER, cfgOf({ test: 'npm test' })), R9('1.5.1', '1.5.0', 'Normal')); // 9
  fails(() => mode({ version: '1.8.0', mode: 'quick', why: 'x' }, PO, cfgOf({ test: 'npm test' })), R10('Quick', 'Alpha', 'Normal')); // 10
  fails(() => mode({ version: '1.8.0', mode: 'normal', why: 'x' }, PO, cfgOf({ qaqcMode: 'full' })), R10('Normal', 'Alpha', 'Full'));
  fails(() => mode({ version: '1.8.0', mode: 'quick', why: 'x' }, OWNER), R11('alpha')); // 11
  fails(() => mode({ mode: 'quick', why: 'x' }, { kind: 'agent', id: 'A2', role: 'product-owner' }, cfgOf({ qaqcMode: 'quick' })), R9('1.5.1', '1.5.0', 'Normal')); // the product owner's own release by default
  assert.equal(JSON.stringify(s), before, 'nothing stored by any refusal');
});

test('M5, M6, M7: accepted calls: stored shape, thread lines, risks only added, the owner may go lower', () => {
  const s = modeState();
  const r = s.releases.find((x) => x.id === '1.8.0');
  const mode = (args, actor, ctx = cfgOf()) => apply(s, 'release.mode', args, actor, ctx);
  const res = mode({ mode: 'full', why: 'Changes the sign-in form.', risks: 'logins' }, PO); // version: its own release
  assert.equal(res.line, '1.8.0 QAQC: Full · touches logins');
  assert.deepEqual(Object.keys(r.qaqcMode).sort(), ['at', 'by', 'mode', 'risks', 'why']);
  assert.deepEqual({ ...r.qaqcMode, at: null }, { mode: 'full', why: 'Changes the sign-in form.', risks: ['logins'], by: 'product-owner', at: null });
  assert.ok(!Number.isNaN(Date.parse(r.qaqcMode.at)));
  assert.equal(r.thread.at(-1).text, 'QAQC mode of 1.8.0: Full, touches logins (set by the product owner). Why: Changes the sign-in form.');
  // M6: nobody lowers it, the owner neither, and a call without --risk keeps the stored ones
  fails(() => mode({ version: '1.8.0', mode: 'normal', why: 'x' }, PO), R8('1.8.0', 'logins'));
  fails(() => mode({ version: '1.8.0', mode: 'quick', why: 'x' }, OWNER, cfgOf({ test: 'npm test' })), R8('1.8.0', 'logins'));
  const two = mode({ version: '1.8.0', mode: 'full', why: 'Also the API keys', risks: ['tokens'] }, PO);
  assert.deepEqual(r.qaqcMode.risks, ['logins', 'tokens'], 'only ever added, kept in list order');
  assert.equal(two.line, '1.8.0 QAQC: Full · touches logins, tokens');
  assert.equal(r.qaqcMode.why, 'Also the API keys', 'a second call replaces the why');
  mode({ version: '1.8.0', mode: 'full', why: 'Same' }, OWNER);
  assert.deepEqual([r.qaqcMode.risks, r.qaqcMode.by], [['logins', 'tokens'], 'owner']);
  assert.equal(r.thread.at(-1).text, 'QAQC mode of 1.8.0: Full, touches logins, tokens (set by the owner). Why: Same.');
  // M7: the owner may go below the default; the product owner up to it
  const t = modeState();
  const r2 = t.releases.find((x) => x.id === '1.8.0');
  const res2 = apply(t, 'release.mode', { mode: 'quick', why: 'A typo fix' }, OWNER, cfgOf({ qaqcMode: 'full', test: 'npm test' })); // owner: the release in planning
  assert.equal(res2.line, '1.8.0 QAQC: Quick');
  assert.equal(r2.thread.at(-1).text, 'QAQC mode of 1.8.0: Quick (set by the owner). Why: A typo fix.');
  assert.equal(r2.testMax, 3);
  apply(t, 'release.mode', { version: '1.8.0', mode: 'normal', why: 'x' }, PO, cfgOf({ qaqcMode: 'normal' }));
  assert.deepEqual([r2.qaqcMode.mode, r2.qaqcMode.by], ['normal', 'product-owner']);
  apply(t, 'release.mode', { version: '1.8.0', mode: 'quick', why: 'x' }, PO, cfgOf({ qaqcMode: 'quick', test: 'npm test' }));
  assert.equal(r2.qaqcMode.mode, 'quick', 'default quick: the product owner may set quick');
  // a patch may go higher
  apply(t, 'release.mode', { version: '1.5.1', mode: 'full', why: 'x', risks: 'file-routes' }, OWNER);
  assert.equal(t.releases.find((x) => x.id === '1.5.1').qaqcMode.mode, 'full');
});

test('M5: planning ends: the project default, raised to the default, raised to Normal without a test command', () => {
  const s = newState();
  const r = rel('1.8.0', 'planning');
  s.releases.push(r);
  planningEnds(s, { qaqcMode: null }, r);
  assert.deepEqual({ ...r.qaqcMode, at: null }, { mode: 'normal', why: 'project default', risks: [], by: 'default', at: null });
  assert.equal(r.thread.at(-1).text, 'QAQC mode of 1.8.0: Normal (project default).');
  const r2 = rel('1.9.0', 'planning');
  s.releases.push(r2);
  r2.qaqcMode = { mode: 'normal', why: 'x', risks: [], by: 'product-owner', at: 't' };
  planningEnds(s, { qaqcMode: 'full' }, r2);
  assert.deepEqual([r2.qaqcMode.mode, r2.qaqcMode.by], ['full', 'default']);
  assert.equal(r2.thread.at(-1).text, 'QAQC mode of 1.9.0 raised to Full: the project default is Full.');
  const r3 = rel('1.10.0', 'planning');
  s.releases.push(r3);
  r3.qaqcMode = { mode: 'quick', why: 'tiny', risks: [], by: 'owner', at: 't' };
  planningEnds(s, { qaqcMode: 'full', test: 'npm test' }, r3);
  assert.deepEqual([r3.qaqcMode.mode, r3.thread.length], ['quick', 0], "the owner's own mode below the default is kept, no line");
  planningEnds(s, { qaqcMode: 'normal', test: null }, r3);
  assert.equal(r3.qaqcMode.mode, 'normal');
  assert.equal(r3.thread.at(-1).text, 'QAQC mode of 1.10.0 raised to Normal: the project has no test command.');
  const r4 = rel('1.11.0', 'planning');
  s.releases.push(r4);
  planningEnds(s, { qaqcMode: 'quick', test: null }, r4);
  assert.equal(r4.qaqcMode.mode, 'normal');
  assert.equal(r4.thread.at(-1).text, 'QAQC mode of 1.11.0 raised to Normal: the project has no test command.');
});

test('M8: a patch keeps its release mode and risks; a release before 1.7.0 reads Full; a set-up version takes the default', () => {
  const s = newState();
  const a = rel('1.8.0', 'patched');
  a.qaqcMode = { mode: 'full', why: 'logins', risks: ['logins'], by: 'product-owner', at: 't' };
  const old = rel('1.5.0', 'patched'); // made before 1.7.0: no stored mode
  const n = rel('1.9.0', 'patched');
  n.qaqcMode = { mode: 'normal', why: 'x', risks: [], by: 'default', at: 't' };
  s.releases.push(a, old, n);
  const p1 = lead.startPatch(s, a, [], 'fix', { qaqcMode: 'normal' });
  assert.deepEqual({ ...p1.qaqcMode, at: null }, { mode: 'full', why: 'kept from 1.8.0', risks: ['logins'], by: 'parent', at: null });
  const p2 = lead.startPatch(s, old, [], 'fix', { qaqcMode: 'normal' });
  assert.deepEqual([p2.qaqcMode.mode, p2.qaqcMode.why, p2.qaqcMode.by], ['full', 'kept from 1.5.0', 'parent']);
  const p3 = lead.startPatch(s, n, [], 'fix', { qaqcMode: 'full' });
  assert.equal(p3.qaqcMode.mode, 'normal', 'the parent wins over the default');
  p3.stage = 'patched';
  const p4 = lead.startPatch(s, p3, [], 'again', {});
  assert.deepEqual([p4.qaqcMode.mode, p4.qaqcMode.why], ['normal', `kept from ${p3.id}`], 'a patch of a patch keeps the chain');
  const t = newState();
  const p5 = lead.startPatch(t, '0.4.0', [], 'bug', { qaqcMode: 'full' });
  assert.deepEqual([p5.qaqcMode.mode, p5.qaqcMode.by], ['full', 'default']);
  const p6 = lead.startPatch(newState(), '0.4.0', [], 'bug', { qaqcMode: 'quick', test: null });
  assert.equal(p6.qaqcMode.mode, 'normal', 'Quick without a test command opens as Normal');
  // any reader of a release with no stored mode
  assert.equal(modeOf(old, { qaqcMode: 'quick' }), 'full');
  assert.equal(modeOf(rel('2.0.0', 'build'), { qaqcMode: 'normal' }), 'full');
  assert.equal(modeOf(rel('2.0.0', 'queued'), { qaqcMode: 'quick' }), 'quick');
  assert.equal(modeOf(rel('2.0.0', 'planning'), null), 'normal');
});

test('M9: jo qaqc plan takes exactly the aspects of the mode, refusals in order', () => {
  assert.deepEqual([aspectsOf('quick'), aspectsOf('normal'), aspectsOf('full')], [[], ['behaviour'], ['behaviour', 'security']]);
  const s = newState();
  const mk = (id, mode) => { const r = rel(id, 'tasking'); if (mode) r.qaqcMode = { mode, why: 'x', risks: [], by: 'owner', at: 't' }; s.releases.push(r); return r; };
  const n = mk('1.8.0', 'normal');
  const f = mk('1.9.0', 'full');
  const q = mk('1.10.0', 'quick');
  const old = mk('1.7.0', null);
  const TM = { kind: 'agent', id: 'A4', role: 'task-manager' };
  s.agents.push({ id: 'A4', role: 'task-manager', job: 'tasking', release: '1.8.0', status: 'running' });
  const A = (...ids) => ids.map((id) => ({ id, title: id, why: 'w' }));
  const plan = (release, aspects) => apply(s, 'qaqc.plan', { release, aspects }, TM, cfgOf());
  // Normal
  fails(() => plan('1.8.0', A('perf', 'security')), UNKNOWN('perf'));
  fails(() => plan('1.8.0', A('behaviour', 'security')), NORMAL_PLAN('1.8.0'));
  fails(() => plan('1.8.0', A('security')), NORMAL_PLAN('1.8.0'));
  fails(() => plan('1.8.0', A('behaviour', 'behaviour')), TWICE('behaviour'));
  assert.equal(n.qaqcPlan.length, 0, 'nothing stored');
  plan('1.8.0', A('behaviour'));
  assert.deepEqual(n.qaqcPlan.map((x) => x.id), ['behaviour']);
  // Full (and a release before 1.7.0)
  for (const v of ['1.9.0', '1.7.0']) {
    fails(() => plan(v, A('perf')), UNKNOWN('perf'));
    fails(() => plan(v, A('behaviour')), BOTH);
    fails(() => plan(v, A('behaviour', 'security', 'behaviour')), TWICE('behaviour'));
    plan(v, A('security', 'behaviour'));
  }
  assert.equal(f.qaqcPlan.length, 2);
  assert.equal(old.qaqcPlan.length, 2);
  // Quick
  for (const asp of [A('behaviour'), A('perf'), []]) fails(() => plan('1.10.0', asp), QUICK_PLAN('1.10.0'));
  assert.equal(q.qaqcPlan.length, 0);
});

// ── the engine layer ──
const JO_VARS = ['JO_TOKEN', 'JO_AGENT', 'JO_STATE_DIR', 'JO_REPO', 'JO_PROJECT', 'JO_MEMORY_DIR', 'JO_FLAG', 'JO_MAIN', 'JO_URL', 'JO_HOME_URL', 'JO_RND', 'JO_SETUP'];
const cleanEnv = (extra = {}) => { const e = { ...process.env }; for (const k of JO_VARS) delete e[k]; return { ...e, ...extra }; };
// A new connection per request: spawnSync blocks this process and a kept-alive socket would answer ECONNRESET (F132).
const fetch = (url, { method = 'GET', headers = {}, body } = {}) => new Promise((ok, bad) => {
  const r = http.request(url, { method, headers, agent: false }, (res) => {
    const parts = [];
    res.on('data', (d) => parts.push(d));
    res.on('end', () => { const text = Buffer.concat(parts).toString('utf8'); ok({ status: res.statusCode, text, json: async () => JSON.parse(text) }); });
    res.on('error', bad);
  });
  r.on('error', bad);
  r.end(body);
});
const freePort = async () => { for (;;) { const p = await new Promise((ok, bad) => { const s = net.createServer(); s.on('error', bad); s.listen(0, '0.0.0.0', () => { const { port } = s.address(); s.close(() => ok(port)); }); }); if (p >= 50_000) return p; } };

function scratch() {
  const dir = tmp('orch-qaqc-mode-');
  const home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ owner: 'Owner', demo: false, maxAgents: 6, maxDevs: 2 }, null, 2) + '\n');
  const repo = path.join(dir, 'repos', 'alpha');
  fs.mkdirSync(repo, { recursive: true });
  createProject(home, { id: 'alpha', name: 'Alpha', repo });
  const now = new Date().toISOString();
  const st = openStore(path.join(home, 'projects', 'alpha', 'state'));
  const s = st.state;
  s.setup = { done: true, at: now, by: 'owner', summary: null };
  s.releases.push(rel('1.0.0', 'achieved'), rel('1.1.0', 'planning'), rel('1.2.0', 'queued'), rel('1.0.1', 'queued', { kind: 'patch', parent: '1.0.0' }));
  s.releases[2].qaqcMode = { mode: 'quick', why: 'tiny', risks: [], by: 'owner', at: now };
  s.releases[2].tests = [{ n: 1, exit: 0, ms: 130_000, at: now, log: 'tests/1.2.0/run-1.log' }];
  s.releases[2].testMax = 3;
  s.releases[3].qaqcMode = { mode: 'full', why: 'kept from 1.0.0', risks: [], by: 'parent', at: now };
  s.agents.push(
    { id: 'A21', role: 'product-owner', job: 'plan', release: '1.1.0', status: 'done', token: 'tok-po', runs: 1 },
    { id: 'A22', role: 'task-manager', job: 'tasking', release: '1.1.0', status: 'done', token: 'tok-tm', runs: 1 },
    { id: 'A23', role: 'developer', job: 'build', release: '1.1.0', status: 'done', token: 'tok-dev', runs: 1 },
    { id: 'A24', role: 'qaqc', job: 'qaqc', release: '1.1.0', status: 'done', token: 'tok-qa', runs: 1 },
    { id: 'A25', role: 'product-owner', job: 'knowledge', release: '1.0.0', status: 'done', token: 'tok-po2', runs: 1 },
  );
  s.seq.agent = 25;
  const session = (id, title, token, extra = {}) => ({ id, title, token, created_at: now, updated_at: now, session_id: `00000000-0000-4000-8000-00000000000${id.slice(1)}`, started: false, status: 'idle', pid: null, log: null, run_started_at: null, runs: 0, cost_usd: 0, activity: null, stop: false, messages: [], ...extra });
  s.rnd.sessions.push(session('R1', 'R&D', 'tok-rnd'), session('R2', 'Setup', 'tok-setup', { role: 'setup' }));
  s.rnd.seq.session = 2;
  st.save();
  const hs = openStore(path.join(home, 'home'));
  hs.state.rnd.sessions.push(session('R1', 'Main', 'tok-main'));
  hs.state.rnd.seq.session = 1;
  hs.save();
  const plan = path.join(dir, 'plan.json');
  fs.writeFileSync(plan, JSON.stringify({ i: 0, calls: [], steps: Array(50).fill('hang') }));
  return { dir, home, plan };
}

const ORIGIN_TEST_MS = 60_000;
const ORIGIN_LATE_TEST = `not known within ${ORIGIN_TEST_MS / 1000} s`;
const logLines = (home) => { try { return fs.readFileSync(path.join(home, 'engine.log'), 'utf8').split('\n').filter(Boolean); } catch { return []; } };
// Retries a tokenless owner jo call within an overall budget ONLY when the engine logged a sender-lookup timeout/busy
// refusal under heavy whole-suite load (1.11.0 L1, F219), never on any real security refusal.
async function ownerJo(home, run, prefix, budgetMs = 120_000) {
  const end = Date.now() + budgetMs;
  for (;;) {
    const before = logLines(home).length;
    const r = run();
    if (r.status === 0 || markOff() || Date.now() >= end) return r;
    if (!logLines(home).slice(before).some((l) => l.endsWith(`${prefix} refused: tokenless sender is ${ORIGIN_LATE_TEST}`))) return r;
    await sleep(500);
  }
}

async function engineOn(home, plan) {
  for (let i = 0; i < 6; i++) {
    const port = await freePort();
    const env = cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_HTTPS_PORT: '0', JO_CLAUDE_BIN: path.join(HERE, 'fake-claude.mjs'), JO_TICK_MS: '300', JO_BELL_CMD: '', FAKE_PLAN: plan, JO_ORIGIN_MS: String(ORIGIN_TEST_MS) });
    const eng = spawn(process.execPath, [path.join(HERE, '../lib/engine.mjs')], { env, stdio: 'ignore' });
    eng.done = new Promise((r) => eng.on('exit', r));
    let gone = false;
    eng.done.then(() => { gone = true; });
    const end = Date.now() + 60_000;
    while (!gone && Date.now() < end) {
      try { if ((await (await fetch(`http://127.0.0.1:${port}/p/alpha/api/state`)).json()).state.engine.pid === eng.pid) return { eng, port }; } catch {}
      await sleep(150);
    }
    eng.kill('SIGTERM');
    await eng.done;
  }
  throw new Error('the scratch engine did not start');
}

test('M2, M4, M10 on a scratch engine: real tokens through jo and HTTP, jo show second line', { timeout: 300_000 }, async () => {
  const { dir, home, plan } = scratch();
  const { eng, port } = await engineOn(home, plan);
  const ROOT = `http://127.0.0.1:${port}`;
  const P = `${ROOT}/p/alpha`;
  const jo = (args, token) => spawnSync(process.execPath, [JO, ...args], { env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_URL: P, ...(token ? { JO_TOKEN: token } : {}) }), encoding: 'utf8', timeout: ORIGIN_TEST_MS + 60_000 });
  const post = async (base, name, args, { token, main } = {}) => {
    const headers = { 'content-type': 'application/json', origin: ROOT, ...(token ? { authorization: `Bearer ${token}` } : {}), ...(main ? { 'x-jo-actor': 'main' } : {}) };
    const r = await fetch(`${base}/api/cmd`, { method: 'POST', headers, body: JSON.stringify({ name, args }) });
    return { status: r.status, body: await r.json() };
  };
  const state = async () => (await (await fetch(`${P}/api/state`)).json()).state;
  try {
    // M10 before anything is set
    const showLine = (v) => jo(['show', v]).stdout.split('\n')[1];
    assert.equal(showLine('1.0.0'), 'QAQC: Full · before modes');
    assert.equal(showLine('1.1.0'), 'QAQC: not set (project default Normal)');
    assert.equal(showLine('1.2.0'), 'Test command: passed (try 1 of 3, exit 0, 2 min 10 s)');
    assert.equal(showLine('1.0.1'), 'QAQC: Full · kept from 1.0.0');
    const payload = await (await fetch(`${P}/api/state`)).json();
    assert.equal(payload.qaqcModes, true, 'qaqcModes on a project /api/state');
    assert.equal((await (await fetch(`${ROOT}/api/state`)).json()).qaqcModes, true, 'and on home');
    // M4 refusal 1 for every token that is not 1.1.0's product owner
    for (const token of ['tok-dev', 'tok-tm', 'tok-qa', 'tok-po2']) {
      const r = jo(['release', 'mode', '1.1.0', 'full', '--why', 'x'], token);
      assert.equal(r.status, 1, `${token}: ${r.stdout}${r.stderr}`);
      assert.ok(r.stderr.includes(R1('1.1.0')), `${token}: ${r.stderr}`);
    }
    // R&D and the Setup thread get refusal 1 too (M4 names them).
    for (const token of ['tok-rnd', 'tok-setup']) {
      const r = jo(['release', 'mode', '1.1.0', 'full', '--why', 'x'], token);
      assert.equal(r.status, 1, `${token}: ${r.stdout}`);
      assert.ok(r.stderr.includes(R1('1.1.0')), `${token}: ${r.stderr}`);
    }
    for (const [base, opts] of [[ROOT, { token: 'tok-main' }], [P, { main: true }]]) {
      const r = await post(base, 'release.mode', { version: '1.1.0', mode: 'full', why: 'x' }, opts);
      assert.equal(r.status, 400);
      assert.equal(r.body.error, R1('1.1.0'));
    }
    assert.equal((await state()).releases[1].qaqcMode, undefined, 'nothing stored');
    // the release's own product owner, version by default
    const ok = jo(['release', 'mode', 'full', '--why', 'Changes the sign-in form.', '--risk', 'logins'], 'tok-po');
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(ok.stdout.trim(), '1.1.0 QAQC: Full · touches logins');
    const s1 = await state();
    assert.deepEqual([s1.releases[1].qaqcMode.mode, s1.releases[1].qaqcMode.risks, s1.releases[1].qaqcMode.by], ['full', ['logins'], 'product-owner']);
    assert.equal(s1.releases[1].thread.at(-1).text, 'QAQC mode of 1.1.0: Full, touches logins (set by the product owner). Why: Changes the sign-in form.');
    assert.equal(showLine('1.1.0'), 'QAQC: Full · touches logins · set by the product owner');
    const low = jo(['release', 'mode', 'normal', '--why', 'x'], 'tok-po');
    assert.equal(low.status, 1);
    assert.ok(low.stderr.includes(R8('1.1.0', 'logins')), low.stderr);
    // M2: project qaqcMode is the owner's: every agent token, the Main agent, the main orch refused
    for (const [base, opts] of [[P, { token: 'tok-po' }], [ROOT, { token: 'tok-dev' }], [ROOT, { token: 'tok-main' }], [ROOT, { main: true }]]) {
      const r = await post(base, 'project.update', { id: 'alpha', settings: { qaqcMode: 'full' } }, opts);
      assert.equal(r.status, 400, JSON.stringify(r.body));
      assert.equal(r.body.error, ONLY_OWNER);
    }
    assert.equal(getProject(home, 'alpha').settings.qaqcMode, undefined);
    // the owner's own tokenless call: the mark-off text in an agent session, accepted at normal priority
    const om = await ownerJo(home, () => jo(['release', 'mode', '1.2.0', 'full', '--why', 'Owner says so']), 'release.mode 1.2.0');
    const op = await ownerJo(home, () => jo(['project', 'update', 'alpha', '--qaqc-mode', 'full']), 'project.update qaqcMode alpha');
    if (markOff()) {
      assert.equal(om.status, 1);
      assert.ok(om.stderr.includes(MARK_OFF_TEXT), om.stderr);
      assert.equal(op.status, 1);
      assert.ok(op.stderr.includes(MARK_OFF_TEXT), op.stderr);
      assert.equal(getProject(home, 'alpha').settings.qaqcMode, undefined);
    } else {
      assert.equal(om.status, 0, om.stderr);
      assert.equal(om.stdout.trim(), '1.2.0 QAQC: Full');
      assert.equal(op.status, 0, op.stderr);
      assert.ok(op.stdout.includes(SAID('Alpha', 'Full')), op.stdout);
      assert.equal(getProject(home, 'alpha').settings.qaqcMode, 'full');
    }
  } finally {
    eng.kill('SIGTERM');
    await eng.done;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('M2: a refused create writes nothing, so the same id is free for the next create', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-mode-create-'));
  const home = path.join(dir, 'home');
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(repo);
  spawnSync('git', ['init', '-q', repo]);
  try {
    assert.throws(() => createProject(home, { id: 'alpha', name: 'Alpha', repo, settings: { qaqcMode: 'quick' } }), { message: 'Quick needs the project\'s test command: set it first (jo project update alpha --test "npm test").' });
    assert.ok(!fs.existsSync(path.join(home, 'projects', 'alpha')), 'no folder left');
    assert.equal(createProject(home, { id: 'alpha', name: 'Alpha', repo, settings: { qaqcMode: 'quick', test: 'npm test' } }).id, 'alpha');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('review fixes: the owner\'s mode is a floor for the product owner; a mode at create and after setup is the owner\'s', () => {
  // 10b: the owner raises 1.8.0 to Full (no risk); its product owner cannot set it back to the default.
  const s = modeState();
  const r = s.releases.find((x) => x.id === '1.8.0');
  apply(s, 'release.mode', { version: '1.8.0', mode: 'full', why: 'I want both aspects' }, OWNER, cfgOf());
  fails(() => apply(s, 'release.mode', { version: '1.8.0', mode: 'normal', why: 'x' }, PO, cfgOf()), "Normal is below the owner's Full for 1.8.0: only the owner can lower it, on the page or from their own terminal.");
  assert.equal(r.qaqcMode.mode, 'full');
  apply(s, 'release.mode', { version: '1.8.0', mode: 'normal', why: 'back to the default' }, OWNER, cfgOf());
  assert.equal(r.qaqcMode.mode, 'normal', 'the owner may lower it');
  // project.create with a mode: the owner only (the Main agent and the main orch make projects, not modes)
  const dir = tmp('orch-qmode-c-');
  try {
    const home = path.join(dir, 'home');
    fs.mkdirSync(path.join(dir, 'r1'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'r2'), { recursive: true });
    const run = homeApply({ cfg: { home, major: 1 }, registry: { get: () => null, refresh() {}, summary: () => ({}) } });
    for (const actor of [{ kind: 'main' }, { kind: 'rnd', id: 'R1' }, { kind: 'owner', origin: 'agent' }]) fails(() => run({}, 'project.create', { name: 'Alpha', repo: path.join(dir, 'r1'), settings: { qaqcMode: 'full' } }, actor, {}), ONLY_OWNER);
    fails(() => run({}, 'project.create', { name: 'Alpha', repo: path.join(dir, 'r1'), settings: { qaqcMode: 'full' } }, OWNER_OFF, {}), 'Restart orch at normal priority to change a QAQC mode.');
    assert.equal(run({}, 'project.create', { name: 'Beta', repo: path.join(dir, 'r2') }, { kind: 'rnd', id: 'R1' }, {}).id, 'beta', 'no mode: as before');
    assert.equal(run({}, 'project.create', { name: 'Alpha', repo: path.join(dir, 'r1'), settings: { qaqcMode: 'full' } }, OWNER, {}).qaqcMode, 'full');
    // The Setup Agent proposes a mode only while setup is open.
    const st = newState();
    st.setup = { done: true };
    fails(() => apply(st, 'setup.done', { major: 1, qaqcMode: 'normal', summary: 'x' }, { kind: 'rnd', id: 'R2', role: 'setup' }, { cfg: { home, projectId: 'alpha', name: 'Alpha' } }), ONLY_OWNER);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ── 1.7.1 K5 (F186): project.import follows the M2 owner rule ──
// An old orch folder (<dir>/<name>/orch with config.json and state/state.json; the repository is <dir>/<name>).
function oldFolder(dir, name, config) {
  const from = path.join(dir, name, 'orch');
  fs.mkdirSync(path.join(from, 'state'), { recursive: true });
  fs.writeFileSync(path.join(from, 'config.json'), JSON.stringify(config));
  fs.writeFileSync(path.join(from, 'state', 'state.json'), JSON.stringify(newState()));
  return from;
}
const NON_OWNERS = [{ kind: 'main' }, { kind: 'rnd', id: 'R1' }, { kind: 'rnd', id: 'R2', role: 'setup' }, { kind: 'agent', id: 'A1', role: 'developer' }, { kind: 'owner' }, { kind: 'owner', origin: 'agent' }, { kind: 'owner', origin: null, late: 'not known within 1 s' }];

test('K5: import with a qaqcMode in the folder config is the owner\'s; the M2 value checks; only test imports as before', () => {
  const dir = tmp('orch-qmode-imp-');
  try {
    const home = path.join(dir, 'home');
    const registry = { get: () => null, refresh() {}, summary: () => ({}) };
    const run = homeApply({ cfg: { home, major: 1 }, registry });
    const imp = (from, actor) => run({}, 'project.import', { from, name: path.basename(path.dirname(from)) }, actor, {});
    const quick = oldFolder(dir, 'imp', { qaqcMode: 'quick', test: 'true' });
    const count = () => (fs.existsSync(path.join(home, 'projects')) ? fs.readdirSync(path.join(home, 'projects')).length : 0);
    for (const actor of NON_OWNERS) fails(() => imp(quick, actor), ONLY_OWNER);
    fails(() => imp(quick, OWNER_OFF), MARK_OFF_TEXT);
    assert.equal(count(), 0, 'nothing created by a refusal');
    const p = imp(quick, OWNER);
    assert.deepEqual([p.qaqcMode, p.settings.qaqcMode, p.settings.test], ['quick', 'quick', 'true']);
    // the M2 value checks for the owner
    fails(() => imp(oldFolder(dir, 'noTest', { qaqcMode: 'quick' }), OWNER), NEEDS_TEST('notest'));
    fails(() => imp(oldFolder(dir, 'fast', { qaqcMode: 'Fast' }), OWNER), MODE_TEXT);
    assert.equal(count(), 1, 'a refused owner import creates nothing either');
    // a config with only test (M3): imported as before by every sender allowed before (the owner, the main orch)
    const t1 = imp(oldFolder(dir, 'onlytest', { test: 'npm test' }), { kind: 'main' });
    assert.deepEqual([t1.settings.test, t1.settings.qaqcMode], ['npm test', undefined]);
    assert.throws(() => imp(oldFolder(dir, 'onlytest2', { test: 'npm test' }), { kind: 'rnd', id: 'R1' }), /only the owner imports a project/, 'the Main agent never imported, and still does not');
    // an agent never imports, with or without a mode (its token reaches the project's commands: lib/commands.mjs)
    fails(() => apply(newState(), 'project.import', { from: quick }, { kind: 'agent', id: 'A1', role: 'developer' }, {}), ONLY_OWNER);
    assert.throws(() => apply(newState(), 'project.import', { from: path.join(dir, 'onlytest', 'orch') }, { kind: 'agent', id: 'A1', role: 'developer' }, {}), /only the owner imports a project/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('K5: every writer of a project\'s qaqcMode refuses a non-owner sender (create, update, import, setup done)', () => {
  const dir = tmp('orch-qmode-4w-');
  try {
    const home = path.join(dir, 'home');
    fs.mkdirSync(path.join(dir, 'r'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'r2'), { recursive: true });
    createProject(home, { id: 'alpha', name: 'Alpha', repo: path.join(dir, 'r') });
    const registry = { get: () => null, refresh() {}, summary: () => ({}) };
    const run = homeApply({ cfg: { home, major: 1 }, registry });
    const from = oldFolder(dir, 'imp', { qaqcMode: 'full' });
    const done = newState();
    done.setup = { done: true };
    const writers = {
      'project.create': (actor) => run({}, 'project.create', { name: 'Beta', repo: path.join(dir, 'r2'), settings: { qaqcMode: 'full' } }, actor, {}),
      'project.update': (actor) => run({}, 'project.update', { id: 'alpha', settings: { qaqcMode: 'full' } }, actor, {}),
      'project.import': (actor) => run({}, 'project.import', { from }, actor, {}),
      // setup.done: the owner's from anyone but the owner, except the Setup Agent while setup is open (M2)
      'setup.done': (actor) => apply(done, 'setup.done', { major: 1, qaqcMode: 'full', summary: 'x' }, actor, { cfg: { home, projectId: 'alpha', name: 'Alpha' } }),
    };
    for (const [name, write] of Object.entries(writers)) {
      for (const actor of [{ kind: 'main' }, { kind: 'owner', origin: 'agent' }, ...(name === 'setup.done' ? [{ kind: 'rnd', id: 'R2', role: 'setup' }] : [{ kind: 'rnd', id: 'R1' }])]) {
        assert.throws(() => write(actor), (e) => { assert.ok([ONLY_OWNER, 'only the owner or the Setup Agent marks the setup done'].includes(e.message), `${name} ${JSON.stringify(actor)}: ${e.message}`); return true; });
      }
    }
    assert.deepEqual(fs.readdirSync(path.join(home, 'projects')), ['alpha'], 'no project created');
    assert.equal(getProject(home, 'alpha').settings.qaqcMode, undefined, 'no mode stored');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('K5 on a scratch engine: import by the main orch, an agent token, a tokenless agent process, the owner', { timeout: 300_000 }, async () => {
  const { dir, home, plan } = scratch();
  const { eng, port } = await engineOn(home, plan);
  const ROOT = `http://127.0.0.1:${port}`;
  const post = async (name, args, { token, main } = {}) => {
    const headers = { 'content-type': 'application/json', origin: ROOT, ...(token ? { authorization: `Bearer ${token}` } : {}), ...(main ? { 'x-jo-actor': 'main' } : {}) };
    const r = await fetch(`${ROOT}/api/cmd`, { method: 'POST', headers, body: JSON.stringify({ name, args }) });
    return { status: r.status, body: await r.json() };
  };
  // jo from a process at the agent mark (nice 11 above the engine, as every agent session's children) and from this one
  const jo = (args, { agent = false } = {}) => spawnSync(agent ? '/usr/bin/nice' : process.execPath, [...(agent ? ['-n', '11', process.execPath] : []), JO, ...args], { env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(port) }), encoding: 'utf8', timeout: ORIGIN_TEST_MS + 60_000 });
  const projects = () => fs.readdirSync(path.join(home, 'projects')).sort();
  try {
    const from = oldFolder(dir, 'imp', { qaqcMode: 'quick', test: 'true' });
    for (const opts of [{ main: true }, { token: 'tok-main' }, { token: 'tok-dev' }, { token: 'tok-po' }]) {
      const r = await post('project.import', { from }, opts);
      assert.equal(r.status, 400, JSON.stringify(opts));
      assert.equal(r.body.error, ONLY_OWNER, JSON.stringify(opts));
    }
    const viaMain = spawnSync(process.execPath, [JO, 'project', 'import', '--from', from], { env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_MAIN: '1' }), encoding: 'utf8', timeout: 60_000 });
    assert.equal(viaMain.status, 1);
    assert.ok(viaMain.stderr.includes(ONLY_OWNER), viaMain.stderr);
    const ag = jo(['project', 'import', '--from', from], { agent: true });
    assert.equal(ag.status, 1, ag.stdout);
    assert.ok(ag.stderr.includes(markOff() ? MARK_OFF_TEXT : ONLY_OWNER), ag.stderr);
    assert.deepEqual(projects(), ['alpha'], 'nothing created');
    // only test: the main orch imports as today
    const t = await post('project.import', { from: oldFolder(dir, 'onlytest', { test: 'npm test' }) }, { main: true });
    assert.equal(t.status, 200, JSON.stringify(t.body));
    assert.equal(t.body.result.settings.test, 'npm test');
    // the owner's own tokenless call: the mark-off text in an agent session, created at normal priority
    const own = await ownerJo(home, () => jo(['project', 'import', '--from', from]), 'project.import qaqcMode');
    if (markOff()) {
      assert.equal(own.status, 1);
      assert.ok(own.stderr.includes(MARK_OFF_TEXT), own.stderr);
    } else {
      assert.equal(own.status, 0, own.stderr);
      const p = JSON.parse(own.stdout);
      assert.deepEqual([p.settings.qaqcMode, p.settings.test], ['quick', 'true']);
    }
  } finally {
    eng.kill('SIGTERM');
    await eng.done;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── 1.7.2 R1, R2 (F196): R&D and Setup Agent keys get the owner text on every writer of a qaqcMode ──
// Their tokens reach a project's commands (lib/engine.mjs routes a root call by its token), where the R&D guard used
// to answer first. The texts are the release document's (knowledge/releases/1.7.2/index.html) and 1.7.1's answers.
const RND_GUARD = 'R&D changes nothing in the release flow; its key keeps only its own task list (jo todo)';
// Beta: a project being set up (setup { done: false }, the 1.2.7 setup gate) with its own Setup Agent key.
function betaBeingSetUp(home, dir) {
  const repo = path.join(dir, 'repos', 'beta');
  fs.mkdirSync(repo, { recursive: true });
  createProject(home, { id: 'beta', name: 'Beta', repo });
  const st = openStore(path.join(home, 'projects', 'beta', 'state'));
  const now = new Date().toISOString();
  st.state.setup = { done: false };
  st.state.rnd.sessions.push({ id: 'R1', title: 'Setup', role: 'setup', token: 'tok-setup-b', created_at: now, updated_at: now, session_id: '00000000-0000-4000-8000-0000000000b1', started: false, status: 'idle', pid: null, log: null, run_started_at: null, runs: 0, cost_usd: 0, activity: null, stop: false, messages: [] });
  st.state.rnd.seq.session = 1;
  st.save();
}
// The three keys of the R1 table, each with the project its token belongs to.
const KEYS = [['R&D key', 'tok-rnd', 'alpha'], ['Setup Agent key, project set up', 'tok-setup', 'alpha'], ['Setup Agent key, project being set up', 'tok-setup-b', 'beta']];
async function keyEngine({ nice = false } = {}) {
  const { dir, home, plan } = scratch();
  betaBeingSetUp(home, dir);
  let started;
  if (nice) {
    // An engine at nice 10 or more runs with the agent mark off (1.3.0 G1g): wrap the spawn in /usr/bin/nice.
    for (let i = 0; i < 6 && !started; i++) {
      const port = await freePort();
      const env = cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_HTTPS_PORT: '0', JO_CLAUDE_BIN: path.join(HERE, 'fake-claude.mjs'), JO_TICK_MS: '300', JO_BELL_CMD: '', FAKE_PLAN: plan, JO_ORIGIN_MS: String(ORIGIN_TEST_MS) });
      const eng = spawn('/usr/bin/nice', ['-n', '10', process.execPath, path.join(HERE, '../lib/engine.mjs')], { env, stdio: 'ignore' });
      eng.done = new Promise((r) => eng.on('exit', r));
      let gone = false;
      eng.done.then(() => { gone = true; });
      const end = Date.now() + 60_000;
      while (!gone && Date.now() < end && !started) {
        try { if ((await (await fetch(`http://127.0.0.1:${port}/p/alpha/api/state`)).json()).state.engine.pid === eng.pid) started = { eng, port }; } catch {}
        if (!started) await sleep(150);
      }
      if (!started) { eng.kill('SIGTERM'); await eng.done; }
    }
    if (!started) throw new Error('the scratch engine did not start');
  } else started = await engineOn(home, plan);
  const { eng, port } = started;
  const ROOT = `http://127.0.0.1:${port}`;
  const post = async (base, name, args, token) => {
    const headers = { 'content-type': 'application/json', origin: ROOT, ...(token ? { authorization: `Bearer ${token}` } : {}) };
    const r = await fetch(`${base}/api/cmd`, { method: 'POST', headers, body: JSON.stringify({ name, args }) });
    return { status: r.status, body: await r.json() };
  };
  const projects = () => fs.readdirSync(path.join(home, 'projects')).sort();
  const stateOf = (id) => JSON.parse(fs.readFileSync(path.join(home, 'projects', id, 'state', 'state.json'), 'utf8'));
  const end = async () => { eng.kill('SIGTERM'); await eng.done; fs.rmSync(dir, { recursive: true, force: true }); };
  return { dir, home, port, ROOT, post, projects, stateOf, end };
}

test('R1 (F196): every cell of the R1 table answers an R&D or Setup Agent key with the owner text, root URL and /p/<id>, nothing made or changed', { timeout: 300_000 }, async () => {
  const k = await keyEngine();
  try {
    const quick = oldFolder(k.dir, 'imp', { qaqcMode: 'quick', test: 'true' });
    const setupBefore = { alpha: k.stateOf('alpha').setup, beta: k.stateOf('beta').setup };
    let imports = 0;
    for (const [who, token, id] of KEYS) {
      for (const base of [k.ROOT, `${k.ROOT}/p/${id}`]) {
        const where = `${who} at ${base.slice(k.ROOT.length) || '/'}`;
        const cells = [
          ['project.import', { from: quick }],
          ['project.create', { name: 'Gamma', repo: path.join(k.dir, 'repos', 'gamma'), settings: { qaqcMode: 'full' } }],
          ['project.update', { id, settings: { qaqcMode: 'full' } }],
          // setup.done --qaqc-mode from the R&D key; the Setup Agent's own is the next test (M2, unchanged)
          ...(token === 'tok-rnd' ? [['setup.done', { major: 1, qaqcMode: 'normal', summary: 'x' }]] : []),
        ];
        for (const [name, args] of cells) {
          const r = await k.post(base, name, args, token);
          assert.equal(r.status, 400, `${where} ${name}: ${JSON.stringify(r.body)}`);
          assert.equal(r.body.error, ONLY_OWNER, `${where} ${name}`);
          if (name === 'project.import') imports++;
        }
      }
    }
    assert.equal(imports, 6, 'the 6 import cells through HTTP');
    // QAQC's 12-call F196 script: the same 6 imports once more by jo with each key, root URL and /p/<id> (jo exits 1)
    for (const [who, token, id] of KEYS) {
      for (const url of [k.ROOT, `${k.ROOT}/p/${id}`]) {
        const r = spawnSync(process.execPath, [JO, 'project', 'import', '--from', quick], { env: cleanEnv({ ORCH_HOME: k.home, JO_PORT: String(k.port), JO_URL: url, JO_TOKEN: token }), encoding: 'utf8', timeout: 60_000 });
        assert.equal(r.status, 1, `${who} jo at ${url}: ${r.stdout}`);
        assert.ok(r.stderr.includes(ONLY_OWNER), `${who} jo at ${url}: ${r.stderr}`);
        imports++;
      }
    }
    assert.equal(imports, 12);
    assert.deepEqual(k.projects(), ['alpha', 'beta'], '0 projects made');
    assert.equal(getProject(k.home, 'alpha').settings.qaqcMode, undefined, 'alpha: setting unchanged');
    assert.equal(getProject(k.home, 'beta').settings.qaqcMode, undefined, 'beta: setting unchanged');
    assert.deepEqual({ alpha: k.stateOf('alpha').setup, beta: k.stateOf('beta').setup }, setupBefore, 'setup unchanged');
  } finally { await k.end(); }
});

test('R1: the Setup Agent\'s own setup done --qaqc-mode saves the mode while its setup is open; after setup done the owner text (1.7.0 M2)', { timeout: 300_000 }, async () => {
  const k = await keyEngine();
  try {
    const after = await k.post(`${k.ROOT}/p/alpha`, 'setup.done', { major: 1, qaqcMode: 'normal', summary: 'x' }, 'tok-setup');
    assert.equal(after.status, 400);
    assert.equal(after.body.error, ONLY_OWNER);
    const own = await k.post(`${k.ROOT}/p/beta`, 'setup.done', { qaqcMode: 'normal', summary: 'Beta set up' }, 'tok-setup-b');
    assert.equal(own.status, 200, JSON.stringify(own.body));
    assert.equal(own.body.result.qaqcMode, 'normal');
    assert.equal(getProject(k.home, 'beta').settings.qaqcMode, 'normal', 'the mode is saved');
    assert.equal(k.stateOf('beta').setup.done, true);
  } finally { await k.end(); }
});

test('R1: with the agent mark off an R&D or Setup Agent key still gets the owner text; a tokenless caller the mark-off text', { timeout: 300_000 }, async () => {
  const k = await keyEngine({ nice: true });
  try {
    const quick = oldFolder(k.dir, 'imp', { qaqcMode: 'quick', test: 'true' });
    for (const [who, token, id] of KEYS) {
      for (const base of [k.ROOT, `${k.ROOT}/p/${id}`]) {
        const r = await k.post(base, 'project.import', { from: quick }, token);
        assert.equal(r.status, 400, who);
        assert.equal(r.body.error, ONLY_OWNER, `${who} at ${base}`);
      }
    }
    const tokenless = await k.post(k.ROOT, 'project.import', { from: quick });
    assert.equal(tokenless.status, 400);
    assert.equal(tokenless.body.error, MARK_OFF_TEXT);
    assert.deepEqual(k.projects(), ['alpha', 'beta'], '0 projects made');
    // 1.8.0 C6 (F200): project.update with a qaqcMode on /p/<id> gives a tokenless caller the mark-off text too, as the
    // root URL does; the keys keep the owner text there. Nothing changes.
    for (const id of ['alpha', 'beta']) {
      for (const base of [k.ROOT, `${k.ROOT}/p/${id}`]) {
        const r = await k.post(base, 'project.update', { id, settings: { qaqcMode: 'full' } });
        assert.equal(r.status, 400, `tokenless at ${base}`);
        assert.equal(r.body.error, MARK_OFF_TEXT, `tokenless at ${base}`);
      }
    }
    for (const [who, token, id] of KEYS) {
      const r = await k.post(`${k.ROOT}/p/${id}`, 'project.update', { id, settings: { qaqcMode: 'full' } }, token);
      assert.equal(r.status, 400, who);
      assert.equal(r.body.error, ONLY_OWNER, `${who} project.update at /p/${id}`);
    }
    assert.equal(getProject(k.home, 'alpha').settings.qaqcMode, undefined, 'alpha: setting unchanged');
    assert.equal(getProject(k.home, 'beta').settings.qaqcMode, undefined, 'beta: setting unchanged');
  } finally { await k.end(); }
});

// 1.8.0 C6: with the mark on (an engine at normal priority) a tokenless sender at the agent mark (nice 11 above the
// engine, as every agent session's children) keeps the owner text on /p/<id>; the keys too. In an agent session the
// engine itself runs with the mark off, so the mark-on half needs a normal-priority run (QAQC's gate).
test('C6: mark on, project.update qaqcMode on /p/<id>: a tokenless agent sender and every key get the owner text', { timeout: 300_000 }, async (t) => {
  const k = await keyEngine();
  try {
    for (const [who, token, id] of KEYS) {
      const r = await k.post(`${k.ROOT}/p/${id}`, 'project.update', { id, settings: { qaqcMode: 'full' } }, token);
      assert.equal(r.status, 400, who);
      assert.equal(r.body.error, ONLY_OWNER, `${who} project.update at /p/${id}`);
    }
    const script = `fetch(process.argv[1] + '/api/cmd', { method: 'POST', headers: { 'content-type': 'application/json', origin: process.argv[2] }, body: JSON.stringify({ name: 'project.update', args: { id: 'alpha', settings: { qaqcMode: 'full' } } }) }).then(async (r) => console.log(JSON.stringify({ status: r.status, body: await r.json() })))`;
    const r = spawnSync('/usr/bin/nice', ['-n', '11', process.execPath, '-e', script, `${k.ROOT}/p/alpha`, k.ROOT], { env: cleanEnv(), encoding: 'utf8', timeout: ORIGIN_TEST_MS + 60_000 });
    const out = JSON.parse(r.stdout.trim());
    assert.equal(out.status, 400, r.stderr);
    assert.equal(out.body.error, markOff() ? MARK_OFF_TEXT : ONLY_OWNER, 'mark on: the owner text; this engine at the agent nice: the mark-off text');
    assert.equal(getProject(k.home, 'alpha').settings.qaqcMode, undefined, 'alpha: setting unchanged');
  } finally { await k.end(); }
});

test('R2: without a qaqcMode the same calls answer R&D and Setup Agent keys as in 1.7.1; other R&D commands keep the R&D text', { timeout: 300_000 }, async () => {
  const k = await keyEngine();
  try {
    const onlyTest = oldFolder(k.dir, 'onlytest', { test: 'npm test' });
    const empty = oldFolder(k.dir, 'emptymode', { qaqcMode: '', test: 'npm test' });
    const nullMode = oldFolder(k.dir, 'nullmode', { qaqcMode: null });
    const unreadable = path.join(k.dir, 'unreadable', 'orch');
    fs.mkdirSync(unreadable, { recursive: true });
    fs.writeFileSync(path.join(unreadable, 'config.json'), '{ not json');
    for (const [who, token, id] of KEYS) {
      for (const base of [k.ROOT, `${k.ROOT}/p/${id}`]) {
        const where = `${who} at ${base.slice(k.ROOT.length) || '/'}`;
        const cases = [
          ['project.import', { from: onlyTest }, RND_GUARD],
          ['project.import', { from: empty }, RND_GUARD],
          ['project.import', { from: nullMode }, RND_GUARD],
          ['project.import', { from: unreadable }, RND_GUARD],
          ['project.create', { name: 'Gamma', repo: path.join(k.dir, 'repos', 'gamma') }, 'unknown command project.create'],
          ['project.create', { name: 'Gamma', repo: path.join(k.dir, 'repos', 'gamma'), settings: { qaqcMode: '' } }, 'unknown command project.create'],
          ['project.update', { id, settings: { test: 'npm test' } }, 'only the owner or the Main agent changes projects'],
          ['thread.post', { release: '1.1.0', text: 'hello' }, RND_GUARD],
          ['release.start', {}, RND_GUARD],
          ...(token === 'tok-rnd' ? [['setup.done', { major: 1, summary: 'x' }, RND_GUARD], ['setup.done', { major: 1, qaqcMode: '', summary: 'x' }, RND_GUARD]] : []),
        ];
        for (const [name, args, text] of cases) {
          const r = await k.post(base, name, args, token);
          assert.equal(r.status, 400, `${where} ${name} ${JSON.stringify(args)}: ${JSON.stringify(r.body)}`);
          assert.equal(r.body.error, text, `${where} ${name} ${JSON.stringify(args)}`);
        }
      }
    }
    // jo todo stays the key's own (the R&D guard's one exception)
    const todo = await k.post(k.ROOT, 'todo.set', { items: ['one', 'two', 'three'] }, 'tok-rnd');
    assert.equal(todo.status, 200, JSON.stringify(todo.body));
    // Every other sender keeps its 1.7.1 answer on an import with a qaqcMode: main orch, Main agent, a project agent
    const quick = oldFolder(k.dir, 'imp', { qaqcMode: 'quick', test: 'true' });
    for (const headers of [{ 'x-jo-actor': 'main' }, { authorization: 'Bearer tok-main' }, { authorization: 'Bearer tok-dev' }]) {
      const r = await fetch(`${k.ROOT}/api/cmd`, { method: 'POST', headers: { 'content-type': 'application/json', origin: k.ROOT, ...headers }, body: JSON.stringify({ name: 'project.import', args: { from: quick } }) });
      assert.equal(r.status, 400);
      assert.equal((await r.json()).error, ONLY_OWNER, JSON.stringify(headers));
    }
    assert.deepEqual(k.projects(), ['alpha', 'beta'], '0 projects made');
    assert.equal(k.stateOf('beta').setup.done, false, 'beta still being set up');
  } finally { await k.end(); }
});

test('R1 review: an R&D key naming a folder whose config.json is a FIFO, /dev/zero, a folder or over 1 MB never blocks; it holds no mode', { skip: process.platform === 'win32' }, () => {
  const dir = tmp('orch-qmode-fifo-');
  try {
    const make = (name, fn) => { const from = path.join(dir, name); fs.mkdirSync(from, { recursive: true }); fn(path.join(from, 'config.json')); return from; };
    const fifo = make('fifo', (f) => assert.equal(spawnSync('/usr/bin/mkfifo', [f]).status, 0));
    const zero = make('zero', (f) => fs.symlinkSync('/dev/zero', f));
    const folder = make('folder', (f) => fs.mkdirSync(f));
    const pad = (n) => { const head = '{"qaqcMode":"quick","test":"true","pad":"'; return head + 'x'.repeat(n - head.length - 2) + '"}'; };
    const atMax = make('atmax', (f) => fs.writeFileSync(f, pad(1024 * 1024)));
    const overMax = make('overmax', (f) => fs.writeFileSync(f, pad(1024 * 1024 + 1)));
    assert.equal(fs.statSync(path.join(atMax, 'config.json')).size, 1048576);
    // In a child with a time limit: a blocking read would hang this test runner for good.
    const script = `import { apply } from ${JSON.stringify(new URL('../lib/commands.mjs', import.meta.url).href)};
      import { newState } from ${JSON.stringify(new URL('../lib/store.mjs', import.meta.url).href)};
      const out = {};
      for (const [k, from] of Object.entries(JSON.parse(process.argv[1]))) {
        try { apply(newState(), 'project.import', { from }, { kind: 'rnd', id: 'R1' }, {}); out[k] = 'accepted'; } catch (e) { out[k] = e.message; }
      }
      console.log(JSON.stringify(out));`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script, JSON.stringify({ fifo, zero, folder, atMax, overMax })], { encoding: 'utf8', timeout: 30_000 });
    assert.equal(r.status, 0, `child did not end: ${r.signal ?? ''} ${r.stderr}`);
    assert.deepEqual(JSON.parse(r.stdout), { fifo: RND_GUARD, zero: RND_GUARD, folder: RND_GUARD, atMax: ONLY_OWNER, overMax: RND_GUARD });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
