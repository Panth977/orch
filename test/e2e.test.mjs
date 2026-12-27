// The whole engine as a process, with a scripted brain, on one project (ORCH_HOME/projects/e2e): The owner's zip to the lead, a question,
// a remark to the product owner, a crash, a developer decision, a QAQC failure, patch 5.0.1,
// Product Knowledge, the engine stopping; then the owner's bug and patch 5.0.2.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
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
      // One try per poll (no retry): a refused start shows at once and the loop sees the engine gone.
      try { if ((await (await request(`http://127.0.0.1:${port}/api/state`, { method: 'GET', headers: {}, ms: 5_000 })).json()).state.engine.pid === eng.pid) return { eng, port, httpsPort }; } catch {}
      await sleep(150);
    }
    eng.kill('SIGTERM');
    await done; // its pid file goes with it: the next start would refuse while it stands
  }
  throw new Error('the scratch engine did not start');
}
// fetch with a new connection each time: a spawnSync (jo) blocks this process for seconds on a loaded machine, the
// engine closes a kept-alive socket meanwhile and the next request got ECONNRESET ("fetch failed", 1.3.1 M497).
// A request the engine could not take (refused, reset, no answer in 30 s) is tried again within one overall limit: 90 s,
// and never past the case's deadline (caseEnd), each try's wait cut to what is left (1.3.3 R2, F159). This file only
// reads (GET), so a retry never sends a command twice. An answer that arrives whole, any status (a 4xx refusal too),
// is never retried: it goes back to the case.
const NET_LIMIT_MS = 90_000;
let caseEnd = Infinity; // set by the case to its deadline
const request = (url, { method, headers, body, ms = 30_000 }) => new Promise((ok, bad) => {
  const r = http.request(url, { method, headers, agent: false, timeout: ms }, (res) => {
    const parts = [];
    res.on('data', (d) => parts.push(d));
    res.on('end', () => { const text = Buffer.concat(parts).toString('utf8'); ok({ ok: res.statusCode < 300, status: res.statusCode, headers: { get: (k) => res.headers[k.toLowerCase()] ?? null }, text: async () => text, json: async () => JSON.parse(text) }); });
    res.on('error', bad);
  });
  r.on('timeout', () => r.destroy(Object.assign(new Error(`no answer in ${ms} ms: ${method} ${url}`), { code: 'ETIMEDOUT' })));
  r.on('error', bad);
  r.end(body);
});
const fetch = async (url, { method = 'GET', headers = {}, body } = {}) => {
  const end = Math.min(Date.now() + NET_LIMIT_MS, caseEnd);
  for (let i = 0; ; i++) {
    try { return await request(url, { method, headers, body, ms: Math.max(1_000, Math.min(30_000, end - Date.now())) }); } catch (e) {
      if (method !== 'GET' || Date.now() + 500 > end) throw e;
      await sleep(Math.min(250 * 2 ** i, 2_000));
    }
  }
};

// One budget for the whole case (1.3.3 R2, F159): at load 250+ in the whole npm test the steps together took more than
// the old 180 s, and the test runner's timeout then said nothing of where. Every wait now shares one deadline, so a
// slow step leaves less to the rest instead of failing on a limit of its own, and a run out of time fails in until()
// with the step and the releases and agents, before the runner's own limit. Each step's time is printed, never asserted.
const BUDGET_MS = 840_000;
test('engine end to end', { timeout: BUDGET_MS + 60_000 }, async (t) => {
  const deadline = caseEnd = Date.now() + BUDGET_MS;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-e2e-'));
  // A scratch repository with a bare "prod" remote: the lead commits, tags and ships there, never in the real one.
  const repo = path.join(dir, 'repo');
  const prod = path.join(dir, 'prod.git');
  const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();
  fs.mkdirSync(repo);
  git(dir, 'init', '-q', '--bare', prod);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'orch@test'); git(repo, 'config', 'user.name', 'orch test');
  fs.writeFileSync(path.join(repo, 'README.md'), 'scratch\n');
  git(repo, 'add', '.'); git(repo, 'commit', '-q', '-m', 'start');
  git(repo, 'remote', 'add', 'origin', prod);
  fs.writeFileSync(path.join(repo, 'stray.txt'), 'another agent is working on this\n'); // must never be committed
  const home = path.join(dir, 'home');
  createProject(home, { id: 'e2e', name: 'E2E', repo, settings: { major: 5, commit: true, qaqcMode: 'full' } }); // both aspects (1.7.0: no mode is Normal)
  const envFor = (p) => {
    const env = { ...process.env, ORCH_HOME: home, JO_PORT: String(p), JO_HTTPS_PORT: '0', JO_CLAUDE_BIN: path.join(HERE, 'brain.mjs'), JO_TICK_MS: '300', JO_BELL_CMD: `echo "$BELL_TEXT" >> '${path.join(dir, 'bell.txt')}'`, JO_URL: `http://127.0.0.1:${p}/p/e2e` };
    delete env.JO_TOKEN; delete env.JO_AGENT; delete env.JO_STATE_DIR; delete env.JO_REPO; delete env.JO_PROJECT; delete env.JO_MEMORY_DIR;
    return env;
  };
  const { eng, port } = await engineOn((p) => spawn(process.execPath, [path.join(HERE, '../lib/engine.mjs')], { env: envFor(p), stdio: 'ignore' }));
  const env = envFor(port);
  const jo = (...a) => execFileSync(process.execPath, [path.join(HERE, '../bin/jo.mjs'), ...a], { env, encoding: 'utf8', timeout: 120_000 });
  const state = async () => (await (await fetch(`${env.JO_URL}/api/state`)).json()).state;
  // Polls every 500 ms: each poll makes the engine serialise the whole state, which a loaded engine also pays for.
  const until = async (what, fn) => {
    const t0 = Date.now();
    while (Date.now() < deadline) { try { const s = await state(); if (fn(s)) { t.diagnostic(`${what}: ${Date.now() - t0} ms (a measurement)`); return s; } } catch {} await sleep(500); }
    const s = await state().catch(() => null);
    throw new Error(`timed out waiting for ${what} (${BUDGET_MS / 1000} s for the whole case)\n${JSON.stringify(s?.releases.map((r) => [r.id, r.stage]))}\n${JSON.stringify(s?.agents.filter((a) => a.status !== 'done').map((a) => [a.id, a.role, a.job, a.status, a.summary]))}`);
  };
  try {
    await until('engine', () => true);
    jo('start');
    jo('setup', 'done', '--summary', 'set up for the test'); // the lead takes work once setup is done (1.2.7 G1)
    const zip = path.join(dir, 'repo.zip');
    fs.writeFileSync(zip, 'PK fake zip');
    jo('chat', 'Build me this product', '--file', zip);
    const s1 = await until('a question in the chat', (s) => s.chat.some((m) => m.kind === 'question'));
    const qid = s1.chat.find((m) => m.kind === 'question').question;
    const q1 = s1.questions.find((q) => q.id === qid);
    assert.equal(q1.form.length, 2, 'one form with every decision');
    assert.match(await (await fetch(`${env.JO_URL}/media/${q1.video}`)).text(), /tsvg player/, 'the question video is served');
    assert.throws(() => jo('answer', qid, '--json', JSON.stringify({ platforms: 'Android and macOS' })), /answer every decision/);
    assert.match(fs.readFileSync(path.join(dir, 'bell.txt'), 'utf8'), new RegExp(`^E2E\\n- ${qid} form: .+\\n$`), 'one ring for the new question: the project, then its need line (1.7.0 N2)');
    jo('answer', qid, '--json', JSON.stringify({ platforms: 'Android and macOS', android: 'Direct APK' }), '--note', 'keep it small');
    // Two agents come to the main room: one stands by, one had to end its run. The owner answers both directly.
    const standing = await until('a developer stands by in the room', (x) => x.talks.some((t) => t.topic === 'Try the shell' && t.asks_at));
    const dev = standing.talks.find((t) => t.topic === 'Try the shell').agent;
    const t0 = Date.now();
    jo('say', dev, 'it opens');
    await until('it leaves with what was settled', (x) => x.talks.some((t) => t.agent === dev && t.status === 'closed'));
    t.diagnostic(`a standing agent answered in ${Date.now() - t0} ms (a measurement, not an assert: 1.3.1 C3)`);
    const away = await until('a developer waits in the room without a run', (x) => x.agents.some((a) => a.talk && a.status === 'waiting'));
    jo('say', away.agents.find((a) => a.talk && a.status === 'waiting').id, 'keep it blue');
    const s = await until('the engine stops after 5.0.1', (x) => x.engine.stopped && x.agents.every((a) => a.status !== 'running'));
    const r = s.releases.find((x) => x.id === '5.0.0');
    const p = s.releases.find((x) => x.id === '5.0.1');
    assert.equal(r.stage, 'patched');
    assert.equal(p.stage, 'achieved');
    assert.equal(p.failures[0].title, 'Cold start 2 s');
    const chat = s.chat.map((m) => m.text).join('\n');
    assert.match(chat, /We expect the roadmap of 1 release\./);
    assert.ok(p.thread.some((m) => /5\.0\.1 is achieved/.test(m.text)), 'achieved goes to the release thread (1.7.0 N4)');
    assert.doesNotMatch(chat, /is achieved/);
    assert.match(chat, /The engine stopped/);
    assert.ok(r.thread.some((m) => m.kind === 'lesson' && m.status === 'resolved'), 'the developer decision became a resolved lesson');
    assert.ok(r.thread.some((m) => /Settled with the owner.*The window opens/.test(m.text)), 'the thread has what the talk settled');
    assert.ok(r.thread.some((m) => /The owner decided.*stays blue/.test(m.text) && m.to === 'product-owner' && m.status === 'resolved'), 'the product owner got the product decision');
    assert.equal(s.agents.find((a) => a.id === dev).runs, 1, 'the talk cost no extra run');
    assert.ok(r.thread.some((m) => m.by === 'task-manager' && m.kind === 'remark' && m.status === 'resolved'));
    assert.ok(s.agents.some((a) => a.task === 'T1' && a.release === '5.0.0' && a.runs === 2), 'the crashed developer was resumed');
    assert.ok(s.agents.every((a) => a.status === 'done'), JSON.stringify(s.agents.filter((a) => a.status !== 'done').map((a) => [a.id, a.role, a.job, a.status, a.summary])));
    const builders = s.agents.filter((x) => x.job === 'build');
    assert.ok(builders.length && builders.every((x) => x.todo?.length === 3 && x.todo.every((t) => t.status === 'done')), JSON.stringify(builders.map((x) => [x.id, x.todo]))); // MGR-57: each agent's own task list
    assert.ok(r.story?.video && p.story?.video, 'every ended release has its story video'); // MGR-57: the task manager tells each release's story
    // 1.7.1 K4: the story is in the release thread only, with its video; never a Lead room message
    assert.ok(r.thread.some((m) => /^The story of 5\.0\.0: 5\.0\.0: /.test(m.text) && m.video === r.story.video), 'the story and its video in the release thread');
    assert.ok(!s.chat.some((m) => m.kind === 'story' || /^How 5\.0\.\d went/.test(m.text)), 'no story message in the Lead room');
    assert.match(r.story.text, /next: 5\.0\.1/);
    // MGR-57: production changes only after QAQC passed: 5.0.0 failed, so its operations never ran; 5.0.1 planned them again and ran them
    assert.ok(r.ops.length && r.ops.every((o) => o.status === 'todo'), JSON.stringify(r.ops));
    assert.ok(!r.stages.deploy, '5.0.0 never reached deploy');
    assert.deepEqual(p.carried_ops.map((o) => `${o.from}/${o.id}`), ['5.0.0/O1', '5.0.0/O2']);
    assert.ok(p.ops.every((o) => o.status === 'done') && p.stages.deploy.ended_at, JSON.stringify(p.ops));
    assert.ok(Date.parse(p.stages.deploy.started_at) >= Date.parse(p.stages.qaqc.ended_at), 'deploy after QAQC');
    assert.ok(Date.parse(p.stages.knowledge.started_at) >= Date.parse(p.stages.deploy.ended_at), 'knowledge after deploy');
    assert.ok(fs.existsSync(path.join(repo, 'knowledge/releases/5.0.0/what-happened.html')) && fs.existsSync(path.join(repo, 'knowledge/releases/5.0.1/what-happened.html')), 'the release documents say what happened');
    // The owner's bug after the stop: start again, QAQC confirms, patch 5.0.2 runs and the engine stops again.
    jo('start');
    jo('chat', 'the dock flickers', '--kind', 'bug');
    const s2 = await until('patch 5.0.2 achieved', (x) => x.releases.some((y) => y.id === '5.0.2' && y.stage === 'achieved') && x.engine.stopped);
    assert.equal(s2.releases.find((y) => y.id === '5.0.2').failures[0].title, 'Dock flickers');
    assert.match(jo('show', '5.0.0'), /Cold start 2 s/);
    // git: every QAQC report taught the developers; the achieved patch is tagged and shipped to the remote
    assert.ok(s.agents.some((x) => x.role === 'developer' && x.job === 'lessons' && x.release === '5.0.0' && x.status === 'done'), 'a developer learned from the 5.0.0 QAQC report');
    assert.deepEqual(r.lessonsDue, []);
    const p501 = s.releases.find((x) => x.id === '5.0.1');
    assert.equal(p501.git.ship.status, 'done', JSON.stringify(p501.git));
    assert.equal(git(prod, 'tag', '--list', 'v5.0.1'), 'v5.0.1');
    const b500 = r.git.build.sha;
    assert.ok(b500, JSON.stringify(r.git));
    assert.match(git(repo, 'show', '--stat', '--format=%s', b500), /E2E 5\.0\.0: [\s\S]*core\/5\.0\.0-T1\.txt/);
    assert.match(git(repo, 'status', '--porcelain'), /\?\? stray\.txt/, 'a file the release does not own stays out of every commit');
    assert.equal(git(prod, 'rev-parse', 'main'), git(repo, 'rev-parse', 'HEAD'));
  } finally {
    eng.kill('SIGTERM');
    if (eng.exitCode == null && eng.signalCode == null) await new Promise((r) => eng.once('exit', r)); // gone before its folder is
  }
});

// 1.7.1 K4 (F190): release.story with the task manager's token puts the story and its video in the release thread
// only: the Lead room (state.chat, which the page counts unread) is unchanged, no bell, and status.md's Last line names
// the release. A paused project: nothing spawns.
test('K4: release.story goes to the release thread only (no Lead room message, no bell)', { timeout: 120_000 }, async () => {
  caseEnd = Infinity;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-k4-'));
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo);
  execFileSync('git', ['init', '-q', repo]);
  const home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ owner: 'Owner', demo: false }, null, 2) + '\n');
  createProject(home, { id: 'proja', name: 'Alpha', repo, settings: { ship: false, commit: false } });
  const sf = path.join(home, 'projects', 'proja', 'state', 'state.json');
  const s0 = JSON.parse(fs.readFileSync(sf, 'utf8'));
  const at = new Date().toISOString();
  s0.setup = { done: true };
  s0.engine = { ...s0.engine, paused: true };
  s0.releases.push({ id: '1.0.0', title: 'Small', kind: 'feature', stage: 'achieved', stages: { achieved: { started_at: at, ended_at: null } }, tasks: [], thread: [], qaqc: [], no_story: true });
  s0.agents.push({ id: 'A1', role: 'task-manager', job: 'story', release: '1.0.0', status: 'running', token: 'tok-tm-k4', runs: 1 });
  s0.chat.push({ id: 'C1', at, from: 'owner', text: 'hello' });
  fs.writeFileSync(sf, JSON.stringify(s0));
  const bell = path.join(dir, 'bell.txt');
  const { eng, port } = await engineOn((p, hp) => spawn(process.execPath, [path.join(HERE, '../lib/engine.mjs')], { env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('JO_'))), ORCH_HOME: home, JO_PORT: String(p), JO_HTTPS_PORT: String(hp), JO_CLAUDE_BIN: path.join(HERE, 'brain.mjs'), JO_TICK_MS: '300', JO_BELL_CMD: `echo "$BELL_TEXT" >> '${bell}'` }, stdio: 'ignore' }));
  const base = `http://127.0.0.1:${port}/p/proja`;
  try {
    const before = (await (await fetch(`${base}/api/state`)).json()).state;
    const bellBefore = fs.existsSync(bell) ? fs.readFileSync(bell, 'utf8') : '';
    const res = await fetch(`${base}/api/cmd`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer tok-tm-k4' }, body: JSON.stringify({ name: 'release.story', args: { release: '1.0.0', text: 'It went fine', video_html: '<html><body>tsvg player</body></html>' } }) });
    assert.equal(res.status, 200, await res.text());
    const after = (await (await fetch(`${base}/api/state`)).json()).state;
    assert.deepEqual(after.chat, before.chat, 'the Lead room is unchanged: no message, so no unread');
    const r = after.releases.find((x) => x.id === '1.0.0');
    const m = r.thread.find((x) => x.text === 'The story of 1.0.0: It went fine');
    assert.ok(m, 'the story in the release thread');
    assert.ok(m.video && m.video === r.story.video, 'with its video (the chip)');
    assert.equal((await fetch(`${base}/media/${m.video}`)).status, 200, 'the video is served');
    const md = path.join(home, 'status.md');
    const end = Date.now() + 10_000;
    while (Date.now() < end && !(fs.existsSync(md) && /\n {2}Last: 1\.0\.0 achieved |\nIdle: Alpha \(1\.0\.0 achieved /.test(fs.readFileSync(md, 'utf8')))) await sleep(100);
    assert.match(fs.readFileSync(md, 'utf8'), /\n {2}Last: 1\.0\.0 achieved |\nIdle: Alpha \(1\.0\.0 achieved /, 'the status Last line names the release');
    await sleep(1500); // a ring would come within a tick
    assert.equal(fs.existsSync(bell) ? fs.readFileSync(bell, 'utf8') : '', bellBefore, 'no bell');
  } finally {
    eng.kill('SIGTERM');
    if (eng.exitCode == null && eng.signalCode == null) await new Promise((r) => eng.once('exit', r));
  }
});
