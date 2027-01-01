// The watchdog. launchd runs `jo doctor --fix` every 2 minutes, over the engine and every enabled project:
//
//   ORCH_HOME/down present               -> intentionally down; do nothing (--fix clears strikes)
//   engine PID missing or dead           -> restart immediately on run 1 (agents are adopted)
//   engine PID alive, HTTP 200 (3 tries) -> healthy; reset strikes to 0
//   alive, HTTP fails, heartbeat < 180 s -> slow under load; do not restart, reset strikes to 0
//   alive, HTTP fails, heartbeat stale   -> persist strike in ORCH_HOME/doctor-strikes.json; restart at
//                                           3 consecutive strikes (6 while an owner test runs)
//   an open escalation, or an engine error that stays
//                                        -> wake the main orch: a Claude Code session
//                                           with roles/main.md that finds and fixes the cause,
//                                           then closes the escalation (jo escalation close)
//   the main orch itself over its time   -> stop it; the next doctor run wakes a fresh one
import { spawn, execFileSync } from 'node:child_process';
import { X509Certificate, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT, fill, url } from './config.mjs';
import { awaiting, talkOf } from './room.mjs';
import { alive, spawnSession } from './runner.mjs';
import { buildLaunch } from './provider.mjs';

const read = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

const STRIKE_WINDOW_MS = 15 * 60_000;
const STATUS_FRESH_MS = 15 * 60_000;
const ENDED_OT = new Set(['passed', 'failed', 'timed-out', 'stopped']);
const OT_ID = /^OT\d+$/;
const OT_PIDS = /^\.(OT\d+)\.pids$/;

function envNum(env, name, def, lo, hi, int = false) {
  const raw = env?.[name];
  if (raw == null || String(raw).trim() === '') return def;
  const n = Number(String(raw).trim());
  if (!Number.isFinite(n) || n < lo || n > hi) return def;
  if (int && !Number.isInteger(n)) return def;
  return n;
}

/** Tests-only doctor timing and strike knobs (1.11.0 D3); out-of-range or non-numeric values fall back to default. */
export function doctorKnobs(env = process.env) {
  return {
    probeMs: envNum(env, 'JO_DOCTOR_PROBE_MS', 10_000, 200, 60_000),
    retryMs: envNum(env, 'JO_DOCTOR_RETRY_MS', 5000, 0, 30_000),
    heartbeatMs: envNum(env, 'JO_DOCTOR_HEARTBEAT_MS', 180_000, 1000, 1_800_000),
    strikes: envNum(env, 'JO_DOCTOR_STRIKES', 3, 1, 10, true),
  };
}

/** True when pid exists: kill(pid, 0) succeeds or returns EPERM; false on ESRCH or invalid pid. */
export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (e) { return e?.code === 'EPERM'; }
}

function runningOtIn(list) {
  if (!Array.isArray(list)) return null;
  for (const item of list) {
    if (typeof item === 'string' && OT_ID.test(item)) return item;
    if (item && item.state === 'running' && typeof item.id === 'string' && OT_ID.test(item.id)) return item.id;
  }
  return null;
}

/** Active owner-test id from disk without HTTP (1.11.0 D4), backward-compatible with 1.10.x state/status shapes. */
export function detectActiveOwnerTest(home, nowMs = Date.now()) {
  if (!home) return null;
  const st = read(path.join(home, 'status.json'));
  if (st && typeof st.written === 'string') {
    const writtenAt = Date.parse(st.written);
    if (Number.isFinite(writtenAt) && nowMs - writtenAt <= STATUS_FRESH_MS && writtenAt - nowMs <= 60_000) {
      const top = runningOtIn(st.activeOwnerTests) ?? runningOtIn(st.ownerTests);
      if (top) return top;
      for (const p of Array.isArray(st.projects) ? st.projects : []) {
        if (typeof p?.activeOwnerTest === 'string' && OT_ID.test(p.activeOwnerTest)) return p.activeOwnerTest;
        const hit = runningOtIn(p?.activeOwnerTests) ?? runningOtIn(p?.ownerTests);
        if (hit) return hit;
      }
    }
  }
  const homeState = read(path.join(home, 'home', 'state.json'));
  const homeOt = runningOtIn(homeState?.ownerTests);
  if (homeOt) return homeOt;

  const endedByProj = new Map();
  const queuedByProj = new Map();
  const projectsRoot = path.join(home, 'projects');
  let projDirs = [];
  try { projDirs = fs.readdirSync(projectsRoot); } catch {}
  for (const proj of projDirs) {
    const pState = read(path.join(projectsRoot, proj, 'state', 'state.json'));
    const list = Array.isArray(pState?.ownerTests) ? pState.ownerTests : [];
    const ended = new Set();
    const queued = new Set();
    for (const rec of list) {
      if (!rec || typeof rec.id !== 'string' || !OT_ID.test(rec.id)) continue;
      if (rec.state === 'running') return rec.id;
      if (ENDED_OT.has(rec.state)) ended.add(rec.id);
      else if (rec.state === 'queued') queued.add(rec.id);
    }
    endedByProj.set(proj, ended);
    queuedByProj.set(proj, queued);
  }

  const otRoot = path.join(home, 'owner-tests');
  let otProjects = [];
  try { otProjects = fs.readdirSync(otRoot); } catch {}
  for (const proj of otProjects) {
    const projDir = path.join(otRoot, proj);
    let entries = [];
    try { entries = fs.readdirSync(projDir); } catch { continue; }
    const ended = endedByProj.get(proj) ?? new Set();
    const queued = queuedByProj.get(proj) ?? new Set();
    // Active .<OTn>.pids marker (written while the run process is live).
    for (const name of entries) {
      const m = OT_PIDS.exec(name);
      if (!m) continue;
      const id = m[1];
      if (!ended.has(id) && !fs.existsSync(path.join(projDir, id, 'result.json'))) return id;
    }
    // Active <OTn>/ run folder without result.json.
    for (const name of entries) {
      if (!OT_ID.test(name) || ended.has(name) || queued.has(name)) continue;
      try {
        const stat = fs.lstatSync(path.join(projDir, name));
        if (stat.isDirectory() && !fs.existsSync(path.join(projDir, name, 'result.json'))) return name;
      } catch {}
    }
  }
  return null;
}

function writeStrikes(home, rec) {
  const file = path.join(home, 'doctor-strikes.json');
  const tmp = path.join(home, `.doctor-strikes.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(rec, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, file);
    return { ok: true };
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch {}
    return { ok: false, error: e };
  }
}

function clearStrikes(home, pid, reason, nowMs, say) {
  const file = path.join(home, 'doctor-strikes.json');
  if (!fs.existsSync(file)) return { ok: true };
  const prev = read(file);
  if (prev && prev.strikes === 0 && prev.pid === pid) return { ok: true };
  const w = writeStrikes(home, { pid, strikes: 0, at: new Date(nowMs).toISOString(), reason });
  if (!w.ok) say(`doctor: cannot clear doctor-strikes.json (${w.error?.code ?? w.error?.message}).`);
  return w;
}

function currentStrikesFor(prev, pid, nowMs) {
  if (!prev || prev.pid !== pid || !Number.isInteger(prev.strikes) || prev.strikes <= 0) return 0;
  const t = Date.parse(prev.at);
  if (!Number.isFinite(t) || nowMs - t > STRIKE_WINDOW_MS || t - nowMs > 60_000) return 0;
  return prev.strikes;
}

async function restartEngine(global, { pid, up, isAlive = isPidAlive, sleep = delay }) {
  const pidFile = path.join(global.home, 'engine.pid');
  if (up && pid > 0) {
    // Graceful SIGTERM first so a merely slow engine can save state and stop owner tests cleanly; SIGKILL after 3 s.
    try { process.kill(pid, 'SIGTERM'); } catch {}
    const deadline = Date.now() + 3000;
    while (isAlive(pid) && Date.now() < deadline) await sleep(100);
    if (isAlive(pid)) { try { process.kill(pid, 'SIGKILL'); } catch {} }
    try { fs.rmSync(pidFile, { force: true }); } catch {}
  }
  if (!launchdHas(ENGINE_LABEL)) {
    const out = fs.openSync(path.join(global.home, 'engine.out'), 'a');
    try {
      spawn(process.execPath, [path.join(ROOT, 'lib/engine.mjs')], { cwd: ROOT, detached: true, stdio: ['ignore', out, out] }).unref();
    } finally {
      try { fs.closeSync(out); } catch {}
    }
  } // else launchd brings it back by itself (KeepAlive)
}

const WAIT_MIN = 30;
export function standing(state, now = Date.now()) {
  if (!state || state.engine.paused || state.engine.stopped || Date.parse(state.engine.rate_limited_until ?? 0) > now) return [];
  const min = (t) => Math.round((now - Date.parse(t)) / 60000);
  const asks = state.questions.filter((q) => q.status === 'open');
  const out = [];
  // A wait on remarks that a running agent of the role they went to is working on is the team at work, not a fault
  // (2026-12-20: A211 waited 33 min on M612/M613 while A213, developer remarks, built them).
  const worked = (a) => {
    const r = a.release && state.releases.find((x) => x.id === a.release);
    const open = (a.waiting_on ?? []).map((id) => r?.thread.find((m) => m.id === id)).filter((m) => m && m.status === 'open');
    return open.length > 0 && open.every((m) => state.agents.some((x) => x.status === 'running' && x.release === a.release && x.role === m.to));
  };
  for (const a of state.agents.filter((x) => x.status === 'waiting' && !asks.some((q) => q.id === x.question) && !(x.talk && talkOf(state, x.id)))) {
    if (min(a.ended_at) > WAIT_MIN && !worked(a)) out.push({ kind: 'stuck', text: `${a.id} (${a.role} ${a.job}) has waited ${min(a.ended_at)} min on ${a.question ?? a.waiting_on?.join(', ') ?? 'nothing'}, which is not a question to the owner.` });
  }
  const open = state.releases.find((r) => ['planning', 'tasking', 'build', 'qaqc', 'knowledge'].includes(r.stage));
  if (open && !asks.length && !awaiting(state).length && !state.agents.some((a) => a.status === 'running')) {
    const last = Math.max(Date.parse(state.engine.started_at ?? 0), Date.parse(state.engine.woke_at ?? 0) || 0, ...state.agents.map((a) => Math.max(...[a.ended_at, a.last_output_at, a.run_started_at, a.started_at].map((t) => Date.parse(t ?? 0) || 0))));
    if (now - last > WAIT_MIN * 60000) out.push({ kind: 'stuck', text: `No agent has worked on ${open.id} (${open.stage}) for ${Math.round((now - last) / 60000)} min and the owner has no open question.` });
  }
  return out;
}

/** Parse a non-empty timestamp string into positive epoch ms, or 0 for absent/non-string/numeric/invalid values. */
function parseTimestamp(v) {
  if (typeof v !== 'string') return 0;
  const s = v.trim();
  if (!s || /^[+-]?\d+(?:\.\d+)?$/.test(s)) return 0;
  const ms = Date.parse(s);
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

/** What is wrong inside one project's release engine (the engine process itself is checked by doctorAll). */
export function projectProblems(cfg, state, now = Date.now()) {
  const problems = [];
  if (state?.engine?.error) problems.push({ kind: 'engine-error', text: `The engine loop fails: ${state.engine.error.split('\n')[0]}` });
  for (const e of (state?.escalations ?? []).filter((x) => x.status === 'open')) problems.push({ kind: 'escalation', text: `${e.id}: ${e.text}` });
  // An agent running but silent for an hour is stuck even before its time is up.
  // Include run_started_at: right after a resumed run launches, last_output_at can still hold the prior run's time
  // until the new run writes and poll() runs (2027-01-01: A637/A639 resumed after a 4 h pause, doctor saw 241 min).
  // Use parseTimestamp so null/absent/empty/numeric values (e.g. 0 or "0") evaluate to 0 instead of Date.parse(0) -> year 2000.
  const wokeAt = parseTimestamp(state?.engine?.woke_at);
  for (const a of (state?.agents ?? []).filter((x) => x.status === 'running')) {
    const activity = Math.max(parseTimestamp(a.last_output_at), parseTimestamp(a.run_started_at));
    const quietFor = activity ? (now - Math.max(activity, wokeAt)) / 60000 : 0; // not the machine's sleep or a prior run
    if (quietFor > 60) problems.push({ kind: 'silent-agent', text: `${a.id} (${a.role} ${a.job}) has written nothing for ${Math.round(quietFor)} min.` });
  }
  // Waiting is normal only for the owner. A wait on the team that lasts, or a release nobody works on while the owner
  // has nothing to answer, is a fault of the engine: without this the doctor says "All good" to a release that stands still.
  for (const p of standing(state, now)) problems.push(p);
  return problems;
}

/**
 * The whole engine: load-aware priority order (1.11.0 D1-D4), then every enabled project. --fix restarts the engine
 * when dead or after consecutive wedged strikes, and wakes a project's main orch for what the engine cannot fix itself.
 */
export async function doctor(global, { fix = false, quiet = false, env = process.env, now = Date.now, sleep = delay, fetch: doFetch = globalThis.fetch, isAlive = isPidAlive, restart = null, say: sayFn = null } = {}) {
  const { listProjects } = await import('./projects.mjs');
  const { projectCfg } = await import('./config.mjs');
  const say = sayFn ?? ((m) => { if (!quiet) console.log(m); });
  const knobs = doctorKnobs(env);

  // Order 1: ORCH_HOME/down exists -> intentionally down; do nothing (--fix clears strikes to 0).
  if (fs.existsSync(path.join(global.home, 'down'))) {
    say('Engine is intentionally down (down file present).');
    if (fix) clearStrikes(global.home, 0, 'down', now(), say);
    else process.exitCode = 0;
    return [];
  }

  const scanProjects = () => {
    const per = [];
    const projProblems = [];
    for (const p of listProjects(global.home).filter((x) => x.enabled && !x.archived)) {
      const cfg = projectCfg(global, p);
      const list = projectProblems(cfg, read(path.join(cfg.stateDir, 'state.json')));
      for (const x of list) projProblems.push({ ...x, text: `[${p.id}] ${x.text}` });
      per.push([cfg, list]);
    }
    return { per, projProblems };
  };
  const wakeProjects = (per) => {
    for (const [cfg, list] of per) {
      const wake = list.filter((p) => ['escalation', 'engine-error', 'silent-agent', 'stuck'].includes(p.kind));
      if (wake.length) wakeMain(cfg, wake, say);
    }
  };
  const doRestart = async (info) => {
    if (restart) await restart(info);
    else await restartEngine(global, { pid: info.pid, up: info.up, isAlive, sleep });
  };

  const pidFile = path.join(global.home, 'engine.pid');
  const rawPid = (() => { try { return fs.readFileSync(pidFile, 'utf8').trim(); } catch { return ''; } })();
  const pid = /^\d+$/.test(rawPid) ? Number(rawPid) : 0;
  const up = isAlive(pid);

  // Order 2: No engine.pid or PID not alive -> restart immediately on run 1 (even if an owner test is recorded).
  if (!up) {
    const { per, projProblems } = scanProjects();
    const problems = [{ kind: 'engine-down', text: 'The engine is not running.' }, ...projProblems];
    say(problems.map((p) => `- ${p.text}`).join('\n'));
    if (!fix) { process.exitCode = 1; return problems; }
    renewTailscaleCert(global, say);
    await doRestart({ pid, up: false, reason: 'engine-down' });
    clearStrikes(global.home, 0, 'restarted', now(), say);
    say('engine restarted');
    wakeProjects(per);
    return problems;
  }

  // Order 3: PID alive & HTTP GET /api/state returns 200 within up to 3 attempts -> healthy; reset strikes to 0.
  let httpOk = false;
  let lastHttpErr = '';
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const r = await doFetch(`http://127.0.0.1:${global.port}/api/state`, { signal: AbortSignal.timeout(knobs.probeMs) });
      if (r && r.status === 200) { httpOk = true; break; }
      lastHttpErr = `HTTP ${r?.status ?? 'error'}`;
    } catch (e) {
      lastHttpErr = e?.name === 'TimeoutError' || e?.name === 'AbortError' ? `timeout after ${knobs.probeMs} ms` : (e?.message ?? String(e));
    }
    if (attempt < 3 && knobs.retryMs > 0) await sleep(knobs.retryMs);
  }

  if (httpOk) {
    const { per, projProblems } = scanProjects();
    say(projProblems.length ? projProblems.map((p) => `- ${p.text}`).join('\n') : 'All good: the engine is up and nothing is open.');
    if (!fix) { process.exitCode = projProblems.length ? 1 : 0; return projProblems; }
    renewTailscaleCert(global, say);
    clearStrikes(global.home, pid, 'healthy', now(), say);
    wakeProjects(per);
    return projProblems;
  }

  // Order 4: PID alive, all 3 HTTP attempts failed, AND heartbeat_at < heartbeatMs -> slow under load; no restart.
  const nowMs = now();
  const beatAt = read(path.join(global.home, 'home', 'state.json'))?.engine?.heartbeat_at;
  const beatMs = beatAt ? nowMs - Date.parse(beatAt) : Infinity;
  if (Number.isFinite(beatMs) && beatMs < knobs.heartbeatMs) {
    const ageSec = Math.max(0, Math.round(beatMs / 1000));
    const line = `doctor: engine pid ${pid} is alive and ticking (heartbeat ${ageSec}s ago), page slow under load; not restarting.`;
    const { per, projProblems } = scanProjects();
    const problems = [{ kind: 'engine-slow', text: line }, ...projProblems];
    if (!fix) {
      say(problems.map((p) => `- ${p.text}`).join('\n'));
      process.exitCode = 1;
      return problems;
    }
    renewTailscaleCert(global, say);
    clearStrikes(global.home, pid, 'ticking', nowMs, say);
    say(line);
    if (projProblems.length) say(projProblems.map((p) => `- ${p.text}`).join('\n'));
    wakeProjects(per);
    return problems;
  }

  // Order 5 & 6: PID alive, all 3 HTTP attempts failed, heartbeat stale (>= heartbeatMs or unreadable).
  const activeOt = detectActiveOwnerTest(global.home, nowMs);
  const limit = activeOt ? knobs.strikes * 2 : knobs.strikes;
  const cur = currentStrikesFor(read(path.join(global.home, 'doctor-strikes.json')), pid, nowMs);
  const { per, projProblems } = scanProjects();

  if (!fix) {
    const msg = activeOt
      ? `doctor: engine pid ${pid} slow during active owner test ${activeOt} (current strikes: ${cur} of ${limit}); page failed (${lastHttpErr}).`
      : `doctor: engine pid ${pid} unresponsive (current strikes: ${cur} of ${limit}); page failed (${lastHttpErr}).`;
    const problems = [{ kind: 'server', text: msg }, ...projProblems];
    say(problems.map((p) => `- ${p.text}`).join('\n'));
    process.exitCode = 1;
    return problems;
  }

  renewTailscaleCert(global, say);
  const next = cur + 1;
  const reason = activeOt ? `owner-test:${activeOt}` : 'unresponsive';
  const wrote = writeStrikes(global.home, { pid, strikes: next, at: new Date(nowMs).toISOString(), reason });
  let engineProblem;
  if (!wrote.ok) {
    const warn = `doctor: cannot write doctor-strikes.json (${wrote.error?.code ?? wrote.error?.message}); skipping restart of alive engine pid ${pid}.`;
    engineProblem = { kind: 'server', text: warn };
    say(warn);
  } else if (next < limit) {
    const line = activeOt
      ? `doctor: engine pid ${pid} slow during active owner test ${activeOt} (strike ${next} of ${limit}); skipping restart.`
      : `doctor: engine pid ${pid} unresponsive (strike ${next} of ${limit}); waiting before restart.`;
    engineProblem = { kind: 'server', text: line };
    say(line);
  } else {
    engineProblem = { kind: 'server', text: `The page does not answer (${lastHttpErr}).` };
    await doRestart({ pid, up: true, reason, strikes: next, limit, activeOwnerTest: activeOt });
    clearStrikes(global.home, 0, 'restarted', nowMs, say);
    say('engine restarted');
  }
  const problems = [engineProblem, ...projProblems];
  if (projProblems.length) say(projProblems.map((p) => `- ${p.text}`).join('\n'));
  wakeProjects(per);
  return problems;
}

export function wakeMain(cfg, problems, say = console.log) {
  const file = path.join(cfg.stateDir, 'main.json');
  const prev = read(file);
  if (prev && alive(prev.pid)) {
    if (Date.now() - Date.parse(prev.started_at) < cfg.runTimeoutMin * 60_000) { say(`main orch already working (pid ${prev.pid})`); return prev; }
    try { process.kill(-prev.pid, 'SIGTERM'); } catch {}
  }
  const dir = path.join(cfg.stateDir, 'runs');
  fs.mkdirSync(dir, { recursive: true });
  const n = (prev?.n ?? 0) + 1;
  const log = path.join(dir, `main-${n}.jsonl`);
  const mem = path.join(cfg.memoryDir, 'main.md');
  const system = fs.readFileSync(path.join(ROOT, 'roles/main.md'), 'utf8');
  const sys = path.join(dir, 'main.system.md');
  const sysText = fill(`${system}\n\n# Your memory (${mem})\n\n${fs.existsSync(mem) ? fs.readFileSync(mem, 'utf8') : '(empty)'}`, cfg);
  fs.writeFileSync(sys, sysText);
  const prompt = `The doctor woke you${cfg.projectId ? ` for the project ${cfg.name} (${cfg.projectId})` : ''}. What is wrong:\n\n${problems.map((p) => `- ${p.text}`).join('\n')}\n\nFind the cause, fix it, check the engine is healthy (\`jo doctor\`), close each escalation you fixed (\`jo escalation close E<n> --text "what you did"\`), and write what you learned to ${mem}.`;
  const built = buildLaunch(cfg, {
    systemText: sysText,
    briefFile: sys,
    prompt,
    sessionId: randomUUID(),
    model: cfg.model,
    name: `orch ${cfg.projectId ? `${cfg.projectId} ` : ''}main`,
    streaming: false,
    addDirs: [cfg.memoryDir, cfg.stateDir],
  });
  const out = fs.openSync(log, 'a');
  // Detached and niced (lib/runner.mjs spawnSession): the main orch carries the marks lib/server.mjs reads; its pid is in main.json for the engine.
  const child = spawnSession(built.bin, built.args, {
    cwd: cfg.repo, detached: true, stdio: ['ignore', out, out],
    env: { ...process.env, JO_URL: url(cfg), JO_MAIN: '1', PATH: `${path.join(ROOT, 'bin')}:${process.env.PATH}` },
  });
  child.unref();
  const rec = { n, pid: child.pid, started_at: new Date().toISOString(), log, problems: problems.map((p) => p.text) };
  fs.writeFileSync(file, JSON.stringify(rec, null, 2));
  say(`main orch woken (pid ${child.pid}), log ${log}`);
  return rec;
}

// ─── launchd ────────────────────────────────────────────────────────────────

// Not the old one-project engine's labels: both can be installed while a project moves over.
const ENGINE_LABEL = 'dev.orch.engine';
const DOCTOR_LABEL = 'dev.orch.doctor';
const plistPath = (label) => path.join(os.homedir(), 'Library/LaunchAgents', `${label}.plist`);
const launchdHas = (label) => fs.existsSync(plistPath(label));

function plist(label, args, extra) {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key><array>${args.map((a) => `<string>${esc(a)}</string>`).join('')}</array>
  <key>WorkingDirectory</key><string>${esc(ROOT)}</string>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>${esc(process.env.PATH)}</string><key>HOME</key><string>${esc(os.homedir())}</string>${process.env.ORCH_HOME ? `<key>ORCH_HOME</key><string>${esc(process.env.ORCH_HOME)}</string>` : ''}</dict>
${extra}
</dict></plist>
`;
}

export function install(cfg) {
  const uid = process.getuid();
  const logs = cfg.home;
  fs.mkdirSync(logs, { recursive: true });
  const jobs = [
    [ENGINE_LABEL, [process.execPath, path.join(ROOT, 'lib/engine.mjs')], `  <key>RunAtLoad</key><true/>\n  <key>KeepAlive</key><true/>\n  <key>StandardOutPath</key><string>${logs}/engine.out</string>\n  <key>StandardErrorPath</key><string>${logs}/engine.out</string>`],
    [DOCTOR_LABEL, [process.execPath, path.join(ROOT, 'bin/jo.mjs'), 'doctor', '--fix'], `  <key>StartInterval</key><integer>120</integer>\n  <key>StandardOutPath</key><string>${logs}/doctor.out</string>\n  <key>StandardErrorPath</key><string>${logs}/doctor.out</string>`],
  ];
  // A hand-started engine would hold the port: stop it, launchd starts its own.
  const pidFile = path.join(cfg.home, 'engine.pid');
  const pid = fs.existsSync(pidFile) ? Number(fs.readFileSync(pidFile, 'utf8')) : 0;
  if (alive(pid)) { process.kill(pid, 'SIGTERM'); execFileSync('sleep', ['1']); }
  for (const [label, args, extra] of jobs) {
    fs.writeFileSync(plistPath(label), plist(label, args, extra));
    try { execFileSync('launchctl', ['bootout', `gui/${uid}/${label}`], { stdio: 'ignore' }); } catch {}
    execFileSync('launchctl', ['bootstrap', `gui/${uid}`, plistPath(label)]);
    console.log(`installed ${label}`);
  }
}

export function uninstall() {
  const uid = process.getuid();
  for (const label of [DOCTOR_LABEL, ENGINE_LABEL]) {
    try { execFileSync('launchctl', ['bootout', `gui/${uid}/${label}`], { stdio: 'ignore' }); } catch {}
    fs.rmSync(plistPath(label), { force: true });
    console.log(`removed ${label}`);
  }
}

export const LABELS = { ENGINE_LABEL, DOCTOR_LABEL };

export function renewTailscaleCert(global, say = () => {}) {
  const host = global.tailscaleCert;
  if (!host || !global.tlsCert || !global.tlsKey) return false;
  try {
    if (fs.existsSync(global.tlsCert)) {
      const end = Date.parse(new X509Certificate(fs.readFileSync(global.tlsCert)).validTo);
      if (end - Date.now() > 30 * 86400_000) return false;
    }
    fs.mkdirSync(path.dirname(global.tlsCert), { recursive: true });
    execFileSync('tailscale', ['cert', '--cert-file', global.tlsCert, '--key-file', global.tlsKey, host], { stdio: 'ignore', timeout: 120_000 });
    fs.chmodSync(global.tlsKey, 0o600);
    say(`tailnet certificate for ${host} renewed`);
    return true;
  } catch (e) { say(`tailnet certificate for ${host}: ${e.message}`); return false; }
}
