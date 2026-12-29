// Every orch-wide key follows the owner rule (1.10.0 S1-S5): only the owner changes a setting, on the page or from
// their own terminal. Through a scratch engine with real tokens over HTTP and jo, on the root URL and on /p/proja:
//   S1, S2 order   heldKeys and the guard: ownerTests first, then a token or the main orch, then the mark, then the
//                  owner check, then the value rule (an agent shell's maxDevs 0 gets the owner text)
//   tokens         an agent of each of the 8 briefs, an R&D thread, the Main agent, the Setup Agent and the main orch
//                  header: "Only the owner changes orch-wide settings." for model, maxDevs, commitAuthor, bell, tts
//                  (settings.set and tts.set), jo exit 1, config.json byte for byte the same
//   mark off       an engine at nice 10: every tokenless set of the 18 keys gets "Restart orch at normal priority to
//                  change orch-wide settings.", buildCacheGB and ownerTests their own, tts.set too
//   agent          a tokenless child at nice 11 (the mark every session carries, test/agent-origin.test.mjs): curl, jo
//                  with JO_TOKEN removed, after setsid; all 18 keys; S3 mixed calls by precedence; S5 log lines
//   lookup hang    an in-process server whose lookup never answers: the owner text
//   reading        jo settings with a token and home /api/state stay open; the payload carries settingsOwnerRule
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
import { loadConfig } from '../lib/config.mjs';
import { createProject } from '../lib/projects.mjs';
import { markOff } from '../lib/runner.mjs';
import { createHandler } from '../lib/server.mjs';
import { openStore } from '../lib/store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const JO = path.join(HERE, '../bin/jo.mjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// The texts, as literals (never read from the code under test).
const REFUSED = 'Only the owner changes orch-wide settings.';
const ONLY = 'Only the owner can change orch-wide settings, on the page or from their own terminal.';
const MARK_OFF_TEXT = 'Restart orch at normal priority to change orch-wide settings.';
const CACHE_ONLY = 'Only the owner can set the build cache limit, on the page or from their own terminal.';
const CACHE_MARK_OFF = 'Restart orch at normal priority to set the build cache limit.';
const OT_ONLY = 'Only the owner can turn the owner-test runner on or off, on the page or from their own terminal.';
const OT_MARK_OFF = 'Restart orch at normal priority to turn the owner-test runner on or off.';
// The 18 keys that had only the token check before 1.10.0 (S1), each with a value its rule takes.
const KEYS18 = { model: 'stand-in-9', rndModel: 'stand-in-9', permissionMode: 'plan', maxAgents: 3, maxDevs: 2, runTimeoutMin: 30, defaultAnswerMin: 5, remarkBatchMin: 10, buildCache: 'off', rndClones: '<repo>-rx', tts: { provider: 'browser', voice: null, rate: 1.5 }, tsvgPlayer: '/nowhere/tsvg-player.js', whisperBin: '/nowhere/whisper-cli', whisperModel: '/nowhere/model.bin', ffmpegBin: '/nowhere/ffmpeg', bell: 'off', bellEveryMin: 15, commitAuthor: 'Owner <owner@example.com>' };
const SAMPLE = ['model', 'maxDevs', 'commitAuthor', 'bell', 'tts'];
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
/** Runs argv as a child (async: the engine looks it up while it waits); { code, out, err }. */
const run = (argv, env) => new Promise((ok) => {
  const c = spawn(argv[0], argv.slice(1), { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; let err = '';
  c.stdout.on('data', (d) => { out += d; });
  c.stderr.on('data', (d) => { err += d; });
  c.on('exit', (code) => ok({ code, out, err }));
});
const SETSID = ['/usr/bin/perl', '-MPOSIX', '-e', 'POSIX::setsid(); exec @ARGV'];
const AS_AGENT = ['/usr/bin/nice', '-n', '11']; // the nice every session the engine starts runs at (lib/runner.mjs SESSION_NICE)
const curlArgs = (base, name, args) => ['/usr/bin/curl', '-s', '-X', 'POST', '-H', 'content-type: application/json', '--data', JSON.stringify({ name, args }), `${base}/api/cmd`];

/** A scratch home: project proja with one agent per brief, an R&D thread and a Setup Agent; home with a Main agent.
 *  The values a who-may case must not change are seeded in config.json before the engine starts. */
function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-setowner-'));
  const home = path.join(dir, 'home');
  const repo = path.join(dir, 'repos', 'projA');
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  const config = path.join(home, 'config.json');
  fs.writeFileSync(config, JSON.stringify({ owner: 'Owner', model: 'stand-in-0', maxDevs: 4, bell: 'on', buildCacheGB: 10, demo: false }, null, 2) + '\n');
  createProject(home, { id: 'proja', name: 'Alpha', repo });
  const roles = ['product-owner', 'task-manager', 'developer', 'qaqc', 'main', 'rnd', 'home', 'setup'];
  const pst = openStore(path.join(home, 'projects', 'proja', 'state'));
  pst.state.setup = { done: true };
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

/** Starts lib/engine.mjs on free ports (pre: [] or ['/usr/bin/nice', '-n', '10']); ready once /api/state names its pid.
 *  JO_ORIGIN_MS 60000: the owner lookup holds on a loaded machine (test/agent-origin.test.mjs). */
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

const post = async (base, name, args, { token, headers = {} } = {}) => {
  const r = await fetch(`${base}/api/cmd`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: JSON.stringify({ name, args }) });
  return { status: r.status, error: (await r.json()).error };
};
const ttsArgs = { provider: 'browser', rate: 1.5 };
const logOf = (home) => fs.readFileSync(path.join(home, 'engine.log'), 'utf8').split('\n').filter(Boolean);

test('S1, S2: the keys a call holds, in call order; the guard\'s order of answers', async () => {
  const { heldKeys, settingsGuard } = await import('../lib/home.mjs'); // inside the test: the mutation copy (1.9.1) has none
  const { ownerRule } = await import('../lib/server.mjs');
  assert.deepEqual(heldKeys({ key: 'model', value: 'x', settings: { bell: 'on', buildCacheGB: 1 } }), ['model', 'bell', 'buildCacheGB']);
  assert.deepEqual(heldKeys({ key: 'tts', value: { provider: 'browser' } }), ['tts']);
  assert.deepEqual(heldKeys({ key: ['maxDevs'], value: 2, model: 'x' }), ['maxDevs', 'model']);
  assert.deepEqual(heldKeys({ key: 'nope', value: 1 }), []);
  assert.deepEqual(heldKeys(null), []);
  for (const a of [{ key: 'model', value: 'x' }, { key: 'nope' }, {}, null]) assert.equal(ownerRule({ name: 'settings.set', args: a }), true, JSON.stringify(a));
  assert.equal(ownerRule({ name: 'tts.set', args: ttsArgs }), true, 'tts.set writes the tts key');
  assert.equal(ownerRule({ name: 'settings.show', args: {} }), false, 'reading is not');
  const msg = (actor, keys) => { try { settingsGuard(actor, keys); return 'passed'; } catch (e) { return [e.message, e.log ?? null]; } };
  const agent = { kind: 'owner', origin: 'agent' };
  const off = { kind: 'owner', origin: 'unmarked (agent mark off)' };
  const late = { kind: 'owner', origin: null, late: 'not known within 1 s' };
  assert.deepEqual(msg({ kind: 'agent', id: 'A1', role: 'developer' }, ['model']), [REFUSED, null]);
  assert.deepEqual(msg({ kind: 'main', origin: 'main' }, ['bell']), [REFUSED, null]);
  assert.deepEqual(msg(off, ['model']), [MARK_OFF_TEXT, 'settings.set model refused: tokenless sender is unmarked (agent mark off)']);
  assert.deepEqual(msg(agent, ['model', 'bell']), [ONLY, 'settings.set model, bell refused: tokenless sender is agent']);
  assert.deepEqual(msg(late, ['maxDevs']), [ONLY, 'settings.set maxDevs refused: tokenless sender is not known within 1 s']);
  assert.deepEqual(msg({ kind: 'owner' }, ['model']), [ONLY, null], 'no origin: never the owner');
  // S3 precedence: ownerTests, then buildCacheGB, then the shared text
  assert.deepEqual(msg(agent, ['model', 'buildCacheGB', 'ownerTests'])[0], OT_ONLY);
  assert.deepEqual(msg({ kind: 'agent', id: 'A1', role: 'qaqc' }, ['model', 'ownerTests'])[0], OT_ONLY, 'ownerTests keeps its 1.6.0 text for a token too');
  assert.deepEqual(msg(agent, ['model', 'buildCacheGB'])[0], CACHE_ONLY);
  assert.deepEqual(msg(off, ['bell', 'buildCacheGB'])[0], CACHE_MARK_OFF);
  assert.deepEqual(msg(off, ['ownerTests'])[0], OT_MARK_OFF);
  assert.equal(msg({ kind: 'owner', origin: 'owner' }, ['model', 'buildCacheGB', 'ownerTests']), 'passed');
});

test('S4 tokens and the main orch on root and /p/<id>: the token text for settings.set and tts.set, jo exit 1, nothing stored', { timeout: 300_000 }, async () => {
  const s = scratch();
  const e = await engine(s.home);
  try {
    const ROOT = `http://127.0.0.1:${e.port}`;
    const before = fs.readFileSync(s.config);
    for (const base of [ROOT, `${ROOT}/p/proja`]) {
      for (const [who, token] of [...Object.entries(s.tokens), ['main orch', null]]) {
        const via = token ? { token } : { headers: { 'x-jo-actor': 'main' } };
        for (const key of SAMPLE) assert.deepEqual(Object.values(await post(base, 'settings.set', { key, value: KEYS18[key] }, via)), [400, REFUSED], `${base} ${who} ${key}`);
        assert.deepEqual(Object.values(await post(base, 'settings.set', { key: 'maxDevs', value: 0 }, via)), [400, REFUSED], `${base} ${who} a bad value: the sender first`);
        assert.deepEqual(Object.values(await post(base, 'tts.set', ttsArgs, via)), [400, REFUSED], `${base} ${who} tts.set`);
        const j = await run([process.execPath, JO, 'settings', 'set', 'model', 'stand-in-9'], cleanEnv({ ORCH_HOME: s.home, JO_PORT: String(e.port), JO_URL: base, ...(token ? { JO_TOKEN: token } : { JO_MAIN: '1' }) }));
        assert.deepEqual([j.code, j.err.trim()], [1, `error: ${REFUSED}`], `jo ${base} ${who}`);
      }
    }
    assert.ok(fs.readFileSync(s.config).equals(before), 'config.json byte for byte the same');
    // Reading stays open to agents, and home /api/state says the rule holds for every key.
    const show = await run([process.execPath, JO, 'settings'], cleanEnv({ ORCH_HOME: s.home, JO_PORT: String(e.port), JO_URL: `${ROOT}/p/proja`, JO_TOKEN: s.tokens['agent developer'] }));
    assert.equal(show.code, 0, show.err);
    assert.match(show.out, /stand-in-0/);
    const st = await (await fetch(`${ROOT}/api/state`, { headers: { authorization: `Bearer ${s.tokens['Main agent']}` } })).json();
    assert.equal(st.settingsOwnerRule, true);
    assert.equal(st.orch.settings?.model ?? JSON.parse(fs.readFileSync(s.config, 'utf8')).model, 'stand-in-0');
  } finally {
    await e.stop();
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

test('S2 mark off (engine at nice 10): every tokenless set gets its mark-off text, tts.set too; tokens keep theirs; nothing stored', { timeout: 300_000 }, async () => {
  const s = scratch();
  const e = await engine(s.home, ['/usr/bin/nice', '-n', '10']);
  try {
    const ROOT = `http://127.0.0.1:${e.port}`;
    const st = await (await fetch(`${ROOT}/api/state`)).json();
    assert.deepEqual([st.markOff, st.settingsOwnerRule], [true, true], 'the payload says so');
    const before = fs.readFileSync(s.config);
    const env = cleanEnv({ ORCH_HOME: s.home, JO_PORT: String(e.port) });
    for (const base of [ROOT, `${ROOT}/p/proja`]) {
      for (const [key, value] of Object.entries(KEYS18)) assert.deepEqual(Object.values(await post(base, 'settings.set', { key, value })), [400, MARK_OFF_TEXT], `${base} ${key}`);
      assert.deepEqual(Object.values(await post(base, 'settings.set', { key: 'maxDevs', value: 0 })), [400, MARK_OFF_TEXT], `${base} a bad value`);
      assert.deepEqual(Object.values(await post(base, 'tts.set', ttsArgs)), [400, MARK_OFF_TEXT], `${base} tts.set`);
      assert.deepEqual(Object.values(await post(base, 'settings.set', { key: 'model', value: 'x', settings: { buildCacheGB: 2 } })), [400, CACHE_MARK_OFF]);
      assert.deepEqual(Object.values(await post(base, 'settings.set', { key: 'model', value: 'x', settings: { buildCacheGB: 2, ownerTests: 'on' } })), [400, OT_MARK_OFF]);
      const j = await run([process.execPath, JO, 'settings', 'set', 'bell', 'off'], { ...env, JO_URL: base });
      assert.deepEqual([j.code, j.err.trim()], [1, MARK_OFF_TEXT], `jo ${base}`);
      assert.equal((await post(base, 'settings.set', { key: 'model', value: 'x' }, { token: s.tokens['agent developer'] })).error, REFUSED, 'a token sender keeps its text, before the mark');
    }
    assert.ok(fs.readFileSync(s.config).equals(before), 'config.json byte for byte the same');
    assert.ok(logOf(s.home).some((l) => l.endsWith(' settings.set model refused: tokenless sender is unmarked (agent mark off)')));
    assert.ok(logOf(s.home).some((l) => l.endsWith(' tts.set tts refused: tokenless sender is unmarked (agent mark off)')));
  } finally {
    await e.stop();
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

test('S4 a tokenless agent (nice 11, curl, jo with JO_TOKEN removed, after setsid): the owner text for all 18 keys; S3, S5; the owner saves', { timeout: 900_000, skip: SKIP }, async () => {
  const s = scratch();
  const e = await engine(s.home);
  try {
    const ROOT = `http://127.0.0.1:${e.port}`;
    const before = fs.readFileSync(s.config);
    const env = cleanEnv({ ORCH_HOME: s.home, JO_PORT: String(e.port) });
    const n0 = logOf(s.home).length;
    for (const base of [ROOT, `${ROOT}/p/proja`]) {
      for (const [key, value] of Object.entries(KEYS18)) {
        const c = await run([...AS_AGENT, ...curlArgs(base, 'settings.set', { key, value })], env);
        assert.equal(JSON.parse(c.out).error, ONLY, `curl ${base} ${key}: ${c.out}`);
      }
      for (const key of SAMPLE) {
        const c = await run([...AS_AGENT, ...SETSID, ...curlArgs(base, 'settings.set', { key, value: KEYS18[key] })], env);
        assert.equal(JSON.parse(c.out).error, ONLY, `curl after setsid ${base} ${key}: ${c.out}`);
      }
      // S2: a bad value from an agent shell gets the owner text, never the value rule
      assert.equal(JSON.parse((await run([...AS_AGENT, ...curlArgs(base, 'settings.set', { key: 'maxDevs', value: 0 })], env)).out).error, ONLY);
      // tts.set writes the tts key: refused the same way
      assert.equal(JSON.parse((await run([...AS_AGENT, ...curlArgs(base, 'tts.set', ttsArgs)], env)).out).error, ONLY);
      // S3: refused whole, one text by precedence
      for (const [args, want] of [[{ key: 'model', value: 'x', bell: 'off' }, ONLY], [{ key: 'model', value: 'x', settings: { buildCacheGB: 2 } }, CACHE_ONLY], [{ key: 'buildCacheGB', value: 2, settings: { ownerTests: 'on', model: 'x' } }, OT_ONLY]]) {
        assert.equal(JSON.parse((await run([...AS_AGENT, ...curlArgs(base, 'settings.set', args)], env)).out).error, want, JSON.stringify(args));
      }
    }
    // jo with the token removed (env -u JO_TOKEN), also after setsid: exit 1 and the text
    for (const key of Object.keys(KEYS18).filter((k) => k !== 'tts')) {
      const j = await run([...AS_AGENT, ...SETSID, '/usr/bin/env', '-u', 'JO_TOKEN', process.execPath, JO, 'settings', 'set', key, String(KEYS18[key])], { ...env, JO_TOKEN: 'tok-dropped', JO_URL: ROOT });
      assert.deepEqual([j.code, j.err.trim()], [1, ONLY], `jo ${key}`);
    }
    for (const key of SAMPLE.filter((k) => k !== 'tts')) {
      const j = await run([...AS_AGENT, process.execPath, JO, 'settings', 'set', key, String(KEYS18[key])], { ...env, JO_URL: `${ROOT}/p/proja` });
      assert.deepEqual([j.code, j.err.trim()], [1, ONLY], `jo /p ${key}`);
    }
    assert.ok(fs.readFileSync(s.config).equals(before), 'config.json byte for byte the same: no key of any call');
    // S5: one line per refusal, the held keys in call order. Under heavy load a lookup can run out (60 s here): that is a
    // refusal too, with its own ending (test/build-cache-owner.test.mjs saw 2 of 16).
    const lines = logOf(s.home).slice(n0);
    const said = (what) => lines.some((l) => l.endsWith(` ${what} refused: tokenless sender is agent`) || l.endsWith(` ${what} refused: tokenless sender is not known within 60 s`));
    for (const key of Object.keys(KEYS18)) assert.ok(said(`settings.set ${key}`), `S5 ${key}`);
    assert.ok(said('settings.set model, bell'), 'S5 keys in call order');
    assert.ok(said('tts.set tts'));
    assert.ok(said('settings.set buildCacheGB, ownerTests, model'));
    // The owner: this process, a parent of the engine at nice 0. Retried while the lookup reads it as not the owner
    // (inside an owner-test run its ps can answer empty), never on another text.
    const asOwner = async (base, name, args) => { const end = Date.now() + 60_000; for (;;) { const r = await post(base, name, args); if (r.error !== ONLY || Date.now() > end) return r; await sleep(500); } };
    assert.deepEqual(Object.values(await asOwner(ROOT, 'settings.set', { key: 'maxDevs', value: 0 })), [400, 'Between 1 and Agents at once (8). Not saved.'], 'the owner gets the value rule');
    assert.equal((await asOwner(ROOT, 'settings.set', { key: 'model', value: 'stand-in-7' })).status, 200);
    assert.equal((await asOwner(`${ROOT}/p/proja`, 'settings.set', { key: 'bell', value: 'off' })).status, 200);
    assert.equal((await asOwner(ROOT, 'tts.set', ttsArgs)).status, 200);
    const cfg = JSON.parse(fs.readFileSync(s.config, 'utf8'));
    assert.deepEqual([cfg.model, cfg.bell, cfg.tts?.rate], ['stand-in-7', false, 1.5]); // bell is stored as a boolean
    let j;
    for (const end = Date.now() + 60_000; ;) { j = await run([process.execPath, JO, 'settings', 'set', 'model', 'stand-in-8'], env); if (j.err.trim() !== ONLY || Date.now() > end) break; await sleep(500); }
    assert.deepEqual([j.code, j.out.trim()], [0, 'Saved: model = stand-in-8. From the next job on, in every project.']);
  } finally {
    await e.stop();
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

test('S4 a sender not placed in time (the lookup hangs) gets the owner text; nothing stored', { timeout: 60_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-setowner-hang-'));
  const cfg = { ...loadConfig({ stateDir: dir }), stateDir: dir };
  const store = openStore(dir);
  const { homeApply } = await import('../lib/home.mjs');
  const stored = [];
  const orch = { set: (key, value) => { stored.push([key, value]); return { key, value }; }, settings: () => ({}), payload: () => ({}) };
  const lines = [];
  const handle = createHandler({ cfg, store, scope: 'home', orch, apply: homeApply({ cfg, registry: null, orch }), whoSent: () => new Promise(() => {}), log: (l) => lines.push(l) });
  const server = http.createServer((req, res) => handle(req, res, new URL(req.url, 'http://x').pathname));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    for (const [name, args] of [['settings.set', { key: 'model', value: 'x' }], ['settings.set', { key: 'commitAuthor', value: 'Owner <owner@example.com>' }], ['tts.set', ttsArgs]]) {
      const r = await post(base, name, args);
      assert.deepEqual(Object.values(r), [400, markOff() ? MARK_OFF_TEXT : ONLY], `${name} ${JSON.stringify(args)}`);
    }
    assert.deepEqual(stored, [], 'nothing stored');
    if (!markOff()) assert.equal(lines.at(-1), 'tts.set tts refused: tokenless sender is not known within 1 s');
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('S7: jo help names the rule and its texts word for word, the ownerTests and buildCacheGB owner texts too', async () => {
  const h = await run([process.execPath, JO, 'help'], cleanEnv());
  assert.equal(h.code, 0, h.err);
  for (const line of [
    'jo settings set <key> <value>   the owner only, on the page or from their own terminal (every key).',
    '  A token or the main orch: Only the owner changes orch-wide settings.',
    "  An agent's shell: Only the owner can change orch-wide settings, on the page or from their own terminal.",
    '  (ownerTests and buildCacheGB name their own texts.)',
    '  Mark off: Restart orch at normal priority to change orch-wide settings.',
  ]) assert.ok(h.out.includes(line), line);
  for (const t of [OT_ONLY, CACHE_ONLY]) assert.ok(h.out.includes(t), t);
  assert.doesNotMatch(h.out, /jo settings set <key> <value> +the owner only; a value/, 'the 1.9.1 wording is gone');
});
