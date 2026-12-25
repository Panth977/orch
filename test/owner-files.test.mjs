// 1.3.0 F2, F3 (interface I5): files for the owner are attachments, never paths. A jo command whose text the owner
// reads and that names an existing local file it does not attach is refused in the engine command: exit 1, exactly
// "Attach the file instead of naming its path: --file <path>", nothing posted, no room joined, and a raw /api/cmd call
// the same. Repository paths, URLs, routes and missing files pass; thread posts and remarks are not checked. jo attach
// (R&D, Main agent, Setup threads only) posts files as chips within its limits; an R&D answer naming an unattached file
// is sent back once, then the engine attaches it. Every command runs through jo with a real token on a scratch engine.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { namedPath } from '../lib/commands.mjs';
import { createProject } from '../lib/projects.mjs';
import { makeRelease, openStore } from '../lib/store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const JO = path.join(HERE, '../bin/jo.mjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const JO_VARS = ['JO_TOKEN', 'JO_AGENT', 'JO_STATE_DIR', 'JO_REPO', 'JO_PROJECT', 'JO_MEMORY_DIR', 'JO_FLAG', 'JO_MAIN', 'JO_URL', 'JO_HOME_URL', 'JO_RND', 'JO_SETUP'];
const cleanEnv = (extra = {}) => { const e = { ...process.env }; for (const k of JO_VARS) delete e[k]; return { ...e, ...extra }; };
const REFUSED = (p, flag = '--file') => `Attach the file instead of naming its path: ${flag} ${p}`;
const ONLY = 'jo attach is for R&D, Main agent and Setup threads. Use jo room say --file.';
const MB = 1024 * 1024;

// A scratch folder under /tmp: the paths in the texts start with / like the owner's C77 example.
const scratch = fs.mkdtempSync('/tmp/orch-owner-files-');
const X = path.join(scratch, 'x.html');
fs.writeFileSync(X, '<p>playground</p>');

test('namedPath: what counts as a path and what does not', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-np-'));
  assert.equal(namedPath([`see ${X}`]), X);
  for (const w of [`\`${X}\``, `(${X}).`, `"${X}",`, `'${X}';`, `${X}:`, `[${X}]`, `\`\`\`\n${X}\n\`\`\``]) assert.equal(namedPath([w]), X, w);
  assert.equal(namedPath([`see ${X}`], [X]), null, 'attached: same path');
  assert.equal(namedPath([`see ${X}`], ['/state/inbox/1798185890123-x.html']), null, 'attached: same file name (an upload)');
  assert.equal(namedPath([`see ${X}`], ['/state/media/lm-1798185890123-1-x.html']), null, 'attached: same file name (a copy)');
  for (const t of ['see lib/server.mjs and https://example.com/a', `the folder ${scratch}`, `${scratch}/missing.html`, 'route /api/cmd and #/chat', 'knowledge/index.html']) assert.equal(namedPath([t]), null, t);
  assert.equal(namedPath([['a', ['b', `c ${X}`]]]), X, 'nested texts (a form)');
  fs.rmSync(repo, { recursive: true });
});

test('F2 and F3 through jo with real tokens on a scratch engine', { timeout: 150_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-owner-files-'));
  const port = 45000 + Math.floor(Math.random() * 900);
  const home = path.join(dir, 'home');
  const repo = path.join(dir, 'repos', 'proja');
  fs.mkdirSync(path.join(repo, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'lib', 'server.mjs'), '');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ owner: 'Owner', demo: false, assumeSessions: true, rndClones: '<repo>-rnd' }, null, 2) + '\n');
  createProject(home, { id: 'proja', name: 'Alpha', repo });
  const sdir = path.join(home, 'projects', 'proja', 'state');
  const st = openStore(sdir);
  const r = makeRelease({ id: '1.0.0', title: 'First' });
  r.stage = 'build';
  st.state.releases.push(r);
  st.state.agents.push({ id: 'A1', role: 'developer', job: 'build', release: '1.0.0', status: 'waiting', token: 'tok-dev', runs: 1, waiting_on: ['M0'] });
  st.state.rnd.sessions.push({ id: 'R1', title: 'Attach', session_id: 'x', started: false, status: 'idle', pid: null, runs: 0, cost_usd: 0, messages: [], token: 'tok-rnd', created_at: new Date().toISOString(), updated_at: new Date().toISOString() });
  st.state.rnd.seq.session = 1;
  st.save(); // paused: no job starts; R&D runs on its own when the owner writes
  const clone = path.join(`${repo}-rnd`, 'R1');
  fs.mkdirSync(clone, { recursive: true });
  fs.writeFileSync(path.join(clone, 'shot.png'), 'png');
  const P = path.join(scratch, 'p.html');
  fs.writeFileSync(P, '<p>mockup</p>');
  const record = path.join(dir, 'prompts.jsonl');
  const env = cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_HTTPS_PORT: '0', JO_CLAUDE_BIN: path.join(HERE, 'rnd-brain.mjs'), JO_TICK_MS: '300', JO_BELL_CMD: '', FAKE_ANSWER: `the mockup is ${P}`, FAKE_RECORD: record });
  const eng = spawn(process.execPath, [path.join(HERE, '../lib/engine.mjs')], { env, stdio: 'ignore' });
  const BASE = `http://127.0.0.1:${port}/p/proja`;
  const until = async (what, fn, ms = 30_000) => { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch {} await sleep(150); } throw new Error(`timed out: ${what}`); };
  const state = async () => (await (await fetch(`${BASE}/api/state`)).json()).state;
  const jo = (token, extra = {}) => (...args) => spawnSync(process.execPath, [JO, ...args], { cwd: repo, env: cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_URL: BASE, JO_TOKEN: token, ...extra }), encoding: 'utf8', timeout: 60_000 });
  const dev = jo('tok-dev', { JO_AGENT: 'A1' });
  const rd = jo('tok-rnd', { JO_RND: 'R1' });
  const refused = (x, text) => { assert.equal(x.status, 1, `${x.stdout}${x.stderr}`); assert.equal(x.stderr, `${text}\n`, 'exactly the text'); };
  const raw = async (token, name, args) => { const res = await fetch(`${BASE}/api/cmd`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ name, args }) }); return { status: res.status, body: await res.json() }; };
  try {
    await until('engine', async () => (await fetch(`${BASE}/api/state`)).ok);
    const chatLen = async () => (await state()).chat.length;

    // room join naming a file: refused, no room joined.
    refused(dev('room', 'join', '--topic', 'A look', `see ${X}`), REFUSED(X));
    refused(dev('room', 'join', '--topic', `look at ${X}`, 'hello'), REFUSED(X));
    assert.equal((await state()).talks.length, 0, 'no room joined');
    assert.equal(await chatLen(), 0);
    assert.equal(dev('room', 'join', '--topic', 'A look', 'hello').status, 0);
    let n = await chatLen();

    // room say: refused with the exact text, then posted with --file as a chip.
    refused(dev('room', 'say', `see ${X}`), REFUSED(X));
    refused(dev('room', 'say', 'pick one', '--options', `Yes|${X}`), REFUSED(X));
    assert.equal(await chatLen(), n, '0 posts');
    let x = dev('room', 'say', `see ${X}`, '--file', X);
    assert.equal(x.status, 0, x.stderr);
    let last = (await state()).chat.at(-1);
    assert.deepEqual(last.files.map((f) => f.name), ['x.html'], 'a chip');
    // The same through the API, with no jo in between.
    let res = await raw('tok-dev', 'room.say', { text: `see ${X}` });
    assert.deepEqual([res.status, res.body.error], [400, REFUSED(X)]);
    // Not counted: repository paths and URLs.
    n = await chatLen();
    x = dev('room', 'say', 'see lib/server.mjs and https://example.com/a');
    assert.equal(x.status, 0, x.stderr);
    assert.equal(await chatLen(), n + 1);

    // jo ask: the form's texts, hint --video.
    const video = path.join(dir, 'q.html');
    fs.writeFileSync(video, '<!doctype html><title>Video</title>');
    const form = path.join(dir, 'form.json');
    fs.writeFileSync(form, JSON.stringify({ title: 'Pick a layout', questions: [{ id: 'a', q: 'Which?', options: ['One', 'Two'], why: `compare ${X}` }] }));
    n = await chatLen();
    refused(dev('ask', '--form', form, '--video', video), REFUSED(X, '--video'));
    assert.equal((await state()).questions.length, 0);
    assert.equal(await chatLen(), n);

    // Not checked: thread posts and remarks (agents name scratch paths there for each other).
    assert.equal(dev('thread', 'post', `names file at ${X}`).status, 0);
    assert.equal(dev('remark', '--to', 'task-manager', `see ${X}`).status, 0);
    assert.equal((await state()).releases[0].thread.filter((m) => m.text.includes(X)).length, 2);

    // room leave: refused, still in the room; then it leaves.
    refused(dev('room', 'leave', '--text', `settled, see ${X}`), REFUSED(X));
    assert.equal((await state()).talks[0].status, 'open');
    assert.equal(dev('room', 'leave', '--text', 'settled').status, 0);

    // jo lead-message (an R&D thread): the text is checked; its own files are attached.
    refused(rd('lead-message', '--to', '.', `look at ${X}`), REFUSED(X));
    x = rd('lead-message', '--to', '.', `look at ${path.join(clone, 'shot.png')}`, '--file', 'shot.png');
    assert.equal(x.status, 0, x.stderr);

    // jo attach: who, limits, refusals; files copied into state/media.
    refused(dev('attach', X), ONLY);
    res = await raw('tok-dev', 'attach', { paths: [X] });
    assert.deepEqual([res.status, res.body.error], [400, ONLY]);
    const missing = path.join(scratch, 'gone.html');
    refused(rd('attach', missing), `No such file: ${missing}`);
    refused(rd('attach', scratch), `Not a file: ${scratch}`);
    const big = path.join(scratch, 'big.bin');
    fs.writeFileSync(big, Buffer.alloc(21 * MB));
    refused(rd('attach', big), 'big.bin is over 20 MB');
    refused(rd('attach', X, X, X, X, X, X), 'At most 5 files per jo attach');
    const engineState = path.join(sdir, 'state.json'); // under ORCH_HOME, even inside a temp folder: never
    refused(rd('attach', engineState), `Attach files from the repository or a temp folder: ${engineState}`);
    const ssh = path.join(os.homedir(), '.ssh', 'config');
    if (fs.existsSync(ssh)) refused(rd('attach', '~/.ssh/config'), `Attach files from the repository or a temp folder: ${ssh}`);
    const outside = path.join(scratch, 'out-link');
    fs.symlinkSync(engineState, outside);
    refused(rd('attach', outside), `Attach files from the repository or a temp folder: ${outside}`);
    refused(rd('attach', X, '--text', `and ${P}`), REFUSED(P, 'jo attach'));
    const before = (await state()).rnd.sessions[0].messages.length;
    assert.equal(before, 0, 'nothing posted by the refusals');
    x = rd('attach', X, path.join(repo, 'lib', 'server.mjs'), '--text', 'the playground');
    assert.equal(x.status, 0, x.stderr);
    const m = (await state()).rnd.sessions[0].messages.at(-1);
    assert.deepEqual([m.from, m.text, m.files.map((f) => f.name)], ['rnd', 'the playground', ['x.html', 'server.mjs']]);
    assert.ok(m.attachments.every((f) => f.startsWith(path.join(sdir, 'media'))), 'copied into state/media');
    fs.rmSync(X); // a later delete does not break the chip
    assert.equal(await (await fetch(`http://127.0.0.1:${port}${m.files[0].url}`)).text(), '<p>playground</p>');
    fs.writeFileSync(X, '<p>playground</p>');

    // F3: an R&D answer naming an unattached file goes back once, at once; the second time the engine attaches it.
    res = await fetch(`${BASE}/api/cmd`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'rnd.send', args: { text: 'make me a mockup' } }) });
    const sid = (await res.json()).result.session;
    const thread = async () => (await state()).rnd.sessions.find((s) => s.id === sid);
    const answer = await until('the answer, attached', async () => (await thread()).messages.find((x2) => x2.from === 'rnd'), 30_000);
    const prompts = fs.readFileSync(record, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(prompts.length, 2);
    assert.equal(prompts[1], `Attach the file instead of naming its path: jo attach ${P}`, 'the session was told once');
    assert.equal((await thread()).messages.filter((x2) => x2.from === 'rnd').length, 1, 'the first answer was not posted');
    assert.equal(answer.text, `the mockup is ${P}`);
    assert.deepEqual(answer.files.map((f) => f.name), ['p.html'], 'p.html as a chip');
  } finally {
    eng.kill('SIGTERM');
  }
});
