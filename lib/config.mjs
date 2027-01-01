// Where the engine lives and how it is tuned.
//
//   ROOT          this codebase (roles, skills, templates, web)
//   ORCH_HOME     the data: ~/.orch by default
//     config.json   global settings (port, owner, model, ...): they override DEFAULTS. The orch-wide ones (model,
//                   maxDevs, bell, the voice, ...; lib/settings.mjs ORCH_KEYS) are set on home Settings or with
//                   `jo settings set`, and the engine reads them again when the file changes (no restart)
//     home/         the main scope's own state (the Main agent's threads)
//     projects/<id>/project.json   one project: its repository, logo, settings (lib/projects.mjs)
//     projects/<id>/state/         its release engine's state, run logs, uploads
//     projects/<id>/memory/        its Persona Memory (starts from templates/memory/)
//
// loadConfig() gives the global settings; projectCfg() one project's (the global ones + its own: major, commit,
// ship, knowledge, qaqcMode, test).
// JO_STATE_DIR / JO_REPO / JO_MEMORY_DIR still point a lone engine at scratch folders. What a caller passes to
// loadConfig (home, stateDir, memoryDir, repo, commit) wins over them and over ORCH_HOME: an agent's shell has
// JO_STATE_DIR set to its live project, and a test's own stateDir lost to it (uploads went into the live inbox, 1.1.0 S1).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const orchHome = () => path.resolve(process.env.ORCH_HOME || path.join(os.homedir(), '.orch'));

const DEFAULTS = {
  host: '0.0.0.0',
  port: 4790,
  // The same page on https: the browser's microphone and the service worker (offline) need a secure page.
  // tlsCert/tlsKey: a real certificate (e.g. `tailscale cert`); without them orch makes its own (lib/tls.mjs).
  httpsPort: 4791,
  tlsCert: null,
  tlsKey: null,
  tailscaleCert: null, // this Mac's <host>.<tailnet>.ts.net: `jo doctor --fix` fetches and renews tlsCert/tlsKey with `tailscale cert`
  // Who signs a commit the lead makes when the repository has no git email of its own (lib/git.mjs, 1.1.0 S2).
  commitAuthor: 'orch <orch@noreply.invalid>',
  // QAQC's owner-test runner (lib/ownertest.mjs, 1.6.0): 'on' or 'off', off until the owner turns it on.
  ownerTests: 'off',
  owner: null, // the person the agents work for; their name goes into every brief ({{OWNER}})
  claudeBin: path.join(os.homedir(), '.local/bin/claude'),
  agyBin: path.join(os.homedir(), '.local/bin/agy'),
  // ── orch-wide: one value for every project (lib/settings.mjs, home Settings) ──
  provider: 'claude', // which agent CLI runs jobs: 'claude' (Claude Code) or 'agy' (Antigravity)
  model: 'opus',
  rndModel: null, // R&D threads; empty = the same as model
  rndClones: '<repo>-rnd', // where R&D threads edit: <repo> stands for each project's repository (lib/rnd.mjs)
  tts: null, // the read-aloud voice { provider, voice, rate } for home and every project (lib/tts.mjs)
  permissionMode: 'bypassPermissions',
  maxAgents: 8, // everything at once, per project
  maxDevs: 4, // developers in parallel, per project
  runTimeoutMin: 120, // one agent run; then it is stopped and resumed
  maxResumes: 4, // timeouts/crashes in a row before the main orch is woken
  workingQuietMin: 15, // a run that wrote within this long of its time limit is working, not hung
  maxWorkedTimeouts: 6, // such runs resumed without counting as failures (6 x 2 h more)
  stallHours: 6, // a release with no event for this long wakes the main orch
  rateLimitWaitMin: 15,
  netWaitMin: 3, // the API could not be reached (offline, DNS): wait this long, then resume without using a resume
  // A question to the owner goes on with its recommended answers after this long, unless the asker marked it
  // --must-answer (destructive, money, outward). The owner can still change them; the asker is told.
  defaultAnswerMin: 20,
  // Shared build caches for every agent: sccache when it is installed; gradle keeps its build cache in ~/.gradle.
  buildCache: true,
  // The build cache folders (lib/runner.mjs CACHE_DIRS) are kept under this many GB, oldest files first (1.9.0 B2,
  // lib/cleanup.mjs); it also goes to sccache as SCCACHE_CACHE_SIZE (B4).
  buildCacheGB: 10,
  // Voice notes in a chat are written out on this machine (lib/stt.mjs): whisper.cpp + a model, ffmpeg to convert.
  whisperBin: '/opt/homebrew/bin/whisper-cli',
  whisperModel: path.join(os.homedir(), '.cache/hyperframes/whisper/models/ggml-small.en.bin'),
  ffmpegBin: '/opt/homebrew/bin/ffmpeg',
  remarkBatchMin: 30, // while a release builds, remarks wait up to this long to be settled together (lib/flow.mjs remarksDue)
  tickMs: 5000,
  bell: true, // ring on this machine when a form or an agent in the main room waits for the owner (lib/bell.mjs)
  bellEveryMin: 60,
  // The sound, then a notification that says which question. $BELL_TEXT is data, never part of the script.
  bellCmd: process.platform === 'darwin'
    ? 'for i in 1 2; do afplay /System/Library/Sounds/Glass.aiff; done; osascript -e \'display notification (system attribute "BELL_TEXT") with title "orch: you are needed"\''
    : '',
  tsvgPlayer: path.join(os.homedir(), 'Dev/PROJECTS/TSVG/web/tsvg-player.js'), // its tiny-voca engine reads messages aloud in the browser (lib/tts.mjs)
  tsvgCache: path.join(os.homedir(), '.cache/tsvg/cdn'), // tiny-voca's files, when already on this machine
  // ── per project (a project's settings override these) ──
  major: 1, // N1 of the project's versions N1.N2.N3: fixed; every release raises N2, a patch N3
  commit: true, // the lead commits each release (its own paths only) when the build is done; agents never commit
  ship: 'git push origin HEAD && git push origin "$JO_TAG"', // run on an achieved release after the tag; false = tag only
  knowledge: 'knowledge', // Product Knowledge, in the project's repository
  // null here so a project that removes them reads Normal with no test command again (a refresh copies cfg in place)
  qaqcMode: null, // quick | normal | full: the QAQC mode of a release that sets none (1.7.0 M2); null = normal
  test: null, // the project's test command, run with /bin/sh -c in its repository (1.7.0 M3, Quick Q4); null = none
};

// What a project may set for itself (project.json "settings"); everything else is orch-wide (lib/settings.mjs).
// Before 1.0.0 a project could also set model, maxDevs, bell, ...: the engine drops those at start.
// qaqcMode (quick, normal, full; absent = normal) and test (the project's test command; absent = none) came in 1.7.0
// (M2, M3): no default here, so a project that never set them reads Normal with no test command.
export const PROJECT_KEYS = ['major', 'commit', 'ship', 'knowledge', 'qaqcMode', 'test'];

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return {}; } };

/** The global settings: DEFAULTS < ORCH_HOME/config.json < environment < overrides (for the folders and repo). */
export function loadConfig(overrides = {}) {
  const has = (k) => overrides[k] != null;
  const home = has('home') ? path.resolve(overrides.home) : orchHome();
  const cfg = { ...DEFAULTS, ...readJson(path.join(home, 'config.json')), ...overrides };
  cfg.home = home;
  cfg.owner ||= ownerName();
  if (process.env.JO_PORT) cfg.port = Number(process.env.JO_PORT);
  if (process.env.JO_HTTPS_PORT) cfg.httpsPort = Number(process.env.JO_HTTPS_PORT) || false;
  if (process.env.JO_TICK_MS) cfg.tickMs = Number(process.env.JO_TICK_MS);
  if (process.env.JO_CLAUDE_BIN) cfg.claudeBin = process.env.JO_CLAUDE_BIN;
  if (process.env.JO_AGY_BIN) cfg.agyBin = process.env.JO_AGY_BIN;
  if (process.env.JO_PROVIDER) cfg.provider = process.env.JO_PROVIDER;
  if (process.env.JO_BELL_CMD != null) { cfg.bellCmd = process.env.JO_BELL_CMD; cfg.bell = !!cfg.bellCmd; } // the tests never make a sound
  // A lone engine (the tests): one state folder, one repository, no projects.
  cfg.stateDir = (has('stateDir') ? overrides.stateDir : process.env.JO_STATE_DIR) || cfg.stateDir || path.join(home, 'scratch');
  if (process.env.JO_REPO && !has('repo')) cfg.repo = process.env.JO_REPO;
  if (process.env.JO_COMMIT && !has('commit')) cfg.commit = process.env.JO_COMMIT === '1';
  cfg.repo = cfg.repo || process.cwd();
  // A caller's own stateDir keeps its memory beside it too: the live JO_MEMORY_DIR never pairs with a test's state.
  cfg.memoryDir = (has('memoryDir') ? overrides.memoryDir : has('stateDir') ? null : process.env.JO_MEMORY_DIR) || cfg.memoryDir || path.join(cfg.stateDir, 'memory');
  cfg.name ??= path.basename(cfg.repo);
  return cfg;
}

/** One project's settings: the global ones, then its own (project.json settings), then where its files are. */
export function projectCfg(global, p) {
  const own = Object.fromEntries(Object.entries(p.settings ?? {}).filter(([k, v]) => PROJECT_KEYS.includes(k) && v !== '' && v != null));
  const dir = path.join(global.home, 'projects', p.id);
  return {
    ...global,
    ...own,
    projectId: p.id,
    name: p.name,
    repo: p.repo,
    projectDir: dir,
    stateDir: p.stateDir || path.join(dir, 'state'),
    memoryDir: p.memoryDir || path.join(dir, 'memory'),
    briefFile: path.join(dir, 'brief.md'), // the project's own rules, added to every agent's brief
    base: `/p/${encodeURIComponent(p.id)}`,
  };
}

/** The main scope (home): its own state folder and the Main agent's memory. */
export function homeCfg(global) {
  const dir = path.join(global.home, 'home');
  return { ...global, projectId: null, isHome: true, name: 'home', repo: global.home, rndCwd: global.homeCwd || os.homedir(), rndRole: 'home', rndGuard: false, stateDir: dir, memoryDir: path.join(dir, 'memory'), base: '' };
}

function ownerName() {
  try { return os.userInfo().username; } catch { return 'the owner'; }
}

/** Where the engine answers, for this project (its agents' `jo` talks to it). */
// Inside the engine a project's address is its own; `jo` (no project) takes JO_URL from its environment.
export const url = (cfg) => (cfg.projectId || cfg.isHome ? `http://127.0.0.1:${cfg.port}${cfg.base}` : process.env.JO_URL || `http://127.0.0.1:${cfg.port}${cfg.base ?? ''}`);
/** Where the engine answers for the home scope. */
export const homeUrl = (cfg) => process.env.JO_HOME_URL || `http://127.0.0.1:${cfg.port}`;

/** Fills the placeholders of a brief, role or memory with this project's values. */
export function fill(text, cfg, extra = {}) {
  const vals = {
    REPO: cfg.repo, ORCH: ROOT, KNOWLEDGE: cfg.knowledge ?? 'knowledge', MEMORY: cfg.memoryDir,
    OWNER: cfg.owner ?? 'the owner', PROJECT: cfg.name ?? 'the product', HOME: cfg.home ?? '', ...extra,
  };
  return String(text).replace(/\{\{([A-Z_]+)\}\}/g, (m, k) => (vals[k] != null ? String(vals[k]) : m));
}
