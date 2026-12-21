// The whole engine as a process, with a scripted brain, on one project (ORCH_HOME/projects/e2e): The owner's zip to the lead, a question,
// a remark to the product owner, a crash, a developer decision, a QAQC failure, patch 5.0.1,
// Product Knowledge, the engine stopping; then the owner's bug and patch 5.0.2.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createProject } from '../lib/projects.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('engine end to end', { timeout: 180_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-e2e-'));
  const port = 47000 + Math.floor(Math.random() * 1000);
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
  createProject(home, { id: 'e2e', name: 'E2E', repo, settings: { major: 5, commit: true } });
  const env = { ...process.env, ORCH_HOME: home, JO_PORT: String(port), JO_HTTPS_PORT: '0', JO_CLAUDE_BIN: path.join(HERE, 'brain.mjs'), JO_TICK_MS: '300', JO_BELL_CMD: `echo "$BELL_TEXT" >> '${path.join(dir, 'bell.txt')}'`, JO_URL: `http://127.0.0.1:${port}/p/e2e` };
  delete env.JO_TOKEN; delete env.JO_AGENT; delete env.JO_STATE_DIR; delete env.JO_REPO; delete env.JO_PROJECT; delete env.JO_MEMORY_DIR;
  const eng = spawn(process.execPath, [path.join(HERE, '../lib/engine.mjs')], { env, stdio: 'ignore' });
  const jo = (...a) => execFileSync(process.execPath, [path.join(HERE, '../bin/jo.mjs'), ...a], { env, encoding: 'utf8' });
  const state = async () => (await (await fetch(`${env.JO_URL}/api/state`)).json()).state;
  const until = async (what, fn, ms = 60_000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { try { const s = await state(); if (fn(s)) return s; } catch {} await sleep(200); }
    const s = await state().catch(() => null);
    throw new Error(`timed out waiting for ${what}\n${JSON.stringify(s?.releases.map((r) => [r.id, r.stage]))}\n${JSON.stringify(s?.agents.filter((a) => a.status !== 'done').map((a) => [a.id, a.role, a.job, a.status, a.summary]))}`);
  };
  try {
    await until('engine', () => true);
    jo('start');
    const zip = path.join(dir, 'repo.zip');
    fs.writeFileSync(zip, 'PK fake zip');
    jo('chat', 'Build me this product', '--file', zip);
    const s1 = await until('a question in the chat', (s) => s.chat.some((m) => m.kind === 'question'));
    const qid = s1.chat.find((m) => m.kind === 'question').question;
    const q1 = s1.questions.find((q) => q.id === qid);
    assert.equal(q1.form.length, 2, 'one form with every decision');
    assert.match(await (await fetch(`${env.JO_URL}/media/${q1.video}`)).text(), /tsvg player/, 'the question video is served');
    assert.throws(() => jo('answer', qid, '--json', JSON.stringify({ platforms: 'Android and macOS' })), /answer every decision/);
    assert.match(fs.readFileSync(path.join(dir, 'bell.txt'), 'utf8'), new RegExp(`^E2E: ${qid}: .+\\n$`), 'one ring for the new question');
    jo('answer', qid, '--json', JSON.stringify({ platforms: 'Android and macOS', android: 'Direct APK' }), '--note', 'keep it small');
    // Two agents come to the main room: one stands by, one had to end its run. The owner answers both directly.
    const standing = await until('a developer stands by in the room', (x) => x.talks.some((t) => t.topic === 'Try the shell' && t.asks_at));
    const dev = standing.talks.find((t) => t.topic === 'Try the shell').agent;
    const t0 = Date.now();
    jo('say', dev, 'it opens');
    await until('it leaves with what was settled', (x) => x.talks.some((t) => t.agent === dev && t.status === 'closed'));
    assert.ok(Date.now() - t0 < 6000, 'a standing agent answers within seconds');
    const away = await until('a developer waits in the room without a run', (x) => x.agents.some((a) => a.talk && a.status === 'waiting'));
    jo('say', away.agents.find((a) => a.talk && a.status === 'waiting').id, 'keep it blue');
    const s = await until('the engine stops after 5.0.1', (x) => x.engine.stopped && x.agents.every((a) => a.status !== 'running'), 120_000);
    const r = s.releases.find((x) => x.id === '5.0.0');
    const p = s.releases.find((x) => x.id === '5.0.1');
    assert.equal(r.stage, 'patched');
    assert.equal(p.stage, 'achieved');
    assert.equal(p.failures[0].title, 'Cold start 2 s');
    const chat = s.chat.map((m) => m.text).join('\n');
    assert.match(chat, /We expect the roadmap of 1 release\./);
    assert.match(chat, /5\.0\.1 is achieved/);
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
    assert.match(chat, /How 5\.0\.0 went: 5\.0\.0: /);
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
    const s2 = await until('patch 5.0.2 achieved', (x) => x.releases.some((y) => y.id === '5.0.2' && y.stage === 'achieved') && x.engine.stopped, 90_000);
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
    await sleep(300);
  }
});
