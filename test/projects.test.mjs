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
import { createProject, deleteProject, getProject, importProject, listProjects, updateProject } from '../lib/projects.mjs';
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

test('a project\'s settings: its own over the global ones; versions start at its major', () => {
  const p = createProject(home, { name: 'Five', repo, settings: { major: 5, maxDevs: 2 } });
  const cfg = projectCfg({ ...loadConfig({ owner: 'Sam' }), home }, p);
  assert.equal(cfg.maxDevs, 2);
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
  const me = { kind: 'panth' };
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
  const send = () => once(s, 'c-1', () => apply(s, 'rnd.send', { text: 'hi' }, { kind: 'panth' }));
  const first = send();
  const again = send();
  assert.equal(s.rnd.sessions.length, 1);
  assert.equal(s.rnd.sessions[0].messages.length, 1);
  assert.equal(again.duplicate, true);
  assert.deepEqual(again.result, first.result);
  assert.equal(once(s, null, () => 7).result, 7);
});
