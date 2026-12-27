// The status file (1.7.0 S1-S8, N1, N3): ORCH_HOME/status.md and status.json, written by the engine whole (a 0600 temp
// file, then rename) within 10 s of any change and of its start, read by `jo status` with the engine up or down.
// Unit cases build the S2 example from project views and check the format, the S4 cut order, the writer's file mode
// and whole writes (a 10 ms poller); the engine cases run a scratch engine (own ORCH_HOME, ports >= 50000, the
// test/brain.mjs stand-in, the engine paused) and drive it with jo: a form, its answer, a release started and ended,
// each seen in status.md within 10 s (the times are printed: measurements, the 10 s is the gate).
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { apply } from '../lib/commands.mjs';
import { createProject } from '../lib/projects.mjs';
import { createStatusWriter, needLine, needsOf, projectView, restartDue, statusFields, statusText } from '../lib/status.mjs';
import { makeRelease, newState, openStore } from '../lib/store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const at = (h, m, d = 27) => new Date(2026, 11, d, h, m).toISOString(); // local time, as the file prints
const NOW = new Date(2026, 11, 27, 18, 4, 12);

// The S2 example of the release document, as the views the engine builds.
function exampleSnap() {
  const need = (id, kind, text, since, extra = {}) => ({ id, kind, text, since, release: null, ...extra });
  const rel = (version, stage, mode, agents, stopped = null) => ({ version, stage, mode, agents, stopped });
  const last = (version, result, a, line) => ({ version, result, at: a, line });
  return {
    version: '1.7.0',
    home: { needs: [] },
    projects: [
      { id: 'alpha', name: 'Alpha', state: 'running', mode: 'normal', release: rel('1.8.0', 'build', 'normal', 3), last: last('1.7.2', 'shipped', at(17, 20), '1.7.2 shipped 17:20'), waitResume: 0,
        needs: [need('Q12', 'form', '3 decisions before 1.9.0', at(17, 50)), need('RM3', 'rd', 'Check the 1.1 numbers against the tests', at(17, 55), { to: 'Beta' })] },
      { id: 'beta', name: 'Beta', state: 'paused', mode: 'full', release: rel('1.2.0', 'qaqc', 'full', 0), last: last('1.1.1', 'patched', at(16, 2), '1.1.1 patched 16:02 · 2 real failures · opened 1.1.2'), waitResume: 2,
        needs: [need('O1', 'restart', 'Restart orch to load 1.1.1', at(15, 40))] },
      { id: 'gamma', name: 'Gamma', state: 'running', mode: 'quick', release: rel('0.6.0', 'build', 'quick', 0, { at: at(17, 30), why: 'the test command failed 3 times', tries: 3 }), last: last('0.5.0', 'shipped', at(11, 2, 26), '0.5.0 shipped 26 Dec 11:02'), waitResume: 0,
        needs: [need('0.6.0', 'stopped', 'the test command failed 3 times', at(17, 30))] },
      { id: 'delta', name: 'Delta', state: 'running', mode: 'normal', release: rel('2.3.0', 'planning', 'normal', 1), last: last('2.2.0', 'shipped', at(9, 12, 26), '2.2.0 shipped 26 Dec 09:12'), waitResume: 0, needs: [] },
      { id: 'epsilon', name: 'Epsilon', state: 'idle', mode: 'normal', release: null, last: last('1.0.3', 'shipped', at(10, 0, 20), '1.0.3 shipped 20 Dec 10:00'), waitResume: 0, needs: [] },
      { id: 'zeta', name: 'Zeta', state: 'idle', mode: 'normal', release: null, last: null, waitResume: 0, needs: [] },
    ],
  };
}

const EXAMPLE = `Needs you: 4
orch 1.7.0 · written 18:04:12 on 27 Dec 2026 · jo status --json for fields

Alpha · running 1.8.0 build · 3 agents · Normal
  Last: 1.7.2 shipped 17:20
  - Q12 form: 3 decisions before 1.9.0 (since 17:50)
  - RM3 R&D message to Beta: Check the 1.1 numbers against the tests (since 17:55)

Beta · paused · 1.2.0 qaqc · 2 agents wait to resume · Full
  Last: 1.1.1 patched 16:02 · 2 real failures · opened 1.1.2
  - O1 restart due: Restart orch to load 1.1.1 (since 15:40)

Gamma · running 0.6.0 build · stopped · Quick
  Last: 0.5.0 shipped 26 Dec 11:02
  - 0.6.0 stopped: the test command failed 3 times (since 17:30)

Delta · running 2.3.0 planning · 1 agent · Normal
  Last: 2.2.0 shipped 26 Dec 09:12

Idle: Epsilon (1.0.3 shipped 20 Dec), Zeta (none yet)
`;

test('S2, S3: the document example, line by line', () => {
  const { text, cut } = statusText(exampleSnap(), NOW);
  assert.equal(text, EXAMPLE);
  assert.equal(cut, 0);
});

test('S3: the header and need lines of every state', () => {
  const snap = (p) => statusText({ version: '1.7.0', home: { needs: [] }, projects: [{ id: 'x', mode: 'normal', release: null, last: null, waitResume: 0, needs: [], ...p }] }, NOW).text.split('\n')[3];
  assert.equal(snap({ name: 'Alpha', state: 'running', release: { version: '1.8.0', stage: 'qaqc', mode: 'full', agents: 0, stopped: null } }), 'Alpha · running 1.8.0 qaqc · 0 agents · Full');
  const q = [{ id: 'Q1', kind: 'form', text: 'x', since: null }];
  assert.equal(snap({ name: 'Beta', state: 'paused', needs: q }), 'Beta · paused');
  assert.equal(snap({ name: 'Beta', state: 'off', release: { version: '1.2.0', stage: 'qaqc', mode: 'full', agents: 0, stopped: null } }), 'Beta · off · 1.2.0 qaqc · Full');
  assert.equal(snap({ name: 'Beta', state: 'off', needs: q }), 'Beta · off');
  assert.equal(snap({ name: 'Eta', state: 'setup', needs: [{ id: 'Q1', kind: 'form', text: 'x', since: null }] }), 'Eta · setting up');
  assert.equal(snap({ name: 'Alpha', state: 'idle', needs: [{ id: 'Q1', kind: 'form', text: 'x', since: null }] }), 'Alpha · idle');
  assert.equal(needLine({ id: 'A512', kind: 'talk', text: 'Try the shell', since: at(17, 58) }, NOW), '- A512 talk: Try the shell (since 17:58)');
  assert.equal(needLine({ id: 'A512', kind: 'talk', text: '', role: 'developer', since: at(17, 58) }, NOW), '- Developer A512 waits in the Lead room (since 17:58)');
  // line breaks and control characters in a title become spaces; a line is at most 120 characters, ending in ...
  const long = statusText({ version: '1.7.0', home: { needs: [] }, projects: [{ id: 'x', name: 'Alpha', state: 'idle', mode: 'normal', release: null, last: null, needs: [{ id: 'Q1', kind: 'form', text: `two\nlines\u0007 ${'x'.repeat(300)}`, since: null }] }] }, NOW).text.split('\n');
  assert.match(long[5], /^ {2}- Q1 form: two lines x+\.\.\.$/);
  assert.equal([...long[5]].length, 120);
});

test('S8: home block first, disabled left out by the snapshot, no projects at all', () => {
  assert.equal(statusText({ version: '1.7.0', home: { needs: [] }, projects: [] }, NOW).text, 'Needs you: 0\norch 1.7.0 · written 18:04:12 on 27 Dec 2026 · jo status --json for fields\n\nNo projects yet.\n');
  const t = statusText({ version: '1.7.0', home: { needs: [{ id: 'Q2', kind: 'form', text: 'Which project first?', since: at(18, 0) }] }, projects: [] }, NOW).text.split('\n');
  assert.deepEqual(t.slice(0, 1).concat(t.slice(2)), ['Needs you: 1', '', 'Home', '- Q2 form: Which project first? (since 18:00)', '']);
});

test('S4: 40 lines and 4096 bytes, cut in the document order; line 1 counts every item', () => {
  const view = (i, extra = {}) => ({ id: `p${i}`, name: `Project${i}`, state: 'idle', mode: 'normal', release: null, last: { version: '1.0.0', result: 'shipped', at: at(10, 0, 20), line: '1.0.0 shipped 20 Dec 10:00' }, waitResume: 0, needs: [], ...extra });
  const running = (i) => view(i, { state: 'running', release: { version: `2.${i}.0`, stage: 'build', mode: 'normal', agents: 1, stopped: null } });
  const fits = (t) => t.split('\n').length - 1 <= 40 && Buffer.byteLength(t) <= 4096;
  // Step 1: Last lines of quiet running projects go first.
  let snap = { version: '1.7.0', home: { needs: [] }, projects: Array.from({ length: 13 }, (_, i) => running(i)) };
  let r = statusText(snap, NOW);
  assert.ok(fits(r.text));
  assert.ok(!/Last:/.test(r.text) && /Project12 · running/.test(r.text), 'step 1 drops the Last lines only');
  assert.ok(r.cut > 0);
  // Steps 2 and 3: with 20 quiet running projects the Idle line becomes a count and they become one Running line.
  snap = { version: '1.7.0', home: { needs: [] }, projects: [...Array.from({ length: 20 }, (_, i) => running(i)), ...Array.from({ length: 40 }, (_, i) => view(100 + i))] };
  r = statusText(snap, NOW);
  assert.ok(fits(r.text));
  assert.match(r.text, /\nRunning: Project0 2\.0\.0 build, Project1 2\.1\.0 build, .*\n/);
  assert.match(r.text, /\nIdle: 40 projects\n/);
  // Step 4: need lines from the bottom, the last line names how many.
  const needs = Array.from({ length: 60 }, (_, i) => ({ id: `Q${i + 1}`, kind: 'form', text: `Question number ${i + 1}`, since: new Date(NOW.getTime() - (60 - i) * 60_000).toISOString() }));
  snap = { version: '1.7.0', home: { needs: [] }, projects: [view(1, { needs })] };
  r = statusText(snap, NOW);
  const lines = r.text.trimEnd().split('\n');
  assert.ok(fits(r.text), `${lines.length} lines, ${Buffer.byteLength(r.text)} bytes`);
  assert.equal(lines.length, 40);
  assert.equal(lines[0], 'Needs you: 60');
  assert.match(lines.at(-1), /^\.\.\. \d+ more items: jo status --json$/);
  const shown = lines.filter((l) => /- Q\d+ form/.test(l)).length;
  assert.equal(Number(lines.at(-1).match(/\d+/)[0]), 60 - shown, 'the count is what was cut');
  assert.ok(lines.some((l) => l.includes('- Q1 form')), 'the oldest stay, the newest go');
  // status.json is never cut: every need, and cut says how many lines the text lost
  const f = statusFields(snap, r.cut, NOW);
  assert.equal(f.needs, 60);
  assert.equal(f.projects[0].needs.length, 60);
  assert.ok(f.cut > 0);
});

test('N1, N3: needsOf kinds, one entry per agent, oldest first; restart due until the next start', () => {
  const s = newState({ major: 1 });
  s.questions.push({ id: 'Q1', text: 'Pick one', status: 'open', at: at(17, 0), agent: 'A2' });
  s.questions.push({ id: 'Q2', text: 'Done', status: 'answered', at: at(16, 0) });
  s.talks = [{ id: 'K1', agent: 'A2', topic: 'Same agent', status: 'open', asks_at: at(16, 30) }, { id: 'K2', agent: 'A3', topic: 'Try it', status: 'open', asks_at: at(16, 45) }];
  s.leadMessages = [{ id: 'RM1', status: 'waiting', text: 'y'.repeat(80), at: at(16, 50), toName: 'Beta' }, { id: 'RM2', status: 'sent', text: 'gone', at: at(16, 0) }];
  const r = makeRelease({ id: '1.0.0', title: 'First' });
  r.stage = 'achieved';
  r.ops = [{ id: 'O1', title: 'Restart orch to load 1.0.0', status: 'done', restart: true, at: at(17, 30) }, { id: 'O2', title: 'Not a restart', status: 'done', at: at(17, 31) }];
  s.releases.push(r);
  s.engine.started_at = at(15, 0); // this engine started before O1 was done: due
  const ns = needsOf(s);
  assert.deepEqual(ns.map((n) => [n.kind, n.id]), [['talk', 'A3'], ['rd', 'RM1'], ['form', 'Q1'], ['restart', 'O1']]);
  assert.equal(ns.find((n) => n.kind === 'rd').text.length, 60);
  s.engine.started_at = at(18, 0); // the next start: cleared, no command needed
  assert.ok(!needsOf(s).some((n) => n.kind === 'restart'));
  assert.equal(restartDue({ restart: true, status: 'done', at: at(17, 30) }, at(15, 0)), true);
  assert.equal(restartDue({ restart: true, status: 'pending', at: null }, at(15, 0)), false);
  // the restart flag is true or false (jo ops plan)
  const st = newState({ major: 1 });
  st.engine.paused = false;
  const rel = makeRelease({ id: '1.0.0', title: 'x' });
  rel.stage = 'tasking';
  rel.qaqcMode = { mode: 'normal', why: 'project default', risks: [], by: 'default', at: at(10, 0) };
  st.releases.push(rel);
  st.agents.push({ id: 'A9', role: 'task-manager', job: 'tasking', release: '1.0.0', status: 'running' });
  const tm = { kind: 'agent', id: 'A9', role: 'task-manager' };
  assert.throws(() => apply(st, 'ops.plan', { ops: [{ title: 'Restart', what: 'tell the owner', verify: 'the owner says so', restart: 'yes' }] }, tm), { message: 'operation 1: restart is true or false.' });
  apply(st, 'ops.plan', { ops: [{ title: 'Restart orch to load 1.0.0', what: 'tell the owner', verify: 'the owner says so', restart: true }] }, tm);
  assert.equal(rel.ops[0].restart, true);
});

test('projectView: states, Last lines, the release mode', () => {
  const s = newState({ major: 1 });
  s.setup = { done: true };
  const done = makeRelease({ id: '1.0.0', title: 'First' });
  done.stage = 'achieved';
  done.stages.achieved = { started_at: at(17, 20) };
  done.git = { ship: { shipped: true } };
  s.releases.push(done);
  let v = projectView({ id: 'alpha', name: 'Alpha', settings: {} }, s, { commit: true }, NOW);
  assert.equal(v.last.line, '1.0.0 shipped 17:20');
  assert.equal(projectView({ id: 'alpha', name: 'Alpha', settings: {} }, s, { ship: false }, NOW).last.line, '1.0.0 achieved 17:20');
  assert.equal(v.state, 'paused'); // a new state is paused
  s.engine.paused = false;
  const open = makeRelease({ id: '1.1.0', title: 'Second' });
  open.stage = 'build';
  s.releases.push(open);
  v = projectView({ id: 'alpha', name: 'Alpha', settings: { qaqcMode: 'normal' } }, s, {}, NOW);
  assert.equal(v.state, 'running');
  assert.equal(v.release.mode, 'full', 'a release past planning with no stored mode reads Full');
  assert.equal(projectView({ id: 'alpha', name: 'Alpha', settings: {} }, null).state, 'off');
  s.setup = { done: false };
  s.releases.pop();
  assert.equal(projectView({ id: 'alpha', name: 'Alpha', settings: {} }, s, {}, NOW).state, 'setup');
});

test('S1: the writer writes whole files at 0600, even over a 0644 one, and never rewrites an unchanged status', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-status-w-'));
  fs.writeFileSync(path.join(home, 'status.md'), 'old\n', { mode: 0o644 });
  fs.chmodSync(path.join(home, 'status.md'), 0o644);
  let n = 0;
  const snap = () => ({ home: { needs: [] }, projects: [{ id: 'a', name: 'Alpha', state: 'idle', mode: 'normal', release: null, last: null, waitResume: 0, needs: Array.from({ length: n }, (_, i) => ({ id: `Q${i + 1}`, kind: 'form', text: `q ${i} ${'x'.repeat(i % 50)}`, since: null })) }] });
  const w = createStatusWriter({ home, version: '1.7.0', snapshot: snap, everyMs: 3_600_000 });
  try {
    assert.equal(w.writeNow(), true);
    for (const f of [w.files.md, w.files.js]) assert.equal(fs.statSync(f).mode & 0o777, 0o600, f);
    assert.match(fs.readFileSync(w.files.md, 'utf8'), /^Needs you: 0\n/);
    assert.equal(w.writeNow(), false, 'unchanged: not rewritten');
    fs.chmodSync(w.files.md, 0o644);
    assert.equal(w.writeNow(), true, 'a wrong mode is written again');
    assert.equal(fs.statSync(w.files.md).mode & 0o777, 0o600);
    // A reader polling every 10 ms never sees part of a file while the writer changes it 300 times.
    let reads = 0;
    let bad = null;
    let stop = false;
    const poll = (async () => {
      while (!stop) {
        const t = fs.readFileSync(w.files.md, 'utf8');
        const j = fs.readFileSync(w.files.js, 'utf8');
        reads += 1;
        if (!/^Needs you: \d+\n/.test(t) || !t.endsWith('\n')) bad = t;
        try { JSON.parse(j); } catch { bad = j; }
        const k = Number(t.match(/^Needs you: (\d+)/)?.[1]);
        if (Number.isFinite(k) && (t.match(/- Q\d+ form/g) ?? []).length !== Math.min(k, 36) && !/more items/.test(t)) bad = t;
        await sleep(10);
      }
    })();
    for (let i = 0; i < 300; i++) { n = i % 30; w.writeNow(); if (i % 10 === 0) await sleep(5); }
    stop = true;
    await poll;
    assert.equal(bad, null, 'a reader saw part of a file');
    assert.ok(reads > 3, `${reads} reads`);
    assert.deepEqual(fs.readdirSync(home).filter((f) => f.endsWith('.tmp')), [], 'no temp file left');
  } finally { w.stop(); fs.rmSync(home, { recursive: true, force: true }); }
});

// ── the engine layer ──
const freePort = async () => { for (;;) { const p = await new Promise((ok, bad) => { const s = net.createServer(); s.on('error', bad); s.listen(0, '0.0.0.0', () => { const { port } = s.address(); s.close(() => ok(port)); }); }); if (p >= 50_000) return p; } };
const fetch = (url) => new Promise((ok, bad) => {
  const r = http.request(url, { agent: false }, (res) => { const parts = []; res.on('data', (d) => parts.push(d)); res.on('end', () => ok({ status: res.statusCode, headers: res.headers, text: Buffer.concat(parts).toString('utf8') })); res.on('error', bad); });
  r.on('error', bad);
  r.end();
});
const JO_VARS = ['JO_TOKEN', 'JO_AGENT', 'JO_STATE_DIR', 'JO_REPO', 'JO_PROJECT', 'JO_MEMORY_DIR', 'JO_FLAG', 'JO_MAIN', 'JO_URL', 'JO_HOME_URL', 'JO_RND', 'JO_SETUP'];
const cleanEnv = (extra = {}) => { const e = { ...process.env }; for (const k of JO_VARS) delete e[k]; return { ...e, ...extra }; };
async function engineOn(home) {
  for (let i = 0; i < 6; i++) {
    const port = await freePort();
    const eng = spawn(process.execPath, [path.join(HERE, '../lib/engine.mjs')], { env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_HTTPS_PORT: '0', JO_CLAUDE_BIN: path.join(HERE, 'brain.mjs'), JO_TICK_MS: '300', JO_BELL_CMD: '' }), stdio: 'ignore' });
    let gone = false;
    const done = new Promise((r) => eng.on('exit', () => { gone = true; r(); }));
    const end = Date.now() + 60_000;
    while (!gone && Date.now() < end) {
      try { if (JSON.parse((await fetch(`http://127.0.0.1:${port}/api/state`)).text).state.engine.pid === eng.pid) return { eng, port, done }; } catch {}
      await sleep(150);
    }
    eng.kill('SIGTERM');
    await done;
  }
  throw new Error('the scratch engine did not start');
}

test('S1, S5-S7: the engine writes the status within 10 s; jo status up, down and with no file', { timeout: 300_000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-status-e-'));
  const home = path.join(dir, 'home');
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(repo);
  spawnSync('git', ['init', '-q', repo]);
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ owner: 'Owner', demo: false }, null, 2) + '\n');
  const joAt = (port, env = {}, ...args) => spawnSync(process.execPath, [path.join(HERE, '../bin/jo.mjs'), ...args], { env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), ...env }), encoding: 'utf8', timeout: 30_000 });
  // No engine has run: no file.
  const none = joAt(await freePort(), {}, 'status');
  assert.equal(none.status, 1);
  assert.equal(none.stdout.trim(), 'orch is not running and has written no status yet.');
  const noneJson = joAt(await freePort(), {}, 'status', '--json');
  assert.equal(noneJson.status, 1);
  assert.deepEqual(JSON.parse(noneJson.stdout), { engine: { running: false }, written: null });

  createProject(home, { id: 'alpha', name: 'Alpha', repo });
  const st = openStore(path.join(home, 'projects', 'alpha', 'state'));
  st.state.setup = { done: true };
  st.state.agents.push({ id: 'A1', role: 'product-owner', job: 'intake', status: 'running', token: 'tok-po-secret-1', runs: 1 });
  st.state.questions.push({ id: 'Q1', agent: 'A1', from: 'product-owner', text: 'Pick a colour', status: 'open', at: new Date().toISOString(), form: [{ id: 'c', q: 'Colour?', options: ['Blue', 'Red'] }] });
  st.save();
  const t0 = Date.now();
  const { eng, port, done } = await engineOn(home);
  const md = path.join(home, 'status.md');
  const until = async (what, fn, ms = 10_000) => {
    const start = Date.now();
    while (Date.now() - start < ms) { try { if (fn(fs.readFileSync(md, 'utf8'))) { t.diagnostic(`${what}: ${Date.now() - start} ms (a measurement; the gate is 10 s)`); return; } } catch {} await sleep(50); }
    throw new Error(`status.md did not show ${what} within ${ms / 1000} s:\n${fs.existsSync(md) ? fs.readFileSync(md, 'utf8') : '(no file)'}`);
  };
  try {
    await until('the start', (s) => /^Needs you: 1\n/.test(s) && s.includes('  - Q1 form: Pick a colour'));
    t.diagnostic(`first status ${Date.now() - t0} ms after spawn`);
    assert.equal(fs.statSync(md).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.join(home, 'status.json')).mode & 0o777, 0o600);
    // jo status, engine up
    const up = joAt(port, {}, 'status');
    assert.equal(up.status, 0, up.stderr);
    const [first, ...rest] = up.stdout.split('\n');
    assert.match(first, new RegExp(`^orch \\d+\\.\\d+\\.\\d+ running · pid ${eng.pid} · up (\\d+ min|\\d+ h( \\d+ min)?)$`));
    assert.match(rest.join('\n'), /^Needs you: 1\n/);
    const js = JSON.parse(joAt(port, {}, 'status', '--json').stdout);
    assert.equal(js.engine.running, true);
    assert.equal(js.engine.pid, eng.pid);
    assert.equal(js.needs, 1);
    assert.deepEqual(js.projects[0].needs.map((n) => [n.id, n.kind, n.text]), [['Q1', 'form', 'Pick a colour']]);
    // S7: the route, its headers, 404 on a project address, and nothing secret in either file
    const r = await fetch(`http://127.0.0.1:${port}/api/status`);
    assert.equal(r.status, 200);
    assert.equal(r.headers['x-orch-pid'], String(eng.pid));
    assert.ok(r.headers['x-orch-version'] && r.headers['x-orch-started-at']);
    assert.match(r.text, /^Needs you: 1\n/);
    assert.equal((await fetch(`http://127.0.0.1:${port}/p/alpha/api/status`)).status, 404);
    for (const f of ['status.md', 'status.json']) {
      const text = fs.readFileSync(path.join(home, f), 'utf8');
      for (const bad of ['tok-po-secret-1', home, repo, dir, os.homedir(), '127.0.0.1']) assert.ok(!text.includes(bad), `${f} holds ${bad}`);
    }
    // --detail keeps the old output
    const detail = joAt(port, { JO_URL: `http://127.0.0.1:${port}/p/alpha` }, 'status', '--detail');
    assert.equal(detail.status, 0, detail.stderr);
    assert.doesNotMatch(detail.stdout, /^Needs you/m);
    // The owner answers the form: gone within 10 s.
    const ans = joAt(port, { JO_URL: `http://127.0.0.1:${port}/p/alpha` }, 'answer', 'Q1', '--json', JSON.stringify({ c: 'Blue' }));
    assert.equal(ans.status, 0, ans.stderr);
    await until('the answer', (s) => /^Needs you: 0\n/.test(s));
    // A release starts (the product owner) and is taken into planning (the owner): a block with the release.
    const po = joAt(port, { JO_URL: `http://127.0.0.1:${port}/p/alpha`, JO_TOKEN: 'tok-po-secret-1', JO_AGENT: 'A1' }, 'release', 'start', '--title', 'Core', '--goal', 'boots');
    assert.equal(po.status, 0, po.stderr);
    const stage = (to) => { const x = joAt(port, { JO_URL: `http://127.0.0.1:${port}/p/alpha` }, 'release', 'stage', '1.0.0', to); assert.equal(x.status, 0, x.stderr + x.stdout); };
    stage('planning');
    await until('the release started', (s) => /\nAlpha · paused · 1\.0\.0 planning( · \d+ agents? waits? to resume)? · Normal\n/.test(s));
    stage('achieved');
    await until('the release ended', (s) => /\nIdle: Alpha \(1\.0\.0 (achieved|shipped) [0-9:]+\)\n/.test(s));
  } finally {
    eng.kill('SIGTERM');
    await done;
  }
  // Engine down: the last file, with its time.
  const down = joAt(port, {}, 'status');
  assert.equal(down.status, 0, down.stderr);
  const lines = down.stdout.split('\n');
  assert.match(lines[0], /^orch is not running · status written \d\d:\d\d on \d{1,2} [A-Z][a-z]{2} \((\d+ min|\d+ h( \d+ min)?) ago\)$/);
  assert.equal(lines.slice(1).join('\n'), fs.readFileSync(md, 'utf8'));
  const downJson = JSON.parse(joAt(port, {}, 'status', '--json').stdout);
  assert.deepEqual(downJson.engine, { running: false });
  assert.ok(downJson.written);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('S5: an engine before 1.7.0 (no status route): the old output, then the restart line', { timeout: 60_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-status-old-'));
  // A stand-in old engine: /api/status is unknown (404), the project list answers as before.
  const srv = http.createServer((req, res) => {
    if (req.url.startsWith('/api/status')) { res.writeHead(404, { 'content-type': 'application/json' }); return res.end('{"error":"not found"}'); }
    if (req.url === '/api/cmd') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: true, result: [] })); }
    res.writeHead(404); res.end();
  });
  const port = await freePort();
  await new Promise((ok) => srv.listen(port, '127.0.0.1', ok));
  try {
    const r = await new Promise((ok) => {
      const c = spawn(process.execPath, [path.join(HERE, '../bin/jo.mjs'), 'status'], { env: cleanEnv({ ORCH_HOME: path.join(dir, 'home'), JO_PORT: String(port) }) });
      let out = '';
      c.stdout.on('data', (d) => { out += d; });
      c.on('exit', (code) => ok({ code, out }));
    });
    assert.equal(r.code, 0);
    assert.deepEqual(r.out.trim().split('\n'), ['No projects yet: jo project create --name "X" --repo /path/to/repo', 'Restart orch to get the status file.']);
  } finally { srv.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

// 1.7.1 S2 (F192): status.md lists each group in home order, starred first, as the switcher, whatever order an API
// project.order stored. Three idle projects; Pi is starred, then project.order puts it last: Pi still leads its group.
test('S2: status.md follows home order (starred first) after an API project.order', { timeout: 120_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-status-s2-'));
  const home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ owner: 'Owner', demo: false }, null, 2) + '\n');
  for (const [id, name] of [['theta', 'Theta'], ['mu', 'Mu'], ['pi', 'Pi']]) {
    const repo = path.join(dir, id);
    fs.mkdirSync(repo);
    spawnSync('git', ['init', '-q', repo]);
    createProject(home, { id, name, repo });
    const st = openStore(path.join(home, 'projects', id, 'state'));
    st.state.setup = { done: true };
    st.save();
  }
  const post = (port, body) => new Promise((ok, bad) => {
    const r = http.request(`http://127.0.0.1:${port}/api/cmd`, { method: 'POST', agent: false, headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}` } }, (res) => { const parts = []; res.on('data', (d) => parts.push(d)); res.on('end', () => ok({ status: res.statusCode, text: Buffer.concat(parts).toString('utf8') })); });
    r.on('error', bad);
    r.end(JSON.stringify(body));
  });
  const { eng, port, done } = await engineOn(home);
  const md = path.join(home, 'status.md');
  const idle = async (want) => {
    const end = Date.now() + 10_000;
    let s = '';
    while (Date.now() < end) { try { s = fs.readFileSync(md, 'utf8'); const m = s.match(/\nIdle: (.*)\n?/); if (m && m[1].split(', ').map((x) => x.split(' (')[0]).join(',') === want) return; } catch {} await sleep(50); }
    throw new Error(`status.md Idle line is not ${want} within 10 s:\n${s}`);
  };
  try {
    await idle('Theta,Mu,Pi');
    let r = await post(port, { name: 'project.update', args: { id: 'pi', starred: true } });
    assert.equal(r.status, 200, r.text);
    r = await post(port, { name: 'project.order', args: { ids: ['theta', 'mu', 'pi'] } });
    assert.equal(r.status, 200, r.text);
    const order = JSON.parse((await fetch(`http://127.0.0.1:${port}/api/state`)).text).projects.map((p) => [p.id, p.order, p.starred]);
    assert.deepEqual(order.find((x) => x[0] === 'pi'), ['pi', 2, true], 'stored last, starred');
    await idle('Pi,Theta,Mu');
  } finally {
    eng.kill('SIGTERM');
    await done;
  }
  fs.rmSync(dir, { recursive: true, force: true });
});
