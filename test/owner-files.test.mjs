// 1.3.0 F2, F3 (interface I5): files for the owner are attachments, never paths. A jo command whose text the owner
// reads and that names an existing local file it does not attach is refused in the engine command: exit 1, exactly
// "Attach the file instead of naming its path: --file <path>", nothing posted, no room joined, and a raw /api/cmd call
// the same. Repository paths, URLs, routes and missing files pass; thread posts and remarks are not checked. jo attach
// (R&D, Main agent, Setup threads only) posts files as chips within its limits; an R&D answer naming an unattached file
// is sent back once, then the engine attaches it. Every command runs through jo with a real token on a scratch engine.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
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
const LIMITS = (p) => `Attach files from the repository or a temp folder: ${p}`;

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

// A port the system gives (listen on 0), then the engine started on it. Ready means this engine's own log says it
// serves that port: another test file's engine may take the port in between, and then answers a probe while ours
// exits (1.3.0 F132: "fetch failed" once that other engine stopped). Then it starts again on a new port.
// The probe listens on 0.0.0.0 like the engine (a 127.0.0.1 probe can take a running engine's 127.0.0.1 traffic) and
// keeps only ports >= 50000: other test files pick fixed ranges below 49900 (1.3.1 M496).
const freePort = async () => { for (;;) { const p = await new Promise((ok, bad) => { const s = net.createServer(); s.on('error', bad); s.listen(0, '0.0.0.0', () => { const { port } = s.address(); s.close(() => ok(port)); }); }); if (p >= 50_000) return p; } };
async function startEngine(env) {
  const logFile = path.join(env.ORCH_HOME, 'engine.log');
  for (let i = 0; i < 5; i++) {
    const port = await freePort();
    const eng = spawn(process.execPath, [path.join(HERE, '../lib/engine.mjs')], { env: { ...env, JO_PORT: String(port) }, stdio: 'ignore' });
    let gone = false;
    eng.on('exit', () => { gone = true; });
    const mark = new RegExp(`serving http://[^ ]+:${port}/`);
    const end = Date.now() + 60_000;
    while (!gone && Date.now() < end) {
      let text = '';
      try { text = fs.readFileSync(logFile, 'utf8'); } catch {}
      if (mark.test(text)) return { eng, port };
      await sleep(100);
    }
    eng.kill('SIGTERM');
  }
  throw new Error('the scratch engine did not start');
}

// fetch with a new connection each time. spawnSync blocks this process for seconds on a loaded machine, so fetch's
// kept-alive socket was closed by the engine meanwhile and the next request got ECONNRESET ("fetch failed", F132).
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

// A scratch folder under /tmp: the paths in the texts start with / like the owner's C77 example, and are short enough
// for a 60 character --options entry. Inside an owner-test run /tmp is not writable: there it is the run's TMPDIR, and
// the cases that need the short path (a 60 character option, a 120 character topic) skip with TMP_WHY (1.6.0 L3, 1.7.0 C3).
const TMP_WHY = '/tmp is not writable here';
const TMP_OK = (() => { try { fs.rmSync(fs.mkdtempSync('/tmp/orch-owner-files-w-'), { recursive: true }); return true; } catch { return false; } })();
const scratch = TMP_OK ? fs.mkdtempSync('/tmp/orch-owner-files-') : fs.mkdtempSync(path.join(os.tmpdir(), 'of-')); // short: the run's TMPDIR is long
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

test('F2 and F3 through jo with real tokens on a scratch engine', { timeout: 150_000 }, async (ctx) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-owner-files-'));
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
  const env = cleanEnv({ ORCH_HOME: home, JO_HTTPS_PORT: '0', JO_CLAUDE_BIN: path.join(HERE, 'rnd-brain.mjs'), JO_TICK_MS: '300', JO_BELL_CMD: '', FAKE_ANSWER: `the mockup is ${P}`, FAKE_RECORD: record });
  const { eng, port } = await startEngine(env);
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
    if (`look at ${X}`.length <= 120) refused(dev('room', 'join', '--topic', `look at ${X}`, 'hello'), REFUSED(X));
    else await ctx.test('a path in a room topic', { skip: `${TMP_WHY}: the temp folder path is over 120 characters` }, () => {});
    assert.equal((await state()).talks.length, 0, 'no room joined');
    assert.equal(await chatLen(), 0);
    assert.equal(dev('room', 'join', '--topic', 'A look', 'hello').status, 0);
    let n = await chatLen();

    // room say: refused with the exact text, then posted with --file as a chip.
    refused(dev('room', 'say', `see ${X}`), REFUSED(X));
    if (`Yes|${X}`.length <= 60) refused(dev('room', 'say', 'pick one', '--options', `Yes|${X}`), REFUSED(X));
    else await ctx.test('a path in a --options entry', { skip: `${TMP_WHY}: the temp folder path is over 60 characters` }, () => {});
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
    const answer = await until('the answer, attached', async () => (await thread()).messages.find((x2) => x2.from === 'rnd'), 90_000) // a ceiling for a loaded machine, not a budget
      .catch(async (e) => { const t2 = await thread(); throw new Error(`${e.message}: ${t2.status} ${JSON.stringify(t2.messages.map((m) => [m.from, m.text]))} prompts ${fs.existsSync(record) ? fs.readFileSync(record, 'utf8') : '-'}`); });
    const prompts = fs.readFileSync(record, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(prompts.length, 2);
    assert.equal(prompts[1], `Attach the file instead of naming its path: jo attach ${P}`, 'the session was told once');
    assert.equal((await thread()).messages.filter((x2) => x2.from === 'rnd').length, 1, 'the first answer was not posted');
    assert.equal(answer.text, `the mockup is ${P}`);
    assert.deepEqual(answer.files.map((f) => f.name), ['p.html'], 'p.html as a chip');
  } finally {
    eng.kill('SIGTERM');
  }
  await noneLeft(home);
});

// 1.3.1 J1 to J3 (F134, F123, F124): no hard links; the Main agent attaches to its home thread wherever its shell is,
// only from a temp folder or a known project's repository or clone; the Setup Agent attaches like a project R&D
// session. Real tokens of an R&D, a Main agent and a Setup Agent session, through bin/jo.mjs and raw HTTP. HOME is a
// fake folder outside every temp folder (outsideTemp; the engine's TMPDIR is its own), so ~/.zshrc and ~/.ssh/config are real
// files that must be refused for where they are.
// A folder for the fake home outside /tmp, /private/tmp and this process's TMPDIR, every temp folder a session may
// attach from. With TMPDIR unset (env -i, Linux) os.tmpdir() is /tmp itself, so the fake home landed there and its
// ~/.zshrc was attachable (1.3.1 security minor, 1.3.2 C3b). The first of these outside them: the user's cache and
// temp folders getconf names (macOS; never the real home), else this checkout's own folder.
const TEMPS = [...new Set(['/tmp', '/private/tmp', os.tmpdir()].flatMap((d) => { try { return [d, fs.realpathSync(d)]; } catch { return [d]; } }))];
const inTemp = (f) => TEMPS.some((d) => f === d || f.startsWith(`${d.replace(/\/+$/, '')}/`));
function outsideTemp() {
  const conf = (k) => (fs.existsSync('/usr/bin/getconf') ? spawnSync('/usr/bin/getconf', [k], { encoding: 'utf8' }).stdout?.trim() : '');
  for (const base of [conf('DARWIN_USER_CACHE_DIR'), conf('DARWIN_USER_TEMP_DIR'), path.join(HERE, '..')]) {
    if (!base) continue;
    let real;
    try { real = fs.realpathSync(base); } catch { continue; }
    if (inTemp(real)) continue;
    try { return fs.mkdtempSync(path.join(real, '.orch-owner-files-user-')); } catch {} // not writable (inside an owner-test run): the next
  }
  throw new Error('no folder outside the temp folders for the fake home');
}

test('J1 to J3: hard links, the Main agent and the Setup Agent through jo and HTTP', { timeout: 150_000 }, async (ctx) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-owner-files-j-'));
  const home = path.join(dir, 'home');
  const fakeHome = outsideTemp();
  assert.ok(!inTemp(fakeHome), `the fake home ${fakeHome} is outside ${TEMPS.join(', ')}`);
  const etmp = path.join(dir, 'etmp');
  const repo = path.join(dir, 'repos', 'proja');
  for (const d of [home, path.join(fakeHome, '.ssh'), etmp, repo]) fs.mkdirSync(d, { recursive: true });
  const zshrc = path.join(fakeHome, '.zshrc');
  const ssh = path.join(fakeHome, '.ssh', 'config');
  fs.writeFileSync(zshrc, 'export SECRET=1\n');
  fs.writeFileSync(ssh, 'Host x\n');
  fs.writeFileSync(path.join(repo, 'README.md'), '# Alpha\n');
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ owner: 'Owner', demo: false, assumeSessions: true, rndClones: '<repo>-rnd' }, null, 2) + '\n');
  createProject(home, { id: 'proja', name: 'Alpha', repo });
  const now = new Date().toISOString();
  const session = (id, token, extra = {}) => ({ id, title: 'Attach', session_id: 'x', started: false, status: 'idle', pid: null, runs: 0, cost_usd: 0, messages: [], token, created_at: now, updated_at: now, ...extra });
  const sdir = path.join(home, 'projects', 'proja', 'state');
  const st = openStore(sdir);
  st.state.rnd.sessions.push(session('R1', 'tok-rnd'), session('R2', 'tok-setup', { role: 'setup' }));
  st.state.rnd.seq.session = 2;
  st.save();
  const hdir = path.join(home, 'home');
  const hs = openStore(hdir);
  hs.state.rnd.sessions.push(session('R1', 'tok-main'));
  hs.state.rnd.seq.session = 1;
  hs.save();
  const clone = path.join(`${repo}-rnd`, 'R1');
  fs.mkdirSync(clone, { recursive: true });
  fs.writeFileSync(path.join(clone, 'shot.png'), 'png');
  // the real /tmp, a temp folder for every session; where it cannot be written (an owner-test run) the engine's own
  // TMPDIR, also a temp folder for every session, and the /tmp part is said skipped
  const t = fs.mkdtempSync(TMP_OK ? '/tmp/orch-owner-files-j-' : path.join(etmp, 'orch-owner-files-j-'));
  if (!TMP_OK) await ctx.test('a file in the real /tmp attaches', { skip: TMP_WHY }, () => {});
  const png = path.join(t, 'a.png');
  fs.writeFileSync(png, 'png');
  const hlState = path.join(t, 'hl.json');
  const hlHome = path.join(t, 'hl-home.json');
  const hlRepo = path.join(repo, 'hl.md');
  fs.writeFileSync(path.join(repo, 'notes.md'), 'notes\n');
  fs.linkSync(path.join(repo, 'notes.md'), hlRepo); // no secret inside: refused for its second link alone
  const record = path.join(dir, 'prompts.jsonl');
  const answer = `see ${zshrc} and ${hlHome}`;
  const env = cleanEnv({ ORCH_HOME: home, HOME: fakeHome, TMPDIR: etmp, JO_HTTPS_PORT: '0', JO_CLAUDE_BIN: path.join(HERE, 'rnd-brain.mjs'), JO_TICK_MS: '300', JO_BELL_CMD: '', FAKE_ANSWER: answer, FAKE_RECORD: record });
  const { eng, port } = await startEngine(env);
  const ROOT = `http://127.0.0.1:${port}`;
  const BASE = `${ROOT}/p/proja`;
  const until = async (what, fn, ms = 30_000) => { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch {} await sleep(150); } throw new Error(`timed out: ${what}`); };
  const state = async (b) => (await (await fetch(`${b}/api/state`)).json()).state;
  // Not spawnSync: the proxy below runs in this process and must answer while jo waits.
  const jo = (cwd, extra) => (...args) => new Promise((ok) => {
    const c = spawn(process.execPath, [JO, ...args], { cwd, env: cleanEnv({ ORCH_HOME: home, HOME: fakeHome, TMPDIR: etmp, JO_PORT: String(port), ...extra }), timeout: 60_000 });
    let stdout = '', stderr = '';
    c.stdout.on('data', (d) => { stdout += d; });
    c.stderr.on('data', (d) => { stderr += d; });
    c.on('close', (status) => ok({ status, stdout, stderr }));
  });
  const rd = jo(repo, { JO_URL: BASE, JO_TOKEN: 'tok-rnd', JO_RND: 'R1' });
  const setup = jo(repo, { JO_URL: BASE, JO_TOKEN: 'tok-setup', JO_RND: 'R2', JO_SETUP: '1' });
  // The Main agent's shell as lib/rnd.mjs makes it: JO_HOME_URL, no JO_URL, no JO_PROJECT; it stands in proja's
  // repository. Its jo talks through a proxy that records every path, so the test sees that nothing goes to /p/proja
  // (the engine would pass a home token sent there on to home, which hid the F123 routing).
  const seen = [];
  const proxy = http.createServer((req, res) => {
    seen.push(req.url);
    const up = http.request(`${ROOT}${req.url}`, { method: req.method, headers: req.headers }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
    up.on('error', () => { res.writeHead(502); res.end(); });
    req.pipe(up);
  });
  await new Promise((ok) => proxy.listen(0, '127.0.0.1', ok));
  const via = `http://127.0.0.1:${proxy.address().port}`;
  const main = jo(repo, { JO_HOME_URL: via, JO_PORT: String(proxy.address().port), JO_TOKEN: 'tok-main', JO_RND: 'R1' });
  const refused = (x, text) => { assert.equal(x.status, 1, `${x.stdout}${x.stderr}`); assert.equal(x.stderr, `${text}\n`, 'exactly the text'); };
  const raw = async (b, token, args) => { const res = await fetch(`${b}/api/cmd`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ name: 'attach', args }) }); return { status: res.status, body: await res.json() }; };
  const media = (d) => { try { return fs.readdirSync(path.join(d, 'media')).length; } catch { return 0; } };
  const msgs = async (b, id) => (await state(b)).rnd.sessions.find((x) => x.id === id).messages;
  try {
    fs.linkSync(path.join(sdir, 'state.json'), hlState); // F134: the scope's state, tokens included
    fs.linkSync(path.join(hdir, 'state.json'), hlHome);
    // J1: a hard link is refused through jo and raw HTTP, for every kind of session; nothing posted, nothing copied.
    refused(await rd('attach', hlState), LIMITS(hlState));
    let res = await raw(BASE, 'tok-rnd', { paths: [hlState] });
    assert.deepEqual([res.status, res.body.error], [400, LIMITS(hlState)]);
    refused(await rd('attach', hlRepo), LIMITS(hlRepo));
    refused(await setup('attach', hlState), LIMITS(hlState));
    refused(await main('attach', hlHome), LIMITS(hlHome));
    res = await raw(ROOT, 'tok-main', { paths: [hlState] });
    assert.deepEqual([res.status, res.body.error], [400, LIMITS(hlState)]);
    const link = path.join(t, 'sym.json');
    fs.symlinkSync(path.join(sdir, 'state.json'), link);
    refused(await rd('attach', link), LIMITS(link));
    refused(await main('attach', link), LIMITS(link));
    // The link outlives the engine's next save as a one-link copy (state.json is written by rename): still refused,
    // as is a plain copy, since each holds the engine's tokens.
    const copy = path.join(t, 'copy.json');
    fs.copyFileSync(path.join(sdir, 'state.json'), copy);
    assert.equal(fs.statSync(copy).nlink, 1);
    refused(await rd('attach', copy), LIMITS(copy));
    refused(await main('attach', copy), LIMITS(copy));
    assert.deepEqual([media(sdir), media(hdir)], [0, 0], '0 files copied');
    assert.deepEqual([(await msgs(BASE, 'R1')).length, (await msgs(BASE, 'R2')).length, (await msgs(ROOT, 'R1')).length], [0, 0, 0], 'nothing posted');

    // J3, R&D and Setup Agent of a project: the rest of the home folder is refused.
    refused(await rd('attach', '~/.zshrc'), LIMITS(zshrc));
    refused(await setup('attach', '~/.zshrc'), LIMITS(zshrc));
    refused(await setup('attach', '~/.ssh/config'), LIMITS(ssh));

    // J3, the Main agent: never the home folder, ORCH_HOME or a state folder (jo and HTTP).
    refused(await main('attach', '~/.ssh/config'), LIMITS(ssh));
    refused(await main('attach', '~/.zshrc'), LIMITS(zshrc));
    res = await raw(ROOT, 'tok-main', { paths: [zshrc] });
    assert.deepEqual([res.status, res.body.error], [400, LIMITS(zshrc)]);
    for (const f of [path.join(home, 'config.json'), path.join(hdir, 'state.json'), path.join(sdir, 'state.json')]) refused(await main('attach', f), LIMITS(f));
    assert.equal((await msgs(ROOT, 'R1')).length, 0, 'nothing posted by the refusals');

    // J2 and J3: from inside proja's repository the Main agent posts to its home thread: a repository file (relative
    // path), a clone file and a temp file. Nothing lands in proja.
    let x = await main('attach', 'README.md', path.join(clone, 'shot.png'), png, '--text', 'three files');
    assert.equal(x.status, 0, x.stderr);
    const hm = (await msgs(ROOT, 'R1')).at(-1);
    assert.deepEqual([hm.from, hm.text, hm.files.map((f) => f.name)], ['rnd', 'three files', ['README.md', 'shot.png', 'a.png']]);
    assert.ok(hm.attachments.every((f) => f.startsWith(path.join(hdir, 'media'))), 'copied into the home media');
    assert.deepEqual([(await msgs(BASE, 'R1')).length, media(sdir)], [0, 0], 'nothing in proja');
    assert.ok(seen.length >= 9, 'every Main agent call went through the proxy');
    assert.deepEqual(seen.filter((u) => u.startsWith('/p/')), [], 'the home token never went to a project address');

    // Its TMPDIR is a temp folder too, and outside every repository (its home folder) it posts to home as well.
    const inTmp = path.join(etmp, 'b.png');
    fs.writeFileSync(inTmp, 'png');
    x = await jo(fakeHome, { JO_HOME_URL: via, JO_PORT: String(proxy.address().port), JO_TOKEN: 'tok-main', JO_RND: 'R1' })('attach', inTmp);
    assert.equal(x.status, 0, x.stderr);
    assert.deepEqual((await msgs(ROOT, 'R1')).at(-1).files.map((f) => f.name), ['b.png']);

    // J2: R&D and Setup Agent sessions of proja still post to their own threads in proja.
    x = await rd('attach', png);
    assert.equal(x.status, 0, x.stderr);
    x = await setup('attach', 'README.md', '--text', 'the readme');
    assert.equal(x.status, 0, x.stderr);
    assert.deepEqual((await msgs(BASE, 'R1')).at(-1).files.map((f) => f.name), ['a.png']);
    const sm = (await msgs(BASE, 'R2')).at(-1);
    assert.deepEqual([sm.text, sm.files.map((f) => f.name)], ['the readme', ['README.md']]);
    assert.equal((await msgs(ROOT, 'R1')).length, 2, 'home thread unchanged');

    // J1, J3: a Main agent answer naming ~/.zshrc and a hard link twice: told once, then posted with the paths as text,
    // no chip (outside the limits it stays text, 1.3.0 F3).
    res = await fetch(`${ROOT}/api/cmd`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'rnd.send', args: { session: 'R1', text: 'what is in my shell setup' } }) });
    assert.equal(res.status, 200, await res.text());
    const ans = await until('the answer', async () => (await msgs(ROOT, 'R1')).find((m) => m.from === 'rnd' && m.text === answer), 90_000) // a ceiling for a loaded machine, not a budget
      .catch(async (e) => { const s = (await state(ROOT)).rnd.sessions[0]; throw new Error(`${e.message}: ${s.status} ${JSON.stringify(s.messages.map((m) => [m.from, m.text]))}`); });
    const prompts = fs.readFileSync(record, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(prompts.length, 2, 'told once');
    assert.equal(prompts[1], `Attach the file instead of naming its path: jo attach ${zshrc}`);
    assert.deepEqual(ans.files ?? [], [], 'no chip');
    assert.deepEqual(ans.attachments ?? [], []);
    assert.equal(media(hdir), 4, 'only the four attached files were copied');
  } finally {
    eng.kill('SIGTERM');
    proxy.close();
    fs.rmSync(t, { recursive: true, force: true });
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
  await noneLeft(home);
});
