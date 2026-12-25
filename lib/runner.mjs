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
//   engine restart     a live agent is adopted; a dead one is resumed
// After cfg.maxResumes failures in a row the agent fails and the main orch is woken.
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT, url } from './config.mjs';
import { escalate, claim, finish } from './flow.mjs';
import { jobPrompt, RESUME, systemPrompt } from './prompts.mjs';
import { flagFile } from './room.mjs';
import { event, nextId } from './store.mjs';

/** Shared build caches : one sccache for every clone's cargo builds, gradle's build cache on. */
export function cacheEnv(cfg, which = whichBin) {
  if (!cfg.buildCache) return {};
  const env = { GRADLE_OPTS: [process.env.GRADLE_OPTS, '-Dorg.gradle.caching=true', '-Dorg.gradle.parallel=true'].filter(Boolean).join(' ') };
  const sc = which('sccache');
  if (sc) Object.assign(env, { RUSTC_WRAPPER: sc, SCCACHE_DIR: path.join(os.homedir(), '.cache', 'orch-sccache'), SCCACHE_CACHE_SIZE: '40G', CARGO_INCREMENTAL: '0' });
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
// owner's own `curl ... &` or `nice jo ...` stays below the line (nice tops out at 19, so the line does too).
// lib/server.mjs originOf reads both; this set keeps the sessions whose pid the state does not hold (the main orch, a
// run being replaced); lib/engine.mjs drops dead ones.
export const SESSION_NICE = 11;
/** The nice from which a process is an agent's, for an engine at engineNice; null when no step is left (engine at 19). */
export const agentNice = (engineNice) => { const line = Math.min(engineNice + SESSION_NICE, 19); return line > engineNice ? line : null; };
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
  if (!viaNice && child.pid) { try { os.setPriority(child.pid, agentNice(os.getPriority()) ?? 19); } catch {} }
  return markSession(child);
}

const sessionFile = (cfg, id) => path.join(os.homedir(), '.claude/projects', cfg.repo.replace(/[^A-Za-z0-9]/g, '-'), `${id}.jsonl`);

/** Start a new agent for a job from flow.decide(). */
export function startJob(cfg, state, job) {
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
    session_id: randomUUID(),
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
  event(state, 'agent', `${agent.id} ${agent.role} started: ${agent.job}${agent.task ? ` ${agent.task}` : ''}${agent.aspect ? ` (${agent.aspect})` : ''}`, { release: agent.release });
  return agent;
}

/** Bring an agent back in its own session. */
export function resumeAgent(cfg, state, agent) {
  const prompt = agent.next_prompt ?? RESUME.crash(cfg);
  agent.next_prompt = null;
  agent.urgent = false;
  const has = fs.existsSync(sessionFile(cfg, agent.session_id)) || cfg.assumeSessions;
  // The session file is gone (cleaned up, another machine): a new session on the same job, told what happened.
  if (!has) agent.session_id = randomUUID();
  launch(cfg, state, agent, has ? prompt : `${jobPrompt(state, cfg, agent)}\n\nYou worked on this job before in a session that is lost; check the state (\`jo show\`, the working tree) before you start. Latest news:\n\n${prompt}`, has);
  event(state, 'agent', `${agent.id} ${agent.role} resumed (run ${agent.runs})`, { release: agent.release });
}

// After every tool call: did the owner write to this agent in the main room? One file test; `jo` runs only when they did.
const HOOKS = JSON.stringify({ hooks: { PostToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: '[ ! -f "$JO_FLAG" ] || jo room hook', timeout: 15 }] }] } });

function launch(cfg, state, agent, prompt, resume) {
  const dir = path.join(cfg.stateDir, 'runs');
  fs.mkdirSync(dir, { recursive: true });
  agent.runs += 1;
  agent.log = path.join(dir, `${agent.id}-${agent.runs}.jsonl`);
  const brief = path.join(dir, `${agent.id}.system.md`);
  fs.writeFileSync(brief, systemPrompt(cfg, agent));
  const args = [
    '-p', prompt,
    '--output-format', 'stream-json', '--verbose',
    '--json-schema', JSON.stringify(OUTCOME_SCHEMA),
    '--permission-mode', cfg.permissionMode,
    '--append-system-prompt-file', brief,
    '--settings', HOOKS,
    '--name', `orch ${cfg.projectId ? `${cfg.projectId} ` : ''}${agent.id} ${agent.role}`,
    ...(resume ? ['--resume', agent.session_id] : ['--session-id', agent.session_id]),
    ...(cfg.model ? ['--model', cfg.model] : []),
  ];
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
  const child = spawnSession(cfg.claudeBin, args, { cwd: cfg.repo, env, detached: true, stdio: ['ignore', fd, fd] });
  fs.closeSync(fd);
  child.on('exit', (code, signal) => exited.set(child.pid, { code, signal }));
  child.on('error', () => exited.set(child.pid ?? -1, { code: -1, signal: null }));
  child.unref();
  Object.assign(agent, { pid: child.pid ?? null, status: 'running', run_started_at: new Date().toISOString(), stop_reason: null });
}

/** The last result line of a run's log, if the run wrote one. */
export function readResult(log) {
  if (!log || !fs.existsSync(log)) return null;
  const text = fs.readFileSync(log, 'utf8');
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"type":"result"')) continue;
    try { return JSON.parse(lines[i]); } catch {}
  }
  return null;
}

const RATE = /usage limit|rate.?limit|(?<![\w-])429(?![\w-])|overloaded|quota/i; // 429 alone, not inside a uuid
// The account itself cannot run Claude (billing past due, signed out, key refused): every agent fails
// the same way in under a second. Not the agent's fault: wait like a usage limit and tell the owner once.
const ACCOUNT = /can't use your Claude subscription|payment is past due|claude\.ai\/settings\/billing|credit balance is too low|oauth_not_allowed|authentication_error|invalid api key|please run \/login|not logged in|failed to authenticate|claude auth login|login reached its time limit/i;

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
    const up = alive(a.pid) && !exited.has(a.pid);
    if (up) {
      if (now - Date.parse(a.run_started_at) > cfg.runTimeoutMin * 60_000) {
        const pid = a.pid; // not a.pid in the timer: by then it is the resumed run's pid, and that run would be killed
        killGroup(pid, 'SIGTERM');
        setTimeout(() => alive(pid) && killGroup(pid, 'SIGKILL'), cfg.killGraceMs ?? 10_000).unref();
        a.stop_reason = 'timeout';
        a.pid = null;
        // Still writing at the limit = long work (a 2 h idle test, a big build), not a hang: resume without using up
        // a resume, up to maxWorkedTimeouts runs (2026-12-21: A236, QAQC perf, failed after 4 x 2 h of real progress).
        const quiet = now - Math.max(Date.parse(a.last_output_at ?? a.run_started_at), Date.parse(state.engine.woke_at ?? 0) || 0) > (cfg.workingQuietMin ?? 15) * 60_000;
        if (!quiet && (a.worked_timeouts ?? 0) < (cfg.maxWorkedTimeouts ?? 6)) {
          a.worked_timeouts = (a.worked_timeouts ?? 0) + 1;
          a.status = 'resume';
          a.next_prompt = RESUME.timeout(cfg);
          event(state, 'agent', `${a.id} at the time limit while still working; resuming (long run ${a.worked_timeouts}/${cfg.maxWorkedTimeouts ?? 6})`, { release: a.release });
        } else retry(cfg, state, a, 'timeout', RESUME.timeout(cfg));
        changed = true;
      }
      continue;
    }
    exited.delete(a.pid);
    changed = true;
    const result = readResult(a.log);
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
      a.next_prompt = RESUME.rate();
      const why = String(result?.result ?? 'the Claude account refused the run').slice(0, 300);
      event(state, 'engine', `Claude account refused ${a.id}; nothing starts until ${until.slice(11, 16)} UTC: ${why}`);
      escalate(state, 'account', `The Claude account cannot run agents (needs the owner): ${why}`, { release: a.release, agent: a.id });
      continue;
    }
    if (RATE.test(text)) {
      const until = new Date(now + cfg.rateLimitWaitMin * 60_000).toISOString();
      state.engine.rate_limited_until = until;
      a.status = 'resume';
      a.next_prompt = RESUME.rate();
      event(state, 'engine', `Usage limit hit by ${a.id}; nothing starts until ${until.slice(11, 16)} UTC`);
      continue;
    }
    retry(cfg, state, a, 'crashed', RESUME.crash());
  }
  return changed;
}

function retry(cfg, state, a, why, prompt) {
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
    if (alive(a.pid)) continue; // still working: poll() watches it
    const result = readResult(a.log);
    if (result?.structured_output && !result.is_error) { a.pid = null; finish(state, a, result.structured_output, cfg); continue; }
    a.status = 'resume';
    a.next_prompt = RESUME.restart();
    a.pid = null;
  }
}

export function stopAll(state) {
  for (const a of state.agents.filter((x) => x.status === 'running' && x.pid)) killGroup(a.pid, 'SIGTERM');
}
