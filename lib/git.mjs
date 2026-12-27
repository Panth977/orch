// The lead's git part (a script, no AI). Every release is committed; a release
// that is achieved is tagged and shipped ("pushed to prod").
//
//   build done (stage qaqc)  -> commit "<project> <v>: <title>" with the release's task paths + its documents
//                               (QAQC reviews that commit: `git show <sha>`)
//   achieved                 -> commit the Product Knowledge update, tag v<v>, run cfg.ship
//
// The working tree is shared with other agents and with the owner, so a commit only
// ever takes the paths the release owns (`git commit -- <paths>`), never `-a`. A repository with no git email of its
// own gets the orch-wide commitAuthor (default orch <orch@noreply.invalid>), read from cfg at each commit, so a
// change on home Settings reaches the next commit without a restart.
// flow.mjs marks the work as due (r.git.build / r.git.ship = { status: 'due' });
// the engine calls syncGit() each tick, before it starts new agents.
import fs from 'node:fs';
import path from 'node:path';
import { escalate } from './flow.mjs';
import { execMarked } from './runner.mjs';
import { usableAuthor } from './settings.mjs';
import { event } from './store.mjs';
import * as lead from './lead.mjs';

// Every git command and the ship command run with the agent mark (lib/runner.mjs execMarked, 1.3.0 G1f): agents write
// what they run (.git/hooks, core.fsmonitor and other config commands, package.json scripts, the ship command), so a
// tokenless R&D decision from any of it, at any depth, is refused like an agent's. The commit itself goes on.
const git = (cfg, args, opts = {}) => execMarked('git', args, { cwd: cfg.repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000, ...opts }).trim();

/** The commit a set-up version stands on (jo setup done --from, 1.2.8 F1, F2, F5): the commit tag v<version> points to
 *  (peeled, never the tag object), else HEAD; null when the repository has no commit (or is not one). The version is
 *  checked by the caller first (digits and dots only) and goes to git as one argument, never through a shell. */
export function versionCommit(repo, version) {
  const read = (ref) => {
    try { return git({ repo }, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { timeout: 15_000 }); } catch { return null; }
  };
  const sha = read(`refs/tags/v${version}`) ?? read('HEAD');
  return sha && /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(sha) ? sha : null;
}

/** The paths a release owns: every task's paths and its documents folder. Those that exist, and for an owned
 * name that is not itself a path (test/outbox, web/icon) the new or changed files it starts in the same folder
 * (test/outbox.test.mjs, web/icon-maskable-192.png). In 1.0.0 six new tests and three icons owned that way stayed
 * out of the build commit. A path with a trailing slash is a folder, never a prefix.
 * `missing`, when given, gets { task, path } for each task path that matched nothing (1.1.0 S5c). */
export function releasePaths(cfg, r, missing = null) {
  const k = cfg.knowledge ?? 'knowledge';
  const owned = new Map(); // the path as the task wrote it -> the first task that owns it
  for (const t of r.tasks) for (const p of t.paths ?? []) if (!owned.has(String(p))) owned.set(String(p), t.id);
  const doc = `${k}/releases/${r.id}`;
  if (!owned.has(doc)) owned.set(doc, null);
  const out = [];
  let changed;
  for (const [raw, task] of owned) {
    const before = out.length;
    const p = raw.replace(/^\/+|\/+$/g, '');
    if (p && !p.split('/').includes('..')) {
      if (fs.existsSync(path.join(cfg.repo, p))) out.push(p);
      else if (!/\/$/.test(raw)) {
        changed ??= changedFiles(cfg);
        for (const f of changed) if (f.startsWith(p) && !f.slice(p.length).includes('/')) out.push(f);
      }
    }
    if (out.length === before && task && missing) missing.push({ task, path: raw });
  }
  return [...new Set(out)];
}

/** Who signs the lead's commits and tags: git's own identity when it has a user.email (repository, global or
 * system, set by a person), else the orch-wide commitAuthor for author and committer. Never the identity git makes
 * up from the login and the machine name (1.1.0 S2). Returns the env for git, or undefined for git's own. */
export function identityEnv(cfg) {
  // Only exit 1 means no email; a timeout or a broken config fails the commit rather than sign it with the default.
  try { if (git(cfg, ['config', '--get', 'user.email'])) return undefined; } catch (e) { if (e.status !== 1) throw e; }
  const a = usableAuthor(cfg.commitAuthor);
  return { ...process.env, GIT_AUTHOR_NAME: a.name, GIT_AUTHOR_EMAIL: a.email, GIT_COMMITTER_NAME: a.name, GIT_COMMITTER_EMAIL: a.email };
}

/** Files git sees as new (not ignored) or changed in the working tree, relative to the repository. */
function changedFiles(cfg) {
  try { return git(cfg, ['ls-files', '-z', '--others', '--modified', '--exclude-standard']).split('\0').filter((f) => f && fs.existsSync(path.join(cfg.repo, f))); } catch { return []; }
}

/** Commit only these paths. Returns the new sha, or null when nothing changed. */
export function commitPaths(cfg, paths, message) {
  if (!paths.length) return null;
  git(cfg, ['add', '-A', '--', ...paths]);
  try { git(cfg, ['diff', '--cached', '--quiet', '--', ...paths]); return null; } catch { /* exit 1: there are changes */ }
  git(cfg, ['commit', '--no-verify', '-q', '-m', message, '--', ...paths], { env: identityEnv(cfg) });
  return git(cfg, ['rev-parse', 'HEAD']);
}

export function shipCommand(cfg) {
  if (cfg.ship === false || cfg.ship === null) return null;
  return cfg.ship;
}

/** Does the git work flow.mjs marked as due. Returns what it did (the tests read it). */
export function syncGit(cfg, state) {
  const did = [];
  if (!cfg.commit) return did;
  for (const r of state.releases) {
    const g = r.git;
    if (!g || r.stage === 'dropped') continue; // a dropped release changes nothing in git, a due step neither (1.4.0 D4)
    if (g.build?.status === 'due') did.push(step(state, r, 'build', () => {
      // An owned path that matches nothing (an old task, a deleted file) is said once in the thread, after the commit
      // went in (a failed commit tried again says it once); the commit goes on.
      const missing = [];
      const paths = releasePaths(cfg, r, missing);
      const sha = commitPaths(cfg, paths, `${cfg.name ?? "release"} ${r.id}: ${r.title}\n\n${r.kind === 'patch' ? `Patch of ${r.parent}. ` : ''}${r.tasks.length} task(s): ${r.tasks.map((t) => t.id).join(', ')}. Committed by the orch lead when the build was done; QAQC reviews this commit.`);
      for (const m of missing) lead.post(state, r, `Commit: ${m.task} owns ${m.path}, which matches nothing; nothing from it was committed.`);
      lead.post(state, r, sha ? `Build committed: ${sha.slice(0, 9)}. QAQC: review it with \`git show ${sha.slice(0, 9)}\`.` : 'Nothing new to commit for the build.');
      return { sha };
    }));
    if (g.ship?.status === 'due') did.push(step(state, r, 'ship', () => {
      const k = cfg.knowledge ?? 'knowledge';
      const sha = commitPaths(cfg, [k, ...releasePaths(cfg, r)].filter((p, i, a) => a.indexOf(p) === i && fs.existsSync(path.join(cfg.repo, p))), `${cfg.name ?? "release"} ${r.id} achieved: Product Knowledge\n\n${r.notes ?? ''}`.trim()) ?? git(cfg, ['rev-parse', 'HEAD']);
      const tag = `v${r.id}`;
      const tags = git(cfg, ['tag', '--list', tag]);
      if (!tags) git(cfg, ['tag', '-a', tag, '-m', `${cfg.name ?? "Release"} ${r.id}: ${r.title}`, sha], { env: identityEnv(cfg) });
      const cmd = shipCommand(cfg);
      let shipped = null;
      if (cmd) {
        execMarked('sh', ['-c', cmd], { cwd: cfg.repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 600_000, env: { ...process.env, JO_VERSION: r.id, JO_TAG: tag, JO_SHA: sha } });
        shipped = new Date().toISOString();
      }
      lead.post(state, r, `${r.id} committed (${sha.slice(0, 9)}), tagged ${tag}${shipped ? ' and shipped' : ''}.`);
      return { sha, tag, shipped, cmd };
    }));
  }
  return did;
}

function step(state, r, which, fn) {
  const g = r.git[which];
  try {
    Object.assign(g, fn(), { status: 'done', at: new Date().toISOString(), error: null });
    event(state, 'git', which === 'build' ? `${r.id} build committed${g.sha ? ` ${g.sha.slice(0, 9)}` : ' (nothing new)'}` : `${r.id} tagged ${g.tag}${g.shipped ? ' and shipped' : ''}`, { release: r.id });
  } catch (e) {
    const msg = String(e.stderr || e.message || e).trim().split('\n').slice(-3).join(' ').slice(0, 400);
    Object.assign(g, { status: 'failed', at: new Date().toISOString(), error: msg });
    escalate(state, `git:${r.id}:${which}`, `${r.id} ${which === 'build' ? 'commit' : 'tag and ship'} failed: ${msg}`, { release: r.id });
  }
  return { release: r.id, which, ...g };
}

/** True when git sees changes under any of these paths that are not committed (jo release drop's thread line, 1.4.0
 *  D9). Read only; false when there are no paths or git cannot tell. */
export function uncommitted(repo, paths) {
  const ps = [...new Set(paths.map((p) => String(p).replace(/^\/+/, '')).filter((p) => p && !p.split('/').includes('..')))];
  if (!repo || !ps.length) return false;
  try { return git({ repo }, ['status', '--porcelain', '--untracked-files=all', '--', ...ps], { timeout: 15_000 }) !== ''; } catch { return false; }
}
