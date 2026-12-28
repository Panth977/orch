// The release lifecycle, driven step by step without processes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { apply } from '../lib/commands.mjs';
import { loadConfig } from '../lib/config.mjs';
import { claim, decide, finish, releasesMade, remarksDue, roadmapDoneAt, roadmapNudge } from '../lib/flow.mjs';
import { standing } from '../lib/doctor.mjs';
import { checkTree, newState, nextMajor, nextPatch, pathsOverlap } from '../lib/store.mjs';

const cfg = loadConfig({ maxAgents: 20, maxDevs: 3, qaqcMode: 'full' }); // the two-aspect cycle these cases follow (1.7.0: a project with no mode is Normal)
cfg.repo = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-flow-')); // not the real repository: its documents are not these tests'
let n = 0;
function start(state, job) {
  const a = { id: `A${++n}`, ...job, status: 'running', started_at: new Date().toISOString(), resumes: 0 };
  state.agents.push(a);
  claim(state, job, a);
  return a;
}
const as = (a) => ({ kind: 'agent', id: a.id, role: a.role });
const done = (state, a) => finish(state, a, { status: 'done', summary: 'ok' }, cfg);
const only = (jobs, role, job) => { const j = jobs.filter((x) => x.role === role && x.job === job); assert.ok(j.length, `expected ${role} ${job}, got ${JSON.stringify(jobs)}`); return j; };
const OWNER = { kind: 'owner' };
const lastChat = (s) => s.chat.at(-1).text;

function fresh() {
  const s = newState({ major: 5 });
  s.engine.paused = false;
  s.setup = { done: true }; // set up: the lead takes features and bugs (1.2.7 G1)
  return s;
}

test('versions: 5.0.0 first, a release raises N2, a patch raises N3', () => {
  const s = newState({ major: 5 });
  assert.equal(nextMajor(s), '5.0.0');
  s.releases.push({ id: '5.0.0' }, { id: '5.0.1' }, { id: '5.1.0' });
  assert.equal(nextMajor(s), '5.2.0');
  assert.equal(nextPatch(s, '5.0.1'), '5.0.2');
  assert.equal(nextPatch(s, '5.1.0'), '5.1.1');
});

test('paused, or no message from the owner yet: nothing starts', () => {
  assert.deepEqual(decide(newState({ major: 5 }), cfg), []);
  assert.deepEqual(decide(fresh(), cfg), []);
});

test('a whole release: intake, question, roadmap, plan, tasking with a remark, build, QAQC, knowledge, next', () => {
  const s = fresh();
  apply(s, 'chat.send', { text: 'Build me this product', attachments: ['/tmp/repo.zip'] }, OWNER);
  assert.equal(lastChat(s), 'Build me this product', 'no "Feature noted." message (1.3.0 L2)');
  assert.deepEqual(s.chat.at(-1).reactions.map((r) => [r.by, r.kind]), [['lead', 'thumbsup']], 'the lead took it (L1)');
  let [j] = only(decide(s, cfg), 'product-owner', 'intake');
  const po = start(s, j);
  // A question goes to the owner's chat through the lead; their reply resumes the product owner.
  // The owner gets one video and one form; a pick sends nothing, only the whole form does.
  const form = { title: 'Two decisions', questions: [{ id: 'android', q: 'Android first?', options: ['yes', 'no'], recommended: 0 }, { id: 'play', q: 'Play Store?', options: ['later', 'now'] }] };
  assert.throws(() => apply(s, 'ask', { title: 'x', form }, as(po)), /video is required/);
  assert.throws(() => apply(s, 'ask', { title: 'x', video: 'v.html', form: { questions: [{ id: 'a', q: 'x'.repeat(200), options: ['a', 'b'] }] } }, as(po)), /160/);
  assert.throws(() => apply(s, 'ask', { title: 'x', video: 'v.html', form: { questions: [{ id: 'a', q: 'ok?', options: ['only one'] }] } }, as(po)), /2 to 5/);
  const q = apply(s, 'ask', { form, video: 'q.html' }, as(po));
  assert.equal(s.chat.at(-1).question, q.id);
  assert.match(s.chat.at(-1).text, /^Two decisions$/);
  finish(s, po, { status: 'waiting', summary: 'asked', question_id: q.id }, cfg);
  assert.deepEqual(decide(s, cfg), []);
  assert.throws(() => apply(s, 'chat.send', { text: 'yes', question: q.id }, OWNER), /answer the form/);
  assert.throws(() => apply(s, 'question.answer', { question: q.id, answers: { android: 'yes' } }, OWNER), /every decision first: play/);
  assert.throws(() => apply(s, 'question.answer', { question: q.id, answers: { android: 'yes', play: 'later' } }, as(po)), /only the owner/);
  apply(s, 'question.answer', { question: q.id, answers: { android: 'yes', play: 'my own: in 5.3.0' }, note: 'keep it small' }, OWNER);
  assert.match(s.questions.find((x) => x.id === q.id).answer, /Play Store\?\n  -> my own: in 5\.3\.0[\s\S]*keep it small/);
  assert.deepEqual(decide(s, cfg), [{ resume: po.id, urgent: true }]);
  po.status = 'running';
  // Finishing without a roadmap sends it back.
  done(s, po);
  assert.equal(po.status, 'resume');
  po.status = 'running';
  apply(s, 'roadmap.set', { n: 3 }, as(po));
  assert.equal(lastChat(s), 'We expect the roadmap of 3 releases.');
  apply(s, 'release.start', { title: 'Core', goal: 'boots' }, as(po));
  assert.match(s.releases[0].thread.at(-1).text, /Release 5\.0\.0 started: Core \(1 of 3\)/); // the release thread only (1.7.0 N4)
  assert.equal(lastChat(s), 'We expect the roadmap of 3 releases.', 'nothing in the Lead room');
  done(s, po);
  assert.equal(po.status, 'done');

  [j] = only(decide(s, cfg), 'product-owner', 'plan');
  const r = s.releases[0];
  assert.equal(r.id, '5.0.0');
  assert.equal(r.stage, 'planning');
  const plan = start(s, j);
  done(s, plan);
  assert.equal(plan.status, 'resume'); // no document yet
  apply(s, 'release.update', { doc: 'knowledge/releases/5.0.0/index.html' }, as(plan));
  plan.status = 'running';
  done(s, plan);
  assert.equal(r.stage, 'tasking');

  // The task manager asks the product owner and waits.
  [j] = only(decide(s, cfg), 'task-manager', 'tasking');
  const tm = start(s, j);
  const rm = apply(s, 'remark', { to: 'product-owner', text: 'Which shells?' }, as(tm));
  finish(s, tm, { status: 'waiting', summary: 'asked PO' }, cfg);
  assert.deepEqual(tm.waiting_on, [rm.id]);
  [j] = only(decide(s, cfg), 'product-owner', 'remarks');
  const po2 = start(s, j);
  assert.throws(() => apply(s, 'remark.resolve', { id: rm.id, text: 'x' }, { kind: 'agent', id: 'A0', role: 'developer' }), /is for product-owner/);
  apply(s, 'remark.resolve', { id: rm.id, text: 'Android and macOS' }, as(po2));
  done(s, po2);
  assert.deepEqual(decide(s, cfg), [{ resume: tm.id }]);
  assert.match(tm.next_prompt, /Android and macOS/);
  tm.status = 'running';
  apply(s, 'task.add', { title: 'Core', paths: 'core/' }, as(tm));
  apply(s, 'task.add', { title: 'Net', paths: 'core/net/' }, as(tm)); // overlaps Core
  apply(s, 'task.add', { title: 'Shell', paths: 'shell/' }, as(tm));
  apply(s, 'task.add', { title: 'Hello', deps: 'T1,T3', paths: 'apps/' }, as(tm));
  assert.throws(() => apply(s, 'task.add', { title: 'x', deps: 'T9' }, as(tm)), /unknown/);
  done(s, tm);
  assert.equal(tm.status, 'resume'); // no QAQC plan yet
  apply(s, 'qaqc.plan', { aspects: [{ id: 'behaviour', title: 'Behaviour', why: 'every row' }, { id: 'security', title: 'Security', why: 'who may run what' }] }, as(tm));
  tm.status = 'running';
  done(s, tm);
  assert.equal(tm.status, 'resume'); // no release operations yet
  assert.match(tm.next_prompt, /jo ops plan/);
  assert.throws(() => apply(s, 'ops.plan', { ops: [{ title: 'Update the cloud' }] }, as(tm)), /what/);
  apply(s, 'ops.plan', { ops: [{ title: 'Update the cloud', what: 'gcloud run deploy app-cloud', verify: '/health shows 5.0.0' }] }, as(tm));
  tm.status = 'running';
  done(s, tm);
  assert.equal(r.stage, 'build');

  // Developers: T1 and T3 at once; T2 waits for T1's folder; T4 for T1 and T3.
  let devs = only(decide(s, cfg), 'developer', 'build');
  assert.deepEqual(devs.map((d) => d.task), ['T1', 'T3']);
  const [d1, d3] = devs.map((d) => start(s, d));
  // A decision goes to the task manager; settling it gives the product owner a lesson.
  const dec = apply(s, 'thread.post', { kind: 'decision', text: 'CBOR, not JSON' }, as(d1));
  assert.equal(dec.to, 'task-manager');
  done(s, d1);
  // While building, remarks are batched: nobody waits on a decision, so the task manager comes after remarkBatchMin.
  assert.ok(!decide(s, cfg).some((x) => x.role === 'task-manager'));
  const jobs = decide(s, cfg, Date.now() + cfg.remarkBatchMin * 60_000);
  only(jobs, 'task-manager', 'remarks');
  assert.deepEqual(only(jobs, 'developer', 'build').map((d) => d.task), ['T2']);
  const tm2 = start(s, jobs.find((x) => x.role === 'task-manager'));
  apply(s, 'remark.resolve', { id: dec.id, text: 'Accepted' }, as(tm2));
  done(s, tm2);
  const lesson = r.thread.at(-1);
  assert.equal(lesson.kind, 'lesson');
  assert.equal(lesson.to, 'product-owner');
  // T2's developer rejects it; the task manager reworks it; it is built again.
  const d2 = start(s, jobs.find((x) => x.task === 'T2'));
  apply(s, 'task.reject', { why: 'needs the bridge first' }, as(d2));
  done(s, d2);
  assert.equal(r.tasks[1].status, 'rejected');
  done(s, d3);
  let next = decide(s, cfg);
  assert.ok(!next.some((x) => x.role === 'product-owner')); // the lesson waits for the end of the build
  const tm3 = start(s, only(next, 'task-manager', 'remarks')[0]);
  apply(s, 'task.update', { id: 'T2', deps: 'T1', desc: 'after the bridge' }, as(tm3));
  apply(s, 'remark.resolve', { id: r.thread.find((m) => m.task === 'T2' && m.kind === 'remark').id, text: 'reworked' }, as(tm3));
  done(s, tm3);
  next = decide(s, cfg);
  const builds = only(next, 'developer', 'build').map((d) => d.task).sort();
  assert.deepEqual(builds, ['T2', 'T4']);
  for (const b of next.filter((x) => x.role === 'developer')) done(s, start(s, b));

  // QAQC: one agent per aspect; all pass -> knowledge -> achieved -> the lead asks what is next.
  let qj = decide(s, cfg);
  assert.equal(r.stage, 'qaqc');
  // the build is over: the lessons come now
  for (const p of only(decide(s, cfg), 'product-owner', 'remarks')) { const a = start(s, p); for (const m of r.thread.filter((x) => x.status === 'open' && x.to === 'product-owner')) apply(s, 'remark.resolve', { id: m.id, text: 'memory updated' }, as(a)); done(s, a); }
  assert.ok(!r.thread.some((m) => m.kind === 'lesson' && m.status === 'open')); // the build is over: the PO took the lesson
  const qa = only(qj, 'qaqc', 'qaqc');
  assert.equal(r.stage, 'qaqc');
  assert.deepEqual(qa.map((x) => x.aspect), ['behaviour', 'security']);
  assert.equal(r.git.build.status, 'due'); // the lead commits the build before QAQC starts
  const devBuild = s.agents.find((a) => a.role === 'developer' && a.job === 'build');
  assert.throws(() => apply(s, 'ops.done', { op: 'O1', text: 'deployed' }, as(devBuild)), /deploy job/); // never from a build task
  for (const x of qa) { const a = start(s, x); apply(s, 'qaqc.verdict', { verdict: 'pass', summary: 'fine', failures: [{ kind: 'cosmetic', sev: 'minor', title: `nit ${x.aspect}`, where: 'os-web/dock.css:41', proof: 'label 2 px low' }] }, as(a)); done(s, a); }
  // QAQC passed: a developer runs the release operations, then the product owner updates the knowledge
  [j] = only(decide(s, cfg), 'developer', 'deploy');
  assert.equal(r.stage, 'deploy');
  const dep = start(s, j);
  done(s, dep);
  assert.equal(dep.status, 'resume'); // O1 not run
  assert.equal(r.stage, 'deploy');
  apply(s, 'ops.done', { op: 'O1', text: 'deployed rev 42, /health says 5.0.0' }, as(dep));
  dep.status = 'running';
  done(s, dep);
  [j] = only(decide(s, cfg), 'product-owner', 'knowledge');
  assert.equal(r.stage, 'knowledge');
  const kn = start(s, j);
  finish(s, kn, { status: 'done', summary: 'Core boots on both.' }, cfg);
  assert.equal(r.stage, 'achieved');
  assert.match(r.thread.at(-1).text, /5\.0\.0 is achieved/); // the release thread (1.7.0 N4)
  assert.equal(r.git.ship.status, 'due'); // then tags and ships it
  [j] = only(decide(s, cfg), 'product-owner', 'next');
  const nx = start(s, j);
  done(s, nx);
  assert.equal(nx.status, 'resume'); // must decide something
  apply(s, 'release.start', { title: 'Apps' }, as(nx));
  nx.status = 'running';
  done(s, nx);
  only(decide(s, cfg), 'product-owner', 'plan');
  assert.equal(s.releases[1].id, '5.1.0');
});

function atQaqc(s, aspects = ['security', 'behaviour']) {
  apply(s, 'release.start', { title: 'Core' }, { kind: 'main' });
  const r = s.releases[0];
  r.stage = 'qaqc';
  r.stages.qaqc = { started_at: new Date().toISOString() };
  r.tasks = [{ id: 'T1', title: 't', deps: [], paths: [], status: 'done', attempts: 1 }];
  r.qaqcPlan = aspects.map((id) => ({ id, title: id, why: '' }));
  r.ops = [{ id: 'O1', title: 'Update the cloud', what: 'deploy', verify: '', status: 'todo', note: null }];
  s.roadmap.set_at = new Date().toISOString();
  return r;
}

test('a QAQC failure opens patch 5.0.1, which runs the same cycle', () => {
  const s = fresh();
  const r = atQaqc(s);
  const qa = only(decide(s, cfg), 'qaqc', 'qaqc').map((x) => start(s, x));
  assert.throws(() => apply(s, 'qaqc.verdict', { verdict: 'fail' }, as(qa[1])), /a fail needs at least one real failure/);
  apply(s, 'qaqc.verdict', { verdict: 'fail', summary: 'slow', failures: [{ kind: 'broken', sev: 'major', title: 'Cold start 2 s', where: 'core/src/registry.rs:57', proof: 'am start -W: 2010 ms p50, budget 1000 ms' }] }, as(qa[1]));
  apply(s, 'qaqc.verdict', { verdict: 'pass' }, as(qa[0]));
  qa.forEach((a) => done(s, a));
  const [j] = only(decide(s, cfg), 'product-owner', 'plan');
  assert.equal(r.stage, 'patched');
  const p = s.releases.find((x) => x.id === '5.0.1');
  assert.equal(p.parent, '5.0.0');
  assert.equal(p.stage, 'planning');
  assert.equal(p.failures[0].title, 'Cold start 2 s');
  assert.equal(j.release, '5.0.1');
  assert.deepEqual(p.carried_ops.map((o) => o.id), ['O1']); // never ran: the patch plans it again
  assert.match(r.thread.map((m) => m.text).join('\n'), /needs a patch .*Opened 5\.0\.1/); // the release thread (1.7.0 N4)
  // a real failure that opened the patch teaches the developers, once (1.5.0 G7)
  assert.equal(r.lessonsDue.length, 1);
  const [l] = only(decide(s, cfg), 'developer', 'lessons');
  const la = start(s, l);
  assert.deepEqual(la.lessons, r.lessonsDue);
  assert.ok(!decide(s, cfg).some((x) => x.job === 'lessons'), 'one lessons job at a time');
  done(s, la);
  assert.deepEqual(r.lessonsDue, []);
  assert.ok(!decide(s, cfg).some((x) => x.job === 'lessons'));
});

test('withdrawn questions resume the agent that asked them', () => {
  const s = fresh();
  apply(s, 'chat.send', { text: 'build it' }, OWNER);
  const [j] = only(decide(s, cfg), 'product-owner', 'intake');
  const po = start(s, j);
  const q = apply(s, 'ask', { form: { title: 't', questions: [{ id: 'a', q: 'a?', options: ['x', 'y'] }] }, video: 'v.html' }, as(po));
  finish(s, po, { status: 'waiting', summary: 'asked', question_id: q.id }, cfg);
  assert.throws(() => apply(s, 'question.withdraw', { ids: q.id }, as(po)), /main orch/);
  apply(s, 'question.withdraw', { ids: q.id, why: 'ask as one form', prompt: 'Ask again as one form.' }, { kind: 'main' });
  assert.equal(s.questions[0].status, 'withdrawn');
  assert.equal(po.status, 'resume');
  assert.equal(po.next_prompt, 'Ask again as one form.');
});

// 5.0.0 stood still for two hours on both of these (2026-12-17).
function building(s, tasks) {
  const r = { id: '5.0.0', title: 't', kind: 'major', stage: 'build', stages: { build: {} }, thread: [], qaqcPlan: [{ id: 'x', title: 'x' }], qaqc: [], updated_at: new Date().toISOString(), tasks: tasks.map((t) => ({ status: 'todo', attempts: 0, deps: [], paths: [t.id], ...t })) };
  s.releases.push(r);
  return r;
}

test('an agent that names a remark as its question is resumed by the answer, also one that came before it stopped', () => {
  for (const early of [true, false]) {
    const s = fresh();
    building(s, [{ id: 'T1', status: 'doing' }]);
    const tm = start(s, { role: 'task-manager', job: 'remarks', release: '5.0.0' });
    const m = apply(s, 'remark', { to: 'product-owner', text: 'which?' }, as(tm));
    const answer = () => apply(s, 'remark.resolve', { id: m.id, text: 'the first' }, { kind: 'agent', id: 'A0', role: 'product-owner' });
    if (early) answer();
    finish(s, tm, { status: 'waiting', summary: 'asked', question_id: m.id }, cfg);
    if (!early) { decide(s, cfg); assert.equal(tm.status, 'waiting'); answer(); }
    decide(s, cfg);
    assert.equal(tm.status, 'resume');
    assert.match(tm.next_prompt, /the first/);
  }
  // A state written before the fix: the remark id sits in `question`.
  const s = fresh();
  const r = building(s, [{ id: 'T1', status: 'doing' }]);
  r.thread.push({ id: 'M40', to: 'product-owner', status: 'resolved', text: 'which?', resolution: 'the first' });
  s.agents.push({ id: 'A24', role: 'task-manager', job: 'remarks', release: '5.0.0', status: 'waiting', question: 'M40', ended_at: new Date(Date.now() - 3_600_000).toISOString() });
  s.engine.started_at = new Date().toISOString();
  assert.match(standing(s)[0].text, /A24 .* M40/);
  decide(s, cfg);
  assert.equal(s.agents.at(-1).status, 'resume');
});

test('a wait on remarks that a running agent works on is not stuck; with nobody on them it is', () => {
  const s = fresh();
  const r = building(s, [{ id: 'T1', status: 'doing' }]);
  r.thread.push({ id: 'M6', to: 'product-owner', status: 'resolved', text: 'a?', resolution: 'b' }, { id: 'M12', to: 'developer', status: 'open', text: 'build the rest' });
  s.agents.push({ id: 'A11', role: 'task-manager', job: 'remarks', release: '5.0.0', status: 'waiting', waiting_on: ['M6', 'M12'], ended_at: new Date(Date.now() - 3_600_000).toISOString() });
  s.agents.push({ id: 'A13', role: 'developer', job: 'remarks', release: '5.0.0', status: 'running', started_at: new Date().toISOString() });
  assert.deepEqual(standing(s), []);
  s.agents.at(-1).status = 'done';
  assert.match(standing(s)[0].text, /A11 .* M12/);
});

test('a built task that waits for the owner does not hold up the tasks after it, except on the same files', () => {
  const s = fresh();
  const r = building(s, [{ id: 'T9', paths: ['cloud'] }, { id: 'T12', deps: ['T9'], paths: ['core'] }, { id: 'T11', deps: ['T9'], paths: ['cloud/deploy'] }]);
  const dev = start(s, only(decide(s, cfg), 'developer', 'build')[0]);
  const q = apply(s, 'ask', { form: { title: 't', questions: [{ id: 'a', q: 'a?', options: ['x', 'y'] }] }, video: 'v.html' }, as(dev));
  finish(s, dev, { status: 'waiting', summary: 'asked', question_id: q.id }, cfg);
  assert.deepEqual(decide(s, cfg), [], 'nothing reported as built yet');
  apply(s, 'task.remark', { text: 'Built: the cloud' }, as(dev));
  assert.deepEqual(decide(s, cfg).map((j) => j.task), ['T12']);
  assert.equal(r.stage, 'build');
  assert.deepEqual(standing(s), []); // The owner has a question: not a fault
});

test('a failure without where and proof is rejected', () => {
  const s = fresh();
  atQaqc(s, ['product']);
  const [a] = only(decide(s, cfg), 'qaqc', 'qaqc').map((x) => start(s, x));
  assert.throws(() => apply(s, 'qaqc.verdict', { verdict: 'fail', failures: [{ kind: 'broken', sev: 'major', title: 'slow' }] }, as(a)), /where/);
  assert.throws(() => apply(s, 'qaqc.verdict', { verdict: 'fail', failures: [{ kind: 'broken', sev: 'major', title: 'slow', where: 'a.rs:1' }] }, as(a)), /proof/);
});

test("The owner's bug goes to QAQC; confirmed, it becomes a patch of the achieved release", () => {
  const s = fresh();
  const r = atQaqc(s, ['product']);
  r.stage = 'achieved';
  r.stages.achieved = { started_at: new Date().toISOString() };
  r.next_asked = true;
  apply(s, 'chat.send', { text: 'the dock flickers', kind: 'bug' }, OWNER);
  assert.equal(lastChat(s), 'the dock flickers', 'no "Bug noted." message (1.3.0 L2)');
  assert.equal(s.chat.at(-1).reactions[0].kind, 'thumbsup');
  const [j] = only(decide(s, cfg), 'qaqc', 'bug');
  const a = start(s, j);
  assert.throws(() => apply(s, 'chat.send', { text: 'x' }, as(a)), /jo room say/);
  apply(s, 'bug.confirm', { failures: [{ kind: 'broken', sev: 'major', title: 'Dock flickers on scroll', where: 'Home > Dock', proof: 'frames 12-14 blank' }] }, as(a));
  done(s, a);
  only(decide(s, cfg), 'product-owner', 'plan');
  assert.equal(s.releases.at(-1).id, '5.0.1');
});

// The item lib/lead.mjs writes when the owner approves an R&D message (1.2.0 I3, r-d-messages.html R4).
const rndItem = (s, id, kind, from = 'rnd') => {
  const m = { id, at: new Date().toISOString(), from, kind, text: `an R&D ${kind}`, attachments: [], via: { project: 'projb', id: 'RM1' }, approvedBy: 'owner', status: 'new' };
  s.chat.push(m);
  return m;
};

test('an approved R&D feature goes to the product owner like an owner feature (1.2.0 R4)', () => {
  const s = fresh();
  const s0 = fresh(); // no roadmap yet: intake, as for the owner
  rndItem(s0, 'C899', 'feature');
  assert.equal(only(decide(s0, cfg), 'product-owner', 'intake')[0].chat, 'C899');
  s.roadmap.set_at = new Date().toISOString();
  rndItem(s, 'C900', 'feature');
  const [j] = only(decide(s, cfg), 'product-owner', 'feature');
  assert.equal(j.chat, 'C900');
  const a = start(s, j);
  assert.equal(s.chat.find((m) => m.id === 'C900').status, 'working');
  done(s, a);
  assert.equal(s.chat.find((m) => m.id === 'C900').status, 'done');
});

test('an approved R&D bug goes to QAQC on the last achieved release; with nothing built it is product input (1.2.0 R4)', () => {
  const s0 = fresh();
  const m0 = rndItem(s0, 'C901', 'bug');
  const [p] = only(decide(s0, cfg), 'product-owner', 'intake');
  assert.equal(p.chat, 'C901');
  assert.equal(m0.kind, 'feature');
  const s = fresh();
  const r = atQaqc(s, ['product']);
  r.stage = 'achieved';
  r.stages.achieved = { started_at: new Date().toISOString() };
  r.next_asked = true;
  rndItem(s, 'C902', 'bug');
  const [j] = only(decide(s, cfg), 'qaqc', 'bug');
  assert.deepEqual([j.chat, j.release], ['C902', r.id]);
});

test('a new chat item from an agent is never routed to a persona (1.2.0 R4)', () => {
  const s = fresh();
  rndItem(s, 'C903', 'feature', 'agent');
  rndItem(s, 'C904', 'bug', 'lead');
  assert.equal(decide(s, cfg).filter((x) => x.chat).length, 0);
});

test('the product owner says done: the engine stops and the lead tells the owner', () => {
  const s = fresh();
  const r = atQaqc(s, ['product']);
  r.stage = 'achieved';
  r.stages.achieved = { started_at: new Date().toISOString() };
  const [j] = only(decide(s, cfg), 'product-owner', 'next');
  const a = start(s, j);
  apply(s, 'engine.done', { why: 'all 1 releases are achieved' }, as(a));
  done(s, a);
  assert.equal(a.status, 'done');
  assert.equal(s.engine.paused, true);
  assert.match(lastChat(s), /stopped/);
});

test('roles may only do their own commands', () => {
  const s = fresh();
  apply(s, 'release.start', { title: 'Core' }, { kind: 'main' });
  s.releases[0].stage = 'tasking';
  s.agents.push({ id: 'A1', role: 'developer', release: '5.0.0' });
  const dev = { kind: 'agent', id: 'A1', role: 'developer' };
  assert.throws(() => apply(s, 'task.add', { title: 'x' }, dev), /may not/);
  assert.throws(() => apply(s, 'roadmap.set', { n: 2 }, dev), /may not/);
  assert.throws(() => apply(s, 'remark', { to: 'developer', text: 'x' }, dev), /someone else/);
  assert.throws(() => apply(s, 'engine.start', {}, dev), /only the owner/);
});

test('task tree helpers', () => {
  assert.equal(pathsOverlap(['core/'], ['core/net']), true);
  assert.equal(pathsOverlap(['core/'], ['corex/']), false);
  assert.throws(() => checkTree([{ id: 'a', deps: ['b'] }, { id: 'b', deps: ['a'] }]), /cycle/);
});

test('a release that does not move wakes the main orch once', () => {
  const s = fresh();
  apply(s, 'release.start', { title: 'Core' }, { kind: 'main' });
  const r = s.releases[0];
  r.stage = 'build';
  r.updated_at = new Date(Date.now() - 7 * 3_600_000).toISOString();
  s.events = [];
  r.tasks = [{ id: 'T1', title: 't', deps: ['T2'], paths: [], status: 'todo', attempts: 0 }, { id: 'T2', title: 'u', deps: [], paths: [], status: 'failed', attempts: 3 }];
  decide(s, cfg);
  decide(s, cfg);
  assert.equal(s.escalations.filter((e) => e.status === 'open').length, 1);
});

test('scope freeze: a building release takes new work only as a blocker (3 at most); the rest waits for the next plan', () => {
  const s = fresh();
  const r = { id: '5.0.0', title: 'x', kind: 'major', parent: null, stage: 'build', stages: {}, doc: 'd', thread: [], tasks: [], qaqcPlan: [], qaqc: [], failures: [], notes: [], created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
  s.releases.push(r);
  r.tasks.push({ id: 'T1', title: 'a', desc: '', accept: '', deps: [], paths: ['a/'], status: 'doing', agent: null, attempts: 1, remark: null });
  const tm = { kind: 'agent', id: 'A1', role: 'task-manager' };
  s.agents.push({ id: 'A1', role: 'task-manager', release: '5.0.0', status: 'running' });
  assert.throws(() => apply(s, 'task.add', { title: 'nicer', paths: 'b/' }, tm), /scope is frozen/);
  for (let i = 0; i < 3; i++) apply(s, 'task.add', { title: `fix ${i}`, paths: `b${i}/`, blocker: `RT-${i} cannot ship` }, tm);
  assert.equal(r.tasks.filter((t) => t.added_in === 'build').length, 3);
  assert.throws(() => apply(s, 'task.add', { title: 'one more', paths: 'c/', blocker: 'RT-9' }, tm), /limit 3/);
  const l = apply(s, 'later.add', { release: '5.0.0', title: 'veil over a photo wallpaper', why: 'found by reading' }, { kind: 'agent', id: 'A2', role: 'product-owner' });
  assert.equal(l.id, 'L1');
  assert.match(r.thread.at(-1).text, /^Later \(next release\)/);
  assert.equal(r.thread.at(-1).status, undefined); // a note: it wakes nobody
  // The next release's plan hands it over, once.
  r.stage = 'achieved';
  s.releases.push({ ...r, id: '5.1.0', stage: 'planning', thread: [], tasks: [], later: [] });
  const po = { id: 'A3', role: 'product-owner', job: 'plan', release: '5.1.0', status: 'running' };
  s.agents.push(po);
  claim(s, { role: 'product-owner', job: 'plan', release: '5.1.0' }, po);
  assert.equal(l.taken, '5.1.0');
});

test('remark batching: a waiting agent or a rejected task wakes the persona at once; lessons wait for the build to end', () => {
  const s = fresh();
  const r = { id: '5.0.0', stage: 'build', thread: [], tasks: [{ id: 'T1', status: 'doing' }, { id: 'T2', status: 'todo' }] };
  const now = Date.now();
  r.thread.push({ id: 'M1', at: new Date(now).toISOString(), kind: 'decision', to: 'task-manager', status: 'open', task: 'T1' });
  r.thread.push({ id: 'M2', at: new Date(now - 3_600_000).toISOString(), kind: 'lesson', to: 'product-owner', status: 'open' });
  assert.equal(remarksDue(s, cfg, r, 'task-manager', now), false);
  assert.equal(remarksDue(s, cfg, r, 'product-owner', now), false); // an hour-old lesson still waits
  assert.equal(remarksDue(s, cfg, r, 'task-manager', now + cfg.remarkBatchMin * 60_000), true);
  s.agents.push({ id: 'A1', status: 'waiting', waiting_on: ['M1'] });
  assert.equal(remarksDue(s, cfg, r, 'task-manager', now), true);
  s.agents.length = 0;
  r.tasks[0].status = 'rejected';
  assert.equal(remarksDue(s, cfg, r, 'task-manager', now), true);
  r.tasks[0].status = 'done'; r.tasks[1].status = 'done';
  assert.equal(remarksDue(s, cfg, r, 'task-manager', now), true); // nothing left to build
  r.stage = 'qaqc';
  assert.equal(remarksDue(s, cfg, r, 'product-owner', now), true);
});

test("every agent keeps its own task list (jo todo); R&D's key keeps only its own", () => {
  const s = fresh();
  apply(s, 'release.start', { title: 'Core' }, { kind: 'main' });
  s.agents.push({ id: 'A1', role: 'developer', job: 'build', release: '5.0.0', status: 'running', token: 't1' });
  const a = s.agents[0];
  assert.throws(() => apply(s, 'todo.mark', { n: 1, status: 'done' }, as(a)), /no task list yet/);
  let out = apply(s, 'todo.set', { items: 'Read the task | Build the bridge | Write tests | Review against the document' }, as(a));
  assert.deepEqual(a.todo.map((t) => t.status), ['doing', 'todo', 'todo', 'todo']); // the first one starts
  out = apply(s, 'todo.mark', { n: 1, status: 'done' }, as(a));
  assert.deepEqual(a.todo.map((t) => t.status), ['done', 'doing', 'todo', 'todo']); // the next one starts by itself
  assert.equal(out.done, 1);
  apply(s, 'todo.mark', { n: 'tests', status: 'doing' }, as(a)); // by its words; one doing at a time
  assert.deepEqual(a.todo.map((t) => t.status), ['done', 'todo', 'doing', 'todo']);
  apply(s, 'todo.set', { items: ['Read the task', 'Build the bridge', 'Write tests', 'Fix the CBOR edge case', 'Review against the document'] }, as(a)); // a changed plan keeps what was ticked
  assert.deepEqual(a.todo.map((t) => t.status), ['done', 'todo', 'doing', 'todo', 'todo']);
  assert.throws(() => apply(s, 'todo.set', { items: Array.from({ length: 16 }, (_, i) => `s${i}`) }, as(a)), /at most 15/);
  assert.throws(() => apply(s, 'todo.mark', { n: 9, status: 'done' }, as(a)), /no item 9/);
  // R&D: its key keeps its own list and nothing else
  s.rnd.sessions.push({ id: 'R1', title: 'x', messages: [], status: 'running' });
  const rnd = { kind: 'rnd', id: 'R1' };
  apply(s, 'todo.set', { items: 'Read the flow | Answer' }, rnd);
  assert.equal(s.rnd.sessions[0].todo.length, 2);
  assert.throws(() => apply(s, 'thread.post', { release: '5.0.0', text: 'hi' }, rnd), /R&D changes nothing/);
  assert.throws(() => apply(s, 'rnd.send', { text: 'hi' }, rnd), /R&D changes nothing/);
});

// MGR-57 round 16: 5.0.0 waited 28 h on a line of tasks added "after you", and T11 waited for all to deploy + smoke.
test('no chains while building: a new or changed task waits only for an unfinished task on the same files; no finale task', () => {
  const s = fresh();
  const r = building(s, [{ id: 'T1', paths: ['app/core'], status: 'doing' }, { id: 'T2', paths: ['app/android'], status: 'done' }, { id: 'T3', paths: ['app/macos'] }]);
  r.tasks.forEach((t) => Object.assign(t, { title: t.id, desc: '', accept: '' }));
  s.agents.push({ id: 'A1', role: 'task-manager', release: '5.0.0', status: 'running' });
  const tm = { kind: 'agent', id: 'A1', role: 'task-manager' };
  assert.throws(() => apply(s, 'task.add', { title: 'gap', paths: 'app/shell-web', deps: 'T1', blocker: 'RT-1' }, tm), /share no files/);
  assert.throws(() => apply(s, 'task.add', { title: 'gap', deps: 'T1', blocker: 'RT-1' }, tm), /no --paths/);
  const a = apply(s, 'task.add', { title: 'core gap', paths: 'app/core/app-net', deps: 'T1', blocker: 'RT-1' }, tm); // same files: ok
  const b = apply(s, 'task.add', { title: 'after a done one', paths: 'app/x', deps: 'T2', blocker: 'RT-2' }, tm); // done: no wait at all
  assert.deepEqual([a.deps, b.deps], [['T1'], ['T2']]);
  assert.throws(() => apply(s, 'task.update', { id: 'T3', deps: 'T1' }, tm), /share no files/);
  apply(s, 'task.update', { id: 'T3', deps: 'T2' }, tm);
  // While tasking a plan may chain, but no task may wait for every other one.
  r.stage = 'tasking';
  r.tasks = r.tasks.slice(0, 3);
  apply(s, 'task.update', { id: 'T3', deps: 'T1' }, tm);
  assert.throws(() => apply(s, 'task.add', { title: 'Release deploy: publish and smoke the story', deps: 'T1,T2,T3' }, tm), /QAQC/);
});

test('a form the owner leaves for 20 min goes on with the recommended answers; they can still change them; --must-answer waits', () => {
  const s = fresh();
  apply(s, 'chat.send', { text: 'build it' }, OWNER);
  const [j] = only(decide(s, cfg), 'product-owner', 'intake');
  const po = start(s, j);
  const form = { title: 'Two', questions: [{ id: 'a', q: 'A?', options: ['x', 'y'], recommended: 0 }, { id: 'b', q: 'B?', options: ['p', 'q'], recommended: 'q' }] };
  const q = apply(s, 'ask', { form, video: 'v.html' }, as(po));
  assert.match(q.default, /20 min/);
  const must = apply(s, 'ask', { form, video: 'v.html', must_answer: 'deletes the old cloud' }, as(po));
  assert.match(must.default, /No default/);
  finish(s, po, { status: 'waiting', summary: 'asked', question_id: q.id }, cfg);
  const at = Date.parse(s.questions[0].at);
  decide(s, cfg, at + 19 * 60_000);
  assert.equal(s.questions[0].status, 'open');
  decide(s, cfg, at + 21 * 60_000);
  const Q = s.questions[0];
  assert.equal(Q.status, 'answered');
  assert.equal(Q.defaulted, true);
  assert.deepEqual(Q.answers, { a: 'x', b: 'q' });
  assert.equal(s.questions[1].status, 'open'); // --must-answer
  assert.match(s.chat.at(-1).text, /recommended answers/);
  assert.equal(po.status, 'resume');
  assert.match(po.next_prompt, /recommended answers/);
  // The owner answers later and changes one: the asker gets it (here as a remark: its run is not open in the room).
  po.status = 'done';
  s.releases.length || s.releases.push({ id: '5.0.0', stage: 'planning', thread: [], tasks: [] });
  Q.release = '5.0.0';
  const c = apply(s, 'question.answer', { question: Q.id, answers: { a: 'y', b: 'q' } }, OWNER);
  assert.equal(c.changed, 1);
  assert.deepEqual(Q.changed.diff, ['a']);
  assert.match(s.releases[0].thread.at(-1).text, /you went on with: x/);
  assert.throws(() => apply(s, 'question.answer', { question: Q.id, answers: { a: 'x', b: 'p' } }, OWNER), /answered/);
});

test('every page of a document has its own video: a page without one sends its writer back (The owner, MGR-57)', async () => {
  const { videoGap } = await import('../lib/flow.mjs');
  const dir = path.join(cfg.repo, 'knowledge/releases/9.0.0');
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
  const page = (body) => `<!doctype html><title>x</title><table></table><svg></svg>${body}`;
  fs.writeFileSync(path.join(dir, 'assets/index.html'), 'v');
  fs.writeFileSync(path.join(dir, 'index.html'), page('<iframe class="video" title="Video: all" src="assets/index.html"></iframe>'));
  fs.writeFileSync(path.join(dir, 'cloud.html'), page('<p>no video here</p>'));
  const gap = videoGap(cfg, 'knowledge/releases/9.0.0');
  assert.match(gap, /cloud\.html/);
  assert.doesNotMatch(gap, /index\.html,/);
  // the plan job is not done while a page has none
  const s = fresh();
  apply(s, 'release.start', { title: 'Nine' }, { kind: 'main' });
  const r = s.releases[0];
  r.doc = 'knowledge/releases/9.0.0/index.html';
  const po = start(s, { role: 'product-owner', job: 'plan', release: r.id });
  done(s, po);
  assert.notEqual(r.stage, 'tasking');
  assert.equal(po.status, 'resume');
  assert.match(po.next_prompt, /cloud\.html/);
  fs.writeFileSync(path.join(dir, 'cloud.html'), page('<iframe class="video" title="Video: cloud" src="assets/index.html"></iframe>'));
  assert.equal(videoGap(cfg, 'knowledge/releases/9.0.0'), null);
  // a frame whose video file is not there yet is no video
  fs.writeFileSync(path.join(dir, 'sync.html'), page('<iframe class="video" title="Video: sync" src="assets/sync.html"></iframe>'));
  assert.match(videoGap(cfg, 'knowledge/releases/9.0.0'), /sync\.html/);
});

test('a job sent back until it failed waits for the main orch instead of starting again every tick', () => {
  const s = fresh();
  apply(s, 'release.start', { title: 'Ten' }, { kind: 'main' });
  const r = s.releases[0];
  r.stage = 'knowledge';
  const po = start(s, { role: 'product-owner', job: 'knowledge', release: r.id });
  Object.assign(po, { status: 'failed', reopened: (cfg.maxResumes ?? 4) + 1 });
  s.escalations.push({ id: 'E1', key: `job:${po.id}`, status: 'open', text: 'x' });
  assert.ok(!decide(s, cfg).some((j) => j.job === 'knowledge'));
  s.escalations[0].status = 'closed'; // the main orch fixed it: try again
  assert.ok(decide(s, cfg).some((j) => j.job === 'knowledge'));
});

test('jo agent spawn: a one-off job for a persona, done only when its document has every video', () => {
  const s = fresh();
  apply(s, 'release.start', { title: 'Eleven' }, { kind: 'main' });
  const r = s.releases[0];
  const dir = path.join(cfg.repo, 'knowledge/releases/11.0.0');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'budgets.html'), '<title>b</title><p>numbers</p>');
  assert.throws(() => apply(s, 'agent.spawn', { role: 'product-owner', prompt: 'x' }, { kind: 'agent', id: 'A1', role: 'developer' }), /main orch or the owner/);
  const { spawn } = apply(s, 'agent.spawn', { role: 'product-owner', release: r.id, doc: 'knowledge/releases/11.0.0', prompt: 'Give every page its video.' }, { kind: 'main' });
  const job = decide(s, cfg).find((j) => j.spawn === spawn);
  assert.deepEqual([job.role, job.job], ['product-owner', 'fix']);
  const a = start(s, job);
  assert.equal(s.spawns[0].status, 'started');
  assert.ok(!decide(s, cfg).some((j) => j.spawn === spawn), 'not twice');
  done(s, a);
  assert.equal(a.status, 'resume');
  assert.match(a.next_prompt, /budgets\.html/);
  fs.writeFileSync(path.join(dir, 'x.html'), '<title>v</title><iframe class="video" title="Video: self" src="x.html"></iframe>');
  fs.writeFileSync(path.join(dir, 'budgets.html'), '<title>b</title><iframe class="video" title="Video: budgets" src="x.html"></iframe>');
  a.status = 'running';
  done(s, a);
  assert.equal(s.spawns[0].status, 'done');
});

// 1.2.7 G3, I1 (F150): while setup is open no owner or R&D chat item is routed and it stays new; once setup is done
// a bug before any release becomes product input and waits for a running intake like a feature does.
test('setup open routes nothing; a bug before any release waits for the running intake (1.2.7 G3, I1)', () => {
  const s = newState({ major: 5 });
  s.engine.paused = false; // no setup record: open
  s.chat.push({ id: 'C1', at: new Date().toISOString(), from: 'owner', kind: 'feature', text: 'Build me the product', status: 'new', attachments: [] },
    { id: 'C2', at: new Date().toISOString(), from: 'rnd', kind: 'bug', text: 'The splash is wrong', status: 'new', attachments: [] });
  s.seq.chat = 2;
  for (let i = 0; i < 3; i++) assert.deepEqual(decide(s, cfg).filter((j) => j.role === 'product-owner'), [], 'no intake while setup is open');
  assert.deepEqual(s.chat.map((m) => [m.id, m.kind, m.status]), [['C1', 'feature', 'new'], ['C2', 'bug', 'new']], 'both stay as they were');
  s.setup = { done: false, reopened_at: new Date().toISOString() };
  assert.deepEqual(decide(s, cfg).filter((j) => j.role === 'product-owner'), [], 'a reopened setup is open too');

  s.setup = { done: true };
  const jobs = decide(s, cfg).filter((j) => j.role === 'product-owner');
  assert.deepEqual(jobs.map((j) => [j.job, j.chat]), [['intake', 'C1']], 'one intake, for C1; C2 in the same tick waits');
  const a1 = start(s, jobs[0]);
  assert.equal(s.chat.find((m) => m.id === 'C2').kind, 'feature', 'C2 is product input');
  for (let i = 0; i < 3; i++) assert.deepEqual(decide(s, cfg).filter((j) => j.role === 'product-owner'), [], 'C2 waits while A1 runs');
  // The bug branch alone (F150): a bug that arrives while A1 runs never starts a second intake.
  s.chat.push({ id: 'C3', at: new Date().toISOString(), from: 'owner', kind: 'bug', text: 'Another one', status: 'new', attachments: [] });
  assert.deepEqual(decide(s, cfg).filter((j) => j.role === 'product-owner'), [], 'a bug before any release waits for A1');
  assert.equal(s.agents.filter((a) => a.job === 'intake' && a.status === 'running').length, 1);
  a1.status = 'done';
  s.chat.find((m) => m.id === 'C1').status = 'routed';
  const next = decide(s, cfg).filter((j) => j.role === 'product-owner');
  assert.deepEqual(next.map((j) => [j.job, j.chat]), [['intake', 'C2']], 'C2 is taken by the next intake once A1 ends');
});

test('chat.send refuses while setup is open; setup.done refuses a major that does not match a release (1.2.7 G1, M1, J1)', () => {
  const R1 = "Setup isn't done yet. Finish it in the Setup thread, then send this again.";
  const s = newState({ major: 0 });
  for (const kind of ['feature', 'bug']) assert.throws(() => apply(s, 'chat.send', { text: 'Build me the product', kind }, OWNER), (e) => e.message === R1 && e.exact === true);
  assert.equal(s.chat.length, 0, 'nothing stored');
  assert.deepEqual(apply(s, 'engine.start', {}, OWNER), { paused: false, note: "Setup isn't done yet: the Setup Agent runs first, the lead takes features once it is done." });
  s.releases.push({ id: '0.14.3', stage: 'achieved' }, { id: '0.14.4', stage: 'planning' });
  assert.throws(() => apply(s, 'setup.done', { major: 1, summary: 's' }, OWNER), (e) => e.message === "Major 1 does not match this project's major 0. Use --major 0.");
  assert.equal(s.setup, undefined, 'still open');
  assert.equal(s.major, 0);
  apply(s, 'setup.done', { major: 0, summary: 's' }, OWNER);
  assert.equal(s.setup.done, true);
  assert.deepEqual(apply(s, 'engine.start', {}, OWNER), { paused: false });
  assert.equal(apply(s, 'chat.send', { text: 'Build me the product' }, OWNER).status, 'new');
  const t = newState({ major: 1 });
  assert.equal(apply(t, 'setup.done', { major: 5 }, OWNER).major, 5, 'no releases: any major 0-999');
});

// ── 1.8.0 N1-N8: the roadmap nudge as a pure rule over the state ──
// A done project: 8 releases made (1.0.0 to 1.7.0, achieved), the product owner's jo engine done after them (the
// lead's Lead room line of kind stopped), the owner started the engine again, roadmap n 9: 1 planned.
function doneRoadmap({ n = 9, made = 8, note = 'the plan' } = {}) {
  const s = fresh();
  const t0 = Date.parse('2026-12-01T00:00:00Z');
  for (let i = 0; i < made; i++) {
    const at = new Date(t0 + i * 3_600_000).toISOString();
    s.releases.push({ id: `5.${i}.0`, title: `R${i}`, kind: 'major', stage: 'achieved', created_at: at, updated_at: at, stages: { achieved: { started_at: at, ended_at: null } }, thread: [], tasks: [], story: { text: 's' }, next_asked: true });
  }
  s.chat.push({ id: 'C1', at: new Date(t0 + 100 * 3_600_000).toISOString(), from: 'lead', text: 'The engine stopped: done', kind: 'stopped' });
  s.roadmap = { n, set_at: new Date(t0).toISOString(), note };
  return s;
}
const nudges = (s) => decide(s, cfg).filter((j) => j.role === 'product-owner' && j.job === 'next');

test('N2: all six conditions give one "what is next" job; each of a-f false gives none', () => {
  const s = doneRoadmap();
  assert.deepEqual(roadmapNudge(s), { n: 9, note: 'the plan', made: 8, planned: 1 });
  assert.deepEqual(nudges(s), [{ role: 'product-owner', job: 'next', release: '5.7.0', nudge: true }]);
  const off = {
    'a: never called done': (x) => { x.chat = []; },
    'a: a release started after done': (x) => { x.releases.push({ id: '5.8.0', kind: 'major', stage: 'achieved', created_at: '2026-12-30T00:00:00Z', stages: { achieved: { started_at: '2026-12-30T00:00:00Z' } }, thread: [], tasks: [], story: { text: 's' }, next_asked: true }); x.roadmap.n = 10; },
    'b: nothing planned': (x) => { x.roadmap.n = 8; },
    'c: same roadmap as the mark': (x) => { x.roadmapAsked = { n: 9, note: 'the plan', at: '2026-12-02T00:00:00Z' }; },
    'd: a release queued': (x) => { x.releases.push({ id: '5.7.1', kind: 'patch', parent: '5.7.0', stage: 'queued', created_at: '2026-12-29T00:00:00Z', stages: {}, thread: [], tasks: [] }); },
    'd: a release in build': (x) => { x.releases.push({ id: '5.7.1', kind: 'patch', parent: '5.7.0', stage: 'build', created_at: '2026-12-29T00:00:00Z', stages: {}, thread: [], tasks: [] }); },
    'e: a product owner job running': (x) => { x.agents.push({ id: 'A9', role: 'product-owner', job: 'feature', status: 'running' }); },
    'e: a product owner job to resume': (x) => { x.agents.push({ id: 'A9', role: 'product-owner', job: 'feature', status: 'resume' }); },
    'f: setup open': (x) => { x.setup = { done: false }; },
    'f: paused': (x) => { x.engine.paused = true; },
  };
  for (const [why, fn] of Object.entries(off)) {
    const x = doneRoadmap();
    fn(x);
    assert.equal(roadmapNudge(x), null, why);
    assert.equal(decide(x, cfg).filter((j) => j.nudge).length, 0, why);
  }
});

test('N1, N8: done is engine done with no release start after it; releases made skip patches and dropped ones', () => {
  const s = doneRoadmap();
  assert.equal(roadmapDoneAt(s), s.chat[0].at);
  s.releases.push({ id: '5.7.1', kind: 'patch', parent: '5.7.0', stage: 'achieved', created_at: '2026-12-29T00:00:00Z', stages: {}, thread: [], tasks: [] });
  assert.equal(roadmapDoneAt(s), s.chat[0].at, 'a patch is no jo release start');
  s.releases[7].stage = 'dropped';
  assert.equal(releasesMade(s), 7, 'patches and dropped releases are not made');
  // jo engine done stores the mark (N8) and stops: the same roadmap never asks again
  const t = doneRoadmap();
  apply(t, 'engine.done', { why: 'all done' }, { kind: 'agent', id: 'A1', role: 'product-owner' });
  assert.deepEqual([t.roadmapAsked.n, t.roadmapAsked.note], [9, 'the plan']);
  t.engine.paused = false; t.engine.stopped = null; // the owner's Start engine
  assert.equal(roadmapNudge(t), null);
});

test('N3, N4: once per change; what is a change and what is not', () => {
  const s = doneRoadmap();
  const [job] = nudges(s);
  const a = start(s, job);
  assert.deepEqual([s.roadmapAsked.n, s.roadmapAsked.note], [9, 'the plan'], 'the ask stores the mark (N8)');
  assert.deepEqual(a.nudge, { n: 9, made: 8, planned: 1, note: 'the plan' });
  assert.equal(nudges(s).length, 0, 'the ask is running (e)');
  done(s, a); // ended with nothing: answered, not sent back (N3)
  assert.equal(a.status, 'done');
  assert.equal(nudges(s).length, 0, 'never a second ask for the same roadmap');
  const set = (n, note) => apply(s, 'roadmap.set', { n, note }, { kind: 'agent', id: 'A2', role: 'product-owner' });
  set(9, 'the plan');
  assert.equal(nudges(s).length, 0, 'same n and note: not a change');
  set(8, 'the plan');
  assert.equal(nudges(s).length, 0, 'lowered so nothing is planned: b fails');
  set(10, 'the plan');
  assert.equal(nudges(s).length, 1, 'n raised past made: yes');
  start(s, nudges(s)[0]).status = 'done';
  set(10, 'a new note');
  assert.equal(nudges(s).length, 1, 'note changed with planned releases: yes');
  start(s, nudges(s)[0]).status = 'done';
  assert.equal(nudges(s).length, 0);
  // a drop opens a slot: the roadmap itself did not change
  s.releases[7].stage = 'dropped';
  assert.equal(nudges(s).length, 0, 'a drop opening a slot: no');
});

test('N4: a roadmap changed while a patch is open is asked once when it ends: the normal achieved ask stores the mark', () => {
  const s = doneRoadmap();
  s.roadmapAsked = { n: 9, note: 'the plan', at: '2026-12-02T00:00:00Z' };
  s.releases.push({ id: '5.7.1', kind: 'patch', parent: '5.7.0', title: 'Patch of 5.7.0', stage: 'knowledge', created_at: '2026-12-29T00:00:00Z', updated_at: '2026-12-29T00:00:00Z', stages: { knowledge: { started_at: '2026-12-29T00:00:00Z' } }, thread: [], tasks: [] });
  s.roadmap = { n: 10, set_at: '2026-12-29T01:00:00Z', note: 'the plan' };
  assert.equal(roadmapNudge(s), null, 'not now: a release is open (d)');
  Object.assign(s.releases[8], { stage: 'achieved', story: { text: 's' } });
  s.releases[8].stages.achieved = { started_at: '2026-12-29T02:00:00Z' };
  const jobs = nudges(s);
  assert.deepEqual(jobs, [{ role: 'product-owner', job: 'next', release: '5.7.1' }], 'one ask: the normal one');
  const a = start(s, jobs[0]);
  assert.equal(a.nudge, undefined);
  assert.deepEqual([s.roadmapAsked.n, s.roadmapAsked.note], [10, 'the plan'], 'the normal ask stores the mark too');
  a.status = 'done';
  assert.equal(nudges(s).length, 0, 'asked once');
});

test('N7: a state from before 1.8.0 (no mark) with planned releases asks once; with none planned never', () => {
  const s = doneRoadmap({ n: 9, made: 8 });
  assert.equal(s.roadmapAsked, undefined);
  assert.equal(nudges(s).length, 1);
  assert.equal(nudges(doneRoadmap({ n: 8, made: 8 })).length, 0);
  // the home scope has no roadmap
  const h = fresh();
  h.chat.push({ id: 'C1', at: '2026-12-01T00:00:00Z', from: 'lead', kind: 'stopped', text: 'x' });
  assert.equal(roadmapNudge(h), null);
});

test('prompts: the D12 developer line (I6), the story goes to the release thread (C4), the N5 lines of a nudge', async () => {
  const { jobPrompt } = await import('../lib/prompts.mjs');
  const pc = { ...cfg, owner: 'Owner', memoryDir: path.join(cfg.repo, 'memory') };
  const s = doneRoadmap();
  s.releases.push({ id: '5.8.0', title: 'Next', kind: 'major', stage: 'build', created_at: '2026-12-30T00:00:00Z', stages: {}, doc: 'knowledge/releases/5.8.0/index.html', thread: [], qaqcPlan: [], qaqc: [], failures: [],
    tasks: [{ id: 'T2', title: 'Nudge', desc: 'Build it.', accept: 'It works.', deps: [], paths: ['lib/flow.mjs'], status: 'doing', agent: 'A1', attempts: 1 }] });
  const dev = jobPrompt(s, pc, { id: 'A1', role: 'developer', job: 'build', release: '5.8.0', task: 'T2' });
  assert.ok(dev.includes('Need a check at normal priority (the whole npm test, an owner-only script) while your task is open and the release in build? Run jo owner-test run <script> in the background with a log and jo wait; it runs on a copy of the working tree. It is proof for you only: QAQC grades with its own runs.'), dev);
  const story = jobPrompt(s, pc, { id: 'A2', role: 'task-manager', job: 'story', release: '5.7.0' });
  assert.ok(story.includes('(the lead posts it to the release thread)'));
  assert.ok(!/posts it to (Owner|the owner)/.test(story), 'C4: never to the owner');
  const next = jobPrompt(s, pc, { id: 'A3', role: 'product-owner', job: 'next', release: '5.7.0', nudge: { n: 10, made: 9, planned: 1, note: 'the plan' } });
  assert.ok(next.includes('\n\nThe roadmap grew after you called it done: n 10, 9 releases made, 1 planned.\nRoadmap note: the plan\nStart the next release (jo release start), ask the owner, or call it done again (jo engine done).\n\n5.7.0 is achieved. The lead asks:'), next);
  assert.ok(!jobPrompt(s, pc, { id: 'A4', role: 'product-owner', job: 'next', release: '5.7.0' }).includes('The roadmap grew'), 'today\'s ask has no such line');
});
