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
  assert.equal(calls[0], '- Q1 form: Which "server"; $(x)?'); // the need line (1.7.0 N2, S3 form)
  assert.equal(at(30), false);
  state = JSON.parse(JSON.stringify(state)); // the engine restarts
  assert.equal(at(60), false);
  assert.equal(at(61), true);
  state.questions.push({ id: 'Q2', text: 'New one', status: 'open' }); // a new question rings at once, and both share the clock
  assert.equal(at(70), true);
  assert.equal(at(121), false);
  assert.equal(at(130), true);
  assert.match(calls.at(-1), /Q1[\s\S]*Q2/);
  state.questions[0].status = 'answered';
  state.questions[1].status = 'withdrawn';
  assert.equal(at(600), false);
  state.questions.push({ id: 'Q3', text: 'x', status: 'open' });
  assert.equal(at(601, { bell: false }), false);
});

test('N2: an R&D message, a restart due and a stopped Quick release ring at once, then hourly; release news never rings', () => {
  const calls = [];
  const run = (cmd, args, opts) => calls.push(opts.env.BELL_TEXT);
  const t0 = Date.parse('2026-12-27T10:00:00Z');
  const cfg = { bell: true, bellEveryMin: 60, bellCmd: 'true', projectId: 'alpha', name: 'Alpha' };
  const at = (min) => ring(state, cfg, { now: t0 + min * 60_000, run });
  const state = { questions: [], talks: [], leadMessages: [], releases: [], agents: [], chat: [], engine: { started_at: '2026-12-27T09:00:00Z' } };
  // News is not a need: a release started, achieved, patched, dropped, an agent done, a later item, a thumbs-up.
  state.releases.push({ id: '1.0.0', stage: 'achieved', thread: [], ops: [{ id: 'O2', title: 'Not a restart', status: 'done', at: '2026-12-27T09:30:00Z' }], later: [{ id: 'L1' }] });
  state.releases.push({ id: '1.1.0', stage: 'dropped', thread: [], stopped: { at: '2026-12-27T09:40:00Z', why: 'x', tries: 3 } });
  state.releases.push({ id: '1.2.0', stage: 'planning', thread: [{ by: 'lead', kind: 'release', text: 'Release 1.2.0 started: Core.' }] });
  state.agents.push({ id: 'A1', status: 'done' });
  state.chat.push({ id: 'C1', from: 'owner', kind: 'feature', text: 'x', reactions: [{ by: 'lead', kind: 'thumbsup', at: t0 }] });
  assert.equal(at(0), false, 'no need: no ring');
  // An R&D message waiting for Approve or Reject rings at once.
  state.leadMessages.push({ id: 'RM3', status: 'waiting', to: 'beta', toName: 'Beta', text: 'Check the 1.1 numbers against the tests', at: '2026-12-27T10:01:00Z' });
  assert.equal(at(1), true);
  assert.equal(calls.at(-1), 'Alpha\n- RM3 R&D message to Beta: Check the 1.1 numbers against the tests (since 10:01)'.replace('10:01', new Date('2026-12-27T10:01:00Z').toTimeString().slice(0, 5)));
  assert.equal(at(30), false);
  // A restart due (an operation marked restart, done after this engine started) rings at once.
  state.releases[0].ops.push({ id: 'O1', title: 'Restart orch to load 1.0.0', status: 'done', restart: true, at: '2026-12-27T10:40:00Z' });
  assert.equal(at(40), true);
  assert.match(calls.at(-1), /^Alpha\n- O1 restart due: Restart orch to load 1\.0\.0 \(since \d\d:\d\d\)$/, 'the lines of what rang');
  // A stopped Quick release rings at once.
  state.releases[2].stopped = { at: '2026-12-27T10:50:00Z', why: 'its test command failed 3 times', tries: 3 };
  assert.equal(at(50), true);
  assert.match(calls.at(-1), /- 1\.2\.0 stopped: its test command failed 3 times/);
  assert.equal(at(100), false, 'all share one clock from the last ring');
  assert.equal(at(110), true, 'then every bellEveryMin');
  assert.equal(calls.at(-1).split('\n').length, 4, 'all three ring together');
  // They stop: approved, restarted (the next engine start), retried.
  state.leadMessages[0].status = 'sent';
  state.engine.started_at = '2026-12-27T12:00:00Z';
  delete state.releases[2].stopped;
  assert.equal(at(600), false);
  assert.deepEqual(Object.keys(state.rung ?? {}), [], 'clocks of gone needs are dropped');
  // A new release starting never rings.
  state.releases.push({ id: '1.3.0', stage: 'queued', thread: [] });
  assert.equal(at(601), false);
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
