// The lead's git part (a script, no AI). Every release is committed; a release
// that is achieved is tagged and shipped ("pushed to prod").
//
//   build done (stage qaqc)  -> commit "<project> <v>: <title>" with the release's task paths + its documents
//                               (QAQC reviews that commit: `git show <sha>`)
//   achieved                 -> commit the Product Knowledge update, tag v<v>, run cfg.ship
//
// The working tree is shared with other agents and with the owner, so a commit only
// ever takes the paths the release owns (`git commit -- <paths>`), never `-a`.
// flow.mjs marks the work as due (r.git.build / r.git.ship = { status: 'due' });
// the engine calls syncGit() each tick, before it starts new agents.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { escalate } from './flow.mjs';
import { event } from './store.mjs';
import * as lead from './lead.mjs';

const git = (cfg, args, opts = {}) => execFileSync('git', args, { cwd: cfg.repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000, ...opts }).trim();

/** The paths a release owns: every task's paths and its documents folder. Those that exist, and for an owned
 * name that is not itself a path (test/outbox, web/icon) the new or changed files it starts in the same folder
 * (test/outbox.test.mjs, web/icon-maskable-192.png). In 1.0.0 six new tests and three icons owned that way stayed
 * out of the build commit. A path with a trailing slash is a folder, never a prefix. */
export function releasePaths(cfg, r) {
  const k = cfg.knowledge ?? 'knowledge';
  const all = [...new Set([...r.tasks.flatMap((t) => t.paths ?? []), `${k}/releases/${r.id}`])];
  const out = [];
  let changed;
  for (const raw of all) {
    const p = String(raw).replace(/^\/+|\/+$/g, '');
    if (!p || p.split('/').includes('..')) continue;
    if (fs.existsSync(path.join(cfg.repo, p))) { out.push(p); continue; }
    if (/\/$/.test(raw)) continue;
    changed ??= changedFiles(cfg);
    for (const f of changed) if (f.startsWith(p) && !f.slice(p.length).includes('/')) out.push(f);
  }
  return [...new Set(out)];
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
  git(cfg, ['commit', '--no-verify', '-q', '-m', message, '--', ...paths]);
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
    if (!g) continue;
    if (g.build?.status === 'due') did.push(step(state, r, 'build', () => {
      const sha = commitPaths(cfg, releasePaths(cfg, r), `${cfg.name ?? "release"} ${r.id}: ${r.title}\n\n${r.kind === 'patch' ? `Patch of ${r.parent}. ` : ''}${r.tasks.length} task(s): ${r.tasks.map((t) => t.id).join(', ')}. Committed by the orch lead when the build was done; QAQC reviews this commit.`);
      lead.post(state, r, sha ? `Build committed: ${sha.slice(0, 9)}. QAQC: review it with \`git show ${sha.slice(0, 9)}\`.` : 'Nothing new to commit for the build.');
      return { sha };
    }));
    if (g.ship?.status === 'due') did.push(step(state, r, 'ship', () => {
      const k = cfg.knowledge ?? 'knowledge';
      const sha = commitPaths(cfg, [k, ...releasePaths(cfg, r)].filter((p, i, a) => a.indexOf(p) === i && fs.existsSync(path.join(cfg.repo, p))), `${cfg.name ?? "release"} ${r.id} achieved: Product Knowledge\n\n${r.notes ?? ''}`.trim()) ?? git(cfg, ['rev-parse', 'HEAD']);
      const tag = `v${r.id}`;
      const tags = git(cfg, ['tag', '--list', tag]);
      if (!tags) git(cfg, ['tag', '-a', tag, '-m', `${cfg.name ?? "Release"} ${r.id}: ${r.title}`, sha]);
      const cmd = shipCommand(cfg);
      let shipped = null;
      if (cmd) {
        execFileSync('sh', ['-c', cmd], { cwd: cfg.repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 600_000, env: { ...process.env, JO_VERSION: r.id, JO_TAG: tag, JO_SHA: sha } });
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
