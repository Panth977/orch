#!/usr/bin/env node
// Stands in for the claude CLI. FAKE_PLAN (a JSON file) lists what each call does, in order:
//   "done" | "failed" | "waiting" | "crash" | "crash429" | "hang" | "rate" | "billing"
//   "live"      runs FAKE_LIVE_MS (default 30 s) reading its input, then gives its result and waits for more input
//               like Claude Code does with --input-format stream-json (the engine ends it)
//   "livetool"  the same, and at FAKE_TOOL_MS (default 1 s) it calls a tool: it runs the PostToolUse hook of its
//               --settings, as Claude Code would, and records what the hook gave
// A step may be an object: { do: "live", ms: 5000, toolMs: 2000, status: "waiting", id: "S1", jo: [["roadmap", "set", "--n", "1"]] }
// (jo: commands it runs with its own token just before its result, as an agent does its job). The plan's "by" lists
// steps per session (<project or home>-<A1 | R1>) ahead of the shared "steps".
// A stand-in that waits ("live", "livetool", "hang") exits once the engine that started it is gone (its parent
// changed): engine shutdown leaves sessions running to adopt them, so none may outlive its test (1.3.1 T7).
// Every input line it reads (the prompt too) is appended with its time to <FAKE_PLAN>.<session>.inputs.jsonl, so a
// test sees what reached the session and when (1.3.0 A1-A3).
// Started with --input-format stream-json (every session since 1.3.0), its prompt is the first line of its stdin.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// The plan is shared by every stand-in of a test (8 QAQC stand-ins of 4 projects in qaqc-grading): each takes its step
// under a lock and writes the plan back through a rename, so no reader ever sees a half-written file and no two take
// the same step. Before 1.6.2 they read, shifted and writeFileSync'd it with neither, and two at once tore it: 26 run
// logs ended in a JSON SyntaxError and every QAQC stand-in crashed 4 times (1.6.1 F178).
// The lock is one token file inside the folder <plan>.locks, moved only by rename, which either moves the very file it
// names or fails: "free" while nobody holds it, "held.<u>" while a stand-in holds it, "commit.<u>" while its new plan
// (new.<u> in the same folder) goes in. <u> is pid.time.random, unique to one take and never used again. A take renames
// free to held.<u>; the holder writes new.<u>, renames held.<u> to commit.<u> (its commit point), renames new.<u> over
// the plan and commit.<u> back to free. A token whose holder pid is gone, or older than STALE_MS, is taken over by
// renaming exactly that name back to free (a commit is first finished: new.<u> goes over the plan). So a takeover moves
// only the token it judged stale, never one made after it: 1.6.2 read the holder pid of <plan>.lock, later saw it gone
// and unlinked whatever <plan>.lock was there by then, a lock a live stand-in had just made, so two held it and the 64
// step case lost steps in 2 of 40 runs (1.6.2 F184). A holder that was taken over finds its held.<u> gone at its commit
// rename, writes nothing and tries again. The folder is made once, with its free token inside, under a temp name and
// renamed in whole. Every read and lock is retried until FAKE_PLAN_WAIT_MS (default 60 s), then the stand-in fails with
// one line naming the plan. Tests that change the plan while stand-ins run use updatePlan too.
// Tests only: FAKE_PLAN_RACE_MS (whole ms 0 to 5000, else 0) pauses inside a takeover, after the stand-in has read a
// holder's token name and before it judges that holder and takes the token over: the whole span F184 lay in (a pause
// only after the alive check almost never meets a dead holder, so it hid the 1.6.2 bug: 3 of 3 runs passed);
// FAKE_PLAN_HOLD "take:<ms>" or "commit:<ms>" (ms 0 to 600000) pauses while holding the lock (after the take, or after
// the commit rename) so a test can kill a holder there.
const STALE_MS = 10_000;
const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const wholeMs = (v, max) => (/^\d{1,7}$/.test(v ?? '') && Number(v) <= max ? Number(v) : 0);
const RACE_MS = wholeMs(process.env.FAKE_PLAN_RACE_MS, 5000);
const HOLD = /^(take|commit):(\d{1,7})$/.exec(process.env.FAKE_PLAN_HOLD ?? '');
const hold = (at) => { if (HOLD?.[1] === at) nap(wholeMs(HOLD[2], 600_000)); };
const gone = (e) => { if (e.code !== 'ENOENT') throw e; };
export class PlanError extends Error {}
let takes = 0;
const LOADED = Date.now();

function lockDir(file) {
  const dir = `${file}.locks`;
  if (fs.existsSync(dir)) return dir;
  const tmp = `${dir}.${process.pid}.${Math.random().toString(36).slice(2)}.new`;
  fs.mkdirSync(tmp);
  fs.writeFileSync(path.join(tmp, 'free'), '');
  try { fs.renameSync(tmp, dir); } catch (e) { fs.rmSync(tmp, { recursive: true, force: true }); if (e.code !== 'EEXIST' && e.code !== 'ENOTEMPTY') throw e; }
  return dir;
}
// Takes the token; returns its <u>.
function take(file, dir, deadline) {
  for (;;) {
    const u = `${process.pid}.${Date.now()}.${(++takes).toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    try { fs.renameSync(path.join(dir, 'free'), path.join(dir, `held.${u}`)); return u; } catch (e) { gone(e); }
    for (const name of fs.readdirSync(dir)) {
      const m = /^(held|commit)\.((\d+)\.(\d+)\.[0-9a-z]+)$/.exec(name);
      if (!m || (Number(m[3]) === process.pid && Number(m[4]) >= LOADED)) continue; // its own live take; an older one is a reused pid's
      if (RACE_MS) nap(RACE_MS);
      if (alive(Number(m[3])) && Date.now() - Number(m[4]) <= STALE_MS) continue;
      if (m[1] === 'commit') try { fs.renameSync(path.join(dir, `new.${m[2]}`), file); } catch (e) { gone(e); }
      try { fs.renameSync(path.join(dir, name), path.join(dir, 'free')); } catch (e) { gone(e); continue; }
      if (m[1] === 'held') try { fs.unlinkSync(path.join(dir, `new.${m[2]}`)); } catch {}
    }
    if (Date.now() > deadline) throw new PlanError(`could not lock ${file}`);
    nap(5 + Math.random() * 20);
  }
}
// Changes the plan in place: fn(plan) edits it and may return a value, which updatePlan returns. A plan that does not
// exist throws ENOENT at once, as before 1.6.2 (owner-test tests point FAKE_PLAN at no-plan.json); one that does not
// parse is read again until the limit, then a PlanError naming the file.
export function updatePlan(file, fn, waitMs = Number(process.env.FAKE_PLAN_WAIT_MS ?? 60_000)) {
  const deadline = Date.now() + waitMs;
  fs.statSync(file);
  const dir = lockDir(file);
  for (;;) {
    const u = take(file, dir, deadline);
    const at = (k) => path.join(dir, `${k}.${u}`);
    const free = () => { try { fs.renameSync(at('held'), path.join(dir, 'free')); } catch (e) { gone(e); } };
    hold('take');
    let st, err, r;
    try { st = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { err = e; }
    if (!err) {
      try { r = fn(st); fs.writeFileSync(at('new'), JSON.stringify(st)); } catch (e) { free(); throw e; }
      let lost = false;
      try { fs.renameSync(at('held'), at('commit')); } catch (e) { gone(e); lost = true; }
      if (!lost) {
        hold('commit');
        try { fs.renameSync(at('new'), file); } catch (e) { gone(e); } // gone: a stand-in that judged this commit stale put it in
        try { fs.renameSync(at('commit'), path.join(dir, 'free')); } catch (e) { gone(e); }
        return r;
      }
      try { fs.unlinkSync(at('new')); } catch {} // taken over as stale before the commit: nothing written, try again
      if (Date.now() > deadline) throw new PlanError(`could not lock ${file}`);
      continue;
    }
    free();
    if (err.code === 'ENOENT') throw err;
    if (Date.now() > deadline) throw new PlanError(`cannot read the plan ${file}: ${err.message}`);
    nap(20 + Math.random() * 30);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await main();

async function main() {
  const plan = process.env.FAKE_PLAN;
  const args = process.argv.slice(2);
  const streamed = args[args.indexOf('--input-format') + 1] === 'stream-json';
  const who = `${process.env.JO_PROJECT || 'home'}-${process.env.JO_AGENT ?? process.env.JO_RND ?? 'x'}`;
  const record = (kind, text) => fs.appendFileSync(`${plan}.${who}.inputs.jsonl`, `${JSON.stringify({ at: Date.now(), kind, text })}\n`);
  const textOf = (line) => { try { const j = JSON.parse(line); return (j.message?.content ?? []).map((c) => c.text ?? '').join(''); } catch { return line; } };

  // The engine that started it: once the parent changes, it is gone. A parent of 1 at the start is gone too: an engine
  // stopped while node was still starting this stand-in (a loaded machine) leaves it to launchd before it can look.
  const parent = process.ppid;
  const gone = () => process.ppid !== parent || process.ppid === 1;
  // It ends by SIGKILL, never process.exit: an fs.read on its FIFO stdin waits in a thread of the pool, and while one
  // waits process.exit does not end the process, so a stand-in whose engine stopped before its first line lived on
  // with ppid 1 (1.3.2 F158: 5 of 5 alive 15 s later). A kill ends it whatever read is waiting.
  const quit = () => process.kill(process.pid, 'SIGKILL');
  const orphanWatch = () => { if (gone()) quit(); return setInterval(() => { if (gone()) quit(); }, 500); };
  // The first input line, read before anything else (the engine writes it right after the start). Read without
  // blocking this thread, with the parent watched meanwhile: its stdin is its own read-write end of a FIFO, so a sync read
  // never ends when the engine is stopped before it writes the line, and that stand-in outlived its engine by more than
  // 30 s under load (1.3.2 C3a, setup-gate 'no stand-in outlives its engine').
  let rest = Buffer.alloc(0);
  const readLine = () => new Promise((resolve) => {
    const buf = Buffer.alloc(65_536);
    const watch = orphanWatch();
    const done = (l) => { clearInterval(watch); resolve(l); };
    const next = () => {
      const i = rest.indexOf(10);
      if (i >= 0) { const l = rest.subarray(0, i).toString('utf8'); rest = rest.subarray(i + 1); return done(l); }
      fs.read(0, buf, 0, buf.length, null, (e, n) => {
        if (e?.code === 'EAGAIN') return setTimeout(next, 50);
        if (e || !n) return done(null);
        rest = Buffer.concat([rest, buf.subarray(0, n)]);
        next();
      });
    };
    next();
  });
  const prompt = streamed ? textOf((await readLine()) ?? '') : args[args.indexOf('-p') + 1];
  if (streamed) record('prompt', prompt);

  let st, spec;
  try {
    [st, spec] = updatePlan(plan, (p) => {
      const mine = p.by?.[who];
      const x = mine?.length ? mine.shift() : (p.steps[p.i++] ?? 'done');
      const sp = typeof x === 'object' ? x : { do: x };
      p.calls.push({ args, prompt, agent: process.env.JO_AGENT ?? process.env.JO_RND, who, step: sp.do, ...(sp.id ? { id: sp.id } : {}) });
      return [p, sp];
    });
  } catch (e) {
    if (!(e instanceof PlanError)) throw e;
    process.stderr.write(`fake-claude: ${e.message}\n`);
    process.exit(2);
  }
  const step = spec.do;
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
  out({ type: 'assistant', message: { content: [{ type: 'text', text: `fake ${step}` }] } });
  const JO = path.join(path.dirname(fileURLToPath(import.meta.url)), '../bin/jo.mjs');
  // Each call only while its engine is there: a stand-in whose engine stopped exits instead of waiting on jo.
  const runJo = () => { for (const a of spec.jo ?? []) { if (gone()) quit(); try { execFileSync(process.execPath, [JO, ...a], { env: process.env, stdio: 'ignore', timeout: 30_000 }); } catch {} } };
  const result = (status = spec.status ?? 'done') => runJo() ?? out({ type: 'result', is_error: false, total_cost_usd: 0.5, result: `fake ${status}`, structured_output: { status, summary: `fake ${status}`, ...(status === 'waiting' && spec.question ? { question_id: spec.question } : {}) } });

  if (step === 'live' || step === 'livetool') {
    // Every later input line, as it comes (a thread of the pool, so the timers below still run).
    const buf = Buffer.alloc(65_536);
    const more = () => fs.read(0, buf, 0, buf.length, null, (e, n) => {
      if (e || !n) return;
      rest = Buffer.concat([rest, buf.subarray(0, n)]);
      for (let i = rest.indexOf(10); i >= 0; i = rest.indexOf(10)) { record('input', textOf(rest.subarray(0, i).toString('utf8'))); rest = rest.subarray(i + 1); }
      more();
    });
    more();
    if (step === 'livetool') setTimeout(() => {
      out({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'true' } }] } });
      const hooks = JSON.parse(args[args.indexOf('--settings') + 1] ?? '{}').hooks?.PostToolUse ?? [];
      for (const h of hooks.flatMap((x) => x.hooks ?? [])) {
        let got = '';
        try { got = execFileSync('/bin/sh', ['-c', h.command], { encoding: 'utf8', timeout: 15_000, env: process.env }); } catch {}
        record('hook', got.trim());
      }
    }, Number(spec.toolMs ?? process.env.FAKE_TOOL_MS ?? 1000));
    setTimeout(() => result(), Number(spec.ms ?? process.env.FAKE_LIVE_MS ?? 30_000));
    orphanWatch(); // waits for input until the engine ends it
  } else if (step === 'hang') orphanWatch();
  else if (step === 'crash') process.exit(3);
  else if (step === 'crash429') { out({ type: 'system', subtype: 'api_retry', uuid: '8569e04c-034a-429d-a184-92a01b45ecb7' }); process.exit(3); }
  else if (step === 'billing') { out({ type: 'result', is_error: true, api_error_status: 403, result: "Claude Code can't use your Claude subscription, usually because a payment is past due" }); process.exit(1); }
  else if (step === 'expired') { out({ type: 'result', is_error: true, result: 'Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login` to sign in again' }); process.exit(1); }
  else if (step === 'offline') { out({ type: 'result', is_error: true, result: "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)" }); process.exit(1); }
  else if (step === 'rate') { out({ type: 'result', is_error: true, result: 'Claude usage limit reached' }); process.exit(1); }
  else runJo() ?? out({ type: 'result', is_error: false, total_cost_usd: 0.5, structured_output: { status: step, summary: `fake ${step}`, ...(step === 'waiting' ? { question_id: st.question ?? 'Q1' } : {}) } });
}
