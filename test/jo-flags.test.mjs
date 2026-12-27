// jo's value flags need a value (1.1.0 S6). `jo project update proja --ship` once stored the ship command "true":
// now every flag the help shows with a value, given alone or followed straight by another flag, is refused before
// anything is sent (a stub engine counts 0 requests), and a scratch engine's project stays as it was. --ship ''
// still removes the project setting; flags with no value (--all) still work alone. The table in bin/jo.mjs covers
// every flag the help header names.
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createProject } from '../lib/projects.mjs';
import { MOVED_KEYS } from '../lib/settings.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const JO = path.join(HERE, '../bin/jo.mjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// A port the system gives (listen on 0 on 0.0.0.0, like the engine), only >= 50000: no test file picks a fixed range
// there, so two files running at once never meet on one (1.3.1 C3). The engine counts as started only when the state
// it serves names its own pid; else it starts again on new ports (another run may have taken one in between).
const freePort = async () => { for (;;) { const p = await new Promise((ok, bad) => { const s = net.createServer(); s.on('error', bad); s.listen(0, '0.0.0.0', () => { const { port } = s.address(); s.close(() => ok(port)); }); }); if (p >= 50_000) return p; } };
/** start(port, httpsPort) spawns the engine; answers { eng, port, httpsPort } once /api/state names eng's pid. */
async function engineOn(start) {
  for (let i = 0; i < 6; i++) {
    const [port, httpsPort] = [await freePort(), await freePort()];
    const eng = start(port, httpsPort);
    let gone = false;
    const done = new Promise((r) => eng.on('exit', () => { gone = true; r(); }));
    const end = Date.now() + 60_000;
    while (!gone && Date.now() < end) {
      try { if ((await (await fetch(`http://127.0.0.1:${port}/api/state`)).json()).state.engine.pid === eng.pid) return { eng, port, httpsPort }; } catch {}
      await sleep(150);
    }
    eng.kill('SIGTERM');
    await done; // its pid file goes with it: the next start would refuse while it stands
  }
  throw new Error('the scratch engine did not start');
}
// fetch with a new connection each time: a spawnSync (jo) blocks this process for seconds on a loaded machine, the
// engine closes a kept-alive socket meanwhile and the next request got ECONNRESET ("fetch failed", 1.3.1 M497).
const fetch = (url, { method = 'GET', headers = {}, body } = {}) => new Promise((ok, bad) => {
  const r = http.request(url, { method, headers, agent: false }, (res) => {
    const parts = [];
    res.on('data', (d) => parts.push(d));
    res.on('end', () => { const text = Buffer.concat(parts).toString('utf8'); ok({ ok: res.statusCode < 300, status: res.statusCode, headers: { get: (k) => res.headers[k.toLowerCase()] ?? null }, text: async () => text, json: async () => JSON.parse(text) }); });
    res.on('error', bad);
  });
  r.on('error', bad);
  r.end(body);
});
const JO_VARS = ['JO_TOKEN', 'JO_AGENT', 'JO_STATE_DIR', 'JO_REPO', 'JO_PROJECT', 'JO_MEMORY_DIR', 'JO_FLAG', 'JO_MAIN', 'JO_URL', 'JO_HOME_URL', 'JO_RND', 'JO_SETUP'];
const cleanEnv = (extra = {}) => { const e = { ...process.env }; for (const k of JO_VARS) delete e[k]; return { ...e, ...extra }; };
const run = (args, env) => {
  try { return { code: 0, out: execFileSync(process.execPath, [JO, ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }), err: '' }; }
  catch (e) { return { code: e.status, out: String(e.stdout), err: String(e.stderr) }; }
};
// The flags the S6 row names, with the command that takes each.
const CASES = [
  ['ship', ['project', 'update', 'proja']], ['major', ['project', 'update', 'proja']], ['commit', ['project', 'update', 'proja']],
  ['knowledge', ['project', 'update', 'proja']], ['name', ['project', 'update', 'proja']], ['repo', ['project', 'update', 'proja']],
  ['paths', ['task', 'add']], ['title', ['task', 'add']],
  ['to', ['lead-message']], ['kind', ['lead-message', '--to', 'projb']], ['file', ['lead-message', '--to', 'projb']], // 1.2.0 R6
];
// The stub engine runs in this process, so jo must run without blocking it.
const runAsync = (args, env) => new Promise((resolve) => execFile(process.execPath, [JO, ...args], { env, encoding: 'utf8' }, (e, out, err) => resolve({ code: e ? e.code : 0, out, err })));
const refusal = (k) => `--${k} needs a value (use --${k} '' to remove it)`;

test('every flag the help header names is in the value table or the bare table', () => {
  const src = fs.readFileSync(JO, 'utf8');
  const header = src.split('\nimport ')[0];
  const list = (name) => JSON.parse(src.match(new RegExp(`const ${name} = (\\[[^\\]]*\\]);`))[1].replace(/'/g, '"'));
  const value = list('VALUE_FLAGS');
  const bare = list('BARE_FLAGS');
  const moved = MOVED_KEYS.map((k) => k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`));
  const named = [...new Set(header.match(/--[a-z][a-z-]*/g).map((f) => f.slice(2)))].filter((f) => f !== 'flag'); // --flag=value: a placeholder (1.4.0 C1)
  for (const f of named) assert.ok(value.includes(f) || bare.includes(f) || moved.includes(f), `--${f} is in neither table`);
  for (const f of ['ship', 'major', 'commit', 'knowledge', 'name', 'repo', 'paths', 'title']) assert.ok(value.includes(f), f);
  for (const f of ['all', 'fix', 'product']) assert.ok(bare.includes(f) && !value.includes(f), f);
});

test('a value flag alone or before another flag is refused before any request', async () => {
  let hits = 0;
  const stub = http.createServer((req, res) => { hits++; res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"result":{}}'); });
  await new Promise((r) => stub.listen(0, '127.0.0.1', r));
  const port = stub.address().port;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-joflags-stub-'));
  const env = cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_HTTPS_PORT: '0', JO_URL: `http://127.0.0.1:${port}/p/proja` });
  try {
    for (const [k, cmd] of CASES) {
      for (const args of [[...cmd, `--${k}`], [...cmd, `--${k}`, '--commit', 'x'], [...cmd, `--${k}`, '--all']]) {
        const r = await runAsync(args, env);
        assert.equal(r.code, 1, args.join(' '));
        assert.equal(r.err.trim(), refusal(k), args.join(' '));
        assert.equal(r.out, '', args.join(' '));
      }
    }
    // The stub answers: a request would have been counted.
    assert.equal((await runAsync(['project', 'update', 'proja', '--ship', 'x'], env)).code, 0);
    assert.equal(hits, 1, 'only the last, valid command reached the stub');
  } finally { stub.close(); fs.rmSync(home, { recursive: true, force: true }); }
});

// 1.4.0 C1: --flag=value is --flag value, one case per row of the C1 table. The stub keeps each request's body.
test('C1: --flag=value is read as --flag value; a bare flag with a value is refused; a positional word keeps its "="', async () => {
  const bodies = [];
  const stub = http.createServer((req, res) => {
    const parts = [];
    req.on('data', (d) => parts.push(d));
    req.on('end', () => { if (req.method === 'POST') bodies.push(JSON.parse(Buffer.concat(parts).toString('utf8'))); res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"result":{},"state":{"releases":[],"agents":[],"questions":[],"roadmap":{}}}'); });
  });
  await new Promise((r) => stub.listen(0, '127.0.0.1', r));
  const port = stub.address().port;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-joflags-c1-'));
  const env = cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_HTTPS_PORT: '0', JO_URL: `http://127.0.0.1:${port}/p/proja` });
  const last = async (args) => { const n = bodies.length; const r = await runAsync(args, env); assert.equal(r.code, 0, `${args.join(' ')}: ${r.err}`); assert.equal(bodies.length, n + 1, args.join(' ')); return bodies.at(-1); };
  try {
    // --from=0.4.0 -> --from 0.4.0
    assert.equal((await last(['setup', 'done', '--from=0.4.0', '--summary', 's'])).args.from, '0.4.0');
    // --why="a=b and more" -> --why "a=b and more" (split at the first "=" only; the shell drops the quotes)
    assert.deepEqual((await last(['release', 'drop', '1.1.0', '--why=a=b and more'])).args, { version: '1.1.0', why: 'a=b and more' });
    // --why= -> --why '' (an empty value); --ship= removes the setting as --ship ''
    assert.equal((await last(['release', 'drop', '1.1.0', '--why='])).args.why, '');
    assert.equal((await last(['project', 'update', 'proja', '--ship='])).args.settings.ship, '');
    // --major=2 -> --major 2
    assert.equal((await last(['project', 'update', 'proja', '--major=2'])).args.settings.major, '2');
    // a flag that takes no value, given one: refused before sending
    const n = bodies.length;
    const bare = await runAsync(['show', '--all=x'], env);
    assert.equal(bare.code, 1);
    assert.equal(bare.err, '--all takes no value\n');
    assert.equal(bodies.length, n, 'nothing sent');
    // a positional word with "=" is unchanged: only words that start with -- split
    assert.equal((await last(['chat', 'a=b'])).args.text, 'a=b');
  } finally { stub.close(); fs.rmSync(home, { recursive: true, force: true }); }
});

// The 1.2.8 probe (L1): jo setup done --from=0.4.0 on a scratch engine stores from 0.4.0.
test('C1: jo setup done --from=0.4.0 stores from 0.4.0', { timeout: 60_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-joflags-from-'));
  const home = path.join(dir, 'home');
  const repo = path.join(dir, 'repos', 'proja');
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  const git = (...a) => execFileSync('git', a, { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_AUTHOR_NAME: 'Owner', GIT_AUTHOR_EMAIL: 'owner@example.invalid', GIT_COMMITTER_NAME: 'Owner', GIT_COMMITTER_EMAIL: 'owner@example.invalid' } });
  git('init', '-q');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
  git('add', 'a.txt');
  git('-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', 'first');
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ owner: 'Owner', demo: false }, null, 2) + '\n');
  createProject(home, { id: 'proja', name: 'Alpha', repo });
  const envFor = (p) => cleanEnv({ ORCH_HOME: home, JO_PORT: String(p), JO_HTTPS_PORT: '0', JO_TICK_MS: '200', JO_BELL_CMD: '', JO_CLAUDE_BIN: path.join(HERE, 'fake-claude.mjs') });
  const { eng, port } = await engineOn((p) => spawn(process.execPath, [path.join(HERE, '../lib/engine.mjs')], { env: envFor(p), stdio: 'ignore' }));
  try {
    const pEnv = { ...envFor(port), JO_URL: `http://127.0.0.1:${port}/p/proja` };
    const r = run(['setup', 'done', '--from=0.4.0', '--summary', 'set up'], pEnv);
    assert.equal(r.code, 0, r.err);
    const s = (await (await fetch(`${pEnv.JO_URL}/api/state`)).json()).state;
    assert.equal(s.setup.from, '0.4.0');
    assert.equal(s.setup.done, true);
  } finally {
    eng.kill();
    await new Promise((r) => eng.once('exit', r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('on a scratch engine: refused flags change nothing, --ship \'\' removes, --all works alone', { timeout: 60_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-joflags-'));
  const home = path.join(dir, 'home');
  const repo = path.join(dir, 'repos', 'proja');
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ owner: 'Owner', demo: false }, null, 2) + '\n');
  createProject(home, { id: 'proja', name: 'Alpha', repo, settings: { ship: 'echo shipped', commit: true } });
  const envFor = (p) => cleanEnv({ ORCH_HOME: home, JO_PORT: String(p), JO_HTTPS_PORT: '0', JO_TICK_MS: '200', JO_BELL_CMD: '', JO_CLAUDE_BIN: path.join(HERE, 'fake-claude.mjs') });
  const { eng, port } = await engineOn((p) => spawn(process.execPath, [path.join(HERE, '../lib/engine.mjs')], { env: envFor(p), stdio: 'ignore' }));
  const env = envFor(port);
  const pjson = path.join(home, 'projects', 'proja', 'project.json');
  const project = () => JSON.parse(fs.readFileSync(pjson, 'utf8'));
  try {
    const before = fs.readFileSync(pjson, 'utf8');
    for (const [k] of CASES.slice(0, 6)) {
      for (const args of [['project', 'update', 'proja', `--${k}`], ['project', 'update', 'proja', `--${k}`, '--commit', 'x']]) {
        const r = run(args, env);
        assert.equal(r.code, 1, args.join(' '));
        assert.equal(r.err.trim(), refusal(k));
      }
    }
    const pEnv = { ...env, JO_URL: `http://127.0.0.1:${port}/p/proja` };
    assert.equal(run(['task', 'add', '--title', 'X', '--paths'], pEnv).err.trim(), refusal('paths'));
    assert.equal(run(['task', 'add', '--title', '--paths', 'lib/'], pEnv).err.trim(), refusal('title'));
    assert.equal((await (await fetch(`${pEnv.JO_URL}/api/state`)).json()).state.tasks?.length ?? 0, 0, 'no task made');
    assert.equal(fs.readFileSync(pjson, 'utf8'), before, 'project.json unchanged');
    const p = project();
    assert.equal([p.name, p.repo, ...Object.entries(p.settings).filter(([k]) => k !== 'commit').map(([, v]) => v)].filter((v) => v === true || v === 'true').length, 0, '0 stored true');
    assert.equal(project().settings.ship, 'echo shipped');
    // S6b: --all alone still works (and keeps the next word positional); --ship '' removes the project setting.
    const shown = run(['show', '--all'], pEnv);
    assert.equal(shown.code, 0, shown.err);
    const removed = run(['project', 'update', 'proja', '--ship', ''], env);
    assert.equal(removed.code, 0, removed.err);
    assert.equal('ship' in project().settings, false, JSON.stringify(project().settings));
    assert.equal(project().settings.commit, true, 'the other project setting stays');
  } finally {
    eng.kill();
    await new Promise((r) => eng.once('exit', r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('jo help and docs/cli.html state the task path rule; docs/release-flow.html names the commit note (S5d)', () => {
  const help = execFileSync(process.execPath, [JO, 'help'], { env: cleanEnv({ ORCH_HOME: os.tmpdir(), JO_PORT: '1' }), encoding: 'utf8' });
  const cli = fs.readFileSync(path.join(HERE, '../docs/cli.html'), 'utf8');
  const texts = [
    'Path "test/page" matches nothing: give an existing file or folder, a new file with its extension, or a new folder ending in /',
    'Path "/x/y" must be inside the repository',
    'Path "web/*.png" has a wildcard: name each file',
  ];
  for (const t of texts) { assert.ok(help.includes(t), `jo help: ${t}`); assert.ok(cli.includes(t), `docs/cli.html: ${t}`); }
  assert.match(help, /an existing file or folder, a new file with its extension, or a new folder\s+ending in \//);
  assert.ok(help.includes("--ship needs a value (use --ship '' to remove it)") && cli.includes("--ship needs a value (use --ship '' to remove it)"));
  assert.ok(fs.readFileSync(path.join(HERE, '../docs/release-flow.html'), 'utf8').includes('Commit: T3 owns test/page, which matches nothing; nothing from it was committed.'));
});

// The old actor kind is read from its one marked line in lib/store.mjs, so this file never holds it.
const OLD_KIND = fs.readFileSync(path.join(HERE, '../lib/store.mjs'), 'utf8').match(/const OLD_OWNER = '([a-z]+)'/)[1];
const OLD_KEYS = [`questions_to_${OLD_KIND}`, `talks_with_${OLD_KIND}`];
// 1.2.0 X9: jo story facts names the owner's questions and talks with the owner's kind; the old two names are gone.
test('jo story facts prints questions_to_owner and talks_with_owner (X9)', async () => {
  const now = new Date().toISOString();
  const state = {
    agents: [{ id: 'A2', role: 'qaqc', release: '1.0.0', cost_usd: 1 }],
    releases: [{ id: '1.0.0', title: 'First', kind: 'major', parent: null, stage: 'achieved', goal: '', doc: null, created_at: now, stages: { build: { started_at: now, ended_at: now } }, thread: [], tasks: [], qaqc: [], later: [] }],
    questions: [{ id: 'Q1', from: 'qaqc', agent: 'A2', release: '1.0.0', status: 'answered', text: 'Which?', answer: 'This' }],
    talks: [{ id: 'K1', agent: 'A2', role: 'qaqc', topic: 'Mail', status: 'closed', outcome: 'ok' }],
  };
  const stub = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ state })); });
  await new Promise((r) => stub.listen(0, '127.0.0.1', r));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-joflags-story-'));
  try {
    const r = await runAsync(['story', 'facts', '1.0.0'], cleanEnv({ ORCH_HOME: home, JO_PORT: '1', JO_HTTPS_PORT: '0', JO_URL: `http://127.0.0.1:${stub.address().port}/p/proja` }));
    assert.equal(r.code, 0, r.err);
    const f = JSON.parse(r.out);
    assert.deepEqual(f.questions_to_owner.map((q) => q.id), ['Q1']);
    assert.deepEqual(f.talks_with_owner.map((t) => t.id), ['K1']);
    assert.ok(!OLD_KEYS.some((k) => r.out.includes(k)));
  } finally { stub.close(); fs.rmSync(home, { recursive: true, force: true }); }
  for (const dir of ['bin', 'docs', 'lib', 'test']) {
    for (const f of fs.readdirSync(path.join(HERE, '..', dir), { recursive: true }).filter((x) => /\.(mjs|js|html|md)$/.test(x))) {
      const src = fs.readFileSync(path.join(HERE, '..', dir, f), 'utf8');
      assert.ok(!OLD_KEYS.some((k) => src.includes(k)), `${dir}/${f}`);
    }
  }
});

// 1.7.1 K3 (F189): jo setup done and jo project update with --qaqc-mode or --test ask the scope's /api/state first; an
// engine that has not loaded 1.7.x (no qaqcModes: true) gets nothing: exit 1, one line, no command sent. A stub
// stands in for the engine: it answers GET /api/state with or without qaqcModes and keeps every other request.
test('K3: --qaqc-mode and --test on an engine before 1.7.x are refused before anything is sent; on 1.7.x they are sent', async () => {
  const SETUP_OLD = '--qaqc-mode and --test need the restarted orch. Run jo setup done without them; the owner sets the QAQC mode and test command in project Settings > QAQC after the restart.';
  const UPDATE_OLD = '--qaqc-mode and --test need the restarted orch. Set them in project Settings > QAQC after the restart.';
  let modes = false;
  const sent = [];
  const gets = [];
  const stub = http.createServer((req, res) => {
    const parts = [];
    req.on('data', (d) => parts.push(d));
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.method === 'GET' && /\/api\/state$/.test(req.url)) { gets.push(req.url); return res.end(JSON.stringify({ scope: 'project', ...(modes ? { qaqcModes: true } : {}), state: { engine: {} } })); }
      sent.push({ url: req.url, body: JSON.parse(Buffer.concat(parts).toString('utf8') || '{}') });
      res.end('{"result":{}}');
    });
  });
  await new Promise((r) => stub.listen(0, '127.0.0.1', r));
  const port = stub.address().port;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-joflags-k3-'));
  const env = cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_HTTPS_PORT: '0', JO_URL: `http://127.0.0.1:${port}/p/alpha`, JO_TOKEN: 'tok-setup' });
  const setup = ['setup', 'done', '--major', '1', '--qaqc-mode', 'normal', '--test', 'npm test', '--summary', 'x'];
  const updates = [['project', 'update', 'alpha', '--qaqc-mode', 'full'], ['project', 'update', 'alpha', '--test', 'npm test']];
  try {
    for (const args of [setup, ['setup', 'done', '--major', '1', '--qaqc-mode', 'normal', '--summary', 'x'], ['setup', 'done', '--major', '1', '--test', 'npm test', '--summary', 'x']]) {
      const r = await runAsync(args, env);
      assert.equal(r.code, 1, args.join(' '));
      assert.equal(r.err, `${SETUP_OLD}\n`, 'exactly one line');
      assert.equal(r.out, '');
    }
    for (const args of updates) {
      const r = await runAsync(args, env);
      assert.equal(r.code, 1, args.join(' '));
      assert.equal(r.err, `${UPDATE_OLD}\n`);
    }
    assert.deepEqual(sent, [], 'no command reached the engine');
    assert.ok(gets.includes('/p/alpha/api/state') && gets.includes('/api/state'), 'setup done asks its project, project update asks home');
    // without the two flags nothing changes: sent at once
    assert.equal((await runAsync(['setup', 'done', '--major', '1', '--summary', 'x'], env)).code, 0);
    assert.deepEqual(sent.map((x) => [x.url, x.body.name, x.body.args.qaqcMode]), [['/p/alpha/api/cmd', 'setup.done', undefined]]);
    // a 1.7.x engine: sent as 1.7.0 M2, M3
    modes = true;
    sent.length = 0;
    assert.equal((await runAsync(setup, env)).code, 0);
    for (const args of updates) assert.equal((await runAsync(args, env)).code, 0, args.join(' '));
    assert.deepEqual(sent.map((x) => [x.url, x.body.name]), [['/p/alpha/api/cmd', 'setup.done'], ['/api/cmd', 'project.update'], ['/api/cmd', 'project.update']]);
    assert.deepEqual([sent[0].body.args.qaqcMode, sent[0].body.args.test], ['normal', 'npm test']);
    assert.deepEqual(sent[1].body.args.settings, { qaqcMode: 'full' });
    assert.deepEqual(sent[2].body.args.settings, { test: 'npm test' });
  } finally { stub.close(); fs.rmSync(home, { recursive: true, force: true }); }
  // No engine at all: as for any command (not the K3 line).
  const gone = await runAsync(setup, cleanEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_HTTPS_PORT: '0', JO_URL: `http://127.0.0.1:${port}/p/alpha` }));
  assert.equal(gone.code, 1);
  assert.match(gone.err, /^The engine is not answering at /);
});
