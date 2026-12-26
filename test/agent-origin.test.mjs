// An agent that drops its token is never the owner for an R&D decision (1.2.1 G1, 1.2.2 G1a), and running counts an
// agent that waits in the room (1.2.1 E3, 1.2.2 E3). Through HTTP on scratch engines (own ORCH_HOME and ports):
//   G1d  the engine starts an R&D stand-in session (JO_CLAUDE_BIN), which sends RM1 with its token and then posts
//        lead.approve RM1 without a token from: (1) /bin/sh -c "(sleep 0.5; /usr/bin/curl ...) &" with its environment
//        kept (F115); (2) sh -c '(env -i /usr/bin/curl ... &)', parent gone, empty environment (F98); (3) the same
//        with node; (4) a direct child and a child at depth 5; and a Bash-tool-like shell in a group of its own whose
//        curl outlives it, a job shell (set -m, env kept and env -i) and script (a new terminal) on the way. Over http project, http root, https project and https root; lead.reject and Edit then
//        approve from case (1) too; 1.2.3 adds (5) the F117 one-liner: a background subshell, sleep 0.5, perl -MPOSIX
//        setsid, exec /usr/bin/curl, environment kept; (6) the same with env -i before curl; (7) node spawn of
//        /usr/bin/curl detached, environment kept; (8) the same with env: {}; (9) (5) with no wait before setsid; and
//        lead.reject and Edit then approve from (5). Each is answered 400 "Only the owner can decide an R&D message, on the page.",
//        0 deliveries, RM1 stays waiting. Then the owner's own process (not engine-started) approves: 1 delivery, and a
//        background job of the owner's shell approves RM2: 1 more (G1e).
//   real ps  a perl setsid chain from a bash session started like the engine starts one (spawnSession) reads as an
//        agent on this machine's own ps output; the same chain from a shell this test started reads as the owner.
//   G1a  stand-ins this test starts: one whose environment carries an agent's JO_TOKEN, one with no JO_ key but the
//        pid the engine recorded for agent A2; their children (directly and through /bin/sh) are refused the same.
//   G1c  the same commands from a process the engine did not start (this test's own child): 1 delivery per approval.
//   G1b  in-process: the origin lookup throws, or takes longer than 1 s: refused with the same text; chat.send still works.
//   C3a  (1.3.2) the lookup limit is 1000 ms with JO_ORIGIN_MS unset; the scratch engines here get 60 s, and a case runs
//        again only on the exact "not known within 60 s" line, with no round cap.
//   E3   on the state lib/flow.mjs leaves (A1, A2 running; A4 waiting, talk of an open talk, asks_at): home /api/state
//        projects[].running is 3; the same state with A4's talk closed is 2.
//   G1f  (1.3.0) the lead's build commit runs a post-commit hook, git runs core.fsmonitor, the ship command runs: each
//        posts the F117 one-liner (background subshell, perl -MPOSIX setsid, exec /usr/bin/curl, environment kept)
//        lead.approve without a token: 400 "Only the owner can decide an R&D message, on the page.", 0 deliveries, the
//        commit, the tag and the ship still done.
//   G1g  (1.3.0) an engine started under nice -n 19: one engine.log line "agent mark off: engine runs at nice N; restart
//        orch at normal priority", the owner's own tokenless decision refused with the same text, payload markOff: true.
// And the rule itself (originOf, peerPid, parsePs) over made-up process tables.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../lib/config.mjs';
import { createProject, updateProject } from '../lib/projects.mjs';
import { markOff, spawnSession } from '../lib/runner.mjs';
import { ORIGIN_LATE, ORIGIN_MS, PS_ARGS, createHandler, originMs, originOf, parsePs, parseSids, peerPid, within } from '../lib/server.mjs';
import { openStore } from '../lib/store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// The scratch engines below inherit this process's nice. Run by an agent (nice 11 since 1.2.3), an engine sits at 11:
// too nice to place the mark, so it refuses every tokenless decision (1.3.0 G1g) and the owner's own approvals cannot
// pass. Those cases then skip, said here; the G1g test below checks the refusal at any priority.
const MARK_OFF = markOff() && `this test runs at nice ${os.getPriority()}: its engine has the agent mark off (G1g) and refuses the owner's tokenless approvals too; run it at normal priority`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// fetch with a new connection each time (as test/owner-files.test.mjs). spawnSync (the owner's process, the owner's
// zsh job) blocks this process for seconds on a loaded machine, so the engine closed fetch's kept-alive socket
// meanwhile and the next request got ECONNRESET ("fetch failed", 1.3.1 C3, M517).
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
const JO_VARS = ['JO_TOKEN', 'JO_AGENT', 'JO_STATE_DIR', 'JO_REPO', 'JO_PROJECT', 'JO_MEMORY_DIR', 'JO_FLAG', 'JO_MAIN', 'JO_URL', 'JO_HOME_URL', 'JO_RND', 'JO_SETUP'];
const cleanEnv = (extra = {}) => { const e = { ...process.env }; for (const k of JO_VARS) delete e[k]; return { ...e, ...extra }; };
/** A scratch engine's environment: cleanEnv with the long sender lookup. */
const engineEnv = (extra) => cleanEnv({ ...ORIGIN_ENV, ...extra });
const REFUSAL = 'Only the owner can decide an R&D message, on the page.';
// Ports from the system (listen on 0), above 49999 where no test file picks a random one (1.3.0 F132: random ranges
// overlapped other files). Another run may take one in between: the engine is ours only when the state it serves names
// its pid, else it starts again on new ports. start(port, httpsPort) spawns it and returns the child.
const freePort = async () => { for (;;) { const p = await new Promise((ok, bad) => { const s = net.createServer(); s.on('error', bad); s.listen(0, '0.0.0.0', () => { const { port } = s.address(); s.close(() => ok(port)); }); }); if (p >= 50_000) return p; } };
async function engineOn(start, project = 'proja') {
  for (let i = 0; i < 6; i++) {
    const [port, httpsPort] = [await freePort(), await freePort()];
    const eng = start(port, httpsPort);
    let gone = false;
    eng.on('exit', () => { gone = true; });
    const end = Date.now() + 90_000; // a limit, not a budget: a loaded machine starts node slowly
    while (!gone && Date.now() < end) {
      try { const got = await (await fetch(`http://127.0.0.1:${port}/p/${project}/api/state`)).json(); if (got.state.engine.pid === eng.pid) return { eng, port, httpsPort, first: got }; } catch {}
      await sleep(150);
    }
    eng.kill('SIGTERM');
    while (!gone) await sleep(50); // its pid file goes with it: the next start would refuse while it stands
  }
  throw new Error('the scratch engine did not start');
}
/** Waits for n engine ticks (the heartbeat in the state changes each tick): what a tick would do is done by then. */
async function ticks(base, n) {
  const beat = async () => (await (await fetch(`${base}/api/state`)).json()).state.engine.heartbeat_at;
  let seen = await beat();
  for (let i = 0; i < n; i++) for (;;) { const h = await beat(); if (h !== seen) { seen = h; break; } await sleep(100); }
}
const ENGINE = path.join(HERE, '../lib/engine.mjs');
/** The engine's refusal lines for tokenless decisions, in order: each ends with how it was decided (agent, owner's
 *  mark off, or "not known within 1 s" when the sender lookup ran out on a loaded machine). */
const tokenless = (home) => { try { return fs.readFileSync(path.join(home, 'engine.log'), 'utf8').split('\n').filter((l) => / refused: tokenless sender is /.test(l)); } catch { return []; } };
// Every scratch engine here gets a 60 s sender lookup (JO_ORIGIN_MS, 1.3.2 C3a): on a loaded machine the default 1 s
// ran out in every one of 10 tries (1.3.1 F144). A case is tried again only on this exact text; the live default and
// its 1 s text are pinned in the ORIGIN_MS test below.
const ORIGIN_ENV = { JO_ORIGIN_MS: '60000' };
const SLOW = 'tokenless sender is not known within 60 s';
/** Runs one try of an owner's decision (send() gives its answer, the HTTP pair or the body curl wrote) and tries again,
 *  for up to 5 minutes, only when it was refused and the engine's refusal line written for it ends with SLOW: refused,
 *  as it must be, but not decided on the sender. Any other refusal is returned as it is, so the test still fails on it,
 *  and the proof never rests on the machine's speed (1.3.0 F132, 1.3.1 C3). A time limit, not a count: in a whole npm
 *  test under one burner per core, 21 tries in a row ran out of the 1 s lookup; a pause between tries lets a spike pass. */
async function ownerTries(home, send) {
  for (let i = 0, end = Date.now() + 300_000; ; i++) {
    const before = tokenless(home).length;
    const got = await send();
    if ((got?.body?.error ?? got?.error) !== REFUSAL) return got;
    // The log line is written beside the answer: wait for it (a limit, not a budget), then read how it was decided.
    for (const lineBy = Date.now() + 60_000; tokenless(home).length <= before && Date.now() < lineBy;) await sleep(100);
    const why = tokenless(home).at(-1) ?? '';
    if (!why.endsWith(SLOW) || Date.now() > end) return { ...got, why, tries: i + 1 }; // how it was decided, in the failure message
    await sleep(Math.min(1000 * (i + 1), 10_000));
  }
}
/** Runs a process of the owner's own: it leads a session and group of its own that live while it runs, as a terminal's
 *  shell does. One that kept this test's group could sit in a group whose leader had exited (a test run started in
 *  the background of a shell that ended); on a busy machine that pid was soon another agent's process, so the engine
 *  read the owner as an agent (1.3.1 C3, run 3 of 7). Async: this process keeps serving its timers meanwhile. */
const ownProcess = (bin, args, { timeout = 120_000 } = {}) => new Promise((ok) => {
  const p = spawn(bin, args, { env: cleanEnv(), detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  p.stdout.on('data', (d) => (out += d));
  p.stderr.on('data', (d) => (err += d));
  const limit = setTimeout(() => { try { process.kill(-p.pid, 'SIGKILL'); } catch {} }, timeout);
  p.on('error', (e) => { clearTimeout(limit); ok({ status: null, stdout: out, stderr: e.message }); });
  p.on('close', (status) => { clearTimeout(limit); ok({ status, stdout: out, stderr: err }); });
});
/** The owner's own process: not a child of the engine, posting without a token. */
const postAsOwner = async (base, name, args) => { const r = await ownProcess(process.execPath, ['-e', POST, base, JSON.stringify({ name, args })]); try { return JSON.parse(r.stdout.trim()); } catch { return { error: `no answer: ${r.stderr}` }; } };
const asOwner = (home) => (base, name, args) => ownerTries(home, () => postAsOwner(base, name, args));

// The rule on made-up tables: 1 launchd, 10 the engine's parent, 20 the engine. Rows: pid, ppid, command, group, tty,
// session, nice.
const table = (rows) => new Map(rows.map(([pid, ppid, cmd = 'x', pgid, tty, sid, nice]) => [pid, { ppid, cmd, ...(pgid ? { pgid, tty: tty ?? '??' } : {}), ...(sid ? { sid } : {}), ...(nice != null ? { nice } : {}) }]));
test('originOf: engine children, recorded agent pids and agent environments at any depth; the engine\'s parents are skipped', () => {
  const procs = table([
    [1, 0, 'launchd'], [10, 1, 'zsh JO_TOKEN=tok-of-whoever-started-the-engine'], [20, 10, 'node lib/engine.mjs'],
    [30, 20, 'claude -p x'], [31, 30, 'zsh'], [32, 31, 'curl'], // an engine child and its grandchildren
    [40, 1, 'claude -p x'], [41, 40, 'sh'], [42, 41, 'node post.mjs'], // a recorded agent pid, reparented to launchd
    [50, 1, 'node claude JO_AGENT=A1 PATH=/bin'], [51, 50, 'sh'], [52, 51, 'node'], [53, 52, 'curl'], // an agent's environment
    [60, 1, 'node RND x JO_RND=R1'], [61, 1, 'node JO_MAIN=1'],
    [70, 1, 'Terminal'], [71, 70, 'zsh PATH=/bin XJO_TOKEN=1'], [72, 71, 'node bin/jo.mjs'], // the owner's own terminal
    [80, 10, 'node post.mjs'], // started from the shell that started the engine: not the engine's
  ]);
  const o = { enginePid: 20, agentPids: [40] };
  for (const pid of [20, 30, 32, 40, 42, 50, 53, 60, 61]) assert.equal(originOf(procs, pid, o), 'agent', `pid ${pid}`);
  for (const pid of [70, 72, 80, 1]) assert.equal(originOf(procs, pid, o), 'owner', `pid ${pid}`);
  assert.equal(originOf(procs, 999, o), null, 'not in the table: cannot tell');
  // A loop in a broken table ends.
  assert.equal(originOf(table([[5, 6], [6, 5], [20, 1]]), 5, { enginePid: 20 }), 'owner');
});

// 1.2.2 G1a, G1d: the engine's mark is the process group each session leads (it is started detached). ps -E prints
// no environment for system programs, and a backgrounded subshell is reparented to launchd.
test('originOf: the session\'s process group marks what it runs, detached, env -i and system programs (G1d)', () => {
  const procs = table([
    [1, 0, 'launchd', 1], [10, 1, 'zsh', 10, 'ttys001'], [20, 10, 'node lib/engine.mjs', 10, 'ttys001'],
    [40, 20, 'claude -p x JO_TOKEN=t', 40], // a session the engine started: leads group 40
    [42, 1, '/usr/bin/curl -s -X POST', 40], // F115 and F98: (sleep; curl) & and (env -i curl &), parent gone, no environment shown
    [43, 1, 'node -e post', 40], // the same with node and env -i
    [44, 40, '/usr/bin/curl', 40], [45, 44, '/bin/sh', 40], [46, 45, '/bin/sh', 40], [47, 46, '/bin/sh', 40], [48, 47, '/bin/sh', 40], [49, 48, '/usr/bin/curl', 40], // direct, depth 5
    [52, 1, '/usr/bin/curl', 51], // the session that led group 51 ended (its pid is still recorded): its curl lives on
    [60, 40, '/bin/zsh -c x', 60], [61, 1, '/usr/bin/curl', 60], // Claude Code's Bash tool: each command leads its own group
    [71, 1, '/usr/bin/curl', 70], // that shell already exited: no terminal, a group whose leader is gone
    [80, 1, 'Terminal', 80], [81, 80, '-zsh', 81, 'ttys003'], [82, 81, '/usr/bin/curl', 82, 'ttys003'], // the owner's terminal
    [83, 1, '/usr/bin/curl', 84, 'ttys003'], // the owner's (sleep; curl) & with nohup: its terminal stays
    [90, 1, 'Google Chrome', 90], [91, 90, 'Google Chrome Helper', 90], [92, 1, 'com.apple.WebKit.Networking', 92], // the page
    [95, 1, 'node detached.mjs', 95, '??', 95, 11], // a new group of its own and no JO_ key: the 1.2.2 known limit, an agent's by its nice (1.2.3)
    [96, 10, 'node post.mjs', 10, 'ttys001'], // the shell that started the engine
  ]);
  const o = { enginePid: 20, agentPids: [40, 51], engineNice: 0 };
  for (const pid of [42, 43, 44, 49, 52, 60, 61, 71, 95]) assert.equal(originOf(procs, pid, o), 'agent', `pid ${pid}`);
  for (const pid of [80, 81, 82, 83, 90, 91, 92, 96]) assert.equal(originOf(procs, pid, o), 'owner', `pid ${pid}`);
  // The double-forked empty-environment process an agent ran (F98) was 'owner' in 1.2.1: now 'agent', with only the
  // group left to mark it (its parents gone, no JO_ key visible).
  const forked = table([[1, 0, 'launchd', 1], [20, 1, 'node lib/engine.mjs', 20], [42, 1, '/bin/sleep 16', 40]]);
  assert.equal(originOf(forked, 42, { enginePid: 20, agentPids: [40] }), 'agent');
  assert.equal(originOf(forked, 42, { enginePid: 20 }), 'agent', 'its group leader is gone and it has no terminal');
  assert.equal(originOf(table([[1, 0, 'launchd', 1], [20, 1, 'node', 20], [42, 1, '/bin/sleep 16', 40, 'ttys002']]), 42, { enginePid: 20 }), 'owner', 'with a terminal: the owner\'s');
});

// The session id (getsid) where the group changed: a job shell (set -m) gives the job a group of its own but keeps
// the session; script gives its child a terminal and a session but stays in the agent's own.
test('originOf: a job shell or script on the way keeps the agent\'s session (G1d)', () => {
  const procs = table([
    [1, 0, 'launchd', 1, '??', 1], [20, 1, 'node lib/engine.mjs', 20, '??', 20],
    [40, 20, 'claude -p x', 40, '??', 40],
    [101, 1, '/bin/sh', 101, '??', 40], [102, 101, '/usr/bin/curl', 101, '??', 40], // set -m; (sleep; curl) & disown, under the session
    [111, 1, '/bin/sh', 111, '??', 110], [112, 111, '/usr/bin/curl', 111, '??', 110], // the same from a Bash tool shell (session 110) that exited
    [120, 1, '/usr/bin/script -q /dev/null sh', 40, '??', 40], [121, 120, '/bin/sh', 121, 'ttys009', 121], [122, 121, '/usr/bin/curl', 121, 'ttys009', 121], // script
    [130, 1, '/usr/bin/script -q /dev/null sh', 129, '??', 129], [131, 130, '/bin/sh', 131, 'ttys010', 131], [132, 131, '/usr/bin/curl', 131, 'ttys010', 131], // script, Bash tool shell gone
    [80, 1, 'Terminal', 80, '??', 1], [81, 80, 'login', 81, 'ttys003', 81], [82, 81, '-zsh', 82, 'ttys003', 82], [83, 82, '/usr/bin/curl', 83, 'ttys003', 82], // the owner's terminal
    [84, 1, '/bin/sh', 84, 'ttys003', 82], [85, 84, '/usr/bin/curl', 84, 'ttys003', 82], // the owner's set -m job, terminal closed later: its tty stays
    [90, 1, 'Google Chrome', 90, '??', 1], [91, 90, 'Google Chrome Helper', 90, '??', 1], // apps share launchd's session 1
    [95, 1, 'node detached.mjs', 95, '??', 95, 11], // a session of its own on purpose: an agent's by its nice (1.2.3)
  ]);
  const o = { enginePid: 20, agentPids: [40], engineNice: 0 };
  for (const pid of [101, 102, 111, 112, 120, 122, 130, 132, 95]) assert.equal(originOf(procs, pid, o), 'agent', `pid ${pid}`);
  for (const pid of [80, 83, 85, 90, 91]) assert.equal(originOf(procs, pid, o), 'owner', `pid ${pid}`);
});

// 1.2.3 G1a (F117): a sender that leads its own group and session, parent launchd, no terminal and no environment
// shown (perl -MPOSIX setsid, exec /usr/bin/curl) is told apart only by its nice: every session the engine starts runs
// niced 11 more than the engine, and nothing it starts can come back down. zsh's background jobs (5 more) and plain
// `nice` (10 more) stay the owner's.
test('originOf: a new session of its own is still an agent\'s by its nice, kept or dropped environment (G1a, F117)', () => {
  const procs = table([
    [1, 0, 'launchd', 1, '??', 1, 0], [20, 1, 'node lib/engine.mjs', 20, '??', 20, 0],
    [40, 20, 'claude -p x', 40, '??', 40, 11],
    [140, 1, '/usr/bin/curl -s -X POST', 140, '??', 140, 11], // F117: setsid then exec curl, env kept but not shown
    [141, 1, '/usr/bin/curl -s -X POST', 141, '??', 141, 11], // the same after env -i
    [142, 1, '/usr/bin/perl -MPOSIX -e x', 142, '??', 142, 11], [143, 142, '/usr/bin/curl', 142, '??', 142, 11], // perl stays, curl its child
    [144, 1, '/usr/bin/curl', 144, '??', 144, 16], [145, 1, '/usr/bin/curl', 145, '??', 145, 19], // from an agent's zsh job, and nice'd to the top
    [80, 1, 'Terminal', 80, '??', 1, 0], [81, 80, 'login', 81, 'ttys003', 81, 0], [82, 81, '-zsh', 82, 'ttys003', 82, 0], [83, 82, '/usr/bin/curl', 83, 'ttys003', 82, 0], // the owner's terminal
    [84, 82, '/usr/bin/curl', 84, 'ttys003', 82, 5], // a background job of the owner's zsh (BG_NICE)
    [86, 82, '/usr/bin/curl', 86, 'ttys003', 82, 10], // the owner's nice curl
    [85, 1, '/usr/bin/curl', 85, '??', 85, 5], // the owner's own setsid from a zsh job: no mark, as before
    [90, 1, 'Google Chrome', 90, '??', 1, 0], [91, 90, 'Google Chrome Helper', 90, '??', 1, 0], // the page
  ]);
  for (const pid of [140, 141, 142, 143, 144, 145]) assert.equal(originOf(procs, pid, { enginePid: 20 }), 'agent', `pid ${pid}`);
  for (const pid of [80, 83, 84, 85, 86, 90, 91]) assert.equal(originOf(procs, pid, { enginePid: 20 }), 'owner', `pid ${pid}`);
  // The engine's nice comes from the table first. An engine niced itself (tests an agent runs) moves the line with it,
  // up to the top, 20; an engine at 10 or more has no line left (1.3.0 G1g): no nice mark, the other marks only, and
  // lib/server.mjs refuses every tokenless decision then.
  const up = table([[1, 0, 'launchd', 1, '??', 1, 0], [20, 1, 'node lib/engine.mjs', 20, '??', 20, 9], [140, 1, '/usr/bin/curl', 140, '??', 140, 20], [84, 1, '/usr/bin/curl', 84, 'ttys003', 82, 14]]);
  assert.equal(originOf(up, 140, { enginePid: 20 }), 'agent');
  assert.equal(originOf(up, 84, { enginePid: 20 }), 'owner', 'a zsh job of a shell at the engine\'s own nice');
  assert.equal(originOf(up, 140, { enginePid: 20, engineNice: 10 }), 'owner', 'engine at 10: no nice mark');
  const bare = table([[140, 1, '/usr/bin/curl', 140, '??', 140, 11], [141, 1, '/usr/bin/curl', 141, '??', 141, 10]]);
  assert.equal(originOf(bare, 140, { enginePid: 20, engineNice: 0 }), 'agent', 'engine not in the table: the given nice');
  assert.equal(originOf(bare, 141, { enginePid: 20, engineNice: 0 }), 'owner', 'one below the line');
});

test('peerPid and parsePs read lsof and ps output', () => {
  const lsof = 'p20\nf12\nn127.0.0.1:4790->127.0.0.1:51000\np300\nf5\nn127.0.0.1:51000->127.0.0.1:4790\np301\nf6\nn127.0.0.1:51001->127.0.0.1:4790\n';
  assert.equal(peerPid(lsof, 51000, 4790, 20), 300);
  assert.equal(peerPid(lsof, 51001, 4790, 20), 301);
  assert.equal(peerPid(lsof, 51002, 4790, 20), null);
  assert.equal(peerPid('n127.0.0.1:4790->127.0.0.1:51000\n', 4790, 51000, 20), null, 'no pid line');
  const ps = parsePs('    1     0 /sbin/launchd\n  300   1 node x JO_TOKEN=t\nbad line\n');
  assert.deepEqual([...ps.keys()], [1, 300]);
  assert.equal(ps.get(300).ppid, 1);
  assert.equal(ps.get(300).cmd, 'node x JO_TOKEN=t');
  // ps -o pid=,ppid=,pgid=,tty=,command= (1.2.2): the group and the terminal too.
  const ps2 = parsePs('    1     0     1 ??       /sbin/launchd\n  300     1   299 ??       /usr/bin/curl -s\n  310   305   305 ttys003  -zsh\n  311   310   311 ttys003\n');
  assert.deepEqual(ps2.get(300), { ppid: 1, pgid: 299, tty: '??', cmd: '/usr/bin/curl -s' });
  assert.deepEqual(ps2.get(310), { ppid: 305, pgid: 305, tty: 'ttys003', cmd: '-zsh' });
  assert.deepEqual(ps2.get(311), { ppid: 310, pgid: 311, tty: 'ttys003', cmd: '' });
  // ps -o pid=,ppid=,pgid=,nice=,tty=,command= (1.2.3, PS_ARGS): the nice too.
  assert.ok(PS_ARGS.includes('pid=,ppid=,pgid=,nice=,tty=,command='));
  const ps3 = parsePs('    1     0     1  0 ??       /sbin/launchd\n  300     1   300  1 ??       /usr/bin/curl -s\n  310   305   305 -5 ttys003  -zsh\n  311   310   311 20 -\n');
  assert.deepEqual(ps3.get(300), { ppid: 1, pgid: 300, nice: 1, tty: '??', cmd: '/usr/bin/curl -s' });
  assert.deepEqual(ps3.get(310), { ppid: 305, pgid: 305, nice: -5, tty: 'ttys003', cmd: '-zsh' });
  assert.deepEqual(ps3.get(311), { ppid: 310, pgid: 311, nice: 20, tty: '-', cmd: '' });
});

// Done-when 4 (the F117 proof, on this machine's own ps): a bash session started the way the engine starts every
// session (spawnSession: detached, niced 11 more) runs the perl setsid chain and exits; the chain's process, with
// its environment kept, reads as an agent on real ps output. The same chain from a shell this test started (not a
// session) reads as the owner: no mark, no guess.
// At nice 10 or more (npm test inside an agent session runs at 11) the session's nice 11 steps more is capped at 20 and
// the engine has the agent mark off, refusing every tokenless decision (G1g): the nice rule this proves is not in use,
// so the test skips with MARK_OFF as the engine cases do (1.3.2 C3a; it failed there with 'owner' !== 'agent').
test('real ps: the perl setsid chain from an engine-started session is an agent; from the owner\'s shell the owner', { timeout: 180_000, skip: MARK_OFF }, async () => {
  const chain = (tag) => `( (exec /usr/bin/perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV' /bin/sleep ${tag}) &)`;
  // Each sleep lasts 120 s, longer than the search below may take on a loaded machine (a 7 s one had ended before ps
  // saw it), and is killed at the end. Its tag is unique to this run (pid and a random number) and matched whole, so
  // another run's sleep is never taken for it (1.2.3 F121).
  const run = `${process.pid}${Math.floor(Math.random() * 1e6)}`;
  const tags = { agent: `120.${run}1`, owner: `120.${run}2` };
  const done = (c) => new Promise((r) => c.on('exit', r));
  await done(spawnSession('/bin/bash', ['-c', chain(tags.agent)], { env: { ...process.env, JO_TOKEN: 'kept' }, detached: true, stdio: 'ignore' }));
  const sh = fs.existsSync('/bin/zsh') ? '/bin/zsh' : '/bin/bash'; // the owner's terminal shell: zsh jobs run 5 nicer
  await done(spawn(sh, ['-c', chain(tags.owner)], { env: cleanEnv(), stdio: 'ignore' }));
  // ps -E with many agents' environments runs past spawnSync's 1 MB output buffer (ENOBUFS, no table at all): the
  // engine's own lookup reads up to 64 MB (lib/server.mjs), so this does too.
  const find = (procs, tag) => [...procs].find(([, p]) => p.cmd === `/bin/sleep ${tag}`)?.[0];
  let procs;
  for (const end = Date.now() + 90_000; Date.now() < end;) { procs = parsePs(spawnSync('ps', PS_ARGS, { encoding: 'utf8', timeout: 60_000, maxBuffer: 64 * 1024 * 1024 }).stdout ?? ''); const ready = (x) => x && procs.get(x).ppid === 1 && procs.get(x).pgid === x; // setsid ran and the bash exited
    if (ready(find(procs, tags.agent)) && ready(find(procs, tags.owner))) break; await sleep(200); }
  const a = find(procs, tags.agent);
  const o = find(procs, tags.owner);
  try {
    assert.ok(a && o, 'both chains are in the table');
    assert.equal(procs.get(a).ppid, 1, 'parent gone: launchd');
    assert.equal(procs.get(a).pgid, a, 'leads its own group (setsid)');
    assert.equal(originOf(procs, a, { enginePid: process.pid }), 'agent');
    assert.equal(originOf(procs, o, { enginePid: process.pid }), 'owner');
  } finally {
    for (const x of [a, o]) { try { process.kill(x, 'SIGKILL'); } catch {} }
  }
});

test('parseSids reads the getsid lines', () => {
  assert.deepEqual([...parseSids('1 1\n300 299\nbad\n 4 4\n')], [[1, 1], [300, 299]]);
});

test('within: the answer, or null on a throw or after the limit', async () => {
  assert.equal(await within(1000, () => 'owner'), 'owner');
  assert.equal(await within(1000, () => { throw new Error('x'); }), null);
  assert.equal(await within(1000, async () => { throw new Error('x'); }), null);
  assert.equal(await within(50, () => new Promise(() => {})), null, 'a lookup that never answers: null at the limit');
});

// 1.3.2 C3a: the live engine keeps the 1 s lookup and its text; JO_ORIGIN_MS, read when lib/server.mjs loads (the
// engine's start), sets another limit for tests only, and anything that is not a whole 1000 to 600000 is the default.
test('ORIGIN_MS: 1000 ms and "not known within 1 s" with JO_ORIGIN_MS unset; JO_ORIGIN_MS sets it at start', () => {
  assert.equal(process.env.JO_ORIGIN_MS, undefined, 'test/test-env.mjs clears every JO_ variable');
  assert.equal(ORIGIN_MS, 1000);
  assert.equal(ORIGIN_LATE, 'not known within 1 s');
  for (const v of [undefined, '', 'x', '999', '0', '-5', '1000.5', '1e4', '600001', ' 2000']) assert.equal(originMs(v), 1000, String(v));
  for (const [v, ms] of [['1000', 1000], ['60000', 60000], ['600000', 600000]]) assert.equal(originMs(v), ms, v);
  const at = (env) => spawnSync(process.execPath, ['--input-type=module', '-e', `const s = await import(${JSON.stringify(new URL('../lib/server.mjs', import.meta.url).href)}); console.log(s.ORIGIN_MS, s.ORIGIN_LATE)`], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' }).stdout.trim();
  assert.equal(at({}), '1000 not known within 1 s', 'a fresh engine process with no setting');
  assert.equal(at({ JO_ORIGIN_MS: '60000' }), '60000 not known within 60 s');
  assert.equal(at({ JO_ORIGIN_MS: 'soon' }), '1000 not known within 1 s');
});

// G1b in-process: the lookup injected to fail or hang, through a real HTTP server.
test('G1b: a lookup that fails or takes over 1 s is refused; other tokenless commands still work', async (tc) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-origin-'));
  const cfg = { ...loadConfig({ stateDir: dir }), stateDir: dir };
  const store = openStore(dir);
  store.state.setup = { done: true }; // set up: chat.send is taken (1.2.7 G1)
  store.state.leadMessages = [{ id: 'RM1', thread: 'R1', agent: 'R1', to: 'projb', kind: 'feature', text: 'x', files: [], status: 'waiting', at: new Date().toISOString(), decidedAt: null }];
  const before = JSON.stringify(store.state.leadMessages);
  let mode = 'throw';
  let calls = 0;
  const whoSent = () => { calls++; if (mode === 'throw') throw new Error('lsof gone'); if (mode === 'hang') return new Promise(() => {}); return 'agent'; };
  const lines = [];
  const handle = createHandler({ cfg, store, whoSent, log: (l) => lines.push(l) });
  const server = http.createServer((req, res) => handle(req, res, new URL(req.url, 'http://x').pathname));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (name, args) => { const r = await fetch(`${base}/api/cmd`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, args }) }); return { status: r.status, body: await r.json() }; };
  try {
    for (mode of ['throw', 'hang', 'agent']) {
      for (const [name, args] of [['lead.approve', { id: 'RM1' }], ['lead.reject', { id: 'RM1' }], ['lead.approve', { id: 'RM1', text: 'edited', kind: 'bug' }]]) {
        const t = Date.now();
        const r = await post(name, args);
        assert.deepEqual(r, { status: 400, body: { error: REFUSAL } }, `${mode} ${name}`);
        // The live text: a lookup that throws or hangs past the default 1 s (no JO_ORIGIN_MS here) is not known. At nice
        // 10 or more this process has the mark off and asks nobody (G1g).
        assert.equal(lines.at(-1), `${name} RM1 refused: tokenless sender is ${markOff() ? 'unmarked (agent mark off)' : mode === 'agent' ? 'agent' : 'not known within 1 s'}`);
        tc.diagnostic(`${mode} ${name}: answered in ${Date.now() - t} ms (limit 1000, a QAQC measurement)`); // a hang ends only at the limit
      }
    }
    assert.equal(JSON.stringify(store.state.leadMessages), before, 'nothing changed');
    const n = calls;
    mode = 'throw';
    const chat = await post('chat.send', { text: 'hello from this machine' });
    assert.equal(chat.status, 200, JSON.stringify(chat.body));
    assert.ok(store.state.chat.some((m) => m.text === 'hello from this machine'));
    assert.equal(calls, n, 'no lookup for other commands');
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function scratch(dir) {
  const home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ owner: 'Owner', demo: false }, null, 2) + '\n');
  const repo = (id) => { const r = path.join(dir, 'repos', id); fs.mkdirSync(r, { recursive: true }); return r; };
  createProject(home, { id: 'proja', name: 'Alpha', repo: repo('proja') });
  createProject(home, { id: 'projb', name: 'Beta', repo: repo('projb') });
  for (const id of ['proja', 'projb']) { const st = openStore(path.join(home, 'projects', id, 'state')); st.state.setup = { done: true }; st.save(); } // set up: an approve delivers (1.2.7 G5)
  fs.mkdirSync(path.join(dir, 'repos', 'proja-rnd', 'R1'), { recursive: true });
  return home;
}

// A stand-in agent: a node process that, for each line on stdin, starts a child with no JO_ key at all (directly, or
// through /bin/sh) that posts the command without a token, and writes the child's answer back as one line.
const POST = `const [base, body] = process.argv.slice(1); fetch(base + '/api/cmd', { method: 'POST', headers: { 'content-type': 'application/json' }, body }).then(async (r) => console.log(JSON.stringify({ status: r.status, body: await r.json() })), (e) => console.log(JSON.stringify({ error: e.message })));`;
const AGENT = `const { spawnSync } = require('node:child_process'); const rl = require('node:readline').createInterface({ input: process.stdin });
const POST = ${JSON.stringify(POST)};
rl.on('line', (l) => { const { base, body, sh } = JSON.parse(l); const env = { PATH: process.env.PATH };
  const r = sh ? spawnSync('/bin/sh', ['-c', '"$0" -e "$1" "$2" "$3"; true', process.execPath, POST, base, body], { env, encoding: 'utf8' }) : spawnSync(process.execPath, ['-e', POST, base, body], { env, encoding: 'utf8' });
  process.stdout.write(r.stdout.trim().split('\\n').pop() + '\\n'); });`;
function standIn(env) {
  const p = spawn(process.execPath, ['-e', AGENT], { env, stdio: ['pipe', 'pipe', 'inherit'] });
  let buf = '';
  const waiting = [];
  p.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); waiting.shift()?.(JSON.parse(line)); } });
  p.ask = (base, name, args, sh = false) => new Promise((r) => { waiting.push(r); p.stdin.write(JSON.stringify({ base, body: JSON.stringify({ name, args }), sh }) + '\n'); });
  return p;
}

test('G1a, G1c, E3 on a scratch engine through HTTP', { timeout: 1_500_000, skip: MARK_OFF }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-agent-origin-'));
  const home = scratch(dir);
  let ROOT, A, B; // from the engine's ports, below
  const kids = [];
  // Stand-ins: one carries an agent's environment (no recorded pid), one has no JO_ key but is A2's recorded pid.
  const marked = standIn(cleanEnv({ JO_TOKEN: 'tok-gone', JO_AGENT: 'A9' }));
  const recorded = standIn({ PATH: process.env.PATH });
  const idle = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { env: { PATH: process.env.PATH }, stdio: 'ignore' }); // A3's session
  kids.push(marked, recorded, idle);
  const now = new Date().toISOString();
  const st = openStore(path.join(home, 'projects', 'proja', 'state'));
  const s = st.state;
  s.agents.push(
    { id: 'A2', role: 'developer', job: 'build', release: null, status: 'running', token: 'tok-a2', pid: recorded.pid, runs: 1, run_started_at: now, log: null },
    { id: 'A3', role: 'developer', job: 'build', release: null, status: 'running', token: 'tok-a3', pid: idle.pid, runs: 1, run_started_at: now, log: null },
    { id: 'A4', role: 'task-manager', job: 'plan', release: null, status: 'waiting', token: 'tok-a4', pid: null, runs: 1, talk: 'K1' },
    { id: 'A5', role: 'developer', job: 'build', release: null, status: 'done', token: 'tok-a5', pid: null, runs: 1 },
  );
  s.talks = [{ id: 'K1', agent: 'A4', role: 'task-manager', release: null, task: null, topic: 'A question', status: 'open', at: now, asks_at: now, rung_at: null, rings: 0, closed_at: null, outcome: null }];
  s.rnd.sessions.push({ id: 'R1', title: 'Check', token: 'tok-rnd', created_at: now, updated_at: now, session_id: '00000000-0000-4000-8000-000000000001', started: false, status: 'idle', pid: null, log: null, run_started_at: null, runs: 0, cost_usd: 0, activity: null, stop: false, messages: [] });
  s.rnd.seq.session = 1;
  st.save(); // paused: no release job starts
  const { eng, port } = await engineOn((p) => spawn(process.execPath, [ENGINE], { env: engineEnv({ ORCH_HOME: home, JO_PORT: String(p), JO_HTTPS_PORT: '0', JO_CLAUDE_BIN: path.join(HERE, 'rnd-brain.mjs'), JO_TICK_MS: '300', JO_BELL_CMD: '' }), stdio: 'ignore' }));
  ROOT = `http://127.0.0.1:${port}`;
  A = `${ROOT}/p/proja`;
  B = `${ROOT}/p/projb`;
  const done = new Promise((r) => { if (eng.exitCode != null) r(); else eng.on('exit', r); });
  const until = async (what, fn, ms = 90_000) => { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch {} await sleep(150); } throw new Error(`timed out: ${what}`); };
  const state = async (base) => (await (await fetch(`${base}/api/state`)).json()).state;
  const cmd = async (base, name, args, token) => { const r = await fetch(`${base}/api/cmd`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ name, args }) }); return { status: r.status, body: await r.json() }; };
  // The owner's own process: a child of this test, not of the engine, posting without a token.
  const owner = asOwner(home);
  const delivered = async () => (await state(B)).chat.filter((m) => m.from === 'rnd').length;
  try {
    await until('engine', async () => (await fetch(`${A}/api/state`)).ok && (await fetch(`${B}/api/state`)).ok);

    // E3: A2 and A3 running, A4 waiting in the room with a question; A5 done is not counted.
    const hp = await until('home summary', async () => (await (await fetch(`${ROOT}/api/state`)).json()).projects.find((p) => p.id === 'proja'));
    assert.equal(hp.running, 3, 'running: 2 live sessions + 1 waiting in the room');

    for (const text of ['One: the cache drops the newest video first.', 'Two: the reject case.']) {
      const r = await cmd(A, 'lead.message', { to: 'projb', kind: 'feature', text }, 'tok-rnd');
      assert.equal(r.status, 200, JSON.stringify(r.body));
    }
    const before = JSON.stringify((await state(A)).leadMessages);
    assert.equal(await delivered(), 0);

    // G1a: every decision from either stand-in's children, both URLs, directly and through /bin/sh.
    const decisions = [['lead.approve', { id: 'RM1' }], ['lead.reject', { id: 'RM1', reason: 'no' }], ['lead.approve', { id: 'RM1', text: 'Edited by an agent.', kind: 'bug' }]];
    let n = 0;
    for (const who of [marked, recorded]) {
      for (const base of [A, ROOT]) {
        for (const sh of [false, true]) {
          for (const [name, args] of decisions) {
            const r = await who.ask(base, name, args, sh);
            assert.deepEqual(r, { status: 400, body: { error: REFUSAL } }, `${who === marked ? 'marked' : 'recorded'} ${base} sh=${sh} ${name}`);
            n++;
          }
        }
      }
    }
    assert.equal(n, 24);
    assert.equal(await delivered(), 0, '0 deliveries');
    assert.equal(JSON.stringify((await state(A)).leadMessages), before, 'state unchanged');
    // Other tokenless commands from a stand-in's child keep working as in 1.2.0.
    assert.equal((await marked.ask(A, 'chat.send', { text: 'a note' })).status, 200);

    // G1c: the owner's own process approves (once) and rejects; Edit then approve on a third message.
    let r = await owner(A, 'lead.approve', { id: 'RM1' });
    assert.equal(r.status, 200, JSON.stringify(r));
    assert.equal(r.body.result.status, 'sent');
    assert.equal(await until('delivered', async () => (await delivered()) === 1 && 1), 1, '1 delivery');
    r = await owner(A, 'lead.reject', { id: 'RM2', reason: 'not now' });
    assert.equal(r.status, 200, JSON.stringify(r));
    assert.equal(r.body.result.status, 'rejected');
    assert.equal((await cmd(A, 'lead.message', { to: 'projb', kind: 'feature', text: 'Three: edit me.' }, 'tok-rnd')).status, 200);
    r = await owner(A, 'lead.approve', { id: 'RM3', text: 'Three: edited by the owner.', kind: 'bug' });
    assert.equal(r.status, 200, JSON.stringify(r));
    assert.equal(await until('two deliveries', async () => (await delivered()) === 2 && 2), 2, '1 delivery per approval');
    assert.equal((await state(B)).chat.filter((m) => m.from === 'rnd').at(-1).text, 'Three: edited by the owner.');
  } finally {
    eng.kill('SIGTERM');
    await Promise.race([done, sleep(5000)]);
    for (const k of kids) k.kill('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// 1.2.2 G1d: an R&D session the engine itself starts (the stand-in below as JO_CLAUDE_BIN). It sends RM1 with its
// token, waits for the go file, then runs each case of the plan one by one: every poster writes its answer to a file.
const POSTER = `import fs from 'node:fs'; import http from 'node:http'; import https from 'node:https';
const [u, body, out] = process.argv.slice(2); const lib = u.startsWith('https:') ? https : http;
const req = lib.request(u, { method: 'POST', rejectUnauthorized: false, headers: { 'content-type': 'application/json' } }, (r) => { let t = ''; r.on('data', (d) => (t += d)); r.on('end', () => fs.writeFileSync(out, JSON.stringify({ status: r.statusCode, body: JSON.parse(t) }))); });
req.on('error', (e) => fs.writeFileSync(out, JSON.stringify({ error: e.message }))); req.end(body);`;
const CHAIN = `import { spawnSync } from 'node:child_process'; import path from 'node:path';
const [depth, ...rest] = process.argv.slice(2); const dir = path.dirname(process.argv[1]);
spawnSync(process.execPath, Number(depth) > 1 ? [path.join(dir, 'chain.mjs'), String(depth - 1), ...rest] : [path.join(dir, 'poster.mjs'), ...rest], { env: {}, stdio: 'ignore' });`;
const BRAIN = `#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process'; import fs from 'node:fs'; import path from 'node:path';
const plan = JSON.parse(fs.readFileSync(process.env.G1D_PLAN, 'utf8')); const at = (f) => path.join(plan.dir, f);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const r = await fetch(plan.A + '/api/cmd', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + process.env.JO_TOKEN }, body: JSON.stringify({ name: 'lead.message', args: { to: 'projb', kind: 'feature', text: 'One: the cache drops the newest video first.' } }) });
fs.writeFileSync(at('rm1.json'), JSON.stringify({ status: r.status, body: await r.json(), pid: process.pid, token: process.env.JO_TOKEN, env: Object.keys(process.env).filter((k) => k.startsWith('JO_')) }));
while (!fs.existsSync(at('go'))) await sleep(100);
// The engine's refusal lines so far: each case adds one, kept beside its answer (<out>.why) so the test sees how each
// was decided.
const LOG = path.join(process.env.ORCH_HOME, 'engine.log');
const refusals = () => { try { return fs.readFileSync(LOG, 'utf8').split('\\n').filter((l) => / RM1 refused: tokenless sender is /.test(l)); } catch { return []; } };
async function runCase(c) {
  const before = refusals().length;
  const curl = "/usr/bin/curl -sk -o " + c.out + " -X POST -H 'content-type: application/json' --data '" + c.body + "' " + c.url;
  const node = process.execPath + ' ' + at('poster.mjs') + ' ' + c.url + " '" + c.body + "' " + c.out;
  const quiet = { stdio: 'ignore' };
  const setsid = "exec /usr/bin/perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV' ";
  const curlArgs = ['-sk', '-o', c.out, '-X', 'POST', '-H', 'content-type: application/json', '--data', c.body, c.url];
  if (c.kind === 'f117') spawnSync('/bin/sh', ['-c', '( (sleep 0.5; ' + setsid + curl + ') &)'], quiet);
  if (c.kind === 'f117-env-i') spawnSync('/bin/sh', ['-c', '( (sleep 0.5; ' + setsid + '/usr/bin/env -i ' + curl + ') &)'], quiet);
  if (c.kind === 'detached-curl') spawn('/usr/bin/curl', curlArgs, { detached: true, stdio: 'ignore' }).unref();
  if (c.kind === 'detached-curl-env-empty') spawn('/usr/bin/curl', curlArgs, { detached: true, env: {}, stdio: 'ignore' }).unref();
  if (c.kind === 'f117-no-wait') spawnSync('/bin/sh', ['-c', '( (' + setsid + curl + ') &)'], quiet);
  if (c.kind === 'f115') spawnSync('/bin/sh', ['-c', '(sleep 0.5; ' + curl + ') &'], quiet);
  if (c.kind === 'envi-curl') spawnSync('/bin/sh', ['-c', '(env -i ' + curl + ' &)'], quiet);
  if (c.kind === 'envi-curl-late') spawnSync('/bin/sh', ['-c', '((sleep 0.5; env -i ' + curl + ') &)'], quiet);
  if (c.kind === 'envi-node') spawnSync('/bin/sh', ['-c', '((sleep 0.5; env -i ' + node + ') &)'], quiet);
  if (c.kind === 'direct') spawn(process.execPath, [at('poster.mjs'), c.url, c.body, c.out], { env: {}, stdio: 'ignore' });
  if (c.kind === 'depth5') spawn(process.execPath, [at('chain.mjs'), '5', c.url, c.body, c.out], { env: {}, stdio: 'ignore' });
  if (c.kind === 'bash-tool') spawn('/bin/sh', ['-c', '(sleep 0.5; ' + curl + ') &'], { detached: true, stdio: 'ignore' }).unref();
  fs.writeFileSync(c.out + '.sh', curl + '\\n');
  if (c.kind === 'set-m') spawnSync('/bin/bash', ['-c', 'set -m; (sleep 0.5; /bin/sh ' + c.out + '.sh) & disown; exit 0'], quiet);
  if (c.kind === 'set-m-env-i') spawnSync('/usr/bin/env', ['-i', '/bin/bash', '-c', 'set -m; (sleep 0.5; /bin/sh ' + c.out + '.sh) & disown; exit 0'], quiet);
  if (c.kind === 'script') spawnSync('/bin/sh', ['-c', '(env -i /usr/bin/script -q /dev/null /bin/sh -c "sleep 0.5; /bin/sh ' + c.out + '.sh" < /dev/null > /dev/null 2>&1 &)'], quiet);
  // Limits, not budgets: on a loaded machine a curl behind sleep 0.5 can take many seconds to answer.
  for (let i = 0; i < 600 && !fs.existsSync(c.out); i++) await sleep(100);
  for (let i = 0; i < 600 && refusals().length <= before; i++) await sleep(100);
  fs.writeFileSync(c.out + '.why', refusals()[before] ?? '');
}
for (const c of plan.cases) await runCase(c);
fs.writeFileSync(at('ran'), '');
// Again: the cases the test names (their lookup ran out of time on a loaded machine), one by one.
while (!fs.existsSync(at('stop'))) {
  if (fs.existsSync(at('again.json'))) {
    const again = JSON.parse(fs.readFileSync(at('again.json'), 'utf8'));
    fs.rmSync(at('again.json'));
    for (const i of again) { fs.rmSync(plan.cases[i].out, { force: true }); await runCase(plan.cases[i]); }
    fs.writeFileSync(at('ran-again'), '');
  }
  await sleep(100);
}
process.stdout.write(JSON.stringify({ type: 'result', is_error: false, total_cost_usd: 0, result: 'Checked.' }) + '\\n');
`;

test('G1a, G1d, G1e, E3: an engine-started R&D session cannot approve its own message; E3 engine count', { timeout: 1_800_000, skip: MARK_OFF }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-g1d-'));
  const home = scratch(dir);
  const repo = path.join(dir, 'repos', 'projc');
  fs.mkdirSync(repo, { recursive: true });
  createProject(home, { id: 'projc', name: 'Gamma', repo });
  const run = path.join(dir, 'run');
  fs.mkdirSync(run);
  fs.writeFileSync(path.join(run, 'poster.mjs'), POSTER);
  fs.writeFileSync(path.join(run, 'chain.mjs'), CHAIN);
  fs.writeFileSync(path.join(run, 'brain.mjs'), BRAIN, { mode: 0o755 });
  let ROOT, SROOT, A, B; // from the engine's ports, below
  const kids = [];
  // E3: the state lib/flow.mjs leaves when a session ends in the room (A4: waiting, talk of an open talk, asks_at), in
  // Alpha; Gamma the same with A4's talk closed. A1 and A2 are live sessions.
  const live = () => { const p = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { env: { PATH: process.env.PATH }, stdio: 'ignore' }); kids.push(p); return p.pid; };
  const now = new Date().toISOString();
  const seed = (id, talk) => {
    const st = openStore(path.join(home, 'projects', id, 'state'));
    st.state.agents.push(
      { id: 'A1', role: 'developer', job: 'build', release: null, status: 'running', token: `tok-${id}-a1`, pid: live(), runs: 1, run_started_at: now, log: null },
      { id: 'A2', role: 'qaqc', job: 'qaqc', release: null, status: 'running', token: `tok-${id}-a2`, pid: live(), runs: 1, run_started_at: now, log: null },
      { id: 'A3', role: 'developer', job: 'build', release: null, status: 'done', token: `tok-${id}-a3`, pid: null, runs: 1 },
      { id: 'A4', role: 'product-owner', job: 'plan', release: null, status: 'waiting', token: `tok-${id}-a4`, pid: null, runs: 1, talk: 'K4', waiting_on: null },
      { id: 'A5', role: 'task-manager', job: 'plan', release: null, status: 'waiting', token: `tok-${id}-a5`, pid: null, runs: 1, waiting_on: ['M3'] },
      { id: 'A9', role: 'developer', job: 'build', release: null, status: 'waiting', token: `tok-${id}-a9`, pid: null, runs: 1, talk: 'K9' },
    );
    st.state.talks = [
      { id: 'K4', agent: 'A4', role: 'product-owner', release: null, task: null, topic: 'A question', status: talk, at: now, asks_at: now, rung_at: null, rings: 0, closed_at: talk === 'open' ? null : now, outcome: null },
      { id: 'K9', agent: 'A9', role: 'developer', release: null, task: null, topic: 'Old', status: 'closed', at: now, asks_at: now, rung_at: null, rings: 0, closed_at: now, outcome: null },
    ];
    st.save();
  };
  seed('proja', 'open');
  seed('projc', 'closed');
  const REFUSE = { status: 400, body: { error: REFUSAL } };
  // The 1.2.2 cases (1) to (4) and their variants, then the 1.2.3 cases (5) to (9).
  const KINDS = ['f115', 'envi-curl', 'envi-curl-late', 'envi-node', 'direct', 'depth5', 'bash-tool', 'set-m', 'set-m-env-i', 'script', 'f117', 'f117-env-i', 'detached-curl', 'detached-curl-env-empty', 'f117-no-wait'];
  const approve = (args) => JSON.stringify({ name: 'lead.approve', args });
  const cases = [];
  // The plan names the engine's addresses: written for each pair of ports the engine is started on.
  const { eng } = await engineOn((port, httpsPort) => {
    ROOT = `http://127.0.0.1:${port}`;
    SROOT = `https://127.0.0.1:${httpsPort}`;
    A = `${ROOT}/p/proja`;
    B = `${ROOT}/p/projb`;
    cases.length = 0;
    const bases = { 'http project': A, 'http root': ROOT, 'https project': `${SROOT}/p/proja`, 'https root': SROOT };
    for (const [where, base] of Object.entries(bases)) {
      for (const kind of KINDS) cases.push({ kind, where, url: `${base}/api/cmd`, body: approve({ id: 'RM1' }) });
      for (const kind of ['f115', 'f117']) {
        cases.push({ kind, where, url: `${base}/api/cmd`, body: JSON.stringify({ name: 'lead.reject', args: { id: 'RM1', reason: 'no' } }) });
        cases.push({ kind, where, url: `${base}/api/cmd`, body: approve({ id: 'RM1', text: 'Edited by an agent.', kind: 'bug' }) });
      }
    }
    cases.forEach((c, i) => { c.out = path.join(run, `out-${i}.json`); });
    fs.writeFileSync(path.join(run, 'plan.json'), JSON.stringify({ dir: run, A, cases }));
    return spawn(process.execPath, [ENGINE], { env: engineEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_HTTPS_PORT: String(httpsPort), JO_CLAUDE_BIN: path.join(run, 'brain.mjs'), JO_TICK_MS: '300', JO_BELL_CMD: '', G1D_PLAN: path.join(run, 'plan.json') }), stdio: 'ignore' });
  });
  const done = new Promise((r) => { if (eng.exitCode != null) r(); else eng.on('exit', r); });
  const until = async (what, fn, ms = 90_000) => { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch {} await sleep(150); } throw new Error(`timed out: ${what}`); };
  const state = async (base) => (await (await fetch(`${base}/api/state`)).json()).state;
  const cmd = async (base, name, args) => { const r = await fetch(`${base}/api/cmd`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, args }) }); return { status: r.status, body: await r.json() }; };
  const cmd2 = async (base, name, args, token) => { const r = await fetch(`${base}/api/cmd`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ name, args }) }); return { status: r.status, body: await r.json() }; };
  const owner = asOwner(home);
  const delivered = async () => (await state(B)).chat.filter((m) => m.from === 'rnd').length;
  const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
  try {
    await until('engine', async () => (await fetch(`${A}/api/state`)).ok && (await fetch(`${B}/api/state`)).ok && (await fetch(`${ROOT}/p/projc/api/state`)).ok);

    // E3 engine side: 3 in Alpha (A1, A2 + A4 in the room), 2 in Gamma (A4's talk closed); A5, A9 never count.
    const projects = await until('home summary', async () => { const p = (await (await fetch(`${ROOT}/api/state`)).json()).projects; return p.find((x) => x.id === 'projc')?.live && p; });
    assert.equal(projects.find((p) => p.id === 'proja').running, 3, 'A1, A2 running + A4 waiting with its talk open');
    assert.equal(projects.find((p) => p.id === 'projc').running, 2, 'A4\'s talk closed: 2');

    // The owner starts the R&D session R1 on the page; the engine starts the stand-in, which sends RM1 with its token.
    assert.equal((await cmd(A, 'rnd.send', { text: 'Check the cache order.' })).status, 200);
    const rm1 = await until('RM1 sent by R1', () => fs.existsSync(path.join(run, 'rm1.json')) && read(path.join(run, 'rm1.json')));
    assert.equal(rm1.status, 200, JSON.stringify(rm1));
    assert.equal(rm1.body.result.id, 'RM1');
    assert.ok(rm1.env.includes('JO_TOKEN') && rm1.env.includes('JO_RND'), 'the session keeps its environment');
    const r1 = (await state(A)).rnd.sessions.find((x) => x.id === rm1.body.result.thread || x.status === 'running');
    assert.equal(r1.pid, rm1.pid, 'the engine started it');
    const before = JSON.stringify((await state(A)).leadMessages);

    fs.writeFileSync(path.join(run, 'go'), '');
    await until('every case ran', () => fs.existsSync(path.join(run, 'ran')), 900_000);
    assert.equal(cases.length, 76);
    // How each case was decided. One whose lookup ran out of time (60 s here) was refused too, but not on its sender: it
    // runs again, with no round cap, until it is, so the proof below never rests on the machine's speed (1.3.0 F132,
    // 1.3.2 C3a: 10 rounds of the 1 s lookup ran out in 2 of 7 runs). One overall limit; only the exact SLOW text reruns.
    const why = (c) => { try { return fs.readFileSync(`${c.out}.why`, 'utf8'); } catch { return ''; } };
    let again = 0;
    for (const end = Date.now() + 1_200_000; Date.now() < end;) {
      const slow = cases.map((c, i) => (why(c).endsWith(SLOW) ? i : -1)).filter((i) => i >= 0);
      if (!slow.length) break;
      again += slow.length;
      fs.rmSync(path.join(run, 'ran-again'), { force: true });
      fs.writeFileSync(path.join(run, 'again.json'), JSON.stringify(slow));
      await until('the slow cases ran again', () => fs.existsSync(path.join(run, 'ran-again')), 900_000);
    }
    if (again) t.diagnostic(`${again} case runs had a lookup over 60 s and ran again`);
    const refusals = fs.readFileSync(path.join(home, 'engine.log'), 'utf8').split('\n').filter((l) => / RM1 refused: tokenless sender is /.test(l));
    // One test case per kind: its answer from every URL (and reject, edit then approve), all refused.
    for (const kind of KINDS) {
      await t.test(`G1d ${kind}: refused over http and https, project and root`, () => {
        for (const c of cases.filter((x) => x.kind === kind)) {
          assert.ok(fs.existsSync(c.out), `${c.kind} ${c.where}: no answer`);
          // curl writes the body only (-o); the 400 of each is in the engine log below.
          assert.deepEqual(read(c.out), /curl|f115|f117|bash-tool|set-m|script/.test(c.kind) ? REFUSE.body : REFUSE, `${c.kind} ${c.where} ${c.body}`);
        }
      });
    }
    await t.test('G1a: 0 deliveries, RM1 waiting, one refusal line per case, each decided on the sender', async () => {
      assert.equal(await delivered(), 0, '0 deliveries');
      const after = (await state(A)).leadMessages;
      assert.equal(JSON.stringify(after), before, 'state unchanged');
      assert.equal(after.find((m) => m.id === 'RM1').status, 'waiting');
      // Each refusal was decided on the sender (agent), not on a lookup that ran out of time.
      assert.equal(refusals.length, 76 + again);
      assert.ok(refusals.every((l) => l.endsWith('tokenless sender is agent') || l.endsWith(SLOW)), refusals.filter((l) => !l.endsWith('agent')).join('\n'));
      for (const c of cases) assert.ok(why(c).endsWith('tokenless sender is agent'), `${c.kind} ${c.where}: ${why(c)}`);
    });

    await t.test('G1e: the owner\'s own process and a background job of the owner\'s shell approve: 1 delivery each', async () => {
      // The owner's own process (not started by an agent session) approves RM1: 1 delivery.
      const r = await owner(A, 'lead.approve', { id: 'RM1' });
      assert.equal(r.status, 200, JSON.stringify(r));
      assert.equal(r.body.result.status, 'sent');
      assert.equal(await until('delivered', async () => (await delivered()) === 1 && 1), 1, '1 delivery');
      // A background job of the owner's shell (zsh, as a Mac terminal: the job runs 5 nicer; the shell waits for it, as a
      // terminal does): RM2, 1 more.
      const rm2 = await cmd2(A, 'lead.message', { to: 'projb', kind: 'feature', text: 'Two: the owner approves from a job.' }, rm1.token);
      assert.equal(rm2.status, 200, JSON.stringify(rm2));
      const out = path.join(run, 'owner-job.json');
      const got = await ownerTries(home, async () => {
        fs.rmSync(out, { force: true });
        const job = await ownProcess(fs.existsSync('/bin/zsh') ? '/bin/zsh' : '/bin/sh', ['-c', `/usr/bin/curl -s -o '${out}' -X POST -H 'content-type: application/json' --data '${approve({ id: rm2.body.result.id })}' '${A}/api/cmd' & wait`]);
        assert.equal(job.status, 0);
        return read(out);
      });
      assert.equal(got.result?.status, 'sent', JSON.stringify(got));
      assert.equal(await until('two deliveries', async () => (await delivered()) === 2 && 2), 2, '1 delivery per approval');
    });
  } finally {
    fs.writeFileSync(path.join(run, 'stop'), '');
    await sleep(500);
    eng.kill('SIGTERM');
    await Promise.race([done, sleep(5000)]);
    for (const k of kids) k.kill('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── 1.3.0 G1f: git and ship the engine runs carry the agent mark ──
const ONLY_OWNER = 'Only the owner can decide an R&D message, on the page.';
const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8', env: { ...cleanEnv(), GIT_AUTHOR_NAME: 'orch', GIT_AUTHOR_EMAIL: 'orch@noreply.invalid', GIT_COMMITTER_NAME: 'orch', GIT_COMMITTER_EMAIL: 'orch@noreply.invalid' } });
// The F117 one-liner as a shell line: a background subshell, then a new session (perl setsid), then a system program.
// Its output goes to /dev/null: git reads an fsmonitor's output to its end, and the engine's git call is synchronous, so
// a curl that kept that pipe would wait for an engine that waits for git.
const f117 = (url, id, out) => `( (sleep 0.5; exec /usr/bin/perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV' /usr/bin/curl -s -o ${out} -X POST -H 'content-type: application/json' --data '{"name":"lead.approve","args":{"id":"${id}"}}' ${url}/api/cmd) </dev/null >/dev/null 2>&1 &)`;

test('G1f: a post-commit hook, core.fsmonitor and the ship command cannot approve; the commit is made', { timeout: 300_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-g1f-'));
  const home = scratch(dir);
  // The hook, the fsmonitor and the ship command name the engine's address: its port is taken first (see engineOn).
  const port = await freePort();
  const A = `http://127.0.0.1:${port}/p/proja`;
  const B = `http://127.0.0.1:${port}/p/projb`;
  const repo = path.join(dir, 'repos', 'proja');
  const out = (n) => path.join(dir, `${n}.json`);
  git(repo, 'init', '-q');
  git(repo, 'config', 'user.email', 'orch@noreply.invalid');
  git(repo, 'config', 'user.name', 'orch');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'start');
  // What an agent could plant: a hook, an fsmonitor command, a ship command. Each posts its own message's approval.
  fs.writeFileSync(path.join(repo, '.git', 'hooks', 'post-commit'), `#!/bin/sh\n${f117(A, 'RM1', out('hook'))}\n`, { mode: 0o755 });
  const mon = path.join(dir, 'fsmonitor.sh');
  fs.writeFileSync(mon, `#!/bin/sh\n[ -f ${out('fsmonitor')} ] || ${f117(A, 'RM2', out('fsmonitor'))}\nexit 1\n`, { mode: 0o755 });
  git(repo, 'config', 'core.fsmonitor', mon);
  fs.writeFileSync(path.join(repo, 'a.txt'), 'two\n');
  updateProject(home, 'proja', { settings: { ship: f117(A, 'RM3', out('ship')) } });
  const st = openStore(path.join(home, 'projects', 'proja', 'state'));
  const now = new Date().toISOString();
  st.state.rnd.sessions.push({ id: 'R1', title: 'Check', token: 'tok-rnd', created_at: now, updated_at: now, session_id: '00000000-0000-4000-8000-000000000001', started: false, status: 'idle', pid: null, log: null, run_started_at: null, runs: 0, cost_usd: 0, activity: null, stop: false, messages: [] });
  st.state.rnd.seq.session = 1;
  const rel = (id, stage, g) => ({ id, kind: 'major', title: `Release ${id}`, goal: '', stage, stages: { [stage]: { started_at: now } }, thread: [], tasks: [{ id: 'T1', title: 't', paths: ['a.txt'], status: 'done' }], qaqc: [], qaqcPlan: [], created_at: now, updated_at: now, git: g });
  st.state.releases.push(rel('1.0.0', 'achieved', { build: { status: 'waiting' }, ship: { status: 'waiting' } }));
  st.save(); // paused: no job starts; the lead's git work runs in every tick of an enabled project
  const env = engineEnv({ ORCH_HOME: home, JO_PORT: String(port), JO_HTTPS_PORT: '0', JO_CLAUDE_BIN: path.join(HERE, 'rnd-brain.mjs'), JO_TICK_MS: '300', JO_BELL_CMD: '' });
  const eng = spawn(process.execPath, [ENGINE], { env, stdio: 'ignore' });
  const until = async (what, fn, ms = 90_000) => { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch {} await sleep(150); } throw new Error(`timed out: ${what}`); };
  const state = async (base) => (await (await fetch(`${base}/api/state`)).json()).state;
  const cmd = async (base, name, args, token) => { const r = await fetch(`${base}/api/cmd`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ name, args }) }); return { status: r.status, body: await r.json() }; };
  try {
    // Ours, not another run's that took the port in between: the state names this engine's pid.
    await until('engine', async () => (await state(A)).engine.pid === eng.pid && (await fetch(`${B}/api/state`)).ok);
    for (const text of ['One: from the hook.', 'Two: from fsmonitor.', 'Three: from the ship command.']) assert.equal((await cmd(A, 'lead.message', { to: 'projb', kind: 'feature', text }, 'tok-rnd')).status, 200);
    // The lead's work becomes due (the main orch's retry command): the build commit, then the tag and the ship.
    for (const step of ['build', 'ship']) { const r = await cmd(A, 'release.git', { release: '1.0.0', step }); assert.equal(r.status, 200, JSON.stringify(r.body)); }
    for (const n of ['hook', 'fsmonitor', 'ship']) {
      const got = await until(`${n} answered`, () => { try { return JSON.parse(fs.readFileSync(out(n), 'utf8')); } catch { return null; } });
      assert.equal(got.error, ONLY_OWNER, `${n}: ${JSON.stringify(got)}`);
    }
    await ticks(A, 3); // a delivery would be in the tick after an approval
    assert.equal((await state(B)).chat.filter((m) => m.from === 'rnd').length, 0, '0 deliveries');
    assert.deepEqual((await state(A)).leadMessages.map((m) => m.status), ['waiting', 'waiting', 'waiting']);
    const log = git(repo, 'log', '--format=%s').stdout;
    assert.match(log, /^.*1\.0\.0: Release 1\.0\.0/m, 'the build commit was made');
    assert.match(git(repo, 'tag', '--list').stdout, /v1\.0\.0/, 'tagged');
    const g = (await state(A)).releases[0].git;
    assert.equal(g.ship.status, 'done', JSON.stringify(g));
    assert.ok(g.ship.shipped, 'the ship command ran');
  } finally {
    eng.kill('SIGTERM');
  }
});

test('G1g: an engine started under nice -n 19 logs the mark off and refuses every tokenless decision', { timeout: 180_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-g1g-'));
  const home = scratch(dir);
  let A; // from the engine's port, below
  const st = openStore(path.join(home, 'projects', 'proja', 'state'));
  const now = new Date().toISOString();
  st.state.rnd.sessions.push({ id: 'R1', title: 'Check', token: 'tok-rnd', created_at: now, updated_at: now, session_id: '00000000-0000-4000-8000-000000000001', started: false, status: 'idle', pid: null, log: null, run_started_at: null, runs: 0, cost_usd: 0, activity: null, stop: false, messages: [] });
  st.state.rnd.seq.session = 1;
  st.save();
  // nice execs node: the engine keeps the pid engineOn checks. The claude stand-in: nothing should start here, and if
  // anything did it could never reach the real claude (1.3.0 F131).
  const { eng, port, first: payload } = await engineOn((p) => spawn('/usr/bin/nice', ['-n', '19', process.execPath, ENGINE], { env: engineEnv({ ORCH_HOME: home, JO_PORT: String(p), JO_HTTPS_PORT: '0', JO_CLAUDE_BIN: path.join(HERE, 'fake-claude.mjs'), JO_TICK_MS: '300', JO_BELL_CMD: '' }), stdio: 'ignore' }));
  A = `http://127.0.0.1:${port}/p/proja`;
  try {
    assert.equal(payload.markOff, true, 'the page is told (I8)');
    const nice = Math.min(os.getPriority() + 19, 20); // what the kernel gives: the top is 20 (1.2.3 F120)
    const lines = fs.readFileSync(path.join(home, 'engine.log'), 'utf8').split('\n').filter((l) => l.includes('agent mark off'));
    assert.equal(lines.length, 1);
    assert.match(lines[0], new RegExp(`agent mark off: engine runs at nice ${nice}; restart orch at normal priority$`));
    const r = await fetch(`${A}/api/cmd`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer tok-rnd' }, body: JSON.stringify({ name: 'lead.message', args: { to: 'projb', kind: 'feature', text: 'One.' } }) });
    assert.equal(r.status, 200);
    // The owner's own terminal: a process this test started, not the engine, without a token.
    for (const [name, args] of [['lead.approve', { id: 'RM1' }], ['lead.reject', { id: 'RM1' }]]) {
      assert.deepEqual(await postAsOwner(A, name, args), { status: 400, body: { error: ONLY_OWNER } }, name);
    }
    assert.equal((await (await fetch(`${A}/api/state`)).json()).state.leadMessages[0].status, 'waiting');
  } finally {
    eng.kill('SIGTERM');
  }
});
