#!/usr/bin/env node
// jo: the one command everybody uses to talk to the engine.
//
// A flag shown with a value needs one: given alone or followed straight by another flag it is refused before anything
// is sent (--ship needs a value (use --ship '' to remove it)), exit 1. '' is a value: --ship '' removes the setting.
// --flag=value is the same as --flag value (split at the first "=": --why="a=b" is "a=b"; --why= is ''). Flags shown
// without a value (--all, --fix, --product) never take one: --all=x is refused, "--all takes no value", exit 1.
//
// Agents (JO_URL, JO_AGENT, JO_TOKEN are set for them):
//   jo show [5.0.0]                               the release: stage, document, thread, tasks, QAQC
//   jo todo set "step one | step two | ..."      your own task list, on the owner's page (3-12 steps, ~8 words each)
//   jo todo doing 2 | jo todo done 2 | jo todo skip 2   tick it as you go (done starts the next one)
//   jo setup done [--major N] [--from x.y.z] --summary "..."   the Setup Agent: the project is set up; the lead takes
//                                            over (also [--qaqc-mode m] [--test "cmd"], 1.7.0: its QAQC mode and test
//                                            command, with the texts of jo project update). On a project with a
//                                            release (dropped ones too) --major must be the project's major, else
//                                            exit 1: "Major 1 does not match this project's major 2. Use --major 2."
//                                            (a higher one: jo project update --major)
//                                            --from x.y.z (or vx.y.z): the version the project already has, with the
//                                            commit tag vx.y.z points to (else HEAD); --major is then optional. The
//                                            first feature is x.(y+1).0, a first bug patch x.y.(z+1). Refused (exit 1):
//                                            "--from needs a version like 0.4.0", "--from 0.4.0 has major 0, --major
//                                            is 1: use the same major", "This project already has release <v>; its
//                                            versions continue from there.", "--from needs a commit to continue from;
//                                            this repository has none."
//                                            --qaqc-mode or --test on an engine that has not loaded 1.7.x (its
//                                            /api/state has no qaqcModes): exit 1, nothing sent: "--qaqc-mode and
//                                            --test need the restarted orch. Run jo setup done without them; the owner
//                                            sets the QAQC mode and test command in project Settings > QAQC after the
//                                            restart."
//   jo setup reopen                          the owner: setup is open again; the lead takes no new feature or bug until done
//   jo lead-message --to projB|. [--kind feature|bug] "text" [--file shot.png]...   a project's R&D thread only: a
//                                                 message to a project's Lead room (--to . = this project). It waits
//                                                 until the owner approves it on the page; you are told the outcome.
//                                                 1-4000 characters, up to 5 files of 20 MB inside your clone (relative
//                                                 to the clone, or absolute), at most 10 waiting per project
//   jo lead-message --list                        this project's messages to Lead rooms: id, to, status, time (last 50)
//   jo thread post [--kind note|decision|handoff] "text" [--refs a,b]
//   jo remark --to product-owner|task-manager|developer|qaqc "text" [--task T3]
//   jo remark resolve M12 --text "how it was settled"
//   jo ask --form form.json --video q.tsvg        to the owner: ONE video that explains, ONE form with
//                                                 every decision ({ title, questions: [{ id, q, options, recommended, why }] });
//                                                 you join the main room with it. No answer in 20 min: you go on with the
//                                                 recommended answers. --must-answer "why" (destructive, money, outward) waits.
//   jo wait --log run.log --until '^exit' [--pid 123] [--max 9] [--tail 20]   instead of sleep loops: returns 5 s after
//                                                 the line appears, the pid ends or the file appears (--file x); Bash timeout 600000
//   jo room join --topic "one line" "message"     come to the main room and talk to the owner directly (any persona)
//   jo room say "message" [--options "Yes|No"] [--video x.tsvg] [--file shot.png]     at most 600 characters
//   jo room wait [--min 9]                        stand by until they write (Bash timeout 600000); prints what they wrote
//   jo room leave --text "what was settled" [--product]   settled: leave. --product: they decided something about the
//                                                 product; the product owner gets it as a remark
//   jo room hook                                  (Claude Code runs it after a tool call when news waits that was not
//                                                 written into the session: a form answer, the owner ending the talk)
//   A file for the owner goes as an attachment, never as a path. A text the owner reads (room join, say, leave, ask,
//   lead-message, attach) naming an existing local file it does not attach is refused, exit 1, nothing posted:
//                                                 Attach the file instead of naming its path: --file /tmp/x/shot.png
//   (not checked: thread post, remark, task remark, ops done). The owner's messages while you work come into your
//   session as a user message that says who wrote and where to answer.
//   jo attach <path> [<path>...] [--text "one line"]   an R&D, Main agent or Setup thread: one message with the files
//                                                 as chips (1-5 files of at most 20 MB, copied at once; temp folder or
//                                                 repository; no hard links. The Main agent posts to its home thread
//                                                 wherever the shell is). Refusals: No such file: <path> | Not a
//                                                 file: <path> | <name> is over 20 MB | At most 5 files per jo attach |
//                                                 Attach files from the repository or a temp folder: <path>
//   jo read <doc.html|doc folder> [--all]         a document as compact Markdown (read documents this way, not raw HTML)
//   jo doc new <folder> --title "..." [--pages "Expectations,Design"]   start an HTML document (index + pages + assets/doc.css)
//   jo doc check <folder|page.html>               broken links, missing media; what a person will see
//   jo video x.tsvg --html <doc>/assets/<page>.html   a video for a document: bakes the Kokoro voices (tsvg make), then packs
//   product owner:  jo roadmap set --n 4 | jo release start --title t --goal g | jo release update --doc <path>
//                   jo engine done --why "..."
//   task manager:   jo task add --title --desc --accept --deps T1,T2 --paths dir1,dir2
//                   jo task update T3 [--desc --accept --deps --paths]  |  jo qaqc plan --file aspects.json
//                   aspects.json: the release's QAQC mode (jo show, second line): Normal [{ id: "behaviour", title,
//                   why }], Full [{ id: "behaviour", ... }, { id: "security", ... }], Quick none (refused)
//                   each --paths entry: an existing file or folder, a new file with its extension, or a new folder
//                   ending in /; one bad path refuses the whole command, naming the first:
//                     Path "test/page" matches nothing: give an existing file or folder, a new file with its extension, or a new folder ending in /
//                     Path "/x/y" must be inside the repository
//                     Path "web/*.png" has a wildcard: name each file
//                   jo ops plan --file ops.json ([{ title, what, verify, restart }]) | jo ops plan --none "why nothing changes in production"
//                   restart: true marks an operation after which orch or a service must restart (1.7.0 N3)
//   developer:      jo task reject --why "..."  |  jo task remark "what I built"
//                   Quick T1 only (1.7.0): jo task done T1 --paths a.js test/a.test.js --text "..." (every file it changed)
//                   deploy job only: jo ops done O1 --text "what I did, how I checked" | jo ops fail O1 --text "why"
//   qaqc:           jo qaqc verdict --verdict pass|fail --summary s --doc <path> [--failures-file f.json]
//                   jo bug confirm --failures-file f.json
//                   f.json = [{ kind, repeats, sev, title, where: "file:line | screen > element", proof: "px off / number vs
//                              budget / command + output", expected, actual, shot: "path/to/screenshot.png" }]
//                   (kind, where + proof required). kind: broken, data, security (real: they block, --verdict fail, sev
//                   critical or major) or cosmetic, tidiness, docs, target, repeat (never block: sev minor, each becomes a
//                   jo later item of the release; a repeat names what it repeats: "repeats": "F122" or "1.2.3/L2"),
//                   earlier (a patch's QAQC only: the parent fails the same way, in code the patch did not change;
//                   never block, sev minor, a jo later item). jo bug confirm takes kind too (not earlier) and opens
//                   a patch whatever the kind.
//                   jo owner-test run <script> [--with <file>]... [--timeout <min>]
//                   jo owner-test run: QAQC in qaqc or a developer with its task in build. The owner's runner on (home
//                   Settings > Owner-test runner): runs one .sh, .mjs or .js test script at normal priority, for QAQC on a clean git archive of the
//                   build commit, for a developer on a copy of the working tree when the run is accepted (tracked files
//                   as on disk and untracked files git does not ignore; no .git, no ignored file, no file holding an
//                   orch token: "[orch: left out <path>: ...]" first in its log; at most 1 GB and 50,000 files), in
//                   build/ (OT_SOURCE build or working-tree, OT_BUILD the build commit or the base, HEAD at copy time),
//                   with its own HOME, TMPDIR, ORCH_HOME, JO_STATE_DIR and two free ports (JO_PORT, JO_HTTPS_PORT);
//                   loopback only, writes only in its folder, no token. Waits for the end: "OT3 started: ..." (a
//                   developer's: "OT7 started: gate.sh on the working tree of 1.8.0 (T2, base fa6a77f), limit 30
//                   min."), the last 200 log lines, then "OT3 passed: exit 0 in 4 min 12 s. Full log: jo owner-test
//                   log OT3"; exits with the script's code (124 timed out, 125 stopped, 1 "OT7 could not start: the
//                   working tree could not be copied (<why>)."). A developer's run stops when its release leaves build
//                   ("OT7 stopped: 1.8.0 left build."), never when its task is done; one queued or running per
//                   developer. If orch stops while jo waits it retries for 15 s, then prints OTn stopped: orch
//                   stopped. and exits 125. Its ps lists every process the run started (setsid, parent gone, any
//                   nice), no environment of anyone else; it may open its own terminals, never another.
//                   Up to 10 --with files (20 MB), the script up to 1 MB, --timeout 1-60
//                   (default 30). 2 runs at a time orch-wide, then queued (10 waiting). Refused, exit 1, nothing
//                   stored: "Only a QAQC agent or a developer with a task in build can run an owner test." | "The
//                   owner-test runner is off. Ask the owner in the room, or ask them to turn it on in home Settings >
//                   Owner-test runner." | "1.6.0 is in build: owner tests run only while the release is in QAQC." |
//                   "1.8.0 is in qaqc: a developer runs owner tests only while the release is in build." | ...
//                   (docs/cli.html)
//                   jo owner-test list (every agent, the owner; third column: the QAQC aspect or the developer's task)
//                   | jo owner-test log OT3 [--tail N] (QAQC, the developer who ran it, the owner; not the main orch)
//
// Projects (the main scope; the owner and the Main agent):
//   jo project list                          every project: running, paused, what waits for you
//   jo project create --name "X" --repo /abs/path [--logo pic.png|emoji] [--color #hex] [--desc "..."] [--major 1]
//                     [--ship "cmd" | --ship false] [--commit false] [--knowledge dir] [--brief-file rules.md]
//                     [--qaqc-mode quick|normal|full] [--test "npm test"]
//                     (a project sets only major, ship, commit, knowledge, qaqcMode, test; --model, --max-devs, --bell, ... are refused:
//                     orch-wide now, `jo settings set`)
//   jo project update <id> [same flags] [--enabled false]  |  jo project archive|unarchive|delete <id>
//                     (--major on a project with a release: the owner only, from their own terminal; higher only, every
//                     release achieved, patched or dropped; the next release is N.0.0. Refused, exit 1: "Only the owner
//                     can set a new major, on the page or from their own terminal." | "--major needs a whole number
//                     from 0 to 999." | "Major 1 is not higher than this project's major 1: a new major must be
//                     higher." | "Release 1.0.1 is open (build): drop it or let it finish before a new major."; then
//                     nothing else of the call changes either. --ship '' removes it, its default again)
//                     (--qaqc-mode, 1.7.0: the owner only, from their own terminal; prints "Alpha's QAQC mode is now
//                     Full."; quick needs --test: "Quick needs the project's test command: set it first (jo project
//                     update alpha --test "npm test")." --test: one line up to 500 characters: "--test is one command
//                     line, up to 500 characters.")
//                     (--qaqc-mode or --test on an engine that has not loaded 1.7.x: exit 1, nothing sent: "--qaqc-mode
//                     and --test need the restarted orch. Set them in project Settings > QAQC after the restart.")
//   jo project import --from <old orch folder> --name X [--repo /path] [--major 5]   an engine that ran on its own
//   jo project open <id>                     its page (on the secure name when there is one)
//
// Orch-wide settings (one value for every project; from each project's next job on, no restart):
//   jo settings                              every orch-wide setting: provider, model, rndModel, permissionMode, maxAgents,
//                                            maxDevs, runTimeoutMin, defaultAnswerMin, remarkBatchMin, buildCache,
//                                            buildCacheGB, rndClones, tts (the read-aloud voice), tsvgPlayer,
//                                            whisperBin, whisperModel, ffmpegBin, bell, bellEveryMin, commitAuthor,
//                                            ownerTests (the owner and every agent; 20 keys)
//   jo settings set <key> <value>   the owner only, on the page or from their own terminal (every key).
//     A token or the main orch: Only the owner changes orch-wide settings.
//     An agent's shell: Only the owner can change orch-wide settings, on the page or from their own terminal.
//     (ownerTests and buildCacheGB name their own texts.)
//     Mark off: Restart orch at normal priority to change orch-wide settings.
//                                            a value outside the rule is refused and nothing changes; a call holding
//                                            several keys is refused whole (exit 1)
//                                            (jo settings set maxDevs 3 | jo settings set tts '{"provider":"kokoro"}')
//                                            ownerTests on|off; anyone but the owner, and mark off:
//       Only the owner can turn the owner-test runner on or off, on the page or from their own terminal.
//       Restart orch at normal priority to turn the owner-test runner on or off.
//                                            another value: "ownerTests is on or off." (exit 1)
//                                            buildCacheGB: a whole number 1 to 500 (GB, default 10), else
//                                            "buildCacheGB must be a whole number of GB from 1 to 500" (exit 1); an
//                                            agent's shell, and mark off:
//       Only the owner can set the build cache limit, on the page or from their own terminal.
//       Restart orch at normal priority to set the build cache limit.
//                                            an engine that has not loaded 1.9.x: exit 1, nothing sent, "Restart
//                                            orch to set buildCacheGB."
//   Any project command takes --project <id> (or JO_PROJECT), or runs inside the project's repository.
//
// The owner and the main orch:
//   jo chat "text" [--kind feature|bug] [--file x.zip]   write to the lead (what the page's chat does); while setup is
//                                            open it is refused, exit 1: "Setup isn't done yet. Finish it in the
//                                            Setup thread, then send this again."
//   jo say A28 "text" [--file x.png]          write to an agent in the main room  |  jo room close A28 ends the talk
//   jo answer Q1 "text" | --json '{"id":"choice"}' [--note "..."]   answer a question's form (what the page's Send does)
//   jo withdraw Q1 Q2 --why "..." [--prompt "..."] [--say "..."]   withdraw questions; the asking agent resumes
//   jo up | down | url                       run the engine (detached) / stop it; url: the secure name
//                                            (https://<tailscaleCert>:<httpsPort>/) first when there is one
//   jo status [--json]                       the status file (1.7.0): what orch is doing, what shipped, what needs you.
//                                            Running: "orch 1.7.0 running · pid 4242 · up 2 h 10 min" + the text. Not
//                                            answering within 2 s: "orch is not running · status written 18:04 on 27 Dec
//                                            (2 h 5 min ago)" + ORCH_HOME/status.md; no file: "orch is not running and
//                                            has written no status yet." (exit 1). An engine before 1.7.0: the --detail
//                                            output + "Restart orch to get the status file."
//   jo status --detail                       the output before 1.7.0: a project's engine, else the project list
//   jo start | pause                         let the engine start work / stop starting new work; jo start on a
//                                            project whose setup is open prints one more line: "Setup isn't done
//                                            yet: the Setup Agent runs first, the lead takes features once it is done."
//   jo logs [A12]                            the engine log, or what an agent did
//   jo doctor [--fix]                        is everything alive? --fix restarts and wakes the main orch
//   jo release drop <version> --why "..."    the owner only, from their own terminal (or the page's Drop release): a
//                                            release not achieved or patched stops for good: its agents end, its open
//                                            questions are withdrawn, its talks close; it stays in the record as
//                                            dropped (reason, time, the stage it was in); nothing in git changes and
//                                            its number is never used again. A leading v is accepted. Refused, exit 1:
//                                            "Only the owner can drop a release, on the page or from their own
//                                            terminal." | "jo release drop needs a version: jo release drop <version>
//                                            --why "..."" | "No such release: 1.9.0" | "1.0.3 is achieved: only a
//                                            release that is not achieved or patched can be dropped." (patched the
//                                            same) | "1.1.0 was already dropped at 18:04." | "--why needs a reason: why
//                                            you drop it (1 to 500 characters)."
//   jo release mode [<v>] quick|normal|full --why "..." [--risk logins,tokens]   the owner or the release's product
//                                            owner (1.7.0): the release's QAQC mode until tasking starts; prints
//                                            "1.8.0 QAQC: Full · touches logins, tokens". Risk words money, customer-data,
//                                            logins, tokens, owner-check, file-routes make it Full for good. Refusals:
//                                            docs/cli.html (11, in order)
//   jo release retry [<v>]                   the owner only: a stopped Quick release gets 3 more tries, test command now
//                                            ("1.8.0 goes on: test command now (try 4 of 6).")
//   jo escalation close E1 [--text "..."]  |  jo agent retry A12  |  jo release stage 5.0.0 build (never dropped)
//   jo agent spawn --role product-owner [--release 5.0.0] [--doc <folder>] --prompt "..." | --prompt-file f.md
//                                            a one-off job for a persona (fix a document, redo a video); --doc: done only
//                                            when every page of it has its video
//   jo release git 5.0.0 build|ship          retry the lead's commit, or its tag + ship, after a fix
//   jo install | uninstall                   launchd: the engine and the doctor survive reboots
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { homeUrl, loadConfig, ROOT } from '../lib/config.mjs';
import { movedText } from '../lib/projects.mjs';
import { isReal } from '../lib/flow.mjs';
import { MOVED_KEYS } from '../lib/settings.mjs';
import { showLine } from '../lib/ownertest.mjs';

const cfg = loadConfig();
const [, , ...argv] = process.argv;
const die = (m) => { console.error(m); process.exit(1); };
// Flags that take a value. One given alone or followed straight by another flag is refused before anything is sent:
// `jo project update proja --ship` once stored the project's ship command as "true". '' is a value (--ship '' removes).
const VALUE_FLAGS = ['accept', 'blocker', 'brief-file', 'chat', 'color', 'commit', 'deps', 'desc', 'doc', 'enabled',
  'failures-file', 'file', 'form', 'from', 'goal', 'html', 'id', 'items', 'json', 'kind', 'knowledge', 'log', 'logo', 'major',
  'max', 'metrics-file', 'min', 'must-answer', 'n', 'name', 'none', 'note', 'options', 'pages', 'paths', 'pid', 'project',
  'prompt', 'prompt-file', 'qaqc-mode', 'refs', 'release', 'repo', 'risk', 'role', 'say', 'ship', 'summary', 'tail', 'task',
  'test', 'text', 'title', 'to', 'timeout', 'topic', 'until', 'value', 'verdict', 'video', 'why', 'with'];
// Flags that never take a value (jo show --all 1.1.0 keeps 1.1.0 as the release).
const BARE_FLAGS = ['all', 'detail', 'fix', 'list', 'product'];
// Flags that may be given more than once (jo lead-message --file a.png --file b.png): their values make a list.
const MANY_FLAGS = ['file', 'with'];
function parseArgs(args) {
  const flags = {};
  const pos = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith('--')) { pos.push(a); continue; }
    // --flag=value is --flag value, split at the first "=" only; --why= is an empty value (1.4.0 C1: --from=0.4.0 was
    // read as a flag named from=0.4.0 and dropped).
    const eq = a.indexOf('=');
    if (eq > 2) {
      const k = a.slice(2, eq);
      if (BARE_FLAGS.includes(k)) return { error: `--${k} takes no value` };
      const v = a.slice(eq + 1);
      flags[k] = MANY_FLAGS.includes(k) && flags[k] !== undefined ? [flags[k]].flat().concat(v) : v;
      continue;
    }
    const k = a.slice(2);
    if (args[0] === 'status' && k === 'json') { flags.json = true; continue; } // jo status --json takes no value (jo answer --json does)
    const has = args[i + 1] !== undefined && !args[i + 1].startsWith('--');
    if (VALUE_FLAGS.includes(k) && !has) return { error: `--${k} needs a value (use --${k} '' to remove it)` };
    if (has && !BARE_FLAGS.includes(k)) { const v = args[++i]; flags[k] = MANY_FLAGS.includes(k) && flags[k] !== undefined ? [flags[k]].flat().concat(v) : v; }
    else flags[k] = true;
  }
  return { flags, pos };
}
const parsed = parseArgs(argv);
if (parsed.error) die(parsed.error);
const { flags, pos } = parsed;
const HOME = homeUrl(cfg);
// Which project a command is for: agents have JO_URL; the owner names it (--project, JO_PROJECT) or stands in its
// repository. Home commands (jo project ..., jo up, jo status) need none.
const BASE = process.env.JO_URL || (() => {
  const id = flags.project ?? process.env.JO_PROJECT ?? projectHere();
  return id ? `${HOME}/p/${encodeURIComponent(id)}` : null;
})();
function projectHere() {
  const dir = path.join(cfg.home, 'projects');
  if (!fs.existsSync(dir)) return null;
  const here = fs.realpathSync(process.cwd());
  let best = null;
  for (const id of fs.readdirSync(dir)) {
    let p; try { p = JSON.parse(fs.readFileSync(path.join(dir, id, 'project.json'), 'utf8')); } catch { continue; }
    if (p.archived) continue;
    let repo; try { repo = fs.realpathSync(p.repo); } catch { continue; }
    if ((here === repo || here.startsWith(repo + path.sep)) && (!best || repo.length > best.len)) best = { id: p.id, len: repo.length };
  }
  return best?.id ?? null;
}
const needProject = () => BASE ?? die('Which project? --project <id> (jo project list), JO_PROJECT, or run it inside the project\'s repository.');
const readJson = (f) => JSON.parse(fs.readFileSync(path.resolve(f), 'utf8'));
const text = () => flags.text ?? pos.slice(2).join(' ');

async function api(p, init, base = needProject()) {
  const headers = { 'content-type': 'application/json' };
  if (process.env.JO_TOKEN) headers.authorization = `Bearer ${process.env.JO_TOKEN}`;
  if (process.env.JO_MAIN) headers['x-jo-actor'] = 'main';
  let res;
  try { res = await fetch(base + p, { ...init, headers }); } catch (e) { if (p.startsWith('/api/room/')) throw e; die(`The engine is not answering at ${base}. Start it with: jo up`); }
  const body = await res.json().catch(() => ({ error: `${res.status} (not orch?)` }));
  if (!res.ok) die(body.exact ? body.error : `error: ${body.error}`); // a refusal whose text is the whole answer (1.3.0 F2, F3)
  return body;
}
const cmd = async (name, args) => {
  const r = await api('/api/cmd', { method: 'POST', body: JSON.stringify({ name, args }) });
  console.log(JSON.stringify(r.result, null, 2));
};
// The main scope: the projects (the Main agent's key, JO_TOKEN, works here too).
const homeCmd = async (name, args) => {
  const r = await api('/api/cmd', { method: 'POST', body: JSON.stringify({ name, args }) }, HOME);
  return r.result;
};
// A project keeps only major, ship, commit, knowledge; the rest is orch-wide (jo settings set): a moved flag is refused.
const camel = (k) => k.replace(/-(\w)/g, (_, c) => c.toUpperCase());
const settingsOf = () => {
  for (const [k, v] of Object.entries(flags)) if (MOVED_KEYS.includes(camel(k))) die(movedText(camel(k), v));
  const out = {};
  for (const k of ['major', 'ship', 'commit', 'knowledge']) if (flags[k] != null) out[k] = flags[k];
  if (flags['qaqc-mode'] != null) out.qaqcMode = flags['qaqc-mode']; // 1.7.0 M2: the owner only
  if (flags.test != null) out.test = flags.test; // M3
  return Object.keys(out).length ? out : undefined;
};
// 1.7.1 K3 (F189): an engine before 1.7.x ignores args it does not read, so jo setup done --qaqc-mode/--test was taken
// with both values dropped. jo asks the scope's /api/state first (only a 1.7.x engine sends qaqcModes: true; never
// package.json, the tree is 1.7.x already) and refuses before sending anything. An engine that does not answer: as
// for any command (api() says so).
const OLD_SETUP = '--qaqc-mode and --test need the restarted orch. Run jo setup done without them; the owner sets the QAQC mode and test command in project Settings > QAQC after the restart.';
const OLD_UPDATE = '--qaqc-mode and --test need the restarted orch. Set them in project Settings > QAQC after the restart.';
async function needModes(base, refusal) {
  if (flags['qaqc-mode'] == null && flags.test == null) return;
  const headers = process.env.JO_TOKEN ? { authorization: `Bearer ${process.env.JO_TOKEN}` } : {};
  let payload;
  try {
    const r = await fetch(`${base}/api/state`, { headers, signal: AbortSignal.timeout(30_000) });
    if (!r.ok) return;
    payload = await r.json();
  } catch { return; }
  if (payload?.qaqcModes !== true) die(refusal);
}
/** The engine's orch-wide part of the payload (settings, secure name, ports), or null when it does not answer. */
async function orchInfo() {
  try { const r = await fetch(`${HOME}/api/state`, { signal: AbortSignal.timeout(5000) }); return r.ok ? (await r.json()).orch ?? null : null; } catch { return null; }
}
/** The orch-wide settings the engine answers with now, or null when it does not answer (settings.set then says why). */
async function settingsNow() {
  const headers = { 'content-type': 'application/json' };
  if (process.env.JO_TOKEN) headers.authorization = `Bearer ${process.env.JO_TOKEN}`;
  if (process.env.JO_MAIN) headers['x-jo-actor'] = 'main';
  try {
    const r = await fetch(`${HOME}/api/cmd`, { method: 'POST', headers, body: JSON.stringify({ name: 'settings.show', args: {} }), signal: AbortSignal.timeout(5000) });
    return r.ok ? (await r.json()).result ?? null : null;
  } catch { return null; }
}
async function settings(sub) {
  if (sub === 'set') {
    const k = pos[2] ?? die('jo settings set <key> <value>   (jo settings: every key)');
    if (pos[3] === undefined && flags.value === undefined) die(`jo settings set ${k} <value>`);
    const v = flags.value ?? pos.slice(3).join(' ');
    let value = v;
    if (k === 'tts' && /^\s*\{/.test(v)) { try { value = JSON.parse(v); } catch { die('The voice: { provider, voice, rate }. Not saved.'); } }
    // An engine that has not loaded 1.9.x has no buildCacheGB in its settings (1.9.0 B6): it would refuse the key as
    // unknown, so jo says what to do and sends nothing.
    if (k === 'buildCacheGB') {
      const all = await settingsNow();
      if (all && typeof all === 'object' && !Array.isArray(all) && !('buildCacheGB' in all)) die('Restart orch to set buildCacheGB.');
    }
    const r = await homeCmd('settings.set', { key: k, value });
    const show = (x) => (typeof x === 'object' && x !== null ? JSON.stringify(x) : String(x));
    const copied = r.copied && (r.copied.agents || r.copied.rnd) ? ` Copied transcripts for ${r.copied.agents} agent(s) and ${r.copied.rnd} thread(s).` : '';
    return console.log(`Saved: ${r.key} = ${show(r.value)}${r.also ? `; ${Object.entries(r.also).map(([a, b]) => `${a} = ${show(b)}`).join(', ')} too` : ''}. From the next job on, in every project.${copied}`);
  }
  if (sub && sub !== 'list') die('jo settings | jo settings set <key> <value>');
  const all = await homeCmd('settings.show', {});
  for (const [k, v] of Object.entries(all)) console.log(`${k.padEnd(18)} ${v === null ? '(not set)' : typeof v === 'object' ? JSON.stringify(v) : v}`);
}
async function project(sub, id) {
  const show = (p) => console.log(`${p.id.padEnd(16)} ${p.archived ? 'archived' : p.enabled ? (p.paused ? 'paused' : p.live ? 'running' : 'off') : 'disabled'}  ${p.name}  ${p.repo}${p.release ? `  ${p.release.id} ${p.release.stage}` : ''}${p.asks ? `  ${p.asks} waiting for you` : ''}`);
  const fields = () => ({ name: flags.name, repo: flags.repo, desc: flags.desc, logo: flags.logo != null ? (path.isAbsolute(String(flags.logo)) || !fs.existsSync(String(flags.logo)) ? flags.logo : path.resolve(String(flags.logo))) : undefined, color: flags.color, brief: flags['brief-file'] ? fs.readFileSync(path.resolve(flags['brief-file']), 'utf8') : undefined, settings: settingsOf() });
  switch (sub) {
    case undefined: case 'list': { const l = await homeCmd('project.list', {}); if (!l.length) console.log('No projects yet: jo project create --name "X" --repo /path/to/repo'); return l.forEach(show); }
    case 'show': return console.log(JSON.stringify(await homeCmd('project.show', { id: id ?? die('jo project show <id>') }), null, 2));
    case 'create': return console.log(JSON.stringify(await homeCmd('project.create', fields()), null, 2));
    case 'update': { // a new QAQC mode prints its line (1.7.0 M2): "Alpha's QAQC mode is now Full."
      await needModes(HOME, OLD_UPDATE);
      const r = await homeCmd('project.update', { id: id ?? die('jo project update <id> --name ... --repo ...'), ...fields(), enabled: flags.enabled });
      if (r?.said) { const { said, ...rest } = r; console.log(JSON.stringify(rest, null, 2)); return console.log(said); }
      return console.log(JSON.stringify(r, null, 2));
    }
    case 'archive': return console.log(JSON.stringify(await homeCmd('project.archive', { id }), null, 2));
    case 'unarchive': return console.log(JSON.stringify(await homeCmd('project.archive', { id, archived: false }), null, 2));
    case 'delete': return console.log(JSON.stringify(await homeCmd('project.delete', { id }), null, 2));
    case 'import': return console.log(JSON.stringify(await homeCmd('project.import', { from: flags.from ?? die('jo project import --from <old orch folder> --name X [--repo /path] [--major 5]'), name: flags.name, repo: flags.repo, major: flags.major, logo: flags.logo, color: flags.color }), null, 2));
    case 'open': { // the secure name when there is one: the browser trusts it, so install and offline work there
      const p = `/p/${encodeURIComponent(id ?? die('jo project open <id>'))}/`;
      const sec = (await orchInfo())?.secure;
      return console.log(`${sec ? sec.url : HOME}${p}`);
    }
    default: die('jo project list | show <id> | create --name --repo [--logo f|emoji] [--color #hex] [--desc] [--major N] | update <id> ... | archive <id> | unarchive <id> | delete <id> | import --from <dir> | open <id>');
  }
}

const [a0, a1] = pos;
const key = `${a0 ?? ''} ${a1 ?? ''}`.trim();

await main();

async function main() {
  const two = {
    'todo set': () => cmd('todo.set', { items: flags.items ?? text() }),
    'todo doing': () => cmd('todo.mark', { n: pos[2], status: 'doing' }),
    'todo done': () => cmd('todo.mark', { n: pos[2], status: 'done' }),
    'todo skip': () => cmd('todo.mark', { n: pos[2], status: 'skipped' }),
    'setup done': async () => (await needModes(needProject(), OLD_SETUP), cmd('setup.done', { summary: flags.summary ?? text(), major: flags.major, from: flags.from, qaqcMode: flags['qaqc-mode'], test: flags.test })),
    'setup reopen': () => cmd('setup.reopen', {}),
    'thread post': () => cmd('thread.post', { kind: flags.kind, text: text(), refs: flags.refs, release: flags.release, task: flags.task }),
    'remark resolve': () => cmd('remark.resolve', { id: pos[2], text: flags.text ?? pos.slice(3).join(' '), release: flags.release }),
    'roadmap set': () => cmd('roadmap.set', { n: flags.n, note: flags.note }),
    'release start': () => cmd('release.start', { title: flags.title, goal: flags.goal }),
    'release update': () => cmd('release.update', { release: flags.release ?? pos[2], doc: flags.doc, title: flags.title, goal: flags.goal }),
    'release stage': () => cmd('release.stage', { release: pos[2], stage: pos[3], why: flags.why }),
    'release drop': () => cmd('release.drop', { version: pos[2], why: flags.why }),
    // jo release mode [<version>] <quick|normal|full> --why "..." [--risk a,b] (1.7.0 M4); jo release retry <v> (Q7)
    'release mode': async () => {
      const [v, m] = pos[3] !== undefined ? [pos[2], pos[3]] : [undefined, pos[2]];
      const r = await api('/api/cmd', { method: 'POST', body: JSON.stringify({ name: 'release.mode', args: { version: v, mode: m, why: flags.why, risks: flags.risk === true ? undefined : flags.risk } }) });
      console.log(r.result?.line ?? JSON.stringify(r.result, null, 2));
    },
    'release retry': async () => {
      const r = await api('/api/cmd', { method: 'POST', body: JSON.stringify({ name: 'release.retry', args: { version: pos[2] } }) });
      console.log(r.result?.line ?? JSON.stringify(r.result, null, 2));
    },
    'release story': async () => cmd('release.story', { release: flags.release ?? pos[2], text: flags.text, video_html: await videoPage() }),
    'story facts': () => storyFacts(pos[2]),
    'release git': () => cmd('release.git', { release: pos[2], step: pos[3] }),
    'engine done': () => cmd('engine.done', { why: flags.why ?? text() }),
    'task add': () => cmd('task.add', { release: flags.release, id: flags.id, title: flags.title, desc: flags.desc, accept: flags.accept, deps: flags.deps, paths: flags.paths, blocker: flags.blocker }),
    'later add': () => cmd('later.add', { release: flags.release, title: flags.title ?? text(), why: flags.why, refs: flags.refs }),
    'task update': () => cmd('task.update', { release: flags.release, id: pos[2], title: flags.title, desc: flags.desc, accept: flags.accept, deps: flags.deps, paths: flags.paths }),
    // a Quick release's T1 (1.7.0 Q3): every file it changed, after --paths (space or comma separated)
    'task done': () => cmd('task.done', { release: flags.release, task: pos[2], paths: flags.paths === undefined ? undefined : [...String(flags.paths).split(','), ...pos.slice(3)].map((x) => x.trim()).filter(Boolean), text: flags.text }),
    'task reject': () => cmd('task.reject', { release: flags.release, task: flags.task, why: flags.why ?? text() }),
    'task remark': () => cmd('task.remark', { release: flags.release, task: flags.task, text: text() }),
    'ops plan': () => cmd('ops.plan', flags.none ? { release: flags.release, none: flags.none } : { release: flags.release, ops: readJson(flags.file ?? die('--file ops.json, or --none "why"')) }),
    'ops done': () => cmd('ops.done', { release: flags.release, op: pos[2] ?? die('which operation? jo ops done O1 --text ...'), text: flags.text }),
    'ops fail': () => cmd('ops.fail', { release: flags.release, op: pos[2] ?? die('which operation? jo ops fail O1 --text ...'), text: flags.text }),
    'qaqc plan': () => cmd('qaqc.plan', { release: flags.release, aspects: readJson(flags.file ?? die('--file is required')) }),
    'qaqc verdict': () => cmd('qaqc.verdict', { release: flags.release, verdict: flags.verdict, summary: flags.summary, doc: flags.doc, failures: flags['failures-file'] ? readJson(flags['failures-file']) : [], metrics: flags['metrics-file'] ? readJson(flags['metrics-file']) : null }),
    'bug confirm': () => cmd('bug.confirm', { release: flags.release, chat: flags.chat, failures: readJson(flags['failures-file'] ?? die('--failures-file is required')) }),
    'escalation close': () => cmd('escalation.close', { id: pos[2], text: flags.text }),
    'room join': () => roomSay('room.join', flags.text ?? pos.slice(2).join(' ')),
    'room say': () => roomSay('room.say', flags.text ?? pos.slice(2).join(' ')),
    'room wait': () => roomWait(),
    'room leave': () => cmd('room.leave', { text: flags.text ?? pos.slice(2).join(' '), product: !!flags.product }),
    'room close': () => cmd('room.close', { agent: pos[2] }),
    'room hook': () => roomHook(),
    'doc new': () => docNew(pos[2], flags),
    'doc check': () => docCheck(pos[2]),
    'agent retry': () => cmd('agent.retry', { agent: pos[2], text: flags.text }),
    'agent spawn': () => cmd('agent.spawn', { role: flags.role, release: flags.release, doc: flags.doc, prompt: flags['prompt-file'] ? fs.readFileSync(path.resolve(flags['prompt-file']), 'utf8') : flags.prompt }),
  };
  if (two[key]) return two[key]();
  switch (a0) {
    case 'project': return project(pos[1], pos[2]);
    case 'projects': return project('list');
    case 'ask': return ask();
    case 'wait': return waitFor();
    case 'video': return videoCmd(pos[1], flags);
    case 'lead-message': return leadMessage();
    case 'owner-test': return ownerTest(pos[1]);
    case 'attach': { // the Main agent has no project: its thread is home's, wherever its shell is (1.3.1 J2)
      const args = { paths: pos.slice(1).map((f) => (f.startsWith('~/') ? path.join(os.homedir(), f.slice(2)) : path.resolve(f))), text: flags.text };
      // A home session has JO_HOME_URL and no JO_URL (lib/rnd.mjs): BASE then comes from the cwd, and a project
      // repository there sent the home token to /p/<id>, which answered 401 (F123).
      const home = process.env.JO_HOME_URL && !process.env.JO_URL;
      return BASE && !home ? cmd('attach', args) : console.log(JSON.stringify(await homeCmd('attach', args), null, 2));
    }
    case 'remark': return cmd('remark', { to: flags.to, text: flags.text ?? pos.slice(1).join(' '), task: flags.task, refs: flags.refs, release: flags.release });
    case 'chat': return chat();
    case 'say': return cmd('chat.send', { to: pos[1], text: flags.text ?? pos.slice(2).join(' '), attachments: await uploads() });
    case 'read': return docRead(pos[1], flags);
    case 'answer': return cmd('question.answer', { question: pos[1], text: flags.text ?? pos.slice(2).join(' '), answers: flags.json ? JSON.parse(flags.json) : undefined, note: flags.note });
    case 'withdraw': return cmd('question.withdraw', { ids: pos.slice(1).join(','), why: flags.why, prompt: flags.prompt, say: flags.say });
    case 'start': { // the result as today; while setup is open its note on the next line (1.2.7 J1)
      const r = await api('/api/cmd', { method: 'POST', body: JSON.stringify({ name: 'engine.start', args: {} }) });
      const { note, ...rest } = r.result ?? {};
      console.log(JSON.stringify(rest, null, 2));
      if (note) console.log(note);
      return;
    }
    case 'pause': return cmd('engine.pause', {});
    case 'show': return show(pos[1], !!flags.all);
    // jo status: the status file (1.7.0 S5); --detail: the output before 1.7.0 (a project's engine, else the list)
    case 'status': return flags.detail ? (BASE ? status() : project('list')) : statusFile();
    case 'url': { // the secure name first (trusted certificate: install and offline work there), then as before
      const sec = (await orchInfo())?.secure;
      if (sec) console.log(`${sec.url}/   secure name (certificate until ${sec.until.slice(0, 10)})${BASE?.startsWith(`${HOME}/p/`) ? `   this project: ${sec.url}${BASE.slice(HOME.length)}/` : ''}`);
      return console.log(`${HOME}/   demo: ${HOME}/demo/${BASE ? `   this project: ${BASE}/` : ''}`);
    }
    case 'settings': return settings(pos[1]);
    case 'up': return up();
    case 'down': return down();
    case 'logs': return logs(pos[1]);
    case 'doctor': return (await import('../lib/doctor.mjs')).doctor(cfg, { fix: !!flags.fix });
    case 'install': return (await import('../lib/doctor.mjs')).install(cfg);
    case 'uninstall': return (await import('../lib/doctor.mjs')).uninstall(cfg);
    case undefined: case 'help': case '-h': case '--help': {
      const src = fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n');
      return console.log(src.slice(1, src.findIndex((l) => l.startsWith('import'))).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
    }
    default: die(`unknown command: ${pos.join(' ')} (jo help)`);
  }
}

async function uploads() {
  const attachments = [];
  for (const f of [flags.file].flat().filter(Boolean)) {
    const r = await fetch(`${needProject()}/api/upload?name=${encodeURIComponent(path.basename(f))}`, { method: 'POST', body: fs.readFileSync(f) });
    const j = await r.json();
    if (!r.ok) die(`upload failed: ${j.error}`);
    attachments.push(j.path);
  }
  return attachments;
}
async function chat() {
  const attachments = await uploads();
  return cmd('chat.send', { text: flags.text ?? pos.slice(1).join(' '), kind: flags.kind, attachments });
}

async function getState() { return (await api('/api/state')).state; }

// jo owner-test (1.6.0 R1, R5, R7): the engine checks everything in the order of its refusals and runs the script; jo
// sends absolute paths, then waits on ownerTest.show (every second) and prints the first line, the last 200 log lines
// and the result line, exiting with the script's code (124 timed out, 125 stopped). With no project (the root URL)
// the engine answers that it is a project command.
async function ownerTest(sub) {
  const base = BASE ?? HOME;
  const call = async (name, args) => (await api('/api/cmd', { method: 'POST', body: JSON.stringify({ name, args }) }, base)).result;
  const abs = (f) => (f === undefined || f === true ? undefined : path.resolve(String(f).startsWith('~/') ? path.join(os.homedir(), String(f).slice(2)) : String(f)));
  if (sub === 'list') { for (const l of (await call('ownerTest.list', {})).lines) console.log(l); return; }
  if (sub === 'log') { const r = await call('ownerTest.log', { id: pos[2], tail: flags.tail }); return process.stdout.write(r.text); }
  if (sub !== 'run') die('jo owner-test run <script> [--with <file>]... [--timeout <min>] | jo owner-test list | jo owner-test log <OTn> [--tail N]');
  const withs = [flags.with].flat().filter((f) => f !== undefined && f !== true).map(abs);
  const { id } = await call('ownerTest.run', { script: abs(pos[2]), with: withs, timeoutMin: flags.timeout });
  // While it waits the engine may stop or restart (1.6.1 E2): a call that gets no answer (refused, reset, a 5xx, none
  // in 10 s) is tried again every second; an answer goes on as before (after a restart the record says stopped, orch
  // stopped). 1.6.2 G4: 15 s after the start of the first call that got no answer, jo starts no new call, gives up the
  // one still open and prints the stopped line, exit 125 (1.6.1 checked only after a call and gave each one at least
  // 2 s, so the line came at up to 18 s: F179). Never api()'s "Start it with: jo up".
  let since = null;
  const soft = async (name, args, { quiet = false } = {}) => {
    const headers = { 'content-type': 'application/json', ...(process.env.JO_TOKEN ? { authorization: `Bearer ${process.env.JO_TOKEN}` } : {}), ...(process.env.JO_MAIN ? { 'x-jo-actor': 'main' } : {}) };
    for (;;) {
      const t = Date.now();
      if (since != null && t - since >= 15_000) {
        const rest = since + 15_100 - Date.now(); // the line at 15.1 s: never before 15 s, however the start is timed
        if (rest > 0) await new Promise((ok) => setTimeout(ok, rest));
        if (quiet) return null;
        console.log(`${id} stopped: orch stopped.`);
        process.exit(125);
      }
      let res = null, body = null;
      try {
        res = await fetch(`${base}/api/cmd`, { method: 'POST', headers, body: JSON.stringify({ name, args }), signal: AbortSignal.timeout(since == null ? 10_000 : Math.max(1, Math.min(10_000, since + 15_000 - t))) });
        body = await res.json().catch(() => null);
      } catch { res = null; }
      if (res && body && res.status < 500) { since = null; if (!res.ok) return quiet ? null : die(body.exact ? body.error : `error: ${body.error}`); return body.result; }
      since ??= t;
      const wait = Math.min(1000, since + 15_000 - Date.now());
      if (wait > 0) await new Promise((ok) => setTimeout(ok, wait));
    }
  };
  const said = new Set();
  for (;;) {
    const r = await soft('ownerTest.show', { id });
    if ((r.state === 'queued' || r.state === 'running') && r.text && !said.has(r.state)) { said.add(r.state); console.log(r.text); }
    if (r.exitCode != null) {
      const log = (await soft('ownerTest.log', { id, tail: 200 }, { quiet: true })) ?? { text: '' };
      if (log.text) process.stdout.write(log.text.endsWith('\n') ? log.text : `${log.text}\n`);
      console.log(r.text);
      process.exit(r.exitCode);
    }
    await new Promise((ok) => setTimeout(ok, 1000));
  }
}


// jo lead-message (1.2.0 R1, R5): the engine checks everything (who sends, the project, the text, the files in the
// clone) and answers with the refusal's exact text. --list prints one line per message, the newest last.
async function leadMessage() {
  if (flags.list) {
    const r = await api('/api/cmd', { method: 'POST', body: JSON.stringify({ name: 'lead.list', args: {} }) });
    const l = r.result.messages;
    if (!l.length) return console.log('No messages to Lead rooms yet.');
    const hm = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '-' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
    for (const m of l) console.log(`${m.id}  to ${m.to}  ${m.kind}  ${m.status}${m.deliveredAs ? ` as ${m.deliveredAs}` : ''}  ${hm(m.decidedAt ?? m.at)}  (thread ${m.thread})`);
    return;
  }
  if (flags.to === undefined) die('jo lead-message --to <project id, or . for this project> [--kind feature|bug] "text" [--file <path in your clone>]...');
  const files = [flags.file].flat().filter((f) => f !== undefined && f !== true).map(String);
  return cmd('lead.message', { to: flags.to, kind: flags.kind, text: flags.text ?? pos.slice(1).join(' '), files });
}

// jo ask --form form.json --video q.tsvg [--title "..."]: one video that explains, one form with every decision.
async function ask() {
  if (!flags.form) die('jo ask --form form.json --video q.tsvg   (form.json = { "title": "one line", "questions": [{ "id", "q", "options": [...], "recommended": 0, "why" }] })');
  const form = readJson(flags.form);
  return cmd('ask', { title: flags.title ?? form.title, form, video_html: await videoPage(), video_src: flags.video ? path.resolve(flags.video) : undefined, release: flags.release, must_answer: flags['must-answer'] ?? form.must_answer });
}

// jo wait: agents waited 29 of 66 hours in 5.0.0, mostly in `sleep 590` loops that overslept a finished run by minutes
// . This checks every 5 s and returns as soon as the run is done. Exit 0 = done, 2 = still running at --max.
async function waitFor() {
  const max = Math.min(Number(flags.max) || 9, 9.5) * 60_000;
  const log = flags.log && path.resolve(flags.log);
  const file = flags.file && path.resolve(flags.file);
  const pid = flags.pid ? Number(flags.pid) : null;
  if (!log && !file && !pid) die('jo wait --log run.log --until "^exit" | --file out.txt | --pid 123   [--max 9] [--tail 20]');
  let re = null;
  if (flags.until) { try { re = new RegExp(flags.until, 'm'); } catch (e) { die(`--until: ${e.message}`); } }
  const alive = (p) => { try { process.kill(p, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
  const t0 = Date.now();
  let why = null;
  for (;;) {
    if (file && fs.existsSync(file) && !log) why = `${flags.file} is there`;
    if (log && fs.existsSync(log) && re) {
      const m = fs.readFileSync(log, 'utf8').match(re);
      if (m) why = `${flags.log}: "${m[0].slice(0, 120)}"`;
    } else if (log && !re && pid == null && fs.existsSync(log)) why = `${flags.log} is there`;
    if (!why && pid != null && !alive(pid)) why = `pid ${pid} ended`;
    if (why || Date.now() - t0 >= max) break;
    await new Promise((r) => setTimeout(r, 5000));
  }
  const secs = Math.round((Date.now() - t0) / 1000);
  if (log && fs.existsSync(log)) {
    const lines = fs.readFileSync(log, 'utf8').split('\n');
    console.log(lines.slice(-(Number(flags.tail) || 20) - 1).join('\n').trimEnd());
  }
  if (why) { console.log(`-- done after ${secs} s: ${why}`); return; }
  console.log(`-- still running after ${secs} s: call \`jo wait\` again (do something else first if you can)`);
  process.exit(2);
}

// ── the main room ─────────────────────────────────────────────────────────
async function roomSay(name, text) {
  const options = typeof flags.options === 'string' ? flags.options.split('|') : [];
  return cmd(name, { topic: flags.topic, text, options, attachments: await uploads(), video_html: await videoPage(), video_src: flags.video ? path.resolve(flags.video) : undefined });
}
function roomNext(wait) { return api(`/api/room/next?wait=${wait}`); }
/** Stands by in the room. Short requests in a row, so an engine restart in between costs nothing. */
async function roomWait() {
  const end = Date.now() + Math.min(Number(flags.min) || 9, 9.5) * 60_000;
  while (Date.now() < end) {
    let r = null;
    try { r = await roomNext(Math.max(1, Math.min(25, Math.round((end - Date.now()) / 1000)))); } catch (e) { if (!/fetch failed|terminated/.test(e.message)) throw e; await new Promise((x) => setTimeout(x, 1500)); } // the engine restarts
    if (r?.news) return console.log(r.news);
  }
  console.log('The owner has not written yet. Finish with status "waiting" now: you stay in the room and are resumed the moment they write.');
}
/** Claude Code runs this after a tool call when the engine left the flag: what the owner wrote lands in the session. */
async function roomHook() {
  const r = await roomNext(0).catch(() => ({}));
  if (r.news) console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: `[orch, the main room] ${r.news}` } }));
}

/** A TSVG video as one HTML page that plays offline, with Kokoro voices baked in (owner feedback: Kokoro, never the
 *  browser's tiny-voca): tsvg make bakes the voices into the .tsvg, then tsvg pack --html. */
function bakeAndPack(src, out) {
  const run = (args) => spawnSync('tsvg', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const m = run(['make', src]);
  if (m.status !== 0) die(`tsvg make failed (fix the video, then again): ${(m.stderr || m.stdout || '').trim().slice(-600)}`);
  if (!/<voices\b/.test(fs.readFileSync(src, 'utf8'))) die(`${src}: no Kokoro voices after tsvg make (does it have narration and a kokoro tts?)`);
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  const p = run(['pack', src, '--html', out]);
  if (p.status !== 0 || !fs.existsSync(out)) die(`tsvg pack failed: ${(p.stderr || p.stdout || '').trim().slice(-400)}`);
  return out;
}
// jo video x.tsvg --html assets/page.html: the one way to put a video in a document
function videoCmd(src, f) {
  if (!src || !src.endsWith('.tsvg') || !fs.existsSync(src)) die('jo video <x.tsvg> --html <document>/assets/<page>.html');
  const out = typeof f.html === 'string' ? f.html : src.replace(/\.tsvg$/, '.html');
  bakeAndPack(path.resolve(src), path.resolve(out));
  console.log(`${out} · ${(fs.statSync(out).size / 1048576).toFixed(1)} MB · Kokoro voices baked. Embed: <iframe class="video" title="Video: ..." src="assets/${path.basename(out)}" loading="lazy" allowfullscreen></iframe>`);
}

/** --video x.tsvg (packed here) or its .html page, as HTML the page can play. */
async function videoPage() {
  let video_html = null;
  const v = flags.video && path.resolve(flags.video);
  if (v) {
    if (!fs.existsSync(v)) die(`no such video: ${v}`);
    if (v.endsWith('.tsvg')) {
      const out = path.join(path.dirname(v), `${path.basename(v, '.tsvg')}.page.html`);
      bakeAndPack(v, out);
      video_html = fs.readFileSync(out, 'utf8');
    } else if (/\.html?$/.test(v)) video_html = fs.readFileSync(v, 'utf8');
    else die('--video is a .tsvg file (packed for you) or the .html page of one (tsvg pack x.tsvg --html x.html)');
  }
  return video_html;
}

/** One aspect's verdict in jo show (1.5.0 G10): "behaviour pass 3 to later (L4-L6)". */
function aspectLine(q) {
  const later = (q.failures ?? []).filter((f) => !isReal(f) && f.later).map((f) => f.later);
  const span = later.length === 1 ? later[0] : later.every((id, i) => i === 0 || Number(id.slice(1)) === Number(later[i - 1].slice(1)) + 1) ? `${later[0]}-${later.at(-1)}` : later.join(', ');
  return `${q.aspect} ${q.verdict}${later.length ? ` ${later.length} to later (${span})` : ''}`;
}

// jo show's second line (1.7.0 M10): the release's QAQC mode, or for a Quick release its test command result. Only with
// a 1.7.0 engine (its payload says qaqcModes).
function modeShow(payload, r) {
  if (!payload.qaqcModes) return null;
  const word = { quick: 'Quick', normal: 'Normal', full: 'Full' };
  const def = word[payload.project?.settings?.qaqcMode] ? payload.project.settings.qaqcMode : 'normal';
  const m = r.qaqcMode;
  if (m?.mode === 'quick') {
    const t = (r.tests ?? []).at(-1);
    const max = r.testMax ?? 3;
    if (!t) return 'Test command: not run yet';
    const s = Math.round(t.ms / 1000);
    const dur = s < 60 ? `${s} s` : `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ''}`;
    return t.exit === 0 ? `Test command: passed (try ${t.n} of ${max}, exit 0, ${dur})` : `Test command: failed (try ${t.n} of ${max}, exit ${t.exit})`;
  }
  if (!m || !word[m.mode]) return ['queued', 'planning'].includes(r.stage) ? `QAQC: not set (project default ${word[def]})` : 'QAQC: Full · before modes';
  const parts = [`QAQC: ${word[m.mode]}`];
  if (m.risks?.length) parts.push(`touches ${m.risks.join(', ')}`);
  parts.push(m.by === 'parent' ? m.why || 'kept' : m.by === 'default' ? 'project default' : `set by the ${m.by === 'owner' ? 'owner' : 'product owner'}`);
  return parts.join(' · ');
}

async function show(id, all = false) {
  const payload = await api('/api/state');
  const s = payload.state;
  const me = process.env.JO_AGENT && s.agents.find((a) => a.id === process.env.JO_AGENT);
  if (/^M\d+$/.test(id ?? '')) { // one thread item, whole
    const m = s.releases.flatMap((x) => x.thread).find((x) => x.id === id) ?? die(`no thread item ${id}`);
    return console.log(`${m.id} ${m.at} ${m.by}${m.agent ? ` ${m.agent}` : ''} [${m.kind}${m.to ? ` -> ${m.to}` : ''}${m.status ? ` ${m.status}` : ''}${m.task ? ` ${m.task}` : ''}]\n${m.text}${m.refs?.length ? `\nrefs: ${m.refs.join(', ')}` : ''}${m.resolution ? `\nsettled: ${m.resolution}` : ''}`);
  }
  if (me?.todo?.length && !id) console.log(`Your task list (the owner sees it; \`jo todo done <n>\` as you go):\n${me.todo.map((t, i) => `  ${i + 1}. [${t.status}] ${t.text}`).join('\n')}\n`);
  const r = s.releases.find((x) => x.id === (id || me?.release));
  if (!r) {
    console.log(`Roadmap: ${s.roadmap.n ?? '?'} release(s)${s.roadmap.note ? ` (${s.roadmap.note})` : ''}`);
    for (const x of s.releases) console.log(`  ${x.id.padEnd(8)} ${x.stage.padEnd(10)} ${x.title}`);
    const chat = me?.chat && s.chat.find((m) => m.id === me.chat);
    if (chat) console.log(`\nThe owner's message ${chat.id}: ${chat.text}${chat.attachments?.length ? `\nattached: ${chat.attachments.join(', ')}` : ''}`);
    const qs = s.questions.filter((q) => q.agent === me?.id);
    for (const q of qs) console.log(`${q.id} [${q.status}] ${q.text}${q.answer ? ` -> ${q.answer}` : ''}`);
    return;
  }
  const L = [];
  L.push(`# ${r.id} ${r.title}  [${r.kind}${r.parent ? ` of ${r.parent}` : ''}]  stage: ${r.stage}`);
  const ml = modeShow(payload, r);
  if (ml) L.push(ml);
  if (r.stopped) L.push(`Stopped: ${r.stopped.why} (jo release retry ${r.id}, or jo release drop ${r.id} --why "...")`);
  L.push(`Goal: ${r.goal || '-'}`, `Release document: ${r.doc ?? '-'}`);
  const fl = (f) => `- ${f.id} [${f.kind ? `${f.kind}, ` : ''}${f.sev}] (${f.aspect}) ${f.title}${f.detail ? ` :: ${f.detail}` : ''}${f.where ? `\n    where: ${f.where}` : ''}${f.proof ? `\n    proof: ${f.proof}` : ''}${f.expected ? `\n    expected: ${f.expected}  actual: ${f.actual ?? '-'}` : ''}${f.shot ? `\n    screenshot: ${f.shot}` : ''}`;
  if (r.git?.build?.sha) L.push(`Build commit: ${r.git.build.sha.slice(0, 9)} (git show ${r.git.build.sha.slice(0, 9)})`);
  const ot = showLine((s.ownerTests ?? []).filter((x) => x.release === r.id)); // 1.6.0 R10
  if (ot) L.push(ot);
  if (r.failures.length) { L.push('', '## Failures to fix'); for (const f of r.failures) L.push(fl(f)); }
  const qf = r.qaqc.flatMap((q) => q.failures ?? []);
  if (me?.job === 'lessons') { L.push('', '## QAQC failures to learn from'); for (const f of qf.filter((x) => isReal(x) && (me.lessons ?? []).includes(x.id))) L.push(fl(f)); for (const f of s.chat.flatMap((m) => (m.confirmed === r.id ? m.failures : [])).filter((x) => (me.lessons ?? []).includes(x.id))) L.push(fl(f)); }
  L.push('', '## Thread');
  // Every agent starts with \`jo show\`; the whole 5.0.0 thread was 438 KB (~110k tokens) per read. By default:
  // open items, the agent's own and the last 12 in full; settled ones as a line; older ones only counted.
  const full = (m) => all || m.status === 'open' || (me && (m.agent === me.id || (me.task && m.task === me.task)));
  const recent = new Set(r.thread.slice(-12).map((m) => m.id));
  const lined = new Set(r.thread.slice(-40).map((m) => m.id));
  const hidden = r.thread.filter((m) => !full(m) && !recent.has(m.id) && !lined.has(m.id)).length;
  if (hidden) L.push(`(${hidden} older settled items not shown: \`jo show M<n>\` for one, \`jo show --all\` for the whole thread)`);
  const cut = (t, n) => (t.length > n ? `${t.slice(0, n)}...` : t);
  for (const m of r.thread) {
    if (!full(m) && !recent.has(m.id)) { if (lined.has(m.id)) L.push(`- ${m.id} ${m.by} [${m.kind}${m.to ? ` -> ${m.to}` : ''}${m.status ? ` ${m.status}` : ''}${m.task ? ` ${m.task}` : ''}] ${cut(m.text.replace(/\s+/g, ' '), 140)}`); continue; }
    L.push(`- ${m.id} ${m.by}${m.agent ? ` ${m.agent}` : ''} [${m.kind}${m.to ? ` -> ${m.to}` : ''}${m.status ? ` ${m.status}` : ''}${m.task ? ` ${m.task}` : ''}] ${m.text}${m.refs?.length ? `  (refs: ${m.refs.join(', ')})` : ''}${m.resolution ? `\n    settled: ${m.resolution}` : ''}`);
  }
  L.push('', '## Tasks');
  const mine = me?.task ? r.tasks.find((t) => t.id === me.task) : null;
  for (const t of r.tasks) L.push(`- ${t.id} [${t.status}] ${t.title}${t.deps.length ? `  after ${t.deps.join(',')}` : ''}${t.paths.length ? `  owns ${t.paths.join(',')}` : ''}${t.remark ? `\n    remark: ${all || me?.task === t.id || mine?.deps.includes(t.id) ? t.remark : cut(t.remark.replace(/\s+/g, ' '), 200)}` : ''}${me?.task === t.id || (me?.role === 'task-manager' && (all || t.status !== 'done')) ? `\n    desc: ${t.desc}\n    done when: ${t.accept}` : ''}`);
  if (r.qaqcPlan.length) { L.push('', '## QAQC plan'); for (const p of r.qaqcPlan) { const q = r.qaqc.find((x) => x.aspect === p.id); L.push(`- ${p.id} ${p.title}: ${all || ['qaqc', 'task-manager'].includes(me?.role) ? p.why : cut(p.why.replace(/\s+/g, ' '), 120)}${q ? `  [${q.status}${q.verdict ? ` ${q.verdict}` : ''}] ${q.summary ?? ''}` : ''}`); if (q?.verdict) L.push(`    ${aspectLine(q)}`); } }
  if (r.ops?.length || r.ops_none || r.carried_ops?.length) {
    L.push('', '## Release operations (run by a developer once QAQC passes)');
    if (r.ops_none) L.push(`- none: ${r.ops_none}`);
    for (const o of r.ops ?? []) L.push(`- ${o.id} [${o.status}] ${o.title}\n    what: ${o.what}${o.verify ? `\n    check: ${o.verify}` : ''}${o.note ? `\n    note: ${o.note}` : ''}`);
    for (const o of r.carried_ops ?? []) L.push(`- from ${o.from}/${o.id} (never ran) ${o.title}: ${o.what}`);
  }
  const qs = s.questions.filter((q) => q.release === r.id);
  if (r.later?.length) { L.push('', '## Later (deferred to a next release)'); for (const l of r.later) L.push(`- ${l.id} (${l.by}${l.taken ? `, taken by ${l.taken}` : ''}) ${l.title}${l.why ? `: ${l.why}` : ''}`); }
  if (r.stage === 'build') L.push('', `Scope is frozen while ${r.id} builds: new work goes to \`jo later add\`; a task only with --blocker (${r.tasks.filter((t) => t.added_in === 'build').length}/3 used).`);
  if (qs.length) { L.push('', '## Questions to the owner'); for (const q of qs) L.push(`- ${q.id} [${q.status}] ${q.text}${q.answer ? `\n    answer: ${q.answer}` : ''}`); }
  console.log(L.join('\n'));
}

// jo status (1.7.0 S5, S6): the engine's status on the root URL (no token needed). Not answering within 2 s: the last
// file in ORCH_HOME and how old it is. An older engine with no route: today's output, then the restart line.
// A function declaration: the command switch above runs (top-level await) before a const here would be set.
function ago(ms) { const m = Math.max(0, Math.round(ms / 60_000)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`; }
async function statusFile() {
  const mdF = path.join(cfg.home, 'status.md');
  const jsF = path.join(cfg.home, 'status.json');
  let res = null;
  try { res = await fetch(`${HOME}/api/status${flags.json ? '?json=1' : ''}`, { signal: AbortSignal.timeout(2000) }); } catch { res = null; }
  if (res && res.status === 404) { // an engine from before 1.7.0
    if (BASE) await status(); else await project('list');
    return console.log('Restart orch to get the status file.');
  }
  // The body is read within the same 2 s: an engine that stalls mid-answer reads as not running (the files below).
  let body = null;
  if (res && res.ok) { try { body = flags.json ? await res.json() : await res.text(); } catch { res = null; } }
  if (res && res.ok) {
    if (flags.json) return console.log(JSON.stringify(body, null, 2));
    const up = Date.now() - Date.parse(res.headers.get('x-orch-started-at') ?? '');
    console.log(`orch ${res.headers.get('x-orch-version') ?? '?'} running · pid ${res.headers.get('x-orch-pid') ?? '?'} · up ${Number.isNaN(up) ? '?' : ago(up)}`);
    return process.stdout.write(body);
  }
  let text = null, fields = null;
  try { text = fs.readFileSync(mdF, 'utf8'); } catch {}
  try { fields = JSON.parse(fs.readFileSync(jsF, 'utf8')); } catch {}
  if (flags.json) {
    console.log(JSON.stringify(fields ? { engine: { running: false }, ...fields } : { engine: { running: false }, written: null }, null, 2));
    if (!fields) process.exit(1);
    return;
  }
  if (text == null) { console.log('orch is not running and has written no status yet.'); process.exit(1); }
  const at = new Date(fields?.written ?? fs.statSync(mdF).mtime);
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const hm = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
  console.log(`orch is not running · status written ${hm} on ${at.getDate()} ${MON[at.getMonth()]} (${ago(Date.now() - at.getTime())} ago)`);
  process.stdout.write(text);
}

async function status() {
  const s = await getState();
  const e = s.engine;
  const age = e.heartbeat_at ? Math.round((Date.now() - Date.parse(e.heartbeat_at)) / 1000) : null;
  console.log(`engine pid ${e.pid ?? '-'} · ${e.paused ? 'PAUSED' : 'running'} · heartbeat ${age ?? '-'} s ago${e.rate_limited_until ? ` · usage limit until ${e.rate_limited_until}` : ''}${e.error ? `\nerror: ${e.error.split('\n')[0]}` : ''}`);
  if (e.stopped) console.log(`stopped: ${e.stopped.why}`);
  console.log(`roadmap: ${s.roadmap.n ?? '-'} release(s)`);
  for (const r of s.releases) console.log(`  ${r.id.padEnd(8)} ${r.stage.padEnd(10)} ${r.title}`);
  const run = s.agents.filter((a) => ['running', 'waiting', 'resume'].includes(a.status));
  console.log(`agents: ${run.length} active`);
  for (const a of run) console.log(`  ${a.id.padEnd(5)} ${a.status.padEnd(8)} ${a.role} ${a.job} ${a.release ?? ''} ${a.task ?? a.aspect ?? a.chat ?? ''}`);
  for (const t of (s.talks ?? []).filter((x) => x.status === 'open')) console.log(`in the main room: ${t.agent} ${t.role}${t.asks_at ? ' (waits for the owner)' : ''}: ${t.topic}`);
  const open = s.questions.filter((q) => q.status === 'open');
  if (open.length) console.log(`questions for the owner: ${open.map((q) => q.id).join(', ')}`);
  const esc = s.escalations.filter((x) => x.status === 'open');
  if (esc.length) console.log(`open escalations: ${esc.map((x) => `${x.id} ${x.text}`).join(' | ')}`);
}

function enginePid() {
  const f = path.join(cfg.home, 'engine.pid');
  const pid = fs.existsSync(f) ? Number(fs.readFileSync(f, 'utf8')) : 0;
  try { if (pid) { process.kill(pid, 0); return pid; } } catch {}
  return 0;
}

async function up() {
  fs.rmSync(path.join(cfg.home, 'down'), { force: true });
  const { LABELS } = await import('../lib/doctor.mjs');
  const plist = path.join(process.env.HOME, 'Library/LaunchAgents', `${LABELS.ENGINE_LABEL}.plist`);
  if (fs.existsSync(plist) && !enginePid()) {
    const { execFileSync } = await import('node:child_process');
    try { execFileSync('launchctl', ['bootstrap', `gui/${process.getuid()}`, plist], { stdio: 'ignore' }); } catch {}
    await new Promise((r) => setTimeout(r, 1500));
  }
  const pid = enginePid();
  if (pid) return console.log(`engine already up (pid ${pid}) at ${HOME}/`);
  fs.mkdirSync(cfg.home, { recursive: true });
  const out = fs.openSync(path.join(cfg.home, 'engine.out'), 'a');
  const child = spawn(process.execPath, [path.join(ROOT, 'lib/engine.mjs')], { cwd: ROOT, detached: true, stdio: ['ignore', out, out], env: process.env });
  child.unref();
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 250));
    try { await fetch(HOME + '/api/state'); return console.log(`engine up (pid ${child.pid}) at ${HOME}/   demo: ${HOME}/demo/`); } catch {}
  }
  die(`engine did not answer; see ${path.join(cfg.home, 'engine.out')}`);
}

async function down() {
  fs.mkdirSync(cfg.home, { recursive: true });
  fs.writeFileSync(path.join(cfg.home, 'down'), new Date().toISOString()); // the doctor leaves it down
  const { LABELS } = await import('../lib/doctor.mjs');
  const { execFileSync } = await import('node:child_process');
  try { execFileSync('launchctl', ['bootout', `gui/${process.getuid()}/${LABELS.ENGINE_LABEL}`], { stdio: 'ignore' }); } catch {}
  const pid = enginePid();
  if (!pid) return console.log('engine is not running');
  process.kill(pid, 'SIGTERM');
  console.log(`engine stopped (pid ${pid}); agents that are running keep going and are adopted on the next up`);
}

async function logs(agentId) {
  if (!agentId) {
    const f = path.join(cfg.home, 'engine.log');
    return console.log(fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').slice(-60).join('\n') : '(no log)');
  }
  const r = await api(`/api/log/${agentId}`);
  for (const l of r.lines) console.log(`${l.kind.padEnd(6)} ${l.text}`);
}

// ── documents ─────────────────────────────────────────────────────────────
function docTarget(p) {
  if (!p) die('which document? a page (.html) or a document folder');
  for (const c of [path.resolve(p), path.resolve(cfg.repo, p)]) if (fs.existsSync(c)) return c;
  die(`no such document: ${p}`);
}
async function docRead(p, f) {
  const { readDoc } = await import('../lib/mdfy.mjs');
  console.log(readDoc(docTarget(p), { all: !!f.all }));
}
async function docCheck(p) {
  const { checkDoc } = await import('../lib/mdfy.mjs');
  const r = checkDoc(docTarget(p));
  console.log(`${r.pages} page(s) · ${Object.entries(r.has).map(([k, v]) => `${v} ${k}`).join(' · ')}`);
  for (const x of r.problems) console.log(`problem: ${x}`);
  for (const k of r.missing) console.log(`missing: no ${k} yet (a person reads this: add one where it helps)`);
  if (r.problems.length) process.exit(1);
}
function docNew(dir, f) {
  if (!dir) die('jo doc new <folder> --title "..." [--pages "A,B"]');
  const target = path.resolve(dir);
  const title = f.title ?? path.basename(target);
  const pages = [{ name: 'index.html', title }, ...String(f.pages ?? '').split(',').map((x) => x.trim()).filter(Boolean).map((t) => ({ name: `${t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}.html`, title: t }))];
  const tpl = fs.readFileSync(path.join(ROOT, 'templates/doc/page.html'), 'utf8');
  fs.mkdirSync(path.join(target, 'assets'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'templates/doc/assets/doc.css'), path.join(target, 'assets/doc.css'));
  for (const pg of pages) {
    const file = path.join(target, pg.name);
    if (fs.existsSync(file)) { console.log(`kept ${path.relative(process.cwd(), file)}`); continue; }
    const nav = pages.length > 1 ? `<nav class="pages">${pages.map((x) => `<a href="${x.name}"${x === pg ? ' class="on"' : ''}>${x === pages[0] ? 'Overview' : x.title}</a>`).join('')}</nav>` : '';
    fs.writeFileSync(file, tpl.replaceAll('{{TITLE}}', pg.title).replaceAll('{{SUB}}', pg === pages[0] ? title : `${title} · ${pg.title}`).replaceAll('{{UP}}', '').replace('{{NAV}}', nav));
    console.log(`wrote ${path.relative(process.cwd(), file)}`);
  }
  console.log('Next: write the pages; make the video with the tsvg skill and `jo video x.tsvg --html assets/walkthrough.html` (bakes the Kokoro voices); then `jo doc check`.');
}

// One finding in jo story facts (1.6.0 C5): with a kind "F164 tidiness, later L2: title" (", later L<n>" once filed),
// a finding stored before 1.5.0 (no kind) "F12 major: title".
function factLine(f) {
  return f.kind ? `${f.id} ${f.kind}${f.later ? `, later ${f.later}` : ''}: ${f.title}` : `${f.id} ${f.sev}: ${f.title}`;
}

// jo story facts [<release>]: everything the release story needs, counted by the engine (the task manager
// writes the story; the numbers are not its to guess).
async function storyFacts(id) {
  const s = await getState();
  const me = process.env.JO_AGENT && s.agents.find((a) => a.id === process.env.JO_AGENT);
  const r = s.releases.find((x) => x.id === (id || me?.release)) ?? die('no such release');
  const ag = s.agents.filter((a) => a.release === r.id && a.id !== me?.id);
  const sum = (xs) => Math.round(xs.reduce((x, a) => x + (a.cost_usd ?? 0), 0) * 100) / 100;
  const by = {};
  for (const a of ag) { const k = `${a.role} ${a.job}`; (by[k] ??= { runs: 0, usd: 0 }).runs += 1; by[k].usd = Math.round((by[k].usd + (a.cost_usd ?? 0)) * 100) / 100; }
  const stages = Object.fromEntries(Object.entries(r.stages).map(([k, v]) => [k, { from: v.started_at, to: v.ended_at, hours: v.ended_at ? Math.round((Date.parse(v.ended_at) - Date.parse(v.started_at)) / 360_000) / 10 : null }]));
  const routes = {};
  for (const m of r.thread) { const k = `${m.by} ${m.kind}${m.to ? ` -> ${m.to}` : ''}`; routes[k] = (routes[k] ?? 0) + 1; }
  const qs = s.questions.filter((q) => q.release === r.id || (q.agent && ag.some((a) => a.id === q.agent)));
  const talks = (s.talks ?? []).filter((t) => ag.some((a) => a.id === t.agent));
  const snap = path.join(cfg.stateDir, 'memory-snap', r.id);
  const memDir = cfg.memoryDir;
  const memory = fs.existsSync(snap)
    ? fs.readdirSync(memDir).filter((f) => f.endsWith('.md')).map((f) => { const before = fs.existsSync(path.join(snap, f)) ? fs.readFileSync(path.join(snap, f), 'utf8') : ''; const now = fs.readFileSync(path.join(memDir, f), 'utf8'); return { file: `memory/${f}`, changed: before !== now, lines_before: before.split('\n').length, lines_now: now.split('\n').length, diff: before !== now ? `diff -u ${path.join(snap, f)} ${path.join(memDir, f)}` : null }; })
    : `no snapshot from the start of ${r.id}; read the lessons in the thread and the memory files as they are now (${memDir})`;
  const kids = s.releases.filter((x) => x.parent === r.id).map((x) => ({ id: x.id, stage: x.stage, fixes: (x.failures ?? []).map((f) => f.title) }));
  const next = r.stage === 'achieved' ? (kids.length ? 'a patch' : s.releases.find((x) => x.kind !== 'patch' && Date.parse(x.created_at) > Date.parse(r.created_at))?.id ?? 'the product owner decides the next release') : kids.map((k) => k.id).join(', ') || 'a patch';
  console.log(JSON.stringify({
    release: { id: r.id, title: r.title, kind: r.kind, parent: r.parent, stage: r.stage, goal: r.goal, doc: r.doc, next },
    cost_usd: { total: sum(ag), by_role_job: by },
    stages,
    tasks: { planned: r.planned_tasks ?? null, total: r.tasks.length, added_while_building: r.tasks.filter((t) => t.added_in === 'build').length, list: r.tasks.map((t) => ({ id: t.id, title: t.title, status: t.status, attempts: t.attempts, reworked: t.reworked ?? 0, deps: t.deps, blocker: t.blocker ?? null, remark: t.remark ? t.remark.slice(0, 300) : null })) },
    thread: { items: r.thread.length, by_route: routes, decisions: r.thread.filter((m) => m.kind === 'decision').length, rejected: r.thread.filter((m) => m.kind === 'remark' && /cannot be built/.test(m.text)).length, lessons: r.thread.filter((m) => m.kind === 'lesson').length, read_one: 'jo show M<n>', read_all: `jo show ${r.id} --all` },
    questions_to_owner: qs.map((q) => ({ id: q.id, from: q.from, status: q.status, text: q.text, decisions: q.form?.length ?? 1, answers: q.answers ?? q.answer })),
    talks_with_owner: talks.map((t) => ({ id: t.id, role: t.role, topic: t.topic, status: t.status, outcome: t.outcome ?? null })),
    qaqc: r.qaqc.map((q) => ({ aspect: q.aspect, title: q.title, verdict: q.verdict, summary: q.summary, doc: q.doc, failures: (q.failures ?? []).map(factLine) })),
    operations: { planned: (r.ops ?? []).map((o) => ({ id: o.id, title: o.title, what: o.what, status: o.status, note: o.note })), none: r.ops_none ?? null, carried_from_parent: r.carried_ops ?? [] },
    patches: kids,
    later: r.later ?? [],
    memory,
    git: r.git ?? null,
  }, null, 2));
}
