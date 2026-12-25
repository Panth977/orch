// 1.2.7 setup gate through a scratch engine: chat.send, jo chat, the API and R&D approve refused while setup is open,
// decide() starts no intake, the migration, jo setup reopen, the major rule, the jo start note, one intake at a time
// (G1-G6, S1-S5, I1, M1, J1). One engine on its own ORCH_HOME and ports, the stand-in test/fake-claude.mjs, never the
// real claude; every call goes through jo or HTTP with real tokens: the owner tokenless from this machine (the page's
// Origin on POSTs), the Setup Agent's and an R&D thread's tokens, on /p/<id>/api/cmd and, for a token, /api/cmd.
// Projects (placeholders):
//   proja Alpha    fresh (no setup record): G1, G2, G4, J1; its R&D thread R1 writes to Beta (G5)
//   projb Beta     fresh: the R&D message waits until its setup is done (G5)
//   projg Gamma    no setup record, an owner feature and an R&D bug stored new, running: G3, then G6
//   proji Iota     set up, no release: I1 (one intake at a time), J1 on a set-up project
//   projs1a..d     the four F151 states with a setup record (S1); projold1, projold2 old projects with no record (S1, S2)
//   projm Mu       major 0, 0.14.3 achieved and 0.14.4 planned, setup not finished, its Setup Agent: M1
//   projn Nu       fresh, no release, its Setup Agent: any major (M1)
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
import { markOff } from '../lib/runner.mjs';

// The owner's tokenless R&D approve (G5) is refused by an engine that runs with the agent mark off (1.3.0 G1g): G5 alone
// is skipped then, every other row still runs.
const MARK_OFF = markOff() && `this test runs at nice ${os.getPriority()}: its engine has the agent mark off (G1g) and refuses the owner's tokenless approvals; run it at normal priority`;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const JO_VARS = ['JO_TOKEN', 'JO_AGENT', 'JO_STATE_DIR', 'JO_REPO', 'JO_PROJECT', 'JO_MEMORY_DIR', 'JO_FLAG', 'JO_MAIN', 'JO_URL', 'JO_HOME_URL', 'JO_RND', 'JO_SETUP'];
const cleanEnv = (extra = {}) => { const e = { ...process.env }; for (const k of JO_VARS) delete e[k]; return { ...e, ...extra }; };

// The exact texts of the 1.2.7 release document (R1-R5), typed here, never read from the code.
const R1 = "Setup isn't done yet. Finish it in the Setup thread, then send this again.";
const R2 = (name) => `Setup isn't done yet in ${name}. Approve this again once it is.`;
const R3 = 'Major 1 does not match planned release 0.14.4. Use --major 0.';
const R4 = "Setup isn't done yet: the Setup Agent runs first, the lead takes features once it is done.";
const R5 = (id) => `setup migration: project ${id} marked set up (it had releases or a roadmap)`;
const ONLY_OWNER_DECIDES = 'Only the owner can decide an R&D message, on the page.';

// A new connection per request: spawnSync (jo) blocks this process, and a kept-alive socket the engine closed
// meanwhile would answer ECONNRESET (1.3.1 F132).
const fetch = (url, { method = 'GET', headers = {}, body } = {}) => new Promise((ok, bad) => {
  const r = http.request(url, { method, headers, agent: false }, (res) => {
    const parts = [];
    res.on('data', (d) => parts.push(d));
    res.on('end', () => { const text = Buffer.concat(parts).toString('utf8'); ok({ ok: res.statusCode < 300, status: res.statusCode, json: async () => JSON.parse(text) }); });
    res.on('error', bad);
  });
  r.on('error', bad);
  r.end(body);
});
// A port the system gives on 0.0.0.0 (like the engine), only >= 50000, where no test file picks a fixed range.
const freePort = async () => { for (;;) { const p = await new Promise((ok, bad) => { const s = net.createServer(); s.on('error', bad); s.listen(0, '0.0.0.0', () => { const { port } = s.address(); s.close(() => ok(port)); }); }); if (p >= 50_000) return p; } };

function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-setup-gate-'));
  const home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ owner: 'Owner', demo: false }, null, 2) + '\n');
  const repo = (id) => { const r = path.join(dir, 'repos', id); fs.mkdirSync(r, { recursive: true }); return r; };
  const now = new Date().toISOString();
  const rel = (id, stage, extra = {}) => {
    const r = { ...makeRelease({ id, title: `Release ${id}`, ...extra }), stage };
    r.stages[stage] = { started_at: now, ended_at: null };
    if (stage === 'achieved') Object.assign(r, { story: { video: 'story.html', text: 'done', at: now }, next_asked: true }); // no story or next job
    return r;
  };
  const session = (id, title, token, extra = {}) => ({ id, title, token, created_at: now, updated_at: now, session_id: `00000000-0000-4000-8000-00000000000${id.slice(1)}`, started: false, status: 'idle', pid: null, log: null, run_started_at: null, runs: 0, cost_usd: 0, activity: null, stop: false, messages: [], ...extra });
  const seed = (id, name, fn, settings) => {
    createProject(home, { id, name, repo: repo(id), ...(settings ? { settings } : {}) });
    const st = openStore(path.join(home, 'projects', id, 'state'));
    fn?.(st.state);
    st.save();
  };
  seed('proja', 'Alpha', (s) => { s.rnd.sessions.push(session('R1', 'Check the numbers', 'tok-rnd')); s.rnd.seq.session = 1; });
  seed('projb', 'Beta');
  seed('projg', 'Gamma', (s) => {
    s.engine.paused = false; // the engine ticks it from the start: nothing may start while setup is open (G3)
    s.chat.push({ id: 'C1', at: now, from: 'owner', kind: 'feature', text: 'Build me the product', attachments: [], status: 'new' },
      { id: 'C2', at: now, from: 'rnd', kind: 'bug', text: 'The splash is wrong', attachments: [], status: 'new', via: { project: 'proja', name: 'Alpha', thread: 'R1', title: 'Check', id: 'RM9', edited: false } });
    s.seq.chat = 2;
  });
  seed('proji', 'Iota', (s) => { s.setup = { done: true, at: now, by: 'owner', summary: null }; });
  seed('projs1a', 'S1 roadmap', (s) => { s.setup = { done: false }; s.roadmap = { n: 3, set_at: now, note: null }; });
  seed('projs1b', 'S1 release', (s) => { s.setup = { done: false }; s.releases.push(rel('1.0.0', 'achieved')); });
  seed('projs1c', 'S1 reopened', (s) => { s.setup = { done: false, at: now, by: 'owner', summary: null, reopened_at: now }; s.releases.push(rel('1.0.0', 'achieved')); });
  seed('projs1d', 'S1 set up', (s) => { s.setup = { done: true, at: now, by: 'owner', summary: null }; });
  seed('projold1', 'Old release', (s) => { s.major = 2; s.releases.push(rel('2.0.0', 'achieved')); }, { major: 2 });
  seed('projold2', 'Old roadmap', (s) => { s.roadmap = { n: 2, set_at: now, note: null }; });
  seed('projm', 'Mu', (s) => {
    s.major = 0;
    s.setup = { done: false };
    s.releases.push(rel('0.14.3', 'achieved'), rel('0.14.4', 'planning', { kind: 'patch', parent: '0.14.3' }));
    s.rnd.sessions.push(session('R1', 'Setup', 'tok-msetup', { role: 'setup' }));
    s.rnd.seq.session = 1;
  }, { major: 0 });
  seed('projn', 'Nu', (s) => { s.rnd.sessions.push(session('R1', 'Setup', 'tok-nsetup', { role: 'setup' })); s.rnd.seq.session = 1; });
  fs.mkdirSync(path.join(dir, 'repos', 'proja-rnd', 'R1'), { recursive: true });
  // The stand-in: proji's and projg's first intake set a roadmap and ask for a release before they end (I1, G6);
  // every other session waits until the test ends (it exits with its engine).
  const plan = path.join(dir, 'plan.json');
  const intake = [['roadmap', 'set', '--n', '1'], ['release', 'start', '--title', 'First', '--goal', 'g']];
  fs.writeFileSync(plan, JSON.stringify({ i: 0, calls: [], steps: Array(200).fill('hang'), by: { 'proji-A1': [{ do: 'live', ms: 20_000, jo: intake }], 'projg-A1': [{ do: 'done', jo: intake }] } }));
  return { dir, home, plan, clone: path.join(dir, 'repos', 'proja-rnd', 'R1') };
}

function engine(home, port, plan) {
  const env = cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_HTTPS_PORT: '0', JO_CLAUDE_BIN: path.join(HERE, 'fake-claude.mjs'), JO_TICK_MS: '300', JO_BELL_CMD: '', FAKE_PLAN: plan });
  const p = spawn(process.execPath, [path.join(HERE, '../lib/engine.mjs')], { env, stdio: 'ignore' });
  p.done = new Promise((r) => p.on('exit', r));
  return p;
}
/** An engine on home, on a new system port; ready when its state names its pid (else again on another port). */
async function engineOn(home, plan) {
  for (let i = 0; i < 6; i++) {
    const p = await freePort();
    const eng = engine(home, p, plan);
    let gone = false;
    eng.done.then(() => { gone = true; });
    const end = Date.now() + 60_000;
    while (!gone && Date.now() < end) {
      try { if ((await (await fetch(`http://127.0.0.1:${p}/p/proja/api/state`)).json()).state.engine.pid === eng.pid) return { eng, port: p }; } catch {}
      await sleep(150);
    }
    eng.kill('SIGTERM');
    await eng.done;
  }
  throw new Error('the scratch engine did not start');
}
// The stand-ins whose plan is this run's: none may outlive the engine (1.3.1 T7).
function standIns(plan) {
  const ps = spawnSync('ps', ['-E', '-axo', 'pid=,ppid=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return ps.stdout.split('\n').filter((l) => l.includes('test/fake-claude.mjs') && l.includes(`FAKE_PLAN=${plan}`)).map((l) => Number(l.trim().split(/\s+/)[0]));
}

test('1.2.7 setup gate: G1-G6, S1-S5, I1, M1, J1 on a scratch engine', { timeout: 420_000 }, async (t) => {
  const { dir, home, plan, clone } = scratch();
  let port, ROOT, eng;
  const on = (x) => { ({ eng, port } = x); ROOT = `http://127.0.0.1:${port}`; };
  const P = (id) => `${ROOT}/p/${id}`;
  const until = async (what, fn, ms = 60_000) => { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch {} await sleep(150); } throw new Error(`timed out: ${what}`); };
  const payload = async (id) => (await fetch(`${P(id)}/api/state`)).json();
  const state = async (id) => (await payload(id)).state;
  const homeCard = async (id) => (await (await fetch(`${ROOT}/api/state`)).json()).projects.find((p) => p.id === id);
  const jo = (args, { id = 'proja', token, cwd = dir } = {}) => spawnSync(process.execPath, [path.join(HERE, '../bin/jo.mjs'), ...args], { env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_URL: P(id), ...(token ? { JO_TOKEN: token } : {}) }), encoding: 'utf8', timeout: 30_000, cwd });
  const refusals = () => { try { return fs.readFileSync(path.join(home, 'engine.log'), 'utf8').split('\n').filter((l) => / refused: tokenless sender is /.test(l)); } catch { return []; } };
  // A POST as the page sends it (its own Origin), or with a token; the owner's tokenless R&D decision is sent again
  // only when the engine's 1 s sender lookup ran out on a loaded machine (as test/lead-message.test.mjs).
  // The owner's R&D decision is sent by a detached process (a session and group of its own, as a terminal shell): a
  // test started in the background of a shell that ended sits under a gone leader, which reads as an agent (1.3.1 T6).
  const ownerPost = (url, headers, body) => new Promise((ok, bad) => {
    const js = 'const h=require("http");const r=h.request(process.argv[1],{method:"POST",headers:JSON.parse(process.argv[2]),agent:false},(s)=>{let d="";s.on("data",(c)=>d+=c);s.on("end",()=>{process.stdout.write(JSON.stringify({status:s.statusCode,text:d}))})});r.on("error",(e)=>{process.stdout.write(JSON.stringify({error:e.message}))});r.end(process.argv[3]);';
    const c = spawn(process.execPath, ['-e', js, url, JSON.stringify(headers), body], { detached: true, stdio: ['ignore', 'pipe', 'ignore'], env: { PATH: process.env.PATH } });
    let out = '';
    c.stdout.on('data', (d) => { out += d; });
    c.on('exit', () => { try { const j = JSON.parse(out); if (j.error) bad(new Error(j.error)); else ok({ status: j.status, json: async () => JSON.parse(j.text) }); } catch (e) { bad(e); } });
  });
  const cmd = async (base, name, args, { token, cid } = {}) => {
    const headers = { 'content-type': 'application/json', origin: ROOT, ...(token ? { authorization: `Bearer ${token}` } : {}) };
    const end = Date.now() + 240_000; // a time budget, not a count: 21 tries in a row ran out under load (1.3.1 T6)
    for (;;) {
      const before = refusals().length;
      const body = JSON.stringify({ name, args, ...(cid ? { cid } : {}) });
      const r = /^lead\./.test(name) && !token ? await ownerPost(`${base}/api/cmd`, headers, body) : await fetch(`${base}/api/cmd`, { method: 'POST', headers, body });
      const got = { status: r.status, body: await r.json() };
      if (token || got.body?.error !== ONLY_OWNER_DECIDES || Date.now() > end) return got;
      await until('its refusal line', () => refusals().length > before, 10_000);
      if (!refusals().at(-1).endsWith('tokenless sender is not known within 1 s')) return got;
      await sleep(2000);
    }
  };
  const r5Lines = () => fs.readFileSync(path.join(home, 'engine.log'), 'utf8').split('\n').filter((l) => l.includes('setup migration: '));
  const refusedJo = (what, r, text) => { assert.equal(r.status, 1, `${what}: ${r.stdout}${r.stderr}`); assert.equal(r.stderr, `${text}\n`, what); };
  const refusedApi = (what, r, text) => { assert.equal(r.status, 400, `${what}: ${JSON.stringify(r.body)}`); assert.equal(r.body.error, text, what); };
  const poIntakes = (s) => s.agents.filter((a) => a.role === 'product-owner' && a.job === 'intake' && ['running', 'queued', 'resume', 'waiting'].includes(a.status));

  on(await engineOn(home, plan));
  try {
    await t.test('S2: the load marks the two old projects set up, majors unchanged, one log line each; the fresh one stays open', async () => {
      for (const [id, major] of [['projold1', 2], ['projold2', 1]]) {
        const s = await state(id);
        assert.equal(s.setup?.done, true, id);
        assert.equal(s.setup.major, undefined, `${id}: the migration sets no major`);
        assert.equal(s.major, major, `${id}: major unchanged`);
      }
      assert.equal((await state('proja')).setup ?? null, null, 'proja (fresh) is left alone');
      assert.deepEqual((await state('projm')).setup, { done: false }, 'a project with a setup record is never changed');
      const lines = await until('2 migration lines', () => { const l = r5Lines(); return l.length >= 2 && l; });
      assert.deepEqual(lines.map((l) => l.replace(/^.*?setup migration: /, 'setup migration: ')).sort(), [R5('projold1'), R5('projold2')]);
    });

    await t.test('S3: a restart migrates nothing again: no change, no new line, no copy, no marker field', async () => {
      const ids = ['proja', 'projold1', 'projold2', 'projm', 'projs1d'];
      const snap = () => Object.fromEntries(ids.map((id) => { const f = path.join(home, 'projects', id, 'state'); const s = JSON.parse(fs.readFileSync(path.join(f, 'state.json'), 'utf8')); return [id, { setup: s.setup ?? null, major: s.major, keys: Object.keys(s).sort(), files: fs.readdirSync(f).filter((x) => !x.endsWith('.tmp')).sort() }]; }));
      eng.kill('SIGTERM');
      await eng.done;
      const before = snap();
      const lines = r5Lines().length;
      on(await engineOn(home, plan));
      await until('every project loaded', async () => (await fetch(`${P('projs1d')}/api/state`)).ok);
      assert.deepEqual(snap(), before);
      assert.equal(r5Lines().length, lines, 'no new migration line');
    });

    await t.test('S1: summary, payload and chat.send agree in the four F151 states and on the two old projects', async () => {
      const want = { projs1a: true, projs1b: true, projs1c: true, projs1d: false, projold1: false, projold2: false };
      for (const [id, open] of Object.entries(want)) {
        assert.equal((await homeCard(id)).setup, open, `${id}: home summary setup`);
        assert.equal((await payload(id)).setupOpen, open, `${id}: payload setupOpen`);
        const r = await cmd(P(id), 'chat.send', { text: 'Build me the product', kind: 'feature' });
        if (open) refusedApi(id, r, R1);
        else assert.equal(r.status, 200, `${id}: ${JSON.stringify(r.body)}`);
        assert.equal((await state(id)).chat.filter((m) => m.from === 'owner').length, open ? 0 : 1, `${id}: stored only when closed`);
      }
    });

    await t.test('S5: the project payload carries setupOpen from state.setup.done', async () => {
      const a = await payload('proja');
      assert.equal(a.setupOpen, true);
      assert.equal((await payload('proji')).setupOpen, false);
      assert.equal('setupOpen' in (await (await fetch(`${ROOT}/api/state`)).json()), false, 'home has no setup');
    });

    await t.test('J1: jo start on a fresh project prints the note on its own line; the API result has it; a set-up project has none', async () => {
      let r = jo(['start']);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout, `{\n  "paused": false\n}\n${R4}\n`);
      r = await cmd(P('proja'), 'engine.start', {});
      assert.deepEqual(r, { status: 200, body: { ok: true, result: { paused: false, note: R4 } } });
      r = jo(['start'], { id: 'proji' });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout, '{\n  "paused": false\n}\n');
      r = await cmd(P('proji'), 'engine.start', {});
      assert.deepEqual(r.body.result, { paused: false });
    });

    await t.test('G1: jo chat feature and bug on fresh proja exit 1 with the refusal; nothing stored, no agent', async () => {
      refusedJo('feature', jo(['chat', 'Build me the product']), R1);
      refusedJo('bug', jo(['chat', 'The splash is wrong', '--kind', 'bug']), R1);
      const s = await state('proja');
      assert.equal(s.chat.length, 0, '0 chat items');
      assert.equal(s.agents.length, 0, '0 agents');
    });

    await t.test('G2: POST /p/proja/api/cmd chat.send feature and bug: 400 with the refusal, nothing stored', async () => {
      for (const kind of ['feature', 'bug']) refusedApi(kind, await cmd(P('proja'), 'chat.send', { text: 'Build me the product', kind }), R1);
      assert.equal((await state('proja')).chat.length, 0);
    });

    await t.test('G4 (engine half): the outbox item chat.send with its cid is refused 400, also when sent again', async () => {
      for (let i = 0; i < 2; i++) refusedApi(`try ${i + 1}`, await cmd(P('proja'), 'chat.send', { text: 'Build me the product', kind: 'feature' }, { cid: 'ob-g4-1' }), R1);
      const s = await state('proja');
      assert.equal(s.chat.length, 0, '0 chat items');
      assert.equal(s.agents.length, 0, 'no intake');
    });

    await t.test('G3: setup open and two stored items (owner feature, R&D bug): 10 ticks start no product-owner job, both stay new', async () => {
      const beat = async () => (await state('projg')).engine.heartbeat_at;
      let seen = await beat();
      for (let i = 0; i < 10; i++) seen = await until(`tick ${i + 1}`, async () => { const h = await beat(); return h !== seen && h; });
      const s = await state('projg');
      assert.equal(s.engine.paused, false, 'the engine runs it');
      assert.deepEqual(s.agents.filter((a) => a.role === 'product-owner'), []);
      assert.deepEqual(s.chat.filter((m) => m.status).map((m) => [m.id, m.kind, m.status]), [['C1', 'feature', 'new'], ['C2', 'bug', 'new']]);
    });

    await t.test('G6: after jo setup done --major 1 the stored feature starts one intake, the bug before any release becomes product input and is routed next', async () => {
      const r = jo(['setup', 'done', '--major', '1', '--summary', 'set up'], { id: 'projg' });
      assert.equal(r.status, 0, r.stderr);
      const a1 = await until('C1 intake', async () => (await state('projg')).agents.find((a) => a.chat === 'C1'));
      assert.equal(a1.job, 'intake');
      let s = await state('projg');
      assert.equal(s.chat.find((m) => m.id === 'C2').kind, 'feature', 'the bug before any release is product input');
      assert.ok(s.chat.some((m) => m.from === 'lead' && /Nothing is released yet/.test(m.text)));
      s = await until('C2 routed once A1 ended', async () => { const x = await state('projg'); return x.agents.some((a) => a.chat === 'C2') && x; });
      assert.equal(s.agents.find((a) => a.id === a1.id).status, 'done', 'C2 after A1 ended');
      assert.equal(s.agents.filter((a) => a.job === 'intake').length, 1, 'one intake');
    });

    await t.test('I1: setup done, no release: a feature then a bug 1.5 s later; never 2 intakes running; the bug is routed after A1 ends', async () => {
      assert.equal(jo(['chat', 'Build me the product'], { id: 'proji' }).status, 0);
      await sleep(1500);
      assert.equal(jo(['chat', 'The splash is wrong', '--kind', 'bug'], { id: 'proji' }).status, 0);
      let max = 0;
      let last;
      const end = Date.now() + 90_000; // a limit: A1 runs 20 s
      for (;;) {
        last = await state('proji');
        max = Math.max(max, poIntakes(last).length);
        if (last.agents.some((a) => a.chat === 'C2') || Date.now() > end) break;
        await sleep(1000);
      }
      assert.equal(max, 1, 'never 2 product-owner intakes at once');
      const c2 = last.agents.find((a) => a.chat === 'C2');
      assert.ok(c2, 'C2 routed');
      const a1 = last.agents.find((a) => a.chat === 'C1');
      assert.equal(a1.job, 'intake');
      assert.equal(a1.status, 'done', 'C2 only after A1 ended');
    });

    await t.test('G5: an R&D message to Beta waits; Approve is refused while Beta is not set up; after setup done it delivers once', { skip: MARK_OFF }, async () => {
      let r = jo(['lead-message', '--to', 'projb', '--kind', 'feature', 'Check the numbers against the tests.'], { token: 'tok-rnd', cwd: clone });
      assert.equal(r.status, 0, r.stderr);
      const id = JSON.parse(r.stdout).id;
      r = await cmd(P('proja'), 'lead.approve', { id });
      refusedApi(`approve (${refusals().join(' | ')})`, r, R2('Beta'));
      const rm = (await state('proja')).leadMessages.find((m) => m.id === id);
      assert.equal(rm.status, 'waiting', 'the card stays waiting');
      assert.equal((await state('projb')).chat.length, 0);
      assert.equal(jo(['setup', 'done', '--major', '1', '--summary', 'set up'], { id: 'projb' }).status, 0);
      r = await cmd(P('proja'), 'lead.approve', { id });
      assert.equal(r.status, 200, `${JSON.stringify(r.body)} ${refusals().join(' | ')}`);
      assert.equal(r.body.result.status, 'sent');
      const b = await state('projb');
      assert.equal(b.chat.filter((m) => m.from === 'rnd').length, 1, 'delivered once');
    });

    await t.test('S4: jo setup reopen on a migrated project with a running job: needs setup, refused, the job goes on; setup done closes it', async () => {
      assert.equal(jo(['start'], { id: 'projold1' }).status, 0); // S1 left a feature: the product owner takes it
      const job = await until('a running job', async () => (await state('projold1')).agents.find((a) => a.status === 'running' && a.pid));
      assert.equal(jo(['setup', 'reopen'], { id: 'projold1' }).status, 0);
      assert.equal((await homeCard('projold1')).setup, true, 'home: needs setup');
      assert.equal((await payload('projold1')).setupOpen, true);
      refusedJo('jo chat', jo(['chat', 'Another feature'], { id: 'projold1' }), R1);
      refusedApi('chat.send', await cmd(P('projold1'), 'chat.send', { text: 'Another feature', kind: 'feature' }), R1);
      const s = await state('projold1');
      const still = s.agents.find((a) => a.id === job.id);
      assert.equal(still.status, 'running', 'the running job goes on');
      assert.equal(still.pid, job.pid);
      process.kill(job.pid, 0); // alive
      assert.equal(s.releases[0].stage, 'achieved', 'releases stay');
      assert.equal(jo(['setup', 'done', '--summary', 'set up again'], { id: 'projold1' }).status, 0);
      assert.equal((await homeCard('projold1')).setup, false);
      assert.equal((await payload('projold1')).setupOpen, false);
    });

    await t.test('M1: a major that does not match a release is refused for the Setup Agent and the owner, CLI and API; state unchanged', async () => {
      const seen = async () => { const s = await state('projm'); return { setup: s.setup, major: s.major }; };
      const before = await seen();
      assert.deepEqual(before, { setup: { done: false }, major: 0 });
      refusedJo('Setup Agent jo', jo(['setup', 'done', '--major', '1', '--summary', 's'], { id: 'projm', token: 'tok-msetup' }), R3);
      refusedJo('owner jo', jo(['setup', 'done', '--major', '1', '--summary', 's'], { id: 'projm' }), R3);
      for (const base of [P('projm'), ROOT]) refusedApi(`Setup Agent ${base}`, await cmd(base, 'setup.done', { major: 1, summary: 's' }, { token: 'tok-msetup' }), R3);
      refusedApi('owner API', await cmd(P('projm'), 'setup.done', { major: 1, summary: 's' }), R3);
      assert.deepEqual(await seen(), before, 'nothing changed');
      let r = jo(['setup', 'done', '--major', '0', '--summary', 's'], { id: 'projm', token: 'tok-msetup' });
      assert.equal(r.status, 0, r.stderr);
      assert.equal((await state('projm')).setup.done, true);
      r = await cmd(P('projm'), 'setup.done', { major: 0, summary: 's' });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      // No releases: any major from 0 to 999.
      r = jo(['setup', 'done', '--major', '5', '--summary', 's'], { id: 'projn', token: 'tok-nsetup' });
      assert.equal(r.status, 0, r.stderr);
      r = await cmd(ROOT, 'setup.done', { major: 5, summary: 's' }, { token: 'tok-nsetup' });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      r = await cmd(P('projn'), 'setup.done', { major: 5, summary: 's' });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal((await state('projn')).setup.major, 5);
    });
  } finally {
    eng.kill('SIGTERM');
    await eng.done;
    const end = Date.now() + 30_000;
    let left = standIns(plan);
    while (left.length && Date.now() < end) { await sleep(200); left = standIns(plan); }
    for (const pid of left) { try { process.kill(pid, 'SIGKILL'); } catch {} }
    fs.rmSync(dir, { recursive: true, force: true });
    assert.deepEqual(left, [], 'no stand-in outlives its engine');
  }
});
