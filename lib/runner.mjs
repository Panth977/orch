// Runs agents: one headless Claude Code session per job.
//
// An agent writes its stream to a log file (not a pipe), in its own process
// group, so it outlives an engine restart; the engine finds out it ended by
// polling its pid and reading the last "result" line of its log.
//
// Recovery, all automatic:
//   120-minute limit   stop the run, resume the same session ("carry on")
//   crash / no result  resume the same session
//   usage limit        pause every start until it passes, then resume
//   no network         the same, for netWaitMin (no resume used)
//   engine restart     a live agent is adopted; a dead one is resumed
// After cfg.maxResumes failures in a row the agent fails and the main orch is woken.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT, url } from './config.mjs';
import { escalate, claim, finish } from './flow.mjs';
import { jobPrompt, RESUME, systemPrompt } from './prompts.mjs';
import { buildLaunch, copyTranscript, entityProvider, handoffPrompt, isResultObj, normalizeResult, providerOf, readConversationId, sessionExists, userLineFor, validConversationId } from './provider.mjs';
import * as lead from './lead.mjs';
import { flagFile, hasNews, liveFor, waitingNow } from './room.mjs';
import { event, nextId } from './store.mjs';

/** The build cache folders orch points a tool at (1.9.0 B1): kept under buildCacheGB by lib/cleanup.mjs. Only sccache's;
 *  gradle keeps its cache in its own ~/.gradle, which orch never counts or changes. */
export const CACHE_DIRS = (home = os.homedir()) => [path.join(home, '.cache', 'orch-sccache')];
/** sccache's size: the owner's cap (B4), a whole number of GB; a value that does not fit gives the default 10. */
const cacheSize = (gb) => `${Number.isInteger(gb) && gb >= 1 && gb <= 500 ? gb : 10}G`;
/** Shared build caches : one sccache for every clone's cargo builds, gradle's build cache on. */
export function cacheEnv(cfg, which = whichBin) {
  if (!cfg.buildCache) return {};
  const env = { GRADLE_OPTS: [process.env.GRADLE_OPTS, '-Dorg.gradle.caching=true', '-Dorg.gradle.parallel=true'].filter(Boolean).join(' ') };
  const sc = which('sccache');
  if (sc) Object.assign(env, { RUSTC_WRAPPER: sc, SCCACHE_DIR: CACHE_DIRS()[0], SCCACHE_CACHE_SIZE: cacheSize(cfg.buildCacheGB), CARGO_INCREMENTAL: '0' });
  return env;
}
function whichBin(name) {
  for (const d of [...(process.env.PATH ?? '').split(':'), '/opt/homebrew/bin', '/usr/local/bin', path.join(os.homedir(), '.cargo/bin')]) {
    const f = d && path.join(d, name);
    if (f && fs.existsSync(f)) return f;
  }
  return null;
}

export const OUTCOME_SCHEMA = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['done', 'waiting', 'failed'] },
    summary: { type: 'string' },
    question_id: { type: 'string' },
  },
  required: ['status', 'summary'],
};

export const alive = (pid) => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch { return false; } };
const killGroup = (pid, sig) => { try { process.kill(-pid, sig); } catch { try { process.kill(pid, sig); } catch {} } };
const exited = new Map(); // pid -> { code, signal } for children of this process
// The engine's marks on every session it starts (1.2.2 G1a, 1.2.3 G1a). Each is spawned detached, so it leads a process
// group of its own (group id = its pid) that everything it runs inherits. And each runs niced SESSION_NICE more than the
// engine: the kernel copies the nice value into every process it starts, at any depth, through setsid, a parent
// that exits, env -i and system programs, and only root may lower it again. That is the mark that holds where the group
// does not: perl -MPOSIX setsid then exec /usr/bin/curl leads its own group and session and shows no environment (F117).
// 11 steps, not 1: zsh runs every background job 5 steps down (BG_NICE, on by default) and plain `nice` adds 10, so the
// owner's own `curl ... &` or `nice jo ...` stays below the line. The kernel tops nice out at 20 (measured on macOS,
// 1.2.3 F120), so an engine at nice 10 or more has no line left: the mark is off (1.3.0 G1g), the engine logs it once
// and every tokenless R&D decision is refused (lib/server.mjs).
// lib/server.mjs originOf reads both; this set keeps the sessions whose pid the state does not hold (the main orch, a
// run being replaced); lib/engine.mjs drops dead ones.
export const SESSION_NICE = 11;
export const NICE_TOP = 20;
/** The nice from which a process is an agent's, for an engine at engineNice; null when the mark cannot be placed
 *  (engineNice + SESSION_NICE above NICE_TOP: an engine at nice 10 or more). */
export const agentNice = (engineNice) => (Number.isInteger(engineNice) && engineNice + SESSION_NICE <= NICE_TOP ? engineNice + SESSION_NICE : null);
/** The agent mark is off: this engine runs too nice to place it (G1g). */
export const markOff = (engineNice = os.getPriority()) => agentNice(engineNice) == null;
export const sessionMarks = new Set();
export function markSession(child) {
  if (Number.isInteger(child?.pid) && child.pid > 1) { sessionMarks.add(child.pid); if (sessionMarks.size > 5000) sessionMarks.delete(sessionMarks.values().next().value); }
  return child;
}
const NICE_BIN = ['/usr/bin/nice', '/bin/nice'].find((f) => { try { fs.accessSync(f, fs.constants.X_OK); return true; } catch { return false; } });
const runnable = (bin, PATH = '') => {
  const ok = (f) => { try { fs.accessSync(f, fs.constants.X_OK); return fs.statSync(f).isFile(); } catch { return false; } };
  return bin.includes('/') ? ok(bin) : PATH.split(':').some((d) => d && ok(path.join(d, bin)));
};
/** Start a session (a job, an R&D or Setup session, the main orch) with both marks. nice execs the program in its own
 *  pid, so the mark is there before the session runs anything; a program that is not there is spawned as before, so
 *  its error comes back the same way, and gets its nice from setPriority. */
export function spawnSession(bin, args, opts) {
  const viaNice = NICE_BIN && runnable(bin, opts?.env?.PATH ?? process.env.PATH);
  const child = viaNice ? spawn(NICE_BIN, ['-n', String(SESSION_NICE), bin, ...args], opts) : spawn(bin, args, opts);
  if (!viaNice && child.pid) { try { os.setPriority(child.pid, agentNice(os.getPriority()) ?? NICE_TOP); } catch {} }
  return markSession(child);
}
/** Code the engine runs for agents (git and its hooks, core.fsmonitor, the ship command: 1.3.0 G1f) runs with the same
 *  nice mark as a session, so whatever it starts, at any depth, is an agent's. Answers like execFileSync (its output,
 *  or an Error with status, stdout and stderr), but the output goes through files, not pipes: a hook that leaves a
 *  process behind (the F117 one-liner, backgrounded) would hold a pipe open, and the engine would wait for it while
 *  that process waits for the engine. Only the program's own exit counts. */
export function execMarked(bin, args, opts = {}) {
  const viaNice = NICE_BIN && runnable(bin, opts.env?.PATH ?? process.env.PATH);
  const [file, argv] = viaNice ? [NICE_BIN, ['-n', String(SESSION_NICE), bin, ...args]] : [bin, args];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-run-'));
  const outF = path.join(dir, 'out');
  const errF = path.join(dir, 'err');
  const out = fs.openSync(outF, 'w', 0o600);
  const err = fs.openSync(errF, 'w', 0o600);
  try {
    const r = spawnSync(file, argv, { cwd: opts.cwd, env: opts.env, timeout: opts.timeout, stdio: ['ignore', out, err], killSignal: 'SIGKILL' });
    const read = (f) => { const b = fs.readFileSync(f); return opts.encoding ? b.toString(opts.encoding) : b; };
    const stdout = read(outF);
    const stderr = read(errF);
    if (r.error || r.status !== 0) {
      const e = r.error ?? new Error(`Command failed: ${[bin, ...args].join(' ')}\n${String(stderr)}`);
      Object.assign(e, { status: r.status, signal: r.signal, stdout, stderr });
      throw e;
    }
    return stdout;
  } finally {
    fs.closeSync(out);
    fs.closeSync(err);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ── Live input (1.3.0 A1-A4) ────────────────────────────────────────────────
// Every session reads its user messages as stream-json lines from its own named pipe, state/input/<id>.in: the first
// line is its prompt, and a message the owner sends while it works is one more line, written within 2 s (the tick
// after the command). Claude Code queues it and the agent reads it at its next step. The session holds the pipe open
// for reading and writing itself (its stdin), so it never sees an end of input and the pipe outlives an engine
// restart: the restarted engine writes to the same path. A write finds no reader (ENXIO) when the session is gone:
// the message then stays unread and takes the resume path (A4). The engine writes the same line, marked "orch":
// "live", into the run log, so the agent view shows it at the time it was written, in order with the agent's steps.
// A session that gave its result waits for more input: the engine ends it once its log is quiet (closeIdle), and a
// message that comes after the result is never written in (A4), it resumes the session instead.
export const inputFile = (cfg, id) => path.join(cfg.stateDir, 'input', `${id}.in`);
export function openInput(file) {
  dropWrite(file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.rmSync(file, { force: true });
  execFileSync('mkfifo', ['-m', '600', file], { stdio: 'ignore', timeout: 5000 });
  return fs.openSync(file, fs.constants.O_RDWR);
}
/** One stream-json user message, a single line (Claude or agy format). */
export const userLine = (text, sessionId = null, provider = 'claude') => userLineFor(provider, text, sessionId);
// A line longer than the pipe holds (8192 bytes here, measured: an 8 KB+ prompt before claude reads, a long message)
// is written in parts, every 50 ms, until it is whole (1.3.1 A3a). It counts as delivered only then: writeInput says
// 'part' and the caller keeps a mark on the session (x.writing, in the state) that settleWrite() turns into delivered
// or not delivered. A write that cannot finish (the session ended, or 30 s with no part taken) is not delivered, and
// the pipe then may hold half a line: the session takes no more input (x.inputBroken), so no later line is joined to
// it, and what was not delivered takes the resume path (A4). The jobs are in memory: after an engine restart a mark
// with no job is not delivered, never read (F125).
const writes = new Map(); // pipe -> the line being written: { fd, buf, key, taken }
const ended = new Map(); // pipe -> { key, ok } of its last job, until settleWrite() reads it
const endJob = (file, job, ok) => { writes.delete(file); ended.set(file, { key: job.key, ok }); try { fs.closeSync(job.fd); } catch {} };
/** A new pipe at the same path: the old one's job and its end are dropped. */
const dropWrite = (file) => { const job = writes.get(file); if (job) { writes.delete(file); try { fs.closeSync(job.fd); } catch {} } ended.delete(file); };
/** Writes line into a session's pipe: 'sent' when it is whole, 'part' when the rest follows (the caller marks the
 *  session x.writing = { key, ... } and asks settleWrite), 'busy' while an earlier line is still being written (nothing
 *  written: lines stay whole and in order), 'gone' when no session reads it (gone, or never there). */
export function writeInput(file, line, key = 'line', stallMs = 30_000) {
  if (!file) return 'gone';
  if (writes.has(file)) return 'busy';
  let fd;
  try {
    if (!fs.lstatSync(file).isFIFO()) return 'gone';
    fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK | (fs.constants.O_NOFOLLOW ?? 0));
  } catch { return 'gone'; }
  const job = { fd, buf: Buffer.from(line), key, taken: Date.now() };
  /** Writes what the pipe takes now: true when the line is whole. */
  const step = () => {
    while (job.buf.length) {
      let n = 0;
      try { n = fs.writeSync(job.fd, job.buf); } catch (e) { if (e.code === 'EAGAIN') return false; throw e; }
      if (n > 0) job.taken = Date.now();
      job.buf = job.buf.subarray(n);
      if (n === 0) return false;
    }
    return true;
  };
  const whole = job.buf.length;
  try {
    if (step()) { try { fs.closeSync(fd); } catch {} return 'sent'; }
  } catch { try { fs.closeSync(fd); } catch {} return 'gone'; }
  if (job.buf.length === whole) { try { fs.closeSync(fd); } catch {} return 'busy'; } // nothing taken: try again next tick, nothing to join
  writes.set(file, job);
  ended.delete(file);
  const pump = () => {
    if (writes.get(file) !== job) return; // dropped: a new pipe
    let done;
    try { done = step(); } catch { return endJob(file, job, false); } // EPIPE: the session ended
    if (done) return endJob(file, job, true);
    if (Date.now() - job.taken > stallMs) return endJob(file, job, false);
    setTimeout(pump, 50).unref();
  };
  setTimeout(pump, 50).unref();
  return 'part';
}
/** Where x's part-written line (x.writing) stands: 'part' while it is written, 'sent' once whole, 'failed' when it cannot
 *  finish, the session is gone (gone = true) or the job is not in this engine (a restart). Clears x.writing at the end;
 *  a failed line leaves x.inputBroken: its pipe may hold half a line. Null when nothing is being written. */
export function settleWrite(x, gone = false) {
  const w = x?.writing;
  if (!w) return null;
  const job = writes.get(x.input);
  if (job?.key === w.key && !gone) return 'part';
  if (job?.key === w.key) endJob(x.input, job, false);
  const end = ended.get(x.input);
  const ok = end?.key === w.key && end.ok;
  if (end?.key === w.key) ended.delete(x.input);
  x.writing = null;
  if (!ok) x.inputBroken = true;
  return ok ? 'sent' : 'failed';
}
/** The log line the agent view shows for a message written into the session. */
export function logLive(log, text, at = new Date().toISOString()) {
  try { fs.appendFileSync(log, `${JSON.stringify({ type: 'user', orch: 'live', written_at: at, message: { role: 'user', content: [{ type: 'text', text }] } })}\n`); } catch {}
}
/** The last complete lines of a log (its tail), parsed; lines that do not parse are left out. */
function tailLines(log, bytes = 65_536) {
  let fd;
  try {
    fd = fs.openSync(log, 'r');
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, bytes);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    const parts = buf.toString('utf8').split('\n');
    if (len < size) parts.shift(); // cut in the middle
    return parts.filter((l) => l.trim()).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { return []; } finally { if (fd != null) try { fs.closeSync(fd); } catch {} }
}
// Claude writes system lines after its result (2026-12-26: `commands_changed` twice, once its tools load): they are
// not work. The run's last line is its last line that is not a system line; without this an idle session that gave
// its result never closed and sat until the run time limit (A88, A90: 2 h each, 5 runs in a row).
// The same for `command_lifecycle` (a queued message, e.g. another agent's SendMessage reply, starts and completes as a
// command: the `completed` line comes after the result) and `rate_limit_event` (2026-12-26, another project A24: done at 16:42,
// still running at 17:44).
const NOT_WORK = new Set(['system', 'command_lifecycle', 'rate_limit_event']);
const lastWork = (lines) => { let i = lines.length - 1; while (i >= 0 && NOT_WORK.has(lines[i].type)) i--; return i; };
// Those system lines are big (each `commands_changed` lists every skill: 54 KB, two of them past a 64 KB tail), so a
// fixed tail saw no result and the session still sat until the time limit (orch A316, A317, 2026-12-26). Read a
// longer tail until it holds a line that is not a system line, the whole log, or 4 MB.
export function workTail(log, bytes = 65_536) {
  let size = 0;
  try { size = fs.statSync(log).size; } catch { return []; }
  for (;;) {
    const lines = tailLines(log, bytes);
    if (lastWork(lines) >= 0 || bytes >= size || bytes >= 4 * 1024 * 1024) return lines;
    bytes *= 4;
  }
}
/** Did the run's log end with its result? Then the session waits for input and is never written to again (A4). */
export const gaveResult = (log) => { const l = workTail(log, 16_384); return isResultObj(l[lastWork(l)]); };
/** A session that takes live input now: it reads a pipe that holds no half line, its process runs, and it has not
 *  given its result. */
export const takesInput = (x) => !!(x?.input && !x.inputBroken && x.pid && alive(x.pid) && !exited.has(x.pid) && !gaveResult(x.log));
/** A session that gave its result and whose log stayed quiet: stop it (its process waits for input that never comes).
 *  A message written in during that last turn may sit in the CLI's own queue: then it gets a longer quiet time to
 *  start its next turn. Returns true when it stopped the session. */
export function closeIdle(cfg, x, now = Date.now(), soon = false) {
  if (!x?.input || !x.pid || !alive(x.pid)) return false;
  const lines = workTail(x.log);
  const last = lastWork(lines);
  if (!isResultObj(lines[last])) return false;
  let prev = -1;
  for (let i = last - 1; i >= 0; i--) if (isResultObj(lines[i])) { prev = i; break; }
  const queued = lines.slice(prev + 1, last).some((l) => l.type === 'user' && l.orch === 'live');
  let quiet = 0;
  try { quiet = now - fs.statSync(x.log).mtimeMs; } catch {}
  const wait = queued ? (cfg.liveQueueMs ?? 60_000) : soon ? 0 : (cfg.liveSettleMs ?? 3000);
  if (quiet < wait) return false;
  try { process.kill(x.pid, 'SIGTERM'); } catch {}
  return true;
}

/** What the owner sent an agent that goes into its running session (A2): room messages to it, and messages added to
 *  its product owner request (A5). Each is written once, in the order sent, and marked read so that no other path
 *  (jo room wait, the PostToolUse hook, a resume) gives it again (A3). A message added to a request whose session is
 *  gone goes to the lead as a feature instead (A6). Not while it stands by in jo room wait: that answers at once. */
export function deliverLive(cfg, state, now = Date.now()) {
  let changed = false;
  for (const a of state.agents.filter((x) => x.status === 'running' && x.input)) {
    if (a.writing) { // a long line from an earlier tick: nothing else goes in until it is whole (A3a)
      if (settledLive(state, a, false, now) === 'part') continue;
      changed = true;
    }
    const msgs = liveFor(state, a.id).filter((m) => m.added || !waitingNow.has(a.id));
    if (!msgs.length) continue;
    const live = takesInput(a);
    const prov = entityProvider(a);
    for (const m of msgs) {
      const r = live ? writeInput(a.input, userLine(liveText(m), a.session_id, prov), m.id) : 'gone';
      if (r === 'sent') { delivered(state, a, m, now); changed = true; continue; }
      if (r === 'part') { a.writing = { key: m.id, msg: m.id }; changed = true; break; }
      if (r === 'busy') break; // the pipe is full: the rest go in order at the next tick
      if (m.added) { lead.reroute(state, m, now); changed = true; }
    }
  }
  return changed;
}
/** A message whose whole line is in the session: read, so no other path gives it again (A3). */
function delivered(state, a, m, now) {
  if (m.read?.includes(a.id)) return; // taken by another path while its long line was written
  m.read = [...(m.read ?? []), a.id];
  logLive(a.log, liveText(m), new Date(now).toISOString());
  if (m.added) lead.react(state, m, now);
  event(state, 'room', `${m.id} written into ${a.id}'s session`, { release: a.release });
}
/** Settles a's part-written line (settleWrite). A message not delivered stays unread, so the ended session is resumed
 *  with it (A4); one added to a request goes to the lead (A6). A resume's prompt not delivered is kept for the next run
 *  (a.unsent_prompt) and the session, which cannot start without it, is ended. */
function settledLive(state, a, gone, now = Date.now()) {
  const w = a.writing;
  const r = settleWrite(a, gone);
  if (!r || r === 'part') return r;
  const m = w.msg ? state.chat.find((x) => x.id === w.msg) : null;
  if (r === 'sent') { if (m) delivered(state, a, m, now); return r; }
  event(state, 'room', `${w.msg ?? 'The prompt'} could not be written whole into ${a.id}'s session: not delivered`, { release: a.release });
  if (m?.added) lead.reroute(state, m, now);
  if (w.key === 'prompt') { if (w.prompt != null) a.unsent_prompt = w.prompt; if (!gone && a.pid) killGroup(a.pid, 'SIGTERM'); }
  return r;
}
const files = (m) => (m.attachments?.length ? `\n\nattached: ${m.attachments.join(', ')}` : '');
/** A message as the session gets it: one first line saying who it is from and where to answer, then as written. */
export function liveText(m) {
  if (m.added) return `Message from the owner, added to the request you work on (${m.addedTo ?? 'its chat item'}): it is part of the same request, one summary at the end. Ask them with jo room join if you need to.\n\n${m.text}${files(m)}`;
  return `Message from the owner in the main room (answer with jo room say):\n\n${m.text}${files(m)}`;
}

/** Start a new agent for a job from flow.decide(). */
export function startJob(cfg, state, job) {
  const provider = providerOf(cfg);
  const agent = {
    id: nextId(state, 'agent', 'A'),
    role: job.role,
    job: job.job,
    release: job.release ?? null,
    task: job.task ?? null,
    aspect: job.aspect ?? null,
    chat: job.chat ?? null,
    spawn: job.spawn ?? null,
    status: 'queued',
    provider,
    session_id: provider === 'claude' ? randomUUID() : null,
    token: randomBytes(16).toString('hex'), // the agent's key for `jo`
    pid: null,
    runs: 0,
    resumes: 0,
    started_at: new Date().toISOString(),
    run_started_at: null,
    last_output_at: null,
    ended_at: null,
    cost_usd: 0,
    summary: null,
    question: null,
    next_prompt: null,
  };
  state.agents.push(agent);
  claim(state, job, agent);
  if (job.job === 'plan' && job.release) { // the memory as the release starts: its story shows what each persona learned
    const snap = path.join(cfg.stateDir, 'memory-snap', job.release);
    try { if (!fs.existsSync(snap)) fs.cpSync(cfg.memoryDir, snap, { recursive: true }); } catch {}
  }
  launch(cfg, state, agent, jobPrompt(state, cfg, agent), false);
  event(state, 'agent', `${agent.id} ${agent.role} started (${provider}): ${agent.job}${agent.task ? ` ${agent.task}` : ''}${agent.aspect ? ` (${agent.aspect})` : ''}`, { release: agent.release });
  return agent;
}

/** Bring an agent back in its own session, copying its transcript when the provider changed (claude <-> agy). */
export function resumeAgent(cfg, state, agent) {
  const prompt = agent.next_prompt ?? RESUME.crash(cfg);
  agent.next_prompt = null;
  agent.urgent = false;
  const prevProvider = entityProvider(agent);
  const nextProvider = providerOf(cfg);
  if (prevProvider !== nextProvider) {
    const reuse = agent.pending_handoff && agent.pending_handoff.from === prevProvider && agent.pending_handoff.to === nextProvider && agent.pending_handoff.file && fs.existsSync(agent.pending_handoff.file);
    const h = reuse ? agent.pending_handoff : copyTranscript(cfg, agent, prevProvider, nextProvider);
    agent.pending_handoff = null;
    agent.handoff = { from: h.from, to: h.to, at: h.at, file: h.file, entries: h.entries, bytes: h.bytes };
    agent.provider = nextProvider;
    agent.session_id = nextProvider === 'claude' ? randomUUID() : null;
    launch(cfg, state, agent, `${jobPrompt(state, cfg, agent)}\n\n${handoffPrompt(h)}\n\nLatest news:\n\n${prompt}`, false);
    event(state, 'agent', `${agent.id} ${agent.role} resumed on ${nextProvider} (copied ${h.entries} transcript entries from ${prevProvider}, run ${agent.runs})`, { release: agent.release });
    return;
  }
  agent.pending_handoff = null;
  if (nextProvider === 'agy') agent.session_id = validConversationId(agent.session_id) ?? readConversationId(agent.log);
  const has = (agent.session_id && sessionExists(cfg, agent.session_id, nextProvider)) || (cfg.assumeSessions && (nextProvider === 'claude' || !!agent.session_id));
  // The session file is gone (cleaned up, another machine): a new session on the same job, told what happened.
  if (!has) agent.session_id = nextProvider === 'claude' ? randomUUID() : null;
  launch(cfg, state, agent, has ? prompt : `${jobPrompt(state, cfg, agent)}\n\nYou worked on this job before in a session that is lost; check the state (\`jo show\`, the working tree) before you start. Latest news:\n\n${prompt}`, has);
  event(state, 'agent', `${agent.id} ${agent.role} resumed (run ${agent.runs})`, { release: agent.release });
}

// After every tool call: is there news for this agent that was not written into its session? One file test; `jo` runs
// only when there is. Since 1.3.0 the owner's room messages go in live (above); the hook still brings a form answer or
// the owner ending the talk, and every message to a session started before 1.3.0 (it has no pipe). Each item is taken
// once (lib/room.mjs take), so a message is never given twice.
const HOOKS = JSON.stringify({ hooks: { PostToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: '[ ! -f "$JO_FLAG" ] || jo room hook', timeout: 15 }] }] } });

function launch(cfg, state, agent, prompt, resume) {
  const dir = path.join(cfg.stateDir, 'runs');
  fs.mkdirSync(dir, { recursive: true });
  agent.runs += 1;
  agent.log = path.join(dir, `${agent.id}-${agent.runs}.jsonl`);
  const brief = path.join(dir, `${agent.id}.system.md`);
  const sysText = systemPrompt(cfg, agent);
  fs.writeFileSync(brief, sysText);
  const built = buildLaunch(cfg, {
    systemText: sysText,
    briefFile: brief,
    prompt,
    resume,
    sessionId: agent.session_id,
    model: cfg.model,
    schema: OUTCOME_SCHEMA,
    hooks: HOOKS,
    name: `orch ${cfg.projectId ? `${cfg.projectId} ` : ''}${agent.id} ${agent.role}`,
    streaming: true,
    addDirs: [cfg.memoryDir, cfg.stateDir],
  });
  agent.provider = built.provider;
  const fd = fs.openSync(agent.log, 'a');
  const env = {
    ...process.env,
    JO_URL: url(cfg),
    JO_AGENT: agent.id,
    JO_TOKEN: agent.token,
    JO_FLAG: flagFile(cfg, agent.id),
    JO_STATE_DIR: cfg.stateDir, // `jo story facts` reads the memory snapshots there
    JO_MEMORY_DIR: cfg.memoryDir,
    ...(cfg.projectId ? { JO_PROJECT: cfg.projectId } : {}),
    PATH: `${path.join(ROOT, 'bin')}:${process.env.PATH}`,
    ...cacheEnv(cfg),
  };
  agent.input = inputFile(cfg, agent.id);
  const rw = openInput(agent.input);
  const child = spawnSession(built.bin, built.args, { cwd: cfg.repo, env, detached: true, stdio: [rw, fd, fd] });
  fs.closeSync(fd);
  fs.closeSync(rw); // the session holds its own end; the engine writes through the path
  Object.assign(agent, { writing: null, inputBroken: false, unsent_prompt: null }); // a new pipe
  // A prompt longer than the pipe is written in parts (A3a). A resume's prompt (the news) is kept until whole, so a run
  // that ends first gets it again; a new job's prompt is built again by its next run anyway.
  const stallMs = built.provider === 'agy' ? 60_000 : 30_000;
  if (writeInput(agent.input, userLine(built.prompt, agent.session_id, built.provider), 'prompt', stallMs) === 'part') agent.writing = { key: 'prompt', ...(resume ? { prompt } : {}) };
  child.on('exit', (code, signal) => exited.set(child.pid, { code, signal }));
  child.on('error', () => exited.set(child.pid ?? -1, { code: -1, signal: null }));
  child.unref();
  const startedAt = new Date().toISOString();
  Object.assign(agent, { pid: child.pid ?? null, status: 'running', run_started_at: startedAt, last_output_at: startedAt, stop_reason: null });
}

/** The last result line of a run's log, if the run wrote one (normalized across claude and agy). */
export function readResult(log) {
  if (!log || !fs.existsSync(log)) return null;
  const text = fs.readFileSync(log, 'utf8');
  const lines = text.split('\n');
  let last = null;
  let cancelled = null;
  let workAfterResult = false;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line.trim()) continue;
    const isRes = line.includes('"type":"result"') || line.includes('"event":"result"');
    if (!isRes) {
      // Looking past an agy idle-close "stream input cancelled" result: any real turn activity before it means
      // the session was interrupted mid-turn rather than closed while idle after a completed result.
      if (cancelled && !last && (line.includes('"step_update"') || line.includes('"orch":"live"') || line.includes('"type":"assistant"'))) {
        workAfterResult = true;
      }
      continue;
    }
    let raw; try { raw = JSON.parse(line); } catch { continue; }
    const r = normalizeResult(raw);
    if (!r) continue;
    if (!last) {
      // closeIdle() sends SIGTERM to an idle agy --input-format stream-json session waiting for the next stdin line;
      // agy emits a trailing ERROR result ("stream input cancelled: context canceled") right after the turn's result
      // (2027-01-01, another project A467 E20). Ignore that shutdown artifact when no new turn started after the real result.
      if (r.stream_cancelled && !workAfterResult) { cancelled ??= r; continue; }
      if (cancelled && workAfterResult) return cancelled;
      last = r;
      if (r.structured_output || r.is_error) return r;
      continue;
    }
    // The last turn answered a queued message (another agent's reply) without StructuredOutput: the run's outcome is
    // the latest one it gave (2026-12-26, another project A24: "done", then a one-line reply to A20 with no outcome).
    if (r.structured_output && !r.is_error) return { ...last, structured_output: r.structured_output };
  }
  return last ?? cancelled;
}

const RATE = /usage limit|rate.?limit|hit your (?:weekly |daily |session )?limit|weekly limit|(?<![\w-])429(?![\w-])|overloaded|quota|resource_exhausted|exhausted your capacity|too many requests/i; // 429 alone, not inside a uuid
// The account itself cannot run agents (billing past due, signed out, key refused): every agent fails
// the same way in under a second. Not the agent's fault: wait like a usage limit and tell the owner once.
// The API could not be reached at all (DNS, no route, connection reset): the machine is offline, not the agent.
export const NET = /can't reach the API server|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|getaddrinfo|check your internet|Connection error|dial tcp|network is unreachable|TLS handshake timeout/i;
const ACCOUNT = /can't use your Claude subscription|payment is past due|claude\.ai\/settings\/billing|credit balance is too low|oauth_not_allowed|authentication_error|invalid api key|please run \/login|not logged in|failed to authenticate|claude auth login|login reached its time limit|authentication required|agy login|unauthenticated/i;

/**
 * Check every running agent: finished, timed out, died. Changes the state;
 * returns true when something changed.
 */
// The machine slept (2026-12-21: battery at 1 %, hibernated 22:09-02:04 IST): the wall clock jumped but the monotonic
// clock (mach_absolute_time / CLOCK_MONOTONIC) did not move. Sleep time is nobody's run time: on a jump, every running
// agent's run_started_at moves forward by the sleep and state.engine.woke_at marks when quiet time starts counting again.
const clocks = new WeakMap();
function slept(cfg, state, now, mono) {
  const prev = clocks.get(state);
  clocks.set(state, { now, mono });
  if (!prev) return 0;
  const gap = (now - prev.now) - (mono - prev.mono);
  return gap > (cfg.sleepGapMs ?? 60_000) ? gap : 0;
}

export function poll(cfg, state, now = Date.now(), mono = performance.now()) {
  let changed = false;
  const gap = slept(cfg, state, now, mono);
  if (gap) {
    state.engine.woke_at = new Date(now).toISOString();
    for (const a of state.agents.filter((x) => x.status === 'running' && x.run_started_at)) a.run_started_at = new Date(Date.parse(a.run_started_at) + gap).toISOString();
    event(state, 'engine', `The machine slept ${Math.round(gap / 60_000)} min; run time limits and quiet time skip it`);
    changed = true;
  }
  for (const a of state.agents.filter((x) => x.status === 'running')) {
    try {
      const st = fs.statSync(a.log);
      const t = st.mtime.toISOString();
      if (t !== a.last_output_at) { a.last_output_at = t; changed = true; }
    } catch {}
    if (entityProvider(a) === 'agy' && !validConversationId(a.session_id)) {
      const cid = readConversationId(a.log);
      if (a.session_id !== cid) { a.session_id = cid; changed = true; }
    }
    const up = alive(a.pid) && !exited.has(a.pid);
    // It gave its result and waits for input: ended once its log is quiet, at once when news waits for its resume.
    if (up && closeIdle(cfg, a, now, hasNews(state, a.id) || liveFor(state, a.id).length > 0)) continue;
    if (up) {
      if (now - Date.parse(a.run_started_at) > cfg.runTimeoutMin * 60_000) {
        const pid = a.pid; // not a.pid in the timer: by then it is the resumed run's pid, and that run would be killed
        killGroup(pid, 'SIGTERM');
        if (a.writing) settledLive(state, a, true, now); // a line still written at the limit: not delivered (A3a)
        setTimeout(() => alive(pid) && killGroup(pid, 'SIGKILL'), cfg.killGraceMs ?? 10_000).unref();
        a.stop_reason = 'timeout';
        a.pid = null;
        // Still writing at the limit = long work (a 2 h idle test, a big build), not a hang: resume without using up
        // a resume, up to maxWorkedTimeouts runs (2026-12-21: A236, QAQC perf, failed after 4 x 2 h of real progress).
        const quiet = now - Math.max(Date.parse(a.last_output_at ?? a.run_started_at), Date.parse(state.engine.woke_at ?? 0) || 0) > (cfg.workingQuietMin ?? 15) * 60_000;
        if (!quiet && (a.worked_timeouts ?? 0) < (cfg.maxWorkedTimeouts ?? 6)) {
          a.worked_timeouts = (a.worked_timeouts ?? 0) + 1;
          a.status = 'resume';
          a.next_prompt = carry(a, RESUME.timeout(cfg));
          event(state, 'agent', `${a.id} at the time limit while still working; resuming (long run ${a.worked_timeouts}/${cfg.maxWorkedTimeouts ?? 6})`, { release: a.release });
        } else retry(cfg, state, a, 'timeout', RESUME.timeout(cfg));
        changed = true;
      }
      continue;
    }
    exited.delete(a.pid);
    changed = true;
    if (a.writing) settledLive(state, a, true, now); // ended in the middle of a long line: not delivered (A3a)
    const result = readResult(a.log);
    if (entityProvider(a) === 'agy') {
      const cid = validConversationId(result?.conversation_id) ?? readConversationId(a.log);
      if (cid) a.session_id = cid;
      else if (a.session_id && !validConversationId(a.session_id)) a.session_id = null;
    }
    if (result?.total_cost_usd != null) a.cost_usd = result.total_cost_usd; // cumulative per session
    a.pid = null;
    a.ended_at = new Date().toISOString();
    const outcome = result?.structured_output;
    if (outcome && !result.is_error) {
      a.resumes = 0;
      a.worked_timeouts = 0;
      finish(state, a, outcome, cfg);
      continue;
    }
    const text = `${result?.result ?? ''} ${tail(a.log)}`;
    if (ACCOUNT.test(text)) {
      const until = new Date(now + cfg.rateLimitWaitMin * 60_000).toISOString();
      state.engine.rate_limited_until = until;
      a.status = 'resume';
      a.next_prompt = carry(a, RESUME.rate());
      const label = entityProvider(a) === 'agy' ? 'Antigravity' : 'Claude';
      const why = String(result?.result ?? `the ${label} account refused the run`).slice(0, 300);
      event(state, 'engine', `${label} account refused ${a.id}; nothing starts until ${until.slice(11, 16)} UTC: ${why}`);
      escalate(state, 'account', `The ${label} account cannot run agents (needs the owner): ${why}`, { release: a.release, agent: a.id });
      continue;
    }
    // No network (2026-12-26: DNS gone, every run ended in seconds with ENOTFOUND, 8 agents of another project and 9 orch agents used
    // up their resumes and failed): nobody's work. Wait a short while and resume without using up a resume.
    if (NET.test(String(result?.result ?? ''))) { // the result only: the tail holds the agent's own tool output
      const until = new Date(now + (cfg.netWaitMin ?? 3) * 60_000).toISOString();
      if (!state.engine.rate_limited_until || state.engine.rate_limited_until < until) state.engine.rate_limited_until = until;
      a.status = 'resume';
      a.next_prompt = carry(a, RESUME.offline());
      event(state, 'engine', `No network for ${a.id}; nothing starts until ${until.slice(11, 16)} UTC`);
      continue;
    }
    if (RATE.test(text)) {
      const until = new Date(now + cfg.rateLimitWaitMin * 60_000).toISOString();
      state.engine.rate_limited_until = until;
      a.status = 'resume';
      a.next_prompt = carry(a, RESUME.rate());
      event(state, 'engine', `Usage limit hit by ${a.id}; nothing starts until ${until.slice(11, 16)} UTC`);
      continue;
    }
    retry(cfg, state, a, 'crashed', RESUME.crash());
  }
  return changed;
}

/** The prompt a run never got whole (A3a) goes first in its next one. */
const carry = (a, prompt) => { const p = a.unsent_prompt; a.unsent_prompt = null; return p ? `${p}\n\n${prompt}` : prompt; };

function retry(cfg, state, a, why, prompt) {
  prompt = carry(a, prompt);
  a.resumes = (a.resumes ?? 0) + 1;
  if (a.resumes > cfg.maxResumes) {
    a.status = 'failed';
    a.summary = `${why} ${a.resumes - 1} times in a row`;
    escalate(state, `agent:${a.id}`, `${a.id} (${a.role} ${a.job}${a.task ? ` ${a.task}` : ''}) ${why} ${a.resumes - 1} times in a row`, { release: a.release, agent: a.id });
    return;
  }
  a.status = 'resume';
  a.next_prompt = prompt;
  event(state, 'agent', `${a.id} ${why}; resuming (${a.resumes}/${cfg.maxResumes})`, { release: a.release });
}

function tail(log) {
  try {
    const buf = fs.readFileSync(log, 'utf8');
    return buf.slice(-4000);
  } catch { return ''; }
}

/** Engine start: agents marked running whose process is gone get resumed. */
export function adopt(cfg, state) {
  for (const a of state.agents.filter((x) => x.status === 'running')) {
    if (entityProvider(a) === 'agy' && !validConversationId(a.session_id)) {
      a.session_id = readConversationId(a.log);
    }
    if (alive(a.pid)) continue; // still working: poll() watches it; a line it was given in parts counts as not delivered
    if (a.writing) settledLive(state, a, true);
    const result = readResult(a.log);
    if (entityProvider(a) === 'agy') {
      const cid = validConversationId(result?.conversation_id);
      if (cid) a.session_id = cid;
      else if (a.session_id && !validConversationId(a.session_id)) a.session_id = null;
    }
    if (result?.structured_output && !result.is_error) { a.pid = null; finish(state, a, result.structured_output, cfg); continue; }
    a.status = 'resume';
    a.next_prompt = carry(a, RESUME.restart());
    a.pid = null;
  }
}

export function stopAll(state) {
  for (const a of state.agents.filter((x) => x.status === 'running' && x.pid)) killGroup(a.pid, 'SIGTERM');
}

/** Ends one run the way the time limit does (poll): its process group gets SIGTERM, then SIGKILL after the grace if it
 *  still lives. For an agent of a dropped release (1.4.0 D3); the caller marks it stopped, so poll, adopt and decide
 *  never look at it again. */
export function endRun(pid, graceMs = 10_000) {
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid || !alive(pid)) return false;
  killGroup(pid, 'SIGTERM');
  setTimeout(() => alive(pid) && killGroup(pid, 'SIGKILL'), graceMs).unref();
  return true;
}
