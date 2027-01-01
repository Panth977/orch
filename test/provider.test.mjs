// Multi-provider support (claude & agy) and cross-provider transcript copying (claude <-> agy).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { apply } from '../lib/commands.mjs';
import { loadConfig } from '../lib/config.mjs';
import { decide } from '../lib/flow.mjs';
import { agyBrainDir, agyTranscriptFile, buildLaunch, claudeSessionFile, copyTranscript, migrateScope, normalizeResult, parseAgyTranscript, permissionArgs, readConversationId, resolveAgyTranscriptFile, resolveModel, sessionExists, validConversationId } from '../lib/provider.mjs';
import { adopt, deliverLive, poll, readResult, resumeAgent, startJob } from '../lib/runner.mjs';
import { newSession, pollRnd, post } from '../lib/rnd.mjs';
import { readableLog } from '../lib/server.mjs';
import { orchSettings, saveSetting } from '../lib/settings.mjs';
import { newState } from '../lib/store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FAKE_CLAUDE = path.join(HERE, 'fake-claude.mjs');
const FAKE_AGY = path.join(HERE, 'fake-agy.mjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Make fake-agy executable so spawnSession runs it cleanly.
fs.chmodSync(FAKE_AGY, 0o755);

async function until(what, fn, ms = 20_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await sleep(30); }
  throw new Error(`timed out: ${what}`);
}

test('resolveModel and permissionArgs map cleanly across claude and agy', () => {
  assert.equal(resolveModel('agy', 'opus'), 'gemini-4-neon-high');
  assert.equal(resolveModel('agy', 'sonnet'), 'gemini-4-neon-medium');
  assert.equal(resolveModel('agy', 'haiku'), 'gemini-helium-low');
  assert.equal(resolveModel('agy', 'gemini-4-neon-xhigh'), 'gemini-4-neon-xhigh');
  assert.equal(resolveModel('agy', 'claude-opus-5-5-high'), 'claude-opus-5-5-high');
  assert.equal(resolveModel('claude', 'opus'), 'opus');
  assert.equal(resolveModel('claude', 'gemini-4-neon-high'), 'opus');
  assert.equal(resolveModel('claude', 'gemini-helium-high'), 'sonnet');
  assert.equal(resolveModel('claude', 'claude-sonnet-5-5-high'), 'sonnet');

  assert.deepEqual(permissionArgs('claude', 'bypassPermissions'), ['--permission-mode', 'bypassPermissions']);
  assert.deepEqual(permissionArgs('agy', 'bypassPermissions'), ['--dangerously-skip-permissions']);
  assert.deepEqual(permissionArgs('agy', 'acceptEdits'), ['--mode', 'accept-edits']);
  assert.deepEqual(permissionArgs('agy', 'auto'), ['--mode', 'auto']);
  assert.deepEqual(permissionArgs('agy', 'plan'), ['--mode', 'plan']);
  assert.deepEqual(permissionArgs('agy', 'default'), []);
});

test('buildLaunch builds correct args for claude and agy (streaming and single-shot)', () => {
  const cfg = loadConfig({ provider: 'agy', model: 'opus', agyBin: '/bin/agy', claudeBin: '/bin/claude' });
  const fresh = buildLaunch(cfg, { systemText: 'SYS', briefFile: '/tmp/b.md', prompt: 'DO WORK', resume: false, model: 'opus', schema: { type: 'object' }, streaming: true });
  assert.equal(fresh.bin, '/bin/agy');
  assert.ok(fresh.args.includes('--no-server'));
  assert.ok(fresh.args.includes('--input-format'));
  assert.ok(fresh.args.includes('--output-format'));
  assert.ok(fresh.args.includes('--dangerously-skip-permissions'));
  assert.ok(fresh.args.includes('--json-schema'));
  assert.equal(fresh.args[fresh.args.indexOf('--model') + 1], 'gemini-4-neon-high');
  assert.ok(!fresh.args.includes('--conversation'));
  assert.match(fresh.prompt, /^<system-instructions>\nSYS\n<\/system-instructions>\n\nDO WORK$/);

  const resumed = buildLaunch(cfg, { systemText: 'SYS', prompt: 'CARRY ON', resume: true, sessionId: 'conv-123', model: 'gemini-helium-high', streaming: true });
  assert.equal(resumed.args[resumed.args.indexOf('--conversation') + 1], 'conv-123');
  assert.equal(resumed.prompt, 'CARRY ON');

  const single = buildLaunch(cfg, { systemText: 'SYS', prompt: 'FIX IT', model: 'opus', streaming: false });
  assert.ok(single.args.some((a) => a.startsWith('-p=<system-instructions>')));
});

test('normalizeResult normalizes both claude and agy result envelopes', () => {
  const c = normalizeResult({ type: 'result', is_error: false, result: 'ok', structured_output: { status: 'done', summary: 'built' }, total_cost_usd: 0.4 });
  assert.equal(c.structured_output.summary, 'built');
  const a = normalizeResult({ event: 'result', result: { conversation_id: 'cid-1', status: 'SUCCESS', response: '{"status":"done","summary":"agy ok"}', structured_output: { status: 'done', summary: 'agy ok' } } });
  assert.equal(a.is_error, false);
  assert.equal(a.conversation_id, 'cid-1');
  assert.equal(a.structured_output.summary, 'agy ok');
  const err = normalizeResult({ event: 'result', result: { conversation_id: 'cid-2', status: 'ERROR', error: 'RESOURCE_EXHAUSTED' } });
  assert.equal(err.is_error, true);
  assert.match(err.result, /RESOURCE_EXHAUSTED/);
});

test('provider setting rule saves claude/agy and refuses invalid values', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-prov-set-'));
  try {
    const cur = () => orchSettings(loadConfig({ home }));
    assert.equal(cur().provider, 'claude');
    assert.deepEqual(saveSetting(home, 'provider', 'agy', cur()), { key: 'provider', value: 'agy' });
    assert.equal(cur().provider, 'agy');
    assert.deepEqual(saveSetting(home, 'provider', 'claude', cur()), { key: 'provider', value: 'claude' });
    assert.throws(() => saveSetting(home, 'provider', 'openai', cur()), { message: 'One of claude, agy. Not saved.' });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('agy runner: starts a job, captures conversation_id, reads structured_output, renders readableLog, and resumes same conversation on crash', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-agy-run-'));
  try {
    const plan = path.join(dir, 'agy-plan.json');
    fs.writeFileSync(plan, JSON.stringify({ i: 0, steps: ['crash', 'done'], calls: [] }));
    process.env.FAKE_AGY_PLAN = plan;
    process.env.FAKE_AGY_DATA_DIR = path.join(dir, 'agy-data');

    const cfg = loadConfig({ stateDir: dir, repo: dir, provider: 'agy', agyBin: FAKE_AGY, agyDataDir: path.join(dir, 'agy-data'), model: 'opus', liveSettleMs: 50, assumeSessions: true });
    const state = newState({ major: 1 });
    state.engine.paused = false;
    state.setup = { done: true };
    apply(state, 'release.start', { title: 'Core' }, { kind: 'main' });
    state.releases[0].doc = 'knowledge/releases/1.0.0/index.html';

    const [job] = decide(state, cfg);
    const a = startJob(cfg, state, job);
    assert.equal(a.provider, 'agy');
    await until('first run crashes', () => { poll(cfg, state); return a.status === 'resume'; });
    assert.ok(a.session_id, 'captured agy conversation_id from init event');
    const firstCid = a.session_id;

    resumeAgent(cfg, state, a);
    await until('second run finishes', () => { poll(cfg, state); return a.status === 'done'; });
    assert.equal(a.summary, 'agy done (gemini-4-neon-high)');

    const rec = JSON.parse(fs.readFileSync(plan, 'utf8'));
    assert.equal(rec.calls.length, 2);
    assert.equal(rec.calls[1].args[rec.calls[1].args.indexOf('--conversation') + 1], firstCid);

    const lines = readableLog(a.log);
    assert.ok(lines.some((l) => l.kind === 'tool' && l.text.includes('run_command')));
    assert.ok(lines.some((l) => l.kind === 'result' && l.text.includes('done: agy done')));
  } finally {
    delete process.env.FAKE_AGY_PLAN;
    delete process.env.FAKE_AGY_DATA_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('agy runner: live input writes agy-format user event into running session', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-agy-live-'));
  try {
    const plan = path.join(dir, 'agy-plan.json');
    fs.writeFileSync(plan, JSON.stringify({ i: 0, steps: ['live'], calls: [] }));
    process.env.FAKE_AGY_PLAN = plan;
    const cfg = loadConfig({ stateDir: dir, repo: dir, provider: 'agy', agyBin: FAKE_AGY, liveSettleMs: 50, liveQueueMs: 50 });
    const state = newState({ major: 1 });
    state.engine.paused = false;
    state.setup = { done: true };
    apply(state, 'release.start', { title: 'Live' }, { kind: 'main' });
    state.releases[0].doc = 'knowledge/releases/1.0.0/index.html';

    const [job] = decide(state, cfg);
    const a = startJob(cfg, state, job);
    await until('agy started', () => fs.existsSync(a.log) && fs.readFileSync(a.log, 'utf8').includes('"event":"init"'));
    // Send a room message from owner while running.
    state.talks.push({ id: 'K1', agent: a.id, role: a.role, release: a.release, status: 'open', topic: 'test', opened_at: new Date().toISOString() });
    a.talk = 'K1';
    state.chat.push({ id: 'C1', at: new Date().toISOString(), from: 'owner', kind: 'talk', to: [a.id], talk: 'K1', text: 'check edge case 42', read: [] });

    await until('live delivered and finished', () => {
      deliverLive(cfg, state);
      poll(cfg, state);
      return a.status === 'done';
    });
    assert.match(a.summary, /check edge case 42/);
  } finally {
    delete process.env.FAKE_AGY_PLAN;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('provider switch claude <-> agy copies paused agent transcript both ways and resumes seamlessly', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-switch-'));
  try {
    const claudeProjects = path.join(dir, 'claude-projects');
    const agyData = path.join(dir, 'agy-data');
    const agyPlan = path.join(dir, 'agy-plan.json');
    const claudePlan = path.join(dir, 'claude-plan.json');
    fs.writeFileSync(agyPlan, JSON.stringify({ i: 0, steps: ['rate'], calls: [] }));
    fs.writeFileSync(claudePlan, JSON.stringify({ i: 0, steps: ['done'], calls: [] }));
    process.env.FAKE_AGY_PLAN = agyPlan;
    process.env.FAKE_AGY_DATA_DIR = agyData;
    process.env.FAKE_PLAN = claudePlan;

    const cfg = loadConfig({
      stateDir: dir, repo: dir, provider: 'claude',
      claudeBin: FAKE_CLAUDE, agyBin: FAKE_AGY,
      claudeProjectsDir: claudeProjects, agyDataDir: agyData,
      liveSettleMs: 50,
    });
    const state = newState({ major: 1 });
    state.engine.paused = false;
    state.setup = { done: true };
    apply(state, 'release.start', { title: 'Switch' }, { kind: 'main' });
    state.releases[0].doc = 'knowledge/releases/1.0.0/index.html';

    // 1) Seed a Claude agent that hit a rate limit and is paused in status=resume, with a native Claude transcript.
    const claudeSid = '11111111-1111-4111-8111-111111111111';
    const agent = {
      id: 'A1', role: 'product-owner', job: 'plan', release: '1.0.0', status: 'resume',
      provider: 'claude', session_id: claudeSid, token: 'tok1', pid: null, runs: 3, resumes: 0,
      next_prompt: 'You were paused by a usage limit; it has passed. Carry on with the same job.',
      log: path.join(dir, 'runs', 'A1-3.jsonl'),
    };
    state.agents.push(agent);
    state.engine.rate_limited_until = new Date(Date.now() + 600_000).toISOString();

    const cFile = claudeSessionFile(cfg, claudeSid);
    fs.mkdirSync(path.dirname(cFile), { recursive: true });
    fs.writeFileSync(cFile, [
      JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'Plan release 1.0.0 with token auth.' }] } }),
      JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Checked existing auth routes; drafted section 1 and 2.' }, { type: 'tool_use', id: 'tu1', name: 'Read', input: { file_path: 'lib/auth.mjs' } }] } }),
      JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'export function verify() {}' }] } }),
    ].join('\n') + '\n');

    // 2) Switch claude -> agy via migrateScope: clears rate limit and copies Claude transcript!
    cfg.provider = 'agy';
    const m1 = migrateScope(cfg, state, 'agy');
    assert.equal(m1.rateLimitCleared, true);
    assert.equal(state.engine.rate_limited_until, null);
    assert.equal(m1.agents.length, 1);
    assert.equal(m1.agents[0].from, 'claude');
    assert.equal(m1.agents[0].to, 'agy');
    assert.ok(fs.existsSync(m1.agents[0].file));
    const copiedMd1 = fs.readFileSync(m1.agents[0].file, 'utf8');
    assert.match(copiedMd1, /Checked existing auth routes; drafted section 1 and 2/);
    assert.match(copiedMd1, /lib\/auth\.mjs/);

    // Resume on agy: receives the copied Claude transcript inline + file path, then hits agy quota so it pauses again.
    resumeAgent(cfg, state, agent);
    await until('agy run hits rate limit', () => { poll(cfg, state); return agent.status === 'resume'; });
    const agyRec = JSON.parse(fs.readFileSync(agyPlan, 'utf8'));
    assert.match(agyRec.calls[0].prompt, /\[Provider switched: claude -> agy\]/);
    assert.match(agyRec.calls[0].prompt, /Checked existing auth routes; drafted section 1 and 2/);
    assert.equal(agent.provider, 'agy');
    assert.ok(agent.session_id, 'has agy conversation_id');

    // Seed an agy transcript_full.jsonl for that conversation so we test native agy -> claude copying too!
    const aFile = agyTranscriptFile(cfg, agent.session_id);
    fs.mkdirSync(path.dirname(aFile), { recursive: true });
    fs.writeFileSync(aFile, [
      JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', content: 'Continue planning section 3.' }),
      JSON.stringify({ step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', content: 'Finished section 3 and verified acceptance criteria.', tool_calls: [{ name: 'write_file', args: { Path: 'knowledge/releases/1.0.0/index.html' } }] }),
      JSON.stringify({ step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', exit_code: 0, content: 'wrote index.html' }),
    ].join('\n') + '\n');

    // 3) Switch back agy -> claude: clears rate limit, copies agy transcript, resumes on Claude and finishes!
    cfg.provider = 'claude';
    const m2 = migrateScope(cfg, state, 'claude');
    assert.equal(m2.rateLimitCleared, true);
    assert.equal(m2.agents.length, 1);
    assert.equal(m2.agents[0].from, 'agy');
    assert.equal(m2.agents[0].to, 'claude');
    const copiedMd2 = fs.readFileSync(m2.agents[0].file, 'utf8');
    assert.match(copiedMd2, /Finished section 3 and verified acceptance criteria/);
    assert.match(copiedMd2, /knowledge\/releases\/1\.0\.0\/index\.html/);

    resumeAgent(cfg, state, agent);
    await until('claude finishes after agy -> claude handoff', () => { poll(cfg, state); return agent.status === 'done'; });
    const claudeRec = JSON.parse(fs.readFileSync(claudePlan, 'utf8'));
    assert.equal(claudeRec.calls.length, 1);
    assert.match(claudeRec.calls[0].prompt, /\[Provider switched: agy -> claude\]/);
    assert.match(claudeRec.calls[0].prompt, /Finished section 3 and verified acceptance criteria/);
    assert.equal(agent.provider, 'claude');
  } finally {
    delete process.env.FAKE_AGY_PLAN;
    delete process.env.FAKE_AGY_DATA_DIR;
    delete process.env.FAKE_PLAN;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('R&D thread switches claude -> agy and copies its transcript automatically', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-rnd-switch-'));
  try {
    const agyPlan = path.join(dir, 'agy-plan.json');
    fs.writeFileSync(agyPlan, JSON.stringify({ i: 0, steps: ['rnd'], calls: [] }));
    process.env.FAKE_AGY_PLAN = agyPlan;
    const cfg = loadConfig({ stateDir: dir, repo: dir, provider: 'agy', agyBin: FAKE_AGY, liveSettleMs: 50, rndGuard: false });
    const state = newState({ major: 1 });

    // An existing R&D thread that ran on Claude earlier (no provider field = legacy claude).
    const s = newSession(state, 'Explore API');
    s.started = true;
    s.runs = 1;
    s.log = path.join(dir, 'rnd', 'R1-1.jsonl');
    fs.mkdirSync(path.dirname(s.log), { recursive: true });
    fs.writeFileSync(s.log, `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Found 3 endpoints in lib/server.mjs.' }] } })}\n`);
    post(state, s, 'owner', 'What about streaming?');

    pollRnd(cfg, state);
    await until('agy rnd thread replies', () => { pollRnd(cfg, state); return s.status === 'idle' && s.messages.some((m) => m.from === 'rnd'); });
    assert.equal(s.provider, 'agy');
    assert.ok(s.handoff && s.handoff.from === 'claude' && s.handoff.to === 'agy');
    const rec = JSON.parse(fs.readFileSync(agyPlan, 'utf8'));
    assert.match(rec.calls[0].prompt, /Found 3 endpoints in lib\/server\.mjs/);
    assert.match(s.messages.at(-1).text, /agy rnd reply/);
    assert.equal(s.messages.some((m) => m.from === 'sys'), false, 'no bogus error posted from idle-close SIGTERM');
  } finally {
    delete process.env.FAKE_AGY_PLAN;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('copyTranscript falls back to run logs when native session file is missing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-fallback-'));
  try {
    const cfg = loadConfig({ stateDir: dir, repo: dir, claudeProjectsDir: path.join(dir, 'none') });
    const log = path.join(dir, 'runs', 'A9-1.jsonl');
    fs.mkdirSync(path.dirname(log), { recursive: true });
    fs.writeFileSync(log, [
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Updated parser in lib/foo.mjs' }] } }),
      JSON.stringify({ type: 'user', orch: 'live', message: { content: [{ type: 'text', text: 'Also handle empty input' }] } }),
    ].join('\n') + '\n');
    const h = copyTranscript(cfg, { id: 'A9', role: 'developer', job: 'build', session_id: 'missing', runs: 1, log }, 'claude', 'agy');
    assert.equal(h.entries, 2);
    assert.match(h.inline, /Updated parser in lib\/foo\.mjs/);
    assert.match(h.inline, /Also handle empty input/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('readResult ignores agy idle-close stream-input-cancelled result after a completed turn, but keeps mid-turn interrupts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-agy-cancel-'));
  try {
    const cancelLine = JSON.stringify({
      event: 'result',
      result: {
        conversation_id: 'cid-cancel',
        status: 'ERROR',
        response: '{"status":"waiting","summary":"waiting on PO"}',
        error: 'stream input cancelled: context canceled',
        structured_output: { status: 'waiting', summary: 'waiting on PO' },
        finished_reason: 'interrupted',
      },
    });
    // 1) Normal idle-close after SUCCESS: returns SUCCESS with structured_output (2027-01-01, another project A467 E20).
    const okLog = path.join(dir, 'ok.jsonl');
    fs.writeFileSync(okLog, [
      JSON.stringify({ event: 'step_update', step_update: { step_index: 1, state: 'DONE', step_type: 'finish' } }),
      JSON.stringify({ event: 'result', result: { conversation_id: 'cid-cancel', status: 'SUCCESS', response: '{"status":"waiting","summary":"waiting on PO"}', structured_output: { status: 'waiting', summary: 'waiting on PO' } } }),
      'error: stream input cancelled: context canceled',
      cancelLine,
    ].join('\n') + '\n');
    const rOk = readResult(okLog);
    assert.equal(rOk.is_error, false);
    assert.deepEqual(rOk.structured_output, { status: 'waiting', summary: 'waiting on PO' });

    // 2) Idle-close after a real ERROR (e.g. quota): preserves the real error so RATE/ACCOUNT/NET still match it.
    const rateLog = path.join(dir, 'rate.jsonl');
    fs.writeFileSync(rateLog, [
      JSON.stringify({ event: 'result', result: { conversation_id: 'cid-cancel', status: 'ERROR', error: 'RESOURCE_EXHAUSTED: quota exceeded' } }),
      'error: stream input cancelled: context canceled',
      cancelLine,
    ].join('\n') + '\n');
    const rRate = readResult(rateLog);
    assert.equal(rRate.is_error, true);
    assert.match(rRate.result, /RESOURCE_EXHAUSTED/);

    // 3) Interrupted mid-turn after an earlier SUCCESS (new step_update ran in between): counts as interrupted error.
    const midLog = path.join(dir, 'mid.jsonl');
    fs.writeFileSync(midLog, [
      JSON.stringify({ event: 'result', result: { conversation_id: 'cid-cancel', status: 'SUCCESS', structured_output: { status: 'done', summary: 'turn 1' } } }),
      JSON.stringify({ event: 'step_update', step_update: { step_index: 2, state: 'ACTIVE', step_type: 'tool', tool_name: 'run_command' } }),
      cancelLine,
    ].join('\n') + '\n');
    const rMid = readResult(midLog);
    assert.equal(rMid.is_error, true);
    assert.match(rMid.result, /stream input cancelled/);

    // 4) Interrupted before any turn completed: counts as interrupted error.
    const bareLog = path.join(dir, 'bare.jsonl');
    fs.writeFileSync(bareLog, [
      JSON.stringify({ event: 'init', conversation_id: 'cid-cancel' }),
      cancelLine,
    ].join('\n') + '\n');
    const rBare = readResult(bareLog);
    assert.equal(rBare.is_error, true);
    assert.match(rBare.result, /stream input cancelled/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('P1-P4: valid agy conversation IDs resolve inside agyBrainDir and copy transcripts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-p4-valid-'));
  try {
    const agyData = path.join(dir, 'agy-data');
    const brainRoot = path.resolve(agyData, 'brain');
    const cfg = loadConfig({ stateDir: dir, repo: dir, provider: 'agy', agyDataDir: agyData });

    for (const id of ['11111111-2222-4333-8444-555555555555', 'conv_01-abc', 'a', 'z'.repeat(128)]) {
      assert.equal(validConversationId(id), id);

      const log = path.join(dir, `run-${id.slice(0, 12)}.jsonl`);
      fs.writeFileSync(log, `${JSON.stringify({ event: 'init', conversation_id: id })}\n`);
      assert.equal(readConversationId(log), id);

      const bDir = agyBrainDir(cfg, id);
      const tFile = agyTranscriptFile(cfg, id);
      assert.ok(bDir && bDir.startsWith(brainRoot + path.sep), `brain dir inside root for ${id}`);
      assert.ok(tFile && tFile.startsWith(bDir + path.sep), `transcript inside brain dir for ${id}`);

      fs.mkdirSync(path.dirname(tFile), { recursive: true });
      fs.writeFileSync(tFile, [
        JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: `Prompt for ${id}` }),
        JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', content: `Answer for ${id}` }),
      ].join('\n') + '\n');

      assert.equal(resolveAgyTranscriptFile(cfg, id), tFile);
      assert.equal(sessionExists(cfg, id, 'agy'), true);

      const h = copyTranscript(cfg, { id: 'A1', role: 'developer', job: 'build', session_id: id, runs: 1 }, 'agy', 'claude');
      assert.equal(h.entries, 2);
      assert.equal(h.source, tFile);
      assert.match(h.inline, new RegExp(`Answer for ${id.slice(0, 20)}`));
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('P1-P4: path traversal and invalid conversation IDs are rejected with no sentinel read', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-p4-traversal-'));
  try {
    const agyData = path.join(dir, 'agy-data');
    const brainRoot = path.join(agyData, 'brain');
    fs.mkdirSync(brainRoot, { recursive: true });

    // Place a sentinel transcript at the parent of brainRoot (<agyData>/secret/...), matching "../secret".
    const sentinel = 'SENTINEL_TRAVERSAL_DO_NOT_LEAK_42';
    const sentinelFile = path.join(agyData, 'secret', '.system_generated', 'logs', 'transcript_full.jsonl');
    fs.mkdirSync(path.dirname(sentinelFile), { recursive: true });
    fs.writeFileSync(sentinelFile, `${JSON.stringify({ step_index: 0, type: 'PLANNER_RESPONSE', content: sentinel })}\n`);

    const cfg = loadConfig({ stateDir: dir, repo: dir, provider: 'agy', agyDataDir: agyData, agyBin: '/bin/agy' });
    const badInputs = [
      '../secret',
      '../../etc/passwd',
      'a/b',
      'a\\b',
      '.',
      '..',
      'abc\0def',
      'abc def',
      ' conv_01',
      'conv_01 ',
      'conv\n01',
      '%2e%2e',
      '%2f',
      '',
      'a'.repeat(129),
      null,
      undefined,
      123,
      {},
      ['conv-1'],
    ];

    let idx = 0;
    for (const bad of badInputs) {
      idx += 1;
      assert.equal(validConversationId(bad), null, `validConversationId should reject ${JSON.stringify(bad)}`);
      assert.equal(agyBrainDir(cfg, bad), null, `agyBrainDir should reject ${JSON.stringify(bad)}`);
      assert.equal(agyTranscriptFile(cfg, bad), null, `agyTranscriptFile should reject ${JSON.stringify(bad)}`);
      assert.equal(resolveAgyTranscriptFile(cfg, bad), null, `resolveAgyTranscriptFile should reject ${JSON.stringify(bad)}`);
      assert.equal(sessionExists(cfg, bad, 'agy'), false, `sessionExists should reject ${JSON.stringify(bad)}`);

      // Run logs carrying bad conversation_id in init, result, and step_update must return null.
      for (const line of [
        JSON.stringify({ event: 'init', conversation_id: bad }),
        JSON.stringify({ event: 'result', result: { conversation_id: bad, status: 'SUCCESS', response: 'ok' } }),
        JSON.stringify({ event: 'step_update', step_update: { conversation_id: bad, step_index: 1 } }),
      ]) {
        const log = path.join(dir, `bad-${idx}.jsonl`);
        fs.writeFileSync(log, `${line}\n`);
        assert.equal(readConversationId(log), null, `readConversationId should reject ${JSON.stringify(bad)}`);
      }

      // normalizeResult strips invalid conversation_id on both agy and claude envelopes.
      const nrAgy = normalizeResult({ event: 'result', result: { conversation_id: bad, status: 'SUCCESS', response: 'ok' } });
      assert.equal(nrAgy.conversation_id, null);
      const nrClaude = normalizeResult({ type: 'result', is_error: false, result: 'ok', conversation_id: bad });
      assert.equal(nrClaude.conversation_id, null);

      // buildLaunch never passes an invalid sessionId to --conversation.
      const built = buildLaunch(cfg, { systemText: 'SYS', prompt: 'GO', resume: true, sessionId: bad, streaming: true });
      assert.ok(!built.args.includes('--conversation'), `buildLaunch must not pass --conversation for ${JSON.stringify(bad)}`);

      // copyTranscript skips invalid IDs cleanly with 0 uncaught errors and never reads sentinel.
      const h = copyTranscript(cfg, { id: `A${idx}`, role: 'developer', job: 'build', session_id: bad, runs: 1 }, 'agy', 'claude');
      assert.equal(h.entries, 0);
      assert.equal(h.source, null);
      assert.ok(!h.inline.includes(sentinel));
      assert.ok(!fs.readFileSync(h.file, 'utf8').includes(sentinel));
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('P2-P4: symlinks along conversation dir, intermediate dirs, transcript file, or brain root are rejected', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-p4-symlink-'));
  try {
    const agyData = path.join(dir, 'agy-data');
    const brainRoot = path.join(agyData, 'brain');
    fs.mkdirSync(brainRoot, { recursive: true });
    const cfg = loadConfig({ stateDir: dir, repo: dir, provider: 'agy', agyDataDir: agyData });

    const outside = path.join(dir, 'outside');
    const sentinel = 'SENTINEL_SYMLINK_ESCAPE_DO_NOT_LEAK_99';
    const outsideTranscript = path.join(outside, '.system_generated', 'logs', 'transcript_full.jsonl');
    fs.mkdirSync(path.dirname(outsideTranscript), { recursive: true });
    fs.writeFileSync(outsideTranscript, `${JSON.stringify({ step_index: 0, type: 'PLANNER_RESPONSE', content: sentinel })}\n`);

    // 1) Symlinked conversation directory: brain/conv-dir-link -> outside
    fs.symlinkSync(outside, path.join(brainRoot, 'conv-dir-link'));
    assert.equal(agyBrainDir(cfg, 'conv-dir-link'), null);
    assert.equal(agyTranscriptFile(cfg, 'conv-dir-link'), null);
    assert.equal(resolveAgyTranscriptFile(cfg, 'conv-dir-link'), null);
    assert.equal(sessionExists(cfg, 'conv-dir-link', 'agy'), false);
    assert.deepEqual(parseAgyTranscript(path.join(brainRoot, 'conv-dir-link', '.system_generated', 'logs', 'transcript_full.jsonl')), []);
    const hDir = copyTranscript(cfg, { id: 'A10', role: 'developer', job: 'build', session_id: 'conv-dir-link', runs: 1 }, 'agy', 'claude');
    assert.equal(hDir.entries, 0);
    assert.equal(hDir.source, null);
    assert.ok(!hDir.inline.includes(sentinel));
    assert.ok(!fs.readFileSync(hDir.file, 'utf8').includes(sentinel));

    // 2) Symlinked transcript file: brain/conv-file-link/.system_generated/logs/transcript_full.jsonl -> outsideTranscript
    const fileLinkParent = path.join(brainRoot, 'conv-file-link', '.system_generated', 'logs');
    fs.mkdirSync(fileLinkParent, { recursive: true });
    const fileLink = path.join(fileLinkParent, 'transcript_full.jsonl');
    fs.symlinkSync(outsideTranscript, fileLink);
    assert.equal(agyTranscriptFile(cfg, 'conv-file-link'), null);
    assert.equal(resolveAgyTranscriptFile(cfg, 'conv-file-link'), null);
    assert.equal(sessionExists(cfg, 'conv-file-link', 'agy'), false);
    assert.deepEqual(parseAgyTranscript(fileLink), []);
    const hFile = copyTranscript(cfg, { id: 'A11', role: 'developer', job: 'build', session_id: 'conv-file-link', runs: 1 }, 'agy', 'claude');
    assert.equal(hFile.entries, 0);
    assert.equal(hFile.source, null);
    assert.ok(!hFile.inline.includes(sentinel));
    assert.ok(!fs.readFileSync(hFile.file, 'utf8').includes(sentinel));

    // 3) Symlinked intermediate .system_generated directory
    const midDir = path.join(brainRoot, 'conv-sysgen-link');
    fs.mkdirSync(midDir, { recursive: true });
    fs.symlinkSync(path.join(outside, '.system_generated'), path.join(midDir, '.system_generated'));
    assert.equal(agyTranscriptFile(cfg, 'conv-sysgen-link'), null);
    assert.equal(resolveAgyTranscriptFile(cfg, 'conv-sysgen-link'), null);
    assert.equal(sessionExists(cfg, 'conv-sysgen-link', 'agy'), false);
    assert.deepEqual(parseAgyTranscript(path.join(midDir, '.system_generated', 'logs', 'transcript_full.jsonl')), []);
    const hMid = copyTranscript(cfg, { id: 'A12', role: 'developer', job: 'build', session_id: 'conv-sysgen-link', runs: 1 }, 'agy', 'claude');
    assert.equal(hMid.entries, 0);
    assert.equal(hMid.source, null);
    assert.ok(!fs.readFileSync(hMid.file, 'utf8').includes(sentinel));

    // 4) Symlinked intermediate logs directory
    const logsParent = path.join(brainRoot, 'conv-logs-link', '.system_generated');
    fs.mkdirSync(logsParent, { recursive: true });
    fs.symlinkSync(path.join(outside, '.system_generated', 'logs'), path.join(logsParent, 'logs'));
    assert.equal(agyTranscriptFile(cfg, 'conv-logs-link'), null);
    assert.equal(resolveAgyTranscriptFile(cfg, 'conv-logs-link'), null);
    assert.equal(sessionExists(cfg, 'conv-logs-link', 'agy'), false);
    assert.deepEqual(parseAgyTranscript(path.join(logsParent, 'logs', 'transcript_full.jsonl')), []);
    const hLogs = copyTranscript(cfg, { id: 'A13', role: 'developer', job: 'build', session_id: 'conv-logs-link', runs: 1 }, 'agy', 'claude');
    assert.equal(hLogs.entries, 0);
    assert.equal(hLogs.source, null);
    assert.ok(!fs.readFileSync(hLogs.file, 'utf8').includes(sentinel));

    // 5) Symlinked brain root directory itself
    const symData = path.join(dir, 'sym-agy-data');
    fs.mkdirSync(symData, { recursive: true });
    const outsideBrain = path.join(dir, 'outside-brain');
    const outsideConvFile = path.join(outsideBrain, 'conv-ok', '.system_generated', 'logs', 'transcript_full.jsonl');
    fs.mkdirSync(path.dirname(outsideConvFile), { recursive: true });
    fs.writeFileSync(outsideConvFile, `${JSON.stringify({ step_index: 0, type: 'PLANNER_RESPONSE', content: sentinel })}\n`);
    fs.symlinkSync(outsideBrain, path.join(symData, 'brain'));
    const symCfg = loadConfig({ stateDir: dir, repo: dir, provider: 'agy', agyDataDir: symData });
    assert.equal(agyBrainDir(symCfg, 'conv-ok'), null);
    assert.equal(agyTranscriptFile(symCfg, 'conv-ok'), null);
    assert.equal(sessionExists(symCfg, 'conv-ok', 'agy'), false);
    const hRoot = copyTranscript(symCfg, { id: 'A14', role: 'developer', job: 'build', session_id: 'conv-ok', runs: 1 }, 'agy', 'claude');
    assert.equal(hRoot.entries, 0);
    assert.equal(hRoot.source, null);
    assert.ok(!fs.readFileSync(hRoot.file, 'utf8').includes(sentinel));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('P3: runner adopt/poll/resumeAgent and rnd pollRnd drop invalid conversation IDs', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-p3-callers-'));
  try {
    const plan = path.join(dir, 'agy-plan.json');
    fs.writeFileSync(plan, JSON.stringify({ i: 0, steps: ['done'], calls: [] }));
    process.env.FAKE_AGY_PLAN = plan;
    const agyData = path.join(dir, 'agy-data');
    const cfg = loadConfig({
      stateDir: dir, repo: dir, provider: 'agy', agyBin: FAKE_AGY, agyDataDir: agyData,
      liveSettleMs: 50, assumeSessions: true,
    });
    const state = newState({ major: 1 });
    state.engine.paused = false;
    state.setup = { done: true };
    apply(state, 'release.start', { title: 'Sec' }, { kind: 'main' });
    state.releases[0].doc = 'knowledge/releases/1.0.0/index.html';

    // 1) adopt() ignores invalid conversation_id in log and clears tampered session_id.
    const badLog = path.join(dir, 'runs', 'A1-1.jsonl');
    fs.mkdirSync(path.dirname(badLog), { recursive: true });
    fs.writeFileSync(badLog, [
      JSON.stringify({ event: 'init', conversation_id: '../secret' }),
      JSON.stringify({ event: 'result', result: { conversation_id: '../secret', status: 'ERROR', error: 'boom' } }),
    ].join('\n') + '\n');
    const a = {
      id: 'A1', role: 'product-owner', job: 'plan', release: '1.0.0', status: 'running',
      provider: 'agy', session_id: '../secret', token: 'tok1', pid: 999_999, runs: 1, resumes: 0,
      log: badLog,
    };
    state.agents.push(a);
    adopt(cfg, state);
    assert.equal(a.session_id, null);
    assert.equal(a.status, 'resume');

    // 2) resumeAgent() with tampered session_id starts fresh without passing --conversation ../secret.
    a.session_id = '../secret';
    resumeAgent(cfg, state, a);
    await until('resumed agy finishes', () => { poll(cfg, state); return a.status === 'done'; });
    const rec = JSON.parse(fs.readFileSync(plan, 'utf8'));
    assert.equal(rec.calls.length, 1);
    assert.ok(!rec.calls[0].args.includes('--conversation'));
    assert.ok(validConversationId(a.session_id), 'new valid conversation_id captured');

    // 3) pollRnd() clears tampered session_id and ignores invalid conversation_id in log.
    const s = newSession(state, 'Sec R&D');
    s.provider = 'agy';
    s.started = true;
    s.status = 'running';
    s.pid = 999_999;
    s.runs = 1;
    s.session_id = '../../etc/passwd';
    s.log = path.join(dir, 'rnd', 'R1-1.jsonl');
    fs.mkdirSync(path.dirname(s.log), { recursive: true });
    fs.writeFileSync(s.log, [
      JSON.stringify({ event: 'init', conversation_id: '../../etc/passwd' }),
      JSON.stringify({ event: 'result', result: { conversation_id: '../../etc/passwd', status: 'SUCCESS', response: 'short ok' } }),
    ].join('\n') + '\n');
    pollRnd(cfg, state);
    assert.equal(s.session_id, null);
  } finally {
    delete process.env.FAKE_AGY_PLAN;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
