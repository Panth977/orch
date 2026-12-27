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
//      osascript, open, tmux or screen. Where it cannot be set up (another system, the tool missing, a profile that
//      fails its probe) the command is refused (S9). JO_OWNER_TEST_CONFINE=off (tests only, read at engine start)
//      lifts this wall so the second one can be tested alone.
//   2. The owner check (S4): every process of a run, at any depth, is an agent to the live engine. A run runs at the
//      engine's own nice, so the nice mark cannot say it; the runner keeps the pids of each run instead (pids(),
//      fresh() for lib/server.mjs originOf): the root and everything found below it, by parent, by process group, by
//      holding the run's log.txt open (every process gets it as fd 3, and keeps it through setsid, a parent that
//      exits, env -i and system programs), or by a working folder inside the run folder. A run's pids stay marked
//      while any of them lives, after the run ended too. Test engines the run starts know nothing of it: there the run
//      is the owner (S5).
// No token reaches a run (S7): its environment is the fixed list of R3, and a --with file holding a token is refused.
import { execFile, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { engineTokens, holdsToken } from './commands.mjs';
import * as lead from './lead.mjs';
import { agentNice, markOff } from './runner.mjs';
import { projectCfg } from './config.mjs';
import { listProjects } from './projects.mjs';
import * as rnd from './rnd.mjs';
import { nextId } from './store.mjs';

export const LIMITS = { running: 2, waiting: 10, logBytes: 5 * 1024 * 1024, scriptBytes: 1024 * 1024, withFiles: 10, withBytes: 20 * 1024 * 1024, keepDays: 7, defaultMin: 30, maxMin: 60, killAfterMs: 5000 };
export const LIVE_PORTS = [4790, 4791]; // the live engine's own two: never reachable from a run, whatever engine runs it
export const CUT_LINE = '[orch: log cut at 5 MB; the run went on]';
const KINDS = { '.sh': '/bin/sh', '.mjs': process.execPath, '.js': process.execPath };
const ENDED = ['passed', 'failed', 'timed-out', 'stopped'];

// R2: the refusals, in their order (runner.html). Each is the whole answer (exact): jo prints it, exit 1, API 400.
export const OT_PROJECT_ONLY = 'jo owner-test is a project command.';
export const OT_ONLY_QAQC = 'Only a QAQC agent can run an owner test.';
export const OT_OFF = 'The owner-test runner is off. Ask the owner in the room, or ask them to turn it on in home Settings > Owner-test runner.';
const OT_DROPPED = (v) => `${v} was dropped.`;
const OT_NOT_QAQC = (v, stage) => `${v} is in ${stage}: owner tests run only while the release is in QAQC.`;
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
export const OT_LOG_WHO = 'Only a QAQC agent or the owner can read an owner-test log.';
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

/** What jo prints for a record's state (R5): the first line while queued or running, the result line at its end. */
export function stateLine(rec, running = []) {
  const full = `Full log: jo owner-test log ${rec.id}`;
  switch (rec.state) {
    case 'queued': return running.length >= LIMITS.running
      ? `${rec.id} queued: ${running.length} owner-test runs are running (${running.map((x) => `${x.id} ${x.projectName}`).join(', ')}). It starts when one ends.`
      : null; // a place is free: it starts at once (or when the runner is on again)
    case 'running': return `${rec.id} started: ${rec.script} on ${rec.release} build ${rec.build}, limit ${rec.timeoutMin} min.`;
    case 'passed': return `${rec.id} passed: exit 0 in ${took(rec)}. ${full}`;
    case 'failed': return rec.exit == null ? `${rec.id} failed: ${rec.why}. ${full}` : `${rec.id} failed: exit ${rec.exit} in ${took(rec)}. ${full}`;
    case 'timed-out': return `${rec.id} timed out after ${rec.timeoutMin} min and was stopped. ${full}`;
    case 'stopped': return `${rec.id} stopped: ${rec.why}.`;
    default: return null;
  }
}
/** The release thread line of a run that started (R6): no path, no log content. */
export function threadLine(rec) {
  const head = `Owner test ${rec.id} by QAQC ${rec.aspect} (${rec.agent}): ${rec.script} on build ${rec.build}`;
  switch (rec.state) {
    case 'passed': return `${head} passed, exit 0 in ${took(rec)}.`;
    case 'failed': return rec.exit == null ? `${head} failed (${rec.why}).` : `${head} failed, exit ${rec.exit} in ${took(rec)}.`;
    case 'timed-out': return `${head} timed out after ${rec.timeoutMin} min.`;
    case 'stopped': return `${head} stopped (${rec.why}).`;
    default: return null;
  }
}
/** One jo owner-test list line (R7): OT3  1.6.0  behaviour  gate.sh  passed  exit 0  4 min 12 s  18:04 */
export function listLine(rec) {
  const parts = [rec.id, rec.release, rec.aspect, rec.script, rec.state];
  if (rec.exit != null) parts.push(`exit ${rec.exit}`);
  if (rec.startedAt && rec.endedAt) parts.push(took(rec));
  if (rec.endedAt) parts.push(hhmm(rec.endedAt));
  return parts.join('  ');
}
/** The jo show line of a release with runs (R10): Owner tests: OT3 passed, OT4 failed (exit 1), OT5 running */
export function showLine(runs) {
  if (!runs?.length) return null;
  const word = (r) => (r.state === 'failed' && r.exit != null ? `failed (exit ${r.exit})` : r.state === 'timed-out' ? 'timed out' : r.state);
  return `Owner tests: ${runs.map((r) => `${r.id} ${word(r)}`).join(', ')}`;
}

// ── the confinement profile (S1-S3) ─────────────────────────────────────────────────────────────────────────────
const sb = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
/** The sandbox-exec profile of one run. Later rules win over earlier ones. Paths are real paths (/private/tmp). */
export function profile({ run, ports = [], denyRead = [], allowRead = [] }) {
  const L = ['(version 1)', '(allow default)'];
  // S1: no network but loopback; never the engine's own ports. DNS goes through a unix socket outside: refused.
  L.push('(deny network*)', '(allow network-bind (local ip "*:*"))', '(allow network-inbound (local ip "localhost:*"))', '(allow network-outbound (remote ip "localhost:*"))');
  L.push(`(allow network* (local unix-socket (subpath ${sb(run)})) (remote unix-socket (subpath ${sb(run)})))`);
  for (const p of [...new Set(ports.filter((x) => Number.isInteger(x) && x > 0))]) L.push(`(deny network-outbound (remote ip "localhost:${p}"))`);
  // S2: writes only inside the run folder (and the devices every program writes to).
  L.push('(deny file-write*)', `(allow file-write* (subpath ${sb(run)}) (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (literal "/dev/dtracehelper") (literal "/dev/stdout") (literal "/dev/stderr") (regex #"^/dev/fd/"))`);
  if (denyRead.length) L.push(`(deny file-read-data ${denyRead.map((d) => `(subpath ${sb(d)})`).join(' ')})`);
  L.push(`(allow file-read-data (subpath ${sb(run)})${allowRead.map((d) => ` (subpath ${sb(d)})`).join('')})`);
  // S3: no hand-off to another service that would start a process outside the run.
  L.push('(deny job-creation)', '(deny appleevent-send)', '(deny lsopen)', '(deny process-exec (regex #"/(launchctl|at|atq|atrm|batch|osascript|open|tmux|screen)$"))');
  // A sandbox cannot start a setuid program, and /bin/ps is one: the test engines a run starts read the process table
  // for their own owner check (S5), so ps alone runs outside the sandbox. It only reads; what it can show (other
  // processes' environment) any agent can read with ps already, and nothing of it leaves the run but its log.
  L.push('(allow process-exec (literal "/bin/ps") (with no-sandbox))');
  // No signal to a process outside the run (the engine, a session): only to its own processes. The developer-tool
  // shims' cache file (xcrun_db in the user's temp folder) is not writable: one written by a run would point the
  // engine's own git at a program of the run; git works without writing it.
  L.push('(deny signal)', '(allow signal (target same-sandbox))');
  return L.join('\n');
}

// ── the processes of a run (S4, R9) ─────────────────────────────────────────────────────────────────────────────
const SYS_ENV = { PATH: '/usr/sbin:/usr/bin:/bin:/sbin', LC_ALL: 'C' };
const run$ = (bin, args, ms = 5000) => new Promise((resolve) => {
  execFile(bin, args, { timeout: ms, maxBuffer: 64 * 1024 * 1024, env: SYS_ENV }, (e, out) => resolve(String(out ?? '')));
});
/** pid -> { ppid, pgid } of every process. */
export function parseTable(out) {
  const t = new Map();
  for (const l of String(out).split('\n')) {
    const m = l.match(/^\s*(\d+)\s+(\d+)\s+(\d+)(?:\s+(-?\d+)\s+(\S+))?/);
    if (m) t.set(Number(m[1]), { ppid: Number(m[2]), pgid: Number(m[3]), nice: m[4] == null ? 0 : Number(m[4]), tty: m[5] && m[5] !== '??' ? m[5] : null });
  }
  return t;
}
/** ps columns parseTable reads. */
export const PS_COLS = 'pid=,ppid=,pgid=,nice=,tty=';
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
 *  A process found only by its working folder joins unless it has a terminal (the owner's shell after a cd there) or
 *  runs at the agent mark (an agent's command there: an agent anyway, and never the run's to end). */
export function closure(runs, table, holders, cwds, ignore = new Set(), markNice = null) {
  // An ignored pid (the engine: it holds every run's log file open) is never added, so nothing grows from it: grown
  // from the engine, a run's set took every child of the engine, and ending OT7 killed OT8 (1.6.0 T1 test).
  const may = (p) => p > 1 && table.has(p) && !ignore.has(p);
  for (const r of runs) {
    const s = new Set([...r.pids].filter(may));
    for (const h of holders) if (h.name === r.mark && may(h.pid)) s.add(h.pid);
    for (const c of cwds) if (inside(c.name, r.dir) && may(c.pid) && !table.get(c.pid).tty && !(markNice != null && table.get(c.pid).nice >= markNice)) s.add(c.pid);
    for (let grew = true; grew;) {
      grew = false;
      for (const [pid, p] of table) if (!s.has(pid) && may(pid) && (s.has(p.ppid) || s.has(p.pgid))) { s.add(pid); grew = true; }
    }
    r.pids = s;
  }
}
/** At most n bytes of an open file: a file that grows while it is read is never read in full. */
function readAtMost(fd, n) {
  const buf = Buffer.alloc(n);
  let got = 0;
  for (let k; got < n && (k = fs.readSync(fd, buf, got, n - got, null)) > 0;) got += k;
  return buf.subarray(0, got);
}
const kill = (pid, sig) => { try { process.kill(pid, sig); return true; } catch { return false; } };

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
 */
export function createRunner({ home, scopes, isOn, ports = () => [], others = () => [], confine = true, sandbox = '/usr/bin/sandbox-exec', log = () => {}, wake = () => {}, now = () => Date.now() }) {
  const root = path.join(home, 'owner-tests');
  const runs = new Map(); // `${project}/${id}` -> a run started by this engine (until none of its processes lives)
  let closing = false; // the engine is stopping: nothing new starts (a run started now would outlive it)
  const scopeOf = (id) => scopes().find((x) => x.id === id);
  const records = () => scopes().flatMap((sc) => (sc.state.ownerTests ?? []).map((rec) => ({ sc, rec })));
  const dirOf = (project, id) => path.join(root, project, id);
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
  function run(state, a, actor, ctx) {
    const cfg = ctx.cfg ?? {};
    const ag = actor?.kind === 'agent' && actor.role === 'qaqc' ? state.agents.find((x) => x.id === actor.id) : null;
    if (!ag) throw exact(OT_ONLY_QAQC); // 2
    if (!isOn()) throw exact(OT_OFF); // 3
    const r = state.releases.find((x) => x.id === ag.release);
    if (!r) throw exact(OT_NOT_QAQC(ag.release ?? 'This release', 'no stage'));
    if (r.stage === 'dropped') throw exact(OT_DROPPED(r.id)); // 4
    if (r.stage !== 'qaqc') throw exact(OT_NOT_QAQC(r.id, r.stage)); // 5
    const sha = r.git?.build?.sha;
    if (!sha || !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(sha)) throw exact(OT_NO_BUILD(r.id)); // 6
    if (markOff()) throw exact(OT_NICE(os.getPriority())); // 7
    if (!confinable()) throw exact(OT_NO_CONFINE); // 8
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
    if (records().filter((x) => x.rec.state === 'queued').length >= LIMITS.waiting) throw exact(OT_QUEUE_FULL); // 16
    // Every check passed: now the id, the folder and the record.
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
    const rec = { id, release: r.id, agent: ag.id, aspect: ag.aspect ?? null, script: path.basename(files[0].abs), with: withs.map((f) => path.basename(f.abs)), build: sha.slice(0, 7), timeoutMin, state: 'queued', exit: null, queuedAt: new Date(now()).toISOString(), startedAt: null, endedAt: null, logBytes: 0, logCut: false, why: null, deletedAt: null };
    state.ownerTests.push(rec);
    log(`owner test ${project} ${id} queued by ${ag.id}: ${rec.script} on ${r.id} build ${rec.build}`);
    pump(project); // a free place: running before the answer goes back
    return { id, state: rec.state };
  }

  const running = () => records().filter((x) => x.rec.state === 'running').map((x) => ({ id: x.rec.id, project: x.sc.id, projectName: x.sc.name }));
  const mayRead = (actor) => ['owner', 'main', 'agent'].includes(actor?.kind);
  const mayLog = (actor) => actor?.kind === 'owner' || actor?.kind === 'main' || (actor?.kind === 'agent' && actor.role === 'qaqc');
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
    return { runs: l, lines: l.length ? l.map(listLine) : [OT_NONE] };
  }
  function readLog(state, a, actor, ctx) {
    if (!mayLog(actor)) throw exact(OT_LOG_WHO);
    const rec = find(state, a.id);
    if (!rec) throw exact(OT_UNKNOWN(String(a.id ?? '').trim() || '(none)'));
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
  function pump() {
    if (closing || !isOn()) return; // turned off: queued runs wait until it is on again (R9)
    for (;;) {
      if (records().filter((x) => x.rec.state === 'running').length >= LIMITS.running) return;
      const next = records().filter((x) => x.rec.state === 'queued' && x.sc.state.releases.find((r) => r.id === x.rec.release)?.stage === 'qaqc')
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
    const run = { key, project: sc.id, id: rec.id, rec, dir, realDir: real(dir) ?? dir, mark: null, pids: new Set(), child: null, reason: null, done: false, exited: false, bytes: 0, cut: false, logFd: null, sock: null, timer: null, ports: [] };
    runs.set(key, run);
    changed(sc);
    log(`owner test ${sc.id} ${rec.id} started: ${rec.script} on ${rec.release} build ${rec.build}, limit ${rec.timeoutMin} min`);
    launch(sc, run).catch((e) => {
      log(`owner test ${sc.id} ${rec.id} could not start: ${e.message}`);
      if (!run.done) finish(run, run.reason?.state ?? 'failed', null, run.reason?.why ?? 'it could not start');
    });
  }
  async function launch(sc, run) {
    const { rec, dir } = run;
    const r = sc.state.releases.find((x) => x.id === rec.release);
    const sha = r?.git?.build?.sha;
    if (!sha || !sha.startsWith(rec.build)) throw new Error('the build commit changed');
    const others = new Set([...runs.values()].flatMap((x) => x.ports));
    for (const p of [...ports(), ...LIVE_PORTS]) others.add(p);
    run.ports = await freePorts(others);
    // build/: the tracked files of the build commit, no .git. git runs with the agent mark: the repository is agents'.
    await new Promise((ok, bad) => {
      const git = spawn('/usr/bin/nice', ['-n', '11', 'git', '-C', sc.cfg.repo, 'archive', '--format=tar', sha], { stdio: ['ignore', 'pipe', 'ignore'], env: { ...SYS_ENV, PATH: `${SYS_ENV.PATH}:/opt/homebrew/bin:/usr/local/bin`, HOME: os.homedir() } });
      const tar = spawn('/usr/bin/tar', ['-x', '-f', '-', '-C', path.join(dir, 'build')], { stdio: ['pipe', 'ignore', 'ignore'], env: SYS_ENV });
      git.stdout.pipe(tar.stdin);
      const codes = {};
      const both = (k) => (c) => { codes[k] = c; if ('git' in codes && 'tar' in codes) (codes.git === 0 && codes.tar === 0 ? ok() : bad(new Error(`git archive of ${rec.build} failed`))); };
      git.on('close', both('git'));
      tar.on('close', both('tar'));
      git.on('error', bad);
      tar.on('error', bad);
    });
    if (run.reason) throw new Error('stopped before it started');
    const logFile = path.join(dir, 'log.txt');
    run.logFd = fs.openSync(logFile, 'a', 0o600);
    // The mark: a file of its own that nothing but the run holds open (fd 3), never the log someone may tail.
    const markFile = path.join(dir, '.mark');
    run.mark = real(markFile);
    const markFd = fs.openSync(markFile, 'r');
    // stdout and stderr together, in order: one FIFO is both; the engine reads it and keeps the first 5 MB (R4).
    const fifo = path.join(dir, `.out-${process.pid}`);
    fs.rmSync(fifo, { force: true });
    const mk = spawnSync('/usr/bin/mkfifo', ['-m', '600', fifo], { env: SYS_ENV });
    if (mk.status !== 0) throw new Error('mkfifo failed');
    const rfd = fs.openSync(fifo, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
    const wfd = fs.openSync(fifo, fs.constants.O_WRONLY);
    fs.rmSync(fifo, { force: true });
    const input = path.join(dir, 'input');
    const script = path.join(input, rec.script);
    const interp = KINDS[path.extname(rec.script).toLowerCase()];
    const nodeDir = path.dirname(process.execPath);
    const env = {
      PATH: `/usr/bin:/bin:/usr/sbin:/sbin:${nodeDir}`,
      HOME: path.join(dir, 'home'), TMPDIR: path.join(dir, 'tmp'), ORCH_HOME: path.join(dir, 'orch-home'), JO_STATE_DIR: path.join(dir, 'state'),
      JO_PORT: String(run.ports[0]), JO_HTTPS_PORT: String(run.ports[1]),
      OT_ID: rec.id, OT_BUILD: rec.build, OT_INPUT: input, LANG: 'en_US.UTF-8',
    };
    let argv = [interp, script];
    if (confine) {
      // Every project's repository, R&D clones and state, orch's own folder and the owner's home: never read (S2).
      const denyRead = [...new Set([os.homedir(), home, ...listProjects(home).flatMap((p) => { const c = projectCfg({ ...sc.cfg, home }, p); return [c.repo, c.stateDir, safe(() => rnd.clonesDir(c))]; })].map(real).filter(Boolean))];
      // The engine's node and its folder (it may live in the owner's home: nvm) stay readable.
      // Its folder only when that holds no denied folder (node at ~/bin/node would open the whole home): else node alone.
      const nodeRoot = real(path.dirname(nodeDir));
      const nodeRead = nodeRoot && !denyRead.some((d) => inside(d, nodeRoot)) ? nodeRoot : real(process.execPath);
      const p = profile({ run: run.realDir, ports: [...ports(), ...LIVE_PORTS], denyRead, allowRead: [nodeRead].filter(Boolean) });
      argv = [sandbox, '-p', p, ...argv];
    }
    if (run.reason) { for (const f of [rfd, wfd, markFd]) try { fs.closeSync(f); } catch {} throw new Error('stopped before it started'); }
    const child = spawn(argv[0], argv.slice(1), { cwd: path.join(dir, 'build'), env, stdio: ['ignore', wfd, wfd, markFd], detached: true });
    fs.closeSync(wfd);
    fs.closeSync(markFd);
    run.child = child;
    if (child.pid) run.pids.add(child.pid);
    child.on('error', (e) => { log(`owner test ${run.project} ${rec.id}: ${e.message}`); });
    run.rfd = rfd;
    const sock = new net.Socket({ fd: rfd, readable: true, writable: false });
    run.sock = sock;
    sock.on('data', (d) => write(run, d));
    sock.on('error', () => {});
    run.timer = setTimeout(() => end(run, 'timed-out', null), rec.timeoutMin * 60_000);
    child.on('exit', (code, sig) => {
      run.exited = true;
      run.exitCode = code ?? 128 + (os.constants.signals[sig] ?? 0);
      if (run.reason) return; // end() finishes it once every process is gone
      // The script ended by itself: its result now (what it wrote meanwhile comes in first), then whatever it left
      // running is ended too: no process of a run outlives it.
      setTimeout(() => { if (!run.done && !run.reason) { finish(run, run.exitCode === 0 ? 'passed' : 'failed', run.exitCode, null); sweep(run); } }, 300);
    });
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
  function sweep(run, done = () => {}) {
    const t0 = now();
    let sig = 'SIGTERM';
    const hit = () => { if (run.child?.pid) kill(-run.child.pid, sig); for (const p of run.pids) kill(p, sig); };
    hit();
    const step = async () => {
      await scan();
      if (now() - t0 >= LIMITS.killAfterMs) sig = 'SIGKILL';
      hit();
      const left = [...run.pids].filter((p) => kill(p, 0));
      if ((!left.length && (run.exited || !run.child)) || now() - t0 > 15_000) { for (const p of left) log(`owner test ${run.project} ${run.id}: pid ${p} still alive`); return done(); }
      setTimeout(step, 250);
    };
    setTimeout(step, 100);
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

  // ── tracking ──
  let scanning = null;
  let tracker = null;
  /** One look at the process table for every run this engine started; shared by every caller meanwhile. */
  function scan() {
    if (scanning) return scanning;
    const live = [...runs.values()];
    if (!live.length) return Promise.resolve();
    scanning = (async () => {
      const marks = live.map((r) => r.mark).filter(Boolean);
      const [ps, held, cwd] = await Promise.all([
        run$('/bin/ps', ['-A', '-o', PS_COLS]),
        marks.length ? run$('/usr/sbin/lsof', ['-nP', '-Fpn', '--', ...marks]) : '',
        run$('/usr/sbin/lsof', ['-nP', '-Fpn', '-d', 'cwd']),
      ]);
      const table = parseTable(ps);
      if (!table.size) return; // ps failed: keep what is known
      const seed = (r) => new Set([...r.pids, ...(r.child?.pid && !r.exited ? [r.child.pid] : [])]); // the root, even if launch added it meanwhile
      closure(live.map((r) => ({ pids: seed(r), mark: r.mark, dir: r.realDir, r })).map((x) => { x.r.view = x; return x; }), table, parseLsof(held), parseLsof(cwd), new Set([process.pid, ...safe(others) ?? []]), agentNice(os.getPriority()));
      for (const r of live) { r.pids = r.view.pids; delete r.view; }
      for (const r of live) if (r.done && !r.pids.size) runs.delete(r.key); // ended, nothing of it alive: no mark left
    })().finally(() => { scanning = null; });
    return scanning;
  }
  function ensureTracking() {
    if (tracker) return;
    tracker = setInterval(() => { if (!runs.size) { clearInterval(tracker); tracker = null; return; } scan(); }, 1000);
    tracker.unref?.();
  }
  /** Every pid of every run, as last seen (lib/engine.mjs agentPids). */
  const pids = () => [...new Set([...runs.values()].flatMap((r) => [...r.pids, ...(r.child?.pid && !r.exited ? [r.child.pid] : [])]))];
  /** The same after a new look (lib/server.mjs peerOrigin): a child born since the last look is in it. */
  // A sender lookup needs a look that starts after its request: a scan already under way may predate the process that
  // sent it (a setsid child born a moment ago read as the owner in the S4b test), so wait for it and look once more.
  const fresh = async () => { if (!runs.size) return pids(); if (scanning) await scanning; await scan(); return pids(); };

  // ── each tick, start, stop ──
  let lastRetain = 0;
  function tick() {
    for (const { sc, rec } of records()) {
      if (rec.state !== 'queued' && rec.state !== 'running') continue;
      const r = sc.state.releases.find((x) => x.id === rec.release);
      if (r?.stage === 'qaqc') continue;
      const why = `${rec.release} left QAQC`;
      const live = runs.get(`${sc.id}/${rec.id}`);
      if (rec.state === 'queued') { Object.assign(rec, { state: 'stopped', why, endedAt: new Date(now()).toISOString() }); log(`owner test ${sc.id} ${rec.id} stopped while queued: ${why}`); changed(sc); }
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
  /** At engine start (R9): nothing resumes. A run the last engine left queued or running is stopped, "orch stopped";
   *  whatever of it still runs (an engine killed hard) is ended; the thread line of a run that had started is posted
   *  now, once. Then old folders go (R8). */
  function startup() {
    for (const { sc, rec } of records()) {
      if (rec.state === 'queued' || rec.state === 'running') {
        if (rec.state === 'running') leftovers(sc.id, rec.id);
        Object.assign(rec, { state: 'stopped', exit: rec.state === 'running' ? 125 : null, why: 'orch stopped', endedAt: rec.endedAt ?? new Date(now()).toISOString() });
        log(`owner test ${sc.id} ${rec.id} stopped: orch stopped`);
      }
      if (rec.state === 'stopped' && rec.why === 'orch stopped' && rec.startedAt) postLine(sc.state, rec);
      changed(sc);
    }
    retain();
  }
  function leftovers(project, id) {
    const dir = real(dirOf(project, id));
    if (!dir) return;
    const look = (args) => parseLsof(spawnSync('/usr/sbin/lsof', args, { encoding: 'utf8', timeout: 10_000, env: SYS_ENV, maxBuffer: 64 * 1024 * 1024 }).stdout ?? '');
    const mark = path.join(dir, '.mark');
    const table = parseTable(spawnSync('/bin/ps', ['-A', '-o', PS_COLS], { encoding: 'utf8', timeout: 10_000, env: SYS_ENV, maxBuffer: 64 * 1024 * 1024 }).stdout ?? '');
    const r = { pids: new Set(), mark, dir };
    closure([r], table, fs.existsSync(mark) ? look(['-nP', '-Fpn', '--', mark]) : [], look(['-nP', '-Fpn', '-d', 'cwd']), new Set([process.pid, ...safe(others) ?? []]), agentNice(os.getPriority()));
    const hit = [...r.pids];
    for (const p of new Set(hit)) { kill(p, 'SIGKILL'); log(`owner test ${project} ${id}: ended pid ${p} left from the last engine`); }
  }
  /** At engine exit (R9): every queued run stopped, every running one ended (its processes gone before the engine
   *  exits); their thread lines come at the next start. */
  function shutdown() {
    closing = true;
    for (const { sc, rec } of records()) if (rec.state === 'queued') { Object.assign(rec, { state: 'stopped', why: 'orch stopped', endedAt: new Date(now()).toISOString() }); changed(sc); }
    const live = [...runs.values()].filter((r) => !r.done);
    return Promise.all(live.map((run) => new Promise((resolve) => {
      run.reason = { state: 'stopped', why: 'orch stopped' };
      clearTimeout(run.timer);
      sweep(run, () => { finish(run, 'stopped', 125, 'orch stopped', { line: false }); resolve(); });
    })));
  }
  /** home /api/state ownerTestRuns: the last 5 runs over every project, newest first by queuedAt. */
  function recent(n = 5) {
    return records().sort((a, b) => Date.parse(b.rec.queuedAt) - Date.parse(a.rec.queuedAt) || Number(b.rec.id.slice(2)) - Number(a.rec.id.slice(2))).slice(0, n)
      .map(({ sc, rec }) => ({ id: rec.id, project: sc.id, projectName: sc.name, release: rec.release, aspect: rec.aspect, script: rec.script, state: rec.state, exit: rec.exit, queuedAt: rec.queuedAt, startedAt: rec.startedAt, endedAt: rec.endedAt, timeoutMin: rec.timeoutMin }));
  }

  return { run, show, list, log: readLog, tick, startup, shutdown, pids, fresh, recent, confinable, scan, runs };
}
