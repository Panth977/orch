// Real processes with a fake claude: outcomes, crashes, the time limit, usage limits.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { apply } from '../lib/commands.mjs';
import { loadConfig } from '../lib/config.mjs';
import { decide } from '../lib/flow.mjs';
import { adopt, poll, resumeAgent, startJob } from '../lib/runner.mjs';
import { newState } from '../lib/store.mjs';
import { updatePlan } from './fake-claude.mjs';

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-claude.mjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Waits for a condition, with a limit that only ends a stuck test (never a budget: a loaded machine is slow, 1.3.1 C3).
async function until(what, fn, ms = 30_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await sleep(20); }
  throw new Error(`timed out: ${what}`);
}
const gone = (pid) => { try { process.kill(pid, 0); return false; } catch { return true; } };
const wrote = (a, text) => { try { return fs.readFileSync(a.log, 'utf8').includes(text); } catch { return false; } };
// The time limit without waiting for it: poll() is given clocks that are past it, wall and monotonic alike (so it is
// run time, not a machine sleep). runTimeoutMin 1 is 60 s, LATER 61 s.
const LATER = 61_000;
const later = () => [Date.now() + LATER, performance.now() + LATER];

function setup(steps, over = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-test-'));
  const plan = path.join(dir, 'plan.json');
  fs.writeFileSync(plan, JSON.stringify({ i: 0, steps, calls: [] }));
  process.env.FAKE_PLAN = plan;
  const cfg = loadConfig({ stateDir: dir, claudeBin: FAKE, assumeSessions: true, maxResumes: 2, ...over });
  cfg.stateDir = dir;
  cfg.repo = dir; // not the real repository: its documents are not this test's
  const state = newState({ major: 5 });
  state.engine.paused = false;
  state.setup = { done: true }; // release start needs setup done (1.5.0 C1)
  // A release being planned whose document exists: a plain "done" completes the job.
  apply(state, 'release.start', { title: 'Core' }, { kind: 'main' });
  state.releases[0].doc = 'knowledge/releases/5.0.0/index.html';
  return { cfg, state, plan: () => JSON.parse(fs.readFileSync(plan, 'utf8')) };
}
async function settle(cfg, state, a, ms = 30_000) { // a limit for a stuck run, not a budget
  const end = Date.now() + ms;
  while (Date.now() < end) { poll(cfg, state); if (a.status !== 'running') return; await sleep(50); }
  throw new Error(`agent still ${a.status}`);
}

test('a run that finishes is read from its log', async () => {
  const { cfg, state, plan } = setup(['done']);
  const [job] = decide(state, cfg);
  const a = startJob(cfg, state, job);
  assert.equal(a.status, 'running');
  await settle(cfg, state, a);
  assert.equal(a.status, 'done');
  assert.equal(a.cost_usd, 0.5);
  const call = plan().calls[0];
  assert.ok(call.args.includes('--session-id'));
  assert.ok(call.args.includes('--json-schema'));
  assert.equal(call.agent, a.id);
});

test('a crash is resumed in the same session, then gives up and wakes the main orch', async () => {
  const { cfg, state, plan } = setup(['crash', 'crash', 'crash']);
  const [job] = decide(state, cfg);
  const a = startJob(cfg, state, job);
  for (let i = 0; i < 3; i++) {
    await settle(cfg, state, a);
    if (a.status === 'resume') resumeAgent(cfg, state, a);
  }
  assert.equal(a.status, 'failed');
  assert.equal(state.escalations.length, 1);
  const calls = plan().calls;
  assert.equal(calls.length, 3);
  assert.ok(calls[1].args.includes('--resume'));
  assert.equal(calls[1].args[calls[1].args.indexOf('--resume') + 1], a.session_id);
  assert.match(calls[1].prompt, /stopped unexpectedly/);
});

test('the time limit stops a run and resumes it with "carry on"', async () => {
  const { cfg, state, plan } = setup(['hang', 'done'], { runTimeoutMin: 1 });
  const [job] = decide(state, cfg);
  const a = startJob(cfg, state, job);
  const pid = a.pid;
  await until('the run started', () => wrote(a, 'fake hang'));
  poll(cfg, state, ...later());
  assert.equal(a.status, 'resume');
  assert.match(a.next_prompt, /minute limit/);
  await until('the hung process is gone', () => gone(pid));
  resumeAgent(cfg, state, a);
  await settle(cfg, state, a);
  assert.equal(a.status, 'done');
  assert.equal(plan().calls.length, 2);
});

test('the time limit kills only the stopped run, never the run resumed after it', async () => {
  const { cfg, state } = setup(['hang', 'hang'], { runTimeoutMin: 1, killGraceMs: 1 });
  const [job] = decide(state, cfg);
  const a = startJob(cfg, state, job);
  const first = a.pid;
  await until('the run started', () => wrote(a, 'fake hang'));
  poll(cfg, state, ...later());
  assert.equal(a.status, 'resume');
  resumeAgent(cfg, state, a);
  const pid = a.pid;
  // The first run's SIGKILL timer (1 ms) fires before this later timer: timers run in the order they are due.
  await sleep(20);
  await until('the stopped run is gone', () => gone(first));
  assert.doesNotThrow(() => process.kill(pid, 0));
  process.kill(-pid, 'SIGKILL');
});

test('a run still writing at the time limit resumes without using up a resume; a silent one counts', async () => {
  const { cfg, state } = setup(['hang', 'hang', 'hang'], { runTimeoutMin: 1, killGraceMs: 200, maxWorkedTimeouts: 1 });
  const [job] = decide(state, cfg);
  const a = startJob(cfg, state, job);
  await until('the run started', () => wrote(a, 'fake hang'));
  poll(cfg, state, ...later()); // wrote "fake hang" just now: working
  assert.equal(a.status, 'resume');
  assert.equal(a.resumes ?? 0, 0);
  assert.equal(a.worked_timeouts, 1);
  resumeAgent(cfg, state, a);
  poll(cfg, state, ...later()); // the long-run allowance is used up: counts
  assert.equal(a.status, 'resume');
  assert.equal(a.resumes, 1);
  resumeAgent(cfg, state, a);
  a.last_output_at = new Date(Date.now() - 60 * 60_000).toISOString(); // silent for an hour: hung
  cfg.maxWorkedTimeouts = 5;
  fs.utimesSync(a.log, new Date(Date.now() - 3600_000), new Date(Date.now() - 3600_000));
  poll(cfg, state, ...later());
  assert.equal(a.resumes, 2);
});

test('429 inside a uuid is a crash, not a usage limit', async () => {
  const { cfg, state } = setup(['crash429']);
  const [job] = decide(state, cfg);
  const a = startJob(cfg, state, job);
  await settle(cfg, state, a);
  assert.equal(a.status, 'resume');
  assert.equal(state.engine.rate_limited_until, null);
  assert.match(a.next_prompt, /stopped unexpectedly/);
});

test('a usage limit pauses every start, then the agent resumes', async () => {
  const { cfg, state } = setup(['rate']);
  const [job] = decide(state, cfg);
  const a = startJob(cfg, state, job);
  await settle(cfg, state, a);
  assert.equal(a.status, 'resume');
  assert.ok(state.engine.rate_limited_until);
  assert.deepEqual(decide(state, cfg), []);
  state.engine.rate_limited_until = new Date(Date.now() - 1000).toISOString();
  assert.deepEqual(decide(state, cfg), [{ resume: a.id }]);
});

test('a refused account (billing) waits like a usage limit and does not count as a crash', async () => {
  const { cfg, state } = setup(['billing', 'expired', 'billing', 'done']); // expired: 2026-12-21 E5, an expired login counted as crashes
  const [job] = decide(state, cfg);
  const a = startJob(cfg, state, job);
  for (let i = 0; i < 3; i++) {
    await settle(cfg, state, a);
    assert.equal(a.status, 'resume');
    assert.ok(state.engine.rate_limited_until);
    assert.deepEqual(decide(state, cfg), []);
    state.engine.rate_limited_until = new Date(Date.now() - 1000).toISOString();
    resumeAgent(cfg, state, a);
  }
  await settle(cfg, state, a);
  assert.equal(a.status, 'done');
  assert.equal(state.escalations.length, 1);
  assert.equal(state.escalations[0].key, 'account');
});

test('no network (ENOTFOUND) waits and resumes without counting as a crash', async () => {
  const { cfg, state } = setup(['offline', 'offline', 'offline', 'offline', 'offline', 'done']); // 2026-12-26: a DNS outage failed 13 agents
  const [job] = decide(state, cfg);
  const a = startJob(cfg, state, job);
  for (let i = 0; i < 5; i++) {
    await settle(cfg, state, a);
    assert.equal(a.status, 'resume');
    assert.equal(a.resumes ?? 0, 0);
    assert.ok(state.engine.rate_limited_until);
    assert.deepEqual(decide(state, cfg), []);
    state.engine.rate_limited_until = new Date(Date.now() - 1000).toISOString();
    resumeAgent(cfg, state, a);
  }
  await settle(cfg, state, a);
  assert.equal(a.status, 'done');
  assert.equal(state.escalations.length, 0);
});

test('waiting on a question, then the answer resumes it', async () => {
  const { cfg, state, plan } = setup(['waiting', 'done']);
  const [job] = decide(state, cfg);
  const a = startJob(cfg, state, job);
  const q = apply(state, 'ask', { form: { title: 'Which?', questions: [{ id: 'which', q: 'Which?', options: ['This one', 'That one'] }] }, video: 'v.html' }, { kind: 'agent', id: a.id, role: a.role });
  updatePlan(process.env.FAKE_PLAN, (st) => { st.question = q.id; }); // the safe write the stand-ins use (1.6.2 G3)
  await settle(cfg, state, a);
  assert.equal(a.status, 'waiting');
  apply(state, 'question.answer', { question: q.id, answers: { which: 'This one' } }, { kind: 'owner' });
  const [j] = decide(state, cfg);
  resumeAgent(cfg, state, state.agents.find((x) => x.id === j.resume));
  await settle(cfg, state, a);
  assert.equal(a.status, 'done');
  assert.match(plan().calls[1].prompt, /This one/);
});

test('after an engine restart a dead agent is resumed, a finished one is read', async () => {
  const { cfg, state } = setup(['done']);
  const [job] = decide(state, cfg);
  const a = startJob(cfg, state, job);
  const pid = a.pid;
  await until('the run finished while "the engine is down"', () => wrote(a, '"type":"result"') && gone(pid));
  const b = { ...a, id: 'A99', status: 'running', pid: 999999, log: '/nonexistent' };
  state.agents.push(b);
  adopt(cfg, state);
  assert.equal(a.status, 'done');
  assert.equal(b.status, 'resume');
});

test('a machine sleep is not run time: the limit and quiet time skip it', async () => {
  const { cfg, state } = setup(['hang'], { runTimeoutMin: 120, killGraceMs: 200 });
  const [job] = decide(state, cfg);
  const a = startJob(cfg, state, job);
  await until('the run started', () => wrote(a, 'fake hang'));
  const t0 = Date.now(), m0 = performance.now();
  poll(cfg, state, t0, m0);
  const started = Date.parse(a.run_started_at);
  // 4 h later on the wall clock, 5 s later on the monotonic clock (2026-12-21: hibernated 22:09-02:04)
  poll(cfg, state, t0 + 4 * 3600_000, m0 + 5000);
  assert.equal(a.status, 'running');
  assert.equal(a.resumes ?? 0, 0);
  assert.ok(Date.parse(a.run_started_at) - started > 3.9 * 3600_000);
  assert.equal(state.engine.woke_at, new Date(t0 + 4 * 3600_000).toISOString());
  process.kill(-a.pid, 'SIGKILL');
});
