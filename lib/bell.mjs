// The bell: while a form or an agent in the main room waits for the owner, this machine rings at once and then every hour
// until they answer (or it is withdrawn). Not in the middle of a talk: they wrote minutes ago, so they are there. The engine rings, so it works with no page open. An open page on
// another device rings by itself (web/app.js, the same times).
import { execFile } from 'node:child_process';
import { awaiting } from './room.mjs';
import { ownerAt } from './store.mjs';

const TALKING = 5 * 60_000;
/** What waits for the owner: open forms, and agents in the room standing still (one entry when it is the same agent). */
export const needs = (state) => {
  const qs = state.questions.filter((q) => q.status === 'open');
  return [...qs, ...awaiting(state).filter((t) => !qs.some((q) => q.agent === t.agent))];
};

/** The questions to ring for now; marks them as rung. Several at once are one ring. */
export function due(state, cfg, now = Date.now()) {
  const every = (cfg.bellEveryMin ?? 60) * 60_000;
  const open = needs(state);
  const there = (x) => { const at = ownerAt(x) ?? ownerAt((state.talks ?? []).find((t) => t.id === x.talk)); return at && now - Date.parse(at) < TALKING; };
  const qs = open.filter((q) => !there(q) && (!q.rung_at || now - Date.parse(q.rung_at) >= every));
  if (!qs.length) return [];
  // Everything open rings together from here on, not each on its own clock.
  for (const q of open) Object.assign(q, { rung_at: new Date(now).toISOString(), rings: (q.rings ?? 0) + 1 });
  return qs;
}

export function ring(state, cfg, { now = Date.now(), run = execFile, log = () => {} } = {}) {
  if (!cfg.bell) return false;
  const qs = due(state, cfg, now);
  if (!qs.length) return false;
  const text = `${cfg.projectId ? `${cfg.name}: ` : ''}${qs.map((q) => q.topic ? `${q.agent}: ${q.topic}` : `${q.id}: ${q.text}`).join(' | ')}`.slice(0, 200);
  run('/bin/sh', ['-c', cfg.bellCmd], { env: { ...process.env, BELL_TEXT: text }, timeout: 20_000 }, (e) => { if (e) log(`bell: ${e.message}`); });
  log(`bell for ${qs.map((q) => q.id).join(', ')}`);
  return true;
}
