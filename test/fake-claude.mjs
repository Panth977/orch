#!/usr/bin/env node
// Stands in for the claude CLI. FAKE_PLAN (a JSON file) lists what each call does, in order:
//   "done" | "failed" | "waiting" | "crash" | "crash429" | "hang" | "rate" | "billing"
import fs from 'node:fs';
const plan = process.env.FAKE_PLAN;
const st = JSON.parse(fs.readFileSync(plan, 'utf8'));
const step = st.steps[st.i] ?? 'done';
st.i += 1;
st.calls.push({ args: process.argv.slice(2), agent: process.env.JO_AGENT, step });
fs.writeFileSync(plan, JSON.stringify(st));
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
out({ type: 'assistant', message: { content: [{ type: 'text', text: `fake ${step}` }] } });
if (step === 'hang') setInterval(() => {}, 1000);
else if (step === 'crash') process.exit(3);
else if (step === 'crash429') { out({ type: 'system', subtype: 'api_retry', uuid: '8569e04c-034a-429d-a184-92a01b45ecb7' }); process.exit(3); }
else if (step === 'billing') { out({ type: 'result', is_error: true, api_error_status: 403, result: "Claude Code can't use your Claude subscription, usually because a payment is past due" }); process.exit(1); }
else if (step === 'expired') { out({ type: 'result', is_error: true, result: 'Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login` to sign in again' }); process.exit(1); }
else if (step === 'rate') { out({ type: 'result', is_error: true, result: 'Claude usage limit reached' }); process.exit(1); }
else out({ type: 'result', is_error: false, total_cost_usd: 0.5, structured_output: { status: step, summary: `fake ${step}`, ...(step === 'waiting' ? { question_id: st.question ?? 'Q1' } : {}) } });
