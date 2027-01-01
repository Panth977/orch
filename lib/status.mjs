// The status file (1.7.0 S1-S8, N1): what orch is doing, written by the engine itself so the owner (or Claude for
// them) learns what runs, what shipped and what needs them with no agent run.
//
//   ORCH_HOME/status.md     the text (S2): "Needs you: N" first, at most 40 lines and 4096 bytes (S4)
//   ORCH_HOME/status.json   the fields (S6), never cut
//
// needsOf(state) is the one list of what needs the owner in a scope (N1): open forms, agents waiting in the room, R&D
// messages waiting for Approve or Reject, a "restart due" operation, a stopped Quick release. The status, the bell
// (lib/bell.mjs), the page's amber count and home /api/state projects[].needs all read it.
//
// The writer (createStatusWriter) is woken by every scope's save and by a 5 s timer; it builds both files from the live
// states, and writes them only when the content changed (line 2's time is when it last changed): each to a new temp
// file with mode 0600, then renamed over the old one, so a reader sees the old file or the new one, never part of one.
// The files hold no token, path, address, message body or file name: names, ids, versions, stages, counts, form
// titles, talk topics, the first 60 characters of an R&D message, operation titles.
import fs from 'node:fs';
import path from 'node:path';
import { MODE_WORD, modeOf } from './flow.mjs';
import { awaiting } from './room.mjs';
import { errCode, setupOpen } from './store.mjs';

export const MAX_LINES = 40;
export const MAX_BYTES = 4096;
export const LINE_MAX = 120;
export const TEXT_MAX = 200;
export const RD_TEXT = 60;
const IN_FLIGHT = ['planning', 'tasking', 'build', 'qaqc', 'deploy', 'knowledge'];
const PERSONA = { 'product-owner': 'Product owner', 'task-manager': 'Task manager', developer: 'Developer', qaqc: 'QAQC', lead: 'Lead', main: 'Main agent' };
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** One line of text: line breaks and control characters become spaces, at most max characters (ends in "..."). */
export const clean = (s, max = TEXT_MAX) => {
  const t = String(s ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
  return [...t].length > max ? `${[...t].slice(0, max - 3).join('')}...` : t;
};
const two = (n) => String(n).padStart(2, '0');
const hhmm = (d) => `${two(d.getHours())}:${two(d.getMinutes())}`;
const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
/** HH:MM today, "26 Dec 11:02" before today, 24-hour whatever the locale (S2 Times). */
export function when(iso, now = new Date()) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return sameDay(d, now) ? hhmm(d) : `${d.getDate()} ${MON[d.getMonth()]} ${hhmm(d)}`;
}
/** The day only before today ("20 Dec"), HH:MM today: the Idle line. */
const day = (iso, now) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : sameDay(d, now) ? hhmm(d) : `${d.getDate()} ${MON[d.getMonth()]}`; };

/** A "restart due" operation (N3): marked restart, done, and done after this engine started. Cleared by the next start. */
export const restartDue = (o, engineStart) => o?.restart === true && o.status === 'done' && !!o.at && (!engineStart || Date.parse(o.at) > Date.parse(engineStart));

/** What needs the owner in one scope (N1), oldest first: [{ id, kind, text, since, release }]. */
export function needsOf(state) {
  if (!state) return [];
  const out = [];
  const qs = (state.questions ?? []).filter((q) => q.status === 'open');
  for (const q of qs) out.push({ id: q.id, kind: 'form', text: clean(q.text), since: q.at ?? null, release: q.release ?? null });
  for (const t of awaiting(state)) {
    if (qs.some((q) => q.agent === t.agent)) continue; // one entry when the same agent also asked a form
    const ag = (state.agents ?? []).find((a) => a.id === t.agent);
    out.push({ id: t.agent, kind: 'talk', text: clean(t.topic ?? ''), since: t.asks_at ?? t.at ?? null, release: ag?.release ?? null, role: t.role ?? ag?.role ?? null });
  }
  for (const m of state.leadMessages ?? []) {
    if (m.status !== 'waiting') continue;
    out.push({ id: m.id, kind: 'rd', text: [...clean(m.text, 100_000)].slice(0, RD_TEXT).join(''), since: m.at ?? null, release: null, to: m.toName ?? m.to ?? null });
  }
  for (const r of state.releases ?? []) {
    if (r.stage === 'dropped') continue;
    for (const o of r.ops ?? []) if (restartDue(o, state.engine?.started_at)) out.push({ id: o.id, kind: 'restart', text: clean(o.title), since: o.at, release: r.id });
    if (r.stopped) out.push({ id: r.id, kind: 'stopped', text: clean(r.stopped.why), since: r.stopped.at ?? null, release: r.id });
  }
  return out.sort((a, b) => (Date.parse(a.since ?? 0) || 0) - (Date.parse(b.since ?? 0) || 0));
}

/** One need line (S3). */
export function needLine(n, now = new Date()) {
  const since = n.since ? ` (since ${when(n.since, now)})` : '';
  switch (n.kind) {
    case 'form': return `- ${n.id} form: ${n.text}${since}`;
    case 'talk': return n.text ? `- ${n.id} talk: ${n.text}${since}` : `- ${PERSONA[n.role] ?? 'An agent'} ${n.id} waits in the Lead room${since}`;
    case 'rd': return `- ${n.id} R&D message to ${clean(n.to ?? '', 60)}: ${n.text}${since}`;
    case 'restart': return `- ${n.id} restart due: ${n.text}${since}`;
    case 'stopped': return `- ${n.id} stopped: ${n.text}${since}`;
    default: return `- ${n.id}: ${n.text}${since}`;
  }
}

const runningCount = (s) => {
  const inRoom = new Set((s.talks ?? []).filter((t) => t.status === 'open').map((t) => t.id));
  return (s.agents ?? []).filter((a) => a.status === 'running' || (a.status === 'waiting' && a.talk && inRoom.has(a.talk))).length;
};
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const endOf = (r) => r.dropped?.at ?? r.stages?.patched?.started_at ?? r.stages?.achieved?.started_at ?? r.updated_at;

/** One project as the status sees it (S3, S6). p: project.json fields; s: its live state (null when not loaded). */
export function projectView(p, s, cfg = {}, now = new Date()) {
  const def = ['quick', 'normal', 'full'].includes(p.settings?.qaqcMode) ? p.settings.qaqcMode : 'normal';
  const view = { id: p.id, name: clean(p.name ?? p.id, 80), state: 'idle', mode: def, release: null, last: null, needs: needsOf(s) };
  if (!s) return { ...view, state: 'off' };
  const open = (s.releases ?? []).find((r) => IN_FLIGHT.includes(r.stage));
  if (open) view.release = { version: open.id, stage: open.stage, mode: modeOf(open, { qaqcMode: def }), agents: runningCount(s), stopped: open.stopped ? { at: open.stopped.at, why: clean(open.stopped.why), tries: open.stopped.tries } : null };
  const ended = (s.releases ?? []).filter((r) => ['achieved', 'patched', 'dropped'].includes(r.stage)).sort((a, b) => Date.parse(endOf(b)) - Date.parse(endOf(a)))[0];
  if (ended) {
    const at = endOf(ended);
    let result = ended.stage;
    let tail = '';
    if (ended.stage === 'achieved') result = ended.git?.ship?.shipped && cfg.commit !== false && cfg.ship !== false ? 'shipped' : 'achieved';
    if (ended.stage === 'patched') {
      const patch = (s.releases ?? []).find((x) => x.kind === 'patch' && x.parent === ended.id);
      const real = (ended.qaqc ?? []).flatMap((q) => q.failures ?? []).filter((f) => (typeof f.real === 'boolean' ? f.real : true)).length;
      const owner = patch && (patch.failures ?? []).length && patch.failures.every((f) => f.aspect === 'owner');
      tail = `${owner ? ' · owner bug' : real ? ` · ${plural(real, 'real failure')}` : ''}${patch ? ` · opened ${patch.id}` : ''}`;
    }
    view.last = { version: ended.id, result, at, line: `${ended.id} ${result} ${when(at, now)}${tail}` };
  }
  if (setupOpen(s) && !open) view.state = 'setup';
  else if (s.engine?.stopped) view.state = 'off';
  else if (s.engine?.paused) view.state = 'paused';
  else if (open) view.state = 'running';
  else view.state = 'idle';
  view.waitResume = (s.agents ?? []).filter((a) => ['resume', 'queued'].includes(a.status)).length;
  return view;
}

const header = (v) => {
  const r = v.release;
  const word = r ? MODE_WORD[r.mode] : null;
  if (v.state === 'setup') return `${v.name} · setting up`;
  if (v.state === 'paused') return r ? `${v.name} · paused · ${r.version} ${r.stage}${v.waitResume ? ` · ${plural(v.waitResume, 'agent')} wait${v.waitResume === 1 ? 's' : ''} to resume` : ''} · ${word}` : `${v.name} · paused`;
  if (v.state === 'off') return r ? `${v.name} · off · ${r.version} ${r.stage} · ${word}` : `${v.name} · off`;
  if (r) return `${v.name} · running ${r.version} ${r.stage} · ${r.stopped ? 'stopped' : plural(r.agents, 'agent')} · ${word}`;
  return `${v.name} · idle`;
};

/** The S2 text from a snapshot, cut by S4. snap = { version, home: { needs }, projects: [view] }. Returns { text, cut }. */
export function statusText(snap, now = new Date()) {
  const all = [...snap.home.needs, ...snap.projects.flatMap((p) => p.needs)];
  const line1 = `Needs you: ${all.length}`;
  const line2 = `orch ${snap.version} · written ${hhmm(now)}:${two(now.getSeconds())} on ${now.getDate()} ${MON[now.getMonth()]} ${now.getFullYear()} · jo status --json for fields`;
  const withNeeds = snap.projects.filter((p) => p.needs.length);
  const withRel = snap.projects.filter((p) => !p.needs.length && p.release);
  const idle = snap.projects.filter((p) => !p.needs.length && !p.release);
  // one line, at most 120 characters, keeping its leading indent (clean trims, which lost the two spaces of a block)
  const fit = (s) => { const pad = /^ */.exec(s)[0]; return pad + clean(s, LINE_MAX - pad.length); };
  // every need line in order, so step 4 can drop them from the bottom
  const needRows = [...snap.home.needs.map((n) => ({ n, who: 'home' })), ...withNeeds.flatMap((p) => p.needs.map((n) => ({ n, who: p.id })))];
  const render = ({ lastOfQuiet = true, idleCount = false, runningLine = false, keep = needRows.length }) => {
    const lines = [line1, line2];
    if (!snap.projects.length && !snap.home.needs.length) { lines.push('', 'No projects yet.'); return lines; }
    const kept = new Set(needRows.slice(0, keep));
    const shown = (who) => needRows.filter((x) => x.who === who && kept.has(x)).map((x) => fit(needLine(x.n, now)));
    if (snap.home.needs.length) lines.push('', 'Home', ...shown('home'));
    for (const p of withNeeds) lines.push('', fit(header(p)), fit(`  Last: ${p.last ? p.last.line : 'none yet'}`), ...shown(p.id).map((l) => fit(`  ${l}`)));
    if (runningLine && withRel.length) lines.push('', fit(`Running: ${withRel.map((p) => `${p.name} ${p.release.version} ${p.release.stage}`).join(', ')}`));
    else for (const p of withRel) lines.push('', fit(header(p)), ...(lastOfQuiet ? [fit(`  Last: ${p.last ? p.last.line : 'none yet'}`)] : []));
    if (idle.length) lines.push('', idleCount ? `Idle: ${plural(idle.length, 'project')}` : fit(`Idle: ${idle.map((p) => `${p.name} (${p.last ? `${p.last.version} ${p.last.result} ${day(p.last.at, now)}` : 'none yet'})`).join(', ')}`));
    if (keep < needRows.length) lines.push(`... ${plural(needRows.length - keep, 'more item')}: jo status --json`);
    return lines;
  };
  const fits = (lines) => lines.length <= MAX_LINES && Buffer.byteLength(lines.join('\n') + '\n') <= MAX_BYTES;
  const full = render({});
  let lines = full;
  const steps = [{ lastOfQuiet: false }, { lastOfQuiet: false, idleCount: true }, { lastOfQuiet: false, idleCount: true, runningLine: true }];
  for (const o of steps) { if (fits(lines)) break; lines = render(o); }
  if (!fits(lines)) {
    let keep = needRows.length;
    while (keep > 0 && !fits(lines)) { keep -= 1; lines = render({ ...steps[2], keep }); }
  }
  // the last guard: never over the caps, line 1 always kept
  while (lines.length > 1 && !fits(lines)) lines.splice(lines.length - 1, 1);
  return { text: lines.join('\n') + '\n', cut: Math.max(0, full.length - lines.length) };
}

/** The S6 fields (status.json, no engine part). Texts at most 200 characters; never cut. */
export function statusFields(snap, cut, now = new Date()) {
  const need = (n) => ({ id: n.id, kind: n.kind, text: clean(n.text), since: n.since ?? null, release: n.release ?? null });
  return {
    written: now.toISOString(),
    needs: snap.home.needs.length + snap.projects.reduce((x, p) => x + p.needs.length, 0),
    cut,
    home: { needs: snap.home.needs.map(need) },
    projects: snap.projects.map((p) => ({ id: p.id, name: clean(p.name), state: p.state, mode: p.mode, release: p.release, last: p.last, needs: p.needs.map(need) })),
  };
}

/**
 * The engine's writer. opts: { home (ORCH_HOME), version, snapshot() -> { home: { needs }, projects: [view] }, log }.
 * Returns { schedule(), writeNow(), stop(), last() }. Writes within 10 s of a change (target 2 s): schedule() is called
 * from every save; the 5 s timer is the fallback for a change no save tells of (an engine start time passing an op).
 */
export function createStatusWriter({ home, version, snapshot, log = () => {}, everyMs = 5000, delayMs = 250 }) {
  const md = path.join(home, 'status.md');
  const js = path.join(home, 'status.json');
  let lastBody = null;
  let lastFields = null;
  let failing = null;
  let soon = null;
  const write = (file, data) => {
    const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    let fd = null;
    try {
      fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW ?? 0), 0o600);
      fs.writeSync(fd, data);
      fs.fchmodSync(fd, 0o600);
      fs.closeSync(fd);
      fd = null;
      fs.renameSync(tmp, file);
    } catch (err) {
      if (fd != null) try { fs.closeSync(fd); } catch {}
      try { fs.rmSync(tmp, { force: true }); } catch {}
      throw err;
    }
  };
  const writeNow = () => {
    try {
      const now = new Date();
      const snap = { version, ...snapshot() };
      const { text, cut } = statusText(snap, now);
      const body = text.split('\n').filter((_, i) => i !== 1).join('\n'); // without the written time
      const fields = statusFields(snap, cut, now);
      const sameFields = JSON.stringify({ ...fields, written: null });
      const modeOk = (f) => { try { return (fs.statSync(f).mode & 0o777) === 0o600; } catch { return false; } };
      if (!failing && body === lastBody && sameFields === lastFields && modeOk(md) && modeOk(js)) return false;
      write(js, `${JSON.stringify(fields, null, 2)}\n`);
      write(md, text);
      lastBody = body;
      lastFields = sameFields;
      if (failing) { failing = null; log('status: writing again'); }
      return true;
    } catch (e) {
      const code = errCode(e);
      if (!failing) log(`status: cannot write status file (${code})`);
      failing = code;
      return false;
    }
  };
  const schedule = () => { if (!soon) soon = setTimeout(() => { soon = null; writeNow(); }, delayMs); };
  const timer = setInterval(writeNow, everyMs);
  timer.unref?.();
  return { schedule, writeNow, stop: () => { clearInterval(timer); if (soon) clearTimeout(soon); }, files: { md, js } };
}
