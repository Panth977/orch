// Full-disk and broken-project-load resilience (1.11.0 F1-F4, T1):
//   F1, F2  unwritable ORCH_HOME/home (chmod 0500, EACCES): engine stays up across 3+ ticks, 1 fail line,
//           GET /api/state 200 JSON, mutating home commands return 500 "Could not save home state: EACCES." with no
//           mutation, read-only home commands return 200, settings.set/tts.set never return the home-save 500,
//           projects keep ticking; chmod 0700 recovers with 1 "home: saving again" line within 2 ticks
//   F2 undo post-command save failure (ENOSPC) restores pre-command JSON snapshot in memory and returns 500
//   F2/F3   unwritable engine.pid, status.md/status.json, and engine.log: engine stays up (no uncaught exception),
//           1 fail line and 1 recovery line each for engine.pid and status file, 0 leftover .tmp files
//   F4      registry.refresh() catches openStore failures per project (corrupt JSON, unwritable state dir, mkdirSync
//           failure, migration backup copy failure without corrupting state.json): 1 cannot-open line per project,
//           healthy projects load and tick, cleanup logs K5 and deletes 0 agent folders, fixing loads both with 1
//           opened-again line each
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { homeCfg } from '../lib/config.mjs';
import { homeApply, openHome } from '../lib/home.mjs';
import { createProject } from '../lib/projects.mjs';
import { markOff } from '../lib/runner.mjs';
import { ORIGIN_MS, createHandler } from '../lib/server.mjs';
import { createStatusWriter } from '../lib/status.mjs';
import { OLD_TALK_FIELD, newState, openStore } from '../lib/store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OLD_KIND = OLD_TALK_FIELD.replace(/_at$/, '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIN = 60_000;
const TICK = 200;

const freePort = async () => {
  for (;;) {
    const p = await new Promise((ok, bad) => {
      const s = net.createServer();
      s.on('error', bad);
      s.listen(0, '0.0.0.0', () => { const { port } = s.address(); s.close(() => ok(port)); });
    });
    if (p >= 50_000) return p;
  }
};

const req = (url, { method = 'GET', body } = {}) => new Promise((ok, bad) => {
  const r = http.request(url, { method, headers: body ? { 'content-type': 'application/json' } : {}, agent: false }, (res) => {
    const parts = [];
    res.on('data', (d) => parts.push(d));
    res.on('end', () => {
      const text = Buffer.concat(parts).toString('utf8');
      let json = null;
      try { json = JSON.parse(text); } catch {}
      ok({ status: res.statusCode, headers: res.headers, contentType: res.headers['content-type'] ?? '', text, json });
    });
    res.on('error', bad);
  });
  r.on('error', bad);
  r.end(body ? JSON.stringify(body) : undefined);
});

const JO_VARS = ['JO_TOKEN', 'JO_AGENT', 'JO_STATE_DIR', 'JO_REPO', 'JO_PROJECT', 'JO_MEMORY_DIR', 'JO_FLAG', 'JO_MAIN', 'JO_URL', 'JO_HOME_URL', 'JO_RND', 'JO_SETUP'];
const cleanEnv = (extra = {}) => { const e = { ...process.env }; for (const k of JO_VARS) delete e[k]; return { ...e, ...extra }; };
const logOf = (home) => { try { return fs.readFileSync(path.join(home, 'engine.log'), 'utf8').split('\n').filter(Boolean).map((l) => l.replace(/^\S+ /, '')); } catch { return []; } };
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const age = (p, ms) => { const t = (Date.now() - ms) / 1000; for (const f of fs.readdirSync(p)) fs.utimesSync(path.join(p, f), t, t); fs.utimesSync(p, t, t); };
const diskState = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const diskHb = (file) => { try { return Date.parse(diskState(file).engine?.heartbeat_at ?? '') || 0; } catch { return 0; } };

async function until(fn, what, ms = 60_000) {
  for (const end = Date.now() + ms; Date.now() < end;) { if (await fn()) return; await sleep(50); }
  throw new Error(`timed out waiting for: ${what}`);
}

function makeProject(dir, home, id, name, { withAgent = false } = {}) {
  const repo = path.join(dir, 'repos', id);
  fs.mkdirSync(repo, { recursive: true });
  createProject(home, { id, name, repo });
  const sf = path.join(home, 'projects', id, 'state', 'state.json');
  const s = JSON.parse(fs.readFileSync(sf, 'utf8'));
  s.setup = { done: true };
  s.engine = { ...s.engine, paused: false };
  if (withAgent) s.agents = [{ id: 'A541', role: 'developer', job: 'build', status: 'done', started_at: ago(130 * MIN), ended_at: ago(120 * MIN), token: 'z'.repeat(32), runs: 1 }];
  fs.writeFileSync(sf, JSON.stringify(s));
  return sf;
}

function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-disk-'));
  const home = path.join(dir, 'home');
  const root = path.join(dir, 'root');
  for (const d of [home, root]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ owner: 'Owner', demo: false }, null, 2) + '\n');
  makeProject(dir, home, 'proja', 'Alpha');
  makeProject(dir, home, 'projb', 'Beta', { withAgent: true });
  const a541 = path.join(root, 'A541');
  fs.mkdirSync(a541);
  fs.writeFileSync(path.join(a541, 'a.txt'), 'x'.repeat(3000));
  return { dir, home, root, a541 };
}

async function startEngine(home, root, { tickMs = TICK } = {}) {
  for (let i = 0; i < 6; i++) {
    const port = await freePort();
    const eng = spawn(process.execPath, [path.join(HERE, '../lib/engine.mjs')], {
      env: cleanEnv({
        ORCH_HOME: home,
        JO_PORT: String(port),
        JO_HTTPS_PORT: '0',
        JO_CLAUDE_BIN: path.join(HERE, 'fake-claude.mjs'),
        JO_TICK_MS: String(tickMs),
        JO_BELL_CMD: '',
        JO_CLEANUP_ROOT: root,
        JO_CLEANUP_FIRST_MS: '0',
        JO_CLEANUP_EVERY_MS: '1000',
        JO_ORIGIN_MS: '60000',
      }),
      stdio: 'ignore',
    });
    let gone = false;
    const done = new Promise((r) => eng.on('exit', () => { gone = true; r(); }));
    for (const end = Date.now() + 60_000; !gone && Date.now() < end;) {
      try {
        if ((await req(`http://127.0.0.1:${port}/api/state`)).json?.state?.engine?.pid === eng.pid) {
          return {
            eng,
            port,
            alive: () => !gone,
            stop: async () => {
              eng.kill('SIGTERM');
              setTimeout(() => eng.kill('SIGKILL'), 20_000).unref();
              if (!gone) await done;
            },
          };
        }
      } catch {}
      await sleep(150);
    }
    eng.kill('SIGKILL');
    await done;
  }
  throw new Error('the scratch engine did not start');
}

test('L2 invariant: lib/server.mjs default ORIGIN_MS stays 1000 ms', () => {
  if (!process.env.JO_ORIGIN_MS) assert.equal(ORIGIN_MS, 1000);
});

test('F1-F2: unwritable ORCH_HOME/home keeps engine alive, refuses mutating home cmds with 500, allows reads and config writes, recovers cleanly', { timeout: 180_000 }, async () => {
  const s = scratch();
  const e = await startEngine(s.home, s.root);
  const ROOT = `http://127.0.0.1:${e.port}`;
  const homeDir = path.join(s.home, 'home');
  const homeStateFile = path.join(homeDir, 'state.json');
  const projaFile = path.join(s.home, 'projects', 'proja', 'state', 'state.json');
  const projbFile = path.join(s.home, 'projects', 'projb', 'state', 'state.json');
  try {
    const init = await req(`${ROOT}/api/state`);
    assert.equal(init.status, 200);
    const pid = init.json.state.engine.pid;
    assert.deepEqual(init.json.projects.map((p) => p.id), ['proja', 'projb']);
    await until(() => diskHb(homeStateFile) > 0 && diskHb(projaFile) > 0 && diskHb(projbFile) > 0, 'initial heartbeats written');

    // Make ORCH_HOME/home read-only (chmod 0500 -> EACCES).
    fs.chmodSync(homeDir, 0o500);
    await until(() => logOf(s.home).includes('home: cannot save its state (EACCES); skipped until it can'), 'F1/F2 home fail log line');

    // Wait across 3+ project ticks while home stays failing.
    let aHb = diskHb(projaFile);
    let bHb = diskHb(projbFile);
    for (let i = 0; i < 3; i++) {
      await until(() => diskHb(projaFile) > aHb && diskHb(projbFile) > bHb, `projA and projB tick ${i + 1}`);
      aHb = diskHb(projaFile);
      bHb = diskHb(projbFile);
    }

    assert.equal(e.alive(), true, 'engine stays alive');
    const st = await req(`${ROOT}/api/state`);
    assert.equal(st.status, 200, 'GET /api/state stays 200');
    assert.match(st.contentType, /^application\/json\b/i, 'GET /api/state returns JSON');
    assert.equal(st.json.state.engine.pid, pid, 'same engine PID');
    assert.equal(logOf(s.home).filter((l) => l === 'home: cannot save its state (EACCES); skipped until it can').length, 1, 'exactly 1 home fail line across 3+ ticks');

    // Mutating home commands fail with 500 and mutate nothing in memory.
    const ord = await req(`${ROOT}/api/cmd`, { method: 'POST', body: { name: 'project.order', args: { ids: ['projb', 'proja'] } } });
    assert.deepEqual([ord.status, ord.json?.error], [500, 'Could not save home state: EACCES.']);
    const afterOrd = await req(`${ROOT}/api/state`);
    assert.deepEqual(afterOrd.json.projects.map((p) => p.id), ['proja', 'projb'], 'project order unchanged in memory');

    const rndBefore = afterOrd.json.state.rnd.sessions.length;
    const rndNew = await req(`${ROOT}/api/cmd`, { method: 'POST', body: { name: 'rnd.new', args: { title: 'Blocked thread' } } });
    assert.deepEqual([rndNew.status, rndNew.json?.error], [500, 'Could not save home state: EACCES.']);
    assert.equal((await req(`${ROOT}/api/state`)).json.state.rnd.sessions.length, rndBefore, 'rnd sessions unchanged in memory');

    // Read-only home commands succeed from memory.
    const list = await req(`${ROOT}/api/cmd`, { method: 'POST', body: { name: 'project.list', args: {} } });
    assert.equal(list.status, 200, `project.list 200: ${list.text}`);
    assert.deepEqual(list.json.result.map((p) => p.id), ['proja', 'projb']);
    const show = await req(`${ROOT}/api/cmd`, { method: 'POST', body: { name: 'project.show', args: { id: 'proja' } } });
    assert.equal(show.status, 200, `project.show 200: ${show.text}`);
    const sshow = await req(`${ROOT}/api/cmd`, { method: 'POST', body: { name: 'settings.show', args: {} } });
    assert.equal(sshow.status, 200, `settings.show 200: ${sshow.text}`);

    // settings.set and tts.set write config.json, never returning the home-save 500.
    // Under heavy load inside an owner-test run, the run's ps lookup can transiently return empty (owner-only 400);
    // retry only on that transient lookup refusal when !markOff(), never on a 500.
    const ownerSet = async (name, args) => {
      for (const end = Date.now() + 30_000; ;) {
        const res = await req(`${ROOT}/api/cmd`, { method: 'POST', body: { name, args } });
        assert.notEqual(res.status, 500, `${name} must not return home-save 500: ${res.text}`);
        assert.ok(!String(res.json?.error ?? '').includes('Could not save home state'), `${name} error not home-save`);
        if (markOff() || res.status === 200 || Date.now() >= end) return res;
        if (res.status !== 400 || !String(res.json?.error ?? '').startsWith('Only the owner can change orch-wide settings')) return res;
        await sleep(200);
      }
    };
    const sset = await ownerSet('settings.set', { key: 'maxDevs', value: 2 });
    if (!markOff()) assert.equal(sset.status, 200, `settings.set 200 at normal priority: ${sset.text}`);

    const tset = await ownerSet('tts.set', { provider: 'browser', rate: 1 });
    if (!markOff()) assert.equal(tset.status, 200, `tts.set 200 at normal priority: ${tset.text}`);

    // Loaded projects still handle commands and tick normally.
    const chat = await req(`${ROOT}/p/proja/api/cmd`, { method: 'POST', body: { name: 'chat.send', args: { text: 'Alpha feature while home read-only' } } });
    assert.equal(chat.status, 200, `proja chat.send 200: ${chat.text}`);

    // Restore chmod 0700 on ORCH_HOME/home: recovers within 2 ticks.
    const backAt = Date.now();
    fs.chmodSync(homeDir, 0o700);
    await until(() => logOf(s.home).includes('home: saving again'), 'home: saving again', 10_000);
    assert.ok(Date.now() - backAt < 2 * TICK + 1500, `home recovered within 2 ticks (${Date.now() - backAt} ms)`);
    assert.equal(logOf(s.home).filter((l) => l === 'home: saving again').length, 1, 'exactly 1 home: saving again line');
    await until(() => diskHb(homeStateFile) > backAt, 'home/state.json updated on disk');

    // project.order now succeeds with 200.
    const ord2 = await req(`${ROOT}/api/cmd`, { method: 'POST', body: { name: 'project.order', args: { ids: ['projb', 'proja'] } } });
    assert.equal(ord2.status, 200, `project.order 200 after recovery: ${ord2.text}`);
    assert.deepEqual((await req(`${ROOT}/api/state`)).json.projects.map((p) => p.id), ['projb', 'proja']);
    assert.equal((await req(`${ROOT}/api/state`)).json.state.engine.pid, pid, 'still the same engine PID');
  } finally {
    try { fs.chmodSync(homeDir, 0o700); } catch {}
    await e.stop();
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

test('F2 undo: post-command ENOSPC on home store restores pre-command JSON snapshot in memory; settings.set/tts.set exempt; 1-arg openHome works', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-home-undo-'));
  try {
    // 1-arg openHome(cfg) backward compatibility.
    const hc = homeCfg({ home: dir, owner: 'Owner' });
    const realHome = openHome(hc);
    assert.equal(realHome.state.kind, 'home');
    assert.equal(fs.existsSync(path.join(hc.memoryDir, 'home.md')), true);

    // Handler with a writable dir whose store.save() fails with ENOSPC only after the command mutates state.
    let state = { ...newState(), kind: 'home', rnd: { sessions: [], folders: [], seq: { session: 0, msg: 0 } } };
    const store = {
      dir: hc.stateDir,
      get state() { return state; },
      failing: null,
      snapshot: () => JSON.stringify(state),
      restore: (j) => { state = JSON.parse(j); },
      save() { store.failing = 'ENOSPC'; return false; },
      onChange: () => () => {},
    };
    const cfg = { ...hc, owner: 'Owner' };
    const orchStub = {
      payload: () => ({}),
      settings: () => ({ tts: { provider: 'browser', voice: null, rate: 1 } }),
      set: (key, value) => ({ key, value }),
    };
    const handle = createHandler({
      cfg,
      store,
      scope: 'home',
      apply: homeApply({ cfg: { ...cfg, home: dir }, orch: orchStub }),
      orch: orchStub,
      whoSent: async () => 'owner',
    });
    const srv = http.createServer((rq, rs) => handle(rq, rs, new URL(rq.url, 'http://x').pathname));
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const port = srv.address().port;
    try {
      const before = JSON.stringify(state);
      const r = await req(`http://127.0.0.1:${port}/api/cmd`, { method: 'POST', body: { name: 'rnd.new', args: { title: 'Lost on ENOSPC' } } });
      assert.deepEqual([r.status, r.json?.error], [500, 'Could not save home state: ENOSPC.']);
      assert.equal(JSON.stringify(state), before, 'pre-command JSON snapshot restored in memory');
      assert.equal(state.rnd.sessions.length, 0, 'no session leaked into memory');

      // settings.set and tts.set with cid never return home-save 500 even when store.save() fails.
      const s1 = await req(`http://127.0.0.1:${port}/api/cmd`, { method: 'POST', body: { name: 'settings.set', cid: 'c-set-1', args: { key: 'maxDevs', value: 3 } } });
      assert.notEqual(s1.status, 500);
      assert.ok(!String(s1.json?.error ?? '').includes('Could not save home state'));
      const s2 = await req(`http://127.0.0.1:${port}/api/cmd`, { method: 'POST', body: { name: 'tts.set', cid: 'c-tts-1', args: { provider: 'browser', rate: 1 } } });
      assert.notEqual(s2.status, 500);
      assert.ok(!String(s2.json?.error ?? '').includes('Could not save home state'));
    } finally {
      await new Promise((r) => srv.close(r));
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('F2-F3: unwritable engine.pid, status files, and engine.log keep engine alive with 1 fail and 1 recovery line each', { timeout: 180_000 }, async () => {
  // Part A: unwritable ORCH_HOME at startup (engine.pid + status.md/status.json fail softly while pre-created engine.log records them).
  const s = scratch();
  const homeSub = path.join(s.home, 'home');
  fs.mkdirSync(path.join(homeSub, 'memory'), { recursive: true });
  fs.writeFileSync(path.join(s.home, 'engine.log'), ''); // existing writable file inside 0500 dir stays writable on POSIX
  fs.chmodSync(s.home, 0o500);
  let e = null;
  try {
    e = await startEngine(s.home, s.root);
    const ROOT = `http://127.0.0.1:${e.port}`;
    const pid = e.eng.pid;
    await until(() => logOf(s.home).includes('engine.pid: cannot write (EACCES); retrying on tick'), 'engine.pid fail line');
    await until(() => logOf(s.home).includes('status: cannot write status file (EACCES)'), 'status fail line');

    // Wait across 3+ ticks and verify no repeat fail lines and no leftover .tmp files.
    const projaFile = path.join(s.home, 'projects', 'proja', 'state', 'state.json');
    let hb = diskHb(projaFile);
    for (let i = 0; i < 3; i++) {
      await until(() => diskHb(projaFile) > hb, `proja tick ${i + 1} while ORCH_HOME 0500`);
      hb = diskHb(projaFile);
    }
    assert.equal(e.alive(), true, 'engine alive while engine.pid and status fail');
    assert.equal((await req(`${ROOT}/api/state`)).json.state.engine.pid, pid);
    assert.equal(logOf(s.home).filter((l) => l === 'engine.pid: cannot write (EACCES); retrying on tick').length, 1, 'exactly 1 engine.pid fail line');
    assert.equal(logOf(s.home).filter((l) => l === 'status: cannot write status file (EACCES)').length, 1, 'exactly 1 status fail line');
    assert.deepEqual(fs.readdirSync(s.home).filter((f) => f.endsWith('.tmp')), [], '0 leftover .tmp files');

    // Restore ORCH_HOME to 0700: engine.pid and status recover with 1 line each.
    fs.chmodSync(s.home, 0o700);
    await until(() => logOf(s.home).includes('engine.pid: written'), 'engine.pid recovery line', 10_000);
    assert.equal(fs.readFileSync(path.join(s.home, 'engine.pid'), 'utf8').trim(), String(pid), 'engine.pid written with live PID');
    assert.equal(logOf(s.home).filter((l) => l === 'engine.pid: written').length, 1, 'exactly 1 engine.pid: written line');

    const stRes = await req(`${ROOT}/api/status`);
    assert.equal(stRes.status, 200, `GET /api/status 200 after recovery: ${stRes.text}`);
    await until(() => logOf(s.home).includes('status: writing again'), 'status recovery line', 10_000);
    assert.equal(logOf(s.home).filter((l) => l === 'status: writing again').length, 1, 'exactly 1 status: writing again line');
    assert.equal(fs.existsSync(path.join(s.home, 'status.md')), true);
    assert.equal(fs.existsSync(path.join(s.home, 'status.json')), true);
    assert.deepEqual(fs.readdirSync(s.home).filter((f) => f.endsWith('.tmp')), [], '0 leftover .tmp files after recovery');
  } finally {
    try { fs.chmodSync(s.home, 0o700); } catch {}
    if (e) await e.stop();
    fs.rmSync(s.dir, { recursive: true, force: true });
  }

  // Part B: unwritable engine.log (chmod 0400) never throws uncaught; engine stays up and resumes logging once writable.
  const s2 = scratch();
  const logFile = path.join(s2.home, 'engine.log');
  fs.writeFileSync(logFile, '');
  fs.chmodSync(logFile, 0o400);
  let e2 = null;
  try {
    e2 = await startEngine(s2.home, s2.root);
    const ROOT = `http://127.0.0.1:${e2.port}`;
    const projaFile = path.join(s2.home, 'projects', 'proja', 'state', 'state.json');
    let hb = diskHb(projaFile);
    for (let i = 0; i < 3; i++) {
      await until(() => diskHb(projaFile) > hb, `proja tick ${i + 1} while engine.log 0400`);
      hb = diskHb(projaFile);
    }
    assert.equal(e2.alive(), true, 'engine stays alive when engine.log is unwritable');
    assert.equal((await req(`${ROOT}/api/state`)).status, 200);
    fs.chmodSync(logFile, 0o644);
    assert.equal((await req(`${ROOT}/api/cmd`, { method: 'POST', body: { name: 'project.order', args: { ids: ['projb', 'proja'] } } })).status, 200);
    await e2.stop();
    e2 = null;
    assert.ok(fs.readFileSync(logFile, 'utf8').includes('down (SIGTERM)'), 'logger writes again once engine.log is writable');
  } finally {
    try { fs.chmodSync(logFile, 0o644); } catch {}
    if (e2) await e2.stop();
    fs.rmSync(s2.dir, { recursive: true, force: true });
  }

  // Part C: createStatusWriter direct fault + recovery check (1 fail line, 1 recovery line, 0 leftover .tmp files).
  const s3 = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-status-fault-'));
  const logs = [];
  let n = 0;
  const w = createStatusWriter({
    home: s3,
    version: '1.11.0',
    snapshot: () => ({ home: { needs: [] }, projects: [{ id: 'proja', name: `Alpha ${n}`, state: 'idle', mode: 'normal', release: null, last: null, needs: [] }] }),
    log: (m) => logs.push(m),
    everyMs: 3_600_000,
  });
  try {
    assert.equal(w.writeNow(), true);
    fs.chmodSync(s3, 0o500);
    n = 1;
    assert.equal(w.writeNow(), false);
    assert.equal(w.writeNow(), false);
    assert.equal(w.writeNow(), false);
    assert.deepEqual(logs, ['status: cannot write status file (EACCES)']);
    assert.deepEqual(fs.readdirSync(s3).filter((f) => f.endsWith('.tmp')), []);
    fs.chmodSync(s3, 0o700);
    assert.equal(w.writeNow(), true);
    assert.deepEqual(logs, ['status: cannot write status file (EACCES)', 'status: writing again']);
    assert.equal(w.writeNow(), false, 'unchanged after recovery writes nothing');
  } finally {
    w.stop();
    try { fs.chmodSync(s3, 0o700); } catch {}
    fs.rmSync(s3, { recursive: true, force: true });
  }
});

test('F4: corrupt JSON, unwritable state dir, mkdirSync failure, and migration backup failure are caught per project with K5 and clean recovery', { timeout: 180_000 }, async () => {
  // Part A: direct migration backup copy failure check (state.pre-1.1.0.json and state.pre-1.3.0.json) never corrupts state.json.
  for (const [label, seed, backupName] of [
    ['pre-1.1.0', { ...newState(), chat: [{ id: 'C1', from: OLD_KIND, text: 'hi', at: '2026-01-01T00:00:00Z' }] }, 'state.pre-1.1.0.json'],
    ['pre-1.3.0', { ...newState(), talks: [{ id: 'K1', status: 'closed', [OLD_TALK_FIELD]: '2026-01-01T00:00:00Z' }] }, 'state.pre-1.3.0.json'],
  ]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-mig-fault-'));
    const sf = path.join(dir, 'state.json');
    const raw = JSON.stringify(seed, null, 2);
    fs.writeFileSync(sf, raw);
    fs.chmodSync(dir, 0o500);
    try {
      assert.throws(() => openStore(dir, { project: true, soft: { fail() {}, back() {} } }), (err) => err?.code === 'EACCES', `${label}: throws EACCES on backup failure`);
      assert.equal(fs.readFileSync(sf, 'utf8'), raw, `${label}: existing state.json on disk untouched`);
      assert.equal(fs.existsSync(path.join(dir, backupName)), false, `${label}: no partial backup file left`);
      fs.chmodSync(dir, 0o700);
      const st = openStore(dir, { project: true, soft: { fail() {}, back() {} } });
      assert.equal(fs.existsSync(path.join(dir, backupName)), true, `${label}: backup written after chmod 0700`);
      assert.equal(fs.readFileSync(path.join(dir, backupName), 'utf8'), raw, `${label}: backup holds exact pre-migration state`);
      assert.ok(st.migrated > 0 || st.talksMigrated > 0, `${label}: migration completed on recovery`);
    } finally {
      try { fs.chmodSync(dir, 0o700); } catch {}
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  // Part B: live scratch engine with proja (healthy), projb (healthy + aged A541), projc (corrupt JSON), projd (unwritable state dir 0500),
  // plus proje (mkdirSync failure on dynamic refresh).
  const s = scratch();
  const projcFile = makeProject(s.dir, s.home, 'projc', 'Gamma');
  fs.writeFileSync(projcFile, '{corrupt json'); // SyntaxError
  const projdFile = makeProject(s.dir, s.home, 'projd', 'Delta');
  const projdStateDir = path.dirname(projdFile);
  fs.chmodSync(projdStateDir, 0o500); // EACCES on openStore

  const projeDir = path.join(s.home, 'projects', 'proje');
  let e = null;
  try {
    e = await startEngine(s.home, s.root);
    const ROOT = `http://127.0.0.1:${e.port}`;
    const pid = e.eng.pid;
    const projaFile = path.join(s.home, 'projects', 'proja', 'state', 'state.json');
    const projbFile = path.join(s.home, 'projects', 'projb', 'state', 'state.json');

    await until(() => logOf(s.home).includes('project projc: cannot open its state (SyntaxError); skipped until it can'), 'projc cannot-open line');
    await until(() => logOf(s.home).includes('project projd: cannot open its state (EACCES); skipped until it can'), 'projd cannot-open line');

    // Healthy projects load and tick normally across 3+ ticks.
    assert.equal((await req(`${ROOT}/p/proja/api/state`)).status, 200);
    assert.equal((await req(`${ROOT}/p/projb/api/state`)).status, 200);
    let aHb = diskHb(projaFile);
    let bHb = diskHb(projbFile);
    for (let i = 0; i < 3; i++) {
      await until(() => diskHb(projaFile) > aHb && diskHb(projbFile) > bHb, `healthy projects tick ${i + 1}`);
      aHb = diskHb(projaFile);
      bHb = diskHb(projbFile);
    }

    // Trigger an explicit registry.refresh() and verify still only 1 cannot-open line each.
    assert.equal((await req(`${ROOT}/api/cmd`, { method: 'POST', body: { name: 'project.order', args: { ids: ['proja', 'projb', 'projc', 'projd'] } } })).status, 200);
    await sleep(3 * TICK);
    assert.equal(logOf(s.home).filter((l) => l === 'project projc: cannot open its state (SyntaxError); skipped until it can').length, 1, 'exactly 1 projc cannot-open line');
    assert.equal(logOf(s.home).filter((l) => l === 'project projd: cannot open its state (EACCES); skipped until it can').length, 1, 'exactly 1 projd cannot-open line');

    // Dynamic mkdirSync failure: add proje with no state/ dir inside a 0500 project dir and trigger refresh.
    const repoE = path.join(s.dir, 'repos', 'proje');
    fs.mkdirSync(repoE, { recursive: true });
    fs.mkdirSync(projeDir, { recursive: true });
    fs.writeFileSync(path.join(projeDir, 'project.json'), JSON.stringify({ id: 'proje', name: 'Epsilon', repo: repoE, enabled: true, order: 4, settings: {} }, null, 2));
    fs.chmodSync(projeDir, 0o500);
    assert.equal((await req(`${ROOT}/api/cmd`, { method: 'POST', body: { name: 'project.order', args: { ids: ['proja', 'projb'] } } })).status, 200);
    await until(() => logOf(s.home).includes('project proje: cannot open its state (EACCES); skipped until it can'), 'proje mkdirSync cannot-open line');
    assert.equal(e.alive(), true);

    // Cleanup sweep logs K5 for failed-open projects and removes 0 agent folders.
    age(s.a541, 120 * MIN);
    const k5From = logOf(s.home).length;
    await until(() => {
      const slice = logOf(s.home).slice(k5From);
      return slice.includes('cleanup: agent folders skipped this sweep: project projc could not be read')
        && slice.includes('cleanup: agent folders skipped this sweep: project projd could not be read')
        && slice.includes('cleanup: agent folders skipped this sweep: project proje could not be read');
    }, 'K5 logged for all failed-open projects');
    assert.equal(fs.existsSync(s.a541), true, '0 agent folders removed while failed-open projects exist');
    assert.ok(!logOf(s.home).some((l) => /cleanup: removed .*A541/.test(l)));

    // Fix projc, projd, and proje: all load automatically on ticks and log 1 opened-again line each.
    const goodC = { ...newState(), setup: { done: true } };
    goodC.engine.paused = false;
    fs.writeFileSync(projcFile, JSON.stringify(goodC, null, 2));
    fs.chmodSync(projdStateDir, 0o700);
    fs.chmodSync(projeDir, 0o700);

    await until(() => {
      const logs = logOf(s.home);
      return logs.includes('project projc: opened again')
        && logs.includes('project projd: opened again')
        && logs.includes('project proje: opened again');
    }, 'all fixed projects opened again', 15_000);

    assert.equal(logOf(s.home).filter((l) => l === 'project projc: opened again').length, 1, 'exactly 1 projc opened-again line');
    assert.equal(logOf(s.home).filter((l) => l === 'project projd: opened again').length, 1, 'exactly 1 projd opened-again line');
    assert.equal(logOf(s.home).filter((l) => l === 'project proje: opened again').length, 1, 'exactly 1 proje opened-again line');

    assert.equal((await req(`${ROOT}/p/projc/api/state`)).status, 200, 'projc answers 200 JSON after recovery');
    assert.equal((await req(`${ROOT}/p/projd/api/state`)).status, 200, 'projd answers 200 JSON after recovery');
    assert.equal((await req(`${ROOT}/p/proje/api/state`)).status, 200, 'proje answers 200 JSON after recovery');
    await until(() => diskHb(projcFile) > 0 && diskHb(projdFile) > 0, 'recovered projects tick on disk');

    // Once all projects are readable, cleanup sweep removes A541 (confirming it was a real candidate).
    await until(() => !fs.existsSync(s.a541), 'A541 removed once all projects are readable', 30_000);
    assert.equal((await req(`${ROOT}/api/state`)).json.state.engine.pid, pid, 'still the same engine PID');
  } finally {
    try { fs.chmodSync(projdStateDir, 0o700); } catch {}
    try { fs.chmodSync(projeDir, 0o700); } catch {}
    if (e) await e.stop();
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});
