// The lead: a script, not an AI. The owner's single interface. It passes things
// around: The owner's messages to the right persona, questions to the owner, releases
// into existence, and the news back to the owner's chat.
import { event, makeRelease, nextId, nextMajor, nextPatch, release } from './store.mjs';

/** A message from the lead in the owner's chat. */
export function say(state, text, extra = {}) {
  const m = { id: nextId(state, 'chat', 'C'), at: new Date().toISOString(), from: 'lead', text, ...extra };
  state.chat.push(m);
  return m;
}

/** What the lead answers a feature or a bug: the owner's own, or an R&D message the owner approved (1.2.0 R4). */
export const ackText = (kind) => (kind === 'bug'
  ? 'Bug noted. QAQC reproduces it first, then it becomes a patch release.'
  : 'Feature noted. The product owner takes it from here; I will bring you their questions.');

/**
 * An R&D message the owner approved, put in this project's Lead room (state.chat): the item the page shows with its
 * head line, and that lib/flow.mjs routes like the owner's own feature or bug (status new). The lead acknowledges it
 * the same way. via = { project, name, thread, title, id, edited }: where it came from, as it was at delivery.
 * attachments are this project's own copies (lib/engine.mjs copies them into its media first).
 */
export function takeRndMessage(state, { kind, text, attachments = [], via }) {
  const m = { id: nextId(state, 'chat', 'C'), at: new Date().toISOString(), from: 'rnd', kind, text, attachments, via, approvedBy: 'owner', status: 'new' };
  state.chat.push(m);
  say(state, ackText(kind), { kind: 'ack' });
  event(state, 'chat', `An R&D message from ${via.name} (${via.id}), approved by the owner: a ${kind}`);
  return m;
}

/** A question with no agent behind it (the main orch asks): the lead puts it in the room. An agent asks by itself. */
export function relayQuestion(state, q) {
  say(state, q.form ? `${persona(q.from)} needs ${q.form.length} decision${q.form.length > 1 ? 's' : ''}: ${q.text}` : `${persona(q.from)} asks: ${q.text}`, { kind: 'question', question: q.id });
}

/** The product owner asks for a release: the lead opens its thread. */
export function startRelease(state, { title, goal = '' }) {
  if (state.releases.some((r) => r.kind === 'major' && ['queued', 'planning', 'tasking', 'build', 'qaqc', 'deploy', 'knowledge'].includes(r.stage) && r.title === title)) {
    throw new Error(`a release "${title}" is already open`);
  }
  const r = makeRelease({ id: nextMajor(state), title, goal });
  state.releases.push(r);
  post(state, r, `Release ${r.id} opened for the product owner: ${title}.${goal ? ` Goal: ${goal}` : ''}`);
  const n = state.releases.filter((x) => x.kind === 'major').length;
  say(state, `Release ${r.id} started: ${title}${state.roadmap.n ? ` (${n} of ${state.roadmap.n})` : ''}.`, { kind: 'release', release: r.id });
  event(state, 'release', `${r.id} opened: ${title}`, { release: r.id });
  return r;
}

/** QAQC (or the owner's bug) found failures: the same cycle again, as a patch release. */
export function startPatch(state, parent, failures, why) {
  const id = nextPatch(state, parent.id);
  const p = makeRelease({ id, title: `Patch of ${parent.id}`, goal: why, kind: 'patch', parent: parent.id });
  p.failures = failures.map((f) => ({ ...f }));
  // The parent's operations never ran (QAQC failed first): the patch's task manager plans them again, with the fixes.
  p.carried_ops = [...(parent.carried_ops ?? []), ...(parent.ops ?? [])].filter((o) => o.status !== 'done').map((o) => ({ from: parent.id, id: o.id, title: o.title, what: o.what }));
  state.releases.push(p);
  post(state, p, `Patch ${id} opened from ${parent.id}: ${why}. ${failures.length} failure(s) to fix: ${failures.map((f) => f.title).join('; ')}.`);
  event(state, 'release', `${id} opened as a patch of ${parent.id}`, { release: id });
  return p;
}

export function post(state, r, text, extra = {}) {
  const m = { id: nextId(state, 'msg', 'M'), at: new Date().toISOString(), by: 'lead', agent: null, kind: 'lead', text, refs: [], ...extra };
  r.thread.push(m);
  r.updated_at = m.at;
  return m;
}

export function achieved(state, r) {
  const root = r.kind === 'patch' ? release(state, r.parent.split('.').slice(0, 2).join('.') + '.0') : r;
  say(state, `${r.id} is achieved${root && root !== r ? ` (${root.title})` : ` (${r.title})`}. ${r.notes ?? ''} Try it and tell me what you find.`.replace(/\s+/g, ' ').trim(), { kind: 'release', release: r.id });
}

export function stop(state, why) {
  state.engine.paused = true;
  state.engine.stopped = { at: new Date().toISOString(), why };
  say(state, `The engine stopped: ${why}`, { kind: 'stopped' });
  event(state, 'engine', `Engine stopped: ${why}`);
}

export const persona = (p) => ({ 'product-owner': 'The product owner', 'task-manager': 'The task manager', developer: 'A developer', qaqc: 'QAQC', lead: 'The lead' }[p] ?? p);
