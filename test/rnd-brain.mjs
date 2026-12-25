#!/usr/bin/env node
// A fake claude for test/rnd.test.mjs: answers with what it was asked and how it was started.
import fs from 'node:fs';
// Its prompt: the first stdin line (stream-json input, every session since 1.3.0), else the -p argument.
function firstInput(args) {
  if (args[args.indexOf('--input-format') + 1] !== 'stream-json') return args[args.indexOf('-p') + 1];
  const buf = Buffer.alloc(65_536);
  let got = Buffer.alloc(0);
  while (got.indexOf(10) < 0) {
    let n = 0;
    try { n = fs.readSync(0, buf, 0, buf.length, null); } catch (e) { if (e.code === 'EAGAIN') continue; break; }
    if (!n) break;
    got = Buffer.concat([got, buf.subarray(0, n)]);
  }
  try { return JSON.parse(got.subarray(0, got.indexOf(10)).toString('utf8')).message.content.map((c) => c.text).join(''); } catch { return ''; }
}
const a = process.argv.slice(2);
const p = firstInput(a);
// FAKE_RECORD: every prompt it got, one JSON line each; FAKE_ANSWER: its answer instead of the echo (1.3.0 F3).
if (process.env.FAKE_RECORD) fs.appendFileSync(process.env.FAKE_RECORD, `${JSON.stringify(p)}\n`);
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
out({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { description: 'Reading the orch' } }] } });
if (/slow/.test(p)) await new Promise((r) => setTimeout(r, 30_000));
if (process.env.FAKE_ANSWER) { out({ type: 'result', is_error: false, total_cost_usd: 0.05, result: process.env.FAKE_ANSWER }); process.exit(0); }
out({ type: 'result', is_error: false, total_cost_usd: 0.05, result: `answer: ${p.split('\n')[0]} | ${a.includes('--resume') ? 'resumed' : 'new'} | token ${process.env.JO_TOKEN} | clone ${process.env.RND_CLONE ? 'set' : 'unset'} | guard ${a[a.indexOf('--settings') + 1].includes('rnd-guard') ? 'on' : 'off'}` });
