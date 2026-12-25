// The owner's actor kind is 'owner' from 1.1.0 (S3e). A state written by 1.0.3 stores the old kind 'panth' in a
// message's from, a thread post's by, a talk's closed_by, the setup's by, a failure's aspect, a question's from, a
// later item's by and an R&D message's from. On its first load each scope keeps a copy in state.pre-1.1.0.json (only
// if that file is absent), rewrites every one of them to 'owner', saves, and the engine logs
// "actor kind owner: N items migrated" for that scope; a second load migrates 0. Text that only says the word stays.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createProject } from '../lib/projects.mjs';
import { migrateOwnerKind, newState, openStore } from '../lib/store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// A port the system gives (listen on 0 on 0.0.0.0, like the engine), only >= 50000: no test file picks a fixed range
// there, so two files running at once never meet on one (1.3.1 C3).
const freePort = async () => { for (;;) { const p = await new Promise((ok, bad) => { const s = net.createServer(); s.on('error', bad); s.listen(0, '0.0.0.0', () => { const { port } = s.address(); s.close(() => ok(port)); }); }); if (p >= 50_000) return p; } };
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
    const port = await freePort(); // the test reads the log, not the API: a port taken in between shows as no line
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

// 1.1.1 R1 (F44): 1.0.3 stored who resolved a remark as actor.id ?? actor.kind, so a remark the owner resolved holds
// the old kind in resolved_by. 1.1.0 did not rewrite it; 1.1.1 does, also in a store 1.1.0 already migrated.
test('R1a: resolved_by holding the old kind becomes owner and is counted', () => {
  const s = { releases: [{ id: '1.0.0', thread: [{ id: 'M1', by: OLD, kind: 'remark', status: 'resolved', resolved_by: OLD }] }] };
  assert.equal(migrateOwnerKind(s), 2);
  assert.equal(s.releases[0].thread[0].by, 'owner');
  assert.equal(s.releases[0].thread[0].resolved_by, 'owner');
});

test('R1b: resolved_by holding an agent id, a persona or owner stays; a body with the word stays', () => {
  for (const v of ['A12', 'lead', 'owner']) {
    const s = { releases: [{ thread: [{ id: 'M1', by: 'developer', status: 'resolved', resolved_by: v }] }] };
    assert.equal(migrateOwnerKind(s), 0, v);
    assert.equal(s.releases[0].thread[0].resolved_by, v);
  }
  const text = `Ask ${OLD} first`;
  const s = { releases: [{ thread: [{ id: 'M2', by: 'lead', text, resolution: OLD, status: 'resolved', resolved_by: 'A3' }] }] };
  assert.equal(migrateOwnerKind(s), 0);
  assert.equal(s.releases[0].thread[0].text, text);
  assert.equal(s.releases[0].thread[0].resolution, OLD, 'a resolution text is not an actor kind');
});

test('R1c: a store the 1.1.0 rule migrated is fixed at the next load; the copy stays; then 0', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-migrate-r1c-'));
  const file = path.join(dir, 'state.json');
  const pre = path.join(dir, 'state.pre-1.1.0.json');
  const s = oldState();
  s.releases[0].thread.push({ id: 'M2', by: OLD, kind: 'remark', to: 'task-manager', status: 'resolved', resolution: 'ok', resolved_by: OLD });
  s.releases[0].thread.push({ id: 'M3', by: 'developer', kind: 'remark', to: 'task-manager', status: 'resolved', resolution: 'ok', resolved_by: OLD });
  s.releases[0].thread.push({ id: 'M4', by: 'developer', kind: 'remark', to: 'qaqc', status: 'resolved', resolution: 'ok', resolved_by: 'A7' });
  fs.writeFileSync(file, JSON.stringify(s, null, 2));
  // The 1.1.0 rule (resolved_by not among the keys), as lib/store.mjs of 1.1.0 ran it: copy once, migrate, save.
  const keys110 = new Set(['kind', 'from', 'by', 'closed_by', 'aspect']);
  const walk = (v) => { let n = 0; if (Array.isArray(v)) { for (const x of v) n += walk(x); return n; } if (!v || typeof v !== 'object') return 0; for (const [k, x] of Object.entries(v)) { if (x === OLD && keys110.has(k)) { v[k] = 'owner'; n++; } else n += walk(x); } return n; };
  fs.copyFileSync(file, pre, fs.constants.COPYFILE_EXCL);
  const st = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(walk(st), 11, 'the 1.1.0 rule: the 10 kinds and M2 by');
  fs.writeFileSync(file, JSON.stringify(st, null, 2));
  const copy = fs.readFileSync(pre);
  const left = (f) => JSON.parse(fs.readFileSync(f, 'utf8')).releases[0].thread.filter((m) => m.resolved_by === OLD).length;
  assert.equal(left(file), 2, 'resolved_by still the old kind after 1.1.0');
  // The fixed rule: the 2 left fields, counted; the copy byte-identical.
  const a = openStore(dir);
  assert.equal(a.migrated, 2);
  assert.equal(left(file), 0);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8')).releases[0].thread;
  assert.deepEqual(saved.map((m) => m.resolved_by ?? null), [null, 'owner', 'owner', 'A7']);
  assert.ok(fs.readFileSync(pre).equals(copy), 'state.pre-1.1.0.json not overwritten');
  // A third load migrates 0.
  assert.equal(openStore(dir).migrated, 0);
  assert.ok(fs.readFileSync(pre).equals(copy));
  await sleep(350); // the stores' change timers
});

test('R1c: the engine logs the remaining resolved_by count for a store 1.1.0 migrated, then 0', { timeout: 120_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-migrate-r1c-eng-'));
  const home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ owner: 'Owner', demo: false }, null, 2) + '\n');
  const repo = path.join(dir, 'repos', 'proja');
  fs.mkdirSync(repo, { recursive: true });
  createProject(home, { id: 'proja', name: 'Alpha', repo });
  const sd = path.join(home, 'projects', 'proja', 'state');
  fs.mkdirSync(sd, { recursive: true });
  // As 1.1.0 left it: every key migrated but resolved_by (3 remarks), and its copy beside it.
  const s = newState();
  s.releases.push({ id: '1.0.0', thread: [1, 2, 3].map((i) => ({ id: `M${i}`, by: 'owner', kind: 'remark', status: 'resolved', resolution: 'ok', resolved_by: OLD })), tasks: [] });
  fs.writeFileSync(path.join(sd, 'state.json'), JSON.stringify(s, null, 2));
  fs.writeFileSync(path.join(sd, 'state.pre-1.1.0.json'), 'as 1.0.3 left it');
  const logFile = path.join(home, 'engine.log');
  const start = async (from) => {
    const port = await freePort(); // the test reads the log, not the API: a port taken in between shows as no line
    const env = cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_HTTPS_PORT: '0', JO_CLAUDE_BIN: path.join(HERE, 'brain.mjs'), JO_TICK_MS: '300', JO_BELL_CMD: '' });
    const eng = spawn(process.execPath, [path.join(HERE, '../lib/engine.mjs')], { env, stdio: 'ignore' });
    const end = Date.now() + 30_000;
    let line = null;
    while (Date.now() < end && !line) {
      const log = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').slice(from) : '';
      line = log.split('\n').find((l) => l.endsWith('(project proja)') && l.includes('actor kind owner:')) ?? null;
      if (!line) await sleep(150);
    }
    eng.kill('SIGTERM');
    await new Promise((r) => (eng.exitCode != null ? r() : eng.once('exit', r)));
    return Number(line?.match(/actor kind owner: (\d+) items migrated/)?.[1]);
  };
  assert.equal(await start(0), 3);
  const st = JSON.parse(fs.readFileSync(path.join(sd, 'state.json'), 'utf8'));
  assert.deepEqual(st.releases[0].thread.map((m) => m.resolved_by), ['owner', 'owner', 'owner']);
  assert.equal(fs.readFileSync(path.join(sd, 'state.pre-1.1.0.json'), 'utf8'), 'as 1.0.3 left it');
  assert.equal(await start(fs.readFileSync(logFile, 'utf8').length), 0);
});
