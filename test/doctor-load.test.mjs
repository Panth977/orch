// D1 to D5 (1.11.0): load-aware `jo doctor --fix` on a scratch ORCH_HOME with stubbed restart (never live launchd).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { detectActiveOwnerTest, doctor, doctorKnobs, projectProblems } from '../lib/doctor.mjs';

function mkHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-doctor-load-'));
  fs.mkdirSync(path.join(home, 'home'), { recursive: true });
  t.after(() => {
    try { fs.chmodSync(home, 0o700); } catch {}
    fs.rmSync(home, { recursive: true, force: true });
  });
  return home;
}

function deadPid() {
  const r = spawnSync(process.execPath, ['-e', ''], { stdio: 'ignore' });
  assert.ok(r.pid > 0, 'expected a short-lived child pid');
  return r.pid;
}

function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(obj, null, 2)}\n`);
}

function readJson(file) {
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
}

async function startServer(t, handler) {
  const sockets = new Set();
  const srv = http.createServer(handler);
  srv.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address();
  t.after(async () => {
    for (const s of sockets) try { s.destroy(); } catch {}
    await new Promise((resolve) => srv.close(resolve));
  });
  return { srv, port };
}

const FAST_ENV = {
  JO_DOCTOR_PROBE_MS: '200',
  JO_DOCTOR_RETRY_MS: '0',
  JO_DOCTOR_HEARTBEAT_MS: '180000',
  JO_DOCTOR_STRIKES: '3',
};

test('D3: doctorKnobs defaults, valid bounds, and out-of-range fallback', () => {
  assert.deepEqual(doctorKnobs({}), { probeMs: 10000, retryMs: 5000, heartbeatMs: 180000, strikes: 3 });
  assert.deepEqual(doctorKnobs({
    JO_DOCTOR_PROBE_MS: '200',
    JO_DOCTOR_RETRY_MS: '0',
    JO_DOCTOR_HEARTBEAT_MS: '1000',
    JO_DOCTOR_STRIKES: '1',
  }), { probeMs: 200, retryMs: 0, heartbeatMs: 1000, strikes: 1 });
  assert.deepEqual(doctorKnobs({
    JO_DOCTOR_PROBE_MS: '60000',
    JO_DOCTOR_RETRY_MS: '30000',
    JO_DOCTOR_HEARTBEAT_MS: '1800000',
    JO_DOCTOR_STRIKES: '10',
  }), { probeMs: 60000, retryMs: 30000, heartbeatMs: 1800000, strikes: 10 });
  // Out of range below minimum
  assert.deepEqual(doctorKnobs({
    JO_DOCTOR_PROBE_MS: '199',
    JO_DOCTOR_RETRY_MS: '-1',
    JO_DOCTOR_HEARTBEAT_MS: '999',
    JO_DOCTOR_STRIKES: '0',
  }), { probeMs: 10000, retryMs: 5000, heartbeatMs: 180000, strikes: 3 });
  // Out of range above maximum
  assert.deepEqual(doctorKnobs({
    JO_DOCTOR_PROBE_MS: '60001',
    JO_DOCTOR_RETRY_MS: '30001',
    JO_DOCTOR_HEARTBEAT_MS: '1800001',
    JO_DOCTOR_STRIKES: '11',
  }), { probeMs: 10000, retryMs: 5000, heartbeatMs: 180000, strikes: 3 });
  // Non-numeric / non-integer strikes
  assert.deepEqual(doctorKnobs({
    JO_DOCTOR_PROBE_MS: 'abc',
    JO_DOCTOR_RETRY_MS: 'NaN',
    JO_DOCTOR_HEARTBEAT_MS: 'Infinity',
    JO_DOCTOR_STRIKES: '2.5',
  }), { probeMs: 10000, retryMs: 5000, heartbeatMs: 180000, strikes: 3 });
});

test('D5 Case 1: dead PID triggers restart on run 1 and clears strikes', async (t) => {
  const home = mkHome(t);
  const nowMs = Date.parse('2027-01-02T12:00:00.000Z');
  const dead = deadPid();
  fs.writeFileSync(path.join(home, 'engine.pid'), `${dead}\n`);
  writeJson(path.join(home, 'doctor-strikes.json'), { pid: dead, strikes: 2, at: new Date(nowMs - 60_000).toISOString(), reason: 'unresponsive' });

  const restarts = [];
  const logs = [];
  await doctor({ home, port: 1 }, {
    fix: true,
    env: FAST_ENV,
    now: () => nowMs,
    restart: (info) => { restarts.push(info); },
    say: (m) => logs.push(m),
  });

  assert.equal(restarts.length, 1);
  assert.equal(restarts[0].up, false);
  assert.equal(readJson(path.join(home, 'doctor-strikes.json'))?.strikes, 0);
  assert.ok(logs.includes('engine restarted'));

  // Missing engine.pid also restarts immediately on run 1
  fs.rmSync(path.join(home, 'engine.pid'), { force: true });
  await doctor({ home, port: 1 }, {
    fix: true,
    env: FAST_ENV,
    now: () => nowMs,
    restart: (info) => { restarts.push(info); },
    say: (m) => logs.push(m),
  });
  assert.equal(restarts.length, 2);
});

test('D5 Case 2: alive PID + hanging HTTP + fresh heartbeat -> 3 runs, 0 restarts, 0 strikes, exact log line', async (t) => {
  const home = mkHome(t);
  const nowMs = Date.parse('2027-01-02T12:00:00.000Z');
  let reqs = 0;
  const { port } = await startServer(t, () => { reqs += 1; /* intentionally hang */ });

  fs.writeFileSync(path.join(home, 'engine.pid'), `${process.pid}\n`);
  writeJson(path.join(home, 'home', 'state.json'), { engine: { heartbeat_at: new Date(nowMs - 10_000).toISOString() } });
  writeJson(path.join(home, 'doctor-strikes.json'), { pid: process.pid, strikes: 2, at: new Date(nowMs - 30_000).toISOString(), reason: 'unresponsive' });

  const restarts = [];
  const expectedLine = `doctor: engine pid ${process.pid} is alive and ticking (heartbeat 10s ago), page slow under load; not restarting.`;

  for (let i = 0; i < 3; i++) {
    const logs = [];
    await doctor({ home, port }, {
      fix: true,
      env: FAST_ENV,
      now: () => nowMs,
      restart: (info) => { restarts.push(info); },
      say: (m) => logs.push(m),
    });
    assert.equal(restarts.length, 0);
    assert.equal(readJson(path.join(home, 'doctor-strikes.json'))?.strikes, 0);
    assert.ok(logs.includes(expectedLine), `run ${i + 1}: expected exact log line, got ${JSON.stringify(logs)}`);
  }
  assert.equal(reqs, 9, 'expected 3 HTTP attempts per doctor run');
});

test('D1 Order 3: alive PID + HTTP 200 within 3 attempts is healthy and resets strikes (even with stale heartbeat)', async (t) => {
  const home = mkHome(t);
  const nowMs = Date.parse('2027-01-02T12:00:00.000Z');
  let attempt = 0;
  const { port } = await startServer(t, (req, res) => {
    attempt += 1;
    if (attempt < 3) { res.statusCode = 503; res.end('busy'); return; }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{}');
  });

  fs.writeFileSync(path.join(home, 'engine.pid'), `${process.pid}\n`);
  writeJson(path.join(home, 'home', 'state.json'), { engine: { heartbeat_at: new Date(nowMs - 600_000).toISOString() } });
  writeJson(path.join(home, 'doctor-strikes.json'), { pid: process.pid, strikes: 2, at: new Date(nowMs - 60_000).toISOString(), reason: 'unresponsive' });

  const restarts = [];
  const logs = [];
  await doctor({ home, port }, {
    fix: true,
    env: FAST_ENV,
    now: () => nowMs,
    restart: (info) => { restarts.push(info); },
    say: (m) => logs.push(m),
  });

  assert.equal(attempt, 3);
  assert.equal(restarts.length, 0);
  assert.equal(readJson(path.join(home, 'doctor-strikes.json'))?.strikes, 0);
  assert.ok(logs.some((l) => l.includes('All good')));
});

test('D5 Case 3: alive PID + hanging HTTP + stale heartbeat (no owner test) -> strikes 1/3, 2/3, healthy reset, then restart on run 3', async (t) => {
  const home = mkHome(t);
  let nowMs = Date.parse('2027-01-02T12:00:00.000Z');
  let mode = 'hang';
  const { port } = await startServer(t, (req, res) => {
    if (mode === 'ok') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); }
  });

  fs.writeFileSync(path.join(home, 'engine.pid'), `${process.pid}\n`);
  writeJson(path.join(home, 'home', 'state.json'), { engine: { heartbeat_at: new Date(nowMs - 180_000).toISOString() } });

  const restarts = [];
  const runFix = async () => {
    const logs = [];
    await doctor({ home, port }, {
      fix: true,
      env: FAST_ENV,
      now: () => nowMs,
      restart: (info) => { restarts.push(info); },
      say: (m) => logs.push(m),
    });
    return logs;
  };

  // Run 1 & 2: strikes 1/3 and 2/3, no restart
  let logs = await runFix();
  assert.equal(restarts.length, 0);
  assert.equal(readJson(path.join(home, 'doctor-strikes.json'))?.strikes, 1);
  assert.ok(logs.includes(`doctor: engine pid ${process.pid} unresponsive (strike 1 of 3); waiting before restart.`));

  nowMs += 120_000;
  logs = await runFix();
  assert.equal(restarts.length, 0);
  assert.equal(readJson(path.join(home, 'doctor-strikes.json'))?.strikes, 2);
  assert.ok(logs.includes(`doctor: engine pid ${process.pid} unresponsive (strike 2 of 3); waiting before restart.`));

  // Healthy check resets strikes to 0
  mode = 'ok';
  nowMs += 120_000;
  await runFix();
  assert.equal(restarts.length, 0);
  assert.equal(readJson(path.join(home, 'doctor-strikes.json'))?.strikes, 0);

  // Three consecutive stale failures trigger restart on run 3 and clear strikes
  mode = 'hang';
  for (const k of [1, 2]) {
    nowMs += 120_000;
    logs = await runFix();
    assert.equal(restarts.length, 0);
    assert.equal(readJson(path.join(home, 'doctor-strikes.json'))?.strikes, k);
    assert.ok(logs.includes(`doctor: engine pid ${process.pid} unresponsive (strike ${k} of 3); waiting before restart.`));
  }
  nowMs += 120_000;
  logs = await runFix();
  assert.equal(restarts.length, 1);
  assert.equal(restarts[0].up, true);
  assert.equal(restarts[0].strikes, 3);
  assert.equal(restarts[0].limit, 3);
  assert.equal(readJson(path.join(home, 'doctor-strikes.json'))?.strikes, 0);
  assert.ok(logs.includes('engine restarted'));
});

test('D2: strike continuity resets on PID mismatch or > 15 min gap', async (t) => {
  const home = mkHome(t);
  const nowMs = Date.parse('2027-01-02T12:00:00.000Z');
  const { port } = await startServer(t, () => { /* hang */ });

  fs.writeFileSync(path.join(home, 'engine.pid'), `${process.pid}\n`);
  writeJson(path.join(home, 'home', 'state.json'), { engine: { heartbeat_at: new Date(nowMs - 300_000).toISOString() } });

  // Different PID stored -> starts at 1
  writeJson(path.join(home, 'doctor-strikes.json'), { pid: process.pid + 99, strikes: 2, at: new Date(nowMs - 60_000).toISOString(), reason: 'unresponsive' });
  const restarts = [];
  await doctor({ home, port }, { fix: true, env: FAST_ENV, now: () => nowMs, restart: (i) => restarts.push(i), say: () => {} });
  assert.equal(restarts.length, 0);
  assert.equal(readJson(path.join(home, 'doctor-strikes.json'))?.strikes, 1);

  // Same PID but 16 min old -> starts at 1
  writeJson(path.join(home, 'doctor-strikes.json'), { pid: process.pid, strikes: 2, at: new Date(nowMs - 16 * 60_000).toISOString(), reason: 'unresponsive' });
  await doctor({ home, port }, { fix: true, env: FAST_ENV, now: () => nowMs, restart: (i) => restarts.push(i), say: () => {} });
  assert.equal(restarts.length, 0);
  assert.equal(readJson(path.join(home, 'doctor-strikes.json'))?.strikes, 1);
});

test('D5 Case 4: active owner test OT9 gives 6 strikes when alive, immediate restart when dead', async (t) => {
  const home = mkHome(t);
  let nowMs = Date.parse('2027-01-02T12:00:00.000Z');
  const { port } = await startServer(t, () => { /* hang */ });

  fs.writeFileSync(path.join(home, 'engine.pid'), `${process.pid}\n`);
  writeJson(path.join(home, 'home', 'state.json'), { engine: { heartbeat_at: new Date(nowMs - 300_000).toISOString() } });
  writeJson(path.join(home, 'projects', 'projA', 'state', 'state.json'), {
    ownerTests: [{ id: 'OT9', state: 'running', release: '1.11.0', agent: 'A1' }],
  });

  const restarts = [];
  for (let k = 1; k <= 5; k++) {
    const logs = [];
    await doctor({ home, port }, {
      fix: true,
      env: FAST_ENV,
      now: () => nowMs,
      restart: (info) => { restarts.push(info); },
      say: (m) => logs.push(m),
    });
    assert.equal(restarts.length, 0);
    assert.equal(readJson(path.join(home, 'doctor-strikes.json'))?.strikes, k);
    assert.ok(logs.includes(`doctor: engine pid ${process.pid} slow during active owner test OT9 (strike ${k} of 6); skipping restart.`), `strike ${k}: ${JSON.stringify(logs)}`);
    nowMs += 120_000;
  }

  // Run 6 restarts and clears strikes
  const logs6 = [];
  await doctor({ home, port }, {
    fix: true,
    env: FAST_ENV,
    now: () => nowMs,
    restart: (info) => { restarts.push(info); },
    say: (m) => logs6.push(m),
  });
  assert.equal(restarts.length, 1);
  assert.equal(restarts[0].limit, 6);
  assert.equal(restarts[0].activeOwnerTest, 'OT9');
  assert.equal(readJson(path.join(home, 'doctor-strikes.json'))?.strikes, 0);
  assert.ok(logs6.includes('engine restarted'));

  // Dead PID while OT9 is still recorded running restarts immediately on run 1
  const dead = deadPid();
  fs.writeFileSync(path.join(home, 'engine.pid'), `${dead}\n`);
  await doctor({ home, port }, {
    fix: true,
    env: FAST_ENV,
    now: () => nowMs,
    restart: (info) => { restarts.push(info); },
    say: () => {},
  });
  assert.equal(restarts.length, 2);
  assert.equal(restarts[1].up, false);
});

test('D4 & W1: active owner-test detection across status.json, owner-tests/ markers, and 1.10.x shapes', (t) => {
  const nowMs = Date.parse('2027-01-02T12:00:00.000Z');

  // 1.10.x state/status shape with no ownerTests -> null, no error
  const h1 = mkHome(t);
  writeJson(path.join(h1, 'home', 'state.json'), { engine: { heartbeat_at: new Date(nowMs).toISOString() }, releases: [] });
  writeJson(path.join(h1, 'status.json'), {
    written: new Date(nowMs).toISOString(),
    needs: 0,
    cut: 0,
    home: { needs: [] },
    projects: [{ id: 'projA', name: 'Alpha', state: 'idle', mode: 'normal', release: null, last: null, needs: [] }],
  });
  writeJson(path.join(h1, 'projects', 'projA', 'state', 'state.json'), { engine: {}, releases: [] });
  assert.equal(detectActiveOwnerTest(h1, nowMs), null);

  // status.json active owner test when fresh; ignored when stale
  const h2 = mkHome(t);
  writeJson(path.join(h2, 'status.json'), { written: new Date(nowMs - 10_000).toISOString(), activeOwnerTests: [{ id: 'OT12', state: 'running' }] });
  assert.equal(detectActiveOwnerTest(h2, nowMs), 'OT12');
  writeJson(path.join(h2, 'status.json'), { written: new Date(nowMs - 30 * 60_000).toISOString(), activeOwnerTests: [{ id: 'OT12', state: 'running' }] });
  assert.equal(detectActiveOwnerTest(h2, nowMs), null);

  // owner-tests/<project>/.OT7.pids marker
  const h3 = mkHome(t);
  fs.mkdirSync(path.join(h3, 'owner-tests', 'projA'), { recursive: true });
  fs.writeFileSync(path.join(h3, 'owner-tests', 'projA', '.OT7.pids'), '[[12345,null]]');
  assert.equal(detectActiveOwnerTest(h3, nowMs), 'OT7');

  // owner-tests/<project>/OT8/ directory without result.json -> active; with result.json -> null
  const h4 = mkHome(t);
  fs.mkdirSync(path.join(h4, 'owner-tests', 'projA', 'OT8'), { recursive: true });
  assert.equal(detectActiveOwnerTest(h4, nowMs), 'OT8');
  writeJson(path.join(h4, 'owner-tests', 'projA', 'OT8', 'result.json'), { id: 'OT8', state: 'passed', exit: 0 });
  assert.equal(detectActiveOwnerTest(h4, nowMs), null);
});

test('D5 Case 5: read-only jo doctor (no --fix) never writes doctor-strikes.json and never restarts', async (t) => {
  const home = mkHome(t);
  const nowMs = Date.parse('2027-01-02T12:00:00.000Z');
  const { port } = await startServer(t, () => { /* hang */ });

  fs.writeFileSync(path.join(home, 'engine.pid'), `${process.pid}\n`);
  writeJson(path.join(home, 'home', 'state.json'), { engine: { heartbeat_at: new Date(nowMs - 15_000).toISOString() } });

  const strikesPath = path.join(home, 'doctor-strikes.json');
  const restarts = [];
  const logs1 = [];
  try {
    await doctor({ home, port }, { fix: false, env: FAST_ENV, now: () => nowMs, restart: (i) => restarts.push(i), say: (m) => logs1.push(m) });
    assert.equal(restarts.length, 0);
    assert.equal(fs.existsSync(strikesPath), false, 'read-only doctor must not create doctor-strikes.json');
    assert.ok(logs1.some((l) => l.includes('alive and ticking (heartbeat 15s ago)')));

    // With pre-existing strikes and stale heartbeat, read-only prints strike count and leaves file untouched
    writeJson(path.join(home, 'home', 'state.json'), { engine: { heartbeat_at: new Date(nowMs - 300_000).toISOString() } });
    const seed = { pid: process.pid, strikes: 2, at: new Date(nowMs - 60_000).toISOString(), reason: 'unresponsive' };
    writeJson(strikesPath, seed);
    const before = fs.readFileSync(strikesPath, 'utf8');

    const logs2 = [];
    await doctor({ home, port }, { fix: false, env: FAST_ENV, now: () => nowMs, restart: (i) => restarts.push(i), say: (m) => logs2.push(m) });
    assert.equal(restarts.length, 0);
    assert.equal(fs.readFileSync(strikesPath, 'utf8'), before, 'read-only doctor must not modify doctor-strikes.json');
    assert.ok(logs2.some((l) => l.includes('current strikes: 2 of 3')), `expected strike count in ${JSON.stringify(logs2)}`);
  } finally {
    process.exitCode = 0;
  }
});

test('D5 Case 6: ORCH_HOME/down present with dead PID -> 0 restarts, --fix clears strikes', async (t) => {
  const home = mkHome(t);
  const nowMs = Date.parse('2027-01-02T12:00:00.000Z');
  const dead = deadPid();
  fs.writeFileSync(path.join(home, 'engine.pid'), `${dead}\n`);
  fs.writeFileSync(path.join(home, 'down'), `${new Date(nowMs).toISOString()}\n`);
  writeJson(path.join(home, 'doctor-strikes.json'), { pid: dead, strikes: 2, at: new Date(nowMs - 60_000).toISOString(), reason: 'unresponsive' });

  const restarts = [];
  const logsRo = [];
  try {
    await doctor({ home, port: 1 }, { fix: false, env: FAST_ENV, now: () => nowMs, restart: (i) => restarts.push(i), say: (m) => logsRo.push(m) });
    assert.equal(restarts.length, 0);
    assert.equal(readJson(path.join(home, 'doctor-strikes.json'))?.strikes, 2, 'read-only must not clear strikes');
    assert.ok(logsRo.some((l) => l.toLowerCase().includes('intentionally down')));

    const logsFix = [];
    await doctor({ home, port: 1 }, { fix: true, env: FAST_ENV, now: () => nowMs, restart: (i) => restarts.push(i), say: (m) => logsFix.push(m) });
    assert.equal(restarts.length, 0);
    assert.equal(readJson(path.join(home, 'doctor-strikes.json'))?.strikes, 0, '--fix must clear strikes when down');
    assert.ok(logsFix.some((l) => l.toLowerCase().includes('intentionally down')));
  } finally {
    process.exitCode = 0;
  }
});

test('D2 soft write: unwritable ORCH_HOME skips restarting alive PID instead of crashing or blindly restarting', async (t) => {
  const home = mkHome(t);
  const nowMs = Date.parse('2027-01-02T12:00:00.000Z');
  const { port } = await startServer(t, () => { /* hang */ });

  fs.writeFileSync(path.join(home, 'engine.pid'), `${process.pid}\n`);
  writeJson(path.join(home, 'home', 'state.json'), { engine: { heartbeat_at: new Date(nowMs - 300_000).toISOString() } });
  fs.chmodSync(home, 0o500);

  const restarts = [];
  const logs = [];
  try {
    await doctor({ home, port }, {
      fix: true,
      env: { ...FAST_ENV, JO_DOCTOR_STRIKES: '1' },
      now: () => nowMs,
      restart: (info) => { restarts.push(info); },
      say: (m) => logs.push(m),
    });
  } finally {
    fs.chmodSync(home, 0o700);
  }

  assert.equal(restarts.length, 0, 'must not restart alive PID when doctor-strikes.json cannot be written');
  assert.ok(logs.some((l) => l.includes('cannot write doctor-strikes.json')), `expected warning, got ${JSON.stringify(logs)}`);
});

test('silent-agent check uses run_started_at so a freshly resumed agent is not flagged for a prior run pause', () => {
  const nowMs = Date.parse('2027-01-01T14:07:45.000Z');
  const iso = (minAgo) => new Date(nowMs - minAgo * 60_000).toISOString();
  const state = {
    engine: { paused: false, stopped: null, started_at: iso(600) },
    escalations: [],
    questions: [],
    releases: [],
    agents: [
      { id: 'A637', role: 'developer', job: 'build', status: 'running', last_output_at: iso(241), run_started_at: iso(0.1) },
      { id: 'A638', role: 'developer', job: 'build', status: 'running', last_output_at: iso(241), run_started_at: iso(65) },
      { id: 'A639', role: 'developer', job: 'build', status: 'running', last_output_at: null, run_started_at: iso(70) },
    ],
  };
  const silent = projectProblems({}, state, nowMs).filter((p) => p.kind === 'silent-agent');
  assert.equal(silent.length, 2, `expected only A638 and A639, got ${JSON.stringify(silent)}`);
  assert.match(silent[0].text, /^A638 .* 65 min\.$/);
  assert.match(silent[1].text, /^A639 .* 70 min\.$/);
});
