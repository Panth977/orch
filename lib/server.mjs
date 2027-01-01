// The web page and the API, in the engine's process.
//
//   GET  /                      the page (web/)          /demo/  the same page on fake data
//   GET  /api/state             the state (no secrets)   /demo/api/state
//   GET  /api/stream            server-sent events: the state on every change
//   GET  /api/log/<agent>?n=    what an agent did in all its runs, readable (the last n lines)
//   GET  /api/test-log/<v>/<n>  a Quick release's test command log, try n (1.7.0 Q4), plain text
//   GET  /doc/<path>            a document file under the Product Knowledge folder (pages, assets, videos), sandboxed
//   GET  /api/docs?dir=<p>      the HTML pages of a document folder
//   GET  /api/memory?persona=   a Persona Memory
//   GET  /api/persona?persona=  memory + role brief + starter skills
//   GET  /api/room/next?wait=s  an agent's own: what the owner wrote to it in the main room, held open until they do
//   GET  /file/<name>           a file attached in a chat (state/inbox; a plain file: a link is 404, a bad name 400)
//   GET  /media/<name>          a question's video page, or an R&D message's file (state/media)
//
// Attachments in the payload (1.2.0 I5): each item that lists attachments (path strings, as stored) also gets
// files: [{ name, url, bytes, kind }], and each one with a video page gets videoFile; an R&D message's files are
// given as those objects. bytes is null when the file is not there. A path bad percent-encoding answers 400 "bad path".
//   POST /api/upload?name=      a file for the next chat message; a recording comes back with its transcript
//   POST /api/upload/rename     { path, name } -> { path }: The owner names an attachment before sending it
//   POST /api/cmd               { name, args }  -> lib/commands.mjs
//   GET  /api/tts               read-aloud: the chosen voice (orch-wide: the same in every scope) + whether Kokoro runs here
//   GET  /api/tts/voices        Kokoro's voices (starts it)
//   POST /api/tts               { parts, voice, speed } -> Kokoro on this Mac -> { url, durs }
//   GET  /tts/<hash>.wav        a Kokoro answer
//   GET  /vendor/...            the TSVG player and tiny-voca's files, for read-aloud in the browser
//
// Who may write: an agent with its own token (Authorization: Bearer), or the owner
// from this Mac or their tailnet (100.64.0.0/10). Everyone else reads only. A tokenless R&D decision (lead.approve,
// lead.reject) from this machine is the owner only when the sending process was not started by the engine (1.2.1 G1).
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream';
import { ROOT, fill } from './config.mjs';
import { apply, openRequests } from './commands.mjs';
import { agentNice, markOff } from './runner.mjs';
import { settingsGuard } from './home.mjs';
import { needsOf } from './status.mjs';
import { OT_LOG_WHO, OT_ONLY_QAQC } from './ownertest.mjs';
import { hasNews, take, talkOf, waitingNow } from './room.mjs';
import { STAGE_LABEL, setupOpen } from './store.mjs';
import { pagesOf } from './mdfy.mjs';
import { isStreamCancel, toolArg as providerToolArg } from './provider.mjs';
import { createKokoro, settingsOf } from './tts.mjs';
import { AUDIO, transcribe } from './stt.mjs';

const WEB = path.join(ROOT, 'web');
const TYPES = { '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.md': 'text/markdown; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.mp4': 'video/mp4', '.webm': 'video/webm', '.m4a': 'audio/mp4', '.mp3': 'audio/mpeg', '.zip': 'application/zip', '.wasm': 'application/wasm' };
const AUDIO_TYPES = { '.webm': 'audio/webm', '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.opus': 'audio/ogg', '.wav': 'audio/wav', '.aac': 'audio/aac' };
const DEMO_DOCS = path.join(ROOT, 'demo', 'docs'); // the demo's documents, as real files
const DOCS = path.join(ROOT, 'docs'); // orch's own knowledge base, served at /docs/

export function sanitize(state) {
  const { memory, ...rest } = state; // the demo's memories are fetched one at a time
  return { ...rest, agents: state.agents.map(({ token, ...a }) => a), rnd: rest.rnd && { ...rest.rnd, sessions: (rest.rnd.sessions ?? []).map(({ token, ...x }) => x) } };
}

// ── attachment info (1.2.0 I5, thread-files-and-forms.html C3) ──
/** The kind of a file by its name: image, video, page, pdf, text, archive or file. */
export function fileKind(name) {
  const n = String(name ?? '').toLowerCase();
  if (/\.(png|jpe?g|gif|webp|svg)$/.test(n)) return 'image';
  if (/^(q|rnd)-[^/]*\.html$/.test(n) || /\.tsvg\.zip$/.test(n) || /\.(mp4|webm)$/.test(n)) return 'video';
  if (/\.html?$/.test(n)) return 'page';
  if (n.endsWith('.pdf')) return 'pdf';
  if (/\.(txt|md|json|log|csv|mjs|js|css)$/.test(n)) return 'text';
  if (n.endsWith('.zip')) return 'archive';
  return 'file';
}
/** The name a person gave a file: without the upload's time (1712345678901-) or an R&D copy's (lm-<time>-<n>-). */
export const shownName = (f) => path.basename(String(f)).replace(/^lm-\d{13}-\d+-/, '').replace(/^\d{13}-/, '');
/**
 * One attachment as the page shows it. A stored path in this scope's media folder (or a bare name: a video page) is
 * served at <base>/media/<name>, anything else at <base>/file/<name> from the inbox (what that route serves).
 */
export function attachmentInfo(f, { stateDir, base = '' }, kind = null) {
  const s = String(f ?? '');
  const file = path.basename(s);
  const media = path.join(stateDir, 'media');
  const inMedia = !s.includes('/') || path.dirname(s) === media;
  const served = path.join(inMedia ? media : path.join(stateDir, 'inbox'), file);
  let bytes = null;
  try { const st = fs.lstatSync(served); if (st.isFile()) bytes = st.size; } catch {}
  return { name: inMedia && kind === 'video' ? file : shownName(file), url: `${base}/${inMedia ? 'media' : 'file'}/${encodeURIComponent(file)}`, bytes, kind: kind ?? fileKind(file) };
}
const dirWritable = (dir) => { try { fs.accessSync(dir, fs.constants.W_OK); return true; } catch { return false; } };
// Home commands that only read memory or write ORCH_HOME/config.json, never home/state.json (1.11.0 F2, 1.10.0 M1402).
const HOME_NO_SAVE = new Set(['project.list', 'project.show', 'settings.show', 'status', 'settings.set', 'tts.set']);
/** The payload's state with every attachment also given as I5 objects (stored values are never changed). */
export function withFiles(state, opt) {
  try { return addFiles(state, opt); } catch { return state; } // odd stored data: the payload as before, never a failed push
}
function addFiles(state, opt) {
  const arr = (l) => (Array.isArray(l) ? l : []);
  const info = (l) => arr(l).filter((f) => typeof f === 'string' && f).map((f) => attachmentInfo(f, opt));
  const vid = (v) => (typeof v === 'string' && v ? attachmentInfo(v, opt, 'video') : null);
  const item = (m) => {
    if (!m || typeof m !== 'object') return m;
    const x = { ...m };
    if (Array.isArray(m.attachments)) x.files = info(m.attachments);
    if (m.video) x.videoFile = vid(m.video);
    return x;
  };
  return {
    ...state,
    chat: arr(state.chat).map(item),
    questions: arr(state.questions).map((q) => (q?.video ? { ...q, videoFile: vid(q.video) } : q)),
    // a thread line with files (the Quick test log, 1.7.0 Q4) gets them as chips like a chat message
    releases: arr(state.releases).map((r) => { if (!r || typeof r !== 'object') return r; const x = r.story?.video ? { ...r, story: { ...r.story, videoFile: vid(r.story.video) } } : r; return Array.isArray(r.thread) && r.thread.some((m) => Array.isArray(m?.attachments)) ? { ...x, thread: r.thread.map(item) } : x; }),
    ...(state.rnd ? { rnd: { ...state.rnd, sessions: arr(state.rnd.sessions).map((x) => (x && typeof x === 'object' ? { ...x, messages: arr(x.messages).map(item) } : x)) } } : {}),
    ...(Array.isArray(state.leadMessages) ? { leadMessages: state.leadMessages.map((m) => (m && typeof m === 'object' ? { ...m, files: info(m.files) } : m)) } : {}),
  };
}

const trusted = (ip) => {
  const v4 = ip.replace(/^::ffff:/, '');
  if (v4 === '127.0.0.1' || v4 === '::1') return true;
  const m = v4.match(/^100\.(\d+)\./);
  return !!m && Number(m[1]) >= 64 && Number(m[1]) <= 127; // Tailscale CGNAT
};

// ── Who sent a tokenless request (1.2.1 G1, 1.2.2 G1a) ───────────────────────────────────────────────────────
// An agent could leave out its token and post lead.approve as "the owner", since a tokenless request from this Mac
// is the owner. For the decisions on an R&D message the engine asks the system which process holds the other end of
// the connection (lsof), then reads the process table (ps). The sender is an agent's when:
//   1. it or a parent is the engine, a session the engine started, or carries an agent's JO_ key, at any depth;
//   2. its process group is one the engine marked: every agent, R&D and main orch session is started detached, so it
//      leads a group of its own, and everything it runs stays in that group through backgrounding, the parent exiting
//      (reparented to launchd), env -i and system programs (whose environment ps -E does not print, 1.2.2 F115, F98);
//      or the group's leader is alive and its own parents say 1;
//   3. it hangs off launchd with no terminal and its group's leader is gone: what a command an agent ran in a group of
//      its own (Claude Code starts each Bash command so) leaves behind once its shell exits. The owner's terminal has a
//      terminal; the page's browser and the owner's apps lead their own groups.
// Processes the engine itself descends from are not looked at (they started the engine: the test runner, the owner's
// own shell). Known limit: a process that starts a new group of its own on purpose and drops every JO_ key.
export const ONLY_OWNER_DECIDES = 'Only the owner can decide an R&D message, on the page.';
export const DECISIONS = new Set(['lead.approve', 'lead.reject']); // Edit then approve is lead.approve with text
/** The commands of the owner rule (1.4.0 D1, M1): a drop, a major given to project.update, and turning the owner-test
 *  runner on or off (1.6.0 S6). */
// 1.7.0: a project's QAQC mode (project.update or setup.done with qaqcMode), a release's mode and Try again too (M2, M4, Q7).
// 1.7.1 K5: every project.import, since the qaqcMode it may bring is in the folder's config.json, not in the call.
// 1.9.1 S1 (F211): buildCacheGB too, since its value makes the engine delete files in the owner's build cache.
// 1.10.0 S1: every settings.set and every tts.set, since each writes an orch-wide key (lib/home.mjs settingsGuard holds
// the order and the texts; a call holding several keys is refused whole).
const settingsHas = (body, k) => !!body?.args?.settings && typeof body.args.settings === 'object' && k in body.args.settings;
export const ownerRule = (body) => ['release.drop', 'release.mode', 'release.retry'].includes(body?.name) || (body?.name === 'project.update' && (settingsHas(body, 'major') || settingsHas(body, 'qaqcMode'))) || (body?.name === 'project.create' && settingsHas(body, 'qaqcMode')) || body?.name === 'project.import' || (body?.name === 'setup.done' && body.args?.qaqcMode != null && body.args.qaqcMode !== '') || body?.name === 'settings.set' || body?.name === 'tts.set';
/** The sender lookup's limit in ms: JO_ORIGIN_MS, a whole number from 1000 to 600000, read once at the engine's start;
 *  anything else is 1000. For tests on a loaded machine (1.3.2 C3a); the live engine keeps the default. */
export const originMs = (v) => (/^\d+$/.test(String(v ?? '')) && Number(v) >= 1000 && Number(v) <= 600_000 ? Number(v) : 1000);
export const ORIGIN_MS = originMs(process.env.JO_ORIGIN_MS);
/** What a refusal line ends with when the lookup ran out: "not known within 1 s" with the default. */
export const ORIGIN_LATE = `not known within ${ORIGIN_MS / 1000} s`;
const AGENT_ENV = /(?:^|\s)JO_(?:TOKEN|AGENT|RND|MAIN)=/;

/** The answer of fn, or null when it throws or takes longer than ms. */
export function within(ms, fn) {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(null), ms);
    Promise.resolve().then(fn).then((v) => { clearTimeout(t); resolve(v); }, () => { clearTimeout(t); resolve(null); });
  });
}

/** One process table line per process: pid, parent pid, process group, nice, terminal, command with its environment
 *  (PS_ARGS: ps -o pid=,ppid=,pgid=,nice=,tty=,command= -E). The 1.2.2 lines without nice still read; a line with only
 *  pid, parent and command has no group or terminal. */
export function parsePs(out) {
  const procs = new Map();
  for (const line of String(out).split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(?:(-?\d+)\s+)?(\?\?|\?|-|[a-z][\w/]*)(?:\s+(.*))?$/);
    if (m) { procs.set(Number(m[1]), { ppid: Number(m[2]), pgid: Number(m[3]), ...(m[4] != null ? { nice: Number(m[4]) } : {}), tty: m[5], cmd: m[6] ?? '' }); continue; }
    const o = line.match(/^\s*(\d+)\s+(\d+)\s?(.*)$/);
    if (o) procs.set(Number(o[1]), { ppid: Number(o[2]), cmd: o[3] });
  }
  return procs;
}
/** The process table peerOrigin reads (and QAQC's real-ps check): every process, full commands, the environment on macOS. */
export const PS_ARGS = ['-A', '-ww', ...(process.platform === 'darwin' ? ['-E'] : []), '-o', 'pid=,ppid=,pgid=,nice=,tty=,command='];

/** The pid holding the local end localPort of a connection to serverPort, from lsof -Fpn output; not ours. */
export function peerPid(out, localPort, serverPort, self = process.pid) {
  let pid = null;
  const end = new RegExp(`:${localPort}->.*:${serverPort}$`);
  for (const line of String(out).split('\n')) {
    if (line[0] === 'p') pid = Number(line.slice(1));
    else if (line[0] === 'n' && pid !== self && end.test(line.slice(1))) return pid;
  }
  return null;
}

const NO_TTY = new Set(['??', '?', '-']);
/** 'agent' when pid is an agent's by the rules above, 'owner' when it is not, null when pid is not in the table.
 *  agentPids: every live session the engine started (each leads its own group and session). A process's sid, when
 *  known (getsid, see peerOrigin), is read like its group: a job shell (set -m) makes a new group, never a new session.
 *  1.2.3 G1a: a sender niced SESSION_NICE (lib/runner.mjs) or more beyond the engine is an agent's: every session runs
 *  there, every process it starts keeps it, and only root may lower it, whatever session or environment it has.
 *  engineNice: the engine's own, from the table, else this process's. */
export function originOf(procs, pid, { enginePid = process.pid, agentPids = [], engineNice = procs.get(enginePid)?.nice ?? os.getPriority() } = {}) {
  if (!procs.has(pid)) return null;
  const nice = procs.get(pid).nice;
  const line = Number.isInteger(engineNice) ? agentNice(engineNice) : null;
  if (Number.isInteger(nice) && line != null && nice >= line) return 'agent';
  const known = new Set(agentPids.filter((x) => Number.isInteger(x) && x > 1));
  const above = new Set(); // the engine's own parents
  for (let x = procs.get(enginePid)?.ppid, n = 0; x && n < 256 && !above.has(x); x = procs.get(x)?.ppid, n++) above.add(x);
  // The chain from start up: 'agent', 'above' (reaches a parent of the engine other than launchd), or 'loose' (ends
  // at launchd or a gap), with the processes passed on the way.
  const walk = (start) => {
    const chain = [];
    for (let x = start; x && !chain.includes(x) && chain.length < 256; x = procs.get(x)?.ppid) {
      if (x === 1) return { end: 'loose', chain };
      if (above.has(x)) return { end: 'above', chain };
      const p = procs.get(x);
      if (x === enginePid || known.has(x) || (p && AGENT_ENV.test(p.cmd))) return { end: 'agent', chain };
      if (!p) return { end: 'loose', chain };
      chain.push(x);
    }
    return { end: 'loose', chain };
  };
  const up = walk(pid);
  if (up.end === 'agent') return 'agent';
  // Every process on the way carries its group and session: the sender's parents may have changed group (set -m) or
  // terminal (script) where the one above them did not.
  for (const x of up.chain) {
    const p = procs.get(x);
    for (const g of [p.pgid, p.sid]) {
      if (!Number.isInteger(g) || g <= 1 || above.has(g)) continue;
      if (known.has(g) || g === enginePid) return 'agent';
      const leader = procs.get(g);
      if (leader && g !== x && walk(g).end === 'agent') return 'agent';
      if (!leader && up.end === 'loose' && NO_TTY.has(p.tty)) return 'agent';
    }
  }
  return 'owner';
}

// Inside an owner-test run /bin/ps cannot run: the run's own ps (OT_PS, lib/ownertest.mjs) lists its processes, so a
// test engine there still tells its own senders (1.6.0 S5, 1.6.1 E3). Only an absolute path counts.
const PS_BIN = /^\/[^\0]*\/ps$/.test(process.env.OT_PS ?? '') ? process.env.OT_PS : 'ps';
const sysRun = (bin, args) => new Promise((resolve, reject) => {
  execFile(bin === 'ps' ? PS_BIN : bin, args, { timeout: ORIGIN_MS, maxBuffer: 64 * 1024 * 1024, env: { PATH: '/usr/sbin:/usr/bin:/bin:/sbin', LC_ALL: 'C' } }, (e, out) => (e && !out ? reject(e) : resolve(out)));
});
// This machine's own addresses: a request from one of them comes from a process here, which lsof can name.
const own = (ip) => {
  const a = ip.replace(/^::ffff:/, '');
  if (a === '127.0.0.1' || a === '::1') return true;
  return Object.values(os.networkInterfaces()).flat().some((x) => x && x.address === a);
};
// macOS ps prints no session id (sess is a kernel pointer, shown as 0); getsid(2) gives it, and the system perl can
// call it (syscall 310 on macOS). Without it the group alone marks.
const GETSID = 'for (@ARGV) { my $s = syscall(310, $_ + 0); print "$_ $s\\n" if $s > 0 }';
export function parseSids(out) {
  const sids = new Map();
  for (const line of String(out).split('\n')) { const m = line.match(/^(\d+) (\d+)$/); if (m) sids.set(Number(m[1]), Number(m[2])); }
  return sids;
}

/** Who holds the other end of req's connection: 'owner', 'agent', or null (could not tell). A phone or another
 *  machine on the tailnet is not a process here: the owner, as before. freshPids: the processes of every owner-test
 *  run after a new look (lib/ownertest.mjs, 1.6.0 S4): they run at the engine's own nice, so only the runner knows
 *  them; each is an agent's like a session the engine started. runHolders(chain): of the sender and its parents, the
 *  ones that hold a run's mark or work in a run folder, whatever tracking knows (1.6.1 E4). A look at the runs that
 *  fails makes the sender not known (null), never the owner. */
export async function peerOrigin(req, { agentPids = () => [], freshPids = null, runHolders = null, exec = sysRun } = {}) {
  const sock = req.socket;
  if (!own(sock.remoteAddress ?? '')) return 'owner';
  const FAILED = Symbol('failed');
  const runs = freshPids ? Promise.resolve().then(freshPids).catch(() => FAILED) : Promise.resolve([]);
  const [lsof, ps] = await Promise.all([
    exec('lsof', ['-nP', `-iTCP:${sock.remotePort}`, '-sTCP:ESTABLISHED', '-Fpn']),
    exec('ps', PS_ARGS),
  ]);
  const pid = peerPid(lsof, sock.remotePort, sock.localPort);
  if (pid == null) return null;
  const procs = parsePs(ps);
  if (!procs.has(pid)) return null;
  if (process.platform === 'darwin') {
    const chain = [];
    for (let x = pid; x > 1 && procs.has(x) && !chain.includes(x) && chain.length < 256; x = procs.get(x).ppid) chain.push(x);
    let out = '';
    try { out = await exec('/usr/bin/perl', ['-e', GETSID, ...chain.map(String)]); } catch {} // no perl: groups only
    for (const [x, sid] of parseSids(out)) if (procs.has(x)) procs.get(x).sid = sid;
  }
  let held = [];
  if (runHolders) {
    const chain = [];
    for (let x = pid; x > 1 && procs.has(x) && !chain.some((c) => c.pid === x) && chain.length < 256; x = procs.get(x).ppid) chain.push({ pid: x, tty: procs.get(x).tty ?? null });
    try { held = await runHolders(chain); } catch { return null; }
    // a sender that holds a run's mark itself is an agent's now: no need to wait for the look at every run
    if (held.length) return originOf(procs, pid, { agentPids: [...agentPids(), ...held] });
  }
  const runPids = await runs;
  if (runPids === FAILED) return null;
  return originOf(procs, pid, { agentPids: [...agentPids(), ...runPids, ...held] });
}

/** A run log turned into lines a person can read (Claude Code and Antigravity stream-json). */
export function readableLog(file, max = 200) {
  if (!file || !fs.existsSync(file)) return [];
  const out = [];
  const agyText = new Map();
  const agyToolSeen = new Set();
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let j; try { j = JSON.parse(line); } catch { continue; }
    const at = j.timestamp ?? j.written_at;
    if (j.type === 'assistant') {
      for (const c of j.message?.content ?? []) {
        if (c.type === 'text' && c.text.trim()) out.push({ kind: 'say', text: c.text.trim().slice(0, 1500), at });
        if (c.type === 'tool_use') out.push({ kind: 'tool', text: `${c.name} ${toolArg(c.input)}`.slice(0, 600), at });
      }
    } else if (j.type === 'user' && j.orch === 'live') { // a message the engine wrote into the running session (1.3.0 A1)
      const t = (j.message?.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('\n').trim();
      if (t) out.push({ kind: 'user', text: t.slice(0, 1500), at });
    } else if (j.type === 'result') out.push({ kind: 'result', text: j.structured_output ? `${j.structured_output.status}: ${j.structured_output.summary}` : (j.result ?? j.subtype ?? 'ended').slice(0, 400), at });
    else if (j.type === 'stderr') out.push({ kind: 'error', text: String(j.text).slice(0, 300), at });
    else if (j.event === 'step_update' && j.step_update) {
      const s = j.step_update;
      if (s.step_type === 'agent_response') {
        const next = (agyText.get(s.step_index) ?? '') + (s.text_delta ?? '');
        agyText.set(s.step_index, next);
        if (s.state === 'DONE' && next.trim()) out.push({ kind: 'say', text: next.trim().slice(0, 1500), at });
      } else if (s.step_type === 'tool' && !agyToolSeen.has(s.step_index)) {
        agyToolSeen.add(s.step_index);
        const arg = providerToolArg(s.tool_info?.parameters);
        out.push({ kind: 'tool', text: `${s.tool_name ?? s.tool_info?.name ?? 'tool'}${arg ? ` ${arg}` : ''}`.slice(0, 600), at });
      }
    } else if (j.event === 'result' && j.result) {
      if (isStreamCancel(j) && out.at(-1)?.kind === 'result') continue;
      const r = j.result;
      const text = r.structured_output
        ? `${r.structured_output.status}: ${r.structured_output.summary}`
        : String(r.status === 'SUCCESS' ? (r.response || 'done') : (r.error || r.response || r.status || 'ended')).slice(0, 400);
      out.push({ kind: 'result', text, at });
    }
  }
  return out.slice(-max);
}
/** Every run of an agent's session (A5-1.jsonl, A5-2.jsonl, ...), one after the other. A run that has not changed
 *  since the last look is not read again: logs reach 10 MB and an open page asks every few seconds. */
const logCache = new Map();
export function sessionLog(a) {
  if (!a.log) return [];
  const base = a.log.replace(/-\d+\.jsonl$/, '');
  const files = base === a.log ? [a.log] : Array.from({ length: a.runs ?? 1 }, (_, i) => `${base}-${i + 1}.jsonl`);
  const out = [];
  files.forEach((f, i) => {
    let st; try { st = fs.statSync(f); } catch { return; }
    let c = logCache.get(f);
    if (!c || c.size !== st.size) {
      c = { size: st.size, lines: readableLog(f, 2000) };
      logCache.set(f, c);
      if (logCache.size > 60) logCache.delete(logCache.keys().next().value);
    }
    if (files.length > 1) out.push({ kind: 'run', text: `Run ${i + 1}`, at: c.lines[0]?.at });
    out.push(...c.lines);
  });
  return out;
}
/** Is this page open on the engine's own Mac? Then the Mac's bell is enough and the page stays silent. */
const onThisMac = (ip) => {
  const v4 = ip.replace(/^::ffff:/, '');
  return v4 === '127.0.0.1' || v4 === '::1' || Object.values(os.networkInterfaces()).flat().some((x) => x?.address === v4);
};
const toolArg = (i = {}) => i.command ?? i.file_path ?? i.pattern ?? i.description ?? i.prompt?.slice(0, 120) ?? '';

/** A lone engine's server (one project, the tests): the handler below on its own port. */
export function createServer({ cfg, store, demo = null, onCommand = () => {} }) {
  const kokoro = createKokoro({ dir: path.join(cfg.stateDir, 'tts') });
  const handle = createHandler({ cfg, store, demo, onCommand, kokoro });
  const server = http.createServer((req, res) => handle(req, res, new URL(req.url, 'http://x').pathname));
  server.on('close', () => kokoro.stop());
  return server;
}

/** Commands from the page are sent again until they get through (web/outbox.js): one with a client id (cid) that
 *  was applied already answers as before and changes nothing. */
const CIDS_MAX = 500;
export function once(state, cid, run) {
  if (!cid) return { ok: true, result: run() };
  const seen = (state.cids ??= []).find((x) => x.cid === cid);
  if (seen) return { ...seen.result, duplicate: true };
  const result = run();
  state.cids.push({ cid: String(cid).slice(0, 80), at: new Date().toISOString(), result: { ok: true, result: compact(result) } });
  if (state.cids.length > CIDS_MAX) state.cids.splice(0, state.cids.length - CIDS_MAX);
  return { ok: true, result };
}
const compact = (r) => { const j = JSON.stringify(r ?? null); return j.length > 2000 ? { stored: true } : r; };

/**
 * One scope's page and API: a project (mounted at /p/<id>/), the main scope (home, at /), or the demo.
 *   apply     the commands of this scope (lib/commands.mjs apply, or lib/home.mjs for home)
 *   extra     () => more for the payload (home: the projects)
 *   sources   more stores whose changes push a new payload (home: every project's)
 *   scope     'project' | 'home'
 *   orch      the engine's orch-wide settings: { payload(), settings(), set(key, value) } (lib/settings.mjs). The
 *             payload carries them as `orch`; the voice (tts.set, /api/tts) is this one value in every scope.
 *             A lone engine (the tests) has none: its voice stays in its state as before 1.0.0.
 */
export function createHandler({ cfg, store, demo = null, onCommand = () => {}, kokoro, apply: run = apply, extra = () => ({}), sources = [], scope = 'project', project = null, orch = null, whoSent = null, agentPids = () => [], freshPids = null, runHolders = null, ownerTests = null, log = () => {} }) {
  const sender = whoSent ?? ((req) => peerOrigin(req, { agentPids, freshPids, runHolders }));
  const streams = new Set();
  const push = (res, state, mode, here) => res.write(`data: ${JSON.stringify({ ...payload(state, mode), here })}\n\n`);
  const payload = (state, mode) => ({ mode, scope, now: new Date().toISOString(), labels: STAGE_LABEL, owner: cfg.owner, project: mode === 'demo' ? { id: 'demo', name: 'Demo', color: '#ff9f43', logo: { text: 'D' } } : project?.(), config: { bellEveryMin: cfg.bell ? cfg.bellEveryMin : 0, maxAgents: cfg.maxAgents, maxDevs: cfg.maxDevs, runTimeoutMin: cfg.runTimeoutMin, httpsPort: cfg.httpsPort || 0, commit: cfg.commit, knowledge: cfg.knowledge ?? 'knowledge' }, ...(mode === 'demo' ? {} : extra()), ...(orch && mode !== 'demo' ? { orch: orch.payload() } : {}), ...(scope === 'project' && mode !== 'demo' && state ? { openRequests: openRequests(state) } : {}), ...(scope === 'project' && state ? { setupOpen: setupOpen(state), needs: needsOf(state) } : {}), ...(mode !== 'demo' && markOff() ? { markOff: true } : {}), ...(mode !== 'demo' ? { releaseDrop: true, qaqcModes: true } : {}), state: withFiles(sanitize(state), { stateDir: mode === 'demo' ? DEMO_DOCS : cfg.stateDir, base: mode === 'demo' ? '/demo' : project?.()?.id ? `/p/${encodeURIComponent(project().id)}` : '' }) });
  const live = () => { for (const st of streams) if (st.mode === 'live') push(st.res, store.state, 'live', st.here); };
  let soon = null;
  const later = () => { if (!soon) soon = setTimeout(() => { soon = null; live(); }, 400); };
  store?.onChange(live);
  for (const x of sources) x.onChange(later);
  demo?.onChange((s) => { for (const st of streams) if (st.mode === 'demo') push(st.res, s, 'demo', st.here); });

  const handle = async (req, res, path0) => {
    const u = new URL(req.url, 'http://x');
    let p = path0;
    const mode = p === '/demo' || p.startsWith('/demo/') ? 'demo' : 'live';
    if (mode === 'demo') p = p.slice(5) || '/';
    const src = mode === 'demo' ? demo : store;
    const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
    const text = (code, body) => { res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }); res.end(body); };
    try { decodeURIComponent(p); } catch { return text(400, 'bad path'); } // 1.2.0 X1: no route decodes a bad escape
    // A write comes from this page, jo or an agent, never from a page it shows: a document, a video page or an attached
    // HTML file runs sandboxed (an opaque origin, Origin: null), and a request from this Mac without a token counts as
    // the owner, so such a page could approve an R&D message itself (1.2.0 G1). Browsers send Origin on every POST.
    if (req.method === 'POST' && crossSite(req)) return json(403, { error: 'Writes come only from the orch page itself.' });
    try {
      if (p === '/api/state') return json(200, payload(src.state, mode));
      // orch's own certificate (lib/tls.mjs), to trust on a phone or Mac so the https page opens without a warning.
      if (p === '/tls/cert.pem') {
        const f = path.join(cfg.home ?? cfg.stateDir, 'tls', 'cert.pem');
        if (!fs.existsSync(f)) return json(404, { error: 'no certificate: https is off' });
        res.writeHead(200, { 'content-type': 'application/x-pem-file', 'content-disposition': 'attachment; filename="orch.pem"' });
        return res.end(fs.readFileSync(f));
      }
      if (p === '/api/stream') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
        const st = { res, mode, here: onThisMac(req.socket.remoteAddress ?? '') };
        streams.add(st);
        push(res, src.state, mode, st.here);
        const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
        req.on('close', () => { clearInterval(ping); streams.delete(st); });
        return;
      }
      if (p.startsWith('/api/log/')) {
        const a = src.state.agents.find((x) => x.id === p.slice(9));
        if (!a) return json(404, { error: 'no such agent' });
        const lines = a.demo_log ?? sessionLog(a);
        const n = Math.min(Math.max(Number(u.searchParams.get('n')) || 400, 1), 2000);
        return json(200, { agent: a.id, total: lines.length, lines: lines.slice(-n) });
      }
      // A Quick release's test command log (1.7.0 Q4, the page's chip): <project state>/tests/<v>/run-<n>.log, only for a
      // try the release has stored, as plain text; a link or a malformed name is 404/400, as /file/.
      if (p.startsWith('/api/test-log/')) {
        const m = /^\/api\/test-log\/(\d+\.\d+\.\d+)\/(\d{1,4})$/.exec(p);
        if (!m) return json(400, { error: 'bad path' });
        const r = mode === 'demo' ? null : src.state.releases?.find((x) => x.id === m[1]);
        if (!r || !(r.tests ?? []).some((t) => t.n === Number(m[2]))) return json(404, { error: 'no such test log' });
        const f = openPlain(path.join(cfg.stateDir, 'tests', m[1]), `run-${Number(m[2])}.log`);
        if (!f) return json(404, { error: 'no such test log' });
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'content-length': f.size, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' });
        return pipeline(fs.createReadStream(null, { fd: f.fd }), res, () => {}); // closes the file when the reader goes away
      }
      // Documents: served as files so their pages link to each other and load their own images and videos.
      // Sandboxed: a document's scripts (the TSVG player) run, but never reach this page or the API.
      if (p.startsWith('/doc/')) {
        const rel = decodeURIComponent(p.slice(5));
        const root = mode === 'demo' ? DEMO_DOCS : cfg.repo;
        const kdir = path.join(root, cfg.knowledge ?? 'knowledge');
        const abs = path.resolve(root, rel);
        if (!(abs === kdir || abs.startsWith(kdir + path.sep))) return json(403, { error: 'only documents under the Product Knowledge folder' });
        let file = abs;
        if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
        if (!fs.existsSync(file)) return json(404, { error: 'no such file' });
        res.writeHead(200, { 'content-type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream', 'content-length': fs.statSync(file).size, 'content-security-policy': 'sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox allow-forms', 'cache-control': 'no-cache' });
        return fs.createReadStream(file).pipe(res);
      }
      if (p === '/api/docs') {
        // The HTML pages of a document folder, index first. For the Product Knowledge itself, releases/ is left out.
        const rel = u.searchParams.get('dir') ?? (cfg.knowledge ?? 'knowledge');
        const root = mode === 'demo' ? DEMO_DOCS : cfg.repo;
        const kdir = path.join(root, cfg.knowledge ?? 'knowledge');
        const abs = path.resolve(root, rel);
        if (!(abs === kdir || abs.startsWith(kdir + path.sep))) return json(403, { error: 'not allowed' });
        const skip = abs === kdir ? ['assets', 'releases'] : ['assets', 'qaqc'];
        return json(200, { dir: rel, pages: pagesOf(abs, skip).map((f) => path.relative(root, f)) });
      }
      if (p === '/api/persona') { // a persona's whole starter context: memory, role brief, starter skills
        const persona = (u.searchParams.get('persona') ?? '').replace(/[^a-z-]/g, '');
        const file = (dir) => { const f = path.join(dir, `${persona}.md`); return fs.existsSync(f) ? fill(fs.readFileSync(f, 'utf8'), cfg) : ''; };
        const memory = mode === 'demo' ? src.state.memory?.[persona] ?? '' : file(cfg.memoryDir);
        return json(200, { persona, memory, role: file(path.join(ROOT, 'roles')), skills: file(path.join(ROOT, 'skills')) });
      }
      if (p === '/api/memory') {
        const persona = u.searchParams.get('persona') ?? '';
        if (mode === 'demo') return json(200, { text: src.state.memory?.[persona] ?? '' });
        const f = path.join(cfg.memoryDir, `${persona.replace(/[^a-z-]/g, '')}.md`);
        return json(200, { text: fs.existsSync(f) ? fill(fs.readFileSync(f, 'utf8'), cfg) : '' });
      }
      if (p === '/api/upload' && req.method === 'POST') {
        if (mode === 'demo') return json(403, { error: 'This is the demo; nothing changes here.' });
        if (!trusted(req.socket.remoteAddress ?? '')) return json(403, { error: 'read only from this network' });
        const name = (u.searchParams.get('name') ?? 'file').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120);
        const dir = path.join(cfg.stateDir, 'inbox');
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, `${Date.now()}-${name}`);
        await new Promise((resolve, reject) => { const out = fs.createWriteStream(file); req.pipe(out); out.on('finish', resolve); out.on('error', reject); });
        let transcript = null;
        let sttError = null;
        if (AUDIO.test(name)) transcript = await transcribe(cfg, file).catch((e) => { sttError = e.message; return null; });
        return json(200, { path: file, size: fs.statSync(file).size, ...(AUDIO.test(name) ? { transcript, sttError } : {}) });
      }
      // The owner renames an attachment before sending it, so they can refer to it by name.
      if (p === '/api/upload/rename' && req.method === 'POST') {
        if (mode === 'demo') return json(403, { error: 'This is the demo; nothing changes here.' });
        if (!trusted(req.socket.remoteAddress ?? '')) return json(403, { error: 'read only from this network' });
        const body = JSON.parse(await readBody(req) || '{}');
        const dir = path.join(cfg.stateDir, 'inbox');
        const from = path.resolve(String(body.path ?? ''));
        if (path.dirname(from) !== dir || !fs.existsSync(from)) return json(404, { error: 'no such upload' });
        const stamp = path.basename(from).match(/^(\d{13})-/)?.[1] ?? String(Date.now());
        const ext = path.extname(from);
        let name = String(body.name ?? '').replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '').slice(0, 120);
        if (!name) return json(400, { error: 'name' });
        if (path.extname(name).toLowerCase() !== ext.toLowerCase()) name += ext; // the kind of file stays
        const to = path.join(dir, `${stamp}-${name}`);
        if (to !== from) {
          if (fs.existsSync(to)) return json(409, { error: `${name} exists` });
          fs.renameSync(from, to);
          if (fs.existsSync(`${from}.txt`)) fs.renameSync(`${from}.txt`, `${to}.txt`);
        }
        return json(200, { path: to });
      }
      if (p === '/api/room/next' && mode === 'live') {
        const token = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
        const a = token && src.state.agents.find((x) => x.token === token);
        if (!a) return json(401, { error: 'unknown agent token' });
        const until = Date.now() + Math.min(Math.max(Number(u.searchParams.get('wait')) || 0, 0), 60) * 1000;
        if (until > Date.now() && !hasNews(src.state, a.id)) {
          const t = talkOf(src.state, a.id);
          if (!t) return json(400, { error: 'you are not in the main room: `jo room join --topic "..." "your message"`' });
          if (!t.asks_at) { t.asks_at = new Date().toISOString(); src.save(); onCommand('room.wait'); } // the owner's turn: the page and the bell show it
          // While it stands by, what the owner writes is this wait's answer, not a write into its session (1.3.0 A4).
          waitingNow.add(a.id);
          try { while (Date.now() < until && !res.destroyed && !hasNews(src.state, a.id)) await new Promise((r) => setTimeout(r, 250)); } finally { waitingNow.delete(a.id); }
        }
        if (res.destroyed) return; // the agent is gone: what the owner wrote stays unread and resumes it
        const news = take(src.state, a.id);
        if (news) { src.save(); onCommand('room.read'); }
        return json(200, { news });
      }
      // Read-aloud (lib/tts.mjs). Kokoro runs on this Mac, so only the owner's own devices may ask.
      if (p === '/api/tts' && req.method === 'GET') return json(200, { settings: orch && mode !== 'demo' ? orch.settings().tts : settingsOf(src.state), kokoro: kokoro.status() });
      if (p === '/api/tts/voices') {
        if (!trusted(req.socket.remoteAddress ?? '')) return json(403, { error: 'read only from this network' });
        return json(200, { voices: await kokoro.voices() });
      }
      if (p === '/api/tts' && req.method === 'POST') {
        if (!trusted(req.socket.remoteAddress ?? '')) return json(403, { error: 'read only from this network' });
        const body = JSON.parse(await readBody(req) || '{}');
        const r = await kokoro.speak({ parts: body.parts, voice: body.voice, speed: body.speed });
        return json(200, { url: `tts/${r.hash}.wav`, durs: r.durs, cached: r.cached });
      }
      if (p === '/vendor/tsvg-player.js') { // the TSVG player: its tiny-voca engine voices messages in the browser
        if (!cfg.tsvgPlayer || !fs.existsSync(cfg.tsvgPlayer)) return json(404, { error: 'no TSVG player on this Mac (settings: tsvgPlayer)' });
        res.writeHead(200, { 'content-type': TYPES['.js'], 'cache-control': 'no-cache' });
        return fs.createReadStream(cfg.tsvgPlayer).pipe(res);
      }
      if (p.startsWith('/vendor/tsvg-voice/')) { // tiny-voca's files from this Mac's TSVG cache; the CDN when they are not here
        const rel = p.slice(19);
        if (!/^(voice\.js|parts\/\d+\.js)$/.test(rel)) return json(404, { error: 'no such file' });
        const want = `_${rel.replace('/', '_')}`;
        const hit = cfg.tsvgCache && fs.existsSync(cfg.tsvgCache) ? fs.readdirSync(cfg.tsvgCache).filter((f) => f.includes('tsvg-voice_') && f.endsWith(want)).sort().at(-1) : null;
        if (!hit) { res.writeHead(302, { location: `https://cdn.jsdelivr.net/npm/@dixitram/tsvg-voice@0.1.0/${rel}` }); return res.end(); }
        const file = path.join(cfg.tsvgCache, hit);
        res.writeHead(200, { 'content-type': TYPES['.js'], 'content-length': fs.statSync(file).size, 'cache-control': 'max-age=604800' });
        return fs.createReadStream(file).pipe(res);
      }
      if (p.startsWith('/tts/')) {
        const file = kokoro.file(p.slice(5).replace(/\.wav$/, ''));
        if (!file || !fs.existsSync(file)) return json(404, { error: 'no such clip' });
        res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': fs.statSync(file).size, 'cache-control': 'max-age=86400' });
        return fs.createReadStream(file).pipe(res);
      }
      // Files people and agents attach in the main room (state/inbox): served so they never run as this page (1.2.0 C3:
      // every kind opens in the lightbox; a page is sandboxed, text is plain text, the rest downloads).
      if (p.startsWith('/file/') && mode === 'live') {
        const name = fileName(p.slice(6));
        if (name == null) return text(400, 'Bad file name');
        const f = /^[A-Za-z0-9._-]+$/.test(name) && openPlain(path.join(cfg.stateDir, 'inbox'), name);
        if (!f) return text(404, 'Not found');
        res.writeHead(200, { ...plainHeaders(name), 'content-length': f.size, 'cache-control': 'max-age=86400' });
        return pipeline(fs.createReadStream(null, { fd: f.fd }), res, () => {}); // closes the file when the reader goes away
      }
      if (p === '/api/cmd' && req.method === 'POST') {
        if (mode === 'demo') return json(403, { error: 'This is the demo; nothing changes here.' });
        const body = JSON.parse(await readBody(req) || '{}');
        const auth = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
        let actor;
        if (auth) {
          const a = src.state.agents.find((x) => x.token && x.token === auth);
          const rs = !a && src.state.rnd?.sessions.find((x) => x.token && x.token === auth); // R&D: its own task list only
          // An owner-test log asked with a token of no one here (QAQC of another project) gets the log's refusal (E5).
          // A run asked that way gets refusal 2 (1.8.0 D2: "any agent of another project").
          if (!a && !rs) return body.name === 'ownerTest.log' ? json(400, { error: OT_LOG_WHO, exact: true }) : body.name === 'ownerTest.run' ? json(400, { error: OT_ONLY_QAQC, exact: true }) : json(401, { error: 'unknown agent token' });
          actor = a ? { kind: 'agent', id: a.id, role: a.role } : { kind: 'rnd', id: rs.id, ...(rs.role ? { role: rs.role } : {}) };
        } else if (trusted(req.socket.remoteAddress ?? '')) {
          actor = { kind: req.headers['x-jo-actor'] === 'main' ? 'main' : 'owner' };
          // An agent that drops its token is still not the owner for an R&D decision: the engine looks up who holds
          // the other end of this connection; not known within ORIGIN_MS (1 s) counts as not the owner (1.2.1 G1a, G1b).
          // The main orch (x-jo-actor: main) is tokenless and started by the engine too: the same answer.
          if (DECISIONS.has(body.name)) {
            // An engine too nice to mark what it starts (1.3.0 G1g) cannot tell the owner from an agent: no tokenless decision.
            const who = markOff() ? 'unmarked (agent mark off)' : actor.kind === 'main' ? 'main' : await within(ORIGIN_MS, () => sender(req));
            if (who !== 'owner') { log(`${body.name} ${String(body.args?.id ?? '').slice(0, 20)} refused: tokenless sender is ${who ?? ORIGIN_LATE}`); return json(400, { error: ONLY_OWNER_DECIDES }); }
          }
          // A drop or a new major (1.4.0 D1, M1): the same lookup; the command refuses anyone but the owner and its
          // refusal carries the engine.log line. The main orch is never the owner.
          // An owner-test log can hold what a run printed: only the owner reads it tokenless (1.6.1 E5).
          if (ownerRule(body) || body.name === 'ownerTest.log') {
            const who = actor.kind === 'main' ? 'main' : markOff() ? 'unmarked (agent mark off)' : await within(ORIGIN_MS, () => sender(req));
            actor = { ...actor, origin: who, ...(who == null ? { late: ORIGIN_LATE } : {}) };
          }
        } else return json(403, { error: 'read only from this network' });
        let made = null; // a video page this command wrote: removed again when the command is refused (1.2.0 X5)
        // A project or home scope whose state cannot be saved (folder gone, read only, full disk: 1.10.0 E2, 1.11.0 F2)
        // runs no mutating command: the save is tried first, and a command whose own save fails is undone in memory too.
        // Read-only home commands and config.json writes (settings.set, tts.set) never return the home-save 500.
        const noSave = scope === 'home' && HOME_NO_SAVE.has(body.name);
        const cannotSave = (code) => json(500, { error: scope === 'home' ? `Could not save home state: ${code}.` : `Could not save project ${project?.()?.id ?? path.basename(path.dirname(cfg.stateDir))}: ${code}.` });
        const soft = mode === 'live' && (scope === 'project' || scope === 'home') && typeof src.snapshot === 'function' && 'failing' in src;
        if (soft && !noSave && (src.failing || !dirWritable(src.dir)) && src.save() === false) return cannotSave(src.failing);
        const before = soft ? src.snapshot() : null;
        try {
          const args = body.args ?? {};
          if (['ask', 'room.join', 'room.say', 'release.story'].includes(body.name) && args.video_html) { // a video for the owner: a file the chat plays, not state
            const dir = path.join(cfg.stateDir, 'media');
            fs.mkdirSync(dir, { recursive: true });
            const name = `q-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.html`;
            made = path.join(dir, name);
            fs.writeFileSync(made, String(args.video_html));
            args.video = name;
            delete args.video_html;
          }
          // A form answer from the outbox (it has a client id) was made before the engine saw it: lib/commands.mjs
          // refuses it with the reason when the question was settled meanwhile (recommended answers, withdrawn).
          if (body.name === 'question.answer' && body.cid) args.cid = String(body.cid).slice(0, 80);
          const exec = body.name === 'tts.set' && orch ? () => setVoice(args, actor) : () => run(src.state, body.name, args, actor, { repo: cfg.repo, cfg, log, ownerTests, viaProject: req.orchViaProject === true });
          let out = once(src.state, body.cid, exec);
          // A developer's owner-test run lists its working tree off the event loop first (1.8.0 D2 row 16a): its answer
          // comes when that is done, and the record it stores is saved then.
          const waited = typeof out.result?.then === 'function';
          if (waited) out = { ...out, result: await out.result };
          // A failed save of a command that changed nothing here (settings.set or tts.set on a project's URL write
          // config.json) is no failure of it. Undone only when nothing else ran meanwhile: an awaited command (a
          // developer's owner-test run) may have let another command change the state, which a restore would lose.
          if (noSave) {
            if (soft ? src.snapshot() !== before : true) src.save();
          } else if (src.save() === false && soft && (scope === 'home' || src.snapshot() !== before)) {
            if (!waited && src.snapshot() !== before) src.restore(before);
            if (made) try { fs.rmSync(made, { force: true }); } catch {}
            return cannotSave(src.failing);
          }
          if (!out.duplicate) onCommand(body.name, args);
          if (out.duplicate && made) try { fs.rmSync(made, { force: true }); } catch {} // a retry: the first one's video stays the one
          return json(200, out);
        } catch (e) {
          if (made) try { fs.rmSync(made, { force: true }); } catch {}
          if (e.log) log(e.log); // the owner rule's refusal of a tokenless sender (1.4.0 D1, M1)
          // A refusal that names a time carries it (1.2.0 I6, X7): the page shows it in the browser's time zone.
          return json(400, { error: e.message, ...(e.at ? { at: e.at } : {}), ...(e.exact ? { exact: true } : {}) });
        }
      }
      // A question's video (live: state/media; demo: demo/docs/media), sandboxed like documents; and the copies of an
      // R&D message's files (lm-<time>-<n>-<name>), served like /file/.
      if (p.startsWith('/media/')) {
        const name = fileName(p.slice(7));
        if (name == null) return text(400, 'Bad file name');
        const f = (/^[A-Za-z0-9._-]+\.html$/.test(name) || /^lm-[A-Za-z0-9._-]+$/.test(name)) && openPlain(mode === 'demo' ? path.join(DEMO_DOCS, 'media') : path.join(cfg.stateDir, 'media'), name);
        if (!f) return text(404, 'Not found');
        res.writeHead(200, { ...plainHeaders(name), 'content-length': f.size, 'cache-control': 'no-cache' });
        return pipeline(fs.createReadStream(null, { fd: f.fd }), res, () => {}); // closes the file when the reader goes away
      }
      // orch's own knowledge base (docs/): how the engine works, for people and agents.
      if (p === '/docs' || p.startsWith('/docs/')) {
        let file = path.resolve(DOCS, '.' + (p.slice(5) || '/'));
        if (!(file === DOCS || file.startsWith(DOCS + path.sep))) return json(403, { error: 'not allowed' });
        if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
        if (!fs.existsSync(file)) return json(404, { error: 'no such page' });
        res.writeHead(200, { 'content-type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
        return fs.createReadStream(file).pipe(res);
      }
      // The page.
      if (p.startsWith('/api/')) return json(404, { error: 'no such endpoint' });
      const file = path.resolve(WEB, '.' + (p === '/' ? '/index.html' : p));
      if (!file.startsWith(WEB) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(200, { 'content-type': TYPES['.html'] });
        return res.end(fs.readFileSync(path.join(WEB, 'index.html')));
      }
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
      fs.createReadStream(file).pipe(res);
    } catch (e) {
      json(500, { error: e.message });
    }
  };
  // The read-aloud voice is orch-wide: set from any scope, it is the one value of every scope. It writes the tts key,
  // so it follows the owner rule of every orch-wide key (1.10.0 S1), with its texts and log line.
  function setVoice(a, actor) {
    settingsGuard(actor, ['tts'], 'tts.set');
    const { provider, voice, rate } = a;
    return orch.set('tts', { ...(provider !== undefined ? { provider } : {}), ...(voice !== undefined ? { voice } : {}), ...(rate !== undefined ? { rate } : {}) }).value;
  }
  handle.push = live;
  return handle;
}

/** A request a browser sent from another origin, or from a sandboxed page (Origin: null). jo and agents send none. */
export function crossSite(req) {
  const o = req.headers.origin;
  const site = req.headers['sec-fetch-site'];
  if (o === undefined) return !!site && !['same-origin', 'none'].includes(site);
  try { return new URL(o).host !== req.headers.host; } catch { return true; } // 'null' too
}

// How an attached file is served: pictures, sound and video as themselves, a page sandboxed (no access to this page
// or the API), text as plain text, a PDF as a PDF, anything else (a zip, an unknown kind) as a download. nosniff on all.
const TEXT_EXT = new Set(['.txt', '.md', '.json', '.log', '.csv', '.mjs', '.js', '.css']);
export function plainHeaders(name) {
  const ext = path.extname(name).toLowerCase();
  const h = { 'x-content-type-options': 'nosniff' };
  const sandbox = 'sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox';
  if (ext === '.html' || ext === '.htm') return { ...h, 'content-type': TYPES['.html'], 'content-security-policy': sandbox };
  if (ext === '.svg') return { ...h, 'content-type': TYPES['.svg'], 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" };
  if (TEXT_EXT.has(ext)) return { ...h, 'content-type': 'text/plain; charset=utf-8' };
  if (ext === '.pdf') return { ...h, 'content-type': 'application/pdf' };
  if (/^\.(png|jpe?g|webp|gif|webm|mp4|m4a|mp3)$/.test(ext)) return { ...h, 'content-type': TYPES[ext] };
  if (AUDIO_TYPES[ext]) return { ...h, 'content-type': AUDIO_TYPES[ext] };
  return { ...h, 'content-type': ext === '.zip' ? 'application/zip' : 'application/octet-stream', 'content-disposition': `attachment; filename="${name.replace(/^lm-\d{13}-\d+-/, '').replace(/^\d{13}-/, '')}"` };
}

// A /file/ or /media/ name as the URL holds it, decoded. null when it is malformed (bad percent-encoding, a NUL byte,
// a slash or backslash, a . or .. name, empty): the route answers 400 Bad file name, never 500 (1.1.0 S4).
export function fileName(raw) {
  let name;
  try { name = decodeURIComponent(raw); } catch { return null; }
  if (!name || name === '.' || name === '..' || /[\0/\\]/.test(name)) return null;
  return name;
}

// Opens a plain file that sits right in dir: { fd, size }, or null when it is missing, a folder, a symlink (opened
// with O_NOFOLLOW, so a link swapped in after a check is refused too), or its real path is not in dir. A link in
// the inbox to state.json answered with state.json before 1.1.0 (S4a); now it is not told apart from missing.
export function openPlain(dir, name) {
  let fd;
  try {
    const realDir = fs.realpathSync(dir);
    fd = fs.openSync(path.join(realDir, name), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const st = fs.fstatSync(fd);
    if (!st.isFile() || fs.realpathSync(path.join(realDir, name)) !== path.join(realDir, name)) throw new Error('not a plain file');
    return { fd, size: st.size };
  } catch {
    if (fd != null) fs.closeSync(fd);
    return null;
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let b = '';
    req.on('data', (c) => { b += c; if (b.length > 20_000_000) req.destroy(); /* a question's video page can be a few MB */ });
    req.on('end', () => resolve(b));
    req.on('error', reject);
  });
}
