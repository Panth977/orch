// Quick releases (1.7.0 Q1-Q9): one developer, one task the engine makes, the project's test command instead of QAQC.
// A scratch engine (own ORCH_HOME, ports >= 50000, the test/fake-claude.mjs stand-in for claude, the bell into a
// file) runs five placeholder projects at once:
//   Alpha   planning ends -> T1 made, the developer finishes with jo task done --paths, the test command passes at the
//           agent mark (nice 11), knowledge next with qaqc and deploy skipped, the build commit holds T1's paths only
//   Beta    the test command fails 3 times -> stopped: Lead room line, need, bell; Try again (try 4 of 6) when the
//           owner rule can be checked here, else the mark-off refusal
//   Gamma   no test command when T1 is done -> stopped at once
//   Delta   an owner bug on an achieved Quick release opens its patch at once (Q8)
//   Eps     paused: the Q3 refusals of jo task done and the Q9 refusals, through jo with real agent tokens
// The stand-in test command exits 0 or 1 by a flag file outside the repository and writes its own nice there.
// The owner-rule pieces jo cannot reach from an agent session (the agent mark is off at nice 11) run through apply()
// with the owner actor the engine would build.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { apply, RETRY_MARK_OFF, RETRY_ONLY_OWNER } from '../lib/commands.mjs';
import { createProject } from '../lib/projects.mjs';
import { markOff } from '../lib/runner.mjs';
import { makeRelease, newState, openStore } from '../lib/store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MARK_OFF = markOff();
// Ports the system gives, only >= 50000, probed on 0.0.0.0 as the engine binds (1.3.1 C3).
const freePort = async () => { for (;;) { const p = await new Promise((ok, bad) => { const s = net.createServer(); s.on('error', bad); s.listen(0, '0.0.0.0', () => { const { port } = s.address(); s.close(() => ok(port)); }); }); if (p >= 50_000) return p; } };
// A new connection per request: a spawnSync (jo) blocks this process and a kept-alive socket would be reset (1.3.1 M497).
const fetch = (url) => new Promise((ok, bad) => {
  const r = http.request(url, { agent: false }, (res) => {
    const parts = [];
    res.on('data', (d) => parts.push(d));
    res.on('end', () => { const text = Buffer.concat(parts).toString('utf8'); ok({ ok: res.statusCode < 300, status: res.statusCode, json: async () => JSON.parse(text), text: async () => text }); });
    res.on('error', bad);
  });
  r.on('error', bad);
  r.end();
});
async function engineOn(start) {
  for (let i = 0; i < 6; i++) {
    const port = await freePort();
    const eng = start(port);
    let gone = false;
    const done = new Promise((r) => eng.on('exit', () => { gone = true; r(); }));
    const end = Date.now() + 60_000;
    while (!gone && Date.now() < end) {
      try { if ((await (await fetch(`http://127.0.0.1:${port}/api/state`)).json()).state.engine.pid === eng.pid) return { eng, port }; } catch {}
      await sleep(150);
    }
    eng.kill('SIGTERM');
    await done;
  }
  throw new Error('the scratch engine did not start');
}
const JO_VARS = ['JO_TOKEN', 'JO_AGENT', 'JO_STATE_DIR', 'JO_REPO', 'JO_PROJECT', 'JO_MEMORY_DIR', 'JO_FLAG', 'JO_MAIN', 'JO_URL', 'JO_HOME_URL', 'JO_RND', 'JO_SETUP'];
const cleanEnv = (extra = {}) => { const e = { ...process.env }; for (const k of JO_VARS) delete e[k]; return { ...e, ...extra }; };
const git = (cwd, ...a) => { const x = spawnSync('git', a, { cwd, encoding: 'utf8', timeout: 60_000 }); assert.equal(x.status, 0, `git ${a.join(' ')}: ${x.stderr}`); return x.stdout; };

function makeRepo(dir, id) {
  const repo = path.join(dir, 'repos', id);
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'README.md'), `${id}\n`);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.name', 'orch');
  git(repo, 'config', 'user.email', 'orch@noreply.invalid');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'start');
  return repo;
}
const planning = (id, title) => {
  const r = makeRelease({ id, title });
  r.stage = 'planning';
  r.stages.planning = { started_at: new Date().toISOString(), ended_at: null };
  r.doc = `knowledge/releases/${id}/index.html`; // not there: no page lacks its video
  return r;
};
const QUICK = (by = 'owner') => ({ mode: 'quick', why: 'a small change', risks: [], by, at: new Date().toISOString() });
const T1 = (status, extra = {}) => ({ id: 'T1', title: 'Build 1.0.0: Small', desc: 'Build everything.', accept: 'It works.', deps: [], paths: [], status, agent: null, attempts: 0, remark: null, ...extra });

test('Quick releases on a scratch engine: build, test command, stop, retry, bug patch, refusals (Q1-Q9)', { timeout: 300_000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-quick-'));
  const out = path.join(dir, 'out'); // the stand-in test command writes here: outside every repository
  fs.mkdirSync(out);
  const home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ owner: 'Owner', demo: false }, null, 2) + '\n');
  const testCmd = (id) => `ps -o nice= -p $$ > '${out}/nice-${id}.txt'; echo "test output of ${id}"; test ! -f '${out}/fail-${id}'`;
  const repos = {};
  const seed = (id, name, settings, fn) => {
    repos[id] = makeRepo(dir, id);
    createProject(home, { id, name, repo: repos[id], settings: { ship: false, ...settings } });
    const st = openStore(path.join(home, 'projects', id, 'state'), { project: true });
    st.state.setup = { done: true };
    st.state.engine.paused = false;
    fn(st.state);
    st.save();
  };
  seed('alpha', 'Alpha', { qaqcMode: 'quick', test: testCmd('alpha') }, (s) => { s.releases.push(planning('1.0.0', 'Small')); });
  seed('beta', 'Beta', { qaqcMode: 'quick', test: testCmd('beta'), commit: false }, (s) => { s.releases.push(planning('1.0.0', 'Small')); });
  fs.writeFileSync(path.join(out, 'fail-beta'), '');
  seed('gamma', 'Gamma', { commit: false }, (s) => {
    const r = makeRelease({ id: '1.0.0', title: 'Small' });
    Object.assign(r, { stage: 'build', doc: 'knowledge/releases/1.0.0/index.html', qaqcMode: QUICK(), testMax: 3, planned_tasks: 1 });
    r.stages.build = { started_at: new Date().toISOString(), ended_at: null };
    r.tasks.push(T1('done', { paths: ['src/a.js'], done_at: new Date().toISOString() }));
    s.releases.push(r); // the owner removed the test command after planning: no test command any more
  });
  seed('delta', 'Delta', { qaqcMode: 'quick', test: testCmd('delta'), commit: false }, (s) => {
    const r = makeRelease({ id: '1.0.0', title: 'Small' });
    const at = new Date().toISOString();
    Object.assign(r, { stage: 'achieved', doc: 'knowledge/releases/1.0.0/index.html', qaqcMode: QUICK(), tests: [{ n: 1, exit: 0, ms: 10, at, log: 'tests/1.0.0/run-1.log' }], no_story: true });
    r.stages.achieved = { started_at: at, ended_at: null };
    r.git = { build: { status: 'done' }, ship: { status: 'done' } };
    s.releases.push(r);
  });
  seed('eps', 'Eps', { qaqcMode: 'quick', test: testCmd('eps'), commit: false }, (s) => {
    s.engine.paused = true; // nothing runs: the refusals alone
    const q = makeRelease({ id: '1.0.0', title: 'Small' });
    Object.assign(q, { stage: 'build', doc: 'd', qaqcMode: QUICK(), testMax: 3 });
    q.tasks.push(T1('doing', { agent: 'A1' }));
    const n = makeRelease({ id: '1.1.0', title: 'Normal one' });
    Object.assign(n, { stage: 'build', doc: 'd', qaqcMode: { ...QUICK(), mode: 'normal' } });
    n.tasks.push(T1('doing', { agent: 'A3' }));
    s.releases.push(q, n);
    s.agents.push(
      { id: 'A1', role: 'developer', job: 'build', release: '1.0.0', task: 'T1', status: 'running', token: 'tok-dev', runs: 1 },
      { id: 'A2', role: 'task-manager', job: 'remarks', release: '1.0.0', status: 'running', token: 'tok-tm', runs: 1 },
      { id: 'A3', role: 'developer', job: 'build', release: '1.1.0', task: 'T1', status: 'running', token: 'tok-dev2', runs: 1 },
    );
    s.seq.agent = 3;
  });
  // The developer's work in Alpha's repository: T1's file, and a stray file another agent made (never committed).
  fs.writeFileSync(path.join(repos.alpha, 'src', 'a.js'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(repos.alpha, 'stray.txt'), 'not T1\n');
  // Every session: run jo task done for T1 (refused for anyone but its developer, swallowed), then finish done.
  const plan = path.join(dir, 'plan.json');
  fs.writeFileSync(plan, JSON.stringify({ i: 0, calls: [], steps: Array(200).fill({ do: 'done', jo: [['task', 'done', 'T1', '--paths', 'src/a.js', '--text', 'built it']] }) }));
  const bell = path.join(dir, 'bell.txt');
  const { eng, port } = await engineOn((p) => spawn(process.execPath, [path.join(HERE, '../lib/engine.mjs')], { env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(p), JO_HTTPS_PORT: '0', JO_CLAUDE_BIN: path.join(HERE, 'fake-claude.mjs'), JO_TICK_MS: '300', JO_BELL_CMD: `echo "$BELL_TEXT" >> '${bell}'`, FAKE_PLAN: plan }), stdio: 'ignore' }));
  const url = (id) => `http://127.0.0.1:${port}/p/${id}`;
  const payload = async (id) => (await (await fetch(`${url(id)}/api/state`)).json());
  const rel = async (id, v) => (await payload(id)).state.releases.find((r) => r.id === v);
  const until = async (what, fn, ms = 120_000) => { const end = Date.now() + ms; let last; while (Date.now() < end) { try { last = await fn(); if (last) return last; } catch (e) { last = e; } await sleep(250); } throw new Error(`timed out: ${what} (${last?.message ?? JSON.stringify(last)?.slice(0, 400)})`); };
  const jo = (id, token, agent, ...args) => spawnSync(process.execPath, [path.join(HERE, '../bin/jo.mjs'), ...args], { env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_URL: url(id), ...(token ? { JO_TOKEN: token, JO_AGENT: agent } : {}) }), encoding: 'utf8', timeout: 60_000 });
  const lines = (r) => r.thread.map((m) => m.text);
  try {
    // ── Alpha: the whole Quick flow (Q1-Q5) ──
    const a1 = await until('Alpha: T1 made at the end of planning', async () => { const r = await rel('alpha', '1.0.0'); return r.tasks.length && r; });
    assert.equal(a1.qaqcMode.mode, 'quick');
    assert.deepEqual(a1.tasks.map((x) => x.id), ['T1'], 'one task, the engine made it (Q2)');
    assert.equal(a1.tasks[0].title, 'Build 1.0.0: Small');
    assert.equal(a1.tasks[0].desc, 'Build everything knowledge/releases/1.0.0/index.html asks for.');
    assert.equal(a1.tasks[0].accept, `Every expectation of the release document holds, and the test command passes: ${testCmd('alpha')}`);
    assert.ok(lines(a1).includes('Quick: orch made T1 Build 1.0.0: Small. No task manager job.'), lines(a1).join('\n'));
    const a2 = await until('Alpha: knowledge after the test command passed', async () => { const r = await rel('alpha', '1.0.0'); return ['knowledge', 'achieved'].includes(r.stage) && r; });
    assert.deepEqual(a2.stages.qaqc, { skipped: 'quick' }, 'no QAQC stage (Q5)');
    assert.deepEqual(a2.stages.deploy, { skipped: 'quick' }, 'no deploy stage (Q5)');
    assert.deepEqual(a2.tasks[0].paths, ['src/a.js'], 'jo task done --paths from the developer');
    assert.equal(a2.tests.length, 1);
    assert.equal(a2.tests[0].exit, 0);
    assert.equal(a2.tests[0].log, 'tests/1.0.0/run-1.log');
    const L = lines(a2);
    assert.ok(L.includes(`Test command for 1.0.0 started (try 1 of 3): ${testCmd('alpha')}`), L.join('\n'));
    assert.ok(L.some((x) => /^Test command passed on 1\.0\.0 \(try 1 of 3\): exit 0 in \d+ s\.$/.test(x)), L.join('\n'));
    assert.ok(L.includes('1.0.0 passed its test command; Quick has no QAQC. Product Knowledge next.'));
    const passed = a2.thread.find((m) => /^Test command passed/.test(m.text));
    assert.equal(passed.files?.length, 1, 'the log as a file chip (Q4)');
    const p = await payload('alpha');
    assert.ok(!p.state.agents.some((x) => ['task-manager', 'qaqc'].includes(x.role)), 'no task manager or QAQC agent');
    assert.ok(p.state.agents.some((x) => x.role === 'developer' && x.job === 'build'), 'one developer job');
    // The test command ran at the agent mark: the engine's nice plus 11 (macOS caps at 20), in the repository.
    assert.equal(Number(fs.readFileSync(path.join(out, 'nice-alpha.txt'), 'utf8').trim()), Math.min(os.getPriority() + 11, 20));
    const log = fs.readFileSync(path.join(home, 'projects', 'alpha', 'state', 'tests', '1.0.0', 'run-1.log'), 'utf8');
    assert.match(log, /test output of alpha/);
    const served = await fetch(`${url('alpha')}/api/test-log/1.0.0/1`);
    assert.equal(served.status, 200);
    assert.match(await served.text(), /test output of alpha/);
    assert.equal((await fetch(`${url('alpha')}/api/test-log/1.0.0/2`)).status, 404, 'a try that was not run');
    // The build commit carries T1's paths only (Q5).
    await until('Alpha: the build commit', async () => (await rel('alpha', '1.0.0')).git?.build?.status === 'done');
    const committed = git(repos.alpha, 'show', '--name-only', '--format=', 'HEAD').split('\n').filter(Boolean);
    assert.deepEqual(committed, ['src/a.js']);
    assert.match(git(repos.alpha, 'status', '--short'), /\?\? stray\.txt/, 'the stray file stays uncommitted');

    // ── Beta: three failures stop it (Q6), then Try again (Q7) ──
    const b1 = await until('Beta: stopped after 3 failures', async () => { const r = await rel('beta', '1.0.0'); return r.stopped && r; });
    assert.equal(b1.tests.length, 3);
    assert.deepEqual(b1.tests.map((x) => x.exit), [1, 1, 1]);
    assert.equal(b1.stopped.tries, 3);
    assert.equal(b1.stage, 'build');
    const stopText = '1.0.0 stopped: its test command failed 3 times. Try again (jo release retry 1.0.0) or drop it.';
    const BL = lines(b1);
    assert.ok(BL.some((x) => /^Test command failed on 1\.0\.0 \(try 2 of 3\): exit 1 in \d+ s\. T1 goes back to /.test(x)), BL.join('\n'));
    assert.ok(BL.some((x) => x.startsWith('Test command failed (exit 1) on try 1 of 3. Last 50 lines:\ntest output of beta')), 'the developer gets the log tail');
    assert.ok(BL.includes(stopText));
    const bp = await payload('beta');
    const room = bp.state.chat.filter((m) => m.kind === 'stopped-release');
    assert.equal(room.length, 1, 'one Lead room line');
    assert.equal(room[0].text, stopText);
    assert.ok(bp.needs.some((n) => n.kind === 'stopped' && n.id === '1.0.0'), 'a need of the project (N1)');
    await until('the bell rang for the stopped release', async () => fs.existsSync(bell) && /Beta\n(.*\n)*- 1\.0\.0 stopped: /.test(fs.readFileSync(bell, 'utf8')));
    // Who may retry: an agent never (Q7), checked through jo with a real developer token of Eps.
    const byAgent = jo('eps', 'tok-dev', 'A1', 'release', 'retry', '1.0.0');
    assert.equal(byAgent.status, 1);
    assert.ok(byAgent.stderr.includes(RETRY_ONLY_OWNER), byAgent.stderr);
    fs.rmSync(path.join(out, 'fail-beta'));
    const retry = jo('beta', null, null, 'release', 'retry', '1.0.0');
    if (MARK_OFF) {
      t.diagnostic(`agent mark off at nice ${os.getPriority()}: the owner's Try again is refused here, so the run after it is checked only at normal priority`);
      assert.equal(retry.status, 1);
      assert.ok(retry.stderr.includes(RETRY_MARK_OFF), retry.stderr);
      assert.ok((await rel('beta', '1.0.0')).stopped, 'still stopped');
    } else {
      assert.equal(retry.status, 0, retry.stderr);
      assert.match(retry.stdout, /1\.0\.0 goes on: test command now \(try 4 of 6\)\./);
      const b2 = await until('Beta: passes after Try again', async () => { const r = await rel('beta', '1.0.0'); return r.stage === 'knowledge' || r.stage === 'achieved' ? r : null; });
      assert.equal(b2.tests.at(-1).exit, 0);
      assert.ok(lines(b2).some((x) => x.startsWith('Test command for 1.0.0 started (try 4 of 6)')));
    }

    // ── Gamma: no test command -> stopped at once (Q6) ──
    const g = await until('Gamma: stopped for no test command', async () => { const r = await rel('gamma', '1.0.0'); return r.stopped && r; });
    assert.equal(g.stopped.why, 'no test command');
    assert.equal(g.tests ?? undefined, undefined, 'nothing ran');
    const gp = await payload('gamma');
    assert.equal(gp.state.chat.find((m) => m.kind === 'stopped-release').text, '1.0.0 stopped: Gamma has no test command. Set one in Settings > QAQC, then Try again.');

    // ── Delta: an owner bug on an achieved Quick release opens its patch at once (Q8) ──
    const bug = jo('delta', null, null, 'chat', 'The total is off by one', '--kind', 'bug');
    assert.equal(bug.status, 0, bug.stderr);
    const patch = await until('Delta: patch 1.0.1', async () => (await rel('delta', '1.0.1')));
    assert.equal(patch.kind, 'patch');
    assert.equal(patch.parent, '1.0.0');
    assert.equal(patch.failures[0].title, 'The total is off by one');
    assert.equal(patch.qaqcMode.mode, 'quick', 'the patch keeps Quick (M8)');
    assert.ok(!(await payload('delta')).state.agents.some((x) => x.role === 'qaqc'), 'no QAQC bug job');

    // ── Eps: jo task done refusals (Q3), T1 stays open ──
    const td = (tok, ag, ...a) => jo('eps', tok, ag, 'task', 'done', 'T1', ...a);
    const refused = (x, text) => { assert.equal(x.status, 1, `${x.stdout}${x.stderr}`); assert.ok(x.stderr.includes(text), `${text}\n got: ${x.stderr}`); };
    refused(td('tok-dev', 'A1'), 'Quick T1 needs --paths: every file it changed, by exact path.');
    refused(td('tok-dev', 'A1', '--paths', 'src/*.js'), 'Path "src/*.js" has a wildcard: name each file');
    refused(td('tok-dev', 'A1', '--paths', '/x/y'), 'Path "/x/y" must be inside the repository');
    refused(td('tok-dev', 'A1', '--paths', 'src/a.js', 'nope/thing'), 'Path "nope/thing" matches nothing');
    refused(td('tok-dev2', 'A3', '--paths', 'src/a.js'), '--paths is only for a Quick release\'s T1; tasks own their paths from jo task add.');
    refused(td('tok-dev2', 'A3'), 'jo task done is for a Quick release\'s T1; a task of a Normal or Full release is done when your job finishes done.');
    const e = await payload('eps');
    assert.deepEqual(e.state.releases.map((r) => r.tasks[0].status), ['doing', 'doing'], 'T1 stays open');
    // The Q9 refusals, exit 1, nothing stored.
    const f = (name, v) => { const p2 = path.join(dir, name); fs.writeFileSync(p2, JSON.stringify(v)); return p2; };
    refused(jo('eps', 'tok-tm', 'A2', 'task', 'add', '--title', 'More', '--paths', 'src/'), '1.0.0 is Quick: it has one task, T1.');
    refused(jo('eps', 'tok-tm', 'A2', 'task', 'add', '--title', 'More', '--paths', 'src/', '--blocker', 'T1 needs it'), '1.0.0 is Quick: it has one task, T1.');
    refused(jo('eps', 'tok-tm', 'A2', 'qaqc', 'plan', '--file', f('aspects.json', [{ id: 'behaviour', title: 'B', why: 'w' }])), '1.0.0 is Quick: it has no QAQC plan; the test command checks it');
    refused(jo('eps', 'tok-tm', 'A2', 'ops', 'plan', '--file', f('ops.json', [{ title: 'x', what: 'y', verify: 'z' }])), '1.0.0 is Quick: it has no release operations.');
    refused(jo('eps', 'tok-dev', 'A1', 'remark', '--to', 'task-manager', 'which file?'), '1.0.0 is Quick: there is no task manager or QAQC; send it to the product owner.');
    refused(jo('eps', 'tok-dev', 'A1', 'remark', '--to', 'qaqc', 'check this'), '1.0.0 is Quick: there is no task manager or QAQC; send it to the product owner.');
    const e2 = (await payload('eps')).state.releases[0];
    assert.equal(e2.tasks.length, 1);
    assert.deepEqual(e2.qaqcPlan, []);
    assert.equal(e2.ops, null);
    assert.ok(!e2.thread.some((m) => m.kind === 'remark'), 'no remark stored');
  } finally {
    eng.kill('SIGTERM');
    await new Promise((r) => (eng.exitCode != null ? r() : eng.on('exit', r)));
  }
});

// The owner's Try again and the refusals the scratch engine cannot reach from an agent session (the owner actor as
// lib/server.mjs builds it once the owner rule placed the sender).
test('jo release retry: the owner only, 3 more tries, the refusals in order (Q7)', () => {
  const OWNER = { kind: 'owner', origin: 'owner' };
  const cfg = { test: 'npm test', name: 'Alpha', projectId: 'alpha' };
  const s = newState();
  const r = makeRelease({ id: '1.0.0', title: 'Small' });
  Object.assign(r, { stage: 'build', qaqcMode: QUICK(), testMax: 3, tests: [1, 2, 3].map((n) => ({ n, exit: 1, ms: 5, at: new Date().toISOString(), log: `tests/1.0.0/run-${n}.log` })), stopped: { at: new Date().toISOString(), why: 'the test command failed 3 times', tries: 3 } });
  r.tasks.push(T1('todo'));
  s.releases.push(r);
  assert.throws(() => apply(s, 'release.retry', { version: '1.0.0' }, { kind: 'owner', origin: 'unmarked (agent mark off)' }, { cfg }), { message: RETRY_MARK_OFF });
  assert.throws(() => apply(s, 'release.retry', { version: '1.0.0' }, { kind: 'agent', id: 'A1', role: 'developer' }, { cfg }), { message: RETRY_ONLY_OWNER });
  assert.throws(() => apply(s, 'release.retry', { version: '1.9.0' }, OWNER, { cfg }), { message: 'No release 1.9.0.' });
  assert.throws(() => apply(s, 'release.retry', { version: '1.0.0' }, OWNER, { cfg: { ...cfg, test: null } }), { message: 'No test command: set one in Settings > QAQC first.' });
  assert.ok(r.stopped, 'a refusal changes nothing');
  const got = apply(s, 'release.retry', { version: '1.0.0' }, OWNER, { cfg });
  assert.equal(got.line, '1.0.0 goes on: test command now (try 4 of 6).');
  assert.equal(r.stopped, null);
  assert.equal(r.testMax, 6);
  assert.deepEqual(r.testRun, { status: 'due', n: 4, pid: null, started_at: null });
  assert.equal(r.thread.at(-1).text, '1.0.0 goes on: test command now (try 4 of 6).');
  assert.throws(() => apply(s, 'release.retry', { version: '1.0.0' }, OWNER, { cfg }), { message: '1.0.0 is not stopped.' });
  r.stage = 'dropped';
  assert.throws(() => apply(s, 'release.retry', { version: '1.0.0' }, OWNER, { cfg }), { message: '1.0.0 was dropped.' });
});

test('jo task done while the test command runs is refused; a second done replaces the paths (Q3)', () => {
  const cfg = { test: 'npm test', projectId: 'alpha' };
  const s = newState();
  const r = makeRelease({ id: '1.0.0', title: 'Small' });
  Object.assign(r, { stage: 'build', qaqcMode: QUICK(), testMax: 3 });
  r.tasks.push(T1('doing', { agent: 'A1' }));
  s.releases.push(r);
  s.agents.push({ id: 'A1', role: 'developer', job: 'build', release: '1.0.0', task: 'T1', status: 'running', token: 't', runs: 1 });
  const dev = { kind: 'agent', id: 'A1', role: 'developer' };
  apply(s, 'task.done', { task: 'T1', paths: 'src/a.js' }, dev, { cfg });
  assert.deepEqual(r.tasks[0].paths, ['src/a.js']);
  r.testRun = { status: 'running', n: 1, pid: 1, started_at: new Date().toISOString() };
  assert.throws(() => apply(s, 'task.done', { task: 'T1', paths: 'src/b.js' }, dev, { cfg }), { message: 'The test command of 1.0.0 is running: wait for its result.' });
  r.testRun = null;
  apply(s, 'task.done', { task: 'T1', paths: 'src/b.js,src/c.js' }, dev, { cfg });
  assert.deepEqual(r.tasks[0].paths, ['src/b.js', 'src/c.js'], 'the list is replaced');
});
