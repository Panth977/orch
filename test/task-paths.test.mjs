// Task paths that match nothing are refused (1.1.0 S5a, S5b), in the engine command, through jo with a real task
// manager token on a scratch engine (project proja, the test/brain.mjs stand-in for claude). Accepted: an existing
// file, an existing folder with and without /, an existing name with no extension (web/vendor, bin/jo), a new file
// with its extension, a new folder ending in /. Refused with the exact texts: a prefix that matches nothing
// (test/page), absolute or .. paths, wildcards, a new name whose only dot is in a folder part (a.b/c). One bad path
// refuses the whole command: exit 1, no task made or changed, the text names the first bad path.
import assert from 'node:assert/strict';
import { spawnSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkPaths } from '../lib/commands.mjs';
import { createProject } from '../lib/projects.mjs';
import { makeRelease, openStore } from '../lib/store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// A port the system gives (listen on 0 on 0.0.0.0, like the engine), only >= 50000: no test file picks a fixed range
// there, so two files running at once never meet on one (1.3.1 C3). The engine counts as started only when the state
// it serves names its own pid; else it starts again on new ports (another run may have taken one in between).
const freePort = async () => { for (;;) { const p = await new Promise((ok, bad) => { const s = net.createServer(); s.on('error', bad); s.listen(0, '0.0.0.0', () => { const { port } = s.address(); s.close(() => ok(port)); }); }); if (p >= 50_000) return p; } };
/** start(port, httpsPort) spawns the engine; answers { eng, port, httpsPort } once /api/state names eng's pid. */
async function engineOn(start) {
  for (let i = 0; i < 6; i++) {
    const [port, httpsPort] = [await freePort(), await freePort()];
    const eng = start(port, httpsPort);
    let gone = false;
    const done = new Promise((r) => eng.on('exit', () => { gone = true; r(); }));
    const end = Date.now() + 60_000;
    while (!gone && Date.now() < end) {
      try { if ((await (await fetch(`http://127.0.0.1:${port}/api/state`)).json()).state.engine.pid === eng.pid) return { eng, port, httpsPort }; } catch {}
      await sleep(150);
    }
    eng.kill('SIGTERM');
    await done; // its pid file goes with it: the next start would refuse while it stands
  }
  throw new Error('the scratch engine did not start');
}
// fetch with a new connection each time: a spawnSync (jo) blocks this process for seconds on a loaded machine, the
// engine closes a kept-alive socket meanwhile and the next request got ECONNRESET ("fetch failed", 1.3.1 M497).
const fetch = (url, { method = 'GET', headers = {}, body } = {}) => new Promise((ok, bad) => {
  const r = http.request(url, { method, headers, agent: false }, (res) => {
    const parts = [];
    res.on('data', (d) => parts.push(d));
    res.on('end', () => { const text = Buffer.concat(parts).toString('utf8'); ok({ ok: res.statusCode < 300, status: res.statusCode, headers: { get: (k) => res.headers[k.toLowerCase()] ?? null }, text: async () => text, json: async () => JSON.parse(text) }); });
    res.on('error', bad);
  });
  r.on('error', bad);
  r.end(body);
});
const JO_VARS = ['JO_TOKEN', 'JO_AGENT', 'JO_STATE_DIR', 'JO_REPO', 'JO_PROJECT', 'JO_MEMORY_DIR', 'JO_FLAG', 'JO_MAIN', 'JO_URL', 'JO_HOME_URL', 'JO_RND', 'JO_SETUP'];
const cleanEnv = (extra = {}) => { const e = { ...process.env }; for (const k of JO_VARS) delete e[k]; return { ...e, ...extra }; };

const NOTHING = (p) => `Path "${p}" matches nothing: give an existing file or folder, a new file with its extension, or a new folder ending in /`;
const INSIDE = (p) => `Path "${p}" must be inside the repository`;
const WILD = (p) => `Path "${p}" has a wildcard: name each file`;
const REFUSED = [
  ['test/page', NOTHING('test/page')],
  ['web/icon', NOTHING('web/icon')],
  ['a.b/c', NOTHING('a.b/c')],
  ['/x/y', INSIDE('/x/y')],
  ['a/../b', INSIDE('a/../b')],
  ['..', INSIDE('..')],
  ['web/*.png', WILD('web/*.png')],
  ['a?b', WILD('a?b')],
  ['a[1]', WILD('a[1]')],
];
const ACCEPTED = ['lib/git.mjs', 'docs/', 'docs', 'web/vendor', 'bin/jo', 'test/task-paths.test.mjs', 'web/fonts/'];

function makeRepo(dir) {
  const repo = path.join(dir, 'repos', 'proja');
  for (const d of ['lib', 'docs', 'web/vendor', 'bin', 'test']) fs.mkdirSync(path.join(repo, d), { recursive: true });
  fs.writeFileSync(path.join(repo, 'lib', 'git.mjs'), '');
  fs.writeFileSync(path.join(repo, 'bin', 'jo'), '');
  fs.writeFileSync(path.join(repo, 'test', 'page-render.test.mjs'), '');
  return repo;
}

test('checkPaths: the rule on its own', () => {
  const repo = makeRepo(fs.mkdtempSync(path.join(os.tmpdir(), 'orch-paths-')));
  checkPaths(ACCEPTED, repo);
  for (const [p, text] of REFUSED) assert.throws(() => checkPaths([p], repo), { message: text }, p);
  assert.throws(() => checkPaths(['lib/git.mjs', 'test/page', '/x/y'], repo), { message: NOTHING('test/page') }, 'the first bad path');
  // Without a repository (a unit test's apply) only the shape is checked.
  checkPaths(['test/page'], undefined);
  assert.throws(() => checkPaths(['web/*.png'], undefined), { message: WILD('web/*.png') });
});

// 1.2.0 X2: a path reached through a link that leaves the repository is refused; a link inside it is fine.
const LINK = (p) => `Path "${p}" leaves the repository through a link`;
function addLinks(repo, outside) {
  fs.mkdirSync(path.join(repo, 'web'), { recursive: true });
  fs.symlinkSync(outside, path.join(repo, 'outlink'));
  fs.symlinkSync(outside, path.join(repo, 'web', 'out'));
  fs.symlinkSync(path.join(repo, 'lib'), path.join(repo, 'inlink'));
  fs.symlinkSync(path.join(outside, 'gone'), path.join(repo, 'dangling'));
}

test('checkPaths: a link leaving the repository (X2a), a link inside it (X2b)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-paths-link-'));
  const repo = makeRepo(dir);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-outside-'));
  fs.writeFileSync(path.join(outside, 'x'), '');
  addLinks(repo, outside);
  for (const p of ['outlink/', 'outlink', 'outlink/x', 'outlink/new.mjs', 'web/out/x', 'web/out/', 'dangling/']) assert.throws(() => checkPaths([p], repo), { message: LINK(p) }, p);
  assert.throws(() => checkPaths(['lib/git.mjs', 'web/out/x'], repo), { message: LINK('web/out/x') });
  checkPaths(['inlink/', 'inlink/git.mjs', 'inlink/new.mjs', 'web/', 'web/new.js'], repo);
  // 1.2.1 G2: the exact text the engine gives, written out: the path in quotes, no full stop.
  let msg = '';
  try { checkPaths(['outlink/'], repo); } catch (e) { msg = e.message; }
  assert.equal(msg, 'Path "outlink/" leaves the repository through a link');
});

test('task.add and task.update --paths through jo with a task manager token', { timeout: 120_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-task-paths-'));
  const home = path.join(dir, 'home');
  const repo = makeRepo(dir);
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ owner: 'Owner', demo: false }, null, 2) + '\n');
  createProject(home, { id: 'proja', name: 'Alpha', repo });
  const st = openStore(path.join(home, 'projects', 'proja', 'state'));
  const r = makeRelease({ id: '1.0.0', title: 'First' });
  r.stage = 'tasking';
  r.stages.tasking = { started_at: new Date().toISOString(), ended_at: null };
  st.state.releases.push(r);
  st.state.agents.push({ id: 'A1', role: 'task-manager', job: 'tasking', release: '1.0.0', status: 'running', token: 'tok-task-manager', runs: 1 });
  st.save(); // the engine stays paused: nothing else runs
  const { eng, port } = await engineOn((p) => spawn(process.execPath, [path.join(HERE, '../lib/engine.mjs')], { env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(p), JO_HTTPS_PORT: '0', JO_CLAUDE_BIN: path.join(HERE, 'brain.mjs'), JO_TICK_MS: '300', JO_BELL_CMD: '' }), stdio: 'ignore' }));
  const BASE = `http://127.0.0.1:${port}/p/proja`;
  const until = async (what, fn, ms = 30_000) => { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch {} await sleep(150); } throw new Error(`timed out: ${what}`); };
  const jo = (...args) => spawnSync(process.execPath, [path.join(HERE, '../bin/jo.mjs'), ...args], { env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_URL: BASE, JO_TOKEN: 'tok-task-manager', JO_AGENT: 'A1' }), encoding: 'utf8', timeout: 30_000 });
  const tasks = async () => (await (await fetch(`${BASE}/api/state`)).json()).state.releases[0].tasks;
  try {
    await until('engine', async () => (await fetch(`${BASE}/api/state`)).ok);

    // Every refused path, alone and after a good one: exit 1, the exact text, no task made.
    for (const [p, text] of REFUSED) {
      for (const paths of [p, `lib/git.mjs,${p}`]) {
        const x = jo('task', 'add', '--title', 'Bad', '--paths', paths);
        assert.equal(x.status, 1, `${paths}: ${x.stdout}${x.stderr}`);
        assert.ok(x.stderr.includes(text), `${paths}: ${x.stderr}`);
      }
    }
    // The first bad path is the one named.
    let x = jo('task', 'add', '--title', 'Bad', '--paths', 'docs,web/icon,/x/y');
    assert.equal(x.status, 1);
    assert.ok(x.stderr.includes(NOTHING('web/icon')), x.stderr);
    assert.ok(!x.stderr.includes('/x/y'), x.stderr);
    assert.deepEqual(await tasks(), [], 'no task made');

    // Every accepted path in one task.
    x = jo('task', 'add', '--title', 'Good', '--paths', ACCEPTED.join(','));
    assert.equal(x.status, 0, x.stderr);
    let t = (await tasks())[0];
    assert.deepEqual(t.paths, ACCEPTED);

    // task.update --paths: refused updates change nothing (not even the title given with them).
    for (const [p, text] of REFUSED) {
      x = jo('task', 'update', 'T1', '--title', 'Changed', '--paths', `docs,${p}`);
      assert.equal(x.status, 1, `${p}: ${x.stdout}`);
      assert.ok(x.stderr.includes(text), `${p}: ${x.stderr}`);
    }
    t = (await tasks())[0];
    assert.equal(t.title, 'Good');
    assert.deepEqual(t.paths, ACCEPTED);
    assert.equal(t.reworked, undefined);
    x = jo('task', 'update', 'T1', '--paths', 'lib/git.mjs,web/fonts/');
    assert.equal(x.status, 0, x.stderr);
    assert.deepEqual((await tasks())[0].paths, ['lib/git.mjs', 'web/fonts/']);

    // X2 through jo: a link that leaves the repository refused (exit 1, nothing stored), one inside accepted.
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-outside-'));
    fs.writeFileSync(path.join(outside, 'x'), '');
    addLinks(repo, outside);
    const before = JSON.stringify(await tasks());
    for (const p of ['outlink/', 'web/out/x']) {
      x = jo('task', 'add', '--title', 'Linked', '--paths', p);
      assert.equal(x.status, 1, `${p}: ${x.stdout}`);
      assert.ok(x.stderr.includes(LINK(p)), `${p}: ${x.stderr}`);
      x = jo('task', 'update', 'T1', '--paths', `docs,${p}`);
      assert.equal(x.status, 1, `${p}: ${x.stdout}`);
      assert.ok(x.stderr.includes(LINK(p)), `${p}: ${x.stderr}`);
    }
    assert.equal(JSON.stringify(await tasks()), before, 'nothing stored');
    x = jo('task', 'add', '--title', 'Inside link', '--paths', 'inlink/');
    assert.equal(x.status, 0, x.stderr);
    assert.deepEqual((await tasks()).at(-1).paths, ['inlink/']);
    x = jo('task', 'update', 'T2', '--title', 'Inside link', '--paths', 'docs');
    assert.equal(x.status, 0, x.stderr);
    // The API refuses too (no jo in between).
    const res = await fetch(`${BASE}/api/cmd`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer tok-task-manager' }, body: JSON.stringify({ name: 'task.add', args: { title: 'Bad', paths: ['test/page'] } }) });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error, NOTHING('test/page'));
    assert.equal((await tasks()).length, 2);
  } finally {
    eng.kill('SIGTERM');
  }
});
