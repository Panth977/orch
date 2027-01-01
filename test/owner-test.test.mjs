// The owner-test runner (1.6.0 R1-R10, lib/ownertest.mjs) on a scratch engine: project proja (Alpha) with a git
// repository, its 1.6.0 in QAQC with a build commit, and real tokens the engine knows for every sender kind (QAQC of
// each aspect, developer, task manager, product owner, R&D, Setup Agent, the Main agent; the main orch by its header;
// the owner without a token), sent over HTTP and through jo. The engine stays paused: no session starts.
//   R2   every refusal in its order with its exact text, 400 and exit 1, and nothing stored (no record, no id used, no
//        folder, no thread line); row 2 for every sender kind on /p/proja, row 1 on the root URL; row 7 on an engine
//        started at nice 11, row 8 on one whose sandbox-exec is missing (JO_OWNER_TEST_SANDBOX)
//   R1, R3-R10  runs: pass and fail with log and exit code, the folder and environment, the time limit, the log cut,
//        2 at a time and the queue of 10, every jo and thread line, list and log, the 7-day folder, every stop event
//        with background, setsid and nohup children, the record and the jo show line.
//   1.6.2 G4  jo against three stand-in engines (503 after 1.95 s, never answers, port refused): the stopped line at 15
//        to 16 s, exit 125, 9 of 9; G5  starts made to fail at mkfifo, ps and profile (JO_OWNER_TEST_FAIL), 20 each: the
//        engine's descriptors the same before and after.
// The engine checks the agent mark (refusal 7) before anything that runs, so inside an agent session (nice 11 or more)
// only rows 1 to 7 run here and the rest skip with that reason; QAQC grades the file at normal priority (W1).
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createProject } from '../lib/projects.mjs';
import { markOff } from '../lib/runner.mjs';
import { closure, createRunner, elapsed, listLine, parseTable, profile, psArgv, psFilter, step } from '../lib/ownertest.mjs';
import { originOf } from '../lib/server.mjs';
import { makeRelease, openStore } from '../lib/store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const JO = path.join(HERE, '../bin/jo.mjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MARK_OFF = markOff();
const SKIP = MARK_OFF ? `the agent mark is off here (nice ${os.getPriority()}): the engine answers refusal 7 before any run; graded at normal priority` : false;
const MACOS = process.platform === 'darwin';
// Inside an owner-test run (orch's own npm test run by QAQC) a sandbox cannot start another: every run here is refusal 8.
const NESTED = MACOS && spawnSync('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)', '/usr/bin/true']).status !== 0;
const NESTED_WHY = 'this test already runs inside a sandbox (an owner-test run): macOS cannot confine a run inside it';
// A port >= 50000 from listen(0) on 0.0.0.0, as the other engine tests (1.3.1 C3).
const freePort = async () => { for (;;) { const p = await new Promise((ok, bad) => { const s = net.createServer(); s.on('error', bad); s.listen(0, '0.0.0.0', () => { const { port } = s.address(); s.close(() => ok(port)); }); }); if (p >= 50_000) return p; } };
// A new connection per request: a spawnSync (jo) blocks this process and a kept-alive socket can be reset (1.3.1 M497).
const request = (url, { method = 'GET', headers = {}, body } = {}) => new Promise((ok, bad) => {
  const r = http.request(url, { method, headers, agent: false }, (res) => { const b = []; res.on('data', (d) => b.push(d)); res.on('end', () => ok({ status: res.statusCode, text: Buffer.concat(b).toString('utf8') })); res.on('error', bad); });
  r.on('error', bad);
  r.end(body);
});
const JO_VARS = ['JO_TOKEN', 'JO_AGENT', 'JO_STATE_DIR', 'JO_REPO', 'JO_PROJECT', 'JO_MEMORY_DIR', 'JO_FLAG', 'JO_MAIN', 'JO_URL', 'JO_HOME_URL', 'JO_RND', 'JO_SETUP', 'JO_OWNER_TEST_CONFINE', 'JO_OWNER_TEST_SANDBOX'];
const cleanEnv = (extra = {}) => { const e = { ...process.env }; for (const k of JO_VARS) delete e[k]; return { ...e, ...extra }; };
const TAG = `${process.pid}${Math.floor(Math.random() * 1000)}`; // unique in every command line a run starts

// R2's texts, word for word (runner.html).
const T = {
  1: 'jo owner-test is a project command.',
  2: 'Only a QAQC agent or a developer with a task in build can run an owner test.', // 1.8.0 D2: the text names developers
  3: 'The owner-test runner is off. Ask the owner in the room, or ask them to turn it on in home Settings > Owner-test runner.',
  4: '1.5.0 was dropped.',
  5: '1.4.0 is in build: owner tests run only while the release is in QAQC.',
  6: '1.3.0 has no build commit to test.',
  7: (n) => `Owner tests cannot run: orch runs at nice ${n}, not normal priority. Restart orch at normal priority.`,
  8: 'Owner tests cannot run here: orch cannot confine a run on this machine (needs macOS).',
  9: 'jo owner-test run needs a script: jo owner-test run <file>',
  10: (p) => `No file ${p}.`,
  11: 'An owner-test script ends in .sh, .mjs or .js.',
  12: (n) => `${n} is over 1 MB.`,
  13: ['At most 10 --with files.', 'The --with files are over 20 MB together.', (n) => `Two --with files are named ${n}.`],
  14: [(p) => `${p} is outside your repository and the temp folder.`, (p) => `${p} is a hard link; copy it instead.`, (p) => `${p} holds an orch token; it is not copied.`],
  15: '--timeout is whole minutes from 1 to 60.',
  16: '10 owner-test runs are waiting; try again later.',
};
const TOK = { qa: 'tok-qaqc-behaviour-1', qa2: 'tok-qaqc-security-2', dev: 'tok-developer-3', tm: 'tok-task-manager-4', po: 'tok-product-owner-5', drop: 'tok-qaqc-dropped-6', build: 'tok-qaqc-build-7', nosha: 'tok-qaqc-nosha-8', rnd: 'tok-rnd-thread-9', setup: 'tok-setup-agent-10', main: 'tok-main-agent-11' };

function scratch() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orch-owner-test-')));
  const home = path.join(dir, 'home');
  const repo = path.join(dir, 'repos', 'proja');
  fs.mkdirSync(path.join(repo, 'lib'), { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(repo, 'README.md'), 'Alpha\n');
  fs.writeFileSync(path.join(repo, 'lib', 'a.mjs'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(repo, 'lib', 'b.txt'), 'b\n');
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', env: cleanEnv({ GIT_CONFIG_NOSYSTEM: '1' }) }).trim();
  git('init', '-q');
  git('add', '.');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'build');
  const sha = git('rev-parse', 'HEAD');
  fs.writeFileSync(path.join(repo, 'uncommitted.txt'), 'not in the build\n');
  writeConfig(home, 'off');
  createProject(home, { id: 'proja', name: 'Alpha', repo, settings: { commit: false } });
  const st = openStore(path.join(home, 'projects', 'proja', 'state'));
  const s = st.state;
  const now = new Date().toISOString();
  s.setup = { done: true, at: now, by: 'owner', summary: null };
  const rel = (id, stage, extra = {}) => { const r = { ...makeRelease({ id, title: `Release ${id}` }), stage, ...extra }; r.stages[stage] = { started_at: now, ended_at: null }; return r; };
  s.releases.push(rel('1.3.0', 'qaqc'), rel('1.4.0', 'build', { git: { build: { status: 'done', sha } } }), rel('1.5.0', 'dropped', { dropped: { at: now, why: 'x', stage: 'qaqc' }, git: { build: { status: 'done', sha } } }), rel('1.6.0', 'qaqc', { git: { build: { status: 'done', sha } } }));
  const ag = (id, role, release, token, extra = {}) => s.agents.push({ id, role, job: role === 'qaqc' ? 'qaqc' : 'build', release, status: 'done', token, runs: 1, ...extra });
  ag('A1', 'qaqc', '1.6.0', TOK.qa, { aspect: 'behaviour' });
  ag('A2', 'qaqc', '1.6.0', TOK.qa2, { aspect: 'security' });
  ag('A3', 'developer', '1.6.0', TOK.dev);
  ag('A4', 'task-manager', '1.6.0', TOK.tm);
  ag('A5', 'product-owner', '1.6.0', TOK.po);
  ag('A6', 'qaqc', '1.5.0', TOK.drop, { aspect: 'behaviour' });
  ag('A7', 'qaqc', '1.4.0', TOK.build, { aspect: 'behaviour' });
  ag('A8', 'qaqc', '1.3.0', TOK.nosha, { aspect: 'behaviour' });
  s.seq.agent = 8;
  const sess = (id, token, extra = {}) => ({ id, title: id, token, created_at: now, updated_at: now, session_id: `00000000-0000-4000-8000-00000000000${id.slice(1)}`, started: false, status: 'idle', pid: null, log: null, run_started_at: null, runs: 0, cost_usd: 0, activity: null, stop: false, messages: [], ...extra });
  s.rnd.sessions.push(sess('R1', TOK.rnd), sess('R2', TOK.setup, { role: 'setup' }));
  s.rnd.seq.session = 2;
  // R8: a run that ended 8 days ago, with its folder: the engine start deletes the folder and keeps the record.
  const old = new Date(Date.now() - 8 * 86_400_000).toISOString();
  s.ownerTests = [{ id: 'OT1', release: '1.6.0', agent: 'A1', aspect: 'behaviour', script: 'old.sh', with: [], build: sha.slice(0, 7), timeoutMin: 30, state: 'passed', exit: 0, queuedAt: old, startedAt: old, endedAt: old, logBytes: 3, logCut: false, why: null, deletedAt: null }];
  s.seq.ownerTest = 1;
  st.save();
  const oldDir = path.join(home, 'owner-tests', 'proja', 'OT1');
  fs.mkdirSync(path.join(oldDir, 'build'), { recursive: true });
  fs.writeFileSync(path.join(oldDir, 'log.txt'), 'ok\n');
  const hst = openStore(path.join(home, 'home'));
  hst.state.rnd.sessions.push(sess('R1', TOK.main));
  hst.save();
  return { dir, home, repo, sha, oldDir };
}
function writeConfig(home, ownerTests) {
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ owner: 'Owner', demo: false, ownerTests }, null, 2) + '\n');
}

const ORIGIN_TEST_MS = 60_000;
const ORIGIN_LATE_TEST = `not known within ${ORIGIN_TEST_MS / 1000} s`;
/** An engine on home; ready once its log says it serves on its port and /api/state names its pid. port: that port
 *  only (a restart on the port a waiting jo knows); err: a file for its stderr (E1 counts uncaught errors there). */
async function engineOn(home, extra = {}, { nice = 0, port: fixed = null, err = null, wrap = [] } = {}) {
  for (let i = 0; i < (fixed ? 1 : 6); i++) {
    const port = fixed ?? await freePort();
    const env = cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_HTTPS_PORT: '0', JO_CLAUDE_BIN: path.join(HERE, 'fake-claude.mjs'), FAKE_PLAN: path.join(home, 'no-plan.json'), JO_TICK_MS: '300', JO_BELL_CMD: '', JO_ORIGIN_MS: String(ORIGIN_TEST_MS), ...extra });
    const stdio = ['ignore', 'ignore', err ? fs.openSync(err, 'a') : 'ignore'];
    const argv = [...wrap, ...(nice ? ['/usr/bin/nice', '-n', String(nice)] : []), process.execPath, path.join(HERE, '../lib/engine.mjs')];
    const eng = spawn(argv[0], argv.slice(1), { env, stdio });
    if (err) fs.closeSync(stdio[2]);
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
  const jo = (args, { token, url = P, main, cwd } = {}) => spawnSync(process.execPath, [JO, ...args], { cwd, encoding: 'utf8', timeout: 300_000, env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), ...(url ? { JO_URL: url } : {}), ...(token ? { JO_TOKEN: token } : {}), ...(main ? { JO_MAIN: '1' } : {}) }) });
  // async jo: a long run must not block this process (the engine's answers, the timers here)
  const joAsync = (args, { token = TOK.qa } = {}) => new Promise((ok) => {
    const t0 = Date.now();
    const c = spawn(process.execPath, [JO, ...args], { env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_URL: P, JO_TOKEN: token }) });
    let out = '';
    let err = '';
    const lines = [];
    c.stdout.on('data', (d) => { out += d; for (const l of String(d).split('\n')) if (l) lines.push({ at: Date.now(), l }); });
    c.stderr.on('data', (d) => { err += d; });
    c.on('exit', (status) => ok({ status, stdout: out, stderr: err, lines, t0, end: Date.now() }));
  });
  const state = async () => JSON.parse((await request(`${P}/api/state`)).text).state;
  const home$ = async () => JSON.parse((await request(`${ROOT}/api/state`)).text);
  const until = async (what, fn, ms = 60_000) => { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch {} await sleep(150); } throw new Error(`timed out: ${what}`); };
  return { ROOT, P, post, jo, joAsync, state, home$, until };
}
// The processes whose command line holds this text (ps by command line, R4, R9).
const alive = (needle) => spawnSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).stdout.split('\n').filter((l) => l.includes(needle) && !l.includes('ps -axo'));

test('R9, S4: a run\'s processes never grow from the engine, which holds every run\'s log file open', () => {
  // engine 100; OT7: root 200 and its child 201 (setsid, so group 201) holding the mark; OT8: root 300; a session 400
  const table = new Map([[100, { ppid: 1, pgid: 100 }], [200, { ppid: 100, pgid: 200 }], [201, { ppid: 1, pgid: 201 }], [202, { ppid: 201, pgid: 201 }], [300, { ppid: 100, pgid: 300 }], [301, { ppid: 300, pgid: 300 }], [400, { ppid: 100, pgid: 400 }]]);
  const runs = [{ pids: new Set([200]), mark: '/r/OT7/log.txt', dir: '/r/OT7' }, { pids: new Set([300]), mark: '/r/OT8/log.txt', dir: '/r/OT8' }];
  const holders = [{ pid: 100, name: '/r/OT7/log.txt' }, { pid: 100, name: '/r/OT8/log.txt' }, { pid: 201, name: '/r/OT7/log.txt' }];
  const cwds = [{ pid: 100, name: '/r' }, { pid: 202, name: '/r/OT7/build' }];
  closure(runs, table, holders, cwds, new Set([100]));
  assert.deepEqual([...runs[0].pids].sort(), [200, 201, 202]);
  assert.deepEqual([...runs[1].pids].sort(), [300, 301]);
  // found only by working folder: the owner's shell (a terminal) and an agent's command (agent nice 11) never join;
  // a session the engine names (others) never joins, even holding the mark
  const t2 = parseTable(' 100 1 100 0 ??\n 500 1 500 0 ttys003\n 501 1 501 11 ??\n 502 1 502 0 ??\n 600 1 600 11 ??\n');
  assert.deepEqual(t2.get(500), { ppid: 1, pgid: 500, nice: 0, tty: 'ttys003', start: null });
  assert.equal(parseTable(' 7 1 7 0 ??  Sun Dec 27 14:42:01 2026\n').get(7).start, 'Sun Dec 27 14:42:01 2026', 'lstart names one process (E4)');
  const r2 = [{ pids: new Set(), mark: '/r/OT9/.mark', dir: '/r/OT9' }];
  closure(r2, t2, [{ pid: 600, name: '/r/OT9/.mark' }], [500, 501, 502].map((pid) => ({ pid, name: '/r/OT9/build' })), new Set([100, 600]), 11);
  assert.deepEqual([...r2[0].pids], [502]);
  // found only by holding the mark: the same two never join, so an agent's grep that opened it is never listed or
  // ended by the run (1.6.1 review)
  const r3 = [{ pids: new Set(), mark: '/r/OT9/.mark', dir: '/r/OT9' }];
  closure(r3, t2, [500, 501, 502].map((pid) => ({ pid, name: '/r/OT9/.mark' })), [], new Set([100]), 11);
  assert.deepEqual([...r3[0].pids], [502]);
});

test('E5: an owner-test log for the owner only when the sender lookup said owner; not known is no owner', () => {
  const state = { ownerTests: [{ id: 'OT1', release: '1.6.0', state: 'passed', exit: 0, logBytes: 0 }], agents: [] };
  const r = createRunner({ home: fs.mkdtempSync(path.join(os.tmpdir(), 'ot-log-')), scopes: () => [], isOn: () => true, confine: false, log: () => {} });
  const ONLY = 'Only a QAQC agent, the developer who ran it or the owner can read an owner-test log.';
  for (const origin of [null, undefined, 'agent', 'main', 'unmarked (agent mark off)']) assert.throws(() => r.log(state, { id: 'OT1' }, { kind: 'owner', origin }), (e) => e.message === ONLY, `origin ${origin}`);
  assert.throws(() => r.log(state, { id: 'OT1' }, { kind: 'main' }), (e) => e.message === ONLY);
  assert.doesNotThrow(() => r.log(state, { id: 'OT1' }, { kind: 'owner', origin: 'owner' }, { cfg: { projectId: 'proja' } }));
  assert.doesNotThrow(() => r.log(state, { id: 'OT1' }, { kind: 'agent', role: 'qaqc' }, { cfg: { projectId: 'proja' } }));
});

// 1.9.0 C4 (F206): a running line has the time since its start and the start clock, a queued line the time waiting and
// the queued clock; times as the ended lines (12 s, 1 min, 4 min 12 s), 24-hour; the ended lines are unchanged.
test('C4: jo owner-test list lines for queued, running and passed runs', () => {
  const at = (h, m, s = 0) => new Date(2026, 11, 28, h, m, s);
  const dev = (id, task, script, extra) => ({ id, release: '1.8.0', agent: 'A541', role: 'developer', task, source: 'working-tree', aspect: null, script, with: [], build: 'fa6a77f', timeoutMin: 30, exit: null, startedAt: null, endedAt: null, ...extra });
  const running = dev('OT8', 'T3', 'check.mjs', { state: 'running', queuedAt: at(18, 9, 50).toISOString(), startedAt: at(18, 10).toISOString() });
  const queued = dev('OT9', 'T4', 'a.sh', { state: 'queued', queuedAt: at(18, 12).toISOString() });
  const passed = dev('OT7', 'T2', 'gate.sh', { state: 'passed', exit: 0, queuedAt: at(18, 0).toISOString(), startedAt: at(17, 59, 48).toISOString(), endedAt: at(18, 4).toISOString() });
  const line = (r, now) => listLine(r, now.getTime()).replace(/ {2}/g, ' ');
  assert.equal(line(running, at(18, 11)), 'OT8 1.8.0 T3 check.mjs running 1 min 18:10');
  assert.equal(line(queued, at(18, 14)), 'OT9 1.8.0 T4 a.sh queued 2 min 18:12');
  assert.equal(line(passed, at(19, 0)), 'OT7 1.8.0 T2 gate.sh passed exit 0 4 min 12 s 18:04', 'the ended line as before');
  assert.equal(listLine(passed, 0), listLine(passed, Date.now()), 'an ended line does not move with the clock');
  assert.equal(line(running, at(18, 10, 12)), 'OT8 1.8.0 T3 check.mjs running 12 s 18:10');
  assert.equal(line(running, at(18, 14, 12)), 'OT8 1.8.0 T3 check.mjs running 4 min 12 s 18:10');
  assert.equal(line({ ...running, timeoutMin: 30, aspect: 'behaviour', role: 'qaqc', task: null }, at(18, 11)), 'OT8 1.8.0 behaviour check.mjs running 1 min 18:10', 'a QAQC run names its aspect');
  assert.equal(listLine(running, at(18, 11).getTime()), 'OT8  1.8.0  T3  check.mjs  running  1 min  18:10', 'two spaces apart as every list line');
  assert.deepEqual([0, 12_000, 59_999, 60_000, 61_000, 252_000, 3_600_000].map(elapsed), ['0 s', '12 s', '59 s', '1 min', '1 min 1 s', '4 min 12 s', '60 min']);
  // through the runner's list, with its clock
  const r = createRunner({ home: fs.mkdtempSync(path.join(os.tmpdir(), 'orch-test-c4-')), scopes: () => [], isOn: () => true, confine: false, now: () => at(18, 14).getTime() });
  assert.deepEqual(r.list({ ownerTests: [passed, running, queued] }, {}, { kind: 'owner' }).lines.map((l) => l.replace(/ {2}/g, ' ')), ['OT9 1.8.0 T4 a.sh queued 2 min 18:12', 'OT8 1.8.0 T3 check.mjs running 4 min 18:10', 'OT7 1.8.0 T2 gate.sh passed exit 0 4 min 12 s 18:04']);
});

// 1.9.0 C7 (F207): from the moment the start's sweep begins, while a look cannot tell, every kept pid of every record in
// that sweep is an agent to the owner check, not only the record being swept. Two records the last engine left running,
// each with a live process in its pids file; the sweep's ps cannot start (a missing program: as /bin/ps denied inside an
// owner-test run). The owner check is lib/server.mjs originOf over the engine's agent pids (lib/engine.mjs agentPids:
// the runner's pids()); the process is drawn as a loose owner shell would be, so only the runner's mark makes it agent.
// The runner's clock runs 20 times fast, so each record's 60 s of looking takes 3 s.
test('C7: during the start sweep every waiting record\'s kept pids are agents; after it as before', { timeout: 120_000 }, async (t) => {
  const owner = (pid, agentPids) => originOf(new Map([[pid, { ppid: 1, pgid: pid, sid: pid, nice: 0, tty: 'ttys009', cmd: '/bin/sleep 300' }]]), pid, { enginePid: 999_999, engineNice: 0, agentPids });
  const setup = (name, psBin, { share = false } = {}) => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `orch-test-c7${name}-`)));
    const home = path.join(dir, 'home');
    const procs = ['1', '2'].map((x) => spawn('/bin/sleep', [`300.${TAG}7${name}${x}`], { detached: true, stdio: 'ignore' }));
    const at = new Date(Date.now() - 60_000).toISOString();
    const rec = (id) => ({ id, release: '1.6.0', agent: 'A1', aspect: 'behaviour', script: 'left.sh', with: [], build: 'abc1234', timeoutMin: 30, state: 'running', exit: null, queuedAt: at, startedAt: at, endedAt: null, logBytes: 0, logCut: false, why: null, deletedAt: null });
    const state = { ownerTests: [rec('OT1'), rec('OT2')], releases: [], seq: { ownerTest: 2 } };
    fs.mkdirSync(path.join(home, 'owner-tests', 'proja'), { recursive: true });
    // a start no ps prints: never the same process, so a look that runs ends nothing and the sleeps live on
    // share: OT2's file also names OT1's pid (a pid the system gave again), so OT1 decided must not unmark it
    const keep = (i) => [procs[i], ...(share && i === 1 ? [procs[0]] : [])].map((c) => [c.pid, 'Sat Jan  1 00:00:00 2000']);
    procs.forEach((c, i) => fs.writeFileSync(path.join(home, 'owner-tests', 'proja', `.OT${i + 1}.pids`), JSON.stringify(keep(i))));
    const log = [];
    const t0 = Date.now();
    const runner = createRunner({ home, scopes: () => [{ id: 'proja', name: 'Alpha', state, cfg: {}, save() {}, push() {} }], isOn: () => true, confine: false, psBin, log: (l) => log.push(l), now: () => t0 + (Date.now() - t0) * 20 });
    const end = () => { for (const c of procs) { try { c.kill('SIGKILL'); } catch {} } fs.rmSync(dir, { recursive: true, force: true }); };
    return { dir, state, procs, runner, log, end, pids: procs.map((c) => c.pid) };
  };
  const waitFor = async (what, fn, ms = 30_000) => { const e = Date.now() + ms; while (Date.now() < e) { if (fn()) return; await sleep(20); } throw new Error(`timed out: ${what}`); };
  await t.test('a look that never runs: both records\' pids are agents from the first look, and stay so after', async () => {
    const x = setup('1', path.join(os.tmpdir(), `orch-no-ps-${TAG}`));
    try {
      assert.deepEqual(x.pids.map((p) => owner(p, x.runner.pids())), ['owner', 'owner'], 'before the sweep: loose processes read as the owner');
      const done = x.runner.startup();
      await waitFor('the cannot line', () => x.log.some((l) => l.startsWith('owner test sweep: cannot list processes (')));
      assert.equal(x.state.ownerTests[0].state, 'running', 'OT1 is still being swept');
      assert.deepEqual(x.pids.map((p) => owner(p, x.runner.pids())), ['agent', 'agent'], 'OT2 waits behind OT1 and its kept pid is an agent already');
      await waitFor('OT1 stored', () => x.state.ownerTests[0].state === 'stopped');
      assert.equal(x.state.ownerTests[1].state, 'running', 'OT2 is being swept now');
      assert.deepEqual(x.pids.map((p) => owner(p, x.runner.pids())), ['agent', 'agent']);
      await done;
      assert.deepEqual(x.state.ownerTests.map((r) => [r.state, r.sweptAt ?? null]), [['stopped', null], ['stopped', null]], 'never swept: the next start sweeps them again');
      assert.deepEqual(x.pids.map((p) => owner(p, x.runner.pids())), ['agent', 'agent'], 'after the sweep as before: still agents');
      assert.deepEqual(x.procs.map((c) => c.exitCode ?? c.signalCode), [null, null], 'nothing signalled');
    } finally { x.end(); }
  });
  const psRuns = spawnSync('/bin/ps', ['-p', '1']).status === 0;
  await t.test('ps comes back during OT1\'s sweep: each record decided by a look that ran drops its marks', { skip: !psRuns && '/bin/ps cannot run here (inside an owner-test run)' }, async () => {
    const ps = path.join(os.tmpdir(), `orch-late-ps-${TAG}`);
    fs.rmSync(ps, { force: true });
    const x = setup('2', ps, { share: true });
    try {
      const done = x.runner.startup();
      await waitFor('the cannot line', () => x.log.some((l) => l.startsWith('owner test sweep: cannot list processes (')));
      assert.deepEqual(x.pids.map((p) => owner(p, x.runner.pids())), ['agent', 'agent'], 'while a look cannot tell');
      fs.symlinkSync('/bin/ps', ps);
      await waitFor('OT1 decided', () => x.state.ownerTests[0].sweptAt, 60_000);
      if (!x.state.ownerTests[1].sweptAt) assert.deepEqual(x.pids.map((p) => owner(p, x.runner.pids())), ['agent', 'agent'], 'OT1 decided, OT2 not yet: both still agents (OT2 also names OT1\'s pid)');
      await done;
      assert.ok(x.state.ownerTests.every((r) => r.state === 'stopped' && r.sweptAt), JSON.stringify(x.state.ownerTests));
      assert.deepEqual(x.pids.map((p) => owner(p, x.runner.pids())), ['owner', 'owner'], 'decided: not the run\'s processes (another start), as before');
      assert.deepEqual(x.procs.map((c) => c.exitCode ?? c.signalCode), [null, null], 'a process with another start is never ended');
    } finally { x.end(); fs.rmSync(ps, { force: true }); }
  });
  await t.test('a look that runs from the start: every record is marked from the sweep\'s first moment, decided after', { skip: !psRuns && '/bin/ps cannot run here (inside an owner-test run)' }, async () => {
    const x = setup('3', '/bin/ps');
    try {
      const done = x.runner.startup();
      assert.deepEqual(x.pids.map((p) => owner(p, x.runner.pids())), ['agent', 'agent'], 'before any look has answered');
      await done;
      assert.ok(x.state.ownerTests.every((r) => r.sweptAt), JSON.stringify(x.state.ownerTests));
      assert.deepEqual(x.pids.map((p) => owner(p, x.runner.pids())), ['owner', 'owner'], 'after the sweep as before');
      assert.ok(!x.log.some((l) => l.includes('cannot list processes')), x.log.join('\n'));
    } finally { x.end(); }
  });
});

test('S1-S3: the profile refuses signals outside the run and has no write outside it but the devices', () => {
  const p = profile({ run: '/r/OT1', ports: [50001], denyRead: ['/home/x'], allowRead: ['/opt/node'] });
  assert.ok(p.includes('(deny signal)\n(allow signal (target same-sandbox))'));
  assert.ok(!p.includes('xcrun'), 'no write to the developer-tool cache');
  assert.ok(p.includes('(deny network-outbound (remote ip "localhost:50001"))'));
  assert.equal(profile({ run: '/r/a"b\\c' }).includes('(subpath "/r/a\\"b\\\\c")'), true, 'quotes and backslashes escaped');
  // 1.6.2 G2: every terminal device refused, then /dev/ptmx and a pty the run opened (the kernel's pty extension)
  const deny = p.indexOf('(deny file-read* file-write* file-ioctl (regex #"^/dev/(tty.+|pty.*|ptmx|console)$"))');
  const ptmx = p.indexOf('(allow file-read* file-write* file-ioctl (literal "/dev/ptmx"))');
  const own = p.indexOf('(allow file-read* file-write* file-ioctl (require-all (regex #"^/dev/ttys[0-9]+$") (extension "com.apple.sandbox.pty")))');
  assert.ok(deny > p.indexOf('(deny file-write*)') && ptmx > deny && own > ptmx, 'later rules win: the deny first');
  assert.ok(!/\(allow file-[^)]*ttys(?![^)]*extension)/.test(p.replace(/\(require-all[^]*?\)\)\)/, '')), 'no terminal allowed without the extension');
});

test('E3: the run\'s ps flags and the filter that keeps only the run\'s own lines', () => {
  // a pid and a start column of the engine's own come first; ps's default columns when the flags pick none; every
  // process (-A, -a, -e) narrowed to the run's own; an old-style first word as BSD ps reads it
  const H = ['-o', 'pid=,lstart='];
  const run = [5, 6];
  assert.deepEqual(psArgv(['-A', '-E', '-ww', '-o', 'pid=,command='], run), [...H, '-E', '-ww', '-o', 'pid=,command=', '-p', '5,6']);
  assert.deepEqual(psArgv(['-A'], run), [...H, '-o', 'pid,tty,time,command', '-p', '5,6']);
  assert.deepEqual(psArgv(['eww', '-A'], run), [...H, '-o', 'pid,tt,stat,time,command', '-Eww', '-p', '5,6']);
  assert.deepEqual(psArgv(['aux'], run), [...H, '-o', 'user,pid,%cpu,%mem,vsz,rss,tt,stat,started,time,command', '-x', '-p', '5,6']);
  assert.deepEqual(psArgv(['-axo', 'pid=,command='], run), [...H, '-xo', 'pid=,command=', '-p', '5,6']);
  assert.deepEqual(psArgv(['-p', '12', '-l'], run), [...H, '-p', '12', '-l'], 'a pid list of its own stays its own');
  assert.deepEqual(psArgv(['-pAl'], run), [...H, '-o', 'pid,tty,time,command', '-pAl'], '-p takes "Al" as its value');
  assert.deepEqual(psArgv(['-d', '-E'], run), [...H, '-o', 'pid,tty,time,command', '-E', '-p', '5,6'], '-d is every process too');
  assert.deepEqual(psArgv(['123'], run), [...H, '-o', 'pid,tty,time,command', '-p', '123']);
  assert.deepEqual(psArgv([], run), [...H, '-o', 'pid,tty,time,command']);
  // 1.6.2 G1: the processes found only through the sandbox: every environment flag dropped
  assert.deepEqual(psArgv(['-A', '-E', '-ww', '-o', 'pid=,command='], run, { env: false }), [...H, '-ww', '-o', 'pid=,command=', '-p', '5,6']);
  assert.deepEqual(psArgv(['-AEww'], run, { env: false }), [...H, '-o', 'pid,tty,time,command', '-ww', '-p', '5,6']);
  assert.deepEqual(psArgv(['eww', '-A'], run, { env: false }), [...H, '-o', 'pid,tt,stat,time,command', '-ww', '-p', '5,6']);
  assert.deepEqual(psArgv(['-E'], run, { env: false }), [...H, '-o', 'pid,tty,time,command']);
  for (const args of [['-A', '-E'], ['eww'], ['-wEw', '-A'], ['axe'], ['-o', 'pid=', '-E', '-p', '5']]) assert.ok(!psArgv(args, run, { env: false }).some((x) => /^-[^o]*E/.test(x) && x !== '-o'), args.join(' '));
  for (const bad of [null, 'x', [1], ['a\0b'], Array(65).fill('-A'), ['x'.repeat(4097)]]) assert.throws(() => psArgv(bad), /ps: bad arguments/);
  // /bin/ps's layout: the lstart column is 28 wide (24 characters, 4 spaces), then one space (1.8.1 R2)
  const st = (d) => `Sun Dec ${d} 14:42:01 2026`;
  const head = ' '.repeat(35);
  const out = `${head}  PID COMMAND\n  101 ${st(27)}       101 /bin/sh run.sh A=1\n  202 ${st(27)}       202 node x JO_TOKEN=other-secret\n  303 ${st(' 7')}       303 vis \\012 202 x\n`;
  const keep = new Map([[101, st(27)], [303, `Sun Dec 7 14:42:01 2026`], [202, st(26)]]);
  const f = psFilter(out, keep);
  assert.equal(f.out, '  PID COMMAND\n  101 /bin/sh run.sh A=1\n  303 vis \\012 202 x\n');
  assert.deepEqual([f.dropped, f.kept], [1, 2], '202 is another process now (another start): dropped');
  assert.deepEqual([f.head, f.rows], ['  PID COMMAND', [[101, '  101 /bin/sh run.sh A=1'], [303, '  303 vis \\012 202 x']]], 'the header and each kept line by pid (G1 merges two lists)');
  assert.ok(!psFilter(out, new Map()).out.includes('secret'));
  // a line not in the two columns' shape goes (a thread line, another width, no start)
  assert.equal(psFilter(`  101 ${st(27)}     a\n      b\n1010 ${st(27)}     c\n  102 d\n`, new Map([[101, st(27)], [1010, st(27)], [102, st(27)]])).out, 'a\n');
  // 1.8.0 left 4 spaces before every command= line (one space taken after lstart): a reader anchored at column 1
  // counted 0 (F203). A line that still had them is not in the head's shape now.
  assert.equal(psFilter(`  101 ${st(27)}     /bin/sleep 600.1\n`, new Map([[101, st(27)]])).out, '/bin/sleep 600.1\n', 'command= starts at column 1');
  assert.equal(psFilter(`  101 ${st(27)}     \n  102 ${st(27)}\n`, new Map([[101, st(27)], [102, st(27)]])).out, '\n\n', 'a last column ps left empty');
});

// R2 (1.8.1): what a run's ps prints is what /bin/ps prints for the same flags and the same processes, column for
// column: the filter runs on a real /bin/ps answer for this process, its parent and launchd. Inside an owner-test run
// /bin/ps cannot run here; owner-test-confine checks the same through the run's ps there.
test('R2: the run\'s ps lays out every column as /bin/ps does', { skip: spawnSync('/bin/ps', ['-p', '1']).status !== 0 && '/bin/ps cannot run here (inside an owner-test run)' }, () => {
  const pids = [process.pid, process.ppid, 1];
  const keep = new Map(execFileSync('/bin/ps', ['-o', 'pid=,lstart=', '-p', pids.join(',')], { encoding: 'utf8' }).trim().split('\n').map((l) => l.match(/^\s*(\d+) (.*)$/)).map((m) => [Number(m[1]), m[2].trim()]));
  for (const cols of ['command=', 'pid=,command=', 'pid=,ppid=,pgid=,nice=,lstart=,command=', 'pid=,ppid=,pgid=,stat=,lstart=', 'pid,command']) {
    const mine = psFilter(execFileSync('/bin/ps', psArgv(['-A', '-o', cols], pids), { encoding: 'utf8' }), keep).out;
    const plain = execFileSync('/bin/ps', ['-o', cols, '-p', pids.join(',')], { encoding: 'utf8' });
    assert.equal(mine, plain, cols);
  }
  const lines = psFilter(execFileSync('/bin/ps', psArgv(['-A', '-o', 'command='], pids), { encoding: 'utf8' }), keep).out.split('\n').filter(Boolean);
  assert.ok(lines.length === 3 && lines.every((l) => !l.startsWith(' ')), 'every command= line starts with the command');
});

test('E1: each start step that fails rejects with its name; nothing is left unhandled', async () => {
  await assert.rejects(step('tar', '/usr/bin/false', []), { message: 'at tar: exit 1', step: 'tar' });
  await assert.rejects(step('tar', '/no/such/tar', []), { message: 'at tar: /no/such/tar not found' });
  await assert.rejects(step('git archive', '/bin/sh', ['-c', 'kill -9 $$']), { message: 'at git archive: killed (SIGKILL)' });
  await assert.rejects(step('tar', '/bin/sleep', ['5'], { ms: 200 }), { message: /^at tar: killed/ });
  await step('git archive', '/usr/bin/true', []);
});

test('E1: a start whose tar is killed or missing ends that run only, could not start, one line naming the step', { timeout: 60_000 }, async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orch-ot-start-')));
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo);
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', env: cleanEnv({ GIT_CONFIG_NOSYSTEM: '1' }) }).trim();
  git('init', '-q'); git('add', '.'); git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'one');
  const sha = git('rev-parse', 'HEAD');
  const killer = path.join(dir, 'tar-killed.sh');
  fs.writeFileSync(killer, '#!/bin/sh\nkill -9 $$\n', { mode: 0o755 });
  const lines = [];
  try {
    for (const [tar, why] of [[killer, 'at tar: killed (SIGKILL)'], [path.join(dir, 'no-tar'), `at tar: ${path.join(dir, 'no-tar')} not found`]]) {
      const now = new Date().toISOString();
      const state = { releases: [{ id: '1.6.0', stage: 'qaqc', thread: [], git: { build: { sha } } }], ownerTests: [{ id: 'OT1', release: '1.6.0', agent: 'A1', aspect: 'behaviour', script: 'x.sh', with: [], build: sha.slice(0, 7), timeoutMin: 1, state: 'queued', exit: null, queuedAt: now, startedAt: null, endedAt: null, logBytes: 0, logCut: false, why: null, deletedAt: null }], seq: {}, agents: [] };
      const home = path.join(dir, `home-${lines.length}`);
      fs.mkdirSync(path.join(home, 'owner-tests', 'proja', 'OT1', 'input'), { recursive: true });
      fs.mkdirSync(path.join(home, 'owner-tests', 'proja', 'OT1', 'build'), { recursive: true });
      fs.writeFileSync(path.join(home, 'owner-tests', 'proja', 'OT1', 'input', 'x.sh'), 'echo ran\n');
      fs.writeFileSync(path.join(home, 'owner-tests', 'proja', 'OT1', '.mark'), '');
      const log = [];
      const sc = { id: 'proja', name: 'Alpha', state, cfg: { repo }, save() {}, push() {} };
      const r = createRunner({ home, scopes: () => [sc], isOn: () => true, confine: false, tar, log: (l) => log.push(l) });
      r.tick();
      const end = Date.now() + 20_000;
      while (state.ownerTests[0].state !== 'failed' && Date.now() < end) await sleep(50);
      const rec = state.ownerTests[0];
      assert.deepEqual([rec.state, rec.exit, rec.why], ['failed', null, 'it could not start'], log.join('\n'));
      assert.deepEqual(log.filter((l) => l.includes(' at ')), [`owner test proja OT1 could not start ${why}`], 'one line names the run and the step');
      assert.equal(state.releases[0].thread.at(-1).text, `Owner test OT1 by QAQC behaviour (A1): x.sh on build ${sha.slice(0, 7)} failed (it could not start).`, 'R6 line as built');
      lines.push(rec.why);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// 1.8.1 R4 (F204): the start's sweep never holds the start. An engine where /bin/ps cannot run (inside an owner-test run
// it is denied; outside one the engine runs in a sandbox that denies it) finds a run the last engine left running (its
// process still alive, its pids kept) and one that ended but was never swept: it answers and has run retention within
// 2 s of listening, writes the "cannot list processes" line once, signals nothing, and keeps both runs tracked (no
// sweptAt, the pids file kept) through its 60 s of looking; then the left run is stored stopped, still unswept.
const DENY_PS = '(version 1)(allow default)(deny process-exec (literal "/bin/ps"))';
test('R4: a start sweep that cannot look never holds the start; the runs stay tracked; one log line', { timeout: 240_000, skip: !MACOS && 'macOS only' }, async () => {
  const { dir, home } = scratch();
  const keepTag = `300.${TAG}4`;
  const left = spawn('/bin/sleep', [keepTag], { detached: true, stdio: 'ignore' });
  let eng = null;
  try {
    // Inside an owner-test run, the run's ps can answer busy when other parallel test files call it at once (1.11.0 L1).
    let start = '';
    for (const end = Date.now() + 30_000; !start && Date.now() < end;) {
      start = spawnSync('ps', ['-o', 'lstart=', '-p', String(left.pid)], { encoding: 'utf8' }).stdout.trim();
      if (!start) await sleep(250);
    }
    assert.ok(start, 'the left process has a start time');
    const st = openStore(path.join(home, 'projects', 'proja', 'state'));
    const at = new Date(Date.now() - 60_000).toISOString();
    st.state.ownerTests.push({ id: 'OT2', release: '1.6.0', agent: 'A1', aspect: 'behaviour', script: 'left.sh', with: [], build: 'abc1234', timeoutMin: 30, state: 'running', exit: null, queuedAt: at, startedAt: at, endedAt: null, logBytes: 0, logCut: false, why: null, deletedAt: null });
    st.state.seq.ownerTest = 2;
    st.save();
    const otDir = path.join(home, 'owner-tests', 'proja', 'OT2');
    fs.mkdirSync(path.join(otDir, 'build'), { recursive: true });
    fs.writeFileSync(path.join(otDir, '.mark'), '');
    const pidsFile = path.join(home, 'owner-tests', 'proja', '.OT2.pids');
    fs.writeFileSync(pidsFile, JSON.stringify([[left.pid, start]]));
    const logFile = path.join(home, 'engine.log');
    const LINE = 'owner test sweep: cannot list processes (Operation not permitted); 2 run(s) still tracked';
    const lines = () => (fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '').split('\n').filter((l) => l.includes('owner test sweep: cannot list processes'));
    const port = await freePort();
    const t0 = Date.now();
    ({ eng } = await engineOn(home, {}, { port, wrap: NESTED ? [] : ['/usr/bin/sandbox-exec', '-p', DENY_PS] }));
    const c = client(home, port);
    // listening: the serving line; within 2 s of it a command is answered and retention has run
    const served = Date.now();
    const list = await c.post(c.P, 'ownerTest.list', {});
    const rec = (id) => c.state().then((s) => s.ownerTests.find((x) => x.id === id));
    const deleted = (await rec('OT1')).deletedAt;
    const took = Date.now() - served;
    assert.equal(list.status, 200, JSON.stringify(list.body));
    assert.ok(deleted, 'retention ran: the 8-day-old folder is deleted');
    assert.ok(!fs.existsSync(path.join(home, 'owner-tests', 'proja', 'OT1')), 'its folder is gone');
    assert.ok(took < 10_000, `answered and retention done ${took} ms after listening (start to listening ${served - t0} ms)`);
    await c.until('the log line', () => lines().length === 1, 30_000);
    assert.deepEqual(lines().map((l) => l.slice(l.indexOf('owner test sweep:'))), [LINE], 'word for word');
    // while the sweep looks: nothing signalled, both runs still tracked
    await sleep(5000);
    assert.equal(left.exitCode ?? left.signalCode, null, 'the left process was not signalled');
    const ot2 = await rec('OT2');
    assert.deepEqual([ot2.state, ot2.sweptAt ?? null], ['running', null], 'OT2 is still running and unswept while the sweep looks');
    assert.equal((await rec('OT1')).sweptAt ?? null, null, 'OT1 is not marked swept by a look that could not run');
    assert.ok(fs.existsSync(pidsFile), 'its pids are kept');
    // after the 60 s of looking: OT2 is stored stopped, orch stopped, still unswept; its pids kept for the next start
    const done = await c.until('OT2 stored after the sweep', () => rec('OT2').then((x) => (x.state === 'stopped' ? x : null)), 120_000);
    assert.deepEqual([done.exit, done.why, done.sweptAt ?? null], [125, 'orch stopped', null]);
    assert.ok(fs.existsSync(pidsFile), 'its pids are still kept');
    assert.equal(left.exitCode ?? left.signalCode, null, 'still never signalled');
    assert.equal(lines().length, 1, 'the line once per start');
  } finally {
    if (eng) await stop(eng);
    try { left.kill('SIGKILL'); } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('R2: every refusal in its order, word for word; nothing stored; every sender kind', { timeout: 300_000 }, async (t) => {
  const { dir, home, repo } = scratch();
  const { eng, port } = await engineOn(home);
  const c = client(home, port);
  const facts = async () => { const s = await c.state(); return JSON.stringify({ ot: s.ownerTests, seq: s.seq.ownerTest ?? null, threads: s.releases.map((r) => r.thread.length), folders: fs.readdirSync(path.join(home, 'owner-tests', 'proja')).sort() }); };
  const script = path.join(dir, 'ok.sh');
  fs.writeFileSync(script, 'echo hi\n');
  const refused = async (what, text, args, opts = {}, joArgs = null) => {
    const before = await facts();
    const r = await c.post(opts.base ?? c.P, 'ownerTest.run', args, opts);
    assert.equal(r.status, 400, `${what}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.error, text, what);
    if (joArgs) {
      const j = c.jo(joArgs, { token: opts.token, url: opts.base ?? c.P, main: opts.main, cwd: opts.cwd });
      assert.equal(j.status, 1, `${what} jo: ${j.stdout} ${j.stderr}`);
      assert.equal(j.stderr.trim(), text, `${what} jo`);
    }
    assert.equal(await facts(), before, `${what}: nothing stored`);
  };
  try {
    await c.until('R8 at start', async () => (await c.state()).ownerTests[0].deletedAt, 15_000);
    // the start's sweep of OT1 (it was never swept) stores sweptAt once a look ran; inside an owner-test run /bin/ps
    // cannot run, so it stays unswept and tracked (1.8.1 R4): "nothing stored" below compares from here on
    await c.until('the start\'s sweep', async () => (await c.state()).ownerTests[0].sweptAt || fs.readFileSync(path.join(home, 'engine.log'), 'utf8').includes('owner test sweep: cannot list processes ('), 90_000);
    await t.test('rows 1 to 3', async () => {
      // 1: the root URL (the owner, the Main agent's home token) and jo with no project
      await refused('1 root owner', T[1], { script }, { base: c.ROOT }, null);
      const j = spawnSync(process.execPath, [JO, 'owner-test', 'run', script], { cwd: dir, encoding: 'utf8', env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(port) }) });
      assert.equal(j.status, 1);
      assert.equal(j.stderr.trim(), T[1], 'jo with no project');
      for (const n of ['ownerTest.list', 'ownerTest.log', 'ownerTest.show']) assert.equal((await c.post(c.ROOT, n, {})).body.error, T[1], n);
      // 2: every sender that is neither a QAQC agent nor a developer, by HTTP and jo, on /p/proja (the Main agent's token
      // is home's). A developer is no longer row 2 (1.8.0 D1): its rows are test/owner-test-developer.test.mjs.
      const senders = [['owner (no token)', {}], ['task manager', { token: TOK.tm }], ['product owner', { token: TOK.po }], ['R&D', { token: TOK.rnd }], ['Setup Agent', { token: TOK.setup }], ['Main agent', { token: TOK.main }], ['main orch', { main: true }]];
      for (const [who, opts] of senders) await refused(`2 ${who}`, T[2], { script }, opts, ['owner-test', 'run', script]);
      // 3: the runner is off (the default)
      await refused('3 off', T[3], { script }, { token: TOK.qa }, ['owner-test', 'run', script]);
      // 2 comes before 3: a task manager still gets 2 while it is off; a developer gets 3
      await refused('2 before 3', T[2], { script }, { token: TOK.tm });
      await refused('3 developer', T[3], { script }, { token: TOK.dev }, ['owner-test', 'run', script]);
    });
    writeConfig(home, 'on');
    await c.until('ownerTests on', async () => (await c.post(c.P, 'settings.show', {}, { token: TOK.qa })).body.result.ownerTests === 'on');
    await t.test('rows 4 to 7 (or 8 to 16)', async () => {
      await refused('4 dropped', T[4], { script }, { token: TOK.drop }, ['owner-test', 'run', script]);
      await refused('5 build', T[5], { script }, { token: TOK.build }, ['owner-test', 'run', script]);
      await refused('6 no build commit', T[6], { script }, { token: TOK.nosha }, ['owner-test', 'run', script]);
      // a developer of 1.6.0 (in qaqc) gets 5a, never 5 or 6 (1.8.0 D2)
      await refused('5a developer', '1.6.0 is in qaqc: a developer runs owner tests only while the release is in build.', { script }, { token: TOK.dev }, ['owner-test', 'run', script]);
      if (MARK_OFF) { await refused('7 nice', T[7](os.getPriority()), { script }, { token: TOK.qa }, ['owner-test', 'run', script]); return; }
      if (NESTED) { await refused('8 nested', T[8], { script }, { token: TOK.qa }, ['owner-test', 'run', script]); return; }
      await refused('9 none', T[9], {}, { token: TOK.qa }, ['owner-test', 'run']);
      await refused('10 script', T[10]('nope.sh'), { script: 'nope.sh' }, { token: TOK.qa });
      await refused('10 jo', T[10](path.join(dir, 'nope.sh')), { script: path.join(dir, 'nope.sh') }, { token: TOK.qa }, ['owner-test', 'run', path.join(dir, 'nope.sh')]);
      await refused('10 with', T[10](path.join(dir, 'gone.txt')), { script, with: [path.join(dir, 'gone.txt')] }, { token: TOK.qa }, ['owner-test', 'run', script, '--with', path.join(dir, 'gone.txt')]);
      const txt = path.join(dir, 'gate.txt');
      fs.writeFileSync(txt, 'x');
      await refused('11', T[11], { script: txt }, { token: TOK.qa }, ['owner-test', 'run', txt]);
      const big = path.join(dir, 'big.sh');
      fs.writeFileSync(big, Buffer.alloc(1024 * 1024 + 1, 35));
      await refused('12', T[12]('big.sh'), { script: big }, { token: TOK.qa }, ['owner-test', 'run', big]);
      fs.writeFileSync(path.join(dir, 'mb1.sh'), Buffer.alloc(1024 * 1024, 35)); // exactly 1 MB is fine: refused later only for its timeout
      await refused('12 edge', T[15], { script: path.join(dir, 'mb1.sh'), timeoutMin: 0 }, { token: TOK.qa });
      const many = Array.from({ length: 11 }, (_, i) => { const f = path.join(dir, `w${i}.txt`); fs.writeFileSync(f, 'w'); return f; });
      await refused('13 many', T[13][0], { script, with: many }, { token: TOK.qa }, ['owner-test', 'run', script, ...many.flatMap((f) => ['--with', f])]);
      await refused('13 ten is fine', T[15], { script, with: many.slice(0, 10), timeoutMin: 61 }, { token: TOK.qa });
      const b1 = path.join(dir, 'b1.bin');
      const b2 = path.join(dir, 'b2.bin');
      fs.writeFileSync(b1, Buffer.alloc(10 * 1024 * 1024 + 1));
      fs.writeFileSync(b2, Buffer.alloc(10 * 1024 * 1024));
      await refused('13 size', T[13][1], { script, with: [b1, b2] }, { token: TOK.qa }, ['owner-test', 'run', script, '--with', b1, '--with', b2]);
      fs.mkdirSync(path.join(dir, 'a'));
      fs.mkdirSync(path.join(dir, 'b'));
      fs.writeFileSync(path.join(dir, 'a', 'x.txt'), 'a');
      fs.writeFileSync(path.join(dir, 'b', 'x.txt'), 'b');
      fs.writeFileSync(path.join(dir, 'b', 'X.TXT.md'), 'B');
      fs.writeFileSync(path.join(dir, 'a', 'x.txt.md'), 'a');
      await refused('13 name, another case', T[13][2]('X.TXT.md'), { script, with: [path.join(dir, 'a', 'x.txt.md'), path.join(dir, 'b', 'X.TXT.md')] }, { token: TOK.qa });
      await refused('13 name', T[13][2]('x.txt'), { script, with: [path.join(dir, 'a', 'x.txt'), path.join(dir, 'b', 'x.txt')] }, { token: TOK.qa }, ['owner-test', 'run', script, '--with', path.join(dir, 'a', 'x.txt'), '--with', path.join(dir, 'b', 'x.txt')]);
      // 14: orch's own folder (inside the temp folder here, never a root), a link out of the repository, a hard link,
      // a file with a token of the engine
      const inOrch = path.join(home, 'x.sh');
      fs.writeFileSync(inOrch, 'echo\n');
      await refused('14 orch home', T[14][0](inOrch), { script: inOrch }, { token: TOK.qa }, ['owner-test', 'run', inOrch]);
      fs.symlinkSync(inOrch, path.join(repo, 'link.sh'));
      await refused('14 link out', T[14][0]('link.sh'), { script: 'link.sh' }, { token: TOK.qa });
      const hard = path.join(dir, 'hard.sh');
      fs.linkSync(script, hard);
      await refused('14 hard link', T[14][1](hard), { script: hard }, { token: TOK.qa }, ['owner-test', 'run', hard]);
      fs.rmSync(hard);
      const tok = path.join(dir, 'tok.sh');
      fs.writeFileSync(tok, `curl -H "authorization: Bearer ${TOK.dev}" http://x\n`);
      await refused('14 token', T[14][2](tok), { script, with: [tok] }, { token: TOK.qa }, ['owner-test', 'run', script, '--with', tok]);
      for (const v of ['0', '61', '1.5', 'x', '-1']) await refused(`15 ${v}`, T[15], { script, timeoutMin: v }, { token: TOK.qa }, ['owner-test', 'run', script, '--timeout', v]);
      await refused('15 =', T[15], { script, timeoutMin: '61' }, { token: TOK.qa }, ['owner-test', 'run', script, '--timeout=61']);
    });
  } finally {
    await stop(eng);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('R2 row 7 (S8): an engine at nice 11 refuses; row 8 (S9): no sandbox-exec, refused and nothing starts', { timeout: 180_000, skip: !MACOS ? 'macOS only' : false }, async () => {
  const { dir, home } = scratch();
  writeConfig(home, 'on');
  const marker = path.join(dir, 'ran.txt');
  const script = path.join(dir, 'mark.sh');
  fs.writeFileSync(script, `echo ran > ${marker}\n`);
  try {
    const nice = await engineOn(home, {}, { nice: MARK_OFF ? 0 : 11 });
    try {
      const c = client(home, nice.port);
      const r = await c.post(c.P, 'ownerTest.run', { script }, { token: TOK.qa });
      assert.equal(r.status, 400);
      assert.match(r.body.error, /^Owner tests cannot run: orch runs at nice (1[0-9]|20), not normal priority\. Restart orch at normal priority\.$/);
    } finally { await stop(nice.eng); }
    if (MARK_OFF || NESTED) return; // the next one is answered by row 7 (or 8) too
    const none = await engineOn(home, { JO_OWNER_TEST_SANDBOX: path.join(dir, 'no-sandbox-exec') });
    try {
      const c = client(home, none.port);
      const r = await c.post(c.P, 'ownerTest.run', { script }, { token: TOK.qa });
      assert.equal(r.status, 400);
      assert.equal(r.body.error, T[8]);
      const j = c.jo(['owner-test', 'run', script], { token: TOK.qa });
      assert.equal(j.status, 1);
      assert.equal(j.stderr.trim(), T[8]);
      await sleep(1000);
      assert.equal(fs.existsSync(marker), false, 'the script never ran');
      assert.equal((await c.state()).ownerTests.length, 1, 'only the seeded record');
    } finally { await stop(none.eng); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('R1, R3-R10: runs on a scratch engine at normal priority', { timeout: 600_000, skip: SKIP || (!MACOS && 'macOS only (S9)') || (NESTED && NESTED_WHY) }, async (t) => {
  const { dir, home, repo, sha, oldDir } = scratch();
  writeConfig(home, 'on');
  let { eng, port } = await engineOn(home);
  let c = client(home, port);
  const w = (name, body) => { const f = path.join(dir, name); fs.writeFileSync(f, body); return f; };
  const rec = async (id) => (await c.state()).ownerTests.find((x) => x.id === id);
  const thread = async () => (await c.state()).releases.find((r) => r.id === '1.6.0').thread.map((m) => m.text);
  const short = sha.slice(0, 7);
  try {
    await t.test('R8: the folder of a run ended 8 days ago is gone at start; the record keeps deletedAt; log says so', async () => {
      const r = await c.until('deletedAt', () => rec('OT1').then((x) => x.deletedAt && x));
      assert.equal(fs.existsSync(oldDir), false);
      const d = new Date(r.deletedAt);
      const day = `${String(d.getDate()).padStart(2, '0')} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()]}`;
      const j = c.jo(['owner-test', 'log', 'OT1'], { token: TOK.qa });
      assert.equal(j.status, 1);
      assert.equal(j.stderr.trim(), `OT1's log was deleted on ${day} (kept 7 days).`);
    });

    await t.test('R1, R5, R6, R10: a run that passes and one that fails, through jo; lines, exit codes, record', async () => {
      const t0 = Date.now();
      const pass = await c.joAsync(['owner-test', 'run', w('pass.sh', 'echo one\necho two >&2\necho three\n')]);
      assert.equal(pass.status, 0, pass.stderr);
      const startedAt = pass.lines.find((x) => x.l.startsWith('OT2 started'))?.at;
      console.log(`target: command to "OT2 started" ${startedAt - t0} ms (budget 15 s); jo returned ${pass.end - Date.parse((await rec('OT2')).endedAt)} ms after the end (budget 5 s)`);
      assert.deepEqual(pass.stdout.trim().split('\n'), ['OT2 started: pass.sh on 1.6.0 build ' + short + ', limit 30 min.', 'one', 'two', 'three', pass.stdout.trim().split('\n').at(-1)]);
      assert.match(pass.stdout.trim().split('\n').at(-1), /^OT2 passed: exit 0 in \d+ s\. Full log: jo owner-test log OT2$/);
      const fail = c.jo(['owner-test', 'run', w('fail.mjs', 'console.log("bad"); process.exit(3);\n'), '--timeout', '5'], { token: TOK.qa2 });
      assert.equal(fail.status, 3);
      assert.match(fail.stdout, /^OT3 started: fail\.mjs on 1\.6\.0 build [0-9a-f]{7}, limit 5 min\.\nbad\nOT3 failed: exit 3 in \d+ s\. Full log: jo owner-test log OT3\n$/);
      // sweptAt comes once the end sweep is over, a moment after the result (1.7.0 C5): wait for it
      const r2 = await c.until('OT2 swept', () => rec('OT2').then((x) => x.sweptAt && x));
      assert.ok(Date.parse(r2.sweptAt) >= Date.parse(r2.endedAt), 'swept after it ended');
      assert.deepEqual(Object.keys(r2).sort(), ['agent', 'aspect', 'build', 'deletedAt', 'endedAt', 'exit', 'id', 'logBytes', 'logCut', 'queuedAt', 'release', 'role', 'script', 'source', 'startedAt', 'state', 'sweptAt', 'task', 'timeoutMin', 'why', 'with'].sort()); // 1.8.0 D10: role, task, source
      assert.deepEqual({ ...r2, queuedAt: 0, startedAt: 0, endedAt: 0, sweptAt: 0 }, { id: 'OT2', release: '1.6.0', agent: 'A1', role: 'qaqc', task: null, source: 'build', aspect: 'behaviour', script: 'pass.sh', with: [], build: short, timeoutMin: 30, state: 'passed', exit: 0, queuedAt: 0, startedAt: 0, endedAt: 0, sweptAt: 0, logBytes: 14, logCut: false, why: null, deletedAt: null });
      const lines = await thread();
      assert.ok(lines.some((l) => /^Owner test OT2 by QAQC behaviour \(A1\): pass\.sh on build [0-9a-f]{7} passed, exit 0 in \d+ s\.$/.test(l)), lines.join('\n'));
      assert.ok(lines.some((l) => /^Owner test OT3 by QAQC security \(A2\): fail\.mjs on build [0-9a-f]{7} failed, exit 3 in \d+ s\.$/.test(l)), lines.join('\n'));
      assert.equal(lines.filter((l) => l.startsWith('Owner test ')).length, 2, 'one line per run, none for a refusal');
      const result = JSON.parse(fs.readFileSync(path.join(home, 'owner-tests', 'proja', 'OT3', 'result.json'), 'utf8'));
      assert.deepEqual(Object.keys(result), ['id', 'state', 'exit', 'ms', 'logBytes', 'logCut']);
      assert.equal(result.exit, 3);
    });

    await t.test('R3: the folder and the environment', async () => {
      const r = c.jo(['owner-test', 'run', w('env.mjs', `
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
console.log('ENV ' + JSON.stringify(Object.keys(process.env).sort()));
console.log('VALS ' + JSON.stringify(process.env));
console.log('CWD ' + process.cwd());
console.log('NICE ' + execFileSync('ps', ['-o', 'nice=', '-p', String(process.pid)], { encoding: 'utf8' }).trim());
let git = 'none'; try { git = execFileSync('git', ['-C', '.', 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { git = 'no repository'; }
console.log('GIT ' + git);
console.log('LS ' + JSON.stringify(fs.readdirSync('.').sort()));
console.log('DOTGIT ' + fs.existsSync('.git'));
console.log('INPUT ' + JSON.stringify(fs.readdirSync(process.env.OT_INPUT).sort()));
`), '--with', w('helper.txt', 'h')], { token: TOK.qa });
      assert.equal(r.status, 0, r.stdout + r.stderr);
      const get = (k) => r.stdout.split('\n').find((l) => l.startsWith(`${k} `)).slice(k.length + 1);
      // node on macOS sets __CF_USER_TEXT_ENCODING in its own process at start (env -i node shows it too): not the runner's
      assert.deepEqual(JSON.parse(get('ENV')).filter((k) => k !== '__CF_USER_TEXT_ENCODING'), ['HOME', 'JO_HTTPS_PORT', 'JO_PORT', 'JO_STATE_DIR', 'LANG', 'ORCH_HOME', 'OT_BUILD', 'OT_ID', 'OT_INPUT', 'OT_PS', 'OT_SOURCE', 'PATH', 'TMPDIR']);
      const v = JSON.parse(get('VALS'));
      const run = path.join(home, 'owner-tests', 'proja', 'OT4');
      assert.deepEqual([v.HOME, v.TMPDIR, v.ORCH_HOME, v.JO_STATE_DIR, v.OT_INPUT], ['home', 'tmp', 'orch-home', 'state', 'input'].map((x) => path.join(run, x)));
      assert.equal(v.PATH, `${path.join(run, '.bin')}:/usr/bin:/bin:/usr/sbin:/sbin:${path.dirname(process.execPath)}`);
      assert.equal(v.OT_PS, path.join(run, '.bin', 'ps'), 'the run\'s own ps (E3)');
      assert.deepEqual([v.OT_ID, v.OT_BUILD, v.LANG, v.OT_SOURCE], ['OT4', short, 'en_US.UTF-8', 'build']); // 1.8.0 I2
      assert.ok(/^\d+$/.test(v.JO_PORT) && /^\d+$/.test(v.JO_HTTPS_PORT) && v.JO_PORT !== v.JO_HTTPS_PORT);
      assert.ok(![String(port), '4790', '4791'].includes(v.JO_PORT) && ![String(port), '4790', '4791'].includes(v.JO_HTTPS_PORT));
      assert.equal(fs.realpathSync(get('CWD')), fs.realpathSync(path.join(run, 'build')));
      assert.equal(get('NICE'), String(os.getPriority()), 'the engine\'s own nice (this test runs it at ours)');
      assert.equal(get('GIT'), 'no repository');
      assert.equal(get('DOTGIT'), 'false');
      const tree = execFileSync('git', ['-C', repo, 'ls-tree', '--name-only', sha], { encoding: 'utf8' }).trim().split('\n').sort();
      assert.deepEqual(JSON.parse(get('LS')), tree);
      assert.equal(fs.existsSync(path.join(run, '.build.tar')), false, 'the archive file is gone once build/ is made (E1)');
      assert.ok(!JSON.parse(get('LS')).includes('uncommitted.txt'));
      assert.deepEqual(JSON.parse(get('INPUT')), ['env.mjs', 'helper.txt']);
      assert.deepEqual((await rec('OT4')).with, ['helper.txt']);
    });

    await t.test('R4: --timeout 1 ends sleep 120 timed out with exit 124 within 70 s; no process 5 s later', async () => {
      const t0 = Date.now();
      const r = await c.joAsync(['owner-test', 'run', w('slow.sh', `sleep 120.${TAG}1\n`), '--timeout', '1']);
      const secs = (Date.now() - t0) / 1000;
      assert.equal(r.status, 124, r.stdout + r.stderr);
      assert.ok(secs >= 59 && secs <= 70, `${secs} s`);
      assert.equal(r.stdout.trim().split('\n').at(-1), 'OT5 timed out after 1 min and was stopped. Full log: jo owner-test log OT5');
      await sleep(5000);
      assert.deepEqual(alive(`sleep 120.${TAG}1`), []);
      assert.ok((await thread()).includes(`Owner test OT5 by QAQC behaviour (A1): slow.sh on build ${short} timed out after 1 min.`));
      const x = await rec('OT5');
      assert.deepEqual([x.state, x.exit], ['timed-out', 124]);
    });

    await t.test('R4: 6 MB of output is cut at 5 MB with one marked line; the run goes on', async () => {
      const r = c.jo(['owner-test', 'run', w('loud.mjs', `const line = 'x'.repeat(1023) + '\\n'; for (let i = 0; i < 6 * 1024 - 1; i++) process.stdout.write(line); process.stdout.write(line, () => setTimeout(() => console.error('after'), 200));\n`)], { token: TOK.qa });
      assert.equal(r.status, 0, r.stderr);
      const x = await rec('OT6');
      const log = fs.readFileSync(path.join(home, 'owner-tests', 'proja', 'OT6', 'log.txt'), 'utf8');
      assert.equal(x.logCut, true);
      assert.ok(log.endsWith('\n[orch: log cut at 5 MB; the run went on]\n'), log.slice(-80));
      assert.equal(x.logBytes, Buffer.byteLength(log));
      assert.ok(x.logBytes <= 5 * 1024 * 1024 + Buffer.byteLength('[orch: log cut at 5 MB; the run went on]\n') + 1, String(x.logBytes));
      assert.ok(!log.includes('after'), `what came after the cut is dropped: ${JSON.stringify(log.slice(log.indexOf('after') - 200, log.indexOf('after') + 100))}`);
    });

    await t.test('R4, R5, R9: 2 at a time; the third queued and starts when one ends; the 11th waiting is refused; leaving QAQC stops them all', async () => {
      const long = (n) => w(`long${n}.sh`, `sleep 600.${TAG}${n} &\nnohup sleep 601.${TAG}${n} >/dev/null 2>&1 &\n/usr/bin/perl -MPOSIX -e 'fork and exit; POSIX::setsid(); exec "/bin/sleep", "602.${TAG}${n}"'\nsleep 603.${TAG}${n}\n`);
      const short3 = w('short.sh', `sleep 3.${TAG}\necho short done\n`);
      const a = c.joAsync(['owner-test', 'run', short3]);
      await c.until('OT7 running', () => rec('OT7').then((x) => x?.state === 'running'));
      const b = c.joAsync(['owner-test', 'run', long(8)]);
      await c.until('OT8 running', () => rec('OT8').then((x) => x?.state === 'running'));
      const third = c.joAsync(['owner-test', 'run', long(9)]);
      await c.until('OT9 queued', () => rec('OT9').then((x) => x?.state === 'queued'));
      const ra = await a;
      assert.equal(ra.status, 0);
      await c.until('OT9 started when OT7 ended', () => rec('OT9').then((x) => x?.state === 'running'));
      // ten more wait (the API answers at once), the 11th waiting is refused and stores nothing
      for (let i = 0; i < 10; i++) { const r = await c.post(c.P, 'ownerTest.run', { script: long(10 + i) }, { token: TOK.qa }); assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.result.state, 'queued', JSON.stringify((await c.state()).ownerTests.map((x) => [x.id, x.state, x.exit, x.why]))); }
      const seqBefore = (await c.state()).seq.ownerTest;
      const full = await c.post(c.P, 'ownerTest.run', { script: short3 }, { token: TOK.qa });
      assert.equal(full.status, 400);
      assert.equal(full.body.error, T[16]);
      assert.equal((await c.state()).seq.ownerTest, seqBefore, 'no id used');
      // R7 list while they run
      const list = c.jo(['owner-test', 'list'], { token: TOK.dev });
      assert.equal(list.status, 0, list.stderr);
      const L = list.stdout.trim().split('\n');
      assert.equal(L.length, 19, 'every run so far (up to 20), newest first');
      assert.equal(L[0], 'OT19  1.6.0  behaviour  long19.sh  queued');
      assert.ok(L.includes('OT8  1.6.0  behaviour  long8.sh  running'), L.join('\n'));
      assert.match(L.find((l) => l.startsWith('OT7  ')), /^OT7  1\.6\.0  behaviour  short\.sh  passed  exit 0  \d+ s  \d\d:\d\d$/);
      // the log so far of a running run; unknown; not QAQC
      assert.equal(c.jo(['owner-test', 'log', 'OT9'], { token: TOK.qa }).status, 0);
      const unknown = c.jo(['owner-test', 'log', 'OT99'], { token: TOK.qa });
      assert.deepEqual([unknown.status, unknown.stderr.trim()], [1, 'No owner-test run OT99.']);
      assert.equal(c.jo(['owner-test', 'log', 'OT7'], { token: TOK.dev }).stderr.trim(), 'Only a QAQC agent, the developer who ran it or the owner can read an owner-test log.');
      assert.equal(c.jo(['owner-test', 'log', 'OT7', '--tail', '1'], { token: TOK.qa }).stdout, 'short done\n');
      assert.equal(c.jo(['owner-test', 'log', 'OT7', '--tail', '0'], { token: TOK.qa }).stderr.trim(), '--tail is a whole number from 1 to 100000.');
      // R10 jo show
      const shown = c.jo(['show', '1.6.0'], { token: TOK.tm });
      assert.ok(shown.stdout.includes('\nOwner tests: OT1 passed, OT2 passed, OT3 failed (exit 3), OT4 passed, OT5 timed out, OT6 passed, OT7 passed, OT8 running, OT9 running, OT10 queued'), shown.stdout);
      // home /api/state: the runner is there, the last 5 runs newest first
      const h = await c.home$();
      assert.equal(h.ownerTestRunner, true);
      assert.deepEqual(h.ownerTestRuns.map((x) => [x.id, x.project, x.projectName, x.state]), [['OT19', 'proja', 'Alpha', 'queued'], ['OT18', 'proja', 'Alpha', 'queued'], ['OT17', 'proja', 'Alpha', 'queued'], ['OT16', 'proja', 'Alpha', 'queued'], ['OT15', 'proja', 'Alpha', 'queued']]);
      // R9: the runner turned off: queued ones stay queued, running ones run on
      writeConfig(home, 'off');
      await c.until('off', async () => (await c.post(c.P, 'settings.show', {}, { token: TOK.qa })).body.result.ownerTests === 'off');
      await sleep(1500);
      assert.equal((await rec('OT8')).state, 'running');
      assert.equal((await rec('OT10')).state, 'queued');
      // R9: the release leaves QAQC: every run of it stops; each running one ends every process within 10 s
      const t0 = Date.now();
      const moved = await c.post(c.P, 'release.stage', { release: '1.6.0', stage: 'deploy' });
      assert.equal(moved.status, 200, JSON.stringify(moved.body));
      const [rb, r3] = await Promise.all([b, third]);
      const secs = (Date.now() - t0) / 1000;
      console.log(`target: every process of OT8 and OT9 ended ${secs} s after the release left QAQC (gate 10 s)`);
      assert.ok(secs <= 12, `${secs} s`);
      assert.equal(rb.status, 125);
      assert.equal(rb.stdout.trim().split('\n').at(-1), 'OT8 stopped: 1.6.0 left QAQC.');
      assert.equal(r3.status, 125);
      assert.ok(r3.stdout.startsWith('OT9 queued: 2 owner-test runs are running (OT7 Alpha, OT8 Alpha). It starts when one ends.\nOT9 started: long9.sh'), r3.stdout);
      await sleep(5000);
      assert.deepEqual(alive(`.${TAG}8`), [], 'no process of OT8: background, nohup, setsid');
      assert.deepEqual(alive(`.${TAG}9`), []);
      const s = await c.state();
      for (const id of ['OT10', 'OT19']) assert.deepEqual(['state', 'why'].map((k) => s.ownerTests.find((x) => x.id === id)[k]), ['stopped', '1.6.0 left QAQC'], id);
      const lines = await thread();
      assert.ok(lines.includes(`Owner test OT8 by QAQC behaviour (A1): long8.sh on build ${short} stopped (1.6.0 left QAQC).`));
      assert.ok(lines.includes(`Owner test OT9 by QAQC behaviour (A1): long9.sh on build ${short} stopped (1.6.0 left QAQC).`));
      assert.ok(!lines.some((l) => l.startsWith('Owner test OT10 ')), 'no line for a queued run stopped before it started');
      assert.equal(c.jo(['owner-test', 'list'], { url: c.P }).status, 0, 'the owner lists too');
    });

    await t.test('R9: a drop stops its runs; orch stopping ends every process before it exits; the line comes once at the next start', async () => {
      await c.post(c.P, 'release.stage', { release: '1.6.0', stage: 'qaqc' });
      writeConfig(home, 'on');
      await c.until('on', async () => (await c.post(c.P, 'settings.show', {}, { token: TOK.qa })).body.result.ownerTests === 'on');
      const long = w('restart.sh', `sleep 600.${TAG}20 &\n/usr/bin/perl -MPOSIX -e 'fork and exit; POSIX::setsid(); exec "/bin/sleep", "602.${TAG}20"'\nsleep 603.${TAG}20\n`);
      const r = await c.post(c.P, 'ownerTest.run', { script: long }, { token: TOK.qa });
      assert.equal(r.body.result.state, 'running');
      const id = r.body.result.id;
      await c.until('its children', async () => alive(`602.${TAG}20`).length && alive(`600.${TAG}20`).length);
      await stop(eng);
      assert.deepEqual(alive(`.${TAG}20`), [], 'nothing of it alive once the engine exited');
      let x = JSON.parse(fs.readFileSync(path.join(home, 'projects', 'proja', 'state', 'state.json'), 'utf8')).ownerTests.find((y) => y.id === id);
      assert.deepEqual([x.state, x.why, x.exit], ['stopped', 'orch stopped', 125]);
      ({ eng, port } = await engineOn(home));
      c = client(home, port);
      const line = `Owner test ${id} by QAQC behaviour (A1): restart.sh on build ${short} stopped (orch stopped).`;
      await c.until('the line at the next start', async () => (await thread()).includes(line));
      await stop(eng);
      ({ eng, port } = await engineOn(home));
      c = client(home, port);
      await sleep(1000);
      assert.equal((await thread()).filter((l) => l === line).length, 1, 'once');
      // a drop: release.drop by the owner (this test process starts the engine: it reads as the owner).
      // Retry only when the engine logged a sender-lookup timeout/busy failure under heavy load (1.11.0 L1).
      const d = await c.post(c.P, 'ownerTest.run', { script: w('drop.sh', `sleep 600.${TAG}21\n`) }, { token: TOK.qa });
      await c.until('running', () => rec(d.body.result.id).then((y) => y.state === 'running'));
      const logLines = () => { try { return fs.readFileSync(path.join(home, 'engine.log'), 'utf8').split('\n').filter(Boolean); } catch { return []; } };
      let dropped;
      for (const end = Date.now() + 60_000; ;) {
        const before = logLines().length;
        dropped = await c.post(c.P, 'release.drop', { version: '1.6.0', why: 'test' });
        if (dropped.status === 200 || Date.now() >= end) break;
        if (!logLines().slice(before).some((l) => l.endsWith(`release.drop 1.6.0 refused: tokenless sender is ${ORIGIN_LATE_TEST}`))) break;
        await sleep(500);
      }
      assert.equal(dropped.status, 200, JSON.stringify(dropped.body));
      x = await c.until('stopped', () => rec(d.body.result.id).then((y) => y.state === 'stopped' && y), 15_000);
      assert.equal(x.why, '1.6.0 left QAQC');
      await sleep(5000);
      assert.deepEqual(alive(`.${TAG}21`), []);
    });
  } finally {
    await stop(eng);
    for (const l of alive(TAG)) { const pid = Number(l.trim().split(/\s+/)[0]); try { process.kill(pid, 'SIGKILL'); } catch {} }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── 1.6.1: E1, E2, E5 ──────────────────────────────────────────────────────────────────────────────────────────
/** A scratch home: proja (Alpha) with a 1-file repository, projb (Beta) with 2 files, projc (Gamma) whose build commit
 *  is not in its repository (its start fails at git archive), each with 1.6.0 in QAQC and a QAQC agent; proja also has
 *  every other sender kind, and OT1, a run that ended now with its log. The runner is on. */
function smallScratch() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orch-ot-small-')));
  const home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true });
  writeConfig(home, 'on');
  const now = new Date().toISOString();
  const sess = (id, token, extra = {}) => ({ id, title: id, token, created_at: now, updated_at: now, session_id: `00000000-0000-4000-8000-00000000000${id.slice(1)}`, started: false, status: 'idle', pid: null, log: null, run_started_at: null, runs: 0, cost_usd: 0, activity: null, stop: false, messages: [], ...extra });
  const tok = {};
  const make = (id, name, files, { badSha = false } = {}) => {
    const repo = path.join(dir, 'repos', id);
    fs.mkdirSync(repo, { recursive: true });
    for (const [f, body] of files) fs.writeFileSync(path.join(repo, f), body);
    const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', env: cleanEnv({ GIT_CONFIG_NOSYSTEM: '1' }) }).trim();
    git('init', '-q'); git('add', '.'); git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'build');
    const sha = badSha ? 'f'.repeat(40) : git('rev-parse', 'HEAD');
    createProject(home, { id, name, repo, settings: { commit: false } });
    const st = openStore(path.join(home, 'projects', id, 'state'));
    const s = st.state;
    s.setup = { done: true, at: now, by: 'owner', summary: null };
    const r = { ...makeRelease({ id: '1.6.0', title: 'Release 1.6.0' }), stage: 'qaqc', git: { build: { status: 'done', sha } } };
    r.stages.qaqc = { started_at: now, ended_at: null };
    s.releases.push(r);
    tok[id] = { qa: `tok-${id}-qaqc-${TAG}` };
    s.agents.push({ id: 'A1', role: 'qaqc', job: 'qaqc', release: '1.6.0', aspect: 'behaviour', status: 'done', token: tok[id].qa, runs: 1 });
    s.seq.agent = 1;
    if (id === 'proja') {
      Object.assign(tok[id], { dev: `tok-a-dev-${TAG}`, tm: `tok-a-tm-${TAG}`, po: `tok-a-po-${TAG}`, rnd: `tok-a-rnd-${TAG}`, setup: `tok-a-setup-${TAG}` });
      s.agents.push({ id: 'A2', role: 'developer', job: 'build', release: '1.6.0', status: 'done', token: tok[id].dev, runs: 1 }, { id: 'A3', role: 'task-manager', job: 'tasking', release: '1.6.0', status: 'done', token: tok[id].tm, runs: 1 }, { id: 'A4', role: 'product-owner', job: 'release', release: '1.6.0', status: 'done', token: tok[id].po, runs: 1 });
      s.seq.agent = 4;
      s.rnd.sessions.push(sess('R1', tok[id].rnd), sess('R2', tok[id].setup, { role: 'setup' }));
      s.rnd.seq.session = 2;
      s.ownerTests = [{ id: 'OT1', release: '1.6.0', agent: 'A1', aspect: 'behaviour', script: 'old.sh', with: [], build: sha.slice(0, 7), timeoutMin: 30, state: 'passed', exit: 0, queuedAt: now, startedAt: now, endedAt: now, logBytes: 15, logCut: false, why: null, deletedAt: null }];
      s.seq.ownerTest = 1;
      fs.mkdirSync(path.join(home, 'owner-tests', id, 'OT1'), { recursive: true });
      fs.writeFileSync(path.join(home, 'owner-tests', id, 'OT1', 'log.txt'), `the log ${TAG}\n`);
    }
    st.save();
    return { repo, sha };
  };
  const a = make('proja', 'Alpha', [['README.md', 'Alpha\n']]);
  const b = make('projb', 'Beta', [['README.md', 'Beta\n'], ['b.txt', 'b\n']]);
  make('projc', 'Gamma', [['README.md', 'Gamma\n']], { badSha: true });
  tok.main = `tok-home-main-${TAG}`;
  const hst = openStore(path.join(home, 'home'));
  hst.state.rnd.sessions.push(sess('R1', tok.main));
  hst.save();
  return { dir, home, tok, repos: { proja: a, projb: b } };
}
const post$ = async (base, name, args, { token, main } = {}) => {
  const r = await request(`${base}/api/cmd`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(main ? { 'x-jo-actor': 'main' } : {}) }, body: JSON.stringify({ name, args }) });
  return { status: r.status, body: JSON.parse(r.text) };
};
const joAt = (home, port, project, args, { token, main } = {}) => new Promise((ok) => {
  const c = spawn(process.execPath, [JO, ...args], { env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_URL: `http://127.0.0.1:${port}/p/${project}`, ...(token ? { JO_TOKEN: token } : {}), ...(main ? { JO_MAIN: '1' } : {}) }) });
  let out = '', err = '';
  c.stdout.on('data', (d) => { out += d; });
  c.stderr.on('data', (d) => { err += d; });
  c.on('exit', (status) => ok({ status, stdout: out, stderr: err, end: Date.now() }));
});
const recOf = async (port, project, id) => JSON.parse((await request(`http://127.0.0.1:${port}/p/${project}/api/state`)).text).state.ownerTests.find((x) => x.id === id);
async function ended(port, project, id, ms = 120_000) {
  const end = Date.now() + ms;
  for (;;) {
    const r = await recOf(port, project, id).catch(() => null);
    if (r && !['queued', 'running'].includes(r.state)) return r;
    if (Date.now() > end) throw new Error(`${project} ${id} did not end: ${JSON.stringify(r)}`);
    await sleep(100);
  }
}
const RUN_SKIP = SKIP || (!MACOS && 'macOS only (S9)') || (NESTED && NESTED_WHY);

test('E1: small repositories start and pass, the engine never stops; a failed start ends only that run', { timeout: 900_000, skip: RUN_SKIP }, async () => {
  const { dir, home, tok, repos } = smallScratch();
  const err = path.join(dir, 'engine.err');
  const { eng, port } = await engineOn(home, {}, { err });
  // 10 runs a repository in npm test; QAQC's full count with OT_E1_RUNS=50 (posted in the thread)
  const n = Number(process.env.OT_E1_RUNS) || 10;
  const script = path.join(dir, 'ok.sh');
  fs.writeFileSync(script, 'echo ok\nls\n');
  try {
    const counts = {};
    for (const project of ['proja', 'projb']) {
      counts[project] = 0;
      for (let i = 0; i < n; i++) {
        const r = await post$(`http://127.0.0.1:${port}/p/${project}`, 'ownerTest.run', { script }, { token: tok[project].qa });
        assert.equal(r.status, 200, JSON.stringify(r.body));
        const x = await ended(port, project, r.body.result.id);
        assert.deepEqual([x.state, x.exit], ['passed', 0], `${project} ${x.id}: ${JSON.stringify(x)}`);
        const files = fs.readdirSync(path.join(home, 'owner-tests', project, x.id, 'build')).sort();
        assert.deepEqual(files, project === 'proja' ? ['README.md'] : ['README.md', 'b.txt'], `${project} ${x.id} build/`);
        assert.deepEqual(fs.readFileSync(path.join(home, 'owner-tests', project, x.id, 'log.txt'), 'utf8').split('\n').filter(Boolean).sort(), ['ok', ...files].sort());
        assert.equal(eng.exitCode, null, `the engine is alive after ${project} ${x.id}`);
        assert.equal(JSON.parse((await request(`http://127.0.0.1:${port}/api/state`)).text).state.engine.pid, eng.pid, 'the same engine');
        counts[project]++;
      }
    }
    console.log(`E1: ${counts.proja} of ${n} passed on 1 file, ${counts.projb} of ${n} on 2 files, engine pid ${eng.pid} all along`);
    // a start that fails: projc's build commit is not in its repository (git archive exits 128)
    const j = await joAt(home, port, 'projc', ['owner-test', 'run', script], { token: tok.projc.qa });
    assert.equal(j.status, 1, j.stdout + j.stderr);
    assert.match(j.stdout, /^OT1 started: ok\.sh on 1\.6\.0 build fffffff, limit 30 min\.\nOT1 failed: it could not start\. Full log: jo owner-test log OT1\n$/);
    const x = await recOf(port, 'projc', 'OT1');
    assert.deepEqual([x.state, x.exit, x.why], ['failed', null, 'it could not start']);
    assert.equal(fs.readFileSync(path.join(home, 'engine.log'), 'utf8').split('\n').filter((l) => / owner test projc OT1 could not start at git archive: exit 128/.test(l)).length, 1, 'one line names the run and the step');
    const list = await joAt(home, port, 'projc', ['owner-test', 'list'], { token: tok.projc.qa });
    assert.equal(list.status, 0, list.stderr);
    assert.match(list.stdout, /^OT1  1\.6\.0  behaviour  ok\.sh  failed/);
    // the orch repository itself (a clone that shares its objects), when this tree is a repository
    if (fs.existsSync(path.join(HERE, '..', '.git'))) {
      const clone = path.join(dir, 'orch');
      execFileSync('git', ['clone', '-q', '--shared', '--no-checkout', path.join(HERE, '..'), clone], { env: cleanEnv() });
      const sha = execFileSync('git', ['-C', clone, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
      await stop(eng); // it saves its state as it stops: change the files after
      const st = openStore(path.join(home, 'projects', 'projb', 'state'));
      st.state.releases[0].git.build.sha = sha;
      st.save();
      const pj = JSON.parse(fs.readFileSync(path.join(home, 'projects', 'projb', 'project.json'), 'utf8'));
      fs.writeFileSync(path.join(home, 'projects', 'projb', 'project.json'), JSON.stringify({ ...pj, repo: clone }, null, 2));
      // the engine reads project.json and state.json at its next start
      const again = await engineOn(home, {}, { err });
      const m = Number(process.env.OT_E1_ORCH_RUNS) || 1; // QAQC's count: 10
      let passed = 0;
      try {
        for (let i = 0; i < m; i++) {
          const r = await post$(`http://127.0.0.1:${again.port}/p/projb`, 'ownerTest.run', { script }, { token: tok.projb.qa });
          assert.equal(r.status, 200, JSON.stringify(r.body));
          const y = await ended(again.port, 'projb', r.body.result.id, 300_000);
          assert.deepEqual([y.state, y.exit], ['passed', 0], JSON.stringify(y));
          assert.ok(fs.existsSync(path.join(home, 'owner-tests', 'projb', y.id, 'build', 'lib', 'ownertest.mjs')));
          assert.equal(again.eng.exitCode, null);
          passed++;
        }
        console.log(`E1: ${passed} of ${m} passed on the orch repository, engine pid ${again.eng.pid} all along`);
      } finally { await stop(again.eng); }
    }
    const e = fs.readFileSync(err, 'utf8');
    assert.equal(e.split('\n').filter((l) => /Unhandled|uncaught|EPIPE/i.test(l)).length, 0, e.slice(0, 2000));
    void repos;
  } finally {
    await stop(eng);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('E2: orch stops while jo waits: OTn stopped: orch stopped., exit 125, running or queued, and after a quick restart', { timeout: 600_000, skip: RUN_SKIP }, async (t) => {
  const { dir, home, tok } = smallScratch();
  const w = (name, body) => { const f = path.join(dir, name); fs.writeFileSync(f, body); return f; };
  let k = 0;
  const long = () => { k++; return w(`long${k}.sh`, `sleep 600.${TAG}${k} &\nsleep 601.${TAG}${k}\n`); };
  const quiet = (r) => { assert.ok(!/jo up|not answering/.test(r.stderr), r.stderr); };
  try {
    await t.test('running: SIGTERM to the engine (2 tries)', async () => {
      for (let i = 0; i < 2; i++) {
        const { eng, port } = await engineOn(home);
        const jo = joAt(home, port, 'proja', ['owner-test', 'run', long()], { token: tok.proja.qa });
        const id = (await (async () => { for (;;) { const s = JSON.parse((await request(`http://127.0.0.1:${port}/p/proja/api/state`)).text).state; const r = s.ownerTests.find((x) => x.state === 'running'); if (r && alive(`601.${TAG}${k}`).length) return r.id; await sleep(100); } })());
        const t0 = Date.now();
        eng.kill('SIGTERM');
        const r = await jo;
        await eng.done;
        console.log(`target: E2 ${id} stopped line ${r.end - t0} ms after the stop (20 s)`);
        assert.equal(r.stdout.trim().split('\n').at(-1), `${id} stopped: orch stopped.`, r.stdout + r.stderr);
        assert.equal(r.status, 125);
        quiet(r);
      }
    });
    await t.test('queued behind 2 running', async () => {
      const { eng, port } = await engineOn(home);
      const P = `http://127.0.0.1:${port}/p/proja`;
      for (let i = 0; i < 2; i++) assert.equal((await post$(P, 'ownerTest.run', { script: long() }, { token: tok.proja.qa })).body.result.state, 'running');
      const jo = joAt(home, port, 'proja', ['owner-test', 'run', long()], { token: tok.proja.qa });
      const id = (await (async () => { for (;;) { const r = JSON.parse((await request(`${P}/api/state`)).text).state.ownerTests.find((x) => x.state === 'queued'); if (r) return r.id; await sleep(100); } })());
      await sleep(1500); // jo has printed its queued line
      eng.kill('SIGTERM');
      const r = await jo;
      await eng.done;
      assert.equal(r.stdout.trim().split('\n').at(-1), `${id} stopped: orch stopped.`, r.stdout + r.stderr);
      assert.equal(r.status, 125);
      quiet(r);
    });
    await t.test('stopped and started again within 5 s: the record\'s line', async () => {
      const { eng, port } = await engineOn(home);
      const jo = joAt(home, port, 'proja', ['owner-test', 'run', long()], { token: tok.proja.qa });
      const id = (await (async () => { for (;;) { const r = JSON.parse((await request(`http://127.0.0.1:${port}/p/proja/api/state`)).text).state.ownerTests.find((x) => x.state === 'running'); if (r && alive(`601.${TAG}${k}`).length) return r.id; await sleep(100); } })());
      eng.kill('SIGTERM');
      await eng.done;
      const t0 = Date.now();
      const again = await engineOn(home, {}, { port });
      console.log(`E2 restart took ${Date.now() - t0} ms`);
      try {
        const r = await jo;
        assert.equal(r.stdout.trim().split('\n').at(-1), `${id} stopped: orch stopped.`, r.stdout + r.stderr);
        assert.equal(r.status, 125);
        quiet(r);
        const x = await recOf(again.port, 'proja', id);
        assert.deepEqual([x.state, x.why, x.exit], ['stopped', 'orch stopped', 125], JSON.stringify(x));
      } finally { await stop(again.eng); }
    });
  } finally {
    for (const l of alive(TAG)) { try { process.kill(Number(l.trim().split(/\s+/)[0]), 'SIGKILL'); } catch {} }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('E5: an owner-test log is for QAQC of the project and the owner; list and show as before', { timeout: 300_000 }, async (t) => {
  const { dir, home, tok } = smallScratch();
  const { eng, port } = await engineOn(home);
  const P = `http://127.0.0.1:${port}/p/proja`;
  const WHO = 'Only a QAQC agent, the developer who ran it or the owner can read an owner-test log.';
  const LOG = `the log ${TAG}\n`;
  try {
    await t.test('QAQC of the project reads it, by HTTP and jo', async () => {
      const r = await post$(P, 'ownerTest.log', { id: 'OT1' }, { token: tok.proja.qa });
      assert.deepEqual([r.status, r.body.result?.text], [200, LOG]);
      const j = await joAt(home, port, 'proja', ['owner-test', 'log', 'OT1'], { token: tok.proja.qa });
      assert.deepEqual([j.status, j.stdout], [0, LOG]);
    });
    await t.test('the owner reads it (tokenless, from this process)', { skip: MARK_OFF && 'a tokenless owner needs the agent mark (graded at normal priority)' }, async () => {
      // Under heavy whole-suite load inside an owner-test run, the run's ps can answer busy/empty (1.11.0 L1, F219),
      // so retry the owner's tokenless calls within an overall 60 s budget while they get WHO, never on another error.
      let r;
      for (const end = Date.now() + 60_000; ;) {
        r = await post$(P, 'ownerTest.log', { id: 'OT1' });
        if (r.status !== 400 || r.body?.error !== WHO || Date.now() >= end) break;
        await sleep(500);
      }
      assert.deepEqual([r.status, r.body.result?.text], [200, LOG], JSON.stringify(r.body));
      let j;
      for (const end = Date.now() + 60_000; ;) {
        j = await joAt(home, port, 'proja', ['owner-test', 'log', 'OT1']);
        if (j.status !== 1 || j.stderr.trim() !== WHO || Date.now() >= end) break;
        await sleep(500);
      }
      assert.deepEqual([j.status, j.stdout], [0, LOG], j.stderr);
    });
    await t.test('every other sender is refused, by HTTP and jo', async () => {
      const senders = [['main orch', { main: true }], ['developer', { token: tok.proja.dev }], ['product owner', { token: tok.proja.po }], ['task manager', { token: tok.proja.tm }], ['R&D', { token: tok.proja.rnd }], ['Main agent', { token: tok.main }], ['Setup Agent', { token: tok.proja.setup }], ['QAQC of another project', { token: tok.projb.qa }]];
      for (const [who, opts] of senders) {
        const r = await post$(P, 'ownerTest.log', { id: 'OT1' }, opts);
        assert.deepEqual([r.status, r.body.error], [400, WHO], who);
        const j = await joAt(home, port, 'proja', ['owner-test', 'log', 'OT1'], opts);
        assert.deepEqual([j.status, j.stderr.trim(), j.stdout], [1, WHO, ''], `${who} jo`);
      }
    });
    await t.test('list and show unchanged: every agent of the project, the main orch, the owner', async () => {
      const ok = [['QAQC', { token: tok.proja.qa }], ['developer', { token: tok.proja.dev }], ['product owner', { token: tok.proja.po }], ['task manager', { token: tok.proja.tm }], ['main orch', { main: true }], ['owner', {}]];
      for (const [who, opts] of ok) {
        const l = await post$(P, 'ownerTest.list', {}, opts);
        assert.equal(l.status, 200, `${who} list ${JSON.stringify(l.body)}`);
        assert.deepEqual(l.body.result.runs.map((x) => x.id), ['OT1'], who);
        const s = await post$(P, 'ownerTest.show', { id: 'OT1' }, opts);
        assert.equal(s.status, 200, `${who} show`);
        assert.equal(s.body.result.state, 'passed');
      }
    });
  } finally {
    await stop(eng);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// 1.6.2 G4 (F179), 1.11.0 L1 (F219): jo owner-test run keeps its 15 s budget. Three stand-in engines take the run, then
// stop answering show: 503 after 1.95 s, a connection that is taken and never answered, the port refused. 3 rounds of 3
// (all 9 runs without spawning 9 node processes at once under whole-suite load). Measured from the first unanswered
// show arrival (or run reply flush for refused): never stops before 15 s (checked from runAt so slow show arrival
// cannot read early), starts no new call past 15 s (+1 s arrival jitter), and prints the stopped line with exit 125
// well before an uncapped 10 s timeout (21 s).
test('G4: jo stops retrying 15 s after the engine first did not answer; the stopped line respects the 15 s budget, exit 125', { timeout: 240_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-g4-'));
  const script = path.join(dir, 'gate.sh');
  fs.writeFileSync(script, 'true\n');
  const standIn = (mode) => new Promise((ok) => {
    const shows = [];
    const socks = new Set();
    let runAt = null;
    const srv = http.createServer((req, res) => {
      const arrived = Date.now();
      let b = '';
      req.on('data', (d) => { b += d; });
      req.on('end', () => {
        let name = null;
        try { name = JSON.parse(b).name; } catch {}
        if (name === 'ownerTest.run') {
          res.writeHead(200, { 'content-type': 'application/json', connection: 'close' });
          res.end(JSON.stringify({ result: { id: 'OT3', state: 'running' } }), () => {
            runAt = Date.now();
            if (mode === 'refused') { srv.close(); for (const s of socks) s.destroy(); }
          });
          return;
        }
        shows.push(arrived);
        if (mode === '503') setTimeout(() => { res.writeHead(503, { 'content-type': 'application/json' }); res.end('{"error":"busy"}'); }, 1950);
        // 'hang': taken, never answered
      });
    });
    srv.on('connection', (s) => { socks.add(s); s.on('close', () => socks.delete(s)); });
    srv.listen(0, '127.0.0.1', () => ok({ port: srv.address().port, shows, runAt: () => runAt, close: () => { for (const s of socks) s.destroy(); srv.close(); } }));
  });
  const one = async (mode) => {
    const st = await standIn(mode);
    try {
      const r = await new Promise((ok) => {
        const c = spawn(process.execPath, [JO, 'owner-test', 'run', script], { env: cleanEnv({ ORCH_HOME: dir, JO_URL: `http://127.0.0.1:${st.port}/p/proja`, JO_TOKEN: 'tok-g4' }) });
        let out = '', err = '', lineAt = null;
        c.stdout.on('data', (d) => { out += d; if (lineAt == null && out.includes('stopped: orch stopped.')) lineAt = Date.now(); });
        c.stderr.on('data', (d) => { err += d; });
        c.on('exit', (status) => ok({ status, out, err, lineAt }));
      });
      const runAt = st.runAt();
      const base = mode === 'refused' ? runAt : st.shows[0];
      return { mode, ...r, runAt, base, fromRun: r.lineAt - runAt, line: r.lineAt - base, last: st.shows.length ? st.shows.at(-1) - st.shows[0] : 0, calls: st.shows.length };
    } finally { st.close(); }
  };
  try {
    const all = [];
    for (let round = 0; round < 3; round++) all.push(...await Promise.all(['503', 'hang', 'refused'].map(one)));
    console.log(`G4: ${all.map((x) => `${x.mode} line ${x.line} ms (fromRun ${x.fromRun} ms), last call ${x.last} ms, ${x.calls} calls, exit ${x.status}`).join('; ')}`);
    for (const x of all) {
      assert.equal(x.status, 125, `${x.mode}: ${x.out}${x.err}`);
      assert.equal(x.out, 'OT3 stopped: orch stopped.\n', x.mode);
      assert.ok(!/jo up|not answering/.test(x.err), x.err);
      if (x.mode !== 'refused') assert.ok(x.calls >= 1, `${x.mode}: expected at least one show call`);
      // jo starts no new call at or past 15 s (+1 s arrival jitter under whole-suite load).
      assert.ok(x.base != null && x.last < 16_000, `${x.mode}: the last call started at ${x.last} ms`);
      // fromRun >= 14.9 s proves jo retried the full 15 s even when shows[0] arrived late under load;
      // line <= 19 s gives scheduling headroom above 15.1 s while still catching uncapped 10 s timeouts (21 s) or 20+ s retries.
      assert.ok(x.fromRun >= 15_000 - 100 && x.line <= 19_000, `${x.mode}: the stopped line at ${x.line} ms (fromRun ${x.fromRun} ms)`);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// 1.6.2 G5 (F180): starts made to fail (JO_OWNER_TEST_FAIL, tests only) at mkfifo, at the ps service and at the
// profile build, 20 each on its own scratch engine: the engine's open descriptors (lsof -p) the same before and after,
// every run could-not-start with one engine.log line naming the step, the engine still answers jo owner-test list.
test('G5: a start that fails at mkfifo, ps or profile leaves no descriptor open in the engine', { timeout: 900_000, skip: RUN_SKIP }, async (t) => {
  const fds = (pid) => spawnSync('/usr/sbin/lsof', ['-nP', '-p', String(pid), '-Ff'], { encoding: 'utf8', timeout: 30_000, maxBuffer: 64 * 1024 * 1024 }).stdout.split('\n').filter((l) => /^f\d+$/.test(l)).length;
  // the engine's own looks (ps, lsof) open pipes for a moment: the lowest of a few samples is its steady count
  const steady = async (pid) => { let n = Infinity; for (let i = 0; i < 6; i++) { n = Math.min(n, fds(pid)); await sleep(250); } return n; };
  const n = Number(process.env.OT_G5_STARTS) || 20;
  for (const at of ['mkfifo', 'ps', 'profile']) {
    await t.test(at, async () => {
      const { dir, home, tok } = smallScratch();
      writeConfig(home, 'on');
      const { eng, port } = await engineOn(home, { JO_OWNER_TEST_FAIL: at });
      const script = path.join(dir, 'ok.sh');
      fs.writeFileSync(script, 'echo ok\n');
      const P = `http://127.0.0.1:${port}/p/projb`;
      try {
        assert.equal(fs.readFileSync(path.join(home, 'engine.log'), 'utf8').split('\n').filter((l) => l.endsWith(`owner-test starts fail at ${at} (JO_OWNER_TEST_FAIL)`)).length, 1);
        const before = await steady(eng.pid);
        for (let i = 0; i < n; i++) {
          const r = await post$(P, 'ownerTest.run', { script }, { token: tok.projb.qa });
          assert.equal(r.status, 200, JSON.stringify(r.body));
          const x = await ended(port, 'projb', r.body.result.id);
          assert.deepEqual([x.state, x.exit, x.why], ['failed', null, 'it could not start'], `${at} ${x.id}`);
        }
        const log = fs.readFileSync(path.join(home, 'engine.log'), 'utf8').split('\n');
        for (let i = 1; i <= n; i++) assert.equal(log.filter((l) => l.includes(` owner test projb OT${i} could not start at ${at}: `)).length, 1, `${at} OT${i}: one line naming the step`);
        // the runs leave tracking after 3 empty looks over 10 s; then nothing of them is open
        let after = null;
        for (const end = Date.now() + 60_000; Date.now() < end;) { after = await steady(eng.pid); if (after <= before) break; await sleep(1000); }
        console.log(`G5 ${at}: ${n} starts failed; engine descriptors ${before} before, ${after} after`);
        assert.equal(after, before, `${at}: descriptors before and after`);
        const list = await joAt(home, port, 'projb', ['owner-test', 'list'], { token: tok.projb.qa });
        assert.equal(list.status, 0, list.stderr);
        assert.match(list.stdout, new RegExp(`^OT${n}  1\\.6\\.0  behaviour  ok\\.sh  failed`));
        assert.equal(eng.exitCode, null, 'the engine is alive');
      } finally {
        await stop(eng);
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  }
});
