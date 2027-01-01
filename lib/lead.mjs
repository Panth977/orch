// The lead: a script, not an AI. The owner's single interface. It passes things
// around: The owner's messages to the right persona, questions to the owner, releases
// into existence, and the news back to the owner's chat.
import { execFile, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { event, makeRelease, nextId, nextMajor, nextPatch, release } from './store.mjs';
import { markSession, SESSION_NICE } from './runner.mjs';

// Where the lead's release lines go (1.7.0 N4): opened, started, deployed, achieved, patched and the story go to the
// release thread only (post), never the Lead room (say): the Lead room keeps the owner's own messages, forms, talks,
// R&D messages, the thumbs-up, and a stopped Quick release (Q6), which needs the owner.

/** A message from the lead in the owner's chat. */
export function say(state, text, extra = {}) {
  const m = { id: nextId(state, 'chat', 'C'), at: new Date().toISOString(), from: 'lead', text, ...extra };
  state.chat.push(m);
  return m;
}

/** The lead took the owner's feature or bug: a thumbs-up on the item instead of a "Feature noted." message (1.3.0 L1,
 *  L2, interface I1). Once per item; the page draws it under the owner's bubble. An approved R&D message gets none. */
export function react(state, m, now = Date.now()) {
  if (!m || (m.reactions ?? []).some((r) => r.by === 'lead' && r.kind === 'thumbsup')) return m;
  m.reactions = [...(m.reactions ?? []), { by: 'lead', kind: 'thumbsup', at: now }];
  return m;
}

/** A message the owner added to a product owner request whose session had ended (1.3.0 A6): the lead routes it as a
 *  normal feature (a new product owner job) and the page says why under it. Never both: it is no longer added. */
export function reroute(state, m, now = Date.now()) {
  const was = m.to;
  for (const k of ['to', 'toRole', 'added', 'addedTo']) delete m[k];
  Object.assign(m, { kind: 'feature', status: 'new', rerouted: was });
  react(state, m, now);
  event(state, 'chat', `${was} had finished: the owner's ${m.id} goes to the lead as a feature`);
  return m;
}

/**
 * An R&D message the owner approved, put in this project's Lead room (state.chat): the item the page shows with its
 * head line, and that lib/flow.mjs routes like the owner's own feature or bug (status new). It is not the owner's: no
 * thumbs-up and no acknowledgement message (1.3.0 L1). via = { project, name, thread, title, id, edited }: where it came from, as it was at delivery.
 * attachments are this project's own copies (lib/engine.mjs copies them into its media first).
 */
export function takeRndMessage(state, { kind, text, attachments = [], via }) {
  const m = { id: nextId(state, 'chat', 'C'), at: new Date().toISOString(), from: 'rnd', kind, text, attachments, via, approvedBy: 'owner', status: 'new' };
  state.chat.push(m);
  event(state, 'chat', `An R&D message from ${via.name} (${via.id}), approved by the owner: a ${kind}`);
  return m;
}

/** A question with no agent behind it (the main orch asks): the lead puts it in the room. An agent asks by itself. */
export function relayQuestion(state, q) {
  say(state, q.form ? `${persona(q.from)} needs ${q.form.length} decision${q.form.length > 1 ? 's' : ''}: ${q.text}` : `${persona(q.from)} asks: ${q.text}`, { kind: 'question', question: q.id });
}

/** The product owner asks for a release: the lead opens its thread. */
export function startRelease(state, { title, goal = '' }) {
  if (state.releases.some((r) => r.kind === 'major' && ['queued', 'planning', 'tasking', 'build', 'qaqc', 'deploy', 'knowledge'].includes(r.stage) && r.title === title)) {
    throw new Error(`a release "${title}" is already open`);
  }
  const r = makeRelease({ id: nextMajor(state), title, goal });
  state.releases.push(r);
  const n = state.releases.filter((x) => x.kind === 'major' && x.stage !== 'dropped').length; // roadmap N of M: dropped ones never count (1.4.0 D6)
  post(state, r, `Release ${r.id} opened for the product owner: ${title}.${goal ? ` Goal: ${goal}` : ''}`);
  post(state, r, `Release ${r.id} started: ${title}${state.roadmap.n ? ` (${n} of ${state.roadmap.n})` : ''}.`, { kind: 'release' });
  event(state, 'release', `${r.id} opened: ${title}`, { release: r.id });
  return r;
}

/** QAQC (or the owner's bug) found failures: the same cycle again, as a patch release. parent is a release, or the
 *  version string a project was set up with (jo setup done --from 0.4.0) when its first bug comes before any orch
 *  release: "Patch of 0.4.0", nothing to carry (1.2.8 N2). */
export function startPatch(state, parent, failures, why, cfg = null) {
  const of = typeof parent === 'string' ? parent : parent.id;
  const id = nextPatch(state, of);
  const p = makeRelease({ id, title: `Patch of ${of}`, goal: why, kind: 'patch', parent: of });
  p.failures = failures.map((f) => ({ ...f }));
  // A patch keeps its release's QAQC mode and risks (1.7.0 M8): by parent, why "kept from 1.8.0"; a release made before
  // 1.7.0 (no stored mode) gives Full. The first patch of a set-up version (no orch release) takes the project default.
  const at = new Date().toISOString();
  if (typeof parent === 'string') {
    const def = ['quick', 'normal', 'full'].includes(cfg?.qaqcMode) ? cfg.qaqcMode : 'normal';
    p.qaqcMode = { mode: def === 'quick' && !cfg?.test ? 'normal' : def, why: 'project default', risks: [], by: 'default', at };
  } else {
    const m = parent.qaqcMode;
    p.qaqcMode = { mode: ['quick', 'normal', 'full'].includes(m?.mode) ? m.mode : 'full', why: `kept from ${of}`, risks: [...(m?.risks ?? [])], by: 'parent', at };
  }
  if (p.qaqcMode.mode === 'quick') p.testMax = 3;
  // The parent's operations never ran (QAQC failed first): the patch's task manager plans them again, with the fixes.
  p.carried_ops = typeof parent === 'string' ? [] : [...(parent.carried_ops ?? []), ...(parent.ops ?? [])].filter((o) => o.status !== 'done').map((o) => ({ from: of, id: o.id, title: o.title, what: o.what }));
  state.releases.push(p);
  post(state, p, `Patch ${id} opened from ${of}: ${why}. ${failures.length} failure(s) to fix: ${failures.map((f) => f.title).join('; ')}.`);
  event(state, 'release', `${id} opened as a patch of ${of}`, { release: id });
  return p;
}

export function post(state, r, text, extra = {}) {
  const m = { id: nextId(state, 'msg', 'M'), at: new Date().toISOString(), by: 'lead', agent: null, kind: 'lead', text, refs: [], ...extra };
  r.thread.push(m);
  r.updated_at = m.at;
  return m;
}

export function achieved(state, r) {
  const root = r.kind === 'patch' ? release(state, r.parent.split('.').slice(0, 2).join('.') + '.0') : r;
  post(state, r, `${r.id} is achieved${root && root !== r ? ` (${root.title})` : ` (${r.title})`}. ${r.notes ?? ''} Try it and tell me what you find.`.replace(/\s+/g, ' ').trim(), { kind: 'release' });
}

export function stop(state, why) {
  state.engine.paused = true;
  state.engine.stopped = { at: new Date().toISOString(), why };
  say(state, `The engine stopped: ${why}`, { kind: 'stopped' });
  event(state, 'engine', `Engine stopped: ${why}`);
}

// Lines for engine.log from the flow (1.8.0 N6: the roadmap nudge writes engine.log only, no Lead room line). The flow is
// pure and has no log: claim() leaves the line here and the engine's next tick writes it through runTests' log, with the
// project id at the end. Kept by state object, never in state.json.
const pendingLog = new WeakMap();
export function logLine(state, text) {
  pendingLog.set(state, [...(pendingLog.get(state) ?? []), text]);
}
function flushLog(cfg, state, log) {
  const lines = pendingLog.get(state);
  if (!lines?.length) return;
  pendingLog.delete(state);
  for (const l of lines) log(`${l} (project ${cfg.projectId ?? '-'})`);
}

export const persona = (p) => ({ 'product-owner': 'The product owner', 'task-manager': 'The task manager', developer: 'A developer', qaqc: 'QAQC', lead: 'The lead' }[p] ?? p);

// ── The test command of a Quick release (1.7.0 Q4-Q7) ──────────────────────────────────────────────────────────────
// lib/flow.mjs marks a run due (testDue) once T1 is done; the engine calls runTests() each tick, which starts it in
// the repository with the agent mark (nice 11, as the lead's git and ship commands: to orch the test and every child
// are agents), CI=1, JO_VERSION=<v>, every JO_* key and ORCH_HOME removed, in a process group of its own. 30 min, then
// the group gets SIGTERM and 1.5 s later SIGKILL (exit 124). The log goes to <project state>/tests/<v>/run-<n>.log, up to
// 5 MB then one line "[orch: log cut at 5 MB]". On the end the result is stored (release.tests[]) and posted with the
// log as a file. The internal fields: release.testRun { status: due|running, n, pid, started_at } and testMax.
// Nothing of a run outlives it (1.7.1 K2): every process it starts, at any depth, also one that left its group (setsid, a
// detached spawn) or whose parent ended, is tracked by pid and start time (runProcs) and ended at every end. orch
// stopping is never a result (1.7.1 K1): stopTests ends the run, stores nothing, and the same try runs again at the
// next start; the pids are also kept in run-<n>.pids beside the log, so a run left by an engine that was SIGKILLed is
// ended at that start too.
export const TEST_LIMIT_MS = 30 * 60_000;
export const TEST_LOG_MAX = 5 * 1024 * 1024;
export const TEST_TAIL = 50;
const TEST_KEEP_MS = 7 * 24 * 3_600_000;
// The ps the runs use (1.8.0 C3): /bin/ps by full path on the live engine. Inside an owner-test run /bin/ps is denied and
// the run's own ps lists its processes, so a test engine there is pointed at it with the tests-only JO_TESTS_PS (an
// absolute path; anything else or unset = /bin/ps), read once when the engine loads this file.
export const testsPs = (env = process.env) => (/^\/[^\0]*$/.test(env.JO_TESTS_PS ?? '') ? env.JO_TESTS_PS : '/bin/ps');
export const PS_BIN = testsPs();
const PS = () => PS_BIN;
const NICE_BIN = ['/usr/bin/nice', '/bin/nice'].find((f) => { try { fs.accessSync(f, fs.constants.X_OK); return true; } catch { return false; } });
const running = new Map(); // `${project}:${version}` -> { stop } (this engine's own runs)
let stopping = false; // stopTests ran: this engine is going down and starts no run again (a tick can still come)
const tryText = (r, n) => `try ${n} of ${r.testMax ?? 3}`;
export const testLog = (cfg, v, n) => path.join(cfg.stateDir, 'tests', v, `run-${n}.log`);
const dur = (ms) => { const s = Math.round(ms / 1000); return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ''}`; };

/** A run is due (flow): with no test command the release stops at once (Q6). */
export function testDue(state, cfg, r) {
  if (r.testRun || r.stopped) return;
  if (!cfg?.test) return stopQuick(state, cfg, r, 'no test command');
  r.testRun = { status: 'due', n: (r.tests?.length ?? 0) + 1, pid: null, started_at: null };
}

/** The release stops for the owner (Q6): a Needs you item (status, bell) and one Lead room line. */
export function stopQuick(state, cfg, r, why) {
  const tries = r.tests?.length ?? 0;
  r.stopped = { at: new Date().toISOString(), why, tries };
  r.testRun = null;
  const line = why === 'no test command'
    ? `${r.id} stopped: ${cfg?.name ?? 'the project'} has no test command. Set one in Settings > QAQC, then Try again.`
    : `${r.id} stopped: its test command failed 3 times. Try again (jo release retry ${r.id}) or drop it.`;
  say(state, line, { kind: 'stopped-release', release: r.id });
  post(state, r, line);
  event(state, 'release', `${r.id} stopped: ${why}`, { release: r.id });
}

/** Starts every due run of this scope. save() and wake() come from the engine: the end is written when the run ends. */
export function runTests(cfg, state, { save = () => {}, wake = () => {}, log = () => {}, now = Date.now() } = {}) {
  const started = [];
  flushLog(cfg, state, log);
  // After stopTests a tick (an agent's jo command wakes one while the engine waits for owner tests) would read the
  // stopped try as left by a dead engine and start it again in this engine's last seconds (1.7.1 K1 review).
  if (stopping) return started;
  for (const r of state.releases) {
    const key = `${cfg.projectId ?? '-'}:${r.id}`;
    if (r.testRun?.status === 'running' && !running.has(key)) { // the engine restarted: the same try again (Q4)
      endOrphan(cfg, r, log); // an engine stopped (or killed) during the run may have left its processes going
      r.testRun = { ...r.testRun, status: 'due', pid: null };
    }
    if (r.testRun?.status !== 'due' || r.stage !== 'build' || r.stopped) { if (r.testRun && (r.stage !== 'build' || r.stopped)) r.testRun = null; continue; }
    if (!cfg.test) { stopQuick(state, cfg, r, 'no test command'); continue; }
    started.push(startTest(cfg, state, r, key, { save, wake, log }));
  }
  if (!(now % 3_600_000 < (cfg.tickMs ?? 5000))) return started; // old logs go about once an hour
  for (const r of state.releases) {
    const end = Date.parse(r.dropped?.at ?? r.stages?.achieved?.started_at ?? r.stages?.patched?.started_at ?? '');
    if (end && now - end > TEST_KEEP_MS) { try { fs.rmSync(path.join(cfg.stateDir, 'tests', r.id), { recursive: true, force: true }); } catch {} }
  }
  return started;
}

/** The processes of a run from before this engine started (K1): the ones its run-<n>.pids names that still have the
 *  same start time, with everything below them, are ended before the same try runs again; then, as before 1.7.1, its
 *  group if the leader is still our nice/sh test process (pids get reused). A gone process is skipped. */
function endOrphan(cfg, r, log) {
  const pid = r.testRun?.pid;
  const file = pidsFile(cfg, r.id, r.testRun?.n);
  const mark = markFile(cfg, r.id, r.testRun?.n);
  let kept = [];
  try { kept = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  if (!Array.isArray(kept)) kept = [];
  const targets = new Set();
  let cleaned = false;
  if (kept.length || fs.existsSync(mark)) {
    const procs = new Map(kept.filter((x) => Number.isInteger(x?.pid) && typeof x.start === 'string').map((x) => [x.pid, x.start]));
    let table = null;
    try { table = psTable(execFileSync(PS(), PS_RUN, { encoding: 'utf8', timeout: SYNC_LOOK_MS, maxBuffer: 64 * 1024 * 1024, killSignal: 'SIGKILL' })); } catch {}
    const held = holdersNow(mark, SYNC_LOOK_MS);
    if (table) {
      // the old run's mark: what still holds it (a setsid child no look saw) is the run's too (1.8.1 R3)
      adoptHolders(procs, table, held ?? new Set(), Date.parse(r.testRun?.started_at ?? '') || Infinity);
      growRun(procs, table);
      for (const p of killRun(procs, table, process.pid, 'SIGTERM')) targets.add(p);
      cleaned = true;
    } else if (held?.size) {
      for (const p of held) if (p > 1 && p !== process.pid) { try { process.kill(p, 'SIGTERM'); targets.add(p); } catch {} }
    }
  }
  let groupPid = null;
  if (Number.isInteger(pid) && pid > 1) {
    try {
      const cmd = execFileSync(PS(), ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8', timeout: SYNC_LOOK_MS, killSignal: 'SIGKILL' }).trim();
      if (/^(\/usr\/bin\/nice -n \d+ )?\/bin\/sh -c /.test(cmd)) {
        groupPid = pid;
        try { process.kill(-pid, 'SIGTERM'); } catch {}
        targets.add(pid);
      }
    } catch {}
  }
  if (targets.size) {
    waitAndKillSync([...targets], groupPid, RUN_GRACE_MS);
    if (cleaned) log(`${cfg.projectId ?? '-'} test ${r.id} try ${r.testRun.n}: ${targets.size} process(es) from before the restart ended`);
    else if (groupPid) log(`test run group ${groupPid} from before the restart ended`);
  }
  if (cleaned) {
    try { fs.rmSync(file, { force: true }); } catch {} // only once read: the rerun writes its own (same name) from its first look
    try { fs.rmSync(mark, { force: true }); } catch {} // the rerun opens a new one
  }
}

// ── every process of a run (1.7.1 K2) ──
// ps every RUN_LOOK_MS while the run lives: a process joins the run when its parent or its group is one of the run's,
// and stays in it by pid and start time after it leaves the group or its parent ends. Only grown from the command's
// own sh, so the engine, the agents and the owner's programs never join. Known limit: a process whose whole chain up
// to the run ended between two looks (a double fork inside RUN_LOOK_MS) is not seen (as the owner-test runner, M899).
export const RUN_LOOK_MS = 500;
export const RUN_END_MS = 10_000; // at the end, ended within this (the target)
// The sweep's limit (1.9.0 C9): a setsid child only the mark names can be adopted late under load, so the sweep keeps
// looking up to 60 s instead of stopping at the 10 s target (OT42 R3 #3: one lived 61.7 s after the end).
export const RUN_END_LIMIT_MS = 60_000;
// Short SIGTERM -> SIGKILL grace and tight bounded per-lookup timeouts (1.11.0 Q1, F220): one slow ps or lsof under
// load 80-150 never stalls the whole 60 s sweep budget; consecutive timeouts step up cleanly and reset on answer.
export const RUN_GRACE_MS = 1_500;
const SWEEP_LOOK_STEPS = [3_000, 5_000, 8_000];
const LOOK_TIMEOUT_MS = 4_000;
const SYNC_LOOK_MS = 4_000;
const WAIT_BUF = new Int32Array(new SharedArrayBuffer(4));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
function waitAndKillSync(pids, groupPid = null, graceMs = RUN_GRACE_MS) {
  let left = pids.filter((p) => p > 1 && p !== process.pid && alive(p));
  const end = Date.now() + graceMs;
  while (left.length && Date.now() < end) {
    Atomics.wait(WAIT_BUF, 0, 0, Math.min(50, Math.max(1, end - Date.now())));
    left = left.filter(alive);
  }
  if (groupPid && groupPid > 1) { try { process.kill(-groupPid, 'SIGKILL'); } catch {} }
  let killed = false;
  for (const p of left) { try { process.kill(p, 'SIGKILL'); killed = true; } catch {} }
  // Brief reap wait after SIGKILL so an immediate rerun's ps sees nothing left (non-direct children are reaped by pid 1).
  if (killed) {
    const reapEnd = Date.now() + 250;
    while (left.some(alive) && Date.now() < reapEnd) Atomics.wait(WAIT_BUF, 0, 0, 25);
  }
}
const PS_RUN = ['-A', '-o', 'pid=,ppid=,pgid=,stat=,lstart='];
export const pidsFile = (cfg, v, n) => path.join(cfg.stateDir, 'tests', v, `run-${n}.pids`);
// The run's mark (1.8.1 R3): every process of a run gets run-<n>.mark open for writing at fd 3, and keeps it through
// setsid, a parent that ended and exec, so a child that left the group before any look saw it is still the run's.
// Inside an owner-test run the run's ps can take seconds under load, so a setsid child whose parent lived 1 s was never
// seen by the 500 ms looks and outlived the run (F203, OT10). The holders are asked of lsof at the end, at a stop and at
// the next start. Known limit as before: a program that closes fd 3 for its children (node does) is found by tree only.
export const markFile = (cfg, v, n) => path.join(cfg.stateDir, 'tests', v, `run-${n}.mark`);
const LSOF = '/usr/sbin/lsof';
const LSOF_ARGS = (mark) => ['-nP', '-Fpfa', '--', mark];
/** lsof -F pfa of a mark -> the pids holding it open for writing at fd 3, never this engine. */
export function markHolders(out, self = process.pid) {
  const pids = new Set();
  let pid = null, fd = null;
  for (const l of String(out).split('\n')) {
    if (l[0] === 'p') { pid = Number(l.slice(1)); fd = null; } else if (l[0] === 'f') fd = l.slice(1);
    else if (l[0] === 'a' && fd === '3' && /[wu]/.test(l.slice(1)) && Number.isInteger(pid) && pid > 1 && pid !== self) pids.add(pid);
  }
  return pids;
}
/** Takes into procs every holder of the mark the table shows alive, started since the run did (lstart is whole seconds):
 *  an older process that opened the file later (someone reading it) is never the run's. */
export function adoptHolders(procs, table, held, since) {
  let changed = false;
  for (const pid of held) {
    const p = table.get(pid);
    if (!p || p.zombie || procs.get(pid) === p.start || !(Date.parse(p.start) >= since - 1000)) continue;
    procs.set(pid, p.start);
    changed = true;
  }
  return changed;
}
/** The mark's holders now: a Set, or null when lsof did not answer (exit 1 with nothing is "no holder"). */
const holdersOf = (mark, ms) => new Promise((ok) => {
  if (!mark || !fs.existsSync(mark)) return ok(new Set());
  try { execFile(LSOF, LSOF_ARGS(mark), { encoding: 'utf8', timeout: ms, killSignal: 'SIGKILL', env: { PATH: '/usr/sbin:/usr/bin:/bin:/sbin', LC_ALL: 'C' } }, (e, out) => ok(!e || (e.code === 1 && !e.killed && !e.signal && !String(out).trim()) ? markHolders(out) : null)); } catch { ok(null); }
});
function holdersNow(mark, ms) {
  if (!mark || !fs.existsSync(mark)) return new Set();
  try { return markHolders(execFileSync(LSOF, LSOF_ARGS(mark), { encoding: 'utf8', timeout: ms, killSignal: 'SIGKILL', env: { PATH: '/usr/sbin:/usr/bin:/bin:/sbin', LC_ALL: 'C' } })); } catch (e) { return e.status === 1 && !e.signal && !String(e.stdout ?? '').trim() ? new Set() : null; }
}
/** ps -A -o pid=,ppid=,pgid=,stat=,lstart= -> pid -> { ppid, pgid, zombie, start }. */
export function psTable(out) {
  const t = new Map();
  for (const l of String(out).split('\n')) {
    const m = l.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S.*?)\s*$/);
    if (m) t.set(Number(m[1]), { ppid: Number(m[2]), pgid: Number(m[3]), zombie: m[4].startsWith('Z'), start: m[5] });
  }
  return t;
}
/** One look: procs (pid -> start, null for the sh before its first look) drops the gone and the reused pids and takes in
 *  every process below a member by parent or group. Never this engine. Returns true when it changed. */
export function growRun(procs, table, self = process.pid) {
  let changed = false;
  for (const [pid, start] of procs) {
    const p = table.get(pid);
    if (!p || (start != null && p.start !== start)) { procs.delete(pid); changed = true; } else if (start == null) { procs.set(pid, p.start); changed = true; }
  }
  for (let grew = true; grew;) {
    grew = false;
    for (const [pid, p] of table) if (pid > 1 && pid !== self && !procs.has(pid) && (procs.has(p.ppid) || procs.has(p.pgid))) { procs.set(pid, p.start); grew = true; changed = true; }
  }
  return changed;
}
/** Signal each member the table still shows alive with the same start (default SIGKILL); returns the pids signalled.
 *  A gone one (or a zombie, ended already) never throws. */
export function killRun(procs, table, self = process.pid, sig = 'SIGKILL') {
  const ended = [];
  for (const [pid, start] of procs) {
    const p = table.get(pid);
    if (pid <= 1 || pid === self || !p || p.zombie || p.start !== start) continue;
    try { process.kill(pid, sig); ended.push(pid); } catch {}
  }
  return ended;
}
/** The tracking of one run: look() every RUN_LOOK_MS, sweep() at its end (async, aims at RUN_END_MS, up to RUN_END_LIMIT_MS), stopNow() when orch
 *  stops (sync). The members are written to file (temp + rename) whenever they change. */
export function runProcs(root, file, { lookMs = RUN_LOOK_MS, endMs = RUN_END_LIMIT_MS, graceMs = RUN_GRACE_MS, mark = null, since = Date.now() } = {}) {
  const procs = new Map([[root, null]]);
  let looking = false;
  let lookChild = null;
  let sweeping = null;
  const keep = () => {
    try {
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify([...procs].filter(([, st]) => st != null).map(([pid, start]) => ({ pid, start }))), { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch {}
  };
  const ps = (ms, track = false) => new Promise((ok) => {
    const c = execFile(PS(), PS_RUN, { encoding: 'utf8', timeout: ms, maxBuffer: 64 * 1024 * 1024, killSignal: 'SIGKILL' }, (e, out) => {
      if (track && lookChild === c) lookChild = null;
      ok(e ? null : psTable(out));
    });
    if (track) lookChild = c;
  });
  const look = async (ms = LOOK_TIMEOUT_MS) => {
    if (looking) return null;
    looking = true;
    // a look still under way when the sweep starts is dropped: its older table would take out what the sweep adopted
    try { const t = await ps(ms, true); if (t && !sweeping && growRun(procs, t)) keep(); return t; } finally { looking = false; }
  };
  const first = setTimeout(look, 50);
  const every = setInterval(look, lookMs);
  first.unref?.();
  every.unref?.();
  const quiet = () => {
    clearTimeout(first);
    clearInterval(every);
    if (lookChild) { try { lookChild.kill('SIGKILL'); } catch {} lookChild = null; }
  };
  return {
    procs,
    look,
    /** The run ended: everything of it still alive gets SIGTERM then SIGKILL after graceMs, checked until none is left (or endMs). */
    sweep() {
      if (sweeping) return sweeping;
      quiet();
      sweeping = (async () => {
        const end = Date.now() + endMs;
        const termed = new Map(); // pid -> { start, at }
        let last = null;
        let psFail = 0;
        let lsofFail = 0;
        const signalProcs = (table) => {
          const now = Date.now();
          let live = 0;
          let signalled = 0;
          for (const [pid, start] of procs) {
            const p = table.get(pid);
            if (pid <= 1 || pid === process.pid || !p || p.zombie || p.start !== start) continue;
            const prev = termed.get(pid);
            const sig = prev && (prev.start == null || prev.start === start)
              ? (now - prev.at >= graceMs ? 'SIGKILL' : null)
              : 'SIGTERM';
            if (sig) {
              try {
                process.kill(pid, sig);
                live++;
                signalled++;
                if (sig === 'SIGTERM') termed.set(pid, { start, at: now });
                else if (prev && prev.start == null) termed.set(pid, { start, at: prev.at });
              } catch (e) {
                if (e.code === 'EPERM') live++;
              }
            } else {
              if (prev.start == null) termed.set(pid, { start, at: prev.at });
              if (alive(pid)) live++;
            }
          }
          return { live, signalled };
        };
        const signalHeld = (held) => {
          const now = Date.now();
          let live = 0;
          let signalled = 0;
          for (const pid of held) {
            if (pid <= 1 || pid === process.pid) continue;
            const prev = termed.get(pid);
            const sig = prev ? (now - prev.at >= graceMs ? 'SIGKILL' : null) : 'SIGTERM';
            if (sig) {
              try {
                process.kill(pid, sig);
                live++;
                signalled++;
                if (sig === 'SIGTERM') termed.set(pid, { start: null, at: now });
              } catch (e) {
                if (e.code === 'EPERM') live++;
              }
            } else if (alive(pid)) live++;
          }
          return { live, signalled };
        };
        while (Date.now() < end) {
          const left = end - Date.now();
          const psMs = Math.max(500, Math.min(SWEEP_LOOK_STEPS[Math.min(psFail, SWEEP_LOOK_STEPS.length - 1)], left));
          const lsofMs = Math.max(500, Math.min(SWEEP_LOOK_STEPS[Math.min(lsofFail, SWEEP_LOOK_STEPS.length - 1)], left));
          let firstSig = { live: 0, signalled: 0 };
          // Bounded per-lookup timeouts so one slow ps or lsof under load never stalls the sweep; signal known procs
          // as soon as ps returns instead of waiting for a slower lsof call.
          const psP = ps(psMs).then((t) => {
            if (t) {
              last = t;
              if (growRun(procs, t)) keep();
              firstSig = signalProcs(t);
            }
            return t;
          });
          const heldP = holdersOf(mark, lsofMs);
          const [t, held] = await Promise.all([psP, heldP]);
          psFail = t ? 0 : psFail + 1;
          lsofFail = held ? 0 : lsofFail + 1;
          let adopted = false;
          let secondSig = { live: 0, signalled: 0 };
          if (t && held) {
            adopted = adoptHolders(procs, t, held, since);
            if (adopted) {
              growRun(procs, t); // catch any children of a newly adopted mark holder on the same pass
              keep();
              secondSig = signalProcs(t);
            }
          } else if (!t && held?.size) {
            // ps timed out or answered busy; the mark is private to this try, so still signal its holders now
            secondSig = signalHeld(held);
          }
          // done only once ps answered with 0 live processes and lsof answered with no new holder: never on lsof misses
          // alone, since a holder only the mark names would outlive the run (F203 class, C9)
          if (t && firstSig.live === 0 && held && !adopted && secondSig.live === 0) break;
          let wait = t ? 150 : 250;
          if (t && firstSig.signalled === 0 && secondSig.signalled === 0 && (firstSig.live > 0 || secondSig.live > 0)) {
            const now = Date.now();
            let nextKill = graceMs;
            for (const [pid] of procs) {
              const rec = termed.get(pid);
              if (rec) nextKill = Math.min(nextKill, Math.max(50, graceMs - (now - rec.at)));
            }
            wait = Math.min(400, nextKill);
          }
          wait = Math.min(wait, Math.max(0, end - Date.now()));
          if (wait > 0) await new Promise((r) => setTimeout(r, wait));
        }
        // Final SIGKILL backstop for any confirmed member that survived to endMs.
        for (const [pid, st] of procs) {
          const p = last?.get(pid);
          if (pid > 1 && pid !== process.pid && st != null && p && !p.zombie && p.start === st && termed.has(pid)) {
            try { process.kill(pid, 'SIGKILL'); } catch {}
          }
        }
        for (const [pid] of procs) if (last?.get(pid)?.zombie) procs.delete(pid); // ended, only not reaped yet
        if (![...procs.values()].some((st) => st != null)) { try { fs.rmSync(file, { force: true }); if (mark) fs.rmSync(mark, { force: true }); } catch {} } else keep();
      })();
      return sweeping;
    },
    /** orch stops: one bounded look and SIGTERM -> graceMs -> SIGKILL, before the engine exits. The pids file stays for the next start. */
    stopNow(groupPid = null) {
      quiet();
      const held = holdersNow(mark, SYNC_LOOK_MS) ?? new Set();
      let t = null;
      try { t = psTable(execFileSync(PS(), PS_RUN, { encoding: 'utf8', timeout: SYNC_LOOK_MS, maxBuffer: 64 * 1024 * 1024, killSignal: 'SIGKILL' })); } catch {}
      const targets = new Set();
      if (groupPid && groupPid > 1) { try { process.kill(-groupPid, 'SIGTERM'); } catch {} }
      if (!t) {
        // ps did not answer in time (inside an owner-test run under load): the mark's holders still go, since only the
        // run's processes hold this try's new file at fd 3 for writing; the rest is the next start's (pids file)
        for (const pid of held) if (pid > 1 && pid !== process.pid) { try { process.kill(pid, 'SIGTERM'); targets.add(pid); } catch {} }
      } else {
        growRun(procs, t);
        if (adoptHolders(procs, t, held, since)) growRun(procs, t);
        keep();
        for (const pid of killRun(procs, t, process.pid, 'SIGTERM')) targets.add(pid);
      }
      if (targets.size || groupPid) waitAndKillSync([...targets], groupPid, graceMs);
      return [...targets];
    },
  };
}

function startTest(cfg, state, r, key, { save, wake, log }) {
  const n = r.testRun.n;
  const file = testLog(cfg, r.id, n);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const fd = fs.openSync(file, 'w', 0o600);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('JO_') && k !== 'ORCH_HOME'));
  Object.assign(env, { CI: '1', JO_VERSION: r.id });
  const [bin, args] = NICE_BIN ? [NICE_BIN, ['-n', String(SESSION_NICE), '/bin/sh', '-c', cfg.test]] : ['/bin/sh', ['-c', cfg.test]];
  const t0 = Date.now();
  // R3: a new mark file each try (a leftover of an earlier one holds the old file, never this one), given at fd 3
  const mark = markFile(cfg, r.id, n);
  let markFd = null;
  try { fs.rmSync(mark, { force: true }); markFd = fs.openSync(mark, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600); } catch { markFd = null; }
  const closeMark = () => { if (markFd != null) { try { fs.closeSync(markFd); } catch {} markFd = null; } };
  let child;
  try { child = spawn(bin, args, { cwd: cfg.repo, env, detached: true, stdio: ['ignore', 'pipe', 'pipe', ...(markFd != null ? [markFd] : [])] }); } catch (e) { closeMark(); fs.closeSync(fd); return testEnded(cfg, state, r, n, { exit: 127, ms: 0, file, error: e.message }); }
  const marked = markFd != null;
  closeMark(); // only the run holds it now
  markSession(child);
  let bytes = 0;
  let cut = false;
  let closed = false;
  // A write error (a full disk) or output after the end never throws inside the engine: the log just stops.
  const write = (b) => {
    if (cut || closed) return;
    try {
      if (bytes + b.length > TEST_LOG_MAX) { fs.writeSync(fd, b.subarray(0, Math.max(0, TEST_LOG_MAX - bytes))); fs.writeSync(fd, '\n[orch: log cut at 5 MB]\n'); cut = true; return; }
      fs.writeSync(fd, b);
      bytes += b.length;
    } catch { cut = true; }
  };
  child.stdout.on('data', write);
  child.stderr.on('data', write);
  child.stdout.on('error', () => {});
  child.stderr.on('error', () => {});
  let timedOut = false;
  const group = (sig) => { try { process.kill(-child.pid, sig); } catch { try { child.kill(sig); } catch {} } };
  let groupKill = null;
  const endGroup = () => {
    if (groupKill) return;
    group('SIGTERM');
    groupKill = setTimeout(() => group('SIGKILL'), RUN_GRACE_MS);
    groupKill.unref();
  };
  const who = cfg.projectId ?? '-';
  const procs = Number.isInteger(child.pid) ? runProcs(child.pid, pidsFile(cfg, r.id, n), { mark: marked ? mark : null, since: t0 }) : null; // K2, R3
  const timer = setTimeout(() => { timedOut = true; endGroup(); procs?.sweep(); }, cfg.testLimitMs ?? TEST_LIMIT_MS);
  timer.unref();
  Object.assign(r.testRun, { status: 'running', pid: child.pid, started_at: new Date(t0).toISOString() });
  post(state, r, `Test command for ${r.id} started (${tryText(r, n)}): ${cfg.test}`);
  log(`${who} test ${r.id} ${tryText(r, n)} started (pid ${child.pid})`);
  let done = false;
  let exited = null; // { code, signal } once the command's sh exited
  const end = (code, signal, error) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    running.delete(key);
    endGroup(); // whatever of the run is still in its group gets SIGTERM then SIGKILL after grace
    procs?.sweep(); // and every process it started that left the group (K2), targeting 10 s (limit 60 s); result stays the exit
    closed = true;
    try { fs.closeSync(fd); } catch {}
    const exit = timedOut ? 124 : code ?? (signal ? 128 + (({ SIGTERM: 15, SIGKILL: 9, SIGINT: 2 })[signal] ?? 1) : 1);
    const cur = release(state, r.id);
    if (cur && cur.testRun?.n === n) testEnded(cfg, state, cur, n, { exit, ms: Date.now() - t0, file, timedOut, error });
    log(`${who} test ${r.id} try ${n} exit ${exit}`);
    save();
    wake();
  };
  child.on('error', (e) => end(127, null, e.message));
  // The end waits for 'close' (all output read, so the log's last lines are in it), at most 5 s after the exit: a
  // process that left the group and holds the pipe open does not keep the result back. The command has ended, so what
  // it left behind goes now (K2): a leftover holding the pipe then lets 'close' come at once.
  child.on('exit', (code, signal) => {
    exited = { code, signal };
    // the limit is the command's: once its sh exited the result is that exit, also while the end waits for a leftover
    // that holds the output open to be swept (inside an owner-test run that sweep can take seconds: a 124 for an exit 0)
    if (!timedOut) clearTimeout(timer);
    endGroup();
    procs?.sweep();
    const t = setTimeout(() => end(code, signal), 5000);
    t.unref();
    child.on('close', () => { clearTimeout(t); end(code, signal); });
  });
  // orch stops (K1): a try that already ended on its own (its exit, or its limit) keeps that result; one still running
  // is no result at all: its handlers go first, so the kill below is never read as its exit, nothing is stored, and
  // release.testRun stays running, which the next start reads as "the same try again" (runTests).
  const stop = (logLine) => {
    if (done) return;
    if (groupKill) { clearTimeout(groupKill); groupKill = null; }
    if (exited || timedOut) {
      procs?.stopNow(exited ? null : child.pid);
      return end(exited?.code ?? null, exited?.signal ?? null);
    }
    done = true;
    clearTimeout(timer);
    running.delete(key);
    for (const ev of ['exit', 'close', 'error']) child.removeAllListeners(ev);
    child.on('error', () => {});
    closed = true;
    try { fs.closeSync(fd); } catch {}
    procs?.stopNow(child.pid);
    logLine(`${who} test ${r.id} try ${n} stopped: orch stopped; it runs again at the next start`);
  };
  running.set(key, { child, timer, stop });
  return { release: r.id, n, pid: child.pid };
}

/** A run ended: store it, post its end line with the log, then go on (passed: flow commits; failed: T1 back or stop). */
export function testEnded(cfg, state, r, n, { exit, ms, file, timedOut = false, error = null }) {
  const at = new Date().toISOString();
  r.tests = [...(r.tests ?? []), { n, exit, ms, at, log: path.relative(cfg.stateDir, file) }];
  r.testRun = null;
  const media = copyLog(cfg, r, n, file);
  const files = media ? { attachments: [media] } : {};
  const t = r.tasks.find((x) => x.id === 'T1') ?? r.tasks[0];
  if (exit === 0) {
    post(state, r, `Test command passed on ${r.id} (${tryText(r, n)}): exit 0 in ${dur(ms)}.`, files);
    return;
  }
  const dev = t?.agent;
  const back = `T1 goes back to ${dev ?? 'a developer'} with the last ${TEST_TAIL} log lines.`;
  post(state, r, timedOut
    ? `Test command timed out on ${r.id} (${tryText(r, n)}) after 30 min (exit 124). ${back}`
    : `Test command failed on ${r.id} (${tryText(r, n)}): exit ${exit} in ${dur(ms)}.${error ? ` (${String(error).slice(0, 200)})` : ''} ${back}`, files);
  // tries since the last Try again: the 3rd failure stops the release (Q6)
  if (n >= (r.testMax ?? 3)) return stopQuick(state, cfg, r, 'the test command failed 3 times');
  let tail = '';
  try { tail = fs.readFileSync(file, 'utf8').split('\n').filter((l, i, a) => i < a.length - 1 || l).slice(-TEST_TAIL).join('\n'); } catch {}
  const remark = `Test command failed (exit ${exit}) on ${tryText(r, n)}. Last ${TEST_TAIL} lines:\n${tail}\nFix it, then jo task done T1 --paths ... again.`;
  if (!t) return;
  post(state, r, remark, { to: 'developer', task: t.id });
  const ag = dev && state.agents.find((a) => a.id === dev);
  if (ag && ag.session_id && ['done', 'failed', 'stopped'].includes(ag.status) && ag.stop_reason !== 'dropped') {
    Object.assign(t, { status: 'doing', agent: ag.id });
    Object.assign(ag, { status: 'resume', reopened: 0, next_prompt: `${remark}\n\nThen finish "done".` });
  } else if (ag && ['running', 'waiting', 'resume', 'queued'].includes(ag.status)) {
    Object.assign(t, { status: 'doing', agent: ag.id });
    ag.next_prompt = ag.next_prompt ? `${ag.next_prompt}\n\n${remark}` : remark;
  } else Object.assign(t, { status: 'todo', agent: null }); // a new developer job
  t.remark = remark;
  t.remark_agent = null;
}

// The log as a file chip on the end line: a copy in the state's inbox (served by /file/ like other files).
function copyLog(cfg, r, n, file) {
  try {
    const dir = path.join(cfg.stateDir, 'inbox');
    fs.mkdirSync(dir, { recursive: true });
    const name = `${Date.now()}-test-${r.id}-run-${n}.log`;
    fs.copyFileSync(file, path.join(dir, name));
    return path.join(dir, name);
  } catch { return null; }
}

/** The owner's Try again (Q7): 3 more tries and a run at once. */
export function retryTests(state, cfg, r) {
  r.stopped = null;
  r.testMax = (r.tests?.length ?? 0) + 3;
  r.testRun = { status: 'due', n: (r.tests?.length ?? 0) + 1, pid: null, started_at: null };
  return r.testRun.n;
}

/** Ends this engine's test runs (engine shutdown, any signal it can catch): nothing is stored for a try still running,
 *  every process of it is ended, one engine.log line, and the same try runs again at the next start (1.7.1 K1). */
export function stopTests(log = () => {}) {
  stopping = true;
  for (const x of [...running.values()]) { try { x.stop(log); } catch {} }
  running.clear();
}
