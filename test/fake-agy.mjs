#!/usr/bin/env node
// Stand-in for `agy` in tests. Speaks agy's headless stream-json protocol (--input-format stream-json
// --output-format stream-json) and follows the plan in FAKE_AGY_PLAN (JSON: { i, steps, calls }).
// Steps:
//   "done"    emits init, tool step_update, agent_response, and SUCCESS result with structured_output
//   "rnd"     emits init, tool step_update, agent_response, and SUCCESS result (plain text for R&D)
//   "crash"   emits init then exits 1 without a result
//   "rate"    emits init then ERROR result with quota/rate limit text
//   "live"    waits for a second stream-json user message on stdin, records it, then emits result
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const planPath = process.env.FAKE_AGY_PLAN;
const args = process.argv.slice(2);
const streamed = args[args.indexOf('--input-format') + 1] === 'stream-json';
const convIdx = args.indexOf('--conversation');
const cid = convIdx >= 0 ? args[convIdx + 1] : randomUUID();

const emit = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`);
let lastResult = null;
if (streamed) {
  // Real `agy --input-format stream-json` emits a trailing stream-input-cancelled ERROR result on SIGTERM
  // (including when closeIdle() terminates an idle session after a SUCCESS result).
  process.on('SIGTERM', () => {
    process.stderr.write('error: stream input cancelled: context canceled\n');
    emit({
      event: 'result',
      result: {
        ...(lastResult ?? { conversation_id: cid, response: '', num_turns: 1 }),
        status: 'ERROR',
        error: 'stream input cancelled: context canceled',
        finished_reason: 'interrupted',
      },
    });
    process.exit(1);
  });
}

function takePlan(prompt) {
  if (!planPath || !fs.existsSync(planPath)) return 'done';
  const plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
  const step = plan.steps[plan.i++] ?? 'done';
  plan.calls.push({ args, prompt, cid, agent: process.env.JO_AGENT ?? null, rnd: process.env.JO_RND ?? null });
  fs.writeFileSync(planPath, JSON.stringify(plan, null, 2));
  return step;
}

function writeTranscript(prompt, answer) {
  const dir = process.env.FAKE_AGY_DATA_DIR;
  if (!dir) return;
  const f = path.join(dir, 'brain', cid, '.system_generated/logs/transcript_full.jsonl');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const lines = [
    { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', content: prompt },
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', tool_calls: [{ name: 'run_command', args: { CommandLine: 'jo show' } }] },
    { step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', exit_code: 0, content: 'state ok' },
    { step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', content: answer },
  ];
  fs.appendFileSync(f, `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);
}

function extractText(rawLine) {
  const j = JSON.parse(rawLine);
  if (j.event !== 'user' || !j.message) throw new Error('expected agy stream-json user event');
  const c = j.message.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.filter((x) => x.type === 'text').map((x) => x.text).join('');
  return '';
}

async function run(prompt, onNextLine) {
  const step = takePlan(prompt);
  const model = args.includes('--model') ? args[args.indexOf('--model') + 1] : 'gemini-4-neon-high';
  emit({ event: 'init', conversation_id: cid, init: { model, cwd: process.cwd(), permission_mode: 'always-proceed' } });

  if (step === 'crash') process.exit(1);

  if (step === 'rate') {
    emit({ event: 'result', result: { conversation_id: cid, status: 'ERROR', response: '', error: 'RESOURCE_EXHAUSTED: quota exceeded', num_turns: 1 } });
    process.exit(1);
  }

  emit({ event: 'step_update', step_update: { conversation_id: cid, step_index: 1, state: 'ACTIVE', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: 'jo show' } } } });
  emit({ event: 'step_update', step_update: { conversation_id: cid, step_index: 1, state: 'DONE', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: 'jo show' }, output: 'ok\n' } } });

  if (step === 'live') {
    const liveMsg = await onNextLine();
    if (planPath && fs.existsSync(planPath)) {
      const plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
      plan.live = [...(plan.live ?? []), liveMsg];
      fs.writeFileSync(planPath, JSON.stringify(plan, null, 2));
    }
    const answer = `got live: ${liveMsg}`;
    writeTranscript(prompt, answer);
    emit({ event: 'step_update', step_update: { conversation_id: cid, step_index: 2, state: 'DONE', step_type: 'agent_response', text_delta: answer } });
    lastResult = { conversation_id: cid, status: 'SUCCESS', response: answer, structured_output: { status: 'done', summary: answer }, num_turns: 2 };
    emit({ event: 'result', result: lastResult });
    setTimeout(() => process.exit(0), 60_000);
    return;
  }

  if (step === 'rnd') {
    const answer = `agy rnd reply (${model})`;
    writeTranscript(prompt, answer);
    emit({ event: 'step_update', step_update: { conversation_id: cid, step_index: 2, state: 'DONE', step_type: 'agent_response', text_delta: answer } });
    lastResult = { conversation_id: cid, status: 'SUCCESS', response: answer, num_turns: 1 };
    emit({ event: 'result', result: lastResult });
    setTimeout(() => process.exit(0), 60_000);
    return;
  }

  const summary = typeof step === 'object' && step.summary ? step.summary : `agy done (${model})`;
  const out = { status: 'done', summary };
  writeTranscript(prompt, JSON.stringify(out));
  emit({ event: 'step_update', step_update: { conversation_id: cid, step_index: 2, state: 'DONE', step_type: 'agent_response', text_delta: JSON.stringify(out) } });
  lastResult = { conversation_id: cid, status: 'SUCCESS', response: JSON.stringify(out), structured_output: out, num_turns: 1 };
  emit({ event: 'result', result: lastResult });
  if (streamed) setTimeout(() => process.exit(0), 60_000);
}

if (!streamed) {
  const pArg = args.find((a) => a.startsWith('-p='));
  run(pArg ? pArg.slice(3) : '', async () => '');
} else {
  let buf = '';
  const waiters = [];
  const queue = [];
  const pushLine = (line) => {
    const t = extractText(line);
    if (waiters.length) waiters.shift()(t);
    else queue.push(t);
  };
  const nextLine = () => (queue.length ? Promise.resolve(queue.shift()) : new Promise((ok) => waiters.push(ok)));
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buf += chunk;
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (line) pushLine(line);
    }
  });
  nextLine().then((first) => run(first, nextLine));
}
