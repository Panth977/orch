#!/usr/bin/env node
// PreToolUse hook of the R&D agent (lib/rnd.mjs): it edits in its own clone, never in the repository the
// release team works in. Its own memory file ($RND_MEMORY) is the one exception. Exit 2 = refused.
import fs from 'node:fs';
import path from 'node:path';

let input = '';
for await (const c of process.stdin) input += c;
let j = {};
try { j = JSON.parse(input); } catch {}
const i = j.tool_input ?? j.toolCall?.args ?? {};
const f = i.file_path ?? i.notebook_path ?? i.Path ?? i.TargetFile ?? i.AbsolutePath;
if (!f) process.exit(0);
const real = (p) => { let x = path.resolve(p); const tail = []; while (!fs.existsSync(x) && path.dirname(x) !== x) { tail.unshift(path.basename(x)); x = path.dirname(x); } return path.join(fs.realpathSync(x), ...tail); };
const target = real(f);
const inside = (dir) => { const d = real(dir); return target === d || target.startsWith(d + path.sep); };
const repo = process.env.RND_REPO;
if (process.env.RND_MEMORY && target === real(process.env.RND_MEMORY)) process.exit(0);
if (process.env.RND_CLONE && inside(process.env.RND_CLONE)) process.exit(0);
if (repo && inside(repo)) {
  const reason = `R&D edits only in its own clone: ${process.env.RND_CLONE} (git clone ${repo} there first). ${f} is the release team's repository; read it, do not change it.`;
  if (j.hookEventName) {
    process.stdout.write(JSON.stringify({ decision: 'deny', reason }));
    process.exit(0);
  }
  process.stderr.write(reason);
  process.exit(2);
}
process.exit(0);
