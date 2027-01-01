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
import { execFile, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

// 1.8.0 C3 (F197): inside an owner-test run /bin/ps is denied and the run's own ps (OT_PS) lists its processes. The test
// engines here and this file's own runTests calls use it through the tests-only JO_TESTS_PS, which lib/lead.mjs reads
// once when it loads: so it is set before the lib/ files are imported (test/test-env.mjs removed every JO_ variable).
// Outside a run JO_TESTS_PS stays unset and lib/lead.mjs uses /bin/ps.
if (/^\/[^\0]*\/ps$/.test(process.env.OT_PS ?? '')) process.env.JO_TESTS_PS = process.env.OT_PS;
const { apply, RETRY_MARK_OFF, RETRY_ONLY_OWNER } = await import('../lib/commands.mjs');
const lead = await import('../lib/lead.mjs');
// R1 (1.8.1, F203): a count of ps -o command= lines takes the command after any leading spaces. The run's ps of 1.8.0
// (the live runner until the owner restarts) leaves 4 before each line, /bin/ps none.
const SLEEP_LINE = (tag) => `^ */bin/sleep 600\\.${tag}$`;
// A count of ps -A -o command= lines matching a grep pattern; null when ps did not answer (inside an owner-test run the
// run's ps can say "busy" under load): a ps that failed is never read as 0 found. Async so polling gone() in this
// process never blocks the event loop while lib/lead.mjs runProcs().sweep() runs (1.11.0 Q1/Q2).
const psCount = (pattern) => new Promise((ok) => {
  execFile('/bin/sh', ['-c', `out=$(ps -A -o command=) || exit 9; printf '%s\\n' "$out" | grep -c '${pattern}'`], { encoding: 'utf8', timeout: 10_000, maxBuffer: 64 * 1024 * 1024, killSignal: 'SIGKILL' }, (e, out) => {
    if (e && (e.code !== 1 || e.killed || e.signal)) return ok(null);
    ok(String(out ?? '').trim());
  });
});
const psCountNow = async (pattern) => { for (let i = 0; i < 40; i++) { const c = await psCount(pattern); if (c != null) return c; await sleep(250); } return null; };
// 1.9.0 C9 (F209), 1.11.0 Q2 (F220): the gate for "nothing of the run is left" is one overall limit of 60 s; the time
// it took is printed and 10 s stays the product's target: a miss is printed, never a fail.
const GONE_LIMIT_MS = 60_000;
const GONE_TARGET_MS = 10_000;
async function gone(what, done, t0 = Date.now()) {
  const end = t0 + GONE_LIMIT_MS;
  while (Date.now() < end && !(await done())) await sleep(200);
  const ms = Date.now() - t0;
  const ok = await done();
  console.log(`${what}: ${ok ? 'nothing left' : 'still left'} after ${ms} ms${ok && ms > GONE_TARGET_MS ? ' (target 10 s missed)' : ''}`);
  return { ok, ms };
}
const { createProject } = await import('../lib/projects.mjs');
const { markOff } = await import('../lib/runner.mjs');
const { makeRelease, newState, openStore } = await import('../lib/store.mjs');

const HERE = path.dirname(fileURLToPath(import.meta.url));
// Q1 (1.10.0, F217): the scratch engine's sender lookup limit (JO_ORIGIN_MS, tests only; the live engine keeps 1000 ms).
// At 10 s the owner's retry was refused 1 whole run in 3 under load; 60 s as test/agent-origin.test.mjs. One overall
// limit for the retry case: a refusal for the lookup alone is sent again while it lasts.
const ORIGIN_TEST_MS = 60_000;
const ORIGIN_LATE_TEST = 'not known within 60 s';
const RETRY_LIMIT_MS = 240_000;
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

test('Quick releases on a scratch engine: build, test command, stop, retry, bug patch, refusals (Q1-Q9)', { timeout: 600_000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-quick-'));
  const out = path.join(dir, 'out'); // the stand-in test command writes here: outside every repository
  fs.mkdirSync(out);
  const home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ owner: 'Owner', demo: false }, null, 2) + '\n');
  // The nice comes from perl, not ps: inside an owner-test run ps asks the engine and can answer empty under load (1.8.1).
  const testCmd = (id) => `/usr/bin/perl -e 'print getpriority(0, 0)' > '${out}/nice-${id}.txt'; echo "test output of ${id}"; test ! -f '${out}/fail-${id}'`;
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
  const { eng, port } = await engineOn((p) => spawn(process.execPath, [path.join(HERE, '../lib/engine.mjs')], { env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(p), JO_HTTPS_PORT: '0', JO_CLAUDE_BIN: path.join(HERE, 'fake-claude.mjs'), JO_TICK_MS: '300', JO_BELL_CMD: `echo "$BELL_TEXT" >> '${bell}'`, FAKE_PLAN: plan, JO_ORIGIN_MS: String(ORIGIN_TEST_MS) }), stdio: 'ignore' }));
  const url = (id) => `http://127.0.0.1:${port}/p/${id}`;
  const payload = async (id) => (await (await fetch(`${url(id)}/api/state`)).json());
  const rel = async (id, v) => (await payload(id)).state.releases.find((r) => r.id === v);
  const until = async (what, fn, ms = 120_000) => { const end = Date.now() + ms; let last; while (Date.now() < end) { try { last = await fn(); if (last) return last; } catch (e) { last = e; } await sleep(250); } throw new Error(`timed out: ${what} (${last?.message ?? JSON.stringify(last)?.slice(0, 400)})`); };
  const jo = (id, token, agent, ...args) => spawnSync(process.execPath, [path.join(HERE, '../bin/jo.mjs'), ...args], { env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_URL: url(id), ...(token ? { JO_TOKEN: token, JO_AGENT: agent } : {}) }), encoding: 'utf8', timeout: ORIGIN_TEST_MS + 60_000 });
  const logLines = () => { try { return fs.readFileSync(path.join(home, 'engine.log'), 'utf8').split('\n').filter(Boolean); } catch { return []; } };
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
    assert.ok(L.some((x) => /^Test command passed on 1\.0\.0 \(try 1 of 3\): exit 0 in (\d+ s|\d+ min( \d+ s)?)\.$/.test(x)), L.join('\n'));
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
    assert.ok(BL.some((x) => /^Test command failed on 1\.0\.0 \(try 2 of 3\): exit 1 in (\d+ s|\d+ min( \d+ s)?)\. T1 goes back to /.test(x)), BL.join('\n'));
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
    // The owner's Try again from this tokenless test process (1.10.0 Q1, F217): the engine places the sender within
    // ORIGIN_TEST_MS; a call refused only because the lookup ran out ("not known within 60 s", the exact line) is sent
    // again until RETRY_LIMIT_MS is spent. Any other answer is the result. Nothing asserts how long it took.
    const retryEnd = Date.now() + RETRY_LIMIT_MS;
    let retry;
    for (;;) {
      const n = logLines().length;
      retry = jo('beta', null, null, 'release', 'retry', '1.0.0');
      if (retry.status === 0 || MARK_OFF) break;
      const line = await until('the refusal line of release.retry', async () => logLines().slice(n).find((l) => l.includes('release.retry 1.0.0 refused: tokenless sender is ')), 30_000).catch(() => null);
      if (line?.endsWith(`release.retry 1.0.0 refused: tokenless sender is ${ORIGIN_LATE_TEST}`) && Date.now() < retryEnd) { t.diagnostic(`retry: ${line}; sending again`); continue; }
      break;
    }
    if (MARK_OFF) {
      t.diagnostic(`agent mark off at nice ${os.getPriority()}: the owner's Try again is refused here, so the run after it is checked only at normal priority`);
      assert.equal(retry.status, 1);
      assert.ok(retry.stderr.includes(RETRY_MARK_OFF), retry.stderr);
      assert.ok((await rel('beta', '1.0.0')).stopped, 'still stopped');
    } else {
      // C10: the engine's own line says why a tokenless sender was refused (agent, or not known within 60 s)
      const why = () => fs.readFileSync(path.join(home, 'engine.log'), 'utf8').split('\n').filter((l) => / refused: tokenless sender is /.test(l)).join('\n');
      assert.equal(retry.status, 0, `${retry.stderr}\n${why()}`);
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

// 1.7.1 K1: orch stopping during a try is never a result. One project, a test command that sleeps about 8 s and starts
// a setsid child (K2); the engine is stopped while the try runs by SIGTERM three times, then SIGINT, then SIGKILL, and
// started again each time: nothing is stored, no failure line, no remark, the K1 log line (not after SIGKILL, which no
// process can catch), the same try 1 starts again, and at its start nothing of the old run is alive. Then it passes on
// try 1 and nothing of it is left 10 s later.
test('K1: a stop is not a failed try; the same try runs again at the next start (SIGTERM x3, SIGINT, SIGKILL)', { timeout: 300_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-k1-'));
  const home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ owner: 'Owner', demo: false }, null, 2) + '\n');
  const starts = path.join(dir, 'starts.txt');
  const tag = `${process.pid % 1000}${Date.now() % 100000}`; // unique to this run, compared whole (1.2.3 F121)
  const mine = `[s]leep [0-9]*\\.${tag}$`;
  // At its start the command counts what of an earlier run is still alive, then starts a setsid child and sleeps.
  const cmd = `n=$(ps -A -o command= | grep -c '${mine}'); echo "start $n" >> '${starts}'; perl -e 'use POSIX; setsid(); exec "/bin/sleep", "600.${tag}"' & sleep 8.${tag}; true`; // the sh line itself must not end with the tag
  const repo = makeRepo(dir, 'kilo');
  createProject(home, { id: 'kilo', name: 'Kilo', repo, settings: { ship: false, commit: false, qaqcMode: 'quick', test: cmd } });
  const st = openStore(path.join(home, 'projects', 'kilo', 'state'), { project: true });
  st.state.setup = { done: true };
  st.state.engine.paused = false;
  const r0 = makeRelease({ id: '1.0.0', title: 'Small' });
  Object.assign(r0, { stage: 'build', doc: 'knowledge/releases/1.0.0/index.html', qaqcMode: QUICK(), testMax: 3, planned_tasks: 1 });
  r0.stages.build = { started_at: new Date().toISOString(), ended_at: null };
  r0.tasks.push(T1('done', { paths: ['src/a.js'], done_at: new Date().toISOString() }));
  st.state.releases.push(r0);
  st.save();
  const plan = path.join(dir, 'plan.json');
  fs.writeFileSync(plan, JSON.stringify({ i: 0, calls: [], steps: Array(50).fill({ do: 'done' }) }));
  const stateFile = path.join(home, 'projects', 'kilo', 'state', 'state.json');
  const disk = () => JSON.parse(fs.readFileSync(stateFile, 'utf8')).releases.find((r) => r.id === '1.0.0');
  const startLines = () => (fs.existsSync(starts) ? fs.readFileSync(starts, 'utf8').split('\n').filter(Boolean) : []);
  const engineLog = () => fs.readFileSync(path.join(home, 'engine.log'), 'utf8');
  const leftovers = () => psCount(mine); // null: ps did not answer, never read as none left
  const until = async (what, fn, ms = 90_000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(100); } throw new Error(`timed out: ${what}`); };
  const start = () => engineOn((p) => spawn(process.execPath, [path.join(HERE, '../lib/engine.mjs')], { env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(p), JO_HTTPS_PORT: '0', JO_CLAUDE_BIN: path.join(HERE, 'fake-claude.mjs'), JO_TICK_MS: '300', FAKE_PLAN: plan }), stdio: 'ignore' }));
  const K1 = 'kilo test 1.0.0 try 1 stopped: orch stopped; it runs again at the next start';
  let eng = null;
  try {
    const stops = ['SIGTERM', 'SIGTERM', 'SIGTERM', 'SIGINT', 'SIGKILL'];
    for (const [i, sig] of stops.entries()) {
      ({ eng } = await start());
      await until(`start ${i + 1} of the try`, () => startLines().length === i + 1);
      assert.equal(startLines()[i], 'start 0', `nothing of the earlier run alive at start ${i + 1}`);
      await sleep(1200); // the setsid child is seen (looks every 500 ms)
      const before = engineLog().split('\n').filter((l) => l.endsWith(K1)).length;
      const exited = new Promise((ok) => eng.on('exit', ok));
      eng.kill(sig);
      await exited;
      eng = null;
      const r = disk();
      assert.equal(r.tests ?? undefined, undefined, `${sig}: nothing stored for the try`);
      assert.ok(!r.thread.some((m) => /^Test command failed/.test(m.text)), `${sig}: no failure line`);
      assert.ok(!r.thread.some((m) => m.to === 'developer' || /^Test command failed \(exit/.test(m.text)), `${sig}: no remark`);
      assert.equal(r.tasks[0].status, 'done', `${sig}: T1 stays done`);
      assert.ok(!r.stopped, `${sig}: the release is not stopped`);
      assert.equal(r.testRun?.n, 1, `${sig}: the same try is still due`);
      const after = engineLog().split('\n').filter((l) => l.endsWith(K1)).length;
      if (sig === 'SIGKILL') {
        assert.equal(after, before, 'SIGKILL: no line (nothing can catch it)');
        assert.notEqual(await psCountNow(mine), '0', 'SIGKILL: the old run is still going until the next start');
      } else {
        assert.equal(after, before + 1, `${sig}: the K1 line once`);
        await until(`${sig}: the run's processes ended`, async () => (await leftovers()) === '0', 10_000);
      }
    }
    ({ eng } = await start());
    const r = await until('the try passes after the stops', () => { const x = disk(); return x.tests?.length ? x : null; }, 120_000);
    assert.deepEqual(startLines(), Array(6).fill('start 0'), 'six starts, each with nothing of an earlier run alive');
    assert.deepEqual(r.tests.map((x) => [x.n, x.exit]), [[1, 0]], 'try 1 passed, stored once');
    assert.equal(r.thread.filter((m) => /^Test command for 1\.0\.0 started \(try 1 of 3\)/.test(m.text)).length, 6, 'the usual start line at each start');
    assert.ok(r.thread.some((m) => /^Test command passed on 1\.0\.0 \(try 1 of 3\)/.test(m.text)));
    assert.ok((await gone('K1: K2 after the passed try', async () => (await leftovers()) === '0')).ok, 'K2: nothing of the run 60 s after its end');
  } finally {
    if (eng) { const gone = new Promise((ok) => (eng.exitCode != null ? ok() : eng.on('exit', ok))); eng.kill('SIGTERM'); await gone; }
    spawnSync('/usr/bin/pkill', ['-KILL', '-f', `\\.${tag}$`]);
  }
});

// 1.7.1 K2: nothing outlives a test run. runTests with a 3 s limit (tests only, as QAQC drove it): a process that left
// the run's group (perl setsid, a detached node spawn) is ended after the end (target 10 s, gate 60 s: C9), at the limit and at a normal
// exit 0, and the result stays the command's exit; an unrelated process with the same command line, started outside
// the run, stays alive. Each case 5 times (K2 check: 5 of 5).
test('K2: every process of a run ends after its end (target 10 s, limit 60 s: setsid, detached, exit 0); others stay', { timeout: 1_500_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-k2-'));
  const tagBase = `${process.pid % 1000}${Date.now() % 100000}`;
  const count = (tag) => psCount(SLEEP_LINE(tag));
  const setsid = (tag) => `perl -e 'use POSIX; setsid(); exec "/bin/sleep", "600.${tag}"' &`;
  const cases = {
    'setsid, limit': (tag) => [`${setsid(tag)} sleep 60`, 124],
    // node never passes the mark (fd 3) to its children, so this one is found by tree only (the known limit): its
    // parent lives until a 15 s limit, as a look inside an owner-test run can take seconds under load (1.8.1 R3)
    'detached node, limit': (tag) => [`'${process.execPath}' -e 'require("child_process").spawn("/bin/sleep", ["600.${tag}"], { detached: true, stdio: "ignore" }).unref(); setTimeout(() => {}, 60000)'; sleep 60`, 124, 15_000],
    'setsid, exit 0': (tag) => [`${setsid(tag)} sleep 1; exit 0`, 0], // sh stays 1 s so orch can see the child
  };
  const others = [];
  const k2Times = [];
  try {
    for (const [name, make] of Object.entries(cases)) {
      for (let i = 0; i < 5; i++) {
        const tag = `${tagBase}${name.length}${i}`;
        // the same command line, started outside the run: never the run's
        const other = spawn('/bin/sleep', [`600.${tag}`], { stdio: 'ignore', detached: true });
        others.push(other);
        const [cmd, want, limit = 3000] = make(tag);
        const s = newState();
        const r = makeRelease({ id: '1.0.0', title: 'Small' });
        Object.assign(r, { stage: 'build', qaqcMode: QUICK(), testMax: 3 });
        r.tasks.push(T1('done'));
        r.testRun = { status: 'due', n: 1, pid: null, started_at: null };
        s.releases.push(r);
        const stateDir = path.join(dir, `${name.replace(/\W+/g, '-')}-${i}`);
        fs.mkdirSync(stateDir, { recursive: true });
        const cfg = { test: cmd, repo: dir, stateDir, testLimitMs: limit, projectId: 'k2' };
        await new Promise((ok) => lead.runTests(cfg, s, { save: ok }));
        assert.equal(r.tests?.[0]?.exit, want, `${name} #${i + 1}: the result is the command's exit`);
        const g = await gone(`K2 ${name} #${i + 1}`, async () => (await count(tag)) === '1');
        k2Times.push({ name, n: i + 1, ms: g.ms, ok: g.ok });
        assert.equal(await psCountNow(SLEEP_LINE(tag)), '1', `${name} #${i + 1}: only the process outside the run is left ${g.ms} ms after the end (limit 60 s)`);
        assert.equal(other.exitCode, null, `${name} #${i + 1}: the unrelated sleep still runs`);
        try { process.kill(other.pid, 0); } catch { assert.fail(`${name} #${i + 1}: the unrelated sleep was ended`); }
        other.kill('SIGKILL');
      }
    }
    const maxMs = Math.max(...k2Times.map((x) => x.ms));
    const metTarget = k2Times.filter((x) => x.ok && x.ms <= GONE_TARGET_MS).length;
    console.log(`K2 summary: ${k2Times.filter((x) => x.ok).length}/${k2Times.length} within 60 s gate, ${metTarget}/${k2Times.length} met 10 s target, max ${maxMs} ms`);
  } finally {
    for (const o of others) { try { o.kill('SIGKILL'); } catch {} }
    spawnSync('/usr/bin/pkill', ['-KILL', '-f', `^/bin/sleep 600\\.${tagBase}`]);
  }
});

test('K2: one look takes in children by parent and group, drops reused and gone pids, never the engine', () => {
  const { growRun, killRun, psTable } = lead;
  const table = psTable([
    '  100     1   100 Ss   Sun Dec 27 14:42:01 2026',
    '  101   100   100 S    Sun Dec 27 14:42:02 2026', // child of the sh
    '  102     1   102 Ss   Sun Dec 27 14:42:03 2026', // setsid after its parent 101... seen through 103 below
    '  103   101   103 S    Sun Dec 27 14:42:03 2026', // left the group, parent still a member
    '  104   103   103 Z    Sun Dec 27 14:42:04 2026', // a zombie of 103
    '  200     1   200 S    Sun Dec 27 10:00:00 2026', // someone else's
    '  300   100   300 S    Sun Dec 27 14:42:05 2026', // the engine itself (self) never joins
  ].join('\n'));
  const procs = new Map([[100, null], [555, 'Sun Dec 27 14:00:00 2026']]);
  assert.equal(growRun(procs, table, 300), true);
  assert.deepEqual([...procs.keys()].sort((a, b) => a - b), [100, 101, 103, 104], 'by parent or group; 555 gone; never 200 or self');
  assert.equal(procs.get(100), 'Sun Dec 27 14:42:01 2026', 'the sh gets its start at the first look');
  procs.set(200, 'Sat Dec 26 09:00:00 2026'); // a member's pid now used by another, later process
  growRun(procs, table, 300);
  assert.ok(!procs.has(200), 'a reused pid is dropped, never ended');
  // killRun ends only live members with the same start: here every one is a pid that is not ours, so it must not
  // signal any; checked with a table whose starts never match a real process.
  const fake = new Map([[process.pid, 'x'], [1, 'x']]);
  assert.deepEqual(killRun(fake, new Map([[process.pid, { start: 'x' }], [1, { start: 'x' }]])), [], 'never itself or pid 1');
  assert.deepEqual(killRun(new Map([[104, table.get(104).start]]), table), [], 'a zombie is not signalled');
});

// R1 (1.8.1): every ps reader here and in lib/lead.mjs reads a line whether or not it starts with spaces.
test('R1: ps readers take the command and the columns after any leading spaces', () => {
  const tag = `${process.pid % 1000}${Date.now() % 100000}`;
  const lines = `    /bin/sleep 600.${tag}\n/bin/sleep 600.${tag}\n  /bin/sleep 600.${tag}0\nx /bin/sleep 600.${tag}\n`;
  const n = spawnSync('/bin/sh', ['-c', `grep -c '${SLEEP_LINE(tag)}'`], { input: lines, encoding: 'utf8' }).stdout.trim();
  assert.equal(n, '2', 'with 4 spaces and with none; never another tag or another command');
  const at = 'Sun Dec 27 14:42:01 2026';
  for (const pad of ['', ' ', '    ']) {
    const t = lead.psTable(`${pad}100 1 100 Ss ${at}\n${pad}  101   100   100 S    ${at}\n`);
    assert.deepEqual([...t.keys()], [100, 101], `pad ${JSON.stringify(pad)}`);
    assert.deepEqual(t.get(101), { ppid: 100, pgid: 100, zombie: false, start: at });
  }
});

// R3 (1.8.1, F203): the run's mark. lsof -F pfa answers: only a holder at fd 3 for writing counts, never this engine.
test('R3: the mark\'s holders are those with it at fd 3 for writing; adopted only if started since the run', () => {
  const out = ['p500', 'f3', 'aw', 'p501', 'f4', 'aw', 'p502', 'f3', 'ar', 'p503', 'f1', 'aw', 'f3', 'au', `p${process.pid}`, 'f3', 'aw', 'p1', 'f3', 'aw', ''].join('\n');
  assert.deepEqual([...lead.markHolders(out)].sort(), [500, 503]);
  const since = Date.parse('Sun Dec 27 14:42:01 2026');
  const table = new Map([[500, { start: 'Sun Dec 27 14:42:01 2026', zombie: false }], [503, { start: 'Sun Dec 27 14:30:00 2026', zombie: false }], [504, { start: 'Sun Dec 27 14:43:00 2026', zombie: true }]]);
  const procs = new Map();
  assert.equal(lead.adoptHolders(procs, table, new Set([500, 503, 504, 505]), since), true);
  assert.deepEqual([...procs], [[500, 'Sun Dec 27 14:42:01 2026']], 'an older process that opened it later, a zombie and a gone pid never join');
  assert.equal(lead.adoptHolders(procs, table, new Set([500]), since), false, 'nothing new');
});

// R3: a setsid child that no look saw (its parent left before the first look after its start: inside an owner-test run
// the run's ps can take seconds) still holds the mark at fd 3 and is ended by the end sweep (target 10 s, gate 60 s: C9), 5 of 5. With
// the looks this slow and no mark the child lives on (F203 OT10).
test('R3: the end sweep ends a setsid child no look saw, by the mark (target 10 s, limit 60 s)', { timeout: 420_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-r3-'));
  const tagBase = `${process.pid % 1000}${Date.now() % 100000}`;
  try {
    for (let i = 0; i < 5; i++) {
      const tag = `${tagBase}${i}`;
      const mark = path.join(dir, `run-${i}.mark`);
      const fd = fs.openSync(mark, 'wx', 0o600);
      const t0 = Date.now();
      // the sh waits until after the first look (50 ms), starts the setsid child and leaves at once
      const sh = spawn('/bin/sh', ['-c', `sleep 0.6; perl -e 'use POSIX; setsid(); exec "/bin/sleep", "600.${tag}"' & sleep 0.3; true`], { detached: true, stdio: ['ignore', 'ignore', 'ignore', fd] });
      fs.closeSync(fd);
      const procs = lead.runProcs(sh.pid, path.join(dir, `run-${i}.pids`), { lookMs: 600_000, mark, since: t0 });
      await new Promise((ok) => sh.on('exit', ok));
      await sleep(300);
      const left = () => psCount(SLEEP_LINE(tag));
      assert.equal(await psCountNow(SLEEP_LINE(tag)), '1', `#${i + 1}: the setsid child runs after its parent left`);
      // outside a run /bin/ps answers at once, so the first look (50 ms) is over before the child starts; inside one the
      // run's ps may take long enough to see it, which proves nothing either way
      if (!process.env.JO_TESTS_PS) {
        const child = Number(spawnSync('/usr/bin/pgrep', ['-f', SLEEP_LINE(tag)], { encoding: 'utf8' }).stdout.trim());
        assert.ok(child > 1 && !procs.procs.has(child), `#${i + 1}: no look saw it`);
      }
      const t1 = Date.now();
      await procs.sweep();
      const leftAtEnd = (await psCountNow(SLEEP_LINE(tag))) !== '0'; // the sweep ended at its own limit with the child still there (a loaded run)
      const g = await gone(`R3 #${i + 1}`, async () => (await left()) === '0', t1);
      assert.ok(g.ok, `#${i + 1}: still left ${g.ms} ms after the end (limit 60 s)`);
      // the mark goes when the sweep saw nothing left; a sweep that ended first keeps it for the next start (lib/lead.mjs)
      if (leftAtEnd) console.log(`R3 #${i + 1}: the sweep ended with the child still there; mark ${fs.existsSync(mark) ? 'kept' : 'gone'}`);
      else assert.ok(!fs.existsSync(mark), `#${i + 1}: the mark goes once nothing of the run is left`);
    }
  } finally {
    spawnSync('/usr/bin/pkill', ['-KILL', '-f', `^/bin/sleep 600\\.${tagBase}`]);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// 1.11.0 Q1: sweep sends SIGTERM first, then SIGKILL after a short grace (1 to 2 s), even when a setsid child ignores SIGTERM.
test('Q1: end sweep sends SIGTERM then SIGKILL after grace (1 to 2 s) for a SIGTERM-ignoring setsid child', { timeout: 120_000 }, async () => {
  assert.ok(lead.RUN_GRACE_MS >= 1000 && lead.RUN_GRACE_MS <= 2000, `RUN_GRACE_MS ${lead.RUN_GRACE_MS} must be 1 to 2 s`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-q1-'));
  const tag = `${process.pid % 1000}${Date.now() % 100000}`;
  const gotTerm = path.join(dir, 'got-term');
  const script = path.join(dir, `stubborn-${tag}.pl`);
  // A setsid child that records SIGTERM and keeps sleeping until SIGKILL ends it (sleep 600 while 1 survives EINTR).
  fs.writeFileSync(script, `use POSIX; setsid(); $SIG{TERM} = sub { open my $f, ">", "${gotTerm}"; print $f "term\\n"; close $f; }; sleep 600 while 1;\n`);
  const pat = `[s]tubborn-${tag}\\.pl`;
  try {
    const s = newState();
    const r = makeRelease({ id: '1.0.0', title: 'Small' });
    Object.assign(r, { stage: 'build', qaqcMode: QUICK(), testMax: 3 });
    r.tasks.push(T1('done'));
    r.testRun = { status: 'due', n: 1, pid: null, started_at: null };
    s.releases.push(r);
    const stateDir = path.join(dir, 'state');
    fs.mkdirSync(stateDir, { recursive: true });
    const cfg = { test: `/usr/bin/perl '${script}' & sleep 1; exit 0`, repo: dir, stateDir, testLimitMs: 10_000, projectId: 'q1' };
    await new Promise((ok) => lead.runTests(cfg, s, { save: ok }));
    assert.equal(r.tests?.[0]?.exit, 0);
    const g = await gone('Q1 stubborn setsid', async () => (await psCount(pat)) === '0');
    assert.ok(g.ok, `Q1 stubborn setsid still left after ${g.ms} ms (limit 60 s)`);
    assert.ok(fs.existsSync(gotTerm), 'Q1: the child received SIGTERM before SIGKILL');
  } finally {
    spawnSync('/usr/bin/pkill', ['-KILL', '-f', `stubborn-${tag}\\.pl`]);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// 1.7.1 K1 review: stopTests leaves the stopped try "running" in the state for the next start; a tick that still comes
// in this engine's last seconds never starts it again. Last in this file: stopTests is for the whole process.
test('K1: after stopTests nothing is stored, the K1 line once, and a later tick starts nothing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-k1u-'));
  const tag = `${process.pid % 1000}${Date.now() % 100000}`;
  const s = newState();
  const r = makeRelease({ id: '1.0.0', title: 'Small' });
  Object.assign(r, { stage: 'build', qaqcMode: QUICK(), testMax: 3 });
  r.tasks.push(T1('done'));
  r.testRun = { status: 'due', n: 1, pid: null, started_at: null };
  s.releases.push(r);
  const cfg = { test: `sleep 30.${tag}; true`, repo: dir, stateDir: dir, projectId: 'k1' };
  const logs = [];
  let saves = 0;
  assert.equal(lead.runTests(cfg, s, { save: () => saves++, log: (l) => logs.push(l) }).length, 1);
  await sleep(700);
  lead.stopTests((l) => logs.push(l));
  await sleep(300);
  assert.equal(r.tests, undefined, 'nothing stored');
  assert.equal(saves, 0, 'no end was written');
  assert.deepEqual([r.testRun.status, r.testRun.n], ['running', 1], 'the same try, for the next start');
  assert.ok(!r.thread.some((m) => /^Test command failed/.test(m.text)));
  assert.deepEqual(logs.filter((l) => /stopped/.test(l)), ['k1 test 1.0.0 try 1 stopped: orch stopped; it runs again at the next start']);
  assert.deepEqual(lead.runTests(cfg, s, { log: (l) => logs.push(l) }), [], 'a tick after the stop starts nothing');
  assert.equal(r.thread.filter((m) => /^Test command for 1\.0\.0 started/.test(m.text)).length, 1);
  assert.equal(spawnSync('/bin/sh', ['-c', `ps -A -o command= | grep -c '[s]leep 30\\.${tag}'`], { encoding: 'utf8' }).stdout.trim(), '0', 'the run is ended');
});

// 1.8.0 C3: the ps of the Quick test runner. Unset (the live engine) or not an absolute path: /bin/ps by full path;
// JO_TESTS_PS an absolute path: that program, read once when lib/lead.mjs loads.
test('C3: JO_TESTS_PS picks the test runner\'s ps; unset means /bin/ps', () => {
  assert.equal(lead.testsPs({}), '/bin/ps');
  assert.equal(lead.testsPs({ JO_TESTS_PS: '' }), '/bin/ps');
  assert.equal(lead.testsPs({ JO_TESTS_PS: 'ps' }), '/bin/ps', 'not a path from PATH');
  assert.equal(lead.testsPs({ JO_TESTS_PS: 'run/.bin/ps' }), '/bin/ps', 'not a relative path');
  assert.equal(lead.testsPs({ JO_TESTS_PS: '/tmp/run/.bin/ps' }), '/tmp/run/.bin/ps');
  assert.equal(lead.PS_BIN, process.env.JO_TESTS_PS ? process.env.JO_TESTS_PS : '/bin/ps', 'this file: the run\'s ps inside an owner-test run, else /bin/ps');
  const load = (extra) => spawnSync(process.execPath, ['--input-type=module', '-e', `const m = await import(${JSON.stringify(new URL('../lib/lead.mjs', import.meta.url).href)}); console.log(m.PS_BIN);`], { env: cleanEnv({ JO_TESTS_PS: '', ...extra }), encoding: 'utf8', timeout: 60_000 }).stdout.trim();
  assert.equal(load({}), '/bin/ps', 'an engine with JO_TESTS_PS unset uses /bin/ps');
  assert.equal(load({ JO_TESTS_PS: '/tmp/x/ps' }), '/tmp/x/ps');
});
