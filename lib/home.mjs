// The main scope ("home", at /): outside every project.
//
//   Agents    the owner's Main agent, in threads (lib/rnd.mjs with roles/home.md): it answers across projects and
//             creates and sets up projects with `jo project ...`. Threads can be renamed, starred, foldered, deleted.
//   Projects  every project: its repository, logo, colour, settings; open one to get its release engine's page.
//
// Its state is a small state.json in ORCH_HOME/home/ (the same shape as a project's, mostly empty, so the page and
// lib/rnd.mjs work on both). Only the engine process writes it.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './config.mjs';
import { apply as projectApply } from './commands.mjs';
import { createProject, deleteProject, getProject, importProject, listProjects, orderProjects, publicProject, updateProject } from './projects.mjs';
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

const HOME_CMDS = /^(rnd\.|tts\.set$|todo\.)/;
const ownerish = (actor) => actor.kind === 'panth' || actor.kind === 'main';

/**
 * The home commands. `ctx.registry` is the engine's list of running projects: it learns at once about a project
 * that was made, changed or archived.
 */
export function homeApply(ctx) {
  const { cfg, registry } = ctx;
  const home = cfg.home;
  const may = (actor) => { if (!ownerish(actor) && actor.kind !== 'rnd') throw new Error('only the owner or the Main agent changes projects'); };
  const handlers = {
    'project.list': () => listProjects(home).map((p) => publicProject(p, registry?.summary(p.id) ?? {})),
    'project.show': (s, a) => { const p = getProject(home, a.id) ?? notFound(a.id); return publicProject(p, registry?.summary(p.id) ?? {}); },
    'project.create': (s, a, actor) => { may(actor); const p = createProject(home, a); registry?.refresh(); return publicProject(p); },
    'project.update': (s, a, actor) => { may(actor); const p = updateProject(home, need(a.id, 'id'), a); registry?.refresh(); return publicProject(p); },
    'project.archive': (s, a, actor) => { may(actor); const p = updateProject(home, need(a.id, 'id'), { archived: a.archived !== false && a.archived !== 'false' }); registry?.refresh(); return publicProject(p); },
    'project.delete': (s, a, actor) => { if (!ownerish(actor)) throw new Error('only the owner deletes a project'); const r = deleteProject(home, need(a.id, 'id')); registry?.refresh(); return r; },
    'project.order': (s, a, actor) => { may(actor); const r = orderProjects(home, Array.isArray(a.ids) ? a.ids : String(a.ids ?? '').split(',').filter(Boolean)); registry?.refresh(); return r; },
    'project.import': (s, a, actor) => { if (!ownerish(actor)) throw new Error('only the owner imports a project'); const p = importProject(home, a); registry?.refresh(); return publicProject(p); },
  };
  return (state, name, args = {}, actor = { kind: 'panth' }) => {
    if (handlers[name]) return handlers[name](state, args, actor);
    if (!HOME_CMDS.test(name)) throw new Error(`unknown command ${name} here: the main scope has threads (rnd.*) and projects (project.*); a project's own commands go to /p/<id>/`);
    return projectApply(state, name, args, actor);
  };
}

const need = (v, what) => { if (v == null || v === '') throw new Error(`${what} is required`); return v; };
const notFound = (id) => { throw new Error(`no project ${id}`); };
