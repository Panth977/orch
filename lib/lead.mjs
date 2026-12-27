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

/** The lead took the owner's feature or bug: a thumbs-up on the item instead of a "Feature noted." message (1.3.0 L1,
 *  L2, interface I1). Once per item; the page draws it under the owner's bubble. An approved R&D message gets none. */
export function react(state, m, now = Date.now()) {
  if (!m || (m.reactions ?? []).some((r) => r.by === 'lead' && r.kind === 'thumbsup')) return m;
  m.reactions = [...(m.reactions ?? []), { by: 'lead', kind: 'thumbsup', at: now }];
  return m;
}

/** A message the owner added to a product owner request whose session had ended (1.3.0 A6): the lead routes it as a
 *  normal feature (a new product owner job) and the page says why under it. Never both: it is no longer added. */
export function reroute(state, m, now = Date.now()) {
  const was = m.to;
  for (const k of ['to', 'toRole', 'added', 'addedTo']) delete m[k];
  Object.assign(m, { kind: 'feature', status: 'new', rerouted: was });
  react(state, m, now);
  event(state, 'chat', `${was} had finished: the owner's ${m.id} goes to the lead as a feature`);
  return m;
}

/**
 * An R&D message the owner approved, put in this project's Lead room (state.chat): the item the page shows with its
 * head line, and that lib/flow.mjs routes like the owner's own feature or bug (status new). It is not the owner's: no
 * thumbs-up and no acknowledgement message (1.3.0 L1). via = { project, name, thread, title, id, edited }: where it came from, as it was at delivery.
 * attachments are this project's own copies (lib/engine.mjs copies them into its media first).
 */
export function takeRndMessage(state, { kind, text, attachments = [], via }) {
  const m = { id: nextId(state, 'chat', 'C'), at: new Date().toISOString(), from: 'rnd', kind, text, attachments, via, approvedBy: 'owner', status: 'new' };
  state.chat.push(m);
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
  const n = state.releases.filter((x) => x.kind === 'major' && x.stage !== 'dropped').length; // roadmap N of M: dropped ones never count (1.4.0 D6)
  say(state, `Release ${r.id} started: ${title}${state.roadmap.n ? ` (${n} of ${state.roadmap.n})` : ''}.`, { kind: 'release', release: r.id });
  event(state, 'release', `${r.id} opened: ${title}`, { release: r.id });
  return r;
}

/** QAQC (or the owner's bug) found failures: the same cycle again, as a patch release. parent is a release, or the
 *  version string a project was set up with (jo setup done --from 0.4.0) when its first bug comes before any orch
 *  release: "Patch of 0.4.0", nothing to carry (1.2.8 N2). */
export function startPatch(state, parent, failures, why) {
  const of = typeof parent === 'string' ? parent : parent.id;
  const id = nextPatch(state, of);
  const p = makeRelease({ id, title: `Patch of ${of}`, goal: why, kind: 'patch', parent: of });
  p.failures = failures.map((f) => ({ ...f }));
  // The parent's operations never ran (QAQC failed first): the patch's task manager plans them again, with the fixes.
  p.carried_ops = typeof parent === 'string' ? [] : [...(parent.carried_ops ?? []), ...(parent.ops ?? [])].filter((o) => o.status !== 'done').map((o) => ({ from: of, id: o.id, title: o.title, what: o.what }));
  state.releases.push(p);
  post(state, p, `Patch ${id} opened from ${of}: ${why}. ${failures.length} failure(s) to fix: ${failures.map((f) => f.title).join('; ')}.`);
  event(state, 'release', `${id} opened as a patch of ${of}`, { release: id });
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
