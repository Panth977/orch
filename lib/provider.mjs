// Agent CLI providers: Claude Code (`claude`) and Antigravity (`agy`), plus cross-provider transcript copying.
//
// Both CLIs speak headless NDJSON over stdin/stdout (--input-format stream-json --output-format stream-json), with
// structured output (--json-schema) and session resume. The small differences live here:
//   claude  -p, --append-system-prompt-file, --permission-mode, --session-id / --resume, --settings hooks
//           stdin  { type: "user", message: { role: "user", content: [{ type: "text", text }] }, session_id }
//           stdout { type: "assistant"|"user"|"result"|"system", ... }
//   agy     --no-server, --disable-slash-commands, --dangerously-skip-permissions | --mode <m>, --conversation <id>
//           stdin  { event: "user", message: { content: [{ type: "text", text }] } }
//           stdout { event: "init"|"step_update"|"result", conversation_id, ... }
//
// When the owner switches provider (claude <-> agy), an agent or R&D thread whose session belongs to the previous
// provider cannot resume natively on the new one. copyTranscript() reads the previous provider's native session file
// (falling back to orch's own run logs), writes a full Markdown transcript into <stateDir>/transcripts/, and produces
// a bounded handoff block injected into the new provider's first turn so the agent carries on without redoing work.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const PROVIDERS = ['claude', 'agy'];
export const DEFAULT_PROVIDER = 'claude';
export const AGY_DEFAULT_MODEL = 'gemini-4-neon-high';

export const providerOf = (cfg) => (cfg?.provider === 'agy' ? 'agy' : 'claude');
export const entityProvider = (entity) => (entity?.provider === 'agy' ? 'agy' : 'claude');

// Claude short aliases mapped when running on agy; agy-only model slugs mapped back when running on claude.
const CLAUDE_TO_AGY_MODEL = {
  opus: 'gemini-4-neon-high',
  sonnet: 'gemini-4-neon-medium',
  haiku: 'gemini-helium-low',
  fable: 'gemini-4-neon-high',
};

/** Model slug for the chosen provider: native slugs pass through, cross-provider aliases map safely. */
export function resolveModel(provider, model) {
  const m = String(model ?? '').trim();
  if (provider === 'agy') {
    if (!m) return AGY_DEFAULT_MODEL;
    const mapped = CLAUDE_TO_AGY_MODEL[m.toLowerCase()];
    if (mapped) return mapped;
    // Plain Claude model ids without an agy effort suffix (e.g. claude-opus-4-6) are not valid agy slugs.
    if (/^claude-/i.test(m) && !/-(low|medium|high|xhigh|max)$/i.test(m)) return /sonnet/i.test(m) ? 'gemini-4-neon-medium' : AGY_DEFAULT_MODEL;
    return m;
  }
  if (!m) return null;
  if (/^gemini-/i.test(m)) return /helium|hydrogen/i.test(m) ? 'sonnet' : 'opus';
  if (/^claude-.*-(low|medium|high|xhigh|max)$/i.test(m)) return /sonnet/i.test(m) ? 'sonnet' : 'opus';
  return m;
}

/** Permission flags for the provider, mapped from orch's permissionMode setting. */
export function permissionArgs(provider, mode) {
  const m = String(mode || 'bypassPermissions');
  if (provider !== 'agy') return ['--permission-mode', m];
  if (m === 'bypassPermissions') return ['--dangerously-skip-permissions'];
  if (m === 'acceptEdits') return ['--mode', 'accept-edits'];
  if (m === 'auto') return ['--mode', 'auto'];
  if (m === 'plan') return ['--mode', 'plan'];
  return [];
}

const AGY_SETTINGS = JSON.stringify({ allowNonWorkspaceAccess: true });

/**
 * Builds { provider, bin, args, prompt } for launching or resuming a session on either provider.
 * For agy, systemText is wrapped into the first user prompt (agy has no --append-system-prompt-file) and --no-server
 * keeps each session in its own process group with its own nice mark and environment.
 */
export function buildLaunch(cfg, opts) {
  const provider = providerOf(cfg);
  const m = resolveModel(provider, opts.model);
  if (provider !== 'agy') {
    const bin = cfg.claudeBin;
    if (opts.streaming === false) {
      const args = [
        '-p', opts.prompt,
        '--output-format', 'stream-json', '--verbose',
        ...permissionArgs('claude', cfg.permissionMode),
        ...(opts.briefFile ? ['--append-system-prompt-file', opts.briefFile] : []),
        ...(opts.sessionId ? ['--session-id', opts.sessionId] : []),
        ...(opts.name ? ['--name', opts.name] : []),
        ...(m ? ['--model', m] : []),
      ];
      return { provider, bin, args, prompt: opts.prompt };
    }
    const args = [
      '-p', '--input-format', 'stream-json',
      '--output-format', 'stream-json', '--verbose',
      ...(opts.schema ? ['--json-schema', JSON.stringify(opts.schema)] : []),
      ...permissionArgs('claude', cfg.permissionMode),
      ...(opts.briefFile ? ['--append-system-prompt-file', opts.briefFile] : []),
      ...(opts.hooks ? ['--settings', opts.hooks] : []),
      ...(opts.name ? ['--name', opts.name] : []),
      ...(opts.resume ? ['--resume', opts.sessionId] : ['--session-id', opts.sessionId]),
      ...(m ? ['--model', m] : []),
    ];
    return { provider, bin, args, prompt: opts.prompt };
  }

  const bin = cfg.agyBin;
  const fullPrompt = !opts.resume && opts.systemText
    ? `<system-instructions>\n${opts.systemText}\n</system-instructions>\n\n${opts.prompt}`
    : opts.prompt;
  const dirs = [...new Set((opts.addDirs ?? []).filter((d) => d && fs.existsSync(d)))];
  const dirArgs = dirs.flatMap((d) => ['--add-dir', d]);
  if (opts.streaming === false) {
    const args = [
      '--no-server',
      '--output-format', 'stream-json',
      '--disable-slash-commands',
      ...permissionArgs('agy', cfg.permissionMode),
      '--settings', AGY_SETTINGS,
      ...dirArgs,
      ...(m ? ['--model', m] : []),
      `-p=${fullPrompt}`,
    ];
    return { provider, bin, args, prompt: fullPrompt };
  }
  const safeSessionId = validConversationId(opts.sessionId);
  const args = [
    '--no-server',
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--disable-slash-commands',
    ...permissionArgs('agy', cfg.permissionMode),
    '--settings', AGY_SETTINGS,
    ...dirArgs,
    ...(opts.schema ? ['--json-schema', JSON.stringify(opts.schema)] : []),
    ...(opts.resume && safeSessionId ? ['--conversation', safeSessionId] : []),
    ...(m ? ['--model', m] : []),
  ];
  return { provider, bin, args, prompt: fullPrompt };
}

/** One stream-json user message line for the provider. */
export function userLineFor(provider, text, sessionId = null) {
  if (provider === 'agy') return `${JSON.stringify({ event: 'user', message: { content: [{ type: 'text', text }] } })}\n`;
  return `${JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] }, parent_tool_use_id: null, session_id: sessionId })}\n`;
}

/** True when a parsed JSONL log object is a terminal result event from either provider. */
export const isResultObj = (j) => !!j && (j.type === 'result' || (j.event === 'result' && j.result && typeof j.result === 'object'));

/** True when an agy result event is the idle-shutdown artifact emitted on SIGTERM while waiting for stream-json stdin. */
export const isStreamCancel = (j) => (
  j?.event === 'result' && j.result?.status === 'ERROR'
  && /stream input cancel/i.test(String(j.result?.error ?? ''))
);

/** Normalizes a Claude or agy result object into the shape runner.mjs and rnd.mjs expect. */
export function normalizeResult(j) {
  if (!j || typeof j !== 'object') return null;
  if (j.type === 'result') {
    if ('conversation_id' in j) return { ...j, conversation_id: validConversationId(j.conversation_id) };
    return j;
  }
  if (j.event !== 'result' || !j.result || typeof j.result !== 'object') return null;
  const r = j.result;
  const ok = r.status === 'SUCCESS';
  const cancelled = isStreamCancel(j);
  let structured = r.structured_output ?? null;
  if (!structured && ok && typeof r.response === 'string') {
    const t = r.response.trim();
    if (t.startsWith('{') && t.endsWith('}')) {
      try {
        const parsed = JSON.parse(t);
        if (parsed && typeof parsed === 'object' && typeof parsed.status === 'string' && typeof parsed.summary === 'string') structured = parsed;
      } catch {}
    }
  }
  return {
    type: 'result',
    is_error: !ok,
    ...(cancelled ? { stream_cancelled: true } : {}),
    result: ok ? (r.response ?? '') : (r.error || r.response || `agy ended with status ${r.status ?? 'ERROR'}`),
    structured_output: structured,
    conversation_id: validConversationId(r.conversation_id ?? j.conversation_id),
    usage: r.usage ?? null,
    total_cost_usd: null,
  };
}

// Strict single-segment allowlist for agy conversation IDs (1.11.0 P1): covers UUIDs and safe alphanumeric IDs,
// rejecting traversal, separators, NUL, whitespace, percent-encoding, empty strings, and overlong values.
export const CONVERSATION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

/** Returns id when it is a valid single-segment agy conversation ID, else null. */
export function validConversationId(id) {
  if (typeof id !== 'string') return null;
  return CONVERSATION_ID_RE.test(id) ? id : null;
}

/** Reads and validates the agy conversation_id from a run log (emitted in the initial `init` event and in `result`). */
export function readConversationId(log) {
  if (!log || typeof log !== 'string' || !fs.existsSync(log)) return null;
  let fd;
  try {
    fd = fs.openSync(log, 'r');
    const size = fs.fstatSync(fd).size;
    if (!size) return null;
    const len = Math.min(size, 32_768);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, 0);
    for (const line of buf.toString('utf8').split('\n')) {
      if (!line.includes('"conversation_id"')) continue;
      let j; try { j = JSON.parse(line); } catch { continue; }
      const cid = j.conversation_id ?? j.result?.conversation_id ?? j.step_update?.conversation_id;
      const valid = validConversationId(cid);
      if (valid) return valid;
    }
  } catch {} finally { if (fd != null) try { fs.closeSync(fd); } catch {} }
  return null;
}

/** Summarizes tool parameters from either Claude or agy tool invocations. */
export function toolArg(i = {}) {
  if (!i || typeof i !== 'object') return '';
  return String(
    i.description ?? i.command ?? i.CommandLine ?? i.file_path ?? i.Path ?? i.TargetFile ?? i.AbsolutePath
    ?? i.notebook_path ?? i.pattern ?? i.Pattern ?? i.Query ?? i.SearchPath ?? i.url ?? i.Url ?? i.prompt ?? i.Prompt ?? '',
  ).replace(/\s+/g, ' ').slice(0, 160);
}

// ── Native session paths ───────────────────────────────────────────────────

export const claudeSessionFile = (cfg, id) => (
  id ? path.join(cfg?.claudeProjectsDir ?? path.join(os.homedir(), '.claude/projects'), String(cfg.repo ?? '').replace(/[^A-Za-z0-9]/g, '-'), `${id}.jsonl`) : ''
);

export const agyDataDir = (cfg) => cfg?.agyDataDir ?? path.join(os.homedir(), '.gemini/antigravity-cli');

const AGY_TRANSCRIPT_PARTS = ['.system_generated', 'logs', 'transcript_full.jsonl'];
const withSep = (p) => (p.endsWith(path.sep) ? p : `${p}${path.sep}`);

/**
 * Resolves a path inside `<agyDataDir>/brain/<id>` with allowlist validation, lexical containment,
 * component-by-component symlink rejection (`lstatSync`), and `realpathSync` containment (1.11.0 P1, P2).
 * Returns null on any invalid ID, escape, or symlink.
 */
function resolveAgyPath(cfg, id, relSegments = [], { mustExist = false, want = null } = {}) {
  const safeId = validConversationId(id);
  if (!safeId) return null;
  const root = path.resolve(agyDataDir(cfg), 'brain');
  const rootPrefix = withSep(root);
  const dir = path.resolve(root, safeId);
  if (!dir.startsWith(rootPrefix)) return null;
  const target = relSegments.length ? path.resolve(dir, ...relSegments) : dir;
  if (relSegments.length && !target.startsWith(withSep(dir))) return null;

  let rootSt;
  try { rootSt = fs.lstatSync(root); } catch (e) {
    if (e?.code === 'ENOENT' && !mustExist) return target;
    return null;
  }
  if (rootSt.isSymbolicLink() || !rootSt.isDirectory()) return null;
  let realRoot;
  try { realRoot = fs.realpathSync(root); } catch { return null; }
  const realRootPrefix = withSep(realRoot);

  let cur = root;
  let realDir = null;
  const parts = [safeId, ...relSegments];
  for (let i = 0; i < parts.length; i++) {
    cur = path.join(cur, parts[i]);
    let st;
    try { st = fs.lstatSync(cur); } catch (e) {
      if (e?.code === 'ENOENT' && !mustExist) return target;
      return null;
    }
    if (st.isSymbolicLink()) return null;
    const isLast = i === parts.length - 1;
    if (!isLast && !st.isDirectory()) return null;
    if (isLast && want === 'dir' && !st.isDirectory()) return null;
    if (isLast && want === 'file' && !st.isFile()) return null;
    let curReal;
    try { curReal = fs.realpathSync(cur); } catch { return null; }
    if (!curReal.startsWith(realRootPrefix)) return null;
    if (i === 0) realDir = curReal;
    else if (realDir && !curReal.startsWith(withSep(realDir))) return null;
  }
  return target;
}

export const agyBrainDir = (cfg, id) => resolveAgyPath(cfg, id, [], { mustExist: false, want: 'dir' });
export const agyTranscriptFile = (cfg, id) => resolveAgyPath(cfg, id, AGY_TRANSCRIPT_PARTS, { mustExist: false, want: 'file' });

/** Existing native agy transcript file verified inside brainRoot with no symlinks, else null. */
export const resolveAgyTranscriptFile = (cfg, id) => resolveAgyPath(cfg, id, AGY_TRANSCRIPT_PARTS, { mustExist: true, want: 'file' });

/** True when a provider session exists on disk and can be resumed natively. */
export function sessionExists(cfg, id, provider = providerOf(cfg)) {
  if (!id) return false;
  if (provider === 'agy') {
    const dir = resolveAgyPath(cfg, id, [], { mustExist: true, want: 'dir' });
    if (!dir) return false;
    return !!resolveAgyPath(cfg, id, AGY_TRANSCRIPT_PARTS, { mustExist: false, want: 'file' });
  }
  return fs.existsSync(claudeSessionFile(cfg, id));
}

// ── Cross-provider transcript extraction & copying (claude <-> agy) ────────

const NOISE_PROMPT = /^You were paused by a usage limit|^Your run ended because the network was down|^The engine restarted while you worked|^Your last run stopped unexpectedly/i;
const RATE_ERR = /usage limit|rate.?limit|hit your (?:weekly |daily |session )?limit|weekly limit|overloaded|quota|resource_exhausted/i;

function stripSystemWrapper(text) {
  return String(text ?? '').replace(/^<system-instructions>[\s\S]*?<\/system-instructions>\s*/i, '').trim();
}

function readJsonl(file) {
  if (!file || !fs.existsSync(file)) return [];
  const out = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch {}
  }
  return out;
}

function textOfContent(content) {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  return content.filter((c) => c?.type === 'text' && c.text).map((c) => c.text).join('\n').trim();
}

/** Extracts normalized conversation entries from a Claude native session JSONL file. */
export function parseClaudeSession(file) {
  const entries = [];
  const byToolId = new Map();
  for (const j of readJsonl(file)) {
    if (j.type === 'user' && j.message) {
      const content = j.message.content;
      const t = stripSystemWrapper(textOfContent(content));
      if (t && !NOISE_PROMPT.test(t)) entries.push({ role: 'user', text: t });
      if (Array.isArray(content)) {
        for (const c of content) {
          if (c?.type !== 'tool_result') continue;
          const prev = byToolId.get(c.tool_use_id);
          const out = typeof c.content === 'string' ? c.content : textOfContent(c.content);
          if (prev && out) {
            prev.output = out.trim().slice(0, 600);
            if (c.is_error) prev.isError = true;
          }
        }
      }
    } else if (j.type === 'assistant' && j.message) {
      for (const c of j.message.content ?? []) {
        if (c?.type === 'text' && c.text?.trim()) {
          if (!RATE_ERR.test(c.text) || c.text.length > 300) entries.push({ role: 'assistant', text: c.text.trim() });
        } else if (c?.type === 'tool_use') {
          const item = { role: 'tool', name: c.name, arg: toolArg(c.input), output: '' };
          entries.push(item);
          if (c.id) byToolId.set(c.id, item);
        }
      }
    }
  }
  return entries;
}

function readJsonlNoFollow(file) {
  if (!file || typeof file !== 'string') return [];
  let fd;
  try {
    const lst = fs.lstatSync(file);
    if (lst.isSymbolicLink() || !lst.isFile()) return [];
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return [];
    const out = [];
    for (const line of fs.readFileSync(fd, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try { out.push(JSON.parse(line)); } catch {}
    }
    return out;
  } catch { return []; } finally { if (fd != null) try { fs.closeSync(fd); } catch {} }
}

/** Extracts normalized conversation entries from an Antigravity transcript_full.jsonl file. */
export function parseAgyTranscript(file) {
  if (!file || typeof file !== 'string') return [];
  // Reject symlinks along the conversation and intermediate dirs when passed a native brain transcript path directly.
  const p1 = path.dirname(file);
  const p2 = path.dirname(p1);
  const p3 = path.dirname(p2);
  if (path.basename(file) === 'transcript_full.jsonl' && path.basename(p1) === 'logs' && path.basename(p2) === '.system_generated') {
    for (const dir of [p3, p2, p1]) {
      try {
        const st = fs.lstatSync(dir);
        if (st.isSymbolicLink() || !st.isDirectory()) return [];
      } catch { return []; }
    }
  }
  const entries = [];
  for (const j of readJsonlNoFollow(file)) {
    if (j.type === 'USER_INPUT') {
      const t = stripSystemWrapper(j.content ?? '');
      if (t && !NOISE_PROMPT.test(t)) entries.push({ role: 'user', text: t });
    } else if (j.type === 'PLANNER_RESPONSE') {
      const t = String(j.content ?? '').trim();
      if (t) entries.push({ role: 'assistant', text: t });
      if (Array.isArray(j.tool_calls)) {
        for (const tc of j.tool_calls) {
          entries.push({ role: 'tool', name: tc.name ?? 'tool', arg: toolArg(tc.args), output: '' });
        }
      }
    } else if (j.type === 'GENERIC' && j.content) {
      const last = entries.at(-1);
      const snippet = String(j.content).trim().slice(0, 600);
      if (last?.role === 'tool' && !last.output) {
        last.output = snippet;
        if (j.exit_code && j.exit_code !== 0) last.isError = true;
      }
    }
  }
  return entries;
}

/** Every run log file belonging to an agent or R&D session, in run order. */
export function runLogFiles(entity) {
  if (!entity?.log) return [];
  const base = entity.log.replace(/-\d+\.jsonl$/, '');
  const files = base === entity.log
    ? [entity.log]
    : Array.from({ length: Math.max(entity.runs ?? 1, 1) }, (_, i) => `${base}-${i + 1}.jsonl`);
  return files.filter((f) => fs.existsSync(f));
}

/** Extracts normalized entries from orch's own run logs (supports both Claude and agy stream-json). */
export function parseRunLogs(files) {
  const entries = [];
  for (const f of files) {
    const agyText = new Map();
    const agyTools = new Map();
    for (const j of readJsonl(f)) {
      // Claude format
      if (j.type === 'assistant') {
        for (const c of j.message?.content ?? []) {
          if (c?.type === 'text' && c.text?.trim()) entries.push({ role: 'assistant', text: c.text.trim() });
          if (c?.type === 'tool_use') entries.push({ role: 'tool', name: c.name, arg: toolArg(c.input), output: '' });
        }
      } else if (j.type === 'user' && j.orch === 'live') {
        const t = textOfContent(j.message?.content);
        if (t) entries.push({ role: 'user', text: t });
      } else if (j.type === 'result' && !j.is_error && j.result && !entries.some((e) => e.role === 'assistant' && e.text === String(j.result).trim())) {
        const t = String(j.result).trim();
        if (t && !RATE_ERR.test(t)) entries.push({ role: 'assistant', text: t });
      }
      // agy format
      if (j.event === 'step_update' && j.step_update) {
        const s = j.step_update;
        if (s.step_type === 'agent_response') {
          const prev = agyText.get(s.step_index) ?? '';
          const next = prev + (s.text_delta ?? '');
          agyText.set(s.step_index, next);
          if (s.state === 'DONE' && next.trim()) entries.push({ role: 'assistant', text: next.trim() });
        } else if (s.step_type === 'tool') {
          let item = agyTools.get(s.step_index);
          if (!item) {
            item = { role: 'tool', name: s.tool_name ?? s.tool_info?.name ?? 'tool', arg: toolArg(s.tool_info?.parameters), output: '' };
            agyTools.set(s.step_index, item);
            entries.push(item);
          }
          if (s.tool_info?.parameters && !item.arg) item.arg = toolArg(s.tool_info.parameters);
          if (s.tool_info?.output) item.output = String(s.tool_info.output).trim().slice(0, 600);
          if (s.tool_info?.error) {
            item.isError = true;
            item.output = String(s.tool_info.error.message ?? JSON.stringify(s.tool_info.error)).slice(0, 600);
          }
        }
      }
    }
  }
  return entries;
}

function formatEntry(e) {
  if (e.role === 'user') return `### User\n${e.text}`;
  if (e.role === 'assistant') return `### Assistant\n${e.text}`;
  const out = e.output ? `\n  Output${e.isError ? ' (error)' : ''}: ${e.output.replace(/\n+/g, ' ').slice(0, 350)}` : '';
  return `- **Tool** \`${e.name}\`${e.arg ? ` ${e.arg}` : ''}${out}`;
}

/**
 * Copies an agent or R&D thread's transcript from `fromProvider` to `toProvider`.
 * Saves the full readable Markdown transcript under `<stateDir>/transcripts/` and returns a handoff record with
 * a bounded inline digest ready for the new provider's prompt.
 */
export function copyTranscript(cfg, entity, fromProvider, toProvider, { maxInlineChars = 24_000 } = {}) {
  let source = null;
  let entries = [];
  if (fromProvider === 'claude') {
    const f = claudeSessionFile(cfg, entity.session_id);
    if (f && fs.existsSync(f)) {
      entries = parseClaudeSession(f);
      source = f;
    }
  } else if (fromProvider === 'agy') {
    const f = resolveAgyTranscriptFile(cfg, entity.session_id);
    if (f) {
      entries = parseAgyTranscript(f);
      source = f;
    }
  }
  if (!entries.length) {
    const logs = runLogFiles(entity);
    if (logs.length) {
      entries = parseRunLogs(logs);
      source = logs.at(-1);
    }
  }
  // Include any chat messages for R&D threads when no tool/session transcript was found yet.
  if (!entries.length && Array.isArray(entity.messages) && entity.messages.length) {
    entries = entity.messages
      .filter((m) => m.from === 'owner' || m.from === 'rnd')
      .map((m) => ({ role: m.from === 'owner' ? 'user' : 'assistant', text: String(m.text ?? '') }))
      .filter((e) => e.text.trim());
    source = 'messages';
  }

  const at = new Date().toISOString();
  const dir = path.join(cfg.stateDir, 'transcripts');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${entity.id}-${fromProvider}-to-${toProvider}-r${entity.runs ?? 0}.md`);
  const header = [
    `# Copied Transcript: ${entity.id} (${fromProvider} -> ${toProvider})`,
    `- Role: ${entity.role ?? 'rnd'}${entity.job ? ` (${entity.job})` : ''}`,
    `- Previous provider: ${fromProvider} (session ${entity.session_id ?? 'none'})`,
    `- Copied at: ${at}`,
    `- Source: ${source ?? 'none'}`,
    `- Entries: ${entries.length}`,
    '',
  ].join('\n');
  const blocks = entries.map(formatEntry);
  const full = `${header}\n${blocks.length ? blocks.join('\n\n') : '(no prior transcript entries found)'}\n`;
  fs.writeFileSync(file, full);

  // Build bounded inline digest: keep the most recent turns (and opening user turn when truncated).
  let inline = '';
  if (!blocks.length) {
    inline = '(No prior transcript entries were captured; inspect the working tree and `jo show` to see where work stands.)';
  } else {
    const tail = [];
    let used = 0;
    for (let i = blocks.length - 1; i >= 0; i--) {
      const b = blocks[i].length > 3000 ? `${blocks[i].slice(0, 3000)}\n...(truncated; see full transcript file)` : blocks[i];
      if (used + b.length + 2 > maxInlineChars && tail.length > 0) break;
      tail.unshift(b);
      used += b.length + 2;
    }
    const skipped = blocks.length - tail.length;
    inline = skipped > 0
      ? `[... ${skipped} earlier transcript entries omitted here; read ${file} for the complete transcript ...]\n\n${tail.join('\n\n')}`
      : tail.join('\n\n');
  }

  return {
    from: fromProvider,
    to: toProvider,
    at,
    file,
    source,
    entries: entries.length,
    bytes: Buffer.byteLength(full, 'utf8'),
    inline,
  };
}

/** Prompt section prepended when an agent or thread resumes after a provider switch. */
export function handoffPrompt(handoff) {
  if (!handoff) return '';
  return [
    `[Provider switched: ${handoff.from} -> ${handoff.to}]`,
    `Your previous ${handoff.from} session transcript (${handoff.entries} entries) was copied to: ${handoff.file}`,
    `Continue seamlessly from where you left off without redoing completed work. Read ${handoff.file} if you need earlier details.`,
    '',
    '<previous-transcript>',
    handoff.inline ?? '',
    '</previous-transcript>',
  ].join('\n');
}

/**
 * Prepares a scope (a project or home) for a provider switch:
 *  - clears any rate_limited_until from the previous provider
 *  - copies transcripts for every paused/resumable/waiting agent and idle started R&D thread whose provider differs
 */
export function migrateScope(cfg, state, toProvider) {
  const rateLimitCleared = !!state?.engine?.rate_limited_until;
  if (state?.engine) state.engine.rate_limited_until = null;
  const agents = [];
  const rnd = [];
  for (const a of state?.agents ?? []) {
    if (!['resume', 'waiting', 'queued'].includes(a.status)) continue;
    if (!(a.runs > 0)) continue;
    const from = entityProvider(a);
    if (from === toProvider) continue;
    const h = copyTranscript(cfg, a, from, toProvider);
    a.handoff = { from: h.from, to: h.to, at: h.at, file: h.file, entries: h.entries, bytes: h.bytes };
    a.pending_handoff = h;
    agents.push({ id: a.id, from, to: toProvider, file: h.file, entries: h.entries });
  }
  for (const s of state?.rnd?.sessions ?? []) {
    if (!s.started || s.status !== 'idle') continue;
    const from = entityProvider(s);
    if (from === toProvider) continue;
    const h = copyTranscript(cfg, s, from, toProvider);
    s.handoff = { from: h.from, to: h.to, at: h.at, file: h.file, entries: h.entries, bytes: h.bytes };
    s.pending_handoff = h;
    rnd.push({ id: s.id, from, to: toProvider, file: h.file, entries: h.entries });
  }
  return { rateLimitCleared, agents, rnd };
}
