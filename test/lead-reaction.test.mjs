// 1.3.0 L1, L2 (interface I1): the lead takes the owner's feature or bug with a thumbs-up on the item,
// reactions: [{ by: 'lead', kind: 'thumbsup', at }], and posts no "Feature noted." / "Bug noted." message. An approved
// R&D message is not the owner's: none. A message added to a product owner request gets it when it is written into the
// session (A5), one that went to the lead instead when it is routed (A6). Older items stay as they are; every other
// lead message still posts.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { apply } from '../lib/commands.mjs';
import { loadConfig } from '../lib/config.mjs';
import { claim, decide, finish } from '../lib/flow.mjs';
import * as lead from '../lib/lead.mjs';
import { deliverLive } from '../lib/runner.mjs';
import { newState } from '../lib/store.mjs';

const OWNER = { kind: 'owner' };
const OLD_FEATURE = 'Feature noted. The product owner takes it from here; I will bring you their questions.';
const OLD_BUG = 'Bug noted. QAQC reproduces it first, then it becomes a patch release.';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-reaction-'));
const cfg = loadConfig({ home: dir, stateDir: dir, maxAgents: 20, maxDevs: 3 });
const acks = (s) => s.chat.filter((m) => m.from === 'lead' && (m.text === OLD_FEATURE || m.text === OLD_BUG || /noted\./i.test(m.text)));
const thumbs = (m) => (m.reactions ?? []).map((r) => [r.by, r.kind, typeof r.at]);
const fresh = () => { const s = newState(); s.engine.paused = false; s.setup = { done: true }; return s; }; // set up: the lead takes work (1.2.7 G1)

test('an owner feature and an owner bug: a thumbs-up, no acknowledgement message (L1, L2)', () => {
  const s = fresh();
  const t0 = Date.now();
  const f = apply(s, 'chat.send', { text: 'Check the numbers page.', kind: 'feature' }, OWNER);
  assert.deepEqual(thumbs(f), [['lead', 'thumbsup', 'number']]);
  assert.ok(f.reactions[0].at >= t0 && f.reactions[0].at <= Date.now(), 'at: when the lead took it, in ms');
  assert.deepEqual(Object.keys(f.reactions[0]).sort(), ['at', 'by', 'kind'], 'interface I1 exactly');
  // A bug on a built product.
  s.releases.push({ id: '1.0.0', kind: 'major', stage: 'achieved', stages: { achieved: { started_at: new Date().toISOString() } }, thread: [], tasks: [], qaqc: [], qaqcPlan: [] });
  const b = apply(s, 'chat.send', { text: 'The dock flickers.', kind: 'bug' }, OWNER);
  assert.deepEqual(thumbs(b), [['lead', 'thumbsup', 'number']]);
  assert.equal(acks(s).length, 0, 'no "Feature noted." or "Bug noted."');
  assert.deepEqual(s.chat.map((m) => m.from), ['owner', 'owner'], 'nothing else in the Lead room');
  // A room message to an agent and an answer are not features: no thumbs-up.
  lead.react(s, f);
  assert.equal(f.reactions.length, 1, 'once per item');
});

test('an approved R&D message gets none (L1)', () => {
  const s = fresh();
  const m = lead.takeRndMessage(s, { kind: 'feature', text: 'From the R&D thread', via: { project: 'projb', name: 'Beta', thread: 'R1', title: 't', id: 'RM1', edited: false } });
  assert.equal(m.reactions, undefined);
  assert.equal(s.chat.length, 1, 'no acknowledgement message either');
  assert.equal(m.status, 'new', 'still routed like a feature');
});

test('A5 gets it when written into the session; A6 when routed (L1)', () => {
  const s = fresh();
  s.roadmap.set_at = new Date().toISOString();
  apply(s, 'chat.send', { text: 'Feature one', kind: 'feature' }, OWNER);
  const [j] = decide(s, cfg);
  assert.equal(j.job, 'feature');
  const fifo = path.join(dir, 'A1.in');
  execFileSync('mkfifo', [fifo]);
  const reader = fs.openSync(fifo, fs.constants.O_RDWR); // the session's end of its pipe
  const log = path.join(dir, 'A1-1.jsonl');
  fs.writeFileSync(log, '{"type":"assistant","message":{"content":[]}}\n');
  const a = { id: 'A1', role: 'product-owner', job: 'feature', chat: j.chat, status: 'running', pid: process.pid, input: fifo, log, session_id: 'x' };
  s.agents.push(a);
  claim(s, j, a);
  const added = apply(s, 'chat.send', { text: 'and billing', kind: 'feature', to: 'A1' }, OWNER);
  assert.equal(added.reactions, undefined, 'not yet: when it is written in');
  assert.ok(deliverLive(cfg, s));
  assert.deepEqual(thumbs(added), [['lead', 'thumbsup', 'number']]);
  const buf = Buffer.alloc(65_536);
  const n = fs.readSync(reader, buf, 0, buf.length, null); // what is in the pipe now (never read it to an end: there is none)
  assert.match(buf.subarray(0, n).toString('utf8'), /and billing/, 'written into the session');
  // The job ends; the next message to it goes the A6 way, with the thumbs-up.
  fs.appendFileSync(log, '{"type":"result","structured_output":{"status":"done","summary":"ok"}}\n');
  const late = apply(s, 'chat.send', { text: 'one more', kind: 'feature', to: 'A1' }, OWNER);
  assert.deepEqual([late.rerouted, late.status, late.added, late.to], ['A1', 'new', undefined, undefined]);
  assert.deepEqual(thumbs(late), [['lead', 'thumbsup', 'number']]);
  // Setup open again (jo setup reopen): a message to the ended request would reach the lead as a feature, so it is
  // refused like any feature, nothing stored (1.2.7 G1, S4).
  s.setup = { done: false, reopened_at: new Date().toISOString() };
  const count = s.chat.length;
  assert.throws(() => apply(s, 'chat.send', { text: 'while reopened', kind: 'feature', to: 'A1' }, OWNER), (e) => e.message === "Setup isn't done yet. Finish it in the Setup thread, then send this again.");
  assert.equal(s.chat.length, count);
  s.setup = { done: true };
  // The request's outcome covers the added message (one summary, one product owner).
  a.pid = null;
  finish(s, a, { status: 'done', summary: 'written into Product Knowledge' }, cfg);
  assert.deepEqual([added.status, added.outcome], ['done', 'written into Product Knowledge']);
  assert.equal(acks(s).length, 0);
  fs.closeSync(reader);
});

test('older items keep their acknowledgements; every other lead message still posts (L2)', () => {
  const s = fresh();
  const old = [
    { id: 'C1', at: '2026-12-01T10:00:00.000Z', from: 'owner', kind: 'feature', text: 'old one', status: 'done' },
    { id: 'C2', at: '2026-12-01T10:00:00.100Z', from: 'lead', kind: 'ack', text: OLD_FEATURE },
  ];
  s.chat.push(...structuredClone(old));
  s.seq.chat = 2;
  apply(s, 'chat.send', { text: 'new one', kind: 'feature' }, OWNER);
  assert.deepEqual(s.chat.slice(0, 2), old, 'nothing rewritten or backfilled');
  // A bug with nothing released yet: the lead still says so.
  apply(s, 'chat.send', { text: 'a bug before anything shipped', kind: 'bug' }, OWNER);
  decide(s, cfg);
  assert.ok(s.chat.some((m) => m.from === 'lead' && m.text === 'Nothing is released yet, so I passed your note to the product owner as product input.'));
  const r = lead.startRelease(s, { title: 'Core', goal: 'It boots' });
  // Release lines go to the release thread, never the Lead room (1.7.0 N4).
  assert.ok(r.thread.some((m) => m.by === 'lead' && m.text === `Release ${r.id} started: Core.`));
  assert.ok(!s.chat.some((m) => m.from === 'lead' && /started: Core/.test(m.text)));
  lead.achieved(s, r);
  assert.ok(r.thread.some((m) => m.by === 'lead' && /is achieved/.test(m.text)));
  assert.ok(!s.chat.some((m) => m.from === 'lead' && /is achieved/.test(m.text)));
  lead.stop(s, 'the roadmap is done');
  assert.ok(s.chat.some((m) => m.from === 'lead' && m.text === 'The engine stopped: the roadmap is done'));
  // A question with no agent behind it is still relayed, and an answer still passed on.
  const q = apply(s, 'ask', { title: 'Which one?', form: { questions: [{ id: 'a', q: 'Pick', options: ['x', 'y'] }] } }, { kind: 'main' });
  assert.ok(s.chat.some((m) => m.from === 'lead' && m.kind === 'question' && m.question === q.id));
  apply(s, 'question.answer', { question: q.id, answers: { a: 'x' } }, OWNER);
  assert.ok(s.chat.some((m) => m.from === 'lead' && /^Passed your answers to/.test(m.text)));
  assert.equal(acks(s).length, 1, 'only the old one');
});
