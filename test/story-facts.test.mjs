// jo story facts lists each finding's kind and later id (1.6.0 C5, 1.5.0/L5, F168). A scratch engine (paused, nothing
// spawns) holds a release whose QAQC aspects carry the three shapes: a real finding with a kind, a non-blocking one
// filed as a later item, and one stored before 1.5.0 with no kind. `jo story facts` with the task manager's token prints
// exactly the three lines of carried-and-ship.html C5.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createProject } from '../lib/projects.mjs';
import { makeRelease, openStore } from '../lib/store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// A port >= 50000 from listen(0) on 0.0.0.0, as the other engine tests (1.3.1 C3).
const freePort = async () => { for (;;) { const p = await new Promise((ok, bad) => { const s = net.createServer(); s.on('error', bad); s.listen(0, '0.0.0.0', () => { const { port } = s.address(); s.close(() => ok(port)); }); }); if (p >= 50_000) return p; } };
// A new connection per request: a spawnSync (jo) blocks this process and a kept-alive socket can be reset (1.3.1 M497).
const get = (url) => new Promise((ok, bad) => { http.get(url, { agent: false }, (res) => { const b = []; res.on('data', (d) => b.push(d)); res.on('end', () => ok(Buffer.concat(b).toString('utf8'))); }).on('error', bad); });
const JO_VARS = ['JO_TOKEN', 'JO_AGENT', 'JO_STATE_DIR', 'JO_REPO', 'JO_PROJECT', 'JO_MEMORY_DIR', 'JO_FLAG', 'JO_MAIN', 'JO_URL', 'JO_HOME_URL', 'JO_RND', 'JO_SETUP'];
const cleanEnv = (extra = {}) => { const e = { ...process.env }; for (const k of JO_VARS) delete e[k]; return { ...e, ...extra }; };

const LINES = [
  'F160 broken: Send drops the text on a phone',
  'F164 tidiness, later L2: qaqc-grading G5 case expects behaviour verdict before security',
  'F12 major: an old finding stored without a kind',
];

test('C5: jo story facts lists each finding as id, kind, later id and title; an old one as id, sev and title', { timeout: 120_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-story-facts-'));
  const home = path.join(dir, 'home');
  const repo = path.join(dir, 'repos', 'proja');
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ owner: 'Owner', demo: false }, null, 2) + '\n');
  createProject(home, { id: 'proja', name: 'Alpha', repo, settings: { commit: false } });
  const st = openStore(path.join(home, 'projects', 'proja', 'state'));
  const r = { ...makeRelease({ id: '1.5.0', title: 'Grading' }), stage: 'knowledge' };
  const f = (id, extra) => ({ id, where: 'x', proof: 'y', expected: null, actual: null, shot: null, ...extra });
  r.qaqc = [
    { aspect: 'behaviour', title: 'Behaviour', agent: 'A3', status: 'done', verdict: 'fail', failures: [
      f('F160', { aspect: 'behaviour', kind: 'broken', real: true, sev: 'major', title: 'Send drops the text on a phone' }),
      f('F164', { aspect: 'behaviour', kind: 'tidiness', real: false, sev: 'minor', later: 'L2', title: 'qaqc-grading G5 case expects behaviour verdict before security' }),
    ] },
    { aspect: 'security', title: 'Security', agent: 'A4', status: 'done', verdict: 'fail', failures: [
      f('F12', { aspect: 'security', sev: 'major', title: 'an old finding stored without a kind' }),
    ] },
  ];
  st.state.releases.push(r);
  st.state.agents.push({ id: 'A2', role: 'task-manager', job: 'story', release: '1.5.0', status: 'running', token: 'tok-tm', runs: 1 });
  st.save(); // the engine stays paused: nothing spawns
  let eng = null;
  let port = 0;
  for (let i = 0; i < 6 && !eng; i++) {
    port = await freePort();
    const p = spawn(process.execPath, [path.join(HERE, '../lib/engine.mjs')], { env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_HTTPS_PORT: '0', JO_CLAUDE_BIN: path.join(HERE, 'brain.mjs'), JO_TICK_MS: '300', JO_BELL_CMD: '' }), stdio: 'ignore' });
    const end = Date.now() + 60_000;
    while (Date.now() < end && p.exitCode == null) {
      try { if (JSON.parse(await get(`http://127.0.0.1:${port}/p/proja/api/state`)).state.engine.pid === p.pid) { eng = p; break; } } catch {}
      await sleep(150);
    }
    if (!eng) { p.kill('SIGTERM'); await new Promise((ok) => (p.exitCode != null ? ok() : p.once('exit', ok))); }
  }
  assert.ok(eng, 'the scratch engine started');
  try {
    const x = spawnSync(process.execPath, [path.join(HERE, '../bin/jo.mjs'), 'story', 'facts', '1.5.0'], { env: cleanEnv({ ORCH_HOME: home, JO_URL: `http://127.0.0.1:${port}/p/proja`, JO_TOKEN: 'tok-tm', JO_AGENT: 'A2' }), encoding: 'utf8', timeout: 60_000 });
    assert.equal(x.status, 0, x.stderr);
    const facts = JSON.parse(x.stdout);
    assert.deepEqual(facts.qaqc.flatMap((q) => q.failures), LINES);
  } finally {
    eng.kill('SIGTERM');
    await new Promise((ok) => (eng.exitCode != null ? ok() : eng.once('exit', ok)));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
