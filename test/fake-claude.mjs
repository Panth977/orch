#!/usr/bin/env node
// Stands in for the claude CLI. FAKE_PLAN (a JSON file) lists what each call does, in order:
//   "done" | "failed" | "waiting" | "crash" | "crash429" | "hang" | "rate" | "billing"
//   "live"      runs FAKE_LIVE_MS (default 30 s) reading its input, then gives its result and waits for more input
//               like Claude Code does with --input-format stream-json (the engine ends it)
//   "livetool"  the same, and at FAKE_TOOL_MS (default 1 s) it calls a tool: it runs the PostToolUse hook of its
//               --settings, as Claude Code would, and records what the hook gave
// A step may be an object: { do: "live", ms: 5000, toolMs: 2000, status: "waiting", jo: [["roadmap", "set", "--n", "1"]] }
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
import { fileURLToPath } from 'node:url';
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

const st = JSON.parse(fs.readFileSync(plan, 'utf8'));
const mine = st.by?.[who];
const spec = (() => { const x = mine?.length ? mine.shift() : (st.steps[st.i++] ?? 'done'); return typeof x === 'object' ? x : { do: x }; })();
const step = spec.do;
st.calls.push({ args, prompt, agent: process.env.JO_AGENT ?? process.env.JO_RND, who, step });
fs.writeFileSync(plan, JSON.stringify(st));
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
