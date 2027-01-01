#!/usr/bin/env node
// The engine: one process that serves every page and runs every project's release loop.
//
//   node lib/engine.mjs            (`jo up` starts it detached; launchd keeps it up after `jo install`)
//
//   /              the main scope: the Main agent's threads and the projects (lib/home.mjs)
//   /p/<id>/       one project's page and API (lib/server.mjs), its agents' `jo` talks to it
//   /demo/         the project page on made-up data
//
// Every tick: the heartbeat; then for each enabled project: check its running agents (runner.poll), ask
// flow.decide what should run, start or resume it. A command from an agent or the owner wakes the loop at once.
//
// Orch-wide settings (lib/settings.mjs): config.json is read again at every tick when it changed, and its orch-wide
// keys are copied into every scope's settings object in place, so the next job, bell, read-aloud and voice note use
// them without a restart. At start the keys a project.json still holds from before 1.0.0 are dropped (logged).
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import https from 'node:https';
import tlsLib from 'node:tls';
import { X509Certificate } from 'node:crypto';
import path from 'node:path';
import { ring } from './bell.mjs';
import { homeCfg, loadConfig, projectCfg } from './config.mjs';
import { decide } from './flow.mjs';
import { syncGit } from './git.mjs';
import { homeApply, homeFlags, openHome, settingsSet, showSettings } from './home.mjs';
import { createCleanup } from './cleanup.mjs';
import { createRunner } from './ownertest.mjs';
import { getProject, homeOrder, listProjects, logoFile, publicProject, updateProject } from './projects.mjs';
import { syncFlags } from './room.mjs';
import { CACHE_DIRS, adopt, alive, deliverLive, markOff, poll, resumeAgent, sessionMarks, startJob } from './runner.mjs';
import { migrateScope, providerOf } from './provider.mjs';
import { pollRnd } from './rnd.mjs';
import { createHandler } from './server.mjs';
import { ORCH_KEYS, dropMoved, orchPayload, orchSettings, rndEnding, saveSetting, usableRndClones } from './settings.mjs';
import { apply as projectApply, copyFiles, settleDelivered } from './commands.mjs';
import { runTests, stopTests, takeRndMessage } from './lead.mjs';
import { createStatusWriter, needsOf, projectView } from './status.mjs';
import { errCode, event, openStore, setupOpen } from './store.mjs';
import { ensureCert } from './tls.mjs';
import { createKokoro } from './tts.mjs';
import { createDemo } from '../demo/make.mjs';

const global = loadConfig();
try { fs.mkdirSync(global.home, { recursive: true }); } catch {}
const PID_FILE = path.join(global.home, 'engine.pid');
const LOG_FILE = path.join(global.home, 'engine.log');
// Soft logger (1.11.0 F3): an error on engine.log (ENOSPC/EACCES/EROFS) never throws uncaught; reopens on later writes.
let LOG = null;
const openLog = () => {
  try {
    const s = fs.createWriteStream(LOG_FILE, { flags: 'a' });
    s.on('error', () => { if (LOG === s) LOG = null; try { s.destroy(); } catch {} });
    return s;
  } catch { return null; }
};
LOG = openLog();
const log = (m) => {
  const line = `${new Date().toISOString()} ${m}\n`;
  try {
    if (!LOG || LOG.destroyed || LOG.writableEnded) LOG = openLog();
    const s = LOG;
    if (!s) return;
    s.write(line, (err) => { if (err && LOG === s) { LOG = null; try { s.destroy(); } catch {} } });
  } catch {}
};

// Soft engine.pid write (1.11.0 F3): catches ENOSPC/EACCES/EROFS, logs once, and retries on each tick until written.
let pidPending = false;
let pidFailLogged = false;
function writePid() {
  try {
    fs.writeFileSync(PID_FILE, String(process.pid));
    if (pidPending) { pidPending = false; pidFailLogged = false; log('engine.pid: written'); }
    return true;
  } catch (err) {
    const code = errCode(err);
    pidPending = true;
    if (!pidFailLogged) { pidFailLogged = true; log(`engine.pid: cannot write (${code}); retrying on tick`); }
    return false;
  }
}
{
  let other = 0;
  try { other = Number(fs.existsSync(PID_FILE) && fs.readFileSync(PID_FILE, 'utf8')); } catch {}
  if (other && other !== process.pid && alive(other)) { console.error(`engine already running (pid ${other})`); process.exit(1); }
  writePid();
}

// 1.3.0 G1g: an engine started too nice (nice 10 or more: a niced `jo doctor --fix`) cannot place the agent mark on
// what it starts. It says so once; while it runs so, every tokenless R&D decision is refused (lib/server.mjs).
if (markOff()) log(`agent mark off: engine runs at nice ${os.getPriority()}; restart orch at normal priority`);

// The owner-test runner's confinement (1.6.0 S10): JO_OWNER_TEST_CONFINE=off, for tests only, lifts it so the owner
// check can be tested alone; the live engine never sets it. JO_OWNER_TEST_SANDBOX (tests only) names another
// sandbox-exec, so a test can make confinement unavailable (S9).
const CONFINE = process.env.JO_OWNER_TEST_CONFINE !== 'off';
if (!CONFINE) log('owner-test confinement off (JO_OWNER_TEST_CONFINE)');
const SANDBOX = process.env.JO_OWNER_TEST_SANDBOX || '/usr/bin/sandbox-exec';
// JO_OWNER_TEST_FAIL (tests only, 1.6.2 G5): mkfifo, ps or profile makes every start fail at that step, after the
// steps before it opened their files, so a test can count the engine's descriptors. Anything else: unset.
const FAIL_AT = ['mkfifo', 'ps', 'profile'].includes(process.env.JO_OWNER_TEST_FAIL) ? process.env.JO_OWNER_TEST_FAIL : null;
if (FAIL_AT) log(`owner-test starts fail at ${FAIL_AT} (JO_OWNER_TEST_FAIL)`);

// Before the projects open: their old per-project values of the orch-wide settings go (one line per project).
try { dropMoved(global.home, log); } catch (e) { log(`dropping old project settings: ${e.message}`); }
// A stored rndClones that does not fit the rule (written by hand) is never used: every scope gets <repo>-rnd. `global`
// keeps the stored value, so Home Settings shows it with the refusal under the field (web/settings.js).
const RND_REFUSED = 'rndClones in config.json does not fit the rule; using <repo>-rnd.';
if (global.rndClones != null && !rndEnding(global.rndClones)) log(RND_REFUSED);
const usable = (c) => { c.rndClones = usableRndClones(c.rndClones); return c; };

const kokoro = createKokoro({ dir: path.join(global.home, 'tts') });
const wake = () => setImmediate(tick);

// ── the orch-wide settings ─────────────────────────────────────────────────
const CONFIG = path.join(global.home, 'config.json');
const scopes = new Set(); // every settings object a scope holds (home, each project): updated in place
const configStamp = () => { try { const st = fs.statSync(CONFIG); return `${st.mtimeMs}:${st.size}`; } catch { return 'none'; } };
let stamp = configStamp();
/** Copies transcripts for paused/resumable agents and idle threads when the provider changes, and clears old rate limits. */
function migrateProvider(toProvider) {
  let totalAgents = 0;
  let totalRnd = 0;
  const runOne = (label, cfg, store) => {
    const m = migrateScope(cfg, store.state, toProvider);
    if (!m.rateLimitCleared && !m.agents.length && !m.rnd.length) return;
    totalAgents += m.agents.length;
    totalRnd += m.rnd.length;
    for (const a of m.agents) event(store.state, 'agent', `${a.id} transcript copied (${a.from} -> ${a.to}, ${a.entries} entries)`);
    if (m.rateLimitCleared) event(store.state, 'engine', `Provider switched to ${toProvider}; cleared previous provider rate limit`);
    store.save();
    log(`${label}: provider -> ${toProvider} (copied ${m.agents.length} agent(s), ${m.rnd.length} thread(s)${m.rateLimitCleared ? ', cleared rate limit' : ''})`);
  };
  if (typeof home !== 'undefined' && home?.state) runOne('home', hcfg, home);
  if (typeof projects !== 'undefined') for (const [id, e] of projects) runOne(id, e.cfg, e.store);
  wake();
  return { agents: totalAgents, rnd: totalRnd };
}

/** config.json changed (settings.set, or the owner by hand): its orch-wide keys reach every scope now. */
function reloadSettings(force = false, { migrate = true } = {}) {
  const now = configStamp();
  if (!force && now === stamp) return false;
  stamp = now;
  // A file that does not parse (a hand edit with a stray comma, read mid-save) keeps the last good values: loadConfig
  // would read it as empty and put every default back.
  try { if (fs.existsSync(CONFIG)) JSON.parse(fs.readFileSync(CONFIG, 'utf8')); } catch (e) { log(`config.json does not parse (${e.message}): the last settings stay`); return false; }
  const fresh = loadConfig();
  const prevProvider = providerOf(global);
  const vals = Object.fromEntries(ORCH_KEYS.map((k) => [k, fresh[k]]));
  if (JSON.stringify(vals.rndClones) !== JSON.stringify(global.rndClones) && vals.rndClones != null && !rndEnding(vals.rndClones)) log(RND_REFUSED); // a hand edit while it runs
  // The secure name follows the file too (doctor sets tlsCert, the owner sets tailscaleCert); https reads it per name.
  Object.assign(global, vals, { tailscaleCert: fresh.tailscaleCert, tlsCert: fresh.tlsCert, tlsKey: fresh.tlsKey });
  for (const c of scopes) usable(Object.assign(c, vals));
  const nextProvider = providerOf(global);
  if (migrate && nextProvider !== prevProvider) migrateProvider(nextProvider);
  return true;
}
const orch = {
  payload: () => orchPayload(global),
  settings: () => orchSettings(global),
  set(key, value) {
    reloadSettings();
    const prevProvider = providerOf(global);
    const r = saveSetting(global.home, key, value, orchSettings(global));
    reloadSettings(true, { migrate: false });
    let copied = null;
    if (key === 'provider' && providerOf(global) !== prevProvider) copied = migrateProvider(providerOf(global));
    log(`setting ${key} = ${key === 'tts' ? JSON.stringify(r.value) : r.value}${r.also ? ` (and ${Object.entries(r.also).map(([k, v]) => `${k} = ${v}`).join(', ')})` : ''}`);
    for (const e of projects.values()) e.handle.push();
    homeHandle?.push();
    return copied ? { ...r, copied } : r;
  },
};

// A project's commands, and the orch-wide ones an agent's token sends there: `jo settings` of a project agent or an
// R&D session lands on its project (the routing below), where settings.show answers as on home (1.0.1 F36, F38), and
// settings.set is refused with the owner-only text (before the R&D rule of lib/commands.mjs apply could answer).
const projectCmds = (state, name, args = {}, actor = { kind: 'owner' }, ctx = {}) => {
  if (name === 'settings.show') return showSettings(orch, actor);
  if (name === 'settings.set') return settingsSet(orch, args, actor);
  return projectApply(state, name, args, actor, { ...ctx, ownerTests, ...(/^lead\./.test(name) && ctx.cfg?.projectId ? { lead: leadPort(ctx.cfg.projectId) } : {}) });
};

// ── R&D messages between projects (1.2.0 R4): the one place a project's command writes into another project ──
// lead.approve in the sending project (lib/commands.mjs) calls deliver(): the item goes into the target's chat and
// the target's state.json is saved at once; then the sending side marks the message sent with the item's id and the
// page's /api/cmd saves it. A restart in between: the target's item carries via { project, id }, so find() sees it
// and the next tick (settleDelivered) or a second approve marks it sent instead of delivering it again.
const PROJECT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
function leadPort(selfId) {
  const self = projects.get(selfId);
  return {
    self: { id: selfId, name: self?.p.name ?? selfId },
    /** A project by its id: archived also when the engine does not run it (not loaded); setupOpen from its loaded state
     *  (an approve waits for it, 1.2.7 G5). null when there is none. */
    project(id) {
      if (!PROJECT_ID.test(String(id ?? ''))) return null;
      const p = getProject(global.home, id);
      return p ? { id: p.id, name: p.name ?? p.id, archived: !!p.archived || !projects.has(p.id), setupOpen: setupOpen(projects.get(p.id)?.store.state) } : null;
    },
    find(to, rm) { return projects.get(to)?.store.state.chat.find((x) => x.from === 'rnd' && x.via?.project === selfId && x.via?.id === rm) ?? null; },
    deliver(to, m) {
      const e = projects.get(to);
      if (!e) throw new Error(`${to} is archived; the message cannot be delivered.`);
      const have = this.find(to, m.via.id);
      if (have) return have;
      const files = m.files.filter((f) => { try { return fs.statSync(f).isFile(); } catch { return false; } });
      const attachments = copyFiles(files, path.join(e.cfg.stateDir, 'media'));
      const item = takeRndMessage(e.store.state, { kind: m.kind, text: m.text, attachments, via: m.via });
      e.store.save(); // before the sending side marks it (see above)
      log(`${selfId} ${m.via.id} delivered to ${to} as ${item.id}`);
      wake();
      return item;
    },
  };
}

// ── the projects ───────────────────────────────────────────────────────────
const projects = new Map(); // id -> { p, cfg, store, handle }
const failedOpen = new Map(); // id -> reason (1.11.0 F4: projects whose openStore failed; retried on refresh and ticks)
const openReason = (err) => (typeof err?.code === 'string' && /^[A-Z][A-Z0-9_]{1,30}$/.test(err.code) ? err.code : err?.name && /^[A-Za-z][A-Za-z0-9_]{0,30}$/.test(err.name) ? err.name : 'EIO');
function loadProject(p) {
  const cfg = usable(projectCfg(global, p));
  const id = p.id;
  let store;
  try {
    // A save that fails (the folder gone, read only, a full disk) never stops the engine (1.10.0 E1-E3): one line
    // when it starts failing, one when it works again; tickProject starts nothing meanwhile.
    store = openStore(cfg.stateDir, { project: true, soft: { fail: (code) => log(`project ${id}: cannot save its state (${code}); skipped until it can`), back: () => log(`project ${id}: saving again`) } });
    if (!store.state.engine || typeof store.state.engine !== 'object' || !Array.isArray(store.state.agents) || !Array.isArray(store.state.releases) || !Array.isArray(store.state.events)) throw new SyntaxError('corrupt state');
  } catch (err) {
    // Safe openStore (1.11.0 F4): skip only this project on mkdirSync, corrupt JSON, unreadable state, or backup error.
    const reason = openReason(err);
    if (!failedOpen.has(id)) {
      failedOpen.set(id, reason);
      log(`project ${id}: cannot open its state (${reason}); skipped until it can`);
    }
    return null;
  }
  const recovered = failedOpen.delete(id);
  if (recovered) log(`project ${id}: opened again`);
  log(`actor kind owner: ${store.migrated} items migrated (project ${p.id})`); // 1.1.0 S3e: once per scope, 0 after
  if (store.talksMigrated) log(`talk field owner_at: ${store.talksMigrated} talks migrated (project ${p.id})`); // 1.3.0 M1: once, nothing after
  if (store.setupMigrated === 'done') log(`setup migration: project ${p.id} marked set up (it had releases or a roadmap)`); // 1.2.7 S2: once, nothing after
  if (store.setupMigrated === 'open') log(`setup migration: project ${p.id} left open (no release or roadmap)`); // 1.2.9 R4: once, nothing after
  const e = { p, cfg, store };
  e.handle = createHandler({ cfg, store, kokoro, onCommand: wake, project: () => publicProject(e.p), orch, apply: projectCmds, agentPids, freshPids, runHolders, ownerTests, log });
  scopes.add(cfg);
  projects.set(p.id, e);
  store.state.engine.pid = process.pid;
  store.state.engine.started_at = new Date().toISOString();
  adopt(cfg, store.state);
  event(store.state, 'engine', `Engine up (pid ${process.pid})${store.state.engine.paused ? ', paused' : ''}`);
  log(`project ${p.id} at ${p.repo}`);
  store.state.major = cfg.major;
  store.save();
  return e;
}
// QAQC's owner-test runs (1.6.0, lib/ownertest.mjs): one runner for every project, 2 runs at a time orch-wide.
const ownerTests = createRunner({
  home: global.home,
  scopes: () => [...projects.values()].map((e) => ({ id: e.p.id, name: e.p.name ?? e.p.id, state: e.store.state, cfg: e.cfg, save: () => e.store.save(), push: () => { e.handle.push?.(); homeHandle?.push?.(); } })),
  isOn: () => global.ownerTests === 'on',
  ports: () => [global.port, global.httpsPort].filter(Boolean),
  others: () => sessionPids().filter((x) => Number.isInteger(x) && x > 1), // never part of a run, never ended by one
  confine: CONFINE,
  sandbox: SANDBOX,
  failAt: FAIL_AT,
  log,
  wake,
});
const registry = {
  get: (id) => projects.get(id),
  /** Reads ORCH_HOME/projects again: a project made, changed or archived is picked up at once. */
  refresh({ gone = null } = {}) {
    const seen = new Set();
    const archived = new Set();
    if (gone) failedOpen.delete(gone);
    let list = [];
    try { list = listProjects(global.home); } catch {}
    for (const p of list) {
      if (p.archived) { archived.add(p.id); failedOpen.delete(p.id); continue; }
      seen.add(p.id);
      const e = projects.get(p.id);
      if (!e) { loadProject(p); continue; }
      const cfg = usable(projectCfg(global, p));
      Object.assign(e.cfg, cfg); // new settings take effect on the next tick (the handler holds the same object)
      e.p = p;
      e.store.state.major = cfg.major;
      e.store.save();
    }
    // A loaded project whose folder is missing on disk stays loaded across refresh whether or not a save has failed yet
    // (1.10.0 E2, 1.10.1 R1): its page answers from memory and the state is written again once the folder is back.
    // Only project.archive (archived) or project.delete (gone) unloads a loaded project.
    for (const id of [...projects.keys()]) if (!seen.has(id) && (archived.has(id) || id === gone)) { log(`project ${id} archived or gone`); scopes.delete(projects.get(id).cfg); projects.delete(id); }
    homeHandle?.push();
  },
  /** What the home page shows of a project: is it running, who works, what waits for the owner. */
  summary(id) {
    const s = projects.get(id)?.store.state;
    if (!s) return { live: false };
    // Running: a live session, or an agent that waits for the owner in the room (its session ends while it waits and
    // resumes when they write). The page counts the same way, so every badge shows one number (1.2.1 E3, F61).
    const inRoom = new Set((s.talks ?? []).filter((t) => t.status === 'open').map((t) => t.id));
    const run = s.agents.filter((a) => a.status === 'running' || (a.status === 'waiting' && a.talk && inRoom.has(a.talk)));
    // A dropped release is skipped: the newest one that is not, else none (1.4.0 D8).
    const cur = s.releases.find((r) => ['planning', 'tasking', 'build', 'qaqc', 'deploy', 'knowledge'].includes(r.stage)) ?? s.releases.findLast((r) => r.stage !== 'dropped');
    const asks = s.questions.filter((q) => q.status === 'open').length + (s.talks ?? []).filter((t) => t.status === 'open' && t.asks_at).length;
    const leadWaiting = (s.leadMessages ?? []).filter((m) => m.status === 'waiting').length;
    const needs = needsOf(s); // what needs the owner (1.7.0 N1): the status file's need lines, the page's amber count (N5)
    return {
      live: true,
      paused: !!s.engine.paused,
      stopped: s.engine.stopped?.why ?? null,
      error: s.engine.error ? s.engine.error.split('\n')[0].slice(0, 200) : null,
      running: run.length,
      rnd_running: (s.rnd?.sessions ?? []).filter((x) => x.status === 'running').length,
      asks,
      // 1.2.0 N3, I4: what waits for the owner, R&D messages to approve included (old pages read asks); since 1.7.0 the
      // N1 count (forms, talks, R&D messages, restart due, a stopped release), the same as needs.length.
      waiting: needs.length,
      needs,
      lead_waiting: leadWaiting,
      release: cur ? { id: cur.id, title: cur.title, stage: cur.stage } : null,
      releases: s.releases.length,
      setup: setupOpen(s), // setup open: the Setup Agent comes first, from state.setup.done alone (1.2.7 S1)
      cost_usd: Math.round(s.agents.reduce((x, a) => x + (a.cost_usd ?? 0), 0) * 100) / 100,
      last_at: s.events.at(-1)?.at ?? null,
    };
  },
};

// ── the main scope ─────────────────────────────────────────────────────────
const hcfg = usable(homeCfg(global));
scopes.add(hcfg);
const home = openHome(hcfg, { soft: { fail: (code) => log(`home: cannot save its state (${code}); skipped until it can`), back: () => log('home: saving again') } });
log(`actor kind owner: ${home.migrated} items migrated (home)`);
if (home.talksMigrated) log(`talk field owner_at: ${home.talksMigrated} talks migrated (home)`);
const hs = home.state;
hs.engine.pid = process.pid;
hs.engine.started_at = new Date().toISOString();
hs.engine.paused = false;
let homeHandle = null;
const projectSources = { onChange: (fn) => { sourceFns.add(fn); return () => sourceFns.delete(fn); } };
const sourceFns = new Set();
// The pids of every live agent, R&D and main orch session started for this engine, in every scope (each leads its
// own process group and session, niced 11 more than the engine: lib/runner.mjs spawnSession): a tokenless R&D
// decision from one of them, or from anything it runs, is never the owner's (1.2.1 G1, 1.2.2 G1a, 1.2.3 G1a,
// lib/server.mjs originOf). Only live ones: a pid the system gave again to another
// program (the owner's browser) must not keep a mark. What an ended session left running is caught by its leader
// being gone.
const mainPid = (c) => { try { const m = JSON.parse(fs.readFileSync(path.join(c.stateDir, 'main.json'), 'utf8')); return Date.now() - Date.parse(m.started_at) < (c.runTimeoutMin ?? 60) * 60_000 ? m.pid : null; } catch { return null; } };
/** The engine's own sessions: agents, R&D and Main agent threads, the main orch. */
function sessionPids() {
  for (const m of sessionMarks) if (!alive(m)) sessionMarks.delete(m);
  const of = (s) => [...(s?.agents ?? []).map((a) => a.pid), ...(s?.rnd?.sessions ?? []).map((x) => x.pid)];
  return [...[...projects.values()].flatMap((e) => [...of(e.store.state), mainPid(e.cfg)]), ...of(hs), mainPid(hcfg), ...sessionMarks];
}
function agentPids() {
  return [...new Set([...sessionPids(), ...ownerTests.pids()])].filter((x) => Number.isInteger(x) && x > 1 && alive(x));
}
// What the runner knows of its runs after a new look, for a tokenless sender (1.6.0 S4).
const freshPids = () => ownerTests.fresh();
const runHolders = (chain) => ownerTests.holders(chain);
// The safety net (1.9.0 N1-N12, B1-B5, lib/cleanup.mjs): its first sweep 5 min after this start, then every 30 min, in a
// worker; it reads the agents and open items of every scope held here, never a state.json from disk.
const cleanup = createCleanup({
  home: global.home,
  cacheDirs: CACHE_DIRS(),
  scopes: () => [hs, ...[...projects.values()].map((e) => e.store.state)],
  unreadable: unreadableProjects,
  settings: () => global,
  log,
  onCache: () => homeHandle?.push(),
});
// Ordering and read-only home commands never need a full project tick (1.10.1 R1c: a project whose folder leaves and
// returns before the next tick after project.order sees no failed save).
const homeWake = (name) => { if (!/^(project\.(order|list|show)|settings\.show)$/.test(name)) wake(); };
homeHandle = createHandler({
  cfg: hcfg, store: home, kokoro, scope: 'home', onCommand: homeWake, agentPids, freshPids, runHolders, log,
  apply: homeApply({ cfg: global, registry, orch }),
  orch,
  // ownerTestRunner: this lib/ has the owner-test runner (the page shows its section live, 1.6.0 P4); ownerTestRuns:
  // the last 5 runs over every project (P3).
  // buildCache: the build cache after the last sweep's trim, null before the first since start (1.9.0 B6).
  // settingsOwnerRule (lib/home.mjs homeFlags): every orch-wide key follows the owner rule (1.10.0 S6).
  extra: () => ({ ...homeFlags(), projects: listProjects(global.home).map((p) => publicProject(p, registry.summary(p.id))), defaultProject: global.defaultProject ?? null, ownerTestRunner: true, ownerTestRuns: ownerTests.recent(5), buildCache: cleanup.cache() }),
  sources: [projectSources],
});
registry.refresh();
// Nothing resumes: what the last engine left is ended (its kept pids, its sandbox), then stored stopped, "orch stopped",
// its lines posted once; old folders go. The sweep holds new runs only while a look can run (1.8.0 C8, 1.9.0 C6): when
// ps cannot run at all it says so once in engine.log, holds nothing and the next start sweeps again. The page and the
// API answer meanwhile.
ownerTests.startup();
cleanup.start(); // never holds the start or the first tick (N9)
/** K5: the projects whose agents the net cannot know now: a project.json that does not parse, one not archived that
 *  is not loaded, or one whose state folder is gone. */
function unreadableProjects() {
  const dir = path.join(global.home, 'projects');
  let ids = [];
  try { ids = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch {}
  ids = ids.filter((id) => {
    const p = getProject(global.home, id);
    if (!p || typeof p !== 'object' || !p.id) return true;
    if (p.archived) return false;
    const e = projects.get(p.id);
    return !e || !!e.store.failing || !fs.existsSync(e.cfg.stateDir);
  });
  // A loaded project whose folder is gone or cannot be written (1.10.0 E4), or one whose openStore failed (1.11.0 F4):
  // its agents are not known from disk either, so cleanup logs K5 and deletes no agent folders.
  for (const [id, e] of projects) if ((e.store.failing || !fs.existsSync(e.cfg.stateDir)) && !ids.includes(id)) ids.push(id);
  for (const id of failedOpen.keys()) if (!ids.includes(id)) ids.push(id);
  return ids;
}
// The voice was each scope's own before 1.0.0: home's choice becomes the orch-wide one, once.
if (global.tts == null && hs.tts) { try { orch.set('tts', hs.tts); log(`read-aloud voice ${hs.tts.provider} from home is orch-wide now`); } catch (e) { log(`voice: ${e.message}`); } }
// The status file (1.7.0 S1): rewritten within 10 s of any change in any scope and of the start; every save wakes it.
const VERSION = (() => { try { return JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version; } catch { return '?'; } })();
const STARTED_AT = new Date().toISOString();
const statusSnap = () => ({
  home: { needs: needsOf(hs) },
  // disabled and archived projects are left out, their needs too (S8)
  // in home order, starred first, as the switcher (1.7.1 S2)
  projects: homeOrder(listProjects(global.home)).filter((p) => !p.archived && p.enabled !== false).map((p) => { const e = projects.get(p.id); return projectView(p, e?.store.state ?? null, e?.cfg ?? {}); }),
});
const status = createStatusWriter({ home: global.home, version: VERSION, snapshot: statusSnap, log });
home.onChange(() => status.schedule());
const watchStores = () => { for (const e of projects.values()) if (!e.watched) { e.watched = true; e.store.onChange(() => { for (const f of sourceFns) f(); status.schedule(); }); } };
watchStores();
home.save();
status.writeNow();
log(`up pid ${process.pid} port ${global.port} home ${global.home} projects ${[...projects.keys()].join(', ') || '(none)'}`);

// ── the loop ───────────────────────────────────────────────────────────────
let ticking = false;
let again = false;
// A project that cannot save (1.10.0 E2, E3): its tick only tries the save again; nothing runs and no job starts until
// one works ("project <id>: saving again", then this same tick goes on). A folder that is gone is seen before anything
// starts; a read-only one at the tick's own save.
const writable = (dir) => { try { fs.accessSync(dir, fs.constants.W_OK); return true; } catch { return false; } };
function tickProject(e) {
  const { cfg, store } = e;
  if ((store.failing || !writable(store.dir)) && !store.save()) return;
  const st = store.state;
  try {
    st.engine.heartbeat_at = new Date().toISOString();
    if (st.engine.rate_limited_until && Date.parse(st.engine.rate_limited_until) <= Date.now()) st.engine.rate_limited_until = null;
    // The Setup Agent chose the major version (jo setup done --major N): it becomes the project's setting. Only before
    // any release: with one, setup.done takes only the project's own major (1.4.0 C2) and a higher one comes from
    // project.update (M1), so a setup major stored earlier must not pull the project back down.
    if (st.setup?.major != null && st.setup.major !== cfg.major && !st.releases.length) { try { updateProject(global.home, e.p.id, { settings: { major: st.setup.major } }); registry.refresh(); log(`${e.p.id} major ${st.setup.major} (setup)`); } catch (err) { log(`${e.p.id} setup major: ${err.message}`); st.setup.major = cfg.major; } }
    poll(cfg, st);
    deliverLive(cfg, st); // the owner's messages into running sessions (1.3.0 A1), before anything reads them otherwise
    pollRnd(cfg, st); // R&D runs beside the release flow, never inside it
    if (st.leadMessages?.some((m) => m.status === 'waiting')) { const n = settleDelivered(st, leadPort(e.p.id)); if (n) log(`${e.p.id} ${n} R&D message(s) found delivered after a restart: marked sent`); }
    if (e.p.enabled) {
      ring(st, cfg, { log });
      const jobs = decide(st, cfg);
      runTests(cfg, st, { save: () => store.save(), wake, log }); // a Quick release's test command (1.7.0 Q4)
      for (const g of syncGit(cfg, st)) log(`${e.p.id} git ${g.release} ${g.which}: ${g.status}${g.error ? ` ${g.error}` : ''}`); // commit before QAQC starts
      for (const job of jobs) {
        if (job.resume) resumeAgent(cfg, st, st.agents.find((a) => a.id === job.resume));
        else startJob(cfg, st, job);
      }
    }
    syncFlags(cfg, st);
    st.engine.error = null;
  } catch (err) {
    st.engine.error = String(err.stack ?? err).slice(0, 2000);
    log(`${e.p.id} tick failed: ${err.stack ?? err}`);
  } finally {
    store.save();
  }
}
async function tick() {
  if (ticking) { again = true; return; }
  ticking = true;
  try {
    if (pidPending) writePid();
    try { if (reloadSettings()) log('config.json changed: orch-wide settings reloaded'); } catch (err) { log(`config.json: ${err.message}`); }
    // Home soft-save (1.11.0 F1, F2): while failing or unwritable, retry save and skip pollRnd so no new Main agent
    // turns start; loaded projects still tick below.
    if (!((home.failing || !writable(home.dir)) && !home.save())) {
      hs.engine.heartbeat_at = new Date().toISOString();
      try { pollRnd(hcfg, hs); hs.engine.error = null; } catch (err) { hs.engine.error = String(err.stack ?? err).slice(0, 2000); log(`home tick failed: ${err.stack ?? err}`); }
      home.save();
    }
    if (failedOpen.size) {
      let opened = false;
      for (const id of [...failedOpen.keys()]) {
        if (projects.has(id)) { failedOpen.delete(id); continue; }
        const p = getProject(global.home, id);
        if (!p) continue;
        if (p.archived) { failedOpen.delete(id); continue; }
        if (loadProject(p)) opened = true;
      }
      if (opened) homeHandle?.push();
    }
    watchStores();
    for (const e of projects.values()) tickProject(e);
    try { ownerTests.tick(); } catch (err) { log(`owner tests: ${err.stack ?? err}`); } // a release that left QAQC stops its runs
  } finally {
    ticking = false;
    if (again) { again = false; setImmediate(tick); }
  }
}

// ── the pages ──────────────────────────────────────────────────────────────
const demo = global.demo === false ? null : createDemo();
const demoHandle = demo && createHandler({ cfg: hcfg, store: null, demo, kokoro });
const ownsToken = (s, tok) => s.agents.some((a) => a.token && a.token === tok) || (s.rnd?.sessions ?? []).some((x) => x.token && x.token === tok);
// A bad percent-encoding (%, %zz, %E0%A4) anywhere in the path: 400 "bad path" before any route decodes it. Before
// 1.2.0 decodeURIComponent threw inside the handler and the engine went down (1.1.0/L1, X1).
const badPath = (p) => { try { decodeURIComponent(p); return false; } catch { return true; } };
const handler = (req, res) => {
  let p;
  try { p = new URL(req.url, 'http://x').pathname; } catch { p = null; }
  if (p == null || badPath(p)) { res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8', 'x-content-type-options': 'nosniff' }); return res.end('bad path'); }
  // The status (1.7.0 S7): orch-wide, on the root URL only, the same answer for every sender (the text, or ?json=1 the
  // fields plus the engine part); /p/<id>/api/status answers 404 like any unknown project route.
  if (p === '/api/status' && req.method === 'GET') return statusRoute(req, res);
  const m = p.match(/^\/p\/([^/]+)(\/.*)?$/);
  if (m) {
    const e = projects.get(decodeURIComponent(m[1]));
    if (!e) { res.writeHead(302, { location: '/#/projects' }); return res.end(); }
    if (!m[2]) { res.writeHead(301, { location: `/p/${m[1]}/` }); return res.end(); }
    // The Main agent's or a home thread's token is not the project's: its commands (jo settings with JO_URL on a
    // project) are home's, which answers or refuses them, instead of "unknown agent token".
    const t = m[2] === '/api/cmd' && (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    // It came on a project's URL: an owner-test command there is refused as row 2 (not a QAQC agent), not row 1.
    if (t && !ownsToken(e.store.state, t) && ownsToken(hs, t)) { req.orchViaProject = true; return homeHandle(req, res, m[2]); }
    return e.handle(req, res, m[2]);
  }
  if (demoHandle && (p === '/demo' || p.startsWith('/demo/'))) return demoHandle(req, res, p);
  if (p.startsWith('/logo/')) { // a project's logo picture
    const f = logoFile(global.home, decodeURIComponent(p.slice(6)));
    if (!f || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    const t = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml' }[path.extname(f).toLowerCase()] ?? 'application/octet-stream';
    res.writeHead(200, { 'content-type': t, 'cache-control': 'max-age=3600', 'x-content-type-options': 'nosniff', ...(t === 'image/svg+xml' ? { 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" } : {}) });
    return fs.createReadStream(f).pipe(res);
  }
  // An agent started by an engine that ran one project on its own (before `jo project import`) still calls the
  // root (/api/...): its token says which project it belongs to.
  const tok = p.startsWith('/api/') && (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
  if (tok) {
    for (const e of projects.values()) if (ownsToken(e.store.state, tok)) return e.handle(req, res, p);
  }
  return homeHandle(req, res, p);
};
function statusRoute(req, res) {
  status.writeNow();
  const json = new URL(req.url, 'http://x').searchParams.get('json') === '1';
  const engine = { running: true, version: VERSION, pid: process.pid, startedAt: STARTED_AT };
  const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-orch-pid': String(process.pid), 'x-orch-started-at': STARTED_AT, 'x-orch-version': VERSION };
  try {
    if (json) { const f = JSON.parse(fs.readFileSync(status.files.js, 'utf8')); res.writeHead(200, { ...headers, 'content-type': 'application/json' }); return res.end(JSON.stringify({ engine, ...f })); }
    const t = fs.readFileSync(status.files.md, 'utf8');
    res.writeHead(200, { ...headers, 'content-type': 'text/plain; charset=utf-8' });
    return res.end(t);
  } catch (e) { log(`status route: ${e.message}`); res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' }); return res.end('status: not written yet'); } // no path in the answer
}
const server = http.createServer(handler);
server.listen(global.port, global.host, () => log(`serving http://${global.host}:${global.port}/`));
server.on('error', (e) => { log(`server: ${e.message}`); console.error(`server: ${e.message}`); process.exit(1); });
// The same pages on https: the microphone and the service worker (offline) need a secure page (lib/tls.mjs).
if (global.httpsPort) {
  try {
    // orch's own certificate answers every address; a real one (tlsCert/tlsKey, e.g. `tailscale cert`) answers the
    // names it is for, so https://<mac>.<tailnet>.ts.net:4791 is trusted and the IP address still works.
    const own = ensureCert(path.join(global.home, 'tls'));
    const real = realCert(global);
    const secure = https.createServer({ key: own.key, cert: own.cert, SNICallback: (name, cb) => cb(null, real.contextFor(name)) }, handler);
    secure.on('error', (e) => log(`https: ${e.message}`)); // the page still works on http
    secure.listen(global.httpsPort, global.host, () => log(`serving https://${global.host}:${global.httpsPort}/ for ${[...own.names, ...real.names()].join(' ')}`));
  } catch (e) { log(`https off: ${e.message}`); }
}
/** The configured certificate, read again when its file changes (renewed by `jo doctor --fix`). */
function realCert(g) {
  let at = 0, ctx = null, names = [];
  const load = () => {
    if (!g.tlsCert || !g.tlsKey || !fs.existsSync(g.tlsCert) || !fs.existsSync(g.tlsKey)) { ctx = null; names = []; return; }
    const m = fs.statSync(g.tlsCert).mtimeMs;
    if (m === at) return;
    at = m;
    try {
      const cert = fs.readFileSync(g.tlsCert);
      ctx = tlsLib.createSecureContext({ cert, key: fs.readFileSync(g.tlsKey) });
      names = (new X509Certificate(cert).subjectAltName ?? '').split(', ').filter((x) => x.startsWith('DNS:')).map((x) => x.slice(4).toLowerCase());
    } catch (e) { ctx = null; names = []; log(`tlsCert: ${e.message}`); }
  };
  load();
  return {
    names: () => names.map((n) => `DNS:${n} (tlsCert)`),
    contextFor: (name) => { load(); return ctx && name && names.includes(String(name).toLowerCase()) ? ctx : undefined; },
  };
}
const timer = setInterval(tick, global.tickMs);
tick();

let down = false;
async function shutdown(sig) {
  if (down) return;
  down = true;
  log(`down (${sig}); running agents keep going and are adopted on the next start`);
  clearInterval(timer);
  cleanup.stop(); // a sweep under way ends now; what it renamed aside goes at the next start's sweep
  stopTests(log); // a Quick test try still running is no result: it ends and runs again at the next start (1.7.1 K1)
  // Owner-test runs do not: every process of each ends before the engine exits (1.6.0 R9, 1.8.0 C8). The sweep sends
  // KILL at 5 s whatever its looks take; if it is not over in 15 s, every known process gets KILL now, and what still
  // lives is ended by the next start from the pids each run keeps beside its folder (launchd waits 20 s, then KILLs).
  let swept = false;
  try { await Promise.race([ownerTests.shutdown().then(() => { swept = true; }), new Promise((r) => setTimeout(r, 15_000))]); } catch (e) { log(`owner tests at exit: ${e.message}`); }
  if (!swept) { try { ownerTests.killNow(); log('owner tests at exit: the sweep was not over in 15 s; every known process killed'); } catch (e) { log(`owner tests at exit: ${e.message}`); } }
  for (const e of projects.values()) { e.store.state.engine.pid = null; event(e.store.state, 'engine', `Engine stopped (${sig})`); e.store.save(); }
  hs.engine.pid = null;
  home.save();
  status.writeNow();
  status.stop();
  kokoro.stop();
  try { fs.rmSync(PID_FILE); } catch {}
  setTimeout(() => process.exit(0), 400);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
