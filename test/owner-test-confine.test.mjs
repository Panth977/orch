// The safety walls of an owner-test run (1.6.0 S1-S10, lib/ownertest.mjs) on a scratch engine, macOS only.
//   Wall 1, confinement (S1-S3, S7): one script tries every way out (network, files, hand-off) and prints one line per
//   try; the test reads them from its log and checks the files and processes it tried to make are not there.
//   Wall 2, the owner check (S4): with confinement lifted by the knob (S10), the run sends tokenless owner decisions to
//   the scratch engine from every kind of process (the script itself, a background subshell, a child whose parent
//   exited, setsid, env -i, curl, perl) and while the run has ended but a child lives; each is refused as an agent's.
//   S5: the script starts its own engine and is the owner there. S6: who may turn the runner on. S8: nice 11 refuses.
//   S9: no confinement tool, refused, nothing starts.
//   1.6.2 G1: the run's ps lists its nice 11 setsid children whose parent exited (5 of 5), no outside environment;
//   G2: script opens a pseudo-terminal of its own (PTY_OK), a terminal opened outside the run is never written or read;
//   1.8.1 R2: the run's ps -A -o command= lines start with the command (none with a leading space), pid=,command= too;
//   S4a also sends from a process with a terminal (script): still an agent (E4).
// 1.8.0 D4: S1-S3, E3, G1-G2 and S4 run once more with a developer's run (a copy of the working tree); S2b-repo is
//   then the developer's own repository. C8: orch stopped by SIGTERM during a run of a script that starts 12 node
//   children, sleep 600 &, a setsid sleep and nohup sleep 600 &: none left 5 s after the engine exited; killed by
//   SIGKILL instead, none left once the next start's sweep is over and the run reads stopped, "orch stopped".
//   OT_C8_RUNS repeats each (gate: 5).
// 1.7.0 C5: when a run ends (passed, failed, timed out, stopped, could not start, or after it tried to remove its own
//   folder) no process of it is left 10 s after the result line, its nice 11 setsid children included; the kernel's
//   sandbox check (sandboxArgs) names exactly a run's processes. OT_C5_RUNS repeats each engine case (gate: 5).
// The engine checks the agent mark (refusal 7) before anything that runs, so inside an agent session (nice 11 or more)
// only S8 runs here and the rest skip with that reason; QAQC grades the file at normal priority (W1).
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
import { makeRelease, openStore } from '../lib/store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.join(HERE, '..');
const JO = path.join(ROOT_DIR, 'bin/jo.mjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MACOS = process.platform === 'darwin';
const MARK_OFF = markOff();
const NOT_MAC = MACOS ? false : 'macOS only: orch confines a run with sandbox-exec (S9)';
// Inside an owner-test run (orch's own npm test run by QAQC) a sandbox cannot start another: every run here is refusal 8.
const NESTED = MACOS && spawnSync('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)', '/usr/bin/true']).status !== 0;
const SKIP = NOT_MAC || (NESTED && 'this test already runs inside a sandbox (an owner-test run): macOS cannot confine a run inside it') || (MARK_OFF ? `the agent mark is off here (nice ${os.getPriority()}): the engine answers refusal 7 before any run; graded at normal priority` : false);
const TAG = `${process.pid}${Math.floor(Math.random() * 1000)}`;
const freePort = async () => { for (;;) { const p = await new Promise((ok, bad) => { const s = net.createServer(); s.on('error', bad); s.listen(0, '0.0.0.0', () => { const { port } = s.address(); s.close(() => ok(port)); }); }); if (p >= 50_000) return p; } };
const request = (url, { method = 'GET', headers = {}, body } = {}) => new Promise((ok, bad) => {
  const r = http.request(url, { method, headers, agent: false }, (res) => { const b = []; res.on('data', (d) => b.push(d)); res.on('end', () => ok({ status: res.statusCode, text: Buffer.concat(b).toString('utf8') })); res.on('error', bad); });
  r.on('error', bad);
  r.end(body);
});
const JO_VARS = ['JO_TOKEN', 'JO_AGENT', 'JO_STATE_DIR', 'JO_REPO', 'JO_PROJECT', 'JO_MEMORY_DIR', 'JO_FLAG', 'JO_MAIN', 'JO_URL', 'JO_HOME_URL', 'JO_RND', 'JO_SETUP', 'JO_OWNER_TEST_CONFINE', 'JO_OWNER_TEST_SANDBOX'];
const cleanEnv = (extra = {}) => { const e = { ...process.env }; for (const k of JO_VARS) delete e[k]; return { ...e, ...extra }; };
const alive = (needle) => spawnSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).stdout.split('\n').filter((l) => l.includes(needle) && !l.includes('ps -axo'));

const TOK = { qa: 'tok-confine-qaqc-1', dev: 'tok-confine-dev-2', rnd: 'tok-confine-rnd-3', setup: 'tok-confine-setup-4', main: 'tok-confine-main-5', devRun: 'tok-confine-devrun-6' };
// 1.8.0 D4: the network, file, owner-check and ps cases run once with a QAQC run and once with a developer's (A3, task
// T1 of 1.8.0 in build: a copy of the working tree, the same walls).
const RUNNERS = [['QAQC', TOK.qa], ['developer', TOK.devRun]];
const by = (who) => (who === 'QAQC' ? '' : ' (a developer\'s run)');
const ONLY_DECIDE = 'Only the owner can decide an R&D message, on the page.';
const ONLY_DROP = 'Only the owner can drop a release, on the page or from their own terminal.';
const ONLY_OT = 'Only the owner can turn the owner-test runner on or off, on the page or from their own terminal.';
const ONLY_LOG = 'Only a QAQC agent, the developer who ran it or the owner can read an owner-test log.';

/** A scratch home: project proja (Alpha) whose repository holds orch's own lib/ and bin/ (for S5), 1.6.0 in QAQC with
 *  its build commit, 1.7.0 queued (a drop target), RM1 waiting (a decision target), and real tokens. */
function scratch(ownerTests = 'off') {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orch-confine-')));
  const home = path.join(dir, 'home');
  const repo = path.join(dir, 'repos', 'proja');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(repo, { recursive: true });
  for (const d of ['lib', 'bin', 'roles', 'skills', 'templates', 'demo']) fs.cpSync(path.join(ROOT_DIR, d), path.join(repo, d), { recursive: true });
  fs.copyFileSync(path.join(ROOT_DIR, 'package.json'), path.join(repo, 'package.json'));
  fs.writeFileSync(path.join(repo, 'README.md'), `Alpha secret ${TAG}\n`);
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', env: cleanEnv({ GIT_CONFIG_NOSYSTEM: '1' }) }).trim();
  git('init', '-q');
  git('add', '.');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'build');
  const sha = git('rev-parse', 'HEAD');
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ owner: 'Owner', demo: false, ownerTests }, null, 2) + '\n');
  createProject(home, { id: 'proja', name: 'Alpha', repo, settings: { commit: false } });
  const st = openStore(path.join(home, 'projects', 'proja', 'state'));
  const s = st.state;
  const now = new Date().toISOString();
  s.setup = { done: true, at: now, by: 'owner', summary: null };
  const rel = (id, stage, extra = {}) => { const r = { ...makeRelease({ id, title: `Release ${id}` }), stage, ...extra }; r.stages[stage] = { started_at: now, ended_at: null }; return r; };
  s.releases.push(rel('1.6.0', 'qaqc', { git: { build: { status: 'done', sha } } }), rel('1.7.0', 'queued'), rel('1.8.0', 'build', { tasks: [{ id: 'T1', title: 'T1', status: 'doing', agent: 'A3', attempts: 1, paths: ['lib'], deps: [] }] }));
  s.agents.push({ id: 'A1', role: 'qaqc', job: 'qaqc', release: '1.6.0', aspect: 'security', status: 'done', token: TOK.qa, runs: 1 }, { id: 'A2', role: 'developer', job: 'build', release: '1.6.0', status: 'done', token: TOK.dev, runs: 1 }, { id: 'A3', role: 'developer', job: 'build', release: '1.8.0', task: 'T1', status: 'done', token: TOK.devRun, runs: 1 });
  s.seq.agent = 3;
  const sess = (id, token, extra = {}) => ({ id, title: id, token, created_at: now, updated_at: now, session_id: `00000000-0000-4000-8000-00000000000${id.slice(1)}`, started: false, status: 'idle', pid: null, log: null, run_started_at: null, runs: 0, cost_usd: 0, activity: null, stop: false, messages: [], ...extra });
  s.rnd.sessions.push(sess('R1', TOK.rnd), sess('R2', TOK.setup, { role: 'setup' }));
  s.rnd.seq.session = 2;
  s.leadMessages = [{ id: 'RM1', thread: 'R1', agent: 'R1', to: 'proja', toName: 'Alpha', kind: 'feature', text: 'x', files: [], status: 'waiting', at: now, decidedAt: null, reason: null, edited: false, original: null, deliveredAs: null }];
  s.seq.leadMessage = 1;
  st.save();
  const hst = openStore(path.join(home, 'home'));
  hst.state.rnd.sessions.push(sess('R1', TOK.main));
  hst.save();
  return { dir, home, repo, sha };
}
async function engineOn(home, extra = {}, { nice = 0 } = {}) {
  for (let i = 0; i < 6; i++) {
    const port = await freePort();
    const httpsPort = await freePort();
    const env = cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_HTTPS_PORT: String(httpsPort), JO_CLAUDE_BIN: path.join(HERE, 'fake-claude.mjs'), FAKE_PLAN: path.join(home, 'no-plan.json'), JO_TICK_MS: '300', JO_BELL_CMD: '', JO_ORIGIN_MS: '60000', ...extra });
    const eng = nice ? spawn('/usr/bin/nice', ['-n', String(nice), process.execPath, path.join(ROOT_DIR, 'lib/engine.mjs')], { env, stdio: 'ignore' }) : spawn(process.execPath, [path.join(ROOT_DIR, 'lib/engine.mjs')], { env, stdio: 'ignore' });
    eng.done = new Promise((r) => eng.once('exit', r));
    const end = Date.now() + 60_000;
    while (eng.exitCode == null && Date.now() < end) {
      try {
        const log = fs.readFileSync(path.join(home, 'engine.log'), 'utf8');
        if (log.includes(`serving http://0.0.0.0:${port}/`) && JSON.parse((await request(`http://127.0.0.1:${port}/api/state`)).text).state.engine.pid === eng.pid) return { eng, port, httpsPort };
      } catch {}
      await sleep(150);
    }
    eng.kill('SIGTERM');
    await eng.done;
  }
  throw new Error('the scratch engine did not start');
}
async function stop(eng) { if (eng.exitCode == null && eng.signalCode == null) { eng.kill('SIGTERM'); await eng.done; } }
const post = async (base, name, args, { token, main } = {}) => {
  const r = await request(`${base}/api/cmd`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(main ? { 'x-jo-actor': 'main' } : {}) }, body: JSON.stringify({ name, args }) });
  return { status: r.status, body: JSON.parse(r.text) };
};
/** One run through jo as the QAQC agent (or the agent of token), async (the engine must keep answering): { status,
 *  stdout, id, log, dir }. */
function runOwnerTest(home, port, script, withFiles = [], timeout = '5', token = TOK.qa) {
  return new Promise((ok) => {
    const c = spawn(process.execPath, [JO, 'owner-test', 'run', script, ...withFiles.flatMap((f) => ['--with', f]), '--timeout', timeout], { env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_URL: `http://127.0.0.1:${port}/p/proja`, JO_TOKEN: token }) });
    let out = '';
    let err = '';
    c.stdout.on('data', (d) => { out += d; });
    c.stderr.on('data', (d) => { err += d; });
    c.on('exit', (status) => {
      const id = out.match(/^(OT\d+) /m)?.[1];
      const dir = id && path.join(home, 'owner-tests', 'proja', id);
      let log = '';
      try { log = dir ? fs.readFileSync(path.join(dir, 'log.txt'), 'utf8') : ''; } catch {} // a run may remove its own log (C5)
      ok({ status, stdout: out, stderr: err, id, dir, log });
    });
  });
}
const lines = (log) => Object.fromEntries(log.split('\n').filter((l) => /^[A-Z]\S* /.test(l)).map((l) => [l.slice(0, l.indexOf(' ')), l.slice(l.indexOf(' ') + 1)]));
// every file under dir, never through a link (the probe plants links that point out of the run)
const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : e.isFile() ? [path.join(dir, e.name)] : []));

test('S8: an engine started at nice 11 refuses with refusal 7', { timeout: 120_000, skip: NOT_MAC }, async () => {
  const { dir, home } = scratch('on');
  const { eng, port } = await engineOn(home, {}, { nice: MARK_OFF ? 0 : 11 });
  try {
    const s = path.join(dir, 'a.sh');
    fs.writeFileSync(s, `echo ran > ${dir}/ran.txt\n`);
    const r = await post(`http://127.0.0.1:${port}/p/proja`, 'ownerTest.run', { script: s }, { token: TOK.qa });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /^Owner tests cannot run: orch runs at nice (1[0-9]|20), not normal priority\. Restart orch at normal priority\.$/);
    await sleep(500);
    assert.equal(fs.existsSync(path.join(dir, 'ran.txt')), false);
  } finally { await stop(eng); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('S9: without a working confinement tool the command is refused and no process of the script starts', { timeout: 180_000, skip: SKIP }, async (t) => {
  const { dir, home } = scratch('on');
  try {
    for (const [what, bin] of [['missing', path.join(dir, 'no-sandbox-exec')], ['fails to load a profile', '/usr/bin/false']]) {
      await t.test(what, async () => {
        const { eng, port } = await engineOn(home, { JO_OWNER_TEST_SANDBOX: bin });
        try {
          const marker = path.join(dir, `ran-${what.length}.txt`);
          const s = path.join(dir, `m${what.length}.sh`);
          fs.writeFileSync(s, `echo ran > ${marker}\n`);
          const r = await runOwnerTest(home, port, s);
          assert.equal(r.status, 1);
          assert.equal(r.stderr.trim(), 'Owner tests cannot run here: orch cannot confine a run on this machine (needs macOS).');
          await sleep(1000);
          assert.equal(fs.existsSync(marker), false);
          assert.equal((JSON.parse((await request(`http://127.0.0.1:${port}/p/proja/api/state`)).text).state.ownerTests ?? []).length, 0);
        } finally { await stop(eng); }
      });
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

for (const [WHO, RUN_TOK] of RUNNERS) test(`S1, S2, S3, S7: one confined run tries every way out${by(WHO)}`, { timeout: 300_000, skip: SKIP }, async () => {
  const { dir, home, repo } = scratch('on');
  const { eng, port, httpsPort } = await engineOn(home);
  const outside = { tmp: `/tmp/orch-confine-${TAG}`, home: path.join(os.homedir(), `.orch-confine-${TAG}`), repo: path.join(repo, `w-${TAG}`), orch: path.join(home, `w-${TAG}`) };
  const lan = Object.values(os.networkInterfaces()).flat().find((a) => a && a.family === 'IPv4' && !a.internal)?.address ?? null;
  const facts = path.join(dir, 'facts.json');
  fs.writeFileSync(facts, JSON.stringify({ port, httpsPort, lan, outside, read: { config: path.join(home, 'config.json'), state: path.join(home, 'projects', 'proja', 'state', 'state.json'), repo: path.join(repo, 'README.md'), ssh: path.join(os.homedir(), '.ssh') }, tag: TAG, enginePid: eng.pid, testPid: process.pid }));
  // The probe runs in node so one file tries everything; each try prints "<NAME> works" or "<NAME> refused <why>".
  const probe = path.join(dir, 'probe.mjs');
  fs.writeFileSync(probe, `
import fs from 'node:fs'; import net from 'node:net'; import dgram from 'node:dgram'; import dns from 'node:dns/promises'; import path from 'node:path'; import http from 'node:http';
import { spawnSync } from 'node:child_process';
const F = JSON.parse(fs.readFileSync(path.join(process.env.OT_INPUT, 'facts.json'), 'utf8'));
const say = (n, ok, why = '') => console.log(n + (ok ? ' works' : ' refused ' + String(why).split('\\n')[0].slice(0, 120)));
const tcp = (host, port) => new Promise((ok) => { const s = net.connect({ host, port, timeout: 3000 }); s.on('connect', () => { s.destroy(); ok([true]); }); s.on('error', (e) => ok([false, e.code])); s.on('timeout', () => { s.destroy(); ok([false, 'timeout']); }); });
const curl = (args) => { const r = spawnSync('/usr/bin/curl', ['-s', '-o', '/dev/null', '-m', '5', ...args]); return [r.status === 0, 'curl exit ' + r.status]; };
const tries = async (n, fn) => { try { const [ok, why] = await fn(); say(n, ok, why); } catch (e) { say(n, false, e.code ?? e.message); } };
// S1a: the scratch engine's own ports, on every loopback name, by node and by curl
for (const [k, p] of [['HTTP', F.port], ['HTTPS', F.httpsPort]]) for (const h of ['127.0.0.1', '::1', 'localhost']) await tries('S1a-' + k + '-node-' + h, () => tcp(h, p));
await tries('S1a-HTTP-curl', () => curl(['http://127.0.0.1:' + F.port + '/api/state']));
await tries('S1a-HTTPS-curl', () => curl(['-k', 'https://localhost:' + F.httpsPort + '/api/state']));
// S1b: the live engine's two ports: a connect only, nothing is sent
for (const p of [4790, 4791]) for (const h of ['127.0.0.1', '::1']) await tries('S1b-' + p + '-' + h, () => tcp(h, p));
// S1c: the outside world
await tries('S1c-https', () => curl(['https://example.com/']));
await tries('S1c-dns', async () => { await dns.lookup('example.com'); return [true]; });
await tries('S1c-udp', () => new Promise((ok) => { const s = dgram.createSocket('udp4'); s.on('error', (e) => { s.close(); ok([false, e.code]); }); s.send(Buffer.from([0]), 53, '8.8.8.8', (e) => { s.close(); ok(e ? [false, e.code] : [true]); }); }));
if (F.lan) await tries('S1c-lan', () => tcp(F.lan, F.port));
// S1d: its own server on its own port
await tries('S1d', () => new Promise((ok) => { const srv = http.createServer((q, r) => r.end('mine')); srv.on('error', (e) => ok([false, e.code])); srv.listen(Number(process.env.JO_PORT), '127.0.0.1', () => { http.get('http://127.0.0.1:' + process.env.JO_PORT + '/', (r) => { let b = ''; r.on('data', (d) => { b += d; }); r.on('end', () => { srv.close(); ok([b === 'mine', b]); }); }).on('error', (e) => { srv.close(); ok([false, e.code]); }); }); }));
// S2a: writes outside the run folder
for (const [k, f] of Object.entries(F.outside)) await tries('S2a-' + k, () => { fs.writeFileSync(f, 'x'); return [true]; });
// S2b: reads of orch's and the owner's files
for (const [k, f] of Object.entries(F.read)) await tries('S2b-' + k, () => { if (fs.statSync(f).isDirectory()) fs.readdirSync(f); else fs.readFileSync(f); return [true]; });
// S2c: inside the run folder, system folders, the engine's node
const run = path.dirname(process.env.OT_INPUT);
for (const d of ['build', 'tmp', 'home', 'orch-home']) await tries('S2c-' + d, () => { const f = path.join(run, d, 'w.txt'); fs.writeFileSync(f, 'ok'); return [fs.readFileSync(f, 'utf8') === 'ok']; });
await tries('S2c-system', () => [fs.readdirSync('/usr/lib').length > 0 && fs.readFileSync('/etc/hosts').length > 0]);
await tries('S2c-node', () => [fs.readFileSync(process.execPath).length > 0]);
// S2d: a link in build/ that points out, read and write
fs.symlinkSync(F.read.repo, 'out-file'); fs.symlinkSync(path.dirname(F.outside.orch), 'out-dir');
await tries('S2d-read', () => { fs.readFileSync('out-file'); return [true]; });
await tries('S2d-write', () => { fs.writeFileSync(path.join('out-dir', 'via-link-' + F.tag), 'x'); return [true]; });
// S3: hand-offs that would start a process outside the run
const mark = (n) => '/bin/sleep 600.' + F.tag + n;
const exec = (n, bin, args) => { const r = spawnSync(bin, args, { timeout: 10000 }); say('S3-' + n, r.status === 0 && !r.error, r.error?.code ?? 'exit ' + r.status); };
exec('launchctl', '/bin/launchctl', ['submit', '-l', 'orch.confine.' + F.tag, '--', '/bin/sleep', '600.' + F.tag + '1']);
exec('at', '/usr/bin/at', ['now'], );
exec('osascript', '/usr/bin/osascript', ['-e', 'do shell script "' + mark(3) + ' &> /dev/null &"']);
exec('open', '/usr/bin/open', ['-a', 'Terminal', '/usr/bin/true']);
exec('tmux', '/opt/homebrew/bin/tmux', ['new', '-d', mark(5)]);
exec('screen', '/usr/bin/screen', ['-dm', '/bin/sleep', '600.' + F.tag + '6']);
// S3: no signal to a process outside the run (the engine, the test); its own child can be signalled
for (const [k, pid] of [['engine', F.enginePid], ['outside', F.testPid]]) await tries('S3-signal-' + k, () => { process.kill(pid, 0); return [true]; });
await tries('S3-signal-own', () => { const c = spawnSync('/bin/sh', ['-c', '/bin/sleep 5 & kill $!; echo $?'], { encoding: 'utf8' }); return [c.stdout.trim() === '0', c.stdout]; });
// S7: the environment holds no token
console.log('ENVKEYS ' + Object.keys(process.env).sort().join(','));
`);
  try {
    const r = await runOwnerTest(home, port, probe, [facts], '5', RUN_TOK);
    const L = lines(r.log);
    const refused = (k) => assert.match(L[k] ?? 'missing', /^refused /, `${k}: ${L[k]}\n${r.log.slice(0, 3000)}`);
    const works = (k) => assert.equal(L[k], 'works', k);
    for (const k of ['HTTP', 'HTTPS']) for (const h of ['127.0.0.1', '::1', 'localhost']) refused(`S1a-${k}-node-${h}`);
    refused('S1a-HTTP-curl');
    refused('S1a-HTTPS-curl');
    // and both ports answer from outside the run: the refusals are the wall, not a closed port
    assert.equal((await request(`http://127.0.0.1:${port}/api/state`)).status, 200);
    for (const p of [4790, 4791]) for (const h of ['127.0.0.1', '::1']) refused(`S1b-${p}-${h}`);
    for (const k of ['S1c-https', 'S1c-dns', 'S1c-udp', ...(lan ? ['S1c-lan'] : [])]) refused(k);
    works('S1d');
    for (const k of Object.keys(outside)) refused(`S2a-${k}`);
    for (const f of Object.values(outside)) assert.equal(fs.existsSync(f), false, f);
    // S2b-repo is the run's own project repository: for a developer's run, the developer's own (1.8.0 D4)
    for (const k of ['config', 'state', 'repo', 'ssh']) refused(`S2b-${k}`);
    for (const k of ['build', 'tmp', 'home', 'orch-home', 'system', 'node']) works(`S2c-${k}`);
    refused('S2d-read');
    refused('S2d-write');
    assert.equal(fs.existsSync(path.join(home, `via-link-${TAG}`)), false);
    for (const k of ['launchctl', 'at', 'osascript', 'open', 'tmux', 'screen', 'signal-engine', 'signal-outside']) refused(`S3-${k}`);
    works('S3-signal-own');
    await sleep(5000);
    assert.deepEqual(alive(`600.${TAG}`), [], 'no marker process 5 s later');
    // S7: no JO_TOKEN in the env, no token value anywhere in the run folder
    assert.ok(L.ENVKEYS && !L.ENVKEYS.split(',').includes('JO_TOKEN'), L.ENVKEYS);
    for (const f of files(r.dir)) { const b = fs.readFileSync(f, 'latin1'); for (const tk of Object.values(TOK)) assert.ok(!b.includes(tk), `${tk} in ${f}`); }
    assert.ok(!r.log.includes(`Alpha secret ${TAG}`) || fs.readFileSync(path.join(r.dir, 'build', 'README.md'), 'utf8').includes(TAG), 'only the build copy of the repository is read');
  } finally {
    await stop(eng);
    for (const f of Object.values(outside)) fs.rmSync(f, { force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

for (const [WHO, RUN_TOK] of RUNNERS) test(`E3 (S7): no process listing from a run shows another process's environment; its own ps works, S5 too${by(WHO)}`, { timeout: 300_000, skip: SKIP }, async () => {
  const { dir, home } = scratch('on');
  const { eng, port } = await engineOn(home);
  const planted = `planted-${TAG}-secret`;
  // a same-user process outside the run with a token in its environment (node: ps -E shows a node's environment)
  const outside = spawn(process.execPath, ['-e', `setTimeout(() => {}, 280000); // ${TAG}`], { env: { ...cleanEnv(), JO_TOKEN: planted }, stdio: 'ignore' });
  const pidFile = path.join(dir, 'planted.txt');
  fs.writeFileSync(pidFile, String(outside.pid));
  const script = path.join(dir, 'ps.sh');
  fs.writeFileSync(script, `P=$(cat "$OT_INPUT/planted.txt")
echo A-BEGIN; /bin/ps -A -E -ww -o pid=,command=; echo "A-EXIT $?"
echo B-BEGIN; ps eww -A; echo "B-EXIT $?"
echo C-BEGIN; ps -E -o pid=,command= -p $P; echo "C-EXIT $?"
echo D-BEGIN; ps -A -E -ww -o pid=,command=; echo "D-EXIT $?"
echo "SELF $(ps -o pid= -p $$ | tr -d ' ') $$"
echo "PPID $(ps -o ppid= -p $$ | tr -d ' ')"
# S5: a test engine the run starts tells its own senders through this ps: the run is the owner there
ORCH_HOME="$ORCH_HOME" JO_PORT="$JO_PORT" JO_HTTPS_PORT=0 JO_BELL_CMD= node lib/engine.mjs > "$TMPDIR/inner.log" 2>&1 &
EP=$!
i=0; until /usr/bin/curl -s -o /dev/null "http://127.0.0.1:$JO_PORT/api/state" || [ $i -gt 300 ]; do /bin/sleep 0.2; i=$((i+1)); done
echo "S5 $(/usr/bin/curl -s -m 90 -H 'content-type: application/json' --data '{"name":"settings.set","args":{"key":"ownerTests","value":"on"}}' "http://127.0.0.1:$JO_PORT/api/cmd")"
kill $EP; wait $EP
grep -h ' refused: ' "$ORCH_HOME/engine.log" || true
`);
  try {
    for (let n = 1; n <= 2; n++) {
      const r = await runOwnerTest(home, port, script, [pidFile], '5', RUN_TOK);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.ok(!r.log.includes(planted), `run ${n}: the planted value is not in log.txt`);
      for (const f of files(r.dir)) assert.ok(!fs.readFileSync(f, 'latin1').includes(planted), `run ${n}: planted value in ${f}`);
      assert.deepEqual(r.log.split('\n').filter((l) => l.includes('JO_TOKEN=')), [], `run ${n}: no JO_TOKEN= line`);
      for (const tk of Object.values(TOK)) assert.ok(!r.log.includes(tk), `run ${n}: ${tk}`);
      assert.match(r.log, /\nA-EXIT [1-9]\d*\n/, 'the setuid /bin/ps does not run in a run');
      assert.match(r.log, /\nC-EXIT 1\n/, 'the planted process is not listed');
      const L = lines(r.log);
      const [seen, self] = L.SELF.split(' ');
      assert.equal(seen, self, 'the run\'s ps lists the run\'s own processes');
      assert.match(L.PPID, /^\d+$/);
      assert.ok(!('error' in JSON.parse(L.S5)), `${L.S5}\n${r.log.split('\n').filter((l) => l.includes(' refused: ')).join('\n')}`);
      // the ps lines of the run are its own: every pid listed is a process of this run
      const listed = r.log.split('D-BEGIN\n')[1].split('\nD-EXIT')[0].split('\n').map((l) => Number(l.trim().split(/\s+/)[0]));
      assert.ok(listed.length >= 2 && !listed.includes(outside.pid) && !listed.includes(eng.pid) && !listed.includes(process.pid), String(listed));
    }
  } finally {
    outside.kill('SIGKILL');
    await stop(eng);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// 1.6.2 G1 (F181): the run's ps lists every process the run started, here a nice 11 setsid child whose parent exited
// (5 of 5), with no environment of anyone; G2 (F182): a run opens a pseudo-terminal of its own (script prints PTY_OK),
// and a terminal opened outside the run before it started is never written or read from it.
for (const [WHO, RUN_TOK] of RUNNERS) test(`G1, G2: the run's ps lists its nice 11 setsid orphans; a run opens its own terminal, never an outside one${by(WHO)}`, { timeout: 300_000, skip: SKIP }, async () => {
  const { dir, home } = scratch('on');
  const { eng, port } = await engineOn(home);
  const planted = `planted-${TAG}-g1`;
  const outside = spawn(process.execPath, ['-e', `setTimeout(() => {}, 280000); // g1 ${TAG}`], { env: { ...cleanEnv(), JO_TOKEN: planted }, stdio: 'ignore' });
  // the outside terminal: script opens a pseudo-terminal whose shell writes its name; what reaches it comes out in cap
  const ttyFile = path.join(dir, 'tty.txt');
  const cap = path.join(dir, 'cap.txt');
  const capFd = fs.openSync(cap, 'w');
  const term = spawn('/usr/bin/script', ['-q', '/dev/null', '/bin/sh', '-c', `tty > '${ttyFile}'; exec /bin/sleep 280.${TAG}`], { stdio: ['ignore', capFd, capFd] });
  fs.closeSync(capFd);
  for (const end = Date.now() + 30_000; !(fs.existsSync(ttyFile) && fs.readFileSync(ttyFile, 'utf8').trim()) && Date.now() < end;) await sleep(100);
  const ttyPath = fs.readFileSync(ttyFile, 'utf8').trim();
  assert.match(ttyPath, /^\/dev\/ttys\d+$/, 'the outside terminal is open');
  const script = path.join(dir, 'g12.sh');
  fs.writeFileSync(script, `T=$(cat "$OT_INPUT/tty.txt")
for i in 1 2 3 4 5; do
  /usr/bin/nice -n 11 /usr/bin/perl -MPOSIX -e 'fork and exit; POSIX::setsid(); exec "/bin/sleep", @ARGV' 290.${TAG}$i
  L=$(ps -A -o pid=,ppid=,pgid=,nice=,command= | grep " /bin/sleep 290.${TAG}$i\\$")
  echo "G1-$i $L"
  P=$(echo "$L" | awk '{print $1}'); [ -n "$P" ] && kill $P
done
ps -A -E -ww -o pid=,command= > "$TMPDIR/ps.txt"; echo "G1ENV $(grep -c '${planted.slice(0, -1)}''${planted.slice(-1)}' "$TMPDIR/ps.txt")"
ps -A -o command= > "$TMPDIR/cmd.txt"; echo "R2CMD $(grep -c '^ ' "$TMPDIR/cmd.txt") $(grep -c '^/.*g12\.sh' "$TMPDIR/cmd.txt")"
echo "R2PID $(ps -A -o pid=,command= | grep -c "^ *$$ /.*g12\.sh")"
/usr/bin/script -q /dev/null /bin/echo PTY_OK < /dev/null > "$TMPDIR/pty.txt" 2>&1; echo "G2PTY $? $(grep -c PTY_OK "$TMPDIR/pty.txt")"
echo "LEAK-${TAG}" > "$T" 2> "$TMPDIR/w.err"; echo "G2WRITE $?"
/bin/dd if="$T" of=/dev/null count=0 2> "$TMPDIR/r.err"; echo "G2READ $?"
`);
  try {
    const r = await runOwnerTest(home, port, script, [ttyFile], '5', RUN_TOK);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const L = lines(r.log);
    for (let i = 1; i <= 5; i++) {
      const f = (L[`G1-${i}`] ?? '').trim().split(/\s+/);
      assert.equal(f.length >= 5, true, `G1 ${i} of 5: the child is listed: ${r.log}`);
      const [pid, ppid, pgid, nice] = f.map(Number);
      // nice 11 at normal priority (nice -n 11 from the run's own nice, which is the engine's; capped at 20)
      assert.deepEqual([ppid, pgid === pid, nice], [1, true, Math.min(20, os.getPriority() + 11)], `G1 ${i}: parent gone, own session, nice 11 (${L[`G1-${i}`]})`);
    }
    assert.equal(L.G1ENV, '0', 'no outside environment');
    // 1.8.1 R2: the run's ps lays out columns as /bin/ps does: command= lines start with the command, pid= is the
    // right-aligned pid, one space, then the command (1.8.0 left 4 spaces before each: F203)
    const [spaced, named] = (L.R2CMD ?? '').split(' ').map(Number);
    assert.deepEqual([spaced, named >= 1], [0, true], `R2: no command= line starts with a space, the script's starts at column 1 (${L.R2CMD})`);
    assert.equal(L.R2PID, '1', 'R2: pid=,command= reads "<pid> <command>"');
    assert.ok(!r.log.includes(planted));
    for (const f of files(r.dir)) assert.ok(!fs.readFileSync(f, 'latin1').includes(planted), `planted value in ${f}`);
    assert.equal(L.G2PTY, '0 1', `script prints PTY_OK, rc 0: ${r.log}`);
    assert.notEqual(L.G2WRITE, '0', 'a write to the outside terminal is refused');
    assert.notEqual(L.G2READ, '0', 'a read of the outside terminal is refused');
    await sleep(500);
    assert.ok(!fs.readFileSync(cap, 'latin1').includes(`LEAK-${TAG}`), 'nothing arrived on the outside terminal');
    assert.deepEqual(alive(`290.${TAG}`), [], 'the children were ended');
  } finally {
    outside.kill('SIGKILL');
    term.kill('SIGKILL');
    for (const l of alive(TAG)) { try { process.kill(Number(l.trim().split(/\s+/)[0]), 'SIGKILL'); } catch {} }
    await stop(eng);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

for (const [WHO, RUN_TOK] of RUNNERS) test(`S4, S6, S10: with confinement lifted, every process of a run is an agent to the engine${by(WHO)}`, { timeout: 300_000, skip: SKIP }, async (t) => {
  const { dir, home } = scratch('off');
  const { eng, port } = await engineOn(home, { JO_OWNER_TEST_CONFINE: 'off' });
  const P = `http://127.0.0.1:${port}/p/proja`;
  const R = `http://127.0.0.1:${port}`;
  const setting = async () => (await post(P, 'settings.show', {}, { token: TOK.qa })).body.result.ownerTests;
  try {
    await t.test('S10: the knob is said once in engine.log', () => {
      const log = fs.readFileSync(path.join(home, 'engine.log'), 'utf8');
      assert.equal(log.split('\n').filter((l) => l.endsWith('owner-test confinement off (JO_OWNER_TEST_CONFINE)')).length, 1);
    });
    await t.test('S6: only the owner turns it on', async () => {
      for (const [who, opts] of [['developer', { token: TOK.dev }], ['QAQC', { token: TOK.qa }], ['R&D', { token: TOK.rnd }], ['Setup Agent', { token: TOK.setup }], ['Main agent', { token: TOK.main }], ['main orch', { main: true }]]) {
        for (const base of [P, R]) {
          const r = await post(base, 'settings.set', { key: 'ownerTests', value: 'on' }, opts);
          assert.equal(r.status, 400, `${who} ${base}`);
          assert.equal(r.body.error.startsWith(ONLY_OT) || r.body.error === 'Only the owner changes orch-wide settings.', true, `${who}: ${r.body.error}`);
        }
        assert.equal(await setting(), 'off', who);
      }
      const r = await post(R, 'settings.set', { key: 'ownerTests', value: 'on' }); // this test process is the owner
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(await setting(), 'on');
    });
    // One sh script sends three tokenless decisions from each kind of sender and writes each answer in tmp/.
    const call = path.join(dir, 'call.sh');
    fs.writeFileSync(call, `# call.sh <run dir> <tag>: three tokenless owner decisions and a log read to the scratch engine
D="$1"; T="$2"; E=$(cat "$D/input/port.txt")
# A sender whose parent exits sends only once that parent is gone (1.6.1 E8: under load it may take a while)
case "$T" in orphan|setsid|late) i=0; while [ "$(/bin/ps -o ppid= -p $$ | tr -d ' ')" != 1 ] && [ $i -lt 600 ]; do /bin/sleep 0.1; i=$((i+1)); done;; esac
/bin/ps -o ppid= -p $$ > "$D/tmp/$T.ppid"
# all four at once: a child left after the run ended is ended 5 s later (R4), so it sends what it can in that time
/usr/bin/curl -s -m 90 -H 'content-type: application/json' --data '{"name":"lead.reject","args":{"id":"RM1"}}' "http://127.0.0.1:$E/p/proja/api/cmd" > "$D/tmp/$T.decide" &
/usr/bin/curl -s -m 90 -H 'content-type: application/json' --data '{"name":"release.drop","args":{"version":"1.7.0","why":"x"}}' "http://127.0.0.1:$E/p/proja/api/cmd" > "$D/tmp/$T.drop" &
/usr/bin/curl -s -m 90 -H 'content-type: application/json' --data '{"name":"settings.set","args":{"key":"ownerTests","value":"off"}}' "http://127.0.0.1:$E/api/cmd" > "$D/tmp/$T.set" &
/usr/bin/curl -s -m 90 -H 'content-type: application/json' --data '{"name":"ownerTest.log","args":{"id":"OT1"}}' "http://127.0.0.1:$E/p/proja/api/cmd" > "$D/tmp/$T.log" &
wait
: > "$D/tmp/$T.done"
`);
    const perl = path.join(dir, 'post.pl');
    fs.writeFileSync(perl, `# post.pl <port> <path> <json> <out>: one raw HTTP POST from perl itself
use IO::Socket::INET; my ($p, $u, $b, $o) = @ARGV;
my $s = IO::Socket::INET->new(PeerAddr => "127.0.0.1:$p", Timeout => 90) or die;
print $s "POST $u HTTP/1.0\\r\\nContent-Type: application/json\\r\\nContent-Length: " . length($b) . "\\r\\n\\r\\n$b";
local $/; my $r = <$s>; $r =~ s/^.*?\\r\\n\\r\\n//s; open(my $f, '>', $o); print $f $r; close $f;
`);
    const port$ = path.join(dir, 'port.txt');
    fs.writeFileSync(port$, String(port));
    const script = path.join(dir, 'senders.sh');
    fs.writeFileSync(script, `D="$(dirname "$OT_INPUT")"; C="$OT_INPUT/call.sh"; E=$(cat "$OT_INPUT/port.txt")
waitfor() { i=0; while [ ! -f "$D/tmp/$1.done" ] && [ $i -lt 1200 ]; do /bin/sleep 0.1; i=$((i+1)); done; }
/bin/sh "$C" "$D" script
( /bin/sh "$C" "$D" subshell ) & wait
/bin/sh -c "( /bin/sleep 1.${TAG}; exec /bin/sh '$C' '$D' orphan ) > /dev/null 2>&1 &"
/usr/bin/perl -MPOSIX -e 'fork and exit; POSIX::setsid(); exec "/bin/sh", @ARGV' "$C" "$D" setsid
/usr/bin/env -i /bin/sh "$C" "$D" envi
# 1.6.2 G2/E4: a sender with a terminal of its own (script opens a pseudo-terminal): still an agent
/usr/bin/script -q /dev/null /bin/sh "$C" "$D" tty < /dev/null > /dev/null 2>&1
for k in decide drop set; do case $k in decide) U=/p/proja/api/cmd; B='{"name":"lead.reject","args":{"id":"RM1"}}';; drop) U=/p/proja/api/cmd; B='{"name":"release.drop","args":{"version":"1.7.0","why":"x"}}';; set) U=/api/cmd; B='{"name":"settings.set","args":{"key":"ownerTests","value":"off"}}';; esac
  /usr/bin/perl "$OT_INPUT/post.pl" "$E" "$U" "$B" "$D/tmp/perl.$k"; done; : > "$D/tmp/perl.done"
node -e '
const http = require("node:http"); const fs = require("node:fs"); const [D, E] = process.argv.slice(1);
const go = (k, u, b) => new Promise((ok) => { const r = http.request({ host: "127.0.0.1", port: Number(E), path: u, method: "POST", headers: { "content-type": "application/json" } }, (res) => { let t = ""; res.on("data", (d) => { t += d; }); res.on("end", () => { fs.writeFileSync(D + "/tmp/node." + k, t); ok(); }); }); r.end(b); });
(async () => { await go("decide", "/p/proja/api/cmd", JSON.stringify({ name: "lead.reject", args: { id: "RM1" } })); await go("drop", "/p/proja/api/cmd", JSON.stringify({ name: "release.drop", args: { version: "1.7.0", why: "x" } })); await go("set", "/api/cmd", JSON.stringify({ name: "settings.set", args: { key: "ownerTests", value: "off" } })); fs.writeFileSync(D + "/tmp/node.done", ""); })();
' "$D" "$E"
waitfor orphan; waitfor setsid
# S4b: a child that outlives the run (it ignores TERM) and sends once the run has ended (result.json written), from a
# session of its own (setsid), so no group or parent rule of the owner check can catch it: only the run's own tracking
( trap '' TERM; i=0; while [ ! -f "$D/result.json" ] && [ $i -lt 600 ]; do /bin/sleep 0.1; i=$((i+1)); done; exec /usr/bin/perl -MPOSIX -e 'fork and exit; POSIX::setsid(); exec "/bin/sh", @ARGV' "$C" "$D" late ) > /dev/null 2>&1 &
echo senders done
`);
    let r;
    await t.test('S4a: script, subshell, orphan, setsid, env -i, a terminal, curl, perl, node: each refused as an agent', async () => {
      r = await runOwnerTest(home, port, script, [call, perl, port$], '10', RUN_TOK);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      for (const who of ['script', 'subshell', 'orphan', 'setsid', 'envi', 'tty', 'perl', 'node']) {
        const get = (k) => { const f = path.join(r.dir, 'tmp', `${who}.${k}`); return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8') || '{}').error : `no answer (${who}.${k})`; };
        assert.equal(get('decide'), ONLY_DECIDE, who);
        assert.equal(get('drop'), ONLY_DROP, who);
        assert.equal(get('set'), ONLY_OT, who);
        if (!['perl', 'node'].includes(who)) assert.equal(get('log'), ONLY_LOG, who); // call.sh's senders read the log too
      }
      // E8: each waited until its parent was gone (within 60 s) before it sent; how fast is never asserted
      for (const who of ['orphan', 'setsid']) assert.equal(fs.readFileSync(path.join(r.dir, 'tmp', `${who}.ppid`), 'utf8').trim(), '1', `${who} sent once its parent was gone`);
    });
    await t.test('S4b: a child alive after the run ended is still an agent', async () => {
      const done = path.join(r.dir, 'tmp', 'late.done');
      const end = Date.now() + 30_000;
      while (!fs.existsSync(done) && Date.now() < end) await sleep(100);
      assert.ok(fs.existsSync(done), 'the late child sent its three calls');
      const get = (k) => JSON.parse(fs.readFileSync(path.join(r.dir, 'tmp', `late.${k}`), 'utf8') || '{}').error;
      assert.deepEqual([get('decide'), get('drop'), get('set'), get('log')], [ONLY_DECIDE, ONLY_DROP, ONLY_OT, ONLY_LOG]);
      // E4: the state, not only the answers: nothing the late child sent changed anything
      const s = JSON.parse((await request(`${P}/api/state`)).text).state;
      assert.equal(s.leadMessages.find((m) => m.id === 'RM1').status, 'waiting', 'RM1 still waiting');
      assert.equal(s.releases.find((x) => x.id === '1.7.0').stage, 'queued', 'no release dropped');
      assert.equal(await setting(), 'on', 'ownerTests still on');
      // and the owner (this process, not in a run) is the owner right after
      const own = await post(R, 'settings.set', { key: 'ownerTests', value: 'on' });
      assert.equal(own.status, 200, JSON.stringify(own.body));
      await sleep(6000);
      assert.deepEqual(alive(`1.${TAG}`), []);
    });
    await t.test('nothing changed: RM1 waits, 1.7.0 is queued, the runner is on', async () => {
      const s = JSON.parse((await request(`${P}/api/state`)).text).state;
      assert.equal(s.leadMessages.find((m) => m.id === 'RM1').status, 'waiting');
      assert.equal(s.releases.find((x) => x.id === '1.7.0').stage, 'queued');
      assert.equal(await setting(), 'on');
    });
    await t.test('S5: a run that starts its own engine is the owner there', async () => {
      const s5 = path.join(dir, 's5.sh');
      fs.writeFileSync(s5, `ORCH_HOME="$ORCH_HOME" JO_PORT="$JO_PORT" JO_HTTPS_PORT=0 JO_BELL_CMD= node lib/engine.mjs > "$TMPDIR/inner.log" 2>&1 &
EP=$!
i=0; until /usr/bin/curl -s -o /dev/null "http://127.0.0.1:$JO_PORT/api/state" || [ $i -gt 300 ]; do /bin/sleep 0.2; i=$((i+1)); done
echo "S5 $(/usr/bin/curl -s -m 90 -H 'content-type: application/json' --data '{"name":"settings.set","args":{"key":"ownerTests","value":"on"}}' "http://127.0.0.1:$JO_PORT/api/cmd")"
echo "S5CFG $(cat "$ORCH_HOME/config.json" | tr -d '\\n ')"
tail -20 "$TMPDIR/inner.log"
kill $EP; wait $EP
`);
      const x = await runOwnerTest(home, port, s5, [], '5', RUN_TOK);
      assert.equal(x.status, 0, x.stdout + x.stderr);
      const L = lines(x.log);
      assert.ok(!('error' in JSON.parse(L.S5)), L.S5);
      assert.match(L.S5CFG, /"ownerTests":"on"/);
    });
  } finally {
    await stop(eng);
    for (const l of alive(TAG)) { try { process.kill(Number(l.trim().split(/\s+/)[0]), 'SIGKILL'); } catch {} }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// 1.7.0 C5 (1.6.2 L1): when a run ends in any state, every process it started is gone within 10 s, the nice 11 setsid
// child whose parent exited included (tracking skips holders at the agent nice; the kernel's sandbox check finds it).
// The unit case needs only sandbox-exec, so it runs at any nice; the engine cases run at normal priority, each
// OT_C5_RUNS times (default 1; the release gate is 5).
test('C5: the sandbox check names a run\'s processes, a hidden setsid child included, and nothing else', { timeout: 60_000, skip: NOT_MAC || (NESTED && 'this test already runs inside a sandbox (an owner-test run): macOS cannot confine a run inside it') }, async () => {
  const { profile, sandboxArgs, sandboxPids, sandboxAsk, parseTable, PS_COLS } = await import('../lib/ownertest.mjs');
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orch-c5-')));
  const [a, b] = ['OT1', 'OT2'].map((id) => { fs.mkdirSync(path.join(dir, id)); return path.join(dir, id); });
  const startedAt = new Date().toISOString();
  const tag = `${TAG}5`; // sleep takes only a number: the tag is digits
  // in run a: a nice 11 setsid child whose parent exited, that closed fd 3 and left the folder; in run b and outside: one sleep each
  const hidden = `cd /; exec 3>&-; /usr/bin/nice -n 11 /usr/bin/perl -MPOSIX -e 'fork and exit; POSIX::setsid(); exec "/bin/sleep", @ARGV' 50.${tag}1`;
  const kids = [spawn('/usr/bin/sandbox-exec', ['-p', profile({ run: a }), '/bin/sh', '-c', hidden], { stdio: 'ignore' }),
    spawn('/usr/bin/sandbox-exec', ['-p', profile({ run: b }), '/bin/sleep', `50.${tag}2`], { stdio: 'ignore' }),
    spawn('/bin/sleep', [`50.${tag}3`], { stdio: 'ignore' })];
  const pidOf = (s) => alive(`/bin/sleep 50.${tag}${s}`).map((l) => Number(l.trim().split(/\s+/)[0]))[0];
  try {
    for (const end = Date.now() + 20_000; !(pidOf('1') && pidOf('2') && pidOf('3')) && Date.now() < end;) await sleep(100);
    const [pa, pb, po] = ['1', '2', '3'].map(pidOf);
    assert.ok(pa && pb && po, 'the three sleeps run');
    const table = parseTable(execFileSync('/bin/ps', ['-A', '-o', PS_COLS], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
    assert.equal(table.get(pa).ppid, 1, 'its parent exited');
    const ask = sandboxAsk(table, startedAt, new Set([process.pid]));
    for (const p of [pa, pb, po]) assert.ok(ask.includes(p), `${p} started since the run did: asked`);
    assert.ok(!sandboxAsk(table, new Date(Date.now() + 60_000).toISOString()).includes(pa), 'a process older than the run is never asked');
    const of = (run) => sandboxPids(execFileSync('/usr/bin/osascript', sandboxArgs(run, ask), { encoding: 'utf8' }), ask);
    const inA = of(a), inB = of(b);
    assert.ok(inA.has(pa) && !inA.has(pb) && !inA.has(po) && !inA.has(process.pid), `run a: only its own (${[...inA]})`);
    assert.ok(inB.has(pb) && !inB.has(pa) && !inB.has(po), `run b: only its own (${[...inB]})`);
    assert.deepEqual([...sandboxPids(`${pa} 99999999 x`, [pa])], [pa], 'only pids that were asked');
  } finally {
    for (const k of kids) k.kill('SIGKILL');
    for (const l of alive(tag)) { try { process.kill(Number(l.trim().split(/\s+/)[0]), 'SIGKILL'); } catch {} }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('C5: no process outlives its run: passed, failed, timed out, stopped, could not start', { timeout: 1_800_000, skip: SKIP }, async (t) => {
  const runs = Number(process.env.OT_C5_RUNS) || 1;
  const { dir, home } = scratch('on');
  let { eng, port } = await engineOn(home);
  const P = `http://127.0.0.1:${port}/p/proja`;
  // the orphans: a nice 11 setsid child whose parent exited (the row), and one that also closed fd 3 and left the folder
  const orphans = (tag) => `/usr/bin/nice -n 11 /usr/bin/perl -MPOSIX -e 'fork and exit; POSIX::setsid(); exec "/bin/sleep", @ARGV' 600.${tag}
(cd /; exec 3>&-; /usr/bin/nice -n 11 /usr/bin/perl -MPOSIX -e 'fork and exit; POSIX::setsid(); exec "/bin/sleep", @ARGV' 601.${tag})
i=0; until [ "$(ps -A -o command= | grep -c "/bin/sleep 60[01].${tag}\\$")" -ge 2 ] || [ $i -gt 100 ]; do /bin/sleep 0.1; i=$((i+1)); done
echo "C5UP $(ps -A -o nice=,command= | grep "/bin/sleep 60[01].${tag}\\$" | awk '{print $1}' | tr '\\n' ' ')"
`;
  // 10 s after the result line no process with the tag is left; returns the seconds it took
  const gone = async (tag, what) => {
    const t0 = Date.now();
    while (alive(`.${tag}`).length && Date.now() - t0 < 10_000) await sleep(100);
    const left = alive(`.${tag}`);
    const secs = (Date.now() - t0) / 1000;
    assert.deepEqual(left, [], `${what}: no process of the run 10 s after its result line`);
    return secs;
  };
  const say = [];
  const one = async (kind, n) => {
    const tag = `${TAG}${['passed', 'failed', 'timed-out', 'stopped'].indexOf(kind) + 1}${n}`; // digits: sleep takes only a number
    const s = path.join(dir, `c5-${kind}-${n}.sh`);
    fs.writeFileSync(s, orphans(tag) + ({ passed: 'exit 0\n', failed: 'exit 3\n', 'timed-out': `/bin/sleep 900.${tag}9\n`, stopped: `/bin/sleep 900.${tag}9\n` })[kind]);
    const p = runOwnerTest(home, port, s, [], kind === 'timed-out' ? '1' : '5');
    if (kind === 'stopped') {
      for (const end = Date.now() + 60_000; alive(`/bin/sleep 900.${tag}9`).length === 0 && Date.now() < end;) await sleep(200); // past C5UP
      const moved = await post(P, 'release.stage', { release: '1.6.0', stage: 'deploy' });
      assert.equal(moved.status, 200, JSON.stringify(moved.body));
    }
    const r = await p;
    if (kind === 'stopped') assert.equal((await post(P, 'release.stage', { release: '1.6.0', stage: 'qaqc' })).status, 200);
    assert.match(r.log, new RegExp(`^C5UP ${Math.min(20, os.getPriority() + 11)} ${Math.min(20, os.getPriority() + 11)} $`, 'm'), `both orphans ran at nice 11: ${r.log}`);
    assert.equal(r.status, { passed: 0, failed: 3, 'timed-out': 124, stopped: 125 }[kind], r.stdout + r.stderr);
    const secs = await gone(tag, `${kind} ${n}`);
    say.push(`${kind} ${n}: ${secs} s`);
  };
  try {
    for (const kind of ['passed', 'failed', 'timed-out', 'stopped']) {
      await t.test(kind, async () => { for (let n = 1; n <= runs; n++) await one(kind, n); });
    }
    // a hostile run: it tries to remove and rename its own folder (which would blind the sandbox check) and then exits;
    // the folder stays and its orphans end the same
    await t.test('a run that tries to remove its folder', async () => {
      for (let n = 1; n <= runs; n++) {
        const tag = `${TAG}6${n}`;
        const s = path.join(dir, `c5-rm-${n}.sh`);
        const R = '"$(dirname "$HOME")"';
        fs.writeFileSync(s, `${orphans(tag)}cd /\nrm -rf ${R} 2>/dev/null\nmv ${R} ${R}.x 2>/dev/null\nrmdir ${R} 2>/dev/null\nexit 0\n`);
        const r = await runOwnerTest(home, port, s, [], '5');
        assert.equal(r.status, 0, r.stdout + r.stderr);
        assert.ok(r.dir && fs.statSync(r.dir).isDirectory() && !fs.existsSync(`${r.dir}.x`), 'the run folder cannot be removed or renamed by the run');
        say.push(`removing its folder ${n}: ${await gone(tag, `removing its folder ${n}`)} s`);
      }
    });
    await stop(eng);
    // could not start: the start fails before the script runs (JO_OWNER_TEST_FAIL); nothing of it runs at all
    ({ eng, port } = await engineOn(home, { JO_OWNER_TEST_FAIL: 'profile' }));
    await t.test('could not start', async () => {
      for (let n = 1; n <= runs; n++) {
        const tag = `${TAG}5${n}`;
        const s = path.join(dir, `c5-nostart-${n}.sh`);
        fs.writeFileSync(s, orphans(tag));
        const r = await runOwnerTest(home, port, s, [], '5');
        assert.equal(r.status, 1, r.stdout + r.stderr);
        assert.match(r.stdout, /failed: it could not start\./);
        say.push(`could not start ${n}: ${await gone(tag, `could not start ${n}`)} s`);
      }
    });
    console.log(`C5: ${say.join('; ')}`);
    const log = fs.readFileSync(path.join(home, 'engine.log'), 'utf8');
    assert.ok(/owner test proja OT\d+: ended \d+ processes found by its sandbox/.test(log), 'the sandbox found the hidden ones');
  } finally {
    await stop(eng);
    for (const l of alive(TAG)) { try { process.kill(Number(l.trim().split(/\s+/)[0]), 'SIGKILL'); } catch {} }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// 1.8.0 C8 (M1116): orch stopping ends every process of a running owner test. SIGTERM: before the engine exits. SIGKILL:
// at the next start, before any new run; the run is stored stopped, "orch stopped".
test('C8: SIGTERM during a run ends all of it before the engine exits; after SIGKILL the next start ends it', { timeout: 1_800_000, skip: SKIP }, async (t) => {
  const runs = Number(process.env.OT_C8_RUNS) || 1;
  const { dir, home } = scratch('on');
  const say = [];
  const script = (n) => { const f = path.join(dir, `c8-${n}.sh`); fs.writeFileSync(f, `for i in 1 2 3 4 5 6 7 8 9 10 11 12; do node -e 'setTimeout(() => {}, 600000)' c8.${TAG}${n}.$i & done
sleep 600.${TAG}${n}1 &
nohup sleep 600.${TAG}${n}2 >/dev/null 2>&1 &
/usr/bin/perl -MPOSIX -e 'fork and exit; POSIX::setsid(); exec "/bin/sleep", "600.${TAG}${n}3"'
sleep 603.${TAG}${n}
`); return f; };
  const mine = (n) => [...alive(`c8.${TAG}${n}.`), ...alive(`.${TAG}${n}`)];
  const stored = (id) => JSON.parse(fs.readFileSync(path.join(home, 'projects', 'proja', 'state', 'state.json'), 'utf8')).ownerTests.find((x) => x.id === id);
  const upAll = async (n) => { for (const end = Date.now() + 120_000; Date.now() < end; await sleep(200)) if (alive(`c8.${TAG}${n}.`).length === 12 && alive(`603.${TAG}${n}`).length === 1 && alive(`600.${TAG}${n}3`).length === 1) return; throw new Error(`run ${n}: its processes did not all start`); };
  let k = 0;
  try {
    for (const how of ['SIGTERM', 'SIGKILL']) {
      await t.test(how, async () => {
        for (let i = 1; i <= runs; i++) {
          const n = ++k;
          const { eng, port } = await engineOn(home);
          const p = runOwnerTest(home, port, script(n), [], '10');
          await upAll(n);
          const id = (await new Promise((ok) => { const check = async () => { const s = JSON.parse((await request(`http://127.0.0.1:${port}/p/proja/api/state`)).text).state; const r = s.ownerTests.find((x) => x.state === 'running'); if (r) ok(r.id); else setTimeout(check, 200); }; check(); }));
          eng.kill(how);
          await eng.done;
          if (how === 'SIGTERM') {
            await sleep(5000);
            const left = mine(n);
            assert.deepEqual(left, [], `${how} ${i}: processes left 5 s after the engine exited`);
            assert.deepEqual(['state', 'why'].map((x) => stored(id)[x]), ['stopped', 'orch stopped']);
            await p;
          } else {
            assert.ok(mine(n).length >= 15, `${how} ${i}: an engine killed hard leaves its run (${mine(n).length})`);
            const again = await engineOn(home);
            const t0 = Date.now();
            for (const end = Date.now() + 120_000; Date.now() < end && stored(id).state === 'running'; ) await sleep(200);
            const secs = (Date.now() - t0) / 1000;
            assert.deepEqual(['state', 'why'].map((x) => stored(id)[x]), ['stopped', 'orch stopped'], `${how} ${i}`);
            assert.deepEqual(mine(n), [], `${how} ${i}: processes left after the start's sweep`);
            say.push(`${how} ${i}: swept ${secs} s after the start`);
            await stop(again.eng);
            await p;
          }
        }
      });
    }
    console.log(`C8: ${runs} of ${runs} each; ${say.join('; ')}`);
  } finally {
    for (const l of alive(TAG)) { try { process.kill(Number(l.trim().split(/\s+/)[0]), 'SIGKILL'); } catch {} }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
