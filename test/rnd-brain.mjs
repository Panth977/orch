#!/usr/bin/env node
// A fake claude for test/rnd.test.mjs: answers with what it was asked and how it was started.
const a = process.argv.slice(2);
const p = a[a.indexOf('-p') + 1];
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
out({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { description: 'Reading the orch' } }] } });
if (/slow/.test(p)) await new Promise((r) => setTimeout(r, 30_000));
out({ type: 'result', is_error: false, total_cost_usd: 0.05, result: `answer: ${p.split('\n')[0]} | ${a.includes('--resume') ? 'resumed' : 'new'} | token ${process.env.JO_TOKEN} | clone ${process.env.RND_CLONE ? 'set' : 'unset'} | guard ${a[a.indexOf('--settings') + 1].includes('rnd-guard') ? 'on' : 'off'}` });
