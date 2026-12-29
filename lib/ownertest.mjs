// The owner-test runner (1.6.0, owner C175): a QAQC agent of a release in QAQC runs one of its owner-only test scripts
// at normal priority, on a clean git archive of the build commit, closed off from the network, the owner's data and
// orch itself, instead of asking the owner to run it in a terminal.
//
//   jo owner-test run <script> [--with <file>]... [--timeout <min>]   ownerTest.run  -> { id, state }
//   jo owner-test list | jo owner-test log <OTn> [--tail N]           ownerTest.list, .show, .log
//
// One runner per engine (lib/engine.mjs creates it), orch-wide: 2 runs at a time over every project, 10 waiting,
// first in first out. A run's record is state.ownerTests[] of its project; only the engine writes it. Its folder:
//
//   ORCH_HOME/owner-tests/<project>/<OTn>/
//     build/ (git archive of the build commit, no .git)  input/ (the script and every --with file)
//     home/  tmp/  orch-home/  state/ (HOME, TMPDIR, ORCH_HOME, JO_STATE_DIR of the run)  log.txt  result.json
//
// Two walls, each holding alone (safety.html):
//   1. Confinement (S1-S3): the script runs under macOS sandbox-exec with a profile made per run: network only to
//      loopback and never to the engine's own ports (or 4790, 4791); writes only inside the run folder; no reads of
//      ORCH_HOME outside it, of any project's repository or R&D clones, or of the owner's home folder (the folder of the
//      engine's node excepted); no launchd jobs, Apple events, LaunchServices opens, and no launchctl, at, batch,
//      osascript, open, tmux or screen; pseudo-terminals of its own only, never a terminal outside it (1.6.2 G2). Its ps
//      (<run>/.bin/ps) lists every process the run started, found also through the sandbox itself (1.6.2 G1). Where
//      it cannot be set up (another system, the tool missing, a profile that fails its probe) the command is refused (S9). JO_OWNER_TEST_CONFINE=off (tests only, read at engine start)
//      lifts this wall so the second one can be tested alone.
//   2. The owner check (S4): every process of a run, at any depth, is an agent to the live engine. A run runs at the
//      engine's own nice, so the nice mark cannot say it; the runner keeps the pids of each run instead (pids(),
//      fresh() for lib/server.mjs originOf): the root and everything found below it, by parent, by process group, by
//      holding the run's log.txt open (every process gets it as fd 3, and keeps it through setsid, a parent that
//      exits, env -i and system programs), or by a working folder inside the run folder. A run's pids stay marked
//      while any of them lives, after the run ended too. Test engines the run starts know nothing of it: there the run
//      is the owner (S5).
// When a run ends, in any state, every process in its sandbox is ended with what tracking knew, within 10 s: the kernel
// says which processes those are, and nothing a run does takes one out of it (1.7.0 C5, bySandbox()).
// No token reaches a run (S7): its environment is the fixed list of R3, and a --with file holding a token is refused.
import { execFile, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { engineTokens, holdsToken } from './commands.mjs';
import * as lead from './lead.mjs';
import { agentNice, markOff } from './runner.mjs';
import { projectCfg } from './config.mjs';
import { listProjects } from './projects.mjs';
import * as rnd from './rnd.mjs';
import { nextId } from './store.mjs';

export const LIMITS = { running: 2, waiting: 10, logBytes: 5 * 1024 * 1024, scriptBytes: 1024 * 1024, withFiles: 10, withBytes: 20 * 1024 * 1024, keepDays: 7, defaultMin: 30, maxMin: 60, killAfterMs: 5000, copyBytes: 1024 * 1024 * 1024, copyFiles: 50_000 };
export const LIVE_PORTS = [4790, 4791]; // the live engine's own two: never reachable from a run, whatever engine runs it
export const CUT_LINE = '[orch: log cut at 5 MB; the run went on]';
const KINDS = { '.sh': '/bin/sh', '.mjs': process.execPath, '.js': process.execPath };
const ENDED = ['passed', 'failed', 'timed-out', 'stopped'];

// R2: the refusals, in their order (runner.html). Each is the whole answer (exact): jo prints it, exit 1, API 400.
export const OT_PROJECT_ONLY = 'jo owner-test is a project command.';
export const OT_ONLY_QAQC = 'Only a QAQC agent or a developer with a task in build can run an owner test.';
export const OT_OFF = 'The owner-test runner is off. Ask the owner in the room, or ask them to turn it on in home Settings > Owner-test runner.';
const OT_DROPPED = (v) => `${v} was dropped.`;
const OT_NOT_QAQC = (v, stage) => `${v} is in ${stage}: owner tests run only while the release is in QAQC.`;
// 1.8.0 D2: the developer rows (5a, 5b, 6a, 16a). "Only QAQC" rows never answer a developer and these never answer QAQC.
const OT_DEV_NOT_BUILD = (v, stage) => `${v} is in ${stage}: a developer runs owner tests only while the release is in build.`;
const OT_TASK_DONE = (t) => `${t} is done: a developer runs owner tests only while its task is in build.`;
export const OT_NO_TASK = 'You have no task in build: a developer runs owner tests only for its own task.';
const OT_DEV_BUSY = (id, t) => `${id} is still queued or running for ${t}: wait for it to end.`;
export const OT_TREE_BIG = 'The working tree is over 1 GB or 50,000 files (ignored files left out); an owner test copies at most that.';
const OT_NO_BUILD = (v) => `${v} has no build commit to test.`;
export const OT_NICE = (n) => `Owner tests cannot run: orch runs at nice ${n}, not normal priority. Restart orch at normal priority.`;
export const OT_NO_CONFINE = 'Owner tests cannot run here: orch cannot confine a run on this machine (needs macOS).';
export const OT_NO_SCRIPT = 'jo owner-test run needs a script: jo owner-test run <file>';
const OT_NO_FILE = (p) => `No file ${p}.`;
export const OT_KIND = 'An owner-test script ends in .sh, .mjs or .js.';
const OT_BIG = (name) => `${name} is over 1 MB.`;
export const OT_MANY = 'At most 10 --with files.';
export const OT_WITH_BIG = 'The --with files are over 20 MB together.';
const OT_SAME_NAME = (name) => `Two --with files are named ${name}.`;
const OT_OUTSIDE = (p) => `${p} is outside your repository and the temp folder.`;
const OT_HARD_LINK = (p) => `${p} is a hard link; copy it instead.`;
const OT_TOKEN = (p) => `${p} holds an orch token; it is not copied.`;
export const OT_TIMEOUT = '--timeout is whole minutes from 1 to 60.';
export const OT_QUEUE_FULL = '10 owner-test runs are waiting; try again later.';
// R7 and the readers' own rules (not worded by the document: posted as a decision).
const OT_UNKNOWN = (id) => `No owner-test run ${id}.`;
const OT_DELETED = (id, at) => `${id}'s log was deleted on ${dayMonth(at)} (kept 7 days).`;
export const OT_LIST_WHO = 'Only the agents of this project and the owner see its owner-test runs.';
export const OT_LOG_WHO = 'Only a QAQC agent, the developer who ran it or the owner can read an owner-test log.';
export const OT_TAIL = '--tail is a whole number from 1 to 100000.';
export const OT_NONE = 'No owner-test runs yet.';

const exact = (text) => Object.assign(new Error(text), { exact: true });
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n) => String(n).padStart(2, '0');
export const dayMonth = (iso) => { const d = new Date(iso); return `${pad(d.getDate())} ${MONTHS[d.getMonth()]}`; };
export const hhmm = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '-' : `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
/** "4 min 12 s", under a minute "12 s" (R5). */
export function duration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}
const took = (rec) => duration(Date.parse(rec.endedAt) - Date.parse(rec.startedAt));
const inside = (f, dir) => f === dir || f.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);
const safe = (fn) => { try { return fn(); } catch { return null; } };
const real = (d) => { try { return d && fs.realpathSync(d); } catch { return null; } };

/** The 1.8.0 D10 fields of a record; one made before 1.8.0 has none and reads as a QAQC run on a build commit. */
export const roleOf = (rec) => (rec?.role === 'developer' ? 'developer' : 'qaqc');
export const isDev = (rec) => roleOf(rec) === 'developer';
export const taskOf = (rec) => (isDev(rec) ? rec.task ?? null : null);
export const sourceOf = (rec) => (isDev(rec) && rec.source === 'working-tree' ? 'working-tree' : 'build');
/** What jo prints for a record's state (R5): the first line while queued or running, the result line at its end. */
export function stateLine(rec, running = []) {
  const full = `Full log: jo owner-test log ${rec.id}`;
  switch (rec.state) {
    case 'queued': return running.length >= LIMITS.running
      ? `${rec.id} queued: ${running.length} owner-test runs are running (${running.map((x) => `${x.id} ${x.projectName}`).join(', ')}). It starts when one ends.`
      : null; // a place is free: it starts at once (or when the runner is on again)
    case 'running': return isDev(rec)
      ? `${rec.id} started: ${rec.script} on the working tree of ${rec.release} (${rec.task}, base ${rec.build}), limit ${rec.timeoutMin} min.`
      : `${rec.id} started: ${rec.script} on ${rec.release} build ${rec.build}, limit ${rec.timeoutMin} min.`;
    case 'passed': return `${rec.id} passed: exit 0 in ${took(rec)}. ${full}`;
    case 'failed': return rec.notStarted ? `${rec.id} could not start: ${rec.why}.` : rec.exit == null ? `${rec.id} failed: ${rec.why}. ${full}` : `${rec.id} failed: exit ${rec.exit} in ${took(rec)}. ${full}`;
    case 'timed-out': return `${rec.id} timed out after ${rec.timeoutMin} min and was stopped. ${full}`;
    case 'stopped': return `${rec.id} stopped: ${rec.why}.`;
    default: return null;
  }
}
/** The release thread line of a run that started (R6): no path, no log content. */
export function threadLine(rec) {
  // D7: a developer's run names the developer and the task, and the working tree's base (HEAD at copy time).
  const head = isDev(rec)
    ? `Owner test ${rec.id} by developer ${rec.agent} (${rec.task}): ${rec.script} on the working tree (base ${rec.build})`
    : `Owner test ${rec.id} by QAQC ${rec.aspect} (${rec.agent}): ${rec.script} on build ${rec.build}`;
  switch (rec.state) {
    case 'passed': return `${head} passed, exit 0 in ${took(rec)}.`;
    case 'failed': return rec.exit == null ? `${head} failed (${rec.why}).` : `${head} failed, exit ${rec.exit} in ${took(rec)}.`;
    case 'timed-out': return `${head} timed out after ${rec.timeoutMin} min.`;
    case 'stopped': return `${head} stopped (${rec.why}).`;
    default: return null;
  }
}
/** How long a run has been running or waiting (1.9.0 C4): "12 s", "1 min", "4 min 12 s"; the ended lines keep
 *  duration() as they were. */
export function elapsed(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s} s` : s % 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${Math.floor(s / 60)} min`;
}
/** One jo owner-test list line (R7): OT3  1.6.0  behaviour  gate.sh  passed  exit 0  4 min 12 s  18:04. A running line
 *  has the time since its start and the start clock, a queued one the time waiting and the queued clock (C4, F206):
 *  OT8  1.8.0  T3  check.mjs  running  1 min  18:10. at: now, for those two. */
export function listLine(rec, at = Date.now()) {
  const parts = [rec.id, rec.release, isDev(rec) ? rec.task : rec.aspect, rec.script, rec.state]; // D8: the task for a developer's run
  const since = rec.state === 'running' ? rec.startedAt : rec.state === 'queued' ? rec.queuedAt : null;
  if (since && !rec.endedAt && !Number.isNaN(Date.parse(since))) return [...parts, elapsed(at - Date.parse(since)), hhmm(since)].join('  ');
  if (rec.exit != null) parts.push(`exit ${rec.exit}`);
  if (rec.startedAt && rec.endedAt) parts.push(took(rec));
  if (rec.endedAt) parts.push(hhmm(rec.endedAt));
  return parts.join('  ');
}
/** The jo show line of a release with runs (R10): Owner tests: OT3 passed, OT4 failed (exit 1), OT5 running */
export function showLine(runs) {
  if (!runs?.length) return null;
  const word = (r) => (r.state === 'failed' && r.exit != null ? `failed (exit ${r.exit})` : r.state === 'timed-out' ? 'timed out' : r.state);
  // D8: a developer's run names its task (OT7 passed (T2), OT9 failed (exit 1, T2)); QAQC entries as 1.6.x
  const one = (r) => { const w = word(r); if (!isDev(r)) return `${r.id} ${w}`; return w.endsWith(')') ? `${r.id} ${w.slice(0, -1)}, ${r.task})` : `${r.id} ${w} (${r.task})`; };
  return `Owner tests: ${runs.map(one).join(', ')}`;
}

// ── the confinement profile (S1-S3) ─────────────────────────────────────────────────────────────────────────────
const sb = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
/** The sandbox-exec profile of one run. Later rules win over earlier ones. Paths are real paths (/private/tmp). */
export function profile({ run, ports = [], denyRead = [], allowRead = [], sockets = [] }) {
  const L = ['(version 1)', '(allow default)'];
  // S1: no network but loopback; never the engine's own ports. DNS goes through a unix socket outside: refused.
  L.push('(deny network*)', '(allow network-bind (local ip "*:*"))', '(allow network-inbound (local ip "localhost:*"))', '(allow network-outbound (remote ip "localhost:*"))');
  L.push(`(allow network* (local unix-socket (subpath ${sb(run)})) (remote unix-socket (subpath ${sb(run)})))`);
  for (const k of sockets) L.push(`(allow network-outbound (remote unix-socket (literal ${sb(k)})))`); // the run's ps (E3)
  for (const p of [...new Set(ports.filter((x) => Number.isInteger(x) && x > 0))]) L.push(`(deny network-outbound (remote ip "localhost:${p}"))`);
  // S2: writes only inside the run folder (and the devices every program writes to).
  L.push('(deny file-write*)', `(allow file-write* (subpath ${sb(run)}) (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (literal "/dev/dtracehelper") (literal "/dev/stdout") (literal "/dev/stderr") (regex #"^/dev/fd/"))`);
  // ...but never the run folder itself: removed or renamed, the kernel's sandbox check on it would find none of the run's
  // processes (1.7.0 C5 review). Inside it the run creates and removes as before.
  L.push(`(deny file-write-unlink (literal ${sb(run)}))`);
  // G2 (1.6.2): a run opens pseudo-terminals of its own (script, expect-style tools): /dev/ptmx, and a /dev/ttys<n>
  // only with the pty extension the kernel gives the process that opened it there. Every other terminal device (the
  // owner's shell, another agent's, the console) is never opened, read or written (F182: script's openpty failed).
  L.push('(deny file-read* file-write* file-ioctl (regex #"^/dev/(tty.+|pty.*|ptmx|console)$"))', '(allow pseudo-tty)', '(allow file-read* file-write* file-ioctl (literal "/dev/ptmx"))', '(allow file-read* file-write* file-ioctl (require-all (regex #"^/dev/ttys[0-9]+$") (extension "com.apple.sandbox.pty")))');
  if (denyRead.length) L.push(`(deny file-read-data ${denyRead.map((d) => `(subpath ${sb(d)})`).join(' ')})`);
  L.push(`(allow file-read-data (subpath ${sb(run)})${allowRead.map((d) => ` (subpath ${sb(d)})`).join('')})`);
  // S3: no hand-off to another service that would start a process outside the run.
  L.push('(deny job-creation)', '(deny appleevent-send)', '(deny lsopen)', '(deny process-exec (regex #"/(launchctl|at|atq|atrm|batch|osascript|open|tmux|screen)$"))');
  // /bin/ps never runs (a sandbox cannot start a setuid program anyway): run outside the sandbox it printed every
  // process's environment, agents' JO_TOKEN included, into the log (1.6.0 F172). The run's own ps (<run>/.bin/ps,
  // first on its PATH) asks the engine, which answers only the lines of the run's own processes (E3).
  L.push('(deny process-exec (literal "/bin/ps"))');
  // No signal to a process outside the run (the engine, a session): only to its own processes. The developer-tool
  // shims' cache file (xcrun_db in the user's temp folder) is not writable: one written by a run would point the
  // engine's own git at a program of the run; git works without writing it.
  L.push('(deny signal)', '(allow signal (target same-sandbox))');
  return L.join('\n');
}

// ── the processes of a run (S4, R9) ─────────────────────────────────────────────────────────────────────────────
const SYS_ENV = { PATH: '/usr/sbin:/usr/bin:/bin:/sbin', LC_ALL: 'C' };
const run$ = (bin, args, ms = 5000) => look(bin, args, ms).then((x) => x.out);
/** The system's short text for an error code a program could not start with (1.8.1 R4: "Operation not permitted"). */
const ERR_TEXT = { EPERM: 'Operation not permitted', EACCES: 'Permission denied', ENOENT: 'No such file or directory', ENOEXEC: 'Exec format error', EAGAIN: 'Resource temporarily unavailable' };
export const errText = (code) => ERR_TEXT[code] ?? String(code ?? 'unknown error');
/** One look with a time limit: { ok, out, cannot }. ok is false when it failed or ran out of time; lsof's exit 1 with
 *  nothing to say (no process holds the file) is an answer. cannot is the system's text when the program could not
 *  start at all (inside an owner-test run /bin/ps is denied: EPERM), so the look can never tell (R4). Never rejects. */
function look(bin, args, ms = 5000) {
  return new Promise((resolve) => {
    try {
      const c = execFile(bin, args, { timeout: ms, maxBuffer: 64 * 1024 * 1024, env: SYS_ENV, killSignal: 'SIGKILL' }, (e, out) => resolve({ ok: !e || (e.code === 1 && !e.killed && !e.signal && /lsof$/.test(bin)), out: String(out ?? ''), cannot: e && typeof e.code === 'string' && e.syscall?.startsWith('spawn') ? errText(e.code) : null }));
      c.stdin?.on('error', () => {});
    } catch (e) { resolve({ ok: false, out: '', cannot: errText(e?.code) }); }
  });
}
/** One step of a start (git archive, tar, mkfifo): resolves when the program exits 0, else rejects with an error that
 *  names the step. Every way a child can fail (not found, killed, a time limit, output) is an error of this promise,
 *  never an unhandled event: nothing a run does may end the engine (1.6.1 E1). */
export function step(name, bin, args, { env = SYS_ENV, ms = 600_000 } = {}) {
  return new Promise((ok, bad) => {
    let child;
    try { child = execFile(bin, args, { env, timeout: ms, maxBuffer: 1024 * 1024, killSignal: 'SIGKILL' }, (e, out, err) => {
      if (!e) return ok();
      const why = e.code === 'ENOENT' ? `${bin} not found` : e.killed || e.signal ? `killed (${e.signal ?? 'SIGKILL'})` : `exit ${e.code}${String(err ?? '').trim() ? `: ${String(err).trim().split('\n')[0].slice(0, 200)}` : ''}`;
      bad(Object.assign(new Error(`at ${name}: ${why}`), { step: name }));
    }); } catch (e) { return bad(Object.assign(new Error(`at ${name}: ${e.message}`), { step: name })); }
    child.stdin?.on('error', () => {});
    child.stdout?.on('error', () => {});
    child.stderr?.on('error', () => {});
  });
}
/** pid -> { ppid, pgid, nice, tty, start } of every process. start is ps lstart ("Sun Dec 27 14:42:01 2026"): with
 *  the pid it names one process, so a pid used again by a later process is not taken for a run's (1.6.1 E4). */
export function parseTable(out) {
  const t = new Map();
  for (const l of String(out).split('\n')) {
    const m = l.match(/^\s*(\d+)\s+(\d+)\s+(\d+)(?:\s+(-?\d+)\s+(\S+)(?:\s+(\S.*?))?)?\s*$/);
    if (m) t.set(Number(m[1]), { ppid: Number(m[2]), pgid: Number(m[3]), nice: m[4] == null ? 0 : Number(m[4]), tty: m[5] && m[5] !== '??' ? m[5] : null, start: m[6] ?? null });
  }
  return t;
}
/** ps columns parseTable reads. */
export const PS_COLS = 'pid=,ppid=,pgid=,nice=,tty=,lstart=';
/** lsof -F pn output -> [{ pid, name }]. */
export function parseLsof(out) {
  const rows = [];
  let pid = null;
  for (const l of String(out).split('\n')) {
    if (l[0] === 'p') pid = Number(l.slice(1));
    else if (l[0] === 'n' && pid) rows.push({ pid, name: l.slice(1) });
  }
  return rows;
}
/** The pids of each run after one look: what was known, plus every process below it by parent or group, every holder
 *  of its mark file, every process working inside its folder. runs: [{ pids: Set, mark, dir }]; ignore: never these.
 *  A process found only by the mark or its working folder joins unless it has a terminal (the owner's shell after a cd
 *  there) or runs at the agent mark (an agent's command there: an agent anyway, and never the run's to end or list). */
export function closure(runs, table, holders, cwds, ignore = new Set(), markNice = null) {
  // An ignored pid (the engine: it holds every run's log file open) is never added, so nothing grows from it: grown
  // from the engine, a run's set took every child of the engine, and ending OT7 killed OT8 (1.6.0 T1 test).
  const may = (p) => p > 1 && table.has(p) && !ignore.has(p);
  for (const r of runs) {
    const s = new Set([...r.pids].filter(may));
    // a holder of the mark or a process working in the folder joins only if it is not someone's shell or an agent's
    // command: an agent's grep that opened the mark joined, and the run's ps showed its environment (1.6.1 review)
    const own = (pid) => may(pid) && !table.get(pid).tty && !(markNice != null && table.get(pid).nice >= markNice);
    for (const h of holders) if (h.name === r.mark && own(h.pid)) s.add(h.pid);
    for (const c of cwds) if (inside(c.name, r.dir) && own(c.pid)) s.add(c.pid);
    for (let grew = true; grew;) {
      grew = false;
      for (const [pid, p] of table) if (!s.has(pid) && may(pid) && (s.has(p.ppid) || s.has(p.pgid))) { s.add(pid); grew = true; }
    }
    r.pids = s;
  }
}
// ── the run's ps (1.6.1 E3) ─────────────────────────────────────────────────────────────────────────────────────
// ps as macOS has it (its usage: [-AaCcEefhjlMmrSTvwXx] [-O fmt | -o fmt] [-G gid] [-g grp] [-u [uid]] [-p pid]
// [-t tty] [-U user]): the options that take the next word as their value, -u that takes only the rest of its word,
// those that pick the columns (else ps draws its default), and those that list every process.
const PS_TAKES = new Set(['g', 'G', 'O', 'o', 'p', 't', 'U']);
const PS_FORMAT = new Set(['f', 'j', 'l', 'O', 'o', 'v']);
const PS_ALL = new Set(['A', 'a', 'd', 'e']); // -d is -A without session leaders
export const PS_LIMITS = { args: 64, argBytes: 4096, outBytes: 16 * 1024 * 1024, atOnce: 4 };
/** The /bin/ps argv for the flags a run gave its ps (args), the run's processes being pids: a pid and a start column
 *  of the engine's own first (the filter reads them: with its start a pid names one process); an old-style first
 *  word read as BSD ps reads it ("eww" is -E -ww, "aux" is -ax with the user columns); ps's default columns when
 *  the flags pick none; and every process (-A, -a, -d, -e) narrowed to the run's own (-p), so ps reads the environment of
 *  those alone. env false drops every environment flag (-E, the "e" of an old-style word): for the processes found
 *  only through the sandbox (1.6.2 G1). Throws on what is not a list of short strings. */
export function psArgv(args, pids = [], { env = true } = {}) {
  if (!Array.isArray(args) || args.length > PS_LIMITS.args || args.some((a) => typeof a !== 'string' || a.length > PS_LIMITS.argBytes || a.includes('\0'))) throw new Error('ps: bad arguments');
  const a = [...args];
  let format = null;
  if (a.length && /^\d+$/.test(a[0])) a.splice(0, 1, '-p', a[0]);
  else if (a.length && a[0] !== '' && !a[0].startsWith('-')) {
    let w = a[0].replace(/e/g, env ? 'E' : '');
    if (w.includes('u')) { w = w.replace(/u/g, ''); format = ['-o', 'user,pid,%cpu,%mem,vsz,rss,tt,stat,started,time,command']; }
    a.splice(0, 1, ...(w ? [`-${w}`] : []));
    format ??= /[jlv]/.test(w) ? [] : ['-o', 'pid,tt,stat,time,command'];
  }
  let picked = false, all = false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    if (!x.startsWith('-') || x === '-' || x === '--') continue;
    let keep = '-', value = false;
    for (let k = 1; k < x.length; k++) {
      if (PS_FORMAT.has(x[k])) picked = true;
      if (PS_ALL.has(x[k])) { all = true; continue; }
      if (!env && x[k] === 'E') continue;
      if (PS_TAKES.has(x[k]) || x[k] === 'u') { keep += x.slice(k); value = PS_TAKES.has(x[k]) && k === x.length - 1; break; }
      keep += x[k];
    }
    if (keep === '-') { a.splice(i, 1); i--; } else { a[i] = keep; if (value) i++; }
  }
  const cols = format ?? (picked ? [] : ['-o', 'pid,tty,time,command']);
  const only = all ? ['-p', pids.length ? pids.join(',') : '1'] : [];
  return ['-o', 'pid=,lstart=', ...cols, ...a, ...only];
}
/** ps output (made with psArgv) cut to the lines of the processes in keep (pid -> start), the engine's two columns
 *  taken off. Every line of a process starts with them, all of one width; anything else but the header goes. ps
 *  writes a newline inside an environment value as \012, so a process is one line. { out, dropped, kept }
 *  The lstart column is 28 wide (24 characters and 4 spaces) and one space parts it from the next: all five spaces go
 *  with the head, so what is left is laid out as /bin/ps lays out the run's own columns (1.8.1 R2: one space taken left
 *  4 before every command= line, and a reader anchored at column 1 counted 0, F203). */
const PS_HEAD = /^\s*(\d+) ([A-Z][a-z]{2} [A-Z][a-z]{2} [ \d]\d \d\d:\d\d:\d\d \d{4}) {5}/;
const oneSpace = (x) => String(x ?? '').trim().replace(/\s+/g, ' ');
export function psFilter(out, keep) {
  const lines = String(out).split('\n');
  if (lines.at(-1) === '') lines.pop();
  const width = lines.map((l) => l.match(PS_HEAD)?.[0].length).find(Boolean);
  const res = [];
  const rows = []; // [pid, line] of each line kept
  let head = null;
  let dropped = 0, kept = 0;
  lines.forEach((l, i) => {
    const m = (width && l.length < width ? l.padEnd(width) : l).match(PS_HEAD); // a last column ps left empty
    if (m) {
      const pid = Number(m[1]);
      if (m[0].length === width && keep.has(pid) && oneSpace(keep.get(pid)) === oneSpace(m[2])) { res.push(l.slice(width)); rows.push([pid, l.slice(width)]); kept++; } else dropped++;
    } else if (i === 0 && width && /^ +$/.test(l.slice(0, width)) && !/\d/.test(l.slice(0, width))) res.push(head = l.slice(width));
    else if (i === 0 && !width && !/=/.test(l)) res.push(head = l.trimStart()); // a header and no process line
    else dropped++;
  });
  return { out: res.length ? res.join('\n') + '\n' : '', dropped, kept, head, rows };
}
/** The run's ps: a shell file that runs this small client with the engine's node. It sends its flags to the engine
 *  on the run's own socket and writes what comes back. */
const PS_CLIENT = `// The ps of an owner-test run (written by orch, lib/ownertest.mjs): the engine runs /bin/ps and answers only the
// lines of this run's own processes, never another process's environment (1.6.1 E3).
const net = require('node:net');
const sock = process.env.OT_PS_SOCK || require('node:fs').readFileSync(__dirname + '/ps.sock.path', 'utf8').trim();
const c = net.connect(sock);
let buf = '';
c.setEncoding('utf8');
c.on('connect', () => c.write(JSON.stringify({ args: process.argv.slice(2) }) + '\\n'));
// The engine may first ask which of some pids this process can signal: inside the run's sandbox that is exactly the
// run's own processes, also after setsid or a parent that exited (1.6.2 G1). The answer comes last, with no newline.
const can = (p) => { try { process.kill(p, 0); return true; } catch { return false; } };
c.on('data', (d) => {
  buf += d;
  for (let nl; (nl = buf.indexOf('\\n')) >= 0;) {
    const line = buf.slice(0, nl);
    buf = buf.slice(nl + 1);
    let m; try { m = JSON.parse(line); } catch { m = null; }
    if (m && Array.isArray(m.probe)) c.write(JSON.stringify({ same: m.probe.filter((p) => Number.isInteger(p) && p > 1 && can(p)) }) + '\\n');
  }
});
c.on('error', (e) => { process.stderr.write('ps: ' + e.message + '\\n'); process.exit(1); });
c.on('end', () => {
  let r; try { r = JSON.parse(buf); } catch { process.stderr.write('ps: no answer\\n'); process.exit(1); }
  process.stdout.write(r.out || '', () => { if (r.err) process.stderr.write(r.err); process.exitCode = Number.isInteger(r.code) ? r.code : 1; });
});
`;
/** At most n bytes of an open file: a file that grows while it is read is never read in full. */
function readAtMost(fd, n) {
  const buf = Buffer.alloc(n);
  let got = 0;
  for (let k; got < n && (k = fs.readSync(fd, buf, got, n - got, null)) > 0;) got += k;
  return buf.subarray(0, got);
}
const kill = (pid, sig) => { try { process.kill(pid, sig); return true; } catch { return false; } };

// ── the run's sandbox (1.7.0 C5) ────────────────────────────────────────────────────────────────────────────────
// Which processes are a run's, asked of the kernel: a process in the run's sandbox may write inside the run folder and
// not in the folder above it, and only that sandbox answers so (an unsandboxed process may write both, another run's neither).
// A run cannot leave its sandbox or change it: setsid, nice 11, a parent that exits, closing fd 3, a cd elsewhere all
// keep it, so a nice 11 setsid child whose parent exited (1.6.2 L1), which tracking skips at the agent nice, is still
// found and ended. sandbox_check is a C call; osascript's JavaScript reaches it on a stock macOS (no build step).
// It is variadic: on arm64 a variadic argument goes on the stack, after the eight register arguments, so the path is
// the ninth argument there; on x86_64 it is the fourth. A wrong layout reads one same value for both paths and so
// finds nothing, never a wrong process. Both paths must exist: sandbox_check answers no for a path that does not.
const SANDBOX_JXA = `function run(argv) {
  const arm = argv[0] === 'arm64';
  ObjC.bindFunction('sandbox_check', arm ? ['int', ['int', 'char *', 'int', 'long', 'long', 'long', 'long', 'long', 'char *']] : ['int', ['int', 'char *', 'int', 'char *']]);
  const may = (pid, p) => (arm ? $.sandbox_check(pid, 'file-write-data', 1, 0, 0, 0, 0, 0, p) : $.sandbox_check(pid, 'file-write-data', 1, p));
  return argv.slice(3).map(Number).filter((pid) => may(pid, argv[1]) === 0 && may(pid, argv[2]) === 1).join(' ');
}`;
/** The osascript argv that names, of pids, the processes in the sandbox of the run whose real folder is dir. */
export function sandboxArgs(dir, pids) {
  return ['-l', 'JavaScript', '-e', SANDBOX_JXA, os.machine?.() === 'arm64' ? 'arm64' : 'x86_64', dir, path.dirname(dir), ...pids.map(String)];
}
/** osascript's answer -> the pids it named (only of those asked). */
export function sandboxPids(out, asked) {
  const ask = new Set(asked);
  return new Set(String(out).trim().split(/\s+/).filter((x) => /^\d+$/.test(x)).map(Number).filter((p) => ask.has(p)));
}
/** The pids to ask about: every process started since the run did (ps start times are whole seconds), never those in
 *  never. A start ps did not give is asked too: the kernel decides. */
export function sandboxAsk(table, startedAt, never = new Set()) {
  const since = Date.parse(startedAt ?? '') - 2000;
  return [...table.keys()].filter((p) => p > 1 && !never.has(p) && !(Date.parse(table.get(p).start ?? '') < since));
}

// ── the developer's working-tree copy (1.8.0 D3) ────────────────────────────────────────────────────────────────
// A worker thread does it, so the engine's event loop and its file threads stay free (a 500 MB copy, /api/state within
// 2 s). It only reads the tree: git ls-files (no command that writes, GIT_OPTIONAL_LOCKS=0, no fsmonitor, no untracked
// cache), then lstat and open. 'list' gives what build/ will hold (tracked files as on disk, untracked files git does
// not ignore, symbolic links, submodules and nested repositories as empty folders; no .git, nothing deleted, nothing
// under a link) and stops at 50,000 entries or 1 GB (16a); 'copy' writes it into build/, leaving out a file holding an
// orch token or one it cannot read. A file is read once: its bytes go to build/ while the words are checked.
const GIT_ENV = () => ({ ...SYS_ENV, PATH: `${SYS_ENV.PATH}:/opt/homebrew/bin:/usr/local/bin`, HOME: os.homedir(), GIT_OPTIONAL_LOCKS: '0' });
export const COPY_WORKER = `
const { parentPort, workerData: w } = require('node:worker_threads');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const git = (args) => execFileSync('/usr/bin/nice', ['-n', '11', 'git', '-C', w.repo, '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', ...args], { env: w.env, maxBuffer: 256 * 1024 * 1024, timeout: 600000, stdio: ['ignore', 'pipe', 'pipe'] }).toString('utf8');
const okRel = (p) => !!p && !path.isAbsolute(p) && !p.split('/').some((x) => x === '..' || x === '.' || x === '') && p.split('/')[0] !== '.git';
function list() {
  let head = null;
  try { head = git(['rev-parse', '--verify', '-q', 'HEAD']).trim() || null; } catch {}
  const seen = new Set();
  const entries = [];
  for (const line of git(['ls-files', '-z', '-s']).split('\\0')) {
    const tab = line.indexOf('\\t');
    if (tab < 0) continue;
    const rel = line.slice(tab + 1);
    if (seen.has(rel)) continue; // a conflict lists one path at each stage
    seen.add(rel);
    entries.push({ rel, empty: line.startsWith('160000 ') });
  }
  for (const line of git(['ls-files', '-z', '--others', '--exclude-standard']).split('\\0')) {
    if (!line) continue;
    const rel = line.replace(/\\/$/, ''); // a nested repository: git names its folder only
    if (seen.has(rel)) continue;
    seen.add(rel);
    entries.push({ rel, empty: line.endsWith('/') });
  }
  if (entries.length > w.maxFiles) return { big: true, head };
  const dirs = new Map();
  const parentsOk = (rel) => {
    const parts = rel.split('/');
    let cur = '';
    for (let i = 0; i < parts.length - 1; i++) {
      cur = cur ? cur + '/' + parts[i] : parts[i];
      let v = dirs.get(cur);
      if (v == null) { try { v = fs.lstatSync(path.join(w.repo, cur)).isDirectory(); } catch { v = false; } dirs.set(cur, v); }
      if (!v) return false; // never through a link (or a file) where a folder was
    }
    return true;
  };
  const items = [];
  let bytes = 0;
  for (const e of entries) {
    if (!okRel(e.rel) || !parentsOk(e.rel)) continue;
    let st;
    try { st = fs.lstatSync(path.join(w.repo, e.rel)); } catch (x) { if (x.code !== 'ENOENT' && x.code !== 'ENOTDIR') items.push({ rel: e.rel, kind: 'file', size: 0 }); continue; }
    if (e.empty) { if (st.isDirectory()) items.push({ rel: e.rel, kind: 'dir' }); continue; }
    if (st.isSymbolicLink()) items.push({ rel: e.rel, kind: 'link' });
    else if (st.isFile()) { items.push({ rel: e.rel, kind: 'file', size: st.size }); bytes += st.size; }
    else continue; // a folder where a file was, a FIFO, a device: nothing to copy
    if (items.length > w.maxFiles || bytes > w.maxBytes) return { big: true, head };
  }
  return { items, bytes, head };
}
function copy() {
  const tokens = new Set(w.tokens);
  const stop = w.stop ? new Int32Array(w.stop) : null; // set by the engine: the run stopped (left build, orch stopping)
  const stopped = () => stop && Atomics.load(stop, 0) === 1;
  const left = [];
  const made = new Set();
  const repo = fs.realpathSync(w.repo);
  fs.mkdirSync(w.dest, { recursive: true, mode: 0o700 });
  const dest = fs.realpathSync(w.dest);
  // Each folder on both sides is checked at copy time too: a folder of the tree turned into a link since the list (a
  // checkout meanwhile) is never read through, and nothing is written through a link in build/.
  const real = new Map();
  const isAt = (p, want) => { let v = real.get(p); if (v == null) { try { v = fs.realpathSync(p); } catch { v = null; } real.set(p, v); } return v === want; };
  const mk = (rel) => {
    let cur = '';
    for (const part of rel ? rel.split('/') : []) {
      cur = cur ? cur + '/' + part : part;
      const d = path.join(dest, cur);
      if (made.has(d)) continue;
      try { fs.mkdirSync(d, { mode: 0o700 }); } catch (x) { if (x.code !== 'EEXIST') throw x; }
      if (!fs.lstatSync(d).isDirectory()) throw Object.assign(new Error('not a folder'), { code: 'ENOTDIR' });
      made.add(d);
    }
  };
  const WORD = /[A-Za-z0-9_-]/;
  const has = (t) => { for (const m of t.matchAll(/[A-Za-z0-9_-]{6,}/g)) if (tokens.has(m[0])) return true; return false; };
  const buf = Buffer.alloc(4 * 1024 * 1024);
  for (const it of w.items) {
    if (stopped()) return { stopped: true, left };
    const dir = path.dirname(it.rel) === '.' ? '' : path.dirname(it.rel);
    const from = path.join(repo, it.rel);
    const to = path.join(dest, it.rel);
    try {
      if (!isAt(path.dirname(from), dir ? path.join(repo, dir) : repo)) continue; // a folder became a link: not copied
      mk(dir);
      if (it.kind === 'dir') { mk(it.rel); continue; }
    } catch { left.push([it.rel, 'it cannot be read']); continue; }
    if (it.kind === 'link') {
      try { fs.symlinkSync(fs.readlinkSync(from), to); } catch (x) { if (x.code !== 'ENOENT') left.push([it.rel, 'it cannot be read']); } // as a link with the same target, never followed
      continue;
    }
    let fd;
    try { fd = fs.openSync(from, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch (x) { if (x.code !== 'ENOENT') left.push([it.rel, 'it cannot be read']); continue; }
    let out = null, hit = false, bad = false, taken = false;
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile()) continue;
      // a name already there (README and readme on a disk that does not tell case): left out, the first one kept
      try { out = fs.openSync(to, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, (st.mode & 0o777) | 0o600); } catch (x) { if (x.code === 'ENOSPC' || x.code === 'EDQUOT') throw x; taken = true; }
      let carry = '';
      // at most the size the list counted (16a): a file that grows meanwhile is copied as it was then
      for (let rest = taken ? 0 : it.size; rest > 0;) {
        if (stopped()) { bad = true; break; }
        let n;
        try { n = fs.readSync(fd, buf, 0, Math.min(buf.length, rest), null); } catch { bad = true; break; }
        if (n <= 0) break;
        rest -= n;
        if (tokens.size) {
          const t = carry + buf.toString('latin1', 0, n);
          let k = t.length;
          while (k > 0 && WORD.test(t[k - 1])) k--; // a word cut at the chunk's end is checked whole with the next one
          if (k === 0 && t.length > 1048576) k = t.length; // no token is that long
          if (has(t.slice(0, k))) { hit = true; break; }
          carry = t.slice(k);
        }
        fs.writeSync(out, buf, 0, n);
      }
      if (!hit && !bad && carry && has(carry)) hit = true;
    } finally { try { fs.closeSync(fd); } catch {} if (out != null) try { fs.closeSync(out); } catch {} }
    if (taken) left.push([it.rel, 'it cannot be read']);
    else if (hit || bad) { try { fs.rmSync(to, { force: true }); } catch {} if (!stopped()) left.push([it.rel, hit ? 'it holds an orch token' : 'it cannot be read']); }
  }
  return { left };
}
try { parentPort.postMessage({ ok: true, value: w.phase === 'list' ? list() : copy() }); } catch (e) { parentPort.postMessage({ ok: false, error: e.code ? e.code + (e.path ? ' ' + path.relative(w.repo || '/', e.path) : '') : String(e.message).split('\\n')[0].slice(0, 200) }); }
`;
/** One job of the copy worker: { worker, done } (done rejects with the reason; a stopped worker too). */
function work(data) {
  const stop = new SharedArrayBuffer(4);
  const worker = new Worker(COPY_WORKER, { eval: true, workerData: { ...data, stop }, stdout: true, stderr: true });
  const done = new Promise((ok, bad) => {
    worker.once('message', (m) => (m?.ok ? ok(m.value) : bad(new Error(m?.error ?? 'the copy failed'))));
    worker.once('error', (e) => bad(e));
    worker.once('exit', (c) => bad(new Error(`the copy stopped (exit ${c})`)));
  });
  done.catch(() => {});
  // A stop asks the worker to end at its next file or chunk, closing what it opened; terminate only if it does not
  // within 5 s (a terminated worker leaves its open files to the engine).
  const cancel = () => { Atomics.store(new Int32Array(stop), 0, 1); const t = setTimeout(() => worker.terminate().catch(() => {}), 5000); t.unref?.(); done.finally(() => clearTimeout(t)).catch(() => {}); };
  return { worker, done, cancel };
}

/** Two free loopback ports for a run: never the engine's own, never one another run holds (R3). */
async function freePorts(not) {
  const one = () => new Promise((ok, bad) => { const s = net.createServer(); s.on('error', bad); s.listen(0, '0.0.0.0', () => { const { port } = s.address(); s.close(() => ok(port)); }); });
  const out = [];
  for (let i = 0; out.length < 2 && i < 50; i++) { const p = await one(); if (!not.has(p) && !out.includes(p)) out.push(p); }
  if (out.length < 2) throw new Error('no free ports');
  return out;
}

/**
 * The engine's one runner.
 *   home       ORCH_HOME (runs live in home/owner-tests)
 *   scopes()   the live projects: [{ id, name, state, cfg, save(), push() }]
 *   isOn()     the setting ownerTests is on (the engine's orch-wide settings, read live)
 *   ports()    the engine's own http and https ports
 *   others()   the pids of the engine's own sessions: never part of a run, never ended by one
 *   confine    false only with JO_OWNER_TEST_CONFINE=off
 *   sandbox    the sandbox-exec binary (JO_OWNER_TEST_SANDBOX, tests only)
 *   failAt     'mkfifo', 'ps' or 'profile': every start fails at that step (JO_OWNER_TEST_FAIL, tests only, 1.6.2 G5)
 *   psBin      the ps the start's sweep looks with (tests only: a missing one is a look that cannot run, 1.9.0 C7)
 */
export function createRunner({ home, scopes, isOn, ports = () => [], others = () => [], confine = true, sandbox = '/usr/bin/sandbox-exec', tar: tarBin = '/usr/bin/tar', psBin = '/bin/ps', failAt = null, log = () => {}, wake = () => {}, now = () => Date.now() }) {
  const root = path.join(home, 'owner-tests');
  const runs = new Map(); // `${project}/${id}` -> a run started by this engine (until none of its processes lives)
  let closing = false; // the engine is stopping: nothing new starts (a run started now would outlive it)
  const scopeOf = (id) => scopes().find((x) => x.id === id);
  const records = () => scopes().flatMap((sc) => (sc.state.ownerTests ?? []).map((rec) => ({ sc, rec })));
  const dirOf = (project, id) => path.join(root, project, id);
  // Every callback of a run (a child's exit, a timer, the output, the ps socket) runs through guard: what throws there
  // goes to engine.log and ends nothing else; an uncaught error would end the engine with every project (1.6.1 E1).
  const guard = (what, fn) => (...a) => { try { return fn(...a); } catch (e) { log(`owner test ${what}: ${e.stack ?? e}`); } };
  const changed = (sc) => { try { sc.save(); } catch (e) { log(`owner test: saving ${sc.id}: ${e.message}`); } try { sc.push?.(); } catch {} };

  // S9: can a run be confined here? A probe profile must start /usr/bin/true and refuse a write outside its folder.
  let probed = { at: 0, ok: false };
  function confinable() {
    if (!confine) return true;
    if (process.platform !== 'darwin') return false;
    if (now() - probed.at < 60_000) return probed.ok;
    let ok = false;
    try {
      const dir = path.join(root, '.probe');
      fs.mkdirSync(path.join(dir, 'run'), { recursive: true });
      const out = path.join(dir, 'outside');
      fs.rmSync(out, { force: true });
      const runDir = fs.realpathSync(path.join(dir, 'run'));
      const p = profile({ run: runDir });
      const a = spawnSync(sandbox, ['-p', p, '/usr/bin/true'], { timeout: 10_000, env: SYS_ENV, stdio: 'ignore' });
      const b = spawnSync(sandbox, ['-p', p, '/usr/bin/touch', out], { timeout: 10_000, env: SYS_ENV, stdio: 'ignore' });
      ok = a.status === 0 && b.status !== 0 && !fs.existsSync(out);
    } catch { ok = false; }
    probed = { at: now(), ok };
    return ok;
  }

  // ── the command ──
  /** Rows 2 to 8 (1.8.0 D2: 5a, 5b and 6a for a developer, 5 and 6 for QAQC): who asks and for which release. A
   *  developer's run is checked again after its tree was listed (16a), so what changed meanwhile answers first. */
  function gate(state, actor) {
    const ag = actor?.kind === 'agent' && (actor.role === 'qaqc' || actor.role === 'developer') ? state.agents.find((x) => x.id === actor.id && x.role === actor.role) : null;
    if (!ag) throw exact(OT_ONLY_QAQC); // 2
    if (!isOn()) throw exact(OT_OFF); // 3
    const dev = ag.role === 'developer';
    const r = state.releases.find((x) => x.id === ag.release);
    if (!r) throw exact(dev ? OT_DEV_NOT_BUILD(ag.release ?? 'This release', 'no stage') : OT_NOT_QAQC(ag.release ?? 'This release', 'no stage'));
    if (r.stage === 'dropped') throw exact(OT_DROPPED(r.id)); // 4
    let task = null, sha = null;
    if (dev) {
      if (r.stage !== 'build') throw exact(OT_DEV_NOT_BUILD(r.id, r.stage)); // 5a
      // 5b: the developer's own task (the agent's task, claimed by it), open: doing. A deploy or lessons developer has none.
      const t = ag.task ? (r.tasks ?? []).find((x) => x.id === ag.task) : null;
      if (!t) throw exact(OT_NO_TASK);
      if (t.status !== 'doing' || t.agent !== ag.id) throw exact(OT_TASK_DONE(t.id));
      task = t.id;
      const mine = (state.ownerTests ?? []).find((x) => x.agent === ag.id && (x.state === 'queued' || x.state === 'running'));
      if (mine) throw exact(OT_DEV_BUSY(mine.id, mine.task ?? task)); // 6a
    } else {
      if (r.stage !== 'qaqc') throw exact(OT_NOT_QAQC(r.id, r.stage)); // 5
      sha = r.git?.build?.sha;
      if (!sha || !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(sha)) throw exact(OT_NO_BUILD(r.id)); // 6
    }
    if (markOff()) throw exact(OT_NICE(os.getPriority())); // 7
    if (!confinable()) throw exact(OT_NO_CONFINE); // 8
    return { ag, r, dev, task, sha };
  }
  const listing = new Set(); // tree lists under way (16a): stopped at shutdown
  const queueFull = () => records().filter((x) => x.rec.state === 'queued').length >= LIMITS.waiting;
  function run(state, a, actor, ctx) {
    const cfg = ctx.cfg ?? {};
    const g = gate(state, actor);
    if (a.script == null || a.script === '' || a.script === true) throw exact(OT_NO_SCRIPT); // 9
    const given = [String(a.script), ...(Array.isArray(a.with) ? a.with : a.with == null || a.with === '' ? [] : [a.with]).map(String)];
    const base = cfg.repo ?? '/';
    const files = given.map((g) => ({ given: g, abs: path.resolve(base, g.startsWith('~/') ? path.join(os.homedir(), g.slice(2)) : g) }));
    for (const f of files) { let st; try { st = fs.statSync(f.abs); } catch { throw exact(OT_NO_FILE(f.given)); } if (!st.isFile()) throw exact(OT_NO_FILE(f.given)); f.size = st.size; } // 10
    const ext = path.extname(files[0].abs).toLowerCase();
    if (!KINDS[ext]) throw exact(OT_KIND); // 11
    if (files[0].size > LIMITS.scriptBytes) throw exact(OT_BIG(path.basename(files[0].abs))); // 12
    const withs = files.slice(1);
    if (withs.length > LIMITS.withFiles) throw exact(OT_MANY); // 13
    if (withs.reduce((n, f) => n + f.size, 0) > LIMITS.withBytes) throw exact(OT_WITH_BIG);
    // input/ is on a case-insensitive disk: A.txt and a.txt are one file there
    const key = (n) => n.normalize('NFC').toLowerCase();
    const names = new Set([key(path.basename(files[0].abs))]);
    for (const f of withs) { const n = path.basename(f.abs); if (names.has(key(n))) throw exact(OT_SAME_NAME(n)); names.add(key(n)); }
    // 14: the jo attach roots (the repository, a temp folder), never orch's own folders; the file opened is the one
    // checked, has one link, and holds no token of the engine.
    const ok = [cfg.repo, '/tmp', '/private/tmp', os.tmpdir()].map(real).filter(Boolean);
    const never = [cfg.home, home, cfg.stateDir, ...listProjects(home).map((p) => projectCfg(cfg, p).stateDir)].map(real).filter(Boolean);
    const tokens = engineTokens({ ...cfg, home });
    for (const f of files) {
      const rp = real(f.abs);
      if (!rp || !ok.some((d) => inside(rp, d)) || never.some((d) => inside(rp, d))) throw exact(OT_OUTSIDE(f.given));
      let fd;
      try {
        fd = fs.openSync(rp, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
        const st = fs.fstatSync(fd);
        if (!st.isFile()) throw exact(OT_NO_FILE(f.given));
        if (st.nlink > 1) throw exact(OT_HARD_LINK(f.given));
        f.data = readAtMost(fd, (f === files[0] ? LIMITS.scriptBytes : LIMITS.withBytes) + 1); // a file growing meanwhile
      } catch (e) { if (e.exact) throw e; throw exact(OT_OUTSIDE(f.given)); } finally { if (fd != null) try { fs.closeSync(fd); } catch {} }
      if (f.data.length > (f === files[0] ? LIMITS.scriptBytes : LIMITS.withBytes)) throw exact(f === files[0] ? OT_BIG(path.basename(rp)) : OT_WITH_BIG);
      if (holdsToken(f.data, tokens)) throw exact(OT_TOKEN(f.given));
    }
    let timeoutMin = LIMITS.defaultMin; // 15
    if (a.timeoutMin != null && a.timeoutMin !== '') {
      const s = String(a.timeoutMin).trim();
      if (!/^\d+$/.test(s) || Number(s) < 1 || Number(s) > LIMITS.maxMin) throw exact(OT_TIMEOUT);
      timeoutMin = Number(s);
    }
    if (queueFull()) throw exact(OT_QUEUE_FULL); // 16
    if (!g.dev) return accept(state, g, files, timeoutMin, cfg, ctx, null);
    // 16a, last: the developer's working tree is listed in a worker thread (git ls-files, then one lstat each), never
    // on the engine's event loop; the request waits for it. Then rows 2 to 16 again: the release may have left build
    // meanwhile, or the same developer's other run may have been accepted.
    if (closing) throw new Error('orch is stopping; run it again once it is back');
    const lj = work({ phase: 'list', repo: cfg.repo, env: GIT_ENV(), maxFiles: LIMITS.copyFiles, maxBytes: LIMITS.copyBytes });
    listing.add(lj);
    return lj.done.finally(() => listing.delete(lj)).then((tree) => tree, (e) => ({ error: e.message })).then((tree) => {
      const g2 = gate(state, actor);
      if (queueFull()) throw exact(OT_QUEUE_FULL);
      if (tree.big) throw exact(OT_TREE_BIG); // 16a: nothing stored, nothing copied
      return accept(state, g2, files, timeoutMin, cfg, ctx, tree);
    });
  }
  /** Every check passed: now the id, the folder and the record; a developer's run starts its copy (D3). */
  function accept(state, g, files, timeoutMin, cfg, ctx, tree) {
    const { ag, r, dev } = g;
    const withs = files.slice(1);
    const project = cfg.projectId ?? ctx.project ?? 'project';
    state.ownerTests ??= [];
    if (closing) throw new Error('orch is stopping; run it again once it is back');
    const seqBefore = state.seq?.ownerTest;
    const id = nextId(state, 'ownerTest', 'OT');
    const dir = dirOf(project, id);
    try {
      fs.rmSync(dir, { recursive: true, force: true }); // a folder left by an older state of the same id
      for (const d of ['build', 'input', 'home', 'tmp', 'orch-home', 'state']) fs.mkdirSync(path.join(dir, d), { recursive: true, mode: 0o700 });
      for (const f of files) fs.writeFileSync(path.join(dir, 'input', path.basename(f.abs)), f.data, { flag: 'wx', mode: 0o600 });
      fs.writeFileSync(path.join(dir, '.mark'), '', { flag: 'wx', mode: 0o600 });
    } catch (e) { // nothing stored: no id used, no folder
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
      if (seqBefore == null) delete state.seq.ownerTest; else state.seq.ownerTest = seqBefore;
      throw new Error(`could not prepare the run folder: ${e.code ?? e.message}`);
    }
    // D10: role, task and source on every new record (a record without them reads as a QAQC run on a build commit).
    // A developer's build is the base: HEAD when the tree was listed ('none' in a repository with no commit yet).
    const build = dev ? (tree?.head ? tree.head.slice(0, 7) : 'none') : g.sha.slice(0, 7);
    const rec = { id, release: r.id, agent: ag.id, role: dev ? 'developer' : 'qaqc', task: dev ? g.task : null, source: dev ? 'working-tree' : 'build', aspect: dev ? null : ag.aspect ?? null, script: path.basename(files[0].abs), with: withs.map((f) => path.basename(f.abs)), build, timeoutMin, state: 'queued', exit: null, queuedAt: new Date(now()).toISOString(), startedAt: null, endedAt: null, logBytes: 0, logCut: false, why: null, deletedAt: null };
    if (dev) rec.copying = true; // not started by pump until its copy is made
    state.ownerTests.push(rec);
    log(`owner test ${project} ${id} queued by ${ag.id}: ${rec.script} on ${dev ? `the working tree of ${r.id} (${rec.task}, base ${build})` : `${r.id} build ${rec.build}`}`);
    if (dev) copyTree(project, rec, tree, cfg);
    pump(project); // a free place: running before the answer goes back
    return { id, state: rec.state };
  }

  /** D3: the copy of the working tree for a developer's run, made when it was accepted; pump starts it only once the
   *  copy is in build/. A file left out is named in the first lines of its log. A copy that fails ends only that run
   *  as could-not-start (exit null) and removes its folder. */
  const copies = new Map(); // `${project}/${id}` -> the copy worker under way
  function copyTree(project, rec, tree, cfg) {
    const key = `${project}/${rec.id}`;
    const dir = dirOf(project, rec.id);
    const failed = (why) => {
      const sc = scopeOf(project);
      const r = sc?.state.ownerTests?.find((x) => x.id === rec.id) ?? rec;
      if (r.state !== 'queued') return; // stopped meanwhile (left build, orch stopping)
      delete r.copying;
      Object.assign(r, { state: 'failed', exit: null, notStarted: true, why: `the working tree could not be copied (${why})`, endedAt: new Date(now()).toISOString() });
      log(`owner test ${project} ${rec.id} could not start at copy: ${why}`);
      fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
      if (sc) changed(sc);
      pump();
      wake();
    };
    if (!tree || tree.error) return failed(tree?.error ?? 'the tree could not be listed');
    let tokens;
    try { tokens = [...engineTokens({ ...cfg, home })]; } catch (e) { return failed(e.message); }
    const job = work({ phase: 'copy', repo: cfg.repo, dest: path.join(dir, 'build'), items: tree.items, tokens });
    copies.set(key, job);
    job.done.then(guard(`${project} ${rec.id} copy`, ({ left, stopped }) => {
      const sc = scopeOf(project);
      const r = sc?.state.ownerTests?.find((x) => x.id === rec.id) ?? rec;
      if (stopped || r.state !== 'queued') return;
      if (left.length) fs.writeFileSync(path.join(dir, 'log.txt'), left.map(([p, why]) => `[orch: left out ${p}: ${why}]\n`).join(''), { flag: 'a', mode: 0o600 });
      delete r.copying;
      log(`owner test ${project} ${rec.id} copied the working tree: ${tree.items.length} entries, ${left.length} left out`);
      if (sc) changed(sc);
      pump();
    }), (e) => guard(`${project} ${rec.id} copy`, () => failed(e.message))()).finally(() => copies.delete(key));
  }
  function stopCopy(project, id) { const j = copies.get(`${project}/${id}`); if (j) { copies.delete(`${project}/${id}`); j.cancel(); } }

  // a run the last engine left, still in the start's sweep, is no running run here (R4: it holds no place)
  const running = () => records().filter((x) => x.rec.state === 'running' && !inSweep.has(`${x.sc.id}/${x.rec.id}`)).map((x) => ({ id: x.rec.id, project: x.sc.id, projectName: x.sc.name }));
  const mayRead = (actor) => ['owner', 'main', 'agent'].includes(actor?.kind);
  // R7: QAQC and the owner only. Not the main orch (a header any local process can send, 1.6.0 F175), and not a tokenless
  // sender lib/server.mjs could not tell for the owner (a process in a run: origin 'agent'), as a drop (1.6.1 E5).
  const mayLog = (actor) => (actor?.kind === 'owner' && (!Object.hasOwn(actor, 'origin') || actor.origin === 'owner')) || (actor?.kind === 'agent' && actor.role === 'qaqc');
  // D8: a developer reads the log of its own runs only (a developer's run's log is for it, QAQC and the owner).
  const find = (state, id) => (state.ownerTests ?? []).find((x) => x.id === String(id ?? '').trim().toUpperCase()) ?? null;
  function show(state, a, actor) {
    if (!mayRead(actor)) throw exact(OT_LIST_WHO);
    const rec = find(state, a.id);
    if (!rec) throw exact(OT_UNKNOWN(String(a.id ?? '').trim() || '(none)'));
    const run = running();
    return { ...rec, text: stateLine(rec, run), running: run, exitCode: rec.state === 'passed' ? 0 : rec.state === 'timed-out' ? 124 : rec.state === 'stopped' ? 125 : rec.state === 'failed' ? (rec.exit ?? 1) : null };
  }
  function list(state, a, actor) {
    if (!mayRead(actor)) throw exact(OT_LIST_WHO);
    const l = [...(state.ownerTests ?? [])].reverse().slice(0, 20);
    const at = now();
    return { runs: l, lines: l.length ? l.map((rec) => listLine(rec, at)) : [OT_NONE] };
  }
  function readLog(state, a, actor, ctx) {
    const dev = actor?.kind === 'agent' && actor.role === 'developer';
    if (!mayLog(actor) && !dev) throw exact(OT_LOG_WHO);
    const rec = find(state, a.id);
    if (!rec) throw exact(OT_UNKNOWN(String(a.id ?? '').trim() || '(none)'));
    if (dev && rec.agent !== actor.id) throw exact(OT_LOG_WHO);
    let tail = null;
    if (a.tail != null && a.tail !== '' && a.tail !== true) {
      const s = String(a.tail).trim();
      if (!/^\d+$/.test(s) || Number(s) < 1 || Number(s) > 100_000) throw exact(OT_TAIL);
      tail = Number(s);
    }
    if (rec.deletedAt) throw exact(OT_DELETED(rec.id, rec.deletedAt));
    const f = path.join(dirOf(ctx.cfg?.projectId ?? 'project', rec.id), 'log.txt');
    let text = '';
    try { text = fs.readFileSync(f, 'utf8'); } catch {}
    if (tail != null) { const lines = text.split('\n'); if (lines.at(-1) === '') lines.pop(); text = lines.slice(-tail).join('\n') + (lines.length ? '\n' : ''); }
    return { id: rec.id, state: rec.state, text };
  }

  // ── starting, the queue ──
  // A QAQC run runs while its release is in qaqc, a developer's while it is in build (D9); one queue for both (D5).
  const stageFor = (rec) => (isDev(rec) ? 'build' : 'qaqc');
  function pump() {
    if (closing || starting || !isOn()) return; // turned off: queued runs wait until it is on again (R9)
    for (;;) {
      if (running().length >= LIMITS.running) return;
      const next = records().filter((x) => x.rec.state === 'queued' && !x.rec.copying && x.sc.state.releases.find((r) => r.id === x.rec.release)?.stage === stageFor(x.rec))
        .sort((a, b) => Date.parse(a.rec.queuedAt) - Date.parse(b.rec.queuedAt) || Number(a.rec.id.slice(2)) - Number(b.rec.id.slice(2)))[0];
      if (!next) return;
      start(next.sc, next.rec);
    }
  }
  function start(sc, rec) {
    rec.state = 'running';
    rec.startedAt = new Date(now()).toISOString();
    const key = `${sc.id}/${rec.id}`;
    const dir = dirOf(sc.id, rec.id);
    const run = { key, project: sc.id, id: rec.id, rec, dir, realDir: real(dir) ?? dir, mark: null, pids: new Set(), starts: new Map(), empty: 0, emptySince: null, child: null, reason: null, done: false, exited: false, bytes: 0, cut: false, logFd: null, sock: null, timer: null, ports: [] };
    runs.set(key, run);
    ensureTracking();
    changed(sc);
    log(`owner test ${sc.id} ${rec.id} started: ${rec.script} on ${isDev(rec) ? `the working tree of ${rec.release} (${rec.task}, base ${rec.build})` : `${rec.release} build ${rec.build}`}, limit ${rec.timeoutMin} min`);
    launch(sc, run).catch((e) => {
      try {
        log(`owner test ${sc.id} ${rec.id} could not start ${e.step ? e.message : `at start: ${e.message}`}`);
        if (!run.done) finish(run, run.reason?.state ?? 'failed', null, run.reason?.why ?? 'it could not start');
        sweep(run); // a start that failed after the script began leaves nothing running either (C5)
      } catch (x) { log(`owner test ${sc.id} ${rec.id}: ${x.stack ?? x}`); }
    });
  }
  async function launch(sc, run) {
    const { rec, dir } = run;
    const r = sc.state.releases.find((x) => x.id === rec.release);
    const sha = r?.git?.build?.sha;
    const dev = sourceOf(rec) === 'working-tree'; // build/ already holds the copy of the working tree (D3)
    if (!dev && (!sha || !sha.startsWith(rec.build))) throw new Error('the build commit changed');
    const others = new Set([...runs.values()].flatMap((x) => x.ports));
    for (const p of [...ports(), ...LIVE_PORTS]) others.add(p);
    run.ports = await freePorts(others);
    // build/: the tracked files of the build commit, no .git. git runs with the agent mark: the repository is agents'.
    // git writes the archive to a file and tar reads that file: no pipe between them. With a pipe, bsdtar ended at the
    // end-of-archive blocks while git still wrote its padding, and the EPIPE on tar's stdin killed the engine (1.6.0
    // F169, F174: 1 start in 4 on a 1- or 2-file repository).
    const tarFile = path.join(dir, '.build.tar');
    if (!dev) await step('git archive', '/usr/bin/nice', ['-n', '11', 'git', '-C', sc.cfg.repo, 'archive', '--format=tar', '-o', tarFile, sha], { env: { ...SYS_ENV, PATH: `${SYS_ENV.PATH}:/opt/homebrew/bin:/usr/local/bin`, HOME: os.homedir() } });
    if (!dev) try { await step('tar', tarBin, ['-x', '-f', tarFile, '-C', path.join(dir, 'build')]); } finally { try { fs.rmSync(tarFile, { force: true }); } catch {} }
    if (run.reason) throw new Error('stopped before it started');
    // G5 (1.6.2): every descriptor this start opens is in open until the child has it; a start that fails at any step
    // closes them all (finish() closes the log, the output socket and the ps service): 1.6.1 left the mark and both
    // FIFO ends open in the engine at each failed start (F180).
    const open = new Set();
    const shut = (fd) => { if (fd == null || !open.delete(fd)) return; try { fs.closeSync(fd); } catch {} };
    const fail = (name, why) => Object.assign(new Error(`at ${name}: ${why}`), { step: name });
    const injected = (name) => { if (failAt === name) throw fail(name, 'failed on purpose (JO_OWNER_TEST_FAIL)'); };
    let child, rfd;
    try {
      const logFile = path.join(dir, 'log.txt');
      run.logFd = fs.openSync(logFile, 'a', 0o600);
      run.bytes = fs.fstatSync(run.logFd).size; // the copy's left-out lines come first and count (D3)
      // The mark: a file of its own that nothing but the run holds open (fd 3), never the log someone may tail.
      const markFile = path.join(dir, '.mark');
      run.mark = real(markFile);
      const markFd = fs.openSync(markFile, 'r');
      open.add(markFd);
      // stdout and stderr together, in order: one FIFO is both; the engine reads it and keeps the first 5 MB (R4).
      const fifo = path.join(dir, `.out-${process.pid}`);
      fs.rmSync(fifo, { force: true });
      injected('mkfifo');
      const mk = spawnSync('/usr/bin/mkfifo', ['-m', '600', fifo], { env: SYS_ENV });
      if (mk.status !== 0) throw fail('mkfifo', mk.error?.code ?? `exit ${mk.status}`);
      let wfd;
      try {
        rfd = fs.openSync(fifo, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
        open.add(rfd);
        wfd = fs.openSync(fifo, fs.constants.O_WRONLY);
        open.add(wfd);
      } catch (e) { throw fail('mkfifo', e.code ?? e.message); } finally { fs.rmSync(fifo, { force: true }); }
      const input = path.join(dir, 'input');
      const script = path.join(input, rec.script);
      const interp = KINDS[path.extname(rec.script).toLowerCase()];
      const nodeDir = path.dirname(process.execPath);
      const ps = await psServe(run).catch((e) => { throw e.step ? e : fail('ps', e.code ?? e.message); });
      const env = {
        PATH: `${ps.bin}:/usr/bin:/bin:/usr/sbin:/sbin:${nodeDir}`, OT_PS: path.join(ps.bin, 'ps'),
        HOME: path.join(dir, 'home'), TMPDIR: path.join(dir, 'tmp'), ORCH_HOME: path.join(dir, 'orch-home'), JO_STATE_DIR: path.join(dir, 'state'),
        JO_PORT: String(run.ports[0]), JO_HTTPS_PORT: String(run.ports[1]),
        OT_ID: rec.id, OT_BUILD: rec.build, OT_INPUT: input, LANG: 'en_US.UTF-8',
        OT_SOURCE: sourceOf(rec), // 1.8.0 I2: build or working-tree; OT_BUILD is then the base (HEAD at copy time)
      };
      let argv = [interp, script];
      if (confine) {
        try {
          injected('profile');
          // Every project's repository, R&D clones and state, orch's own folder and the owner's home: never read (S2).
          const denyRead = [...new Set([os.homedir(), home, ...listProjects(home).flatMap((p) => { const c = projectCfg({ ...sc.cfg, home }, p); return [c.repo, c.stateDir, safe(() => rnd.clonesDir(c))]; })].map(real).filter(Boolean))];
          // The engine's node and its folder (it may live in the owner's home: nvm) stay readable.
          // Its folder only when that holds no denied folder (node at ~/bin/node would open the whole home): else node alone.
          const nodeRoot = real(path.dirname(nodeDir));
          const nodeRead = nodeRoot && !denyRead.some((d) => inside(d, nodeRoot)) ? nodeRoot : real(process.execPath);
          const p = profile({ run: run.realDir, ports: [...ports(), ...LIVE_PORTS], denyRead, allowRead: [nodeRead].filter(Boolean), sockets: [ps.sock] });
          argv = [sandbox, '-p', p, ...argv];
        } catch (e) { throw e.step ? e : fail('profile', e.message); }
      }
      if (run.reason) throw new Error('stopped before it started');
      child = spawn(argv[0], argv.slice(1), { cwd: path.join(dir, 'build'), env, stdio: ['ignore', wfd, wfd, markFd], detached: true });
      child.on('error', (e) => { log(`owner test ${run.project} ${rec.id}: ${e.message}`); });
      shut(wfd);
      shut(markFd);
      if (!child.pid) throw fail('script', `${argv[0]} did not start`);
      open.delete(rfd); // the output socket below owns it now
    } catch (e) {
      for (const fd of [...open]) shut(fd);
      try { if (run.logFd != null) fs.closeSync(run.logFd); } catch {}
      run.logFd = null;
      psClose(run);
      throw e;
    }
    run.child = child;
    run.pids.add(child.pid);
    keepPids(run); // C8: known before the first look; its start time as soon as ps says it (never on the event loop)
    look('/bin/ps', ['-o', PS_COLS, '-p', String(child.pid)], 5000).then(guard(`${run.project} ${rec.id} start`, (t) => {
      const st = parseTable(t.out).get(child.pid)?.start ?? null;
      if (!st || run.exited) return;
      run.childStart = st;
      if (!run.starts.has(child.pid)) run.starts.set(child.pid, st);
      keepPids(run);
    }));
    run.rfd = rfd;
    let sock;
    try { sock = new net.Socket({ fd: rfd, readable: true, writable: false }); } catch (e) { try { fs.closeSync(rfd); } catch {} run.rfd = null; throw e; }
    run.sock = sock;
    sock.on('data', guard(`${run.project} ${rec.id} output`, (d) => write(run, d)));
    sock.on('error', () => {});
    run.timer = setTimeout(guard(`${run.project} ${rec.id} limit`, () => end(run, 'timed-out', null)), rec.timeoutMin * 60_000);
    child.on('exit', guard(`${run.project} ${rec.id} exit`, (code, sig) => {
      run.exited = true;
      run.exitCode = code ?? 128 + (os.constants.signals[sig] ?? 0);
      if (run.reason) return; // end() finishes it once every process is gone
      // The script ended by itself: its result now (what it wrote meanwhile comes in first), then whatever it left
      // running is ended too: no process of a run outlives it.
      setTimeout(guard(`${run.project} ${rec.id} end`, () => { if (!run.done && !run.reason) { finish(run, run.exitCode === 0 ? 'passed' : 'failed', run.exitCode, null); sweep(run); } }), 300);
    }));
    ensureTracking();
  }
  function write(run, d, last = false) {
    if ((run.done && !last) || run.logFd == null || run.cut) return; // after the cut nothing more is kept
    const room = LIMITS.logBytes - run.bytes;
    if (room > 0) {
      let n = Math.min(d.length, room);
      if (n < d.length) while (n > 0 && (d[n] & 0xc0) === 0x80) n--; // never cut a character in two
      const part = d.subarray(0, n);
      try { fs.writeSync(run.logFd, part); } catch {}
      run.bytes += part.length;
      if (part.length) run.lastByte = part[part.length - 1];
    }
    if (d.length > room && !run.cut) {
      run.cut = true;
      run.cutBytes = Buffer.byteLength(`${run.lastByte != null && run.lastByte !== 10 ? '\n' : ''}${CUT_LINE}\n`);
      try { fs.writeSync(run.logFd, `${run.lastByte != null && run.lastByte !== 10 ? '\n' : ''}${CUT_LINE}\n`); } catch {}
    }
  }

  /** What is still in the pipe when a run ends (the 300 ms after its exit can pass while the engine was busy). */
  function drain(run) {
    if (run.rfd == null) return;
    const buf = Buffer.alloc(65_536);
    try { for (let n; (n = fs.readSync(run.rfd, buf, 0, buf.length, null)) > 0;) write(run, buf.subarray(0, n), true); } catch {} // EAGAIN: empty
  }

  // ── ending ──
  /** Ends a running run: every process TERM, KILL after 5 s, then the record (R4, R9). */
  function end(run, state, why) {
    if (run.done || run.reason) return;
    run.reason = { state, why };
    clearTimeout(run.timer);
    log(`owner test ${run.project} ${run.id} ${state === 'timed-out' ? 'timed out' : `stopping: ${why}`}`);
    sweep(run, () => { if (!run.done) finish(run, state, state === 'timed-out' ? 124 : 125, why); });
  }
  /** TERM to every process of the run, KILL after 5 s; then (once none is left, at most 15 s) done(). */
  function sweep(run, then = () => {}) {
    // Once it is over the record says so (sweptAt): a run that ended but whose sweep an engine stop cut short is swept
    // again at the next start (startup), and shutdown waits for every sweep under way (1.7.0 C5 review).
    let over;
    run.sweeping = new Promise((ok) => { over = ok; });
    const done = guard(`${run.project} ${run.id} end`, () => {
      clearTimeout(hard);
      try { then(); } finally {
        const sc = scopeOf(run.project);
        const rec = sc?.state.ownerTests?.find((x) => x.id === run.id) ?? run.rec;
        rec.sweptAt = new Date(now()).toISOString();
        if (sc) changed(sc);
        run.sweeping = null;
        over();
      }
    });
    const t0 = now();
    let sig = 'SIGTERM';
    let clear = 0; // looks in a row that found nothing alive: done after 2, so a child born during the last kill is seen
    const hit = () => { if (run.child?.pid) kill(-run.child.pid, sig); for (const p of run.pids) kill(p, sig); };
    hit();
    // KILL at 5 s whatever the looks take: under heavy load one look (ps, lsof, the sandbox) can take longer than the
    // whole stop launchd waits for, and the engine was killed before it sent one (1.7.2 M1116, C8).
    const hard = setTimeout(() => { sig = 'SIGKILL'; hit(); }, LIMITS.killAfterMs);
    hard.unref?.();
    const step = async () => {
      try { await scan(); } catch {}
      await bySandbox(run);
      if (now() - t0 >= LIMITS.killAfterMs) sig = 'SIGKILL';
      hit();
      const left = [...run.pids].filter((p) => kill(p, 0));
      clear = !left.length && (run.exited || !run.child) ? clear + 1 : 0;
      if (clear >= 2 || now() - t0 > 15_000) {
        if (run.bySandbox) { log(`owner test ${run.project} ${run.id}: ended ${run.bySandbox} processes found by its sandbox`); run.bySandbox = 0; }
        for (const p of left) log(`owner test ${run.project} ${run.id}: pid ${p} still alive`);
        return done();
      }
      setTimeout(() => step().catch((e) => { log(`owner test ${run.project} ${run.id}: ${e.message}`); done(); }), 250);
    };
    setTimeout(() => step().catch((e) => { log(`owner test ${run.project} ${run.id}: ${e.message}`); done(); }), 100);
  }
  /** C5: every process in the run's sandbox joins the run's pids, whatever tracking saw (a nice 11 setsid child whose
   *  parent exited, one that closed fd 3 or left the folder), so the sweep ends it. Nothing without confinement (no
   *  sandbox) or when the script never started. A look that fails changes nothing and is said once per run. */
  async function bySandbox(run) {
    if (!confine || process.platform !== 'darwin' || !run.child?.pid) return;
    const failed = (why) => { if (!run.sandboxFailed) log(`owner test ${run.project} ${run.id}: the sandbox look failed (${why})`); run.sandboxFailed = true; };
    const t = await look('/bin/ps', ['-A', '-o', PS_COLS], 10_000);
    const table = parseTable(t.out);
    if (!t.ok || !table.size) return failed('ps did not answer');
    const ask = sandboxAsk(table, run.rec.startedAt, new Set([process.pid, ...safe(others) ?? []]));
    if (!ask.length) return;
    const r = await look('/usr/bin/osascript', sandboxArgs(run.realDir, ask), 10_000);
    if (!r.ok) return failed('osascript did not answer');
    for (const p of sandboxPids(r.out, ask)) {
      if (run.pids.has(p)) continue;
      run.pids.add(p);
      run.starts.set(p, table.get(p)?.start ?? null);
      run.bySandbox = (run.bySandbox ?? 0) + 1;
    }
  }
  function finish(run, state, exit, why, { line = true } = {}) {
    if (run.done) return;
    run.done = true;
    clearTimeout(run.timer);
    const sc = scopeOf(run.project);
    const rec = sc?.state.ownerTests?.find((x) => x.id === run.id) ?? run.rec;
    Object.assign(rec, { state, exit, why, endedAt: new Date(now()).toISOString(), logBytes: run.bytes + (run.cut ? run.cutBytes : 0), logCut: run.cut });
    drain(run); // what is still in the pipe goes into the log first
    try { run.sock?.destroy(); } catch {}
    psClose(run);
    try { if (run.logFd != null) fs.closeSync(run.logFd); } catch {}
    run.logFd = null;
    try { fs.writeFileSync(path.join(run.dir, 'result.json'), JSON.stringify({ id: rec.id, state, exit, ms: Date.parse(rec.endedAt) - Date.parse(rec.startedAt), logBytes: rec.logBytes, logCut: rec.logCut }, null, 2) + '\n'); } catch {}
    if (sc && line && rec.startedAt) postLine(sc.state, rec);
    log(`owner test ${run.project} ${rec.id} ${state}${exit != null ? ` exit ${exit}` : ''}${why ? ` (${why})` : ''}`);
    if (sc) changed(sc);
    pump();
    wake();
  }
  function postLine(state, rec) {
    const r = state.releases.find((x) => x.id === rec.release);
    if (!r || r.thread.some((m) => m.ownerTest === rec.id)) return; // once
    const text = threadLine(rec);
    if (text) lead.post(state, r, text, { ownerTest: rec.id });
  }

  // ── the run's ps (E3) ──
  /** The run's ps: <run>/.bin/ps, first on its PATH, and a socket the engine answers on. A unix socket path holds
   *  at most 104 bytes, and a run folder under a long temp folder is longer: the socket sits in a folder of its own
   *  in /tmp, which the run's profile lets it reach and nothing else of /tmp. */
  async function psServe(run) {
    const bin = path.join(run.dir, '.bin');
    fs.mkdirSync(bin, { recursive: true, mode: 0o700 });
    const sdir = fs.mkdtempSync('/tmp/orch-ps-');
    run.ps = { server: null, sdir, active: 0 };
    const sock = path.join(real(sdir) ?? sdir, 's');
    const q = (x) => `'${String(x).replace(/'/g, `'\\''`)}'`;
    fs.writeFileSync(path.join(bin, 'ps.cjs'), PS_CLIENT, { mode: 0o600 });
    fs.writeFileSync(path.join(bin, 'ps.sock.path'), `${sock}\n`, { mode: 0o600 });
    fs.writeFileSync(path.join(bin, 'ps'), `#!/bin/sh\nexec ${q(process.execPath)} ${q(path.join(bin, 'ps.cjs'))} "$@"\n`, { mode: 0o700 });
    if (failAt === 'ps') throw Object.assign(new Error('at ps: failed on purpose (JO_OWNER_TEST_FAIL)'), { step: 'ps' });
    const server = net.createServer(guard(`${run.project} ${run.id} ps`, (c) => psAnswer(run, c)));
    server.maxConnections = PS_LIMITS.atOnce * 4; // a run that opens hundreds of idle connections takes no more of the engine's files
    run.ps.server = server;
    await new Promise((ok, bad) => { server.once('error', bad); server.listen(sock, () => { server.off('error', bad); server.on('error', (e) => log(`owner test ${run.project} ${run.id}: ps: ${e.message}`)); ok(); }); })
      .catch((e) => { throw Object.assign(new Error(`at ps: ${e.code ?? e.message}`), { step: 'ps' }); });
    return { bin, sock };
  }
  function psClose(run) {
    if (!run.ps) return;
    try { run.ps.server?.close(); } catch {}
    try { fs.rmSync(run.ps.sdir, { recursive: true, force: true }); } catch {}
    run.ps = null;
  }
  function psAnswer(run, c) {
    c.on('error', () => {});
    c.setTimeout(10_000, () => c.destroy()); // the line comes at once; then the ps (30 s at most) answers
    let buf = '';
    const onData = (d) => {
      buf += d;
      if (buf.length > PS_LIMITS.args * (PS_LIMITS.argBytes + 8) + 64) return c.destroy();
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      c.off('data', onData);
      c.setTimeout(60_000);
      psRun(run, buf.slice(0, nl), (pids) => psProbe(c, pids)).catch((e) => ({ code: 1, out: '', err: `ps: ${e.message}\n` })).then((r) => { try { c.end(JSON.stringify(r)); } catch {} });
    };
    c.setEncoding('utf8');
    c.on('data', onData);
  }
  /** Asks the run's ps client which of pids it can signal (one line each way, 5 s at most): inside the run's sandbox
   *  (deny signal, allow same-sandbox) those are the run's own processes, whatever their nice, session or parent. The
   *  client is the run's: what it says only adds lines with no environment to its own ps, never a pid to tracking
   *  (tracking ends what it holds). A client that can signal the engine is in no sandbox: its answer counts nothing. */
  function psProbe(c, pids) {
    return new Promise((resolve) => {
      let buf = '';
      const done = (v) => { clearTimeout(t); c.off('data', on); resolve(v); };
      const t = setTimeout(() => done(new Set()), 5000);
      const on = (d) => {
        buf += d;
        if (buf.length > pids.length * 12 + 64) return done(new Set()); // a pid list, nothing more
        const nl = buf.indexOf('\n');
        if (nl < 0) return;
        let same = null;
        try { same = JSON.parse(buf.slice(0, nl)).same; } catch {}
        if (!Array.isArray(same) || same.includes(process.pid)) return done(new Set());
        const asked = new Set(pids);
        done(new Set(same.filter((p) => asked.has(p) && p !== process.pid)));
      };
      c.on('data', on);
      try { c.write(JSON.stringify({ probe: [...pids, process.pid] }) + '\n'); } catch { done(new Set()); }
    });
  }
  /** The processes of a run now: { procs: pid -> start of what tracking knows (same start) and everything below it by
   *  parent or group, table }, from one fresh ps. null when ps did not answer. */
  async function runProcs(run) {
    const t = await look('/bin/ps', ['-A', '-o', PS_COLS], 10_000);
    const table = parseTable(t.out);
    if (!t.ok || !table.size) return null;
    const v = { pids: seed(run, table), mark: null, dir: null };
    closure([v], table, [], [], new Set([process.pid, ...safe(others) ?? []]));
    return { procs: new Map([...v.pids].map((p) => [p, table.get(p).start])), table };
  }
  /** One /bin/ps for the run, its output cut to the processes in keep (pid -> start). */
  function psOnce(argv, keep) {
    return new Promise((ok) => {
      try {
        const c = execFile('/bin/ps', argv, { env: SYS_ENV, timeout: 30_000, maxBuffer: PS_LIMITS.outBytes, killSignal: 'SIGKILL' }, (e, out, err) => ok({ code: e ? (Number.isInteger(e.code) ? e.code : 1) : 0, out: String(out ?? ''), err: String(err ?? '') }));
        c.stdin?.on('error', () => {});
      } catch (e) { ok({ code: 1, out: '', err: `ps: ${e.message}\n` }); }
    }).then((r) => ({ ...r, f: psFilter(r.out, new Map([...keep].filter(([, st]) => st != null))) }));
  }
  async function psRun(run, line, probe = null) {
    if (!run.ps || run.ps.active >= PS_LIMITS.atOnce) return { code: 1, out: '', err: 'ps: busy, try again\n' };
    run.ps.active++;
    try {
      let args;
      try { args = JSON.parse(line).args; } catch { args = null; }
      psArgv(args); // refused before anything runs
      // the run's processes first, then its ps narrowed to them: each line is kept only if its pid and start are a
      // run process's (a pid used again meanwhile has another start)
      const now = await runProcs(run);
      if (!now) return { code: 1, out: '', err: 'ps: the process table did not answer\n' };
      const { procs, table } = now;
      // G1 (1.6.2): a run process tracking does not hold (a nice 11 setsid child whose parent exited: F181) is still
      // the run's when the sandbox says so. Those are listed with no environment, never the engine or its sessions.
      // Asked only about processes started since the run did (ps start times are whole seconds) and no other run's: a
      // client that lies then learns no older command line, such as the owner's shells (review).
      const never = new Set([process.pid, ...safe(others) ?? [], ...[...runs.values()].filter((x) => x !== run).flatMap((x) => [...x.pids])]);
      const since = Date.parse(run.rec.startedAt) - 2000;
      const ask = confine && probe ? [...table.keys()].filter((p) => p > 1 && !procs.has(p) && !never.has(p) && Date.parse(table.get(p).start ?? '') >= since) : [];
      const same = ask.length ? await probe(ask) : new Set();
      const extra = new Map([...same].filter((p) => table.has(p) && !procs.has(p) && !never.has(p)).map((p) => [p, table.get(p).start]));
      const a = await psOnce(psArgv(args, [...procs.keys()]), procs);
      if (!extra.size) return { code: a.code === 0 && a.f.dropped && !a.f.kept ? 1 : a.code, out: a.f.out, err: a.err.slice(0, 4096) };
      const b = await psOnce(psArgv(args, [...extra.keys()], { env: false }), extra);
      const head = a.f.head ?? b.f.head;
      const rows = [...a.f.rows, ...b.f.rows].sort((x, y) => x[0] - y[0]).map((x) => x[1]);
      const out = [...(head != null ? [head] : []), ...rows];
      const kept = a.f.kept + b.f.kept;
      const code = kept ? 0 : a.code || b.code || (a.f.dropped + b.f.dropped ? 1 : 0);
      return { code, out: out.length ? out.join('\n') + '\n' : '', err: (a.err || b.err).slice(0, 4096) };
    } finally { if (run.ps) run.ps.active--; }
  }

  // ── tracking ──
  let scanning = null;
  let tracker = null;
  /** pid p is still the process the run had (same start time), not a later one that took its pid (E4). */
  const same = (r, p, table) => table.has(p) && (r.starts.get(p) == null || table.get(p).start == null || r.starts.get(p) === table.get(p).start);
  const seed = (r, table) => new Set([...r.pids, ...(r.child?.pid && !r.exited ? [r.child.pid] : [])].filter((p) => same(r, p, table)));
  /** One look at the process table for every run this engine started; shared by every caller meanwhile. A run leaves
   *  tracking only once 3 clean looks over 10 s (ps and both lsof answered) found none of its processes: one look
   *  that missed a late child (lsof ran out of time under load) dropped the run, and its setsid child decided as the
   *  owner (1.6.0 F173). A look that failed adds what it found and drops nothing. */
  function scan() {
    if (scanning) return scanning;
    const live = [...runs.values()];
    if (!live.length) return Promise.resolve();
    scanning = (async () => {
      const marks = live.map((r) => r.mark).filter(Boolean);
      const [ps, held, cwd] = await Promise.all([
        look('/bin/ps', ['-A', '-o', PS_COLS]),
        marks.length ? look('/usr/sbin/lsof', ['-nP', '-Fpn', '--', ...marks]) : { ok: true, out: '' },
        look('/usr/sbin/lsof', ['-nP', '-Fpn', '-d', 'cwd']),
      ]);
      const table = parseTable(ps.out);
      if (!ps.ok || !table.size) return; // ps failed: keep what is known
      const clean = held.ok && cwd.ok;
      const views = live.map((r) => ({ r, pids: seed(r, table), mark: r.mark, dir: r.realDir }));
      closure(views, table, parseLsof(held.out), parseLsof(cwd.out), new Set([process.pid, ...safe(others) ?? []]), agentNice(os.getPriority()));
      for (const { r, pids: found } of views) {
        const next = clean ? found : new Set([...found, ...[...r.pids].filter((p) => same(r, p, table))]);
        for (const p of next) if (!r.starts.has(p)) r.starts.set(p, table.get(p)?.start ?? null);
        for (const p of [...r.starts.keys()]) if (!next.has(p)) r.starts.delete(p);
        r.pids = next;
        keepPids(r);
        if (!r.done || next.size) { r.empty = 0; r.emptySince = null; continue; }
        if (!clean) continue;
        r.empty += 1;
        r.emptySince ??= now();
        if (r.empty >= 3 && now() - r.emptySince >= 10_000) { runs.delete(r.key); dropPids(r.project, r.id); } // ended, nothing of it alive: no mark left
      }
    })().catch((e) => log(`owner tests: a look at the processes failed: ${e.message}`)).finally(() => { scanning = null; });
    return scanning;
  }
  // C8: each run's pids with their start times, in a file beside its folder (the run writes only inside its folder, so
  // it cannot change it): an engine killed hard (launchd's KILL after its stop time) leaves them for the next start,
  // which ends them without needing lsof or the sandbox look to answer under load.
  const pidsFile = (project, id) => path.join(root, project, `.${id}.pids`);
  function keepPids(r) {
    const list = [...r.pids].map((p) => [p, r.starts.get(p) ?? null]);
    if (r.child?.pid && !r.exited && !r.pids.has(r.child.pid)) list.push([r.child.pid, r.childStart ?? null]);
    const j = JSON.stringify(list);
    if (j === r.keptPids) return;
    try { const f = pidsFile(r.project, r.id); const t = `${f}.${process.pid}.tmp`; fs.writeFileSync(t, j, { mode: 0o600 }); fs.renameSync(t, f); r.keptPids = j; } catch (e) { log(`owner test ${r.project} ${r.id}: keeping its pids: ${e.message}`); }
  }
  const dropPids = (project, id) => { try { fs.rmSync(pidsFile(project, id), { force: true }); } catch {} };
  function readPids(project, id) {
    try { const l = JSON.parse(fs.readFileSync(pidsFile(project, id), 'utf8')); return new Map(l.filter((x) => Array.isArray(x) && Number.isInteger(x[0]) && x[0] > 1).map((x) => [x[0], typeof x[1] === 'string' ? x[1] : null])); } catch { return new Map(); }
  }
  function ensureTracking() {
    if (tracker) return;
    tracker = setInterval(() => { if (!runs.size) { clearInterval(tracker); tracker = null; return; } scan(); }, 1000);
    tracker.unref?.();
  }
  /** Every pid of every run, as last seen (lib/engine.mjs agentPids). */
  const pids = () => [...new Set([...runs.values()].flatMap((r) => [...r.pids, ...(r.child?.pid && !r.exited ? [r.child.pid] : [])]).concat([...lingering]))];
  /** The same after a new look (lib/server.mjs peerOrigin): a child born since the last look is in it. */
  // A sender lookup needs a look that starts after its request: a scan already under way may predate the process that
  // sent it (a setsid child born a moment ago read as the owner in the S4b test), so wait for it and look once more.
  const fresh = async () => { if (!runs.size) return pids(); if (scanning) await scanning; await scan(); return pids(); };
  /** Of a sender and its parents (chain: [{ pid, tty }]), the ones that are a run's by what they hold themselves,
   *  whatever tracking knows: a run's .mark open (every run process gets it as fd 3 and keeps it through setsid, a
   *  parent that exits, env -i), or a working folder inside a run folder with no terminal. Any run folder counts,
   *  ended ones too. Throws when lsof does not answer: the sender is then not known, never the owner (E4). */
  async function holders(chain = []) {
    const ask = chain.filter((x) => Number.isInteger(x?.pid) && x.pid > 1 && x.pid !== process.pid);
    const top = real(root);
    if (!ask.length || !top) return [];
    const r = await look('/usr/sbin/lsof', ['-nP', '-Fpfn', '-p', ask.map((x) => x.pid).join(',')], 10_000);
    if (!r.ok) throw new Error('lsof did not answer');
    const tty = new Map(ask.map((x) => [x.pid, x.tty && !['??', '?', '-'].includes(x.tty) ? x.tty : null]));
    const hit = new Set();
    let pid = null, fd = null;
    for (const l of r.out.split('\n')) {
      if (l[0] === 'p') { pid = Number(l.slice(1)); fd = null; } else if (l[0] === 'f') fd = l.slice(1);
      else if (l[0] === 'n' && pid && inside(l.slice(1), top)) {
        const name = l.slice(1);
        if (path.basename(name) === '.mark' || (fd === 'cwd' && !tty.get(pid))) hit.add(pid);
      }
    }
    return [...hit];
  }

  // ── each tick, start, stop ──
  let lastRetain = 0;
  function tick() {
    if (starting) return; // the start's sweep of what the last engine left comes first (C8)
    for (const { sc, rec } of records()) {
      if (rec.state !== 'queued' && rec.state !== 'running') continue;
      if (inSweep.has(`${sc.id}/${rec.id}`)) continue; // the start's sweep stores it when it is over (R4)
      const r = sc.state.releases.find((x) => x.id === rec.release);
      if (r?.stage === stageFor(rec)) continue;
      // D9: a developer's run stops when its release leaves build (the build commit moves it to qaqc) or is dropped;
      // its task done or its session ended stops nothing. A queued one stops with no thread line, its copy too.
      const why = isDev(rec) ? `${rec.release} left build` : `${rec.release} left QAQC`;
      const live = runs.get(`${sc.id}/${rec.id}`);
      if (rec.state === 'queued') { stopCopy(sc.id, rec.id); delete rec.copying; Object.assign(rec, { state: 'stopped', why, endedAt: new Date(now()).toISOString() }); log(`owner test ${sc.id} ${rec.id} stopped while queued: ${why}`); changed(sc); }
      else if (live && !live.done) end(live, 'stopped', why);
      else if (!live) { Object.assign(rec, { state: 'stopped', exit: 125, why, endedAt: new Date(now()).toISOString() }); postLine(sc.state, rec); changed(sc); }
    }
    pump();
    if (now() - lastRetain >= 3_600_000) retain();
  }
  /** R8: a run folder goes 7 days after its run ended; the record stays with deletedAt. */
  function retain() {
    lastRetain = now();
    for (const { sc, rec } of records()) {
      if (rec.deletedAt || !rec.endedAt || !ENDED.includes(rec.state)) continue;
      if (now() - Date.parse(rec.endedAt) < LIMITS.keepDays * 86_400_000) continue;
      try { fs.rmSync(dirOf(sc.id, rec.id), { recursive: true, force: true }); } catch (e) { log(`owner test ${sc.id} ${rec.id}: deleting its folder: ${e.message}`); continue; }
      rec.deletedAt = new Date(now()).toISOString();
      log(`owner test ${sc.id} ${rec.id}: folder deleted (ended ${rec.endedAt}, kept 7 days)`);
      changed(sc);
    }
  }
  /** At engine start (R9, 1.8.0 C8): nothing resumes. A run the last engine left queued is stopped, "orch stopped". One
   *  it left running (an engine killed hard) has every process still alive ended first, then it is stored stopped,
   *  "orch stopped", and its thread line posted, once; no new run starts before that (starting). Old folders go (R8)
   *  at once, never after the sweep (1.8.1 R4). The sweep runs in the background: the engine answers meanwhile. When a
   *  look cannot run at all (inside an owner-test run /bin/ps is denied: F204, the start held 60 s) it is "cannot tell":
   *  one engine.log line per start, the runs stay tracked (their kept pids are agents to the owner check, nothing is
   *  signalled, no sweptAt, so the next start sweeps again), new runs may start, and the sweep keeps looking up to 60 s.
   *  Returns when the sweep is over. */
  let starting = false;
  const lingering = new Set(); // pids the start's sweep is ending or cannot tell about: still agents to the owner check
  const inSweep = new Set(); // project/OTn of each record the start's sweep has not stored yet
  // 1.9.0 C7 (F207): project/OTn -> the kept pids of each record the sweep has not decided yet. From the moment the
  // sweep begins every one of them is an agent to the owner check, not only the record being swept: before, a later
  // record's live process read as the owner while the records ahead of it were swept (up to 60 s each, a look that
  // cannot tell). A record decided by a look that ran drops its marks; one never decided keeps them (undecided).
  const waiting = new Map();
  const undecided = new Set(); // pids of records this start could not decide: agents until the next start decides them
  /** Is pid still marked by a record other than key (waiting or undecided)? A pid in two pids files stays marked. */
  const held = (p, key) => undecided.has(p) || [...waiting].some(([k, set]) => k !== key && set.has(p));
  function markWaiting() {
    const never = new Set([process.pid, ...safe(others) ?? []]);
    for (const key of inSweep) {
      if (waiting.has(key)) continue;
      const [project, id] = key.split('/');
      const set = new Set([...readPids(project, id).keys()].filter((p) => !never.has(p)));
      for (const p of set) lingering.add(p);
      waiting.set(key, set);
    }
  }
  /** The sweep is over for key: decided, its marks go (unless another record holds the pid); else they stay. */
  function settleWaiting(key, decided) {
    const set = waiting.get(key) ?? new Set();
    if (!decided) { for (const p of set) undecided.add(p); waiting.delete(key); return; }
    for (const p of set) if (!held(p, key)) lingering.delete(p);
    waiting.delete(key);
  }
  function startup() {
    starting = true;
    const todo = [];
    for (const { sc, rec } of records()) {
      if (rec.state === 'queued') {
        delete rec.copying;
        Object.assign(rec, { state: 'stopped', exit: null, why: 'orch stopped', endedAt: rec.endedAt ?? new Date(now()).toISOString() });
        log(`owner test ${sc.id} ${rec.id} stopped: orch stopped`);
        changed(sc);
      } else if (rec.state === 'running') todo.push({ sc, rec, full: true, left: true });
      // a run that ended but was never swept to the end (the engine stopped meanwhile, or a record from before 1.7.0);
      // one stored "orch stopped" with no sweep (a start that could not look, R4) gets the whole sweep again
      else if (ENDED.includes(rec.state) && rec.startedAt && !rec.sweptAt && !rec.deletedAt) todo.push({ sc, rec, full: rec.state === 'stopped' && rec.why === 'orch stopped', left: false });
    }
    for (const { sc, rec } of todo) inSweep.add(`${sc.id}/${rec.id}`);
    markWaiting(); // C7: every record of the sweep is marked before its first look
    try { retain(); } catch (e) { log(`owner tests: ${e.message}`); } // R4: retention never waits for the sweep
    let told = false;
    const cannot = (why) => {
      if (!told) { told = true; log(`owner test sweep: cannot list processes (${why}); ${inSweep.size} run(s) still tracked`); }
      if (starting) { starting = false; pump(); } // a sweep that cannot look never holds new runs back
    };
    return (async () => {
      for (const { sc, rec, full, left } of todo) {
        let ran = false; // a sweep that threw decided nothing: still tracked
        try { ran = await leftovers(sc.id, rec.id, rec.startedAt, { sandboxOnly: !full, cannot }); } catch (e) { log(`owner test ${sc.id} ${rec.id}: the start's sweep: ${e.message}`); }
        if (left) {
          Object.assign(rec, { state: 'stopped', exit: 125, why: 'orch stopped', endedAt: rec.endedAt ?? new Date(now()).toISOString() });
          log(`owner test ${sc.id} ${rec.id} stopped: orch stopped`);
        }
        // never one look that ran: still tracked (no sweptAt, the pids kept), the next start sweeps it again
        if (ran) { rec.sweptAt = new Date(now()).toISOString(); dropPids(sc.id, rec.id); }
        settleWaiting(`${sc.id}/${rec.id}`, ran); // C7: undecided, its marks stay: the next start sweeps it again
        inSweep.delete(`${sc.id}/${rec.id}`);
        changed(sc);
      }
      for (const { sc, rec } of records()) if (rec.state === 'stopped' && rec.why === 'orch stopped' && rec.startedAt && !sc.state.releases.find((r) => r.id === rec.release)?.thread?.some((m) => m.ownerTest === rec.id)) { postLine(sc.state, rec); changed(sc); }
    })().catch((e) => log(`owner tests at start: ${e.stack ?? e}`)).finally(() => {
      starting = false;
      try { retain(); } catch (e) { log(`owner tests: ${e.message}`); }
      pump();
    });
  }
  /** The processes a run left (an engine killed hard): its kept pids (same start), everything below them by parent or
   *  group, holders of its mark and processes working in its folder, and what is still in its sandbox. Ended with KILL;
   *  done after two looks in a row that answered and found nothing, at most 60 s. A look that does not answer (lsof or
   *  the sandbox under load: M1116) is no clean look. sandboxOnly: the sandbox alone, for a run that ended but was not
   *  swept to the end (cheap: no lsof over every process). */
  async function leftovers(project, id, startedAt, { sandboxOnly = false, cannot = () => {} } = {}) {
    const dir = real(dirOf(project, id));
    const kept = readPids(project, id);
    const mark = dir && path.join(dir, '.mark');
    const never = new Set([process.pid, ...safe(others) ?? []]);
    const t0 = now();
    let clean = 0, ended = 0, ran = false;
    const mine = new Set();
    while (clean < 2 && now() - t0 < 60_000) {
      const t = await look(psBin, ['-A', '-o', PS_COLS], 30_000);
      if (t.cannot) { // R4: cannot tell, never "no such process": nothing signalled, its pids stay agents
        for (const [p] of kept) if (!never.has(p)) { lingering.add(p); mine.add(p); }
        cannot(t.cannot);
        await new Promise((r) => setTimeout(r, 1000));
        continue;
      }
      const table = parseTable(t.out);
      let ok = t.ok && table.size > 0;
      if (ok) ran = true; // only a look that answered decides anything (a ps that ran out of time or failed does not)
      const hit = new Set();
      if (ok) {
        const r = { pids: new Set([...kept].filter(([p, st]) => table.has(p) && st != null && oneSpace(table.get(p).start) === oneSpace(st) && !never.has(p)).map(([p]) => p)), mark, dir };
        let held = [], cwd = [];
        if (!sandboxOnly && dir) {
          const [h, c] = await Promise.all([mark && fs.existsSync(mark) ? look('/usr/sbin/lsof', ['-nP', '-Fpn', '--', mark], 30_000) : { ok: true, out: '' }, look('/usr/sbin/lsof', ['-nP', '-Fpn', '-d', 'cwd'], 30_000)]);
          ok = ok && h.ok && c.ok;
          held = parseLsof(h.out);
          cwd = parseLsof(c.out);
        }
        closure([r], table, held, cwd, never, agentNice(os.getPriority()));
        for (const p of r.pids) hit.add(p);
        // C5: and whatever is still in its sandbox (an engine killed hard never swept it)
        const ask = dir && confine && process.platform === 'darwin' && startedAt ? sandboxAsk(table, startedAt, never) : [];
        if (ask.length) {
          const o = await look('/usr/bin/osascript', sandboxArgs(dir, ask), 30_000);
          if (o.ok) for (const p of sandboxPids(o.out, ask)) hit.add(p);
          else { ok = false; log(`owner test ${project} ${id}: the sandbox look failed (osascript did not answer)`); }
        }
      }
      for (const p of hit) { lingering.add(p); mine.add(p); kill(p, 'SIGKILL'); if (table.get(p)?.pgid === p) kill(-p, 'SIGKILL'); ended++; }
      clean = ok && !hit.size ? clean + 1 : 0;
      if (clean < 2) await new Promise((r) => setTimeout(r, 300));
    }
    if (ended) log(`owner test ${project} ${id}: ended ${ended} processes left from the last engine`);
    if (clean < 2) log(`owner test ${project} ${id}: the start's sweep ran out of time (60 s)`);
    if (ran) for (const p of mine) if (!held(p, `${project}/${id}`)) lingering.delete(p); // decided by a look that ran; else they stay agents
    return ran;
  }
  /** At engine exit (R9, C8): every queued run stopped, every running one ended (its processes gone before the engine
   *  exits); their thread lines come at the next start. */
  function shutdown() {
    closing = true;
    for (const [k, j] of copies) { copies.delete(k); j.cancel(); }
    for (const j of listing) j.cancel();
    for (const { sc, rec } of records()) if (rec.state === 'queued') { delete rec.copying; Object.assign(rec, { state: 'stopped', why: 'orch stopped', endedAt: new Date(now()).toISOString() }); changed(sc); }
    const live = [...runs.values()].filter((r) => !r.done);
    const sweeping = [...runs.values()].filter((r) => r.done && r.sweeping).map((r) => r.sweeping);
    return Promise.all([...sweeping, ...live.map((run) => new Promise((resolve) => {
      run.reason = { state: 'stopped', why: 'orch stopped' };
      clearTimeout(run.timer);
      sweep(run, () => { try { finish(run, 'stopped', 125, 'orch stopped', { line: false }); } finally { resolve(); } });
    }))]);
  }
  /** The engine's last step when the sweep ran out of its time: KILL to every process of every run, at once, with no
   *  look. What lives after it is the next start's (the kept pids, C8). */
  function killNow() {
    for (const r of runs.values()) { if (r.child?.pid && !r.exited) kill(-r.child.pid, 'SIGKILL'); for (const p of r.pids) kill(p, 'SIGKILL'); }
  }
  /** home /api/state ownerTestRuns: the last 5 runs over every project, newest first by queuedAt. */
  function recent(n = 5) {
    return records().sort((a, b) => Date.parse(b.rec.queuedAt) - Date.parse(a.rec.queuedAt) || Number(b.rec.id.slice(2)) - Number(a.rec.id.slice(2))).slice(0, n)
      .map(({ sc, rec }) => ({ id: rec.id, project: sc.id, projectName: sc.name, release: rec.release, aspect: rec.aspect, role: roleOf(rec), task: taskOf(rec), source: sourceOf(rec), script: rec.script, state: rec.state, exit: rec.exit, queuedAt: rec.queuedAt, startedAt: rec.startedAt, endedAt: rec.endedAt, timeoutMin: rec.timeoutMin }));
  }

  return { run, show, list, log: readLog, tick, startup, shutdown, killNow, pids, fresh, holders, recent, confinable, scan, runs };
}
