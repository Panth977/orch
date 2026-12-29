// R2 (1.9.0): every brief the engine builds carries the owner's cleanup rule. The briefs are built the way the engine
// builds them, not read from the role files alone: lib/prompts.mjs for the release personas (every job kind of each),
// lib/doctor.mjs wakeMain for the main orch, lib/rnd.mjs for R&D, the Main agent and the Setup Agent. Sessions start a
// stand-in that exits at once (never the real claude), in a scratch home; the brief is the file the engine wrote for it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../lib/config.mjs';
import { wakeMain } from '../lib/doctor.mjs';
import { jobPrompt, systemPrompt } from '../lib/prompts.mjs';
import { newSession, pollRnd } from '../lib/rnd.mjs';
import { newState } from '../lib/store.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const RULE = 'whatever you create, you remove';
const OWNER = 'Owner R2';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-test-brief-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// A claude stand-in that ends at once: the engine writes the brief file before it starts the session.
const bin = path.join(tmp, 'claude-exit.sh');
fs.writeFileSync(bin, '#!/bin/sh\nexit 0\n');
fs.chmodSync(bin, 0o755);

function config(name, extra = {}) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(path.join(dir, 'repo'), { recursive: true });
  const cfg = loadConfig({ stateDir: path.join(dir, 'state'), memoryDir: path.join(dir, 'memory'), repo: path.join(dir, 'repo'), rndClones: path.join(dir, 'clones'), claudeBin: bin, runTimeoutMin: 120, ...extra });
  cfg.owner = OWNER;
  cfg.name = 'projA';
  return cfg;
}

// Every job kind lib/prompts.mjs knows, read from its own table, plus the one-off 'fix' job every persona can get.
const PERSONAS = ['product-owner', 'task-manager', 'developer', 'qaqc'];
const src = fs.readFileSync(path.join(here, '..', 'lib', 'prompts.mjs'), 'utf8');
const KINDS = [...new Set([...src.matchAll(/^ {4}'([a-z-]+):([a-z]+)':/gm)].map((m) => `${m[1]}:${m[2]}`))];

function stateFor() {
  const s = newState({ major: 1 });
  s.chat.push({ id: 'C1', from: 'owner', text: 'Add a dark mode.', at: new Date().toISOString() });
  s.releases.push({
    id: '1.0.0', title: 'First release', kind: 'minor', stage: 'build', doc: 'knowledge/releases/1.0.0/index.html',
    qaqcMode: { mode: 'full' },
    tasks: [{ id: 'T1', title: 'Build it', desc: 'All of it.', accept: 'It works.', paths: ['lib/a.mjs'], status: 'doing' }],
    qaqcPlan: [{ id: 'behaviour', title: 'Behaviour', why: 'Every expectation.' }],
    ops: [{ id: 'O1', title: 'Restart', what: 'Tell the owner.', verify: 'jo status', status: 'todo' }],
    failures: [{ id: 'F1', kind: 'broken', sev: 'major', title: 'It broke', detail: 'here' }],
    later: [],
  });
  s.releases.push({ id: '1.0.1', title: 'Patch of 1.0.0', kind: 'patch', parent: '1.0.0', stage: 'planning', doc: null, tasks: [], qaqcPlan: [], ops: [], later: [], failures: [{ id: 'F1', kind: 'broken', sev: 'major', title: 'It broke' }] });
  s.spawns.push({ id: 'S1', prompt: 'Fix the docs.', status: 'new', release: '1.0.0' });
  return s;
}

function agentFor(role, job, n) {
  return { id: `A${700 + n}`, role, job, release: job === 'plan' ? '1.0.1' : '1.0.0', task: 'T1', aspect: 'behaviour', chat: 'C1', spawn: 'S1', todo: [] };
}

// The check the R2 table asks of a release persona's brief; the message names the persona and the job.
function checkPersona(cfg, state, role, job, n) {
  const agent = agentFor(role, job, n);
  const text = `${systemPrompt(cfg, agent)}\n\n${jobPrompt(state, cfg, agent)}`;
  const who = `${role} (job ${job})`;
  assert.ok(text.includes(RULE), `${who}: the brief lacks the cleanup rule "${RULE}"`);
  assert.ok(text.includes(`/tmp/${agent.id}`), `${who}: the brief does not name its scratch folder /tmp/${agent.id}`);
  assert.ok(!text.includes('{{AGENT}}'), `${who}: the brief still holds {{AGENT}}`);
  assert.ok(!text.includes('{{OWNER}}'), `${who}: the brief still holds {{OWNER}}`);
  assert.ok(text.includes(`${OWNER}'s standing rule`), `${who}: the brief does not name the owner's standing rule`);
}

test('R2: the job table holds every job kind of the four release personas', () => {
  for (const p of PERSONAS) assert.ok(KINDS.some((k) => k.startsWith(`${p}:`)), `${p}: no job kind found in lib/prompts.mjs`);
  // The kinds orch has today; a new one is checked below by itself, this only says the table was read.
  for (const k of ['product-owner:intake', 'product-owner:feature', 'product-owner:plan', 'product-owner:knowledge', 'product-owner:next', 'product-owner:remarks',
    'task-manager:tasking', 'task-manager:remarks', 'task-manager:story', 'developer:build', 'developer:deploy', 'developer:lessons', 'developer:remarks',
    'qaqc:qaqc', 'qaqc:bug', 'qaqc:remarks']) assert.ok(KINDS.includes(k), `${k} is not in lib/prompts.mjs`);
});

test('R2: every job of the product owner, task manager, developer and QAQC carries the rule, its own /tmp folder filled in', () => {
  const cfg = config('personas');
  const state = stateFor();
  let n = 0;
  for (const role of PERSONAS) {
    const jobs = [...KINDS.filter((k) => k.startsWith(`${role}:`)).map((k) => k.split(':')[1]), 'fix'];
    for (const job of jobs) checkPersona(cfg, state, role, job, n++);
  }
  assert.ok(n >= 20, `only ${n} briefs built`);
});

test('R2: the main orch brief (lib/doctor.mjs wakeMain) carries the rule', () => {
  const cfg = config('main');
  wakeMain(cfg, [{ text: 'stand-in problem' }], () => {});
  const text = fs.readFileSync(path.join(cfg.stateDir, 'runs', 'main.system.md'), 'utf8');
  assert.ok(text.startsWith('# You are the main orch'), 'main orch: the brief is not roles/main.md');
  assert.ok(text.includes(RULE), `main orch: the brief lacks the cleanup rule "${RULE}"`);
  assert.ok(!text.includes('{{OWNER}}'), 'main orch: the brief still holds {{OWNER}}');
});

// A session brief: one owner message to an idle session makes pollRnd launch it, which writes <session>.system.md.
function sessionBrief(cfg, role) {
  const state = newState({ major: 1 });
  const s = newSession(state, 'Brief check', role);
  s.messages.push({ id: 'r1', at: new Date().toISOString(), from: 'owner', text: 'hello' });
  pollRnd(cfg, state);
  return fs.readFileSync(path.join(cfg.stateDir, 'rnd', `${s.id}.system.md`), 'utf8');
}

test('R2: the R&D session brief (roles/rnd.md) carries the rule', () => {
  const text = sessionBrief(config('rnd'), null);
  assert.ok(text.startsWith('# R&D'), 'R&D: the brief is not roles/rnd.md');
  assert.ok(text.includes(RULE), `R&D: the brief lacks the cleanup rule "${RULE}"`);
  assert.ok(!text.includes('{{OWNER}}'), 'R&D: the brief still holds {{OWNER}}');
});

test('R2: the Main agent session brief (roles/home.md) carries the rule', () => {
  const text = sessionBrief(config('home', { isHome: true, rndRole: 'home' }), null);
  assert.ok(text.startsWith('# You are the Main agent'), 'Main agent: the brief is not roles/home.md');
  assert.ok(text.includes(RULE), `Main agent: the brief lacks the cleanup rule "${RULE}"`);
  assert.ok(!text.includes('{{OWNER}}'), 'Main agent: the brief still holds {{OWNER}}');
});

test('R2: the Setup Agent session brief (roles/setup.md, as the owner wrote it) carries the rule', () => {
  const text = sessionBrief(config('setup'), 'setup');
  assert.ok(text.startsWith('# Setup Agent'), 'Setup Agent: the brief is not roles/setup.md');
  for (const want of ['Clean up what you make', 'deleted before you end a turn', `(${OWNER}'s standing rule)`]) {
    assert.ok(text.includes(want), `Setup Agent: the brief lacks "${want}"`);
  }
  assert.ok(!text.includes('{{OWNER}}'), 'Setup Agent: the brief still holds {{OWNER}}');
});
