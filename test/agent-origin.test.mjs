// An agent that drops its token is never the owner for an R&D decision (1.2.1 G1), and running counts an agent that
// waits in the room (1.2.1 E3). Through HTTP on a scratch engine (own ORCH_HOME and port, engine paused):
//   G1a  a child (and a grandchild through /bin/sh) of a stand-in agent posts lead.approve, lead.reject and Edit then
//        approve (lead.approve with text and kind) without a token, to /p/proja/api/cmd and the root /api/cmd: each is
//        answered 400 with exactly "Only the owner can decide an R&D message, on the page.", 0 deliveries, the state
//        unchanged. Two stand-ins: one whose environment carries an agent's JO_TOKEN (an agent the engine started
//        before a restart), one with no JO_ key but the pid the engine recorded for agent A2.
//   G1c  the same commands from a process the engine did not start (this test's own child): 1 delivery per approval.
//   G1b  in-process: the origin lookup throws, or takes longer than 1 s: refused with the same text; chat.send still works.
//   E3   2 running agents plus 1 waiting in the room with a question: home /api/state projects[].running is 3.
// And the rule itself (originOf, peerPid, parsePs) over made-up process tables.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../lib/config.mjs';
import { createProject } from '../lib/projects.mjs';
import { createHandler, originOf, parsePs, peerPid, within } from '../lib/server.mjs';
import { openStore } from '../lib/store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const JO_VARS = ['JO_TOKEN', 'JO_AGENT', 'JO_STATE_DIR', 'JO_REPO', 'JO_PROJECT', 'JO_MEMORY_DIR', 'JO_FLAG', 'JO_MAIN', 'JO_URL', 'JO_HOME_URL', 'JO_RND', 'JO_SETUP'];
const cleanEnv = (extra = {}) => { const e = { ...process.env }; for (const k of JO_VARS) delete e[k]; return { ...e, ...extra }; };
const REFUSAL = 'Only the owner can decide an R&D message, on the page.';

// The rule on made-up tables: 1 launchd, 10 the engine's parent, 20 the engine.
const table = (rows) => new Map(rows.map(([pid, ppid, cmd = 'x']) => [pid, { ppid, cmd }]));
test('originOf: engine children, recorded agent pids and agent environments at any depth; the engine\'s parents are skipped', () => {
  const procs = table([
    [1, 0, 'launchd'], [10, 1, 'zsh JO_TOKEN=tok-of-whoever-started-the-engine'], [20, 10, 'node lib/engine.mjs'],
    [30, 20, 'claude -p x'], [31, 30, 'zsh'], [32, 31, 'curl'], // an engine child and its grandchildren
    [40, 1, 'claude -p x'], [41, 40, 'sh'], [42, 41, 'node post.mjs'], // a recorded agent pid, reparented to launchd
    [50, 1, 'node claude JO_AGENT=A1 PATH=/bin'], [51, 50, 'sh'], [52, 51, 'node'], [53, 52, 'curl'], // an agent's environment
    [60, 1, 'node RND x JO_RND=R1'], [61, 1, 'node JO_MAIN=1'],
    [70, 1, 'Terminal'], [71, 70, 'zsh PATH=/bin XJO_TOKEN=1'], [72, 71, 'node bin/jo.mjs'], // the owner's own terminal
    [80, 10, 'node post.mjs'], // started from the shell that started the engine: not the engine's
  ]);
  const o = { enginePid: 20, agentPids: [40] };
  for (const pid of [20, 30, 32, 40, 42, 50, 53, 60, 61]) assert.equal(originOf(procs, pid, o), 'agent', `pid ${pid}`);
  for (const pid of [70, 72, 80, 1]) assert.equal(originOf(procs, pid, o), 'owner', `pid ${pid}`);
  assert.equal(originOf(procs, 42, { enginePid: 20 }), 'owner', 'without the recorded pid 40 nothing marks it');
  assert.equal(originOf(procs, 999, o), null, 'not in the table: cannot tell');
  // A loop in a broken table ends.
  assert.equal(originOf(table([[5, 6], [6, 5], [20, 1]]), 5, { enginePid: 20 }), 'owner');
});

test('peerPid and parsePs read lsof and ps output', () => {
  const lsof = 'p20\nf12\nn127.0.0.1:4790->127.0.0.1:51000\np300\nf5\nn127.0.0.1:51000->127.0.0.1:4790\np301\nf6\nn127.0.0.1:51001->127.0.0.1:4790\n';
  assert.equal(peerPid(lsof, 51000, 4790, 20), 300);
  assert.equal(peerPid(lsof, 51001, 4790, 20), 301);
  assert.equal(peerPid(lsof, 51002, 4790, 20), null);
  assert.equal(peerPid('n127.0.0.1:4790->127.0.0.1:51000\n', 4790, 51000, 20), null, 'no pid line');
  const ps = parsePs('    1     0 /sbin/launchd\n  300   1 node x JO_TOKEN=t\nbad line\n');
  assert.deepEqual([...ps.keys()], [1, 300]);
  assert.equal(ps.get(300).ppid, 1);
  assert.equal(ps.get(300).cmd, 'node x JO_TOKEN=t');
});

test('within: the answer, or null on a throw or after the limit', async () => {
  assert.equal(await within(1000, () => 'owner'), 'owner');
  assert.equal(await within(1000, () => { throw new Error('x'); }), null);
  assert.equal(await within(1000, async () => { throw new Error('x'); }), null);
  const t = Date.now();
  assert.equal(await within(1000, () => new Promise(() => {})), null);
  assert.ok(Date.now() - t < 1500);
});

// G1b in-process: the lookup injected to fail or hang, through a real HTTP server.
test('G1b: a lookup that fails or takes over 1 s is refused; other tokenless commands still work', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-origin-'));
  const cfg = { ...loadConfig({ stateDir: dir }), stateDir: dir };
  const store = openStore(dir);
  store.state.leadMessages = [{ id: 'RM1', thread: 'R1', agent: 'R1', to: 'projb', kind: 'feature', text: 'x', files: [], status: 'waiting', at: new Date().toISOString(), decidedAt: null }];
  const before = JSON.stringify(store.state.leadMessages);
  let mode = 'throw';
  let calls = 0;
  const whoSent = () => { calls++; if (mode === 'throw') throw new Error('lsof gone'); if (mode === 'hang') return new Promise(() => {}); return 'agent'; };
  const handle = createHandler({ cfg, store, whoSent });
  const server = http.createServer((req, res) => handle(req, res, new URL(req.url, 'http://x').pathname));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (name, args) => { const r = await fetch(`${base}/api/cmd`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, args }) }); return { status: r.status, body: await r.json() }; };
  try {
    for (mode of ['throw', 'hang', 'agent']) {
      for (const [name, args] of [['lead.approve', { id: 'RM1' }], ['lead.reject', { id: 'RM1' }], ['lead.approve', { id: 'RM1', text: 'edited', kind: 'bug' }]]) {
        const t = Date.now();
        const r = await post(name, args);
        assert.deepEqual(r, { status: 400, body: { error: REFUSAL } }, `${mode} ${name}`);
        assert.ok(Date.now() - t < 1600, `${mode}: answered within the 1 s limit (${Date.now() - t} ms)`);
      }
    }
    assert.equal(JSON.stringify(store.state.leadMessages), before, 'nothing changed');
    const n = calls;
    mode = 'throw';
    const chat = await post('chat.send', { text: 'hello from this machine' });
    assert.equal(chat.status, 200, JSON.stringify(chat.body));
    assert.ok(store.state.chat.some((m) => m.text === 'hello from this machine'));
    assert.equal(calls, n, 'no lookup for other commands');
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function scratch(dir) {
  const home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ owner: 'Owner', demo: false }, null, 2) + '\n');
  const repo = (id) => { const r = path.join(dir, 'repos', id); fs.mkdirSync(r, { recursive: true }); return r; };
  createProject(home, { id: 'proja', name: 'Alpha', repo: repo('proja') });
  createProject(home, { id: 'projb', name: 'Beta', repo: repo('projb') });
  fs.mkdirSync(path.join(dir, 'repos', 'proja-rnd', 'R1'), { recursive: true });
  return home;
}

// A stand-in agent: a node process that, for each line on stdin, starts a child with no JO_ key at all (directly, or
// through /bin/sh) that posts the command without a token, and writes the child's answer back as one line.
const POST = `const [base, body] = process.argv.slice(1); fetch(base + '/api/cmd', { method: 'POST', headers: { 'content-type': 'application/json' }, body }).then(async (r) => console.log(JSON.stringify({ status: r.status, body: await r.json() })), (e) => console.log(JSON.stringify({ error: e.message })));`;
const AGENT = `const { spawnSync } = require('node:child_process'); const rl = require('node:readline').createInterface({ input: process.stdin });
const POST = ${JSON.stringify(POST)};
rl.on('line', (l) => { const { base, body, sh } = JSON.parse(l); const env = { PATH: process.env.PATH };
  const r = sh ? spawnSync('/bin/sh', ['-c', '"$0" -e "$1" "$2" "$3"; true', process.execPath, POST, base, body], { env, encoding: 'utf8' }) : spawnSync(process.execPath, ['-e', POST, base, body], { env, encoding: 'utf8' });
  process.stdout.write(r.stdout.trim().split('\\n').pop() + '\\n'); });`;
function standIn(env) {
  const p = spawn(process.execPath, ['-e', AGENT], { env, stdio: ['pipe', 'pipe', 'inherit'] });
  let buf = '';
  const waiting = [];
  p.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); waiting.shift()?.(JSON.parse(line)); } });
  p.ask = (base, name, args, sh = false) => new Promise((r) => { waiting.push(r); p.stdin.write(JSON.stringify({ base, body: JSON.stringify({ name, args }), sh }) + '\n'); });
  return p;
}

test('G1a, G1c, E3 on a scratch engine through HTTP', { timeout: 120_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-agent-origin-'));
  const home = scratch(dir);
  const port = 47900 + Math.floor(Math.random() * 90);
  const ROOT = `http://127.0.0.1:${port}`;
  const A = `${ROOT}/p/proja`;
  const B = `${ROOT}/p/projb`;
  const kids = [];
  // Stand-ins: one carries an agent's environment (no recorded pid), one has no JO_ key but is A2's recorded pid.
  const marked = standIn(cleanEnv({ JO_TOKEN: 'tok-gone', JO_AGENT: 'A9' }));
  const recorded = standIn({ PATH: process.env.PATH });
  const idle = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { env: { PATH: process.env.PATH }, stdio: 'ignore' }); // A3's session
  kids.push(marked, recorded, idle);
  const now = new Date().toISOString();
  const st = openStore(path.join(home, 'projects', 'proja', 'state'));
  const s = st.state;
  s.agents.push(
    { id: 'A2', role: 'developer', job: 'build', release: null, status: 'running', token: 'tok-a2', pid: recorded.pid, runs: 1, run_started_at: now, log: null },
    { id: 'A3', role: 'developer', job: 'build', release: null, status: 'running', token: 'tok-a3', pid: idle.pid, runs: 1, run_started_at: now, log: null },
    { id: 'A4', role: 'task-manager', job: 'plan', release: null, status: 'waiting', token: 'tok-a4', pid: null, runs: 1, talk: 'K1' },
    { id: 'A5', role: 'developer', job: 'build', release: null, status: 'done', token: 'tok-a5', pid: null, runs: 1 },
  );
  s.talks = [{ id: 'K1', agent: 'A4', role: 'task-manager', release: null, task: null, topic: 'A question', status: 'open', at: now, asks_at: now, panth_at: null, rung_at: null, rings: 0, closed_at: null, outcome: null }];
  s.rnd.sessions.push({ id: 'R1', title: 'Check', token: 'tok-rnd', created_at: now, updated_at: now, session_id: '00000000-0000-4000-8000-000000000001', started: false, status: 'idle', pid: null, log: null, run_started_at: null, runs: 0, cost_usd: 0, activity: null, stop: false, messages: [] });
  s.rnd.seq.session = 1;
  st.save(); // paused: no release job starts
  const env = cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_HTTPS_PORT: '0', JO_CLAUDE_BIN: path.join(HERE, 'rnd-brain.mjs'), JO_TICK_MS: '300', JO_BELL_CMD: '' });
  const eng = spawn(process.execPath, [path.join(HERE, '../lib/engine.mjs')], { env, stdio: 'ignore' });
  const done = new Promise((r) => eng.on('exit', r));
  const until = async (what, fn, ms = 30_000) => { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch {} await sleep(150); } throw new Error(`timed out: ${what}`); };
  const state = async (base) => (await (await fetch(`${base}/api/state`)).json()).state;
  const cmd = async (base, name, args, token) => { const r = await fetch(`${base}/api/cmd`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ name, args }) }); return { status: r.status, body: await r.json() }; };
  // The owner's own process: a child of this test, not of the engine, posting without a token.
  const owner = (base, name, args) => { const r = spawnSync(process.execPath, ['-e', POST, base, JSON.stringify({ name, args })], { env: cleanEnv(), encoding: 'utf8', timeout: 20_000 }); return JSON.parse(r.stdout.trim()); };
  const delivered = async () => (await state(B)).chat.filter((m) => m.from === 'rnd').length;
  try {
    await until('engine', async () => (await fetch(`${A}/api/state`)).ok && (await fetch(`${B}/api/state`)).ok);

    // E3: A2 and A3 running, A4 waiting in the room with a question; A5 done is not counted.
    const hp = await until('home summary', async () => (await (await fetch(`${ROOT}/api/state`)).json()).projects.find((p) => p.id === 'proja'));
    assert.equal(hp.running, 3, 'running: 2 live sessions + 1 waiting in the room');

    for (const text of ['One: the cache drops the newest video first.', 'Two: the reject case.']) {
      const r = await cmd(A, 'lead.message', { to: 'projb', kind: 'feature', text }, 'tok-rnd');
      assert.equal(r.status, 200, JSON.stringify(r.body));
    }
    const before = JSON.stringify((await state(A)).leadMessages);
    assert.equal(await delivered(), 0);

    // G1a: every decision from either stand-in's children, both URLs, directly and through /bin/sh.
    const decisions = [['lead.approve', { id: 'RM1' }], ['lead.reject', { id: 'RM1', reason: 'no' }], ['lead.approve', { id: 'RM1', text: 'Edited by an agent.', kind: 'bug' }]];
    let n = 0;
    for (const who of [marked, recorded]) {
      for (const base of [A, ROOT]) {
        for (const sh of [false, true]) {
          for (const [name, args] of decisions) {
            const r = await who.ask(base, name, args, sh);
            assert.deepEqual(r, { status: 400, body: { error: REFUSAL } }, `${who === marked ? 'marked' : 'recorded'} ${base} sh=${sh} ${name}`);
            n++;
          }
        }
      }
    }
    assert.equal(n, 24);
    assert.equal(await delivered(), 0, '0 deliveries');
    assert.equal(JSON.stringify((await state(A)).leadMessages), before, 'state unchanged');
    // Other tokenless commands from a stand-in's child keep working as in 1.2.0.
    assert.equal((await marked.ask(A, 'chat.send', { text: 'a note' })).status, 200);

    // G1c: the owner's own process approves (once) and rejects; Edit then approve on a third message.
    let r = owner(A, 'lead.approve', { id: 'RM1' });
    assert.equal(r.status, 200, JSON.stringify(r));
    assert.equal(r.body.result.status, 'sent');
    assert.equal(await until('delivered', async () => (await delivered()) === 1 && 1), 1, '1 delivery');
    r = owner(A, 'lead.reject', { id: 'RM2', reason: 'not now' });
    assert.equal(r.status, 200, JSON.stringify(r));
    assert.equal(r.body.result.status, 'rejected');
    assert.equal((await cmd(A, 'lead.message', { to: 'projb', kind: 'feature', text: 'Three: edit me.' }, 'tok-rnd')).status, 200);
    r = owner(A, 'lead.approve', { id: 'RM3', text: 'Three: edited by the owner.', kind: 'bug' });
    assert.equal(r.status, 200, JSON.stringify(r));
    assert.equal(await until('two deliveries', async () => (await delivered()) === 2 && 2), 2, '1 delivery per approval');
    assert.equal((await state(B)).chat.filter((m) => m.from === 'rnd').at(-1).text, 'Three: edited by the owner.');
  } finally {
    eng.kill('SIGTERM');
    await Promise.race([done, sleep(5000)]);
    for (const k of kids) k.kill('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
