// The bell rings for a question to the owner at once, then every hour, until it is answered.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ring } from '../lib/bell.mjs';
import { sessionLog } from '../lib/server.mjs';

test('the bell: at once, every hour, stops on the answer, survives a restart', () => {
  let state = { questions: [] };
  const calls = [];
  const run = (cmd, args, opts) => calls.push(opts.env.BELL_TEXT);
  const t0 = Date.parse('2026-12-17T10:00:00Z');
  const at = (min, cfg = { bell: true, bellEveryMin: 60, bellCmd: 'true' }) => ring(state, cfg, { now: t0 + min * 60_000, run });
  assert.equal(at(0), false);
  state.questions.push({ id: 'Q1', text: 'Which "server"; $(x)?', status: 'open' });
  assert.equal(at(1), true);
  assert.equal(calls[0], 'Q1: Which "server"; $(x)?');
  assert.equal(at(30), false);
  state = JSON.parse(JSON.stringify(state)); // the engine restarts
  assert.equal(at(60), false);
  assert.equal(at(61), true);
  state.questions.push({ id: 'Q2', text: 'New one', status: 'open' }); // a new question rings at once, and both share the clock
  assert.equal(at(70), true);
  assert.equal(at(121), false);
  assert.equal(at(130), true);
  assert.match(calls.at(-1), /Q1.*Q2/);
  state.questions[0].status = 'answered';
  state.questions[1].status = 'withdrawn';
  assert.equal(at(600), false);
  state.questions.push({ id: 'Q3', text: 'x', status: 'open' });
  assert.equal(at(601, { bell: false }), false);
});

test('a session log holds every run, with times', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-log-'));
  const line = (text) => JSON.stringify({ type: 'assistant', timestamp: '2026-12-17T10:00:00Z', message: { content: [{ type: 'text', text }] } });
  fs.writeFileSync(path.join(dir, 'A5-1.jsonl'), line('first'));
  fs.writeFileSync(path.join(dir, 'A5-2.jsonl'), line('second'));
  const a = { id: 'A5', runs: 2, log: path.join(dir, 'A5-2.jsonl') };
  assert.deepEqual(sessionLog(a).map((l) => l.text), ['Run 1', 'first', 'Run 2', 'second']);
  assert.ok(sessionLog(a)[1].at);
  fs.appendFileSync(a.log, '\n' + line('third')); // a live run grows
  assert.equal(sessionLog(a).at(-1).text, 'third');
  fs.rmSync(dir, { recursive: true });
});
