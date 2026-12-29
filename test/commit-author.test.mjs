// Who signs the lead's commits (1.1.0 S2). Git's own identity when the repository (or a person's global or system
// config) has a user.email; otherwise the orch-wide commitAuthor, default orch <orch@noreply.invalid>, for author
// and committer, never the identity git makes up from the login and the machine name. Every git here runs with
// GIT_CONFIG_GLOBAL=/dev/null and GIT_CONFIG_NOSYSTEM=1, so no email of this machine leaks in.
//   S2a  a scratch repository with no email anywhere: the build commit and the tag are orch <orch@noreply.invalid>
//   S2d  a repository with its own user.email keeps it
//   S2b, S2c, S2e  on a scratch engine: jo refuses a wrong value (exit 1, old value kept); the owner sets
//        Alpha Dev <dev@example.com> and the next commit uses it, no restart; an agent's token is refused on /api/cmd
//        and /p/proja/api/cmd and config.json stays byte for byte
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { apply } from '../lib/commands.mjs';
import { loadConfig } from '../lib/config.mjs';
import { syncGit } from '../lib/git.mjs';
import { createProject } from '../lib/projects.mjs';
import { markOff } from '../lib/runner.mjs';
import { makeRelease, newState, openStore } from '../lib/store.mjs';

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
// This process and everything it starts (git through lib/git.mjs, the engine, jo) see no git config but the repository's.
Object.assign(process.env, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' });
for (const k of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'EMAIL']) delete process.env[k];
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const who = (repo, rev = 'HEAD') => git(repo, 'log', '-1', '--format=%an %ae %cn %ce', rev);

/** A repository whose first commit names its identity on the command line only: git config stays empty. */
function scratchRepo(dir) {
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'README.md'), 'x\n');
  git(repo, 'add', '.');
  git(repo, '-c', 'user.name=start', '-c', 'user.email=start@example.com', 'commit', '-q', '-m', 'start');
  return repo;
}

/** A release whose build is done: the lead commits core/ at the next syncGit. */
function builtRelease(s, repo, title = 'Core') {
  s.setup = { done: true }; // release start needs setup done (1.5.0 C1)
  apply(s, 'release.start', { title }, { kind: 'main' });
  const r = s.releases.at(-1);
  r.tasks = [{ id: 'T1', title: 'core', deps: [], paths: ['core/'], status: 'done' }];
  fs.mkdirSync(path.join(repo, 'core'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'core', `${r.id}.txt`), `${r.id}\n`);
  r.git = { build: { status: 'due' } };
  return r;
}

test('S2a: no git email anywhere: the build commit and the tag are signed orch <orch@noreply.invalid>', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-author-'));
  const repo = scratchRepo(dir);
  assert.throws(() => git(repo, 'config', '--get', 'user.email'), 'no email in any git config');
  const cfg = loadConfig({ home: path.join(dir, 'home'), stateDir: path.join(dir, 'state'), repo, commit: true, ship: false });
  const s = newState({ major: 5 });
  const r = builtRelease(s, repo);
  const [did] = syncGit(cfg, s);
  assert.equal(did.status, 'done', JSON.stringify(did));
  assert.equal(who(repo), 'orch orch@noreply.invalid orch orch@noreply.invalid');
  r.notes = 'works';
  r.git.ship = { status: 'due' };
  syncGit(cfg, s);
  assert.equal(r.git.ship.status, 'done', JSON.stringify(r.git.ship));
  assert.equal(git(repo, 'for-each-ref', '--format=%(taggername) %(taggeremail)', 'refs/tags/v5.0.0'), 'orch <orch@noreply.invalid>');
  // A value written by hand into config.json that does not fit is never used: the default signs.
  const r2 = builtRelease(s, repo, 'Next');
  syncGit({ ...cfg, commitAuthor: 'nobody' }, s);
  assert.equal(r2.git.build.status, 'done');
  assert.equal(who(repo), 'orch orch@noreply.invalid orch orch@noreply.invalid');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('S2d: a repository with its own user.email keeps its identity', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-author-'));
  const repo = scratchRepo(dir);
  git(repo, 'config', '--local', 'user.name', 'Beta Owner');
  git(repo, 'config', '--local', 'user.email', 'beta@example.com');
  const cfg = loadConfig({ home: path.join(dir, 'home'), stateDir: path.join(dir, 'state'), repo, commit: true, ship: false, commitAuthor: 'Alpha Dev <dev@example.com>' });
  const s = newState({ major: 5 });
  builtRelease(s, repo);
  assert.equal(syncGit(cfg, s)[0].status, 'done');
  assert.equal(who(repo), 'Beta Owner beta@example.com Beta Owner beta@example.com');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('S2b, S2c, S2e on a scratch engine: jo refuses a wrong value, the next commit uses the new one without a restart, an agent may not set it', { timeout: 120_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-author-engine-'));
  const home = path.join(dir, 'home');
  const repo = scratchRepo(path.join(dir, 'repos', 'proja'));
  fs.mkdirSync(home, { recursive: true });
  const config = path.join(home, 'config.json');
  fs.writeFileSync(config, JSON.stringify({ owner: 'Owner', demo: false }, null, 2) + '\n');
  // Off until the setting is set, so the lead's commit comes after it.
  createProject(home, { id: 'proja', name: 'Alpha', repo, enabled: false, settings: { major: 5, commit: true, ship: false } });
  const st = openStore(path.join(home, 'projects', 'proja', 'state'));
  const r = makeRelease({ id: '5.0.0', title: 'Core' });
  r.stage = 'qaqc';
  r.tasks = [{ id: 'T1', title: 'core', deps: [], paths: ['core/'], status: 'done' }];
  r.git = { build: { status: 'due' } };
  st.state.releases.push(r);
  st.state.agents.push({ id: 'A1', role: 'developer', job: 'build', release: '5.0.0', task: 'T1', status: 'done', token: 'tok-dev-1', runs: 1 });
  st.save();
  fs.mkdirSync(path.join(repo, 'core'));
  fs.writeFileSync(path.join(repo, 'core', 'a.txt'), 'a\n');
  const envFor = (p) => ({ ...process.env, ORCH_HOME: home, JO_PORT: String(p), JO_HTTPS_PORT: '0', JO_CLAUDE_BIN: path.join(HERE, 'fake-claude.mjs'), JO_TICK_MS: '200', JO_BELL_CMD: '', JO_ORIGIN_MS: '60000' });
  const { eng, port } = await engineOn((p) => spawn(process.execPath, [path.join(HERE, '../lib/engine.mjs')], { env: envFor(p), stdio: 'ignore' }));
  const env = envFor(port);
  const ROOT = `http://127.0.0.1:${port}`;
  const cmd = async (base, name, args, token) => {
    const res = await fetch(`${base}/api/cmd`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ name, args }) });
    return { status: res.status, body: await res.json() };
  };
  const jo = (...args) => {
    try { return { code: 0, out: execFileSync(process.execPath, [path.join(HERE, '../bin/jo.mjs'), ...args], { env: { ...env, JO_URL: ROOT }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }), err: '' }; }
    catch (e) { return { code: e.status, out: String(e.stdout), err: String(e.stderr) }; }
  };
  const until = async (what, fn, ms = 30_000) => { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch {} await sleep(150); } throw new Error(`timed out: ${what}`); };
  try {
    await until('engine', async () => (await fetch(`${ROOT}/api/state`)).ok);
    const shown = () => cmd(ROOT, 'settings.show', {}).then((x) => x.body.result.commitAuthor);
    assert.equal(await shown(), 'orch <orch@noreply.invalid>', 'the default');
    // 1.10.0 S1: commitAuthor follows the owner rule. At normal priority this process (a parent of the engine) is the
    // owner, retried while the lookup misreads it under load; in an agent session (mark off) every tokenless set gets the
    // restart text, and the owner's value goes into config.json by hand (the engine reads it again at its next tick).
    const ONLY = 'Only the owner can change orch-wide settings, on the page or from their own terminal.';
    const asOwner = async (...args) => { const end = Date.now() + 60_000; for (;;) { const j = jo(...args); if (!j.err.includes(ONLY) || Date.now() > end) return j; await sleep(500); } };
    // S2b through jo: each wrong value exit 1 with the rule text, the old value kept.
    for (const bad of ['orch', '<a@b>', 'orch <ab>', `${'n'.repeat(100)} <${'e'.repeat(94)}@b.c>`]) {
      const j = await asOwner('settings', 'set', 'commitAuthor', bad);
      assert.equal(j.code, 1, bad);
      assert.equal(j.err.trim(), markOff() ? 'Restart orch at normal priority to change orch-wide settings.' : 'error: Commit author must look like: Name <email>', bad);
    }
    assert.equal(await shown(), 'orch <orch@noreply.invalid>', 'the old value stays');
    // S2c: the owner sets it while the engine runs; the next commit uses it.
    if (!markOff()) assert.equal((await asOwner('settings', 'set', 'commitAuthor', 'Alpha Dev <dev@example.com>')).code, 0);
    else fs.writeFileSync(config, JSON.stringify({ ...JSON.parse(fs.readFileSync(config, 'utf8')), commitAuthor: 'Alpha Dev <dev@example.com>' }, null, 2) + '\n');
    await until('the new author is read', async () => (await shown()) === 'Alpha Dev <dev@example.com>');
    assert.match(jo('settings').out, /^commitAuthor +Alpha Dev <dev@example\.com>$/m, 'agents read it with jo settings');
    // S2e: an agent's real token is refused on the root and on /p/proja; config.json stays byte for byte.
    const before = fs.readFileSync(config);
    for (const base of [ROOT, `${ROOT}/p/proja`]) {
      const s = await cmd(base, 'settings.set', { key: 'commitAuthor', value: 'Agent <agent@example.com>' }, 'tok-dev-1');
      assert.equal(s.status, 400, base);
      assert.equal(s.body.error, 'Only the owner changes orch-wide settings.', base);
    }
    assert.ok(fs.readFileSync(config).equals(before), 'config.json unchanged');
    assert.equal((await cmd(ROOT, 'project.update', { id: 'proja', enabled: true })).status, 200);
    await until('the build commit', () => git(repo, 'rev-list', '--count', 'HEAD') === '2');
    assert.equal(who(repo), 'Alpha Dev dev@example.com Alpha Dev dev@example.com');
    assert.deepEqual(git(repo, 'show', '--name-only', '--format=', 'HEAD').split('\n'), ['core/a.txt']);
  } finally {
    eng.kill('SIGTERM');
    if (eng.exitCode == null && eng.signalCode == null) await new Promise((r) => eng.once('exit', r)); // gone before its folder is
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
