// A project folder that is gone or cannot be written never stops the engine (1.10.0 E1-E4, F215; 1.10.1 R1, F218).
// Scratch engines with projects proja (Alpha) and projb (Beta), JO_CLEANUP_ROOT and the tests-only sweep timings:
//   E1, E3  proja's folder moved away: the engine's pid stays, one line "project proja: cannot save its state (ENOENT);
//           skipped until it can" however many ticks pass, and projb still ticks (a fake-claude job starts)
//   E2      a command to proja answers 500 "Could not save project proja: ENOENT." and stores nothing new; its
//           /api/state answers from memory
//   E4      the next sweep writes K5 and removes no agent folder (an old done agent's folder stays)
//   back    the folder moved back: "project proja: saving again" within 2 ticks, state.json holds the memory state
//   EACCES  the state folder made read only: the same, with EACCES
//   R1a-R1f registry.refresh() never drops a loaded project whose folder is missing (whether or not a save has failed
//           yet); only project.archive or project.delete unloads a loaded project.
// (Project ids are lower case: lib/projects.mjs slug; the document's projA is this proja.)
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createProject } from '../lib/projects.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIN = 60_000;
const TICK = 200;
const freePort = async () => { for (;;) { const p = await new Promise((ok, bad) => { const s = net.createServer(); s.on('error', bad); s.listen(0, '0.0.0.0', () => { const { port } = s.address(); s.close(() => ok(port)); }); }); if (p >= 50_000) return p; } };
// A new connection each time (agent: false): a kept-alive socket the engine closed meanwhile gave ECONNRESET (1.3.1 M497).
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
const diskState = (home, id) => JSON.parse(fs.readFileSync(path.join(home, 'projects', id, 'state', 'state.json'), 'utf8'));
const diskHb = (home, id) => { try { return Date.parse(diskState(home, id).engine?.heartbeat_at ?? '') || 0; } catch { return 0; } };
/** Waits until fn() is true (a condition, never a fixed time); fails with what it waited for. */
async function until(fn, what, ms = 60_000) {
  for (const end = Date.now() + ms; Date.now() < end;) { if (await fn()) return; await sleep(50); }
  throw new Error(`timed out waiting for: ${what}`);
}
function assertJsonState(r, label) {
  assert.equal(r.status, 200, `${label}: status ${r.status}`);
  assert.match(r.contentType, /^application\/json\b/i, `${label}: content-type ${r.contentType}`);
  assert.doesNotMatch(r.contentType, /text\/html/i, `${label}: must not be text/html`);
  assert.ok(r.json?.state && typeof r.json.state === 'object', `${label}: JSON state body`);
}
function assertUnloaded(r, label) {
  assert.equal(r.status, 302, `${label}: expected 302 unloaded redirect, got ${r.status}`);
  assert.equal(r.headers.location, '/#/projects', `${label}: redirect to /#/projects`);
  assert.doesNotMatch(r.contentType, /application\/json/i, `${label}: must not answer JSON`);
  assert.equal(r.json, null, `${label}: no JSON body`);
}
/** Waits until a fresh tick has just completed on id, giving a full tick interval before the next scheduled tick. */
async function freshWindow(home, id, tickMs) {
  await until(() => diskHb(home, id) > 0, `${id} initial heartbeat`, Math.max(30_000, tickMs * 3));
  const hb = diskHb(home, id);
  if (Date.now() - hb > Math.min(1500, tickMs / 4)) {
    await until(() => diskHb(home, id) > hb, `${id} fresh tick window`, tickMs * 3 + 10_000);
  }
}

function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-gone-'));
  const home = path.join(dir, 'home');
  const root = path.join(dir, 'root'); // the cleanup root: outside the home
  for (const d of [home, root]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ owner: 'Owner', demo: false }, null, 2) + '\n');
  for (const [id, name] of [['proja', 'Alpha'], ['projb', 'Beta']]) {
    const repo = path.join(dir, 'repos', id);
    fs.mkdirSync(repo, { recursive: true });
    createProject(home, { id, name, repo });
    const sf = path.join(home, 'projects', id, 'state', 'state.json');
    const s = JSON.parse(fs.readFileSync(sf, 'utf8'));
    s.setup = { done: true };
    s.engine = { ...s.engine, paused: false }; // ticks start jobs
    // projb has an old done agent whose folder the net would remove: it stays while proja cannot be read (E4).
    if (id === 'projb') s.agents = [{ id: 'A541', role: 'developer', job: 'build', status: 'done', started_at: ago(130 * MIN), ended_at: ago(120 * MIN), token: 'z'.repeat(32), runs: 1 }];
    fs.writeFileSync(sf, JSON.stringify(s));
  }
  const a541 = path.join(root, 'A541');
  fs.mkdirSync(a541);
  fs.writeFileSync(path.join(a541, 'a.txt'), 'x'.repeat(3000)); // fresh: not removable until the case ages it
  return { dir, home, root, a541 };
}

async function engine(home, root, { tickMs = TICK } = {}) {
  for (let i = 0; i < 6; i++) {
    const port = await freePort();
    const eng = spawn(process.execPath, [path.join(HERE, '../lib/engine.mjs')], { env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_HTTPS_PORT: '0', JO_CLAUDE_BIN: path.join(HERE, 'fake-claude.mjs'), JO_TICK_MS: String(tickMs), JO_BELL_CMD: '', JO_CLEANUP_ROOT: root, JO_CLEANUP_FIRST_MS: '0', JO_CLEANUP_EVERY_MS: '1000' }), stdio: 'ignore' });
    let gone = false;
    const done = new Promise((r) => eng.on('exit', () => { gone = true; r(); }));
    for (const end = Date.now() + 60_000; !gone && Date.now() < end;) {
      try { if ((await req(`http://127.0.0.1:${port}/api/state`)).json?.state?.engine?.pid === eng.pid) return { eng, port, alive: () => !gone, stop: async () => { eng.kill('SIGTERM'); setTimeout(() => eng.kill('SIGKILL'), 20_000).unref(); if (!gone) await done; } }; } catch {}
      await sleep(150);
    }
    eng.kill('SIGKILL');
    await done;
  }
  throw new Error('the scratch engine did not start');
}

const FAIL = (code) => `project proja: cannot save its state (${code}); skipped until it can`;
const BACK = 'project proja: saving again';
const GONE = (id) => `project ${id} archived or gone`;
const K5 = 'cleanup: agent folders skipped this sweep: project proja could not be read';

test('E1-E4: a gone or read-only project folder: the engine runs on, one line out, one back, 500 to its commands, K5', { timeout: 300_000 }, async () => {
  const s = scratch();
  const e = await engine(s.home, s.root);
  const ROOT = `http://127.0.0.1:${e.port}`;
  const pdir = path.join(s.home, 'projects', 'proja');
  const aside = path.join(s.dir, 'proja-aside');
  const sdir = path.join(pdir, 'state');
  try {
    const pid = (await req(`${ROOT}/api/state`)).json.state.engine.pid;
    await until(() => logOf(s.home).some((l) => l.startsWith('cleanup: ')) || logOf(s.home).length > 3, 'the engine is ticking');
    const before = (await req(`${ROOT}/p/proja/api/state`)).json.state;

    // E1, E3: the folder gone
    fs.renameSync(pdir, aside);
    await until(() => logOf(s.home).includes(FAIL('ENOENT')), 'the E3 line');
    const failAt = Date.now();
    age(s.a541, 120 * MIN); // removable now, but for K5
    const k5From = logOf(s.home).length;
    await until(() => logOf(s.home).slice(k5From).includes(K5), 'K5 at the next sweep');
    // E2: a command answers 500 and stores nothing new; /api/state from memory
    const r = await req(`${ROOT}/p/proja/api/cmd`, { method: 'POST', body: { name: 'chat.send', args: { text: 'a feature while the folder is gone' } } });
    assert.deepEqual([r.status, r.json?.error], [500, 'Could not save project proja: ENOENT.']);
    const mem = await req(`${ROOT}/p/proja/api/state`);
    assert.equal(mem.status, 200);
    assert.equal(mem.json.state.chat.length, before.chat.length, 'nothing new in memory either');
    // projb still ticks: its feature starts a fake-claude job
    assert.equal((await req(`${ROOT}/p/projb/api/cmd`, { method: 'POST', body: { name: 'chat.send', args: { text: 'Beta: a feature' } } })).status, 200);
    await until(async () => (await req(`${ROOT}/p/projb/api/state`)).json.state.agents.some((a) => a.id !== 'A541'), 'a job in projb');
    while (Date.now() - failAt < 15 * TICK) await sleep(TICK); // many ticks of proja failing
    assert.equal(e.alive(), true);
    assert.equal((await req(`${ROOT}/api/state`)).json.state.engine.pid, pid, 'the same engine');
    assert.equal(logOf(s.home).filter((l) => l.startsWith('project proja: cannot save')).length, 1, 'exactly one E3 line');
    assert.equal(fs.existsSync(s.a541), true, 'no agent folder removed while proja cannot be read');
    assert.ok(!logOf(s.home).some((l) => /cleanup: removed .*A541/.test(l)));

    // back: within 2 ticks the memory state is written and ticks resume
    const memState = (await req(`${ROOT}/p/proja/api/state`)).json.state;
    const backAt = Date.now();
    fs.renameSync(aside, pdir);
    await until(() => logOf(s.home).includes(BACK), 'the saving-again line', 10_000);
    assert.ok(Date.now() - backAt < 2 * TICK + 1500, `back within 2 ticks (${Date.now() - backAt} ms, tick ${TICK} ms; the margin is the poll)`);
    const disk = JSON.parse(fs.readFileSync(path.join(sdir, 'state.json'), 'utf8'));
    assert.equal(disk.chat.length, memState.chat.length);
    assert.deepEqual(disk.agents, memState.agents);
    await until(() => Date.parse(JSON.parse(fs.readFileSync(path.join(sdir, 'state.json'), 'utf8')).engine.heartbeat_at) > backAt, 'proja ticks again');

    // EACCES: the state folder read only
    const n = logOf(s.home).length;
    fs.chmodSync(sdir, 0o555);
    try {
      await until(() => logOf(s.home).slice(n).includes(FAIL('EACCES')), 'the EACCES line');
      const r2 = await req(`${ROOT}/p/proja/api/cmd`, { method: 'POST', body: { name: 'chat.send', args: { text: 'a feature while it is read only' } } });
      assert.deepEqual([r2.status, r2.json?.error], [500, 'Could not save project proja: EACCES.']);
      const k = logOf(s.home).length;
      await until(() => logOf(s.home).slice(k).includes(K5), 'K5 for a read-only project');
      await sleep(10 * TICK);
      assert.equal(logOf(s.home).slice(n).filter((l) => l.startsWith('project proja: cannot save')).length, 1, 'one line, not one per tick');
    } finally { fs.chmodSync(sdir, 0o755); }
    await until(() => logOf(s.home).slice(n).includes(BACK), 'saving again after EACCES', 10_000);
    const after = (await req(`${ROOT}/p/proja/api/state`)).json.state;
    assert.equal(after.chat.length, before.chat.length, 'neither refused command stored anything');
    // And the net removes the folder again once every project can be read: the kept folder was a real candidate.
    await until(() => !fs.existsSync(s.a541), 'A541 removed once proja is readable', 30_000);
    assert.equal((await req(`${ROOT}/api/state`)).json.state.engine.pid, pid);
  } finally {
    try { fs.chmodSync(sdir, 0o755); } catch {}
    if (fs.existsSync(aside) && !fs.existsSync(pdir)) fs.renameSync(aside, pdir);
    await e.stop();
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

test('R1a (F218 race): project.order before next tick keeps missing-folder project loaded and recovers on return', { timeout: 180_000 }, async () => {
  const s = scratch();
  const e = await engine(s.home, s.root, { tickMs: 6000 });
  const ROOT = `http://127.0.0.1:${e.port}`;
  const pdir = path.join(s.home, 'projects', 'proja');
  const aside = path.join(s.dir, 'proja-aside');
  try {
    await freshWindow(s.home, 'proja', 6000);
    assertJsonState(await req(`${ROOT}/p/proja/api/state`), 'before move');
    const bBefore = diskHb(s.home, 'projb');

    fs.renameSync(pdir, aside);
    const ord = await req(`${ROOT}/api/cmd`, { method: 'POST', body: { name: 'project.order', args: { ids: ['projb', 'proja'] } } });
    assert.equal(ord.status, 200, `project.order: ${ord.text}`);
    assertJsonState(await req(`${ROOT}/p/proja/api/state`), 'right after project.order');
    assert.equal(logOf(s.home).filter((l) => l === GONE('proja')).length, 0, '0 archived or gone lines right after order');

    // Wait past 1 tick: proja logs E3 once while projb keeps ticking.
    await until(() => logOf(s.home).includes(FAIL('ENOENT')) && diskHb(s.home, 'projb') > bBefore, 'E3 fail line and projb tick', 30_000);
    assertJsonState(await req(`${ROOT}/p/proja/api/state`), 'after first failed tick');
    assert.equal(logOf(s.home).filter((l) => l === GONE('proja')).length, 0, '0 archived or gone lines after failed tick');
    assert.equal(logOf(s.home).filter((l) => l === FAIL('ENOENT')).length, 1, '1 E3 fail line');

    // Move proja back and wait 2+ ticks: saving again, JSON state, disk heartbeat_at advances.
    const backAt = Date.now();
    fs.renameSync(aside, pdir);
    await until(() => logOf(s.home).includes(BACK) && diskHb(s.home, 'proja') > backAt, 'saving again and first disk heartbeat after return', 30_000);
    const hb1 = diskHb(s.home, 'proja');
    await until(() => diskHb(s.home, 'proja') > hb1, 'second tick after return', 30_000);
    assertJsonState(await req(`${ROOT}/p/proja/api/state`), 'after return');
    const logs = logOf(s.home);
    assert.equal(logs.filter((l) => l === GONE('proja')).length, 0, '0 archived or gone lines overall');
    assert.equal(logs.filter((l) => l === FAIL('ENOENT')).length, 1, 'exactly 1 E3 fail line');
    assert.equal(logs.filter((l) => l === BACK).length, 1, 'exactly 1 saving again line');
    assert.ok(diskHb(s.home, 'proja') > backAt, 'heartbeat_at on disk updated after return');
  } finally {
    if (fs.existsSync(aside) && !fs.existsSync(pdir)) fs.renameSync(aside, pdir);
    await e.stop();
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

test('R1b: starring projb (project.update) and project.create before tick keep missing proja loaded and resume on return', { timeout: 180_000 }, async () => {
  const s = scratch();
  const e = await engine(s.home, s.root, { tickMs: 6000 });
  const ROOT = `http://127.0.0.1:${e.port}`;
  const pdir = path.join(s.home, 'projects', 'proja');
  const aside = path.join(s.dir, 'proja-aside');
  const repoC = path.join(s.dir, 'repos', 'projc');
  fs.mkdirSync(repoC, { recursive: true });
  try {
    await freshWindow(s.home, 'proja', 6000);
    fs.renameSync(pdir, aside);

    const star = await req(`${ROOT}/api/cmd`, { method: 'POST', body: { name: 'project.update', args: { id: 'projb', starred: true } } });
    assert.equal(star.status, 200, `project.update starred: ${star.text}`);
    assert.equal(star.json?.result?.starred, true, 'projb starred');
    const mk = await req(`${ROOT}/api/cmd`, { method: 'POST', body: { name: 'project.create', args: { id: 'projc', name: 'Gamma', repo: repoC } } });
    assert.equal(mk.status, 200, `project.create projc: ${mk.text}`);

    assertJsonState(await req(`${ROOT}/p/proja/api/state`), 'proja stays JSON after update+create');
    assertJsonState(await req(`${ROOT}/p/projc/api/state`), 'projc answers JSON');
    assert.equal(logOf(s.home).filter((l) => l === GONE('proja')).length, 0, '0 archived or gone lines for proja');

    // projc loads and ticks
    await until(() => diskHb(s.home, 'projc') > 0, 'projc first heartbeat', 30_000);
    const cHb = diskHb(s.home, 'projc');
    await until(() => diskHb(s.home, 'projc') > cHb, 'projc keeps ticking', 30_000);

    // Moving proja back resumes proja
    const backAt = Date.now();
    fs.renameSync(aside, pdir);
    await until(() => diskHb(s.home, 'proja') > backAt, 'proja resumes ticking after return', 30_000);
    assertJsonState(await req(`${ROOT}/p/proja/api/state`), 'proja JSON after return');
    assert.equal(logOf(s.home).filter((l) => l === GONE('proja')).length, 0, '0 archived or gone lines overall');
  } finally {
    if (fs.existsSync(aside) && !fs.existsSync(pdir)) fs.renameSync(aside, pdir);
    await e.stop();
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

test('R1c: folder leaves, project.order runs, folder returns before next tick: 0 E3/saving-again/gone lines', { timeout: 180_000 }, async () => {
  const s = scratch();
  const e = await engine(s.home, s.root, { tickMs: 6000 });
  const ROOT = `http://127.0.0.1:${e.port}`;
  const pdir = path.join(s.home, 'projects', 'proja');
  const aside = path.join(s.dir, 'proja-aside');
  try {
    await freshWindow(s.home, 'proja', 6000);
    fs.renameSync(pdir, aside);
    const ord = await req(`${ROOT}/api/cmd`, { method: 'POST', body: { name: 'project.order', args: { ids: ['projb', 'proja'] } } });
    assert.equal(ord.status, 200, `project.order: ${ord.text}`);
    assertJsonState(await req(`${ROOT}/p/proja/api/state`), 'proja JSON while away');

    // Return before the next scheduled tick fires.
    const backAt = Date.now();
    fs.renameSync(aside, pdir);

    // Wait 2 ticks and verify normal disk heartbeat and zero error/recovery/gone log lines.
    await until(() => diskHb(s.home, 'proja') > backAt, 'first tick after quick return', 30_000);
    const hb1 = diskHb(s.home, 'proja');
    await until(() => diskHb(s.home, 'proja') > hb1, 'second tick after quick return', 30_000);
    assertJsonState(await req(`${ROOT}/p/proja/api/state`), 'proja JSON after 2 ticks');
    const logs = logOf(s.home);
    assert.equal(logs.filter((l) => l === GONE('proja')).length, 0, '0 archived or gone lines');
    assert.equal(logs.filter((l) => l.startsWith('project proja: cannot save')).length, 0, '0 E3 fail lines');
    assert.equal(logs.filter((l) => l === BACK).length, 0, '0 saving again lines');
  } finally {
    if (fs.existsSync(aside) && !fs.existsSync(pdir)) fs.renameSync(aside, pdir);
    await e.stop();
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

test('R1d: chat.send after pre-tick project.order answers 500 ENOENT, leaves state unchanged, recovers on return', { timeout: 180_000 }, async () => {
  const s = scratch();
  const e = await engine(s.home, s.root, { tickMs: 6000 });
  const ROOT = `http://127.0.0.1:${e.port}`;
  const pdir = path.join(s.home, 'projects', 'proja');
  const aside = path.join(s.dir, 'proja-aside');
  try {
    await freshWindow(s.home, 'proja', 6000);
    const before = (await req(`${ROOT}/p/proja/api/state`)).json.state;

    fs.renameSync(pdir, aside);
    const ord = await req(`${ROOT}/api/cmd`, { method: 'POST', body: { name: 'project.order', args: { ids: ['projb', 'proja'] } } });
    assert.equal(ord.status, 200, `project.order: ${ord.text}`);

    // Non-awaited state-writing command before the next tick fires.
    const r = await req(`${ROOT}/p/proja/api/cmd`, { method: 'POST', body: { name: 'chat.send', args: { text: 'pre-tick feature after refresh' } } });
    assert.deepEqual([r.status, r.json?.error], [500, 'Could not save project proja: ENOENT.']);
    const mem = await req(`${ROOT}/p/proja/api/state`);
    assertJsonState(mem, 'proja JSON after 500 command');
    assert.equal(mem.json.state.chat.length, before.chat.length, 'in-memory state unchanged');
    assert.equal(logOf(s.home).filter((l) => l === GONE('proja')).length, 0, '0 archived or gone lines');
    assert.equal(logOf(s.home).filter((l) => l === FAIL('ENOENT')).length, 1, '1 E3 fail line');

    // Move folder back: saving again and state intact on disk.
    const backAt = Date.now();
    fs.renameSync(aside, pdir);
    await until(() => logOf(s.home).includes(BACK) && diskHb(s.home, 'proja') > backAt, 'saving again and disk heartbeat', 30_000);
    const after = await req(`${ROOT}/p/proja/api/state`);
    assertJsonState(after, 'proja JSON after return');
    assert.equal(after.json.state.chat.length, before.chat.length, 'memory state intact after return');
    assert.equal(diskState(s.home, 'proja').chat.length, before.chat.length, 'disk state intact after return');
    assert.equal(logOf(s.home).filter((l) => l === GONE('proja')).length, 0, '0 archived or gone lines overall');
    assert.equal(logOf(s.home).filter((l) => l === FAIL('ENOENT')).length, 1, 'still 1 E3 fail line');
    assert.equal(logOf(s.home).filter((l) => l === BACK).length, 1, '1 saving again line');
  } finally {
    if (fs.existsSync(aside) && !fs.existsSync(pdir)) fs.renameSync(aside, pdir);
    await e.stop();
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

test('R1e: project.archive unloads projb, logs archived or gone, and keeps it unloaded across ticks and refreshes', { timeout: 120_000 }, async () => {
  const s = scratch();
  const e = await engine(s.home, s.root, { tickMs: TICK });
  const ROOT = `http://127.0.0.1:${e.port}`;
  try {
    assertJsonState(await req(`${ROOT}/p/projb/api/state`), 'projb JSON before archive');
    const arch = await req(`${ROOT}/api/cmd`, { method: 'POST', body: { name: 'project.archive', args: { id: 'projb' } } });
    assert.equal(arch.status, 200, `project.archive: ${arch.text}`);
    assertUnloaded(await req(`${ROOT}/p/projb/api/state`), 'projb unloaded right after archive');
    assert.ok(logOf(s.home).includes(GONE('projb')), 'project projb archived or gone logged');

    // Across later ticks and refreshes projb stays unloaded while proja keeps ticking.
    const a1 = diskHb(s.home, 'proja');
    await until(() => diskHb(s.home, 'proja') > a1, 'proja ticks after archive');
    const ord = await req(`${ROOT}/api/cmd`, { method: 'POST', body: { name: 'project.order', args: { ids: ['proja'] } } });
    assert.equal(ord.status, 200, `project.order: ${ord.text}`);
    const a2 = diskHb(s.home, 'proja');
    await until(() => diskHb(s.home, 'proja') > a2, 'proja ticks after refresh');
    assertUnloaded(await req(`${ROOT}/p/projb/api/state`), 'projb stays unloaded after ticks and refresh');
    assertJsonState(await req(`${ROOT}/p/proja/api/state`), 'proja still JSON');
  } finally {
    await e.stop();
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

test('R1f: archive then project.delete unloads projb (and direct gone unload works), staying unloaded across ticks and refreshes', { timeout: 120_000 }, async () => {
  const s = scratch();
  const e = await engine(s.home, s.root, { tickMs: TICK });
  const ROOT = `http://127.0.0.1:${e.port}`;
  try {
    assertJsonState(await req(`${ROOT}/p/projb/api/state`), 'projb JSON before delete');
    const arch = await req(`${ROOT}/api/cmd`, { method: 'POST', body: { name: 'project.archive', args: { id: 'projb' } } });
    assert.equal(arch.status, 200, `project.archive: ${arch.text}`);
    const del = await req(`${ROOT}/api/cmd`, { method: 'POST', body: { name: 'project.delete', args: { id: 'projb' } } });
    assert.equal(del.status, 200, `project.delete: ${del.text}`);
    assert.equal(del.json?.result?.deleted, 'projb');
    assert.equal(fs.existsSync(path.join(s.home, 'projects', 'projb')), false, 'projb folder removed');
    assertUnloaded(await req(`${ROOT}/p/projb/api/state`), 'projb unloaded after delete');
    assert.ok(logOf(s.home).includes(GONE('projb')), 'project projb archived or gone logged');

    // Also exercise the registry.refresh({ gone }) branch directly: a loaded project marked archived on disk then deleted.
    const repoC = path.join(s.dir, 'repos', 'projc');
    fs.mkdirSync(repoC, { recursive: true });
    assert.equal((await req(`${ROOT}/api/cmd`, { method: 'POST', body: { name: 'project.create', args: { id: 'projc', name: 'Gamma', repo: repoC } } })).status, 200);
    assertJsonState(await req(`${ROOT}/p/projc/api/state`), 'projc loaded before gone-delete');
    const pj = path.join(s.home, 'projects', 'projc', 'project.json');
    fs.writeFileSync(pj, JSON.stringify({ ...JSON.parse(fs.readFileSync(pj, 'utf8')), archived: true }, null, 2));
    const delC = await req(`${ROOT}/api/cmd`, { method: 'POST', body: { name: 'project.delete', args: { id: 'projc' } } });
    assert.equal(delC.status, 200, `project.delete projc: ${delC.text}`);
    assertUnloaded(await req(`${ROOT}/p/projc/api/state`), 'projc unloaded via gone');
    assert.ok(logOf(s.home).includes(GONE('projc')), 'project projc archived or gone logged via gone');

    // Across later ticks and refreshes both stay unloaded.
    const a1 = diskHb(s.home, 'proja');
    await until(() => diskHb(s.home, 'proja') > a1, 'proja ticks after delete');
    assert.equal((await req(`${ROOT}/api/cmd`, { method: 'POST', body: { name: 'project.order', args: { ids: ['proja'] } } })).status, 200);
    const a2 = diskHb(s.home, 'proja');
    await until(() => diskHb(s.home, 'proja') > a2, 'proja ticks after refresh');
    assertUnloaded(await req(`${ROOT}/p/projb/api/state`), 'projb stays unloaded after ticks and refresh');
    assertUnloaded(await req(`${ROOT}/p/projc/api/state`), 'projc stays unloaded after ticks and refresh');
    assertJsonState(await req(`${ROOT}/p/proja/api/state`), 'proja still JSON');
  } finally {
    await e.stop();
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});
