// Developer owner-test runs (1.8.0 D1-D10, lib/ownertest.mjs): a developer whose own task is open on a release in
// build runs jo owner-test run on a copy of the working tree, behind QAQC's walls, switch, limits and queue.
//   Unit, any nice: the refusal order for developers (2, 3, 4, 5a, 5b, 6a, then 7), the D6/D7/D8 lines, D10 old records,
//        the copy worker's table (D3) and 16a (50,001 small files, one 1.1 GB file), the tree and index unchanged.
//   Scratch engine, any nice: every new and changed refusal with REAL tokens over HTTP and jo, on /p/proja and the root
//        URL, every sender kind; nothing stored. D8 log, list, jo show, the home payload (D10 fields).
//   Scratch engine at normal priority (skipped in an agent session, where refusal 7 answers first): D1 runs on /p and
//        the root URL in Full, Normal and Quick releases; D3 through the engine (env, build/, left-out line, tree and
//        index unchanged, /api/state within 2 s during a 500 MB copy); D5 queue and 6a; 16a; D6, D7; D9 stops.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { createProject } from '../lib/projects.mjs';
import { markOff } from '../lib/runner.mjs';
import { COPY_WORKER, createRunner, listLine, roleOf, showLine, sourceOf, stateLine, taskOf, threadLine } from '../lib/ownertest.mjs';
import { makeRelease, openStore } from '../lib/store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const JO = path.join(HERE, '../bin/jo.mjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MARK_OFF = markOff();
const MACOS = process.platform === 'darwin';
const NESTED = MACOS && spawnSync('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)', '/usr/bin/true']).status !== 0;
const RUN_SKIP = (MARK_OFF && `the agent mark is off here (nice ${os.getPriority()}): the engine answers refusal 7 before any run; graded at normal priority`) || (!MACOS && 'macOS only (S9)') || (NESTED && 'this test already runs inside a sandbox (an owner-test run): macOS cannot confine a run inside it');
const freePort = async () => { for (;;) { const p = await new Promise((ok, bad) => { const s = net.createServer(); s.on('error', bad); s.listen(0, '0.0.0.0', () => { const { port } = s.address(); s.close(() => ok(port)); }); }); if (p >= 50_000) return p; } };
const request = (url, { method = 'GET', headers = {}, body } = {}) => new Promise((ok, bad) => {
  const r = http.request(url, { method, headers, agent: false }, (res) => { const b = []; res.on('data', (d) => b.push(d)); res.on('end', () => ok({ status: res.statusCode, text: Buffer.concat(b).toString('utf8') })); res.on('error', bad); });
  r.on('error', bad);
  r.end(body);
});
const JO_VARS = ['JO_TOKEN', 'JO_AGENT', 'JO_STATE_DIR', 'JO_REPO', 'JO_PROJECT', 'JO_MEMORY_DIR', 'JO_FLAG', 'JO_MAIN', 'JO_URL', 'JO_HOME_URL', 'JO_RND', 'JO_SETUP', 'JO_OWNER_TEST_CONFINE', 'JO_OWNER_TEST_SANDBOX'];
const cleanEnv = (extra = {}) => { const e = { ...process.env }; for (const k of JO_VARS) delete e[k]; return { ...e, ...extra }; };
const TAG = `${process.pid}${Math.floor(Math.random() * 1000)}`;
const alive = (needle) => spawnSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).stdout.split('\n').filter((l) => l.includes(needle) && !l.includes('ps -axo'));

// The 1.8.0 texts, word for word (developer-runs.html D2, D8).
const T = {
  1: 'jo owner-test is a project command.',
  2: 'Only a QAQC agent or a developer with a task in build can run an owner test.',
  3: 'The owner-test runner is off. Ask the owner in the room, or ask them to turn it on in home Settings > Owner-test runner.',
  4: (v) => `${v} was dropped.`,
  '5a': (v, stage) => `${v} is in ${stage}: a developer runs owner tests only while the release is in build.`,
  '5b': (t) => `${t} is done: a developer runs owner tests only while its task is in build.`,
  '5b none': 'You have no task in build: a developer runs owner tests only for its own task.',
  '6a': (id, t) => `${id} is still queued or running for ${t}: wait for it to end.`,
  7: (n) => `Owner tests cannot run: orch runs at nice ${n}, not normal priority. Restart orch at normal priority.`,
  '16a': 'The working tree is over 1 GB or 50,000 files (ignored files left out); an owner test copies at most that.',
  log: 'Only a QAQC agent, the developer who ran it or the owner can read an owner-test log.',
};
const TOK = {
  dev1: 'tok-dev-full-t1-01', dev2: 'tok-dev-full-t2-02', devDone: 'tok-dev-done-t3-03', devQuick: 'tok-dev-quick-04', devNormal: 'tok-dev-normal-05',
  devTasking: 'tok-dev-tasking-06', devQaqc: 'tok-dev-qaqc-07', devDrop: 'tok-dev-dropped-08', devDeploy: 'tok-dev-deploy-09', devLessons: 'tok-dev-lessons-10',
  qa: 'tok-qaqc-behaviour-11', tm: 'tok-task-manager-12', po: 'tok-product-owner-13', rnd: 'tok-rnd-thread-14', setup: 'tok-setup-agent-15', main: 'tok-main-agent-16',
  bQa: 'tok-beta-qaqc-17', bTm: 'tok-beta-task-manager-18',
};

/** A scratch home: proja (Alpha) with releases in every stage a developer can meet and a developer per case; projb
 *  (Beta) for "an agent of another project". The engine stays paused: no session starts. */
function scratch({ ownerTests = 'off', records = [] } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orch-ot-dev-')));
  const home = path.join(dir, 'home');
  const repo = path.join(dir, 'repos', 'proja');
  fs.mkdirSync(path.join(repo, 'lib'), { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(repo, 'README.md'), 'Alpha\n');
  fs.writeFileSync(path.join(repo, 'lib', 'a.mjs'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(repo, 'lib', 'gone.txt'), 'deleted later\n');
  fs.writeFileSync(path.join(repo, '.gitignore'), 'ignored/\n*.log\n');
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', env: cleanEnv({ GIT_CONFIG_NOSYSTEM: '1' }) }).trim();
  git('init', '-q');
  git('add', '.');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'build');
  const sha = git('rev-parse', 'HEAD');
  const brepo = path.join(dir, 'repos', 'projb');
  fs.mkdirSync(brepo, { recursive: true });
  fs.writeFileSync(path.join(brepo, 'README.md'), 'Beta\n');
  execFileSync('git', ['-C', brepo, 'init', '-q']);
  writeConfig(home, ownerTests);
  createProject(home, { id: 'proja', name: 'Alpha', repo, settings: { commit: false } });
  createProject(home, { id: 'projb', name: 'Beta', repo: brepo, settings: { commit: false } });
  const now = new Date().toISOString();
  const st = openStore(path.join(home, 'projects', 'proja', 'state'));
  const s = st.state;
  s.setup = { done: true, at: now, by: 'owner', summary: null };
  const task = (id, status, agent) => ({ id, title: `Task ${id}`, status, agent, attempts: 1, paths: ['lib'], deps: [] });
  const rel = (id, stage, extra = {}) => { const r = { ...makeRelease({ id, title: `Release ${id}` }), stage, ...extra }; r.stages[stage] = { started_at: now, ended_at: null }; return r; };
  s.releases.push(
    rel('1.8.0', 'build', { qaqcMode: { mode: 'full' }, tasks: [task('T1', 'doing', 'A10'), task('T2', 'doing', 'A11'), task('T3', 'done', 'A12')] }),
    rel('1.9.0', 'build', { qaqcMode: { mode: 'quick' }, tasks: [task('T1', 'doing', 'A13')] }),
    rel('1.10.0', 'build', { qaqcMode: { mode: 'normal' }, tasks: [task('T1', 'doing', 'A14')] }),
    rel('1.7.0', 'qaqc', { git: { build: { status: 'done', sha } }, tasks: [task('T1', 'done', 'A16')] }),
    rel('1.6.0', 'tasking', { tasks: [task('T1', 'todo', null)] }),
    rel('1.5.0', 'dropped', { dropped: { at: now, why: 'x', stage: 'build' }, tasks: [task('T1', 'doing', 'A17')] }),
    rel('1.4.0', 'deploy', { git: { build: { status: 'done', sha } } }),
  );
  const ag = (id, role, release, token, extra = {}) => s.agents.push({ id, role, job: role === 'qaqc' ? 'qaqc' : role === 'developer' ? 'build' : role, release, status: 'done', token, runs: 1, ...extra });
  ag('A10', 'developer', '1.8.0', TOK.dev1, { task: 'T1' });
  ag('A11', 'developer', '1.8.0', TOK.dev2, { task: 'T2' });
  ag('A12', 'developer', '1.8.0', TOK.devDone, { task: 'T3' });
  ag('A13', 'developer', '1.9.0', TOK.devQuick, { task: 'T1' });
  ag('A14', 'developer', '1.10.0', TOK.devNormal, { task: 'T1' });
  ag('A15', 'developer', '1.6.0', TOK.devTasking, { task: 'T1' });
  ag('A16', 'developer', '1.7.0', TOK.devQaqc, { task: 'T1' });
  ag('A17', 'developer', '1.5.0', TOK.devDrop, { task: 'T1' });
  ag('A18', 'developer', '1.4.0', TOK.devDeploy, { job: 'deploy', task: null });
  ag('A19', 'developer', '1.8.0', TOK.devLessons, { job: 'lessons', task: null });
  ag('A20', 'qaqc', '1.7.0', TOK.qa, { aspect: 'behaviour' });
  ag('A2', 'task-manager', '1.8.0', TOK.tm);
  ag('A3', 'product-owner', '1.8.0', TOK.po);
  s.seq.agent = 20;
  const sess = (id, token, extra = {}) => ({ id, title: id, token, created_at: now, updated_at: now, session_id: `00000000-0000-4000-8000-00000000000${id.slice(1)}`, started: false, status: 'idle', pid: null, log: null, run_started_at: null, runs: 0, cost_usd: 0, activity: null, stop: false, messages: [], ...extra });
  s.rnd.sessions.push(sess('R1', TOK.rnd), sess('R2', TOK.setup, { role: 'setup' }));
  s.rnd.seq.session = 2;
  if (records.length) { s.ownerTests = records.map((r) => ({ ...r })); s.seq.ownerTest = records.length; }
  st.save();
  for (const r of records) { const d = path.join(home, 'owner-tests', 'proja', r.id); fs.mkdirSync(path.join(d, 'build'), { recursive: true }); fs.writeFileSync(path.join(d, 'log.txt'), `log of ${r.id}\n`); }
  const bst = openStore(path.join(home, 'projects', 'projb', 'state'));
  bst.state.setup = { done: true, at: now, by: 'owner', summary: null };
  bst.state.releases.push(rel('2.0.0', 'build', { tasks: [task('T1', 'doing', 'B2')] }));
  bst.state.agents.push({ id: 'B1', role: 'qaqc', job: 'qaqc', release: '2.0.0', aspect: 'behaviour', status: 'done', token: TOK.bQa, runs: 1 }, { id: 'B3', role: 'task-manager', job: 'task-manager', release: '2.0.0', status: 'done', token: TOK.bTm, runs: 1 });
  bst.state.seq.agent = 3;
  bst.save();
  const hst = openStore(path.join(home, 'home'));
  hst.state.rnd.sessions.push(sess('R1', TOK.main));
  hst.save();
  return { dir, home, repo, sha, git };
}
function writeConfig(home, ownerTests) {
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ owner: 'Owner', demo: false, ownerTests }, null, 2) + '\n');
}
const ORIGIN_TEST_MS = 60_000;
const ORIGIN_LATE_TEST = `not known within ${ORIGIN_TEST_MS / 1000} s`;
async function engineOn(home, extra = {}) {
  for (let i = 0; i < 6; i++) {
    const port = await freePort();
    const env = cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_HTTPS_PORT: '0', JO_CLAUDE_BIN: path.join(HERE, 'fake-claude.mjs'), FAKE_PLAN: path.join(home, 'no-plan.json'), JO_TICK_MS: '300', JO_BELL_CMD: '', JO_ORIGIN_MS: String(ORIGIN_TEST_MS), ...extra });
    const eng = spawn(process.execPath, [path.join(HERE, '../lib/engine.mjs')], { env, stdio: 'ignore' });
    eng.done = new Promise((r) => eng.once('exit', r));
    const end = Date.now() + 60_000;
    while (eng.exitCode == null && Date.now() < end) {
      try {
        const log = fs.readFileSync(path.join(home, 'engine.log'), 'utf8');
        if (log.includes(`serving http://0.0.0.0:${port}/`) && JSON.parse((await request(`http://127.0.0.1:${port}/api/state`)).text).state.engine.pid === eng.pid) return { eng, port };
      } catch {}
      await sleep(150);
    }
    eng.kill('SIGTERM');
    await eng.done;
  }
  throw new Error('the scratch engine did not start');
}
async function stop(eng) { if (eng.exitCode == null && eng.signalCode == null) { eng.kill('SIGTERM'); await eng.done; } }
function client(home, port) {
  const ROOT = `http://127.0.0.1:${port}`;
  const P = `${ROOT}/p/proja`;
  const post = async (base, name, args, { token, main } = {}) => {
    const r = await request(`${base}/api/cmd`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(main ? { 'x-jo-actor': 'main' } : {}) }, body: JSON.stringify({ name, args }) });
    return { status: r.status, body: JSON.parse(r.text) };
  };
  const jo = (args, { token, url = P, main } = {}) => spawnSync(process.execPath, [JO, ...args], { encoding: 'utf8', timeout: 300_000, env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), ...(url ? { JO_URL: url } : {}), ...(token ? { JO_TOKEN: token } : {}), ...(main ? { JO_MAIN: '1' } : {}) }) });
  const joAsync = (args, { token, url = P } = {}) => new Promise((ok) => {
    const c = spawn(process.execPath, [JO, ...args], { env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_URL: url, JO_TOKEN: token }) });
    let out = '', err = '';
    c.stdout.on('data', (d) => { out += d; });
    c.stderr.on('data', (d) => { err += d; });
    c.on('exit', (status) => ok({ status, stdout: out, stderr: err }));
  });
  const state = async () => JSON.parse((await request(`${P}/api/state`)).text).state;
  const home$ = async () => JSON.parse((await request(`${ROOT}/api/state`)).text);
  const until = async (what, fn, ms = 60_000) => { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch {} await sleep(150); } throw new Error(`timed out: ${what}`); };
  return { ROOT, P, post, jo, joAsync, state, home$, until };
}
const job = (data) => new Promise((ok, bad) => { const w = new Worker(COPY_WORKER, { eval: true, workerData: data }); w.once('message', (m) => (m.ok ? ok(m.value) : bad(new Error(m.error)))); w.once('error', bad); });
const GIT_ENV = { PATH: '/usr/sbin:/usr/bin:/bin:/sbin:/opt/homebrew/bin:/usr/local/bin', HOME: os.homedir(), GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' };
const treeFacts = (repo) => ({ status: execFileSync('git', ['-C', repo, 'status', '--porcelain'], { encoding: 'utf8', env: cleanEnv({ GIT_OPTIONAL_LOCKS: '0' }) }), index: crypto.createHash('sha256').update(fs.readFileSync(path.join(repo, '.git', 'index'))).digest('hex'), locks: fs.readdirSync(path.join(repo, '.git')).filter((f) => f.endsWith('.lock')) });
// every path under dir (links as links)
const walk = (dir, base = dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => { const p = path.join(dir, e.name); const rel = path.relative(base, p); return e.isDirectory() ? [`${rel}/`, ...walk(p, base)] : e.isSymbolicLink() ? [`${rel} -> ${fs.readlinkSync(p)}`] : [rel]; }).sort();

// ── unit: the gate, the lines, the copy ──────────────────────────────────────────────────────────────────────────
// 1.9.0 C2 (F202): "nothing stored" for 16a is the run records (ids, states, the next id) and the run folders only. A
// .OT<n>.pids file an earlier run's sweep removes between the two looks is not a stored run.
function runFacts(state, dir) {
  const folders = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && /^OT\d+$/.test(d.name)).map((d) => d.name).sort();
  return JSON.stringify({ runs: (state.ownerTests ?? []).map((x) => [x.id, x.state]), next: state.seq?.ownerTest ?? null, folders });
}
test('C2: 16a\'s nothing-stored facts: a record stored or a run folder made differs; a pids file removed does not', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-test-c2-'));
  try {
    const state = { ownerTests: [{ id: 'OT1', state: 'passed' }], seq: { ownerTest: 1 } };
    fs.mkdirSync(path.join(dir, 'OT1'));
    fs.writeFileSync(path.join(dir, '.OT1.pids'), '[]');
    const before = runFacts(state, dir);
    fs.rmSync(path.join(dir, '.OT1.pids')); // an earlier run's sweep between the two looks
    assert.equal(runFacts(state, dir), before, 'a pids file removed is not a stored run');
    assert.notEqual(runFacts({ ownerTests: [...state.ownerTests, { id: 'OT2', state: 'queued' }], seq: { ownerTest: 2 } }, dir), before, 'a refusal that stored a record');
    assert.notEqual(runFacts({ ...state, seq: { ownerTest: 2 } }, dir), before, 'a refusal that used an id');
    fs.mkdirSync(path.join(dir, 'OT2'));
    assert.notEqual(runFacts(state, dir), before, 'a refusal that made a run folder');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('D2: the developer rows in order (2, 3, 4, 5a, 5b, 6a, then 7); QAQC never gets 5a, a developer never 5 or 6', async () => {
  const now = new Date().toISOString();
  const rec = (id, agent, state, task) => ({ id, release: '1.8.0', agent, role: 'developer', task, source: 'working-tree', aspect: null, script: 'x.sh', with: [], build: 'abc1234', timeoutMin: 30, state, exit: null, queuedAt: now, startedAt: state === 'running' ? now : null, endedAt: null, logBytes: 0, logCut: false, why: null, deletedAt: null });
  const state = {
    releases: [
      { id: '1.8.0', stage: 'build', thread: [], tasks: [{ id: 'T1', status: 'doing', agent: 'A10' }, { id: 'T2', status: 'doing', agent: 'A11' }, { id: 'T3', status: 'done', agent: 'A12' }, { id: 'T4', status: 'doing', agent: 'A13' }, { id: 'T5', status: 'doing', agent: 'A99' }] },
      { id: '1.7.0', stage: 'qaqc', thread: [], tasks: [] }, { id: '1.6.0', stage: 'tasking', thread: [], tasks: [] }, { id: '1.5.0', stage: 'dropped', thread: [], tasks: [] }, { id: '1.4.0', stage: 'deploy', thread: [], tasks: [] },
    ],
    agents: [['A10', '1.8.0', 'T1'], ['A11', '1.8.0', 'T2'], ['A12', '1.8.0', 'T3'], ['A13', '1.8.0', 'T4'], ['A14', '1.8.0', null], ['A15', '1.6.0', 'T1'], ['A16', '1.7.0', 'T1'], ['A17', '1.5.0', 'T1'], ['A18', '1.4.0', null], ['A19', '1.8.0', 'T5']].map(([id, release, task]) => ({ id, role: 'developer', release, task }))
      .concat([{ id: 'A20', role: 'qaqc', release: '1.8.0', aspect: 'behaviour' }, { id: 'A2', role: 'task-manager', release: '1.8.0' }]),
    ownerTests: [rec('OT1', 'A11', 'running', 'T2'), rec('OT2', 'A13', 'queued', 'T4')], seq: { ownerTest: 2 },
  };
  let on = false;
  const runner = createRunner({ home: fs.mkdtempSync(path.join(os.tmpdir(), 'orch-ot-gate-')), scopes: () => [{ id: 'proja', name: 'Alpha', state, cfg: {}, save() {}, push() {} }], isOn: () => on, confine: false });
  const refused = (who, text) => {
    const before = JSON.stringify(state);
    assert.throws(() => runner.run(state, { script: '/nope.sh' }, who, { cfg: { projectId: 'proja' } }), (e) => e.exact && e.message === text, `${JSON.stringify(who)}: ${text}`);
    assert.equal(JSON.stringify(state), before, 'nothing stored');
  };
  const dev = (id) => ({ kind: 'agent', id, role: 'developer' });
  for (const who of [{ kind: 'owner' }, { kind: 'main' }, { kind: 'agent', id: 'A2', role: 'task-manager' }, { kind: 'rnd', id: 'R1' }, { kind: 'rnd', id: 'R2', role: 'setup' }, { kind: 'home', id: 'R1' }, { kind: 'agent', id: 'A99', role: 'developer' }]) refused(who, T[2]);
  refused(dev('A10'), T[3]); // 3: off answers a developer too
  on = true;
  refused(dev('A17'), T[4]('1.5.0'));
  refused(dev('A15'), T['5a']('1.6.0', 'tasking'));
  refused(dev('A16'), T['5a']('1.7.0', 'qaqc'));
  refused(dev('A18'), T['5a']('1.4.0', 'deploy')); // a deploy developer: 5a before 5b
  refused(dev('A12'), T['5b']('T3'));
  refused(dev('A19'), T['5b']('T5')); // the task is another agent's now
  refused(dev('A14'), T['5b none']);
  refused(dev('A11'), T['6a']('OT1', 'T2')); // running
  refused(dev('A13'), T['6a']('OT2', 'T4')); // queued
  // QAQC of a release in build gets 5 (never 5a)
  refused({ kind: 'agent', id: 'A20', role: 'qaqc' }, '1.8.0 is in build: owner tests run only while the release is in QAQC.');
  // A10 passes 2 to 6a: the next row is 7 (an agent session) or 9 on (no script given here: 9 needs none)
  assert.throws(() => runner.run(state, {}, dev('A10'), { cfg: { projectId: 'proja' } }), (e) => e.exact && e.message === (MARK_OFF ? T[7](os.getPriority()) : 'jo owner-test run needs a script: jo owner-test run <file>'));
});

test('D6, D7, D8, D10: the lines of a developer run; records without role read as QAQC runs on a build', () => {
  const at = (s) => new Date(Date.parse('2026-12-28T18:00:00Z') + s * 1000).toISOString();
  const dev = { id: 'OT7', release: '1.8.0', agent: 'A541', role: 'developer', task: 'T2', source: 'working-tree', aspect: null, script: 'gate.sh', build: 'fa6a77f', timeoutMin: 30, startedAt: at(0), endedAt: at(252) };
  assert.equal(stateLine({ ...dev, state: 'running' }), 'OT7 started: gate.sh on the working tree of 1.8.0 (T2, base fa6a77f), limit 30 min.');
  assert.equal(stateLine({ ...dev, state: 'queued' }, [{ id: 'OT5', projectName: 'Alpha' }, { id: 'OT6', projectName: 'orch' }]), 'OT7 queued: 2 owner-test runs are running (OT5 Alpha, OT6 orch). It starts when one ends.');
  assert.equal(stateLine({ ...dev, state: 'passed', exit: 0 }), 'OT7 passed: exit 0 in 4 min 12 s. Full log: jo owner-test log OT7');
  assert.equal(stateLine({ ...dev, state: 'stopped', exit: 125, why: '1.8.0 left build' }), 'OT7 stopped: 1.8.0 left build.');
  assert.equal(stateLine({ ...dev, state: 'stopped', exit: 125, why: 'orch stopped' }), 'OT7 stopped: orch stopped.');
  assert.equal(stateLine({ ...dev, state: 'failed', exit: null, notStarted: true, why: 'the working tree could not be copied (ENOSPC)', startedAt: null }), 'OT7 could not start: the working tree could not be copied (ENOSPC).');
  // D7, word for word
  assert.equal(threadLine({ ...dev, state: 'passed', exit: 0 }), 'Owner test OT7 by developer A541 (T2): gate.sh on the working tree (base fa6a77f) passed, exit 0 in 4 min 12 s.');
  assert.equal(threadLine({ ...dev, state: 'failed', exit: 1, endedAt: at(123) }), 'Owner test OT7 by developer A541 (T2): gate.sh on the working tree (base fa6a77f) failed, exit 1 in 2 min 3 s.');
  assert.equal(threadLine({ ...dev, state: 'timed-out', exit: 124 }), 'Owner test OT7 by developer A541 (T2): gate.sh on the working tree (base fa6a77f) timed out after 30 min.');
  assert.equal(threadLine({ ...dev, state: 'stopped', exit: 125, why: '1.8.0 left build' }), 'Owner test OT7 by developer A541 (T2): gate.sh on the working tree (base fa6a77f) stopped (1.8.0 left build).');
  // D8: the third column, jo show
  assert.match(listLine({ ...dev, state: 'passed', exit: 0 }), /^OT7 {2}1\.8\.0 {2}T2 {2}gate\.sh {2}passed {2}exit 0 {2}4 min 12 s {2}\d\d:\d\d$/);
  const old = { id: 'OT6', release: '1.7.2', agent: 'A1', aspect: 'behaviour', script: 'gate.sh', build: 'fa6a77f', timeoutMin: 30, state: 'passed', exit: 0, startedAt: at(0), endedAt: at(2030) };
  assert.match(listLine(old), /^OT6 {2}1\.7\.2 {2}behaviour {2}gate\.sh {2}passed/);
  assert.equal(showLine([{ ...dev, state: 'passed' }, { ...dev, id: 'OT8', task: 'T3', state: 'running' }]), 'Owner tests: OT7 passed (T2), OT8 running (T3)');
  assert.equal(showLine([{ ...dev, state: 'failed', exit: 1 }, old]), 'Owner tests: OT7 failed (exit 1, T2), OT6 passed');
  // D10: a record from before 1.8.0
  assert.deepEqual([roleOf(old), taskOf(old), sourceOf(old)], ['qaqc', null, 'build']);
  assert.deepEqual([roleOf(dev), taskOf(dev), sourceOf(dev)], ['developer', 'T2', 'working-tree']);
  assert.equal(threadLine({ ...old, state: 'passed' }), 'Owner test OT6 by QAQC behaviour (A1): gate.sh on build fa6a77f passed, exit 0 in 33 min 50 s.');
});

test('D3: the copy holds tracked files as on disk and untracked ones git keeps; never writes the tree, index or .git', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orch-ot-copy-')));
  try {
    const repo = path.join(dir, 'r');
    const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', env: cleanEnv({ GIT_CONFIG_NOSYSTEM: '1' }) }).trim();
    fs.mkdirSync(path.join(repo, 'lib'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'changed.txt'), 'old\n');
    fs.writeFileSync(path.join(repo, 'deleted.txt'), 'gone\n');
    fs.writeFileSync(path.join(repo, 'lib', 'run.sh'), '#!/bin/sh\necho hi\n', { mode: 0o755 });
    fs.writeFileSync(path.join(repo, '.gitignore'), 'ignored/\n*.log\n');
    fs.symlinkSync('changed.txt', path.join(repo, 'link'));
    fs.symlinkSync('/etc/hosts', path.join(repo, 'outlink'));
    git('init', '-q');
    // a submodule entry (gitlink) with its folder on disk: an empty folder in the copy
    fs.mkdirSync(path.join(repo, 'sub'));
    git('add', '.');
    git('update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},sub`);
    git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'x');
    fs.writeFileSync(path.join(repo, 'sub', 'inside.txt'), 'not copied\n');
    fs.writeFileSync(path.join(repo, 'changed.txt'), 'new bytes\n');
    fs.rmSync(path.join(repo, 'deleted.txt'));
    fs.writeFileSync(path.join(repo, 'lib', 'new.mjs'), 'export {};\n');
    fs.mkdirSync(path.join(repo, 'ignored'));
    fs.writeFileSync(path.join(repo, 'ignored', 'big.bin'), 'x');
    fs.writeFileSync(path.join(repo, 'debug.log'), 'x');
    fs.writeFileSync(path.join(repo, 'excluded.txt'), 'x');
    fs.appendFileSync(path.join(repo, '.git', 'info', 'exclude'), 'excluded.txt\n');
    const token = 'tok-engine-secret-77';
    fs.writeFileSync(path.join(repo, 'creds.txt'), `x ${'y'.repeat(5_000_000)} ${token} z\n`); // the token past the first 4 MB chunk
    fs.writeFileSync(path.join(repo, 'notoken.txt'), `pre${token}post\n`); // inside a longer word: not the token
    fs.writeFileSync(path.join(repo, 'secret.txt'), 'no reading\n', { mode: 0o000 });
    const before = treeFacts(repo);
    const head = git('rev-parse', 'HEAD');
    const tree = await job({ phase: 'list', repo, env: GIT_ENV, maxFiles: 50_000, maxBytes: 1024 ** 3 });
    assert.equal(tree.head, head);
    const dest = path.join(dir, 'build');
    const { left } = await job({ phase: 'copy', repo, dest, items: tree.items, tokens: [token, 'tok-other-88'] });
    assert.deepEqual(treeFacts(repo), before, 'git status, the index and .git (no lock) the same after');
    const expect = ['.gitignore', 'changed.txt', 'lib/', 'lib/new.mjs', 'lib/run.sh', 'link -> changed.txt', 'notoken.txt', 'outlink -> /etc/hosts', 'sub/'];
    if (process.getuid?.() === 0) expect.push('secret.txt'); // root reads a 000 file
    assert.deepEqual(walk(dest), expect.sort());
    assert.equal(fs.readFileSync(path.join(dest, 'changed.txt'), 'utf8'), 'new bytes\n', 'the bytes on disk, not the commit');
    assert.equal(fs.statSync(path.join(dest, 'lib', 'run.sh')).mode & 0o111, 0o111, 'the mode kept');
    assert.deepEqual(left.map((x) => x.join(': ')).sort(), ['creds.txt: it holds an orch token', ...(process.getuid?.() === 0 ? [] : ['secret.txt: it cannot be read'])].sort());
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('D3: what changes between the list and the copy: a folder turned link is not read through, a growing file is cut at its listed size, a name taken is left out, a stop copies nothing', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orch-ot-race-')));
  try {
    const repo = path.join(dir, 'r');
    fs.mkdirSync(path.join(repo, 'lib'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'grow.txt'), 'abc');
    fs.writeFileSync(path.join(repo, 'lib', 'x.mjs'), 'inside\n');
    fs.writeFileSync(path.join(repo, 'README'), 'upper\n');
    execFileSync('git', ['-C', repo, 'init', '-q']);
    const tree = await job({ phase: 'list', repo, env: GIT_ENV, maxFiles: 50_000, maxBytes: 1024 ** 3 });
    // after the list: the file grows, lib/ becomes a link to a folder outside the repository
    fs.appendFileSync(path.join(repo, 'grow.txt'), 'defgh');
    const out = path.join(dir, 'outside');
    fs.mkdirSync(out);
    fs.writeFileSync(path.join(out, 'x.mjs'), 'outside secret\n');
    fs.rmSync(path.join(repo, 'lib'), { recursive: true });
    fs.symlinkSync(out, path.join(repo, 'lib'));
    const caseless = fs.existsSync(path.join(repo, 'readme'));
    const items = [...tree.items, ...(caseless ? [{ rel: 'readme', kind: 'file', size: 6 }] : [])];
    const dest = path.join(dir, 'build');
    const { left } = await job({ phase: 'copy', repo, dest, items, tokens: [] });
    assert.equal(fs.readFileSync(path.join(dest, 'grow.txt'), 'utf8'), 'abc', 'cut at the listed size');
    assert.equal(fs.existsSync(path.join(dest, 'lib', 'x.mjs')), false, 'never read through the new link');
    assert.equal(fs.readFileSync(path.join(dest, 'README'), 'utf8'), 'upper\n');
    assert.deepEqual(left, caseless ? [['readme', 'it cannot be read']] : []);
    // a stop set before the copy starts: nothing is copied
    const stop = new SharedArrayBuffer(4);
    Atomics.store(new Int32Array(stop), 0, 1);
    const dest2 = path.join(dir, 'build2');
    const r = await job({ phase: 'copy', repo, dest: dest2, items: tree.items, tokens: [], stop });
    assert.equal(r.stopped, true);
    assert.deepEqual(fs.readdirSync(dest2), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('16a: the list stops past 50,000 files or 1 GB (ignored files left out); 50,000 and 1 GB themselves pass', { timeout: 600_000 }, async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orch-ot-16a-')));
  try {
    const repo = path.join(dir, 'r');
    fs.mkdirSync(path.join(repo, 'many'), { recursive: true });
    execFileSync('git', ['-C', repo, 'init', '-q']);
    fs.writeFileSync(path.join(repo, '.gitignore'), 'ignored/\n');
    // 49,999 small untracked files + .gitignore = 50,000: passes; ignored files never count
    for (let i = 0; i < 49_999; i++) fs.writeFileSync(path.join(repo, 'many', `f${i}`), '');
    fs.mkdirSync(path.join(repo, 'ignored'));
    for (let i = 0; i < 100; i++) fs.writeFileSync(path.join(repo, 'ignored', `g${i}`), '');
    const L = (r) => job({ phase: 'list', repo: r, env: GIT_ENV, maxFiles: 50_000, maxBytes: 1024 ** 3 });
    const a = await L(repo);
    assert.equal(a.big, undefined);
    assert.equal(a.items.length, 50_000);
    fs.writeFileSync(path.join(repo, 'many', 'f49999'), ''); // 50,001
    assert.equal((await L(repo)).big, true);
    // sizes: one untracked file of exactly 1 GB passes, 1.1 GB does not (sparse files: nothing is written)
    const repo2 = path.join(dir, 'r2');
    fs.mkdirSync(repo2);
    execFileSync('git', ['-C', repo2, 'init', '-q']);
    const big = path.join(repo2, 'big.bin');
    fs.closeSync(fs.openSync(big, 'w'));
    fs.truncateSync(big, 1024 ** 3);
    assert.equal((await L(repo2)).big, undefined);
    fs.truncateSync(big, Math.round(1.1 * 1024 ** 3));
    assert.equal((await L(repo2)).big, true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ── a scratch engine: refusals with real tokens (any nice) ───────────────────────────────────────────────────────
test('D1, D2: every new and changed refusal with real tokens over HTTP and jo, /p/proja and the root URL; nothing stored', { timeout: 300_000 }, async (t) => {
  const { dir, home } = scratch();
  const { eng, port } = await engineOn(home);
  const c = client(home, port);
  const script = path.join(dir, 'ok.sh');
  fs.writeFileSync(script, 'echo hi\n');
  const facts = async () => { const s = await c.state(); const d = path.join(home, 'owner-tests', 'proja'); return JSON.stringify({ ot: s.ownerTests ?? [], seq: s.seq.ownerTest ?? null, threads: s.releases.map((r) => r.thread.length), folders: fs.existsSync(d) ? fs.readdirSync(d).sort() : [] }); };
  const refused = async (what, text, opts = {}, viaJo = true) => {
    const before = await facts();
    const r = await c.post(opts.base ?? c.P, 'ownerTest.run', { script }, opts);
    assert.equal(r.status, 400, `${what}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.error, text, what);
    if (viaJo) {
      const j = c.jo(['owner-test', 'run', script], { token: opts.token, url: opts.base ?? c.P, main: opts.main });
      assert.equal(j.status, 1, `${what} jo: ${j.stdout} ${j.stderr}`);
      assert.equal(j.stderr.trim(), text, `${what} jo`);
    }
    assert.equal(await facts(), before, `${what}: nothing stored, no id, no folder, no thread line`);
  };
  try {
    await t.test('rows 1 to 3, every sender kind', async () => {
      // 1: the root URL with no project token
      await refused('1 root owner', T[1], { base: c.ROOT }, false);
      await refused('1 root main orch', T[1], { base: c.ROOT, main: true }, false);
      await refused('1 root Main agent', T[1], { base: c.ROOT, token: TOK.main }, false);
      // 2: every sender that is neither QAQC nor a developer, on /p/proja and on the root URL (a project token there is
      // routed to its own project)
      const senders = [['owner (no token)', {}], ['task manager', { token: TOK.tm }], ['product owner', { token: TOK.po }], ['R&D', { token: TOK.rnd }], ['Setup Agent', { token: TOK.setup }], ['Main agent', { token: TOK.main }], ['main orch', { main: true }], ['tokenless agent', {}], ['agent of another project', { token: TOK.bQa }]];
      for (const [who, opts] of senders) await refused(`2 ${who}`, T[2], opts);
      for (const [who, opts] of [['task manager', { token: TOK.tm }], ['product owner', { token: TOK.po }], ['R&D', { token: TOK.rnd }], ['Setup Agent', { token: TOK.setup }], ['agent of another project', { token: TOK.bTm }]]) await refused(`2 root ${who}`, T[2], { ...opts, base: c.ROOT });
      // 3: the runner is off (the default): a developer gets it; 2 still comes first
      await refused('3 developer, off', T[3], { token: TOK.dev1 });
      await refused('3 developer, off, root URL', T[3], { token: TOK.dev1, base: c.ROOT });
      await refused('2 before 3', T[2], { token: TOK.tm });
    });
    writeConfig(home, 'on');
    await c.until('ownerTests on', async () => (await c.post(c.P, 'settings.show', {}, { token: TOK.qa })).body.result.ownerTests === 'on');
    await t.test('rows 4, 5a, 5b (and 7 in an agent session)', async () => {
      await refused('4 dropped', T[4]('1.5.0'), { token: TOK.devDrop });
      await refused('5a tasking', T['5a']('1.6.0', 'tasking'), { token: TOK.devTasking });
      await refused('5a qaqc', T['5a']('1.7.0', 'qaqc'), { token: TOK.devQaqc });
      await refused('5a qaqc, root URL', T['5a']('1.7.0', 'qaqc'), { token: TOK.devQaqc, base: c.ROOT });
      await refused('5a deploy developer', T['5a']('1.4.0', 'deploy'), { token: TOK.devDeploy });
      await refused('5b task done', T['5b']('T3'), { token: TOK.devDone });
      await refused('5b no task', T['5b none'], { token: TOK.devLessons });
      if (MARK_OFF) for (const tok of [TOK.dev1, TOK.devQuick, TOK.devNormal]) await refused('7 nice', T[7](os.getPriority()), { token: tok });
    });
  } finally {
    await stop(eng);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('D8, D10: log for the developer who ran it, QAQC and the owner; list and jo show; the home payload fields', { timeout: 300_000 }, async () => {
  const at = new Date(Date.now() - 3600_000).toISOString();
  const end = new Date(Date.now() - 3000_000).toISOString();
  const base = { with: [], build: 'abc1234', timeoutMin: 30, state: 'passed', exit: 0, queuedAt: at, startedAt: at, endedAt: end, logBytes: 9, logCut: false, why: null, deletedAt: null, sweptAt: end };
  const records = [
    { id: 'OT1', release: '1.7.0', agent: 'A20', aspect: 'behaviour', script: 'old.sh', ...base }, // before 1.8.0: no role, task, source
    { id: 'OT2', release: '1.8.0', agent: 'A10', role: 'developer', task: 'T1', source: 'working-tree', aspect: null, script: 'a.sh', ...base },
    { id: 'OT3', release: '1.8.0', agent: 'A11', role: 'developer', task: 'T2', source: 'working-tree', aspect: null, script: 'b.sh', ...base, state: 'failed', exit: 1 },
  ];
  const { dir, home } = scratch({ records });
  const { eng, port } = await engineOn(home);
  const c = client(home, port);
  try {
    const log = (id, opts) => c.post(c.P, 'ownerTest.log', { id }, opts);
    assert.equal((await log('OT2', { token: TOK.dev1 })).body.result.text, 'log of OT2\n', 'its own developer');
    const j = c.jo(['owner-test', 'log', 'OT2'], { token: TOK.dev1 });
    assert.deepEqual([j.status, j.stdout], [0, 'log of OT2\n']);
    for (const [who, opts] of [['another developer', { token: TOK.dev2 }], ['developer, a QAQC run', { token: TOK.dev1, id: 'OT1' }], ['task manager', { token: TOK.tm }], ['product owner', { token: TOK.po }], ['R&D', { token: TOK.rnd }], ['Setup Agent', { token: TOK.setup }], ['Main agent', { token: TOK.main }], ['main orch', { main: true }], ['agent of another project', { token: TOK.bQa }]]) {
      const r = await log(opts.id ?? 'OT2', opts);
      assert.deepEqual([r.status, r.body.error], [400, T.log], who);
      const jj = c.jo(['owner-test', 'log', opts.id ?? 'OT2'], { token: opts.token, main: opts.main });
      assert.deepEqual([jj.status, jj.stderr.trim()], [1, T.log], `${who} jo`);
    }
    for (const id of ['OT1', 'OT2', 'OT3']) assert.equal((await log(id, { token: TOK.qa })).body.result.text, `log of ${id}\n`, `QAQC reads ${id}`);
    // the owner: only when the sender lookup says owner (an agent session's engine has the mark off: never the owner).
    // Under heavy whole-suite load inside an owner-test run, the run's ps can answer busy/empty (1.11.0 L1, F219), so
    // retry the owner's tokenless call within an overall 60 s budget while it gets T.log, never on another error.
    if (MARK_OFF) {
      const owner = await log('OT2', {});
      assert.deepEqual([owner.status, owner.body.error], [400, T.log]);
    } else {
      let owner;
      for (const end = Date.now() + 60_000; ;) {
        owner = await log('OT2', {});
        if (owner.status !== 400 || owner.body?.error !== T.log || Date.now() >= end) break;
        await sleep(500);
      }
      assert.equal(owner.status, 200, JSON.stringify(owner.body));
      assert.equal(owner.body.result.text, 'log of OT2\n', 'the owner');
    }
    // list: every agent of the project; the third column is the aspect or the task
    const l = c.jo(['owner-test', 'list'], { token: TOK.dev2 });
    assert.equal(l.status, 0, l.stderr);
    const L = l.stdout.trim().split('\n');
    assert.match(L[0], /^OT3 {2}1\.8\.0 {2}T2 {2}b\.sh {2}failed {2}exit 1 {2}10 min 0 s {2}\d\d:\d\d$/);
    assert.match(L[1], /^OT2 {2}1\.8\.0 {2}T1 {2}a\.sh {2}passed {2}exit 0 {2}10 min 0 s {2}\d\d:\d\d$/);
    assert.match(L[2], /^OT1 {2}1\.7\.0 {2}behaviour {2}old\.sh {2}passed/);
    // jo show
    assert.ok(c.jo(['show', '1.8.0'], { token: TOK.tm }).stdout.includes('\nOwner tests: OT2 passed (T1), OT3 failed (exit 1, T2)\n'));
    assert.ok(c.jo(['show', '1.7.0'], { token: TOK.tm }).stdout.includes('\nOwner tests: OT1 passed\n'), 'QAQC entries as 1.6.x');
    // home /api/state: role, task, source beside the 1.6.x fields; the old record reads qaqc, null, build
    const h = await c.home$();
    assert.deepEqual(h.ownerTestRuns.map((x) => [x.id, x.role, x.task, x.source, x.aspect]), [['OT3', 'developer', 'T2', 'working-tree', null], ['OT2', 'developer', 'T1', 'working-tree', null], ['OT1', 'qaqc', null, 'build', 'behaviour']]);
    // nothing migrates: the stored old record keeps no new field
    const s = await c.state();
    assert.equal('role' in s.ownerTests.find((x) => x.id === 'OT1'), false);
  } finally {
    await stop(eng);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── a scratch engine at normal priority: runs ────────────────────────────────────────────────────────────────────
test('D1, D3, D5, D6, D7, D9, 16a: developer runs on a scratch engine at normal priority', { timeout: 900_000, skip: RUN_SKIP }, async (t) => {
  const { dir, home, repo, git } = scratch({ ownerTests: 'on' });
  const { eng, port } = await engineOn(home);
  const c = client(home, port);
  const w = (name, body) => { const f = path.join(dir, name); fs.writeFileSync(f, body); return f; };
  const rec = async (id) => (await c.state()).ownerTests.find((x) => x.id === id);
  const head = git('rev-parse', 'HEAD').slice(0, 7);
  const thread = async (v) => (await c.state()).releases.find((r) => r.id === v).thread.map((m) => m.text);
  try {
    await t.test('D3: the working tree as it is when accepted; env; tree and index unchanged; D6, D7', async () => {
      fs.writeFileSync(path.join(repo, 'README.md'), 'Alpha changed\n');
      fs.rmSync(path.join(repo, 'lib', 'gone.txt'));
      fs.writeFileSync(path.join(repo, 'lib', 'new.mjs'), 'export const n = 2;\n');
      fs.mkdirSync(path.join(repo, 'ignored'), { recursive: true });
      fs.writeFileSync(path.join(repo, 'ignored', 'x.txt'), 'x');
      fs.writeFileSync(path.join(repo, 'debug.log'), 'x');
      fs.writeFileSync(path.join(repo, 'tok.txt'), `bearer ${TOK.dev2}\n`); // a token of the test engine
      const before = treeFacts(repo);
      const show = w('show.sh', 'sleep 2\nenv | grep "^OT_\\(SOURCE\\|BUILD\\)=" | sort\nfind . | sort\ncat README.md\n');
      const r = await c.joAsync(['owner-test', 'run', show, '--timeout', '5'], { token: TOK.dev1 });
      assert.equal(r.status, 0, r.stdout + r.stderr);
      const id = r.stdout.match(/^(OT\d+) /m)[1];
      const L = r.stdout.trim().split('\n');
      assert.equal(L[0], `${id} started: show.sh on the working tree of 1.8.0 (T1, base ${head}), limit 5 min.`);
      assert.match(L.at(-1), new RegExp(`^${id} passed: exit 0 in \\d+ s\\. Full log: jo owner-test log ${id}$`));
      const log = fs.readFileSync(path.join(home, 'owner-tests', 'proja', id, 'log.txt'), 'utf8').split('\n');
      assert.equal(log[0], '[orch: left out tok.txt: it holds an orch token]', 'the left-out line first');
      assert.ok(log.includes(`OT_BUILD=${head}`) && log.includes('OT_SOURCE=working-tree'), log.join('\n'));
      const found = log.filter((x) => x.startsWith('.')).sort(); // the run sorts in its own locale (LANG en_US.UTF-8)
      assert.deepEqual(found, ['.', './.gitignore', './README.md', './lib', './lib/a.mjs', './lib/new.mjs'].sort());
      assert.ok(log.includes('Alpha changed'), 'the bytes on disk');
      assert.deepEqual(treeFacts(repo), before, 'git status --porcelain, the .git/index hash and no lock the same');
      const x = await rec(id);
      assert.deepEqual([x.role, x.task, x.source, x.build, x.aspect], ['developer', 'T1', 'working-tree', head, null]);
      const secs = Math.round((Date.parse(x.endedAt) - Date.parse(x.startedAt)) / 1000);
      assert.ok((await thread('1.8.0')).includes(`Owner test ${id} by developer A10 (T1): show.sh on the working tree (base ${head}) passed, exit 0 in ${secs} s.`), (await thread('1.8.0')).join('\n'));
      fs.rmSync(path.join(repo, 'tok.txt'));
    });
    await t.test('D1: the root URL, a Quick T1 and a Normal release', async () => {
      const ok = w('ok.sh', 'echo ok\n');
      for (const [who, tok, url] of [['root URL, Full', TOK.dev2, c.ROOT], ['Quick T1', TOK.devQuick, c.P], ['Normal', TOK.devNormal, c.P]]) {
        const r = await c.joAsync(['owner-test', 'run', ok], { token: tok, url });
        assert.equal(r.status, 0, `${who}: ${r.stdout}${r.stderr}`);
      }
    });
    await t.test('D3: /api/state answers within 2 s while a 500 MB tree copies', async () => {
      const big = path.join(repo, 'big.bin');
      fs.writeFileSync(big, Buffer.alloc(0));
      const fd = fs.openSync(big, 'w');
      const chunk = crypto.randomBytes(1024 * 1024);
      for (let i = 0; i < 500; i++) fs.writeSync(fd, chunk);
      fs.closeSync(fd);
      const run = c.joAsync(['owner-test', 'run', w('quick.sh', 'ls -l big.bin\n')], { token: TOK.dev1 });
      let worst = 0, asks = 0, copying = true;
      const watch = (async () => { while (copying) { const t0 = Date.now(); await request(`${c.P}/api/state`); worst = Math.max(worst, Date.now() - t0); asks++; await sleep(500); } })();
      const r = await run;
      copying = false;
      await watch;
      console.log(`D3: /api/state slowest ${worst} ms over ${asks} asks during a 500 MB copy (budget 2000 ms)`);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.ok(worst < 2000, `${worst} ms`);
      fs.rmSync(big);
    });
    await t.test('16a: 50,001 small untracked files, one 1.1 GB file: refused, nothing stored', async () => {
      const facts = async () => runFacts(await c.state(), path.join(home, 'owner-tests', 'proja'));
      const ok = w('ok16.sh', 'echo ok\n');
      const many = path.join(repo, 'many');
      fs.mkdirSync(many);
      for (let i = 0; i < 50_001; i++) fs.writeFileSync(path.join(many, `f${i}`), '');
      let before = await facts();
      let r = c.jo(['owner-test', 'run', ok], { token: TOK.dev1 });
      assert.deepEqual([r.status, r.stderr.trim()], [1, T['16a']]);
      assert.equal(await facts(), before);
      fs.rmSync(many, { recursive: true, force: true });
      const big = path.join(repo, 'huge.bin');
      fs.closeSync(fs.openSync(big, 'w'));
      fs.truncateSync(big, Math.round(1.1 * 1024 ** 3));
      before = await facts();
      r = c.jo(['owner-test', 'run', ok], { token: TOK.dev1 });
      assert.deepEqual([r.status, r.stderr.trim()], [1, T['16a']]);
      assert.equal(await facts(), before);
      fs.rmSync(big);
    });
    await t.test('D5 and 6a: two developers and QAQC share 2 places and one queue; one run per developer', async () => {
      const long = (n) => w(`long${n}.sh`, `sleep 20.${TAG}${n}\n`);
      const a = c.joAsync(['owner-test', 'run', long(1)], { token: TOK.dev1 });
      await c.until('first running', async () => (await c.state()).ownerTests.filter((x) => x.state === 'running').length === 1);
      const b = c.joAsync(['owner-test', 'run', long(2)], { token: TOK.dev2 });
      await c.until('two running', async () => (await c.state()).ownerTests.filter((x) => x.state === 'running').length === 2);
      const run = (await c.state()).ownerTests.filter((x) => x.state === 'running').map((x) => x.id);
      const q = c.joAsync(['owner-test', 'run', long(3)], { token: TOK.devQuick });
      const qa = c.joAsync(['owner-test', 'run', long(4)], { token: TOK.qa }); // QAQC of 1.7.0 in qaqc: the same queue
      await c.until('two queued', async () => (await c.state()).ownerTests.filter((x) => x.state === 'queued' && !x.copying).length === 2);
      const s = await c.state();
      const queuedDev = s.ownerTests.find((x) => x.state === 'queued' && x.agent === 'A13');
      const runDev = s.ownerTests.find((x) => x.state === 'running' && x.agent === 'A10');
      let r = c.jo(['owner-test', 'run', long(5)], { token: TOK.devQuick });
      assert.deepEqual([r.status, r.stderr.trim()], [1, T['6a'](queuedDev.id, 'T1')], '6a while queued');
      r = c.jo(['owner-test', 'run', long(5)], { token: TOK.dev1 });
      assert.deepEqual([r.status, r.stderr.trim()], [1, T['6a'](runDev.id, 'T1')], '6a while running');
      const [ra, rb, rq, rqa] = await Promise.all([a, b, q, qa]);
      for (const x of [ra, rb, rq, rqa]) assert.equal(x.status, 0, x.stdout + x.stderr);
      assert.ok(rq.stdout.startsWith(`${queuedDev.id} queued: 2 owner-test runs are running (${run.join(' Alpha, ')} Alpha). It starts when one ends.\n${queuedDev.id} started: long3.sh on the working tree of 1.9.0 (T1, base `), rq.stdout);
      assert.match(rqa.stdout, /queued: 2 owner-test runs are running/);
    });
    await t.test('D9: the release leaves build: running and queued runs stop; the task done stops nothing', async () => {
      const long = (n) => w(`stop${n}.sh`, `sleep 600.${TAG}${n} &\nnohup sleep 601.${TAG}${n} >/dev/null 2>&1 &\n/usr/bin/perl -MPOSIX -e 'fork and exit; POSIX::setsid(); exec "/bin/sleep", "602.${TAG}${n}"'\nsleep 603.${TAG}${n}\n`);
      // the Quick T1 run goes on after jo task done T1
      const q = c.joAsync(['owner-test', 'run', long(21)], { token: TOK.devQuick });
      await c.until('quick running', async () => alive(`603.${TAG}21`).length === 1);
      const done = c.jo(['task', 'done', 'T1', '--paths', 'README.md', '--text', 'x'], { token: TOK.devQuick, url: c.P });
      assert.equal(done.status, 0, done.stderr);
      await sleep(3000);
      const qid = (await c.state()).ownerTests.find((x) => x.agent === 'A13' && x.state === 'running')?.id;
      assert.ok(qid, 'the Quick run still runs after its task is done');
      // a running Normal run and a queued Full one (two places are full: the Quick one and the Normal one)
      const n = c.joAsync(['owner-test', 'run', long(22)], { token: TOK.devNormal });
      await c.until('normal running', async () => alive(`603.${TAG}22`).length === 1);
      const f = c.joAsync(['owner-test', 'run', long(23)], { token: TOK.dev1 });
      await c.until('full queued', async () => (await c.state()).ownerTests.some((x) => x.agent === 'A10' && x.state === 'queued' && !x.copying));
      const fid = (await c.state()).ownerTests.find((x) => x.agent === 'A10' && x.state === 'queued').id;
      // 1.8.0 is dropped by the owner while its run is queued: stopped, no thread line.
      // Retry only when the engine logged a sender-lookup timeout/busy failure under heavy load (1.11.0 L1).
      const logLines = () => { try { return fs.readFileSync(path.join(home, 'engine.log'), 'utf8').split('\n').filter(Boolean); } catch { return []; } };
      let dropped;
      for (const end = Date.now() + 60_000; ;) {
        const before = logLines().length;
        dropped = await c.post(c.P, 'release.drop', { version: '1.8.0', why: 'test' });
        if (dropped.status === 200 || Date.now() >= end) break;
        if (!logLines().slice(before).some((l) => l.endsWith(`release.drop 1.8.0 refused: tokenless sender is ${ORIGIN_LATE_TEST}`))) break;
        await sleep(500);
      }
      assert.equal(dropped.status, 200, JSON.stringify(dropped.body));
      const rf = await f;
      assert.equal(rf.status, 125);
      assert.equal(rf.stdout.trim().split('\n').at(-1), `${fid} stopped: 1.8.0 left build.`);
      const fr = await rec(fid);
      assert.deepEqual([fr.state, fr.why, fr.startedAt], ['stopped', '1.8.0 left build', null]);
      assert.equal((await thread('1.8.0')).some((x) => x.startsWith(`Owner test ${fid} `)), false, 'a queued run: no thread line');
      // 1.10.0 leaves build (to qaqc, as the build commit moves it): its running run stops within 10 s
      const t0 = Date.now();
      assert.equal((await c.post(c.P, 'release.stage', { release: '1.10.0', stage: 'qaqc' })).status, 200);
      const rn = await n;
      const secs = (Date.now() - t0) / 1000;
      console.log(`D9: every process of the Normal run ended ${secs} s after 1.10.0 left build (gate 10 s)`);
      assert.ok(secs <= 12, `${secs} s`);
      assert.equal(rn.status, 125);
      const nid = rn.stdout.match(/^(OT\d+) /m)[1];
      assert.equal(rn.stdout.trim().split('\n').at(-1), `${nid} stopped: 1.10.0 left build.`);
      const head2 = (await rec(nid)).build;
      assert.ok((await thread('1.10.0')).includes(`Owner test ${nid} by developer A14 (T1): stop22.sh on the working tree (base ${head2}) stopped (1.10.0 left build).`));
      await sleep(5000);
      assert.deepEqual(alive(`.${TAG}22`), [], 'no process of the Normal run: background, nohup, setsid');
      // end the Quick run: its release leaves build too
      assert.equal((await c.post(c.P, 'release.stage', { release: '1.9.0', stage: 'knowledge' })).status, 200);
      const rq = await q;
      assert.equal(rq.status, 125);
      assert.equal(rq.stdout.trim().split('\n').at(-1), `${qid} stopped: 1.9.0 left build.`);
      await sleep(5000);
      assert.deepEqual(alive(`.${TAG}21`), []);
    });
  } finally {
    await stop(eng);
    for (const l of alive(TAG)) { try { process.kill(Number(l.trim().split(/\s+/)[0]), 'SIGKILL'); } catch {} }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
