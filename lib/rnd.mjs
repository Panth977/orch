// The R&D agent (owner feedback): a plain chatbot with sessions, outside the release team.
//
// Each session is one Claude Code session that the owner talks to from the page (#/rnd). It reads everything (the
// repository, the orch, the state through `jo show`), but it changes nothing the release team owns:
//   - its jo key keeps its own task list (jo todo) and writes messages to a Lead room that wait for the owner's
//     approval (jo lead-message, lib/commands.mjs lead.*); any other `jo` command that changes something is refused
//   - it edits only in its own clone (cfg.rndClones/<session>), never in the repository (a PreToolUse hook)
//   - its memory (the project's memory/rnd.md) holds how to do R&D, never the work itself
// It does not count against the agent limits and the release flow never sees it.
import { randomUUID } from 'node:crypto';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, fill, url } from './config.mjs';
import { alive, closeIdle, inputFile, logLive, openInput, readResult, settleWrite, spawnSession, takesInput, userLine, writeInput } from './runner.mjs';
import { buildLaunch, copyTranscript, entityProvider, handoffPrompt, normalizeResult, providerOf, readConversationId, sessionExists, toolArg, validConversationId } from './provider.mjs';
import { attachable, namedPaths, storeAttached } from './commands.mjs';
import { RND_DEFAULT, rndEnding } from './settings.mjs';

export const TITLE_MAX = 60;
export const TEXT_MAX = 20_000;

export const rndOf = (state) => (state.rnd ??= { sessions: [], seq: { session: 0, msg: 0 }, folders: [] });
// rndClones is orch-wide: <repo> plus a name ending (lib/settings.mjs RND_RULE), so the clones folder is the repository's
// path with the ending added, beside it at every depth (/a/b/orch + "<repo>-rnd" -> /a/b/orch-rnd). A value with
// <repo> that does not fit the rule is never used: <repo>-rnd instead (the engine also replaces a stored one, R5b).
// A plain absolute folder without <repo> is only what code passes in (the tests); the rule never saves one and the
// engine replaces a stored one.
export const clonesDir = (cfg) => {
  const repo = path.resolve(cfg.repo);
  const v = cfg.rndClones == null ? '' : String(cfg.rndClones).trim();
  const end = rndEnding(v) ?? (v && !v.includes('<repo>') && path.isAbsolute(v) ? null : rndEnding(RND_DEFAULT));
  return end ? `${repo}${end}` : path.resolve(v);
};
export const cloneOf = (cfg, s) => path.join(clonesDir(cfg), s.id);

const id = (state, k, p) => `${p}${(rndOf(state).seq[k] = (rndOf(state).seq[k] ?? 0) + 1)}`;
const now = () => new Date().toISOString();

export function newSession(state, title, role = null) {
  const s = {
    id: id(state, 'session', 'R'),
    ...(role ? { role } : {}), // 'setup': the Setup Agent of a fresh project (roles/setup.md)
    title: String(title ?? '').trim().slice(0, TITLE_MAX) || null,
    created_at: now(), updated_at: now(),
    session_id: randomUUID(), started: false,
    status: 'idle', pid: null, log: null, run_started_at: null, runs: 0, cost_usd: 0,
    activity: null, stop: false, messages: [],
  };
  rndOf(state).sessions.push(s);
  return s;
}

export function post(state, s, from, text, extra = {}) {
  const m = { id: id(state, 'msg', 'r'), at: now(), from, text, ...extra };
  s.messages.push(m);
  s.updated_at = m.at;
  return m;
}

// The brief: roles/rnd.md (a project's R&D) or roles/home.md (the Main agent, outside every project), then its memory.
const brief = (cfg, s) => {
  const read = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8').trim() : '');
  const role = s.role ?? cfg.rndRole ?? 'rnd';
  const mem = path.join(cfg.memoryDir, `${role}.md`);
  const project = cfg.briefFile && read(cfg.briefFile) ? `# ${cfg.name}: the project's own rules\n\n${read(cfg.briefFile)}` : '';
  return fill([read(path.join(ROOT, `roles/${role}.md`)), project, `# Your memory (${mem}): how you work, never the work itself\n\n${read(mem) || read(path.join(ROOT, `templates/memory/${role}.md`)) || '(empty)'}`].filter(Boolean)
    .join('\n\n---\n\n'), cfg, { CLONE: cloneOf(cfg, s), SESSION: s.id, PROJECT_BRIEF: cfg.briefFile ?? '' });
};

// Edits go to the clone; the repository and the orch stay the release team's. Its own memory file is the exception.
const guard = (cfg) => JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Edit|Write|MultiEdit|NotebookEdit', hooks: [{ type: 'command', command: `node ${JSON.stringify(path.join(ROOT, 'bin/rnd-guard.mjs'))}`, timeout: 10 }] }] } });

function launch(cfg, s, prompt, ids = []) {
  const dir = path.join(cfg.stateDir, 'rnd');
  fs.mkdirSync(dir, { recursive: true });
  const nextProvider = providerOf(cfg);
  const prevProvider = s.started ? entityProvider(s) : nextProvider;
  let resume = !!s.started;
  let effectivePrompt = prompt;
  if (s.started && prevProvider !== nextProvider) {
    const reuse = s.pending_handoff && s.pending_handoff.from === prevProvider && s.pending_handoff.to === nextProvider && s.pending_handoff.file && fs.existsSync(s.pending_handoff.file);
    const h = reuse ? s.pending_handoff : copyTranscript(cfg, s, prevProvider, nextProvider);
    s.pending_handoff = null;
    s.handoff = { from: h.from, to: h.to, at: h.at, file: h.file, entries: h.entries, bytes: h.bytes };
    s.provider = nextProvider;
    s.session_id = nextProvider === 'claude' ? randomUUID() : null;
    resume = false;
    effectivePrompt = `${handoffPrompt(h)}\n\n${prompt}`;
  } else {
    s.pending_handoff = null;
    if (nextProvider === 'agy') {
      s.session_id = validConversationId(s.session_id) ?? readConversationId(s.log);
      resume = !!(s.started && s.session_id && (sessionExists(cfg, s.session_id, 'agy') || cfg.assumeSessions));
      if (!resume) s.session_id = null;
    } else if (!s.session_id) {
      s.session_id = randomUUID();
    }
  }
  s.runs += 1;
  s.log = path.join(dir, `${s.id}-${s.runs}.jsonl`);
  const file = path.join(dir, `${s.id}.system.md`);
  const sysText = brief(cfg, s);
  fs.writeFileSync(file, sysText);
  const built = buildLaunch(cfg, {
    systemText: sysText,
    briefFile: file,
    prompt: effectivePrompt,
    resume,
    sessionId: s.session_id,
    model: cfg.rndModel || cfg.model,
    hooks: cfg.rndGuard === false || s.role === 'setup' ? null : guard(cfg),
    name: `orch ${cfg.isHome ? 'main' : `${cfg.projectId ?? ''} ${s.role === 'setup' ? 'setup' : 'R&D'}`} ${s.id}`.replace(/\s+/g, ' '),
    streaming: true,
    addDirs: [cfg.memoryDir, cfg.stateDir, ...(cfg.isHome ? [] : [clonesDir(cfg)])],
  });
  s.provider = built.provider;
  const fd = fs.openSync(s.log, 'a');
  // R&D's key does one thing: its own task list (jo todo)
  const env = { ...process.env, JO_URL: url(cfg), JO_TOKEN: (s.token ??= `rnd-${crypto.randomBytes(12).toString('hex')}`), JO_RND: s.id, RND_REPO: cfg.repo, RND_CLONE: cloneOf(cfg, s), RND_MEMORY: path.join(cfg.memoryDir, `${s.role ?? cfg.rndRole ?? 'rnd'}.md`), ...(s.role === 'setup' ? { JO_SETUP: '1', PROJECT_BRIEF: cfg.briefFile ?? '' } : {}), ...(cfg.isHome ? { JO_HOME_URL: url(cfg) } : {}), PATH: `${path.join(ROOT, 'bin')}:${process.env.PATH}` };
  delete env.JO_MAIN; delete env.JO_AGENT; delete env.JO_PROJECT; delete env.JO_STATE_DIR; delete env.JO_MEMORY_DIR;
  if (cfg.isHome) delete env.JO_URL; // the Main agent: `jo project ...` at home, `jo --project <id> show` to read one
  else env.JO_PROJECT = cfg.projectId ?? '';
  // Live input (lib/runner.mjs): the owner's next messages go into this running session within 2 s (1.3.0 A1).
  s.input = inputFile(cfg, s.id);
  const rw = openInput(s.input);
  const child = spawnSession(built.bin, built.args, { cwd: cfg.rndCwd ?? cfg.repo, env, detached: true, stdio: [rw, fd, fd] }); // its own group and nice: the marks (lib/runner.mjs)
  fs.closeSync(fd);
  fs.closeSync(rw);
  child.on('error', () => {});
  child.unref();
  Object.assign(s, { pid: child.pid ?? null, status: 'running', run_started_at: now(), started: true, activity: 'reading', stop: false, scan: 0, answers: 0, redo: null, attachedTurn: [], writing: null, inputBroken: false });
  // A prompt longer than the pipe goes in parts (1.3.1 A3a): the owner's messages in it count as sent only once whole.
  const stallMs = built.provider === 'agy' ? 60_000 : 30_000;
  const r = writeInput(s.input, userLine(built.prompt, s.session_id, built.provider), 'prompt', stallMs);
  if (r === 'part') s.writing = { key: 'prompt', ids };
  else if (r !== 'sent') unsend(s, ids);
}
/** The owner's messages of a line that never got in whole: unsent again, so the next run takes them, once (A4). */
function unsend(s, ids) {
  for (const m of s.messages.filter((x) => ids.includes(x.id) && !x.resent)) Object.assign(m, { sent: false, resent: true });
}
/** Settles the session's part-written line (lib/runner.mjs settleWrite): whole, its messages are sent; not whole, they
 *  go with the next run (A4) and a redo waits for the session's end. A prompt that never got in whole: the session
 *  cannot start, it is ended. */
function settled(s, gone) {
  const w = s.writing;
  const r = settleWrite(s, gone);
  if (!r || r === 'part') return r;
  if (r === 'sent') {
    for (const m of s.messages.filter((x) => w.ids?.includes(x.id))) m.sent = true;
    if (w.text != null) logLive(s.log, w.text);
    return r;
  }
  if (w.key === 'prompt') { unsend(s, w.ids ?? []); if (!gone) kill(s.pid); }
  if (w.key === 'redo') s.redo = w.text;
  return r;
}

/** What the session is doing now: its last tool call, from the log's tail. */
function activity(log) {
  try {
    const fd = fs.openSync(log, 'r');
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, 16_000);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    fs.closeSync(fd);
    const lines = buf.toString('utf8').split('\n').reverse();
    for (const l of lines) {
      if (!l.includes('"tool_use"') && !l.includes('"step_type":"tool"')) continue;
      let j; try { j = JSON.parse(l); } catch { continue; }
      if (j.event === 'step_update' && j.step_update?.step_type === 'tool') {
        const u = j.step_update;
        const what = toolArg(u.tool_info?.parameters);
        return `${u.tool_name ?? u.tool_info?.name ?? 'tool'}${what ? `: ${what}` : ''}`.slice(0, 160);
      }
      const u = (j.message?.content ?? []).filter((c) => c.type === 'tool_use').at(-1);
      if (!u) continue;
      const what = toolArg(u.input);
      return `${u.name}${what ? `: ${what}` : ''}`.slice(0, 160);
    }
  } catch {}
  return null;
}

// R&D's answer: its text, and the video it names on a "VIDEO: <file>.html" line, copied into state/media so the
// page plays it. A long answer with no video goes back for one (once per run).
export const LONG_ANSWER = 700;
export function answerOf(cfg, s, result) {
  let video = null;
  let missing = null;
  const text = result.replace(/^\s*VIDEO:\s*(\S+)\s*$/gim, (_, f) => {
    const file = f.endsWith('.tsvg') ? f.replace(/\.tsvg$/, '.html') : f;
    if (!video && /\.html?$/i.test(file) && fs.existsSync(file)) {
      const dir = path.join(cfg.stateDir, 'media');
      fs.mkdirSync(dir, { recursive: true });
      video = `rnd-${s.id}-${Date.now()}.html`;
      fs.copyFileSync(file, path.join(dir, video));
    } else if (!video) missing = f;
    return '';
  }).trim();
  if (!video && !s.redone && (missing || text.length > LONG_ANSWER)) {
    return { redo: missing
      ? `The video you named (${missing}) is not there. Make it with \`jo video <x.tsvg> --html <x.html>\`, then answer again: at most 3 short lines and \`VIDEO: <x.html>\`.`
      : `The owner does not read long text: make this answer a TSVG video (the tsvg skill, then \`jo video <x.tsvg> --html <x.html>\` for the Kokoro voice), and answer again with at most 3 short lines and a line \`VIDEO: <x.html>\`. Your answer was:\n\n${text}` };
  }
  // A file for the owner goes as an attachment (1.3.0 F3): an answer naming a local file this turn did not attach goes
  // back once, at once; named again, the engine attaches each such file that fits the jo attach limits itself.
  const named = namedPaths([text], s.attachedTurn ?? []);
  if (named.length && !s.pathTold) { s.pathTold = true; return { redo: `Attach the file instead of naming its path: jo attach ${named[0]}` }; }
  s.pathTold = false;
  const ok = named.map((w) => { try { return attachable(cfg, s, w); } catch { return null; } }).filter(Boolean); // outside the limits: stays text
  const attachments = ok.length ? storeAttached(path.join(cfg.stateDir, 'media'), ok) : [];
  return { text: text || (attachments.length ? '' : 'Video:'), video, ...(attachments.length ? { attachments } : {}) };
}

/** The result lines a run's log gained since the last look (s.scan, a byte offset; a line still being written waits). */
function newResults(s) {
  let fd;
  try {
    fd = fs.openSync(s.log, 'r');
    const size = fs.fstatSync(fd).size;
    const from = Math.min(s.scan ?? 0, size);
    if (size === from) return [];
    const buf = Buffer.alloc(size - from);
    fs.readSync(fd, buf, 0, buf.length, from);
    const end = buf.lastIndexOf(10);
    if (end < 0) return [];
    s.scan = from + end + 1;
    return buf.subarray(0, end).toString('utf8').split('\n')
      .filter((l) => l.includes('"type":"result"') || l.includes('"event":"result"'))
      .map((l) => { try { return normalizeResult(JSON.parse(l)); } catch { return null; } })
      .filter(Boolean);
  } catch { return []; } finally { if (fd != null) try { fs.closeSync(fd); } catch {} }
}

/** One answer of the session: posted, or sent back (a video, an attachment) into the running session, or with the
 *  next run when it already ended. */
function answered(cfg, state, s, r, up) {
  if (r?.total_cost_usd != null) s.cost_usd = Math.round(r.total_cost_usd * 100) / 100;
  s.answers = (s.answers ?? 0) + 1;
  if (!(r && !r.is_error && r.result)) {
    post(state, s, 'sys', `The run ended without an answer${r?.result ? `: ${String(r.result).split('\n')[0].slice(0, 300)}` : ''}. Send a message to try again.`);
    return;
  }
  const a = answerOf(cfg, s, String(r.result));
  s.attachedTurn = [];
  if (a.redo) { // back for its video or its attachment (owner feedback: "make it into video", C77)
    s.redone ||= !a.redo.startsWith('Attach the file');
    const w = up && !s.writing && !s.inputBroken ? writeInput(s.input, userLine(a.redo, s.session_id, entityProvider(s)), 'redo') : 'gone';
    if (w === 'sent') logLive(s.log, a.redo);
    else if (w === 'part') s.writing = { key: 'redo', text: a.redo };
    else s.redo = a.redo;
    return;
  }
  s.redone = false;
  post(state, s, 'rnd', a.text, { ...(a.video ? { video: a.video } : {}), ...(a.attachments ? { attachments: a.attachments } : {}) });
}
const liveNote = (cfg, s) => (cfg.isHome ? 'in this Main agent thread' : s.role === 'setup' ? 'in this Setup thread' : 'in this R&D thread');

const kill = (pid) => { if (!pid) return; try { process.kill(-pid, 'SIGTERM'); } catch { try { process.kill(pid, 'SIGTERM'); } catch {} } };

/** One pass over the sessions: a finished run posts its answer; new messages start the next run. */
export function pollRnd(cfg, state, t = Date.now()) {
  let changed = false;
  for (const s of rndOf(state).sessions.filter((x) => x.deleting)) { dropSession(cfg, state, s.id); changed = true; }
  for (const s of rndOf(state).sessions) {
    if (s.status === 'running') {
      const up = alive(s.pid);
      if (up) {
        const limit = t - Date.parse(s.run_started_at) > cfg.runTimeoutMin * 60_000;
        if (s.stop || limit) {
          kill(s.pid);
          if (s.writing) { const ids = s.writing.ids ?? []; settleWrite(s, true); for (const m of s.messages.filter((x) => ids.includes(x.id))) m.sent = true; } // stopped: not given again
          post(state, s, 'sys', s.stop ? 'Stopped.' : `Stopped at the ${cfg.runTimeoutMin}-minute limit. Send a message to carry on.`);
          Object.assign(s, { status: 'idle', pid: null, activity: null, stop: false, redo: null });
          changed = true;
          continue;
        }
      }
      if (entityProvider(s) === 'agy' && !validConversationId(s.session_id)) {
        const cid = readConversationId(s.log);
        if (s.session_id !== cid) { s.session_id = cid; changed = true; }
      }
      if (s.writing && settled(s, !up) !== 'part') changed = true; // a long line from an earlier pass (A3a)
      // A session with live input answers once per turn: every result is an answer.
      for (const r of newResults(s)) {
        if (entityProvider(s) === 'agy') {
          const cid = validConversationId(r.conversation_id);
          if (cid) s.session_id = cid;
          else if (s.session_id && !validConversationId(s.session_id)) s.session_id = null;
        }
        // agy emits a trailing "stream input cancelled" ERROR result when closeIdle() sends SIGTERM after an answer.
        if (r.stream_cancelled && s.answers > 0) continue;
        answered(cfg, state, s, r, up);
        changed = true;
      }
      if (up) {
        // The owner wrote while it works: into the running session (1.3.0 A1), never after its result (then it resumes).
        // One line at a time: nothing goes in while a long one is still written (A3a).
        const todo = s.input ? s.messages.filter((m) => m.from === 'owner' && !m.sent) : [];
        if (todo.length && !s.writing && takesInput(s)) {
          const text = turnText(s, todo, cfg);
          const w = writeInput(s.input, userLine(text, s.session_id, entityProvider(s)), `live-${todo.at(-1).id}`);
          if (w === 'sent') { for (const m of todo) m.sent = true; logLive(s.log, text); changed = true; }
          else if (w === 'part') { s.writing = { key: `live-${todo.at(-1).id}`, ids: todo.map((m) => m.id), text }; changed = true; }
        }
        closeIdle(cfg, s, t, todo.some((m) => !m.sent) || !!s.redo); // it gave its answer and waits: end it
        const a = activity(s.log);
        if (a && a !== s.activity) { s.activity = a; changed = true; }
        continue;
      }
      if (!s.answers) post(state, s, 'sys', 'The run ended without an answer. Send a message to try again.');
      Object.assign(s, { status: 'idle', pid: null, activity: null });
      changed = true;
      if (s.redo) { const redo = s.redo; s.redo = null; launch(cfg, s, redo); continue; }
    }
    const todo = s.messages.filter((m) => m.from === 'owner' && !m.sent);
    if (s.status === 'idle' && todo.length) {
      const text = turnText(s, todo, null);
      for (const m of todo) m.sent = true;
      launch(cfg, s, text, todo.map((m) => m.id));
      changed = true;
    }
  }
  return changed;
}

/** The owner's messages as one turn of the session. What the owner decided on this thread's messages to Lead rooms
 *  (1.2.0 R5, I7) goes first: the line was posted without waking the session. Written into a running session, it
 *  starts with who it is from (cfg given). */
function turnText(s, todo, cfg) {
  const files = todo.flatMap((m) => m.attachments ?? []);
  const told = s.messages.filter((m) => m.kind === 'lead-outcome' && !m.told);
  for (const m of told) m.told = true;
  const news = told.length ? `${told.map((m) => m.text).join('\n')}\n\n` : '';
  const head = cfg ? `Message from the owner ${liveNote(cfg, s)} (your answer is posted to them):\n\n` : '';
  return `${head}${news}${todo.map((m) => m.text).join('\n\n')}${files.length ? `\n\nAttached (read them; unzip into /tmp, never into the repository): ${files.join(', ')}` : ''}`;
}

/** Deleting a session stops its run and removes its clone (only inside the clones folder). */
export function dropSession(cfg, state, sid) {
  const l = rndOf(state).sessions;
  const s = l.find((x) => x.id === sid);
  if (!s) throw new Error('no such session');
  kill(s.status === 'running' ? s.pid : null);
  const dir = cloneOf(cfg, s);
  if (!cfg.isHome && path.dirname(dir) === clonesDir(cfg) && fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  l.splice(l.indexOf(s), 1);
  return { deleted: sid };
}
