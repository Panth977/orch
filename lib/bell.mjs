// The bell (1.7.0 N2): this machine rings for exactly what needs the owner (lib/status.mjs needsOf, N1): a form, an
// agent waiting in the room, an R&D message waiting for Approve or Reject, a restart due, a stopped Quick release. At
// once, then every bellEveryMin (60) while it waits; not for a talk within 5 min of the owner's last message there
// (they wrote minutes ago, so they are there). Never for a release started, achieved, shipped, patched or dropped, an
// agent started or done, a later item or a thumbs-up: none of those is a need. The engine rings, so it works with no
// page open; an open page on another device rings by itself (web/app.js, the same times).
// $BELL_TEXT holds the need lines of what rang (the status file's form, lib/status.mjs needLine), as data, never part
// of the script; the project name first.
import { execFile } from 'node:child_process';
import { needLine, needsOf } from './status.mjs';
import { ownerAt } from './store.mjs';

const TALKING = 5 * 60_000;
/** What waits for the owner (N1): the one list the status and the page count. */
export const needs = (state) => needsOf(state);

// Where each need keeps its ring clock: a form on its question, a talk on its talk, the others in state.rung by key.
const keyOf = (n) => `${n.kind}:${n.release ?? ''}:${n.id}`;
function clock(state, n) {
  if (n.kind === 'form') return state.questions.find((q) => q.id === n.id);
  if (n.kind === 'talk') return (state.talks ?? []).find((t) => t.agent === n.id && t.status === 'open');
  state.rung ??= {};
  const k = keyOf(n);
  return { get rung_at() { return state.rung[k]?.at ?? null; }, set rung_at(v) { state.rung[k] = { ...(state.rung[k] ?? {}), at: v }; }, get rings() { return state.rung[k]?.n ?? 0; }, set rings(v) { state.rung[k] = { ...(state.rung[k] ?? {}), n: v }; } };
}

/** The needs to ring for now; marks them as rung. Several at once are one ring. */
export function due(state, cfg, now = Date.now()) {
  const every = (cfg.bellEveryMin ?? 60) * 60_000;
  const open = needsOf(state).map((n) => ({ n, c: clock(state, n) })).filter((x) => x.c);
  const there = ({ n, c }) => { if (n.kind !== 'talk') return false; const at = ownerAt(c); return at && now - Date.parse(at) < TALKING; };
  // A need that is gone (approved, restarted, retried) drops its clock, so a later one rings at once again.
  if (state.rung) { const live = new Set(open.map((x) => keyOf(x.n))); for (const k of Object.keys(state.rung)) if (!live.has(k)) delete state.rung[k]; }
  const ring = open.filter((x) => !there(x) && (!x.c.rung_at || now - Date.parse(x.c.rung_at) >= every));
  if (!ring.length) return [];
  // Everything open rings together from here on, not each on its own clock.
  for (const x of open) { x.c.rung_at = new Date(now).toISOString(); x.c.rings = (x.c.rings ?? 0) + 1; }
  return ring.map((x) => x.n);
}

export function ring(state, cfg, { now = Date.now(), run = execFile, log = () => {} } = {}) {
  if (!cfg.bell) return false;
  const ns = due(state, cfg, now);
  if (!ns.length) return false;
  const text = [...(cfg.projectId ? [cfg.name] : []), ...ns.map((n) => needLine(n, new Date(now)))].join('\n').slice(0, 1000);
  run('/bin/sh', ['-c', cfg.bellCmd], { env: { ...process.env, BELL_TEXT: text }, timeout: 20_000 }, (e) => { if (e) log(`bell: ${e.message}`); });
  log(`bell for ${ns.map((n) => n.id).join(', ')}`);
  return true;
}
