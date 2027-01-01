// R&D messages to a Lead room (1.2.0 R1 to R7, gate G1), end to end on a scratch engine (own ORCH_HOME and ports,
// projects proja "Alpha", projb "Beta", projc "Gamma" archived), through jo and HTTP with real tokens on the root and
// /p/proja/ URLs: a project agent (tok-dev), proja's R&D thread R1 (tok-rnd), its Setup Agent (tok-setup), home's
// Main agent (tok-main), the main orch (JO_MAIN) and the owner (no token, from this Mac).
//   send: answered { id, status, to, note }, nothing in projb's chat before the owner approves
//   every R6 refusal with its exact text, exit 1, nothing stored
//   approve delivers one item to projb's chat (from rnd, via, approvedBy owner), the lead acknowledges it as a feature;
//   a cid retry delivers once; a second decision is refused with the time (at); edit and reject are stored
//   every non-owner actor is refused approve and reject with the R3 text
//   the outcome line in the R&D thread, the session not woken, first in its next turn (test/rnd-brain.mjs)
//   home projects[].waiting and lead_waiting; --list (the R&D thread only, the last 50)
//   a restart between the target's chat write and the mark: marked sent with that item, never delivered twice
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createProject, updateProject } from '../lib/projects.mjs';
import { openStore } from '../lib/store.mjs';
import { markOff } from '../lib/runner.mjs';

// The approvals here come from the test, tokenless, as the owner's terminal would. An engine started by a test that
// itself runs at nice 11 (inside an agent session) has the agent mark off (1.3.0 G1g) and refuses them all.
const MARK_OFF = markOff() && `this test runs at nice ${os.getPriority()}: its engine has the agent mark off (G1g) and refuses the owner's tokenless approvals too; run it at normal priority`;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const JO_VARS = ['JO_TOKEN', 'JO_AGENT', 'JO_STATE_DIR', 'JO_REPO', 'JO_PROJECT', 'JO_MEMORY_DIR', 'JO_FLAG', 'JO_MAIN', 'JO_URL', 'JO_HOME_URL', 'JO_RND', 'JO_SETUP'];
const cleanEnv = (extra = {}) => { const e = { ...process.env }; for (const k of JO_VARS) delete e[k]; return { ...e, ...extra }; };

// fetch with a new connection each time. spawnSync (jo) blocks this process for seconds on a loaded machine, so a
// kept-alive socket was closed by the engine meanwhile and the next request got ECONNRESET ("fetch failed", 1.3.1 M497).
const fetch = (url, { method = 'GET', headers = {}, body } = {}) => new Promise((ok, bad) => {
  const r = http.request(url, { method, headers, agent: false }, (res) => {
    const parts = [];
    res.on('data', (d) => parts.push(d));
    res.on('end', () => { const text = Buffer.concat(parts).toString('utf8'); ok({ ok: res.statusCode < 300, status: res.statusCode, text: async () => text, json: async () => JSON.parse(text) }); });
    res.on('error', bad);
  });
  r.on('error', bad);
  r.end(body);
});
// A port the system gives (listen on 0 on 0.0.0.0, like the engine), only >= 50000: no test file picks a fixed range
// there (1.3.1 C3). The engine counts as started only when the state it serves names its own pid; else it starts
// again on a new port (another run may have taken this one in between).
const freePort = async () => { for (;;) { const p = await new Promise((ok, bad) => { const s = net.createServer(); s.on('error', bad); s.listen(0, '0.0.0.0', () => { const { port } = s.address(); s.close(() => ok(port)); }); }); if (p >= 50_000) return p; } };

// The exact texts of r-d-messages.html R6 and R3.
const ONLY_RND = "Only a project's R&D thread sends a message to a Lead room.";
const ONLY_OWNER = 'Only the owner approves a message to a Lead room.';
const ONLY_OWNER_DECIDES = 'Only the owner can decide an R&D message, on the page.'; // a tokenless sender that is not the owner (lib/server.mjs)
const NOT_TO = (id) => `No project ${id} to send to (jo project list shows them).`;
const CAP = '10 messages already wait for the owner; send more once they are decided.';
// The acknowledgement texts before 1.3.0: never posted again (L2), and an approved R&D message gets no thumbs-up (L1).
const ACK_FEATURE = 'Feature noted. The product owner takes it from here; I will bring you their questions.';
const ACK_BUG = 'Bug noted. QAQC reproduces it first, then it becomes a patch release.';
const MB = 1024 * 1024;
const hhmm = (iso) => { const d = new Date(iso); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-lead-msg-'));
  const home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ owner: 'Owner', demo: false }, null, 2) + '\n');
  const repo = (id) => { const r = path.join(dir, 'repos', id); fs.mkdirSync(r, { recursive: true }); return r; };
  createProject(home, { id: 'proja', name: 'Alpha', repo: repo('proja') });
  createProject(home, { id: 'projb', name: 'Beta', repo: repo('projb') });
  createProject(home, { id: 'projc', name: 'Gamma', repo: repo('projc') });
  updateProject(home, 'projc', { archived: true });
  for (const id of ['proja', 'projb']) { const st = openStore(path.join(home, 'projects', id, 'state')); st.state.setup = { done: true }; st.save(); } // set up: an approve delivers (1.2.7 G5)
  // R1's clone (<repo>-rnd/R1): a picture, a 31 MB file, a link that leaves it, a folder; and a file outside it.
  const clone = path.join(dir, 'repos', 'proja-rnd', 'R1');
  fs.mkdirSync(path.join(clone, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(clone, 'cache-order.png'), 'png-bytes');
  fs.writeFileSync(path.join(clone, 'notes.md'), '# notes');
  for (let i = 1; i <= 6; i++) fs.writeFileSync(path.join(clone, `f${i}.txt`), `file ${i}`);
  fs.writeFileSync(path.join(clone, 'big.bin'), '');
  fs.truncateSync(path.join(clone, 'big.bin'), 31 * MB);
  fs.writeFileSync(path.join(dir, 'outside.png'), 'secret');
  fs.symlinkSync(path.join(dir, 'outside.png'), path.join(clone, 'out.png'));
  fs.symlinkSync(dir, path.join(dir, 'repos', 'proja-rnd', 'R3')); // R3's clone swapped for a link out of the clones folder
  const st = openStore(path.join(home, 'projects', 'proja', 'state'));
  const s = st.state;
  s.agents.push({ id: 'A1', role: 'developer', job: 'build', release: null, status: 'done', token: 'tok-dev', runs: 1 });
  const session = (id, title, token, extra = {}) => ({ id, title, token, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), session_id: `00000000-0000-4000-8000-00000000000${id.slice(1)}`, started: false, status: 'idle', pid: null, log: null, run_started_at: null, runs: 0, cost_usd: 0, activity: null, stop: false, messages: [], ...extra });
  s.rnd.sessions.push(session('R1', 'Check 1.1 numbers', 'tok-rnd'), session('R2', 'Setup', 'tok-setup', { role: 'setup' }), session('R3', 'Linked', 'tok-rnd3'));
  s.rnd.seq.session = 3;
  st.save(); // the engine stays paused: no release job starts
  const hs = openStore(path.join(home, 'home'));
  hs.state.rnd.sessions.push(session('R1', 'Main', 'tok-main'));
  hs.state.rnd.seq.session = 1;
  hs.save();
  return { dir, home, clone };
}

// The R&D stand-ins (test/rnd-brain.mjs) whose command line names this test's scratch home: none may outlive the
// engine that started them (1.3.1 T7: 8 owner-files and 3 lead-message stand-ins with ppid 1 stayed after 3 runs).
// Waits for them to end (at most 30 s), stops the ones left, and fails if there were any.
function standIns(home) {
  const ps = spawnSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return ps.stdout.split('\n').filter((l) => l.includes('test/rnd-brain.mjs') && l.includes(`${home}/`)).map((l) => Number(l.trim().split(/\s+/)[0]));
}
async function noneLeft(home) {
  const end = Date.now() + 30_000;
  let left = standIns(home);
  while (left.length && Date.now() < end) { await sleep(200); left = standIns(home); }
  for (const pid of left) { try { process.kill(pid, 'SIGKILL'); } catch {} }
  assert.deepEqual(left, [], 'no R&D stand-in outlives its engine');
}

const ORIGIN_TEST_MS = 60_000;
const ORIGIN_LATE_TEST = `not known within ${ORIGIN_TEST_MS / 1000} s`;
function engine(home, port) {
  // 1.11.0 L1 (F219): generous sender-lookup limit so heavy whole-suite load does not time out the test's owner calls.
  const env = cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_HTTPS_PORT: '0', JO_CLAUDE_BIN: path.join(HERE, 'rnd-brain.mjs'), JO_TICK_MS: '300', JO_BELL_CMD: '', JO_ORIGIN_MS: String(ORIGIN_TEST_MS) });
  const p = spawn(process.execPath, [path.join(HERE, '../lib/engine.mjs')], { env, stdio: 'ignore' });
  p.done = new Promise((r) => p.on('exit', r));
  return p;
}
/** An engine on home, started on port (first try) or a new system port; ready when its state names its pid. */
async function engineOn(home, port = null) {
  for (let i = 0; i < 6; i++) {
    const p = (i === 0 && port) || await freePort();
    const eng = engine(home, p);
    let gone = false;
    eng.done.then(() => { gone = true; });
    const end = Date.now() + 60_000;
    while (!gone && Date.now() < end) {
      try { if ((await (await fetch(`http://127.0.0.1:${p}/p/proja/api/state`)).json()).state.engine.pid === eng.pid) return { eng, port: p }; } catch {}
      await sleep(150);
    }
    eng.kill('SIGTERM');
    await eng.done; // its pid file goes with it: the next start would refuse while it stands
  }
  throw new Error('the scratch engine did not start');
}
/** Waits for n engine ticks (the heartbeat in the state changes each tick): what a tick would do is done by then. */
async function ticks(base, n) {
  const beat = async () => (await (await fetch(`${base}/api/state`)).json()).state.engine.heartbeat_at;
  let seen = await beat();
  for (let i = 0; i < n; i++) for (;;) { const h = await beat(); if (h !== seen) { seen = h; break; } await sleep(100); }
}

test('R&D messages: send, refusals, approve, edit, reject, delivered once, counts, outcome, restart', { timeout: 300_000, skip: MARK_OFF }, async () => {
  const { dir, home, clone } = scratch();
  // Set by on(): a restart that finds its port taken moves to a new one, and every helper below reads these.
  let port, ROOT, A, B, eng;
  const on = (x) => { ({ eng, port } = x); ROOT = `http://127.0.0.1:${port}`; A = `${ROOT}/p/proja`; B = `${ROOT}/p/projb`; };
  const until = async (what, fn, ms = 60_000) => { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch {} await sleep(150); } throw new Error(`timed out: ${what}`); };
  const state = async (base) => (await (await fetch(`${base}/api/state`)).json()).state;
  const jo = (args, { url = A, token, main = false } = {}) => spawnSync(process.execPath, [path.join(HERE, '../bin/jo.mjs'), ...args], { env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_URL: url, ...(token ? { JO_TOKEN: token } : {}), ...(main ? { JO_MAIN: '1' } : {}) }), encoding: 'utf8', timeout: 60_000, cwd: clone });
  const cmd = async (base, name, args, { token, main = false, cid } = {}) => {
    const headers = { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(main ? { 'x-jo-actor': 'main' } : {}) };
    const end = Date.now() + 120_000;
    for (let i = 0; ; i++) {
      const before = refusals().length;
      const r = await fetch(`${base}/api/cmd`, { method: 'POST', headers, body: JSON.stringify({ name, args, ...(cid ? { cid } : {}) }) });
      const got = { status: r.status, body: await r.json() };
      // The owner's tokenless decision, refused only because the sender lookup ran out or the run's ps was busy
      // under heavy load (1.11.0 L1, F219): retried within an overall budget, never on any other refusal.
      if (token || main || got.body?.error !== ONLY_OWNER_DECIDES) return got;
      await until('its refusal line', () => refusals().length > before); // the log line is written beside the answer
      if (!refusals().slice(before).some((l) => l.endsWith(`tokenless sender is ${ORIGIN_LATE_TEST}`)) || Date.now() >= end) return got;
      await sleep(Math.min(500 * (i + 1), 3000));
    }
  };
  const refusals = () => { try { return fs.readFileSync(path.join(home, 'engine.log'), 'utf8').split('\n').filter((l) => / refused: tokenless sender is /.test(l)); } catch { return []; } };
  const rndItems = async () => (await state(B)).chat.filter((m) => m.from === 'rnd');
  const msgs = async () => (await state(A)).leadMessages ?? [];
  const send = (text, extra = [], o = {}) => jo(['lead-message', '--to', 'projb', ...extra, text], { token: 'tok-rnd', ...o });

  on(await engineOn(home));
  try {
    await until('engine', async () => (await fetch(`${A}/api/state`)).ok && (await fetch(`${B}/api/state`)).ok);

    // ── R1 send ──
    let x = send('The offline cache drops the newest video first; it should drop the oldest.', ['--kind', 'feature', '--file', 'cache-order.png', '--file', 'notes.md']);
    assert.equal(x.status, 0, x.stderr);
    assert.deepEqual(JSON.parse(x.stdout), { id: 'RM1', status: 'waiting', to: 'projb', note: 'Waits for the owner to approve it on the page. You are told the outcome.' });
    let l = await msgs();
    assert.equal(l.length, 1);
    assert.equal(l[0].thread, 'R1');
    assert.equal(l[0].status, 'waiting');
    assert.deepEqual(l[0].files.map((f) => [f.name, f.kind, f.bytes]), [['cache-order.png', 'image', 9], ['notes.md', 'text', 7]], 'the copies, as I5');
    assert.match(l[0].files[0].url, /^\/p\/proja\/media\/lm-\d{13}-1-cache-order\.png$/);
    let res = await fetch(`${ROOT}${l[0].files[0].url}`);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), 'png-bytes');
    fs.writeFileSync(path.join(clone, 'cache-order.png'), 'changed later'); // the copy is what was sent
    assert.equal(await (await fetch(`${ROOT}${l[0].files[0].url}`)).text(), 'png-bytes');
    assert.equal((await rndItems()).length, 0, 'nothing in projb before the owner approves (G1)');
    // Home counts it (I4): waiting = asks + waiting lead messages; lead_waiting the messages alone; running kept.
    let hp = (await (await fetch(`${ROOT}/api/state`)).json()).projects.find((p) => p.id === 'proja');
    assert.equal(hp.lead_waiting, 1);
    assert.equal(hp.waiting, hp.asks + 1);
    assert.equal(typeof hp.running, 'number');
    assert.equal(typeof hp.asks, 'number');

    // ── R6 refusals: exit 1, the exact text, nothing stored ──
    const refused = async (what, r, text) => {
      assert.equal(r.status, 1, `${what}: ${r.stdout}${r.stderr}`);
      assert.ok(r.stderr.includes(text), `${what}: ${r.stderr}`);
      assert.equal((await msgs()).length, 1, `${what}: nothing stored`);
    };
    for (const url of [A, ROOT]) {
      await refused(`project agent ${url}`, jo(['lead-message', '--to', 'projb', 'x'], { url, token: 'tok-dev' }), ONLY_RND);
      await refused(`Main agent ${url}`, jo(['lead-message', '--to', 'projb', 'x'], { url, token: 'tok-main' }), ONLY_RND);
      await refused(`main orch ${url}`, jo(['lead-message', '--to', 'projb', 'x'], { url, main: true }), ONLY_RND);
      await refused(`owner ${url}`, jo(['lead-message', '--to', 'projb', 'x'], { url }), ONLY_RND);
    }
    await refused('Setup Agent', jo(['lead-message', '--to', 'projb', 'x'], { token: 'tok-setup' }), ONLY_RND);
    await refused('the R&D thread at the root', jo(['lead-message', '--to', 'projx', 'x'], { url: ROOT, token: 'tok-rnd' }), NOT_TO('projx'));
    await refused('unknown', jo(['lead-message', '--to', 'projx', 'x'], { token: 'tok-rnd' }), NOT_TO('projx'));
    await refused('archived', jo(['lead-message', '--to', 'projc', 'x'], { token: 'tok-rnd' }), NOT_TO('projc'));
    await refused('a path as --to', jo(['lead-message', '--to', '../projb', 'x'], { token: 'tok-rnd' }), NOT_TO('../projb'));
    await refused("--to ''", jo(['lead-message', '--to', '', 'x'], { token: 'tok-rnd' }), NOT_TO("''"));
    await refused('--to alone', jo(['lead-message', 'x', '--to'], { token: 'tok-rnd' }), "--to needs a value (use --to '' to remove it)");
    await refused('--to then a flag', jo(['lead-message', '--to', '--kind', 'bug', 'x'], { token: 'tok-rnd' }), "--to needs a value (use --to '' to remove it)");
    await refused('empty', send('   '), 'The message is empty.');
    await refused('4210 characters', send('a'.repeat(4210)), 'The message is 4210 characters; at most 4000.');
    await refused('bad kind', send('x', ['--kind', 'idea']), '--kind is feature or bug.');
    await refused('6 files', send('x', [1, 2, 3, 4, 5, 6].flatMap((i) => ['--file', `f${i}.txt`])), 'At most 5 files.');
    await refused('31 MB', send('x', ['--file', 'big.bin']), 'big.bin is 31 MB; at most 20 MB.');
    await refused('../x', send('x', ['--file', '../x']), '../x is outside your clone.');
    await refused('absolute outside', send('x', ['--file', path.join(dir, 'outside.png')]), `${path.join(dir, 'outside.png')} is outside your clone.`);
    await refused('a link leaving the clone', send('x', ['--file', 'out.png']), 'out.png is outside your clone.');
    await refused('missing', send('x', ['--file', 'shot.png']), 'shot.png does not exist.');
    await refused('a folder', send('x', ['--file', 'sub']), 'sub is not a file.');
    await refused('a clone that is a link', jo(['lead-message', '--to', 'projb', 'x', '--file', 'outside.png'], { token: 'tok-rnd3' }), 'outside.png is outside your clone.');
    await refused('same text, same project', send('The offline cache drops the newest video first; it should drop the oldest.'), 'The same message to projb already waits (RM1).');
    // The API refuses the same way (no jo in between): 400, the text.
    let r = await cmd(A, 'lead.message', { to: 'projb', text: '' }, { token: 'tok-rnd' });
    assert.deepEqual([r.status, r.body.error], [400, 'The message is empty.']);
    r = await cmd(A, 'lead.message', { to: 'projb', text: 'x', files: ['f1.txt', 'f2.txt', 'f3.txt', 'f4.txt', 'f5.txt', 'f6.txt'] }, { token: 'tok-rnd' });
    assert.deepEqual([r.status, r.body.error], [400, 'At most 5 files.']);
    // 4000 characters and 5 files pass; the cap: the 11th waiting one is refused. Refusals never used an id.
    x = send('b'.repeat(4000), [1, 2, 3, 4, 5].flatMap((i) => ['--file', `f${i}.txt`]));
    assert.equal(x.status, 0, x.stderr);
    assert.equal(JSON.parse(x.stdout).id, 'RM2');
    for (let i = 3; i <= 10; i++) { x = send(`finding ${i}`, i === 10 ? ['--kind', 'bug'] : []); assert.equal(x.status, 0, x.stderr); assert.equal(JSON.parse(x.stdout).id, `RM${i}`); }
    x = send('finding 11');
    assert.equal(x.status, 1);
    assert.ok(x.stderr.includes(CAP), x.stderr);
    assert.equal((await msgs()).length, 10);
    x = jo(['lead-message', '--to', '.', 'to my own Lead room'], { token: 'tok-rnd' });
    assert.ok(x.stderr.includes(CAP), 'the cap counts every target');
    hp = (await (await fetch(`${ROOT}/api/state`)).json()).projects.find((p) => p.id === 'proja');
    assert.equal(hp.lead_waiting, 10);

    // ── R3 only the owner decides: every other actor, on the root and /p/proja/ ──
    for (const url of [A, ROOT]) {
      for (const who of [{ token: 'tok-dev' }, { token: 'tok-rnd' }, { token: 'tok-main' }, { main: true }]) {
        for (const name of ['lead.approve', 'lead.reject']) {
          r = await cmd(url, name, { id: 'RM1' }, who);
          // 1.2.1 G1a: the main orch sends no token, so it gets the tokenless refusal.
          assert.deepEqual([r.status, r.body.error], [400, who.main ? 'Only the owner can decide an R&D message, on the page.' : ONLY_OWNER], `${name} ${JSON.stringify(who)} at ${url}`);
        }
      }
    }
    assert.ok((await msgs()).every((m) => m.status === 'waiting'));
    assert.equal((await rndItems()).length, 0, 'still nothing delivered');

    // ── R3 approve: one item in projb's chat, a cid retry delivers once ──
    r = await cmd(A, 'lead.approve', { id: 'RM1' }, { cid: 'c-approve-1' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.result.status, 'sent');
    const c1 = r.body.result.deliveredAs;
    r = await cmd(A, 'lead.approve', { id: 'RM1' }, { cid: 'c-approve-1' });
    assert.equal(r.status, 200);
    assert.equal(r.body.duplicate, true);
    let items = await rndItems();
    assert.equal(items.length, 1, 'delivered once');
    const it = items[0];
    assert.equal(it.id, c1);
    assert.equal(it.kind, 'feature');
    assert.equal(it.text, 'The offline cache drops the newest video first; it should drop the oldest.');
    assert.equal(it.approvedBy, 'owner');
    assert.deepEqual(it.via, { project: 'proja', name: 'Alpha', thread: 'R1', title: 'Check 1.1 numbers', id: 'RM1', edited: false });
    assert.equal(it.status, 'new', 'the lead routes it like the owner\'s own feature');
    assert.equal(it.attachments.length, 2);
    assert.ok(it.attachments.every((f) => f.startsWith(path.join(home, 'projects', 'projb', 'state', 'media')) && fs.existsSync(f)), 'copied into projb\'s media');
    assert.deepEqual(it.files.map((f) => [f.name, f.kind]), [['cache-order.png', 'image'], ['notes.md', 'text']]);
    assert.match(it.files[0].url, /^\/p\/projb\/media\/lm-/);
    assert.equal(await (await fetch(`${ROOT}${it.files[0].url}`)).text(), 'png-bytes');
    const bChat = (await state(B)).chat;
    assert.equal(bChat.filter((m) => m.from === 'lead' && [ACK_FEATURE, ACK_BUG].includes(m.text)).length, 0, 'no acknowledgement message (1.3.0 L2)');
    assert.equal(bChat.find((m) => m.id === c1).reactions, undefined, 'not the owner\'s: no thumbs-up (1.3.0 L1)');
    let m1 = (await msgs()).find((m) => m.id === 'RM1');
    assert.equal(m1.status, 'sent');
    assert.equal(m1.deliveredAs, c1);
    assert.equal(m1.edited, false);
    assert.ok(m1.decidedAt);
    // A second decision is refused with the time it names (I6): the text says HH:MM, at is the stored timestamp.
    r = await cmd(A, 'lead.approve', { id: 'RM1' }, { cid: 'c-approve-2' });
    assert.deepEqual([r.status, r.body.error, r.body.at], [400, `RM1 is already sent (${hhmm(m1.decidedAt)}).`, m1.decidedAt]);
    r = await cmd(A, 'lead.reject', { id: 'RM1', reason: 'no' });
    assert.deepEqual([r.status, r.body.error, r.body.at], [400, `RM1 is already sent (${hhmm(m1.decidedAt)}).`, m1.decidedAt]);
    assert.equal((await rndItems()).length, 1);
    // The R&D thread learns it, without being woken.
    let r1 = (await state(A)).rnd.sessions.find((s) => s.id === 'R1');
    assert.deepEqual(r1.messages.filter((m) => m.kind === 'lead-outcome').map((m) => [m.from, m.text, m.told]), [['sys', `RM1 sent to Beta as ${c1}`, false]]);

    // ── Edit then approve: the same text rules; original and edited stored ──
    r = await cmd(A, 'lead.approve', { id: 'RM2', text: 'c'.repeat(4001) });
    assert.deepEqual([r.status, r.body.error], [400, 'The message is 4001 characters; at most 4000.']);
    r = await cmd(A, 'lead.approve', { id: 'RM2', text: '  ', kind: 'bug' });
    assert.deepEqual([r.status, r.body.error], [400, 'The message is empty.']);
    r = await cmd(A, 'lead.approve', { id: 'RM2', text: 'x', kind: 'idea' });
    assert.deepEqual([r.status, r.body.error], [400, '--kind is feature or bug.']);
    assert.equal((await msgs()).find((m) => m.id === 'RM2').status, 'waiting');
    r = await cmd(A, 'lead.approve', { id: 'RM2', text: 'The cache keeps the oldest video.', kind: 'bug' }, { cid: 'c-edit' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const m2 = (await msgs()).find((m) => m.id === 'RM2');
    assert.deepEqual([m2.status, m2.edited, m2.text, m2.kind, m2.original], ['sent', true, 'The cache keeps the oldest video.', 'bug', 'b'.repeat(4000)]);
    items = await rndItems();
    assert.equal(items.length, 2);
    assert.deepEqual([items[1].kind, items[1].text, items[1].via.edited, items[1].attachments.length], ['bug', 'The cache keeps the oldest video.', true, 5]);
    assert.equal((await state(B)).chat.filter((m) => m.kind === 'ack' && [ACK_FEATURE, ACK_BUG].includes(m.text)).length, 0);
    assert.ok((await state(B)).chat.filter((m) => m.from === 'rnd').every((m) => !m.reactions), 'no thumbs-up on an approved R&D message');

    // ── Reject with a reason (up to 500) ──
    r = await cmd(A, 'lead.reject', { id: 'RM3', reason: 'r'.repeat(501) });
    assert.deepEqual([r.status, r.body.error], [400, 'The reason is 501 characters; at most 500.']);
    r = await cmd(A, 'lead.reject', { id: 'RM3', reason: 'Not now' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const m3 = (await msgs()).find((m) => m.id === 'RM3');
    assert.deepEqual([m3.status, m3.reason, m3.deliveredAs], ['rejected', 'Not now', null]);
    r = await cmd(A, 'lead.reject', { id: 'RM3' });
    assert.deepEqual([r.status, r.body.error, r.body.at], [400, `RM3 is already rejected (${hhmm(m3.decidedAt)}).`, m3.decidedAt]);
    r = await cmd(A, 'lead.approve', { id: 'RM3' });
    assert.deepEqual([r.status, r.body.error], [400, `RM3 is already rejected (${hhmm(m3.decidedAt)}).`]);
    assert.equal((await rndItems()).length, 2, 'a rejected message is never delivered');
    x = jo(['lead-message', '--list'], { token: 'tok-dev' });
    assert.equal(x.status, 1);
    assert.ok(x.stderr.includes(ONLY_RND), x.stderr);
    x = jo(['lead-message', '--list'], { token: 'tok-rnd' });
    assert.equal(x.status, 0, x.stderr);
    const lines = x.stdout.trim().split('\n');
    assert.equal(lines.length, 10);
    assert.match(lines[0], new RegExp(`^RM1  to projb  feature  sent as ${c1}  \\d\\d:\\d\\d  \\(thread R1\\)$`));
    assert.match(lines[2], /^RM3  to projb  feature  rejected  \d\d:\d\d/);
    assert.match(lines[9], /^RM10  to projb  bug  waiting/);

    // ── An archived target: refused with its name, nothing delivered; back again it works ──
    r = await cmd(ROOT, 'project.archive', { id: 'projb' });
    assert.equal(r.status, 200);
    r = await cmd(A, 'lead.approve', { id: 'RM4' });
    assert.deepEqual([r.status, r.body.error], [400, 'Beta is archived; the message cannot be delivered.']);
    assert.equal((await msgs()).find((m) => m.id === 'RM4').status, 'waiting');
    r = await cmd(ROOT, 'project.archive', { id: 'projb', archived: false });
    assert.equal(r.status, 200);
    await until('projb back', async () => (await fetch(`${B}/api/state`)).ok && (await state(B)).chat.length);
    assert.equal((await rndItems()).length, 2);

    // ── Its own project's Lead room (--to .), once a place is free ──
    x = jo(['lead-message', '--to', '.', '--kind', 'bug', 'A bug of our own.'], { token: 'tok-rnd' });
    assert.equal(x.status, 0, x.stderr);
    assert.deepEqual(JSON.parse(x.stdout).to, 'proja');
    r = await cmd(A, 'lead.approve', { id: 'RM11' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const own = (await state(A)).chat.filter((m) => m.from === 'rnd');
    assert.equal(own.length, 1);
    assert.equal(own[0].via.project, 'proja');

    // ── The outcome lines open the session's next turn (rnd-brain answers with its prompt's first line) ──
    await ticks(A, 3); // a tick that would wake it has run by then
    r1 = (await state(A)).rnd.sessions.find((s) => s.id === 'R1');
    assert.equal(r1.runs, 0, 'decisions never woke the session');
    assert.deepEqual(r1.messages.filter((m) => m.kind === 'lead-outcome').map((m) => m.text), [`RM1 sent to Beta as ${c1}`, 'RM2 sent to Beta, edited by the owner', 'RM3 rejected: Not now', `RM11 sent to Alpha as ${own[0].id}`]);
    r = await cmd(A, 'rnd.send', { session: 'R1', text: 'What did the owner decide?' });
    assert.equal(r.status, 200);
    const answer = await until('R1 answers', async () => (await state(A)).rnd.sessions.find((s) => s.id === 'R1').messages.find((m) => m.from === 'rnd'));
    assert.match(answer.text, new RegExp(`^answer: RM1 sent to Beta as ${c1} \\|`), 'the first line of its next turn');
    r1 = (await state(A)).rnd.sessions.find((s) => s.id === 'R1');
    assert.ok(r1.messages.filter((m) => m.kind === 'lead-outcome').every((m) => m.told), 'each line is told once');

    // ── A restart between the target's chat write and the mark ──
    eng.kill('SIGTERM');
    await eng.done;
    await noneLeft(home); // R1's session ends with the engine
    const sa = JSON.parse(fs.readFileSync(path.join(home, 'projects', 'proja', 'state', 'state.json'), 'utf8'));
    const sbFile = path.join(home, 'projects', 'projb', 'state', 'state.json');
    const sb = JSON.parse(fs.readFileSync(sbFile, 'utf8'));
    assert.equal(sa.leadMessages.find((m) => m.id === 'RM5').status, 'waiting');
    const cut = { id: `C${(sb.seq.chat = sb.seq.chat + 1)}`, at: new Date().toISOString(), from: 'rnd', kind: 'feature', text: 'finding 5', attachments: [], via: { project: 'proja', name: 'Alpha', thread: 'R1', title: 'Check 1.1 numbers', id: 'RM5', edited: false }, approvedBy: 'owner', status: 'new' };
    sb.chat.push(cut);
    fs.writeFileSync(sbFile, JSON.stringify(sb, null, 2));
    // And 55 old decided messages, for --list's last 50.
    sa.leadMessages.unshift(...Array.from({ length: 55 }, (_, i) => ({ id: `RMold${i}`, thread: 'R1', agent: 'R1', to: 'projb', kind: 'feature', text: `old ${i}`, files: [], status: 'rejected', at: '2026-01-01T10:00:00.000Z', decidedAt: '2026-01-01T10:05:00.000Z', reason: null, edited: false, original: null, deliveredAs: null })));
    fs.writeFileSync(path.join(home, 'projects', 'proja', 'state', 'state.json'), JSON.stringify(sa, null, 2));
    on(await engineOn(home, port));
    await until('engine again', async () => (await fetch(`${A}/api/state`)).ok);
    const m5 = await until('RM5 marked sent', async () => { const m = (await msgs()).find((y) => y.id === 'RM5'); return m.status === 'sent' && m; });
    assert.equal(m5.deliveredAs, cut.id);
    r = await cmd(A, 'lead.approve', { id: 'RM5' });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, `RM5 is already sent (${hhmm(m5.decidedAt)}).`);
    assert.equal((await rndItems()).filter((m) => m.via.id === 'RM5').length, 1, 'never delivered twice');
    // Approving another one after the restart still delivers exactly once.
    r = await cmd(A, 'lead.approve', { id: 'RM6' });
    assert.equal(r.status, 200);
    assert.equal((await rndItems()).filter((m) => m.via.id === 'RM6').length, 1);
    x = jo(['lead-message', '--list'], { token: 'tok-rnd' });
    const all = x.stdout.trim().split('\n');
    assert.equal(all.length, 50, 'the last 50');
    assert.match(all.at(-1), /^RM11 /);
    assert.ok(all.every((line) => !/^RMold([0-9]|1[0-5]) /.test(line)), 'the oldest are cut');
    assert.match(all[0], /^RMold16 /);

    // G1 over the whole run: one delivery per approval (RM1, RM2, RM6 and the restored RM5), none for the rest.
    assert.deepEqual((await rndItems()).map((m) => m.via.id).sort(), ['RM1', 'RM2', 'RM5', 'RM6']);
  } finally {
    if (eng) { eng.kill('SIGTERM'); await eng.done; }
    await noneLeft(home);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
