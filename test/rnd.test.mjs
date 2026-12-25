// The R&D agent (lib/rnd.mjs): sessions, one run at a time, answers posted back, no key, edits only in its clone.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { apply } from '../lib/commands.mjs';
import { loadConfig } from '../lib/config.mjs';
import { answerOf, pollRnd } from '../lib/rnd.mjs';
import { newState } from '../lib/store.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jo-rnd-'));
const cfg = loadConfig({ stateDir: tmp, claudeBin: path.join(here, 'rnd-brain.mjs'), repo: path.join(tmp, 'repo'), rndClones: path.join(tmp, 'clones'), runTimeoutMin: 120 });
fs.chmodSync(cfg.claudeBin, 0o755);
// A limit, not a budget: the stand-in waits for more input after its answer, so a run ends when the engine closes it
// (closeIdle, 3 s quiet); a loaded machine may take longer.
const until = async (f, ms = 60_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (f()) return; await new Promise((r) => setTimeout(r, 100)); } throw new Error('timed out'); };
const OWNER = { kind: 'owner' };

test('R&D: a message opens a session, the answer comes back, the next one resumes it', async () => {
  fs.mkdirSync(cfg.repo, { recursive: true });
  const s = newState({ major: 5 });
  assert.throws(() => apply(s, 'rnd.send', { text: 'hi' }, { kind: 'agent', id: 'A1', role: 'developer' }), /only the owner/);
  const { session } = apply(s, 'rnd.send', { text: 'How does the remark batching work?' }, OWNER);
  const r = s.rnd.sessions.find((x) => x.id === session);
  assert.equal(r.title, 'How does the remark batching work?');
  pollRnd(cfg, s);
  assert.equal(r.status, 'running');
  await until(() => { pollRnd(cfg, s); return r.status === 'idle'; });
  const a = r.messages.at(-1);
  assert.equal(a.from, 'rnd');
  assert.match(a.text, /^answer: How does the remark batching work\? \| new \| token rnd-[0-9a-f]{24} \| clone set \| guard on$/);
  assert.equal(r.cost_usd, 0.05);
  apply(s, 'rnd.send', { session, text: 'And the freeze?' }, OWNER);
  pollRnd(cfg, s);
  await until(() => { pollRnd(cfg, s); return r.status === 'idle'; });
  assert.match(r.messages.at(-1).text, /^answer: And the freeze\? \| resumed/);
  assert.equal(s.agents.length, 0, 'R&D never shows up as a release agent');
});

test('R&D: stop, rename and delete (its clone goes with it)', async () => {
  const s = newState({ major: 5 });
  const { session } = apply(s, 'rnd.send', { text: 'slow research' }, OWNER);
  const r = s.rnd.sessions[0];
  pollRnd(cfg, s);
  await until(() => { pollRnd(cfg, s); return r.activity === 'Bash: Reading the orch'; });
  apply(s, 'rnd.stop', { session }, OWNER);
  pollRnd(cfg, s);
  assert.equal(r.status, 'idle');
  assert.equal(r.messages.at(-1).text, 'Stopped.');
  apply(s, 'rnd.rename', { session, title: 'Sync research' }, OWNER);
  assert.equal(r.title, 'Sync research');
  const clone = path.join(cfg.rndClones, session);
  fs.mkdirSync(clone, { recursive: true });
  fs.writeFileSync(path.join(clone, 'x.txt'), 'x');
  apply(s, 'rnd.delete', { session }, OWNER);
  pollRnd(cfg, s);
  assert.equal(s.rnd.sessions.length, 0);
  assert.equal(fs.existsSync(clone), false);
});

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('R&D guard: edits in the repository are refused, its clone and its own memory are allowed', async () => {
  const { spawnSync } = await import('node:child_process');
  const guard = path.join(here, '../bin/rnd-guard.mjs');
  const repo = path.join(tmp, 'repo');
  const run = (file) => spawnSync(process.execPath, [guard], { input: JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: file } }), env: { ...process.env, RND_REPO: repo, RND_CLONE: path.join(tmp, 'clones', 'R9'), RND_MEMORY: path.join(repo, '.orch-memory/rnd.md') }, encoding: 'utf8' });
  const no = run(path.join(repo, 'orch/lib/flow.mjs'));
  assert.equal(no.status, 2);
  assert.match(no.stderr, /edits only in its own clone/);
  assert.equal(run(path.join(tmp, 'clones', 'R9', 'orch/lib/flow.mjs')).status, 0);
  assert.equal(run(path.join(repo, '.orch-memory/rnd.md')).status, 0);
});

test('R&D answers come as a video: the VIDEO line is played in the chat, long text goes back for one', () => {
  const s = { id: 'D9' };
  const file = path.join(tmp, 'answer.html');
  fs.writeFileSync(file, '<html>video</html>');
  const a = answerOf(cfg, s, `Cache is the win.\nVIDEO: ${file}`);
  assert.equal(a.text, 'Cache is the win.');
  assert.match(a.video, /^rnd-D9-\d+\.html$/);
  assert.equal(fs.readFileSync(path.join(cfg.stateDir, 'media', a.video), 'utf8'), '<html>video</html>');
  const long = answerOf(cfg, s, 'word '.repeat(300));
  assert.ok(long.redo && /TSVG video/.test(long.redo));
  const gone = answerOf(cfg, s, `Short.\nVIDEO: ${path.join(tmp, 'nope.html')}`);
  assert.ok(gone.redo && /not there/.test(gone.redo));
  assert.deepEqual(answerOf(cfg, { id: 'D9', redone: true }, 'word '.repeat(300)).video, null); // once per run
  assert.equal(answerOf(cfg, s, 'Yes, 4790.').video, null);
});
