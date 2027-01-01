// The watchdog. launchd runs `jo doctor --fix` every 2 minutes, over the engine and every enabled project:
//
//   engine dead or its heartbeat stale  -> restart it (agents are adopted)
//   an open escalation, or an engine error that stays
//                                       -> wake the main orch: a Claude Code session
//                                          with roles/main.md that finds and fixes the cause,
//                                          then closes the escalation (jo escalation close)
//   the main orch itself over its time  -> stop it; the next doctor run wakes a fresh one
import { spawn, execFileSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT, fill, url } from './config.mjs';
import { awaiting, talkOf } from './room.mjs';
import { alive, spawnSession } from './runner.mjs';
import { buildLaunch } from './provider.mjs';

const read = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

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

/** What is wrong inside one project's release engine (the engine process itself is checked by doctorAll). */
export function projectProblems(cfg, state) {
  const problems = [];
  if (state?.engine?.error) problems.push({ kind: 'engine-error', text: `The engine loop fails: ${state.engine.error.split('\n')[0]}` });
  for (const e of (state?.escalations ?? []).filter((x) => x.status === 'open')) problems.push({ kind: 'escalation', text: `${e.id}: ${e.text}` });
  // An agent running but silent for an hour is stuck even before its time is up.
  for (const a of (state?.agents ?? []).filter((x) => x.status === 'running')) {
    const quietFor = a.last_output_at ? (Date.now() - Math.max(Date.parse(a.last_output_at), Date.parse(state.engine?.woke_at ?? 0) || 0)) / 60000 : 0; // not the machine's sleep
    if (quietFor > 60) problems.push({ kind: 'silent-agent', text: `${a.id} (${a.role} ${a.job}) has written nothing for ${Math.round(quietFor)} min.` });
  }
  // Waiting is normal only for the owner. A wait on the team that lasts, or a release nobody works on while the owner
  // has nothing to answer, is a fault of the engine: without this the doctor says "All good" to a release that stands still.
  for (const p of standing(state)) problems.push(p);
  return problems;
}

/**
 * The whole engine: is the process up and answering, then every enabled project. --fix restarts the engine and wakes
 * a project's main orch for what the engine cannot fix itself.
 */
export async function doctor(global, { fix = false, quiet = false } = {}) {
  const { listProjects } = await import('./projects.mjs');
  const { projectCfg } = await import('./config.mjs');
  const say = (m) => { if (!quiet) console.log(m); };
  const problems = [];
  const pidFile = path.join(global.home, 'engine.pid');
  const pid = fs.existsSync(pidFile) ? Number(fs.readFileSync(pidFile, 'utf8')) : 0;
  const up = alive(pid);
  const beatAt = read(path.join(global.home, 'home', 'state.json'))?.engine?.heartbeat_at;
  const beat = beatAt ? (Date.now() - Date.parse(beatAt)) / 1000 : Infinity;
  if (!up) problems.push({ kind: 'engine-down', text: 'The engine is not running.' });
  else if (beat > 90) problems.push({ kind: 'engine-stale', text: `The engine heartbeat is ${Math.round(beat)} s old.` });
  if (up) {
    try { const r = await fetch(`http://127.0.0.1:${global.port}/api/state`, { signal: AbortSignal.timeout(5000) }); if (!r.ok) throw new Error(r.status); }
    catch (e) { problems.push({ kind: 'server', text: `The page does not answer (${e.message}).` }); }
  }
  const per = [];
  for (const p of listProjects(global.home).filter((x) => x.enabled && !x.archived)) {
    const cfg = projectCfg(global, p);
    const list = projectProblems(cfg, read(path.join(cfg.stateDir, 'state.json')));
    for (const x of list) problems.push({ ...x, text: `[${p.id}] ${x.text}` });
    per.push([cfg, list]);
  }
  say(problems.length ? problems.map((p) => `- ${p.text}`).join('\n') : 'All good: the engine is up and nothing is open.');
  if (!fix) { process.exitCode = problems.length ? 1 : 0; return problems; }

  // 0. A tailnet certificate (config tailscaleCert = this Mac's <host>.<tailnet>.ts.net): fetched when missing and
  //    renewed 30 days before it ends; the engine reads the new files by itself.
  renewTailscaleCert(global, say);

  // 1. The engine itself (unless the owner took it down with `jo down`).
  const downOnPurpose = fs.existsSync(path.join(global.home, 'down'));
  if (!downOnPurpose && problems.some((p) => ['engine-down', 'engine-stale', 'server'].includes(p.kind))) {
    if (up) { try { process.kill(pid, 'SIGKILL'); } catch {} fs.rmSync(pidFile, { force: true }); }
    if (!launchdHas(ENGINE_LABEL)) {
      const out = fs.openSync(path.join(global.home, 'engine.out'), 'a');
      spawn(process.execPath, [path.join(ROOT, 'lib/engine.mjs')], { cwd: ROOT, detached: true, stdio: ['ignore', out, out] }).unref();
    } // else launchd brings it back by itself (KeepAlive)
    say('engine restarted');
  }

  // 2. Anything the engine cannot fix by itself wakes that project's main orch.
  for (const [cfg, list] of per) {
    const wake = list.filter((p) => ['escalation', 'engine-error', 'silent-agent', 'stuck'].includes(p.kind));
    if (wake.length) wakeMain(cfg, wake, say);
  }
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
