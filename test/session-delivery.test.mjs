// 1.3.0 A1-A6, I2, I3: the owner's message goes into a working agent's running session within 2 s, exactly once and
// in order; an agent in jo room wait gets it there, an ended one is resumed with it; a message added to a running
// product owner request goes into that session (A5), or to the lead as a feature when the job ended first (A6).
// A scratch engine (own ORCH_HOME and ports) runs test/fake-claude.mjs, which records every input line with its time.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { openRequests } from '../lib/commands.mjs';
import { liveFor } from '../lib/room.mjs';
import { takesInput } from '../lib/runner.mjs';
import { createProject } from '../lib/projects.mjs';
import { openStore } from '../lib/store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const JO = path.join(HERE, '../bin/jo.mjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const JO_VARS = ['JO_TOKEN', 'JO_AGENT', 'JO_STATE_DIR', 'JO_REPO', 'JO_PROJECT', 'JO_MEMORY_DIR', 'JO_FLAG', 'JO_MAIN', 'JO_URL', 'JO_HOME_URL', 'JO_RND', 'JO_SETUP'];
const cleanEnv = (extra = {}) => { const e = { ...process.env }; for (const k of JO_VARS) delete e[k]; return { ...e, ...extra }; };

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

test('live delivery into running sessions: room, R&D, Main agent, Setup, add to a request (A1-A6)', { timeout: 180_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-live-'));
  const port = 46000 + Math.floor(Math.random() * 900);
  const home = path.join(dir, 'home');
  const repo = path.join(dir, 'repos', 'proja');
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ owner: 'Owner', demo: false, maxAgents: 12, liveSettleMs: 4000, liveQueueMs: 6000, assumeSessions: true, rndClones: '<repo>-rnd' }, null, 2) + '\n');
  createProject(home, { id: 'proja', name: 'Alpha', repo });
  const sdir = path.join(home, 'projects', 'proja', 'state');
  const st = openStore(sdir);
  Object.assign(st.state.roadmap, { n: 1, set_at: new Date().toISOString() }); // features go to feature jobs
  st.state.engine.paused = false;
  st.save();
  const plan = path.join(dir, 'plan.json');
  fs.writeFileSync(plan, JSON.stringify({ i: 0, calls: [], steps: [], by: {
    'proja-A1': [{ do: 'livetool', ms: 16_000, toolMs: 8_000 }], // the room agent
    'proja-A2': [{ do: 'live', ms: 40_000 }], // the request the owner adds to (A5)
    'proja-A3': [{ do: 'live', ms: 9_000, status: 'waiting' }, 'done'], // room wait, then ended and resumed
    'proja-A4': [{ do: 'live', ms: 2_000 }, 'done'], // its result comes, then a message before it exits
    'proja-A5': [{ do: 'live', ms: 1_000 }], // ends before the owner adds to it (A6)
    'proja-R1': [{ do: 'live', ms: 12_000 }], 'proja-R2': [{ do: 'live', ms: 12_000 }], 'home-R1': [{ do: 'live', ms: 12_000 }],
  } }));
  const env = cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_HTTPS_PORT: '0', JO_CLAUDE_BIN: path.join(HERE, 'fake-claude.mjs'), JO_TICK_MS: '400', JO_BELL_CMD: '', FAKE_PLAN: plan });
  const eng = spawn(process.execPath, [path.join(HERE, '../lib/engine.mjs')], { env, stdio: 'ignore' });
  const ROOT = `http://127.0.0.1:${port}`;
  const BASE = `${ROOT}/p/proja`;
  const until = async (what, fn, ms = 30_000) => { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch {} await sleep(100); } throw new Error(`timed out: ${what}`); };
  const state = async () => (await (await fetch(`${BASE}/api/state`)).json());
  const disk = () => JSON.parse(fs.readFileSync(path.join(sdir, 'state.json'), 'utf8'));
  const cmd = async (name, args, base = BASE) => { const r = await fetch(`${base}/api/cmd`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, args }) }); return { status: r.status, body: await r.json() }; };
  const inputs = (who) => { try { return fs.readFileSync(`${plan}.${who}.inputs.jsonl`, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  const calls = (who) => JSON.parse(fs.readFileSync(plan, 'utf8')).calls.filter((c) => c.who === who);
  const asAgent = (id) => { const a = disk().agents.find((x) => x.id === id); return (...args) => spawnSync(process.execPath, [JO, ...args], { env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_URL: BASE, JO_TOKEN: a.token, JO_AGENT: id }), encoding: 'utf8', timeout: 60_000 }); };
  const owner = (...args) => spawnSync(process.execPath, [JO, ...args], { env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_PROJECT: 'proja' }), encoding: 'utf8', timeout: 30_000 });
  const startFeature = async (text, id) => {
    assert.equal(owner('chat', text).status, 0);
    await until(`${id} reads its prompt`, () => inputs(`proja-${id}`).some((x) => x.kind === 'prompt'));
  };
  /** Sends and measures: ms from the command's answer to the line reaching the session. */
  const timed = async (who, text, send) => {
    await send();
    const t0 = Date.now();
    const got = await until(`${text} reaches ${who}`, () => inputs(who).find((x) => x.kind === 'input' && x.text.includes(text)), 10_000);
    return got.at - t0;
  };
  try {
    await until('engine', async () => (await fetch(`${BASE}/api/state`)).ok);

    // ── A1: the room agent A1 works; the owner's message goes into its session within 2 s ──
    await startFeature('Feature one', 'A1');
    const a1 = asAgent('A1');
    assert.equal(a1('room', 'join', '--topic', 'Stand-in', 'Here while I work').status, 0);
    let ms = await timed('proja-A1', 'first message', () => assert.equal(owner('say', 'A1', 'first message').status, 0));
    assert.ok(ms < 2000, `A1: ${ms} ms`);
    const line = inputs('proja-A1').find((x) => x.text.includes('first message'));
    assert.match(line.text, /^Message from the owner in the main room \(answer with jo room say\):\n\nfirst message$/, 'who it is from and where to answer, then as written');
    const log = (await (await fetch(`${BASE}/api/log/A1`)).json()).lines;
    assert.ok(log.some((l) => l.kind === 'user' && l.text.includes('first message')), 'a user message in /api/log (A1)');
    // A3: three messages 200 ms apart arrive in that order.
    for (const t of ['three-1', 'three-2', 'three-3']) { assert.equal(owner('say', 'A1', t).status, 0); await sleep(200); }
    await until('three in', () => inputs('proja-A1').filter((x) => /three-\d/.test(x.text)).length === 3);
    assert.deepEqual(inputs('proja-A1').filter((x) => /three-\d/.test(x.text)).map((x) => x.text.match(/three-\d/)[0]), ['three-1', 'three-2', 'three-3']);

    // ── A3: then the tool call (the hook path) and room wait give nothing again; the end is checked last ──
    const hooks = await until('A1 called its tool', () => { const h = inputs('proja-A1').filter((x) => x.kind === 'hook'); return h.length ? h : null; }, 15_000);
    assert.ok(hooks.every((h) => h.text === ''), `the hook gave nothing: ${JSON.stringify(hooks)}`);
    const rw = a1('room', 'wait', '--min', '0.05');
    assert.match(rw.stdout, /has not written yet/, 'room wait gives nothing again');

    // ── A5: a second feature job A2; the owner adds a message to its request ──
    await startFeature('Feature two', 'A2');
    let s = await state();
    assert.deepEqual(s.openRequests.map((x) => x.agent).sort(), ['A1', 'A2']);
    assert.deepEqual(s.openRequests.find((x) => x.agent === 'A2'), { agent: 'A2', persona: 'product-owner', chat: s.state.chat.find((m) => m.text === 'Feature two').id, title: 'Feature two' });
    const jobs = disk().agents.length;
    ms = await timed('proja-A2', 'and billing too', async () => { const r = await cmd('chat.send', { text: 'and billing too', kind: 'feature', to: 'A2' }); assert.equal(r.status, 200, JSON.stringify(r.body)); });
    assert.ok(ms < 2000, `A5: ${ms} ms`);
    await sleep(1500);
    assert.equal(disk().agents.length, jobs, 'no new job (A5)');
    let item = disk().chat.find((m) => m.text === 'and billing too');
    assert.deepEqual([item.to, item.toRole, item.added, item.status], ['A2', 'product-owner', true, 'added']);
    await until('thumbs-up', () => disk().chat.find((m) => m.id === item.id).reactions?.[0]?.kind === 'thumbsup');

    // ── Unknown agent (I2) ──
    let r = await cmd('chat.send', { text: 'to nobody', to: 'A99' });
    assert.deepEqual([r.status, r.body.error], [400, 'No such agent: A99']);

    // ── R&D, Setup and Main agent threads (A2) ──
    r = await cmd('rnd.send', { text: 'R&D first' });
    const rid = r.body.result.session;
    await until('R&D reads', () => inputs(`proja-${rid}`).some((x) => x.kind === 'prompt'));
    ms = await timed(`proja-${rid}`, 'R&D second', () => cmd('rnd.send', { session: rid, text: 'R&D second' }));
    assert.ok(ms < 2000, `R&D: ${ms} ms`);
    assert.match(inputs(`proja-${rid}`).find((x) => x.text.includes('R&D second')).text, /^Message from the owner in this R&D thread/);
    r = await cmd('rnd.send', { setup: true, text: 'Setup first' });
    const sid = r.body.result.session;
    await until('Setup reads', () => inputs(`proja-${sid}`).some((x) => x.kind === 'prompt'));
    ms = await timed(`proja-${sid}`, 'Setup second', () => cmd('rnd.send', { session: sid, text: 'Setup second' }));
    assert.ok(ms < 2000, `Setup: ${ms} ms`);
    r = await cmd('rnd.send', { text: 'Main first' }, ROOT);
    const hid = r.body.result.session;
    await until('Main agent reads', () => inputs(`home-${hid}`).some((x) => x.kind === 'prompt'));
    ms = await timed(`home-${hid}`, 'Main second', () => cmd('rnd.send', { session: hid, text: 'Main second' }, ROOT));
    assert.ok(ms < 2000, `Main agent: ${ms} ms`);

    // ── A4: an agent in jo room wait gets the message there, at once, never in its session ──
    await startFeature('Feature three', 'A3');
    const a3 = asAgent('A3');
    assert.equal(a3('room', 'join', '--topic', 'Waiting one', 'I wait for you').status, 0);
    const waiting = new Promise((resolve) => {
      const p = spawn(process.execPath, [JO, 'room', 'wait', '--min', '1'], { env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_URL: BASE, JO_TOKEN: disk().agents.find((x) => x.id === 'A3').token, JO_AGENT: 'A3' }) });
      let out = '';
      p.stdout.on('data', (d) => { out += d; });
      p.on('exit', () => resolve({ out, at: Date.now() }));
    });
    await sleep(1500);
    const sent = Date.now();
    assert.equal(owner('say', 'A3', 'while you wait').status, 0);
    const w = await waiting;
    assert.match(w.out, /while you wait/);
    assert.ok(w.at - sent < 3000, `room wait returned after ${w.at - sent} ms`);
    await sleep(1500);
    assert.ok(!inputs('proja-A3').some((x) => x.text.includes('while you wait')), 'not written into the session too');
    // It ends waiting in the room; the owner writes; it is resumed with the message (A4).
    await until('A3 ended, waiting', () => disk().agents.find((x) => x.id === 'A3').status === 'waiting', 20_000);
    assert.equal(owner('say', 'A3', 'after you ended').status, 0);
    await until('A3 resumed with it', () => calls('proja-A3').length === 2, 15_000);
    assert.match(calls('proja-A3')[1].prompt, /after you ended/);
    assert.ok(calls('proja-A3')[1].args.includes('--resume'));

    // ── A4: a message after the result but before the exit takes the resume path ──
    await startFeature('Feature four', 'A4');
    const a4 = asAgent('A4');
    assert.equal(a4('room', 'join', '--topic', 'Ending', 'Nearly done').status, 0);
    const a4log = () => disk().agents.find((x) => x.id === 'A4').log;
    await until('A4 gave its result', () => fs.readFileSync(a4log(), 'utf8').trim().split('\n').at(-1).includes('"type":"result"'), 15_000);
    assert.equal(owner('say', 'A4', 'too late for the session').status, 0);
    await until('A4 resumed with it', () => calls('proja-A4').length === 2, 15_000);
    assert.match(calls('proja-A4')[1].prompt, /too late for the session/);
    assert.ok(!inputs('proja-A4').some((x) => x.kind === 'input' && x.text.includes('too late')), 'never the live write');

    // ── A6: the request ended 1 s before the owner adds to it ──
    await startFeature('Feature five', 'A5');
    await until('A5 done', () => disk().agents.find((x) => x.id === 'A5').status === 'done', 20_000);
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

    await until('A1 done', () => disk().agents.find((x) => x.id === 'A1').status === 'done', 30_000);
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
