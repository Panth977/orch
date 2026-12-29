// The release lifecycle as pure functions over the state, so the tests can
// drive it step by step. The lead's part (a script) lives here and in lead.mjs.
//
//   decide(state, cfg, now) -> jobs to start      (and moves stages that need no agent)
//   claim(state, job, agent)                      (what a job takes when it starts)
//   finish(state, agent, outcome, cfg)            (what an agent's end means)
//
// The owner -> lead chat ── feature ─▶ product owner: intake (questions, roadmap of N, asks for release 5.0.0)
//                   └─ bug ─────▶ QAQC: reproduce ─▶ patch release
// release: queued ─▶ planning (PO: release document) ─▶ tasking (task manager: tasks + QAQC plan)
//          ─▶ build (developer team) ─▶ qaqc (two agents: behaviour, security) ─▶ lead asks QAQC: ok?
//               ├─ real failures ─▶ patch release 5.N.(M+1), the same cycle again (its task manager plans the operations again)
//               └─ ok ─▶ deploy (a developer runs the task manager's operations: servers, builds) ─▶ knowledge (PO updates
//                        Product Knowledge) ─▶ achieved ─▶ task manager: the story video + the release document's "What happened"
//                        ─▶ PO: next release, a question, or done
// Build tasks never touch production (owner feedback): what a release changes there runs only once QAQC passed.
// Git (lib/git.mjs, the lead): build done -> commit the release's paths; achieved -> commit knowledge, tag v5.N.M, ship.
// Real QAQC failures that open a patch (and the real failures of an owner's bug QAQC confirms) -> developer: lessons
// (root cause with file:line, a lesson in the developer memory, or a remark when the task or the document was the cause).
// Remarks in a release thread go to their persona at once (task manager -> PO, developer -> task manager,
// then a lesson for the PO); whoever raised a blocking remark waits for it.
import * as lead from './lead.mjs';
import * as room from './room.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { event, fromOf, nextId, pathsOverlap, readyTasks, release, setStage, setupOpen } from './store.mjs';
import { hasVideo, pagesOf } from './mdfy.mjs';

export const IN_FLIGHT = ['planning', 'tasking', 'build', 'qaqc', 'deploy', 'knowledge'];
// The 9 kinds of a QAQC finding (1.5.0 G1, owner C95): only the first three block (fail an aspect, open a patch, start a
// lessons job); the others go to jo later. Unclear which kind = the real kind it would be. earlier: a patch's QAQC found
// a problem its parent has the same way, in code the patch did not change; it waits for the next release, so a patch
// is not followed by another patch for something it never touched (TSVG 2.1.1 to 2.1.4, another project 5.0.1 to 5.0.7: 4 in 5
// failures that blocked a patch were new finds, not fixes that failed).
export const KINDS = ['broken', 'data', 'security', 'cosmetic', 'tidiness', 'docs', 'target', 'repeat', 'earlier'];
export const REAL_KINDS = ['broken', 'data', 'security'];
/** Real or not, for every reader (the verdict check, the lead, jo show): the stored real field, else by kind; a failure
 *  stored before 1.5.0 has no kind and counts as real (G9). The page keeps the one allowed copy (web/app.js realFail). */
export const isReal = (f) => (typeof f?.real === 'boolean' ? f.real : f?.kind == null || REAL_KINDS.includes(f.kind));
// QAQC modes (1.7.0 M1): Quick (one developer, the test command, no QAQC, no deploy, no story or lessons), Normal
// (the team, one aspect: behaviour), Full (behaviour and security). Risk words make a release Full for good (M6).
export const MODES = ['quick', 'normal', 'full'];
export const MODE_WORD = { quick: 'Quick', normal: 'Normal', full: 'Full' };
export const RISKS = ['money', 'customer-data', 'logins', 'tokens', 'owner-check', 'file-routes'];
export const modeRank = (m) => MODES.indexOf(m);
/** The project's default mode: its qaqcMode setting (a project cfg or a project.json's settings), else normal. */
export const defaultMode = (p) => { const m = p?.qaqcMode ?? p?.settings?.qaqcMode; return MODES.includes(m) ? m : 'normal'; };
/** The one mode reader (interface "One mode reader"): the release's stored mode; a release still queued or in planning
 *  with none reads the project default (what planning's end gives it, M5); any other release with none was made before
 *  1.7.0 and reads Full (that is how it was graded, M8). The page keeps its own copy with the same rule. */
export function modeOf(r, project = null) {
  const m = r?.qaqcMode?.mode;
  if (MODES.includes(m)) return m;
  if (r && ['queued', 'planning'].includes(r.stage)) return defaultMode(project);
  return 'full';
}
/** The QAQC aspects of a mode (M9). */
export const aspectsOf = (mode) => (mode === 'quick' ? [] : mode === 'normal' ? ['behaviour'] : ['behaviour', 'security']);
export const isQuick = (r, project) => modeOf(r, project) === 'quick';
const LIVE = ['running', 'waiting', 'resume', 'queued'];
// Who may send a message the lead routes: the owner, and an R&D message the owner approved (1.2.0 R4).
const ROUTED_FROM = new Set(['owner', 'rnd']);

const running = (state) => state.agents.filter((a) => a.status === 'running');
const busy = (state, pred) => state.agents.some((a) => LIVE.includes(a.status) && pred(a));
const sameJob = (a, b) => ['role', 'job', 'release', 'task', 'aspect', 'chat', 'spawn'].every((k) => (a[k] ?? null) === (b[k] ?? null));

export function escalate(state, key, text, extra = {}) {
  if (state.escalations.some((e) => e.key === key && e.status === 'open')) return null;
  const e = { id: nextId(state, 'escalation', 'E'), key, at: new Date().toISOString(), text, status: 'open', ...extra };
  state.escalations.push(e);
  event(state, 'escalation', `Main orch woken: ${text}`, { release: extra.release ?? null });
  return e;
}

export const inFlight = (state) => state.releases.filter((r) => IN_FLIGHT.includes(r.stage));
const openRemarks = (r, pred = () => true) => r.thread.filter((m) => m.status === 'open' && pred(m));
// While a release builds, remarks are batched (every developer decision started its own task-manager run and
// then a product-owner run, 78 runs for 5.0.0). A persona is woken when someone waits on one of its remarks, a
// rejected task waits for rework, nothing is left to build, or the oldest remark is remarkBatchMin old. The lead's
// lessons for the product owner wait for the end of the build: they change no code.
export function remarksDue(state, cfg, r, to, now = Date.now()) {
  const mine = openRemarks(r, (m) => m.to === to && !(r.stage === 'build' && m.kind === 'lesson'));
  if (!mine.length) return false;
  if (r.stage !== 'build') return true;
  const ids = new Set(mine.map((m) => m.id));
  if (state.agents.some((a) => ['waiting', 'resume'].includes(a.status) && a.waiting_on?.some((x) => ids.has(x)))) return true;
  if (mine.some((m) => m.task && r.tasks.find((t) => t.id === m.task)?.status === 'rejected')) return true;
  if (!r.tasks.some((t) => t.status === 'todo' || t.status === 'doing')) return true;
  const oldest = Math.min(...mine.map((m) => Date.parse(m.at)));
  return now - oldest >= (cfg.remarkBatchMin ?? 30) * 60_000;
}
// The roadmap nudge (1.8.0 N1-N8, owner C250). A roadmap is done once its product owner ran jo engine done (the lead's
// Lead room line of kind stopped, kept since 1.0, so a state from before 1.8.0 reads the same) and no jo release start
// followed. Releases made count as the roadmap's "N of M" does (lib/lead.mjs startRelease): every release that is not a
// patch and not dropped. The mark state.roadmapAsked = { n, note, at } is the roadmap last asked about or last called
// done (claim() at every "what is next" job, commands engine.done); no mark = never asked (N7, nothing migrates).
export const releasesMade = (state) => state.releases.filter((r) => r.kind !== 'patch' && r.stage !== 'dropped').length;
export function roadmapDoneAt(state) {
  const at = (state.chat ?? []).findLast((m) => m.from === 'lead' && m.kind === 'stopped')?.at;
  if (!at) return null;
  return state.releases.some((r) => r.kind !== 'patch' && Date.parse(r.created_at) >= Date.parse(at)) ? null : at;
}
/** The N2 rule, pure: { n, note, made, planned } when all six hold, else null. a done (N1); b planned >= 1; c the roadmap
 *  (n, note) differs from the mark; d no release open (queued, in flight, a stopped Quick release is in build) and no
 *  patch queued; e no product owner job running, waiting, queued or to resume; f setup done and not paused. */
export function roadmapNudge(state) {
  const n = state.roadmap?.n;
  if (!Number.isInteger(n) || !roadmapDoneAt(state)) return null; // a; the home scope has no roadmap
  const made = releasesMade(state);
  if (n - made < 1) return null; // b
  const note = state.roadmap.note ?? null;
  const mark = state.roadmapAsked;
  if (mark && mark.n === n && (mark.note ?? null) === note) return null; // c
  if (state.releases.some((r) => r.stage === 'queued' || IN_FLIGHT.includes(r.stage))) return null; // d
  if (busy(state, (a) => a.role === 'product-owner')) return null; // e
  if (setupOpen(state) || state.engine.paused) return null; // f
  return { n, note, made, planned: n - made };
}
/** The roadmap as the mark keeps it. */
export const roadmapMark = (state, at = new Date().toISOString()) => ({ n: state.roadmap?.n ?? null, note: state.roadmap?.note ?? null, at });

const lastAchieved = (state) => [...state.releases].filter((r) => r.stage === 'achieved').sort((a, b) => Date.parse(b.stages.achieved.started_at) - Date.parse(a.stages.achieved.started_at))[0];

/** The flow calls this on every tick: open questions past the wait go on with their recommended answers. */
export function defaultAnswers(state, min = 20, now = Date.now()) {
  const done = [];
  for (const q of state.questions.filter((x) => x.status === 'open' && !x.must_answer && x.form?.length && x.form.every((f) => f.recommended != null))) {
    if (now - Date.parse(q.at) < min * 60_000) continue;
    const answers = Object.fromEntries(q.form.map((f) => [f.id, f.options[f.recommended]]));
    const at = new Date(now).toISOString();
    Object.assign(q, { status: 'answered', defaulted: true, answers, answered_at: at,
      answer: `The owner has not answered in ${min} min, so you go on with the recommended answers. They can still change them; you are told if they do.\n\n${q.form.map((f) => `- ${f.q}\n  -> ${answers[f.id]}`).join('\n')}` });
    const t = room.talkOf(state, q.agent);
    if (t) Object.assign(t, { asks_at: null, rung_at: null });
    lead.say(state, `No answer to ${q.id} in ${min} min: ${q.from === 'main' ? 'it' : lead.persona(q.from).toLowerCase()} goes on with the recommended answers. Change them on the form any time.`, { kind: 'ack', question: q.id });
    event(state, 'question', `${q.id} went on with the recommended answers after ${min} min`, { release: q.release });
    done.push(q.id);
  }
  return done;
}

export function decide(state, cfg, now = Date.now()) {
  const jobs = [];
  if (state.engine.paused) return jobs;
  defaultAnswers(state, cfg.defaultAnswerMin ?? 20, now); // before the waiting agents are looked at: they go on with them
  if (state.engine.rate_limited_until && Date.parse(state.engine.rate_limited_until) > now) return jobs;
  // A job sent back until it failed waits for the main orch (its escalation) instead of starting again every tick.
  const givenUp = (job) => state.agents.some((a) => sameJob(a, job) && a.status === 'failed' && (a.reopened ?? 0) > (cfg?.maxResumes ?? 4)
    && state.escalations.some((e) => e.key === `job:${a.id}` && e.status === 'open'));
  const want = (job) => { if (!busy(state, (a) => sameJob(a, job)) && !jobs.some((j) => sameJob(j, job)) && !givenUp(job)) jobs.push(job); };

  // 0. Agents to bring back: the owner wrote or answered (first, past the limits: they are there now), resolved remarks.
  for (const a of state.agents.filter((x) => ['waiting', 'resume'].includes(x.status) && room.hasNews(state, x.id))) {
    const news = room.take(state, a.id);
    Object.assign(a, { status: 'resume', question: null, talk: null, waiting_on: null, urgent: true, next_prompt: a.status === 'resume' && a.next_prompt ? `${a.next_prompt}\n\n${news}` : `${news}\n\nThen carry on with your job.` });
  }
  for (const a of state.agents.filter((x) => x.status === 'waiting')) {
    if (a.talk && !a.question && !a.waiting_on?.length && room.talkOf(state, a.id)) continue; // in the main room: The owner's turn
    // An agent can name a remark (M40) as its question; waiting on it as the owner's question would never end.
    if (a.question && !state.questions.some((q) => q.id === a.question)) {
      const m = a.release && release(state, a.release)?.thread.find((x) => x.id === a.question);
      Object.assign(a, { question: null, waiting_on: m ? [m.id] : [] });
    }
    if (a.question) {
      const q = state.questions.find((x) => x.id === a.question);
      if (q?.status === 'answered') Object.assign(a, { status: 'resume', question: null, next_prompt: `The owner answered your question ${q.id} ("${q.text}"):\n\n${q.answer}\n\nCarry on with your job.` });
    } else if (!a.waiting_on?.length) {
      Object.assign(a, { status: 'resume', next_prompt: 'Nothing you could wait for is open. Carry on with your job.' });
    } else {
      const r = release(state, a.release);
      const ms = a.waiting_on.map((id) => r.thread.find((m) => m.id === id));
      if (ms.every((m) => m.status === 'resolved')) {
        Object.assign(a, { status: 'resume', waiting_on: null, next_prompt: `Your remarks were answered:\n\n${ms.map((m) => `- ${m.id} "${m.text}"\n  -> ${m.resolution}`).join('\n')}\n\nCarry on with your job.` });
      }
    }
  }
  for (const a of state.agents.filter((x) => x.status === 'resume')) jobs.push({ resume: a.id, ...(a.urgent ? { urgent: true } : {}) });

  // 1. The owner's messages: a feature to the product owner, a bug to QAQC. An R&D message the owner
  // approved (from rnd, 1.2.0 R4) is routed the same way; a message from an agent never is. While setup is open none
  // is routed: it stays new and goes once setup is done (1.2.7 G3; chat.send refuses new ones, this holds for what
  // was stored before). One intake at a time, also for a bug before any release and for two messages in one tick
  // (1.2.7 I1, F150: the bug branch started a second intake beside the first).
  const intakeBusy = () => busy(state, (a) => a.job === 'intake') || jobs.some((j) => j.job === 'intake');
  for (const m of setupOpen(state) ? [] : state.chat.filter((x) => ROUTED_FROM.has(x.from) && x.status === 'new')) {
    if (m.kind === 'bug') {
      const r = lastAchieved(state) ?? state.releases.findLast((x) => x.stage !== 'dropped'); // never a dropped one (1.4.0 D5)
      // A Quick release has no QAQC: the owner's bug opens its patch at once, the owner's words as its failure (1.7.0 Q8).
      if (r && r.stage === 'achieved' && modeOf(r, cfg) === 'quick') {
        const f = { id: nextId(state, 'failure', 'F'), aspect: 'owner', kind: 'broken', real: true, sev: 'major', title: m.text, detail: '', where: m.id, proof: `The owner's bug ${m.id} on the Quick release ${r.id}`, expected: null, actual: null, shot: null };
        Object.assign(m, { status: 'done', failures: [f], confirmed: r.id });
        lead.startPatch(state, r, [f], `The owner's bug: ${m.text}`, cfg);
        continue;
      }
      if (r) { want({ role: 'qaqc', job: 'bug', release: r.id, chat: m.id }); continue; }
      // set up with --from x.y.z: the bug is a patch of that version at once, the bug as its failure, no intake and no
      // QAQC bug job (nothing orch built to reproduce it on) (1.2.8 N2)
      const from = fromOf(state);
      if (from) {
        const f = { id: nextId(state, 'failure', 'F'), aspect: 'owner', kind: 'broken', real: true, sev: 'major', title: m.text, detail: '', where: m.id, proof: `The owner's bug ${m.id}, sent before any orch release of a project set up at ${from}`, expected: null, actual: null, shot: null };
        Object.assign(m, { status: 'done', failures: [f] });
        lead.startPatch(state, from, [f], `The owner's bug: ${m.text}`, cfg);
        continue;
      }
      // nothing built yet: it is product input, not a bug; from here on it waits like any feature
      m.kind = 'feature';
      lead.say(state, 'Nothing is released yet, so I passed your note to the product owner as product input.', { kind: 'ack' });
    }
    if (!intakeBusy()) { // one intake at a time; later messages wait for it
      // A first patch of a set-up version (1.2.8 N2) is no release of the product's own: the first feature after it is
      // still the intake (roadmap and first release). Without --from every release list starts with a minor.
      want({ role: 'product-owner', job: state.roadmap.set_at || state.releases.some((x) => x.kind !== 'patch') ? 'feature' : 'intake', release: null, chat: m.id });
    }
  }

  // 2. Remarks in a thread go to their persona. QAQC failures teach the developers.
  for (const r of state.releases) {
    if (r.stage === 'dropped') continue; // no job of any kind for a dropped release (1.4.0 D5); its remarks stay open
    if (r.lessonsDue?.length && modeOf(r, cfg) !== 'quick') want({ role: 'developer', job: 'lessons', release: r.id }); // none in Quick (Q9)
    for (const to of new Set(openRemarks(r).map((m) => m.to))) {
      if (to && to !== 'lead' && remarksDue(state, cfg, r, to, now)) want({ role: to, job: 'remarks', release: r.id });
    }
  }

  // 3 + 4. Nothing in flight: the next queued release starts (patches first). Each release in
  // flight does its stage's work; a lead verdict can open a patch, which then starts in the same pass.
  const seen = new Set();
  for (let pass = 0; pass < 3; pass++) {
    if (!inFlight(state).length && !state.engine.stopped) {
      const q = state.releases.filter((r) => r.stage === 'queued').sort((a, b) => (a.kind === b.kind ? cmpVer(a.id, b.id) : a.kind === 'patch' ? -1 : 1))[0];
      if (q) setStage(state, q, 'planning');
    }
    const todo = inFlight(state).filter((r) => !seen.has(`${r.id}:${r.stage}`));
    if (!todo.length) break;
    for (const r of todo) {
      seen.add(`${r.id}:${r.stage}`);
      stageWork(state, cfg, r, want);
    }
  }
  for (const r of inFlight(state)) {
    const last = Math.max(Date.parse(r.updated_at), ...state.events.filter((e) => e.release === r.id).map((e) => Date.parse(e.at)));
    const active = state.agents.some((a) => a.release === r.id && LIVE.includes(a.status));
    if (!active && now - last > cfg.stallHours * 3_600_000) escalate(state, `stall:${r.id}:${r.stage}`, `${r.id} has not moved in ${cfg.stallHours} h (stage ${r.stage})`, { release: r.id });
  }

  // 4a. One-off jobs the main orch or the owner spawned (jo agent spawn).
  for (const sp of state.spawns ?? []) if (sp.status === 'new' && release(state, sp.release)?.stage !== 'dropped') want({ role: sp.role, job: 'fix', release: sp.release, spawn: sp.id });

  // 4b. A release ended (achieved or patched): the task manager tells its story as one video (owner feedback).
  for (const r of state.releases) {
    if (['achieved', 'patched'].includes(r.stage) && !r.story && !r.no_story && modeOf(r, cfg) !== 'quick' && !state.agents.some((a) => a.job === 'story' && a.release === r.id && a.status === 'failed')) want({ role: 'task-manager', job: 'story', release: r.id }); // no story job in Quick (Q9)
  }

  // 5. A release was achieved and nothing else waits: the lead asks the product owner what is next.
  const done = lastAchieved(state);
  if (done && !done.next_asked && !inFlight(state).length && !state.releases.some((r) => r.stage === 'queued') && !state.engine.stopped
      && !state.chat.some((m) => m.status === 'new' || m.status === 'working')) {
    want({ role: 'product-owner', job: 'next', release: done.id });
  }
  // 5a. A done roadmap grew (1.8.0 N2): the same "what is next" job, once per change of the roadmap (claim stores the
  // mark). Not beside another product owner job of this tick (an owner's feature goes first; e holds again after it).
  if (!jobs.some((j) => j.role === 'product-owner')) {
    const grew = roadmapNudge(state);
    if (grew) want({ role: 'product-owner', job: 'next', release: done?.id ?? null, nudge: true });
  }

  return cap(state, cfg, jobs);
}

const cmpVer = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; }; // majors first: 1.3.4 before 2.0.1 (1.4.0)

function stageWork(state, cfg, r, want) {
  switch (r.stage) {
    case 'planning': want({ role: 'product-owner', job: 'plan', release: r.id }); break;
    case 'tasking': want({ role: 'task-manager', job: 'tasking', release: r.id }); break;
    case 'build': {
      if (modeOf(r, cfg) === 'quick') return quickBuild(state, cfg, r, want);
      const waiting = openRemarks(r, (m) => m.task && m.to === 'task-manager').length;
      if (r.tasks.length && r.tasks.every((t) => t.status === 'done') && !waiting) {
        setStage(state, r, 'qaqc', 'every task done');
        if (cfg.commit) r.git = { ...r.git, build: { status: 'due' } }; // the lead commits before QAQC starts
        return stageWork(state, cfg, r, want);
      }
      const doing = r.tasks.filter((t) => t.status === 'doing');
      // A task that is built and only waits for the owner does not hold up the tasks that need it. It still counts as
      // unfinished: its files stay its own and QAQC waits for it.
      const built = doing.filter((t) => t.remark && (t.remark_agent ?? t.agent) === t.agent && state.agents.some((a) => a.id === t.agent && a.status === 'waiting' && (a.question || (a.talk && !a.waiting_on?.length)))).map((t) => t.id);
      for (const t of readyTasks(r, built)) {
        if (doing.some((d) => pathsOverlap(d.paths, t.paths))) continue; // same files: wait
        want({ role: 'developer', job: 'build', release: r.id, task: t.id });
        doing.push(t);
      }
      break;
    }
    case 'qaqc': {
      const plan = r.qaqcPlan;
      if (r.qaqc.length >= plan.length && r.qaqc.every((q) => q.status !== 'running')) return verdict(state, r, cfg);
      for (const x of plan) if (!r.qaqc.some((q) => q.aspect === x.id)) want({ role: 'qaqc', job: 'qaqc', release: r.id, aspect: x.id });
      break;
    }
    case 'deploy': want({ role: 'developer', job: 'deploy', release: r.id }); break;
    case 'knowledge': want({ role: 'product-owner', job: 'knowledge', release: r.id }); break;
  }
}

/** Planning ends (1.7.0 M5): the mode set during planning is kept, or the project default is taken; a product owner's
 *  mode now below the default (the owner raised it meanwhile) is raised to it; Quick with no test command any more is
 *  raised to Normal. The owner's own lower mode and a patch's kept mode stay. From here on the mode never changes. */
export function planningEnds(state, cfg, r, now = new Date().toISOString()) {
  const def = defaultMode(cfg);
  const cur = r.qaqcMode && MODES.includes(r.qaqcMode.mode) ? r.qaqcMode : null;
  if (!cur) {
    r.qaqcMode = { mode: def, why: 'project default', risks: [], by: 'default', at: now };
    if (def === 'quick' && !cfg?.test) {
      r.qaqcMode.mode = 'normal';
      lead.post(state, r, `QAQC mode of ${r.id} raised to Normal: the project has no test command.`);
    } else lead.post(state, r, `QAQC mode of ${r.id}: ${MODE_WORD[def]} (project default).`);
    return r.qaqcMode;
  }
  if (cur.by === 'product-owner' && modeRank(cur.mode) < modeRank(def)) {
    r.qaqcMode = { ...cur, mode: def, why: 'project default', by: 'default', at: now };
    lead.post(state, r, `QAQC mode of ${r.id} raised to ${MODE_WORD[def]}: the project default is ${MODE_WORD[def]}.`);
  }
  if (r.qaqcMode.mode === 'quick' && !cfg?.test) {
    r.qaqcMode = { ...r.qaqcMode, mode: 'normal', by: 'default', at: now };
    lead.post(state, r, `QAQC mode of ${r.id} raised to Normal: the project has no test command.`);
  }
  return r.qaqcMode;
}

/** A Quick release builds (1.7.0 Q2-Q6): one developer on T1; once T1 is done the lead runs the project's test command
 *  (lib/lead.mjs runTests, from the engine tick: here it is only marked due); passed -> the build commit and knowledge,
 *  qaqc and deploy recorded as skipped; failed -> T1 back to its developer (lib/lead.mjs testEnded); 3 failures stop it. */
function quickBuild(state, cfg, r, want) {
  if (r.stopped || r.testRun) return; // stopped: nothing runs until the owner's Try again; a run due or running: wait for it
  const t = r.tasks.find((x) => x.id === 'T1') ?? r.tasks[0];
  if (!t) return;
  if (t.status === 'todo') { want({ role: 'developer', job: 'build', release: r.id, task: t.id }); return; }
  if (t.status !== 'done') return;
  const last = r.tests?.at(-1);
  if (last && last.exit === 0 && Date.parse(last.at) >= Date.parse(t.done_at ?? 0)) {
    setStage(state, r, 'knowledge', 'the test command passed');
    r.stages.qaqc = { skipped: 'quick' };
    r.stages.deploy = { skipped: 'quick' };
    if (cfg.commit) r.git = { ...r.git, build: { status: 'due' } }; // the build commit with T1's paths (Q5)
    lead.post(state, r, `${r.id} passed its test command; Quick has no QAQC. Product Knowledge next.`);
    return;
  }
  lead.testDue(state, cfg, r);
}

/** The lead asks the QAQC team: did the release work, or does it need a patch? Only real failures open a patch and
 *  teach (1.5.0 G6, G7); the non-blocking findings are already later items (G5). */
function verdict(state, r, cfg) {
  const failures = r.qaqc.flatMap((q) => (q.failures ?? []).filter(isReal));
  const failed = r.qaqc.filter((q) => q.verdict === 'fail' || q.status === 'failed').map((q) => q.title);
  const toLater = r.qaqc.flatMap((q) => (q.failures ?? []).filter((f) => f.later)).length;
  if (failures.length || failed.length) {
    r.lessonsDue = [...new Set([...(r.lessonsDue ?? []), ...failures.map((f) => f.id)])];
    const p = lead.startPatch(state, r, failures, `QAQC failed ${failed.join(', ') || 'with major failures'}`, cfg);
    setStage(state, r, 'patched', `patch ${p.id}`);
    const why = failures.length ? `${failures.length} real failure${failures.length > 1 ? 's' : ''}` : failed.join(', ');
    lead.post(state, r, `QAQC says ${r.id} needs a patch (${why}). Opened ${p.id}.`); // the release thread only (1.7.0 N4)
    return;
  }
  // G10: "QAQC says 1.5.0 works (4 findings went to jo later)." then today's text.
  const works = toLater ? `QAQC says ${r.id} works (${toLater} finding${toLater > 1 ? 's' : ''} went to jo later).` : null;
  if (r.ops?.length) {
    const ops = `Developer team: run the ${r.ops.length} release operation${r.ops.length > 1 ? 's' : ''} (${r.ops.map((o) => o.id).join(', ')}).`;
    lead.post(state, r, works ? `${works} ${ops}` : `QAQC says ${r.id} works. ${ops}`);
    setStage(state, r, 'deploy', 'QAQC passed');
  } else {
    const po = 'Product owner: update the Product Knowledge.';
    lead.post(state, r, works ? `${works} ${r.ops_none ? `Nothing to deploy: ${r.ops_none}. ` : ''}${po}` : `QAQC says ${r.id} works${r.ops_none ? ` (nothing to deploy: ${r.ops_none})` : ''}. ${po}`);
    setStage(state, r, 'knowledge', 'QAQC passed');
  }
}

/** Keep within the agent limits; resumes first. */
function cap(state, cfg, jobs) {
  let free = cfg.maxAgents - running(state).length;
  let devs = cfg.maxDevs - running(state).filter((a) => a.role === 'developer').length;
  const out = jobs.filter((j) => j.urgent); // the owner is waiting for these in the room
  for (const j of out) { free -= 1; if (state.agents.find((a) => a.id === j.resume)?.role === 'developer') devs -= 1; }
  for (const j of jobs) {
    if (j.urgent) continue;
    if (free <= 0) break;
    const role = j.resume ? state.agents.find((a) => a.id === j.resume)?.role : j.role;
    if (role === 'developer') { if (devs <= 0) continue; devs -= 1; }
    free -= 1;
    out.push(j);
  }
  return out;
}

/** Marks what a job takes when its agent starts. */
export function claim(state, job, agent) {
  const r = job.release ? release(state, job.release) : null;
  if (job.task) Object.assign(r.tasks.find((x) => x.id === job.task), { status: 'doing', agent: agent.id }).attempts += 1;
  if (job.spawn) Object.assign(state.spawns.find((x) => x.id === job.spawn), { status: 'started', agent: agent.id });
  if (job.job === 'qaqc') {
    const x = r.qaqcPlan.find((p) => p.id === job.aspect);
    r.qaqc.push({ aspect: x.id, title: x.title, why: x.why, agent: agent.id, status: 'running', verdict: null, summary: null, doc: null, metrics: null, failures: [], started_at: agent.started_at });
  }
  if (job.chat) state.chat.find((m) => m.id === job.chat).status = 'working';
  if (job.job === 'next') { // every "what is next" job stores the roadmap it asked about (N8): one ask covers a change
    // (not the rule again: the agent is in state.agents already, so e no longer holds)
    const grew = job.nudge ? { n: state.roadmap.n, note: state.roadmap.note ?? null, made: releasesMade(state) } : null;
    if (grew) grew.planned = grew.n - grew.made;
    if (r) r.next_asked = true;
    state.roadmapAsked = roadmapMark(state);
    if (grew) {
      agent.nudge = { n: grew.n, made: grew.made, planned: grew.planned, note: grew.note };
      lead.logLine(state, `roadmap grew: asked the product owner what is next (n ${grew.n}, ${grew.planned} planned)`);
    }
  }
  if (job.job === 'plan' && r.kind !== 'patch') for (const x of state.releases) for (const l of x.later ?? []) l.taken ??= r.id; // the plan prompt hands them over
  if (job.job === 'lessons') agent.lessons = [...(r.lessonsDue ?? [])];
}

/**
 * An agent's run ended. outcome = { status: 'done'|'waiting'|'failed', summary, question_id? }.
 */
export function finish(state, agent, outcome, cfg) {
  // The owner wrote while it was finishing: it reads that first, whatever it was about to report.
  if (outcome && outcome.status !== 'failed' && room.hasNews(state, agent.id)) {
    agent.summary = outcome.summary ?? agent.summary;
    Object.assign(agent, { status: 'resume', urgent: true, next_prompt: `${room.take(state, agent.id)}\n\nYou had just finished with "${outcome.status}: ${outcome.summary}". Deal with this, then finish again.` });
    return;
  }
  conclude(state, agent, outcome, cfg);
  const t = room.talkOf(state, agent.id);
  if (t && ['done', 'failed'].includes(agent.status)) room.close(state, t, agent.summary ?? agent.status, 'end'); // nobody stays in the room without a session
}

function conclude(state, agent, outcome, cfg) {
  const r = agent.release ? release(state, agent.release) : null;
  agent.summary = outcome?.summary ?? agent.summary;
  if (outcome?.status === 'waiting') {
    const named = outcome.question_id;
    const q = state.questions.find((x) => x.id === named && !x.delivered)?.id ?? state.questions.filter((x) => x.agent === agent.id && x.status === 'open').at(-1)?.id;
    const remark = r?.thread.find((m) => m.id === named && m.to); // the question may be a remark to a persona; it may be answered already
    const mine = remark ? [remark.id] : r ? openRemarks(r, (m) => m.agent === agent.id).map((m) => m.id) : [];
    const t = room.talkOf(state, agent.id);
    if (q) Object.assign(agent, { status: 'waiting', question: q });
    else if (t && !remark) { Object.assign(agent, { status: 'waiting', talk: t.id, waiting_on: null }); t.asks_at ??= new Date().toISOString(); }
    else if (mine.length) Object.assign(agent, { status: 'waiting', waiting_on: mine });
    else reopen(state, agent, cfg, 'You said you were waiting, but nothing of yours is open. Talk to the owner (`jo room join`, `jo ask`), post a remark with `jo remark`, or carry on.');
    return;
  }
  if (outcome?.status === 'failed') {
    agent.status = 'failed';
    if (agent.task) {
      const t = r.tasks.find((x) => x.id === agent.task);
      if (t.status === 'doing') { t.status = t.attempts >= 3 ? 'failed' : 'todo'; t.agent = null; }
      if (t.status === 'failed') escalate(state, `task:${r.id}:${t.id}`, `${r.id} ${t.id} failed 3 times: ${outcome.summary}`, { release: r.id });
    } else if (agent.job === 'lessons') { // never loop on it: the lessons are lost, the main orch is told
      r.lessonsDue = (r.lessonsDue ?? []).filter((id) => !(agent.lessons ?? []).includes(id));
      r.lessonsMissed = [...(r.lessonsMissed ?? []), ...(agent.lessons ?? [])];
      escalate(state, `lessons:${r.id}`, `Developer lessons for ${r.id} failed: ${outcome.summary}`, { release: r.id, agent: agent.id });
    } else if (agent.job === 'qaqc') {
      const run = r.qaqc.find((q) => q.agent === agent.id);
      Object.assign(run, { status: 'failed', verdict: run.verdict ?? 'fail', summary: run.summary ?? outcome.summary });
    } else {
      if (agent.chat) state.chat.find((m) => m.id === agent.chat).status = 'new';
      for (const m of state.chat.filter((x) => x.added && x.to === agent.id)) lead.reroute(state, m); // the next job gets them too
      escalate(state, `job:${agent.id}`, `${agent.role} ${agent.job}${r ? ` on ${r.id}` : ''} failed: ${outcome.summary}`, { release: r?.id ?? null, agent: agent.id });
    }
    event(state, 'agent', `${agent.id} ${agent.role} failed: ${outcome.summary}`, { release: r?.id ?? null });
    return;
  }
  if (!outcome || outcome.status !== 'done') return; // crashes and timeouts: the runner resumes

  agent.status = 'done';
  agent.resumes = 0;
  event(state, 'agent', `${agent.id} ${agent.role} ${agent.job} done: ${outcome.summary}`, { release: r?.id ?? null });
  const chatItem = agent.chat && state.chat.find((m) => m.id === agent.chat);
  switch (agent.job) {
    case 'intake':
      if (!state.roadmap.set_at) return reopen(state, agent, cfg, 'There is no roadmap yet: `jo roadmap set --n <releases>`, then ask for the first release with `jo release start`.');
      if (!state.releases.some((x) => x.kind !== 'patch')) return reopen(state, agent, cfg, 'Ask the lead for the first release: `jo release start --title ... --goal ...`.');
      chatItem.status = 'done';
      addedDone(state, agent, outcome);
      break;
    case 'feature': chatItem.status = 'done'; chatItem.outcome = outcome.summary; addedDone(state, agent, outcome); break;
    case 'bug':
      chatItem.status = 'done';
      chatItem.outcome = outcome.summary;
      if (chatItem.confirmed) {
        const parent = release(state, chatItem.confirmed);
        lead.startPatch(state, parent, chatItem.failures, `The owner's bug: ${chatItem.text}`);
        // whatever its kind, the owner's bug opens a patch (1.5.0 G8); only its real failures teach (G7)
        const teach = chatItem.failures.filter(isReal).map((f) => f.id);
        if (teach.length) parent.lessonsDue = [...new Set([...(parent.lessonsDue ?? []), ...teach])];
      } else lead.say(state, `QAQC could not reproduce your bug: ${outcome.summary}`, { kind: 'ack' });
      break;
    case 'plan':
      if (!r.doc) return reopen(state, agent, cfg, 'The release has no release document yet. Write it (HTML) and set it with `jo release update --doc <path>`.');
      { const gap = videoGap(cfg, path.dirname(r.doc)); if (gap) return reopen(state, agent, cfg, gap); }
      planningEnds(state, cfg, r);
      if (r.qaqcMode.mode === 'quick') { // straight to build: the engine makes T1, no task manager job (Q1, Q2)
        setStage(state, r, 'build', 'Quick');
        r.tasks.push({ id: 'T1', title: `Build ${r.id}: ${r.title}`, desc: `Build everything ${r.doc} asks for.`, accept: `Every expectation of the release document holds, and the test command passes: ${cfg?.test ?? '(no test command)'}`, deps: [], paths: [], status: 'todo', agent: null, attempts: 0, remark: null });
        r.planned_tasks = 1;
        r.testMax ??= 3;
        lead.post(state, r, `Quick: orch made T1 Build ${r.id}: ${r.title}. No task manager job.`);
        break;
      }
      setStage(state, r, 'tasking');
      lead.post(state, r, `Release document ready. Task manager: split it into the biggest parallel tasks and plan QAQC.`);
      break;
    case 'tasking':
      {
        const miss = [!r.tasks.length && 'no tasks (`jo task add`)', !r.qaqcPlan.length && 'no QAQC plan (`jo qaqc plan --file`)', r.ops == null && !r.ops_none && 'no release operations (`jo ops plan --file ops.json`, or `jo ops plan --none "why"`)'].filter(Boolean);
        if (miss.length) return reopen(state, agent, cfg, `Not finished: ${miss.join(', ')}.`);
      }
      setStage(state, r, 'build');
      r.planned_tasks = r.tasks.length; // the release story compares it with what was added while building
      lead.post(state, r, `${r.tasks.length} tasks, ${r.qaqcPlan.length} QAQC aspects and ${r.ops?.length ? `${r.ops.length} release operation${r.ops.length > 1 ? 's' : ''} for after QAQC` : 'nothing to deploy'}. Developer team: take every unblocked task.`);
      break;
    case 'build': {
      const t = r.tasks.find((x) => x.id === agent.task);
      // A Quick T1 is done only with jo task done --paths (Q3): its paths are what the lead commits.
      if (t.status === 'doing' && modeOf(r, cfg) === 'quick' && !r.stopped) return reopen(state, agent, cfg, `${t.remark && !t.remark_agent ? `${t.remark}\n\n` : ''}Finish T1 with \`jo task done T1 --paths <every file you changed> --text "what you built"\`, then finish "done". The lead runs the test command${cfg?.test ? ` (${cfg.test})` : ''} once T1 is done.`);
      if (t.status === 'doing') Object.assign(t, { status: 'done', done_at: new Date().toISOString() });
      break;
    }
    case 'story': {
      const page = cfg?.repo && storyPage(cfg, r);
      if (page && !fs.existsSync(path.join(cfg.repo, page))) return reopen(state, agent, cfg, `Write what happened in ${r.id} into its release document: ${page} (linked from its index.html), then \`jo doc check\`.`);
      { const gap = page && videoGap(cfg, page, 'Embed the story video in what-happened.html (`jo video story.tsvg --html assets/what-happened.html`, then an <iframe class="video">): it is the page the owner watches.'); if (gap) return reopen(state, agent, cfg, gap); }
      if (!r.story) return reopen(state, agent, cfg, 'Publish the story first: `jo release story --video story.tsvg --text "one line"`.');
      break;
    }
    case 'deploy': {
      const left = (r.ops ?? []).filter((o) => o.status !== 'done');
      if (left.length) return reopen(state, agent, cfg, `Not finished: ${left.map((o) => `${o.id} is ${o.status ?? 'todo'}`).join(', ')}. Run each and record it (\`jo ops done O1 --text "what you did, how you checked it"\`). If one cannot be done, ask the owner in the main room (\`jo room join\`); never skip it.`);
      lead.post(state, r, `${r.id} is deployed: ${r.ops.map((o) => o.id).join(', ')} done. Product owner: update the Product Knowledge.`);
      setStage(state, r, 'knowledge', 'operations done');
      break;
    }
    case 'remarks':
      if (openRemarks(r, (m) => m.to === agent.role).length) return reopen(state, agent, cfg, 'Some remarks to you are still open: settle each with `jo remark resolve <id> --text ...`.');
      break;
    case 'qaqc': {
      const run = r.qaqc.find((q) => q.agent === agent.id);
      if (!run.verdict) return reopen(state, agent, cfg, 'Give your verdict with `jo qaqc verdict`, then finish.');
      Object.assign(run, { status: 'done', ended_at: new Date().toISOString() });
      break;
    }
    case 'lessons':
      r.lessonsDue = (r.lessonsDue ?? []).filter((id) => !(agent.lessons ?? []).includes(id));
      r.lessons_at = new Date().toISOString();
      break;
    case 'knowledge': {
      const gap = videoGap(cfg, cfg?.knowledge ?? 'knowledge');
      if (gap) return reopen(state, agent, cfg, gap);
    }
      r.notes = outcome.summary;
      setStage(state, r, 'achieved');
      if (cfg?.commit) r.git = { ...r.git, ship: { status: 'due' } }; // commit, tag v5.N.M, ship
      lead.achieved(state, r);
      break;
    case 'fix': {
      const sp = state.spawns?.find((x) => x.id === agent.spawn);
      if (sp?.doc) { const gap = videoGap(cfg, sp.doc); if (gap) return reopen(state, agent, cfg, gap); }
      if (sp) Object.assign(sp, { status: 'done', summary: outcome.summary, done_at: new Date().toISOString() });
      break;
    }
    case 'next': {
      const started = state.releases.some((x) => Date.parse(x.created_at) >= Date.parse(agent.started_at));
      // An ask because the done roadmap grew is answered by whatever the product owner does, nothing included (N3).
      if (!started && !state.engine.stopped && !agent.nudge) return reopen(state, agent, cfg, 'Decide: start the next release (`jo release start`), ask the owner (`jo ask`), or say the roadmap is done (`jo engine done`).');
      break;
    }
  }
}

/** The messages the owner added to this request (1.3.0 A5) are part of it: one outcome for all. */
function addedDone(state, agent, outcome) {
  for (const m of state.chat.filter((x) => x.added && x.to === agent.id)) Object.assign(m, { status: 'done', outcome: outcome.summary });
}

/** Where the task manager writes what happened in a release: a page of its release document. */
/** A document a page of which has no video, as the prompt that sends its writer back (owner feedback).
 *  A folder: its own pages (not QAQC's documents in qaqc/, not releases/ under the Product Knowledge). */
export function videoGap(cfg, rel, extra = '') {
  if (!cfg?.repo || !rel) return null;
  const target = path.resolve(cfg.repo, rel);
  if (!fs.existsSync(target)) return null;
  const pages = pagesOf(target, ['assets', 'qaqc', 'releases', 'shots']);
  // an embed whose file is not there yet plays nothing: it counts as no video (frames came before the files)
  const plays = (p) => {
    const html = fs.readFileSync(p, 'utf8');
    if (!hasVideo(html)) return false;
    const srcs = [...html.matchAll(/<(?:iframe|video|source)\b[^>]*\bsrc\s*=\s*"([^"#?]+)/gi)].map((m) => m[1]).filter((u) => !/^(https?:|data:|\/\/)/i.test(u));
    return srcs.every((u) => fs.existsSync(path.resolve(path.dirname(p), decodeURIComponent(u))));
  };
  const names = pages.filter((p) => !plays(p)).map((p) => path.relative(cfg.repo, p));
  if (!names.length) return null;
  return `Every page of a document is explained by its own TSVG video (the owner). No video yet: ${names.join(', ')}. For each page: a video about what that page says (the tsvg skill; as long as the page needs), \`jo video x.tsvg --html assets/<page>.html\`, then <iframe class="video" title="Video: ..." src="assets/<page>.html"></iframe> near the top. Then \`jo doc check\`. ${extra}`.trim();
}

export const storyPage = (cfg, r) => (r.doc ? `${path.dirname(r.doc)}/what-happened.html` : null);

/** Sent back to finish its job properly; after cfg.maxResumes tries the main orch is woken. */
function reopen(state, agent, cfg, prompt) {
  agent.reopened = (agent.reopened ?? 0) + 1;
  if (agent.reopened > (cfg?.maxResumes ?? 4)) {
    agent.status = 'failed';
    escalate(state, `job:${agent.id}`, `${agent.id} (${agent.role} ${agent.job}) keeps finishing without doing its job: ${prompt}`, { release: agent.release, agent: agent.id });
    return;
  }
  agent.status = 'resume';
  agent.next_prompt = prompt;
}
