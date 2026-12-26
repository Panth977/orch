// The engine's whole state, one JSON file. Only the engine process writes it;
// agents and the owner change it through the HTTP API (lib/server.mjs), which runs
// in the same process. Writes are atomic (tmp + rename).
import fs from 'node:fs';
import path from 'node:path';

// A release, start to end. "queued" waits for the release in flight to finish.
export const STAGES = ['queued', 'planning', 'tasking', 'build', 'qaqc', 'deploy', 'knowledge', 'achieved', 'patched'];
export const STAGE_LABEL = {
  queued: 'Waiting for the release in flight',
  planning: 'Product owner writes the release document',
  tasking: 'Task manager splits tasks, plans QAQC and the release operations',
  build: 'Developer team builds',
  qaqc: 'QAQC team checks',
  deploy: 'A developer runs the release operations (servers, builds)',
  knowledge: 'Product owner updates Product Knowledge',
  achieved: 'Achieved',
  patched: 'Needs a patch (see its patch release)',
};
export const PERSONAS = ['lead', 'product-owner', 'task-manager', 'developer', 'qaqc'];

export function newState({ major = 1 } = {}) {
  const now = new Date().toISOString();
  return {
    version: 2,
    major, // N1 of every version: the project's setting, fixed
    engine: { paused: true, stopped: null, pid: null, started_at: null, heartbeat_at: null, rate_limited_until: null, error: null },
    roadmap: { n: null, set_at: null, note: null },
    chat: [], // the main room: The owner, the lead, and the agents that joined
    releases: [],
    agents: [],
    questions: [],
    talks: [], // agents that came to the main room to talk to the owner (lib/room.mjs)
    rnd: { sessions: [], seq: { session: 0, msg: 0 } }, // the owner's R&D chatbot, outside the release team (lib/rnd.mjs)
    tts: { provider: 'browser', voice: null, rate: 1 }, // the speaker button's voice (lib/tts.mjs)
    escalations: [],
    spawns: [], // one-off jobs the main orch gives a persona (jo agent spawn)
    events: [{ at: now, kind: 'engine', text: 'State created. The engine is paused.' }],
    seq: { agent: 0, question: 0, escalation: 0, msg: 0, chat: 0, failure: 0, talk: 0 },
  };
}

// Before 1.1.0 the owner's actor kind was stored under another name. These keys hold an actor kind in a stored item
// (a message's from, a thread post's or a later item's by, a talk's closed_by, a failure's aspect, an actor's kind,
// a remark's resolved_by: 1.1.0 missed that one, so a store it migrated is fixed at its next load, F44).
const OLD_OWNER = 'panth'; // actor kind before 1.1.0
const ACTOR_KEYS = new Set(['kind', 'from', 'by', 'closed_by', 'aspect', 'resolved_by']);

/** Rewrites every stored old owner kind to 'owner', in place, anywhere in the state. Returns how many it changed. */
export function migrateOwnerKind(state) {
  let n = 0;
  const walk = (v) => {
    if (Array.isArray(v)) { for (const x of v) walk(x); return; }
    if (!v || typeof v !== 'object') return;
    for (const [k, x] of Object.entries(v)) {
      if (x === OLD_OWNER && ACTOR_KEYS.has(k)) { v[k] = 'owner'; n++; } else walk(x);
    }
  };
  walk(state);
  return n;
}

// A talk keeps when the owner last wrote in it (the bell stays quiet for 5 minutes after). Before 1.3.0 that field was
// named after the old actor kind; from 1.3.0 it is owner_at (M1). The old name is this one constant, here only.
export const OLD_TALK_FIELD = 'panth_at'; // talk field before 1.3.0
/** When the owner last wrote in a talk: owner_at, or the field before 1.3.0 on a store the migration never reached
 *  (a copy put back by hand). */
export const ownerAt = (x) => x?.owner_at ?? x?.[OLD_TALK_FIELD] ?? null;
/** Renames the talk field to owner_at on every talk that has it (open and closed), keeping the value; a talk with both
 *  keeps owner_at. Returns how many talks it changed. */
export function migrateTalkField(state) {
  let n = 0;
  for (const t of Array.isArray(state.talks) ? state.talks : []) {
    if (!t || typeof t !== 'object' || !Object.hasOwn(t, OLD_TALK_FIELD)) continue;
    if (t.owner_at == null) t.owner_at = t[OLD_TALK_FIELD];
    delete t[OLD_TALK_FIELD];
    n++;
  }
  return n;
}

// Opens a scope's state. store.migrated is how many old owner kinds the load rewrote; the engine logs it per scope.
// The state as it was before that is kept once in state.pre-1.1.0.json beside it (never overwritten), made only when
// there is an old owner kind to rewrite. Then the talk
// field (1.3.0 M1): store.talksMigrated is how many talks it renamed, with the state before kept once in
// state.pre-1.3.0.json, made only when a talk has the old field. Both run at every load and find 0 once done. Then,
// for a project scope only ({ project: true }, the engine's project load), the setup record (1.2.7 S2, 1.2.9 R4):
// store.setupMigrated is 'done' when the load marked an old project set up, 'open' when it gave a record-less project
// setup { done: false }, else null (no copy kept: it only adds a record); the engine logs it per project. The home
// scope never gets a setup record.
export function openStore(dir, { project = false } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'state.json');
  const existed = fs.existsSync(file);
  let state = existed ? JSON.parse(fs.readFileSync(file, 'utf8')) : newState();
  if (state.version !== 2) { // the first engine's state shape: start over (nothing real ran on it)
    fs.renameSync(file, `${file}.v1-${Date.now()}`);
    state = newState();
  }
  const pre = path.join(dir, 'state.pre-1.1.0.json');
  // Kept only when the load has an old owner kind to rewrite: createProject writes a new project's state.json since
  // 1.2.9 (its setup record), and its first load makes no copy of it.
  if (existed && fs.existsSync(file) && !fs.existsSync(pre) && migrateOwnerKind(structuredClone(state)) > 0) fs.copyFileSync(file, pre, fs.constants.COPYFILE_EXCL);
  const migrated = migrateOwnerKind(state);
  const pre13 = path.join(dir, 'state.pre-1.3.0.json');
  const oldTalks = existed && (Array.isArray(state.talks) ? state.talks : []).some((t) => t && Object.hasOwn(t, OLD_TALK_FIELD));
  if (oldTalks && fs.existsSync(file) && !fs.existsSync(pre13)) fs.copyFileSync(file, pre13, fs.constants.COPYFILE_EXCL);
  const talksMigrated = migrateTalkField(state);
  const setupMigrated = project ? migrateSetup(state) : null;
  state.talks ??= [];
  state.spawns ??= [];
  state.rnd ??= { sessions: [], seq: { session: 0, msg: 0 } };
  state.tts ??= { provider: 'browser', voice: null, rate: 1 };
  const listeners = new Set();
  let timer = null;
  const store = {
    file,
    dir,
    migrated,
    talksMigrated,
    setupMigrated,
    get state() { return state; },
    replace(next) { state = next; store.save(); },
    save() {
      fs.writeFileSync(file + '.tmp', JSON.stringify(state, null, 2));
      fs.renameSync(file + '.tmp', file);
      if (!timer) timer = setTimeout(() => { timer = null; for (const l of listeners) l(state); }, 300);
    },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
  if (!fs.existsSync(file) || migrated || talksMigrated || setupMigrated) store.save();
  return store;
}

// Setup open (1.2.7 S1): the one rule every reader uses (lib/commands.mjs chat.send and lead.approve, lib/flow.mjs
// decide(), the engine's summary, the server's payload). Open until state.setup.done is true; releases or a roadmap
// never count (the 1.2.6 guess from them let the lead take a project whose Setup Agent never ran, F151).
export const setupOpen = (state) => state?.setup?.done !== true;

/** A project state with no setup record gets one, once (1.2.7 S2, 1.2.9 R4): with a release or a roadmap it is from
 *  before the Setup Agent and is marked done, its major as stored ('done'); with neither it is left open with
 *  setup { done: false } ('open'). A state with a record is never changed (null), so a second load finds nothing to
 *  do: a roadmap that appears later while setup is open never marks it set up (F156). Project scopes only. */
export function migrateSetup(state) {
  if (state.setup != null) return null;
  const had = (Array.isArray(state.releases) && state.releases.length > 0) || !!state.roadmap?.n || !!state.roadmap?.set_at;
  state.setup = had ? { done: true, at: new Date().toISOString(), by: 'migration', summary: null } : { done: false };
  return had ? 'done' : 'open';
}

export const nextId = (state, kind, prefix) => `${prefix}${(state.seq[kind] = (state.seq[kind] ?? 0) + 1)}`;

export function event(state, kind, text, extra = {}) {
  state.events.push({ at: new Date().toISOString(), kind, text, ...extra });
  if (state.events.length > 1000) state.events.splice(0, state.events.length - 1000);
}

export const release = (state, id) => state.releases.find((r) => r.id === id);
export function mustRelease(state, id) {
  const r = release(state, id);
  if (!r) throw new Error(`no release ${id}`);
  return r;
}

export function setStage(state, r, stage, why = '') {
  if (!STAGES.includes(stage)) throw new Error(`bad stage ${stage}`);
  const now = new Date().toISOString();
  if (r.stage && r.stages[r.stage] && !r.stages[r.stage].ended_at) r.stages[r.stage].ended_at = now;
  r.stage = stage;
  r.stages[stage] = { started_at: now, ended_at: null };
  r.updated_at = now;
  event(state, 'stage', `${r.id} -> ${STAGE_LABEL[stage]}${why ? ` (${why})` : ''}`, { release: r.id });
}

// ── versions: N1.N2.N3 (N1 = the project's major, fixed: state.major) ──────────────────────────────────────────────────────
const parse = (v) => v.split('.').map(Number);
const majorOf = (state) => state.major ?? 1;
/** The version the project had when it was set up with --from (state.setup.from, "x.y.z"), else null (1.2.8 F154). */
export const fromOf = (state) => (/^\d+\.\d+\.\d+$/.test(state.setup?.from ?? '') ? state.setup.from : null);
/** The next release: N1.0.0 first, then N2 + 1. A project set up with --from x.y.z counts x.y.z as its newest
 *  release, so its first is x.(y+1).0 (0.4.0 gives 0.5.0, never 0.0.0: 1.2.8 F154). */
export function nextMajor(state) {
  const from = fromOf(state);
  const n2 = [...state.releases.map((r) => parse(r.id)[1]), ...(from ? [parse(from)[1]] : [])];
  return n2.length ? `${majorOf(state)}.${Math.max(...n2) + 1}.0` : `${majorOf(state)}.0.0`;
}
/** The next patch of a release: N3 + 1 within the same N2. Of the set-up version (no orch release of its N2 yet) it is
 *  x.y.(z+1): 0.4.0 gives 0.4.1 (1.2.8). */
export function nextPatch(state, of) {
  const [, n2] = parse(of);
  const from = fromOf(state);
  const n3 = [...state.releases.filter((r) => parse(r.id)[1] === n2).map((r) => parse(r.id)[2]), ...(from && parse(from)[1] === n2 ? [parse(from)[2]] : [])];
  return `${majorOf(state)}.${n2}.${n3.length ? Math.max(...n3) + 1 : parse(of)[2] + 1}`;
}

export function makeRelease({ id, title, goal = '', kind = 'major', parent = null }) {
  const now = new Date().toISOString();
  return {
    id, title, goal, kind, parent,
    stage: 'queued',
    stages: { queued: { started_at: now, ended_at: null } },
    doc: null, // the release document (HTML), written by the product owner
    thread: [], // the release's group chat
    tasks: [],
    qaqcPlan: [], // the aspects QAQC must check: { id, title, why }
    qaqc: [], // one run per aspect
    ops: null, // the release operations (task manager): [{ id, title, what, verify, status, note }]; run only once QAQC passes
    ops_none: null, // or why this release changes nothing in production
    failures: [], // what QAQC (or the owner's bug) found: the input of a patch
    notes: null,
    created_at: now,
    updated_at: now,
  };
}

/** Tasks whose dependencies are all done and that are not started. */
export function readyTasks(r, built = []) {
  const done = new Set([...built, ...r.tasks.filter((t) => t.status === 'done').map((t) => t.id)]);
  return r.tasks.filter((t) => t.status === 'todo' && t.deps.every((d) => done.has(d)));
}

/** Two tasks may not run at the same time when their paths overlap. */
export function pathsOverlap(a = [], b = []) {
  if (!a.length || !b.length) return false;
  const norm = (p) => p.replace(/\/+$/, '') + '/';
  return a.some((x) => b.some((y) => norm(x).startsWith(norm(y)) || norm(y).startsWith(norm(x))));
}

/** Throws when the dependency graph has a cycle or an unknown dependency. */
export function checkTree(tasks) {
  const ids = new Set(tasks.map((t) => t.id));
  for (const t of tasks) for (const d of t.deps) if (!ids.has(d)) throw new Error(`${t.id} depends on unknown ${d}`);
  const seen = new Map();
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const visit = (id, trail) => {
    if (seen.get(id) === 2) return;
    if (seen.get(id) === 1) throw new Error(`dependency cycle: ${[...trail, id].join(' -> ')}`);
    seen.set(id, 1);
    for (const d of byId.get(id).deps) visit(d, [...trail, id]);
    seen.set(id, 2);
  };
  for (const t of tasks) visit(t.id, []);
}
