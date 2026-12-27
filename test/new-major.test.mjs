// 1.4.0 M1-M5: jo project update --major on a project with a release: owner only, refusals, N.0.0 next, lines.
//
// The texts are the release document's (knowledge/releases/1.4.0/new-major.html), typed here, never read from the code.
//   rules     lib/home.mjs project.update over a scratch ORCH_HOME with a registry stand-in (the engine's live states):
//             M1 who may, M2 each refusal in its order and all or nothing, M3 the versions table, M5 both lines. The
//             owner here is the actor the server makes for a tokenless request it placed as the owner.
//   engine    a scratch engine: real tokens over HTTP on the root URL and /p/<id>/ (every persona, R&D, Setup Agent,
//             Main agent, x-jo-actor main) and a tokenless process an agent session started get the owner text; the
//             owner's own jo (skipped when the engine has the agent mark off, as the G1 cases) moves Beta to major 2.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { decide } from '../lib/flow.mjs';
import { homeApply } from '../lib/home.mjs';
import * as lead from '../lib/lead.mjs';
import { createProject, getProject } from '../lib/projects.mjs';
import { markOff, spawnSession } from '../lib/runner.mjs';
import { makeRelease, newState, nextPatch, openStore } from '../lib/store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const JO = path.join(HERE, '../bin/jo.mjs');
const MARK_OFF = markOff() && `this test runs at nice ${os.getPriority()}: its engine has the agent mark off (G1g) and refuses the owner's tokenless major too; run it at normal priority`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const M1 = 'Only the owner can set a new major, on the page or from their own terminal.';
const M2 = '--major needs a whole number from 0 to 999.';
const M3 = (n, cur) => `Major ${n} is not higher than this project's major ${cur}: a new major must be higher.`;
const M4 = (v, stage) => `Release ${v} is open (${stage}): drop it or let it finish before a new major.`;
const ROOM = (name, n, hm, next) => `You moved ${name} to major ${n} at ${hm}. The next release is ${next}.`;
const LOG = (from, to, id) => `project.update major ${from} -> ${to} by owner (project ${id})`;
const hm = (d = new Date()) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

const OWNER = { kind: 'owner', origin: 'owner' };
const rel = (id, stage, extra = {}) => ({ ...makeRelease({ id, title: `Release ${id}`, ...extra }), stage });
const dropped = (id, extra) => ({ ...rel(id, 'dropped', extra), dropped: { at: new Date().toISOString(), why: 'x', stage: 'queued' } });

/** A scratch ORCH_HOME with one project per state given, and project.update as the engine's home scope runs it. */
function rules(states) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-new-major-'));
  const home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true });
  const live = new Map();
  for (const [id, { name = id, major = 1, fn }] of Object.entries(states)) {
    const repo = path.join(dir, 'repos', id);
    fs.mkdirSync(repo, { recursive: true });
    createProject(home, { id, name, repo, settings: { major } });
    const s = newState({ major });
    s.setup = { done: true };
    s.engine.paused = false;
    fn?.(s);
    live.set(id, { store: { state: s, save() {} } });
  }
  const registry = { get: (id) => live.get(id), refresh() { for (const [id, e] of live) e.store.state.major = getProject(home, id).settings.major ?? 1; }, summary: () => ({}) };
  const run = homeApply({ cfg: { home, major: 1 }, registry });
  const logs = [];
  const update = (args, actor = OWNER) => run({}, 'project.update', args, actor, { log: (l) => logs.push(l) });
  return { home, dir, live, update, logs, state: (id) => live.get(id).store.state, project: (id) => getProject(home, id), done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
const fails = (fn, text) => assert.throws(fn, (e) => { assert.equal(e.message, text); return true; });

test('M1: without a release as today (owner, main orch, Main agent); with one the owner only', () => {
  const x = rules({ projn: {}, proja: { name: 'Alpha', fn: (s) => s.releases.push(rel('1.0.0', 'achieved')) } });
  try {
    for (const [actor, n] of [[{ kind: 'main' }, 3], [{ kind: 'rnd', id: 'R1' }, 4], [{ kind: 'owner' }, 5]]) {
      const out = x.update({ id: 'projn', settings: { major: String(n) } }, actor);
      assert.equal(out.settings.major, n);
      assert.equal('next' in out, false, 'no next without a release');
    }
    assert.deepEqual(x.state('projn').chat, [], 'no Lead room line without a release');
    assert.deepEqual(x.logs, []);
    for (const actor of [{ kind: 'main' }, { kind: 'rnd', id: 'R1' }, { kind: 'owner' }, { kind: 'agent', id: 'A1', role: 'developer' }]) fails(() => x.update({ id: 'proja', settings: { major: '2' } }, actor), M1);
    for (const [origin, end] of [['agent', 'agent'], ['main', 'main'], ['unmarked (agent mark off)', 'unmarked (agent mark off)']]) {
      assert.throws(() => x.update({ id: 'proja', settings: { major: '2' } }, { kind: 'owner', origin }), (e) => e.message === M1 && e.log === `project.update major proja refused: tokenless sender is ${end}`);
    }
    assert.throws(() => x.update({ id: 'proja', settings: { major: '2' } }, { kind: 'owner', origin: null, late: 'not known within 1 s' }), (e) => e.log === 'project.update major proja refused: tokenless sender is not known within 1 s');
    // other settings of a project with a release, with no major, stay as today
    assert.equal(x.update({ id: 'proja', settings: { ship: 'echo x' } }, { kind: 'main' }).settings.ship, 'echo x');
    assert.equal(x.project('proja').settings.major, 1);
  } finally { x.done(); }
});

test('M2: the refusals in their order, word for word; all or nothing', () => {
  const x = rules({
    proja: { name: 'Alpha', fn: (s) => s.releases.push(rel('1.0.0', 'achieved'), rel('1.0.1', 'build', { kind: 'patch', parent: '1.0.0' }), rel('1.1.0', 'queued')) },
    projq: { fn: (s) => s.releases.push(rel('1.0.0', 'achieved'), rel('1.1.0', 'queued'), rel('1.2.0', 'queued')) },
    projd: { fn: (s) => s.releases.push(rel('1.0.0', 'patched'), dropped('1.0.1'), dropped('1.1.0')) },
  });
  try {
    const before = fs.readFileSync(path.join(x.home, 'projects', 'proja', 'project.json'), 'utf8');
    fails(() => x.update({ id: 'proja', settings: { major: 'x' } }, { kind: 'main' }), M1); // 1 before 2
    // a null would remove the setting and lower the major to its default: it is a major given like any other
    for (const actor of [{ kind: 'main' }, { kind: 'rnd', id: 'R1' }]) fails(() => x.update({ id: 'proja', settings: { major: null } }, actor), M1);
    fails(() => x.update({ id: 'proja', settings: { major: null } }), M2);
    for (const v of ['1.5', '-1', '1000', '02', 'x', '', ' ']) fails(() => x.update({ id: 'proja', settings: { major: v } }), M2); // 2 before 4
    fails(() => x.update({ id: 'proja', settings: { major: 1 } }), M3(1, 1)); // 3 before 4
    fails(() => x.update({ id: 'proja', settings: { major: '0' } }), M3(0, 1));
    fails(() => x.update({ id: 'proja', settings: { major: '2' } }), M4('1.0.1', 'build')); // the release in flight
    fails(() => x.update({ id: 'projq', settings: { major: '2' } }), M4('1.2.0', 'queued')); // else the newest queued
    // all or nothing: the other flags of a refused call change nothing
    fails(() => x.update({ id: 'proja', name: 'Renamed', settings: { major: '2', ship: 'echo shipped', commit: false } }), M4('1.0.1', 'build'));
    assert.equal(fs.readFileSync(path.join(x.home, 'projects', 'proja', 'project.json'), 'utf8'), before, 'project.json unchanged');
    assert.equal(x.state('proja').major, 1);
    assert.deepEqual(x.state('proja').chat, []);
    // every release achieved, patched or dropped: accepted, with the other flags
    const out = x.update({ id: 'projd', name: 'Delta', settings: { major: '2', ship: 'echo shipped' } });
    assert.deepEqual([out.id, out.major, out.next, out.name, out.settings.ship], ['projd', 2, '2.0.0', 'Delta', 'echo shipped']);
  } finally { x.done(); }
});

test('M3: the version that follows, row by row; nothing starts at the change', () => {
  const x = rules({
    r1: { fn: (s) => s.releases.push(rel('1.0.0', 'patched'), dropped('1.0.1', { kind: 'patch', parent: '1.0.0' }), dropped('1.1.0')) },
    r2: { fn: (s) => { s.releases.push(Object.assign(rel('1.3.3', 'achieved'), { stages: { achieved: { started_at: '2026-12-01T00:00:00.000Z' } } })); } },
    r3: { major: 0, fn: (s) => { s.setup = { done: true, from: '0.14.3' }; s.releases.push(rel('0.15.0', 'achieved')); } },
  });
  try {
    // row 1: 2.0.0 next; a bug patch as today with no achieved release (1.0.0, skipping the dropped 1.0.1)
    assert.equal(x.update({ id: 'r1', settings: { major: '2' } }).next, '2.0.0');
    const s1 = x.state('r1');
    assert.equal(lead.startRelease(s1, { title: 'Two' }).id, '2.0.0');
    assert.equal(nextPatch(s1, '1.0.0'), '1.0.2');
    // row 2: 2.0.0, then 2.1.0; a patch of 1.3.3 is 1.3.4 until a 2.x is achieved; then 2.x.(y+1)
    assert.equal(x.update({ id: 'r2', settings: { major: 2 } }).next, '2.0.0');
    const s2 = x.state('r2');
    assert.deepEqual(decide(s2, { maxAgents: 9, maxDevs: 9, stallHours: 99 }).filter((j) => j.role === 'product-owner' && j.job !== 'next'), [], 'no product owner job at the change');
    const v2 = lead.startRelease(s2, { title: 'Two' });
    assert.equal(v2.id, '2.0.0');
    s2.chat.push({ id: 'C9', at: new Date().toISOString(), from: 'owner', kind: 'bug', text: 'broken', status: 'new' });
    assert.equal(decide(s2, { maxAgents: 9, maxDevs: 9, stallHours: 99 }).find((j) => j.job === 'bug').release, '1.3.3');
    assert.equal(nextPatch(s2, '1.3.3'), '1.3.4');
    Object.assign(v2, { stage: 'achieved' });
    v2.stages.achieved = { started_at: '2026-12-20T00:00:00.000Z' };
    assert.equal(decide(s2, { maxAgents: 9, maxDevs: 9, stallHours: 99 }).find((j) => j.job === 'bug').release, '2.0.0');
    assert.equal(nextPatch(s2, '2.0.0'), '2.0.1');
    assert.equal(lead.startRelease(s2, { title: 'Three' }).id, '2.1.0');
    // row 3: set up with --from 0.14.3, 0.15.0 achieved, major 1: 1.0.0 next, a patch of 0.15.0 is 0.15.1
    assert.equal(x.update({ id: 'r3', settings: { major: '1' } }).next, '1.0.0');
    assert.equal(nextPatch(x.state('r3'), '0.15.0'), '0.15.1');
    assert.equal(x.state('r3').setup.from, '0.14.3', 'setup.from stays');
    // row 4: 2.0.0 dropped right after: the major stays 2, the next is 2.1.0 (D6)
    const s4 = x.state('r1');
    Object.assign(s4.releases.find((r) => r.id === '2.0.0'), { stage: 'dropped', dropped: { at: new Date().toISOString(), why: 'x', stage: 'queued' } });
    assert.equal(s4.major, 2);
    assert.equal(lead.startRelease(s4, { title: 'Again' }).id, '2.1.0');
  } finally { x.done(); }
});

test('M5: one Lead room line and one engine.log line; none without a release', () => {
  const x = rules({ proja: { name: 'Alpha', fn: (s) => s.releases.push(rel('1.0.0', 'achieved')) }, projn: {} });
  try {
    const n = x.state('proja').chat.length;
    x.update({ id: 'proja', settings: { major: '2' } });
    const lines = x.state('proja').chat.slice(n);
    assert.equal(lines.length, 1);
    assert.equal(lines[0].from, 'lead');
    assert.equal(lines[0].text, ROOM('Alpha', 2, hm(new Date(lines[0].at)), '2.0.0'));
    assert.deepEqual(x.logs, [LOG(1, 2, 'proja')]);
    x.update({ id: 'projn', settings: { major: '3' } });
    assert.deepEqual(x.state('projn').chat, []);
    assert.equal(x.logs.length, 1);
  } finally { x.done(); }
});

// ── the engine layer ──
const JO_VARS = ['JO_TOKEN', 'JO_AGENT', 'JO_STATE_DIR', 'JO_REPO', 'JO_PROJECT', 'JO_MEMORY_DIR', 'JO_FLAG', 'JO_MAIN', 'JO_URL', 'JO_HOME_URL', 'JO_RND', 'JO_SETUP'];
const cleanEnv = (extra = {}) => { const e = { ...process.env }; for (const k of JO_VARS) delete e[k]; return { ...e, ...extra }; };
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
const freePort = async () => { for (;;) { const p = await new Promise((ok, bad) => { const s = net.createServer(); s.on('error', bad); s.listen(0, '0.0.0.0', () => { const { port } = s.address(); s.close(() => ok(port)); }); }); if (p >= 50_000) return p; } };

test('M1, M2, M5 on a scratch engine through HTTP and jo', { timeout: 600_000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-new-major-eng-'));
  const home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ owner: 'Owner', demo: false }, null, 2) + '\n');
  const now = new Date().toISOString();
  const session = (id, title, token, extra = {}) => ({ id, title, token, created_at: now, updated_at: now, session_id: `00000000-0000-4000-8000-00000000000${id.slice(1)}`, started: false, status: 'idle', pid: null, log: null, run_started_at: null, runs: 0, cost_usd: 0, activity: null, stop: false, messages: [], ...extra });
  const seed = (id, name, fn) => {
    const repo = path.join(dir, 'repos', id);
    fs.mkdirSync(repo, { recursive: true });
    createProject(home, { id, name, repo });
    const st = openStore(path.join(home, 'projects', id, 'state'));
    st.state.setup = { done: true, at: now, by: 'owner', summary: null };
    fn(st.state);
    st.save();
  };
  seed('proja', 'Alpha', (s) => {
    s.releases.push(rel('1.0.0', 'achieved'), rel('1.0.1', 'build', { kind: 'patch', parent: '1.0.0' }));
    Object.assign(s.releases[0], { story: { text: 's' }, next_asked: true });
    s.agents.push(...[['A1', 'product-owner', 'tok-po'], ['A2', 'task-manager', 'tok-tm'], ['A3', 'developer', 'tok-dev'], ['A4', 'qaqc', 'tok-qa']].map(([id, role, token]) => ({ id, role, job: 'x', release: null, status: 'done', token, runs: 1 })));
    s.seq.agent = 4;
    s.rnd.sessions.push(session('R1', 'R&D', 'tok-rnd'), session('R2', 'Setup', 'tok-setup', { role: 'setup' }));
  });
  seed('projb', 'Beta', (s) => {
    s.releases.push(rel('1.0.0', 'achieved'), dropped('1.1.0'));
    Object.assign(s.releases[0], { story: { text: 's' }, next_asked: true });
  });
  const hs = openStore(path.join(home, 'home'));
  hs.state.rnd.sessions.push(session('R1', 'Main', 'tok-main'));
  hs.save();
  const plan = path.join(dir, 'plan.json');
  fs.writeFileSync(plan, JSON.stringify({ i: 0, calls: [], steps: Array(50).fill('hang') }));
  const port = await freePort();
  const eng = spawn(process.execPath, [path.join(HERE, '../lib/engine.mjs')], { env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_HTTPS_PORT: '0', JO_CLAUDE_BIN: path.join(HERE, 'fake-claude.mjs'), JO_TICK_MS: '300', JO_BELL_CMD: '', FAKE_PLAN: plan, JO_ORIGIN_MS: '60000' }), stdio: 'ignore' });
  const gone = new Promise((r) => eng.on('exit', r));
  const ROOT = `http://127.0.0.1:${port}`;
  const until = async (what, fn, ms = 60_000) => { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch {} await sleep(150); } throw new Error(`timed out: ${what}`); };
  const logLines = () => { try { return fs.readFileSync(path.join(home, 'engine.log'), 'utf8').split('\n').filter(Boolean); } catch { return []; } };
  const pjson = (id) => fs.readFileSync(path.join(home, 'projects', id, 'project.json'), 'utf8');
  const post = async (base, args, { token, main } = {}) => {
    const r = await fetch(`${base}/api/cmd`, { method: 'POST', headers: { 'content-type': 'application/json', origin: ROOT, ...(token ? { authorization: `Bearer ${token}` } : {}), ...(main ? { 'x-jo-actor': 'main' } : {}) }, body: JSON.stringify({ name: 'project.update', args }) });
    return [r.status, (await r.json()).error];
  };
  const ownerJo = async (args) => {
    const end = Date.now() + 240_000;
    for (;;) {
      const n = logLines().length;
      const r = await new Promise((ok) => {
        const c = spawn(process.execPath, [JO, ...args], { detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(port) }) });
        let out = '', err = '';
        c.stdout.on('data', (d) => { out += d; });
        c.stderr.on('data', (d) => { err += d; });
        c.on('exit', (code) => ok({ status: code, stdout: out, stderr: err }));
      });
      if (!logLines().slice(n).some((l) => / refused: tokenless sender is not known within /.test(l)) || Date.now() > end) return r;
      await sleep(2000);
    }
  };
  try {
    await until('the engine', async () => (await (await fetch(`${ROOT}/api/state`)).json()).releaseDrop === true);
    await t.test('M1: every token, the main orch and an agent-started tokenless process get the owner text', async () => {
      const before = pjson('proja');
      for (const base of [ROOT, `${ROOT}/p/proja`]) {
        for (const token of ['tok-po', 'tok-tm', 'tok-dev', 'tok-qa', 'tok-rnd', 'tok-setup', 'tok-main']) assert.deepEqual(await post(base, { id: 'proja', settings: { major: '2' } }, { token }), [400, M1], `${token} at ${base}`);
        assert.deepEqual(await post(base, { id: 'proja', settings: { major: '2' } }, { main: true }), [400, M1], `main at ${base}`);
      }
      const end = Date.now() + 240_000;
      for (;;) {
        const n = logLines().length;
        const c = spawnSession(process.execPath, [JO, 'project', 'update', 'proja', '--major', '2'], { env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(port) }), detached: true, stdio: ['ignore', 'ignore', 'pipe'] });
        let err = '';
        c.stderr.on('data', (d) => { err += d; });
        assert.deepEqual([await new Promise((r) => c.on('exit', r)), err], [1, `${M1}\n`]);
        const line = await until('its refusal line', () => logLines().slice(n).find((l) => l.includes('project.update major proja refused: tokenless sender is ')));
        if (line.endsWith('not known within 60 s') && Date.now() < end) continue;
        assert.ok(line.endsWith(`project.update major proja refused: tokenless sender is ${MARK_OFF ? 'unmarked (agent mark off)' : 'agent'}`), line);
        break;
      }
      assert.equal(pjson('proja'), before, 'project.json unchanged');
    });

    await t.test('M2, M5 from the owner\'s own terminal', { skip: MARK_OFF }, async () => {
      const before = pjson('proja');
      for (const [v, text] of [['1.5', M2], ['02', M2], ['', M2], ['1', M3(1, 1)], ['2', M4('1.0.1', 'build')]]) {
        const r = await ownerJo(['project', 'update', 'proja', '--major', v, '--ship', 'echo x']);
        assert.deepEqual([r.status, r.stderr], [1, `${text}\n`], v);
      }
      assert.equal(pjson('proja'), before, 'nothing of the call changed');
      const n = logLines().length;
      const r = await ownerJo(['project', 'update', 'projb', '--major=2']);
      assert.equal(r.status, 0, r.stderr);
      const out = JSON.parse(r.stdout);
      assert.deepEqual([out.id, out.major, out.next], ['projb', 2, '2.0.0']);
      const s = (await (await fetch(`${ROOT}/p/projb/api/state`)).json()).state;
      assert.equal(s.major, 2);
      const line = s.chat.filter((m) => m.from === 'lead').at(-1);
      assert.equal(line.text, ROOM('Beta', 2, hm(new Date(line.at)), '2.0.0'));
      assert.ok(logLines().slice(n).some((l) => l.endsWith(` ${LOG(1, 2, 'projb')}`)));
      // a second move: 2 is not higher than 2
      const again = await ownerJo(['project', 'update', 'projb', '--major', '2']);
      assert.deepEqual([again.status, again.stderr], [1, `${M3(2, 2)}\n`]);
    });
  } finally {
    eng.kill('SIGTERM');
    await gone;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
