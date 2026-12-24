// The owner's actor kind is 'owner' from 1.1.0 (S3e). A state written by 1.0.3 stores the old kind 'panth' in a
// message's from, a thread post's by, a talk's closed_by, the setup's by, a failure's aspect, a question's from, a
// later item's by and an R&D message's from. On its first load each scope keeps a copy in state.pre-1.1.0.json (only
// if that file is absent), rewrites every one of them to 'owner', saves, and the engine logs
// "actor kind owner: N items migrated" for that scope; a second load migrates 0. Text that only says the word stays.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createProject } from '../lib/projects.mjs';
import { migrateOwnerKind, newState, openStore } from '../lib/store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const JO_VARS = ['JO_TOKEN', 'JO_AGENT', 'JO_STATE_DIR', 'JO_REPO', 'JO_PROJECT', 'JO_MEMORY_DIR', 'JO_FLAG', 'JO_MAIN', 'JO_URL', 'JO_HOME_URL', 'JO_RND', 'JO_SETUP'];
const cleanEnv = (extra = {}) => { const e = { ...process.env }; for (const k of JO_VARS) delete e[k]; return { ...e, ...extra }; };
const OLD = 'panth';

// A 1.0.3-shaped state with 10 stored old owner kinds, and two texts that only hold the word.
function oldState() {
  const s = newState();
  s.chat.push({ id: 'C1', at: '2026-12-25T10:00:00.000Z', from: OLD, text: 'hello' });
  s.chat.push({ id: 'C2', at: '2026-12-25T10:01:00.000Z', from: OLD, kind: 'talk', to: ['A1'], text: OLD, read: [] });
  s.chat.push({ id: 'C3', at: '2026-12-25T10:02:00.000Z', from: OLD, kind: 'answer', question: 'Q1', text: 'Answered 1 decision' });
  s.chat.push({ id: 'C4', at: '2026-12-25T10:03:00.000Z', from: 'lead', text: 'Release 1.0.0 opened' });
  s.talks.push({ id: 'T1', agent: 'A1', status: 'closed', closed_by: OLD });
  s.setup = { done: true, by: OLD, summary: null };
  s.questions.push({ id: 'Q1', from: OLD, agent: null, text: 'Which?', status: 'answered' });
  s.rnd.sessions.push({ id: 'R1', messages: [{ id: 'm1', from: OLD, text: 'hi' }, { id: 'm2', from: 'rnd', text: OLD }] });
  s.releases.push({ id: '1.0.0', thread: [{ id: 'M1', by: OLD, agent: null, kind: 'note', text: 'a note' }], later: [{ id: 'L1', by: OLD, title: 'x' }], qaqc: [{ failures: [{ id: 'F1', aspect: OLD, sev: 'high' }] }], tasks: [] });
  return s;
}

const kinds = (s) => JSON.stringify(s).split(`"${OLD}"`).length - 1;

test('migrateOwnerKind rewrites every stored old owner kind and nothing else', () => {
  const s = oldState();
  assert.equal(kinds(s), 12); // 10 kinds + 2 texts
  assert.equal(migrateOwnerKind(s), 10);
  assert.equal(s.chat[0].from, 'owner');
  assert.equal(s.chat[1].text, OLD, 'a text is not an actor kind');
  assert.equal(s.chat[3].from, 'lead');
  assert.equal(s.talks[0].closed_by, 'owner');
  assert.equal(s.setup.by, 'owner');
  assert.equal(s.questions[0].from, 'owner');
  assert.equal(s.rnd.sessions[0].messages[0].from, 'owner');
  assert.equal(s.rnd.sessions[0].messages[1].text, OLD);
  assert.equal(s.releases[0].thread[0].by, 'owner');
  assert.equal(s.releases[0].later[0].by, 'owner');
  assert.equal(s.releases[0].qaqc[0].failures[0].aspect, 'owner');
  assert.equal(kinds(s), 2);
  assert.equal(migrateOwnerKind(s), 0, 'a second pass finds nothing');
});

test('openStore keeps state.pre-1.1.0.json once, migrates, saves; a second load migrates 0', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-migrate-'));
  const file = path.join(dir, 'state.json');
  const pre = path.join(dir, 'state.pre-1.1.0.json');
  const before = JSON.stringify(oldState(), null, 2);
  fs.writeFileSync(file, before);
  const a = openStore(dir);
  assert.equal(a.migrated, 10);
  assert.equal(fs.readFileSync(pre, 'utf8'), before, 'the copy is the state as 1.0.3 left it');
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(kinds(saved), 2);
  assert.equal(saved.chat[0].from, 'owner');
  // Second load: 0, and the copy is not overwritten.
  const b = openStore(dir);
  assert.equal(b.migrated, 0);
  assert.equal(fs.readFileSync(pre, 'utf8'), before);
  // A copy that is already there is never overwritten, even when there is something to migrate again.
  fs.writeFileSync(pre, 'kept');
  fs.writeFileSync(file, before);
  assert.equal(openStore(dir).migrated, 10);
  assert.equal(fs.readFileSync(pre, 'utf8'), 'kept');
});

test('a new scope has nothing to migrate and no copy at its first load', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-migrate-new-'));
  const s = openStore(dir);
  assert.equal(s.migrated, 0);
  assert.equal(fs.existsSync(path.join(dir, 'state.pre-1.1.0.json')), false);
});

test('the engine migrates home, proja and projb at its first start and logs each count; a second start logs 0', { timeout: 120_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-migrate-engine-'));
  const home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ owner: 'Owner', demo: false }, null, 2) + '\n');
  const wanted = { proja: 10, projb: 3 };
  for (const [id, name] of [['proja', 'Alpha'], ['projb', 'Beta']]) {
    const repo = path.join(dir, 'repos', id);
    fs.mkdirSync(repo, { recursive: true });
    createProject(home, { id, name, repo });
  }
  const write = (stateDir, s) => { fs.mkdirSync(stateDir, { recursive: true }); fs.writeFileSync(path.join(stateDir, 'state.json'), JSON.stringify(s, null, 2)); };
  write(path.join(home, 'projects', 'proja', 'state'), oldState());
  const b = newState();
  b.chat.push({ id: 'C1', from: OLD, text: 'a' }, { id: 'C2', from: OLD, text: 'b' });
  b.talks.push({ id: 'T1', closed_by: OLD });
  write(path.join(home, 'projects', 'projb', 'state'), b);
  const h = newState();
  h.rnd.sessions.push({ id: 'R1', messages: [{ id: 'm1', from: OLD, text: 'hi' }] });
  write(path.join(home, 'home'), h);

  const logFile = path.join(home, 'engine.log');
  const start = async (from) => {
    const port = 49000 + Math.floor(Math.random() * 900);
    const env = cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_HTTPS_PORT: '0', JO_CLAUDE_BIN: path.join(HERE, 'brain.mjs'), JO_TICK_MS: '300', JO_BELL_CMD: '' });
    const eng = spawn(process.execPath, [path.join(HERE, '../lib/engine.mjs')], { env, stdio: 'ignore' });
    const end = Date.now() + 30_000;
    let lines = [];
    while (Date.now() < end) {
      const log = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').slice(from) : '';
      lines = log.split('\n').filter((l) => l.includes('actor kind owner:'));
      if (lines.length >= 3) break;
      await sleep(150);
    }
    eng.kill('SIGTERM');
    await new Promise((r) => (eng.exitCode != null ? r() : eng.once('exit', r)));
    return lines;
  };
  const count = (lines, scope) => {
    const l = lines.filter((x) => x.endsWith(`(${scope})`));
    assert.equal(l.length, 1, `one line for ${scope}: ${lines.join('\n')}`);
    return Number(l[0].match(/actor kind owner: (\d+) items migrated/)[1]);
  };
  const first = await start(0);
  assert.equal(count(first, 'home'), 1);
  assert.equal(count(first, 'project proja'), wanted.proja);
  assert.equal(count(first, 'project projb'), wanted.projb);
  for (const sd of [path.join(home, 'home'), path.join(home, 'projects', 'proja', 'state'), path.join(home, 'projects', 'projb', 'state')]) {
    assert.ok(fs.existsSync(path.join(sd, 'state.pre-1.1.0.json')), sd);
    const st = JSON.parse(fs.readFileSync(path.join(sd, 'state.json'), 'utf8'));
    const left = JSON.stringify(st).match(new RegExp(`"(kind|from|by|closed_by|aspect)":"${OLD}"`, 'g'));
    assert.equal(left, null, `${sd} keeps no old kind`);
  }
  const second = await start(fs.readFileSync(logFile, 'utf8').length);
  assert.equal(count(second, 'home'), 0);
  assert.equal(count(second, 'project proja'), 0);
  assert.equal(count(second, 'project projb'), 0);
});
