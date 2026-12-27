// 1.2.8 F154 through a scratch engine: jo setup done --from records the project's version and commit; the first
// feature, the first bug patch and the QAQC base continue it; the refusals (F1-F6, N1-N6). One engine on its own
// ORCH_HOME and ports, the stand-in test/fake-claude.mjs, never the real claude; every call goes through jo or HTTP
// with real tokens: the owner tokenless from this machine (the page's Origin on POSTs), the Setup Agent's token on
// /p/<id>/api/cmd and /api/cmd, the agents' own tokens through the stand-in. Each project has a scratch git repository.
// Projects (placeholders):
//   proja Alpha    tag v0.4.0 on its 2nd commit, one commit after; Setup Agent: F1, then N1 (0.5.0, tag v0.5.0)
//   projf Phi      the same repository shape; the owner over the API: F1
//   projb Beta     no tag; the Setup Agent on /api/cmd with v0.4.0: F2, then N2, N3, N4
//   projc Gamma    setup open, one commit: F3 (bad forms, major clash), then F6 (no --from stores nothing new)
//   projd Delta    releases 1.0.0 and 1.1.0, setup open: F4
//   proje Epsilon  git init, no commit: F5
//   projm Mu       major 0, 0.14.3 achieved, setup open: F6 (the 1.2.7 M1 text beside --from)
//   p143f/p143b, p010f/p010b, p239f/p239b   N5: first feature (intake) and first bug of 0.14.3, 0.1.0, 2.3.9
//   pn6f, pn6b     --major 1, no --from: N6 (1.0.0; a bug before any release becomes intake)
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createProject } from '../lib/projects.mjs';
import { makeRelease, openStore } from '../lib/store.mjs';
import { updatePlan } from './fake-claude.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const JO_VARS = ['JO_TOKEN', 'JO_AGENT', 'JO_STATE_DIR', 'JO_REPO', 'JO_PROJECT', 'JO_MEMORY_DIR', 'JO_FLAG', 'JO_MAIN', 'JO_URL', 'JO_HOME_URL', 'JO_RND', 'JO_SETUP'];
const cleanEnv = (extra = {}) => { const e = { ...process.env }; for (const k of JO_VARS) delete e[k]; return { ...e, ...extra }; };

// The exact texts of the 1.2.8 release document (F3-F5) and 1.2.7 M1, typed here, never read from the code.
const BAD_FORM = '--from needs a version like 0.4.0';
const CLASH = '--from 0.4.0 has major 0, --major is 1: use the same major';
const HAS_RELEASE = 'This project already has release 1.1.0; its versions continue from there.';
const NO_COMMIT = '--from needs a commit to continue from; this repository has none.';
const M1 = "Major 1 does not match this project's major 0. Use --major 0."; // 1.4.0 C2 replaced the 1.2.7 M1 text
const S6 = "--from needs a value (use --from '' to remove it)";

const fetch = (url, { method = 'GET', headers = {}, body } = {}) => new Promise((ok, bad) => {
  const r = http.request(url, { method, headers, agent: false }, (res) => {
    const parts = [];
    res.on('data', (d) => parts.push(d));
    res.on('end', () => { const text = Buffer.concat(parts).toString('utf8'); ok({ ok: res.statusCode < 300, status: res.statusCode, json: async () => JSON.parse(text) }); });
    res.on('error', bad);
  });
  r.on('error', bad);
  r.end(body);
});
const freePort = async () => { for (;;) { const p = await new Promise((ok, bad) => { const s = net.createServer(); s.on('error', bad); s.listen(0, '0.0.0.0', () => { const { port } = s.address(); s.close(() => ok(port)); }); }); if (p >= 50_000) return p; } };

// A scratch git repository: n commits (none with n 0), an annotated tag on one of them.
const GIT_ENV = { GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid', GIT_CONFIG_NOSYSTEM: '1' };
const git = (repo, args) => {
  const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8', env: { ...cleanEnv(), ...GIT_ENV } });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
function makeRepo(repo, { commits = 1, tag = null } = {}) {
  fs.mkdirSync(repo, { recursive: true });
  git(repo, ['init', '-q']);
  for (let i = 1; i <= commits; i++) {
    fs.writeFileSync(path.join(repo, `f${i}.txt`), `${i}\n`);
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', `c${i}`]);
    if (tag && tag.on === i) git(repo, ['tag', '-a', tag.name, '-m', tag.name]);
  }
}

function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-setup-from-'));
  const home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ owner: 'Owner', demo: false }, null, 2) + '\n');
  const repoOf = (id) => path.join(dir, 'repos', id);
  const now = new Date().toISOString();
  const rel = (id, stage, extra = {}) => {
    const r = { ...makeRelease({ id, title: `Release ${id}`, ...extra }), stage };
    r.stages[stage] = { started_at: now, ended_at: null };
    if (stage === 'achieved') Object.assign(r, { story: { video: 'story.html', text: 'done', at: now }, next_asked: true });
    return r;
  };
  const setupSession = (token) => ({ id: 'R1', title: 'Setup', role: 'setup', token, created_at: now, updated_at: now, session_id: '00000000-0000-4000-8000-000000000001', started: false, status: 'idle', pid: null, log: null, run_started_at: null, runs: 0, cost_usd: 0, activity: null, stop: false, messages: [] });
  const seed = (id, name, { repo = { commits: 1 }, settings, run = false, token, fn } = {}) => {
    makeRepo(repoOf(id), repo);
    createProject(home, { id, name, repo: repoOf(id), ...(settings ? { settings } : {}) });
    const st = openStore(path.join(home, 'projects', id, 'state'));
    if (run) st.state.engine.paused = false;
    if (token) { st.state.rnd.sessions.push(setupSession(token)); st.state.rnd.seq.session = 1; }
    fn?.(st.state);
    st.save();
  };
  const tagged = { commits: 3, tag: { name: 'v0.4.0', on: 2 } };
  seed('proja', 'Alpha', { repo: tagged, settings: { commit: true, ship: false }, run: true, token: 'tok-asetup' });
  seed('projf', 'Phi', { repo: tagged });
  seed('projb', 'Beta', { repo: { commits: 2 }, run: true, token: 'tok-bsetup' });
  seed('projc', 'Gamma', { token: 'tok-csetup' });
  seed('projd', 'Delta', { fn: (s) => { s.setup = { done: false }; s.releases.push(rel('1.0.0', 'achieved'), rel('1.1.0', 'planning')); } });
  seed('proje', 'Epsilon', { repo: { commits: 0 } });
  seed('projm', 'Mu', { settings: { major: 0 }, fn: (s) => { s.major = 0; s.setup = { done: false }; s.releases.push(rel('0.14.3', 'achieved')); } });
  for (const id of ['p143f', 'p143b', 'p010f', 'p010b', 'p239f', 'p239b', 'pn6f', 'pn6b']) seed(id, id, { run: true });
  // The stand-in: every first intake sets a roadmap and asks for a release, then ends; every other session waits until
  // its engine is gone. Steps for later jobs are added while the engine is down (plan()).
  const planFile = path.join(dir, 'plan.json');
  const intake = { do: 'done', jo: [['roadmap', 'set', '--n', '2'], ['release', 'start', '--title', 'First', '--goal', 'g']] };
  const by = Object.fromEntries(['proja', 'p143f', 'p010f', 'p239f', 'pn6f'].map((id) => [`${id}-A1`, [intake]]));
  fs.writeFileSync(planFile, JSON.stringify({ i: 0, calls: [], steps: Array(400).fill('hang'), by }));
  return { dir, home, planFile, repoOf, rel };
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
      try { if ((await (await fetch(`http://127.0.0.1:${p}/p/proja/api/state`)).json()).state.engine.pid === eng.pid) return { eng, port: p }; } catch {}
      await sleep(150);
    }
    eng.kill('SIGTERM');
    await eng.done;
  }
  throw new Error('the scratch engine did not start');
}
function standIns(plan) {
  const ps = spawnSync('ps', ['-E', '-axo', 'pid=,ppid=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return ps.stdout.split('\n').filter((l) => l.includes('test/fake-claude.mjs') && l.includes(`FAKE_PLAN=${plan}`)).map((l) => Number(l.trim().split(/\s+/)[0]));
}

test('1.2.8 setup --from: F1-F6, N1-N6 on a scratch engine', { timeout: 480_000 }, async (t) => {
  const { dir, home, planFile, repoOf } = scratch();
  let port, ROOT, eng;
  const on = (x) => { ({ eng, port } = x); ROOT = `http://127.0.0.1:${port}`; };
  const P = (id) => `${ROOT}/p/${id}`;
  const until = async (what, fn, ms = 90_000) => { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch {} await sleep(150); } throw new Error(`timed out: ${what}`); };
  const state = async (id) => (await (await fetch(`${P(id)}/api/state`)).json()).state;
  const stateDir = (id) => path.join(home, 'projects', id, 'state');
  // The project's stored state as the engine wrote it, without the engine's own tick fields.
  const disk = (id) => { const s = JSON.parse(fs.readFileSync(path.join(stateDir(id), 'state.json'), 'utf8')); delete s.engine; return JSON.stringify(s); };
  const jo = (args, { id, token, url } = {}) => spawnSync(process.execPath, [path.join(HERE, '../bin/jo.mjs'), ...args], { env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_URL: url ?? P(id), ...(token ? { JO_TOKEN: token } : {}) }), encoding: 'utf8', timeout: 30_000, cwd: dir });
  const cmd = async (base, name, args, { token } = {}) => {
    const r = await fetch(`${base}/api/cmd`, { method: 'POST', headers: { 'content-type': 'application/json', origin: ROOT, ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ name, args }) });
    return { status: r.status, body: await r.json() };
  };
  const refusedJo = (what, r, text) => { assert.equal(r.status, 1, `${what}: ${r.stdout}${r.stderr}`); assert.equal(r.stderr, `${text}\n`, what); };
  const refusedApi = (what, r, text) => { assert.equal(r.status, 400, `${what}: ${JSON.stringify(r.body)}`); assert.equal(r.body.error, text, what); };
  const intakes = (s) => s.agents.filter((a) => a.job === 'intake');
  // Stop the engine (its waiting stand-ins exit with it), change stored states and the stand-in's plan, start again.
  const offline = async (fn) => {
    eng.kill('SIGTERM');
    await eng.done;
    // A stand-in the engine started but never gave its prompt waits on its input for good: this run's own (its plan
    // file is in its environment) are stopped after the limit.
    await until('stand-ins gone', () => standIns(planFile).length === 0, 30_000).catch(() => { for (const pid of standIns(planFile)) { try { process.kill(pid, 'SIGKILL'); } catch {} } });
    fn();
    on(await engineOn(home, planFile));
  };
  const edit = (id, fn) => { const st = openStore(stateDir(id)); fn(st.state); st.save(); };
  const nextAgent = (id) => `A${(openStore(stateDir(id)).state.seq.agent ?? 0) + 1}`;
  const plan = (who, steps) => updatePlan(planFile, (p) => { p.by[who] = steps; }); // the stand-ins' own safe write (1.6.2 G3)
  const promptOf = (who) => fs.readFileSync(`${planFile}.${who}.inputs.jsonl`, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((x) => x.kind === 'prompt').text;

  on(await engineOn(home, planFile));
  try {
    await t.test('F1: --from 0.4.0 stores from, major 0 and the commit tag v0.4.0 points to (Setup Agent by jo, the owner by API)', async () => {
      const tagCommit = git(repoOf('proja'), ['rev-parse', 'v0.4.0^{commit}']);
      assert.notEqual(tagCommit, git(repoOf('proja'), ['rev-parse', 'HEAD']), 'one commit after the tag');
      assert.notEqual(tagCommit, git(repoOf('proja'), ['rev-parse', 'v0.4.0']), 'an annotated tag: its object is not the commit');
      const r = jo(['setup', 'done', '--from', '0.4.0', '--summary', 'v0.4.0'], { id: 'proja', token: 'tok-asetup' });
      assert.equal(r.status, 0, r.stderr);
      const out = JSON.parse(r.stdout);
      assert.deepEqual([out.done, out.major, out.from], [true, 0, '0.4.0']);
      let s = await state('proja');
      assert.deepEqual([s.setup.done, s.setup.from, s.setup.major, s.setup.fromCommit, s.setup.by, s.major], [true, '0.4.0', 0, tagCommit, 'R1', 0]);
      const fCommit = git(repoOf('projf'), ['rev-parse', 'v0.4.0^{commit}']);
      const a = await cmd(P('projf'), 'setup.done', { from: '0.4.0', summary: 'v0.4.0' });
      assert.equal(a.status, 200, JSON.stringify(a.body));
      s = await state('projf');
      assert.deepEqual([s.setup.done, s.setup.from, s.setup.major, s.setup.fromCommit, s.setup.by], [true, '0.4.0', 0, fCommit, 'owner']);
    });

    await t.test('F2: no tag: fromCommit is HEAD; v0.4.0 is stored as 0.4.0 (Setup Agent token on /api/cmd)', async () => {
      const r = await cmd(ROOT, 'setup.done', { from: 'v0.4.0', summary: 's' }, { token: 'tok-bsetup' });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const s = await state('projb');
      assert.deepEqual([s.setup.from, s.setup.major, s.setup.fromCommit], ['0.4.0', 0, git(repoOf('projb'), ['rev-parse', 'HEAD'])]);
      assert.match(s.setup.fromCommit, /^[0-9a-f]{40}$/);
    });

    await t.test('F3: bad forms and a major clash: exit 1 and 400 with the exact text, nothing changes', async () => {
      const before = disk('projc');
      for (const v of ['0.4', '0.4.0-beta.1', '04.0.0', '1000.0.0', 'abc', '', 'v', '0.4.0+b', ' 0.4.0', '0.4.0.1', '1.01.0']) {
        refusedJo(`owner jo ${JSON.stringify(v)}`, jo(['setup', 'done', '--from', v, '--summary', 's'], { id: 'projc' }), BAD_FORM);
        refusedJo(`Setup Agent jo ${JSON.stringify(v)}`, jo(['setup', 'done', '--from', v, '--summary', 's'], { id: 'projc', token: 'tok-csetup' }), BAD_FORM);
        refusedApi(`owner API ${JSON.stringify(v)}`, await cmd(P('projc'), 'setup.done', { from: v, summary: 's' }), BAD_FORM);
        refusedApi(`Setup Agent /api/cmd ${JSON.stringify(v)}`, await cmd(ROOT, 'setup.done', { from: v, summary: 's' }, { token: 'tok-csetup' }), BAD_FORM);
      }
      refusedJo('clash jo', jo(['setup', 'done', '--from', '0.4.0', '--major', '1', '--summary', 's'], { id: 'projc' }), CLASH);
      refusedJo('clash jo v', jo(['setup', 'done', '--from', 'v0.4.0', '--major', '1', '--summary', 's'], { id: 'projc', token: 'tok-csetup' }), CLASH);
      refusedApi('clash API', await cmd(P('projc'), 'setup.done', { from: '0.4.0', major: 1, summary: 's' }), CLASH);
      refusedApi('clash /api/cmd', await cmd(ROOT, 'setup.done', { from: '0.4.0', major: 1, summary: 's' }, { token: 'tok-csetup' }), CLASH);
      assert.equal(disk('projc'), before, 'state unchanged');
      // jo: --from with no value is the 1.1.0 S6 refusal and sends nothing; jo help names the flag.
      refusedJo('no value', jo(['setup', 'done', '--from'], { id: 'projc' }), S6);
      assert.equal(disk('projc'), before, 'state unchanged');
      const help = jo(['help'], { id: 'projc' });
      assert.match(help.stdout, /jo setup done \[--major N\] \[--from x\.y\.z\] --summary/);
    });

    await t.test('F4: a project with a release: --from is refused naming its newest release, nothing changes', async () => {
      const before = disk('projd');
      refusedJo('owner jo', jo(['setup', 'done', '--from', '0.4.0', '--summary', 's'], { id: 'projd' }), HAS_RELEASE);
      refusedJo('owner jo, major 1', jo(['setup', 'done', '--from', '1.0.0', '--summary', 's'], { id: 'projd' }), HAS_RELEASE);
      refusedApi('owner API', await cmd(P('projd'), 'setup.done', { from: '0.4.0', summary: 's' }), HAS_RELEASE);
      assert.equal(disk('projd'), before);
    });

    await t.test('F5: a repository with no commit is refused; the form is checked first; nothing changes', async () => {
      const before = disk('proje');
      refusedJo('owner jo', jo(['setup', 'done', '--from', '0.4.0', '--summary', 's'], { id: 'proje' }), NO_COMMIT);
      refusedApi('owner API', await cmd(P('proje'), 'setup.done', { from: '0.4.0', summary: 's' }), NO_COMMIT);
      refusedApi('a bad form first', await cmd(P('proje'), 'setup.done', { from: '0.4', summary: 's' }), BAD_FORM);
      assert.equal(disk('proje'), before);
    });

    await t.test('F6: the 1.2.7 major check holds beside it; without --from no from or fromCommit is stored', async () => {
      const before = disk('projm');
      refusedJo('M1 jo', jo(['setup', 'done', '--major', '1', '--summary', 's'], { id: 'projm' }), M1);
      refusedApi('M1 API', await cmd(P('projm'), 'setup.done', { major: 1, summary: 's' }), M1);
      assert.equal(disk('projm'), before);
      const r = jo(['setup', 'done', '--major', '1', '--summary', 's'], { id: 'projc', token: 'tok-csetup' });
      assert.equal(r.status, 0, r.stderr);
      const s = await state('projc');
      assert.deepEqual(Object.keys(s.setup).sort(), ['at', 'by', 'done', 'major', 'summary']);
      assert.equal(s.setup.major, 1);
    });

    await t.test('N1: set up at 0.4.0, the first feature is 0.5.0 (never 0.0.0), tagged v0.5.0 when achieved', async () => {
      assert.equal(jo(['chat', 'Build me the product'], { id: 'proja' }).status, 0);
      const s = await until('a first release', async () => { const x = await state('proja'); return x.releases.length && x; });
      assert.equal(intakes(s).length, 1, 'through intake');
      assert.deepEqual(s.releases.map((r) => [r.id, r.kind]), [['0.5.0', 'major']]);
      // Bring 0.5.0 to its last stage; the knowledge job ends and the lead tags it.
      await offline(() => {
        plan(`proja-${nextAgent('proja')}`, ['done']);
        edit('proja', (x) => { x.agents = []; x.releases[0].stage = 'knowledge'; x.releases[0].stages.knowledge = { started_at: new Date().toISOString(), ended_at: null }; });
      });
      await until('0.5.0 tagged', async () => (await state('proja')).releases[0].git?.ship?.status === 'done').catch(async (e) => {
        const x = await state('proja');
        throw new Error(`${e.message}: ${JSON.stringify({ stage: x.releases[0].stage, git: x.releases[0].git, agents: x.agents.map((a) => [a.id, a.job, a.status]), esc: x.escalations })}`);
      });
      assert.equal((await state('proja')).releases[0].stage, 'achieved');
      assert.equal(git(repoOf('proja'), ['tag', '--list', 'v0.5.0']), 'v0.5.0');
      assert.equal(git(repoOf('proja'), ['tag', '--list', 'v0.0.0']), '');
    });

    let fromCommit;
    await t.test('N2: set up at 0.4.0, a bug before any release opens patch 0.4.1 "Patch of 0.4.0" at once, no intake', async () => {
      assert.equal(jo(['chat', 'The splash is wrong', '--kind', 'bug'], { id: 'projb' }).status, 0);
      const s = await until('a patch', async () => { const x = await state('projb'); return x.releases.length && x; });
      fromCommit = s.setup.fromCommit;
      const [p] = s.releases;
      assert.deepEqual([s.releases.length, p.id, p.title, p.kind, p.parent], [1, '0.4.1', 'Patch of 0.4.0', 'patch', '0.4.0']);
      assert.deepEqual(p.failures.map((f) => [f.title, f.aspect]), [['The splash is wrong', 'owner']]);
      assert.equal(intakes(s).length, 0, '0 intake jobs');
      assert.equal(s.agents.filter((a) => a.job === 'bug').length, 0, 'no QAQC bug job');
      assert.equal(s.chat.find((m) => m.from === 'owner').kind, 'bug', 'stays a bug');
      assert.ok(p.thread.some((m) => m.text.startsWith('Patch 0.4.1 opened from 0.4.0: The owner\'s bug: The splash is wrong.')));
    });

    await t.test('N3: the QAQC job of 0.4.1 is told the set-up commit as its base', async () => {
      let qa;
      await offline(() => {
        qa = nextAgent('projb');
        edit('projb', (x) => {
          x.agents = [];
          const p = x.releases[0];
          p.stage = 'qaqc';
          p.stages.qaqc = { started_at: new Date().toISOString(), ended_at: null };
          p.qaqcPlan = [{ id: 'expect', title: 'Product expectation', why: 'w' }];
        });
      });
      await until('the QAQC job', async () => (await state('projb')).agents.some((a) => a.id === qa && a.job === 'qaqc'));
      const prompt = await until('its prompt', () => promptOf(`projb-${qa}`));
      assert.ok(prompt.includes(fromCommit), 'the full commit id');
      assert.ok(prompt.includes(`grade it against commit ${fromCommit}`), prompt);
    });

    await t.test('N4: then a feature opens 0.5.0; after 0.4.1 is achieved, before any minor, a 2nd bug opens 0.4.2', async () => {
      let feat;
      await offline(() => {
        feat = nextAgent('projb');
        plan(`projb-${feat}`, [{ do: 'done', jo: [['roadmap', 'set', '--n', '2'], ['release', 'start', '--title', 'Next', '--goal', 'g']] }]);
        edit('projb', (x) => {
          x.agents = [];
          const p = x.releases[0];
          p.stage = 'achieved';
          p.stages.achieved = { started_at: new Date().toISOString(), ended_at: null };
          Object.assign(p, { story: { video: 'story.html', text: 'done', at: new Date().toISOString() }, next_asked: true });
        });
      });
      assert.equal(jo(['chat', 'Add a settings page'], { id: 'projb' }).status, 0);
      let s = await until('0.5.0', async () => { const x = await state('projb'); return x.releases.length === 2 && x; });
      assert.equal(s.agents.find((a) => a.id === feat).job, 'intake', 'the first feature after a first patch is the intake');
      assert.deepEqual(s.releases.map((r) => r.id), ['0.4.1', '0.5.0']);
      await offline(() => {
        const ff = path.join(dir, 'f.json');
        fs.writeFileSync(ff, JSON.stringify([{ kind: 'broken', sev: 'major', title: 'The splash is still wrong', where: 'splash', proof: 'seen' }]));
        // The 0.5.0 plan job comes first, then the QAQC bug job.
        const n = Number(nextAgent('projb').slice(1));
        plan(`projb-A${n + 1}`, [{ do: 'done', jo: [['bug', 'confirm', '--failures-file', ff]] }]);
        edit('projb', (x) => { x.agents = []; });
      });
      await until('0.5.0 planning', async () => (await state('projb')).agents.some((a) => a.job === 'plan' && a.release === '0.5.0'));
      assert.equal(jo(['chat', 'The splash is still wrong', '--kind', 'bug'], { id: 'projb' }).status, 0);
      s = await until('0.4.2', async () => { const x = await state('projb'); return x.releases.length === 3 && x; });
      const p = s.releases[2];
      assert.deepEqual([p.id, p.title, p.parent], ['0.4.2', 'Patch of 0.4.1', '0.4.1']);
      assert.equal(s.agents.find((a) => a.job === 'bug').release, '0.4.1');
    });

    await t.test('N5: 0.14.3 gives 0.15.0 / 0.14.4, 0.1.0 gives 0.2.0 / 0.1.1, 2.3.9 gives 2.4.0 / 2.3.10', async () => {
      for (const [v, f, b, feature, bug] of [['0.14.3', 'p143f', 'p143b', '0.15.0', '0.14.4'], ['0.1.0', 'p010f', 'p010b', '0.2.0', '0.1.1'], ['2.3.9', 'p239f', 'p239b', '2.4.0', '2.3.10']]) {
        for (const id of [f, b]) { const r = await cmd(P(id), 'setup.done', { from: v, summary: 's' }); assert.equal(r.status, 200, JSON.stringify(r.body)); }
        assert.equal(jo(['chat', 'Build me the product'], { id: f }).status, 0);
        assert.equal(jo(['chat', 'The splash is wrong', '--kind', 'bug'], { id: b }).status, 0);
        const sf = await until(`${f} first release`, async () => { const x = await state(f); return x.releases.length && x; });
        assert.deepEqual(sf.releases.map((r) => r.id), [feature], `${v} feature`);
        const sb = await until(`${b} first release`, async () => { const x = await state(b); return x.releases.length && x; });
        assert.deepEqual(sb.releases.map((r) => [r.id, r.title]), [[bug, `Patch of ${v}`]], `${v} bug`);
        assert.equal(intakes(sb).length, 0);
      }
    });

    await t.test('N6: --major 1 without --from: the first release is 1.0.0; a bug before any release becomes intake', async () => {
      for (const id of ['pn6f', 'pn6b']) assert.equal(jo(['setup', 'done', '--major', '1', '--summary', 's'], { id }).status, 0);
      assert.equal(jo(['chat', 'Build me the product'], { id: 'pn6f' }).status, 0);
      assert.equal(jo(['chat', 'The splash is wrong', '--kind', 'bug'], { id: 'pn6b' }).status, 0);
      const sf = await until('pn6f first release', async () => { const x = await state('pn6f'); return x.releases.length && x; });
      assert.deepEqual(sf.releases.map((r) => r.id), ['1.0.0']);
      const sb = await until('pn6b intake', async () => { const x = await state('pn6b'); return intakes(x).length && x; });
      assert.equal(sb.releases.length, 0);
      assert.equal(sb.chat.find((m) => m.from === 'owner').kind, 'feature', 'product input');
      assert.equal(intakes(sb)[0].chat, sb.chat.find((m) => m.from === 'owner').id);
    });
  } finally {
    eng.kill('SIGTERM');
    await eng.done;
    const end = Date.now() + 30_000;
    let left = standIns(planFile);
    while (left.length && Date.now() < end) { await sleep(200); left = standIns(planFile); }
    for (const pid of left) { try { process.kill(pid, 'SIGKILL'); } catch {} }
    fs.rmSync(dir, { recursive: true, force: true });
    assert.deepEqual(left, [], 'no stand-in outlives its engine');
  }
});

// N4, the intake half, as pure flow (no process): on a project whose only release is the first patch of its set-up
// version, a feature is the intake, and an intake that asked for no release of its own is sent back (1.2.8 review).
test('N4 (flow): after a first patch, a feature is the intake and the intake must open a release', async () => {
  const { decide, finish } = await import('../lib/flow.mjs');
  const { loadConfig } = await import('../lib/config.mjs');
  const { newState } = await import('../lib/store.mjs');
  const lead = await import('../lib/lead.mjs');
  const cfg = { ...loadConfig({ maxAgents: 20 }), repo: fs.mkdtempSync(path.join(os.tmpdir(), 'orch-setup-from-flow-')) };
  try {
    const s = newState({ major: 0 });
    Object.assign(s, { major: 0, setup: { done: true, at: new Date().toISOString(), by: 'owner', summary: null, major: 0, from: '0.4.0', fromCommit: 'a'.repeat(40) } });
    s.engine.paused = false;
    s.chat.push({ id: 'C1', at: new Date().toISOString(), from: 'owner', kind: 'bug', text: 'The splash is wrong', attachments: [], status: 'new' });
    decide(s, cfg);
    assert.deepEqual(s.releases.map((r) => [r.id, r.parent]), [['0.4.1', '0.4.0']]);
    s.releases[0].stage = 'achieved';
    s.releases[0].stages.achieved = { started_at: new Date().toISOString(), ended_at: null };
    Object.assign(s.releases[0], { story: { video: 'x', text: 'x', at: new Date().toISOString() }, next_asked: true });
    s.chat.push({ id: 'C2', at: new Date().toISOString(), from: 'owner', kind: 'feature', text: 'Build me the product', attachments: [], status: 'new' });
    const j = decide(s, cfg).find((x) => x.chat === 'C2');
    assert.equal(j.job, 'intake');
    const a = { id: 'A9', role: 'product-owner', job: 'intake', chat: 'C2', release: null, status: 'running', started_at: new Date().toISOString(), resumes: 0 };
    s.agents.push(a);
    s.roadmap = { n: 2, set_at: new Date().toISOString(), note: null };
    finish(s, a, { status: 'done', summary: 'ok' }, cfg);
    assert.equal(a.status, 'resume', 'sent back: no release of its own yet');
    assert.match(a.next_prompt, /Ask the lead for the first release/);
    lead.startRelease(s, { title: 'First' });
    assert.deepEqual(s.releases.map((r) => r.id), ['0.4.1', '0.5.0']);
    a.status = 'running';
    finish(s, a, { status: 'done', summary: 'ok' }, cfg);
    assert.equal(a.status, 'done');
  } finally { fs.rmSync(cfg.repo, { recursive: true, force: true }); }
});
