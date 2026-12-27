// The projects: one folder each under ORCH_HOME/projects/<id>/.
//
//   project.json  { id, name, repo, desc, logo, color, enabled, order, created_at, updated_at, settings }
//   state/        its release engine (lib/store.mjs state.json, run logs, uploads, media)
//   memory/       its Persona Memory, started from templates/memory/ when the project is made
//   brief.md      optional: the project's own rules, added to every agent's brief
//   logo.<ext>    optional: its logo picture (or `logo` is an emoji / up to 2 letters)
//
// Only the engine process writes here (through the home API); `jo project ...` asks it.
import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_KEYS, ROOT } from './config.mjs';
import { EXAMPLE, MOVED_KEYS } from './settings.mjs';
import { newState } from './store.mjs';

export const NAME_MAX = 60;
export const DESC_MAX = 2000;
const PICS = /\.(png|jpe?g|webp|gif|svg)$/i;
const COLOR = /^#[0-9a-f]{6}$/i;
const now = () => new Date().toISOString();
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const writeJson = (f, v) => { fs.writeFileSync(`${f}.tmp`, JSON.stringify(v, null, 2)); fs.renameSync(`${f}.tmp`, f); };

export const projectsDir = (home) => path.join(home, 'projects');
export const projectDir = (home, id) => path.join(projectsDir(home), id);

/** Every project, in the owner's order (then by name). Archived ones last. */
export function listProjects(home) {
  const dir = projectsDir(home);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .map((id) => readJson(path.join(dir, id, 'project.json')))
    .filter((p) => p && p.id)
    .sort((a, b) => (!!a.archived - !!b.archived) || (a.order ?? 1e9) - (b.order ?? 1e9) || a.name.localeCompare(b.name));
}
/** Home order, as the switcher, home cards and sidebar draw it: starred first in their stored order, then the rest
 *  (1.7.1 S2: status.md listed a starred project last after an API project.order). */
export const homeOrder = (list) => [...list.filter((p) => p.starred), ...list.filter((p) => !p.starred)];
export const getProject = (home, id) => readJson(path.join(projectDir(home, String(id ?? '')), 'project.json'));

export function slug(name) {
  return String(name).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'project';
}

const need = (v, what) => { if (v == null || String(v).trim() === '') throw new Error(`${what} is required`); return v; };

function checkRepo(repo) {
  const abs = path.resolve(String(need(repo, 'repo (the folder its agents work in)')).replace(/^~(?=\/|$)/, process.env.HOME ?? '~'));
  if (!path.isAbsolute(abs)) throw new Error('repo must be an absolute path');
  if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) throw new Error(`no such folder: ${abs}`);
  return abs;
}

/** The line a moved setting is refused with (project.create|update, `jo project ...`): the value given, when it is
 *  a plain word, or an example. */
export const movedText = (k, v) => `${k} is an orch-wide setting: set it in orch Settings (jo settings set ${k} ${typeof v !== 'object' && /^[\w.<>/-]{1,80}$/.test(String(v ?? '')) && v !== true ? v : EXAMPLE[k] ?? 'value'})`;

// The project's QAQC mode and test command (1.7.0 M2, M3): each refusal with its exact text, nothing stored on one.
export const QAQC_MODES = ['quick', 'normal', 'full'];
export const TEST_MAX = 500;
export const MODE_WORD = { quick: 'Quick', normal: 'Normal', full: 'Full' };
export const QAQC_MODE_TEXT = 'qaqcMode is quick, normal or full.';
export const TEST_TEXT = `--test is one command line, up to ${TEST_MAX} characters.`;
const exact = (text) => Object.assign(new Error(text), { exact: true });
export const quickNeedsTest = (id) => `Quick needs the project's test command: set it first (jo project update ${id} --test "npm test").`;
export const quickKeepsTest = (name) => `${name}'s QAQC mode is Quick, which needs the test command: choose another mode first.`;

function cleanSettings(s = {}) {
  const out = {};
  for (const [k, v] of Object.entries(s ?? {})) {
    if (MOVED_KEYS.includes(k)) throw new Error(movedText(k, v));
    if (!PROJECT_KEYS.includes(k)) throw new Error(`unknown setting ${k} (one of ${PROJECT_KEYS.join(', ')})`);
    if (v === '' || v == null) continue;
    if (k === 'qaqcMode' && !QAQC_MODES.includes(v)) throw exact(QAQC_MODE_TEXT); // lower case only
    if (k === 'test' && (typeof v !== 'string' || !v.trim() || v.length > TEST_MAX || /[\r\n]/.test(v))) throw exact(TEST_TEXT);
    out[k] = k === 'major' ? Number(v)
      : k === 'commit' ? v === true || v === 'true' || v === 1
        : k === 'ship' && (v === false || v === 'false') ? false : String(v);
    if (k === 'major' && !(Number.isInteger(out[k]) && out[k] >= 0 && out[k] < 1000)) throw new Error('major: a whole number (the N1 of N1.N2.N3)');
  }
  return out;
}

/** Quick needs a test command (M2, M3): the settings a call would leave, checked before anything is written. given =
 *  the settings the call sends; next = what the project would hold. */
function quickRule(p, given, next) {
  if (next.qaqcMode !== 'quick' || next.test) return;
  if (given && Object.hasOwn(given, 'qaqcMode') && given.qaqcMode === 'quick') throw exact(quickNeedsTest(p.id));
  throw exact(quickKeepsTest(p.name ?? p.id));
}

/** The logo: a picture file (copied in as logo.<ext>), or an emoji / up to 2 letters. */
function setLogo(dir, p, logo) {
  if (logo == null) return;
  for (const f of fs.readdirSync(dir).filter((x) => /^logo\./.test(x))) fs.rmSync(path.join(dir, f), { force: true });
  const v = String(logo).trim();
  if (!v) { p.logo = null; return; }
  if (PICS.test(v) && fs.existsSync(v)) {
    if (fs.statSync(v).size > 2_000_000) throw new Error('logo picture: at most 2 MB');
    const name = `logo${path.extname(v).toLowerCase()}`;
    fs.copyFileSync(v, path.join(dir, name));
    p.logo = { file: name, v: Date.now() };
    return;
  }
  if ([...v].length > 2) throw new Error('logo: a picture file, an emoji or up to 2 letters');
  p.logo = { text: v };
}

const SKIP = new Set(['node_modules', '.git', 'dist', 'build', 'out', 'target', 'vendor', 'Pods', '.dart_tool', 'venv', '.venv', '.svelte-kit', '.next', 'coverage', 'tmp']);
const LOGO_NAME = /^(logo|icon|favicon|app-icon|mark)(-?(512|1024|192|180))?\.(svg|png)$/i;
/** The repository's own icon, when it has one (a web app's favicon.svg, icon-512.png, logo.svg ...): a new project
 *  shows it instead of letters. A shallow walk; svg first, then the folders a web app keeps them in. */
export function findRepoLogo(repo) {
  const found = [];
  let seen = 0;
  const walk = (d, depth) => {
    if (depth > 5 || seen++ > 3000) return;
    let list = [];
    try { list = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      if (e.isDirectory()) { if (!SKIP.has(e.name) && !e.name.startsWith('.')) walk(path.join(d, e.name), depth + 1); }
      else if (LOGO_NAME.test(e.name)) found.push(path.join(d, e.name));
    }
  };
  walk(repo, 0);
  const score = (f) => (f.endsWith('.svg') ? 0 : 10) + (/[/](static|public|assets|brand|logo)[/]/i.test(f) ? 0 : 5) + (/test|example|fixture/i.test(f) ? 50 : 0) + f.split(path.sep).length * 0.1;
  const best = found.filter((f) => { try { return fs.statSync(f).size < 2_000_000; } catch { return false; } }).sort((x, y) => score(x) - score(y))[0];
  return best ?? null;
}

/** Makes a project: its folder, project.json, its starter memory, its state with setup open. Paused until the owner
 *  starts it. */
export function createProject(home, a = {}) {
  const name = String(need(a.name, 'name')).trim().slice(0, NAME_MAX);
  const repo = checkRepo(a.repo);
  let id = a.id ? slug(a.id) : slug(name);
  for (let i = 2; fs.existsSync(projectDir(home, id)); i++) id = `${slug(a.id ?? name)}-${i}`;
  if (listProjects(home).some((p) => p.repo === repo && !p.archived)) throw new Error(`a project already works in ${repo}`);
  // Settings are checked before anything is written: a refused create leaves no folder (else the next one became <id>-2).
  const settings = cleanSettings(a.settings);
  quickRule({ id, name }, a.settings, settings);
  const dir = projectDir(home, id);
  fs.mkdirSync(path.join(dir, 'state'), { recursive: true });
  const p = {
    id, name, repo,
    desc: String(a.desc ?? '').slice(0, DESC_MAX),
    logo: null,
    color: COLOR.test(a.color ?? '') ? a.color : pickColor(id),
    enabled: a.enabled !== false,
    order: listProjects(home).length,
    created_at: now(), updated_at: now(),
    settings,
  };
  setLogo(dir, p, a.logo ?? findRepoLogo(repo) ?? undefined);
  // The starter Persona Memory: general lessons every new project begins with.
  const mem = path.join(dir, 'memory');
  fs.mkdirSync(mem, { recursive: true });
  const tpl = path.join(ROOT, 'templates/memory');
  if (fs.existsSync(tpl)) for (const f of fs.readdirSync(tpl).filter((x) => x.endsWith('.md') && x !== 'home.md')) if (!fs.existsSync(path.join(mem, f))) fs.copyFileSync(path.join(tpl, f), path.join(mem, f));
  if (a.brief) fs.writeFileSync(path.join(dir, 'brief.md'), String(a.brief));
  // The state with its setup record, before any load: a new project is never read as one from before the Setup Agent,
  // so a roadmap or release that appears while setup is open never marks it set up at a restart (1.2.9 R1, F156).
  const st = path.join(dir, 'state', 'state.json');
  if (!fs.existsSync(st)) writeJson(st, { ...newState({ major: p.settings.major ?? 1 }), setup: { done: false } });
  writeJson(path.join(dir, 'project.json'), p);
  return p;
}

const keep = (s) => Object.fromEntries(Object.entries(s ?? {}).filter(([k]) => PROJECT_KEYS.includes(k)));

export function updateProject(home, id, a = {}) {
  const p = getProject(home, id) ?? (() => { throw new Error(`no project ${id}`); })();
  const dir = projectDir(home, p.id);
  // The settings first: a refused one (qaqcMode, test, Quick without a test command) changes nothing, the other
  // projects' order neither.
  let next = null;
  if (a.settings) {
    next = { ...keep(p.settings), ...cleanSettings(a.settings) };
    for (const [k, v] of Object.entries(a.settings)) if (v === '' || v == null) delete next[k];
    quickRule({ ...p, name: a.name != null ? String(a.name).trim() || p.name : p.name }, a.settings, next);
  }
  if (a.name != null) p.name = String(need(a.name, 'name')).trim().slice(0, NAME_MAX);
  if (a.repo != null) {
    const repo = checkRepo(a.repo);
    if (listProjects(home).some((x) => x.id !== p.id && x.repo === repo && !x.archived)) throw new Error(`a project already works in ${repo}`);
    p.repo = repo;
  }
  if (a.desc != null) p.desc = String(a.desc).slice(0, DESC_MAX);
  if (a.color != null) { if (!COLOR.test(a.color)) throw new Error('color: #rrggbb'); p.color = a.color; }
  if (a.enabled != null) p.enabled = a.enabled === true || a.enabled === 'true';
  if (a.starred != null) {
    const star = a.starred === true || a.starred === 'true'; // starred projects lead the sidebar
    if (star !== !!p.starred) restar(home, p, star);
  }
  if (a.archived != null) p.archived = a.archived === true || a.archived === 'true';
  // What it holds of the old per-project settings (before the engine dropped them) is not checked again.
  // A key sent empty ('' from the page's emptied field, `jo project update --ship ''`) removes it, so it falls back
  // to its default; a key not sent keeps its value.
  if (next) p.settings = next;
  if (a.brief != null) fs.writeFileSync(path.join(dir, 'brief.md'), String(a.brief));
  setLogo(dir, p, a.logo);
  p.updated_at = now();
  writeJson(path.join(dir, 'project.json'), p);
  return p;
}

// Starring puts a project at the end of Starred, unstarring at the top of Others (1.2.1 E2, F60): the owner's order is
// renumbered once, Starred first, so every list that sorts by order (home cards, sidebar, switcher) shows the same.
// The project itself is written by updateProject; the others only when their number changes.
function restar(home, p, star) {
  p.starred = star;
  if (p.archived) return;
  // Both land on the same place: after the last starred project, before the first other one.
  const live = listProjects(home).filter((x) => !x.archived && x.id !== p.id);
  [...live.filter((x) => x.starred), p, ...live.filter((x) => !x.starred)].forEach((x, i) => {
    if (x === p) { p.order = i; return; }
    if (x.order !== i) { x.order = i; writeJson(path.join(projectDir(home, x.id), 'project.json'), x); }
  });
}

export function orderProjects(home, ids) {
  const list = listProjects(home);
  ids.forEach((id, i) => { const p = list.find((x) => x.id === id); if (p) { p.order = i; writeJson(path.join(projectDir(home, p.id), 'project.json'), p); } });
  return listProjects(home).map((p) => p.id);
}

/** Deleting is two steps: archive (stops it, keeps everything), then delete an archived one (its folder goes;
 *  the repository is never touched). */
export function deleteProject(home, id) {
  const p = getProject(home, id) ?? (() => { throw new Error(`no project ${id}`); })();
  if (!p.archived) throw new Error(`archive ${p.id} first (it stops; nothing is lost), then delete it`);
  fs.rmSync(projectDir(home, p.id), { recursive: true, force: true });
  return { deleted: p.id };
}

export const briefOf = (home, id) => { const f = path.join(projectDir(home, id), 'brief.md'); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : ''; };
export function logoFile(home, id) {
  const p = getProject(home, id);
  return p?.logo?.file ? path.join(projectDir(home, p.id), p.logo.file) : null;
}

/** The old folder's config.json as project.import reads it ({} when it has none or it is not an object): lib/home.mjs
 *  looks at its qaqcMode before anything is created, since a QAQC mode is the owner's (1.7.1 K5). */
export function importConfig(from) {
  const c = readConfig(path.join(path.resolve(String(from)), 'config.json'));
  return c && typeof c === 'object' && !Array.isArray(c) ? c : {};
}
// Any sender names the folder, an R&D key too, before it is refused (1.7.2 R1): a FIFO there would block the engine's
// one thread in a plain read, and /dev/zero would never end. So a regular file only, opened without waiting, up to 1 MB.
export const CONFIG_MAX = 1024 * 1024;
function readConfig(f) {
  let fd = null;
  try {
    fd = fs.openSync(f, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > CONFIG_MAX) return null;
    return JSON.parse(fs.readFileSync(fd, 'utf8'));
  } catch { return null; } finally { if (fd != null) fs.closeSync(fd); }
}

/**
 * Brings an engine that ran on its own (the old one-project orch folder) in as a project: its state.json,
 * its Persona Memory and its settings. Run logs stay where they are (the state points at them).
 */
export function importProject(home, a = {}) {
  const from = path.resolve(String(need(a.from, 'from (the old orch folder)')));
  const state = path.join(from, 'state', 'state.json');
  if (!fs.existsSync(state)) throw new Error(`no state at ${state}`);
  const old = importConfig(from);
  const settings = Object.fromEntries(Object.entries(old).filter(([k]) => PROJECT_KEYS.includes(k)));
  if (a.major != null) settings.major = Number(a.major);
  const p = createProject(home, { name: a.name ?? path.basename(path.resolve(from, '..')), repo: a.repo ?? old.repo ?? path.resolve(from, '..'), desc: a.desc, logo: a.logo, color: a.color, settings });
  const dir = projectDir(home, p.id);
  fs.copyFileSync(state, path.join(dir, 'state', 'state.json'));
  // What the old state points at by name: question videos (media/), uploads (inbox/), R&D logs (rnd/), memory
  // snapshots (memory-snap/). Agent run logs (runs/, the big part) stay where they are: the state names them by path.
  for (const sub of ['media', 'inbox', 'rnd', 'memory-snap']) {
    const src = path.join(from, 'state', sub);
    if (fs.existsSync(src)) fs.cpSync(src, path.join(dir, 'state', sub), { recursive: true });
  }
  const mem = path.join(from, 'memory');
  if (fs.existsSync(mem)) fs.cpSync(mem, path.join(dir, 'memory'), { recursive: true });
  // The imported engine is paused: the owner starts it once the old one is down.
  const s = readJson(path.join(dir, 'state', 'state.json'));
  s.engine = { ...s.engine, paused: true, pid: null };
  writeJson(path.join(dir, 'state', 'state.json'), s);
  return p;
}

const PALETTE = ['#ff9f43', '#4dabf7', '#b197fc', '#51cf66', '#ff6b6b', '#fcc419', '#20c997', '#f783ac'];
function pickColor(id) { let h = 0; for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0; return PALETTE[h % PALETTE.length]; }

/** What the page shows of a project (no secrets in here, but keep the shape small). */
// qaqcMode: the project's default QAQC mode, only when set (absent = normal, 1.7.0 M10).
export const publicProject = (p, extra = {}) => ({ id: p.id, name: p.name, repo: p.repo, desc: p.desc, logo: p.logo, color: p.color, enabled: p.enabled, starred: !!p.starred, archived: !!p.archived, order: p.order, created_at: p.created_at, updated_at: p.updated_at, settings: p.settings, ...(QAQC_MODES.includes(p.settings?.qaqcMode) ? { qaqcMode: p.settings.qaqcMode } : {}), ...extra });
