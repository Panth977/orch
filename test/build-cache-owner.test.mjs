// buildCacheGB follows the owner rule (1.9.1 S1, F211): its value makes the engine delete files in the owner's build
// cache, so only the owner sets it, on the page or from their own terminal. Every row of the S1 sender table through a
// scratch engine, with real tokens over HTTP and jo, on the root URL and on /p/proja:
//   tokens     an agent of each of the 8 briefs, an R&D thread, the Main agent and the Setup Agent, and the main orch
//              header: today's orch-wide text "Only the owner changes orch-wide settings.", nothing stored
//   agent      a tokenless child niced 11 (the mark every session the engine starts carries, as test/agent-origin.test.mjs
//              shows it): curl, jo with no token, and the same after perl setsid: "Only the owner can set the build cache
//              limit, on the page or from their own terminal.", jo exit 1, nothing stored; a call that holds
//              buildCacheGB among other keys is refused whole
//   owner      this process (a parent of the engine, nice 0): 0 and 501 get the value rule, 20 is saved
//   mark off   an engine started at nice 10: every tokenless set gets "Restart orch at normal priority to set the build
//              cache limit."
// The agent and owner rows need the agent mark on: inside an agent session (nice 11) they skip with their reason.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { setsBuildCache } from '../lib/home.mjs';
import { ownerRule } from '../lib/server.mjs';
import { createProject } from '../lib/projects.mjs';
import { markOff } from '../lib/runner.mjs';
import { openStore } from '../lib/store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const JO = path.join(HERE, '../bin/jo.mjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const REFUSED = 'Only the owner changes orch-wide settings.';
const ONLY = 'Only the owner can set the build cache limit, on the page or from their own terminal.';
const MARK_OFF_TEXT = 'Restart orch at normal priority to set the build cache limit.';
const RULE = 'buildCacheGB must be a whole number of GB from 1 to 500';
const SKIP = markOff() && `this test runs at nice ${os.getPriority()}: its engine has the agent mark off and cannot tell the owner from an agent; run it at normal priority`;

// A port the system gives, only >= 50000 (no test file picks a fixed range there, 1.3.1 C3).
const freePort = async () => { for (;;) { const p = await new Promise((ok, bad) => { const s = net.createServer(); s.on('error', bad); s.listen(0, '0.0.0.0', () => { const { port } = s.address(); s.close(() => ok(port)); }); }); if (p >= 50_000) return p; } };
// A new connection each time (agent: false): a kept-alive socket the engine closed meanwhile gave ECONNRESET (1.3.1 M497).
const fetch = (url, { method = 'GET', headers = {}, body } = {}) => new Promise((ok, bad) => {
  const r = http.request(url, { method, headers, agent: false }, (res) => {
    const parts = [];
    res.on('data', (d) => parts.push(d));
    res.on('end', () => { const text = Buffer.concat(parts).toString('utf8'); ok({ status: res.statusCode, json: async () => JSON.parse(text) }); });
    res.on('error', bad);
  });
  r.on('error', bad);
  r.end(body);
});
const JO_VARS = ['JO_TOKEN', 'JO_AGENT', 'JO_STATE_DIR', 'JO_REPO', 'JO_PROJECT', 'JO_MEMORY_DIR', 'JO_FLAG', 'JO_MAIN', 'JO_URL', 'JO_HOME_URL', 'JO_RND', 'JO_SETUP'];
const cleanEnv = (extra = {}) => { const e = { ...process.env }; for (const k of JO_VARS) delete e[k]; return { ...e, ...extra }; };
/** Runs argv as a child (async: the test process keeps answering nothing, the engine looks it up); { code, out, err }. */
const run = (argv, env) => new Promise((ok) => {
  const c = spawn(argv[0], argv.slice(1), { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; let err = '';
  c.stdout.on('data', (d) => { out += d; });
  c.stderr.on('data', (d) => { err += d; });
  c.on('exit', (code) => ok({ code, out, err }));
});

/** A scratch home: project proja with one agent per brief, an R&D thread and a Setup Agent; home with a Main agent. */
function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-bcowner-'));
  const home = path.join(dir, 'home');
  const repo = path.join(dir, 'repos', 'projA');
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  const config = path.join(home, 'config.json');
  fs.writeFileSync(config, JSON.stringify({ owner: 'Owner', model: 'stand-in-0', buildCacheGB: 10, demo: false }, null, 2) + '\n');
  createProject(home, { id: 'proja', name: 'Alpha', repo });
  const roles = ['product-owner', 'task-manager', 'developer', 'qaqc', 'main', 'rnd', 'home', 'setup'];
  const pst = openStore(path.join(home, 'projects', 'proja', 'state'));
  roles.forEach((role, i) => pst.state.agents.push({ id: `A${i + 1}`, role, job: 'build', status: 'done', token: `tok-${role}-${i}`, runs: 1 }));
  pst.state.rnd.sessions.push({ id: 'R1', title: 'R&D', status: 'idle', messages: [], token: 'tok-rnd', started: true, session_id: 'x' });
  pst.state.rnd.sessions.push({ id: 'S1', title: 'Setup', role: 'setup', status: 'idle', messages: [], token: 'tok-setup', started: true, session_id: 'y' });
  pst.save();
  const hst = openStore(path.join(home, 'home'));
  hst.state.rnd.sessions.push({ id: 'R1', title: 'Main', status: 'idle', messages: [], token: 'tok-main-agent', started: true, session_id: 'z' });
  hst.save();
  const tokens = { ...Object.fromEntries(roles.map((r, i) => [`agent ${r}`, `tok-${r}-${i}`])), 'R&D': 'tok-rnd', 'Setup Agent': 'tok-setup', 'Main agent': 'tok-main-agent' };
  return { dir, home, config, tokens };
}

/** Starts lib/engine.mjs on free ports (argv0 before it: [] or ['/usr/bin/nice', '-n', '10']); ready once /api/state
 *  names its pid. JO_ORIGIN_MS 60000: the owner lookup holds on a loaded machine (test/agent-origin.test.mjs). */
async function engine(home, pre = []) {
  for (let i = 0; i < 6; i++) {
    const port = await freePort();
    const argv = [...pre, process.execPath, path.join(HERE, '../lib/engine.mjs')];
    const eng = spawn(argv[0], argv.slice(1), { env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_HTTPS_PORT: '0', JO_CLAUDE_BIN: path.join(HERE, 'fake-claude.mjs'), JO_TICK_MS: '200', JO_BELL_CMD: '', JO_ORIGIN_MS: '60000' }), stdio: 'ignore' });
    let gone = false;
    const done = new Promise((r) => eng.on('exit', () => { gone = true; r(); }));
    for (const end = Date.now() + 60_000; !gone && Date.now() < end;) {
      try { if ((await (await fetch(`http://127.0.0.1:${port}/api/state`)).json()).state.engine.pid === eng.pid) return { eng, port, stop: async () => { eng.kill('SIGTERM'); if (!gone) await done; } }; } catch {}
      await sleep(150);
    }
    eng.kill('SIGTERM');
    await done;
  }
  throw new Error('the scratch engine did not start');
}

const cmd = async (base, args, { token, headers = {} } = {}) => {
  const r = await fetch(`${base}/api/cmd`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: JSON.stringify({ name: 'settings.set', args }) });
  return { status: r.status, error: (await r.json()).error };
};
const curlArgs = (base, args) => ['/usr/bin/curl', '-s', '-X', 'POST', '-H', 'content-type: application/json', '--data', JSON.stringify({ name: 'settings.set', args }), `${base}/api/cmd`];
const SETSID = ['/usr/bin/perl', '-MPOSIX', '-e', 'POSIX::setsid(); exec @ARGV'];
const AS_AGENT = ['/usr/bin/nice', '-n', '11']; // the nice every session the engine starts runs at (lib/runner.mjs SESSION_NICE)

test('setsBuildCache and ownerRule find buildCacheGB as the key or among other keys of the call', () => {
  for (const a of [{ key: 'buildCacheGB', value: 1 }, { key: ['buildCacheGB'], value: 1 }, { key: 'model', value: 'x', buildCacheGB: 1 }, { key: 'model', value: 'x', settings: { buildCacheGB: 1 } }, { key: 'tts', value: { buildCacheGB: 1 } }]) {
    assert.equal(setsBuildCache(a), true, JSON.stringify(a));
    assert.equal(ownerRule({ name: 'settings.set', args: a }), true, JSON.stringify(a));
  }
  // Since 1.10.0 S1 every settings.set follows the owner rule (test/settings-owner.test.mjs); these hold no buildCacheGB.
  for (const a of [{ key: 'model', value: 'x' }, { key: 'buildCache', value: 'on' }, { key: 'buildCacheGBx', value: 1 }, {}, null, { key: 'model', value: ['buildCacheGB'] }]) {
    assert.equal(setsBuildCache(a), false, JSON.stringify(a));
    assert.equal(ownerRule({ name: 'settings.set', args: a }), true, JSON.stringify(a));
  }
  assert.equal(ownerRule({ name: 'settings.set', args: { key: 'ownerTests', value: 'on' } }), true, 'ownerTests keeps its rule');
  assert.equal(ownerRule({ name: 'settings.show', args: { key: 'buildCacheGB' } }), false, 'only settings.set');
});

test('S1 tokens and the main orch: today\'s orch-wide text on root and /p/<id>, by HTTP and jo; nothing stored', { timeout: 180_000 }, async () => {
  const s = scratch();
  const e = await engine(s.home);
  try {
    const ROOT = `http://127.0.0.1:${e.port}`;
    const before = fs.readFileSync(s.config);
    for (const base of [ROOT, `${ROOT}/p/proja`]) {
      for (const [who, token] of Object.entries(s.tokens)) {
        for (const args of [{ key: 'buildCacheGB', value: 1 }, { key: 'model', value: 'x', settings: { buildCacheGB: 1 } }]) {
          const r = await cmd(base, args, { token });
          assert.deepEqual([r.status, r.error], [400, REFUSED], `${base} ${who} ${JSON.stringify(args)}`);
        }
        const j = await run([process.execPath, JO, 'settings', 'set', 'buildCacheGB', '1'], cleanEnv({ ORCH_HOME: s.home, JO_PORT: String(e.port), JO_URL: base, JO_TOKEN: token }));
        assert.deepEqual([j.code, j.err.trim()], [1, `error: ${REFUSED}`], `jo ${base} ${who}`);
      }
      const m = await cmd(base, { key: 'buildCacheGB', value: 1 }, { headers: { 'x-jo-actor': 'main' } });
      assert.deepEqual([m.status, m.error], [400, REFUSED], `main ${base}`);
      const jm = await run([process.execPath, JO, 'settings', 'set', 'buildCacheGB', '1'], cleanEnv({ ORCH_HOME: s.home, JO_PORT: String(e.port), JO_URL: base, JO_MAIN: '1' }));
      assert.deepEqual([jm.code, jm.err.trim()], [1, `error: ${REFUSED}`], `jo main ${base}`);
    }
    assert.ok(fs.readFileSync(s.config).equals(before), 'config.json byte for byte the same');
  } finally {
    await e.stop();
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

test('S1 a tokenless agent (nice 11), also after setsid: the owner-only text, jo exit 1, nothing stored; the owner saves', { timeout: 300_000, skip: SKIP }, async () => {
  const s = scratch();
  const e = await engine(s.home);
  try {
    const ROOT = `http://127.0.0.1:${e.port}`;
    const before = fs.readFileSync(s.config);
    const env = cleanEnv({ ORCH_HOME: s.home, JO_PORT: String(e.port) });
    for (const base of [ROOT, `${ROOT}/p/proja`]) {
      for (const [how, pre] of [['nice 11', AS_AGENT], ['nice 11 then setsid', [...AS_AGENT, ...SETSID]]]) {
        for (const args of [{ key: 'buildCacheGB', value: 1 }, { key: 'buildCacheGB', value: 1, model: 'stand-in-9' }, { key: 'model', value: 'stand-in-9', settings: { buildCacheGB: 1 } }]) {
          const c = await run([...pre, ...curlArgs(base, args)], env);
          assert.equal(JSON.parse(c.out).error, ONLY, `curl ${how} ${base} ${JSON.stringify(args)}: ${c.out}`);
        }
        const j = await run([...pre, process.execPath, JO, 'settings', 'set', 'buildCacheGB', '1'], { ...env, JO_URL: base });
        assert.deepEqual([j.code, j.err.trim()], [1, ONLY], `jo ${how} ${base}`);
      }
    }
    assert.ok(fs.readFileSync(s.config).equals(before), 'config.json byte for byte the same: neither buildCacheGB nor model');
    const log = fs.readFileSync(path.join(s.home, 'engine.log'), 'utf8');
    // The held keys in call order (1.10.0 S5): buildCacheGB alone, or with model before or after it.
    // A lookup that runs out under heavy load (60 s here) is a refusal too, with its own ending.
    assert.ok(log.split('\n').filter((l) => / settings\.set (model, )?buildCacheGB(, model)? refused: tokenless sender is (agent|not known within 60 s)$/.test(l)).length >= 16, log.slice(-2000));
    // The owner: this process, a parent of the engine at nice 0. Retried while the lookup reads it as not the owner
    // (inside an owner-test run its ps can answer empty), never on another text.
    const asOwner = async (base, args) => { const end = Date.now() + 60_000; for (;;) { const r = await cmd(base, args); if (r.error !== ONLY || Date.now() > end) return r; await sleep(500); } };
    for (const base of [ROOT, `${ROOT}/p/proja`]) {
      for (const bad of [0, 501]) assert.deepEqual(Object.values(await asOwner(base, { key: 'buildCacheGB', value: bad })), [400, RULE], `${base} ${bad}`);
    }
    assert.ok(fs.readFileSync(s.config).equals(before), 'a refused value stores nothing');
    const r = await asOwner(ROOT, { key: 'buildCacheGB', value: 20 });
    assert.equal(r.status, 200, JSON.stringify(r));
    assert.equal(JSON.parse(fs.readFileSync(s.config, 'utf8')).buildCacheGB, 20);
    assert.equal((await asOwner(`${ROOT}/p/proja`, { key: 'buildCacheGB', value: 21 })).status, 200);
    assert.equal(JSON.parse(fs.readFileSync(s.config, 'utf8')).buildCacheGB, 21);
    let j;
    for (const end = Date.now() + 60_000; ;) { j = await run([process.execPath, JO, 'settings', 'set', 'buildCacheGB', '22'], env); if (j.err.trim() !== ONLY || Date.now() > end) break; await sleep(500); }
    assert.deepEqual([j.code, j.out.trim()], [0, 'Saved: buildCacheGB = 22. From the next job on, in every project.']);
    assert.equal(JSON.parse(fs.readFileSync(s.config, 'utf8')).buildCacheGB, 22);
  } finally {
    await e.stop();
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

test('S1 an engine at nice 10 (agent mark off): every tokenless set gets the restart text, nothing stored', { timeout: 180_000 }, async () => {
  const s = scratch();
  const e = await engine(s.home, ['/usr/bin/nice', '-n', '10']);
  try {
    const ROOT = `http://127.0.0.1:${e.port}`;
    assert.equal((await (await fetch(`${ROOT}/api/state`)).json()).markOff, true, 'the payload says so');
    const before = fs.readFileSync(s.config);
    const env = cleanEnv({ ORCH_HOME: s.home, JO_PORT: String(e.port) });
    for (const base of [ROOT, `${ROOT}/p/proja`]) {
      for (const args of [{ key: 'buildCacheGB', value: 20 }, { key: 'buildCacheGB', value: 0 }, { key: 'model', value: 'x', settings: { buildCacheGB: 20 } }]) {
        const r = await cmd(base, args);
        assert.deepEqual([r.status, r.error], [400, MARK_OFF_TEXT], `${base} ${JSON.stringify(args)}`);
      }
      const j = await run([process.execPath, JO, 'settings', 'set', 'buildCacheGB', '20'], { ...env, JO_URL: base });
      assert.deepEqual([j.code, j.err.trim()], [1, MARK_OFF_TEXT], `jo ${base}`);
      // a token sender keeps today's text, before the mark
      assert.equal((await cmd(base, { key: 'buildCacheGB', value: 20 }, { token: 'tok-developer-2' })).error, REFUSED);
    }
    assert.ok(fs.readFileSync(s.config).equals(before), 'config.json byte for byte the same');
  } finally {
    await e.stop();
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});
