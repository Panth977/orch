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
import { LM_ONLY_OWNER, LM_ONLY_RND, apply as projectApply } from './commands.mjs';
import { createProject, deleteProject, getProject, importProject, listProjects, orderProjects, projectDir, publicProject, updateProject } from './projects.mjs';
import { openStore } from './store.mjs';

export function openHome(cfg) {
  const store = openStore(cfg.stateDir);
  const s = store.state;
  s.kind = 'home';
  s.rnd.folders ??= [];
  // The Main agent's memory starts from the template and then is its own.
  const mem = path.join(cfg.memoryDir, 'home.md');
  if (!fs.existsSync(mem)) {
    fs.mkdirSync(cfg.memoryDir, { recursive: true });
    const tpl = path.join(ROOT, 'templates/memory/home.md');
    fs.writeFileSync(mem, fs.existsSync(tpl) ? fs.readFileSync(tpl, 'utf8') : '');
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

/** How many releases a project has (its running engine's state, else its state.json): major is fixed after one. */
function releasesOf(home, registry, id) {
  const live = registry?.get?.(id)?.store?.state;
  if (live) return live.releases?.length ?? 0;
  try { return JSON.parse(fs.readFileSync(path.join(projectDir(home, id), 'state', 'state.json'), 'utf8')).releases?.length ?? 0; } catch { return 0; }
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
    'project.create': (s, a, actor) => { may(actor); const p = createProject(home, a); registry?.refresh(); return publicProject(p); },
    'project.update': (s, a, actor) => {
      may(actor);
      const cur = getProject(home, need(a.id, 'id')) ?? notFound(a.id);
      const major = a.settings?.major;
      if (major != null && major !== '' && Number(major) !== Number(cur.settings?.major ?? cfg.major ?? 1) && releasesOf(home, registry, cur.id)) throw new Error(`major is fixed once a release exists (${cur.id} is on major ${cur.settings?.major ?? cfg.major ?? 1})`);
      const p = updateProject(home, cur.id, a);
      registry?.refresh();
      return publicProject(p);
    },
    // The orch-wide settings: one value for every project, from the next job on. The owner only.
    'settings.set': (s, a, actor) => {
      if (actor.kind !== 'owner') throw new Error('Only the owner changes orch-wide settings.');
      if (!orch) throw new Error('orch-wide settings are set on the engine');
      return orch.set(String(need(a.key, 'key')), a.value);
    },
    // Read only and holds no secret: the owner, the Main agent and every agent (by its token) may read it.
    'settings.show': (s, a, actor) => showSettings(orch, actor),
    'project.archive': (s, a, actor) => { may(actor); const p = updateProject(home, need(a.id, 'id'), { archived: a.archived !== false && a.archived !== 'false' }); registry?.refresh(); return publicProject(p); },
    'project.delete': (s, a, actor) => { if (!ownerish(actor)) throw new Error('only the owner deletes a project'); const r = deleteProject(home, need(a.id, 'id')); registry?.refresh(); return r; },
    'project.order': (s, a, actor) => { may(actor); const r = orderProjects(home, Array.isArray(a.ids) ? a.ids : String(a.ids ?? '').split(',').filter(Boolean)); registry?.refresh(); return r; },
    // R&D messages live in a project (lib/commands.mjs): home's Main agent does not send them, and no one but the
    // owner decides them; the owner decides them in the sending project (/p/<id>/), where they wait (1.2.0 R1, R3).
    'lead.message': () => { throw new Error(LM_ONLY_RND); },
    'lead.list': () => { throw new Error(LM_ONLY_RND); },
    'lead.approve': (s, a, actor) => { if (actor.kind !== 'owner') throw new Error(LM_ONLY_OWNER); throw new Error('A message to a Lead room is decided in the project it came from: /p/<id>/api/cmd'); },
    'lead.reject': (s, a, actor) => { if (actor.kind !== 'owner') throw new Error(LM_ONLY_OWNER); throw new Error('A message to a Lead room is decided in the project it came from: /p/<id>/api/cmd'); },
    'project.import': (s, a, actor) => { if (!ownerish(actor)) throw new Error('only the owner imports a project'); const p = importProject(home, a); registry?.refresh(); return publicProject(p); },
  };
  return (state, name, args = {}, actor = { kind: 'owner' }, ctx = {}) => {
    if (handlers[name]) return handlers[name](state, args, actor);
    if (!HOME_CMDS.test(name)) throw new Error(`unknown command ${name} here: the main scope has threads (rnd.*) and projects (project.*); a project's own commands go to /p/<id>/`);
    return projectApply(state, name, args, actor, ctx);
  };
}

const need = (v, what) => { if (v == null || v === '') throw new Error(`${what} is required`); return v; };
const notFound = (id) => { throw new Error(`no project ${id}`); };
