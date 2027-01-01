// The main scope ("home", at /): outside every project.
//
//   Agents    the owner's Main agent, in threads (lib/rnd.mjs with roles/home.md): it answers across projects and
//             creates and sets up projects with `jo project ...`. Threads can be renamed, starred, foldered, deleted.
//   Projects  every project: its repository, logo, colour, settings; open one to get its release engine's page.
//   Settings  the orch-wide settings (lib/settings.mjs): `settings.set { key, value }`, the owner only.
//
// Its state is a small state.json in ORCH_HOME/home/ (the same shape as a project's, mostly empty, so the page and
// lib/rnd.mjs work on both). Only the engine process writes it.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './config.mjs';
import * as lead from './lead.mjs';
import { DROP_ONLY_OWNER, LM_ONLY_OWNER, LM_ONLY_RND, MAJOR_ONLY_OWNER, MODE_MARK_OFF, QAQC_ONLY_OWNER, RETRY_ONLY_OWNER, apply as projectApply, ownerOnly, ownerSure } from './commands.mjs';
import { MODE_WORD } from './projects.mjs';
import { createProject, deleteProject, getProject, importConfig, importProject, listProjects, orderProjects, projectDir, publicProject, updateProject } from './projects.mjs';
import { IN_FLIGHT } from './flow.mjs';
import { nextMajor, openStore } from './store.mjs';
import { ORCH_KEYS, OWNER_TESTS_MARK_OFF, OWNER_TESTS_ONLY, SETTINGS_MARK_OFF, SETTINGS_ONLY } from './settings.mjs';
import { OT_LOG_WHO, OT_ONLY_QAQC, OT_PROJECT_ONLY } from './ownertest.mjs';

export function openHome(cfg, { soft = null } = {}) {
  const store = openStore(cfg.stateDir, { soft });
  const s = store.state;
  s.kind = 'home';
  s.rnd.folders ??= [];
  // The Main agent's memory starts from the template and then is its own.
  const mem = path.join(cfg.memoryDir, 'home.md');
  if (!fs.existsSync(mem)) {
    const writeMem = () => {
      fs.mkdirSync(cfg.memoryDir, { recursive: true });
      const tpl = path.join(ROOT, 'templates/memory/home.md');
      fs.writeFileSync(mem, fs.existsSync(tpl) ? fs.readFileSync(tpl, 'utf8') : '');
    };
    if (soft) { try { writeMem(); } catch {} }
    else writeMem();
  }
  store.save();
  return store;
}

const HOME_CMDS = /^(rnd\.|tts\.set$|todo\.|attach$)/;
const ownerish = (actor) => actor.kind === 'owner' || actor.kind === 'main';

/**
 * settings.show, the same answer in every scope: home (lib/home.mjs) and each project (lib/engine.mjs wraps the
 * project's commands with it, since an agent's token sends its `jo settings` to its project: 1.0.1 F36, F38).
 * Read only and holds no secret: the owner, the Main agent, and every agent and R&D session by its token. Not the lead.
 */
export function showSettings(orch, actor) {
  if (!['owner', 'main', 'agent', 'rnd'].includes(actor?.kind)) throw new Error('only the owner or an agent reads the orch-wide settings');
  return orch?.settings() ?? {};
}

/** The owner rule's texts for buildCacheGB (1.9.1 S1), in the form of the ownerTests ones (lib/settings.mjs). */
export const BUILD_CACHE_ONLY = 'Only the owner can set the build cache limit, on the page or from their own terminal.';
export const BUILD_CACHE_MARK_OFF = 'Restart orch at normal priority to set the build cache limit.';
const own = (o, k) => !!o && typeof o === 'object' && !Array.isArray(o) && Object.prototype.hasOwnProperty.call(o, k);
/** The orch-wide keys a settings.set call is about (1.10.0 S1), in call order, each once: its key (read as the store
 *  reads it, String(key)), then a key among the call's own fields, args.settings and any object value of the call. A
 *  call with buildCacheGB and model holds both, so it is refused whole. */
export function heldKeys(a) {
  const out = [];
  const add = (k) => { if (ORCH_KEYS.includes(k) && !out.includes(k)) out.push(k); };
  if (!a || typeof a !== 'object') return out;
  const key = String(a.key ?? '');
  add(key);
  for (const k of Object.keys(a)) add(k);
  for (const [p, v] of Object.entries(a)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) for (const k of Object.keys(v)) {
      if (p === 'value' && key === 'tts' && k === 'provider') continue; // tts.provider is the read-aloud voice provider, not the agent CLI provider
      add(k);
    }
  }
  return out;
}
/** A settings.set call that would touch buildCacheGB, as the key or among other keys of the call. */
export const setsBuildCache = (a) => heldKeys(a).includes('buildCacheGB');

/**
 * The owner rule of every orch-wide key (1.10.0 S1, S2), before anything is stored, for every writer of one
 * (settings.set here, tts.set in lib/server.mjs setVoice). `keys` are the keys the call holds (heldKeys); `what` names
 * the call in the engine.log line of a refused tokenless sender. In order:
 *   ownerTests held: its 1.6.0 rule unchanged (its mark-off text, then its own text for everyone but the owner)
 *   a token sender or the main orch: 'Only the owner changes orch-wide settings.' (unchanged)
 *   tokenless with the agent mark off: the mark-off text (buildCacheGB's own when it is held, else the shared one)
 *   tokenless and not surely the owner (an agent, any depth, or not placed in time): the owner text, the same way
 * A bad value from an agent shell (maxDevs 0) gets the owner text, never the value rule: that comes after.
 */
export function settingsGuard(actor, keys, what = 'settings.set') {
  const named = `${what} ${keys.length ? keys.join(', ') : '(no key)'}`;
  const offline = actor?.kind === 'owner' && actor.origin === 'unmarked (agent mark off)';
  if (keys.includes('ownerTests')) {
    if (offline) throw ownerOnly(OWNER_TESTS_MARK_OFF, actor, named);
    if (!ownerSure(actor)) throw ownerOnly(OWNER_TESTS_ONLY, actor, named);
    return;
  }
  if (actor?.kind !== 'owner') throw new Error('Only the owner changes orch-wide settings.');
  const cache = keys.includes('buildCacheGB'); // 1.9.1 S1 (F211): a tokenless agent shell set buildCacheGB 1, 944 MB freed
  if (offline) throw ownerOnly(cache ? BUILD_CACHE_MARK_OFF : SETTINGS_MARK_OFF, actor, named); // its line says unmarked (S5)
  if (!ownerSure(actor)) throw ownerOnly(cache ? BUILD_CACHE_ONLY : SETTINGS_ONLY, actor, named);
}

/** What home /api/state says of this lib's settings rule (1.10.0 S6): settingsOwnerRule, every key follows the owner
 *  rule, so the page disables every orch-wide field with the agent mark off. Absent (an older engine): drawn as 1.9.1. */
export const homeFlags = () => ({ settingsOwnerRule: true });

/**
 * settings.set, the same rule in every scope (home, and a project's URL through lib/engine.mjs). The owner only, by
 * the owner rule (settingsGuard): lib/server.mjs looks up who holds every tokenless settings.set, and an agent's
 * process, a run's process or the main orch never changes a key. The refusal of a tokenless sender carries its log line.
 */
export function settingsSet(orch, a, actor) {
  const args = a && typeof a === 'object' ? a : {};
  const keys = heldKeys(args);
  // A key that is no orch-wide key is still named in the line (cut), so the line says what was tried.
  const raw = String(args.key ?? '').slice(0, 40);
  settingsGuard(actor, keys.length || !raw ? keys : [raw]);
  if (!orch) throw new Error('orch-wide settings are set on the engine');
  return orch.set(String(need(args.key, 'key')), args.value);
}

/** A project's releases (its running engine's state, else its state.json): with one, only the owner raises the major. */
function releasesOf(home, registry, id) {
  const live = registry?.get?.(id)?.store?.state;
  if (live) return live.releases ?? [];
  try { return JSON.parse(fs.readFileSync(path.join(projectDir(home, id), 'state', 'state.json'), 'utf8')).releases ?? []; } catch { return []; }
}
const exact = (text) => Object.assign(new Error(text), { exact: true });
const hhmm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
/** A new major on a project with a release (1.4.0 M1, M2): the owner only, a whole number higher than today's, and no
 *  release open. Checked in that order, each with its text; nothing changes on a refusal (the other flags of the same
 *  call neither). Returns the new major, or null when the call gives none or the project has no release (as before). */
function newMajor(rels, cur, a, actor) {
  // Any major key counts, null and '' too: a null would remove the setting and so lower the major to its default.
  if (!a.settings || typeof a.settings !== 'object' || !('major' in a.settings) || !rels.length) return null;
  const given = a.settings.major;
  if (!ownerSure(actor)) throw ownerOnly(MAJOR_ONLY_OWNER, actor, `project.update major ${cur.id}`);
  const raw = given == null ? '' : String(given).trim();
  if (!/^(0|[1-9]\d{0,2})$/.test(raw)) throw exact('--major needs a whole number from 0 to 999.');
  const want = Number(raw);
  const now = Number(cur.settings?.major ?? 1);
  if (want <= now) throw exact(`Major ${want} is not higher than this project's major ${now}: a new major must be higher.`);
  const open = rels.find((r) => IN_FLIGHT.includes(r.stage)) ?? rels.filter((r) => r.stage === 'queued').at(-1);
  if (open) throw exact(`Release ${open.id} is open (${open.stage}): drop it or let it finish before a new major.`);
  return { from: now, to: want };
}

/**
 * The home commands. `ctx.registry` is the engine's list of running projects: it learns at once about a project
 * that was made, changed or archived. `ctx.orch.set(key, value)` stores an orch-wide setting (lib/engine.mjs).
 */
export function homeApply(ctx) {
  const { cfg, registry, orch } = ctx;
  const home = cfg.home;
  const may = (actor) => { if (!ownerish(actor) && actor.kind !== 'rnd') throw new Error('only the owner or the Main agent changes projects'); };
  const handlers = {
    'project.list': () => listProjects(home).map((p) => publicProject(p, registry?.summary(p.id) ?? {})),
    'project.show': (s, a) => { const p = getProject(home, a.id) ?? notFound(a.id); return publicProject(p, registry?.summary(p.id) ?? {}); },
    'project.create': (s, a, actor) => {
      may(actor);
      // A QAQC mode given at create is the owner's too (1.7.0 M2): the Main agent and the main orch make projects, not modes.
      if (a.settings && typeof a.settings === 'object' && a.settings.qaqcMode != null && a.settings.qaqcMode !== '') {
        if (actor?.kind === 'owner' && actor.origin === 'unmarked (agent mark off)') throw Object.assign(new Error(MODE_MARK_OFF), { exact: true });
        if (!ownerSure(actor)) throw ownerOnly(QAQC_ONLY_OWNER, actor, 'project.create qaqcMode');
      }
      const p = createProject(home, a);
      registry?.refresh();
      return publicProject(p);
    },
    'project.update': (s, a, actor, x = {}) => {
      const cur = getProject(home, need(a.id, 'id')) ?? notFound(a.id);
      // The project's QAQC mode (1.7.0 M2): the owner rule of a drop, before anything else of the call. The main orch,
      // the Main agent and every agent are refused; with the agent mark off the owner gets its own text.
      const modeGiven = !!a.settings && typeof a.settings === 'object' && 'qaqcMode' in a.settings;
      if (modeGiven) {
        if (actor?.kind === 'owner' && actor.origin === 'unmarked (agent mark off)') throw Object.assign(new Error(MODE_MARK_OFF), { exact: true });
        if (!ownerSure(actor)) throw ownerOnly(QAQC_ONLY_OWNER, actor, `project.update qaqcMode ${cur.id}`);
      }
      const rels = releasesOf(home, registry, cur.id);
      if (!(a.settings && typeof a.settings === 'object' && 'major' in a.settings && rels.length)) may(actor); // with a release a major is the owner's (M1), below
      const move = newMajor(rels, { ...cur, settings: { major: cur.settings?.major ?? cfg.major ?? 1, ...cur.settings } }, a, actor);
      const p = updateProject(home, cur.id, a);
      registry?.refresh();
      // jo prints said: "Alpha's QAQC mode is now Full." (no Lead room line, no bell)
      const said = modeGiven ? `${p.name}'s QAQC mode is now ${MODE_WORD[p.settings?.qaqcMode ?? 'normal']}.` : undefined;
      if (modeGiven) x.log?.(`project.update qaqcMode ${p.settings?.qaqcMode ?? 'normal'} by owner (project ${cur.id})`);
      if (!move) return { ...publicProject(p), ...(said ? { said } : {}) };
      // M5: one Lead room line in the project (unread like other lead lines; no bell) and one engine.log line.
      const e = registry?.get?.(cur.id);
      const next = e?.store?.state ? nextMajor(e.store.state) : `${move.to}.0.0`;
      if (e?.store) { lead.say(e.store.state, `You moved ${p.name} to major ${move.to} at ${hhmm(new Date())}. The next release is ${next}.`, { kind: 'major' }); e.store.save(); }
      x.log?.(`project.update major ${move.from} -> ${move.to} by owner (project ${cur.id})`);
      return { ...publicProject(p), major: move.to, next };
    },
    // A drop is a project's command (/p/<id>/api/cmd); here every other sender gets the owner rule's text (1.4.0 D1).
    // release.mode and release.retry are project commands too; on home the owner rule's texts first (1.7.0 M4, Q7).
    'release.mode': (s, a, actor) => { if (!ownerSure(actor)) throw ownerOnly(`Only the product owner of ${String(a.version ?? '').slice(0, 40)} or the owner sets a release's QAQC mode.`, actor, 'release.mode'); throw new Error('release.mode is a project command: /p/<id>/api/cmd'); },
    'release.retry': (s, a, actor) => { if (!ownerSure(actor)) throw ownerOnly(RETRY_ONLY_OWNER, actor, 'release.retry'); throw new Error('release.retry is a project command: /p/<id>/api/cmd'); },
    'release.drop': (s, a, actor) => { if (!ownerSure(actor)) throw ownerOnly(DROP_ONLY_OWNER, actor, `release.drop ${String(a.version ?? '').slice(0, 20)}`); throw new Error('release.drop is a project command: /p/<id>/api/cmd'); },
    // The orch-wide settings: one value for every project, from the next job on. The owner only.
    'settings.set': (s, a, actor) => settingsSet(orch, a, actor),
    // Read only and holds no secret: the owner, the Main agent and every agent (by its token) may read it.
    'settings.show': (s, a, actor) => showSettings(orch, actor),
    'project.archive': (s, a, actor) => { may(actor); const p = updateProject(home, need(a.id, 'id'), { archived: a.archived !== false && a.archived !== 'false' }); registry?.refresh(); return publicProject(p); },
    'project.delete': (s, a, actor) => { if (!ownerish(actor)) throw new Error('only the owner deletes a project'); const r = deleteProject(home, need(a.id, 'id')); registry?.refresh({ gone: String(a.id) }); return r; },
    'project.order': (s, a, actor) => { may(actor); const r = orderProjects(home, Array.isArray(a.ids) ? a.ids : String(a.ids ?? '').split(',').filter(Boolean)); registry?.refresh(); return r; },
    // R&D messages live in a project (lib/commands.mjs): home's Main agent does not send them, and no one but the
    // owner decides them; the owner decides them in the sending project (/p/<id>/), where they wait (1.2.0 R1, R3).
    'lead.message': () => { throw new Error(LM_ONLY_RND); },
    'lead.list': () => { throw new Error(LM_ONLY_RND); },
    'lead.approve': (s, a, actor) => { if (actor.kind !== 'owner') throw new Error(LM_ONLY_OWNER); throw new Error('A message to a Lead room is decided in the project it came from: /p/<id>/api/cmd'); },
    'lead.reject': (s, a, actor) => { if (actor.kind !== 'owner') throw new Error(LM_ONLY_OWNER); throw new Error('A message to a Lead room is decided in the project it came from: /p/<id>/api/cmd'); },
    'project.import': (s, a, actor) => {
      // A qaqcMode in the old folder's config.json is the owner's, as at create (1.7.1 K5, F186): checked before who may
      // import at all, so every other sender (the main orch, the Main agent, any agent token or process an agent
      // started) gets the M2 text and nothing is created. Without one, the import is as before (test like ship, M3).
      const mode = a.from != null ? importConfig(a.from).qaqcMode : undefined;
      if (mode != null && mode !== '') {
        if (actor?.kind === 'owner' && actor.origin === 'unmarked (agent mark off)') throw Object.assign(new Error(MODE_MARK_OFF), { exact: true });
        if (!ownerSure(actor)) throw ownerOnly(QAQC_ONLY_OWNER, actor, 'project.import qaqcMode');
      }
      if (!ownerish(actor)) throw new Error('only the owner imports a project');
      const p = importProject(home, a);
      registry?.refresh();
      return publicProject(p);
    },
  };
  return (state, name, args = {}, actor = { kind: 'owner' }, ctx = {}) => {
    // The owner-test runner works on a project's release (1.6.0 R2 row 1): every ownerTest command here is refused.
    // A home token sent on a project's URL (the Main agent's jo there, lib/engine.mjs) is neither a QAQC agent nor a
    // developer: row 2 (its 1.8.0 text). A log asked that way gets the log's own refusal (1.6.1 E5, 1.8.0 D8 text).
    if (/^ownerTest\./.test(name)) throw Object.assign(new Error(!ctx?.viaProject ? OT_PROJECT_ONLY : name === 'ownerTest.log' ? OT_LOG_WHO : OT_ONLY_QAQC), { exact: true });
    if (handlers[name]) return handlers[name](state, args, actor, ctx);
    if (!HOME_CMDS.test(name)) throw new Error(`unknown command ${name} here: the main scope has threads (rnd.*) and projects (project.*); a project's own commands go to /p/<id>/`);
    return projectApply(state, name, args, actor, ctx);
  };
}

const need = (v, what) => { if (v == null || v === '') throw new Error(`${what} is required`); return v; };
const notFound = (id) => { throw new Error(`no project ${id}`); };
