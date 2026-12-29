// The safety net and the build cache trim (1.9.0 N1-N12, B3, B5): lib/cleanup.mjs on a scratch JO_CLEANUP_ROOT.
// 1.9.1 S2: a refused buildCacheGB set (the owner rule, F211) changes nothing on disk and the sweeps keep the old cap.
// Every case works inside a folder of its own under the root test/test-env.mjs gives this file, never the real temp
// folders or ~/.cache. Big files are sparse (truncate): their size counts, no disk is used.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createCleanup, envNum, fmtSize, fmtWhen, rootsOf } from '../lib/cleanup.mjs';
import { cacheEnv, markOff } from '../lib/runner.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.env.JO_CLEANUP_ROOT || fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-base-'));
fs.mkdirSync(BASE, { recursive: true });
const MIN = 60_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ago = (ms) => new Date(Date.now() - ms).toISOString();
let n = 0;
/** A fresh temp root for one case, and a folder outside it (still inside BASE). */
const scratch = () => { const d = path.join(BASE, `case-${process.pid}-${++n}`); fs.mkdirSync(path.join(d, 'root'), { recursive: true }); fs.mkdirSync(path.join(d, 'outside')); fs.mkdirSync(path.join(d, 'home')); return { dir: d, root: path.join(d, 'root'), outside: path.join(d, 'outside'), home: path.join(d, 'home') }; };
/** Sets the modification time of every entry under p (and p) to `age` ago; links by lutimes. */
function age(p, ms) {
  const t = (Date.now() - ms) / 1000;
  const st = fs.lstatSync(p);
  if (st.isDirectory()) for (const k of fs.readdirSync(p)) age(path.join(p, k), ms);
  if (st.isSymbolicLink()) fs.lutimesSync(p, t, t); else fs.utimesSync(p, t, t);
}
/** A folder with files { 'a.txt': 'text' | bytes }, all `ageMs` old. */
function folder(root, name, files = { 'a.txt': 'x'.repeat(3000) }, ageMs = 60 * MIN) {
  const d = path.join(root, name);
  fs.mkdirSync(d, { recursive: true });
  for (const [f, v] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true });
    if (typeof v === 'number') { fs.writeFileSync(path.join(d, f), ''); fs.truncateSync(path.join(d, f), v); } else fs.writeFileSync(path.join(d, f), v);
  }
  age(d, ageMs);
  return d;
}
const agent = (id, status, endedMs = 60 * MIN, more = {}) => ({ id, status, started_at: ago(endedMs + 10 * MIN), ended_at: endedMs == null ? null : ago(endedMs), ...more });
const st = (agents = [], more = {}) => ({ agents, questions: [], talks: [], leadMessages: [], releases: [], ownerTests: [], ...more });
/** The net on a case's root; lines collects engine.log lines. */
function net0(c, states, opts = {}) {
  const lines = [];
  const env = { JO_CLEANUP_ROOT: c.root, ...(opts.env ?? {}) };
  const cl = createCleanup({ home: opts.home ?? c.home, env, scopes: () => states, log: (l) => lines.push(l), settings: () => opts.settings ?? { buildCacheGB: 10 }, unreadable: opts.unreadable, mounts: opts.mounts ?? [] });
  return { cl, lines };
}
const sweep = async (c, states, opts) => { const x = net0(c, states, opts); assert.equal(await x.cl.sweep(), true); return x.lines; };
const has = (p) => fs.existsSync(p);
const hash = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const treeHash = (p) => fs.readdirSync(p, { recursive: true }).sort().map((f) => { const q = path.join(p, f); const s = fs.lstatSync(q); return `${f}:${s.isFile() ? hash(q) : 'd'}:${s.mtimeMs}`; }).join('|');

test('N10: sizes, times and the tests-only numbers', () => {
  assert.equal(fmtSize(3.2e9), '3.2 GB');
  assert.equal(fmtSize(9e9), '9.0 GB');
  assert.equal(fmtSize(12e6), '12 MB');
  assert.equal(fmtSize(48e3), '48 KB');
  assert.equal(fmtSize(0), '0 KB');
  assert.equal(fmtWhen(new Date(2026, 11, 28, 18, 4).getTime()), '28 Dec 18:04');
  assert.equal(fmtWhen(new Date(2026, 0, 3, 7, 9).getTime()), '3 Jan 07:09');
  assert.equal(envNum({}, 'X', 300000, 0, 3600000), 300000);
  assert.equal(envNum({ X: '5' }, 'X', 300000, 0, 3600000), 5);
  assert.equal(envNum({ X: '-1' }, 'X', 300000, 0, 3600000), 300000, 'out of range: the default');
  assert.equal(envNum({ X: 'soon' }, 'X', 300000, 0, 3600000), 300000, 'not a number: the default');
  assert.equal(envNum({ X: '500' }, 'X', 1800000, 1000, 86400000), 1800000);
});

test('N1, N11: the temp roots; JO_CLEANUP_ROOT replaces both and holds the cache', () => {
  const r = rootsOf({}, ['/c']);
  assert.equal(r.test, false);
  assert.ok(r.roots.some((x) => x.shown === '/tmp'));
  assert.equal(new Set(r.roots.map((x) => x.real)).size, r.roots.length, 'each real folder counted once');
  assert.deepEqual(r.cacheDirs, ['/c']);
  const t = rootsOf({ JO_CLEANUP_ROOT: '/tmp/orch-test-x' }, ['/c']);
  assert.deepEqual([t.test, t.roots.map((x) => x.shown), t.cacheDirs], [true, ['/tmp/orch-test-x'], ['/tmp/orch-test-x/cache']]);
});

test('N2: only A<n> real folders of the engine user, with an id some scope knows', async () => {
  const c = scratch();
  for (const name of ['A541', 'A541-old', 'a542', 'A', 'A1234567890', 'A9999']) folder(c.root, name);
  fs.writeFileSync(path.join(c.root, 'A77'), 'a file, not a folder');
  const states = [st(['A541', 'A541-old', 'a542', 'A', 'A1234567890', 'A77'].map((id) => agent(id, 'done')))];
  const lines = await sweep(c, states);
  assert.equal(has(path.join(c.root, 'A541')), false);
  for (const k of ['A541-old', 'a542', 'A', 'A1234567890', 'A9999', 'A77']) assert.ok(has(path.join(c.root, k)), k);
  assert.equal(lines.length, 1);
});

test('N3: the agent state table, one case per row', async () => {
  const c = scratch();
  const rows = [
    ['A1', [agent('A1', 'running', null)], true],
    ['A2', [agent('A2', 'queued', null)], true],
    ['A3', [agent('A3', 'resume', null, { resume_reason: 'time limit' })], true],
    ['A4', [agent('A4', 'resume', null, { resume_reason: 'usage limit' })], true],
    ['A5', [agent('A5', 'resume', null, { resume_reason: 'restart' })], true],
    ['A6', [agent('A6', 'waiting', null, { talk: 'T1' })], true],
    ['A7', [agent('A7', 'waiting', null, { question: 'Q1' })], true],
    ['A8', [agent('A8', 'waiting', null, { waiting_on: ['M1'] })], true],
    ['A9', [agent('A9', 'done')], false],
    ['A10', [agent('A10', 'failed')], false],
    ['A11', [agent('A11', 'stopped')], false],
    ['A12', [agent('A12', 'stopped', 60 * MIN, { stop_reason: 'dropped' })], false],
    ['A14', [agent('A14', 'something-new')], true],
  ];
  const alpha = st(rows.flatMap((r) => r[1]));
  alpha.agents.push(agent('A13', 'done'));
  const beta = st([agent('A13', 'running', null)]); // done in Alpha, running in Beta
  for (const [id] of [...rows, ['A13']]) folder(c.root, id);
  // A resume of a paused project keeps it as well: the table is over the agents, whatever the project's state.
  alpha.engine = { paused: true };
  const lines = await sweep(c, [st(), alpha, beta]);
  for (const [id, , kept] of rows) assert.equal(has(path.join(c.root, id)), kept, `${id} ${kept ? 'kept' : 'removed'}`);
  assert.ok(has(path.join(c.root, 'A13')), 'done in Alpha, running in Beta: kept');
  assert.equal(lines.length, 4);
});

test('N4: an open item naming a path inside the folder keeps it, one case per kind, open and closed', async () => {
  const c = scratch();
  const p = (id) => `${c.root}/${id}/proof.sh`;
  const kinds = [
    ['question', (id, open) => ({ questions: [{ id: 'Q41', agent: 'A1', status: open ? 'open' : 'answered', title: `Run ${p(id)}` }] })],
    ['withdrawn question', (id, open) => ({ questions: [{ id: 'Q42', status: open ? 'open' : 'withdrawn', video: p(id) }] })],
    ['room talk', (id, open) => ({ talks: [{ id: 'T1', status: open ? 'open' : 'closed', messages: [{ text: 'see', files: [p(id)] }] }] })],
    ['remark', (id, open) => ({ releases: [{ id: '1.0.0', stage: 'build', thread: [{ id: 'M5', to: 'task-manager', status: open ? 'open' : 'resolved', text: `look at ${p(id)}` }] }] })],
    ['R&D message', (id, open) => ({ leadMessages: [{ id: 'RM3', status: open ? 'waiting' : 'sent', text: 'x', files: [p(id)] }] })],
    ['release operation', (id, open) => ({ releases: [{ id: '1.0.0', stage: 'deploy', thread: [], ops: [{ id: 'O1', status: open ? 'todo' : 'done', what: `run ${p(id)}` }] }] })],
    ['owner-test run', (id, open) => ({ ownerTests: [{ id: 'OT1', agent: 'A0', state: open ? 'running' : 'passed', script: 'gate.sh', note: p(id) }] })],
  ];
  let i = 100;
  const states = [];
  const cases = [];
  for (const [kind, make] of kinds) for (const open of [true, false]) {
    const id = `A${i++}`;
    folder(c.root, id);
    states.push(st([agent(id, 'done')], make(id, open)));
    cases.push([kind, open, id]);
  }
  // The real path form of the root counts too (os.tmpdir() is a link on macOS).
  const real = fs.realpathSync(c.root);
  folder(c.root, 'A200');
  states.push(st([agent('A200', 'done')], { questions: [{ id: 'Q9', status: 'open', title: `${real}/A200/` }] }));
  // A name that only starts the same is another folder: /root/A2001 does not name /root/A200.
  folder(c.root, 'A201');
  states.push(st([agent('A201', 'done')], { questions: [{ id: 'Q10', status: 'open', title: `${c.root}/A2011/x` }] }));
  // A full stop or a doubled slash after the name still names it (review of 1.9.0 T1).
  folder(c.root, 'A203');
  states.push(st([agent('A203', 'done')], { questions: [{ id: 'Q11', status: 'open', title: `see ${c.root}/A203.` }] }));
  folder(c.root, 'A204');
  states.push(st([agent('A204', 'done')], { questions: [{ id: 'Q12', status: 'open', title: `${c.root}//./A204` }] }));
  // An owner-test run the agent asked for keeps its folder while queued or running, named or not.
  folder(c.root, 'A202');
  states.push(st([agent('A202', 'done')], { ownerTests: [{ id: 'OT2', agent: 'A202', state: 'queued', script: 'gate.sh' }] }));
  await sweep(c, states);
  for (const [kind, open, id] of cases) assert.equal(has(path.join(c.root, id)), open, `${kind} ${open ? 'open: kept' : 'closed: removed'}`);
  assert.ok(has(path.join(c.root, 'A200')), 'the real path form');
  assert.equal(has(path.join(c.root, 'A201')), false, 'A2011 is not A201');
  assert.ok(has(path.join(c.root, 'A202')), 'its own owner-test run');
  assert.ok(has(path.join(c.root, 'A203')), 'a full stop after the name');
  assert.ok(has(path.join(c.root, 'A204')), 'a doubled slash');
});

test('N5: 30 min after the end and 30 min unchanged, both at the sweep', async () => {
  const c = scratch();
  folder(c.root, 'A1', undefined, 60 * MIN); // ended 25 min ago
  folder(c.root, 'A2', undefined, 31 * MIN); // ended 35 min ago, unchanged 31 min
  folder(c.root, 'A3', { 'a.txt': 'x', 'deep/b.txt': 'y' }, 60 * MIN); // ended 35 min ago, a file changed 1 min ago
  age(path.join(c.root, 'A3', 'deep', 'b.txt'), 1 * MIN);
  const lines = await sweep(c, [st([agent('A1', 'done', 25 * MIN), agent('A2', 'done', 35 * MIN), agent('A3', 'done', 35 * MIN)])]);
  assert.ok(has(path.join(c.root, 'A1')), 'ended 25 min ago: kept');
  assert.equal(has(path.join(c.root, 'A2')), false, 'ended 35 min ago, unchanged 31 min: removed');
  assert.ok(has(path.join(c.root, 'A3', 'deep', 'b.txt')), 'a file changed 1 min ago keeps it');
  assert.equal(lines.length, 1);
});

test('N6: links go as links, a linked folder is no candidate, a mount keeps the folder (K3), an unremovable item stays (K2)', async () => {
  const c = scratch();
  const outFile = path.join(c.outside, 'secret.txt');
  fs.writeFileSync(outFile, 'the owner\'s file');
  const outDir = folder(c.outside, 'repo', { 'a.txt': 'one', 'b/c.txt': 'two' });
  const before = [hash(outFile), treeHash(outDir), fs.lstatSync(outFile).mtimeMs];
  const d = folder(c.root, 'A1', { 'a.txt': 'x' });
  fs.symlinkSync(outFile, path.join(d, 'to-file'));
  fs.symlinkSync(outDir, path.join(d, 'to-dir'));
  age(d, 60 * MIN);
  fs.symlinkSync(outDir, path.join(c.root, 'A2')); // a folder that is a link
  folder(c.root, 'A3', { 'a.txt': 'x', 'mnt/b.txt': 'y' });
  folder(c.root, 'A4', { 'a.txt': 'x'.repeat(5000), 'locked/b.txt': 'y'.repeat(2000) });
  fs.chmodSync(path.join(c.root, 'A4', 'locked'), 0o555);
  age(path.join(c.root, 'A4'), 60 * MIN);
  const ags = ['A1', 'A2', 'A3', 'A4'].map((id) => agent(id, 'done', 60 * MIN));
  try {
    const lines = await sweep(c, [st(ags)], { mounts: [path.join(c.root, 'A3', 'mnt')] });
    assert.equal(has(path.join(c.root, 'A1')), false);
    assert.deepEqual([hash(outFile), treeHash(outDir), fs.lstatSync(outFile).mtimeMs], before, 'every outside item unchanged');
    assert.ok(fs.lstatSync(path.join(c.root, 'A2')).isSymbolicLink(), 'the linked folder is left as it is');
    assert.ok(has(path.join(c.root, 'A3', 'mnt', 'b.txt')), 'a folder holding another file system is kept whole');
    assert.ok(lines.includes(`cleanup: kept ${c.root}/A3: it holds another file system`), lines.join('\n'));
    assert.ok(lines.includes(`cleanup: could not remove all of ${c.root}/A4: 2 items left (EACCES); 5 KB freed`), lines.join('\n'));
    assert.equal(lines.length, 3);
  } finally {
    for (const f of fs.readdirSync(c.root)) if (f.startsWith('.orch-cleanup-A4')) fs.chmodSync(path.join(c.root, f, 'locked'), 0o755);
  }
  // The next engine's sweep finishes what was left aside, with one K8 line (1.10.0 K2), and says K3 once in its life.
  const again = await sweep(c, [st(ags)], { mounts: [path.join(c.root, 'A3', 'mnt')] });
  assert.deepEqual(again, [`cleanup: removed what a stopped sweep left of ${c.root}/A4, 2 KB freed`, `cleanup: kept ${c.root}/A3: it holds another file system`]);
  assert.deepEqual(fs.readdirSync(c.root).filter((f) => f.startsWith('.orch-cleanup-')), []);
});

test('N7: an agent with the same id that starts during a removal finds no old file and loses none (20 runs)', async () => {
  let pass = 0;
  for (let run = 0; run < 20; run++) {
    const c = scratch();
    folder(c.root, 'A5', { 'old.txt': 'old', 'deep/old2.txt': 'old' });
    const s = st([agent('A5', 'done')]);
    const { cl, lines } = net0(c, [s], { env: { JO_CLEANUP_PAUSE_MS: '120' } });
    const done = cl.sweep();
    // Start the new agent at a different moment of the pause each run.
    const until = Date.now() + 5000;
    while (has(path.join(c.root, 'A5')) && Date.now() < until) await sleep(2);
    await sleep(run * 5);
    s.agents.push({ id: 'A5', status: 'running', started_at: new Date().toISOString(), ended_at: null });
    fs.mkdirSync(path.join(c.root, 'A5'), { recursive: true });
    const seen = fs.readdirSync(path.join(c.root, 'A5'));
    fs.writeFileSync(path.join(c.root, 'A5', 'new.txt'), 'mine');
    await done;
    const ok = seen.length === 0 && fs.readFileSync(path.join(c.root, 'A5', 'new.txt'), 'utf8') === 'mine' && !has(path.join(c.root, 'A5', 'old.txt'))
      && fs.readdirSync(c.root).every((f) => !f.startsWith('.orch-cleanup-')) && lines.length === 1;
    if (ok) pass++;
  }
  assert.equal(pass, 20);
  // Before the removal starts the state is read again: an agent that started in between keeps the folder whole.
  const c = scratch();
  folder(c.root, 'A6', { 'old.txt': 'old' });
  const s = st([agent('A6', 'done')]);
  const { cl } = net0(c, [s]);
  const real = cl.sweep();
  s.agents.push({ id: 'A6', status: 'queued', started_at: new Date().toISOString(), ended_at: null }); // before the worker's walk ends
  await real;
  assert.ok(has(path.join(c.root, 'A6', 'old.txt')));
});

test('N8: orch-test-* unchanged for 6 h go (K4); never the folder holding the engine\'s ORCH_HOME', async () => {
  const c = scratch();
  folder(c.root, 'orch-test-0J9Gwt', { 'a.bin': 12e6 }, 7 * 60 * MIN);
  folder(c.root, 'orch-test-five', undefined, 5 * 60 * MIN);
  folder(c.root, 'orch-test-busy', { 'a.txt': 'x', 'b.txt': 'y' }, 7 * 60 * MIN);
  age(path.join(c.root, 'orch-test-busy', 'b.txt'), MIN);
  folder(c.root, 'orch-test-home-x', { 'home/config.json': '{}' }, 7 * 60 * MIN);
  folder(c.root, 'not-orch', undefined, 30 * 24 * 60 * MIN);
  const lines = await sweep(c, [st()], { home: path.join(c.root, 'orch-test-home-x', 'home') });
  assert.equal(has(path.join(c.root, 'orch-test-0J9Gwt')), false);
  assert.ok(has(path.join(c.root, 'orch-test-five')));
  assert.ok(has(path.join(c.root, 'orch-test-busy')));
  assert.ok(has(path.join(c.root, 'orch-test-home-x')), 'the engine\'s own ORCH_HOME');
  assert.ok(has(path.join(c.root, 'not-orch')), 'not orch\'s: never looked at');
  assert.deepEqual(lines, [`cleanup: removed ${c.root}/orch-test-0J9Gwt, 12 MB freed (test folder unchanged for 6 h)`]);
});

test('N10: K1 word for word, one line per folder, nothing when nothing goes', async () => {
  const c = scratch();
  folder(c.root, 'A541', { 'big.bin': 3.2e9 });
  const end = new Date(2026, 11, 28, 18, 4).getTime();
  const s = st([{ id: 'A541', status: 'done', started_at: new Date(end - 3600_000).toISOString(), ended_at: new Date(end).toISOString() }]);
  const lines = await sweep(c, [s]);
  assert.deepEqual(lines, [`cleanup: removed ${c.root}/A541, 3.2 GB freed (agent A541 ended 28 Dec 18:04)`]);
  assert.deepEqual(await sweep(c, [s]), [], 'a sweep that removes nothing writes nothing');
});

// 1.10.0 K1 (F213): K3 came at every sweep (every 30 min). Now once per folder per engine life, also when the folder
// stops being a mount and becomes one again; a new engine (a new createCleanup) says it once more.
test('K1: K3 once per folder per engine start, 4 sweeps give 1 line, a restart 1 more', async () => {
  const c = scratch();
  folder(c.root, 'A3', { 'a.txt': 'x', 'mnt/b.txt': 'y' });
  folder(c.root, 'orch-test-m', { 'a.txt': 'x', 'mnt/b.txt': 'y' }, 7 * 60 * MIN);
  const mounts = [path.join(c.root, 'A3', 'mnt'), path.join(c.root, 'orch-test-m', 'mnt')];
  const s = st([agent('A3', 'done')]);
  const { cl, lines } = net0(c, [s], { mounts });
  for (let i = 0; i < 4; i++) assert.equal(await cl.sweep(), true);
  const k3 = [`cleanup: kept ${c.root}/A3: it holds another file system`, `cleanup: kept ${c.root}/orch-test-m: it holds another file system`];
  assert.deepEqual(lines, k3);
  // No longer a mount (nothing goes: it changed just now), then a mount again: no new line in the same life.
  const saved = mounts.splice(0);
  age(path.join(c.root, 'A3'), 0);
  age(path.join(c.root, 'orch-test-m'), 0);
  assert.equal(await cl.sweep(), true);
  mounts.push(...saved);
  assert.equal(await cl.sweep(), true);
  assert.deepEqual(lines, k3);
  assert.ok(has(path.join(c.root, 'A3', 'mnt', 'b.txt')) && has(path.join(c.root, 'orch-test-m', 'mnt', 'b.txt')));
  // A restart: one more each.
  const next = net0(c, [s], { mounts: saved });
  for (let i = 0; i < 4; i++) assert.equal(await next.cl.sweep(), true);
  assert.deepEqual(next.lines, k3);
});

// 1.10.0 K2 (F214): what a stopped sweep left aside went with no line. Now one K8 per leftover, named by the folder it
// was, decimal size as K1; one removed only in part gets K2 for the aside path, once per engine life.
test('K2: one K8 line per leftover, 0 left; a part removal is K2 for the aside path once', async () => {
  const c = scratch();
  folder(c.root, '.orch-cleanup-A541-0123456789ab', { 'a.bin': 1.1e9, 'b/c.txt': 'x'.repeat(4000) });
  folder(c.root, '.orch-cleanup-orch-test-0J9Gwt-a1b2c3d4e5f6', { 'a.bin': 12e6 });
  folder(c.root, '.orch-cleanup-A7-ffffffffffff', { 'a.txt': 'x'.repeat(5000), 'locked/b.txt': 'y'.repeat(2000) });
  const locked = path.join(c.root, '.orch-cleanup-A7-ffffffffffff', 'locked');
  fs.chmodSync(locked, 0o555);
  const { cl, lines } = net0(c, [st()]);
  try {
    assert.equal(await cl.sweep(), true);
    assert.deepEqual(lines.slice().sort(), [
      `cleanup: could not remove all of ${c.root}/.orch-cleanup-A7-ffffffffffff: 2 items left (EACCES); 5 KB freed`,
      `cleanup: removed what a stopped sweep left of ${c.root}/A541, 1.1 GB freed`,
      `cleanup: removed what a stopped sweep left of ${c.root}/orch-test-0J9Gwt, 12 MB freed`,
    ]);
    assert.equal(await cl.sweep(), true);
    assert.equal(lines.length, 3, 'the part left writes K2 once per engine life');
  } finally { fs.chmodSync(locked, 0o755); }
  assert.equal(await cl.sweep(), true);
  assert.equal(lines[3], `cleanup: removed what a stopped sweep left of ${c.root}/A7, 2 KB freed`);
  assert.equal(lines.length, 4);
  assert.deepEqual(fs.readdirSync(c.root).filter((f) => f.startsWith('.orch-cleanup-')), []);
  // In one engine life: an agent folder removed only in part says K2 once; the next sweep is quiet; once it can go, K8.
  const d = scratch();
  folder(d.root, 'A8', { 'a.txt': 'x'.repeat(5000), 'locked/b.txt': 'y'.repeat(2000) });
  fs.chmodSync(path.join(d.root, 'A8', 'locked'), 0o555);
  age(path.join(d.root, 'A8'), 60 * MIN);
  const one = net0(d, [st([agent('A8', 'done')])]);
  const lock = () => path.join(d.root, fs.readdirSync(d.root).find((f) => f.startsWith('.orch-cleanup-A8-')), 'locked');
  try {
    assert.equal(await one.cl.sweep(), true);
    assert.equal(await one.cl.sweep(), true);
    assert.deepEqual(one.lines, [`cleanup: could not remove all of ${d.root}/A8: 2 items left (EACCES); 5 KB freed`]);
  } finally { fs.chmodSync(lock(), 0o755); }
  assert.equal(await one.cl.sweep(), true);
  assert.deepEqual(one.lines.slice(1), [`cleanup: removed what a stopped sweep left of ${d.root}/A8, 2 KB freed`]);
});

// 1.10.0 E4 (sweep side): a project id in unreadable() (T1 adds a project that cannot be saved or read) gives K5 in its
// 1.9.0 text and removes no agent folder, of that project or any other.
test('E4: unreadable() names a project: K5, 0 agent folders removed', async () => {
  const c = scratch();
  for (const id of ['A1', 'A2', 'A3']) folder(c.root, id, undefined, 2 * 60 * MIN);
  const lines = await sweep(c, [st([agent('A1', 'done', 2 * 60 * MIN)]), st([agent('A2', 'failed', 2 * 60 * MIN), agent('A3', 'stopped', 2 * 60 * MIN)])], { unreadable: () => ['projb'] });
  assert.deepEqual(lines, ['cleanup: agent folders skipped this sweep: project projb could not be read']);
  for (const id of ['A1', 'A2', 'A3']) assert.ok(has(path.join(c.root, id)), id);
  // Readable again: they go.
  assert.equal((await sweep(c, [st([agent('A1', 'done', 2 * 60 * MIN)]), st([agent('A2', 'failed', 2 * 60 * MIN), agent('A3', 'stopped', 2 * 60 * MIN)])])).length, 3);
});

test('N12: cannot tell = keep', async () => {
  // A project that cannot be read: no agent folder goes (K5); test folders and the cache still go.
  const c = scratch();
  folder(c.root, 'A1');
  folder(c.root, 'orch-test-old', undefined, 7 * 60 * MIN);
  folder(c.root, 'cache', { 'x/a.bin': 2e9, 'x/b.bin': 2e9 }, 60 * MIN);
  age(path.join(c.root, 'cache', 'x', 'b.bin'), 30 * MIN);
  let lines = await sweep(c, [st([agent('A1', 'done')])], { unreadable: () => ['beta'], settings: { buildCacheGB: 3 } });
  assert.ok(has(path.join(c.root, 'A1')));
  assert.equal(has(path.join(c.root, 'orch-test-old')), false);
  assert.equal(has(path.join(c.root, 'cache', 'x', 'a.bin')), false);
  assert.deepEqual(lines, [
    'cleanup: agent folders skipped this sweep: project beta could not be read',
    `cleanup: removed ${c.root}/orch-test-old, 3 KB freed (test folder unchanged for 6 h)`,
    'cleanup: build cache over 3 GB (4.0 GB): removed 1 file, 2.0 GB freed, now 2.0 GB',
  ]);
  // A walk that meets an error: kept, no line.
  const d = scratch();
  folder(d.root, 'A2', { 'a.txt': 'x', 'shut/b.txt': 'y' });
  fs.chmodSync(path.join(d.root, 'A2', 'shut'), 0o000);
  try {
    lines = await sweep(d, [st([agent('A2', 'done')])]);
    assert.ok(has(path.join(d.root, 'A2', 'a.txt')));
    assert.deepEqual(lines, []);
  } finally { fs.chmodSync(path.join(d.root, 'A2', 'shut'), 0o755); }
  // No end time: the record's newest time counts; none at all: kept.
  const e = scratch();
  folder(e.root, 'A3');
  folder(e.root, 'A4');
  lines = await sweep(e, [st([{ id: 'A3', status: 'done', started_at: ago(2 * 60 * MIN), last_output_at: ago(90 * MIN), ended_at: null }, { id: 'A4', status: 'done' }])]);
  assert.equal(has(path.join(e.root, 'A3')), false);
  assert.ok(has(path.join(e.root, 'A4')));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^cleanup: removed .*\/A3, 3 KB freed \(agent A3 ended \d{1,2} [A-Z][a-z]{2} \d\d:\d\d\)$/);
});

test('N11 K7: a test home with no JO_CLEANUP_ROOT sweeps nothing and says so once', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-test-k7-'));
  try {
    const lines = [];
    const env = { ...process.env };
    delete env.JO_CLEANUP_ROOT;
    const cl = createCleanup({ home, env, scopes: () => [st([agent('A1', 'done')])], log: (l) => lines.push(l), cacheDirs: [path.join(home, 'never')] });
    assert.equal(cl.off, true);
    await cl.sweep();
    await cl.sweep();
    assert.deepEqual(lines, ['cleanup: off (test home): set JO_CLEANUP_ROOT to sweep a test folder']);
    assert.equal(cl.cache(), null, 'not even the cache is measured');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('B3: the cache is trimmed oldest first to 90% of the cap; recent files and link targets stay (K6)', async () => {
  const c = scratch();
  const cache = path.join(c.root, 'cache');
  const t0 = Date.now();
  for (let i = 0; i < 300; i++) {
    const f = path.join(cache, `d${Math.floor(i / 10)}`, `f${String(i).padStart(3, '0')}.bin`);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, '');
    fs.truncateSync(f, 1e6);
    const at = (i >= 290 ? t0 - MIN : t0 - 60 * MIN - (300 - i) * 1000) / 1000; // the 10 newest changed 1 min ago
    fs.utimesSync(f, at, at);
  }
  const target = path.join(c.outside, 'keep.bin');
  fs.writeFileSync(target, 'outside');
  const tHash = hash(target);
  fs.symlinkSync(target, path.join(cache, 'link.bin'));
  fs.lutimesSync(path.join(cache, 'link.bin'), (t0 - 9 * 60 * MIN) / 1000, (t0 - 9 * 60 * MIN) / 1000);
  fs.mkdirSync(path.join(cache, 'fresh', 'empty'), { recursive: true }); // an empty folder the trim did not empty
  const { cl, lines } = net0(c, [st()], { env: { JO_CLEANUP_CACHE_BYTES: String(0.2e9) } });
  await cl.sweep();
  assert.ok(has(path.join(cache, 'fresh', 'empty')), 'an empty folder it did not empty stays');
  const left = fs.readdirSync(cache, { recursive: true }).filter((f) => f.endsWith('.bin') && !f.includes('link')).sort();
  assert.equal(left.length, 180);
  assert.deepEqual(left, Array.from({ length: 180 }, (_, k) => { const i = 120 + k; return path.join(`d${Math.floor(i / 10)}`, `f${String(i).padStart(3, '0')}.bin`); }), 'the newest 180');
  for (let i = 290; i < 300; i++) assert.ok(left.includes(path.join('d29', `f${i}.bin`)));
  assert.equal(has(path.join(cache, 'link.bin')), false, 'the link is gone');
  assert.equal(hash(target), tHash, 'its target unchanged');
  assert.equal(has(path.join(cache, 'd0')), false, 'emptied folders go');
  assert.ok(has(cache), 'the cache folder stays');
  assert.deepEqual(lines, ['cleanup: build cache over 200 MB (300 MB): removed 121 files, 120 MB freed, now 180 MB']);
  assert.equal(cl.cache().bytes, 180e6);
  assert.ok(Date.parse(cl.cache().at) >= t0);
  // A missing cache folder counts 0 and is not made.
  const d = scratch();
  const x = net0(d, [st()]);
  await x.cl.sweep();
  assert.deepEqual([x.cl.cache().bytes, has(path.join(d.root, 'cache')), x.lines], [0, false, []]);
});

test('B5: the cap is read at every sweep; lowering trims to 90% of it, raising removes nothing', async () => {
  const c = scratch();
  const cache = path.join(c.root, 'cache');
  folder(c.root, 'cache', { 'a.bin': 4e9, 'b.bin': 4e9, 'c.bin': 4e9 }, 60 * MIN);
  age(path.join(cache, 'a.bin'), 90 * MIN);
  age(path.join(cache, 'b.bin'), 80 * MIN);
  const settings = { buildCacheGB: 20 };
  const lines = [];
  const cl = createCleanup({ home: c.home, env: { JO_CLEANUP_ROOT: c.root }, scopes: () => [st()], log: (l) => lines.push(l), settings: () => settings });
  await cl.sweep();
  assert.deepEqual(lines, []);
  settings.buildCacheGB = 5;
  await cl.sweep();
  assert.deepEqual(lines, ['cleanup: build cache over 5 GB (12.0 GB): removed 2 files, 8.0 GB freed, now 4.0 GB']);
  assert.deepEqual(fs.readdirSync(cache), ['c.bin']);
  settings.buildCacheGB = 500;
  await cl.sweep();
  assert.equal(lines.length, 1);
  assert.deepEqual(fs.readdirSync(cache), ['c.bin']);
});

test('B4: an agent with buildCache on gets SCCACHE_CACHE_SIZE=<buildCacheGB>G', () => {
  const which = (b) => (b === 'sccache' ? '/opt/homebrew/bin/sccache' : null);
  assert.equal(cacheEnv({ buildCache: true, buildCacheGB: 10 }, which).SCCACHE_CACHE_SIZE, '10G');
  assert.equal(cacheEnv({ buildCache: true, buildCacheGB: 37 }, which).SCCACHE_CACHE_SIZE, '37G');
  assert.equal(cacheEnv({ buildCache: true }, which).SCCACHE_CACHE_SIZE, '10G', 'the default');
});

test('N9: sweeps one at a time; a stop ends one under way', async () => {
  const c = scratch();
  folder(c.root, 'A1', { 'a.txt': 'x' });
  const s = st([agent('A1', 'done')]);
  const { cl, lines } = net0(c, [s], { env: { JO_CLEANUP_PAUSE_MS: '3000' } });
  const first = cl.sweep();
  assert.equal(await cl.sweep(), false, 'a sweep due while one runs is skipped');
  while (has(path.join(c.root, 'A1'))) await sleep(5);
  const t = Date.now();
  cl.stop();
  assert.equal(await first, false);
  assert.ok(Date.now() - t < 5000);
  assert.deepEqual(lines, []);
  // The next engine's sweep finishes what was renamed aside, with one K8 line naming the folder it was (1.10.0 K2).
  const next = net0(c, [s]);
  await next.cl.sweep();
  assert.deepEqual(fs.readdirSync(c.root).filter((f) => f.startsWith('.orch-cleanup-')), []);
  assert.deepEqual(next.lines, [`cleanup: removed what a stopped sweep left of ${c.root}/A1, 0 KB freed`]);
});

// ── the engine ─────────────────────────────────────────────────────────────
const freePort = async () => { for (;;) { const p = await new Promise((ok, bad) => { const s = net.createServer(); s.on('error', bad); s.listen(0, '0.0.0.0', () => { const { port } = s.address(); s.close(() => ok(port)); }); }); if (p >= 50_000) return p; } };
const get = (url) => new Promise((ok, bad) => {
  const r = http.request(url, { agent: false }, (res) => { const parts = []; res.on('data', (d) => parts.push(d)); res.on('end', () => ok({ status: res.statusCode, text: Buffer.concat(parts).toString('utf8') })); res.on('error', bad); });
  r.on('error', bad);
  r.end();
});
const cleanEnv = (extra) => { const e = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('JO_'))); return { ...e, ...extra }; };
async function engine(home, env) {
  for (let i = 0; i < 6; i++) {
    const [port, hp] = [await freePort(), await freePort()];
    const eng = spawn(process.execPath, [path.join(HERE, '../lib/engine.mjs')], { env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_HTTPS_PORT: String(hp), JO_CLAUDE_BIN: path.join(HERE, 'brain.mjs'), JO_BELL_CMD: `echo "$BELL_TEXT" >> '${path.join(home, 'bell.txt')}'`, JO_TICK_MS: '500', ...env }), stdio: 'ignore' });
    let gone = false;
    eng.on('exit', () => { gone = true; });
    const end = Date.now() + 60_000;
    while (!gone && Date.now() < end) {
      try { const r = await get(`http://127.0.0.1:${port}/api/state`); if (JSON.parse(r.text).state.engine.pid === eng.pid) return { eng, port }; } catch {}
      await sleep(150);
    }
    eng.kill('SIGKILL');
  }
  throw new Error('the scratch engine did not start');
}
const stopEngine = (eng) => new Promise((r) => { if (eng.exitCode != null) return r(); eng.on('exit', r); eng.kill('SIGTERM'); setTimeout(() => eng.kill('SIGKILL'), 20_000).unref(); });
const logOf = (home) => { try { return fs.readFileSync(path.join(home, 'engine.log'), 'utf8').split('\n').filter(Boolean); } catch { return []; } };

test('N9, N3 through the engine: a 2 GB, 20,000-file sweep keeps /api/state under 2 s; buildCache; only engine.log', { timeout: 300_000 }, async () => {
  const c = scratch();
  const home = path.join(c.dir, 'orch'); // outside the root
  fs.mkdirSync(home);
  const { createProject } = await import('../lib/projects.mjs');
  const repo = path.join(c.dir, 'repo');
  fs.mkdirSync(repo);
  const p = createProject(home, { name: 'Alpha', repo });
  const sf = path.join(home, 'projects', p.id, 'state', 'state.json');
  const s = JSON.parse(fs.readFileSync(sf, 'utf8'));
  s.setup = { done: true };
  s.engine = { ...(s.engine ?? {}), paused: true };
  s.agents = [agent('A541', 'done', 2 * 60 * MIN, { role: 'developer', job: 'build', token: 'x'.repeat(32) })];
  fs.writeFileSync(sf, JSON.stringify(s));
  folder(c.root, 'A541', { 'a.bin': 3e6 }, 2 * 60 * MIN);
  // 20,000 files of 100 KB (sparse): 2 GB, unchanged for 7 h.
  const big = path.join(c.root, 'orch-test-big');
  for (let k = 0; k < 200; k++) {
    const d = path.join(big, `d${k}`);
    fs.mkdirSync(d, { recursive: true });
    for (let j = 0; j < 100; j++) { const f = path.join(d, `f${j}`); fs.writeFileSync(f, ''); fs.truncateSync(f, 1e5); }
  }
  age(big, 7 * 60 * MIN);
  const { eng, port } = await engine(home, { JO_CLEANUP_ROOT: c.root, JO_CLEANUP_FIRST_MS: '3000', JO_CLEANUP_PAUSE_MS: '500' });
  try {
    const first = JSON.parse((await get(`http://127.0.0.1:${port}/api/state`)).text);
    assert.equal(first.buildCache, null, 'null before the first sweep');
    const chatBefore = JSON.parse((await get(`http://127.0.0.1:${port}/p/${p.id}/api/state`)).text).state.chat.length;
    const times = [];
    const end = Date.now() + 240_000;
    while (Date.now() < end && !logOf(home).some((l) => l.includes('orch-test-big'))) {
      const t = performance.now();
      await get(`http://127.0.0.1:${port}/api/state`);
      times.push(performance.now() - t);
      await sleep(20);
    }
    const lines = logOf(home).filter((l) => / cleanup: /.test(l)).map((l) => l.replace(/^\S+ /, ''));
    times.sort((a, b) => a - b);
    const p95 = times[Math.floor(times.length * 0.95)] ?? 0;
    console.log(`N9: ${times.length} GET /api/state during the sweep, p95 ${p95.toFixed(1)} ms, max ${(times.at(-1) ?? 0).toFixed(1)} ms (target p95 under 100 ms)`);
    assert.ok(times.length > 5, 'measured during the sweep');
    assert.ok(times.at(-1) < 2000, `no GET /api/state over 2 s (max ${times.at(-1)})`);
    assert.equal(has(big), false);
    assert.equal(has(path.join(c.root, 'A541')), false, 'the done agent of a project the engine holds');
    assert.ok(lines.some((l) => /^cleanup: removed .*\/A541, 3 MB freed \(agent A541 ended \d{1,2} [A-Z][a-z]{2} \d\d:\d\d\)$/.test(l)), lines.join('\n'));
    assert.ok(lines.includes(`cleanup: removed ${c.root}/orch-test-big, 2.0 GB freed (test folder unchanged for 6 h)`), lines.join('\n'));
    let after = null;
    for (let i = 0; i < 100 && !after; i++) { after = JSON.parse((await get(`http://127.0.0.1:${port}/api/state`)).text).buildCache; if (!after) await sleep(100); }
    assert.equal(after.bytes, 0);
    assert.ok(Number.isFinite(Date.parse(after.at)));
    // Only engine.log: no Lead room message, no status line, no bell.
    const ps = JSON.parse((await get(`http://127.0.0.1:${port}/p/${p.id}/api/state`)).text);
    assert.equal(ps.state.chat.length, chatBefore);
    await sleep(1500);
    assert.doesNotMatch(fs.readFileSync(path.join(home, 'status.md'), 'utf8'), /cleanup|A541|orch-test/);
    assert.equal(has(path.join(home, 'bell.txt')), false);
  } finally { await stopEngine(eng); }
});

test('N11 K7 through the engine: ORCH_HOME in a temp root, no JO_CLEANUP_ROOT, a done agent: K7 once, nothing removed', { timeout: 120_000 }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-test-k7e-'));
  try {
    const hsDir = path.join(home, 'home');
    fs.mkdirSync(hsDir, { recursive: true });
    const { eng } = await engine(home, { JO_CLEANUP_FIRST_MS: '0', JO_CLEANUP_EVERY_MS: '1000' });
    try {
      const end = Date.now() + 30_000;
      while (Date.now() < end && !logOf(home).some((l) => l.includes('cleanup: off'))) await sleep(100);
      await sleep(2500); // two more sweep times
      const lines = logOf(home).filter((l) => / cleanup: /.test(l)).map((l) => l.replace(/^\S+ /, ''));
      assert.deepEqual(lines, ['cleanup: off (test home): set JO_CLEANUP_ROOT to sweep a test folder']);
    } finally { await stopEngine(eng); }
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('N12 K5 through the engine: a project.json that does not parse skips agent folders; test folders still go', { timeout: 120_000 }, async () => {
  const c = scratch();
  const home = path.join(c.dir, 'orch');
  fs.mkdirSync(home);
  const { createProject } = await import('../lib/projects.mjs');
  const repo = path.join(c.dir, 'repo');
  fs.mkdirSync(repo);
  const p = createProject(home, { name: 'Alpha', repo });
  const sf = path.join(home, 'projects', p.id, 'state', 'state.json');
  const s = JSON.parse(fs.readFileSync(sf, 'utf8'));
  Object.assign(s, { setup: { done: true }, engine: { ...(s.engine ?? {}), paused: true }, agents: [agent('A541', 'done', 2 * 60 * MIN, { role: 'developer', job: 'build', token: 'y'.repeat(32) })] });
  fs.writeFileSync(sf, JSON.stringify(s));
  fs.mkdirSync(path.join(home, 'projects', 'beta'), { recursive: true });
  fs.writeFileSync(path.join(home, 'projects', 'beta', 'project.json'), '{ "id": "beta",');
  folder(c.root, 'A541', undefined, 2 * 60 * MIN);
  folder(c.root, 'orch-test-old', undefined, 7 * 60 * MIN);
  const { eng } = await engine(home, { JO_CLEANUP_ROOT: c.root, JO_CLEANUP_FIRST_MS: '500' });
  try {
    const end = Date.now() + 60_000;
    while (Date.now() < end && has(path.join(c.root, 'orch-test-old'))) await sleep(100);
    await sleep(300);
    const lines = logOf(home).filter((l) => / cleanup: /.test(l)).map((l) => l.replace(/^\S+ /, ''));
    assert.deepEqual(lines, ['cleanup: agent folders skipped this sweep: project beta could not be read', `cleanup: removed ${c.root}/orch-test-old, 3 KB freed (test folder unchanged for 6 h)`]);
    assert.ok(has(path.join(c.root, 'A541')));
  } finally { await stopEngine(eng); }
});

// 1.10.0 K2 through the engine: SIGKILL a scratch engine while its sweep holds a folder renamed aside (the tests-only
// JO_CLEANUP_PAUSE_MS hold of 1.9.0), start it again: one K8 line naming /…/A541, nothing left aside.
test('K2 through the engine: a sweep stopped mid-removal, the next engine writes one K8 line, 0 left', { timeout: 180_000 }, async () => {
  const c = scratch();
  const home = path.join(c.dir, 'orch');
  fs.mkdirSync(home);
  const { createProject } = await import('../lib/projects.mjs');
  const repo = path.join(c.dir, 'repo');
  fs.mkdirSync(repo);
  const p = createProject(home, { name: 'Alpha', repo });
  const sf = path.join(home, 'projects', p.id, 'state', 'state.json');
  const s = JSON.parse(fs.readFileSync(sf, 'utf8'));
  Object.assign(s, { setup: { done: true }, engine: { ...(s.engine ?? {}), paused: true }, agents: [agent('A541', 'done', 2 * 60 * MIN, { role: 'developer', job: 'build', token: 'z'.repeat(32) })] });
  fs.writeFileSync(sf, JSON.stringify(s));
  folder(c.root, 'A541', { 'a.bin': 1.1e9 }, 2 * 60 * MIN);
  const asides = () => fs.readdirSync(c.root).filter((f) => f.startsWith('.orch-cleanup-'));
  const cleanupLines = () => logOf(home).filter((l) => / cleanup: /.test(l)).map((l) => l.replace(/^\S+ /, ''));
  let { eng } = await engine(home, { JO_CLEANUP_ROOT: c.root, JO_CLEANUP_FIRST_MS: '500', JO_CLEANUP_PAUSE_MS: '60000' });
  try {
    const end = Date.now() + 60_000;
    while (Date.now() < end && !asides().length) await sleep(50);
    assert.equal(asides().length, 1, 'renamed aside, held');
    eng.kill('SIGKILL');
    await new Promise((r) => (eng.exitCode != null || eng.signalCode ? r() : eng.on('exit', r)));
    assert.deepEqual(cleanupLines(), [], 'the stopped sweep wrote no line');
    assert.equal(asides().length, 1);
    ({ eng } = await engine(home, { JO_CLEANUP_ROOT: c.root, JO_CLEANUP_FIRST_MS: '500', JO_CLEANUP_EVERY_MS: '1000' }));
    const end2 = Date.now() + 60_000;
    while (Date.now() < end2 && asides().length) await sleep(100);
    await sleep(2500); // two more sweeps: nothing more to say
    assert.deepEqual(asides(), []);
    assert.equal(has(path.join(c.root, 'A541')), false);
    assert.deepEqual(cleanupLines(), [`cleanup: removed what a stopped sweep left of ${c.root}/A541, 1.1 GB freed`]);
  } finally { await stopEngine(eng); }
});

// 1.9.1 S2 (F211): a tokenless agent shell set buildCacheGB 1 and the next sweep freed 944 MB of the owner's cache. Now
// every refused set leaves config.json byte for byte and the sweeps keep the old cap; the owner's own set still trims.
test('S2 through the engine: refused buildCacheGB sets change nothing on disk, 3 sweeps remove nothing; the owner\'s set trims', { timeout: 300_000 }, async () => {
  const c = scratch();
  const home = path.join(c.dir, 'orch'); // outside the root
  fs.mkdirSync(home);
  const { createProject } = await import('../lib/projects.mjs');
  const repo = path.join(c.dir, 'repo');
  fs.mkdirSync(repo);
  const p = createProject(home, { id: 'proja', name: 'Alpha', repo });
  const sf = path.join(home, 'projects', p.id, 'state', 'state.json');
  const s = JSON.parse(fs.readFileSync(sf, 'utf8'));
  Object.assign(s, { setup: { done: true }, engine: { ...(s.engine ?? {}), paused: true }, agents: [agent('A9', 'done', 2 * 60 * MIN, { role: 'developer', job: 'build', token: 'tok-s2-developer' })] });
  fs.writeFileSync(sf, JSON.stringify(s));
  const config = path.join(home, 'config.json');
  fs.writeFileSync(config, JSON.stringify({ owner: 'Owner', buildCacheGB: 10, demo: false }, null, 2) + '\n');
  // The cache: 5 files of 300 MiB (sparse), dated 28 Dec: 1.6 GB, over 90% of 1 GB, under the 10 GB cap.
  const cache = path.join(c.root, 'cache');
  fs.mkdirSync(cache, { recursive: true });
  const dec28 = new Date(2026, 11, 28, 12, 0, 0).getTime() / 1000;
  for (let i = 0; i < 5; i++) { const f = path.join(cache, `f${i}.bin`); fs.writeFileSync(f, ''); fs.truncateSync(f, 300 * 1048576); fs.utimesSync(f, dec28 + i, dec28 + i); }
  const files = () => fs.readdirSync(cache).filter((f) => f.endsWith('.bin')).length;
  const { eng, port } = await engine(home, { JO_CLEANUP_ROOT: c.root, JO_CLEANUP_FIRST_MS: '500', JO_CLEANUP_EVERY_MS: '1000', JO_ORIGIN_MS: '60000' });
  const ROOT = `http://127.0.0.1:${port}`;
  const post = (base, args, headers = {}) => new Promise((ok, bad) => {
    const r = http.request(`${base}/api/cmd`, { method: 'POST', agent: false, headers: { 'content-type': 'application/json', ...headers } }, (res) => { const parts = []; res.on('data', (d) => parts.push(d)); res.on('end', () => ok({ status: res.statusCode, error: JSON.parse(Buffer.concat(parts).toString('utf8')).error })); res.on('error', bad); });
    r.on('error', bad);
    r.end(JSON.stringify({ name: 'settings.set', args }));
  });
  const child = (argv, env = {}) => new Promise((ok) => { const k = spawn(argv[0], argv.slice(1), { env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), ...env }), stdio: ['ignore', 'pipe', 'pipe'] }); let out = ''; let err = ''; k.stdout.on('data', (d) => { out += d; }); k.stderr.on('data', (d) => { err += d; }); k.on('exit', (code) => ok({ code, out, err })); });
  const JO = path.join(HERE, '../bin/jo.mjs');
  const cacheAt = async () => JSON.parse((await get(`${ROOT}/api/state`)).text).buildCache?.at ?? null;
  /** Waits for n more sweeps (each one writes a new buildCache.at). */
  const sweeps = async (n) => { let last = await cacheAt(); for (let k = 0; k < n; k++) { const end = Date.now() + 60_000; for (;;) { const at = await cacheAt(); if (at && at !== last) { last = at; break; } assert.ok(Date.now() < end, 'a sweep ran'); await sleep(100); } } };
  const ONLY = 'Only the owner can set the build cache limit, on the page or from their own terminal.';
  const MARK_OFF = 'Restart orch at normal priority to set the build cache limit.';
  try {
    await sweeps(1);
    const before = fs.readFileSync(config);
    // The refused calls: a token, the main orch, and tokenless from this session (with the mark on, as an agent's
    // child niced 11, curl and jo; with the mark off, this process gets the restart text), on the root and /p/proja.
    for (const base of [ROOT, `${ROOT}/p/proja`]) {
      assert.equal((await post(base, { key: 'buildCacheGB', value: 1 }, { authorization: 'Bearer tok-s2-developer' })).error, 'Only the owner changes orch-wide settings.');
      assert.equal((await post(base, { key: 'buildCacheGB', value: 1 }, { 'x-jo-actor': 'main' })).error, 'Only the owner changes orch-wide settings.');
      if (markOff()) {
        assert.equal((await post(base, { key: 'buildCacheGB', value: 1 })).error, MARK_OFF);
        const j = await child([process.execPath, JO, 'settings', 'set', 'buildCacheGB', '1'], { JO_URL: base });
        assert.deepEqual([j.code, j.err.trim()], [1, MARK_OFF]);
      } else {
        const curl = await child(['/usr/bin/nice', '-n', '11', '/usr/bin/curl', '-s', '-X', 'POST', '-H', 'content-type: application/json', '--data', JSON.stringify({ name: 'settings.set', args: { key: 'buildCacheGB', value: 1 } }), `${base}/api/cmd`]);
        assert.equal(JSON.parse(curl.out).error, ONLY, curl.out);
        const j = await child(['/usr/bin/nice', '-n', '11', process.execPath, JO, 'settings', 'set', 'buildCacheGB', '1'], { JO_URL: base });
        assert.deepEqual([j.code, j.err.trim()], [1, ONLY]);
      }
    }
    assert.ok(fs.readFileSync(config).equals(before), 'config.json byte for byte the same');
    await sweeps(3);
    assert.ok(fs.readFileSync(config).equals(before), 'still the same after 3 sweeps');
    const k6 = () => logOf(home).filter((l) => l.includes(' cleanup: build cache over '));
    assert.deepEqual(k6(), [], 'no K6 line: the old 10 GB cap');
    assert.equal(files(), 5);
    if (markOff()) { console.log('# skipped: the owner\'s nice-0 set of 1 needs the agent mark on (run at normal priority)'); return; }
    // The owner (this process, a parent of the engine, nice 0) sets 1: saved, and the next sweep trims (K6).
    let r;
    for (const end = Date.now() + 60_000; ;) { r = await post(ROOT, { key: 'buildCacheGB', value: 1 }); if (r.error !== ONLY || Date.now() > end) break; await sleep(500); }
    assert.equal(r.status, 200, JSON.stringify(r));
    assert.equal(JSON.parse(fs.readFileSync(config, 'utf8')).buildCacheGB, 1);
    const end = Date.now() + 60_000;
    while (!k6().length && Date.now() < end) await sleep(100);
    assert.match(k6()[0] ?? '', / cleanup: build cache over 1 GB \(1\.6 GB\): removed \d+ files, \d+ MB freed, now \d+ MB$/);
    const left = fs.readdirSync(cache).filter((f) => f.endsWith('.bin')).reduce((t, f) => t + fs.statSync(path.join(cache, f)).size, 0);
    assert.ok(left < 0.9e9, `under 0.9 GB (${left})`);
  } finally { await stopEngine(eng); }
});
