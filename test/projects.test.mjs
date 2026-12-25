// Projects (lib/projects.mjs), the main scope's commands (lib/home.mjs), thread folders, and the outbox's
// promise: a message sent again with the same client id is applied once.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { apply } from '../lib/commands.mjs';
import { projectCfg, loadConfig, fill } from '../lib/config.mjs';
import { homeApply } from '../lib/home.mjs';
import { createProject, deleteProject, findRepoLogo, getProject, importProject, listProjects, updateProject } from '../lib/projects.mjs';
import { once } from '../lib/server.mjs';
import { newState, nextMajor } from '../lib/store.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-projects-'));
const home = path.join(tmp, 'home');
const repo = path.join(tmp, 'repo');
fs.mkdirSync(repo);
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('a project: made with its starter memory, changed, archived, then deleted (never its repository)', () => {
  const p = createProject(home, { name: 'My App!', repo, logo: '🍇', settings: { major: '3', commit: 'false' } });
  assert.equal(p.id, 'my-app');
  assert.deepEqual(p.logo, { text: '🍇' });
  assert.deepEqual(p.settings, { major: 3, commit: false });
  assert.ok(fs.existsSync(path.join(home, 'projects/my-app/memory/developer.md')), 'starter Persona Memory');
  assert.throws(() => createProject(home, { name: 'Again', repo }), /already works in/);
  assert.throws(() => createProject(home, { name: 'Nowhere', repo: path.join(tmp, 'nope') }), /no such folder/);
  assert.throws(() => updateProject(home, 'my-app', { settings: { evil: 1 } }), /unknown setting/);
  const pic = path.join(tmp, 'logo.png');
  fs.writeFileSync(pic, 'png');
  assert.equal(updateProject(home, 'my-app', { logo: pic }).logo.file, 'logo.png');
  assert.throws(() => deleteProject(home, 'my-app'), /archive/);
  updateProject(home, 'my-app', { archived: true });
  deleteProject(home, 'my-app');
  assert.equal(getProject(home, 'my-app'), null);
  assert.ok(fs.existsSync(repo), 'the repository stays');
});

test('a project\'s settings: only major, commit, ship, knowledge; the rest is orch-wide; versions start at its major', () => {
  assert.throws(() => createProject(home, { name: 'Five', repo, settings: { major: 5, maxDevs: 2 } }), { message: 'maxDevs is an orch-wide setting: set it in orch Settings (jo settings set maxDevs 2)' });
  const p = createProject(home, { name: 'Five', repo, settings: { major: 5, knowledge: 'docs/k' } });
  assert.throws(() => updateProject(home, p.id, { settings: { model: 'sonnet' } }), { message: 'model is an orch-wide setting: set it in orch Settings (jo settings set model sonnet)' });
  // an old project.json that still holds a moved key: ignored by projectCfg, the orch-wide value counts
  const old = { ...p, settings: { ...p.settings, maxDevs: 2, model: 'haiku' } };
  const cfg = projectCfg({ ...loadConfig({ owner: 'Sam', maxDevs: 3, model: 'opus' }), home }, old);
  assert.equal(cfg.maxDevs, 3);
  assert.equal(cfg.model, 'opus');
  assert.equal(cfg.knowledge, 'docs/k');
  assert.equal(cfg.stateDir, path.join(home, 'projects', p.id, 'state'));
  assert.equal(fill('{{OWNER}} builds {{PROJECT}} in {{REPO}} {{UNKNOWN}}', cfg), `Sam builds Five in ${repo} {{UNKNOWN}}`);
  const s = newState({ major: cfg.major });
  assert.equal(nextMajor(s), '5.0.0');
  updateProject(home, p.id, { archived: true });
  deleteProject(home, p.id);
});

test('home commands: the owner and the Main agent make projects; project commands do not run at home', () => {
  const run = homeApply({ cfg: { home }, registry: null });
  const s = newState();
  const p = run(s, 'project.create', { name: 'Home made', repo }, { kind: 'rnd', id: 'R1' });
  assert.equal(run(s, 'project.list', {}).length, listProjects(home).length);
  assert.throws(() => run(s, 'project.delete', { id: p.id }, { kind: 'rnd', id: 'R1' }), /only the owner/);
  assert.throws(() => run(s, 'release.start', { title: 'x' }), /unknown command/);
  assert.throws(() => run(s, 'project.create', { name: 'x', repo }, { kind: 'agent', id: 'A1', role: 'developer' }), /only the owner or the Main agent/);
  run(s, 'project.archive', { id: p.id });
  run(s, 'project.delete', { id: p.id });
});

test('P11: an empty value removes a project setting (its default again); a key not sent keeps its value', () => {
  const r = path.join(tmp, 'repo-p11');
  fs.mkdirSync(r);
  const p = createProject(home, { name: 'P eleven', repo: r, settings: { ship: 'npm run ship', knowledge: 'docs/k', major: 2, commit: false } });
  const file = () => JSON.parse(fs.readFileSync(path.join(home, 'projects', p.id, 'project.json'), 'utf8')).settings;
  // update only knowledge: ship, major and commit stay
  updateProject(home, p.id, { settings: { knowledge: 'docs/knowledge' } });
  assert.deepEqual(file(), { ship: 'npm run ship', knowledge: 'docs/knowledge', major: 2, commit: false });
  // the page's Save with Ship emptied sends '' (and the commit box): ship goes, the rest stays
  const run = homeApply({ cfg: { home }, registry: null });
  run(newState(), 'project.update', { id: p.id, settings: { ship: '', knowledge: 'docs/knowledge', commit: false } });
  assert.ok(!('ship' in file()), 'project.json has no ship');
  assert.deepEqual(file(), { knowledge: 'docs/knowledge', major: 2, commit: false });
  // knowledge and major emptied too: their defaults again
  updateProject(home, p.id, { settings: { knowledge: '', major: '' } });
  assert.deepEqual(file(), { commit: false });
  const g = { ...loadConfig(), home };
  assert.equal(projectCfg(g, getProject(home, p.id)).ship, g.ship, 'ship falls back to the default');
  assert.equal(projectCfg(g, getProject(home, p.id)).knowledge, g.knowledge, 'knowledge falls back to the default');
});

test('P12c: settings.show is read by the owner, the Main agent and every agent; the command checks who', () => {
  const settings = { model: 'sonnet', maxDevs: 4 };
  const run = homeApply({ cfg: { home }, registry: null, orch: { settings: () => settings } });
  for (const actor of [{ kind: 'owner' }, { kind: 'main' }, { kind: 'agent', id: 'A1', role: 'developer' }, { kind: 'rnd', id: 'R1' }]) assert.deepEqual(run(newState(), 'settings.show', {}, actor), settings, actor.kind);
  assert.throws(() => run(newState(), 'settings.show', {}, { kind: 'lead', id: null }), /only the owner or an agent reads the orch-wide settings/);
});

test('import: an engine that ran on its own comes in paused, with its memory and its videos', () => {
  const old = path.join(tmp, 'old-orch');
  fs.mkdirSync(path.join(old, 'state/media'), { recursive: true });
  fs.mkdirSync(path.join(old, 'memory'));
  const st = newState({ major: 5 });
  st.engine.paused = false;
  fs.writeFileSync(path.join(old, 'state/state.json'), JSON.stringify(st));
  fs.writeFileSync(path.join(old, 'state/media/q1.html'), 'video');
  fs.writeFileSync(path.join(old, 'memory/developer.md'), '# learned');
  const p = importProject(home, { from: old, name: 'Old', repo, major: 5 });
  const dir = path.join(home, 'projects', p.id);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'state/state.json'))).engine.paused, true);
  assert.equal(fs.readFileSync(path.join(dir, 'memory/developer.md'), 'utf8'), '# learned');
  assert.ok(fs.existsSync(path.join(dir, 'state/media/q1.html')));
  assert.equal(p.settings.major, 5);
});

test('thread folders: make, move into, rename, delete (the threads stay)', () => {
  const s = newState();
  const me = { kind: 'owner' };
  const a = apply(s, 'rnd.new', { title: 'one' }, me);
  apply(s, 'rnd.folder.new', { name: 'Ideas' }, me);
  assert.throws(() => apply(s, 'rnd.folder.new', { name: 'Ideas' }, me), /exists/);
  apply(s, 'rnd.move', { session: a.id, folder: 'Ideas' }, me);
  apply(s, 'rnd.folder.rename', { from: 'Ideas', to: 'Later' }, me);
  assert.equal(s.rnd.sessions[0].folder, 'Later');
  apply(s, 'rnd.move', { session: a.id, folder: 'Brand new' }, me); // moving into a new name makes the folder
  assert.deepEqual(s.rnd.folders.map((f) => f.name), ['Later', 'Brand new']);
  apply(s, 'rnd.folder.delete', { name: 'Brand new' }, me);
  assert.equal(s.rnd.sessions[0].folder, null);
  assert.throws(() => apply(s, 'rnd.move', { session: a.id, folder: 'x' }, { kind: 'agent', id: 'A1', role: 'developer' }), /only the owner/);
});

test('the outbox sends again until it gets an answer: one client id, one message', () => {
  const s = newState();
  const send = () => once(s, 'c-1', () => apply(s, 'rnd.send', { text: 'hi' }, { kind: 'owner' }));
  const first = send();
  const again = send();
  assert.equal(s.rnd.sessions.length, 1);
  assert.equal(s.rnd.sessions[0].messages.length, 1);
  assert.equal(again.duplicate, true);
  assert.deepEqual(again.result, first.result);
  assert.equal(once(s, null, () => 7).result, 7);
});

test('a fresh project: the Setup Agent thread, its key marks the setup done and picks the major', () => {
  const s = newState({ major: 1 });
  const OWNER = { kind: 'owner' };
  const a = apply(s, 'rnd.send', { text: 'set it up', setup: true }, OWNER);
  const b = apply(s, 'rnd.send', { text: 'and the branch?', setup: true }, OWNER);
  assert.equal(a.session, b.session, 'one Setup Agent thread per project');
  const ss = s.rnd.sessions.find((x) => x.id === a.session);
  assert.equal(ss.role, 'setup');
  assert.equal(ss.title, 'Setup');
  const other = apply(s, 'rnd.send', { text: 'research' }, OWNER);
  assert.notEqual(other.session, a.session);
  // a plain R&D key changes nothing; the Setup Agent's key may mark the setup done (and keep its task list)
  assert.throws(() => apply(s, 'setup.done', { major: 4 }, { kind: 'rnd', id: other.session }), /R&D changes nothing/);
  assert.throws(() => apply(s, 'setup.done', { major: 'x' }, { kind: 'rnd', id: a.session, role: 'setup' }), /major/);
  const r = apply(s, 'setup.done', { major: 4, summary: 'main, v4, 6 pages' }, { kind: 'rnd', id: a.session, role: 'setup' });
  assert.equal(r.done, true);
  assert.equal(s.major, 4);
  assert.equal(nextMajor(s), '4.0.0');
  assert.throws(() => apply(s, 'setup.reopen', {}, { kind: 'rnd', id: a.session, role: 'setup' }), /R&D changes nothing/);
  assert.equal(apply(s, 'setup.reopen', {}, OWNER).done, false);
});

test('fill knows names with an underscore; a project can be starred; a repository icon becomes the logo', () => {
  assert.equal(fill('{{PROJECT_BRIEF}} {{OWNER}}', { owner: 'Sam' }, { PROJECT_BRIEF: '/x/brief.md' }), '/x/brief.md Sam');
  const r2 = path.join(tmp, 'repo-icon');
  fs.mkdirSync(path.join(r2, 'web', 'static'), { recursive: true });
  fs.mkdirSync(path.join(r2, 'node_modules', 'x'), { recursive: true });
  fs.writeFileSync(path.join(r2, 'node_modules', 'x', 'logo.svg'), '<svg/>');
  fs.writeFileSync(path.join(r2, 'web', 'static', 'icon-512.png'), 'png');
  fs.writeFileSync(path.join(r2, 'web', 'static', 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  assert.equal(findRepoLogo(r2), path.join(r2, 'web', 'static', 'favicon.svg'));
  const p = createProject(home, { name: 'Icon App', repo: r2 });
  assert.equal(p.logo.file, 'logo.svg');
  assert.equal(updateProject(home, p.id, { starred: true }).starred, true);
  assert.equal(getProject(home, p.id).starred, true);
});

// 1.2.1 E2 (F60): starring puts a project at the end of Starred, unstarring at the top of Others; the stored order
// changes once (a second star changes nothing) and is what a fresh read (a restart) gives, through home's commands.
test('E2: star Gamma among 9 projects: last of Starred; unstar: first of Others; stored, and unchanged by a repeat', () => {
  const h = path.join(tmp, 'home-e2');
  const names = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta', 'Eta', 'Theta', 'Iota'];
  for (const name of names) {
    const r = path.join(tmp, 'e2', name);
    fs.mkdirSync(r, { recursive: true });
    createProject(h, { name, repo: r });
  }
  const run = homeApply({ cfg: { home: h } });
  const owner = { kind: 'owner' };
  run(newState(), 'project.update', { id: 'beta', starred: true }, owner);
  run(newState(), 'project.update', { id: 'alpha', starred: true }, owner);
  const shown = () => { const l = listProjects(h); return [...l.filter((p) => p.starred), '|', ...l.filter((p) => !p.starred)].map((p) => p.id ?? p); };
  assert.deepEqual(shown(), ['beta', 'alpha', '|', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta', 'iota'], 'each star goes to the end of Starred');
  run(newState(), 'project.update', { id: 'gamma', starred: true }, owner);
  assert.deepEqual(shown(), ['beta', 'alpha', 'gamma', '|', 'delta', 'epsilon', 'zeta', 'eta', 'theta', 'iota']);
  run(newState(), 'project.update', { id: 'iota', starred: true }, owner);
  assert.deepEqual(shown(), ['beta', 'alpha', 'gamma', 'iota', '|', 'delta', 'epsilon', 'zeta', 'eta', 'theta']);
  const stored = () => listProjects(h).map((p) => `${p.id}:${p.order}${p.starred ? '*' : ''}`);
  const once = stored();
  assert.deepEqual(once, ['beta:0*', 'alpha:1*', 'gamma:2*', 'iota:3*', 'delta:4', 'epsilon:5', 'zeta:6', 'eta:7', 'theta:8']);
  run(newState(), 'project.update', { id: 'gamma', starred: true }, owner);
  assert.deepEqual(stored(), once, 'starring a starred project changes nothing');
  run(newState(), 'project.update', { id: 'beta', starred: false }, owner);
  assert.deepEqual(shown(), ['alpha', 'gamma', 'iota', '|', 'beta', 'delta', 'epsilon', 'zeta', 'eta', 'theta'], 'unstarred: first of Others');
  run(newState(), 'project.update', { id: 'gamma', starred: false }, owner);
  assert.deepEqual(shown(), ['alpha', 'iota', '|', 'gamma', 'beta', 'delta', 'epsilon', 'zeta', 'eta', 'theta']);
  // What a restart reads: the project.json files themselves.
  const files = names.map((n) => JSON.parse(fs.readFileSync(path.join(h, 'projects', n.toLowerCase(), 'project.json'), 'utf8')));
  assert.deepEqual(files.sort((a, b) => a.order - b.order).map((p) => p.id), ['alpha', 'iota', 'gamma', 'beta', 'delta', 'epsilon', 'zeta', 'eta', 'theta']);
  // A manual order (drag) still wins until the next star.
  run(newState(), 'project.order', { ids: ['iota', 'alpha', 'gamma', 'beta', 'delta', 'epsilon', 'zeta', 'eta', 'theta'] }, owner);
  assert.deepEqual(shown(), ['iota', 'alpha', '|', 'gamma', 'beta', 'delta', 'epsilon', 'zeta', 'eta', 'theta']);
});
