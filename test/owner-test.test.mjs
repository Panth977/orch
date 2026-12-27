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
import { closure, parseTable, profile } from '../lib/ownertest.mjs';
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
  2: 'Only a QAQC agent can run an owner test.',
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

/** An engine on home; ready once its log says it serves on its port and /api/state names its pid. */
async function engineOn(home, extra = {}, { nice = 0 } = {}) {
  for (let i = 0; i < 6; i++) {
    const port = await freePort();
    const env = cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_HTTPS_PORT: '0', JO_CLAUDE_BIN: path.join(HERE, 'fake-claude.mjs'), FAKE_PLAN: path.join(home, 'no-plan.json'), JO_TICK_MS: '300', JO_BELL_CMD: '', JO_ORIGIN_MS: '60000', ...extra });
    const eng = nice ? spawn('/usr/bin/nice', ['-n', String(nice), process.execPath, path.join(HERE, '../lib/engine.mjs')], { env, stdio: 'ignore' }) : spawn(process.execPath, [path.join(HERE, '../lib/engine.mjs')], { env, stdio: 'ignore' });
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
  assert.deepEqual(t2.get(500), { ppid: 1, pgid: 500, nice: 0, tty: 'ttys003' });
  const r2 = [{ pids: new Set(), mark: '/r/OT9/.mark', dir: '/r/OT9' }];
  closure(r2, t2, [{ pid: 600, name: '/r/OT9/.mark' }], [500, 501, 502].map((pid) => ({ pid, name: '/r/OT9/build' })), new Set([100, 600]), 11);
  assert.deepEqual([...r2[0].pids], [502]);
});

test('S1-S3: the profile refuses signals outside the run and has no write outside it but the devices', () => {
  const p = profile({ run: '/r/OT1', ports: [50001], denyRead: ['/home/x'], allowRead: ['/opt/node'] });
  assert.ok(p.includes('(deny signal)\n(allow signal (target same-sandbox))'));
  assert.ok(!p.includes('xcrun'), 'no write to the developer-tool cache');
  assert.ok(p.includes('(deny network-outbound (remote ip "localhost:50001"))'));
  assert.equal(profile({ run: '/r/a"b\\c' }).includes('(subpath "/r/a\\"b\\\\c")'), true, 'quotes and backslashes escaped');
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
    await c.until('R8 at start', async () => (await c.state()).ownerTests[0].deletedAt);
    await t.test('rows 1 to 3', async () => {
      // 1: the root URL (the owner, the Main agent's home token) and jo with no project
      await refused('1 root owner', T[1], { script }, { base: c.ROOT }, null);
      const j = spawnSync(process.execPath, [JO, 'owner-test', 'run', script], { cwd: dir, encoding: 'utf8', env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(port) }) });
      assert.equal(j.status, 1);
      assert.equal(j.stderr.trim(), T[1], 'jo with no project');
      for (const n of ['ownerTest.list', 'ownerTest.log', 'ownerTest.show']) assert.equal((await c.post(c.ROOT, n, {})).body.error, T[1], n);
      // 2: every sender that is not a QAQC agent, by HTTP and jo, on /p/proja (the Main agent's token is home's)
      const senders = [['owner (no token)', {}], ['developer', { token: TOK.dev }], ['task manager', { token: TOK.tm }], ['product owner', { token: TOK.po }], ['R&D', { token: TOK.rnd }], ['Setup Agent', { token: TOK.setup }], ['Main agent', { token: TOK.main }], ['main orch', { main: true }]];
      for (const [who, opts] of senders) await refused(`2 ${who}`, T[2], { script }, opts, ['owner-test', 'run', script]);
      // 3: the runner is off (the default)
      await refused('3 off', T[3], { script }, { token: TOK.qa }, ['owner-test', 'run', script]);
      // 2 comes before 3: a developer still gets 2 while it is off
      await refused('2 before 3', T[2], { script }, { token: TOK.dev });
    });
    writeConfig(home, 'on');
    await c.until('ownerTests on', async () => (await c.post(c.P, 'settings.show', {}, { token: TOK.qa })).body.result.ownerTests === 'on');
    await t.test('rows 4 to 7 (or 8 to 16)', async () => {
      await refused('4 dropped', T[4], { script }, { token: TOK.drop }, ['owner-test', 'run', script]);
      await refused('5 build', T[5], { script }, { token: TOK.build }, ['owner-test', 'run', script]);
      await refused('6 no build commit', T[6], { script }, { token: TOK.nosha }, ['owner-test', 'run', script]);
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
      const r2 = await rec('OT2');
      assert.deepEqual(Object.keys(r2).sort(), ['agent', 'aspect', 'build', 'deletedAt', 'endedAt', 'exit', 'id', 'logBytes', 'logCut', 'queuedAt', 'release', 'script', 'startedAt', 'state', 'timeoutMin', 'why', 'with'].sort());
      assert.deepEqual({ ...r2, queuedAt: 0, startedAt: 0, endedAt: 0 }, { id: 'OT2', release: '1.6.0', agent: 'A1', aspect: 'behaviour', script: 'pass.sh', with: [], build: short, timeoutMin: 30, state: 'passed', exit: 0, queuedAt: 0, startedAt: 0, endedAt: 0, logBytes: 14, logCut: false, why: null, deletedAt: null });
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
console.log('NICE ' + execFileSync('/bin/ps', ['-o', 'nice=', '-p', String(process.pid)], { encoding: 'utf8' }).trim());
let git = 'none'; try { git = execFileSync('git', ['-C', '.', 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { git = 'no repository'; }
console.log('GIT ' + git);
console.log('LS ' + JSON.stringify(fs.readdirSync('.').sort()));
console.log('DOTGIT ' + fs.existsSync('.git'));
console.log('INPUT ' + JSON.stringify(fs.readdirSync(process.env.OT_INPUT).sort()));
`), '--with', w('helper.txt', 'h')], { token: TOK.qa });
      assert.equal(r.status, 0, r.stdout + r.stderr);
      const get = (k) => r.stdout.split('\n').find((l) => l.startsWith(`${k} `)).slice(k.length + 1);
      // node on macOS sets __CF_USER_TEXT_ENCODING in its own process at start (env -i node shows it too): not the runner's
      assert.deepEqual(JSON.parse(get('ENV')).filter((k) => k !== '__CF_USER_TEXT_ENCODING'), ['HOME', 'JO_HTTPS_PORT', 'JO_PORT', 'JO_STATE_DIR', 'LANG', 'ORCH_HOME', 'OT_BUILD', 'OT_ID', 'OT_INPUT', 'PATH', 'TMPDIR']);
      const v = JSON.parse(get('VALS'));
      const run = path.join(home, 'owner-tests', 'proja', 'OT4');
      assert.deepEqual([v.HOME, v.TMPDIR, v.ORCH_HOME, v.JO_STATE_DIR, v.OT_INPUT], ['home', 'tmp', 'orch-home', 'state', 'input'].map((x) => path.join(run, x)));
      assert.equal(v.PATH, `/usr/bin:/bin:/usr/sbin:/sbin:${path.dirname(process.execPath)}`);
      assert.deepEqual([v.OT_ID, v.OT_BUILD, v.LANG], ['OT4', short, 'en_US.UTF-8']);
      assert.ok(/^\d+$/.test(v.JO_PORT) && /^\d+$/.test(v.JO_HTTPS_PORT) && v.JO_PORT !== v.JO_HTTPS_PORT);
      assert.ok(![String(port), '4790', '4791'].includes(v.JO_PORT) && ![String(port), '4790', '4791'].includes(v.JO_HTTPS_PORT));
      assert.equal(fs.realpathSync(get('CWD')), fs.realpathSync(path.join(run, 'build')));
      assert.equal(get('NICE'), String(os.getPriority()), 'the engine\'s own nice (this test runs it at ours)');
      assert.equal(get('GIT'), 'no repository');
      assert.equal(get('DOTGIT'), 'false');
      const tree = execFileSync('git', ['-C', repo, 'ls-tree', '--name-only', sha], { encoding: 'utf8' }).trim().split('\n').sort();
      assert.deepEqual(JSON.parse(get('LS')), tree);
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
      const r = c.jo(['owner-test', 'run', w('loud.mjs', `const line = 'x'.repeat(1023) + '\\n'; for (let i = 0; i < 6 * 1024; i++) process.stdout.write(line); setTimeout(() => console.error('after'), 200);\n`)], { token: TOK.qa });
      assert.equal(r.status, 0, r.stderr);
      const x = await rec('OT6');
      const log = fs.readFileSync(path.join(home, 'owner-tests', 'proja', 'OT6', 'log.txt'), 'utf8');
      assert.equal(x.logCut, true);
      assert.ok(log.endsWith('\n[orch: log cut at 5 MB; the run went on]\n'), log.slice(-80));
      assert.equal(x.logBytes, Buffer.byteLength(log));
      assert.ok(x.logBytes <= 5 * 1024 * 1024 + Buffer.byteLength('[orch: log cut at 5 MB; the run went on]\n') + 1, String(x.logBytes));
      assert.ok(!log.includes('after'), 'what came after the cut is dropped');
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
      assert.equal(c.jo(['owner-test', 'log', 'OT7'], { token: TOK.dev }).stderr.trim(), 'Only a QAQC agent or the owner can read an owner-test log.');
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
      // a drop: release.drop by the owner (this test process starts the engine: it reads as the owner)
      const d = await c.post(c.P, 'ownerTest.run', { script: w('drop.sh', `sleep 600.${TAG}21\n`) }, { token: TOK.qa });
      await c.until('running', () => rec(d.body.result.id).then((y) => y.state === 'running'));
      const dropped = await c.post(c.P, 'release.drop', { version: '1.6.0', why: 'test' });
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
