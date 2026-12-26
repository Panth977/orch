// 1.3.0 A1-A6, I2, I3: the owner's message goes into a working agent's running session within 2 s, exactly once and
// in order; an agent in jo room wait gets it there, an ended one is resumed with it; a message added to a running
// product owner request goes into that session (A5), or to the lead as a feature when the job ended first (A6).
// A scratch engine (own ORCH_HOME and ports) runs test/fake-claude.mjs, which records every input line with its time.
// 1.3.1 A3a: a line longer than the pipe is marked delivered only once whole; a stand-in held with SIGSTOP is the
// reader that does not read, so the order of events is made by the test, not by a time margin (C3). The 2 s budgets of
// A1, A2 and A5 are QAQC measurements: printed here, not asserted, so a loaded machine cannot fail them.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { openRequests } from '../lib/commands.mjs';
import { liveFor } from '../lib/room.mjs';
import { openInput, settleWrite, takesInput, userLine, writeInput } from '../lib/runner.mjs';
import { createProject } from '../lib/projects.mjs';
import { openStore } from '../lib/store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const JO = path.join(HERE, '../bin/jo.mjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const JO_VARS = ['JO_TOKEN', 'JO_AGENT', 'JO_STATE_DIR', 'JO_REPO', 'JO_PROJECT', 'JO_MEMORY_DIR', 'JO_FLAG', 'JO_MAIN', 'JO_URL', 'JO_HOME_URL', 'JO_RND', 'JO_SETUP'];
const cleanEnv = (extra = {}) => { const e = { ...process.env }; for (const k of JO_VARS) delete e[k]; return { ...e, ...extra }; };
// A port the system gives (listen on 0), above 49999 where no test file picks a random one (1.3.0 F132). The engine is ours
// only when the state it serves names its pid: another run may have taken the port in between, then try a new one.
const freePort = async () => { for (;;) { const p = await new Promise((ok, bad) => { const s = net.createServer(); s.on('error', bad); s.listen(0, '0.0.0.0', () => { const { port } = s.address(); s.close(() => ok(port)); }); }); if (p >= 50_000) return p; } };
async function startEngine(home, envFor, port = null) {
  for (let i = 0; i < 6; i++) {
    const p = port ?? await freePort();
    port = null;
    const eng = spawn(process.execPath, [path.join(HERE, '../lib/engine.mjs')], { env: envFor(p), stdio: 'ignore' });
    let gone = false;
    eng.on('exit', () => { gone = true; });
    const end = Date.now() + 30_000;
    while (!gone && Date.now() < end) {
      // One try per poll (no retry): a refused start shows at once and the loop sees the engine gone.
      try { if ((await (await request(`http://127.0.0.1:${p}/p/proja/api/state`, { method: 'GET', headers: {}, ms: 5_000 })).json()).state.engine.pid === eng.pid) return { eng, port: p }; } catch {}
      await sleep(100);
    }
    eng.kill('SIGTERM');
    while (!gone) await sleep(50); // its pid file goes with it: the next start would refuse while it stands
  }
  throw new Error('the scratch engine did not start');
}
// Every request to the scratch engine goes through here (1.3.3 R2, F159). Its own connection (agent: false): a spawnSync
// (jo) blocks this process for seconds on a loaded machine, the engine closes a kept-alive socket meanwhile and the
// global fetch's next request got ECONNRESET ("fetch failed" at load 235-310). A request the engine could not take
// (refused, reset, no answer in 30 s) is tried again within one overall limit: 90 s, and never past the case's own
// deadline (caseEnd), each try's wait cut to what is left. A POST is tried again only when it never reached the
// engine, so a command is never sent twice. An answer that arrives whole, any status (a 4xx refusal too), is never
// retried: it goes back to the case, which asserts on it.
const NET_LIMIT_MS = 90_000;
let caseEnd = Infinity; // set by each engine case to its deadline
const request = (url, { method, headers, body, ms = 30_000 }) => new Promise((ok, bad) => {
  let sent = false;
  const r = http.request(url, { method, headers, agent: false, timeout: ms }, (res) => {
    const parts = [];
    res.on('data', (d) => parts.push(d));
    res.on('end', () => { const text = Buffer.concat(parts).toString('utf8'); ok({ ok: res.statusCode < 300, status: res.statusCode, text: async () => text, json: async () => JSON.parse(text) }); });
    res.on('error', (e) => { e.retry = method === 'GET'; bad(e); });
  });
  r.on('socket', (sock) => sock.once('connect', () => { sent = true; }));
  r.on('timeout', () => r.destroy(Object.assign(new Error(`no answer in ${ms} ms: ${method} ${url}`), { code: 'ETIMEDOUT' })));
  r.on('error', (e) => { e.retry = method === 'GET' || !sent; bad(e); });
  r.end(body);
});
const fetch = async (url, { method = 'GET', headers = {}, body } = {}) => {
  const end = Math.min(Date.now() + NET_LIMIT_MS, caseEnd);
  for (let i = 0; ; i++) {
    try { return await request(url, { method, headers, body, ms: Math.max(1_000, Math.min(30_000, end - Date.now())) }); } catch (e) {
      if (!e.retry || Date.now() + 500 > end) throw e;
      await sleep(Math.min(250 * 2 ** i, 2_000));
    }
  }
};
// One budget per engine case (1.3.3 R2, F159): every wait in the case shares one deadline, so a step slowed by a loaded
// machine leaves less to the rest instead of failing on a limit of its own; a run out of time fails in until() with the
// step's name, before the runner's own limit. The stand-ins' lifetimes in each plan leave the room a loaded machine
// needs between the owner's messages, and the owner's own sends in those windows go over HTTP, not through a jo process.
const BUDGET_MS = 840_000;
const stopEngine = (eng) => new Promise((ok) => { if (eng.exitCode != null || eng.signalCode) return ok(); eng.on('exit', ok); eng.kill('SIGTERM'); });

test('openRequests: only live intake and feature jobs of the product owner, from an owner item (I3)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-openreq-'));
  const log = path.join(dir, 'A1-1.jsonl');
  fs.writeFileSync(log, '{"type":"assistant","message":{"content":[]}}\n');
  const done = path.join(dir, 'A9-1.jsonl');
  fs.writeFileSync(done, '{"type":"assistant"}\n{"type":"result","structured_output":{"status":"done","summary":"x"}}\n');
  const live = { status: 'running', pid: process.pid, input: path.join(dir, 'in'), log };
  const s = {
    chat: [{ id: 'C1', from: 'owner', kind: 'feature', text: 'Feature one\nmore' }, { id: 'C2', from: 'rnd', kind: 'feature', text: 'From R&D' }, { id: 'C3', from: 'owner', kind: 'feature', text: 'x' }],
    agents: [
      { id: 'A1', role: 'product-owner', job: 'feature', chat: 'C1', ...live },
      { id: 'A2', role: 'product-owner', job: 'feature', chat: 'C2', ...live }, // an approved R&D message: not the owner's
      { id: 'A3', role: 'product-owner', job: 'plan', chat: null, ...live },
      { id: 'A4', role: 'developer', job: 'build', chat: null, ...live },
      { id: 'A5', role: 'product-owner', job: 'intake', chat: 'C3', ...live, input: null }, // a session started before 1.3.0
      { id: 'A9', role: 'product-owner', job: 'intake', chat: 'C3', ...live, log: done }, // gave its result
      { id: 'A6', role: 'product-owner', job: 'intake', chat: 'C3', ...live, status: 'done' },
    ],
  };
  assert.deepEqual(openRequests(s), [{ agent: 'A1', persona: 'product-owner', chat: 'C1', title: 'Feature one' }]);
  assert.ok(takesInput(s.agents[0]));
  assert.ok(!takesInput(s.agents[5]), 'a session that gave its result takes no input (A4)');
  // What goes in live: room messages to it and messages added to its request, not yet read, in order.
  s.chat.push({ id: 'C4', from: 'owner', kind: 'talk', to: ['A1'], text: 'a' }, { id: 'C5', from: 'owner', kind: 'talk', to: ['A11'], text: 'b' },
    { id: 'C6', from: 'owner', kind: 'feature', added: true, to: 'A1', text: 'c' }, { id: 'C7', from: 'owner', kind: 'talk', to: ['A1'], text: 'd', read: ['A1'] });
  assert.deepEqual(liveFor(s, 'A1').map((m) => m.id), ['C4', 'C6'], 'A11 is not A1; read is not given again');
});

test('live delivery into running sessions: room, R&D, Main agent, Setup, add to a request (A1-A6)', { timeout: BUDGET_MS + 60_000 }, async (t) => {
  const deadline = caseEnd = Date.now() + BUDGET_MS;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-live-'));
  const home = path.join(dir, 'home');
  const repo = path.join(dir, 'repos', 'proja');
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ owner: 'Owner', demo: false, maxAgents: 12, liveSettleMs: 30000, liveQueueMs: 6000, assumeSessions: true, rndClones: '<repo>-rnd' }, null, 2) + '\n');
  createProject(home, { id: 'proja', name: 'Alpha', repo });
  const sdir = path.join(home, 'projects', 'proja', 'state');
  const st = openStore(sdir);
  st.state.setup = { done: true }; // set up: the owner's feature is taken (1.2.7 G1; createProject leaves it open, 1.2.9 R1)
  Object.assign(st.state.roadmap, { n: 1, set_at: new Date().toISOString() }); // features go to feature jobs
  st.state.engine.paused = false;
  st.save();
  const plan = path.join(dir, 'plan.json');
  fs.writeFileSync(plan, JSON.stringify({ i: 0, calls: [], steps: [], by: {
    // A1 must read the owner's four messages before its tool call, A2 still run when the owner adds to it, A3 still
    // wait in the room when the owner writes: lifetimes that leave a loaded machine room (16, 8, 40, 9 s failed at 250+).
    'proja-A1': [{ do: 'livetool', ms: 60_000, toolMs: 40_000 }], // the room agent
    'proja-A2': [{ do: 'live', ms: 300_000 }], // the request the owner adds to (A5)
    'proja-A3': [{ do: 'live', ms: 60_000, status: 'waiting' }, 'done'], // room wait, then ended and resumed
    'proja-A4': [{ do: 'live', ms: 2_000 }, 'done'], // its result comes, then a message before it exits
    'proja-A5': [{ do: 'live', ms: 1_000 }], // ends before the owner adds to it (A6)
    'proja-R1': [{ do: 'live', ms: 300_000 }], 'proja-R2': [{ do: 'live', ms: 300_000 }], 'home-R1': [{ do: 'live', ms: 300_000 }],
  } }));
  const { eng, port } = await startEngine(home, (p) => cleanEnv({ ORCH_HOME: home, JO_PORT: String(p), JO_HTTPS_PORT: '0', JO_CLAUDE_BIN: path.join(HERE, 'fake-claude.mjs'), JO_TICK_MS: '400', JO_BELL_CMD: '', FAKE_PLAN: plan }));
  const ROOT = `http://127.0.0.1:${port}`;
  const BASE = `${ROOT}/p/proja`;
  const until = async (what, fn) => { const t0 = Date.now(); while (Date.now() < deadline) { try { const v = await fn(); if (v) { if (Date.now() - t0 > 5_000) t.diagnostic(`${what}: ${Date.now() - t0} ms (a measurement)`); return v; } } catch {} await sleep(100); } throw new Error(`timed out: ${what} (${BUDGET_MS / 1000} s for the whole case)`); };
  const state = async () => (await (await fetch(`${BASE}/api/state`)).json());
  const disk = () => JSON.parse(fs.readFileSync(path.join(sdir, 'state.json'), 'utf8'));
  const cmd = async (name, args, base = BASE) => { const r = await fetch(`${base}/api/cmd`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, args }) }); return { status: r.status, body: await r.json() }; };
  // An agent's command with its own token over HTTP, as jo sends it: no jo start inside a stand-in's live window.
  const agentCmd = async (id, name, args) => { const r = await fetch(`${BASE}/api/cmd`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${disk().agents.find((x) => x.id === id).token}` }, body: JSON.stringify({ name, args }) }); return { status: r.status, body: await r.json() }; };
  const inputs = (who) => { try { return fs.readFileSync(`${plan}.${who}.inputs.jsonl`, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  const calls = (who) => JSON.parse(fs.readFileSync(plan, 'utf8')).calls.filter((c) => c.who === who);
  const asAgent = (id) => { const a = disk().agents.find((x) => x.id === id); return (...args) => spawnSync(process.execPath, [JO, ...args], { env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_URL: BASE, JO_TOKEN: a.token, JO_AGENT: id }), encoding: 'utf8', timeout: 120_000 }); };
  const owner = (...args) => spawnSync(process.execPath, [JO, ...args], { env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_PROJECT: 'proja' }), encoding: 'utf8', timeout: 120_000 });
  const startFeature = async (text, id) => {
    assert.equal(owner('chat', text).status, 0);
    await until(`${id} reads its prompt`, () => inputs(`proja-${id}`).some((x) => x.kind === 'prompt'));
  };
  /** Sends and measures: ms from the command's answer to the line reaching the session. */
  const timed = async (who, text, send) => {
    await send();
    const t0 = Date.now();
    const got = await until(`${text} reaches ${who}`, () => inputs(who).find((x) => x.kind === 'input' && x.text.includes(text)));
    return got.at - t0;
  };
  try {

    // ── A1: the room agent A1 works; the owner's message goes into its session within 2 s ──
    await startFeature('Feature one', 'A1');
    const a1 = asAgent('A1');
    let r = await agentCmd('A1', 'room.join', { topic: 'Stand-in', text: 'Here while I work' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    let ms = await timed('proja-A1', 'first message', () => assert.equal(owner('say', 'A1', 'first message').status, 0));
    t.diagnostic(`A1: ${ms} ms (budget 2000, a QAQC measurement)`);
    const line = inputs('proja-A1').find((x) => x.text.includes('first message'));
    assert.match(line.text, /^Message from the owner in the main room \(answer with jo room say\):\n\nfirst message$/, 'who it is from and where to answer, then as written');
    const log = (await (await fetch(`${BASE}/api/log/A1`)).json()).lines;
    assert.ok(log.some((l) => l.kind === 'user' && l.text.includes('first message')), 'a user message in /api/log (A1)');
    // A3: three messages 200 ms apart arrive in that order.
    // The same command jo say sends (chat.send to A1), from the owner's own process: no jo start between them.
    for (const t of ['three-1', 'three-2', 'three-3']) { const x = await cmd('chat.send', { to: 'A1', text: t }); assert.equal(x.status, 200, JSON.stringify(x.body)); await sleep(200); }
    await until('three in', () => inputs('proja-A1').filter((x) => /three-\d/.test(x.text)).length === 3);
    assert.deepEqual(inputs('proja-A1').filter((x) => /three-\d/.test(x.text)).map((x) => x.text.match(/three-\d/)[0]), ['three-1', 'three-2', 'three-3']);
    // Checked here, while A1 works for sure (before its tool call), not later beside A2: at load 500 A1 gave its
    // result before A2 started.
    assert.deepEqual((await state()).openRequests, [{ agent: 'A1', persona: 'product-owner', chat: disk().chat.find((m) => m.text === 'Feature one').id, title: 'Feature one' }], 'A1 alone, once');

    // ── A3: then the tool call (the hook path) and room wait give nothing again; the end is checked last ──
    const hooks = await until('A1 called its tool', () => { const h = inputs('proja-A1').filter((x) => x.kind === 'hook'); return h.length ? h : null; });
    assert.ok(hooks.every((h) => h.text === ''), `the hook gave nothing: ${JSON.stringify(hooks)}`);
    const rw = a1('room', 'wait', '--min', '0.05');
    assert.match(rw.stdout, /has not written yet/, 'room wait gives nothing again');

    // ── A5: a second feature job A2; the owner adds a message to its request ──
    await startFeature('Feature two', 'A2');
    let s = await state();
    assert.deepEqual(s.openRequests.filter((x) => x.agent !== 'A1'), [{ agent: 'A2', persona: 'product-owner', chat: s.state.chat.find((m) => m.text === 'Feature two').id, title: 'Feature two' }], 'A2 once, nothing else (A1 may have given its result by now)');
    const jobs = disk().agents.length;
    ms = await timed('proja-A2', 'and billing too', async () => { const r = await cmd('chat.send', { text: 'and billing too', kind: 'feature', to: 'A2' }); assert.equal(r.status, 200, JSON.stringify(r.body)); });
    t.diagnostic(`A5: ${ms} ms (budget 2000, a QAQC measurement)`);
    await sleep(1500);
    assert.equal(disk().agents.length, jobs, 'no new job (A5)');
    let item = disk().chat.find((m) => m.text === 'and billing too');
    assert.deepEqual([item.to, item.toRole, item.added, item.status], ['A2', 'product-owner', true, 'added']);
    await until('thumbs-up', () => disk().chat.find((m) => m.id === item.id).reactions?.[0]?.kind === 'thumbsup');

    // ── Unknown agent (I2) ──
    r = await cmd('chat.send', { text: 'to nobody', to: 'A99' });
    assert.deepEqual([r.status, r.body.error], [400, 'No such agent: A99']);

    // ── R&D, Setup and Main agent threads (A2) ──
    r = await cmd('rnd.send', { text: 'R&D first' });
    const rid = r.body.result.session;
    await until('R&D reads', () => inputs(`proja-${rid}`).some((x) => x.kind === 'prompt'));
    ms = await timed(`proja-${rid}`, 'R&D second', () => cmd('rnd.send', { session: rid, text: 'R&D second' }));
    t.diagnostic(`R&D: ${ms} ms (budget 2000, a QAQC measurement)`);
    assert.match(inputs(`proja-${rid}`).find((x) => x.text.includes('R&D second')).text, /^Message from the owner in this R&D thread/);
    r = await cmd('rnd.send', { setup: true, text: 'Setup first' });
    const sid = r.body.result.session;
    await until('Setup reads', () => inputs(`proja-${sid}`).some((x) => x.kind === 'prompt'));
    ms = await timed(`proja-${sid}`, 'Setup second', () => cmd('rnd.send', { session: sid, text: 'Setup second' }));
    t.diagnostic(`Setup: ${ms} ms (budget 2000, a QAQC measurement)`);
    r = await cmd('rnd.send', { text: 'Main first' }, ROOT);
    const hid = r.body.result.session;
    await until('Main agent reads', () => inputs(`home-${hid}`).some((x) => x.kind === 'prompt'));
    ms = await timed(`home-${hid}`, 'Main second', () => cmd('rnd.send', { session: hid, text: 'Main second' }, ROOT));
    t.diagnostic(`Main agent: ${ms} ms (budget 2000, a QAQC measurement)`);

    // ── A4: an agent in jo room wait gets the message there, at once, never in its session ──
    await startFeature('Feature three', 'A3');
    r = await agentCmd('A3', 'room.join', { topic: 'Waiting one', text: 'I wait for you' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const waiting = new Promise((resolve) => {
      const p = spawn(process.execPath, [JO, 'room', 'wait', '--min', '1'], { env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_URL: BASE, JO_TOKEN: disk().agents.find((x) => x.id === 'A3').token, JO_AGENT: 'A3' }) });
      let out = '';
      p.stdout.on('data', (d) => { out += d; });
      p.on('exit', () => resolve({ out, at: Date.now() }));
    });
    // It stands by once the engine marks the talk (asks_at, set with the wait), not after a fixed 1.5 s: a jo start
    // can take longer than that on a loaded machine, and the message then went into the session instead.
    await until('A3 stands by in jo room wait', () => disk().talks.find((x) => x.agent === 'A3' && x.status !== 'closed')?.asks_at);
    const sent = Date.now();
    r = await cmd('chat.send', { to: 'A3', text: 'while you wait' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const w = await waiting;
    assert.match(w.out, /while you wait/);
    t.diagnostic(`room wait returned after ${w.at - sent} ms`);
    await sleep(1500);
    assert.ok(!inputs('proja-A3').some((x) => x.text.includes('while you wait')), 'not written into the session too');
    // It ends waiting in the room; the owner writes; it is resumed with the message (A4).
    await until('A3 ended, waiting', () => disk().agents.find((x) => x.id === 'A3').status === 'waiting');
    assert.equal(owner('say', 'A3', 'after you ended').status, 0);
    await until('A3 resumed with it', () => calls('proja-A3').length === 2);
    assert.match(calls('proja-A3')[1].prompt, /after you ended/);
    assert.ok(calls('proja-A3')[1].args.includes('--resume'));

    // ── A4: a message after the result but before the exit takes the resume path ──
    await startFeature('Feature four', 'A4');
    r = await agentCmd('A4', 'room.join', { topic: 'Ending', text: 'Nearly done' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const a4log = () => disk().agents.find((x) => x.id === 'A4').log;
    await until('A4 gave its result', () => fs.readFileSync(a4log(), 'utf8').trim().split('\n').at(-1).includes('"type":"result"'));
    // Within the 30 s the engine keeps a session that gave its result (liveSettleMs; 4 s missed at load 370): over HTTP.
    r = await cmd('chat.send', { to: 'A4', text: 'too late for the session' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    await until('A4 resumed with it', () => calls('proja-A4').length === 2);
    assert.match(calls('proja-A4')[1].prompt, /too late for the session/);
    assert.ok(!inputs('proja-A4').some((x) => x.kind === 'input' && x.text.includes('too late')), 'never the live write');

    // ── A6: the request ended 1 s before the owner adds to it ──
    await startFeature('Feature five', 'A5');
    await until('A5 done', () => disk().agents.find((x) => x.id === 'A5').status === 'done');
    await sleep(1000);
    const before = disk().agents.filter((x) => x.role === 'product-owner').length;
    r = await cmd('chat.send', { text: 'one more thing', kind: 'feature', to: 'A5' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    item = disk().chat.find((m) => m.text === 'one more thing');
    assert.equal(item.rerouted, 'A5');
    assert.equal(item.added, undefined, 'never both');
    assert.equal(item.reactions[0].kind, 'thumbsup');
    await until('one new product owner job', () => disk().agents.filter((x) => x.role === 'product-owner').length === before + 1);
    assert.equal(disk().agents.at(-1).chat, item.id);
    assert.ok(!(await state()).openRequests.some((x) => x.agent === 'A5'), 'an ended job is not offered');

    await until('A1 done', () => disk().agents.find((x) => x.id === 'A1').status === 'done');
    await sleep(1500);
    assert.equal(calls('proja-A1').length, 1, 'not resumed with anything');
    for (const t of ['first message', 'three-1', 'three-2', 'three-3']) assert.equal(inputs('proja-A1').filter((x) => x.text.includes(t)).length, 1, t);
  } finally {
    eng.kill('SIGTERM');
    await sleep(500);
    const pids = (f) => { try { const x = JSON.parse(fs.readFileSync(f, 'utf8')); return [...x.agents.map((a) => a.pid), ...(x.rnd?.sessions ?? []).map((a) => a.pid)]; } catch { return []; } };
    for (const pid of [...pids(path.join(sdir, 'state.json')), ...pids(path.join(home, 'home', 'state.json'))]) if (pid) try { process.kill(pid, 'SIGTERM'); } catch {}
  }
});

test('writeInput: a line longer than the pipe is whole or not delivered, never joined (A3a, F125)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-pipe-'));
  const until = async (fn) => { for (;;) { const v = fn(); if (v) return v; await sleep(20); } };
  const long = userLine(`L ${'x'.repeat(65_536)}`);
  // The reader holds the pipe and does not read, as a session that is busy or has not started: it takes 8 KB at most.
  const pipe = (name) => {
    const file = path.join(dir, name);
    const rw = openInput(file);
    const rd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
    let got = Buffer.alloc(0);
    const drain = () => { const b = Buffer.alloc(65_536); for (;;) { let n = 0; try { n = fs.readSync(rd, b); } catch { return got; } if (!n) return got; got = Buffer.concat([got, b.subarray(0, n)]); } };
    return { file, rw, rd, drain, x: { input: file } };
  };

  // Slow reader: 'part' while it does not read; the short line waits ('busy', nothing written); whole once it reads.
  const a = pipe('a.in');
  assert.equal(writeInput(a.file, long, 'C1'), 'part');
  a.x.writing = { key: 'C1' };
  assert.equal(settleWrite(a.x), 'part');
  assert.equal(writeInput(a.file, userLine('short'), 'C2'), 'busy', 'nothing after a part line');
  assert.ok(a.drain().length <= 8192 + 512, 'the pipe took only a part');
  await until(() => { a.drain(); return settleWrite(a.x) !== 'part'; });
  assert.equal(a.x.writing, null);
  assert.ok(!a.x.inputBroken);
  assert.equal(writeInput(a.file, userLine('short'), 'C2'), 'sent', 'then the next line, whole');
  const lines = a.drain().toString('utf8').split('\n');
  assert.equal(lines.pop(), '', 'ends with a whole line');
  assert.deepEqual(lines.map((l) => JSON.parse(l).message.content[0].text.slice(0, 2)), ['L ', 'sh'], 'in order, each line parses');
  assert.equal(lines[0].length + 1, Buffer.byteLength(long));

  // A reader that never reads: after the stall time (30 s in the engine, 50 ms here) not delivered, and the pipe,
  // which may hold half a line, takes no more input.
  const b = pipe('b.in');
  assert.equal(writeInput(b.file, long, 'C3', 50), 'part');
  b.x.writing = { key: 'C3' };
  await until(() => settleWrite(b.x) !== 'part' || null);
  assert.equal(b.x.inputBroken, true);
  assert.ok(!takesInput({ ...b.x, pid: process.pid, log: path.join(dir, 'none.jsonl') }), 'a pipe with half a line takes no input');
  const c = pipe('c.in');
  assert.equal(writeInput(c.file, long, 'C4'), 'part');
  c.x.writing = { key: 'C4' };
  assert.equal(settleWrite(c.x, true), 'failed', 'the session ended in the middle of the line');
  assert.equal(c.x.inputBroken, true);

  // The reader exits in the middle (EPIPE): not delivered.
  const d = pipe('d.in');
  assert.equal(writeInput(d.file, long, 'C5'), 'part');
  d.x.writing = { key: 'C5' };
  fs.closeSync(d.rw); fs.closeSync(d.rd);
  await until(() => settleWrite(d.x) !== 'part' || null);
  assert.equal(d.x.inputBroken, true);

  // An engine restart: the mark is in the state, its job is not in this engine: not delivered, never read.
  const e = pipe('e.in');
  e.x.writing = { key: 'C6' };
  assert.equal(settleWrite(e.x), 'failed');
  assert.equal(e.x.inputBroken, true);
  // A new pipe at the same path (the next run) drops the old job.
  const f = pipe('f.in');
  assert.equal(writeInput(f.file, long, 'C7'), 'part');
  openInput(f.file);
  assert.equal(writeInput(f.file, userLine('next run'), 'prompt'), 'sent');
  for (const p of [a, b, c, e, f]) for (const fd of [p.rw, p.rd]) try { fs.closeSync(fd); } catch {}
});

test('A3a: a 64 KB message to a working agent: whole once, or resumed with it once, also across an engine restart', { timeout: BUDGET_MS + 60_000 }, async (t) => {
  const deadline = caseEnd = Date.now() + BUDGET_MS;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-long-'));
  const home = path.join(dir, 'home');
  const repo = path.join(dir, 'repos', 'proja');
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ owner: 'Owner', demo: false, maxAgents: 12, assumeSessions: true }, null, 2) + '\n');
  createProject(home, { id: 'proja', name: 'Alpha', repo });
  const sdir = path.join(home, 'projects', 'proja', 'state');
  const st = openStore(sdir);
  st.state.setup = { done: true }; // set up: the owner's feature is taken (1.2.7 G1; createProject leaves it open, 1.2.9 R1)
  Object.assign(st.state.roadmap, { n: 1, set_at: new Date().toISOString() });
  st.state.engine.paused = false;
  st.save();
  const plan = path.join(dir, 'plan.json');
  // Each session runs far longer than the test needs: it ends only when the test ends it.
  fs.writeFileSync(plan, JSON.stringify({ i: 0, calls: [], steps: [], by: {
    'proja-A1': [{ do: 'live', ms: 600_000 }], 'proja-A2': [{ do: 'live', ms: 600_000 }, { do: 'live', ms: 600_000 }], 'proja-A3': [{ do: 'live', ms: 600_000 }, { do: 'live', ms: 600_000 }],
  } }));
  const envFor = (p) => cleanEnv({ ORCH_HOME: home, JO_PORT: String(p), JO_HTTPS_PORT: '0', JO_CLAUDE_BIN: path.join(HERE, 'fake-claude.mjs'), JO_TICK_MS: '300', JO_BELL_CMD: '', FAKE_PLAN: plan });
  let { eng, port } = await startEngine(home, envFor);
  const until = async (what, fn) => { const t0 = Date.now(); while (Date.now() < deadline) { try { const v = await fn(); if (v) { if (Date.now() - t0 > 5_000) t.diagnostic(`${what}: ${Date.now() - t0} ms (a measurement)`); return v; } } catch {} await sleep(100); } throw new Error(`timed out: ${what} (${BUDGET_MS / 1000} s for the whole case)`); };
  const disk = () => JSON.parse(fs.readFileSync(path.join(sdir, 'state.json'), 'utf8'));
  const agent = (id) => disk().agents.find((x) => x.id === id);
  const inputs = (who) => { try { return fs.readFileSync(`${plan}.${who}.inputs.jsonl`, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  const calls = (who) => JSON.parse(fs.readFileSync(plan, 'utf8')).calls.filter((c) => c.who === who);
  const jo = (env, ...args) => spawnSync(process.execPath, [JO, ...args], { env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), ...env }), encoding: 'utf8', timeout: 120_000 });
  const owner = (...args) => jo({ JO_PROJECT: 'proja' }, ...args);
  const asAgent = (id) => (...args) => jo({ JO_URL: `http://127.0.0.1:${port}/p/proja`, JO_TOKEN: agent(id).token, JO_AGENT: id }, ...args);
  const ticks = async (n) => { let seen = disk().engine.heartbeat_at; for (let i = 0; i < n; i++) seen = await until('a tick', () => { const h = disk().engine.heartbeat_at; return h !== seen && h; }); };
  const said = (text) => disk().chat.find((m) => m.text === text);
  const long = (tag) => `${tag} ${'x'.repeat(65_536)}`;
  const asLine = (text) => `Message from the owner in the main room (answer with jo room say):\n\n${text}`;
  /** A feature job in the room, its stand-in held (SIGSTOP): it reads nothing until the test lets it. */
  const held = async (text, id) => {
    assert.equal(owner('chat', text).status, 0);
    await until(`${id} reads its prompt`, () => inputs(`proja-${id}`).some((x) => x.kind === 'prompt'));
    assert.equal(asAgent(id)('room', 'join', '--topic', 'Long one', 'Here').status, 0);
    const pid = agent(id).pid;
    process.kill(pid, 'SIGSTOP');
    return pid;
  };
  const pids = [];
  try {
    // ── Slow reader: marked read only once whole; the short one after it waits, then follows in order ──
    const p1 = await held('Feature one', 'A1');
    pids.push(p1);
    const L1 = long('first-long');
    assert.equal(owner('say', 'A1', L1).status, 0);
    const m1 = await until('A1 is given the long line in parts', () => { const m = said(L1); return m && agent('A1').writing?.msg === m.id && m; });
    assert.ok(!m1.read?.includes('A1'), 'not read while a part of it waits in the pipe');
    assert.equal(owner('say', 'A1', 'short after long').status, 0);
    await until('short stored', () => said('short after long'));
    await ticks(3);
    assert.ok(!said(L1).read?.includes('A1'), 'still not read');
    assert.ok(!said('short after long').read?.includes('A1'), 'nothing written after a part line');
    process.kill(p1, 'SIGCONT');
    await until('both read', () => said(L1).read?.includes('A1') && said('short after long').read?.includes('A1'));
    await until('both in', () => inputs('proja-A1').filter((x) => x.kind === 'input').length >= 2);
    assert.deepEqual(inputs('proja-A1').filter((x) => x.kind === 'input').map((x) => x.text), [asLine(L1), asLine('short after long')], 'whole, once, in order: each line parsed as JSON');
    assert.equal(agent('A1').writing, null);
    assert.ok(!agent('A1').inputBroken);

    // ── A reader that never reads and exits: not read; the session is resumed with it, once (A4) ──
    const p2 = await held('Feature two', 'A2');
    const L2 = long('second-long');
    assert.equal(owner('say', 'A2', L2).status, 0);
    const m2 = await until('A2 is given the long line in parts', () => { const m = said(L2); return m && agent('A2').writing?.msg === m.id && m; });
    process.kill(p2, 'SIGKILL');
    await until('A2 resumed', () => calls('proja-A2').length === 2);
    const c2 = calls('proja-A2')[1];
    assert.ok(c2.args.includes('--resume'));
    assert.equal(c2.prompt.split(L2).length - 1, 1, 'the resume carries it once');
    assert.ok(!inputs('proja-A2').some((x) => x.kind === 'input'), 'never a live line');
    assert.ok(disk().events.some((e) => e.text?.includes(`${m2.id} could not be written whole into A2's session`)), 'the event says it was not delivered');
    pids.push(agent('A2').pid);

    // ── An engine restart in the middle of the write: not delivered, never read; resumed with it (A4) ──
    const p3 = await held('Feature three', 'A3');
    pids.push(p3);
    const L3 = long('third-long');
    assert.equal(owner('say', 'A3', L3).status, 0);
    const m3 = await until('A3 is given the long line in parts', () => { const m = said(L3); return m && agent('A3').writing?.msg === m.id && m; });
    await stopEngine(eng);
    ({ eng, port } = await startEngine(home, envFor, port));
    await until('the new engine settles the mark', () => agent('A3').writing == null && agent('A3').inputBroken === true);
    assert.ok(!said(L3).read?.includes('A3'), 'never read');
    assert.equal(agent('A3').status, 'running', 'the session runs on; its pipe takes no more input');
    process.kill(p3, 'SIGCONT');
    process.kill(p3, 'SIGKILL');
    await until('A3 resumed', () => calls('proja-A3').length === 2);
    assert.equal(calls('proja-A3')[1].prompt.split(L3).length - 1, 1, 'the resume carries it once');
    assert.ok(!inputs('proja-A3').some((x) => x.kind === 'input'), 'never a live line');
    assert.ok(said(L3).read?.includes('A3'), 'read once the resume took it');
    assert.equal(m3.id, said(L3).id);
    pids.push(agent('A3').pid);
  } finally {
    for (const pid of pids) if (pid) { try { process.kill(pid, 'SIGCONT'); } catch {} try { process.kill(pid, 'SIGTERM'); } catch {} }
    await stopEngine(eng);
    try { for (const a of disk().agents) if (a.pid) try { process.kill(a.pid, 'SIGTERM'); } catch {} } catch {}
  }
});
