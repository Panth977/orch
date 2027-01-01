// The orch-wide settings through the engine's routing, with real tokens (1.0.2 R1, R5b; 1.0.1 F36, F38): a scratch
// engine as test/e2e.test.mjs starts one, project projA with one agent of each persona and an R&D thread, home with a
// Main agent thread. settings.show answers every one of them on the root /api/cmd and on /p/proja/api/cmd, and
// `jo settings` with JO_URL on both; settings.set is refused for every token with the owner-only text and config.json
// stays byte for byte. A stored rndClones that does not fit the rule is not used: the R&D thread's clone is
// <repo>-rnd, one engine.log line says so, and the payload still carries the stored value for Home Settings.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { showSettings } from '../lib/home.mjs';
import { createProject } from '../lib/projects.mjs';
import { openStore } from '../lib/store.mjs';
import { markOff } from '../lib/runner.mjs';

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
const REFUSED = 'Only the owner changes orch-wide settings.';
// 1.6.0 S6: the owner-test runner follows the owner rule of a drop, with its own texts.
const OT_ONLY = 'Only the owner can turn the owner-test runner on or off, on the page or from their own terminal.';
const OT_MARK_OFF = 'Restart orch at normal priority to turn the owner-test runner on or off.';

test('the lead is refused; every other actor kind reads the settings', () => {
  const orch = { settings: () => ({ maxDevs: 3 }) };
  for (const kind of ['owner', 'main', 'agent', 'rnd']) assert.deepEqual(showSettings(orch, { kind }), { maxDevs: 3 }, kind);
  for (const actor of [{ kind: 'lead' }, { kind: 'home' }, {}, null]) assert.throws(() => showSettings(orch, actor), /only the owner or an agent reads the orch-wide settings/);
});

test('settings.show and settings.set through the engine with real tokens, on the root and on /p/<id>', { timeout: 300_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-routing-'));
  const home = path.join(dir, 'home');
  const repo = path.join(dir, 'repos', 'projA');
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  // A stored rndClones that does not fit (by hand): 1.0.1 saved it, and for a repository at /r it is /r itself (F39).
  const config = path.join(home, 'config.json');
  fs.writeFileSync(config, JSON.stringify({ owner: 'Owner', model: 'stand-in-0', maxDevs: 3, rndClones: '<repo>/..<repo>', demo: false }, null, 2) + '\n');
  createProject(home, { id: 'proja', name: 'Alpha', repo });
  // One agent of each persona, each with its own token, as the engine gives them.
  const personas = ['product-owner', 'task-manager', 'developer', 'qaqc', 'main-orch'];
  const pst = openStore(path.join(home, 'projects', 'proja', 'state'));
  personas.forEach((role, i) => pst.state.agents.push({ id: `A${i + 1}`, role, job: 'build', status: 'done', token: `tok-${role}-${i}`, runs: 1 }));
  pst.save();
  const hst = openStore(path.join(home, 'home'));
  hst.state.rnd.sessions.push({ id: 'R1', title: 'Main', status: 'idle', messages: [], token: 'tok-main-agent', started: true, session_id: 'x' });
  hst.save();
  // The R&D brain: writes the clone folder and token it was started with, then answers.
  const seen = path.join(dir, 'rnd-seen.txt');
  const brain = path.join(dir, 'brain.mjs');
  fs.writeFileSync(brain, `#!/usr/bin/env node\nimport fs from 'node:fs';\nfs.appendFileSync(${JSON.stringify(seen)}, JSON.stringify({ clone: process.env.RND_CLONE, token: process.env.JO_TOKEN }) + '\\n');\nprocess.stdout.write(JSON.stringify({ type: 'result', is_error: false, total_cost_usd: 0, result: 'ok' }) + '\\n');\n`);
  fs.chmodSync(brain, 0o755);
  // JO_ORIGIN_MS: the tokenless owner lookup gets 60 s, as test/agent-origin.test.mjs gives it: at load 80-115 the
  // 1 s default ran out and the owner's ownerTests set read as "Only the owner ..." (1.9.0 T1, OT34).
  const { eng, port } = await engineOn((p) => spawn(process.execPath, [path.join(HERE, '../lib/engine.mjs')], { env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(p), JO_HTTPS_PORT: '0', JO_CLAUDE_BIN: brain, JO_TICK_MS: '200', JO_BELL_CMD: '', JO_ORIGIN_MS: '60000' }), stdio: 'ignore' }));
  const ROOT = `http://127.0.0.1:${port}`;
  const URLS = [ROOT, `${ROOT}/p/proja`];
  const cmd = async (base, name, args, token, extra = {}) => {
    const r = await fetch(`${base}/api/cmd`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...extra }, body: JSON.stringify({ name, args }) });
    return { status: r.status, body: await r.json() };
  };
  const jo = (args, extra) => { try { return { out: execFileSync(process.execPath, [path.join(HERE, '../bin/jo.mjs'), ...args], { env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), ...extra }), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }), err: '' }; } catch (e) { return { out: String(e.stdout), err: String(e.stderr) }; } };
  const until = async (what, fn, ms = 30_000) => { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch {} await sleep(150); } throw new Error(`timed out: ${what}`); };
  try {
    const st = await until('engine', async () => (await fetch(`${ROOT}/api/state`)).json());
    // R5b: the payload keeps the stored value (Home Settings shows it with the rule under it) ...
    assert.equal(st.orch.settings.rndClones, '<repo>/..<repo>');
    // ... the engine does not use it: an R&D thread of projA clones into <repo>-rnd, beside the repository.
    const sent = await cmd(`${ROOT}/p/proja`, 'rnd.send', { text: 'hello' });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    const run = await until('the R&D run', () => fs.existsSync(seen) && JSON.parse(fs.readFileSync(seen, 'utf8').trim().split('\n')[0]));
    assert.equal(run.clone, path.join(`${repo}-rnd`, sent.body.result.session));
    assert.match(run.token, /^rnd-[0-9a-f]{24}$/);
    const log = fs.readFileSync(path.join(home, 'engine.log'), 'utf8');
    assert.equal(log.split('\n').filter((l) => l.endsWith(' rndClones in config.json does not fit the rule; using <repo>-rnd.')).length, 1, log);

    const owner = (await cmd(ROOT, 'settings.show', {})).body.result;
    assert.equal(owner.maxDevs, 3);
    assert.equal(owner.model, 'stand-in-0');
    assert.equal(Object.keys(owner).length, 21); // 1.1.0 added commitAuthor, 1.6.0 ownerTests, 1.9.0 buildCacheGB, plus provider
    assert.equal(owner.buildCacheGB, 10, '10 by default');
    assert.equal(owner.ownerTests, 'off', 'off by default');
    const tokens = { 'Main agent': 'tok-main-agent', 'R&D': run.token, ...Object.fromEntries(personas.map((r, i) => [r, `tok-${r}-${i}`])) };
    const before = fs.readFileSync(config);
    for (const base of URLS) {
      // the owner (no token), and every token: the same keys and values
      const mine = await cmd(base, 'settings.show', {});
      assert.equal(mine.status, 200, `${base} owner`);
      assert.deepEqual(mine.body.result, owner);
      for (const [who, tok] of Object.entries(tokens)) {
        const r = await cmd(base, 'settings.show', {}, tok);
        assert.equal(r.status, 200, `${base} ${who}: ${JSON.stringify(r.body)}`);
        assert.deepEqual(r.body.result, owner, `${base} ${who}`);
        const j = jo(['settings'], { JO_URL: base, JO_TOKEN: tok });
        assert.equal(j.err, '', `jo settings ${base} ${who}`);
        assert.match(j.out, /^maxDevs +3$/m);
        assert.match(j.out, /^rndClones +<repo>\/\.\.<repo>$/m);
        // settings.set: refused with the owner-only text, by HTTP and by jo
        const s = await cmd(base, 'settings.set', { key: 'maxDevs', value: 2 }, tok);
        assert.equal(s.status, 400, `${base} ${who}`);
        assert.equal(s.body.error, REFUSED, `${base} ${who}`);
        assert.equal(jo(['settings', 'set', 'maxDevs', '2'], { JO_URL: base, JO_TOKEN: tok }).err.trim(), `error: ${REFUSED}`, `jo settings set ${base} ${who}`);
        // ownerTests: every agent kind reads it (jo settings) and is refused with the S6 text, on and off
        assert.match(j.out, /^ownerTests +off$/m, `jo settings ${base} ${who}`);
        for (const v of ['on', 'off']) {
          const o = await cmd(base, 'settings.set', { key: 'ownerTests', value: v }, tok);
          assert.equal(o.status, 400, `${base} ${who} ${v}`);
          assert.equal(o.body.error, OT_ONLY, `${base} ${who} ${v}`);
        }
        assert.equal(jo(['settings', 'set', 'ownerTests', 'on'], { JO_URL: base, JO_TOKEN: tok }).err.trim(), OT_ONLY, `jo ownerTests ${base} ${who}`);
      }
      // the main orch (x-jo-actor: main) is never the owner either
      assert.equal((await cmd(base, 'settings.set', { key: 'ownerTests', value: 'on' }, null, { 'x-jo-actor': 'main' })).body.error, OT_ONLY, `main ${base}`);
      // The Main agent by its header (JO_MAIN, no token) reads; it does not change them either.
      assert.deepEqual((await cmd(base, 'settings.show', {}, null, { 'x-jo-actor': 'main' })).body.result, owner);
      assert.equal((await cmd(base, 'settings.set', { key: 'maxDevs', value: 2 }, null, { 'x-jo-actor': 'main' })).body.error, REFUSED);
      assert.equal(jo(['settings', 'set', 'maxDevs', '2'], { JO_URL: base, JO_MAIN: '1' }).err.trim(), `error: ${REFUSED}`, `JO_MAIN ${base}`);
      // a token nobody has is still unknown
      assert.equal((await cmd(base, 'settings.show', {}, 'tok-nobody')).status, 401);
    }
    assert.ok(fs.readFileSync(config).equals(before), 'config.json byte for byte the same');
    // The owner (this test process, a parent of the engine) turns it on and off; a bad value gets the rule. With the
    // agent mark off (an agent session) the engine cannot tell the owner: the S6 text, nothing stored.
    if (markOff()) {
      const r = await cmd(ROOT, 'settings.set', { key: 'ownerTests', value: 'on' });
      assert.equal(r.body.error, OT_MARK_OFF);
      assert.ok(fs.readFileSync(config).equals(before), 'nothing stored');
    } else {
      // Under load the tokenless lookup can misread this process (inside an owner-test run its ps can answer empty):
      // the owner's call is retried with pauses for up to 60 s while it gets the owner-only text, never on another one.
      const ONLY = 'Only the owner can turn the owner-test runner on or off, on the page or from their own terminal.';
      const asOwner = async (base, args) => { const end = Date.now() + 60_000; for (;;) { const r = await cmd(base, 'settings.set', args); if (r.body.error !== ONLY || Date.now() > end) return r; await sleep(500); } };
      for (const base of URLS) {
        assert.equal((await asOwner(base, { key: 'ownerTests', value: 'maybe' })).body.error, 'ownerTests is on or off.');
        const on = await asOwner(base, { key: 'ownerTests', value: 'on' });
        assert.equal(on.status, 200, JSON.stringify(on.body));
        assert.equal(JSON.parse(fs.readFileSync(config, 'utf8')).ownerTests, 'on');
        assert.equal((await cmd(base, 'settings.show', {}, 'tok-qaqc-3')).body.result.ownerTests, 'on');
        assert.equal((await asOwner(base, { key: 'ownerTests', value: 'off' })).status, 200);
        assert.equal(JSON.parse(fs.readFileSync(config, 'utf8')).ownerTests, 'off');
      }
    }
    // A project agent's other commands still reach its project, on the root and on /p/proja.
    for (const base of URLS) assert.equal((await cmd(base, 'todo.set', { items: 'a | b | c' }, 'tok-developer-2')).status, 200, base);
  } finally {
    eng.kill('SIGTERM');
    if (eng.exitCode == null && eng.signalCode == null) await new Promise((r) => eng.once('exit', r)); // gone before its folder is
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
