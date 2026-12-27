// The lead's git part: commits take only the release's paths; a failed ship wakes the main orch and can be retried.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { apply } from '../lib/commands.mjs';
import { loadConfig } from '../lib/config.mjs';
import { releasePaths, syncGit } from '../lib/git.mjs';
import { newState } from '../lib/store.mjs';

const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();

function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-git-'));
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'orch@test'); git(repo, 'config', 'user.name', 'orch test');
  fs.writeFileSync(path.join(repo, 'README.md'), 'x\n');
  git(repo, 'add', '.'); git(repo, 'commit', '-q', '-m', 'start');
  return { dir, repo };
}

test('build commit takes the release paths only; staged work of others stays staged', () => {
  const { dir, repo } = scratch();
  const cfg = loadConfig({ repo, commit: true, ship: false });
  const s = newState({ major: 5 });
  s.setup = { done: true }; // release start needs setup done (1.5.0 C1)
  apply(s, 'release.start', { title: 'Core' }, { kind: 'main' });
  const r = s.releases[0];
  r.tasks = [{ id: 'T1', title: 'core', deps: [], paths: ['core/', 'missing/'], status: 'done' }];
  fs.mkdirSync(path.join(repo, 'core'));
  fs.writeFileSync(path.join(repo, 'core/a.rs'), 'fn a() {}\n');
  fs.mkdirSync(path.join(repo, 'knowledge/releases/5.0.0'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'knowledge/releases/5.0.0/index.html'), '<h1>5.0.0</h1>\n');
  fs.writeFileSync(path.join(repo, 'other.txt'), 'someone else\n');
  git(repo, 'add', 'other.txt'); // another agent staged this
  assert.deepEqual(releasePaths(cfg, r), ['core', 'knowledge/releases/5.0.0']);
  r.git = { build: { status: 'due' } };
  const [did] = syncGit(cfg, s);
  assert.equal(did.status, 'done');
  const files = git(repo, 'show', '--name-only', '--format=', r.git.build.sha).split('\n').sort();
  assert.deepEqual(files, ['core/a.rs', 'knowledge/releases/5.0.0/index.html']);
  assert.match(git(repo, 'status', '--porcelain'), /^A {2}other\.txt/m);
  assert.match(r.thread.at(-1).text, /Build committed/);
  assert.deepEqual(r.thread.filter((m) => /matches nothing/.test(m.text)).map((m) => m.text), ['Commit: T1 owns missing/, which matches nothing; nothing from it was committed.']);
  // ship with ship: false -> tag only
  r.notes = 'works';
  r.git.ship = { status: 'due' };
  syncGit(cfg, s);
  assert.equal(r.git.ship.status, 'done');
  assert.equal(git(repo, 'tag', '--list'), 'v5.0.0');
  assert.equal(r.git.ship.shipped, null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('an owned name that is not a path takes the new files it starts; others stay out', () => {
  const { dir, repo } = scratch();
  const cfg = loadConfig({ repo, commit: true, ship: false });
  const s = newState({ major: 5 });
  s.setup = { done: true }; // release start needs setup done (1.5.0 C1)
  apply(s, 'release.start', { title: 'Core' }, { kind: 'main' });
  const r = s.releases[0];
  r.tasks = [{ id: 'T1', title: 'core', deps: [], paths: ['test/outbox', 'web/icon', 'lib/a.mjs', 'gone/'], status: 'done' }];
  for (const d of ['test', 'web', 'lib', 'sub', 'gone-not']) fs.mkdirSync(path.join(repo, d));
  for (const f of ['test/outbox.test.mjs', 'web/icon-maskable-192.png', 'web/icon-maskable.svg', 'lib/a.mjs', 'test/other.test.mjs', 'stray.txt', 'gone-not/x']) fs.writeFileSync(path.join(repo, f), 'x\n');
  fs.mkdirSync(path.join(repo, 'test/outbox-dir'));
  fs.writeFileSync(path.join(repo, 'test/outbox-dir/deep.mjs'), 'x\n'); // another folder, not a name it starts
  fs.writeFileSync(path.join(repo, '.gitignore'), 'web/icon-big.png\n');
  fs.writeFileSync(path.join(repo, 'web/icon-big.png'), 'x\n'); // ignored: never taken
  assert.deepEqual(releasePaths(cfg, r).sort(), ['lib/a.mjs', 'test/outbox.test.mjs', 'web/icon-maskable-192.png', 'web/icon-maskable.svg']);
  r.git = { build: { status: 'due' } };
  syncGit(cfg, s);
  const files = git(repo, 'show', '--name-only', '--format=', r.git.build.sha).split('\n').sort();
  assert.deepEqual(files, ['lib/a.mjs', 'test/outbox.test.mjs', 'web/icon-maskable-192.png', 'web/icon-maskable.svg']);
  const left = git(repo, 'ls-files', '--others', '--exclude-standard').split('\n').sort();
  assert.deepEqual(left, ['.gitignore', 'gone-not/x', 'stray.txt', 'test/other.test.mjs', 'test/outbox-dir/deep.mjs']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('S5c: an owned path that matches nothing gets one thread note at commit; the commit goes on', () => {
  const { dir, repo } = scratch();
  const cfg = loadConfig({ repo, commit: true, ship: false });
  const s = newState({ major: 5 });
  s.setup = { done: true }; // release start needs setup done (1.5.0 C1)
  apply(s, 'release.start', { title: 'Core' }, { kind: 'main' });
  const r = s.releases[0];
  r.tasks = [
    { id: 'T1', title: 'core', deps: [], paths: ['core/'], status: 'done' },
    { id: 'T2', title: 'other', deps: [], paths: ['lib/a.mjs'], status: 'done' },
    { id: 'T3', title: 'commit', deps: [], paths: ['test/page', 'README.md', 'web/icon'], status: 'done' },
    { id: 'T4', title: 'again', deps: [], paths: ['test/page'], status: 'done' }, // the same path: one note, for the first task
  ];
  for (const d of ['core', 'lib', 'test', 'web']) fs.mkdirSync(path.join(repo, d));
  fs.writeFileSync(path.join(repo, 'core/a.rs'), 'x\n');
  fs.writeFileSync(path.join(repo, 'lib/a.mjs'), 'x\n');
  fs.writeFileSync(path.join(repo, 'test/page-render.test.mjs'), 'x\n'); // test/page starts it: matches
  const missing = [];
  releasePaths(cfg, r, missing);
  assert.deepEqual(missing, [{ task: 'T3', path: 'web/icon' }]);
  fs.rmSync(path.join(repo, 'test/page-render.test.mjs')); // now test/page matches nothing
  r.git = { build: { status: 'due' } };
  const [did] = syncGit(cfg, s);
  assert.equal(did.status, 'done');
  const notes = r.thread.filter((m) => m.by === 'lead' && /matches nothing/.test(m.text)).map((m) => m.text);
  assert.deepEqual(notes, [
    'Commit: T3 owns test/page, which matches nothing; nothing from it was committed.',
    'Commit: T3 owns web/icon, which matches nothing; nothing from it was committed.',
  ]);
  assert.deepEqual(git(repo, 'show', '--name-only', '--format=', r.git.build.sha).split('\n').sort(), ['core/a.rs', 'lib/a.mjs'], 'the commit went on');
  assert.match(r.thread.at(-1).text, /^Build committed/);
  // The ship commit does not say it again.
  r.notes = 'works';
  r.git.ship = { status: 'due' };
  syncGit(cfg, s);
  assert.equal(r.git.ship.status, 'done');
  assert.equal(r.thread.filter((m) => /matches nothing/.test(m.text)).length, 2);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a ship that fails wakes the main orch once; jo release git retries it', () => {
  const { dir, repo } = scratch();
  const cfg = loadConfig({ repo, commit: true, ship: 'git push nowhere HEAD' });
  const s = newState({ major: 5 });
  s.setup = { done: true }; // release start needs setup done (1.5.0 C1)
  apply(s, 'release.start', { title: 'Core' }, { kind: 'main' });
  const r = s.releases[0];
  r.git = { ship: { status: 'due' } };
  syncGit(cfg, s);
  assert.equal(r.git.ship.status, 'failed');
  assert.ok(r.git.ship.error);
  assert.equal(s.escalations.filter((e) => e.key === 'git:5.0.0:ship').length, 1);
  syncGit(cfg, s); // not due any more: nothing runs again
  assert.equal(s.escalations.length, 1);
  assert.throws(() => apply(s, 'release.git', { release: '5.0.0', step: 'ship' }, { kind: 'agent', id: 'A1', role: 'developer' }), /main orch/);
  apply(s, 'release.git', { release: '5.0.0', step: 'ship' }, { kind: 'main' });
  assert.equal(r.git.ship.status, 'due');
  syncGit({ ...cfg, ship: false }, s); // the fix: ship to nowhere removed
  assert.equal(r.git.ship.status, 'done');
  assert.equal(git(repo, 'tag', '--list'), 'v5.0.0'); // the tag from the first try is kept, not duplicated
  fs.rmSync(dir, { recursive: true, force: true });
});

test('commit off: nothing happens', () => {
  const s = newState({ major: 5 });
  s.setup = { done: true }; // release start needs setup done (1.5.0 C1)
  apply(s, 'release.start', { title: 'Core' }, { kind: 'main' });
  s.releases[0].git = { build: { status: 'due' } };
  assert.deepEqual(syncGit(loadConfig({ commit: false }), s), []);
  assert.equal(s.releases[0].git.build.status, 'due');
});
