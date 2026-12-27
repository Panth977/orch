// A result followed by system lines (commands_changed) still counts as the run's result (2026-12-26, A88/A90),
// and the weekly limit reads as a usage limit.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { closeIdle, gaveResult } from '../lib/runner.mjs';

const lines = (...l) => l.map((x) => JSON.stringify(x)).join('\n') + '\n';

test('system lines after the result: the session is idle and gets closed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-idle-'));
  const log = path.join(dir, 'A1-1.jsonl');
  fs.writeFileSync(log, lines({ type: 'system', subtype: 'init' }, { type: 'result', subtype: 'success', result: "You've hit your weekly limit" },
    { type: 'system', subtype: 'commands_changed' }, { type: 'system', subtype: 'commands_changed' }));
  assert.equal(gaveResult(log), true);
  const child = spawn('sleep', ['30'], { stdio: 'ignore' });
  try {
    assert.equal(closeIdle({ liveSettleMs: 0 }, { input: path.join(dir, 'in'), pid: child.pid, log }, Date.now() + 10_000), true);
  } finally { try { child.kill('SIGKILL'); } catch {} }
});

test('work after the result: not idle', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-idle-'));
  const log = path.join(dir, 'A1-1.jsonl');
  fs.writeFileSync(log, lines({ type: 'result', subtype: 'success' }, { type: 'assistant' }, { type: 'system', subtype: 'commands_changed' }));
  assert.equal(gaveResult(log), false);
});

test('big system lines after the result (2 x 54 KB, past a 64 KB tail): still idle and closed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-idle-'));
  const log = path.join(dir, 'A1-1.jsonl');
  const big = { type: 'system', subtype: 'commands_changed', commands: Array.from({ length: 300 }, (_, i) => ({ name: `skill-${i}`, description: 'x'.repeat(160) })) };
  fs.writeFileSync(log, lines({ type: 'assistant', text: 'y'.repeat(200_000) }, { type: 'result', subtype: 'success', result: "You've hit your weekly limit" }, big, big));
  assert.ok(JSON.stringify(big).length > 50_000);
  assert.equal(gaveResult(log), true);
  const child = spawn('sleep', ['30'], { stdio: 'ignore' });
  try {
    assert.equal(closeIdle({ liveSettleMs: 0 }, { input: path.join(dir, 'in'), pid: child.pid, log }, Date.now() + 10_000), true);
  } finally { try { child.kill('SIGKILL'); } catch {} }
});

test('no network (ENOTFOUND) is told apart from a crash (2026-12-26)', async () => {
  const { NET } = await import('../lib/runner.mjs');
  assert.ok(NET.test("API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)"));
  assert.ok(NET.test('fetch failed: getaddrinfo EAI_AGAIN api.anthropic.com'));
  assert.ok(!NET.test('TypeError: x is not a function'));
});

test('command_lifecycle after the result (a queued reply, 2026-12-26 tsvg A24): idle, and the earlier outcome counts', async () => {
  const { readResult } = await import('../lib/runner.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-idle-'));
  const log = path.join(dir, 'A1-1.jsonl');
  fs.writeFileSync(log, lines({ type: 'result', subtype: 'success', structured_output: { status: 'done', summary: 'settled' } },
    { type: 'command_lifecycle', state: 'started' }, { type: 'system', subtype: 'init' }, { type: 'assistant' },
    { type: 'result', subtype: 'success', result: 'A20 kept my edits', total_cost_usd: 2 }, { type: 'command_lifecycle', state: 'completed' }));
  assert.equal(gaveResult(log), true);
  const r = readResult(log);
  assert.equal(r.structured_output.status, 'done');
  assert.equal(r.total_cost_usd, 2);
  const child = spawn('sleep', ['30'], { stdio: 'ignore' });
  try {
    assert.equal(closeIdle({ liveSettleMs: 0 }, { input: path.join(dir, 'in'), pid: child.pid, log }, Date.now() + 10_000), true);
  } finally { try { child.kill('SIGKILL'); } catch {} }
});

test('a failed last turn is not covered by an earlier outcome', async () => {
  const { readResult } = await import('../lib/runner.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-idle-'));
  const log = path.join(dir, 'A1-1.jsonl');
  fs.writeFileSync(log, lines({ type: 'result', structured_output: { status: 'done', summary: 's' } }, { type: 'result', is_error: true, result: 'boom' }));
  assert.equal(readResult(log).structured_output, undefined);
});
