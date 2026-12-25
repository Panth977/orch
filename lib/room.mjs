// The main room: the owner, the lead and every agent that came to talk to them (state.chat is its log).
//
// An agent that needs the owner joins (a "talk"), they write to each other directly, and the agent leaves with what was
// settled. Several agents can be in the room; each message of the owner names who it is for. The lead only opens the door.
//
// How the owner's message reaches the agent, each exactly once (1.3.0 A1-A4):
//   it waits in `jo room wait`        the open request returns at once (lib/server.mjs, /api/room/next)
//   it runs and does something else   written into its running session within 2 s (lib/runner.mjs deliverLive)
//   its run ended (the owner was away), or it gave its result    its session is resumed with the message, before any
//                                     other job (lib/flow.mjs)
// A form answer and the owner ending the talk still come by a hook after the agent's next tool call (the flag files
// below), or by room wait or the resume.
import fs from 'node:fs';
import path from 'node:path';
import { event, nextId, release } from './store.mjs';

export const SAY_MAX = 600; // a chat message, not a report: longer goes in a video
const iso = () => new Date().toISOString();

export const talkOf = (state, agentId) => (agentId ? (state.talks ?? []).find((t) => t.agent === agentId && t.status === 'open') : null) ?? null;
/** Talks where the agent stands still until the owner writes. */
export const awaiting = (state) => (state.talks ?? []).filter((t) => t.status === 'open' && t.asks_at);

export function post(state, talk, m) {
  const x = { id: nextId(state, 'chat', 'C'), at: iso(), from: 'agent', agent: talk.agent, role: talk.role, talk: talk.id, ...m };
  state.chat.push(x);
  return x;
}

export function join(state, ag, topic) {
  const open = talkOf(state, ag.id);
  if (open) return open;
  const t = { id: nextId(state, 'talk', 'K'), agent: ag.id, role: ag.role, release: ag.release ?? null, task: ag.task ?? null, topic, status: 'open', at: iso(), asks_at: null, owner_at: null, rung_at: null, rings: 0, closed_at: null, outcome: null };
  (state.talks ??= []).push(t);
  post(state, t, { kind: 'join', text: topic });
  event(state, 'room', `${ag.id} ${ag.role} joined the main room: ${topic}`, { release: t.release });
  return t;
}

export function close(state, t, outcome, by) {
  Object.assign(t, { status: 'closed', asks_at: null, closed_at: iso(), outcome, closed_by: by });
  post(state, t, { kind: 'leave', text: outcome ?? '', by });
  event(state, 'room', `${t.agent} ${t.role} left the main room${by === 'owner' ? ' (the owner ended the talk)' : ''}: ${outcome ?? '-'}`, { release: t.release });
}

const unreadMsgs = (state, id) => state.chat.filter((m) => m.from === 'owner' && m.kind === 'talk' && Array.isArray(m.to) && m.to.includes(id) && !m.read?.includes(id));
const unreadAnswers = (state, id) => state.questions.filter((q) => q.agent === id && q.talk && q.status === 'answered' && !q.delivered);
const endedTalk = (state, id) => (state.talks ?? []).find((t) => t.agent === id && t.closed_by === 'owner' && !t.told);
/** Agents standing by in `jo room wait` now (lib/server.mjs keeps it): what the owner writes to them is that wait's
 *  answer, never a live write. In memory: a wait ends with the engine. */
export const waitingNow = new Set();
/** What goes into the agent's running session (lib/runner.mjs deliverLive): the owner's room messages to it, and the
 *  messages added to its product owner request (A5, to = its id), not yet given, in the order sent. */
export const liveFor = (state, id) => state.chat.filter((m) => m.from === 'owner' && !m.read?.includes(id) && ((m.kind === 'talk' && Array.isArray(m.to) && m.to.includes(id)) || (m.added && m.to === id)));
export const hasNews = (state, id) => !!(unreadMsgs(state, id).length || unreadAnswers(state, id).length || endedTalk(state, id));

/** Everything the owner said to this agent that it has not seen, as one text; marks it as seen. Null when there is none. */
export function take(state, id) {
  const ms = unreadMsgs(state, id);
  const qs = unreadAnswers(state, id);
  const end = endedTalk(state, id);
  if (!ms.length && !qs.length && !end) return null;
  for (const m of ms) m.read = [...(m.read ?? []), id];
  for (const q of qs) q.delivered = true;
  if (end) end.told = true;
  const parts = [
    ...qs.map((q) => `The owner answered your question ${q.id} ("${q.text}"):\n\n${q.answer}`),
    ...(ms.length ? [`The owner wrote to you in the main room:\n\n${ms.map((m) => `> ${m.text.replace(/\n/g, '\n> ')}${m.attachments?.length ? `\n> attached: ${m.attachments.join(', ')}` : ''}`).join('\n\n')}`] : []),
  ];
  if (end) parts.push('The owner ended the talk: you are out of the main room. Do not come back for the same thing. Carry on with your job.');
  else parts.push('You are still in the main room with them. Reply there when they need to know something (`jo room say "..."`), then `jo room wait` if you need more from them, or `jo room leave --text "what was settled"` when it is settled.');
  return parts.join('\n\n');
}

/** What a talk settled, on the release thread: the others work from the thread, not from the owner's chat. */
export const threadOf = (state, t) => (t.release ? release(state, t.release) : null);

/** One empty file per running agent that has something to read; the agent's own hook looks only at that file. */
export const flagFile = (cfg, id) => path.join(cfg.stateDir, 'room', `${id}.new`);
export function syncFlags(cfg, state) {
  for (const a of state.agents.filter((x) => x.status === 'running')) {
    const f = flagFile(cfg, a.id);
    const want = hasNews(state, a.id);
    if (want === fs.existsSync(f)) continue;
    if (want) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, ''); } else fs.rmSync(f, { force: true });
  }
}
