// The roadmap nudge (1.8.0 N1-N8, owner C250) on scratch engines (own ORCH_HOME, ports >= 50000, the
// test/fake-claude.mjs stand-in for claude, the bell into a file). Placeholder projects seeded as 1.7.2 left them:
//   Alpha   done (the product owner's jo engine done), n 9, 8 releases made, nothing open, no mark (N7): one ask at the
//           first start; its stand-in calls it done again; 10 ticks and a restart: no more; a feature job sets n 11:
//           exactly one more ask (N3), each prompt with the real numbers (N5); the mark at each step (N8)
//   Beta    done, n 8, 8 made: nothing planned, never asked over two starts (N7)
//   Gamma   done, n 9, 8 made, paused: nothing; Start engine: one ask at the first tick, engine.log only (N6, N2 f)
//   Delta   not done, its last achieved release not asked yet: today's "what is next" job, no nudge, which stores the
//           mark too (N1, N8)
// A second engine with the default tick measures N2's 60 s from the feature job that ran jo roadmap set ending to the
// product owner job's spawn.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createProject } from '../lib/projects.mjs';
import { openStore } from '../lib/store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Ports the system gives, only >= 50000, probed on 0.0.0.0 as the engine binds (1.3.1 C3).
const freePort = async () => { for (;;) { const p = await new Promise((ok, bad) => { const s = net.createServer(); s.on('error', bad); s.listen(0, '0.0.0.0', () => { const { port } = s.address(); s.close(() => ok(port)); }); }); if (p >= 50_000) return p; } };
// A new connection per request (1.3.1 M497).
const request = (url, { method = 'GET', body = null, headers = {} } = {}) => new Promise((ok, bad) => {
  const r = http.request(url, { method, agent: false, headers }, (res) => {
    const parts = [];
    res.on('data', (d) => parts.push(d));
    res.on('end', () => { const text = Buffer.concat(parts).toString('utf8'); ok({ status: res.statusCode, json: () => JSON.parse(text) }); });
    res.on('error', bad);
  });
  r.on('error', bad);
  r.end(body);
});
const JO_VARS = ['JO_TOKEN', 'JO_AGENT', 'JO_STATE_DIR', 'JO_REPO', 'JO_PROJECT', 'JO_MEMORY_DIR', 'JO_FLAG', 'JO_MAIN', 'JO_URL', 'JO_HOME_URL', 'JO_RND', 'JO_SETUP', 'JO_TICK_MS'];
const cleanEnv = (extra = {}) => { const e = { ...process.env }; for (const k of JO_VARS) delete e[k]; return { ...e, ...extra }; };

async function engineOn(home, env) {
  for (let i = 0; i < 6; i++) {
    const port = await freePort();
    const eng = spawn(process.execPath, [path.join(HERE, '../lib/engine.mjs')], { env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_HTTPS_PORT: '0', JO_CLAUDE_BIN: path.join(HERE, 'fake-claude.mjs'), ...env }), stdio: 'ignore' });
    eng.done = new Promise((r) => eng.on('exit', r));
    let gone = false;
    eng.done.then(() => { gone = true; });
    const end = Date.now() + 60_000;
    while (!gone && Date.now() < end) {
      try { if ((await request(`http://127.0.0.1:${port}/api/state`)).json().state.engine.pid === eng.pid) return { eng, port }; } catch {}
      await sleep(150);
    }
    eng.kill('SIGTERM');
    await eng.done;
  }
  throw new Error('the scratch engine did not start');
}

const T0 = Date.parse('2026-12-01T00:00:00Z');
const iso = (h) => new Date(T0 + h * 3_600_000).toISOString();
// releases 1.0.0 .. 1.<made-1>.0, achieved, their story told and their "what is next" asked
function achievedReleases(made) {
  return Array.from({ length: made }, (_, i) => ({
    id: `1.${i}.0`, title: `Release ${i}`, goal: '', kind: 'major', parent: null, stage: 'achieved', created_at: iso(i), updated_at: iso(i),
    stages: { achieved: { started_at: iso(i + 0.5), ended_at: null } }, doc: null, thread: [], tasks: [], qaqc: [], qaqcPlan: [], failures: [],
    qaqcMode: { mode: 'normal', why: 'project default', risks: [], by: 'default', at: iso(i) }, story: { text: 's' }, next_asked: true, git: {},
  }));
}
function seed(home, dir, id, name, fn) {
  const repo = path.join(dir, 'repos', id);
  fs.mkdirSync(repo, { recursive: true });
  createProject(home, { id, name, repo, settings: { ship: false, commit: false } });
  const st = openStore(path.join(home, 'projects', id, 'state'), { project: true });
  st.state.setup = { done: true };
  st.state.engine.paused = false;
  fn(st.state);
  st.save();
}
// done as 1.7.2 left it: the lead's Lead room line of jo engine done after the last release; the owner started again
const doneState = (n, made, note = 'the plan') => (s) => {
  s.releases.push(...achievedReleases(made));
  s.roadmap = { n, set_at: iso(0), note };
  s.chat.push({ id: 'C1', at: iso(50), from: 'lead', text: 'The engine stopped: the roadmap is done.', kind: 'stopped' });
  s.seq.chat = 1;
};

function scratch(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ owner: 'Owner', demo: false }, null, 2) + '\n');
  return { dir, home };
}
const stateOf = (home, id) => JSON.parse(fs.readFileSync(path.join(home, 'projects', id, 'state', 'state.json'), 'utf8'));
const asks = (s) => s.agents.filter((a) => a.role === 'product-owner' && a.job === 'next');
const GREW = (n, made, planned, note = 'the plan') => `The roadmap grew after you called it done: n ${n}, ${made} releases made, ${planned} planned.\nRoadmap note: ${note}\nStart the next release (jo release start), ask the owner, or call it done again (jo engine done).`;
const LOG = (n, planned, id) => `roadmap grew: asked the product owner what is next (n ${n}, ${planned} planned) (project ${id})`;
const promptOf = (plan, id, agent) => { const f = `${plan}.${id}-${agent}.inputs.jsonl`; return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8').split('\n')[0]).text : null; };

test('N1-N8 on a scratch engine: stuck projects at the first start, once per change, paused, engine.log only', { timeout: 300_000 }, async () => {
  const { dir, home } = scratch('orch-nudge-');
  seed(home, dir, 'alpha', 'Alpha', doneState(9, 8));
  seed(home, dir, 'beta', 'Beta', doneState(8, 8));
  seed(home, dir, 'gamma', 'Gamma', (s) => { doneState(9, 8)(s); s.engine.paused = true; });
  seed(home, dir, 'delta', 'Delta', (s) => { s.releases.push(...achievedReleases(8)); s.releases[7].next_asked = false; s.roadmap = { n: 9, set_at: iso(0), note: 'the plan' }; });
  const plan = path.join(dir, 'plan.json');
  const DONE_AGAIN = { do: 'done', jo: [['engine', 'done', '--why', 'still done']] };
  fs.writeFileSync(plan, JSON.stringify({ i: 0, calls: [], by: {
    'alpha-A1': [DONE_AGAIN],
    'alpha-A2': [{ do: 'done', jo: [['roadmap', 'set', '--n', '11', '--note', 'the plan']] }], // the feature job
    'alpha-A3': [{ do: 'done' }], // the second ask ends with nothing: answered (N3)
    'gamma-A1': [{ do: 'live', ms: 3000 }],
    'delta-A1': [{ do: 'live', ms: 3000, jo: [['engine', 'done', '--why', 'done']] }],
  }, steps: Array(40).fill({ do: 'done' }) }));
  const bell = path.join(dir, 'bell.txt');
  const env = { JO_TICK_MS: '300', JO_BELL_CMD: `echo "$BELL_TEXT" >> '${bell}'`, FAKE_PLAN: plan };
  let { eng, port } = await engineOn(home, env);
  const base = (id) => `http://127.0.0.1:${port}/p/${id}`;
  const owner = async (id, name, args) => {
    const r = await request(`${base(id)}/api/cmd`, { method: 'POST', headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}` }, body: JSON.stringify({ name, args }) });
    assert.equal(r.status, 200, `${name}: ${JSON.stringify(r.json())}`);
    return r.json();
  };
  const until = async (what, fn, ms = 90_000) => { const end = Date.now() + ms; let last; while (Date.now() < end) { try { last = await fn(); if (last) return last; } catch (e) { last = e; } await sleep(200); } throw new Error(`timed out: ${what} (${last?.message ?? JSON.stringify(last)?.slice(0, 300)})`); };
  const ticks = async (id, n) => { let seen = stateOf(home, id).engine.heartbeat_at, k = 0; await until(`${n} ticks`, () => { const h = stateOf(home, id).engine.heartbeat_at; if (h !== seen) { seen = h; k++; } return k >= n; }); };
  const engineLog = () => fs.readFileSync(path.join(home, 'engine.log'), 'utf8').split('\n').filter(Boolean);
  const restart = async () => { eng.kill('SIGTERM'); await eng.done; ({ eng, port } = await engineOn(home, env)); };
  try {
    // ── N7: at the first start Alpha (done, 1 planned, no mark) gets one ask, Beta (nothing planned) none ──
    const a1 = await until('Alpha: the ask', () => asks(stateOf(home, 'alpha'))[0]);
    assert.equal(a1.id, 'A1');
    assert.deepEqual(a1.nudge, { n: 9, made: 8, planned: 1, note: 'the plan' });
    const p1 = await until('Alpha A1 prompt', () => promptOf(plan, 'alpha', 'A1'));
    assert.ok(p1.includes(`\n\n${GREW(9, 8, 1)}\n\n1.7.0 is achieved.`), p1); // N5: first lines of the body, the real numbers
    await until('Alpha: the engine.log line', () => engineLog().some((l) => l.endsWith(LOG(9, 1, 'alpha'))));
    // ── N3: its stand-in called it done again: stopped, the mark stored (N8) ──
    await until('Alpha: A1 ended and stopped', () => { const s = stateOf(home, 'alpha'); return s.agents.find((a) => a.id === 'A1').status === 'done' && s.engine.stopped; });
    assert.deepEqual([stateOf(home, 'alpha').roadmapAsked.n, stateOf(home, 'alpha').roadmapAsked.note], [9, 'the plan']);
    await owner('alpha', 'engine.start', {});
    await ticks('alpha', 10);
    assert.equal(asks(stateOf(home, 'alpha')).length, 1, 'N3: no second ask over 10 ticks');
    assert.equal(asks(stateOf(home, 'beta')).length, 0, 'N7: Beta never asked');
    // ── N6, N2 f: Gamma is paused: nothing; Start engine: one ask, engine.log only ──
    assert.equal(asks(stateOf(home, 'gamma')).length, 0, 'paused: no ask');
    const chatBefore = stateOf(home, 'gamma').chat.length;
    await owner('gamma', 'engine.start', {});
    const g1 = await until('Gamma: the ask after Start engine', () => asks(stateOf(home, 'gamma'))[0]);
    assert.ok(g1.nudge);
    await until('Gamma: the engine.log line', () => engineLog().some((l) => l.endsWith(LOG(9, 1, 'gamma'))));
    assert.equal(stateOf(home, 'gamma').chat.length, chatBefore, 'N6: no Lead room message, so no unread');
    assert.ok(!fs.existsSync(bell) || !fs.readFileSync(bell, 'utf8').includes('Gamma'), 'N6: the bell did not ring for Gamma');
    assert.equal(engineLog().filter((l) => /roadmap grew/.test(l) && l.endsWith('(project gamma)')).length, 1);
    // ── N1, N8: Delta is not done: today's ask after its achieved release, not a nudge, and it stores the mark ──
    const d1 = await until('Delta: the normal ask', () => asks(stateOf(home, 'delta'))[0]);
    assert.equal(d1.nudge, undefined, 'N1: not done keeps today\'s flow');
    assert.deepEqual([stateOf(home, 'delta').roadmapAsked.n, stateOf(home, 'delta').roadmapAsked.note], [9, 'the plan'], 'N8: the normal ask stores the mark');
    assert.ok(!promptOf(plan, 'delta', 'A1')?.includes('The roadmap grew'));
    // ── a restart: no ask again for a roadmap already asked about; the marks survive (N3, N8) ──
    await restart();
    await ticks('alpha', 10);
    for (const id of ['alpha', 'beta', 'gamma', 'delta']) assert.equal(asks(stateOf(home, id)).length, id === 'beta' ? 0 : 1, `${id} after the restart`);
    assert.equal(stateOf(home, 'alpha').roadmapAsked.n, 9, 'the mark survives the restart');
    assert.equal(engineLog().filter((l) => /roadmap grew/.test(l)).length, 2, 'N7: one ask in Alpha, one in Gamma, none at the second start');
    // ── N3: a feature job sets n 11: exactly one more ask, 3 planned ──
    await owner('alpha', 'chat.send', { text: 'Two more releases, please.', kind: 'feature' });
    const a3 = await until('Alpha: the second ask', () => asks(stateOf(home, 'alpha'))[1]);
    const s = stateOf(home, 'alpha');
    assert.equal(s.agents.find((a) => a.id === 'A2').job, 'feature');
    assert.equal(s.roadmap.n, 11);
    assert.deepEqual(a3.nudge, { n: 11, made: 8, planned: 3, note: 'the plan' });
    assert.ok((await until('A3 prompt', () => promptOf(plan, 'alpha', a3.id))).includes(GREW(11, 8, 3)));
    await until('A3 ended with nothing: answered', () => stateOf(home, 'alpha').agents.find((a) => a.id === a3.id).status === 'done');
    await ticks('alpha', 10);
    assert.equal(asks(stateOf(home, 'alpha')).length, 2, 'exactly one more');
  } finally {
    eng.kill('SIGTERM');
    await eng.done;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('N2: with the default tick the ask starts at most 60 s after the feature job that ran jo roadmap set ended', { timeout: 240_000 }, async () => {
  const { dir, home } = scratch('orch-nudge-t-');
  seed(home, dir, 'eps', 'Eps', (s) => { doneState(9, 9)(s); s.roadmapAsked = { n: 9, note: 'the plan', at: iso(50) }; });
  const plan = path.join(dir, 'plan.json');
  fs.writeFileSync(plan, JSON.stringify({ i: 0, calls: [], by: { 'eps-A1': [{ do: 'done', jo: [['roadmap', 'set', '--n', '10', '--note', 'the plan']] }] }, steps: Array(10).fill({ do: 'done' }) }));
  const { eng, port } = await engineOn(home, { FAKE_PLAN: plan, JO_BELL_CMD: '' }); // default settings: no JO_TICK_MS
  try {
    const r = await request(`http://127.0.0.1:${port}/p/eps/api/cmd`, { method: 'POST', headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}` }, body: JSON.stringify({ name: 'chat.send', args: { text: 'One more release.', kind: 'feature' } }) });
    assert.equal(r.status, 200);
    let s;
    for (const end = Date.now() + 200_000; Date.now() < end; await sleep(500)) { s = stateOf(home, 'eps'); if (asks(s).length) break; }
    const feature = s.agents.find((a) => a.id === 'A1');
    const ask = asks(s)[0];
    assert.ok(ask, 'the ask started');
    assert.equal(feature.job, 'feature');
    assert.ok(feature.ended_at, 'the feature job ended first (e)');
    const ms = Date.parse(ask.started_at) - Date.parse(feature.ended_at);
    assert.ok(ms >= 0 && ms <= 60_000, `${ms} ms from the feature job's end to the ask`);
    assert.deepEqual(ask.nudge, { n: 10, made: 9, planned: 1, note: 'the plan' });
  } finally {
    eng.kill('SIGTERM');
    await eng.done;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
