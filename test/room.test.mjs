// The main room: an agent comes in, the owner writes to it directly, it leaves with what was settled.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { needs, ring } from '../lib/bell.mjs';
import { apply } from '../lib/commands.mjs';
import { loadConfig } from '../lib/config.mjs';
import { standing } from '../lib/doctor.mjs';
import { decide, finish } from '../lib/flow.mjs';
import { flagFile, syncFlags, take } from '../lib/room.mjs';
import { createServer } from '../lib/server.mjs';
import { makeRelease, newState, openStore } from '../lib/store.mjs';

const OWNER = { kind: 'owner' };
const as = (a) => ({ kind: 'agent', id: a.id, role: a.role });
const cfg = loadConfig({ maxAgents: 2, maxDevs: 1 });
function world() {
  const s = newState({ major: 5 });
  s.engine.paused = false;
  const r = makeRelease({ id: '5.0.0', title: 'Core' });
  r.stage = 'build';
  r.tasks = [{ id: 'T1', title: 'x', deps: [], paths: ['a/'], status: 'doing', agent: 'A1' }, { id: 'T2', title: 'y', deps: [], paths: ['b/'], status: 'doing', agent: 'A2' }];
  s.releases.push(r);
  const mk = (id, role, extra) => { const a = { id, role, job: 'build', release: '5.0.0', status: 'running', started_at: new Date().toISOString(), runs: 1, token: `tok-${id}`, ...extra }; s.agents.push(a); return a; };
  return { s, r, a1: mk('A1', 'developer', { task: 'T1' }), a2: mk('A2', 'developer', { task: 'T2' }), qa: mk('A3', 'qaqc', { job: 'qaqc' }) };
}

test('several agents in the room: a message reaches only who it is for', () => {
  const { s, r, a1, a2, qa } = world();
  assert.throws(() => apply(s, 'room.say', { text: 'hi' }, as(a1)), /first `jo room join/);
  assert.throws(() => apply(s, 'room.join', { topic: 'Mail', text: 'x'.repeat(601) }, as(a1)), /at most 600/);
  assert.equal(s.talks.length, 0, 'a refused message leaves nobody in the room');
  apply(s, 'room.join', { topic: 'Mail', text: 'Did the code arrive?', options: ['Yes', 'No'] }, as(a1));
  apply(s, 'room.join', { topic: 'Colour', text: 'Blue?' }, as(qa));
  assert.throws(() => apply(s, 'chat.send', { text: 'x', to: ['A2'] }, OWNER), /not in the main room/);
  const n = s.chat.length;
  apply(s, 'chat.send', { text: 'yes it did', to: ['A1'] }, OWNER);
  assert.equal(s.chat.length, n + 1, 'the lead adds nothing in between');
  assert.equal(take(s, 'A3'), null);
  assert.match(take(s, 'A1'), /> yes it did/);
  assert.equal(take(s, 'A1'), null, 'once');
  apply(s, 'chat.send', { text: 'stop for today', to: ['A1', 'A3'] }, OWNER);
  assert.throws(() => apply(s, 'room.leave', { text: 'ok' }, as(a1)), /not read/);
  assert.match(take(s, 'A3'), /stop for today/);
  take(s, 'A1');
  apply(s, 'room.leave', { text: 'Codes arrive in 10 s' }, as(a1));
  assert.match(r.thread.at(-1).text, /Settled with the owner.*Codes arrive/);
  apply(s, 'room.leave', { text: 'Blue', product: true }, as(qa));
  assert.equal(r.thread.at(-1).to, 'product-owner');
  assert.throws(() => apply(s, 'chat.send', { text: 'x', to: 'A1' }, OWNER), /not in the main room/);
});

test('The owner away: the agent waits without a run, is not stuck, and comes back first, past the limits', () => {
  const { s, a1 } = world();
  apply(s, 'room.join', { topic: 'Mail', text: 'Did it arrive?' }, as(a1));
  finish(s, a1, { status: 'waiting', summary: 'in the room' }, cfg);
  a1.ended_at = new Date(Date.now() - 5 * 3600_000).toISOString();
  assert.equal(a1.status, 'waiting');
  assert.deepEqual(decide(s, cfg).filter((j) => j.resume), []);
  assert.deepEqual(standing(s), [], 'waiting for the owner is not a fault');
  s.agents.push({ id: 'A9', role: 'developer', job: 'build', release: '5.0.0', task: 'T9', status: 'running' }, { id: 'A10', role: 'qaqc', job: 'qaqc', release: '5.0.0', status: 'running' }); // every place taken
  apply(s, 'chat.send', { text: 'yes', to: 'A1' }, OWNER);
  assert.deepEqual(decide(s, cfg)[0], { resume: 'A1', urgent: true });
  assert.match(a1.next_prompt, /> yes/);
});

test('what the owner writes while an agent works is never lost', () => {
  const { s, a1 } = world();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-room-'));
  const c = { ...cfg, stateDir: dir };
  apply(s, 'room.join', { topic: 'Mail', text: 'Trying it now' }, as(a1));
  syncFlags(c, s);
  assert.ok(!fs.existsSync(flagFile(c, 'A1')));
  apply(s, 'chat.send', { text: 'wait, not that one', to: 'A1' }, OWNER);
  syncFlags(c, s);
  assert.ok(fs.existsSync(flagFile(c, 'A1')), 'the hook sees the flag');
  finish(s, a1, { status: 'done', summary: 'built' }, cfg); // it finished before it looked
  assert.equal(a1.status, 'resume');
  assert.match(a1.next_prompt, /not that one[\s\S]*You had just finished/);
  assert.equal(s.releases[0].tasks[0].status, 'doing');
  a1.status = 'running';
  finish(s, a1, { status: 'done', summary: 'built' }, cfg);
  assert.equal(s.talks[0].status, 'closed', 'a finished agent does not stay in the room');
  assert.equal(s.chat.at(-1).kind, 'leave');
});

test('a form: the agent comes in with it, the answer goes straight back, the talk goes on', () => {
  const { s, a1 } = world();
  const form = { title: 'Two things', questions: [{ id: 'a', q: 'A?', options: ['1', '2'] }] };
  const q = apply(s, 'ask', { form, video: 'v.html' }, as(a1));
  assert.deepEqual(s.chat.map((m) => m.kind), ['join', 'question']);
  assert.throws(() => apply(s, 'room.leave', { text: 'x' }, as(a1)), /form is still open/);
  finish(s, a1, { status: 'waiting', summary: 'asked', question_id: q.id }, cfg);
  apply(s, 'chat.send', { text: 'what is 2?', to: 'A1' }, OWNER); // they ask back instead of answering
  decide(s, cfg);
  assert.equal(a1.status, 'resume');
  assert.match(a1.next_prompt, /what is 2/);
  a1.status = 'running';
  finish(s, a1, { status: 'waiting', summary: 'explained' }, cfg);
  assert.equal(a1.question, q.id, 'the form still waits');
  apply(s, 'question.answer', { question: q.id, answers: { a: '1' } }, OWNER);
  decide(s, cfg);
  assert.match(a1.next_prompt, /answered your question Q1/);
  a1.status = 'running';
  apply(s, 'room.close', { agent: 'A1' }, OWNER);
  assert.match(take(s, 'A1'), /The owner ended the talk/);
  assert.equal(take(s, 'A1'), null);
});

test('the bell counts an agent in the room, but not in the middle of a talk', () => {
  const { s, a1 } = world();
  const rung = [];
  const at = (min) => ring(s, { bell: true, bellEveryMin: 60, bellCmd: 'true' }, { now: Date.now() + min * 60_000, run: (c, a, o) => rung.push(o.env.BELL_TEXT) });
  apply(s, 'room.join', { topic: 'Mail', text: 'Did it arrive?' }, as(a1));
  assert.equal(at(0), false, 'it only said something');
  s.talks[0].asks_at = new Date().toISOString();
  assert.equal(needs(s).length, 1);
  assert.equal(at(0), true);
  assert.match(rung[0], /^- A1 talk: Mail \(since (\d{1,2} [A-Z][a-z]{2} )?\d{2}:\d{2}\)$/, 'the need line in the status form; no project name line without cfg.projectId');
  apply(s, 'chat.send', { text: 'yes', to: 'A1' }, OWNER);
  assert.equal(at(1), false);
  s.talks[0].asks_at = new Date().toISOString(); // it asks again a moment later
  assert.equal(at(2), false, 'The owner is there');
  assert.equal(at(6), true, 'they left without answering');
});

test('the standing request returns the moment the owner writes; only the agent itself can read it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-room-'));
  const store = openStore(dir);
  const { s } = world();
  store.replace(s);
  // The folder is set after loadConfig: a JO_STATE_DIR in the environment (an agent's shell) wins over the
  // stateDir argument, and the server then looked for the picture in that other inbox (404 since dc2acd6).
  const server = createServer({ cfg: { ...loadConfig(), stateDir: dir, memoryDir: path.join(dir, 'memory') }, store });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const next = (wait, t = 'tok-A1') => fetch(`${base}/api/room/next?wait=${wait}`, { headers: { authorization: `Bearer ${t}` } });
  const cmd = (name, args, t) => fetch(`${base}/api/cmd`, { method: 'POST', headers: t ? { authorization: `Bearer ${t}` } : {}, body: JSON.stringify({ name, args }) });
  try {
    assert.equal((await next(0, 'nope')).status, 401);
    assert.equal((await fetch(`${base}/api/room/next`)).status, 401);
    assert.equal((await next(1)).status, 400, 'not in the room');
    assert.equal((await (await next(0)).json()).news, null);
    await cmd('room.join', { topic: 'Mail', text: 'Did it arrive?' }, 'tok-A1');
    const p = next(20);
    await new Promise((r) => setTimeout(r, 150));
    assert.ok(s.talks[0].asks_at, 'the page shows that it waits');
    const t0 = Date.now();
    await cmd('chat.send', { text: 'yes', to: ['A1'] });
    assert.match((await (await p).json()).news, /> yes/);
    assert.ok(Date.now() - t0 < 1000);
    fs.mkdirSync(path.join(dir, 'inbox'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'inbox', '1-a.png'), 'png');
    fs.writeFileSync(path.join(dir, 'inbox', '1-a.zip'), 'zip');
    assert.equal((await fetch(`${base}/file/1-a.png`)).status, 200);
    const zip = await fetch(`${base}/file/1-a.zip`); // any plain inbox file opens or downloads from its chip (1.2.0 C3)
    assert.equal(zip.status, 200);
    assert.match(zip.headers.get('content-disposition') ?? '', /^attachment/);
    assert.equal((await fetch(`${base}/file/..%2Fstate.json`)).status, 400); // a bad name (1.1.0 S4b)
  } finally { server.close(); }
});
