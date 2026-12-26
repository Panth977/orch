#!/usr/bin/env node
// A fake claude for the R&D tests (test/rnd.test.mjs, lead-message, owner-files, agent-origin): answers with what it
// was asked and how it was started. With stream-json input it reads every stdin line and answers each, like claude:
// a redo the engine writes into the running session ("Attach the file instead...", 1.3.1 M499) gets its own answer.
// The engine ends it once it is quiet after an answer (lib/runner.mjs closeIdle), or stdin ends. It also ends when the
// engine that started it is gone (1.3.1 T7): its stdin is its own read-write end of the FIFO (lib/runner.mjs
// openInput), so it never sees EOF, and the engine leaves sessions running at shutdown to adopt them; every test
// engine that stopped left one behind with ppid 1 (8 owner-files and 3 lead-message stand-ins after 3 npm test runs).
import fs from 'node:fs';
import readline from 'node:readline';

const a = process.argv.slice(2);
const live = a[a.indexOf('--input-format') + 1] === 'stream-json';
const parent = process.ppid;
const orphan = () => process.ppid !== parent || parent === 1;
// Ended by SIGKILL, as test/fake-claude.mjs: process.exit does not end a process while a read waits in a thread of the
// pool (1.3.2 F158), so a kill is the one end that holds whatever read is waiting.
const quit = () => process.kill(process.pid, 'SIGKILL');
if (live && orphan()) quit();
setInterval(() => { if (orphan()) quit(); }, 500).unref();
/** A stdin line's text ('' when it is not a user message). */
function textOf(line) {
  try { return JSON.parse(line).message.content.map((c) => c.text).join(''); } catch { return ''; }
}
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
/** One turn: the prompt recorded, a tool line, then the result. */
async function answer(p) {
  // FAKE_RECORD: every prompt it got, one JSON line each; FAKE_ANSWER: its answer instead of the echo (1.3.0 F3).
  if (process.env.FAKE_RECORD) fs.appendFileSync(process.env.FAKE_RECORD, `${JSON.stringify(p)}\n`);
  out({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { description: 'Reading the orch' } }] } });
  if (/slow/.test(p)) await new Promise((r) => setTimeout(r, 30_000));
  if (process.env.FAKE_ANSWER) return out({ type: 'result', is_error: false, total_cost_usd: 0.05, result: process.env.FAKE_ANSWER });
  out({ type: 'result', is_error: false, total_cost_usd: 0.05, result: `answer: ${p.split('\n')[0]} | ${a.includes('--resume') ? 'resumed' : 'new'} | token ${process.env.JO_TOKEN} | clone ${process.env.RND_CLONE ? 'set' : 'unset'} | guard ${a[a.indexOf('--settings') + 1].includes('rnd-guard') ? 'on' : 'off'}` });
}

if (!live) await answer(a[a.indexOf('-p') + 1]);
else {
  // Read without blocking, so the parent check above keeps running while it waits for a line; one turn at a time.
  const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) if (line.trim()) await answer(textOf(line));
  process.exit(0);
}
