// 1.4.0 D1-D9, M6: jo release drop, who may, what stops, the record, never again, version numbers, the first use.
//
// The texts are the release document's (knowledge/releases/1.4.0/drop-a-release.html, new-major.html), typed here,
// never read from the code. Two layers:
//   rules     lib/commands.mjs and lib/flow.mjs over a state (no engine): D2 order and texts, D3 what stops, D4 the
//             record, D5 never again, D6 the versions table, D9 both lines. The owner here is the actor the server makes
//             for a tokenless request it placed as the owner ({ kind: 'owner', origin: 'owner' }).
//   engine    a scratch engine with the stand-ins (test/fake-claude.mjs), real tokens over HTTP on the root URL and
//             /p/<id>/: every persona, R&D, the Setup Agent, the Main agent, x-jo-actor main, a tokenless process an
//             agent session started (D1). The owner's own cases (D2 by jo, D3 with two running developers and one in
//             the room with a form, D4 git, D5, D9, a restart, M6) need the engine's agent mark: run at nice 10 or more
//             (npm test inside an agent session) the engine refuses every tokenless sender, so they skip, as the G1 cases.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { apply } from '../lib/commands.mjs';
import { decide } from '../lib/flow.mjs';
import { syncGit } from '../lib/git.mjs';
import * as lead from '../lib/lead.mjs';
import { createProject } from '../lib/projects.mjs';
import { markOff, spawnSession } from '../lib/runner.mjs';
import { makeRelease, newState, nextMajor, nextPatch, openStore } from '../lib/store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const JO = path.join(HERE, '../bin/jo.mjs');
const MARK_OFF = markOff() && `this test runs at nice ${os.getPriority()}: its engine has the agent mark off (G1g) and refuses the owner's tokenless drop too; run it at normal priority`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── the document's texts ──
const T1 = 'Only the owner can drop a release, on the page or from their own terminal.';
const T2 = 'jo release drop needs a version: jo release drop <version> --why "..."';
const T3 = (v) => `No such release: ${v}`;
const T4 = (v) => `${v} is achieved: only a release that is not achieved or patched can be dropped.`;
const T5 = (v) => `${v} is patched: only a release that is not achieved or patched can be dropped.`;
const T6 = (v, hm) => `${v} was already dropped at ${hm}.`;
const T7 = '--why needs a reason: why you drop it (1 to 500 characters).';
const STAGE_USE = (v) => `Use jo release drop ${v} --why "..." to drop a release.`;
const RETRY = (v) => `${v} was dropped; its agents do not run again.`;
const STAGE_NO = (v) => `${v} was dropped; a dropped release does not change stage.`;
const LATE = (v) => `${v} was dropped.`;
const WITHDRAWN = (hm) => `this question was withdrawn at ${hm}.`;
const hm = (iso) => { const d = new Date(iso); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const LINE = (v, at, stage, why, a, q, t, left) => `You dropped ${v} at ${hm(at)} (it was in ${stage}). Why: ${why} Stopped ${a} agent${a === 1 ? '' : 's'}, withdrew ${q} question${q === 1 ? '' : 's'}, closed ${t} talk${t === 1 ? '' : 's'}. Nothing in git changed.${left ? ' Files its tasks changed stay uncommitted in the working tree.' : ''}`;
const LOG = (v, stage, a, q, t, id) => `release.drop ${v} (${stage}) by owner: ${a} agent${a === 1 ? '' : 's'} stopped, ${q} question${q === 1 ? '' : 's'} withdrawn, ${t} talk${t === 1 ? '' : 's'} closed (project ${id})`;

// ── the rules layer ──
const OWNER = { kind: 'owner', origin: 'owner' };
const rel = (id, stage, extra = {}) => ({ ...makeRelease({ id, title: `Release ${id}`, ...extra }), stage });
const fails = (fn, text) => assert.throws(fn, (e) => { assert.equal(e.message, text); return true; });

function buildState() {
  const s = newState();
  s.setup = { done: true };
  s.engine.paused = false;
  const now = new Date().toISOString();
  s.releases.push(rel('1.0.0', 'patched'), rel('1.0.1', 'build', { kind: 'patch', parent: '1.0.0' }), rel('1.0.3', 'achieved'), rel('1.2.0', 'queued'));
  const r = s.releases[1];
  r.tasks.push({ id: 'T1', title: 'a', paths: ['lib/'], deps: [], status: 'doing', agent: 'A29', attempts: 1 }, { id: 'T2', title: 'b', paths: ['docs/'], deps: [], status: 'doing', agent: 'A27', attempts: 1 }, { id: 'T3', title: 'c', paths: ['web/'], deps: [], status: 'todo', agent: null, attempts: 0 });
  r.ops = [{ id: 'O1', title: 'Restart', what: 'tell', verify: '', status: 'todo', note: null, at: null }];
  r.qaqcPlan = [{ id: 'expect', title: 'Product', why: 'x' }];
  r.thread.push({ id: 'M5', at: now, by: 'developer', agent: 'A29', kind: 'remark', text: 'a question', refs: [], to: 'task-manager', status: 'open' });
  r.lessonsDue = ['F1'];
  s.agents.push(
    { id: 'A27', role: 'developer', job: 'build', release: '1.0.1', task: 'T2', status: 'waiting', talk: 'K1', question: 'Q12', token: 'tok-27', pid: null },
    { id: 'A29', role: 'developer', job: 'build', release: '1.0.1', task: 'T1', status: 'running', token: 'tok-29', pid: null, run_started_at: now },
    { id: 'A30', role: 'qaqc', job: 'qaqc', release: '1.0.1', status: 'done', token: 'tok-30' },
    { id: 'A31', role: 'developer', job: 'deploy', release: '1.0.1', status: 'done', token: 'tok-31' },
    { id: 'A40', role: 'product-owner', job: 'plan', release: '1.2.0', status: 'running', token: 'tok-40', pid: null, run_started_at: now },
  );
  s.talks = [{ id: 'K1', agent: 'A27', role: 'developer', release: '1.0.1', task: 'T2', topic: 'Which card?', status: 'open', at: now, asks_at: now, owner_at: null, rung_at: null, rings: 0, closed_at: null, outcome: null }];
  s.questions.push({ id: 'Q12', from: 'developer', agent: 'A27', release: '1.0.1', talk: 'K1', status: 'open', at: now, text: 'Which card?', form: [{ id: 'a', q: 'Which?', options: ['A', 'B'], recommended: 0 }] });
  s.rnd.sessions.push({ id: 'R1', title: 'R&D', token: 'tok-rnd', status: 'running', pid: null, messages: [] });
  return s;
}

test('D2: the refusals in their order, word for word; nothing changes on a refusal', () => {
  const s = buildState();
  s.releases.push({ ...rel('1.1.0', 'dropped'), dropped: { at: '2026-12-28T18:04:00.000Z', why: 'x', stage: 'queued' } });
  const before = JSON.stringify(s);
  const drop = (args, actor = OWNER) => () => apply(s, 'release.drop', args, actor);
  // 1: not the owner comes first, whatever else is wrong; each tokenless form carries its engine.log line
  for (const actor of [{ kind: 'agent', id: 'A29', role: 'developer' }, { kind: 'main' }, { kind: 'rnd', id: 'R1' }, { kind: 'home', id: 'R1' }]) fails(drop({}, actor), T1);
  for (const [origin, end] of [['agent', 'agent'], ['main', 'main'], ['unmarked (agent mark off)', 'unmarked (agent mark off)']]) {
    assert.throws(drop({ version: '1.2.0', why: 'x' }, { kind: 'owner', origin }), (e) => e.message === T1 && e.log === `release.drop 1.2.0 refused: tokenless sender is ${end}`);
  }
  assert.throws(drop({ version: '1.2.0', why: 'x' }, { kind: 'owner', origin: null, late: 'not known within 1 s' }), (e) => e.message === T1 && e.log === 'release.drop 1.2.0 refused: tokenless sender is not known within 1 s');
  fails(drop({ version: '1.2.0', why: 'x' }, { kind: 'owner' }), T1); // a tokenless request the server never placed
  // 2 to 7
  for (const version of [undefined, '', '  ']) fails(drop({ version, why: 'x' }), T2);
  fails(drop({ version: '1.9.0', why: 'x' }), T3('1.9.0'));
  fails(drop({ version: 'v1.9.0' }), T3('1.9.0'));
  fails(drop({ version: '1.1', why: 'x' }), T3('1.1'));
  fails(drop({ version: '1.1.0-beta', why: 'x' }), T3('1.1.0-beta'));
  fails(drop({ version: '1.0.3' }), T4('1.0.3')); // before 7
  fails(drop({ version: '1.0.0', why: 'x' }), T5('1.0.0'));
  assert.throws(drop({ version: '1.1.0' }), (e) => e.message === T6('1.1.0', hm('2026-12-28T18:04:00.000Z')) && e.at === '2026-12-28T18:04:00.000Z');
  for (const why of [undefined, '', '   ', 'x'.repeat(501)]) fails(drop({ version: '1.2.0', why }), T7);
  assert.equal(JSON.stringify(s), before, 'state unchanged');
  // 500 characters is a reason
  assert.equal(apply(s, 'release.drop', { version: 'v1.2.0', why: 'y'.repeat(500) }, OWNER).dropped, '1.2.0');
  // jo release stage <v> dropped is refused
  const t = newState();
  t.releases.push(rel('1.1.0', 'queued'));
  fails(() => apply(t, 'release.stage', { release: '1.1.0', stage: 'dropped' }, { kind: 'main' }), STAGE_USE('1.1.0'));
  assert.equal(t.releases[0].stage, 'queued');
});

test('D3, D4, D9: what stops, the record, the two lines', () => {
  const s = buildState();
  const before = structuredClone(s);
  const logs = [];
  const out = apply(s, 'release.drop', { version: '1.0.1', why: 'Moving to major 2.' }, OWNER, { log: (l) => logs.push(l), cfg: { projectId: 'proja' } });
  assert.deepEqual({ ...out, at: null }, { dropped: '1.0.1', stage: 'build', at: null, stopped: ['A27', 'A29'], withdrawn: ['Q12'], talks: 1 });
  const r = s.releases.find((x) => x.id === '1.0.1');
  // D4: stage dropped and the dropped object; every other field as it was (the thread gains the one lead line)
  assert.equal(r.stage, 'dropped');
  assert.deepEqual(r.dropped, { at: out.at, why: 'Moving to major 2.', stage: 'build' });
  const b = before.releases.find((x) => x.id === '1.0.1');
  for (const k of Object.keys(b)) if (!['stage', 'thread', 'updated_at'].includes(k)) assert.deepEqual(r[k], b[k], k);
  assert.deepEqual(r.thread.slice(0, -1), b.thread, 'the thread keeps every item; the remark stays open');
  assert.deepEqual(r.tasks.map((t) => t.status), ['doing', 'doing', 'todo'], 'tasks keep their status');
  assert.equal(r.ops[0].status, 'todo');
  // D9: the thread line from the lead, the engine.log line; no Lead room line
  assert.equal(r.thread.at(-1).by, 'lead');
  assert.equal(r.thread.at(-1).text, LINE('1.0.1', out.at, 'build', 'Moving to major 2.', 2, 1, 1, false));
  assert.equal(`You dropped 1.0.1 at ${hm(out.at)} (it was in build). Why: Moving to major 2. Stopped 2 agents, withdrew 1 question, closed 1 talk. Nothing in git changed.`, r.thread.at(-1).text);
  assert.deepEqual(logs, ['release.drop 1.0.1 (build) by owner: 2 agents stopped, 1 question withdrawn, 1 talk closed (project proja)']);
  const newChat = s.chat.filter((m) => !before.chat.some((x) => x.id === m.id));
  assert.deepEqual(newChat.map((m) => [m.from, m.kind, m.agent, m.text]), [['agent', 'leave', 'A27', '1.0.1 was dropped.']], 'only the room line A27 left: 1.0.1 was dropped.');
  // D3: agents stopped, never anything else; others untouched
  const ag = (id) => s.agents.find((a) => a.id === id);
  for (const id of ['A27', 'A29']) assert.deepEqual([ag(id).status, ag(id).stop_reason, ag(id).pid], ['stopped', 'dropped', null], id);
  assert.equal(ag('A30').status, 'done');
  assert.equal(ag('A40').status, 'running', 'another release keeps its agent');
  assert.equal(s.rnd.sessions[0].status, 'running', 'R&D untouched');
  assert.equal(s.talks[0].status, 'closed');
  const q = s.questions[0];
  assert.equal(q.status, 'withdrawn');
  // an answer later, also from the outbox, gets the withdrawn text
  assert.throws(() => apply(s, 'question.answer', { question: 'Q12', answers: { a: 'A' }, cid: 'c-1' }, OWNER), (e) => e.message === WITHDRAWN(hm(q.withdrawn_at)));
  // the decide of the next ticks: no job for 1.0.1 (its open remark, its lessons), no resume of a stopped agent
  for (let i = 0; i < 2; i++) {
    const jobs = decide(s, { maxAgents: 9, maxDevs: 9, stallHours: 99 });
    assert.ok(!jobs.some((j) => j.release === '1.0.1' || ['A27', 'A29'].includes(j.resume)), JSON.stringify(jobs));
  }
  // the uncommitted-files line, with a repository where a task's file is changed
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-drop-git-'));
  try {
    gitRepo(repo);
    fs.mkdirSync(path.join(repo, 'lib'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'lib', 'x.mjs'), 'changed\n');
    const t = buildState();
    const o = apply(t, 'release.drop', { version: '1.0.1', why: 'Moving to major 2' }, OWNER, { repo });
    assert.equal(t.releases[1].thread.at(-1).text, LINE('1.0.1', o.at, 'build', 'Moving to major 2.', 2, 1, 1, true));
  } finally { fs.rmSync(repo, { recursive: true, force: true }); }
});

test('D4: a due build commit or ship of a dropped release never runs; git is as it was', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-drop-sync-'));
  try {
    gitRepo(repo);
    fs.writeFileSync(path.join(repo, 'lib', 'x.mjs'), 'changed\n');
    const s = buildState();
    s.releases[1].git = { build: { status: 'due' }, ship: { status: 'due' } };
    apply(s, 'release.drop', { version: '1.0.1', why: 'x' }, OWNER, { repo });
    const before = gitFacts(repo);
    assert.deepEqual(syncGit({ repo, commit: true, name: 'Alpha' }, s), []);
    assert.deepEqual(gitFacts(repo), before);
    assert.deepEqual(s.releases[1].git, { build: { status: 'due' }, ship: { status: 'due' } }, 'kept as it was');
  } finally { fs.rmSync(repo, { recursive: true, force: true }); }
});

test('D5: never again: retry, stage, late calls, bugs and features', () => {
  const s = buildState();
  apply(s, 'release.drop', { version: '1.0.1', why: 'gone' }, OWNER);
  fails(() => apply(s, 'agent.retry', { agent: 'A29' }, { kind: 'main' }), RETRY('1.0.1'));
  fails(() => apply(s, 'agent.retry', { agent: 'A30' }, OWNER), RETRY('1.0.1'));
  for (const stage of ['build', 'qaqc', 'achieved', 'dropped']) fails(() => apply(s, 'release.stage', { release: '1.0.1', stage }, { kind: 'main' }), STAGE_NO('1.0.1'));
  fails(() => apply(s, 'release.update', { release: '1.0.1', doc: 'x.html' }, { kind: 'agent', id: 'A40', role: 'product-owner' }), LATE('1.0.1'));
  fails(() => apply(s, 'task.add', { release: '1.0.1', title: 't', blocker: 'b' }, { kind: 'agent', id: 'A99', role: 'task-manager' }), LATE('1.0.1'));
  fails(() => apply(s, 'qaqc.verdict', { verdict: 'pass' }, { kind: 'agent', id: 'A30', role: 'qaqc' }), LATE('1.0.1'));
  fails(() => apply(s, 'ops.done', { op: 'O1', text: 'x' }, { kind: 'agent', id: 'A31', role: 'developer' }), LATE('1.0.1'));
  fails(() => apply(s, 'ask', { release: '1.0.1', title: 't', form: { questions: [{ q: 'x', options: ['a'] }] } }, { kind: 'agent', id: 'A40', role: 'product-owner' }), LATE('1.0.1'));
  fails(() => apply(s, 'agent.spawn', { role: 'developer', release: '1.0.1', prompt: 'x' }, { kind: 'main' }), LATE('1.0.1'));
  fails(() => apply(s, 'release.git', { release: '1.0.1', step: 'build' }, { kind: 'main' }), LATE('1.0.1'));
  // a stopped agent's late call in its last seconds
  fails(() => apply(s, 'room.join', { topic: 't', text: 'x' }, { kind: 'agent', id: 'A29', role: 'developer' }), LATE('1.0.1'));
  fails(() => apply(s, 'task.remark', { text: 'x' }, { kind: 'agent', id: 'A29', role: 'developer' }), LATE('1.0.1'));
  // the owner's bug goes to the last achieved release, never a dropped one; with none achieved to the newest not dropped
  const b = newState();
  b.setup = { done: true };
  b.engine.paused = false;
  b.releases.push(rel('1.0.3', 'achieved'), { ...rel('1.0.4', 'dropped', { kind: 'patch', parent: '1.0.3' }), dropped: { at: new Date().toISOString(), why: 'x', stage: 'build' } });
  b.releases[0].stages.achieved = { started_at: new Date().toISOString(), ended_at: null };
  Object.assign(b.releases[0], { story: { text: 's' }, next_asked: true });
  b.chat.push({ id: 'C1', at: new Date().toISOString(), from: 'owner', kind: 'bug', text: 'broken', status: 'new' });
  assert.deepEqual(decide(b, { maxAgents: 9, maxDevs: 9, stallHours: 99 }).map((j) => [j.role, j.job, j.release]), [['qaqc', 'bug', '1.0.3']]);
  const c = newState();
  c.setup = { done: true };
  c.engine.paused = false;
  c.releases.push(rel('1.0.0', 'patched'), { ...rel('1.0.1', 'dropped', { kind: 'patch', parent: '1.0.0' }), dropped: { at: new Date().toISOString(), why: 'x', stage: 'build' } }, { ...rel('1.1.0', 'dropped'), dropped: { at: new Date().toISOString(), why: 'x', stage: 'queued' } });
  c.releases[0].story = { text: 's' };
  c.chat.push({ id: 'C1', at: new Date().toISOString(), from: 'owner', kind: 'bug', text: 'broken', status: 'new' }, { id: 'C2', at: new Date().toISOString(), from: 'owner', kind: 'feature', text: 'more', status: 'new' });
  const jobs = decide(c, { maxAgents: 9, maxDevs: 9, stallHours: 99 });
  assert.deepEqual(jobs.map((j) => [j.role, j.job, j.release]), [['qaqc', 'bug', '1.0.0'], ['product-owner', 'feature', null]], 'the bug on 1.0.0, the feature to the product owner with no release');
  // QAQC confirms: the patch of 1.0.0 skips the dropped 1.0.1
  assert.equal(lead.startPatch(c, c.releases[0], [{ id: 'F1', title: 'x' }], 'bug').id, '1.0.2');
  assert.ok(!c.releases.some((r) => r.parent === '1.0.1' || r.parent === '1.1.0'));
});

test('D6: the versions table; roadmap N of M counts no dropped release', () => {
  const dropped = (id, extra) => ({ ...rel(id, 'dropped', extra), dropped: { at: new Date().toISOString(), why: 'x', stage: 'queued' } });
  const rows = [
    // record (major 1), next feature release, next bug patch of the release named
    [[rel('1.0.3', 'achieved'), dropped('1.1.0')], 1, '1.2.0', ['1.0.3', '1.0.4']],
    [[rel('1.3.3', 'achieved'), dropped('1.3.4', { kind: 'patch', parent: '1.3.3' })], 1, '1.4.0', ['1.3.3', '1.3.5']],
    [[rel('1.0.0', 'patched'), dropped('1.0.1', { kind: 'patch', parent: '1.0.0' }), dropped('1.1.0')], 1, '1.2.0', ['1.0.0', '1.0.2']],
    [[rel('1.0.0', 'patched'), dropped('1.0.1', { kind: 'patch', parent: '1.0.0' }), dropped('1.1.0')], 2, '2.0.0', ['1.0.0', '1.0.2']],
  ];
  for (const [releases, major, next, [of, patch]] of rows) {
    const s = newState({ major });
    s.releases.push(...releases);
    assert.equal(nextMajor(s), next, releases.map((r) => `${r.id} ${r.stage}`).join(', '));
    assert.equal(lead.startRelease(s, { title: 'Next' }).id, next);
    assert.equal(nextPatch(s, of), patch);
  }
  // queued patches of two majors: the older major first (1.3.4 before 2.0.1)
  const q = newState({ major: 2 });
  q.engine.paused = false;
  q.setup = { done: true };
  q.releases.push(rel('2.0.1', 'queued', { kind: 'patch', parent: '2.0.0' }), rel('1.3.4', 'queued', { kind: 'patch', parent: '1.3.3' }));
  decide(q, { maxAgents: 9, maxDevs: 9, stallHours: 99 });
  assert.deepEqual(q.releases.map((r) => [r.id, r.stage]), [['2.0.1', 'queued'], ['1.3.4', 'planning']]);
  const s = newState();
  s.roadmap = { n: 7, set_at: new Date().toISOString(), note: null };
  s.releases.push(rel('1.0.0', 'achieved'), dropped('1.1.0'));
  const third = lead.startRelease(s, { title: 'Third' });
  assert.equal(third.thread.at(-1).text, 'Release 1.2.0 started: Third (2 of 7).'); // the release thread (1.7.0 N4)
});

// ── the engine layer ──
const JO_VARS = ['JO_TOKEN', 'JO_AGENT', 'JO_STATE_DIR', 'JO_REPO', 'JO_PROJECT', 'JO_MEMORY_DIR', 'JO_FLAG', 'JO_MAIN', 'JO_URL', 'JO_HOME_URL', 'JO_RND', 'JO_SETUP'];
const cleanEnv = (extra = {}) => { const e = { ...process.env }; for (const k of JO_VARS) delete e[k]; return { ...e, ...extra }; };
// A new connection per request: spawnSync blocks this process and a kept-alive socket would answer ECONNRESET (F132).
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
const GIT_ENV = { GIT_AUTHOR_NAME: 'Owner', GIT_AUTHOR_EMAIL: 'owner@example.invalid', GIT_COMMITTER_NAME: 'Owner', GIT_COMMITTER_EMAIL: 'owner@example.invalid', GIT_CONFIG_NOSYSTEM: '1' };
function gitRepo(repo) {
  const git = (...a) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...a], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...GIT_ENV } }).toString();
  git('init', '-q');
  fs.mkdirSync(path.join(repo, 'knowledge', 'releases', '1.0.1'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'knowledge', 'releases', '1.0.1', 'index.html'), '<h1>1.0.1</h1>\n');
  fs.mkdirSync(path.join(repo, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'lib', 'x.mjs'), 'first\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'first');
  git('tag', 'v1.0.0');
  return git;
}
const gitFacts = (repo) => ['status --porcelain', 'rev-parse HEAD', 'tag'].map((c) => execFileSync('git', c.split(' '), { cwd: repo, encoding: 'utf8' }));
const treeHash = (dir) => { const h = crypto.createHash('sha256'); for (const f of fs.readdirSync(dir, { recursive: true }).sort()) { const p = path.join(dir, f); if (fs.statSync(p).isFile()) h.update(`${f}\n`).update(fs.readFileSync(p)); } return h.digest('hex'); };

function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-release-drop-'));
  const home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ owner: 'Owner', demo: false, maxAgents: 6, maxDevs: 2 }, null, 2) + '\n');
  const repoOf = (id) => { const r = path.join(dir, 'repos', id); fs.mkdirSync(r, { recursive: true }); return r; };
  const now = new Date().toISOString();
  const session = (id, title, token, extra = {}) => ({ id, title, token, created_at: now, updated_at: now, session_id: `00000000-0000-4000-8000-00000000000${id.slice(1)}`, started: false, status: 'idle', pid: null, log: null, run_started_at: null, runs: 0, cost_usd: 0, activity: null, stop: false, messages: [], ...extra });
  const seed = (id, name, fn) => {
    const repo = repoOf(id);
    createProject(home, { id, name, repo });
    const st = openStore(path.join(home, 'projects', id, 'state'));
    st.state.setup = { done: true, at: now, by: 'owner', summary: null };
    fn(st.state, repo);
    st.save();
    return repo;
  };
  const stageAt = (r, stage) => { r.stages[stage] = { started_at: now, ended_at: null }; return r; };
  // Alpha: 1.0.0 patched, 1.0.1 a patch in build (T1, T2 to build; T3 by A27, in the room with a form), 1.1.0 queued.
  const alpha = seed('proja', 'Alpha', (s, repo) => {
    gitRepo(repo);
    fs.writeFileSync(path.join(repo, 'lib', 'x.mjs'), 'changed, not committed\n'); // a file its task changed
    s.releases.push(Object.assign(stageAt(rel('1.0.0', 'patched'), 'patched'), { story: { text: 's' } }));
    const r = stageAt(rel('1.0.1', 'build', { kind: 'patch', parent: '1.0.0' }), 'build');
    r.tasks.push({ id: 'T1', title: 'one', desc: '', accept: '', paths: ['lib/'], deps: [], status: 'todo', agent: null, attempts: 0 },
      { id: 'T2', title: 'two', desc: '', accept: '', paths: ['test/'], deps: [], status: 'todo', agent: null, attempts: 0 },
      { id: 'T3', title: 'three', desc: '', accept: '', paths: ['docs/'], deps: [], status: 'doing', agent: 'A27', attempts: 1 });
    r.qaqcPlan = [{ id: 'expect', title: 'Product', why: 'x' }];
    r.ops = [{ id: 'O1', title: 'Restart', what: 'tell the owner', verify: '', status: 'todo', note: null, at: null }];
    r.doc = 'knowledge/releases/1.0.1/index.html';
    r.thread.push({ id: 'M5', at: now, by: 'developer', agent: 'A27', kind: 'remark', text: 'which card?', refs: [], to: 'task-manager', status: 'open' });
    s.releases.push(r, rel('1.1.0', 'queued'));
    s.agents.push(
      { id: 'A21', role: 'product-owner', job: 'plan', release: '1.1.0', status: 'done', token: 'tok-po', runs: 1 },
      { id: 'A22', role: 'task-manager', job: 'tasking', release: null, status: 'done', token: 'tok-tm', runs: 1 },
      { id: 'A23', role: 'developer', job: 'deploy', release: '1.0.1', status: 'done', token: 'tok-dev', runs: 1 },
      { id: 'A24', role: 'qaqc', job: 'qaqc', release: '1.0.1', status: 'done', token: 'tok-qa', runs: 1 },
      { id: 'A27', role: 'developer', job: 'build', release: '1.0.1', task: 'T3', status: 'waiting', talk: 'K1', question: 'Q12', token: 'tok-27', pid: null, runs: 1, session_id: '00000000-0000-4000-8000-000000000027' },
    );
    r.qaqc.push({ aspect: 'expect', title: 'Product', agent: 'A24', status: 'running', verdict: null, failures: [] });
    s.seq.agent = 27;
    s.talks = [{ id: 'K1', agent: 'A27', role: 'developer', release: '1.0.1', task: 'T3', topic: 'Which card?', status: 'open', at: now, asks_at: now, owner_at: null, rung_at: null, rings: 0, closed_at: null, outcome: null }];
    s.seq.talk = 1;
    s.questions.push({ id: 'Q12', from: 'developer', agent: 'A27', release: '1.0.1', talk: 'K1', status: 'open', at: now, text: 'Which card?', must_answer: 'the test', form: [{ id: 'a', q: 'Which?', options: ['A', 'B'], recommended: 0 }] });
    s.seq.question = 12;
    s.rnd.sessions.push(session('R1', 'R&D', 'tok-rnd'), session('R2', 'Setup', 'tok-setup', { role: 'setup' }));
    s.rnd.seq.session = 2;
  });
  // Beta: one release of each stage the refusals name.
  seed('projb', 'Beta', (s) => {
    s.releases.push(stageAt(rel('1.0.0', 'patched'), 'patched'), stageAt(rel('1.0.3', 'achieved'), 'achieved'), { ...rel('1.1.0', 'dropped'), dropped: { at: '2026-12-28T18:04:00.000Z', why: 'Moving to major 2.', stage: 'queued' } }, rel('1.2.0', 'queued'));
    for (const r of s.releases.slice(0, 2)) Object.assign(r, { story: { text: 's' }, next_asked: true });
  });
  // M6: Alpha in the shape of the owner's project, paused; and the other order (running).
  const m6 = (s) => {
    s.releases.push(Object.assign(stageAt(rel('1.0.0', 'patched'), 'patched'), { story: { text: 's' } }));
    const r = stageAt(rel('1.0.1', 'build', { kind: 'patch', parent: '1.0.0' }), 'build');
    r.tasks.push({ id: 'T1', title: 'one', desc: '', accept: '', paths: ['lib/'], deps: [], status: 'doing', agent: 'A5', attempts: 1 });
    s.releases.push(r, rel('1.1.0', 'queued'));
    s.agents.push({ id: 'A5', role: 'developer', job: 'build', release: '1.0.1', task: 'T1', status: 'resume', next_prompt: 'carry on', token: 'tok-5', pid: null, runs: 1, session_id: '00000000-0000-4000-8000-000000000005' });
    s.seq.agent = 5;
  };
  seed('projm6', 'Alpha M6', m6);
  seed('projm6b', 'Alpha other order', (s) => { m6(s); s.agents[0].status = 'done'; s.releases[1].tasks[0].status = 'done'; });
  const hs = openStore(path.join(home, 'home'));
  hs.state.rnd.sessions.push(session('R1', 'Main', 'tok-main'));
  hs.state.rnd.seq.session = 1;
  hs.save();
  const plan = path.join(dir, 'plan.json');
  // Every session waits until the engine ends it; M6's product owner starts the release its feature asks for.
  fs.writeFileSync(plan, JSON.stringify({ i: 0, calls: [], steps: Array(200).fill('hang'), by: {
    'projm6-A6': [{ do: 'done', jo: [['release', 'start', '--title', 'The 2.0 brief', '--goal', 'g']] }],
  } }));
  return { dir, home, plan, alpha };
}

function engine(home, port, plan) {
  const env = cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_HTTPS_PORT: '0', JO_CLAUDE_BIN: path.join(HERE, 'fake-claude.mjs'), JO_TICK_MS: '300', JO_BELL_CMD: '', FAKE_PLAN: plan, JO_ORIGIN_MS: '60000' });
  const p = spawn(process.execPath, [path.join(HERE, '../lib/engine.mjs')], { env, stdio: 'ignore' });
  p.done = new Promise((r) => p.on('exit', r));
  return p;
}
async function engineOn(home, plan, fixed = null) {
  for (let i = 0; i < 6; i++) {
    const p = fixed ?? await freePort();
    const eng = engine(home, p, plan);
    let gone = false;
    eng.done.then(() => { gone = true; });
    const end = Date.now() + 60_000;
    while (!gone && Date.now() < end) {
      try { if ((await (await fetch(`http://127.0.0.1:${p}/p/proja/api/state`)).json()).state.engine.pid === eng.pid) return { eng, port: p }; } catch {}
      await sleep(150);
    }
    eng.kill('SIGTERM');
    await eng.done;
    if (fixed) await sleep(1000);
  }
  throw new Error('the scratch engine did not start');
}
const standIns = (plan) => spawnSync('ps', ['-E', '-axo', 'pid=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).stdout.split('\n').filter((l) => l.includes('test/fake-claude.mjs') && l.includes(`FAKE_PLAN=${plan}`)).map((l) => Number(l.trim().split(/\s+/)[0]));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('D1-D6, D9, M6 on a scratch engine through HTTP and jo', { timeout: 900_000 }, async (t) => {
  const { dir, home, plan, alpha } = scratch();
  let port, ROOT, eng;
  const on = (x) => { ({ eng, port } = x); ROOT = `http://127.0.0.1:${port}`; };
  const P = (id) => `${ROOT}/p/${id}`;
  const until = async (what, fn, ms = 60_000) => { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch {} await sleep(150); } throw new Error(`timed out: ${what}`); };
  const payload = async (base) => (await fetch(`${base}/api/state`)).json();
  const state = async (id) => (await payload(P(id))).state;
  const logLines = () => { try { return fs.readFileSync(path.join(home, 'engine.log'), 'utf8').split('\n').filter(Boolean); } catch { return []; } };
  const post = async (base, name, args, { token, main, cid } = {}) => {
    const headers = { 'content-type': 'application/json', origin: ROOT, ...(token ? { authorization: `Bearer ${token}` } : {}), ...(main ? { 'x-jo-actor': 'main' } : {}) };
    const r = await fetch(`${base}/api/cmd`, { method: 'POST', headers, body: JSON.stringify({ name, args, ...(cid ? { cid } : {}) }) });
    return { status: r.status, body: await r.json() };
  };
  // The owner's own process: detached (a session and group of its own, as a terminal shell), so a test started in the
  // background of a shell that ended is not read as an agent (1.3.1 T6). Sent again only when the engine's sender
  // lookup ran out (its engine.log line says so), within a time budget.
  const ownerRun = (argv, env) => new Promise((ok) => {
    const c = spawn(process.execPath, argv, { detached: true, stdio: ['ignore', 'pipe', 'pipe'], env });
    let out = '', err = '';
    c.stdout.on('data', (d) => { out += d; });
    c.stderr.on('data', (d) => { err += d; });
    c.on('exit', (code) => ok({ status: code, stdout: out, stderr: err }));
  });
  const lateRetry = async (send) => {
    const end = Date.now() + 240_000;
    for (;;) {
      const n = logLines().length;
      const r = await send();
      const late = logLines().slice(n).some((l) => / refused: tokenless sender is not known within /.test(l));
      if (!late || Date.now() > end) return r;
      await sleep(2000);
    }
  };
  const ownerJo = (args, id = 'proja') => lateRetry(() => ownerRun([JO, ...args], cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_URL: P(id), PATH: process.env.PATH })));
  const ownerApi = (base, name, args, cid) => lateRetry(async () => {
    const js = 'const h=require("http");const r=h.request(process.argv[1],{method:"POST",headers:JSON.parse(process.argv[2]),agent:false},(s)=>{let d="";s.on("data",(c)=>d+=c);s.on("end",()=>{process.stdout.write(JSON.stringify({status:s.statusCode,text:d}))})});r.end(process.argv[3]);';
    const r = await ownerRun(['-e', js, `${base}/api/cmd`, JSON.stringify({ 'content-type': 'application/json', origin: ROOT }), JSON.stringify({ name, args, ...(cid ? { cid } : {}) })], { PATH: process.env.PATH });
    const j = JSON.parse(r.stdout);
    return { status: j.status, body: JSON.parse(j.text) };
  });
  const releasesOf = async (id) => JSON.stringify((await state(id)).releases);

  on(await engineOn(home, plan));
  try {
    await t.test('W1: /api/state carries releaseDrop: true on the root URL and /p/<id>/', async () => {
      for (const base of [ROOT, P('proja'), P('projb')]) assert.equal((await payload(base)).releaseDrop, true, base);
    });

    await t.test('D1: every token, the main orch and an agent-started tokenless process get the owner text; nothing changes', async () => {
      const before = await releasesOf('proja');
      const tokens = ['tok-po', 'tok-tm', 'tok-dev', 'tok-qa', 'tok-27', 'tok-rnd', 'tok-setup', 'tok-main'];
      for (const base of [ROOT, P('proja')]) {
        for (const token of tokens) assert.deepEqual(Object.values(await post(base, 'release.drop', { version: '1.1.0', why: 'x' }, { token })).map((x) => x.error ?? x), [400, T1], `${token} at ${base}`);
        assert.deepEqual(Object.values(await post(base, 'release.drop', { version: '1.1.0', why: 'x' }, { main: true })).map((x) => x.error ?? x), [400, T1], `x-jo-actor main at ${base}`);
      }
      // jo with each kind of key, as an agent runs it
      for (const token of ['tok-dev', 'tok-rnd', 'tok-main']) {
        const r = spawnSync(process.execPath, [JO, 'release', 'drop', '1.1.0', '--why', 'x'], { env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_URL: P('proja'), JO_TOKEN: token }), encoding: 'utf8', timeout: 30_000 });
        assert.deepEqual([r.status, r.stderr], [1, `${T1}\n`], token);
      }
      // tokenless, from a process started the way the engine starts a session (detached, niced 11 more): the same text
      // and its engine.log line; an engine with the agent mark off says so instead
      const end = Date.now() + 240_000;
      for (;;) {
        const n = logLines().length;
        const c = spawnSession(process.execPath, [JO, 'release', 'drop', '1.1.0', '--why', 'x'], { env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_URL: P('proja') }), detached: true, stdio: ['ignore', 'ignore', 'pipe'] });
        let err = '';
        c.stderr.on('data', (d) => { err += d; });
        const code = await new Promise((r) => c.on('exit', r));
        assert.deepEqual([code, err], [1, `${T1}\n`]);
        const line = await until('its refusal line', () => logLines().slice(n).find((l) => l.includes('release.drop 1.1.0 refused: tokenless sender is ')), 30_000).catch((e) => { throw new Error(`${e.message}: ${logLines().slice(n).join(' | ')}`); });
        if (line.endsWith('not known within 60 s') && Date.now() < end) continue;
        assert.ok(line.endsWith(`release.drop 1.1.0 refused: tokenless sender is ${MARK_OFF ? 'unmarked (agent mark off)' : 'agent'}`), line);
        break;
      }
      assert.equal(await releasesOf('proja'), before, 'state unchanged');
      assert.equal((await state('proja')).agents.find((a) => a.id === 'A27').status, 'waiting', 'nothing stopped');
    });

    await t.test('D1 with the agent mark off: the owner is refused too, the page is told', { skip: !MARK_OFF && 'the engine has the agent mark (normal priority)' }, async () => {
      const r = await ownerJo(['release', 'drop', '1.1.0', '--why', 'x']);
      assert.deepEqual([r.status, r.stderr], [1, `${T1}\n`]);
      assert.ok(logLines().some((l) => l.endsWith('release.drop 1.1.0 refused: tokenless sender is unmarked (agent mark off)')));
      assert.equal((await payload(P('proja'))).markOff, true);
    });

    await t.test('D2: each refusal by jo (exit 1) and the API (400), word for word; nothing changes', { skip: MARK_OFF }, async () => {
      const before = await releasesOf('projb');
      const cases = [
        [['release', 'drop', '--why', 'x'], { why: 'x' }, T2],
        [['release', 'drop', '1.9.0', '--why', 'x'], { version: '1.9.0', why: 'x' }, T3('1.9.0')],
        [['release', 'drop', '1.1', '--why', 'x'], { version: '1.1', why: 'x' }, T3('1.1')],
        [['release', 'drop', '1.1.0-beta', '--why', 'x'], { version: '1.1.0-beta', why: 'x' }, T3('1.1.0-beta')],
        [['release', 'drop', '1.0.3', '--why', 'x'], { version: '1.0.3', why: 'x' }, T4('1.0.3')],
        [['release', 'drop', 'v1.0.0', '--why', 'x'], { version: 'v1.0.0', why: 'x' }, T5('1.0.0')],
        [['release', 'drop', '1.1.0', '--why', 'x'], { version: '1.1.0', why: 'x' }, T6('1.1.0', hm('2026-12-28T18:04:00.000Z'))],
        [['release', 'drop', '1.2.0', '--why', ''], { version: '1.2.0', why: '' }, T7],
        [['release', 'drop', '1.2.0', '--why', '   '], { version: '1.2.0', why: '   ' }, T7],
        [['release', 'drop', '1.2.0', '--why', 'x'.repeat(501)], { version: '1.2.0', why: 'x'.repeat(501) }, T7],
        [['release', 'drop', '1.2.0'], { version: '1.2.0' }, T7],
      ];
      for (const [argv, args, text] of cases) {
        const j = await ownerJo(argv, 'projb');
        assert.deepEqual([j.status, j.stderr], [1, `${text}\n`], argv.join(' '));
        const a = await ownerApi(P('projb'), 'release.drop', args);
        assert.deepEqual([a.status, a.body.error], [400, text], JSON.stringify(args));
      }
      const six = await ownerApi(P('projb'), 'release.drop', { version: '1.1.0', why: 'x' });
      assert.equal(six.body.at, '2026-12-28T18:04:00.000Z', 'refusal 6 carries at');
      // --why with no value is refused by jo before sending
      const bare = spawnSync(process.execPath, [JO, 'release', 'drop', '1.2.0', '--why'], { env: cleanEnv({ ORCH_HOME: home, JO_PORT: '1', JO_URL: 'http://127.0.0.1:1/p/projb' }), encoding: 'utf8' });
      assert.deepEqual([bare.status, bare.stderr], [1, "--why needs a value (use --why '' to remove it)\n"]);
      const stage = await ownerJo(['release', 'stage', '1.2.0', 'dropped'], 'projb');
      assert.deepEqual([stage.status, stage.stderr], [1, `${STAGE_USE('1.2.0')}\n`]);
      assert.equal(await releasesOf('projb'), before, 'state unchanged');
      // a cid is applied once: the retry answers the same and drops nothing more
      const cid = `c-${Date.now().toString(36)}-drop`;
      const first = await ownerApi(P('projb'), 'release.drop', { version: '1.2.0', why: 'Moving to major 2.' }, cid);
      const again = await ownerApi(P('projb'), 'release.drop', { version: '1.2.0', why: 'Moving to major 2.' }, cid);
      assert.equal(first.status, 200, JSON.stringify(first.body));
      assert.deepEqual([again.status, again.body.duplicate, again.body.result.dropped], [200, true, '1.2.0']);
      const r = (await state('projb')).releases.find((x) => x.id === '1.2.0');
      assert.equal(r.thread.filter((m) => m.by === 'lead' && m.text.startsWith('You dropped 1.2.0')).length, 1);
      assert.equal(r.dropped.stage, 'queued');
    });

    await t.test('D3, D4, D9: a release in build with 2 running developers and one in the room with a form', { skip: MARK_OFF }, async () => {
      const git0 = gitFacts(alpha);
      const folder = treeHash(path.join(alpha, 'knowledge', 'releases', '1.0.1'));
      const start = await ownerJo(['start'], 'proja');
      assert.equal(start.status, 0, start.stderr);
      const devs = await until('two running developers', async () => { const s = await state('proja'); const d = s.agents.filter((a) => a.release === '1.0.1' && a.status === 'running' && a.pid && alive(a.pid)); return d.length === 2 && d; }, 120_000);
      const pids = devs.map((a) => a.pid);
      const n = logLines().length;
      const r = await ownerJo(['release', 'drop', 'v1.0.1', '--why', 'Moving to major 2.']);
      assert.equal(r.status, 0, r.stderr);
      const out = JSON.parse(r.stdout);
      assert.deepEqual([out.dropped, out.stage, out.withdrawn, out.talks], ['1.0.1', 'build', ['Q12'], 1]);
      assert.deepEqual([...out.stopped].sort(), ['A27', ...devs.map((a) => a.id)].sort());
      // 10 s after the drop no process has their pids
      await until('no process of theirs', () => pids.every((p) => !alive(p)), 10_000);
      const s = await state('proja');
      const r1 = s.releases.find((x) => x.id === '1.0.1');
      assert.equal(r1.stage, 'dropped');
      assert.deepEqual(r1.dropped, { at: r1.dropped.at, why: 'Moving to major 2.', stage: 'build' });
      for (const id of out.stopped) { const a = s.agents.find((x) => x.id === id); assert.deepEqual([a.status, a.stop_reason], ['stopped', 'dropped'], id); }
      // the talk closed with its line; the form is withdrawn and a later answer (from the outbox) is refused
      const leave = s.chat.find((m) => m.kind === 'leave' && m.agent === 'A27');
      assert.equal(`A27 left: ${leave.text}`, 'A27 left: 1.0.1 was dropped.');
      const q = s.questions.find((x) => x.id === 'Q12');
      assert.equal(q.status, 'withdrawn');
      const ans = await ownerApi(P('proja'), 'question.answer', { question: 'Q12', answers: { a: 'A' } }, `c-${Date.now().toString(36)}-q12`);
      assert.deepEqual([ans.status, ans.body.error], [400, WITHDRAWN(hm(q.withdrawn_at))]);
      // tasks, verdicts, ops and remarks keep their status
      assert.deepEqual(r1.tasks.map((x) => x.status), ['doing', 'doing', 'doing']);
      assert.equal(r1.ops[0].status, 'todo');
      assert.equal(r1.qaqc[0].status, 'running');
      assert.equal(r1.thread.find((m) => m.id === 'M5').status, 'open');
      // D9: the thread line (its task's file stays uncommitted) and the engine.log line; no Lead room line
      assert.equal(r1.thread.at(-1).text, LINE('1.0.1', r1.dropped.at, 'build', 'Moving to major 2.', 3, 1, 1, true));
      assert.ok(logLines().slice(n).some((l) => l.endsWith(` ${LOG('1.0.1', 'build', 3, 1, 1, 'proja')}`)), 'engine.log line');
      assert.ok(!s.chat.some((m) => m.from === 'lead' && /dropped/.test(m.text ?? '')), 'no Lead room line');
      // D4: nothing in git, the release folder as it was
      assert.deepEqual(gitFacts(alpha), git0);
      assert.equal(treeHash(path.join(alpha, 'knowledge', 'releases', '1.0.1')), folder);
      // the slot is free: the queued 1.1.0 starts planning while the project runs
      await until('1.1.0 planning', async () => (await state('proja')).releases.find((x) => x.id === '1.1.0').stage === 'planning');
      // D5 by real tokens and jo: retry, stage, late agent calls, a second drop
      const retry = await ownerJo(['agent', 'retry', devs[0].id]);
      assert.deepEqual([retry.status, retry.stderr], [1, `${RETRY('1.0.1')}\n`]);
      const stage = await ownerJo(['release', 'stage', '1.0.1', 'build']);
      assert.deepEqual([stage.status, stage.stderr], [1, `${STAGE_NO('1.0.1')}\n`]);
      for (const [token, name, args] of [['tok-po', 'release.update', { release: '1.0.1', doc: 'x.html' }], ['tok-tm', 'task.add', { release: '1.0.1', title: 't', blocker: 'b' }], ['tok-qa', 'qaqc.verdict', { release: '1.0.1', verdict: 'pass' }], ['tok-dev', 'ops.done', { release: '1.0.1', op: 'O1', text: 'x' }]]) {
        assert.deepEqual(Object.values(await post(P('proja'), name, args, { token })).map((x) => x.error ?? x), [400, LATE('1.0.1')], name);
      }
      const twice = await ownerJo(['release', 'drop', '1.0.1', '--why', 'again']);
      assert.deepEqual([twice.status, twice.stderr], [1, `${T6('1.0.1', hm(r1.dropped.at))}\n`]);
      // two more ticks: nothing of 1.0.1 starts
      const hb = (await state('proja')).engine.heartbeat_at;
      await until('two ticks', async () => { const h = (await state('proja')).engine.heartbeat_at; return h !== hb && Date.parse(h) - Date.parse(hb) >= 600; });
      assert.ok(!(await state('proja')).agents.some((a) => a.release === '1.0.1' && a.status !== 'stopped' && a.status !== 'done'));
    });

    await t.test('D4, D5: the record survives a restart; nothing of the dropped release runs after it', { skip: MARK_OFF }, async () => {
      const before = (await state('proja')).releases.find((x) => x.id === '1.0.1');
      const agentsBefore = (await state('proja')).agents.filter((a) => a.release === '1.0.1').map((a) => [a.id, a.status, a.runs]);
      eng.kill('SIGTERM');
      await eng.done;
      on(await engineOn(home, plan, port));
      const hb = (await state('proja')).engine.heartbeat_at;
      await until('three ticks', async () => Date.parse((await state('proja')).engine.heartbeat_at) - Date.parse(hb) >= 900);
      const s = await state('proja');
      assert.deepEqual(s.releases.find((x) => x.id === '1.0.1'), before, 'the record as it was');
      assert.deepEqual(s.agents.filter((a) => a.release === '1.0.1').map((a) => [a.id, a.status, a.runs]), agentsBefore, 'not adopted, not resumed, none new');
    });

    await t.test('M6: drop 1.1.0, drop 1.0.1, major 2, Start, a feature opens 2.0.0', { skip: MARK_OFF }, async () => {
      let r = await ownerJo(['release', 'drop', '1.1.0', '--why', 'Moving to major 2.'], 'projm6');
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(JSON.parse(r.stdout), { ...JSON.parse(r.stdout), dropped: '1.1.0', stage: 'queued', stopped: [], withdrawn: [], talks: 0 });
      let s = await state('projm6');
      assert.equal(s.releases.find((x) => x.id === '1.1.0').stage, 'dropped');
      assert.equal(s.agents.length, 1, 'paused: nothing started');
      r = await ownerJo(['release', 'drop', '1.0.1', '--why', 'Moving to major 2.'], 'projm6');
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(JSON.parse(r.stdout).stopped, ['A5']);
      r = await ownerJo(['project', 'update', 'projm6', '--major', '2'], 'projm6');
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual([JSON.parse(r.stdout).major, JSON.parse(r.stdout).next], [2, '2.0.0']);
      s = await state('projm6');
      assert.equal(s.major, 2);
      assert.ok(s.chat.some((m) => m.from === 'lead' && /^You moved Alpha M6 to major 2 at \d\d:\d\d\. The next release is 2\.0\.0\.$/.test(m.text)));
      assert.equal((await ownerJo(['start'], 'projm6')).status, 0);
      assert.equal((await ownerJo(['chat', 'the 2.0 brief'], 'projm6')).status, 0);
      const v2 = await until('2.0.0 opened by the feature', async () => (await state('projm6')).releases.find((x) => x.id === '2.0.0'), 120_000);
      assert.equal(v2.title, 'The 2.0 brief');
      s = await state('projm6');
      assert.ok(s.agents.some((a) => a.role === 'product-owner' && a.job === 'feature'));
      assert.equal(s.agents.find((a) => a.id === 'A5').status, 'stopped', 'never resumed after Start');
      assert.equal(s.agents.find((a) => a.id === 'A5').runs, 1);
    });

    await t.test('M6, the other order: dropping 1.0.1 first while running starts the queued 1.1.0 at once', { skip: MARK_OFF }, async () => {
      assert.equal((await ownerJo(['start'], 'projm6b')).status, 0);
      const r = await ownerJo(['release', 'drop', '1.0.1', '--why', 'Moving to major 2.'], 'projm6b');
      assert.equal(r.status, 0, r.stderr);
      await until('1.1.0 planning: why O1 says drop the queued one first', async () => { const s = await state('projm6b'); return s.releases.find((x) => x.id === '1.1.0').stage === 'planning' && s.agents.some((a) => a.release === '1.1.0' && a.job === 'plan'); });
      // dropping it now stops its product owner too
      const again = await ownerJo(['release', 'drop', '1.1.0', '--why', 'Moving to major 2.'], 'projm6b');
      assert.equal(again.status, 0, again.stderr);
      assert.equal(JSON.parse(again.stdout).stage, 'planning');
    });
  } finally {
    eng.kill('SIGTERM');
    await eng.done;
    await until('no stand-in outlives its engine', () => standIns(plan).length === 0, 30_000).catch(() => {});
    for (const pid of standIns(plan)) try { process.kill(pid, 'SIGKILL'); } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
