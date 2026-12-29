// Every change to the state that does not come from the engine loop itself:
// what agents say through `jo`, and what the owner does on the page.
//
//   apply(state, name, args, actor, ctx) -> result     (throws Error on bad input)
//
// ctx = { repo, cfg, lead }: the scope's repository and settings, given by the page and API (lib/server.mjs), for the
// rules that look at its files (task paths, the files of an R&D message). Without them (unit tests) those rules
// check only the shape of a path. ctx.lead is the engine's door to the other projects (lib/engine.mjs leadPort):
// { self: { id, name }, project(id) -> { id, name, archived } | null, deliver(to, msg) -> chat item, find(to, rm) }.
// A lone engine (the tests' createServer) has none: an R&D message then has no project to go to.
//
// actor = { kind: 'agent', id: 'A12', role: 'developer' } | { kind: 'owner' } | { kind: 'main' }
import * as lead from './lead.mjs';
import * as room from './room.mjs';
import * as rnd from './rnd.mjs';
import { endRun, takesInput } from './runner.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as tts from './tts.mjs';
import { checkTree, event, mustRelease, nextId, pathsOverlap, setStage, setupOpen } from './store.mjs';
import { importConfig, listProjects, MODE_WORD, QAQC_MODE_TEXT, QAQC_MODES, TEST_TEXT, TEST_MAX, quickNeedsTest, updateProject } from './projects.mjs';
import { projectCfg } from './config.mjs';
import { uncommitted, versionCommit } from './git.mjs';
import { KINDS, RISKS, defaultMode, isReal, modeOf, modeRank, roadmapMark } from './flow.mjs';

const SEV = ['critical', 'major', 'minor'];
const ASPECTS = ['behaviour', 'security']; // the QAQC plan's two ids (1.5.0 A1)
export const BUILD_ADDS = 3;
export const TODO_MAX = 15; // items in an agent's own task list
const todoOwner = (state, actor) => (actor.kind === 'rnd' ? state.rnd?.sessions.find((x) => x.id === actor.id) : agentOf(state, actor)) ?? need(null, 'an agent token (only agents keep a task list)');
const todoOut = (ag) => ({ agent: ag.id, done: ag.todo.filter((t) => t.status === 'done' || t.status === 'skipped').length, of: ag.todo.length, list: ag.todo.map((t, i) => `${i + 1}. [${t.status}] ${t.text}`) }); // blocker tasks a building release may still take; more needs the owner
const list = (v) => (Array.isArray(v) ? v : v == null || v === '' ? [] : String(v).split(',')).map((s) => String(s).trim()).filter(Boolean);
const need = (v, what) => { if (v == null || v === '') throw new Error(`${what} is required`); return v; };
const agentOf = (state, actor) => (actor.kind === 'agent' ? state.agents.find((a) => a.id === actor.id) : null);
const relOf = (state, args, actor) => mustRelease(state, args.release || agentOf(state, actor)?.release || need(null, 'release'));
/** The release a late call names, refused when the owner dropped it (1.4.0 D5): nothing of it changes again. */
const liveRel = (state, args, actor) => { const r = relOf(state, args, actor); if (r.stage === 'dropped') throw exact(`${r.id} was dropped.`); return r; };
const isOwner = (actor) => actor.kind === 'owner';
/** A product owner job the owner can add to (1.3.0 A5): intake or feature, started from the owner's own chat item. */
export const isRequest = (state, ag) => ag?.role === 'product-owner' && ['intake', 'feature'].includes(ag.job) && state.chat.some((m) => m.id === ag.chat && m.from === 'owner');
/** The requests the page offers in its Send menu (interface I3): those whose session takes input now. */
export const openRequests = (state) => state.agents.filter((ag) => ag.status === 'running' && isRequest(state, ag) && takesInput(ag)).map((ag) => {
  const m = state.chat.find((x) => x.id === ag.chat);
  return { agent: ag.id, persona: ag.role, chat: ag.chat, title: String(m?.text ?? '').split('\n')[0].trim().slice(0, 80) };
});
/** A refusal whose text names a time: the page shows that time in the browser's own time zone (1.2.0 X7, I6). */
export function refusal(text, at) { const e = new Error(text); if (at) e.at = at; return e; }
// The owner rule (1.4.0 D1, M1): a drop and a new major cannot be undone, so only the owner gives them, on the page or
// from a terminal of their own. lib/server.mjs looks up who holds a tokenless request (the R&D decision check) and puts
// the answer in actor.origin: 'owner', or what it found ('agent', 'main', 'unmarked (agent mark off)', null = not known
// in time). Every token (personas, R&D, Main agent, Setup Agent) and x-jo-actor main is refused.
export const DROP_ONLY_OWNER = 'Only the owner can drop a release, on the page or from their own terminal.';
export const MAJOR_ONLY_OWNER = 'Only the owner can set a new major, on the page or from their own terminal.';
export const DROP_WHY_MAX = 500;
// QAQC modes (1.7.0 M2, M4, Q7): who may set or lower a mode and retry a stopped release, each with its exact text.
export const QAQC_ONLY_OWNER = 'Only the owner can set a project\'s QAQC mode, on the page or from their own terminal.';
export const MODE_MARK_OFF = 'Restart orch at normal priority to change a QAQC mode.';
export const RETRY_ONLY_OWNER = 'Only the owner can retry a stopped release, on the page or from their own terminal.';
export const RETRY_MARK_OFF = 'Restart orch at normal priority to retry a stopped release.';
export const MODE_WHY_MAX = 300;
const markOffActor = (actor) => actor?.kind === 'owner' && actor.origin === 'unmarked (agent mark off)';
/** "Quick is 1.8.0 Quick" texts of what a Quick release does not have (Q9). */
const quickNo = (r, what) => exact(`${r.id} is Quick: ${what}`);
const isQuickRel = (r, ctx) => modeOf(r, ctx?.cfg) === 'quick';
export const ownerSure = (actor) => actor?.kind === 'owner' && actor.origin === 'owner';
/** The refusal of the owner rule; for a tokenless sender it carries the engine.log line (lib/server.mjs writes it). */
export function ownerOnly(text, actor, what) {
  const e = Object.assign(new Error(text), { exact: true });
  if (actor?.kind === 'owner' && 'origin' in actor) e.log = `${what} refused: tokenless sender is ${actor.origin ?? actor.late ?? 'not known in time'}`;
  return e;
}

function allow(actor, ...roles) {
  if (actor.kind === 'owner' || actor.kind === 'main') return;
  if (!roles.includes(actor.role)) throw new Error(`${actor.role} may not do this (only ${roles.join(', ')})`);
}

export function threadPost(state, r, actor, kind, text, extra = {}) {
  const m = { id: nextId(state, 'msg', 'M'), at: new Date().toISOString(), by: actor.kind === 'agent' ? actor.role : actor.kind, agent: actor.id ?? null, kind, text, refs: [], ...extra };
  r.thread.push(m);
  r.updated_at = m.at;
  return m;
}

// No chains while building (owner feedback): 5.0.0 waited 28 h on tasks added one "after you" each. A task added or
// changed during the build may wait only for unfinished tasks that touch the same files; anything else runs side by side.
function noChain(r, task, deps) {
  if (r.stage !== 'build') return;
  for (const id of deps) {
    const d = r.tasks.find((x) => x.id === id);
    if (!d || d.status === 'done') continue;
    if (!task.paths?.length) throw new Error(`${task.id} has no --paths: while ${r.id} builds, a task may wait only for one that touches the same files. Give its paths, or drop the dependency and let it run side by side`);
    if (!pathsOverlap(task.paths, d.paths)) throw new Error(`${task.id} and ${d.id} share no files, so ${task.id} must not wait for ${d.id}: let it run side by side (no deps), or put the work in \`jo later add\`. Chains made 5.0.0 wait 28 hours`);
  }
}
// The device smoke test is QAQC's and production changes are the deploy stage's : no build task waits for
// every other task (5.0.0's T11 "Release deploy: publish and smoke the story").
function noFinale(r, task) {
  const others = r.tasks.filter((x) => x.id !== task.id);
  if (others.length >= 3 && others.every((x) => task.deps.includes(x.id))) throw new Error(`${task.id} waits for every other task: that is not a build task. Testing the whole release on devices is QAQC's (the QAQC plan), and changes to production are the release operations (\`jo ops plan\`), run after QAQC passes`);
}

// A task's paths are what the lead commits (lib/git.mjs). A path that matches nothing (test/page for test/page-*.mjs)
// was accepted and then silently left out of the 1.0.0 commit; so each path must be an existing file or folder, a
// new file with its extension, or a new folder ending in /. One bad path refuses the whole command (1.1.0 S5).
export function checkPaths(paths, repo) {
  for (const p of paths) {
    const parts = p.split('/');
    if (path.isAbsolute(p) || p.startsWith('~') || p.includes('\\') || parts.includes('..')) throw new Error(`Path "${p}" must be inside the repository`);
    if (/[*?[]/.test(p)) throw new Error(`Path "${p}" has a wildcard: name each file`);
    if (!repo) continue;
    if (throughLink(repo, p)) throw new Error(`Path "${p}" leaves the repository through a link`);
    if (fs.existsSync(path.join(repo, p))) continue;
    if (p.endsWith('/') || path.extname(parts.at(-1))) continue;
    throw new Error(`Path "${p}" matches nothing: give an existing file or folder, a new file with its extension, or a new folder ending in /`);
  }
}

// A path whose existing part is reached through a symbolic link that points outside the repository (outlink/ ->
// /tmp/x, web/out/x with web/out a link) would make the lead commit files from elsewhere (1.2.0 X2). Each existing
// part of the path is resolved; a link that stays inside the repository is fine.
function throughLink(repo, p) {
  let real;
  try { real = fs.realpathSync(repo); } catch { return false; }
  const parts = p.split('/').filter(Boolean);
  let cur = repo;
  for (const part of parts) {
    cur = path.join(cur, part);
    let st;
    try { st = fs.lstatSync(cur); } catch { return false; } // the rest is new: nothing to follow
    if (!st.isSymbolicLink()) continue;
    let to;
    try { to = fs.realpathSync(cur); } catch { return true; } // a dangling link: where it goes cannot be checked
    if (to !== real && !to.startsWith(real + path.sep)) return true;
  }
  return false;
}

function addTask(state, r, t, actor) {
  const id = t.id ? String(t.id) : `T${r.tasks.length + 1}`;
  if (r.tasks.some((x) => x.id === id)) throw new Error(`task ${id} exists`);
  const task = {
    id,
    title: need(t.title, 'title'),
    desc: t.desc ?? '',
    accept: t.accept ?? '',
    deps: list(t.deps),
    paths: list(t.paths),
    status: 'todo', // todo | doing | done | rejected | failed
    agent: null,
    attempts: 0,
    remark: null,
  };
  checkTree([...r.tasks, task]);
  noChain(r, task, task.deps);
  noFinale(r, task);
  r.tasks.push(task);
  return task;
}

export const DEFAULT_MIN = 20; // overridden by cfg.defaultAnswerMin in lib/flow.mjs

/** When the owner made an outbox command: its made_at, or the time in its client id; NaN when unknown. */
export function madeAt(a) {
  if (a.made_at) return Date.parse(a.made_at);
  const m = String(a.cid ?? '').match(/^c-([0-9a-z]{6,10})-/);
  const t = m ? parseInt(m[1], 36) : NaN;
  return t > 1.5e12 && t < 4e12 ? t : NaN;
}
const hhmm = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? 'an earlier time' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
/** Why a form answer that waited in the outbox is not applied: what happened to the question meanwhile. */
export function settledText(q) {
  if (q.status === 'withdrawn') return `this question was withdrawn at ${hhmm(q.withdrawn_at)}${q.why ? `: ${q.why}` : ''}.`;
  // Changed after the recommended answers: the owner's own answer is the earlier one (1.0.1 F21).
  if (q.status === 'answered' && q.changed) return `this question was already answered at ${hhmm(q.changed.at)}.`;
  if (q.status === 'answered' && q.defaulted) return `this question was already settled with the recommended answers at ${hhmm(q.answered_at)}.`;
  if (q.status === 'answered') return `this question was already answered at ${hhmm(q.answered_at)}.`;
  return `this question is ${q.status}.`;
}
/** The time settledText names (ISO), so the page can show it in the browser's time zone; null when it names none. */
export function settledAt(q) {
  if (q.status === 'withdrawn') return q.withdrawn_at ?? null;
  if (q.status === 'answered') return (q.changed ? q.changed.at : q.answered_at) ?? null;
  return null;
}

/** the owner answered after the engine went on with the recommended answers: tell whoever went on with them. */
function changeDefault(state, q, form, answers, note, text, at) {
  const mine = Object.fromEntries(form.map((x) => [x.id, String(answers[x.id]).trim()]));
  const diff = form.filter((x) => mine[x.id] !== q.answers?.[x.id]);
  Object.assign(q, { changed: { at, answers: mine, note: note || null, diff: diff.map((x) => x.id) } });
  state.chat.push({ id: nextId(state, 'chat', 'C'), at, from: 'owner', kind: 'answer', question: q.id, ...(q.agent ? { to: [q.agent] } : {}), text: diff.length ? `Changed ${diff.length} of the recommended answers.` : 'Kept the recommended answers.', attachments: [] });
  if (!diff.length && !note) return { question: q.id, changed: 0 };
  const news = `The owner answered ${q.id} ("${q.text}") after you went on with the recommended answers. Where it differs, redo what depends on it:\n\n${form.map((x) => `- ${x.q}\n  -> ${mine[x.id]}${diff.includes(x) ? ` (you went on with: ${q.answers?.[x.id]})` : ' (same)'}`).join('\n')}${note ? `\n\nNote from the owner: ${note}` : ''}`;
  Object.assign(q, { answer: text, answers: mine, note: note || q.note || null });
  const ag = state.agents.find((x) => x.id === q.agent);
  if (ag && ['running', 'waiting', 'resume', 'queued'].includes(ag.status) && q.talk) Object.assign(q, { delivered: false, answer: news }); // reaches it like an answer
  else {
    const r = q.release ? state.releases.find((x) => x.id === q.release && x.stage !== 'dropped') : null; // a dropped release takes no new remark (D5)
    if (r) threadPost(state, r, { kind: 'lead', id: null }, 'remark', news, { by: 'lead', to: ag?.role === 'developer' || !ag ? 'task-manager' : ag.role, status: 'open' });
    else lead.say(state, `${q.id}: noted your answer; ${ag ? `${ag.id} had already finished` : 'nobody waits on it'}.`, { kind: 'ack' });
  }
  event(state, 'question', `The owner changed ${diff.length} default answer(s) of ${q.id}`, { release: q.release });
  return { question: q.id, changed: diff.length };
}

// 1.2.7 texts, word for word from the release document (R1, R4).
export const SETUP_OPEN = "Setup isn't done yet. Finish it in the Setup thread, then send this again.";
export const SETUP_START_REFUSED = "Setup isn't done yet. Finish it in the Setup thread, then start a release.";
export const SETUP_START_NOTE = "Setup isn't done yet: the Setup Agent runs first, the lead takes features once it is done.";

const handlers = {
  // ── the owner (the page or `jo chat`) ─────────────────────────────────────────
  'chat.send'(state, a, actor) {
    if (!isOwner(actor)) throw new Error('agents write in the main room with `jo room say`');
    const text = need(a.text, 'text');
    const attachments = list(a.attachments ?? a.files);
    // To an agent in the room: straight to it, the lead is not involved; a working one gets it in its running session
    // (lib/runner.mjs deliverLive, 1.3.0 A1). To a product owner request (I2, I3): added to it (A5) or, when its session
    // ended, to the lead as a feature (A6).
    const to = list(a.to);
    if (to.length) {
      for (const id of to) if (!state.agents.some((x) => x.id === id)) throw new Error(`No such agent: ${String(id).slice(0, 40)}`);
      const ag = to.length === 1 ? state.agents.find((x) => x.id === to[0]) : null;
      if (ag && !room.talkOf(state, ag.id) && isRequest(state, ag)) {
        if (!takesInput(ag) && setupOpen(state)) throw exact(SETUP_OPEN); // ended: it would go to the lead as a feature (1.2.7 G1)
        const at = new Date().toISOString();
        const m = { id: nextId(state, 'chat', 'C'), at, from: 'owner', kind: 'feature', to: ag.id, toRole: ag.role, added: true, addedTo: ag.chat, text, attachments, status: 'added', read: [] };
        state.chat.push(m);
        if (!takesInput(ag)) lead.reroute(state, m); // ended first: never both
        else event(state, 'chat', `The owner added ${m.id} to ${ag.id}'s request ${ag.chat}`);
        return m;
      }
      const talks = to.map((id) => room.talkOf(state, id) ?? need(null, `${id} is not in the main room (it left); a name in the room`));
      const x = { id: nextId(state, 'chat', 'C'), at: new Date().toISOString(), from: 'owner', kind: 'talk', to, ...(talks.length === 1 ? { toRole: talks[0].role } : {}), text, attachments, read: [] };
      state.chat.push(x);
      for (const t of talks) Object.assign(t, { asks_at: null, owner_at: x.at, rung_at: null });
      return x;
    }
    // A feature or bug to the lead waits for setup: refused, nothing stored, no reaction (1.2.7 G1, G2, F149). An answer
    // to an open question is not one and still goes.
    if (!a.question && setupOpen(state)) throw exact(SETUP_OPEN);
    const m = { id: nextId(state, 'chat', 'C'), at: new Date().toISOString(), from: 'owner', text, attachments };
    state.chat.push(m);
    // A reply to an open question answers it.
    const q = a.question ? state.questions.find((x) => x.id === a.question) : null;
    if (a.question && !q) throw new Error('no such question');
    if (q) {
      if (q.form) throw new Error('answer the form: question.answer with every decision');
      if (q.status !== 'open') throw new Error(`question ${q.id} is ${q.status}`);
      Object.assign(q, { status: 'answered', answer: text, answered_at: m.at });
      m.kind = 'answer';
      m.question = q.id;
      lead.say(state, `Passed your answer to ${lead.persona(q.from).toLowerCase()}.`, { kind: 'ack' });
      event(state, 'question', `The owner answered ${q.id}`, { release: q.release });
      return m;
    }
    const kind = a.kind ?? 'feature';
    if (!['feature', 'bug'].includes(kind)) throw new Error('kind is feature or bug');
    m.kind = kind;
    m.status = 'new'; // the engine routes it
    lead.react(state, m); // the lead took it: a thumbs-up, no "Feature noted." (1.3.0 L1, L2)
    event(state, 'chat', `The owner sent a ${kind}`);
    return m;
  },
  'engine.start'(state, a, actor) {
    if (actor.kind === 'agent') throw new Error('only the owner starts the engine');
    state.engine.paused = false;
    state.engine.stopped = null;
    event(state, 'engine', 'Engine started');
    return setupOpen(state) ? { paused: false, note: SETUP_START_NOTE } : { paused: false }; // 1.2.7 J1, F153
  },
  'engine.pause'(state, a, actor) {
    if (actor.kind === 'agent') throw new Error('only the owner pauses the engine');
    state.engine.paused = true;
    event(state, 'engine', 'Engine paused: running agents finish, nothing new starts');
    return { paused: true };
  },

  // ── product owner ─────────────────────────────────────────────────────────
  'roadmap.set'(state, a, actor) {
    allow(actor, 'product-owner');
    const n = Number(need(a.n, 'n'));
    if (!Number.isInteger(n) || n < 1) throw new Error('n is the number of releases (1 or more)');
    state.roadmap = { n, set_at: new Date().toISOString(), note: a.note ?? null };
    lead.say(state, `We expect the roadmap of ${n} release${n === 1 ? '' : 's'}.`, { kind: 'roadmap' });
    event(state, 'roadmap', `Roadmap: ${n} release(s)`);
    return state.roadmap;
  },
  'release.start'(state, a, actor) {
    allow(actor, 'product-owner');
    if (setupOpen(state)) throw exact(SETUP_START_REFUSED); // 1.5.0 C1: no release, no plan job while setup is open
    const r = lead.startRelease(state, { title: need(a.title, 'title'), goal: a.goal });
    return { release: r.id };
  },
  'release.update'(state, a, actor) {
    allow(actor, 'product-owner');
    const r = liveRel(state, a, actor);
    for (const k of ['title', 'goal', 'doc']) if (a[k] != null) r[k] = a[k];
    r.updated_at = new Date().toISOString();
    return { release: r.id, doc: r.doc };
  },
  'engine.done'(state, a, actor) {
    allow(actor, 'product-owner');
    state.roadmapAsked = roadmapMark(state); // done with this roadmap: the lead asks again only once it changes (1.8.0 N3, N8)
    lead.stop(state, a.why ?? 'the product owner says the roadmap is done.');
    return { stopped: true };
  },

  // ── every agent: its own task list, so the owner sees where it is (; like Claude Code's todo list) ──
  'todo.set'(state, a, actor) {
    const ag = todoOwner(state, actor);
    const items = (Array.isArray(a.items) ? a.items : String(need(a.items, 'items ("first | second | third")')).split('|')).map((x) => String(x).replace(/\s+/g, ' ').trim()).filter(Boolean);
    if (!items.length) throw new Error('items: at least one');
    if (items.length > TODO_MAX) throw new Error(`at most ${TODO_MAX} items; keep them about 8 words each`);
    const old = new Map((ag.todo ?? []).map((t) => [t.text.toLowerCase(), t.status]));
    ag.todo = items.map((text) => ({ text: text.slice(0, 160), status: old.get(text.toLowerCase().slice(0, 160)) ?? 'todo' }));
    if (!ag.todo.some((t) => t.status === 'doing')) { const n = ag.todo.find((t) => t.status === 'todo'); if (n) n.status = 'doing'; }
    ag.todo_at = new Date().toISOString();
    return todoOut(ag);
  },
  'todo.mark'(state, a, actor) {
    const ag = todoOwner(state, actor);
    if (!ag.todo?.length) throw new Error('no task list yet: `jo todo set "first | second | third"`');
    if (!['doing', 'done', 'skipped', 'todo'].includes(a.status)) throw new Error('status is doing, done, skipped or todo');
    const n = Number(a.n);
    const t = Number.isInteger(n) && n >= 1 ? ag.todo[n - 1] : ag.todo.find((x) => x.text.toLowerCase().includes(String(a.n ?? '').toLowerCase()));
    if (!t) throw new Error(`no item ${a.n}: give its number (1-${ag.todo.length})`);
    if (a.status === 'doing') for (const x of ag.todo) if (x.status === 'doing') x.status = 'todo'; // one at a time
    t.status = a.status;
    if (a.status === 'done' && !ag.todo.some((x) => x.status === 'doing')) { const nx = ag.todo.find((x) => x.status === 'todo'); if (nx) nx.status = 'doing'; } // the next one starts
    ag.todo_at = new Date().toISOString();
    return todoOut(ag);
  },

  // ── everyone: the release thread ──────────────────────────────────────────
  'thread.post'(state, a, actor) {
    const r = relOf(state, a, actor);
    const kind = a.kind ?? 'note';
    if (!['note', 'decision', 'handoff'].includes(kind)) throw new Error('kind is note, decision or handoff (use `jo remark` to ask someone)');
    const extra = { refs: list(a.refs) };
    // A developer's decision goes to the task manager to accept or rework.
    if (kind === 'decision') {
      allow(actor, 'developer');
      Object.assign(extra, { to: 'task-manager', status: 'open', task: a.task ?? agentOf(state, actor)?.task ?? null });
    }
    return threadPost(state, r, actor, kind, need(a.text, 'text'), extra);
  },
  remark(state, a, actor, ctx = {}) {
    const r = relOf(state, a, actor);
    const to = need(a.to, 'to');
    if (!['product-owner', 'task-manager', 'developer', 'qaqc'].includes(to)) throw new Error('to is product-owner, task-manager, developer or qaqc');
    if (to === actor.role) throw new Error('a remark goes to someone else');
    if ((to === 'task-manager' || to === 'qaqc') && isQuickRel(r, ctx)) throw quickNo(r, 'there is no task manager or QAQC; send it to the product owner.');
    return threadPost(state, r, actor, 'remark', need(a.text, 'text'), { to, status: 'open', task: a.task ?? null, refs: list(a.refs) });
  },
  'remark.resolve'(state, a, actor) {
    const r = a.release ? relOf(state, a, actor) : state.releases.find((x) => x.thread.some((m) => m.id === a.id)) ?? relOf(state, a, actor);
    const m = r.thread.find((x) => x.id === a.id);
    if (!m || m.status == null) throw new Error('no such remark');
    if (m.status !== 'open') throw new Error(`remark ${m.id} is ${m.status}`);
    if (actor.kind === 'agent' && m.to !== actor.role) throw new Error(`remark ${m.id} is for ${m.to}`);
    m.status = 'resolved';
    m.resolution = need(a.text, 'text');
    m.resolved_by = actor.id ?? actor.kind;
    m.resolved_at = new Date().toISOString();
    // The task manager settled what a developer raised: the product owner learns how the doc missed it.
    if (m.by === 'developer' && actor.role === 'task-manager') {
      threadPost(state, r, { kind: 'lead', id: null }, 'lesson', `Developer ${m.kind === 'decision' ? 'had to decide' : 'raised'} on ${m.task ?? 'a task'}: "${m.text}" Settled: "${m.resolution}". Product owner: update your memory with how the release document missed this.`, { by: 'lead', to: 'product-owner', status: 'open', task: m.task, from: m.id });
    }
    return m;
  },
  // The owner reads videos and forms, not text: a question to them is ONE short title, ONE TSVG video that explains
  // the decisions, and ONE form with every decision in it. Nothing is sent until they press Send.
  ask(state, a, actor) {
    const r = a.release || agentOf(state, actor)?.release ? liveRel(state, a, actor) : null; // never a question for a dropped release (1.4.0 D5)
    const f = a.form ?? {};
    const title = need(a.title ?? f.title, 'title (one line: what you need the owner to decide)');
    if (title.length > 140) throw new Error('title: one line, at most 140 characters; the video explains the rest');
    const qs = Array.isArray(f.questions) ? f.questions : [];
    if (!qs.length) throw new Error('form.questions: every decision you need, in one form ([{ id, q, options, recommended, why }])');
    if (qs.length > 12) throw new Error('at most 12 decisions in one form');
    const ids = new Set();
    const form = qs.map((x, i) => {
      const id = String(x.id ?? `q${i + 1}`).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || `q${i + 1}`;
      if (ids.has(id)) throw new Error(`form: id ${id} twice`);
      ids.add(id);
      const q = need(x.q ?? x.question, `form question ${id}: q`);
      if (q.length > 160) throw new Error(`form question ${id}: at most 160 characters; explain it in the video`);
      const options = list(x.options);
      if (options.length < 2 || options.length > 5) throw new Error(`form question ${id}: 2 to 5 options`);
      for (const o of options) if (o.length > 80) throw new Error(`form question ${id}: option "${o.slice(0, 30)}..." is over 80 characters`);
      const rec = x.recommended == null ? null : Number.isInteger(x.recommended) ? x.recommended : options.indexOf(String(x.recommended));
      if (rec != null && !(rec >= 0 && rec < options.length)) throw new Error(`form question ${id}: recommended is an option index or label`);
      const why = x.why ? String(x.why) : '';
      if (why.length > 200) throw new Error(`form question ${id}: why at most 200 characters`);
      return { id, q, options, recommended: rec, why };
    });
    noPaths(actor, [title, form.map((x) => [x.q, x.options, x.why])], [a.video_src], '--video');
    const must = a.must_answer ? String(a.must_answer).trim() : null; // destructive, money or outward: no default
    const video = a.video ?? null;
    if (!video && actor.kind === 'agent') throw new Error('video is required: a TSVG video that explains the decisions (jo ask --video q.tsvg)');
    const q = { id: nextId(state, 'question', 'Q'), at: new Date().toISOString(), from: actor.role ?? actor.kind, agent: actor.id ?? null, release: r?.id ?? null, text: title, form, video, status: 'open', answer: null, answers: null, ...(must ? { must_answer: must } : {}) };
    state.questions.push(q);
    const ag = agentOf(state, actor);
    if (ag) { // the agent brings its form itself and stays in the room until it is settled
      const t = room.join(state, ag, title);
      q.talk = t.id;
      room.post(state, t, { kind: 'question', question: q.id, text: title });
    } else lead.relayQuestion(state, q);
    event(state, 'question', `${q.from} asks the owner: ${q.text}`, { release: q.release });
    const def = !must && form.every((x) => x.recommended != null);
    return { id: q.id, decisions: form.length, video, default: def ? `If the owner has not answered in ${DEFAULT_MIN} min you go on with the recommended answers; they can still change them and you are told` : must ? 'No default: it waits for the owner' : 'No default: not every decision has a recommended answer', ...(ag ? { next: 'You are in the main room with the owner now. Run `jo room wait` (Bash timeout 600000): their answer comes back there. When it says they are away, finish "waiting"; you are resumed with it. When it is settled: `jo room leave --text "what was settled"`.' } : {}) };
  },
  // The owner sends the whole form at once: an answer for every decision (an option, or their own words), and a note.
  'question.answer'(state, a, actor) {
    if (!isOwner(actor)) throw new Error('only the owner answers their questions');
    const q = state.questions.find((x) => x.id === a.question);
    if (!q) throw new Error(a.cid ? 'this question is gone (its thread was deleted)' : 'no such question');
    // From the outbox (a client id): an answer made while the form was open but delivered after the question was
    // settled is refused with the reason ("Not delivered: ..." on the page). One made after the engine went on with
    // the recommended answers (the page's "Change answers" form) goes on below like `jo answer`. When it was made:
    // args.made_at, else the time in the outbox's client id (c-<ms base 36>-...); unknown and no change: true = refused.
    if (a.cid && q.status !== 'open' && !(q.status === 'answered' && q.defaulted && (a.change === true || a.change === 'true' || madeAt(a) > Date.parse(q.answered_at)))) throw refusal(settledText(q), settledAt(q));
    const late = q.status === 'answered' && q.defaulted && !q.changed;
    if (q.status !== 'open' && !late) throw a.cid ? refusal(settledText(q), settledAt(q)) : new Error(`question ${q.id} is ${q.status}`);
    const form = q.form ?? [{ id: 'answer', q: q.text, options: q.options ?? [] }];
    let answers = a.answers ?? {};
    if (typeof answers === 'string') answers = JSON.parse(answers);
    if (a.text && form.length === 1 && answers[form[0].id] == null) answers = { [form[0].id]: a.text };
    const missing = form.filter((x) => !String(answers[x.id] ?? '').trim()).map((x) => x.id);
    if (missing.length) throw new Error(`answer every decision first: ${missing.join(', ')}`);
    const note = String(a.note ?? '').trim();
    const text = form.map((x) => `- ${x.q}\n  -> ${String(answers[x.id]).trim()}`).join('\n') + (note ? `\n\nNote from the owner: ${note}` : '');
    const at = new Date().toISOString();
    if (late) return changeDefault(state, q, form, answers, note, text, at);
    Object.assign(q, { status: 'answered', answer: text, answers: Object.fromEntries(form.map((x) => [x.id, String(answers[x.id]).trim()])), note: note || null, answered_at: at });
    state.chat.push({ id: nextId(state, 'chat', 'C'), at, from: 'owner', kind: 'answer', question: q.id, ...(q.agent ? { to: [q.agent] } : {}), text: `Answered ${form.length} decision${form.length > 1 ? 's' : ''}${note ? ' with a note' : ''}.`, attachments: [] });
    const t = room.talkOf(state, q.agent);
    if (t) Object.assign(t, { asks_at: null, owner_at: at, rung_at: null });
    else lead.say(state, `Passed your answers to ${lead.persona(q.from).toLowerCase()}.`, { kind: 'ack' });
    event(state, 'question', `The owner answered ${q.id}`, { release: q.release });
    return { question: q.id };
  },
  // The main orch (or the owner) withdraws questions; the agent waiting on them is resumed with a note.
  'question.withdraw'(state, a, actor) {
    if (actor.kind === 'agent') throw new Error('the main orch withdraws questions');
    const ids = list(a.ids);
    const qs = ids.map((id) => state.questions.find((x) => x.id === id) ?? need(null, `question ${id}`));
    for (const q of qs) Object.assign(q, { status: 'withdrawn', withdrawn_at: new Date().toISOString(), why: a.why ?? null });
    for (const ag of state.agents.filter((x) => x.status === 'waiting' && ids.includes(x.question))) {
      Object.assign(ag, { status: 'resume', question: null, next_prompt: a.prompt ?? `Your questions ${ids.join(', ')} were withdrawn${a.why ? `: ${a.why}` : ''}. Ask again if you still need them.` });
    }
    if (a.say) lead.say(state, a.say, { kind: 'ack' });
    event(state, 'question', `${ids.join(', ')} withdrawn${a.why ? `: ${a.why}` : ''}`);
    return { withdrawn: ids };
  },

  // ── the main room: an agent talks to the owner directly ───────────────────────
  'room.join'(state, a, actor) {
    const ag = agentOf(state, actor) ?? need(null, 'an agent');
    const topic = String(need(a.topic, 'topic (one line: what you need from the owner)'));
    if (topic.length > 120) throw new Error('topic: one line, at most 120 characters');
    sayable(a.text);
    noPaths(actor, [topic, a.text, a.options ?? []], [...list(a.attachments), a.video_src], '--file'); // before the room is joined
    if (room.talkOf(state, ag.id)) throw new Error('you are already in the main room: `jo room say "..."`');
    const t = room.join(state, ag, topic);
    const m = handlers['room.say'](state, a, actor);
    return { talk: t.id, message: m.message, next: m.next };
  },
  'room.say'(state, a, actor) {
    const t = room.talkOf(state, actor.id) ?? need(null, 'first `jo room join --topic "..." "your message"`: the main room');
    const text = sayable(a.text);
    const options = Array.isArray(a.options) ? a.options.map((x) => String(x).trim()).filter(Boolean) : [];
    if (options.length > 4 || options.some((o) => o.length > 60)) throw new Error('options: at most 4, 60 characters each');
    noPaths(actor, [text, options], [...list(a.attachments), a.video_src], '--file');
    const m = room.post(state, t, { kind: 'say', text, options, attachments: list(a.attachments), video: a.video ?? null });
    return { message: m.id, next: 'Need their answer? `jo room wait` (Bash timeout 600000). Settled? `jo room leave --text "what was settled"`.' };
  },
  'room.leave'(state, a, actor) {
    const t = room.talkOf(state, actor.id) ?? need(null, 'you are not in the main room; a talk');
    if (room.hasNews(state, actor.id)) throw new Error('The owner wrote something you have not read: `jo room wait` first');
    if (state.questions.some((q) => q.agent === actor.id && q.status === 'open')) throw new Error('your form is still open in the room: wait for the answer (`jo room wait`)');
    const text = sayable(a.text, 'text (what was settled, one or two lines)');
    noPaths(actor, [text], [], '--file');
    room.close(state, t, text, 'agent');
    const r = room.threadOf(state, t);
    // What the owner decided in the room must reach the team: the thread for everyone, the product owner when the product changed.
    if (r && a.product && actor.role !== 'product-owner') threadPost(state, r, actor, 'remark', `The owner decided in the main room (${t.topic}): ${text}`, { to: 'product-owner', status: 'open', task: t.task });
    else if (r) threadPost(state, r, actor, 'note', `Settled with the owner in the main room (${t.topic}): ${text}`, { task: t.task });
    return { left: t.id };
  },
  'room.close'(state, a, actor) {
    if (actor.kind === 'agent') throw new Error('an agent leaves with `jo room leave`');
    const t = room.talkOf(state, need(a.agent, 'agent')) ?? need(null, 'not in the main room; an agent');
    for (const q of state.questions.filter((x) => x.agent === t.agent && x.status === 'open')) Object.assign(q, { status: 'withdrawn', withdrawn_at: new Date().toISOString(), why: 'The owner ended the talk' });
    room.close(state, t, 'The owner ended the talk', 'owner');
    return { closed: t.id };
  },

  // ── Setup: a project starts with the Setup Agent (roles/setup.md); the lead takes no work while it is open ─────
  'setup.done'(state, a, actor, ctx = {}) {
    if (!isOwner(actor) && !(actor.kind === 'rnd' && actor.role === 'setup')) throw new Error('only the owner or the Setup Agent marks the setup done');
    // --from x.y.z: the version the project already has, so its first release continues it (1.2.8 F154). Every form
    // check comes before any git call; '' is a value and gets the same text.
    const fromGiven = a.from != null;
    const fm = fromGiven ? /^v?(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/.exec(String(a.from)) : null;
    if (fromGiven && !fm) throw exact('--from needs a version like 0.4.0');
    const from = fm ? `${fm[1]}.${fm[2]}.${fm[3]}` : null;
    const major = a.major == null || a.major === '' ? (from ? Number(fm[1]) : null) : Number(a.major);
    if (major != null && !(Number.isInteger(major) && major >= 0 && major < 1000)) throw new Error('major: a whole number (the N1 of N1.N2.N3)');
    if (from && major !== Number(fm[1])) throw exact(`--from ${from} has major ${fm[1]}, --major is ${major}: use the same major`);
    if (from && state.releases.length) throw exact(`This project already has release ${state.releases.at(-1).id}; its versions continue from there.`);
    // With a release (any stage, dropped too) the major is the project's own, nothing changes (1.2.7 M1, F152: major 1
    // was taken while patch 0.14.4 was planned). It is compared with the project's major, not with each release: after
    // a new major a project has releases of two majors (1.4.0 C2). A higher one comes from jo project update --major.
    const cur = state.major ?? 1;
    if (major != null && state.releases.length && major !== cur) throw exact(`Major ${major} does not match this project's major ${cur}. Use --major ${cur}.`);
    const fromCommit = from ? (ctx.repo ? versionCommit(ctx.repo, from) : null) : null;
    if (from && !fromCommit) throw exact('--from needs a commit to continue from; this repository has none.');
    // --qaqc-mode and --test (1.7.0 M2, M3): the Setup Agent proposes them, the owner from their own terminal may too.
    // Checked before anything is stored; then written into the project's settings.
    const settings = {};
    if (a.qaqcMode != null && a.qaqcMode !== '') {
      if (isOwner(actor) && markOffActor(actor)) throw exact(MODE_MARK_OFF);
      if (isOwner(actor) && !ownerSure(actor)) throw ownerOnly(QAQC_ONLY_OWNER, actor, 'setup.done qaqcMode');
      // The Setup Agent proposes a mode only while setup is open; once it is done the mode is the owner's (M2).
      if (!isOwner(actor) && state.setup?.done === true) throw exact(QAQC_ONLY_OWNER);
      if (!QAQC_MODES.includes(a.qaqcMode)) throw exact(QAQC_MODE_TEXT);
      settings.qaqcMode = a.qaqcMode;
    }
    if (a.test != null && a.test !== '') {
      if (typeof a.test !== 'string' || !a.test.trim() || a.test.length > TEST_MAX || /[\r\n]/.test(a.test)) throw exact(TEST_TEXT);
      settings.test = a.test;
    }
    if (settings.qaqcMode === 'quick' && !(settings.test ?? ctx.cfg?.test)) throw exact(quickNeedsTest(ctx.cfg?.projectId ?? 'alpha'));
    if (Object.keys(settings).length && ctx.cfg?.home && ctx.cfg?.projectId) {
      updateProject(ctx.cfg.home, ctx.cfg.projectId, { settings });
      Object.assign(ctx.cfg, settings); // the engine's own settings of this project, from the next job on
    }
    state.setup = { done: true, at: new Date().toISOString(), by: actor.kind === 'rnd' ? actor.id : 'owner', summary: String(a.summary ?? '').slice(0, 2000) || null, ...(major != null ? { major } : {}), ...(from ? { from, fromCommit } : {}), ...settings };
    if (major != null) state.major = major;
    return state.setup;
  },
  'setup.reopen'(state, a, actor) {
    if (!isOwner(actor)) throw new Error('only the owner opens the setup again');
    state.setup = { ...(state.setup ?? {}), done: false, reopened_at: new Date().toISOString() };
    return state.setup;
  },

  // ── R&D: The owner's own chatbot, outside the release team (lib/rnd.mjs) ─────
  'rnd.new'(state, a, actor) {
    if (!isOwner(actor) && actor.kind !== 'main') throw new Error('only the owner talks to R&D');
    return rnd.newSession(state, a.title);
  },
  'rnd.send'(state, a, actor) {
    if (!isOwner(actor) && actor.kind !== 'main') throw new Error('only the owner talks to R&D');
    const text = String(need(a.text, 'text')).trim();
    if (text.length > rnd.TEXT_MAX) throw new Error(`at most ${rnd.TEXT_MAX} characters`);
    // setup: the one Setup Agent thread of this project (made on the first message)
    const setup = a.setup === true || a.setup === 'true';
    const s = a.session ? rnd.rndOf(state).sessions.find((x) => x.id === a.session) ?? need(null, 'an existing session')
      : setup ? rnd.rndOf(state).sessions.find((x) => x.role === 'setup' && !x.deleting) ?? rnd.newSession(state, 'Setup', 'setup')
      : rnd.newSession(state);
    s.title ??= text.replace(/\s+/g, ' ').slice(0, rnd.TITLE_MAX);
    const m = rnd.post(state, s, 'owner', text, { attachments: list(a.attachments), sent: false });
    return { session: s.id, message: m.id };
  },
  'rnd.rename'(state, a, actor) {
    if (!isOwner(actor) && actor.kind !== 'main') throw new Error('only the owner renames R&D sessions');
    const s = rnd.rndOf(state).sessions.find((x) => x.id === a.session) ?? need(null, 'an existing session');
    s.title = String(need(a.title, 'title')).trim().slice(0, rnd.TITLE_MAX);
    return { session: s.id, title: s.title };
  },
  // Bookmarked threads sit on top of the list in the owner's own order .
  'rnd.pin'(state, a, actor) {
    if (!isOwner(actor) && actor.kind !== 'main') throw new Error('only the owner bookmarks R&D threads');
    const all = rnd.rndOf(state).sessions;
    const s = all.find((x) => x.id === a.session) ?? need(null, 'an existing session');
    const on = a.pinned !== false && a.pinned !== 'false';
    s.pinned = on ? (s.pinned ?? Math.max(0, ...all.map((x) => x.pinned ?? 0)) + 1) : null;
    return { session: s.id, pinned: s.pinned };
  },
  'rnd.order'(state, a, actor) {
    if (!isOwner(actor) && actor.kind !== 'main') throw new Error('only the owner orders R&D threads');
    const all = rnd.rndOf(state).sessions;
    const ids = list(a.ids);
    const pinned = all.filter((x) => x.pinned != null);
    if (ids.length !== pinned.length || !pinned.every((x) => ids.includes(x.id))) throw new Error('ids: every bookmarked thread, once, in the new order');
    ids.forEach((id, i) => { all.find((x) => x.id === id).pinned = i + 1; });
    return { order: ids };
  },
  // Folders: the owner sorts threads into named groups. A thread is in at most one; deleting a folder keeps its threads.
  'rnd.folder.new'(state, a, actor) {
    if (!isOwner(actor) && actor.kind !== 'main') throw new Error('only the owner makes folders');
    const r = rnd.rndOf(state);
    const name = String(need(a.name, 'name')).trim().slice(0, rnd.TITLE_MAX);
    r.folders ??= [];
    if (r.folders.some((f) => f.name === name)) throw new Error(`folder ${name} exists`);
    r.folders.push({ name, open: true });
    return { folders: r.folders.map((f) => f.name) };
  },
  'rnd.folder.rename'(state, a, actor) {
    if (!isOwner(actor) && actor.kind !== 'main') throw new Error('only the owner renames folders');
    const r = rnd.rndOf(state);
    const f = (r.folders ?? []).find((x) => x.name === a.from) ?? need(null, 'an existing folder');
    const to = String(need(a.to, 'to')).trim().slice(0, rnd.TITLE_MAX);
    if (to !== f.name && r.folders.some((x) => x.name === to)) throw new Error(`folder ${to} exists`);
    for (const x of r.sessions) if (x.folder === f.name) x.folder = to;
    f.name = to;
    return { folder: to };
  },
  'rnd.folder.delete'(state, a, actor) {
    if (!isOwner(actor) && actor.kind !== 'main') throw new Error('only the owner deletes folders');
    const r = rnd.rndOf(state);
    const i = (r.folders ?? []).findIndex((x) => x.name === a.name);
    if (i < 0) throw new Error('no such folder');
    for (const x of r.sessions) if (x.folder === a.name) x.folder = null;
    r.folders.splice(i, 1);
    return { deleted: a.name };
  },
  'rnd.folder.open'(state, a, actor) {
    if (!isOwner(actor) && actor.kind !== 'main') throw new Error('only the owner folds folders');
    const f = (rnd.rndOf(state).folders ?? []).find((x) => x.name === a.name) ?? need(null, 'an existing folder');
    f.open = a.open !== false && a.open !== 'false';
    return { folder: f.name, open: f.open };
  },
  'rnd.move'(state, a, actor) {
    if (!isOwner(actor) && actor.kind !== 'main') throw new Error('only the owner moves threads');
    const r = rnd.rndOf(state);
    const s = r.sessions.find((x) => x.id === a.session) ?? need(null, 'an existing session');
    const to = a.folder == null || a.folder === '' ? null : String(a.folder);
    if (to && !(r.folders ?? []).some((f) => f.name === to)) r.folders = [...(r.folders ?? []), { name: to.slice(0, rnd.TITLE_MAX), open: true }];
    s.folder = to;
    return { session: s.id, folder: to };
  },
  'rnd.stop'(state, a, actor) {
    if (!isOwner(actor) && actor.kind !== 'main') throw new Error('only the owner stops R&D');
    const s = rnd.rndOf(state).sessions.find((x) => x.id === a.session) ?? need(null, 'an existing session');
    if (s.status !== 'running') throw new Error(`${s.id} is not working`);
    s.stop = true;
    return { session: s.id, stopping: true };
  },
  'rnd.delete'(state, a, actor) {
    if (!isOwner(actor) && actor.kind !== 'main') throw new Error('only the owner deletes R&D sessions');
    const s = rnd.rndOf(state).sessions.find((x) => x.id === a.session) ?? need(null, 'an existing session');
    s.deleting = true; // the engine stops its run and removes its clone on the next tick
    return { session: s.id, deleting: true };
  },

  // ── jo attach: files from a thread session to the owner (1.3.0 F3, 1.3.1 J1 to J3) ─────
  // A thread session (R&D, Main agent, Setup Agent) gives the owner files: one message of it in its thread, the files
  // as chips, copied into state/media at once so a later delete does not break them (1.3.0 F3).
  attach(state, a, actor, ctx = {}) {
    const s = actor.kind === 'rnd' && rnd.rndOf(state).sessions.find((x) => x.id === actor.id && !x.deleting);
    if (!s) throw exact(ATTACH_ONLY);
    const given = (Array.isArray(a.paths) ? a.paths : a.paths == null || a.paths === '' ? [] : [a.paths]).map(String).filter(Boolean);
    if (given.length > ATTACH_MAX) throw exact(`At most ${ATTACH_MAX} files per jo attach`);
    if (!given.length) throw exact('jo attach <path> [<path>...]: name the files to attach');
    const text = String(a.text ?? '').trim();
    if (text.length > room.SAY_MAX) throw new Error(`${text.length} characters: at most ${room.SAY_MAX}. One line; the files say the rest`);
    const files = given.map((f) => attachable(ctx.cfg, s, f));
    noPaths(actor, [text], files.map((x) => x.real), 'jo attach');
    const copies = ctx.cfg ? storeAttached(path.join(ctx.cfg.stateDir, 'media'), files) : [];
    (s.attachedTurn ??= []).push(...files.map((x) => x.real), ...copies);
    const m = rnd.post(state, s, 'rnd', text, { attachments: copies, kind: 'attach' });
    return { message: m.id, files: copies.length };
  },

  // ── R&D messages to a Lead room (1.2.0 R1 to R7): an R&D thread writes, only the owner sends it on ─────
  // The message waits in this project's leadMessages until the owner approves it on the page; then the engine puts
  // it in the target project's Lead room (ctx.lead.deliver, lib/engine.mjs), where the lead takes it like the
  // owner's own feature or bug. Nothing is delivered without the owner (gate G1).
  'lead.message'(state, a, actor, ctx = {}) {
    const s = rndThread(state, actor, ctx);
    const to = a.to === '.' ? ctx.lead?.self.id : String(a.to ?? '').trim();
    const target = to && ctx.lead?.project(to);
    if (!target || target.archived) throw new Error(`No project ${to || "''"} to send to (jo project list shows them).`);
    const text = leadText(a.text);
    const kind = leadKind(a.kind);
    const files = leadFiles(a.files, ctx.cfg ? rnd.cloneOf(ctx.cfg, s) : null);
    noPaths(actor, [text], files, '--file');
    const msgs = (state.leadMessages ??= []);
    const waiting = msgs.filter((m) => m.status === 'waiting');
    if (waiting.length >= LM_WAITING_MAX) throw new Error(`${LM_WAITING_MAX} messages already wait for the owner; send more once they are decided.`);
    const same = waiting.find((m) => m.to === target.id && m.text === text);
    if (same) throw new Error(`The same message to ${target.id} already waits (${same.id}).`);
    const id = nextId(state, 'leadMessage', 'RM'); // one counter per project, in state.seq: an id is never used again
    const at = new Date().toISOString();
    const copies = files.length ? copyFiles(files, path.join(ctx.cfg.stateDir, 'media'), at) : []; // what the clone holds now, not later
    msgs.push({ id, thread: s.id, agent: actor.id, to: target.id, toName: target.name, kind, text, files: copies, status: 'waiting', at, decidedAt: null, reason: null, edited: false, original: null, deliveredAs: null });
    event(state, 'lead-message', `${s.id} wrote ${id} to ${target.name}'s Lead room (${kind}); it waits for the owner`);
    return { id, status: 'waiting', to: target.id, note: 'Waits for the owner to approve it on the page. You are told the outcome.' };
  },
  'lead.list'(state, a, actor, ctx = {}) {
    rndThread(state, actor, ctx);
    return { messages: (state.leadMessages ?? []).slice(-LM_LIST_MAX).map((m) => ({ id: m.id, thread: m.thread, to: m.to, kind: m.kind, status: m.status, at: m.at, decidedAt: m.decidedAt, deliveredAs: m.deliveredAs })) };
  },
  // Approve, or Edit then approve (text and kind given). The page sends it with its cid, so a double click or a retry
  // is answered by server.mjs once() and delivers once.
  'lead.approve'(state, a, actor, ctx = {}) {
    if (!isOwner(actor)) throw new Error(LM_ONLY_OWNER);
    const m = undecided(state, a.id);
    const text = a.text == null ? m.text : leadText(a.text);
    const kind = a.kind == null ? m.kind : leadKind(a.kind);
    const target = ctx.lead?.project(m.to);
    if (!target || target.archived) throw new Error(`${target?.name ?? m.toName ?? m.to} is archived; the message cannot be delivered.`);
    const edited = text !== m.text || kind !== m.kind;
    const s = rnd.rndOf(state).sessions.find((x) => x.id === m.thread);
    const self = ctx.lead.self;
    const have = ctx.lead.find(m.to, m.id); // delivered before a restart: marked sent, never refused
    if (!have && target.setupOpen) throw exact(`Setup isn't done yet in ${target.name}. Approve this again once it is.`); // 1.2.7 G5: the card waits
    const item = have ?? ctx.lead.deliver(m.to, { kind, text, files: m.files, via: { project: self.id, name: self.name, thread: m.thread, title: s?.title ?? null, id: m.id, edited } });
    markSent(state, m, item, target.name);
    return { id: m.id, status: 'sent', to: m.to, deliveredAs: item.id, edited: m.edited };
  },
  'lead.reject'(state, a, actor) {
    if (!isOwner(actor)) throw new Error(LM_ONLY_OWNER);
    const m = undecided(state, a.id);
    const reason = String(a.reason ?? '').trim();
    if (reason.length > LM_REASON_MAX) throw new Error(`The reason is ${reason.length} characters; at most ${LM_REASON_MAX}.`);
    Object.assign(m, { status: 'rejected', decidedAt: new Date().toISOString(), reason: reason || null });
    outcome(state, m, `${m.id} rejected${reason ? `: ${reason}` : ''}`);
    event(state, 'lead-message', `The owner rejected ${m.id}${reason ? `: ${reason}` : ''}`);
    return { id: m.id, status: 'rejected', reason: m.reason };
  },

  // Orch-wide settings are a home command (lib/home.mjs); an agent's `jo settings set` lands here by its token.
  'settings.set'(state, a, actor) {
    if (actor.kind !== 'owner') throw new Error('Only the owner changes orch-wide settings.');
    throw new Error('orch-wide settings are set on home: jo settings set <key> <value>');
  },

  // ── read-aloud: which voice the speaker button uses (lib/tts.mjs) ───────
  'tts.set'(state, a, actor) {
    if (!isOwner(actor) && actor.kind !== 'main') throw new Error('only the owner picks the voice');
    return tts.setSettings(state, a);
  },

  // ── task manager ──────────────────────────────────────────────────────────
  // At every release end the task manager tells the whole story as one TSVG video (owner feedback).
  'release.story'(state, a, actor) {
    allow(actor, 'task-manager');
    const r = relOf(state, a, actor);
    if (!['achieved', 'patched'].includes(r.stage)) throw new Error(`${r.id} has not ended (it is in ${r.stage})`);
    const video = need(a.video, 'video (jo release story --video story.tsvg)');
    const text = need(a.text, 'text (one line: how the release went)');
    if (text.length > 300) throw new Error('text: one line, at most 300 characters; the video tells the rest');
    r.story = { video, text, at: new Date().toISOString(), agent: actor.id ?? null };
    // The release thread only, with the video as its chip (1.7.0 N4, 1.7.1 K4): no Lead room message, so no unread
    // and no bell. The release view's card "How <v> went" draws r.story; the status Last line names the release.
    threadPost(state, r, actor, 'note', `The story of ${r.id}: ${text}`, { video });
    event(state, 'story', `${r.id}: the release story is ready`, { release: r.id });
    return { release: r.id, video };
  },
  'task.add'(state, a, actor, ctx = {}) {
    allow(actor, 'task-manager');
    const r = liveRel(state, a, actor);
    if (isQuickRel(r, ctx)) throw quickNo(r, 'it has one task, T1.'); // also --blocker (Q9)
    if (!['tasking', 'build'].includes(r.stage)) throw new Error(`${r.id} is in ${r.stage}; tasks are made while tasking`);
    checkPaths(list(a.paths), ctx.repo);
    if (r.stage !== 'build') return addTask(state, r, a, actor);
    // Scope is frozen once the build starts (owner feedback: 5.0.0 grew from 10 to 31 tasks mid-build). A new task
    // must be a blocker: a row of the release document that cannot ship without it. Anything else goes to `jo later`.
    const why = a.blocker ? String(a.blocker).trim() : '';
    if (!why) throw new Error(`${r.id} is building: its scope is frozen. Put new work in the next release with \`jo later add --title ... --why ...\`; add a task here only with --blocker "the row that cannot ship without it"`);
    const added = r.tasks.filter((t) => t.added_in === 'build').length;
    if (added >= BUILD_ADDS) throw new Error(`${r.id} already took ${added} blocker tasks while building (limit ${BUILD_ADDS}). Put it in \`jo later add\`, or ask the owner in the main room whether ${r.id} should wait for it`);
    const t = addTask(state, r, a, actor);
    Object.assign(t, { added_in: 'build', blocker: why });
    threadPost(state, r, actor, 'note', `${t.id} added while building (blocker ${added + 1}/${BUILD_ADDS}): ${why}`, { task: t.id });
    return t;
  },
  // Work that is real but not needed to ship this release: it waits for the next release's plan.
  'later.add'(state, a, actor) {
    allow(actor, 'product-owner', 'task-manager', 'developer', 'qaqc');
    const r = relOf(state, a, actor);
    r.later ??= [];
    const item = { id: `L${r.later.length + 1}`, at: new Date().toISOString(), by: actor.role ?? actor.kind, agent: actor.id ?? null, title: need(a.title, 'title'), why: a.why ?? '', refs: list(a.refs), taken: null };
    if (item.title.length > 160) throw new Error('title: one line, at most 160 characters; details in --why');
    r.later.push(item);
    threadPost(state, r, actor, 'note', `Later (next release): ${item.title}${item.why ? ` (${item.why})` : ''}`, { refs: item.refs });
    return item;
  },
  'task.update'(state, a, actor, ctx = {}) {
    allow(actor, 'task-manager');
    const r = liveRel(state, a, actor);
    const t = r.tasks.find((x) => x.id === a.id);
    if (!t) throw new Error('no such task');
    if (t.status === 'doing') throw new Error(`${t.id} is being built; wait for it`);
    if (a.paths != null) checkPaths(list(a.paths), ctx.repo); // before anything of the task changes
    for (const k of ['title', 'desc', 'accept']) if (a[k] != null) t[k] = a[k];
    if (a.paths != null) t.paths = list(a.paths);
    if (a.deps != null) {
      const deps = list(a.deps);
      checkTree(r.tasks.map((x) => (x === t ? { ...t, deps } : x)));
      noChain(r, t, deps.filter((d) => !t.deps.includes(d))); // only new waits are checked
      noFinale(r, { ...t, deps });
      t.deps = deps;
    }
    if (t.status === 'rejected' || t.status === 'failed') { t.status = 'todo'; t.attempts = 0; }
    t.reworked = (t.reworked ?? 0) + 1;
    return t;
  },
  'qaqc.plan'(state, a, actor, ctx = {}) {
    allow(actor, 'task-manager');
    const r = liveRel(state, a, actor);
    // The aspects of the release's mode (1.7.0 M9): Full both, Normal behaviour only, Quick none.
    const mode = modeOf(r, ctx.cfg);
    if (mode === 'quick') throw quickNo(r, 'it has no QAQC plan; the test command checks it');
    const aspects = need(a.aspects, 'aspects');
    if (!Array.isArray(aspects) || !aspects.length) throw new Error('aspects: [{ id, title, why }]');
    // Exactly the aspects of the mode (1.5.0 A1, owner C95), checked in this order before anything is stored.
    const ids = aspects.map((x) => x?.id);
    const odd = ids.findIndex((id) => !ASPECTS.includes(id));
    if (odd >= 0) throw exact(`aspect "${ids[odd] ?? ''}" is not one of behaviour, security: QAQC has two aspects`);
    if (mode === 'normal' && (ids.includes('security') || !ids.includes('behaviour'))) throw exact(`${r.id} is Normal: the QAQC plan has one aspect, behaviour`);
    if (mode === 'full' && !ASPECTS.every((id) => ids.includes(id))) throw exact('the QAQC plan needs both aspects: behaviour and security');
    const twice = ids.find((id, i) => ids.indexOf(id) !== i);
    if (twice) throw exact(`aspect "${twice}" is listed twice`);
    const plan = aspects.map((x) => ({ id: x.id, title: need(String(x.title ?? '').trim(), 'title'), why: need(String(x.why ?? '').trim(), 'why') }));
    r.qaqcPlan = plan;
    return r.qaqcPlan;
  },

  // The release operations: what must change in production once QAQC passes (servers to update, the DMG and APK to
  // rebuild, buckets to refresh). Planned by the task manager, run by a developer in the deploy stage (owner feedback).
  'ops.plan'(state, a, actor, ctx = {}) {
    allow(actor, 'task-manager');
    const r = liveRel(state, a, actor);
    if (isQuickRel(r, ctx)) throw quickNo(r, 'it has no release operations.'); // Q9
    if (!['tasking', 'build', 'qaqc'].includes(r.stage)) throw new Error(`${r.id} is in ${r.stage}; operations are planned before they run`);
    if (a.none) {
      if (r.ops?.some((o) => o.status === 'done')) throw new Error('some operations already ran');
      r.ops = [];
      r.ops_none = String(a.none).trim();
      return { release: r.id, ops: [], none: r.ops_none };
    }
    const ops = need(a.ops, 'ops');
    if (!Array.isArray(ops) || !ops.length) throw new Error('ops: [{ title, what, verify }] (or --none "why nothing changes in production")');
    // restart: true marks a "Restart due" operation (1.7.0 N3): once done, the status and the bell say so until the
    // engine restarts. Absent = false; anything but a boolean is refused before anything is stored.
    ops.forEach((o, i) => { if (o && o.restart !== undefined && typeof o.restart !== 'boolean') throw exact(`operation ${i + 1}: restart is true or false.`); });
    r.ops = ops.map((o, i) => ({ id: o.id ?? `O${i + 1}`, title: need(o.title, 'title'), what: need(o.what, 'what (the exact server, build or bucket, and the command)'), verify: o.verify ?? '', ...(o.restart === true ? { restart: true } : {}), status: 'todo', note: null, at: null }));
    r.ops_none = null;
    return { release: r.id, ops: r.ops.map((o) => o.id) };
  },
  'ops.done'(state, a, actor) { return opMark(state, a, actor, 'done'); },
  'ops.fail'(state, a, actor) { return opMark(state, a, actor, 'failed'); },

  // ── developer team ────────────────────────────────────────────────────────
  // A Quick release's T1 is done with the files it changed (1.7.0 Q3): they are what the lead commits once the test
  // command passes. The jo task add path texts, word for word. A second done (after a failed test) replaces the list.
  'task.done'(state, a, actor, ctx = {}) {
    allow(actor, 'developer');
    const r = liveRel(state, a, actor);
    const t = r.tasks.find((x) => x.id === (a.task ?? agentOf(state, actor)?.task));
    if (!t) throw new Error('no such task');
    const paths = list(a.paths);
    const given = a.paths != null && a.paths !== '' && a.paths !== true;
    if (!isQuickRel(r, ctx)) {
      if (given) throw exact('--paths is only for a Quick release\'s T1; tasks own their paths from jo task add.');
      throw exact('jo task done is for a Quick release\'s T1; a task of a Normal or Full release is done when your job finishes done.');
    }
    if (!paths.length) throw exact('Quick T1 needs --paths: every file it changed, by exact path.');
    checkPaths(paths, ctx.repo);
    if (r.stage !== 'build' || r.stopped) throw exact(`${r.id} is ${r.stopped ? 'stopped' : `in ${r.stage}`}: T1 is not open.`);
    if (r.testRun) throw exact(`The test command of ${r.id} is running: wait for its result.`);
    Object.assign(t, { paths, status: 'done', done_at: new Date().toISOString() });
    if (a.text) { t.remark = String(a.text); t.remark_agent = actor.id ?? null; }
    threadPost(state, r, actor, 'note', `${t.id} done: ${paths.join(', ')}${a.text ? `. ${a.text}` : ''}`, { task: t.id });
    return { task: t.id, paths };
  },
  // ── the product owner or the owner: a release's QAQC mode (1.7.0 M4-M8) ──────────────────────────────────
  'release.mode'(state, a, actor, ctx = {}) {
    const ag = agentOf(state, actor);
    const planning = state.releases.find((x) => x.stage === 'planning') ?? state.releases.findLast((x) => x.stage === 'queued');
    const given = a.version != null && a.version !== '' && a.version !== true ? String(a.version).trim().replace(/^v/, '').slice(0, 40) : null;
    const v = given ?? (ag?.role === 'product-owner' && ag.release ? ag.release : planning?.id ?? state.releases.at(-1)?.id ?? '');
    // 1: only the release's own product owner, or the owner (the owner rule; an agent claiming to be the owner, too)
    if (isOwner(actor) && markOffActor(actor)) throw exact(MODE_MARK_OFF);
    const po = actor.kind === 'agent' && actor.role === 'product-owner' && ag?.release === v;
    if (!po && !ownerSure(actor)) throw ownerOnly(`Only the product owner of ${v} or the owner sets a release's QAQC mode.`, actor, `release.mode ${v.slice(0, 20)}`);
    const r = /^\d+\.\d+\.\d+$/.test(v) ? state.releases.find((x) => x.id === v) : null;
    if (!r) throw exact(`No release ${v}.`); // 2
    if (r.stage === 'dropped') throw exact(`${r.id} was dropped.`); // 3
    if (!['queued', 'planning'].includes(r.stage)) throw exact(`${r.id} is in ${r.stage}: its QAQC mode is fixed once tasking starts.`); // 4
    const mode = a.mode;
    if (!QAQC_MODES.includes(mode)) throw exact('QAQC mode is quick, normal or full.'); // 5
    const why = typeof a.why === 'string' ? a.why.trim() : '';
    if (!why || why.length > MODE_WHY_MAX || /[\r\n]/.test(why)) throw exact(`--why needs one line on the risk, up to ${MODE_WHY_MAX} characters.`); // 6
    const asked = list(a.risks ?? a.risk);
    const odd = asked.find((w) => !RISKS.includes(w));
    if (odd != null) throw exact(`risk "${odd.slice(0, 40)}" is not one of ${RISKS.join(', ')}`); // 7
    const risks = RISKS.filter((w) => asked.includes(w) || (r.qaqcMode?.risks ?? []).includes(w)); // only ever added
    if (risks.length && mode !== 'full') throw exact(`${r.id} touches ${risks[0]}: it is always Full.`); // 8
    const parent = r.kind === 'patch' ? state.releases.find((x) => x.id === r.parent) : null;
    const kept = parent ? modeOf(parent, ctx.cfg) : null; // what the patch kept from its release (M8)
    if (kept && modeRank(mode) < modeRank(kept)) throw exact(`${r.id} is a patch of ${r.parent}: it keeps ${MODE_WORD[kept]} or goes higher.`); // 9
    const def = defaultMode(ctx.cfg);
    if (po && modeRank(mode) < modeRank(def)) throw exact(`${MODE_WORD[mode]} is below ${ctx.cfg?.name ?? 'the project'}'s default ${MODE_WORD[def]}: only the owner can lower it, on the page or from their own terminal.`); // 10
    // 10b: a mode the owner set on this release is a floor for its product owner too (else it could undo the owner's raise).
    if (po && r.qaqcMode?.by === 'owner' && modeRank(mode) < modeRank(r.qaqcMode.mode)) throw exact(`${MODE_WORD[mode]} is below the owner's ${MODE_WORD[r.qaqcMode.mode]} for ${r.id}: only the owner can lower it, on the page or from their own terminal.`);
    if (mode === 'quick' && !ctx.cfg?.test) throw exact(`Quick needs the project's test command: the owner sets it in Settings > QAQC (jo project update ${ctx.cfg?.projectId ?? 'alpha'} --test "npm test").`); // 11
    const by = po ? 'product-owner' : 'owner';
    r.qaqcMode = { mode, why, risks, by, at: new Date().toISOString() };
    if (mode === 'quick') r.testMax ??= 3;
    lead.post(state, r, `QAQC mode of ${r.id}: ${MODE_WORD[mode]}${risks.length ? `, touches ${risks.join(', ')}` : ''} (set by the ${by === 'owner' ? 'owner' : 'product owner'}). Why: ${why}${/[.!?]$/.test(why) ? '' : '.'}`);
    event(state, 'release', `${r.id} QAQC mode ${mode} by the ${by === 'owner' ? 'owner' : 'product owner'}`, { release: r.id });
    return { release: r.id, qaqcMode: r.qaqcMode, line: `${r.id} QAQC: ${MODE_WORD[mode]}${risks.length ? ` · touches ${risks.join(', ')}` : ''}` };
  },
  // The owner's Try again on a stopped Quick release (1.7.0 Q7): 3 more tries, the test command at once.
  'release.retry'(state, a, actor, ctx = {}) {
    if (isOwner(actor) && markOffActor(actor)) throw exact(RETRY_MARK_OFF);
    if (!ownerSure(actor)) throw ownerOnly(RETRY_ONLY_OWNER, actor, `release.retry ${String(a.version ?? '').slice(0, 20)}`);
    const v = a.version != null && a.version !== '' && a.version !== true ? String(a.version).trim().replace(/^v/, '').slice(0, 40) : state.releases.find((x) => x.stopped && x.stage !== 'dropped')?.id ?? '';
    const r = /^\d+\.\d+\.\d+$/.test(v) ? state.releases.find((x) => x.id === v) : null;
    if (!r) throw exact(`No release ${v}.`);
    if (r.stage === 'dropped') throw exact(`${r.id} was dropped.`);
    if (!r.stopped) throw exact(`${r.id} is not stopped.`);
    if (!ctx.cfg?.test) throw exact('No test command: set one in Settings > QAQC first.');
    const n = lead.retryTests(state, ctx.cfg, r);
    const line = `${r.id} goes on: test command now (try ${n} of ${r.testMax}).`;
    lead.post(state, r, line);
    event(state, 'release', `${r.id} retried by the owner (try ${n} of ${r.testMax})`, { release: r.id });
    return { release: r.id, try: n, of: r.testMax, line };
  },
  'task.reject'(state, a, actor) {
    allow(actor, 'developer');
    const r = liveRel(state, a, actor);
    const t = r.tasks.find((x) => x.id === (a.task ?? agentOf(state, actor)?.task));
    if (!t) throw new Error('no such task');
    t.status = 'rejected';
    t.agent = null;
    threadPost(state, r, actor, 'remark', `${t.id} cannot be built as written: ${need(a.why, 'why')}`, { to: 'task-manager', status: 'open', task: t.id });
    return t;
  },
  'task.remark'(state, a, actor) {
    allow(actor, 'developer');
    const r = relOf(state, a, actor);
    const t = r.tasks.find((x) => x.id === (a.task ?? agentOf(state, actor)?.task));
    if (!t) throw new Error('no such task');
    t.remark = need(a.text, 'text');
    t.remark_agent = actor.id ?? null;
    return { task: t.id };
  },

  // ── QAQC team ─────────────────────────────────────────────────────────────
  'qaqc.verdict'(state, a, actor) {
    allow(actor, 'qaqc');
    const ag = agentOf(state, actor);
    const r = liveRel(state, a, actor);
    const run = r.qaqc.find((q) => q.agent === ag?.id);
    if (!run) throw new Error('no QAQC run of yours on this release');
    if (!['pass', 'fail'].includes(a.verdict)) throw new Error('verdict is pass or fail');
    // Every check before anything is stored (1.5.0 G1-G4): a refused verdict changes nothing.
    const given = Array.isArray(a.failures) ? a.failures : a.failures == null ? [] : need(null, 'failures: a list');
    const checked = given.map((f, i) => checkFinding(state, r, f, i + 1, { grade: true }));
    const firstReal = checked.findIndex(isReal);
    if (a.verdict === 'fail' && firstReal < 0) throw exact('a fail needs at least one real failure (broken, data or security); the others go to jo later: send --verdict pass');
    if (a.verdict === 'pass' && firstReal >= 0) throw exact(`failure ${firstReal + 1} is real (${checked[firstReal].kind}): send --verdict fail`);
    Object.assign(run, { verdict: a.verdict, summary: a.summary ?? null, doc: a.doc ?? null, metrics: a.metrics ?? null });
    run.failures = checked.map((f) => (f.real ? stored(state, f, run.aspect) : fileLater(state, r, run, actor, f)));
    const real = run.failures.filter(isReal);
    threadPost(state, r, actor, 'qaqc', `${run.title}: ${a.verdict.toUpperCase()}. ${a.summary ?? ''}${real.length ? ` Failures: ${real.map((f) => `[${f.kind}] ${f.title}`).join('; ')}` : ''}`.trim(), { aspect: run.aspect, refs: a.doc ? [a.doc] : [] });
    const later = run.failures.filter((f) => f.later);
    if (later.length) threadPost(state, r, actor, 'qaqc', laterLine(run, later), { aspect: run.aspect });
    return run;
  },
  'bug.confirm'(state, a, actor) {
    allow(actor, 'qaqc');
    const ag = agentOf(state, actor);
    const m = state.chat.find((x) => x.id === (a.chat ?? ag?.chat));
    if (!m) throw new Error('no such bug report');
    const r = liveRel(state, a, actor);
    const given = Array.isArray(a.failures) ? a.failures : [];
    // kind as in a verdict (G1, G2); severity and pass/fail do not apply: the owner reported it, so it opens a patch
    // whatever its kind (1.5.0 G8).
    const checked = given.map((f, i) => checkFinding(state, r, f, i + 1, { grade: false }));
    if (!checked.length) throw new Error('list what is broken (failures)');
    m.failures = checked.map((f) => stored(state, f, 'owner'));
    m.confirmed = r.id;
    return { bug: m.id, release: r.id };
  },

  // ── the main orch (repairs) ───────────────────────────────────────────────
  'escalation.close'(state, a, actor) {
    if (actor.kind === 'agent') throw new Error('the main orch closes escalations');
    const e = state.escalations.find((x) => x.id === a.id);
    if (!e) throw new Error('no such escalation');
    Object.assign(e, { status: 'closed', fix: a.text ?? null, closed_at: new Date().toISOString() });
    event(state, 'escalation', `${e.id} closed${a.text ? `: ${a.text}` : ''}`);
    return e;
  },
  // A one-off job for a persona, outside the stages: fix a document, redo a video (owner feedback: "fix the current
  // doc by spawning the agent"). The engine starts it like any job; with --doc it is done only when every page of
  // that document has its video.
  'agent.spawn'(state, a, actor) {
    if (actor.kind === 'agent') throw new Error('the main orch or the owner spawns agents');
    const role = need(a.role, 'role');
    if (!['product-owner', 'task-manager', 'developer', 'qaqc'].includes(role)) throw new Error(`role: product-owner, task-manager, developer or qaqc (not ${role})`);
    const r = a.release ? mustRelease(state, a.release) : null;
    if (r?.stage === 'dropped') throw exact(`${r.id} was dropped.`); // no job of any kind for it (1.4.0 D5)
    state.spawns ??= [];
    const sp = { id: `S${state.spawns.length + 1}`, role, release: r?.id ?? null, prompt: need(a.prompt, 'prompt (what the job is)'), doc: a.doc ?? null, status: 'new', agent: null, at: new Date().toISOString() };
    state.spawns.push(sp);
    event(state, 'agent', `${sp.id}: ${role} spawned for ${sp.prompt.slice(0, 120)}`, { release: sp.release });
    return { spawn: sp.id };
  },
  'agent.retry'(state, a, actor) {
    if (actor.kind === 'agent') throw new Error('the main orch retries agents');
    const ag = state.agents.find((x) => x.id === a.agent);
    if (!ag) throw new Error('no such agent');
    if (ag.release && state.releases.find((r) => r.id === ag.release)?.stage === 'dropped') throw exact(`${ag.release} was dropped; its agents do not run again.`);
    if (!['failed', 'timeout', 'crashed', 'resume'].includes(ag.status)) throw new Error(`agent is ${ag.status}`);
    Object.assign(ag, { status: 'resume', resumes: 0, reopened: 0, next_prompt: a.text ?? null });
    event(state, 'agent', `${ag.id} retried by the main orch`);
    return { agent: ag.id };
  },
  'release.git'(state, a, actor) { // the main orch retries a commit or a ship that failed
    if (actor.kind === 'agent') throw new Error('the main orch retries git steps');
    const r = mustRelease(state, need(a.release, 'release'));
    if (r.stage === 'dropped') throw exact(`${r.id} was dropped.`); // nothing in git for it (1.4.0 D4)
    const g = r.git?.[need(a.step, 'step (build or ship)')];
    if (!g) throw new Error(`${r.id} has no ${a.step} step`);
    Object.assign(g, { status: 'due', error: null });
    return { release: r.id, step: a.step };
  },
  'release.stage'(state, a, actor) {
    if (actor.kind === 'agent') throw new Error('the main orch forces stages');
    const r = mustRelease(state, need(a.release, 'release'));
    // A drop is the owner's, with its reason and its stops (1.4.0 D2); a dropped release stays as it is (D5).
    if (r.stage === 'dropped') throw exact(`${r.id} was dropped; a dropped release does not change stage.`);
    if (a.stage === 'dropped') throw exact(`Use jo release drop ${r.id} --why "..." to drop a release.`);
    setStage(state, r, need(a.stage, 'stage'), a.why ?? 'forced by the main orch');
    return { release: r.id, stage: r.stage };
  },

  // A project agent's token sends project.update here (lib/engine.mjs routes a root call by its token): a new major is
  // the owner's (1.4.0 M1), everything else the owner's or the Main agent's, on home.
  'project.update'(state, a, actor) {
    // A tokenless sender with the agent mark off gets the mark-off text here too, as on home (1.8.0 C6, F200).
    if (a.settings && typeof a.settings === 'object' && 'qaqcMode' in a.settings && markOffActor(actor)) throw exact(MODE_MARK_OFF);
    if (a.settings && typeof a.settings === 'object' && 'qaqcMode' in a.settings) throw ownerOnly(QAQC_ONLY_OWNER, actor, `project.update qaqcMode ${String(a.id ?? '').slice(0, 40)}`); // 1.7.0 M2
    if (a.settings && typeof a.settings === 'object' && 'major' in a.settings) throw ownerOnly(MAJOR_ONLY_OWNER, actor, `project.update major ${String(a.id ?? '').slice(0, 40)}`);
    throw new Error('only the owner or the Main agent changes projects');
  },
  // project.import from a project agent's token lands here too: never theirs; with a qaqcMode in the folder's config
  // the refusal is the M2 text, as on home (1.7.1 K5).
  'project.import'(state, a, actor) {
    const mode = a.from != null ? importConfig(a.from).qaqcMode : undefined;
    if (mode != null && mode !== '') throw ownerOnly(QAQC_ONLY_OWNER, actor, 'project.import qaqcMode');
    throw new Error('only the owner imports a project');
  },
  // ── the owner drops a release (1.4.0 D1-D4, D9): it stops for good and stays in the record ─────────────────
  // The owner-test runner (1.6.0 R1-R10, lib/ownertest.mjs): the engine's one runner comes in ctx.ownerTests and says
  // who may, in the order of R2. A lone apply() (no engine) has none: nothing runs.
  'ownerTest.run'(state, a, actor, ctx = {}) { return runner(ctx).run(state, a, actor, ctx); },
  'ownerTest.show'(state, a, actor, ctx = {}) { return runner(ctx).show(state, a, actor, ctx); },
  'ownerTest.list'(state, a, actor, ctx = {}) { return runner(ctx).list(state, a, actor, ctx); },
  'ownerTest.log'(state, a, actor, ctx = {}) { return runner(ctx).log(state, a, actor, ctx); },
  'release.drop'(state, a, actor, ctx = {}) {
    if (!ownerSure(actor)) throw ownerOnly(DROP_ONLY_OWNER, actor, `release.drop ${String(a.version ?? '').slice(0, 20)}`);
    if (a.version == null || String(a.version).trim() === '' || a.version === true) throw exact('jo release drop needs a version: jo release drop <version> --why "..."');
    const v = String(a.version).trim().replace(/^v/, '').slice(0, 40);
    const r = /^\d+\.\d+\.\d+$/.test(v) ? state.releases.find((x) => x.id === v) : null;
    if (!r) throw exact(`No such release: ${v}`);
    if (r.stage === 'achieved' || r.stage === 'patched') throw exact(`${r.id} is ${r.stage}: only a release that is not achieved or patched can be dropped.`);
    if (r.stage === 'dropped') throw Object.assign(refusal(`${r.id} was already dropped at ${hhmm(r.dropped?.at)}.`, r.dropped?.at), { exact: true });
    const why = typeof a.why === 'string' ? a.why.trim() : '';
    if (!why || [...why].length > DROP_WHY_MAX) throw exact(`--why needs a reason: why you drop it (1 to ${DROP_WHY_MAX} characters).`);
    const at = new Date().toISOString();
    const was = r.stage;
    // D3: every agent of the release that could still run ends, and is never resumed, adopted or started again.
    const mine = state.agents.filter((x) => x.release === r.id);
    const stopped = [];
    let talks = 0;
    for (const ag of mine.filter((x) => ['running', 'waiting', 'resume', 'queued'].includes(x.status))) {
      if (ag.status === 'running' && ag.pid && ctx.cfg) endRun(ag.pid, ctx.cfg.killGraceMs ?? 10_000);
      const t = room.talkOf(state, ag.id);
      if (t) { room.close(state, t, `${r.id} was dropped.`, 'lead'); talks += 1; }
      Object.assign(ag, { status: 'stopped', stop_reason: 'dropped', pid: null, writing: null, next_prompt: null, urgent: false, question: null, talk: null, waiting_on: null, ended_at: at });
      stopped.push(ag.id);
    }
    const ids = new Set(mine.map((x) => x.id));
    const withdrawn = [];
    for (const q of state.questions.filter((x) => x.status === 'open' && ids.has(x.agent))) {
      Object.assign(q, { status: 'withdrawn', withdrawn_at: at, why: null }); // a later answer: "this question was withdrawn at HH:MM."
      withdrawn.push(q.id);
    }
    r.stage = 'dropped';
    r.dropped = { at, why, stage: was };
    const left = ctx.repo ? uncommitted(ctx.repo, r.tasks.flatMap((t) => t.paths ?? [])) : false;
    const n = (k, one, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
    lead.post(state, r, `You dropped ${r.id} at ${hhmm(at)} (it was in ${was}). Why: ${why}${/[.!?]$/.test(why) ? '' : '.'} Stopped ${n(stopped.length, 'agent')}, withdrew ${n(withdrawn.length, 'question')}, closed ${n(talks, 'talk')}. Nothing in git changed.${left ? ' Files its tasks changed stay uncommitted in the working tree.' : ''}`);
    event(state, 'release', `${r.id} dropped by the owner (it was in ${was}): ${why}`, { release: r.id });
    ctx.log?.(`release.drop ${r.id} (${was}) by owner: ${n(stopped.length, 'agent')} stopped, ${n(withdrawn.length, 'question')} withdrawn, ${n(talks, 'talk')} closed (project ${ctx.cfg?.projectId ?? '-'})`);
    return { dropped: r.id, stage: was, at, stopped, withdrawn, talks };
  },
};

// ── R&D messages: the rules (r-d-messages.html R1, R3, R6), each refusal with its exact text ──
const runner = (ctx) => ctx.ownerTests ?? (() => { throw new Error('owner tests run in the engine'); })();
const LM_TEXT_MAX = 4000;
const LM_FILES_MAX = 5;
const LM_FILE_MB = 20;
const LM_WAITING_MAX = 10; // per sending project; a decided message frees a place
const LM_REASON_MAX = 500;
const LM_LIST_MAX = 50;
const LM_ONLY_RND = "Only a project's R&D thread sends a message to a Lead room.";
export const LM_ONLY_OWNER = 'Only the owner approves a message to a Lead room.';
export { LM_ONLY_RND };
const MB = 1024 * 1024;

/** The R&D thread behind the actor: a project's own R&D session (not the Setup Agent, not home's Main agent). */
function rndThread(state, actor, ctx) {
  const s = actor.kind === 'rnd' && !actor.role && !ctx.cfg?.isHome && rnd.rndOf(state).sessions.find((x) => x.id === actor.id && !x.deleting);
  if (!s) throw new Error(LM_ONLY_RND);
  return s;
}
function leadText(v) {
  const t = String(v ?? '').trim();
  if (!t) throw new Error('The message is empty.');
  const n = [...t].length;
  if (n > LM_TEXT_MAX) throw new Error(`The message is ${n} characters; at most ${LM_TEXT_MAX}.`);
  return t;
}
const leadKind = (v) => { if (v == null) return 'feature'; if (v !== 'feature' && v !== 'bug') throw new Error('--kind is feature or bug.'); return v; };
/** Each file as given (relative to the clone, or absolute): inside the clone, through no link that leaves it, a plain
 *  file of at most 20 MB. Returns the real paths; throws on the first one that does not fit. */
function leadFiles(v, clone) {
  const given = (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]).map((x) => String(x));
  if (given.length > LM_FILES_MAX) throw new Error(`At most ${LM_FILES_MAX} files.`);
  if (!given.length) return [];
  let real = null;
  // The clone itself must be a folder, not a link: a clone swapped for a link to ORCH_HOME would make its files "inside".
  try { if (clone && fs.lstatSync(clone).isDirectory()) real = path.join(fs.realpathSync(path.dirname(clone)), path.basename(clone)); } catch {}
  const inside = (f, dir) => f.startsWith(dir + path.sep);
  return given.map((f) => {
    const abs = clone ? path.resolve(clone, f) : null;
    if (!abs || !inside(abs, path.resolve(clone))) throw new Error(`${f} is outside your clone.`);
    let st;
    try { st = fs.lstatSync(abs); } catch { throw new Error(`${f} does not exist.`); }
    let to;
    try { to = fs.realpathSync(abs); } catch { throw new Error(`${f} does not exist.`); }
    if (!real || !inside(to, real)) throw new Error(`${f} is outside your clone.`);
    st = fs.statSync(to);
    if (!st.isFile()) throw new Error(`${f} is not a file.`);
    if (st.size > LM_FILE_MB * MB) throw new Error(`${f} is ${Math.ceil(st.size / MB)} MB; at most ${LM_FILE_MB} MB.`);
    return to;
  });
}
/** Copies files into a media folder as lm-<time>-<n>-<name> (lib/server.mjs shows <name>). Returns the copies. */
export function copyFiles(files, dir, at = new Date().toISOString()) {
  if (!files.length) return [];
  fs.mkdirSync(dir, { recursive: true });
  let t = Date.parse(at) || Date.now();
  const names = files.map((f) => path.basename(f).replace(/^lm-\d{13}-\d+-/, '').replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '').slice(0, 120) || 'file');
  const target = (i) => path.join(dir, `lm-${t}-${i + 1}-${names[i]}`);
  while (names.some((_, i) => fs.existsSync(target(i)))) t++; // two sends in one millisecond never overwrite each other
  return files.map((f, i) => { fs.copyFileSync(f, target(i), fs.constants.COPYFILE_EXCL); return target(i); });
}
function undecided(state, id) {
  const m = (state.leadMessages ?? []).find((x) => x.id === id);
  if (!m) throw new Error(`No message ${id ?? ''} here.`);
  if (m.status === 'sent') throw refusal(`${m.id} is already sent (${hhmm(m.decidedAt)}).`, m.decidedAt);
  if (m.status === 'rejected') throw refusal(`${m.id} is already rejected (${hhmm(m.decidedAt)}).`, m.decidedAt);
  return m;
}
/** The message reached the target's Lead room as `item`: the store keeps how, the R&D thread gets the line (I7). */
function markSent(state, m, item, name) {
  const edited = !!item.via?.edited;
  if (edited) Object.assign(m, { original: m.text, text: item.text, kind: item.kind });
  Object.assign(m, { status: 'sent', decidedAt: item.at ?? new Date().toISOString(), deliveredAs: item.id, edited });
  outcome(state, m, edited ? `${m.id} sent to ${name}, edited by the owner` : `${m.id} sent to ${name} as ${item.id}`);
  event(state, 'lead-message', `The owner approved ${m.id}: in ${name}'s Lead room as ${item.id}${edited ? ' (edited)' : ''}`);
}
/** The decision line in the R&D thread. It does not wake the session: lib/rnd.mjs puts it first in its next turn. */
function outcome(state, m, text) {
  const s = rnd.rndOf(state).sessions.find((x) => x.id === m.thread);
  if (s) rnd.post(state, s, 'sys', text, { kind: 'lead-outcome', lead: m.id, told: false });
}
/** After a restart between the target's chat write and the mark here: a waiting message that is already in its
 *  target's Lead room (via.id) is marked sent with that item, never delivered again (R4). The engine runs it per tick. */
export function settleDelivered(state, port) {
  let n = 0;
  for (const m of (state.leadMessages ?? []).filter((x) => x.status === 'waiting')) {
    const item = port.find(m.to, m.id);
    if (!item) continue;
    markSent(state, m, item, port.project(m.to)?.name ?? m.toName ?? m.to);
    n++;
  }
  return n;
}

// ── Files the owner gets are attached, never named by a path (1.3.0 F2, F3) ─────────────────────────────────────
// The owner reads on the page or a phone and cannot open a path on this Mac. A text the owner reads (room join, say,
// leave, a form, an R&D message to a Lead room, jo attach) that names an existing local file it does not attach is
// refused, so the agent attaches it. Checked here, so a raw /api/cmd call is refused the same as jo. Not checked:
// thread posts, remarks, task remarks, operations (agents name scratch paths there for each other).
const PATH_END = /[.,;:)\]"'`]+$/;
const PATH_START = /^[(\["'`]+/;
const shownName = (f) => path.basename(String(f)).replace(/^\d{13}-/, '').replace(/^lm-\d{13}-\d+-/, '');
const realOr = (f) => { try { return fs.realpathSync(f); } catch { return path.resolve(String(f)); } };
/** The first word of the texts that names an existing regular file not among attached (same real path, or the same
 *  file name as an attached copy), as written; null when there is none. A word counts when it starts with / or ~/
 *  (after the quotes, backticks and brackets around it): repository paths, folders, missing files, URLs and routes
 *  that are not files do not. */
export const namedPath = (texts, attached = []) => namedPaths(texts, attached)[0] ?? null;
/** Every such word, once each, in order. */
export function namedPaths(texts, attached = []) {
  const att = attached.filter(Boolean).map((f) => ({ real: realOr(f), name: shownName(f) }));
  const out = [];
  for (const t of texts.flat(Infinity)) {
    for (const raw of String(t ?? '').split(/\s+/)) {
      const w = raw.replace(PATH_START, '').replace(PATH_END, '');
      if (!(w.startsWith('/') || w.startsWith('~/')) || w.length > 4096) continue;
      const abs = w.startsWith('~/') ? path.join(os.homedir(), w.slice(2)) : w;
      let st;
      try { st = fs.statSync(abs); } catch { continue; }
      if (!st.isFile()) continue;
      const real = realOr(abs);
      if (att.some((x) => x.real === real || x.name === path.basename(abs)) || out.includes(w)) continue;
      out.push(w);
    }
  }
  return out;
}
/** The refusal for a named path: exit 1 in jo with exactly this text (e.exact), nothing posted. */
export const pathRefusal = (w, flag = '--file') => Object.assign(new Error(`Attach the file instead of naming its path: ${flag} ${w}`), { exact: true });
function noPaths(actor, texts, attached, flag) {
  if (isOwner(actor)) return;
  const w = namedPath(texts, attached);
  if (w) throw pathRefusal(w, flag);
}

export const ATTACH_MAX = 5;
export const ATTACH_MB = 20;
export const ATTACH_ONLY = 'jo attach is for R&D, Main agent and Setup threads. Use jo room say --file.';
const exact = (text) => Object.assign(new Error(text), { exact: true });
const inside = (f, dir) => f === dir || f.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);
/** Where a thread session may attach from (1.3.1 J3), as real paths: a temp folder, and for a project session (R&D,
 *  Setup Agent) its repository or its clone; for the Main agent (home) the repository or R&D clones of every project
 *  orch knows, never the rest of the home folder (home rndCwd is the whole home folder: ~/.ssh/config was attachable,
 *  F124). Never the engine's own folders (ORCH_HOME, every state folder: tokens, certificates). */
function attachRoots(cfg, s) {
  const real = (d) => { try { return d && fs.realpathSync(d); } catch { return null; } };
  const temp = ['/tmp', '/private/tmp', os.tmpdir()];
  const all = cfg?.isHome ? listProjects(cfg.home).map((p) => ({ archived: !!p.archived, c: projectCfg(cfg, p) })) : [];
  const ok = (cfg?.isHome ? [...all.filter((x) => !x.archived).flatMap(({ c }) => [c.repo, rnd.clonesDir(c)]), ...temp]
    : [cfg?.repo, cfg?.rndCwd, cfg && s ? rnd.cloneOf(cfg, s) : null, ...temp]).map(real).filter(Boolean);
  // An archived project's state still holds tokens: never, though its repository is no longer a root.
  const never = [cfg?.home, cfg?.stateDir, cfg?.tlsKey, cfg?.tlsCert, ...all.map(({ c }) => c.stateDir)].map(real).filter(Boolean);
  return { ok, never };
}
/** Every token the engine holds, from each scope's state.json (home and every project, archived ones too). A hard
 *  link to state.json turns into a one-link copy at the engine's next save (it writes by rename), so the copy still
 *  holds live tokens: a file that contains one is refused like the link itself (1.3.1 J1, F134). Read again only
 *  when a state file changed (mtime, size), so five files or an answer naming several do not parse every state. */
const tokenCache = new Map(); // state.json path -> { key, tokens }
export function engineTokens(cfg) {
  if (!cfg?.home) return new Set();
  const dirs = [cfg.stateDir, path.join(cfg.home, 'home'), ...listProjects(cfg.home).map((p) => p.stateDir || path.join(cfg.home, 'projects', p.id, 'state'))];
  const out = new Set();
  for (const d of new Set(dirs.filter(Boolean))) {
    const file = path.join(d, 'state.json');
    let key;
    try { const st = fs.statSync(file); key = `${st.mtimeMs}:${st.size}`; } catch { continue; }
    let hit = tokenCache.get(file);
    if (hit?.key !== key) {
      let st;
      try { st = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { continue; }
      hit = { key, tokens: [...(st.agents ?? []), ...(st.rnd?.sessions ?? [])].map((x) => x?.token).filter((t) => typeof t === 'string' && t.length >= 6) };
      tokenCache.set(file, hit);
    }
    for (const t of hit.tokens) out.add(t);
  }
  return out;
}
/** Whether the data holds one of the tokens: one pass over its words (a token is letters, digits, - and _), not one
 *  search of up to 20 MB per token. */
const TOKEN_WORD = /[A-Za-z0-9_-]{6,}/g;
export function holdsToken(data, tokens) {
  if (!tokens.size) return false;
  for (const m of data.toString('latin1').matchAll(TOKEN_WORD)) if (tokens.has(m[0])) return true;
  return false;
}
/** One file a thread session attaches, checked against the jo attach limits (F3). Returns its real path and an open
 *  descriptor's contents; throws the exact refusal. */
export function attachable(cfg, s, given, base) {
  const f = String(given);
  const limits = () => exact(`Attach files from the repository or a temp folder: ${f}`);
  const abs = path.resolve(base ?? cfg?.rndCwd ?? cfg?.repo ?? '/', f.startsWith('~/') ? path.join(os.homedir(), f.slice(2)) : f);
  let real, before;
  try { fs.lstatSync(abs); real = fs.realpathSync(abs); before = fs.statSync(real); } catch { throw exact(`No such file: ${f}`); }
  let roots;
  try { roots = attachRoots(cfg, s); } catch { throw limits(); }
  if (!roots.ok.some((d) => inside(real, d)) || roots.never.some((d) => inside(real, d))) throw limits();
  const same = (a, b) => a.dev === b.dev && a.ino === b.ino;
  // The file opened must be the one the path checks named: the same file before the open, at it and after the read,
  // and the path still resolves to itself (a folder on the way swapped for a link in between is refused).
  const unchanged = (st) => { try { return fs.realpathSync(real) === real && same(fs.statSync(real), st); } catch { return false; } };
  let fd;
  try {
    fd = fs.openSync(real, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0)); // a pipe never holds it
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw exact(`Not a file: ${f}`);
    // The opened file itself: a hard link in /tmp to state.json has its realpath in /tmp (F134), so a file with more
    // than one link is refused.
    if (st.nlink > 1 || !same(before, st) || !unchanged(st)) throw limits();
    if (st.size > ATTACH_MB * MB) throw exact(`${path.basename(real)} is over ${ATTACH_MB} MB`);
    const data = fs.readFileSync(fd);
    if (data.length > ATTACH_MB * MB) throw exact(`${path.basename(real)} is over ${ATTACH_MB} MB`);
    if (fs.fstatSync(fd).nlink > 1 || !unchanged(st) || holdsToken(data, engineTokens(cfg))) throw limits();
    return { real, data };
  } catch (e) {
    if (e.exact) throw e;
    throw exact(e.code === 'ENOENT' ? `No such file: ${f}` : `Not a file: ${f}`);
  } finally { if (fd != null) try { fs.closeSync(fd); } catch {} }
}
/** Writes checked files into the scope's media folder as lm-<time>-<n>-<name> (served by /media/, shown as chips). */
export function storeAttached(dir, files, at = Date.now()) {
  fs.mkdirSync(dir, { recursive: true });
  let t = at;
  const names = files.map((x) => path.basename(x.real).replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '').slice(0, 120) || 'file');
  const target = (i) => path.join(dir, `lm-${t}-${i + 1}-${names[i]}`);
  while (names.some((_, i) => fs.existsSync(target(i)))) t++;
  return files.map((x, i) => { fs.writeFileSync(target(i), x.data, { flag: 'wx', mode: 0o600 }); return target(i); });
}

/** A chat message to the owner: short. They do not read long text. */
function sayable(v, what = 'text (what you say to the owner)') {
  const text = String(need(v, what)).trim();
  if (text.length > room.SAY_MAX) throw new Error(`${text.length} characters: at most ${room.SAY_MAX}. Say the one thing they must know or do; show the rest (--video x.tsvg, --file shot.png)`);
  return text;
}

// A finding is only taken with proof: where it is (file:line, screen + element) and the evidence (px off, the measured
// number, the command and its output, a screenshot path). Its kind says whether it blocks (1.5.0 G1); the texts are
// the release document's (grading.html G1a-G3b). checkFinding only reads; stored() and fileLater() give the ids.
const KIND_WORDS = 'broken, data, security, cosmetic, tidiness, docs, target, repeat or earlier';
function checkFinding(state, r, f, n, { grade }) {
  if (f == null || typeof f !== 'object' || Array.isArray(f)) throw exact(`failure ${n} needs a kind: ${KIND_WORDS}`);
  if (f.kind == null || f.kind === '') throw exact(`failure ${n} needs a kind: ${KIND_WORDS}`);
  if (!KINDS.includes(f.kind)) throw exact(`failure ${n}: kind "${f.kind}" is not one of ${KINDS.join(', ')}`);
  const repeats = f.repeats == null || f.repeats === '' ? null : String(f.repeats);
  if (f.kind === 'repeat') {
    if (!repeats) throw exact(`failure ${n} is a repeat: name what it repeats in repeats (F122 or 1.2.3/L2)`);
    if (!onRecord(state, repeats)) throw exact(`failure ${n} repeats ${repeats}: this project has no such finding`);
    if (/^F\d+$/.test(repeats) && (r.failures ?? []).some((x) => x.id === repeats)) throw exact(`failure ${n} repeats ${repeats}, which this patch is fixing: a fix that does not work is real (broken, data or security)`);
  } // repeats on another kind: stored as given, a note only (G2d)
  // earlier: only a patch's QAQC, and never for a failure the patch is fixing (that fix did not work: real).
  if (f.kind === 'earlier') {
    if (!grade || r.kind !== 'patch') throw exact(`failure ${n} is earlier: only a patch's QAQC files what its parent already had; ${r.id} is not a patch`);
    if (repeats && /^F\d+$/.test(repeats) && (r.failures ?? []).some((x) => x.id === repeats)) throw exact(`failure ${n} names ${repeats}, which this patch is fixing: a fix that does not work is real (broken, data or security)`);
  }
  const real = isReal({ kind: f.kind });
  if (f.sev != null && f.sev !== '' && !SEV.includes(f.sev)) throw new Error(`failure ${n}: sev must be ${SEV.join(', ')}`);
  if (grade && real && f.sev === 'minor') throw exact(`failure ${n} is ${f.kind}: its severity is critical or major`);
  if (grade && !real && (f.sev === 'critical' || f.sev === 'major')) throw exact(`failure ${n} is ${f.kind}: its severity is minor`);
  const where = need(f.where, `failure "${f.title ?? ''}": where (file:line, or screen + element)`);
  const proof = need(f.proof, `failure "${f.title ?? ''}": proof (px off, the number vs the budget, the command and its output, a screenshot)`);
  return { kind: f.kind, ...(repeats ? { repeats } : {}), real, sev: f.sev || (real ? 'major' : 'minor'), title: String(need(f.title, 'title')), detail: f.detail ?? '', where: String(where), proof: String(proof), expected: f.expected ?? null, actual: f.actual ?? null, shot: f.shot ?? null };
}
const stored = (state, f, aspect) => ({ id: nextId(state, 'failure', 'F'), aspect, ...f });
/** A repeat names something on record in this project: an F id of any release or owner bug, or <version>/L<n>. */
function onRecord(state, v) {
  if (/^F\d+$/.test(v)) return state.releases.some((x) => (x.failures ?? []).some((f) => f.id === v) || (x.qaqc ?? []).some((q) => (q.failures ?? []).some((f) => f.id === v))) || state.chat.some((m) => (m.failures ?? []).some((f) => f.id === v));
  const m = /^(\d+\.\d+\.\d+)\/(L\d+)$/.exec(v);
  return !!m && state.releases.some((x) => x.id === m[1] && (x.later ?? []).some((l) => l.id === m[2]));
}
/** A non-blocking finding becomes a later item of the release being graded (1.5.0 G5), once: a verdict sent again for
 *  the same aspect finds its item by aspect, title and where and keeps the first F id. */
function fileLater(state, r, run, actor, f) {
  r.later ??= [];
  const had = r.later.find((l) => l.finding && l.finding.aspect === run.aspect && l.finding.title === f.title && l.finding.where === f.where);
  if (had) return { id: had.finding.failure, aspect: run.aspect, ...f, later: had.id };
  const x = stored(state, f, run.aspect);
  const title = `${x.id} ${f.kind}: ${f.title}${f.kind === 'repeat' ? ` (repeats ${f.repeats})` : f.kind === 'earlier' ? ` (also in ${r.parent})` : ''}`;
  const seen = f.expected != null || f.actual != null ? ` Expected ${f.expected ?? '-'}; actual ${f.actual ?? '-'}.` : '';
  const item = { id: `L${r.later.length + 1}`, at: new Date().toISOString(), by: 'qaqc', agent: actor.id ?? null, title: title.length > 160 ? `${title.slice(0, 157)}...` : title, why: `${run.aspect} QAQC of ${r.id} at ${f.where}.${seen}`, refs: [], taken: null, finding: { aspect: run.aspect, title: f.title, where: f.where, failure: x.id } };
  r.later.push(item);
  return { ...x, later: item.id };
}
/** G10: "QAQC behaviour: pass. 3 findings went to jo later (L4 to L6): 2 cosmetic, 1 docs." */
function laterLine(run, later) {
  const ids = later.map((f) => f.later);
  const nums = ids.map((id) => Number(id.slice(1)));
  const span = ids.length === 1 ? ids[0] : nums.every((v, i) => i === 0 || v === nums[i - 1] + 1) ? `${ids[0]} to ${ids.at(-1)}` : ids.join(', ');
  const kinds = KINDS.map((k) => [k, later.filter((f) => f.kind === k).length]).filter(([, c]) => c).map(([k, c]) => `${c} ${k}`).join(', ');
  return `QAQC ${run.aspect}: ${run.verdict}. ${later.length} finding${later.length > 1 ? 's' : ''} went to jo later (${span}): ${kinds}.`;
}

function opMark(state, a, actor, status) {
  allow(actor, 'developer');
  const ag = agentOf(state, actor);
  if (ag && ag.job !== 'deploy') throw new Error('operations run only in the deploy job, after QAQC passed');
  const r = liveRel(state, a, actor);
  if (r.stage !== 'deploy') throw new Error(`${r.id} is in ${r.stage}; operations run only once QAQC passed`);
  const o = (r.ops ?? []).find((x) => x.id === a.op);
  if (!o) throw new Error(`no operation ${a.op}`);
  Object.assign(o, { status, note: need(a.text, 'text (what you did and how you checked it)'), at: new Date().toISOString(), agent: actor.id ?? null });
  threadPost(state, r, actor, 'note', `${o.id} ${o.title}: ${status === 'done' ? 'done' : 'FAILED'}. ${o.note}`);
  return o;
}

export const COMMANDS = Object.keys(handlers);

/** Whether a call would store a project's QAQC mode, as each command's own check reads it (1.7.0 M2, 1.7.1 K5): an
 *  import whose folder config.json holds a non-empty one (an unreadable config holds none), create and setup.done with
 *  a non-empty value, update with the key at all. */
export function holdsMode(name, a = {}) {
  const set = a.settings && typeof a.settings === 'object' ? a.settings : null;
  if (name === 'project.import') { const m = a.from != null ? importConfig(a.from).qaqcMode : undefined; return m != null && m !== ''; }
  if (name === 'project.create') return !!set && set.qaqcMode != null && set.qaqcMode !== '';
  if (name === 'project.update') return !!set && 'qaqcMode' in set;
  if (name === 'setup.done') return a.qaqcMode != null && a.qaqcMode !== '';
  return false;
}

export function apply(state, name, args = {}, actor = { kind: 'owner' }, ctx = {}) {
  // An R&D or Setup Agent key that would store a project's QAQC mode broke the owner rule, not only the R&D one: the
  // owner text wins, before the R&D guard and before "unknown command" (project.create is home's). 1.7.2 R1, F196: 12
  // imports got the R&D text. The Setup Agent's own setup done keeps its M2 rule; without a mode nothing changes (R2).
  if (actor.kind === 'rnd' && !(actor.role === 'setup' && name === 'setup.done') && holdsMode(name, args)) throw exact(QAQC_ONLY_OWNER);
  const h = handlers[name];
  if (!h) throw new Error(`unknown command ${name}`);
  if (actor.kind === 'rnd' && actor.role === 'setup' && /^(setup\.done|todo\.)/.test(name)) return h(state, args, actor, ctx);
  if (name === 'attach') return h(state, args, actor, ctx); // it says who may
  if (name.startsWith('ownerTest.')) return h(state, args, actor, ctx); // R2: one text for every sender that is not QAQC
  // A late call from an agent of a dropped release (in its last seconds, 1.4.0 D3, D5) changes nothing.
  const stoppedAg = actor.kind === 'agent' && state.agents.find((x) => x.id === actor.id && x.stop_reason === 'dropped');
  if (stoppedAg && name !== 'release.drop') throw exact(`${stoppedAg.release} was dropped.`);
  if (name === 'release.drop' || name === 'project.update' || name === 'release.mode' || name === 'release.retry') return h(state, args, actor, ctx); // the owner rule: one text for every other sender (1.4.0 D1)
  if (/^lead\./.test(name) && (actor.kind === 'rnd' || actor.kind === 'home')) return h(state, args, actor, ctx); // each says who may
  if (actor.kind === 'rnd' && !name.startsWith('todo.')) throw new Error('R&D changes nothing in the release flow; its key keeps only its own task list (jo todo)');
  if (actor.kind === 'home' && !name.startsWith('todo.')) throw new Error('the Main agent works on projects through `jo project ...`, not inside their release flow');
  return h(state, args, actor, ctx);
}
